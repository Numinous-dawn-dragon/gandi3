const test = require('tap').test;
const {EventEmitter} = require('events');
const {sceneClockOf} = require('../../src/engine/animation/scene-clock');
const Scene = require('../../src/extensions/gandi_scene');

test('世界变速、定格叠加、UI 时间、镜头归零和场景隔离', t => {
    const runtime = new EventEmitter();
    const a = {state: 'live'};
    const b = {state: 'live'};
    runtime.scenes = {scenes: [a, b], stageOfScene: scene => scene};
    runtime.getForegroundStage = () => a;
    runtime.getStageForTarget = target => target.stage;
    runtime.getFormatMessage = () => msg => msg.default;
    runtime.renderer = {
        updateWorldShake (x, y) {
            this._worldShake = x || y ? [x, y] : null;
        }
    };
    const ext = new Scene(runtime);
    const clock = sceneClockOf(runtime);
    const util = {target: {stage: a}};
    const previous = Object.getOwnPropertyDescriptor(global, 'performance');
    let time = 0;
    Object.defineProperty(global, 'performance', {configurable: true, value: {now: () => time}});
    t.teardown(() => {
        if (previous) Object.defineProperty(global, 'performance', previous);
        else delete global.performance;
    });
    const tick = ms => {
        time += ms;
        runtime.emit('BEFORE_EXECUTE');
        runtime.emit('AFTER_EXECUTE');
    };
    tick(0);
    ext.worldRate({RATE: 25}, util);
    ext.freezeWorld({SECONDS: 0.08}, util);
    ext.freezeWorld({SECONDS: 0.02}, util);
    ext.shakeWorld({SECONDS: 0.1, AMOUNT: 5}, util);
    tick(50);
    t.equal(clock.nowFor(util.target), 0);
    t.equal(clock.now(b), 0.05);
    t.equal(ext.worldTime({PROP: 'real'}, util), 0.05);
    t.equal(ext.worldTime({PROP: 'rate'}, util), 25);
    t.ok(runtime.renderer._worldShake);
    tick(50);
    t.ok(Math.abs(clock.delta(a) - 0.005) < 1e-8, '结束定格的帧，只走多出的 20ms × 25%');
    t.notOk(runtime.renderer._worldShake);
    a.paused = true;
    tick(200);
    t.equal(clock.delta(a), 0);
    t.equal(clock.realDelta(a), 0);
    t.equal(clock.delta(b), 0.1);
    a.paused = false;
    clock.freeze(a, 0.5);
    tick(550);
    t.ok(Math.abs(clock.delta(a) - 0.0125) < 1e-8, '长帧时定格按真实时长结束');
    clock.setRate(a, 0);
    tick(30);
    t.equal(clock.delta(a), 0);
    t.equal(clock.realDelta(a), 0.03);
    runtime.emit('PROJECT_STOP_ALL');
    t.equal(clock.rate(a), 1);
    runtime.emit('PROJECT_RUN_PAUSE', true);
    time += 5000;
    runtime.emit('PROJECT_RUN_PAUSE', false);
    tick(0);
    t.equal(clock.realDelta(a), 0, '恢复后不追算暂停时长');
    clock.dispose();
    t.equal(runtime.listenerCount('BEFORE_EXECUTE'), 0);
    t.end();
});
