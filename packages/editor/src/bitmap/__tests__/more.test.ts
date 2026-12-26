// @i18n-ignore-file
/** 蒙版、调整图层、效果、滤镜、渐变、调色板、像素画法、液化、混色和仿制。跑法同 engine.test.ts。 */
import assert from 'node:assert/strict';
import {STRAIGHT, applyAdjust, curveAt} from '../model/adjust';
import {BLENDS, Blend} from '../model/blend';
import {Brush, BrushPath, baseBrush} from '../model/brush';
import {parseHex, toHsv, fromHsv} from '../model/colour';
import {BitmapDoc, Layer, flattenDoc, paintLayer} from '../model/doc';
import {Filter, mixBy, runFilter} from '../model/filter';
import {bayer, renderGradient} from '../model/gradient';
import {Liquify} from '../model/liquify';
import {PALETTES, rampBetween, rampFrom, readPalette, swapExact, toPalette, writeGpl} from '../model/palette';
import {ImageStamp, ellipseCells, fillRows, rectCells, snapLine} from '../model/pixel';
import {edgesOf, loopsOf, selectionOf} from '../model/select';
import {Smudge} from '../model/smudge';
import {nearestSegment, splineThrough} from '../model/spline';
import {Ink, paintInk, stampDabs} from '../model/stroke';
import {Surface, SurfaceEdit} from '../model/surface';
import {warp} from '../model/transform';

const N = 40;
const fill = (box: [number, number, number, number], colour: number[]): Surface => {
    const data = new Uint8ClampedArray(N * N * 4);
    for (let y = box[1]; y < box[3]; y++) {
        for (let x = box[0]; x < box[2]; x++) {
            data.set(colour, ((y * N) + x) * 4);
        }
    }
    return Surface.from(data, N, N);
};
const docOf = (...layers: Layer[]): BitmapDoc => ({
    width: N, height: N, pixel: false, cell: 1, layers, active: layers[0].id, palette: [], centre: {x: 0, y: 0}
});
const px = (data: Uint8ClampedArray, x: number, y: number): number[] => [...data.slice(((y * N) + x) * 4, (((y * N) + x) * 4) + 4)];
const near = (a: number[], b: number[], slack: number, what = ''): void =>
    a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= slack, `${what} ${a} ≠ ${b}`));
const base = {visible: true, locked: false, opacity: 1, blend: 'normal' as const, clip: false};

