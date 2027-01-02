"""Classic wheel actions on local pages. Run with python3 tests/webdriver/wheel.py out/blood-browser."""
from http.client import HTTPConnection
import json
from pathlib import Path
import signal
import subprocess
import sys
from urllib.parse import quote


def command(method, path, body=None):
    http = HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        http.request(method, session + path, json.dumps(body) if body is not None else None,
                     {'Content-Type': 'application/json'})
        response = http.getresponse()
        value = json.loads(response.read())['value']
        assert response.status == 200, (method, path, response.status, value)
        return value
    finally:
        http.close()


def page(html):
    command('POST', '/url', {'url': 'data:text/html,' + quote('<!doctype html>' + html)})


def js(script, *args):
    return command('POST', '/execute/sync', dict(script=script, args=args))


def find(selector, root=''):
    return command('POST', root + '/element', dict(using='css selector', value=selector))


def element_path(element):
    return '/element/' + element['element-6066-11e4-a52e-4f735466cecf']


def position(element):
    path = element_path(element) + '/property/'
    return [command('GET', path + key) for key in ('scrollLeft', 'scrollTop')]


def scroll(origin, dx, dy, x=0, y=0, **options):
    return dict(type='scroll', origin=origin, x=x, y=y, deltaX=dx, deltaY=dy, **options)


def send_actions(sources):
    result = command('POST', '/actions', dict(actions=sources))
    assert result is None, result


def perform(*steps, other=None):
    sources = [dict(type='wheel', id='wheel', actions=steps)]
    if other:
        sources.append(other)
    send_actions(sources)


def inputs():
    page("""
        <style>body {margin:0;width:3000px;height:3000px}
          #box {overflow:auto;width:100px;height:100px}
          #fill {width:600px;height:1000px}</style>
        <div id=box><div id=fill></div></div>
        <script>
          window.seen = [];
          box.addEventListener('wheel', e => seen.push([
            e.target.id, e.clientX, e.clientY, e.deltaX, e.deltaY, e.deltaZ,
            e.deltaMode, e.button, e.buttons, e.shiftKey, e.isTrusted, e.cancelable
          ]));
        </script>
    """)
    box = find('#box')
    for dx, dy in ((50, 0), (0, 60), (70, 80)):
        js('box.scrollTo(0, 0)')
        perform(scroll(box, dx, dy))
        actual = position(box)
        assert actual == [dx, dy], actual
        events = js('return seen.splice(0)')
        assert events == [['fill', 50, 50, dx, dy, 0, 0, 0, 0, False, True, True]], events

    # Keep Shift held during the scroll. The number of frames can vary.
    pause = dict(type='pause', duration=20)
    keys = [dict(type='keyDown', value='\ue008'), pause, dict(type='keyUp', value='\ue008')]
    perform(pause, scroll('viewport', -35, -45, 25, 35, duration=100),
            other=dict(type='key', id='keys', actions=keys))
    events = js('return seen')
    assert all(e[1:3] == [25, 35] and e[9] for e in events), events
    assert [sum(e[i] for e in events) for i in (3, 4)] == [-35, -45], events
    assert position(box) == [35, 35]
    js('box.addEventListener("wheel", e => e.preventDefault(), {once:true})')
    perform(scroll(box, 10, 20))
    assert position(box) == [35, 35]
    perform(scroll('viewport', 30, 40, 200, 200))
    assert js('return [scrollX, scrollY]') == [30, 40]


def shadow_scrollers():
    for mode in ('open', 'closed'):
        page(f"""
            <style>body {{margin:0;height:3000px}}</style>
            <div id="outer" style="width:100px;height:100px;overflow:auto">
              <div id="host"></div>
              <div style="height:500px"></div>
            </div>
            <script>
              const root = host.attachShadow({{mode:'{mode}'}});
              root.innerHTML = '<div id="box" style="width:100px;height:100px;overflow:scroll">' +
                '<slot><div style="width:600px;height:1000px"></div></slot></div>';
            </script>
        """)
        shadow = command('GET', element_path(find('#host')) + '/shadow')
        box = find('#box', '/shadow/' + shadow['shadow-6066-11e4-a52e-4f735466cecf'])
        perform(scroll(box, 55, 75))
        assert position(box) == [55, 75], mode

        # Replace the fallback with light DOM. Its DOM parent is outside the scroller.
        js('host.innerHTML = \'<div style="width:600px;height:1000px"></div>\'')
        perform(scroll(box, 15, 5))
        actual = position(box)
        assert actual == [70, 80], (mode, actual)

        # A swipe over the same slotted child must respect the inner box's touch policy.
        swipe = dict(type='pointer', id='finger', parameters=dict(pointerType='touch'), actions=[
            dict(type='pointerMove', x=50, y=80), dict(type='pointerDown', button=0),
            dict(type='pointerMove', x=50, y=20), dict(type='pointerUp', button=0),
        ])
        for policy, top in (('none', 80), ('auto', 140)):
            js('arguments[0].style.setProperty("touch-action", arguments[1])', box, policy)
            send_actions([swipe])
            actual = position(box)
            assert actual == [70, top], (mode, policy, actual)

        # At the inner limit the next turn should scroll the host's ancestor.
        js('arguments[0].scrollTop = 900', box)
        perform(scroll('viewport', 0, 30, 50, 50))
        assert position(find('#outer')) == [0, 30], mode
        assert js('return scrollY') == 0


def frames():
    # A frame with no scroll range passes the wheel to its enclosing scroller.
    page("""
        <div id="box" style="width:250px;height:150px;overflow:auto">
          <iframe srcdoc="foo" style="width:200px;height:100px"></iframe>
          <div style="width:2000px;height:2000px"></div>
        </div>
    """)
    perform(scroll(find('iframe'), 60, 80, duration=100))
    actual = position(find('#box'))
    assert actual == [60, 80], actual

    page("""<iframe srcdoc="<body style='margin:0;width:2000px;height:2000px'>"></iframe>""")
    command('POST', '/frame', dict(id=find('iframe')))
    perform(scroll('viewport', 20, 30, 45, 55))
    assert js('return [scrollX, scrollY]') == [20, 30]
    command('POST', '/frame', dict(id=None))
    assert js('return [scrollX, scrollY]') == [0, 0]


def deadline(signum, frame):
    raise TimeoutError('wheel actions test deadline')


def main():
    global session, port
    session = ''
    signal.signal(signal.SIGALRM, deadline)
    service = subprocess.Popen([str(Path(sys.argv[1]).resolve()), '--port=0'],
                               stderr=subprocess.PIPE, text=True)
    try:
        signal.alarm(30)
        line = next(line for line in service.stderr if 'WebDriver listening on ' in line)
        port = int(line.rsplit(':', 1)[1])
        info = command('POST', '/session', dict(capabilities={'alwaysMatch': {'browserName': 'chrome'}}))
        session = '/session/' + info['sessionId']
        inputs()
        frames()
        shadow_scrollers()
        command('DELETE', '')
    finally:
        signal.alarm(0)
        service.terminate()
        try:
            service.wait(timeout=5)
        except subprocess.TimeoutExpired:
            service.kill()
            service.wait()


if __name__ == '__main__':
    main()
    print('Classic wheel actions passed')
