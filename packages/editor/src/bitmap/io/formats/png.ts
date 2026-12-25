import {inflate, need} from './unpack';
import {t} from '@/i18n/core';

/**
 * PNG 编解码。不用画布：画布会预乘，半透明的像素走一趟颜色就变了，Node 和 worker 里也没有。
 *
 * 解码认灰度、RGB、调色板、带不带透明，1–16 位，都换成 8 位 RGBA；色彩配置不管。编码固定 8 位 RGBA。
 */

export interface Picture {
    width: number;
    height: number;
    data: Uint8ClampedArray;
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
/** 单张图最多这么多像素（1 GB）。 */
export const MAX_PIXELS = 2 ** 28;
/** 按颜色类型：一个像素几个数；0 是没有这种类型。 */
const CHANNELS = [1, 0, 3, 1, 2, 0, 4];

/** 每行开头一个字节说这行减过什么，加回去。就地改。 */
const unfilter = (raw: Uint8Array, height: number, stride: number, step: number): void => {
    for (let y = 0; y < height; y++) {
        const at = y * (stride + 1);
        const kind = raw[at];
        const row = at + 1;
        const above = row - stride - 1;
        need(kind <= 4);
        for (let i = 0; kind && i < stride; i++) {
            const left = i >= step ? raw[row + i - step] : 0;
            const up = y ? raw[above + i] : 0;
            if (kind === 1) {
                raw[row + i] += left;
            } else if (kind === 2) {
                raw[row + i] += up;
            } else if (kind === 3) {
                raw[row + i] += (left + up) >> 1;
            } else {
                const corner = y && i >= step ? raw[above + i - step] : 0;
                const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - (2 * corner))];
                raw[row + i] += a <= b && a <= c ? left : b <= c ? up : corner;
            }
        }
    }
};

export const decodePng = async (png: Uint8Array): Promise<Picture> => {
    need(png.length > 33 && SIGNATURE.every((byte, i) => png[i] === byte));
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    const parts: Uint8Array[] = [];
    let palette = new Uint8Array(0);
    let clear = new Uint8Array(0);
    for (let at = 8; at + 12 <= png.length;) {
        const length = view.getUint32(at);
        need(at + 12 + length <= png.length);
        const body = png.subarray(at + 8, at + 8 + length);
        const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
        if (type === 'IDAT') {
            parts.push(body);
        } else if (type === 'PLTE') {
            palette = body.slice();
        } else if (type === 'tRNS') {
            clear = body.slice();
        } else if (type === 'IEND') {
            break;
        }
        at += 12 + length;
    }
    const [width, height, depth, type] = [view.getUint32(16), view.getUint32(20), png[24], png[25]];
    const channels = CHANNELS[type] ?? 0;
    need(width > 0 && height > 0 && width * height <= MAX_PIXELS && channels && [1, 2, 4, 8, 16].includes(depth) &&
        (depth === 8 || type === 0 || (type === 3 ? depth < 8 : depth === 16)));
    if (png[28]) {
        throw new Error(t('不支持隔行扫描的 PNG'));
    }
    const stride = Math.ceil(width * channels * depth / 8);
    const packed = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
    const raw = await inflate(packed, (stride + 1) * height);
    need(raw.length === (stride + 1) * height);
    unfilter(raw, height, stride, Math.max(1, (channels * depth) >> 3));

    const data = new Uint8ClampedArray(width * height * 4);
    const top = (2 ** depth) - 1;
    const key = clear.length >= 2 * channels ? Array.from({length: channels}, (_, c) => (clear[c * 2] << 8) | clear[(c * 2) + 1]) : null;
    for (let y = 0; y < height; y++) {
        const row = (y * (stride + 1)) + 1;
        let p = y * width * 4;
        if (type === 6 && depth === 8) {
            data.set(raw.subarray(row, row + stride), p);
            continue;
        }
        const value = (i: number): number => (depth === 8 ? raw[row + i] : depth === 16 ?
            (raw[row + (i * 2)] << 8) | raw[row + (i * 2) + 1] :
            (raw[row + ((i * depth) >> 3)] >> (8 - depth - ((i * depth) & 7))) & top);
        for (let x = 0; x < width; x++, p += 4) {
            const i = x * channels;
            if (type === 3) {
                const n = value(i);
                data[p] = palette[n * 3];
                data[p + 1] = palette[(n * 3) + 1];
                data[p + 2] = palette[(n * 3) + 2];
                data[p + 3] = clear[n] ?? 255;
                continue;
            }
            const grey = channels < 3;
            data[p] = value(i) * 255 / top;
            data[p + 1] = grey ? data[p] : value(i + 1) * 255 / top;
            data[p + 2] = grey ? data[p] : value(i + 2) * 255 / top;
            data[p + 3] = channels % 2 ? key?.every((k, c) => value(i + c) === k) ? 0 : 255 : value(i + channels - 1) * 255 / top;
        }
    }
    return {width, height, data};
};

