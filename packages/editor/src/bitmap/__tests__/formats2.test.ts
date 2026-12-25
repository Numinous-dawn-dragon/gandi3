// @i18n-ignore-file
/** 画世界 Pro、Procreate、Clip Studio Paint 三种只读格式。文件都是这里现造的，真实样本不进仓库。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {constants, deflateSync, zstdCompressSync} from 'node:zlib';
import JSZip from 'jszip';
import {read as readClip} from '../io/formats/clip';
import {read as readHsj} from '../io/formats/hsj';
import {read as readProcreate} from '../io/formats/procreate';
import {inflate, lz4, lz4Apple, lzo1x, zstd} from '../io/formats/unpack';
import {BitmapDoc, GroupLayer, Layer, PaintLayer, flattenDoc} from '../model/doc';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const cat = (...parts: (Uint8Array | number[])[]): Uint8Array => new Uint8Array(Buffer.concat(parts.map(p => Buffer.from(p))));
const be = (value: number, size = 4): number[] => Array.from({length: size}, (_, i) => Math.floor(value / (2 ** (8 * (size - 1 - i)))) & 255);
const le = (value: number, size = 4): number[] => be(value, size).reverse();
const at = (doc: BitmapDoc, x: number, y: number): number[] => [...flattenDoc(doc, {x, y, width: 1, height: 1})];
const own = (layer: Layer, x: number, y: number): number[] => [...(layer as PaintLayer).surface.read({x, y, width: 1, height: 1})];

/** 有重复也有零散的内容，压缩时各种写法都用得到。 */
const story = (length: number): Uint8Array => {
    const out: number[] = [];
    for (let seed = 7; out.length < length;) {
        seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
        const r = seed >> 16;
        if (r % 5 === 0 && out.length > 50) {
            const from = out.length - 1 - (r % 40);
            for (let i = 0; i < 3 + (r % 23); i++) {
                out.push(out[from + i]);
            }
        } else {
            out.push(97 + Math.min(r % 26, (r >> 5) % 26));
        }
    }
    return Uint8Array.from(out.slice(0, length));
};

/** 全是字面字节的 LZ4、LZO：够装下测试里的像素。 */
const lz4Plain = (raw: Uint8Array): Uint8Array => {
    assert.ok(raw.length >= 15);
    const rest = raw.length - 15;
    return cat([0xf0], new Uint8Array(Math.floor(rest / 255)).fill(255), [rest % 255], raw);
};
const lzoPlain = (raw: Uint8Array): Uint8Array => {
    assert.ok(raw.length > 18);
    const rest = raw.length - 18;
    const zeros = Math.ceil(rest / 255) - 1;
    return cat([0], new Uint8Array(zeros), [rest - (zeros * 255)], raw, [0x11, 0, 0]);
};

