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
      let count = 0, first, secondRef;
      onconnect = e => {
        const port = e.ports[0], id = ++count;
        first ??= port;
        if (id === 2) secondRef = new WeakRef(port);
        port.onmessage = m => {
          if (m.data === 'peer-collected') port.postMessage(secondRef.deref() === undefined);
          else if (m.data === 'close-peer') { port.postMessage('last'); port.close(); }
          else if (m.data === 'departed') first.postMessage('departed');
          else if (m.data === 'reply-burst') {
            const data = 'x'.repeat(3 * 1024 * 1024);
            try { for (let i = 0; i < 3; i++) port.postMessage(data); }
            catch (err) { port.postMessage(err.name); }
          } else if (typeof m.data === 'string') port.postMessage('received');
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
    const run = async (sid, expression) => {
      const { result, exceptionDetails } = await send('Runtime.evaluate', {
        expression, awaitPromise: true, returnByValue: true
      }, sid);
      assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
      return result.value;
    };
    // Only the elected worker's primary error endpoint needs a constructor
    // root. Keep the ports alive independently of their wrappers.
    for (const sid of [sessionId, second]) {
      await run(sid, `new Promise(resolve => {
        const a = new SharedWorker('/roots.js'), b = new SharedWorker('/roots.js');
        window.refs = [new WeakRef(a), new WeakRef(b)];
        window.livePorts = [a.port, b.port];
        b.port.onmessage = () => resolve(true);
      })`);
      await send('HeapProfiler.collectGarbage', {}, sid);
      assert.deepEqual(await run(sid, 'refs.map(r => !!r.deref())'), [sid === sessionId, false]);
    }
    // The pending snapshot must keep lone surrogates distinct from U+FFFD
    // and escape literal strings that start with the storage codec tag.
    const keys = String.raw`new Promise(resolve => {
      const port = new SharedWorker('/keys.js').port;
      const names = ['\uD800', '\uFFFD', '\0u16:QQA='];
      port.onmessage = e => {
        if (Array.isArray(e.data)) resolve(names.map(k => e.data[1][k]));
      };
      port.postMessage(Object.fromEntries(names.map((k, i) => [k, i])));
    })`;
    assert.deepEqual(await run(sessionId, keys), [0, 1, 2]);
    assert.deepEqual(await run(second, keys), [0, 1, 2]);
    // A pending Error is valid locally but unsupported by the IPC codec.
    // Notify only the posting port, never a sibling or a closed port.
    await connect(sessionId, '/errors-remote.js');
    assert.deepEqual(await run(second, `new Promise(resolve => {
      const port = new SharedWorker('/errors-remote.js').port;
      const closed = new SharedWorker('/errors-remote.js').port;
      const late = new SharedWorker('/errors-remote.js').port;
      const events = [];
      late.onmessageerror = () => events.push('late error');
      late.postMessage(new Error('before start'));
      closed.onmessageerror = () => events.push('closed');
      closed.postMessage(new Error('closed'));
      closed.close();
      port.onmessageerror = e => events.push(e.type);
      port.onmessage = e => {
        if (!Array.isArray(e.data)) return;
        events.push('starting');
        late.onmessage = m => { if (Array.isArray(m.data)) resolve(events); };
        late.start();
        late.postMessage(2);
      };
      port.postMessage(new Error('unsupported'));
      port.postMessage(1);
    })`), ['messageerror', 'starting', 'late error']);
    // Keep a sibling alive as a delivery barrier. Closing a remote port
    // must release both roots without disconnecting the whole link.
    await connect(sessionId, '/close.js');
    await run(second, `new Promise(resolve => {
      const port = new SharedWorker('/close.js').port;
      window.closedRef = new WeakRef(port);
      port.onmessage = () => {
        port.close();
        port.close();
        resolve(true);
      };
    })`);
    assert.deepEqual(await connect(second, '/close.js'), expected(3));
    await send('HeapProfiler.collectGarbage', {}, second);
    assert.equal(await run(second, 'closedRef.deref() === undefined'), true);
    await send('HeapProfiler.collectGarbage', {}, sessionId);
    assert.equal(await run(second, `new Promise(resolve => {
      const port = workers.at(-1).port;
      port.onmessage = e => resolve(e.data);
      port.postMessage('peer-collected');
    })`), true);
    // A worker-initiated close must be ordered after its last reply.
    await run(second, `new Promise(resolve => {
      const port = new SharedWorker('/close.js').port;
      window.peerClosedRef = new WeakRef(port);
      port.onmessage = e => {
        if (e.data === 'last') resolve(true);
        else port.postMessage('close-peer');
      };
    })`);
    assert.deepEqual(await connect(second, '/close.js'), expected(5));
    await send('HeapProfiler.collectGarbage', {}, second);
    assert.equal(await run(second, 'peerClosedRef.deref() === undefined'), true);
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
    // Each packed value fits the 4 MiB codec. Two fit in the 8 MiB
    // outbound queue, but the third cannot be silently accepted.
    const pressure = await tab(origin);
    const burst = `const data = 'x'.repeat(3 * 1024 * 1024);
      for (let i = 0; i < 3; i++) port.postMessage(data);`;
    const evaluate = async expression => (await send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true
    }, pressure)).result.value;
    // Before election the sender has already returned. Expect two echoes
    // plus one asynchronous failure on the originating port.
    const pending = await evaluate(`new Promise(resolve => {
      const port = window.pressurePort = new SharedWorker('/shared.js').port;
      let delivered = 0, failed = 0;
      const check = () => { if (delivered + failed === 3) resolve([delivered, failed]); };
      port.onmessageerror = () => { failed++; check(); };
      port.onmessage = e => { if (e.data === 'received') { delivered++; check(); } };
      ${burst}
    })`);
    assert.deepEqual(pending, [2, 1]);
    // After election both ends can reject synchronously.
    assert.equal(await evaluate(`(() => {
      const port = pressurePort;
      try { ${burst} } catch (e) { return e.name; }
    })()`), 'QuotaExceededError');
    assert.equal(await evaluate(`new Promise(resolve => {
      pressurePort.onmessage = e => { if (e.data.length < 100 && e.data !== 'received') resolve(e.data); };
      pressurePort.postMessage('reply-burst');
    })`), 'QuotaExceededError');
    // Quotes double in each JSON envelope. The packed batch fits the
    // sender queue but the framed batch can exceed the front's 16 MiB
    // allowance. Every accepted post must yield a reply or messageerror.
    // Delay acknowledgements. Don't require a particular number of
    // failures: the receiver may drain sooner on a slow test runner.
    const busy = send('Runtime.evaluate', {
      expression: '(() => { const end = Date.now() + 1500; while (Date.now() < end) {} })()'
    }, sessionId);
    const accounted = await evaluate(`new Promise(resolve => {
      const port = pressurePort;
      let delivered = 0, failed = 0;
      const check = () => { if (delivered + failed === 128) resolve([delivered, failed]); };
      port.onmessageerror = () => { failed++; check(); };
      port.onmessage = e => { if (e.data === 'received') { delivered++; check(); } };
      const data = '"'.repeat(32744);
      for (let i = 0; i < 128; i++) port.postMessage(data);
    })`);
    await busy;
    assert.equal(accounted[0] + accounted[1], 128);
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
