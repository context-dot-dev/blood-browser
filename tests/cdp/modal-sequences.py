"""Private page-wire differential. python3 tests/cdp/modal-sequences.py BIN [max-length]

For each word exercise two fresh assignments. Send the word in the
evaluation's socket write, or wait for dialog/window announcement first.
R is terminal: a byte following retirement would be a framing error.
"""
import itertools
import json
from pathlib import Path
import runpy
import socket
import struct
import subprocess
import sys

helpers = runpy.run_path(str(Path(__file__).with_name('buffered-control.py')))
frame, command = helpers['frame'], helpers['command']
ticket = struct.pack('<Q', 719)
retire = frame(241, 0, ticket)


class Worker:
    def __init__(self, binary):
        self.binary = binary
        self.proc = None

    def close(self):
        if self.proc is not None:
            self.stream.close()
            self.sock.close()
            status = self.proc.wait(timeout=5)
            assert status == 0, status
            self.proc = None

    def read(self):
        header = self.stream.read(9)
        if not header:
            return None
        size, kind, session = struct.unpack('<IBI', header)
        body = self.stream.read(size - 5)
        if kind == 242:
            assert body == ticket
            return 'ready'
        return json.loads(body)

    def start(self):
        if self.proc is None:
            self.sock, child = socket.socketpair()
            self.sock.settimeout(4)
            with child:
                self.proc = subprocess.Popen([self.binary, '__cdp-page'], stdin=child)
            self.stream = self.sock.makefile('rb')
        self.sock.sendall(frame(2, 0, dict(op='open', id='abcdef', context='test',
                                            url='about:blank', config={})) +
                          frame(2, 1, dict(op='attach', win=0, sid='ab')) +
                          frame(2, 3, dict(op='attach', win=0, sid='ef')) +
                          frame(1, 1, dict(id=1, method='Page.enable')) +
                          command(2, "var link=document.createElement('a');"
                                  "link.target='other';link.href='about:blank';"
                                  "document.body.append(link);link.click();0"))
        # Window 1 is real but never the modal target. Window 2, if
        # present, is our guest. Session 3 is a second client of the opener.
        while True:
            msg = self.read()
            if msg.get('op') == 'window':
                self.other = msg['id']
                break
        self.sock.sendall(frame(2, 1, dict(op='run')) + command(3, '1'))
        while self.read().get('id') != 3:
            pass

    def case(self, mode, word, pending):
        self.start()
        guest = mode != 'main'
        session = 2 if guest else 1
        ids = {4}
        setup = b''
        prefix = ''
        release = frame(2, 2, dict(op='run'))
        if guest:
            prefix = ("link.target='guest';link.click();const w=window.open('','guest');"
                      if mode != 'hold' else 'const w=window.open();')
            setup += frame(2, 2, dict(op='attach', win=2, sid='cd'))
            if mode != 'nobody':
                setup += frame(1, 2, dict(id=5, method='Page.enable', sessionId='cd'))
                ids.add(5)
            if mode != 'hold':
                setup += release
        target = 'w.' if guest else ''
        script = prefix + 'return [' + ','.join(target + call for call in
            ["confirm('first')", "prompt('second','default')", "confirm('third')"]) + ']'
        start = command(4, '(()=>{' + script + '})()')
        def item(i, op):
            if op == 'R':
                return retire
            if op in 'UOC':
                window = (2 if guest else 0) if op == 'U' else (0 if guest and op == 'O' else 1)
                return frame(2, window,
                             dict(op='close_window' if op == 'C' else 'unload'))
            ids.add(i)
            method, params = {
                'A': ('Page.handleJavaScriptDialog', dict(accept=True)),
                'D': ('Page.handleJavaScriptDialog', dict(accept=False)),
                'P': ('Page.handleJavaScriptDialog', dict(accept=True, promptText='text')),
                'Q': ('Runtime.evaluate', dict(expression=str(i))),
                'X': ('Runtime.evaluate', dict(expression=str(i))),
                # This answer belongs to the opener, not the guest.
                'Y': ('Page.handleJavaScriptDialog', dict(accept=True)),
                'T': ('Page.getFrameTree', {}),
                'E': ('Network.enable', {}),
                'S': ('Page.addScriptToEvaluateOnNewDocument', dict(source='window.foo=1')),
            }[op]
            dest = 3 if op in 'XY' else session
            return frame(1, dest, dict(id=i, method=method, params=params,
                                      sessionId={1:'ab',2:'cd',3:'ef'}[dest]))

        setup += b''.join(item(i, op) for i, op in enumerate(word, 10))
        if not word.endswith('R'):
            if mode == 'hold':
                setup += release
            if 'U' not in word and mode != 'nobody':
                # Finish any unanswered dialogs without timers.
                for j in range(3 - sum(c in ('ADP' if guest else 'ADPY') for c in word)):
                    setup += item(20+j, 'D')
        self.sock.sendall(start + (setup if pending else b''))
        sent = pending
        retired = word.endswith('R')
        answers = {}
        events = []
        names = {self.other: 'other', 'abcdef': 'opener'}
        # Cleanup isn't part of the word. Do not pipeline an extra
        # evaluation behind release: it could race about:blank's load.
        # Compare the entire sequence, including all lifecycle events,
        # before retiring the target.
        loaded = mode != 'hold'
        while True:
            if not retired and loaded and ids == answers.keys():
                self.sock.sendall(retire)
                retired = True
            msg = self.read()
            if msg is None or msg == 'ready':
                assert retired, (mode, word, 'early exit', answers)
                if msg is None:
                    self.close()
                break
            if not sent and (msg.get('op') == 'window' if guest else
                             msg.get('method') == 'Page.javascriptDialogOpening'):
                self.sock.sendall(setup)
                sent = True
            if 'op' in msg:
                if msg['op'] == 'window':
                    names[msg['id']] = 'guest'
                continue
            # Normalize only fresh frame/loader identities and clock stamps.
            params = msg.get('params', {})
            tree = msg.get('result', {}).get('frameTree', {})
            f = tree.get('frame') or params.get('frame')
            if f:
                f['id'] = names[f['id']]
                assert f['loaderId']
                f['loaderId'] = 'loader'
            if params.get('frameId'):
                params['frameId'] = names[params['frameId']]
            if 'timestamp' in params:
                params['timestamp'] = 'time'
            if 'id' in msg:
                i = msg['id']
                assert i in ids and i not in answers, (mode, word, msg)
                answers[i] = msg
                events.append(i)
            else:
                if msg.get('method') == 'Page.frameStoppedLoading' and msg.get('sessionId') == 'cd':
                    loaded = True
                events.append(msg)
        assert ids == answers.keys(), (mode, word, pending, ids - answers.keys(), answers)
        # Also check an independent oracle: at most three answers,
        # only before the first unload/retire, from this target.
        eligible = '' if mode == 'nobody' else ('ADP' if guest else 'ADPY')
        ops = [c for c in word.split('U')[0] if c in eligible] + list('DDD')
        expected = [ops[0] != 'D', {'P':'text','D':None}.get(ops[1], ''), ops[2] != 'D']
        assert answers[4]['result']['result']['value'] == expected, (expected, answers)
        return answers, events


