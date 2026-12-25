// SPDX-License-Identifier: MIT
import {boot, checker, launch} from './lib.mjs';

const {page, browser} = await launch({width: 1200, height: 800});
const {check, finish} = checker();
try {
    await boot(page);
    const result = await page.evaluate(async () => {
        const {vm} = window.__engine;
        await vm.extensionManager.loadExtensionURL('gandiShader');
        const rt = vm.runtime;
        const owner = rt.getTargetForStage();
        const manager = rt.gameShaders;
        const cmd = (opcode, args) => rt.getOpcodeFunction('gandiShader_' + opcode)(args, {target: owner, stackFrame: {}});
        const out = {};
        const R = rt.renderer.constructor;
        const r = new R(document.createElement('canvas'), -64, 64, -32, 32);
        r.setLayerGroupOrdering(['background', 'sprite']);
        r.resize(128, 64);
        const gl = r.gl;
        const image = (w, h, color, part = false) => {
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, part ? w / 2 : w, h);
            return canvas;
        };
        const skin = r.createBitmapSkin(image(40, 40, '#ff0000'), 1, [20, 20]);
        const ids = [32, -32].map(x => {
            const id = r.createDrawable('sprite');
            r.updateDrawableSkinId(id, skin);
            r.updateDrawablePosition(id, [x, 0]);
            return id;
        });
        const draw = entries => {
            r.setGameMaterials(new Map(entries));
            r.draw();
            const samples = [32, 96].map(x => {
                const rgba = new Uint8Array(4);
                gl.readPixels(x, 32, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
                return Array.from(rgba).slice(0, 3).join(',');
            });
            const err = gl.getError();
            if (err) throw Error('WebGL ' + err);
            return samples;
        };
        const add = (source, name = source) => {
            cmd('attach', {TARGET: '_world_', SOURCE: source, NAME: name});
            const error = cmd('lastError', {});
            if (error) throw Error(error);
            const m = manager.get(owner, name);
            manager.remove(owner, name);
            m.onError = detail => { out.error = detail; };
            return m;
        };
        const builtins = ['flash', 'grayscale', 'invert', 'scan', 'outline', 'dissolve', 'pixel', 'glass', 'wave', 'sweep', 'tint'];
        for (const key of builtins) draw([[ids[0], [add(key)]]]);
        const white = add('flash');
        const invert = add('invert');
        const gray = add('grayscale');
        const glass = add('glass');
        out.actors = draw([[ids[0], [white]]]);
        out.stack = draw([[ids[1], [white, invert]]]);
        const ui = image(128, 64, '#00ff00', true);
        r.setUIOverlay(ui);
        out.world = draw([['world', [gray]]]);
        out.ui = draw([['ui', [invert]]]);
        out.final = draw([['final', [invert]]]);
        const ctx = image(128, 64, '#000').getContext('2d');
        ctx.drawImage(r.applyUIMaterials(ui, [white]), 0, 0);
        out.local = Array.from(ctx.getImageData(30, 20, 1, 1).data);
        r.setUIOverlay(null);
        const shape = image(64, 64, '#0000ff');
        glass.values.strength = .5;
        r.addUIBackdrop(shape, [glass], [.5, 0, 0, 1, 0, 0]);
        out.panel = draw([]);
        r.clearUIBackdrops();
        out.restored = draw([]);
        cmd('attach', {TARGET: '_world_', SOURCE: 'tint', NAME: 'a', KEY1: 'color', VALUE1: '#00f'});
        const valid = manager.get(owner, 'a');
        cmd('attach', {TARGET: '_world_', SOURCE: 'vec4 shade(Surface s){ return noSuchFunction(s); }', NAME: 'a'});
        out.invalid = [cmd('lastError', {}), valid === manager.get(owner, 'a')];
        out.expanded = draw([[ids[0], [valid]]]);
        // A differing material at the first, middle or last instance must split the run
        // without reordering. Compare against the same renderer in its non-instanced mode.
        const many = [];
        for (let i = 0; i < 64; i++) {
            const id = r.createDrawable('sprite');
            many.push(id);
            r.updateDrawableSkinId(id, skin);
            r.updateDrawablePosition(id, [-63 + i * 2, Math.sin(i) * 15]);
        }
        const frame = () => {
            r.dirty = true;
            r.draw();
            const bytes = new Uint8Array(128 * 64 * 4);
            gl.readPixels(0, 0, 128, 64, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
            return bytes;
        };
        const old = R.INSTANCING_ENABLED;
        try {
            out.identical = true;
            for (const selected of [-1, 0, 32, 63]) {
                const instance = strength => ({...white, values: {strength}});
                r.setGameMaterials(new Map(many.map((id, i) => [id, [instance(i === selected ? 0 : .75)]])));
                R.INSTANCING_ENABLED = false;
                const normal = frame();
                R.INSTANCING_ENABLED = true;
                const before = r._batchStats.batches;
                const batched = frame();
                if (r._batchStats.batches <= before || !batched.every((v, i) => normal[i] === v) || gl.getError()) {
                    out.identical = false;
                }
            }
        } finally {
            R.INSTANCING_ENABLED = old;
        }
        vm.stopAll();
        out.clean = !manager.byOwner.size && !rt.renderer._gameMaterials;
        return out;
    });
    console.log(result);
    check('all built-ins compile', !result.error);
    check('same bitmap independent instances', String(result.actors) === '255,0,0,255,255,255');
    check('composed operations in order', String(result.stack) === '0,0,0,255,0,0');
    check('UI retains color when world desaturates', result.world[0] === '0,255,0' && new Set(result.world[1].split(',')).size === 1);
    check('UI only', String(result.ui) === '255,0,255,255,0,0');
    check('final pass', String(result.final) === '255,0,255,0,255,255');
    check('subtree effect', String(result.local) === '255,255,255,255');
    check('local backdrop', /^12[78],0,12[78]$/.test(result.panel[0]) && result.panel[1] === '255,0,0');
    check('panel disposal', String(result.restored) === '255,0,0,255,0,0');
    check('expanded tint', String(result.expanded) === '255,0,0,0,0,255');
    check('invalid update keeps old program and compiler diagnostic', /1:1:/.test(result.invalid[0]) && result.invalid[1]);
    check('instancing matches independent drawing at run boundaries', result.identical);
    check('stop clears all bindings', result.clean);
    const dsl = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const rt = vm.runtime;
        const {callTool} = await import('/src/agent/tools.tsx');
        const files = await callTool('list_files', {includeRig: true});
        const script = files.find(f => f.path.endsWith('.js') && !f.path.includes('/stage/'));
        vm.setEditingTarget(rt.targets.find(t => !t.isStage).id);
        const content = 'when.flagclicked(() => { gandiShader.attach("_world_", "grayscale", "base");' +
            'gandiShader.attach("_final_", "tint", "edge", {color: "#00ff00", strength: 0.5}); });';
        await callTool('write_file', {ref: script.path, content, baseRev: script.rev});
        for (let i = 0; i < 50 && !document.querySelector('.gandi-shader-color'); i++) {
            await new Promise(resolve => setTimeout(resolve, 100));
        }
        const dot = document.querySelector('.gandi-shader-color');
        const saved = await vm.saveProjectSb3();
        await vm.loadProject(await saved.arrayBuffer());
        vm.greenFlag();
        for (let i = 0; i < 50 && !rt.gameShaders.byOwner.size; i++) await new Promise(resolve => setTimeout(resolve, 100));
        const layers = [...rt.gameShaders.byOwner.values()][0];
        const result = [Boolean(dot), layers?.get('base')?.values.strength, layers?.get('edge')?.values.color,
            layers?.get('edge')?.values.strength];
        vm.stopAll();
        return result;
    });
    check('DSL 3 arguments and expanded color survive save/reload', JSON.stringify(dsl) === '[true,1,[0,1,0],0.5]', JSON.stringify(dsl));
} finally {
    await browser.close();
    finish();
}
