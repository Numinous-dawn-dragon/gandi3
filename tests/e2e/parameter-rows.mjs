// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {boot, launch, loadSb3, sleep} from './lib.mjs';

const {browser, page} = await launch({width: 1600, height: 960});
try {
    await boot(page);
    await loadSb3(page, fileURLToPath(new URL('../../examples/engine/parameter-rows.sb3', import.meta.url)));
    const button = await page.evaluate(() => {
        const block = window.Blockly.getMainWorkspace().getAllBlocks(false)
            .find(b => b.type === 'gandiPhysics_injectLiquid');
        const box = block.svgGroup_.querySelector('[data-parameter-view="folded"]').getBoundingClientRect();
        return {x: box.x + box.width / 2, y: box.y + box.height / 2};
    });
    await page.mouse.click(button.x, button.y);
    await sleep(250);
    const report = await page.evaluate(async () => {
        const B = window.Blockly;
        const engine = window.__engine;
        const {vm} = engine;
        const ws = () => B.getMainWorkspace();
        const byType = type => ws().getAllBlocks(false).filter(b => b.type === type);
        const stored = block => vm.editingTarget.blocks.getBlock(block.id);
        const liquid = () => byType('gandiPhysics_injectLiquid')[0];
        const shader = () => byType('gandiShader_attachTile')[0];
        const delay = (ms = 200) => new Promise(resolve => setTimeout(resolve, ms));
        const check = (ok, msg) => { if (!ok) throw Error(msg); };
        const offset = name => liquid().getInput(name).connection.offsetInBlock_;
        check(liquid().gandiFolded_ && !liquid().getInput('X').isVisible() &&
            stored(liquid()).mutation.gandiview === 'folded', 'click folds the block');
        const overlay = byType('gandiUI_overlay')[0];
        check(overlay.getInput('VALUE1').connection.offsetInBlock_.x ===
            overlay.getInput('VALUE2').connection.offsetInBlock_.x, 'aligned values after unequal menu widths');
        // Only the top row has a connection notch. A menu, label and reporter
        // should all start on the same left edge below it.
        const left = overlay.getField('KEY').layerX_;
        const first = overlay.getInput('PROP1');
        const minus = first.fieldRow.find(f => f instanceof B.FieldPlus);
        check(left === B.BlockSvg.SEP_SPACE_X * 2 &&
            overlay.getInput('TIME').fieldRow[0].layerX_ === left &&
            first.connection.offsetInBlock_.x === left &&
            shader().getInput('KEY1').connection.offsetInBlock_.x === left, 'shared body inset');
        check(minus.layerX_ >= overlay.getInput('VALUE1').connection.offsetInBlock_.x +
            overlay.getInput('VALUE1').renderWidth, 'row action clears the value');
        const summary = liquid().width;
        ws().undo(false);
        await delay();
        check(!liquid().gandiFolded_ && liquid().getInput('X').isVisible(), 'undo restores inputs');
        check(offset('NAME').y < offset('X').y && offset('X').y < offset('VX').y &&
            offset('X').x === offset('VX').x && offset('Y').x === offset('VY').x, 'aligned position and velocity');
        const grouped = liquid().width;
        // A single reporter stays intact, but the next slot moves to a new line.
        let tree = '<block type="operator_add"/>';
        for (let i = 0; i < 8; i++) tree = '<block type="operator_add"><value name="NUM1">' + tree + '</value></block>';
        const math = B.Xml.domToBlock(B.Xml.textToDom('<xml>' + tree + '</xml>').firstElementChild, ws());
        liquid().getInput('X').connection.connect(math.outputConnection);
        await delay();
        check(offset('X').y < offset('Y').y, 'wrap after long expression');
        liquid().setParameterView('folded');
        await delay();
        check(liquid().getInputTargetBlock('X') === math && !liquid().getInput('X').isVisible(), 'fold keeps reporter');
        liquid().setParameterView('rows');
        await delay();
        check(liquid().getInputTargetBlock('X') === math && liquid().getInput('X').isVisible(), 'restore reporter');
        math.dispose(false);
        await delay();
        check(offset('X').y === offset('Y').y, 'reflow after disconnect');
        liquid().setParameterView('compact');
        await delay();
        const compact = liquid().width;
        check(summary < grouped && grouped < compact && offset('X').y === offset('VX').y, 'single line');

        shader().onExpandPlus_(0);
        await delay();
        const value = n => shader().getInputTargetBlock('VALUE' + n);
        value(3).setFieldValue('0.375', 'TEXT');
        const expr = B.Xml.domToBlock(B.Xml.textToDom('<xml><block type="operator_add"/></xml>').firstElementChild, ws());
        const id = expr.id;
        shader().getInput('VALUE2').connection.connect(expr.outputConnection);
        await delay();
        check(value(2).id === id && stored(shader()).inputs.VALUE2.block === id, 'connected reporter');
        shader().removeExpandRow_(0, 2);
        await delay();
        check(value(2).getFieldValue('TEXT') === '0.375' && !value(3) && !stored(shader()).inputs.VALUE3,
            'delete middle row and renumber');
        check(ws().getBlockById(id) && !ws().getBlockById(id).getParent(), 'reporter survives deletion');
        ws().undo(false);
        await delay();
        check(value(2)?.id === id && value(3)?.getFieldValue('TEXT') === '0.375' &&
            stored(shader()).inputs.VALUE2.block === id, 'one undo restores middle row and reporter');
        await engine.loadProject(await (await vm.saveProjectSb3()).arrayBuffer());
        await delay(1200);
        check(liquid().gandiView_ === 'compact' && offset('X').y === offset('VX').y, 'compact view survives reload');
        check(value(2)?.type === 'operator_add' && value(3)?.getFieldValue('TEXT') === '0.375', 'saved arguments');
        const calls = byType('procedures_call');
        check(calls.length === 2 && calls.filter(b => b.gandiFolded_).length === 1 &&
            calls.every(b => b.gandiLayout_?.rows.map(r => r.label).join(',') === '位置,外观'), 'independent calls');
        for (const enabled of [false, true]) {
            vm.setCompilerOptions({enabled});
            vm.greenFlag();
            const target = vm.editingTarget;
            for (const x of [-88, 68]) {
                for (let n = 0; n < 100 && target.x !== x; n++) await delay(30);
                check(target.x === x, 'missed position ' + x + ' with compiler ' + enabled);
            }
            // Go-to, size and direction may yield on separate redraws in the interpreter.
            const done = () => target.y === -30 && Math.abs(target.size - 114) < 1e-6 && target.direction === 105;
            for (let n = 0; n < 100 && !done(); n++) await delay(30);
            check(done(), 'folded call execution: ' + [enabled, target.x, target.y, target.size, target.direction]);
            vm.stopAll();
        }
        for (const name of ['叠加动效', '造型与绘制', '局部挂载']) {
            const group = [...document.querySelectorAll('g[aria-expanded]')].find(el => el.textContent.includes(name));
            if (group?.getAttribute('aria-expanded') === 'false') {
                group.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true}));
                await delay(350);
            }
        }
        const palette = type => Object.values(B.Workspace.WorkspaceDB_).filter(w => w.isFlyout)
            .flatMap(w => w.getTopBlocks(false)).find(b => b.type === type);
        for (const op of ['overlay', 'impulse', 'controlLayer', 'layerValue', 'draw']) {
            const entry = palette('gandiUI_' + op);
            check(entry?.gandiPalette_ && entry.height <= 64 && entry.width < 260, 'short palette entry ' + op);
        }
        const draw = B.Xml.domToBlock(B.Xml.blockToDom(palette('gandiUI_draw'), true), ws());
        const pos = name => draw.getInput(name).connection.offsetInBlock_;
        check(!draw.gandiFolded_ && draw.getInput('X').isVisible() && pos('Y').x - pos('X').x < 90 &&
            pos('Y').y < pos('COLOR').y && draw.getInputTargetBlock('SIZE'), 'palette expands with natural spacing');
        const tile = palette('gandiShader_attachTile');
        tile.workspace.targetWorkspace.getFlyout().setScrollPos(tile.getRelativeToSurfaceXY().y - 50);
        await delay(350);
        const mode = tile.getField('VARIANT');
        check(mode.isVisible() && mode.getSvgRoot().getBoundingClientRect().width > 0, 'visible variant menu');
        mode.onItemSelected(null, {getValue: () => 'attachCell'});
        await delay(350);
        check(palette('gandiShader_attachCell')?.gandiPalette_, 'compact variant changed in palette');
        return {summary, grouped, compact};
    });
    assert.deepEqual(page.errs, []);
    console.log('Parameter views, undo, repeated rows, SB3 reload and both runtimes passed', report);
} finally {
    await browser.close();
}
