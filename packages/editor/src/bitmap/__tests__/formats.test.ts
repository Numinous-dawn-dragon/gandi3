// @i18n-ignore-file
/** 别的绘画软件的文件：写出去再读回来，图层树、属性、逐像素都对；坏文件只报错，不死循环。 */
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import JSZip from 'jszip';
import * as ase from '../io/formats/ase';
import * as kra from '../io/formats/kra';
import * as ora from '../io/formats/ora';
import * as psd from '../io/formats/psd';
import {decodePng, encodePng} from '../io/formats/png';
import {TO_KRITA} from '../io/formats/kritaBlend';
import {Drawing, Read} from '../io/formats/types';
import {parseXml} from '../io/formats/xml';
import {Adjust, STRAIGHT} from '../model/adjust';
import {BLENDS} from '../model/blend';
import {AdjustLayer, BitmapDoc, GroupLayer, Layer, PaintLayer, flattenDoc, newLayerId, paintLayer} from '../model/doc';
import {Effect} from '../model/effects';
import {Surface} from '../model/surface';

const [W, H] = [300, 270];
const all = {x: 0, y: 0, width: W, height: H};

/** 一块带半透明、带空洞的画，落在画布的一角。 */
const art = (seed: number, x0 = 20, y0 = 10, x1 = 280, y1 = 262): Surface => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
            if ((x * 7 + y * seed) % 11) {
                data.set([(x * seed) % 256, (y * 3) % 256, (x + y) % 256, (x + y) % 5 ? 255 : 40 + ((x * seed) % 200)], ((y * W) + x) * 4);
            }
        }
    }
    return Surface.from(data, W, H);
};
/** 蒙版只有 alpha 有意义。 */
const hide = (seed: number): Surface => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
        data[(i * 4) + 3] = i % W > 100 && i % W < 200 ? (i * seed) % 256 : 0;
    }
    return Surface.from(data, W, H);
};
const group = (name: string, children: Layer[], over: Partial<GroupLayer> = {}): GroupLayer => ({
    id: newLayerId(), kind: 'group', name, visible: true, locked: false, opacity: 1, blend: 'normal', clip: false, children, ...over
});
const adjusting = (name: string, adjust: Adjust, over: Partial<AdjustLayer> = {}): AdjustLayer => ({
    id: newLayerId(), kind: 'adjust', name, visible: true, locked: false, opacity: 1, blend: 'normal', clip: false, adjust, ...over
});
const docOf = (layers: Layer[]): BitmapDoc => ({
    width: W, height: H, pixel: false, cell: 1, layers, active: layers[0].id, palette: [], centre: {x: 1, y: 2}
});
const drawing = (...frames: BitmapDoc[]): Drawing => ({frames, durations: [], clips: [], lost: []});

const outline = (layers: readonly Layer[]): unknown[] => layers.map(l => ({
    kind: l.kind, name: l.name, visible: l.visible, locked: l.locked, opacity: Math.round(l.opacity * 255), blend: l.blend, clip: l.clip,
    maskOff: Boolean(l.maskOff), tag: l.tag ?? 0, keepAlpha: l.kind === 'paint' && l.keepAlpha, ...(l.kind === 'group' ? {children: outline(l.children)} : {})
}));
const flat = (layers: readonly Layer[]): Layer[] => layers.flatMap(l => [l, ...(l.kind === 'group' ? flat(l.children) : [])]);
const samePixels = (a: readonly Layer[], b: readonly Layer[]): void => {
    const [x, y] = [flat(a), flat(b)];
    assert.equal(x.length, y.length);
    x.forEach((layer, i) => {
        if (layer.kind === 'paint') {
            assert.deepEqual((y[i] as PaintLayer).surface.read(all), layer.surface.read(all), layer.name);
        }
        const alpha = (s: Surface | undefined): Uint8ClampedArray | undefined => s?.read(all).filter((_, p) => p % 4 === 3);
        assert.deepEqual(alpha(y[i].mask), alpha(layer.mask), `${layer.name} 的蒙版`);
    });
};
/** 垫白以后每个通道最多差 most。 */
const near = (a: Uint8ClampedArray, b: Uint8ClampedArray, most: number, what: string): void => {
    let worst = 0;
    for (let p = 0; p < a.length; p += 4) {
        for (let c = 0; c < 4; c++) {
            const [x, y] = [a, b].map(v => (c === 3 ? v[p + 3] : v[p + c] * v[p + 3] / 255));
            worst = Math.max(worst, Math.abs(x - y));
        }
    }
    assert.ok(worst <= most, `${what} 差 ${worst}`);
};

