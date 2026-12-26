import {INSIDE, canHollow, carry, cornersOf, dropOf, freshName, layerAt, magnet, makePart, round, setFaces, setLayer, spanOf, spansAlong, spin, stretch, wallFor, wholeOf, withCuts, zoomed} from '../model/edit';
import {GROUND, Hit, Layer, Part, Poly, Surf, V3, add, boxOf, cross, dot, flipX, isCarvable, isRound, local, pick, scaled, sub, unit} from '../model/geometry';
import {Gesture, Keys, NONE, Sel, SolidSession, Tool, isShapeTool} from './session';
import {startCubes} from './cubes';
import {t, tm} from '@/i18n';

/**
 * 画面上的每一种手势：按下时给出一个 Gesture，之后跟着鼠标改半成品，松手（或再点一下）才算一步。
 * 坐标都是画布里的 CSS 像素。左右对称的另一份，换算成原来那一份来拖。
 */

export const KIND_NAMES: Record<Part['kind'], string> = {
    box: tm('方块', '立体'), cylinder: tm('圆柱'), cone: tm('圆锥'), sphere: tm('球', '立体'), wedge: tm('斜坡', '立体'), prism: tm('屋顶'), outline: tm('轮廓', '立体'),
    card: tm('立牌'), voxel: tm('方块模型'), mesh: tm('模型', '立体')
};
export const kindName = (kind: Part['kind']): string => t(KIND_NAMES[kind]);

export const show = (n: number): string => String(Math.round(n * 10) / 10);
const between = (n: number, low: number, high: number): number => Math.max(low, Math.min(high, n));
/** 开着吸附时两个单位一格，按住 Alt 临时关掉。 */
const stepOf = (session: SolidSession, keys?: Keys): number => (session.state.snap && !keys?.altKey ? 2 : 0.1);

/** 开洞工具能挖的地方提示，和找不到时的一样。 */
const HOLE_HINT = tm('在墙面、顶面这些平整的面上按住拖，门窗多大就拖多大');

type Aim = {onPlane: (x: number, y: number, at: V3, normal: V3) => V3 | null; onLine: (x: number, y: number, at: V3, axis: V3) => number};
const aimOf = (session: SolidSession, flip: boolean): Aim => {
    const side = (p: V3): V3 => (flip ? flipX(p) : p);
    return {
        onPlane: (x, y, at, normal) => {
            const p = session.lens.onPlane(x, y, side(at), side(normal));
            return p && side(p);
        },
        onLine: (x, y, at, axis) => session.lens.onLine(x, y, side(at), side(axis))
    };
};
/** 结束时把读数、辅助线收掉。 */
const CLEAR = {note: null, guides: [], hint: null};

// ---- 在哪个平面上起笔

type Plane = {at: V3; axes: [V3, V3, V3]; host: Hit | null};
/** 鼠标所在的面，没有就是地面。keep 时沿用上一个平面，鼠标可以移到外面去。 */
export const planeAt = (session: SolidSession, x: number, y: number, keep: boolean): (Plane & {p: V3}) | null => {
    const old = session.plane;
    if (keep && old) {
        const p = session.lens.onPlane(x, y, old.at, old.axes[2]);
        return p && {...old, p};
    }
    const hit = session.hit(x, y);
    if (hit) {
        const right: V3 = Math.abs(hit.n[2]) > 0.98 ? [1, 0, 0] : unit(cross([0, 0, 1], hit.n));
        session.plane = {at: hit.p, axes: [right, cross(hit.n, right), hit.n], host: hit};
        return {...session.plane, p: hit.p};
    }
    const p = session.lens.onPlane(x, y, [0, 0, 0], [0, 0, 1]);
    if (!p || Math.hypot(...p) > 4000) {
        return null;
    }
    session.plane = {at: [0, 0, 0], axes: GROUND, host: null};
    return {...session.plane, p};
};

/** 吸附：先吸正中和同一平面上别的边、角，再吸格子。 */
export const snapped = (session: SolidSession, p: V3, plane: Plane, keys?: Keys): {p: V3; lines: V3[][]} => {
    const {scene, lens, state: {snap, mirror}} = session;
    const [right, up, normal] = plane.axes;
    const level = dot(plane.at, normal);
    const point = (i: number, j: number): V3 => add(add(scaled(normal, level), right, i), up, j);
    const step = stepOf(session, keys);
    const [a, b] = [dot(p, right), dot(p, up)];
    if (!snap || keys?.altKey) {
        return {p: point(round(a, step), round(b, step)), lines: []};
    }
    const across: number[] = mirror || Math.abs(right[0]) > 0.9 ? [0] : [];
    const along: number[] = Math.abs(normal[2]) > 0.9 ? [0] : [];
    for (const poly of scene.polys) {
        const kind = scene.placed.get(poly.part)?.kind;
        if (kind === 'mesh' || kind === 'voxel' || (kind && isRound(kind)) || Math.abs(poly.w - level) > 0.05 || dot(poly.n, normal) < 0.99) {
            continue;
        }
        for (const v of poly.v) {
            across.push(dot(v.p, right));
            along.push(dot(v.p, up));
        }
    }
    const near = 7 / lens.scale;
    const best = (list: number[], n: number): number | null =>
        list.reduce<number | null>((got, m) => (Math.abs(m - n) < near && (got === null || Math.abs(m - n) < Math.abs(got - n)) ? m : got), null);
    const [i, j] = [best(across, a), best(along, b)];
    const lines: V3[][] = [];
    if (i !== null) {
        lines.push([point(i, b - 60), point(i, b + 60)]);
    }
    if (j !== null) {
        lines.push([point(a - 60, j), point(a + 60, j)]);
    }
    return {p: point(i ?? round(a, step), j ?? round(b, step)), lines};
};

