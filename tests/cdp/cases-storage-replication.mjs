// node tests/cdp/run.mjs --browser PATH --lib storage-replication --jobs 1
import { createServer } from 'node:http';
export const cases = [];
const t = (name, fn) => cases.push({ name, fn });

t('BroadcastChannel reaches the other tabs of its context and origin only', async ({ page, context, eq }) => {
  const sites = [0, 1].map(() => createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<title>channel</title>'); }));
  for (const site of sites) await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const [origin, foreign] = sites.map(site => `http://127.0.0.1:${site.address().port}`);
  const stranger = await context.browser().newContext();
  try {
    const peer = await context.newPage(), abroad = await context.newPage(), outside = await stranger.newPage();
    await page.goto(origin); await peer.goto(origin); await abroad.goto(foreign); await outside.goto(origin);
    for (const p of [page, peer, abroad, outside]) await p.evaluate(() => {
      window.got = [];
      window.channel = new BroadcastChannel('news');
      channel.onmessage = e => got.push([e.origin, e.data, localStorage.state ?? null]);
    });
    await page.evaluate(() => { localStorage.state = 'new'; channel.postMessage({ hello: [1, new Date(5)] }); });
    await peer.waitForFunction(() => got.length === 1);
    eq(await peer.evaluate(() => [got[0][0], got[0][1].hello[0], got[0][1].hello[1].getTime(), got[0][2]]), [origin, 1, 5, 'new']);
    await peer.evaluate(() => channel.postMessage('back'));
    await page.waitForFunction(() => got.length === 1);
    eq(await page.evaluate(() => got[0][1]), 'back');
    eq(await peer.evaluate(() => got.length), 1);
    eq(await abroad.evaluate(() => got), []);
    eq(await outside.evaluate(() => got), []);
  } finally {
    await stranger.close();
    for (const site of sites) { site.closeAllConnections(); await new Promise(resolve => site.close(resolve)); }
  }
});

t('localStorage retains a peer write while another tab is blocked in script', async ({ page, context, eq }) => {
  let entered, release;
  let waiting = new Promise(resolve => { entered = resolve; });
  const site = createServer((req, res) => {
    if (req.url === '/gate') { release = () => { if (!res.writableEnded) res.end('go'); }; entered(); return; }
    res.setHeader('content-type', 'text/html');
    res.end('<title>storage</title>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${site.address().port}`;
  try {
    const peer = await context.newPage();
    await page.goto(origin); await peer.goto(origin);
    for (const p of [page, peer]) await p.evaluate(() => {
      // Open the storage area in both tabs before the first peer mutation.
      void localStorage.length;
      window.storageEvents = [];
      addEventListener('storage', e => storageEvents.push([e.key, e.newValue]));
    });
    const slow = page.evaluate(() => {
      const request = new XMLHttpRequest();
      request.open('GET', '/gate', false); request.send();
      localStorage.slow = 'one';
    });
    await waiting;
    await peer.evaluate(() => { localStorage.quick = 'two'; });
    release(); await slow;
    for (const p of [page, peer]) {
      await p.waitForFunction(() => localStorage.slow === 'one' && localStorage.quick === 'two');
      await p.waitForFunction(() => localStorage.key(0) === 'quick' && localStorage.key(1) === 'slow');
      eq(await p.evaluate(() => Object.keys(localStorage)), ['quick', 'slow']);
    }
    await page.waitForFunction(() => storageEvents.length === 1);
    await peer.waitForFunction(() => storageEvents.length === 1);
    eq(await page.evaluate(() => storageEvents), [['quick', 'two']]);
    eq(await peer.evaluate(() => storageEvents), [['slow', 'one']]);
    const beforeClear = await context.newPage(); await beforeClear.goto(origin);
    eq(await beforeClear.evaluate(() => Object.keys(localStorage)), ['quick', 'slow']);
    await page.evaluate(() => { storageEvents = []; localStorage.same = 'first'; });
    await peer.waitForFunction(() => localStorage.same === 'first' && storageEvents.length === 2);
    await peer.evaluate(() => { storageEvents = []; localStorage.same = 'last'; });
    await page.waitForFunction(() => localStorage.same === 'last' && storageEvents.length === 1);
    eq(await page.evaluate(() => storageEvents), [['same', 'last']]);
    eq(await peer.evaluate(() => storageEvents), []);
    await peer.evaluate(() => localStorage.removeItem('quick'));
    for (const p of [page, peer]) {
      await p.waitForFunction(() => localStorage.quick === undefined);
      eq(await p.evaluate(() => localStorage.slow), 'one');
    }
    await page.evaluate(() => localStorage.clear());
    await peer.waitForFunction(() => localStorage.length === 0);
    await beforeClear.waitForFunction(() => localStorage.length === 0);
    const fresh = await context.newPage(); await fresh.goto(origin);
    eq(await fresh.evaluate(() => localStorage.length), 0);

    // The peer insert is ordered before the clear at the front, but the
    // blocked page won't receive it until after its own clear and write.
    await page.evaluate(() => { localStorage.seed = 'present'; });
    await peer.waitForFunction(() => localStorage.seed === 'present');
    waiting = new Promise(resolve => { entered = resolve; });
    const clearing = page.evaluate(() => {
      const request = new XMLHttpRequest();
      request.open('GET', '/gate', false); request.send();
      localStorage.clear();
      localStorage.mine = '1';
    });
    await waiting;
    await peer.evaluate(() => { localStorage.peer = 'old'; });
    release(); await clearing;
    await peer.waitForFunction(() => localStorage.mine === '1');
    for (const p of [page, peer]) {
      eq(await p.evaluate(() => Object.entries(localStorage)), [['mine', '1']]);
    }
  } finally {
    release?.();
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
  }
});

t('a queued peer cookie snapshot cannot erase a newer local cookie', async ({ page, context, eq }) => {
  let entered, release;
  const waiting = new Promise(resolve => { entered = resolve; });
  const site = createServer((req, res) => {
    if (req.url === '/gate') { release = () => res.end('go'); entered(); return; }
    res.setHeader('content-type', 'text/html');
    res.end('<title>cookies</title>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${site.address().port}`;
  try {
    const peer = await context.newPage();
    await page.goto(origin); await peer.goto(origin);
    const writing = page.evaluate(async () => {
      window.transitions = [];
      cookieStore.addEventListener('change', e => {
        for (const c of e.changed) if (c.name === 'temp') transitions.push('+' + c.name);
        for (const c of e.deleted) transitions.push('-' + c.name);
      });
      const request = new XMLHttpRequest();
      request.open('GET', '/gate', false); request.send();
      document.cookie = 'mine=1';
      await new Promise(done => setTimeout(done, 0));
      return document.cookie.includes('mine=1');
    });
    await waiting;
    // Separate tasks force separate snapshots while the writer is blocked.
    await peer.evaluate(() => { document.cookie = 'temp=1'; });
    await peer.evaluate(() => { document.cookie = 'temp=; Max-Age=0'; });
    await peer.evaluate(() => { document.cookie = 'peer=2'; });
    release(); release = null;
    eq(await writing, true);
    for (const p of [page, peer]) {
      await p.waitForFunction(() => document.cookie.includes('mine=1') && document.cookie.includes('peer=2'));
    }
    await page.waitForFunction(() => transitions.length >= 2, null, { timeout: 2000 });
    eq(await page.evaluate(() => transitions), ['+temp', '-temp']);
  } finally {
    release?.();
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
  }
});

t('localStorage delivers ordered bursts to a same-origin popup', async ({ page, base, eq }) => {
  await page.goto(base + '/');
  await page.evaluate(() => {
    window.peer = window.open('/');
    window.echoes = 0;
    addEventListener('storage', () => echoes++);
  });
  await page.waitForFunction(() => peer.location.href === location.href && peer.document.readyState === 'complete');
  await page.evaluate(() => {
    void peer.localStorage.length;
    peer.addEventListener('storage', e => window.heard.push(e.newValue));
  });
  for (const count of [3, 1024, 1025, 3000]) {
    await page.evaluate(n => {
      window.heard = [];
      for (let i = 1; i <= n; i++) localStorage.setItem('n', `${n}:${i}`);
      localStorage.setItem('n', `${n}:${n}`); // unchanged: no extra event
    }, count);
    await page.waitForFunction(n => heard.length >= n, count);
    eq(await page.evaluate(() => [heard, peer.localStorage.n, echoes]),
      [Array.from({ length: count }, (_, i) => `${count}:${i + 1}`), `${count}:${count}`, 0]);
  }
});
