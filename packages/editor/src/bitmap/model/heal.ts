import {distanceSquared} from './fill';
import {Box} from './surface';

/**
 * 移除：把涂掉的地方按周围的样子补上。
 *
 * 洞里每一小片都去周围找一片最像的来抄，抄完重新对，来回几遍（PatchMatch）。先在缩小的图上补出
 * 大致的结构，再一级一级放大补细节；很大的洞在缩小的图上定好「抄哪里」，最后回原图去抄，不会糊。
 */

/** 一小片的半径：7 × 7。 */
const R = 3;
/** 缩小后洞里最多这么多像素，再多就先缩小了补。 */
const MOST = 26000;

interface Level {
    w: number;
    h: number;
    /** 预乘的 RGBA。 */
    data: Float32Array;
    hole: Uint8Array;
}

const halve = ({w, h, data, hole}: Level): Level => {
    const [nw, nh] = [Math.ceil(w / 2), Math.ceil(h / 2)];
    const out: Level = {w: nw, h: nh, data: new Float32Array(nw * nh * 4), hole: new Uint8Array(nw * nh)};
    for (let y = 0; y < nh; y++) {
        for (let x = 0; x < nw; x++) {
            const o = (y * nw) + x;
            let n = 0;
            for (let k = 0; k < 4; k++) {
                const [sx, sy] = [Math.min(w - 1, (x * 2) + (k & 1)), Math.min(h - 1, (y * 2) + (k >> 1))];
                const i = (sy * w) + sx;
                if (hole[i]) {
                    out.hole[o] = 1;
                } else {
                    for (let c = 0; c < 4; c++) out.data[(o * 4) + c] += data[(i * 4) + c];
                    n++;
                }
            }
            if (n) {
                for (let c = 0; c < 4; c++) out.data[(o * 4) + c] /= n;
            }
        }
    }
    return out;
};

