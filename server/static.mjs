import {createReadStream, statSync} from 'node:fs';
import path from 'node:path';

const MIME={
  '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8',
  '.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg',
  '.webp':'image/webp','.ico':'image/x-icon','.woff2':'font/woff2',
};

export function variants(header='') {
  const values=new Map();
  for (const part of header.toLowerCase().split(',')) {
    const [key,...params]=part.split(';').map(t=>t.trim());
    const param=params.find(p=>/^q\s*=/.test(p));
    const q=param===undefined?1:Number(param.split('=')[1]);
    if (key) values.set(key,Number.isFinite(q)&&q>0&&q<=1?q:0);
  }
  const weight=type=>values.get(type)??(type==='identity'?(values.get('*')===0?0:1):values.get('*')??0);
  // 客户端没有显式要求 identity 时，以可接受的压缩表示优先。
  const choices=['br','gzip','identity'].filter(type=>weight(type)>0);
  const preference=type=>type==='identity'&&!values.has(type)?0:weight(type);
  return choices.sort((a,b)=>preference(b)-preference(a));
}

function regular(file) {
  try {const st=statSync(file,{throwIfNoEntry:false});return st?.isFile()?st:null} catch {return null}
}

export function serveStatic(root,req,res) {
  const fail=code=>res.writeHead(code,{'Cache-Control':'no-store'}).end();
  let pathname;
  try {pathname=decodeURIComponent((req.url||'/').split('?')[0])} catch {return fail(400)}
  if (!pathname || pathname==='/') pathname='/index.html';
  const file=path.resolve(root,'.'+pathname);
  const ext=path.extname(file).toLowerCase();
  if(!file.startsWith(root+path.sep)||!Object.hasOwn(MIME,ext))return fail(404);
  const source=regular(file);
  if(!source)return fail(404);
  const cached=pathname.startsWith('/assets/')?'public, max-age=31536000, immutable':
    ext==='.html'||ext==='.json'||pathname==='/sw.js'?'no-cache, must-revalidate':'public, max-age=86400';
  const types=variants(req.headers['accept-encoding']);
  for(const type of types){
    const compressed=type!=='identity';
    if (compressed && !/\.(?:js|css|html|json|svg)$/.test(file))continue;
    const target=file+(type==='br'?'.br':type==='gzip'?'.gz':'');
    const stat=compressed?regular(target):source;
    if(!stat || stat.mtimeMs<source.mtimeMs)continue;
    const etag=`W/"${type}-${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
    const vary=res.getHeader('Vary');
    const headers={'Content-Type':MIME[ext],'Cache-Control':cached,'Vary':vary?`${vary}, Accept-Encoding`:'Accept-Encoding',
      'ETag':etag,...(compressed?{'Content-Encoding':type}:{})};
    if (req.headers['if-none-match']?.split(/,\s*/).includes(etag))return res.writeHead(304,headers).end();
    res.writeHead(200,{...headers,'Content-Length':stat.size});
    if(req.method==='HEAD')return res.end();
    const stream=createReadStream(target);
    res.once('close',()=>stream.destroy());
    stream.on('error',()=>res.destroy()).pipe(res);
    return;
  }
  return fail(406);
}
