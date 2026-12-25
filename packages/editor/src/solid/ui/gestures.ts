import {INSIDE, canHollow, carry, cornersOf, layerAt, makePart, round, setFaces, setLayer, spanOf, spin, stretch, wallFor} from '../model/edit';
import {GROUND, Hit, Layer, Part, Surf, V3, add, cross, dot, flipX, isCarvable, isRound, local, scaled, sub, unit} from '../model/geometry';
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

// ---- 拉一个形体：先拖出底面，松手再定高度

/** 底面定了，上下移动定高度，点一下确定。往里推就是挖。 */
const raise = (session: SolidSession, plane: Plane, base: Part): Gesture => {
    const [right, up, normal] = plane.axes;
    const host = plane.host && session.still.placed.get(plane.host.part);
    const body = host && session.parts.find(({id}) => id === (host.cut ?? host.id));
    const hostId = body && isCarvable(body.kind) ? body.id : null;
    const reach = Math.abs(base.at[0]);
    let part = base;
    let start: number | null = null;
    session.set({hint: hostId ? t('往外拉长出来，往里推挖进去；点一下确定') : t('上下移动定高度，点一下确定')});
    return {
        move: (x, y, keys) => {
            const s = session.lens.onLine(x, y, base.at, normal);
            start ??= s;
            const height = round(s - start, stepOf(session, keys));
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
            session.preview([...session.parts, part]);
            session.set({note: {x, y, text}});
        },
        press: () => {
            const whole = part.size[2] < 1 ? {...part, size: [part.size[0], part.size[1], 30] as V3} : part;
            session.commit([...session.parts, whole], {...CLEAR, tool: 'select', sel: {...NONE, ids: [whole.id]}});
            return true;
        },
        cancel: () => undefined
    };
};

