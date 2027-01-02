// Run with run.mjs --lib intercept. Each test has a new browser context.
import { rejects } from 'node:assert/strict';
import { serve } from './server.mjs';

export const cases = [];
const t = (name, fn) => cases.push({ name, fn });
const cdp = async (context, page, patterns) => {
  const s = await context.newCDPSession(page);
  await s.send('Fetch.enable', { patterns });
  return s;
};
const pause = s => new Promise(resolve => s.once('Fetch.requestPaused', resolve));
const documents = ['Request', 'Response'].map(requestStage => ({resourceType:'Document', requestStage}));
const response = urlPattern => [{urlPattern, requestStage:'Response'}];
const text = v => v.base64Encoded ? Buffer.from(v.body ?? v.data, 'base64').toString() : v.body ?? v.data;

t('network cache hit, bypass, restore and clear', async ({ context, page, base, server, eq }) => {
  await page.goto(base + '/');
  const s = await context.newCDPSession(page);
  await s.send('Network.enable');
  const url = '/cached?cache';
  const fetchIt = () => page.evaluate(u => fetch(u).then(r => r.text()), url);
  const count = () => server.seen.filter(x => x.path === '/cached' && x.query === '?cache').length;
  const before = count();
  await fetchIt(); await fetchIt();
  eq(count() - before, 1);
  await s.send('Network.setCacheDisabled', { cacheDisabled:true });
  await fetchIt();
  eq(count() - before, 2);
  await s.send('Network.setCacheDisabled', { cacheDisabled:false });
  await s.send('Network.clearBrowserCache');
  await fetchIt();
  eq(count() - before, 3);
});

t('navigation reload leaves history index alone', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  await page.goto(base + '/second');
  const s = await context.newCDPSession(page);
  const before = await s.send('Page.getNavigationHistory');
  await page.reload();
  const after = await s.send('Page.getNavigationHistory');
  eq(after.currentIndex, before.currentIndex);
  await page.goBack();
  eq(await page.title(), 'Home');
});

t('navigation fragment and back share one document', async ({ page, base, eq }) => {
  await page.goto(base + '/');
  await page.evaluate(() => window.marker = 5);
  await page.goto(base + '/#a');
  await page.goBack();
  eq([page.url(), await page.evaluate(() => window.marker)], [base + '/', 5]);
});

t('Fetch sessions: a document interceptor and a wildcard route both decide', async ({ context, page, base, server, eq, ok }) => {
  const routed = [];
  await context.route('**/*', route => {
    const path = new URL(route.request().url()).pathname;
    routed.push(path);
    return path === '/script.js' ? route.abort() : route.continue();
  });
  const docs = await cdp(context, page, documents);
  const start = pause(docs);
  const nav = page.goto(base + '/assets');
  const req = await start;
  eq([req.resourceType, req.responseStatusCode], ['Document', undefined]);
  const reply = pause(docs);
  await docs.send('Fetch.continueRequest', {requestId:req.requestId});
  const res = await reply;
  eq([res.networkId, res.responseStatusCode], [req.networkId, 200]);
  await docs.send('Fetch.continueRequest', {requestId:res.requestId});
  await nav;
  ok(routed.includes('/assets') && routed.includes('/script.js'));
  eq(await page.evaluate(() => typeof window.fromScript), 'undefined');

  const next = pause(docs);
  const denied = rejects(page.goto(base + '/second?denied-by-session'), /ERR_BLOCKED_BY_CLIENT/);
  await docs.send('Fetch.failRequest', {requestId:(await next).requestId, errorReason:'BlockedByClient'});
  await denied;
  eq(server.seen.some(r => r.query === '?denied-by-session'), false);
});

t('Fetch sessions: a continued route cannot follow a refused redirect', async ({ context, page, base, server, eq }) => {
  await context.route('**/*', route => route.continue());
  const docs = await cdp(context, page, documents);
  const start = pause(docs);
  const denied = rejects(page.goto(base + '/redirect307'), /ERR_BLOCKED_BY_CLIENT/);
  const {requestId} = await start;
  const reply = pause(docs);
  await docs.send('Fetch.continueRequest', {requestId});
  const res = await reply;
  eq(res.responseStatusCode, 307);
  await docs.send('Fetch.failRequest', {requestId:res.requestId, errorReason:'BlockedByClient'});
  await denied;
  eq(server.seen.some(r => r.query === '?after-307'), false);
});

t('Fetch sessions: another client can refuse a replacement response', async ({ context, page, base, eq }) => {
  const open = () => cdp(context, page, response('*/second'));
  const sessions = [await open(), await open()];
  const pending = sessions.map(pause);
  const denied = rejects(page.goto(base + '/second'), /ERR_BLOCKED_BY_CLIENT/);
  const i = await Promise.race(pending.map((event, i) => event.then(() => i)));
  const original = await pending[i];
  eq(original.responseStatusCode, 200);
  await sessions[i].send('Fetch.fulfillRequest', {
    requestId:original.requestId, responseCode:429, body:Buffer.from('retry later').toString('base64'),
  });
  const replacement = await pending[1-i];
  eq(replacement.responseStatusCode, 429);
  const requestId = replacement.requestId;
  eq(text(await sessions[1-i].send('Fetch.getResponseBody', {requestId})), 'retry later');
  await sessions[1-i].send('Fetch.failRequest', {requestId, errorReason:'BlockedByClient'});
  await denied;
});

