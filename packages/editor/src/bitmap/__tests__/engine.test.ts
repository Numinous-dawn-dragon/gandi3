// @i18n-ignore-file
/**
 * 绘制引擎的纯算法测试，不开浏览器。
 *
 * 跑法（在 packages/editor 里）：node src/bitmap/__tests__/run.mjs
 */
import assert from 'node:assert/strict';
import {Surface, SurfaceEdit, TILE} from '../model/surface';
import {BrushPath, Brush, baseBrush} from '../model/brush';
import {Ink, InkStyle, PixelLine, paintInk, settleInk, stampDabs} from '../model/stroke';
import {BitmapDoc, History, flattenDoc, paintLayer, paintable, patchLayer} from '../model/doc';
import {distanceSquared, pickArea} from '../model/fill';
import {run as source} from './source.test';
import {tools} from './tools.test';
import {more} from './more.test';
import {extra} from './extra.test';
import {cli} from './cli.test';
import {formats} from './formats.test';
import {formats2} from './formats2.test';
import {sai} from './sai.test';
import {extent} from './extent.test';
import {merging} from './merge.test';
import {cutting} from './cutout.test';
import {matting} from './matte.test';
import {planes} from './plane.test';
import {desks} from './layout.test';

const cases: [string, () => void][] = [];
const test = (name: string, run: () => void): void => {
    cases.push([name, run]);
};

const red: InkStyle = {mode: 'paint', colour: [255, 0, 0], opacity: 1, keepAlpha: false, selection: null};
const brush = (over: Partial<Brush> = {}): Brush => ({...baseBrush, id: 'b', name: 'b', group: 'g', ...over});
const at = (surface: Surface, x: number, y: number): number[] => [...surface.read({x, y, width: 1, height: 1})];
const solid = (width: number, height: number, colour: number[]): Surface => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i++) {
        data[i] = colour[i % 4];
    }
    return Surface.from(data, width, height);
};
const line = (b: Brush, size: number, x0: number, y0: number, x1: number, y1: number, smoothing = 0): BrushPath => {
    const path = new BrushPath(b, {size, smoothing, hasPressure: false, seed: 1});
    for (let i = 0; i <= 20; i++) {
        path.add({x: x0 + ((x1 - x0) * i / 20), y: y0 + ((y1 - y0) * i / 20), pressure: 1, time: i * 8});
    }
    return path;
};
const docOf = (...layers: BitmapDoc['layers'][number][]): BitmapDoc => ({
    width: 8, height: 8, pixel: false, cell: 1, layers, active: layers[0].id, palette: [], centre: {x: 4, y: 4}
});

test('读写跨块，空块不占内存', () => {
    const surface = new Surface(600, 600);
    const edit = new SurfaceEdit(surface);
    edit.write({x: TILE - 1, y: TILE - 1, width: 2, height: 2}, new Uint8ClampedArray(16).fill(200));
    edit.commit();
    assert.equal(surface.tiles.size, 4);
    assert.deepEqual(at(surface, TILE, TILE), [200, 200, 200, 200]);
    assert.deepEqual(surface.bounds(), {x: TILE - 1, y: TILE - 1, width: 2, height: 2});
});

test('一笔之内反复涂不超过不透明度', () => {
    const surface = new Surface(100, 40);
    const b = brush({flow: 0.3, spacing: 0.05});
    paintInk(surface, {...red, opacity: 0.5}, ink => {
        for (let i = 0; i < 6; i++) {
            stampDabs(ink, b, line(b, 20, 20, 20, 80, 20).dabs);
        }
    });
    const alpha = at(surface, 50, 20)[3];
    assert.ok(Math.abs(alpha - 128) <= 1, `alpha ${alpha}`);
});

test('硬边笔画多密都留着抗锯齿', () => {
    const [from, to] = [[20, 20], [180, 97]];
    const long = Math.hypot(to[0] - from[0], to[1] - from[1]);
    for (const over of [{spacing: 0.06}, {spacing: 0.02}, {spacing: 0.02, flow: 0.4}]) {
        const surface = new Surface(200, 120);
        const b = brush(over);
        paintInk(surface, red, ink => stampDabs(ink, b, line(b, 9, from[0], from[1], to[0], to[1]).dabs));
        let worst = 0;
        for (let x = 60; x < 140; x++) {
            for (let y = 0; y < 120; y++) {
                const off = Math.abs(((x + 0.5 - from[0]) * (to[1] - from[1])) - ((y + 0.5 - from[1]) * (to[0] - from[0]))) / long;
                worst = Math.max(worst, Math.abs((at(surface, x, y)[3] / 255) - Math.min(1, Math.max(0, 5 - off))));
            }
        }
        assert.ok(worst < 0.12, `${JSON.stringify(over)} 差 ${worst.toFixed(2)}`);
    }
});

