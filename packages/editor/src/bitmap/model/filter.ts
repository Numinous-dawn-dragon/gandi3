import {softBlur} from './blur';
import {RGB} from './colour';
import {applyEffects} from './effects';
import {Piece} from './transform';

/** 滤镜：要看周围像素的那些。直接改像素，可以整层，也可以只在选区里。 */
export type Filter =
    | {type: 'blur'; radius: number}
    | {type: 'motion'; angle: number; distance: number}
    | {type: 'sharpen'; amount: number; radius: number}
    | {type: 'mosaic'; size: number}
    | {type: 'noise'; amount: number; mono: boolean; seed: number}
    | {type: 'bloom'; amount: number; radius: number}
    | {type: 'chroma'; distance: number; angle: number}
    | {type: 'outline'; colour: RGB; size: number; side: 'outside' | 'inside'; smooth: boolean; corners?: boolean}
    /** 整张平移，出去的从另一边回来：看无缝贴图的接缝用。 */
    | {type: 'offset'; dx: number; dy: number}
    /** 亮的变透明、暗的留下：扫描的线稿去白底。 */
    | {type: 'lines'}
    /** 中间值：去掉孤零零的杂点，边缘不糊。 */
    | {type: 'median'; radius: number}
    | {type: 'halftone'; size: number; angle: number; colour: RGB}
    | {type: 'wave'; amount: number; length: number; angle: number}
    | {type: 'twirl'; angle: number; radius: number}
    | {type: 'vignette'; amount: number; size: number}
    /** 按明暗当高度，算出打光用的法线贴图。 */
    | {type: 'normal'; strength: number};

const premultiplied = (data: Uint8ClampedArray): Float32Array => {
    const out = new Float32Array(data.length);
    for (let p = 0; p < data.length; p += 4) {
        const a = data[p + 3] / 255;
        out[p] = data[p] * a;
        out[p + 1] = data[p + 1] * a;
        out[p + 2] = data[p + 2] * a;
        out[p + 3] = data[p + 3];
    }
    return out;
};

const straight = (data: Float32Array): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(data.length);
    for (let p = 0; p < data.length; p += 4) {
        const a = data[p + 3];
        if (a > 0) {
            out[p] = data[p] * 255 / a;
            out[p + 1] = data[p + 1] * 255 / a;
            out[p + 2] = data[p + 2] * 255 / a;
            out[p + 3] = a;
        }
    }
    return out;
};

