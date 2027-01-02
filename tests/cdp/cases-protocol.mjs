// The protocol itself, spoken raw: discovery, sessions, errors, and what happens when things go wrong.
// `cdp` is a connection to the browser endpoint: cdp.send(method, params, sessionId), cdp.wait(event),
// cdp.page() for a fresh page with its session.
import http from 'node:http';
import { WebSocket } from 'ws';
export const cases = [];
const t = (name, fn, opts = {}) => cases.push({ name, fn, ...opts });
const sleep = ms => new Promise(r => setTimeout(r, ms));

export class Cdp {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.calls = new Map(); this.events = []; this.waits = [];
    ws.on('message', d => {
      const m = JSON.parse(d.toString());
      if (m.id !== undefined && this.calls.has(m.id)) { const c = this.calls.get(m.id); this.calls.delete(m.id); return m.error ? c.no(Object.assign(new Error(m.error.message), m.error)) : c.yes(m.result); }
      this.events.push(m);
      this.waits = this.waits.filter(w => { if (!w.test(m)) return true; w.yes(m); return false; });
    });
    this.closed = new Promise(r => ws.on('close', r));
  }
  static async open(url) { const ws = new WebSocket(url, { maxPayload: 1 << 28 }); await new Promise((y, n) => { ws.on('open', y); ws.on('error', n); }); ws.on('error', () => {}); return new Cdp(ws); }
  raw(text) { this.ws.send(text); }
  send(method, params = {}, sessionId) { const id = ++this.id; this.ws.send(JSON.stringify({ id, method, params, sessionId })); return new Promise((yes, no) => this.calls.set(id, { yes, no })); }
  wait(method, sessionId) { const test = m => m.method === method && (!sessionId || m.sessionId === sessionId); const old = this.events.find(test); return old ? Promise.resolve(old) : new Promise(yes => this.waits.push({ test, yes })); }
  async page(url = 'about:blank') {
    const { targetId } = await this.send('Target.createTarget', { url });
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    return { targetId, sessionId, send: (m, p) => this.send(m, p, sessionId), wait: m => this.wait(m, sessionId) };
  }
}
const get = (url, method = 'GET', headers = {}) => new Promise((yes, no) => { const r = http.request(url, { method, headers }, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => yes({ status: res.statusCode, body: b })); }); r.on('error', no); r.end(); });
const root = c => c.url.replace(/^ws/, 'http').replace(/\/devtools.*/, '');

t('discovery endpoints', async ({ cdp, eq, ok }) => { const v = JSON.parse((await get(root(cdp) + '/json/version')).body); ok(v.webSocketDebuggerUrl.startsWith('ws://') && v['Protocol-Version'] === '1.3'); const l = JSON.parse((await get(root(cdp) + '/json/list')).body); ok(Array.isArray(l) && l.some(x => x.type === 'page')); eq((await get(root(cdp) + '/json/new')).status, 405); });
t('/json/new, activate and close', async ({ cdp, eq, ok }) => { const p = JSON.parse((await get(root(cdp) + '/json/new?about:blank', 'PUT')).body); ok(p.id && p.webSocketDebuggerUrl); eq((await get(root(cdp) + '/json/activate/' + p.id)).status, 200); eq((await get(root(cdp) + '/json/close/' + p.id)).status, 200); await sleep(100); ok(!JSON.parse((await get(root(cdp) + '/json/list')).body).some(x => x.id === p.id)); });
t('a web page may not connect', async ({ cdp, ok }) => { const ws = new WebSocket(cdp.url, { origin: 'http://evil.test' }); const e = await new Promise(r => { ws.on('error', r); ws.on('open', () => r(null)); }); ok(e && /403/.test(e.message), e?.message); });
t('a rebound host name is refused', async ({ cdp, ok }) => { const r = await get(root(cdp) + '/json/version', 'GET', { host: 'evil.test' }); ok(r.status >= 400, r.status); });
t('unknown methods get the standard error', async ({ cdp, eq }) => { const p = await cdp.page(); for (const m of ['Nope.nope', 'Page.nope', 'Runtime.nope']) { const e = await p.send(m).catch(e => e); eq([e.code, e.message], [-32601, `'${m}' wasn't found`]); } const e = await cdp.send('Target.nope').catch(e => e); eq(e.code, -32601); });
t('an unknown session gets an error', async ({ cdp, eq }) => { const e = await cdp.send('Page.enable', {}, 'ABCDEF').catch(e => e); eq([e.code, e.message], [-32001, 'Session with given id not found.']); });
t('text that is not JSON', async ({ cdp, eq }) => { cdp.raw('{oops'); const m = await cdp.waitAny(m => m.error); eq(m.error.code, -32700); eq((await cdp.send('Browser.getVersion')).protocolVersion, '1.3'); });
t('a command without an id', async ({ cdp, eq }) => { cdp.raw('{"method":"Browser.getVersion"}'); const m = await cdp.waitAny(m => m.error); eq(m.error.code, -32600); });
t('pending evaluations can settle out of order while the page stays responsive', async ({ cdp, eq, ok }) => {
  const { send } = await cdp.page();
  const evaluate = expression => send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  const first = evaluate('new Promise(resolve => { window.finishFirst = resolve })');
  const second = evaluate('new Promise((resolve, reject) => { window.failSecond = reject })');
  for (let i = 0; i < 12; i++) eq((await evaluate(i + ' + 1')).result.value, i + 1);
  await evaluate("failSecond(new Error('second'))");
  ok((await second).exceptionDetails);
  await evaluate('finishFirst(17)');
  eq((await first).result.value, 17);
  eq((await evaluate('Promise.resolve(22)')).result.value, 22);
  eq((await evaluate('new Promise(resolve => setTimeout(() => resolve(31), 0))')).result.value, 31);
});

t('missing parameters are errors', async ({ cdp, ok }) => { const p = await cdp.page(); for (const [m, a] of [['Runtime.getProperties', {}], ['DOM.describeNode', {}], ['Fetch.continueRequest', { requestId: 'x' }], ['Runtime.callFunctionOn', { functionDeclaration: '()=>1' }]]) { const e = await p.send(m, a).catch(e => e); ok(e instanceof Error, m); } });
t('sessions attach and detach', async ({ cdp, eq, ok }) => { const p = await cdp.page(); const b = (await cdp.send('Target.attachToTarget', { targetId: p.targetId, flatten: true })).sessionId; ok(b !== p.sessionId); eq((await cdp.send('Runtime.evaluate', { expression: '1+1' }, b)).result.value, 2); await cdp.send('Target.detachFromTarget', { sessionId: b }); const e = await cdp.send('Page.enable', {}, b).catch(e => e); eq(e.code, -32001); eq((await p.send('Runtime.evaluate', { expression: '3' })).result.value, 3); });
t('a screencast shows what is drawn on a canvas', async ({ cdp, ok }) => {
  const p = await cdp.page(), pictures = [];
  await p.send('Page.enable');
  await p.send('Runtime.evaluate', { expression: `document.body.innerHTML = '<canvas id=c width=400 height=300></canvas>'; window.g = c.getContext('2d'); 1` });
  await p.send('Page.startScreencast', { format: 'png' });
  // A picture of one color compresses to far less than one of noise.
  const next = async test => {
    const end = Date.now() + 5000;
    while (Date.now() < end) {
      for (const e of cdp.events.splice(0)) if (e.method === 'Page.screencastFrame') { pictures.push(e.params.data.length); await p.send('Page.screencastFrameAck', { sessionId: e.params.sessionId }); }
      if (pictures.length && test(pictures.at(-1))) return true;
      await sleep(50);
    }
    return false;
  };
  ok(await next(n => n < 20000), 'an empty canvas');
  await p.send('Runtime.evaluate', { expression: `{ const d = g.createImageData(400, 300); for (let i = 0; i < d.data.length; i++) d.data[i] = i % 4 === 3 ? 255 : Math.random() * 256; g.putImageData(d, 0, 0) } 1` });
  ok(await next(n => n > 200000), 'noise drawn later: ' + pictures);
  await p.send('Runtime.evaluate', { expression: `g.fillRect(0, 0, 400, 300); 1` });
  ok(await next(n => n < 20000), 'and painted over: ' + pictures);
});
t('file chooser observation and interception are independent per session', async ({ cdp, eq }) => {
  const page = await cdp.page();
  const attach = async () => (await cdp.send('Target.attachToTarget',
    { targetId: page.targetId, flatten: true })).sessionId;
  const observer = await attach();
  const other = await attach();
  await page.send('Page.enable');
  await cdp.send('Page.enable', { enableFileChooserOpenedEvent: true }, observer);
  await cdp.send('Page.enable', {}, other);
  const intercept = enabled => page.send('Page.setInterceptFileChooserDialog', { enabled });
  const click = async expected => {
    cdp.events.length = 0;
    await page.send('Runtime.evaluate', {
      expression: `document.body.innerHTML = '<input type=file multiple>'; document.querySelector('input').click()`,
      userGesture: true,
    });
    // Round trip through the page after the synchronous click.
    await page.send('Runtime.evaluate', { expression: '0' });
    const events = cdp.events.filter(e => e.method === 'Page.fileChooserOpened');
    eq(events.map(e => e.sessionId).sort(), expected.sort());
    for (const e of events) eq(e.params.mode, 'selectMultiple');
  };
  await intercept(true);
  await click([observer, page.sessionId]);
  await intercept(false);
  await click([observer]);
  await cdp.send('Page.disable', {}, observer);
  await cdp.send('Page.enable', {}, observer);
  await intercept(true);
  await click([page.sessionId]);
});

