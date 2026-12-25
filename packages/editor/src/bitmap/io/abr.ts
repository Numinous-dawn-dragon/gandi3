import {Brush, TipImage, baseBrush} from '../model/brush';

/**
 * 读 Photoshop 笔刷（.abr）里的笔尖图和间距。
 *
 * 只取笔尖：别的动态设置（散布、压感……）和我们的不是一套，读进来之后在笔刷设置里调。
 * 按公式算的圆笔没有图，跳过。认不出、读不完整的那支跳过，不影响别的。
 */

class Reader {
    at = 0;
    private readonly view: DataView;
    readonly bytes: Uint8Array;

    constructor (bytes: Uint8Array) {
        this.bytes = bytes;
        this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    private step (n: number): number {
        const {at} = this;
        if (at + n > this.bytes.length) {
            throw new Error('abr truncated');
        }
        this.at += n;
        return at;
    }

    u8 (): number {
        return this.view.getUint8(this.step(1));
    }

    u16 (): number {
        return this.view.getUint16(this.step(2));
    }

    u32 (): number {
        return this.view.getUint32(this.step(4));
    }

    word (): string {
        return String.fromCharCode(...this.take(4));
    }

    take (n: number): Uint8Array {
        const at = this.step(n);
        return this.bytes.subarray(at, at + n);
    }
}

const MAX_SIDE = 5000;

/** 上下左右、位深、压没压，后面跟着灰度图。 */
const readTip = (r: Reader): TipImage | null => {
    const [top, left, bottom, right] = [r.u32(), r.u32(), r.u32(), r.u32()];
    const [width, height] = [right - left, bottom - top];
    const depth = r.u16();
    const packed = r.u8();
    if (width < 1 || height < 1 || width > MAX_SIDE || height > MAX_SIDE || (depth !== 8 && depth !== 16)) {
        return null;
    }
    const wide = width * (depth / 8);
    const raw = new Uint8Array(wide * height);
    if (packed) {
        const lengths = Array.from({length: height}, () => r.u16());
        lengths.forEach((length, y) => {
            const row = r.take(length);
            let o = y * wide;
            const end = o + wide;
            // PackBits：正数是照抄几个，负数是重复几次。
            for (let i = 0; i < row.length && o < end;) {
                const n = (row[i++] << 24) >> 24;
                if (n >= 0) {
                    raw.set(row.subarray(i, Math.min(i + n + 1, i + end - o)), o);
                    i += n + 1;
                    o += n + 1;
                } else if (n !== -128) {
                    raw.fill(row[i++], o, Math.min(end, o + 1 - n));
                    o += 1 - n;
                }
            }
        });
    } else {
        raw.set(r.take(raw.length));
    }
    return square(raw, width, height, depth / 8);
};

/** 笔尖原来多大；只看一眼，不往前走。 */
const sideOf = (r: Reader): number => {
    const {at} = r;
    const [top, left, bottom, right] = [r.u32(), r.u32(), r.u32(), r.u32()];
    r.at = at;
    return Math.max(bottom - top, right - left);
};

/** 收成正方形、边长是 2 的幂：缩小时一级级对半，大小不整会漏。 */
const square = (raw: Uint8Array, width: number, height: number, step: number): TipImage => {
    const side = Math.max(width, height);
    const size = Math.min(512, 2 ** Math.max(3, Math.ceil(Math.log2(side))));
    const k = side / size;
    const [ox, oy] = [(side - width) / 2, (side - height) / 2];
    const data = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            let [sum, count] = [0, 0];
            for (let sy = Math.floor(y * k); sy < Math.max(Math.floor(y * k) + 1, (y + 1) * k); sy++) {
                for (let sx = Math.floor(x * k); sx < Math.max(Math.floor(x * k) + 1, (x + 1) * k); sx++) {
                    const [px, py] = [Math.floor(sx - ox), Math.floor(sy - oy)];
                    sum += px >= 0 && py >= 0 && px < width && py < height ? raw[((py * width) + px) * step] : 0;
                    count++;
                }
            }
            data[(y * size) + x] = Math.round(sum / count);
        }
    }
    return {size, data};
};

const brushOf = (tip: TipImage, name: string, side: number, spacing = 0.25): Brush => ({
    ...baseBrush, id: '', group: 'mine', name, tip, size: Math.min(500, Math.max(1, side)),
    spacing: Math.min(3, Math.max(0.02, spacing)), flow: 1
});

/** 认不出来返回 null。 */
export const readAbr = (bytes: Uint8Array, name: string): Brush[] | null => {
    const r = new Reader(bytes);
    const out: Brush[] = [];
    const add = (side: number, tip: TipImage | null, label = '', spacing?: number): void => {
        if (tip) {
            out.push(brushOf(tip, label || `${name} ${out.length + 1}`, side, spacing));
        }
    };
    try {
        const version = r.u16();
        if (version === 1 || version === 2) {
            for (let n = r.u16(); n > 0; n--) {
                const type = r.u16();
                const end = r.u32() + r.at;
                if (type === 2) {
                    r.take(4);
                    const spacing = r.u16() / 100;
                    let label = '';
                    if (version === 2) {
                        const letters = r.u32();
                        label = letters < 256 ? Array.from({length: letters}, () => String.fromCharCode(r.u16())).join('').replace(/\0/g, '') : '';
                    }
                    r.take(9);
                    add(sideOf(r), readTip(r), label, spacing);
                }
                r.at = end;
            }
        } else if (version >= 6 && version <= 10) {
            const minor = r.u16();
            while (r.at + 12 <= bytes.length) {
                if (r.word() !== '8BIM') {
                    break;
                }
                const key = r.word();
                const end = r.u32() + r.at;
                while (key === 'samp' && r.at + 4 < end) {
                    const length = r.u32();
                    const next = r.at + Math.ceil(length / 4) * 4;
                    try {
                        r.take(minor === 1 ? 47 : 301);
                        add(sideOf(r), readTip(r));
                    } catch {
                        // 这一支不完整，看下一支。
                    }
                    r.at = next;
                }
                r.at = end;
            }
        } else {
            return null;
        }
    } catch {
        // 文件断在半路：前面读到的照样能用。
    }
    return out.length ? out.slice(0, 500) : null;
};
