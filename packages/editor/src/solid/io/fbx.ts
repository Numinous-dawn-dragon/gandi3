import {V3, cross, dot} from '../model/geometry';
import {Corner, Decode, Model, Nearby, Pictures, Skin, TriMesh, hexOf} from './trimesh';
import {t} from '@/i18n/core';

/**
 * 读 .fbx（7.0 以后的，二进制和文本两种写法）。只要静止的网格、材质颜色和贴图，骨骼、动画、灯和相机不要。
 *
 * 文件是一棵节点树：Objects 里是一个个东西（Geometry 网格、Model 摆在哪、Material 材质、Texture 贴图、Video 图的内容），
 * Connections 说谁挂在谁身上。
 */

const bad = (): Error => new Error(t('文件不完整，或不是 .fbx 模型'));

/** 二进制文件里的一串数，要用到才解开。 */
interface Packed {code: string; count: number; zipped: boolean; bytes: Uint8Array}
type Value = string | number | Uint8Array | Packed;
interface Node {name: string; values: Value[]; children: Node[]}

const MAX_NUMBERS = 6e6;
const WIDTHS: Record<string, number> = {f: 4, d: 8, i: 4, l: 8, b: 1};

// ---- 二进制

const readBinary = (file: Uint8Array): {version: number; nodes: Node[]} => {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const version = view.getUint32(23, true);
    const wide = version >= 7500;
    const word = (at: number): number => (wide ? Number(view.getBigUint64(at, true)) : view.getUint32(at, true));
    const step = wide ? 8 : 4;
    const text = (from: number, length: number): string => new TextDecoder().decode(file.subarray(from, from + length));
    const cut = (from: number, length: number): Uint8Array => {
        if (from + length > file.length) {
            throw bad();
        }
        return file.subarray(from, from + length);
    };
    const nodesFrom = (start: number, end: number, depth: number): Node[] => {
        const out: Node[] = [];
        let at = start;
        while (at + (step * 3) + 1 <= end) {
            const [stop, count] = [word(at), word(at + step)];
            // 全是 0 的是一层的结尾
            if (stop === 0) {
                break;
            }
            if (stop <= at || stop > file.length || depth > 32) {
                throw bad();
            }
            const letters = file[at + (step * 3)];
            const name = text(at + (step * 3) + 1, letters);
            at += (step * 3) + 1 + letters;
            const values: Value[] = [];
            for (let i = 0; i < count; i++) {
                const code = String.fromCharCode(file[at++]);
                switch (code) {
                    case 'Y': values.push(view.getInt16(at, true)); at += 2; break;
                    case 'C': case 'B': values.push(file[at]); at += 1; break;
                    case 'I': values.push(view.getInt32(at, true)); at += 4; break;
                    case 'F': values.push(view.getFloat32(at, true)); at += 4; break;
                    case 'D': values.push(view.getFloat64(at, true)); at += 8; break;
                    // 编号可能超过双精度能准确表示的，留着文字
                    case 'L': values.push(String(view.getBigInt64(at, true))); at += 8; break;
                    case 'S': case 'R': {
                        const length = view.getUint32(at, true);
                        const bytes = cut(at + 4, length);
                        values.push(code === 'S' ? new TextDecoder().decode(bytes) : bytes);
                        at += 4 + length;
                        break;
                    }
                    default: {
                        const width = WIDTHS[code === 'c' ? 'b' : code];
                        if (!width) {
                            throw bad();
                        }
                        const [size, zipped, length] = [view.getUint32(at, true), view.getUint32(at + 4, true) === 1, view.getUint32(at + 8, true)];
                        const real = zipped ? length : size * width;
                        values.push({code, count: size, zipped, bytes: cut(at + 12, real)});
                        at += 12 + real;
                    }
                }
            }
            out.push({name, values, children: at < stop ? nodesFrom(at, stop, depth + 1) : []});
            at = stop;
        }
        return out;
    };
    return {version, nodes: nodesFrom(27, file.length, 0)};
};

// ---- 文本