t('Fetch sessions: a response listener can read a route fulfillment', async ({ context, page, base, eq }) => {
  await context.route('**/second', route => route.fulfill({contentType:'text/html', body:'<title>offline</title>'}));
  const s = await cdp(context, page, documents);
  const start = pause(s);
  const nav = page.goto(base + '/second');
  const req = await start;
  eq(req.responseStatusCode, undefined);
  const reply = pause(s);
  await s.send('Fetch.continueRequest', {requestId:req.requestId});
  const {requestId} = await reply;
  eq(text(await s.send('Fetch.getResponseBody', {requestId})), '<title>offline</title>');
  await s.send('Fetch.continueRequest', {requestId});
  await nav;
  eq(await page.title(), 'offline');
});

t('Fetch sessions: disable and detach pass a held request to the remaining client', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  const open = () => cdp(context, page, [{urlPattern:'*/plain.txt*'}]);
  const sessions = [await open(), await open()];
  const pending = sessions.map(pause);
  const result = page.evaluate(() => fetch('/plain.txt?handoff').then(r => r.text()));
  // Session order is not part of the protocol.
  const i = await Promise.race(pending.map((event, i) => event.then(() => i)));
  const a = sessions[i], b = sessions[1-i];
  const {requestId} = await pending[i];
  await rejects(b.send('Fetch.continueRequest', {requestId}));
  await a.send('Fetch.disable');
  const held = await pending[1-i];
  await rejects(a.send('Fetch.continueRequest', {requestId:held.requestId}));
  await b.send('Fetch.continueRequest', {requestId:held.requestId});
  eq(await result, 'plain body');

  await a.send('Fetch.enable', {patterns:response('*/plain.txt*')});
  const before = pause(b), after = pause(a);
  const again = page.evaluate(() => fetch('/plain.txt?detach').then(() => true, () => false));
  await before;
  await b.detach();
  const res = await after;
  eq(res.responseStatusCode, 200);
  await a.send('Fetch.failRequest', {requestId:res.requestId, errorReason:'Aborted'});
  eq(await again, false);
});

t('Fetch sessions: disable and detach hand off consecutive synchronous XHRs in one evaluation', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  const open = () => cdp(context, page, [{urlPattern:'*/plain.txt*'}]);
  const xhr = paths => page.evaluate(urls => urls.map(url => {
    const x = new XMLHttpRequest();
    x.open('GET', url, false);
    x.send();
    return x.responseText;
  }), paths);
  for (const action of ['disable', 'detach']) {
    const sessions = [await open(), await open()];
    const pending = sessions.map(pause);
    const paths = ['/plain.txt?sync-handoff-' + action, '/plain.txt?sync-next-' + action];
    const result = xhr(paths);
    const i = await Promise.race(pending.map((event, i) => event.then(() => i)));
    if (action === 'detach') await sessions[i].detach();
    else await sessions[i].send('Fetch.disable');

    const remaining = sessions[1-i];
    const first = await pending[1-i];
    const next = pause(remaining);
    await remaining.send('Fetch.continueRequest', {requestId:first.requestId});
    const second = await next;
    eq([first.request.url, second.request.url], paths.map(path => base + path));
    await remaining.send('Fetch.continueRequest', {requestId:second.requestId});
    eq(await result, ['plain body', 'plain body']);
    await remaining.send('Fetch.disable');
  }
  eq(await xhr(['/plain.txt?sync-after']), ['plain body']);
});

t('Fetch sessions: Blood stores cookies only from the accepted response', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  const route = await cdp(context, page, [{urlPattern:'*/plain.txt'}]);
  const open = () => cdp(context, page, response('*/plain.txt'));
  const listeners = [await open(), await open()];
  const headers = name => [{name:'Set-Cookie', value:name + '=1; Path=/'}];
  const cookies = async () => (await context.cookies(base)).map(c => c.name);
  for (const accept of [false, true]) {
    const start = pause(route);
    const pending = listeners.map(pause);
    const result = page.evaluate(() => fetch('/plain.txt').then(r => r.headers.get('set-cookie'), () => 'blocked'));
    await route.send('Fetch.fulfillRequest', {
      requestId:(await start).requestId, responseCode:200, responseHeaders:headers('draft'),
      body:Buffer.from('fixture').toString('base64'),
    });
    const i = await Promise.race(pending.map((event, i) => event.then(() => i)));
    await listeners[i].send('Fetch.continueResponse', {
      requestId:(await pending[i]).requestId, responseCode:200, responseHeaders:headers('edited'),
    });
    const last = await pending[1-i];
    eq(last.responseHeaders.filter(h => h.name.toLowerCase() === 'set-cookie').map(h => h.value), ['edited=1; Path=/']);
    eq(await cookies(), []);
    const requestId = last.requestId;
    if (accept) await listeners[1-i].send('Fetch.continueResponse', {requestId});
    else await listeners[1-i].send('Fetch.failRequest', {requestId, errorReason:'BlockedByClient'});
    eq(await result, accept ? null : 'blocked');
    eq(await cookies(), accept ? ['edited'] : []);
  }
});

