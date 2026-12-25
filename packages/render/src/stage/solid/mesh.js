/**
 * 导入的模型存成什么样：{key, span, groups: [{face 面的名字, first, count}], vertices, indices}，后两样是 base64。
 * 一个顶点 14 字节：位置三个 uint16（0 到 1，在装下整个模型的盒子里）、朝向三个 int8、空一个、
 * 展开图上的 u v 两个 int16（往右往下为正，乘 span / 32767 还原）。indices 是一串 uint16，顶点超过 65535 个时是 uint32。
 */
const STRIDE = 14;
/** 再多就拖慢画面了。 */
export const MAX_TRIANGLES = 20000;

const encode = bytes => {
    let text = '';
    for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(text);
};
const decode = text => {
    const raw = atob(text);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    return bytes;
};
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** @param {object} mesh {at 位置 0 到 1, normals, uvs, indices, groups}，都是一串数。 */
export const packMesh = ({at, normals, uvs, indices, groups}, key) => {
    const count = at.length / 3;
    const view = new DataView(new ArrayBuffer(count * STRIDE));
    let span = 1;
    for (let i = 0; i < uvs.length; i++) span = Math.max(span, Math.abs(uvs[i]));
    for (let i = 0; i < count; i++) {
        const o = i * STRIDE;
        for (let k = 0; k < 3; k++) {
            view.setUint16(o + k * 2, Math.round(clamp(at[i * 3 + k], 0, 1) * 65535), true);
            view.setInt8(o + 6 + k, Math.round(clamp(normals[i * 3 + k], -1, 1) * 127));
        }
        for (let k = 0; k < 2; k++) view.setInt16(o + 10 + k * 2, Math.round(uvs[i * 2 + k] / span * 32767), true);
    }
    const list = count > 65535 ? Uint32Array.from(indices) : Uint16Array.from(indices);
    return {key, span, groups, vertices: encode(new Uint8Array(view.buffer)), indices: encode(new Uint8Array(list.buffer))};
};

const known = new Map(); // 存的文字 → 读出来的，同一个模型只读一次
export const readMesh = mesh => {
    if (known.has(mesh.vertices)) return known.get(mesh.vertices);
    const view = new DataView(decode(mesh.vertices).buffer);
    const count = Math.floor(view.byteLength / STRIDE);
    const out = {at: new Float32Array(count * 3), normals: new Float32Array(count * 3), uvs: new Float32Array(count * 2), indices: null, groups: mesh.groups};
    for (let i = 0; i < count; i++) {
        const o = i * STRIDE;
        for (let k = 0; k < 3; k++) {
            out.at[i * 3 + k] = view.getUint16(o + k * 2, true) / 65535;
            out.normals[i * 3 + k] = view.getInt8(o + 6 + k) / 127;
        }
        for (let k = 0; k < 2; k++) out.uvs[i * 2 + k] = view.getInt16(o + 10 + k * 2, true) / 32767 * mesh.span;
    }
    const {buffer} = decode(mesh.indices);
    // 作品会互相传：写错的编号当第一个顶点，不越界
    out.indices = Uint32Array.from(count > 65535 ? new Uint32Array(buffer) : new Uint16Array(buffer), i => (i < count ? i : 0));
    if (known.size >= 16) known.delete(known.keys().next().value);
    known.set(mesh.vertices, out);
    return out;
};
