/**
 * 立体画面的几何：镜头斜着看时世界怎么落到屏幕上，以及反过来。
 * 世界坐标的 x、y 就是积木里的坐标，z 是离地多高。矩阵都是列主序。
 */
/** 着色器里 space 数组的长度（vec4）。 */
export const SPACE_ROWS = 32;
/** 倾斜到这个角度时角色完全立起来，之前是慢慢站起来的，所以从平面到立体能连续地过渡。 */
const UPRIGHT_AT = Math.PI / 4;
export const MAX_TILT = 80 * Math.PI / 180;

export const multiply = (a, b) => {
    const out = new Float64Array(16);
    for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
    }
    return out;
};

export const inverse = m => {
    const a = Array.from({length: 4}, (_, r) => [...Array.from({length: 4}, (_, c) => m[c * 4 + r]), ...Array.from({length: 4}, (_, c) => Number(c === r))]);
    for (let k = 0; k < 4; k++) {
        let best = k;
        for (let r = k + 1; r < 4; r++) if (Math.abs(a[r][k]) > Math.abs(a[best][k])) best = r;
        [a[k], a[best]] = [a[best], a[k]];
        const pivot = a[k][k];
        for (let c = 0; c < 8; c++) a[k][c] /= pivot;
        for (let r = 0; r < 4; r++) {
            const by = a[r][k];
            if (r !== k && by !== 0) for (let c = 0; c < 8; c++) a[r][c] -= by * a[k][c];
        }
    }
    return Float64Array.from({length: 16}, (_, i) => a[i % 4][4 + (i >> 2)]);
};

const fromRows = (...rows) => Float64Array.from({length: 16}, (_, i) => rows[i % 4][i >> 2]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const apply = (m, x, y, z) => [0, 1, 2, 3].map(r => m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r]);

/** 透视的 z、w 两行。zeroToOne：深度是 0 到 1（WebGPU）还是 -1 到 1（WebGL）。 */
const perspective = (forward, eye, near, far, zeroToOne) => {
    const w = [...forward, -dot(forward, eye)];
    const k = zeroToOne ? far / (far - near) : (far + near) / (far - near);
    const shift = (zeroToOne ? 1 : 2) * far * near / (far - near);
    return [w.map((v, i) => v * k - (i === 3 ? shift : 0)), w];
};

/** 镜头斜着看时的一切。 */
export class Space {
    /**
     * @param {Camera} camera 倾斜的镜头。
     * @param {boolean} zeroToOne 见 perspective。
     * @param {boolean} shaken 带不带震动。
     */
    constructor (camera, zeroToOne = true, shaken = true) {
        const {x, y, z = 0, zoom, rotation, width, height, jolt} = camera;
        const tilt = Math.min(MAX_TILT, camera.tilt);
        const [c, s] = [Math.cos(rotation), Math.sin(rotation)];
        const [sin, cos] = [Math.sin(tilt), Math.cos(tilt)];
        const lens = 1 / Math.tan(camera.fov / 2);
        const distance = height / 2 * lens / zoom;
        // 角色站起来多少：0 是平躺在地上（和平面画面一样），1 是笔直。高度跟着打折，从平面倾斜过来时不会突然长高
        const stand = Math.PI / 2 * smooth(tilt / UPRIGHT_AT);
        this.lean = [Math.cos(stand), Math.sin(stand)];
        const target = [x + (shaken ? camera.shakeX : 0), y + (shaken ? camera.shakeY : 0), z * this.lean[1]];
        this.zeroToOne = zeroToOne;
        this.right = [c, s, 0];
        this.back = [-s, c, 0];
        this.forward = [-s * sin, c * sin, -cos];
        this.up = [-s * cos, c * cos, sin];
        this.distance = distance;
        this.target = target;
        this.eye = target.map((n, i) => n - this.forward[i] * distance);
        this.near = Math.max(1, distance * 0.12);
        this.far = distance * 8 + 2000;
        this.lens = [width / height / lens, 1 / lens];
        const [deep, w] = perspective(this.forward, this.eye, this.near, this.far, zeroToOne);
        const across = [...this.right, -dot(this.right, this.eye)].map(n => n * lens * height / width);
        const upward = [...this.up, -dot(this.up, this.eye)].map(n => n * lens);
        if (shaken) {
            for (let i = 0; i < 4; i++) {
                across[i] += w[i] * jolt[0] * 2 / width;
                upward[i] += w[i] * jolt[1] * 2 / height;
            }
        }
        this.matrix = fromRows(across, upward, deep, w);
        this.inverse = inverse(this.matrix);
    }

