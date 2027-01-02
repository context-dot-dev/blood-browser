// node tests/webdriver/iframe-history.mjs out/blood-browser (Node 22+)
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';

const inline = (origin, html) => origin + '/inline?' + new URLSearchParams({
  doc: '<!doctype html>\n<meta charset=utf-8>\n' + html, mime: 'text/html', charset: 'UTF-8'
});
const requests = [];
const gates = new Map();
function hold(url) {
  const gate = {received: false, response: Promise.withResolvers(), body: Promise.withResolvers()};
  gates.set(url, gate);
  return {get started() { return until(() => gate.received, 'request for ' + url); }, release: gate.response.resolve, abort: gate.body.resolve};
}
async function until(check, message) {
  const end = Date.now() + 3000;
  while (!(await check())) {
    if (Date.now() > end) throw Error('Timed out waiting for ' + message);
    await delay(10);
  }
}
const server = createServer(async (req, res) => {
  res.setHeader('cache-control', req.url.startsWith('/cached-') ? 'public, max-age=60' : 'no-store');
  const url = 'http://' + req.headers.host + req.url;
  requests.push(url);
  const gate = gates.get(req.url.startsWith('/slow-') ? url.split('?')[0] : url);
  if (gate) {
    gate.received = true;
    const status = await gate.response.promise;
    if (status === 'partial' || status === 'headers only') {
      res.writeHead(200, {'content-type': 'text/html', 'content-length': 10000});
      if (status === 'partial') res.write('<!doctype html><p>partial response');
      else res.flushHeaders();
      await gate.body.promise;
      res.destroy();
      return;
    }
    if (status === 'disconnect') { res.destroy(); return; }
    if (status === 'refresh') res.setHeader('refresh', '0;url=/unexpected-header');
  }
  res.setHeader('content-type', 'text/html');
  res.end(new URL(req.url, near).searchParams.get('doc') ?? req.url);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const near = 'http://127.0.0.1:' + server.address().port;
const far = 'http://localhost:' + server.address().port;
let child, endpoint, session = '', socket, seq = 0;
const guard = setTimeout(() => { child?.kill(); process.exit(1); }, 60000);
async function classic(path, body = {}, method = 'POST') {
  const reply = await fetch(endpoint + session + (path ? '/' + path : ''), {
    method, headers: {'content-type': 'application/json'}, signal: AbortSignal.timeout(4000),
    body: method === 'POST' ? JSON.stringify(body) : undefined
  });
  const {value} = await reply.json();
  if (!reply.ok) throw Error(path + ': ' + JSON.stringify(value));
  return value;
}

const events = [];
function navigationEvents(frame, method) {
  return events.filter(e => e.method === 'browsingContext.' + method &&
    e.params.context === frame).map(e => e.params);
}
function checkAborted(frame, url) {
  const starts = navigationEvents(frame, 'navigationStarted');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].url, url);
  assert.ok(starts[0].navigation);
  // Starting Back can itself abort an outgoing, uncommitted navigation.
  const aborts = navigationEvents(frame, 'navigationAborted').filter(e =>
    e.navigation === starts[0].navigation || e.url === url);
  assert.equal(aborts.length, 1);
  assert.equal(aborts[0].url, url);
  assert.equal(aborts[0].navigation, starts[0].navigation);
  assert.deepEqual(navigationEvents(frame, 'navigationFailed'), []);
}

const loads = new Map();
const aborted = new Map();
const domReady = new Map();
const started = new Map();
function send(method, params) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error(method + ' timed out')), 4000);
    socket.onmessage = ({data}) => {
      const reply = JSON.parse(data);
      if (reply.method) events.push(reply);
      if (reply.method === 'browsingContext.load') loads.set(reply.params.context, reply.params.url);
      if (reply.method === 'browsingContext.navigationAborted') aborted.set(reply.params.context, reply.params.url);
      if (reply.method === 'browsingContext.domContentLoaded') domReady.set(reply.params.context, reply.params.url);
      if (reply.method === 'browsingContext.navigationStarted') started.set(reply.params.context, reply.params.url);
      if (reply.id !== id) return;
      clearTimeout(timer);
      if (reply.error) reject(Error(reply.error));
      else resolve(reply.result);
    };
    socket.send(JSON.stringify({id, method, params}));
  });
}

