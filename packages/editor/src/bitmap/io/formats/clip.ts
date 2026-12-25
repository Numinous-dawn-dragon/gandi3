import {Blend} from '../../model/blend';
import {BitmapDoc, GroupLayer, Layer, newLayerId, paintLayer} from '../../model/doc';
import {Effect} from '../../model/effects';
import {Surface, SurfaceEdit} from '../../model/surface';
import {ClipPlan} from '@/animation/importers';
import {Drawing} from './types';
import {
    Intake, MAX_FRAMES, backgroundLayer, checkCanvas, cleanName, copyLayer, docFrom, inflate, need, passBlend, paste, solidSurface
} from './unpack';
import {t} from '@/i18n/core';

/**
 * Clip Studio Paint 的 .clip。
 *
 * 外面是 CSFCHUNK 分块：一个 SQLite 数据库记着图层表，像素在旁边的外部块里，256 见方一块、zlib 压缩。
 * 只读存下来的像素；矢量、文字、素材是软件打开时现画的，文件里没存图的就空着。
 *
 * 格式参考 CLIP_STUDIO_PAINT_Format 的 docs/spec 和 Python 读取器（MIT，Copyright (c) 2026 nanikasheila，
 * https://github.com/nanikasheila/CLIP_STUDIO_PAINT_Format），锁定位的含义对照了 clip_to_psd（MIT，https://github.com/dobrokot/clip_to_psd）。
 */

/* ------------------------------------------------------------------ SQLite */

type Value = number | string | Uint8Array | null;

class Row {
    private readonly columns: ReadonlyMap<string, number>;
    private readonly values: readonly Value[];

    constructor (columns: ReadonlyMap<string, number>, values: readonly Value[]) {
        this.columns = columns;
        this.values = values;
    }

    /** 老版本的文件没有新加的列，一律当没有值。 */
    get (name: string): Value {
        return this.values[this.columns.get(name) ?? -1] ?? null;
    }

    number (name: string, fallback = 0): number {
        const value = this.get(name);
        return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
    }

    bytes (name: string): Uint8Array | null {
        const value = this.get(name);
        return value instanceof Uint8Array ? value : null;
    }

    /** 同一列有的存成文字，有的存成字节。 */
    text (name: string): string {
        const value = this.get(name);
        return typeof value === 'string' ? value : value instanceof Uint8Array ? new TextDecoder().decode(value) : '';
    }
}

/** 只读、只认表的 SQLite：顺着 B 树把一张表整个读出来。 */
class Sqlite {
    private readonly bytes: Uint8Array;
    private readonly view: DataView;
    private readonly page: number;
    /** 一页里真正能用的字节。 */
    private readonly usable: number;
    private readonly encoding: string;
    private spilled = 0;
    private readonly tables = new Map<string, {root: number; columns: Map<string, number>}>();

