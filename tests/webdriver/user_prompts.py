"""Classic user prompts: python3 tests/webdriver/user_prompts.py ./out/blood-browser"""
from http.client import HTTPConnection
import json
from pathlib import Path
from queue import Queue
import subprocess
import sys
from threading import Thread
from time import monotonic, sleep
from urllib.parse import quote


def command(method, path, data=None, status=200):
    http = HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        body = json.dumps(data) if data is not None else None
        http.request(method, path, body, {'Content-Type': 'application/json'})
        reply = http.getresponse()
        value = json.loads(reply.read())['value']
        assert reply.status == status, (method, path, reply.status, value)
        return value
    finally:
        http.close()


def script(session, code, *args):
    return command('POST', session + '/execute/sync', dict(script=code, args=args))


def wait_for_script(session, condition):
    deadline = monotonic() + 5
    while not script(session, 'return ' + condition):
        assert monotonic() < deadline, condition
        sleep(0.01)


def check(session, behavior, kind, endpoint):
    normal = command('POST', session + '/window/rect', dict(width=800, height=600))
    assert script(session, 'return document.fullscreenElement === null')
    source = script(session, 'return document.documentElement.outerHTML')
    message = 'cheese "and" crackers\n' + kind
    script(session, f'window.answer = "pending"; window.answer = {kind}(arguments[0])', message)
    assert command('GET', session + '/alert/text') == message

    success = behavior in ('accept', 'dismiss')
    status = 200 if success else 500
    if endpoint == 'source':
        value = command('GET', session + '/source', status=status)
    else:
        value = command('POST', session + '/window/fullscreen', {}, status=status)
    if not success:
        assert value['error'] == 'unexpected alert open' and value['data']['text'] == message, value
    if behavior == 'ignore':
        assert command('GET', session + '/alert/text') == message
        command('POST', session + '/alert/dismiss', {})
    assert command('GET', session + '/alert/text', status=404)['error'] == 'no such alert'
    accepted = behavior in ('accept', 'accept and notify')
    expected = {'alert': None, 'confirm': accepted, 'prompt': '' if accepted else None}
    answer = script(session, 'return window.answer')
    assert type(answer) is type(expected[kind]) and answer == expected[kind], (answer, expected[kind])

    rect = command('GET', session + '/window/rect')
    if success and endpoint == 'fullscreen':
        assert value == rect and rect != normal, (value, rect, normal)
        assert script(session, 'return document.webkitIsFullScreen && '
                               'document.fullscreenElement === document.documentElement'), 'not fullscreen'
        command('POST', session + '/frame', dict(id=0))
        try:
            assert script(session, 'return document.fullscreenElement === null'), 'child is fullscreen'
        finally:
            command('POST', session + '/frame', dict(id=None))
    else:
        assert rect == normal and script(session, 'return document.fullscreenElement === null')
        if success:
            assert value == source, (value, source)


def check_source(session):
    command('POST', session + '/frame', dict(id=0))
    script(session, 'confirm("change"); document.body.textContent = "resumed"')
    source = command('GET', session + '/source')
    assert 'resumed' in source and source == script(session, 'return document.documentElement.outerHTML'), source
    command('POST', session + '/frame', dict(id=None))
    script(session, 'document.documentElement.remove()')
    assert script(session, 'return !!document.doctype && document.lastChild.nodeType === 8')
    assert command('GET', session + '/source') == ''

    xml = '<!--outside--><html xmlns="http://www.w3.org/1999/xhtml"><body/></html>'
    command('POST', session + '/url', dict(url='data:application/xhtml+xml,' + quote(xml)))
    source = command('GET', session + '/source')
    assert 'outside' not in source and source == script(session, 'return document.documentElement.outerHTML')

    def whole_document():
        source = command('GET', session + '/source')
        assert '<!--outside-->' in source and source == script(
            session, 'return new XMLSerializer().serializeToString(document)'), source

    assert script(session, '''
        document.body.setAttribute("xmlns", "urn:test");
        return document.body.getAttributeNode("xmlns").namespaceURI === null;
    ''')
    whole_document()
    script(session, 'document.body.removeAttribute("xmlns")')
    script(session, 'document.documentElement.appendChild(document.createComment("a--b"))')
    whole_document()


