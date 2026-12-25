// 方块模型：存取往返、只画露在外面的面、面都朝外、并面之后面积不变。
import assert from 'node:assert/strict';
import {meshVoxels, packVoxels, unpackVoxels} from '../src/stage/voxels.js';
import {layShape} from '../src/stage/shapes.js';

const make = (w, d, h, on) => {
    const cells = new Uint16Array(w * d * h);
    for (let z = 0; z < h; z++) for (let y = 0; y < d; y++) for (let x = 0; x < w; x++) cells[x + w * (y + d * z)] = on(x, y, z);
    return {w, d, h, cells};
};
const minus = (a, b) => a.map((n, i) => n - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a.reduce((sum, n, i) => sum + n * b[i], 0);
/** 露在外面的面一格一格数。 */
const bare = ({w, d, h, cells}) => {
    const at = (x, y, z) => (x < 0 || y < 0 || z < 0 || x >= w || y >= d || z >= h ? 0 : cells[x + w * (y + d * z)]);
    let n = 0;
    for (let z = 0; z < h; z++) for (let y = 0; y < d; y++) for (let x = 0; x < w; x++) if (at(x, y, z)) for (const [a, b, c] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) if (!at(x + a, y + b, z + c)) n++;
    return n;
};

assert.equal(meshVoxels(make(5, 4, 3, () => 1)).length, 6, '一整块只有六个面');
let seed = 7;
const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
for (let round = 0; round < 20; round++) {
    const grid = make(1 + Math.floor(random() * 9), 1 + Math.floor(random() * 9), 1 + Math.floor(random() * 9), () => (random() < 0.5 ? 0 : 1 + Math.floor(random() * 3)));
    const quads = meshVoxels(grid);
    let area = 0;
    let volume = 0;
    for (const {corners: [tl, tr, bl, br], normal} of quads) {
        const facing = cross(minus(br, tl), minus(tr, bl));
        assert.ok(dot(facing, normal) > 0, '四个角的次序和朝向对得上');
        const size = Math.hypot(...facing) / 2;
        area += size;
        volume += dot(tl, normal) * size / 3;
    }
    assert.equal(Math.round(area), bare(grid));
    assert.equal(Math.round(volume), grid.cells.filter(Boolean).length, '面都朝外，围出来的体积就是方块数');
    const palette = ['#aa0000', '#00aa00', '#0000aa'];
    const packed = packVoxels(grid.w, grid.d, grid.h, grid.cells, palette);
    const back = unpackVoxels(packed);
    assert.equal(back.problem, null);
    assert.deepEqual([...back.cells].map(i => i && back.palette[i - 1]), [...grid.cells].map(i => i && palette[i - 1]));
}
// 颜色多过字母也存得下
const many = make(20, 10, 1, (x, y) => x + y * 20 + 1);
const colors = Array.from({length: 200}, (_, i) => `#${(i + 1000).toString(16).padStart(6, '0')}`);
assert.deepEqual([...unpackVoxels(packVoxels(20, 10, 1, many.cells, colors)).cells], [...many.cells]);
assert.match(unpackVoxels({w: 2, d: 1, h: 1, palette: ['#ffffff'], cells: '3A'}).problem, /3 cells/);
assert.match(unpackVoxels({w: 2, d: 1, h: 1, palette: ['#ffffff'], cells: 'AB'}).problem, /no colour/);

// 摆到世界里：x y 是正面底边的正中，和方盒一样
const points = [];
layShape({type: 'voxel', w: 4, d: 2, h: 3, size: 2, x: 10, y: 5, z: 1, palette: ['#ffffff'], cells: '24A'}, () => null, ({corners, face, plain}) => {
    assert.deepEqual([face, plain], [{color: '#ffffff'}, true]);
    points.push(...corners);
});
assert.deepEqual([0, 1, 2].map(k => [Math.min(...points.map(p => p[k])), Math.max(...points.map(p => p[k]))]), [[6, 14], [5, 9], [1, 7]]);

const big = make(96, 32, 28, (x, y, z) => (((x - 48) / 48) ** 2 + ((y - 16) / 16) ** 2 + ((z - 28) / 28) ** 2 < 1 ? 1 + (x * 7 + y * 3 + z) % 5 : 0));
const start = performance.now();
const quads = meshVoxels(big);
const first = performance.now() - start;
let best = Infinity;
for (let i = 0; i < 8; i++) {
    const t = performance.now();
    meshVoxels(big);
    best = Math.min(best, performance.now() - t);
}
console.log(`voxels 测试通过；${big.cells.filter(Boolean).length} 个方块拼成 ${quads.length} 个面，第一次 ${first.toFixed(0)} 毫秒，之后 ${best.toFixed(1)} 毫秒`);
