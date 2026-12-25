import {distanceSquared} from './fill';
import {Graph} from './maxflow';

/**
 * 抠图：从一张图里分出主体，算出每个像素留多少。
 *
 * 分三步。先认主体：四边是同一种颜色就从四边铺开；不然按颜色给主体和背景各建一个模型，
 * 用最小割在颜色变化大的地方分开（GrabCut 的做法，缩小了做，再在边上按原尺寸重切一遍）。
 * 然后只留连着四边的背景，被主体包住的默认不动。最后细化边缘：边上的像素是主体色和背景色
 * 掺在一起的，找出两边各是什么颜色，反算出掺了多少，顺带把背景色去掉。
 *
 * 涂过的「保留」「去除」一直算数。
 */

export const KEEP = 1;
export const DROP = 2;

export interface CutOptions {
    /** 0–100，越大去掉得越多，50 是自动。 */
    power: number;
    /** 边缘细化的宽度，像素。 */
    edge: number;
    /** 被主体包住的背景也去掉。 */
    holes: boolean;
    /** 像素画：边缘只有留和不留。 */
    pixel: boolean;
    /** 选区已经选好了，只细化它的边。 */
    given?: boolean;
}

export interface CutInput {
    /** RGBA，不预乘。 */
    pixels: Uint8ClampedArray;
    width: number;
    height: number;
    /** 只在选区里找主体，外面都不要。 */
    area: Uint8Array | null;
    /** 涂过的地方：KEEP、DROP，没涂是 0。 */
    marks: Uint8Array | null;
    options: CutOptions;
}

export interface CutResult {
    /** 留多少，0–255，还没乘原来的不透明度。 */
    mask: Uint8Array;
    /** 边缘去掉背景色之后的颜色，不透明度和原图一样。 */
    pixels: Uint8ClampedArray;
    /** 认没认出主体；没认出时什么都不去掉。 */
    found: boolean;
}

type Rgb = readonly [number, number, number];

/* 颜色模型 ---------------------------------------------------------------- */

/** 模型里的一条：颜色三个，再加横竖位置（0–1）。 */
const STRIDE = 5;
/** 位置最少有这么宽：同样的黑，桌子上的和衣领上的分得开，又不至于只认一小块地方。 */
const PLACE = 0.03;

/** 几团高斯分布，描述一堆颜色大致在哪儿。 */
class Colours {
    /** 每团 14 个数：比重、五个均值、八个逆方差。热点，所以摊平了放。 */
    private readonly parts: Float64Array;

    constructor (data: Float32Array, wanted = 6) {
        const n = data.length / STRIDE;
        const k = Math.min(wanted, n);
        const from = (i: number, c: readonly number[]): number => {
            const p = i * STRIDE;
            return ((data[p] - c[0]) ** 2) + ((data[p + 1] - c[1]) ** 2) + ((data[p + 2] - c[2]) ** 2) +
                ((((data[p + 3] - c[3]) ** 2) + ((data[p + 4] - c[4]) ** 2)) * 2500);
        };
        // 起点挑彼此离得最远的几个，每次结果都一样。
        const centres: number[][] = [];
        const near = new Float32Array(n).fill(Infinity);
        for (let c = 0, at = 0; c < k; c++) {
            const seed = [...data.subarray(at * STRIDE, (at + 1) * STRIDE)];
            centres.push(seed);
            let far = -1;
            for (let i = 0; i < n; i++) {
                near[i] = Math.min(near[i], from(i, seed));
                if (near[i] > far) {
                    far = near[i];
                    at = i;
                }
            }
        }
        const own = new Uint8Array(n);
        for (let round = 0; round < 8; round++) {
            const sums = centres.map(() => [0, 0, 0, 0, 0, 0]);
            for (let i = 0; i < n; i++) {
                let best = Infinity;
                for (let c = 0; c < k; c++) {
                    const d = from(i, centres[c]);
                    if (d < best) {
                        best = d;
                        own[i] = c;
                    }
                }
                const sum = sums[own[i]];
                for (let v = 0; v < STRIDE; v++) sum[v] += data[(i * STRIDE) + v];
                sum[STRIDE]++;
            }
            sums.forEach((sum, c) => {
                if (sum[STRIDE]) centres[c] = sum.slice(0, STRIDE).map(v => v / sum[STRIDE]);
            });
        }
        const parts: number[] = [];
        for (let c = 0; c < k; c++) {
            const mean = centres[c];
            const m = [0, 0, 0, 0, 0, 0, 0, 0];
            let count = 0;
            for (let i = 0; i < n; i++) {
                if (own[i] === c) {
                    const p = i * STRIDE;
                    const [x, y, z, u, v] = [data[p] - mean[0], data[p + 1] - mean[1], data[p + 2] - mean[2], data[p + 3] - mean[3], data[p + 4] - mean[4]];
                    [x * x, x * y, x * z, y * y, y * z, z * z, u * u, v * v].forEach((w, at) => {
                        m[at] += w;
                    });
                    count++;
                }
            }
            if (!count) {
                continue;
            }
            // 加一点底，纯色也有宽度。
            const [xx, xy, xz, yy, yz, zz] = m.map((v, i) => (v / count) + (i === 0 || i === 3 || i === 5 ? 12 : 0));
            const [uu, vv] = [(m[6] / count) + PLACE, (m[7] / count) + PLACE];
            const [p, q, s] = [(yy * zz) - (yz * yz), (xz * yz) - (xy * zz), (xy * yz) - (xz * yy)];
            const det = (xx * p) + (xy * q) + (xz * s);
            parts.push(count / n / Math.sqrt(det * uu * vv) * PLACE, ...mean, p / det, 2 * q / det, 2 * s / det,
                ((xx * zz) - (xz * xz)) / det, 2 * ((xy * xz) - (xx * yz)) / det, ((xx * yy) - (xy * xy)) / det, 1 / uu, 1 / vv);
        }
        this.parts = Float64Array.from(parts);
    }

