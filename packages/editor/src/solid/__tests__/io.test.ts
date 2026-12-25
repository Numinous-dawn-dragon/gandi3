// @i18n-ignore-file
import assert from 'node:assert/strict';
import {readSolidText, solidText} from '../io/text';
import {readVox} from '../io/vox';
import type {Picture} from '../io/pictures';

/** 文字写法和 .vox 的读取。几何在 packages/render/test/solid.test.mjs。 */

const picture = (id: string, name: string, cover: number): Picture => ({id, name, width: 60, height: 20, cover} as Picture);
const pictures = new Map([picture('c1', '石墙', 1), picture('c2', '窗', 0.5)].map(one => [one.id, one]));
const nameOf = (id: string): string | null => pictures.get(id)?.name ?? null;

const HOUSE = {parts: [
    {name: '墙', kind: 'box', size: [60, 40, 50], faces: {'*': '石墙', front: {layers: ['石墙', {costume: '窗', x: 8, glow: 'self', glowAt: 'dark'}]}, top: '#335577'}},
    {name: '洞', kind: 'cylinder', cut: '墙', wall: 4, on: 'top', size: [1, 1, 30]},
    {name: '柱', kind: 'box', at: [40, 0, 0], size: [6, 6, 30], turn: 45, mirror: true}
]};
const parts = readSolidText(JSON.stringify(HOUSE), pictures);
const [wall, hole, post] = parts;
assert.equal(hole.cut, wall.id, '名字换成编号');
assert.equal(wall.faces.back.layers?.[0].costume, 'c1');
assert.equal(wall.faces.back.layers?.[0].base, true, '不透明的图自动铺满');
assert.equal(wall.faces.front.layers?.length, 2, '写了名字的面不套用 "*"');
assert.equal(wall.faces.top.colour, '#335577');
assert.ok(Math.abs(post.axes[0][0] - Math.SQRT1_2) < 1e-5);
const text = solidText(parts, nameOf);
assert.equal(solidText(readSolidText(text, pictures), nameOf), text, '读回再写一个字不差');

// 写错的一次说全
assert.throws(() => readSolidText('{"parts": [{"kind": "box", "oops": 1, "faces": {"front": "没有"}}, {"kind": "ball"}]}', pictures), (error: Error) =>
    /oops/.test(error.message) && /没有/.test(error.message) && /parts\[1\]\.kind/.test(error.message));
assert.throws(() => readSolidText('{"parts": [{"kind": "box", "faces": {"lid": "石墙"}}]}', pictures), /lid.*front/);
assert.throws(() => readSolidText('{', pictures), /invalid JSON/);

// .vox：正中在原点上的小模型是一整块，超过 128 格的才切开
const vox = (size: [number, number, number], points: number[][]): ArrayBuffer => {
    const chunk = (name: string, body: Buffer): Buffer => {
        const head = Buffer.alloc(12);
        head.write(name, 0, 'latin1');
        head.writeInt32LE(body.length, 4);
        return Buffer.concat([head, body]);
    };
    const ints = (...list: number[]): Buffer => Buffer.from(new Int32Array(list).buffer);
    const file = Buffer.concat([Buffer.from('VOX '), ints(150), chunk('MAIN', Buffer.alloc(0)), chunk('SIZE', ints(...size)),
        chunk('XYZI', Buffer.concat([ints(points.length), Buffer.from(points.flat())]))]);
    return new Uint8Array(file).buffer;
};
const small = readVox(vox([4, 4, 4], [[0, 0, 0, 1], [3, 3, 3, 2]]));
assert.equal(small.length, 1);
assert.deepEqual([small[0].grid, small[0].corner, small[0].palette.length], [[4, 4, 4], [-2, -2, 0], 2]);
assert.equal(readVox(vox([200, 1, 1], [[0, 0, 0, 1], [199, 0, 0, 1]])).length, 2);
assert.throws(() => readVox(new ArrayBuffer(30)));
console.log('立体造型的读写测试通过');