const readText = (text: string): {version: number; nodes: Node[]} => {
    const token = /\s*(?:;[^\n]*\s*)*("[^"]*"|[{}:,]|[^\s{}:,;"]+)/y;
    const next = (): string | null => {
        const got = token.exec(text);
        return got ? got[1] : null;
    };
    const peek = (): string | null => {
        const at = token.lastIndex;
        const got = next();
        token.lastIndex = at;
        return got;
    };
    const nodes = (depth: number): Node[] => {
        const out: Node[] = [];
        for (let name = next(); name !== null && name !== '}'; name = next()) {
            if (next() !== ':' || depth > 32) {
                throw bad();
            }
            const node: Node = {name, values: [], children: []};
            out.push(node);
            if (name === 'a') {
                // 几万个数的一长串，不一个个切
                const end = text.indexOf('}', token.lastIndex);
                const list = text.slice(token.lastIndex, end < 0 ? text.length : end).split(',');
                const bytes = new Uint8Array(Float64Array.from(list, Number).buffer);
                node.values.push({code: 'd', count: list.length, zipped: false, bytes});
                token.lastIndex = end < 0 ? text.length : end;
                continue;
            }
            for (;;) {
                const at = token.lastIndex;
                const value = next();
                if (value === '{') {
                    node.children = nodes(depth + 1);
                    break;
                }
                // 没有值，后面已经是下一条了
                if (value === null || value === '}' || (value !== ',' && value[0] !== '"' && peek() === ':')) {
                    token.lastIndex = at;
                    break;
                }
                if (value !== ',') {
                    node.values.push(value[0] === '"' ? value.slice(1, -1) : value);
                    if (![',', '{'].includes(peek() ?? '')) {
                        break;
                    }
                }
            }
        }
        return out;
    };
    const all = nodes(0);
    const version = Number(find(find(all, 'FBXHeaderExtension')?.children, 'FBXVersion')?.values[0] ?? 0);
    return {version, nodes: all};
};

const find = (nodes: Node[] | undefined, name: string): Node | undefined => nodes?.find(node => node.name === name);
const word = (node: Node | undefined, i = 0): string => (typeof node?.values[i] === 'object' ? '' : String(node?.values[i] ?? ''));

const numbersOf = async (parent: Node | undefined, name: string): Promise<number[]> => {
    const node = find(parent?.children, name);
    // 文本写法的数在下一层的 a 里
    const value = find(node?.children, 'a')?.values[0] ?? node?.values[0];
    if (value === undefined || typeof value !== 'object' || !('code' in value)) {
        return node ? node.values.map(Number).filter(Number.isFinite) : [];
    }
    const {code, count, zipped, bytes} = value;
    const width = WIDTHS[code];
    if (!width || count > MAX_NUMBERS) {
        throw bad();
    }
    let raw = bytes;
    if (zipped) {
        const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
        raw = new Uint8Array(count * width);
        for (let at = 0; at < raw.length;) {
            const {done, value: part} = await reader.read();
            if (done) {
                throw bad();
            }
            raw.set(part.subarray(0, raw.length - at), at);
            at += part.length;
        }
        void reader.cancel().catch(() => undefined);
    }
    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const read = code === 'd' ? (at: number) => view.getFloat64(at, true) : code === 'f' ? (at: number) => view.getFloat32(at, true) :
        code === 'l' ? (at: number) => Number(view.getBigInt64(at, true)) : code === 'i' ? (at: number) => view.getInt32(at, true) : (at: number) => view.getInt8(at);
    return Array.from({length: count}, (_, i) => read(i * width));
};
/** Properties70 里的一项。 */
const property = (node: Node | undefined, name: string): number[] | null => {
    const row = find(node?.children, 'Properties70')?.children.find(one => one.name === 'P' && one.values[0] === name);
    return row ? row.values.slice(4).map(Number) : null;
};

// ---- 位置