const hash = (n: number): number => {
    let h = Math.imul(n ^ 0x9e3779b9, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

/** 每个像素从别处取，双线性。at 返回取哪一点。 */
const remap = (
    data: Uint8ClampedArray, width: number, height: number, at: (x: number, y: number) => [number, number]
): Uint8ClampedArray => {
    const from = premultiplied(data);
    const out = new Float32Array(from.length);
    for (let y = 0, p = 0; y < height; y++) {
        for (let x = 0; x < width; x++, p += 4) {
            const [sx, sy] = at(x, y);
            const [x0, y0] = [Math.floor(sx + 1e-6), Math.floor(sy + 1e-6)];
            for (const [px, py, k] of [
                [x0, y0, (1 - (sx - x0)) * (1 - (sy - y0))], [x0 + 1, y0, (sx - x0) * (1 - (sy - y0))],
                [x0, y0 + 1, (1 - (sx - x0)) * (sy - y0)], [x0 + 1, y0 + 1, (sx - x0) * (sy - y0)]
            ]) {
                if (k > 1e-5 && px >= 0 && py >= 0 && px < width && py < height) {
                    const q = ((py * width) + px) * 4;
                    for (let c = 0; c < 4; c++) {
                        out[p + c] += from[q + c] * k;
                    }
                }
            }
        }
    }
    return straight(out);
};

export const runFilter = ({width, height, data}: Piece, filter: Filter): Uint8ClampedArray => {
    const out = data.slice();
    switch (filter.type) {
    case 'blur':
        return filter.radius <= 0 ? out :
            straight(softBlur(premultiplied(data), width, height, 4, filter.radius / 2));
    case 'motion': {
        const from = premultiplied(data);
        const steps = Math.max(1, Math.round(filter.distance));
        const [dx, dy] = [Math.cos(filter.angle), Math.sin(filter.angle)];
        const sum = new Float32Array(from.length);
        for (let n = 0; n <= steps; n++) {
            const ox = Math.round(dx * (n - (steps / 2)));
            const oy = Math.round(dy * (n - (steps / 2)));
            for (let y = Math.max(0, -oy); y < Math.min(height, height - oy); y++) {
                for (let x = Math.max(0, -ox); x < Math.min(width, width - ox); x++) {
                    const p = ((y * width) + x) * 4;
                    const q = (((y + oy) * width) + x + ox) * 4;
                    for (let c = 0; c < 4; c++) {
                        sum[p + c] += from[q + c] / (steps + 1);
                    }
                }
            }
        }
        return straight(sum);
    }
    case 'sharpen': {
        const from = premultiplied(data);
        const soft = softBlur(from.slice(), width, height, 4, Math.max(1, filter.radius / 2));
        for (let p = 0; p < out.length; p += 4) {
            const a = data[p + 3] / 255;
            for (let c = 0; a > 0 && c < 3; c++) {
                out[p + c] = data[p + c] + ((from[p + c] - soft[p + c]) / a * filter.amount);
            }
        }
        return out;
    }
    case 'mosaic': {
        const from = premultiplied(data);
        const size = Math.max(1, Math.round(filter.size));
        const sum = new Float32Array(from.length);
        for (let by = 0; by < height; by += size) {
            for (let bx = 0; bx < width; bx += size) {
                const mean = [0, 0, 0, 0];
                const [x1, y1] = [Math.min(width, bx + size), Math.min(height, by + size)];
                const count = (x1 - bx) * (y1 - by);
                for (const write of [false, true]) {
                    for (let y = by; y < y1; y++) {
                        for (let x = bx; x < x1; x++) {
                            for (let c = 0; c < 4; c++) {
                                const p = (((y * width) + x) * 4) + c;
                                if (write) sum[p] = mean[c]; else mean[c] += from[p] / count;
                            }
                        }
                    }
                }
            }
        }
        return straight(sum);
    }
    case 'noise':
        for (let p = 0; p < out.length; p += 4) {
            for (let c = 0; c < 3; c++) {
                out[p + c] = data[p + c] +
                    ((hash(p + (filter.mono ? 0 : c) + (filter.seed * 7919)) - 0.5) * 2 * filter.amount * 255);
            }
        }
        return out;
    case 'bloom': {
        const light = premultiplied(data);
        for (let p = 0; p < light.length; p += 4) {
            // 只让亮的部分发光。
            const l = Math.max(light[p], light[p + 1], light[p + 2]) / 255;
            const k = Math.max(0, (l - 0.5) * 2);
            for (let c = 0; c < 4; c++) {
                light[p + c] *= k;
            }
        }
        const soft = softBlur(light, width, height, 4, Math.max(1, filter.radius / 2));
        const from = premultiplied(data);
        for (let p = 0; p < from.length; p++) {
            const add = Math.min(255, soft[p] * filter.amount);
            from[p] = 255 - ((255 - from[p]) * (255 - add) / 255);
        }
        return straight(from);
    }
    case 'chroma': {
        const dx = Math.round(Math.cos(filter.angle) * filter.distance);
        const dy = Math.round(Math.sin(filter.angle) * filter.distance);
        const from = premultiplied(data);
        const mixed = from.slice();
        const at = (x: number, y: number): number =>
            (x < 0 || y < 0 || x >= width || y >= height ? -1 : ((y * width) + x) * 4);
        for (let y = 0, p = 0; y < height; y++) {
            for (let x = 0; x < width; x++, p += 4) {
                const [r, b] = [at(x - dx, y - dy), at(x + dx, y + dy)];
                mixed[p] = r < 0 ? 0 : from[r];
                mixed[p + 2] = b < 0 ? 0 : from[b + 2];
                mixed[p + 3] = Math.max(from[p + 3], r < 0 ? 0 : from[r + 3], b < 0 ? 0 : from[b + 3]);
            }
        }
        return straight(mixed);
    }
    case 'outline':
        applyEffects(out, width, height, [{...filter, opacity: 1}]);
        return out;
    case 'offset':
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const sx = (((x - Math.round(filter.dx)) % width) + width) % width;
                const sy = (((y - Math.round(filter.dy)) % height) + height) % height;
                const q = ((sy * width) + sx) * 4;
                out.set(data.subarray(q, q + 4), ((y * width) + x) * 4);
            }
        }
        return out;
    case 'median': {
        const r = Math.max(1, Math.round(filter.radius));
        const near: number[] = [];
        for (let y = 0, i = 0; y < height; y++) {
            for (let x = 0; x < width; x++, i++) {
                near.length = 0;
                for (let ny = Math.max(0, y - r); ny <= Math.min(height - 1, y + r); ny++) {
                    for (let nx = Math.max(0, x - r); nx <= Math.min(width - 1, x + r); nx++) {
                        near.push(((ny * width) + nx) * 4);
                    }
                }
                // 挑和周围最合得来的那个原有颜色，不调出新颜色：像素画也能用。
                let best = i * 4;
                let least = Infinity;
                for (const p of near) {
                    let sum = 0;
                    for (const q of near) {
                        sum += Math.abs(data[p] - data[q]) + Math.abs(data[p + 1] - data[q + 1]) +
                            Math.abs(data[p + 2] - data[q + 2]) + Math.abs(data[p + 3] - data[q + 3]);
                        if (sum >= least) break;
                    }
                    if (sum < least) {
                        least = sum;
                        best = p;
                    }
                }
                out.set(data.subarray(best, best + 4), i * 4);
            }
        }
        return out;
    }
    case 'halftone': {
        const size = Math.max(2, filter.size);
        const [c, s] = [Math.cos(filter.angle), Math.sin(filter.angle)];
        for (let y = 0, p = 0; y < height; y++) {
            for (let x = 0; x < width; x++, p += 4) {
                const [u, v] = [((x * c) + (y * s)) / size, ((y * c) - (x * s)) / size];
                const dark = 1 - (((data[p] * 0.299) + (data[p + 1] * 0.587) + (data[p + 2] * 0.114)) / 255);
                const d = Math.hypot(u - Math.round(u), v - Math.round(v));
                // 点的半径：纯白没有点，纯黑连格子的角都盖满。
                const radius = (Math.sqrt(dark) * (Math.SQRT1_2 + (1.05 / size))) - (0.5 / size);
                const cover = Math.min(1, Math.max(0, ((radius - d) * size) + 0.5));
                out.set([...filter.colour, data[p + 3] * cover], p);
            }
        }
        return out;
    }
    case 'wave': {
        const [c, s] = [Math.cos(filter.angle), Math.sin(filter.angle)];
        return remap(data, width, height, (x, y) => {
            const by = Math.sin(((x * c) + (y * s)) / Math.max(2, filter.length) * Math.PI * 2) * filter.amount;
            return [x - (s * by), y + (c * by)];
        });
    }
    case 'twirl': {
        const [cx, cy] = [(width - 1) / 2, (height - 1) / 2];
        const reach = Math.max(1, Math.min(width, height) / 2 * filter.radius);
        return remap(data, width, height, (x, y) => {
            const [dx, dy] = [x - cx, y - cy];
            const k = Math.max(0, 1 - (Math.hypot(dx, dy) / reach));
            const turn = -filter.angle * k * k;
            const [c, s] = [Math.cos(turn), Math.sin(turn)];
            return [cx + (dx * c) - (dy * s), cy + (dx * s) + (dy * c)];
        });
    }
    case 'vignette':
        for (let y = 0, p = 0; y < height; y++) {
            for (let x = 0; x < width; x++, p += 4) {
                const d = Math.hypot((((x + 0.5) / width) * 2) - 1, (((y + 0.5) / height) * 2) - 1) / Math.SQRT2;
                const t = Math.min(1, Math.max(0, (d - (1 - filter.size)) / Math.max(0.01, filter.size)));
                const k = 1 - (filter.amount * t * t * (3 - (2 * t)));
                for (let c = 0; c < 3; c++) {
                    out[p + c] = data[p + c] * k;
                }
            }
        }
        return out;
    case 'normal': {
        const high = (x: number, y: number): number => {
            const p = ((Math.min(height - 1, Math.max(0, y)) * width) + Math.min(width - 1, Math.max(0, x))) * 4;
            return ((data[p] * 0.299) + (data[p + 1] * 0.587) + (data[p + 2] * 0.114)) / 255 * (data[p + 3] / 255);
        };
        for (let y = 0, p = 0; y < height; y++) {
            for (let x = 0; x < width; x++, p += 4) {
                const nx = (high(x - 1, y) - high(x + 1, y)) * filter.strength;
                const ny = (high(x, y + 1) - high(x, y - 1)) * filter.strength;
                const length = Math.hypot(nx, ny, 1);
                out[p] = ((nx / length) + 1) * 127.5;
                out[p + 1] = ((ny / length) + 1) * 127.5;
                out[p + 2] = ((1 / length) + 1) * 127.5;
            }
        }
        return out;
    }
    case 'lines':
        for (let p = 0; p < out.length; p += 4) {
            const l = Math.max(data[p], data[p + 1], data[p + 2]);
            // 拆成「颜色 × 透明度」，叠回白底上和原来一模一样。
            const a = 1 - (Math.min(data[p], data[p + 1], data[p + 2]) / 255);
            for (let c = 0; c < 3; c++) {
                out[p + c] = a > 0 ? 255 - ((255 - data[p + c]) / a) : l;
            }
            out[p + 3] = data[p + 3] * a;
        }
        return out;
    }
};

/** 只在选区里生效：按选中的程度在原图和结果之间混。 */
export const mixBy = (from: Uint8ClampedArray, to: Uint8ClampedArray, mask: Uint8Array | null): Uint8ClampedArray => {
    if (!mask) {
        return to;
    }
    const out = from.slice();
    for (let i = 0, p = 0; p < out.length; i++, p += 4) {
        const k = mask[i] / 255;
        if (k <= 0) {
            continue;
        }
        const [a, b] = [from[p + 3] * (1 - k), to[p + 3] * k];
        const sum = a + b;
        for (let c = 0; c < 3 && sum > 0; c++) {
            out[p + c] = ((from[p + c] * a) + (to[p + c] * b)) / sum;
        }
        out[p + 3] = sum;
    }
    return out;
};
