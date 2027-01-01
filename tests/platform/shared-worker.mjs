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
      let count = 0;
      onconnect = e => {
        const port = e.ports[0], id = ++count;
        port.onmessage = m => port.postMessage([id, m.data]);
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
  await withPage(origin, async ({ send, sessionId, event }) => {
    async function tab(url, browserContextId) {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank', browserContextId });
      const { sessionId: sid } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sid);
      await send('Page.navigate', { url }, sid);
      await event('Page.loadEventFired', sid);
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
    console.log('SharedWorker cross-tab connections and isolation OK');
  });
} finally {
  for (const server of sites) {
    server.closeAllConnections();
    server.close();
  }
}