    /** 这个颜色出现在这里有多不像：越大越不像。 */
    cost (r: number, g: number, b: number, u: number, v: number): number {
        let sum = 1e-18;
        const {parts: p} = this;
        for (let n = 0; n < p.length; n += 14) {
            const x = r - p[n + 1];
            const y = g - p[n + 2];
            const z = b - p[n + 3];
            const s = u - p[n + 4];
            const t = v - p[n + 5];
            const d = (x * ((x * p[n + 6]) + (y * p[n + 7]) + (z * p[n + 8]))) + (y * ((y * p[n + 9]) + (z * p[n + 10]))) +
                (z * z * p[n + 11]) + (s * s * p[n + 12]) + (t * t * p[n + 13]);
            if (d < 80) sum += p[n] * Math.exp(-0.5 * d);
        }
        return -Math.log(sum);
    }
}

/* 小工具 ------------------------------------------------------------------ */

const median = (values: number[]): number => values.sort((a, b) => a - b)[values.length >> 1] ?? 0;

/** 从 seeds 沿 open 四连通地铺开。 */
const flood = (open: Uint8Array, seeds: Uint8Array, width: number): Uint8Array => {
    const out = new Uint8Array(open.length);
    const stack = new Int32Array(open.length);
    let n = 0;
    const visit = (i: number): void => {
        if (open[i] && !out[i]) {
            out[i] = 1;
            stack[n++] = i;
        }
    };
    for (let i = 0; i < seeds.length; i++) {
        if (seeds[i]) visit(i);
    }
    while (n) {
        const i = stack[--n];
        const x = i % width;
        if (x) visit(i - 1);
        if (x < width - 1) visit(i + 1);
        if (i >= width) visit(i - width);
        if (i < open.length - width) visit(i + width);
    }
    return out;
};

/** 去掉零碎的小块：比最大那块小得多、又没涂过「保留」的。 */
const tidy = (keep: Uint8Array, width: number, marks: Uint8Array | null): void => {
    const seen = new Uint8Array(keep.length);
    const stack = new Int32Array(keep.length);
    const parts: {cells: Int32Array; held: boolean}[] = [];
    for (let s = 0; s < keep.length; s++) {
        if (!keep[s] || seen[s]) {
            continue;
        }
        let end = 0;
        let held = false;
        seen[s] = 1;
        stack[end++] = s;
        for (let at = 0; at < end; at++) {
            const i = stack[at];
            held ||= marks?.[i] === KEEP;
            const x = i % width;
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const j = i + (dy * width) + dx;
                    if (x + dx >= 0 && x + dx < width && j >= 0 && j < keep.length && keep[j] && !seen[j]) {
                        seen[j] = 1;
                        stack[end++] = j;
                    }
                }
            }
        }
        parts.push({cells: stack.slice(0, end), held});
    }
    const most = parts.reduce((n, p) => Math.max(n, p.cells.length), 0);
    for (const {cells, held} of parts) {
        if (!held && cells.length < most / 500) {
            cells.forEach(i => {
                keep[i] = 0;
            });
        }
    }
};

interface Small {
    width: number;
    height: number;
    /** 三个一组。 */
    rgb: Float32Array;
    /** 有没有东西。 */
    solid: Uint8Array;
    marks: Uint8Array;
    inside: Uint8Array;
}

const shrink = ({pixels, width, height, area, marks}: CutInput, most: number): Small => {
    const scale = Math.min(1, most / Math.max(width, height));
    const [w, h] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
    const sums = new Float64Array(w * h * 5);
    const out: Small = {
        width: w, height: h, rgb: new Float32Array(w * h * 3), solid: new Uint8Array(w * h), marks: new Uint8Array(w * h), inside: new Uint8Array(w * h)
    };
    const kept = new Uint16Array(w * h * 2);
    for (let y = 0, i = 0; y < height; y++) {
        const row = Math.min(h - 1, Math.floor(y * h / height)) * w;
        for (let x = 0; x < width; x++, i++) {
            const at = row + Math.min(w - 1, Math.floor(x * w / width));
            const alpha = pixels[(i * 4) + 3];
            const s = at * 5;
            sums[s] += pixels[i * 4] * alpha;
            sums[s + 1] += pixels[(i * 4) + 1] * alpha;
            sums[s + 2] += pixels[(i * 4) + 2] * alpha;
            sums[s + 3] += alpha;
            sums[s + 4]++;
            out.inside[at] ||= !area || area[i] >= 128 ? 1 : 0;
            if (marks?.[i]) kept[(at * 2) + marks[i] - 1]++;
        }
    }
    for (let i = 0; i < w * h; i++) {
        const alpha = sums[(i * 5) + 3];
        out.solid[i] = alpha / sums[(i * 5) + 4] >= 128 ? 1 : 0;
        for (let c = 0; c < 3; c++) {
            out.rgb[(i * 3) + c] = alpha ? sums[(i * 5) + c] / alpha : 0;
        }
        const [keep, drop] = [kept[i * 2], kept[(i * 2) + 1]];
        out.marks[i] = keep || drop ? keep >= drop ? KEEP : DROP : 0;
    }
    return out;
};

