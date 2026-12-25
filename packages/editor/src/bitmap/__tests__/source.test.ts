// @i18n-ignore-file
/** 图层源的往返和防坏数据。跑法同 engine.test.ts。 */
import assert from 'node:assert/strict';
import {crc32, deflateSync} from 'node:zlib';
import {Source, embedSource, hasSource, isFlat, packNow, packSource, readSource} from '../io/source';
import {BitmapDoc, flattenDoc, paintLayer} from '../model/doc';
import {Surface} from '../model/surface';

const chunk = (type: string, body: Uint8Array): Buffer => {
    const tail = Buffer.concat([Buffer.from(type, 'latin1'), body]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(tail));
    return Buffer.concat([length, tail, crc]);
};
/** 一张纯色小图；tone 不同，图像数据就不同。 */
const png = (tone: number): Uint8Array => {
    const head = Buffer.alloc(13);
    head.writeUInt32BE(1, 0);
    head.writeUInt32BE(1, 4);
    head.set([8, 6, 0, 0, 0], 8);
    return new Uint8Array(Buffer.concat([
        Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head),
        chunk('IDAT', deflateSync(Buffer.from([0, tone, tone, tone, 255]))), chunk('IEND', new Uint8Array(0))
    ]));
};

const pixels = new Uint8ClampedArray(300 * 270 * 4).map((_, i) => (i * 7) % 256);
const top = paintLayer('线稿', new Surface(300, 270), {reference: true, opacity: 0.5, blend: 'multiply', clip: true});
const bottom = paintLayer('底色', Surface.from(pixels, 300, 270), {
    keepAlpha: true, tag: 2, mask: Surface.from(pixels.map(v => 255 - v), 300, 270),
    effects: [{type: 'shadow', colour: [0, 0, 0], opacity: 0.5, dx: 3, dy: 4, blur: 6}],
    text: {
        text: '你好', font: 'sans-serif', size: 24, colour: '#112233', align: 'left', bold: true, italic: false,
        lineHeight: 1.2, letterSpacing: 0, x: 3, y: 4, crisp: false
    }
});
const doc: BitmapDoc = {
    width: 300, height: 270, pixel: true, cell: 4, active: top.id, palette: ['#ff004d'], centre: {x: 150, y: 134.5},
    indexed: true,
    layers: [top, {
        id: 'a', kind: 'adjust', name: '色阶', visible: true, locked: false, opacity: 0.8, blend: 'normal', clip: false,
        adjust: {type: 'levels', black: 10, gamma: 1.2, white: 240, low: 0, high: 255}
    }, {
        id: 'g', kind: 'group', name: '组', visible: true, locked: false, opacity: 1, blend: 'normal', clip: false,
        children: [bottom]
    }]
};

export const run = async (): Promise<void> => {
    const sealed = embedSource(png(9), await packSource(doc));
    const {doc: back} = await readSource(sealed) as Source;
    assert.deepEqual(flattenDoc(back), flattenDoc(doc));
    const quick = await readSource(embedSource(png(9), packNow(doc))) as Source;
    assert.deepEqual(flattenDoc(quick.doc), flattenDoc(doc));
    assert.deepEqual([hasSource(sealed), hasSource(png(9))], [true, false]);
    const strip = (d: BitmapDoc): unknown =>
        JSON.parse(JSON.stringify(d, (key, value) => (key === 'surface' || key === 'mask' ? undefined : value)));
    assert.deepEqual(strip(back), strip(doc));
    console.log('通过  图层源往返，像素和设置都一致');

    assert.deepEqual(embedSource(sealed, null), png(9));
    assert.equal(embedSource(sealed, await packSource(doc)).length, sealed.length);
    console.log('通过  去掉图层源还原成原来的 PNG，重复写不会越存越大');

    assert.equal(await readSource(png(9)), null);
    // 别的软件改了图、却把旧块照抄过去。
    const other = png(200);
    const stale = sealed.subarray(png(9).length - 12, sealed.length - 12);
    const mixed = new Uint8Array([...other.subarray(0, other.length - 12), ...stale, ...other.subarray(other.length - 12)]);
    assert.equal(await readSource(mixed), null);
    console.log('通过  图被别的软件改过时以图为准');

    for (let i = 0; i < 60; i++) {
        const broken = sealed.slice();
        broken[png(9).length + (i * 37 % (sealed.length - png(9).length - 12))] ^= 255;
        await readSource(broken);
        await readSource(sealed.subarray(0, i * 11));
    }
    console.log('通过  坏数据不抛错');

    const plain = paintLayer('图层 1', new Surface(8, 8));
    const simple = {...doc, pixel: false, cell: 1, palette: [], layers: [plain], active: plain.id};
    assert.equal(isFlat(simple), true);
    assert.equal(isFlat({...simple, layers: [{...plain, opacity: 0.4}]}), false);
    const light = await packSource(simple, {x: 2, y: 3});
    assert.ok(light.length < 400, `${light.length} 字节`);
    assert.deepEqual((await readSource(embedSource(png(9), light)) as Source).flat, {x: 2, y: 3});
    console.log('通过  单层普通位图只记画布，不重复存像素');
};
