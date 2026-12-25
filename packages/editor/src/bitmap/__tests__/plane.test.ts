// @i18n-ignore-file
/** 透视平面和移除。跑法同 engine.test.ts。 */
import assert from 'node:assert/strict';
import {BitmapDoc, paintLayer} from '../model/doc';
import {reframe} from '../model/extent';
import {heal} from '../model/heal';
import {Plane, arranged, levelsOf, renderPin, straighten} from '../model/plane';
import {Point} from '../model/select';
import {Surface} from '../model/surface';
import {Piece, Quad} from '../model/transform';

const [W, H, FOCUS] = [800, 600, 700];
/** 针孔相机：镜头高 1.5、往下低头、再转一点；地面上的 (x, z) 落在画面哪里。y 是离地多高。 */
const shoot = (x: number, z: number, y = 0): Point => {
    const [turn, down] = [0.35, 0.5];
    const [a, b, c] = [x, 1.5 - y, z];
    const [u, w] = [(a * Math.cos(turn)) + (c * Math.sin(turn)), (c * Math.cos(turn)) - (a * Math.sin(turn))];
    const [v, d] = [(b * Math.cos(down)) - (w * Math.sin(down)), (b * Math.sin(down)) + (w * Math.cos(down))];
    return {x: (u / d * FOCUS) + (W / 2), y: (v / d * FOCUS) + (H / 2)};
};
const near = (a: Point | null, b: Point, by = 0.01): void => assert.ok(a && Math.hypot(a.x - b.x, a.y - b.y) < by, JSON.stringify([a, b]));
const frame = {x: 0, y: 0, width: W, height: H};
/** 地上宽 3、深 2 的一块。 */
const floor = [shoot(-2.4, 4.6), shoot(0.6, 4.6), shoot(0.6, 2.6), shoot(-2.4, 2.6)] as unknown as Quad;
const flat = (width: number, height: number, at: (x: number, y: number) => readonly number[]): Piece => ({
    width, height, data: new Uint8ClampedArray(width * height * 4).map((_, p) => at((p >> 2) % width, Math.floor((p >> 2) / width))[p % 4])
});

