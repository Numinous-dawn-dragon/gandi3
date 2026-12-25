// SPDX-License-Identifier: MIT
// Exercise the built lighting and particle bundles against real WebGL output in an isolated editor.
import assert from 'node:assert/strict';
import {boot, launch} from './lib.mjs';

const {browser, page} = await launch();
try {
    await boot(page, {timeout: 120000});
    const result = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const em = vm.extensionManager;
        const builds = [];
        for (const file of ['lighting', 'particles']) {
            await em.loadExtensionURL(location.origin + '/engine/gandi-' + file + '.js');
            builds.push(window.__GANDI_ENGINE_BUILD__);
        }
        await em.loadExtensionURL('gandiShader');
        const rt = vm.runtime;
        const r = rt.renderer;
        const gl = r.gl;
        const editor = await import('/src/engine/pages/fx/data.ts');
        const original = editor.sprites()[0];
        const ctl = editor.lightingHandle().extension;
        const clone = original.makeClone();
        rt.addTarget(clone);
        const op = (name, args, target = original) =>
            rt.getOpcodeFunction(name)(args, {target, stackFrame: {}, thread: {}});
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = 52;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#466889';
        ctx.fillRect(0, 0, 52, 52);
        ctx.fillStyle = '#fff';
        ctx.fillRect(16, 5, 6, 42);
        const skin = r.createBitmapSkin(canvas, 1, [26, 26]);
        [original, clone].forEach((target, i) => {
            target.setXY(i ? 68 : -68, 0);
            target.setVisible(true);
            r.updateDrawableSkinId(target.drawableID, skin);
        });
        editor.setScene({on: true, ambientIntensity: 20, sun: true, sunIntensity: 85, sunDirection: 50,
            bloom: 0, mist: 0, bevel: 5, specular: 80, relief: 100});
        const flush = () => {
            ctl.lightRig.refresh();
            ctl.materialRig.refresh();
            ctl.lighting.flush();
            rt.gameShaders.step();
            r.dirty = true;
            r.draw();
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const err = gl.getError();
            if (err || r.lighting.error) throw Error('WebGL ' + err + ' ' + r.lighting.error);
        };
        const pixel = (x, y) => {
            const out = new Uint8Array(4);
            gl.readPixels((.5 + x / rt.stageWidth) * gl.canvas.width,
                (.5 + y / rt.stageHeight) * gl.canvas.height, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
            return Array.from(out.slice(0, 3));
        };
        const surface = (t, MODE, intensity) => op('gandiLighting_setSurface', {
            TARGET: '_myself_', MODE, KEY1: 'specular', VALUE1: intensity, KEY2: 'bevel', VALUE2: 6
        }, t);
        surface(original, 'flat', 0);
        surface(clone, 'bevel', 85);
        flush();
        const read = id => {
            const u = r.lighting.uniformsFor(r._allDrawables[id]);
            return [u.u_litSpecular, u.u_litNormalOn, ...u.u_litParams];
        };
        const flat = read(original.drawableID);
        const metal = read(clone.drawableID);
        const equal = Array.from({length: 28}, (_, i) =>
            String(pixel(-68 + i - 14, 0)) === String(pixel(68 + i - 14, 0))).every(Boolean);
        op('gandiLighting_setMine', {PROP: 'emission', VALUE: 100}, original);
        flush();
        const emissive = read(original.drawableID);
        surface(clone, 'normal', 0);
        flush();
        const missing = read(clone.drawableID);
        editor.setScene({on: false});
        original.setVisible(false);
        clone.setVisible(false);
        flush();
        const plain = pixel(0, 22);
        const add = x => op('gandiParticles_trailAt', {
            NAME: 'blade', X1: x, Y1: -35, X2: x, Y2: 35, COLOR: '#ff3020', SECONDS: 1
        });
        add(-50);
        const trails = rt.gameTrails;
        const controller = trails.controller;
        const stage = rt.getForegroundStage();
        controller.sceneDt.set(stage, .05);
        trails.step();
        add(50);
        trails.step();
        flush();
        const trail = pixel(0, 22);
        const n = trails.get(original, 'blade').points.length;
        op('gandiShader_attachPart', {KIND: '_trail_', ID: 'blade', SOURCE: 'invert', NAME: 'ink'});
        flush();
        const filtered = pixel(0, 22);
        controller.sceneDt.set(stage, 0);
        const clock = trails.get(original, 'blade').time;
        trails.step();
        const frozen = trails.get(original, 'blade').time === clock;
        op('gandiParticles_controlTrail', {NAME: 'blade', ACTION: 'clear'});
        flush();
        const restored = pixel(0, 22);
        op('gandiParticles_trailOn', {NAME: 'edge', ROOT: '_center_', TIP: '_tip_', SECONDS: .3, COLOR: '#fff'}, clone);
        clone.setVisible(true);
        controller.sceneDt.set(stage, .05);
        trails.step();
        clone.setDirection(30);
        trails.step();
        const anchored = trails.get(clone, 'edge')?.points.length || 0;
        rt.disposeTarget(clone);
        const removed = trails.count === 0;
        const tm = rt.tilemaps;
        const tiles = tm.addTileset(original, {name: 'board', tileWidth: 32, tileHeight: 32, tiles: {1: {name: 'brick'}}});
        canvas.width = canvas.height = 32;
        ctx.fillStyle = '#f00';
        ctx.fillRect(0, 0, 32, 32);
        tiles.atlas = r.tilemap.createAtlas();
        tm._fillAtlas(tiles, canvas, 1);
        const map = tm.addMap(original, {name: 'A', cols: 4, rows: 4, tileWidth: 32, tileHeight: 32, layers: ['A', 'B']});
        map.slotOf(tiles.id);
        for (let y = 0; y < 4; y++) {
            for (let x = 0; x < 4; x++) map.getLayer(x < 2 ? 'A' : 'B').set(x, y, 1);
        }
        tm._syncAtlases(original.sprite);
        tm.ensure(original);
        original.setXY(0, 0);
        original.setVisible(true);
        op('gandiShader_attachPart', {KIND: '_layer_', ID: 'A', NAME: 'left', SOURCE: 'invert'});
        flush();
        const tileColors = [pixel(-24, 0), pixel(24, 0)];
        editor.setScene({on: true, sun: true, sunIntensity: 75, ambientIntensity: 12, bloom: 0, bevel: 5, specular: 40});
        op('gandiLighting_setSurface', {TARGET: 'A', MODE: 'flat', KEY1: 'emission', VALUE1: 50});
        op('gandiLighting_setSurface', {TARGET: 'B', MODE: 'bevel', KEY1: 'bevel', VALUE1: 4});
        flush();
        const litA = pixel(-24, 0);
        const layers = original.tilemapState.entries.map(e => r._allDrawables[e.drawableID]._lighting?.surface);
        add(0);
        vm.stopAll();
        const clean = trails.count === 0 && !rt.gameShaders.byOwner.size;
        return {builds, flat, metal, equal, emissive, missing, plain, trail, filtered, restored, n, frozen, anchored, removed,
            clean, tileColors, litA, layers};
    });
    console.log(result);
    assert.equal(result.flat[0], 0);
    assert.equal(result.flat[3], 0);
    assert.equal(result.flat[5], 0);
    assert.equal(result.metal[0], .85);
    assert.ok(result.metal[5] > 0 && !result.equal, 'same image has different shading on two surfaces');
    assert.equal(result.emissive[4], 1);
    assert.equal(result.missing[1], 0);
    assert.equal(result.missing[5], 0);
    assert.notDeepEqual(result.plain, result.trail);
    assert.notDeepEqual(result.filtered, result.trail);
    assert.deepEqual(result.plain, result.restored);
    assert.ok(result.n > 2 && result.frozen && result.anchored > 2 && result.removed && result.clean);
    assert.deepEqual(result.tileColors, [[0, 255, 255], [255, 0, 0]]);
    assert.deepEqual(result.layers, ['flat', 'bevel']);
    assert.ok(result.litA[0] < result.litA[1] && result.litA[0] < result.litA[2], 'lit map keeps its shader');
    console.log('ok - surface overrides, world trails, custom shader and lifecycle');
} finally {
    await browser.close();
}
