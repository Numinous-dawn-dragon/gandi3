/** 颜色换算和调色。像素都是不预乘的 RGBA8，原地改。 */

export type RGB = readonly [number, number, number];

export const parseHex = (hex: string): RGB => {
    const n = parseInt(hex.slice(1, 7), 16) || 0;
    return [n >> 16, (n >> 8) & 255, n & 255];
};

export const toHex = (r: number, g: number, b: number): string =>
    `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;

/** h 是 0–360，s、v 是 0–1；进出的 RGB 都是 0–255。 */
export const toHsv = ([r, g, b]: RGB): [number, number, number] => {
    const high = Math.max(r, g, b);
    const span = high - Math.min(r, g, b);
    const h = span === 0 ? 0 : high === r ? (g - b) / span : high === g ? 2 + ((b - r) / span) : 4 + ((r - g) / span);
    return [((h * 60) + 360) % 360, high === 0 ? 0 : span / high, high / 255];
};

export const fromHsv = (h: number, s: number, v: number): [number, number, number] => {
    const at = (n: number): number => {
        const k = (((n + (h / 60)) % 6) + 6) % 6;
        return Math.round(255 * (v - (v * s * Math.max(0, Math.min(k, 4 - k, 1)))));
    };
    return [at(5), at(3), at(1)];
};

export interface Tone {
    /** −180–180。 */
    hue: number;
    /** 以下都是 −100–100。 */
    saturation: number;
    lightness: number;
    contrast: number;
}

/** 按选区的比例混合调过的颜色；mask 是 pixels 对应范围的遮罩，不给就是全部。 */
export const mapColours = (
    pixels: Uint8ClampedArray, mask: Uint8Array | null, change: (r: number, g: number, b: number) => RGB
): void => {
    for (let p = 0, i = 0; p < pixels.length; p += 4, i++) {
        const k = mask ? mask[i] / 255 : 1;
        if (pixels[p + 3] === 0 || k === 0) {
            continue;
        }
        const to = change(pixels[p], pixels[p + 1], pixels[p + 2]);
        pixels[p] += (to[0] - pixels[p]) * k;
        pixels[p + 1] += (to[1] - pixels[p + 1]) * k;
        pixels[p + 2] += (to[2] - pixels[p + 2]) * k;
    }
};

export const adjust = (pixels: Uint8ClampedArray, mask: Uint8Array | null, tone: Tone): void => {
    const turn = tone.hue / 60;
    const saturate = tone.saturation / 100;
    const light = tone.lightness / 100;
    const c = tone.contrast / 100;
    const gain = c >= 0 ? 1 / Math.max(0.01, 1 - c) : 1 + c;
    mapColours(pixels, mask, (r, g, b) => {
        const high = Math.max(r, g, b) / 255;
        const low = Math.min(r, g, b) / 255;
        const span = high - low;
        let l = (high + low) / 2;
        let s = span === 0 ? 0 : span / (1 - Math.abs((2 * l) - 1));
        const h = span === 0 ? 0 : high === r / 255 ? (g - b) / 255 / span :
            high === g / 255 ? 2 + ((b - r) / 255 / span) : 4 + ((r - g) / 255 / span);
        s = saturate >= 0 ? Math.min(1, s * (1 + saturate)) : s * (1 + saturate);
        l = light >= 0 ? l + ((1 - l) * light) : l * (1 + light);
        const chroma = (1 - Math.abs((2 * l) - 1)) * s;
        const at = (shift: number): number => {
            const k = (((h + turn + shift) % 6) + 6) % 6;
            const v = l + (chroma * (Math.min(1, Math.max(0, Math.min(k, 4 - k))) - 0.5));
            return Math.min(255, Math.max(0, ((v - 0.5) * gain + 0.5) * 255));
        };
        return [at(2), at(0), at(4)];
    });
};

/** 把接近 from 的颜色换成 to，明暗差别照留：渐变和抗锯齿的边不会变成一块死色。 */
export const replaceColour = (
    pixels: Uint8ClampedArray, mask: Uint8Array | null, from: RGB, to: RGB, tolerance: number
): void => mapColours(pixels, mask, (r, g, b) => {
    const [dr, dg, db] = [r - from[0], g - from[1], b - from[2]];
    return Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) > tolerance ? [r, g, b] : [
        Math.min(255, Math.max(0, to[0] + dr)), Math.min(255, Math.max(0, to[1] + dg)), Math.min(255, Math.max(0, to[2] + db))
    ];
});

/** 图里用得最多的颜色，从暗到亮排。相近的并在一起。 */
export const paletteFrom = (pixels: Uint8ClampedArray, limit: number): string[] => {
    const seen = new Map<number, number>();
    for (let p = 0; p < pixels.length; p += 4) {
        if (pixels[p + 3] >= 128) {
            const key = (pixels[p] << 16) | (pixels[p + 1] << 8) | pixels[p + 2];
            seen.set(key, (seen.get(key) ?? 0) + 1);
        }
    }
    const picked: RGB[] = [];
    // 颜色本来就不多（像素画）时一个都不并。
    const apart = seen.size <= limit ? 0 : 24;
    for (const [key] of [...seen].sort((a, b) => b[1] - a[1])) {
        const c: RGB = [key >> 16, (key >> 8) & 255, key & 255];
        if (picked.every(o => Math.abs(o[0] - c[0]) + Math.abs(o[1] - c[1]) + Math.abs(o[2] - c[2]) > apart)) {
            picked.push(c);
            if (picked.length >= limit) {
                break;
            }
        }
    }
    const luma = (c: RGB): number => (c[0] * 0.3) + (c[1] * 0.59) + (c[2] * 0.11);
    return picked.sort((a, b) => luma(a) - luma(b)).map(c => toHex(...(c as [number, number, number])));
};