/** 沿一个方向挪动时能对齐的地方：别的形体的两头和正中，地面。 */
interface Marks {edges: number[]; middles: number[]}
const marksAlong = (session: SolidSession, axis: V3, except: Set<string>): Marks => {
    const {polys, placed} = session.still;
    const spans = spansAlong(polys, axis, id => !except.has(id) && !placed.get(id)?.cut);
    return {edges: [...spans.flatMap(({min, max}) => [min, max]), ...(Math.abs(axis[2]) > 0.98 ? [0] : [])], middles: spans.map(({min, max}) => (min + max) / 2)};
};
/** 吸附开着时多近算对上：屏幕上 9 个像素。 */
const nearOf = (session: SolidSession, keys: Keys): number => (session.state.snap && !keys.altKey ? 9 / session.lens.scale : 0);
/** 对齐线：过 at、沿 way 的一段。 */
const guideAt = (at: V3, way: V3): V3[] => [add(at, way, -70), add(at, way, 70)];

/** 在左右对称的另一份上画的，换算成画在原来那一份上。 */
const unflipped = (part: Part): Part => ({
    ...part, at: flipX(part.at), axes: [scaled(flipX(part.axes[0]), -1), flipX(part.axes[1]), flipX(part.axes[2])],
    ...(part.path ? {path: part.path.map(([x, y]): [number, number] => [-x, y]).reverse()} : {})
});
/** 左右对称开着时，要不要在另一边再来一份：底面跨着中线的不用。 */
const twinOf = (session: SolidSession, {axes: [right]}: Plane, middle: V3, wide: number): true | undefined =>
    (session.state.mirror && Math.abs(middle[0]) > 0.5 && Math.abs(middle[0]) - (Math.abs(right[0]) > 0.98 ? wide / 2 : 0) > -0.01) || undefined;

// ---- 画一个形体：点一下放一个现成的；或者拖出底面，松手再定高度

/** 点一下放多大。 */
const STAMPS: Partial<Record<Part['kind'], V3>> = {prism: [48, 40, 24], wedge: [40, 40, 24]};
/** 在 p 这里点一下会放下什么。放在别的形体上时按它的大小来，不会把它整个盖住。 */
export const stampOf = (session: SolidSession, kind: Part['kind'], plane: Plane, p: V3): Part => {
    const part = makePart(kind, kindName(kind), {at: p, axes: plane.axes, colour: session.state.colour});
    const roof = roofOver(session, plane, part);
    if (roof) {
        return {...roof, size: [roof.size[0], roof.size[1], Math.max(4, round(Math.min(roof.size[0], roof.size[1]) * 0.4, 2))]};
    }
    const host = plane.host && session.still.placed.get(plane.host.part);
    const upright = Math.abs(plane.axes[2][2]) > 0.9;
    const k = host ? Math.min(1, (Math.min(...host.size) * 0.6) / 40) : 1;
    const size = (STAMPS[kind] ?? [40, 40, 40]).map((n, i) => (host ? Math.max(4, round(n * k * (i === 2 && !upright ? 0.4 : 1), 2)) : n)) as V3;
    return {...part, size, mirror: twinOf(session, plane, p, size[0])};
};
/** 它的底面外框，点之前先画出来。 */
export const footOf = (part: Part): V3[] => {
    const [a, b] = [part.size[0] / 2, part.size[1] / 2];
    const ring: V3[] = isRound(part.kind) ? Array.from({length: 33}, (_, i) => [Math.cos((i * Math.PI) / 16) * a, Math.sin((i * Math.PI) / 16) * b, 0]) :
        [[-a, -b, 0], [a, -b, 0], [a, b, 0], [-a, b, 0], [-a, -b, 0]];
    return ring.map(p => local(part, p));
};
/** 画好了，收进来。 */
const place = (session: SolidSession, part: Part): void => {
    const {parts, state: {again, tool}} = session;
    const whole = {...part, name: freshName(parts, part.name)};
    session.commit([...parts, whole], {...CLEAR, tool: again ? tool : 'select', inside: null, sel: {...NONE, ids: [whole.id]}});
};

/** 底面定了，上下移动定高度，点一下确定。往里推就是挖。 */
const raise = (session: SolidSession, plane: Plane, base: Part): Gesture => {
    const [right, up, normal] = plane.axes;
    const host = plane.host && session.still.placed.get(plane.host.part);
    const body = host && session.parts.find(({id}) => id === (host.cut ?? host.id));
    const hostId = body && isCarvable(body.kind) ? body.id : null;
    const reach = Math.abs(base.at[0]);
    let part = base;
    let start: number | null = null;
    const marks = marksAlong(session, normal, new Set());
    const level = dot(base.at, normal);
    const settle = (): void => {
        // 没往上拉就点了确定：给一个看得出是立体的高度
        const whole = part.size[2] < 1 ? {...part, size: [part.size[0], part.size[1], 30] as V3} : part;
        place(session, plane.host?.flip && whole.cut ? unflipped(whole) : whole);
    };
    session.set({hint: hostId ? t('往外拉长出来，往里推挖进去；点一下确定') : t('上下移动定高度，点一下确定')});
    return {
        move: (x, y, keys) => {
            const s = session.lens.onLine(x, y, base.at, normal);
            start ??= s;
            // 和旁边的一样高时停一下
            const same = magnet([level + s - start], marks.edges.filter(n => Math.abs(n - level) > 1), nearOf(session, keys));
            const height = same ? round(same.at - level, 0.1) : round(s - start, stepOf(session, keys));
            const [w, d] = base.size;
            const {mirror} = session.state;
            const sideways = Math.abs(normal[0]) > 0.98;
            let text = `${Math.abs(normal[2]) > 0.9 ? t('高') : t('长')} ${show(Math.abs(height))}`;
            if (height < 0 && hostId) {
                part = {...base, cut: hostId, colour: INSIDE, name: t('挖{kind}', {kind: kindName(base.kind)}), axes: [right, scaled(up, -1), scaled(normal, -1)], size: [w, d, -height]};
                text = t('挖深 {n}', {n: show(-height)});
            } else if (mirror && sideways && base.at[0] * normal[0] < 0 && height > reach - 3) {
                // 从一侧往中线拉，拉过了就和对面接成一根
                part = {...base, mirror: undefined, size: [w, d, reach * 2]};
                text = t('接到对面，长 {n}', {n: show(reach * 2)});
            } else {
                part = {...base, size: [w, d, Math.max(0.5, height)], ...(sideways ? {mirror: mirror || undefined} : {})};
            }
            session.preview([...session.parts, plane.host?.flip && part.cut ? unflipped(part) : part]);
            const top = add(base.at, normal, height);
            session.set({note: {x, y, text}, guides: same ? [guideAt(top, right), guideAt(top, up)] : []});
        },
        press: () => {
            settle();
            return true;
        },
        settle, cancel: () => undefined
    };
};

