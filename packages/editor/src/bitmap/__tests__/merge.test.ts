// @i18n-ignore-file
/** 多人同画的合并、网格变形、叠图层的缓存。跑法同 engine.test.ts。 */
import assert from 'node:assert/strict';
import {PileCache} from '../model/blend';
import {BrushPath, baseBrush} from '../model/brush';
import {BitmapDoc, GroupLayer, Layer, PaintLayer, findLayer, flattenDoc, paintLayer, patchLayer, replaceLayer} from '../model/doc';
import {reframe} from '../model/extent';
import {merge, sameDoc, snapshot} from '../model/merge';
import {Box, Surface, SurfaceEdit, clipBox, TILE} from '../model/surface';
import {meshOf, boxQuad, meshPoint, warp, warpMesh} from '../model/transform';

const N = 600;
const doc = (layers: Layer[]): BitmapDoc => ({
    width: N, height: N, pixel: false, cell: 1, layers, active: layers[0].id, palette: [], centre: {x: N / 2, y: N / 2}
});
const dot = (from: BitmapDoc, id: string, x: number, y: number, colour: number[]): BitmapDoc => {
    const next = snapshot(from);
    const edit = new SurfaceEdit((findLayer(next.layers, id) as PaintLayer).surface);
    edit.write({x, y, width: 4, height: 4}, Uint8ClampedArray.from({length: 64}, (_, i) => colour[i % 4]));
    edit.commit();
    return next;
};
const at = (d: BitmapDoc, id: string, x: number, y: number): number[] =>
    [...(findLayer(d.layers, id) as PaintLayer).surface.read({x, y, width: 1, height: 1})];
const [red, blue] = [[255, 0, 0, 255], [0, 0, 255, 255]];
const paper = (): BitmapDoc => doc([{...paintLayer('上', new Surface(N, N)), id: 'a'}, {...paintLayer('下', new Surface(N, N)), id: 'b'}]);
/** 两边互相合一次，结果要一样。 */
const both = (base: BitmapDoc, mine: BitmapDoc, theirs: BitmapDoc): BitmapDoc => {
    const [one, two] = [merge(base, mine, theirs), merge(base, theirs, mine)];
    assert.ok(sameDoc(one, two), '两边合出来不一样');
    return one;
};