/** 从洞边往里一圈圈涂上旁边的平均色，当起点。 */
const smear = ({w, h, data, hole}: Level): void => {
    const known = hole.map(v => 1 - v);
    let ring = [...known.keys()].filter(i => !known[i]);
    while (ring.length) {
        const next: number[] = [];
        const done: [number, number[]][] = [];
        for (const i of ring) {
            const x = i % w;
            const sum = [0, 0, 0, 0];
            let n = 0;
            for (const j of [x ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) {
                if (j >= 0 && j < w * h && known[j]) {
                    for (let c = 0; c < 4; c++) sum[c] += data[(j * 4) + c];
                    n++;
                }
            }
            if (n) done.push([i, sum.map(v => v / n)]); else next.push(i);
        }
        if (!done.length) {
            return;
        }
        done.forEach(([i, colour]) => {
            data.set(colour, i * 4);
            known[i] = 1;
        });
        ring = next;
    }
};

/**
 * 抹掉接缝：洞边一圈知道真颜色和抄来的颜色差多少，把这个差平滑地铺进洞里加上去。
 * lack 是每个像素的差，known 是知道差多少的地方。
 */
const spread = (lack: Float32Array, known: Float32Array, w: number, h: number): Float32Array => {
    if (w <= 2 && h <= 2) {
        const sum = [0, 0, 0, 0, 0];
        for (let i = 0; i < w * h; i++) {
            for (let c = 0; c < 4; c++) sum[c] += lack[(i * 4) + c] * known[i];
            sum[4] += known[i];
        }
        return new Float32Array(w * h * 4).map((_, i) => (sum[4] ? sum[i % 4] / sum[4] : 0));
    }
    const [nw, nh] = [Math.ceil(w / 2), Math.ceil(h / 2)];
    const [small, sure] = [new Float32Array(nw * nh * 4), new Float32Array(nw * nh)];
    for (let i = 0; i < w * h; i++) {
        if (known[i]) {
            const o = ((Math.floor(i / w) >> 1) * nw) + ((i % w) >> 1);
            for (let c = 0; c < 4; c++) small[(o * 4) + c] += lack[(i * 4) + c] * known[i];
            sure[o] += known[i];
        }
    }
    for (let o = 0; o < sure.length; o++) {
        if (sure[o]) {
            for (let c = 0; c < 4; c++) small[(o * 4) + c] /= sure[o];
            sure[o] = Math.min(1, sure[o]);
        }
    }
    const rough = spread(small, sure, nw, nh);
    let out = new Float32Array(w * h * 4);
    for (let y = 0, i = 0; y < h; y++) {
        for (let x = 0; x < w; x++, i++) {
            const [u, v] = [Math.min(nw - 1, Math.max(0, (x / 2) - 0.25)), Math.min(nh - 1, Math.max(0, (y / 2) - 0.25))];
            const [x0, y0] = [Math.floor(u), Math.floor(v)];
            const [x1, y1] = [Math.min(nw - 1, x0 + 1), Math.min(nh - 1, y0 + 1)];
            const [fx, fy] = [u - x0, v - y0];
            for (let c = 0; c < 4; c++) {
                const soft = (((rough[(((y0 * nw) + x0) * 4) + c] * (1 - fx)) + (rough[(((y0 * nw) + x1) * 4) + c] * fx)) * (1 - fy)) +
                    (((rough[(((y1 * nw) + x0) * 4) + c] * (1 - fx)) + (rough[(((y1 * nw) + x1) * 4) + c] * fx)) * fy);
                out[(i * 4) + c] = (lack[(i * 4) + c] * known[i]) + (soft * (1 - known[i]));
            }
        }
    }
    for (let round = 0; round < 6; round++) {
        const next = out.slice();
        for (let i = 0; i < w * h; i++) {
            if (known[i] >= 1) {
                continue;
            }
            const x = i % w;
            const around = [x ? i - 1 : i, x < w - 1 ? i + 1 : i, i >= w ? i - w : i, i < (h - 1) * w ? i + w : i];
            for (let c = 0; c < 4; c++) {
                const mean = around.reduce((n, j) => n + out[(j * 4) + c], 0) / 4;
                next[(i * 4) + c] = (lack[(i * 4) + c] * known[i]) + (mean * (1 - known[i]));
            }
        }
        out = next;
    }
    return out;
};

/** 补一级。near 是每个像素该抄哪里（-1 是不用抄）；coarse 是上一级的结果。 */
const solve = (level: Level, coarse: {near: Int32Array; w: number; h: number} | null, rounds: number, random: () => number): Int32Array | null => {
    const {w, h, data, hole} = level;
    const near = new Int32Array(w * h).fill(-1);
    // 前缀和：一小片里有没有洞，一下就知道。
    const sums = new Int32Array((w + 1) * (h + 1));
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            sums[((y + 1) * (w + 1)) + x + 1] = hole[(y * w) + x] + sums[(y * (w + 1)) + x + 1] + sums[((y + 1) * (w + 1)) + x] - sums[(y * (w + 1)) + x];
        }
    }
    const holes = (x0: number, y0: number, x1: number, y1: number): number =>
        sums[(y1 * (w + 1)) + x1] - sums[(y0 * (w + 1)) + x1] - sums[(y1 * (w + 1)) + x0] + sums[(y0 * (w + 1)) + x0];
    const good = new Uint8Array(w * h);
    const sources: number[] = [];
    for (let y = R; y < h - R; y++) {
        for (let x = R; x < w - R; x++) {
            if (!holes(x - R, y - R, x + R + 1, y + R + 1)) {
                good[(y * w) + x] = 1;
                sources.push((y * w) + x);
            }
        }
    }
    if (sources.length < 8) {
        return null;
    }
    const targets: number[] = [];
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (holes(Math.max(0, x - R), Math.max(0, y - R), Math.min(w, x + R + 1), Math.min(h, y + R + 1))) {
                targets.push((y * w) + x);
            }
        }
    }
    // 离洞边多远：靠边的有真东西作对照，说话更算数，往里逐圈减弱。
    const depth = distanceSquared(hole.map(v => 1 - v), w, h);
    const say = new Float32Array(w * h);
    let widest = 1;
    for (const i of targets) widest = Math.max(widest, Math.sqrt(depth[i]));
    const fade = Math.max(1.5, Math.min(8, widest / 4));
    for (const i of targets) say[i] = Math.exp(-Math.sqrt(depth[i]) / fade);
    // 越远的越不该抄：差不多像时挑近的。
    const far = 5200 / Math.max(w, h);
    const costs = new Float32Array(w * h).fill(Infinity);
    const price = (to: number, from: number, limit: number): number => {
        const [tx, ty, sx, sy] = [to % w, Math.floor(to / w), from % w, Math.floor(from / w)];
        let sum = Math.hypot(tx - sx, ty - sy) * far;
        for (let dy = -R; dy <= R; dy++) {
            const y = ty + dy;
            if (y < 0 || y >= h) {
                continue;
            }
            for (let dx = -R; dx <= R; dx++) {
                const x = tx + dx;
                if (x < 0 || x >= w) {
                    continue;
                }
                const p = ((y * w) + x) * 4;
                const q = (((sy + dy) * w) + sx + dx) * 4;
                const [a, b, c, d] = [data[p] - data[q], data[p + 1] - data[q + 1], data[p + 2] - data[q + 2], data[p + 3] - data[q + 3]];
                // 洞外面是真的，洞里面是猜的：真的多信一点。
                sum += ((a * a) + (b * b) + (c * c) + (d * d)) * (hole[p >> 2] ? 1 : 3);
            }
            if (sum >= limit) {
                return limit;
            }
        }
        return sum;
    };
    for (const i of targets) {
        let from = -1;
        if (coarse) {
            const [x, y] = [i % w, Math.floor(i / w)];
            const at = (Math.min(coarse.h - 1, y >> 1) * coarse.w) + Math.min(coarse.w - 1, x >> 1);
            const old = coarse.near[at];
            if (old >= 0) {
                const [sx, sy] = [((old % coarse.w) * 2) + (x & 1), (Math.floor(old / coarse.w) * 2) + (y & 1)];
                from = sx < w && sy < h && good[(sy * w) + sx] ? (sy * w) + sx : -1;
            }
        }
        near[i] = from >= 0 ? from : sources[Math.floor(random() * sources.length)];
    }
    /** 按现在的抄法把洞里的颜色重算一遍：盖到它的每一片各出一票。 */
    const vote = (sharp: boolean): void => {
        const next = new Float32Array(targets.length * 4);
        targets.forEach((i, n) => {
            if (!hole[i]) {
                return;
            }
            const [x, y] = [i % w, Math.floor(i / w)];
            let least = Infinity;
            for (let dy = -R; dy <= R; dy++) {
                for (let dx = -R; dx <= R; dx++) {
                    if (x + dx >= 0 && x + dx < w && y + dy >= 0 && y + dy < h) least = Math.min(least, costs[((y + dy) * w) + x + dx]);
                }
            }
            const soft = sharp ? (least * 0.25) + 300 : (least * 0.8) + 2000;
            let total = 0;
            for (let dy = -R; dy <= R; dy++) {
                for (let dx = -R; dx <= R; dx++) {
                    const [cx, cy] = [x + dx, y + dy];
                    if (cx < 0 || cy < 0 || cx >= w || cy >= h) {
                        continue;
                    }
                    const at = (cy * w) + cx;
                    const from = near[at];
                    if (from < 0) {
                        continue;
                    }
                    const weight = Math.exp(-(costs[at] - least) / soft) * Math.exp(-((dx * dx) + (dy * dy)) / (sharp ? 3 : 8)) * (say[at] + 1e-4);
                    const q = (from - (dy * w) - dx) * 4;
                    for (let c = 0; c < 4; c++) next[(n * 4) + c] += data[q + c] * weight;
                    total += weight;
                }
            }
            for (let c = 0; c < 4; c++) next[(n * 4) + c] /= total;
        });
        targets.forEach((i, n) => {
            if (hole[i]) data.set(next.subarray(n * 4, (n * 4) + 4), i * 4);
        });
    };
    for (let round = 0; round < rounds; round++) {
        for (const i of targets) costs[i] = price(i, near[i], Infinity);
        if (!round && coarse) {
            vote(false);
            for (const i of targets) costs[i] = price(i, near[i], Infinity);
        }
        for (let pass = 0; pass < 3; pass++) {
            const way = pass % 2 ? -1 : 1;
            for (let n = 0; n < targets.length; n++) {
                const i = targets[way > 0 ? n : targets.length - 1 - n];
                const x = i % w;
                const attempt = (from: number): void => {
                    if (from >= 0 && from < good.length && good[from] && from !== near[i]) {
                        const cost = price(i, from, costs[i]);
                        if (cost < costs[i]) {
                            costs[i] = cost;
                            near[i] = from;
                        }
                    }
                };
                // 旁边那片抄哪里，我多半抄它隔壁。
                const [side, over] = [x - way >= 0 && x - way < w ? near[i - way] : -1, i - (way * w) >= 0 && i - (way * w) < near.length ? near[i - (way * w)] : -1];
                if (side >= 0) attempt(side + way);
                if (over >= 0) attempt(over + (way * w));
                // 再到处碰碰运气，范围越来越小。
                const [sx, sy] = [near[i] % w, Math.floor(near[i] / w)];
                for (let reach = Math.max(w, h); reach >= 1; reach /= 2) {
                    const [u, v] = [Math.round(sx + ((random() * 2 - 1) * reach)), Math.round(sy + ((random() * 2 - 1) * reach))];
                    if (u >= 0 && v >= 0 && u < w && v < h) attempt((v * w) + u);
                }
            }
        }
        vote(round === rounds - 1);
    }
    return near;
};