async function run(context, protocol, origin, scenario) {
  const bidi = protocol === 'BiDi';
  const page = n => inline(origin, '<p>frame ' + n + '</p>' +
    (scenario === 'nested' ? '<iframe src="/leaf' + n + '"></iframe>' : '') +
    (scenario === (n === 1 ? 'slow-back' : 'slow-forward') ?
      `<script>document.write('<img src="/slow-${n}?' + Math.random() + '">')</script>` : ''));
  const first = scenario === 'srcdoc' ? 'about:srcdoc' : page(1);
  const next = scenario === 'pending' ? origin + '/pending' : scenario === 'fragment' ? first + '#foo' : page(2);
  const sibling = scenario === 'two' ? origin + '/other' : 'about:blank';
  const attr = scenario === 'srcdoc' ? 'srcdoc="<p>inline</p>"' : 'src="' + first + '"';
  const url = inline(near, '<iframe id=a ' + attr + '></iframe>' +
    (scenario === 'two' ? '<iframe id=b src="' + sibling + '"></iframe>' :
      scenario === 'blank' ? '<iframe id=b></iframe>' : ''));
  const navigate = url => bidi ? send('browsingContext.navigate', {context, url, wait: 'complete'}) : classic('url', {url});
  const script = script => classic('execute/sync', {script, args: []});
  const execute = async expression => {
    if (!bidi) return script(expression);
    const answer = await send('script.evaluate', {target: {context}, expression, awaitPromise: false});
    assert.equal(answer.type, 'success');
  };
  const tree = async () => (await send('browsingContext.getTree', {root: context})).contexts[0];
  const wait = async (stage, top, ...urls) => {
    const expected = JSON.stringify(urls.sort());
    const end = Date.now() + 2000;
    do {
      const actual = await tree();
      const frames = actual.children.map(f => f.url).sort();
      if (actual.url === top && JSON.stringify(frames) === expected &&
          (scenario !== 'pending' || loads.get(frame) === first)) return;
      if (Date.now() > end) throw Error(stage + ' timeout waiting for frame ' + (scenario === 'pending' ? 'load' : 'URLs'));
      await delay(20);
    } while (true);
  };
  const travel = delta => send('browsingContext.traverseHistory', {context, delta});
  await navigate(url);
  const element = !bidi && await classic('element', {using: 'css selector', value: '#a'});
  const frame = (await tree()).children.find(f => f.url === first).context;
  // The old URL remains in getTree until the response commits. In the
  // pending case only an actual load event proves that Back took effect.
  const pending = scenario === 'pending' && hold(next);
  if (bidi) await execute('document.querySelector("iframe").src=' + JSON.stringify(next));
  else await classic('execute/sync', {script: 'arguments[0].src=arguments[1]', args: [element, next]});
  if (scenario === 'srcdoc') await execute('a.removeAttribute("srcdoc")');
  const extra = ['blank', 'two'].includes(scenario) ? [sibling] : [];
  if (pending) await pending.started;
  else await wait('navigate', url, next, ...extra);
  if (scenario === 'insert') {
    await execute('var i=document.createElement("iframe"); i.src="' + origin + '/new"; document.body.prepend(i)');
    extra.push(origin + '/new');
  } else if (extra.length) {
    extra[0] = origin + '/new';
    await execute('b.src="' + extra[0] + '"');
  }
  if (extra.length) await wait('sibling', url, next, ...extra);
  if (scenario === 'nested') {
    await until(() => loads.get(frame) === next, 'outer frame');
    const leaf = (await tree()).children[0].children[0].context;
    const original = origin + '/leaf2', changed = origin + '/changed';
    await send('browsingContext.navigate', {context: leaf, url: changed, wait: 'complete'});
    if (bidi) {
      // Cross both steps at once. While the outer response is held, the
      // outgoing leaf must neither navigate nor request its old document.
      const outer = hold(first);
      const mark = requests.length;
      started.delete(leaf);
      await travel(-2);
      await outer.started;
      assert.equal((await tree()).children[0].children[0].url, changed);
      assert.ok(!started.has(leaf));
      outer.release();
      await until(() => loads.get(frame) === first, 'restored outer frame');
      assert.equal((await tree()).children[0].children[0].url, origin + '/leaf1');
      assert.ok(!requests.slice(mark).includes(original));
      return;
    }
    for (const [command, expected] of [['back', original], ['forward', changed], ['back', original]]) {
      await classic(command);
      const child = (await tree()).children[0].children[0];
      assert.equal(child.context, leaf);
      assert.equal(child.url, expected);
    }
  }
  if (scenario === 'mixed') await navigate(url + '#top');
  if (scenario === 'bounds') {
    await travel(0);
    await assert.rejects(travel(1), /no such history entry/);
    await assert.rejects(travel(-100), /no such history entry/);
    await wait('bounds', url, next);
  }
  for (const direction of scenario === 'pending' ? [-1] : [-1, 1]) {
    const back = direction < 0;
    const stage = back ? 'back' : 'forward';
    if (!bidi && scenario === 'selected') await classic('frame', {id: 0});
    loads.delete(frame);
    if (bidi) await travel(direction * (['two', 'mixed'].includes(scenario) ? 2 : 1));
    else if (scenario === 'slow-' + stage) {
      const slow = hold(origin + (back ? '/slow-1' : '/slow-2'));
      domReady.delete(frame);
      let returned = false;
      const command = classic(stage).then(() => { returned = true; });
      await slow.started;
      await until(() => domReady.get(frame) === (back ? first : next), 'DOM readiness');
      const early = returned;
      slow.release();
      await command;
      assert.ok(!early, stage + ' returned before load');
    } else await classic(stage);
    const top = scenario === 'mixed' && !back ? url + '#top' : url;
    const wanted = back ? first : next;
    await wait(stage, top, wanted, ...(back && scenario === 'two' ? [sibling] : extra));
    assert.equal((await tree()).children.find(f => f.url === wanted).context, frame);
    if (scenario === 'pending') assert.equal(aborted.get(frame), next);
    if (!bidi) {
      assert.equal(await script('return document.URL'), top);
      await classic('frame', {id: element});
      assert.deepEqual(await script('return [document.URL,document.readyState]'), [wanted, 'complete']);
      await classic('frame', {id: null});
    }
  }
}

