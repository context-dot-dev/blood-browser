// Runs in Blood and in node (see methods.mjs): what the String methods, `exec` and `test` answer and
// leave behind for generated patterns, subjects and arguments. `cases(seed, count)` gives a line each.
function cases(seed, count) {
  let state = seed >>> 0;
  const int = (n) => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return Math.floor(state / 4294967296 * n); };
  const pick = (list) => list[int(list.length)];
  const atoms = ['a', 'b', 'ab', '\\d', '\\w', '\\s', '.', '[a-c]', '[^a]', 'é', '😀', '(a)', '(b)?', '(?:a|b)', '(?:ab|a)', '(\\d)|x', '(?=a)', '(?!b)', '(?<=a)', '(?<!b)',
    '\\b', '\\B', '^', '$', ',', 'x', '(?<n>a)', '(?<m>\\w)', '(a|b)\\1?', '(?:)', '-', '[é-ü]', '(?:\\d{1,2}){2}'];
  const counts = ['', '', '', '', '*', '+', '?', '*?', '+?', '{2}', '{1,2}', '{0,2}?'];
  const letters = ['a', 'b', 'ab', 'A', '1', '22', ' ', ',', 'x', '-', '\n', 'c', 'aa'];
  const wide = ['😀', '文', 'é', '\ud83d', 'a', 'b', ' '];
  const templates = ['', 'z', '$&', '<$1>', '$$', "$`|$'", '$2$01', '$<n>', '$<', 'é', '文$&'];
  const show = (v) => JSON.stringify(v, (k, x) => x === undefined ? '\0' : x);
  const match = (m) => m && [Array.from(m, (x) => x === undefined ? '\0' : x), m.index, m.input.length, m.groups ? Object.entries(m.groups).map(String) : m.groups, Object.keys(m).length];
  const lines = [];
  for (let i = 0; i < count; i++) {
    let source = '';
    for (let k = 1 + int(4); k > 0; k--) {
      const atom = pick(atoms);
      source += atom + (/^(\(\?[=!<]?[=!]|\\[bB]|\^|\$)/.test(atom) || atom === '(\\d)|x' ? '' : pick(counts));
    }
    let flags = '';
    for (const f of 'dgimsuy') if (int(f === 'g' ? 2 : 6) === 0) flags += f;
    let text = '';
    const from = int(4) ? letters : wide;
    for (let k = int(int(8) ? 12 : int(4) ? 90 : 400); k > 0; k--) text += pick(from);
    let line = source + '/' + flags + ' ' + show(text) + ' ';
    try {
      const r = new RegExp(source, flags);
      r.lastIndex = int(3) ? 0 : int(text.length + 2);
      const start = r.lastIndex;
      const did = pick(['exec', 'test', 'match', 'matchAll', 'search', 'replace', 'replaceFn', 'replaceAll', 'split', 'splitLimit']);
      line += did + ' ' + start + ' ';
      if (did === 'exec') line += show([match(r.exec(text)), r.lastIndex, match(r.exec(text))]);
      else if (did === 'test') line += show([r.test(text), r.lastIndex, r.test(text)]);
      else if (did === 'match') { const m = text.match(r); line += show(m && !r.global ? match(m) : m); }
      else if (did === 'matchAll') { const out = []; for (const m of text.matchAll(r)) out.push(match(m)); line += show(out); }
      else if (did === 'search') line += text.search(r);
      else if (did === 'replace') line += show(text.replace(r, pick(templates)));
      else if (did === 'replaceAll') line += show(text.replaceAll(r, pick(templates)));
      else if (did === 'replaceFn') line += show(text.replace(r, function (...args) {
        const all = args.map((x) => x === undefined ? '\0' : typeof x === 'object' ? Object.entries(x).map(String) : x);
        return '[' + show(all) + r.lastIndex + RegExp.$1 + ']';
      }));
      else if (did === 'split') line += show(text.split(r));
      else line += show(text.split(r, int(5)));
      line += ' ' + r.lastIndex + ' ' + show([RegExp.lastMatch, RegExp.leftContext, RegExp.rightContext, RegExp.lastParen, RegExp.$1, RegExp.$2, RegExp.input]);
    } catch (e) { line += e.name; }
    lines.push(line);
  }
  return lines;
}