    /** 穿过画面上一点（-1 到 1，y 向上）的视线 {from, to}。 */
    ray (u, v) {
        const at = depth => {
            const p = [0, 1, 2, 3].map(r => this.inverse[r] * u + this.inverse[4 + r] * v + this.inverse[8 + r] * depth + this.inverse[12 + r]);
            return [p[0] / p[3], p[1] / p[3], p[2] / p[3]];
        };
        const from = at(this.zeroToOne ? 0 : -1);
        const to = at(1);
        return {from, along: to.map((n, i) => n - from[i])};
    }

    /** 视线落在地上的哪里。看向天空时取视线能到的最远处。ground 见 Ground。 */
    land (u, v, ground = null) {
        const {from, along} = this.ray(u, v);
        const down = along[2] < -1e-9;
        const reach = z => (down ? Math.max(0, Math.min(1, (z - from[2]) / along[2])) : 1);
        const at = t => [from[0] + along[0] * t, from[1] + along[1] * t];
        if (!ground || !down || ground.high === ground.low) return at(reach(0));
        // 沿视线一格一格往前走，第一次低于地面的地方就是
        const [start, stop] = [reach(ground.high * this.lean[1]), reach(ground.low * this.lean[1])];
        const length = Math.hypot(along[0], along[1]) * (stop - start);
        const steps = Math.min(400, Math.ceil(length / Math.max(2, Math.min(ground.wide, ground.tall) / 2)));
        for (let i = 0; i <= steps; i++) {
            const t = start + (stop - start) * (steps ? i / steps : 1);
            const spot = at(t);
            if (from[2] + along[2] * t <= ground.at(...spot) * this.lean[1] + 1e-3) return spot;
        }
        return at(reach(0));
    }

    /** 画面盖住的地面，四个角。地平线以上的收到视线最远处。 */
    corners () {
        const far = this.distance * 3;
        return [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([u, v]) => {
            const [x, y] = this.land(u, v);
            const [dx, dy] = [x - this.target[0], y - this.target[1]];
            const k = Math.min(1, far / Math.max(1, Math.hypot(dx, dy)));
            return [this.target[0] + dx * k, this.target[1] + dy * k];
        });
    }

    /** 世界里的一点在画面的哪里 [u, v]，在镜头后面是 null。 */
    show (x, y, z) {
        const [cx, cy, , w] = apply(this.matrix, x, y, z);
        return w > this.near ? [cx / w, cy / w] : null;
    }

    /** 从 z = height 的水面往下看到的倒影用的矩阵。frame 见 mirrorFrame。 */
    mirrored (height, [wide, tall, x, y] = [1, 1, 0, 0]) {
        const m = multiply(this.matrix, fromRows([1, 0, 0, 0], [0, 1, 0, 0], [0, 0, -1, 2 * height], [0, 0, 0, 1]));
        for (let c = 0; c < 16; c += 4) {
            m[c] = (m[c] - x * m[c + 3]) / wide;
            m[c + 1] = (m[c + 1] - y * m[c + 3]) / tall;
        }
        return m;
    }

