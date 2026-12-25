import { fetchApi } from './connection';
import type { LawArticle } from './legal';
import { notifyAuthExpired } from './session';

/** 同源服务客户端。流式传输中断后由调用方决定是否重试。 */
interface StayReview {
  evidenceStatus?: 'unverified';
  wordingSource?: 'model' | 'local';
}
export interface AgentResult extends StayReview {
  title: string;
  judgement: string;
  steps: string[];
  scriptZh: string;
  scriptEn: string;
  note: string;
}

export interface IntlCase {
  id: string;
  title: string;
  en?: string;
  forum: string;
  year: number;
  issue: string;
  holding: string;
  relevance: string;
  source?: string;
}

export interface ChatAnswer extends StayReview {
  title?: string;
  judgement: string;
  steps: string[];
  scriptZh: string;
  scriptEn?: string;
  citations: string[];
  note: string;
  cases?: IntlCase[];
}

export interface FieldCheck {
  topic:string; question:string; en:string; reminder:string; terms:string[]; cues:string[];
}
export type AgentEvent =
  | {type:'field';field:FieldCheck}
  | {type:'incomplete';message:string}
  | { type: 'step'; name: string; detail?: string }
  | {
      type: 'tool';
      name: string;
      query?: string;
      articles: LawArticle[];
      mock?: boolean;
      local?: boolean;
      fallback?: boolean;
      reason?: string;
    }
  | { type: 'delta'; text: string }
  | { type: 'result'; data: AgentResult; articles: LawArticle[] }
  | { type: 'chat'; data: ChatAnswer }
  | { type: 'verify'; unmatched: string[] }
  | { type: 'done'; mock?: boolean }
  | { type: 'error'; message: string };

export interface BriefContext {
  input: string;
  title: string;
  brief: string;
  steps: string[];
  provisionIds: string[];
}

function failedEvent(event: AgentEvent) {
  return event?.type === 'error' || event?.type === 'incomplete';
}

function stream(
  url: string,
  body: unknown,
  token: string,
  onEvent: (e: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return fetchApi(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal,
  }).then(async ({ res, confirm }) => {
    if (res.status === 401) {
      notifyAuthExpired();
      throw new Error('登录已过期，请重新登录');
    }
    if (!res.ok || !res.body) {
      const data = (await res.json().catch(() => null)) as { message?: string } | null;
      throw new Error(data?.message || `agent ${res.status}`);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let complete = false;
    let failed = false;

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split(/\r?\n\r?\n/);
      buffer = chunks.pop() ?? '';

      for (const chunk of chunks) {
        const line = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        try {
          const event = JSON.parse(line.slice(5).trim()) as AgentEvent;
          if (event.type === 'done' || event.type === 'error') complete = true;
          // 错误也可能以 done 收尾，不能仅凭 200 或收到分片确认恢复。
          if (failedEvent(event)) failed = true;
          if (event.type === 'done' && !failed) confirm();
          onEvent(event);
        } catch {
          /* 分片不完整，跳过 */
        }
      }
    }
    if (!complete) throw new Error('研判连接中断');
  });
}

/** 情形没命中时：整段交给 Agent 研判 */
export function runAgent(
  input: string,
  token: string,
  onEvent: (e: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return stream('/api/analyse', { input }, token, onEvent, signal);
}

/** 非流式回退：主接口的 SSE 中途失败时，取一次完整 JSON。 */
async function streamFallback(
  path: string,
  body: unknown,
  token: string,
  signal?: AbortSignal,
): Promise<AgentEvent[]> {
  const { res, confirm } = await fetchApi(`${path}?stream=0`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
    signal,
  });
  if (res.status === 401) {
    notifyAuthExpired();
    throw new Error('登录已过期，请重新登录');
  }
  const data = (await res.json().catch(() => null)) as { ok?: boolean; events?: AgentEvent[]; message?: string } | null;
  if (!res.ok || !data?.ok || !Array.isArray(data.events)) {
    throw new Error(data?.message || `agent fallback ${res.status}`);
  }
  if (data.ok === true && data.events.some(e => e?.type === 'done') && !data.events.some(failedEvent)) confirm();
  return data.events;
}

/** 非流式回退：整段研判 */
export async function runAgentFallback(
  input: string,
  token: string,
  signal?: AbortSignal,
): Promise<AgentEvent[]> {
  return streamFallback('/api/analyse', { input }, token, signal);
}

/** 非流式回退：继续追问 */
export async function runChatFallback(
  ctx: ChatContext,
  token: string,
  signal?: AbortSignal,
): Promise<AgentEvent[]> {
  return streamFallback('/api/chat', ctx, token, signal);
}

/** 情形已命中时：让模型结合民警原话，给出针对这一次的研判 */
export function runBrief(
  ctx: BriefContext,
  token: string,
  onEvent: (e: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return stream('/api/brief', ctx, token, onEvent, signal);
}

export interface ScriptPair {
  zh: string;
  en?: string;
}

/** 按当前情形和民警原话生成三条现场话术；失败返回空数组，由前端回落到标准话术 */
export async function generateScripts(
  ctx: BriefContext,
  token: string,
  signal?: AbortSignal,
): Promise<ScriptPair[]> {
  const { res, confirm } = await fetchApi('/api/scripts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(ctx),
    signal,
  });
  if (!res.ok) throw new Error(`scripts ${res.status}`);
  const data = (await res.json()) as { scripts?: ScriptPair[] };
  if (!Array.isArray(data.scripts)) return [];
  confirm();
  return data.scripts;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatContext {
  localOnly?:boolean;
  replace?:boolean;
  original: string;
  title?: string;
  brief?: string;
  provisionIds?: string[];
  baseScripts?: { zh: string; en?: string }[];
  baseSteps?: string[];
  history: ChatMessage[];
}

/** 把一段中文话术翻成目标语言，供现场念给对方听 */
export interface TranslateResult {
  text: string;
  /** 自动识别时模型给出的源语言名称 */
  from?: string;
}

export async function translateText(
  text: string,
  lang: string,
  token: string,
  signal?: AbortSignal,
  code?: string,
  detect?: boolean,
): Promise<TranslateResult> {
  const { res, confirm } = await fetchApi('/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text, lang, code, detect }),
    signal: signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal,AbortSignal.timeout(18000)]) : signal ?? AbortSignal.timeout(18000),
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(data?.message || `translate ${res.status}`);
  }
  const data = (await res.json()) as { text?: string; from?: string; message?: string };
  if (!data.text) throw new Error(data.message || '没有拿到译文');
  if (typeof data.text === 'string') confirm();
  return { text: data.text, from: data.from };
}

