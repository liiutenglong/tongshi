// Local, single-user OpenAI-compatible endpoint for the two synthetic requests.
// Usage: place the verified Q4_K_M GGUF in the current directory and run with Node 24.
import {getLlama, LlamaCompletion} from 'node-llama-cpp';
import {createServer} from 'node:http';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {resolve} from 'node:path';
import assert from 'node:assert/strict';

const id = 'Qwen3-4B-Instruct-2507-Q4_K_M';
const modelPath = resolve(id+'.gguf');
const hash = createHash('sha256');
for await (const chunk of createReadStream(modelPath)) hash.update(chunk);
assert.equal(hash.digest('hex'),'3605803b982cb64aead44f6c1b2ae36e3acdb41d8e46c8a94c6533bc4c67e597');
const engine = await getLlama({gpu:false,build:'never'});
const weights = await engine.loadModel({modelPath,gpuLayers:0});
const context = await weights.createContext({contextSize:8192,threads:8});
const seq = context.getSequence();
const generator = new LlamaCompletion({contextSequence:seq});
let busy = false;
const server = createServer(async (req,res) => {
  if (req.method==='GET' && req.url==='/v1/models') {
    res.writeHead(200,{'Content-Type':'application/json'});
    return res.end(JSON.stringify({object:'list',data:[{id,object:'model'}]}));
  }
  if (req.method!=='POST'||req.url!=='/v1/chat/completions') return res.writeHead(404).end();
  if (busy) return res.writeHead(429).end();
  busy = true;
  try {
    let body = '';
    req.setEncoding('utf8');
    for await (const chunk of req) {
      body += chunk;
      if (body.length>65536) throw Error('Input too long');
    }
    const {model,messages,max_tokens,temperature,stream} = JSON.parse(body);
    assert.equal(model,id);
    assert.equal(stream,true);
    // Qwen3 Instruct uses ChatML. Preserve original roles and all user turns.
    const tokens = [];
    for (const {role,content} of messages) {
      assert(['system','user','assistant'].includes(role));
      tokens.push(...weights.tokenize('<|im_start|>'+role+'\n',true),
        ...weights.tokenize(content,false), ...weights.tokenize('<|im_end|>\n',true));
    }
    tokens.push(...weights.tokenize('<|im_start|>assistant\n',true));
    await seq.clearHistory();
    res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
    res.flushHeaders();
    const started = performance.now();
    let first, n = 0;
    const send = content => res.write('data: '+JSON.stringify({
      model:id,choices:[{index:0,delta:{content}}]})+'\n\n');
    const answer = await generator.generateCompletionWithMeta(tokens,{
      maxTokens:Math.min(1024,max_tokens),temperature,seed:43340,
      customStopTriggers:['<|im_end|>','<|im_start|>'],
      onToken: list => { n += list.length; },
      onTextChunk: t => { first ??= Math.round(performance.now()-started); send(t); }
    });
    console.log(JSON.stringify({model:id,promptTokens:tokens.length,generatedTokens:n,
      firstChunkMs:first,totalMs:Math.round(performance.now()-started),stop:answer.metadata.stopReason}));
    res.end('data: [DONE]\n\n');
  } catch (err) {
    console.error(err.message);
    if (!res.headersSent) res.writeHead(400);
    res.end();
  } finally { busy=false; }
});
server.listen(18440,'127.0.0.1',()=>console.log('Ready on 127.0.0.1:18440'));
