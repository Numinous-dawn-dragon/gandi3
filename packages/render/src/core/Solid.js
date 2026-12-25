/**
 * 一个顶点 13 个数：x y z（角色自己的坐标，原点在脚下）、u v（贴图上 0 到 1）、朝向 x y z、
 * 贴图、发光贴图（负的是天黑才亮）、法线贴图（都是图片编号）、出了图怎么办（WRAP）、凹凸强几倍。
 */
export const SOLID_WIDTH = 13;
/** 出了图的边：沿用边上的颜色、重复铺、透明。 */
export const WRAP = {clamp: 0, repeat: 1, clear: 2};

/** 有体积的东西：几个面拼成的网格，面上贴着造型。房子、木箱、水井，以及地图落差处的侧面。 */
export class Solid {
    constructor () {
        this.floats = new Float32Array(0);
        this.vertexCount = 0;
        this.version = 0;
        this.reach = 0; // 离原点最远的顶点，粗略剔除用
        this.groups = []; // 贴图有自己纹理的面要分开画 [{image, first, count}]，image 是 0 的在图集里
    }

    get indexCount () {
        return this.vertexCount / 4 * 6;
    }

    begin () {
        this.vertexCount = 0;
        this.groups = [];
        this.reach = 0;
    }

    /**
     * 加一个四边形。
     * @param {Array<Array<number>>} corners 左上、右上、左下、右下的 [x, y, z]。
     * @param {Array<number>} normal 朝向，长度是 1。
     * @param {Array} rect 贴图上的 [u, v, 宽, 高]，或者四个角各自的 [u, v]。
     * @param {number} image 图片编号。
     * @param {number} glow 发光的那张，没有是 0。
     * @param {boolean} solo 贴图有自己的纹理，不在图集里。
     */
    quad (corners, normal, rect, image, glow = 0, solo = false) {
        this._open(image, solo);
        corners.forEach((corner, k) => {
            this._vertex(corner, rect[0].length ? rect[k] : [rect[0] + (k & 1) * rect[2], rect[1] + (k >> 1) * rect[3]], normal, [image, glow, 0, WRAP.clamp, 1]);
        });
    }

    /**
     * 加一个凸多边形。
     * @param {Array<object>} vertices 逆时针的 {p 位置, n 朝向}。
     * @param {Array<Array<number>>} uv 每个顶点在贴图上的位置，可以超出 0 到 1。
     * @param {object} look {image, glow, map, wrap, bump, solo}，意思见 SOLID_WIDTH。
     */
    polygon (vertices, uv, {image, glow = 0, map = 0, wrap = WRAP.clamp, bump = 1, solo = false}) {
        const look = [image, glow, map, wrap, bump];
        const put = i => this._vertex(vertices[i].p, uv[i], vertices[i].n, look);
        // 从第一个顶点扇形铺开，两个三角一组；剩单个时后一半塌成一条线
        for (let i = 1; i < vertices.length - 1; i += 2) {
            this._open(image, solo);
            const last = Math.min(i + 2, vertices.length - 1);
            put(last);
            put(i + 1);
            put(0);
            put(i);
        }
    }

    /** 准备放四个顶点。 */
    _open (image, solo) {
        const own = solo ? image : 0;
        const last = this.groups[this.groups.length - 1];
        if (last && last.image === own) last.count += 6;
        else this.groups.push({image: own, first: this.indexCount, count: 6});
        const need = (this.vertexCount + 4) * SOLID_WIDTH;
        if (need <= this.floats.length) return;
        const floats = new Float32Array(Math.max(need, this.floats.length * 2, SOLID_WIDTH * 24));
        floats.set(this.floats);
        this.floats = floats;
    }

    _vertex (p, uv, normal, look) {
        this.floats.set([p[0], p[1], p[2], uv[0], uv[1], normal[0], normal[1], normal[2], ...look], this.vertexCount++ * SOLID_WIDTH);
        this.reach = Math.max(this.reach, Math.hypot(p[0], p[1], p[2]));
    }

    end () {
        this.version++;
    }

    /**
     * 线段（自己的坐标）穿过哪个面，返回最近的那个在线段上的位置（0 到 1），没穿过是 null。
     * 背对着的也算。
     */
    hit ([fx, fy, fz], [ax, ay, az]) {
        // 离得远的不用逐面查：原点到线段的距离比最远的顶点还大
        const nearest = Math.max(0, Math.min(1, -(fx * ax + fy * ay + fz * az) / (ax * ax + ay * ay + az * az)));
        if (Math.hypot(fx + ax * nearest, fy + ay * nearest, fz + az * nearest) > this.reach) return null;
        const {floats} = this;
        const end = this.vertexCount * SOLID_WIDTH;
        const stride = SOLID_WIDTH * 4;
        let best = null;
        for (let at = 0; at < end; at += stride) {
            for (let half = 0; half < 2; half++) {
                const o = at + half * 2 * SOLID_WIDTH; // 左上 右上 左下，再 左下 右上 右下
                const p = at + SOLID_WIDTH;
                const q = at + (half ? 3 : 2) * SOLID_WIDTH;
                const px = floats[p] - floats[o];
                const py = floats[p + 1] - floats[o + 1];
                const pz = floats[p + 2] - floats[o + 2];
                const qx = floats[q] - floats[o];
                const qy = floats[q + 1] - floats[o + 1];
                const qz = floats[q + 2] - floats[o + 2];
                const hx = ay * qz - az * qy;
                const hy = az * qx - ax * qz;
                const hz = ax * qy - ay * qx;
                const det = px * hx + py * hy + pz * hz;
                if (Math.abs(det) < 1e-9) continue;
                const sx = fx - floats[o];
                const sy = fy - floats[o + 1];
                const sz = fz - floats[o + 2];
                const u = (sx * hx + sy * hy + sz * hz) / det;
                if (u < 0 || u > 1) continue;
                const gx = sy * pz - sz * py;
                const gy = sz * px - sx * pz;
                const gz = sx * py - sy * px;
                const v = (ax * gx + ay * gy + az * gz) / det;
                if (v < 0 || u + v > 1) continue;
                const t = (qx * gx + qy * gy + qz * gz) / det;
                if (t > 0 && t < 1 && (best === null || t < best)) best = t;
            }
        }
        return best;
    }
}