/** 图的四边（有选区时是选区的边，外面有东西就用外面的）：那里多半是背景。 */
const rimOf = (solid: Uint8Array, inside: Uint8Array, width: number, height: number, thick: number): Uint8Array => {
    const rim = new Uint8Array(solid.length);
    const cut = inside.some(v => !v);
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            if (solid[i]) {
                rim[i] = cut ? inside[i] ? 0 : 1 : Math.min(x, y, width - 1 - x, height - 1 - y) < thick ? 1 : 0;
            }
        }
    }
    if (cut) {
        // 选区贴着图边、外面什么都没有：退回选区最里面那一圈。
        const distance = distanceSquared(inside.map(v => (v ? 0 : 1)), width, height);
        for (let y = 0, i = 0; y < height; y++) {
            for (let x = 0; x < width; x++, i++) {
                if (inside[i] && solid[i] && Math.min(Math.sqrt(distance[i]) - 1, x, y, width - 1 - x, height - 1 - y) < thick) rim[i] = 1;
            }
        }
    }
    return rim;
};

/* 认主体 ------------------------------------------------------------------ */

/** 四边是不是同一种颜色；是就给出这个颜色和它的起伏。 */
const flatOf = (pixels: Uint8ClampedArray, rim: Uint8Array): {colour: Rgb; spread: number} | null => {
    const seen: number[] = [];
    const total = rim.reduce((n, v) => n + v, 0);
    const step = Math.max(1, Math.floor(total / 6000));
    for (let i = 0, n = 0; i < rim.length; i++) {
        if (rim[i] && n++ % step === 0) seen.push(i * 4);
    }
    if (seen.length < 4) {
        return null;
    }
    const colour = [0, 1, 2].map(c => median(seen.map(i => pixels[i + c]))) as unknown as Rgb;
    const away = seen.map(i => Math.max(...colour.map((v, c) => Math.abs(pixels[i + c] - v))));
    const close = away.filter(d => d <= 16).sort((a, b) => a - b);
    // 主体可以碰到边，所以不要求四边全是它。
    return close.length < away.length * 0.62 ? null : {colour, spread: close[Math.floor(close.length * 0.95)] ?? 0};
};

const strength = (power: number): number => 2 ** ((power - 50) / 22);

/** 颜色相近就连着去掉。返回 1 是留下。 */
const cutFlat = (input: CutInput, flat: {colour: Rgb; spread: number}, rim: Uint8Array): Uint8Array => {
    const {pixels, width, height, area, marks, options} = input;
    const size = width * height;
    const limit = (options.pixel ? Math.max(2, flat.spread * 1.5) : Math.min(48, 16 + (flat.spread * 1.8))) * strength(options.power);
    const open = new Uint8Array(size);
    const near = (i: number, colours: readonly Rgb[]): boolean =>
        colours.some(c => Math.max(Math.abs(pixels[i * 4] - c[0]), Math.abs(pixels[(i * 4) + 1] - c[1]), Math.abs(pixels[(i * 4) + 2] - c[2])) <= limit);
    // 涂过「去除」的颜色也一起去：阴影、另一块底色。
    const more: Rgb[] = [];
    if (marks) {
        const colours = new Map<number, {n: number; sum: number[]}>();
        for (let i = 0; i < size; i++) {
            if (marks[i] === DROP && pixels[(i * 4) + 3] > 128) {
                const [r, g, b] = [pixels[i * 4], pixels[(i * 4) + 1], pixels[(i * 4) + 2]];
                const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
                const bin = colours.get(key) ?? {n: 0, sum: [0, 0, 0]};
                bin.n++;
                [r, g, b].forEach((v, c) => {
                    bin.sum[c] += v;
                });
                colours.set(key, bin);
            }
        }
        const all = [...colours.values()].sort((a, b) => b.n - a.n);
        const total = all.reduce((n, bin) => n + bin.n, 0);
        all.filter(bin => bin.n > total * 0.15).slice(0, 4).forEach(({n, sum}) => more.push([sum[0] / n, sum[1] / n, sum[2] / n]));
    }
    const like = new Uint8Array(size);
    const start = new Uint8Array(size);
    const again = new Uint8Array(size);
    const extra = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
        const none = pixels[(i * 4) + 3] < 8;
        const out = none || (area !== null && area[i] < 128);
        like[i] = out || near(i, [flat.colour]) ? 1 : 0;
        open[i] = like[i] && marks?.[i] !== KEEP ? 1 : 0;
        start[i] = out || rim[i] ? 1 : 0;
        if (marks?.[i] === DROP) {
            open[i] = start[i] = again[i] = 1;
        }
        extra[i] = marks?.[i] !== KEEP && (again[i] || (more.length && near(i, more))) ? 1 : 0;
    }
    let gone = options.holes ? open.slice() : flood(open, start, width);
    if (marks?.some((v, i) => v === KEEP && like[i])) {
        gone = holdGap(input, open, gone);
    }
    if (more.length) {
        flood(extra, again, width).forEach((v, i) => {
            if (v) gone[i] = 1;
        });
    }
    return gone.map((v, i) => (v && marks?.[i] !== KEEP ? 0 : 1));
};

