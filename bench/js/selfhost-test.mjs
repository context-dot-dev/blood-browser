// The iteration built-ins from internal text against the natives and node: `node bench/js/selfhost-test.mjs jsbench`.
// jsbench runs each case with the tier off, where the natives answer, and on, and compares the two.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Every run enters over a poisoned stack: see poison_entry in tier_driver.blood.
process.env.BLOOD_JS_TIER = (process.env.BLOOD_JS_TIER ?? '') + ' poison=1';

const methods = ['forEach', 'map', 'filter', 'some', 'every', 'find', 'findIndex', 'findLast', 'findLastIndex', 'reduce', 'reduceRight', 'flatMap'];
// Everything a callback sees and everything that comes out, as text. `make` gives a fresh receiver, `act` is
// what the callback does besides; each runs often enough to be compiled.
const show = `const show = (v) => typeof v === 'string' ? JSON.stringify(v) : Object.is(v, -0) ? '-0' : Array.isArray(v) ? '[' + Array.from({ length: v.length }, (_, i) => i in v ? show(v[i]) : '').join() + ']' : typeof v === 'function' ? 'function' : typeof v === 'object' && v ? Object.prototype.toString.call(v) + JSON.stringify(v) : String(v);`;
const receivers = {
  ints: '[3, 1, 2, 5, 4]', empty: '[]', one: '[7]', holes: '[1, , 3, , 5]', doubles: '[1.5, -0, NaN, 2]', strings: "['a', 'b', '']",
  long: 'Array.from({ length: 300 }, (_, i) => i)', nested: '[[1, 2], 3, [4, [5]], [, 6]]',
  inherited: '(() => { const a = [1, , 3]; Object.setPrototypeOf(a, { __proto__: Array.prototype, 1: 9 }); return a; })()',
  getter: "(() => { const a = [1, 2, 3]; Object.defineProperty(a, 1, { get() { log.push('get'); return 8; } }); return a; })()",
  like: "({ length: 3, 0: 'x', 2: 'z' })", odd: "({ length: '2.9', 0: 1, 1: 2 })", negative: '({ length: -4, 0: 1 })', text: "'hey'", number: '5',
  typed: 'new Uint8Array([4, 0, 9])', sparse: '(() => { const a = [1, 2]; a[5000] = 3; return a; })()', frozen: 'Object.freeze([1, 2, 3])',
  proxy: "new Proxy([1, , 3], { get(t, k, r) { log.push('get ' + String(k)); return Reflect.get(t, k, r); }, has(t, k) { log.push('has ' + String(k)); return k in t; } })",
  species: "(() => { const a = [1, 2, 3]; a.constructor = { [Symbol.species]: function (n) { log.push('new ' + n); this.n = n; } }; return a; })()",
  subclass: '(() => { class A extends Array {} return A.from([1, 2, 3]); })()',
  arguments: '(function () { return arguments; })(1, 2, 3)',
};
const acts = {
  none: '', shrink: 'if (n === 1 && Array.isArray(o)) o.length = 2;', grow: 'if (n < 3 && Array.isArray(o) && !Object.isFrozen(o)) o.push(10 + n);',
  remove: 'if (n === 0 && !Object.isFrozen(o)) try { delete o[1]; } catch (e) { log.push(e.name); }',
  replace: "if (n === 0 && !Object.isFrozen(o) && typeof o === 'object') try { Object.defineProperty(o, 1, { get() { log.push('late'); return 6; }, configurable: true }); } catch (e) { log.push(e.name); }",
  throw: "if (n === 2) throw new RangeError('stop');",
};
const cases = [];
for (const m of methods) for (const [r, make] of Object.entries(receivers)) for (const [k, act] of Object.entries(acts)) {
  const calls = /^reduce/.test(m) ? [['f'], ['f', '100']] : [['f'], ['f', '{ t: 1 }']];
  for (const args of calls) cases.push([`${m} ${r} ${k} ${args.length}`, `
    const f = function (...xs) { const o = xs[xs.length - 1]; log.push(show(xs.slice(0, -1)) + (this === undefined ? '' : show(this))); ${act} n++;
      return ${/^reduce/.test(m) ? 'show(xs[0]).length + n' : m === 'map' ? '-n' : m === 'flatMap' ? '[n, , [n]]' : m === 'forEach' ? 'n' : 'n % 3 === 1 && show(xs[0]) === "q"' }; };
    try { log.push(show(Array.prototype.${m}.call(${make}, ${args.join(', ')}))); } catch (e) { log.push(e.name + (e instanceof RangeError ? e.message : '')); }`]);
}
const extra = {
  collections: `const m = new Map([[1, 'a'], ['k', 2], [NaN, -0], [undefined, null]]), s = new Set([3, 'x', 1.5]); for (let r = 0; r < 4; r++) { m.forEach((v, k, o) => log.push(show(k) + show(v) + (o === m))); s.forEach(function (v, k, o) { log.push(show(v) + show(k) + (o === s) + this.q); }, { q: r }); }
    new Map().forEach(() => log.push('never')); const w = new Map(Array.from({ length: 80 }, (_, i) => [i, i])); let seen = 0; w.forEach((v, k) => { seen++; w.delete(k + 1); if (k === 4) for (let i = 200; i < 420; i++) w.set(i, i); if (k === 210) { w.delete(4); w.set(4, 'again'); } }); log.push(seen, w.size);
    const c = new Set([1, 2, 3]); let n2 = 0; c.forEach((v) => { if (n2++ < 6) { c.delete(v); c.add(v); } }); log.push(n2, [...c].join()); const e = new Map([[1, 1], [2, 2]]); e.forEach((v, k) => { log.push(k); if (k === 1) { e.clear(); e.set(9, 9); } });
    for (const P of [Map, Set]) for (const [t, f] of [[{}, () => 1], [new (P === Map ? Set : Map)(), () => 1], [new P(), 5]]) try { P.prototype.forEach.call(t, f); } catch (x) { log.push(x.name); } log.push(String(Map.prototype.forEach), Set.prototype.forEach.length, Map.prototype.forEach === Set.prototype.forEach);`,
  presence: `const h = [1, , undefined, 4]; for (const k of [0, 1, 2, 3, 4, -1, 1.5, '0', 'length', 'map']) log.push(k in h); const f = Object.freeze([1, 2]); log.push(1 in f, 2 in f); for (let i = 0; i < 30; i++) if (!(i % 4 in h) !== (i % 4 === 1)) log.push('bad' + i);`,
  species2: `class A extends Array { } const plain = [1, 2, 3]; for (let i = 0; i < 9; i++) { log.push(plain.map((x) => x + i).join(), [].map((x) => x).length, plain.filter((x) => x > i).length); } const d = Object.getOwnPropertyDescriptor(Array, Symbol.species); Object.defineProperty(Array, Symbol.species, { get() { return A; }, configurable: true }); for (let i = 0; i < 5; i++) log.push(plain.map((x) => x) instanceof A); Object.defineProperty(Array, Symbol.species, d); for (let i = 0; i < 5; i++) log.push(plain.map((x) => x) instanceof A);
    const k = Array.prototype.constructor; Array.prototype.constructor = { [Symbol.species]: function () { this.own = 1; } }; for (let i = 0; i < 5; i++) log.push(plain.map((x) => x).own); Array.prototype.constructor = k; const own = [1]; own.constructor = undefined; log.push(own.map((x) => x).length);`,
  callable: `for (const m of ${JSON.stringify(methods)}) for (const f of [undefined, null, {}, 1, 'x']) try { [1, 2][m](f); } catch (e) { log.push(m + e.name); }`,
  nullish: `for (const m of ${JSON.stringify(methods)}) for (const v of [undefined, null]) try { Array.prototype[m].call(v, () => 1); } catch (e) { log.push(m + e.name); }`,
  shape: `for (const m of ${JSON.stringify(methods)}) { const f = Array.prototype[m]; const p = Object.getOwnPropertyDescriptor(Array.prototype, m);
    log.push(f.name, f.length, String(f), Object.getOwnPropertyNames(f).join(), 'prototype' in f, p.enumerable, p.writable, p.configurable, JSON.stringify(Object.getOwnPropertyDescriptor(f, 'length')), Object.getPrototypeOf(f) === Function.prototype);
    try { new f(() => 1); } catch (e) { log.push(e.name); } try { log.push(f.caller); } catch (e) { log.push(e.name); } try { class A extends f {} } catch (e) { log.push(e.name); } }`,
  other: `for (const f of [Boolean, String, function () { return this; }.bind(3), async (x) => x, function* () { yield 1; }, new Proxy((x) => x + 1, {}), (x) => (0, eval)('1 + ' + x)])
    log.push([0, 1, 2].map(f).length, [0, 1, 2].filter(f).length, [0, 1, 2].some(f), [0, 1, 2].findIndex(f), [0, 1].reduce(f, 1) === undefined);`,
  patched: `const c = Function.prototype.call, d = Object.defineProperty, h = Reflect.has; Function.prototype.call = () => { throw 1; }; Array.prototype.push = Array.prototype.push;
    const r = [1, 2, 3].map((x) => x * 2).filter((x) => x > 2); Function.prototype.call = c; log.push(r.length, r[0]);`,
  setter: `Object.defineProperty(Array.prototype, 1, { set() { log.push('set'); }, get() { return 'p'; }, configurable: true }); const r = [1, , 3].map((x) => x); const q = [4, 5, 6].filter(() => true); delete Array.prototype[1]; log.push(r.length, r[1], q[1], Object.keys(q).length);`,
  recursion: `const walk = (d) => d === 0 ? 1 : [1, 2].map(() => walk(d - 1)).reduce((a, b) => a + b, 0); log.push(walk(7));
    const deep = (d) => [d].map((x) => x === 0 ? 0 : 1 + deep(x - 1)[0]); log.push(deep(60)[0]); const over = () => [1].forEach(over); try { over(); } catch (e) { log.push(e.name); }`,
  caught: `for (let i = 0; i < 4; i++) try { [1, 2, 3].forEach((x) => { if (x === 2) throw x; log.push(x); }); } catch (e) { log.push('caught ' + e); } finally { log.push('done'); }`,
  big: `const o = { length: 4294967298, 4294967296: 'a' }; Object.defineProperty(o, 4294967297, { value: 'b' }); log.push(Array.prototype.findLast.call(o, (x) => x === 'a'), Array.prototype.findLastIndex.call(o, (x) => x === 'a'));
    try { Array.prototype.map.call(o, (x) => x); } catch (e) { log.push(e.name); }`,
  strict: `function sloppy() { return typeof this; } function tight() { 'use strict'; return typeof this; } log.push([1].map((0, eval)('(' + sloppy + ')')).join(), [1].map(tight).join(), [1].map(tight, 5).join());`,
  frames: `function named() { 'use strict'; return [1].map(function inner() { return new Error('x').stack; }); } const s = named()[0].split('\\n').slice(1).map((l) => l.trim().split(' ')[1]); log.push(s[0].endsWith('inner'), s.length > 1 && s[1].endsWith('named'), /map/.test(s.join()));
    const thrown = (() => { try { [].reduce((a) => a); } catch (e) { return e.stack; } })(); log.push(/reduce \\(/.test(thrown));`,
};
// Sorting: the pairs a comparator is asked about and what comes out, for lengths around every limit, for orders
// that make long runs and gallops, and for comparators that keep no order at all.
const orders = {
  random: '(i) => (i * 7919 + 13) % 1009', rising: '(i) => i', falling: '(i) => -i', equal: '() => 1', saw: '(i) => i % 37', blocks: '(i) => (i >> 5) % 3 * 1000 + i % 32',
  halves: '(i) => i < len / 2 ? i * 2 : (i - (len >> 1)) * 2 + 1', gallop: '(i) => i < len * 0.7 ? i + 500 : i - len',
};
const comparators = {
  plain: '(x, y) => x.k - y.k', greater: '(x, y) => x.k > y.k', constant: '() => 1', minus: '() => -1', nan: '() => NaN', text: '(x, y) => String(x.k - y.k)',
  keyed: '(x, y) => { const f = String.fromCharCode(107); return x[f] - y[f]; }', noise: '(() => { let z = 5; return () => (z = (z * 1103515245 + 12345) & 0x7fffffff) % 3 - 1; })()', coarse: '(x, y) => (x.k >> 4) - (y.k >> 4)', object: '(x, y) => ({ valueOf: () => y.k - x.k })',
};
for (const [o, order] of Object.entries(orders)) for (const [c, compare] of Object.entries(comparators)) for (const m of ['sort', 'toSorted']) {
  cases.push([`${m} ${o} ${c}`, `for (const len of [2, 3, 15, 16, 17, 63, 64, 65, 200, 700]) { const key = ${order}, a = Array.from({ length: len }, (_, i) => ({ k: key(i), i })); let h = 0, calls = 0; const cmp = ${compare};
    const r = a.${m}((x, y) => { calls++; h = (Math.imul(h, 31) + x.i * 1009 + y.i) | 0; return cmp(x, y); }); let g = 0; for (const x of r) g = (Math.imul(g, 33) + x.i) | 0; log.push(len + ':' + calls + ':' + h + ':' + g + (r === a)); }`]);
}
// How a method is called: the receiver, the arguments past the first, thisArg and new.target, with callbacks that
// the text runs itself and ones it hands back to the native. Each form is a site of its own in a function that gets
// compiled, once with the result used and once without, and other calls leave their values in its registers first.
const callbacks = {
  own: '(...x) => { log.push(show(x.slice(0, -1))); return x[0] > 1; }', self: 'function (...x) { log.push(show(this) + x.length); return 0; }', sloppy: '(0, eval)("(function () { return typeof this + arguments.length; })")',
  native: 'Number', bound: 'function (x) { log.push(show(this)); return this.b + x; }.bind({ b: 1 })', async: 'async (x) => x', generator: 'function* (x) { yield x; }',
  proxy: 'new Proxy((x) => x > 1, {})', none: 'undefined', text: '"no"', leaf: '(x, y) => x - y', gone: '((x) => { let r = x; for (const k of ["a", "b"]) r = String(r).toUpperCase() + k; return r; })',
};
const forms = {
  bare: 'f(cb)', two: 'f(cb, 7)', three: 'f(cb, 7, 8)', call: 'f.call(a, cb)', callThis: 'f.call(a, cb, q)', callMore: 'f.call(a, cb, q, 9)', callNone: 'f.call(undefined, cb)', callEmpty: 'f.call()', apply: 'f.apply(a, [cb, q])',
  applyNone: 'f.apply(null, [cb])', reflect: 'Reflect.apply(f, a, [cb, q, 1])', reflectNone: 'Reflect.apply(f, undefined, [cb])', bound: 'f.bind(a, cb)()', boundMore: 'f.bind(a)(cb, q)', boundNone: 'f.bind(undefined)(cb)',
  method: 'a[m](cb)', methodThis: 'a[m](cb, q)', other: '({ length: 2, 0: 5, 1: 4, m: f }).m(cb)', primitive: '"ba".m2(cb)', construct: 'new f(cb)', reflectNew: 'Reflect.construct(f, [cb])', newTarget: 'Reflect.construct(Object, [], f)',
};
const names = [...methods, 'sort', 'toSorted'], places = names.map((m) => ['Array', m]).concat([['Map', 'forEach'], ['Set', 'forEach']]);
for (const [on, m] of places) for (const [c, callback] of Object.entries(callbacks)) {
  const make = on === 'Array' ? 'Array.from({ length: 40 }, (_, i) => i < 3 ? 3 - i : 5)' : on === 'Map' ? 'new Map([[1, 2], [3, 4]])' : 'new Set([1, 2])';
  const shown = on === 'Array' ? 'show(Array.isArray(r) ? r.slice(0, 5) : r)' : 'show(r)';
  cases.push([`${on} ${m} ${c}`, `const m = '${m}', f = ${on}.prototype[m], q = { q: 1 }, cb = ${callback}; if (!('m2' in String.prototype)) Object.defineProperty(String.prototype, 'm2', { configurable: true, writable: true }); String.prototype.m2 = f;
    const keep = [9, 8, 7]; const id = (x) => x;
    ${Object.entries(forms).map(([k, call], i) => `const u${i} = (a) => { id(keep); keep.slice(0); id.call(keep, keep); return ${call}; }, d${i} = (a) => { keep.slice(0); id.call(keep, keep); ${call}; };`).join(' ')}
    for (const [k, u, d] of [${Object.keys(forms).map((k, i) => `['${k}', u${i}, d${i}]`).join()}]) for (let t = 0; t < 5; t++) {
      const a = ${make}; let r; const before = log.length; try { r = u(a); r = ${shown}; } catch (e) { r = 'threw ' + e.name; }
      let z = 'fine'; const b = ${make}; try { d(b); } catch (e) { z = 'threw ' + e.name; }
      const seen = log.splice(before).join(';'); let h = 0; for (let i = 0; i < seen.length; i++) h = (Math.imul(h, 31) + seen.charCodeAt(i)) | 0;
      log.push(k + ':' + r + '/' + z + '/' + h + '/' + keep.join('') + (${on === 'Array' ? 'show(a.slice(0, 4))' : '""'}));
    }`]);
}
// The same where a native up the stack has turned the tier off, by turns with where it hasn't, and with the method given
// up by the tier in between: a callback that leaves compiled code all the time does that under the default settings.
for (const [on, m] of places) cases.push([`${on} ${m} under a native`, `const f = ${on}.prototype.${m}, make = () => ${on === 'Array' ? 'Array.from({ length: 70 }, (_, i) => 70 - i)' : on === 'Map' ? 'new Map([[1, 2], [3, 4]])' : 'new Set([1, 2])'};
  const bad = (x, y) => { let r = 0; for (const k of ['a', 'b', 'c']) r += (k + x).toUpperCase().trim().length + parseInt('7', 10); return r - (y > 3 ? 90 : 20); };
  const all = (cb) => { const keep = make(), a = make(); keep.valueOf(); let out = []; const t = (g) => { try { const r = g(); out.push(show(Array.isArray(r) ? r.length + ':' + r.slice(0, 3) : typeof r === 'object' && r ? 1 : r)); } catch (e) { out.push(e.name); } };
    t(() => f(cb)); t(() => { f(cb); return 0; }); t(() => f.call(a, cb)); t(() => f.call(a, cb, 5, 6)); t(() => f.apply(undefined, [cb])); t(() => Reflect.apply(f, a, [cb, 1])); t(() => a.${m}(cb)); t(() => new f(cb)); t(() => f.bind(a, cb)()); return out.join() + (keep.size ?? keep.slice(0, 3)); };
  for (let i = 0; i < 4; i++) for (const cb of [Number, bad, (x) => x, bad.bind(null), 5]) { log.push(all(cb)); 'x'.replace(/x/, () => { log.push(all(cb)); return ''; }); JSON.parse('1', () => { log.push(all(cb)); }); }`]);
