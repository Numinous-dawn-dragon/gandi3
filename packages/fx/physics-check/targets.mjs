// 真实 VM 选择器、作用对象包装和 Planck 世界联动。只用小桩代替 UI 和资源装配。
import assert from 'node:assert/strict';
import GandiTargets from '../../vm/src/engine/gandi-targets.js';
import Targetable from '../../vm/src/extension-support/targetable-blocks.js';
import {PhysicsWorld} from '../physics/src/world.js';
import {normalizeWorld} from '../physics/src/config.js';
import {physicsMethods, physicsBlocks} from '../physics/src/blocks.js';
import {lightingMethods, lightingBlocks} from '../lighting/src/blocks.js';
import {particleMethods, particleBlocks} from '../particles/src/blocks.js';

const targets = [];
const actor = (id, x, y, props = {}) => {
    const target = {id, x, y, isOriginal: true, sprite: {name: id}, sceneId: 'main',
        getName () { return this.sprite.name; }, ...props};
    targets.push(target);
    return target;
};
const stage = actor('stage', 0, 0, {isStage: true});
const center = actor('中心', 0, 0, {DollyPro: {ID: '0', isInGroup: {敌人: true}}});
const clone = actor('clone', 36, 48, {isOriginal: false, sprite: center.sprite,
    DollyPro: {ID: 'clone_1', isInGroup: {敌人: true}}});
const edge = actor('_all_', 120, 0);
const far = actor('圈外', 121, 0);
const fixed = actor('地形', 90, 0);
const disabled = actor('停用', 20, 0);
const plain = actor('无身体', 3, 6);
const foreign = actor('别处', 0, 0, {sceneId: 'other', DollyPro: {isInGroup: {敌人: true}}});
const deleted = actor('已删除', 5, 0, {DollyPro: {isDeleting: true, isInGroup: {敌人: true}}});
const ids = new Map(targets.map(t => [t.id, t]));
const lookup = {ids, firstNamed: (name, scene) => targets.find(t => t.isOriginal && t.sprite.name === name && t.sceneId === scene)};
const runtime = {
    targets, _targets: targets, _sceneCtx: {id: 'main'}, _targetLookup: () => lookup,
    getSpriteTargetByName: name => lookup.firstNamed(name, 'main'),
    getFormatMessage: () => message => message.default,
    resolveGandiTargets: (v, self) => GandiTargets.resolve(runtime, v, self, 'auto', true),
    resolveGandiTarget: (v, self) => GandiTargets.resolve(runtime, v, self),
    gandiActorsInRadius: (...args) => GandiTargets.inRadius(runtime, ...args),
    gandiTargetKind: GandiTargets.kindOf
};
const world = new PhysicsWorld(normalizeWorld({id: 'default'}));
world.setStageSize(480, 360);
const bodies = new Map();
for (const target of [center, clone, edge, far, fixed, disabled, foreign, deleted]) {
    const {id, x, y} = target;
    const record = world.createBody({id, x, y, mass: 1, active: target !== disabled,
        type: target === fixed ? 'static' : 'dynamic', shapes: [{id: 'shape', type: 'circle', radius: 5}]});
    bodies.set(id, {id, target, record, world});
}
const physics = {...physicsMethods, runtime, controller: {targets: bodies, pending: new Map(),
    body: (_, t) => bodies.get(t.id), error: error => { throw error; }}};
const lightWrites = [], emitterWrites = [];
const lighting = {...lightingMethods, runtime,
    lighting: {stageFor: () => stage, lampsNamed: () => [{name: '光'}], cancelRigTween () {},
        patchLamp () { assert.fail('作用对象不应命中场景灯'); }},
    lightRig: {items: t => t === clone ? [{id: '1', name: '光'}] : [{id: '2', name: '其他'}],
        override: (t, patch) => lightWrites.push([t.id, patch])}};
const particles = {...particleMethods, runtime, text: text => text,
    myItems: t => t === center ? [{id: 'a', name: '火'}] : [{id: 'b', name: '其他'}],
    sceneEmitters: {find () { assert.fail('作用对象不应命中场景发射器'); }},
    rigHandle: (target, id) => ({target, id}),
    setValue: (h, prop, value) => emitterWrites.push([h.target.id, prop, value])};