/**
 * 涂了「保留」的地方颜色和背景一样（白衣服、白底，线稿断了一截）：在连着背景的口子最窄处断开。
 */
const holdGap = (input: CutInput, open: Uint8Array, gone: Uint8Array): Uint8Array => {
    const {width, height, marks} = input;
    const small = shrink(input, 360);
    const {width: w, height: h} = small;
    const [sx, sy] = [width / w, height / h];
    const blocks = new Uint16Array(w * h);
    const lost = new Uint16Array(w * h);
    const total = new Uint16Array(w * h);
    for (let y = 0, i = 0; y < height; y++) {
        const row = Math.min(h - 1, Math.floor(y / sy)) * w;
        for (let x = 0; x < width; x++, i++) {
            const at = row + Math.min(w - 1, Math.floor(x / sx));
            total[at]++;
            blocks[at] += open[i] || marks?.[i] === KEEP ? 0 : 1;
            lost[at] += gone[i];
        }
    }
    const graph = new Graph(w * h, w * h * 4);
    const wall = (i: number): boolean => blocks[i] * 5 > total[i];
    for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i++) {
            const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
            graph.pull(i, small.marks[i] === KEEP ? 1e8 : 0, small.marks[i] !== KEEP && lost[i] && (edge || small.marks[i] === DROP || !small.inside[i]) ? 1e8 : 0);
            // 线上断开不要钱。
            const cost = (j: number, k: number): number => (wall(i) || wall(j) ? 1 : k);
            if (x + 1 < w) graph.link(i, i + 1, cost(i + 1, 100));
            if (y + 1 < h) {
                graph.link(i, i + w, cost(i + w, 100));
                if (x) graph.link(i, i + w - 1, cost(i + w - 1, 71));
                if (x + 1 < w) graph.link(i, i + w + 1, cost(i + w + 1, 71));
            }
        }
    }
    const held = graph.solve();
    return gone.map((v, i) => {
        const at = (Math.min(h - 1, Math.floor(Math.floor(i / width) / sy)) * w) + Math.min(w - 1, Math.floor((i % width) / sx));
        return v && !held[at] ? 1 : 0;
    });
};

const SMOOTH = 50;
const UNIT = 64;

/** 相邻两点颜色差得越大，在这里分开越便宜。 */
const contrast = (differ: number, soft: number, apart: number): number => ((SMOOTH * Math.exp(-differ * soft)) + 1.5) / apart * UNIT;

