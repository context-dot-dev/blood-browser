// node tests/cdp/style-metrics.mjs BIN (Node 22+)
import assert from 'node:assert/strict';
process.env.CHROME = process.argv[2];
const { Browser } = await import('../lab/cdp.mjs');

const browser = await Browser.launch();
try {
  const page = await browser.page({ width: 800, height: 600 });
  await page.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await page.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
  async function passes(name, expression, expected) {
    const before = await metrics();
    const value = await page.eval(expression);
    const after = await metrics();
    assert.equal(after.RecalcStyleCount - before.RecalcStyleCount, expected, name);
    assert.ok(after.RecalcStyleDuration > before.RecalcStyleDuration, name);
    return value;
  }

  await page.eval(`
    document.body.innerHTML = '<style>@container (min-width:200px){#box{width:50px}}</style>' +
      '<div id="parentBox" style="width:300px"><div id="box">text</div></div>';
    box.getBoundingClientRect().width`);
  // One ordinary restyle, then one pass using the measured font or container.
  await passes('font-size feedback', "box.style.fontSize = '2ch'; box.getBoundingClientRect().height", 2);
  assert.equal(await passes('container feedback', "parentBox.style.containerType = 'inline-size'; box.getBoundingClientRect().width", 2), 50);

  // Seek a paused animation: only its sample changes, not the document or sheets.
  await page.eval(`
    window.motion = box.animate({width:['10px','90px']}, 1000);
    motion.pause(); motion.currentTime = 0; box.getBoundingClientRect().width`);
  assert.equal(await passes('animation-only geometry', 'motion.currentTime = 250; box.getBoundingClientRect().width', 1), 30);
  const before = await metrics();
  await page.eval('box.getBoundingClientRect().width');
  assert.equal((await metrics()).RecalcStyleCount, before.RecalcStyleCount);
  console.log('Performance.getMetrics: font-size, container and animation passes counted once');
} finally { await browser.close(); }
