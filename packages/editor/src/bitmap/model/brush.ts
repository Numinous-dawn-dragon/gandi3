/**
 * 一支笔刷的全部设置，以及「手的轨迹 → 一串印章」。
 *
 * 这里只算每个印章落在哪、多大、多浓，不碰像素；盖到图层上是 stroke.ts 的事。
 * 所以笔刷库里的预览、CPU 和显卡两条画法用的是同一串印章，画出来一致。
 */

import {RGB, fromHsv, toHsv} from './colour';

/** 灰度笔尖图：255 是满墨。round 是按公式算的圆，不用图。 */
export interface TipImage {
    size: number;
    data: Uint8Array;
}

export interface Brush {
    id: string;
    name: string;
    group: string;
    /** 选中这支笔时的初始大小（像素）。 */
    size: number;
    tip: 'round' | TipImage;
    /** 0–1，只对 round 有用：中心到边缘的实心比例。 */
    hardness: number;
    /** 0.05–1，压扁的程度。 */
    roundness: number;
    /** 弧度。 */
    angle: number;
    /** pen：跟着笔杆倒的方向；没有倾斜数据的设备当沿笔迹。 */
    turn: 'fixed' | 'follow' | 'random' | 'pen';
    /** 间距，相对笔尖直径。 */
    spacing: number;
    /** 0–1，每个印章的浓度；同一笔里会累积。 */
    flow: number;
    /** 散布，相对笔尖直径。 */
    scatter: number;
    sizeJitter: number;
    flowJitter: number;
    /** 压力最轻时还剩多少大小 / 浓度；1 是不受压力影响。 */
    minSize: number;
    minFlow: number;
    /** 笔杆放平时大多少倍、淡多少：铅笔侧着涂一片。没写就是不看倾斜。 */
    tiltSize?: number;
    tiltFlow?: number;
    /** 起笔、收笔变细的长度，相对笔尖直径；只在没有压感时生效。 */
    taperIn: number;
    taperOut: number;
    /** 纸纹：固定在画布上，不跟着笔走。 */
    grain?: {image: TipImage; scale: number; depth: number};
    /** 颜色变化，0–1；perStroke 为真时一笔一个颜色，否则每个印章都变。 */
    tint?: {hue: number; saturation: number; value: number; back: number; perStroke: boolean};
    /** 混色：一边画一边带走底下的颜色。load 是每一步补多少新颜料，0–1。 */
    mix?: {load: number; strength: number};
    /** 湿边：中间变淡、边上留深，0–1。 */
    wet?: number;
    /** 双重笔刷：两支笔都盖到的地方才出墨。scale 是相对主笔尖的大小。 */
    dual?: {tip: Brush['tip']; scale: number; spacing: number; scatter: number};
    /** 像素笔：有它就走整数格那条画法，上面的笔尖、间距、流量都不看。 */
    pixel?: {shape: 'round' | 'square'; dither: boolean};
}

export const baseBrush: Omit<Brush, 'id' | 'name' | 'group'> = {
    size: 12, tip: 'round', hardness: 1, roundness: 1, angle: 0, turn: 'fixed', spacing: 0.08, flow: 1,
    scatter: 0, sizeJitter: 0, flowJitter: 0, minSize: 1, minFlow: 1, taperIn: 0, taperOut: 0
};

export interface Sample {
    x: number;
    y: number;
    /** 0–1；没有压感的设备给 1。 */
    pressure: number;
    /** 毫秒。 */
    time: number;
    /** 笔杆倒了多少，0 是竖直，1 是几乎贴着板子。鼠标和手指没有。 */
    tilt?: number;
    /** 笔杆倒向哪边，弧度。 */
    lean?: number;
}

/** 两个采样之间：方向走短的那边。 */
const between = (a: Sample, b: Sample, t: number): {tilt?: number; lean?: number} => {
    if (a.tilt === undefined || b.tilt === undefined) {
        return {tilt: b.tilt, lean: b.lean};
    }
    const [from, to] = [a.lean ?? 0, b.lean ?? 0];
    return {tilt: a.tilt + ((b.tilt - a.tilt) * t), lean: from + (Math.atan2(Math.sin(to - from), Math.cos(to - from)) * t)};
};

