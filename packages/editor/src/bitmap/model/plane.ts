import {Point} from './select';
import {Box} from './surface';
import {Piece, Quad, isConvex} from './transform';

/**
 * 透视平面：在照片上点出一块矩形地面（或墙面）的四个角，就知道这个平面在空间里怎么摆。
 *
 * 图片按平面上的真实比例贴上去，近大远小；沿着平面取样，仿制图章也跟着透视走；从一条边还能拉出
 * 和它垂直的另一个平面。
 *
 * 平面上的坐标：横着是 0 到 ratio，竖着是 0 到 1，单位一样长，所以正方形贴上去还是正方形。
 */

type Vec = readonly [number, number, number];

const cross = (a: Vec, b: Vec): Vec => [(a[1] * b[2]) - (a[2] * b[1]), (a[2] * b[0]) - (a[0] * b[2]), (a[0] * b[1]) - (a[1] * b[0])];
const dot = (a: Vec, b: Vec): number => (a[0] * b[0]) + (a[1] * b[1]) + (a[2] * b[2]);
const lengthOf = (a: Vec): number => Math.hypot(a[0], a[1], a[2]);
/** a + b × k */
const plus = (a: Vec, b: Vec, k = 1): Vec => [a[0] + (b[0] * k), a[1] + (b[1] * k), a[2] + (b[2] * k)];

export class Plane {
    readonly quad: Quad;
    /** 平面真实的宽是高的几倍。 */
    readonly ratio: number;
    /** 三列：横轴、竖轴、左上角，画布坐标。 */
    private readonly h: readonly [Vec, Vec, Vec];
    private readonly back: readonly [Vec, Vec, Vec];
    private readonly det: number;
    private readonly focus: number;
    private readonly middle: Point;

    /** frame 是照片占的范围，当作镜头正对它的中心。 */
    constructor (quad: Quad, {x, y, width, height}: Box) {
        this.quad = quad;
        const [p0, p1, p2, p3] = quad;
        const [dx1, dy1, dx2, dy2] = [p1.x - p2.x, p1.y - p2.y, p3.x - p2.x, p3.y - p2.y];
        const [sx, sy] = [p0.x - p1.x + p2.x - p3.x, p0.y - p1.y + p2.y - p3.y];
        const d = (dx1 * dy2) - (dx2 * dy1);
        const g = ((sx * dy2) - (dx2 * sy)) / d;
        const k = ((dx1 * sy) - (sx * dy1)) / d;
        const [a, b, c]: [Vec, Vec, Vec] = [
            [p1.x - p0.x + (g * p1.x), p1.y - p0.y + (g * p1.y), g], [p3.x - p0.x + (k * p3.x), p3.y - p0.y + (k * p3.y), k], [p0.x, p0.y, 1]
        ];
        this.h = [a, b, c];
        this.det = dot(a, cross(b, c));
        this.back = [cross(b, c), cross(c, a), cross(a, b)];
        /*
         * 矩形的两条边在空间里垂直，由这一点反推镜头的焦距。
         * 有一组边在画面上平行时推不出来，用普通镜头的焦距。
         */
        this.middle = {x: x + (width / 2), y: y + (height / 2)};
        const [u, v] = [this.centred(a), this.centred(b)];
        const side = Math.max(width, height);
        const square = -((u[0] * v[0]) + (u[1] * v[1])) / (u[2] * v[2]);
        const focus = Math.sqrt(square);
        this.focus = Number.isFinite(focus) && focus > side * 0.35 && focus < side * 8 ? focus : side * 1.2;
        const ratio = lengthOf(this.lens(u)) / lengthOf(this.lens(v));
        this.ratio = Math.min(50, Math.max(0.02, ratio));
    }

    private centred (v: Vec): Vec {
        return [v[0] - (this.middle.x * v[2]), v[1] - (this.middle.y * v[2]), v[2]];
    }

    private lens (v: Vec): Vec {
        return [v[0] / this.focus, v[1] / this.focus, v[2]];
    }

    /** 画布上的一点落在平面的哪里；在地平线以上时是 null。 */
    toPlane (p: Point): Point | null {
        const at: Vec = [p.x, p.y, 1];
        const w = dot(this.back[2], at) / this.det;
        return w > 1e-9 ? {x: dot(this.back[0], at) / this.det / w * this.ratio, y: dot(this.back[1], at) / this.det / w} : null;
    }

