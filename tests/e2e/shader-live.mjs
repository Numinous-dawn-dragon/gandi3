// SPDX-License-Identifier: MIT
// Local development server, fresh VM prebundle. No external extension or project fixture.
import {boot, checker, launch} from './lib.mjs';

const {page, browser} = await launch({width: 1500, height: 940});
const {check, finish} = checker();
try {
    await boot(page);
    const tests = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const rt = vm.runtime;
        await vm.extensionManager.loadExtensionURL('gandiShader');
        const {callTool} = await import('/src/agent/tools.tsx');
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const out = [];
        const test = (name, ok, detail) => out.push([name, Boolean(ok), JSON.stringify(detail)]);
        const file = [
            'uniform vec2 p_axis; // @Axis 0,1',
            'uniform float p_power; // @Power 0.1',
            'uniform float p_elapsed; // @Elapsed 0',
            'uniform sampler2D p_noise; // @Noise',
            'vec4 shade(Surface s){return vec4(s.color.rgb * p_power, s.color.a);}'
        ].join('\n');
        await callTool('write_file', {ref: '/代码/river.glsl', content: file, baseRev: null});
        const stage = () => rt.getTargetForStage();
        vm.setEditingTarget(stage().id);
        const files = await callTool('list_files', {includeRig: true});
        const script = files.find(f => f.path.endsWith('.js') && f.path.includes('/stage/'));
        const content = [
            'const amp = stage.variable("Amp", 0);',
            '@at(400, 115) when.flagclicked(() => {',
            '    gandiShader.attach("_world_", "river.glsl", "river", {axis:"0, 1", noise:""});',
            '    gandiShader.bindParameter("river", "power", "auto", "Amp");',
            '    gandiShader.bindParameter("river", "axis", "auto", gandiShader.vector(amp, amp * 2));',
            '    gandiShader.bindParameter("river", "elapsed", "time", "");',
            '});',
            '@at(400, 570) when.keypressed("space", () => {',
            '    gandiShader.attach("_world_", "sweep", "river", {width:0.12});',
            '    gandiShader.setParameter("river", "speed", 1);',
            '});'
        ].join('\n');
        await callTool('write_file', {ref: script.path, baseRev: script.rev, content});
        const B = window.Blockly;
        const blocks = () => B.getMainWorkspace().getAllBlocks(false);
        for (let i = 0; i < 100 && !blocks().some(b => b.type === 'gandiShader_bindParameter'); i++) await sleep(75);
        await sleep(100);
        const of = type => blocks().filter(b => b.type === 'gandiShader_' + type);
        const field = (block, input, key) => block.getInputTargetBlock(input)?.getField(key);
        const source = b => field(b, 'SOURCE', 'sources');
        const props = (b, slot = 'PROP') => field(b, slot, 'params').getOptions().map(([, value]) => value);
        const river = of('attach').find(b => source(b)?.getValue() === 'river.glsl');
        const sweep = of('attach').find(b => source(b)?.getValue() === 'sweep');
        if (!river || !sweep) throw Error('shader script was not loaded in the workspace');
        const [set] = of('setParameter');
        const bind = key => of('bindParameter').find(b => field(b, 'PROP', 'params').getValue() === key);
        const riverKeys = ['axis', 'power', 'elapsed', 'noise'];
        const exact = keys => keys.join() === riverKeys.join();
        test('before the flag, declarations follow the current source and the nearest same-name effect',
            exact(props(river, 'KEY1')) && exact(props(bind('power'))) && props(set).includes('speed') &&
            !props(set).includes('axis') && !props(sweep, 'KEY1').includes('elapsed'),
            [props(river, 'KEY1'), props(bind('power')), props(set)]);
        const variables = field(bind('power'), 'INPUT', 'liveInputs').getOptions();
        test('the editable live input lists actual variables', variables.some(([, key]) => key === 'Amp'), variables);
        const mode = bind('elapsed');
        test('automatic sources collapse the unused input and leave the expression connected',
            !mode.getInput('INPUT').isVisible() && bind('axis').getInputTargetBlock('INPUT').type === 'gandiShader_vector');
        const modeField = mode.getField('MODE');
        test('the source menu remains visible and reachable while the unused slot is hidden',
            modeField.isVisible() && modeField.getSvgRoot().getBoundingClientRect().width > 0);
        mode.setFieldValue('auto', 'MODE');
        await sleep(80);
        test('switching back to variable mode restores the editable slot', mode.getInput('INPUT').isVisible());
        mode.setFieldValue('time', 'MODE');
        const axis = field(river, 'VALUE1', 'TEXT');
        axis.showEditor_();
        const form = document.querySelector('.gandi-shader-value');
        const parts = form?.querySelectorAll('input[type=number]');
        if (parts?.length === 2) {
            parts[0].value = '2.5';
            parts[0].dispatchEvent(new Event('input'));
            form.requestSubmit();
        }
        test('vector components update the existing text shadow', axis.getValue() === '2.5, 1', axis.getValue());
        const texture = field(river, 'VALUE2', 'TEXT');
        texture.showEditor_();
        const choices = [...document.querySelectorAll('.gandi-shader-textures button')].map(b => b.dataset.value);
        test('texture picker lists costume references', choices.some(x => x.startsWith('sprite:')), choices.slice(0, 4));
        const choice = document.querySelector('.gandi-shader-textures button[data-value^="library:"]');
        choice?.click();
        test('a library selection shows its label and stores the stable key',
            choice && texture.getValue() === choice.dataset.value &&
            texture.getDisplayText_().replace(/\s/g, ' ') === choice.textContent, [texture.getValue(), choice?.textContent]);
        B.DropDownDiv.hideWithoutAnimation();
        const select = (f, key) => f.onItemSelected(null, {getValue: () => key});
        sweep.onExpandPlus_(0);
        const extra = field(sweep, 'KEY2', 'params');
        const value = field(sweep, 'VALUE2', 'TEXT');
        test('plus pre-fills the first unused parameter from this effect', extra.getValue() === 'strength' && value.getValue() === '1');
        select(extra, 'color');
        test('selecting a color updates an untouched default', value.getValue() === '#ffb646', value.getValue());
        select(extra, 'speed');
        test('switching from color to scalar restores the declared number', Number(value.getValue()) === 0.6, value.getValue());
        value.setValue('0.918');
        select(source(sweep), 'wind');
        test('changing source refreshes both menus without overwriting authored fields',
            props(sweep, 'KEY1').includes('offset') && !props(set).includes('width') && value.getValue() === '0.918');
        select(source(sweep), 'sweep');
        await sleep(100);
        const printed = (await callTool('read_file', {ref: script.path, full: true})).content;
        test('CLI round-trip keeps the vector and binding syntax', printed.includes('gandiShader.vector(') &&
            printed.includes('gandiShader.bindParameter("river", "power", "auto", "Amp")') && !printed.includes('AS1'));
        const blob = await vm.saveProjectSb3();
        await vm.loadProject(await blob.arrayBuffer());
        const manager = rt.gameShaders;
        const get = () => manager.byOwner.get(stage())?.get('river');
        for (const compiled of [false, true]) {
            vm.setCompilerOptions({enabled: compiled});
            vm.greenFlag();
            const thread = rt.threads.find(t => t.target === stage() && stage().blocks.getBlock(t.topBlock)?.opcode === 'event_whenflagclicked');
            for (let i = 0; i < 100 && !get()?.bindings?.size; i++) await sleep(50);
            test('the flag script ran in the requested mode, compiled=' + compiled, thread && !!thread.isCompiled === compiled);
            const material = get();
            const variable = stage().lookupVariableByNameAndType('Amp', '');
            if (!material || !variable) throw Error('missing shader or variable: ' + manager.errors.get(stage()));
            for (const v of [0.25, 0.75]) {
                variable.value = v;
                rt._step();
                test('bindings resample a named variable and a vector expression, compiled=' + compiled,
                    material.values.power === v && material.values.axis.join() === [v, v * 2].join() &&
                    material.bindings.has('elapsed'), material.values);
            }
            vm.stopAll();
            test('stop disposes active samplers, compiled=' + compiled, !get() && !material.bindings.size);
        }
        return out;
    });
    for (const row of tests) check(...row);
    check('no uncaught browser errors', !page.errs.length, page.errs.join('; '));
    finish();
} finally {
    await browser.close();
}
