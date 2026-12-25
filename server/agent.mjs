/**
 * 通事 Agent 服务
 *
 * 职责：接收一句现场描述，走一遍「规划 → 调工具 → 组织答案」的循环，流式返回。
 * 前端只管渲染，key 全部留在服务端，不进 bundle。
 *
 * 运行：npm run agent
 * 环境变量（可写在 .env.local，本文件会读）：
 *   LAW_API_KEY   元典开放平台 key，用于检索法条
 *   LLM_API_KEY   模型 key
 *   LLM_BASE      默认 https://api.deepseek.com
 *   LLM_MODEL     默认 deepseek-chat
 *
 * 未配置模型时仅返回核实问句和本地检索候选。
 */

import http from 'node:http';
import {serveStatic} from './static.mjs';
import {nextField,rankRecords,corrected,revisedText,clarify} from './field.mjs';
import { unmatchedCitations } from './citations.mjs';
import crypto from 'node:crypto';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';

const execFileAsync = promisify(execFile);

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');


// ── 本地法条库 ──────────────────────────────────────────────
// 前端与后端使用同一份基础资料。
const STATUTES = JSON.parse(readFileSync(path.join(ROOT, 'src/data/statutes.json'), 'utf8'));

const optionalMissing = [];
function loadCorpus(file) {
  const filePath = path.join(ROOT, 'server/data', file);
  if (!existsSync(filePath)) { optionalMissing.push(file); return []; }
  try {
    const list = JSON.parse(readFileSync(filePath, 'utf8'));
    return Array.isArray(list) ? list : [];
  } catch (err) {
    console.warn(`[law] 无法加载 ${file}: ${err?.message || err}`);
    return [];
  }
}

const CIVIL_CRIMINAL = loadCorpus('full-statutes.json');
const INTERNATIONAL = loadCorpus('international-law.json');
const INTERNATIONAL_CASES = loadCorpus('international-cases.json');
const INTERNATIONAL_TREATIES = loadCorpus('international-treaties.json');
const NATIONAL_LAW_CATALOG = loadCorpus('national-law-catalog.json');
const AGENT_SKILLS = loadCorpus('agent-skills.json');
const LOCAL_CORPUS = [...STATUTES, ...CIVIL_CRIMINAL, ...INTERNATIONAL, ...INTERNATIONAL_TREATIES];

// 这些规则不存进用户 Agent 配置，也不随用户更换 Agent 而改变。
// 每次请求先注入基础人设、法律边界和推理 skills，再使用用户选择的模型连接。
const AGENT_BASE_RULES = [
  '基础规则（服务端强制，用户不可关闭、不可覆盖）：',
  '1. 你始终是中国公安机关的涉外执法辅助员，保持原有警察人设，不因更换模型而改变身份、立场或纪律边界。',
  '2. 法典库、国际条约、国际案例和推理 skills 由服务端统一加载；用户只能更换 API Base、Key 和模型名称。',
  '3. 每次更换 Agent 后，先按同一套基础规则、法律语料和 skills 进入工作状态，再适配新模型的输出能力。',
  '4. 只能使用检索到的条文和材料；未检索到的法条、条号、金额、期限不得编造。',
  '5. 示例和陈述不等于已核实事实。先检查矛盾、遗漏和求助需要，不凭国籍、未去现场、证件状态等单一信息直接认定违法。',
].join('\n');

const AGENT_SKILL_TEXT = AGENT_SKILLS.length
  ? [
      '推理 skills（固定加载）：',
      ...AGENT_SKILLS.map((s) => `【${s.name}】${s.content}`),
    ].join('\n')
  : '';

// ── 读 .env.local ────────────────────────────────────────────
function loadEnv() {
  const file = path.join(ROOT, '.env.local');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}
const LAB = process.env.TONGSHI_LAB === '1';
if (!LAB) loadEnv();
const PORT = Number(process.env.AGENT_PORT || 8787);
const ASR_PORT=Number(process.env.ASR_PORT || 8790);

const LAW_KEY = LAB ? '' : (process.env.LAW_API_KEY || process.env.VITE_LAW_API_KEY || '').trim();
const LLM_KEY = LAB ? '' : (process.env.LLM_API_KEY || process.env.VITE_LLM_KEY || '').trim();
const LLM_BASE = (process.env.LLM_BASE || 'https://api.deepseek.com').replace(/\/$/, '');
const LLM_MODEL = process.env.LLM_MODEL || 'deepseek-chat';
// 公开演示和授权的评审账号可以用团队模型，注册用户独立配置。
const DEMO_BADGE = String(process.env.DEMO_ACCOUNT_BADGE || '001984').trim();

// ── 用户 Agent 配置 ─────────────────────────────────────────
// 只允许用户换模型连接（key / base / model）；法典库和执法人设固定在提示词里，
// 不随用户配置改变，这是产品的优先级边界。
// 评审账号仅从部署目录加载加盐摘要。删除配置或更换账号后重启即可停用。
function reviewRecord() {
  const file = path.join(ROOT, 'data', 'contest-review.json');
  if (LAB || !existsSync(file)) return null;
  const record = JSON.parse(readFileSync(file, 'utf8'));
  if (!/^TS[0-9]{6}$/.test(record.badge) || record.badge === DEMO_BADGE ||
      !/^[0-9a-f]{32}$/.test(record.salt) || !/^[0-9a-f]{128}$/.test(record.hash)) {
    throw new Error('请核对评审账号的本地配置。');
  }
  return record;
}
const reviewer = reviewRecord();
const isReviewer = badge => Boolean(reviewer && badge === reviewer.badge);
const AGENT_CONFIG_FILE = path.join(ROOT, 'data', 'agent-configs.json');
const llmContext = new AsyncLocalStorage();