t('events go only to sessions that asked', async ({ cdp, eq }) => { const p = await cdp.page(); const b = (await cdp.send('Target.attachToTarget', { targetId: p.targetId, flatten: true })).sessionId; await p.send('Runtime.enable'); await p.send('Runtime.evaluate', { expression: 'console.log(1)' }); await p.wait('Runtime.consoleAPICalled'); eq(cdp.events.some(e => e.sessionId === b && e.method === 'Runtime.consoleAPICalled'), false); });
t('discovery tells of targets', async ({ cdp, eq, ok }) => { await cdp.send('Target.setDiscoverTargets', { discover: true }); const p = await cdp.page(); ok(cdp.events.some(e => e.method === 'Target.targetCreated' && e.params.targetInfo.targetId === p.targetId)); await cdp.send('Target.closeTarget', { targetId: p.targetId }); const d = await cdp.wait('Target.targetDestroyed'); eq(d.params.targetId, p.targetId); });
t('auto-attach holds a page until it is let go', async ({ cdp, base, eq }) => { await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }); cdp.events.length = 0; const { targetId } = await cdp.send('Target.createTarget', { url: base + '/?held' }); const a = await cdp.waitAny(m => m.method === 'Target.attachedToTarget' && m.params.targetInfo.targetId === targetId); eq(a.params.waitingForDebugger, true); const s = a.params.sessionId; await sleep(100); await cdp.send('Runtime.runIfWaitingForDebugger', {}, s); let title; for (let i = 0; i < 100 && title !== 'Home'; i++) { await sleep(20); title = (await cdp.send('Runtime.evaluate', { expression: 'document.title' }, s).catch(() => ({ result: {} }))).result.value; } eq(title, 'Home'); });
const autoAttach = (client, enabled, filter) => client.send('Target.setAutoAttach', {
  autoAttach: enabled, waitForDebuggerOnStart: enabled, flatten: true, filter,
});
const title = async p => (await p.send('Runtime.evaluate', { expression: 'document.title' })).result.value;

t('disabling auto-attach resumes a page and keeps its explicit session', async ({ cdp, base, eq }) => {
  await autoAttach(cdp, true);
  cdp.events.length = 0;
  const p = await cdp.page(base + '/?paused');
  const { sessionId, waitingForDebugger } = (await cdp.wait('Target.attachedToTarget')).params;
  eq(waitingForDebugger, true);
  eq(await title(p), '');
  await p.send('Page.enable');
  await autoAttach(cdp, false);
  const detached = cdp.events.filter(e => e.method === 'Target.detachedFromTarget' && e.params.targetId === p.targetId);
  eq(detached.map(e => e.params.sessionId), [sessionId]);
  eq((await cdp.send('Page.enable', {}, sessionId).catch(e => e)).code, -32001);
  await p.wait('Page.loadEventFired');
  eq(await title(p), 'Home');
});

t('disabling auto-attach leaves another client holding the page', async ({ cdp, base, eq }) => {
  const other = await Cdp.open(cdp.url);
  try {
    await autoAttach(cdp, true);
    await autoAttach(other, true);
    other.events.length = 0;
    const url = base + '/?two-holds';
    const p = await cdp.page(url);
    const { sessionId, waitingForDebugger } = (await other.wait('Target.attachedToTarget')).params;
    eq(waitingForDebugger, true);
    await p.send('Page.enable');
    await autoAttach(cdp, false);
    // The page processes a resume before this round trip and reports navigation
    // start before it waits for the network.
    await p.send('Page.getFrameTree');
    const started = () => cdp.events.some(e => e.sessionId === p.sessionId &&
      e.method === 'Page.frameStartedNavigating' && e.params.url === url);
    eq(started(), false);
    await other.send('Runtime.runIfWaitingForDebugger', {}, sessionId);
    await p.wait('Page.loadEventFired');
    eq(started(), true);
    eq(await title(p), 'Home');
  } finally { other.ws.terminate(); }
});

t('invalid auto-attach flags leave a paused session intact', async ({ cdp, base, eq }) => {
  await autoAttach(cdp, true);
  cdp.events.length = 0;
  const { targetId } = await cdp.send('Target.createTarget', { url: base + '/?invalid-flags' });
  const { sessionId, waitingForDebugger } = (await cdp.wait('Target.attachedToTarget')).params;
  eq(waitingForDebugger, true);
  for (const params of [
    {},
    { waitForDebuggerOnStart: false },
    { autoAttach: 'false', waitForDebuggerOnStart: false },
    { autoAttach: false },
    { autoAttach: false, waitForDebuggerOnStart: 0 },
  ]) {
    const error = await cdp.send('Target.setAutoAttach', { flatten: true, ...params }).catch(e => e);
    eq(error.code, -32602);
  }
  eq((await cdp.send('Target.getTargetInfo', {}, sessionId)).targetInfo.targetId, targetId);
  eq(cdp.events.some(e => e.method === 'Target.detachedFromTarget'), false);
  await autoAttach(cdp, false);
  eq(cdp.events.some(e => e.method === 'Target.detachedFromTarget' && e.params.sessionId === sessionId), true);
});

async function startReplyWorker(p) {
  await p.send('Runtime.evaluate', { expression: `
    window.worker = new Worker(URL.createObjectURL(new Blob(['postMessage(42)'], {type:'text/javascript'})));
    window.reply = new Promise(resolve => worker.onmessage = e => resolve(e.data)); void 0` });
}

t('a worker held by an explicit session does not block the page when browser auto-attach ends', async ({ cdp, base, eq }) => {
  await autoAttach(cdp, true);
  cdp.events.length = 0;
  const p = await cdp.page(base + '/?worker-hold');
  eq((await cdp.wait('Target.attachedToTarget')).params.waitingForDebugger, true);
  await p.send('Page.enable');
  await autoAttach(p, true);
  await startReplyWorker(p);
  const worker = (await p.wait('Target.attachedToTarget')).params;
  eq([worker.targetInfo.type, worker.waitingForDebugger], ['worker', true]);
  await autoAttach(cdp, false);
  await p.wait('Page.loadEventFired');
  eq(await title(p), 'Home');
});

t('disabling browser auto-attach reports only the page when its worker is also detached', async ({ cdp, eq }) => {
  const p = await cdp.page();
  cdp.events.length = 0;
  await autoAttach(cdp, true, [{ type: 'page' }]);
  const page = (await cdp.waitAny(e => e.method === 'Target.attachedToTarget' &&
    e.params.targetInfo.targetId === p.targetId)).params.sessionId;
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, page);
  await startReplyWorker(p);
  const worker = (await cdp.wait('Target.attachedToTarget', page)).params;
  eq([worker.targetInfo.type, worker.waitingForDebugger], ['worker', true]);
  await autoAttach(cdp, false);
  eq((await p.send('Runtime.evaluate', { expression: 'reply', awaitPromise: true })).result.value, 42);
  const ids = [page, worker.sessionId];
  const detached = cdp.events.filter(e => e.method === 'Target.detachedFromTarget' && ids.includes(e.params.sessionId));
  eq(detached.map(e => [e.sessionId, e.params.sessionId]), [[undefined, page]]);
  for (const id of ids) eq((await cdp.send('Runtime.enable', {}, id).catch(e => e)).code, -32001);
  await p.send('Runtime.evaluate', { expression: 'worker.terminate()' });
});

t('auto-attach filters affect new attachments and keep existing sessions', async ({ cdp, eq }) => {
  const p = await cdp.page();
  cdp.events.length = 0;
  await autoAttach(cdp, true);
  const attached = () => cdp.events.filter(e => e.method === 'Target.attachedToTarget' && e.params.targetInfo.targetId === p.targetId);
  eq(attached().length, 1);
  const { sessionId, waitingForDebugger } = attached()[0].params;
  eq(waitingForDebugger, false);
  await autoAttach(cdp, true, []);
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  eq(cdp.events.some(e => e.method === 'Target.attachedToTarget' && e.params.targetInfo.targetId === targetId), false);
  await autoAttach(cdp, true);
  eq(attached().length, 1);
  eq((await autoAttach(cdp, false, [{ type: 'page' }]).catch(e => e)).code, -32602);
  await cdp.send('Page.enable', {}, sessionId);
  await autoAttach(cdp, false, []);
  eq((await cdp.send('Page.enable', {}, sessionId).catch(e => e)).code, -32001);
  await p.send('Page.enable');
});