const blends = BLENDS.flat().map(b => b.id);

const png = async (): Promise<void> => {
    const data = art(13).read(all);
    assert.deepEqual((await decodePng(await encodePng({width: W, height: H, data}))).data, data);
    // 手拼一张：type、depth、每行的数据（都不过滤），其余的块
    const make = (width: number, height: number, depth: number, type: number, rows: number[][], extra: [string, number[]][] = [], lace = 0): Uint8Array => {
        const chunk = (name: string, body: Uint8Array | number[]): Buffer => {
            const head = Buffer.alloc(8);
            head.writeUInt32BE(body.length);
            head.write(name, 4, 'latin1');
            return Buffer.concat([head, Buffer.from(body), Buffer.alloc(4)]);
        };
        const ihdr = Buffer.alloc(13);
        ihdr.writeUInt32BE(width);
        ihdr.writeUInt32BE(height, 4);
        ihdr.set([depth, type, 0, 0, lace], 8);
        return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), ...extra.map(e => chunk(...e)),
            chunk('IDAT', deflateSync(Buffer.from(rows.flat()))), chunk('IEND', [])]));
    };
    const read = async (file: Uint8Array): Promise<number[]> => [...(await decodePng(file)).data];
    assert.deepEqual(await read(make(3, 1, 2, 3, [[0, 0b00011000]], [['PLTE', [1, 2, 3, 4, 5, 6, 7, 8, 9]], ['tRNS', [255, 128]]])),
        [1, 2, 3, 255, 4, 5, 6, 128, 7, 8, 9, 255]);
    assert.deepEqual(await read(make(2, 2, 8, 2, [[1, 10, 20, 30, 1, 1, 1], [4, 1, 1, 1, 0, 0, 0]])),
        [10, 20, 30, 255, 11, 21, 31, 255, 11, 21, 31, 255, 11, 21, 31, 255]);
    assert.deepEqual(await read(make(1, 1, 16, 6, [[0, 255, 255, 128, 0, 0, 0, 127, 255]])), [255, 128, 0, 127]);
    assert.deepEqual(await read(make(2, 1, 8, 0, [[0, 9, 200]], [['tRNS', [0, 9]]])), [9, 9, 9, 0, 200, 200, 200, 255]);
    assert.deepEqual(await read(make(9, 1, 1, 0, [[0, 0b10000000, 0b10000000]])).then(d => [d[0], d[4], d[32]]), [255, 0, 255]);
    await assert.rejects(read(make(1, 1, 8, 6, [[0, 1, 2, 3, 4]], [], 1)), /隔行/);
    await assert.rejects(read(make(60000, 60000, 8, 6, [[0]])), /损坏/);
    console.log('通过  PNG 编解码：半透明不走样，调色板、灰度、16 位、各种过滤');
};

/** 组、蒙版、剪贴、锁、标记都有的一份。 */
const rich = (): Layer[] => [
    paintLayer('高光 & <光>', art(5), {blend: 'screen', opacity: 0.6}),
    group('人物', [
        paintLayer('阴影', art(7), {clip: true, blend: 'multiply', opacity: 0.4}),
        paintLayer('脸', art(9, 60, 40, 240, 220), {keepAlpha: true, tag: 3}),
        group('空组', [])
    ], {mask: hide(3), opacity: 0.8, tag: 1}),
    paintLayer('草稿', art(3), {visible: false, locked: true}),
    paintLayer('空的', new Surface(W, H)),
    paintLayer('底', art(1), {mask: hide(7), maskOff: true})
];