/** 屋顶、圆锥在顶面上点一下：照着这个面盖上去，四周出檐。屋脊顺着长的那边。 */
const roofOver = (session: SolidSession, {host, axes}: Plane, part: Part): Part | null => {
    const body = host && session.still.placed.get(host.part);
    if (!body || host.face !== 'top' || axes[2][2] < 0.98 || !(part.kind === 'prism' ? body.kind === 'box' : part.kind === 'cone' && body.kind === 'cylinder')) {
        return null;
    }
    const [w, d] = [body.size[0] * body.taper, body.size[1] * body.taper];
    const eave = between(round(Math.min(w, d) * 0.1, 2), 2, 10) * 2;
    const [x, y, z] = body.axes;
    const long = w >= d || part.kind === 'cone';
    return {...part, at: local(body, [0, 0, body.size[2]]), axes: long ? body.axes : [y, scaled(x, -1), z], size: long ? [w + eave, d + eave, 0.5] : [d + eave, w + eave, 0.5], sides: body.kind === 'cylinder' ? body.sides : part.sides, mirror: body.mirror};
};

const drawShape = (session: SolidSession, kind: Part['kind'], x0: number, y0: number, keys0: Keys): Gesture | null => {
    const plane = planeAt(session, x0, y0, keys0.shiftKey);
    if (!plane) {
        return null;
    }
    const [right, up] = plane.axes;
    const start = snapped(session, plane.p, plane, keys0).p;
    const level = Math.abs(right[0]) > 0.98;
    let part = makePart(kind, kindName(kind), {at: start, axes: plane.axes, size: [0, 0, 0.5], colour: session.state.colour});
    let moved = false;
    let locked = keys0.shiftKey;
    return {
        move: (x, y, keys) => {
            locked = locked && keys.shiftKey;
            const raw = session.lens.onPlane(x, y, plane.at, plane.axes[2]);
            if (!raw || (!moved && Math.hypot(x - x0, y - y0) < 4)) {
                return;
            }
            moved = true;
            const {p, lines} = snapped(session, raw, plane, keys);
            let [a, b] = [dot(sub(p, start), right), dot(sub(p, start), up)];
            let at = start;
            if (isRound(kind)) {
                a = b = Math.max(1, round(Math.hypot(a, b), stepOf(session, keys))) * 2;
            } else {
                if (keys.shiftKey && !locked) {
                    const side = Math.max(Math.abs(a), Math.abs(b));
                    [a, b] = [side * (a < 0 ? -1 : 1), side * (b < 0 ? -1 : 1)];
                }
                at = add(add(start, right, a / 2), up, b / 2);
                if (session.state.mirror && level && start[0] * p[0] < 0) {
                    // 横跨中线的按中线摆正
                    a = 2 * Math.max(Math.abs(start[0]), Math.abs(p[0]));
                    at = [0, at[1], at[2]];
                }
                [a, b] = [Math.max(1, Math.abs(a)), Math.max(1, Math.abs(b))];
            }
            part = {...part, at, size: [a, b, 0.5], mirror: twinOf(session, plane, at, a)};
            session.preview([...session.parts, part]);
            session.set({guides: lines, note: {x, y, text: isRound(kind) ? t('直径 {n}', {n: show(a)}) : `${show(a)} × ${show(b)}`}});
        },
        up: () => {
            if (!moved) {
                place(session, stampOf(session, kind, plane, start));
                return;
            }
            session.set({guides: []});
            session.gesture = raise(session, plane, part);
        },
        cancel: () => undefined
    };
};

