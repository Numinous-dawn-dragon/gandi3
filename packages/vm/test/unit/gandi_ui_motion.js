const {test} = require('tap');
const {EventEmitter} = require('events');
const Manager = require('../../src/extensions/gandi_ui/manager');
const {sampleMotion, ease} = require('../../src/extensions/gandi_ui/schema');

const setup = (rows, preview = false) => {
    const stage = {sceneId: 'A', extensionStorage: {gandiUI: {version: 1, nodes: rows}}};
    const events = [];
    const rt = Object.assign(new EventEmitter(), {
        stageWidth: 640, stageHeight: 360, getTargetForStage: () => stage,
        startHats: (op, fields, target, data) => events.push(data.gandiUI),
        now: 0, projectMSecsNow: () => rt.now, scenes: {resumeScene: () => {}}
    });
    const host = new Manager(rt);
    const ui = host.current = preview ? host.preview(stage, rows) : host.tree();
    ui.step(0);
    return {ui, host, rt, events, n: ui.get('card')};
};
const card = {kind: 'button', name: 'card', width: 100, height: 40, radius: 0};
const near = (a, b, eps = 1e-7) => Math.abs(a - b) < eps;
const context = () => new Proxy({canvas: {width: 640, height: 360}, globalAlpha: 1, measureText: str => ({width: str.length * 8})}, {
    get: (ctx, key) => key in ctx ? ctx[key] : () => {}
});

test('曲线与预览共享采样，物理弹簧涵盖欠阻尼、临界和过阻尼，末帧精确收口', t => {
    const modes = ['linear', 'in', 'out', 'smooth', 'back', 'elastic', 'bounce', 'spring', 'glide'];
    for (const easing of modes) {
        const spec = {from: 0, to: 1, duration: 1, easing};
        for (const time of [0, 0.2, 0.75, 0.9, 1]) t.ok(near(sampleMotion(spec, time).value, ease(easing, time)));
        const s = {...spec, from: -33, to: 141, velocity: -75, duration: 0.6};
        const start = sampleMotion(s, 0);
        t.ok(near(start.value, -33) && near(start.velocity, -75), easing);
        const checks = [0.02, 0.13, 0.31, 0.53].every(x => {
            const diff = (sampleMotion(s, x + 1e-6).value - sampleMotion(s, x - 1e-6).value) / 2e-6;
            return near(sampleMotion(s, x).velocity, diff, 0.0001);
        });
        t.ok(checks, easing + ' 解析速度与位置差分吻合');
        t.same(sampleMotion(s, 0.6), {value: 141, velocity: 0, done: true});
    }
    const spec = {from: 0, to: 1, easing: 'spring', duration: 1};
    const critical = 3 * Math.PI / 0.8;
    const series = damping => Array.from({length: 101}, (_, i) => sampleMotion({...spec, damping}, i / 100).value);
    const peak = Math.max(...series());
    t.ok(peak > 1.05 && peak < 1.12);
    t.ok(Math.max(...series(0)) > 1.99);
    for (const a of [critical, critical + 1e-7, 40]) {
        const data = series(a);
        t.ok(data.every((v, i) => i === 0 || v >= data[i - 1]), '无反复越界');
    }
    t.ok(near(series(critical)[30], 1 - (1 + 0.9 * Math.PI) * Math.exp(-0.9 * Math.PI)));
    t.ok(series(critical)[30] > series(40)[30]);
    t.ok(near(series(critical + 1e-7)[30], series(critical - 1e-7)[30]));
    t.ok(!near(ease('spring', 0.1), ease('elastic', 0.1)));
    t.ok(!near(ease('glide', 0.1), ease('smooth', 0.1)));
    for (const velocity of [1, 4, 4.5, 20000]) {
        const values = Array.from({length: 121}, (_, i) =>
            sampleMotion({...spec, easing: 'glide', velocity}, i / 120).value);
        t.ok(values.every((v, i) => v <= 1 && (!i || v >= values[i - 1])), '平滑追随不越界');
    }
    t.end();
});

