// @i18n-ignore-file
/** PaintTool SAI 的两种文件。都是这里现造的，真实样本不进仓库。 */
import assert from 'node:assert/strict';
import {checksum, keyOf, nameOf, read as readSai} from '../io/formats/sai1';
import {read as readSai2, residuals} from '../io/formats/sai2';
import {GroupLayer, Layer, PaintLayer} from '../model/doc';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const cat = (...parts: (ArrayLike<number>)[]): Uint8Array => Uint8Array.from(parts.flatMap(p => Array.from(p)));
const u16 = (...list: number[]): Uint8Array => new Uint8Array(Uint16Array.from(list).buffer);
const u32 = (...list: number[]): Uint8Array => new Uint8Array(Uint32Array.from(list).buffer);
const f32 = (...list: number[]): Uint8Array => new Uint8Array(Float32Array.from(list).buffer);
const f64 = (...list: number[]): Uint8Array => new Uint8Array(Float64Array.from(list).buffer);
const own = (layer: Layer, x: number, y: number): number[] => [...(layer as PaintLayer).surface.read({x, y, width: 1, height: 1})];
const hides = (layer: Layer, x: number, y: number): number => layer.mask?.read({x, y, width: 1, height: 1})[3] ?? 0;
const part = (tag: string, ...body: ArrayLike<number>[]): Uint8Array => {
    const all = cat(...body);
    return cat(text(tag), u32(all.length), all);
};

/* ------------------------------------------------------------------ .sai2 */

/** 差值写成位流：八个以上的 0 连在一起写，不跨通道。一个数组是一个通道。 */
const packed = (...channels: (readonly number[])[]): Uint8Array => {
    const bits: number[] = [];
    const put = (value: number, n: number): void => {
        for (let i = 0; i < n; i++) {
            bits.push((value >> i) & 1);
        }
    };
    const head = (code: number): void => {
        put(1 << (code >> 1), (code >> 1) + 1);
        put(code & 1, 1);
    };
    for (const values of channels) {
        for (let i = 0; i < values.length;) {
            let run = 0;
            while (run < 135 && values[i + run] === 0) {
                run++;
            }
            if (run >= 8) {
                head(15);
                put(run - 8, 7);
                i += run;
                continue;
            }
            const size = Math.abs(values[i]);
            const code = 31 - Math.clz32(size + 1);
            head(code);
            if (code) {
                put(size + 1 - (1 << code), code);
                put(values[i] < 0 ? 1 : 0, 1);
            }
            i++;
        }
    }
    const out = new Uint8Array(Math.ceil(bits.length / 8));
    bits.forEach((bit, i) => {
        out[i >> 3] |= bit << (i & 7);
    });
    return out;
};

/** 一小块 32 见方：先写成差值再打包。channels 是每个通道的画法。 */
const cell = (x: number, channels: ((px: number, py: number) => number)[]): Uint8Array => {
    const body = packed(...channels.map(at => Array.from({length: 1024}, (_, i) => {
        const [px, py] = [i % 32, i >> 5];
        const get = (a: number, b: number): number => (a < 0 || b < 0 ? 0 : at(a, b));
        return at(px, py) - Math.min(0x4000, Math.max(0, get(px - 1, py) + get(px, py - 1) - get(px - 1, py - 1)));
    })));
    return cat([0xff, 0xa0 | x], u16(body.length), body);
};
const dpcm = (...rows: Uint8Array[]): Uint8Array => cat(text('dpcm'), u32(...rows.map(row => row.length)), ...rows);

const layer2 = (id: number, kind: string, name: string, {rect = [0, 0, 0, 0], blend = 'norm', opacity = 100, depth = 0, locks = 0, shown = 1, clip = 0, more = []}: {
    rect?: number[]; blend?: string; opacity?: number; depth?: number; locks?: number; shown?: number; clip?: number; more?: ArrayLike<number>[];
}): Uint8Array => cat(text('layr'), u32(id, 0, 0), text(kind), u32(0, 0), u32(...rect), text(blend), u32(opacity), [depth, locks, shown, clip],
    part('name', u16(name.length, ...Array.from(name, c => c.charCodeAt(0)))), ...more, u32(0));

