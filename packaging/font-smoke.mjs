// Exercise discovery, both cold and cached, through the real CLI and I/O thread.
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {decode} from '../tests/lab/png.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'font-check-'));
const env = {...process.env, XDG_CACHE_HOME: tmp};
const mac = process.platform === 'darwin';

// Use the repository's tiny red sbix fixture on Linux, inside a data-fork
// suitcase. No platform font is downloaded or copied between machines.
function suitcase() {
  const fixtures = fs.readFileSync(new URL('../pkg/fonts/fixtures_tests.blood', import.meta.url), 'utf8');
  const bytes = /const FIX_SBIX: .*?= b"([^"]+)"/.exec(fixtures)[1];
  const face = Buffer.from(bytes.replaceAll('\\x', ''), 'hex');
  const map = 260 + face.length;
  const file = Buffer.alloc(map + 50);
  file.writeUInt32BE(256, 0);
  file.writeUInt32BE(map, 4);
  file.writeUInt32BE(map - 256, 8);
  file.writeUInt32BE(50, 12);
  file.writeUInt32BE(face.length, 256);
  face.copy(file, 260);
  file.writeUInt16BE(28, map + 24);
  file.write('sfnt', map + 30);
  file.writeUInt16BE(10, map + 36);
  fs.writeFileSync(path.join(tmp, 'Fixture.dfont'), file);
  env.FONTCONFIG_FILE = path.join(tmp, 'fonts.conf');
  fs.writeFileSync(env.FONTCONFIG_FILE, '<fontconfig><dir>' + tmp + '</dir></fontconfig>');
}

try {
  if (!mac) {
    suitcase();
    // The tiny suitcase alone cannot exercise the deferred layout read.
    // Enlarge the final sbix table itself (gaps are repacked away) in a separate font directory.
    const small = fs.readFileSync(path.join(tmp, 'Fixture.dfont'));
    const face = small.subarray(260, 260 + small.readUInt32BE(256));
    const rec = 12 + 16 * (face.readUInt16BE(4) - 1);
    if (face.toString('ascii', rec, rec + 4) !== 'sbix') throw Error('expected trailing sbix');
    const from = face.readUInt32BE(rec + 8);
    const offset = 16 * 1024 * 1024;
    const large = Buffer.alloc(2 * offset);
    face.copy(large, 0, 0, from);
    face.copy(large, offset, from);
    large.writeUInt32BE(offset, rec + 8);
    large.writeUInt32BE(offset, rec + 12);
    const dir = path.join(tmp, 'large');
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'Fix.ttf'), large);
    const config = path.join(tmp, 'large.conf');
    fs.writeFileSync(config, '<fontconfig><dir>' + dir + '</dir></fontconfig>');
    const pdf = execFileSync(process.argv[2], ['pdf', '--viewport', '90x90', '--html',
      '<!doctype html><body style="margin:0;font:16px Fix Bitmap">AA'], {
      env: {...env, FONTCONFIG_FILE: config, XDG_CACHE_HOME: dir}, timeout: 30000,
    });
    if (!pdf.includes('/Subtype /Image')) throw Error('missing deferred bitmap glyph in PDF');
    // Keep the original suitcase checks independent of the enlarged copy.
    fs.unlinkSync(path.join(dir, 'Fix.ttf'));
  }
  const text = mac ? '😀' : 'AA';
  const font = mac ? '28px sans-serif' : '16px Fix Bitmap';
  const html = `<!doctype html><body style="margin:0;background:white;color:black">
    <canvas id="cv" width=90 height=40 style="display:block"></canvas>
    <div style="font:${font}">${text}</div>
    <script>
      const c=document.getElementById("cv").getContext("2d");
      c.font="${font}";
      c.fillText("${text}", 5, 30);
    </script>`;
  for (const phase of ['cold', 'warm']) {
    const png = execFileSync(process.argv[2], ['screenshot', '--viewport', '90x90', '--html', html],
                             {env, timeout: 30000});
    const {w, data} = decode(png);
    const counts = [0, 0];
    for (let i=0; i<data.length; i+=4) {
      if (data[i+3] && Math.abs(data[i] - data[i+1]) + Math.abs(data[i] - data[i+2]) > 50)
        counts[i < 40*w*4 ? 0 : 1]++;
    }
    console.log(phase, 'color pixels: canvas, DOM', counts);
    if (!counts[0] || !counts[1]) throw Error('missing color glyphs');
    if (!fs.statSync(path.join(tmp, 'blood-browser', 'fonts.idx')).size) throw Error('empty font index');
  }
  // A fresh print job records the text once, without a canvas draw to load the strike first.
  const pdf = execFileSync(process.argv[2], ['pdf', '--html', `<!doctype html><p style="font:${font}">${text}</p>`],
                           {env, timeout: 30000});
  if (!pdf.includes('/Subtype /Image')) throw Error('missing bitmap glyph in PDF');
} finally {
  fs.rmSync(tmp, {recursive:true, force:true});
}
