// @i18n-ignore-file
import assert from 'node:assert/strict';
import {deflateSync} from 'node:zlib';
import {readFbx} from '../io/fbx';
import {readTga} from '../io/image';
import {readObj} from '../io/obj';
import type {Decode, Model} from '../io/trimesh';
import {cloned, dropOf, duplicate, freshName, groupOf, grouped, magnet, makePart, renameGroup, ungrouped, wholeOf, zoomed} from '../model/edit';
import {press, stampOf} from '../ui/gestures';
import {SolidSession} from '../ui/session';
import {Part, SceneMaker, V3, cleanSolid, cross, dot, settle, sub} from '../model/geometry';
import {HOME, Lens, above} from '../model/lens';

/** .obj、.fbx、.tga 的读取，和移动时的对齐。文件都是这里现拼的。 */

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const files: Record<string, Uint8Array> = {};
const nearby = async (path: string): Promise<Uint8Array | null> => files[path.split(/[\\/]/).pop()?.toLowerCase() ?? ''] ?? null;
const decode: Decode = async (bytes, name) => ({name, bytes, format: 'png', holes: /leaf/.test(name)});
/** 摆进空间里的体积，面朝外才是正的。 */
const volume = ({mesh, size}: Model): number => new SceneMaker().make([makePart('mesh', '', {mesh, size})]).polys.reduce((sum, {v}) =>
    sum + (dot(v[0].p, cross(v[1].p, v[2].p)) / 6), 0);
const near = (got: number, want: number, slack: number, what: string): void => assert.ok(Math.abs(got - want) <= slack, `${what}：${got}，该是 ${want}`);

// 2 × 4 × 6 的方块，y 朝上，四边形的面
const CORNERS = [[0, 0, 0], [2, 0, 0], [2, 4, 0], [0, 4, 0], [0, 0, 6], [2, 0, 6], [2, 4, 6], [0, 4, 6]];
const FACES = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [3, 7, 6, 2], [0, 4, 7, 3], [1, 2, 6, 5]];

files['box.mtl'] = text('newmtl 砖 墙\nKd 0.5 0.25 0\nmap_Kd -s 1 1 1 textures\\brick wall.png\nmap_Bump -bm 0.5 brick_n.png\nnewmtl 叶\nmap_Kd leaf.png\n');
files['brick wall.png'] = text('A');
files['leaf.png'] = text('B');
const obj = await readObj(text([
    '# 注释', 'mtllib box.mtl', ...CORNERS.map(p => `v ${p.join(' ')}`), 'vt 0.25 0.75', 'usemtl 砖 墙',
    ...FACES.slice(0, 5).map(f => `f ${f.map(i => `${i + 1}/1`).join(' ')}`), 'usemtl 叶', `f ${FACES[5].map(i => i - 8).join(' ')}`
].join('\r\n')), nearby, decode);
assert.deepEqual(obj.size.map(Math.round), [2, 6, 4], 'y 朝上换成 z 朝上');
// 镂空的那面正反各一份，刚好抵掉它的 8
near(volume(obj), 48 - 8, 0.05, 'obj 的面朝外');
assert.deepEqual(obj.skins.map(({face, colour, bare}) => [face, colour, bare]), [['砖 墙', '#804000', false], ['叶', '#ffffff', true]]);
assert.equal(obj.skins[0].reliefScale, 0.5);
assert.deepEqual([obj.images.map(({name}) => name), obj.missing], [['brick wall.png', 'leaf.png'], ['brick_n.png']]);
assert.equal(obj.triangles, 14, '镂空的面背后也看得见');
await assert.rejects(readObj(text('v 0 0 0\nf 1 2 3\n'), nearby, decode));
await assert.rejects(readObj(text('o 空的\n'), nearby, decode));