/** 按颜色模型分。返回 1 是留下；认不出时是 null。 */
const cutPhoto = (input: CutInput): Uint8Array | null => {
    const {pixels, width, height, area, marks, options} = input;
    const small = shrink(input, options.pixel ? 512 : 320);
    const {width: w, height: h, rgb, solid, inside} = small;
    const size = w * h;
    const rim = rimOf(solid, inside, w, h, Math.max(1, Math.round(Math.min(w, h) * 0.02)));
    const sure = rim.map((v, i) => (v || !solid[i] || !inside[i] ? 1 : 0));

    /*
     * 碰到边的主体（半身像）不能当成背景。把四边的颜色分几团：某一团几乎只出现在一条边的
     * 中间，那多半是主体伸出去了。
     */
    if (!area) {
        const cells = [...rim.keys()].filter(i => rim[i]);
        const bins = new Map<number, {sides: number[]; cells: number[]}>();
        cells.forEach(i => {
            const [x, y] = [(i % w) / w, Math.floor(i / w) / h];
            const key = ((rgb[i * 3] >> 5) << 6) | ((rgb[(i * 3) + 1] >> 5) << 3) | (rgb[(i * 3) + 2] >> 5);
            const bin = bins.get(key) ?? {sides: [0, 0, 0, 0], cells: []};
            const mid = (v: number): boolean => v > 0.12 && v < 0.88;
            const side = [y, 1 - x, 1 - y, x].reduce((best, v, n, all) => (v < all[best] ? n : best), 0);
            if (mid(side % 2 ? y : x)) bin.sides[side]++;
            bin.cells.push(i);
            bins.set(key, bin);
        });
        // 颜色接得上的算一团：渐变的背景会连成绕四边一圈的一大团。
        const all = [...bins.values()].map(bin => ({
            ...bin, mean: [0, 1, 2].map(c => bin.cells.reduce((n, i) => n + rgb[(i * 3) + c], 0) / bin.cells.length)
        }));
        const left = new Set(all);
        for (const seed of all) {
            if (!left.delete(seed)) {
                continue;
            }
            const group = [seed];
            for (const one of group) {
                for (const other of left) {
                    if (Math.hypot(...one.mean.map((v, c) => v - other.mean[c])) < 34) {
                        left.delete(other);
                        group.push(other);
                    }
                }
            }
            const sides = [0, 1, 2, 3].map(side => group.reduce((n, bin) => n + bin.sides[side], 0));
            const count = group.reduce((n, bin) => n + bin.cells.length, 0);
            const most = Math.max(...sides);
            // 上边中间的多半还是背景（天、灯），只信左右下。
            if (most > count * 0.9 && count < cells.length * 0.3 && sides[0] !== most) {
                group.forEach(bin => bin.cells.forEach(i => {
                    sure[i] = rim[i] = 0;
                }));
            }
        }
    }
    for (let i = 0; i < size; i++) {
        if (small.marks[i]) sure[i] = small.marks[i] === DROP ? 1 : 0;
    }

    const pickRgb = (test: (i: number) => boolean): Float32Array => {
        const cells: number[] = [];
        for (let i = 0; i < size; i++) {
            if (solid[i] && test(i)) {
                // 涂过的只有一小条，多算几遍才说得上话。
                for (let n = small.marks[i] ? 6 : 1; n > 0; n--) cells.push(i);
            }
        }
        // 几千个样本就够建模型了。
        const step = Math.max(1, cells.length / 6000);
        const found = new Float32Array(Math.floor(cells.length / step) * STRIDE);
        for (let n = 0; n < found.length / STRIDE; n++) {
            const i = cells[Math.floor(n * step)];
            found.set([rgb[i * 3], rgb[(i * 3) + 1], rgb[(i * 3) + 2], (i % w) / w, Math.floor(i / w) / h], n * STRIDE);
        }
        return found;
    };
    if (small.marks.includes(KEEP) && !area) {
        // 涂了「保留」：四边里和它像的也可能是主体，不能一口咬定是背景。
        const mine = new Colours(pickRgb(i => small.marks[i] === KEEP));
        const own = [...small.marks.keys()].filter(i => small.marks[i] === KEEP && solid[i]);
        const near = (i: number): number => mine.cost(rgb[i * 3], rgb[(i * 3) + 1], rgb[(i * 3) + 2], 0.5, 0.5);
        const usual = own.map(near).sort((a, b) => a - b)[Math.floor(own.length * 0.9)] ?? 0;
        for (let i = 0; i < size; i++) {
            if (rim[i] && small.marks[i] !== DROP && near(i) < usual + 1) sure[i] = rim[i] = 0;
        }
    }
    const first = pickRgb(i => (Boolean(rim[i]) || small.marks[i] === DROP) && small.marks[i] !== KEEP);
    if (first.length < STRIDE * 4) {
        return null;
    }
    let ground = new Colours(first);
    const costs = (model: Colours): Float32Array => {
        const out = new Float32Array(size);
        for (let i = 0; i < size; i++) {
            if (solid[i]) out[i] = model.cost(rgb[i * 3], rgb[(i * 3) + 1], rgb[(i * 3) + 2], (i % w) / w, Math.floor(i / w) / h);
        }
        return out;
    };
    let away = costs(ground);
    const usual = [...rim.keys()].filter(i => rim[i]).map(i => away[i]).sort((a, b) => a - b);
    const line = (usual[Math.floor(usual.length * 0.92)] ?? 0) + 1;
    let keep = new Uint8Array(size).map((_, i) => (small.marks[i] === KEEP || (solid[i] && !sure[i] && away[i] > line) ? 1 : 0));
    const cells = solid.reduce((n, v, i) => n + (v && inside[i] ? 1 : 0), 0);
    const count = (): number => keep.reduce((n, v) => n + v, 0);
    if (count() < cells * 0.015) {
        // 主体和背景颜色差不多：先当中间那一块是主体，再慢慢收。
        keep = keep.map((v, i) => {
            const [x, y] = [((i % w) / w) - 0.5, (Math.floor(i / w) / h) - 0.5];
            return v || (solid[i] && !sure[i] && Math.hypot(x, y) < 0.3) ? 1 : 0;
        });
    }

    let sum = 0;
    let pairs = 0;
    const gap = (i: number, j: number): number =>
        ((rgb[i * 3] - rgb[j * 3]) ** 2) + ((rgb[(i * 3) + 1] - rgb[(j * 3) + 1]) ** 2) + ((rgb[(i * 3) + 2] - rgb[(j * 3) + 2]) ** 2);
    for (let i = 0; i < size - w; i++) {
        if (i % w) {
            sum += gap(i, i - 1) + gap(i, i + w);
            pairs += 2;
        }
    }
    const soft = 1 / Math.max(1, 2 * sum / Math.max(1, pairs));
    const bias = (options.power - 50) / 50 * 6;
    let figure: Colours | null = null;
    for (let round = 0; round < 4; round++) {
        const own = pickRgb(i => Boolean(keep[i]));
        if (own.length < STRIDE * 4) {
            break;
        }
        figure = new Colours(own);
        if (round) {
            ground = new Colours(pickRgb(i => !keep[i]));
            away = costs(ground);
        }
        const close = costs(figure);
        const graph = new Graph(size, size * 4);
        for (let y = 0, i = 0; y < h; y++) {
            for (let x = 0; x < w; x++, i++) {
                const middle = ((((x / w) - 0.5) ** 2) + (((y / h) - 0.5) ** 2)) * 3;
                if (small.marks[i] === KEEP) {
                    graph.pull(i, 1e8, 0);
                } else if (sure[i]) {
                    graph.pull(i, 0, 1e8);
                } else {
                    graph.pull(i, Math.min(60, Math.max(0, away[i])) * UNIT, Math.max(0, Math.min(60, close[i]) + bias + middle) * UNIT);
                }
                if (x + 1 < w) graph.link(i, i + 1, contrast(gap(i, i + 1), soft, 1));
                if (y + 1 < h) {
                    graph.link(i, i + w, contrast(gap(i, i + w), soft, 1));
                    if (x) graph.link(i, i + w - 1, contrast(gap(i, i + w - 1), soft, Math.SQRT2));
                    if (x + 1 < w) graph.link(i, i + w + 1, contrast(gap(i, i + w + 1), soft, Math.SQRT2));
                }
            }
        }
        const next = graph.solve();
        const changed = next.reduce((n, v, i) => n + (v === keep[i] ? 0 : 1), 0);
        keep = next as Uint8Array<ArrayBuffer>;
        if (changed < size / 2000) {
            break;
        }
    }
    const left = count();
    if (!figure || left < cells * 0.004 || left > cells * 0.985) {
        return null;
    }

    /* 回到原尺寸：边两侧几个像素重切一遍。 */
    const full = new Uint8Array(width * height);
    for (let y = 0, i = 0; y < height; y++) {
        const row = Math.min(h - 1, Math.floor(y * h / height)) * w;
        for (let x = 0; x < width; x++, i++) {
            full[i] = keep[row + Math.min(w - 1, Math.floor(x * w / width))];
        }
    }
    const hard = (i: number): number => (marks?.[i] === KEEP ? 1 : marks?.[i] === DROP || pixels[(i * 4) + 3] < 8 || (area && area[i] < 128) ? 0 : -1);
    if (w !== width || h !== height) {
        const reach = Math.ceil(width / w * 1.8) ** 2;
        const [inner, outer] = [distanceSquared(full.map(v => 1 - v), width, height), distanceSquared(full, width, height)];
        const ids = new Int32Array(full.length).fill(-1);
        const band: number[] = [];
        for (let i = 0; i < full.length; i++) {
            if (inner[i] <= reach && outer[i] <= reach) {
                ids[i] = band.length;
                band.push(i);
            }
        }
        const differ = (i: number, j: number): number =>
            ((pixels[i * 4] - pixels[j * 4]) ** 2) + ((pixels[(i * 4) + 1] - pixels[(j * 4) + 1]) ** 2) + ((pixels[(i * 4) + 2] - pixels[(j * 4) + 2]) ** 2);
        const graph = new Graph(band.length, band.length * 4);
        band.forEach((i, id) => {
            const [r, g, b, u, v] = [pixels[i * 4], pixels[(i * 4) + 1], pixels[(i * 4) + 2], (i % width) / width, Math.floor(i / width) / height];
            const set = hard(i);
            graph.pull(id, set === 1 ? 1e8 : set === 0 ? 0 : Math.min(60, Math.max(0, ground.cost(r, g, b, u, v))) * UNIT,
                set === 0 ? 1e8 : set === 1 ? 0 : Math.max(0, Math.min(60, (figure as Colours).cost(r, g, b, u, v)) + bias) * UNIT);
            const x = i % width;
            const join = (j: number, apart: number, forward: boolean): void => {
                if (j < 0 || j >= full.length) {
                    return;
                }
                const cost = contrast(differ(i, j), soft, apart);
                if (ids[j] < 0) {
                    graph.pull(id, full[j] ? cost : 0, full[j] ? 0 : cost);
                } else if (forward) {
                    graph.link(id, ids[j], cost);
                }
            };
            if (x) {
                join(i - 1, 1, false);
                join(i + width - 1, Math.SQRT2, true);
            }
            if (x + 1 < width) {
                join(i + 1, 1, true);
                join(i + width + 1, Math.SQRT2, true);
            }
            join(i - width, 1, false);
            join(i + width, 1, true);
        });
        graph.solve().forEach((v, id) => {
            full[band[id]] = v;
        });
    }
    for (let i = 0; i < full.length; i++) {
        const set = hard(i);
        if (set >= 0) full[i] = set;
    }
    if (!options.holes) {
        // 被包住的背景不动；涂过「去除」的地方照样去掉。
        const start = new Uint8Array(full.length);
        for (let y = 0, i = 0; y < height; y++) {
            for (let x = 0; x < width; x++, i++) {
                start[i] = x === 0 || y === 0 || x === width - 1 || y === height - 1 || hard(i) === 0 ? 1 : 0;
            }
        }
        flood(full.map(v => 1 - v), start, width).forEach((v, i) => {
            full[i] = v ? 0 : 1;
        });
    }
    return full;
};

