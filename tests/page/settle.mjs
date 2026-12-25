// Local CLI/service integration. node tests/page/settle.mjs /path/to/blood-browser
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
const bin = process.argv[2] || 'out/blood-browser';
const listen = server => new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
const marker = 'page did not settle';
const retries = '<p>snapshot</p><script>function retry(){Promise.resolve().then(retry)}retry()</script>';
const calls = new Map();
const fixture = http.createServer((req, res) => {
  calls.set(req.url, (calls.get(req.url) || 0) + 1);
  switch (req.url) {
    case '/hang': return;
    case '/slow.css':
      return setTimeout(() => { res.setHeader('content-type','text/css'); res.end('p{color:green}'); }, 500);
    case '/tick': res.setHeader('cache-control','no-store'); res.end('ok'); return;
    default: res.writeHead(404); res.end();
  }
});
const base = 'http://127.0.0.1:' + await listen(fixture);
const portProbe = http.createServer();
const port = await listen(portProbe);
await new Promise(r => portProbe.close(r));
const service = spawn(bin, ['serve','--port',String(port),'--workers','1'], {stdio:'ignore'});
const api = 'http://127.0.0.1:' + port;
try {
  for (let i=0; i<80; i++) {
    if (await fetch(api+'/ready').then(r=>r.ok,()=>false)) break;
    await sleep(50);
  }
  async function job(cmd, html, ...args) {
    const start = performance.now();
    const {stdout} = await promisify(execFile)(bin, [cmd,base,'--html',html,'--settle-ms','150','--timeout','3200','--json',...args],{timeout:5500});
    const result = JSON.parse(stdout), ms = performance.now()-start;
    console.log(cmd, Math.round(ms)+'ms', result.notes);
    return {...result,ms};
  }
  for (const cmd of ['markdown','screenshot','text','html']) {
    const o = await job(cmd,retries);
    assert.equal(o.notes.filter(s=>s===marker).length,1);
    assert.ok(o.ms<2400);
    if (cmd==='screenshot') assert.ok(o.base64.startsWith('iVBOR'));
    else assert.ok(o.content.includes('snapshot'));
  }
  for (const script of ['setInterval(()=>{},2)','function f(){requestAnimationFrame(f)}f()',
    'function poll(){fetch("/tick").then(poll)}poll()']) {
    const o = await job('markdown','<p>ready</p><script>'+script+'</script>','--wait-until','networkidle0');
    assert.ok(o.notes.includes(marker) && o.content.includes('ready') && o.ms<2400);
  }
  assert.ok(calls.get('/tick')>1);
  const css = await job('screenshot','<link rel="stylesheet" href="/slow.css"><p>slow</p>');
  assert.ok(css.ms>=470 && !css.notes.includes(marker));
  const hang = await job('screenshot','<p>loaded</p><img src="/hang">');
  assert.ok(calls.has('/hang') && hang.ms>=2800 && !hang.notes.includes(marker));
  for (const json of [true,false]) {
    const r = await fetch(api+'/v1/markdown',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({html:retries,settle_ms:150,timeout_ms:3200,json}),signal:AbortSignal.timeout(5500)});
    assert.equal(r.status,200);
    assert.equal(r.headers.get('x-blood-note'),marker);
    if (json) assert.ok((await r.json()).notes.includes(marker));
    else assert.ok((await r.text()).includes('snapshot'));
  }
  console.log('CLI and service settle checks passed');
} finally {
  service.kill();
  fixture.closeAllConnections();
  fixture.close();
}