const unpacking = async (): Promise<void> => {
    for (const length of [0, 1, 100, 6000, 300000]) {
        const raw = story(length);
        for (const level of [-5, 1, 6, 19]) {
            const packed = new Uint8Array(zstdCompressSync(raw, {params: {
                [constants.ZSTD_c_compressionLevel]: level, [constants.ZSTD_c_contentSizeFlag]: level % 2, [constants.ZSTD_c_checksumFlag]: 1
            }}));
            assert.ok(Buffer.compare(zstd(packed, length), raw) === 0, `${length} ${level}`);
            if (length > 100) {
                assert.throws(() => zstd(packed, length - 1), {name: 'Bad'});
                assert.throws(() => zstd(packed.subarray(0, packed.length >> 1), length), {name: 'Bad'});
            }
        }
    }
    const zeros = new Uint8Array(200000);
    assert.deepEqual(zstd(new Uint8Array(zstdCompressSync(zeros)), 200000), zeros);

    // abc 加 9 个重复，再接 5 个字面
    const small = Uint8Array.from([0x35, 97, 98, 99, 3, 0, 0x50, 1, 2, 3, 4, 5]);
    const out = new Uint8Array(17);
    assert.equal(lz4(small, out), 17);
    assert.deepEqual(out, cat(text('abcabcabcabc'), [1, 2, 3, 4, 5]));
    assert.throws(() => lz4(small, new Uint8Array(16)), {name: 'Bad'});
    assert.throws(() => lz4(Uint8Array.from([0x10, 97, 9, 0]), new Uint8Array(99)), {name: 'Bad'});
    // 第二块引用第一块的内容；中间夹一块原样的，两种头都认
    const second = Uint8Array.from([0x02, 17, 0, 0x50, 9, 9, 9, 9, 9]);
    for (const head of [[...le(3)], [...le(3), ...le(3)]]) {
        const framed = cat(text('bv41'), le(17), le(small.length), small, text('bv41'), le(11), le(second.length), second,
            text('bv4-'), head, [7, 7, 7], text('bv4$'));
        assert.deepEqual(lz4Apple(framed, 31), cat(out, text('abcabc'), [9, 9, 9, 9, 9], [7, 7, 7]));
        assert.throws(() => lz4Apple(framed, 30), {name: 'Bad'});
    }

    // 每种指令一条：开头 4 个字面；近处抄 3 个带 1 个字面；state 1 时抄 2 个；32 段抄 5 个；16 段收尾
    const lzo = Uint8Array.from([21, 1, 2, 3, 4, 0x40 | (3 << 2) | 1, 0, 50, 0 | (0 << 2) | 2, 1, 60, 61, 0x20 | 3, 7 << 2, 0, 0x11, 0, 0]);
    assert.deepEqual([...lzo1x(lzo, 17)], [1, 2, 3, 4, 1, 2, 3, 50, 4, 1, 60, 61, 1, 2, 3, 50, 4]);
    assert.throws(() => lzo1x(lzo, 16), {name: 'Bad'});
    assert.throws(() => lzo1x(lzo.subarray(0, 12), 17), {name: 'Bad'});
    const raw = story(5000);
    assert.deepEqual(lzo1x(lzoPlain(raw), 5000), raw);
    await assert.rejects(inflate(new Uint8Array(deflateSync(raw)), 4999), {name: 'Bad'});
    console.log('通过  Zstd、LZ4、LZO 解出来和原来一样，截断的、超长的都抛错');
};

/* ------------------------------------------------------------------ 画世界 */

const varint = (n: number): number[] => (n > 127 ? [(n % 128) | 128, ...varint(Math.floor(n / 128))] : [n]);
const num = (field: number, value: number): number[] => (value ? [...varint(field * 8), ...varint(value)] : []);
const blob = (field: number, value: Uint8Array): Uint8Array => cat(varint((field * 8) + 2), varint(value.length), value);
interface HsjLayer {id: string; name?: Uint8Array; opacity?: number; visible?: number; blend?: number; clip?: number; children?: Uint8Array[]}
const hsjLayer = ({id, name, opacity = 1, visible = 1, blend = 0, clip = 0, children}: HsjLayer): Uint8Array => cat(
    blob(1, text(id)), [21, ...new Uint8Array(new Float32Array([opacity]).buffer)], num(4, visible), num(5, blend), name ? blob(8, name) : [],
    num(9, clip), num(10, clip ? 3 : 0), num(13, children ? 1 : 0), ...(children ?? []).map(c => blob(14, c))
);
const draw = (w: number, h: number, background: number, pages: Uint8Array[][]): Uint8Array => cat(
    num(3, background), num(5, w), num(6, h),
    ...pages.map((page, i) => blob(20, cat(blob(1, text(String(i))), blob(2, cat(...page.map(l => blob(1, l)))))))
);
/** 一条从 (x, 上边 top) 起的像素，rows 从上往下。 */
const strips = (w: number, h: number, version: number, list: {x: number; top: number; rows: number[][][]}[]): Uint8Array => cat(
    text('hsj\0'), be(version, 3), be(w), be(h), new Uint8Array(0x64 - 15),
    ...list.map(({x, top, rows}) => {
        const raw = Uint8Array.from([...rows].reverse().flat(2));
        const packed = version === 1 ? lz4Plain(raw) : new Uint8Array(zstdCompressSync(raw));
        return cat(be(raw.length), be(packed.length), be(x), be(h - top - rows.length), be(rows[0].length), be(rows.length), packed);
    })
);
const hsjFile = async (files: Record<string, Uint8Array>): Promise<Uint8Array> => {
    let offset = 200;
    const index = Object.entries(files).map(([name, data]) => {
        offset += data.length;
        return blob(12, cat(blob(1, text(`/${name}`)), num(2, offset - data.length), num(3, data.length)));
    });
    const foot = cat(...index);
    const inner = cat(text('8E9E23DF'), be(41), be(offset + foot.length, 8), be(offset, 8), be(foot.length, 8), new Uint8Array(164),
        ...Object.values(files), foot);
    return new JSZip().file('0', inner).generateAsync({type: 'uint8array'});
};

