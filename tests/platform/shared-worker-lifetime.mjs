// node tests/platform/shared-worker-lifetime.mjs /path/to/blood-browser
import assert from 'node:assert/strict';
import { once } from 'node:events';
import http from 'node:http';
import { after, test } from 'node:test';
import { withPage } from './browser.mjs';

const server = http.createServer((req, res) => {
  const script = req.url.endsWith('.js');
  res.setHeader('content-type', script ? 'text/javascript' : 'text/html');
  res.end(script ? `
    let count = 0, owner, peer;
    onconnect = e => {
      const p = e.ports[0], id = ++count;
      if (id === 1) owner = p;
      if (id === 2) peer = new WeakRef(p);
      p.onmessage = ({ data }) => {
        if (data === 'finish') { p.postMessage('last'); p.close(); }
        else if (data === 'leaving') owner.postMessage('left');
        else if (data === 'collected') p.postMessage(!peer.deref());
        else p.postMessage(data.value ?? 'ack');
      };
      p.postMessage(id);
    };
  ` : '<!doctype html><title>test</title>');
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;
after(() => server.close());

function scenario(name, check) {
  test(name, () => withPage(origin, async ({ send, sessionId, event, until }) => {
    const run = async (sid, expression) => {
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sid);
      assert.equal(r.exceptionDetails, undefined, JSON.stringify(r.exceptionDetails));
      return r.result.value;
    };
    const open = async () => {
      const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
      const { sessionId: sid } = await send('Target.attachToTarget', { targetId, flatten: true });
      await send('Page.enable', {}, sid);
      await send('Page.navigate', { url: origin }, sid);
      await event('Page.loadEventFired', sid);
      return { sid, targetId };
    };
    const connect = (sid, path = '/w.js') => run(sid, `new Promise(resolve => {
      window.p = new SharedWorker('${path}').port;
      p.onmessage = e => resolve(e.data);
    })`);
    const host = await open();
    const client = sessionId;
    assert.equal(await connect(host.sid), 1);
    assert.equal(await connect(client), 2);
    await check({ host, client, run, send, connect, open, until });
  }));
}

scenario('a getter cannot redirect a post into a replacement connection', async ({ run, client }) => {
  const result = await run(client, `new Promise(resolve => {
    p.postMessage({ get value() {
      p.close();
      const next = new SharedWorker('/w.js').port;
      next.onmessage = e => {
        if (typeof e.data === 'number') next.postMessage({ value: 'new' });
        else resolve(e.data);
      };
      return 'old';
    } });
  })`);
  assert.equal(result, 'new');
});

scenario('peer close preserves replies queued before start', async ({ run, client, connect }) => {
  await run(client, `(() => {
    window.late = new SharedWorker('/w.js').port;
    window.received = [];
    late.addEventListener('message', e => received.push(e.data));
    late.postMessage('finish');
  })()`);
  // The sibling's handshake is ordered after the final reply and close.
  assert.equal(await connect(client), 4);
  assert.deepEqual(await run(client, 'received'), []);
  await run(client, 'late.start()');
  assert.equal(await connect(client), 5);
  assert.deepEqual(await run(client, 'received'), [3, 'last']);
});

scenario('parking a host removes its registry entry', async ({ host, client, send, until, connect }) => {
  await send('Target.closeTarget', { targetId: host.targetId });
  await until(m => m.method === 'Target.detachedFromTarget' && m.params.sessionId === host.sid, 'retirement');
  assert.equal(await connect(client), 1);
});

scenario('navigation delivers earlier sends and releases the host endpoint', async ({ host, client, send, run, connect }) => {
  await run(host.sid, 'window.left = new Promise(resolve => p.onmessage = e => resolve(e.data)); void 0');
  await run(client, "addEventListener('pagehide', () => p.postMessage('leaving'))");
  await send('Page.navigate', { url: origin + '/next' }, client);
  assert.equal(await run(host.sid, 'left'), 'left');
  assert.equal(await connect(host.sid), 3);
  await send('HeapProfiler.collectGarbage', {}, host.sid);
  assert.equal(await run(host.sid, `new Promise(resolve => {
    p.onmessage = e => resolve(e.data);
    p.postMessage('collected');
  })`), true);
});

scenario('pending transfers keep ownership and election releases every temporary root', async ({ host, client, connect, send, run }) => {
  await connect(host.sid, '/pending.js');
  const result = await run(client, `new Promise(resolve => {
    const workers = Array.from({length: 8}, () => new SharedWorker('/pending.js'));
    window.refs = workers.map(w => new WeakRef(w));
    const b = new ArrayBuffer(32);
    let error = '';
    try { workers[0].port.postMessage(b, [b]); } catch (e) { error = e.name; }
    workers.at(-1).port.onmessage = () => resolve([error, b.byteLength]);
  })`);
  assert.deepEqual(result, ['DataCloneError', 32]);
  await send('HeapProfiler.collectGarbage', {}, client);
  assert.equal(await run(client, 'refs.filter(r => r.deref()).length'), 0);
});

scenario('a local queue rejection is synchronous and every accepted post arrives', async ({ run, client }) => {
  const result = await run(client, `new Promise(resolve => {
    let count = 0, status = 'accepted';
    p.onmessage = () => { if (++count === 2) resolve(status); };
    const data = 'x'.repeat(3 * 1024 * 1024);
    try { for (let i = 0; i < 3; i++) p.postMessage(data); }
    catch (e) { status = e.name; }
  })`);
  assert.equal(result, 'QuotaExceededError');
});

scenario('queue limits account for both accepted data and new connections', async ({ host, client, send, run }) => {
  const busy = send('Runtime.evaluate', {
    expression: '(() => { const end = Date.now() + 1500; while (Date.now() < end) {} })()'
  }, host.sid);
  const result = await run(client, `new Promise(resolve => {
    let dataDone = 0, setupDone = 0, quota = '';
    const done = () => {
      if (dataDone === 128 && setupDone === 1024) resolve(quota);
    };
    p.onmessage = p.onmessageerror = () => { dataDone++; done(); };
    const data = '"'.repeat(32744);
    for (let i = 0; i < 128; i++) p.postMessage(data);
    try { p.postMessage(data); } catch (e) { quota = e.name; }
    // Fill the small remaining space after a data frame no longer fits.
    // Either a handshake or a setup error must arrive for every port.
    for (let i = 0; i < 1024; i++) {
      const q = new SharedWorker('/w.js').port;
      q.onmessage = q.onmessageerror = () => { setupDone++; done(); };
    }
  })`);
  await busy;
  assert.equal(result, 'QuotaExceededError');
});
