import {makePart, round} from '../model/edit';
import {GROUND, Part, Poly, Scene, V3, add, cross, dot, flipX, isRound, pick, scaled, sub, unit} from '../model/geometry';
import {
    Cubes, Frame, Hit, Mirror, Sculpt, Write, at, bareAt, both, cast, colourAt, cubesOf, faceOf, fits, frameOf, isEmpty, middleOf, pull, sameColour, toCells, toWorld, turnCells
} from '../model/voxel';
import {kindName} from './gestures';
import {CubeTool, Gesture, Keys, Mark, NONE, SolidSession} from './session';
import {t} from '@/i18n';

/**
 * 搭方块的一笔。规矩只有一条：方块落在鼠标指着的那个面上，动手之前看得见它会落在哪。
 *
 * 指着哪里，按画面上最靠前的那个面算：方块、别的形体、地面都算，挡在后面的不会被碰到。画笔每到一处都重新看指着什么，
 * 看的是这一笔开始之前的样子，所以来回涂只加一层，也不会跑到模型外面的半空里。想在空中接着画，按住 Shift 锁定平面。
 */

/** 正在搭哪一个：part 是 null 时还没有，第一笔放下去才有。others 是画面上别的面，会挡住，也能往上放。 */
interface Work {part: Part | null; frame: Frame; cubes: Cubes; mirror: Mirror; flip: boolean; others: Poly[]; /** 地面在第几格，斜着摆的、对不齐的没有。 */ floor: number | null}
/** loose：这个面和模型的格子对不齐，硬放会悬空或者陷进去。 */
interface Aim extends Hit {on: 'cubes' | 'other' | 'ground'; loose?: boolean}
const even = (n: number): boolean => Math.abs(n - Math.round(n)) < 0.02;
const EMPTY: Cubes = {at: [0, 0, 0], size: [0, 0, 0], cells: new Uint16Array(0), palette: []};
/** 平面快要和视线平行时，鼠标动一点就是几十格，不算数。 */
const GRAZING = 0.09;

const known = new WeakMap<Part, {frame: Frame; cubes: Cubes}>();
const read = (part: Part): {frame: Frame; cubes: Cubes} => {
    let got = known.get(part);
    if (!got) {
        const frame = frameOf(part);
        got = {frame, cubes: cubesOf(part, frame)};
        known.set(part, got);
    }
    return got;
};
let lastOthers: {scene: Scene; id: string | null; flip: boolean; polys: Poly[]} | null = null;
const othersOf = (scene: Scene, id: string | null, flip: boolean): Poly[] => {
    if (!lastOthers || lastOthers.scene !== scene || lastOthers.id !== id || lastOthers.flip !== flip) {
        lastOthers = {scene, id, flip, polys: scene.polys.filter(poly => poly.part !== id || poly.flip !== flip)};
    }
    return lastOthers.polys;
};

/** 左右对称：模型摆正了的按造型的中线，斜着的按它自己的中线。 */
const mirrorOf = (session: SolidSession, {at: corner, axes, cell}: Frame, cubes: Cubes): Mirror => {
    if (!session.state.mirror) {
        return [null, null];
    }
    const sum = (-corner[0] * 2 * Math.sign(axes[0][0])) / cell;
    return [Math.abs(axes[0][0]) > 0.999 && Math.abs(sum - Math.round(sum)) < 0.01 ? Math.round(sum) : isEmpty(cubes) ? null : middleOf(cubes, 0), null];
};
const made = (session: SolidSession, part: Part | null, frame: Frame, cubes: Cubes, flip: boolean): Work => ({
    part, frame, cubes, flip, mirror: mirrorOf(session, frame, cubes), others: othersOf(session.still, part?.id ?? null, flip),
    floor: frame.axes[2][2] > 0.999 && even(frame.at[2] / frame.cell) ? Math.round(-frame.at[2] / frame.cell) : null
});
const workOn = (session: SolidSession, part: Part, flip: boolean): Work => {
    const {frame, cubes} = read(part);
    return made(session, part, frame, cubes, flip);
};

const rayOf = (session: SolidSession, {frame, flip}: Work, x: number, y: number): {from: V3; way: V3} => {
    const {from, way} = session.lens.ray(x, y);
    return {from: toCells(frame, flip ? flipX(from) : from), way: turnCells(frame, flip ? flipX(way) : way)};
};
const mainAxis = (v: V3): number => [0, 1, 2].reduce((best, k) => (Math.abs(v[k]) > Math.abs(v[best]) ? k : best), 0);
const planeOf = ({cell, normal}: Hit): [number, number] => {
    const axis = mainAxis(normal);
    return [axis, cell[axis] + (normal[axis] > 0 ? 1 : 0)];
};
const next = ({cell, normal}: Hit): V3 => add(cell, normal);

