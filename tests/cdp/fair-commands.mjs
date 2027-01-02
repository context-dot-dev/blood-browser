// node tests/cdp/fair-commands.mjs BLOOD CHROME_HEADLESS_SHELL [rounds]
// Different task sources can race. Compare the order promised within
// each source, including the checkpoint, not one lucky interleaving.
import {chromium} from 'playwright-core';
import assert from 'node:assert/strict';
import {setTimeout as delay} from 'node:timers/promises';

const [, , blood, shell, rounds='4'] = process.argv;
const seq = (n, tag) => Array.from({length:n}, (_, i) => tag + i);
async function exercise(browser, dialog) {
  const page = await browser.newPage();
  const c = await page.context().newCDPSession(page);
  try {
    await page.setContent('<input autofocus>');
    if (dialog) {
      page.once('dialog', d => d.dismiss());
      await page.evaluate(() => alert('before'));
    }
    await page.evaluate(() => {
      const events = window.events = [];
      const record = s => {
        events.push(s);
        Promise.resolve().then(() => events.push(s + '.then')).then(() => events.push(s + '.end'));
      };
      const spin = ms => { const end = performance.now() + ms; while (performance.now() < end) {} };
      const chan = new MessageChannel();
      let port = 0, timer = 0, frame = 0;
      chan.port1.onmessage = () => {
        record('p' + port);
        spin(1);
        if (++port < 64) chan.port2.postMessage(port);
      };
      function tick() {
        record('t' + timer);
        if (++timer < 8) setTimeout(tick, 0);
      }
      function paint() {
        record('f' + frame);
        if (++frame < 4) requestAnimationFrame(paint);
      }
      window.command = i => {
        if (!i) {
          chan.port2.postMessage(0);
          setTimeout(tick, 0);
          requestAnimationFrame(paint);
        }
        record('c' + i);
        spin(i ? 0.6 : 12);
      };
      document.addEventListener('keydown', e => record('k' + e.key));
    });
    const send = expression => c.send('Runtime.evaluate', {expression, returnByValue:true});
    const answers = await Promise.all(seq(160, '').map(i => send('command(' + i + ')')));
    assert(!answers.some(a => a.exceptionDetails));
    for (const key of ['a','b','c']) {
      await c.send('Input.dispatchKeyEvent', {type:'keyDown', key});
      const {result} = await send('events.includes("k' + key + '.end")');
      assert.equal(result.value, true);
      await c.send('Input.dispatchKeyEvent', {type:'keyUp', key});
    }
    await page.waitForFunction(() => ['p63','f3','t7'].every(s => events.includes(s + '.end')));
    const log = await page.evaluate(() => events);
    const turns = [];
    for (let i=0; i<log.length; i+=3) {
      const s=log[i];
      assert.deepEqual(log.slice(i,i+3),[s,s+'.then',s+'.end']);
      turns.push(s);
    }
    const order = ['c','p','t','f','k'].map(tag => turns.filter(s => s.startsWith(tag)));
    assert.deepEqual(order,[seq(160,'c'),seq(64,'p'),seq(8,'t'),seq(4,'f'),['ka','kb','kc']]);
    // The port queue stays runnable from command 0 until p63.
    const race = turns.slice(0,turns.indexOf('p63')).map(s => s[0]).join('');
    const longest = tag => Math.max(0,...(race.match(new RegExp(tag+'+','g')) || []).map(x => x.length));
    return {order, commands:longest('c')};
  } finally { await page.close(); }
}

// More than a typical Unix socket buffer. Send during the first task.
// There is no ordering guarantee between racing sources, so allow for
// missed windows on slow machines, but not a systematic extra turn.
async function split(browser) {
  const page = await browser.newPage();
  const c = await page.context().newCDPSession(page);
  const hits = [];
  try {
    for (let i=0; i<5; i++) {
      await page.evaluate(() => {
        window.seen = '';
        const channel = new MessageChannel();
        channel.port1.onmessage = () => {
          seen += 'p';
          Promise.resolve().then(() => seen += 'm');
          const end = performance.now() + 40;
          while (performance.now() < end) {}
        };
        channel.port2.postMessage(0);
        channel.port2.postMessage(1);
      });
      await delay(6);
      const r = await c.send('Runtime.evaluate', {expression:'/*' + 'x'.repeat(512 * 1024) + '*/seen'});
      assert(['', 'pm', 'pmpm'].includes(r.result.value), 'command interrupted a checkpoint');
      hits.push(r.result.value);
      await page.waitForFunction(() => seen === 'pmpm');
    }
    return hits;
  } finally { await page.close(); }
}

let expected;
for (const executablePath of [shell, blood]) {
  const browser=await chromium.launch({executablePath});
  try {
    const hits = await split(browser);
    console.log(executablePath, 'split', hits);
    if(executablePath===blood) assert(hits.includes('pm'), 'split commands always missed the boundary');
    for(let i=0;i<+rounds;i++){
      const {order,...runs}=await exercise(browser,i%2===1);
      expected ??= order;
      assert.deepEqual(order,expected);
      console.log(executablePath,i,runs);
      if(executablePath===blood) assert(runs.commands<=8, 'ready page work was starved');
    }
  } finally { await browser.close(); }
}