// The fuzzer's program (C5): a detached built-in must not find the object of the call before. Every text, and every way to
// hand the call back: no callback, a native, bound or async one, and for sort an array that is too short.
extra.detached = `const sort = [].sort, keep = [3, 1, 2]; function use(a) { return a.length; } function run() { use(keep); try { sort(); return 'sorted'; } catch (e) { return e.name; } } let r; for (let i = 0; i < 9; i++) r = run(); log.push(r + ' ' + keep.join());`;
for (const [on, m] of [...places, ['Array', 'slice'], ['Array', 'indexOf'], ['Array', 'includes'], ['Array', 'at']]) for (const [c, given] of Object.entries({ nothing: '', native: 'Number', bound: '((x) => x).bind(null)', async: 'async (x) => x', own: '(x, y) => x', wrong: '1' })) {
  cases.push([`detached ${on} ${m} ${c}`, `const f = ${on}.prototype.${m}, keep = ${on === 'Array' ? '[3, 1, 2]' : on === 'Map' ? 'new Map([[1, 2]])' : 'new Set([1])'}; let ran = 0; function use(a) { return a.length ?? a.size; }
    function kept() { use(keep); try { return typeof f(${given}); } catch (e) { return e.name; } } function dropped() { use(keep); try { f(${given}); return 'ran'; } catch (e) { return e.name; } }
    let r, s; for (let i = 0; i < 90; i++) { r = kept(); s = dropped(); } log.push(r, s, [...keep].join());`]);
}
// Without a callback: what each asks of the receiver, in order, and what comes out, for odd receivers and arguments.
const values = ['', '0', '1', '-1', '-2', '2, 3', '1, -1', '-3, 9', '1.5', 'NaN', '-0', "'1'", 'undefined', 'undefined, 2', 'null', '{ valueOf() { log.push("v"); return 1; } }', '7', '1, undefined', '2147483647', '-2147483648', '3, 1', '4294967296'];
for (const m of ['slice', 'indexOf', 'includes', 'at']) for (const [r, make] of Object.entries(receivers)) {
  cases.push([`${m} ${r}`, `const args = [${values.map((v) => `() => [${v}]`).join()}]; for (const x of args) { n++; const o = ${make}; try { const r = Array.prototype.${m}.call(o, ...x()); log.push(show(r) + (r === o) + (Array.isArray(r) ? r.length + Object.keys(r).join('') : '')); } catch (e) { log.push(e.name); } }`]);
}
extra.search = `const same = ['ab', 'a' + String.fromCharCode(98)].map((x) => x), a = [1, 1.5, -0, NaN, 'ab', undefined, null, true, 10n, same, Symbol.iterator, , 'x']; const big = Array.from({ length: 90 }, (_, i) => i);
  for (const x of [0, -0, 1, 1.5, NaN, same[1], undefined, null, true, false, 10n, BigInt('10'), 11n, same, [], Symbol.iterator, 'y', '']) log.push(a.indexOf(x), a.includes(x)); log.push(big.indexOf(89), big.includes(90), big.slice().length, big.slice(80).join(), big.at(-1), big.at(90));
  const g = [1, 2, 3]; Object.defineProperty(g, 0, { get() { log.push('get'); g.length = 2; return 5; } }); log.push(g.indexOf(3), g.includes(undefined), show(g.slice()));`;