/** 三行四列。 */
type Matrix = [V3, V3, V3, V3];
const SAME: Matrix = [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0, 0, 0]];
const apply = ([x, y, z, o]: Matrix, [a, b, c]: V3): V3 => [0, 1, 2].map(k => (x[k] * a) + (y[k] * b) + (z[k] * c) + o[k]) as V3;
const times = (a: Matrix, b: Matrix): Matrix => {
    const turn = (v: V3): V3 => apply([a[0], a[1], a[2], [0, 0, 0]], v);
    return [turn(b[0]), turn(b[1]), turn(b[2]), apply(a, b[3])];
};
const shift = (by: V3): Matrix => [SAME[0], SAME[1], SAME[2], by];
const scale = ([a, b, c]: V3): Matrix => [[a, 0, 0], [0, b, 0], [0, 0, c], [0, 0, 0]];
/** 先转哪根轴，后转哪根轴。 */
const ORDERS = ['xyz', 'xzy', 'yzx', 'yxz', 'zxy', 'zyx'];
const rotate = (degrees: V3, order = 0, back = false): Matrix => {
    const one: Record<string, Matrix> = {};
    [...'xyz'].forEach((axis, i) => {
        const angle = (degrees[i] * (back ? -1 : 1) * Math.PI) / 180;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        one[axis] = [[[1, 0, 0], [0, c, s], [0, -s, c]], [[c, 0, -s], [0, 1, 0], [s, 0, c]], [[c, s, 0], [-s, c, 0], [0, 0, 1]]][i].concat([[0, 0, 0]]) as Matrix;
    });
    const list = [...(ORDERS[order] ?? 'xyz')];
    return (back ? list : list.reverse()).reduce((all, axis) => times(all, one[axis]), SAME);
};
const vectorOf = (model: Node, name: string, otherwise: V3): V3 => {
    const got = property(model, name);
    return got && got.length >= 3 && got.every(Number.isFinite) ? got.slice(0, 3) as V3 : otherwise;
};
const minus = (v: V3): V3 => v.map(n => -n) as V3;
/** FBX SDK 文档里的公式：平移、转动中心、预转、转、后转、缩放中心、缩放。 */
const placeOf = (model: Node): Matrix => {
    const zero = (name: string): V3 => vectorOf(model, name, [0, 0, 0]);
    const [pivot, middle] = [zero('RotationPivot'), zero('ScalingPivot')];
    return [
        shift(zero('Lcl Translation')), shift(zero('RotationOffset')), shift(pivot), rotate(zero('PreRotation')), rotate(zero('Lcl Rotation'), property(model, 'RotationOrder')?.[0]),
        rotate(zero('PostRotation'), 0, true), shift(minus(pivot)), shift(zero('ScalingOffset')), shift(middle), scale(vectorOf(model, 'Lcl Scaling', [1, 1, 1])), shift(minus(middle))
    ].reduce(times);
};
/** 只作用在网格上、不传给下一层的那一份。 */
const ownPlace = (model: Node): Matrix => [
    shift(vectorOf(model, 'GeometricTranslation', [0, 0, 0])), rotate(vectorOf(model, 'GeometricRotation', [0, 0, 0])), scale(vectorOf(model, 'GeometricScaling', [1, 1, 1]))
].reduce(times);

/** 文件里哪个方向朝上、朝着人、朝右 → 这里的 z、-y、x。 */
const worldOf = (settings: Node | undefined): Matrix => {
    const axis = (name: string, otherwise: number): V3 => {
        const [which, sign] = [property(settings, name)?.[0] ?? otherwise, property(settings, `${name}Sign`)?.[0] ?? 1];
        return [0, 1, 2].map(k => (k === which ? Math.sign(sign) || 1 : 0)) as V3;
    };
    const rows = [axis('CoordAxis', 0), minus(axis('FrontAxis', 2)), axis('UpAxis', 1)];
    const columns = [0, 1, 2].map(k => rows.map(row => row[k])) as [V3, V3, V3];
    return Math.abs(dot(cross(columns[0], columns[1]), columns[2])) < 0.5 ? [[1, 0, 0], [0, 0, 1], [0, -1, 0], [0, 0, 0]] : [...columns, [0, 0, 0]];
};

// ---- 网格

interface Lookup {get: (polygon: number, corner: number, vertex: number) => number; data: number[]}
/** 朝向、贴图坐标、材质各有几种存法：按角、按点、按面、全都一样，直接放或者再查一次表。 */
const layerOf = async (geometry: Node, layer: string, data: string, index: string): Promise<Lookup | null> => {
    const node = find(geometry.children, layer);
    if (!node) {
        return null;
    }
    const [list, table] = [await numbersOf(node, data), await numbersOf(node, index)];
    const mapping = word(find(node.children, 'MappingInformationType'));
    const direct = word(find(node.children, 'ReferenceInformationType')) === 'Direct' || table.length === 0;
    return {
        data: list, get: (polygon, corner, vertex) => {
            const at = mapping === 'ByPolygonVertex' ? corner : /^ByVert/.test(mapping) ? vertex : mapping === 'ByPolygon' ? polygon : 0;
            return direct ? at : table[at];
        }
    };
};