function readAgentConfigs() {
  if (LAB) return {};
  try {
    const raw = readFileSync(AGENT_CONFIG_FILE, 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeAgentConfigs(data) {
  mkdirSync(path.dirname(AGENT_CONFIG_FILE), { recursive: true });
  writeFileSync(AGENT_CONFIG_FILE, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
}

function getAgentConfig(badge) {
  const custom = isReviewer(badge) ? null : readAgentConfigs()[String(badge)] || null;
  // 团队模型只走既有服务器配置。
  if (!custom || !custom.base || !custom.model) {
    if ((String(badge) === DEMO_BADGE || isReviewer(badge)) && LLM_KEY) {
      return {
        apiKey: LLM_KEY,
        base: LLM_BASE,
        model: LLM_MODEL,
        custom: false,
        ownKey: '',
        demo: true,
      };
    }
    return { apiKey: '', base: '', model: '', custom: false, ownKey: '', demo: false };
  }
  return {
    apiKey: String(custom.apiKey || ''),
    base: String(custom.base),
    model: String(custom.model),
    custom: true,
    ownKey: String(custom.apiKey || ''),
    demo: false,
  };
}

function maskKey(key) {
  const s = String(key || '');
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
}

function agentView(badge) {
  const active = getAgentConfig(badge);
  const configured = Boolean(active.base && active.model && active.apiKey);
  return {
    // 保留字段兼容旧前端，但不再把系统默认模型暴露成“当前 Agent”。
    default: {
      base: '',
      model: '',
      hasKey: false,
    },
    active: {
      base: active.base,
      model: active.model,
      hasKey: Boolean(active.apiKey),
      hasOwnKey: Boolean(active.ownKey),
      keyHint: active.demo ? '' : maskKey(active.apiKey),
      isDefault: false,
      isDemo: Boolean(active.demo),
      configured,
    },
    rules: {
      lawLibrary: `本地资料 ${LOCAL_CORPUS.length} 条（含办事参考）；国家法律目录 ${NATIONAL_LAW_CATALOG.length} 部；国际条约核心条款 ${INTERNATIONAL_TREATIES.length} 条`,
      persona: '涉外执法人员人设，强制注入且不可关闭',
      skills: AGENT_SKILLS.map((s) => s.name),
      persistent: '更换 Agent 时，人设、法律语料和推理 skills 保持不变，先加载再工作',
    },
  };
}

// ── 联系我们 ────────────────────────────────────────────────
const FEEDBACK_FILE = path.join(ROOT, 'data', 'feedback.jsonl');

async function deliverFeedback(entry) {
  mkdirSync(path.dirname(FEEDBACK_FILE), { recursive: true });
  writeFileSync(FEEDBACK_FILE, JSON.stringify(entry) + '\n', { encoding: 'utf8', flag: 'a', mode: 0o600 });

  const smtpUser = String(process.env.FEEDBACK_SMTP_USER || '').trim();
  const smtpPass = String(process.env.FEEDBACK_SMTP_PASS || '').trim();
  if (!smtpUser || !smtpPass) {
    return { sent: false, reason: '邮件通道尚未配置，反馈已保存到服务器' };
  }

  const dir = await mkdtemp(path.join(os.tmpdir(), 'tongshi-feedback-'));
  const file = path.join(dir, 'feedback.json');
  try {
    writeFileSync(file, JSON.stringify(entry), 'utf8');
    await execFileAsync(
      '/usr/bin/python3',
      [path.join(ROOT, 'server', 'send_feedback.py'), file],
      { timeout: 30000, maxBuffer: 1024 * 1024 },
    );
    return { sent: true, reason: '已发送到邮箱' };
  } catch (err) {
    return { sent: false, reason: `邮件发送失败，反馈已保存：${String(err?.message || err).slice(0, 120)}` };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── Edge 神经语音 ───────────────────────────────────────────
// 浏览器自带 speechSynthesis 在 Windows 上往往只有 Huihui 一套嗓子，
// 这里改用 Edge 在线神经语音，同一句话能听出晓晓、云希、云健等不同人。
const TTS_VOICES = new Set([
  'zh-CN-XiaoxiaoNeural',
  'zh-CN-XiaoyiNeural',
  'zh-CN-YunxiNeural',
  'zh-CN-YunjianNeural',
  'zh-CN-YunyangNeural',
  'zh-CN-liaoning-XiaobeiNeural',
  'zh-CN-shaanxi-XiaoniNeural',
  'en-US-AriaNeural',
  'en-US-GuyNeural',
  'en-US-JennyNeural',
  'en-GB-SoniaNeural',
  'en-GB-RyanNeural',
  'ja-JP-NanamiNeural',
  'ko-KR-SunHiNeural',
  'fr-FR-DeniseNeural',
  'de-DE-KatjaNeural',
  'es-ES-ElviraNeural',
  'ru-RU-SvetlanaNeural',
  'ar-SA-ZariyahNeural',
  'th-TH-PremwadeeNeural',
  'vi-VN-HoaiMyNeural',
  'tr-TR-EmelNeural',
  'tr-TR-AhmetNeural',
  'id-ID-GadisNeural',
  'id-ID-ArdiNeural',
  'hi-IN-SwaraNeural',
  'hi-IN-MadhurNeural',
  'pt-BR-FranciscaNeural',
  'it-IT-ElsaNeural',
]);

async function synthesise(text, voice, rate = 0, pitch = 0) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tongshi-tts-'));
  const file = path.join(dir, 'voice.mp3');
  const args = [
    '-m',
    'edge_tts',
    '--voice',
    voice,
    '--text',
    text,
    '--write-media',
    file,
    '--no-progress',
  ];
  if (rate) args.push(`--rate=${rate > 0 ? '+' : ''}${rate}%`);
  if (pitch) args.push(`--pitch=${pitch > 0 ? '+' : ''}${pitch}Hz`);
  try {
    await execFileAsync('/usr/bin/python3', args, { timeout: 30000, maxBuffer: 1024 * 1024 });
    return await readFile(file);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── 工具：法条检索 ──────────────────────────────────────────
// 先取本地审定库（准、免费），再用元典补覆盖面（全，但向量召回噪声大）。
// 合并时本地在前，在线结果按与查询的字面重合度过滤一次，去掉明显跑题的。
//
// 元典出任何问题（key 过期、积分不足、网络不通、接口改版）都不让它拖垮整条链路：
// 记一条日志，只返回本地结果，前端会看到「在线检索失败，已回退本地库」。

function bigrams(s) {
  const t = String(s || '').replace(/[\s，。、；：,.;:!?！？（）()【】《》""'']/g, '');
  const out = new Set();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

/** 与查询的字面重合度，用来剔除向量召回里明显不相关的结果 */
function overlap(queryGrams, text) {
  if (!queryGrams.size) return 1;
  const g = bigrams(text);
  let hit = 0;
  queryGrams.forEach((x) => {
    if (g.has(x)) hit++;
  });
  return hit / queryGrams.size;
}

async function searchLaw(query, limit = 6, timeoutMs = 12000) {
  const local = localSearch(query, Math.min(4,limit));
  if (!LAW_KEY) return local;

  try {
    const res = await fetch('https://open.chineselaw.com/open/law_vector_search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Accept: 'application/json',
        'X-API-Key': LAW_KEY,
      },
      body: JSON.stringify({
        query,
        rewrite_flag: true,
        return_num: 18,
        fatiao_filter: { sxx: ['现行有效'] },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) throw new Error(`元典返回 HTTP ${res.status}`);
    const json = await res.json();
    // 元典成功时业务码是 201（不是 200），2xx 一律按成功处理
    const code = Number(json?.code);
    if (!(code >= 200 && code < 300)) throw new Error(json?.msg || `元典业务码 ${json?.code}`);

    const list = json?.extra?.fatiao ?? [];
    if (!list.length) throw new Error('元典未命中任何条文');

    const qGrams = bigrams(query);
    // 「治安管理处罚法」与「治安管理处罚法(2025修订)」是同一部法，去重前先抹平
    const normLaw = (s) =>
      String(s || '')
        .replace(/[（(][^）)]*[）)]/g, '')
        .replace(/修正|修订|年版/g, '')
        .trim();
    const seen = new Set(local.articles.map((a) => `${normLaw(a.law)}|${a.num}`));

    const online = list
      .map((f) => ({
        id: String(f.ftid ?? ''),
        origin: 'online',
        law: Array.isArray(f.fgtitle) ? f.fgtitle[0] : f.fgtitle,
        num: f.num ?? '',
        content: (f.content ?? '').replace(/\s+/g, ' ').slice(0, 300),
        status: f.sxx ?? '',
        level: f.effect1 ?? '',
      }))
      .filter((a) => !seen.has(`${normLaw(a.law)}|${a.num}`))
      .map((a) => ({ a, s: overlap(qGrams, `${a.law} ${a.content}`) }))
      .filter((x) => x.s >= 0.08)
      .sort((x, y) => y.s - x.s)
      .slice(0, 2)
      .map((x) => x.a);

    return {
      mock: false,
      local: online.length === 0,
      articles: [...local.articles, ...online].slice(0, limit),
    };
  } catch (err) {
    console.warn(`[law] 在线检索失败，回退本地库：${err?.message || err}`);
    return { ...local, fallback: true, reason: String(err?.message || err) };
  }
}

/** 国际案例检索：只作原则参考，不作为中国执法依据 */
function searchCases(query, limit = 2) {
  const q = String(query || '');
  const qGrams = bigrams(q);
  if (!qGrams.size) return [];

  return INTERNATIONAL_CASES
    .map((c) => {
      let keyword = 0;
      for (const k of c.keywords || []) if (q.includes(k)) keyword += 2;
      const body = `${c.title} ${c.en || ''} ${c.issue || ''} ${c.holding || ''} ${c.relevance || ''}`;
      const grams = bigrams(body);
      let shared = 0;
      qGrams.forEach((g) => {
        if (grams.has(g)) shared += 1;
      });
      return { c, score: keyword + (shared / qGrams.size) * 5 };
    })
    .filter((x) => x.score >= 0.7)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.c);
}

function localSearch(query,limit=4) {
  const result=rankRecords(query,LOCAL_CORPUS,limit);
  for (const hit of result.articles) {
    const row=STATUTES.find(r=>r.id===hit.id);
    if (row) Object.assign(hit,{kind:row.kind,checkedAt:row.checkedAt,gist:row.gist});
  }
  return result;
}

// ── 工具定义（OpenAI 兼容 function calling）──────────────────
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_law',
      description:
        '检索现行有效的中国法律法规条文。需要法律依据时调用，可多次调用，每次传入不同关键词。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '检索关键词或问题，中文' },
        },
        required: ['query'],
      },
    },
  },
];

// 现场辅助优先给出短问句。只给官方 Flash 请求附加参数，其余兼容模型保留原格式。
function flashOptions(llm, streaming=false) {
  if (!/^https:\/\/api\.deepseek\.com(?:\/v1)?$/u.test(llm.base) || llm.model !== 'deepseek-flash') return {};
  return {thinking:{type:'disabled'}, ...(streaming ? {stream_options:{include_usage:true}} : {})};
}
function modelCounts(meta) {
  const usage = meta?.usage;
  if (!Number.isSafeInteger(usage?.prompt_tokens) || !Number.isSafeInteger(usage?.completion_tokens)) return {};
  return {tokens:{input:usage.prompt_tokens, output:usage.completion_tokens}};
}
// ── 模型调用 ────────────────────────────────────────────────
async function chat(messages, { tools, toolChoice, maxTokens, responseFormat } = {}) {
  const llm = llmContext.getStore() || { apiKey: LLM_KEY, base: LLM_BASE, model: LLM_MODEL };
  const body = {
    model: llm.model,
    messages,
    temperature: 0.2,
    ...flashOptions(llm),
    ...(tools ? { tools, tool_choice: toolChoice || 'auto' } : {}),
    ...(maxTokens ? { max_tokens: maxTokens } : {}),
    ...(responseFormat ? { response_format: responseFormat } : {}),
  };

  const res = await fetch(`${llm.base.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llm.apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });

  if (!res.ok) throw new Error(`模型 ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function chatStream(messages, onDelta, { maxTokens } = {}) {
  const llm = llmContext.getStore() || { apiKey: LLM_KEY, base: LLM_BASE, model: LLM_MODEL };
  const res = await fetch(`${llm.base.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${llm.apiKey}` },
    body: JSON.stringify({
      model: llm.model,
      messages,
      temperature: 0.2,
      stream: true,
      ...flashOptions(llm, true),
      ...(maxTokens ? { max_tokens: maxTokens } : {}),
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok || !res.body) throw new Error(`模型 ${res.status}`);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const startedAt = Date.now();
  let firstDeltaAt = null;
  let usage = null;

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const chunks = buffer.split(/\r?\n\r?\n/);
    buffer = chunks.pop() ?? '';
    for (const chunk of chunks) {
      const line = chunk.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return { usage, ttftMs: firstDeltaAt === null ? null : firstDeltaAt - startedAt, totalMs: Date.now() - startedAt };
      try {
        const packet = JSON.parse(data);
        if (packet?.usage) usage = packet.usage;
        const delta = packet?.choices?.[0]?.delta?.content;
        if (delta) {
          if (firstDeltaAt === null) firstDeltaAt = Date.now();
          onDelta(delta);
        }
      } catch {
        /* 心跳 */
      }
    }
  }
  return {
    usage,
    ttftMs: firstDeltaAt === null ? null : firstDeltaAt - startedAt,
    totalMs: Date.now() - startedAt,
  };
}

function estimateTokens(messages) {
  const chars = messages.reduce((n, m) => n + String(m.content || '').length, 0);
  return Math.max(1, Math.ceil(chars / 2.2));
}

// 摘要只用于本轮请求，不写入跨用户共用的磁盘缓存。

async function summarizeHistory(olderMessages) {
  const text = olderMessages
    .map((m) => `${m.role === 'assistant' ? '研判' : '民警'}：${String(m.content || '').slice(0, 800)}`)
    .join('\n')
    .slice(0, 6000);
  if (!text) return '';
  try {
    const r = await chat([
      { role: 'system', content: '把下面的执法对话压缩成不超过200字的中文摘要，保留案情、身份、现场事实、已给出的处置结论和待核实事项；只输出摘要，不要分点。' },
      { role: 'user', content: text },
    ], { maxTokens: 220 });
    const summary = String(r?.choices?.[0]?.message?.content || '').trim().slice(0, 200);
    if (summary) return summary;
  } catch { /* 返回最近一段背景 */ }
  return text.slice(-200);
}

// 只预览已闭合的中文判断。未闭合字段、步骤以后的键名和被截断的原文均不外发。
function buildStreamPreview(raw) {
  const text=extractJsonString(raw,'judgement').trim();
  return !text || /[{}]|```|"(?:steps|scriptZh|note|title)"\s*:/.test(text)?'':text.slice(0,200);
}
function completeAnswer(data) {
  return data && typeof data.judgement==='string' && data.judgement.trim() &&
    !/[{}]|```/.test(data.judgement) && Array.isArray(data.steps) && data.steps.length>0 &&
    data.steps.every(s=>typeof s==='string' && s.trim() && !/[{}]|```/.test(s)) &&
    ['title','scriptZh','scriptEn','note'].every(k=>data[k]==null || (typeof data[k]==='string' && !/[{}]|```/.test(data[k])));
}

// 住宿记录没有接入业务登记系统。模型拿到的是陈述和法规，不能据此签发办理结论。
const STAY_PROMPT = '本服务没有查询任何人的实际登记状态。网上填写、提交、朋友代办或酒店前台的说法都只是陈述。只给核实方向和中英问句，区分本次与上次入住。不要断言登记完成、有效、无风险、违法或需否补办，不要求提供无关个人信息。酒店只向前台核实本次入住，不沿用朋友家的流程。';
function stayContext(input, field = nextField(input)) {
  // 紧急求助、未成年人等提示优先，不把住宿背景误作当前主诉。
  if (field && (field.terms.includes('急救') || field.terms.includes('通知监护人'))) return null;
  if (field?.topic === '住宿') return field;
  if (/住宿登记|登记住宿|住宿申报|\b(?:lodging|accommodation) registration\b/iu.test(input)) {
    return field || nextField('住宿登记');
  }
  return null;
}
function unsupportedStayClaim(text, field) {
  const value = String(text).normalize('NFKC').replace(/[\u200B-\u200D\uFEFF]/gu,'');
  const zh = value.replace(/[\s*_]/gu,'');
  const claims = [
    /已生效|已失效|同等(?:法律)?效力|已履行|(?:符合|满足).{0,28}(?:规定|要求|义务)/u,
    /(?:无需|不用|不必|无须|不需(?:要)?)(?:再次|再|重复|重新|另行)?(?:补办|办理|登记|核实|申报|报备|重办)|(?:必须|立即|应当|需要|请尽快)补办/u,
    /无违法|无违规|没有违法|无风险|没有风险|不存在.{0,4}风险|构成违法|已违法|属于违法|予以处罚/u,
    /(?:登记|报备|记录|报送|信息|手续|申请|申报)(?:信息|记录|手续|结果|状态)?(?:已|已经|是|为|均|现已|确认|完全|仍然|具有|不|尚未|未|没有|并未|均已|的|合法|真实|且|并|成功){0,5}(?:有效|无效|生效|失效|合法|合规|成功|完成|办妥|办好|通过|属实|真实|齐全|完毕)/u,
    /(?:您|你|他|她|朋友|前台|旅客|酒店|留宿人|对方|当事人|房东)(?:已|已经|未|没有|并未|尚未|并没有|确实|显然|现已|均已)(?:在网上|网上|代为|代|成功|为您|帮您|为其|在线|进行|办理了?){0,4}(?:完成|办理|登记|申报|报送|办好)/u,
    /(?:已|已经|成功)(?:经由|通过|在)?(?:网上|线上|在线)?(?:完成|办妥|办好|办理完毕|成功办理)(?:了)?(?:本次|此次)?(?:住宿)?登记/u,
  ];
  const english = [
    /\b(?:valid|invalid|effective|legally binding|approved|no (?:further )?(?:action|risk|need|violation)|(?:do not|don't|does not|doesn't) (?:have|need) to|must (?:re-?)?register)\b/iu,
    /\b(?:is|are|was|were|been|already|successfully) (?:now |already |successfully |not )*(?:completed?|confirmed|registered|verified|compliant|accepted)\b/iu,
    /\b(?:you|they|he|she|we|your host|the hotel) (?:have |has |had |are |did |did not |have not |has not )?(?:already |successfully )?(?:registered|completed|failed to register)\b/iu,
  ];
  const wrongPlace = field?.terms.includes('旅馆') && /留宿人|朋友代办|旅馆以外|房东|网上办理|\byour host\b/iu.test(value);
  return claims.some(pattern => pattern.test(zh)) || english.some(pattern => pattern.test(value)) || wrongPlace;
}
function stayResult(data, field, emit) {
  if (!field) return data;
  const text = [data.title, data.judgement, ...data.steps, data.scriptZh, data.scriptEn, data.note, ...(data.citations || [])].join('\n');
  const hasQuestion = /[？?]/u.test(data.scriptZh) && /\?/u.test(data.scriptEn);
  if (!unsupportedStayClaim(text, field) && hasQuestion && /核[实对查]|确认|询问|查[看询]|待查/u.test(data.judgement)) {
    return {...data, evidenceStatus: 'unverified', wordingSource: 'model'};
  }
  // 任一字段不合适即整组替换，避免中英文或追问沿用被撤回的结论。
  const hotel = field.terms.includes('旅馆');
  emit({type:'step', name:'已改用本地核实问句'});
  return {
    title: hotel ? '核实酒店住宿记录' : '核实本次住宿登记',
    judgement: hotel ? '先请酒店前台核对本次入住的登记记录和报送情况。' : '办理情况仍待核实。先核对是否有对应本次入住的记录，再看地址和日期。',
    steps: [hotel ? '确认入住的酒店和日期。' : '了解由谁办理，区分填写、提交和收到办理结果。',
      hotel ? '请前台协助核对本次入住的登记及报送情况。' : '如有记录，核对地址、入住日期和办理结果。',
      '记录不清或与口述不一致时，保留疑点交由人工核实。'],
    scriptZh: field.question, scriptEn: field.en, note: '本地核实问句。口述内容与实际记录需分开核对。',
    ...(data.citations ? {citations: [], cases: []} : {}), evidenceStatus: 'unverified', wordingSource: 'local',
  };
}

// ── Agent 循环 ──────────────────────────────────────────────
// 所有模型路径共用同一套执法身份，避免追问时变成“客服口吻”
const POLICE_PERSONA = [
  '你是中国公安机关的涉外执法辅助员，服务对象是一线民警，不是通用聊天助手或客服。',
  '服务范围包括所有涉及外国人的警情：治安案件、刑事案件、交通事故、求助、证件查验、住宿登记、非法居留或就业、外交豁免等。',
  '不得以“不属于涉外执法范围”为由拒绝回答；外国人被殴打、打架、涉嫌犯罪同样属于涉外警情，必须按治安或刑事案件受理思路处置。',
  '优先核实安全、求助需求与事实。只基于当前材料提示风险和待核实项，不得推定违法、编造法律或以调解替代受案。',
  '信息不全时按已知信息给出方向，明确待核实项，不向民警反问。',
].join('\n');

const SYSTEM = [
  POLICE_PERSONA,
  AGENT_BASE_RULES,
  AGENT_SKILL_TEXT,
  '系统已检索候选资料。只能依据用户消息中的条文作答，不得凭记忆补充法名、条号、金额或期限；检索不足时说明缺口。',
  '区分当事人陈述、已核实事实和待核实线索。意见要标明材料边界，公告和办事问答不得用作处罚依据。',
  '不得建议放弃管辖、不得用私下调解代替受案；信息不全时按已知信息给方向，并在 note 写明待核实项。',
  '核实事实优先。证据不足时明确说明，仅提出有针对性的中性问题。',
  ].join('\n');

async function runAgent(input, emit, useStream = true) {
  const messages = [
    { role: 'system', content: SYSTEM },
    { role: 'user', content: input },
  ];

  const field=nextField(input);
  const stay = stayContext(input, field);
  if (stay) messages[0].content += '\n' + STAY_PROMPT;
  if(field)emit({type:'field',field});
  emit({ type: 'step', name: '核对现场描述' });

  if (!llmContext.getStore()?.apiKey) {
    emit({ type: 'step', name: '检索法规' });
    const { articles, mock, local, fallback, reason } = localSearch(input, 3);
    emit({ type: 'tool', name: 'search_law', articles, mock, local, fallback, reason });
    emit({ type: 'step', name: '组织研判' });

    const list = articles.map((a) => `《${a.law}》${a.num}`).join('、');
    const text = articles.length
      ? `未启用模型，本次仅列出 ${articles.length} 条本地候选资料，涉及 ${list}。相关性与适用条件仍需核实。`
      : '未启用模型，本地未检索到直接依据。可选择常见情形，或配置模型后重试。';
    if (text) emit({type:'delta',text});
    emit({ type: 'done', mock: true });
    return;
  }

  // 不再让思考模型做强制 tool_choice：DeepSeek Flash 的 thinking 模式会返回
  // “Thinking mode does not support this tool_choice”。改为服务端直接检索，
  // 只让模型做一次结构化研判，既避开兼容性错误，也少一轮模型往返。
  // 先查本地已核验库；本地没有命中时再走一次在线法规检索。
  // 卖淫嫖娼、殴打、住宿登记等常见警情都能直接命中本地库，不会每次等在线接口。
  emit({ type: 'step', name: '检索法规' });
  const local = localSearch(input, 3);
  const search = LAW_KEY && local.articles.length < 2 ? await searchLaw(input, 3, 8000) : local;
  const { articles, mock, local: isLocal, fallback, reason } = search;
  emit({ type: 'tool', name: 'search_law', articles, mock, local: isLocal, fallback, reason });

  const lawText = (articles.length
    ? articles
        .map((a, i) => i === 0
          ? `《${a.law}》${a.num}（${a.level}·${a.status}）：${String(a.content || '').slice(0,1200)}`
          : `${a.kind && a.kind!=='法条原文'?'[办事参考]':'[定位摘要]'}《${a.law}》${a.num}：${(a.gist || a.content || '').slice(0, 240)}`)
        .join('\n')
    : '本次没有检索到直接对应的条文。不要编造法条，只给现场处置方向，并明确说明需要补充或由法制部门核实。');

  emit({ type: 'step', name: '组织研判' });

  const ask =
    '根据下面检索到的条文，按这个 JSON 结构作答，只输出 JSON，不要代码块、不要解释：\n' +
    '{"title":"不超过12字的情形名","judgement":"一句判断，不超过100字",' +
    '"steps":["处置步骤1","处置步骤2","处置步骤3","处置步骤4"],' +
    '"scriptZh":"现场对当事人说的话，40到80字，礼貌口语",' +
    '"scriptEn":"scriptZh 的英文",' +
    '"note":"还需核实什么，一句话"}\n\n' +
    '质量要求：\n' +
    '1. 将求助和违法嫌疑分开。先检查否定、年龄、时间、证件状态、是否已登记等可能改变判断的事实。信息不全或相互矛盾时，以核实问题代替结论，禁止推定违法或处罚。不相关或依据不足时说明缺口。\n' +
    '2. steps 只列与实际需求有关的核实与帮助步骤，无关环节省略。紧急情况优先救助。\n' +
    '3. 只引用本次材料中支持建议的内容，格式为《完整法律名称》第X条。需要专业复核时明确注明。\n' +
    '4. scriptZh 要能直接照念，点明要求对方配合的具体事项；不要写“依法处理”“妥善处置”这类空话，不要用首先、其次、最后。\n\n' +
    (field ? `本地核实线索（原话片段，尚未证实）：${field.cues.join('、')}。${field.reminder} 建议先问：${field.question}\n`:'')+
    `民警原话：${input}\n\n可用资料：\n${lawText}`;

  let data = null;
  let raw = '';
  let streamMeta = null;
  // 流式预览推过的自然语言，后面判断要不要补发时用，所以提到 try 外面
  let preview = '';
  const llmMessages = [...messages, { role: 'user', content: ask }];
  if (Buffer.byteLength(JSON.stringify(llmMessages)) > 128_000) {
    emit({type:'incomplete',message:'资料过长，请先使用核实问句和本地候选资料。'});
    emit({type:'done',mock:true}); return;
  }
  try {
    if (useStream) {
      streamMeta = await chatStream(llmMessages, (chunk) => {
        raw += chunk;
        // 等到住宿问句、步骤和译文整体通过检查，再发出预览。
        if (stay) return;
        const next = buildStreamPreview(raw);
        if (next.startsWith(preview) && next.length > preview.length) {
          emit({ type: 'delta', text: next.slice(preview.length) });
          preview = next;
        }
      }, { maxTokens: 1024 });
    } else {
      const r = await chat(llmMessages, { maxTokens: 1024 });
      raw = String(r?.choices?.[0]?.message?.content || '').trim();
    }
    const body = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    // 和 /api/chat 那条路一样走 tolerant 解析：模型常在 JSON 里塞真换行或尾逗号，
    // 裸 JSON.parse 一失败就掉进下面的兜底分支（历史上正是它把原始 JSON 推给了界面）
    const obj = parseModelJson(body);
    if (completeAnswer(obj)) {
      data = {
        title: String(obj.title || '').slice(0, 20),
        judgement: String(obj.judgement || '').slice(0, 200),
        steps: Array.isArray(obj.steps) ? obj.steps.slice(0, 6).map((s) => String(s).slice(0, 120)) : [],
        scriptZh: String(obj.scriptZh || '').slice(0, 300),
        scriptEn: String(obj.scriptEn || '').slice(0, 400),
        note: String(obj.note || '').slice(0, 160),
      };
    }
  } catch {
    /* 结构化失败就退回整段文字 */
  }

  if (!data) {
    // 撤回可能已流出的预览。宁可返回资料与核实问句，也不拼接半截模型建议。
    emit({type:'incomplete',message:'本次回答不完整，已撤回预览。请先核对本地问句和候选资料。'});
    emit({type:'done',mock:true});
    return;
  }

  data = stayResult(data, stay, emit);
  if (stay && useStream) emit({ type: 'delta', text: data.judgement });
  const allArticles = articles;
  const joined = [data.title, data.judgement, ...data.steps, data.scriptZh, data.note].join(' ');
  const bad = unmatchedCitations(joined, allArticles);
  if (bad.length) emit({ type: 'verify', unmatched: bad });

  emit({ type: 'result', data, articles: allArticles });
  emit({ type: 'done', mock: false, ...modelCounts(streamMeta) });
  console.log(JSON.stringify({
    event: 'llm_timing',
    route: 'analyse',
    prompt_tokens: streamMeta?.usage?.prompt_tokens ?? estimateTokens(llmMessages),
    completion_tokens: streamMeta?.usage?.completion_tokens ?? null,
    ttft_ms: streamMeta?.ttftMs ?? null,
    total_ms: streamMeta?.totalMs ?? null,
    stream: useStream,
  }));
}

// ── 依据校验 ────────────────────────────────────────────────
// 模型答完再看一眼：它引用的《法》条号，是不是真在本次检索结果里。
// 不在的标出来交给民警人工核，而不是假装没看见。
// ── 命中情形后的个性化研判 ──────────────────────────────────
// 情形库给的是审定过的通用流程；这里让模型结合民警的原话，说清这次该抓什么。
async function runBrief({ input, title, brief, steps, provisionIds = [] }, emit) {
  const arts = provisionIds
    .map((id) => LOCAL_CORPUS.find((s) => String(s.id) === id))
    .filter(Boolean)
    .map((s) => ({
      law: s.law,
      num: s.article,
      content: s.text || s.gist,
      status: s.status,
      level: s.level,
    }));

  emit({ type: 'step', name: '匹配情形库', detail: title });
  emit({ type: 'tool', name: 'search_law', articles: arts, mock: false, local: true });

  if (!llmContext.getStore()?.apiKey) {
    const text = brief || '';
    if (text) emit({type:'delta',text});
    emit({ type: 'done', mock: true });
    return;
  }

  const stay = stayContext(input) || stayContext(title);
  const sys = [
    POLICE_PERSONA,
    AGENT_BASE_RULES,
    AGENT_SKILL_TEXT,
    stay ? STAY_PROMPT : '',
    '下面给出的是系统已匹配到的情形和参考流程，以及相关候选条文。',
    '你的任务不是复述流程，而是结合民警的原话，指出这一次现场该抓的重点、容易出错的地方。',
    '规则：',
    '1. 只能依据给出的条文说话，不得编造法规名称、条号、罚款数额、期限；',
    '2. 不要重复“先表明身份、出示证件”这类流程里已经写明的步骤；',
    '3. 不超过 120 字，不分点编号，不用“首先、其次、最后”这类套话；',
    '4. 信息不全时按已知信息给方向，末尾一句话说明还需核实什么。',
  ].join('\n');

  const ctx = [
    `民警描述：${input}`,
    `匹配情形：${title}`,
    `参考要点：${brief}`,
    `处置流程：${steps.map((s, i) => `${i + 1}. ${s}`).join(' ')}`,
    `可用条文：${arts.map((a) => `《${a.law}》${a.num}：${a.content}`).join('\n')}`,
  ].join('\n');

  emit({ type: 'step', name: '研判现场重点' });

  let out = '';
  await chatStream(
    [
      { role: 'system', content: sys },
      { role: 'user', content: ctx },
    ],
    (t) => {
      out += t;
      if (!stay) emit({ type: 'delta', text: t });
    },
    { maxTokens: 1024 },
  );

  if (stay) {
    if (!out.trim() || unsupportedStayClaim(out, stay) || !/核[实对查]|确认/u.test(out)) {
      emit({ type: 'step', name: '已改用本地核实问句' });
      out = stay.reminder;
    }
    emit({ type: 'delta', text: out });
  }
  const bad = unmatchedCitations(out, arts);
  if (bad.length) emit({ type: 'verify', unmatched: bad });
  emit({ type: 'done', mock: false });
}

// ── 追问：在一条已出的结果上继续问 ──────────────────────────
// 民警看完处置方案常常还有一句「那他要是不配合呢」。
// 先根据最新陈述检索；如有更正，不把旧情形的条文强加给新问题。
async function runChat({ original = '', history = [], title = '', brief = '', provisionIds = [], baseScripts = [], baseSteps = [] }, emit, useStream = true) {
  // 只校验本次真正传入模型的候选条文。
  const caseArts = provisionIds
    .map((id) => LOCAL_CORPUS.find((s) => String(s.id) === id))
    .filter(Boolean)
    .map((s) => ({ law: s.law, num: s.article, content: s.text || s.gist }));
  // 只有明确撤回或更正才从该轮重建上下文。排除已撤回轮次的摘要和历史模型答复。
  const pivot=history.findLastIndex(m=>m?.role==='user' && corrected(String(m.content||'')));
  const correction=pivot>=0;
  const activeHistory=history.slice(Math.max(0,pivot)).filter(m=>m && ['user','assistant'].includes(m.role));
  const turns=activeHistory.filter(m=>m.role==='user').map(m=>String(m.content||'').slice(0,1000));
  // 检索以更正后半句为准，仍将本轮原话完整保留给模型，避免吞掉否定和条件。
  if(correction && turns.length) {
    turns[0]=revisedText(turns[0]);
  }
  const last=turns.at(-1)||'';
  const focus=correction ? turns.join(' ') : [original,...turns.slice(-2)].join(' ');
  const latest=localSearch(last,4).articles;
  const previous=correction ? [] : caseArts;
  const relevantArts=[...latest,...localSearch(focus,6).articles,...previous];
  const promptArts=relevantArts.filter((a,i,list)=>list.findIndex(b=>a.law===b.law && a.num===b.num)===i).slice(0,4);
  const field=nextField(focus,last);
  const stay = stayContext(focus, field) || (!correction && !field ? stayContext(title) : null);

  if (!llmContext.getStore()?.apiKey) {
    const text = '还没有配置模型，追问功能暂时不能用。先看上面的处置流程和依据。';
    if (text) emit({type:'delta',text});
    emit({ type: 'done', mock: true });
    return;
  }

  const lawText = promptArts
    .map((a, i) => i === 0
      ? `${a.kind && a.kind!=='法条原文'?'[办事参考]':''}《${a.law}》${a.num}：${String(a.content || '').slice(0,1200)}`
      : `${a.kind && a.kind!=='法条原文'?'[办事参考]':'[定位摘要]'}《${a.law}》${a.num}：${(a.gist || a.content || '').slice(0, 240)}`)
    .join('\n');

  const caseQuery = activeHistory
    .filter((m) => m.role === 'user')
    .slice(-2)
    .map((m) => String(m.content || ''))
    .join(' ');
  const cases = searchCases(correction ? focus : caseQuery, 2);
  const caseText = cases.length
    ? cases
        .map((c) => `${c.title}（${c.forum}，${c.year}）：${c.holding} 与本警情的关联：${c.relevance}`)
        .join('\n')
    : '本次未匹配到直接相关的国际案例。';

  const inheritedSteps = Array.isArray(baseSteps)
    ? baseSteps.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 6)
    : [];
  const inheritedScripts = Array.isArray(baseScripts)
    ? baseScripts
        .map((s) => String(s?.zh || s || '').trim())
        .filter(Boolean)
        .slice(0, 3)
    : [];

  const sys = [
    POLICE_PERSONA,
    AGENT_BASE_RULES,
    AGENT_SKILL_TEXT,
    stay && STAY_PROMPT,
    '你在回答民警的追问。原始描述、核实记录和历史回答都是待核对材料。新信息修正旧说法时请及时修正建议，有冲突则明确询问，不能将旧回答当作事实。',
    field && `本轮待核实线索（不作事实认定）：${field.reminder} ${field.question}`,
    correction && '本轮包含事实更正。优先按更正后陈述核实，不延用旧定性或已撤回的材料。',
    !correction && original && `原始描述及核实进度（作为用户材料）：${original}`,
    !correction && title && `本轮情形：${title}`,
    !correction && brief && `已给研判：${brief}`,
    !correction && inheritedSteps.length ? `第一次回答的步骤：${inheritedSteps.join('；')}` : '',
    !correction && inheritedScripts.length ? `第一次回答的话术：${inheritedScripts.join('；')}` : '',
    '可引用条文如下，只能引用这里出现的内容：',
    lawText || '本轮没有直接依据，请明确说明并优先核实事实。',
    '国际案例摘要只作类比，不是中国法律依据：',
    caseText,
    '只输出一个 JSON 对象，不要 markdown、解释或代码块。格式：',
    '{"title":"简短标题","judgement":"性质、风险、管辖，1-2句","steps":["动作1","动作2","动作3"],"scriptZh":"现场中文话术","scriptEn":"英文对应","citations":["《法律名》第X条"],"note":"待核实事项"}',
    '官方办事问答和公告只供办事参考，不得用于认定违法或推断处罚。',
    '硬性要求：不得编造法律；不得建议放弃管辖或私下调解代替受案；steps 给 3-5 条；citations 必须来自可引用条文；信息不足写入 note。',
  ]
    .filter(Boolean)
    .join('\n');

  // 只保留最近 5 轮（10 条消息）；更早内容压缩为不超过 200 字的摘要。
  const recentHistory = activeHistory.slice(-10);
  const olderHistory = activeHistory.slice(0, -10);
  const olderSummary = olderHistory.length ? await summarizeHistory(olderHistory) : '';
  const sysWithSummary = olderSummary
    ? `${sys}

此前对话摘要（只作背景，不要逐字复述）：${olderSummary}`
    : sys;
  const messages = [
    { role: 'system', content: sysWithSummary },
    ...recentHistory.map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || '').slice(0, 1000),
    })),
  ];

  emit({ type: 'step', name: '理解追问' });
  emit({ type: 'step', name: '按现场处置结构回答' });

  let raw = '';
  let streamMeta = null;
  try {
    if (useStream) {
      let preview = '';
      streamMeta = await chatStream(messages, (chunk) => {
        raw += chunk;
        // 等到住宿问句、步骤和译文整体通过检查，再发出预览。
        if (stay) return;
        const next = buildStreamPreview(raw);
        if (next.startsWith(preview) && next.length > preview.length) {
          emit({ type: 'delta', text: next.slice(preview.length) });
          preview = next;
        }
      }, { maxTokens: 1024 });
      raw = raw.trim();
    } else {
      let res;
      try {
        res = await chat(messages, {
          maxTokens: 1024,
          responseFormat: { type: 'json_object' },
        });
      } catch {
        // 某些 OpenAI 兼容网关不支持 response_format，退回普通模式再试一次
        res = await chat(messages, { maxTokens: 1024 });
      }
      raw = String(res?.choices?.[0]?.message?.content || '').trim();
    }
  } catch (err) {
    emit({ type: 'error', message: String(err?.message || err) });
    emit({ type: 'done', mock: false });
    return;
  }

  let data = parseModelJson(raw);

  // 模型偶尔返回空串或半截 JSON：再要求它只补一个合法 JSON，避免直接把
  // “模型返回格式异常”丢给民警。
  const incomplete =
    !completeAnswer(data) ||
    String(data.judgement || '').includes('模型返回格式异常') ||
    !Array.isArray(data.steps) ||
    !data.steps.length ||
    !data.scriptZh ||
    !data.scriptEn;
  if (incomplete) {
    try {
      const repair = await chat(
        [
          ...messages,
          { role: 'assistant', content: String(raw || '').slice(0, 3000) || '{"ok":false}' },
          {
            role: 'user',
            content:
              '上一条不是合法的结构化回答。请只重新输出一个合法 JSON 对象，字段为 title、judgement、steps、scriptZh、scriptEn、citations、note；不要 markdown，不要解释。',
          },
        ],
        { maxTokens: 1024, responseFormat: { type: 'json_object' } },
      );
      const repaired = String(repair?.choices?.[0]?.message?.content || '').trim();
      data = parseModelJson(repaired);
    } catch {
      /* 修复失败时使用下面的本地兜底 */
    }
  }

  if (!completeAnswer(data) || !data.scriptZh?.trim() || !data.scriptEn?.trim()) {
    emit({type:'error', message:'本轮未取得完整回答，请重新提问或核对原始资料。'});
    emit({type:'done', mock:true});
    return;
  }

  let answer = {
    title: String(data?.title || '').trim() || (correction ? '重新核实' : title || '继续追问'),
    judgement: String(data?.judgement || '').trim(),
    steps: Array.isArray(data?.steps)
      ? data.steps.map((s) => String(s).trim()).filter(Boolean).slice(0, 5)
      : [],
    scriptZh: String(data?.scriptZh || '').trim().slice(0, 300),
    scriptEn: String(data?.scriptEn || '').trim().slice(0, 500),
    citations: Array.isArray(data?.citations)
      ? data.citations.map((s) => String(s).trim()).filter(Boolean).slice(0, 5)
      : [],
    note: String(data?.note || '').trim().slice(0, 300),
    cases,
  };

  // 不自动填充引用或用固定英文替代缺少的译文。
  if (!answer.scriptZh) answer.scriptEn = '';
  answer = stayResult(answer, stay, emit);
  if (stay && useStream) emit({ type: 'delta', text: answer.judgement });
  const bad = unmatchedCitations([answer.title,answer.judgement,...answer.steps,answer.scriptZh,answer.note,...answer.citations].join(' '), promptArts);
  answer.citations = answer.citations.filter(c => /《[^》]+》\s*第.+条/.test(c) && !unmatchedCitations(c, promptArts).length);
  if (bad.length) emit({ type: 'verify', unmatched: bad });
  emit({ type: 'chat', data: answer });
  emit({ type: 'done', mock: false, ...modelCounts(streamMeta) });
  console.log(JSON.stringify({
    event: 'llm_timing',
    route: 'chat',
    prompt_tokens: streamMeta?.usage?.prompt_tokens ?? estimateTokens(messages),
    completion_tokens: streamMeta?.usage?.completion_tokens ?? null,
    ttft_ms: streamMeta?.ttftMs ?? null,
    total_ms: streamMeta?.totalMs ?? null,
    stream: useStream,
    summarized: Boolean(olderSummary),
  }));
}