const hsj = async (): Promise<void> => {
    const [red, green, half] = [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 128]];
    const picture = (version: number): Uint8Array => strips(300, 280, version, [
        // 上面一行红、下面一行绿，跨过 256 的块边
        {x: 254, top: 255, rows: [[red, red, red, red], [green, green, green, green]]},
        {x: 0, top: 0, rows: [[half, half, half, half]]}
    ]);
    for (const version of [1, 2]) {
        const page = [
            hsjLayer({id: 'a', name: Uint8Array.from([0xc8, 0xcb, 0xce, 0xef]), clip: 3}),
            hsjLayer({id: 'b', name: text('阴影'), opacity: 0.5, blend: 1, clip: 1}),
            hsjLayer({id: 'g', name: text('组'), blend: 28, children: [hsjLayer({id: 'c', visible: 0}), hsjLayer({id: 'd', blend: 27})]})
        ];
        const {frames: [doc], lost, durations} = await readHsj(await hsjFile({
            'paint.dat': draw(300, 280, 0xff102030, [page]), 'layers/a': picture(version), 'layers/b': picture(version), 'layers/d': picture(version)
        }));
        assert.deepEqual([doc.width, doc.height, doc.cell, durations.length], [300, 280, 1, 0]);
        assert.deepEqual(doc.layers.map(l => [l.name, l.blend, l.clip, l.opacity]),
            [['组', 'add', false, 1], ['阴影', 'multiply', true, 0.5], ['人物', 'normal', false, 1], ['背景', 'normal', false, 1]]);
        const [group, , man, floor] = doc.layers;
        assert.deepEqual((group as GroupLayer).children.map(l => [l.name, l.visible]), [['图层 2', true], ['图层 1', false]]);
        assert.deepEqual([[254, 255], [257, 255], [255, 256], [0, 0], [4, 0], [253, 255]].map(([x, y]) => own(man, x, y)),
            [red, red, green, half, [0, 0, 0, 0], [0, 0, 0, 0]]);
        assert.deepEqual(own(floor, 299, 279), [16, 32, 48, 255]);
        assert.deepEqual(lost, ['1 个图层的混合模式换成了相近的']);
    }
    const pages = [[hsjLayer({id: 'a'})], [hsjLayer({id: 'b'})]];
    const drawing = await readHsj(await hsjFile({'paint_as.dat': draw(300, 280, 0, pages), 'layers/b': picture(2)}));
    assert.deepEqual([drawing.frames.length, drawing.durations.length, drawing.clips[0].frames.length], [2, 2, 2]);
    assert.deepEqual([at(drawing.frames[0], 254, 255), at(drawing.frames[1], 254, 255)], [[0, 0, 0, 0], red]);

    // 一层坏了只空那一层；画布大得离谱、目录越界就整个不读
    const broken = await readHsj(await hsjFile({'paint.dat': draw(300, 280, 0, [pages[0]]), 'layers/a': picture(2).fill(1, 140, 150)}));
    assert.deepEqual(broken.lost, ['1 个图层的数据已损坏，缺失的部分留空']);
    await assert.rejects(readHsj(await hsjFile({'paint.dat': draw(90000, 10, 0, pages)})), /画布太大/);
    await assert.rejects(readHsj(await hsjFile({'paint.dat': draw(300, 280, 0, [Array(600).fill(pages[0][0])])})), /图层太多/);
    await assert.rejects(readHsj(text('不是文件')), {name: 'Bad'});
    console.log('通过  画世界：图层、组、剪贴、GBK 名字、背景色、多页，像素位置和上下方向对');
};

