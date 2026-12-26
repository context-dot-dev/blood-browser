#!/usr/bin/env node
/**
 * Reproducible CDP benchmark for detached DOM preparation. It starts the
 * supplied Blood binary, builds a local page, and verifies geometry plus
 * Performance.getMetrics. No downloaded fixtures are required.
 *
 *   node bench/detached_layout.mjs /path/to/blood-browser
 */
import {spawn} from 'node:child_process';
const bin=process.argv[2]; if(!bin) throw Error('usage: detached_layout.mjs BINARY');
const port=19091;
const proc=spawn(bin,['serve','--cdp','--port',String(port)],{detached:true,stdio:'ignore'});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function version(){for(let i=0;i<100;i++){try{return await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()}catch{await sleep(25)}}throw Error('CDP timeout')}
function cdp(url){return new Promise((resolve,reject)=>{const ws=new WebSocket(url),q=new Map;let id=0;ws.onopen=()=>resolve((method,params={},sessionId)=>new Promise((ok,no)=>{const n=++id;q.set(n,[ok,no]);ws.send(JSON.stringify({id:n,method,params,...(sessionId?{sessionId}:{})}))}));ws.onmessage=e=>{const x=JSON.parse(e.data);if(x.id&&q.has(x.id)){const [ok,no]=q.get(x.id);q.delete(x.id);x.error?no(Error(x.error.message)):ok(x.result)}};ws.onerror=reject})}
try {
 const send=await cdp((await version()).webSocketDebuggerUrl);
 const target=await send('Target.createTarget',{url:'about:blank'});const a=await send('Target.attachToTarget',{targetId:target.targetId,flatten:true});const call=(m,p={})=>send(m,p,a.sessionId);
 await call('Runtime.enable'); await call('Performance.enable');
 const html=`<!doctype html><main id=live style="width:600px"><p>stable</p></main><script>
 window.run=()=>{const before=performance.now();for(let i=0;i<200;i++){const d=document.createElement('div');d.innerHTML='<p>detached '+i+'</p>';d.firstChild.style.width=(20+i%80)+'px';d.firstChild.style.paddingLeft='2px';getComputedStyle(d.firstChild).width}const elapsed=performance.now()-before;return [elapsed,live.getBoundingClientRect().width,live.textContent]};
 </script>`;
 await call('Page.navigate',{url:'data:text/html,'+encodeURIComponent(html)});await sleep(100);
 const metrics0=await call('Performance.getMetrics'); const run=await call('Runtime.evaluate',{expression:'run()',returnByValue:true}); const metrics1=await call('Performance.getMetrics');
 const get=(m,n)=>m.metrics.find(x=>x.name===n)?.value;const value=run.result.value;
 if(value[1]!==600||value[2]!=='stable') throw Error('geometry verification failed');
 console.log(JSON.stringify({script_ms:value[0],layout_delta:get(metrics1,'LayoutCount')-get(metrics0,'LayoutCount'),style_delta:get(metrics1,'RecalcStyleCount')-get(metrics0,'RecalcStyleCount'),width:value[1],text:value[2]}));
} finally {try{process.kill(-proc.pid,'SIGKILL')}catch{}}