test('30、60、120 Hz 的中途改向、追随与冲量一致，长帧精确结算', t => {
    const run = hz => {
        const {ui, n} = setup([card]);
        const advance = count => {
            for (let i = 0; i < count; i++) ui.step(1000 / hz);
        };
        const first = ui.tween(n, 'dx', 80, 1, 'spring');
        ui.impulse(n, 'kick', 'dy', 420, 1);
        advance(hz / 5);
        const x = n.p.dx;
        const v = first.velocity;
        const next = ui.tween(n, 'dx', -40, 1, 'glide');
        t.ok(near(n.p.dx, x) && near(next.velocity, v));
        t.equal(first.result, 'replaced');
        advance(hz / 5);
        const values = [n.p.dx, next.velocity, n.pose.dy];
        ui.step(65000);
        t.equal(n.p.dx, -40);
        t.notOk(n.layers);
        t.notOk(n.pose);
        t.equal(next.result, 'finished');
        return values;
    };
    const base = run(30);
    for (const hz of [60, 120]) t.ok(run(hz).every((value, i) => near(base[i], value)));
    t.end();
});

test('追随循环复用活动轨道，静止后不重绘、不保留空图层，替换和删除唤醒旧句柄', t => {
    const {ui, n} = setup([card]);
    const first = ui.tween(n, 'dx', 100, 0.5, 'smooth');
    const layer = ui.tweenLayer(n, 'wave', 'scale', 125, 0.5, 'spring');
    for (let i = 0; i < 30; i++) {
        if (first !== ui.tween(n, 'dx', 100, 0.5, 'smooth') ||
            layer !== ui.tweenLayer(n, 'wave', 'scale', 125, 0.5, 'spring')) t.fail('重复指令重启了同一条轨道');
        ui.step(1000 / 60);
    }
    t.ok(first.done && layer.done);
    t.equal(ui.layerValue(n, 'wave', 'scale'), 125);
    ui.repaint = false;
    for (let i = 0; i < 30; i++) {
        ui.tween(n, 'dx', 100, 0.5, 'smooth');
        ui.tweenLayer(n, 'wave', 'scale', 125, 0.5, 'spring');
        ui.tweenLayer(n, 'empty', 'dy', 0, 0.5, 'spring');
        ui.step(1000 / 60);
    }
    t.notOk(ui.repaint);
    t.equal(n.layers.size, 1);
    t.equal(n.layers.get('wave').tracks.size, 0);
    t.equal(n.tracks.size, 0);
    ui.layerAction(n, 'wave', 'release');
    t.notOk(n.pose);
    const old = ui.tween(n, 'scale', 180, 0.3, 'out', () => t.fail('替换后执行了旧回调'));
    const next = ui.tween(n, 'scale', 20, 0.3, 'smooth');
    const other = ui.tweenLayer(n, 'slide', 'dy', 80, 0.3, 'out');
    t.equal(old.result, 'replaced');
    t.notOk(old.end);
    ui.remove(n);
    t.ok(next.done && other.done);
    t.equal(other.result, 'removed');
    t.equal(n.tracks.size, 0);
    t.notOk(n.layers);
    t.notOk(ui.tween(n, 'dx', 10, 1));
    t.notOk(ui.tweenLayer(n, 'a', 'dy', 20, 1));
    t.end();
});

test('开窗、关窗、再打开使用同一窗口等待句柄，旧关闭回调失效', t => {
    const {ui, n, events} = setup([{...card, visible: false}]);
    const win = ui.open(n, 0.8, 'out');
    ui.step(200);
    const initial = n.transition;
    const speed = n.tracks.get('transition').velocity;
    ui.close(n, 0.5, 'old');
    const closing = n.tracks.get('transition');
    t.equal(initial, n.transition);
    t.ok(near(speed, closing.velocity));
    ui.step(120);
    const sampled = n.transition;
    const velocity = closing.velocity;
    t.equal(ui.open(n, 0.4, 'spring'), win);
    t.equal(n.transition, sampled);
    t.ok(near(velocity, n.tracks.get('transition').velocity));
    t.equal(closing.result, 'replaced');
    ui.step(500);
    t.equal(n.transition, 1);
    t.notOk(win.done);
    t.equal(events.filter(e => e.event === 'close').length, 0);
    ui.close(n, 0.5, 'final');
    ui.step(500);
    t.ok(win.done);
    t.equal(win.result, 'final');
    t.notOk(n.p.visible);
    t.equal(events.filter(e => e.event === 'close').length, 1);
    t.equal(ui.windows.length, 0);
    t.end();
});

