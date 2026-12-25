import {RGB, Tone, adjust as adjustTone, mapColours, replaceColour} from './colour';

/**
 * 逐像素的调色。同一份描述既能直接改像素，也能当调整图层（不改像素、随时再调）。
 *
 * 要看周围像素的（模糊、锐化……）在 filter.ts。
 */

/** 横竖都是 0–1，按 x 排好。 */
export type Curve = readonly {x: number; y: number}[];

export interface ColourStop {
    /** 0–1。 */
    at: number;
    colour: RGB;
}

export type Adjust =
    | ({type: 'tone'} & Tone)
    | {type: 'levels'; black: number; gamma: number; white: number; low: number; high: number}
    | {type: 'curves'; rgb: Curve; r: Curve; g: Curve; b: Curve}
    /** 每组是红绿蓝，−100–100。 */
    | {type: 'balance'; shadows: RGB; middle: RGB; lights: RGB}
    | {type: 'map'; stops: readonly ColourStop[]}
    | {type: 'posterize'; levels: number}
    | {type: 'threshold'; at: number}
    | {type: 'invert'}
    /** 接近 from 的换成 to，明暗差别照留。 */
    | {type: 'replace'; from: RGB; to: RGB; tolerance: number};

export const STRAIGHT: Curve = [{x: 0, y: 0}, {x: 1, y: 1}];

/** 单调的平滑曲线：过每个点，两点之间不会冲过头。压感曲线也用它。 */
export const curveAt = (curve: Curve): ((x: number) => number) => {
    const n = curve.length;
    if (n < 2) {
        return x => (n ? curve[0].y : x);
    }
    const slope = curve.slice(1).map((p, i) => (p.y - curve[i].y) / Math.max(1e-6, p.x - curve[i].x));
    const tangent = curve.map((_, i) => {
        if (i === 0 || i === n - 1) {
            return slope[Math.min(i, n - 2)];
        }
        const [a, b] = [slope[i - 1], slope[i]];
        return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
    });
    return x => {
        if (x <= curve[0].x) {
            return curve[0].y;
        }
        if (x >= curve[n - 1].x) {
            return curve[n - 1].y;
        }
        let i = 0;
        while (x > curve[i + 1].x) {
            i++;
        }
        const h = Math.max(1e-6, curve[i + 1].x - curve[i].x);
        const t = (x - curve[i].x) / h;
        const u = 1 - t;
        return (curve[i].y * (1 + (2 * t)) * u * u) + (tangent[i] * h * t * u * u) +
            (curve[i + 1].y * (3 - (2 * t)) * t * t) - (tangent[i + 1] * h * t * t * u);
    };
};

export const stopsAt = (stops: readonly ColourStop[], t: number): RGB => {
    const list = [...stops].sort((a, b) => a.at - b.at);
    const after = list.findIndex(stop => stop.at >= t);
    if (after <= 0) {
        return list[after < 0 ? list.length - 1 : 0].colour;
    }
    const [a, b] = [list[after - 1], list[after]];
    const k = (t - a.at) / Math.max(1e-6, b.at - a.at);
    return [
        a.colour[0] + ((b.colour[0] - a.colour[0]) * k), a.colour[1] + ((b.colour[1] - a.colour[1]) * k),
        a.colour[2] + ((b.colour[2] - a.colour[2]) * k)
    ];
};

const table = (value: (x: number) => number): Uint8ClampedArray =>
    Uint8ClampedArray.from({length: 256}, (_, i) => value(i / 255) * 255);

/** 三个通道各查各的表就行的那几种。 */
const tablesOf = (adjust: Adjust): [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray] | null => {
    const same = (value: (x: number) => number): ReturnType<typeof tablesOf> => {
        const t = table(value);
        return [t, t, t];
    };
    switch (adjust.type) {
    case 'levels': {
        const {black, white, low, high} = adjust;
        const span = Math.max(1, white - black) / 255;
        return same(x => {
            const t = Math.min(1, Math.max(0, (x - (black / 255)) / span)) ** (1 / Math.max(0.01, adjust.gamma));
            return (low + ((high - low) * t)) / 255;
        });
    }
    case 'curves': {
        const all = curveAt(adjust.rgb);
        return [adjust.r, adjust.g, adjust.b].map(one => {
            const own = curveAt(one);
            return table(x => all(own(x)));
        }) as [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray];
    }
    case 'balance':
        return [0, 1, 2].map(c => table(x => x + ((
            (adjust.shadows[c] * ((1 - x) ** 2)) + (adjust.middle[c] * 4 * x * (1 - x) * 0.6) + (adjust.lights[c] * (x ** 2))
        ) / 100 * 0.4))) as [Uint8ClampedArray, Uint8ClampedArray, Uint8ClampedArray];
    case 'posterize': {
        const n = Math.max(2, Math.round(adjust.levels));
        return same(x => Math.min(n - 1, Math.floor(x * n)) / (n - 1));
    }
    case 'invert':
        return same(x => 1 - x);
    default:
        return null;
    }
};

export const applyAdjust = (pixels: Uint8ClampedArray, mask: Uint8Array | null, adjust: Adjust): void => {
    if (adjust.type === 'tone') {
        adjustTone(pixels, mask, adjust);
        return;
    }
    if (adjust.type === 'replace') {
        replaceColour(pixels, mask, adjust.from, adjust.to, adjust.tolerance);
        return;
    }
    const tables = tablesOf(adjust);
    if (tables) {
        const [tr, tg, tb] = tables;
        mapColours(pixels, mask, (r, g, b) => [tr[r], tg[g], tb[b]]);
        return;
    }
    const byLight: RGB[] = Array.from({length: 256}, (_, i) => {
        if (adjust.type === 'map') {
            return stopsAt(adjust.stops, i / 255);
        }
        const on = adjust.type === 'threshold' && i >= adjust.at ? 255 : 0;
        return [on, on, on];
    });
    mapColours(pixels, mask, (r, g, b) => byLight[Math.round((r * 0.299) + (g * 0.587) + (b * 0.114))]);
};