const file2 = (width: number, height: number, ground: number, blocks: [string, number, Uint8Array][]): Uint8Array => {
    let at = 64 + (blocks.length * 16);
    const table = blocks.map(([tag, id, body]) => {
        const row = cat(text(tag), u32(id, at, 0));
        at += body.length;
        return row;
    });
    return cat(text('SAI-CANVAS-TYPE0'), [0, ground, 0, 0], u32(width, height, 0, blocks.length, 0, 0, 0, 0, 0), [10, 20, 30, 255], text('norm'),
        ...table, ...blocks.map(b => b[2]));
};

const point = (id: number, x: number, y: number, weight = 1): Uint8Array => cat(u32(id), f64(x, y, x, y, x, y), f32(weight, 1), [0, 1, 0, 0]);
const path = (closed: boolean, ...points: Uint8Array[]): Uint8Array => cat(u32(1, 1, 0, 0), f64(10, 20), [1, closed ? 1 : 0, 0, 0], ...points, u32(0));

const sai2 = async (): Promise<void> => {
    const seen = new Int32Array(40);
    const values = [0, 1, -1, 300, -16384, 0, 0, 0, 5, 9];
    const stream = packed(values, values, values, values);
    assert.equal(residuals(stream, 10, 0, seen), stream.length);
    assert.deepEqual([0, 1, 2, 3].map(c => values.map((_, i) => seen[(i * 4) + c])), [values, values, values, values]);

    const ONE = 0x4000;
    // 半透明的红，左边一列渐变；第二块是一种颜色，中间空一块
    const alpha = (x: number): number => Math.round(ONE * Math.min(1, (x + 1) / 16));
    const art = dpcm(
        cat(cell(15, [() => 0, () => 0, alpha, alpha]), [0xff, 0x00], u16(0), [0xff, 0x51], u16(0, ONE / 2, 0, ONE / 2), [0xff, 0xf2]),
        cat([0xff, 0x0f], u16(2), [0xff, 0xf2])
    );
    const mask = dpcm(cat([0xff, 0xa0], cell(0, [x => (x < 4 ? ONE : 0)]).subarray(2), [0xff, 0xf1]));
    const pen = cat(part('strk', u32(1, 0), part('scol', u16(0, ONE, 0, ONE)), part('inkd', f32(6, 1, 0, 0, 0), u32(4)), u32(0),
        path(false, point(1, 0, 0), point(2, 60, 0, 0.5)), u32(0), u32(0)), u32(0));
    const shape = cat(part('shap', u32(7, 0), part('fcol', u16(ONE, 0, 0, ONE)), u32(0),
        path(true, point(1, 0, 0), point(2, 20, 0), point(3, 20, 10), point(4, 0, 10)), u32(0), u32(0)), u32(0));
    const words = cat(text('text'), f64(5, 40), [0, 0, 1, 100], part('tvec', f64(1, 0, 0, 1)), part('data', u32(1), u16(2, 0x5b8b, 0x4f53, 0),
        part('text', u32(0x01000000, 0x02000004, 0x05000000 | 2400, 0x04ff8000, 0x4f60, 10, 0x1f600))), u32(0));
    const file = file2(100, 60, 0x21, [
        ['layr', 1, layer2(1, 'fold', '组', {blend: 'pass', opacity: 50, more: [part('lmsk', u32(9, 0, 0, 1, 1), [1, 1, 1, 0])]})],
        ['layr', 2, layer2(2, 'norm', '画', {rect: [-1, 0, 3, 2], blend: 'mult', depth: 1, locks: 1, clip: 1})],
        ['layr', 3, layer2(3, 'liwk', '钢笔', {depth: 1, shown: 0})],
        ['layr', 4, layer2(4, 'shap', '形状', {blend: 'sub ', more: [part('frng', text('watr'), u16(2, 100))]})],
        ['layr', 5, layer2(5, 'text', '字', {locks: 0x80})],
        ['layr', 6, layer2(6, 'pers', '尺', {})],
        ['layr', 7, layer2(7, 'zzzz', '不认识', {})],
        ['lpix', 2, art], ['mpix', 9, mask], ['liwk', 3, pen], ['shap', 4, shape], ['text', 5, words]
    ]);
    const {frames: [doc], lost} = await readSai2(file);
    assert.deepEqual([doc.width, doc.height, doc.layers.map(l => l.name)], [100, 60, ['组', '形状', '字', '背景']]);
    const [group, filled, letters, ground] = doc.layers;
    const [paint, line] = (group as GroupLayer).children;
    assert.deepEqual([paint.name, paint.blend, paint.clip, (paint as PaintLayer).keepAlpha, line.visible, group.opacity], ['画', 'multiply', true, true, false, 0.5]);
    assert.deepEqual([own(paint, 0, 0), own(paint, 31, 31), own(paint, 32, 0), own(paint, 63, 9), own(paint, 5, 40)],
        [[0, 0, 0, 0], [0, 0, 0, 0], [0, 255, 0, 128], [0, 255, 0, 128], [0, 0, 0, 0]]);
    assert.deepEqual([hides(group, 3, 3), hides(group, 4, 3), hides(group, 50, 3), group.maskOff], [255, 0, 0, false]);
    // 线从 (10, 20) 到 (70, 20)，6 像素粗，越往右越细
    assert.deepEqual([own(line, 12, 20), own(line, 12, 26), own(line, 66, 20)[3] > 200, own(line, 66, 22)[3] < 10], [[0, 255, 0, 255], [0, 0, 0, 0], true, true]);
    assert.deepEqual([own(filled, 10, 20), own(filled, 29, 29), own(filled, 30, 25), filled.blend], [[0, 0, 255, 255], [0, 0, 255, 255], [0, 0, 0, 0], 'linearBurn']);
    const {text: spec} = letters as PaintLayer;
    assert.deepEqual([spec?.text, spec?.font, spec?.size, spec?.colour, spec?.bold, spec?.x, letters.locked], ['你\n😀', '"宋体", sans-serif', 24, '#ff8000', true, 5, true]);
    assert.deepEqual(own(ground, 99, 59), [10, 20, 30, 255]);
    assert.deepEqual(lost, ['2 个钢笔或形状图层转成了像素', '1 个图层的画纸质感、水彩边缘等效果没有读取', '1 个图层是不支持的种类，没有读取']);

    // 左边伸到画布外面的那一块也要照样解，再裁掉
    const {frames: [wide]} = await readSai2(file2(64, 32, 0, [['layr', 2, layer2(2, 'norm', '画', {rect: [0, 0, 1, 1]})],
        ['lpix', 2, dpcm(cat(cell(0, [() => 0, () => 0, alpha, alpha]), [0xff, 0xf1]))]]));
    assert.deepEqual([wide.layers.length, own(wide.layers[0], 0, 0), own(wide.layers[0], 15, 31), own(wide.layers[0], 31, 0)], [1, [255, 0, 0, 16], [255, 0, 0, 255], [255, 0, 0, 255]]);

    // 坏一行只丢一行；截断的文件不会没完没了
    const broken = file.slice();
    broken[broken.length - words.length - shape.length - pen.length - mask.length - art.length + 12] ^= 0xff;
    assert.equal((await readSai2(broken)).lost[0], '1 个图层的数据已损坏，缺失的部分留空');
    for (const n of [10, 70, 200, 600, file.length - 300]) {
        await readSai2(file.slice(0, n)).catch((error: Error) => assert.equal(error.name, 'Bad'));
    }
    console.log('通过  SAI 2：差值解码、组、蒙版、钢笔、形状、文字、底色、损坏的文件');
};