t('disabling page auto-attach releases a paused worker', async ({ cdp, eq }) => {
  const p = await cdp.page();
  await autoAttach(p, true);
  await startReplyWorker(p);
  const { sessionId, waitingForDebugger, targetInfo } = (await p.wait('Target.attachedToTarget')).params;
  eq([targetInfo.type, waitingForDebugger], ['worker', true]);
  const explicit = await p.send('Target.attachToTarget', { targetId: targetInfo.targetId, flatten: true });
  await autoAttach(p, false);
  const detached = await p.wait('Target.detachedFromTarget');
  eq([detached.params.sessionId, detached.params.targetId], [sessionId, targetInfo.targetId]);
  eq((await cdp.send('Runtime.enable', {}, sessionId).catch(e => e)).code, -32001);
  eq((await p.send('Runtime.evaluate', { expression: 'reply', awaitPromise: true })).result.value, 42);
  eq((await cdp.send('Runtime.evaluate', { expression: '6*7' }, explicit.sessionId)).result.value, 42);
  await p.send('Runtime.evaluate', { expression: 'worker.terminate()' });
});

t('a context closes its pages', async ({ cdp, eq }) => { const { browserContextId } = await cdp.send('Target.createBrowserContext'); const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId }); await cdp.send('Target.disposeBrowserContext', { browserContextId }); eq((await cdp.send('Target.getTargets')).targetInfos.some(x => x.targetId === targetId), false); const e = await cdp.send('Target.createTarget', { url: 'about:blank', browserContextId }).catch(e => e); eq(e instanceof Error, true); });
for (const [method, how] of [['Target.closeTarget', 'closed by the client'], ['Page.close', 'closed through its session']]) t(`a page ${how} keeps what pagehide saves and sends`, async ({ cdp, eq }) => {
  const beacons = [];
  const site = http.createServer((req, res) => { if (req.method === 'POST') beacons.push(req.url); res.setHeader('content-type', 'text/html'); res.end('<title>x</title>'); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  try {
    const url = `http://127.0.0.1:${site.address().port}/`;
    const open = async () => { const p = await cdp.page(); await p.send('Page.enable'); await p.send('Page.navigate', { url }); await p.wait('Page.loadEventFired'); return p; };
    const other = await open(), p = await open();
    await p.send('Runtime.evaluate', { expression: "addEventListener('pagehide', () => { localStorage.setItem('left', 'saved'); navigator.sendBeacon('/beacon'); }); 0" });
    if (method === 'Page.close') await p.send(method); else await cdp.send(method, { targetId: p.targetId });
    let left; for (let i = 0; i < 100 && !(left && beacons.length); i++) { await sleep(20); left = (await other.send('Runtime.evaluate', { expression: "localStorage.getItem('left')" })).result.value; }
    eq([left, beacons], ['saved', ['/beacon']]);
  } finally { site.closeAllConnections(); site.close(); }
});
t('Page.close publishes a cookie set in pagehide without a beacon', async ({ cdp, base, eq }) => {
  const open = async () => {
    const p = await cdp.page();
    await p.send('Page.enable');
    await p.send('Page.navigate', { url: base + '/' });
    await p.wait('Page.loadEventFired');
    return p;
  };
  const peer = await open(), p = await open();
  await p.send('Runtime.evaluate', { expression: "addEventListener('pagehide', () => { document.cookie = 'onclose=yes; Path=/'; })" });
  await p.send('Page.close');
  let saved = false;
  for (let i = 0; i < 50 && !saved; i++) {
    await sleep(20);
    saved = (await peer.send('Runtime.evaluate', { expression: "document.cookie.includes('onclose=yes')" })).result.value;
  }
  eq(saved, true);
});
t('Page.close bounds a slow pagehide handler', async ({ cdp, base, ok }) => {
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  const p = await cdp.page();
  await p.send('Page.enable');
  await p.send('Page.navigate', { url: base + '/' });
  await p.wait('Page.loadEventFired');
  await p.send('Runtime.evaluate', { expression: "addEventListener('pagehide', () => { const end = Date.now() + 2000; while (Date.now() < end) {} })" });
  const start = Date.now();
  await p.send('Page.close');
  const gone = () => cdp.events.some(e => e.method === 'Target.targetDestroyed' && e.params.targetId === p.targetId);
  while (!gone() && Date.now() - start < 1500) await sleep(20);
  ok(gone() && Date.now() - start < 1500);
});
t('a page stuck in a loop can be closed', async ({ cdp, eq }) => { const p = await cdp.page(); p.send('Runtime.evaluate', { expression: 'for(;;);' }).catch(() => {}); await sleep(50); eq((await cdp.send('Target.closeTarget', { targetId: p.targetId })).success, true); });
t('evaluate with a timeout stops a loop', async ({ cdp, ok, eq }) => { const p = await cdp.page(); const r = await p.send('Runtime.evaluate', { expression: 'for(;;);', timeout: 100 }).catch(e => e); ok(r instanceof Error || r.exceptionDetails); eq((await p.send('Runtime.evaluate', { expression: '7' })).result.value, 7); });
t('a crashed page says so', async ({ cdp, ok, eq }) => { const p = await cdp.page(); await p.send('Inspector.enable'); p.send('Page.crash').catch(() => {}); ok(await p.wait('Inspector.targetCrashed')); eq((await cdp.send('Browser.getVersion')).protocolVersion, '1.3'); });
t('a client that leaves takes nothing with it', async ({ cdp, eq }) => { const c = await Cdp.open(cdp.url); const p = await c.page(); c.ws.terminate(); await sleep(50); eq((await cdp.send('Target.getTargets')).targetInfos.some(x => x.targetId === p.targetId), true); await cdp.send('Target.closeTarget', { targetId: p.targetId }); });
t('a context disposed with its client', async ({ cdp, eq }) => { const c = await Cdp.open(cdp.url); const { browserContextId } = await c.send('Target.createBrowserContext', { disposeOnDetach: true }); const { targetId } = await c.send('Target.createTarget', { url: 'about:blank', browserContextId }); c.ws.terminate(); await sleep(300); eq((await cdp.send('Target.getTargets')).targetInfos.some(x => x.targetId === targetId), false); });
t('a client may connect to a page directly', async ({ cdp, eq }) => { const p = await cdp.page(); const c = await Cdp.open(root(cdp).replace('http', 'ws') + '/devtools/page/' + p.targetId); eq((await c.send('Runtime.evaluate', { expression: '6*7' })).result.value, 42); c.ws.close(); });
t('remote objects and properties', async ({ cdp, eq }) => { const p = await cdp.page(); const { result: r } = await p.send('Runtime.evaluate', { expression: '({a:1,get b(){return 2},[Symbol.iterator]:0})' }); eq([r.type, r.className, r.description], ['object', 'Object', 'Object']); const { result } = await p.send('Runtime.getProperties', { objectId: r.objectId, ownProperties: true }); eq(result.map(x => x.name), ['a', 'b', 'Symbol(Symbol.iterator)']); eq(result[0].value.value, 1); eq(result[1].get.type, 'function'); await p.send('Runtime.releaseObject', { objectId: r.objectId }); const e = await p.send('Runtime.getProperties', { objectId: r.objectId }).catch(e => e); eq(e.message, 'Could not find object with given id'); });
t('kinds of remote objects', async ({ cdp, eq }) => { const p = await cdp.page(); const kinds = []; for (const x of ['undefined', 'null', '[1,2]', 'new Map([[1,2]])', '/a/g', 'new Error("m")', 'Promise.resolve()', 'new Uint8Array(3)', 'document.body', 'Symbol("s")', '12n', '()=>1', 'NaN', 'new Date(0)']) { const { result: r } = await p.send('Runtime.evaluate', { expression: '(' + x + ')' }); kinds.push([r.type, r.subtype ?? '', r.className ?? '', r.unserializableValue ?? ''].join('/')); } eq(kinds, ['undefined///', 'object/null//', 'object/array/Array/', 'object/map/Map/', 'object/regexp/RegExp/', 'object/error/Error/', 'object/promise/Promise/', 'object/typedarray/Uint8Array/', 'object/node/HTMLBodyElement/', 'symbol///', 'bigint///12n', 'function//Function/', 'number///NaN', 'object/date/Date/']); });
t('exceptions carry a stack', async ({ cdp, eq, ok }) => { const p = await cdp.page(); await p.send('Runtime.enable'); const r = await p.send('Runtime.evaluate', { expression: 'function deep(){throw new RangeError("far")}\ndeep()\n//# sourceURL=mine.js' }); const x = r.exceptionDetails; eq([x.text, x.exception.className, x.exception.subtype], ['Uncaught', 'RangeError', 'error']); ok(x.exception.description.startsWith('RangeError: far\n'), x.exception.description); eq(x.stackTrace.callFrames[0].functionName, 'deep'); eq(x.stackTrace.callFrames[0].url, 'mine.js'); });
t('a cycle cannot be returned by value', async ({ cdp, eq }) => { const p = await cdp.page(); const e = await p.send('Runtime.evaluate', { expression: 'a={};a.a=a', returnByValue: true }).catch(e => e); eq(e.message, 'Object reference chain is too long'); });
t('buttonless mouse presses do not activate controls', async ({ cdp, eq }) => {
  const { send } = await cdp.page();
  const evaluate = async expression => (await send('Runtime.evaluate', { expression })).result.value;
  await evaluate(`document.body.innerHTML = '<button style="width:100px;height:60px">Go</button>';
    window.log = [];
    for (const name of ['mousedown', 'mouseup', 'click', 'auxclick'])
      document.addEventListener(name, () => log.push(name))`);
  const error = await send('Input.dispatchMouseEvent',
    { type: 'mousePressed', x: 25, y: 25, button: 'invalid' }).catch(e => e);
  eq(error.message, 'Invalid mouse button');
  for (const button of ['none', undefined, 'left']) {
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', { type, x: 25, y: 25, button, clickCount: 1 });
    eq(await evaluate('log.join()'), button === 'left' ? 'mousedown,mouseup,click' : '');
  }
});

t('buttonless release clears a pending drag without clicking', async ({ cdp, eq }) => {
  const { send } = await cdp.page();
  await send('Runtime.evaluate', { expression: `document.body.innerHTML =
    '<button draggable=true style="width:100px;height:60px">Go</button>';
    window.log = [];
    for (const name of ['mousedown', 'click', 'dragstart'])
      document.addEventListener(name, () => log.push(name))` });
  const mouse = params => send('Input.dispatchMouseEvent', { x: 25, y: 25, ...params });
  await mouse({ type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1 });
  await mouse({ type: 'mouseReleased', buttons: 0 });
  await mouse({ type: 'mouseMoved', buttons: 0, x: 75 });
  eq((await send('Runtime.evaluate', { expression: 'log.join()' })).result.value, 'mousedown');
});

t('CDP touch drags have isolated scroll default actions', async ({ cdp, eq }) => {
  const { send } = await cdp.page();
  const evaluate = async expression => (await send('Runtime.evaluate', { expression })).result.value;
  const swipe = async (from = 180, to = 80, steps = 1) => {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 80, y: from, id: 1 }] });
    for (let i = 1; i <= steps; i++)
      await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 80, y: from + (to - from) * i / steps, id: 1 }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await evaluate(`document.body.innerHTML = '<div style=\"height:2000px\"></div>'; window.wheels=0; window.cancelMove=e=>e.preventDefault(); window.cancelStart=e=>e.preventDefault(); addEventListener('wheel',()=>wheels++)`);
  await swipe();
  eq(await evaluate('JSON.stringify([scrollY > 0, wheels])'), '[true,0]');
  await evaluate(`scrollTo(0,0); addEventListener('touchmove',cancelMove,{passive:false})`);
  await swipe();
  eq(await evaluate('scrollY'), 0);
  await evaluate(`removeEventListener('touchmove',cancelMove,{passive:false}); scrollTo(0,0)`);
  await swipe();
  eq(await evaluate('scrollY > 0'), true);
  await evaluate(`document.body.innerHTML='<div style=\"touch-action:none;height:2000px\"></div>';scrollTo(0,0)`);
  await swipe();
  eq(await evaluate('scrollY'), 0);
  await evaluate(`document.body.innerHTML='<div style=\"touch-action:auto;height:2000px\"></div>';scrollTo(0,0)`);
  await swipe();
  eq(await evaluate('scrollY > 0'), true);
  await evaluate(`document.body.innerHTML='<div style=\"touch-action:none\"><div style=\"height:2000px\"></div></div>';scrollTo(0,0)`);
  await swipe();
  eq(await evaluate('scrollY'), 0);
  await evaluate(`document.body.innerHTML='<div id=box style=\"height:300px;overflow:auto\"><div style=\"height:1000px\"></div></div>';window.box=document.getElementById('box');scrollTo(0,0)`);
  await swipe(100,20);
  eq(await evaluate('box.scrollTop > 0'), true);
  await evaluate(`document.body.innerHTML='<div style=\"height:2000px\"></div>';scrollTo(0,0);addEventListener('touchstart',cancelStart,{passive:false})`);
  await swipe();
  eq(await evaluate('scrollY'), 0);
  await evaluate(`removeEventListener('touchstart',cancelStart,{passive:false});scrollTo(0,0)`);
  await swipe(180,178);
  eq(await evaluate('scrollY'), 0);
  await evaluate(`document.body.innerHTML='<button id=button style=\"height:2000px;width:200px\">tap</button>';window.jitterClicks=0;button.onclick=()=>jitterClicks++;scrollTo(0,0)`);
  await swipe(180,178);
  eq(await evaluate('JSON.stringify([scrollY,jitterClicks])'), '[0,1]');
  await evaluate(`document.body.innerHTML=''; window.frame=document.createElement('iframe'); frame.style.cssText='position:absolute;left:0;top:0;border:0;transform:scale(2);transform-origin:0 0'; document.body.append(frame); const d=frame.contentDocument; d.body.innerHTML='<button id=button style=\"height:200px;width:200px\">tap</button>'; d.defaultView.clicks=0; d.getElementById('button').onclick=()=>d.defaultView.clicks++`);
  eq(await evaluate('frame.contentDocument.getElementById("button").textContent'), 'tap');
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 100, y: 100, id: 9 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  eq(await evaluate('frame.contentWindow.clicks'), 1);
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 100, y: 100, id: 9 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 75, y: 75, id: 9 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 50, y: 50, id: 9 }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  eq(await evaluate('frame.contentWindow.clicks'), 1);
  await evaluate(`document.body.innerHTML='<button id=button style=\"height:2000px;width:200px\">tap</button>';window.clicks=0;button.onclick=()=>clicks++;scrollTo(0,0)`);
  await swipe(180,160,10);
  eq(await evaluate('JSON.stringify([scrollY > 0, clicks])'), '[true,0]');
});