const util = {target: stage, thread: {}, stackFrame: {}};
const menu = physics.actorMenu();
assert.ok(menu.some(i => i.value === 'name:_all_'));
assert.ok(menu.some(i => i.value === '中心'));
assert.ok(!menu.some(i => i.value === 'clone'));
const english = physicsBlocks({runtime: {getOriginalFormatMessage: () => ({setup: () => ({locale: 'en'})})}});
const infos = [physicsBlocks(physics), lightingBlocks(lighting), particleBlocks(particles)];
for (const op of ['inRadius', 'blast', 'driveVelocity', 'setContactMode']) {
    const get = info => info.blocks.find(b => b.opcode === op);
    assert.doesNotMatch(get(english).text, /[\u4e00-\u9fff]/);
    assert.deepEqual(get(english).text.match(/\[\w+\]/g), get(infos[0]).text.match(/\[\w+\]/g));
}
const check = (instance, info, include, exclude) => {
    const calls = {};
    for (const b of info.blocks.filter(b => b.targetable)) {
        assert.notEqual(b.blockType, 'hat');
        assert.equal(typeof instance[b.opcode], 'function', b.opcode);
        const block = {...b, func: instance[b.opcode].bind(instance)};
        assert.ok(Targetable.prepare(runtime, info, block), b.opcode);
        assert.ok(!block.filter, b.opcode);
        calls[b.opcode] = Targetable.wrap(runtime, block, block.func);
    }
    for (const op of include) assert.ok(calls[op], op);
    for (const op of exclude) assert.ok(!calls[op], op);
    console.log(Object.keys(calls).length, 'targetable /', info.blocks.filter(b => b.opcode).length, 'blocks');
    return calls;
};
const p = check(physics, infos[0], ['setKind', 'setVel', 'driveVelocity', 'push', 'isTouching', 'myValue'],
    ['blast', 'inRadius', 'setWorld', 'whenHit', 'hitValue']);
const l = check(lighting, infos[1], ['setMine', 'myValue', 'setLight'], ['setSurface', 'setScreen', 'setStyle']);
const e = check(particles, infos[2], ['setEmitter', 'isTouching', 'removeTouching', 'trailOn', 'trailAt', 'controlTrail'],
    ['play', 'playWait', 'playAt', 'clearAll', 'placeEmitter', 'whenNotify']);