/* ------------------------------------------------------------------ Procreate */

class Ref {
    readonly n: number;
    constructor (n: number) {
        this.n = n;
    }
}
/** 二进制 plist，只写用得到的几种值。 */
const plist = (root: unknown): Uint8Array => {
    const items: Uint8Array[] = [];
    const head = (kind: number, size: number): number[] => (size < 15 ? [(kind << 4) | size] : [(kind << 4) | 15, 0x11, ...be(size, 2)]);
    const add = (value: unknown): number => {
        const n = items.push(new Uint8Array(0)) - 1;
        if (value === null || typeof value === 'boolean') {
            items[n] = Uint8Array.from([value === null ? 0 : value ? 9 : 8]);
        } else if (value instanceof Ref) {
            items[n] = Uint8Array.from([0x81, ...be(value.n, 2)]);
        } else if (typeof value === 'number') {
            const bytes = Buffer.alloc(8);
            bytes.writeDoubleBE(value);
            items[n] = Number.isInteger(value) ? Uint8Array.from([0x12, ...be(value)]) : cat([0x23], bytes);
        } else if (typeof value === 'string') {
            const wide = [...value].flatMap(c => be(c.charCodeAt(0), 2));
            items[n] = cat(head(6, value.length), wide);
        } else if (value instanceof Uint8Array) {
            items[n] = cat(head(4, value.length), value);
        } else if (Array.isArray(value)) {
            items[n] = cat(head(10, value.length), ...value.map(v => be(add(v), 2)));
        } else {
            const entries = Object.entries(value as object);
            const keys = entries.flatMap(([key]) => be(add(key), 2));
            items[n] = cat(head(13, entries.length), keys, entries.flatMap(([, v]) => be(add(v), 2)));
        }
        return n;
    };
    add(root);
    let offset = 8;
    const table = items.flatMap(item => {
        offset += item.length;
        return be(offset - item.length);
    });
    return cat(text('bplist00'), ...items, table, [0, 0, 0, 0, 0, 0, 4, 2], be(items.length, 8), be(0, 8), be(offset, 8));
};
/** NSKeyedArchiver：对象各占一格，互相用编号指着。 */
const archive = (root: Record<string, unknown>): Uint8Array => {
    const objects: unknown[] = ['$null'];
    const put = (value: unknown): unknown => {
        if (value === null) {
            return new Ref(0);
        }
        if (typeof value === 'string' || value instanceof Uint8Array) {
            return new Ref(objects.push(value) - 1);
        }
        if (typeof value !== 'object') {
            return value;
        }
        const n = objects.push(null) - 1;
        const {kind = 'NSArray', ...rest} = Array.isArray(value) ? {} as Record<string, unknown> : value as Record<string, unknown>;
        objects[n] = {
            ...(Array.isArray(value) ? {'NS.objects': value.map(put)} : Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, put(v)]))),
            $class: new Ref(objects.push({$classname: kind}) - 1)
        };
        return new Ref(n);
    };
    const top = put(root);
    return plist({$archiver: 'NSKeyedArchiver', $version: 100000, $top: {root: top}, $objects: objects});
};

