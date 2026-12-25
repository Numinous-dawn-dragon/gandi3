import assert from 'node:assert/strict';
import {register} from 'node:module';
import {EventEmitter} from 'node:events';

register('./hooks.mjs', import.meta.url);
const {Strip, Trails} = await import('../src/trails.js');
const blade = new Strip();
blade.sample(0, 0, 40, 0);
blade.advance(.08);
blade.sample(0, 0, 0, 40);
assert.ok(blade.points.length > 8);
for (const p of blade.points) assert.ok(Math.abs(Math.hypot(p.bx, p.by) - 40) < .001);
const count = blade.mesh().length;
assert.equal(count, (blade.points.length - 1) * 24);
blade.sample(550, 0, 590, 0);
assert.equal(blade.mesh().length, count, 'teleport does not bridge the map');
blade.cut = true;
blade.sample(560, 0, 600, 0);
assert.equal(blade.mesh().length, count, 'manual cut');
blade.advance(.25);
assert.equal(blade.mesh().length, 0);
for (let i = 0; i < 1000; i++) blade.sample(i, 0, i + 10, 0);
assert.ok(blade.points.length <= 256);
assert.ok(blade.mesh().every(Number.isFinite));

const stage = {sceneId: 'A'};
const callbacks = new Set();
let dt = .05;
let id = 0;
const actor = {x: 1, y: 2, visible: true};
const clone = {x: 10, y: 2, visible: true};
const runtime = Object.assign(new EventEmitter(), {
    getStageForTarget: () => stage,
    renderer: {
        _allDrawables: {},
        createDrawable () { this._allDrawables[++id] = {}; return id; },
        createMesh: () => ({}),
        beforeDraw (fn) { callbacks.add(fn); return () => callbacks.delete(fn); },
        destroyDrawable (key) { delete this._allDrawables[key]; }
    }
});
const controller = {
    state: {enabled: true, timeScale: 1}, sceneDelta: () => dt,
    foregroundStage: () => stage, requestDraw () {}, wake () {}
};
const trails = new Trails(runtime, controller);
const record = (target, x) => trails.record(target, {NAME: '刀', COLOR: '#fff', SECONDS: .15, X1: x, Y1: 0, X2: x, Y2: 40});
record(actor, 0);
record(clone, 10);
trails.step();
record(actor, 10);
trails.step();
assert.ok(trails.get(actor, '刀').mesh().length > 0);
assert.equal(trails.get(clone, '刀').mesh().length, 0);
dt = 0;
const frozen = trails.get(actor, '刀').time;
trails.step();
assert.equal(trails.get(actor, '刀').time, frozen);
runtime.emit('targetWasRemoved', clone);
assert.equal(trails.count, 1);
trails.control(actor, '刀', 'stop');
dt = .08;
trails.step();
assert.equal(trails.count, 1);
trails.step();
assert.equal(trails.count, 0);
record(actor, 20);
runtime.scenes = {get: () => ({state: 'sleeping'})};
runtime.emit('SCENE_STATE_UPDATE');
assert.equal(trails.count, 0);
record(actor, 25);
trails.dispose();
assert.equal(callbacks.size, 0);
assert.deepEqual(runtime.renderer._allDrawables, {});
assert.equal(runtime.listenerCount('targetWasRemoved'), 0);
assert.equal(runtime.gameTrails, null);
console.log('ok - paired arc interpolation, cuts, bounds, time, per-owner isolation and cleanup');