t('CORS hides a fulfilled response without suppressing eligible cookies', async ({ context, page, base, other, eq }) => {
  await page.goto(base + '/');
  const s = await cdp(context, page, [{urlPattern:'*/cookie-cors'}]);
  const peer = await serve();
  try {
    for (const [origin, credentials, expected] of [
      [peer.base, 'omit', []], [peer.base, 'same-origin', []], [peer.base, 'include', ['accepted']],
      [other, 'include', []],
    ]) {
      const start = pause(s);
      const visible = page.evaluate(([url, credentials]) => fetch(url, {credentials}).then(() => true, () => false),
        [origin + '/cookie-cors', credentials]);
      await s.send('Fetch.fulfillRequest', {
        requestId:(await start).requestId, responseCode:200,
        responseHeaders:[{name:'Set-Cookie', value:'accepted=1; Path=/; SameSite=Lax'}],
      });
      eq(await visible, false);
      eq((await context.cookies(origin)).map(c => c.name), expected);
    }
  } finally { peer.close(); }
});

t('cross-site response edits obey the same cookie restrictions as the network', async ({ context, page, base, other, eq }) => {
  await page.goto(base + '/');
  const fetchOpaque = path => page.evaluate(url => fetch(url, {mode:'no-cors', credentials:'include'}).then(r => r.type), other + path);
  eq(await fetchOpaque('/set-cookie'), 'opaque');
  eq(await context.cookies(other), []);
  const s = await cdp(context, page, response('*/plain.txt'));
  const start = pause(s);
  const result = fetchOpaque('/plain.txt');
  await s.send('Fetch.continueResponse', {
    requestId:(await start).requestId, responseCode:200,
    responseHeaders:[{name:'Set-Cookie', value:'edited=1; Path=/; SameSite=Lax'}],
  });
  eq(await result, 'opaque');
  eq(await context.cookies(other), []);
});

async function authHandoff({context, page, eq}, start, source, leave) {
  const sessions = [await context.newCDPSession(page), await context.newCDPSession(page)];
  for (const s of sessions) await s.send('Fetch.enable', {patterns:[{urlPattern:'*/auth*'}], handleAuthRequests:true});
  const prompts = sessions.map((s, i) => new Promise(resolve =>
    s.once('Fetch.authRequired', event => resolve({i, ...event}))));
  const requests = sessions.map(async s => {
    const {requestId} = await pause(s);
    await s.send('Fetch.continueRequest', {requestId});
    return requestId;
  });
  const result = start();
  const ids = await Promise.all(requests);
  eq(ids[0] === ids[1], false);
  const first = await Promise.race(prompts);
  eq(first.authChallenge.source, source);
  eq(first.requestId, ids[first.i]);
  await leave(sessions[first.i]);

  const next = 1 - first.i;
  const second = await Promise.race([prompts[next], result.then(() => null)]);
  eq(second?.authChallenge, first.authChallenge);
  eq(second.requestId, ids[next]);
  await sessions[next].send('Fetch.continueWithAuth', {
    requestId:second.requestId,
    authChallengeResponse:{response:'ProvideCredentials', username:'user', password:'pass'}
  });
  eq(await result, 200);
}

t('Fetch sessions: Blood passes a server challenge to the other listener on disable', async args => {
  const {page, base, server, eq} = args;
  await page.goto(base + '/');
  await authHandoff(args, () => page.evaluate(() => fetch('/auth?handoff').then(r => r.status)),
    'Server', s => s.send('Fetch.disable'));
  eq(server.seen.filter(r => r.path === '/auth' && r.query === '?handoff').length, 2);
});

