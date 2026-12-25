// SPDX-License-Identifier: MIT
// Run with a fresh VM prebundle and the three built FX. The fixture supplies Dolly Pro's public
// target fields and live indexes. No third-party extension or previously saved project is required.
import {boot, checker, launch} from './lib.mjs';

const {page, browser} = await launch({width: 1280, height: 800});
const {check, finish} = checker();
try {
    await boot(page);
    const tests = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const rt = vm.runtime;
        const em = vm.extensionManager;
        for (const name of ['lighting', 'particles', 'physics']) {
            const url = location.origin + '/engine/gandi-' + name + '.js';
            if (!em.isExtensionLoaded(url)) await em.loadExtensionURL(url);
        }
        const {compileDsl} = await import('/src/dsl/index.ts');
        const {runtimeSchema} = await import('/src/dsl/runtimeSchema.ts');
        const schema = runtimeSchema();
        const ph = rt.ext_gandiPhysics;
        const particles = rt.ext_gandiParticles;
        const lighting = rt.ext_gandiLighting;
        await ph.controller.ready;
        const sprites = () => rt.targets.filter(t => t.isOriginal && !t.isStage);
        if (sprites().length < 2) await vm.duplicateSprite(sprites()[0].id);
        vm.greenFlag();

        const stage = rt.getTargetForStage();
        const [hero, actor] = sprites();
        const out = [];
        const test = (label, ok, details) => out.push([label, Boolean(ok), JSON.stringify(details)]);
        const util = {target: stage, thread: {}, stackFrame: {}};
        const call = (block, args, ctx = util) => rt.getOpcodeFunction(block)(args, ctx);
        const mine = {...util, target: hero};
        const light = NAME => call('gandiLighting_lightValue', {NAME, PROP: 'intensity'});
        const size = NAME => call('gandiParticles_emitterValue', {NAME, PROP: 'size'});
        const play = AT => call('gandiParticles_play', {AT, EFFECT: 'explosion'});
        const last = () => particles.emittersNamed('_last_', util);
        const touch = OTHER => call('gandiPhysics_isTouching', {OTHER}, mine);

        const items = {
            light: [{v: 3, id: 'bulb', name: 'tag:empty', on: true, intensity: 140}],
            emitter: [{v: 2, id: 'fumes', name: 'tag:empty', on: true, effect: 'fire', when: 'manual'}]
        };
        actor.extensionStorage['gandi3.engine'] = {objects: {'': {items}}};
        const spawn = (x, id, scene = stage.sceneId) => {
            const clone = actor.makeClone();
            clone.sceneId = scene;
            clone.DollyPro = {ID: id, isInGroup: {enemy: true}};
            rt.addTarget(clone, {});
            clone.setXY(x, 0);
            return clone;
        };
        actor.DollyPro = {ID: 'captain', isInGroup: {}};
        const first = spawn(25, '0');
        const second = spawn(72, 'reserve');
        const remote = spawn(120, 'elsewhere', 'remote-scene');
        const index = {IDtoTargets: Object.create(null), groupsOfClones: {enemy: ['0', 'reserve', 'elsewhere']}};
        for (const t of [actor, first, second, remote]) index.IDtoTargets[t.DollyPro.ID] = t;
        rt['ext_witCat.dollyPro'] = index;
        const name = actor.getName();
        test('dynamic menus list the original once, never runtime clone IDs', [
            lighting.lightMenu(), lighting.surfaceMenu(), particles.placeMenu(), particles.emitterMenu()
        ].every(menu => menu.filter(x => x.value === 'name:' + name).length === 1 &&
            !menu.some(x => x.value === 'id:reserve')) && ph.whoMenu().some(x => x.value === name), name);
        const owner = {...util, target: actor};
        const lamps = NAME => call('gandiLighting_lightValue', {NAME, PROP: 'intensity'}, owner);
        const emitters = NAME => call('gandiParticles_emitterValue', {NAME, PROP: 'size'}, owner);
        test('reserved selector text can address a literal item without fallback',
            lamps('resource:tag:empty') === 140 && emitters('resource:tag:empty') === 100 &&
            lamps('tag:empty') === '' && emitters('tag:empty') === '');

        call('gandiLighting_setSurface', {TARGET: 'tag:enemy', MODE: 'flat', KEY1: 'specular', VALUE1: 0});
        const mat = t => lighting.materialRig.dataFor(t);
        test('stage surface command applies to tagged clones in this scene only',
            [first, second].every(t => mat(t).surface === 'flat' && mat(t).specular === 0) &&
            [actor, remote].every(t => mat(t).surface !== 'flat'));
        call('gandiLighting_setLight', {NAME: 'enemy', PROP: 'intensity', VALUE: 172});
        call('gandiLighting_setLight', {NAME: 0, PROP: 'intensity', VALUE: 211});
        call('gandiParticles_setEmitter', {NAME: 'tag:enemy', PROP: 'size', VALUE: 123});
        test('numeric zero and bare names, multi-owner reads in group order, tag and ID precedence',
            light('tag:enemy') === 211 && light('reserve') === 172 && light(name) === 140 &&
            size('id:0') === 123 && size('id:reserve') === 123 && size('name:' + name) === 100 &&
            light('id:elsewhere') === '' && size('id:elsewhere') === '',
            [light('tag:enemy'), light('reserve'), light(name), size('id:0'), size(name)]);

        const at = value => particles.controller.worldApi.spritePosition(value, stage);
        test('a force requiring a single source rejects ambiguous or foreign groups',
            at('tag:enemy') === null && at('id:elsewhere') === null && at('id:0')?.x === first.x);
        play('tag:enemy');
        const plays = last().map(h => h.data.x);
        test('play and last cover the same batch at the selected positions',
            plays.length === 2 && plays[0] === first.x && plays[1] === second.x, plays);
        play('id:gone');
        test('a missing target never spawns at the caller or reuses the last batch', !last().length);
        play('_myself_');
        test('stage _myself_ still spawns at the origin', last().length === 1 && last()[0].data.x === 0);
        const waiting = call('gandiParticles_playWait', {AT: 'tag:enemy', EFFECT: 'explosion'});
        const batch = last();
        test('waiting tracks all live finite effects', !!waiting && batch.length === 2 &&
            batch.every(h => particles.waiting.some(w => w.handle === h)));
        particles.stopRuntime();
        await waiting;

        const ctrl = ph.controller;
        const world = ctrl.world('default');
        const body = (target, id, x, type) => {
            target.setXY(x, 0);
            return ctrl.enableTarget(target, {id, type, shapes: [{id: 'shape', type: 'circle', radius: 10}]},
                {persist: false});
        };
        body(hero, 'player', 0, 'dynamic');
        body(first, 'one', 15, 'static');
        body(second, 'two', 72, 'static');
        world.advance(1 / 60, {single: true});
        test('contact matches role clones, tag, native and public ID without selecting a sibling',
            touch(name) && touch('tag:enemy') && touch('id:0') && touch(first.id) && !touch('id:reserve') &&
            !touch('tag:other'), [touch(name), touch('tag:enemy'), touch('id:0'), touch(first.id), touch('id:reserve')]);
        const ray = () => call('gandiPhysics_rayValue', {X1: 0, Y1: 0, X2: 120, Y2: 0, PROP: 'targetId'}, mine);
        test('ray returns a public clone ID including zero', ray() === '0', ray());
        const sweep = call('gandiPhysics_sweepValue', {DX: -48, DY: 0, PROP: 'targetId'}, {...util, target: second});
        test('sweep identifies the same clone', sweep === '0', sweep);
        // Capture the real particle event payload at the VM boundary and feed it to the registered reporter.
        const start = rt.startHats;
        let notify;
        try {
            rt.startHats = function (opcode, fields, target, hatParam, scene) {
                if (opcode === 'gandiParticles_whenNotify' && target === first) {
                    notify = call('gandiParticles_notifyValue', {PROP: 'targetId'}, {target, thread: {hatParam}});
                }
                return start.call(this, opcode, fields, target, hatParam, scene);
            };
            particles.dispatchNotify([{name: 'hit', target: first, stage, effect: 'fire', vx: 4, vy: 2}]);
        } finally {
            rt.startHats = start;
        }
        test('particle notification IDs are not rounded or converted to numbers', notify === '0', notify);
        const connect = OTHER => call('gandiPhysics_connect', {NAME: 'link', OTHER, TYPE: 'revolute'}, mine);
        connect('reserve');
        const links = () => [...world.joints.values()].filter(j => j.config.name === 'link').map(j => j.config.b);
        test('connecting by ID binds the requested clone', links().length === 1 && links()[0] === 'two', links());

        // Pass the ID reporter directly from the physics hat to both other FX packages.
        const source = `gandiPhysics.whenHit("leave", "tag:enemy", () => {
            gandiLighting.setLight(gandiPhysics.hitValue("targetId"), "intensity", 267);
            gandiParticles.setEmitter(gandiPhysics.hitValue("targetId"), "size", 149);
        });`;
        const script = compileDsl(source, {schema, autoLayout: false});
        if (script.diagnostics.length) throw new Error(JSON.stringify(script.diagnostics));
        const hat = Object.values(script.blocks).find(b => b.opcode === 'gandiPhysics_whenHit');
        for (const block of Object.values(script.blocks)) hero.blocks.createBlock(block);
        hero.blocks.resetCache();
        for (const compiled of [false, true]) {
            vm.setCompilerOptions({enabled: compiled});
            call('gandiLighting_setLight', {NAME: 'id:0', PROP: 'intensity', VALUE: 210});
            call('gandiParticles_setEmitter', {NAME: 'id:0', PROP: 'size', VALUE: 130});
            ph.dispatch({type: 'end', a: 'player', b: 'one'});
            const thread = rt.threads.find(t => t.topBlock === hat.id);
            rt._step();
            test('physics ID reporter drives light and particle commands, compiled=' + compiled,
                thread && !!thread.isCompiled === compiled && light('id:0') === 267 && size('id:0') === 149 &&
                light('id:reserve') === 172 && size('id:reserve') === 123,
                [!!thread, thread?.isCompiled, light('id:0'), size('id:0')]);
        }
        delete first.DollyPro.isInGroup.enemy;
        call('gandiLighting_setLight', {NAME: 'tag:enemy', PROP: 'intensity', VALUE: 302});
        test('tag removal is immediate even before reindexing',
            light('id:0') === 267 && light('id:reserve') === 302 && at('tag:enemy')?.x === second.x);
        first.DollyPro.ID = 'changed';
        index.IDtoTargets.changed = first;
        test('an old ID cannot change the renamed clone through a stale index entry',
            light('id:0') === '' && light('id:changed') === 267 && light(first.id) === 267);
        rt.disposeTarget(second);
        play('tag:enemy');
        test('stale index entries do not resurrect a deleted clone or cross scenes',
            !last().length && light('id:reserve') === '' && size('tag:enemy') === '' && at('id:reserve') === null);
        vm.stopAll();
        return out;
    });
    for (const row of tests) check(...row);
    check('no uncaught browser errors', !page.errs.length, page.errs.join('; '));
    finish();
} finally {
    await browser.close();
}