/** 点一圈轮廓，点回起点闭合，再定高度。 */
const drawOutline = (session: SolidSession, x0: number, y0: number, keys0: Keys): Gesture | null => {
    const plane = planeAt(session, x0, y0, keys0.shiftKey);
    if (!plane) {
        return null;
    }
    const [right, up, normal] = plane.axes;
    const points: V3[] = [snapped(session, plane.p, plane, keys0).p];
    const line = (tip?: V3): void => session.set({guides: [[...points, ...(tip ? [tip] : [])]]});
    const close = (): void => {
        const flat = points.map((p): [number, number] => [dot(sub(p, points[0]), right), dot(sub(p, points[0]), up)]);
        const area = flat.reduce((sum, [a, b], i) => {
            const [c, d] = flat[(i + 1) % flat.length];
            return sum + (a * d) - (c * b);
        }, 0);
        const part = centred(makePart('outline', kindName('outline'), {at: points[0], axes: plane.axes, size: [1, 1, 0.5], colour: session.state.colour}), area < 0 ? flat.reverse() : flat);
        const twin = session.state.mirror && Math.abs(normal[0]) < 0.9 && points.every(p => p[0] * points[0][0] > 0);
        session.set({guides: []});
        session.preview([...session.parts, twin ? {...part, mirror: true} : part]);
        session.gesture = raise(session, plane, twin ? {...part, mirror: true} : part);
    };
    session.set({hint: t('一点一点画出外形，点回起点闭合')});
    line();
    return {
        move: (x, y, keys) => {
            const p = session.lens.onPlane(x, y, plane.at, normal);
            if (p) {
                line(snapped(session, p, plane, keys).p);
            }
        },
        press: (x, y) => {
            const [sx, sy] = session.lens.project(points[0]);
            if (points.length > 2 && Math.hypot(sx - x, sy - y) < 12) {
                close();
                return false;
            }
            const raw = session.lens.onPlane(x, y, plane.at, normal);
            const p = raw && snapped(session, raw, plane).p;
            if (p && Math.hypot(...sub(p, points[points.length - 1])) > 0.5) {
                points.push(p);
                line();
            }
            return false;
        },
        cancel: () => undefined
    };
};
/** 轮廓的正中放在形体的原点上。 */
const centred = (part: Part, path: Array<[number, number]>): Part => {
    const [xs, ys] = [path.map(p => p[0]), path.map(p => p[1])];
    const [l, r, b, t2] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const [mx, my] = [(l + r) / 2, (b + t2) / 2];
    return {...part, at: add(add(part.at, part.axes[0], mx), part.axes[1], my), size: [Math.max(1, r - l), Math.max(1, t2 - b), part.size[2]], path: path.map(([x, y]) => [x - mx, y - my])};
};
/** 挪轮廓上的一个点。 */
export const dragPoint = (session: SolidSession, i: number): Gesture | null => {
    const {part, state: {sel}} = session;
    if (!part?.path) {
        return null;
    }
    const base = session.parts;
    const aim = aimOf(session, sel.flip);
    const top = local(part, [0, 0, part.size[2]]);
    let next = base;
    return {
        move: (x, y, keys) => {
            const p = aim.onPlane(x, y, top, part.axes[2]);
            if (!p || !part.path) {
                return;
            }
            const at = snapped(session, p, {at: top, axes: part.axes, host: null}, keys).p;
            const spot: [number, number] = [dot(sub(at, top), part.axes[0]), dot(sub(at, top), part.axes[1])];
            const moved = centred(part, part.path.map((old, k) => (k === i ? spot : old)));
            next = base.map(one => (one.id === part.id ? moved : one));
            session.preview(next);
        },
        up: () => session.commit(next, CLEAR), cancel: () => undefined
    };
};

// ---- 开洞：在墙上拖出多大，门窗就多大

/** 从面上这一点往里，多厚就穿出去了。 */
const thickAt = (session: SolidSession, body: string, {p, n, flip}: Hit): number => {
    const own = withCuts(session.parts, [body]);
    // 找的是背对着的面，翻过来就能照平常的办法找
    const back = session.still.polys.filter(poly => own.has(poly.part) && poly.flip === flip)
        .map(poly => ({...poly, n: scaled(poly.n, -1), w: -poly.w, v: [...poly.v].reverse()}));
    const way = scaled(n, -1);
    return (pick(back, add(p, way, 0.02), way)?.t ?? 20) + 0.02;
};
const drawHole = (session: SolidSession, x0: number, y0: number): Gesture | null => {
    const plane = planeAt(session, x0, y0, false);
    const hit = plane?.host;
    const host = hit && session.still.placed.get(hit.part);
    const body = host && session.parts.find(({id}) => id === (host.cut ?? host.id));
    if (!plane || !hit || !body || !isCarvable(body.kind)) {
        session.set({hint: t(HOLE_HINT)});
        return null;
    }
    const [right, up, normal] = plane.axes;
    const start = snapped(session, plane.p, plane).p;
    const thick = thickAt(session, body.id, hit);
    // 薄墙直接穿过去，实心的先凹进去一块，之后可以拉深
    const thin = thick < 14 || session.parts.some(({cut, wall}) => cut === body.id && wall !== undefined);
    const deep = thin ? thick + 1 : Math.max(2, round(Math.min(12, thick * 0.3), 2));
    const make = (at: V3, w: number, h: number): Part => {
        const part = makePart(session.state.hole, t('洞'), {
            cut: body.id, colour: INSIDE, at, axes: [right, scaled(up, -1), scaled(normal, -1)], size: [w, h, deep], mirror: twinOf(session, plane, at, w)
        });
        return hit.flip ? unflipped(part) : part;
    };
    let part = make(start, 14, 14);
    let moved = false;
    return {
        move: (x, y, keys) => {
            const raw = session.lens.onPlane(x, y, plane.at, normal);
            if (!raw || (!moved && Math.hypot(x - x0, y - y0) < 4)) {
                return;
            }
            moved = true;
            const {p, lines} = snapped(session, raw, plane, keys);
            let [a, b] = [dot(sub(p, start), right), dot(sub(p, start), up)];
            if (keys.shiftKey) {
                const side = Math.max(Math.abs(a), Math.abs(b));
                [a, b] = [side * (a < 0 ? -1 : 1), side * (b < 0 ? -1 : 1)];
            }
            part = make(add(add(start, right, a / 2), up, b / 2), Math.max(1, Math.abs(a)), Math.max(1, Math.abs(b)));
            session.preview([...session.parts, part]);
            session.set({guides: lines, note: {x, y, text: `${show(Math.abs(a))} × ${show(Math.abs(b))}`}});
        },
        // 开着洞接着开下一个：窗户多半不止一扇
        up: () => session.commit([...session.parts, {...part, name: freshName(session.parts, part.name)}], {...CLEAR, sel: {...NONE, ids: [part.id], flip: hit.flip}}),
        cancel: () => undefined
    };
};

// ---- 掏空

