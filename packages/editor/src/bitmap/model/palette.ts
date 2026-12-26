import {RGB, fromHsv, parseHex, toHex, toHsv} from './colour';
import {bayer} from './gradient';
import {tm} from '@/i18n/core';

/** 像素画的调色板：内置的、读进来的、把图转到板上、整板换色、生成色阶。 */

const list = (text: string): string[] => text.split(' ').map(c => `#${c}`);

export const PALETTES: {id: string; name: string; colours: string[]}[] = [
    {id: 'pico8', name: 'PICO-8', colours: list('000000 1d2b53 7e2553 008751 ab5236 5f574f c2c3c7 fff1e8 ff004d ffa300 ffec27 00e436 29adff 83769c ff77a8 ffccaa')},
    {id: 'sweetie16', name: 'Sweetie 16', colours: list('1a1c2c 5d275d b13e53 ef7d57 ffcd75 a7f070 38b764 257179 29366f 3b5dc9 41a6f6 73eff7 f4f4f4 94b0c2 566c86 333c57')},
    {id: 'endesga32', name: 'Endesga 32', colours: list('be4a2f d77643 ead4aa e4a672 b86f50 733e39 3e2731 a22633 e43b44 f77622 feae34 fee761 63c74d 3e8948 265c42 193c3e 124e89 0099db 2ce8f5 ffffff c0cbdc 8b9bb4 5a6988 3a4466 262b44 181425 ff0044 68386c b55088 f6757a e8b796 c28569')},
    {id: 'gameboy', name: 'Game Boy', colours: list('0f380f 306230 8bac0f 9bbc0f')},
    {id: 'grey', name: tm('灰阶'), colours: Array.from({length: 8}, (_, i) => toHex(...grey(i)))}
];

function grey (i: number): [number, number, number] {
    const v = Math.round(i / 7 * 255);
    return [v, v, v];
}

/** 读调色板文件，认 .gpl / JASC .pal / .hex / .act / Adobe .ase。认不出是 null。 */
export const readPalette = (bytes: Uint8Array): string[] | null => {
    const out: string[] = [];
    const push = (r: number, g: number, b: number): void => {
        if ([r, g, b].every(v => v >= 0 && v <= 255)) {
            out.push(toHex(r, g, b));
        }
    };
    const head = String.fromCharCode(...bytes.subarray(0, 12));
    if (head.startsWith('ASEF')) {
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        for (let at = 12; at + 6 <= bytes.length;) {
            const type = view.getUint16(at);
            const end = at + 6 + view.getUint32(at + 2);
            if (type === 1 && at + 8 <= bytes.length) {
                const body = at + 8 + (view.getUint16(at + 6) * 2);
                if (body + 16 <= Math.min(end, bytes.length) &&
                    String.fromCharCode(...bytes.subarray(body, body + 4)) === 'RGB ') {
                    push(...([4, 8, 12].map(o => Math.round(view.getFloat32(body + o) * 255)) as [number, number, number]));
                }
            }
            at = end;
        }
        return out.length ? out : null;
    }
    if (bytes.length === 768 || bytes.length === 772) {
        const count = bytes.length === 772 ? (bytes[768] << 8) | bytes[769] : 256;
        for (let i = 0; i < Math.min(256, count || 256); i++) {
            push(bytes[i * 3], bytes[(i * 3) + 1], bytes[(i * 3) + 2]);
        }
        return out;
    }
    const lines = new TextDecoder().decode(bytes).split(/\r?\n/).map(line => line.trim());
    const spaced = lines[0].startsWith('GIMP Palette') || lines[0].startsWith('JASC-PAL');
    for (const line of lines.slice(lines[0].startsWith('JASC-PAL') ? 3 : 0)) {
        const rgb = spaced ? /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(\s|$)/.exec(line) : null;
        if (rgb) {
            push(Number(rgb[1]), Number(rgb[2]), Number(rgb[3]));
        } else if (!spaced && /^#?[0-9a-f]{6}$/i.test(line)) {
            out.push(`#${line.replace('#', '').toLowerCase()}`);
        }
    }
    return out.length ? out.slice(0, 256) : null;
};

export const writeGpl = (name: string, colours: readonly string[]): string =>
    `GIMP Palette\nName: ${name}\n#\n${colours.map(c => `${parseHex(c).join(' ')}\t${c.slice(1)}`).join('\n')}\n`;

/** 眼睛对绿最敏感、对红蓝看明暗，按这个加权比直接量 RGB 准。 */
const apart = (r: number, g: number, b: number, c: RGB): number => {
    const mean = (r + c[0]) / 2;
    return ((2 + (mean / 256)) * ((r - c[0]) ** 2)) + (4 * ((g - c[1]) ** 2)) + ((2 + ((255 - mean) / 256)) * ((b - c[2]) ** 2));
};

export const nearest = (colours: readonly RGB[], r: number, g: number, b: number): number => {
    let best = 0;
    let least = Infinity;
    for (let i = 0; i < colours.length; i++) {
        const d = apart(r, g, b, colours[i]);
        if (d < least) {
            least = d;
            best = i;
        }
    }
    return best;
};

