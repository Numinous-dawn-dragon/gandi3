/** 一个顶点 5 个 32 位数：x y（角色自己的坐标，舞台单位，y 向上）、u v（0 到 1）、预乘的 rgba8。 */
export const VERTEX_WIDTH = 5;
/**
 * 瓦片上有作者的着色器时，每个顶点另带 12 个数：图在图集里的 u v 宽 高、列 行 瓦片号 帧、
 * 格子里的位置 x y、第几层效果选中了它（按位）、这一格的随机数。
 */
export const EXTRA_WIDTH = 12;

/** 不预乘的 0 到 1 颜色 → 一个 32 位数。 */
export const packColor = (r, g, b, a = 1) => {
    const byte = value => Math.max(0, Math.min(255, Math.round(value * a * 255)));
    return (byte(r) | (byte(g) << 8) | (byte(b) << 16) | (Math.max(0, Math.min(255, Math.round(a * 255))) << 24)) >>> 0;
};

/**
 * 带贴图的三角形网格。瓦片块、粒子、绳子、水面、软体都是它。
 * 跟着一个角色走：位置、方向、大小、特效都用那个角色的。
 */
export class Mesh {
    constructor () {
        this.floats = new Float32Array(0);
        this.words = new Uint32Array(this.floats.buffer);
        this.extra = null;
        this.indices = null; // null 是「每 4 个顶点一个四边形」
        this.vertexCount = 0;
        this.indexCount = 0;
        this.version = 0; // 内容变了加一，后端据此重传
    }

    reserve (vertices) {
        if (vertices * VERTEX_WIDTH <= this.floats.length) return;
        const floats = new Float32Array(Math.max(vertices, this.floats.length / VERTEX_WIDTH * 2) * VERTEX_WIDTH);
        floats.set(this.floats);
        this.floats = floats;
        this.words = new Uint32Array(floats.buffer);
    }

    begin () {
        this.vertexCount = 0;
    }

    vertex (x, y, u, v, color) {
        const at = this.vertexCount++ * VERTEX_WIDTH;
        const {floats} = this;
        floats[at] = x;
        floats[at + 1] = y;
        floats[at + 2] = u;
        floats[at + 3] = v;
        this.words[at + 4] = color;
    }

    /** @param {?Uint32Array} indices 三角形；不给就当四边形。 */
    end (indices = null) {
        this.indices = indices;
        this.indexCount = indices ? indices.length : this.vertexCount / 4 * 6;
        this.version++;
    }
}
