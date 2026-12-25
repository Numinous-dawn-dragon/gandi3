// @i18n-ignore-file
/** 笔刷混合模式、局部处理、图案、辅助线、新效果和滤镜、PS 笔刷。跑法同 engine.test.ts。 */
import assert from 'node:assert/strict';
import {readAbr} from '../io/abr';
import {applyAdjust} from '../model/adjust';
import {applyEffects} from '../model/effects';
import {Filter, runFilter} from '../model/filter';
import {along, axisToward, guideFor, withKind} from '../model/guides';
import {enlarged, patternsOf} from '../model/pattern';
import {InkStyle, inkMask, paintInk} from '../model/stroke';
import {Surface} from '../model/surface';

const N = 16;
const solid = (rgba: number[], inside: (x: number, y: number) => boolean = () => true): Uint8ClampedArray => {
    const data = new Uint8ClampedArray(N * N * 4);
    for (let i = 0; i < N * N; i++) {
        if (inside(i % N, Math.floor(i / N))) data.set(rgba, i * 4);
    }
    return data;
};
const at = (data: Uint8ClampedArray, x: number, y: number): number[] => [...data.slice(((y * N) + x) * 4, (((y * N) + x) * 4) + 4)];
const lay = (under: Uint8ClampedArray, over: Partial<InkStyle>): Uint8ClampedArray => {
    const surface = Surface.from(under, N, N);
    paintInk(surface, {mode: 'paint', colour: [100, 100, 100], opacity: 1, keepAlpha: false, selection: null, ...over},
        ink => inkMask(ink, new Uint8Array(N * N).fill(255)));
    return surface.read({x: 0, y: 0, width: N, height: N});
};
const left = (x: number): boolean => x < 8;

