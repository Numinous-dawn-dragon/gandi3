import {Box, Surface, SurfaceEdit} from './surface';
import {Point, Selection} from './select';

/**
 * 变换：把一块像素贴到四个角围成的四边形里。
 *
 * 移动、缩放、旋转、斜切、透视都只是挪四个角。拖动期间原像素一直留着，落下时才采样一次，
 * 所以反复调整不会越来越糊。整数平移和翻转逐像素不变。
 */

/** 左上、右上、右下、左下。 */
export type Quad = readonly [Point, Point, Point, Point];

/** pixel：像素画旋转、缩放用，见 enlarge。 */
export type Sampling = 'nearest' | 'smooth' | 'sharp' | 'pixel';

export interface Piece {
    width: number;
    height: number;
    data: Uint8ClampedArray;
}

export const boxQuad = ({x, y, width, height}: Box): Quad =>
    [{x, y}, {x: x + width, y}, {x: x + width, y: y + height}, {x, y: y + height}];

export const mapQuad = (quad: Quad, change: (p: Point) => Point): Quad =>
    [change(quad[0]), change(quad[1]), change(quad[2]), change(quad[3])];

/** 四条边朝同一个方向拐才算凸；拧成蝴蝶结的四边形没法贴图。 */
export const isConvex = (quad: Quad): boolean => {
    let sign = 0;
    for (let i = 0; i < 4; i++) {
        const [a, b, c] = [quad[i], quad[(i + 1) % 4], quad[(i + 2) % 4]];
        const cross = ((b.x - a.x) * (c.y - b.y)) - ((b.y - a.y) * (c.x - b.x));
        if (Math.abs(cross) < 1e-6 || (sign !== 0 && Math.sign(cross) !== sign)) {
            return false;
        }
        sign = Math.sign(cross);
    }
    return true;
};

type Matrix = [number, number, number, number, number, number, number, number, number];

/** 单位方块里的一点落在四边形的哪儿，带透视。 */
export const quadPoint = ([p0, p1, p2, p3]: Quad, u: number, v: number): Point => {
    const [dx1, dy1, dx2, dy2] = [p1.x - p2.x, p1.y - p2.y, p3.x - p2.x, p3.y - p2.y];
    const [sx, sy] = [p0.x - p1.x + p2.x - p3.x, p0.y - p1.y + p2.y - p3.y];
    const det = (dx1 * dy2) - (dx2 * dy1);
    const g = ((sx * dy2) - (dx2 * sy)) / det;
    const h = ((dx1 * sy) - (sx * dy1)) / det;
    const w = (g * u) + (h * v) + 1;
    return {
        x: (((p1.x - p0.x + (g * p1.x)) * u) + ((p3.x - p0.x + (h * p3.x)) * v) + p0.x) / w,
        y: (((p1.y - p0.y + (g * p1.y)) * u) + ((p3.y - p0.y + (h * p3.y)) * v) + p0.y) / w
    };
};

/** 单位方块 → 四边形，再求逆：画布上一点落在原图的哪儿（0–1）。 */
const inverseOf = ([p0, p1, p2, p3]: Quad): Matrix => {
    const dx1 = p1.x - p2.x;
    const dy1 = p1.y - p2.y;
    const dx2 = p3.x - p2.x;
    const dy2 = p3.y - p2.y;
    const sx = p0.x - p1.x + p2.x - p3.x;
    const sy = p0.y - p1.y + p2.y - p3.y;
    const det = (dx1 * dy2) - (dx2 * dy1);
    const g = ((sx * dy2) - (dx2 * sy)) / det;
    const h = ((dx1 * sy) - (sx * dy1)) / det;
    const [a, b, c] = [p1.x - p0.x + (g * p1.x), p3.x - p0.x + (h * p3.x), p0.x];
    const [d, e, f] = [p1.y - p0.y + (g * p1.y), p3.y - p0.y + (h * p3.y), p0.y];
    return [
        e - (f * h), (c * h) - b, (b * f) - (c * e),
        (f * g) - d, a - (c * g), (c * d) - (a * f),
        (d * h) - (e * g), (b * g) - (a * h), (a * e) - (b * d)
    ];
};

interface Premultiplied {
    width: number;
    height: number;
    data: Float32Array;
}