t('buttonless mouse release leaves explicit touches alone', async ({ cdp, eq }) => {
  const { send } = await cdp.page();
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Emulation.setEmitTouchEventsForMouse', { enabled: true });
  await send('Runtime.evaluate', { expression: `window.touches = [];
    for (const name of ['touchstart', 'touchend', 'touchcancel'])
      document.addEventListener(name, () => touches.push(name))` });
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 25, y: 25, id: 0 }] });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 25, y: 25, buttons: 0 });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  eq((await send('Runtime.evaluate', { expression: 'touches.join()' })).result.value, 'touchstart,touchend');
});

// Headers and body completion are gated by the test, never by a server timer.
for (const committed of [false, true]) {
  t(`Page.stopLoading cancels a document ${committed ? 'after' : 'before'} response headers`, async ({ cdp, eq, ok }) => {
    const deferred = () => { let resolve; const promise = new Promise(r => resolve = r); return { promise, resolve }; };
    const requested = deferred(), closed = deferred();
    const targets = [];
    let documentResponse, finished = false;
    const site = http.createServer((req, res) => {
      if (req.url !== '/document') { res.end('<!doctype html><p>sibling</p>'); return; }
      documentResponse = res;
      req.socket.once('close', () => closed.resolve());
      res.once('finish', () => finished = true);
      if (committed) {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.flushHeaders();
        res.write('<!doctype html><body><p>streaming</p>');
      }
      requested.resolve();
    });
    const within = async promise => {
      let timer;
      try { return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('document socket was not cancelled')), 2000);
      })]); } finally { clearTimeout(timer); }
    };
    try {
      await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
      const base = `http://127.0.0.1:${site.address().port}`;
      const sibling = await cdp.page(); targets.push(sibling.targetId);
      await sibling.send('Runtime.evaluate', { expression: 'window.counter = 41; window.saved = { value: 17 }' });
      const page = await cdp.page(); targets.push(page.targetId);
      await page.send('Network.enable');
      await page.send('Page.enable');
      const url = base + '/document';
      const navigation = page.send('Page.navigate', { url });
      await requested.promise;
      const response = m => m.sessionId === page.sessionId && m.method === 'Network.responseReceived' && m.params.response.url === url;
      if (committed) {
        await cdp.waitAny(response);
        await navigation;
        await cdp.waitAny(m => m.sessionId === page.sessionId && m.method === 'Page.frameNavigated' && m.params.frame.url === url);
      } else {
        ok(!cdp.events.some(response), 'no response headers have arrived');
      }
      await page.send('Page.stopLoading');
      await within(closed.promise);
      eq(finished, false);
      if (!committed) eq((await navigation).errorText, 'net::ERR_ABORTED');
      eq((await sibling.send('Runtime.evaluate', { expression: '[++counter, saved.value]', returnByValue: true })).result.value, [42, 17]);
    } finally {
      documentResponse?.end('<p>body finished</p>');
      site.closeAllConnections();
      await new Promise(resolve => site.close(resolve));
      for (const targetId of targets) await cdp.send('Target.closeTarget', { targetId });
    }
  });
}