// ---- fbx：同一份内容写成文本和二进制
type Value = string | number | bigint | {code: 'd' | 'i'; list: number[]} | Uint8Array;
interface Node {name: string; values: Value[]; children: Node[]}
const node = (name: string, values: Value[] = [], children: Node[] = []): Node => ({name, values, children});
const props = (rows: Array<[string, number[]]>): Node => node('Properties70', [], rows.map(([name, list]) => node('P', [name, 'Vector', '', 'A', ...list])));
const doc = (upright: boolean): Node[] => [
    node('GlobalSettings', [], [props(upright ? [['UpAxis', [2]], ['UpAxisSign', [1]], ['FrontAxis', [1]], ['FrontAxisSign', [-1]], ['CoordAxis', [0]], ['CoordAxisSign', [1]]] : [])]),
    node('Objects', [], [
        node('Geometry', [1n, '\u0000\u0001Geometry', 'Mesh'], [
            node('Vertices', [{code: 'd', list: CORNERS.flat()}]), node('PolygonVertexIndex', [{code: 'i', list: FACES.flatMap(f => f.map((n, i) => (i === 3 ? -n - 1 : n)))}]),
            node('LayerElementUV', [0], [node('MappingInformationType', ['ByPolygonVertex']), node('ReferenceInformationType', ['IndexToDirect']),
                node('UV', [{code: 'd', list: [0.25, 0.75]}]), node('UVIndex', [{code: 'i', list: FACES.flat().map(() => 0)}])]),
            node('LayerElementMaterial', [0], [node('MappingInformationType', ['ByPolygon']), node('ReferenceInformationType', ['IndexToDirect']), node('Materials', [{code: 'i', list: [0, 0, 0, 0, 0, 1]}])])
        ]),
        // 镜像、放大、转过，还有上一级：体积该是 48 × 2 × 8
        node('Model', [2n, '方块\u0000\u0001Model', 'Mesh'], [props([['Lcl Scaling', [-2, 1, 1]], ['Lcl Rotation', [0, 90, 0]]])]),
        node('Model', [3n, '组\u0000\u0001Model', 'Null'], [props([['Lcl Scaling', [2, 2, 2]]])]),
        node('Model', [9n, 'UCX_方块\u0000\u0001Model', 'Mesh'], [props([['Lcl Translation', [500, 0, 0]]])]),
        node('Material', [4n, '砖\u0000\u0001Material', ''], [props([['DiffuseColor', [1, 0.5, 0]]])]), node('Material', [5n, '木\u0000\u0001Material', ''], [props([])]),
        node('Texture', [6n, '图\u0000\u0001Texture', ''], [node('RelativeFilename', ['..\\art\\packed.png'])]), node('Video', [7n, '图\u0000\u0001Video', 'Clip'], [node('Content', [text('PNG')])])
    ]),
    node('Connections', [], [[1n, 2n], [2n, 3n], [3n, 0n], [1n, 9n], [9n, 0n], [4n, 2n], [5n, 2n], [7n, 6n]].map(([a, b]) => node('C', ['OO', a, b])).concat(node('C', ['OP', 6n, 4n, 'DiffuseColor'])))
];
const ascii = (nodes: Node[], deep = 0): string => nodes.map(({name, values, children}) => {
    const pad = '\t'.repeat(deep);
    const [first] = values;
    if (typeof first === 'object' && 'list' in first) {
        return `${pad}${name}: *${first.list.length} {\n${pad}\ta: ${first.list.join(',')}\n${pad}} \n`;
    }
    const list = values.map(v => (v instanceof Uint8Array ? `"${Buffer.from(v).toString('base64')}"` : typeof v === 'string' ? `"${v.includes('\u0000') ? v.split('\u0000\u0001').reverse().join('::') : v}"` : String(v)));
    return `${pad}${name}: ${name === 'Content' ? ',\n' : ''}${list.join(',')}${children.length ? ` {\n${ascii(children, deep + 1)}${pad}}` : ''}\n`;
}).join('');
const binary = (nodes: Node[], version: number): Uint8Array => {
    const wide = version >= 7500;
    const word = (n: number): Buffer => {
        const out = Buffer.alloc(wide ? 8 : 4);
        if (wide) {
            out.writeBigUInt64LE(BigInt(n));
        } else {
            out.writeUInt32LE(n);
        }
        return out;
    };
    const int = (n: number): Buffer => {
        const out = Buffer.alloc(4);
        out.writeInt32LE(n);
        return out;
    };
    const put = ({name, values, children}: Node, at: number): Buffer => {
        const body = Buffer.concat(values.map(v => {
            if (v instanceof Uint8Array) {
                return Buffer.concat([Buffer.from('R'), int(v.length), v]);
            }
            if (typeof v === 'object') {
                const raw = deflateSync(Buffer.from(v.code === 'd' ? new Float64Array(v.list).buffer : new Int32Array(v.list).buffer));
                return Buffer.concat([Buffer.from(v.code), int(v.list.length), int(1), int(raw.length), raw]);
            }
            if (typeof v === 'bigint') {
                const out = Buffer.alloc(9);
                out.write('L');
                out.writeBigInt64LE(v, 1);
                return out;
            }
            if (typeof v === 'number') {
                const out = Buffer.alloc(9);
                out.write('D');
                out.writeDoubleLE(v, 1);
                return out;
            }
            return Buffer.concat([Buffer.from('S'), int(Buffer.byteLength(v)), Buffer.from(v)]);
        }));
        const head = (wide ? 24 : 12) + 1 + Buffer.byteLength(name);
        const inner: Buffer[] = [];
        let end = at + head + body.length;
        for (const child of children) {
            inner.push(put(child, end));
            end += inner[inner.length - 1].length;
        }
        if (children.length) {
            inner.push(Buffer.alloc(wide ? 25 : 13));
            end += wide ? 25 : 13;
        }
        return Buffer.concat([word(end), word(values.length), word(body.length), Buffer.from([Buffer.byteLength(name)]), Buffer.from(name), body, ...inner]);
    };
    const out: Buffer[] = [Buffer.from('Kaydara FBX Binary  \u0000\u001a\u0000'), int(version)];
    let at = 27;
    for (const one of nodes) {
        out.push(put(one, at));
        at += out[out.length - 1].length;
    }
    return new Uint8Array(Buffer.concat([...out, Buffer.alloc(wide ? 25 : 13)]));
};
const header = node('FBXHeaderExtension', [], [node('FBXVersion', [7400])]);
for (const [name, file, size] of [
    ['文本', text(`; FBX 7.4.0 project file\n${ascii([header, ...doc(false)])}`), [12, 8, 8]], ['二进制 7.4', binary(doc(false), 7400), [12, 8, 8]], ['二进制 7.5，z 朝上', binary(doc(true), 7500), [12, 8, 8]]
] as Array<[string, Uint8Array, V3]>) {
    const got = await readFbx(file, nearby, decode);
    assert.deepEqual(got.size.map(Math.round), size, `${name} 的大小`);
    near(volume(got), 768, 0.5, `${name} 的面朝外`);
    assert.deepEqual(got.skins.map(({face, colour, picture}) => [face, colour, picture]), [['砖', '#ff8000', 0], ['木', '#ffffff', undefined]], name);
    assert.deepEqual([got.images[0].name, Buffer.from(got.images[0].bytes).toString()], ['packed.png', 'PNG'], name);
    assert.equal(got.triangles, 12, `${name} 不要碰撞外壳`);
}
await assert.rejects(readFbx(text('随便写的'), nearby, decode), /fbx/);
await assert.rejects(readFbx(binary(doc(false), 7400).slice(0, 900), nearby, decode));
await assert.rejects(readFbx(text(ascii([node('FBXHeaderExtension', [], [node('FBXVersion', [6100])]), node('Objects', [], [node('Model', ['a'])])])), nearby, decode), /2011/);