    /** 平面上的一点落在画布的哪里；跑到镜头后面去了是 null。 */
    toImage (p: Point): Point | null {
        const at = plus(plus(this.h[2], this.h[0], p.x / this.ratio), this.h[1], p.y);
        return at[2] > 0.02 ? {x: at[0] / at[2], y: at[1] / at[2]} : null;
    }

    holds (p: Point): boolean {
        const at = this.toPlane(p);
        return at !== null && at.x >= 0 && at.y >= 0 && at.x <= this.ratio && at.y <= 1;
    }

    /** 画布 → 平面的矩阵，三行；第三行除掉前两行。 */
    get matrix (): readonly [Vec, Vec, Vec] {
        const scale = (v: Vec, k: number): Vec => [v[0] * k / this.det, v[1] * k / this.det, v[2] * k / this.det];
        return [scale(this.back[0], this.ratio), scale(this.back[1], 1), scale(this.back[2], 1)];
    }

    /** 把一条边（上、右、下、左）拖到 p：平面在自己的方向上变大变小，透视不变。拖过头时是 null。 */
    stretch (edge: number, p: Point): Quad | null {
        const at = this.toPlane(p);
        if (!at) {
            return null;
        }
        let [x0, y0, x1, y1] = [0, 0, this.ratio, 1];
        const least = 0.02;
        if (edge === 0) y0 = Math.min(at.y, y1 - least);
        else if (edge === 1) x1 = Math.max(at.x, x0 + least);
        else if (edge === 2) y1 = Math.max(at.y, y0 + least);
        else x0 = Math.min(at.x, x1 - least);
        return this.rect(x0, y0, x1, y1);
    }

    private rect (x0: number, y0: number, x1: number, y1: number): Quad | null {
        const corners = [{x: x0, y: y0}, {x: x1, y: y0}, {x: x1, y: y1}, {x: x0, y: y1}].map(p => this.toImage(p));
        return corners.every(Boolean) && isConvex(corners as unknown as Quad) ? corners as unknown as Quad : null;
    }

    /** 从一条边拉出和这个平面垂直的另一个，拉到 p 那么远。 */
    raise (edge: number, p: Point): Quad | null {
        const [u, v, t] = this.h.map(c => this.lens(this.centred(c)));
        const at = (x: number, y: number): Vec => plus(plus(t, u, x), v, y);
        const [a, b] = [[at(0, 0), at(1, 0)], [at(1, 0), at(1, 1)], [at(1, 1), at(0, 1)], [at(0, 1), at(0, 0)]][edge];
        const normal = cross(u, v);
        const n = plus([0, 0, 0], normal, lengthOf(plus(b, a, -1)) / lengthOf(normal));
        const middle = plus(plus([0, 0, 0], a, 0.5), b, 0.5);
        const [x, y] = [(p.x - this.middle.x) / this.focus, (p.y - this.middle.y) / this.focus];
        // 沿法线走多远，画面上离 p 最近。
        const [n1, d1, n2, d2] = [(x * middle[2]) - middle[0], n[0] - (x * n[2]), (y * middle[2]) - middle[1], n[1] - (y * n[2])];
        const far = ((n1 * d1) + (n2 * d2)) / ((d1 * d1) + (d2 * d2));
        const show = (q: Vec): Point | null => (q[2] > 0.02 * Math.abs(t[2]) ?
            {x: (q[0] / q[2] * this.focus) + this.middle.x, y: (q[1] / q[2] * this.focus) + this.middle.y} : null);
        const corners = [show(plus(a, n, far)), show(plus(b, n, far)), show(b), show(a)];
        if (!Number.isFinite(far) || !corners.every(Boolean)) {
            return null;
        }
        const quad = corners as Point[];
        return arranged(quad);
    }
}