    constructor (bytes: Uint8Array) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        need(bytes.length >= 512 && String.fromCharCode(...bytes.subarray(0, 15)) === 'SQLite format 3');
        const page = this.view.getUint16(16);
        this.page = page === 1 ? 65536 : page;
        need(this.page >= 512 && (this.page & (this.page - 1)) === 0);
        this.usable = this.page - bytes[20];
        need(this.usable >= 480);
        this.encoding = ['utf-8', 'utf-8', 'utf-16le', 'utf-16be'][this.view.getUint32(56)] ?? 'utf-8';
        for (const [kind, name, , root, sql] of this.records(1)) {
            if (kind === 'table' && typeof name === 'string' && typeof root === 'number' && typeof sql === 'string') {
                const names = sql.slice(sql.indexOf('(') + 1).split(',').map(part => part.trim().split(/[\s()]/)[0].replace(/["'`[\]]/g, ''));
                this.tables.set(name, {root, columns: new Map(names.map((column, i) => [column, i]))});
            }
        }
    }

    rows (name: string): Row[] {
        const table = this.tables.get(name);
        return table ? this.records(table.root).map(values => new Row(table.columns, values)) : [];
    }

    private varint (at: number): [number, number] {
        let value = 0;
        for (let i = 0; i < 9; i++) {
            need(at + i < this.bytes.length);
            const byte = this.bytes[at + i];
            if (i === 8) {
                return [(value * 256) + byte, at + 9];
            }
            value = (value * 128) + (byte & 127);
            if (byte < 128) {
                return [value, at + i + 1];
            }
        }
        return need(false) as never;
    }

    private records (root: number): Value[][] {
        const out: Value[][] = [];
        const seen = new Set<number>();
        const walk = (number: number, depth: number): void => {
            const start = (number - 1) * this.page;
            need(number >= 1 && start + this.page <= this.bytes.length && !seen.has(number) && depth < 32);
            seen.add(number);
            const head = start + (number === 1 ? 100 : 0);
            const kind = this.bytes[head];
            const count = this.view.getUint16(head + 3);
            need(kind === 5 || kind === 13);
            const cells = head + (kind === 5 ? 12 : 8);
            need(cells + (count * 2) <= start + this.page);
            for (let i = 0; i < count; i++) {
                const cell = start + this.view.getUint16(cells + (i * 2));
                need(cell + 4 <= start + this.page);
                if (kind === 5) {
                    walk(this.view.getUint32(cell), depth + 1);
                } else {
                    out.push(this.record(this.payload(cell, start + this.usable)));
                }
            }
            if (kind === 5) {
                walk(this.view.getUint32(head + 8), depth + 1);
            }
        };
        walk(root, 0);
        return out;
    }

    /** 一行的内容；放不下的部分接在溢出页里。 */
    private payload (cell: number, end: number): Uint8Array {
        const [size, next] = this.varint(cell);
        const [, at] = this.varint(next);
        const most = this.usable - 35;
        if (size <= most) {
            need(at + size <= end);
            return this.bytes.subarray(at, at + size);
        }
        // 坏文件里很多行可以指着同一串溢出页，加起来不能比整个库大太多。
        this.spilled += size;
        need(this.spilled <= this.bytes.length * 8);
        const least = Math.floor((this.usable - 12) * 32 / 255) - 23;
        const fit = least + ((size - least) % (this.usable - 4));
        const local = fit <= most ? fit : least;
        need(at + local + 4 <= end);
        const out = new Uint8Array(size);
        out.set(this.bytes.subarray(at, at + local));
        let page = this.view.getUint32(at + local);
        for (let done = local; done < size;) {
            const start = (page - 1) * this.page;
            need(page >= 1 && start + this.page <= this.bytes.length);
            const part = Math.min(this.usable - 4, size - done);
            out.set(this.bytes.subarray(start + 4, start + 4 + part), done);
            done += part;
            page = this.view.getUint32(start);
        }
        return out;
    }

    private record (data: Uint8Array): Value[] {
        const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
        const varint = (from: number): [number, number] => {
            const [value, next] = this.varint(from + data.byteOffset - this.bytes.byteOffset);
            return [value, next - data.byteOffset + this.bytes.byteOffset];
        };
        // 溢出的那种不在原来的缓冲里，换一份读。
        const read = data.buffer === this.bytes.buffer ? varint : (from: number): [number, number] => {
            let value = 0;
            for (let i = from; i < data.length && i < from + 8; i++) {
                value = (value * 128) + (data[i] & 127);
                if (data[i] < 128) {
                    return [value, i + 1];
                }
            }
            return need(false) as never;
        };
        const [head, first] = read(0);
        need(head <= data.length);
        const out: Value[] = [];
        let body = head;
        for (let at = first; at < head;) {
            let type: number;
            [type, at] = read(at);
            const size = type >= 12 ? Math.floor((type - 12) / 2) : [0, 1, 2, 3, 4, 6, 8, 8, 0, 0, 0, 0][type];
            need(body + size <= data.length);
            if (type >= 12) {
                const part = data.subarray(body, body + size);
                out.push(type % 2 ? new TextDecoder(this.encoding).decode(part) : part);
            } else if (type === 0 || type > 9) {
                out.push(null);
            } else if (type > 7) {
                out.push(type - 8);
            } else {
                out.push(type === 7 ? view.getFloat64(body) : type === 6 ? Number(view.getBigInt64(body)) :
                    type === 5 ? (view.getInt16(body) * (2 ** 32)) + view.getUint32(body + 2) : type === 4 ? view.getInt32(body) :
                        type === 3 ? (view.getInt8(body) * 65536) + view.getUint16(body + 1) :
                            type === 2 ? view.getInt16(body) : view.getInt8(body));
            }
            body += size;
        }
        return out;
    }
}

/* ------------------------------------------------------------------ 动画 */

/** 动画文件夹里每个时刻显示哪一格：时刻（1/60 秒）从小到大。 */
type Cels = {at: number; name: string}[];

interface Node {
    name: string;
    value: unknown;
    attributes: Map<string, string>;
    children: Node[];
}

/** 轨道存成一种叫 cmt 的二进制树。只要里面「换哪一格」那条曲线。 */
const celsOf = (data: Uint8Array): Cels => {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const ascii = (from: number, to: number): string => String.fromCharCode(...data.subarray(from, to));
    need(data.length > 24 && ascii(0, 4) === 'cmt ' && ascii(8, 12) === 'binc');
    const wide = ascii(4, 8) === '0110';
    const strings: string[] = [];
    let at = 20;
    const u32 = (): number => {
        need(at + 4 <= data.length);
        at += 4;
        return view.getUint32(at - 4, true);
    };
    for (let i = 0, n = view.getUint32(16, true); i < n; i++) {
        need(at < data.length);
        const end = at + 1 + data[at];
        need(end <= data.length);
        strings.push(new TextDecoder().decode(data.subarray(at + 1, end)));
        at = end;
    }
    const string = (): string => {
        const found = strings[u32()];
        need(found !== undefined);
        return found;
    };
    const sizes: Record<string, number> = {
        Byte: 1, SByte: 1, UInt16: 2, Int16: 2, UInt32: 4, Int32: 4, Single: 4, Double: 8, Float2: 8, Float3: 12, Double2: 16, Double3: 24
    };
    const one = (kind: string): unknown => {
        if (kind === 'String') {
            return string();
        }
        const size = sizes[kind];
        need(size && at + size <= data.length);
        at += size;
        return kind === 'Double' ? view.getFloat64(at - 8, true) : kind === 'Single' ? view.getFloat32(at - 4, true) :
            size === 4 ? view.getInt32(at - 4, true) : 0;
    };
    const node = (depth: number): Node => {
        need(depth < 64);
        at += wide ? 12 : 0;
        const name = string();
        const kind = string();
        const many = kind.endsWith('[]');
        let value: unknown = null;
        if (many) {
            const count = u32();
            need(count <= data.length);
            value = Array.from({length: count}, () => one(kind.slice(0, -2)));
        } else if (kind !== 'null') {
            value = one(kind);
        }
        const attributes = new Map<string, string>();
        for (let i = 0, n = u32(); i < n; i++) {
            attributes.set(string(), string());
        }
        const children: Node[] = [];
        for (let i = 0, n = u32(); i < n; i++) {
            children.push(node(depth + 1));
        }
        return {name, value, attributes, children};
    };
    const root = node(0);
    const child = (from: Node | undefined, ...path: string[]): Node | undefined =>
        path.reduce<Node | undefined>((found, name) => found?.children.find(c => c.name === name), from);
    const clip = child(root, 'General', 'ActionNodeClip');
    const curve = child(clip, 'AnimInfo')?.children.find(c => c.name === 'FCurve' && c.attributes.get('Type') === 'ImageCelName');
    const [times, tags] = ['Frame', 'Tag'].map(name => child(curve, name)?.value);
    const number = (...path: string[]): number => Number(child(clip, ...path)?.value) || 0;
    const [ts, te, ms, me] = [number('TimeClip', 'Start'), number('TimeClip', 'End'), number('MotionClip', 'Start'), number('MotionClip', 'End')];
    if (!Array.isArray(times) || !Array.isArray(tags)) {
        return [];
    }
    // 曲线按动作自己的时间记，换算回时间轴上的。
    return times.map((time, i) => ({
        at: me === ms ? ts : ts + ((Number(time) - ms) * (te - ts) / (me - ms)), name: String(tags[i] ?? '')
    }));
};

/* ------------------------------------------------------------------ 图层 */

/** 10、12 是「发光」的减淡和相加，半透明处更亮一点；30 是穿透，只有组有。 */
const BLENDS: Partial<Record<number, Blend>> = {
    0: 'normal', 1: 'darken', 2: 'multiply', 3: 'burn', 4: 'linearBurn', 5: 'subtract', 6: 'darker', 7: 'lighten', 8: 'screen', 9: 'dodge',
    10: 'dodge', 11: 'add', 12: 'add', 13: 'lighter', 14: 'overlay', 15: 'soft', 16: 'hard', 17: 'vivid', 18: 'linear', 19: 'pin',
    20: 'hardMix', 21: 'difference', 22: 'exclusion', 23: 'hue', 24: 'saturation', 25: 'colour', 26: 'luminosity', 36: 'divide'
};
const PASS = 30;

const TYPE = {root: 256, paper: 1584, story: 800, lightTable: 10016, correction: 4096};
/** 一英寸有多少个长度单位：厘米、毫米、英寸、点。 */
const PER_INCH: Partial<Record<number, number>> = {1: 2.54, 2: 25.4, 3: 1, 5: 72};

type RGB = [number, number, number];

/** 画布上的一片像素：存成 256 见方的块，块没存就是 blank 那个颜色。 */
interface Offscreen {
    width: number;
    height: number;
    columns: number;
    order: number;
    channels: number;
    /** 颜色面从哪开始、一行几个字节，透明度面一行几个字节。 */
    colourAt: number;
    colourRow: number;
    alphaRow: number;
    blockBytes: number;
    blank: [number, number, number, number] | null;
    data: Uint8Array | null;
}

const viewOf = (bytes: Uint8Array): DataView => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** 附加数据里的一节：四字节字数加 UTF-16 的名字，返回名字后面的位置。 */
const sectionAt = (bytes: Uint8Array, name: string): number => {
    const mark = new Uint8Array(4 + (name.length * 2));
    mark[3] = name.length;
    [...name].forEach((c, i) => {
        mark[5 + (i * 2)] = c.charCodeAt(0);
    });
    for (let at = 0; at + mark.length <= bytes.length; at++) {
        let i = 0;
        while (i < mark.length && bytes[at + i] === mark[i]) {
            i++;
        }
        if (i === mark.length) {
            return at + i;
        }
    }
    return -1;
};

const attributeOf = (bytes: Uint8Array): Omit<Offscreen, 'data'> => {
    const view = viewOf(bytes);
    const words = (name: string, least: number): number[] => {
        const at = sectionAt(bytes, name);
        need(at > 0 && at + (least * 4) <= bytes.length);
        return Array.from({length: Math.min(20, (bytes.length - at) >> 2)}, (_, i) => view.getUint32(at + (i * 4)));
    };
    const p = words('Parameter', 16);
    const [width, height, columns, , order, , channels] = p;
    need(width > 0 && height > 0 && width < 2 ** 20 && height < 2 ** 20 && columns === Math.ceil(width / 256) && p[14] === 256 && p[15] === 256);
    need([0x21, 0x11, 0x01].includes(order) && channels === (order === 0x21 ? 4 : order === 0x11 ? 1 : 0));
    const [colourAt, colourRow, alphaRow] = [p[8], p[10], p[12]];
    need((alphaRow === 256 || alphaRow === 32) && colourAt <= 65536 && (!channels || colourRow === alphaRow * channels));
    const init = words('InitColor', 5);
    const colour = (i: number): number => (init[0] >= 0x14 && init[4] === 4 ? init[i] >>> 24 : 0);
    return {
        width, height, columns, order, channels, colourAt, colourRow, alphaRow,
        blockBytes: Math.max(channels ? colourAt : 0, alphaRow * 256) + (channels ? colourRow * 256 : 0),
        blank: init[1] ? [colour(7), colour(6), colour(5), init[2] >>> 24] : null
    };
};

const colourOf = (row: Row, prefix: string): RGB | null => {
    const parts = ['Red', 'Green', 'Blue'].map(name => row.get(prefix + name));
    return parts.every((v): v is number => typeof v === 'number') ? parts.map(v => Math.floor(v / (2 ** 24)) & 255) as RGB : null;
};

export const read = async (bytes: Uint8Array): Promise<Drawing> => {
    need(bytes.length > 24 && String.fromCharCode(...bytes.subarray(0, 8)) === 'CSFCHUNK');
    const file = viewOf(bytes);
    const outside = new Map<string, Uint8Array>();
    let db: Sqlite | null = null;
    for (let at = 24; at + 16 <= bytes.length;) {
        const tag = String.fromCharCode(...bytes.subarray(at, at + 8));
        const size = Number(file.getBigUint64(at + 8));
        const body = at + 16;
        need(body + size <= bytes.length);
        if (tag === 'CHNKExta' && size > 48) {
            outside.set(String.fromCharCode(...bytes.subarray(body + 8, body + 48)), bytes.subarray(body + 48, body + size));
        } else if (tag === 'CHNKSQLi') {
            db = new Sqlite(bytes.subarray(body, body + size));
        }
        at = body + size;
    }
    need(db);
    const sqlite = db;
    const indexed = (table: string): Map<number, Row> => new Map(sqlite.rows(table).map(row => [row.number('MainId'), row]));

    const canvas = sqlite.rows('Canvas')[0];
    need(canvas);
    const dpi = canvas.number('CanvasResolution');
    const pixels = (name: string): number => {
        const unit = PER_INCH[canvas.number('CanvasUnit')];
        return Math.round(unit ? canvas.number(name) * dpi / unit : canvas.number(name));
    };
    const [width, height] = [pixels('CanvasWidth'), pixels('CanvasHeight')];
    checkCanvas(width, height);

    const rows = indexed('Layer');
    const mipmaps = indexed('Mipmap');
    const levels = indexed('MipmapInfo');
    const screens = indexed('Offscreen');
    /** 画过东西的矢量图层。 */
    const drawn = new Map(sqlite.rows('VectorObjectList').map(row =>
        [row.number('LayerId'), (outside.get(row.text('VectorData'))?.length ?? 0) > 8]));
    const intake = new Intake();
    const count = {vector: 0, blank: 0, adjust: 0, effect: 0, frame: 0};

    const offscreen = (id: number): Offscreen | null => {
        const row = screens.get(id);
        const attribute = row?.bytes('Attribute');
        return row && attribute ? {...attributeOf(attribute), data: outside.get(row.text('BlockData')) ?? null} : null;
    };
    /** 第一级是原大，后面的是缩小的。 */
    const offscreenOf = (mipmap: number): Offscreen | null =>
        offscreen(levels.get(mipmaps.get(mipmap)?.number('BaseMipmapInfo') ?? 0)?.number('Offscreen') ?? 0);

    const blockOf = (raw: Uint8Array, from: Offscreen, mask: boolean): Uint8ClampedArray => {
        const out = new Uint8ClampedArray(256 * 256 * 4);
        const {alphaRow, colourAt, colourRow, channels} = from;
        const plane = (at: number, row: number, x: number, y: number): number => (row === 32 ?
            (raw[at + (y * 32) + (x >> 3)] & (128 >> (x & 7)) ? 255 : 0) : raw[at + (y * row) + x]);
        for (let y = 0, p = 0; y < 256; y++) {
            for (let x = 0; x < 256; x++, p += 4) {
                const a = plane(0, alphaRow, x, y);
                if (mask) {
                    out[p + 3] = 255 - a;
                } else if (a) {
                    if (channels === 4) {
                        const c = colourAt + (y * colourRow) + (x * 4);
                        out[p] = raw[c + 2];
                        out[p + 1] = raw[c + 1];
                        out[p + 2] = raw[c];
                    } else if (channels) {
                        out[p] = out[p + 1] = out[p + 2] = plane(colourAt, colourRow, x, y);
                    }
                    out[p + 3] = a;
                }
            }
        }
        return out;
    };

    /** 左上角放在画布的 (ox, oy)。蒙版里 255 是露出，没存的块和范围外面都按初始值算。 */
    const surfaceOf = async (from: Offscreen, ox: number, oy: number, mask: boolean): Promise<Surface> => {
        const {data, blank, columns, blockBytes} = from;
        const floor: [number, number, number, number] | null = mask ? [0, 0, 0, 255 - (blank?.[3] ?? 0)] : blank;
        const surface = floor?.[3] ? solidSurface(width, height, floor) : new Surface(width, height);
        if (!data) {
            return surface;
        }
        const edit = new SurfaceEdit(surface);
        const total = columns * Math.ceil(from.height / 256);
        await intake.guard(async () => {
            const view = viewOf(data);
            // 每块：总长、名字（4 + 38 字节）、编号、解压后大小、宽、高、有没有数据，再是压缩长度和数据。
            for (let at = 8, n = 0; n < total; n++) {
                need(at + 66 <= data.length);
                const length = view.getUint32(at);
                need(view.getUint32(at + 4) === 19 && length >= 104 && at + length <= data.length);
                const index = view.getUint32(at + 46);
                const [x, y] = [ox + ((index % columns) * 256), oy + (Math.floor(index / columns) * 256)];
                need(index < total);
                if (view.getUint32(at + 62) && x < width && y < height && x > -256 && y > -256) {
                    const packed = view.getUint32(at + 70, true);
                    need(74 + packed <= length);
                    await intake.guard(async () => {
                        const raw = await inflate(data.subarray(at + 74, at + 74 + packed), blockBytes);
                        need(raw.length === blockBytes);
                        // 边上的块存足 256，画布外面的部分可能是没清的。
                        const box = {x, y, width: Math.min(256, from.width - (x - ox)), height: Math.min(256, from.height - (y - oy))};
                        const block = blockOf(raw, from, mask);
                        const part = box.width === 256 ? block : new Uint8ClampedArray(box.width * box.height * 4);
                        for (let row = 0; box.width < 256 && row < box.height; row++) {
                            part.set(block.subarray(row * 1024, (row * 1024) + (box.width * 4)), row * box.width * 4);
                        }
                        if (floor?.[3]) {
                            edit.write(box, part);
                        } else {
                            paste(edit, box, part);
                        }
                    });
                    await intake.rest();
                }
                at += length;
            }
        });
        edit.commit();
        return surface;
    };

    /** 图层颜色：暗处显示主色，亮处显示副色。 */
    const tint = (surface: Surface, row: Row): void => {
        const main = colourOf(row, 'DrawColorMain');
        if (!row.number('DrawColorEnable') || !main) {
            return;
        }
        const sub = colourOf(row, 'DrawColorSub') ?? [255, 255, 255];
        const edit = new SurfaceEdit(surface);
        for (const key of [...surface.tiles.keys()]) {
            const tile = edit.writable(key);
            for (let p = 0; p < tile.length; p += 4) {
                const light = ((tile[p] * 0.3) + (tile[p + 1] * 0.59) + (tile[p + 2] * 0.11)) / 255;
                for (let c = 0; c < 3; c++) {
                    tile[p + c] = main[c] + ((sub[c] - main[c]) * light);
                }
            }
        }
        edit.commit();
    };

    /** 填充图层的颜色；渐变的返回 null。 */
    const fillOf = (info: Uint8Array | null): RGB | null => {
        const add = info ? sectionAt(info, 'GradationSettingAdd0001') : -1;
        if (!info || add < 0 || add + 20 > info.length || !viewOf(info).getUint32(add + 4)) {
            return null;
        }
        return [8, 12, 16].map(o => info[add + o]) as RGB;
    };

    /** 描边能照搬；网点、水彩边、线稿提取不能。 */
    const effectsOf = (row: Row): Effect[] => {
        const info = row.bytes('LayerEffectInfo');
        if (!info || !row.number('LayerEffectAttached')) {
            return [];
        }
        const view = viewOf(info);
        const on = (name: string, at: number): boolean => {
            const start = sectionAt(info, name);
            return start > 0 && start + at + 4 <= info.length && view.getUint32(start + at) !== 0;
        };
        count.effect += on('EffectTone', 0) || on('EffectWaterEdge', 4) || on('EffectLine', 4) ? 1 : 0;
        const edge = sectionAt(info, 'EffectEdge');
        if (!on('EffectEdge', 0) || edge + 24 > info.length) {
            return [];
        }
        const size = view.getFloat64(edge + 4);
        // 它的边比宽度多出一像素，再淡出去半像素。
        return size > 0 ? [{
            type: 'outline', colour: [info[edge + 12], info[edge + 16], info[edge + 20]], opacity: 1, size: Math.min(250, size + 1),
            side: 'outside', smooth: true
        }] : [];
    };

    const made = new Map<number, Layer>();
    const load = async (first: number, depth: number): Promise<Layer[]> => {
        const out: Layer[] = [];
        for (let id = first, n = 1; id; n++) {
            const row = rows.get(id);
            need(row && !made.has(id));
            const type = row.number('LayerType');
            const next = row.number('LayerNextIndex');
            // 作品信息、光桌的参考不是画。
            if (type === TYPE.story || type === TYPE.lightTable) {
                id = next;
                continue;
            }
            intake.enter(depth);
            const visibility = row.number('LayerVisibility');
            if (type === TYPE.paper) {
                const colour = (row.number('DrawColorEnable') && colourOf(row, 'DrawColorMain')) || [255, 255, 255];
                const paper = backgroundLayer(width, height, [colour[0], colour[1], colour[2], 255], (visibility & 1) !== 0);
                made.set(id, paper);
                out.push(paper);
                id = next;
                continue;
            }
            const folder = (row.number('LayerFolder') & 1) !== 0;
            const [filter, gradient] = [row.bytes('FilterLayerInfo'), row.bytes('GradationFillInfo')];
            if (!folder && !gradient && (filter?.length || type & TYPE.correction)) {
                count.adjust++;
                id = next;
                continue;
            }
            const offset = (...names: string[]): [number, number] =>
                ['X', 'Y'].map(axis => names.reduce((sum, name) => sum + row.number(name + axis), 0)) as [number, number];

            const masking = row.number('LayerLayerMaskMipmap');
            const cover = masking ? offscreenOf(masking) : null;
            let mask: Surface | undefined;
            if (row.number('ComicFrameLineMipmap') && !cover?.data) {
                // 分格的蒙版和边框是软件照矢量现画的；照没存的蒙版算会把整格都遮掉。
                count.frame++;
            } else if (cover) {
                mask = await surfaceOf(cover, ...offset('LayerOffset', 'LayerMaskOffset', 'LayerMaskOffscrOffset'), true);
            }
            const code = row.number('LayerComposite');
            const lock = row.number('LayerLock');
            const base = {
                name: cleanName(row.text('LayerName'), n), visible: (visibility & 1) !== 0, locked: (lock & 1) !== 0,
                opacity: Math.min(1, Math.max(0, row.number('LayerOpacity', 256) / 256)), clip: row.number('LayerClip') !== 0,
                ...(mask ? {mask, ...(visibility & 2 ? {} : {maskOff: true})} : {})
            };
            if (code !== PASS) {
                intake.blend += !BLENDS[code] || code === 10 || code === 12 ? 1 : 0;
            }
            if (folder) {
                const children = await load(row.number('LayerFirstChildIndex'), depth + 1);
                const group: GroupLayer = {
                    ...base, id: newLayerId(), kind: 'group', blend: code === PASS ? passBlend(children, intake) : BLENDS[code] ?? 'normal', children
                };
                await intake.settle(mask);
                made.set(id, group);
                out.push(group);
                id = next;
                continue;
            }

            const text = row.text('TextLayerString');
            const stored = offscreenOf(row.number('LayerRenderMipmap')) ?? offscreenOf(row.number('TimeLineOriginalMipmap'));
            const from = stored?.data ? stored : offscreenOf(row.number('TimeLineOriginalMipmap')) ?? stored;
            const fill = fillOf(gradient);
            let surface = new Surface(width, height);
            if (fill) {
                surface = solidSurface(width, height, [...fill, 255]);
            } else if (from?.data) {
                surface = await surfaceOf(from, ...offset('LayerOffset', 'LayerRenderOffscrOffset'), false);
                tint(surface, row);
                intake.text += text ? 1 : 0;
                count.vector += !text && drawn.get(id) ? 1 : 0;
            } else if (text || gradient || drawn.get(id) || row.number('FirstLayerObject') || row.bytes('ResizableImageInfo')) {
                count.blank++;
            }
            await intake.settle(surface, mask);
            const effects = effectsOf(row);
            const layer = paintLayer(base.name, surface, {
                ...base, blend: BLENDS[code] ?? 'normal', keepAlpha: (lock & 16) !== 0, ...(effects.length ? {effects} : {})
            });
            made.set(id, layer);
            out.push(layer);
            id = next;
        }
        // 文件里最下面的图层在前。
        return out.reverse();
    };
    const layers = await load(rows.get(canvas.number('CanvasRootFolder'))?.number('LayerFirstChildIndex') ?? 0, 0);

    /* 动画：每个动画文件夹一次只显示一格，由时间轴上的轨道决定。 */
    const bank = sqlite.rows('AnimationCutBank')[0];
    const timelines = indexed('TimeLine');
    let line = timelines.get(bank?.number('FirstTimeLine') ?? 0);
    for (let i = Math.min(timelines.size, bank?.number('CurrentIndex') ?? 0); i > 0 && line; i--) {
        line = timelines.get(line.number('NextTimeLine')) ?? line;
    }
    const uuid = (value: Value): string => (value instanceof Uint8Array && value.length === 16 ?
        [...value].map(b => b.toString(16).padStart(2, '0')).join('') :
        value instanceof Uint8Array ? new TextDecoder().decode(value) : String(value ?? '')).replace(/-/g, '').toLowerCase();
    let still = 0;
    const folders = new Map<string, {id: number; cels: Cels}>();
    if (line) {
        const byUuid = new Map([...rows].map(([id, row]) => [uuid(row.get('LayerUuid')), id]));
        for (const track of sqlite.rows('Track').filter(row => row.number('ItemId') === line.number('MainId'))) {
            const kind = track.number('TrackKind');
            const id = byUuid.get(uuid(track.get('LayerUuidWithTrack')));
            const group = id === undefined ? undefined : made.get(id);
            still += kind === 2005 || (kind === 2001 && id !== undefined && rows.get(id)?.number('TimeLineLayerKeyFrameEnabled')) ? 1 : 0;
            const data = outside.get(track.text('TrackActionMixer2')) ?? outside.get(track.text('TrackActionMixer'));
            if (kind === 2000 && id !== undefined && group?.kind === 'group' && data && data.length > 12) {
                try {
                    folders.set(group.id, {id, cels: celsOf(await inflate(data.subarray(12), 16 * 1024 * 1024))});
                } catch {
                    still++;
                }
            }
        }
    }
    const lost = [
        ...intake.lost(),
        ...(count.vector ? [t('{n} 个矢量图层转成了像素', {n: count.vector})] : []),
        ...(count.blank ? [t('{n} 个矢量、文字、渐变或素材图层没有存图像，读出来是空的；在 Clip Studio Paint 里栅格化后再保存即可', {n: count.blank})] : []),
        ...(count.adjust ? [t('{n} 个调整图层没有读取', {n: count.adjust})] : []),
        ...(count.effect ? [t('{n} 个图层的网点、水彩边等效果没有读取', {n: count.effect})] : []),
        ...(count.frame ? [t('{n} 个分格的边框没有读取，画面会露到格子外面', {n: count.frame})] : [])
    ];
    const cut = still ? [t('动画里的移动、缩放和镜头没有读取')] : [];

    if (line && folders.size) {
        const rate = Math.max(1, line.number('FrameRate', 24));
        const fps = Math.min(60, rate);
        const start = Math.max(0, Math.floor(line.number('StartFrame')));
        const end = Math.min(start + 20000, Math.ceil(line.number('EndFrame')));
        const frames: BitmapDoc[] = [];
        const known = new Map<string, number>();
        const plan: ClipPlan['frames'] = [];
        for (let f = start; f < end; f++) {
            const shown = new Map([...folders].map(([group, {cels}]) => {
                const now = cels.filter(cel => cel.at <= (f * 60 / rate) + 1e-6).pop();
                return [group, now?.name ?? null];
            }));
            const key = JSON.stringify([...shown]);
            let src = known.get(key);
            if (src === undefined) {
                src = frames.length;
                if (src >= MAX_FRAMES) {
                    throw new Error(t('动画帧太多，最多 {n} 帧', {n: MAX_FRAMES}));
                }
                known.set(key, src);
                const pick = (layer: Layer): Layer => {
                    if (layer.kind !== 'group') {
                        return layer;
                    }
                    const cel = shown.get(layer.id);
                    const now = cel ? layer.children.find(c => c.name === cleanName(cel, 0)) : undefined;
                    return {...layer, children: (cel === undefined ? layer.children : now ? [now] : []).map(pick)};
                };
                frames.push(docFrom(width, height, layers.map(pick).map(layer => (src ? copyLayer(layer) : layer))));
            }
            const last = plan[plan.length - 1];
            if (last?.src === src) {
                last.d++;
            } else {
                plan.push({src, d: 1});
            }
        }
        if (frames.length > 1) {
            return {
                frames, durations: frames.map((_, i) => (plan.find(p => p.src === i)?.d ?? 1) * 1000 / fps),
                clips: [{name: cleanName(line.text('TimeLineName'), 1), fps, loop: 'loop', frames: plan}], lost: [...lost, ...cut]
            };
        }
        if (frames.length) {
            return {frames, durations: [], clips: [], lost: [...lost, ...cut]};
        }
    }
    return {frames: [docFrom(width, height, layers)], durations: [], clips: [], lost: [...lost, ...cut]};
};
