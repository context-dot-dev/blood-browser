// Loaded as jsbench setup or Node vm script. One operation processes one
// subject, including exhausting the iterator for global iteration rows.
const rows = [
  /Error/, /error/i, /[A-Z][a-z]+/, /\d+/, /warn|Error|debug/, /^Error/m,
  /\d{2,4}/, /\w+:\d+/, /E.*?:/, /(Error):(\d+)/, /(?<key>Error):(?<id>\d+)/,
  /(\d)\1/, /Error(?=:)/, /(?<=:)42/, /\p{Lu}/u, /Error/y, /\d/g,
  /Error/g, /\s+/, /Error/g, /[&<>"]/g, /(Error):(\d+)/g, /Error/g,
  /[a-z]+:Error/, /Error$/, /error/i, /(Error):(\d+)/g, /[a-c]+/g
];
const names = [
  'literal', 'literal /i', 'classes', 'digits', 'alternation', 'line anchor',
  'bounded repeat', 'word:number', 'lazy', 'exec captures', 'exec named groups',
  'back reference', 'lookahead', 'lookbehind', 'unicode property', 'sticky', 'global test',
  'global match', 'split', 'replace string', 'replace function', 'matchAll', 'replaceAll',
  'inner literal', 'suffix', 'literal /i in helper', 'global exec loop', 'replace class runs'
];
function contains(pattern, value) { return +pattern.test(value); }
function double(x) { return x + x; }
const pad = 'abc.'.repeat(256);
const inputs = ['abc.xyz', 'Error:422 &\nabc:Error', pad + 'abc.xyz', 'Error:422 &\n' + pad + 'abc:Error'];
function run(row, repetitions) {
  const r = rows[row];
  let sum = 0;
  for (const s of inputs) {
    let n = repetitions;
    switch (row) {
      case 9:
        while (n--) { const m = r.exec(s); if (m) sum += m[2].length; }
        break;
      case 10:
        while (n--) { const m = r.exec(s); if (m) sum += m.groups.id.length; }
        break;
      case 15: while (n--) { r.lastIndex = 0; sum += +r.test(s); } break;
      case 16: while (n--) { while (r.test(s)) sum++; } break;
      case 17: while (n--) sum += (s.match(r) || []).length; break;
      case 18: while (n--) sum += s.split(r).length; break;
      case 19: while (n--) sum += s.replace(r, 'x').length; break;
      case 20: while (n--) sum += s.replace(r, double).length; break;
      case 21: while (n--) { for (const m of s.matchAll(r)) sum += m[2].length; } break;
      case 22: while (n--) sum += s.replaceAll(r, 'xx').length; break;
      case 27: while (n--) sum += s.replace(r, '-').length; break;
      case 25:
        for (let i = 0; i < repetitions; i++) sum += contains(r, s);
        break;
      case 26:
        while (n--) { let m; while ((m = r.exec(s))) sum += m.index + m[2].length; }
        break;
      default: while (n--) sum += +r.test(s);
    }
  }
  return sum;
}
