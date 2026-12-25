import {softBlur} from './blur';
import {RGB} from './colour';
import {distanceSquared, growMask} from './fill';
import type {Box} from './surface';

/** 图层效果：按图层现在的轮廓实时算出来，不改像素。 */
export type Effect =
    | {type: 'outline'; colour: RGB; opacity: number; size: number; side: 'outside' | 'inside'; smooth: boolean; corners?: boolean}
    | {type: 'shadow'; colour: RGB; opacity: number; dx: number; dy: number; blur: number}
    | {type: 'glow'; colour: RGB; opacity: number; size: number}
    /** 内阴影：图形边缘往里的一圈暗，像凹下去。 */
    | {type: 'inner'; colour: RGB; opacity: number; dx: number; dy: number; blur: number}
    /** 整层盖成一个颜色。 */
    | {type: 'overlay'; colour: RGB; opacity: number}
    /** 整层盖成渐变，从 colour 到 to。angle 是往哪边走，度，0 朝右、90 朝下；长短跟着图层的内容。 */
    | {type: 'gradient'; colour: RGB; to: RGB; opacity: number; angle: number}
    /** 斜面：边缘像倒了角，迎光的一侧是 colour，背光的是 shade。angle 是光从哪边来，度，-90 是上面。 */
    | {type: 'bevel'; colour: RGB; shade: RGB; opacity: number; size: number; angle: number; smooth: boolean};

/** 效果最多画到图层外面多远：只重画一小块时，要多读这么宽的边。 */
export const reachOf = (effects: readonly Effect[] | undefined): number =>
    Math.ceil((effects ?? []).reduce((most, e) => Math.max(most,
        e.type === 'overlay' || e.type === 'gradient' ? 0 : e.type === 'outline' ? e.size + 1 : e.type === 'bevel' ? Math.ceil(e.size * 1.5) + 4 :
            e.type === 'glow' ? (e.size * 2) + 2 : Math.max(Math.abs(e.dx), Math.abs(e.dy)) + (e.blur * 2) + 2), 0));

/** 四向的描边不包拐角，八向的把拐角那一格也补上。只用在硬边。 */
const boxed = (solid: Uint8Array, width: number, height: number, by: number): Uint8Array => {
    const [value, n] = [by > 0 ? 1 : 0, Math.round(Math.abs(by))];
    const run = (from: Uint8Array, step: number, length: number, starts: (i: number) => number, lines: number): Uint8Array => {
        const out = from.slice();
        for (let l = 0; l < lines; l++) {
            const start = starts(l);
            let last = -Infinity;
            for (let i = 0; i < length; i++) {
                if (from[start + (i * step)] === value) last = i;
                if (i - last <= n) out[start + (i * step)] = value;
            }
            last = Infinity;
            for (let i = length - 1; i >= 0; i--) {
                if (from[start + (i * step)] === value) last = i;
                if (last - i <= n) out[start + (i * step)] = value;
            }
        }
        return out;
    };
    return run(run(solid, 1, width, l => l * width, height), width, height, l => l, width).map(v => v * 255);
};

/** 迎光是正、背光是负，-1 到 1。 */
const facing = (solid: Uint8Array, width: number, height: number, size: number, angle: number, smooth: boolean): Float32Array => {
    const out = new Float32Array(solid.length);
    const [lx, ly] = [Math.cos(angle * Math.PI / 180), Math.sin(angle * Math.PI / 180)];
    if (!smooth) {
        // 像素画：朝光那边几格之内就到头了的是亮边，反过来是暗边。
        const [sx, sy] = [Math.abs(lx) > 0.3 ? Math.sign(lx) : 0, Math.abs(ly) > 0.3 ? Math.sign(ly) : 0];
        const open = (x: number, y: number): boolean => x < 0 || y < 0 || x >= width || y >= height || !solid[(y * width) + x];
        const ends = (x: number, y: number, way: number): boolean => {
            for (let n = 1; n <= size; n++) {
                if ((sx && open(x + (sx * way * n), y)) || (sy && open(x, y + (sy * way * n)))) {
                    return true;
                }
            }
            return false;
        };
        for (let i = 0; i < solid.length; i++) {
            if (solid[i]) {
                const [x, y] = [i % width, Math.floor(i / width)];
                out[i] = ends(x, y, 1) ? 1 : ends(x, y, -1) ? -1 : 0;
            }
        }
        return out;
    }
    const far = distanceSquared(solid.map(v => 1 - v), width, height);
    const flat = Float32Array.from(far, v => Math.min(1, Math.sqrt(v) / size));
    const tall = size > 2 ? softBlur(flat, width, height, 1, size / 5) : flat;
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            if (solid[i]) {
                const across = tall[x < width - 1 ? i + 1 : i] - tall[x ? i - 1 : i];
                const down = tall[y < height - 1 ? i + width : i] - tall[y ? i - width : i];
                // 往里走越来越高：坡朝外，朝着光就亮。
                out[i] = Math.min(1, Math.max(-1, -((across * lx) + (down * ly)) * size / 2));
            }
        }
    }
    return out;
};