t('navigation tells its story in order', async ({ cdp, base, eq }) => { const p = await cdp.page(); await p.send('Page.enable'); await p.send('Page.setLifecycleEventsEnabled', { enabled: true }); await p.send('Runtime.enable'); await p.send('Network.enable'); await sleep(50); cdp.events.length = 0; const r = await p.send('Page.navigate', { url: base + '/' }); await cdp.waitAny(m => m.method === 'Page.lifecycleEvent' && m.params.name === 'load' && m.params.loaderId === r.loaderId); const want = ['Network.requestWillBeSent', 'Network.responseReceived', 'Runtime.executionContextsCleared', 'Page.frameNavigated', 'Runtime.executionContextCreated', 'Page.domContentEventFired', 'Page.loadEventFired']; const seen = []; for (const e of cdp.events) if (want.includes(e.method) && !seen.includes(e.method)) seen.push(e.method); eq(seen, want); const q = cdp.events.find(e => e.method === 'Network.requestWillBeSent').params; eq([q.requestId, q.type, q.frameId], [r.loaderId, 'Document', p.targetId]); });
t('navigation timing is present over CDP after initial, repeat URL, and redirect navigations', async ({ cdp, base, eq, ok }) => {
  const p = await cdp.page();
  const timing = async url => {
    await p.send('Page.navigate', { url });
    const result = await p.send('Runtime.evaluate', { expression: `JSON.stringify({entries:performance.getEntriesByType('navigation').length,named:performance.getEntriesByName(location.href).length,type:performance.getEntriesByType('navigation')[0]?.type,redirects:performance.getEntriesByType('navigation')[0]?.redirectCount})` });
    return result.result.value;
  };
  eq(await timing(base + '/'), '{"entries":1,"named":1,"type":"navigate","redirects":0}');
  eq(await timing(base + '/'), '{"entries":1,"named":1,"type":"navigate","redirects":0}');
  eq(await timing(base + '/redirect2'), '{"entries":1,"named":1,"type":"navigate","redirects":1}');
  await p.send('Page.navigate', { url: base + '/slow?ms=180' });
  const slow = JSON.parse((await p.send('Runtime.evaluate', { expression: `JSON.stringify((() => { const n=performance.getEntriesByType('navigation')[0]; return {fetchStart:n.fetchStart,responseStart:n.responseStart,duration:n.duration,responseStatus:n.responseStatus} })())` })).result.value);
  ok(slow.responseStart > slow.fetchStart, JSON.stringify(slow));
  ok(slow.duration >= slow.responseStart, JSON.stringify(slow));
  eq(slow.responseStatus, 200);
  await p.send('Page.navigate', { url: base + '/slow?ms=180' });
  const frame = JSON.parse((await p.send('Runtime.evaluate', { expression: `new Promise(resolve => requestAnimationFrame(timestamp => resolve(JSON.stringify({timestamp,now:performance.now()}))))` , awaitPromise: true })).result.value);
  ok(frame.timestamp >= frame.now - 25, JSON.stringify(frame));
  ok(frame.timestamp <= frame.now + 25, JSON.stringify(frame));
  await p.send('Page.navigate', { url: base + '/slow?ms=180' });
  const scroll = JSON.parse((await p.send('Runtime.evaluate', { expression: `new Promise(resolve => { document.body.style.height='4000px'; scrollTo({top:900,behavior:'smooth'}); requestAnimationFrame(() => { const first=scrollY; requestAnimationFrame(() => resolve(JSON.stringify({first,second:scrollY}))) }) })`, awaitPromise: true })).result.value);
  ok(scroll.first > 0 && scroll.first < 900, JSON.stringify(scroll));
  ok(scroll.second > scroll.first && scroll.second < 900, JSON.stringify(scroll));
  await p.send('Page.navigate', { url: base + '/slow?ms=180' });
  const timeline = JSON.parse((await p.send('Runtime.evaluate', { expression: `new Promise(resolve => requestAnimationFrame(timestamp => { const animation=document.body.animate({opacity:[0,1]}, {duration:1000,fill:'both'}); animation.startTime=document.timeline.currentTime; resolve(JSON.stringify({raf:timestamp,timeline:document.timeline.currentTime,start:animation.startTime,progress:animation.currentTime})) }))`, awaitPromise: true })).result.value);
  ok(Math.abs(timeline.raf - timeline.timeline) < 25, JSON.stringify(timeline));
  ok(Math.abs(timeline.start - timeline.timeline) < 1, JSON.stringify(timeline));
  ok(timeline.progress >= 0 && timeline.progress < 25, JSON.stringify(timeline));
  const starts = JSON.parse((await p.send('Runtime.evaluate', { expression: `(() => { const t=document.timeline.currentTime; const make=start => { const a=document.body.animate({opacity:[0,1]}, {duration:1000,fill:'both'}); a.startTime=start; return a.currentTime; }; return JSON.stringify({zero:make(t),past:make(t-25),future:make(t+25),reverse:(() => { const a=document.body.animate({opacity:[0,1]}, {duration:1000,fill:'both'}); a.playbackRate=-1; a.startTime=t+25; return a.currentTime; })()}) })()` })).result.value);
  eq(starts.zero, 0);
  ok(starts.past > 0, JSON.stringify(starts));
  ok(starts.future < 0, JSON.stringify(starts));
  ok(starts.reverse > 0, JSON.stringify(starts));
  await p.send('Page.navigate', { url: base + '/slow?ms=180' });
  const scrollTimeline = JSON.parse((await p.send('Runtime.evaluate', { expression: `(() => { document.body.style.height='4000px'; const timeline=new ScrollTimeline({source:document.scrollingElement}); const animation=document.body.animate({opacity:[0,1]}, {duration:1000,timeline,fill:'both'}); animation.startTime=0; scrollTo(0, 1200); return JSON.stringify({start:animation.startTime,progress:animation.currentTime.value}) })()`, awaitPromise: true })).result.value);
  eq(scrollTimeline.start, 0);
  ok(scrollTimeline.progress > 0 && scrollTimeline.progress < 100, JSON.stringify(scrollTimeline));
});
t('subframe navigation timing records its response before its head is dispatched', async ({ cdp, base, eq, ok }) => {
  const p = await cdp.page();
  await p.send('Page.enable');
  await p.send('Page.navigate', { url: base + '/timing-parent' });
  await p.wait('Page.loadEventFired');
  const tree = await p.send('Page.getFrameTree');
  const child = tree.frameTree.childFrames[0].frame.id;
  const value = (await p.send('Runtime.evaluate', { expression: `JSON.stringify((() => { const n=performance.getEntriesByType('navigation')[0]; return {responseStart:n.responseStart,responseStatus:n.responseStatus} })())`, contextId: (await p.send('Page.createIsolatedWorld', { frameId: child, worldName: 'timing-check' })).executionContextId })).result.value;
  const timing = JSON.parse(value);
  ok(timing.responseStart > 0, JSON.stringify(timing));
  eq(timing.responseStatus, 200);
});

t('a link to this URL reloads without a same-document event', async ({ cdp, base, eq }) => {
  const page = await cdp.page();
  await page.send('Page.enable');
  const url = base + '/history';
  const { loaderId } = await page.send('Page.navigate', { url });
  await page.wait('Page.loadEventFired');
  cdp.events.length = 0;
  await page.send('Runtime.evaluate', {
    expression: "const link = document.querySelector('#hash'); link.href = location.href; link.click()",
  });
  const commit = await page.wait('Page.frameNavigated');
  eq(commit.params.frame.url, url);
  eq(commit.params.frame.loaderId !== loaderId, true);
  eq(cdp.events.some(e => e.method === 'Page.navigatedWithinDocument'), false);
  await page.wait('Page.loadEventFired');
  await page.send('Runtime.evaluate', { expression: "document.querySelector('#hash').click()" });
  eq((await page.wait('Page.navigatedWithinDocument')).params.url, url + '#part');
});

t('a large answer arrives whole', async ({ cdp, eq }) => { const p = await cdp.page(); const { result } = await p.send('Runtime.evaluate', { expression: '"x".repeat(8e6)' }); eq(result.value.length, 8e6); });
t('a large command arrives whole', async ({ cdp, eq }) => { const p = await cdp.page(); eq((await p.send('Runtime.evaluate', { expression: JSON.stringify('y'.repeat(4e6)) + '.length' })).result.value, 4e6); });
t('a large reply can cross a large command', async ({ cdp, eq }) => {
  const p = await cdp.page();
  const text = 'x'.repeat(256 * 1024);
  const expression = JSON.stringify(text);
  const [reply, command] = await Promise.all([
    p.send('Runtime.evaluate', { expression }),
    p.send('Runtime.evaluate', { expression: expression + '.length' }),
  ]);
  eq(reply.result.value, text);
  eq(command.result.value, text.length);
});
t('many commands at once keep their order', async ({ cdp, eq }) => { const p = await cdp.page(); const r = await Promise.all(Array.from({ length: 300 }, (_, i) => p.send('Runtime.evaluate', { expression: 'window.n=(window.n||0)+1' }))); eq(r.map(x => x.result.value), Array.from({ length: 300 }, (_, i) => i + 1)); });
t('twenty pages at once', async ({ cdp, eq }) => { const ps = await Promise.all(Array.from({ length: 20 }, () => cdp.page())); eq((await Promise.all(ps.map((p, i) => p.send('Runtime.evaluate', { expression: String(i) })))).map(r => r.result.value), Array.from({ length: 20 }, (_, i) => i)); await Promise.all(ps.map(p => cdp.send('Target.closeTarget', { targetId: p.targetId }))); });
t('DOM whitespace is a per-session tree option', async ({ cdp, eq }) => {
  const page = await cdp.page();
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  const all = (method, params) => cdp.send(method, params, sessionId);
  await page.send('Runtime.evaluate', {
    expression: `document.body.innerHTML = ' <p> </p>\\n<div> x </div>&nbsp;<b></b>\\u2003'`,
  });
  await page.send('DOM.enable');
  await all('DOM.enable', { includeWhitespace: 'all' });
  for (const [send, expected] of [[page.send, ['P', 'DIV', '\u00a0', 'B']], [all, [' ', 'P', '\n', 'DIV', '\u00a0', 'B', '\u2003']]]) {
    const { root } = await send('DOM.getDocument', { depth: -1 });
    const body = root.children.find(n => n.nodeName === 'HTML').children.find(n => n.nodeName === 'BODY');
    eq(body.childNodeCount, expected.length);
    eq(body.children.map(n => n.nodeValue || n.nodeName), expected);
    eq(body.children.find(n => n.nodeName === 'P').childNodeCount, send === all ? 1 : 0);
    eq(body.children.find(n => n.nodeName === 'DIV').children[0].nodeValue, ' x ');
    const { node } = await send('DOM.describeNode', { nodeId: body.nodeId, depth: 1 });
    eq(node.childNodeCount, expected.length);
  }
  eq((await page.send('Runtime.evaluate', { expression: 'document.body.childNodes.length' })).result.value, 7);
});