const drawHollow = (session: SolidSession, x0: number, y0: number): Gesture | null => {
    const hit = session.hit(x0, y0);
    const body = hit && session.still.placed.get(hit.part);
    if (!hit || !body || !canHollow(body, hit.face)) {
        session.set({hint: t('选一个平面往里拖，比如圆柱的顶面、方块的正面、屋顶的山墙')});
        return null;
    }
    const [normal, at] = hit.flip ? [flipX(hit.n), flipX(hit.p)] : [hit.n, hit.p];
    const aim = aimOf(session, hit.flip);
    const {deep} = spanOf(body, hit.face);
    const wall = wallFor(body, hit.face);
    const start = aim.onLine(x0, y0, at, normal);
    let part = makePart(body.kind, t('掏空'), {cut: body.id, wall, on: hit.face, size: [1, 1, Math.max(1, deep - wall)], colour: INSIDE});
    let moved = false;
    return {
        move: (x, y, keys) => {
            moved = moved || Math.hypot(x - x0, y - y0) > 4;
            if (!moved) {
                return;
            }
            const free = Math.max(1, round(start - aim.onLine(x, y, at, normal), stepOf(session, keys)));
            const through = free > deep - (wall / 2);
            const depth = through ? deep + 1 : Math.abs(free - (deep - wall)) < 3 ? deep - wall : free;
            part = {...part, size: [1, 1, depth]};
            session.preview([...session.parts, part]);
            session.set({note: {x, y, text: through ? t('挖穿') : t('深 {deep}，壁厚 {wall}', {deep: show(depth), wall: show(wall)})}});
        },
        up: () => session.commit([...session.parts, part], {...CLEAR, tool: session.state.again ? 'hollow' : 'select', sel: {...NONE, ids: [part.id], flip: hit.flip}}),
        cancel: () => undefined
    };
};

// ---- 选中以后：挪、拉、抬、转

/** 掏空的坑跟着外形走，动它就是动外形。 */
const moversOf = (session: SolidSession): string[] => [...new Set(session.state.sel.ids.map(id => {
    const part = session.parts.find(one => one.id === id);
    return part?.wall !== undefined && part.cut ? part.cut : id;
}))];

