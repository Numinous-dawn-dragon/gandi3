import {Box, Surface, unionBox} from './surface';
import {Layer} from './doc';
import {applyAdjust} from './adjust';
import {applyEffects, reachOf} from './effects';
import {tm} from '@/i18n/core';

/**
 * 把图层叠成一张图。
 *
 * 存盘的 PNG、取色、「所有图层」填充用的都是这里；画布上的显示以后走显卡，结果以这里为准。
 * 全程不预乘，公式照 W3C Compositing 的写法。
 */

export type Blend = 'normal' | 'dissolve' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten' | 'add' |
    'dodge' | 'burn' | 'hard' | 'soft' | 'difference' | 'hue' | 'saturation' | 'colour' | 'luminosity' |
    'linearBurn' | 'darker' | 'lighter' | 'vivid' | 'linear' | 'pin' | 'hardMix' | 'exclusion' | 'subtract' | 'divide';

/** 界面上的顺序和名字，按常用程度和类别分组。 */
export const BLENDS: {id: Blend; name: string}[][] = [
    [{id: 'normal', name: tm('正常', '混合模式')}, {id: 'dissolve', name: tm('溶解')}],
    [{id: 'multiply', name: tm('正片叠底')}, {id: 'darken', name: tm('变暗')}, {id: 'burn', name: tm('颜色加深')},
        {id: 'linearBurn', name: tm('线性加深')}, {id: 'darker', name: tm('深色')}],
    [{id: 'screen', name: tm('滤色')}, {id: 'lighten', name: tm('变亮')}, {id: 'dodge', name: tm('颜色减淡')},
        {id: 'add', name: tm('线性减淡')}, {id: 'lighter', name: tm('浅色')}],
    [{id: 'overlay', name: tm('叠加')}, {id: 'soft', name: tm('柔光')}, {id: 'hard', name: tm('强光')},
        {id: 'vivid', name: tm('亮光')}, {id: 'linear', name: tm('线性光')}, {id: 'pin', name: tm('点光')},
        {id: 'hardMix', name: tm('实色混合')}],
    [{id: 'difference', name: tm('差值')}, {id: 'exclusion', name: tm('排除')}, {id: 'subtract', name: tm('减去')},
        {id: 'divide', name: tm('划分')}],
    [{id: 'hue', name: tm('色相')}, {id: 'saturation', name: tm('饱和度')}, {id: 'colour', name: tm('颜色')},
        {id: 'luminosity', name: tm('明度')}]
];

type Channel = (under: number, over: number) => number;

const hard: Channel = (u, o) => (o <= 0.5 ? 2 * u * o : 1 - (2 * (1 - u) * (1 - o)));

const dodge: Channel = (u, o) => (u === 0 ? 0 : o >= 1 ? 1 : Math.min(1, u / (1 - o)));
const burn: Channel = (u, o) => (u >= 1 ? 1 : o <= 0 ? 0 : 1 - Math.min(1, (1 - u) / o));

const CHANNELS: Partial<Record<Blend, Channel>> = {
    multiply: (u, o) => u * o,
    screen: (u, o) => u + o - (u * o),
    overlay: (u, o) => hard(o, u),
    darken: (u, o) => (u < o ? u : o),
    lighten: (u, o) => (u > o ? u : o),
    add: (u, o) => (u + o > 1 ? 1 : u + o),
    dodge,
    burn,
    linearBurn: (u, o) => Math.max(0, u + o - 1),
    vivid: (u, o) => (o <= 0.5 ? burn(u, 2 * o) : dodge(u, (2 * o) - 1)),
    linear: (u, o) => Math.min(1, Math.max(0, u + (2 * o) - 1)),
    pin: (u, o) => (o <= 0.5 ? Math.min(u, 2 * o) : Math.max(u, (2 * o) - 1)),
    hardMix: (u, o) => (u + o >= 1 ? 1 : 0),
    exclusion: (u, o) => u + o - (2 * u * o),
    subtract: (u, o) => Math.max(0, u - o),
    divide: (u, o) => (u === 0 ? 0 : o <= 0 ? 1 : Math.min(1, u / o)),
    hard,
    soft: (u, o) => {
        if (o <= 0.5) {
            return u - ((1 - (2 * o)) * u * (1 - u));
        }
        const d = u <= 0.25 ? ((((16 * u) - 12) * u) + 4) * u : Math.sqrt(u);
        return u + (((2 * o) - 1) * (d - u));
    },
    difference: (u, o) => Math.abs(u - o)
};

