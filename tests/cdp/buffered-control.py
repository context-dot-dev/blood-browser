"""One write to the private page socket, without timing the front's batching.
python3 tests/cdp/buffered-control.py /path/to/blood-browser
"""
import json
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
        self.socket.sendall(frame(2, 0, dict(op='open', id='abc', context='test',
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
