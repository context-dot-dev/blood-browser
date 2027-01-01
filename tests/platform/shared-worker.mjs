import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { withPage } from './browser.mjs';

const sites = [];
async function site() {
  const server = http.createServer((req, res) => {
    const script = req.url.endsWith('.js');
    res.setHeader('content-type', script ? 'text/javascript' : 'text/html');
    res.end(script ? `
      let count = 0, first;
      onconnect = e => {
        const port = e.ports[0], id = ++count;
        first ??= port;
        port.onmessage = m => {
          if (m.data === 'departed') first.postMessage('departed');
          else port.postMessage([id, m.data]);
        };
        port.postMessage(id);
      };
    ` : '<!doctype html><title>shared</title>');
  });
  sites.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

try {
  const origin = await site();
  await withPage(origin, async ({ send, sessionId, event, until }) => {
    const targets = new Map();
    async function tab(url, browserContextId) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId: sid } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sid);
      await send('Page.navigate', { url }, sid);
      await event('Page.loadEventFired', sid);
      targets.set(sid, targetId);
      return sid;
    }
    const connect = async (sid, script = '/shared.js', options = {}) => {
      const { result } = await send('Runtime.evaluate', {
        awaitPromise: true, returnByValue: true, expression: `new Promise(resolve => {
          const worker = new SharedWorker(${JSON.stringify(script)}, ${JSON.stringify(options)});
          (window.workers ??= []).push(worker);
          worker.onerror = () => resolve('error');
          const replies = [];
          worker.port.onmessage = e => {
            replies.push(e.data);
            if (replies.length === 2) resolve(replies);
          };
          worker.port.postMessage({ hello: 42 });
        })`
      }, sid);
      return result.value;
    };
    const expected = n => [n, [n, { hello: 42 }]];
    const second = await tab(origin);
    assert.deepEqual(await connect(sessionId), expected(1));
    assert.deepEqual(await connect(sessionId), expected(2));
    assert.deepEqual(await connect(second), expected(3));
    assert.deepEqual(await connect(second), expected(4));
    assert.deepEqual(await connect(second, '/other.js'), expected(1));
    assert.deepEqual(await connect(second, '/shared.js', { name: 'other' }), expected(1));
    assert.deepEqual(await connect(await tab(await site())), expected(1));
    const { browserContextId } = await send('Target.createBrowserContext');
    assert.deepEqual(await connect(await tab(origin, browserContextId)), expected(1));
    await send('Target.disposeBrowserContext', { browserContextId });
    assert.equal(await connect(await tab(origin), '/shared.js', { credentials: 'omit' }), 'error');
    // A transfer cannot be committed while the destination is unknown.
    const third = await tab(origin);
    const transfer = await send('Runtime.evaluate', { expression: `(() => {
      const buffer = new ArrayBuffer(16);
      const worker = new SharedWorker('/shared.js');
      try { worker.port.postMessage(buffer, [buffer]); } catch (e) {
        return e.name + ':' + buffer.byteLength;
      }
    })()` }, third);
    assert.equal(transfer.result.value, 'DataCloneError:16');
    // Local startup retains the normal worker clone codec.
    const local = await send('Runtime.evaluate', { awaitPromise: true, expression: `new Promise(resolve => {
      const worker = new SharedWorker('/errors.js');
      worker.port.onmessage = e => { if (Array.isArray(e.data)) resolve(e.data[1].message); };
      worker.port.postMessage(new Error('failed'));
    })` }, third);
    assert.equal(local.result.value, 'failed');
    const wasm = await send('Runtime.evaluate', { awaitPromise: true, expression: `new Promise(resolve => {
      const worker = new SharedWorker('/module.js');
      worker.port.onmessage = e => {
        if (Array.isArray(e.data)) resolve(e.data[1] instanceof WebAssembly.Module);
      };
      worker.port.postMessage(new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0])));
    })` }, third);
    assert.equal(wasm.result.value, true);
    assert.deepEqual(await connect(third, '/pool.js'), expected(1));
    assert.deepEqual(await connect(second, '/pool.js'), expected(2));
    await send('Target.closeTarget', { targetId: targets.get(third) });
    await until(m => m.method === 'Target.detachedFromTarget' && m.params.sessionId === third, 'host closed');
    assert.deepEqual(await connect(await tab(origin), '/pool.js'), expected(1));
    // Departure runs before the client scheduler is reset. A disconnect
    // must not cancel the message already on its way to the host.
    await send('Runtime.evaluate', { expression: `
      window.departure = new Promise(resolve => workers[0].port.onmessage = e => resolve(e.data));
      void 0
    ` }, sessionId);
    await send('Runtime.evaluate', { expression: `
      addEventListener('pagehide', () => workers[0].port.postMessage('departed'));
    ` }, second);
    await send('Page.navigate', { url: origin + '/next' }, second);
    const departed = await send('Runtime.evaluate', { expression: 'departure', awaitPromise: true }, sessionId);
    assert.equal(departed.result.value, 'departed');
    console.log('SharedWorker cross-tab connections and isolation OK');
  });
} finally {
  for (const server of sites) {
    server.closeAllConnections();
    server.close();
  }
}