/** 鼠标指着什么：最靠前的那个面。cell + normal 就是要放的那一格。只有放置才能指着别的形体和地面。 */
const aim = (session: SolidSession, work: Work, x: number, y: number, tool: CubeTool): Aim | null => {
    const {cubes, frame, floor, flip} = work;
    const {from, way} = rayOf(session, work, x, y);
    const own = cast(cubes, from, way);
    let near = Infinity;
    let best: Aim | null = null;
    if (own) {
        const [axis, plane] = planeOf(own);
        near = (plane - from[axis]) / way[axis];
        best = {...own, on: 'cubes'};
    }
    const ray = session.lens.ray(x, y);
    const other = pick(work.others, ray.from, ray.way);
    if (other && other.t < near - 1e-6) {
        if (tool !== 'add') {
            return null;
        }
        near = other.t;
        const [p, n] = flip ? [flipX(other.p), flipX(other.n)] : [other.p, other.n];
        const turned = turnCells(frame, n);
        const axis = mainAxis(turned);
        const normal: V3 = [0, 0, 0];
        normal[axis] = Math.sign(turned[axis]);
        const spot = toCells(frame, p);
        // 圆的面本来就对不齐，陷进去一点看着是贴着的；平的面要正好贴上
        const round2 = isRound(session.still.placed.get(other.part)?.kind ?? 'box');
        const loose = !round2 && (Math.abs(turned[axis]) * frame.cell < 0.999 || !even(spot[axis]));
        const out = add(spot, normal, 0.5).map(Math.floor) as V3;
        out[axis] = round2 ? Math.floor(spot[axis] + (normal[axis] * 1e-4)) : Math.round(spot[axis]) + (normal[axis] > 0 ? 0 : -1);
        best = {cell: sub(out, normal), normal, on: 'other', loose};
    }
    if (tool === 'add' && ray.way[2] < 0) {
        // 地面就是 z = 0，不跟着模型的底
        const s = -ray.from[2] / ray.way[2];
        if (s > 0 && s < near - 1e-6) {
            const p = add(from, way, s);
            best = {cell: [Math.floor(p[0]), Math.floor(p[1]), (floor ?? Math.floor(p[2])) - 1], normal: [0, 0, 1], on: 'ground', loose: floor === null};
        }
    }
    return best;
};

/** 在哪个方块模型上搭：指着的那个，选中的那个，格子一样大的那个。都不合适就在指着的面上起一个新的。 */
const workAt = (session: SolidSession, x: number, y: number, tool: CubeTool): Work | null => {
    const {still, state: {sel, cubes: {cell}}} = session;
    const hit = session.hit(x, y, still);
    const over = hit && still.placed.get(hit.part);
    if (hit && over?.kind === 'voxel') {
        const work = workOn(session, over, hit.flip);
        const spot = tool === 'add' ? aim(session, work, x, y, tool) : null;
        if (!spot || (!spot.loose && fits(work.cubes, next(spot)))) {
            return work;
        }
    }
    if (tool !== 'add') {
        return null;
    }
    const models = session.parts.filter(({kind, hidden}) => kind === 'voxel' && !hidden);
    const chosen = models.find(({id}) => sel.ids.length === 1 && sel.ids[0] === id);
    for (const part of [...(chosen ? [chosen] : []), ...models.filter(one => one !== chosen && Math.abs(read(one).frame.cell - cell) < 1e-6).reverse()]) {
        const work = workOn(session, part, part === chosen && sel.flip);
        const spot = aim(session, work, x, y, tool);
        if (spot && !spot.loose && fits(work.cubes, next(spot))) {
            return work;
        }
    }
    const p = hit?.p ?? session.lens.onPlane(x, y, [0, 0, 0], [0, 0, 1]);
    if (!p || Math.hypot(...p) > 4000) {
        return null;
    }
    const axis = hit ? mainAxis(hit.n) : 2;
    if (hit && !isRound(over?.kind ?? 'box') && Math.abs(hit.n[axis]) < 0.9999) {
        // 斜面：顺着它搭，第一块就在鼠标底下
        const right = unit(cross([0, 0, 1], hit.n));
        const up = cross(hit.n, right);
        return made(session, null, {at: add(add(p, right, -cell / 2), up, -cell / 2), axes: [right, up, hit.n], cell}, EMPTY, false);
    }
    // 交点落在中线和整格上，左右对称才对得齐；贴着的那个方向和面对齐
    const corner = p.map((n, i) => (i === axis ? round(n, 0.001) : round(n, cell))) as V3;
    return made(session, null, {at: corner, axes: GROUND, cell}, EMPTY, false);
};