t('DOM whitespace: explicit text references and edits', async ({ cdp, eq, ok }) => {
  const page = await cdp.page();
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  const all = (method, params) => cdp.send(method, params, sessionId);
  await page.send('Runtime.evaluate', { expression: "document.body.innerHTML = '<p> </p><div>x</div>'" });
  await page.send('DOM.enable');
  await all('DOM.enable', { includeWhitespace: 'all' });
  await all('DOM.enable');
  const body = async send => {
    const { root } = await send('DOM.getDocument', { depth: -1 });
    return root.children.find(n => n.nodeName === 'HTML').children.find(n => n.nodeName === 'BODY');
  };
  await body(page.send);
  const full = await body(all);
  eq(full.children[0].childNodeCount, 1);
  const { result } = await page.send('Runtime.evaluate', { expression: "document.querySelector('p').firstChild" });
  const { nodeId } = await page.send('DOM.requestNode', { objectId: result.objectId });
  const contains = (nodes, id) => nodes.some(n => n.nodeId === id || contains(n.children || [], id));
  const published = id => cdp.events.some(e => e.sessionId === page.sessionId &&
    e.method === 'DOM.setChildNodes' && contains(e.params.nodes, id));
  ok(published(nodeId));
  const { searchId } = await page.send('DOM.performSearch', { query: '//p/text()' });
  const { nodeIds } = await page.send('DOM.getSearchResults', { searchId, fromIndex: 0, toIndex: 1 });
  ok(published(nodeIds[0]));
  const filtered = await body(page.send);
  const edit = value => all('DOM.setNodeValue', { nodeId: full.children[1].children[0].nodeId, value });
  const seen = (session, method) => cdp.events.find(e => e.sessionId === session && e.method === method);
  cdp.events.length = 0;
  await edit(' ');
  await page.send('Runtime.evaluate', { expression: '0' });
  eq(seen(page.sessionId, 'DOM.childNodeRemoved').params.parentNodeId, filtered.children[1].nodeId);
  eq(seen(sessionId, 'DOM.characterDataModified').params.characterData, ' ');
  await edit('new');
  await page.send('Runtime.evaluate', { expression: '0' });
  eq(seen(page.sessionId, 'DOM.childNodeInserted').params.node.nodeValue, 'new');
});

t('collapsed DOM parents get child counts rather than unknown IDs', async ({ cdp, eq }) => {
  const page = await cdp.page();
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: page.targetId, flatten: true });
  const all = (method, params) => cdp.send(method, params, sessionId);
  await page.send('Runtime.evaluate', { expression: "document.body.innerHTML = '<div><b></b>x</div>'" });
  await page.send('DOM.enable');
  await all('DOM.enable', { includeWhitespace: 'all' });
  const div = async (send, depth) => {
    const { root } = await send('DOM.getDocument', { depth });
    return root.children.find(n => n.nodeName === 'HTML').children.find(n => n.nodeName === 'BODY').children[0];
  };
  const collapsed = await div(page.send, 3);
  const text = (await div(all, -1)).children[1];
  eq(collapsed.childNodeCount, 2);
  eq(collapsed.children, undefined);
  const edit = async value => {
    cdp.events.length = 0;
    await all('DOM.setNodeValue', { nodeId: text.nodeId, value });
    await page.send('Runtime.evaluate', { expression: '0' });
    return cdp.events.filter(e => e.sessionId === page.sessionId && e.method.startsWith('DOM.childNode'));
  };
  for (const [value, count] of [[' ', 1], ['new', 2]]) {
    const events = await edit(value);
    eq(events.map(e => e.method), ['DOM.childNodeCountUpdated']);
    eq(events[0].params, { nodeId: collapsed.nodeId, childNodeCount: count });
  }
  await page.send('DOM.requestChildNodes', { nodeId: collapsed.nodeId });
  eq((await edit(' ')).map(e => e.method), ['DOM.childNodeRemoved']);
});

t('DOM.getDocument and queries', async ({ cdp, base, eq, ok }) => { const p = await cdp.page(base + '/'); await p.send('Page.enable'); for (let i = 0; i < 40 && (await p.send('Runtime.evaluate', { expression: 'location.href+document.readyState' })).result.value !== base + '/complete'; i++) await sleep(20); const { root } = await p.send('DOM.getDocument', { depth: -1 }); eq(root.nodeName, '#document'); const { nodeId } = await p.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#title' }); ok(nodeId); eq((await p.send('DOM.getOuterHTML', { nodeId })).outerHTML, '<h1 id="title">Hello</h1>'); eq((await p.send('DOM.getAttributes', { nodeId })).attributes, ['id', 'title']); eq((await p.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: 'li' })).nodeIds.length, 3); });
t('tracing answers rather than hangs', async ({ cdp, ok }) => { const p = await cdp.page(); await Promise.race([p.send('Tracing.start', {}).then(() => cdp.send('Tracing.end'), () => {}).catch(() => {}), sleep(3000).then(() => { throw new Error('hung'); })]); ok(true); });

t('Enter with a separate char event inserts one newline', async ({ cdp, eq }) => {
  const { send } = await cdp.page();
  const evaluate = async expression => (await send('Runtime.evaluate', { expression })).result.value;
  await evaluate(`document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea'); box.focus();
    const events = [];
    for (const name of ['keydown', 'keypress', 'input', 'keyup'])
      box.addEventListener(name, () => events.push(name))`);
  const enter = (type, text = '') => send('Input.dispatchKeyEvent',
    { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text });
  await enter('keyDown');
  eq(await evaluate('box.value'), '');
  await enter('char', '\r');
  await enter('keyUp');
  eq(await evaluate('box.value'), '\n');
  eq(await evaluate('events.join()'), 'keydown,keypress,input,keyup');
  await enter('keyDown', '\r');
  await enter('keyUp');
  eq(await evaluate('box.value'), '\n\n');
});

t('Input.dispatchKeyEvent types its text when there is no key', async ({ cdp, eq }) => {
  const { send } = await cdp.page();
  const evaluate = async expression => (await send('Runtime.evaluate', { expression })).result.value;
  for (const html of ['<input>', '<textarea></textarea>', '<div contenteditable></div>']) {
    await evaluate(`document.body.innerHTML = '${html}'; var box = document.body.firstChild; box.focus();
      var events = [];
      for (const name of ['keydown', 'keypress', 'beforeinput', 'input'])
        box.addEventListener(name, () => events.push(name)); 0`);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: '外' });
    eq(await evaluate('events.join()'), 'keydown,keypress,beforeinput,input');
    await send('Input.dispatchKeyEvent', { type: 'char', text: 'a' });
    eq(await evaluate('box.value ?? box.textContent'), '外a');
    await send('Input.dispatchKeyEvent', { type: 'char', text: 'Tab' });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', text: 'End' });
    eq(await evaluate('box.value ?? box.textContent'), '外aTabEnd');
  }
});

t('Security.enable explicitly reports that page security state is unsupported', async ({ cdp, eq }) => {
  const page = await cdp.page();
  const error = await page.send('Security.enable').catch(error => error);
  eq([error.code, error.message], [-32601, "'Security.enable' wasn't found"]);
  eq(await page.send('Security.disable'), {});
});


