// SPDX-License-Identifier: MIT
// 真实点击同一块粒子积木上的位置、效果两个下拉。位置可自定义，效果只能选菜单项。
import {boot, checker, launch, OUT} from './lib.mjs';
const {page, browser} = await launch({width: 1550, height: 960});
const {check, finish} = checker();
try {
    await boot(page);
    await page.evaluate(async () => {
        const {vm} = window.__engine;
        const em = vm.extensionManager;
        const key = location.origin + '/engine/gandi-particles.js';
        if (!em.isExtensionLoaded(key)) await em.loadExtensionURL(key);
        const {callTool} = await import('/src/agent/tools.tsx');
        vm.setEditingTarget(vm.runtime.getTargetForStage().id);
        const files = await callTool('list_files', {includeRig: true});
        const file = files.find(f => f.path.endsWith('.js') && f.path.includes('/stage/'));
        const content = [
            'when.keypressed("space", () => {',
            '    gandiParticles.play("_myself_", "explosion");',
            '    gandiParticles.placeEmitter(42, 12, "fire", "Demo");',
            '});'
        ].join('\n');
        await callTool('write_file', {ref: file.path, baseRev: file.rev, content});
        window.ws = () => Blockly.getMainWorkspace();
        window.play = () => ws().getAllBlocks(false).find(b => b.type === 'gandiParticles_play');
        window.place = () => ws().getAllBlocks(false).find(b => b.type === 'gandiParticles_placeEmitter');
        window.fields = () => ({AT: play().getInputTargetBlock('AT').getField('places'),
            EFFECT: play().getInputTargetBlock('EFFECT').getField('effects'),
            TEXT: place().getInputTargetBlock('NAME').getField('TEXT'),
            X: place().getInputTargetBlock('X').getField('NUM')});
    });
    await page.waitForFunction(() => !!window.place(), {timeout: 11000});
    const snapshot = () => page.evaluate(() => Object.fromEntries(Object.entries(window.fields()).map(([key, f]) => {
        const root = f.sourceBlock_.getSvgRoot();
        const text = root.querySelector('text');
        const arrow = root.querySelector('image');
        const background = root.querySelector('.blocklyBlockBackground');
        return [key, {
            label: text.textContent.trim(), value: f.getValue(),
            fill: getComputedStyle(background).fill, ink: getComputedStyle(text).fill,
            arrow: arrow?.href.baseVal, height: root.getBoundingClientRect().height,
            options: f.getOptions?.().map(([label, value]) => [label, value])
        }];
    })));
    const saved = await snapshot();
    const {AT, EFFECT, TEXT, X} = saved;
    const translated = field => field.options?.find(([, value]) => value === field.value)?.[0] === field.label &&
        field.label !== field.value;
    check('位置显示译名并保留内部值', AT.value === '_myself_' && translated(AT), AT.label);
    check('普通效果菜单显示译名', EFFECT.value === 'explosion' && translated(EFFECT), EFFECT.label);
    const sameStyle = (a, b) => a.fill === b.fill && a.ink === b.ink && a.arrow && a.arrow === b.arrow &&
        Math.abs(a.height - b.height) < 0.1;
    check('位置与效果菜单收起时底色、文字颜色、箭头和高度一致', sameStyle(AT, EFFECT) && AT.fill !== TEXT.fill,
        [AT.fill, EFFECT.fill, AT.ink, EFFECT.ink].join(' '));
    check('普通文本和数字保留输入槽样式', TEXT.fill === X.fill && !TEXT.arrow && !X.arrow);

    const fieldPoint = (key, part = 'text') => page.evaluate((key, part) => {
        const root = window.fields()[key].sourceBlock_.getSvgRoot();
        const box = root.querySelector(part).getBoundingClientRect();
        return {x: box.x + box.width / 2, y: box.y + box.height / 2};
    }, key, part);
    const click = async (key, part) => {
        const {x, y} = await fieldPoint(key, part);
        await page.mouse.click(x, y);
    };

    const timeout = {timeout: 10000};
    const chosen = AT.options?.find(([, value]) => value === '_mouse_')?.[0];
    if (!chosen) throw Error('粒子位置菜单缺少鼠标指针，请确认已重建 blocks 和 FX');
    const custom = '.blocklyDropdownCustomInput';
    const menu = async (key, part) => {
        await click(key, part);
        await page.waitForFunction(() => {
            const drop = document.querySelector('.blocklyDropDownDiv');
            return drop?.querySelector('.blocklyDropdownMenu .goog-menuitem') && getComputedStyle(drop).opacity === '1';
        }, timeout);
        const info = await page.evaluate(custom => ({
            editing: !!document.querySelector('.blocklyHtmlInput'),
            custom: document.querySelector(custom)?.textContent.trim()
        }), custom);
        check(key + ' ' + part + ' 先打开菜单', !info.editing && !!info.custom === (key === 'AT'), info.custom);
    };
    const waitValue = value => page.waitForFunction(value => {
        const field = window.fields().AT;
        const stage = window.__engine.vm.runtime.getTargetForStage();
        const block = stage.blocks.getBlock(field.sourceBlock_.id);
        return field.getValue() === value && block?.fields.places.value === value;
    }, timeout, value);
    const close = () => page.waitForFunction(() =>
        !document.querySelector('.blocklyHtmlInput') && !document.querySelector('.blocklyDropdownMenu'), timeout);
    const waitInput = () => page.waitForFunction(() => document.activeElement.matches('.blocklyHtmlInput'), timeout);
    const choose = async label => {
        const option = await page.evaluateHandle(label =>
            [...document.querySelectorAll('.blocklyDropdownMenu .goog-menuitem')].find(el => el.textContent.trim() === label),
        label);
        await option.asElement().click();
        await close();
    };
    await menu('AT', 'text');
    await page.screenshot({path: OUT + '/dropdown-menu.png'});
    await choose(chosen);
    await waitValue('_mouse_');
    const picked = (await snapshot()).AT;
    check('菜单选项存键、显示鼠标译名', picked.label === chosen && sameStyle(picked, EFFECT), picked.label);
    await menu('EFFECT', 'text');
    const alternative = EFFECT.options.find(([, value]) => value !== EFFECT.value);
    await choose(alternative[0]);
    check('普通下拉仍可选择已有选项', (await snapshot()).EFFECT.value === alternative[1]);
    await menu('AT', 'image');
    const edit = async () => {
        await page.click(custom);
        await waitInput();
        return page.evaluate(() => document.activeElement.value);
    };
    check('点自定义输入后才进入编辑，初值是可读选项', await edit() === chosen);
    await page.keyboard.press('Enter');
    await close();
    await waitValue('_mouse_');
    check('未修改即确认保留原键', (await snapshot()).AT.label === chosen);
    await menu('AT', 'text');
    await edit();
    await page.keyboard.type('id:discard');
    await page.keyboard.press('Escape');
    await close();
    await waitValue('_mouse_');
    check('Esc 取消自定义文字', (await snapshot()).AT.label === chosen);
    await menu('AT', 'image');
    await edit();
    const userText = 'tag:中毒';
    await page.keyboard.type('tag:');
    await page.keyboard.sendCharacter('中毒');
    await page.keyboard.press('Enter');
    await close();
    await waitValue(userText);
    const committed = (await snapshot()).AT;
    check('提交中文自定义值后恢复菜单样式', committed.label === userText && sameStyle(committed, EFFECT));
    await page.evaluate(() => window.ws().undo(false));
    await waitValue('_mouse_');
    check('一次撤销恢复上一个选项及译名', (await snapshot()).AT.label === chosen);
    await page.evaluate(() => window.ws().undo(true));
    await waitValue(userText);
    check('重做恢复自定义值', (await snapshot()).AT.label === userText);
    for (const key of ['TEXT', 'X']) {
        await click(key);
        await waitInput();
        // 普通输入有自己的补全提示，仍需直接获得焦点，不能切换到自定义选项菜单。
        const direct = await page.evaluate(() =>
            !document.querySelector('.blocklyDropdownMenu:not(.inputBlocklyDropdownMenu)') && document.activeElement.value);
        check(key + ' 仍能直接输入', direct === saved[key].value);
        await page.keyboard.press('Escape');
        await close();
    }
    await page.evaluate(async () => {
        const {vm} = window.__engine;
        const data = await vm.saveProjectSb3();
        await vm.loadProject(await data.arrayBuffer());
        vm.setEditingTarget(vm.runtime.getTargetForStage().id);
    });
    await page.waitForFunction(() => !!window.place());
    await waitValue(userText);
    const restored = await snapshot();
    check('SB3 保存重开保留文字和下拉样式', restored.AT.label === userText && sameStyle(restored.AT, restored.EFFECT));
    const start = await page.evaluate(() => {
        const ws = window.ws();
        const b = ws.newBlock('sensing_timer');
        b.initSvg();
        b.render();
        const origin = window.play().getRelativeToSurfaceXY();
        b.moveBy(origin.x + 100, origin.y + 260);
        const r = b.getSvgRoot().getBoundingClientRect();
        return {x: r.left + r.width / 2, y: r.top + r.height / 2};
    });
    const end = await fieldPoint('AT');
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, {steps: 18});
    await page.mouse.up();
    await page.waitForFunction(() => {
        const blocks = window.__engine.vm.runtime.getTargetForStage().blocks;
        return blocks.getBlock(blocks.getBlock(window.play().id).inputs.AT.block)?.opcode === 'sensing_timer';
    }, timeout);
    const connected = await page.evaluate(() => {
        const play = window.play();
        const blocks = window.__engine.vm.runtime.getTargetForStage().blocks;
        const {block, shadow} = blocks.getBlock(play.id).inputs.AT;
        return [play.getInputTargetBlock('AT')?.type, blocks.getBlock(block)?.opcode, blocks.getBlock(shadow)?.fields.places.value];
    });
    check('真实鼠标拖入读数积木，底下保留原自定义字段',
        connected[0] === 'sensing_timer' && connected[1] === 'sensing_timer' && connected[2] === userText,
        JSON.stringify(connected));
    const attached = await page.evaluate(() => {
        const r = window.play().getInputTargetBlock('AT').getSvgRoot().getBoundingClientRect();
        return {x: r.left + r.width / 2, y: r.top + r.height / 2};
    });
    await page.mouse.move(attached.x, attached.y);
    await page.mouse.down();
    await page.mouse.move(start.x, start.y, {steps: 14});
    await page.mouse.up();
    await page.waitForFunction(() => window.play().getInputTargetBlock('AT')?.type === 'gandiParticles_menu_places', timeout);
    await waitValue(userText);
    const uncovered = (await snapshot()).AT;
    check('拖出读数后恢复同一条可编辑下拉', uncovered.label === userText && sameStyle(uncovered, EFFECT));
    await menu('AT', 'image');
    if (await page.$('.blocklyDropdownInput')) {
        await page.click('.blocklyDropdownInput');
        await page.keyboard.type('id:__missing__');
        await page.keyboard.press('Enter');
        await waitInput();
        const query = await page.evaluate(() => document.activeElement.value);
        check('搜索无候选时回车带入自定义输入', query === 'id:__missing__', query);
        await page.keyboard.press('Escape');
        await close();
        await waitValue(userText);
    }
    check('浏览器无未捕获错误', !page.errs.length, page.errs.join('\n'));
    finish();
} catch (error) {
    await page.screenshot({path: OUT + '/dropdown-error.png'}).catch(() => {});
    throw error;
} finally {
    await browser.close();
}