extra.spreads = `const a = [1, 2, 3], h = [1, , 3], e = []; const all = () => [show([...a, 4]), show([0, ...a, ...a]), show([...h]), show([...e]), show([...'a\u{1F600}b']), show([...new Set([1, 2])]), show(a.concat(4, [5, , 6], e)), show(a.concat(a)), show([].concat()), show(h.concat(h)), Math.max(...a, ...a), show([].concat('x', 1, null, [[2]]))].join(' ');
    log.push(all()); const P = Array.prototype, it = Object.getPrototypeOf([][Symbol.iterator]()), next = it.next, walk = P[Symbol.iterator];
    it.next = function () { const r = next.call(this); if (!r.done) r.value = -1; return r; }; log.push(all()); it.next = next;
    P[Symbol.iterator] = function* () { yield 'g'; yield this.length; }; log.push(all()); P[Symbol.iterator] = walk;
    P[Symbol.isConcatSpreadable] = false; log.push(show([1].concat([2])).length); delete P[Symbol.isConcatSpreadable]; const own = [1, 2]; own[Symbol.isConcatSpreadable] = false; log.push([].concat(own).length); const like = { length: 2, 0: 'q', [Symbol.isConcatSpreadable]: true }; log.push(show([1].concat(like)));
    P[1] = 'proto'; log.push(show([...h]), show(h.concat([7])), show(h.slice()), h.indexOf('proto'), h.includes('proto')); delete P[1]; class A extends Array {} log.push(A.from(a).concat([4]) instanceof A, A.from(a).slice(1) instanceof A, show([...A.from(a)]));
    const c = P.constructor; P.constructor = { [Symbol.species]: function (n) { this.n = n; } }; log.push(JSON.stringify(a.slice(1)), JSON.stringify(a.concat([9]))); P.constructor = c; const f = Object.freeze([1, 2]); log.push(show(f.slice()), show([...f]), show(f.concat(f)), Object.isFrozen(f.slice()));
    const grown = [...Array.from({ length: 40 }, (_, i) => i), 'end']; grown.push('more'); log.push(grown.length, grown[41], grown[40]); const three = (...x) => x.length; log.push(three(...a, ...e, ...a));`;
