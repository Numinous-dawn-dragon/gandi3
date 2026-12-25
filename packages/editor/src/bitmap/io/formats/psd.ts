import {
    BlendMode, Color, Layer as PsdLayer, LayerEffectsInfo, LayerMaskData, LayerTextData, LevelsAdjustmentChannel, PixelData, Psd, UnitsValue,
    getCompositeImageData, getLayerImageData, getLayerMaskImageData, getLayerRealMaskImageData, initializeCanvas, readPsd, writePsdUint8Array
} from 'ag-psd';
import {Adjust, Curve, STRAIGHT} from '../../model/adjust';
import {Blend, mixerOf} from '../../model/blend';
import {RGB, fromHsv, toHex} from '../../model/colour';
import {GroupLayer, Layer, PaintLayer, TextSpec, flattenDoc, newLayerId, paintLayer} from '../../model/doc';
import {Effect, applyEffects, reachOf} from '../../model/effects';
import {Box, Surface, SurfaceEdit, TILE, clipBox} from '../../model/surface';
import {Loss, simplify, singleDoc} from './bake';
import {encodeJpeg} from './jpeg';
import {inverted, passing, place, unwrapped} from './place';
import {MAX_PIXELS, shrink} from './png';
import {Read, Write} from './types';
import {Bad, Intake, checkCanvas, cleanName, docFrom, need, paste, solidSurface} from './unpack';
import {t} from '@/i18n/core';

/**
 * PSD / PSB。文件结构交给 ag-psd，这里在它的图层和我们的文档之间换。
 *
 * 图层像素逐层解（useRawData）：一次全解开，几十层的大图会占好几个 GB。
 * 它的图层第一个在最下面；蒙版的数是「露出多少」。两样都和我们反着。
 */

const BLENDS: Record<Blend, BlendMode> = {
    normal: 'normal', dissolve: 'dissolve', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken',
    lighten: 'lighten', add: 'linear dodge', dodge: 'color dodge', burn: 'color burn', hard: 'hard light', soft: 'soft light',
    difference: 'difference', hue: 'hue', saturation: 'saturation', colour: 'color', luminosity: 'luminosity',
    linearBurn: 'linear burn', darker: 'darker color', lighter: 'lighter color', vivid: 'vivid light', linear: 'linear light',
    pin: 'pin light', hardMix: 'hard mix', exclusion: 'exclusion', subtract: 'subtract', divide: 'divide'
};
const FROM = new Map(Object.entries(BLENDS).map(([blend, mode]) => [mode, blend as Blend]));
/** 这几种模式里，填充不透明度和不透明度算出来不一样；我们只有不透明度。 */
const FILLS: readonly Blend[] = ['burn', 'linearBurn', 'dodge', 'add', 'vivid', 'linear', 'hardMix', 'difference'];
const TAGS = ['none', 'red', 'orange', 'yellow', 'green', 'blue', 'violet', 'gray', 'seafoam', 'indigo', 'magenta', 'fuchsia'] as const;

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, Number.isFinite(value) ? value : low));

/** ag-psd 默认要画布来造 ImageData；画布会预乘，改半透明像素的颜色。 */
const withoutCanvas = (): void => initializeCanvas(() => {
    throw new Bad();
}, (width, height) => ({width, height, data: new Uint8ClampedArray(width * height * 4)}) as ImageData);

/** ag-psd 抛的是英文的内部错误，一律换成「文件坏了」。 */
const parsed = <T>(run: () => T): T => {
    try {
        return run();
    } catch {
        throw new Bad();
    }
};

/* ------------------------------------------------------------------ 读 */

/** 32 位的图是线性的，蒙版不是。 */
const eight = ({data}: PixelData, linear = true): Uint8ClampedArray => {
    if (data instanceof Uint16Array) {
        return Uint8ClampedArray.from(data, v => v / 257);
    }
    if (data instanceof Float32Array) {
        const shown = (v: number): number => 255 * (v <= 0.0031308 ? v * 12.92 : (1.055 * (v ** (1 / 2.4))) - 0.055);
        return Uint8ClampedArray.from(data, (v, i) => (linear && i % 4 < 3 ? shown(v) : v * 255));
    }
    return new Uint8ClampedArray(data.buffer, data.byteOffset, data.length);
};

const rgbOf = (colour: Color | undefined): RGB => {
    const c = (colour ?? {}) as Record<string, number>;
    const all = (...values: number[]): RGB => values.map(v => Math.round(clamp(v, 0, 255))) as unknown as RGB;
    if ('r' in c) {
        return all(c.r, c.g, c.b);
    }
    if ('fr' in c) {
        return all(c.fr * 255, c.fg * 255, c.fb * 255);
    }
    if ('h' in c) {
        return fromHsv(clamp(c.h, 0, 1) * 360, clamp(c.s, 0, 1), clamp(c.b, 0, 1));
    }
    if ('c' in c) {
        return all(...[c.c, c.m, c.y].map(ink => (255 - ink) * (255 - c.k) / 255));
    }
    if ('l' in c) {
        return all(c.l * 255, c.l * 255, c.l * 255);
    }
    return 'k' in c ? all(255 - c.k, 255 - c.k, 255 - c.k) : [0, 0, 0];
};

const px = (value: UnitsValue | undefined): number => value?.value ?? 0;
/** 效果的尺寸封顶，再大存下来就读不回去。 */
const MAX_SIZE = 250;
const MAX_EFFECTS = 8;

interface Notes {
    /** 没有对应、去掉了的效果。 */
    dropped: number;
    /** 有对应但不完全一样的效果。 */
    near: number;
}

/** 角度收到 -180 到 180。 */
const turned = (angle: number): number => ((((angle + 180) % 360) + 360) % 360) - 180 || 0;