export const more: [string, () => void][] = [
    ['蒙版遮住、停用后露出；调整图层只改颜色、可剪贴', () => {
        const red = paintLayer('红', fill([5, 5, 35, 35], [200, 40, 40, 255]));
        const mask = fill([5, 5, 20, 35], [0, 0, 0, 255]);
        const masked = flattenDoc(docOf({...red, mask}));
        assert.equal(px(masked, 10, 10)[3], 0);
        assert.deepEqual(px(masked, 25, 10), [200, 40, 40, 255]);
        assert.deepEqual(px(flattenDoc(docOf({...red, mask, maskOff: true})), 10, 10), [200, 40, 40, 255]);
        const blue = paintLayer('蓝', fill([0, 0, 40, 40], [0, 0, 250, 255]));
        const invert: Layer = {...base, id: 'a', name: '反相', kind: 'adjust', adjust: {type: 'invert'}, clip: true};
        const flat = flattenDoc(docOf(invert, red, blue));
        assert.deepEqual(px(flat, 10, 10), [55, 215, 215, 255]);
        assert.deepEqual(px(flat, 1, 1), [0, 0, 250, 255]);
        near(px(flattenDoc(docOf({...invert, clip: false, opacity: 0.5}, blue)), 1, 1), [128, 128, 128, 255], 2);
    }],
    ['效果：描边、投影、发光；分块重画和整张一致', () => {
        const box = paintLayer('块', fill([15, 15, 25, 25], [255, 255, 255, 255]), {effects: [
            {type: 'shadow', colour: [0, 0, 0], opacity: 1, dx: 6, dy: 6, blur: 0},
            {type: 'outline', colour: [255, 0, 0], opacity: 1, size: 2, side: 'outside', smooth: false},
            {type: 'glow', colour: [0, 255, 0], opacity: 0.8, size: 4}
        ]});
        const doc = docOf(box);
        const flat = flattenDoc(doc);
        assert.deepEqual(px(flat, 13, 20), [255, 0, 0, 255]);
        assert.deepEqual(px(flat, 20, 20), [255, 255, 255, 255]);
        assert.equal(px(flat, 30, 30)[3], 255);
        const part = flattenDoc(doc, {x: 22, y: 12, width: 9, height: 14});
        for (let y = 0; y < 14; y++) {
            for (let x = 0; x < 9; x++) {
                near([...part.slice(((y * 9) + x) * 4, (((y * 9) + x) * 4) + 4)], px(flat, 22 + x, 12 + y), 1, `${x},${y}`);
            }
        }
    }],
    ['27 种混合模式都在范围里，关键几种算得对', () => {
        const ids = BLENDS.flat().map(b => b.id);
        assert.equal(new Set(ids).size, ids.length);
        assert.equal(ids.length, 27);
        const mix = (blend: Blend, u: number[], o: number[]): number[] => px(flattenDoc(docOf(
            paintLayer('上', fill([0, 0, 40, 40], o), {blend}), paintLayer('下', fill([0, 0, 40, 40], u)))), 3, 3);
        for (const id of ids) {
            mix(id, [200, 100, 0, 255], [50, 255, 128, 255]).forEach(v => assert.ok(v >= 0 && v <= 255, id));
        }
        near(mix('linear', [100, 100, 100, 255], [200, 128, 10, 255]), [245, 101, 0, 255], 1, '线性光');
        near(mix('subtract', [100, 100, 100, 255], [30, 100, 200, 255]), [70, 0, 0, 255], 1, '减去');
        near(mix('darker', [100, 100, 100, 255], [255, 0, 0, 255]), [255, 0, 0, 255], 1, '深色');
    }],
    ['调色：曲线过点且单调，色阶、反相、渐变映射、直线曲线不变色', () => {
        const at = curveAt([{x: 0, y: 0}, {x: 0.3, y: 0.7}, {x: 0.6, y: 0.72}, {x: 1, y: 1}]);
        assert.ok(Math.abs(at(0.3) - 0.7) < 1e-9);
        for (let i = 1; i <= 100; i++) {
            assert.ok(at(i / 100) >= at((i - 1) / 100) - 1e-9);
        }
        const run = (colour: number[], adjust: Parameters<typeof applyAdjust>[2]): number[] => {
            const data = new Uint8ClampedArray([...colour, 255]);
            applyAdjust(data, null, adjust);
            return [...data.slice(0, 3)];
        };
        assert.deepEqual(run([12, 130, 251], {type: 'curves', rgb: STRAIGHT, r: STRAIGHT, g: STRAIGHT, b: STRAIGHT}), [12, 130, 251]);
        near(run([50, 150, 100], {type: 'levels', black: 50, gamma: 1, white: 150, low: 0, high: 255}), [0, 255, 128], 1);
        assert.deepEqual(run([10, 20, 30], {type: 'invert'}), [245, 235, 225]);
        assert.deepEqual(run([10, 200, 90], {type: 'balance', shadows: [0, 0, 0], middle: [0, 0, 0], lights: [0, 0, 0]}), [10, 200, 90]);
        near(run([128, 128, 128], {type: 'map', stops: [{at: 0, colour: [0, 0, 0]}, {at: 1, colour: [255, 0, 100]}]}), [128, 0, 50], 1);
        assert.deepEqual(run([200, 200, 200], {type: 'threshold', at: 128}), [255, 255, 255]);
    }],
    ['滤镜：都跑得通，模糊不带黑边，位移绕回来，线稿叠回白底不变', () => {
        const data = fill([10, 10, 30, 30], [240, 60, 20, 255]).read({x: 0, y: 0, width: N, height: N});
        const piece = {width: N, height: N, data};
        const soft = runFilter(piece, {type: 'blur', radius: 6});
        near(px(soft, 9, 20).slice(0, 3), [240, 60, 20], 3, '模糊边缘');
        assert.ok(px(soft, 9, 20)[3] > 20 && px(soft, 9, 20)[3] < 200);
        const moved = runFilter(piece, {type: 'offset', dx: 20, dy: 0});
        assert.equal(px(moved, 0, 20)[3], 255);
        assert.equal(px(moved, 15, 20)[3], 0);
        assert.deepEqual(runFilter({...piece, data: moved}, {type: 'offset', dx: -20, dy: 0}), data);
        const grey = new Uint8ClampedArray([200, 150, 90, 255]);
        const line = runFilter({width: 1, height: 1, data: grey}, {type: 'lines'});
        near([0, 1, 2].map(c => (line[c] * line[3] / 255) + 255 - line[3]), [200, 150, 90], 2, '线稿');
        const others: Filter[] = [
            {type: 'motion', angle: 0.5, distance: 8}, {type: 'sharpen', amount: 1, radius: 2}, {type: 'mosaic', size: 6},
            {type: 'noise', amount: 0.2, mono: true, seed: 1}, {type: 'bloom', amount: 1, radius: 6},
            {type: 'chroma', distance: 3, angle: 0}, {type: 'outline', colour: [0, 0, 0], size: 1, side: 'outside', smooth: false}
        ];
        for (const filter of others) {
            assert.notDeepEqual(runFilter(piece, filter), data, filter.type);
        }
        const half = mixBy(data, soft, new Uint8Array(N * N).map((_, i) => (i % N < 20 ? 255 : 0)));
        assert.deepEqual(px(half, 30, 20), px(data, 30, 20));
        near(px(half, 9, 20), px(soft, 9, 20), 1);
    }],
    ['渐变：两头颜色对，抖动只用色标的颜色、比例对', () => {
        const stops = [{at: 0, colour: parseHex('#000000'), alpha: 1}, {at: 1, colour: parseHex('#ffffff'), alpha: 1}];
        const box = {x: 0, y: 0, width: N, height: N};
        const line = {from: {x: 0, y: 0}, to: {x: N, y: 0}, stops, repeat: 'none' as const};
        const smooth = renderGradient({...line, kind: 'linear', dither: 0}, box, null, N).data;
        near(px(smooth, 0, 5), [3, 3, 3, 255], 2);
        near(px(smooth, 20, 5), [131, 131, 131, 255], 2);
        for (const size of [2, 4, 8] as const) {
            const seen = new Set(Array.from({length: size * size}, (_, i) => bayer(size, i % size, Math.floor(i / size))));
            assert.equal(seen.size, size * size);
            const dots = renderGradient({...line, kind: 'linear', dither: size}, box, null, N).data;
            const white = dots.reduce((n, v, i) => n + (i % 4 === 0 && v === 255 ? 1 : 0), 0);
            assert.ok(dots.every((v, i) => i % 4 === 3 || v === 0 || v === 255));
            assert.ok(Math.abs((white / (N * N)) - 0.5) < 0.06, `${size}: ${white}`);
        }
        for (const kind of ['reflect', 'radial', 'angle', 'diamond'] as const) {
            renderGradient({...line, kind, dither: 0, repeat: 'mirror'}, box, null, N).data.forEach(v => assert.ok(v >= 0));
        }
    }],
    ['调色板：各种文件读得出，转板、整板换色、色阶', () => {
        const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
        const pico = PALETTES[0].colours;
        PALETTES.forEach(p => p.colours.forEach(c => assert.match(c, /^#[0-9a-f]{6}$/)));
        assert.equal(PALETTES[2].colours.length, 32);
        assert.deepEqual(readPalette(bytes(writeGpl('x', pico))), pico);
        assert.deepEqual(readPalette(bytes('JASC-PAL\r\n0100\r\n2\r\n255 0 77\r\n0 0 0\r\n')), ['#ff004d', '#000000']);
        assert.deepEqual(readPalette(bytes('FF004D\n#00e436\n')), ['#ff004d', '#00e436']);
        assert.equal(readPalette(bytes('hello')), null);
        const ase = Buffer.alloc(12 + 6 + 2 + 2 + 18);
        ase.write('ASEF', 0, 'latin1');
        ase.writeUInt32BE(1, 8);
        ase.writeUInt16BE(1, 12);
        ase.writeUInt32BE(22, 14);
        ase.writeUInt16BE(1, 18);
        ase.write('RGB ', 22, 'latin1');
        [1, 0, 0.5].forEach((v, i) => ase.writeFloatBE(v, 26 + (i * 4)));
        assert.deepEqual(readPalette(new Uint8Array(ase)), ['#ff0080']);

        const grey = new Uint8ClampedArray(64 * 64 * 4).map((_, i) => (i % 4 === 3 ? 255 : 128));
        for (const dither of ['none', 'bayer2', 'bayer4', 'bayer8', 'diffuse'] as const) {
            const data = grey.slice();
            toPalette(data, 64, ['#000000', '#ffffff'], dither);
            const white = data.reduce((n, v, i) => n + (i % 4 === 0 ? v / 255 : 0), 0) / 4096;
            assert.ok(data.every((v, i) => i % 4 === 3 || v === 0 || v === 255), dither);
            assert.ok(dither === 'none' || Math.abs(white - 0.5) < 0.06, `${dither} ${white}`);
        }
        const two = new Uint8ClampedArray([255, 0, 77, 255, 1, 2, 3, 255]);
        assert.equal(swapExact(two, new Map([[0xff004d, [9, 9, 9] as const]])), true);
        assert.deepEqual([...two], [9, 9, 9, 255, 1, 2, 3, 255]);
        const ramp = rampFrom('#c04040', 5);
        assert.equal(ramp[2], '#c04040');
        const value = ramp.map(c => toHsv(parseHex(c))[2]);
        assert.ok(value.every((v, i) => i === 0 || v > value[i - 1]));
        assert.deepEqual(rampBetween('#000000', '#ffffff', 3), ['#000000', '#808080', '#ffffff']);
        for (const c of ['#12ab7f', '#ff0001', '#7f7f80', '#0000ff']) {
            assert.deepEqual(fromHsv(...toHsv(parseHex(c))), [...parseHex(c)]);
        }
    }],
    ['像素画法：椭圆对称不断、等距线整齐、旋转不出新颜色、彩色笔刷', () => {
        for (const [w, h] of [[0, 0], [1, 1], [2, 2], [7, 7], [8, 5], [15, 4], [3, 20], [1, 9], [9, 1]]) {
            const cells = ellipseCells({x: 0, y: 0}, {x: w, y: h});
            const keys = new Set(cells.map(c => `${c.x},${c.y}`));
            assert.ok(cells.every(c => c.x >= 0 && c.y >= 0 && c.x <= w && c.y <= h), `${w}×${h} 出界`);
            assert.ok(cells.every(c => keys.has(`${w - c.x},${c.y}`) && keys.has(`${c.x},${h - c.y}`)), `${w}×${h} 不对称`);
            assert.equal(new Set(cells.map(c => c.y)).size, h + 1, `${w}×${h} 缺行`);
            assert.equal(new Set(cells.map(c => c.x)).size, w + 1, `${w}×${h} 缺列`);
        }
        assert.equal(fillRows(rectCells({x: 4, y: 4}, {x: 0, y: 1})).length, 20);
        const iso = snapLine({x: 0, y: 0}, {x: 20, y: 11});
        assert.equal(iso.x + 1, (iso.y + 1) * 2);
        assert.deepEqual(snapLine({x: 3, y: 3}, {x: 20, y: 5}), {x: 20, y: 3});

        const colours = [[0, 0, 0, 255], [255, 0, 77, 255], [41, 173, 255, 255]];
        const data = new Uint8ClampedArray(16 * 16 * 4);
        for (let i = 0; i < 256; i++) {
            const [x, y] = [i % 16, Math.floor(i / 16)];
            data.set(colours[x === y || x === 15 - y ? 0 : x < 8 ? 1 : 2], i * 4);
        }
        const [c, s] = [Math.cos(0.5) * 8, Math.sin(0.5) * 8];
        const spin = (dx: number, dy: number): {x: number; y: number} => ({x: 20 + (dx * c) - (dy * s), y: 20 + (dx * s) + (dy * c)});
        const turned = warp({width: 16, height: 16, data}, [spin(-1, -1), spin(1, -1), spin(1, 1), spin(-1, 1)], 'pixel', N, N);
        const known = new Set(colours.map(String));
        const got = (turned as NonNullable<typeof turned>).data;
        for (let p = 0; p < got.length; p += 4) {
            assert.ok(got[p + 3] === 0 || known.has(String([...got.slice(p, p + 4)])));
        }
        const surface = new Surface(N, N);
        const edit = new SurfaceEdit(surface);
        const stamp = new ImageStamp(edit, {width: 2, height: 1, data: new Uint8ClampedArray([1, 2, 3, 255, 4, 5, 6, 255])}, false);
        stamp.to({x: 5, y: 5.5});
        stamp.to({x: 5, y: 9.5});
        assert.deepEqual([...surface.read({x: 4, y: 7, width: 2, height: 1})], [1, 2, 3, 255, 4, 5, 6, 255]);
    }],
    ['液化：推得动、恢复得回来', () => {
        const data = fill([10, 10, 20, 30], [200, 30, 30, 255]).read({x: 0, y: 0, width: N, height: N});
        const box = {x: 0, y: 0, width: N, height: N};
        const liquify = new Liquify({width: N, height: N, data});
        assert.deepEqual(liquify.render(box), data);
        for (let i = 0; i < 8; i++) {
            liquify.dab('push', 18 + i, 20, 1, 0, 9, 1);
        }
        assert.ok(px(liquify.render(box), 22, 20)[3] > 200);
        near(px(liquify.render(box), 22, 20).slice(0, 3), [200, 30, 30], 2);
        for (let i = 0; i < 40; i++) {
            liquify.dab('restore', 20, 20, 0, 0, 30, 1);
        }
        near([...liquify.render(box)], [...data], 3);
        (['twirl', 'untwirl', 'pinch', 'bloat'] as const).forEach(tool => liquify.dab(tool, 15, 15, 0, 0, 8, 1));
    }],
    ['液化：大笔刷推完换小笔刷，加密后画面不变；返回的范围盖得住所有变化', () => {
        const size = 300;
        const data = new Uint8ClampedArray(size * size * 4);
        for (let i = 0; i < size * size; i++) {
            data.set([(i % size) * 0.8, Math.floor(i / size) * 0.8, 90, 255], i * 4);
        }
        const all = {x: 0, y: 0, width: size, height: size};
        const liquify = new Liquify({width: size, height: size, data});
        for (let i = 0; i < 20; i++) {
            liquify.dab('push', 100 + (i * 5), 150, 5, 2, 130, 0.6);
        }
        const before = liquify.render(all);
        assert.ok(Math.abs(before[((150 * size) + 180) * 4] - data[((150 * size) + 180) * 4]) > 10);
        // 半径 4 要一个像素一个点
        const box = liquify.dab('push', 60, 70, 2, 0, 4, 1);
        const after = liquify.render(all);
        for (let i = 0; box && i < size * size; i++) {
            const [x, y] = [i % size, Math.floor(i / size)];
            if (x < box.x || y < box.y || x >= box.x + box.width || y >= box.y + box.height) {
                near([...after.subarray(i * 4, (i * 4) + 4)], [...before.subarray(i * 4, (i * 4) + 4)], 1);
            }
        }
        // 一块一块画和整张画一样
        assert.deepEqual([...liquify.render({x: 37, y: 41, width: 5, height: 1})], [...after.subarray(((41 * size) + 37) * 4, ((41 * size) + 42) * 4)]);
    }],
    ['笔刷：混色、仿制、图案、颜色变化、双重笔刷、湿边', () => {
        const brush = (over: Partial<Brush>): Brush => ({...baseBrush, id: 'b', name: '', group: '', spacing: 0.1, ...over});
        const drag = (b: Brush, y: number, extra = {}): BrushPath => {
            const path = new BrushPath(b, {size: 10, smoothing: 0, hasPressure: false, seed: 3, ...extra});
            for (let x = 4; x <= 36; x += 2) {
                path.add({x, y, pressure: 1, time: x});
            }
            path.finish();
            return path;
        };
        const blue = fill([20, 0, 40, 40], [0, 0, 255, 255]);
        const edit = new SurfaceEdit(blue);
        const mixer = brush({mix: {load: 0.05, strength: 0.8}});
        new Smudge(edit, mixer, 10, {strength: 0.8, selection: null, keepAlpha: false, paint: {colour: [255, 255, 0], load: 0.05}})
            .add(drag(mixer, 20).dabs);
        near([...blue.read({x: 8, y: 20, width: 1, height: 1})].slice(0, 3), [255, 255, 0], 3, '混色起笔');
        const [r, , b] = blue.read({x: 34, y: 20, width: 1, height: 1});
        assert.ok(r < 200 && b > 60, `混色末端 ${r},${b}`);

        const style = {mode: 'paint' as const, colour: [0, 0, 0] as const, opacity: 1, keepAlpha: false, selection: null};
        const cloned = fill([0, 0, 40, 12], [10, 200, 30, 255]);
        const data = cloned.read({x: 0, y: 0, width: N, height: N});
        paintInk(cloned, {...style, source: {width: N, height: N, data, dx: 0, dy: -24, wrap: false}},
            ink => stampDabs(ink, brush({}), drag(brush({}), 30).dabs));
        assert.deepEqual([...cloned.read({x: 20, y: 30, width: 1, height: 1})], [10, 200, 30, 255]);

        const tinted = brush({tint: {hue: 1, saturation: 0, value: 0, back: 0, perStroke: false}, spacing: 1.2});
        const leaves = new Surface(N, N);
        paintInk(leaves, style, ink => stampDabs(ink, tinted, drag(tinted, 20, {colour: [255, 0, 0]}).dabs));
        const seen = new Set([4, 16, 28].map(x => String([...leaves.read({x, y: 20, width: 1, height: 1})])));
        assert.equal(seen.size, 3);

        const dual = new Surface(N, N);
        paintInk(dual, {...style, wet: 0.6}, ink => {
            ink.second = new Ink(dual);
            stampDabs(ink, brush({}), drag(brush({}), 20).dabs);
            stampDabs(ink.second, brush({}), drag(brush({}), 20).dabs.filter(d => d.x < 15));
        });
        assert.equal(dual.read({x: 34, y: 20, width: 1, height: 1})[3], 0);
        near([dual.read({x: 10, y: 20, width: 1, height: 1})[3]], [102], 3, '湿边');
    }],
    ['曲线经过每个点，不打圈；点在线上找得到是哪一段', () => {
        const points = [{x: 0, y: 0}, {x: 10, y: 40}, {x: 12, y: 42}, {x: 90, y: 10}];
        const line = splineThrough(points);
        points.forEach(p => assert.ok(line.some(q => Math.hypot(p.x - q.x, p.y - q.y) < 1e-6), `经过 ${p.x},${p.y}`));
        assert.ok(line.every(q => q.x > -8 && q.x < 98 && q.y > -8 && q.y < 60), '没有冲出去');
        assert.equal(nearestSegment(points, false, {x: 60, y: 28}).segment, 2);
        assert.equal(splineThrough(points, true).length, points.length * 24);
        assert.deepEqual(splineThrough(points.slice(0, 2)), points.slice(0, 2));
    }],
    ['选区的边连成圈，中间有洞的是两圈', () => {
        const mask = new Uint8Array(N * N);
        for (let y = 5; y < 15; y++) {
            for (let x = 5; x < 15; x++) {
                mask[(y * N) + x] = x > 7 && x < 11 && y > 7 && y < 11 ? 0 : 255;
            }
        }
        const loops = loopsOf(edgesOf(selectionOf(mask, N) as NonNullable<ReturnType<typeof selectionOf>>, N));
        assert.equal(loops.length, 2);
        loops.forEach(loop => assert.equal(loop.length, 8, '四个角'));
    }],
    ['减色：像素画的透明只有两种，普通位图留着半透明', () => {
        const soft = (): Uint8ClampedArray => new Uint8ClampedArray([250, 10, 10, 90]);
        const [a, b] = [soft(), soft()];
        toPalette(a, 1, ['#ff0000', '#0000ff'], 'none');
        toPalette(b, 1, ['#ff0000', '#0000ff'], 'none', undefined, false);
        assert.deepEqual([a[3], [...b]], [0, [255, 0, 0, 90]]);
    }]
];