t('Fetch sessions: Blood passes a proxy challenge to the other listener on detach', async ({browser, base, eq}) => {
  const {createServer} = await import('node:http');
  let attempts = 0;
  const proxy = createServer((req, res) => {
    if (req.url.endsWith('/auth?proxy-handoff')) attempts++;
    if (req.headers['proxy-authorization'] !== 'Basic ' + Buffer.from('user:pass').toString('base64')) res.writeHead(407, {'Proxy-Authenticate':'Basic realm="fixture"'});
    else res.writeHead(200, {'Content-Type':'text/html'});
    res.end('<title>fixture</title>');
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  try {
    const context = await browser.newContext({proxy:{server:'http://127.0.0.1:' + proxy.address().port}});
    try {
      const page = await context.newPage();
      await authHandoff({context, page, eq}, () => page.goto(base + '/auth?proxy-handoff').then(r => r.status()),
        'Proxy', s => s.detach());
      eq(attempts, 2);
    } finally { await context.close(); }
  } finally { proxy.closeAllConnections(); proxy.close(); }
});

t('response intercept navigation: read and fulfill', async ({ context, page, base, eq, ok }) => {
  const s = await cdp(context, page, response('*/second'));
  const paused = pause(s);
  const nav = page.goto(base + '/second');
  const {requestId, responseStatusCode} = await paused;
  eq(responseStatusCode, 200);
  ok(text(await s.send('Fetch.getResponseBody', {requestId})).includes('Second page'));
  await s.send('Fetch.fulfillRequest', {requestId, responseCode:201, responseHeaders:[{name:'Content-Type', value:'text/html'}], body:Buffer.from('<title>patched</title>').toString('base64')});
  eq((await nav).status(), 201);
  eq(await page.title(), 'patched');
});

t('script response is held before execution', async ({ context, page, base, eq }) => {
  const s = await cdp(context, page, response('*/script.js'));
  const paused = pause(s);
  const nav = page.goto(base + '/assets');
  const {requestId} = await paused;
  eq(await page.evaluate(() => typeof window.fromScript), 'undefined');
  await s.send('Fetch.failRequest', {requestId, errorReason:'Aborted'});
  await nav;
  eq(await page.evaluate(() => typeof window.fromScript), 'undefined');
});

async function checkInvalidPostData(s, requestId, object) {
  for (const postData of [object, null, '!!']) {
    await rejects(s.send('Fetch.continueRequest', {requestId, postData}), `accepted postData ${JSON.stringify(postData)}`);
  }
}

t('invalid postData keeps the request paused for a JSON body replacement', async ({ context, page, base, server, eq }) => {
  await page.goto(base + '/');
  const s = await cdp(context, page, [{urlPattern:'*/api/echo?edit-json'}]);
  const start = pause(s);
  const result = page.evaluate(() => fetch('/api/echo?edit-json', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({label:'weiß', enabled:false}),
  }).then(r => r.json()));
  const {requestId, request} = await start;
  const edited = {...JSON.parse(request.postData), enabled:true};
  await checkInvalidPostData(s, requestId, edited);
  const body = JSON.stringify(edited);
  await s.send('Fetch.continueRequest', {requestId, postData:Buffer.from(body).toString('base64')});
  const reply = await result;
  eq([reply.method, reply.body, reply.headers['content-type']], ['POST', body, 'application/json']);
  eq(server.seen.filter(r => r.query === '?edit-json').map(r => r.body), [body]);
});

t('invalid postData keeps the response paused for a retry', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  const s = await cdp(context, page, response('*/plain.txt'));
  const start = pause(s);
  const result = page.evaluate(() => fetch('/plain.txt').then(r => r.text()));
  const {requestId, responseStatusCode} = await start;
  eq(responseStatusCode, 200);
  await checkInvalidPostData(s, requestId, {});
  await s.send('Fetch.continueResponse', {requestId});
  eq(await result, 'plain body');
});

t('an empty postData string explicitly clears the original request body', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  const s = await cdp(context, page, [{urlPattern:'*/api/echo?clear-body'}]);
  const start = pause(s);
  const result = page.evaluate(() => fetch('/api/echo?clear-body', {method:'POST', body:'original'}).then(r => r.json()));
  const {requestId} = await start;
  await s.send('Fetch.continueRequest', {requestId, postData:''});
  eq((await result).body, '');
});

t('per-request response interception preserves body and changes status', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  const s = await cdp(context, page, [{urlPattern:'*/plain.txt'}]);
  const start = pause(s);
  const fetchIt = page.evaluate(async () => { const r = await fetch('/plain.txt'); return [r.status, await r.text()]; });
  const a = await start;
  const reply = pause(s);
  await s.send('Fetch.continueRequest', {requestId:a.requestId, interceptResponse:true});
  const b = await reply;
  eq(b.responseStatusCode, 200);
  await s.send('Fetch.continueResponse', {requestId:b.requestId, responseCode:202, responsePhrase:'Accepted', responseHeaders:b.responseHeaders});
  eq(await fetchIt, [202,'plain body']);
});

t('response stream can be read in parts then replaced', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  const s = await cdp(context, page, response('*/chunks'));
  const paused = pause(s);
  const fetchIt = page.evaluate(() => fetch('/chunks').then(r => r.text()));
  const {requestId} = await paused;
  const {stream} = await s.send('Fetch.takeResponseBodyAsStream', {requestId});
  let result = '';
  for (let i=0; i<10; i++) {
    const part = await s.send('IO.read', {handle:stream, size:2});
    result += text(part);
    if (part.eof) break;
  }
  eq(result,'abcdef');
  await s.send('IO.close', {handle:stream});
  await s.send('Fetch.fulfillRequest', {requestId, responseCode:200, body:Buffer.from('done').toString('base64')});
  eq(await fetchIt, 'done');
});

t('auth challenge on fetch, not document', async ({ browser, base, eq }) => {
  const ctx = await browser.newContext({httpCredentials:{username:'user',password:'pass'}});
  try {
    const page = await ctx.newPage();
    await page.goto(base + '/');
    eq(await page.evaluate(() => fetch('/auth').then(r => r.status)), 200);
  } finally { await ctx.close(); }
});

