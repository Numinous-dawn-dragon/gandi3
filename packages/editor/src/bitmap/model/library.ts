import {Brush, TipImage, baseBrush} from './brush';
import {tm} from '@/i18n/core';

/**
 * 内置笔刷。
 *
 * 发布之后 id 和手感都不改、不删，只往里加：别人的作品和习惯都建在上面。
 * 笔尖和纸纹全部现算，不带图片文件；同一个种子每次算出来一样。
 */

const random = (seed: number): (() => number) => {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
};

/** 可以无缝平铺的平滑噪声，0–1。 */
const clouds = (size: number, cells: number, seed: number): ((x: number, y: number) => number) => {
    const next = random(seed);
    const grid = Float32Array.from({length: cells * cells}, next);
    const at = (x: number, y: number): number => grid[((y % cells) * cells) + (x % cells)];
    const ease = (t: number): number => t * t * (3 - (2 * t));
    return (x, y) => {
        const gx = x / size * cells;
        const gy = y / size * cells;
        const [ix, iy] = [Math.floor(gx), Math.floor(gy)];
        const [tx, ty] = [ease(gx - ix), ease(gy - iy)];
        return (((at(ix, iy) * (1 - tx)) + (at(ix + 1, iy) * tx)) * (1 - ty)) +
            (((at(ix, iy + 1) * (1 - tx)) + (at(ix + 1, iy + 1) * tx)) * ty);
    };
};

const image = (size: number, value: (x: number, y: number) => number): TipImage => ({
    size,
    data: Uint8Array.from({length: size * size}, (_, i) =>
        Math.round(Math.min(1, Math.max(0, value(i % size, Math.floor(i / size)))) * 255))
});

const TIP = 128;

/** 一个圆，里面按 inside(x, y, 离心 0–1) 决定浓淡，边缘收干净。 */
const disc = (inside: (x: number, y: number, r: number) => number): TipImage => image(TIP, (x, y) => {
    const r = Math.hypot(x + 0.5 - (TIP / 2), y + 0.5 - (TIP / 2)) / (TIP / 2);
    return r >= 1 ? 0 : inside(x, y, r) * Math.min(1, (1 - r) * 16);
});

const contrast = (v: number, middle: number, gain: number): number => ((v - middle) * gain) + 0.5;

const graphite = disc((() => {
    const fine = clouds(TIP, 40, 11);
    return (x, y, r) => contrast(fine(x, y), 0.5, 3) * (1 - (r * r * 0.6));
})());
const chalk = disc((() => {
    const big = clouds(TIP, 12, 21);
    const fine = clouds(TIP, 48, 22);
    return (x, y, r) => contrast((big(x, y) * 0.55) + (fine(x, y) * 0.45), 0.46 + (r * 0.12), 7);
})());
const ragged = disc((() => {
    const edge = clouds(TIP, 14, 31);
    return (x, y, r) => contrast(edge(x, y) * 0.5, r - 0.55, 12);
})());
const sponge = disc((() => {
    const holes = clouds(TIP, 9, 41);
    const fine = clouds(TIP, 30, 42);
    return (x, y, r) => contrast((holes(x, y) * 0.7) + (fine(x, y) * 0.3), 0.5 + (r * 0.1), 9);
})());
const wash = disc((() => {
    const cloud = clouds(TIP, 7, 51);
    // 水彩干了以后边上深、中间浅。
    return (x, y, r) => (0.45 + (cloud(x, y) * 0.35)) * (0.6 + (0.9 * (r ** 4)));
})());
/** 横着一排鬃毛，配合「沿笔迹」转向，拖出来就是丝。 */
const bristles = (() => {
    const next = random(61);
    const hairs = Float32Array.from({length: TIP}, () => (next() < 0.3 ? 0 : 0.35 + (next() * 0.65)));
    return disc((x, y, r) => (Math.abs(x - (TIP / 2)) < TIP * 0.16 ? hairs[y] * (1 - (r * 0.3)) : 0));
})();
const dots = (count: number, small: number, large: number, seed: number): TipImage => {
    const next = random(seed);
    const list = Array.from({length: count}, () => {
        const a = next() * Math.PI * 2;
        const d = Math.sqrt(next()) * TIP * 0.42;
        return {x: (TIP / 2) + (Math.cos(a) * d), y: (TIP / 2) + (Math.sin(a) * d), r: small + ((next() ** 3) * (large - small))};
    });
    return image(TIP, (x, y) => Math.max(...list.map(o => o.r + 0.5 - Math.hypot(x + 0.5 - o.x, y + 0.5 - o.y))));
};
const leaf = image(TIP, (x, y) => {
    const u = (x + 0.5) / TIP;
    const v = Math.abs(((y + 0.5) / TIP) - 0.5);
    const half = 0.26 * (Math.sin(Math.PI * (u ** 0.75)) ** 0.9);
    // 中间留一条叶脉。
    return Math.min((half - v) * TIP, 1) * (v < 0.012 && u < 0.85 ? 0.35 : 1);
});
const blade = image(TIP, (x, y) => {
    const u = (x + 0.5) / TIP;
    const bend = 0.5 + (0.16 * (u ** 2)) - 0.05;
    return (((0.07 * (1 - u)) - Math.abs(((y + 0.5) / TIP) - bend)) * TIP) + 0.5;
});