async function connect(pageLoadStrategy) {
  const info = await classic('session', {capabilities: {alwaysMatch: {
    webSocketUrl: true, pageLoadStrategy, unhandledPromptBehavior: {beforeUnload: 'dismiss'}
  }}});
  session = '/session/' + info.sessionId;
  socket = new WebSocket(info.capabilities.webSocketUrl);
  await once(socket, 'open');
  await send('session.subscribe', {events: ['browsingContext.load', 'browsingContext.navigationAborted',
    'browsingContext.navigationCommitted', 'browsingContext.navigationFailed',
    'browsingContext.navigationStarted', 'browsingContext.domContentLoaded']});
}

async function exercise(name) {
  const context = (await send('browsingContext.getTree', {})).contexts[0].context;
  const first = inline(name === 'CSP' ? far : near, name + ' A' +
    (name === 'eager' ? `<script>document.write('<img src="/slow-eager?' + Math.random() + '">')</script>` : ''));
  const refresh = name === 'outgoing refresh';
  const slow = (name === 'reverse loading' || refresh) && hold(near + '/slow-outgoing');
  const next = inline(near, (refresh ? '<meta http-equiv="refresh" content="0;url=/unexpected-self">' : '') +
    name + ' B' + (slow ? '<img src="/slow-outgoing?' + encodeURIComponent(name) + '">' : ''));
  const top = name === 'reverse top';
  const navigate = (context, url) => send('browsingContext.navigate', {context, url, wait: 'complete'});
  const travel = delta => send('browsingContext.traverseHistory', {context, delta});
  const tree = async () => (await send('browsingContext.getTree', {root: context})).contexts[0];
  const evaluate = async (context, expression) => {
    const answer = await send('script.evaluate', {target: {context}, expression, awaitPromise: false});
    assert.equal(answer.type, 'success');
  };
  if (name.startsWith('restore siblings')) {
    const original = [1, 2].map(i => inline(near, name + ' X' + i));
    const outer = inline(near, original.map(url => `<iframe src="${url}"></iframe>`).join(''));
    await navigate(context, inline(near, `<iframe src="${first}"></iframe>`));
    const parent = (await tree()).children[0].context;
    await navigate(parent, outer);
    const children = async () => (await tree()).children[0].children;
    const [a, b] = (await children()).map(f => f.context);
    await navigate(a, next);
    await navigate(b, inline(near, name + ' Y2'));

    // Cancel the pending parent replacement one step into its history.
    // Both children survive and must return to their initial documents.
    const pending = hold(first);
    await travel(-3);
    await pending.started;
    const [left, right] = original.map(hold);
    let settled = false;
    const forward = classic('forward').then(() => null, e => e).finally(() => { settled = true; });
    await Promise.all([left.started, right.started]);
    right.release();
    await until(() => loads.get(b) === original[1], 'second child to load');
    assert.deepEqual((await children()).map(f => f.url), [next, original[1]]);
    const early = settled;
    const fail = name.endsWith('failure');
    left.release(fail ? 'disconnect' : undefined);
    const result = await forward;
    assert.ok(!early, 'Forward returned while the first child was pending');
    if (fail) assert.match(result?.message ?? '', /Frame navigation failed/);
    else assert.equal(result, null);
    assert.deepEqual((await children()).map(f => f.url), fail ? [next, original[1]] : original);
    return;
  }
  if (name.startsWith('restore child')) {
    const x = inline(near, name + ' X');
    const y = name.endsWith('fragment') ? x + '#Y' : inline(near, name + ' Y');
    const outer = inline(near, '<iframe src="' + x + '"></iframe>');
    await navigate(context, inline(near, '<iframe src="' + first + '"></iframe>'));
    const parent = (await tree()).children[0].context;
    await navigate(parent, outer);
    const child = (await tree()).children[0].children[0].context;
    if (name.endsWith('fragment')) await evaluate(child, "location.hash = 'Y'");
    else await navigate(child, y);
    const current = async () => (await tree()).children[0].children[0];
    assert.equal((await current()).url, y);

    // Back excludes the child because the parent would be replaced. The
    // partial reversal keeps that parent, so its child must now return to X.
    const pending = hold(first);
    events.length = 0;
    await travel(-2);
    await pending.started;
    assert.deepEqual(navigationEvents(child, 'navigationStarted'), []);
    if (name.endsWith('script')) await evaluate(context, 'history.forward()');
    else await travel(1);
    await until(() => navigationEvents(parent, 'navigationAborted').length, 'parent reversal');
    pending.release();
    checkAborted(parent, first);
    await until(async () => (await current()).url === x, 'surviving child to return to X');
    assert.equal((await current()).context, child);
    assert.equal((await tree()).children[0].url, outer);
    await classic('forward');
    assert.equal((await current()).url, y);
    await classic('back');
    assert.equal((await current()).url, x);
    return;
  }
  if (name === 'deferred refresh') {
    const outer = inline(near, '<iframe src="/leaf"></iframe>');
    const leaf = inline(near, '<meta http-equiv="refresh" content="0;url=/unexpected"><img src="/slow-leaf">');
    await navigate(context, inline(near, '<iframe src="' + first + '"></iframe>'));
    const parent = (await tree()).children[0].context;
    await navigate(parent, outer);
    const child = (await tree()).children[0].children[0].context;
    const resource = hold(near + '/slow-leaf');
    await send('browsingContext.navigate', {context: child, url: leaf, wait: 'interactive'});
    await resource.started;
    const replacement = hold(first);
    events.length = 0;
    await travel(-2);
    await replacement.started;
    resource.release();
    await until(() => navigationEvents(child, 'load').some(e => e.url === leaf), 'outgoing leaf load');
    assert.equal((await tree()).children[0].children[0].url, leaf);
    assert.deepEqual(navigationEvents(child, 'navigationStarted'), []);
    replacement.release();
    await until(() => loads.get(parent) === first, 'restored ancestor');
    assert.ok(!requests.includes(near + '/unexpected'));
    return;
  }
  if (name.startsWith('siblings')) {
    const other = inline(near, name + ' other');
    const last = inline(near, name + ' last');
    await navigate(context, inline(near, `<iframe src="${first}"></iframe><iframe src="${other}"></iframe>`));
    const [a, b] = (await tree()).children.map(f => f.context);
    await navigate(a, next);
    await navigate(b, last);
    const success = hold(first), failure = hold(other);
    loads.delete(a);
    events.length = 0;
    await travel(-2);
    await Promise.all([success.started, failure.started]);
    const commit = async () => {
      success.release();
      await until(() => loads.get(a) === first, 'first sibling to commit');
    };
    const disconnect = async () => {
      failure.release('disconnect');
      await until(() => navigationEvents(b, 'navigationFailed').length, 'second sibling to fail');
    };
    const urls = async () => (await tree()).children.map(f => f.url);
    if (name === 'siblings forward while pending') {
      await commit();
      await classic('forward');
      assert.deepEqual(await urls(), [next, last]);
      await disconnect();
    } else {
      if (name === 'siblings commit first') { await commit(); await disconnect(); }
      else { await disconnect(); await commit(); }
      assert.deepEqual(await urls(), [first, last]);
      await classic('forward');
    }
    gates.delete(other);
    assert.deepEqual(await urls(), [next, last]);
    await assert.rejects(travel(1), /no such history entry/);
    await travel(-2);
    await until(() => loads.get(a) === first && loads.get(b) === other, 'both siblings on retry');
    assert.deepEqual(await urls(), [first, other]);
    return;
  }

  if (name === 'srcdoc superseded') {
    const text = `<script>document.write('<img src="/slow-inline?' + Math.random() + '">')</script>`;
    await navigate(context, inline(near, '<iframe id=a srcdoc="' + text.replaceAll('"', '&quot;') + '"></iframe>'));
    const frame = (await tree()).children[0].context;
    await navigate(frame, next);
    const gate = hold(near + '/slow-inline');
    await Promise.all([
      assert.rejects(classic('back'), /unknown error/),
      gate.started.then(() => evaluate(context, "a.srcdoc = '<p>new document</p>'"))
    ]);
    gate.release();
    return;
  }
  await navigate(context, top ? first : inline(near, '<iframe src="' + first + '"></iframe>'));
  const frame = top ? context : (await tree()).children[0].context;
  const outgoing = (name === 'reverse headers' || name === 'late refresh') && hold(next);
  if (outgoing) {
    // An iframe src mutation has a document and a history step before
    // headers arrive. Delay its commit until Back is already in flight.
    await evaluate(context, 'document.querySelector("iframe").src=' + JSON.stringify(next));
    await outgoing.started;
  } else if (slow) {
    await send('browsingContext.navigate', {context: frame, url: next, wait: 'interactive'});
    await slow.started;
  } else await navigate(frame, next);
  const current = async () => (top ? await tree() : (await tree()).children[0]).url;

  if (name.startsWith('script before headers')) {
    const last = inline(near, name + ' C');
    const outgoing = hold(last);
    await evaluate(context, 'document.querySelector("iframe").src=' + JSON.stringify(last));
    await outgoing.started;
    const pending = hold(next), replacement = hold(first);
    events.length = 0;
    await travel(-1);
    await pending.started;
    await evaluate(context, 'history.back()');
    await replacement.started;
    assert.ok(navigationEvents(frame, 'navigationAborted').some(e => e.url === next));
    const fail = name.endsWith('failure');
    replacement.release(fail ? 'disconnect' : undefined);
    if (fail) {
      await until(() => navigationEvents(frame, 'navigationFailed').some(e => e.url === first), 'A to fail');
      await assert.rejects(travel(1), /no such history entry/);
      outgoing.release();
      await until(() => loads.get(frame) === last, 'C to finish');
    } else {
      await until(() => loads.get(frame) === first, 'A to load before C');
      assert.equal(await current(), first);
      outgoing.release();
    }
    pending.release();
    await classic(fail ? 'back' : 'forward');
    assert.equal(await current(), next);
    return;
  }

  if (name.startsWith('consecutive ') || name.startsWith('reverse halfway ')) {
    const consecutive = name.startsWith('consecutive ');
    const forward = name.endsWith('forward');
    const script = name.includes('script');
    const direction = forward ? 1 : -1;
    const last = inline(near, name + ' C');
    await navigate(frame, last);
    if (forward) {
      await classic('back');
      await classic('back');
    }
    const displayed = forward ? first : last;
    const end = forward ? last : first;
    assert.equal(await current(), displayed);
    const pending = hold(consecutive ? next : end);
    const failing = hold(consecutive ? end : next);
    events.length = 0;
    if (script) {
      await Promise.all([
        assert.rejects(classic(forward ? 'forward' : 'back'), /unknown error/),
        pending.started.then(() => evaluate(context, forward ? 'history.forward()' : 'history.back()'))
      ]);
    } else {
      await travel(consecutive ? direction : 2 * direction);
      await pending.started;
      await travel(consecutive ? direction : -direction);
    }
    await failing.started;
    failing.release('disconnect');
    await until(() => navigationEvents(frame, 'navigationFailed').length, 'replacement failure');
    pending.release();
    gates.delete(end);
    gates.delete(next);
    assert.equal(await current(), displayed);
    assert.equal(navigationEvents(frame, 'navigationAborted').length, 1);
    if (!forward) await assert.rejects(travel(1), /no such history entry/);
    for (const url of [next, end]) {
      await classic(forward ? 'forward' : 'back');
      assert.equal(await current(), url);
    }
    return;
  }

  if (name === 'beforeunload push') {
    const last = inline(near, name + ' C');
    await navigate(frame, last);
    loads.delete(frame);
    await travel(-2);
    await until(() => loads.get(frame) === first, 'return to A');
    await evaluate(frame, `addEventListener('beforeunload', () =>
      history.pushState({}, '', '#kept'), {once:true})`);
    await assert.rejects(travel(2), /unknown error/);
    assert.equal(await current(), first + '#kept');
    await assert.rejects(travel(1), /no such history entry/);
    await classic('back');
    assert.equal(await current(), first);
    return;
  }

  if (name === 'dismiss' || name === 'CSP') {
    if (name === 'dismiss') {
      await evaluate(frame, "addEventListener('beforeunload', e => e.preventDefault(), {once:true})");
      await send('input.performActions', {context: frame, actions: [{type: 'key', id: 'activation',
        actions: [{type: 'keyDown', value: 'a'}, {type: 'keyUp', value: 'a'}]}]});
      await assert.rejects(travel(-1), /unknown error/);
    } else {
      await evaluate(context, `const meta = document.createElement('meta');
        meta.httpEquiv='Content-Security-Policy'; meta.content="frame-src 'self'"; document.head.append(meta)`);
      await assert.rejects(classic('back'), /ERR_BLOCKED_BY_CSP/);
    }
    assert.equal(await current(), next);
    await assert.rejects(travel(1), /no such history entry/);
    if (name === 'CSP') await assert.rejects(travel(-1), /unknown error/);
    else {
      await classic('back');
      assert.equal(await current(), first);
      await classic('forward');
      assert.equal(await current(), next);
    }
    return;
  }

  const gate = hold(name === 'eager' ? near + '/slow-eager' : first);
  loads.delete(frame);
  domReady.delete(frame);
  if (refresh || name === 'late refresh') {
    events.length = 0;
    await travel(-1);
    await gate.started;
    if (outgoing) outgoing.release('refresh');
    else slow.release();
    await until(() => navigationEvents(frame, 'load').some(e => e.url === next), 'outgoing load');
    assert.equal(await current(), next);
    assert.deepEqual(navigationEvents(frame, 'navigationStarted').map(e => e.url), [first]);
    gate.release();
    await until(() => loads.get(frame) === first, 'Back to finish');
    assert.ok(!requests.includes(near + (outgoing ? '/unexpected-header' : '/unexpected-self')));
    if (outgoing) {
      gates.delete(next);
      await classic('forward');
      assert.equal(await current(), next);
    }
    return;
  }
  if (name.startsWith('reverse')) {
    events.length = 0;
    if (name === 'reverse script') {
      await Promise.all([
        assert.rejects(classic('back'), /unknown error/),
        gate.started.then(async () => {
          await evaluate(context, 'history.forward()');
          await until(() => navigationEvents(frame, 'navigationAborted').length, 'script reversal');
        })
      ]);
    } else {
      await travel(-1);
      await gate.started;
      if (slow || outgoing) {
        (slow || outgoing).release();
        await until(() => loads.get(frame) === next, 'outgoing document to load');
        if (outgoing) {
          const [commit] = navigationEvents(frame, 'navigationCommitted');
          assert.equal(commit.url, next);
          assert.notEqual(commit.navigation, navigationEvents(frame, 'navigationStarted')[0].navigation);
        }
      }
      await travel(1);
    }
    gate.release();
    assert.equal(await current(), next);
    checkAborted(frame, first);
    await classic('back');
    assert.equal(await current(), first);
    await classic('forward');
    assert.equal(await current(), next);
    return;
  }
  events.length = 0;
  const back = classic('back');
  if (name === 'eager' || name === 'none') {
    await gate.started;
    await back;
    assert.ok(!loads.has(frame));
    assert.equal(await current(), name === 'none' ? next : first);
    if (name === 'eager') assert.equal(domReady.get(frame), first);
    gate.release();
    await until(() => loads.get(frame) === first, 'eventual load');
    return;
  }
  const failure = assert.rejects(back, /unknown error/);
  await gate.started;
  if (name === 'detached') await evaluate(context, 'document.querySelector("iframe").remove()');
  if (name === 'superseded') await travel(1);
  if (name === 'failed') gate.release('disconnect');
  if (name === 'partial' || name === 'headers only') {
    gate.release(name);
    await until(() => navigationEvents(frame, 'navigationCommitted').some(e => e.url === first),
      'response headers to commit');
    gate.abort();
  }
  await failure;
  if (name === 'failed') {
    gates.delete(first);
    assert.equal(await current(), next);
    await assert.rejects(travel(1), /no such history entry/);
    await classic('back');
    assert.equal(await current(), first);
  }
}