def enter_frame_fullscreen(session):
    command('POST', session + '/frame', dict(id=0))
    script(session, '''
        document.body.innerHTML = "<button>Enter</button>";
        document.querySelector("button").onclick = () => document.body.requestFullscreen();
    ''')
    button = command('POST', session + '/element', dict(using='css selector', value='button'))
    element = button['element-6066-11e4-a52e-4f735466cecf']
    command('POST', session + '/element/' + element + '/click', {})
    assert script(session, 'return document.fullscreenElement === document.body && document.body.matches(":fullscreen")')


def check_frame_retirement(session):
    # Observe the original element while its document is still reachable.
    enter_frame_fullscreen(session)
    command('POST', session + '/frame', dict(id=None))
    assert script(session, '''
        window.frame = document.querySelector("iframe");
        window.oldBody = frame.contentDocument.body;
        return oldBody.matches(":fullscreen");
    ''')
    script(session, 'frame.contentWindow.location.href = "about:blank"')
    wait_for_script(session, 'frame.contentDocument && frame.contentDocument !== oldBody.ownerDocument')
    assert script(session, '''
        return !oldBody.matches(":fullscreen") && !oldBody.ownerDocument.fullscreenElement
            && !frame.contentDocument.fullscreenElement;
    ''')

    script(session, 'frame.srcdoc = "<iframe srcdoc=inner></iframe>"')
    wait_for_script(session, '!!frame.contentDocument?.querySelector("iframe")?.contentDocument?.body')
    command('POST', session + '/frame', dict(id=0))
    enter_frame_fullscreen(session)
    command('POST', session + '/frame', dict(id=None))
    assert script(session, '''
        const inner = frame.contentDocument.querySelector("iframe").contentDocument;
        const body = inner.body;
        if (!body.matches(":fullscreen")) return false;
        frame.remove();
        return !body.matches(":fullscreen") && !inner.fullscreenElement;
    ''')
    # Pass the retired-document retention limit before the next top-level exit.
    script(session, '''
        window.oldBody = null;
        for (let i = 0; i < 16; ++i) {
            const child = document.createElement("iframe");
            document.body.appendChild(child);
            child.remove();
        }
    ''')


def check_fullscreen(session, page):
    def window(action, data=None):
        return command('POST', session + '/window/' + action, data or {})

    normal = window('rect', dict(x=25, y=40, width=780, height=520))

    def restored():
        rect = command('GET', session + '/window/rect')
        assert rect == normal, (rect, normal)
        size = script(session, 'return [screenX, screenY, innerWidth, innerHeight, document.fullscreen]')
        assert size == [25, 40, 780, 520, False], size

    command('POST', session + '/url', dict(url=page))
    script(session, '''
        window.events = [];
        document.addEventListener("fullscreenchange", () => events.push(["full", document.fullscreen]));
        window.addEventListener("resize", () => events.push(["resize", document.fullscreen]));
        document.addEventListener("visibilitychange", () => events.push(["visible", document.fullscreen]));
    ''')
    for action in ('rect', 'maximize', 'minimize'):
        window('rect', normal)
        script(session, 'events.length = 0')
        rect = window('fullscreen')
        assert window('fullscreen') == rect
        assert script(session, 'return events.filter(e => e[0] === "full")') == [['full', True]]
        script(session, 'events.length = 0')
        window(action, normal if action == 'rect' else {})
        events = script(session, 'return events')
        assert events[0] == ['full', False] and all(not full for _, full in events), (action, events)
        if action != 'maximize':
            assert ['resize', False] in events, (action, events)
        if action == 'minimize':
            assert ['visible', False] in events, events

    window('rect', normal)
    enter_frame_fullscreen(session)
    window('fullscreen')
    assert script(session, 'return document.fullscreenElement === document.body')
    window('rect', normal)
    assert script(session, 'return !document.fullscreenElement && !document.body.matches(":fullscreen")')
    command('POST', session + '/frame', dict(id=None))
    restored()

    window('fullscreen')
    sizes = script(session, '''
        let atEvent;
        document.addEventListener("fullscreenchange", () => {
            atEvent = [innerWidth, innerHeight];
        }, {once: true});
        return document.exitFullscreen().then(() => [atEvent, [innerWidth, innerHeight]]);
    ''')
    assert sizes == [[780, 520], [780, 520]], sizes
    restored()
    check_frame_retirement(session)
    window('fullscreen')
    script(session, 'return document.exitFullscreen()')
    restored()
    command('POST', session + '/url', dict(url=page))

    # A retired child's queued request must not consume the top document's exit job.
    window('fullscreen')
    script(session, '''
        const child = document.querySelector("iframe");
        child.contentDocument.body.webkitRequestFullscreen();
        child.remove();
        return document.exitFullscreen();
    ''')
    restored()
    window('fullscreen')
    size = script(session, '''
        const original = document.documentElement;
        document.open();
        document.write("<p>reopened</p>");
        document.close();
        return [innerWidth, innerHeight, original.matches(":fullscreen"), document.body.textContent];
    ''')
    assert size == [780, 520, False, 'reopened'], size
    restored()
    window('fullscreen')
    script(session, 'location.href = arguments[0]', "javascript:'<p>replaced</p>'")
    wait_for_script(session, 'document.body?.textContent === "replaced"')
    restored()
    window('fullscreen')
    script(session, 'document.documentElement.remove()')
    restored()
    command('POST', session + '/url', dict(url=page))
    window('fullscreen')
    command('POST', session + '/url', dict(url='data:text/html,<p>new document</p>'))
    restored()


