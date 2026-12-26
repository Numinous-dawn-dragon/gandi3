const test = require('tap').test;
const {CollisionIndex, FALLBACK} = require('../../src/engine/collision-index');
const {localShapesOf, CIRCLE, CAPSULE, POLY} = require('../../src/engine/collision-shapes');
const {pointSegDist2, spanOf, shapeHasPoint} = require('../../src/engine/collision-narrow');

/*
 * 宽相（格子）和「本地 → 舞台」那一步。
 *
 * 宽相漏掉一对 = 玩家看见两个东西叠在一起、积木说没碰到，而且没有任何报错。这是这条路
 * 最坏的失败方式，所以这里用随机布局和**暴力枚举**对照：格子给出的答案必须和「逐个
 * 问窄相」完全一致。格子多给几对候选没关系（窄相会否掉），少给一对就是 bug。
 */

/** 伪造一个够 CollisionIndex 用的 runtime / sprite / target。 */
const makeWorld = (hulls, stage = {w: 480, h: 360}) => {
    const runtime = {stageWidth: stage.w, stageHeight: stage.h, collisionIndex: null};
    const store = {marks: [''], objects: {'': {items: {hull: hulls}}}};
    const sprite = {name: 'S', clones: [], costumes: [{name: 'c'}]};
    const index = new CollisionIndex(runtime);
    runtime.collisionIndex = index;
    const spawn = (x, y, dir = 90, size = 100, style = 'all around', size2d = null) => {
        const t = {
            sprite, runtime, isOriginal: sprite.clones.length === 0,
            currentCostume: 0, drawableID: sprite.clones.length,
            x, y, direction: dir, rotationStyle: style,
            visible: true, dragging: false,
            extensionStorage: sprite.clones.length === 0 ? {'gandi3.engine': store} : {}
        };
        // size / size2d 照真 RenderedTarget 的关系挂：设 size 会把两个轴一起改回等比，
        // 直接设 size2d 才是非等比。测试里 t.size = 0 之类的写法要和产品里一个意思。
        t._size = size;
        t._size2d = size2d ? size2d.slice() : [size, size];
        Object.defineProperty(t, 'size', {
            get () {
                return this._size;
            },
            set (v) {
                this._size = v;
                this._size2d = [v, v];
            }
        });
        Object.defineProperty(t, 'size2d', {
            get () {
                return this._size2d;
            },
            set (v) {
                this._size2d = v;
            }
        });
        sprite.clones.push(t);
        index.onCloneAdded(sprite);
        return t;
    };
    return {runtime, index, sprite, spawn};
};

/** 暴力：绕开格子，逐个问窄相。 */
const brute = (index, self, sprite) => {
    const se = index.entryOf(self);
    const rec = index.recOf(sprite);
    for (const e of rec.entries.values()) {
        if (index.pairTouches(se, e)) return true;
    }
    return false;
};

test('密集桶剔除擦边未中，未跨格的移动、缩放和新克隆仍能命中', t => {
    const {index, sprite, spawn, runtime} = makeWorld([{source: 'circle', radius: 2}]);
    const source = spawn(5, 1);
    for (let i = 1; i < 190; i++) spawn(5 + i % 5, 1);
    const ownSprite = {name: 'Q', clones: [], costumes: [{name: 'c'}]};
    const query = {...source, sprite: ownSprite, y: 12};
    ownSprite.clones.push(query);
    index.onCloneAdded(ownSprite);
    let calls = 0;
    const pair = index.pairTouches;
    index.pairTouches = function (a, b) {
        calls++;
        return pair.call(this, a, b);
    };
    t.equal(index.touchingSprite(query, sprite), false);
    t.equal(calls, 0);
    source.y = 8;
    index.markMoved(source);
    t.equal(index.touchingSprite(query, sprite), true);
    source.size = 49;
    index.markMoved(source);
    t.equal(index.touchingSprite(query, sprite), false);
    const last = spawn(5, 12);
    t.equal(index.touchingSprite(query, sprite), true);
    last.visible = false;
    t.equal(index.touchingSprite(query, sprite), false);
    runtime.stageWidth = 510;
    last.visible = true;
    t.equal(index.touchingSprite(query, sprite), true);
    t.end();
});