const psdTest = async (): Promise<void> => {
    const doc = docOf(rich());
    const saved = await psd.write(drawing(doc));
    assert.deepEqual(saved.lost, []);
    const back = await psd.read(saved.bytes);
    assert.deepEqual([back.lost, back.frames.length, back.frames[0].width, back.frames[0].height], [[], 1, W, H]);
    assert.deepEqual(outline(back.frames[0].layers), outline(doc.layers));
    samePixels(doc.layers, back.frames[0].layers);

    const modes = docOf(blends.map(blend => paintLayer(blend, art(3, 0, 0, 30, 30), {blend})));
    assert.deepEqual((await psd.read((await psd.write(drawing(modes))).bytes)).frames[0].layers.map(l => l.blend), blends);

    const effects: Effect[] = [
        {type: 'outline', colour: [255, 0, 0], opacity: 1, size: 3, side: 'outside', smooth: true},
        {type: 'outline', colour: [0, 0, 255], opacity: 0.5, size: 2, side: 'inside', smooth: true},
        {type: 'shadow', colour: [10, 20, 30], opacity: 0.8, dx: 5, dy: -7, blur: 6},
        {type: 'inner', colour: [1, 2, 3], opacity: 0.4, dx: 0, dy: 4, blur: 2},
        {type: 'glow', colour: [255, 255, 0], opacity: 0.6, size: 8},
        {type: 'overlay', colour: [9, 99, 199], opacity: 0.2},
        {type: 'gradient', colour: [250, 200, 10], to: [20, 40, 160], opacity: 0.7, angle: 90}
    ];
    const adjusts: Adjust[] = [
        {type: 'tone', hue: -30, saturation: 20, lightness: -10, contrast: 0},
        {type: 'levels', black: 10, gamma: 1.5, white: 240, low: 5, high: 250},
        {type: 'curves', rgb: [{x: 0, y: 0}, {x: 0.4, y: 0.6}, {x: 1, y: 1}], r: STRAIGHT, g: [{x: 0, y: 0.2}, {x: 1, y: 0.8}], b: STRAIGHT},
        {type: 'balance', shadows: [10, -20, 30], middle: [0, 5, -100], lights: [100, 0, 0]},
        {type: 'map', stops: [{at: 0, colour: [10, 0, 50]}, {at: 0.5, colour: [200, 0, 0]}, {at: 1, colour: [255, 250, 200]}]},
        {type: 'posterize', levels: 5}, {type: 'threshold', at: 100}, {type: 'invert'}
    ];
    const rounded = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)));
    const looks = docOf([
        ...adjusts.map((adjust, i) => adjusting(adjust.type, adjust, i ? {} : {opacity: 0.5, mask: hide(5)})),
        group('组', [paintLayer('内', art(3))], {effects: effects.slice(2, 3)}), paintLayer('外', art(1), {effects})
    ]);
    const seen = (await psd.read((await psd.write(drawing(looks))).bytes)).frames[0].layers;
    assert.deepEqual(outline(seen), outline(looks.layers));
    seen.forEach((layer, i) => {
        const want = looks.layers[i];
        assert.deepEqual(rounded(layer.effects?.map(e => JSON.stringify(rounded(e), Object.keys(e).sort())).sort() ?? []),
            rounded(want.effects?.map(e => JSON.stringify(rounded(e), Object.keys(e).sort())).sort() ?? []));
        if (layer.kind === 'adjust') {
            assert.deepEqual(rounded(layer.adjust), rounded((want as AdjustLayer).adjust));
        }
    });

    // 没有对应的：对比度拆成色阶，替换颜色合并进下面，文字变像素
    const text = {
        text: 'A', font: 'sans-serif', size: 20, colour: '#ff0000', align: 'left' as const, bold: false, italic: false, lineHeight: 1.3, letterSpacing: 0,
        x: 0, y: 0, crisp: false
    };
    const odd = docOf([
        adjusting('对比', {type: 'tone', hue: 0, saturation: 0, lightness: 0, contrast: 40}),
        adjusting('替换', {type: 'replace', from: [0, 0, 0], to: [255, 0, 0], tolerance: 200}), paintLayer('字', art(3), {text}), paintLayer('底', art(5))
    ]);
    const kept = await psd.write(drawing(odd));
    assert.deepEqual(kept.lost, ['1 个文字图层转成了像素', '1 个调整图层合并进了下面的图层']);
    const oddBack = (await psd.read(kept.bytes)).frames[0];
    assert.deepEqual(oddBack.layers.map(l => l.kind), ['adjust', 'paint', 'paint']);
    near(flattenDoc(oddBack), flattenDoc(odd), 4, '对比度和替换颜色');

    const strip = await psd.write(drawing(docOf([paintLayer('一', art(3))]), docOf([paintLayer('二', art(5))])));
    assert.deepEqual((await psd.read(strip.bytes)).frames[0].layers.map(l => [l.name, l.visible]), [['第 2 帧', false], ['第 1 帧', true]]);
    assert.equal(strip.lost.length, 1);

    // 太大、颜色模式不支持
    const big = saved.bytes.slice();
    new DataView(big.buffer).setUint32(14, 40000);
    await assert.rejects(psd.read(big), /画布太大/);
    const lab = saved.bytes.slice();
    lab[25] = 9;
    await assert.rejects(psd.read(lab), /颜色模式/);
    console.log('通过  PSD 往返：图层树、27 种混合、蒙版、剪贴、效果、调整图层、逐像素');
};