// Every way to be told apart from the untouched prototype, one after the other, in one realm.
function tampering() {
  const log = [];
  const run = (label) => {
    const r = /(a)(b)?/g;
    const all = [];
    try {
      all.push('abcab'.match(r), 'abcab'.replace(r, 'x'), 'abcab'.replace(r, (m) => m + m), 'abcab'.split(r), 'abcab'.search(r), 'abcab'.replaceAll(r, '-'),
        [...'abcab'.matchAll(r)].length, r.test('abcab'), r.exec('abcab'), r.flags);
    } catch (e) { all.push(e.name); }
    log.push(label + JSON.stringify(all));
  };
  const proto = RegExp.prototype;
  const change = (target, key, descriptor) => {
    const old = Object.getOwnPropertyDescriptor(target, key);
    let calls = 0;
    Object.defineProperty(target, key, descriptor(old, () => { calls++; }));
    run(String(key) + ' ');
    log.push('calls ' + calls);
    Object.defineProperty(target, key, old);
    run('restored ');
  };
  const wrapped = (old, note) => ({ ...old, value: function (...args) { note(); return old.value.apply(this, args); } });
  const read = (old, note) => ({ configurable: true, get() { note(); return old.get ? old.get.call(this) : old.value; } });
  proto.exec === undefined || change(proto, 'exec', wrapped);
  run('first ');
  for (const key of ['exec', Symbol.match, Symbol.matchAll, Symbol.replace, Symbol.split, Symbol.search, 'test']) { change(proto, key, wrapped); change(proto, key, read); }
  for (const key of ['flags', 'global', 'sticky', 'unicode', 'hasIndices', 'constructor']) change(proto, key, read);
  change(RegExp, Symbol.species, read);
  const compile = proto.compile;
  proto.extra = 1;
  run('extra ');
  delete proto.compile;
  run('dictionary ');
  change(proto, 'exec', wrapped);
  change(proto, 'flags', read);
  const own = /a/g;
  own.exec = () => null;
  log.push(String('aba'.match(own)), 'aba'.replace(own, 'x'), String([...'aba'.matchAll(/a/g)].length));
  // Half way through.
  const it = 'aaa'.matchAll(/a/g);
  it.next();
  const exec = proto.exec;
  proto.exec = function (s) { log.push('exec ' + this.lastIndex); return exec.call(this, s); };
  log.push(String(it.next().value.index), String(it.next().value.index), String(it.next().done));
  proto.exec = exec;
  const frozen = Object.freeze(/a/g);
  for (const f of [() => 'aba'.match(frozen), () => 'aba'.replace(frozen, 'x'), () => frozen.test('a'), () => 'aba'.split(frozen).length, () => 'aba'.search(frozen)]) {
    try { log.push(String(f())); } catch (e) { log.push(e.name); }
  }
  // Everything converts lastIndex, whether it uses it or not.
  for (const flags of ['', 'g', 'y']) for (const source of ['a', 'A', '[ab]', '(b)?a', 'a|ab']) for (const last of [1.5, -1, '1', null, undefined, 2 ** 31, NaN, 'object']) {
    const r = new RegExp(source, flags + 'i');
    let calls = 0;
    const out = [];
    for (const f of [() => r.test('aba'), () => r.exec('aba'), () => 'aba'.match(r), () => 'aba'.replace(r, 'x'), () => 'aba'.search(r), () => 'aba'.split(r), () => flags === 'g' && [...'aba'.matchAll(r)].length]) {
      r.lastIndex = last === 'object' ? { valueOf() { calls++; return 1; } } : last;
      out.push(JSON.stringify(f()), typeof r.lastIndex === 'object' ? 'kept' : String(r.lastIndex));
    }
    log.push('last ' + source + flags + String(last) + ' ' + calls + ' ' + out.join());
  }
  const again = /(?<k>a)/g;
  log.push('aba'.replace(again, (...args) => { compile.call(again, 'b', ''); return args.at(-1).k; }));
  return log;
}
