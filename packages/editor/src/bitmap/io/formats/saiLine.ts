import {Surface, SurfaceEdit, TILE, TILE_PIXELS, clipBox} from '../../model/surface';
import {need} from './unpack';

/**
 * SAI 的钢笔图层和形状图层：文件里只有曲线，没有像素，要自己画出来。.sai 和 .sai2 共用。
 *
 * 曲线和笔压的算法参考 GrazySAI（Copyright 2026 grazyping）和 sumi（Copyright 2026 Congyue Mao），都是 MIT，见仓库的
 * COPYRIGHT.md。SAI 是沿着线盖一串笔尖印子，这里直接算到线的距离，边缘会有一两级深浅的差别。
 */

/** 顺着读小端的数据，越界就是坏文件。 */
export class Reader {
    at = 0;
    readonly bytes: Uint8Array;
    private readonly view: DataView;

    constructor (bytes: Uint8Array) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    get left (): number {
        return this.bytes.length - this.at;
    }

    private step (size: number): number {
        need(size >= 0 && size <= this.left);
        this.at += size;
        return this.at - size;
    }

    take (size: number): Uint8Array {
        const from = this.step(size);
        return this.bytes.subarray(from, from + size);
    }

    u8 (): number {
        return this.view.getUint8(this.step(1));
    }

    u16 (): number {
        return this.view.getUint16(this.step(2), true);
    }

    u32 (): number {
        return this.view.getUint32(this.step(4), true);
    }

    i32 (): number {
        return this.view.getInt32(this.step(4), true);
    }

    f32 (): number {
        return this.view.getFloat32(this.step(4), true);
    }

    f64 (): number {
        return this.view.getFloat64(this.step(8), true);
    }

    /** 四个字符的标记；全零是结尾，返回空串。 */
    tag (): string {
        return String.fromCharCode(...this.take(4)).replace(/[\0 ]+$/, '');
    }
}

export type Pt = readonly [number, number];

/** 线上的一个点。weight 乘在粗细上，density 乘在浓淡上。 */
export interface Node {
    at: Pt;
    into: Pt;
    out: Pt;
    weight: number;
    density: number;
    /** 从这个点到下一个点之间另外标的笔压，along 是占这一段长度的几成。 */
    marks: {along: number; weight: number; density: number}[];
}

export interface Line {
    nodes: Node[];
    closed: boolean;
    /** 直径。 */
    size: number;
    /** 0 最软，4 最硬。 */
    hardness: number;
    colour: readonly number[];
    opacity: number;
}

const between = (a: Node, b: Node, t: number): Pt => {
    const u = 1 - t;
    const [k0, k1, k2, k3] = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
    return [
        (k0 * a.at[0]) + (k1 * a.out[0]) + (k2 * b.into[0]) + (k3 * b.at[0]),
        (k0 * a.at[1]) + (k1 * a.out[1]) + (k2 * b.into[1]) + (k3 * b.at[1])
    ];
};

/** 老版 SAI 不存手柄，按前后两点算：远的那个拉到和近的一样远，再取两者之差的五分之一。 */
export const smoothed = (points: readonly Pt[], sharp: readonly boolean[]): {into: Pt; out: Pt}[] => points.map((p, i) => {
    const [a, b] = [points[i - 1], points[i + 1]];
    const [la, lb] = [a ? Math.hypot(a[0] - p[0], a[1] - p[1]) : 0, b ? Math.hypot(b[0] - p[0], b[1] - p[1]) : 0];
    if (sharp[i] || la < 1e-9 || lb < 1e-9) {
        return {into: p, out: p};
    }
    const reach = Math.min(la, lb) * 0.2;
    const [dx, dy] = [0, 1].map(k => (((b[k] - p[k]) / lb) - ((a[k] - p[k]) / la)) * reach);
    return {into: [p[0] - dx, p[1] - dy], out: [p[0] + dx, p[1] + dy]};
});

interface Knot {
    at: number;
    value: number;
}

const slope = (a: Knot, b: Knot, c: Knot): number => {
    const rise = (from: Knot, to: Knot): number => (to.at > from.at ? (to.value - from.value) / (to.at - from.at) : 0);
    const [l, r] = [rise(a, b), rise(b, c)];
    if (l * r <= 0) {
        return 0;
    }
    const [small, big] = Math.abs(l) < Math.abs(r) ? [l, r] : [r, l];
    return small + ((((small + big) / 2) - small) * ((small / big) ** 2));
};