extra.sorting = `const f = (x, y) => x - y; const show2 = (a) => show(a) + a.length; for (const m of ['sort', 'toSorted']) {
    log.push(show2([3, , 1, undefined, 2][m]((x, y) => y - x)), show2([3, 1][m]()), show2([undefined, , undefined][m](() => 1)), show2([1.5, -0, 0, NaN][m]((x, y) => x < y ? -1 : 1)));
    for (const bad of [null, 1, {}, 'x']) try { [1, 2][m](bad); } catch (e) { log.push(e.name); } for (const t of [null, undefined]) try { [][m].call(t, () => 1); } catch (e) { log.push(e.name); }
    log.push(show(Array.prototype[m].call({ length: 3, 0: 3, 1: 1, 2: 2 }, (x, y) => x > y ? 1 : -1)), Array.prototype[m].length, String(Array.prototype[m]));
    try { [3, 2, 1, 5][m]((x, y) => { if (x === 1 || y === 1) throw new RangeError('no'); return x > y ? 1 : -1; }); } catch (e) { log.push(e.message); }
    try { [1, 2][m](() => 1n); } catch (e) { log.push(e.name); } try { [1, 2][m](() => Symbol()); } catch (e) { log.push(e.name); }
    const live = [5, 4, 3, 2, 1]; log.push(show2(live[m]((x, y) => { live.length = 2; live.push(9); return x < y ? -1 : 1; })), show2(live)); const frozen = Object.freeze([2, 1]); try { log.push(show2(frozen[m]((x, y) => x < y ? -1 : 1))); } catch (e) { log.push(e.name); }
    const get = [3, 2, 1]; Object.defineProperty(get, 1, { get() { log.push('get'); return 7; }, set(v) { log.push('set ' + v); }, configurable: true }); log.push(show2(get[m]((x, y) => x < y ? -1 : 1))); }
  const big = Array.from({ length: 3000 }, (_, i) => (i * 7919) % 3001); log.push(big.sort((x, y) => x < y ? -1 : x > y ? 1 : 0).every((x, i) => i === 0 || big[i - 1] < x));`;