// ---- tga：行程压缩，从左下角存起
const tga = readTga(new Uint8Array([0, 0, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 2, 0, 32, 0, 0x81, 1, 2, 3, 255, 0x01, 4, 5, 6, 255, 7, 8, 9, 100]));
assert.deepEqual([...tga?.data ?? []], [6, 5, 4, 255, 9, 8, 7, 100, 3, 2, 1, 255, 3, 2, 1, 255]);
assert.equal(readTga(new Uint8Array(40)), null);

// ---- 对齐、落地、起名
assert.deepEqual(magnet([10, 30], [33, 12.5], 4), {by: 2.5, at: 12.5});
assert.equal(magnet([10], [20], 4), null);
const table = makePart('box', '桌', {id: 't', size: [60, 60, 20]});
const cup = makePart('box', '杯', {id: 'c', at: [20, 0, 50], size: [10, 10, 10]});
const parts = [table, cup];
assert.equal(dropOf(parts, new SceneMaker().make(parts).polys, ['c'])?.gap, 30, '落在桌面上');
assert.equal(freshName([...parts, makePart('box', '桌 2')], '桌 2'), '桌 3');

// ---- 屋顶掏空：两片坡，厚度处处一样
const roof = makePart('prism', '', {id: 'r', size: [80, 60, 40]});
const pit = makePart('prism', '', {id: 'p', cut: 'r', wall: 5, on: 'right', size: [1, 1, 81]});
const [a, b] = settle(pit, [roof]).path?.slice(1) ?? [];
near(settle(pit, [roof]).size[0] / 2, 30 - (5 * 50 / 40), 0.01, '檐口');
near(Math.abs(a[0] - b[0]) / Math.abs(a[1] - b[1]), 30 / 40, 0.001, '里外的坡一样斜');
const shell = new SceneMaker().make([roof, pit]).polys.reduce((sum, {v}) => sum + v.slice(1, -1).reduce((s, _, i) => s + (dot(v[0].p, cross(v[i + 1].p, v[i + 2].p)) / 6), 0), 0);
near(shell, 80 * ((30 * 40) - (23.75 * (40 * 23.75 / 30))), 1, '掏空后的体积');

