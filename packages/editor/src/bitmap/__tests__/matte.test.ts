// @i18n-ignore-file
/** 识别模型前后的缩放和去色。跑法同 engine.test.ts。 */
import assert from 'node:assert/strict';
import {enlarge, settle, shrunk, unmix} from '../model/matte';

const N = 240;
const n = 60;
const FORE = [210, 60, 40];
const BACK = [40, 90, 180];
/** 一个带细刺的圆：半径随角度来回变。 */
const cover = (x: number, y: number): number => {
    const [dx, dy] = [x - (N / 2), y - (N / 2)];
    return Math.min(1, Math.max(0, 70 + (12 * Math.sin(Math.atan2(dy, dx) * 24)) - Math.hypot(dx, dy) + 0.5));
};
const truth = Float32Array.from({length: N * N}, (_, i) => cover(i % N, Math.floor(i / N)));
const pixels = new Uint8ClampedArray(N * N * 4).map((_, p) => {
    const a = truth[p >> 2];
    return p % 4 === 3 ? 255 : Math.round((FORE[p % 4] * a) + (BACK[p % 4] * (1 - a)));
});
const whole = {x: 0, y: 0, width: N, height: N};

export const matting: [string, () => void][] = [
    ['缩成小图：平均色不变，透明处垫白，截一块时只看那一块', () => {
        const half = new Uint8ClampedArray(8 * 8 * 4).map((_, p) => [200, 100, 0, (p >> 2) % 8 < 4 ? 255 : 0][p % 4]);
        const all = shrunk(half, 8, {x: 0, y: 0, width: 8, height: 8}, 2, 2);
        assert.ok(all[0] < 215 && all[3] > 240 && all[4] > 230);
        assert.deepEqual([...shrunk(half, 8, {x: 4, y: 0, width: 4, height: 8}, 1, 1)], [255, 255, 255]);
        const same = shrunk(pixels, N, whole, N, N);
        assert.ok(same.every((v, i) => Math.abs(v - pixels[(Math.floor(i / 3) * 4) + (i % 3)]) < 0.01));
    }],
    ['粗遮罩贴着原图放大：细刺找得回来，比直接放大准得多', () => {
        const data = new Float32Array(n * n);
        for (let i = 0; i < N * N; i++) data[(Math.floor(i / N / 4) * n) + Math.floor((i % N) / 4)] += truth[i] / 16;
        const out = new Uint8Array(N * N);
        enlarge(pixels, N, whole, {data, width: n, height: n}, 2, out);
        const miss = (value: (i: number) => number): number => truth.reduce((sum, a, i) => sum + Math.abs(a - value(i)), 0);
        const plain = miss(i => data[(Math.floor(i / N / 4) * n) + Math.floor((i % N) / 4)]);
        assert.ok(miss(i => out[i] / 255) < plain * 0.35, `${miss(i => out[i] / 255)} ${plain}`);
        assert.equal(out[0], 0);
        assert.equal(out[(N / 2 * N) + (N / 2)], 255);
    }],
    ['碎块去掉、小洞补上，大洞留着', () => {
        const data = new Float32Array(40 * 40);
        const fill = (x: number, y: number, size: number, to: number): void => {
            for (let i = 0; i < size * size; i++) data[((y + Math.floor(i / size)) * 40) + x + (i % size)] = to;
        };
        fill(5, 5, 30, 0.9);
        fill(8, 8, 2, 0.1);
        fill(15, 15, 10, 0.1);
        fill(0, 0, 2, 0.8);
        settle({data, width: 40, height: 40});
        assert.deepEqual([data[0], data[(8 * 40) + 8], data[(18 * 40) + 18] < 0.5, data[(30 * 40) + 30] > 0.5], [0, 1, true, true]);
    }],
    ['半透明的边上去掉背景色，别处的像素不动', () => {
        const mask = Uint8Array.from(truth, a => Math.round(a * 255));
        const out = unmix(pixels, mask, N, N);
        truth.forEach((a, i) => {
            for (let c = 0; c < 3; c++) {
                if (a > 0.2 && a < 0.98) {
                    assert.ok(Math.abs(out[(i * 4) + c] - FORE[c]) < 12, `${a} ${out[(i * 4) + c]} ${FORE[c]}`);
                } else if (a === 0 || a === 1) {
                    assert.equal(out[(i * 4) + c], pixels[(i * 4) + c]);
                }
            }
            assert.equal(out[(i * 4) + 3], 255);
        });
    }]
];
