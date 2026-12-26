import {Blend} from '../../model/blend';
import {GroupLayer, Layer, TextSpec, newLayerId, paintLayer} from '../../model/doc';
import {Surface, SurfaceEdit} from '../../model/surface';
import {renderText} from '../text';
import {Line, Node, Pt, Reader, drawLine, fillShape} from './saiLine';
import {Drawing} from './types';
import {Intake, backgroundLayer, checkCanvas, cleanName, docFrom, need, passBlend, paste} from './unpack';
import {t} from '@/i18n/core';

/**
 * PaintTool SAI 2 的 .sai2。
 *
 * 64 字节的头，一张目录（标记、编号、位置），后面是各块数据。layr 是图层的设置，从上到下排，套几层写在图层自己身上；
 * lpix 是像素：32 见方的小块，14 位，颜色预乘，存的是和「左 + 上 - 左上」的差。mpix 是蒙版，同样的存法，只有一个通道。
 * 钢笔（liwk）、形状（shap）、文字（text）只有内容，没有像素。
 *
 * 格式参考 Photopea 的 SAI2-specification，以及 GrazySAI（Copyright 2026 grazyping）、sumi（Copyright 2026 Congyue Mao）、
 * sai2-parser（Copyright 2026 mishiki）的说明和代码，后三个是 MIT，见仓库的 COPYRIGHT.md。
 */

const BLOCK = 32;
const CELLS = BLOCK * BLOCK;
/** 14 位的 1。 */
const ONE = 0x4000;

/** 「阴影」「发光」这几种的算法和 Photoshop 的线性加深、线性减淡一样。 */
export const BLENDS: Record<string, Blend> = {
    norm: 'normal', pass: 'normal', mult: 'multiply', mul: 'multiply', scrn: 'screen', over: 'overlay', sub: 'linearBurn', add: 'add',
    sbad: 'linear', adsb: 'linear', burn: 'burn', ddge: 'dodge', bndg: 'vivid', dark: 'darken', cbrn: 'burn', lbrn: 'linearBurn', drkc: 'darker',
    litn: 'lighten', cddg: 'dodge', lddg: 'add', litc: 'lighter', slit: 'soft', hlit: 'hard', vlit: 'vivid', llit: 'linear', plit: 'pin',
    ilit: 'hardMix', hmix: 'hardMix', cdif: 'difference', diff: 'difference', excl: 'exclusion', fsub: 'subtract', fdiv: 'divide',
    hue: 'hue', sat: 'saturation', col: 'colour', lum: 'luminosity'
};
/** 这几种把不透明度算在颜色里，不是最后再淡：半透明时和我们的有差别。 */
const FILLED = new Set(['burn', 'ddge', 'bndg', 'ilit', 'cdif']);

/** 读完之后说一声的，两种 SAI 共用。 */
export class Notes {
    line = 0;
    effect = 0;
    text = 0;
    other = 0;

    lost (): string[] {
        return [
            ...(this.line ? [t('{n} 个钢笔或形状图层转成了像素', {n: this.line})] : []),
            ...(this.text ? [t('{n} 个文字图层的排版有变化', {n: this.text})] : []),
            ...(this.effect ? [t('{n} 个图层的画纸质感、水彩边缘等效果没有读取', {n: this.effect})] : []),
            ...(this.other ? [t('{n} 个图层是不支持的种类，没有读取', {n: this.other})] : [])
        ];
    }
}

/* ------------------------------------------------------------------ 像素 */

/**
 * 解差值：每个通道 count 个，一个通道接一个通道，写进 out 时隔四个放一个，从第 first 个通道开始。返回用掉几个字节。
 * 一个数最长 24 位，所以每次取 32 位就够。
 */