/** 把 mask 里（非 0）的地方补上。返回补好的一块；周围没有东西可抄时是 null。 */
export const heal = (
    pixels: Uint8ClampedArray, width: number, height: number, mask: Uint8Array
): {box: Box; data: Uint8ClampedArray} | null => {
    let [x0, y0, x1, y1] = [width, height, 0, 0];
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            if (mask[i]) {
                x0 = Math.min(x0, x);
                y0 = Math.min(y0, y);
                x1 = Math.max(x1, x + 1);
                y1 = Math.max(y1, y + 1);
            }
        }
    }
    if (x1 <= x0) {
        return null;
    }
    /*
     * 只在洞附近找材料：洞有多宽就往外看多宽。看得太远会把别处的东西（旁边的脸、窗户）抄进来。
     */
    const [cw, ch] = [x1 - x0 + 2, y1 - y0 + 2];
    const inside = new Uint8Array(cw * ch).fill(1);
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            if (mask[(y * width) + x]) inside[((y - y0 + 1) * cw) + x - x0 + 1] = 0;
        }
    }
    const thick = Math.sqrt(distanceSquared(inside, cw, ch).reduce((most, v) => Math.max(most, v), 0));
    const margin = Math.max(40, Math.round(thick * 1.2));
    const box = {x: Math.max(0, x0 - margin), y: Math.max(0, y0 - margin), width: 0, height: 0};
    box.width = Math.min(width, x1 + margin) - box.x;
    box.height = Math.min(height, y1 + margin) - box.y;
    const full: Level = {w: box.width, h: box.height, data: new Float32Array(box.width * box.height * 4), hole: new Uint8Array(box.width * box.height)};
    let area = 0;
    for (let y = 0, o = 0; y < box.height; y++) {
        for (let x = 0; x < box.width; x++, o++) {
            const i = ((box.y + y) * width) + box.x + x;
            const a = pixels[(i * 4) + 3] / 255;
            for (let c = 0; c < 3; c++) full.data[(o * 4) + c] = pixels[(i * 4) + c] * a;
            full.data[(o * 4) + 3] = pixels[(i * 4) + 3];
            if (mask[i]) {
                full.hole[o] = 1;
                area++;
            }
        }
    }
    let seed = 20261225;
    const random = (): number => {
        seed = Math.imul(seed ^ (seed >>> 15), 0x2c1b3c6d);
        seed = Math.imul(seed ^ (seed >>> 12), 0x297a2d39);
        seed ^= seed >>> 15;
        return (seed >>> 0) / 4294967296;
    };
    const levels: Level[] = [full];
    /** 从第几级开始认真补；比它细的只管照抄。 */
    let base = 0;
    for (let left = area; left > MOST; left /= 4) base++;
    // 缩到洞只剩几个像素宽，或者周围剩下的材料太少为止。
    for (;;) {
        const last = levels[levels.length - 1];
        const inside = last.hole.reduce((n, v) => n + v, 0);
        if (levels.length > base && (inside < 60 || Math.min(last.w, last.h) < R * 10 || margin / (2 ** levels.length) < R * 3 || thick / (2 ** (levels.length - 1)) < 5)) {
            break;
        }
        levels.push(halve(last));
    }
    let near: Int32Array | null = null;
    let at = levels.length - 1;
    for (; at >= base; at--) {
        const level = levels[at];
        const above: Level | undefined = levels[at + 1];
        if (!near || !above) {
            smear(level);
        } else {
            for (let i = 0; i < level.hole.length; i++) {
                if (level.hole[i]) {
                    const o = ((Math.floor(i / level.w) >> 1) * above.w) + ((i % level.w) >> 1);
                    level.data.set(above.data.subarray(o * 4, (o * 4) + 4), i * 4);
                }
            }
        }
        near = solve(level, near && above ? {near, w: above.w, h: above.h} : null, at === levels.length - 1 ? 8 : at > base ? 4 : 3, random) ?? near;
    }
    if (!near) {
        return null;
    }
    // 按缩小的图上定好的抄法回原图去抄（没缩小就是照抄），旁边几格的抄法各占一份，接缝才不明显。
    const small = levels[base];
    const k = 2 ** base;
    const old = full.data.slice();
    const copy = (i: number, sum: number[]): boolean => {
        const [x, y] = [i % full.w, Math.floor(i / full.w)];
        const [fx, fy] = [((x + 0.5) / k) - 0.5, ((y + 0.5) / k) - 0.5];
        const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
        sum.fill(0);
        let total = 0;
        for (let n = 0; n < 4; n++) {
            const [cx, cy] = [ix + (n & 1), iy + (n >> 1)];
            const from = cx >= 0 && cy >= 0 && cx < small.w && cy < small.h ? (near as Int32Array)[(cy * small.w) + cx] : -1;
            const weight = (n & 1 ? fx - ix : 1 - fx + ix) * (n >> 1 ? fy - iy : 1 - fy + iy);
            if (from < 0 || weight <= 0) {
                continue;
            }
            const [sx, sy] = [x + (((from % small.w) - cx) * k), y + ((Math.floor(from / small.w) - cy) * k)];
            const o = (sy * full.w) + sx;
            if (sx < 0 || sy < 0 || sx >= full.w || sy >= full.h || full.hole[o]) {
                continue;
            }
            for (let c = 0; c < 4; c++) sum[c] += old[(o * 4) + c] * weight;
            total += weight;
        }
        for (let c = 0; c < 4; c++) sum[c] /= total || 1;
        return total > 0;
    };
    const lack = new Float32Array(full.hole.length * 4);
    const known = new Float32Array(full.hole.length);
    const sum = [0, 0, 0, 0];
    for (let i = 0; i < full.hole.length; i++) {
        const [x, y] = [i % full.w, Math.floor(i / full.w)];
        if (full.hole[i]) {
            if (base > 0) {
                const o = (Math.min(small.h - 1, Math.floor(y / k)) * small.w) + Math.min(small.w - 1, Math.floor(x / k));
                if (copy(i, sum)) full.data.set(sum, i * 4); else full.data.set(small.data.subarray(o * 4, (o * 4) + 4), i * 4);
            }
        } else if ((x && full.hole[i - 1]) || (x < full.w - 1 && full.hole[i + 1]) || full.hole[i - full.w] || full.hole[i + full.w]) {
            if (copy(i, sum)) {
                for (let c = 0; c < 4; c++) lack[(i * 4) + c] = old[(i * 4) + c] - sum[c];
                known[i] = 1;
            }
        }
    }
    const patch = spread(lack, known, full.w, full.h);
    for (let i = 0; i < full.hole.length; i++) {
        if (full.hole[i]) {
            const a = Math.min(255, Math.max(0, full.data[(i * 4) + 3] + patch[(i * 4) + 3]));
            for (let c = 0; c < 3; c++) full.data[(i * 4) + c] = Math.min(a, Math.max(0, full.data[(i * 4) + c] + patch[(i * 4) + c]));
            full.data[(i * 4) + 3] = a;
        }
    }
    const out = {box: {x: x0, y: y0, width: x1 - x0, height: y1 - y0}, data: new Uint8ClampedArray((x1 - x0) * (y1 - y0) * 4)};
    for (let y = y0, o = 0; y < y1; y++) {
        for (let x = x0; x < x1; x++, o += 4) {
            const i = (y * width) + x;
            if (!mask[i]) {
                out.data.set(pixels.subarray(i * 4, (i * 4) + 4), o);
                continue;
            }
            const p = (((y - box.y) * box.width) + x - box.x) * 4;
            const a = full.data[p + 3];
            if (a > 0) {
                out.data.set([full.data[p] * 255 / a, full.data[p + 1] * 255 / a, full.data[p + 2] * 255 / a, a], o);
            }
        }
    }
    return out;
};