export type Dither = 'none' | 'bayer2' | 'bayer4' | 'bayer8' | 'diffuse';

/** 把像素换成板上最近的颜色，原地改。透明度也收成全有或全无。 */
export const toPalette = (
    pixels: Uint8ClampedArray, width: number, palette: readonly string[], dither: Dither, origin = {x: 0, y: 0},
    /** 透明只有有和没有两种；普通位图留着半透明的边。 */
    hard = true
): void => {
    const colours = palette.map(parseHex);
    if (!colours.length) {
        return;
    }
    const known = new Map<number, number>();
    const find = (r: number, g: number, b: number): number => {
        const key = (r << 16) | (g << 8) | b;
        let at = known.get(key);
        if (at === undefined) {
            at = nearest(colours, r, g, b);
            known.set(key, at);
        }
        return at;
    };
    const clamp = (v: number): number => Math.min(255, Math.max(0, Math.round(v)));
    const size = dither === 'bayer2' ? 2 : dither === 'bayer4' ? 4 : dither === 'bayer8' ? 8 : 0;
    // 抖动的幅度取板上颜色之间的平均距离：颜色越少抖得越开。
    const swing = 255 / Math.max(1, Math.cbrt(colours.length));
    const carry = dither === 'diffuse' ? new Float32Array((pixels.length / 4) * 3) : null;
    const height = pixels.length / 4 / width;
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            const p = i * 4;
            if (hard) pixels[p + 3] = pixels[p + 3] >= 128 ? 255 : 0;
            if (!pixels[p + 3]) {
                continue;
            }
            const shift = size ? (bayer(size as 2 | 4 | 8, x + origin.x, y + origin.y) - 0.5) * swing : 0;
            const want = [0, 1, 2].map(c => pixels[p + c] + shift + (carry ? carry[(i * 3) + c] : 0));
            const to = colours[find(clamp(want[0]), clamp(want[1]), clamp(want[2]))];
            if (carry) {
                for (let c = 0; c < 3; c++) {
                    const off = want[c] - to[c];
                    if (x + 1 < width) carry[((i + 1) * 3) + c] += off * 7 / 16;
                    if (y + 1 < height) {
                        if (x > 0) carry[((i + width - 1) * 3) + c] += off * 3 / 16;
                        carry[((i + width) * 3) + c] += off * 5 / 16;
                        if (x + 1 < width) carry[((i + width + 1) * 3) + c] += off / 16;
                    }
                }
            }
            pixels[p] = to[0];
            pixels[p + 1] = to[1];
            pixels[p + 2] = to[2];
        }
    }
};

/** 正好是 from 的像素换成 to。改板上一个颜色、整张图跟着变，用的就是它。 */
export const swapExact = (pixels: Uint8ClampedArray, swaps: ReadonlyMap<number, RGB>): boolean => {
    let any = false;
    for (let p = 0; p < pixels.length; p += 4) {
        const to = pixels[p + 3] ? swaps.get((pixels[p] << 16) | (pixels[p + 1] << 8) | pixels[p + 2]) : undefined;
        if (to) {
            pixels[p] = to[0];
            pixels[p + 1] = to[1];
            pixels[p + 2] = to[2];
            any = true;
        }
    }
    return any;
};

/** 两个颜色之间补出 count 个（含两头），色相走近的那边。 */
export const rampBetween = (from: string, to: string, count: number): string[] => {
    const a = toHsv(parseHex(from));
    const b = toHsv(parseHex(to));
    // 灰色没有色相，跟着另一头走。
    if (a[1] === 0) a[0] = b[0];
    if (b[1] === 0) b[0] = a[0];
    const turn = ((((b[0] - a[0]) % 360) + 540) % 360) - 180;
    return Array.from({length: count}, (_, i) => {
        const t = count > 1 ? i / (count - 1) : 0;
        return toHex(...fromHsv(a[0] + (turn * t), a[1] + ((b[1] - a[1]) * t), a[2] + ((b[2] - a[2]) * t)));
    });
};

/** 由一个颜色生成从暗到亮的色阶：暗部偏冷、亮部偏暖，比单纯加黑加白好看。原色在正中。 */
export const rampFrom = (base: string, count: number): string[] => {
    const [h, s, v] = toHsv(parseHex(base));
    const toward = (goal: number, by: number): number => {
        const turn = ((((goal - h) % 360) + 540) % 360) - 180;
        return h + (Math.sign(turn) * Math.min(Math.abs(turn), by));
    };
    const middle = (count - 1) / 2;
    return Array.from({length: count}, (_, i) => {
        const k = middle ? (i - middle) / middle : 0;
        return toHex(...fromHsv(
            k < 0 ? toward(250, -k * 28) : toward(55, k * 28),
            Math.min(1, Math.max(0, k < 0 ? s + (-k * 0.15 * Math.min(1, s * 4)) : s * (1 - (k * 0.55)))),
            k < 0 ? v * (1 + (k * 0.65)) : v + ((1 - v) * k * 0.85)
        ));
    });
};
