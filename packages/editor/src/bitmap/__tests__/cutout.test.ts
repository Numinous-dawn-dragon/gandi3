// @i18n-ignore-file
/** 抠图。跑法同 engine.test.ts。 */
import assert from 'node:assert/strict';
import {CutInput, CutOptions, DROP, KEEP, cutout} from '../model/cutout';
import {Graph} from '../model/maxflow';

const N = 120;
/** 在 N × N 上按位置给颜色；默认不透明。 */
const picture = (colour: (x: number, y: number) => readonly number[]): Uint8ClampedArray => {
    const out = new Uint8ClampedArray(N * N * 4);
    for (let i = 0; i < N * N; i++) {
        out.set([...colour(i % N, Math.floor(i / N)), 255].slice(0, 4), i * 4);
    }
    return out;
};
const cut = (pixels: Uint8ClampedArray, over: Partial<CutInput> = {}, options: Partial<CutOptions> = {}): ReturnType<typeof cutout> => cutout({
    pixels, width: N, height: N, area: null, marks: null, ...over, options: {power: 50, edge: 2, holes: false, pixel: false, ...options}
});
const at = (mask: Uint8Array, x: number, y: number): number => mask[(y * N) + x];
const spot = (kind: number, cx: number, cy: number, r: number): Uint8Array =>
    new Uint8Array(N * N).map((_, i) => (Math.hypot((i % N) - cx, Math.floor(i / N) - cy) <= r ? kind : 0));
const far = (x: number, y: number): number => Math.hypot(x - 60, y - 60);
/** 白底上黑描边的白脸。 */
const face = picture((x, y) => (far(x, y) > 30 && far(x, y) < 34 ? [0, 0, 0] : [255, 255, 255]));

export const cutting: [string, () => void][] = [
    ['最小割：和穷举的最小代价一样', () => {
        let seed = 7;
        const random = (n: number): number => {
            seed = (seed * 48271) % 2147483647;
            return seed % n;
        };
        for (let round = 0; round < 60; round++) {
            const n = 9;
            const pulls = Array.from({length: n}, () => [random(20), random(20)]);
            const links: [number, number, number][] = [];
            for (let i = 0; i < n; i++) {
                if (i % 3 < 2) links.push([i, i + 1, random(12)]);
                if (i < 6) links.push([i, i + 3, random(12)]);
            }
            const price = (keep: (i: number) => number): number =>
                pulls.reduce((sum, [k, d], i) => sum + (keep(i) ? d : k), 0) + links.reduce((sum, [a, b, c]) => sum + (keep(a) === keep(b) ? 0 : c), 0);
            const graph = new Graph(n, links.length);
            pulls.forEach(([k, d], i) => graph.pull(i, k, d));
            links.forEach(link => graph.link(...link));
            const got = graph.solve();
            let best = Infinity;
            for (let bits = 0; bits < 1 << n; bits++) best = Math.min(best, price(i => (bits >> i) & 1));
            assert.equal(price(i => got[i]), best);
        }
    }],
    ['纯色背景：去掉外面，描边里同色的脸留着；要去镂空时才去', () => {
        const kept = cut(face);
        assert.ok(kept.found);
        assert.equal(at(kept.mask, 5, 5), 0);
        assert.equal(at(kept.mask, 60, 60), 255);
        assert.equal(at(kept.mask, 60 + 32, 60), 255);
        assert.equal(at(cut(face, {}, {holes: true}).mask, 60, 60), 0);
        assert.equal(at(cut(face, {marks: spot(DROP, 60, 60, 5)}).mask, 60, 60), 0);
    }],
    ['边上的半透明反算得准，背景色不留在边上', () => {
        // 绿底红球，边上掺一半。
        const cover = (x: number, y: number): number => Math.min(1, Math.max(0, 30.5 - far(x, y)));
        const {mask, pixels} = cut(picture((x, y) => {
            const a = cover(x, y);
            return [Math.round(220 * a), Math.round(200 * (1 - a)), Math.round(40 * a)];
        }));
        for (let i = 0; i < N * N; i++) {
            const a = cover(i % N, Math.floor(i / N));
            assert.ok(Math.abs(mask[i] - (a * 255)) < 14, `${i % N},${Math.floor(i / N)} ${mask[i]} ${a * 255}`);
            if (a > 0.3) assert.ok(pixels[(i * 4) + 1] < 30);
        }
    }],
    ['照片：渐变带噪点的背景也分得开；涂「保留」「去除」算数', () => {
        const noise = (x: number, y: number): number => (((x * 37) + (y * 91) + (x * y * 13)) % 17) - 8;
        const pixels = picture((x, y) => {
            const n = noise(x, y);
            return far(x, y) < 30 ? [200 + n, 110 + n, 40 + n] : [40 + (x / 2) + n, 90 + (y / 2) + n, 150 + n];
        });
        const {mask, found} = cut(pixels);
        assert.ok(found);
        assert.equal(at(mask, 60, 60), 255);
        assert.equal(at(mask, 8, 100), 0);
        const wrong = mask.reduce((n, v, i) => n + ((v >= 128) === (far(i % N, Math.floor(i / N)) < 30) ? 0 : 1), 0);
        assert.ok(wrong < 120, String(wrong));
        const marked = cut(pixels, {marks: spot(KEEP, 15, 15, 6).map((v, i) => v || spot(DROP, 60, 60, 4)[i])}).mask;
        assert.equal(at(marked, 15, 15), 255);
        assert.equal(at(marked, 60, 60), 0);
    }],
    ['像素画只有留和不留；选区外面都去掉；已经抠好的图不动', () => {
        const hard = cut(picture((x, y) => (x > 30 && x < 90 && y > 30 && y < 90 ? [200, 60, 60] : [126, 200, 227])), {}, {pixel: true});
        assert.ok(hard.mask.every((v, i) => v === (i % N > 30 && i % N < 90 && i / N >= 31 && i / N < 90 ? 255 : 0)));
        const two = picture((x, y) => (Math.hypot(x - 30, y - 60) < 15 || Math.hypot(x - 90, y - 60) < 15 ? [200, 60, 60] : [255, 255, 255]));
        const half = cut(two, {area: new Uint8Array(N * N).map((_, i) => (i % N < 60 ? 255 : 0))}).mask;
        assert.equal(at(half, 30, 60), 255);
        assert.equal(at(half, 90, 60), 0);
        const done = picture((x, y) => (far(x, y) < 30 ? [200, 60, 60, 255] : [0, 0, 0, 0]));
        done.forEach((_, i) => {
            if (i % 4 === 3 && far((i >> 2) % N, Math.floor((i >> 2) / N)) >= 30) done[i] = 0;
        });
        assert.equal(cut(done).found, false);
    }]
];