// RegExp.prototype.test of plain text is a search in compiled code: every length, place and case, with what it leaves
// in RegExp.$1 and its like, and everything that has to send it back to the built-in.
const tell = `const at = () => [RegExp.lastMatch, RegExp['$\`'], RegExp["$'"], RegExp.$1, RegExp.lastParen, RegExp.input].map(show).join(); const t = (re, s) => re.test(s); const warm = () => { const w = new RegExp('warm'); let k = 0; for (let i = 0; i < 200; i++) if (t(w, i % 2 ? 'so warm' : 'cold')) k++; return k; }; log.push(warm());`;
extra['test places'] = `${tell} const pad = 'xyzhaharboHARB-'; const words = ['h', 'ha', 'harbor', 'HaRbOr', 'harbor of the north', '-', '@', '\u0060', 'a@b', '[', ' ', '0'];
    for (const w of words) if (w !== '[') for (const f of ['', 'i', 'm', 's', 'u', 'iu', 'd', 'v', 'iv']) { const re = new RegExp(w, f); let sum = ''; for (let n = 0; n < 40; n++) { const before = pad.repeat(3).slice(0, n); for (const s of [before + w, before + w.toUpperCase() + 'tail', before + w.slice(0, -1), before]) sum += t(re, s) ? RegExp.lastMatch + RegExp['$\`'].length + ',' + RegExp["$'"].length + ';' : '.'; } log.push(w + f + sum.length + sum.slice(-60)); let h = 0; for (const c of sum) h = (h * 31 + c.charCodeAt(0)) | 0; log.push(h); }`;
