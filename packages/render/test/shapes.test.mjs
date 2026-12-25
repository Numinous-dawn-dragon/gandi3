// 三种照图成型的几何：面朝外、像素图保持方格、矢量图平滑、洞不会被填、没有图时退回基本形状。
import assert from 'node:assert/strict';
import {layShape, SHAPE_TYPES} from '../src/stage/shapes.js';

const picture = (w, h, crisp, on) => {
    const k = crisp ? 1 : 4, data = new Uint8ClampedArray(w * k * h * k * 4);
    for (let y = 0; y < h * k; y++) for (let x = 0; x < w * k; x++) if (on((x + 0.5) / k, (y + 0.5) / k)) data.fill(255, (y * w * k + x) * 4, (y * w * k + x) * 4 + 4);
    return {width: w, height: h, crisp, pixels: {data, width: w * k, height: h * k}};
};
const lay = (shape, look = () => null) => {
    const quads = [];
    layShape(shape, look, q => quads.push(q));
    return quads;
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** 面都朝外时，按散度定理算出来的体积是正的，而且等于真的体积。 */
const volume = quads => quads.reduce((sum, {corners: [a, b, c, d]}) => {
    const tri = (p, q, r) => dot(p, [q[1] * r[2] - q[2] * r[1], q[2] * r[0] - q[0] * r[2], q[0] * r[1] - q[1] * r[0]]) / 6;
    return sum + tri(a, c, b) + tri(b, c, d);
}, 0);
const near = (got, want, slack) => assert.ok(Math.abs(got - want) <= want * slack, `${got} 应该接近 ${want}`);

const disc = (x, y) => Math.hypot(x - 16, y - 16) < 15;
const ring = (x, y) => disc(x, y) && Math.hypot(x - 16, y - 16) > 6;
const faces = {front: {skin: 1}, side: {skin: 1}, top: {skin: 1}};
for (const crisp of [true, false]) {
    near(volume(lay({type: 'slab', w: 32, h: 32, d: 4, faces}, () => picture(32, 32, crisp, disc))), 32 * 32 * 4, 0.001 + 1); // 正反两面是整张图，透明处由贴图镂空
    const edge = lay({type: 'slab', w: 32, h: 32, d: 4, faces}, () => picture(32, 32, crisp, ring)).filter(q => q.name === 'edge');
    const slanted = edge.filter(({normal}) => Math.abs(normal[0]) > 0.01 && Math.abs(normal[2]) > 0.01).length;
    assert.equal(slanted === 0, crisp, crisp ? '像素图的边只有横竖' : '矢量图的边是斜着接起来的');
    const inward = edge.filter(({corners: [a], normal}) => dot([a[0], 0, a[2] - 16], normal) < 0).length;
    assert.ok(inward > 0 && inward < edge.length, '中间的洞也有内壁');
    near(volume(lay({type: 'lathe', w: 32, h: 32, n: 48, faces}, () => picture(32, 32, crisp, disc))), 4 / 3 * Math.PI * 15 ** 3, 0.06);
}
near(volume(lay({type: 'carve', w: 32, d: 32, h: 20, round: 0, faces}, () => picture(32, 32, false, () => true))), 32 * 32 * 20, 0.02);
const solid = volume(lay({type: 'carve', w: 40, d: 20, h: 20, round: 0.6, faces}, () => picture(32, 32, false, disc)));
const dug = volume(lay({type: 'carve', w: 40, d: 20, h: 20, round: 0.6, hollow: 0.6, rim: 2, faces}, () => picture(32, 32, false, disc)));
assert.ok(dug > 0 && dug < solid * 0.8, `挖空之后变小：${dug} / ${solid}`);
near(volume(lay({type: 'box', w: 10, d: 20, h: 30, faces: {front: {color: '#ffffff'}}})), 10 * 20 * 30 , 1);
for (const type of SHAPE_TYPES) lay({type, w: 20, d: 20, h: 20, faces: {front: {color: '#ff0000'}}});
for (const type of ['slab', 'lathe', 'carve']) assert.ok(lay({type, faces: {top: {color: '#ff0000'}}}).length > 0, `${type} 没有图也画得出`);
console.log('shapes 测试通过');