const area = {TARGET: '_all_', X: 0, Y: 0, RADIUS: 120};
const select = (changes = {}) => physics.inRadius({...area, ...changes}, util);
const read = selection => runtime.resolveGandiTargets(selection, stage).map(t => t.id);
assert.deepEqual(read(select()), [center, clone, edge, fixed, disabled, plain].map(t => t.id));
assert.deepEqual(read(select({TARGET: 'name:_all_'})), [edge.id]);
assert.deepEqual(read(select({TARGET: 'id:0'})), [center.id]);
assert.deepEqual(read(select({RADIUS: 0})), [center.id]);
for (const changes of [{RADIUS: -1}, {X: NaN}, {TARGET: 'id:失效'}, {TARGET: 'tag:失效'}]) {
    assert.deepEqual(read(select(changes)), []);
}
const enemies = select({TARGET: 'tag:敌人'});
const waters = [center, clone].map(target => ({target, textures: {}}));
physics.controller.waters = {named: () => waters};
physics.controller.requestDraw = () => {};
p.setLiquidTexture({NAME: '湖', SLOT: 'caustics', COSTUME: '光', AS1: 'id:0'}, util);
assert.deepEqual(waters.map(w => w.textures.caustics), ['costume:光', undefined]);
const cleared = [];
particles.controller = {touchParticles: (t, effect, clear) => {
    if (clear) cleared.push(t.id);
    return t === clone ? 1 : 0;
}};
assert.equal(e.isTouching({EFFECT: '', AS1: enemies}, util), true);
e.removeTouching({EFFECT: '', AS1: enemies}, util);
assert.deepEqual(cleared, [center.id, clone.id]);
assert.deepEqual(read(enemies), [center.id, clone.id]);
assert.deepEqual(read(select({TARGET: enemies, RADIUS: 59})), [center.id]);
assert.equal(p.myValue({PROP: 'vx', AS1: enemies}, util), '');
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6, a + ' != ' + b);
const drive = {MODE: 'straight', X: 310, Y: 20, SECONDS: 0.2, AS1: enemies};
p.driveVelocity(drive, util);
p.setContactMode({MODE: 'dash', OTHER: '地形', AS1: 'tag:敌人'}, util);
assert.equal(world.contactModes.size, 2);
assert.equal(world.passes(fixed.id, center.id), true);
assert.equal(world.passes(fixed.id, clone.id), true);
assert.equal(world.passes(fixed.id, far.id), false);
p.setContactMode({MODE: 'normal', OTHER: 'id:clone_1', AS1: '地形'}, util);
assert.equal(world.passes(fixed.id, clone.id), false);
assert.equal(world.passes(fixed.id, center.id), true);
world.clearContactModes(id => id === fixed.id);
assert.equal(world.contactModes.size, 0);
for (const t of [center, clone]) close(world.driveRemaining(t.id), 0.2);
close(world.driveRemaining(far.id), 0);
close(p.myValue({PROP: 'x', AS1: 'id:clone_1'}, util), 36);
close(p.myValue({PROP: 'y', AS1: 'id:clone_1'}, util), 48);
close(p.myValue({PROP: 'driveRemaining', AS1: 'id:0'}, util), 0.2);
p.driveVelocity({...drive, SECONDS: 0, AS1: 'id:0'}, util);
close(world.driveRemaining(center.id), 0);
close(world.driveRemaining(clone.id), 0.2);
world.clearDrives();
const impulse = (t, x, y) => {
    const m = world.motion(t.id), mass = bodies.get(t.id).record.native.getMass() || 1;
    close(m.vx * mass, x);
    close(m.vy * mass, y);
};
const blast = (POWER, changes = {}) => physics.blast({...area, POWER, ...changes}, util);
blast(300);
impulse(center, 0, 300);
impulse(clone, 90, 120);
for (const target of [edge, far, fixed, disabled, foreign, deleted]) impulse(target, 0, 0);
assert.ok(!bodies.has(plain.id));
blast(-300, {TARGET: enemies});
blast(300, {TARGET: 'id:失效'});
blast(300, {RADIUS: 0});
blast(300, {RADIUS: -1});
blast(Infinity);
impulse(center, 0, 0);
impulse(clone, 0, 0);
p.push({X: 4, Y: 5, AS1: enemies}, util);
impulse(center, 4, 5);
impulse(clone, 4, 5);
close(p.myValue({PROP: 'vx', AS1: 'id:0'}, util), world.motion(center.id).vx);
p.push({X: -4, Y: -5}, {...util, target: clone});
impulse(clone, 0, 0);
assert.equal(util.target, stage);

l.setLight({NAME: '光', PROP: 'intensity', VALUE: 140, AS1: enemies}, util);
e.setEmitter({NAME: '火', PROP: 'size', VALUE: 130, AS1: enemies}, util);
assert.deepEqual(lightWrites, [[clone.id, {intensity: 140}]]);
assert.deepEqual(emitterWrites, [[center.id, 'size', 130]]);
assert.deepEqual(lighting._find(util, enemies).rig.map(r => r.target.id), [center.id, clone.id]);
assert.deepEqual(particles.placesOf(enemies, util).map(r => r.after), [center.id, clone.id]);
clone.x = 200;
assert.deepEqual(read(enemies), [center.id, clone.id]);
assert.deepEqual(read(select({TARGET: 'tag:敌人'})), [center.id]);
ids.set(clone.id, {...clone});
assert.deepEqual(read(enemies), [center.id]);
l.setLight({NAME: '光', PROP: 'intensity', VALUE: 80, AS1: enemies}, util);
assert.equal(lightWrites.length, 1);
console.log('OK: 范围、径向冲量、跨包作用对象、挂件同名隔离、快照失效');