/** 四个角按左上、右上、右下、左下排好；凑不成凸四边形、太小时是 null。 */
export const arranged = (points: readonly Point[]): Quad | null => {
    const [cx, cy] = [points.reduce((n, p) => n + p.x, 0) / 4, points.reduce((n, p) => n + p.y, 0) / 4];
    const round = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    const turns = [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(k => round[(i + k) % 4]) as unknown as Quad);
    // 上边：从左往右走，而且最靠上。
    const best = turns.reduce((a, b) => {
        const score = ([p, q]: Quad): number => ((p.y + q.y) / 2) - (Math.sign(q.x - p.x) * Math.abs(q.x - p.x));
        return score(b) < score(a) ? b : a;
    });
    const area = best.reduce((sum, p, i) => sum + ((p.x * best[(i + 1) % 4].y) - (best[(i + 1) % 4].x * p.y)), 0) / 2;
    return isConvex(best) && Math.abs(area) > 16 ? best : null;
};

/** 图片贴在平面的哪里：中心、大小、角度，都是平面上的单位。 */
export interface Pin {
    x: number;
    y: number;
    width: number;
    height: number;
    angle: number;
    /** 四面重复，铺满整个平面。 */
    tile: boolean;
}

export const pinCorners = ({x, y, width, height, angle}: Pin): Point[] => {
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([u, v]) => {
        const [px, py] = [u * width / 2, v * height / 2];
        return {x: x + (px * c) - (py * s), y: y + (px * s) + (py * c)};
    });
};

interface Level {
    width: number;
    height: number;
    data: Float32Array;
}

/** 一级比一级小一半，预乘。远处缩得很小，要用小的那几级，不然全是闪烁的杂点。 */
export const levelsOf = ({width, height, data}: Piece): Level[] => {
    const first = new Float32Array(data.length);
    for (let p = 0; p < data.length; p += 4) {
        const a = data[p + 3] / 255;
        first[p] = data[p] * a;
        first[p + 1] = data[p + 1] * a;
        first[p + 2] = data[p + 2] * a;
        first[p + 3] = data[p + 3];
    }
    const levels: Level[] = [{width, height, data: first}];
    for (let from = levels[0]; from.width > 1 || from.height > 1; from = levels[levels.length - 1]) {
        const [w, h] = [Math.max(1, from.width >> 1), Math.max(1, from.height >> 1)];
        const to = new Float32Array(w * h * 4);
        for (let y = 0; y < h; y++) {
            const [y0, y1] = [Math.floor(y * from.height / h), Math.max(Math.floor(y * from.height / h) + 1, Math.floor((y + 1) * from.height / h))];
            for (let x = 0; x < w; x++) {
                const [x0, x1] = [Math.floor(x * from.width / w), Math.max(Math.floor(x * from.width / w) + 1, Math.floor((x + 1) * from.width / w))];
                const share = 1 / ((x1 - x0) * (y1 - y0));
                for (let v = y0; v < y1; v++) {
                    for (let u = x0; u < x1; u++) {
                        for (let c = 0; c < 4; c++) {
                            to[(((y * w) + x) * 4) + c] += from.data[(((v * from.width) + u) * 4) + c] * share;
                        }
                    }
                }
            }
        }
        levels.push({width: w, height: h, data: to});
    }
    return levels;
};

/** 在 (s, t)（0–1）取一点，加进 sum。 */
const pickAt = ({width, height, data}: Level, s: number, t: number, wrap: boolean, weight: number, sum: Float64Array): void => {
    const [fx, fy] = [(s * width) - 0.5, (t * height) - 0.5];
    const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
    const [tx, ty] = [fx - ix, fy - iy];
    const on = (n: number, size: number): number => (wrap ? ((n % size) + size) % size : Math.min(size - 1, Math.max(0, n)));
    const [x0, x1] = [on(ix, width) * 4, on(ix + 1, width) * 4];
    const [y0, y1] = [on(iy, height) * width * 4, on(iy + 1, height) * width * 4];
    const [a, b, c, d] = [(1 - tx) * (1 - ty) * weight, tx * (1 - ty) * weight, (1 - tx) * ty * weight, tx * ty * weight];
    for (let n = 0; n < 4; n++) {
        sum[n] += (data[y0 + x0 + n] * a) + (data[y0 + x1 + n] * b) + (data[y1 + x0 + n] * c) + (data[y1 + x1 + n] * d);
    }
};

export interface PinLook {
    /** 每隔几个像素算一个：拖着的时候用 2，松手用 1。 */
    step: number;
    /** 像素画：不平滑。 */
    hard: boolean;
    /** 底图的明暗，和画布一样大；light 是贴上去之后跟着它变多少，0–1。 */
    shade: Uint8Array | null;
    light: number;
}

