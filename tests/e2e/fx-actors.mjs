// SPDX-License-Identifier: MIT
// Build FX and force a fresh VM prebundle. Only local extension sources are used.
import {boot, checker, launch} from './lib.mjs';

const {page, browser} = await launch({width: 1400, height: 900});
const {check, finish} = checker();
try {
    await boot(page);
    const tests = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const rt = vm.runtime;
        const em = vm.extensionManager;
        const {callTool} = await import('/src/agent/tools.tsx');
        const {runtimeSchema} = await import('/src/dsl/runtimeSchema.ts');
        const {compileDsl} = await import('/src/dsl/index.ts');
        for (const ext of ['gandiAnimation', 'gandiShader', 'lighting', 'particles', 'physics']) {
            const key = ext.startsWith('gandi') ? ext : location.origin + '/engine/gandi-' + ext + '.js';
            if (!em.isExtensionLoaded(key)) await em.loadExtensionURL(key);
        }
        const results = [];
        const test = (name, ok, info) => results.push([name, Boolean(ok), JSON.stringify(info)]);
        const schema = runtimeSchema();
        const compile = source => compileDsl(source, {schema, autoLayout: false});
        const duplicate = compile('gandiPhysics.setVel(120, 0, "tag:enemy", "id:0");');
        const list = compile('gandiPhysics.push(0, 120, ["a", "b"]);');
        test('one selector at most, including array syntax', duplicate.diagnostics.length && list.diagnostics.length);
        const sample = compile('if (gandiPhysics.isOnGround("tag:enemy")) { gandiPhysics.setVel(120, 0); }');
        const vel = Object.values(sample.blocks).find(b => b.opcode === 'gandiPhysics_setVel');
        test('no placeholder or mutation on an original physics command',
            !sample.diagnostics.length && vel && !vel.mutation && !vel.inputs.AS1, sample.diagnostics);
        const sprite = () => rt.targets.find(t => t.isOriginal && !t.isStage);
        vm.renameSprite(sprite().id, 'tag:enemy');
        vm.setEditingTarget(rt.getTargetForStage().id);
        const files = await callTool('list_files', {includeRig: true});
        const file = files.find(f => f.path.endsWith('.js') && f.path.includes('/stage/'));
        const content = [
            'when.keypressed("space", () => {',
            '    gandiAnimation.stop();',
            '    gandiAnimation.pause("_myself_");',
            '    gandiAnimation.setFrame(1, "name:tag:enemy");',
            '    gandiPhysics.setVel(138, 0, 0);',
            '    gandiLighting.setMine("emission", gandiPhysics.myValue("vx", 0), gandiPhysics.inRadius("tag:enemy", 0, 0, 60));',
            '    gandiParticles.setEmitter("sparks", "size", 152, gandiPhysics.inRadius("tag:enemy", 0, 0, 60));',
            '    gandiShader.attach(gandiPhysics.inRadius("tag:enemy", 0, 0, 60), "tint", "mark");',
            '    gandiPhysics.blast(gandiPhysics.inRadius("tag:enemy", 0, 0, 60), 0, 0, 240, 300);',
            '});'
        ].join('\n');
        const built = compile(content);
        if (built.diagnostics.length) throw Error(JSON.stringify(built.diagnostics));
        await callTool('write_file', {ref: file.path, baseRev: file.rev, content});
        const read = async () => (await callTool('read_file', {ref: file.path, full: true})).content;
        const printed = await read();
        test('CLI file round-trip uses positional selectors and preserves omitted input',
            printed.includes('gandiAnimation.stop()') && printed.includes('gandiPhysics.blast(gandiPhysics.inRadius(') &&
            !printed.includes('AS1') && !printed.includes('[gandiPhysics'), printed);
        const workspace = () => window.Blockly.getMainWorkspace();
        const visible = opcode => workspace().getAllBlocks(false).find(b => b.type === opcode);
        for (let i = 0; i < 50 && !visible('gandiAnimation_setFrame'); i++) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        const field = visible('gandiAnimation_setFrame')?.getInputTargetBlock('AS1')?.getField('gandiActors');
        const self = visible('gandiAnimation_pause')?.getInputTargetBlock('AS1')?.getField('gandiActors');
        test('the default selector draws its translated label without changing its key',
            self?.getValue() === '_myself_' && self.getDisplayText_() === self.getOptions()[0][0],
            [self?.getDisplayText_(), self?.getOptions()]);
        test('escaped role names show their original labels and keep the escaped value',
            field?.getValue() === 'name:tag:enemy' && field.getOptions().some(([label, key]) =>
                label === 'tag:enemy' && key === 'name:tag:enemy'), field?.getOptions());
        test('the visible workspace connects reporters to AS1 and TARGET',
            visible('gandiLighting_setMine')?.getInputTargetBlock('AS1')?.type === 'gandiPhysics_inRadius' &&
            visible('gandiPhysics_blast')?.getInputTargetBlock('TARGET')?.type === 'gandiPhysics_inRadius');
        const stop = visible('gandiAnimation_stop');
        stop.onExpandPlus_(0);
        const created = stop.getInputTargetBlock('AS1');
        test('expanding an old block creates one default selector',
            stop.itemCount_ === 1 && created?.getFieldValue('gandiActors') === '_myself_');
        await new Promise(resolve => setTimeout(resolve, 100));
        stop.removeExpandItem_(0);
        await new Promise(resolve => setTimeout(resolve, 100));
        const collapsed = await read();
        test('collapsing restores the original zero-argument call', collapsed.includes('gandiAnimation.stop()'));
        const blob = await vm.saveProjectSb3();
        await vm.loadProject(await blob.arrayBuffer());
        const stage = rt.getTargetForStage();
        const block = op => Object.values(stage.blocks._blocks).find(b => b.opcode === op);
        const connected = (op, arg) => stage.blocks.getBlock(block(op).inputs[arg].block)?.opcode;
        test('SB3 reload preserves expanded slots, menu shadows and old calls',
            !block('gandiAnimation_stop').inputs.AS1 && block('gandiLighting_setMine').mutation.items === '1' &&
            connected('gandiPhysics_blast', 'TARGET') === 'gandiPhysics_inRadius' &&
            connected('gandiLighting_setMine', 'AS1') === 'gandiPhysics_inRadius' &&
            connected('gandiAnimation_setFrame', 'AS1') === 'gandiAnimation_menu_gandiActors');
        const ph = rt.ext_gandiPhysics.controller;
        await ph.ready;
        const original = sprite();
        original.extensionStorage['gandi3.engine'] = {objects: {'': {items: {emitter: [
            {v: 2, id: 'sparks', name: 'sparks', on: true, effect: 'fire', when: 'manual'}
        ]}}}};
        const call = (opcode, args, target = stage) =>
            rt.getOpcodeFunction(opcode)(args, {target, thread: {}, stackFrame: {}});
        const spawn = (x, id) => {
            const clone = original.makeClone();
            clone.DollyPro = {ID: id, isInGroup: {enemy: true}};
            rt.addTarget(clone, {});
            clone.setXY(x, 0);
            ph.enableTarget(clone, {id: 'body' + id, type: 'dynamic', mass: 1, gravityScale: 0,
                shapes: [{id: 'foot', type: 'circle', radius: 5}]}, {persist: false});
            return clone;
        };
        for (const compiled of [false, true]) {
            vm.setCompilerOptions({enabled: compiled});
            vm.greenFlag();
            const first = spawn(20, '0');
            const second = spawn(-40, '1');
            const far = spawn(140, '2');
            const selected = call('gandiPhysics_inRadius', {TARGET: 'tag:enemy', X: 0, Y: 0, RADIUS: 60});
            const [thread] = rt.startHats('event_whenkeypressed', {KEY_OPTION: 'space'}, stage);
            rt._step();
            const all = [first, second, far];
            const speed = all.map(t => call('gandiPhysics_myValue', {PROP: 'vx'}, t));
            const lamps = all.map(t => call('gandiLighting_myValue', {PROP: 'emission'}, t));
            const sizes = all.map(t => call('gandiParticles_emitterValue', {NAME: 'sparks', PROP: 'size'}, t));
            const ids = rt.gameShaders.byOwner.get(stage)?.get('mark')?.ids ?? [];
            const label = ', compiled=' + compiled;
            test('numeric ID 0 drives a reporter, snapshot drives lighting and particles' + label,
                thread && !!thread.isCompiled === compiled && lamps[0] === 138 && lamps[1] === 138 && lamps[2] !== 138 &&
                sizes[0] === 152 && sizes[1] === 152 && sizes[2] === 100, [thread?.isCompiled, lamps, sizes]);
            test('only selected bodies are pushed in opposite directions' + label,
                speed[0] > 138 && speed[1] < 0 && speed[2] === 0, speed);
            test('the shader receives both selected clones and excludes the far one' + label,
                ids.length === 2 && ids.includes(first.drawableID) && ids.includes(second.drawableID), ids);
            second.setXY(-140, 0);
            test('moving does not alter an existing selection' + label,
                rt.resolveGandiTargets(selected, stage).includes(second));
            rt.disposeTarget(second);
            const remaining = rt.resolveGandiTargets(selected, stage);
            test('a deleted clone cannot be addressed by an old snapshot' + label,
                remaining.length === 1 && remaining[0] === first);
            vm.stopAll();
        }
        return results;
    });
    for (const row of tests) check(...row);
    check('no uncaught browser errors', !page.errs.length, page.errs.join('; '));
    finish();
} finally {
    await browser.close();
}