const oraTest = async (): Promise<void> => {
    const doc = docOf(rich().map(l => ({...l, tag: undefined})));
    const saved = await ora.write(drawing(doc));
    const head = Buffer.from(saved.bytes.subarray(0, 60)).toString('latin1');
    assert.equal(head.slice(30, 54), 'mimetypeimage/openraster');
    assert.equal(saved.bytes[8], 0, 'mimetype 不能压缩');
    const zip = await JSZip.loadAsync(saved.bytes);
    assert.deepEqual((await decodePng(await zip.file('mergedimage.png')!.async('uint8array'))).data, flattenDoc(doc));
    assert.ok(zip.file('Thumbnails/thumbnail.png'));
    const back = (await ora.read(saved.bytes)).frames[0];
    assert.deepEqual(back.layers.map(l => l.name), doc.layers.map(l => l.name));
    near(flattenDoc(back), flattenDoc(doc), 1, 'ORA 画面');
    const [was, now] = [doc.layers[1], back.layers[1]] as GroupLayer[];
    assert.deepEqual(now.children.map(l => [l.name, l.clip, l.blend, l.kind]), was.children.map(l => [l.name, l.clip, l.blend, l.kind]));
    samePixels([was], [now]);

    const modes = docOf(blends.map(blend => paintLayer(blend, art(3, 0, 0, 30, 30), {blend})));
    assert.deepEqual((await ora.read((await ora.write(drawing(modes))).bytes)).frames[0].layers.map(l => l.blend), blends);

    // 别的软件写的 src-atop 认下面所有层
    const other = new JSZip();
    other.file('mimetype', 'image/openraster');
    other.file('a.png', await encodePng({width: 1, height: 1, data: new Uint8ClampedArray([9, 8, 7, 255])}));
    const layer = (name: string, x: number, op = 'src-over'): string => `<layer name="${name}" src="a.png" x="${x}" y="0" composite-op="svg:${op}"/>`;
    other.file('stack.xml', `<?xml version='1.0'?><image w="4" h="2"><stack>${layer('剪', 0, 'src-atop')}${layer('b', 0)}${layer('c', 1)}</stack></image>`);
    const read = (await ora.read(await other.generateAsync({type: 'uint8array'}))).frames[0];
    assert.deepEqual(read.layers.map(l => [l.kind, l.clip]), [['paint', true], ['group', false]]);
    console.log('通过  ORA 往返：画面、组蒙版、剪贴、混合模式，mimetype 在最前且没压缩');
};