/** 把图片按 pin 贴到平面上。一点都没落进画布时是 null。 */
export const renderPin = (
    levels: readonly Level[], plane: Plane, pin: Pin, look: PinLook, width: number, height: number
): {box: Box; data: Uint8ClampedArray} | null => {
    const corners = pin.tile ? plane.quad : pinCorners(pin).map(p => plane.toImage(p));
    if (!corners.every(Boolean)) {
        return null;
    }
    const [xs, ys] = [(corners as Point[]).map(p => p.x), (corners as Point[]).map(p => p.y)];
    const [x0, y0] = [Math.max(0, Math.floor(Math.min(...xs)) - 1), Math.max(0, Math.floor(Math.min(...ys)) - 1)];
    const box = {
        x: x0, y: y0, width: Math.min(width, Math.ceil(Math.max(...xs)) + 1) - x0, height: Math.min(height, Math.ceil(Math.max(...ys)) + 1) - y0
    };
    if (box.width <= 0 || box.height <= 0) {
        return null;
    }
    const {step, hard, shade, light} = look;
    const [m0, m1, m2] = plane.matrix;
    const [c, s] = [Math.cos(pin.angle), Math.sin(pin.angle)];
    // 平面坐标 → 图片上的 0–1，和上面的矩阵并成一个。
    const along = plus(plus([0, 0, 0], m0, c / pin.width), m1, s / pin.width);
    const down = plus(plus([0, 0, 0], m0, -s / pin.height), m1, c / pin.height);
    const ms = plus(along, m2, 0.5 - (((pin.x * c) + (pin.y * s)) / pin.width));
    const mt = plus(down, m2, 0.5 - (((pin.y * c) - (pin.x * s)) / pin.height));
    const [first] = levels;
    const out = new Uint8ClampedArray(box.width * box.height * 4);
    const sum = new Float64Array(4);

    let mean = 0;
    if (shade && light > 0) {
        let count = 0;
        const [px, py] = [plane.quad.map(p => p.x), plane.quad.map(p => p.y)];
        for (let y = Math.max(0, Math.floor(Math.min(...py))); y < Math.min(height, Math.max(...py)); y += 4) {
            for (let x = Math.max(0, Math.floor(Math.min(...px))); x < Math.min(width, Math.max(...px)); x += 4) {
                if (plane.holds({x, y})) {
                    mean += shade[(y * width) + x];
                    count++;
                }
            }
        }
        mean = Math.max(8, mean / Math.max(1, count));
    }

    /** 离边有多远，换成盖住这个像素的多少。 */
    const cover = (value: number, size: number, slope: number): number => Math.min(1, Math.max(0, (Math.min(value, size - value) / Math.max(1e-9, slope)) + 0.5));
    for (let y = 0; y < box.height; y += step) {
        for (let x = 0; x < box.width; x += step) {
            const at: Vec = [box.x + x + (step / 2), box.y + y + (step / 2), 1];
            const w = dot(m2, at);
            if (w <= 1e-9) {
                continue;
            }
            const [u, v] = [dot(ms, at) / w, dot(mt, at) / w];
            const [ux, uy] = [(ms[0] - (u * m2[0])) / w, (ms[1] - (u * m2[1])) / w];
            const [vx, vy] = [(mt[0] - (v * m2[0])) / w, (mt[1] - (v * m2[1])) / w];
            let k = 1;
            if (pin.tile) {
                const [px, py] = [dot(m0, at) / w, dot(m1, at) / w];
                k = cover(px, plane.ratio, Math.hypot(m0[0] - (px * m2[0]), m0[1] - (px * m2[1])) / w) *
                    cover(py, 1, Math.hypot(m1[0] - (py * m2[0]), m1[1] - (py * m2[1])) / w);
            } else {
                k = cover(u, 1, Math.hypot(ux, uy)) * cover(v, 1, Math.hypot(vx, vy));
            }
            if (hard) {
                k = k >= 0.5 ? 1 : 0;
            }
            if (k <= 0) {
                continue;
            }
            sum.fill(0);
            // 这个像素在原图上盖住的一小片，横着多长、竖着多长。
            const [lx, ly] = [Math.hypot(ux * first.width, vx * first.height), Math.hypot(uy * first.width, vy * first.height)];
            const long = Math.max(lx, ly);
            if (hard || long <= 1) {
                pickAt(first, hard ? (Math.floor(u * first.width) + 0.5) / first.width : u, hard ? (Math.floor(v * first.height) + 0.5) / first.height : v, pin.tile, 1, sum);
            } else {
                // 斜着看地面时又窄又长：沿长的方向多取几点，近处才不会跟着糊。
                const short = Math.max(1, Math.min(lx, ly), long / 8);
                const count = Math.min(8, Math.ceil(long / short));
                const deep = Math.min(levels.length - 1, Math.log2(short));
                const low = Math.floor(deep);
                const [du, dv] = lx > ly ? [ux, vx] : [uy, vy];
                for (let n = 0; n < count; n++) {
                    const off = ((n + 0.5) / count) - 0.5;
                    pickAt(levels[low], u + (du * off), v + (dv * off), pin.tile, (1 - (deep - low)) / count, sum);
                    if (deep > low) pickAt(levels[low + 1], u + (du * off), v + (dv * off), pin.tile, (deep - low) / count, sum);
                }
            }
            if (sum[3] <= 0) {
                continue;
            }
            let bright = 255 / sum[3];
            if (mean) {
                const under = (shade as Uint8Array)[(Math.min(height - 1, box.y + y) * width) + Math.min(width - 1, box.x + x)];
                bright *= 1 - light + (light * Math.min(2, under / mean));
            }
            for (let j = y; j < Math.min(box.height, y + step); j++) {
                for (let i = x; i < Math.min(box.width, x + step); i++) {
                    const o = ((j * box.width) + i) * 4;
                    out[o] = sum[0] * bright;
                    out[o + 1] = sum[1] * bright;
                    out[o + 2] = sum[2] * bright;
                    out[o + 3] = sum[3] * k;
                }
            }
        }
    }
    return {box, data: out};
};