export const residuals = (src: Uint8Array, count: number, first: number, out: Int32Array): number => {
    let bit = 0;
    for (let channel = first; channel < 4; channel++) {
        for (let i = 0; i < count;) {
            const b = bit >> 3;
            const bits = (src[b] | (src[b + 1] << 8) | (src[b + 2] << 16) | (src[b + 3] << 24)) >>> (bit & 7);
            need(bits & 255);
            const zeros = 31 - Math.clz32(bits & -bits);
            const code = (zeros * 2) + ((bits >>> (zeros + 1)) & 1);
            const rest = bits >>> (zeros + 2);
            bit += zeros + 2;
            if (code === 15) {
                i += (rest & 127) + 8;
                bit += 7;
            } else if (code) {
                const size = (1 << code) + (rest & ((1 << code) - 1)) - 1;
                out[(i++ * 4) + channel] = (rest >>> code) & 1 ? -size : size;
                bit += code + 1;
            } else {
                i++;
            }
        }
    }
    need(bit <= src.length * 8);
    return (bit + 7) >> 3;
};

/** 差值加回去，得到一小块蓝绿红透明。 */
const rebuild = (delta: Int32Array, out: Int32Array): void => {
    const [left, corner] = [new Int32Array(4), new Int32Array(4)];
    for (let y = 0; y < BLOCK; y++) {
        left.fill(0);
        corner.fill(0);
        for (let x = 0; x < BLOCK; x++) {
            const p = ((y * BLOCK) + x) * 4;
            // 透明度排在最后，可颜色要拿它封顶，所以倒着算。
            let alpha = ONE;
            for (let c = 3; c >= 0; c--) {
                const up = y ? out[p + c - (BLOCK * 4)] : 0;
                const guess = Math.min(ONE, Math.max(0, ((left[c] + up) & 0xffff) - corner[c]));
                const value = (guess + delta[p + c]) & 0xffff;
                left[c] = value;
                corner[c] = up;
                const capped = Math.max(0, Math.min((value << 16) >> 16, alpha));
                out[p + c] = capped;
                if (c === 3) {
                    alpha = capped;
                }
            }
        }
    }
};

/** 预乘的蓝绿红透明换成不预乘的红绿蓝透明，one 是满值。 */
export const straighten = (src: ArrayLike<number>, one: number, out: Uint8ClampedArray): void => {
    for (let p = 0; p < out.length; p += 4) {
        const alpha = Math.min(one, src[p + 3]);
        const k = alpha ? 255 / alpha : 0;
        out[p] = src[p + 2] * k;
        out[p + 1] = src[p + 1] * k;
        out[p + 2] = src[p] * k;
        out[p + 3] = alpha * 255 / one;
    }
};

/** 图层占的范围，单位是小块。 */
type Rect = readonly [number, number, number, number];

/** 读 lpix 或 mpix。每行小块的长度单独存着，坏了一行，别的行照读。 */
const pixels = async (body: Uint8Array | undefined, [left, top, width, height]: Rect, mask: boolean, surface: Surface, intake: Intake): Promise<void> => {
    if (!body || width <= 0 || height <= 0) {
        return;
    }
    const edit = new SurfaceEdit(surface);
    await intake.guard(async () => {
        const table = new Reader(body);
        const kind = table.tag();
        if (!kind) {
            return;
        }
        need(kind === 'dpcm' && width <= 8192 && height <= 8192 && Math.abs(left) <= 8192 && Math.abs(top) <= 8192);
        let at = 4 + (height * 4);
        const [delta, block, rgba] = [new Int32Array(CELLS * 4), new Int32Array(CELLS * 4), new Uint8ClampedArray(CELLS * 4)];
        const first = mask ? 3 : 0;
        for (let y = top; y < top + height; y++) {
            const length = table.u32();
            const from = at;
            at += length;
            await intake.guard(() => {
                need(from + length <= body.length);
                const row = new Reader(body.subarray(from, from + length));
                for (let x = left; ;) {
                    const lead = row.u8();
                    const mark = row.u8();
                    // 2017 年以前的文件开头是 8D。
                    need((lead === 0xff || lead === 0x8d) && (mark & 15) === (x & 15));
                    if (mark >> 4 === 15) {
                        need(x === left + width);
                        return;
                    }
                    need(x < left + width);
                    if (mark >> 4 === 0) {
                        x += row.u16() + 1;
                        continue;
                    }
                    if (mark >> 4 === 5) {
                        block.fill(0);
                        for (let c = first; c < 4; c++) {
                            const value = Math.min(ONE, row.u16());
                            for (let p = c; p < block.length; p += 4) {
                                block[p] = value;
                            }
                        }
                    } else {
                        need(mark >> 4 === 10);
                        delta.fill(0);
                        residuals(row.take(row.u16()), CELLS, first, delta);
                        rebuild(delta, block);
                    }
                    straighten(block, ONE, rgba);
                    paste(edit, {x: x * BLOCK, y: y * BLOCK, width: BLOCK, height: BLOCK}, rgba);
                    x++;
                }
            });
            await intake.rest();
        }
    });
    edit.commit();
};