t('offline can still fulfill a route', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  await page.route('**/plain.txt', r => r.fulfill({body:'mock'}));
  await context.setOffline(true);
  eq(await page.evaluate(() => navigator.onLine), false);
  eq(await page.evaluate(() => fetch('/plain.txt').then(r=>r.text())), 'mock');
  eq(await page.evaluate(() => fetch('/api/data').then(()=>false,()=>true)), true);
});

t('connection latency does not stall the command channel', async ({context, page, base, ok, eq}) => {
  await page.goto(base + '/');
  const s = await context.newCDPSession(page);
  await s.send('Network.emulateNetworkConditions', { offline:false, latency:280, downloadThroughput:-1, uploadThroughput:-1 });
  const start = Date.now();
  await page.evaluate(() => { window.done = false; window.x = fetch('/plain.txt').then(r=>r.text()).then(t=>{window.done=true;return t}); });
  await page.waitForTimeout(70);
  eq(await page.evaluate(()=>window.done),false);
  eq(await page.evaluate(()=>window.x),'plain body');
  ok(Date.now() - start >= 250);
});

t('download URL-encoded name, attachment beats fallback', async ({page, base, eq}) => {
  await page.goto(base+'/');
  const wait = page.waitForEvent('download');
  await page.evaluate(() => { const a=document.createElement('a'); a.href='/download-name'; a.download='link.txt'; document.body.appendChild(a); a.click(); });
  const download=await wait;
  eq(download.suggestedFilename(), 'héllo.txt');
  eq(await download.failure(), null);
});

t('download cancel during transfer', async ({page, base, eq}) => {
  await page.goto(base+'/');
  const wait = page.waitForEvent('download');
  await page.evaluate(() => { const a=document.createElement('a'); a.href='/download-slow'; document.body.appendChild(a); a.click(); });
  const download = await wait;
  await download.cancel();
  eq(await download.failure(), 'canceled');
});

t('a download link answered with an HTTP error is canceled', async ({page, base, eq}) => {
  for (const path of ['/missing', '/download-status?code=404', '/download-status?code=500', '/download-status?code=207']) {
    await page.goto(base+'/');
    const wait = page.waitForEvent('download');
    await page.evaluate(href => { const a=document.createElement('a'); a.href=href; a.download='wanted.txt'; document.body.appendChild(a); a.click(); }, path);
    const download = await wait;
    eq(download.suggestedFilename(), 'wanted.txt');
    eq(await download.failure(), 'canceled');
    eq(page.url(), base+'/');
  }
});

t('an attachment with an HTTP error fails the navigation and downloads nothing', async ({page, base, ok, eq}) => {
  let downloads = 0;
  page.on('download', () => downloads++);
  const error = await page.goto(base+'/download-status?code=404').catch(e => e);
  ok(/ERR_INVALID_RESPONSE/.test(error?.message), error?.message);
  eq(downloads, 0);
});

t('data URL download', async ({page, base, eq}) => {
  const fs = await import('node:fs/promises');
  await page.goto(base+'/');
  const wait = page.waitForEvent('download');
  await page.evaluate(() => { const a=document.createElement('a'); a.href='data:text/plain,abc'; a.download='made.txt'; document.body.appendChild(a); a.click(); });
  const download = await wait;
  eq(download.suggestedFilename(), 'made.txt');
  eq(await fs.readFile(await download.path(), 'utf8'), 'abc');
});

t('Playwright records and replays HAR without origin access', async ({browser, base, server, eq}) => {
  const fs = await import('node:fs/promises');
  const dir = await fs.mkdtemp('/tmp/route-har-');
  const path = dir + '/network.har';
  try {
    const record = await browser.newContext({ recordHar: {path} });
    try {
      const p = await record.newPage();
      await p.goto(base + '/?har');
      eq(await p.evaluate(()=>fetch('/plain.txt?har').then(r=>r.text())), 'plain body');
    } finally { await record.close(); }
    const before = server.seen.filter(x=>x.query==='?har').length;
    const replay = await browser.newContext();
    try {
      await replay.routeFromHAR(path);
      const p = await replay.newPage();
      await p.goto(base + '/?har');
      eq(await p.evaluate(()=>fetch('/plain.txt?har').then(r=>r.text())), 'plain body');
      eq(server.seen.filter(x=>x.query==='?har').length,before);
    } finally { await replay.close(); }
  } finally { await fs.rm(dir, {recursive:true,force:true}); }
});

t('two pushes and a replace in one task keep state and forward history', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  await page.evaluate(() => {
    history.pushState({n:1}, '', '/first');
    history.pushState({n:2}, '', '/old');
    history.replaceState({n:3}, '', '/third');
  });
  const s = await context.newCDPSession(page);
  eq((await s.send('Page.getNavigationHistory')).entries.slice(-3).map(e=>e.url), [base+'/',base+'/first',base+'/third']);
  await page.goBack();
  eq(await page.evaluate(()=>[location.pathname, history.state.n]), ['/first',1]);
  await page.goForward();
  eq(await page.evaluate(()=>[location.pathname, history.state.n]), ['/third',3]);
});