/** 照 Krita 的写法拼一个：LZF 只用原样段，按平面分开。 */
const tiled = (size: number, tiles: {x: number; y: number; pixel: (x: number, y: number) => number[]}[]): Uint8Array => {
    const parts: Buffer[] = [Buffer.from(`VERSION 2\nTILEWIDTH 64\nTILEHEIGHT 64\nPIXELSIZE ${size}\nDATA ${tiles.length}\n`)];
    for (const {x, y, pixel} of tiles) {
        const planes = Buffer.alloc(64 * 64 * size);
        for (let i = 0; i < 4096; i++) {
            pixel(i % 64, i >> 6).forEach((v, c) => planes.writeUInt8(v, (c * 4096) + i));
        }
        const packed: number[] = [1];
        for (let at = 0; at < planes.length;) {
            let run = 1;
            while (run < 264 && at + run < planes.length && planes[at + run] === planes[at]) {
                run++;
            }
            if (run >= 4) {
                const rest = run - 1 - 2;
                packed.push(0, planes[at], ...(rest >= 7 ? [7 << 5, rest - 7, 0] : [rest << 5, 0]));
                at += run;
            } else {
                packed.push(0, planes[at++]);
            }
        }
        parts.push(Buffer.from(`${x},${y},LZF,${packed.length}\n`), Buffer.from(packed));
    }
    return new Uint8Array(Buffer.concat(parts));
};

