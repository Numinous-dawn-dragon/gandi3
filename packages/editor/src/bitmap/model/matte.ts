import {softBlur} from './blur';
import {Box} from './surface';

/**
 * 识别模型只看得清几百像素见方的小图，这里管它和原图之间的来回：把图缩成模型要的样子，再把模型
 * 给的粗遮罩贴着原图的颜色放大回来。
 */

/** 小图上的一张遮罩，0–1。 */
export interface Rough {
    data: Float32Array;
    width: number;
    height: number;
}

/** 去掉零碎：比最大那块小得多的碎块不要，里面的小洞补上。就地改。 */
export const settle = ({data, width: w, height: h}: Rough): void => {
    const clean = (on: (v: number) => boolean, to: number): void => {
        const seen = new Uint8Array(data.length);
        const parts: number[][] = [];
        for (let s = 0; s < data.length; s++) {
            if (seen[s] || !on(data[s])) {
                continue;
            }
            const part = [s];
            seen[s] = 1;
            for (const i of part) {
                const x = i % w;
                for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
                    if (j >= 0 && j < w * h && !seen[j] && on(data[j])) {
                        seen[j] = 1;
                        part.push(j);
                    }
                }
            }
            parts.push(part);
        }
        const most = parts.reduce((n, p) => Math.max(n, p.length), 0);
        // 洞和主体比，不和外面那一大片比。
        const limit = to ? data.reduce((n, v) => n + (v >= 0.5 ? 1 : 0), 0) * 0.02 : most * 0.05;
        parts.filter(p => p.length < limit).forEach(p => p.forEach(i => {
            data[i] = to;
        }));
    };
    clean(v => v >= 0.5, 0);
    clean(v => v < 0.5, 1);
};

/** 一条边上，新的每一格由旧的哪几格、各占多少拼成：缩小时取平均，放大时取两格之间。 */
const spans = (n: number, size: number): {at: Int32Array; weight: Float32Array; from: Int32Array} => {
    const step = size / n;
    const reach = Math.max(1, step);
    const at: number[] = [];
    const weight: number[] = [];
    const from = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) {
        const middle = ((i + 0.5) * step) - 0.5;
        const start = at.length;
        let total = 0;
        for (let k = Math.ceil(middle - reach); k <= middle + reach; k++) {
            const w = 1 - (Math.abs(k - middle) / reach);
            if (w > 0) {
                at.push(Math.min(size - 1, Math.max(0, k)));
                weight.push(w);
                total += w;
            }
        }
        for (let j = start; j < at.length; j++) weight[j] /= total;
        from[i + 1] = at.length;
    }
    return {at: Int32Array.from(at), weight: Float32Array.from(weight), from};
};

/** 截一块缩成 w × h 的 RGB（0–255，三个一组）；透明的地方垫白底。 */
export const shrunk = (pixels: Uint8ClampedArray, width: number, box: Box, w: number, h: number): Float32Array => {
    const across = spans(w, box.width);
    const down = spans(h, box.height);
    // 先横着缩每一行，再竖着缩。
    const rows = new Float32Array(w * box.height * 3);
    for (let y = 0; y < box.height; y++) {
        for (let x = 0; x < w; x++) {
            let [r, g, b] = [0, 0, 0];
            for (let n = across.from[x]; n < across.from[x + 1]; n++) {
                const p = (((box.y + y) * width) + box.x + across.at[n]) * 4;
                const alpha = pixels[p + 3] / 255;
                const white = 255 * (1 - alpha);
                const weight = across.weight[n];
                r += ((pixels[p] * alpha) + white) * weight;
                g += ((pixels[p + 1] * alpha) + white) * weight;
                b += ((pixels[p + 2] * alpha) + white) * weight;
            }
            const o = ((y * w) + x) * 3;
            rows[o] = r;
            rows[o + 1] = g;
            rows[o + 2] = b;
        }
    }
    const out = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) {
        for (let n = down.from[y]; n < down.from[y + 1]; n++) {
            const row = down.at[n] * w * 3;
            for (let i = 0; i < w * 3; i++) out[(y * w * 3) + i] += rows[row + i] * down.weight[n];
        }
    }
    return out;
};