const drawShape = (session: SolidSession, kind: Part['kind'], x0: number, y0: number, keys0: Keys): Gesture | null => {
    const plane = planeAt(session, x0, y0, keys0.shiftKey);
    if (!plane) {
        return null;
    }
    const [right, up] = plane.axes;
    const start = snapped(session, plane.p, plane, keys0).p;
    const level = Math.abs(right[0]) > 0.98;
    // 底面跨着中线就不用再来一份
    const twin = (middle: V3, wide: number): true | undefined => (session.state.mirror && Math.abs(middle[0]) > 0.5 && Math.abs(middle[0]) - (level ? wide / 2 : 0) > -0.01) || undefined;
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
            part = {...part, at, size: [a, b, 0.5], mirror: twin(at, a)};
            session.preview([...session.parts, part]);
            session.set({guides: lines, note: {x, y, text: isRound(kind) ? t('直径 {n}', {n: show(a)}) : `${show(a)} × ${show(b)}`}});
        },
        up: () => {
            if (!moved) {
                part = {...part, size: [24, 24, 0.5], mirror: twin(start, 24)};
                session.preview([...session.parts, part]);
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

// ---- 掏空

const drawHollow = (session: SolidSession, x0: number, y0: number): Gesture | null => {
    const hit = session.hit(x0, y0);
    const body = hit && session.still.placed.get(hit.part);
    if (!hit || !body || !canHollow(body, hit.face)) {
        session.set({hint: t('选一个平面往里拖，比如圆柱的顶面、方块的正面')});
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
        up: () => session.commit([...session.parts, part], {...CLEAR, tool: 'select', sel: {...NONE, ids: [part.id], flip: hit.flip}}),
        cancel: () => undefined
    };
};

// ---- 选中以后：挪、拉、抬、转

const beginMove = (session: SolidSession, x0: number, y0: number, hit: Hit): Gesture => {
    const base = session.parts;
    // 掏空的坑跟着外形走，拖它就是拖外形
    const movers = [...new Set(session.state.sel.ids.map(id => {
        const part = base.find(one => one.id === id);
        return part?.wall !== undefined && part.cut ? part.cut : id;
    }))];
    const own = base.find(({id}) => id === hit.part);
    const lead = session.still.placed.get(own?.wall !== undefined && own.cut ? own.cut : hit.part) as Part;
    const aim = aimOf(session, hit.flip);
    const grab = hit.flip ? flipX(hit.p) : hit.p;
    const [right, up, normal] = lead.axes;
    let next = base;
    return {
        move: (x, y, keys) => {
            const p = next === base && Math.hypot(x - x0, y - y0) < 4 ? null : aim.onPlane(x, y, grab, normal);
            if (!p) {
                return;
            }
            const step = stepOf(session, keys);
            const free = sub(p, grab);
            let by = add(scaled(right, round(dot(free, right), step)), up, round(dot(free, up), step));
            const guides: V3[][] = [];
            if (session.state.snap && !keys.altKey && !lead.mirror && Math.abs(normal[0]) < 0.9 && Math.abs(lead.at[0] + by[0]) < 5) {
                by = [-lead.at[0], by[1], by[2]];
                const middle = add(lead.at, by);
                guides.push([add(middle, up, -70), add(middle, up, 70)]);
            }
            next = carry(base, movers, q => add(q, by));
            session.preview(next);
            session.set({guides});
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
    let next = base;
    return {
        move: (x, y, keys) => {
            const by = round((aim.onLine(x, y, from, axis) - start) * side, stepOf(session, keys));
            next = stretch(base, part.id, dir, side, by, {even: middle || keys.shiftKey, one: keys.shiftKey});
            const now = next.find(({id}) => id === part.id) as Part;
            session.preview(next);
            session.set({note: {x, y, text: now.wall !== undefined && dir < 2 ? t('壁厚 {n}', {n: show(now.wall)}) :
                now.cut && dir === 2 ? t('深 {n}', {n: show(now.size[2])}) : now.size.map(show).join(' × ')}});
        },
        up: () => session.commit(next, CLEAR), cancel: () => undefined
    };
};
export const dragLift = (session: SolidSession, x0: number, y0: number): Gesture | null => {
    const {part, state: {sel}} = session;
    if (!part) {
        return null;
    }
    const base = session.parts;
    const aim = aimOf(session, sel.flip);
    const axis = part.axes[2];
    const start = aim.onLine(x0, y0, part.at, axis);
    let next = base;
    return {
        move: (x, y, keys) => {
            const by = round(aim.onLine(x, y, part.at, axis) - start, stepOf(session, keys));
            next = carry(base, sel.ids, p => add(p, axis, by));
            session.preview(next);
            session.set({note: {x, y, text: Math.abs(axis[2]) > 0.9 ? t('离地 {n}', {n: show(part.at[2] + (axis[2] * by))}) : show(by)}});
        },
        up: () => session.commit(next, CLEAR), cancel: () => undefined
    };
};
export const dragTurn = (session: SolidSession, x0: number, y0: number): Gesture | null => {
    const {part, state: {sel}} = session;
    if (!part) {
        return null;
    }
    const base = session.parts;
    const aim = aimOf(session, sel.flip);
    const [right, up, normal] = part.axes;
    const angle = (x: number, y: number): number | null => {
        const p = aim.onPlane(x, y, part.at, normal);
        return p && Math.atan2(dot(sub(p, part.at), up), dot(sub(p, part.at), right));
    };
    const start = angle(x0, y0) ?? 0;
    let next = base;
    return {
        move: (x, y, keys) => {
            const now = angle(x, y);
            if (now === null) {
                return;
            }
            const degrees = round(((now - start) * 180) / Math.PI, keys.altKey ? 1 : 15);
            const turn = spin(normal, (degrees * Math.PI) / 180);
            next = carry(base, sel.ids, p => add(part.at, turn(sub(p, part.at))), turn);
            session.preview(next);
            session.set({note: {x, y, text: `${((degrees % 360) + 360) % 360}°`}});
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
    if (tool === 'voxel') {
        return startCubes(session, x, y, {...keys, ctrlKey}) ?? orbit(session, x, y, false);
    }
    const hit = session.hit(x, y);
    if (!hit) {
        if (!ctrlKey && !keys.shiftKey) {
            session.select({});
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
        const has = sel.ids.includes(hit.part);
        session.select({ids: has ? sel.ids.filter(id => id !== hit.part) : [...sel.ids, hit.part], flip: hit.flip});
        return null;
    }
    // 点在已经一起选中的某一个上：不散开，接着拖一群
    session.select({ids: sel.ids.includes(hit.part) ? sel.ids : [hit.part], face: hit.face, flip: hit.flip});
    return beginMove(session, x, y, hit);
};

export const HINTS: Partial<Record<Tool, string>> = {
    hollow: tm('按住一个平面往里拖，四周自动留一圈壁'),
    fill: tm('点一个面填色，按住 Shift 填整个形体'),
    skin: tm('从造型条把图拖到面上；点已贴图的面，直接拖动、缩放、旋转'),
    outline: tm('一点一点画出外形，点回起点闭合'),
    voxel: tm('按住 Ctrl 擦除，Alt 吸色，Shift 锁定在这一层；右键拖动转视角')
};