export const merging: [string, () => void][] = [
    ['同画：同一层、同一块里各画各的，两笔都在', () => {
        const base = dot(paper(), 'a', 10, 10, [9, 9, 9, 255]);
        const out = both(base, dot(base, 'a', 20, 20, red), dot(base, 'a', 40, 20, blue));
        assert.deepEqual([at(out, 'a', 20, 20), at(out, 'a', 40, 20), at(out, 'a', 10, 10)], [red, blue, [9, 9, 9, 255]]);
    }],
    ['同画：擦掉的和画上的都算数，改过的层不会被对方删掉', () => {
        const base = dot(paper(), 'a', 10, 10, red);
        const wiped = dot(base, 'a', 10, 10, [0, 0, 0, 0]);
        assert.deepEqual(at(both(base, wiped, dot(base, 'a', 300, 300, blue)), 'a', 10, 10), [0, 0, 0, 0]);
        const gone = {...snapshot(base), active: 'b', layers: replaceLayer(base.layers, 'a', () => [])};
        assert.equal(findLayer(both(base, gone, dot(base, 'b', 0, 0, blue)).layers, 'a'), null);
        assert.ok(findLayer(both(base, gone, dot(base, 'a', 0, 0, blue)).layers, 'a'));
    }],
    ['同画：一个改名、一个调不透明度、一个新建图层再编组', () => {
        const base = paper();
        const mine = patchLayer(patchLayer(base, 'a', {name: '线稿'}), 'b', {opacity: 0.5});
        const extra = {...paintLayer('新', new Surface(N, N)), id: 'n'};
        const theirs = {...base, layers: replaceLayer(base.layers, 'b', b => [
            {id: 'g', kind: 'group', name: '组', visible: true, locked: false, opacity: 1, blend: 'normal', clip: false, children: [extra, b]} as GroupLayer
        ])};
        const out = both(base, mine, theirs);
        assert.equal(findLayer(out.layers, 'a')?.name, '线稿');
        const group = findLayer(out.layers, 'g') as GroupLayer;
        assert.deepEqual(group.children.map(l => l.id), ['n', 'b']);
        assert.equal(group.children[1].opacity, 0.5);
    }],
    ['同画：一边把画布往左上扩大了，另一边画的位置不跑', () => {
        const base = dot(paper(), 'a', 100, 100, red);
        const wide = dot(reframe(snapshot(base), 256, 256, N + 256, N + 256), 'a', 5, 5, blue);
        const out = both(base, dot(base, 'a', 200, 50, blue), wide);
        assert.equal(out.width, N + 256);
        assert.deepEqual([at(out, 'a', 356, 356), at(out, 'a', 456, 306), at(out, 'a', 5, 5)], [red, blue, blue]);
        assert.deepEqual(out.centre, {x: (N / 2) + 256, y: (N / 2) + 256});
    }],
    ['同画：撤销自己那一笔，别人后来画的留着', () => {
        const base = paper();
        const mine = dot(base, 'a', 20, 20, red);
        const now = dot(mine, 'a', 40, 20, blue);
        const undone = merge(mine, now, base);
        assert.deepEqual([at(undone, 'a', 20, 20), at(undone, 'a', 40, 20)], [[0, 0, 0, 0], blue]);
    }],
    ['网格变形：没动过控制点就和整体变换一样', () => {
        const data = Uint8ClampedArray.from({length: 40 * 30 * 4}, (_, i) => (i % 4 === 3 ? 255 : (i * 7) % 256));
        const piece = {width: 40, height: 30, data};
        const quad = boxQuad({x: 10, y: 20, width: 40, height: 30});
        const [plain, bent] = [warp(piece, quad, 'nearest', 100, 100), warpMesh(piece, meshOf(quad, 3), 'nearest', 100, 100)];
        assert.deepEqual(bent?.box, plain?.box);
        assert.deepEqual(bent?.data, plain?.data);
        const smooth = warpMesh({width: 40, height: 30, data: new Uint8ClampedArray(4800).fill(255)}, meshOf(quad, 2), 'sharp', 100, 100);
        const inside = new Surface(100, 100);
        const edit = new SurfaceEdit(inside);
        edit.write(smooth?.box as Box, smooth?.data as Uint8ClampedArray);
        assert.ok(inside.read({x: 12, y: 22, width: 36, height: 26}).every(v => v >= 254), '中间不能漏缝');
        const mesh = meshOf(quad, 2);
        const moved = {...mesh, points: mesh.points.map((p, i) => (i === 4 ? {x: 5, y: 9} : p))};
        const middle = meshPoint(moved, 0.5, 0.5);
        assert.ok(Math.hypot(middle.x - 5, middle.y - 9) < 1e-9);
    }],
    ['叠图层的缓存：和从头叠一模一样', () => {
        const noise = (seed: number): Surface => Surface.from(Uint8ClampedArray.from({length: N * N * 4}, (_, i) => ((i * seed) ^ (i >> 7)) & 255), N, N);
        const make = (over: Partial<PaintLayer>, seed: number): PaintLayer => paintLayer('x', noise(seed), over);
        for (const top of [[{}], [{blend: 'multiply' as const}], [{clip: true}, {}]]) {
            const layers: Layer[] = [...top.map((over, i) => make(over, 3 + i)), make({opacity: 0.7}, 11), make({clip: true, blend: 'screen'}, 13), make({}, 17)];
            const cache = new PileCache(layers, top.length);
            for (const box of [{x: 5, y: 9, width: 40, height: 30}, {x: 300, y: 260, width: 100, height: 200}]) {
                new Surface(N, N).eachTile(box, (key, x0, y0, x1, y1) => {
                    const part = {x: x0, y: y0, width: x1 - x0, height: y1 - y0};
                    const whole = clipBox({x: (key % 3) * TILE, y: Math.floor(key / 3) * TILE, width: TILE, height: TILE}, N, N) as Box;
                    const [a, b] = [cache.flatten(key, whole, part), flattenDoc(doc(layers), part)];
                    // 上面几层先合成一张，中间多一次取整，差 2 以内看不出来。
                    assert.ok(a.every((v, i) => Math.abs(v - b[i]) <= 2 || (a[(i | 3)] < 8 && b[(i | 3)] < 8)), JSON.stringify(top));
                });
            }
        }
    }],
    ['倾斜：笔放平时变大变淡，没有倾斜数据时不变', () => {
        const brush = {...baseBrush, id: '', name: '', group: '', tiltSize: 3, tiltFlow: 0.5};
        const run = (tilt?: number): {size: number; flow: number} => {
            const path = new BrushPath(brush, {size: 10, smoothing: 0, hasPressure: true, seed: 1});
            [0, 30, 60].forEach((x, i) => path.add({x, y: 0, pressure: 1, time: i * 9, ...(tilt === undefined ? {} : {tilt, lean: 1})}));
            return path.dabs[path.dabs.length - 1];
        };
        assert.equal(run().size, 10);
        assert.equal(run(1).size, 40);
        assert.equal(run(1).flow, 0.5);
    }]
];
