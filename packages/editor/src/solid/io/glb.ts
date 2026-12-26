import {V3, cross} from '../model/geometry';
import {Corner, Model, ModelImage, TriMesh, hexOf} from './trimesh';
import {t} from '@/i18n/core';

/**
 * 读 .glb（glTF 2.0 二进制）。只要静态的三角网格、材质颜色和三种图（颜色、凹凸、发光），骨骼和动画不要。
 * glTF 是 y 朝上、z 朝着人，这里是 z 朝上、y 往里。
 */

/** glTF 的 JSON 部分，写错的地方在用到时报错。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

const bad = (): Error => new Error(t('文件不完整，或不是 .glb 模型'));

const open = (file: ArrayBuffer): {json: Json; bin: Uint8Array} => {
    const view = new DataView(file);
    if (file.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) {
        throw bad();
    }
    let json: Json = null;
    let bin = new Uint8Array(0);
    for (let at = 12; at + 8 <= file.byteLength;) {
        const [length, type] = [view.getUint32(at, true), view.getUint32(at + 4, true)];
        if (at + 8 + length > file.byteLength) {
            throw bad();
        }
        const body = new Uint8Array(file, at + 8, length);
        if (type === 0x4e4f534a) {
            json = JSON.parse(new TextDecoder().decode(body));
        } else if (type === 0x004e4942) {
            bin = body;
        }
        at += 8 + length;
    }
    if (!json) {
        throw bad();
    }
    return {json, bin};
};

const READERS: Record<number, {size: number; most: number; read: (view: DataView, at: number) => number}> = {
    5120: {size: 1, most: 127, read: (v, at) => v.getInt8(at)}, 5121: {size: 1, most: 255, read: (v, at) => v.getUint8(at)},
    5122: {size: 2, most: 32767, read: (v, at) => v.getInt16(at, true)}, 5123: {size: 2, most: 65535, read: (v, at) => v.getUint16(at, true)},
    5125: {size: 4, most: 1, read: (v, at) => v.getUint32(at, true)}, 5126: {size: 4, most: 1, read: (v, at) => v.getFloat32(at, true)}
};
const WIDTHS: Record<string, number> = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16};

/** 4×4 矩阵，按列。 */
type Matrix = number[];
const IDENTITY: Matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const times = (a: Matrix, b: Matrix): Matrix => Array.from({length: 16}, (_, i) => [0, 1, 2, 3].reduce((sum, k) => sum + (a[(k * 4) + (i % 4)] * b[(i - (i % 4)) + k]), 0));
const matrixOf = ({matrix, translation: [x, y, z] = [0, 0, 0], rotation: [a, b, c, d] = [0, 0, 0, 1], scale: [p, q, r] = [1, 1, 1]}: Json): Matrix => matrix ?? [
    (1 - (2 * ((b * b) + (c * c)))) * p, 2 * ((a * b) + (c * d)) * p, 2 * ((a * c) - (b * d)) * p, 0,
    2 * ((a * b) - (c * d)) * q, (1 - (2 * ((a * a) + (c * c)))) * q, 2 * ((b * c) + (a * d)) * q, 0,
    2 * ((a * c) + (b * d)) * r, 2 * ((b * c) - (a * d)) * r, (1 - (2 * ((a * a) + (b * b)))) * r, 0, x, y, z, 1
];

/** glTF 的颜色是线性的。 */
const shown = (n: number): number => (n <= 0.0031308 ? n * 12.92 : (1.055 * (n ** (1 / 2.4))) - 0.055);

