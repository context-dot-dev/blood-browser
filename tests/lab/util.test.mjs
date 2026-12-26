import assert from 'node:assert/strict';

import {filterRegex, jsLiteral, pairedSelection, run} from './util.mjs';
import {inertMarkup} from './markup.mjs';
import {shell} from './sh.mjs';
for (const [pattern, value, expected] of [['.*','x',true],['foo.*bar','fooZZbar',false],['foo|bar','bar',true],['^foo','foobar',true],['bar$','foobar',true]]) assert.equal(filterRegex(pattern).test(value), expected);
assert.deepEqual(Function(`return ${jsLiteral({quote:'\"', tag:'<x>'})}`)(), {quote:'\"', tag:'<x>'});
console.log('lab util filters and literals: ok');

const paired=pairedSelection('@paired');
for (const id of ['gen/site-shop/0-en-1280','gen/text/font-liberation-sans-13','gen/huge/log-page']) assert(paired.test(id),id);
for (const id of ['gen/site-shop/1-en-1280','gen/site-shopper/1-en-1280','gen/other']) assert.equal(paired.test(id), false, id);
assert(pairedSelection('^calendar-|^tabs-').test('calendar-one'));
assert(pairedSelection('^calendar-|^tabs-').test('tabs-two'));
assert(!pairedSelection('^calendar-|^tabs-').test('other'));

const children = new Set();
const spaced = await run('node',['-e','console.log(process.argv[1])','two words'],{children});
assert.equal(spaced.stdout.toString().trim(),'two words');
assert.equal(children.size,0);
const timed = await run('node',['-e','setTimeout(()=>{},10000)'],{timeout:20,children});
assert(timed.timedOut); assert.equal(children.size,0);
const failed = await shell('false; echo never',{env:{PATH:process.env.PATH}});
assert.notEqual(failed.code,0); assert.equal(failed.stdout.toString(),'');
const clean = await shell('printf "$HOME|$INHERITED"',{env:{HOME:'/clean',PATH:process.env.PATH}});
assert.equal(clean.stdout.toString(),'/clean|');
const shellTimed = await shell('sleep 10',{timeout:20,children,env:{PATH:process.env.PATH}});
assert(shellTimed.timedOut); assert.equal(children.size,0);

// Fixture markup keeps visible text while ignoring scripts and comments.
assert.equal(inertMarkup('<script>const marker = "<!--";</script><main>Visible</main><!-- end -->'), ' <main>Visible</main> ');
assert.equal(inertMarkup('<!-- <script>bad()</script> --><main>Visible</main>'), ' <main>Visible</main>');
assert.equal(inertMarkup('<script-custom>keep</script-custom><main>Visible</main>'), '<script-custom>keep</script-custom><main>Visible</main>');
assert.equal(inertMarkup('<SCRIPT data-note=">">const text = "😀";</SCRIPT attr="x"><main>Visible</main>'), ' <main>Visible</main>');
assert.equal(inertMarkup('<div data-note="<!--">Visible</div><!-- hidden -->'), '<div data-note="<!--">Visible</div> ');
assert.equal(inertMarkup('<script>ignored</script data-x=">"><main>Visible</main>'), ' <main>Visible</main>');
