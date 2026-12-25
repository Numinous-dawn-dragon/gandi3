import {MAX_SIDE, VoxelMesh as RawMesh, packVoxels, unpackVoxels} from '@gandi3/render/src/stage/voxels.js';
import {Part, V3 as Vec, add, dot, local, sub} from './geometry';

/**
 * 搭方块：都是纯函数，改一次得到新的一份。
 *
 * 编辑时用格子坐标：开始搭那一刻模型的左前下角是 (0, 0, 0)，以后往哪边长都不变（见 Frame），所以对称面不用跟着换算。
 * 存的时候总是裁到刚好装下。
 */

type Grid = {w: number; d: number; h: number; cells: Uint16Array};
type VoxelMesh = {grid: Grid; touch: (cells: Vec[]) => void};
const VoxelMesh = RawMesh as unknown as new (grid: Grid) => VoxelMesh;

/** 格子坐标怎么摆到空间里。 */
export interface Frame {at: Vec; axes: Part['axes']; cell: number}
export interface Cubes {
    /** 左前下角在格子坐标的哪里。 */
    at: Vec;
    size: Vec;
    cells: Uint16Array;
    palette: string[];
}
/** 往一格里写什么：颜色，或者 null 清空。 */
export type Write = [number, number, number, string | null];

export const frameOf = (part: Part): Frame => ({at: local(part, [-part.size[0] / 2, -part.size[1] / 2, 0]), axes: part.axes, cell: part.size[0] / Math.max(1, part.grid?.[0] ?? 1)});
export const toWorld = ({at: corner, axes, cell}: Frame, p: Vec): Vec => add(add(add(corner, axes[0], p[0] * cell), axes[1], p[1] * cell), axes[2], p[2] * cell);
export const turnCells = ({axes, cell}: Frame, v: Vec): Vec => axes.map(axis => dot(v, axis) / cell) as Vec;
export const toCells = (frame: Frame, p: Vec): Vec => turnCells(frame, sub(p, frame.at));

const read = (part: Part): {w: number; d: number; h: number; cells: Uint16Array; palette: string[]} => {
    const [w, d, h] = part.grid ?? [0, 0, 0];
    return unpackVoxels({w, d, h, cells: part.cells, palette: part.palette} as never) as never;
};
export const cubesOf = (part: Part, frame: Frame): Cubes => {
    const {w, d, h, cells, palette} = read(part);
    return {at: toCells(frame, frameOf(part).at).map(Math.round) as Vec, size: [w, d, h], cells, palette: [...palette]};
};
export const partOf = (cubes: Cubes, frame: Frame, base: Part): Part => {
    const {at: corner, size: [w, d, h]} = cubes;
    const {cells, palette} = packVoxels(w, d, h, cubes.cells, cubes.palette) as {cells: string; palette: string[]};
    return {...base, grid: [w, d, h], cells, palette, size: [w * frame.cell, d * frame.cell, h * frame.cell], at: toWorld(frame, [corner[0] + (w / 2), corner[1] + (d / 2), corner[2]])};
};

export const isEmpty = (c: Cubes): boolean => c.cells.length === 0;
/** 这一格是第几种颜色，空的是 0。 */
export const at = (c: Cubes, x: number, y: number, z: number): number => {
    const [i, j, k] = [x - c.at[0], y - c.at[1], z - c.at[2]];
    return i < 0 || j < 0 || k < 0 || i >= c.size[0] || j >= c.size[1] || k >= c.size[2] ? 0 : c.cells[i + (c.size[0] * (j + (c.size[1] * k)))];
};
export const colourAt = (c: Cubes, [x, y, z]: Vec): string | null => {
    const i = at(c, x, y, z);
    return i ? c.palette[i - 1] : null;
};