/**
 * 把粗遮罩放大到 box 那么大，写进 out（和整张图一样大）。
 *
 * 引导滤波：小图上每一小片里，把「留多少」写成颜色的一次函数，再拿原图的颜色去算。所以边会贴到
 * 原图上真正的边，小图里糊成一团的毛也能分开。模型很有把握的地方不动，免得主体里的花纹被当成边。
 */
export const enlarge = (
    pixels: Uint8ClampedArray, width: number, box: Box, rough: Rough, radius: number, out: Uint8Array
): void => {
    const {width: w, height: h, data} = rough;
    const n = w * h;
    const rgb = shrunk(pixels, width, box, w, h);
    // 颜色三个、遮罩、六个颜色乘积、三个颜色乘遮罩。
    const sums = new Float32Array(n * 13);
    for (let i = 0, o = 0; i < n; i++, o += 13) {
        const [r, g, b, a] = [rgb[i * 3] / 255, rgb[(i * 3) + 1] / 255, rgb[(i * 3) + 2] / 255, data[i]];
        sums[o] = r;
        sums[o + 1] = g;
        sums[o + 2] = b;
        sums[o + 3] = a;
        sums[o + 4] = r * r;
        sums[o + 5] = r * g;
        sums[o + 6] = r * b;
        sums[o + 7] = g * g;
        sums[o + 8] = g * b;
        sums[o + 9] = b * b;
        sums[o + 10] = r * a;
        sums[o + 11] = g * a;
        sums[o + 12] = b * a;
    }
    const m = softBlur(sums, w, h, 13, radius);
    // 模糊把图外面当 0，用全 1 的那张补回来。
    const cover = softBlur(new Float32Array(n).fill(1), w, h, 1, radius);
    const line = new Float32Array(n * 4);
    for (let i = 0, o = 0; i < n; i++, o += 13) {
        const k = 1 / cover[i];
        const [r, g, b, a] = [m[o] * k, m[o + 1] * k, m[o + 2] * k, m[o + 3] * k];
        const [rr, rg, rb] = [(m[o + 4] * k) - (r * r) + 4e-4, (m[o + 5] * k) - (r * g), (m[o + 6] * k) - (r * b)];
        const [gg, gb, bb] = [(m[o + 7] * k) - (g * g) + 4e-4, (m[o + 8] * k) - (g * b), (m[o + 9] * k) - (b * b) + 4e-4];
        const [cr, cg, cb] = [(m[o + 10] * k) - (r * a), (m[o + 11] * k) - (g * a), (m[o + 12] * k) - (b * a)];
        const [p, q, s] = [(gg * bb) - (gb * gb), (rb * gb) - (rg * bb), (rg * gb) - (rb * gg)];
        const det = (rr * p) + (rg * q) + (rb * s);
        const kr = ((p * cr) + (q * cg) + (s * cb)) / det;
        const kg = ((q * cr) + (((rr * bb) - (rb * rb)) * cg) + (((rb * rg) - (rr * gb)) * cb)) / det;
        const kb = ((s * cr) + (((rb * rg) - (rr * gb)) * cg) + (((rr * gg) - (rg * rg)) * cb)) / det;
        line[i * 4] = kr;
        line[(i * 4) + 1] = kg;
        line[(i * 4) + 2] = kb;
        line[(i * 4) + 3] = a - (kr * r) - (kg * g) - (kb * b);
    }
    const smooth = softBlur(line, w, h, 4, radius);
    for (let i = 0; i < smooth.length; i++) smooth[i] /= cover[i >> 2];
    // 周围两格里有拿不准的，才按颜色算；其余直接是 0 或 255。
    const sure = new Uint8Array(n);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            let [low, high] = [1, 0];
            for (let v = Math.max(0, y - 2); v <= Math.min(h - 1, y + 2); v++) {
                for (let u = Math.max(0, x - 2); u <= Math.min(w - 1, x + 2); u++) {
                    const near = data[(v * w) + u];
                    if (near < low) low = near;
                    if (near > high) high = near;
                }
            }
            sure[(y * w) + x] = high <= 0.04 ? 1 : low >= 0.96 ? 2 : 0;
        }
    }
    for (let y = 0; y < box.height; y++) {
        const v = Math.min(h - 1, Math.max(0, ((y + 0.5) * h / box.height) - 0.5));
        const y0 = Math.floor(v);
        const down = y0 + 1 < h ? w : 0;
        const fy = v - y0;
        for (let x = 0; x < box.width; x++) {
            const u = Math.min(w - 1, Math.max(0, ((x + 0.5) * w / box.width) - 0.5));
            const i = ((box.y + y) * width) + box.x + x;
            const known = sure[(Math.round(v) * w) + Math.round(u)];
            if (known) {
                out[i] = known === 1 ? 0 : 255;
                continue;
            }
            const x0 = Math.floor(u);
            const fx = u - x0;
            const a = ((y0 * w) + x0) * 4;
            const b = a + (x0 + 1 < w ? 4 : 0);
            const [wa, wb, wc, wd] = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
            const alpha = pixels[(i * 4) + 3] / 255;
            let value = 0;
            for (let c = 0; c < 4; c++) {
                const k = (smooth[a + c] * wa) + (smooth[b + c] * wb) + (smooth[a + (down * 4) + c] * wc) + (smooth[b + (down * 4) + c] * wd);
                value += c === 3 ? k : k * (((pixels[(i * 4) + c] / 255) * alpha) + (1 - alpha));
            }
            out[i] = Math.round(Math.min(1, Math.max(0, value)) * 255);
        }
    }
};