extra['test bytes'] = `${tell} for (let c = 1; c < 128; c++) { const ch = String.fromCharCode(c); if (/[\\^$\\\\.*+?()[\\]{}|\\/]/.test(ch)) continue; for (const f of ['', 'i', 'iu']) { const one = new RegExp(ch, f), two = new RegExp('q' + ch, f); let seen = ''; for (let d = 0; d < 300; d++) { const e = String.fromCharCode(d); if (t(one, e)) seen += d + ' '; if (t(two, 'zzzzzzzzzzzzzzzzzzzQ' + e + 'q' + e)) seen += d + '+ '; } log.push(c + f + ':' + seen); } }`;
extra['test returns'] = `${tell} const re = new RegExp('ab', 'i'); const texts = ['xxabyy', 'AB', '', 'a', 'x'.repeat(5000) + 'ab', 'x'.repeat(4094) + 'ab', '\u4e00ab', '\u00e9ab', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaab'];
    for (const s of texts) log.push(t(re, s), at()); let rope = 'x'; for (let i = 0; i < 30; i++) rope += 'a' + i; log.push(t(re, rope + 'ab'), t(re, rope)); for (const v of [undefined, null, 12, 'ab', ['ab'], { toString() { log.push('str'); return 'cab'; } }]) log.push(t(re, v), at());
    for (const p of ['a.', 'a|b', '^ab', 'ab$', '(ab)', 'a\\\\b', '[ab]', 'a{1}', '', 'ab/c', '\u00e9', '\u4e00']) for (const f of ['', 'i']) log.push(p + f, texts.map((s) => t(new RegExp(p, f), s) ? 1 : 0).join(''), at());
    for (const f of ['g', 'y', 'gy', 'gi']) { const r = new RegExp('ab', f); for (let i = 0; i < 5; i++) log.push(t(r, 'abab') + ' ' + r.lastIndex); }`;
extra['test changed'] = `${tell} const re = new RegExp('ab'); const P = RegExp.prototype, exec = P.exec; re.lastIndex = 1.5; log.push(t(re, 'ab'), re.lastIndex); re.lastIndex = { valueOf() { log.push('last'); return 7; } }; log.push(t(re, 'ab')); re.lastIndex = -3; log.push(t(re, 'ab'), re.lastIndex); re.lastIndex = 0;
    P.exec = function (s) { log.push('exec ' + s); return exec.call(this, s + 'ab'); }; log.push(t(re, 'zz')); P.exec = exec; log.push(t(re, 'zz')); Object.defineProperty(P, 'exec', { get() { log.push('get'); return exec; }, configurable: true }); log.push(t(re, 'ab')); Object.defineProperty(P, 'exec', { value: exec, writable: true, configurable: true }); log.push(t(re, 'ab'), warm());
    const own2 = new RegExp('ab'); const own = new RegExp('ab'); own.exec = () => ({}); log.push(t(own, 'zz')); const more = new RegExp('ab'); more.x = 1; log.push(t(more, 'zab'), at()); class R extends RegExp { exec(s) { log.push('R'); return super.exec(s); } } log.push(t(new R('ab'), 'zab'), t(own2, 'q-ab-'), at()); class Q extends RegExp {} log.push(t(new Q('ab'), 'ab'), t(own2, '+ab')); const bare = new RegExp('ab'); Object.setPrototypeOf(bare, null); try { t(bare, 'ab'); } catch (e) { log.push(e.name); }
    const froze = Object.freeze(new RegExp('ab')); log.push(t(froze, 'ab')); re.compile('cd', 'i'); log.push(t(re, 'ab'), t(re, 'CD'), at(), re.source, re.flags); re.compile('c.', ''); log.push(t(re, 'cx')); re.compile('cd', 'g'); log.push(t(re, 'cd'), re.lastIndex, t(re, 'cd'), re.lastIndex);
    for (const o of [{}, { test: 1 }, null, 'x']) try { P.test.call(o, 'ab'); } catch (e) { log.push(e.name); } const test = P.test; P.test = () => 'mine'; log.push(t(new RegExp('ab'), 'ab')); P.test = test; const f = (...a) => test.call(...a); let hits = 0; for (let i = 0; i < 300; i++) if (f(new RegExp('b' + i % 3), 'ab1')) hits++; log.push(hits, at());
    const lit = (s) => /lit/i.test(s); let n2 = 0; for (let i = 0; i < 200; i++) if (lit(i % 3 ? 'a LIT' : 'no')) n2++; log.push(n2, at()); const found = ['harbor', 'no', 'HARBOR x'].filter((x) => new RegExp('harbor', 'i').test(x)); log.push(found.join());`;
