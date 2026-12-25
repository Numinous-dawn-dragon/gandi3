// @i18n-ignore-file
import assert from 'node:assert/strict';
import {V3, add} from '../model/geometry';
import {makePart} from '../model/edit';
import {Sculpt, at, cubesOf, frameOf, toCells} from '../model/voxel';
import {hoverCubes, startCubes} from '../ui/cubes';
import {SolidSession} from '../ui/session';

/** 搭方块：方块要落在鼠标指着的那个面上，动手之前看见的就是放下去的。 */

let seed = 7;
const random = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
};
const NO = {altKey: false, shiftKey: false, ctrlKey: false};
const [W, H] = [1000, 700];
const open = (parts: ReturnType<typeof makePart>[], eye = {}): SolidSession => {
    const session = new SolidSession(parts);
    session.state = {...session.state, tool: 'voxel', mirror: false, size: {width: W, height: H}, eye: {...session.state.eye, yaw: 0.42, pitch: 0.5, dist: 300, target: [0, 0, 20], ...eye}};
    return session;
};
const tap = (session: SolidSession, x: number, y: number, keys = NO): boolean => {
    const gesture = startCubes(session, x, y, keys);
    session.gesture = gesture;
    session.gesture = null;
    gesture?.up?.();
    return gesture !== null;
};
const count = (session: SolidSession): number => session.parts.filter(({kind}) => kind === 'voxel').reduce((sum, part) => sum + cubesOf(part, frameOf(part)).cells.filter(Boolean).length, 0);
/** 这一点在不在某个方块里。 */
const filled = (session: SolidSession, p: V3): boolean => session.parts.some(part => {
    if (part.kind !== 'voxel') {
        return false;
    }
    const frame = frameOf(part);
    return at(cubesOf(part, frame), ...toCells(frame, p).map(Math.floor) as V3) > 0;
});

// 随便从哪看、随便点哪：新方块就在指着的那个面外边；先画出来的框和放下去的是同一块
let checked = 0;
for (let round = 0; round < 12; round++) {
    const eye = {yaw: random() * 6.28, pitch: 0.15 + (random() * 1.2), dist: 160 + (random() * 300)};
    const session = open(round % 3 === 0 ? [] : [makePart('box', '墙', {size: [40, 30, 34], at: [20, 10, 0]})], eye);
    for (let k = 0; k < 40; k++) {
        const [x, y] = [150 + (random() * (W - 300)), 150 + (random() * (H - 300))];
        const hit = session.hit(x, y);
        const p = hit?.p ?? session.lens.onPlane(x, y, [0, 0, 0], [0, 0, 1]);
        if (!p || Math.hypot(...p) > 220) {
            continue;
        }
        const n: V3 = hit?.n ?? [0, 0, 1];
        const inside = add(p, n, session.state.cubes.cell * 0.25);
        const before = count(session);
        hoverCubes(session, x, y, NO);
        const marks = session.state.marks.filter(({twin}) => !twin);
        assert.ok(marks.length > 0, '先看得见');
        const corners = marks.flatMap(({points}) => points);
        [0, 1, 2].forEach(i => assert.ok(Math.min(...corners.map(c => c[i])) <= inside[i] + 1e-3 && Math.max(...corners.map(c => c[i])) >= inside[i] - 1e-3, '框罩着指着的地方'));
        assert.ok(tap(session, x, y));
        assert.equal(count(session), before + 1, '点一下只多一块');
        assert.ok(filled(session, inside), `第 ${round} 轮第 ${k} 下：方块落在指着的面外边`);
        // 放完以后，这个位置最靠前的就是刚放的
        assert.equal(session.scene.placed.get(session.hit(x, y)?.part ?? '')?.kind, 'voxel');
        checked++;
    }
}
assert.ok(checked > 200, `只查了 ${checked} 下`);