test('按轴状态时长和延迟独立，改变一个通道保留其他通道的时钟', t => {
    const motion = JSON.stringify({
        hover: {scale: 150, dy: 30, rotation: 10, duration: 1, easing: 'linear',
            axes: {scale: {duration: 0.5, easing: 'spring', frequency: 2, damping: 6}, rotation: {delay: 0.3}}},
        pressed: {scale: 80, duration: 0.5, easing: 'glide'}
    });
    const {ui, n} = setup([{...card, motion}]);
    ui.hover = n;
    ui.step(200);
    const dy = n.motion.tracks.get('dy');
    const scale = n.motion.tracks.get('scale');
    t.ok(near(n.pose.scale, sampleMotion({...scale.spec, frequency: 2, damping: 6, duration: 0.5}, 0.2).value));
    t.equal(n.pose.rotation, 0);
    t.equal(n.pose.dy, 6);
    const speed = scale.velocity;
    ui.captures.set(0, {n});
    ui.step(0);
    t.ok(near(n.motion.tracks.get('scale').velocity, speed));
    ui.step(200);
    t.equal(n.motion.tracks.get('dy'), dy);
    t.equal(dy.elapsed, 400);
    t.equal(n.pose.dy, 12);
    t.equal(n.pose.rotation, 1);
    ui.captures.clear();
    ui.step(1200);
    t.same([n.pose.scale, n.pose.dy, n.pose.rotation], [150, 30, 10]);
    ui.hover = null;
    ui.step(100);
    t.equal(n.motion.tracks.get('scale').mode, 'spring');
    t.equal(n.pose.dy, 27);
    t.equal(n.pose.rotation, 10);
    ui.step(1200);
    t.equal(n.pose.scale, 100);
    t.equal(n.motion.tracks.size, 0);
    t.end();
});

test('连续预览保留真实中断速度，拖动进度条时改为绝对时间采样', t => {
    const motion = JSON.stringify({hover: {dy: 30, duration: 1, easing: 'spring'},
        pressed: {dy: -10, duration: 0.3, easing: 'glide'}});
    const {ui, n} = setup([{...card, appearance: 'none', motion}], true);
    const ctx = context();
    ui.paintMotion(ctx, n, 'hover', 100, true);
    const y = n.pose.dy;
    const speed = n.motion.tracks.get('dy').velocity;
    ui.paintMotion(ctx, n, 'pressed', 0, true);
    t.equal(n.pose.dy, y);
    t.ok(near(n.motion.tracks.get('dy').velocity, speed));
    const restore = ui.captureMotion(n);
    ui.paintMotion(ctx, n, 'pressed', 100, true);
    t.ok(near(n.pose.dy, sampleMotion(n.motion.tracks.get('dy').spec, 0.1).value));
    const seek = n.pose.dy;
    for (const ms of [300, 120]) {
        ui.paintMotion(ctx, n, 'normal', ms, true);
        restore();
        t.ok(ui.pressed(n) && near(n.motion.tracks.get('dy').velocity, speed));
        ui.paintMotion(ctx, n, 'pressed', 100, true);
        t.equal(n.pose.dy, seek);
    }
    ui.paintMotion(ctx, n, 'pressed', 100);
    t.ok(near(n.pose.dy, -10 * ease('glide', 1 / 3)));
    t.end();
});

test('具名层加位移与角度，百分比乘算，裁切、命中、子级与悬停热区同步', t => {
    const motion = JSON.stringify({normal: {dx: 4, scale: 120, duration: 0}, hover: {scale: 50, duration: 0}});
    const {ui, n} = setup([{...card, motion, dx: 10, fillMode: 'right', fillPercent: 50, opacity: 50, appearance: 'none'},
        {kind: 'group', name: 'icon', parent: 'card', x: 10, appearance: 'none'}]);
    ui.tweenLayer(n, 'a', 'dx', 90, 0);
    ui.tweenLayer(n, 'b', 'dx', -30, 0);
    ui.tweenLayer(n, 'b', 'opacity', 150, 0);
    ui.tweenLayer(n, 'a', 'scale', 200, 0);
    ui.tweenLayer(n, 'b', 'scale', 50, 0);
    ui.tweenLayer(n, 'b', 'fillPercent', 150, 0);
    ui.tweenLayer(n, 'b', 'rotation', 90, 0);
    ui.tweenLayer(n, 'a', 'rotation', -90, 0);
    t.equal(n.pose.scale, 120);
    t.equal(n.pose.rotation, 0);
    t.equal(n.p.dx, 10);
    t.same(ui.position(n), [74, 0]);
    t.same(ui.position(ui.get('icon')), [86, 0]);
    t.equal(ui.pick(420, 180), n);
    t.notOk(ui.pick(427, 180));
    const ctx = context();
    const rects = [];
    ctx.rect = (...args) => rects.push(args);
    ui.step(0, ctx);
    t.equal(ctx.globalAlpha, 0.75);
    t.same(rects[0], [0, 0, 75, 40]);
    ui.hover = n;
    ui.step(0);
    t.equal(n.pose.scale, 50);
    t.notOk(ui.pick(320, 180));
    t.equal(ui.pick(344, 180), n);
    ui.set(n, 'motion', '');
    ui.step(0);
    t.equal(n.pose.dx, 60);
    t.notOk(n.hitMatrix);
    t.equal(ui.pick(390, 180), n);
    ui.tweenLayer(n, 'b', 'opacity', 0, 0);
    t.notOk(ui.pick(390, 180));
    ui.layerAction(n, 'b', 'release');
    ui.layerAction(n, 'a', 'release');
    t.notOk(n.pose);
    t.equal(ui.layerValue(n, 'a', 'scale'), 100);
    t.end();
});