t('the observer sees wire headers, fetch still cannot read Set-Cookie', async ({ context, page, base, eq, ok }) => {
  await page.goto(base + '/');
  await context.addCookies([{name:'key',value:'value',url:base}]);
  const response = page.waitForResponse('**/set-cookie');
  eq(await page.evaluate(()=>fetch('/set-cookie').then(r=>r.headers.get('set-cookie'))), null);
  const r = await response;
  eq((await r.request().allHeaders()).cookie, 'key=value');
  const cookies = await r.headerValues('set-cookie');
  ok(cookies.some(h=>h.includes('a=1')) && cookies.some(h=>h.includes('HttpOnly')));
});

t('route cookie changes do not override the jar', async ({ page, base, eq }) => {
  await page.goto(base + '/');
  await page.evaluate(()=>document.cookie='key=value');
  let seen;
  await page.route('**/api/echo',async r=>{
    const headers=await r.request().allHeaders();
    seen=headers.cookie;
    await r.continue({headers:{...headers,cookie:'changed=no'}});
  });
  const result=await page.evaluate(()=>fetch('/api/echo').then(r=>r.json()).then(j=>j.headers.cookie));
  eq([seen,result],['key=value','key=value']);
});

t('continueRequest sends the Referer a client sets, also after a redirect', async ({ context, page, base, eq }) => {
  await page.goto(base + '/');
  const s = await cdp(context, page, [{urlPattern:'*'}]);
  let referer, first;
  s.on('Fetch.requestPaused', ({requestId, request}) => {
    if (!first) return s.send('Fetch.continueRequest', {requestId});
    first = false;
    const headers = Object.entries(request.headers).filter(([name]) => name.toLowerCase() !== 'referer').map(([name, value]) => ({name, value}));
    if (referer !== undefined) headers.push({name:'Referer', value:referer});
    return s.send('Fetch.continueRequest', {requestId, headers});
  });
  const sent = async (value, url = '/api/echo', init = {}) => {
    referer = value;
    first = true;
    return page.evaluate(([url, init]) => fetch(url, init).then(r => r.json()).then(j => j.headers.referer ?? null), [url, init]);
  };
  eq(await sent(base + '/custom?a'), base + '/custom?a');
  eq(await sent('https://u:p@other.example/path?a=1#part'), 'https://other.example/path?a=1');
  eq(await sent('https://other.example/path', '/api/echo', {referrerPolicy:'no-referrer'}), 'https://other.example/path');
  eq(await sent('https://other.example/path', '/redirect-echo'), 'https://other.example/path');
  eq(await sent(''), null);
  eq(await sent('not an address'), null);
  eq(await sent(undefined), base + '/');
  eq(await sent(base + '/'), base + '/');
  await s.send('Network.enable');
  await s.send('Network.setExtraHTTPHeaders', {headers:{Referer:'https://extra.example/'}});
  eq(await sent(undefined), 'https://extra.example/');
  eq(await sent('https://extra.example/'), 'https://extra.example/');
  eq(await sent(base + '/'), base + '/');
  eq(await sent('https://other.example/path', '/redirect-echo'), 'https://other.example/path');
  eq(await sent(''), null);
});

t('a Referer set on a navigation outlives its redirect and leaves document.referrer alone', async ({ context, page, base, eq }) => {
  const s = await cdp(context, page, [{urlPattern:'*', resourceType:'Document'}]);
  let override = false;
  s.on('Fetch.requestPaused', ({requestId, request}) => {
    if (!override) return s.send('Fetch.continueRequest', {requestId});
    override = false;
    const headers = Object.entries(request.headers).filter(([name]) => name.toLowerCase() !== 'referer').map(([name, value]) => ({name, value}));
    return s.send('Fetch.continueRequest', {requestId, headers:[...headers, {name:'Referer', value:'https://other.example/path?a=1'}]});
  });
  const refererSentTo = async path => {
    await page.goto(base + '/');
    override = true;
    await Promise.all([page.waitForURL('**/api/echo*'), page.evaluate(to => { location.href = to; }, path)]);
    return JSON.parse(await page.evaluate(() => document.body.innerText)).headers.referer;
  };
  eq(await refererSentTo('/redirect-echo'), 'https://other.example/path?a=1');
  eq(await refererSentTo('/api/echo'), 'https://other.example/path?a=1');
  eq(await page.evaluate(() => document.referrer), base + '/');
});

t('route skips non-network data URLs', async ({page,base,eq}) => {
  await page.goto(base+'/');
  const urls = [];
  await page.route('**/*',r=>{urls.push(r.request().url());return r.continue()});
  eq(await page.evaluate(()=>fetch('data:text/plain,abc').then(r=>r.text())), 'abc');
  eq(urls, []);
});

