import JSZip from 'jszip';
import {Blend} from '../../model/blend';
import {GroupLayer, Layer, newLayerId, paintLayer} from '../../model/doc';
import {Box, Surface, SurfaceEdit} from '../../model/surface';
import {Drawing} from './types';
import {
    Intake, backgroundLayer, checkCanvas, cleanName, copyLayer, docFrom, lz4Apple, lzo1x, need, openZip, passBlend, paste, unzip
} from './unpack';
import {t} from '@/i18n/core';

/**
 * Procreate 的 .procreate。
 *
 * 是个 zip：Document.archive 是 NSKeyedArchiver 的二进制 plist，记着图层树；每层一个文件夹，
 * 里面是 256 见方的块，行从下往上，RGBA 预乘，按存盘时的版本用 LZO 或 LZ4 压缩。
 *
 * 格式参考 procreate-format 的 docs/procreate.md（CC BY 4.0，https://creativecommons.org/licenses/by/4.0/），
 * 方向、混合模式的编号和行为对照了 Silicate（MIT，https://github.com/axaril/silicate）。
 */

const MAX_ARCHIVE = 64 * 1024 * 1024;

/* ------------------------------------------------------------------ plist */

class Uid {
    readonly at: number;
    constructor (at: number) {
        this.at = at;
    }
}
/** 容器只记下标，用到哪个才读哪个：坏文件里互相套着的引用不会让它转圈。 */
type Dict = Map<string, unknown>;

/** 二进制 plist，加上 NSKeyedArchiver 那层：值大多是指向 $objects 的编号。 */
class Archive {
    private readonly bytes: Uint8Array;
    private readonly view: DataView;
    private readonly width: number;
    private readonly table: number;
    private readonly count: number;
    private readonly refs: number;
    private readonly objects: readonly number[];
    private readonly seen = new Map<number, unknown>();

    constructor (bytes: Uint8Array) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        need(bytes.length > 40 && String.fromCharCode(...bytes.subarray(0, 6)) === 'bplist');
        const tail = bytes.length - 32;
        this.width = bytes[tail + 6];
        this.refs = bytes[tail + 7];
        this.count = this.int(tail + 8, 8);
        this.table = this.int(tail + 24, 8);
        need(this.width >= 1 && this.width <= 8 && this.refs >= 1 && this.refs <= 8);
        need(this.count <= bytes.length && this.table + (this.count * this.width) <= tail);
        const top = this.read(this.int(tail + 16, 8));
        need(top instanceof Map);
        const objects = this.read(top.get('$objects') as number);
        need(Array.isArray(objects));
        this.objects = objects as number[];
        const roots = this.read(top.get('$top') as number);
        need(roots instanceof Map);
        this.root = this.dict(this.read(roots.get('root') as number));
    }

    readonly root: Dict;

    private int (at: number, size: number): number {
        need(at >= 0 && at + size <= this.bytes.length);
        let value = 0;
        for (let i = 0; i < size; i++) {
            value = (value * 256) + this.bytes[at + i];
        }
        return value;
    }

    /** 读第 n 个对象。字典和数组里装的是别的对象的下标。 */
    private read (n: number): unknown {
        need(Number.isInteger(n) && n >= 0 && n < this.count);
        let at = this.int(this.table + (n * this.width), this.width);
        need(at < this.bytes.length);
        const kind = this.bytes[at] >> 4;
        let size = this.bytes[at++] & 15;
        if (kind === 0) {
            return size === 9 ? true : size === 8 ? false : null;
        }
        if (kind === 1) {
            const bytes = 1 << size;
            need(size <= 4 && at + bytes <= this.bytes.length);
            return bytes === 8 ? Number(this.view.getBigInt64(at)) : bytes > 8 ? this.int(at + 8, 8) : this.int(at, bytes);
        }
        if (kind === 2 || kind === 3) {
            need(at + (1 << size) <= this.bytes.length);
            return size === 2 ? this.view.getFloat32(at) : size === 3 ? this.view.getFloat64(at) : 0;
        }
        if (kind === 8) {
            return new Uid(this.int(at, size + 1));
        }
        if (size === 15) {
            const width = 1 << (this.int(at, 1) & 15);
            need(width <= 8);
            size = this.int(at + 1, width);
            at += 1 + width;
        }
        const slice = (length: number): Uint8Array => {
            need(at + length <= this.bytes.length);
            return this.bytes.subarray(at, at + length);
        };
        if (kind === 4) {
            return slice(size);
        }
        if (kind === 5) {
            return new TextDecoder().decode(slice(size));
        }
        if (kind === 6) {
            return new TextDecoder('utf-16be').decode(slice(size * 2));
        }
        const entries = kind === 13 ? size * 2 : size;
        need((kind === 10 || kind === 12 || kind === 13) && at + (entries * this.refs) <= this.bytes.length);
        const refs = Array.from({length: entries}, (_, i) => this.int(at + (i * this.refs), this.refs));
        return kind === 13 ? new Map(refs.slice(0, size).map((key, i) => [String(this.read(key)), refs[size + i]])) : refs;
    }

    private follow (value: unknown): unknown {
        if (!(value instanceof Uid)) {
            return value;
        }
        if (value.at === 0) {
            return null;
        }
        if (!this.seen.has(value.at)) {
            this.seen.set(value.at, this.read(this.objects[value.at]));
        }
        return this.seen.get(value.at);
    }

    private dict (value: unknown): Dict {
        const found = this.follow(value);
        need(found instanceof Map);
        return found as Dict;
    }

    get (owner: Dict, key: string): unknown {
        const ref = owner.get(key);
        return typeof ref === 'number' ? this.follow(this.read(ref)) : null;
    }

    child (owner: Dict, key: string): Dict | null {
        const value = this.get(owner, key);
        return value instanceof Map ? value : null;
    }

    number (owner: Dict, key: string): number | null {
        const value = this.get(owner, key);
        return typeof value === 'number' && Number.isFinite(value) ? value : null;
    }

    text (owner: Dict, key: string): string {
        const value = this.get(owner, key);
        const string = value instanceof Map ? this.get(value, 'NS.string') : value;
        return typeof string === 'string' ? string : '';
    }

    data (owner: Dict, key: string): Uint8Array | null {
        const value = this.get(owner, key);
        const bytes = value instanceof Map ? this.get(value, 'NS.data') : value;
        return bytes instanceof Uint8Array ? bytes : null;
    }

    list (owner: Dict, key: string): Dict[] | null {
        const array = this.child(owner, key);
        const refs = array && this.get(array, 'NS.objects');
        return Array.isArray(refs) ? refs.map(ref => this.dict(this.read(ref as number))) : null;
    }

    classOf (owner: Dict): string {
        const kind = this.child(owner, '$class');
        return kind ? this.text(kind, '$classname') : '';
    }
}