t('a synchronous request waits out emulated latency without Network.enable', async ({ cdp, base, eq }) => { const p = await cdp.page(base + '/'); await p.send('Page.enable'); await sleep(300); await p.send('Network.emulateNetworkConditions', { offline: false, latency: 100, downloadThroughput: -1, uploadThroughput: -1 }); const r = await p.send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const x = new XMLHttpRequest(); x.open('GET', '/api/echo', false); try { x.send(); return x.status; } catch (e) { return e.name; } })()` }); eq(r.result.value, 200); });
t('a preload with nothing to run still makes its named world at once', async ({ cdp, eq }) => {
  const p = await cdp.page();
  await p.send('Page.enable');
  await p.send('Runtime.enable');
  const named = name => cdp.events.filter(e => e.sessionId === p.sessionId && e.method === 'Runtime.executionContextCreated' && e.params.context.name === name).map(e => e.params.context);
  const add = (worldName, runImmediately) => p.send('Page.addScriptToEvaluateOnNewDocument', { source: '', worldName, runImmediately });
  await add('later', false);
  await add('now', true);
  await add('now', true);
  eq([named('later').length, named('now').length], [0, 1]);
  const { frameTree } = await p.send('Page.getFrameTree');
  const { executionContextId } = await p.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'now' });
  eq(executionContextId, named('now')[0].id);
  eq((await p.send('Runtime.evaluate', { expression: '6*7', contextId: executionContextId })).result.value, 42);
});
t('an isolated world can navigate a fragment without a page-world navigation object', async ({ cdp, base, eq, ok }) => {
  const p = await cdp.page();
  await p.send('Page.enable');
  const { loaderId } = await p.send('Page.navigate', { url: base + '/' });
  await p.wait('Page.loadEventFired');
  const { frameTree } = await p.send('Page.getFrameTree');
  const { executionContextId } = await p.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'navigation-probe' });
  const expression = `Promise.race([
    navigation.navigate('#isolated').finished.then(() => location.hash),
    new Promise(resolve => setTimeout(() => resolve('timeout'), 1000)),
  ])`;
  const result = await p.send('Runtime.evaluate', { expression, contextId: executionContextId, awaitPromise: true, returnByValue: true });
  eq(result.result.value, '#isolated');
  await p.send('Runtime.evaluate', { expression: `window.seen = 0; navigation.onnavigate = () => seen++` });
  await p.send('Runtime.evaluate', { expression: `location.hash = '#page-listener'`, contextId: executionContextId });
  eq((await p.send('Runtime.evaluate', { expression: 'seen' })).result.value, 1);
  const race = await cdp.page();
  await race.send('Page.enable');
  await race.send('Page.navigate', { url: base + '/history' });
  await race.wait('Page.loadEventFired');
  const raceFrame = (await race.send('Page.getFrameTree')).frameTree.frame.id;
  const { executionContextId: isolated } = await race.send('Page.createIsolatedWorld', { frameId: raceFrame, worldName: 'navigation-race' });
  await race.send('Runtime.evaluate', { contextId: isolated, expression: `window.started = false; window.release = null; navigation.onnavigate = e => e.intercept({ handler: () => new Promise(resolve => { started = true; release = resolve }) }); window.finished = navigation.navigate('#race').finished.then(() => location.hash)` });
  for (let i = 0; i < 50 && !(await race.send('Runtime.evaluate', { contextId: isolated, expression: 'started' })).result.value; i++) await sleep(20);
  eq((await race.send('Runtime.evaluate', { contextId: isolated, expression: 'started' })).result.value, true);
  await race.send('Runtime.evaluate', { expression: 'navigation' });
  await race.send('Runtime.evaluate', { contextId: isolated, expression: 'release()' });
  const raced = await race.send('Runtime.evaluate', { contextId: isolated, expression: `Promise.race([finished, new Promise(resolve => setTimeout(() => resolve('timeout'), 1000))])`, awaitPromise: true, returnByValue: true });
  eq(raced.result.value, '#race');
  await p.send('Runtime.evaluate', { expression: `window.pageNavigations = 0; navigation.onnavigate = () => pageNavigations++` });
  for (const method of ['back', 'forward', 'traverseTo']) {
    const key = (await p.send('Runtime.evaluate', { expression: 'navigation.entries().find(e => e.url.endsWith("#isolated")).key' })).result.value;
    const call = method === 'traverseTo' ? `navigation.traverseTo(${JSON.stringify(key)})` : `navigation.${method}()`;
    const value = await p.send('Runtime.evaluate', { contextId: executionContextId, expression: `Promise.race([${call}.finished.then(() => location.hash), new Promise(resolve => setTimeout(() => resolve('timeout'), 1000))])`, awaitPromise: true, returnByValue: true });
    ok(value.result.value !== 'timeout');
    eq((await p.send('Runtime.evaluate', { expression: 'pageNavigations' })).result.value, method === 'back' ? 1 : method === 'forward' ? 2 : 3);
  }
});

t('Page.stopLoading ends nested document loads once and keeps API calls alive', async ({ cdp, eq, ok }) => {
  let release, api, closed = false;
  const site = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/outer') return res.end('<iframe src="/middle"></iframe>');
    if (req.url === '/middle') return res.end('<iframe src="/inner"></iframe>');
    if (req.url === '/inner') {
      res.on('close', () => { closed = true; });
      release = res;
      return res.write('<title>First</title><p>early</p>' + ' '.repeat(2048));
    }
    if (req.url === '/api') { api = res; return; }
    res.end('ok');
  });
  const p = await cdp.page();
  try {
    await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
    await p.send('Page.enable');
    const js = async expression => (await p.send('Runtime.evaluate', {expression, returnByValue:true})).result.value;
    await p.send('Page.navigate', {url:'http://127.0.0.1:' + site.address().port + '/outer'});
    for (let i=0; i<100 && await js('frames[0]?.frames[0]?.document.title') !== 'First'; i++) await sleep(20);
    eq(await js('frames[0].frames[0].document.title'), 'First');
    await js("fetch('/api').then(r=>r.text()).then(t=>window.answer=t);1");
    for (let i=0; i<100 && !api; i++) await sleep(20);
    ok(api);
    const at = cdp.events.length;
    await p.send('Page.stopLoading');
    await p.send('Page.stopLoading');
    for (let i=0; i<100 && !closed; i++) await sleep(20);
    ok(closed);
    api.end('done');
    for (let i=0; i<100 && await js('window.answer') !== 'done'; i++) await sleep(20);
    eq(await js('window.answer'), 'done');
    const events = cdp.events.slice(at).filter(e=>e.sessionId===p.sessionId);
    const stops = events.filter(e=>e.method==='Page.frameStoppedLoading');
    eq(stops.length, 3);
    eq(new Set(stops.map(e=>e.params.frameId)).size, 3);
    eq(events.some(e=>e.method==='Page.loadEventFired'), false);
    const next = cdp.events.length;
    await p.send("Page.navigate", {url:"http://127.0.0.1:" + site.address().port + "/next"});
    await cdp.waitAny(e => e.sessionId === p.sessionId && e.method === "Page.loadEventFired" && cdp.events.indexOf(e) >= next);
    await cdp.waitAny(e => e.sessionId === p.sessionId && e.method === "Page.frameStoppedLoading" && cdp.events.indexOf(e) >= next);
    const later = cdp.events.slice(next).filter(e => e.sessionId === p.sessionId);
    eq(later.filter(e => e.method === "Page.frameStoppedLoading").length, 1);
  } finally {
    release?.end(); api?.end(); site.closeAllConnections(); site.close();
    await cdp.send('Target.closeTarget', {targetId:p.targetId});
  }
});

t('focus emulation updates the frame tree and ends with its session', async ({ cdp, eq }) => {
  const p = await cdp.page();
  const run = async expression => (await p.send('Runtime.evaluate', {expression, returnByValue:true})).result.value;
  await run("document.body.innerHTML='<iframe></iframe>';true");
  await run("frames[0].document.body.innerHTML='<iframe></iframe>';true");
  await run("window.docs=[document,frames[0].document,frames[0].frames[0].document];window.log=['','',''];docs.forEach((d,i)=>d.addEventListener('visibilitychange',()=>log[i]+=d.hidden?'h':'v'));true");
  const other = await cdp.page();
  const state = () => run("docs.map((d,i)=>[d.hidden,log[i]])");
  const force = enabled => p.send('Emulation.setFocusEmulationEnabled', {enabled});
  await force(false);
  await force(true);
  await force(true);
  eq(await state(), Array(3).fill([false,'hv']));
  await force(false);
  eq(await state(), Array(3).fill([true,'hvh']));
  await force(true);
  const {sessionId} = await cdp.send('Target.attachToTarget', {targetId:p.targetId,flatten:true});
  await cdp.send('Target.detachFromTarget', {sessionId:p.sessionId});
  eq((await cdp.send('Runtime.evaluate', {expression:'docs.map((d,i)=>[d.hidden,log[i]])',returnByValue:true}, sessionId)).result.value, Array(3).fill([true,'hvhvh']));
  await cdp.send('Target.closeTarget', {targetId:other.targetId});
});

t('window.stop cancels an outstanding location navigation after a redirect', async ({ cdp, eq, ok }) => {
  let requested;
  const held = new Promise(resolve => { requested = resolve; });
  const site = http.createServer((req, res) => {
    if (req.url === '/via') return res.writeHead(302, { location: '/next' }).end();
    if (req.url === '/next') return requested(res);
    res.setHeader('content-type', 'text/html');
    res.end('<title>First</title>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  try {
    const p = await cdp.page();
    const url = 'http://127.0.0.1:' + site.address().port + '/';
    await p.send('Page.enable');
    await p.send('Page.navigate', { url });
    await p.wait('Page.loadEventFired');
    const evaluate = async expression => (await p.send('Runtime.evaluate', { expression })).result.value;
    await evaluate("location.href='/via';1");
    const response = await held;
    await evaluate('window.stop();1');
    for (let i = 0; i < 50 && !response.destroyed; i++) await sleep(20);
    ok(response.destroyed);
    eq(await evaluate('location.href'), url);
    await evaluate("location.href='/later';1");
    for (let i = 0; i < 50 && await evaluate('location.pathname') !== '/later'; i++) await sleep(20);
    eq(await evaluate('location.pathname'), '/later');
  } finally { site.closeAllConnections(); site.close(); }
});

for (const caller of ['f.contentWindow', 'window']) t(`${caller}.stop cancels the child navigation but a sibling cannot`, async ({ cdp, eq, ok }) => {
  let requested;
  const held = new Promise(resolve => { requested = resolve; });
  const site = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/held') return requested(res);
    res.end(req.url === '/' ? '<iframe id=f src="/first"></iframe><iframe id=g src="/other"></iframe>' : '<title>Loaded</title>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  try {
    const p = await cdp.page();
    await p.send('Page.enable');
    await p.send('Page.navigate', { url: 'http://127.0.0.1:' + site.address().port + '/' });
    await p.wait('Page.loadEventFired');
    const evaluate = async expression => (await p.send('Runtime.evaluate', { expression })).result.value;
    await evaluate("f.contentWindow.location.href='/held';1");
    const response = await held;
    await evaluate('g.contentWindow.stop();1');
    await sleep(50);
    eq(response.destroyed, false);
    await evaluate(`${caller}.stop();1`);
    for (let i = 0; i < 50 && !response.destroyed; i++) await sleep(20);
    ok(response.destroyed);
    eq(await evaluate('f.contentWindow.location.pathname'), '/first');
  } finally { site.closeAllConnections(); site.close(); }
});

for (const action of ['stop', 'submit', 'client']) t(`pending frame form: ${action}`, async ({ cdp, eq }) => {
  let requested;
  const held = new Promise(resolve => { requested = resolve; });
  const site = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/held') return requested(res);
    res.end(req.url === '/' ? '<iframe id=f src="/first"></iframe>' : '<form method=post action=/held><input name=q value=1></form>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  try {
    const p = await cdp.page();
    const url = 'http://127.0.0.1:' + site.address().port;
    const evaluate = async expression => (await p.send('Runtime.evaluate', { expression })).result.value;
    await p.send('Page.enable');
    await p.send('Page.navigate', { url: url + '/' });
    await p.wait('Page.loadEventFired');
    if (action === 'client') {
      const frameId = (await p.send('Page.getFrameTree')).frameTree.childFrames[0].frame.id;
      await evaluate('f.contentWindow.stop();1');
      await p.send('Page.navigate', { frameId, url: url + '/held' });
    } else {
      await evaluate('f.contentDocument.forms[0].submit();1');
    }
    const response = await held;
    eq(response.req.method, action === 'client' ? 'GET' : 'POST');
    if (action === 'stop') {
      await evaluate('f.contentWindow.stop();1');
      for (let i = 0; i < 50 && !response.destroyed; i++) await sleep(20);
    }
    const canceled = response.destroyed;
    response.end('<title>Replacement</title>');
    const path = () => evaluate('f.contentWindow.location.pathname');
    for (let i = 0; i < 50 && !canceled && await path() !== '/held'; i++) await sleep(20);
    eq(await path(), action === 'stop' ? '/first' : '/held');
    eq(canceled, action === 'stop');
  } finally { site.closeAllConnections(); site.close(); }
});

t('opener and popup have separate focus emulation', async ({ cdp, eq }) => {
  const p = await cdp.page();
  await p.send('Runtime.evaluate', {expression:"window.pop=open('about:blank','sample');true",userGesture:true});
  const popup = (await cdp.send('Target.getTargets')).targetInfos.find(t=>t.openerId===p.targetId);
  const {sessionId} = await cdp.send('Target.attachToTarget', {targetId:popup.targetId,flatten:true});
  const other = await cdp.page();
  await cdp.send('Target.activateTarget', {targetId:other.targetId});
  const state = async () => (await p.send('Runtime.evaluate', {expression:'[document.hidden,pop.document.hidden]',returnByValue:true})).result.value;
  await cdp.send('Emulation.setFocusEmulationEnabled', {enabled:true}, sessionId);
  eq(await state(), [true,false]);
  await p.send('Emulation.setFocusEmulationEnabled', {enabled:true});
  await cdp.send('Emulation.setFocusEmulationEnabled', {enabled:false}, sessionId);
  eq(await state(), [false,true]);
});

t('two sessions hold visibility independently but the last command sets focus', async ({ cdp, eq }) => {
  const p = await cdp.page();
  const other = await cdp.page();
  const attach = async () => (await cdp.send('Target.attachToTarget', {targetId:p.targetId, flatten:true})).sessionId;
  const a = p.sessionId, b = await attach();
  const set = (id, enabled) => cdp.send('Emulation.setFocusEmulationEnabled', {enabled}, id);
  const detach = sessionId => cdp.send('Target.detachFromTarget', {sessionId});
  const read = async expression => (await p.send('Runtime.evaluate', {expression, returnByValue:true})).result.value;
  await read("window.changes=[];document.addEventListener('visibilitychange',()=>changes.push(document.visibilityState));true");
  const check = async (hidden, focus, events = []) =>
    eq(await read('[document.hidden,document.hasFocus(),changes.splice(0)]'), [hidden, focus, events]);
  await set(a, true); await set(b, true); await check(false, true, ['visible']);
  await set(a, false); await check(false, false);
  await set(b, true); await check(false, true);
  await set(a, true); await set(b, false); await check(false, false);
  await set(a, true); await check(false, true);
  await set(b, true); await detach(b); await check(false, false);
  await set(a, true); await detach(await attach()); await check(false, true);
  await set(a, false); await check(true, false, ['hidden']);
  await cdp.send('Target.closeTarget', {targetId:other.targetId});
});

t('a worker session cannot clear the focus of its page', async ({ cdp, eq }) => {
  const p = await cdp.page();
  const read = async expression => (await p.send('Runtime.evaluate', {expression, returnByValue:true})).result.value;
  await p.send('Target.setAutoAttach', {autoAttach:true, waitForDebuggerOnStart:false, flatten:true});
  await read("window.worker=new Worker(URL.createObjectURL(new Blob(['onmessage=e=>postMessage(1)'],{type:'text/javascript'})));true");
  const {sessionId, targetInfo} = (await p.wait('Target.attachedToTarget')).params;
  eq(targetInfo.type, 'worker');
  const other = await cdp.page();
  const state = () => read('[document.hidden,document.hasFocus()]');
  eq(await state(), [true,false]);
  await p.send('Emulation.setFocusEmulationEnabled', {enabled:true});
  eq(await state(), [false,true]);
  for (const enabled of [false,true]) {
    await cdp.send('Emulation.setFocusEmulationEnabled', {enabled}, sessionId);
    eq(await state(), [false,true]);
  }
  await p.send('Target.detachFromTarget', {sessionId});
  eq(await state(), [false,true]);
  await p.send('Emulation.setFocusEmulationEnabled', {enabled:false});
  eq(await state(), [true,false]);
  await cdp.send('Target.closeTarget', {targetId:other.targetId});
});

t('closing either window during a dialog leaves its peer responsive', async ({ cdp, eq }) => {
  for (const closeOpener of [true, false]) for (const count of [1, 4]) {
    const opener = await cdp.page();
    await opener.send('Runtime.evaluate', { expression: "window.open('about:blank');0", userGesture: true });
    const popup = (await cdp.send('Target.getTargets')).targetInfos.find(t => t.openerId === opener.targetId);
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: popup.targetId, flatten: true });
    const owner = closeOpener ? opener.sessionId : sessionId;
    const peer = closeOpener ? sessionId : opener.sessionId;
    await cdp.send('Page.enable', {}, owner);
    cdp.send('Runtime.evaluate', { expression: "alert('hi');".repeat(count) }, owner).catch(() => {});
    await cdp.wait('Page.javascriptDialogOpening', owner);
    await cdp.send('Target.closeTarget', { targetId: closeOpener ? opener.targetId : popup.targetId });
    eq((await cdp.send('Runtime.evaluate', { expression: '6 * 7' }, peer)).result.value, 42);
    await cdp.send('Target.closeTarget', { targetId: closeOpener ? popup.targetId : opener.targetId });
  }
});

t('closing a standalone page during an alert still runs pagehide', async ({ cdp, eq }) => {
  const site = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end('<title>Ready</title>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  try {
    const owner = await cdp.page(), peer = await cdp.page();
    for (const p of [owner, peer]) {
      await p.send('Page.enable');
      await p.send('Page.navigate', { url: 'http://127.0.0.1:' + site.address().port + '/' });
      await p.wait('Page.loadEventFired');
    }
    owner.send('Runtime.evaluate', { expression: "addEventListener('pagehide',()=>localStorage.left='yes');alert('hi')" }).catch(() => {});
    await owner.wait('Page.javascriptDialogOpening');
    await cdp.send('Target.closeTarget', { targetId: owner.targetId });
    let saved;
    for (let i = 0; i < 50 && !saved; i++) {
      await sleep(20);
      saved = (await peer.send('Runtime.evaluate', { expression: 'localStorage.left' })).result.value;
    }
    eq(saved, 'yes');
  } finally { site.closeAllConnections(); site.close(); }
});
