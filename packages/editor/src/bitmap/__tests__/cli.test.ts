// @i18n-ignore-file
/** CLI 画的像素画，编辑器读得懂；反过来也是。两边各有一份编码，靠这里保证不走样。 */
import assert from 'node:assert/strict';
import {decodeDrawing, encodeDrawing, flatten} from '../../../../cli/lib/pixel-file.mjs';
import {centreOfPng, embedSource, packSource, readSource} from '../io/source';
import {Blend} from '../model/blend';
import {BitmapDoc, PaintLayer, flattenDoc, paintLayer} from '../model/doc';
import {Surface} from '../model/surface';
import {costumeOfText, textOfCostume} from '@/agent/pixelCostume';
import {fromStored} from '@/agent/pixels';

const [W, H] = [300, 40];
const noise = (seed: number, holes: number): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) {
        const x = i % W;
        const y = Math.floor(i / W);
        if (x > 3 && x < 290 && y > 1 && y < 38 && (i * 7) % holes) {
            out.set([(i * seed) % 256, (i * 3) % 256, (x * y) % 256, seed % 2 ? 255 : 160], i * 4);
        }
    }
    return out;
};

export const cli = async (): Promise<void> => {
    const blends: Blend[] = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'add', 'dodge', 'burn', 'hard', 'difference', 'subtract'];
    for (const blend of blends) {
        const layers = [
            {name: '光', pixels: noise(12, 3), opacity: 0.6, blend, clip: true, visible: true},
            {name: '身体', pixels: noise(31, 5), opacity: 1, blend: 'normal', clip: false, visible: true}
        ];
        const png: Uint8Array = encodeDrawing({width: W, height: H, cell: 4, centre: [150, 38], palette: ['#ff004d'], layers});
        const source = await readSource(new Uint8Array(png));
        assert.ok(source && !source.flat, blend);
        const {doc} = source;
        assert.deepEqual(doc.layers.map(l => [l.name, l.opacity, l.blend, l.clip]), [['光', 0.6, blend, true], ['身体', 1, 'normal', false]]);
        assert.deepEqual([doc.pixel, doc.cell, doc.centre, doc.palette], [true, 4, {x: 150, y: 38}, ['#ff004d']]);
        (doc.layers as PaintLayer[]).forEach((layer, i) =>
            assert.deepEqual(layer.surface.read({x: 0, y: 0, width: W, height: H}), layers[i].pixels));
        assert.deepEqual(flatten(layers, W, H), flattenDoc(doc), blend);
        // 图裁过边：从 (4, 2) 起
        assert.deepEqual(await centreOfPng(new Uint8Array(png), 286 * 4, 36 * 4), [(150 - 4) * 4, (38 - 2) * 4]);
    }
    console.log('通过  CLI 写的图层编辑器读出来逐像素一样，叠出来的画面也一样');

    const top = paintLayer('帽子', Surface.from(noise(12, 3), W, H), {opacity: 0.5, blend: 'multiply'});
    const base = paintLayer('底', Surface.from(noise(31, 5), W, H));
    const doc: BitmapDoc = {width: W, height: H, pixel: true, cell: 2, layers: [top, base], active: top.id, palette: [], centre: {x: 1, y: 2}};
    const shell = encodeDrawing({width: 2, height: 2, cell: 1, centre: [0, 0], layers: [{name: 'x', pixels: new Uint8ClampedArray(16).fill(9)}]});
    const back = decodeDrawing(Buffer.from(embedSource(new Uint8Array(shell), await packSource(doc))));
    assert.deepEqual(back?.layers.map((l: {name: string}) => l.name), ['帽子', '底']);
    assert.deepEqual(back?.layers[0].pixels, noise(12, 3));
    console.log('通过  编辑器存的图层 CLI 读得出来');

    const text = ['# 6×3 pixels; scale 2; rotation center 3,3', 'palette:', '  . = transparent', '  R = #ff0000', '  K = #000000',
        '--- layer "帽子; 高"; opacity 0.5; blend multiply; clip', '......', '..KK..', '......',
        '--- layer "身体"', '......', '.RRRR.', '.RRRR.', ''].join('\n');
    const made = await costumeOfText(text);
    assert.deepEqual([made.image.width, made.image.height, ...made.centre, made.resolution], [16, 8, 8, 8, 2]);
    const again = await textOfCostume(made.bytes, made.image, made.resolution, made.centre, made.meta.palette);
    assert.equal(again.text, text);
    await assert.rejects(costumeOfText(text.replace('multiply', 'magic')), /unknown blend magic/);
    await assert.rejects(costumeOfText(text.replace('\n.RRRR.\n.RRRR.', '\n.RRRR.')), /line 11: layer has 2 rows, expected 3/);
    console.log('通过  带图层的字符画写进去再读出来一字不差');

    // 单层、纯色块大的画：格子大小看图层源，不靠猜
    const flat = encodeDrawing({width: 4, height: 4, cell: 4, centre: [2, 4], layers: [{name: 'a', pixels: new Uint8ClampedArray(64).fill(255)}]});
    const image = {width: 16, height: 16, data: new Uint8ClampedArray(16 * 16 * 4).fill(255)};
    assert.equal(fromStored(image, 2, [8, 16]).image.width, 1);
    assert.match((await textOfCostume(new Uint8Array(flat), image, 2, [8, 16])).text ?? '', /^# 4×4 pixels; scale 2; rotation center 2,4/);
    console.log('通过  纯色的像素画读成字符画时格子数不变');
};