/* ------------------------------------------------------------------ 颜色 */

type Row = [number, number, number];
type Recolour = (pixels: Uint8ClampedArray) => void;

/** sRGB 的三原色和 Display P3 的一样都按 D50 记，差别只在这个矩阵。这里是 XYZ（D50）→ 线性 sRGB。 */
const TO_SRGB: Row[] = [
    [3.1338561, -1.6168667, -0.4906146], [-0.9787684, 1.9161415, 0.0334540], [0.0719453, -0.2289914, 1.4052427]
];

const curveOf = (view: DataView, at: number): ((x: number) => number) => {
    const kind = view.getUint32(at);
    if (kind === 0x63757276) {
        const count = view.getUint32(at + 8);
        if (count === 0) {
            return x => x;
        }
        if (count === 1) {
            const gamma = view.getUint16(at + 12) / 256;
            return x => x ** gamma;
        }
        need(at + 12 + (count * 2) <= view.byteLength);
        return x => {
            const k = x * (count - 1);
            const low = Math.min(count - 2, Math.floor(k));
            const from = view.getUint16(at + 12 + (low * 2));
            return (from + ((view.getUint16(at + 14 + (low * 2)) - from) * (k - low))) / 65535;
        };
    }
    need(kind === 0x70617261);
    const type = view.getUint16(at + 8);
    need(type <= 4);
    const p = Array.from({length: [1, 3, 4, 5, 7][type]}, (_, i) => view.getInt32(at + 12 + (i * 4)) / 65536);
    const [g, a = 1, b = 0, c = 0, d = type ? -b / a : 0, e = 0, f = 0] = p;
    return x => {
        if (type === 1 || type === 2) {
            return (x >= -b / a ? ((a * x) + b) ** g : 0) + (type === 2 ? c : 0);
        }
        return x >= d ? (((a * x) + b) ** g) + e : (c * x) + f;
    };
};

/**
 * iPad 上新建的画布默认是 Display P3。造型是 sRGB 的，数值原样搬过来颜色会发灰，所以照文件里的 ICC 换算。
 * 本来就是 sRGB、或者读不懂的，返回 null。
 */