const alphaOf = (pixels: Uint8ClampedArray): Float32Array => {
    const out = new Float32Array(pixels.length / 4);
    for (let i = 0; i < out.length; i++) {
        out[i] = pixels[(i * 4) + 3];
    }
    return out;
};

/** 把一片颜色垫到画面底下，或者盖在上面。amount 是 0–255 的浓度。 */
const lay = (
    pixels: Uint8ClampedArray, colour: RGB, opacity: number, amount: (i: number) => number, below: boolean,
    /** 只染已有的像素，不改透明度。 */
    inside = false
): void => {
    for (let i = 0, p = 0; p < pixels.length; i++, p += 4) {
        const a = amount(i) / 255 * opacity;
        if (a <= 0) {
            continue;
        }
        const own = pixels[p + 3] / 255;
        const out = inside ? own : own + (a * (1 - own));
        const k = inside ? a : below ? a * (1 - own) / out : a / out;
        pixels[p] += (colour[0] - pixels[p]) * k;
        pixels[p + 1] += (colour[1] - pixels[p + 1]) * k;
        pixels[p + 2] += (colour[2] - pixels[p + 2]) * k;
        pixels[p + 3] = out * 255;
    }
};

export const applyEffects = (
    pixels: Uint8ClampedArray, width: number, height: number, effects: readonly Effect[],
    /** 图层的内容占多大，用 pixels 的坐标；渐变按它定长短。 */
    area: Box = {x: 0, y: 0, width, height}
): void => {
    const alpha = alphaOf(pixels);
    const solid = Uint8Array.from(alpha, a => (a >= 128 ? 1 : 0));
    const spread = (radius: number, blur: number): Float32Array =>
        softBlur(Float32Array.from(radius > 0 ? growMask(solid, width, height, radius, true) : alpha), width, height, 1, blur);
    // 从里往外垫：描边挨着图形，发光在它外面，投影在最底下。
    for (const e of [...effects].sort((a, b) => ORDER[a.type] - ORDER[b.type])) {
        if (e.type === 'outline') {
            const grown = (by: number): Uint8Array => (e.corners && !e.smooth ?
                boxed(solid, width, height, by) : growMask(solid, width, height, by, e.smooth));
            if (e.side === 'outside') {
                const wide = grown(e.size);
                lay(pixels, e.colour, e.opacity, i => wide[i], true);
            } else {
                const core = grown(-e.size);
                lay(pixels, e.colour, e.opacity, i => (alpha[i] * (255 - core[i])) / 255, false);
            }
        } else if (e.type === 'overlay') {
            lay(pixels, e.colour, e.opacity, () => 255, false, true);
        } else if (e.type === 'gradient') {
            const [c, s] = [Math.cos(e.angle * Math.PI / 180), Math.sin(e.angle * Math.PI / 180)];
            const long = Math.max(1, (area.width * Math.abs(c)) + (area.height * Math.abs(s)));
            const [mx, my] = [area.x + (area.width / 2), area.y + (area.height / 2)];
            const at = (i: number): number => Math.min(1, Math.max(0, 0.5 +
                ((((i % width) + 0.5 - mx) * c) + ((Math.floor(i / width) + 0.5 - my) * s)) / long));
            // 两种颜色先后盖上去：先盖的那层要多盖一点，合起来的浓度才处处是 opacity。
            lay(pixels, e.colour, e.opacity, i => 255 * (1 - at(i)) / Math.max(1e-6, 1 - (e.opacity * at(i))), false, true);
            lay(pixels, e.to, e.opacity, i => 255 * at(i), false, true);
        } else if (e.type === 'bevel') {
            const light = facing(solid, width, height, e.size, e.angle, e.smooth);
            lay(pixels, e.colour, e.opacity, i => Math.max(0, light[i]) * 255, false, true);
            lay(pixels, e.shade, e.opacity, i => Math.max(0, -light[i]) * 255, false, true);
        } else if (e.type === 'inner') {
            // 外面的那片挪进来，落在图形里面的部分就是影子。
            const outside = alpha.map(a => 255 - a);
            const hole = e.blur > 0 ? softBlur(outside, width, height, 1, e.blur / 2) : outside;
            const [dx, dy] = [Math.round(e.dx), Math.round(e.dy)];
            lay(pixels, e.colour, e.opacity, i => {
                const x = Math.min(width - 1, Math.max(0, (i % width) - dx));
                const y = Math.min(height - 1, Math.max(0, Math.floor(i / width) - dy));
                return hole[(y * width) + x];
            }, false, true);
        } else if (e.type === 'glow') {
            const light = spread(e.size / 2, e.size / 3);
            lay(pixels, e.colour, e.opacity, i => light[i], true);
        } else {
            const cast = e.blur > 0 ? spread(0, e.blur / 2) : alpha;
            const [dx, dy] = [Math.round(e.dx), Math.round(e.dy)];
            lay(pixels, e.colour, e.opacity, i => {
                const x = (i % width) - dx;
                const y = Math.floor(i / width) - dy;
                return x < 0 || y < 0 || x >= width || y >= height ? 0 : cast[(y * width) + x];
            }, true);
        }
    }
};

const ORDER = {overlay: 0, gradient: 1, inner: 2, bevel: 3, outline: 4, glow: 5, shadow: 6};