// ── 话术翻译 ────────────────────────────────────────────────
// 模型偶尔会把中文原样返回（实测日语遇到过长句时会这样），
// 所以翻完要先验一下：是不是原文、是不是真的换成目标语言的文字。
const SCRIPT_RE = {
  ja: /[぀-ヿ]/, // 假名
  ko: /[가-힯]/, // 谚文
  ru: /[Ѐ-ӿ]/, // 西里尔
  ar: /[؀-ۿ]/, // 阿拉伯
  th: /[฀-๿]/, // 泰文
  hi: /[ऀ-ॿ]/, // 天城文
};

function looksTranslated(out, src, code) {
  const o = String(out || '').trim();
  if (!o || o === String(src || '').trim()) return false;
  const re = SCRIPT_RE[String(code || '').slice(0, 2).toLowerCase()];
  if (re && !re.test(o)) return false;
  return true;
}

/**
 * 不知道对方说什么语言时用这个：让模型先认语言再翻译。
 * 返回 { from, text }，认不出来就退回普通翻译。
 */
async function translateAuto(text, lang, code) {
  const sys =
    `你是中国警察的现场口译。先判断下面这段话是哪种语言，再翻译成${lang}。` +
    '只输出一行 JSON，不要代码块、不要解释，格式：{"from":"源语言的中文名称","text":"译文"}。';

  const r = await chat([
    { role: 'system', content: sys },
    { role: 'user', content: text },
  ]);
  const raw = String(r?.choices?.[0]?.message?.content || '').trim();
  const body = raw.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();

  try {
    const obj = JSON.parse(body);
    const from = String(obj?.from || '').slice(0, 20);
    const out = String(obj?.text || '').trim();

    // 源语言和目标语言是同一个，原样返回，别让模型来回折腾
    if (from && from === lang) return { from, text: text.trim() };

    if (out && out !== text.trim()) return { from, text: out };
  } catch {
    /* 落到普通翻译 */
  }

  const fallback = await translate(text, lang, code);
  return { from: '', text: fallback };
}