const addMesh = async (mesh: TriMesh, geometry: Node, place: Matrix, skinOf: (slot: number) => number, bare: (skin: number) => boolean): Promise<void> => {
    const [spots, order] = [await numbersOf(geometry, 'Vertices'), await numbersOf(geometry, 'PolygonVertexIndex')];
    const [facing, spread, dress] = [
        await layerOf(geometry, 'LayerElementNormal', 'Normals', 'NormalsIndex'), await layerOf(geometry, 'LayerElementUV', 'UV', 'UVIndex'),
        await layerOf(geometry, 'LayerElementMaterial', 'Materials', '')
    ];
    // 朝向用余子式变换，缩放不均匀、镜像过的也对
    const [x, y, z] = place;
    const turns = [cross(y, z), cross(z, x), cross(x, y)];
    const flipped = dot(turns[0], x) < 0;
    let corners: Corner[] = [];
    let polygon = 0;
    order.forEach((raw, i) => {
        // 一个面的最后一个角是取反的
        const vertex = raw < 0 ? -raw - 1 : raw;
        const p = spots.slice(vertex * 3, (vertex * 3) + 3) as V3;
        if (p.length < 3) {
            throw bad();
        }
        const [n, uv] = [facing?.get(polygon, i, vertex) ?? -1, spread?.get(polygon, i, vertex) ?? -1];
        const own = facing && n >= 0 ? facing.data.slice(n * 3, (n * 3) + 3) : [];
        corners.push({
            p: apply(place, p), u: spread?.data[uv * 2] ?? 0, v: 1 - (spread?.data[(uv * 2) + 1] ?? 0),
            n: own.length === 3 ? [0, 1, 2].map(k => ((turns[0][k] * own[0]) + (turns[1][k] * own[1]) + (turns[2][k] * own[2])) * (flipped ? -1 : 1)) as V3 : null
        });
        if (raw < 0) {
            if (corners.length > 2) {
                const skin = skinOf(dress ? dress.data[dress.get(polygon, i, vertex)] ?? 0 : 0);
                mesh.face(skin, flipped ? corners.reverse() : corners, bare(skin));
            }
            corners = [];
            polygon++;
        }
    });
};