const premultiply = ({width, height, data}: Piece): Premultiplied => {
    const out = new Float32Array(data.length);
    for (let p = 0; p < data.length; p += 4) {
        const a = data[p + 3] / 255;
        out[p] = data[p] * a;
        out[p + 1] = data[p + 1] * a;
        out[p + 2] = data[p + 2] * a;
        out[p + 3] = data[p + 3];
    }
    return {width, height, data: out};
};

/** 缩小一半，缩得多时先降级再采样，不会漏线。 */
const halve = (from: Premultiplied): Premultiplied => {
    const width = Math.max(1, Math.ceil(from.width / 2));
    const height = Math.max(1, Math.ceil(from.height / 2));
    const data = new Float32Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            for (let n = 0; n < 4; n++) {
                const sx = (x * 2) + (n & 1);
                const sy = (y * 2) + (n >> 1);
                if (sx < from.width && sy < from.height) {
                    for (let c = 0; c < 4; c++) {
                        data[(((y * width) + x) * 4) + c] += from.data[(((sy * from.width) + sx) * 4) + c] / 4;
                    }
                }
            }
        }
    }
    return {width, height, data};
};

const area = (quad: Quad): number => Math.abs(quad.reduce((sum, p, i) => {
    const q = quad[(i + 1) % 4];
    return sum + ((p.x * q.y) - (q.x * p.y));
}, 0)) / 2;

/** Catmull-Rom 的四个权重。 */
const cubic = (t: number): [number, number, number, number] => [
    ((-t + 2) * t - 1) * t / 2,
    (((3 * t) - 5) * t * t + 2) / 2,
    (((-3 * t) + 4) * t + 1) * t / 2,
    (t - 1) * t * t / 2
];

/**
 * 按像素画的规则放大一倍（Scale2x）：斜边补成斜边，不产生新颜色。
 *
 * 旋转之前先放大 8 倍再取最近的点，斜线不会断、轮廓不会缺角，这就是 RotSprite 的思路。
 */
const enlarge = ({width, height, data}: Piece): Piece => {
    const from = new Uint32Array(data.buffer, data.byteOffset, width * height);
    const out = new Uint8ClampedArray(width * height * 16);
    const to = new Uint32Array(out.buffer);
    const wide = width * 2;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const i = (y * width) + x;
            const p = from[i];
            const up = y > 0 ? from[i - width] : p;
            const down = y < height - 1 ? from[i + width] : p;
            const left = x > 0 ? from[i - 1] : p;
            const right = x < width - 1 ? from[i + 1] : p;
            const o = (y * 2 * wide) + (x * 2);
            to[o] = left === up && left !== down && up !== right ? up : p;
            to[o + 1] = up === right && up !== left && right !== down ? right : p;
            to[o + wide] = down === left && down !== right && left !== up ? left : p;
            to[o + wide + 1] = right === down && right !== up && down !== left ? down : p;
        }
    }
    return {width: wide, height: height * 2, data: out};
};

/** 横平竖直、整数倍的摆法用不着放大，直接取点就一个像素不差。 */
const isStraight = ([a, b, c, d]: Quad, {width, height}: Piece): boolean => {
    const whole = (v: number, n: number): boolean => Math.abs((v / n) - Math.round(v / n)) < 1e-6;
    const flat = (p: Point, q: Point): boolean => Math.abs(p.x - q.x) < 1e-6 || Math.abs(p.y - q.y) < 1e-6;
    return flat(a, b) && flat(b, c) && flat(c, d) && flat(d, a) &&
        whole(Math.hypot(b.x - a.x, b.y - a.y), width) && whole(Math.hypot(d.x - a.x, d.y - a.y), height);
};

/** 原图上 (u, v)（0–1）是什么颜色，写到 out 的第 o 格。shrink 是贴上去之后面积变成几倍，缩得多时先降级。 */
type Sampler = (u: number, v: number, out: Uint8ClampedArray, o: number) => void;