/** stain：带混合模式的颜色叠加。能画进像素的图层交给它，没给就当普通的叠加。 */
const effectsOf = (
    info: LayerEffectsInfo | undefined, globalAngle: number | undefined, notes: Notes, stain?: (blend: Blend, colour: RGB, opacity: number) => void
): Effect[] => {
    if (!info || info.disabled) {
        return [];
    }
    const out: Effect[] = [];
    const on = <T extends {enabled?: boolean; present?: boolean}>(list: T[] | undefined): T[] =>
        (list ?? []).filter(e => e.enabled && e.present !== false);
    let [dropped, near] = [0, 0];
    /** alike 是和「正常」看起来差不多的混合模式。 */
    const common = (e: {color?: Color; opacity?: number; blendMode?: string}, alike: string): {colour: RGB; opacity: number} => {
        near += e.blendMode && e.blendMode !== 'normal' && e.blendMode !== alike ? 1 : 0;
        return {colour: rgbOf(e.color), opacity: clamp(e.opacity ?? 1, 0, 1)};
    };
    for (const e of on(info.stroke)) {
        if (e.fillType && e.fillType !== 'color') {
            dropped++;
            continue;
        }
        const size = clamp(px(e.size), 0, MAX_SIZE);
        const line = {type: 'outline' as const, smooth: true, ...common(e, 'normal')};
        if (e.position === 'center') {
            out.push({...line, size: size / 2, side: 'outside'}, {...line, size: size / 2, side: 'inside'});
        } else {
            out.push({...line, size, side: e.position === 'inside' ? 'inside' : 'outside'});
        }
    }
    for (const [type, list] of [['shadow', info.dropShadow], ['inner', info.innerShadow]] as const) {
        for (const e of on(list)) {
            const angle = (e.useGlobalLight ? globalAngle ?? e.angle ?? 120 : e.angle ?? 120) * Math.PI / 180;
            const far = clamp(px(e.distance), 0, MAX_SIZE * 2);
            near += px(e.choke) > 0 ? 1 : 0;
            // 角度是光从哪边来，影子在对面。
            out.push({
                type, ...common(e, 'multiply'), blur: clamp(px(e.size), 0, MAX_SIZE),
                dx: Math.round(-Math.cos(angle) * far) || 0, dy: Math.round(Math.sin(angle) * far) || 0
            });
        }
    }
    for (const e of on(info.outerGlow ? [info.outerGlow] : [])) {
        if (e.color) {
            out.push({type: 'glow', ...common(e, 'screen'), size: clamp(px(e.size), 0, MAX_SIZE)});
        } else {
            dropped++;
        }
    }
    for (const e of on(info.solidFill)) {
        const blend = FROM.get(e.blendMode ?? 'normal');
        if (stain && blend && blend !== 'normal' && blend !== 'dissolve') {
            stain(blend, rgbOf(e.color), clamp(e.opacity ?? 1, 0, 1));
        } else {
            out.push({type: 'overlay', ...common(e, 'normal')});
        }
    }
    for (const e of on(info.gradientOverlay)) {
        const fill = e.gradient;
        if (fill?.type !== 'solid' || fill.colorStops.length < 2 || (e.type ?? 'linear') !== 'linear') {
            dropped++;
            continue;
        }
        const stops = [...fill.colorStops].sort((a, b) => a.location - b.location);
        const [first, last] = [stops[0], stops[stops.length - 1]];
        const {opacity} = common({opacity: e.opacity, blendMode: e.blendMode}, 'normal');
        near += stops.length > 2 || (e.scale ?? 100) !== 100 || fill.opacityStops.some(s => s.opacity < 1) ? 1 : 0;
        const [from, to] = e.reverse ? [last, first] : [first, last];
        out.push({type: 'gradient', colour: rgbOf(from.color), to: rgbOf(to.color), opacity, angle: turned(-(e.angle ?? 90))});
    }
    for (const e of on(info.bevel ? [info.bevel] : [])) {
        if ((e.style ?? 'inner bevel') !== 'inner bevel') {
            dropped++;
            continue;
        }
        const angle = e.useGlobalLight ? globalAngle ?? e.angle ?? 120 : e.angle ?? 120;
        // 它的明暗两面各有浓度和混合模式，算法也不完全一样。
        near++;
        out.push({
            type: 'bevel', colour: rgbOf(e.highlightColor ?? {r: 255, g: 255, b: 255}), shade: rgbOf(e.shadowColor), smooth: true,
            opacity: clamp(((e.highlightOpacity ?? 0.75) + (e.shadowOpacity ?? 0.75)) / 2, 0, 1), size: clamp(px(e.size), 1, MAX_SIZE), angle: turned(-angle)
        });
    }
    const others = [info.innerGlow, info.satin, info.patternOverlay]
        .filter(e => e?.enabled && e.present !== false).length;
    notes.dropped += dropped || others || out.length > MAX_EFFECTS ? 1 : 0;
    notes.near += near ? 1 : 0;
    return out.slice(0, MAX_EFFECTS);
};

/** 平滑的函数取几个点当曲线。 */
const sampled = (value: (x: number) => number): Curve =>
    Array.from({length: 17}, (_, i) => ({x: i / 16, y: clamp(value(i / 16), 0, 1)}));