function releaseAll() {
  for (const gate of gates.values()) { gate.response.resolve(); gate.body.resolve(); }
  gates.clear();
}

async function start(...args) {
  child = spawn(process.argv[2], ['--port=0', ...args], {stdio: ['ignore', 'ignore', 'pipe']});
  for await (const chunk of child.stderr) {
    const match = /WebDriver listening on .*:(\d+)/.exec(chunk);
    if (match) { endpoint = 'http://127.0.0.1:' + match[1]; break; }
  }
  session = '';
  await connect('normal');
}

async function cachedHistory() {
  const context = (await send('browsingContext.getTree', {})).contexts[0].context;
  const a = near + '/cached-a', b = near + '/cached-b';
  const evaluate = expression => send('script.evaluate', {target: {context}, expression, awaitPromise: false});
  for (const url of [a, b]) {
    await send('browsingContext.navigate', {context, url, wait: 'complete'});
    await evaluate('window.saved = location.href');
  }
  events.length = 0;
  for (const [delta, url] of [[-1, a], [1, b]]) {
    loads.delete(context);
    await send('browsingContext.traverseHistory', {context, delta});
    await until(() => loads.get(context) === url, 'cached traversal to ' + url);
    // A network or HTTP cache hit would give us a fresh global.
    assert.equal((await evaluate('window.saved')).result.value, url);
  }
  assert.deepEqual(navigationEvents(context, 'navigationFailed'), []);
  assert.deepEqual(navigationEvents(context, 'navigationAborted'), []);
  const starts = navigationEvents(context, 'navigationStarted');
  assert.deepEqual(starts.map(e => e.url), [a, b]);
  assert.ok(starts.every(e => e.navigation));
  for (const method of ['navigationCommitted', 'load']) {
    assert.deepEqual(navigationEvents(context, method).map(e => [e.url, e.navigation]),
      starts.map(e => [e.url, e.navigation]));
  }
}

