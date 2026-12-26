// Checks every link and asset in out/: pages, files and #anchors. Nothing is requested from other sites.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { find } from './serve.mjs';

const root = fileURLToPath(new URL('../out', import.meta.url));
const pages = readdirSync(root, { recursive: true }).filter((f) => f.endsWith('.html')).map(String);
const text = new Map();
const inertMarkup = (html) => {
  let out = '', at = 0;
  while (at < html.length) {
    const comment = html.indexOf('<!--', at);
    const script = /<script(?=\s|\/?>)/ig; script.lastIndex = at;
    const hit = script.exec(html), scriptAt = hit ? hit.index : -1;
    if (comment < 0 && scriptAt < 0) return out + html.slice(at);
    if (comment >= 0 && (scriptAt < 0 || comment < scriptAt)) {
      const end = html.indexOf('-->', comment + 4);
      out += html.slice(at, comment) + ' ';
      at = end < 0 ? html.length : end + 3;
    } else {
      const openEnd = html.indexOf('>', scriptAt + 7);
      if (openEnd < 0) return out + html.slice(at);
      const closeAt = html.toLowerCase().indexOf('</script', openEnd + 1);
      const closeEnd = html.indexOf('>', closeAt + 8);
      if (closeAt < 0 || closeEnd < 0) return out + html.slice(at);
      out += html.slice(at, scriptAt) + ' ';
      at = closeEnd + 1;
    }
  }
  return out;
};
const read = (f) => text.get(f) ?? text.set(f, inertMarkup(readFileSync(f, 'utf8'))).get(f);
// Decode only the entities emitted by our static-site generator; URL parsing does
// not require (or safely support) a general HTML entity decoder here.
const unescape = (s) => s.replace(/&(amp|#x27);/g, (_, entity) => entity === 'amp' ? '&' : "'");
const escapeId = (s) => s.replaceAll('&', '&amp;').replaceAll("'", '&#x27;');
let links = 0;
const bad = new Set();
for (const page of pages) {
  const file = path.join(root, page);
  for (const [, , raw] of read(file).matchAll(/\s(href|src)="([^"]*)"/g)) {
    const url = unescape(raw);
    if (/^(https?:|mailto:|data:)/.test(url)) continue;
    links++;
    const base = new URL('http://x/' + page.replace(/(index)?\.html$/, ''));
    const to = new URL(url, base);
    const target = to.pathname === base.pathname && url.startsWith('#') ? file : find(to.pathname);
    if (!target) { bad.add(`${page}: ${url} leads nowhere`); continue; }
    const id = decodeURIComponent(to.hash.slice(1));
    if (id && target.endsWith('.html') && !read(target).includes(`id="${escapeId(id)}"`)) bad.add(`${page}: ${url} has no such anchor`);
  }
}
for (const b of bad) console.log(b);
console.log(`${links} links in ${pages.length} pages, ${bad.size} broken`);
process.exit(bad.size ? 1 : 0);