// ---- 镜头不下地，换算目标时画面不动
const under = {...HOME, pitch: -0.5};
assert.ok(new Lens(above(under), 800, 600).from[2] > 0);
const sunk = {...HOME, target: [10, 5, -20] as V3};
const [was, now] = [sunk, above(sunk)].map(eye => new Lens(eye, 800, 600));
assert.equal(above(sunk).target[2], 0);
assert.ok(Math.hypot(...sub(was.from, now.from)) < 1e-6, '镜头没挪');
assert.ok([[30, 0, 10], [-40, 20, 0]].every(p => Math.hypot(was.project(p as V3)[0] - now.project(p as V3)[0], was.project(p as V3)[1] - now.project(p as V3)[1]) < 1e-3));

// ---- 编组
const solidOf = (list: Part[]): number => new SceneMaker().make(list).polys.reduce((sum, {v}) => sum + v.slice(1, -1).reduce((s, _, i) => s + (dot(v[0].p, cross(v[i + 1].p, v[i + 2].p)) / 6), 0), 0);
const [leg, top, dent, lone] = [makePart('box', '腿', {id: 'l'}), makePart('box', '面', {id: 'f', at: [0, 0, 40]}), makePart('box', '洞', {id: 'd', cut: 'f'}), makePart('box', '墙', {id: 'w'})];
const set = grouped([leg, top, dent, lone], ['l', 'f', 'd'], '桌子');
assert.deepEqual(set.map(({group}) => group), ['桌子', '桌子', undefined, undefined], '坑跟着外形，不单独记');
assert.deepEqual(wholeOf(set, 'd').ids, ['l', 'f'], '点到坑也选中整组');
assert.deepEqual([wholeOf(set, 'f', '桌子').ids, wholeOf(set, 'w').ids, groupOf(set, ['f', 'l']), groupOf(set, ['f'])], [['f'], ['w'], '桌子', null]);
const twice = duplicate(set, ['l', 'f'], [10, 0, 0]);
assert.deepEqual([twice.parts.length, twice.ids.length, twice.parts.slice(4).map(({group, cut}) => group ?? (cut === twice.ids[1]))], [7, 2, ['桌子 2', '桌子 2', true]]);
assert.equal(duplicate(set, ['l'], [1, 0, 0]).parts[4].group, '桌子', '只复制组里的一个，还在组里');
assert.deepEqual(cloned(set.slice(0, 2), [], [0, 0, 0]).map(({group}) => group), ['桌子', '桌子'], '粘到别的造型里不改名');
assert.ok(ungrouped(set, ['l', 'f']).every(part => !('group' in part)));
assert.equal(renameGroup(grouped(set, ['w', 'l'], '桌子'), '桌子 2', '桌子')[3].group, '桌子 2', '重名的不合到一起');
const saved = cleanSolid({version: 1, parts: set});
assert.deepEqual(saved?.parts.map(({group}) => group), ['桌子', '桌子', undefined, undefined], '存得住');