extra['test wide parts'] = `${tell} const cut = '\u4e00harbor'.slice(1), seen = 'the harbor', wideSeen = '\u4e00the harbor'.slice(1); for (const w of [cut, 'harbor']) for (const f of ['', 'i']) { const re = new RegExp(w, f); for (const s of [seen, wideSeen, cut, 'none', '']) log.push(t(re, s), re.source); } const at2 = (s, w) => s.indexOf(w); for (let i = 0; i < 200; i++) at2('abc', 'c'); for (const w of [cut, 'harbor']) for (const s of [seen, wideSeen, cut, 'none', '']) log.push(at2(s, w));`;
// Text read and searched where compiled code is, and Math.round: every length and place, and what leaves.
extra['text search'] = `const find = (s, w) => s.indexOf(w), has = (s, w) => s.includes(w); for (let i = 0; i < 300; i++) { find('abc', 'c'); has('abc', 'd'); } let sum = ''; const pad = 'xyxzyxxyzyxabxyzxyabyxzabz'; for (const w of ['a', 'ab', 'abx', 'z', 'q', 'abxyzxyabyxzabzq', 'xyxzyxxyzyxabxyz', '\u00e9', '\u00e9a']) for (let n = 0; n < 45; n++) for (const s of [(pad + pad).slice(0, n), (pad + pad).slice(0, n) + w, w + (pad + pad).slice(0, n)]) sum += find(s, w) + (has(s, w) ? 'y' : 'n') + ' '; let h = 0; for (const c of sum) h = (h * 31 + c.charCodeAt(0)) | 0; log.push(sum.length, h, sum.slice(0, 200));
    log.push(find('abc', ''), has('abc', ''), find('', ''), find('', 'a'), find('a\u4e00b', 'b'), find('a\u4e00b', '\u4e00'), has('ab', '\u4e00'), find('undefined', undefined), find('a1', 1), find('x'.repeat(5000) + 'y', 'y'), find('x'.repeat(4095) + 'y', 'y'), find('y'.repeat(300), 'y'.repeat(260)), find('y'.repeat(300), 'y'.repeat(257)), find(['a', 'b'], 'b'), has([NaN], NaN), find(['x'], 'y')); let rope = ''; for (let i = 0; i < 40; i++) rope += 'p' + i; log.push(find(rope, 'p39'), find('zp39', rope.slice(-3)), has(rope + 'q', 'q'));
    for (const v of [/a/, null, {}]) try { log.push(has('null a [object', v)); } catch (e) { log.push(e.name); } const two = (s, w, p) => s.indexOf(w, p); for (let i = 0; i < 300; i++) two('abcabc', 'c', 3); log.push(two('abcabc', 'c', 3), two('abcabc', 'c', undefined), 'abc'.indexOf()); const own = String.prototype.indexOf; String.prototype.indexOf = function () { return 'mine'; }; log.push(find('abc', 'c'), find(['c'], 'c')); String.prototype.indexOf = own; log.push(find('abc', 'c'));`;
extra['text characters'] = `const code = (s, i) => s.charCodeAt(i), char = (s, i) => s.charAt(i); let all = ''; for (let i = 0; i < 256; i++) all += String.fromCharCode(i); let sum = 0, same = true; for (let n = 0; n < 4; n++) for (let i = 0; i < 256; i++) { sum += code(all, i); same = same && char(all, i) === String.fromCharCode(i) && char(all, i) === all[i] && code(all, i) === i; } log.push(sum, same);
    for (const s of ['abc', '', '\u4e00b', 'a\u{1F600}', { toString() { return 'xy'; } }, 12]) for (const i of [0, 1, 2, 3, -1, -0, 0.5, 1.9, NaN, undefined, null, '1', 1e10, { valueOf() { log.push('index'); return 1; } }]) { const f = typeof s === 'object' || typeof s === 'number' ? (i) => String.prototype.charCodeAt.call(s, i) + String.prototype.charAt.call(s, i) : (i) => code(s, i) + char(s, i); log.push(escape(f(i))); } let rope = 'r'; for (let i = 0; i < 99; i++) rope += i; let h = 0; for (let i = 0; i < rope.length; i++) h = (h * 33 + code(rope, i)) | 0; log.push(h, 'abc'.charCodeAt(), 'abc'.charAt()); const key = {}; for (let i = 0; i < 300; i++) key[char('abcdef', i % 6)] = i; log.push(JSON.stringify(key));`;
