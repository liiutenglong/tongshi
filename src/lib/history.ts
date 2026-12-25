/** 用户选择保存后，只在当前工作台内存中保留，退出或刷新即清除。 */
export interface RecentItem { text: string; title: string; at: number }
let items: RecentItem[] = [];
export function loadRecent() { return items.slice(); }
export function removeRecent(at: number) { items = items.filter(r => r.at !== at); }
export function clearRecent() { items = []; }
export function pushRecent(text: string, title: string) {
  items = [{text,title,at:Date.now()}, ...items.filter(r => r.text !== text)].slice(0,5);
}