// 一笔来回涂只加一层；从顶上滑到外面不会跑到半空，也不会掉到地上
{
    const session = open([], {yaw: 0, pitch: 1.1});
    const mid = (p: V3): [number, number] => session.lens.project(p);
    const drag = (points: V3[], keys = NO): void => {
        const gesture = startCubes(session, ...mid(points[0]), keys);
        points.slice(1).forEach(p => gesture?.move(...mid(p), keys));
        gesture?.up?.();
    };
    drag([[2, 2, 0], [30, 2, 0], [2, 2, 0], [30, 2, 0]]);
    assert.deepEqual([count(session), session.parts[0].grid], [8, [8, 1, 1]], '来回涂只有一层');
    drag([[2, 2, 4], [120, 2, 4]]);
    assert.deepEqual([count(session), session.parts[0].grid], [16, [8, 1, 2]], '滑出去就停');
    drag([[2, 2, 8], [40, 2, 8]], {...NO, shiftKey: true});
    assert.deepEqual([count(session), session.parts[0].grid], [27, [11, 1, 3]], '按住 Shift 可以画到外面去');
    const was = count(session);
    tap(session, ...mid([2, 2, 12]), {...NO, ctrlKey: true});
    assert.equal(count(session), was - 1, '按住 Ctrl 是擦');
    session.undo();
    assert.equal(count(session), was);
}
// 贴着视线拖也不会一下跑出去几十格
{
    const session = open([], {yaw: 0, pitch: 0.12});
    tap(session, ...session.lens.project([2, 2, 0]));
    session.state.cubes = {...session.state.cubes, form: 'rect'};
    const from = session.lens.project([2, 2, 4]);
    const gesture = startCubes(session, from[0], from[1] + 1, NO);
    gesture?.move(from[0] + 20, from[1] - 300, NO);
    gesture?.up?.();
    assert.ok((session.parts[0].grid as V3).every(n => n < 30), String(session.parts[0].grid));
}
// 挡在后面的碰不到：墙前面点一下，方块贴在墙上，不会穿过去放到后面的模型上
{
    const back = makePart('voxel', '后', {grid: [4, 4, 4], cells: '64A', palette: ['#ffffff'], size: [16, 16, 16], at: [0, 60, 0]});
    const session = open([back, makePart('box', '墙', {size: [80, 4, 60], at: [0, 0, 0]})], {yaw: 0, pitch: 0.1});
    const spot = session.lens.project([2, -2, 10]);
    assert.equal(startCubes(session, ...spot, {...NO, ctrlKey: true}), null, '擦不到墙后面的');
    tap(session, ...spot);
    assert.ok(filled(session, [2, -3, 10]));
}
// 方体：底面定了再定高度
{
    const session = open([]);
    session.state.cubes = {...session.state.cubes, form: 'box'};
    const [a, b] = [session.lens.project([-10, -10, 0]), session.lens.project([9, 9, 0])];
    session.gesture = startCubes(session, ...a, NO);
    session.gesture?.move(...b, NO);
    session.gesture?.up?.();
    const [low, high] = [session.lens.project([0, 0, 0]), session.lens.project([0, 0, 16])];
    session.gesture?.move(...b, NO);
    session.gesture?.move(b[0] + high[0] - low[0], b[1] + high[1] - low[1], NO);
    assert.equal(session.gesture?.press?.(0, 0), true);
    assert.deepEqual(session.parts[0].grid, [6, 6, 5].map((n, i) => (i < 2 ? (session.parts[0].grid as V3)[i] : n)));
    assert.ok(count(session) === (session.parts[0].grid as V3).reduce((p, q) => p * q, 1), '实心的');
}
// 就地改的半成品和写成文字的一份，面一模一样
{
    const base = makePart('voxel', '块', {grid: [6, 5, 4], cells: '120A', palette: ['#112233'], size: [24, 20, 16]});
    const frame = frameOf(base);
    const sculpt = new Sculpt(cubesOf(base, frame), frame, base);
    for (let k = 0; k < 60; k++) {
        sculpt.add([[Math.floor(random() * 30) - 12, Math.floor(random() * 30) - 12, Math.floor(random() * 20), random() < 0.3 ? null : random() < 0.5 ? '#aa0000' : '#112233']]);
    }
    const area = (part: typeof base): string => {
        const session = open([part]);
        const sums = new Map<string, number>();
        for (const {v, n, colour} of session.scene.polys) {
            const [p, q, r] = [v[0].p, v[1].p, v[3].p];
            const key = `${colour}/${n.map(Math.round)}`;
            sums.set(key, (sums.get(key) ?? 0) + (Math.hypot(...add(q, p, -1)) * Math.hypot(...add(r, p, -1))));
        }
        return [...sums].map(([key, sum]) => `${key} ${Math.round(sum)}`).sort().join('\n');
    };
    assert.equal(area(sculpt.part()), area(sculpt.done()));
    sculpt.show([]);
    assert.equal(sculpt.changed, false);
    assert.equal(sculpt.done().cells, '120A', '退回去和原来一样');
}

console.log(`搭方块的测试通过（随机点了 ${checked} 下）`);