export const planes: [string, () => void][] = [
    ['四个角推得出真实比例，平面和画面来回换算对得上', () => {
        const plane = new Plane(floor, frame);
        assert.ok(Math.abs(plane.ratio - 1.5) < 0.001, String(plane.ratio));
        near(plane.toImage({x: 0.75, y: 0.5}), shoot(-0.9, 3.6));
        near(plane.toPlane(shoot(-0.9, 3.6)), {x: 0.75, y: 0.5}, 1e-6);
        assert.equal(plane.toPlane({x: 400, y: -4000}), null);
        assert.ok(plane.holds(shoot(0, 3)) && !plane.holds(shoot(1, 3)));
        // 画布往外扩过，照片的位置跟着挪，结果一样。
        const moved = floor.map(p => ({x: p.x + 256, y: p.y + 512})) as unknown as Quad;
        assert.ok(Math.abs(new Plane(moved, {...frame, x: 256, y: 512}).ratio - 1.5) < 0.001);
    }],
    ['拖边只变大小，透视不变；拉出来的面和它垂直', () => {
        const plane = new Plane(floor, frame);
        const wide = plane.stretch(1, shoot(1.6, 3));
        assert.ok(wide);
        near(wide[1], shoot(1.6, 4.6));
        near(wide[2], shoot(1.6, 2.6));
        assert.ok(Math.abs(new Plane(wide, frame).ratio - 2) < 0.001);
        const wall = plane.raise(0, shoot(-0.9, 4.6, 1.2));
        assert.ok(wall);
        near(wall[0], shoot(-2.4, 4.6, 1.2), 0.5);
        near(wall[1], shoot(0.6, 4.6, 1.2), 0.5);
        near(wall[2], floor[1]);
        assert.ok(Math.abs(new Plane(wall, frame).ratio - 2.5) < 0.02);
    }],
    ['乱点的四个角排得好；围不成四边形的不要', () => {
        const quad = arranged([floor[2], floor[0], floor[3], floor[1]]);
        assert.deepEqual(quad, floor);
        assert.equal(arranged([{x: 0, y: 0}, {x: 10, y: 0}, {x: 20, y: 0}, {x: 30, y: 0}]), null);
        assert.equal(arranged([{x: 0, y: 0}, {x: 100, y: 0}, {x: 30, y: 20}, {x: 0, y: 100}]), null);
    }],
    ['贴图：每个角的颜色落在该在的地方，铺满时按比例重复，明暗跟着底图', () => {
        const plane = new Plane(floor, frame);
        const four = flat(64, 64, (x, y) => (x < 32 ? y < 32 ? [255, 0, 0, 255] : [0, 0, 255, 255] : y < 32 ? [0, 255, 0, 255] : [255, 255, 0, 255]));
        const look = {step: 1, hard: false, shade: null, light: 0};
        const read = (out: ReturnType<typeof renderPin>, p: Point): number[] => {
            assert.ok(out);
            const o = (((Math.floor(p.y) - out.box.y) * out.box.width) + Math.floor(p.x) - out.box.x) * 4;
            return [...out.data.slice(o, o + 4)];
        };
        // 正方形的图，贴在地上 1 × 1 米（平面的 1 是 2 米），中心在 (-0.9, 3.6)。
        const one = renderPin(levelsOf(four), plane, {x: 0.75, y: 0.5, width: 0.5, height: 0.5, angle: 0, tile: false}, look, W, H);
        assert.deepEqual(read(one, shoot(-1.2, 3.9)), [255, 0, 0, 255]);
        assert.deepEqual(read(one, shoot(-0.6, 3.9)), [0, 255, 0, 255]);
        assert.deepEqual(read(one, shoot(-1.2, 3.3)), [0, 0, 255, 255]);
        const all = renderPin(levelsOf(four), plane, {x: 0.25, y: 0.25, width: 0.5, height: 0.5, angle: 0, tile: true}, look, W, H);
        assert.deepEqual(read(all, shoot(0.35, 2.85)), [255, 255, 0, 255]);
        assert.deepEqual(read(all, shoot(-0.15, 2.85)), [0, 0, 255, 255]);
        const shade = new Uint8Array(W * H).map((_, i) => (i % W < 300 ? 60 : 160));
        const grey = levelsOf(flat(8, 8, () => [100, 100, 100, 255]));
        const lit = renderPin(grey, plane, {x: 0.75, y: 0.5, width: 1.4, height: 0.9, angle: 0, tile: false}, {...look, shade, light: 1}, W, H);
        const [dark, light] = [read(lit, shoot(-2, 3.2)), read(lit, shoot(0, 3.2))];
        assert.ok(dark[0] < light[0] * 0.5, `${dark} ${light}`);
    }],
    ['拉正：贴上去再拉正，和原图对得上', () => {
        const plane = new Plane(floor, frame);
        const check = flat(96, 64, (x, y) => ((Math.floor(x / 16) + Math.floor(y / 16)) % 2 ? [230, 230, 230, 255] : [30, 60, 160, 255]));
        const out = renderPin(levelsOf(check), plane, {x: 0.75, y: 0.5, width: 1.5, height: 1, angle: 0, tile: false}, {step: 1, hard: false, shade: null, light: 0}, W, H);
        assert.ok(out);
        const full = new Uint8ClampedArray(W * H * 4);
        for (let y = 0; y < out.box.height; y++) {
            full.set(out.data.subarray(y * out.box.width * 4, (y + 1) * out.box.width * 4), (((out.box.y + y) * W) + out.box.x) * 4);
        }
        const back = straighten(full, W, H, plane);
        assert.ok(Math.abs((back.width / back.height) - 1.5) < 0.02);
        for (let j = 0; j < 4; j++) {
            for (let i = 0; i < 6; i++) {
                const o = ((Math.floor((j + 0.5) / 4 * back.height) * back.width) + Math.floor((i + 0.5) / 6 * back.width)) * 4;
                assert.ok(Math.abs(back.data[o] - ((i + j) % 2 ? 230 : 30)) < 8);
            }
        }
    }],
    ['画布扩大时平面跟着挪', () => {
        const layer = paintLayer('a', new Surface(W, H));
        const doc: BitmapDoc = {width: W, height: H, pixel: false, cell: 1, layers: [layer], active: layer.id, palette: [], centre: {x: 0, y: 0}, planes: [floor]};
        assert.deepEqual(reframe(doc, 256, 0, W + 256, H).planes?.[0][0], {x: floor[0].x + 256, y: floor[0].y});
    }],
    ['移除：条纹接得上，外面一个像素都不动，没有材料时说做不了', () => {
        const [w, h] = [160, 120];
        const stripes = flat(w, h, (_, y) => (y % 20 < 10 ? [200, 120, 60, 255] : [60, 90, 140, 255])).data;
        const hurt = stripes.slice();
        const mask = new Uint8Array(w * h);
        for (let y = 45; y < 80; y++) {
            for (let x = 60; x < 95; x++) {
                mask[(y * w) + x] = 1;
                hurt.set([255, 0, 255, 255], ((y * w) + x) * 4);
            }
        }
        const out = heal(hurt, w, h, mask);
        assert.ok(out);
        let wrong = 0;
        for (let i = 0; i < out.box.width * out.box.height; i++) {
            const o = (((out.box.y + Math.floor(i / out.box.width)) * w) + out.box.x + (i % out.box.width)) * 4;
            wrong += Math.abs(out.data[i * 4] - stripes[o]) > 40 ? 1 : 0;
        }
        assert.ok(wrong < out.box.width * out.box.height * 0.06, String(wrong));
        assert.equal(heal(hurt, w, h, new Uint8Array(w * h)), null);
        assert.equal(heal(hurt, w, h, new Uint8Array(w * h).fill(1)), null);
    }]
];