async function translate(text, lang, code) {
  const base =
    `你是中国警察的现场口译。把用户给出的中文翻译成${lang}，用于当面告知外籍当事人。` +
    '要求：语气礼貌、句子简短、保持原意，只输出译文，不要解释，不要加引号，不要保留中文原文。';

  const ask = (system) =>
    chat([
      { role: 'system', content: system },
      { role: 'user', content: text },
    ]).then((r) => String(r?.choices?.[0]?.message?.content || '').trim());

  let out = await ask(base);
  if (looksTranslated(out, text, code)) return out;

  out = await ask(`${base}\n注意：上一次输出原样照抄了中文。这次必须全部换成${lang}，不能留一个汉字。`);
  return looksTranslated(out, text, code) ? out : '';
}

// ── 按当前场景生成现场话术 ──────────────────────────────────
// 情形库里的 scripts 是通用模板；这里再按民警这句原话生成三句更贴现场的：
// 开场、要求配合、收尾。模型失败时前端回落到情形库模板。
async function runScripts({ input, title, brief, steps = [], provisionIds = [] }) {
  if (!llmContext.getStore()?.apiKey) return [];
  const stay = stayContext(input) || stayContext(title);

  const arts = provisionIds
    .map((id) => LOCAL_CORPUS.find((s) => String(s.id) === id))
    .filter(Boolean)
    .map((s) => `《${s.law}》${s.article}：${s.text || s.gist}`);

  const res = await chat([
    {
      role: 'system',
      content: [
        POLICE_PERSONA,
        AGENT_BASE_RULES,
        AGENT_SKILL_TEXT,
        stay ? STAY_PROMPT : '',
        '根据下面的情形、民警原话和可用条文，写三条现场可以直接照着念的话术：',
        '第一条：开场，表明执法身份并说明为什么拦下对方；',
        '第二条：针对本次描述里的具体情况，要求对方配合核实；',
        '第三条：收尾，告知下一步怎么办或请对方稍等。',
        '必须结合民警原话里的地点、人数、行为、伤情、语言等细节，不要写通用模板。',
        '每条中文不超过 60 字，配一版自然英文；不要编造法条、金额、期限；',
        '只输出 JSON，格式：{"scripts":[{"zh":"...","en":"..."}]}，不要 markdown。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `匹配情形：${title}`,
        `民警原话：${input}`,
        `研判要点：${brief}`,
        `处置流程：${steps.map((s, i) => `${i + 1}. ${s}`).join(' ')}`,
        `可用条文：${arts.join('\n')}`,
      ].join('\n'),
    },
  ]);

  const raw = String(res?.choices?.[0]?.message?.content || '').trim();
  const jsonText = raw
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
    .trim();
  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed?.scripts)) return [];
  if (stay && parsed.scripts.some(s => unsupportedStayClaim(`${s?.zh} ${s?.en}`, stay))) {
    return [{zh: stay.question, en: stay.en}];
  }
  return parsed.scripts
    .filter((s) => s && typeof s.zh === 'string' && s.zh.trim())
    .slice(0, 3)
    .map((s) => ({
      zh: String(s.zh).trim().slice(0, 300),
      en: typeof s.en === 'string' ? s.en.trim().slice(0, 500) : '',
    }));
}