/** 选中的沿 axes 这几个方向挪。free 是鼠标此刻该挪多少，还没挪远时是 null。 */
const slide = (session: SolidSession, axes: V3[], free: (x: number, y: number) => V3 | null, note?: (by: V3, keys: Keys) => string): Gesture => {
    const base = session.parts;
    const movers = moversOf(session);
    const all = withCuts(base, movers);
    const own = session.still.polys.filter(({part, flip}) => movers.includes(part) && !flip);
    const middle = boxOf(own);
    const centre: V3 = middle ? scaled(add(middle.min, middle.max), 0.5) : [0, 0, 0];
    const twin = base.some(({id, mirror}) => mirror && movers.includes(id));
    /** 自己在每个方向上从哪到哪，和别人的哪里能对上。左右方向上还有正中。 */
    const lanes = axes.map(axis => {
        const spans = spansAlong(own, axis, () => true);
        const marks = marksAlong(session, axis, all);
        return {
            axis, min: Math.min(...spans.map(({min}) => min)), max: Math.max(...spans.map(({max}) => max)),
            edges: marks.edges, middles: Math.abs(axis[0]) > 0.9 && !twin ? [0, ...marks.middles] : marks.middles
        };
    });
    let next = base;
    return {
        move: (x, y, keys) => {
            const to = free(x, y);
            if (!to) {
                return;
            }
            const near = nearOf(session, keys);
            let by: V3 = [0, 0, 0];
            const snaps = lanes.map(({axis, min, max, edges, middles}) => {
                const go = dot(to, axis);
                const [edge, half] = [magnet([min + go, max + go], edges, near), magnet([((min + max) / 2) + go], middles, near)];
                const got = edge && half ? (Math.abs(edge.by) <= Math.abs(half.by) ? edge : half) : edge ?? half;
                by = add(by, axis, got ? go + got.by : round(go, stepOf(session, keys)));
                return got;
            });
            const at = add(centre, by);
            const guides = snaps.flatMap((got, i) => {
                if (!got) {
                    return [];
                }
                // 对齐线画在同一个平面里、和这个方向垂直的那边
                const {axis} = lanes[i];
                const across = lanes.find((_, k) => k !== i)?.axis ?? (Math.abs(axis[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1]);
                return [guideAt(add(at, axis, got.at - dot(at, axis)), across)];
            });
            next = carry(base, movers, q => add(q, by));
            session.preview(next);
            session.set({guides, ...(note ? {note: {x, y, text: note(by, keys)}} : {})});
        },
        up: () => session.commit(next, CLEAR), cancel: () => undefined
    };
};

const beginMove = (session: SolidSession, x0: number, y0: number, hit: Hit): Gesture => {
    const own = session.parts.find(({id}) => id === hit.part);
    const lead = session.still.placed.get(own?.wall !== undefined && own.cut ? own.cut : hit.part) as Part;
    const aim = aimOf(session, hit.flip);
    const grab = hit.flip ? flipX(hit.p) : hit.p;
    // 挂在墙上的沿墙挪；歪着放的、几个一起挪的，贴着地面挪
    const square = Math.max(...lead.axes[2].map(Math.abs)) > 0.98 && moversOf(session).length === 1;
    const [right, up, normal] = square ? lead.axes : GROUND;
    let moved = false;
    return slide(session, [right, up], (x, y) => {
        moved = moved || Math.hypot(x - x0, y - y0) >= 4;
        const p = moved ? aim.onPlane(x, y, grab, normal) : null;
        return p && sub(p, grab);
    });
};

/** 移动手柄摆在选中的这些的正中。half 是盒子在三个方向上的一半多大。 */
export const gizmoAt = (session: SolidSession): {at: V3; half: V3} | null => {
    const {scene, state: {sel}} = session;
    const movers = moversOf(session);
    const box = boxOf(scene.polys.filter(({part, flip}) => movers.includes(part) && !flip)) ?? boxOf([...scene.placed.values()].filter(({id}) => movers.includes(id)).map(boxed));
    if (!box || sel.ids.length === 0) {
        return null;
    }
    return {at: scaled(add(box.min, box.max), 0.5), half: scaled(sub(box.max, box.min), 0.5)};
};
/** 挖出来的坑自己没有面，按大小算出八个角。 */
const boxed = (part: Part): Poly => {
    const [a, b, h] = [part.size[0] / 2, part.size[1] / 2, part.size[2]];
    const corners = [-a, a].flatMap(x => [-b, b].flatMap(y => [0, h].map((z): V3 => [x, y, z])));
    return {v: corners.map(p => ({p: local(part, p), n: [0, 0, 1], u: 0, v: 0})), n: [0, 0, 1], w: 0, part: part.id, face: '', flip: false};
};

const SIDE: Array<{axis: V3; name: string}> = [{axis: [1, 0, 0], name: tm('左右')}, {axis: [0, 1, 0], name: tm('前后')}, {axis: [0, 0, 1], name: tm('上下', '方向')}];
/** 拖移动手柄。which 是能动的方向（0 左右、1 前后、2 上下）：一个是箭头，两个是平面方块，三个是中间那个，跟着鼠标走。 */
export const dragGizmo = (session: SolidSession, which: number[], x0: number, y0: number): Gesture | null => {
    const spot = gizmoAt(session);
    if (!spot) {
        return null;
    }
    const {flip} = session.state.sel;
    const aim = aimOf(session, flip);
    const axes = which.map(i => SIDE[i].axis);
    const low = spot.at[2] - spot.half[2];
    const note = (by: V3): string => (which.length === 1 && which[0] === 2 ? t('离地 {n}', {n: show(low + by[2])}) :
        which.map(i => `${t(SIDE[i].name)} ${show(by[i] * (i === 0 && flip ? -1 : 1))}`).join('  '));
    if (which.length === 1) {
        const start = aim.onLine(x0, y0, spot.at, axes[0]);
        return slide(session, axes, (x, y) => scaled(axes[0], aim.onLine(x, y, spot.at, axes[0]) - start), note);
    }
    const {forward} = session.lens;
    const normal = which.length === 2 ? SIDE[3 - which[0] - which[1]].axis : flip ? flipX(forward) : forward;
    const start = aim.onPlane(x0, y0, spot.at, normal);
    return start && slide(session, axes, (x, y) => {
        const p = aim.onPlane(x, y, spot.at, normal);
        return p && sub(p, start);
    }, note);
};

/** 旋转手柄的三个圈：绕哪根轴，圈上的两个方向（顺着它转是正的）。 */
export const RINGS: Array<{axis: V3; u: V3; v: V3}> = [
    {axis: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1]}, {axis: [0, 1, 0], u: [0, 0, 1], v: [1, 0, 0]}, {axis: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0]}
];
/** 圈上 angle 那里的一点。 */
export const ringAt = (at: V3, {u, v}: {u: V3; v: V3}, r: number, angle: number): V3 => add(add(at, u, Math.cos(angle) * r), v, Math.sin(angle) * r);
/** 拖一个圈，绕那根轴转。r 是圈画得多大。 */
export const dragRing = (session: SolidSession, which: number, r: number, x0: number, y0: number): Gesture | null => {
    const spot = gizmoAt(session);
    if (!spot) {
        return null;
    }
    const {flip} = session.state.sel;
    const {lens} = session;
    const aim = aimOf(session, flip);
    const ring = RINGS[which];
    const {axis, u, v} = ring;
    const base = session.parts;
    const movers = moversOf(session);
    const all = withCuts(base, movers);
    const points = session.still.polys.filter(({part, flip: other}) => all.has(part) && !other).flatMap(poly => poly.v.map(({p}) => p));
    const floor = spot.at[2] - spot.half[2];
    // 本来放得稳的，歪倒以后还贴着原来那个高度
    const rests = which !== 2 && Math.abs(dropOf(base, session.still.polys, movers)?.gap ?? 1) < 0.05;
    const angleOf = (x: number, y: number): number | null => {
        const p = aim.onPlane(x, y, spot.at, axis);
        return p && Math.atan2(dot(sub(p, spot.at), v), dot(sub(p, spot.at), u));
    };
    const screen = (angle: number): [number, number] => {
        const p = ringAt(spot.at, ring, r, angle);
        return lens.project(flip ? flipX(p) : p);
    };
    // 圈几乎侧对着人时角度算不准，改成沿着圈的方向拖多远转多少
    const edgeOn = Math.abs(dot(lens.forward, axis)) < 0.3;
    const near = Array.from({length: 72}, (_, i) => (i * Math.PI) / 36).reduce((best, a) => {
        const [x, y] = screen(a);
        const far = Math.hypot(x - x0, y - y0);
        return far < best.far ? {a, far} : best;
    }, {a: 0, far: Infinity}).a;
    const [p0, p1] = [screen(near - 0.05), screen(near + 0.05)];
    const along = [p1[0] - p0[0], p1[1] - p0[1]];
    let last = angleOf(x0, y0);
    let turned = 0;
    let next = base;
    return {
        move: (x, y, keys) => {
            if (edgeOn) {
                turned = (((x - x0) * along[0]) + ((y - y0) * along[1])) / Math.max(1e-6, (along[0] ** 2) + (along[1] ** 2)) * 0.1;
            } else {
                const now = angleOf(x, y);
                if (now !== null && last !== null) {
                    turned += Math.atan2(Math.sin(now - last), Math.cos(now - last));
                }
                last = now ?? last;
            }
            const degrees = round((turned * 180) / Math.PI, keys.altKey ? 1 : 15);
            const turn = spin(axis, (degrees * Math.PI) / 180);
            const move = (p: V3): V3 => add(spot.at, turn(sub(p, spot.at)));
            const sink = rests ? floor - points.reduce((low, p) => Math.min(low, move(p)[2]), Infinity) : 0;
            next = degrees === 0 ? base : carry(base, movers, p => add(move(p), [0, 0, sink]).map(n => Math.round(n * 1e4) / 1e4) as V3, turn);
            session.preview(next);
            const spokes = [near, near + ((degrees * Math.PI) / 180)].map(a => [spot.at, ringAt(spot.at, ring, r, a)].map(p => (flip ? flipX(p) : p)));
            session.set({guides: spokes, note: {x, y, text: `${degrees}°`}});
        },
        up: () => session.commit(next, CLEAR), cancel: () => undefined
    };
};
/** 改大小手柄正中的方块：往右上拖整个变大，往左下变小。底面正中不动。 */
export const dragZoom = (session: SolidSession, x0: number, y0: number): Gesture | null => {
    const spot = gizmoAt(session);
    if (!spot) {
        return null;
    }
    const base = session.parts;
    const movers = moversOf(session);
    const pivot: V3 = [spot.at[0], spot.at[1], spot.at[2] - spot.half[2]];
    let next = base;
    return {
        move: (x, y, keys) => {
            const k = between(round(Math.exp(((x - x0) - (y - y0)) / 150), session.state.snap && !keys.altKey ? 0.05 : 0.01), 0.05, 20);
            next = k === 1 ? base : zoomed(base, movers, pivot, k);
            session.preview(next);
            session.set({note: {x, y, text: `${Math.round(k * 100)}%`}});
        },
        up: () => session.commit(next, CLEAR), cancel: () => undefined
    };
};