const recolourOf = (icc: Uint8Array | null): Recolour | null => {
    if (!icc || icc.length < 132) {
        return null;
    }
    try {
        const view = new DataView(icc.buffer, icc.byteOffset, icc.byteLength);
        const tags = new Map<number, number>();
        for (let i = 0, n = Math.min(100, view.getUint32(128)); i < n; i++) {
            tags.set(view.getUint32(132 + (i * 12)), view.getUint32(136 + (i * 12)));
        }
        const at = (tag: string): number => {
            const found = tags.get([...tag].reduce((sum, c) => (sum * 256) + c.charCodeAt(0), 0));
            need(found);
            return found;
        };
        const columns = ['rXYZ', 'gXYZ', 'bXYZ'].map(tag => [8, 12, 16].map(o => view.getInt32(at(tag) + o) / 65536));
        const m = TO_SRGB.map(row => columns.map(c => (row[0] * c[0]) + (row[1] * c[1]) + (row[2] * c[2])));
        const curves = ['rTRC', 'gTRC', 'bTRC'].map(tag => {
            const curve = curveOf(view, at(tag));
            return Float64Array.from({length: 256}, (_, i) => curve(i / 255));
        });
        const srgb = (i: number): number => (i <= 0.04045 ? i / 12.92 : ((i + 0.055) / 1.055) ** 2.4);
        const same = m.every((row, y) => row.every((v, x) => Math.abs(v - (x === y ? 1 : 0)) < 0.01)) &&
            curves.every(curve => curve.every((v, i) => Math.abs(v - srgb(i / 255)) < 0.01));
        if (same || !m.flat().every(Number.isFinite)) {
            return null;
        }
        // 每一行加起来调成正好 1，灰色才不会偏。
        const [r, g, b] = m.map(row => row.map(v => v / (row[0] + row[1] + row[2])));
        const back = Uint8Array.from({length: 4096}, (_, i) => {
            const x = i / 4095;
            return Math.round(255 * (x <= 0.0031308 ? x * 12.92 : (1.055 * (x ** (1 / 2.4))) - 0.055));
        });
        const [cr, cg, cb] = curves;
        const put = (v: number): number => back[v <= 0 ? 0 : v >= 1 ? 4095 : Math.round(v * 4095)];
        return pixels => {
            for (let p = 0; p < pixels.length; p += 4) {
                if (!pixels[p + 3]) {
                    continue;
                }
                const [x, y, z] = [cr[pixels[p]], cg[pixels[p + 1]], cb[pixels[p + 2]]];
                pixels[p] = put((r[0] * x) + (r[1] * y) + (r[2] * z));
                pixels[p + 1] = put((g[0] * x) + (g[1] * y) + (g[2] * z));
                pixels[p + 2] = put((b[0] * x) + (b[1] * y) + (b[2] * z));
            }
        };
    } catch {
        return null;
    }
};

/* ------------------------------------------------------------------ 图层 */

/** 18 没人见过。19 在 5.4 以前叫变暗，之后叫 Shade，最接近的还是变暗。 */
const BLENDS: (Blend | undefined)[] = [
    'normal', 'multiply', 'screen', 'add', 'lighten', 'exclusion', 'difference', 'subtract', 'linearBurn', 'dodge', 'burn', 'overlay',
    'hard', 'colour', 'luminosity', 'hue', 'saturation', 'soft', undefined, 'darken', 'hardMix', 'vivid', 'linear', 'pin', 'lighter',
    'darker', 'divide'
];

interface Chunk {
    column: number;
    row: number;
    entry: JSZip.JSZipObject;
}

const chunksOf = (zip: JSZip): Map<string, Chunk[]> => {
    const out = new Map<string, Chunk[]>();
    zip.forEach((path, entry) => {
        const found = /(?:^|\/)([^/]+)\/(\d{1,5})~(\d{1,5})\.(?:chunk|lz4)$/.exec(path);
        if (found) {
            const list = out.get(found[1]) ?? [];
            list.push({column: Number(found[2]), row: Number(found[3]), entry});
            out.set(found[1], list);
        }
    });
    return out;
};

/** 文件里的坐标（行从下往上、没转过）→ 画布坐标。 */
interface Placing {
    width: number;
    height: number;
    at (x: number, y: number): [number, number];
}

const placingOf = (w: number, h: number, orientation: number, flipX: boolean, flipY: boolean): Placing => {
    const turned = orientation === 3 || orientation === 4;
    return {
        width: turned ? h : w,
        height: turned ? w : h,
        at: (sx, sy) => {
            const x = flipX ? w - 1 - sx : sx;
            const y = flipY ? sy : h - 1 - sy;
            return orientation === 2 ? [w - 1 - x, h - 1 - y] : orientation === 3 ? [y, w - 1 - x] :
                orientation === 4 ? [h - 1 - y, x] : [x, y];
        }
    };
};