const mulberry = seed => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

test('格子不会漏掉任何一对（随机布局对照暴力枚举）', t => {
    const HULLS = [
        [{source: 'box', width: 30, height: 20}],
        [{source: 'circle', radius: 14}],
        [{source: 'capsule', width: 50, height: 12, angle: 20}],
        [{source: 'polygon', polygon: [[0, 0], [30, 0], [30, 10], [10, 10], [10, 30], [0, 30]]}],
        // 一只角色两件碰撞体
        [{source: 'box', width: 20, height: 20, dx: -20}, {source: 'circle', radius: 10, dx: 20}],
        // 大件：会走「大件表」那条路
        [{source: 'box', width: 900, height: 40}]
    ];
    let checked = 0;
    let hits = 0;
    for (let h = 0; h < HULLS.length; h++) {
        for (let seed = 0; seed < 6; seed++) {
            const rnd = mulberry((h * 1000) + seed);
            // 舞台尺寸也随机：格子要跟着 stageWidth / stageHeight 走
            const stage = seed % 2 ? {w: 480, h: 360} : {w: 640, h: 360};
            const {index, sprite, spawn} = makeWorld(HULLS[h], stage);
            const n = 40;
            const targets = [];
            // 一半铺开、一半挤成一团：挤成一团时一个格子里全是候选
            for (let i = 0; i < n; i++) {
                const tight = i >= n / 2;
                const x = tight ? (rnd() * 60) - 30 : (rnd() * stage.w) - (stage.w / 2);
                const y = tight ? (rnd() * 60) - 30 : (rnd() * stage.h) - (stage.h / 2);
                // 后两轮是非等比缩放：圆和胶囊会退化成多边形，包围盒要是算错了，
                // 漏判就从这儿冒出来 —— 这正是格子最怕的那种 bug
                const size = 40 + (rnd() * 160);
                const two = seed >= 4 ?
                    [size * (0.3 + (rnd() * 2.2)), size * (0.3 + (rnd() * 2.2))] : null;
                targets.push(spawn(x, y, (rnd() * 360) - 180, size,
                    ['all around', 'left-right', "don't rotate"][(rnd() * 3) | 0], two));
            }
            for (let step = 0; step < 6; step++) {
                // 每步动几只，考验「跨帧维护」那一半
                for (let k = 0; k < 10; k++) {
                    const tt = targets[(rnd() * n) | 0];
                    tt.x += (rnd() * 40) - 20;
                    tt.y += (rnd() * 40) - 20;
                    tt.direction = (rnd() * 360) - 180;
                    if (seed >= 4 && rnd() < 0.3) {
                        const two = tt.size2d;
                        tt.size2d = [two[0] * (0.6 + (rnd() * 0.9)), two[1] * (0.6 + (rnd() * 0.9))];
                    }
                    index.markMoved(tt);
                }
                for (let i = 0; i < n; i++) {
                    const self = targets[i];
                    const fast = index.touchingSprite(self, sprite);
                    t.notEqual(fast, FALLBACK, '都有形状，不该退回像素');
                    const slow = brute(index, self, sprite);
                    checked++;
                    if (slow) hits++;
                    if (fast !== slow) {
                        t.fail(`格子和暴力不一致 hull=${h} seed=${seed} i=${i} 格子=${fast} 暴力=${slow}`);
                        t.end();
                        return;
                    }
                }
            }
        }
    }
    t.ok(checked > 5000, `对照了 ${checked} 次`);
    t.ok(hits > checked * 0.05, `其中 ${hits} 次是碰到的（用例不能全是「没碰到」）`);
    t.end();
});