/** 笔压沿着长度平滑过渡，最粗最细的地方正好落在标的点上。 */
const pressureAt = (knots: readonly Knot[], i: number, at: number): number => {
    const [a, b] = [knots[i], knots[i + 1]];
    if (!b || b.at <= a.at) {
        return Math.max(0, (b ?? a).value);
    }
    const mirror = (near: Knot, far: Knot): Knot => ({at: (2 * near.at) - far.at, value: (2 * near.value) - far.value});
    const third = (b.at - a.at) / 3;
    const p1 = Math.max(0, a.value + (slope(knots[i - 1] ?? mirror(a, b), a, b) * third));
    const p2 = Math.max(0, b.value - (slope(a, b, knots[i + 2] ?? mirror(b, a)) * third));
    const t = Math.min(1, Math.max(0, (at - a.at) / (b.at - a.at)));
    const u = 1 - t;
    return Math.max(0, (u * u * u * a.value) + (3 * u * u * t * p1) + (3 * u * t * t * p2) + (t * t * t * b.value));
};

interface Sample {
    x: number;
    y: number;
    radius: number;
    density: number;
}

const samplesOf = ({nodes, closed, size}: Line): Sample[] => {
    const points: {x: number; y: number; at: number}[] = [];
    const weights: Knot[] = [];
    const densities: Knot[] = [];
    let at = 0;
    const mark = (where: number, node: {weight: number; density: number}): void => {
        weights.push({at: where, value: node.weight});
        densities.push({at: where, value: node.density});
    };
    points.push({x: nodes[0].at[0], y: nodes[0].at[1], at});
    const count = closed && nodes.length > 1 ? nodes.length : nodes.length - 1;
    for (let i = 0; i < count; i++) {
        const [a, b] = [nodes[i], nodes[(i + 1) % nodes.length]];
        const rough = Math.hypot(a.out[0] - a.at[0], a.out[1] - a.at[1]) + Math.hypot(b.into[0] - a.out[0], b.into[1] - a.out[1]) +
            Math.hypot(b.at[0] - b.into[0], b.at[1] - b.into[1]);
        const start = at;
        const steps = Math.min(2000, Math.max(1, Math.ceil(rough / 2)));
        for (let s = 1; s <= steps; s++) {
            const [x, y] = between(a, b, s / steps);
            const last = points[points.length - 1];
            at += Math.hypot(x - last.x, y - last.y);
            points.push({x, y, at});
        }
        mark(start, a);
        a.marks.forEach(m => mark(start + (Math.min(1, Math.max(0, m.along)) * (at - start)), m));
    }
    mark(at, nodes[closed ? 0 : nodes.length - 1]);
    let i = 0;
    return points.map(p => {
        while (i + 2 < weights.length && p.at > weights[i + 1].at) {
            i++;
        }
        return {x: p.x, y: p.y, radius: size / 2 * pressureAt(weights, i, p.at), density: Math.min(1, pressureAt(densities, i, p.at))};
    });
};

/** 五档软硬：半径的几成以内是实的，到几成为止完全没有。 */
const TIPS = [[0, 1.13], [0.43, 1.1], [0.67, 1.07], [0.83, 1.03], [0.9, 1.03]];

/** 覆盖多少先记在这里，整条线画完再合进图层：一条线自己叠到自己不会变深。 */
class Coverage {
    private readonly tiles = new Map<number, Float32Array>();
    private readonly surface: Surface;

    constructor (surface: Surface) {
        this.surface = surface;
    }

    segment (a: Sample, b: Sample, hardness: number): void {
        const [solid, support] = TIPS[Math.min(4, hardness)];
        const reach = (Math.max(a.radius, b.radius) * support) + 1;
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const length = (dx * dx) + (dy * dy);
        const box = {
            x: Math.min(a.x, b.x) - reach, y: Math.min(a.y, b.y) - reach,
            width: Math.abs(dx) + (reach * 2), height: Math.abs(dy) + (reach * 2)
        };
        this.surface.eachTile(box, (key, x0, y0, x1, y1) => {
            let tile = this.tiles.get(key);
            if (!tile) {
                tile = new Float32Array(TILE_PIXELS);
                this.tiles.set(key, tile);
            }
            for (let y = y0; y < y1; y++) {
                for (let x = x0; x < x1; x++) {
                    const [px, py] = [x + 0.5 - a.x, y + 0.5 - a.y];
                    const t = length ? Math.min(1, Math.max(0, ((px * dx) + (py * dy)) / length)) : 0;
                    const radius = a.radius + ((b.radius - a.radius) * t);
                    const distance = Math.sqrt(((px - (dx * t)) ** 2) + ((py - (dy * t)) ** 2));
                    const middle = radius * (solid + support) / 2;
                    const half = Math.max(0.5, radius * (support - solid) / 2);
                    let c = Math.min(1, radius * 2, (middle + half - distance) / (half * 2));
                    if (c <= 0) {
                        continue;
                    }
                    if (hardness < 2) {
                        c = 1 - ((1 - c) ** 2);
                    }
                    c *= a.density + ((b.density - a.density) * t);
                    const p = ((y % TILE) * TILE) + (x % TILE);
                    if (c > tile[p]) {
                        tile[p] = c;
                    }
                }
            }
        });
    }