const samplerOf = (piece: Piece, sampling: Sampling, shrink: number): Sampler => {
    if (sampling === 'nearest') {
        return (u, v, out, o) => {
            // 浮点误差会让刚好在边上的点差一格，往里收一丁点。
            const sx = Math.floor((u * piece.width) + 1e-6);
            const sy = Math.floor((v * piece.height) + 1e-6);
            if (sx >= 0 && sy >= 0 && sx < piece.width && sy < piece.height) {
                const p = ((sy * piece.width) + sx) * 4;
                out[o] = piece.data[p];
                out[o + 1] = piece.data[p + 1];
                out[o + 2] = piece.data[p + 2];
                out[o + 3] = piece.data[p + 3];
            }
        };
    }
    let source = premultiply(piece);
    /** 降级之后，原图的一整边对应这一级的多少格。 */
    let uw = piece.width;
    let uh = piece.height;
    for (let k = shrink; k <= 0.25 && (source.width > 1 || source.height > 1); k *= 4) {
        source = halve(source);
        uw /= 2;
        uh /= 2;
    }
    const {width, height, data} = source;
    const sum = [0, 0, 0, 0];
    const sharp = sampling === 'sharp';
    return (u, v, out, o) => {
        const fx = (u * uw) - 0.5;
        const fy = (v * uh) - 0.5;
        if (fx < -2 || fy < -2 || fx > width + 1 || fy > height + 1) {
            return;
        }
        const ix = Math.floor(fx + 1e-6);
        const iy = Math.floor(fy + 1e-6);
        const tx = Math.max(0, fx - ix);
        const ty = Math.max(0, fy - iy);
        const wx = sharp ? cubic(tx) : [0, 1 - tx, tx, 0];
        const wy = sharp ? cubic(ty) : [0, 1 - ty, ty, 0];
        sum[0] = sum[1] = sum[2] = sum[3] = 0;
        for (let j = 0; j < 4; j++) {
            const sy = iy + j - 1;
            if (!wy[j] || sy < 0 || sy >= height) {
                continue;
            }
            for (let i = 0; i < 4; i++) {
                const sx = ix + i - 1;
                const k = wx[i] * wy[j];
                if (!k || sx < 0 || sx >= width) {
                    continue;
                }
                const p = ((sy * width) + sx) * 4;
                sum[0] += data[p] * k;
                sum[1] += data[p + 1] * k;
                sum[2] += data[p + 2] * k;
                sum[3] += data[p + 3] * k;
            }
        }
        if (sum[3] > 0) {
            const k = 255 / sum[3];
            out[o] = sum[0] * k;
            out[o + 1] = sum[1] * k;
            out[o + 2] = sum[2] * k;
            out[o + 3] = sum[3];
        }
    };
};

/** 贴好的样子，夹在画布里；一点都没落进画布时是 null。 */
export const warp = (
    piece: Piece, quad: Quad, sampling: Sampling, width: number, height: number
): {box: Box; data: Uint8ClampedArray} | null => {
    const xs = quad.map(p => p.x);
    const ys = quad.map(p => p.y);
    const x0 = Math.max(0, Math.floor(Math.min(...xs)));
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const x1 = Math.min(width, Math.ceil(Math.max(...xs)));
    const y1 = Math.min(height, Math.ceil(Math.max(...ys)));
    if (x1 <= x0 || y1 <= y0 || !isConvex(quad)) {
        return null;
    }
    if (sampling === 'pixel') {
        let big = piece;
        for (let i = 0; i < 3 && !isStraight(quad, piece) && big.width * big.height <= 1 << 20; i++) {
            big = enlarge(big);
        }
        return warp(big, quad, 'nearest', width, height);
    }
    const m = inverseOf(quad);
    const box = {x: x0, y: y0, width: x1 - x0, height: y1 - y0};
    const out = new Uint8ClampedArray(box.width * box.height * 4);
    const sample = samplerOf(piece, sampling, area(quad) / (piece.width * piece.height));
    for (let y = y0, o = 0; y < y1; y++) {
        for (let x = x0; x < x1; x++, o += 4) {
            const px = x + 0.5;
            const py = y + 0.5;
            const w = (m[6] * px) + (m[7] * py) + m[8];
            sample(((m[0] * px) + (m[1] * py) + m[2]) / w, ((m[3] * px) + (m[4] * py) + m[5]) / w, out, o);
        }
    }
    return {box, data: out};
};

/** 网格变形：side × side 格的控制点，一行一行排。曲面经过每一个点。 */
export interface Mesh {
    side: number;
    points: readonly Point[];
}

export const meshOf = (quad: Quad, side: number): Mesh => ({
    side, points: Array.from({length: (side + 1) ** 2}, (_, i) => quadPoint(quad, (i % (side + 1)) / side, Math.floor(i / (side + 1)) / side))
});