test('冲量可叠加与定住，继续、回正和移除各自独立', t => {
    const {ui, n} = setup([card]);
    const glide = ui.impulse(n, 'drag', 'dx', 300, 1, 'inertia');
    ui.step(500);
    t.equal(n.pose.dx, 87.5);
    t.equal(glide.velocity, 75);
    const bounce = ui.impulse(n, 'drag', 'dx', 100, 1);
    t.ok(near(bounce.velocity, 175));
    t.equal(glide.result, 'replaced');
    ui.layerAction(n, 'drag', 'stop');
    ui.tweenLayer(n, 'drag', 'dx', 140, 1, 'linear');
    ui.tweenLayer(n, 'drag', 'rotation', -15, 0, 'out');
    ui.step(2000);
    t.equal(n.pose.dx, 87.5);
    t.equal(n.pose.rotation, 0);
    ui.layerAction(n, 'drag', 'resume');
    ui.step(1000);
    t.equal(n.pose.dx, 140);
    t.equal(n.pose.rotation, -15);
    ui.tweenLayer(n, 'other', 'scale', 110, 0);
    const returning = ui.layerAction(n, 'drag', 'return');
    t.equal(returning.length, 2);
    ui.step(300);
    t.ok(returning.every(track => track.done && track.result === 'finished'));
    t.notOk(n.layers.has('drag'));
    t.equal(n.pose.scale, 110);
    ui.layerAction(n, 'other', 'release');
    t.notOk(n.layers);
    t.notOk(n.pose);
    t.notOk(ui.impulse(n, 'kick', '__proto__', 1000, 10));
    ui.impulse(n, 'spring', 'dy', -560, 0.25);
    ui.step(50);
    t.ok(n.pose.dy < 0);
    ui.step(200);
    t.notOk(n.layers);
    t.end();
});

test('拖动接住旧回弹，松手携带父级局部速度，再接住不会被上一轮拖走', t => {
    const {ui, n, events} = setup([{kind: 'group', name: 'panel', scale: 200, rotation: 90}, {...card, draggable: true, parent: 'panel'}]);
    const first = ui.tween(n, 'dx', 50, 1, 'linear');
    ui.step(200);
    ui.pointer('down', 320, 200, 0, 1000);
    t.ok(first.done);
    ui.step(500);
    t.equal(n.p.dx, 10);
    t.notOk(ui.tween(n, 'dy', 500, 1));
    ui.pointer('move', 350, 220, 0, 1050);
    t.ok(near(n.p.dx, 20) && near(n.p.dy, 15));
    ui.pointer('up', 350, 220, 0, 1050);
    const drop = events.find(e => e.event === 'drop');
    t.equal(drop.velocityX, 600);
    t.equal(drop.velocityY, -400);
    t.ok(near(drop.localVelocityX, 200) && near(drop.localVelocityY, 300));
    const tx = ui.tween(n, 'dx', 0, 0.8, 'spring');
    const ty = ui.tween(n, 'dy', 0, 0.8, 'spring');
    t.ok(near(tx.velocity, 200) && near(ty.velocity, 300));
    ui.step(30);
    const [x, y] = ui.position(n);
    ui.pointer('down', x + 320, 180 - y, 0, 1100);
    const at = [n.p.dx, n.p.dy];
    ui.step(2000);
    t.same([n.p.dx, n.p.dy], at);
    t.ok(tx.done && ty.done);
    ui.pointer('move', 330, 180, 0, 1160);
    ui.pointer('up', 330, 180, 0, 1310);
    const still = events.filter(e => e.event === 'drop')[1];
    t.equal(still.localVelocityX, 0);
    t.equal(still.localVelocityY, 0);
    ui.step(150);
    t.notOk(n.releaseSpeed);
    t.equal(ui.effects.size, 0);
    t.end();
});