/** 六面上的圆点在形体自己坐标的哪里。 */
export const handleAt = (part: Part, dir: number, side: number): V3 => {
    const [, , h] = part.size;
    if (dir === 2) {
        return local(part, [0, 0, h]);
    }
    const p: V3 = [0, 0, part.wall !== undefined || part.kind === 'prism' ? 0 : h / 2];
    p[dir] = (side * part.size[dir] * (part.wall === undefined && part.taper !== 1 && (part.kind === 'cylinder' || part.kind === 'box') ? 1 + part.taper : part.kind === 'cone' ? 1 : 2)) / 4;
    return local(part, p);
};
export const dragHandle = (session: SolidSession, dir: number, side: number, x0: number, y0: number): Gesture | null => {
    const {part, state: {sel, mirror}} = session;
    if (!part) {
        return null;
    }
    const base = session.parts;
    const aim = aimOf(session, sel.flip);
    const axis = part.axes[dir];
    const from = handleAt(part, dir, side);
    const start = aim.onLine(x0, y0, from, axis);
    const middle = mirror && dir === 0 && Math.abs(part.axes[0][0]) > 0.9 && Math.abs(part.at[0]) < 0.01;
    const marks = marksAlong(session, axis, withCuts(base, [part.id, ...(part.cut ? [part.cut] : [])])).edges;
    let next = base;
    return {
        move: (x, y, keys) => {
            const go = aim.onLine(x, y, from, axis) - start;
            const edge = dot(from, axis);
            const same = part.wall === undefined ? magnet([edge + go], marks, nearOf(session, keys)) : null;
            const by = same ? round((same.at - edge) * side, 0.1) : round(go * side, stepOf(session, keys));
            next = stretch(base, part.id, dir, side, by, {even: middle || keys.shiftKey, one: keys.shiftKey});
            const now = next.find(({id}) => id === part.id) as Part;
            session.preview(next);
            const spot = add(from, axis, by * side);
            session.set({guides: same ? [guideAt(spot, part.axes[(dir + 1) % 3]), guideAt(spot, part.axes[(dir + 2) % 3])] : [], note: {x, y, text: now.wall !== undefined && dir < 2 ? t('壁厚 {n}', {n: show(now.wall)}) :
                now.cut && dir === 2 ? t('深 {n}', {n: show(now.size[2])}) : now.size.map(show).join(' × ')}});
        },
        up: () => session.commit(next, CLEAR), cancel: () => undefined
    };
};
// ---- 贴图

/** 平铺的图可能比面还大，手柄缩到面里，始终够得着。 */
export const heldLayer = (session: SolidSession, layer: Layer, surf: Surf): Layer => {
    const picture = session.pictures.get(layer.costume);
    if (!layer.repeat || !picture) {
        return layer;
    }
    const fit = (k: number, size: number, most: number): number => Math.sign(k) * Math.min(Math.abs(k), most / size);
    return {
        ...layer, x: between(layer.x, -surf.W / 4, surf.W / 4), y: between(layer.y, -surf.H / 4, surf.H / 4),
        sx: fit(layer.sx, picture.width, surf.W * (surf.curved ? 0.3 : 0.8)), sy: fit(layer.sy, picture.height, surf.H * 0.8)
    };
};
/** 贴图手柄：展平图上的四个角、上边的中点、旋转的那个点。 */
export const layerHandles = (session: SolidSession, layer: Layer, surf: Surf): {corners: Array<[number, number]>; middle: [number, number]; turn: [number, number]} | null => {
    const picture = session.pictures.get(layer.costume);
    if (!picture) {
        return null;
    }
    const held = heldLayer(session, layer, surf);
    const corners = cornersOf(held, picture, surf);
    const middle: [number, number] = [(corners[0][0] + corners[1][0]) / 2, (corners[0][1] + corners[1][1]) / 2];
    const [du, dv] = [middle[0] - (surf.W / 2) - held.x, middle[1] - (surf.H / 2) - held.y];
    const out = 22 / session.lens.scale / (Math.hypot(du, dv) || 1);
    return {corners, middle, turn: [middle[0] + (du * out), middle[1] + (dv * out)]};
};
/** 鼠标指着这个面展平图上的哪里。平的面可以指到外面去。 */
const flatAt = (session: SolidSession, x: number, y: number, {ids: [id], face, flip}: Sel): [number, number] | null => {
    const hit = session.hit(x, y, session.still, poly => poly.part === id && poly.face === face && poly.flip === flip);
    if (hit) {
        return [hit.u, hit.v];
    }
    const part = session.still.placed.get(id);
    const surf = session.still.surfs(id)[face ?? ''];
    if (!part || !surf || surf.curved) {
        return null;
    }
    const at = local(part, surf.at(0, 0));
    const [right, down] = [sub(local(part, surf.at(1, 0)), at), sub(local(part, surf.at(0, 1)), at)];
    const p = aimOf(session, flip).onPlane(x, y, at, cross(right, down));
    return p && [dot(sub(p, at), right), dot(sub(p, at), down)];
};
export const dragLayer = (session: SolidSession, x0: number, y0: number, how: 'move' | 'scale' | 'turn'): Gesture | null => {
    const {sel} = session.state;
    const {layer} = session;
    const [id] = sel.ids;
    const surf = sel.face ? session.still.surfs(id)[sel.face] : null;
    if (!layer || !surf || !sel.face || surf.mapped) {
        return null;
    }
    const {face} = sel;
    const base = session.parts;
    const held = heldLayer(session, layer, surf);
    const centre = [(surf.W / 2) + held.x, (surf.H / 2) + held.y];
    const from = flatAt(session, x0, y0, sel) ?? centre;
    let next = base;
    return {
        move: (x, y, keys) => {
            const p = flatAt(session, x, y, sel);
            if (!p) {
                return;
            }
            const [du, dv] = [p[0] - centre[0], p[1] - centre[1]];
            const [fu, fv] = [from[0] - centre[0], from[1] - centre[1]];
            let to: Layer;
            let text: string;
            if (how === 'move') {
                let [mx, my] = [layer.x + p[0] - from[0], layer.y + p[1] - from[1]];
                if (surf.curved && Math.abs(p[0] - from[0]) > surf.W / 2) {
                    mx -= Math.sign(p[0] - from[0]) * surf.W;
                }
                if (session.state.snap && !keys.altKey) {
                    mx = Math.abs(mx) < 1.6 ? 0 : mx;
                    my = Math.abs(my) < 1.6 ? 0 : my;
                }
                to = {...layer, x: mx, y: my};
                text = `${show(mx)}, ${show(-my)}`;
            } else if (how === 'scale') {
                const k = Math.max(0.02, Math.hypot(du, dv) / Math.max(0.5, Math.hypot(fu, fv)));
                to = {...layer, sx: layer.sx * k, sy: layer.sy * k};
                text = `${Math.round(Math.abs(to.sx) * 100)}%`;
            } else {
                const turned = layer.r + (((Math.atan2(dv, du) - Math.atan2(fv, fu)) * 180) / Math.PI);
                to = {...layer, r: keys.altKey ? round(turned, 0.1) : round(turned, 15)};
                text = `${Math.round(((to.r % 360) + 360) % 360)}°`;
            }
            next = setLayer(base, id, face, sel.layer, () => to);
            session.preview(next);
            session.set({note: {x, y, text}});
        },
        up: () => session.commit(next, CLEAR), cancel: () => undefined
    };
};

