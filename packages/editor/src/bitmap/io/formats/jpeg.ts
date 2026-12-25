import {Picture} from './png';

/**
 * 最简单的 JPEG 编码，只给 PSD 的缩略图用：PSD 规定缩略图是 JPEG，而画布在 Node 和 worker 里不一定有。
 * 基线、不降采样；霍夫曼表每个码一样长（合法，只是文件大一点，缩略图无所谓）。透明的地方垫白。
 */

const ZIGZAG = Array.from({length: 64}, (_, i) => i).sort((a, b) => {
    const [ra, rb] = [(a >> 3) + (a & 7), (b >> 3) + (b & 7)];
    return ra - rb || (ra % 2 ? a - b : b - a);
});
const QUANT = ZIGZAG.map(i => 3 + (((i >> 3) + (i & 7)) * 2));
const WAVE = Array.from({length: 64}, (_, i) =>
    Math.cos((((i & 7) * 2) + 1) * (i >> 3) * Math.PI / 16) * (i >> 3 ? 0.5 : Math.SQRT1_2 / 2));
/** 高四位是前面几个零，低四位是几位数。 */
const RUNS = [0, 0xf0, ...Array.from({length: 256}, (_, i) => i).filter(i => (i & 15) > 0 && (i & 15) <= 10)];
const CODE = new Map(RUNS.map((value, i) => [value, i]));

export const encodeJpeg = ({width, height, data}: Picture): Uint8Array => {
    const out: number[] = [0xff, 0xd8];
    const word = (n: number): number[] => [n >> 8, n & 255];
    const segment = (mark: number, body: number[]): void => {
        out.push(0xff, mark, ...word(body.length + 2), ...body);
    };
    segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
    segment(0xdb, [0, ...QUANT]);
    segment(0xc0, [8, ...word(height), ...word(width), 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
    // 直流 12 个码、每个 4 位；交流 162 个码、每个 8 位。
    segment(0xc4, [0, ...Array.from({length: 16}, (_, i) => (i === 3 ? 12 : 0)), ...Array.from({length: 12}, (_, i) => i)]);
    segment(0xc4, [0x10, ...Array.from({length: 16}, (_, i) => (i === 7 ? RUNS.length : 0)), ...RUNS]);
    segment(0xda, [3, 1, 0, 2, 0, 3, 0, 0, 63, 0]);

    let [held, count] = [0, 0];
    const bits = (value: number, length: number): void => {
        for (let i = length - 1; i >= 0; i--) {
            held = (held << 1) | ((value >> i) & 1);
            if (++count === 8) {
                out.push(held);
                if (held === 255) {
                    out.push(0);
                }
                [held, count] = [0, 0];
            }
        }
    };
    const sizeOf = (n: number): number => (n ? 32 - Math.clz32(Math.abs(n)) : 0);
    const amount = (n: number): void => bits(n < 0 ? n + (2 ** sizeOf(n)) - 1 : n, sizeOf(n));
    const last = [0, 0, 0];
    for (let y = 0; y < height; y += 8) {
        for (let x = 0; x < width; x += 8) {
            const blocks = [new Float64Array(64), new Float64Array(64), new Float64Array(64)];
            for (let i = 0; i < 64; i++) {
                const p = ((Math.min(height - 1, y + (i >> 3)) * width) + Math.min(width - 1, x + (i & 7))) * 4;
                const a = data[p + 3] / 255;
                const [r, g, b] = [0, 1, 2].map(c => (data[p + c] * a) + (255 * (1 - a)));
                const light = (0.299 * r) + (0.587 * g) + (0.114 * b);
                blocks[0][i] = light - 128;
                blocks[1][i] = (b - light) * 0.5643;
                blocks[2][i] = (r - light) * 0.7133;
            }
            blocks.forEach((block, c) => {
                const half = new Float64Array(64);
                for (let i = 0; i < 64; i++) {
                    for (let k = 0; k < 8; k++) {
                        half[i] += block[(i & 56) + k] * WAVE[((i & 7) * 8) + k];
                    }
                }
                const values = ZIGZAG.map((i, n) => {
                    let sum = 0;
                    for (let k = 0; k < 8; k++) {
                        sum += half[(k * 8) + (i & 7)] * WAVE[(i & 56) + k];
                    }
                    return Math.round(sum / QUANT[n]);
                });
                bits(sizeOf(values[0] - last[c]), 4);
                amount(values[0] - last[c]);
                last[c] = values[0];
                let zeros = 0;
                for (const value of values.slice(1)) {
                    if (!value) {
                        zeros++;
                        continue;
                    }
                    for (; zeros > 15; zeros -= 16) {
                        bits(CODE.get(0xf0) as number, 8);
                    }
                    bits(CODE.get((zeros << 4) | sizeOf(value)) as number, 8);
                    amount(value);
                    zeros = 0;
                }
                if (zeros) {
                    bits(0, 8);
                }
            });
        }
    }
    bits(127, 7);
    out.push(0xff, 0xd9);
    return Uint8Array.from(out);
};