type Paint = (x: number, y: number) => number[];
/** 一层的块：行从下往上。奇数列用 LZ4，偶数列用 LZO。 */
const tilesOf = (zip: JSZip, uuid: string, w: number, h: number, paint: Paint): void => {
    for (let row = 0; row * 256 < h; row++) {
        for (let column = 0; column * 256 < w; column++) {
            const raw: number[] = [];
            for (let y = row * 256; y < Math.min(h, (row + 1) * 256); y++) {
                for (let x = column * 256; x < Math.min(w, (column + 1) * 256); x++) {
                    raw.push(...paint(x, h - 1 - y));
                }
            }
            const bytes = Uint8Array.from(raw);
            const packed = lz4Plain(bytes);
            zip.file(`${uuid}/${column}~${row}.${column % 2 ? 'lz4' : 'chunk'}`,
                column % 2 ? cat(text('bv41'), le(bytes.length), le(packed.length), packed, text('bv4$')) : lzoPlain(bytes));
        }
    }
};

const procreate = async (): Promise<void> => {
    const [w, h] = [300, 280];
    const layer = (UUID: string, name: string, over: object = {}): object =>
        ({kind: 'SilicaLayer', UUID, name, opacity: 1, hidden: false, blend: 0, extendedBlend: 0, ...over});
    const file = async (over: object, orientation = 1): Promise<Uint8Array> => {
        const zip = new JSZip();
        // 左上角 (0, 0) 红色半透明，(1, 0) 起一行绿，预乘着存
        const marks: Paint = (x, y) => (y === 0 ? x === 0 ? [128, 0, 0, 128] : [0, 255, 0, 255] : [0, 0, 0, 0]);
        ['A', 'B', 'C', 'D'].forEach(id => tilesOf(zip, id, w, h, marks));
        tilesOf(zip, 'M', w, h, x => [x === 5 ? 0 : 255]);
        zip.file('Document.archive', archive({
            kind: 'SilicaDocument', size: `{${w}, ${h}}`, tileSize: 256, orientation, backgroundHidden: false,
            backgroundColor: new Uint8Array(new Float32Array([1, 0.5, 0, 1]).buffer),
            unwrappedLayers: [
                layer('A', '线稿', {mask: layer('M', '蒙版', {type: 3}), extendedBlend: 26, preserve: true}),
                {kind: 'SilicaGroup', name: '一组', opacity: 0.5, isHidden: false, children: [
                    layer('B', '乘', {blend: 1, extendedBlend: 1, clipped: true}), layer('C', '', {locked: true})
                ]},
                layer('D', '藏', {hidden: true, opacity: 0.25, blend: 3, extendedBlend: 3})
            ],
            ...over
        }));
        return zip.generateAsync({type: 'uint8array'});
    };
    const {frames: [doc], lost} = await readProcreate(await file({}));
    assert.deepEqual(doc.layers.map(l => [l.name, l.blend, l.opacity, l.visible]),
        [['线稿', 'divide', 1, true], ['一组', 'normal', 0.5, true], ['藏', 'add', 0.25, false], ['背景', 'normal', 1, true]]);
    const [line, group, , floor] = doc.layers;
    assert.deepEqual((group as GroupLayer).children.map(l => [l.name, l.clip, l.locked, l.blend]), [['乘', true, false, 'multiply'], ['图层 2', false, true, 'normal']]);
    assert.equal((line as PaintLayer).keepAlpha, true);
    assert.deepEqual([[0, 0], [1, 0], [299, 0], [0, 1]].map(([x, y]) => own(line, x, y)), [[255, 0, 0, 128], [0, 255, 0, 255], [0, 255, 0, 255], [0, 0, 0, 0]]);
    assert.deepEqual([4, 5, 6].map(x => line.mask?.read({x, y: 9, width: 1, height: 1})[3]), [0, 255, 0]);
    assert.deepEqual(own(floor, 0, 279), [255, 128, 0, 255]);
    assert.deepEqual(lost, ['1 个图层的混合模式换成了相近的']);

    // 红点原来在左上角：转 180 度到右下，转 270 度到左下，转 90 度到右上；横翻到右上
    for (const [orientation, over, x, y] of [[2, {}, 299, 279], [3, {}, 0, 299], [4, {}, 279, 0], [1, {flippedHorizontally: true}, 299, 0]] as const) {
        const {frames: [turned]} = await readProcreate(await file(over, orientation));
        assert.deepEqual([turned.width, turned.height], orientation > 2 ? [h, w] : [w, h]);
        assert.deepEqual(own(turned.layers[0], x, y), [255, 0, 0, 128], String(orientation));
    }

    const cels = await readProcreate(await file({
        animation: {kind: 'ValkyrieDocumentAnimation', animationMode: 1, frameRate: 10}, isLastItemAnimationBackground: true, name: '走路',
        unwrappedLayers: [layer('A', '二', {animationHeldLength: 2}), layer('B', '一'), layer('C', '底')]
    }));
    assert.deepEqual(cels.frames.map(f => f.layers.map(l => l.name)), [['一', '底', '背景'], ['二', '底', '背景']]);
    assert.deepEqual([cels.durations, cels.clips], [[100, 300], [{name: '走路', fps: 10, loop: 'loop', frames: [{src: 0, d: 1}, {src: 1, d: 3}]}]]);
    assert.notEqual((cels.frames[0].layers[1] as PaintLayer).surface, (cels.frames[1].layers[1] as PaintLayer).surface);

    await assert.rejects(readProcreate(await file({size: '{90000, 90000}'})), /画布太大/);
    await assert.rejects(readProcreate(await new JSZip().file('x', 'y').generateAsync({type: 'uint8array'})), {name: 'Bad'});
    console.log('通过  Procreate：图层树、蒙版、预乘、LZO 和 LZ4、四个方向、动画辅助');
};