const trim = (c: Cubes): Cubes => {
    const [w, d, h] = c.size;
    const lo: Vec = [w, d, h], hi: Vec = [-1, -1, -1];
    for (let k = 0, i = 0; k < h; k++) {
        for (let y = 0; y < d; y++) {
            for (let x = 0; x < w; x++, i++) {
                if (c.cells[i]) {
                    if (x < lo[0]) lo[0] = x;
                    if (x > hi[0]) hi[0] = x;
                    if (y < lo[1]) lo[1] = y;
                    if (y > hi[1]) hi[1] = y;
                    if (k < lo[2]) lo[2] = k;
                    if (k > hi[2]) hi[2] = k;
                }
            }
        }
    }
    if (hi[0] < 0) {
        return {at: c.at, size: [0, 0, 0], cells: new Uint16Array(0), palette: []};
    }
    const size = hi.map((n, k) => n - lo[k] + 1) as Vec;
    if (size.every((n, k) => n === c.size[k])) {
        return c;
    }
    const cells = new Uint16Array(size[0] * size[1] * size[2]);
    for (let k = 0; k < size[2]; k++) {
        for (let y = 0; y < size[1]; y++) {
            const from = lo[0] + (w * (y + lo[1] + (d * (k + lo[2]))));
            cells.set(c.cells.subarray(from, from + size[0]), size[0] * (y + (size[1] * k)));
        }
    }
    return {at: c.at.map((n, k) => n + lo[k]) as Vec, size, cells, palette: c.palette};
};

/** 对称面：某个方向上「左右两格的坐标加起来再加一」是多少，null 是不对称。 */
export type Mirror = [number | null, number | null];
export const middleOf = (c: Cubes, axis: 0 | 1): number => (c.at[axis] * 2) + c.size[axis];
export const both = (writes: Write[], mirror: Mirror): Write[] => {
    let out = writes;
    mirror.forEach((sum, axis) => {
        if (sum !== null) {
            out = out.concat(out.map(one => {
                const next: Write = [...one];
                next[axis as 0 | 1] = sum - 1 - (one[axis] as number);
                return next;
            }));
        }
    });
    return out;
};

export interface Hit {cell: Vec; normal: Vec}
/** 视线（格子坐标）最先碰到哪一格的哪个面。 */
export const cast = (c: Cubes, from: Vec, way: Vec): Hit | null => {
    if (isEmpty(c)) {
        return null;
    }
    let near = 0, far = Infinity, axis = -1;
    for (let k = 0; k < 3; k++) {
        const [lo, hi] = [c.at[k], c.at[k] + c.size[k]];
        if (Math.abs(way[k]) < 1e-12) {
            if (from[k] < lo || from[k] > hi) {
                return null;
            }
            continue;
        }
        const [a, b] = [(lo - from[k]) / way[k], (hi - from[k]) / way[k]];
        if (Math.min(a, b) > near) {
            near = Math.min(a, b);
            axis = k;
        }
        far = Math.min(far, Math.max(a, b));
    }
    if (near >= far) {
        return null;
    }
    const step = way.map(n => (n > 0 ? 1 : -1));
    const cell = way.map((n, k) => {
        const [lo, hi] = [c.at[k], c.at[k] + c.size[k] - 1];
        return k === axis ? (n > 0 ? lo : hi) : Math.max(lo, Math.min(hi, Math.floor(from[k] + (n * near))));
    }) as Vec;
    const next = way.map((n, k) => (Math.abs(n) < 1e-12 ? Infinity : (cell[k] + (n > 0 ? 1 : 0) - from[k]) / n));
    if (axis < 0) {
        axis = [0, 1, 2].reduce((a, k) => (Math.abs(way[k]) > Math.abs(way[a]) ? k : a), 0);
    }
    for (;;) {
        if (at(c, ...cell)) {
            const normal: Vec = [0, 0, 0];
            normal[axis] = -step[axis];
            return {cell, normal};
        }
        axis = next[0] < next[1] ? (next[0] < next[2] ? 0 : 2) : (next[1] < next[2] ? 1 : 2);
        cell[axis] += step[axis];
        next[axis] += Math.abs(1 / way[axis]);
        if (cell[axis] < c.at[axis] || cell[axis] >= c.at[axis] + c.size[axis]) {
            return null;
        }
    }
};