test('边画边合和一次画完结果相同', () => {
    const b = brush({hardness: 0.4, flow: 0.5});
    const path = line(b, 24, 10, 10, 280, 60);
    const whole = new Surface(300, 80);
    paintInk(whole, {...red, opacity: 0.7}, ink => stampDabs(ink, b, path.dabs));
    const live = new Surface(300, 80);
    const ink = new Ink(live);
    const edit = new SurfaceEdit(live);
    path.dabs.forEach(dab => {
        stampDabs(ink, b, [dab]);
        settleInk(edit, ink, {...red, opacity: 0.7});
    });
    edit.commit();
    const all = {x: 0, y: 0, width: 300, height: 80};
    assert.deepEqual(live.read(all), whole.read(all));
});

test('印章间距和鼠标事件的疏密无关', () => {
    const b = brush({spacing: 0.25});
    const sparse = new BrushPath(b, {size: 20, smoothing: 0, hasPressure: false, seed: 1});
    [0, 100, 200].forEach((x, i) => sparse.add({x, y: 0, pressure: 1, time: i * 16}));
    sparse.finish();
    const dense = line(b, 20, 0, 0, 200, 0);
    dense.finish();
    assert.ok(Math.abs(sparse.dabs.length - dense.dabs.length) <= 1, `${sparse.dabs.length} / ${dense.dabs.length}`);
    for (let i = 1; i < dense.dabs.length; i++) {
        assert.ok(Math.abs(dense.dabs[i].x - dense.dabs[i - 1].x - 5) < 0.01);
    }
});

test('稳定器抬笔时补到手的位置，收笔变细', () => {
    const steady = line(brush(), 10, 0, 0, 200, 0, 1);
    assert.ok(steady.dabs[steady.dabs.length - 1].x < 150);
    steady.finish();
    assert.ok(steady.dabs[steady.dabs.length - 1].x > 198);
    const tapered = line(brush({taperOut: 5}), 10, 0, 0, 200, 0);
    assert.equal(tapered.finish().redraw, true);
    assert.ok(tapered.dabs[tapered.dabs.length - 1].size < 2);
    assert.equal(tapered.dabs[Math.floor(tapered.dabs.length / 2)].size, 10);
});

test('锁透明、选区、橡皮', () => {
    const locked = new Surface(20, 20);
    paintInk(locked, red, ink => new PixelLine(ink, {size: 1, shape: 'square', dither: false, clean: false}).to(3, 3));
    const wide = (ink: Ink): void => new PixelLine(ink, {size: 9, shape: 'square', dither: false, clean: false}).to(4, 4);
    paintInk(locked, {...red, colour: [0, 0, 255], keepAlpha: true}, wide);
    assert.deepEqual(at(locked, 3, 3), [0, 0, 255, 255]);
    assert.equal(at(locked, 4, 4)[3], 0);

    const chosen = new Surface(20, 20);
    const selection = new Uint8Array(400);
    selection[(4 * 20) + 4] = 255;
    paintInk(chosen, {...red, selection}, wide);
    assert.deepEqual(chosen.bounds(), {x: 4, y: 4, width: 1, height: 1});

    paintInk(chosen, {...red, mode: 'erase'}, wide);
    assert.equal(chosen.tiles.size, 0);
});

test('像素笔：斜线不断、去拐角、不误擦交叉处', () => {
    const draw = (clean: boolean, points: number[][]): Surface => {
        const surface = new Surface(16, 16);
        paintInk(surface, red, ink => {
            const pen = new PixelLine(ink, {size: 1, shape: 'square', dither: false, clean});
            points.forEach(([x, y]) => pen.to(x, y));
        });
        return surface;
    };
    const stairs = [[0, 0], [1, 0], [1, 1], [2, 1], [2, 2]];
    assert.equal(at(draw(false, stairs), 1, 0)[3], 255);
    const cleaned = draw(true, stairs);
    assert.equal(at(cleaned, 1, 0)[3], 0);
    [0, 1, 2].forEach(i => assert.equal(at(cleaned, i, i)[3], 255));
    // 先横着经过 (1,0)，再让它当一次拐角：第一次画的不能被擦掉。
    assert.equal(at(draw(true, [[0, 0], [5, 0], [5, 5], [0, 5], [0, 0], [1, 0], [1, 1]]), 1, 0)[3], 255);
});

test('混合、剪贴、隐藏的底', () => {
    const under = paintLayer('底', solid(8, 8, [200, 100, 50, 255]));
    const over = paintLayer('上', solid(8, 8, [128, 128, 128, 255]), {blend: 'multiply'});
    assert.deepEqual([...flattenDoc(docOf(over, under)).slice(0, 4)], [100, 50, 25, 255]);

    const dot = new Surface(8, 8);
    paintInk(dot, red, ink => new PixelLine(ink, {size: 1, shape: 'square', dither: false, clean: false}).to(2, 2));
    const base = paintLayer('底', dot);
    const clipped = paintLayer('剪', solid(8, 8, [0, 255, 0, 255]), {clip: true});
    const flat = flattenDoc(docOf(clipped, base));
    assert.deepEqual([...flat.slice(((2 * 8) + 2) * 4, (((2 * 8) + 2) * 4) + 4)], [0, 255, 0, 255]);
    assert.equal(flat[3], 0);
    assert.ok(flattenDoc(docOf(clipped, {...base, visible: false})).every(v => v === 0));
});

