// @i18n-ignore-file
/** 选区、变换、涂抹、停笔成形、调色、内置笔刷。跑法同 engine.test.ts。 */
import assert from 'node:assert/strict';
import {BrushPath, baseBrush, Brush} from '../model/brush';
import {adjust, paletteFrom, parseHex, replaceColour, toHex} from '../model/colour';
import {BUILTIN} from '../model/library';
import {combine, edgesOf, ellipsePoints, feather, grow, invert, polygonMask, rectPoints, selectionOf, Selection} from '../model/select';
import {recognise} from '../model/shape';
import {Smudge} from '../model/smudge';
import {paintInk, PixelLine, rampOf, stampDabs} from '../model/stroke';
import {Surface, SurfaceEdit} from '../model/surface';
import {boxQuad, drop, isConvex, lift, mapQuad, resized, warp} from '../model/transform';

const W = 60;
const area = (s: Selection | null): number => (s ? s.mask.reduce((n, v) => n + (v / 255), 0) : 0);
const rect = (x0: number, y0: number, x1: number, y1: number): Uint8Array =>
    polygonMask(rectPoints({x: x0, y: y0}, {x: x1, y: y1}), W, W, false);

/** 每个像素都不一样的一层，任何错位都看得出来。 */
const marked = (): Surface => {
    const data = new Uint8ClampedArray(W * W * 4);
    for (let y = 10; y < 30; y++) {
        for (let x = 5; x < 45; x++) {
            data.set([x * 5, y * 8, (x + y) * 3, 120 + x], ((y * W) + x) * 4);
        }
    }
    return Surface.from(data, W, W);
};
const all = {x: 0, y: 0, width: W, height: W};

