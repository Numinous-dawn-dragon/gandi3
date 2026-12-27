import {DETAIL, MARK_WIDTH, RADIUS, REVISION} from './Ink';
import {IMAGE_WIDTH} from './Images';
import {Probe, readPixels} from './Query';
import {EFFECTS, FLAGS, LINK_WIDTH, SPRITE_WIDTH} from './World';

const SHIFT = 6;
const SIDE = 1 << SHIFT; // 一格见方多少个舞台单位
const MOST = 2048; // 最多留这么多格
const WHOLE = [0, 0, SIDE - 1, SIDE - 1];

/**
 * 画笔层在 CPU 上的样子，「碰到颜色」用。显卡上的画面要等几帧才读得回来，所以照着账自己画，
 * 问到哪一小格才画哪一小格。每个整数坐标一个点，边缘不带过渡色：碰到就是碰到。
 */
export class Paper {
    constructor (ink) {
        this.ink = ink;
        this.cells = new Map();
        this.last = null;
        this.pixels = new WeakMap(); // 图章的图片 → 像素，扩展的画布会变，记着是第几版的
        this.probe = new Probe();
        this.color = [0, 0, 0];
    }

    /** (x, y) 的颜色（0 到 255，没预乘）写进 out，返回不透明度。 */
    sample (x, y, out) {
        const px = Math.round(x);
        const py = Math.round(y);
        const {data} = this._cell(px >> SHIFT, py >> SHIFT);
        const at = ((py & (SIDE - 1)) << SHIFT | (px & (SIDE - 1))) * 4;
        const alpha = data[at + 3];
        if (alpha === 0) return 0;
        for (let k = 0; k < 3; k++) out[k] = data[at + k] * 255 / alpha;
        return alpha / 255;
    }

    solid (x, y) {
        return this.sample(x, y, this.color) > 0;
    }

    _cell (cx, cy) {
        const {ink, last} = this;
        if (last && last.cx === cx && last.cy === cy && last.at === ink.count && last.epoch === ink.epoch) return last;
        const key = cx * 67108864 + cy;
        let cell = this.cells.get(key);
        if (!cell) {
            if (this.cells.size >= MOST) this.cells.clear();
            const data = new Uint8ClampedArray(SIDE * SIDE * 4);
            cell = {cx, cy, data, words: new Uint32Array(data.buffer), at: 0, epoch: -1, blank: true};
            this.cells.set(key, cell);
        }
        this._update(cell);
        return (this.last = cell);
    }

    _update (cell) {
        const {ink} = this;
        const left = cell.cx * SIDE;
        const bottom = cell.cy * SIDE;
        const right = left + SIDE - 1;
        const top = bottom + SIDE - 1;
        if (cell.epoch !== ink.epoch) {
            if (!cell.blank) cell.words.fill(0);
            cell.blank = ink.base.length === 0;
            for (const picture of ink.base) this._lay(cell, picture, left, bottom);
            cell.epoch = ink.epoch;
            cell.at = 0;
        }
        const {marks, words, count, mixes} = ink;
        let next = 0;
        let room = WHOLE; // 裁剪框里剩下这一格的哪一片 [左, 下, 右, 上]
        for (let i = cell.at, at = i * MARK_WIDTH; i < count; i++, at += MARK_WIDTH) {
            const x0 = marks[at];
            const y0 = marks[at + 1];
            const x1 = marks[at + 2];
            const y1 = marks[at + 3];
            const radius = marks[at + RADIUS];
            const r = radius < 0 ? 0 : (radius > 0.5 ? radius : 0.5) + 1e-3; // 再细的线也占满一个点
            while (next < mixes.length && mixes[next].at <= i) {
                const {mix} = mixes[next++];
                room = mix && mix.clip ? within(mix.clip, left, bottom) : WHOLE;
            }
            if ((x0 < x1 ? x0 : x1) - r > right || (x0 > x1 ? x0 : x1) + r < left) continue;
            if ((y0 < y1 ? y0 : y1) - r > top || (y0 > y1 ? y0 : y1) + r < bottom) continue;
            if (radius >= 0) {
                // 长的斜线外框很大，真穿过这一格的不多：格子的四角都在线的同一边就不用画
                const dx = x1 - x0;
                const dy = y1 - y0;
                const away = (left + SIDE / 2 - x0) * dy - (bottom + SIDE / 2 - y0) * dx;
                const reach = (dx < 0 ? -dx : dx) + (dy < 0 ? -dy : dy);
                if ((away < 0 ? -away : away) > reach * (SIDE / 2 + r)) continue;
            }
            cell.blank = false;
            if (radius < 0) this._stamp(cell, words[at + DETAIL], left, bottom, marks, at, room);
            else stroke(cell, x0 - left, y0 - bottom, x1 - left, y1 - bottom, r, words[at + DETAIL], room);
        }
        cell.at = count;
    }