const spread = (start: Vec, ways: Vec[], ok: (cell: Vec) => boolean): Vec[] => {
    const seen = new Set([start.join()]);
    const out = [start];
    for (let i = 0; i < out.length; i++) {
        for (const w of ways) {
            const cell: Vec = [out[i][0] + w[0], out[i][1] + w[1], out[i][2] + w[2]];
            const key = cell.join();
            if (!seen.has(key) && ok(cell)) {
                seen.add(key);
                out.push(cell);
            }
        }
    }
    return out;
};
const WAYS: Vec[] = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]];
export const bareAt = (c: Cubes, cell: Vec, n: Vec): boolean => at(c, ...cell) > 0 && at(c, cell[0] + n[0], cell[1] + n[1], cell[2] + n[2]) === 0;
/** 和这个面在同一个平面上、连着的那一片。whole 是不管颜色。 */
export const faceOf = (c: Cubes, {cell, normal}: Hit, whole: boolean): Vec[] => {
    const axis = normal.findIndex(n => n !== 0), colour = at(c, ...cell);
    return spread(cell, WAYS.filter(w => w[axis] === 0), one => bareAt(c, one, normal) && (whole || at(c, ...one) === colour));
};
/** 颜色一样的那些格子。everywhere 是整个模型里的，不然只要连着的。 */
export const sameColour = (c: Cubes, cell: Vec, everywhere: boolean): Vec[] => {
    const colour = at(c, ...cell);
    if (!everywhere) {
        return spread(cell, WAYS, one => at(c, ...one) === colour);
    }
    const out: Vec[] = [];
    c.cells.forEach((v, i) => {
        if (v === colour) {
            const x = i % c.size[0], y = Math.floor(i / c.size[0]) % c.size[1];
            out.push([x + c.at[0], y + c.at[1], Math.floor(i / c.size[0] / c.size[1]) + c.at[2]]);
        }
    });
    return out;
};
/** 把一片面往外拉 n 格（负的是往里推）。推进去时面的颜色跟着到底下。 */
export const pull = (c: Cubes, face: Vec[], normal: Vec, n: number): Write[] => {
    const out: Write[] = [];
    const push = (cell: Vec, k: number, colour: string | null): void => void out.push([cell[0] + (normal[0] * k), cell[1] + (normal[1] * k), cell[2] + (normal[2] * k), colour]);
    for (const cell of face) {
        const colour = colourAt(c, cell);
        for (let k = 1; k <= n; k++) {
            push(cell, k, colour);
        }
        for (let k = 0; k < -n; k++) {
            push(cell, -k, null);
        }
        if (n < 0 && colourAt(c, [cell[0] + (normal[0] * n), cell[1] + (normal[1] * n), cell[2] + (normal[2] * n)])) {
            push(cell, n, colour);
        }
    }
    return out;
};

/** 再写上这一格，三个方向是不是都还在 MAX_SIDE 格以内。 */
export const fits = (c: Cubes, cell: Vec): boolean => isEmpty(c) || cell.every((n, k) => Math.max(c.at[k] + c.size[k], n + 1) - Math.min(c.at[k], n) <= MAX_SIDE);

const MARGIN = 8;
const keyOf = (x: number, y: number, z: number): number => ((((x + 4096) * 8192) + y + 4096) * 8192) + z + 4096;
/**
 * 一笔正在改的方块。格子就地改，只重拼碰到的那几块面，所以再大的模型也跟得上鼠标；松手时 done 才写成文字。
 */
export class Sculpt {
    private readonly palette: string[];
    private readonly known: Map<string, number>;
    private low: Vec;
    private size: Vec;
    private mesh: VoxelMesh;
    /** 这一笔到现在写了哪些格子。 */
    private now = new Map<number, Write>();
    /** 装下所有方块的盒子，超过 MAX_SIDE 的不写。 */
    private reach: {lo: Vec; hi: Vec};