type Colour = [number, number, number];

const lum = (c: Colour): number => (0.3 * c[0]) + (0.59 * c[1]) + (0.11 * c[2]);
const sat = (c: Colour): number => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);

const withLum = (c: Colour, to: number): Colour => {
    const shift = to - lum(c);
    const out: Colour = [c[0] + shift, c[1] + shift, c[2] + shift];
    const low = Math.min(out[0], out[1], out[2]);
    const high = Math.max(out[0], out[1], out[2]);
    const squeeze = (k: number): Colour =>
        [to + ((out[0] - to) * k), to + ((out[1] - to) * k), to + ((out[2] - to) * k)];
    if (low < 0) {
        return squeeze(to / (to - low));
    }
    return high > 1 ? squeeze((1 - to) / (high - to)) : out;
};

const withSat = (c: Colour, to: number): Colour => {
    const low = Math.min(c[0], c[1], c[2]);
    const span = Math.max(c[0], c[1], c[2]) - low;
    return span <= 0 ? [0, 0, 0] : [(c[0] - low) * to / span, (c[1] - low) * to / span, (c[2] - low) * to / span];
};

const WHOLE: Partial<Record<Blend, (under: Colour, over: Colour) => Colour>> = {
    hue: (u, o) => withLum(withSat(o, sat(u)), lum(u)),
    saturation: (u, o) => withLum(withSat(u, sat(o)), lum(u)),
    colour: (u, o) => withLum(o, lum(u)),
    luminosity: (u, o) => withLum(u, lum(o)),
    darker: (u, o) => (lum(u) < lum(o) ? u : o),
    lighter: (u, o) => (lum(u) > lum(o) ? u : o)
};

/** 一个颜色按这种模式叠到另一个上，0–1。正常和溶解不改颜色，返回 null。 */
export const mixerOf = (blend: Blend): ((under: Colour, over: Colour) => Colour) | null => {
    const channel = CHANNELS[blend];
    return WHOLE[blend] ?? (channel ? (u, o) => [channel(u[0], o[0]), channel(u[1], o[1]), channel(u[2], o[2])] : null);
};

const scatter = (x: number, y: number): number => {
    const h = Math.imul((x * 374761393) ^ (y * 668265263), 1274126177);
    return ((h ^ (h >>> 15)) >>> 0) / 4294967296;
};

/**
 * over 叠到 under 上，写回 under。两张都是 RGBA8、一样大。
 * clip 给了就只在它不透明的地方画（剪贴到下一层）。at 只有「溶解」用：撒点跟着画布位置走，重画一小块时不跳。
 */
export const blendOnto = (
    under: Uint8ClampedArray, over: Uint8ClampedArray, blend: Blend, opacity: number, clip?: Uint8Array | null, at?: Box
): void => {
    const channel = CHANNELS[blend];
    const whole = WHOLE[blend];
    if (blend === 'normal' && !clip) {
        coverOnto(under, over, opacity);
        return;
    }
    for (let p = 0, i = 0; p < under.length; p += 4, i++) {
        let a = (over[p + 3] / 255) * opacity;
        if (clip) {
            a *= clip[i] / 255;
        }
        if (blend === 'dissolve' && at) {
            a = scatter(at.x + (i % at.width), at.y + Math.floor(i / at.width)) < a ? 1 : 0;
        }
        if (a <= 0) {
            continue;
        }
        const back = under[p + 3] / 255;
        let r = over[p];
        let g = over[p + 1];
        let b = over[p + 2];
        if (back > 0 && (channel || whole)) {
            const u: Colour = [under[p] / 255, under[p + 1] / 255, under[p + 2] / 255];
            const o: Colour = [r / 255, g / 255, b / 255];
            const mixed: Colour = whole ? whole(u, o) :
                [(channel as Channel)(u[0], o[0]), (channel as Channel)(u[1], o[1]), (channel as Channel)(u[2], o[2])];
            // 底下半透明时，露空的部分用原色。
            r = ((1 - back) * r) + (back * mixed[0] * 255);
            g = ((1 - back) * g) + (back * mixed[1] * 255);
            b = ((1 - back) * b) + (back * mixed[2] * 255);
        }
        const out = a + (back * (1 - a));
        const k = a / out;
        under[p] += (r - under[p]) * k;
        under[p + 1] += (g - under[p + 1]) * k;
        under[p + 2] += (b - under[p + 2]) * k;
        under[p + 3] = out * 255;
    }
};