/** 视线落在这个平面的哪里，格子坐标。 */
const onPlane = (session: SolidSession, work: Work, x: number, y: number, axis: number, plane: number): V3 | null => {
    const {from, way} = rayOf(session, work, x, y);
    const s = Math.abs(way[axis]) < GRAZING * Math.hypot(...way) ? -1 : (plane - from[axis]) / way[axis];
    return s > 0 ? add(from, way, s) : null;
};

const flat = (axis: number): [number, number] => (axis === 0 ? [1, 2] : axis === 1 ? [0, 2] : [0, 1]);
const cellOf = (axis: number, depth: number, i: number, j: number): V3 => {
    const [a, b] = flat(axis);
    const cell: V3 = [0, 0, 0];
    cell[axis] = depth;
    cell[a] = i;
    cell[b] = j;
    return cell;
};
const span = (n: number, width: number): [number, number] => [n - Math.floor((width - 1) / 2), n - Math.floor((width - 1) / 2) + width];

// ---- 动手之前的样子

type Block = {low: V3; high: V3};
const twinOf = ({low, high}: Block, sum: number): Block => ({low: [sum - high[0], low[1], low[2]], high: [sum - low[0], high[1], high[2]]});
/** 一块方块朝着镜头的几个面。only 是只要这个朝向的。 */
const facesOf = (session: SolidSession, {frame, flip}: Work, {low, high}: Block, look: Omit<Mark, 'points'>, only: V3 | null = null): Mark[] => {
    const {lens} = session;
    const out: Mark[] = [];
    for (let axis = 0; axis < 3; axis++) {
        for (const side of [-1, 1]) {
            if (only && only[axis] !== side) {
                continue;
            }
            const [a, b] = flat(axis);
            const points = ([[low[a], low[b]], [high[a], low[b]], [high[a], high[b]], [low[a], high[b]]] as const).map(([i, j]) => {
                const p = toWorld(frame, cellOf(axis, side > 0 ? high[axis] : low[axis], i, j));
                return flip ? flipX(p) : p;
            });
            const out3 = scaled(frame.axes[axis], side);
            const n = flip ? flipX(out3) : out3;
            if (only || dot(n, lens.eye.flat ? lens.forward : sub(points[0], lens.from)) < 0) {
                out.push({...look, points});
            }
        }
    }
    return out;
};
/** 一堆格子按行并成长条。 */
const runsOf = (cells: V3[], axis: number): Block[] => {
    const [a, b] = flat(axis);
    const rows = new Map<number, number[]>();
    for (const cell of cells) {
        const row = rows.get(cell[b]) ?? [];
        row.push(cell[a]);
        rows.set(cell[b], row);
    }
    const level = cells[0]?.[axis] ?? 0;
    return [...rows].flatMap(([row, list]) => {
        const out: Array<[number, number]> = [];
        for (const n of list.sort((p, q) => p - q)) {
            const last = out[out.length - 1];
            if (last && last[1] === n) {
                last[1] = n + 1;
            } else {
                out.push([n, n + 1]);
            }
        }
        return out.map(([from, to]) => ({low: cellOf(axis, level, from, row), high: cellOf(axis, level + 1, to, row + 1)}));
    });
};
/** 圆从哪里往外拉：落在一片面的正中附近时就用正中，同心圆不用数格子。 */
const centreOf = (cubes: Cubes, spot: Aim, axis: number): [number, number] => {
    const [a, b] = flat(axis);
    const own: [number, number] = [spot.cell[a] + 0.5, spot.cell[b] + 0.5];
    if (spot.on !== 'cubes') {
        return own;
    }
    const face = faceOf(cubes, spot, true);
    const middle = [a, b].map(k => (face.reduce((n, p) => Math.min(n, p[k]), Infinity) + face.reduce((n, p) => Math.max(n, p[k]), -Infinity) + 1) / 2) as [number, number];
    return Math.hypot(middle[0] - own[0], middle[1] - own[1]) < 1.6 ? middle : own;
};
const toolFor = (session: SolidSession, keys: Keys): CubeTool => {
    const {tool} = session.state.cubes;
    return keys.altKey ? 'pick' : keys.ctrlKey && tool === 'add' ? 'erase' : tool;
};
const draws = (tool: CubeTool): boolean => tool === 'add' || tool === 'erase' || tool === 'paint';