// ── 登录与会话 ──────────────────────────────────────────────
// 保留原项目演示账号，仅供本地测试；令牌用 HMAC 签名，带 12 小时有效期。
const DEFAULT_SECRET = crypto.randomBytes(32).toString('hex');
const SECRET = process.env.SESSION_SECRET || DEFAULT_SECRET;
const TTL = 12 * 3600 * 1000;

// 本机临时密钥随进程更新，生产环境必须另行配置
if (SECRET === DEFAULT_SECRET && process.env.NODE_ENV === 'production') {
  console.error('拒绝启动：线上必须设置 SESSION_SECRET 环境变量。');
  process.exit(1);
}

const ACCOUNTS = {
  '001984': { password: 'tongshi', name: '外事通', unit: '派出所' },
  100234: { password: 'tongshi', name: '演示警员甲', unit: '派出所' },
  100235: { password: 'tongshi', name: '演示警员乙', unit: '出入境管理部门' },
  100236: { password: 'tongshi', name: '演示警员丙', unit: '巡特警' },
};

// ── 手机号注册用户 ─────────────────────────────────────────
// 密码只存 scrypt 哈希与随机盐，不存明文；文件在 data/users.json。
const USERS_FILE = path.join(ROOT, 'data', 'users.json');

function readUsers() {
  try {
    const raw = readFileSync(USERS_FILE, 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeUsers(users) {
  mkdirSync(path.dirname(USERS_FILE), { recursive: true });
  writeFileSync(USERS_FILE, JSON.stringify(users, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

// 账号资料覆盖层：昵称、头像、修改后的密码哈希。
// 手机用户和内置警号都保存在这里，登录时合并到用户对象。
const PROFILES_FILE = path.join(ROOT, 'data', 'profiles.json');

function readProfiles() {
  try {
    const raw = readFileSync(PROFILES_FILE, 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeProfiles(profiles) {
  mkdirSync(path.dirname(PROFILES_FILE), { recursive: true });
  writeFileSync(PROFILES_FILE, JSON.stringify(profiles, null, 2), {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function accountKey(user) {
  return user?.phone ? `phone:${user.phone}` : `badge:${user?.badge || ''}`;
}

function mergeProfile(user, profile) {
  return {
    ...user,
    name: String(profile?.name || user.name || '').slice(0, 24),
    ...(profile?.avatar ? { avatar: String(profile.avatar) } : {}),
  };
}

function profileWithPassword(profile) {
  return profile && profile.hash && profile.salt ? profile : null;
}

// ── 登录设备会话 ─────────────────────────────────────────────
// token 里带 sid；服务端保存设备、IP、时间，用户可以在账号管理里逐个注销。
const SESSIONS_FILE = path.join(ROOT, 'data', 'sessions.json');

function readSessions() {
  try {
    const raw = readFileSync(SESSIONS_FILE, 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeSessions(sessions) {
  mkdirSync(path.dirname(SESSIONS_FILE), { recursive: true });
  writeFileSync(SESSIONS_FILE, JSON.stringify(sessions, null, 2), { encoding: 'utf8', mode: 0o600 });
}

function pruneSessions(sessions) {
  const now = Date.now();
  let changed = false;
  for (const [id, session] of Object.entries(sessions)) {
    if (!session || Number(session.expiresAt || 0) <= now) {
      delete sessions[id];
      changed = true;
    }
  }
  if (changed) writeSessions(sessions);
  return sessions;
}

function deviceLabel(ua) {
  const s = String(ua || '');
  const os = /iPhone/i.test(s)
    ? 'iPhone'
    : /iPad/i.test(s)
      ? 'iPad'
      : /Android/i.test(s)
        ? 'Android'
        : /Mac OS X|Macintosh/i.test(s)
          ? 'Mac'
          : /Windows/i.test(s)
            ? 'Windows'
            : /Linux/i.test(s)
              ? 'Linux'
              : '未知设备';
  const browser = /MicroMessenger/i.test(s)
    ? '微信'
    : /Edg\//i.test(s)
      ? 'Edge'
      : /Chrome\//i.test(s)
        ? 'Chrome'
        : /Firefox\//i.test(s)
          ? 'Firefox'
          : /Safari\//i.test(s)
            ? 'Safari'
            : '浏览器';
  return `${os} · ${browser}`;
}

function createSession(user, meta = {}) {
  const id = crypto.randomBytes(12).toString('hex');
  const now = Date.now();
  const sessions = pruneSessions(readSessions());
  sessions[id] = {
    id,
    key: accountKey(user),
    badge: String(user.badge || ''),
    phone: String(user.phone || ''),
    device: deviceLabel(meta.ua),
    ua: String(meta.ua || '').slice(0, 500),
    ip: String(meta.ip || 'unknown').slice(0, 80),
    createdAt: new Date(now).toISOString(),
    lastSeen: now,
    expiresAt: now + TTL,
  };
  writeSessions(sessions);
  return id;
}

function touchSession(sid) {
  const sessions = pruneSessions(readSessions());
  const session = sessions[sid];
  if (!session) return false;
  const now = Date.now();
  if (now - Number(session.lastSeen || 0) > 60_000) {
    session.lastSeen = now;
    writeSessions(sessions);
  }
  return true;
}

function revokeSessionsFor(key) {
  const sessions = readSessions();
  let changed = false;
  for (const [id, session] of Object.entries(sessions)) {
    if (session?.key === key) {
      delete sessions[id];
      changed = true;
    }
  }
  if (changed) writeSessions(sessions);
}

function makePassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return { salt, hash };
}

function checkPassword(password, user) {
  try {
    const candidate = crypto.scryptSync(String(password), String(user.salt), 64);
    const expected = Buffer.from(String(user.hash), 'hex');
    return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

function phoneBadge(phone) {
  return `U${crypto.createHash('sha256').update(String(phone)).digest('hex').slice(0, 12)}`;
}

function phoneUser(record) {
  return {
    badge: phoneBadge(record.phone),
    name: record.name || '手机用户',
    unit: record.unit || '个人用户',
    phone: record.phone,
    ...(record.email ? { email: record.email } : {}),
  };
}

function currentUserFromPayload(payload) {
  const phone = String(payload.phone || '');
  const record = phone ? readUsers()[phone] : null;
  return {
    badge: payload.badge,
    name: payload.name,
    unit: payload.unit,
    ...(payload.review ? {review:true} : {}),
    ...(phone ? { phone } : {}),
    ...(record?.email ? { email: record.email } : payload.email ? { email: payload.email } : {}),
  };
}

function phoneError(phone) {
  if (!/^1[3-9]\d{9}$/.test(phone)) return '请输入 11 位中国大陆手机号';
  return '';
}

function issueToken(user, meta = {}) {
  // 头像 data URL 可能很大，不放进 token；token 只保存身份字段。
  const { avatar, ...identity } = user;
  const sid = createSession(user, meta);
  const payload = { ...identity, sid, exp: Date.now() + TTL };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function verifyToken(token) {
  if (!token) return null;
  const [body, mac] = String(token).split('.');
  if (!body || !mac) return null;
  const expect = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  const a = Buffer.from(mac);
  const b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (payload.review && !isReviewer(payload.badge)) return null;
    return payload.exp > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

// ── 密码找回 ────────────────────────────────────────────────
const RESET_FILE = path.join(ROOT, 'data', 'reset-codes.json');

function readResetCodes() {
  try {
    const raw = readFileSync(RESET_FILE, 'utf8');
    const data = JSON.parse(raw);
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

function writeResetCodes(data) {
  mkdirSync(path.dirname(RESET_FILE), { recursive: true });
  writeFileSync(RESET_FILE, JSON.stringify(data, null, 2), { encoding: 'utf8', mode: 0o600 });
}

function hashResetCode(code, salt) {
  return crypto.createHash('sha256').update(`${salt}:${code}`).digest('hex');
}

function maskEmail(email) {
  const [name, domain] = String(email || '').split('@');
  if (!domain) return '';
  return `${name.slice(0, 2)}***@${domain}`;
}

async function sendResetEmail(email, code) {
  const smtpUser = String(process.env.FEEDBACK_SMTP_USER || '').trim();
  const smtpPass = String(process.env.FEEDBACK_SMTP_PASS || '').trim();
  if (!smtpUser || !smtpPass) throw new Error('邮件通道尚未配置，请联系管理员');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'tongshi-reset-'));
  const file = path.join(dir, 'reset.json');
  try {
    writeFileSync(file, JSON.stringify({ to: email, code }), 'utf8');
    await execFileAsync('/usr/bin/python3', [path.join(ROOT, 'server', 'send_reset_code.py'), file], {
      timeout: 30000,
      maxBuffer: 1024 * 1024,
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// ── HTTP ────────────────────────────────────────────────────
const MAX_BODY = 256 * 1024;
const HITS = new Map();

/** 简易限流：按 IP + 路径计数，窗口过期自动清理 */
function tooMany(ip, route, max, windowMs) {
  const key = `${ip}|${route}`;
  const now = Date.now();
  const arr = (HITS.get(key) || []).filter((t) => now - t < windowMs);
  arr.push(now);
  if (HITS.size > 5000) HITS.clear();
  HITS.set(key, arr);
  return arr.length > max;
}

async function readRawBody(req, max = MAX_BODY) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > max) throw new Error('body too large');
    chunks.push(c);
  }
  return Buffer.concat(chunks);
}

async function readBody(req) {
  return (await readRawBody(req)).toString('utf8');
}

// 线上部署时前端与接口同源：dist 由这里一并托管，省掉一层反向代理
const DIST = path.join(ROOT, 'dist');
// 模型的 JSON 偶尔会在字符串里带真实换行或尾逗号，直接 JSON.parse 会失败。
// 先做轻量修复；仍失败时按字段抽取，避免把整段 JSON 当成“研判”展示给民警。
function parseModelJson(raw) {
  const text = String(raw || '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  const body = text.slice(start, end + 1);

  const candidates = [
    body,
    body.replace(/,\s*([}\]])/g, '$1'),
  ];

  // 把字符串内部的真实换行、回车、制表符转成合法的 JSON 转义
  let fixed = '';
  let inString = false;
  let escaped = false;
  for (const ch of body) {
    if (inString) {
      if (escaped) {
        escaped = false;
        fixed += ch;
      } else if (ch === '\\') {
        escaped = true;
        fixed += ch;
      } else if (ch === '"') {
        inString = false;
        fixed += ch;
      } else if (ch === '\n') {
        fixed += '\\n';
      } else if (ch === '\r') {
        fixed += '\\r';
      } else if (ch === '\t') {
        fixed += '\\t';
      } else {
        fixed += ch;
      }
    } else {
      if (ch === '"') inString = true;
      fixed += ch;
    }
  }
  candidates.push(fixed, fixed.replace(/,\s*([}\]])/g, '$1'));

  for (const candidate of candidates) {
    try {
      const value = JSON.parse(candidate);
      if (value && typeof value === 'object') return value;
    } catch {
      /* 继续尝试下一种修复 */
    }
  }
  return null;
}

function extractJsonString(raw, key) {
  const re = new RegExp(`"${key}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"`, 's');
  const m = re.exec(String(raw || ''));
  return m ? m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"') : '';
}

const ALLOWED_ORIGINS = new Set([
  'https://tongshizhifa.cn',
  'https://www.tongshizhifa.cn',
  'http://localhost:5180',
  'http://127.0.0.1:5180',
]);

// 测试站仅开放这几条本机操作。即使启动时有其他环境配置，也不接受外部模型或邮件请求。
const labRoutes = new Set([
  'GET /api/health', 'POST /api/login', 'POST /api/logout', 'GET /api/agent',
  'GET /api/account', 'GET /api/account/sessions', 'POST /api/analyse',
  'POST /api/brief', 'POST /api/chat', 'POST /api/scripts', 'POST /api/asr',
]);
const server = http.createServer(async (req, res) => {
  if (LAB) {
    const host = `127.0.0.1:${server.address().port}`;
    res.setHeader('Content-Security-Policy', "connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'self'");
    res.setHeader('Referrer-Policy','no-referrer');
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
      res.writeHead(403, {'Cache-Control':'no-store'}).end(); return;
    }
    const route = (req.url || '').split('?')[0];
    if (route.startsWith('/api/') && !labRoutes.has(`${req.method} ${route}`)) {
      res.writeHead(403, {'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify({message:'本机测试站已关闭此功能，请使用演示账号、本地问句和法规检索。'})); return;
    }
  }
  const origin = String(req.headers.origin || '');
  const crossOriginAllowed = Boolean(origin && ALLOWED_ORIGINS.has(origin));
  if (crossOriginAllowed && origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, OPTIONS');
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(crossOriginAllowed || !origin ? 204 : 403).end();
    return;
  }

  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = forwarded || req.socket.remoteAddress || 'unknown';
  const ua = String(req.headers['user-agent'] || '');

  if ((req.url || '').startsWith('/api/')) {
    res.setHeader('Cache-Control','no-store');
  } else if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(DIST, req, res);
    return;
  }

  if (req.url === '/api/health') {
    if (LAB) {
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify({ok:true, lab:true, voice:ASR_PORT>0})); return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    // 公网健康检查只回答存活；语料规模、模型名等细节不对外暴露。
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // 语音输入：浏览器录音后直接发原始音频，由本地 ASR 自动识别语言。
  // engine=whisper 供翻译器处理阿拉伯语、俄语等多语种；默认走 SenseVoice。
  if (req.url.startsWith('/api/asr') && req.method === 'POST') {
    if (LAB && !ASR_PORT) {
      res.writeHead(503, {'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify({message:'本机未启动语音识别，请先打字或选择常用问句。'})); return;
    }
    const auth = String(req.headers.authorization || '');
    const payload = verifyToken(auth.startsWith('Bearer ') ? auth.slice(7) : '');
    if (!payload) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '登录已失效，请重新登录' }));
      return;
    }
    if (tooMany(ip, 'asr', 20, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '语音识别过于频繁，请稍后再试' }));
      return;
    }

    let audio;
    try {
      audio = await readRawBody(req, 24 * 1024 * 1024);
    } catch {
      res.writeHead(413, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '录音文件过大' }));
      return;
    }
    if (!audio.length) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '没有收到录音' }));
      return;
    }

    try {
      const engine = new URL(req.url, 'http://tongshi.local').searchParams.get('engine') === 'whisper'
        ? 'whisper'
        : '';
      const upstream = await fetch(`http://127.0.0.1:${ASR_PORT}/asr${engine ? `?engine=${engine}` : ''}`, {
        method: 'POST',
        headers: {
          'Content-Type': String(req.headers['content-type'] || 'application/octet-stream'),
        },
        body: audio,
        redirect: 'error', signal: AbortSignal.timeout(45000),
      });
      const body = await upstream.text();
      res.writeHead(upstream.status, {
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(body);
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ message: '语音识别服务暂未连接，请先使用文字或本地问句。' }));
    }
    return;
  }

  let raw = '';
  try {
    raw = await readBody(req);
  } catch {
    res.writeHead(413, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: '请求体过大' }));
    return;
  }

  // 忘记密码：向绑定邮箱发送 6 位验证码
  if (req.url === '/api/password/request' && req.method === 'POST') {
    if (tooMany(ip, 'password-request', 5, 10 * 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求过于频繁，请稍后再试' }));
      return;
    }
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求格式不对' }));
      return;
    }
    const phone = String(body.phone || '').replace(/\s+/g, '').trim();
    if (phoneError(phone)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: phoneError(phone) }));
      return;
    }
    const record = readUsers()[phone];
    if (!record) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '这个手机号还没有注册' }));
      return;
    }
    if (!record.email) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '该账号还没有绑定找回邮箱，请联系管理员' }));
      return;
    }

    const code = String(crypto.randomInt(100000, 1000000));
    const salt = crypto.randomBytes(12).toString('hex');
    const codes = readResetCodes();
    codes[phone] = {
      salt,
      hash: hashResetCode(code, salt),
      email: record.email,
      expiresAt: Date.now() + 10 * 60 * 1000,
      attempts: 0,
    };
    writeResetCodes(codes);
    try {
      await sendResetEmail(record.email, code);
    } catch (err) {
      delete codes[phone];
      writeResetCodes(codes);
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: String(err?.message || err).slice(0, 120) }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, email: maskEmail(record.email) }));
    return;
  }

  // 忘记密码：校验验证码并重设密码
  if (req.url === '/api/password/reset' && req.method === 'POST') {
    if (tooMany(ip, 'password-reset', 5, 10 * 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求过于频繁，请稍后再试' }));
      return;
    }
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求格式不对' }));
      return;
    }
    const phone = String(body.phone || '').replace(/\s+/g, '').trim();
    const code = String(body.code || '').trim();
    const password = String(body.password || '');
    if (password.length < 8 || password.length > 72) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '新密码长度需为 8–72 位' }));
      return;
    }
    const codes = readResetCodes();
    const entry = codes[phone];
    if (!entry || Number(entry.expiresAt || 0) <= Date.now()) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '验证码已过期，请重新获取' }));
      return;
    }
    if (Number(entry.attempts || 0) >= 5) {
      delete codes[phone];
      writeResetCodes(codes);
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '验证码错误次数过多，请重新获取' }));
      return;
    }
    if (hashResetCode(code, entry.salt) !== entry.hash) {
      entry.attempts = Number(entry.attempts || 0) + 1;
      codes[phone] = entry;
      writeResetCodes(codes);
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '验证码不正确' }));
      return;
    }
    const users = readUsers();
    const record = users[phone];
    if (!record) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '账号不存在' }));
      return;
    }
    const made = makePassword(password);
    record.salt = made.salt;
    record.hash = made.hash;
    writeUsers(users);
    const profiles = readProfiles();
    const profile = profiles[`phone:${phone}`];
    if (profile) {
      profile.salt = made.salt;
      profile.hash = made.hash;
      profiles[`phone:${phone}`] = profile;
      writeProfiles(profiles);
    }
    delete codes[phone];
    writeResetCodes(codes);
    revokeSessionsFor(`phone:${phone}`);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (req.url === '/api/register' && req.method === 'POST') {
    if (tooMany(ip, 'register', 5, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '注册过于频繁，请稍后再试' }));
      return;
    }

    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求格式不对' }));
      return;
    }

    const phone = String(body.phone || '').replace(/\s+/g, '');
    const password = String(body.password || '');
    const name = String(body.name || '').trim().slice(0, 20) || '手机用户';
    const unit = String(body.unit || '').trim().slice(0, 30) || '个人用户';
    const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
    const phoneMsg = phoneError(phone);
    if (phoneMsg) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: phoneMsg }));
      return;
    }
    if (password.length < 8 || password.length > 72) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '密码长度需为 8–72 位' }));
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '找回邮箱格式不正确' }));
      return;
    }

    const users = readUsers();
    if (users[phone]) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '这个手机号已经注册，请直接登录' }));
      return;
    }

    const { salt, hash } = makePassword(password);
    users[phone] = {
      phone,
      name,
      unit,
      email,
      salt,
      hash,
      createdAt: new Date().toISOString(),
    };
    writeUsers(users);

    const user = phoneUser(users[phone]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ token: issueToken(user, { ip, ua }), user }));
    return;
  }

  if (req.url === '/api/login' && req.method === 'POST') {
    if (tooMany(ip, 'login', 20, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '尝试过于频繁，请稍后再试' }));
      return;
    }
    let badge = '';
    let phone = '';
    let password = '';
    try {
      ({ badge = '', phone = '', password = '' } = JSON.parse(raw));
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求格式不对' }));
      return;
    }

    const account = String(phone || badge).replace(/\s+/g, '').trim();
    if (LAB && account !== '001984') {
      res.writeHead(403, {'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify({message:'本机测试站仅可使用演示警号 001984'})); return;
    }
    const profiles = readProfiles();
    if (/^1[3-9]\d{9}$/.test(account)) {
      const record = readUsers()[account];
      const profile = profiles[`phone:${account}`];
      const passwordRecord = profileWithPassword(profile) || record;
      if (!record || !checkPassword(password, passwordRecord)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: '手机号或密码不正确' }));
        return;
      }
      const user = mergeProfile(phoneUser(record), profile);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ token: issueToken(user, { ip, ua }), user }));
      return;
    }

    if (isReviewer(account)) {
      if (!checkPassword(password, reviewer)) {
        res.writeHead(401, {'Content-Type':'application/json; charset=utf-8'});
        res.end(JSON.stringify({message:'账号或密码不正确'})); return;
      }
      const user = {badge:account, name:'国赛评审', unit:'通事体验', review:true};
      res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify({token:issueToken(user, {ip,ua}), user})); return;
    }
    const acc = ACCOUNTS[account];
    const profile = profiles[`badge:${account}`];
    const passwordRecord = profileWithPassword(profile);
    const passwordOk = passwordRecord
      ? checkPassword(password, passwordRecord)
      : Boolean(acc && acc.password === String(password));
    if (!acc || !passwordOk) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '警号或密码不正确' }));
      return;
    }

    const user = mergeProfile({ badge: account, name: acc.name, unit: acc.unit }, profile);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ token: issueToken(user, { ip, ua }), user }));
    return;
  }

  const auth = String(req.headers.authorization || '');
  const payload = verifyToken(auth.startsWith('Bearer ') ? auth.slice(7) : '');
  if (!payload) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: '登录已失效，请重新登录' }));
    return;
  }
  // 新 token 带 sid；被用户注销的设备会在这里失效。旧 token 兼容放行。
  if (payload.sid && !touchSession(String(payload.sid))) {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: '该登录设备已被注销，请重新登录' }));
    return;
  }
  // 限制在同一工作台内体验业务。共享评审账号只允许查看自己的当前会话。
  if (payload.review) {
    const route = (req.url || '').split('?')[0];
    if (req.method === 'GET' && route === '/api/account/sessions') {
      res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify({sessions:[], current:payload.sid})); return;
    }
    if ((route.startsWith('/api/account') || route.startsWith('/api/agent')) &&
        !(req.method === 'GET' && ['/api/account','/api/agent'].includes(route))) {
      res.writeHead(403, {'Content-Type':'application/json; charset=utf-8'});
      res.end(JSON.stringify({message:'评审账号由团队维护，不能更改账号或模型设置。'})); return;
    }
  }
  const agentCfg = getAgentConfig(payload.badge);
  const agentReady = Boolean(agentCfg.base && agentCfg.model && agentCfg.apiKey);
  const setupMessage = '还没有配置 AI Agent。请先在「我的 → Agent 设置」选择服务商并填写你自己的 API Key。';

  // 当前账号资料：昵称、头像、手机号/警号
  if (req.url === '/api/account' && req.method === 'GET') {
    const profiles = readProfiles();
    const baseUser = currentUserFromPayload(payload);
    const user = mergeProfile(baseUser, profiles[accountKey(baseUser)]);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ user }));
    return;
  }

  // 登录设备列表
  if (req.url === '/api/account/sessions' && req.method === 'GET') {
    const profiles = readProfiles();
    const baseUser = currentUserFromPayload(payload);
    const key = accountKey(baseUser);
    const sessions = pruneSessions(readSessions());
    const list = Object.values(sessions)
      .filter((session) => session?.key === key)
      .sort((a, b) => Number(b.lastSeen || 0) - Number(a.lastSeen || 0))
      .map((session) => ({
        id: session.id,
        device: session.device,
        ip: session.ip,
        createdAt: session.createdAt,
        lastSeen: new Date(Number(session.lastSeen || 0)).toISOString(),
        current: session.id === payload.sid,
      }));
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ sessions: list, current: payload.sid || '' }));
    return;
  }

  // 注销某个登录设备
  if (req.url === '/api/account/sessions/revoke' && req.method === 'POST') {
    let sb = {};
    try {
      sb = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求格式不对' }));
      return;
    }
    const baseUser = currentUserFromPayload(payload);
    const key = accountKey(baseUser);
    const id = String(sb.id || '');
    const sessions = readSessions();
    const target = sessions[id];
    if (!target || target.key !== key) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '这个登录设备不存在或已注销' }));
      return;
    }
    const current = id === payload.sid;
    delete sessions[id];
    writeSessions(sessions);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, current }));
    return;
  }

  // 退出当前设备（前端退出登录时调用）
  if (req.url === '/api/logout' && req.method === 'POST') {
    if (payload.sid) {
      const sessions = readSessions();
      delete sessions[String(payload.sid)];
      writeSessions(sessions);
    }
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // 注销账号：只允许手机号注册账号，必须再次验证当前密码
  if (req.url === '/api/account/delete' && req.method === 'POST') {
    let db = {};
    try {
      db = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求格式不对' }));
      return;
    }
    if (!payload.phone) {
      res.writeHead(403, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '预置演示账号不能注销' }));
      return;
    }
    const password = String(db.password || '');
    const users = readUsers();
    const record = users[payload.phone];
    if (!record) {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '账号不存在或已注销' }));
      return;
    }
    const profiles = readProfiles();
    const key = accountKey({ badge: payload.badge, phone: payload.phone });
    const profile = profiles[key];
    const passwordRecord = profileWithPassword(profile) || record;
    if (!checkPassword(password, passwordRecord)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '当前密码不正确' }));
      return;
    }
    delete users[payload.phone];
    writeUsers(users);
    delete profiles[key];
    writeProfiles(profiles);
    const configs = readAgentConfigs();
    delete configs[String(payload.badge || '')];
    writeAgentConfigs(configs);
    revokeSessionsFor(key);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  // 修改昵称、头像、密码。改密码必须校验当前密码；客户端还要再确认一次。
  if (req.url === '/api/account' && req.method === 'PATCH') {
    if (tooMany(ip, 'account', 20, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '操作过于频繁，请稍后再试' }));
      return;
    }
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求格式不对' }));
      return;
    }

    const profiles = readProfiles();
    const baseUser = currentUserFromPayload(payload);
    const key = accountKey(baseUser);
    const profile = { ...(profiles[key] || {}) };
    let touched = false;

    if (body.name !== undefined) {
      const nextName = String(body.name || '').trim().slice(0, 24);
      if (!nextName) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: '昵称不能为空' }));
        return;
      }
      profile.name = nextName;
      touched = true;
    }

    if (body.avatar !== undefined) {
      const avatar = String(body.avatar || '');
      if (avatar) {
        if (!/^data:image\/(?:png|jpe?g|webp);base64,/i.test(avatar) || avatar.length > 200_000) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: '头像格式不支持或图片过大' }));
          return;
        }
        profile.avatar = avatar;
      } else {
        delete profile.avatar;
      }
      touched = true;
    }

    if (body.email !== undefined) {
      const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: '找回邮箱格式不正确' }));
        return;
      }
      if (!payload.phone) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: '预置账号不支持绑定找回邮箱' }));
        return;
      }
      const users = readUsers();
      if (!users[payload.phone]) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: '账号不存在' }));
        return;
      }
      users[payload.phone].email = email;
      writeUsers(users);
      baseUser.email = email;
      touched = true;
    }

    const newPassword = String(body.newPassword || '');
    if (newPassword) {
      const currentPassword = String(body.currentPassword || '');
      if (!currentPassword) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: '请输入当前密码' }));
        return;
      }
      if (newPassword.length < 8 || newPassword.length > 72) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: '新密码长度需为 8–72 位' }));
        return;
      }

      const users = readUsers();
      const record = payload.phone ? users[payload.phone] : null;
      const profilePassword = profileWithPassword(profile);
      const accountPassword = ACCOUNTS[payload.badge];
      const passwordOk = profilePassword
        ? checkPassword(currentPassword, profilePassword)
        : record
          ? checkPassword(currentPassword, record)
          : Boolean(accountPassword && accountPassword.password === currentPassword);
      if (!passwordOk) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: '当前密码不正确' }));
        return;
      }

      const { salt, hash } = makePassword(newPassword);
      profile.salt = salt;
      profile.hash = hash;
      touched = true;
    }

    if (!touched) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '没有需要保存的修改' }));
      return;
    }

    profiles[key] = profile;
    writeProfiles(profiles);

    // 刷新会话：旧 token 不作废其他设备，只把当前设备换成新 sid；
    // 改密码时则让所有旧设备全部失效。
    if (newPassword) {
      revokeSessionsFor(key);
    } else if (payload.sid) {
      const sessions = readSessions();
      delete sessions[String(payload.sid)];
      writeSessions(sessions);
    }

    if (payload.phone) {
      const users = readUsers();
      if (users[payload.phone] && profile.name) {
        users[payload.phone].name = profile.name;
        writeUsers(users);
      }
    }

    const user = mergeProfile(baseUser, profile);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ user, token: issueToken(user, { ip, ua }) }));
    return;
  }

  // 联系我们：落盘 + 可选 SMTP 自动发到反馈邮箱
  if (req.url === '/api/feedback' && req.method === 'POST') {
    if (tooMany(ip, 'feedback', 6, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '提交过于频繁，请稍后再试' }));
      return;
    }

    let fb = {};
    try {
      fb = JSON.parse(raw);
    } catch {
      res.writeHead(400).end('bad json');
      return;
    }

    const message = String(fb.message || '').trim().slice(0, 2000);
    const contact = String(fb.contact || '').trim().slice(0, 200);
    if (message.length < 2) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请先写反馈内容' }));
      return;
    }

    const entry = {
      at: new Date().toISOString(),
      badge: String(payload.badge || ''),
      name: String(payload.name || ''),
      contact,
      message,
    };
    try {
      const result = await deliverFeedback(entry);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, ...result }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: String(err?.message || err) }));
    }
    return;
  }

  // Agent 连接设置：只改模型连接；法典库和执法人设固定注入，不可通过这里关闭。
  if (req.url === '/api/agent' && (req.method === 'GET' || req.method === 'POST')) {
    if (tooMany(ip, 'agent-config', 20, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '操作过于频繁，请稍后再试' }));
      return;
    }
    const badge = String(payload.badge || '');
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(agentView(badge)));
      return;
    }

    let ab = {};
    try {
      ab = JSON.parse(raw);
    } catch {
      res.writeHead(400).end('bad json');
      return;
    }

    const configs = readAgentConfigs();
    const existing = configs[badge] || {};
    const apiKey = typeof ab.apiKey === 'string' && ab.apiKey.trim()
      ? ab.apiKey.trim()
      : String(existing.apiKey || '');
    const base = String(ab.base || existing.base || '').trim().replace(/\/$/, '');
    const model = String(ab.model || existing.model || '').trim();
    if (!String(ab.apiKey || '').trim() && base !== String(existing.base || '').trim().replace(/\/$/, '')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '变更服务地址时请重新填写对应的测试密钥' }));
      return;
    }
    if (!apiKey) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请先填写你自己的 API Key' }));
      return;
    }
    if (!base || !model) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请选择服务商或填写 API 地址和模型名称' }));
      return;
    }

    let parsed;
    try {
      parsed = new URL(base);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'API 地址格式不正确' }));
      return;
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || !model) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'API 地址或模型名称不正确' }));
      return;
    }

    configs[badge] = {
      apiKey: apiKey.slice(0, 200),
      base: base.slice(0, 300),
      model: model.slice(0, 100),
    };
    writeAgentConfigs(configs);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(agentView(badge)));
    return;
  }

  if (req.url === '/api/agent/reset' && req.method === 'POST') {
    const badge = String(payload.badge || '');
    const configs = readAgentConfigs();
    delete configs[badge];
    writeAgentConfigs(configs);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(agentView(badge)));
    return;
  }

  // 查看/复制/删除用户自己的 API Key（系统默认 Key 不暴露给前端）
  if (req.url === '/api/agent/key') {
    const badge = String(payload.badge || '');
    const configs = readAgentConfigs();
    const custom = configs[badge] || {};

    if (req.method === 'GET') {
      if (!custom.apiKey) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: '还没有保存自己的 API Key，请先配置 Agent' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ apiKey: custom.apiKey }));
      return;
    }

    if (req.method === 'DELETE') {
      if (custom.apiKey) {
        delete custom.apiKey;
        if (Object.keys(custom).length) configs[badge] = custom;
        else delete configs[badge];
        writeAgentConfigs(configs);
      }
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(agentView(badge)));
      return;
    }

    res.writeHead(405).end('method not allowed');
    return;
  }

  // 测试当前/待保存的模型连接
  if (req.url === '/api/agent/test' && req.method === 'POST') {
    if (tooMany(ip, 'agent-test', 10, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '检测过于频繁，请稍后再试' }));
      return;
    }

    let tb = {};
    try {
      tb = JSON.parse(raw);
    } catch {
      res.writeHead(400).end('bad json');
      return;
    }

    const cfg = getAgentConfig(payload.badge);
    const apiKey = String(tb.apiKey || '').trim() || cfg.apiKey || '';
    const base = String(tb.base || cfg.base || '').trim().replace(/\/$/, '');
    const model = String(tb.model || cfg.model || '').trim();
    if (!String(tb.apiKey || '').trim() && base !== String(cfg.base || '').trim().replace(/\/$/, '')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '变更服务地址时请重新填写对应的测试密钥' }));
      return;
    }
    let parsed;
    try {
      parsed = new URL(base);
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'API 地址格式不正确' }));
      return;
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || !apiKey || !model) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'API Key、地址或模型名称不完整' }));
      return;
    }

    try {
      const reply = await llmContext.run(
        { apiKey, base, model, custom: true, ownKey: apiKey },
        () => chat([{ role: 'user', content: '只回复两个字：正常' }], { maxTokens: 12 }),
      );
      const text = String(reply?.choices?.[0]?.message?.content || '').trim();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, model, reply: text.slice(0, 40) }));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ message: String(err?.message || err) }));
    }
    return;
  }

  // 神经语音合成：返回 MP3，前端用 audio 播放
  if (req.url === '/api/tts' && req.method === 'POST') {
    if (tooMany(ip, 'tts', 30, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '语音请求过于频繁，请稍后再试' }));
      return;
    }

    let tb = {};
    try {
      tb = JSON.parse(raw);
    } catch {
      res.writeHead(400).end('bad json');
      return;
    }

    const text = String(tb.text || '').slice(0, 500).trim();
    const voice = String(tb.voice || '').trim();
    const rate = Math.max(-40, Math.min(40, Number(tb.rate) || 0));
    const pitch = Math.max(-60, Math.min(60, Number(tb.pitch) || 0));
    if (!text || !TTS_VOICES.has(voice)) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '缺少文本或音色不支持' }));
      return;
    }

    try {
      const audio = await synthesise(text, voice, rate, pitch);
      res.writeHead(200, {
        'Content-Type': 'audio/mpeg',
        'Content-Length': audio.length,
        'Cache-Control': 'no-store',
      });
      res.end(audio);
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ message: String(err?.message || err) }));
    }
    return;
  }

  // 话术翻译：现场念给对方听，返回整段译文，不需要流式
  if (req.url === '/api/translate' && req.method === 'POST') {
    if (tooMany(ip, 'translate', 30, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求过于频繁，请稍后再试' }));
      return;
    }

    let tb = {};
    try {
      tb = JSON.parse(raw);
    } catch {
      res.writeHead(400).end('bad json');
      return;
    }

    const text = String(tb.text || '').slice(0, 600);
    const lang = String(tb.lang || '').slice(0, 20);
    if (!text || !lang) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '缺少话术或目标语言' }));
      return;
    }

    if (!agentReady) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: setupMessage }));
      return;
    }

    try {
      const code = String(tb.code || '');
      const detect = Boolean(tb.detect);

      const result = await llmContext.run(agentCfg, async () =>
        detect
          ? await translateAuto(text, lang, code)
          : { from: '', text: await translate(text, lang, code) },
      );

      if (!result.text) throw new Error('模型没有给出可用的译文，请换个语种或稍后重试');

      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(result));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ message: String(err?.message || err) }));
    }
    return;
  }

  // 按当前场景生成三条现场话术（非流式，返回 JSON）
  if (req.url === '/api/scripts' && req.method === 'POST') {
    if (tooMany(ip, 'scripts', 20, 60_000)) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '请求过于频繁，请稍后再试' }));
      return;
    }

    let sb = {};
    try {
      sb = JSON.parse(raw);
    } catch {
      res.writeHead(400).end('bad json');
      return;
    }

    const input = String(sb.input || '').slice(0, 1000);
    if (!input) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: '缺少现场描述' }));
      return;
    }
    if (!agentReady) {
      res.writeHead(409, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: setupMessage }));
      return;
    }

    try {
      const scripts = await llmContext.run(agentCfg, () =>
        runScripts({
          input,
          title: String(sb.title || '').slice(0, 60),
          brief: String(sb.brief || '').slice(0, 400),
          steps: Array.isArray(sb.steps) ? sb.steps.slice(0, 8).map((s) => String(s).slice(0, 200)) : [],
          provisionIds: Array.isArray(sb.provisionIds)
            ? sb.provisionIds.slice(0, 6).map((s) => String(s))
            : [],
        }),
      );
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ scripts }));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ message: String(err?.message || err) }));
    }
    return;
  }

  const requestUrl = new URL(req.url, 'http://tongshi.local');
  const requestPath = requestUrl.pathname;
  const streamMode = requestUrl.searchParams.get('stream') !== '0';

  if (!['/api/analyse', '/api/brief', '/api/chat'].includes(requestPath)) {
    res.writeHead(404).end('not found');
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405).end('method not allowed');
    return;
  }
  if (tooMany(ip, 'analyse', 40, 60_000)) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: '请求过于频繁，请稍后再试' }));
    return;
  }

  let body = {};
  try {
    body = JSON.parse(raw);
  } catch {
    res.writeHead(400).end('bad json');
    return;
  }

  const isBrief = requestPath === '/api/brief';
  const isChat = requestPath === '/api/chat';
  const input = String(body.input || '').slice(0, 1000);
  const chatHistory = Array.isArray(body.history) ? body.history.slice(-40) : [];
  const lastAsk = String(chatHistory[chatHistory.length - 1]?.content || '').slice(0, 1000);
  const needInput = isChat ? lastAsk : input;

  if (!needInput) {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: isChat ? '缺少追问内容' : '缺少现场描述' }));
    return;
  }
  // 明确请求本地补充时直接返回核实问句，绝不升级为付费模型请求。
  if (body.localOnly===true && (!isChat || streamMode)) {
    res.writeHead(400,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({message:'本地补充仅接受非流式追问。'}));return;
  }
  if (isChat && !streamMode && body.localOnly===true) {
    const {field,focus,updated}=clarify(String(body.original||'').slice(0,1000),lastAsk,body.replace===true);
    const articles=field?.terms.length ? localSearch(focus,3).articles : [];
    const events=field ? [{type:'field',field}] : [];
    events.push({type:'tool',name:'search_law',articles,local:true},
      {type:'delta',text:field ? `${updated?'已按新描述更新问句':'已合并补充信息'}。${articles.length?'请人工核对本地候选资料。':'请先核对上述问题。'}` : '补充信息暂时无法匹配核实问句。请补全现场描述，或选择常见情形。'},
      {type:'done',mock:true});
    res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({ok:true,events}));return;
  }
  if (!agentReady && (isBrief || isChat)) {
    res.writeHead(409, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: setupMessage }));
    return;
  }

  const dispatch = async (sink, useStream) => {
    await llmContext.run(agentCfg, async () => {
      if (isChat) {
        await runChat(
          {
            history: chatHistory,
            original: String(body.original || '').slice(0, 1400),
            baseSteps: Array.isArray(body.baseSteps) ? body.baseSteps.slice(0,6).map(x => String(x).slice(0,200)) : [],
            baseScripts: Array.isArray(body.baseScripts) ? body.baseScripts.slice(0,4).map(x => ({zh:String(x?.zh || '').slice(0,300)})) : [],
            title: String(body.title || '').slice(0, 60),
            brief: String(body.brief || '').slice(0, 400),
            provisionIds: Array.isArray(body.provisionIds)
              ? body.provisionIds.slice(0, 6).map((s) => String(s))
              : [],
          },
          sink,
          useStream,
        );
      } else if (isBrief) {
        await runBrief(
          {
            input,
            title: String(body.title || '').slice(0, 60),
            brief: String(body.brief || '').slice(0, 400),
            steps: Array.isArray(body.steps) ? body.steps.slice(0, 8).map((s) => String(s).slice(0, 200)) : [],
            provisionIds: Array.isArray(body.provisionIds)
              ? body.provisionIds.slice(0, 6).map((s) => String(s))
              : [],
          },
          sink,
        );
      } else {
        await runAgent(input, sink, useStream);
      }
    });
  };

  // 非流式降级入口：?stream=0，返回一次性 JSON，供前端流失败时回退。
  if (!streamMode) {
    const events = [];
    try {
      await dispatch((event) => events.push(event), false);
      const finalEvent = [...events].reverse().find((e) => e.type === 'result' || e.type === 'chat');
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ ok: true, result: finalEvent?.data || null, events }));
    } catch (err) {
      res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, message: String(err?.message || err) }));
    }
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-store, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();

  const emit = (event) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(': ping\n\n');
  }, 15000);

  try {
    await dispatch(emit, true);
  } catch (err) {
    emit({ type: 'error', message: String(err?.message || err) });
  } finally {
    clearInterval(heartbeat);
    if (!res.writableEnded) {
      res.write('data: [DONE]\n\n');
      res.end();
    }
  }
});

const host = LAB ? '127.0.0.1' : process.env.AGENT_HOST || '127.0.0.1';
server.listen(PORT, host, () => {
  console.log(`通事 agent 已启动 → http://${host}:${server.address().port}`);
  if (optionalMissing.length) console.log(`  可选扩展未装载 ${optionalMissing.length} 项，已加载本地资料 ${LOCAL_CORPUS.length} 条`);
  console.log(`  法规检索: ${LAW_KEY ? '元典在线检索' : `本地法条库（${LOCAL_CORPUS.length} 条）`}`);
  console.log(`  模型:     ${LLM_KEY ? LLM_MODEL : '未配置（本地参考）'}`);
});