export const read = async (bytes: Uint8Array): Promise<Drawing> => {
    const zip = await openZip(bytes);
    const entry = zip.file('Document.archive');
    need(entry);
    const plist = new Archive(await unzip(entry, MAX_ARCHIVE));
    const {root} = plist;
    const flag = (owner: Dict, key: string): boolean => plist.get(owner, key) === true;

    const size = /^\{\s*(\d+)(?:\.\d+)?\s*,\s*(\d+)(?:\.\d+)?\s*\}$/.exec(plist.text(root, 'size'));
    need(size);
    const [w, h] = [Number(size[1]), Number(size[2])];
    checkCanvas(w, h);
    const side = plist.number(root, 'tileSize') ?? 256;
    need(Number.isInteger(side) && side >= 16 && side <= 4096);
    const placing = placingOf(w, h, plist.number(root, 'orientation') ?? 1, flag(root, 'flippedHorizontally'), flag(root, 'flippedVertically'));
    const {width, height} = placing;
    const profile = plist.child(root, 'colorProfile');
    const recolour = recolourOf(profile && plist.data(profile, 'SiColorProfileArchiveICCDataKey'));
    const chunks = chunksOf(zip);
    const intake = new Intake();
    let blank = 0;
    let mixed = false;

    /** 一层的像素，或者它的蒙版（每像素一个字节，255 是露出；没存的块也是露出）。 */
    const surfaceOf = async (uuid: string, mask: boolean): Promise<Surface> => {
        const surface = new Surface(width, height);
        const edit = new SurfaceEdit(surface);
        const channels = mask ? 1 : 4;
        const done = new Set<number>();
        await intake.guard(async () => {
            for (const {column, row, entry: file} of chunks.get(uuid) ?? []) {
                const [left, bottom] = [column * side, row * side];
                const [cw, ch] = [Math.min(side, w - left), Math.min(side, h - bottom)];
                if (cw <= 0 || ch <= 0 || done.has((row * 100000) + column)) {
                    continue;
                }
                done.add((row * 100000) + column);
                await intake.guard(async () => {
                    const length = cw * ch * channels;
                    const packed = await unzip(file, (length * 2) + 4096);
                    const raw = file.name.endsWith('.lz4') ? lz4Apple(packed, length) : lzo1x(packed, length);
                    const [x0, y0] = placing.at(left, bottom);
                    const [x1, y1] = placing.at(left + cw - 1, bottom + ch - 1);
                    const box: Box = {
                        x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0) + 1, height: Math.abs(y1 - y0) + 1
                    };
                    const out = new Uint8ClampedArray(cw * ch * 4);
                    const offset = (sx: number, sy: number): number => {
                        const [x, y] = placing.at(left + sx, bottom + sy);
                        return (((y - box.y) * box.width) + x - box.x) * 4;
                    };
                    const start = offset(0, 0);
                    const [dx, dy] = [offset(Math.min(1, cw - 1), 0) - start, offset(0, Math.min(1, ch - 1)) - start];
                    for (let y = 0, from = 0; y < ch; y++) {
                        for (let x = 0, to = start + (y * dy); x < cw; x++, from += channels, to += dx) {
                            if (mask) {
                                out[to + 3] = 255 - raw[from];
                                continue;
                            }
                            const a = raw[from + 3];
                            if (a) {
                                const k = 255 / a;
                                out[to] = raw[from] * k;
                                out[to + 1] = raw[from + 1] * k;
                                out[to + 2] = raw[from + 2] * k;
                                out[to + 3] = a;
                            }
                        }
                    }
                    if (!mask) {
                        recolour?.(out);
                    }
                    paste(edit, box, out);
                });
                await intake.rest();
            }
        });
        edit.commit();
        return surface;
    };

    const opacityOf = (owner: Dict): number => Math.min(1, Math.max(0, plist.number(owner, 'opacity') ?? 1));
    const blendOf = (layer: Dict): Blend => {
        const codes = ['extendedBlend2', 'extendedBlend', 'blend'].map(key => plist.number(layer, key)).filter(n => n !== null);
        const known = codes.map(code => BLENDS[code]).find(Boolean);
        // 色相、饱和度的算法和通行的不一样；半透明的「添加」是先乘不透明度再相加，亮处更亮。对着文件里自存的合成图量过。
        // 19 在底下是空的地方不画，这里会画出来。
        const near = known === 'hue' || known === 'saturation' || known === 'darken' || (known === 'add' && opacityOf(layer) < 1);
        intake.blend += (codes.length && !BLENDS[codes[0]]) || near ? 1 : 0;
        mixed ||= known !== undefined && known !== 'normal';
        return known ?? 'normal';
    };

    const load = async (item: Dict, depth: number, index: number): Promise<Layer> => {
        intake.enter(depth);
        const name = cleanName(plist.text(item, 'name'), index + 1);
        if (plist.classOf(item) === 'SilicaGroup') {
            const children: Layer[] = [];
            for (const [i, child] of (plist.list(item, 'children') ?? []).entries()) {
                children.push(await load(child, depth + 1, i));
            }
            const group: GroupLayer = {
                id: newLayerId(), kind: 'group', name, visible: !flag(item, 'isHidden'), locked: flag(item, 'isLocked'),
                opacity: opacityOf(item), blend: passBlend(children, intake), clip: flag(item, 'isClipped'), children
            };
            return group;
        }
        const uuid = plist.text(item, 'UUID');
        const masking = plist.child(item, 'mask');
        const maskId = masking ? plist.text(masking, 'UUID') : '';
        const surface = await surfaceOf(uuid, false);
        const mask = masking && chunks.has(maskId) ? await surfaceOf(maskId, true) : undefined;
        if (plist.get(item, 'text')) {
            intake.text += surface.tiles.size ? 1 : 0;
            blank += surface.tiles.size ? 0 : 1;
        }
        await intake.settle(surface, mask);
        return paintLayer(name, surface, {
            visible: !flag(item, 'hidden'), locked: flag(item, 'locked'), opacity: opacityOf(item), blend: blendOf(item),
            clip: flag(item, 'clipped'), keepAlpha: flag(item, 'preserve'),
            ...(mask ? {mask, ...(masking && flag(masking, 'hidden') ? {maskOff: true} : {})} : {})
        });
    };

    const items = plist.list(root, 'unwrappedLayers') ?? plist.list(root, 'layers');
    need(items);
    const layers: Layer[] = [];
    for (const [i, item] of items.entries()) {
        layers.push(await load(item, 0, i));
    }

    const floor: Layer[] = [];
    const colour = plist.data(root, 'backgroundColor');
    if (!flag(root, 'backgroundHidden') && colour && colour.length >= 16) {
        const view = new DataView(colour.buffer, colour.byteOffset, 16);
        const pixel = Uint8ClampedArray.from([0, 4, 8, 12], o => view.getFloat32(o, true) * 255);
        recolour?.(pixel);
        floor.push(backgroundLayer(width, height, [pixel[0], pixel[1], pixel[2], 255], true));
    }
    const lost = (): string[] => [
        ...intake.lost(), ...(blank ? [t('{n} 个图层没有存像素，读出来是空的', {n: blank})] : []),
        // 单个图层换算得准，叠起来不一样：混合的公式不是线性的，在哪个色域里算结果不同。
        ...(recolour && mixed ? [t('颜色从 Display P3 换算成了 sRGB，用了混合模式的地方会略有差别')] : [])
    ];

    /**
     * 动画辅助：最外面一层里每一项（图层或组）是一帧，最下面的是第一帧；
     * 最上面、最下面的可以各设一项当前景、背景，每帧都有。停留的格数记在各项上。
     */
    const animation = plist.child(root, 'animation');
    const animated = animation && (flag(animation, 'enabled') || (plist.number(animation, 'animationMode') ?? 0) > 0);
    if (animated) {
        const front = flag(root, 'isFirstItemAnimationForeground') ? 1 : 0;
        const behind = flag(root, 'isLastItemAnimationBackground') ? 1 : 0;
        const cels = layers.map((layer, i) => ({layer, held: Math.max(0, plist.number(items[i], 'animationHeldLength') ?? 0)}))
            .slice(front, layers.length - behind).filter(({layer}) => layer.visible).reverse();
        if (cels.length > 1) {
            const fps = Math.min(60, Math.max(1, plist.number(animation, 'frameRate') ?? 15));
            const holds = cels.map(({held}) => 1 + Math.min(1000, Math.round(held)));
            return {
                frames: cels.map(({layer}, i) => docFrom(width, height, [
                    ...layers.slice(0, front), layer, ...layers.slice(layers.length - behind), ...floor
                ].map(l => (i ? copyLayer(l) : l)))),
                durations: holds.map(d => d * 1000 / fps),
                clips: [{name: cleanName(plist.text(root, 'name'), 1), fps, loop: 'loop', frames: holds.map((d, src) => ({src, d}))}],
                lost: lost()
            };
        }
    }
    return {frames: [docFrom(width, height, [...layers, ...floor])], durations: [], clips: [], lost: lost()};
};