try {
  await start();
  for (const protocol of ['Classic', 'BiDi']) {
    for (const origin of [near, far]) {
      const cases = ['simple', 'nested', 'fragment', 'blank', 'insert', 'pending',
        ...(protocol === 'Classic' ? ['selected', 'slow-back', 'slow-forward'] : ['two', 'mixed', 'bounds'])];
      if (origin === near) cases.push('srcdoc');
      for (const scenario of cases) {
        const name = [protocol, origin === near ? 'same' : 'cross', scenario].join(' ');
        const context = protocol === 'BiDi' ? (await send('browsingContext.create', {type: 'tab'})).context :
          (await send('browsingContext.getTree', {})).contexts[0].context;
        try { await run(context, protocol, origin, scenario); console.log('PASS', name); }
        catch (e) { console.error('FAIL', name, e.message); process.exitCode = 1; }
        finally { releaseAll(); if (protocol === 'BiDi') await send('browsingContext.close', {context}); }
      }
    }
  }
  for (const name of ['reverse child', 'reverse top', 'reverse loading', 'reverse headers', 'reverse script',
    'deferred refresh', 'outgoing refresh', 'late refresh',
    'consecutive back', 'consecutive forward', 'reverse halfway back', 'reverse halfway forward',
    'consecutive script back', 'consecutive script forward',
    'script before headers', 'script before headers failure',
    'restore siblings', 'restore siblings failure',
    'restore child', 'restore child script', 'restore child fragment',
    'siblings commit first', 'siblings fail first',
    'siblings forward while pending', 'srcdoc superseded',
    'headers only', 'partial', 'failed', 'detached', 'superseded', 'CSP', 'dismiss', 'beforeunload push', 'eager', 'none']) {
    if (name === 'eager' || name === 'none') {
      socket.close();
      await classic('', {}, 'DELETE');
      session = '';
      await connect(name);
    }
    try { await exercise(name); console.log('PASS', name); }
    catch (e) { console.error('FAIL', name, e.stack); process.exitCode = 1; }
    finally { releaseAll(); }
  }
  socket.close();
  child.kill();
  await start('--enable-back-forward-cache');
  try { await cachedHistory(); console.log('PASS BiDi cached back and forward'); }
  catch (e) { console.error('FAIL BiDi cached back and forward', e.stack); process.exitCode = 1; }
} finally {
  socket?.close();
  child?.kill();
  server.closeAllConnections();
  server.close();
  clearTimeout(guard);
}
