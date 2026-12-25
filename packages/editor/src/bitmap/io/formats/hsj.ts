import {Blend} from '../../model/blend';
import {BitmapDoc, GroupLayer, Layer, newLayerId, paintLayer} from '../../model/doc';
import {Surface, SurfaceEdit} from '../../model/surface';
import {Drawing} from './types';
import {
    Intake, MAX_FRAMES, backgroundLayer, checkCanvas, cleanName, docFrom, lz4, need, openZip, passBlend, paste, unzip, zstd
} from './unpack';
import {t} from '@/i18n/core';

/**
 * 画世界 Pro 导出的 .hsj 草稿。
 *
 * 外面是 zip，里面一个容器装着若干文件，末尾是 protobuf 写的目录。paint.dat 记图层树，
 * layers/<id> 是各层的像素：若干竖条，行从下往上，RGBA 不预乘，LZ4 或 Zstd 压缩。
 *
 * 移植自 HSJ Converter 的 hsjconv/__init__.py 和 docs/hsj-format.md（Copyright 2026 Yi-Fan-miau，Apache License 2.0，
 * https://www.apache.org/licenses/LICENSE-2.0 ，仓库 Yi-Fan-miau/change-.hsj-to-.psd-or-.ora-tools）。
 * 改成了 TypeScript，直接写进分块的图层，另加了大小上限、按页读取和图层组。
 */

const MAX_INNER = 1024 * 1024 * 1024;
/** 一条像素解开后的上限。软件自己按 64 MB 左右切条。 */
const MAX_STRIP = 512 * 1024 * 1024;
const CONTAINER = '8E9E23DF';

/* ------------------------------------------------------------------ protobuf */

/** 一条消息里的字段：编号 → 出现过的值。数字是 varint，字节串原样留着。 */
type Fields = Map<number, (number | Uint8Array)[]>;

const parse = (bytes: Uint8Array): Fields => {
    const out: Fields = new Map();
    let i = 0;
    /** 负数写成 64 位的补码，浮点数装不下；这里只用得到低 32 位。 */
    const varint = (): number => {
        let value = 0;
        let low = 0;
        for (let shift = 0; shift < 70; shift += 7) {
            need(i < bytes.length);
            const byte = bytes[i++];
            value += (byte & 127) * (2 ** shift);
            low |= shift < 32 ? (byte & 127) << shift : 0;
            if (byte < 128) {
                return Number.isSafeInteger(value) ? value : low >>> 0;
            }
        }
        return need(false) as never;
    };
    while (i < bytes.length) {
        const tag = varint();
        const [field, kind] = [Math.floor(tag / 8), tag % 8];
        need(field > 0 && (kind === 0 || kind === 1 || kind === 2 || kind === 5));
        let value: number | Uint8Array;
        if (kind === 0) {
            value = varint();
        } else {
            const length = kind === 1 ? 8 : kind === 5 ? 4 : varint();
            need(i + length <= bytes.length);
            value = bytes.subarray(i, i + length);
            i += length;
        }
        const list = out.get(field);
        if (list) {
            list.push(value);
        } else {
            out.set(field, [value]);
        }
    }
    return out;
};

const intOf = (fields: Fields, n: number): number => {
    const value = fields.get(n)?.slice(-1)[0];
    return typeof value === 'number' ? value : 0;
};
const bytesOf = (fields: Fields, n: number): Uint8Array[] =>
    (fields.get(n) ?? []).filter((v): v is Uint8Array => v instanceof Uint8Array);

/** 有些版本把中文图层名按 GBK 写进去。 */
const textOf = (fields: Fields, n: number): string => {
    const bytes = bytesOf(fields, n).slice(-1)[0] ?? new Uint8Array(0);
    try {
        return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    } catch {
        return new TextDecoder('gbk').decode(bytes);
    }
};

/* ------------------------------------------------------------------ 草稿 */