/** 半透明的边上混着背景色：看附近的主体和背景平均各是什么颜色，反推本来的颜色。返回新的一份，不透明度不变。 */
export const unmix = (pixels: Uint8ClampedArray, mask: Uint8Array, width: number, height: number): Uint8ClampedArray => {
    const out = pixels.slice();
    // 附近的平均色变化很慢，在小图上算就够了。
    const step = Math.max(1, Math.ceil(Math.max(width, height) / 400));
    const [w, h] = [Math.ceil(width / step), Math.ceil(height / step)];
    const sums = new Float32Array(w * h * 8);
    for (let y = 0, i = 0; y < height; y++) {
        const row = Math.floor(y / step) * w;
        for (let x = 0; x < width; x++, i++) {
            const o = (row + Math.floor(x / step)) * 8;
            const a = mask[i] / 255;
            // 只信纯的那些：掺了一半的不拿来当样本。
            const solid = pixels[(i * 4) + 3] / 255;
            const fore = a * a * a * a * solid;
            const back = (1 - a) * (1 - a) * (1 - a) * (1 - a) * solid;
            for (let c = 0; c < 3; c++) {
                sums[o + c] += pixels[(i * 4) + c] * fore;
                sums[o + 4 + c] += pixels[(i * 4) + c] * back;
            }
            sums[o + 3] += fore;
            sums[o + 7] += back;
        }
    }
    const near = softBlur(sums, w, h, 8, 4);
    for (let y = 0, i = 0; y < height; y++) {
        const row = Math.floor(y / step) * w;
        for (let x = 0; x < width; x++, i++) {
            if (mask[i] < 1 || mask[i] > 252) {
                continue;
            }
            const o = (row + Math.floor(x / step)) * 8;
            const [fore, back] = [near[o + 3], near[o + 7]];
            if (fore < 1e-3) {
                continue;
            }
            const a = mask[i] / 255;
            for (let c = 0; c < 3; c++) {
                const F = near[o + c] / fore;
                const B = back < 1e-3 ? F : near[o + 4 + c] / back;
                out[(i * 4) + c] = F + (a * (pixels[(i * 4) + c] - (a * F) - ((1 - a) * B)));
            }
        }
    }
    return out;
};