const kraTest = async (): Promise<void> => {
    const zip = new JSZip();
    const put = (name: string, data: Uint8Array | string): void => void zip.file(`画/layers/${name}`, data);
    const paint = (name: string, file: string, more = ''): string =>
        `<layer nodetype="paintlayer" name="${name}" filename="${file}" colorspacename="RGBA" compositeop="normal" opacity="255" visible="1" x="0" y="0" ${more}/>`;
    zip.file('mimetype', 'application/x-krita');
    zip.file('maindoc.xml', `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE DOC PUBLIC '-//KDE//DTD krita 2.0//EN' 'http://www.calligra.org/DTD/krita-2.0.dtd'>
<DOC xmlns="http://www.calligra.org/DTD/krita"><IMAGE name="画" width="100" height="80" colorspacename="RGBA" profile="sRGB built-in"><layers>
<layer nodetype="adjustmentlayer" filtername="hsvadjustment" filename="f" name="调" opacity="128" visible="1" compositeop="normal"/>
<layer nodetype="grouplayer" name="组" compositeop="multiply" opacity="51" visible="0" locked="1"><layers>
${paint('剪', 'a', 'channelflags="1110" channellockflags="1110"')}
<layer nodetype="paintlayer" name="底" filename="b" colorspacename="RGBA16" x="3" y="2" compositeop="hard mix" opacity="255" visible="1">
<masks><mask nodetype="transparencymask" filename="m" x="0" y="0" visible="1"/><mask nodetype="filtermask" filename="n" visible="1"/></masks></layer>
</layers></layer>
<layer nodetype="shapelayer" name="矢量" filename="s"/>
${paint('动', 'k1', 'keyframes="k.xml"')}
</layers><animation><framerate type="value" value="10"/><range type="timerange" from="0" to="9"/><currentTime type="value" value="0"/></animation></IMAGE></DOC>`);
    put('f.filterconfig', '<!DOCTYPE params><params version="1"><param name="h" type="string"><![CDATA[40]]></param><param name="s">-20</param><param name="type">1</param></params>');
    put('a', tiled(4, [{x: 0, y: 0, pixel: (x, y) => [x, y, 200, 255]}, {x: 64, y: 0, pixel: () => [1, 2, 3, 128]}]));
    put('b', tiled(8, [{x: 0, y: 0, pixel: () => [0, 10, 0, 20, 0, 30, 255, 255]}]));
    put('m.pixelselection', tiled(1, [{x: 0, y: 0, pixel: x => [x < 32 ? 255 : 55]}]));
    put('m.pixelselection.defaultpixel', new Uint8Array([0]));
    put('k1', tiled(4, [{x: 0, y: 0, pixel: () => [0, 0, 255, 255]}]));
    put('k2', tiled(4, [{x: 0, y: 0, pixel: () => [0, 255, 0, 255]}]));
    put('k2.defaultpixel', new Uint8Array([255, 0, 0, 255]));
    put('k.xml', '<keyframes><channel name="content"><keyframe time="4" frame="k2"><offset type="point" x="10" y="0"/></keyframe><keyframe time="0" frame="k1"/></channel></keyframes>');
    const bytes = await zip.generateAsync({type: 'uint8array', compression: 'DEFLATE'});
    const back = await kra.read(bytes);
    assert.equal(back.frames.length, 2);
    assert.deepEqual(back.durations, [400, 600]);
    assert.deepEqual(back.clips.map(c => [c.fps, c.frames]), [[10, [{src: 0, d: 4}, {src: 1, d: 6}]]]);
    const [first, second] = back.frames;
    assert.deepEqual(first.layers.map(l => [l.kind, l.name, Math.round(l.opacity * 255), l.blend, l.visible, l.locked]),
        [['adjust', '调', 128, 'normal', true, false], ['group', '组', 51, 'multiply', false, true], ['paint', '动', 255, 'normal', true, false]]);
    assert.deepEqual((first.layers[0] as AdjustLayer).adjust, {type: 'tone', hue: 40, saturation: -20, lightness: 0, contrast: 0});
    const [cut, base] = (first.layers[1] as GroupLayer).children as PaintLayer[];
    assert.deepEqual([cut.clip, cut.keepAlpha, base.blend], [true, true, 'hardMix']);
    const at = (s: Surface, x: number, y: number): number[] => [...s.read({x, y, width: 1, height: 1})];
    assert.deepEqual([at(cut.surface, 5, 7), at(cut.surface, 70, 7), at(cut.surface, 5, 70)], [[200, 7, 5, 255], [3, 2, 1, 128], [0, 0, 0, 0]]);
    assert.deepEqual([at(base.surface, 3, 2), at(base.surface, 2, 2)], [[30, 20, 10, 255], [0, 0, 0, 0]]);
    assert.deepEqual([[0, 0], [40, 0], [90, 70]].map(([x, y]) => at(base.mask as Surface, x, y)[3]), [0, 200, 255]);
    const moving = (doc: BitmapDoc): Surface => (doc.layers[2] as PaintLayer).surface;
    assert.deepEqual([at(moving(first), 0, 0), at(moving(second), 12, 0), at(moving(second), 9, 0)], [[255, 0, 0, 255], [0, 255, 0, 255], [0, 0, 255, 255]]);
    assert.equal(back.lost.length, 4, back.lost.join());

    // 名字都对得上，没有拼错的
    assert.deepEqual(Object.keys(TO_KRITA).sort(), [...blends].sort());
    console.log('通过  KRA：瓦片、LZF、16 位、默认像素、蒙版、继承透明度、调整图层、关键帧');
};