/** 28「穿透」只有组用得到，29 是组的正常；27「发光」没有对应的，最接近线性减淡。 */
const BLENDS: (Blend | undefined)[] = [
    'normal', 'multiply', 'screen', 'add', 'darken', 'burn', 'dodge', 'overlay', 'soft', 'divide', 'colour', 'luminosity', 'saturation',
    'dissolve', 'linearBurn', 'darker', 'lighten', 'lighter', 'hard', 'vivid', 'linear', 'pin', 'hardMix', 'difference', 'exclusion',
    'subtract', 'hue', undefined, 'normal', 'normal'
];
const [GLOW, PASS] = [27, 28];
/** 剪贴：1、2 是被剪的，3 是当底的。 */
const BASE = 3;

interface Node {
    id: string;
    name: string;
    opacity: number | null;
    /** 没写是 null：protobuf 省掉了默认值，得看整份文件才知道是「隐藏」还是老版本没有这一项。 */
    visible: boolean | null;
    locked: boolean;
    keepAlpha: boolean;
    blend: number;
    clip: number;
    clipGroup: number;
    group: boolean;
    parent: string;
    masked: boolean;
    children: Node[];
}

interface Draft {
    width: number;
    height: number;
    background: number;
    p3: boolean;
    pages: Node[][];
}

const nodeOf = (bytes: Uint8Array, depth: number): Node => {
    need(depth <= 64);
    const f = parse(bytes);
    const opacity = bytesOf(f, 2).slice(-1)[0];
    return {
        id: textOf(f, 1), name: textOf(f, 8),
        opacity: opacity?.length === 4 ? new DataView(opacity.buffer, opacity.byteOffset, 4).getFloat32(0, true) : null,
        visible: f.has(4) ? intOf(f, 4) !== 0 : null, locked: intOf(f, 3) !== 0, keepAlpha: intOf(f, 7) !== 0, blend: intOf(f, 5),
        clip: intOf(f, 9), clipGroup: intOf(f, 10), group: intOf(f, 13) !== 0, parent: textOf(f, 15), masked: intOf(f, 18) !== 0,
        children: bytesOf(f, 14).map(child => nodeOf(child, depth + 1))
    };
};

/** 组有两种写法：子图层嵌在组里（有时外面还平着列一遍），或者平着列、各自写父组是谁。 */
const treeOf = (list: Node[]): Node[] => {
    const nested = new Set<string>();
    const mark = (node: Node): void => node.children.forEach(child => {
        nested.add(child.id);
        mark(child);
    });
    list.forEach(mark);
    if (nested.size) {
        const roots = list.filter(node => !nested.has(node.id));
        return roots.length ? roots : list;
    }
    const byId = new Map(list.map(node => [node.id, node]));
    const roots = list.filter(node => {
        const parent = node.parent && node.parent !== node.id ? byId.get(node.parent) : undefined;
        parent?.children.push(node);
        return !parent;
    });
    list.forEach(node => {
        node.group ||= node.children.length > 0;
    });
    need(roots.length || !list.length);
    return roots;
};

const draftOf = (bytes: Uint8Array): Draft => {
    const f = parse(bytes);
    const pages = bytesOf(f, 20).map(entry => {
        const e = parse(entry);
        const key = bytesOf(e, 1).length ? textOf(e, 1) : String(intOf(e, 1));
        return {key, list: bytesOf(e, 2).flatMap(page => bytesOf(parse(page), 1).map(layer => nodeOf(layer, 0)))};
    }).filter(page => page.list.length).sort((a, b) => a.key.localeCompare(b.key, 'en', {numeric: true}));
    const lists = pages.length ? pages.map(page => page.list) : [bytesOf(f, 2).map(layer => nodeOf(layer, 0))];
    const all = (nodes: Node[]): Node[] => nodes.flatMap(node => [node, ...all(node.children)]);
    const nodes = lists.flatMap(all);
    const [anyVisible, anyOpacity] = [nodes.some(n => n.visible !== null), nodes.some(n => n.opacity !== null)];
    nodes.forEach(node => {
        node.visible ??= !anyVisible;
        node.opacity ??= anyOpacity && !node.group ? 0 : 1;
    });
    return {
        width: intOf(f, 5), height: intOf(f, 6), background: intOf(f, 10) ? 0 : intOf(f, 3) % (2 ** 32),
        p3: /p3/i.test(textOf(f, 39)), pages: lists.map(treeOf)
    };
};

