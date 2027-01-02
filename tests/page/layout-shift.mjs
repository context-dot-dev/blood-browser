// node tests/page/layout-shift.mjs out/blood-browser
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

function run(script, probe, initialHeight = 0) {
  const html = `<!doctype html><body style="margin:0">
    <div id="spacer" style="height:${initialHeight}px"></div>
    <div id="box" style="width:200px;height:100px;background:red"></div>
    <script>
      const type = 'layout-shift', entries = [];
      const spacer = document.querySelector('#spacer'), box = document.querySelector('#box');
      const frame = () => new Promise(requestAnimationFrame);
      function observe(options) {
        new PerformanceObserver(list => entries.push(...list.getEntriesByType(type))).observe(options);
      }
      addEventListener('load', async () => {
        ${script}
      });
    </script>`;
  return JSON.parse(execFileSync(process.argv[2], ['eval', '--html', html,
    '--viewport', '800x600', '--script', probe], {encoding:'utf8', timeout:8000}));
}

// The affected area is 200px wide. Normalize distance by the longer viewport edge.
const score = (height, distance) => (200 * height) / (800 * 600) * (distance / 800);

// A late observer must see the first shift even if nobody was listening then.
for (const late of [false, true]) {
  const result = run(`
    if (!${late}) observe({entryTypes:[type]});
    await frame();
    await frame();
    spacer.style.height = '50px';
    await frame();
    await frame();
    if (${late}) observe({type, buffered:true});
    spacer.style.height = '150px';
    await frame();
  `, `({
    supported: PerformanceObserver.supportedEntryTypes.includes(type),
    exposed: performance.getEntriesByType(type).length,
    shifts: entries.map(e => {
      const s = e.sources[0];
      const rect = r => [r.x, r.y, r.width, r.height];
      return {
        valid: e instanceof LayoutShift && e instanceof PerformanceEntry && e.entryType === type &&
          e.name === '' && e.duration === 0 && e.startTime > 0,
        source: Object.isFrozen(e.sources) && e.sources.length === 1 &&
          s instanceof LayoutShiftAttribution && s.node === box &&
          s.previousRect instanceof DOMRectReadOnly && s.currentRect instanceof DOMRectReadOnly &&
          e.toJSON().sources[0] === s && e.toJSON().value === e.value &&
          !('node' in s.toJSON()) && s.toJSON().previousRect === s.previousRect,
        before: rect(s.previousRect), after: rect(s.currentRect),
        value: e.value, recent: e.hadRecentInput, input: e.lastInputTime
      };
    })
  })`);
  assert.equal(result.supported, true, 'layout-shift in supportedEntryTypes');
  assert.equal(result.exposed, 0);
  // Overlap counts once: 150px of affected height on the first shift, 200px on the second.
  assert.deepEqual(result.shifts, [
    {valid:true, source:true, before:[0,0,200,100], after:[0,50,200,100],
      value:score(150, 50), recent:false, input:0},
    {valid:true, source:true, before:[0,50,200,100], after:[0,150,200,100],
      value:score(200, 100), recent:false, input:0},
  ], late ? 'buffered' : 'live');
}

// Two siblings shift together. Ignore the child moving with its parent and clip
// the second box at the bottom of the viewport. The union spans y=375 to y=600.
const adjacent = run(`
  const next = box.cloneNode();
  next.id = 'next';
  document.body.append(next);
  box.innerHTML = '<div style="width:50px;height:30px;background:blue"></div>';
  observe({type});
  await frame();
  await frame();
  spacer.style.height = '425px';
  await frame();
`, `entries.map(e => ({
    sources: e.sources.map(s => [s.node.id, s.previousRect.height, s.currentRect.height]).sort(),
    value: e.value
  }))`, 375);
assert.deepEqual(adjacent, [{sources:[['box',100,100], ['next',100,75]], value:score(225, 50)}]);

// The score includes every displaced box, even though attribution is limited
// to the five largest. A late insertion itself is not an unstable node.
const insertion = run(`
  box.remove();
  for (let i = 1; i <= 6; ++i) {
    const item = document.createElement('div');
    item.style.cssText = 'width:' + i * 40 + 'px;height:20px;background:red';
    document.body.append(item);
  }
  observe({type});
  await frame();
  await frame();
  const banner = document.createElement('div');
  banner.style.cssText = 'height:20px;background:blue';
  document.body.prepend(banner);
  await frame();
`, 'entries.map(e => [e.sources.map(s => s.previousRect.width), e.value])');
assert.deepEqual(insertion, [[[240,200,160,120,80], (40 * (1+2+3+4+5+6+6) * 20) / (800 * 600) * (20 / 800)]]);

// Attribute a shift inside a shadow tree without exposing its internal nodes.
const shadow = run(`
  const host = document.createElement('div');
  box.replaceWith(host);
  const root = host.attachShadow({mode:'closed'});
  root.append(box);
  observe({type});
  await frame();
  await frame();
  box.style.position = 'relative';
  box.style.top = '30px';
  await frame();
`, 'entries.map(e => [e.sources.length, e.sources[0].node === null, e.sources[0].currentRect.y])');
assert.deepEqual(shadow, [[1,true,30]]);

assert.equal(run(`
  const far = document.createElement('div');
  far.style.cssText = 'position:absolute;top:1100px;width:100px;height:60px;background:blue';
  document.body.append(far);
  observe({type});
  await frame();
  await frame();
  // A synchronous layout read between two writes does not present an intermediate frame.
  spacer.style.height = '40px';
  box.getBoundingClientRect();
  spacer.style.height = '0px';
  box.style.width = '250px';
  far.style.top = '1000px';
  await frame();
  box.style.transform = 'translateY(50px)';
  await frame();
  const copy = box.cloneNode();
  copy.removeAttribute('id');
  document.body.append(copy);
  await frame();
  scrollTo(0, 40);
  await frame();
  window.finished = true;
`, 'window.finished && entries.length'), 0, 'initial layout, resize, offscreen motion, transform, insertion and scrolling');
console.log('layout-shift: live, buffered, attribution and stable layout passed');