export interface Dab {
    x: number;
    y: number;
    size: number;
    angle: number;
    flow: number;
    /** 从起笔走了多远，收笔变细要用。 */
    at: number;
    /** 颜色变化算出来的颜色；没有就用当前颜色。 */
    colour?: RGB;
}

/** 第 n 个印章的随机数。按序号算，重画同一笔时散布和抖动不变。 */
const noise = (seed: number, n: number, channel: number): number => {
    let h = Math.imul(seed ^ (n * 374761393) ^ (channel * 668265263), 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1103515245);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};

export interface PathOptions {
    size: number;
    /** 0–1 的稳定器。 */
    smoothing: number;
    /** 设备有压感时不套起收笔。 */
    hasPressure: boolean;
    seed: number;
    /** 颜色变化要知道当前颜色和背景色。 */
    colour?: RGB;
    back?: RGB;
}

/** 稳定器拉满时，笔尖落后手的时间常数。 */
const MAX_LAG_MS = 160;

export class BrushPath {
    readonly dabs: Dab[] = [];
    private readonly brush: Brush;
    private readonly options: PathOptions;
    private raw: Sample | null = null;
    private pen: Sample | null = null;
    /** 曲线走到哪：相邻两点的中点，拐弯处不会有折角。 */
    private mid: Sample | null = null;
    private travelled = 0;
    private untilNext = 0;
    private heading = 0;

    constructor (brush: Brush, options: PathOptions) {
        this.brush = brush;
        this.options = options;
    }

    /** 又来一个点，返回新增的印章。 */
    add (sample: Sample): Dab[] {
        const from = this.dabs.length;
        if (!this.pen) {
            this.raw = this.pen = this.mid = sample;
            this.dab(sample);
            this.untilNext = this.gap(sample);
            return this.dabs.slice(from);
        }
        this.raw = sample;
        this.chase(sample.time);
        return this.dabs.slice(from);
    }

    /** 手停着不动时每帧调一次，让落后的笔尖追上来。 */
    tick (time: number): Dab[] {
        const from = this.dabs.length;
        if (this.options.smoothing > 0 && this.raw) {
            this.chase(time);
        }
        return this.dabs.slice(from);
    }

    /** 抬笔：补到手的位置。收笔变细会改动已有的印章，`redraw` 为真时整笔要重盖。 */
    finish (): {dabs: Dab[]; redraw: boolean} {
        const from = this.dabs.length;
        if (this.raw && this.mid && this.pen) {
            this.curve(this.mid, this.pen, this.raw);
        }
        const length = this.brush.taperOut * this.options.size;
        if (length <= 0 || this.options.hasPressure || this.dabs.length < 2) {
            return {dabs: this.dabs.slice(from), redraw: false};
        }
        const reach = Math.min(length, this.travelled);
        for (const dab of this.dabs) {
            const left = this.travelled - dab.at;
            if (left < reach) {
                dab.size *= Math.sqrt(Math.max(0, left / reach));
            }
        }
        return {dabs: this.dabs, redraw: true};
    }

    private chase (time: number): void {
        const raw = this.raw as Sample;
        const pen = this.pen as Sample;
        const lag = Math.min(1, Math.max(0, this.options.smoothing)) * MAX_LAG_MS;
        // 按时间而不是按事件数平滑：125 Hz 的鼠标和 1000 Hz 的数位板手感一样。
        const k = lag <= 0 ? 1 : 1 - Math.exp(-Math.max(0, time - pen.time) / lag);
        const next: Sample = {
            x: pen.x + ((raw.x - pen.x) * k),
            y: pen.y + ((raw.y - pen.y) * k),
            pressure: pen.pressure + ((raw.pressure - pen.pressure) * k),
            time: Math.max(time, pen.time), ...between(pen, raw, k)
        };
        if (Math.hypot(next.x - pen.x, next.y - pen.y) < 0.01) {
            this.pen = {...pen, pressure: next.pressure, time: next.time};
            return;
        }
        const mid: Sample = {
            x: (pen.x + next.x) / 2, y: (pen.y + next.y) / 2,
            pressure: (pen.pressure + next.pressure) / 2, time, ...between(pen, next, 0.5)
        };
        this.curve(this.mid as Sample, pen, mid);
        this.mid = mid;
        this.pen = next;
    }

