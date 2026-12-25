// SPDX-License-Identifier: MIT
// Exercise VM opcodes against the installed physics FX, renderer and scene clock.
import {boot, checker, launch} from './lib.mjs';

const {page, browser} = await launch({width: 1280, height: 800});
const {check, finish} = checker();
try {
    await boot(page);
    await page.evaluate(async () => {
        const {vm} = window.__engine;
        const em = vm.extensionManager;
        // Load the built FX just as the editor does, sharing its clock with native extensions.
        if (!em.isExtensionLoaded('gandiPhysics')) {
            await em.loadExtensionURL(location.origin + '/engine/gandi-physics.js');
        }
        for (const id of ['gandiAnimation', 'gandiScene', 'gandiShader', 'gandiTilemap', 'gandiUI']) {
            if (!em.isExtensionLoaded(id)) await em.loadExtensionURL(id);
        }
        const sprites = () => vm.runtime.targets.filter(t => !t.isStage && t.isOriginal);
        while (sprites().length < 5) await vm.duplicateSprite(sprites()[0].id);
        await vm.runtime.ext_gandiPhysics.controller.ready;
        vm.greenFlag();
    });
    const sound = await page.evaluate(async () => {
        const rt = window.__engine.vm.runtime;
        const target = rt.targets.find(t => !t.isStage);
        const SOUND = 'silent-track';
        // Decode a two-second mono PCM fixture, independent of the default project's sound library.
        const data = new Uint8Array(32044);
        const bytes = new DataView(data.buffer);
        data.set(new TextEncoder().encode('RIFF'));
        bytes.setUint32(4, data.length - 8, true);
        data.set(new TextEncoder().encode('WAVEfmt '), 8);
        bytes.setUint32(16, 16, true);
        bytes.setUint16(20, 1, true);
        bytes.setUint16(22, 1, true);
        bytes.setUint32(24, 8000, true);
        bytes.setUint32(28, 16000, true);
        bytes.setUint16(32, 2, true);
        bytes.setUint16(34, 16, true);
        data.set(new TextEncoder().encode('data'), 36);
        bytes.setUint32(40, data.length - 44, true);
        await rt.audioEngine.audioContext.resume();
        const player = await rt.audioEngine.decodeSoundPlayer({data});
        target.sprite.soundBank.addSoundPlayer(player);
        target.sprite.sounds.push({name: SOUND, soundId: player.id});
        const op = (name, args) => rt.getOpcodeFunction(name)(args, {target, stackFrame: {}, thread: {}});
        const read = PROP => op('gandiAnimation_beatValue', {SOUND, BPM: 240, METER: 4, OFFSET: 0, PROP});
        const control = ACTION => op('sound_control', {SOUND_MENU: SOUND, ACTION});
        const wait = () => new Promise(resolve => setTimeout(resolve, 75));
        op('sound_playfrom', {SOUND_MENU: SOUND, SECONDS: 0.1});
        control('pause');
        const paused = read('position');
        const phase = read('phase');
        await wait();
        const held = read('position');
        control('resume');
        await wait();
        const played = read('position');
        control('stop');
        return {paused, phase, held, played, stopped: read('position')};
    });
    check('Web Audio offset, beat phase, pause, resume and stop', sound.paused >= 0.1 &&
        Math.abs(sound.phase - ((sound.paused * 4) % 1) * 100) < 1e-4 &&
        sound.held === sound.paused && sound.played > sound.held && sound.stopped === 0, JSON.stringify(sound));
    const results = await page.evaluate(() => {
        const rt = window.__engine.vm.runtime;
        const stage = rt.getTargetForStage();
        const [hero, tall, bridge, ramp, mapTarget] = rt.targets.filter(t => !t.isStage && t.isOriginal);
        const ctrl = rt.ext_gandiPhysics.controller;
        const world = ctrl.world('default');
        const renderer = rt.renderer;
        const tm = rt.tilemaps;
        const out = [];
        const test = (label, yes, detail) => out.push([label, !!yes, JSON.stringify(detail)]);
        const op = (target, name, args = {}) => {
            const fn = rt.getOpcodeFunction(name);
            if (!fn) throw Error('Missing opcode ' + name);
            return fn(args, {target, stackFrame: {}, thread: {}, yield () {}});
        };
        const physics = (target, name, args) => op(target, 'gandiPhysics_' + name, args);
        const anim = (target, name, args) => op(target, 'gandiAnimation_' + name, args);
        const scene = (name, args) => op(stage, 'gandiScene_' + name, args);
        const tile = (name, args) => op(mapTarget, 'gandiTilemap_' + name, args);
        const value = (target, PROP) => physics(target, 'elevationValue', {PROP});
        const pose = target => [target.x, target.y, value(target, 'z')];
        const step = (frames, dx = 0, dy = 0) => {
            for (let i = 0; i < frames; i++) {
                for (const t of [hero, tall]) physics(t, 'topdown', {X: dx, Y: dy});
                world.advance(1 / 60, {single: true});
            }
            ctrl.writeTargets(world, 1);
        };
        ctrl.updateWorld('default', {view: 'oblique', hz: 60}, {persist: false});
        const body = (t, id, x, y, shape, type = 'static') => {
            t.setXY(x, y);
            t.setVisible(true);
            t.setSize(100);
            const e = ctrl.enableTarget(t, {id, type, shapes: [{id: 'foot', ...shape}]}, {persist: false});
            if (!e.record) throw Error('Expected immediate shape on ' + id);
        };
        body(bridge, 'deck', 0, 0, {type: 'rectangle', width: 128, height: 64});
        body(ramp, 'slope', -144, 0, {type: 'rectangle', width: 160, height: 64});
        body(hero, 'small', -20, -90, {type: 'circle', radius: 7}, 'character');
        body(tall, 'tall', 20, -90, {type: 'circle', radius: 7}, 'character');
        physics(bridge, 'setSurface', {TYPE: 'flat', FROM: 80, TO: 80, THICKNESS: 12});
        physics(ramp, 'setSurface', {TYPE: 'right', FROM: 0, TO: 80, THICKNESS: 12});
        physics(hero, 'setElevation', {Z: 0, HEIGHT: 48});
        physics(tall, 'setElevation', {Z: 0, HEIGHT: 72});
        step(23, 0, 1);
        test('48 fits under 68, 72 is blocked', value(hero, 'clearance') === 68 &&
            hero.y > -32 && tall.y < -32, [pose(hero), pose(tall), value(hero, 'clearance')]);
        step(4);
        hero.setXY(0, 0);
        tall.setXY(0, 0);
        physics(tall, 'setElevation', {Z: 80, HEIGHT: 72});
        step(4);
        ctrl.depth.sort();
        const order = [hero, bridge, tall].map(t => renderer._drawList.indexOf(t.drawableID));
        test('lower actor, bridge deck, upper actor draw in order',
            order[0] >= 0 && order[0] < order[1] && order[1] < order[2], order);
        const lifted = renderer._allDrawables[tall.drawableID];
        test('same XY, independent support, projected image', value(tall, 'support') === bridge.getName() &&
            Math.abs(tall.y - hero.y) < 0.1 && lifted._elevation === 80 && value(hero, 'z') === 0,
        [pose(hero), pose(tall), value(tall, 'support'), lifted._elevation]);
        physics(hero, 'changeElevation', {PROP: 'jump', VALUE: 100});
        let peak = 0;
        for (let i = 0; i < 45; i++) {
            step(1);
            peak = Math.max(peak, value(hero, 'z'));
        }
        test('jump hits underside and lands', peak === 20 && value(hero, 'z') === 0, peak);
        ctrl.updateBody('small', {x: -230, y: 0}, {persist: false});
        step(52, 1);
        test('ramp joins the bridge without a jump', value(hero, 'z') === 80 &&
            value(hero, 'support') === bridge.getName(), pose(hero));
        step(12);
        hero.setXY(0, 0);
        tall.setXY(0, 0);
        physics(hero, 'setElevation', {Z: 0, HEIGHT: 48});
        physics(tall, 'setElevation', {Z: 80, HEIGHT: 48});
        step(1);
        const hits = [];
        const originalHats = rt.startHats;
        const originalNow = Object.getOwnPropertyDescriptor(performance, 'now');
        let now = performance.now();
        const clock = rt.animation.clock;
        try {
            Object.defineProperty(performance, 'now', {configurable: true, value: () => now});
            rt.startHats = function (opName, fields, target, params, ...rest) {
                if (opName === 'gandiAnimation_whenCombat') hits.push(params.combat);
                return originalHats.call(this, opName, fields, target, params, ...rest);
            };
            const tick = ms => {
                now += ms;
                rt.emit('BEFORE_EXECUTE');
                rt.animation.step();
                rt.gameShaders.step();
            };
            tick(0);
            anim(hero, 'hurtCircle', {X: 0, Y: 0, RADIUS: 12});
            anim(tall, 'attack', {X: 0, Y: 0, RADIUS: 8, DELAY: 0, SECONDS: 0.5});
            tick(30);
            test('overlapping attack on another floor misses', hits.length === 0 &&
                hero.x === tall.x && hero.y === tall.y && value(tall, 'z') === 80, [hits, pose(hero), pose(tall)]);
            physics(tall, 'setElevation', {Z: 0, HEIGHT: 48});
            anim(hero, 'guard', {MODE: 'guard', DELAY: 0, SECONDS: 0.15});
            tick(30);
            tick(30);
            test('one blocked hit per attack', hits.join() === 'blocked,guard' &&
                anim(tall, 'combatValue', {PROP: 'count'}) === 1, hits);
            for (const [TARGET, NAME] of [['_world_', 'field'], ['_ui_', 'hud']]) {
                op(stage, 'gandiShader_attach', {TARGET, SOURCE: 'scan', NAME});
            }
            const field = rt.gameShaders.get(stage, 'field');
            const hud = rt.gameShaders.get(stage, 'hud');
            scene('worldRate', {RATE: 25});
            scene('freezeWorld', {SECONDS: 0.08});
            scene('shakeWorld', {SECONDS: 0.15, AMOUNT: 6});
            const projection = Array.from(renderer._projection);
            const mouse = () => [rt.ioDevices.mouse.getScratchX(), rt.ioDevices.mouse.getScratchY()];
            const cursor = mouse();
            const start = world.time;
            tick(40);
            rt.emit('AFTER_EXECUTE');
            const shifted = renderer._worldProjection();
            renderer.draw();
            test('shared world clock freezes physics and world shader; UI advances', ctrl.sceneClock === clock &&
                world.time === start && field.delta === 0 && Math.abs(hud.delta - 0.04) < 1e-7,
            [start, world.time, field.delta, hud.delta]);
            test('shake leaves original camera and aim intact', shifted[12] !== projection[12] &&
                projection.every((n, i) => renderer._projection[i] === n) && cursor.join() === mouse().join(),
            [shifted[12], projection[12], mouse()]);
            tick(80);
            rt.emit('AFTER_EXECUTE');
            test('freeze expires into slow motion', Math.abs(field.delta - 0.01) < 1e-7 &&
                Math.abs(hud.delta - 0.08) < 1e-7, [field.delta, hud.delta]);
            tick(80);
            rt.emit('AFTER_EXECUTE');
            test('camera settles and physics resumes', !renderer._worldShake && world.time > start,
                [start, world.time, renderer._worldShake]);
        } finally {
            rt.startHats = originalHats;
            if (originalNow) Object.defineProperty(performance, 'now', originalNow);
            else delete performance.now;
        }
        mapTarget.setXY(0, 0);
        tm.addTileset(mapTarget, {name: 'brick', tileWidth: 16, tileHeight: 16, tiles: {1: {name: 'wall', tags: 1}}});
        const map = tm.addMap(mapTarget, {name: 'arena', cols: 10, rows: 8, tileWidth: 16, tileHeight: 16, layers: ['rock']});
        const layer = map.getLayer('rock');
        const [X, Y] = tm.cellToStage(mapTarget, map, 5, 2);
        const paint = TILE => tile('paintCircle', {LAYER: 'rock', X, Y, RADIUS: 17, TILE});
        const path = () => tm.fieldTo(mapTarget, X + 32, Y, 3, 2).dist[23];
        const ray = () => tm.rayFrom(mapTarget, tm.worldOf(mapTarget), X - 64, Y, 1, 0, 1, 128);
        paint('wall');
        const closed = [layer.data().count, path(), ray()];
        paint('_empty_');
        const open = [layer.data().count, path(), ray()];
        const saved = tile('snapshot');
        paint('wall');
        tile('restore', {DATA: saved});
        test('digging reopens path and ray; empty chunk stays gone on restore',
            closed[0] === 5 && closed[1] > 4 && closed[2] < 128 && open[0] === 0 && open[1] === 4 &&
            open[2] === Infinity && !layer.data().chunks.size && path() === 4, [closed, open, layer.data().chunks.size]);
        window.__engine.vm.stopAll();
        test('stop resets the clock, combat and elevation', clock.rate(stage) === 1 &&
            !rt.animation.combat.states.size && lifted._elevation === 0);
        return out;
    });
    for (const row of results) check(...row);
    check('no uncaught browser errors', !page.errs.length, page.errs.join('; '));
    finish();
} finally {
    await browser.close();
}