def run():
    page = 'data:text/html,' + quote('<!doctype html><!--outside--><iframe srcdoc="inside"></iframe>')
    failures = []
    print('behavior              source  fullscreen  (alert, confirm, prompt)')
    for behavior in ('accept', 'dismiss', 'ignore', 'accept and notify', 'dismiss and notify', 'default'):
        caps = {} if behavior == 'default' else {'unhandledPromptBehavior': behavior}
        info = command('POST', '/session', dict(capabilities=dict(alwaysMatch=caps)))
        session = '/session/' + info['sessionId']
        try:
            command('POST', session + '/url', dict(url=page))
            row = []
            for endpoint in ('source', 'fullscreen'):
                results = ''
                for kind in ('alert', 'confirm', 'prompt'):
                    try:
                        check(session, behavior, kind, endpoint)
                        results += '.'
                    except AssertionError as error:
                        failures.append((behavior, endpoint, kind, str(error)))
                        results += 'F'
                row.append(results)
            print(f'{behavior:21} {row[0]:7} {row[1]}')
        finally:
            command('DELETE', session)
    for failure in failures:
        print(*failure)
    assert not failures, f'{len(failures)} of 36 user prompt cases failed'
    print('36 user prompt cases passed')
    info = command('POST', '/session', dict(capabilities=dict(alwaysMatch={'unhandledPromptBehavior': 'dismiss'})))
    session = '/session/' + info['sessionId']
    try:
        command('POST', session + '/url', dict(url=page))
        check_source(session)
        check_fullscreen(session, page)
    finally:
        command('DELETE', session)
    print('Page source and fullscreen lifecycle checks passed')


def read_endpoint():
    for line in service.stderr:
        if 'WebDriver listening on ' in line:
            endpoint.put(int(line.rsplit(':', 1)[-1]))
            return
    endpoint.put(None)


service = subprocess.Popen([str(Path(sys.argv[1]).resolve()), '--verbose', '--port=0'],
                           stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True)
try:
    endpoint = Queue()
    Thread(target=read_endpoint, daemon=True).start()
    port = endpoint.get(timeout=10)
    assert port, 'WebDriver exited before announcing its endpoint'
    run()
finally:
    if service.poll() is None:
        service.terminate()
        try:
            service.wait(timeout=5)
        except subprocess.TimeoutExpired:
            service.kill()
            service.wait(timeout=5)