export const paper = image(256, (() => {
    const big = clouds(256, 48, 71);
    const fine = clouds(256, 120, 72);
    return (x: number, y: number) => contrast((big(x, y) * 0.5) + (fine(x, y) * 0.5), 0.5, 2.4);
})());
export const canvasWeave = image(64, (x, y) => {
    const across = Math.abs(Math.sin(x / 64 * Math.PI * 8));
    const down = Math.abs(Math.sin(y / 64 * Math.PI * 8));
    return 0.25 + (0.75 * ((Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? across : down));
});

/** 自定义笔刷选笔尖、选纸纹时列出来的。 */
export const TIPS: {id: string; name: string; tip: Brush['tip']}[] = [
    {id: 'round', name: tm('圆形'), tip: 'round'},
    {id: 'graphite', name: tm('石墨'), tip: graphite},
    {id: 'chalk', name: tm('粉笔'), tip: chalk},
    {id: 'ragged', name: tm('毛边'), tip: ragged},
    {id: 'sponge', name: tm('海绵'), tip: sponge},
    {id: 'wash', name: tm('水渍'), tip: wash},
    {id: 'bristles', name: tm('鬃毛'), tip: bristles},
    {id: 'spray', name: tm('喷点'), tip: dots(70, 0.6, 3, 81)},
    {id: 'splash', name: tm('墨点'), tip: dots(16, 1.5, 15, 82)},
    {id: 'leaf', name: tm('树叶'), tip: leaf},
    {id: 'blade', name: tm('草叶'), tip: blade}
];
const tipOf = (id: string): Brush['tip'] => (TIPS.find(t => t.id === id) as typeof TIPS[number]).tip;

export const GRAINS: {id: string; name: string; image: TipImage}[] = [
    {id: 'paper', name: tm('画纸'), image: paper},
    {id: 'canvas', name: tm('画布'), image: canvasWeave}
];

const make = (group: string, id: string, name: string, over: Partial<Brush>): Brush =>
    ({...baseBrush, id, name, group, ...over});

export const GROUPS: {id: string; name: string}[] = [
    {id: 'line', name: tm('勾线')},
    {id: 'sketch', name: tm('草稿')},
    {id: 'paint', name: tm('上色')},
    {id: 'texture', name: tm('质感')},
    {id: 'scatter', name: tm('点缀')},
    {id: 'pixel', name: tm('像素')}
];

export const BUILTIN: readonly Brush[] = [
    make('line', 'line.hard', tm('硬边圆笔'), {size: 8, spacing: 0.06}),
    make('line', 'line.ink', tm('墨线'), {size: 10, spacing: 0.05, minSize: 0.05, taperIn: 5, taperOut: 7}),
    make('line', 'line.pen', tm('钢笔'), {size: 6, spacing: 0.05, minSize: 0.35, taperIn: 1.5, taperOut: 2}),
    make('line', 'line.nib', tm('斜头笔'), {size: 14, spacing: 0.03, roundness: 0.22, angle: -0.75}),
    make('line', 'line.rough', tm('毛边线'), {size: 10, tip: tipOf('ragged'), spacing: 0.1, turn: 'random', minSize: 0.2, taperIn: 2, taperOut: 4}),
    make('line', 'line.dry', tm('枯笔'), {size: 24, tip: tipOf('bristles'), spacing: 0.03, turn: 'follow', minSize: 0.3, taperIn: 1, taperOut: 3}),

    make('sketch', 'sketch.pencil', tm('铅笔'), {tiltSize: 5, tiltFlow: 0.65, size: 6, tip: tipOf('graphite'), spacing: 0.12, turn: 'random', flow: 0.65, minSize: 0.5, minFlow: 0.2, grain: {image: paper, scale: 1, depth: 0.7}}),
    make('sketch', 'sketch.soft', tm('软铅'), {tiltSize: 2.5, tiltFlow: 0.4, size: 22, tip: tipOf('graphite'), spacing: 0.1, turn: 'random', flow: 0.3, minFlow: 0.1, grain: {image: paper, scale: 1, depth: 0.85}}),
    make('sketch', 'sketch.charcoal', tm('炭笔'), {tiltSize: 2, tiltFlow: 0.3, size: 26, tip: tipOf('chalk'), spacing: 0.08, turn: 'random', flow: 0.6, minSize: 0.6, minFlow: 0.3, grain: {image: paper, scale: 1.5, depth: 0.6}}),
    make('sketch', 'sketch.crayon', tm('蜡笔'), {tiltSize: 1.5, tiltFlow: 0.2, size: 18, tip: tipOf('sponge'), spacing: 0.1, turn: 'random', flow: 0.8, minSize: 0.8, grain: {image: paper, scale: 2, depth: 0.8}}),

    make('paint', 'paint.round', tm('不透明圆笔'), {size: 40, spacing: 0.06, minSize: 0.3}),
    make('paint', 'paint.soft', tm('软边圆笔'), {size: 80, hardness: 0, spacing: 0.08, flow: 0.25, minFlow: 0.1}),
    make('paint', 'paint.air', tm('喷枪'), {size: 140, hardness: 0, spacing: 0.05, flow: 0.06, minFlow: 0.1}),
    make('paint', 'paint.half', tm('半软圆笔'), {size: 50, hardness: 0.6, spacing: 0.06, flow: 0.5, minSize: 0.4, minFlow: 0.3}),
    make('paint', 'paint.marker', tm('平头马克'), {size: 36, spacing: 0.03, roundness: 0.3, angle: -0.6}),
    make('paint', 'paint.flat', tm('方笔厚涂'), {size: 46, tip: tipOf('bristles'), spacing: 0.04, turn: 'follow', flow: 0.75, minSize: 0.7, minFlow: 0.4}),
    make('paint', 'paint.thick', tm('厚涂'), {size: 48, tip: tipOf('sponge'), spacing: 0.06, turn: 'random', flow: 0.7, minSize: 0.5, minFlow: 0.4}),
    make('paint', 'paint.wash', tm('水彩'), {size: 70, tip: tipOf('wash'), spacing: 0.12, turn: 'random', flow: 0.14, sizeJitter: 0.15, minSize: 0.5, grain: {image: paper, scale: 2, depth: 0.25}}),
    make('paint', 'paint.oil', tm('油画'), {size: 48, tip: tipOf('bristles'), spacing: 0.05, turn: 'follow', minSize: 0.7, mix: {load: 0.22, strength: 0.75}}),
    make('paint', 'paint.blend', tm('混色圆笔'), {size: 46, hardness: 0.5, spacing: 0.06, flow: 0.8, minSize: 0.4, mix: {load: 0.1, strength: 0.85}}),
    make('paint', 'paint.knife', tm('刮刀'), {size: 60, roundness: 0.18, spacing: 0.03, turn: 'follow', mix: {load: 0.05, strength: 0.93}}),
    make('paint', 'paint.wet', tm('湿边水彩'), {size: 64, hardness: 0.75, spacing: 0.06, flow: 0.7, minSize: 0.4, minFlow: 0.4, wet: 0.65, grain: {image: paper, scale: 2, depth: 0.3}}),
    make('paint', 'paint.felt', tm('水彩笔'), {size: 18, spacing: 0.05, flow: 0.8, minSize: 0.7, wet: 0.35}),

    make('texture', 'texture.chalk', tm('粉笔'), {size: 34, tip: tipOf('chalk'), spacing: 0.12, turn: 'random', flow: 0.8, minSize: 0.7}),
    make('texture', 'texture.sponge', tm('海绵'), {size: 80, tip: tipOf('sponge'), spacing: 0.35, turn: 'random', flow: 0.55, sizeJitter: 0.3, scatter: 0.15}),
    make('texture', 'texture.canvas', tm('画布纹'), {size: 70, hardness: 0.3, spacing: 0.08, flow: 0.35, grain: {image: canvasWeave, scale: 1, depth: 0.9}}),
    make('texture', 'texture.paper', tm('纸纹'), {size: 90, hardness: 0.2, spacing: 0.08, flow: 0.25, grain: {image: paper, scale: 2, depth: 1}}),
    make('texture', 'texture.rock', tm('岩石'), {size: 60, tip: tipOf('ragged'), spacing: 0.3, turn: 'random', flow: 0.6, sizeJitter: 0.5, flowJitter: 0.5, scatter: 0.2}),
    make('texture', 'texture.grit', tm('粗粉笔'), {size: 44, tip: tipOf('chalk'), spacing: 0.08, turn: 'random', minSize: 0.7, dual: {tip: tipOf('sponge'), scale: 0.7, spacing: 0.4, scatter: 0.5}}),
    make('texture', 'texture.scrape', tm('皴擦'), {size: 56, tip: tipOf('bristles'), spacing: 0.03, turn: 'follow', flow: 0.9, minSize: 0.6, dual: {tip: tipOf('ragged'), scale: 0.6, spacing: 0.5, scatter: 0.8}}),
    make('texture', 'texture.moss', tm('苔藓'), {size: 60, tip: tipOf('sponge'), spacing: 0.25, turn: 'random', flow: 0.8, sizeJitter: 0.4, scatter: 0.3, tint: {hue: 0.05, saturation: 0.2, value: 0.25, back: 0, perStroke: false}}),

    make('scatter', 'scatter.spray', tm('喷点'), {size: 70, tip: tipOf('spray'), spacing: 0.25, turn: 'random', sizeJitter: 0.3}),
    make('scatter', 'scatter.splash', tm('墨点'), {size: 90, tip: tipOf('splash'), spacing: 0.7, turn: 'random', sizeJitter: 0.6, scatter: 0.3}),
    make('scatter', 'scatter.leaf', tm('树叶'), {size: 34, tip: tipOf('leaf'), spacing: 0.45, turn: 'random', sizeJitter: 0.5, scatter: 0.6}),
    make('scatter', 'scatter.grass', tm('草丛'), {size: 54, tip: tipOf('blade'), spacing: 0.12, angle: -1.35, sizeJitter: 0.55, scatter: 0.08}),
    make('scatter', 'scatter.star', tm('光点'), {size: 16, hardness: 0.1, spacing: 1.6, sizeJitter: 0.8, flowJitter: 0.5, scatter: 2.2}),
    make('scatter', 'scatter.foliage', tm('树冠'), {size: 40, tip: tipOf('leaf'), spacing: 0.3, turn: 'random', sizeJitter: 0.5, scatter: 0.9, tint: {hue: 0.06, saturation: 0.2, value: 0.3, back: 0.3, perStroke: false}}),
    make('scatter', 'scatter.meadow', tm('杂草'), {size: 60, tip: tipOf('blade'), spacing: 0.1, angle: -1.35, sizeJitter: 0.6, scatter: 0.15, tint: {hue: 0.04, saturation: 0.15, value: 0.25, back: 0.25, perStroke: false}}),
    make('scatter', 'scatter.confetti', tm('彩点'), {size: 14, spacing: 1.1, sizeJitter: 0.6, scatter: 2.4, tint: {hue: 1, saturation: 0.1, value: 0.1, back: 0, perStroke: false}}),

    make('pixel', 'pixel.one', tm('像素笔'), {size: 1, pixel: {shape: 'square', dither: false}}),
    make('pixel', 'pixel.round', tm('像素圆头'), {size: 3, pixel: {shape: 'round', dither: false}}),
    make('pixel', 'pixel.block', tm('像素方头'), {size: 4, pixel: {shape: 'square', dither: false}}),
    make('pixel', 'pixel.dither', tm('抖动笔'), {size: 5, pixel: {shape: 'round', dither: true}})
];