/* ------------------------------------------------------------------ 钢笔、形状、文字 */

/** 颜色和像素一样：14 位、预乘、蓝绿红透明。 */
const inkOf = (body: Uint8Array): {colour: number[]; opacity: number} => {
    const r = new Reader(body);
    const rgba = new Uint8ClampedArray(4);
    straighten([r.u16(), r.u16(), r.u16(), r.u16()], ONE, rgba);
    return {colour: [...rgba.subarray(0, 3)], opacity: rgba[3] / 255};
};

const pathOf = (r: Reader): {nodes: Node[]; closed: boolean} => {
    r.take(12);
    const [dx, dy] = [r.f64(), r.f64()];
    r.u8();
    const closed = r.u8() !== 0;
    r.take(2);
    const nodes = new Map<number, Node>();
    const point = (): Pt => [r.f64() + dx, r.f64() + dy];
    for (let id = r.u32(); id; id = r.u32()) {
        nodes.set(id, {at: point(), into: point(), out: point(), weight: r.f32(), density: r.f32(), marks: []});
        r.take(4);
    }
    for (let id = r.u32(); id; id = r.u32()) {
        const marks: Node['marks'] = [];
        while (r.u32()) {
            marks.push({along: r.f64(), weight: r.f32(), density: r.f32()});
            r.take(4);
        }
        const node = nodes.get(id);
        if (node) {
            node.marks = marks.sort((a, b) => a.along - b.along);
        }
    }
    return {nodes: [...nodes.values()], closed};
};

interface Shape {
    next: number;
    paths: {nodes: Node[]; closed: boolean}[];
    colour: number[];
    opacity: number;
    size: number;
    hardness: number;
}

/** 钢笔图层里一条线是一个，形状图层里一个形状是一个，next 是叠在它上面的下一个。 */
const drawVector = async (body: Uint8Array, edit: SurfaceEdit, intake: Intake): Promise<void> => {
    const list = new Reader(body);
    const shapes = new Map<number, Shape>();
    for (let tag = list.tag(); tag; tag = list.tag()) {
        need(tag === 'strk' || tag === 'shap');
        const r = new Reader(list.take(list.u32()));
        const id = r.u32();
        const shape: Shape = {next: r.u32(), paths: [], colour: [0, 0, 0], opacity: 1, size: tag === 'strk' ? 1 : 0, hardness: 4};
        for (let kind = r.tag(); kind; kind = r.tag()) {
            const value = r.take(r.u32());
            if (kind === 'scol' || kind === 'fcol') {
                Object.assign(shape, inkOf(value));
            } else if (kind === 'inkd') {
                const ink = new Reader(value);
                shape.size = Math.min(5000, Math.max(0, ink.f32()));
                shape.opacity *= Math.min(1, Math.max(0, ink.f32()));
                ink.take(12);
                shape.hardness = ink.u32();
            }
        }
        while (r.u32()) {
            shape.paths.push(pathOf(r));
        }
        shapes.set(id, shape);
    }
    const covered = new Set([...shapes.values()].map(shape => shape.next));
    const order: Shape[] = [];
    const follow = (id: number): void => {
        for (let shape = shapes.get(id); shape; shape = shapes.get(shape.next)) {
            shapes.delete(id);
            order.push(shape);
            id = shape.next;
        }
    };
    [...shapes.keys()].filter(id => !covered.has(id)).forEach(follow);
    [...shapes.keys()].forEach(follow);
    for (const {paths, size, hardness, colour, opacity} of order) {
        if (size) {
            paths.forEach((path): void => drawLine(edit, {...path, size, hardness, colour, opacity} satisfies Line));
        } else {
            const outlines = paths.map(path => path.nodes).filter(nodes => nodes.length > 1);
            if (outlines.length) {
                fillShape(edit, outlines, colour, opacity);
            }
        }
        // eslint-disable-next-line no-await-in-loop
        await intake.rest();
    }
};