/** 在一条已出的结果上继续追问 */
export function runChat(
  ctx: ChatContext,
  token: string,
  onEvent: (e: AgentEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  return stream('/api/chat', ctx, token, onEvent, signal);
}

export interface AgentConfigView {
  default: { base: string; model: string; hasKey: boolean };
  active: {
    base: string;
    model: string;
    hasKey: boolean;
    hasOwnKey: boolean;
    keyHint: string;
    isDefault: boolean;
    /** 演示账号使用的系统 Agent，仅演示账号为 true */
    isDemo?: boolean;
    /** 是否已保存自己的 base/model/API Key；新用户初始为 false */
    configured: boolean;
  };
  rules: { lawLibrary: string; persona: string; skills?: string[]; persistent?: string };
}

async function agentRequest(path: string, token: string, body?: unknown) {
  const { res, confirm } = await fetchApi(path, {
    signal: AbortSignal.timeout(body === undefined ? 8000 : 30000),
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401) { notifyAuthExpired(); throw new Error('登录已过期'); }
  const data = (await res.json().catch(() => null)) as (AgentConfigView & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message || 'Agent 设置请求失败');
  if (data.active && typeof data.active === 'object' && !Array.isArray(data.active)) confirm();
  return data;
}

export function getAgentConfig(token: string): Promise<AgentConfigView> {
  return agentRequest('/api/agent', token);
}

export function saveAgentConfig(
  token: string,
  config: { apiKey?: string; base: string; model: string },
): Promise<AgentConfigView> {
  return agentRequest('/api/agent', token, config);
}

export function resetAgentConfig(token: string): Promise<AgentConfigView> {
  return agentRequest('/api/agent/reset', token, {});
}

export async function revealAgentKey(token: string): Promise<string> {
  const { res, confirm } = await fetchApi('/api/agent/key', {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = (await res.json().catch(() => null)) as { apiKey?: string; message?: string } | null;
  if (!res.ok || !data?.apiKey) throw new Error(data?.message || '无法读取 API Key');
  confirm();
  return data.apiKey;
}

export async function clearAgentKey(token: string): Promise<AgentConfigView> {
  const { res, confirm } = await fetchApi('/api/agent/key', {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) { notifyAuthExpired(); throw new Error('登录已过期'); }
  const data = (await res.json().catch(() => null)) as (AgentConfigView & { message?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.message || '删除 API Key 失败');
  if (data.active && typeof data.active === 'object' && !Array.isArray(data.active)) confirm();
  return data;
}

export async function testAgentConfig(
  token: string,
  config: { apiKey?: string; base: string; model: string },
): Promise<{ ok: boolean; model: string; reply: string }> {
  const { res, confirm } = await fetchApi('/api/agent/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(config),
  });
  const data = (await res.json().catch(() => null)) as
    | { ok?: boolean; model?: string; reply?: string; message?: string }
    | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || '连接检测失败');
  if (data.ok === true) confirm();
  return { ok: true, model: data.model || config.model, reply: data.reply || '' };
}

export async function submitFeedback(
  token: string,
  payload: { message: string; contact?: string },
): Promise<{ sent: boolean; reason: string }> {
  const { res, confirm } = await fetchApi('/api/feedback', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
  const data = (await res.json().catch(() => null)) as
    | { ok?: boolean; sent?: boolean; reason?: string; message?: string }
    | null;
  if (!res.ok || !data?.ok) throw new Error(data?.message || '提交失败');
  if (data.ok === true) confirm();
  return { sent: Boolean(data.sent), reason: data.reason || '' };
}

export interface AsrResult {
  text: string;
  language: string;
  probability: number | null;
}

/** 上传录音，由服务端自动识别语言并转写；engine=whisper 用于多语种 */
export async function transcribeAudio(
  blob: Blob,
  token: string,
  engine: 'sensevoice' | 'whisper' = 'sensevoice',
): Promise<AsrResult> {
  const { res, confirm } = await fetchApi(`/api/asr${engine === 'whisper' ? '?engine=whisper' : ''}`, {
    method: 'POST',
    headers: {
      'Content-Type': blob.type || 'application/octet-stream',
      Authorization: `Bearer ${token}`,
    },
    body: blob,
    signal: AbortSignal.timeout(30000),
  });
  const data = (await res.json().catch(() => null)) as
    | (Partial<AsrResult> & { message?: string })
    | null;
  if (res.status===401) notifyAuthExpired();
  if (!res.ok) throw new Error(data?.message || '语音识别失败');
  if (typeof data?.text === 'string') confirm();
  return {
    text: String(data?.text || '').trim(),
    language: String(data?.language || ''),
    probability: typeof data?.probability==='number' ? data.probability : null,
  };
}