    /** 二次曲线 a → b，control 是控制点；沿途按间距落印章。 */
    private curve (a: Sample, control: Sample, b: Sample): void {
        const rough = Math.hypot(control.x - a.x, control.y - a.y) + Math.hypot(b.x - control.x, b.y - control.y);
        if (rough < 1e-6) {
            return;
        }
        const steps = Math.min(64, Math.max(1, Math.ceil(rough / 4)));
        let last = a;
        for (let i = 1; i <= steps; i++) {
            const t = i / steps;
            const u = 1 - t;
            const point: Sample = {
                x: (u * u * a.x) + (2 * u * t * control.x) + (t * t * b.x),
                y: (u * u * a.y) + (2 * u * t * control.y) + (t * t * b.y),
                pressure: a.pressure + ((b.pressure - a.pressure) * t),
                time: b.time, ...between(a, b, t)
            };
            this.walk(last, point);
            last = point;
        }
    }

    private walk (a: Sample, b: Sample): void {
        const length = Math.hypot(b.x - a.x, b.y - a.y);
        if (length < 1e-9) {
            return;
        }
        this.heading = Math.atan2(b.y - a.y, b.x - a.x);
        let at = 0;
        while (this.untilNext <= length - at) {
            at += this.untilNext;
            const t = at / length;
            const pressure = a.pressure + ((b.pressure - a.pressure) * t);
            this.travelled += this.untilNext;
            const here = {x: a.x + ((b.x - a.x) * t), y: a.y + ((b.y - a.y) * t), pressure, time: b.time, ...between(a, b, t)};
            this.dab(here);
            this.untilNext = this.gap(here);
        }
        this.untilNext -= length - at;
        this.travelled += length - at;
    }

    private diameter ({pressure, tilt = 0}: Sample): number {
        const {minSize, tiltSize = 0} = this.brush;
        return this.options.size * (minSize + ((1 - minSize) * Math.min(1, Math.max(0, pressure)))) * (1 + (tiltSize * tilt));
    }

    private gap (sample: Sample): number {
        return Math.max(0.5, this.diameter(sample) * this.brush.spacing);
    }

    private dab (sample: Sample): void {
        const {brush, options} = this;
        const n = this.dabs.length;
        const random = (channel: number): number => noise(options.seed, n, channel);
        let size = this.diameter(sample) * (1 - (brush.sizeJitter * random(0)));
        const taper = brush.taperIn * options.size;
        if (taper > 0 && !options.hasPressure && this.travelled < taper) {
            size *= Math.sqrt(this.travelled / taper);
        }
        const pressed = (brush.minFlow + ((1 - brush.minFlow) * Math.min(1, Math.max(0, sample.pressure)))) *
            (1 - ((brush.tiltFlow ?? 0) * (sample.tilt ?? 0)));
        const along = brush.turn === 'pen' && sample.tilt !== undefined ? sample.lean ?? 0 : this.heading;
        const spread = brush.scatter * options.size;
        this.dabs.push({
            x: sample.x + ((random(1) - 0.5) * 2 * spread),
            y: sample.y + ((random(2) - 0.5) * 2 * spread),
            size,
            angle: brush.angle + (brush.turn === 'follow' || brush.turn === 'pen' ? along :
                brush.turn === 'random' ? random(3) * Math.PI * 2 : 0),
            flow: brush.flow * pressed * (1 - (brush.flowJitter * random(4))),
            at: this.travelled,
            colour: this.colour(brush.tint?.perStroke ? 0 : n)
        });
    }

    private colour (n: number): RGB | undefined {
        const {brush: {tint}, options: {colour, back, seed}} = this;
        if (!tint || !colour) {
            return undefined;
        }
        const swing = (channel: number): number => (noise(seed, n, channel) - 0.5) * 2;
        const t = back ? noise(seed, n, 5) * tint.back : 0;
        const [h, s, v] = toHsv(back ? [
            colour[0] + ((back[0] - colour[0]) * t), colour[1] + ((back[1] - colour[1]) * t),
            colour[2] + ((back[2] - colour[2]) * t)
        ] : colour);
        const clamp = (x: number): number => Math.min(1, Math.max(0, x));
        return fromHsv(h + (swing(6) * tint.hue * 180), clamp(s + (swing(7) * tint.saturation)), clamp(v + (swing(8) * tint.value)));
    }
}