    constructor (private readonly from: Cubes, private readonly frame: Frame, private readonly base: Part) {
        this.palette = [...from.palette];
        this.known = new Map(this.palette.map((colour, i) => [colour, i + 1]));
        this.low = [...from.at];
        this.size = [...from.size];
        this.mesh = new VoxelMesh({w: from.size[0], d: from.size[1], h: from.size[2], cells: from.cells.slice()});
        this.reach = this.start();
    }
    private start (): {lo: Vec; hi: Vec} {
        const {from} = this;
        return isEmpty(from) ? {lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity]} : {lo: [...from.at], hi: from.at.map((n, k) => n + from.size[k]) as Vec};
    }
    get changed (): boolean {
        return this.now.size > 0;
    }

    /** 写得下的留下，重复的不要。 */
    private keep (writes: Write[], into: Map<number, Write>): Write[] {
        const {lo, hi} = this.reach;
        const out: Write[] = [];
        for (const one of writes) {
            const [x, y, z, colour] = one;
            const key = keyOf(x, y, z);
            if (into.get(key)?.[3] === colour) {
                continue;
            }
            if (colour !== null) {
                if (Math.max(hi[0], x + 1) - Math.min(lo[0], x) > MAX_SIDE || Math.max(hi[1], y + 1) - Math.min(lo[1], y) > MAX_SIDE || Math.max(hi[2], z + 1) - Math.min(lo[2], z) > MAX_SIDE) {
                    continue;
                }
                for (let k = 0; k < 3; k++) {
                    lo[k] = Math.min(lo[k], one[k] as number);
                    hi[k] = Math.max(hi[k], (one[k] as number) + 1);
                }
            }
            into.set(key, one);
            out.push(one);
        }
        return out;
    }
    /** 在已经写了的上面再写一些。返回有没有变。 */
    add (writes: Write[]): boolean {
        return this.write(this.keep(writes, this.now));
    }
    /** 换成这些：上次写了、这次没有的，还回原来的样子。 */
    show (writes: Write[]): boolean {
        this.reach = this.start();
        const next = new Map<number, Write>();
        this.keep(writes, next);
        const changes: Write[] = [];
        for (const [key, [x, y, z]] of this.now) {
            if (!next.has(key)) {
                changes.push([x, y, z, colourAt(this.from, [x, y, z])]);
            }
        }
        for (const [key, one] of next) {
            if (this.now.get(key)?.[3] !== one[3]) {
                changes.push(one);
            }
        }
        this.now = next;
        return this.write(changes);
    }

    private write (changes: Write[]): boolean {
        if (changes.length === 0) {
            return false;
        }
        const lo: Vec = [Infinity, Infinity, Infinity], hi: Vec = [-Infinity, -Infinity, -Infinity];
        for (const one of changes) {
            for (let k = 0; k < 3; k++) {
                lo[k] = Math.min(lo[k], one[k] as number);
                hi[k] = Math.max(hi[k], one[k] as number);
            }
        }
        this.room(lo, hi);
        const {grid} = this.mesh;
        for (const [x, y, z, colour] of changes) {
            let index = 0;
            if (colour !== null) {
                index = this.known.get(colour) ?? 0;
                if (!index) {
                    this.palette.push(colour);
                    index = this.palette.length;
                    this.known.set(colour, index);
                }
            }
            grid.cells[x - this.low[0] + (grid.w * (y - this.low[1] + (grid.d * (z - this.low[2]))))] = index;
        }
        this.mesh.touch(changes.map(([x, y, z]) => [x - this.low[0], y - this.low[1], z - this.low[2]]));
        return true;
    }
    /** 地方不够就换一块大些的，四周多留几格，省得每动一下都换。 */
    private room (lo: Vec, hi: Vec): void {
        const none = this.size.some(n => n === 0);
        if (!none && lo.every((n, k) => n >= this.low[k] && hi[k] < this.low[k] + this.size[k])) {
            return;
        }
        const low = lo.map((n, k) => (none ? n - MARGIN : n < this.low[k] ? n - MARGIN : this.low[k])) as Vec;
        const high = hi.map((n, k) => (none ? n + 1 + MARGIN : n >= this.low[k] + this.size[k] ? n + 1 + MARGIN : this.low[k] + this.size[k])) as Vec;
        const size = high.map((n, k) => n - low[k]) as Vec;
        const cells = new Uint16Array(size[0] * size[1] * size[2]);
        const {w, d, h, cells: old} = this.mesh.grid;
        const [ox, oy, oz] = this.low.map((n, k) => n - low[k]);
        for (let k = 0; !none && k < h; k++) {
            for (let j = 0; j < d; j++) {
                const from = w * (j + (d * k));
                cells.set(old.subarray(from, from + w), ox + (size[0] * (j + oy + (size[1] * (k + oz)))));
            }
        }
        this.low = low;
        this.size = size;
        this.mesh = new VoxelMesh({w: size[0], d: size[1], h: size[2], cells});
    }

    /** 半成品，只拿来画。 */
    part (): Part {
        const {low, size, frame: {cell}, palette} = this;
        return {
            ...this.base, grid: size, cells: '', palette, raw: {mesh: this.mesh}, size: size.map(n => n * cell) as Vec,
            at: toWorld(this.frame, [low[0] + (size[0] / 2), low[1] + (size[1] / 2), low[2]])
        };
    }
    done (): Part {
        const {cells} = this.mesh.grid;
        return partOf(trim({at: this.low, size: this.size, cells, palette: this.palette}), this.frame, this.base);
    }
}