/** 试光的灯：在正对镜头的平面上拖。 */
export const dragLamp = (session: SolidSession): Gesture | null => {
    const {lamp} = session.state;
    return lamp && {
        move: (x, y) => {
            const p = session.lens.onPlane(x, y, lamp, session.lens.forward);
            if (p) {
                session.set({lamp: p});
            }
        },
        up: () => undefined, cancel: () => undefined
    };
};

// ---- 镜头

const orbit = (session: SolidSession, x0: number, y0: number, pan: boolean): Gesture => {
    const {state: {eye}, lens} = session;
    return {
        move: (x, y) => session.set({eye: pan ?
            {...eye, target: add(add(eye.target, lens.right, -(x - x0) / lens.scale), lens.up, (y - y0) / lens.scale)} :
            {...eye, flat: false, yaw: eye.yaw - ((x - x0) * 0.007), pitch: between(eye.pitch + ((y - y0) * 0.006), -0.1, 1.55)}}),
        up: () => undefined, cancel: () => undefined
    };
};

/** 在画面上按下。button 不是左键的转镜头，中键或按住 Shift 平移。 */
export const press = (session: SolidSession, x: number, y: number, {button, ctrlKey, ...keys}: Keys & {button: number; ctrlKey: boolean}, readOnly: boolean): Gesture | null => {
    if (button) {
        return orbit(session, x, y, button === 1 || keys.shiftKey);
    }
    const {tool, sel, colour} = session.state;
    if (readOnly) {
        return orbit(session, x, y, false);
    }
    if (tool === 'outline') {
        return drawOutline(session, x, y, keys);
    }
    if (isShapeTool(tool)) {
        return drawShape(session, tool, x, y, keys);
    }
    if (tool === 'hollow') {
        return drawHollow(session, x, y);
    }
    if (tool === 'hole') {
        return drawHole(session, x, y);
    }
    if (tool === 'voxel') {
        return startCubes(session, x, y, {...keys, ctrlKey}) ?? orbit(session, x, y, false);
    }
    const hit = session.hit(x, y);
    if (!hit) {
        if (!ctrlKey && !keys.shiftKey) {
            session.set({sel: NONE, inside: null});
        }
        return orbit(session, x, y, false);
    }
    if (tool === 'fill') {
        const names = keys.shiftKey ? Object.keys(session.scene.surfs(hit.part)) : [hit.face];
        session.commit(setFaces(session.parts, hit.part, names, () => ({colour})));
        return null;
    }
    if (tool === 'skin') {
        const face = session.scene.placed.get(hit.part)?.faces[hit.face];
        const layer = layerAt(face, session.pictures, session.scene.surfs(hit.part)[hit.face], hit.u, hit.v);
        session.select({ids: [hit.part], face: hit.face, flip: hit.flip, layer: Math.max(0, layer)});
        return dragLayer(session, x, y, 'move');
    }
    if (ctrlKey || keys.shiftKey) {
        const {ids: own} = wholeOf(session.parts, hit.part, session.state.inside);
        session.select({ids: sel.ids.includes(own[0]) ? sel.ids.filter(id => !own.includes(id)) : [...sel.ids, ...own], flip: hit.flip});
        return null;
    }
    // 点在已经一起选中的某一个上：不散开，接着拖一群
    session.pickPart(hit.part, {face: hit.face, flip: hit.flip});
    return beginMove(session, x, y, hit);
};

export const HINTS: Partial<Record<Tool, string>> = {
    hollow: tm('按住一个平面往里拖，四周自动留一圈壁'),
    hole: HOLE_HINT,
    fill: tm('点一个面填色，按住 Shift 填整个形体'),
    skin: tm('点一个面，再从右边选材质；造型条和资源库里的图也能直接拖上来'),
    outline: tm('一点一点画出外形，点回起点闭合'),
    voxel: tm('按住 Ctrl 擦除，Alt 吸色，Shift 锁定在这一层；右键拖动转视角')
};
