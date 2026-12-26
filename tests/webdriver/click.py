"""Classic element clicks use the center of the visible part, even in a shadow tree."""
from pathlib import Path
import sys
from urllib.parse import quote

from selenium import webdriver
from selenium.common.exceptions import ElementClickInterceptedException
from selenium.webdriver.chrome.service import Service
from selenium.webdriver.common.by import By


options = webdriver.ChromeOptions()
options.add_argument("--headless")
with webdriver.Chrome(service=Service(str(Path(sys.argv[1]).resolve())), options=options) as d:
    d.get("data:text/html," + quote("""
        <!doctype html>
        <style>
          body { margin: 0 }
          #host { position: absolute; top: calc(100vh - 8px); width: 100px; height: 100px }
          #box { height: 60px; overflow: auto }
          button { margin-top: 200px }
        </style>
        <div id=host></div>
        <div id=box><button onclick="window.pressed=true">Press</button></div>
        <script>
          const inner = document.createElement('div');
          document.getElementById('host').attachShadow({mode:'open'}).append(inner);
          inner.attachShadow({mode:'open'}).innerHTML = '<div style="height:100px"></div>';
          window.clicks = [];
          inner.addEventListener('click', e => clicks.push([scrollY, innerHeight - e.clientY]));
        </script>
    """))
    host = d.find_element(By.ID, "host")
    host.click()
    assert d.execute_script("return clicks") == [[0, 4]]
    # The button intersects the outer viewport but is clipped by the scrollport.
    d.find_element(By.TAG_NAME, "button").click()
    assert d.execute_script("return window.pressed && document.getElementById('box').scrollTop > 0")
    for kind in ("div", "iframe", "dialog"):
        d.execute_script("""
            scrollTo(0, 0);
            const cover = document.createElement(arguments[0]);
            cover.id = 'cover';
            if (arguments[0] !== 'dialog')
                cover.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:5';
            document.body.append(cover);
            if (arguments[0] === 'dialog') cover.showModal();
        """, kind)
        try:
            host.click()
            raise AssertionError(f"{kind} overlay did not intercept the click")
        except ElementClickInterceptedException:
            pass
        assert d.execute_script("return [scrollY, clicks.length]") == [0, 1], kind
        d.execute_script("document.getElementById('cover').remove()")
print("classic element click checks passed")
