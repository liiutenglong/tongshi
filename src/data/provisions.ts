import statutes from './statutes.json';

export interface Provision {
  id: string;
  law: string;
  article: string;
  topic: string;
  /** 要点摘录，用于卡片展示 */
  summary: string;
  /** 条文原文，逐字核对 */
  text: string;
  checkedAt: string;
  kind:string;
  status: string;
  level: string;
  source: string;
}

export const PROVISIONS: Provision[] = statutes.map((s) => ({
  id: s.id,
  law: s.law,
  article: s.article,
  topic: s.topic,
  summary: s.gist,
  text: s.text,
  checkedAt:s.checkedAt,
  kind:s.kind,
  status: s.status,
  level: s.level,
  source: s.source,
}));

export function provisionById(id: string): Provision | undefined {
  return PROVISIONS.find((p) => p.id === id);
}
