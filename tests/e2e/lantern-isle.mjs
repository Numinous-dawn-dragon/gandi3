// SPDX-License-Identifier: MIT
// Exercise the shipped project through stage input, without setting game variables.
import {fileURLToPath} from 'node:url';
import {boot, checker, launch, loadSb3, sleep} from './lib.mjs';

const {page, browser} = await launch({width: 1280, height: 770});
const {check, finish} = checker();
const file = fileURLToPath(new URL('../../examples/engine/lantern-isle.sb3', import.meta.url));
const waitFor = (fn, ...args) => page.waitForFunction(fn, {timeout: 15000}, ...args);
const point = (name, dx = 0, dy = 0) => page.evaluate((ref, x, y) => {
    const rt = window.__engine.vm.runtime;
    const tree = rt.gameUI.current;
    const [cx, cy] = tree.position(tree.get(ref));
    const box = document.querySelector('.stage-stack').getBoundingClientRect();
    return [box.x + (0.5 + (cx + x) / rt.stageWidth) * box.width,
        box.y + (0.5 + (y - cy) / rt.stageHeight) * box.height];
}, name, dx, dy);
const click = async name => {
    await page.mouse.click(...await point(name));
    await sleep(400);
};
const mode = async name => {
    await waitFor(n => window.valueOfStage('模式') === n, name);
    await sleep(380);
};
try {
    await boot(page);
    await loadSb3(page, file);
    await page.click('.stage-panel button[title="全屏"],.stage-panel button[title="Fullscreen"]');
    await page.waitForSelector('.stage-panel.is-fullscreen');
    const assets = await page.evaluate(async () => {
        const rt = window.__engine.vm.runtime;
        window.valueOfStage = (name, type = '') => rt.getTargetForStage().lookupVariableByNameAndType(name, type)?.value;
        window.uiNode = name => rt.gameUI.current.get(name);
        const {callTool} = await import('/src/agent/tools.tsx');
        const files = await callTool('list_files', {includeRig: true});
        const read = kind => callTool('read_file', {ref: files.find(f => f.kind === kind).id, full: true});
        const font = await read('font');
        const chart = await callTool('read_file', {ref: files.find(f => f.path.includes('/星图~')).id});
        const input = await callTool('read_file', {ref: '/输入.json'});
        return [font.encoding, font.content.length, chart.content.includes('<metadata id="gandi-ui">'),
            JSON.parse(input.content).actions.length, rt.getSpriteTargetByName('海风').getCostumes().filter(c => c.gandiUI).length];
    });
    check('CLI exposes font bytes, UI design, input bindings and ten UI costumes',
        assets[0] === 'base64' && assets[1] > 1000 && assets[2] && assets[3] === 12 && assets[4] === 10, assets.join(' '));
    await page.evaluate(() => window.__engine.vm.greenFlag());
    await mode('标题');
    await sleep(800);
    await click('首/登岛');
    await mode('行走');
    await page.evaluate(() => {
        window.addEventListener('contextmenu', e => { window.menuPrevented = e.defaultPrevented; }, {once: true});
    });
    const area = await page.$eval('.stage-stack', node => {
        const r = node.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
    });
    await page.mouse.click(...area, {button: 'right'});
    await waitFor(() => window.menuPrevented !== undefined);
    check('right-click action suppresses the stage context menu', await page.evaluate(() => window.menuPrevented));
    const world = await page.evaluate(() => {
        const rt = window.__engine.vm.runtime;
        const c = rt.ext_gandiPhysics.controller;
        const body = name => c.targets.get(rt.getSpriteTargetByName(name).id).record.config;
        const shore = body('灯屿岸线').shapes;
        const foot = body('阿桐').shapes[0];
        return {
            depth: ['风铃屋', '阿槐', '香樟1', '阿桐'].every(name => c.depth.isOn(rt.getSpriteTargetByName(name))),
            curve: shore.length === 64 && shore.every(s => s.type === 'polygon' && s.vertices.length === 4),
            round: foot.type === 'circle' && foot.radius > 0
        };
    });
    check('characters, trees and houses participate in depth sorting', world.depth);
    check('continuous island boundary and round player feet', world.curve && world.round);
    await page.keyboard.down('q');
    await mode('盘');
    await page.mouse.move(...await point('盘/格2'));
    await waitFor(() => window.valueOfStage('选格') === 2);
    await page.keyboard.up('q');
    await mode('行走');
    check('radial selection', await page.evaluate(() => window.valueOfStage('工具') === 2));
    await click('田/手册');
    await mode('册');
    await click('册/风物');
    await waitFor(() => window.uiNode('册/图鉴').maxScroll > 0);
    await page.mouse.move(...await point('册/图鉴'));
    await page.mouse.wheel({deltaY: 170});
    await waitFor(() => window.uiNode('册/图鉴').p.scroll > 0);
    check('scrolling data template', await page.evaluate(() => window.uiNode('册/图鉴').p.clip));
    await click('册/按键');
    await click('册/键4');
    await page.keyboard.press('u');
    await waitFor(() => String(window.valueOfStage('工键')).toUpperCase() === 'U');
    await click('册/还原');
    await waitFor(() => String(window.valueOfStage('工键')).toUpperCase() === 'J');
    check('rebind and restore tool action', true);
    await click('册/航线');
    await click('册/星图');
    await mode('星');
    const route = await page.evaluate(() => {
        const list = key => window.valueOfStage(key, 'list');
        return list('星横').map((x, i) => [x - 200, list('星纵')[i] - 106]);
    });
    for (const drag of [true, false]) {
        if (!drag) await click('星/重来');
        for (const [i, offset] of route.entries()) {
            const pos = await point('星/测绘', ...offset);
            if (drag) {
                await page.mouse.move(...pos, {steps: 4});
                if (i === 0) await page.mouse.down();
            } else await page.mouse.click(...pos);
            await waitFor(n => window.valueOfStage('星序') === n, i + 1).catch(async error => {
                const state = await page.evaluate(() => ['星序', '模式', '钱'].map(n => window.valueOfStage(n)));
                throw new Error(`Trace step ${i + 1} (drag=${drag}) at ${pos}, received ${state}`, {cause: error});
            });
        }
        if (drag) await page.mouse.up();
        await sleep(700);
        check(drag ? 'trace route and claim' : 'redraw by tapping without duplicate reward',
            await page.evaluate(() => window.valueOfStage('钱') === 84 &&
                window.uiNode('星/星轨').art.length === 25 && !window.uiNode('星/游丝').art.length));
    }
    await click('星/返回');
    await click('册/记录');
    await mode('行走');
    const coins = await page.evaluate(() => window.valueOfStage('记录', 'list')[3]);
    check('recorded balance', coins === 84);
    check('no uncaught browser errors', page.errs.length === 0, page.errs.join('\n'));
    finish();
} finally {
    await browser.close();
}