t('intercept real subresource redirect at response stage', async ({ context, page, base, eq }) => {
  await page.goto(base+'/');
  const s = await cdp(context, page, response('*/redirect'));
  const paused = pause(s);
  const fetchIt = page.evaluate(async () => { const r = await fetch('/redirect'); return [r.redirected, r.url, r.status]; });
  const a = await paused;
  eq(a.responseStatusCode, 302);
  await s.send('Fetch.continueRequest', {requestId:a.requestId});
  eq(await fetchIt,[true,base+'/second',200]);
});

t('a mocked fetch redirect follows Location', async ({ page, base, eq }) => {
  await page.goto(base+'/');
  await page.route('**/redirect-this', r=>r.fulfill({status:302, headers:{location:'/plain.txt'}}));
  eq(await page.evaluate(()=>fetch('/redirect-this').then(r=>r.text())), 'plain body');
});

t('context proxy credentials never become origin authorization', async ({ browser, base, eq, ok }) => {
  const {createServer} = await import('node:http');
  const seen = [];
  const proxy = createServer((req, res) => {
    seen.push(req.headers);
    if (req.headers['proxy-authorization'] !== 'Basic '+Buffer.from('local:fixture').toString('base64')) {
      res.writeHead(407,{'Proxy-Authenticate':'Basic realm="local"'});
      return res.end();
    }
    res.writeHead(200, {'content-type':'text/html'});
    res.end('<title>proxied</title>');
  });
  await new Promise(resolve=>proxy.listen(0,'127.0.0.1',resolve));
  try {
    const ctx = await browser.newContext({proxy:{server:'http://127.0.0.1:'+proxy.address().port, username:'local', password:'fixture'}});
    try {
      const p=await ctx.newPage();
      await p.goto(base+'/');
      eq(await p.title(),'proxied');
      ok(seen.length>=1);
      ok(seen.every(h=>!h.authorization));
    } finally { await ctx.close(); }
  } finally { proxy.closeAllConnections(); proxy.close(); }
});

t('reload validates a fresh document while the consumer sees its cached bytes', async ({ context, page, base, eq, ok }) => {
  const s = await context.newCDPSession(page);
  await s.send('Network.enable');
  const codes=[];
  s.on('Network.responseReceivedExtraInfo',e=>codes.push(e.statusCode));
  await page.goto(base+'/validator');
  await page.reload();
  eq(await page.title(), 'Validated');
  ok(codes.includes(304));
});

t('a fulfilled preflight must grant the method before the actual request goes out', async ({ context, page, server, base, other, eq }) => {
  await page.goto(base+'/');
  // Chrome exposes preflight pauses under a URL pattern but rejects
  // 'Preflight' as a Fetch.enable filter. Continue the author request.
  const s = await cdp(context, page, [{urlPattern:'*/cors-probe*'}]);
  for (const allow of [false,true]) {
    const url = other+'/cors-probe?allow='+allow;
    let listener;
    const pending = new Promise((resolve,reject) => {
      listener = e => {
        if (e.request.method === 'OPTIONS') resolve(e);
        else s.send('Fetch.continueRequest', {requestId:e.requestId}).catch(reject);
      };
      s.on('Fetch.requestPaused',listener);
    });
    const fetched = page.evaluate(url => fetch(url,{method:'DELETE',headers:{'X-Probe':'ok'}}).then(r=>r.text(),()=> 'denied'),url);
    const event=await pending;
    eq(event.request.method,'OPTIONS');
    await s.send('Fetch.fulfillRequest',{requestId:event.requestId,responseCode:204,responseHeaders:[
      {name:'Access-Control-Allow-Origin',value:'*'},
      {name:'Access-Control-Allow-Headers',value:'x-probe'},
      {name:'Access-Control-Allow-Methods',value:allow?'DELETE':'GET'},
      {name:'Access-Control-Max-Age',value:'0'},
    ]});
    eq(await fetched,allow?'cross':'denied');
    s.off('Fetch.requestPaused', listener);
    eq(server.seen.filter(r=>r.path+r.query==='/cors-probe?allow='+allow).map(r=>r.method), allow?['DELETE']:[]);
  }
});

t('context permissions honor origin and reset for an open page', async ({ context, page, base, eq }) => {
  await page.goto(base+'/');
  const state = () => page.evaluate(async ()=>(await navigator.permissions.query({name:'geolocation'})).state);
  eq(await state(), 'prompt');
  await context.grantPermissions(['geolocation'], {origin:base});
  eq(await state(), 'granted');
  const second=await context.newPage();
  await second.goto(base+'/second');
  eq(await second.evaluate(async ()=>(await navigator.permissions.query({name:'geolocation'})).state), 'granted');
  await context.clearPermissions();
  eq(await state(), 'prompt');
});

t('synchronous XHR does not time out at a redirect hop', async ({page,base,eq}) => {
  await page.goto(base+'/');
  await page.route('**/*',r=>r.continue());
  eq(await page.evaluate(()=>{
    const x=new XMLHttpRequest();
    x.open('GET','/redirect',false);
    x.send();
    return [x.status, x.responseURL];
  }),[200,base+'/second']);
});

