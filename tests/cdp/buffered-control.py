"""One write to the private page socket, without timing the front's batching.
python3 tests/cdp/buffered-control.py /path/to/blood-browser
"""
import http.server
import json
import threading
import socket
import struct
import subprocess
import sys
import unittest


def frame(kind, session, body):
    if not isinstance(body, bytes):
        body = json.dumps(body).encode()
    return struct.pack('<IBI', len(body) + 5, kind, session) + body


def command(i, expression):
    return frame(1, 1, dict(id=i, method='Runtime.evaluate',
                            params=dict(expression=expression, returnByValue=True)))


class BufferedControl(unittest.TestCase):
    def setUp(self):
        self.socket, child = socket.socketpair()
        self.addCleanup(self.socket.close)
        self.socket.settimeout(4)
        with child:
            worker = subprocess.Popen([binary, '__cdp-page'], stdin=child)
        self.addCleanup(worker.wait, 5)
        self.addCleanup(worker.kill)
        self.reader = self.socket.makefile('rb')
        self.addCleanup(self.reader.close)
        self.socket.sendall(frame(2, 0, dict(op='open', id='abcdef', context='test',
                                            url='about:blank', config={})) +
                            frame(2, 1, dict(op='attach', win=0, sid='ab')))

    def enable(self):
        self.socket.sendall(frame(1, 1, dict(id=1, method='Page.enable')))
        self.replies(1)

    def read(self):
        header = self.reader.read(9)
        self.assertEqual(len(header), 9)
        size, kind, session = struct.unpack('<IBI', header)
        body = self.reader.read(size - 5)
        if kind == 0xf2:
            return dict(ready=body)
        return json.loads(body)

    def replies(self, last):
        replies = {}
        while last not in replies:
            r = self.read()
            if 'id' in r:
                self.assertNotIn('error', r)
                replies[r['id']] = r['result']
        return replies

    # A named link makes a popup without window.open's synchronous hold.
    # Its opener can therefore ask a question in the new window before
    # the outer page loop even knows that the window exists.
    early = """(()=>{
        const a=document.createElement('a');
        a.target='guest';a.href='about:blank';document.body.append(a);a.click();
        return window.open('','guest').confirm('hello');
    })()"""

    @staticmethod
    def guest(i, method, **params):
        return frame(1, 2, dict(id=i, method=method, params=params, sessionId='cd'))

    attach = frame(2, 2, dict(op='attach', win=1, sid='cd'))
    release = frame(2, 1, dict(op='run'))

    def test_guest_frame_tree_before_dismiss(self):
        self.enable()
        self.socket.sendall(command(2, self.early))
        popup = self.read()
        self.assertEqual(popup.get('op'), 'window')
        self.socket.sendall(self.attach + self.guest(3, 'Page.enable') + self.release)
        self.assertEqual(self.read()['id'], 3)
        self.assertEqual(self.read()['method'], 'Page.javascriptDialogOpening')
        self.socket.sendall(self.guest(4, 'Page.getFrameTree'))
        tree = self.read()
        self.assertEqual(tree['id'], 4)
        self.assertEqual(tree['result']['frameTree']['frame']['id'], popup['id'])
        # Don't send this until the tree reply has actually arrived.
        self.socket.sendall(self.guest(5, 'Page.handleJavaScriptDialog', accept=False))
        self.assertEqual(self.read()['id'], 5)
        self.assertEqual(self.read()['method'], 'Page.javascriptDialogClosed')
        self.assertIs(self.read()['result']['result']['value'], False)

    def transcript(self, arm, pending):
        self.enable()
        start = command(2, 'window.open(); 0' if arm == 'Go' else self.early)
        setup = self.attach
        if arm == 'Nobody':
            # Run without a listener. The tree proves attachment was seen.
            setup += self.guest(3, 'Page.getFrameTree') + self.release
        else:
            setup += self.guest(3, 'Page.enable') + self.release
        if arm == 'Queued':
            setup += self.guest(4, 'Network.enable')
        elif arm == 'Changed':
            setup += self.guest(4, 'Page.addScriptToEvaluateOnNewDocument', source='window.x=1')
        elif arm == 'Read':
            setup += self.guest(4, 'Page.getFrameTree')
        elif arm == 'Waiting':
            setup += command(4, '40+2')
        if arm not in ('Go', 'Nobody'):
            setup += self.guest(5, 'Page.handleJavaScriptDialog', accept=True)
        # Another command after the modal exit must not pass a deferred one.
        setup += command(6, '6')
        self.socket.sendall(start + (setup if pending else b''))
        popup = self.read()
        self.assertEqual(popup.get('op'), 'window')
        if not pending:
            self.socket.sendall(setup)
        result = []
        while True:
            msg = self.read()
            self.assertNotIn('error', msg)
            # Only cross-process identities and the clock differ. Keep
            # every event and reply in sequence, including the deferred
            # commands before our final fence.
            params = msg.get('params', {})
            if 'timestamp' in params:
                self.assertGreater(params['timestamp'], 0)
                params['timestamp'] = 'time'
            tree = msg.get('result', {}).get('frameTree', {})
            f = tree.get('frame') or params.get('frame')
            if f:
                self.assertEqual(f['id'], popup['id'])
                self.assertTrue(f['loaderId'])
                f['loaderId'] = 'loader'
            result.append(json.dumps(msg, sort_keys=True).replace(popup['id'], 'popup'))
            if msg.get('id') == 6:
                break
        ids = [json.loads(m)['id'] for m in result if 'id' in json.loads(m)]
        if arm in ('Go', 'Nobody'):
            self.assertEqual(ids, [3, 2, 6])
        elif arm == 'Waiting':
            self.assertEqual(ids, [3, 5, 2, 4, 6])
        else:
            self.assertEqual(ids, [3, 4, 5, 2, 6])
        return result

    def compare_guest(self, arm):
        arriving = self.transcript(arm, False)
        self.doCleanups()
        self.setUp()
        self.assertEqual(self.transcript(arm, True), arriving)

    def test_guest_nobody(self):
        self.compare_guest('Nobody')

    def test_guest_queued(self):
        self.compare_guest('Queued')

    def test_guest_changed(self):
        self.compare_guest('Changed')

    def test_guest_go(self):
        self.compare_guest('Go')

    def test_guest_read(self):
        self.compare_guest('Read')

    def test_guest_waiting(self):
        self.compare_guest('Waiting')

    def test_unannounced_dialog_keeps_its_command(self):
        # Attached, but no Page.enable. The last evaluation is a FIFO
        # fence: we can detect a dropped reply without waiting for timeout.
        self.socket.sendall(command(2, "confirm('hidden')") +
                            frame(1, 1, dict(id=3, method='Page.handleJavaScriptDialog',
                                             params=dict(accept=True))) +
                            command(4, '42'))
        replies = {}
        while 4 not in replies:
            r = self.read()
            self.assertNotEqual(r.get('method'), 'Page.javascriptDialogOpening')
            if 'id' in r:
                self.assertNotIn(r['id'], replies)
                replies[r['id']] = r
        self.assertEqual(list(replies), [2, 3, 4])
        self.assertIs(replies[2]['result']['result']['value'], False)
        self.assertIn('No dialog is showing', replies[3]['error']['message'])

    def batch(self, tail, cancel=False):
        self.enable()
        self.socket.sendall(command(2, "window.ran=0; window.t=setTimeout(()=>ran=confirm('queued'),0); 0") +
                            b''.join(command(i, '0') for i in range(3, 6)) +
                            command(6, 'clearTimeout(t);ran' if cancel else 'ran') + tail)

    def dialog_unload(self, sequence, expected):
        self.enable()
        start = "addEventListener('pagehide',()=>window.left=true);"
        calls = ','.join("confirm('q')" for _ in expected)
        buf = command(2, start + '[' + calls + ']')
        for i, op in enumerate(sequence, 3):
            if op == 'U':
                buf += frame(2, 0, dict(op='unload'))
            else:
                buf += frame(1, 1, dict(id=i, method='Page.handleJavaScriptDialog',
                                        params=dict(accept=op == 'A')))
        self.socket.sendall(buf + command(9, 'window.left || false'))
        replies = {}
        while 9 not in replies:
            r = self.read()
            if 'id' in r:
                self.assertNotIn(r['id'], replies)
                replies[r['id']] = r
        self.assertEqual(replies[2]['result']['result']['value'], expected)
        self.assertIs(replies[9]['result']['result']['value'], True)
        for i, op in enumerate(sequence, 3):
            if op != 'U':
                if i-3 < sequence.index('U'):
                    self.assertEqual(replies[i]['result'], {})
                else:
                    self.assertIn('No dialog is showing', replies[i]['error']['message'])

    def test_answer_before_unload(self):
        self.dialog_unload('AU', [True])

    def test_unload_before_answer(self):
        self.dialog_unload('UA', [False])

    def test_two_answers_before_unload(self):
        self.dialog_unload('ADU', [True, False, False])

    def test_answer_before_retire_reaches_ready(self):
        self.enable()
        ticket = struct.pack('<Q', 918)
        self.socket.sendall(command(2, "confirm('last')") +
                            frame(1, 1, dict(id=3, method='Page.handleJavaScriptDialog',
                                             params=dict(accept=True))) +
                            frame(0xf1, 0, ticket))
        results = self.replies(2)
        self.assertEqual(list(results), [3, 2])
        self.assertIs(results[2]['result']['value'], True)
        self.assertEqual(self.read(), dict(ready=ticket))

    def test_dont_batch_an_answer_across_tabs(self):
        self.enable()
        self.socket.sendall(command(2, "var a=document.createElement('a');a.target='p';"
                                       "a.href='about:blank';document.body.append(a);a.click();0"))
        while self.read().get('op') != 'window':
            pass
        self.socket.sendall(self.attach + command(4, '42') +
                            self.guest(5, 'Network.enable') + self.release + command(6, '0'))
        self.assertEqual(list(self.replies(6)), [4, 5, 6])

    def test_enable_in_expression_does_not_batch_previous_reply(self):
        self.enable()
        self.socket.sendall(command(2, '42') + command(3, "confirm('x')//.enable") +
                            frame(1, 1, dict(id=4, method='Page.handleJavaScriptDialog',
                                             params=dict(accept=False))))
        self.assertEqual(list(self.replies(3)), [2, 4, 3])

    def test_buffered_disable_releases_synchronous_xhr(self):
        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header('Content-Type', 'text/html')
                self.end_headers()
                self.wfile.write(b'ok')

            def log_message(self, *args):
                pass

        with http.server.HTTPServer(('127.0.0.1', 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever, args=(.02,))
            thread.start()
            try:
                self.enable()
                url = 'http://127.0.0.1:%d/' % server.server_port
                self.socket.sendall(frame(1, 1, dict(id=2, method='Page.navigate', params=dict(url=url))))
                while self.read().get('method') != 'Page.loadEventFired':
                    pass
                self.socket.sendall(frame(1, 1, dict(id=3, method='Fetch.enable', params={})))
                self.replies(3)
                self.socket.sendall(command(4, "var x=new XMLHttpRequest();"
                                            "x.open('GET','/ok',false);x.send();x.responseText") +
                                    frame(1, 1, dict(id=5, method='Fetch.disable')))
                replies = self.replies(4)
                self.assertEqual(list(replies), [5, 4])
                self.assertEqual(replies[4]['result']['value'], 'ok')
            finally:
                server.shutdown()
                thread.join()

    def test_retire_behind_fifth_command(self):
        ticket = struct.pack('<Q', 917)
        self.batch(frame(0xf1, 0, ticket))
        replies = self.replies(6)
        self.assertEqual(list(replies), [2, 3, 4, 5, 6])
        self.assertEqual(replies[6]['result']['type'], 'number')
        self.assertEqual(self.read(), dict(ready=ticket))

    def test_shared_popup_close_behind_fifth_command(self):
        self.enable()
        # The opener blocks while the popup is announced. Its run
        # control arrives by relay *after* the already buffered close.
        self.socket.sendall(command(2, "window.ran=0; window.t=setTimeout(()=>ran=1,0); window.open(); 0") +
                            b''.join(command(i, '0') for i in range(3, 6)) +
                            command(6, 'clearTimeout(t);ran') +
                            frame(2, 1, dict(op='close_window')))
        while True:
            msg = self.read()
            if msg.get('op') == 'window':
                break
        self.socket.sendall(frame(2, 1, dict(op='run')))
        self.assertEqual(self.replies(6)[6]['result']['value'], 0)

    def test_register_popup_before_routing_its_buffered_attach(self):
        self.enable()
        self.socket.sendall(command(2, 'window.open(); 0'))
        while self.read().get('op') != 'window':
            pass
        self.socket.sendall(frame(2, 2, dict(op='attach', win=1, sid='cd')) +
                            frame(2, 1, dict(op='run')))
        self.replies(2)
        self.socket.sendall(frame(1, 2, dict(id=3, method='Page.getFrameTree')))
        self.assertIn('frameTree', self.replies(3)[3])

    def test_unload_behind_fifth_command(self):
        self.batch(frame(2, 0, dict(op='unload')), cancel=True)
        self.assertEqual(self.replies(6)[6]['result']['type'], 'number')

    def test_dialog_can_see_buffered_answer(self):
        self.batch(frame(1, 1, dict(id=7, method='Page.handleJavaScriptDialog',
                                    params=dict(accept=True))))
        replies = self.replies(6)
        self.assertIn(7, replies)
        self.assertTrue(replies[6]['result']['value'])


if __name__ == '__main__':
    binary = sys.argv.pop(1)
    unittest.main()