const CRC = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return c >>> 0;
});

const chunk = (type: string, body: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + body.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, body.length);
    out.set([...type].map(c => c.charCodeAt(0)), 4);
    out.set(body, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < 8 + body.length; i++) {
        crc = CRC[(crc ^ out[i]) & 255] ^ (crc >>> 8);
    }
    view.setUint32(8 + body.length, ~crc >>> 0);
    return out;
};

/** 一次压这么多字节，压完一段让一下主线程。 */
const PIECE = 1 << 20;

export const encodePng = async ({width, height, data}: Picture): Promise<Uint8Array> => {
    const stream = new CompressionStream('deflate');
    const writer = stream.writable.getWriter();
    const packed = new Response(stream.readable).arrayBuffer();
    const stride = width * 4;
    const rows = Math.max(1, Math.floor(PIECE / stride));
    for (let start = 0; start < height; start += rows) {
        const end = Math.min(height, start + rows);
        const piece = new Uint8Array((end - start) * (stride + 1));
        for (let y = start, o = 0; y < end; y++) {
            const p = y * stride;
            let [none, left, up] = [0, 0, 0];
            // 原样、减左边、减上边，哪种剩下的数最小就用哪种：大片同色和渐变都压得动。
            for (let i = 0; i < stride; i++) {
                const v = data[p + i];
                const a = (v - (i >= 4 ? data[p + i - 4] : 0)) & 255;
                const b = (v - (y ? data[p + i - stride] : 0)) & 255;
                none += v < 128 ? v : 256 - v;
                left += a < 128 ? a : 256 - a;
                up += b < 128 ? b : 256 - b;
            }
            const kind = none <= left && none <= up ? 0 : left <= up ? 1 : 2;
            piece[o++] = kind;
            for (let i = 0; i < stride; i++) {
                piece[o++] = data[p + i] - (kind === 1 ? i >= 4 ? data[p + i - 4] : 0 : kind === 2 && y ? data[p + i - stride] : 0);
            }
        }
        await writer.write(piece);
    }
    void writer.close();
    const head = new Uint8Array(13);
    const view = new DataView(head.buffer);
    view.setUint32(0, width);
    view.setUint32(4, height);
    head.set([8, 6], 8);
    const parts = [new Uint8Array(SIGNATURE), chunk('IHDR', head), chunk('IDAT', new Uint8Array(await packed)), chunk('IEND', new Uint8Array(0))];
    return new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
};

/** 缩到长边不超过 side，做缩略图用；本来就小的不动。 */
export const shrink = ({width, height, data}: Picture, side: number): Picture => {
    const k = Math.min(1, side / Math.max(width, height));
    const [w, h] = [Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k))];
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0, o = 0; y < h; y++) {
        const [y0, y1] = [Math.floor(y * height / h), Math.max(Math.floor(y * height / h) + 1, Math.floor((y + 1) * height / h))];
        for (let x = 0; x < w; x++, o += 4) {
            const [x0, x1] = [Math.floor(x * width / w), Math.max(Math.floor(x * width / w) + 1, Math.floor((x + 1) * width / w))];
            const sum = [0, 0, 0, 0];
            for (let sy = y0; sy < y1; sy++) {
                for (let sx = x0; sx < x1; sx++) {
                    const p = ((sy * width) + sx) * 4;
                    const a = data[p + 3];
                    sum[0] += data[p] * a;
                    sum[1] += data[p + 1] * a;
                    sum[2] += data[p + 2] * a;
                    sum[3] += a;
                }
            }
            if (sum[3]) {
                out.set([sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3], sum[3] / ((y1 - y0) * (x1 - x0))], o);
            }
        }
    }
    return {width: w, height: h, data: out};
};