/* 边缘 -------------------------------------------------------------------- */

const WAYS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;

/**
 * 透明只能从外面一路透进来：隔着一圈不透明的，里面颜色再像背景也还是主体（黑描边里的白脸）。
 */
const fillIn = (alpha: Uint8Array, gone: Uint8Array, width: number): void => {
    const level = new Int16Array(alpha.length).fill(-1);
    const queues: number[][] = Array.from({length: 256}, () => []);
    for (let i = 0; i < alpha.length; i++) {
        if (gone[i]) {
            level[i] = alpha[i];
            queues[alpha[i]].push(i);
        }
    }
    for (let v = 0; v < 256; v++) {
        const queue = queues[v];
        for (let n = 0; n < queue.length; n++) {
            const i = queue[n];
            const x = i % width;
            for (const j of [x ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
                if (j >= 0 && j < alpha.length && level[j] < 0) {
                    level[j] = Math.max(v, alpha[j]);
                    queues[level[j]].push(j);
                }
            }
        }
    }
    for (let i = 0; i < alpha.length; i++) {
        if (level[i] >= 0) alpha[i] = level[i];
    }
};

/**
 * 边上的像素掺了两种颜色：往八个方向找主体色和背景色，挑出最能解释它的一对，反算掺了多少。
 *
 * 细线整条都在边带里，够不到里面的主体色，就用路上离背景色最远的那个像素。
 * 背景是一种鲜艳的颜色（绿幕）时，掺进去一眼就看得出，沿毛边往里多找一段；白底、灰底不行，会把高光当成背景。
 */
const refine = ({pixels, width, height, marks}: CutInput, keep: Uint8Array, edge: number, flat: Rgb | null, out: CutResult): void => {
    const inner = distanceSquared(keep.map(v => 1 - v), width, height);
    const outer = distanceSquared(keep, width, height);
    const vivid = flat !== null && Math.max(...flat) - Math.min(...flat) > 60;
    const [deep, wide] = [Math.max(1.5, edge * (vivid ? 7 : flat ? 1.4 : 1)) ** 2, edge * edge];
    const far = Math.ceil(Math.sqrt(deep) * 1.4 + edge) + 4;
    const stride = Math.max(1, Math.round(far / 20));
    const {mask, pixels: colours} = out;
    const raw = new Float32Array(width * height);
    const band: number[] = [];
    const away = (i: number, r: number, g: number, b: number): number =>
        ((pixels[i] - r) ** 2) + ((pixels[i + 1] - g) ** 2) + ((pixels[i + 2] - b) ** 2);
    for (let i = 0; i < keep.length; i++) {
        raw[i] = keep[i];
        if (pixels[(i * 4) + 3] >= 8 && !marks?.[i] && (keep[i] ? inner[i] <= deep : outer[i] <= wide)) {
            band.push(i);
        }
    }
    for (const i of band) {
        const p = i * 4;
        const [x, y] = [i % width, Math.floor(i / width)];
        const [r, g, b] = [pixels[p], pixels[p + 1], pixels[p + 2]];
        const fores: number[] = [];
        const backs: number[] = [];
        const steps: number[] = [];
        for (const [dx, dy] of WAYS) {
            let fore = -1;
            let back = -1;
            let best = -1;
            let strong = -1;
            const base = flat ?? [r, g, b];
            // 近处一格一格看，远处隔几格看一次：大图上的毛边要走很远。
            for (let n = 1; n <= far && (fore < 0 || back < 0); n += n < 8 ? 1 : stride) {
                const [u, v] = [x + (dx * n), y + (dy * n)];
                if (u < 0 || v < 0 || u >= width || v >= height) {
                    break;
                }
                const j = (v * width) + u;
                if (pixels[(j * 4) + 3] < 128) {
                    continue;
                }
                if (keep[j]) {
                    if (fore < 0) {
                        const d = away(j * 4, base[0], base[1], base[2]);
                        if (d > strong) {
                            strong = d;
                            best = j;
                        }
                        if (inner[j] > deep) {
                            fore = best = j;
                            steps.push(n);
                        }
                    }
                } else if (back < 0 && outer[j] > wide) {
                    back = j;
                }
            }
            if (fore >= 0) {
                fores.push(fore * 4);
            } else if (best >= 0) {
                fores.push(best * 4);
                steps.push(far);
            }
            if (back >= 0) backs.push(back * 4);
        }
        if (!fores.length || (!backs.length && !flat)) {
            continue;
        }
        let least = Infinity;
        let alpha = keep[i];
        let trust = 0;
        let pair: [number[], number[]] | null = null;
        for (let f = 0; f < fores.length; f++) {
            const fore = fores[f];
            const F = [pixels[fore], pixels[fore + 1], pixels[fore + 2]];
            for (let n = 0; n < (flat ? 1 : backs.length); n++) {
                const back = backs[n];
                const B = flat ? [...flat] : [pixels[back], pixels[back + 1], pixels[back + 2]];
                const [vx, vy, vz] = [F[0] - B[0], F[1] - B[1], F[2] - B[2]];
                const span = (vx * vx) + (vy * vy) + (vz * vz);
                if (span < 60) {
                    continue;
                }
                const a = Math.min(1, Math.max(0, (((r - B[0]) * vx) + ((g - B[1]) * vy) + ((b - B[2]) * vz)) / span));
                const miss = ((r - B[0] - (a * vx)) ** 2) + ((g - B[1] - (a * vy)) ** 2) + ((b - B[2] - (a * vz)) ** 2);
                const score = miss + (steps[f] / far * 40);
                if (score < least) {
                    least = score;
                    alpha = a;
                    // 两边颜色太近、或者这个颜色根本不在两者之间：信前面分好的。
                    trust = span / (span + 500) * Math.exp(-miss / (1200 + (span * 0.1)));
                    pair = [F, B];
                }
            }
        }
        if (!pair) {
            continue;
        }
        const value = (alpha * trust) + (keep[i] * (1 - trust));
        raw[i] = value;
        const [F, B] = pair;
        for (let c = 0; c < 3; c++) {
            const pure = (pixels[p + c] - ((1 - alpha) * B[c])) / Math.max(alpha, 0.1);
            const clean = (Math.min(255, Math.max(0, pure)) * alpha) + (F[c] * (1 - alpha));
            colours[p + c] = Math.round((clean * trust) + (pixels[p + c] * (1 - trust)));
        }
    }
    for (let i = 0; i < raw.length; i++) {
        mask[i] = Math.round(raw[i] * 255);
    }
    fillIn(mask, keep.map(v => 1 - v), width);
    // 照片有噪点，边带里稍微抹匀；线条的边已经够准，不动。
    if (!flat) {
        for (const i of band) {
            const x = i % width;
            let sum = 0;
            let total = 0;
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const j = i + (dy * width) + dx;
                    if (x + dx >= 0 && x + dx < width && j >= 0 && j < raw.length) {
                        const weight = (dx ? 1 : 2) * (dy ? 1 : 2);
                        sum += raw[j] * weight;
                        total += weight;
                    }
                }
            }
            mask[i] = Math.round(sum / total * 255);
        }
    }
};

