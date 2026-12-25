// SPDX-License-Identifier: MIT
// Requires a fresh VM prebundle and the built physics extension. No external project or account.
import {boot, checker, launch} from './lib.mjs';

const {page, browser} = await launch({width: 1280, height: 800});
const {check, finish} = checker();
try {
    await boot(page);
    const tests = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const rt = vm.runtime;
        const em = vm.extensionManager;
        await em.loadExtensionURL('gandiShader');
        const url = location.origin + '/engine/gandi-physics.js';
        if (!em.isExtensionLoaded(url)) await em.loadExtensionURL(url);
        const ctrl = rt.ext_gandiPhysics.controller;
        await ctrl.ready;
        const {compileDsl} = await import('/src/dsl/index.ts');
        const {runtimeSchema} = await import('/src/dsl/runtimeSchema.ts');
        const schema = runtimeSchema();
        const originals = () => rt.targets.filter(t => t.isOriginal && !t.isStage);
        if (originals().length < 2) await vm.duplicateSprite(originals()[0].id);
        const [hero, enemy] = originals();
        const out = [];
        const test = (name, ok, details) => out.push([name, Boolean(ok), JSON.stringify(details)]);
        // An empty project can have transparent costumes. Use a known 48×48 opaque silhouette.
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 48;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#0000ff';
        ctx.fillRect(0, 0, 48, 48);
        const skin = rt.renderer.createBitmapSkin(canvas, 1, [24, 24]);
        const pixel = () => {
            const gl = rt.renderer.gl;
            const rgba = new Uint8Array(4);
            gl.readPixels((0.5 - 18 / rt.stageWidth) * gl.canvas.width, gl.canvas.height / 2,
                1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
            return Array.from(rgba);
        };
        const shader = [
            'uniform float p_who;',
            'uniform bool p_hit;',
            'uniform bool p_touch;',
            'uniform vec2 p_normal;',
            'uniform vec2 p_point;',
            'uniform float p_pixels;',
            'uniform float p_order;',
            'vec4 shade(Surface s){return p_hit ? vec4(1.,0.,0.,s.color.a) : s.color;}'
        ].join('\n');
        const script = compileDsl([
            'when.flagclicked(() => {',
            'gandiShader.attach("_myself_", ' + JSON.stringify(shader) + ', "test");',
            'gandiShader.bindParameter("test","who","auto",gandiShader.actorValue("tag:enemy","contactObjectID"));',
            'gandiShader.bindParameter("test","hit","auto",gandiShader.actorValue("tag:enemy","touching"));',
            'gandiShader.bindParameter("test","touch","auto",gandiPhysics.isTouching("tag:enemy"));',
            'gandiShader.bindParameter("test","normal","auto",gandiShader.actorValue("_all_","contactNormal"));',
            'gandiShader.bindParameter("test","point","auto",gandiShader.actorValue("id:0","contactPoint"));',
            'gandiShader.bindParameter("test","pixels","auto",gandiShader.actorValue("tag:enemy","overlapObjectID"));',
            'gandiShader.bindParameter("test","order","auto",gandiShader.actorValue("_myself_","layer"));',
            '});'
        ].join('\n'), {schema, autoLayout: false});
        if (script.diagnostics.length) throw Error(JSON.stringify(script.diagnostics));
        const hat = Object.values(script.blocks).find(b => b.opcode === 'event_whenflagclicked');
        for (const block of Object.values(script.blocks)) hero.blocks.createBlock(block);
        hero.blocks.resetCache();
        const cmd = (TARGET, PROP, target = hero) => rt.getOpcodeFunction('gandiShader_actorValue')(
            {TARGET, PROP}, {target, thread: {}, stackFrame: {}});
        for (const compiled of [false, true]) {
            const mode = compiled ? ' compiled' : ' interpreted';
            vm.setCompilerOptions({enabled: compiled});
            vm.greenFlag();
            const thread = rt.threads.find(t => t.topBlock === hat.id);
            rt._step();
            const manager = rt.gameShaders;
            const m = manager.byOwner.get(hero)?.get('test');
            test('live readers all loaded in requested mode' + mode,
                thread && !!thread.isCompiled === compiled && m?.bindings?.size === 7,
                [thread?.isCompiled, m?.bindings?.size, manager.errors.get(hero)]);
            if (!m) throw Error('No material: ' + manager.errors.get(hero));
            const v = m.values;
            const stage = rt.getTargetForStage();
            enemy.setXY(190, 130);
            const spawn = (id, x) => {
                const t = enemy.makeClone();
                t.sceneId = stage.sceneId;
                t.DollyPro = {ID: id, isInGroup: {enemy: true}};
                rt.addTarget(t, {});
                t.setXY(x, 0);
                t.setVisible(true);
                return t;
            };
            const first = spawn(0, 16);
            const second = spawn('B', 170);
            const world = ctrl.world('default');
            const body = (t, id, x, type) => {
                t.setXY(x, 0);
                t.setVisible(true);
                ctrl.enableTarget(t, {id, type, gravityScale: 0, shapes: [{id: 'shape', type: 'circle', radius: 10}]},
                    {persist: false});
            };
            body(hero, 'me', 0, 'dynamic');
            body(first, 'a', 16, 'static');
            body(second, 'b', 170, 'static');
            for (const t of [hero, first, second]) rt.renderer.updateDrawableSkinId(t.drawableID, skin);
            const step = () => {
                world.advance(1 / 60, {single: true});
                manager.step();
                rt.renderer.dirty = true;
                rt.renderer.draw();
            };
            step();
            const red = pixel();
            test('physics contact turns the visible part of the sprite red' + mode, red[0] > 245 && red[2] < 10, red);
            const all = JSON.parse(cmd('_all_', 'contacts'));
            test('a tagged clone enters, point and normal come from a real physics contact' + mode,
                v.hit === true && v.touch === true && v.who === first.drawableID + 1 &&
                v.normal[0] > 0.9 && v.point[0] > 0 && v.point[0] < 16 &&
                all.length === 1 && all[0].targetId === '0' && all[0].tags[0] === 'enemy',
                [v, all, manager.errors.get(hero)]);
            test('pixel and layer readers identify the same clone and the actual render order' + mode,
                v.pixels === first.drawableID + 1 && cmd('tag:enemy', 'overlapId') === '0' &&
                cmd('id:0', 'overlapName') === enemy.getName() && cmd('id:B', 'overlap') === 0 &&
                v.order === rt.renderer.getMaterialOrder(hero.drawableID), [v, cmd('tag:enemy', 'overlaps')]);
            world.teleport('a', -185, 0);
            first.setXY(-185, 0);
            step();
            const blue = pixel();
            test('leaving restores the original blue pixels' + mode, blue[2] > 245 && blue[0] < 10, blue);
            test('moving away clears contacts, vectors and overlap IDs without a new binding' + mode,
                !v.hit && !v.touch && v.who === 0 && v.pixels === 0 &&
                v.normal.join() === '0,0' && v.point.join() === '0,0' && cmd('_all_', 'contacts') === '[]', v);
            world.teleport('b', 12, 0);
            second.setXY(12, 0);
            step();
            step();
            test('the second clone is selected after re-entry' + mode,
                v.who === second.drawableID + 1 && v.pixels === v.who && cmd('tag:enemy', 'contactId') === 'B' &&
                cmd('id:0', 'touching') === 0, [v, cmd('_all_', 'contacts')]);
            delete second.DollyPro.isInGroup.enemy;
            manager.step();
            test('tag changes take effect with the same physical contact' + mode,
                !v.hit && !v.touch && !v.pixels && cmd('id:B', 'touching') === 1 && cmd('id:B', 'overlap') === 1, v);
            vm.stopAll();
            test('stopping clears the samplers' + mode, !m.bindings?.size && !manager.byOwner.size);
        }
        return out;
    });
    for (const row of tests) check(...row);
    check('no uncaught browser errors', !page.errs.length, page.errs.join('; '));
    finish();
} finally {
    await browser.close();
}