/** 曲面上的一点。四周的点不够用时按最边上那一段顺着延长，0–1 之外也有定义。 */
export const meshPoint = ({side, points}: Mesh, u: number, v: number): Point => {
    const n = side + 1;
    const at = (i: number, j: number): Point => {
        const along = (row: number, col: number): Point => points[(row * n) + col];
        const line = (row: number): Point => {
            if (i < 0 || i > side) {
                const [edge, next, k] = i < 0 ? [along(row, 0), along(row, 1), -i] : [along(row, side), along(row, side - 1), i - side];
                return {x: edge.x + ((edge.x - next.x) * k), y: edge.y + ((edge.y - next.y) * k)};
            }
            return along(row, i);
        };
        if (j < 0 || j > side) {
            const [edge, next, k] = j < 0 ? [line(0), line(1), -j] : [line(side), line(side - 1), j - side];
            return {x: edge.x + ((edge.x - next.x) * k), y: edge.y + ((edge.y - next.y) * k)};
        }
        return line(j);
    };
    const [ci, cj] = [u, v].map(t => Math.min(side - 1, Math.max(0, Math.floor(t * side))));
    const [wx, wy] = [cubic((u * side) - ci), cubic((v * side) - cj)];
    let [x, y] = [0, 0];
    for (let j = 0; j < 4; j++) {
        for (let i = 0; i < 4; i++) {
            const p = at(ci + i - 1, cj + j - 1);
            x += p.x * wx[i] * wy[j];
            y += p.y * wx[i] * wy[j];
        }
    }
    return {x, y};
};

/** 贴到曲面上：切成小三角一个个填。 */
export const warpMesh = (
    piece: Piece, mesh: Mesh, sampling: Sampling, width: number, height: number
): {box: Box; data: Uint8ClampedArray} | null => {
    if (sampling === 'pixel') {
        let big = piece;
        for (let i = 0; i < 3 && big.width * big.height <= 1 << 20; i++) {
            big = enlarge(big);
        }
        return warpMesh(big, mesh, 'nearest', width, height);
    }
    const xs = mesh.points.map(p => p.x);
    const ys = mesh.points.map(p => p.y);
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const cuts = Math.min(96, Math.max(mesh.side * 4, Math.ceil(span / 10)));
    // 往外多铺一像素：边缘的颜色和透明混合，才不会是锯齿。
    const [pu, pv] = sampling === 'nearest' ? [0, 0] : [1.5 / piece.width, 1.5 / piece.height];
    const n = cuts + 1;
    const us = Array.from({length: n}, (_, i) => (i / cuts * (1 + (pu * 2))) - pu);
    const vs = Array.from({length: n}, (_, i) => (i / cuts * (1 + (pv * 2))) - pv);
    const grid = vs.flatMap(v => us.map(u => meshPoint(mesh, u, v)));
    let [x0, y0, x1, y1, covered] = [Infinity, Infinity, -Infinity, -Infinity, 0];
    grid.forEach((p, i) => {
        x0 = Math.min(x0, p.x);
        x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y);
        y1 = Math.max(y1, p.y);
        if (i % n < cuts && i + n < grid.length) {
            covered += area([p, grid[i + 1], grid[i + n + 1], grid[i + n]]);
        }
    });
    x0 = Math.max(0, Math.floor(x0));
    y0 = Math.max(0, Math.floor(y0));
    x1 = Math.min(width, Math.ceil(x1));
    y1 = Math.min(height, Math.ceil(y1));
    if (!(x1 > x0 && y1 > y0)) {
        return null;
    }
    const box = {x: x0, y: y0, width: x1 - x0, height: y1 - y0};
    const data = new Uint8ClampedArray(box.width * box.height * 4);
    const sample = samplerOf(piece, sampling, covered / (piece.width * piece.height));
    const triangle = (i: number, j: number, k: number): void => {
        const [a, b, c] = [grid[i], grid[j], grid[k]];
        const det = ((b.x - a.x) * (c.y - a.y)) - ((c.x - a.x) * (b.y - a.y));
        if (Math.abs(det) < 1e-9) {
            return;
        }
        const [ua, ub, uc] = [us[i % n], us[j % n], us[k % n]];
        const [va, vb, vc] = [i, j, k].map(q => vs[Math.floor(q / n)]);
        for (let y = Math.max(y0, Math.floor(Math.min(a.y, b.y, c.y))); y < Math.min(y1, Math.ceil(Math.max(a.y, b.y, c.y))); y++) {
            for (let x = Math.max(x0, Math.floor(Math.min(a.x, b.x, c.x))); x < Math.min(x1, Math.ceil(Math.max(a.x, b.x, c.x))); x++) {
                const [px, py] = [x + 0.5 - a.x, y + 0.5 - a.y];
                const s = ((px * (c.y - a.y)) - ((c.x - a.x) * py)) / det;
                const t = (((b.x - a.x) * py) - (px * (b.y - a.y))) / det;
                // 边上放宽一点：相邻两个三角都盖到同一格没关系，漏掉一格就是一条缝。
                if (s >= -1e-4 && t >= -1e-4 && s + t <= 1 + 1e-4) {
                    const o = (((y - y0) * box.width) + x - x0) * 4;
                    data[o + 3] = 0;
                    sample(ua + (s * (ub - ua)) + (t * (uc - ua)), va + (s * (vb - va)) + (t * (vc - va)), data, o);
                }
            }
        }
    };
    for (let i = 0; i < grid.length - n; i++) {
        if (i % n < cuts) {
            triangle(i, i + 1, i + n);
            triangle(i + 1, i + n + 1, i + n);
        }
    }
    return {box, data};
};