// ---- 整个缩放
const pot = [makePart('cylinder', '', {id: 'c', at: [10, 0, 20], faces: {side: {layers: [{costume: 'x', x: 2, y: 0, sx: 1, sy: 1, r: 0}]}}}), makePart('cylinder', '', {id: 'h', cut: 'c', wall: 4, on: 'top', size: [1, 1, 30]})];
const big = zoomed(pot, ['c'], [0, 0, 0], 2);
near(solidOf(big) / solidOf(pot), 8, 1e-6, '坑和壁厚一起放大');
assert.deepEqual([big[0].at, big[0].faces.side.layers?.[0].sx, big[0].faces.side.layers?.[0].x, big[1].wall], [[20, 0, 40], 2, 4, 8]);

// ---- 开洞：点在左右对称的另一份上，也是两边一起开
const sides = new SolidSession([makePart('box', '塔', {id: 't', at: [60, 0, 0], size: [40, 40, 60], mirror: true})]);
sides.set({size: {width: 800, height: 600}, tool: 'hole', eye: {...HOME, yaw: 0, pitch: 0, target: [0, 0, 30], dist: 400, flat: true}});
const whole = solidOf(sides.parts);
const none = {altKey: false, shiftKey: false, ctrlKey: false, button: 0};
const tap = (p: V3, q: V3): void => {
    const at = (n: V3): [number, number] => sides.lens.project(n);
    sides.gesture = press(sides, ...at(p), none, false);
    sides.gesture?.move(...at(q), none);
    sides.gesture?.up?.();
    sides.gesture = null;
};
tap([-66, -20, 10], [-54, -20, 40]);
near(whole - solidOf(sides.parts), 2 * 12 * 30 * sides.parts[1].size[2], 1, '两边各少一块');
assert.deepEqual([sides.parts[1].cut, sides.parts[1].at.map(Math.round)], ['t', [60, -20, 25]]);
// 一侧的门开在镜像那份的外侧，本体上也得在外侧
tap([-74, -20, 10], [-70, -20, 20]);
near(sides.parts[2].at[0], 72, 0.01, '左右翻过来的位置');

// ---- 点一下放多大：放在小东西上不会把它盖住
const small = new SolidSession([makePart('box', '', {id: 's', size: [20, 20, 20]})]);
small.set({size: {width: 800, height: 600}});
const hit = small.hit(...small.lens.project([0, 0, 20]));
assert.equal(hit?.face, 'top');
assert.ok(stampOf(small, 'box', {at: [0, 0, 20], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], host: hit}, [0, 0, 20]).size[0] < 20);
assert.deepEqual(stampOf(small, 'cylinder', {at: [0, 0, 0], axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], host: null}, [0, 0, 0]).size, [40, 40, 40]);
console.log('模型导入、对齐、编组和开洞的测试通过');