test('长按后甩出不会稀释局部余速，合并移动事件按实际落点释放', t => {
    const {ui, n, events} = setup([{...card, draggable: true}]);
    ui.pointer('down', 320, 180, 0, 0);
    ui.pointer('up', 380, 150, 0, 2000);
    const drop = events.find(e => e.event === 'drop');
    t.same([n.p.dx, n.p.dy], [60, 30]);
    t.ok(near(drop.localVelocityX, 1000) && near(drop.localVelocityY, 500));
    ui.pointer('down', 380, 150, 0, 2100);
    ui.pointer('move', 390, 170, 0, 2150);
    ui.pointer('up', 400, 180, 0, 2170);
    t.same([n.p.dx, n.p.dy], [80, 0]);
    t.end();
});

test('重新接住惯性层只停止位移，保留当前位置、旋转和其他层', t => {
    const {ui, n} = setup([{...card, draggable: true}]);
    const x = ui.impulse(n, 'throw', 'dx', 480, 1, 'inertia');
    const y = ui.impulse(n, 'throw', 'dy', -160, 1, 'inertia');
    const angle = ui.impulse(n, 'throw', 'rotation', 180, 1, 'inertia');
    ui.tweenLayer(n, 'decoration', 'scale', 110, 1, 'out');
    ui.step(100);
    const [dx, dy] = ui.position(n);
    ui.pointer('down', 320 + dx, 180 - dy);
    t.ok(x.done && y.done);
    t.notOk(angle.done);
    ui.step(900);
    const held = ui.position(n);
    t.ok(near(held[0], dx) && near(held[1], dy));
    t.ok(near(n.pose.rotation, 60) && near(n.pose.scale, 110));
    t.same([n.p.dx, n.p.dy], [0, 0]);
    t.end();
});

test('首帧尚未绘制时切换场景或停止，也会结束等待中的动画', t => {
    for (const action of ['SCENE_WILL_SWITCH', 'RUNTIME_DISPOSED']) {
        const {ui, n, host, rt} = setup([card]);
        host.current = null;
        const track = ui.tween(n, 'scale', 120, 0.4, 'spring');
        const layer = ui.impulse(n, 'throw', 'dx', 500, 1, 'inertia');
        const win = ui.open(n, 0.4, 'out');
        rt.emit(action);
        t.ok(track.done && layer.done && win.done);
        t.notOk(n.layers);
    }
    t.end();
});

test('暂停时钟不计墙钟间隔，切场和停机释放等待、层、速度和投影', t => {
    const {ui, host, rt, n} = setup([card]);
    const win = ui.open(n, 0.4, 'out');
    const first = ui.tween(n, 'dx', 40, 1, 'linear');
    const layer = ui.impulse(n, 'throw', 'dy', 150, 1);
    host.step();
    rt.now = 250;
    host.step();
    t.equal(n.p.dx, 10);
    rt.paused = true;
    rt.emit('PROJECT_RUN_PAUSE', true);
    rt.now += 60000;
    host.step();
    rt.paused = false;
    rt.emit('PROJECT_RUN_PAUSE', false);
    host.step();
    t.equal(n.p.dx, 10);
    rt.now += 250;
    host.step();
    t.equal(n.p.dx, 20);
    rt.emit('SCENE_WILL_SWITCH', {from: 'A', to: 'B'});
    t.ok(win.done && layer.done && first.done);
    t.equal(first.velocity, 0);
    t.notOk(n.pose);
    t.notOk(n.layers);
    t.equal(n.tracks.size, 0);
    t.equal(ui.windows.length, 0);
    const next = ui.impulse(n, 'kick', 'rotation', 200, 0.4);
    host.resetStage(ui.stage);
    t.ok(next.done);
    t.equal(next.velocity, 0);
    t.notOk(n.layers);
    host.reset();
    t.end();
});
