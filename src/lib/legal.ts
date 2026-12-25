export interface LawArticle {
  id: string;
  law: string;
  num: string;
  content: string;
  status: string;
  level: string;
  score?: number;
  origin?: 'local' | 'online';
  source?: string;
  kind?:string;
  checkedAt?:string;
  matched?: string[];
  expanded?: string[];
}
