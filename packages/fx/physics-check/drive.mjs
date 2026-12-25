// 限时速度：真实 Planck 接触、角色扫掠和子步计时。
import assert from 'node:assert/strict';
import {PhysicsWorld} from '../physics/src/world.js';
import {Characters} from '../physics/src/characters.js';
import {normalizeWorld} from '../physics/src/config.js';

const make = config => new PhysicsWorld(normalizeWorld({clock: 'frame', gravityY: -600, ...config}));
const add = (w, id, options = {}) => w.createBody({
    id, fixedRotation: true, restitution: 0, friction: 0,
    shapes: [{type: 'circle', radius: 4}], ...options
});
const step = (w, count = 1) => {
    for (let i = 0; i < count; i++) w.advance(w.config.step, {single: true});
};
const near = (v, expected) => assert.ok(Math.abs(v - expected) < 1e-7, v + ' ≠ ' + expected);
const dt = 1 / 60;

// 与物理刷新率无关。持续力和重力配置在结束时仍然有效，受控时没有额外的阻尼。
for (const hz of [30, 60, 120]) {
    const w = make({hz});
    const a = add(w, 'a', {linearDamping: 4, gravityScale: 2, mass: 7, awake: false});
    add(w, 'b', {x: -100});
    const original = structuredClone(a.config);
    w.setForce('a', 'wind', 700, 0);
    assert.equal(w.driveVelocity('a', 'straight', 120, 90, 0.2), true);
    step(w, hz / 10);
    near(w.driveRemaining('a'), 0.1);
    assert.deepEqual(a.config, original);
    w.updateBody('a', {gravityScale: 3}, undefined, {rebase: false});
    step(w, hz / 10);
    assert.equal(w.driveRemaining('a'), 0);
    near(w.motion('a').x, 24);
    near(w.motion('a').y, 18);
    near(w.motion('b').vy, -120);
    assert.equal(a.native.getGravityScale(), 3);
    assert.equal(a.native.isBullet(), false);
    assert.equal(a.initial.gravityScale, 2);
    step(w);
    near(w.motion('a').vx, (120 + 100 / hz) / (1 + 4 / hz));
    near(w.motion('a').vy, (90 - 1800 / hz) / (1 + 4 / hz));
}
{
    const w = make({gravityX: 300});
    const a = add(w, 'a', {vy: 120});
    w.driveVelocity('a', 'horizontal', 180, 999, 1);
    step(w, 2);
    near(w.motion('a').vx, 180);
    near(w.motion('a').vy, 100);
    w.driveVelocity('a', 'vertical', 999, -30, 0.5);
    step(w);
    near(w.motion('a').vx, 185);
    near(w.motion('a').vy, -30);
    near(w.driveRemaining('a'), 0.5 - dt);
    w.paused = true;
    assert.equal(w.advance(1), 0);
    w.paused = false;
    a.native.setActive(false); // 同一世界中另一个场景还在运行。
    step(w, 3);
    near(w.driveRemaining('a'), 0.5 - dt);
    a.native.setActive(true);
    assert.equal(w.driveVelocity('a', 'straight', 0, 0, -1), true);
    step(w);
    near(w.motion('a').vy, -40);
    assert.equal(w.driveRemaining('a'), 0);
}
{
    const w = make({pointSubsteps: 4});
    w.points.createGroup({id: 'group'});
    w.points.add('group', {x: 100, y: 100});
    add(w, 'a');
    w.driveVelocity('a', 'straight', 0, 100, dt / 2);
    const readings = [];
    w.participants.add({afterIntegrate: () => readings.push(w.driveRemaining('a'))});
    step(w);
    assert.equal(readings.length, 4);
    near(readings[0], dt / 4);
    assert.deepEqual(readings.slice(1), [0, 0, 0]);
    near(w.motion('a').vy, 95);
}
// 一步能越过薄墙的冲刺不能穿透，最后一步撞墙后也不能恢复冲刺速度。
for (const [kind, wall] of [['dynamic', 'static'], ['dynamic', 'dynamic'], ['character', 'static']]) {
    const w = make();
    const hero = add(w, 'hero', {type: kind});
    add(w, 'wall', {x: 32, type: wall, mass: 10000, shapes: [{width: 2, height: 200}]});
    if (kind === 'character') {
        const ch = new Characters({objects: new Map()});
        w.beforeStep = t => ch.step(w, t);
    }
    w.driveVelocity('hero', 'straight', 4800, 0, dt * 3);
    step(w, 3);
    const {x, vx} = w.motion('hero');
    assert.ok(x > 20 && x < 30, kind + ' x=' + x);
    assert.ok(vx < 10, kind + ' vx=' + vx);
    assert.equal(hero.native.isBullet(), false);
    assert.equal(w.driveRemaining('hero'), 0);
}
{
    const w = make();
    const ch = new Characters({objects: new Map()});
    add(w, 'hero', {type: 'character'});
    w.beforeStep = t => ch.step(w, t);
    w.driveVelocity('hero', 'straight', 120, 180, 0.1);
    const before = structuredClone(ch.state('hero'));
    w.afterStep = () => { throw Error('late failure'); };
    assert.throws(() => step(w), /late failure/);
    assert.deepEqual(ch.state('hero'), before);
    assert.equal(w.driveRemaining('hero'), 0.1);
    w.afterStep = null;
    step(w, 6);
    near(w.motion('hero').x, 12);
    near(w.motion('hero').y, 18);
    step(w);
    near(w.motion('hero').vy, 170);
    ch.configure('hero', 'mode', 'grid');
    w.driveVelocity('hero', 'straight', 120, 180, 1);
    step(w);
    assert.equal(w.driveRemaining('hero'), 0);
}
{
    const w = make();
    const a = add(w, 'a');
    add(w, 'b', {x: 100, bullet: true});
    w.driveVelocity('a', 'straight', 100, 50, dt);
    const solve = w.engine.step;
    w.engine.step = () => {
        assert.equal(a.native.isBullet(), true);
        w.driveVelocity('b', 'vertical', 0, 90, 1);
        throw Error('solver failure');
    };
    assert.throws(() => step(w), /solver failure/);
    w.engine.step = solve;
    assert.equal(w.driveRemaining('a'), dt);
    assert.equal(w.driveRemaining('b'), 0);
    assert.equal(a.native.isBullet(), false);
    near(w.motion('a').vx, 0);
    near(a.native.m_force.y, 0);
    step(w);
    near(w.motion('a').vy, 50);
    assert.equal(w.driveRemaining('a'), 0);
    w.driveVelocity('a', 'horizontal', 100, 0, 1);
    w.driveVelocity('b', 'vertical', 0, 100, 1);
    w.clearDrives(id => id === 'a');
    assert.equal(w.driveRemaining('a'), 0);
    assert.equal(w.driveRemaining('b'), 1);
    step(w);
    assert.equal(w.requireBody('b').native.isBullet(), true);
    w.clearDrives();
    assert.equal(w.driveRemaining('b'), 0);
    for (const bad of ['static', 'kinematic']) {
        add(w, bad, {type: bad});
        assert.equal(w.driveVelocity(bad, 'straight', 60, 60, 1), false);
    }
    assert.equal(w.driveVelocity('missing', 'straight', 60, 60, 1), false);
    assert.equal(w.driveVelocity('a', 'unknown', 60, 60, 1), false);
    assert.equal(w.driveVelocity('a', 'straight', NaN, 60, 1), false);
    assert.equal(w.driveVelocity('a', 'straight', 60, 60, Infinity), false);
    for (const action of [
        () => w.teleport('a', 0, 0, 90, true),
        () => { w.removeBody('a'); add(w, 'a'); },
        () => { w.updateBody('a', {active: false}); w.updateBody('a', {active: true}); },
        () => { w.updateBody('a', {type: 'static'}); w.updateBody('a', {type: 'dynamic'}); },
        () => w.reset(),
        () => w.dispose()
    ]) {
        assert.equal(w.driveVelocity('a', 'straight', 1, 2, 3), true);
        action();
        assert.equal(w.driveRemaining('a'), 0);
    }
}
// 同一堵实心墙：单轴控速撞停，直线冲刺穿过且可读接触，结束后从另一侧再撞停。
for (const type of ['dynamic', 'character']) {
    const w = make({gravityY: 0});
    add(w, 'hero', {type});
    if (type === 'character') {
        const ch = new Characters({objects: new Map()});
        w.beforeStep = t => ch.step(w, t);
    }
    add(w, 'wall', {type: 'static', x: 32, shapes: [{width: 16, height: 200}]});
    add(w, 'stop', {type: 'static', x: 80, shapes: [{width: 8, height: 200}]});
    w.setContactMode('hero', 'wall', 'dash');
    w.driveVelocity('hero', 'horizontal', 300, 0, 10 * dt);
    step(w, 10);
    assert.ok(w.motion('hero').x < 21);
    w.driveVelocity('hero', 'straight', 300, 0, 14 * dt);
    step(w, 3);
    assert.ok(w.motion('hero').x > 30, type);
    assert.equal(w.touching('hero', 'wall'), true, type);
    step(w, 11);
    assert.equal(w.touching('hero', 'wall'), false);
    assert.ok(w.motion('hero').x > 60 && w.motion('hero').x < 73);
    w.driveVelocity('hero', 'horizontal', -300, 0, 12 * dt);
    step(w, 12);
    assert.ok(w.motion('hero').x > 43);
    w.setContactMode('hero', 'wall', 'pass');
    w.driveVelocity('hero', 'horizontal', -300, 0, 10 * dt);
    step(w, 3);
    assert.equal(w.touching('hero', 'wall'), true);
    step(w, 7);
    assert.ok(w.motion('hero').x < 15);
    w.setContactMode('wall', 'hero', 'normal');
    w.driveVelocity('hero', 'straight', 300, 0, 12 * dt);
    step(w, 12);
    assert.ok(w.motion('hero').x < 21);
    w.setContactMode('hero', 'wall', 'dash');
    w.driveVelocity('hero', 'straight', 300, 0, dt);
    step(w);
    assert.ok(w.motion('hero').x > 22);
    assert.equal(w.passes('hero', 'wall'), false);
    w.removeBody('wall');
    assert.equal(w.contactModes.size, 0);
    assert.equal(w.touching('hero', 'wall'), false);
}
console.log('限时速度、物理子步、连续碰撞、配对放行与角色扫掠通过');