test('撤销重做同时恢复像素和图层设置', () => {
    const layer = paintLayer('图层', new Surface(8, 8));
    const doc = docOf(layer);
    const history = new History();
    const patch = paintInk(layer.surface, red,
        ink => new PixelLine(ink, {size: 1, shape: 'square', dither: false, clean: false}).to(1, 1));
    history.push(doc, doc, [patch]);
    const faded = patchLayer(doc, layer.id, {opacity: 0.5});
    history.push(doc, faded);
    assert.equal(history.undo(), doc);
    assert.equal(at(layer.surface, 1, 1)[3], 255);
    history.undo();
    assert.equal(layer.surface.tiles.size, 0);
    history.redo();
    assert.equal(at(layer.surface, 1, 1)[3], 255);
    assert.equal(history.redo(), faded);
});

test('画不上时说得出是哪一层挡着', () => {
    const inner = paintLayer('线稿', new Surface(8, 8));
    const group = {
        id: 'g', kind: 'group' as const, name: '组', visible: true, locked: true, opacity: 1,
        blend: 'normal' as const, clip: false, children: [inner]
    };
    const found = paintable({...docOf(group), active: inner.id});
    assert.ok('why' in found && found.why === 'locked' && found.at?.name === '组');
    assert.ok('layer' in paintable(docOf(inner)));
});

/** 40 × 40 的方框，右边开一个 gap 宽的口。 */
const boxWithGap = (gap: number): Uint8ClampedArray => {
    const data = new Uint8ClampedArray(60 * 60 * 4);
    const ink = (x: number, y: number): void => {
        data[(((y * 60) + x) * 4) + 3] = 255;
    };
    for (let i = 10; i < 50; i++) {
        ink(i, 10);
        ink(i, 49);
        ink(10, i);
        if (i < 28 || i >= 28 + gap) {
            ink(49, i);
        }
    }
    return data;
};
const area = (data: Uint8ClampedArray, gap: number, grow = 0): Uint8Array =>
    pickArea(data, 60, 60, 25, 25, {tolerance: 0, contiguous: true, gap, grow, smooth: false}) as Uint8Array;
const count = (mask: Uint8Array): number => mask.reduce((n, v) => n + (v ? 1 : 0), 0);

test('油漆桶：封口、不漏角、压到线下', () => {
    assert.equal(count(area(boxWithGap(0), 0)), 38 * 38);
    // 有口子、不封：漏到外面去。
    assert.ok(count(area(boxWithGap(4), 0)) > 2000);
    const closed = area(boxWithGap(4), 6);
    assert.equal(closed[0], 0);
    for (let y = 11; y < 49; y++) {
        for (let x = 11; x < 49; x++) {
            assert.equal(closed[(y * 60) + x], 255, `${x},${y}`);
        }
    }
    const grown = area(boxWithGap(0), 0, 1);
    assert.equal(grown[(25 * 60) + 10], 255);
    assert.equal(grown[(25 * 60) + 9], 0);
});

test('距离场和逐点硬算一致', () => {
    const target = new Uint8Array(17 * 11);
    [5, 40, 90, 160].forEach(i => {
        target[i] = 1;
    });
    const fast = distanceSquared(target, 17, 11);
    fast.forEach((value, i) => {
        const slow = Math.min(...[5, 40, 90, 160].map(j =>
            (((i % 17) - (j % 17)) ** 2) + ((Math.floor(i / 17) - Math.floor(j / 17)) ** 2)));
        assert.equal(value, slow);
    });
});

let failed = 0;
for (const [name, run] of [...cases, ...tools, ...more, ...extra, ...extent, ...merging, ...cutting, ...matting, ...planes, ...desks]) {
    try {
        run();
        console.log(`通过  ${name}`);
    } catch (error) {
        failed++;
        console.log(`失败  ${name}\n      ${(error as Error).message.split('\n').slice(0, 6).join('\n      ')}`);
    }
}

const timed = (name: string, run: () => void): void => {
    const from = performance.now();
    run();
    console.log(`耗时  ${name}  ${(performance.now() - from).toFixed(1)} ms`);
};
{
    const surface = new Surface(2048, 2048);
    const b = brush({hardness: 0.5});
    const path = line(b, 100, 100, 100, 1900, 1900);
    const ink = new Ink(surface);
    const edit = new SurfaceEdit(surface);
    timed(`100 像素笔刷，${path.dabs.length} 个印章`, () => stampDabs(ink, b, path.dabs));
    timed('合进图层', () => settleInk(edit, ink, red));
    timed('2048 见方油漆桶，封口 6', () =>
        pickArea(new Uint8ClampedArray(2048 * 2048 * 4), 2048, 2048, 5, 5,
            {tolerance: 0, contiguous: true, gap: 6, grow: 2, smooth: true}));
}
source().then(cli).then(formats).then(formats2).then(sai).catch((error: Error) => {
    failed++;
    console.log(`失败  图层源\n      ${error.message.split('\n').slice(0, 6).join('\n      ')}`);
}).finally(() => {
    if (failed) {
        process.exitCode = 1;
    }
});