/* ------------------------------------------------------------------ .sai */

const SIZE = 4096;

/** 把几个文件装进 SAI 的加密文件系统。 */
const archive = (files: Record<string, Uint8Array>): Uint8Array => {
    const blocks: {data: Uint8Array; next: number}[] = [{data: new Uint8Array(SIZE), next: 0}, {data: new Uint8Array(SIZE), next: 0}];
    const store = (data: Uint8Array): number => {
        const first = blocks.length;
        const count = Math.max(1, Math.ceil(data.length / SIZE));
        for (let i = 0; i < count; i++) {
            const block = new Uint8Array(SIZE);
            block.set(data.subarray(i * SIZE, (i + 1) * SIZE));
            blocks.push({data: block, next: i + 1 < count ? blocks.length + 1 : 0});
        }
        return first;
    };
    const record = (name: string, folder: boolean, first: number, size: number): Uint8Array => {
        const out = new Uint8Array(64);
        out.set(cat(u32(0x80000000), text(name)));
        out[0x26] = folder ? 0x10 : 0x80;
        out.set(u32(first, size), 0x28);
        return out;
    };
    const tree = (prefix: string): Uint8Array => cat(...[...new Set(Object.keys(files).filter(f => f.startsWith(prefix)).map(f => f.slice(prefix.length).split('/')[0]))]
        .map(name => {
            const body = files[prefix + name] ?? tree(`${prefix}${name}/`);
            return record(name, !files[prefix + name], store(body), body.length);
        }));
    const root = tree('');
    blocks[1].data.set(cat(u32(0, 0), text('VFS-0001')));
    blocks[1].data.set(record('.', true, store(root), root.length), 0x40);
    const table = new Uint32Array(SIZE / 4);
    const out = new Uint8Array(blocks.length * SIZE);
    blocks.forEach(({data, next}, i) => {
        if (!i) {
            return;
        }
        const words = new Uint32Array(data.slice().buffer);
        const sum = checksum(words);
        table[i * 2] = sum;
        table[(i * 2) + 1] = next;
        let state = sum;
        words.forEach((word, k) => {
            state = words[k] = (word + keyOf(state)) >>> 0;
        });
        out.set(new Uint8Array(words.buffer), i * SIZE);
    });
    table[1] = SIZE;
    table[0] = checksum(table, 1);
    let state = 0;
    const words = table.map(word => {
        state = (((word << 16) | (word >>> 16)) ^ keyOf(state)) >>> 0;
        return state;
    });
    out.set(new Uint8Array(words.buffer));
    return out;
};