const MAGIC = 'Kaydara FBX Binary';
export const readFbx = async (file: Uint8Array, nearby: Nearby, decode: Decode): Promise<Model> => {
    let tree: {version: number; nodes: Node[]};
    try {
        tree = new TextDecoder('latin1').decode(file.subarray(0, MAGIC.length)) === MAGIC ? readBinary(file) : readText(new TextDecoder().decode(file));
    } catch {
        throw bad();
    }
    const {version, nodes} = tree;
    const objects = find(nodes, 'Objects')?.children;
    if (!objects) {
        throw bad();
    }
    if (version && version < 7000) {
        throw new Error(t('这个 .fbx 是旧版格式，导出时选 FBX 2011 以后的版本，或者改用 .glb'));
    }
    const byId = new Map(objects.map(node => [word(node), node]));
    const above = new Map<string, Array<{id: string; how: string}>>();
    const below = new Map<string, Array<{node: Node; id: string; how: string}>>();
    for (const {name, values: [, child, parent, how]} of find(nodes, 'Connections')?.children ?? []) {
        const node = byId.get(String(child));
        if (name === 'C' && node) {
            const [from, to] = [String(child), String(parent)];
            above.set(from, [...(above.get(from) ?? []), {id: to, how: String(how ?? '')}]);
            const list = below.get(to) ?? [];
            list.push({node, id: from, how: String(how ?? '')});
            below.set(to, list);
        }
    }

    // ---- 材质和贴图
    const pictures = new Pictures(nearby, decode);
    const contentOf = (video: Node | undefined): Uint8Array | null => {
        const values = find(video?.children, 'Content')?.values ?? [];
        const raw = values.find((one): one is Uint8Array => one instanceof Uint8Array && one.length > 0);
        if (raw) {
            return raw;
        }
        try {
            // 文本写法是 base64，长的切成几段，每段单独编码
            const text = values.map(one => atob(String(one).replace(/\s/g, ''))).join('');
            return text ? Uint8Array.from(text, c => c.charCodeAt(0)) : null;
        } catch {
            return null;
        }
    };
    const pictureOf = async (texture: {node: Node; id: string}, depth = 0): Promise<number | undefined> => {
        const own = below.get(texture.id) ?? [];
        if (texture.node.name === 'LayeredTexture') {
            const first = own.find(({node}) => /Texture$/.test(node.name));
            return first && depth < 4 ? pictureOf(first, depth + 1) : undefined;
        }
        const video = own.find(({node}) => node.name === 'Video')?.node;
        const path = [texture.node, video].flatMap(node => ['RelativeFilename', 'FileName', 'Filename'].map(name => word(find(node?.children, name)))).find(Boolean);
        // 有的软件把内容打包进来了，却没连到贴图上：按文件名找
        const nameOf = (one: string): string => one.split(/[\\/]/).pop()?.toLowerCase() ?? '';
        const loose = (): Node | undefined => objects.find(node => node.name === 'Video' && nameOf(word(find(node.children, 'RelativeFilename')) || word(find(node.children, 'Filename'))) === nameOf(path ?? ''));
        return path ? pictures.take(path, contentOf(video) ?? contentOf(loose())) : undefined;
    };
    const skins: Skin[] = [];
    const known = new Map<string, number>();
    const skinFor = async (material: {node: Node; id: string} | undefined): Promise<number> => {
        const id = material?.id ?? '';
        if (!known.has(id)) {
            known.set(id, skins.length);
            const index = skins.push({name: '', colour: '#ffffff', reliefScale: 1, bare: false}) - 1;
            if (material) {
                const textures = (below.get(id) ?? []).filter(({node}) => /Texture$/.test(node.name));
                const get = async (what: RegExp): Promise<number | undefined> => {
                    const found = textures.find(({how}) => what.test(how));
                    return found && pictureOf(found);
                };
                const picture = await get(/diffuse|base_?colou?r|albedo/i);
                // 灰度的凹凸图不是法线贴图，接在 Bump 上的看名字
                const isNormal = ({node}: {node: Node}): boolean => /normal|nrm|_n\b|_n\./i.test(word(find(node.children, 'RelativeFilename')) || word(find(node.children, 'FileName')));
                const bumps = textures.find(({how, node}) => /normal/i.test(how) || (/bump/i.test(how) && isNormal({node})));
                const colour = property(material.node, 'DiffuseColor') ?? property(material.node, 'Diffuse') ?? property(material.node, 'Maya|baseColor') ?? property(material.node, '3dsMax|Parameters|base_color') ?? [1, 1, 1];
                skins[index] = {
                    // 二进制里名字后面跟着类型，文本里写在前面
                    name: word(material.node, 1).split('\u0000')[0].replace(/^Material::/, ''), colour: hexOf(colour), picture,
                    relief: bumps && await pictureOf(bumps), reliefScale: 1, glow: await get(/emissi/i), bare: pictures.bare(picture)
                };
            }
        }
        return known.get(id) as number;
    };

    // ---- 摆在哪
    const world = worldOf(find(nodes, 'GlobalSettings'));
    const places = new Map<string, Matrix>();
    const placeIn = (id: string, depth = 0): Matrix => {
        const node = byId.get(id);
        if (!node || node.name !== 'Model' || depth > 64) {
            return SAME;
        }
        const got = places.get(id) ?? times(placeIn(above.get(id)?.find(one => byId.get(one.id)?.name === 'Model')?.id ?? '', depth + 1), placeOf(node));
        places.set(id, got);
        return got;
    };
    /** 远近几档的模型叠在一起存着，只要最细的；引擎用的碰撞外壳不要。 */
    const spare = (id: string, node: Node): boolean => {
        const name = word(node, 1).split('\u0000')[0].replace(/^Model::/, '');
        const group = above.get(id)?.find(one => word(byId.get(one.id), 2) === 'LodGroup');
        const first = group && below.get(group.id)?.find(one => one.node.name === 'Model')?.id;
        return /^(UCX|UBX|USP|UCP)_/.test(name) || (first !== undefined && first !== id) || property(node, 'Visibility')?.[0] === 0;
    };
    const mesh = new TriMesh();
    for (const [id, node] of byId) {
        const own = below.get(id) ?? [];
        const geometry = node.name === 'Model' ? own.find(one => one.node.name === 'Geometry')?.node : undefined;
        if (geometry && find(geometry.children, 'Vertices') && !spare(id, node)) {
            const slots: number[] = [];
            for (const one of own) {
                if (one.node.name === 'Material') {
                    slots.push(await skinFor(one));
                }
            }
            const plain = slots.length === 0 ? await skinFor(undefined) : slots[0];
            await addMesh(mesh, geometry, times(world, times(placeIn(id), ownPlace(node))), slot => slots[slot] ?? plain, skin => skins[skin].bare);
        }
    }
    return mesh.finish(index => skins[index], pictures.images, [...pictures.missing]);
};