/** 从图层里提起一块：选区里的像素，没有选区就是有内容的范围。半选中的边按比例分成两份。 */
export const lift = (edit: SurfaceEdit, selection: Selection | null): {piece: Piece; box: Box} | null => {
    const {surface} = edit;
    const box = selection ? selection.box : surface.bounds();
    if (!box) {
        return null;
    }
    const data = surface.read(box);
    const rest = data.slice();
    let any = false;
    for (let y = 0, i = 0; y < box.height; y++) {
        for (let x = 0; x < box.width; x++, i++) {
            const k = selection ? selection.mask[((box.y + y) * surface.width) + box.x + x] / 255 : 1;
            const alpha = data[(i * 4) + 3];
            data[(i * 4) + 3] = alpha * k;
            rest[(i * 4) + 3] = alpha - data[(i * 4) + 3];
            any ||= data[(i * 4) + 3] > 0;
        }
    }
    if (!any) {
        return null;
    }
    edit.write(box, rest);
    return {piece: {width: box.width, height: box.height, data}, box};
};

/** 把一块像素按普通方式叠到图层上。 */
export const drop = (edit: SurfaceEdit, at: {box: Box; data: Uint8ClampedArray}, keepAlpha = false): void => {
    const under = edit.surface.read(at.box);
    const over = at.data;
    for (let p = 0; p < under.length; p += 4) {
        const a = over[p + 3] / 255;
        if (a <= 0) {
            continue;
        }
        const back = under[p + 3] / 255;
        if (keepAlpha && back === 0) {
            continue;
        }
        const out = keepAlpha ? back : a + (back * (1 - a));
        const k = keepAlpha ? a : a / out;
        under[p] += (over[p] - under[p]) * k;
        under[p + 1] += (over[p + 1] - under[p + 1]) * k;
        under[p + 2] += (over[p + 2] - under[p + 2]) * k;
        under[p + 3] = out * 255;
    }
    edit.write(at.box, under);
};

/** 整层换尺寸：裁剪、扩大画布（只挪位置）和改图像大小（重采样）都用它。 */
export const resized = (from: Surface, quad: Quad, width: number, height: number, sampling: Sampling): Surface => {
    const surface = new Surface(width, height);
    const box = from.bounds();
    if (!box) {
        return surface;
    }
    const map = (x: number, y: number): Point => ({
        x: quad[0].x + (x / from.width * (quad[1].x - quad[0].x)),
        y: quad[0].y + (y / from.height * (quad[3].y - quad[0].y))
    });
    const to = warp({width: box.width, height: box.height, data: from.read(box)}, [
        map(box.x, box.y), map(box.x + box.width, box.y),
        map(box.x + box.width, box.y + box.height), map(box.x, box.y + box.height)
    ], sampling, width, height);
    if (to) {
        const edit = new SurfaceEdit(surface);
        edit.write(to.box, to.data);
        edit.commit();
    }
    return surface;
};
