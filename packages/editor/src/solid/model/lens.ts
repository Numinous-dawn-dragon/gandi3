import {Box, V3, add, dot, sub} from './geometry';

/** 从哪里看。 */
export interface Eye {
    /** 绕竖直方向转了多少（弧度），0 是从正前方看。 */
    yaw: number;
    /** 往下看多少，0 是平视。 */
    pitch: number;
    dist: number;
    target: V3;
    /** 正着看一个面时没有透视。 */
    flat: boolean;
}
export const HOME: Eye = {yaw: 0.42, pitch: 0.42, dist: 330, target: [0, 0, 34], flat: false};
/** 镜头离地至少是到目标距离的几成。再低就和地面成了一条线，站在地上的东西看着像浮着。 */
const LOW = 0.05;
/** 镜头不钻到地面底下。 */
export const above = (eye: Eye): Eye => {
    if (eye.flat) {
        return eye;
    }
    const {yaw, dist, target: [x, y, z]} = eye;
    const [s, c] = [Math.sin(eye.pitch), Math.cos(eye.pitch)];
    const back = -z / s;
    if (z < 0 && s > 0.1 && dist - back > 20) {
        // 平移把目标推到了地面下：换成同一条视线上地面的那一点，画面一点不变
        return {...eye, dist: dist - back, target: [x + (Math.sin(yaw) * c * back), y - (Math.cos(yaw) * c * back), 0]};
    }
    const high = Math.max(0, z);
    return {...eye, target: [x, y, high], pitch: Math.max(eye.pitch, Math.asin(Math.max(-1, LOW - (high / dist))))};
};
const FOV = Math.tan((32 * Math.PI) / 360);

/** 镜头此刻的几个方向，以及空间和屏幕（CSS 像素）的来回换算。 */
export class Lens {
    readonly right: V3;
    readonly up: V3;
    readonly forward: V3;
    readonly from: V3;
    /** 目标那么远的地方，一个单位占几个像素。 */
    readonly scale: number;

    constructor (readonly eye: Eye, readonly width: number, readonly height: number) {
        const {yaw, pitch, dist, target} = eye;
        const [cy, sy, cp, sp] = [Math.cos(yaw), Math.sin(yaw), Math.cos(pitch), Math.sin(pitch)];
        this.right = [cy, sy, 0];
        this.forward = [-sy * cp, cy * cp, -sp];
        this.up = [-sy * sp, cy * sp, cp];
        this.from = add(target, this.forward, -dist);
        this.scale = height / 2 / FOV / dist;
    }

    project (p: V3): [number, number] {
        const d = sub(p, this.from);
        const k = this.eye.flat ? this.scale : (this.scale * this.eye.dist) / Math.max(dot(d, this.forward), 0.1);
        return [(this.width / 2) + (dot(d, this.right) * k), (this.height / 2) - (dot(d, this.up) * k)];
    }

    ray (x: number, y: number): {from: V3; way: V3} {
        const near = add(add(this.eye.target, this.right, (x - (this.width / 2)) / this.scale), this.up, ((this.height / 2) - y) / this.scale);
        return this.eye.flat ? {from: add(near, this.forward, -4000), way: this.forward} : {from: this.from, way: sub(near, this.from)};
    }

    /** 视线落在过 at、朝向 normal 的平面上的哪里。 */
    onPlane (x: number, y: number, at: V3, normal: V3): V3 | null {
        const {from, way} = this.ray(x, y);
        const k = dot(way, normal);
        const s = Math.abs(k) < 1e-6 ? -1 : dot(sub(at, from), normal) / k;
        return s > 0 ? add(from, way, s) : null;
    }

    /** 视线离直线 at + axis × s 最近的 s。 */
    onLine (x: number, y: number, at: V3, axis: V3): number {
        const {from, way} = this.ray(x, y);
        const w = sub(at, from);
        const [a, b, c, d, e] = [dot(axis, axis), dot(axis, way), dot(way, way), dot(axis, w), dot(way, w)];
        const det = (a * c) - (b * b);
        return Math.abs(det) < 1e-6 ? 0 : ((b * e) - (c * d)) / det;
    }

    /** 给显卡的矩阵，按列。 */
    matrix (): Float32Array {
        const {eye, scale, width, height, from} = this;
        const row = (axis: V3, k: number): number[] => [axis[0] * k, axis[1] * k, axis[2] * k, -dot(axis, from) * k];
        const deep = row(this.forward, 1);
        const near = eye.dist * 0.05;
        const far = (eye.dist * 6) + 3000;
        const rows = [
            row(this.right, (scale * eye.dist * 2) / width), row(this.up, (scale * eye.dist * 2) / height),
            eye.flat ? deep.map(n => (n / 5000) * eye.dist) :
                deep.map((n, i) => ((n * (far + near)) / (far - near)) - (i === 3 ? (2 * far * near) / (far - near) : 0)),
            eye.flat ? [0, 0, 0, eye.dist] : deep
        ];
        return Float32Array.from({length: 16}, (_, i) => rows[i % 4][i >> 2]);
    }
}

/** 正好装下这个盒子的镜头。 */
export const fitting = (eye: Eye, box: Box | null, width: number, height: number): Eye => {
    if (!box) {
        return {...HOME, yaw: eye.yaw, pitch: eye.pitch, flat: eye.flat};
    }
    const radius = Math.max(16, Math.hypot(...sub(box.max, box.min)) / 2);
    const middle = add(box.min, box.max).map(n => n / 2) as V3;
    return {...eye, target: middle, dist: Math.max(40, (radius * 1.25) / FOV / Math.min(1, width / Math.max(1, height)))};
};
/** 没有透视、一个舞台单位占 scale 个像素的镜头：画造型那张图用。 */
export const flatEye = (target: V3, height: number, scale: number): Eye => ({...HOME, flat: true, target, dist: height / 2 / FOV / scale});