/* ------------------------------------------------------------------ Clip Studio Paint */

const utf16 = (s: string): number[] => [...be(s.length), ...[...s].flatMap(c => be(c.charCodeAt(0), 2))];
const attribute = (w: number, h: number, mask: boolean, blank: number): Uint8Array => {
    const parameter = [...utf16('Parameter'), ...[
        w, h, Math.ceil(w / 256), Math.ceil(h / 256), mask ? 1 : 0x21, 1, mask ? 0 : 4, mask ? 1 : 5, mask ? 0 : 65536, mask ? 0 : 4, mask ? 0 : 1024,
        1, 256, 65536, 256, 256, 8, 0, 0, 0
    ].flatMap(v => be(v))];
    const init = [...utf16('InitColor'), ...[20, blank ? 1 : 0, blank ? 0xffffffff : 0, 0, 4].flatMap(v => be(v))];
    return Uint8Array.from([...be(16), ...be(parameter.length), ...be(init.length), ...be(0), ...parameter, ...init]);
};
const blocks = (w: number, h: number, planes: (x: number, y: number) => number[] | null): Uint8Array => {
    const [columns, rows] = [Math.ceil(w / 256), Math.ceil(h / 256)];
    const list = Array.from({length: columns * rows}, (_, n) => {
        const depth = planes(0, 0)?.length ?? 4;
        const raw = new Uint8Array(65536 * (depth === 1 ? 1 : 5));
        let any = false;
        for (let i = 0; i < 65536; i++) {
            const pixel = planes(((n % columns) * 256) + (i % 256), (Math.floor(n / columns) * 256) + (i >> 8));
            if (pixel) {
                any = true;
                raw[i] = pixel[pixel.length - 1];
                if (depth === 4) {
                    raw.set([pixel[2], pixel[1], pixel[0]], 65536 + (i * 4));
                }
            }
        }
        const packed = deflateSync(raw);
        const body = cat(utf16('BlockDataBeginChunk'), be(n), be(raw.length), be(256), be(256), be(any ? 1 : 0),
            any ? cat(be(packed.length + 4), le(packed.length), packed) : [], utf16('BlockDataEndChunk'));
        return cat(be(body.length + 4), body);
    });
    const body = cat(...list);
    return cat(be(body.length, 8), body);
};