extra['round'] = `const r = (x) => Math.round(x); for (let i = 0; i < 300; i++) r(i + 0.5); for (const x of [0, -0, 0.5, -0.5, 0.49999999999999994, -0.49999999999999994, 0.3, -0.3, -0.7, -1, -1.5, -1.4999999999999998, -1.5000000000000002, -2.5, 1.5, 2.5, 2.4999999999999996, 1e300, -1e300, NaN, Infinity, -Infinity, 2 ** 31 - 0.5, 2 ** 31, -(2 ** 31) - 0.5, 2 ** 32 + 0.5, 2 ** 52 - 0.5, 2 ** 52 + 1, 2 ** 53 - 1, 2 ** 53 + 2, -(2 ** 52) + 0.5, -(2 ** 53), 2 ** 62, 2 ** 63, -(2 ** 63), 5e-324, -5e-324, '1.5', null, undefined, true, { valueOf() { log.push('value'); return 2.5; } }]) log.push(show(r(x))); try { r(1n); } catch (e) { log.push(e.name); } let h = 0; for (let i = -3000; i < 3000; i++) h = (h * 31 + r(i * 0.37)) | 0; log.push(h, r(), Object.is(r(-0.2), -0));`;
extra['test known late'] = `const names = Array.from({ length: 400 }, (_, i) => ({ n: 'row ' + i, t: ['x' + i % 7, 'y'] })); const find = (q) => { const re = q ? new RegExp(q, 'i') : null; return names.filter((r) => !re || re.test(r.n) || r.t.some((t) => re.test(t))).length; };
    for (const q of ['', '', 'r', 'ro', 'ROW 3', 'x3', 'zz', '', 'y', 'w 1.', 'x[12]']) log.push(q + find(q)); const call = (f, v) => f ? f(v) : -1; for (let i = 0; i < 300; i++) call(null, i); let sum = 0; for (let i = 0; i < 300; i++) sum += call(Math.abs, -i) + call(Math.floor, i / 2) + call(String, i).length; log.push(sum);
    const late = (o, k) => o ? o.has(k) : 0; for (let i = 0; i < 300; i++) late(null, i); const set = new Set([1, 2, 3]), map = new Map([[2, 1]]); let n3 = 0; for (let i = 0; i < 900; i++) n3 += late(i % 3 ? set : map, i % 5) ? 1 : 0; log.push(n3);`;
for (const [name, text] of Object.entries(extra)) cases.push([name, text]);

if (process.env.ONLY) { const only = new RegExp(process.env.ONLY); for (let i = cases.length; i-- > 0;) if (!only.test(cases[i][0])) cases.splice(i, 1); }

const dir = mkdtempSync(join(tmpdir(), 'selfhost-'));
const text = ([, body]) => `(() => { ${show}
  return () => { let out = ''; for (let turn = 0; turn < 6; turn++) { const log = []; let n = 0; ${body}; out = log.join('|'); } return out; }; })()`;
let bad = 0;
// Those node prints otherwise on purpose: Blood's natives do not appear in stacks.
const own = new Set(['frames']);
// This node looks through short arrays in another order than Chrome 151, so these are held against the native only.
let compiled = 0, entered = 0;
const apart = (name) => /^(sort|toSorted|Array sort|Array toSorted) /.test(name);
try {
  // One factory for many cases keeps this to seconds; a mismatch names its case.
  const step = +(process.env.STEP || 24), parts = [];
  for (let i = 0; i < cases.length; i += step) parts.push(cases.slice(i, i + step));
  const run = promisify(execFile);
  let next = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (next < parts.length) {
      const number = next++, part = parts[number], file = join(dir, `${number}.js`);
      const script = `'use strict';(() => { const all = [${part.map(text).join(',\n')}]; return () => all.map((f, i) => i + '=' + f()).join('\\n'); })()`;
      writeFileSync(file, script);
      let mine;
      try { mine = (await run(process.argv[2], ['baseline', file, '2', ...process.argv.slice(3)], { maxBuffer: 1 << 28 })).stdout; }
      catch (e) { console.log(`FAILED ${part[0][0]} .. ${part[part.length - 1][0]}: ${String(e.stderr || e).slice(0, 300)}`); bad++; continue; }
      const counts = mine.trim().split('\t').slice(-14).map(Number);
      compiled += counts[3]; entered += counts.slice(6, 11).reduce((x, y) => x + y, 0);
      const a = mine.replace(/^gc[^\n]*\n/gm, '').replace(/(\t\d+){14}\n?$/, '').split('\n'), b = (0, eval)(script)().split('\n');
      part.forEach((c, k) => {
        if (own.has(c[0])) { console.log(c[0], a[k]); return; }
        if (a[k] !== b[k] && !apart(c[0]) && ++bad < 12) console.log(`DIFFERS ${c[0]}\n  blood ${a[k]?.slice(0, 400)}\n  node  ${b[k]?.slice(0, 400)}`);
      });
    }
  }));
} finally { rmSync(dir, { recursive: true }); }
console.log(`${cases.length} cases, ${bad} differ, ${compiled} bytecodes compiled, ${entered} entries`);
// Agreement says nothing about compiled code that never ran.
if (!compiled || !entered) { console.log('FAILED: no compiled code ran'); bad++; }
process.exit(bad ? 1 : 0);