/** 正常模式占九成，单独走一条：空的跳过，不透明的整格抄过去。 */
const coverOnto = (under: Uint8ClampedArray, over: Uint8ClampedArray, opacity: number): void => {
    const [to, from] = [under, over].map(d => new Uint32Array(d.buffer, d.byteOffset, d.length >> 2));
    const solid = opacity >= 1;
    for (let i = 0, p = 0; i < to.length; i++, p += 4) {
        const own = over[p + 3];
        if (own === 0) {
            continue;
        }
        const back = under[p + 3];
        if (solid && (own === 255 || back === 0)) {
            to[i] = from[i];
            continue;
        }
        const a = (own / 255) * opacity;
        const out = a + ((back / 255) * (1 - a));
        const k = a / out;
        under[p] += (over[p] - under[p]) * k;
        under[p + 1] += (over[p + 1] - under[p + 1]) * k;
        under[p + 2] += (over[p + 2] - under[p + 2]) * k;
        under[p + 3] = out * 255;
    }
};

const touches = (surface: Surface, box: Box): boolean => {
    let any = false;
    surface.eachTile(box, key => {
        any ||= surface.tiles.has(key);
    });
    return any;
};

/** 图层的内容占多大；组是里面的合起来。 */
const areaOf = (layer: Layer): Box | null => (layer.kind === 'paint' ? layer.surface.area :
    layer.kind === 'group' ? layer.children.reduce<Box | null>((sum, l) => unionBox(sum, areaOf(l)), null) : null);

/** 有渐变叠加的图层各占多大。画一笔把图层撑大了，整层的渐变都会变，不能只重叠画过的那一小块。 */
export const spansOf = (layers: readonly Layer[]): string => layers.map(layer => {
    const box = layer.effects?.some(e => e.type === 'gradient') ? areaOf(layer) : null;
    return `${box ? [box.x, box.y, box.width, box.height].join() : ''}${layer.kind === 'group' ? spansOf(layer.children) : ''}`;
}).join('');

/** 一层自己画出来的样子：内容、蒙版、效果。alpha 是没算效果时的透明度，剪贴认它。 */
const drawn = (layer: Exclude<Layer, {kind: 'adjust'}>, box: Box): {pixels: Uint8ClampedArray; alpha: Uint8Array} => {
    const reach = reachOf(layer.effects);
    const wide = {x: box.x - reach, y: box.y - reach, width: box.width + (reach * 2), height: box.height + (reach * 2)};
    const pixels = layer.kind === 'group' ? flatten(layer.children, wide) : layer.surface.read(wide);
    if (layer.mask && !layer.maskOff) {
        const hide = layer.mask.read(wide);
        for (let p = 3; p < pixels.length; p += 4) {
            pixels[p] = pixels[p] * (255 - hide[p]) / 255;
        }
    }
    const alpha = new Uint8Array(box.width * box.height);
    for (let y = 0, i = 0; y < box.height; y++) {
        for (let x = 0; x < box.width; x++, i++) {
            alpha[i] = pixels[((((y + reach) * wide.width) + x + reach) * 4) + 3];
        }
    }
    if (!layer.effects?.length) {
        return {pixels, alpha};
    }
    const area = layer.effects.some(e => e.type === 'gradient') ? areaOf(layer) : null;
    applyEffects(pixels, wide.width, wide.height, layer.effects, area ? {...area, x: area.x - wide.x, y: area.y - wide.y} : undefined);
    const out = new Uint8ClampedArray(box.width * box.height * 4);
    for (let y = 0; y < box.height; y++) {
        const from = (((y + reach) * wide.width) + reach) * 4;
        out.set(pixels.subarray(from, from + (box.width * 4)), y * box.width * 4);
    }
    return {pixels: out, alpha};
};

/** 从下往上叠到一半的样子。 */
interface Pile {
    out: Uint8ClampedArray;
    /** 剪贴的底：往下第一个不剪贴的图层的透明度。它藏起来时，剪贴在它上面的也不画。 */
    base: Uint8Array | null;
    shown: boolean;
}