/** 鼠标移动时，先画出这一下会动到哪些方块。 */
export const hoverCubes = (session: SolidSession, x: number, y: number, keys: Keys): void => {
    const {cubes: kit, colour} = session.state;
    const tool = toolFor(session, keys);
    const work = workAt(session, x, y, tool);
    const spot = work && aim(session, work, x, y, tool);
    if (!work || !spot) {
        if (session.state.marks.length > 0) {
            session.set({marks: []});
        }
        return;
    }
    const [axis] = planeOf(spot);
    if (tool === 'pull') {
        session.set({marks: runsOf(faceOf(work.cubes, spot, kit.whole), axis).flatMap(run => facesOf(session, work, run, {look: 'face'}, spot.normal))});
        return;
    }
    const [a, b] = flat(axis);
    const width = draws(tool) && (kit.form === 'dot' || kit.form === 'line') ? kit.width : 1;
    const [[a0, a1], [b0, b1]] = [span(spot.cell[a], width), span(spot.cell[b], width)];
    const level = spot.cell[axis] + (tool === 'add' ? spot.normal[axis] : 0);
    const block: Block = {low: cellOf(axis, level, a0, b0), high: cellOf(axis, level + 1, a1, b1)};
    const looks: Mark['look'] = tool === 'add' ? 'cube' : tool === 'erase' ? 'gone' : 'face';
    const only = tool === 'add' || tool === 'erase' ? null : spot.normal;
    const marks = facesOf(session, work, block, {look: looks, ...(tool === 'add' || tool === 'paint' ? {colour} : {})}, only);
    const [sum] = work.mirror;
    if (sum !== null && draws(tool)) {
        // 对称的那一份也先看见，不然会以为多冒出来一块
        const twin = twinOf(block, sum);
        if (twin.low[0] !== block.low[0]) {
            marks.push(...facesOf(session, work, twin, {look: looks, twin: true, ...(tool === 'add' || tool === 'paint' ? {colour} : {})}, only && ([-only[0], only[1], only[2]] as V3)));
        }
    }
    session.set({marks});
};