test('本地 → 舞台：和 localOnStage 逐点算的结果一致', t => {
    // gandi-engine fx-core/src/host.js 的 localOnStage，照抄一份当参照。
    // 它现在认 size2d（[宽%, 高%]，不可用时退回 size）—— 两个轴各缩各的。
    const scaleOf = target => {
        const two = target.size2d;
        if (Array.isArray(two) && two.length === 2 &&
            Number.isFinite(two[0]) && Number.isFinite(two[1]) && (two[0] || two[1])) {
            return [two[0] / 100, two[1] / 100];
        }
        const one = (target.size ?? 100) / 100;
        return [one, one];
    };
    const localOnStage = (target, p) => {
        const [sx, sy] = scaleOf(target);
        const rad = ((90 - (target.direction ?? 90)) * Math.PI) / 180;
        const rotate = target.rotationStyle === 'all around';
        const x = p.x * sx;
        const y = -p.y * sy;
        if (!rotate) {
            const flip = target.rotationStyle === 'left-right' && (target.direction ?? 90) < 0 ? -1 : 1;
            return {x: (target.x ?? 0) + (x * flip), y: (target.y ?? 0) + y};
        }
        return {
            x: (target.x ?? 0) + (x * Math.cos(rad)) - (y * Math.sin(rad)),
            y: (target.y ?? 0) + (x * Math.sin(rad)) + (y * Math.cos(rad))
        };
    };
    const hulls = [
        {source: 'box', dx: 12, dy: -7, width: 40, height: 24, angle: 33},
        {source: 'circle', dx: -8, dy: 15, radius: 9},
        {source: 'capsule', dx: 3, dy: 3, width: 60, height: 14, angle: -50}
    ];
    const {index, spawn} = makeWorld(hulls);
    // 等比 / 只拉宽 / 只拉高 / 两轴都变；null = 老路子（只有 size）
    const SIZES = [null, [100, 100], [200, 100], [100, 40], [220, 65], [37, 180], [-120, 120]];
    let checked = 0;
    for (const style of ['all around', 'left-right', "don't rotate"]) {
        // dir < 0 是镜像那一路
        for (const dir of [90, 0, -135, 180, -1]) {
            for (const size of [100, 37, 250]) {
                for (const size2d of SIZES) {
                    const target = spawn(11, -23, dir, size, style, size2d);
                    const e = index.entryOf(target);
                    index.flush();
                    const sc = scaleOf(target);
                    const sx = sc[0];
                    const iso = Math.abs(Math.abs(sc[0]) - Math.abs(sc[1])) < 1e-9;
                    // e.local 是这次实际用的本地表（不等比时是退化过的那一份）
                    const local = e.local;
                    const authored = localShapesOf(target);
                    t.equal(e.n, local.length, '形状数一致');
                    t.equal(local.length, authored.length, '退化不改变形状件数');
                    for (let i = 0; i < local.length; i++) {
                        const s = local[i];
                        const w = e.world[i];
                        const src = authored[i];
                        if (s.t === CIRCLE) {
                            t.ok(iso || !(src.r > 0), '不等比时半径非零的圆必须已经退化');
                            const want = localOnStage(target, {x: s.x, y: s.y});
                            t.ok(Math.abs(w.x - want.x) < 1e-9 && Math.abs(w.y - want.y) < 1e-9, '圆心');
                            t.ok(Math.abs(w.r - (s.r * Math.abs(sx))) < 1e-9, '半径按缩放走');
                        } else if (s.t === CAPSULE) {
                            t.ok(iso || !(src.r > 0), '不等比时半径非零的胶囊必须已经退化');
                            const a = localOnStage(target, {x: s.x0, y: s.y0});
                            const b = localOnStage(target, {x: s.x1, y: s.y1});
                            t.ok(Math.abs(w.x0 - a.x) < 1e-9 && Math.abs(w.y0 - a.y) < 1e-9, '胶囊端点 A');
                            t.ok(Math.abs(w.x1 - b.x) < 1e-9 && Math.abs(w.y1 - b.y) < 1e-9, '胶囊端点 B');
                        } else {
                            for (let k = 0; k < s.pts.length; k += 2) {
                                const want = localOnStage(target, {x: s.pts[k], y: s.pts[k + 1]});
                                t.ok(Math.abs(w.pts[k] - want.x) < 1e-9 &&
                                    Math.abs(w.pts[k + 1] - want.y) < 1e-9, `多边形顶点 ${k / 2}`);
                                checked++;
                            }
                            // 退化出来的那两件：顶点必须正好落在作者画的那个圆 / 胶囊的轮廓上，
                            // 舞台叠加层画的就是这条轮廓经 localOnStage 之后的样子
                            if (src.t === CIRCLE) {
                                for (let k = 0; k < s.pts.length; k += 2) {
                                    const d = Math.hypot(s.pts[k] - src.x, s.pts[k + 1] - src.y);
                                    t.ok(Math.abs(d - src.r) < 1e-9, '退化顶点在圆周上');
                                }
                            } else if (src.t === CAPSULE) {
                                for (let k = 0; k < s.pts.length; k += 2) {
                                    const dd = Math.sqrt(pointSegDist2(s.pts[k], s.pts[k + 1],
                                        src.x0, src.y0, src.x1, src.y1));
                                    t.ok(Math.abs(dd - src.r) < 1e-9, '退化顶点在胶囊轮廓上');
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    t.ok(checked > 2000, `逐点对照了 ${checked} 个顶点`);
    t.end();
});

test('他们验过的那一条具体数：200% 宽 50% 高', t => {
    // 本地 (50,40) → 舞台 (100,-20)。用一件很小的方框顶着那一点，取四个顶点的中心。
    const {index, spawn} = makeWorld([{source: 'box', dx: 50, dy: 40, width: 2, height: 2}]);
    const target = spawn(0, 0, 90, 100, 'all around', [200, 50]);
    const e = index.entryOf(target);
    index.flush();
    const pts = e.world[0].pts;
    const n = pts.length / 2;
    let cx = 0;
    let cy = 0;
    for (let k = 0; k < pts.length; k += 2) {
        cx += pts[k] / n;
        cy += pts[k + 1] / n;
    }
    t.ok(Math.abs(cx - 100) < 1e-9, `x 翻倍：${cx}`);
    t.ok(Math.abs(cy + 20) < 1e-9, `y 减半并翻向：${cy}`);
    t.end();
});

test('不等比时圆和胶囊退化成多边形，等比时不退化', t => {
    const {index, spawn} = makeWorld([
        {source: 'circle', radius: 40},
        {source: 'capsule', width: 80, height: 20}
    ]);
    const iso = spawn(0, 0, 90, 100, 'all around', [150, 150]);
    index.entryOf(iso);
    index.flush();
    t.equal(index.entryOf(iso).world[0].t, CIRCLE, '等比：还是圆，走七八纳秒那条路');
    t.equal(index.entryOf(iso).world[1].t, CAPSULE, '等比：还是胶囊');

    const aniso = spawn(0, 0, 90, 100, 'all around', [300, 100]);
    index.entryOf(aniso);
    index.flush();
    const w = index.entryOf(aniso).world;
    t.equal(w[0].t, POLY, '不等比：圆退化');
    t.equal(w[1].t, POLY, '不等比：胶囊退化');
    // 顶点数跟着半径和缩放走：拉得越大分得越细
    const small = spawn(0, 0, 90, 100, 'all around', [110, 100]);
    index.entryOf(small);
    index.flush();
    t.ok(index.entryOf(aniso).world[0].pts.length > index.entryOf(small).world[0].pts.length,
        '拉得更大的圆顶点更多');

    // 退化结果按 sx/sy 缓存：缩放不变就不重算，一变就重算
    const before = index.entryOf(aniso).local;
    aniso.x = 5;
    index.markMoved(aniso);
    index.flush();
    t.equal(index.entryOf(aniso).local, before, '只挪位置不重算退化');
    aniso.size2d = [500, 100];
    index.markMoved(aniso);
    index.flush();
    t.not(index.entryOf(aniso).local, before, '缩放变了就重算');
    t.end();
});

test('看得见 / 拖着 / 自己 / 缩到零', t => {
    const {index, sprite, spawn} = makeWorld([{source: 'box', width: 40, height: 40}]);
    const a = spawn(0, 0);
    const b = spawn(20, 0);
    t.equal(index.touchingSprite(a, sprite), true, '叠着');
    b.visible = false;
    index.markMoved(b);
    t.equal(index.touchingSprite(a, sprite), false, '候选看不见');
    b.visible = true;
    b.dragging = true;
    index.markMoved(b);
    t.equal(index.touchingSprite(a, sprite), false, '候选正被拖');
    b.dragging = false;
    index.markMoved(b);
    a.visible = false;
    index.markMoved(a);
    t.equal(index.touchingSprite(a, sprite), false, '自己看不见');
    a.visible = true;
    index.markMoved(a);
    t.equal(index.touchingSprite(a, sprite), true, '回来了');
    b.size = 0;
    index.markMoved(b);
    t.equal(index.touchingSprite(a, sprite), false, '缩到零没有面积');
    a.size = 0;
    index.markMoved(a);
    t.equal(index.touchingSprite(a, sprite), false, '自己缩到零');
    t.end();
});

test('克隆体删了要从格子里摘掉', t => {
    const {index, sprite, spawn} = makeWorld([{source: 'circle', radius: 20}]);
    const a = spawn(0, 0);
    const b = spawn(10, 0);
    t.equal(index.touchingSprite(a, sprite), true, '碰着');
    index.onTargetRemoved(b);
    sprite.clones.splice(sprite.clones.indexOf(b), 1);
    index.onCloneAdded(sprite);
    t.equal(index.touchingSprite(a, sprite), false, '删掉之后不再参与判定');
    t.end();
});

/**
 * 一边画了碰撞体、一边没画。造型在这里都是 40 × 40 的实心方块，假渲染器按它回答。
 * 角色按名字分，costumes 决定这一只有没有碰撞体。
 */
const makeMixed = hull => {
    const runtime = {stageWidth: 480, stageHeight: 360, collisionIndex: null};
    const index = runtime.collisionIndex = new CollisionIndex(runtime);
    const all = [];
    const inside = (t, x, y) => Math.abs(x - t.x) <= 20 && Math.abs(y - t.y) <= 20;
    const box = id => ({left: all[id].x - 20, right: all[id].x + 20, bottom: all[id].y - 20, top: all[id].y + 20});
    runtime.renderer = {
        asked: 0,
        getBounds: box,
        isTouchingDrawables: (id, ids) => all[id].visible && ids.some(k => all[k].visible && k !== id &&
            Math.abs(all[id].x - all[k].x) <= 40 && Math.abs(all[id].y - all[k].y) <= 40),
        isTouchingRegions (id, regions, wanted) {
            this.asked++;
            const row = [0, 0];
            return all.some((t, k) => k !== id && wanted.has(k) && t.visible && regions.some(r => {
                for (let y = Math.ceil(r.bottom); y <= r.top; y++) {
                    if (!r.span(y, row)) continue;
                    for (let x = Math.ceil(row[0]); x <= row[1]; x++) if (inside(t, x, y)) return true;
                }
                return false;
            }));
        }
    };
    const sprite = name => ({name, clones: [], costumes: [{name: '有//c'}, {name: '没有//c'}]});
    const spawn = (own, x, y, drawn) => {
        const first = own.clones.length === 0;
        const t = {
            sprite: own, runtime, isOriginal: first, currentCostume: drawn ? 0 : 1, drawableID: all.length,
            x, y, direction: 90, size: 100, rotationStyle: 'all around', visible: true, dragging: false,
            extensionStorage: first ? {'gandi3.engine': {marks: ['有', '没有'], objects: {有: {items: {hull}}}}} : {}
        };
        own.clones.push(t);
        all.push(t);
        index.onCloneAdded(own);
        return t;
    };
    const both = (x, y) => {
        const one = index.touchingSprite(x, y.sprite);
        const other = index.touchingSprite(y, x.sprite);
        return one === other ? one : `不一致 ${one} ${other}`;
    };
    const move = (t, x, y) => {
        t.x = x;
        t.y = y;
        index.markMoved(t);
    };
    return {runtime, index, sprite, spawn, both, move};
};

test('只有一边画了碰撞体：那边按碰撞体，另一边按造型，谁问都一样', t => {
    // 只在脚下画了一条
    const {index, sprite, spawn, both, move} = makeMixed([{source: 'box', dy: 15, width: 30, height: 10}]);
    const man = spawn(sprite('人物'), 0, 0, true);
    const fence = spawn(sprite('围栏'), 0, 30, false);
    t.equal(both(man, fence), false, '头碰到围栏，脚没碰到');
    move(fence, 0, -30);
    t.equal(both(man, fence), true, '脚碰到了');
    move(fence, 200, -30);
    t.equal(both(man, fence), false, '挪远了');
    move(fence, 0, -30);
    fence.visible = false;
    index.markMoved(fence);
    t.equal(both(man, fence), false, '看不见的碰不到');
    fence.visible = true;
    fence.dragging = true;
    t.equal(index.touchingSprite(man, fence.sprite), false, '正在拖的不被碰到');
    t.equal(index.touchingSprite(fence, man.sprite), true, '它自己仍能碰到别人');
    fence.dragging = false;
    man.currentCostume = 1;
    index.markMoved(man);
    t.equal(both(man, fence), FALLBACK, '两边都没画，整问走像素');
    t.end();
});

test('同一个角色里有的画了有的没画：每一对各按各的', t => {
    const {index, sprite, spawn, move} = makeMixed([{source: 'box', dy: 15, width: 30, height: 10}]);
    const self = spawn(sprite('自己'), 0, 0, false);
    const others = sprite('别人');
    const drawn = spawn(others, 0, -30, true);
    const plain = spawn(others, 200, 0, false);
    t.equal(index.touchingSprite(self, others), false, '画了的那只脚在更下面');
    move(plain, 30, 0);
    t.equal(index.touchingSprite(self, others), true, '没画的那只按造型碰到了');
    move(plain, 200, 0);
    move(drawn, 0, 30);
    t.equal(index.touchingSprite(self, others), true, '画了的那只脚踩上来了');
    t.end();
});

test('场景休眠又醒来，没画碰撞体的那只换了 drawable 也认得', t => {
    const {index, sprite, spawn, both} = makeMixed([{source: 'circle', radius: 18}]);
    const a = spawn(sprite('甲'), 0, 0, true);
    const b = spawn(sprite('乙'), 0, 0, false);
    const spare = spawn(sprite('丙'), 0, 0, false);
    t.equal(both(a, b), true);
    const was = b.drawableID;
    b.drawableID = null;
    index.onDrawableChanged(b);
    t.equal(both(a, b), false, '休眠的碰不到');
    b.drawableID = spare.drawableID;
    index.onDrawableChanged(b);
    t.equal(both(a, b), true, `从 ${was} 换到了 ${b.drawableID}`);
    t.end();
});

test('形状一行一行的范围和「点在不在里面」一致', t => {
    const random = mulberry(11);
    const near = n => (random() - 0.5) * n;
    const row = [0, 0];
    let wrong = 0;
    for (let k = 0; k < 300; k++) {
        const kind = k % 3;
        const turn = random() * 7;
        const shape = kind === 0 ? {t: CIRCLE, x: near(40), y: near(40), r: random() * 30} :
            kind === 1 ? {t: CAPSULE, x0: near(60), y0: near(60), x1: near(60), y1: near(60), r: random() * 15} :
                {t: POLY, pts: Array.from({length: 5}, (_, i) => [Math.cos(turn + i * 1.256) * 30, Math.sin(turn + i * 1.256) * 18]).flat()};
        for (let i = 0; i < 40; i++) {
            const y = near(100);
            const x = near(100);
            const has = spanOf(shape, y, row);
            // 紧贴着边的那一点两种算法会差在小数上
            if (has && (Math.abs(x - row[0]) < 1e-6 || Math.abs(x - row[1]) < 1e-6)) continue;
            if ((has && x >= row[0] && x <= row[1]) !== shapeHasPoint(shape, x, y)) wrong++;
        }
    }
    t.equal(wrong, 0);
    t.end();
});

test('舞台尺寸变了，格子跟着重排', t => {
    const {runtime, index, sprite, spawn} = makeWorld([{source: 'circle', radius: 10}]);
    const a = spawn(230, 170);
    const b = spawn(235, 170);
    t.equal(index.touchingSprite(a, sprite), true, '480×360 下碰着');
    runtime.stageWidth = 1920;
    runtime.stageHeight = 1080;
    t.equal(index.touchingSprite(a, sprite), true, '换大舞台之后还碰着');
    b.x = 900;
    index.markMoved(b);
    t.equal(index.touchingSprite(a, sprite), false, '挪到大舞台的远处就不碰了');
    t.end();
});

test('touching mouse-pointer 那一路', t => {
    const {index, spawn} = makeWorld([{source: 'circle', dx: 0, dy: 0, radius: 10}]);
    const a = spawn(50, 50);
    t.equal(index.touchingPoint(a, 50, 50), true, '正中');
    t.equal(index.touchingPoint(a, 60, 50), true, '圆周上');
    t.equal(index.touchingPoint(a, 61, 50), false, '外面');
    a.visible = false;
    index.markMoved(a);
    t.equal(index.touchingPoint(a, 50, 50), false, '看不见');
    t.end();
});

test('RenderedTarget.isTouchingPoint 收的是画布像素，要先换成舞台坐标', t => {
    const RenderedTarget = require('../../src/sprites/rendered-target');
    const {runtime, index, spawn} = makeWorld([{source: 'box', dx: 0, dy: 0, width: 100, height: 160}]);
    runtime.getCollisionIndex = () => index;
    const a = spawn(0, 0);
    a._clientToStage = RenderedTarget.prototype._clientToStage;
    const touching = (x, y) => RenderedTarget.prototype.isTouchingPoint.call(a, x, y);

    // 画布显示成两倍大（全屏、大窗口）：960×720 的像素对 480×360 的舞台
    a.renderer = {
        canvas: {clientWidth: 960, clientHeight: 720},
        _nativeSize: [480, 360], _xLeft: -240, _yTop: 180,
        drawableTouching: () => false
    };
    t.equal(touching(480, 360), true, '画布正中就是舞台 (0, 0)，在框里');
    t.equal(touching(480, 360 - (70 * 2)), true, '舞台 y = 70，还在框里');
    t.equal(touching(10, 10), false, '画布左上角是舞台 (-235, 175)，不在框里');
    t.equal(touching(480 + (60 * 2), 360), false, '舞台 x = 60，出了框');

    // 没有渲染器：按画布和舞台一样大换
    a.renderer = null;
    t.equal(touching(240, 180), true, '没有渲染器时画布正中也是舞台正中');
    t.equal(touching(10, 10), false, '没有渲染器时左上角也不在框里');
    t.end();
});

test('凹多边形：叠加层拿到的是作者画的那一圈，不是切出来的三角形', t => {
    const L = [[0, 0], [40, 0], [40, 10], [10, 10], [10, 40], [0, 40]];
    const {index, spawn} = makeWorld([{source: 'polygon', polygon: L}]);
    const a = spawn(100, 50);
    const shapes = index.shapesOnStage(a);
    t.equal(shapes.length, 1, '只有一圈');
    t.equal(shapes[0].pts.length, L.length * 2, '顶点数和画的一样');
    // 方向 90：x 原样、y 取负（形状 y 向下），再平移到角色位置
    t.same(shapes[0].pts.slice(0, 4), [100, 50, 140, 50], '变换和判定用的是同一个');
    t.equal(index.touchingPoint(a, 105, 25), true, '判定照旧按三角形：拐角里面');
    t.equal(index.touchingPoint(a, 130, 25), false, '凹进去的地方不算');
    t.end();
});

test('编辑器改了碰撞体，角色一步没动也要跟上', t => {
    // 编辑器那边的版本号（每写一次加一）。播放器里没有宿主，恒 0，这条路永远不走
    let version = 1;
    const hadHook = globalThis.__gandi3Engine;
    globalThis.__gandi3Engine = {version: () => version};
    try {
        const {index, spawn} = makeWorld([{source: 'box', width: 30, height: 20}]);
        const a = spawn(0, 0);
        t.equal(index.shapesOnStage(a).length, 1, '一开始一件');
        // 编辑器删掉那一件：整行换新（和编辑器的写法一样），版本号加一，角色不动
        const store = a.extensionStorage['gandi3.engine'];
        store.objects[''] = {items: {hull: []}};
        version++;
        const gone = index.shapesOnStage(a);
        t.ok(gone === null || gone.length === 0, '删掉之后马上就没有了，不等角色动');
        store.objects[''] = {items: {hull: [{source: 'circle', radius: 10}, {source: 'box', width: 8, height: 8}]}};
        version++;
        t.equal(index.shapesOnStage(a).length, 2, '新画的两件马上生效');
    } finally {
        globalThis.__gandi3Engine = hadHook;
    }
    t.end();
});

test('同一对形状复用窄相，移动和可见性变化仍生效', t => {
    const {index, sprite, spawn} = makeWorld([{source: 'circle', radius: 10}]);
    const a = spawn(0, 0);
    const b = spawn(5, 0);
    t.equal(index.touchingSprite(a, sprite), true);
    const before = index.stats.narrow;
    t.equal(index.touchingSprite(a, sprite), true);
    t.equal(index.stats.narrow, before);
    b.visible = false;
    t.equal(index.touchingSprite(a, sprite), false);
    b.visible = true;
    b.x = b.y = 18;
    index.markMoved(b);
    t.equal(index.touchingSprite(a, sprite), false);
    a.x = 15;
    index.markMoved(a);
    t.equal(index.touchingSprite(a, sprite), true);
    t.end();
});

test('密集克隆改变格子尺寸，舞台边界外也能相互检测', t => {
    const {index, sprite, spawn} = makeWorld([{source: 'circle', radius: 2}]);
    const a = spawn(300, 250);
    const b = spawn(304, 250);
    t.equal(index.touchingSprite(a, sprite), true);
    for (let i = 0; i < 520; i++) spawn(i % 40, i % 80);
    t.equal(index.touchingSprite(a, sprite), true);
    t.equal(index.cell, 16);
    b.x++;
    index.markMoved(b);
    t.equal(index.touchingSprite(a, sprite), false);
    while (sprite.clones.length > 300) index.onTargetRemoved(sprite.clones.pop());
    b.x--;
    index.markMoved(b);
    t.equal(index.touchingSprite(a, sprite), true);
    t.equal(index.cell, 48);
    t.end();
});
