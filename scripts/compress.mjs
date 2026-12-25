import {readFileSync, readdirSync, writeFileSync} from 'node:fs';
import {brotliCompressSync, constants, gzipSync} from 'node:zlib';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';

// 只在构建时压缩公开文本。静态服务按请求头选用，不在首个请求到达时占用 CPU。
const dist=fileURLToPath(new URL('../dist/',import.meta.url));
let count=0;
for(const name of readdirSync(dist,{recursive:true})) {
  if(!/\.(?:js|css|html|json|svg)$/.test(name) || name==='release.json') continue;
  const file=join(dist,name);
  const bytes=readFileSync(file);
  if(bytes.length<512)continue;
  const br=brotliCompressSync(bytes,{params:{[constants.BROTLI_PARAM_QUALITY]:9}});
  const gzip=gzipSync(bytes,{level:9});
  if(br.length<bytes.length)writeFileSync(file+'.br',br);
  if(gzip.length<bytes.length)writeFileSync(file+'.gz',gzip);
  count++;
}
console.log(`Precompressed ${count} public text files`);
