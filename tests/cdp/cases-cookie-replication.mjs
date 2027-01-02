// node tests/cdp/run.mjs --browser PATH --lib cookie-replication --jobs 1
import { createServer } from 'node:http';
export const cases = [];
const t = (name, fn) => cases.push({ name, fn });

t('cookies retain peer script and HTTP writes while another tab is blocked', async ({ page, context, eq }) => {
  let entered, release;
  const waiting = new Promise(resolve => { entered = resolve; });
  const responses = [];
  const site = createServer((req, res) => {
    const url = new URL(req.url, 'http://site.test');
    if (url.pathname === '/gate') { release = () => { if (!res.writableEnded) res.end('go'); }; entered(); return; }
    if (url.pathname === '/set') {
      responses.push([res, url.searchParams.get('name')]);
      if (responses.length === 2) for (const [reply, name] of responses) {
        reply.setHeader('set-cookie', `${name}=1; Path=/; HttpOnly`);
        reply.end('stored');
      }
      return;
    }
    res.setHeader('content-type', 'text/html');
    res.end('<title>cookies</title>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${site.address().port}`;
  const names = async () => (await context.cookies()).map(c => c.name).sort();
  try {
    const peer = await context.newPage();
    await page.goto(origin); await peer.goto(origin);
    const slow = page.evaluate(() => {
      const request = new XMLHttpRequest();
      request.open('GET', '/gate', false); request.send();
      document.cookie = 'slow=1; Path=/';
    });
    await waiting;
    await peer.evaluate(() => { document.cookie = 'quick=1; Path=/'; });
    release(); await slow;
    eq(await names(), ['quick', 'slow']);
    const fresh = await context.newPage();
    await fresh.goto(origin);
    for (const p of [page, peer, fresh]) await p.waitForFunction(() => document.cookie.includes('quick=1') && document.cookie.includes('slow=1'));
    await Promise.all([page.evaluate(() => fetch('/set?name=first')), peer.evaluate(() => fetch('/set?name=second'))]);
    eq(await names(), ['first', 'quick', 'second', 'slow']);
    await peer.evaluate(() => { document.cookie = 'quick=; Max-Age=0; Path=/'; });
    eq(await names(), ['first', 'second', 'slow']);
    for (const p of [page, fresh]) await p.waitForFunction(() => !document.cookie.includes('quick='));
    await context.clearCookies();
    eq(await names(), []);
    for (const p of [page, peer, fresh]) await p.waitForFunction(() => document.cookie === '');
  } finally {
    release?.();
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
  }
});

t('a cookie that no page could send is refused, with the whole list it is in', async ({ page, context, base, eq, ok }) => {
  await page.goto(base);
  const cdp = await context.newCDPSession(page);
  const url = 'http://a.test/';
  const names = async () => (await cdp.send('Network.getAllCookies')).cookies.map(c => c.name);
  const error = (method, params) => cdp.send(method, params).then(() => 'none', e => e.message);
  await cdp.send('Network.clearBrowserCookies');
  for (const bad of [{ name: 'a=b' }, { name: 'a;b' }, { value: 'a;b' }, { value: 'a\nb' }, { value: 'x'.repeat(4097) }, { path: 'foo' }, { name: '__Host-n' }, { name: '__Secure-n' }]) {
    const cookie = { name: 'n', value: '1', url, ...bad };
    ok((await error('Network.setCookie', cookie)).includes('Sanitizing cookie failed'));
    for (const method of ['Network.setCookies', 'Storage.setCookies']) ok((await error(method, { cookies: [{ name: 'good', value: '1', url }, cookie] })).includes('Invalid cookie fields'));
    eq(await names(), []);
  }
  eq(await cdp.send('Network.setCookie', { name: '__Host-n', value: '1', url: 'https://a.test/x/y', secure: false }), { success: true });
  eq(await names(), ['__Host-n']);
  await cdp.send('Network.clearBrowserCookies');
});

t('a dotted IP cookie reaches the exact host and replaces its host-only spelling', async ({ page, context, eq }) => {
  const site = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<body>' + (req.headers.cookie || '-')); });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${site.address().port}/`;
    const peer = await context.newPage();
    await peer.goto(url);
    const cdp = await context.newCDPSession(page);
    const cookie = { name: 'n', value: '1', domain: '.127.0.0.1', path: '/' };
    await cdp.send('Network.clearBrowserCookies');
    eq(await cdp.send('Network.setCookie', cookie), { success: true });
    const list = async () => (await cdp.send('Network.getAllCookies')).cookies.map(c => [c.domain, c.value]);
    eq(await list(), [['127.0.0.1', '1']]);
    eq((await cdp.send('Network.getCookies', { urls: ['http://127.0.0.2/'] })).cookies, []);
    await peer.reload();
    eq(await peer.evaluate(() => document.body.textContent), 'n=1');
    await cdp.send('Network.setCookies', { cookies: [{ ...cookie, domain: '127.0.0.1', value: '2' }] });
    eq(await list(), [['127.0.0.1', '2']]);
    await page.goto(url);
    eq(await page.evaluate(() => document.body.textContent), 'n=2');
    await cdp.send('Network.setCookie', { ...cookie, expires: 1 });
    eq(await list(), []);
  } finally {
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
  }
});

t('cookie recreation preserves capacity eviction in the sender, context and a new tab', async ({ page, context, base, eq }) => {
  await page.goto(base);
  await page.evaluate(() => {
    for (let i = 0; i < 180; i++) document.cookie = `k${i}=old; Path=/`;
  });
  eq((await context.cookies()).length, 180);
  await page.evaluate(() => {
    document.cookie = 'k0=; Path=/; Max-Age=0';
    document.cookie = 'k0=new; Path=/';
    document.cookie = 'extra=1; Path=/';
  });
  const expected = ['k0', 'extra', ...Array.from({ length: 178 }, (_, i) => `k${i + 2}`)].sort();
  eq((await context.cookies()).map(c => c.name).sort(), expected);
  const fresh = await context.newPage();
  await fresh.goto(base);
  const names = () => document.cookie.split(/; */).filter(Boolean).map(c => c.split('=')[0]).sort();
  for (const p of [page, fresh]) eq(await p.evaluate(names), expected);
});

t('script and HTTP cookie removal batches preserve an unrelated peer cookie', async ({ page, context, eq }) => {
  const site = createServer((req, res) => {
    if (req.url === '/remove') res.setHeader('set-cookie', Array.from({ length: 179 }, (_, i) => `k${i}=; Max-Age=0; Path=/`));
    res.setHeader('content-type', 'text/html');
    res.end('<title>cookie removals</title>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${site.address().port}`;
  try {
    await page.goto(origin);
    await page.evaluate(() => {
      for (let i = 0; i < 179; i++) document.cookie = `k${i}=old; Path=/`;
      document.cookie = 'keep=peer; Path=/';
    });
    eq((await context.cookies()).length, 180);
    await page.evaluate(() => {
      for (let i = 0; i < 1025; i++) document.cookie = `k${i}=; Max-Age=0; Path=/`;
    });
    eq((await context.cookies()).map(c => c.name), ['keep']);
    const fresh = await context.newPage();
    await fresh.goto(origin);
    for (const p of [page, fresh]) eq(await p.evaluate(() => document.cookie), 'keep=peer');
    await page.evaluate(() => {
      for (let i = 0; i < 179; i++) document.cookie = `k${i}=again; Path=/`;
    });
    eq((await context.cookies()).length, 180);
    await page.evaluate(() => fetch('/remove'));
    eq((await context.cookies()).map(c => c.name), ['keep']);
    for (const p of [page, fresh]) await p.waitForFunction(() => document.cookie === 'keep=peer');
  } finally {
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
  }
});

t('a popup publishes full cookie batches after the opener closes', async ({ page, context, base, eq }) => {
  await page.goto(base);
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate(() => void window.open('/second', 'popup')),
  ]);
  await popup.waitForLoadState();
  await page.close();
  await popup.evaluate(() => {
    for (let i = 0; i < 129; i++) document.cookie = `k${i}=1; Path=/`;
  });
  eq((await context.cookies()).length, 129);
  const fresh = await context.newPage();
  await fresh.goto(base);
  eq(await fresh.evaluate(() => document.cookie.split('; ').length), 129);
});

t('a new cookie without SameSite goes along with a form that another site posts', async ({ page, context, eq }) => {
  const got = [];
  const site = createServer((req, res) => {
    const { pathname, port } = new URL(req.url, `http://${req.headers.host}`);
    if (pathname === '/set') res.setHeader('set-cookie', ['plain=1', 'lax=1; SameSite=Lax', 'strict=1; SameSite=Strict']);
    if (req.method === 'POST') got.push(`${pathname} ${req.headers.cookie ?? '-'}`);
    if (pathname === '/again') { res.writeHead(307, { location: '/who' }); res.end(); return; }
    res.setHeader('content-type', 'text/html');
    res.end(`<title>${pathname}</title><iframe name=inner></iframe><form method=post action="http://localhost:${port}/who"></form>`);
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const port = site.address().port;
  const post = async (path, target = '') => {
    await page.goto(`http://127.0.0.1:${port}/form`);
    const count = got.length + (path === '/again' ? 2 : 1);
    await page.evaluate(([path, target]) => {
      const form = document.querySelector('form');
      form.action = form.action.replace('/who', path);
      form.target = target;
      form.submit();
    }, [path, target]);
    if (target) {
      const until = Date.now() + 5000;
      while (got.length < count && Date.now() < until) await page.waitForTimeout(10);
    }
    else await page.waitForFunction(() => document.title === '/who');
    eq(got.length, count);
  };
  try {
    await page.goto(`http://localhost:${port}/set`);
    await post('/who');
    await post('/again');
    await post('/who', 'inner');
    eq(got, ['/who plain=1', '/again plain=1', '/who plain=1', '/who -']);
    eq((await context.cookies()).some(c => 'created' in c), false);
  } finally {
    site.closeAllConnections();
    await new Promise(resolve => site.close(resolve));
  }
});

t('Network.deleteCookies with url deletes sub-path and Secure cookies on the host', async ({ page, context, base, eq, ok }) => {
  await page.goto(base);
  const cdp = await context.newCDPSession(page);
  const error = (method, params) => cdp.send(method, params).then(() => 'none', e => e.message);
  await cdp.send('Network.clearBrowserCookies');
  await cdp.send('Network.setCookie', { name: 'u_path', value: '1', url: 'https://example.com/sub/page', path: '/sub' });
  await cdp.send('Network.setCookie', { name: 'u_path_ctrl', value: '1', url: 'https://example.com/sub/page', path: '/sub' });
  await cdp.send('Network.setCookie', { name: 'u_path_mismatch', value: '1', url: 'https://example.com/sub/page', path: '/sub' });
  await cdp.send('Network.setCookie', { name: 'u_sec', value: '1', url: 'https://example.com/', secure: true });
  await cdp.send('Network.setCookie', { name: 'u_parent', value: '1', domain: '.example.com', path: '/' });

  await cdp.send('Network.deleteCookies', { name: 'u_path', url: 'https://example.com/' });
  await cdp.send('Network.deleteCookies', { name: 'u_path_ctrl', url: 'https://example.com/sub/page' });
  await cdp.send('Network.deleteCookies', { name: 'u_path_mismatch', url: 'https://example.com/', path: '/other' });
  await cdp.send('Network.deleteCookies', { name: 'u_sec', url: 'http://example.com/' });
  await cdp.send('Network.deleteCookies', { name: 'u_parent', url: 'https://sub.example.com/' });
  ok((await error('Network.deleteCookies', { name: 'u_parent', url: 'about:blank' })).includes('http or https'));

  const kept = (await cdp.send('Network.getAllCookies')).cookies.map(c => `${c.name}@${c.domain}${c.path}`).sort();
  eq(kept, ['u_parent@.example.com/', 'u_path_mismatch@example.com/sub']);
  await cdp.send('Network.clearBrowserCookies');
});
