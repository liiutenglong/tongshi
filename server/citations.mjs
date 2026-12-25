const digits = '零一二三四五六七八九';
function artNum(s) {
  const t = String(s || '').replace(/[第条\s]/g, '').replace(/〇/g, '零');
  if (/^\d+$/.test(t)) return Number(t);
  if (!/[十百千]/.test(t)) return Number([...t].map(ch => digits.indexOf(ch)).join('')) || 0;
  let total = 0, digit = 0;
  for (const ch of t) {
    const scale = { 十:10, 百:100, 千:1000 }[ch];
    if (scale) { total += (digit || 1) * scale; digit = 0; }
    else if (digits.includes(ch)) digit = digits.indexOf(ch);
    else return 0;
  }
  return total + digit;
}

const normLaw = (s) =>
  String(s || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .replace(/修正|修订|年版|中华人民共和国/g, '')
    .trim();

/** 判定“法名 + 条号”是否出现在本轮提供的材料中，不验证语义支持。 */
export function unmatchedCitations(text, articles) {
  const allowed = new Set();
  const key = (law,num) => `${normLaw(law)}|${artNum(num)}`;
  for (const a of articles) {
    for (const num of String(a.num || '').split(/[、,，和及\s]+/).filter(Boolean)) {
      if (artNum(num)) allowed.add(key(a.law,num));
    }
  }
  const missing = new Set();
  const groups = /《([^》]{2,80})》\s*(第\s*[一二三四五六七八九十百千零〇\d]+\s*条(?:\s*(?:、|,|，|和|及|以及)\s*第?\s*[一二三四五六七八九十百千零〇\d]+\s*条)*)/g;
  const unbound = String(text).replace(groups, (_,law,nums) => {
    for (const [num] of nums.matchAll(/[一二三四五六七八九十百千零〇\d]+/g)) {
      if (!allowed.has(key(law,num))) missing.add(`《${law}》第${num}条`);
    }
    return '';
  });
  for (const [ref] of unbound.matchAll(/第\s*[一二三四五六七八九十百千零〇\d]+\s*条/g)) {
    missing.add(`${ref}（缺少明确法名）`);
  }
  return [...missing];
}