const back = (tag: string): Uint8Array => text(tag).reverse();
const chunk = (tag: string, ...body: ArrayLike<number>[]): Uint8Array => cat(back(tag), u32(cat(...body).length), ...body);
const padded = (bytes: Uint8Array, size: number): Uint8Array => cat(bytes, new Uint8Array(size - bytes.length));
const layer1 = (kind: number, id: number, rect: number[], blend: string, opacity: number, flags: number[], ...more: ArrayLike<number>[]): Uint8Array => cat(
    u32(kind, id, rect[0] + 8, rect[1] + 8, rect[2], rect[3], 0), [opacity, ...flags, 0], back(blend), ...more, u32(0));
/** 整块一个值：128 个一段，写八段。 */
const even = (value: number): Uint8Array => cat(u16(16), ...Array.from({length: 8}, () => [0x81, value]));
/** 前 16 列一个值，后 16 列照抄另外写。 */
const halves = (a: number, b: number): Uint8Array => cat(u16(32 * 19), ...Array.from({length: 32}, () => cat([0x100 - 15, a, 15], new Uint8Array(16).fill(b))));

const sai1 = async (): Promise<void> => {
    const plain = [0, 0, 255, 255].map(even);
    const files: Record<string, Uint8Array> = {
        canvas: cat(u32(16, 80, 64), chunk('reso', u32(72 << 16), u16(0, 0)), u32(0)),
        laytbl: cat(u32(4), u32(2, 3, 7, 8, 8, 3, 10, 5)),
        // 最下面一层：左半截是 128 / 255.5 透明的蓝，右半截实心
        'layers/00000002': cat(layer1(3, 2, [32, 32, 32, 32], 'mul ', 40, [1, 1, 0], chunk('name', padded(Uint8Array.from([0xcf, 0xdf]), 256))),
            [1], halves(0x80, 0xff), even(0), even(0), halves(0x80, 0xff), even(0), even(0), even(0), even(0)),
        'layers/00000007': layer1(8, 7, [0, 0, 0, 0], 'pass', 100, [1, 0, 0], chunk('name', padded(text('Group'), 256))),
        'layers/00000008': cat(layer1(3, 8, [0, 0, 64, 32], 'norm', 100, [0, 0, 1], chunk('pfid', u32(7)), chunk('texn', padded(text('Paper'), 64))),
            [1, 1], ...plain, ...plain, ...plain, ...plain),
        'layers/0000000a': cat(layer1(5, 10, [0, 0, 0, 0], 'norm', 100, [1, 0, 0]), u32(1, 16, 2), u32(3, 4 << 16, 256), [0, 0, 0, 0, 0, 1],
            u16(0, 0xff80, 0, 0xff80), u32(0), u32(18 << 16, 18 << 16, 0x10000, 0x8000), u32(68 << 16, 18 << 16, 0x10000, 0x8000), u32(0)),
        subtbl: cat(u32(1), u32(9, 6)),
        'sublayers/00000009': cat(layer1(6, 9, [32, 0, 32, 32], 'norm', 100, [1, 0, 0], chunk('plid', u32(8)), chunk('lmfl', u32(3))), [1], even(0), even(0x40))
    };
    const file = archive(files);
    const {frames: [doc], lost} = await readSai(file);
    assert.deepEqual([doc.width, doc.height, doc.layers.map(l => l.kind)], [80, 64, ['paint', 'group', 'paint']]);
    const [line, group, bottom] = doc.layers;
    const [paint] = (group as GroupLayer).children;
    assert.deepEqual([bottom.name, bottom.blend, bottom.opacity, (bottom as PaintLayer).keepAlpha], ['线', 'multiply', 0.4, true]);
    assert.deepEqual([own(bottom, 32, 32), own(bottom, 63, 63), own(bottom, 31, 32)], [[0, 0, 255, 128], [0, 0, 255, 255], [0, 0, 0, 0]]);
    assert.deepEqual([own(paint, 0, 0), paint.visible, paint.clip, hides(paint, 31, 0), hides(paint, 32, 0), hides(paint, 79, 63), paint.maskOff],
        [[255, 0, 0, 255], false, true, 255, 0, 255, false]);
    // 节点记的位置比画布多 8：这条线从 (10, 10) 到 (60, 10)
    assert.deepEqual([own(line, 30, 10), own(line, 30, 14)], [[0, 255, 0, 255], [0, 0, 0, 0]]);
    assert.deepEqual(lost, ['1 个钢笔或形状图层转成了像素', '1 个图层的画纸质感、水彩边缘等效果没有读取']);

    assert.deepEqual([nameOf(Uint8Array.from([0xcf, 0xdf, 0, 9])), nameOf(Uint8Array.from([0x83, 0x8c, 0x83, 0x43, 0x83, 0x84, 0x81, 0x5b, 0x31])), nameOf(text('图层'))],
        ['线', 'レイヤー1', '图层']);
    const broken = file.slice();
    // 前面依次是表、文件头、canvas、laytbl，第五块是最下面那个图层
    broken[(SIZE * 4) + 200] ^= 1;
    const rest = await readSai(broken);
    assert.deepEqual([rest.frames[0].layers.length, rest.lost[0]], [2, '1 个图层的数据已损坏，缺失的部分留空']);
    for (const bad of [file.slice(0, SIZE), file.slice(0, SIZE * 5), new Uint8Array(SIZE * 4), archive({laytbl: u32(0)})]) {
        await assert.rejects(readSai(bad), {name: 'Bad'});
    }
    console.log('通过  老版 SAI：加密、图层组、蒙版、压缩的像素、钢笔、各国文字的图层名、损坏的文件');
};

export const sai = async (): Promise<void> => {
    await sai2();
    await sai1();
};