/** 按下：开始一笔。没有可以落笔的地方是 null。 */
export const startCubes = (session: SolidSession, x0: number, y0: number, keys: Keys): Gesture | null => {
    const {cubes: kit, colour} = session.state;
    const tool = toolFor(session, keys);
    const work = workAt(session, x0, y0, tool);
    const spot = work && aim(session, work, x0, y0, tool);
    if (!work || !spot) {
        return null;
    }
    const {cubes, frame, mirror, floor} = work;
    const base = work.part ?? makePart('voxel', kindName('voxel'), {axes: frame.axes, colour});
    const sel = {...NONE, ids: [base.id], flip: work.flip};
    const partsWith = (part: Part): Part[] => (work.part ? session.parts.map(one => (one.id === part.id ? part : one)) : [...session.parts, part]);
    const still = {move: () => undefined, up: () => undefined, cancel: () => undefined};
    if (tool === 'pick') {
        session.set({colour: colourAt(cubes, spot.cell) ?? colour, sel});
        return still;
    }
    const sculpt = new Sculpt(cubes, frame, base);
    const [axis, plane] = planeOf(spot);
    const [a, b] = flat(axis);
    const depth = spot.cell[axis] + (tool === 'add' ? spot.normal[axis] : 0);
    /** 起笔在地面以上的，不会钻到地底下。 */
    const low = floor !== null && depth >= floor ? floor : -Infinity;
    const show = (writes: Write[], more: boolean): void => {
        const all = both(writes, mirror).filter(([, , k, to]) => to === null || k >= low);
        if (more ? sculpt.add(all) : sculpt.show(all)) {
            session.preview(sculpt.changed ? partsWith(sculpt.part()) : null);
        }
    };
    const finish = (): void => {
        const also = {note: null, marks: [], hint: null};
        const result = sculpt.changed ? sculpt.done() : null;
        if (!result) {
            session.preview(null);
            session.set(also);
        } else if (result.grid?.some(n => n === 0)) {
            // 擦光了就没有这个形体了
            session.commit(session.parts.filter(({id}) => id !== base.id), {sel: NONE, ...also});
        } else {
            session.commit(partsWith(result), {sel, ...also});
        }
    };
    const cancel = (): undefined => undefined;
    session.set({marks: []});
    if (tool === 'fill') {
        show(sameColour(cubes, spot.cell, kit.everywhere).map((cell): Write => [...cell, colour]), false);
        return {...still, up: finish};
    }
    /** 沿着面的方向量鼠标走了多远，单位是格。 */
    const along = (from: V3, normal: V3) => {
        const start = toWorld(frame, from);
        const way = normal.reduce<V3>((sum, n, k) => add(sum, frame.axes[k], n), [0, 0, 0]);
        return (x: number, y: number): number => session.lens.onLine(x, y, work.flip ? flipX(start) : start, work.flip ? flipX(way) : way) / frame.cell;
    };
    if (tool === 'pull') {
        const face = faceOf(cubes, spot, kit.whole);
        const far = along(spot.cell.map(n => n + 0.5) as V3, spot.normal);
        const start = far(x0, y0);
        return {
            move: (x, y) => {
                const n = Math.max(-127, Math.min(127, Math.round(far(x, y) - start)));
                show(n ? pull(cubes, face, spot.normal, n) : [], false);
                session.set({note: {x, y, text: n > 0 ? `+${n}` : String(n)}});
            }, up: finish, cancel
        };
    }

    /** 放只放空的，擦和涂只管露在外面的。 */
    const put = (into: Write[], cell: V3, normal: V3): void => {
        const there = at(cubes, ...cell) > 0;
        if (tool === 'add' ? !there : there && bareAt(cubes, cell, normal)) {
            into.push([...cell, tool === 'erase' ? null : colour]);
        }
    };
    const dab = (into: Write[], {cell, normal}: Hit): void => {
        const on = mainAxis(normal);
        const [i, j] = flat(on);
        const level = cell[on] + (tool === 'add' ? normal[on] : 0);
        const [[i0, i1], [j0, j1]] = [span(cell[i], kit.width), span(cell[j], kit.width)];
        for (let m = i0; m < i1; m++) {
            for (let n = j0; n < j1; n++) {
                put(into, cellOf(on, level, m, n), normal);
            }
        }
    };
    const {form} = kit;
    if (form === 'dot') {
        let last: [number, number] = [x0, y0];
        let seen = '';
        const move = (x: number, y: number, now: Keys): void => {
            const writes: Write[] = [];
            // 鼠标动得快时中间补上，不断开
            const count = Math.max(1, Math.ceil(Math.hypot(x - last[0], y - last[1]) / 3));
            for (let k = 1; k <= count; k++) {
                const [px, py] = [last[0] + (((x - last[0]) * k) / count), last[1] + (((y - last[1]) * k) / count)];
                let here: Hit | null;
                if (now.shiftKey) {
                    const p = onPlane(session, work, px, py, axis, plane);
                    here = p && {cell: cellOf(axis, spot.cell[axis], Math.floor(p[a]), Math.floor(p[b])), normal: spot.normal};
                } else {
                    const got = aim(session, work, px, py, tool);
                    // 放置时停在起笔的那种地方：从地面起的只放在地面，从顶上起的只放在顶上，滑过边缘不会拐到侧面或地上
                    here = got && !got.loose && (tool !== 'add' || ((got.on === 'ground') === (spot.on === 'ground') && dot(got.normal, spot.normal) > 0)) ? got : null;
                }
                const key = here ? here.cell.concat(here.normal).join() : '';
                if (here && key !== seen) {
                    dab(writes, here);
                }
                seen = key || seen;
            }
            last = [x, y];
            if (writes.length > 0) {
                show(writes, true);
            }
        };
        move(x0, y0, {altKey: false, shiftKey: false});
        return {move, up: finish, cancel};
    }

    // ---- 先拉出一片：直线、矩形、圆、方体的底面

    const centre = form === 'disc' ? centreOf(cubes, spot, axis) : null;
    let area: V3[] = [];
    let size = '';
    const lay = (x: number, y: number): void => {
        const p = onPlane(session, work, x, y, axis, plane);
        if (!p) {
            return;
        }
        const reach = (n: number, from: number): number => Math.max(from - 127, Math.min(from + 127, n));
        const [u, v] = [reach(p[a], spot.cell[a]), reach(p[b], spot.cell[b])];
        const cells: V3[] = [];
        if (centre) {
            const half = Math.abs(centre[0] % 1) === 0.5 ? 0.5 : 0;
            const r = Math.max(half || 1, Math.round(Math.hypot(u - centre[0], v - centre[1]) - half) + half);
            for (let i = Math.floor(centre[0] - r); i <= centre[0] + r; i++) {
                for (let j = Math.floor(centre[1] - r); j <= centre[1] + r; j++) {
                    if (Math.hypot(i + 0.5 - centre[0], j + 0.5 - centre[1]) <= r) {
                        cells.push(cellOf(axis, depth, i, j));
                    }
                }
            }
            size = t('直径 {n}', {n: r * 2});
        } else if (form === 'line') {
            const [i0, j0, i1, j1] = [spot.cell[a], spot.cell[b], Math.floor(u), Math.floor(v)];
            const steps = Math.max(Math.abs(i1 - i0), Math.abs(j1 - j0));
            const once = new Set<string>();
            for (let k = 0; k <= steps; k++) {
                const s = steps ? k / steps : 0;
                const [[m0, m1], [n0, n1]] = [span(Math.round(i0 + ((i1 - i0) * s)), kit.width), span(Math.round(j0 + ((j1 - j0) * s)), kit.width)];
                for (let m = m0; m < m1; m++) {
                    for (let n = n0; n < n1; n++) {
                        if (!once.has(`${m},${n}`)) {
                            once.add(`${m},${n}`);
                            cells.push(cellOf(axis, depth, m, n));
                        }
                    }
                }
            }
            size = String(steps + 1);
        } else {
            const [i0, i1] = [Math.floor(u), spot.cell[a]].sort((p1, q1) => p1 - q1);
            const [j0, j1] = [Math.floor(v), spot.cell[b]].sort((p1, q1) => p1 - q1);
            for (let i = i0; i <= i1; i++) {
                for (let j = j0; j <= j1; j++) {
                    cells.push(cellOf(axis, depth, i, j));
                }
            }
            size = `${i1 - i0 + 1} × ${j1 - j0 + 1}`;
        }
        area = cells;
        const writes: Write[] = [];
        cells.forEach(cell => put(writes, cell, spot.normal));
        show(writes, false);
        session.set({note: {x, y, text: size}});
    };
    lay(x0, y0);
    if (form !== 'box' || tool === 'paint') {
        return {move: lay, up: finish, cancel};
    }
    /** 方体：底面定了，再上下移动定高度，点一下确定。擦的时候是往里挖多深。 */
    const raise = (): Gesture => {
        const way = tool === 'add' ? 1 : -1;
        const far = along(area.reduce((sum, cell) => add(sum, cell), [0, 0, 0] as V3).map(n => (n / area.length) + 0.5) as V3, scaled(spot.normal, way));
        let start: number | null = null;
        let tall = 0;
        session.set({hint: t('上下移动定高度，点一下确定')});
        return {
            move: (x, y) => {
                const now = far(x, y);
                start ??= now;
                const n = Math.max(1, Math.min(128, 1 + Math.round(now - start)));
                if (n !== tall) {
                    tall = n;
                    const writes: Write[] = [];
                    for (let k = 0; k < n; k++) {
                        for (const cell of area) {
                            const one = add(cell, spot.normal, k * way);
                            if ((at(cubes, ...one) > 0) === (tool === 'erase')) {
                                writes.push([...one, tool === 'erase' ? null : colour]);
                            }
                        }
                    }
                    show(writes, false);
                }
                session.set({note: {x, y, text: `${size} × ${n}`}});
            },
            press: () => {
                finish();
                return true;
            },
            settle: finish, cancel
        };
    };
    return {
        move: lay, cancel, up: () => {
            session.gesture = raise();
        }
    };
};

/** 一格换成多大。 */
export const withCell = (part: Part, cell: number): Part => ({...part, size: scaled(part.grid ?? [1, 1, 1], cell)});
/** 搭方块时地面上画哪种格子：和正在搭的那个对齐。 */
export const groundCells = (session: SolidSession): {cell: number; x: number; y: number} => {
    const {part, parts, state: {cubes: {cell}}} = session;
    const model = part?.kind === 'voxel' && !part.raw ? part : parts.find(({kind, hidden}) => kind === 'voxel' && !hidden);
    const frame = model && read(model).frame;
    return frame && frame.axes[0][0] > 0.999 && frame.axes[2][2] > 0.999 ? {cell: frame.cell, x: frame.at[0], y: frame.at[1]} : {cell, x: 0, y: 0};
};