    /**
     * 倒影图要画多大一块：[宽, 高, 中心 x, 中心 y]，画面自己是 [1, 1, 0, 0]。
     * 镜子只有水面那一面，比水面高的积水映的是画面外更靠下的地方，只画画面这么大，靠近边缘的积水就没东西可映。
     * @param {number} water 镜子多高。
     * @param {number} top 会映东西的面里最高的有多高。
     */
    mirrorFrame (water, top) {
        const low = [-1, -1];
        const high = [1, 1];
        if (top > water + 0.5) {
            for (const [u, v] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
                const {from, along} = this.ray(u, v);
                if (along[2] > -1e-9) continue;
                const t = Math.max(0, Math.min(1, (top - from[2]) / along[2]));
                const seen = this.show(from[0] + along[0] * t, from[1] + along[1] * t, 2 * water - top);
                if (!seen) continue;
                // 留一点给波纹的晃动；再远就不管了，不然整张倒影都糊
                for (const i of [0, 1]) {
                    low[i] = Math.max(-2.5, Math.min(low[i], seen[i] - 0.06));
                    high[i] = Math.min(2.5, Math.max(high[i], seen[i] + 0.06));
                }
            }
        }
        return [(high[0] - low[0]) / 2, (high[1] - low[1]) / 2, (high[0] + low[0]) / 2, (high[1] + low[1]) / 2];
    }
}

const smooth = t => {
    const k = Math.max(0, Math.min(1, t));
    return k * k * (3 - 2 * k);
};

/**
 * 平着看的画面给整屏着色器的那一块数：能换算世界坐标，没有深度，处处照得到太阳。
 * @param {Array<number>} matrix 世界 → 画面的 [a, b, c, d, tx, ty]。
 */
export const flatSpace = ([a, b, c, d, tx, ty], lighting, zeroToOne) => {
    const block = new Float32Array(SPACE_ROWS * 4);
    const det = a * d - b * c;
    block.set([a, b, 0, 0, c, d, 0, 0, 0, 0, 0, 0, tx, ty, 0, 1]);
    block.set([(d * -tx + c * ty) / det, (b * tx - a * ty) / det, 1, 1], 16);
    block[32] = 1;
    block[59] = zeroToOne ? -1 : 1;
    block.set(lighting && lighting.enabled ? [...lighting.sun.color, 0, ...lighting.sun.direction, 0] : [0, 0, 0, 0, 0, 0, 1, 0], 72);
    block.set([d / det, -b / det, 0, 0, -c / det, a / det, 0, 0, 0, 0, 0, 0, (c * ty - d * tx) / det, (b * tx - a * ty) / det, 0, 1], 112);
    return block;
};

/** 太阳从 direction（朝着太阳）看下来，盖住镜头前这一片。按影子图的像素对齐，镜头移动时影子边不闪。 */
export const sunView = ({target, forward, distance, zeroToOne}, direction, width, pixels) => {
    const across = Math.hypot(direction[0], direction[1]) > 1e-3 ? [-direction[1], direction[0], 0] : [1, 0, 0];
    const length = Math.hypot(...across);
    const right = across.map(n => n / length);
    const up = [
        direction[1] * right[2] - direction[2] * right[1], direction[2] * right[0] - direction[0] * right[2], direction[0] * right[1] - direction[1] * right[0]
    ];
    const half = width * 0.95;
    const centre = [target[0] + forward[0] * distance * 0.2, target[1] + forward[1] * distance * 0.2, 0];
    const step = half * 2 / pixels;
    const row = axis => [...axis.map(n => n / half), -Math.round(dot(axis, centre) / step) * step / half];
    const deep = half + 1200;
    const toward = direction.map(n => -n / deep);
    const z = [...toward, dot(direction, centre) / deep];
    return fromRows(row(right), row(up), zeroToOne ? z.map((n, i) => n / 2 + (i === 3 ? 0.5 : 0)) : z, [0, 0, 0, 1]);
};

/** 灯的六个方向：[前, 右, 上]，次序和着色器里挑面的一致。 */
const SIDES = [
    [[1, 0, 0], [0, 1, 0], [0, 0, 1]], [[-1, 0, 0], [0, 1, 0], [0, 0, 1]], [[0, 1, 0], [1, 0, 0], [0, 0, 1]],
    [[0, -1, 0], [1, 0, 0], [0, 0, 1]], [[0, 0, 1], [1, 0, 0], [0, 1, 0]], [[0, 0, -1], [1, 0, 0], [0, 1, 0]]
];
export const lampView = (position, near, far, side, zeroToOne) => {
    const [forward, right, up] = SIDES[side];
    const [deep, w] = perspective(forward, position, near, far, zeroToOne);
    return fromRows([...right, -dot(right, position)], [...up, -dot(up, position)], deep, w);
};