/** 把平面那一块拉正：好像站在正上方看。 */
export const straighten = (pixels: Uint8ClampedArray, width: number, height: number, plane: Plane): Piece => {
    const [a, b, c, d] = plane.quad;
    const wide = Math.max(Math.hypot(b.x - a.x, b.y - a.y), Math.hypot(c.x - d.x, c.y - d.y));
    const tall = Math.max(Math.hypot(d.x - a.x, d.y - a.y), Math.hypot(c.x - b.x, c.y - b.y));
    const size = Math.min(2048 / Math.max(plane.ratio, 1), Math.max(wide / plane.ratio, tall));
    const [w, h] = [Math.max(1, Math.round(size * plane.ratio)), Math.max(1, Math.round(size))];
    const [level] = [{width, height, data: levelsOf({width, height, data: pixels})[0].data}];
    const out = new Uint8ClampedArray(w * h * 4);
    const sum = new Float64Array(4);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const p = plane.toImage({x: (x + 0.5) / w * plane.ratio, y: (y + 0.5) / h});
            if (!p || p.x < 0 || p.y < 0 || p.x > width || p.y > height) {
                continue;
            }
            sum.fill(0);
            pickAt(level, p.x / width, p.y / height, false, 1, sum);
            if (sum[3] > 0) {
                out.set([sum[0] * 255 / sum[3], sum[1] * 255 / sum[3], sum[2] * 255 / sum[3], sum[3]], ((y * w) + x) * 4);
            }
        }
    }
    return {width: w, height: h, data: out};
};

/** 平面上这一点附近，一个单位在画面上有多少像素。 */
export const scaleAt = (plane: Plane, at: Point): number => {
    const [a, b, c] = [plane.toImage(at), plane.toImage({x: at.x + 0.01, y: at.y}), plane.toImage({x: at.x, y: at.y + 0.01})];
    return a && b && c ? Math.sqrt(Math.abs(((b.x - a.x) * (c.y - a.y)) - ((b.y - a.y) * (c.x - a.x)))) * 100 : 0;
};

/** 能拖的地方：四个角，再是上、右、下、左四条边的中点。 */
export const spotsOf = (plane: Plane): Point[] => [...plane.quad, ...[
    {x: plane.ratio / 2, y: 0}, {x: plane.ratio, y: 0.5}, {x: plane.ratio / 2, y: 1}, {x: 0, y: 0.5}
].map(p => plane.toImage(p) as Point)];
