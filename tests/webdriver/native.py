"""Portable worker: python3 tests/webdriver/native.py /path/to/blood-browser

No browser installer, /proc, pip, package manager or external network needed.
Run this on the native arm64 and Linux artifacts, under a 60-second timeout.
"""
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import platform
import signal
import subprocess
import sys
import threading

exe = str(Path(sys.argv[1]).resolve())
expected = {'Darwin': 'mac', 'Linux': 'linux'}[platform.system()]
print('Native WebDriver:', platform.system(), platform.machine(), flush=True)


def deadline(signum, frame):
    raise TimeoutError('standalone WebDriver smoke deadline')


signal.signal(signal.SIGALRM, deadline)
signal.alarm(55)
service = subprocess.Popen([exe, '--verbose', '--port=0', '--url-base=/wd/hub'],
                           stderr=subprocess.PIPE, text=True)
barrier = threading.Barrier(6, timeout=8)


def command(verb, url, data=None):
    http = HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        body = json.dumps(data).encode() if data is not None else None
        http.request(verb, '/wd/hub' + url, body, {'Content-Type': 'application/json'})
        reply = http.getresponse()
        result = json.loads(reply.read())['value']
        assert reply.status == 200, (verb, url, reply.status, result)
        return result
    finally:
        http.close()


def session(i):
    url = None
    try:
        info = command('POST', '/session', dict(capabilities=dict(alwaysMatch={
            'browserName': 'chrome', 'webSocketUrl': True,
            'goog:chromeOptions': {'args': ['--headless', '--user-agent=Native/1', '--lang=fr-FR']}})))
        url = '/session/' + info['sessionId']
        caps = info['capabilities']
        assert caps['platformName'] == expected, caps['platformName']
        assert caps['webSocketUrl'].endswith('/wd/hub' + url)
        title = 'native-' + str(i)
        command('POST', url + '/url', dict(url='data:text/html,<title>' + title + '</title><p>ok</p>'))
        barrier.wait()
        assert command('GET', url + '/title') == title
        seen = command('POST', url + '/execute/sync', dict(script='return [navigator.userAgent, navigator.language]', args=[]))
        assert seen == ['Native/1', 'fr-FR'], seen
        assert command('GET', url + '/screenshot').startswith('iVBORw0KGgo')
        # An async script answers with its callback or with a promise that it returns.
        for script, want in [('arguments[0](42)', 42), ('return Promise.resolve(43)', 43),
                             ('return {then(done) { setTimeout(() => done(44), 5) }}', 44),
                             ('setTimeout(arguments[0], 5, 46); return new Promise(r => setTimeout(r, 80, 47))', 46),
                             ('setTimeout(arguments[0], 80, 48); return Promise.resolve(49)', 49),
                             ('return {get then(){if(this.seen++)throw Error();return r=>r(50)},seen:0}', 50),
                             ('setTimeout(arguments[0], 5, 45); return {ready: false}', 45),
                             ('Reflect.apply = undefined; return Promise.resolve(51)', 51),
                             ('return {value: 52, then(done) { done(this.value) }}', 52)]:
            got = command('POST', url + '/execute/async', dict(script=script, args=[]))
            assert got == want, (script, got)
        return info['sessionId']
    except BaseException:
        barrier.abort()
        raise
    finally:
        if url:
            command('DELETE', url)


def chrome_option_args_with_equals():
    seen = []

    class EchoHandler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            seen.append((self.path, self.headers.get('User-Agent', '')))
            self.send_response(200)
            self.send_header('Content-Type', 'text/html')
            self.end_headers()
            self.wfile.write(b'<title>echo</title><p>ok</p>')

    with ThreadingHTTPServer(('127.0.0.1', 0), EchoHandler) as target, \
         ThreadingHTTPServer(('127.0.0.1', 0), EchoHandler) as proxy:
        threading.Thread(target=target.serve_forever, daemon=True).start()
        threading.Thread(target=proxy.serve_forever, daemon=True).start()
        try:
            for ua in ('MyBot/1.0', 'MyBot/1.0 (k=v)', 'MyBot/a=b=c'):
                url = None
                try:
                    info = command('POST', '/session', dict(capabilities=dict(alwaysMatch={
                        'browserName': 'chrome',
                        'goog:chromeOptions': {'args': ['--headless', '--user-agent=' + ua]}})))
                    url = '/session/' + info['sessionId']
                    assert info['capabilities'].get('userAgent') == ua, info['capabilities']
                    command('POST', url + '/url', dict(url=f'http://127.0.0.1:{target.server_port}/ua'))
                    assert seen[-1] == ('/ua', ua), seen[-1]
                finally:
                    if url:
                        command('DELETE', url)
            url = None
            try:
                proxy_arg = f'--proxy-server=http=127.0.0.1:{proxy.server_port}'
                info = command('POST', '/session', dict(capabilities=dict(alwaysMatch={
                    'browserName': 'chrome',
                    'goog:chromeOptions': {'args': ['--headless', proxy_arg]}})))
                url = '/session/' + info['sessionId']
                command('POST', url + '/url', dict(url='http://example.invalid/proxied'))
                assert seen[-1][0] == 'http://example.invalid/proxied', seen[-1]
            finally:
                if url:
                    command('DELETE', url)
        finally:
            target.shutdown()
            proxy.shutdown()


try:
    # With --verbose, the browser may announce its BiDi endpoint before the
    # HTTP WebDriver endpoint. Read stderr asynchronously so a broken startup
    # cannot block forever, and retain every unexpected line for diagnostics.
    startup_lines = []
    startup_done = threading.Event()

    def read_startup():
        for line in service.stderr:
            startup_lines.append(line.rstrip())
            if 'WebDriver listening on ' in line:
                startup_done.set()
                return
        startup_done.set()

    threading.Thread(target=read_startup, daemon=True).start()
    assert startup_done.wait(8), 'timed out waiting for HTTP WebDriver endpoint; stderr: ' + repr(startup_lines)
    line = next((line for line in startup_lines if 'WebDriver listening on ' in line), '')
    assert line, 'WebDriver service exited before announcing HTTP endpoint; stderr: ' + repr(startup_lines)
    port = int(line.rsplit(':', 1)[-1])
    assert command('GET', '/status')['ready']
    with ThreadPoolExecutor(max_workers=6) as pool:
        assert len(set(pool.map(session, range(6)))) == 6
    chrome_option_args_with_equals()
    assert command('GET', '/status')['ready']
    command('GET', '/shutdown')
    assert service.wait(timeout=6) == 0
    print('Native WebDriver: 6 isolated sessions, chromeOptions args with =, screenshots, service shutdown passed')
finally:
    if service.poll() is None:
        service.kill()
        service.wait(timeout=3)
    signal.alarm(0)