/** 已经是抠好的图：四周多半是透明的，没有背景可去。 */
const isCut = ({pixels, width, height}: CutInput): boolean => {
    let [clear, total] = [0, 0];
    const look = (i: number): void => {
        total++;
        clear += pixels[(i * 4) + 3] < 128 ? 1 : 0;
    };
    for (let x = 0; x < width; x++) {
        look(x);
        look(((height - 1) * width) + x);
    }
    for (let y = 0; y < height; y++) {
        look(y * width);
        look((y * width) + width - 1);
    }
    return clear > total * 0.5;
};

/** 四边是一种颜色：按颜色去背景又快又准，不用请模型。 */
export const isPlain = ({pixels, width, height}: Pick<CutInput, 'pixels' | 'width' | 'height'>): boolean => {
    const solid = new Uint8Array(width * height).map((_, i) => (pixels[(i * 4) + 3] >= 128 ? 1 : 0));
    const inside = new Uint8Array(width * height).fill(1);
    return flatOf(pixels, rimOf(solid, inside, width, height, Math.max(1, Math.round(Math.min(width, height) * 0.006)))) !== null;
};

export const cutout = (input: CutInput): CutResult => {
    const {pixels, width, height, area, marks, options} = input;
    const out: CutResult = {mask: new Uint8Array(width * height).fill(255), pixels: pixels.slice(), found: false};
    if (options.given && area) {
        refine(input, area.map(v => (v >= 128 ? 1 : 0)), options.edge, null, out);
        out.found = true;
        return out;
    }
    const marked = marks?.some(Boolean) ?? false;
    if (width < 3 || height < 3 || (!area && !marked && isCut(input))) {
        return out;
    }
    const solid = new Uint8Array(width * height).map((_, i) => (pixels[(i * 4) + 3] >= 128 ? 1 : 0));
    const inside = area ? area.map(v => (v >= 128 ? 1 : 0)) : new Uint8Array(width * height).fill(1);
    const rim = rimOf(solid, inside, width, height, Math.max(1, Math.round(Math.min(width, height) * 0.006)));
    const flat = flatOf(pixels, rim);
    const keep = flat ? cutFlat(input, flat, rim) : cutPhoto(input);
    if (!keep) {
        return out;
    }
    tidy(keep, width, marks);
    if (!keep.some(Boolean)) {
        return out;
    }
    out.found = true;
    if (options.pixel || options.edge <= 0) {
        out.mask = keep.map(v => v * 255);
    } else {
        refine(input, keep, options.edge, flat?.colour ?? null, out);
    }
    if (area) {
        // 选区羽化过的边也算数。
        out.mask = out.mask.map((v, i) => Math.min(v, area[i]));
    }
    return out;
};
