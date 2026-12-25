import assert from 'node:assert/strict';
import {cleanSolid} from '../src/stage/solid/data.js';
import {Builder, GROUND, boxOf, build, pick, settle, uvOf} from '../src/stage/solid/geometry.js';
import {packMesh} from '../src/stage/solid/mesh.js';
import {cross, dot, sub} from '../src/stage/solid/vector.js';

const part = more => ({id: 'a', kind: 'box', at: [0, 0, 0], axes: GROUND, size: [40, 40, 40], sides: 24, taper: 1, colour: '#ffffff', faces: {}, ...more});
/** 封闭的面围出来的体积。面朝外才是正的，漏了面、朝向反了都会不对。 */
const volume = polys => polys.reduce((sum, {v}) => {
    for (let i = 1; i < v.length - 1; i++) sum += dot(v[0].p, cross(v[i].p, v[i + 1].p)) / 6;
    return sum;
}, 0);
const near = (got, want, slack, what) => assert.ok(Math.abs(got - want) <= slack, `${what}：${got}，该是 ${want}`);
const make = parts => new Builder().build(parts.map(one => settle(one, parts)));

const circle = 24 / 2 * Math.sin(2 * Math.PI / 24); // 半径 1 的 24 边形
near(volume(make([part()])), 64000, 1, '方块');
near(volume(make([part({taper: 0})])), 64000 / 3, 1, '收到尖的方块');
near(volume(make([part({kind: 'cylinder'})])), circle * 400 * 40, 1, '圆柱');
near(volume(make([part({kind: 'cone'})])), circle * 400 * 40 / 3, 1, '圆锥');
near(volume(make([part({kind: 'wedge'})])), 32000, 1, '斜坡');
near(volume(make([part({kind: 'prism'})])), 32000, 1, '屋顶');
near(volume(make([part({kind: 'sphere', sides: 48})])), 4 / 3 * Math.PI * 8000, 900, '球');
near(volume(make([part({kind: 'outline', path: [[-20, -20], [20, -20], [20, 0], [0, 0], [0, 20], [-20, 20]]})])), 1200 * 40, 1, '凹的轮廓');
near(volume(make([part({kind: 'voxel', size: [4, 4, 4], grid: [2, 2, 2], cells: '7A.', palette: ['#ff0000']})])), 56, 0.01, '方块模型');

const hollow = {id: 'b', kind: 'box', cut: 'a', wall: 5, on: 'top', size: [1, 1, 30], at: [0, 0, 0], axes: GROUND, sides: 24, taper: 1, faces: {}};
near(volume(make([part(), hollow])), 64000 - 30 * 30 * 30, 1, '从顶上掏空');
near(volume(make([part({size: [60, 60, 60]}), hollow])), 216000 - 50 * 50 * 30, 1, '外形改大，坑跟着变');
near(volume(make([part(), {...hollow, on: 'left', size: [1, 1, 41]}])), 64000 - 30 * 30 * 40, 1, '挖穿');
near(volume(make([part(), {...hollow, hidden: true}])), 64000, 1, '藏起来的坑不挖');
for (const kind of ['cylinder', 'sphere']) {
    const body = part({kind, size: [40, 40, 40]});
    const drill = part({id: 'b', cut: 'a', at: [0, 0, 41], axes: [[1, 0, 0], [0, -1, 0], [0, 0, -1]], size: [10, 10, 21]});
    const [whole, dug] = [volume(make([body])), volume(make([body, drill]))];
    near(whole - dug, kind === 'sphere' ? 1950 : 2000, 20, `${kind} 上打孔`);
}

const pair = make([part({at: [50, 0, 0], mirror: true})]);
near(volume(pair), 128000, 1, '左右各一份');
assert.deepEqual(boxOf(pair), {min: [-70, -20, 0], max: [70, 20, 40]});
const hit = pick(pair, [-50, -100, 10], [0, 1, 0]);
assert.deepEqual([hit.face, hit.flip, Math.round(hit.t)], ['front', true, 80]);

// 贴图：1:1 贴在正中，左上角就是图的左上角
const plain = {x: 0, y: 0, sx: 1, sy: 1, r: 0, repeat: false};
const {polys: [front], surfs} = build(part());
assert.deepEqual(uvOf(plain, surfs.front, 40, 40, front).map(uv => uv.map(Math.round)), [[0, 1], [1, 1], [1, 0], [0, 0]]);
assert.deepEqual(uvOf({...plain, r: 90}, surfs.front, 40, 40, front).map(uv => uv.map(Math.round)), [[1, 1], [1, 0], [0, 0], [0, 1]]);

// 导入的模型：一个四面体，存了再读还是它
const corners = [[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]];
const mesh = packMesh({
    at: corners.flat(), normals: corners.flatMap(() => [0, 0, 1]), uvs: [0, 0, 1, 0, 0, 2.5, -1, 0], indices: [0, 2, 1, 0, 1, 3, 0, 3, 2, 1, 2, 3],
    groups: [{face: 'skin', first: 0, count: 12}]
}, 'four');
const four = make([part({kind: 'mesh', mesh})]);
near(volume(four), 64000 / 6, 5, '导入的模型');
near(Math.max(...four.flatMap(({v}) => v.map(x => x.v))), 250, 0.1, '展开图超出 1 也对');

// 不可信的输入
assert.equal(cleanSolid({parts: 'x'}), null);
const cleaned = cleanSolid({version: 1, parts: [
    {kind: 'box', id: 'a', size: [NaN, -5, 1e9], colour: 'red', faces: {front: {layers: [{costume: 'c', sx: 0}, {x: 1}, null]}}},
    {kind: 'box', id: 'a'}, {kind: 'box', id: 'c', cut: '没有'}, {kind: 'evil'}, null, {kind: 'mesh'}, {kind: 'outline', path: [[0, 0]]}
]});
assert.deepEqual(cleaned.parts.map(({id}) => id), ['a', 'a+']);
assert.deepEqual([cleaned.parts[0].size, cleaned.parts[0].colour, cleaned.parts[0].faces.front.layers.length], [[32, 0.01, 20000], '#c9cdd6', 1]);
assert.ok(make(cleaned.parts).every(({n}) => n.every(Number.isFinite)) && sub([1, 1, 1], [1, 1, 1]).every(n => n === 0));
console.log('solid 过');