export const extra: [string, () => void][] = [
    ['笔刷混合：正片叠底按底色算，画在后面不碰已有像素', () => {
        const half = solid([200, 100, 50, 255], left);
        const multiplied = lay(half, {blend: 'multiply'});
        assert.deepEqual(at(multiplied, 2, 2), [78, 39, 20, 255]);
        assert.deepEqual(at(multiplied, 12, 2), [100, 100, 100, 255]);
        const behind = lay(half, {blend: 'behind'});
        assert.deepEqual(at(behind, 2, 2), [200, 100, 50, 255]);
        assert.deepEqual(at(behind, 12, 2), [100, 100, 100, 255]);
    }],
    ['局部处理：换成处理过的像素，按不透明度混，锁透明时不改透明度', () => {
        const made = (): Uint8ClampedArray => new Uint8ClampedArray(256 * 256 * 4).fill(0).map((_, i) => (i % 4 === 3 ? 255 : 0));
        assert.deepEqual(at(lay(solid([200, 100, 50, 255]), {mode: 'replace', made, opacity: 0.5}), 3, 3), [100, 50, 25, 255]);
        assert.equal(at(lay(solid([200, 100, 50, 128]), {mode: 'replace', made, keepAlpha: true}), 3, 3)[3], 128);
    }],
    ['图案：两种颜色、整数倍放大、铺满后处处对得上', () => {
        const brick = patternsOf([10, 20, 30], [200, 210, 220]).find(p => p.id === 'brick');
        assert.ok(brick);
        const {piece} = brick;
        const big = enlarged(piece, 3);
        assert.equal(big.width, piece.width * 3);
        assert.deepEqual([...big.data.slice(0, 4)], [...piece.data.slice(0, 4)]);
        const out = lay(solid([0, 0, 0, 0]), {source: {...piece, dx: 0, dy: 0, wrap: true}});
        for (let y = 0; y < N; y++) {
            for (let x = 0; x < N; x++) {
                const p = (((y % piece.height) * piece.width) + (x % piece.width)) * 4;
                assert.deepEqual(at(out, x, y), [...piece.data.slice(p, p + 4)]);
            }
        }
    }],
    ['辅助线：朝灭点走，等距是走两格升一格', () => {
        const one = {...guideFor(100, 100), kind: 'one' as const};
        const axis = axisToward(one, {x: 10, y: 80}, {x: 30, y: 62});
        assert.ok(axis);
        const end = along({x: 10, y: 80}, axis, {x: 30, y: 62});
        const [v] = one.points;
        assert.ok(Math.abs(((end.x - 10) * (v.y - 80)) - ((end.y - 80) * (v.x - 10))) < 1e-6);
        const iso = axisToward(withKind(one, 'iso', 100), {x: 0, y: 0}, {x: 10, y: 4});
        assert.ok(iso && Math.abs((iso.y / iso.x) - 0.5) < 1e-9);
        assert.equal(axisToward(guideFor(9, 9), {x: 0, y: 0}, {x: 5, y: 5}), null);
    }],
    ['渐变叠加按内容的大小走，半透明时两头一样浓；斜面朝光的亮、背光的暗', () => {
        const box = (x: number, y: number): boolean => x >= 4 && x < 12 && y >= 2 && y < 14;
        const area = {x: 4, y: 2, width: 8, height: 12};
        const down = solid([9, 9, 9, 255], box);
        applyEffects(down, N, N, [{type: 'gradient', colour: [0, 0, 0], to: [240, 120, 0], opacity: 1, angle: 90}], area);
        assert.deepEqual([2, 7, 13].map(y => at(down, 6, y)[0]), [10, 110, 230]);
        assert.equal(at(down, 1, 1)[3], 0);
        const half = solid([0, 0, 0, 255], box);
        applyEffects(half, N, N, [{type: 'gradient', colour: [200, 0, 0], to: [0, 0, 200], opacity: 0.5, angle: 0}], area);
        assert.ok(Math.abs(at(half, 4, 5)[0] - 94) < 3 && Math.abs(at(half, 11, 5)[2] - 94) < 3 && Math.abs(at(half, 11, 5)[0] - 6) < 3);
        for (const smooth of [true, false]) {
            const block = solid([100, 100, 100, 255], box);
            applyEffects(block, N, N, [{type: 'bevel', colour: [255, 255, 255], shade: [0, 0, 0], opacity: 1, size: 2, angle: -135, smooth}]);
            assert.ok(at(block, 4, 7)[0] > 150 && at(block, 7, 2)[0] > 150 && at(block, 11, 7)[0] < 60 && at(block, 7, 13)[0] < 60, String(smooth));
            assert.equal(at(block, 7, 7)[0], 100);
        }
    }],
    ['效果：颜色叠加只染已有像素，内阴影在里面，八向描边补上拐角', () => {
        const box = (x: number, y: number): boolean => x >= 5 && x < 11 && y >= 5 && y < 11;
        const overlay = solid([10, 20, 30, 128], box);
        applyEffects(overlay, N, N, [{type: 'overlay', colour: [255, 0, 0], opacity: 1}]);
        assert.deepEqual(at(overlay, 6, 6), [255, 0, 0, 128]);
        assert.equal(at(overlay, 1, 1)[3], 0);
        const inner = solid([200, 200, 200, 255], box);
        applyEffects(inner, N, N, [{type: 'inner', colour: [0, 0, 0], opacity: 1, dx: 2, dy: 2, blur: 0}]);
        assert.deepEqual(at(inner, 5, 5), [0, 0, 0, 255]);
        assert.deepEqual(at(inner, 9, 9), [200, 200, 200, 255]);
        for (const corners of [false, true]) {
            const outline = solid([200, 200, 200, 255], box);
            applyEffects(outline, N, N, [{type: 'outline', colour: [0, 0, 0], opacity: 1, size: 1, side: 'outside', smooth: false, corners}]);
            assert.equal(at(outline, 4, 5)[3], 255);
            assert.equal(at(outline, 4, 4)[3], corners ? 255 : 0);
        }
    }],
    ['新滤镜：平的地方不变，杂点去得掉，法线朝外', () => {
        const flat = {width: N, height: N, data: solid([120, 130, 140, 255])};
        const run = (filter: Filter, data = flat.data): Uint8ClampedArray => runFilter({...flat, data}, filter);
        assert.deepEqual(at(run({type: 'wave', amount: 2, length: 8, angle: 0}), 8, 8), [120, 130, 140, 255]);
        assert.deepEqual(at(run({type: 'twirl', angle: 2, radius: 1}), 8, 8), [120, 130, 140, 255]);
        const spotted = flat.data.slice();
        spotted.set([255, 0, 0, 255], ((7 * N) + 7) * 4);
        assert.deepEqual(at(run({type: 'median', radius: 1}, spotted), 7, 7), [120, 130, 140, 255]);
        assert.deepEqual(at(run({type: 'normal', strength: 2}), 8, 8), [128, 128, 255, 255]);
        const dark = run({type: 'halftone', size: 6, angle: 0, colour: [0, 0, 0]}, solid([0, 0, 0, 255]));
        assert.ok(dark.filter((_, i) => i % 4 === 3).every(a => a === 255));
        const white = run({type: 'halftone', size: 6, angle: 0, colour: [0, 0, 0]}, solid([255, 255, 255, 255]));
        assert.ok(white.filter((_, i) => i % 4 === 3).every(a => a === 0));
        assert.ok(at(run({type: 'vignette', amount: 1, size: 0.6}), 0, 0)[0] < 20);
        const swapped = solid([200, 60, 60, 255]);
        applyAdjust(swapped, null, {type: 'replace', from: [205, 60, 60], to: [60, 60, 200], tolerance: 10});
        assert.deepEqual(at(swapped, 0, 0), [55, 60, 200, 255]);
    }],
    ['PS 笔刷：读出笔尖和间距，坏文件不抛错', () => {
        const row = [(1 - 20) & 255, 255];
        const u16 = (n: number): number[] => [(n >> 8) & 255, n & 255];
        const u32 = (n: number): number[] => [...u16(n >>> 16), ...u16(n & 65535)];
        const tip = [...u32(0), ...u32(0), ...u32(12), ...u32(20), ...u16(8), 1, ...Array.from({length: 12}, () => u16(2)).flat(),
            ...Array.from({length: 12}, () => row).flat()];
        const body = [...u32(0), ...u16(30), 0, ...u16(0), ...u16(0), ...u16(12), ...u16(20), ...tip];
        const file = Uint8Array.from([...u16(1), ...u16(1), ...u16(2), ...u32(body.length), ...body]);
        const [brush] = readAbr(file, '方') ?? [];
        assert.equal(brush.size, 20);
        assert.equal(brush.spacing, 0.3);
        assert.ok(brush.tip !== 'round' && brush.tip.data[(16 * brush.tip.size) + 16] === 255 && brush.tip.data[16] === 0);
        assert.equal(readAbr(file.slice(0, 40), '断'), null);
        assert.equal(readAbr(Uint8Array.from([0, 99, 1, 2, 3]), '别的'), null);
    }]
];