const clip = async (): Promise<void> => {
    const [w, h] = [300, 260];
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'clip-'));
    const name = path.join(folder, 'a.db');
    const outside: [string, Uint8Array][] = [];
    try {
        const db = new DatabaseSync(name);
        db.exec(`PRAGMA page_size = 512; PRAGMA journal_mode = OFF;
            CREATE TABLE Canvas(_PW_ID INTEGER PRIMARY KEY, MainId INTEGER, CanvasUnit INTEGER, CanvasWidth REAL, CanvasHeight REAL, CanvasResolution REAL, CanvasRootFolder INTEGER);
            CREATE TABLE Layer(_PW_ID INTEGER PRIMARY KEY, MainId INTEGER, LayerName TEXT, LayerType INTEGER, LayerFolder INTEGER, LayerVisibility INTEGER,
                LayerOpacity INTEGER, LayerComposite INTEGER, LayerClip INTEGER, LayerLock INTEGER, LayerOffsetX INTEGER, LayerOffsetY INTEGER,
                LayerRenderMipmap INTEGER, LayerLayerMaskMipmap INTEGER, LayerFirstChildIndex INTEGER, LayerNextIndex INTEGER, DrawColorEnable INTEGER,
                DrawColorMainRed INTEGER, DrawColorMainGreen INTEGER, DrawColorMainBlue INTEGER, FilterLayerInfo BLOB, TextLayerString TEXT);
            CREATE TABLE Mipmap(MainId INTEGER, BaseMipmapInfo INTEGER);
            CREATE TABLE MipmapInfo(MainId INTEGER, Offscreen INTEGER);
            CREATE TABLE Offscreen(MainId INTEGER, Attribute BLOB, BlockData BLOB);`);
        db.prepare('INSERT INTO Canvas VALUES (1, 1, 0, ?, ?, 72, 1)').run(w, h);
        const screen = (n: number, attr: Uint8Array, data: Uint8Array | null): void => {
            const id = `extrnlid${String(n).padStart(32, '0')}`;
            db.prepare('INSERT INTO Mipmap VALUES (?, ?)').run(n, n + 100);
            db.prepare('INSERT INTO MipmapInfo VALUES (?, ?)').run(n + 100, n + 200);
            db.prepare('INSERT INTO Offscreen VALUES (?, ?, ?)').run(n + 200, attr, text(id));
            if (data) {
                outside.push([id, data]);
            }
        };
        const row = (values: Record<string, number | string | Uint8Array>): void => {
            const keys = Object.keys(values);
            db.prepare(`INSERT INTO Layer(${keys.join()}) VALUES (${keys.map(() => '?').join()})`).run(...Object.values(values));
        };
        const white = 0xffffffff;
        row({MainId: 1, LayerType: 256, LayerFolder: 1, LayerFirstChildIndex: 2});
        row({MainId: 2, LayerName: '用紙', LayerType: 1584, LayerVisibility: 1, LayerOpacity: 256, LayerNextIndex: 3, DrawColorEnable: 1,
            DrawColorMainRed: white, DrawColorMainGreen: 0x80808080, DrawColorMainBlue: 0});
        row({MainId: 3, LayerName: '底', LayerType: 1, LayerVisibility: 1, LayerOpacity: 128, LayerNextIndex: 4, LayerRenderMipmap: 1, LayerOffsetX: 10,
            LayerLock: 16});
        row({MainId: 4, LayerName: '夹', LayerType: 2, LayerFolder: 1, LayerVisibility: 3, LayerOpacity: 256, LayerComposite: 2, LayerNextIndex: 6,
            LayerFirstChildIndex: 5, LayerLayerMaskMipmap: 2});
        row({MainId: 5, LayerName: '里', LayerType: 1, LayerVisibility: 0, LayerOpacity: 256, LayerComposite: 14, LayerClip: 1, LayerRenderMipmap: 3, LayerLock: 1});
        // 很长的一项，会存到溢出页里
        row({MainId: 6, LayerName: '色阶', LayerType: 4096, LayerVisibility: 1, LayerNextIndex: 7, FilterLayerInfo: new Uint8Array(3000).fill(7)});
        row({MainId: 7, LayerName: '字', LayerVisibility: 1, LayerOpacity: 256, LayerNextIndex: 8, TextLayerString: '你好'});
        for (let i = 8; i < 60; i++) {
            row({MainId: i, LayerName: `空 ${i}`, LayerType: 1, LayerVisibility: 1, LayerOpacity: 256, LayerNextIndex: i === 59 ? 0 : i + 1});
        }
        screen(1, attribute(w, h, false, 0), blocks(w, h, (x, y) => (y === 257 && x > 250 ? [10, 20, 30, 200] : null)));
        screen(2, attribute(w, h, true, 1), blocks(w, h, (x, y) => (x < 256 && y < 256 ? [x === 9 ? 0 : 255] : null)));
        screen(3, attribute(w, h, false, 0), null);
        db.close();
        const base = fs.readFileSync(name);
        const chunk = (tag: string, body: Uint8Array): Uint8Array => cat(text(tag), be(body.length, 8), body);
        const body = cat(chunk('CHNKHead', new Uint8Array(40)), ...outside.map(([id, data]) => chunk('CHNKExta', cat(be(40, 8), text(id), data))),
            chunk('CHNKSQLi', base), chunk('CHNKFoot', new Uint8Array(0)));
        const file = cat(text('CSFCHUNK'), be(24 + body.length, 8), be(24, 8), body);

        const {frames: [doc], lost} = await readClip(file);
        assert.equal(doc.layers.length, 56);
        const [group, bottom, paper] = doc.layers.slice(-3);
        assert.equal(doc.layers[52].name, '字');
        assert.deepEqual([group, bottom, paper].map(l => [l.name, l.blend, l.opacity]), [['夹', 'multiply', 1], ['底', 'normal', 0.5], ['背景', 'normal', 1]]);
        assert.deepEqual([own(bottom, 261, 257), own(bottom, 260, 257), own(bottom, 299, 257), own(paper, 0, 0)],
            [[10, 20, 30, 200], [0, 0, 0, 0], [10, 20, 30, 200], [255, 128, 0, 255]]);
        assert.equal((bottom as PaintLayer).keepAlpha, true);
        assert.deepEqual([[8, 0], [9, 0], [280, 3]].map(([x, y]) => group.mask?.read({x, y, width: 1, height: 1})[3] ?? 0), [0, 255, 0]);
        assert.deepEqual((group as GroupLayer).children.map(l => [l.name, l.visible, l.clip, l.locked, l.blend]), [['里', false, true, true, 'overlay']]);
        assert.deepEqual(lost, ['1 个矢量、文字、渐变或素材图层没有存图像，读出来是空的；在 Clip Studio Paint 里栅格化后再保存即可', '1 个调整图层没有读取']);
        await assert.rejects(readClip(file.slice(0, file.length >> 1)), {name: 'Bad'});
    } finally {
        fs.rmSync(folder, {recursive: true, force: true});
    }
    console.log('通过  Clip Studio Paint：数据库、溢出页、图层偏移、蒙版、文件夹、用纸');
};

export const formats2 = async (): Promise<void> => {
    await unpacking();
    await hsj();
    await procreate();
    await clip();
};