export const tools: [string, () => void][] = [
    ['选区：加减交、反选、扩展、羽化、边线', () => {
        const a = selectionOf(rect(10, 10, 30, 30), W) as Selection;
        const b = rect(20, 20, 40, 40);
        assert.deepEqual(a.box, {x: 10, y: 10, width: 20, height: 20});
        assert.equal(area(combine(a, b, 'add', W)), 700);
        assert.equal(area(combine(a, b, 'subtract', W)), 300);
        assert.equal(area(combine(a, b, 'intersect', W)), 100);
        assert.equal(combine(a, rect(50, 50, 55, 55), 'intersect', W), null);
        assert.equal(area(invert(a, W, W)), 3600 - 400);
        assert.deepEqual(grow(a, W, 3, false)?.box, {x: 7, y: 7, width: 26, height: 26});
        assert.deepEqual(grow(a, W, -3, false)?.box, {x: 13, y: 13, width: 14, height: 14});
        const soft = feather(a, W, 4) as Selection;
        assert.ok(Math.abs(area(soft) - 400) < 8, `羽化后面积 ${area(soft)}`);
        assert.ok(soft.mask[(20 * W) + 10] > 60 && soft.mask[(20 * W) + 10] < 200);
        assert.equal(edgesOf(a, W).length, 16);
        const round = area(selectionOf(polygonMask(ellipsePoints({x: 10, y: 10}, {x: 50, y: 50}), W, W, true), W));
        assert.ok(Math.abs(round - (Math.PI * 400)) < 6, `圆面积 ${round}`);
    }],
    ['变换：整数平移、翻转、转 90° 逐像素不变', () => {
        for (const sampling of ['nearest', 'smooth', 'sharp'] as const) {
            const surface = marked();
            const before = surface.read(all);
            const edit = new SurfaceEdit(surface);
            const up = lift(edit, null) as NonNullable<ReturnType<typeof lift>>;
            assert.deepEqual(up.box, {x: 5, y: 10, width: 40, height: 20});
            assert.equal(surface.bounds(), null);
            const moved = mapQuad(boxQuad(up.box), p => ({x: p.x + 7, y: p.y - 4}));
            drop(edit, warp(up.piece, moved, sampling, W, W) as NonNullable<ReturnType<typeof warp>>);
            const after = surface.read({x: 7, y: -4, width: W, height: W});
            for (let y = 10; y < 30; y++) {
                for (let x = 5; x < 45; x++) {
                    for (let c = 0; c < 4; c++) {
                        const i = (((y * W) + x) * 4) + c;
                        assert.ok(Math.abs(after[i] - before[i]) <= (sampling === 'nearest' ? 0 : 1), `${sampling} ${x},${y}`);
                    }
                }
            }
        }
        const {piece, box} = lift(new SurfaceEdit(marked()), null) as NonNullable<ReturnType<typeof lift>>;
        const [a, b, c, d] = boxQuad(box);
        const flipped = warp(piece, [b, a, d, c], 'nearest', W, W);
        assert.deepEqual([...(flipped as NonNullable<typeof flipped>).data.slice(0, 4)], [...piece.data.slice(39 * 4, 40 * 4)]);
        const turned = warp(piece, [{x: 40, y: 5}, {x: 40, y: 45}, {x: 20, y: 45}, {x: 20, y: 5}], 'nearest', W, W);
        assert.deepEqual((turned as NonNullable<typeof turned>).box, {x: 20, y: 5, width: 20, height: 40});
        assert.deepEqual([...(turned as NonNullable<typeof turned>).data.slice(19 * 4, 20 * 4)], [...piece.data.slice(0, 4)]);
        assert.equal(isConvex([a, b, d, c]), false);
    }],
    ['变换：缩小不漏线、只动选区里的、改尺寸', () => {
        const lines = new Uint8ClampedArray(W * W * 4);
        for (let y = 0; y < W; y++) {
            for (let x = 0; x < W; x += 5) {
                lines[(((y * W) + x) * 4) + 3] = 255;
            }
        }
        const small = warp({width: W, height: W, data: lines},
            boxQuad({x: 0, y: 0, width: 6, height: 6}), 'smooth', W, W) as NonNullable<ReturnType<typeof warp>>;
        const ink = small.data.reduce((n, v, i) => n + (i % 4 === 3 ? v / 255 : 0), 0);
        assert.ok(ink > 4 && ink < 11, `缩小后墨量 ${ink}，应接近 7.2`);

        const surface = marked();
        const edit = new SurfaceEdit(surface);
        lift(edit, selectionOf(rect(5, 10, 25, 30), W));
        assert.deepEqual(surface.bounds(), {x: 25, y: 10, width: 20, height: 20});
        const twice = resized(marked(), boxQuad({x: 0, y: 0, width: 120, height: 120}), 120, 120, 'nearest');
        assert.deepEqual(twice.bounds(), {x: 10, y: 20, width: 80, height: 40});
    }],
    ['涂抹：把颜色拖过界，不带黑边', () => {
        const surface = new Surface(100, 40);
        const edit = new SurfaceEdit(surface);
        edit.write({x: 0, y: 0, width: 50, height: 40}, new Uint8ClampedArray(50 * 40 * 4).map((_, i) => [255, 80, 0, 255][i % 4]));
        const brush: Brush = {...baseBrush, id: 'b', name: '', group: ''};
        const path = new BrushPath(brush, {size: 16, smoothing: 0, hasPressure: false, seed: 1});
        const smudge = new Smudge(edit, brush, 16, {strength: 0.9, selection: null, keepAlpha: false});
        for (let x = 30; x <= 80; x += 2) {
            smudge.add(path.add({x, y: 20, pressure: 1, time: x}));
        }
        const [r, g, b, a] = surface.read({x: 58, y: 20, width: 1, height: 1});
        assert.ok(a > 40 && r > 245 && Math.abs(g - 80) < 8 && b < 8, `${r},${g},${b},${a}`);
        assert.equal(surface.read({x: 58, y: 2, width: 1, height: 1})[3], 0);
    }],
    ['停笔成形：直线、圆、矩形、三角形，乱画不认', () => {
        const wobble = (points: {x: number; y: number}[], closed: boolean): {x: number; y: number}[] => {
            const out: {x: number; y: number}[] = [];
            for (let i = 0; i + (closed ? 0 : 1) < points.length; i++) {
                const p = points[i];
                const q = points[(i + 1) % points.length];
                for (let n = 0; n < 24; n++) {
                    const t = n / 24;
                    out.push({
                        x: p.x + ((q.x - p.x) * t) + (Math.sin((i * 24) + n) * 2.5),
                        y: p.y + ((q.y - p.y) * t) + (Math.cos(((i * 24) + n) * 1.7) * 2.5)
                    });
                }
            }
            return out;
        };
        assert.equal(recognise(wobble([{x: 0, y: 0}, {x: 200, y: 90}], false))?.kind, 'line');
        const square = recognise(wobble([{x: 0, y: 0}, {x: 200, y: 8}, {x: 205, y: 130}, {x: 4, y: 126}], true));
        assert.equal(square?.kind, 'polygon');
        assert.equal(square?.points[0].y, square?.points[1].y);
        const triangle = recognise(wobble([{x: 100, y: 0}, {x: 200, y: 170}, {x: 0, y: 160}], true));
        assert.deepEqual([triangle?.kind, triangle?.points.length], ['polygon', 3]);
        const circle = Array.from({length: 90}, (_, i) => ({
            x: 100 + (Math.cos(i / 14) * (80 + (Math.sin(i) * 3))), y: 100 + (Math.sin(i / 14) * (77 + (Math.cos(i * 2) * 3)))
        }));
        const round = recognise(circle);
        assert.equal(round?.kind, 'ellipse');
        const xs = (round as NonNullable<typeof round>).points.map(p => p.x);
        assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - 157) < 8);
        const scribble = Array.from({length: 200}, (_, i) => ({x: 100 + (Math.sin(i / 5) * 90), y: i}));
        assert.equal(recognise(scribble), null);
    }],
    ['调色、替换颜色、取色板、色阶明暗', () => {
        assert.deepEqual([toHex(255, 0, 77), [...parseHex('#ff004d')]], ['#ff004d', [255, 0, 77]]);
        const one = (r: number, g: number, b: number): Uint8ClampedArray => new Uint8ClampedArray([r, g, b, 255]);
        const same = one(200, 90, 40);
        adjust(same, null, {hue: 0, saturation: 0, lightness: 0, contrast: 0});
        assert.deepEqual([...same], [200, 90, 40, 255]);
        const turned = one(255, 0, 0);
        adjust(turned, null, {hue: 120, saturation: 0, lightness: 0, contrast: 0});
        assert.deepEqual([...turned], [0, 255, 0, 255]);
        const grey = one(200, 90, 40);
        adjust(grey, null, {hue: 0, saturation: -100, lightness: 0, contrast: 0});
        assert.ok(grey[0] === grey[1] && grey[1] === grey[2]);
        const swapped = new Uint8ClampedArray([100, 100, 100, 255, 110, 100, 100, 255, 200, 0, 0, 255]);
        replaceColour(swapped, null, [100, 100, 100], [20, 30, 200], 16);
        assert.deepEqual([...swapped], [20, 30, 200, 255, 30, 30, 200, 255, 200, 0, 0, 255]);
        assert.deepEqual(paletteFrom(swapped, 8), ['#1e1ec8', '#141ec8', '#c80000'].sort((a, b) => {
            const luma = (h: string): number => parseHex(h).reduce((n, v, i) => n + (v * [0.3, 0.59, 0.11][i]), 0);
            return luma(a) - luma(b);
        }));

        const surface = Surface.from(new Uint8ClampedArray([50, 0, 0, 255, 100, 0, 0, 255, 9, 9, 9, 255, 0, 0, 0, 0]), 4, 1);
        const ramp = rampOf([[50, 0, 0], [100, 0, 0], [200, 0, 0]], 1);
        paintInk(surface, {mode: 'shade', colour: [0, 0, 0], opacity: 1, keepAlpha: false, selection: null, ramp}, ink => {
            const pen = new PixelLine(ink, {size: 1, shape: 'square', dither: false, clean: false});
            [0, 3, 0].forEach(x => pen.to(x, 0));
        });
        assert.deepEqual([...surface.read({x: 0, y: 0, width: 4, height: 1})],
            [100, 0, 0, 255, 200, 0, 0, 255, 9, 9, 9, 255, 0, 0, 0, 0]);
    }],
    ['内置笔刷：id 不重复，每一支都画得出东西', () => {
        assert.equal(new Set(BUILTIN.map(b => b.id)).size, BUILTIN.length);
        for (const brush of BUILTIN) {
            const surface = new Surface(300, 200);
            paintInk(surface, {mode: 'paint', colour: [0, 0, 0], opacity: 1, keepAlpha: false, selection: null}, ink => {
                if (brush.pixel) {
                    const pen = new PixelLine(ink, {size: brush.size, clean: true, ...brush.pixel});
                    pen.to(50, 100);
                    pen.to(250, 100);
                    return;
                }
                const path = new BrushPath(brush, {size: brush.size, smoothing: 0, hasPressure: false, seed: 5});
                for (let x = 50; x <= 250; x += 5) {
                    path.add({x, y: 100, pressure: 1, time: x});
                }
                path.finish();
                stampDabs(ink, brush, path.dabs);
            });
            const data = surface.read({x: 0, y: 0, width: 300, height: 200});
            const ink = data.reduce((n, v, i) => n + (i % 4 === 3 ? v / 255 : 0), 0);
            assert.ok(ink > 60, `${brush.name} 只画出 ${ink.toFixed(1)}`);
        }
    }]
];
