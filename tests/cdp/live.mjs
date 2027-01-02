// The live window: a person watches a script's tab, takes it over and gives it back.
//   node tests/cdp/live.mjs PATH_TO_BLOOD_BROWSER
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import puppeteer from 'puppeteer-core';
import { WebSocket } from 'ws';

const exe = resolve(process.argv[2]);
const running = [];
async function start(...args) {
  const child = spawn(exe, ['serve', '--cdp', '--port', '0', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
  running.push(child);
  let text = '';
  await new Promise((yes, no) => {
    child.stderr.on('data', (d) => {
      text += d;
      if (/DevTools listening on \S+\n/.test(text)) yes();
    });
    child.on('close', (code) => no(new Error(`exit ${code}: ${text}`)));
  });
  return new URL(text.match(/ws:\/\/\S+/)[0]).host;
}
const upgrade = (url, headers) =>
  new Promise((r) => {
    const w = new WebSocket(url, { headers });
    w.on('open', () => (w.close(), r(101)));
    w.on('unexpected-response', (_, res) => (r(res.statusCode), w.terminate()));
    w.on('error', () => {});
  });
const soon = (p, ms = 300) => Promise.race([p.then(() => 'done'), new Promise((r) => setTimeout(r, ms, 'waits'))]);

try {
  // Who gets in
  const host = await start('--live');
  const page = await fetch(`http://${host}/live`);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.match(await page.text(), /<title>Live window<\/title>/);
  assert.equal(await upgrade(`ws://${host}/devtools/browser`, { Origin: `http://${host}` }), 101);
  for (const Origin of ['http://evil.example', 'http://localhost:1', `https://${host}`, 'null'])
    assert.equal(await upgrade(`ws://${host}/devtools/browser`, { Origin }), 403, Origin);
  assert.equal(await upgrade(`ws://${host}/devtools/browser`, { Host: 'evil.example', Origin: 'http://evil.example' }), 403);

  const closed = await start();
  assert.equal((await fetch(`http://${closed}/live`)).status, 404);
  assert.equal(await upgrade(`ws://${closed}/devtools/browser`, { Origin: `http://${closed}` }), 403);

  const locked = await start('--live', '--token', 's3cret');
  assert.equal((await fetch(`http://${locked}/live`)).status, 200);
  assert.equal((await fetch(`http://${locked}/json/version`)).status, 401);
  assert.equal(await upgrade(`ws://${locked}/devtools/browser`, { Origin: `http://${locked}` }), 401);
  assert.equal(await upgrade(`ws://${locked}/devtools/browser?token=s3cret`, { Origin: `http://${locked}` }), 101);

  // A script and a person on one tab
  const script = await puppeteer.connect({ browserURL: `http://${host}` });
  const tab = await script.newPage();
  await tab.setContent('<title>Form</title><input id="a" autofocus><button onclick="document.title=a.value">Send</button>');
  const cdp = await tab.createCDPSession();
  const person = await puppeteer.connect({ browserURL: `http://${host}` });
  const theirs = (await Promise.all((await person.pages()).map(async (p) => [await p.title(), p]))).find(([t]) => t === 'Form')[1];
  let hand = await theirs.createCDPSession();
  const seen = async () => (await hand.send('Blood.liveTabs')).tabs.find((t) => t.title === 'Form');
  assert.deepEqual((({ person, held, calls, crashed }) => ({ person, held, calls, crashed }))(await seen()), { person: 'nobody', held: 0, calls: [], crashed: false });

  const call = cdp.send('Blood.waitForPerson', { message: 'Type the "code"' });
  assert.equal(await soon(call), 'waits');
  assert.deepEqual((await seen()).calls, ['Type the "code"']);
  await hand.send('Blood.takeOver');
  assert.equal((await seen()).person, 'you');
  const click = tab.click('button');
  assert.equal(await soon(click), 'waits');
  assert.equal(await tab.$eval('#a', (e) => e.value), '', 'reading goes on');
  assert.ok((await seen()).held > 0);
  await theirs.focus('#a');
  await theirs.keyboard.type('4821');
  await hand.send('Blood.giveBack');
  await call;
  await click;
  await tab.waitForFunction(() => document.title === '4821', { timeout: 3000 });
  await tab.evaluate(() => { document.title = 'Form'; });

  // A person who just leaves lets the script act, but has not answered its call.
  const again = cdp.send('Blood.waitForPerson');
  await hand.send('Blood.takeOver');
  const reload = tab.reload();
  assert.equal(await soon(reload), 'waits');
  await hand.detach();
  await reload;
  assert.equal(await soon(again), 'waits');
  await person.disconnect();
  const next = await puppeteer.connect({ browserURL: `http://${host}` });
  hand = await (await next.pages()).at(-1).createCDPSession();
  await hand.send('Blood.giveBack');
  await again;

  // Closing the tab ends a call.
  const last = cdp.send('Blood.waitForPerson').then(() => 'answered', () => 'ended');
  await soon(last, 50);
  await tab.close();
  assert.equal(await last, 'ended');
  await next.disconnect();
  await script.disconnect();
  console.log('live window: passed');
} finally {
  for (const child of running) child.kill();
}