t('fulfillment distinguishes a CORS grant from missing credential permission', async ({page, base, other, eq}) => {
  await page.goto(base+'/');
  await page.route('**/allowed', r=>r.fulfill({body:'ok'}));
  await page.route('**/forbidden', r=>r.fulfill({headers:{'Access-Control-Allow-Origin':base},body:'hidden'}));
  eq(await page.evaluate(u=>fetch(u).then(r=>r.text()),other+'/allowed'),'ok');
  eq(await page.evaluate(u=>fetch(u,{credentials:'include'}).then(()=>false,()=>true),other+'/forbidden'),true);
});

t('aborting an unsent fetch retires its route', async ({page,base,ok}) => {
  await page.goto(base+'/');
  let signal; const held = new Promise(resolve=>signal=resolve);
  await page.route('**/plain.txt', signal);
  await page.evaluate(()=>{window.abortIt = new AbortController(); fetch('/plain.txt',{signal:abortIt.signal}).catch(()=>{});});
  const route=await held;
  const failed=page.waitForEvent('requestfailed');
  await page.evaluate(()=>abortIt.abort());
  ok(/abort|cancel/i.test((await failed).failure().errorText));
  await route.abort();
});

t('storageState restores IndexedDB in a fresh context and isolates it by origin', async ({ browser, page, context, base, other, eq }) => {
  await page.goto(base+'/');
  await page.evaluate(()=>new Promise((resolve,reject)=>{
    const req=indexedDB.open('db',2);
    req.onupgradeneeded=()=>{
      const store=req.result.createObjectStore('items',{keyPath:'id',autoIncrement:true});
      store.createIndex('byName','name',{unique:true});
      store.put({name:'saved',data:[42]});
    };
    req.onsuccess=()=>{req.result.close();resolve(true)};
    req.onerror=()=>reject(req.error);
  }));
  const state=await context.storageState({indexedDB:true});
  eq(state.origins.find(o=>o.origin===base).indexedDB[0].stores[0].records.length,1);
  const c=await browser.newContext({storageState:state});
  try {
    const next=await c.newPage();
    await next.goto(other+'/');
    eq(await next.evaluate(()=>indexedDB.databases()),[]);
    await next.goto(base+'/second');
    eq(await next.evaluate(()=>indexedDB.databases()),[{name:'db',version:2}]);
    eq(await next.evaluate(()=>new Promise((resolve,reject)=>{
      const r=indexedDB.open('db');
      r.onsuccess=()=>{
        const t=r.result.transaction('items').objectStore('items').index('byName').get('saved');
        t.onsuccess=()=>resolve(t.result);
        t.onerror=()=>reject(t.error);
      };
      r.onerror=()=>reject(r.error);
    })),{name:'saved',id:1,data:[42]});
  } finally {await c.close();}
});

t('routeWebSocket can answer a page without a server connection', async ({page,base,eq})=>{
  await page.routeWebSocket('**/mock', ws=>ws.onMessage(m=>ws.send('answer: '+m)));
  await page.goto(base+'/');
  eq(await page.evaluate(()=>new Promise((resolve,reject)=>{
    const ws=new WebSocket(location.origin.replace('http','ws')+'/mock');
    ws.onopen=()=>ws.send('ping');
    ws.onmessage=e=>{ws.close();resolve(e.data)};
    ws.onerror=()=>reject(new Error('unexpected network'));
  })),'answer: ping');
});

t('revoking a blob immediately after clicking does not cancel its download',async ({page,base,eq})=>{
  const fs = await import('node:fs/promises');
  await page.goto(base+'/');
  const pending = page.waitForEvent('download');
  await page.evaluate(()=>{
    const a=document.body.appendChild(document.createElement('a'));
    const u=URL.createObjectURL(new Blob(['snapshot']));
    a.href=u;a.download='text.txt';a.click();URL.revokeObjectURL(u);a.remove();
  });
  const result=await pending;
  eq(await fs.readFile(await result.path(),'utf8'),'snapshot');
});

t('attachment reached through a nested frame downloads on its owner page',async ({page,base,eq})=>{
  const fs = await import('node:fs/promises');
  await page.goto(base+'/frames');
  const nested = page.frames().find(f=>f.url()===base+'/second');
  const pending = page.waitForEvent('download');
  await nested.evaluate(()=>{const a=document.createElement('a');a.href='/file.bin';document.body.appendChild(a);a.click()});
  const result = await pending;
  eq([...await fs.readFile(await result.path())],[0,1,2,250,251]);
  eq(page.url(),base+'/frames');
});

t('paused client clock survives navigation and delivers just the due intervals', async ({page,base,eq})=>{
  await page.clock.install({time:new Date('2024-01-01T00:00:00Z')});
  await page.clock.pauseAt(new Date('2024-01-01T00:01:00Z'));
  await page.goto(base+'/');
  await page.evaluate(()=>{window.ticks=0;setInterval(()=>ticks++,1000)});
  await page.clock.runFor(2500);
  eq(await page.evaluate(()=>[Date.now(),ticks]),[1704067262500,2]);
});