/** near 是有对应但不完全一样；null 是没有对应。 */
const adjustOf = (info: NonNullable<PsdLayer['adjustment']>): {adjust: Adjust; near?: boolean} | null => {
    switch (info.type) {
    case 'invert':
        return {adjust: {type: 'invert'}};
    case 'posterize':
        return {adjust: {type: 'posterize', levels: clamp(info.levels ?? 4, 2, 255)}};
    case 'threshold':
        return {adjust: {type: 'threshold', at: clamp(info.level ?? 128, 1, 255)}};
    case 'exposure': {
        const {exposure = 0, offset = 0, gamma = 1} = info;
        const curve = sampled(x => ((((x ** 2.2) * (2 ** exposure)) + offset) ** (1 / Math.max(0.01, gamma))) ** (1 / 2.2));
        return {adjust: {type: 'curves', rgb: curve, r: STRAIGHT, g: STRAIGHT, b: STRAIGHT}, near: true};
    }
    case 'brightness/contrast': {
        const [up, spread] = [clamp(info.brightness ?? 0, -150, 150) / 100, clamp(info.contrast ?? 0, -100, 100) / 100];
        // 旧版是直接加减，会切掉两头；新版两头不动，只弯中间。
        const curve = sampled(info.useLegacy ? x => ((x - 0.5) * (spread < 0 ? 1 + spread : 1 / Math.max(0.01, 1 - spread))) + 0.5 + (up * 100 / 255) :
            x => {
                const lit = x + (up * x * (1 - x));
                return lit - (spread * 0.16 * Math.sin(2 * Math.PI * lit));
            });
        return {adjust: {type: 'curves', rgb: curve, r: STRAIGHT, g: STRAIGHT, b: STRAIGHT}, near: true};
    }
    case 'hue/saturation': {
        if (info.colorize) {
            const {hue = 0, saturation = 0, lightness = 0} = info.colorization ?? {};
            const [s, l] = [clamp(saturation / 100, 0, 1), clamp(lightness / 100, -1, 1)];
            const stops = [0, 0.25, 0.5, 0.75, 1].map(at => {
                const light = l < 0 ? at * (1 + l) : at + ((1 - at) * l);
                const high = light + (s * Math.min(light, 1 - light));
                return {at, colour: fromHsv(((hue % 360) + 360) % 360, high ? 2 * (1 - (light / high)) : 0, high)};
            });
            return {adjust: {type: 'map', stops}, near: true};
        }
        const {hue = 0, saturation = 0, lightness = 0} = info.master ?? {};
        return {
            adjust: {
                type: 'tone', hue: clamp(hue, -180, 180), saturation: clamp(saturation, -100, 100), lightness: clamp(lightness, -100, 100), contrast: 0
            },
            near: [info.reds, info.yellows, info.greens, info.cyans, info.blues, info.magentas].some(c => c && (c.hue || c.saturation || c.lightness))
        };
    }
    case 'levels': {
        const [all, ...each] = Array.from({length: 4}, (_, i) => {
            const c = info.channels?.[i];
            return {
                black: clamp(c?.shadowInput ?? 0, 0, 255), white: clamp(c?.highlightInput ?? 255, 0, 255), gamma: clamp(c?.midtoneInput ?? 1, 0.1, 10),
                low: clamp(c?.shadowOutput ?? 0, 0, 255), high: clamp(c?.highlightOutput ?? 255, 0, 255)
            };
        });
        const plain = (c: typeof all): boolean => c.black === 0 && c.white === 255 && c.gamma === 1 && c.low === 0 && c.high === 255;
        if (each.every(plain)) {
            return {adjust: {type: 'levels', ...all}};
        }
        // 各通道分开调的，我们的色阶没有，换成曲线。
        const [rgb, r, g, b] = [all, ...each].map(c => (plain(c) ? STRAIGHT : sampled(x =>
            (c.low + ((c.high - c.low) * (clamp((x * 255 - c.black) / Math.max(1, c.white - c.black), 0, 1) ** (1 / c.gamma)))) / 255)));
        return {adjust: {type: 'curves', rgb, r, g, b}};
    }
    case 'curves': {
        const [rgb, r, g, b] = Array.from({length: 4}, (_, i): Curve => {
            const table = info.values?.[i];
            if (table?.length === 256) {
                return sampled(x => table[Math.round(x * 255)] / 255);
            }
            const points = (info.channels?.[i] ?? []).map(({input, output}) => ({x: clamp(input / 255, 0, 1), y: clamp(output / 255, 0, 1)}))
                .sort((p, q) => p.x - q.x).filter((p, n, list) => !n || p.x > list[n - 1].x);
            return points.length > 1 ? points : STRAIGHT;
        });
        return {adjust: {type: 'curves', rgb, r, g, b}};
    }
    case 'color balance': {
        const [shadows, middle, lights] = [info.shadows, info.midtones, info.highlights].map((c): RGB =>
            [clamp(c?.cyanRed ?? 0, -100, 100), clamp(c?.magentaGreen ?? 0, -100, 100), clamp(c?.yellowBlue ?? 0, -100, 100)]);
        return {adjust: {type: 'balance', shadows, middle, lights}, near: true};
    }
    case 'gradient map': {
        const list = [...(info.colorStops ?? [])].sort((a, b) => a.location - b.location).slice(0, 64);
        const between = BETWEEN[info.method ?? 'classic'];
        if (info.gradientType !== 'solid' || !list.length) {
            return null;
        }
        const stops = list.flatMap((stop, i) => {
            const [colour, next] = [rgbOf(stop.color), list[i + 1]];
            const own = {at: clamp(stop.location, 0, 1), colour};
            if (next && between) {
                // 新版默认在别的颜色空间里过渡，中间多取几个点。
                const to = rgbOf(next.color);
                return Array.from({length: 8}, (_, k) => ({
                    at: clamp(stop.location + ((next.location - stop.location) * k / 8), 0, 1), colour: between(colour, to, k / 8)
                }));
            }
            if (!next || Math.abs(next.midpoint - 0.5) < 0.01) {
                return [own];
            }
            const to = rgbOf(next.color);
            return [own, {
                at: clamp(stop.location + ((next.location - stop.location) * next.midpoint), 0, 1),
                colour: colour.map((v, c) => Math.round((v + to[c]) / 2)) as unknown as RGB
            }];
        });
        return {adjust: {type: 'map', stops: info.reverse ? stops.map(s => ({...s, at: 1 - s.at})).reverse() : stops}};
    }
    default:
        return null;
    }
};

const light = (v: number): number => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const shown = (v: number): number => 255 * (v <= 0.0031308 ? v * 12.92 : (1.055 * (v ** (1 / 2.4))) - 0.055);
const lms = (c: RGB): number[] => {
    const [r, g, b] = c.map(v => light(v / 255));
    return [(0.4122215 * r) + (0.5363325 * g) + (0.051446 * b), (0.2119035 * r) + (0.6806995 * g) + (0.107397 * b),
        (0.0883025 * r) + (0.2817188 * g) + (0.6299787 * b)].map(Math.cbrt);
};
type Between = (a: RGB, b: RGB, k: number) => RGB;
const byLight: Between = (a, b, k) => a.map((v, c) =>
    Math.round(shown(light(v / 255) + ((light(b[c] / 255) - light(v / 255)) * k)))) as unknown as RGB;