const filesOf = (inner: Uint8Array): Map<string, Uint8Array> => {
    const view = new DataView(inner.buffer, inner.byteOffset, inner.byteLength);
    need(inner.length >= 36);
    const [at, length] = [Number(view.getBigUint64(20)), Number(view.getBigUint64(28))];
    need(at >= 36 && at + length <= inner.length);
    const out = new Map<string, Uint8Array>();
    for (const item of bytesOf(parse(inner.subarray(at, at + length)), 12)) {
        const f = parse(item);
        const [start, size] = [intOf(f, 2), intOf(f, 3)];
        if (start + size <= inner.length) {
            out.set(textOf(f, 1).replace(/^\/+/, ''), inner.subarray(start, start + size));
        }
    }
    return out;
};

const magicOf = (bytes: Uint8Array): string => String.fromCharCode(...bytes.subarray(0, 8));

export const read = async (bytes: Uint8Array): Promise<Drawing> => {
    let files = new Map<string, Uint8Array>();
    if (magicOf(bytes) === CONTAINER) {
        files = filesOf(bytes);
    } else {
        // 里面的文件一般就叫「0」，但认内容不认名字。
        for (const entry of Object.values((await openZip(bytes)).files)) {
            const inner = entry.dir ? null : await unzip(entry, MAX_INNER);
            if (inner && magicOf(inner) === CONTAINER) {
                files = new Map([...files, ...filesOf(inner)]);
            }
        }
    }
    const find = (name: string): Uint8Array | undefined =>
        files.get(name) ?? [...files].find(([path]) => path.endsWith(`/${name}`))?.[1];

    // 自动保存的那份一般更新；手动存的图层更多时用手动的。
    let draft: Draft | null = null;
    for (const name of ['paint_as.dat', 'paint.dat']) {
        const data = find(name);
        try {
            const next = data ? draftOf(data) : null;
            const count = (d: Draft): number => d.pages.reduce((sum, page) => sum + page.length, 0);
            draft = next && (!draft || count(next) > count(draft)) ? next : draft;
        } catch {
            // 坏了一份还有另一份。
        }
    }
    need(draft);
    const {pages, background, p3} = draft;
    let {width, height} = draft;
    const pixelsOf = (id: string): Uint8Array | undefined => (id ? find(`layers/${id}`) : undefined);
    const headOf = (data: Uint8Array): DataView => {
        need(data.length >= 0x64 && data[0] === 0x68 && data[1] === 0x73 && data[2] === 0x6a && data[3] === 0);
        return new DataView(data.buffer, data.byteOffset, data.byteLength);
    };
    if (!width || !height) {
        const first = pages.flat().map(node => pixelsOf(node.id)).find(Boolean);
        need(first);
        const head = headOf(first);
        [width, height] = [head.getUint32(7), head.getUint32(11)];
    }
    checkCanvas(width, height);
    const intake = new Intake();
    let masks = 0;

    const surfaceOf = async (data: Uint8Array): Promise<Surface> => {
        const surface = new Surface(width, height);
        const edit = new SurfaceEdit(surface);
        await intake.guard(async () => {
            const view = headOf(data);
            const version = (data[4] << 16) | (data[5] << 8) | data[6];
            const tall = view.getUint32(11);
            need((version === 1 || version === 2) && view.getUint32(7) <= 100000 && tall <= 100000);
            // 几条加起来大约就是一张画布，外加边上的填充；多出太多的是坏文件。
            let budget = ((width + 2048) * (height + 2048) * 8) + (64 * 1024 * 1024);
            for (let at = 0x64; at + 24 <= data.length;) {
                const [size, packed, x, y, , h] = [0, 4, 8, 12, 16, 20].map(o => view.getUint32(at + o));
                if (!size || !packed) {
                    break;
                }
                budget -= size;
                need(budget >= 0 && size <= MAX_STRIP && h > 0 && h <= 100000 && at + 24 + packed <= data.length);
                const source = data.subarray(at + 24, at + 24 + packed);
                const raw = version === 2 ? zstd(source, size) : new Uint8Array(size);
                need(version === 2 || lz4(source, raw) === size);
                const w = raw.length / (h * 4);
                need(Number.isInteger(w));
                paste(edit, {x, y: tall - (y + h), width: w, height: h}, raw, true);
                at += 24 + packed;
                await intake.rest();
            }
        });
        edit.commit();
        return surface;
    };

    const load = async (list: readonly Node[], depth: number): Promise<Layer[]> => {
        const out: Layer[] = [];
        /** 往下第一个不剪贴的图层，剪贴认的就是它。 */
        let under = null as Node | null;
        for (const [i, node] of list.entries()) {
            intake.enter(depth);
            const clipped: boolean = (node.clip === 1 || node.clip === 2) && under?.clip === BASE && under.clipGroup === node.clipGroup;
            under = clipped ? under : node;
            const base = {
                name: cleanName(node.name, i + 1), visible: node.visible === true, locked: node.locked,
                opacity: Math.min(1, Math.max(0, node.opacity || 0)), clip: clipped
            };
            masks += node.masked ? 1 : 0;
            if (node.group) {
                const children = await load(node.children, depth + 1);
                const blend = node.blend === PASS ? passBlend(children, intake) : BLENDS[node.blend];
                intake.blend += blend ? 0 : 1;
                const group: GroupLayer = {...base, id: newLayerId(), kind: 'group', blend: blend ?? 'normal', children};
                out.push(group);
                continue;
            }
            const blend = BLENDS[node.blend];
            intake.blend += blend ? 0 : 1;
            // 没画过的图层没有像素文件。
            const data = pixelsOf(node.id);
            const surface = data ? await surfaceOf(data) : new Surface(width, height);
            await intake.settle(surface);
            out.push(paintLayer(base.name, surface, {
                ...base, blend: blend ?? (node.blend === GLOW ? 'add' : 'normal'), keepAlpha: node.keepAlpha
            }));
        }
        // 文件里最下面的图层在前。
        return out.reverse();
    };

    const frames: BitmapDoc[] = [];
    if (pages.length > MAX_FRAMES) {
        throw new Error(t('动画帧太多，最多 {n} 帧', {n: MAX_FRAMES}));
    }
    for (const page of pages) {
        intake.page();
        const layers = await load(page, 0);
        const colour = [16, 8, 0, 24].map(shift => Math.floor(background / (2 ** shift)) % 256) as [number, number, number, number];
        frames.push(docFrom(width, height, [...layers, ...(colour[3] ? [backgroundLayer(width, height, colour, true)] : [])]));
    }
    const several = frames.length > 1;
    const fps = 12;
    return {
        frames,
        durations: several ? frames.map(() => 1000 / fps) : [],
        clips: several ? [{name: t('动画'), fps, loop: 'loop', frames: frames.map((_, src) => ({src, d: 1}))}] : [],
        lost: [
            ...intake.lost(),
            ...(masks ? [t('{n} 个图层蒙版没有读取，被遮住的部分会露出来', {n: masks})] : []),
            ...(p3 ? [t('画布用的是 Display P3 色域，颜色可能略有差别')] : []),
            ...(several ? [t('{n} 页读成了 {n} 帧，每帧的时长没有读取，按每秒 {fps} 帧', {n: frames.length, fps})] : [])
        ]
    };
};