/** 字体的上沿和下沿，按字号的倍数。 */
const metricsOf = (font: string): {up: number; down: number} => {
    const ctx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
    if (ctx) {
        ctx.font = `100px ${font}`;
        const {fontBoundingBoxAscent: up, fontBoundingBoxDescent: down} = ctx.measureText('x');
        if (up + down > 0) {
            return {up: up / 100, down: down / 100};
        }
    }
    return {up: 0.86, down: 0.14};
};

/** 名字里就写着粗细的字体没有另外的粗体，SAI 画出来不变粗；浏览器会硬描粗。 */
const WEIGHTED = /\b(thin|light|extralight|semilight|demilight|medium|semibold|demibold|bold|heavy|black)\b/i;

/** 字体、大小、颜色写在字中间，变了才写。我们一层只有一种样子，取第一个字的；same 是整段都一样、摆法也表示得出来。 */
const textOf = (body: Uint8Array): {spec: TextSpec; same: boolean} | null => {
    const r = new Reader(body);
    r.take(4);
    const [x, y] = [r.f64(), r.f64()];
    const upright = r.u8() & 1;
    r.take(3);
    let matrix = [1, 0, 0, 1];
    let text = '';
    const fonts: string[] = [];
    const looks = new Map<string, {font: number; style: number; size: number; colour: number}>();
    while (r.left >= 8) {
        const tag = r.tag();
        if (!tag) {
            break;
        }
        const part = new Reader(r.take(r.u32()));
        if (tag === 'tvec') {
            matrix = [part.f64(), part.f64(), part.f64(), part.f64()];
        } else if (tag === 'data' && part.left >= 4) {
            for (let n = part.u32(); n > 0; n--) {
                fonts.push(new TextDecoder('utf-16le').decode(part.take(part.u16() * 2)));
                // 有的版本名字后面跟一个零，有的没有。
                if (part.left >= 2 && !part.bytes[part.at] && !part.bytes[part.at + 1]) {
                    part.take(2);
                }
            }
            need(part.tag() === 'text');
            const stream = new Reader(part.take(part.u32()));
            let look = {font: 0, style: 0, size: 0, colour: 0};
            while (stream.left >= 4) {
                const word = stream.u32();
                const value = word & 0xffffff;
                const kind = word >>> 24;
                if (kind) {
                    look = {...look, ...(kind === 1 ? {font: value} : kind === 2 ? {style: value} : kind === 3 ? {size: value} :
                        kind === 5 ? {size: value / 100} : kind === 4 ? {colour: value} : {})};
                } else if (value && value <= 0x10ffff) {
                    const letter = String.fromCodePoint(value);
                    text += letter;
                    if (letter.trim()) {
                        looks.set(JSON.stringify(look), look);
                    }
                }
            }
        }
    }
    const [look] = looks.values();
    const [a, b, c, d] = matrix;
    const scale = Math.hypot(a, b);
    const size = look ? look.size * scale : 0;
    if (!look || !(size > 0 && size < 5000) || !Number.isFinite(x + y) || text.length > 10000) {
        return null;
    }
    const family = (fonts[look.font] ?? '').replace(/["\\\n]/g, '').slice(0, 80);
    const font = family ? `"${family}", sans-serif` : 'sans-serif';
    // 它的字号是上沿到下沿的高度，也就是行高，不是字身的大小。
    const {up, down} = metricsOf(font);
    const own = size / (up + down);
    const straight = Math.abs(b) + Math.abs(c) < 1e-3 * scale && Math.abs(a - d) < 1e-3 * scale;
    return {
        spec: {
            text: text.replace(/\r\n?/g, '\n'), font, size: own,
            colour: `#${look.colour.toString(16).padStart(6, '0')}`, align: 'left', bold: (look.style & 4) !== 0 && !WEIGHTED.test(family), italic: (look.style & 8) !== 0,
            // 它记的是第一行的上沿，我们记行顶；基线的算法同 io/text.ts。
            lineHeight: up + down, letterSpacing: 0, x, y: y + (own * up) - (((size - own) / 2) + (own * 0.86)), crisp: false
        },
        same: straight && !upright && looks.size === 1
    };
};

/* ------------------------------------------------------------------ 图层 */

interface Entry {
    id: number;
    kind: string;
    rect: Rect;
    blend: string;
    opacity: number;
    depth: number;
    locks: number;
    visible: boolean;
    clip: boolean;
    name: string;
    mask: {id: number; rect: Rect; on: boolean} | null;
    /** 画纸质感、水彩边缘、二值化。 */
    dressed: boolean;
}

const entryOf = (body: Uint8Array): Entry => {
    const r = new Reader(body);
    need(r.tag() === 'layr');
    const id = r.u32();
    r.take(8);
    const kind = r.tag();
    r.take(8);
    const rect = (): Rect => [r.i32(), r.i32(), r.i32(), r.i32()];
    const entry: Entry = {
        id, kind, rect: rect(), blend: r.tag(), opacity: Math.min(100, r.u32()) / 100, depth: r.u8(), locks: r.u8(), visible: (r.u8() & 1) !== 0,
        clip: (r.u8() & 1) !== 0, name: '', mask: null, dressed: false
    };
    for (let tag = r.left >= 8 ? r.tag() : ''; tag; tag = r.left >= 8 ? r.tag() : '') {
        const part = new Reader(r.take(r.u32()));
        if (tag === 'name') {
            entry.name = new TextDecoder('utf-16le').decode(part.take(Math.min(part.u16() * 2, part.left & ~1)));
        } else if (tag === 'lmsk') {
            entry.mask = {id: part.u32(), rect: [part.i32(), part.i32(), part.i32(), part.i32()], on: (part.u32() & 0xff00) !== 0};
        } else if (tag === 'ptex') {
            const strength = part.u16();
            part.u16();
            entry.dressed ||= strength > 0 && part.u16() !== 0;
        } else {
            entry.dressed ||= tag === 'frng' || tag === 'ceff';
        }
    }
    return entry;
};

export const read = async (bytes: Uint8Array): Promise<Drawing> => {
    const head = new Reader(bytes);
    need(String.fromCharCode(...head.take(16)) === 'SAI-CANVAS-TYPE0');
    head.u8();
    const ground = head.u8();
    head.u16();
    const [width, height] = [head.u32(), head.u32()];
    checkCanvas(width, height);
    head.u32();
    const count = head.u32();
    need(count <= 100000);
    head.take(20);
    const custom = head.take(4);
    head.take(4);
    const table = Array.from({length: count}, () => ({tag: head.tag(), id: head.u32(), at: head.u32() + (head.u32() * (2 ** 32))}));
    // 目录里没写长度，到下一块开头为止。
    const starts = [...new Set(table.map(item => item.at)), bytes.length].sort((a, b) => a - b);
    const ends = new Map(starts.map((at, i) => [at, starts[i + 1]]));
    const blocks = new Map(table.filter(item => item.at < bytes.length)
        .map(item => [`${item.tag}${item.id}`, bytes.subarray(item.at, ends.get(item.at))]));
    const intake = new Intake();
    const notes = new Notes();
    const entries = table.filter(item => item.tag === 'layr').map(item => entryOf(blocks.get(`layr${item.id}`) ?? new Uint8Array(0)));

    let next = 0;
    /** 从上到下；比组深一层的都是组里的。 */
    const load = async (depth: number): Promise<Layer[]> => {
        const out: Layer[] = [];
        while (next < entries.length && entries[next].depth >= depth) {
            const entry = entries[next++];
            const {id, kind, rect} = entry;
            const body = blocks.get(`lpix${id}`);
            const base = {
                name: cleanName(entry.name, next), visible: entry.visible, locked: (entry.locks & 0x82) !== 0, opacity: entry.opacity,
                blend: BLENDS[entry.blend] ?? 'normal', clip: entry.clip
            };
            const vector = kind === 'liwk' || kind === 'shap' ? blocks.get(`${kind}${id}`) : undefined;
            const words = kind === 'text' ? blocks.get(`text${id}`) : undefined;
            if (kind !== 'norm' && kind !== 'fold' && !vector && !words && !body) {
                // 透视尺一类的不是画。
                notes.other += kind === 'pers' || kind === 'grid' || kind === 'symm' ? 0 : 1;
                continue;
            }
            intake.enter(depth);
            intake.blend += BLENDS[entry.blend] && !(FILLED.has(entry.blend) && entry.opacity < 1) ? 0 : 1;
            notes.effect += entry.dressed ? 1 : 0;
            let mask: Surface | undefined;
            if (entry.mask) {
                // 和我们一样，记的是遮住多少。
                mask = new Surface(width, height);
                await pixels(blocks.get(`mpix${entry.mask.id}`), entry.mask.rect, true, mask, intake);
            }
            const extra = mask ? {mask, maskOff: !entry.mask?.on} : {};
            if (kind === 'fold') {
                const children = await load(depth + 1);
                const group: GroupLayer = {...base, ...extra, id: newLayerId(), kind: 'group', children};
                group.blend = entry.blend === 'pass' ? passBlend(children, intake) : group.blend;
                out.push(group);
                await intake.settle(mask);
                continue;
            }
            let surface = new Surface(width, height);
            let text: TextSpec | undefined;
            if (vector) {
                notes.line++;
                const edit = new SurfaceEdit(surface);
                await intake.guard(() => drawVector(vector, edit, intake));
                edit.commit();
            } else if (words && !body) {
                await intake.guard(() => {
                    const found = textOf(words);
                    text = found?.spec;
                    notes.text += !found || found.same ? 0 : 1;
                });
                if (text && typeof document !== 'undefined') {
                    surface = renderText(text, width, height);
                }
            } else {
                await pixels(body, rect, false, surface, intake);
            }
            await intake.settle(surface, mask);
            out.push(paintLayer(base.name, surface, {...base, ...extra, keepAlpha: (entry.locks & 1) !== 0, ...(text ? {text} : {})}));
        }
        return out;
    };
    const layers = await load(0);
    const colour = [[255, 255, 255], [0, 0, 0], [...custom.subarray(0, 3)]][ground >> 4] ?? [255, 255, 255];
    return {
        frames: [docFrom(width, height, [
            ...layers, ...(ground & 15 ? [backgroundLayer(width, height, [colour[0], colour[1], colour[2], 255], true)] : [])
        ])],
        durations: [], clips: [], lost: [...intake.lost(), ...notes.lost()]
    };
};
