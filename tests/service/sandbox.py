"""--sandbox-workers: pages with fonts, time zones and HTTPS render as without it, and a worker can't
read a font outside the folders it was given.

    python3 -B tests/service/sandbox.py BIN [HTTPS_URL]

Needs Linux 6.2 or newer and a TrueType font below /usr/share/fonts. The rules themselves are tested
in pkg/app/sandbox_tests.blood.
"""
import http.client
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from warm import service, call

binary = str(Path(sys.argv[1]).resolve())
site = sys.argv[2] if len(sys.argv) > 2 else None
text = ''.join(f'<p style="font:24px {f}">Sphinx of black quartz</p>' for f in ('serif', 'sans-serif', 'monospace'))
zone = "new Date(0).toLocaleString('en-US',{timeZoneName:'short'})"

def shot(c):
    return call(c, {'html': text, 'width': 500, 'height': 200}, 'screenshot')

def pages(*flags):
    with service(binary, 1, extra=flags) as (port, _):
        c = http.client.HTTPConnection('127.0.0.1', port, timeout=30)
        out = [shot(c), shot(c), call(c, {'html': 'x', 'script': zone, 'timezone': 'Asia/Tokyo'}, 'evaluate')]
        if site:
            out.append(call(c, {'url': site, 'script': 'location.protocol'}, 'evaluate'))
            assert b'https:' in out[-1], out[-1]
        c.close()
        return out

for mode in ('--warm-workers', '--cold-workers'):
    assert pages(mode) == pages(mode, '--sandbox-workers'), mode
    print(mode, 'passed')

found = list(Path('/usr/share/fonts').rglob('*.ttf'))
font = next((f for f in found if f.name in ('DejaVuSans.ttf', 'LiberationSans-Regular.ttf')), found[0])
with tempfile.TemporaryDirectory() as d:
    root = Path(d)
    for name in ('fonts', 'empty', 'outside'):
        (root/name).mkdir()
    for name in ('fonts', 'outside'):
        shutil.copy(font, root/name/'one.ttf')
    conf = root/'fonts.conf'
    os.environ['FONTCONFIG_FILE'] = str(conf)
    os.environ['XDG_CACHE_HOME'] = str(root/'cache')

    def first(start, later, *flags):
        """The first page of a worker that started when the configuration named one folder and looks
        for fonts when it names another. Rules are made at the start, fonts are found at the first page."""
        # The font index remembers files, so each run starts without one.
        shutil.rmtree(root/'cache', ignore_errors=True)
        conf.write_text(f'<fontconfig><dir>{root/start}</dir></fontconfig>')
        # Ready means that the only worker has reported in, which it does after its sandbox.
        with service(binary, 1, extra=flags) as (port, _):
            # In place: the rule is for this very file.
            conf.write_text(f'<fontconfig><dir>{root/later}</dir></fontconfig>')
            c = http.client.HTTPConnection('127.0.0.1', port, timeout=30)
            try:
                return shot(c)
            finally:
                c.close()

    drawn, blank = first('fonts', 'fonts'), first('empty', 'empty')
    assert drawn != blank
    assert first('fonts', 'fonts', '--sandbox-workers') == drawn
    # From 'empty', drawn shows that the later folder was read. From 'fonts', blank shows that the
    # later configuration was read and its folder refused.
    for start in ('empty', 'fonts'):
        assert first(start, 'outside') == drawn, start
        assert first(start, 'outside', '--sandbox-workers') == blank, start
    print('a font outside the allowed folders stays closed')

refused = subprocess.run([binary, 'serve', '--cdp', '--sandbox-workers'], capture_output=True, timeout=10)
assert refused.returncode == 2 and b'unknown option' in refused.stderr, refused
print('DevTools refuses the option')