const aseTest = async (): Promise<void> => {
    const still = art(3, 5, 5, 60, 60);
    const frame = (n: number): BitmapDoc => ({
        ...docOf([
            group('人', [paintLayer('动', art(5 + n, 40, 30, 90, 70)), paintLayer('静', still, {opacity: 0.6})], {opacity: 0.8, blend: 'multiply', locked: true}),
            paintLayer('底', art(1), {visible: false, blend: 'add'})
        ]), pixel: true, cell: 8, palette: ['#102030', '#ffffff']
    });
    const doc = [frame(0), frame(1), frame(2)];
    const saved = await ase.write({
        frames: doc, durations: [80, 120, 200],
        clips: [{name: '跑', fps: 10, loop: 'loop', frames: [{src: 0, d: 1}, {src: 1, d: 1}]}, {name: '回', fps: 10, loop: 'pingpong', frames: [{src: 2, d: 1}, {src: 1, d: 1}]}]
    });
    assert.deepEqual(saved.lost, []);
    const back = await ase.read(saved.bytes);
    assert.deepEqual([back.lost, back.durations, back.frames[0].palette, back.frames[0].pixel], [[], [80, 120, 200], ['#102030', '#ffffff'], true]);
    assert.deepEqual(back.clips.map(c => [c.name, c.loop, c.frames.map(f => f.src)]), [['跑', 'loop', [0, 1]], ['回', 'pingpong', [2, 1]]]);
    back.frames.forEach((one, i) => {
        assert.deepEqual(outline(one.layers), outline(doc[i].layers));
        samePixels(doc[i].layers, one.layers);
    });
    // 不动的那层只存一次
    const single = await ase.write({frames: [doc[0]], durations: [], clips: []});
    assert.ok(saved.bytes.length < single.bytes.length * 2, `${saved.bytes.length} ${single.bytes.length}`);

    // 没有的混合模式、蒙版、剪贴、调整图层、效果：画面不变
    const odd = docOf([
        adjusting('反', {type: 'invert'}, {clip: true}), paintLayer('剪', art(7), {clip: true}),
        paintLayer('影', art(5, 50, 50, 200, 200), {mask: hide(3), effects: [{type: 'shadow', colour: [0, 0, 0], opacity: 1, dx: 4, dy: 4, blur: 0}]}),
        paintLayer('底', art(3))
    ]);
    const baked = await ase.write(drawing(odd));
    assert.equal(baked.lost.length, 4, baked.lost.join());
    assert.deepEqual((await ase.read(baked.bytes)).frames[0].layers.map(l => l.name), ['剪', '影', '底']);

    // 各帧的图层不一样多、可见性不一样
    const uneven = [docOf([paintLayer('甲', art(3))]), docOf([paintLayer('乙', art(5)), paintLayer('甲', art(7), {visible: false})])];
    const again = await ase.read((await ase.write(drawing(...uneven))).bytes);
    again.frames.forEach((one, i) => assert.deepEqual(flattenDoc(one), flattenDoc(uneven[i])));
    console.log('通过  Aseprite 往返：组、混合、每帧时长、标签、调色板、重复的格子只存一次');
};

/** 改坏、截断：要么读得出来，要么抛一句给人看的话，都不能卡住。 */
const broken = async (): Promise<void> => {
    const doc = docOf(rich());
    const files: [string, Read, Uint8Array][] = [
        ['psd', psd.read, (await psd.write(drawing(doc))).bytes], ['ora', ora.read, (await ora.write(drawing(doc))).bytes],
        ['ase', ase.read, (await ase.write(drawing(doc))).bytes], ['kra', kra.read, (await ora.write(drawing(doc))).bytes]
    ];
    for (const [name, read, bytes] of files) {
        const slow = Date.now();
        const attempts = [new Uint8Array(0), bytes.slice(0, 10), new Uint8Array(4000).fill(255)];
        for (let i = 1; i <= 12; i++) {
            attempts.push(bytes.slice(0, Math.floor(bytes.length * i / 13)));
            const bad = bytes.slice();
            for (let k = 0; k < 6; k++) {
                bad[(i * 7919 * (k + 1)) % Math.min(bad.length, k % 2 ? 1500 : bad.length)] ^= 1 + ((i * 31) % 255);
            }
            attempts.push(bad);
        }
        for (const bad of attempts) {
            await read(bad).catch((e: Error) => assert.match(e.message, /[\u4e00-\u9fff]/, `${name}：${e.message}`));
        }
        assert.ok(Date.now() - slow < 20000, name);
    }
    assert.throws(() => parseXml(new TextEncoder().encode(`${'<a>'.repeat(500)}${'</a>'.repeat(500)}`)), /损坏/);
    assert.throws(() => parseXml(new TextEncoder().encode('<!DOCTYPE a [<!ENTITY b "c">]><a/>')), /损坏/);
    console.log('通过  截断和改坏的文件只报错');
};

export const formats = async (): Promise<void> => {
    await png();
    await psdTest();
    await oraTest();
    await kraTest();
    await aseTest();
    await broken();
};