    _stamp ({data}, id, left, bottom, marks, at, room) {
        const {ink, probe, color} = this;
        const pixels = this._pixelsOf(ink.sources[id], ink.infos[id * IMAGE_WIDTH + REVISION]);
        if (!pixels) return;
        const warped = (ink.links.data[id * LINK_WIDTH + FLAGS] & EFFECTS) !== 0;
        probe.fill(ink.sprites.data, id * SPRITE_WIDTH, ink.infos, id * IMAGE_WIDTH, pixels, warped);
        const right = Math.min(room[2], Math.floor(marks[at + 2] - left));
        const top = Math.min(room[3], Math.floor(marks[at + 3] - bottom));
        const start = Math.max(room[0], Math.ceil(marks[at] - left));
        for (let y = Math.max(room[1], Math.ceil(marks[at + 1] - bottom)); y <= top; y++) {
            for (let x = start; x <= right; x++) {
                const alpha = probe.sample(left + x, bottom + y, color);
                if (alpha > 0) blend(data, (y << SHIFT | x) * 4, color[0], color[1], color[2], alpha);
            }
        }
    }

    /** 从显卡读回来的画面，最上面一行在前，最外一圈是给相邻的图留的。 */
    _lay ({words}, {box, width, height, data}, left, bottom) {
        if (box[0] > left + SIDE || box[2] < left || box[1] > bottom + SIDE || box[3] < bottom) return;
        const kx = width / (box[2] - box[0]);
        const ky = height / (box[3] - box[1]);
        const pixels = new Uint32Array(data.buffer, data.byteOffset, width * height);
        for (let y = 0; y < SIDE; y++) {
            const row = Math.floor((box[3] - bottom - y) * ky);
            if (row < 1 || row >= height - 1) continue;
            for (let x = 0; x < SIDE; x++) {
                const column = Math.floor((left + x - box[0]) * kx);
                if (column >= 1 && column < width - 1) words[y << SHIFT | x] = pixels[row * width + column];
            }
        }
    }

    _pixelsOf (source, revision) {
        if (!source) return null;
        let known = this.pixels.get(source);
        if (!known || known.revision !== revision) this.pixels.set(source, known = {revision, pixels: readPixels(source, true)});
        return known.pixels;
    }
}

const within = (clip, left, bottom) => [
    Math.max(0, Math.ceil(clip[0] - left)), Math.max(0, Math.ceil(clip[1] - bottom)), Math.min(SIDE - 1, Math.floor(clip[2] - left)), Math.min(SIDE - 1, Math.floor(clip[3] - bottom))
];

/** 往预乘的画面上盖一点。 */
const blend = (data, at, r, g, b, alpha) => {
    const rest = 1 - alpha;
    data[at] = r * alpha + data[at] * rest;
    data[at + 1] = g * alpha + data[at + 1] * rest;
    data[at + 2] = b * alpha + data[at + 2] * rest;
    data[at + 3] = 255 * alpha + data[at + 3] * rest;
};

/** 一笔圆头的线。它是凸的，所以每一行只有连着的一段：两头的圆和两条直边，最左和最右到哪。 */
const stroke = ({data, words}, x0, y0, x1, y1, r, color, room) => {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const length = Math.sqrt(dx * dx + dy * dy);
    const nx = length > 0 ? -dy / length * r : 0;
    const ny = length > 0 ? dx / length * r : 0;
    const alpha = color >>> 24;
    const top = Math.min(room[3], Math.floor((y0 > y1 ? y0 : y1) + r));
    for (let y = Math.max(room[1], Math.ceil((y0 < y1 ? y0 : y1) - r)); y <= top; y++) {
        let left = Infinity;
        let right = -Infinity;
        const a = r * r - (y - y0) * (y - y0);
        if (a >= 0) {
            const s = Math.sqrt(a);
            left = x0 - s;
            right = x0 + s;
        }
        const b = r * r - (y - y1) * (y - y1);
        if (b >= 0) {
            const s = Math.sqrt(b);
            if (x1 - s < left) left = x1 - s;
            if (x1 + s > right) right = x1 + s;
        }
        if (dy !== 0) {
            for (let side = -1; side <= 1; side += 2) {
                const t = (y - y0 - side * ny) / dy;
                if (t < 0 || t > 1) continue;
                const x = x0 + side * nx + t * dx;
                if (x < left) left = x;
                if (x > right) right = x;
            }
        }
        const from = Math.max(room[0], Math.ceil(left));
        const to = Math.min(room[2], Math.floor(right));
        if (from > to) continue;
        const row = y << SHIFT;
        if (alpha === 255) words.fill(color, row + from, row + to + 1);
        else for (let x = from; x <= to; x++) blend(data, (row + x) * 4, color & 255, color >>> 8 & 255, color >>> 16 & 255, alpha / 255);
    }
};
