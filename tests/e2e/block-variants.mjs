// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {boot, launch} from './lib.mjs';

const {browser, page} = await launch();
const errors = [];
page.on('pageerror', e => errors.push(e.message));
try {
    await boot(page);
    const result = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const em = vm.extensionManager;
        const rt = vm.runtime;
        for (const ext of ['Physics', 'Lighting', 'Particles', 'Input', 'UI', 'Scene', 'Tilemap', 'Shader', 'Animation']) {
            if (em.isExtensionLoaded('gandi' + ext)) continue;
            const url = ['Physics', 'Lighting', 'Particles'].includes(ext) ?
                location.origin + '/engine/gandi-' + ext.toLowerCase() + '.js' : 'gandi' + ext;
            await em.loadExtensionURL(url);
        }
        const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
        const B = window.Blockly;
        const workspace = () => B.getMainWorkspace();
        const live = id => workspace().getBlockById(id);
        const stored = id => vm.editingTarget.blocks.getBlock(id);
        const xml = text => B.Xml.textToDom('<xml>' + text + '</xml>').firstElementChild;
        const check = (value, message) => { if (!value) throw Error(message); };
        const entries = rt._blockInfo.flatMap(c => c.blocks).filter(e => e.info?.variantGroup);
        const roots = entries.filter(e => e.info.opcode === e.info.variantGroup[0].opcode);
        const create = (type, edit = node => node) => {
            const template = entries.find(e => e.json.type === type);
            const block = B.Xml.domToBlock(edit(xml(template.xml)), workspace());
            block.moveBy(50, 80);
            return block.id;
        };
        const select = (block, opcode) => block.getField('VARIANT').onItemSelected(null, {getValue: () => opcode});
        const turn = async (id, opcode) => {
            select(live(id), opcode);
            for (let i = 0; i < 60; i++) {
                await delay(30);
                if (live(id)?.type.endsWith('_' + opcode) && stored(id)?.opcode === live(id).type) break;
            }
            check(live(id)?.getFieldValue('VARIANT') === opcode && live(id).type.endsWith('_' + opcode) &&
                stored(id)?.opcode === live(id).type && !stored(id).fields.VARIANT, 'switch ' + opcode);
        };
        await delay(1000);
        const fly = Object.values(B.Workspace.WorkspaceDB_).find(w => w.isFlyout &&
            w.getTopBlocks(false).some(b => b.type === 'gandiPhysics_setVel'));
        const inPalette = type => fly.getTopBlocks(false).find(b => b.type === type);
        check(fly && !inPalette('gandiPhysics_changeVel'), 'only the first choice in the flyout');
        select(inPalette('gandiPhysics_setVel'), 'changeVel');
        await delay(150);
        check(inPalette('gandiPhysics_changeVel'), 'flyout changed');
        for (const entry of roots) {
            const id = create(entry.json.type);
            const choices = entry.info.variantGroup;
            await delay(40);
            for (const next of [...choices.slice(1), choices[0]]) await turn(id, next.opcode);
            live(id).dispose(false, false);
        }
        const root = create('gandiPhysics_startForce', node => {
            const expr = xml('<block type="operator_add"><value name="NUM1"><shadow type="math_number">' +
                '<field name="NUM">37</field></shadow></value><value name="NUM2"><shadow type="math_number">' +
                '<field name="NUM">5</field></shadow></value></block>');
            node.querySelector('value[name=X]').appendChild(expr);
            node.appendChild(xml('<next><block type="motion_ifonedgebounce"/></next>'));
            const hat = xml('<block type="event_whenflagclicked"><next/></block>');
            hat.firstElementChild.appendChild(node);
            return hat;
        });
        await delay(150);
        const cmd = live(root).getNextBlock().id;
        live(cmd).onExpandPlus_(0);
        await delay(100);
        live(cmd).getInputTargetBlock('AS1').setFieldValue('tag:player', 'gandiActors');
        await delay(100);
        await turn(cmd, 'stopForce');
        check(!stored(cmd).inputs.X && stored(cmd).mutation.variantinputs &&
            live(cmd).getInputTargetBlock('AS1').getFieldValue('gandiActors') === 'tag:player', 'inactive slots');
        workspace().undo(false);
        await delay(150);
        check(stored(cmd).opcode === 'gandiPhysics_startForce', 'undo');
        workspace().undo(true);
        await delay(150);
        check(stored(cmd).opcode === 'gandiPhysics_stopForce', 'redo');
        const copy = B.Xml.domToBlock(B.Xml.blockToDom(live(cmd), true), workspace());
        await delay(100);
        await turn(copy.id, 'startForce');
        check(live(copy.id).getInputTargetBlock('X')?.type === 'operator_add' && !stored(cmd).inputs.X, 'copy');
        const shader = create('gandiShader_attachTile');
        // Blockly 的创建事件会在下一轮才写入 VM，等登记完再模拟下一次点击。
        for (let i = 0; !stored(shader) && i < 60; i++) await delay(30);
        live(shader).onExpandPlus_(0);
        await delay(150);
        const extra = ['KEY1', 'VALUE1'];
        check(extra.every(k => stored(shader).inputs[k]), 'shader slot creation');
        await turn(shader, 'attachCell');
        check(extra.length && extra.every(k => stored(shader).inputs[k]), 'shader arguments');
        const saved = await vm.saveProjectSb3();
        await vm.loadProject(await saved.arrayBuffer());
        for (let i = 0; i < 60 && !live(cmd); i++) await delay(100);
        await delay(500);
        await turn(cmd, 'startForce');
        const expr = live(cmd).getInputTargetBlock('X');
        check(expr?.getInputTargetBlock('NUM1')?.getFieldValue('NUM') === '37' &&
            stored(expr.id)?.opcode === 'operator_add' && live(cmd).getParent()?.id === root &&
            live(cmd).getNextBlock()?.type === 'motion_ifonedgebounce' && stored(cmd).parent === root, 'reload');
        // 同时声明两个可选段和作用对象，按与声明相反的顺序添加。
        em._registerInternalExtension({
            getInfo: () => ({id: 'namedArgs', name: 'named', blocks: [{
                opcode: 'move', text: 'move [EXPAND] [EXPAND]', targetable: true, blockType: 'command',
                expandable: ['TIME', 'DISTANCE'].map(label => ({
                    label, start: 0, min: 0, max: 1, slot: {name: label, type: 'number', defaultValue: 12}
                }))
            }]}),
            move () {}
        });
        const demo = rt._blockInfo.find(e => e.id === 'namedArgs').blocks[0];
        const move = B.Xml.domToBlock(xml(demo.xml), workspace());
        const menu = B.ContextMenu.show;
        let choices;
        B.ContextMenu.show = (_, options) => { choices = options; };
        try {
            const buttons = () => move.inputList.flatMap(input => input.fieldRow.filter(f => f instanceof B.FieldPlus));
            check(buttons().length === 1, 'one add button');
            for (const index of [1, 0, 2]) {
                move.onExpandPlus_(2, buttons().at(-1));
                choices.find(o => o.text === demo.info.expandable[index].label).callback();
            }
            check(move.expandCounts_.join() === '1,1,1' && move.getInputTargetBlock('AS1'), 'independent sections');
            move.removeExpandItem_(0);
            move.onExpandPlus_(2, buttons().at(-1));
            check(choices.length === 1 && choices[0].text === 'TIME', 'hide full sections');
        } finally {
            B.ContextMenu.show = menu;
        }
        return [roots.length, entries.length];
    });
    assert.deepEqual(result, [35, 81]);
    assert.deepEqual(errors, []);
    console.log('35 groups, 81 operations, flyout, undo/redo, copy, expandable slots and SB3 reload passed');
} finally {
    await browser.close();
}