/** 把 layers 里 [to, from] 这几层接着叠上去。 */
const pileUp = (pile: Pile, layers: readonly Layer[], from: number, to: number, box: Box): void => {
    const {out} = pile;
    let {base, shown} = pile;
    for (let i = from; i >= to; i--) {
        const layer = layers[i];
        if (!layer.clip) {
            shown = layer.visible;
            base = null;
        }
        if (!layer.visible || !shown || layer.opacity <= 0) {
            continue;
        }
        if (layer.kind === 'adjust') {
            const amount = new Uint8Array(box.width * box.height).fill(Math.round(layer.opacity * 255));
            const hide = layer.mask && !layer.maskOff ? layer.mask.read(box) : null;
            for (let n = 0; n < amount.length && (hide || (layer.clip && base)); n++) {
                amount[n] *= (hide ? 255 - hide[(n * 4) + 3] : 255) / 255 * (layer.clip && base ? base[n] / 255 : 1);
            }
            applyAdjust(out, amount, layer.adjust);
            continue;
        }
        if (layer.kind === 'paint' && !layer.effects?.length && !touches(layer.surface, box)) {
            // 这一块整个是空的：不用读、不用叠；剪贴在它上面的也什么都露不出来。
            base = layer.clip ? base : new Uint8Array(box.width * box.height);
            continue;
        }
        const {pixels, alpha} = drawn(layer, box);
        if (!layer.clip) {
            base = alpha;
        }
        blendOnto(out, pixels, layer.blend, layer.opacity, layer.clip ? base : null, box);
    }
    pile.base = base;
    pile.shown = shown;
};

const empty = (box: Box): Pile => ({out: new Uint8ClampedArray(box.width * box.height * 4), base: null, shown: true});

/** 把一串图层（下标 0 在最上面）在 box 里叠出来。 */
export const flatten = (layers: readonly Layer[], box: Box): Uint8ClampedArray => {
    const pile = empty(box);
    pileUp(pile, layers, layers.length - 1, 0, box);
    return pile.out;
};

/**
 * 画一笔的时候只有手上这一层在变：它下面的叠一次就存着，上面的能先合成一张的也存着。
 *
 * 十来层的大画布用大笔刷，叠图层占了八成时间，存下来以后每一帧只剩两次叠加。一笔画完就扔。
 */
export class PileCache {
    private readonly layers: readonly Layer[];
    private readonly at: number;
    /** 上面全是正常模式、又不剪贴到手上这层：可以先合成一张。 */
    private readonly plain: boolean;
    private readonly kept = new Map<number, {under: Pile; over: Uint8ClampedArray | null; box: Box}>();

    constructor (layers: readonly Layer[], at: number) {
        this.layers = layers;
        this.at = at;
        const above = layers.slice(0, at);
        this.plain = above.every(layer => !layer.visible || (layer.kind !== 'adjust' && (layer.blend === 'normal' || layer.clip))) &&
            !above[at - 1]?.clip;
    }

    /** key 是块的编号，whole 是这一整块的范围，box 是其中要重叠的那一片。 */
    flatten (key: number, whole: Box, box: Box): Uint8ClampedArray {
        const {layers, at, plain} = this;
        let kept = this.kept.get(key);
        if (!kept) {
            const under = empty(whole);
            pileUp(under, layers, layers.length - 1, at + 1, whole);
            kept = {under, over: plain && at > 0 ? flatten(layers.slice(0, at), whole) : null, box: whole};
            this.kept.set(key, kept);
        }
        const cut = (from: Uint8ClampedArray): Uint8ClampedArray => {
            const out = new Uint8ClampedArray(box.width * box.height * 4);
            for (let y = 0; y < box.height; y++) {
                const start = (((y + box.y - whole.y) * whole.width) + box.x - whole.x) * 4;
                out.set(from.subarray(start, start + (box.width * 4)), y * box.width * 4);
            }
            return out;
        };
        const {under, over} = kept;
        const pile: Pile = {out: cut(under.out), shown: under.shown, base: null};
        if (under.base) {
            pile.base = new Uint8Array(box.width * box.height);
            for (let y = 0; y < box.height; y++) {
                const start = ((y + box.y - whole.y) * whole.width) + box.x - whole.x;
                pile.base.set(under.base.subarray(start, start + box.width), y * box.width);
            }
        }
        pileUp(pile, layers, at, plain ? at : 0, box);
        if (over) {
            coverOnto(pile.out, cut(over), 1);
        }
        return pile.out;
    }
}

/** 改了一小块之后，画面上最多有多宽的边跟着变（各层效果叠起来）。 */
export const reachOfAll = (layers: readonly Layer[]): number => layers.reduce((sum, layer) =>
    sum + reachOf(layer.effects) + (layer.kind === 'group' ? reachOfAll(layer.children) : 0), 0);
