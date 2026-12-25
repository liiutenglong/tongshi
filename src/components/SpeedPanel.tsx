import { useRef, useState } from 'react';
import '../speed-panel.css';

const key='tongshi.speed.v1';
const labels=['打开至页面就绪','打开至解除开场','页面就绪后等待','点情形至问句布局','点展示至下一帧','打开至离线备妥'];
type Row=(number|null)[];
// 只从指定的匿名标记取时差。后一次操作未完成时，不能沿用前一次的结果。
export function timings(marks: Pick<PerformanceEntry,'name'|'startTime'>[]):Row {
  const values=(name:string)=>marks.filter(m=>m.name==='tongshi:'+name).map(m=>m.startTime);
  const ready=values('page-ready')[0], live=values('interactive')[0];
  const diff=(a:number|undefined,b:number|undefined)=>a!==undefined&&b!==undefined&&b>=a?Math.round(b-a):null;
  const latest=(before:string,after:string)=>diff(values(before).at(-1),values(after).at(-1));
  return [diff(0,ready),diff(0,live),diff(ready,live),latest('query','question-ready'),
    latest('display-click','display-frame'),diff(0,values('offline-ready')[0])];
}
function previous():Row[] {
  try {
    const list:unknown=JSON.parse(sessionStorage.getItem(key)||'[]');
    if(Array.isArray(list))return list.slice(-50).filter(row=>Array.isArray(row) && row.length===labels.length &&
      row.every(n=>n===null || (Number.isSafeInteger(n)&&n>=0)));
  } catch { /* 仍可在内存中记录 */ }
  return [];
}
export default function SpeedPanel(){
  const dialog=useRef<HTMLDialogElement>(null);
  const [data,setData]=useState<Row>([]);
  const [saved,setSaved]=useState(previous);
  const [hint,setHint]=useState('');
  function store(rows:Row[]) {
    setSaved(rows);
    try {if(rows.length)sessionStorage.setItem(key,JSON.stringify(rows));else sessionStorage.removeItem(key);
      setHint(rows.length?'已记录。仅在本标签页保留最近 50 次。':'本标签页记录已清空。')}
    catch {setHint('浏览器限制了存储，刷新前请导出。')}
  }
  function download(){
    const csv=[labels.map(n=>n+'（毫秒）'),...saved].map(row=>row.join(',')).join('\r\n');
    const a=document.createElement('a');a.download='通事-本机计时.csv';
    a.href=URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));a.click();
    window.setTimeout(()=>URL.revokeObjectURL(a.href),3000);
  }
  return <>
    <button className="ts-timing" type="button" onClick={()=>{setData(timings(performance.getEntriesByType('mark')));setHint('');dialog.current?.showModal()}}>计时</button>
    <dialog className="ts-times" ref={dialog} aria-label="本机计时">
      <h2>本机计时 <small>毫秒</small></h2>
      <dl>{labels.map((label,i)=><div key={label}><dt>{label}</dt><dd>{data[i]??'待测'}</dd></div>)}</dl>
      <p>计时截至页面布局或浏览器帧回调。实际可读时间请结合录像核对。记录只含耗时，保留在本标签页。</p>
      <div className="ts-commands">
        <button type="button" onClick={()=>store([...saved,data].slice(-50))}>记录本次</button>
        <button type="button" disabled={!saved.length} onClick={download}>导出 {saved.length} 条</button>
        <button type="button" disabled={!saved.length} onClick={()=>store([])}>清空记录</button>
        <button type="button" onClick={()=>dialog.current?.close()}>返回</button>
      </div>
      {hint && <p role="status">{hint}</p>}
    </dialog>
  </>;
}