export const readGlb = (file: ArrayBuffer): Model => {
    const {json, bin} = open(file);
    const needs: string[] = (json.extensionsRequired ?? []).filter((name: string) => !['KHR_materials_unlit', 'KHR_mesh_quantization', 'KHR_texture_transform', 'KHR_materials_emissive_strength'].includes(name));
    if (needs.length > 0) {
        throw new Error(t('模型用了不支持的压缩格式（{names}），导出时关掉压缩再试', {names: needs.join(', ')}));
    }
    const bytesOf = (index: number): {start: number; length: number; stride: number} => {
        const {buffer = 0, byteOffset = 0, byteLength, byteStride = 0} = json.bufferViews?.[index] ?? {};
        if (buffer !== 0 || json.buffers?.[0]?.uri || !(byteLength >= 0) || byteOffset + byteLength > bin.length) {
            throw bad();
        }
        return {start: byteOffset, length: byteLength, stride: byteStride};
    };
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    const numbers = (index: number): number[] => {
        const {bufferView, byteOffset = 0, componentType, count, type, normalized, sparse} = json.accessors?.[index] ?? {};
        const [reader, width] = [READERS[componentType], WIDTHS[type]];
        if (!reader || !width || sparse || bufferView === undefined || !(count >= 0)) {
            throw bad();
        }
        const {start, length, stride} = bytesOf(bufferView);
        const step = stride || reader.size * width;
        if (count > 0 && byteOffset + (step * (count - 1)) + (reader.size * width) > length) {
            throw bad();
        }
        const out: number[] = [];
        for (let i = 0; i < count; i++) {
            for (let k = 0; k < width; k++) {
                out.push(reader.read(view, start + byteOffset + (i * step) + (k * reader.size)) / (normalized ? reader.most : 1));
            }
        }
        return out;
    };

    const images: ModelImage[] = [];
    const taken = new Map<number, number>();
    const imageOf = (texture: Json): number | undefined => {
        const source = texture === undefined ? undefined : json.textures?.[texture.index]?.source;
        const image = source === undefined ? undefined : json.images?.[source];
        if (!image) {
            return undefined;
        }
        if (taken.has(source)) {
            return taken.get(source);
        }
        let bytes: Uint8Array;
        if (image.bufferView !== undefined) {
            const {start, length} = bytesOf(image.bufferView);
            bytes = bin.slice(start, start + length);
        } else if (/^data:image\/(png|jpeg);base64,/.test(String(image.uri))) {
            bytes = Uint8Array.from(atob(String(image.uri).split(',')[1]), c => c.charCodeAt(0));
        } else {
            return undefined;
        }
        const format = bytes[0] === 0x89 ? 'png' : bytes[0] === 0xff ? 'jpg' : null;
        if (!format) {
            return undefined;
        }
        taken.set(source, images.push({name: String(image.name ?? ''), bytes, format}) - 1);
        return taken.get(source);
    };

    const mesh = new TriMesh();
    const take = (primitive: Json, matrix: Matrix): void => {
        if ((primitive.mode ?? 4) !== 4 || primitive.attributes?.POSITION === undefined) {
            return;
        }
        const spots = numbers(primitive.attributes.POSITION);
        const count = spots.length / 3;
        const order = primitive.indices === undefined ? Array.from({length: count}, (_, i) => i) : numbers(primitive.indices);
        const material = json.materials?.[primitive.material] ?? {};
        const base = material.pbrMetallicRoughness?.baseColorTexture;
        const set = base?.texCoord ?? 0;
        const spread = primitive.attributes[`TEXCOORD_${set}`] === undefined ? null : numbers(primitive.attributes[`TEXCOORD_${set}`]);
        const {offset: [ou, ov] = [0, 0], scale: [su, sv] = [1, 1], rotation = 0} = base?.extensions?.KHR_texture_transform ?? {};
        const [c, s] = [Math.cos(rotation), Math.sin(rotation)];
        const given = primitive.attributes.NORMAL === undefined ? null : numbers(primitive.attributes.NORMAL);
        const m = matrix;
        const place = (i: number): V3 => {
            const [x, y, z] = spots.slice(i * 3, (i * 3) + 3);
            const [px, py, pz] = [0, 1, 2].map(k => (m[k] * x) + (m[4 + k] * y) + (m[8 + k] * z) + m[12 + k]);
            return [px, -pz, py];
        };
        // 朝向用余子式变换，缩放不均匀、镜像过的也对
        const [cx, cy, cz] = [cross([m[4], m[5], m[6]], [m[8], m[9], m[10]]), cross([m[8], m[9], m[10]], [m[0], m[1], m[2]]), cross([m[0], m[1], m[2]], [m[4], m[5], m[6]])];
        const flipped = (cx[0] * m[0]) + (cx[1] * m[1]) + (cx[2] * m[2]) < 0;
        const face = (i: number): V3 => {
            const [x, y, z] = (given as number[]).slice(i * 3, (i * 3) + 3);
            const [nx, ny, nz] = [0, 1, 2].map(k => ((cx[k] * x) + (cy[k] * y) + (cz[k] * z)) * (flipped ? -1 : 1));
            return [nx, -nz, ny];
        };
        const corner = (i: number): Corner => {
            const [u, v] = spread ? [spread[i * 2], spread[(i * 2) + 1]] : [0, 0];
            return {p: place(i), n: given ? face(i) : null, u: ou + (c * u * su) + (s * v * sv), v: ov - (s * u * su) + (c * v * sv)};
        };
        const both = Boolean(material.doubleSided && material.alphaMode && material.alphaMode !== 'OPAQUE');
        for (let i = 0; i + 2 < order.length; i += 3) {
            const three = [order[i], order[i + (flipped ? 2 : 1)], order[i + (flipped ? 1 : 2)]];
            if (three.some(k => !(k < count))) {
                throw bad();
            }
            mesh.face(primitive.material ?? -1, three.map(corner), both);
        }
    };
    const visit = (index: number, parent: Matrix, depth: number): void => {
        const node = json.nodes?.[index];
        if (!node || depth > 64) {
            return;
        }
        const matrix = times(parent, matrixOf(node));
        for (const primitive of json.meshes?.[node.mesh]?.primitives ?? []) {
            // 带骨骼的网格不跟着自己的节点走
            take(primitive, node.skin === undefined ? matrix : IDENTITY);
        }
        for (const child of node.children ?? []) {
            visit(child, matrix, depth + 1);
        }
    };
    const roots: number[] = json.scenes?.[json.scene ?? 0]?.nodes ?? (json.nodes ?? []).map((_: Json, i: number) => i);
    roots.forEach(index => visit(index, IDENTITY, 0));
    return mesh.finish(index => {
        const {name, pbrMetallicRoughness: {baseColorFactor = [1, 1, 1, 1], baseColorTexture} = {} as Json, normalTexture, emissiveTexture, alphaMode = 'OPAQUE'} = json.materials?.[index] ?? {};
        const picture = imageOf(baseColorTexture);
        return {
            name: String(name ?? ''), colour: hexOf(baseColorFactor.map(shown)), picture, relief: imageOf(normalTexture), reliefScale: normalTexture?.scale ?? 1, glow: imageOf(emissiveTexture),
            bare: alphaMode !== 'OPAQUE' && picture !== undefined
        };
    }, images);
};