/** Oklab 里的直线，在这三个数上也是直线。 */
const byEye: Between = (a, b, k) => {
    const to = lms(b);
    const [l, m, s] = lms(a).map((v, i) => (v + ((to[i] - v) * k)) ** 3);
    return [(4.0767417 * l) - (3.3077116 * m) + (0.2309699 * s), (-1.268438 * l) + (2.6097574 * m) - (0.3413194 * s),
        (-0.0041961 * l) - (0.7034186 * m) + (1.7076147 * s)].map(v => Math.round(clamp(shown(v), 0, 255))) as unknown as RGB;
};
/** 渐变两个颜色之间怎么过渡；经典的就是直接按 RGB。 */
const BETWEEN: Record<string, Between | undefined> = {linear: byLight, perceptual: byEye, smooth: byEye};

const FACES = /[-_ ]?(Regular|Roman|Book|Normal|Medium|Light|Thin|Heavy|Black|Semi|Demi|Extra|Ultra|Bold|Italic|Oblique|Ital|It|MT|PS)+$/;

/** PSD 里的文字比我们的复杂得多：整段一个样式、没变形、没框的才留成能改的，不然 null。 */
const textOf = (text: LayerTextData): TextSpec | null => {
    const [a, b, c, d, x, y] = text.transform ?? [1, 0, 0, 1, 0, 0];
    if (text.orientation === 'vertical' || (text.warp?.style ?? 'none') !== 'none' || text.shapeType === 'box' || text.textOnPath ||
        Math.abs(b) > 1e-3 || Math.abs(c) > 1e-3 || !(a > 0) || Math.abs(a - d) > 1e-3 * a || !Number.isFinite(x + y)) {
        return null;
    }
    const looks = (text.styleRuns?.length ? text.styleRuns.map(run => run.style) : [{}]).map(run => {
        const style = {...text.style, ...run};
        const face = style.font?.name ?? '';
        const size = (style.fontSize ?? 12) * a;
        const family = face.replace(FACES, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/["\\\n]/g, '').slice(0, 80);
        return {
            face, size, colour: toHex(...(rgbOf(style.fillColor) as [number, number, number])), font: family ? `"${family}", sans-serif` : 'sans-serif',
            bold: Boolean(style.fauxBold) || /bold|heavy|black/i.test(face), italic: Boolean(style.fauxItalic) || /ital|oblique/i.test(face),
            lineHeight: style.autoLeading === false && style.leading ? style.leading * a / size : text.paragraphStyle?.autoLeading ?? 1.2,
            letterSpacing: (style.tracking ?? 0) / 1000 * size, special: Boolean(style.underline || style.strikethrough || style.fontCaps ||
                style.baselineShift || (style.horizontalScale ?? 1) !== 1 || (style.verticalScale ?? 1) !== 1)
        };
    });
    const [look] = looks;
    const aligns = [text.paragraphStyle?.justification, ...(text.paragraphStyleRuns ?? []).map(run => run.style.justification)]
        .filter(one => one !== undefined);
    const align = aligns[aligns.length - 1] ?? 'left';
    if (look.special || looks.some(one => JSON.stringify(one) !== JSON.stringify(look)) || !(look.size > 0 && look.size < 5000) ||
        aligns.slice(1).some(one => one !== align) || (align !== 'left' && align !== 'center' && align !== 'right') ||
        ![look.lineHeight, look.letterSpacing].every(Number.isFinite) || text.text.length > 10000) {
        return null;
    }
    const {size, colour, font, bold, italic, lineHeight, letterSpacing} = look;
    // 它记的是第一行的基线，我们记行顶；算法同 io/text.ts。
    const drop = (((lineHeight * size) - size) / 2) + (size * 0.86);
    return {
        text: text.text.replace(/[\r\u0003]/g, '\n').replace(/\n+$/, ''), font, size, colour, align, bold, italic, lineHeight, letterSpacing,
        x, y: y - drop, crisp: text.antiAlias === 'none'
    };
};

/**
 * 「填充不透明度」只淡图层自己，不淡效果；我们没有这一项，画成像素。
 * 最常见的用法是填充 0、只留描边和投影。
 */
const thinned = (surface: Surface, effects: readonly Effect[], fill: number): Surface => {
    const edit = new SurfaceEdit(new Surface(surface.width, surface.height));
    const own = surface.bounds();
    const reach = reachOf(effects);
    const box = own && clipBox({x: own.x - reach, y: own.y - reach, width: own.width + (reach * 2), height: own.height + (reach * 2)}, surface.width, surface.height);
    if (box) {
        const pixels = surface.read(box);
        const shape = pixels.slice();
        applyEffects(pixels, box.width, box.height, effects, {...own, x: own.x - box.x, y: own.y - box.y});
        for (let p = 3; p < pixels.length; p += 4) {
            pixels[p] *= 1 - (shape[p] / 255 * (1 - fill));
        }
        paste(edit, box, pixels);
    }
    return edit.surface;
};

/** 按混合模式把一个颜色染到图层已有的像素上。 */
const stained = (surface: Surface, blend: Blend, colour: RGB, opacity: number): Surface => {
    const mix = mixerOf(blend);
    const edit = new SurfaceEdit(new Surface(surface.width, surface.height));
    const over = colour.map(v => v / 255) as [number, number, number];
    for (const [key, from] of surface.tiles) {
        const tile = edit.writable(key);
        tile.set(from);
        for (let p = 0; mix && p < tile.length; p += 4) {
            if (tile[p + 3]) {
                const to = mix([tile[p] / 255, tile[p + 1] / 255, tile[p + 2] / 255], over);
                for (let c = 0; c < 3; c++) {
                    tile[p + c] += ((to[c] * 255) - tile[p + c]) * opacity;
                }
            }
        }
    }
    return edit.surface;
};

const boxOf = (area: {left?: number; top?: number; right?: number; bottom?: number}): Box => ({
    x: area.left ?? 0, y: area.top ?? 0,
    width: Math.max(0, (area.right ?? 0) - (area.left ?? 0)), height: Math.max(0, (area.bottom ?? 0) - (area.top ?? 0))
});

const checkArea = ({width, height}: Box): void => {
    if (width * height > MAX_PIXELS) {
        throw new Error(t('画布太大或图层太多，内存放不下'));
    }
};

const UNTOUCHED = '0,0,255,255';

export const read: Read = async bytes => {
    need(bytes.length > 26 && String.fromCharCode(...bytes.subarray(0, 4)) === '8BPS');
    const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const [height, width, depth, mode] = [header.getUint32(14), header.getUint32(18), header.getUint16(22), header.getUint16(24)];
    checkCanvas(width, height);
    // 位图、灰度、索引、RGB、CMYK。
    if (![0, 1, 2, 3, 4].includes(mode) || (mode === 4 && depth === 32)) {
        throw new Error(t('不支持此 PSD 的颜色模式，请在 Photoshop 中转成 RGB 后再打开'));
    }
    withoutCanvas();
    const psd = parsed(() => readPsd(bytes, {
        useRawData: true, useRawThumbnail: true, skipThumbnail: true, skipLinkedFilesData: true, log: () => undefined,
        imageResourcesWhitelist: ['globalAngle', 'animations', 'iccProfile']
    }));
    const rough = mode === 4 || depth > 8;
    // 名字在色彩配置的开头，可能是一个字符两个字节的。
    const profile = String.fromCharCode(...(psd.imageResources?.iccProfile ?? new Uint8Array(0)).subarray(0, 4096)).split('\0').join('');
    const foreign = mode === 3 && profile.includes('acsp') && !/sRGB/i.test(profile);
    const intake = new Intake();
    const notes: Notes = {dropped: 0, near: 0};
    let [adjusts, nearly, shapes, vectors, feathers, bands, cropped, filled, faded, opened, count] = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

    const pixelsOf = async (layer: PsdLayer): Promise<Surface> => {
        const surface = new Surface(width, height);
        const box = boxOf(layer);
        checkArea(box);
        if (box.width && box.height) {
            await intake.guard(() => {
                const data = parsed(() => getLayerImageData(layer));
                need(data);
                const edit = new SurfaceEdit(surface);
                cropped += place(edit, box, eight(data)) ? 1 : 0;
                edit.commit();
            });
        }
        await intake.settle(surface);
        return surface;
    };
    const maskOf = async (layer: PsdLayer): Promise<{mask?: Surface; maskOff?: boolean}> => {
        // 同时有矢量蒙版时 mask 是两样合起来的样子，realMask 才是画的那张。形状图层的像素已经按形状裁过，不能再裁一遍。
        const shaped = Boolean(layer.vectorFill);
        const real = shaped && Boolean(layer.realMask);
        const info: LayerMaskData | undefined = real ? layer.realMask : shaped && layer.mask?.fromVectorData ? undefined : layer.mask;
        vectors += !shaped && layer.vectorMask && !layer.vectorMask.disable ? 1 : 0;
        if (!info) {
            return {};
        }
        feathers += (info.userMaskFeather ?? 0) > 0 || (!shaped && (info.vectorMaskFeather ?? 0) > 0) ? 1 : 0;
        const density = clamp((info.fromVectorData ? info.vectorMaskDensity : info.userMaskDensity) ?? 1, 0, 1);
        const hide = (shown: number): number => Math.round((255 - shown) * density);
        const ground = hide(info.defaultColor ?? 0);
        const surface = ground ? solidSurface(width, height, [0, 0, 0, ground]) : new Surface(width, height);
        const box = boxOf(info);
        checkArea(box);
        if (box.width && box.height) {
            await intake.guard(() => {
                const data = parsed(() => (real ? getLayerRealMaskImageData(layer) : getLayerMaskImageData(layer)));
                need(data);
                const pixels = eight(data, false);
                for (let p = 0; p < pixels.length; p += 4) {
                    pixels[p + 3] = hide(pixels[p]);
                    pixels[p] = pixels[p + 1] = pixels[p + 2] = 0;
                }
                const edit = new SurfaceEdit(surface);
                edit.write(box, pixels);
                edit.commit();
            });
        }
        await intake.settle(surface);
        return surface.tiles.size ? {mask: surface, ...(info.disabled ? {maskOff: true} : {})} : {};
    };

    /** 画板：有底色，里面的东西出不了它的范围。 */
    const boarded = (group: GroupLayer, {rect, backgroundType, color}: NonNullable<PsdLayer['artboard']>): GroupLayer => {
        const box = clipBox(boxOf(rect), width, height);
        if (!box) {
            return group;
        }
        const colour = backgroundType === 1 ? [255, 255, 255] : backgroundType === 2 ? [0, 0, 0] : backgroundType === 4 ? rgbOf(color) : null;
        const filled = (rgba: readonly number[]): Surface => {
            const edit = new SurfaceEdit(new Surface(width, height));
            edit.surface.eachTile(box, (key, x0, y0, x1, y1) => {
                const tile = edit.writable(key);
                for (let y = y0; y < y1; y++) {
                    for (let x = x0; x < x1; x++) {
                        tile.set(rgba, (((y % TILE) * TILE) + (x % TILE)) * 4);
                    }
                }
            });
            return edit.surface;
        };
        const mask = inverted(filled([0, 0, 0, 255]));
        return {
            ...group, ...(mask.tiles.size && !group.mask ? {mask} : {}),
            children: [...group.children, ...(colour ? [paintLayer(t('背景', {_: '图层'}), filled([...colour, 255]))] : [])]
        };
    };

    /**
     * 「将剪贴图层混合成组」（默认开着）：底层的混合模式和不透明度管着剪贴在它上面的。
     * 我们的剪贴图层各混各的，底层设过这两样时包成一个组，画面才一样。
     */
    const grouped = (layers: Layer[], together: ReadonlySet<string>): Layer[] => {
        const out: Layer[] = [];
        for (const layer of [...layers].reverse()) {
            const base = out[out.length - 1];
            if (layer.clip && base?.kind === 'group' && together.has(base.id)) {
                out[out.length - 1] = {...base, children: [layer, ...base.children]};
            } else {
                out.push(layer);
            }
        }
        return out.reverse();
    };

    const walk = async (list: readonly PsdLayer[], level: number): Promise<Layer[]> => {
        const layers: Layer[] = [];
        const together = new Set<string>();
        for (let i = list.length - 1; i >= 0; i--) {
            const layer = list[i];
            intake.enter(level);
            const {effects: styles, protected: locks, blendMode = 'normal', adjustment} = layer;
            const blend = FROM.get(blendMode);
            const fill = clamp(layer.fillOpacity ?? 1, 0, 1);
            const {blendingRanges: ranges} = layer;
            bands += ranges && [ranges.compositeGrayBlendSource, ranges.compositeGraphBlendDestinationRange,
                ...ranges.ranges.flatMap(r => [r.sourceRange, r.destRange])].some(r => r.join() !== UNTOUCHED) ? 1 : 0;
            const base = {
                id: newLayerId(), name: cleanName(layer.name ?? '', ++count), visible: !layer.hidden, locked: Boolean(locks?.all || locks?.composite),
                opacity: clamp(layer.opacity ?? 1, 0, 1), blend: blend ?? 'normal' as const, clip: Boolean(layer.clipping), ...await maskOf(layer)
            };
            faded += fill < 1 && FILLS.includes(base.blend) ? 1 : 0;
            const tag = TAGS.indexOf(layer.layerColor ?? 'none');
            const stains: [Blend, RGB, number][] = [];
            const effects = effectsOf(styles, psd.imageResources?.globalAngle, notes,
                layer.children ? undefined : (...one) => stains.push(one));
            const extra = {...(effects.length ? {effects} : {}), ...(tag > 0 ? {tag} : {})};
            if (adjustment) {
                const found = adjustOf(adjustment);
                if (!found) {
                    adjusts++;
                    continue;
                }
                nearly += found.near ? 1 : 0;
                // 我们的调整图层不混合。
                intake.blend += blendMode === 'normal' ? 0 : 1;
                layers.push({...base, blend: 'normal', opacity: base.opacity * fill, ...(tag > 0 ? {tag} : {}), kind: 'adjust', adjust: found.adjust});
                continue;
            }
            let made: PaintLayer | GroupLayer;
            if (layer.children) {
                const children = await walk(layer.children, level + 1);
                made = {...base, ...extra, opacity: base.opacity * fill, kind: 'group', children};
                if (layer.artboard) {
                    made = boarded(made, layer.artboard);
                } else if (blendMode === 'pass through') {
                    const loose = unwrapped(made, Boolean(list[i + 1]?.clipping), intake);
                    if (loose) {
                        opened++;
                        layers.push(...loose);
                        continue;
                    }
                    made = passing(made, intake);
                }
            } else {
                intake.blend += blend ? 0 : 1;
                const content = layer.vectorFill;
                const {width: wide, height: high} = boxOf(layer);
                // 纯色填充图层铺满画布时没有像素。
                const flat = content?.type === 'color' && !(wide && high) && !layer.vectorMask;
                shapes += content || layer.placedLayer ? 1 : 0;
                const surface = stains.reduce((sum, one) => stained(sum, ...one),
                    flat ? solidSurface(width, height, [...rgbOf(content.color), 255] as [number, number, number, number]) : await pixelsOf(layer));
                // 整层盖了颜色时，填充不透明度看不出来。
                const thin = fill < 1 && effects.length > 0 && !effects.some(e => (e.type === 'overlay' || e.type === 'gradient') && e.opacity === 1);
                filled += thin || stains.length ? 1 : 0;
                const text = layer.text && !thin && !stains.length ? textOf(layer.text) : null;
                intake.text += layer.text && !text ? 1 : 0;
                // Photoshop 的「背景」锁着透明，别处用不着。
                const ground = Boolean(locks?.transparency && locks.position && !locks.composite) && !layer.rawData?.channels.some(c => (c.id as number) === -1);
                made = paintLayer(base.name, thin ? thinned(surface, effects, fill) : surface, {
                    ...base, ...extra, ...(thin ? {effects: undefined} : {}), ...(effects.length ? {} : {opacity: base.opacity * fill}),
                    keepAlpha: Boolean(layer.transparencyProtected) && !ground, ...(text ? {text} : {})
                });
            }
            const held = !made.clip && layer.blendClippendElements !== false && (made.blend !== 'normal' || made.opacity < 1) &&
                list[i + 1]?.clipping && made.visible;
            if (held) {
                intake.enter(level + 1);
                const {name, opacity, blend: how} = made;
                const group: GroupLayer = {
                    id: newLayerId(), kind: 'group', name, visible: true, locked: false, opacity, blend: how, clip: false,
                    children: [{...made, opacity: 1, blend: 'normal'}]
                };
                together.add(group.id);
                layers.push(group);
            } else {
                layers.push(made);
            }
        }
        return together.size ? grouped(layers, together) : layers;
    };
    let layers = await walk(psd.children ?? [], 0);
    if (!psd.children?.length) {
        const data = parsed(() => getCompositeImageData(psd));
        need(data);
        layers = [paintLayer(t('背景', {_: '图层'}), Surface.from(eight(data), width, height))];
    }
    const films = psd.imageResources?.animations?.frames.length ?? 0;
    return {
        frames: [docFrom(width, height, layers)], durations: [], clips: [],
        lost: [
            ...intake.lost(), ...(shapes ? [t('{n} 个形状、填充或智能对象转成了像素', {n: shapes})] : []),
            ...(adjusts ? [t('{n} 个调整图层的类型不支持，没有读入', {n: adjusts})] : []),
            ...(nearly ? [t('{n} 个调整图层换成了相近的，颜色可能有差别', {n: nearly})] : []),
            ...(notes.dropped ? [t('{n} 个图层的部分效果没有读入', {n: notes.dropped})] : []),
            ...(notes.near ? [t('{n} 个图层的效果换成了相近的', {n: notes.near})] : []),
            ...(filled ? [t('{n} 个图层的效果合并进了图层', {n: filled})] : []),
            ...(faded ? [t('{n} 个图层的填充不透明度换成了不透明度，颜色可能有差别', {n: faded})] : []),
            ...(vectors ? [t('{n} 个矢量蒙版转成了像素', {n: vectors})] : []),
            ...(feathers ? [t('{n} 个蒙版的羽化没有读入', {n: feathers})] : []),
            ...(bands ? [t('{n} 个图层的混合颜色带没有读入', {n: bands})] : []),
            ...(cropped ? [t('{n} 个图层超出画布的部分已裁掉', {n: cropped})] : []),
            ...(opened ? [t('{n} 个图层组已拆开，里面的调整图层才能作用到下面', {n: opened})] : []),
            ...(rough ? [t('颜色已换算成 8 位 sRGB，可能略有差别')] : []),
            ...(foreign ? [t('文件的色彩配置不是 sRGB，颜色可能有差别')] : []),
            ...(films > 1 ? [t('动画没有读入，只有当前的画面')] : [])
        ]
    };
};

/* ------------------------------------------------------------------ 写 */

const colourOf = ([r, g, b]: RGB): Color => ({r, g, b});
const pixels = (value: number): UnitsValue => ({units: 'Pixels', value});
const CONTOUR = {name: 'Linear', curve: [{x: 0, y: 0}, {x: 255, y: 255}]};

const infoOf = (effects: readonly Effect[]): LayerEffectsInfo => {
    const info: LayerEffectsInfo = {scale: 1};
    const add = <K extends 'stroke' | 'dropShadow' | 'innerShadow' | 'solidFill'>(key: K, value: NonNullable<LayerEffectsInfo[K]>[number]): void => {
        info[key] = [...(info[key] ?? []), value] as LayerEffectsInfo[K];
    };
    for (const e of effects) {
        const common = {enabled: true, present: true, showInDialog: true, blendMode: 'normal' as const, color: colourOf(e.colour), opacity: e.opacity};
        const soft = {...common, choke: pixels(0), noise: 0, antialiased: false, contour: CONTOUR};
        if (e.type === 'outline') {
            add('stroke', {...common, size: pixels(Math.max(1, Math.round(e.size))), position: e.side, fillType: 'color', overprint: false});
        } else if (e.type === 'overlay') {
            add('solidFill', common);
        } else if (e.type === 'gradient') {
            const stop = (colour: RGB, location: number): {color: Color; location: number; midpoint: number} => ({color: colourOf(colour), location, midpoint: 0.5});
            info.gradientOverlay = [...(info.gradientOverlay ?? []), {
                enabled: true, present: true, showInDialog: true, blendMode: 'normal', opacity: e.opacity, align: true, scale: 100, dither: false, reverse: false,
                type: 'linear', offset: {x: 0, y: 0}, angle: turned(-e.angle), gradient: {
                    name: 'Custom', type: 'solid', smoothness: 1, colorStops: [stop(e.colour, 0), stop(e.to, 1)],
                    opacityStops: [{opacity: 1, location: 0, midpoint: 0.5}, {opacity: 1, location: 1, midpoint: 0.5}]
                }
            }];
        } else if (e.type === 'bevel') {
            info.bevel = {
                enabled: true, present: true, showInDialog: true, style: 'inner bevel', technique: 'smooth', direction: 'up', strength: 100,
                size: pixels(Math.round(e.size)), soften: pixels(0), useGlobalLight: false, angle: turned(-e.angle), altitude: 30,
                highlightBlendMode: 'normal', highlightColor: colourOf(e.colour), highlightOpacity: e.opacity,
                shadowBlendMode: 'normal', shadowColor: colourOf(e.shade), shadowOpacity: e.opacity, contour: CONTOUR, antialiasGloss: false,
                useShape: false, useTexture: false
            };
        } else if (e.type === 'glow') {
            info.outerGlow = {...soft, size: pixels(e.size), technique: 'softer', jitter: 0, range: 0.5};
        } else {
            const angle = Math.round(Math.atan2(e.dy, -e.dx) * 180 / Math.PI);
            const shadow = {...soft, useGlobalLight: false, angle, distance: pixels(Math.hypot(e.dx, e.dy)), size: pixels(e.blur)};
            add(e.type === 'shadow' ? 'dropShadow' : 'innerShadow', e.type === 'shadow' ? {...shadow, layerConceals: true} : shadow);
        }
    }
    return info;
};

const level = (black = 0, white = 255, low = 0, high = 255, gamma = 1): LevelsAdjustmentChannel => ({
    shadowInput: Math.round(clamp(black, 0, 253)), highlightInput: Math.round(clamp(white, Math.round(clamp(black, 0, 253)) + 2, 255)),
    shadowOutput: Math.round(clamp(low, 0, 255)), highlightOutput: Math.round(clamp(high, 0, 255)), midtoneInput: clamp(gamma, 0.1, 9.99)
});

/** 一个调整有时要写成两层：它的色相饱和度里没有对比度。从下往上。 */
const adjustmentsOf = (adjust: Adjust): NonNullable<PsdLayer['adjustment']>[] => {
    switch (adjust.type) {
    case 'tone': {
        const {hue, saturation, lightness, contrast} = adjust;
        const spread = 127.5 * (1 - (Math.abs(contrast) / 100));
        const contrasted = contrast > 0 ? level(127.5 - spread, 127.5 + spread) : level(0, 255, 127.5 - spread, 127.5 + spread);
        return [
            ...(hue || saturation || lightness || !contrast ? [{type: 'hue/saturation' as const, master: {hue, saturation, lightness}}] : []),
            ...(contrast ? [{type: 'levels' as const, channels: [contrasted]}] : [])
        ];
    }
    case 'levels':
        return [{type: 'levels', channels: [level(adjust.black, adjust.white, adjust.low, adjust.high, adjust.gamma)]}];
    case 'curves':
        return [{type: 'curves', channels: [adjust.rgb, adjust.r, adjust.g, adjust.b].map(curve => {
            // 它一条曲线最多十几个点。
            const step = Math.max(1, (curve.length - 1) / 15);
            const few = curve.length > 16 ? Array.from({length: 16}, (_, i) => curve[Math.round(i * step)]) : curve;
            return (few.length > 1 ? few : STRAIGHT).map(({x, y}) => ({input: Math.round(x * 255), output: Math.round(y * 255)}));
        })}];
    case 'balance': {
        const of = ([cyanRed, magentaGreen, yellowBlue]: RGB): {cyanRed: number; magentaGreen: number; yellowBlue: number} => ({cyanRed, magentaGreen, yellowBlue});
        return [{type: 'color balance', shadows: of(adjust.shadows), midtones: of(adjust.middle), highlights: of(adjust.lights), preserveLuminosity: false}];
    }
    case 'map':
        return [{
            type: 'gradient map', gradientType: 'solid', name: 'Custom', smoothness: 0, dither: false, reverse: false,
            colorStops: [...adjust.stops].sort((a, b) => a.at - b.at).map(({at, colour}) => ({location: at, midpoint: 0.5, color: colourOf(colour)})),
            opacityStops: [0, 1].map(location => ({location, midpoint: 0.5, opacity: 1})), colorModel: 'rgb', min: [0, 0, 0, 0], max: [1, 1, 1, 1]
        }];
    case 'posterize':
        return [{type: 'posterize', levels: Math.round(clamp(adjust.levels, 2, 255))}];
    case 'threshold':
        return [{type: 'threshold', level: Math.round(clamp(adjust.at, 1, 255))}];
    default:
        return [{type: 'invert'}];
    }
};

const maskFrom = (mask: Surface | undefined, off: boolean | undefined): {mask?: LayerMaskData} => {
    const box = mask?.bounds();
    if (!mask || !box) {
        return {};
    }
    const data = mask.read(box);
    for (let p = 0; p < data.length; p += 4) {
        data[p] = data[p + 1] = data[p + 2] = 255 - data[p + 3];
        data[p + 3] = 255;
    }
    return {mask: {
        left: box.x, top: box.y, right: box.x + box.width, bottom: box.y + box.height, defaultColor: 255, disabled: Boolean(off),
        imageData: {width: box.width, height: box.height, data}
    }};
};

export const write: Write = async drawing => {
    const loss = new Loss();
    const doc = singleDoc(drawing, loss);
    const {width, height} = doc;
    if (width > 30000 || height > 30000) {
        throw new Error(t('画布太大，边长最多 {n} 像素', {n: 30000}));
    }
    let glows = 0;
    const each = async (layers: readonly Layer[]): Promise<PsdLayer[]> => {
        const out: PsdLayer[] = [];
        for (let i = layers.length - 1; i >= 0; i--) {
            await loss.rest();
            const layer = layers[i];
            const {name, visible, locked, opacity, blend, clip, tag, effects} = layer;
            const base: PsdLayer = {
                name, hidden: !visible, opacity, blendMode: BLENDS[blend], clipping: clip,
                protected: {transparency: locked, composite: locked, position: locked}, layerColor: TAGS[tag ?? 0] ?? 'none',
                ...maskFrom(layer.mask, layer.maskOff), ...(effects?.length ? {effects: infoOf(effects)} : {}),
                // 我们的剪贴图层各混各的，不跟着底层的混合模式走。
                blendClippendElements: !(layers[i - 1]?.clip && !clip && (blend !== 'normal' || opacity < 1))
            };
            glows += effects && effects.filter(e => e.type === 'glow').length > 1 ? 1 : 0;
            if (layer.kind === 'group') {
                out.push({...base, opened: true, children: await each(layer.children)});
            } else if (layer.kind === 'adjust') {
                adjustmentsOf(layer.adjust).forEach(adjustment => out.push({...base, blendMode: 'normal', adjustment}));
            } else {
                const box = layer.surface.bounds();
                out.push({
                    ...base, transparencyProtected: layer.keepAlpha,
                    ...(box ? {left: box.x, top: box.y, imageData: {width: box.width, height: box.height, data: layer.surface.read(box)}} : {})
                });
            }
        }
        return out;
    };
    const layers = await simplify(doc.layers, doc, loss, {clip: true, whole: true, adjust: adjust => adjust.type !== 'replace'});
    const merged = {width, height, data: flattenDoc(doc)};
    const small = shrink(merged, 160);
    // 合成图按惯例垫白。半透明的 ag-psd 会垫，全透明的它不管；不看透明度的软件会显示成黑底。
    for (let p = 0; p < merged.data.length; p += 4) {
        if (!merged.data[p + 3]) {
            merged.data[p] = merged.data[p + 1] = merged.data[p + 2] = 255;
        }
    }
    const inch = {horizontalResolution: 72, horizontalResolutionUnit: 'PPI', widthUnit: 'Inches', verticalResolution: 72, verticalResolutionUnit: 'PPI',
        heightUnit: 'Inches'} as const;
    const psd: Psd = {
        width, height, children: await each(layers), imageData: merged,
        imageResources: {resolutionInfo: inch, thumbnailRaw: {width: small.width, height: small.height, data: encodeJpeg(small)}}
    };
    withoutCanvas();
    return {
        bytes: writePsdUint8Array(psd, {noBackground: true}).slice(),
        lost: [...loss.lines(), ...(glows ? [t('{n} 个图层有多个外发光，只保存了一个', {n: glows})] : [])]
    };
};
