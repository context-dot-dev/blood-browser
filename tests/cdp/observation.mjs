// node tests/cdp/observation.mjs BIN
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

const site = createServer((req, res) => {
  if (req.url === '/')
    return res.end(`<button id="go">go</button><p id="one"></p>
    <p id="two"></p><p id="literal"></p><p id="later"></p>
    <script>
    document.querySelector('button').onclick = () => {
      setTimeout(async () => {
        const row = await (await fetch('/one')).json();
        window.saved = row.label;
        document.querySelector('#one').textContent = row.label;
        document.querySelector('#literal').textContent = 'identical';
      }, 1);
    };
    </script>`);
  setTimeout(
    () => res.end(req.url === '/one' ? '{"label":"identical"}' : 'second'),
    req.url === '/one' ? 100 : 1,
  );
});
await new Promise((r) => site.listen(0, '127.0.0.1', r));
const browser = await chromium.launch({ executablePath: resolve(process.argv[2]) });
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:' + site.address().port);
  const c = await page.context().newCDPSession(page);
  const send = (method, params) => c.send('Blood.' + method, params);
  const act = async (action, expression) => {
    const r = await send('evaluate', { action, expression });
    assert.equal(r.exceptionDetails, undefined, JSON.stringify(r));
  };
  await send('begin');
  await act(1, "document.querySelector('button').click()");
  await act(2, "void fetch('/two').then(r=>r.text()).then(v=>document.querySelector('#two').textContent=v)");
  await page.waitForFunction(() => document.querySelector('#two').textContent === 'second', null, {
    timeout: 5000,
  });
  const a = await send('drain');
  await page.waitForFunction(() => document.querySelector('#one').textContent === 'identical', null, {
    timeout: 5000,
  });
  await act(3, "void (document.querySelector('#later').textContent=window.saved)");
  await page.evaluate(() => document.body.setAttribute('data-ready', 'yes'));
  const b = await send('end');
  const events = [...a.entries, ...b.entries];
  console.log(JSON.stringify(events));
  assert.equal(a.truncated || b.truncated, false);
  const write = (target) => events.find((e) => e.kind === 'insert' && e.target === target);
  for (const [target, action] of [
    ['one', 1],
    ['two', 2],
  ]) {
    const req = events.find((e) => e.kind === 'request' && e.url.endsWith('/' + target));
    assert.equal(req.action, action);
    assert.equal(write(target).action, action);
    assert.equal(write(target).response, req.id);
    assert.equal(write(target).valueResponse, req.id);
  }
  assert.equal(write('literal').valueResponse, '0');
  assert.equal(write('later').valueResponse, write('one').valueResponse);
  assert.equal(write('later').action, 3);
  assert.equal(write('later').response, '0');
  assert.equal(events.find((e) => e.name === 'data-ready').action, 0);
  await send('begin');
  await act(4, "void (document.querySelector('#later').textContent=window.saved)");
  const { entries } = await send('drain');
  assert.equal(entries.find((e) => e.kind === 'insert').valueResponse, '0');
  assert.deepEqual((await send('drain')).entries, []);
  await act(5, "for(let i=0;i<520;i++)document.body.setAttribute('data-i',i)");
  assert.equal((await send('end')).truncated, true);
} finally {
  site.close();
  await browser.close();
}