    add (x: number, y: number, amount: number): void {
        const key = (Math.floor(y / TILE) * this.surface.columns) + Math.floor(x / TILE);
        let tile = this.tiles.get(key);
        if (!tile) {
            tile = new Float32Array(TILE_PIXELS);
            this.tiles.set(key, tile);
        }
        tile[((y % TILE) * TILE) + (x % TILE)] = amount;
    }

    paint (edit: SurfaceEdit, colour: readonly number[], opacity: number): void {
        for (const [key, tile] of this.tiles) {
            if (!tile.some(c => c > 0)) {
                continue;
            }
            const out = edit.writable(key);
            for (let i = 0; i < TILE_PIXELS; i++) {
                const top = tile[i] * opacity;
                if (top <= 0) {
                    continue;
                }
                const p = i * 4;
                const under = out[p + 3] / 255 * (1 - top);
                for (let c = 0; c < 3; c++) {
                    out[p + c] = ((colour[c] * top) + (out[p + c] * under)) / (top + under);
                }
                out[p + 3] = (top + under) * 255;
            }
        }
    }
}

export const drawLine = (edit: SurfaceEdit, line: Line): void => {
    const coverage = new Coverage(edit.surface);
    const samples = line.nodes.length ? samplesOf(line) : [];
    samples.forEach((sample, i) => {
        need(Number.isFinite(sample.x + sample.y + sample.radius + sample.density));
        if (i || samples.length === 1) {
            coverage.segment(samples[Math.max(0, i - 1)], sample, line.hardness);
        }
    });
    coverage.paint(edit, line.colour, line.opacity);
};

/** 每个像素分几行算；一行里左右两头按盖住多少算准。 */
const ROWS = 16;

/** 填一个形状，几个轮廓合成一个，绕了几圈不为零的地方是里面。 */
export const fillShape = (edit: SurfaceEdit, outlines: readonly (readonly Node[])[], colour: readonly number[], opacity: number): void => {
    const edges: {x0: number; y0: number; x1: number; y1: number; way: number}[] = [];
    for (const nodes of outlines) {
        let last: Pt = nodes[0].at;
        nodes.forEach((node, i) => {
            for (let s = 1; s <= 16; s++) {
                const next = between(node, nodes[(i + 1) % nodes.length], s / 16);
                need(Number.isFinite(next[0] + next[1]));
                if (next[1] !== last[1]) {
                    const down = next[1] > last[1];
                    const [a, b] = down ? [last, next] : [next, last];
                    edges.push({x0: a[0], y0: a[1], x1: b[0], y1: b[1], way: down ? 1 : -1});
                }
                last = next;
            }
        });
    }
    if (!edges.length) {
        return;
    }
    const {surface} = edit;
    const [left, right] = [Math.min(...edges.map(e => Math.min(e.x0, e.x1))), Math.max(...edges.map(e => Math.max(e.x0, e.x1)))];
    const [top, bottom] = [Math.min(...edges.map(e => e.y0)), Math.max(...edges.map(e => e.y1))];
    const area = clipBox({x: left, y: top, width: right - left, height: bottom - top}, surface.width, surface.height);
    if (!area) {
        return;
    }
    const coverage = new Coverage(surface);
    const row = new Float32Array(area.width);
    for (let y = area.y; y < area.y + area.height; y++) {
        const near = edges.filter(e => e.y0 < y + 1 && e.y1 > y);
        row.fill(0);
        for (let r = 0; r < ROWS; r++) {
            const at = y + ((r + 0.5) / ROWS);
            const hits = near.filter(e => e.y0 <= at && e.y1 > at)
                .map(e => ({x: e.x0 + ((e.x1 - e.x0) * (at - e.y0) / (e.y1 - e.y0)) - area.x, way: e.way})).sort((a, b) => a.x - b.x);
            let turns = 0;
            for (let i = 0; i + 1 < hits.length; i++) {
                turns += hits[i].way;
                const [from, to] = [Math.max(0, hits[i].x), Math.min(area.width, hits[i + 1].x)];
                if (turns) {
                    for (let x = Math.floor(from); x < to; x++) {
                        row[x] += (Math.min(to, x + 1) - Math.max(from, x)) / ROWS;
                    }
                }
            }
        }
        // SAI 的边缘比盖住的面积淡一点。
        row.forEach((c, x) => c > 0 && coverage.add(area.x + x, y, Math.min(1, c) * (1 - (0.16 * (1 - (Math.min(1, c) ** 10))))));
    }
    coverage.paint(edit, colour, opacity);
};