def words(alphabet, limit):
    for size in range(1, limit + 1):
        for prefix in itertools.product(alphabet, repeat=size-1):
            for last in alphabet + 'R':
                yield ''.join(prefix) + last


def compare(worker, mode, word):
    a, ea = worker.case(mode, word, True)
    b, eb = worker.case(mode, word, False)
    assert a == b, (mode, word, a, b)
    # A decisive close can skip the last opening/default-close pair.
    if ea != eb:
        assert 'U' in word or 'R' in word, (mode, word, ea, eb)
        i = next(i for i, (x, y) in enumerate(zip(ea, eb)) if x != y)
        assert eb[:i] + eb[i+2:] == ea, (mode, word, ea, eb)
        assert eb[i]['method'] == 'Page.javascriptDialogOpening'
        assert eb[i+1]['method'] == 'Page.javascriptDialogClosed'
        assert not eb[i+1]['params']['result']


if __name__ == '__main__':
    worker = Worker(sys.argv[1])
    limit = int(sys.argv[2]) if len(sys.argv)>2 else 4
    try:
        # Early popup and window.open also exercise Read, Queued,
        # Changed and Waiting. Release with/without a listener covers
        # Go (hold) and Nobody (early with no subscriber).
        for mode in sys.argv[3:] or ['main','early','hold','nobody']:
            count = 0
            for word in words('ADPQXYUOC' + ('' if mode == 'main' else 'TES'), limit):
                try:
                    compare(worker, mode, word)
                except Exception:
                    print('failed:', mode, word, flush=True)
                    raise
                count += 1
            print(mode, count, 'pairs passed', flush=True)
    finally:
        worker.close()
