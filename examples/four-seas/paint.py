"""用编辑器自己的笔刷把「四幅海」的画重画一遍，写进 source/ 的造型文件夹。

先开着编辑器的开发服务器，再运行：python paint.py [http://localhost:5173/]
画的内容在 paint.js：每张图都是分好图层的位图造型，在造型编辑器里能接着改。
"""
import base64
import pathlib
import sys

from playwright.sync_api import sync_playwright

here = pathlib.Path(__file__).parent
url = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:5173/'
folders = {'sea': here / 'source/主场景/stage/造型', 'boat': here / 'source/主场景/小船/造型'}

with sync_playwright() as pw:
    browser = pw.chromium.launch(headless=True, args=['--enable-unsafe-swiftshader'])
    try:
        page = browser.new_page(viewport={'width': 1400, 'height': 900}, locale='zh-CN')
        page.on('pageerror', lambda e: print('页面报错', str(e)[:300]))
        page.goto(url, wait_until='domcontentloaded', timeout=120000)
        page.wait_for_function('window.__engine?.vm', timeout=120000)
        page.add_script_tag(path=str(here / 'paint.js'), type='module')
        page.wait_for_function('window.paintSeas', timeout=120000)
        for index in range(page.evaluate('() => window.paintSeas.length')):
            made = page.evaluate('i => window.paintSeas[i]()', index)
            folder = folders[made['set']]
            folder.mkdir(parents=True, exist_ok=True)
            (folder / f"{made['name']}.png").write_bytes(base64.b64decode(made['data']))
            print(made['set'], made['name'], made['layers'], '层', len(made['data']) * 3 // 4 // 1024, 'KB', flush=True)
    finally:
        browser.close()
