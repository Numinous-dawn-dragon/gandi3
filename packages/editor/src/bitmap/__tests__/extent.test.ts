// @i18n-ignore-file
/** 画布扩大、收紧。跑法同 engine.test.ts。 */
import assert from 'node:assert/strict';
import {BitmapDoc, flattenDoc, paintLayer} from '../model/doc';
import {extentFor, limitOf, reframe, snug, spillOf} from '../model/extent';
import {selectionOf} from '../model/select';
import {Surface} from '../model/surface';

const docOf = (width: number, height: number, pixel: boolean): BitmapDoc => {
    const data = new Uint8ClampedArray(width * height * 4).map((_, i) => ((i * 7) % 255) + 1);
    const mask = new Uint8Array(width * height);
    mask[(3 * width) + 5] = 255;
    const layer = paintLayer('a', Surface.from(data, width, height), {mask: Surface.from(data.slice().reverse(), width, height)});
    return {
        width, height, pixel, cell: pixel ? 8 : 1, layers: [layer], active: layer.id, palette: [], centre: {x: width / 2, y: height / 2},
        selection: selectionOf(mask, width)
    };
};

export const extent: [string, () => void][] = [
    ['画布扩大再收回：像素、蒙版、选区、中心都在原处', () => {
        for (const [doc, dx, dy] of [[docOf(300, 270, false), 256, 512], [docOf(48, 40, true), 16, 32]] as const) {
            const big = reframe(doc, dx, dy, doc.width + (dx * 2), doc.height + (dy * 2));
            const box = {x: dx, y: dy, width: doc.width, height: doc.height};
            assert.deepEqual(flattenDoc(big, box), flattenDoc(doc));
            assert.deepEqual(big.centre, {x: doc.centre.x + dx, y: doc.centre.y + dy});
            assert.deepEqual(big.selection?.box, {x: 5 + dx, y: 3 + dy, width: 1, height: 1});
            const back = reframe(big, -dx, -dy, doc.width, doc.height);
            assert.deepEqual(flattenDoc(back), flattenDoc(doc));
            assert.deepEqual(back.origin, {x: 0, y: 0});
        }
    }],
    ['画布收小：切在块中间时外面的像素不留', () => {
        const small = reframe(docOf(300, 270, false), 0, 0, 100, 90);
        const layer = small.layers[0];
        assert.ok(layer.kind === 'paint');
        assert.deepEqual(layer.surface.bounds(), {x: 0, y: 0, width: 100, height: 90});
    }],
    ['扩到多大：整格、不超上限、先保证要画的地方', () => {
        const doc = docOf(960, 720, false);
        assert.deepEqual(extentFor(doc, {x: -10, y: 5, width: 20, height: 20}, null), {x: -256, y: 0, width: 1216, height: 720});
        const wide = extentFor(doc, null, {x: -9000, y: 0, width: 20000, height: 10});
        assert.ok(wide.width <= limitOf(doc) && wide.x < 0 && wide.x + wide.width > 960);
        const near = extentFor(doc, {x: -2900, y: 0, width: 10, height: 10}, {x: -2900, y: 0, width: 20000, height: 10});
        assert.ok(near.x <= -2900 && near.width <= 4096);
        assert.deepEqual(extentFor(docOf(5000, 10, false), {x: -10, y: 0, width: 1, height: 1}, null), {x: 0, y: 0, width: 5000, height: 10});
    }],
    ['收紧：只留刚画出去的那几格', () => {
        const base = docOf(300, 270, false);
        const big = reframe(base, 512, 512, 300 + 1024, 270 + 1024);
        const frame = {x: 512, y: 512, width: 300, height: 270};
        assert.equal(spillOf(big, frame), null);
        const layer = big.layers[0];
        assert.ok(layer.kind === 'paint');
        const tile = new Uint8ClampedArray(256 * 256 * 4);
        tile[((10 * 256) + 200) * 4 + 3] = 255;
        layer.surface.tiles.set((2 * layer.surface.columns) + 1, tile);
        const spill = spillOf(big, frame);
        assert.deepEqual(spill, {x: 456, y: 522, width: 1, height: 1});
        assert.deepEqual(snug(big, frame, spill), {x: 256, y: 512, width: 556, height: 270});
    }]
];
