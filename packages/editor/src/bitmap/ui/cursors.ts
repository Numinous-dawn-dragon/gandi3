/**
 * 画布上的光标：指针现在按下去会做什么，看光标就知道。
 *
 * 画成 SVG 塞进 data URL，用的是系统光标，手动多快都跟得上。每一笔底下垫一道白边，深色浅色画面上都看得清；
 * 十字中间留空，不挡住要点的那个像素。
 */

const INK = '#16181d';
const HALO = '#ffffff';
const cache = new Map<string, string>();

const url = (key: string, make: () => {body: string; size: number; x: number; y: number}, fallback: string): string => {
    let hit = cache.get(key);
    if (!hit) {
        const {body, size, x, y} = make();
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${body}</svg>`;
        hit = `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${Math.round(x)} ${Math.round(y)}, ${fallback}`;
        cache.set(key, hit);
        if (cache.size > 200) {
            cache.delete(cache.keys().next().value as string);
        }
    }
    return hit;
};

/** 线条画两遍：先白后黑。 */
const lined = (d: string, width = 1, halo = 3): string =>
    `<path d="${d}" fill="none" stroke="${HALO}" stroke-width="${halo}" stroke-linecap="round" stroke-linejoin="round"/>` +
    `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;

/** 中间空着的十字，正中在 (12.5, 12.5)。 */
const CROSS = `<path d="M12.5 3V9.5M12.5 15.5V22M3 12.5H9.5M15.5 12.5H22" stroke="${HALO}" stroke-width="3"/>` +
    `<path d="M12.5 3V9.5M12.5 15.5V22M3 12.5H9.5M15.5 12.5H22" stroke="${INK}" stroke-width="1"/>`;

/** 图标按 24 见方画的，缩小放在十字右下角。 */
const BADGES = {
    lasso: 'M7 22a5 5 0 0 1-2-4M3.3 14A6.8 6.8 0 0 1 2 10c0-4.4 4.5-8 10-8s10 3.6 10 8-4.5 8-10 8a12 12 0 0 1-5-1M5 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
    wand: 'm21.64 3.64-1.28-1.28a1.21 1.21 0 0 0-1.72 0L2.36 18.64a1.21 1.21 0 0 0 0 1.72l1.28 1.28a1.2 1.2 0 0 0 1.72 0L21.64 5.36a1.2 1.2 0 0 0 0-1.72M14 7l3 3',
    add: 'M12 4V20M4 12H20',
    subtract: 'M4 12H20',
    intersect: 'M6 6L18 18M18 6L6 18',
    line: 'M4 20L20 4',
    curve: 'M3 20C6 4 18 20 21 4',
    rect: 'M4 5H20V19H4Z',
    ellipse: 'M12 4A8 8 0 1 0 12 20A8 8 0 1 0 12 4',
    polygon: 'M12 3L21 10L17.5 20H6.5L3 10Z',
    gradient: 'M4 12H20M15 7L20 12L15 17'
} as const;
export type Badge = keyof typeof BADGES;

/** 十字；badge 是右下角说明这是哪种操作的小图标。 */
export const cross = (badge?: Badge): string => url(`cross ${badge ?? ''}`, () => ({
    size: 32, x: 12, y: 12, body: CROSS + (badge ? `<g transform="translate(18 18) scale(.54)">${lined(BADGES[badge], 2.4, 6)}</g>` : '')
}), 'crosshair');

/** 像素笔：方框已经框住了要画的格子，指针只留正中一个小十字。 */
export const speck = (): string => url('speck', () => ({
    size: 17, x: 8, y: 8, body: lined('M8.5 5.5V11.5M5.5 8.5H11.5')
}), 'crosshair');

/** 系统光标最大 128 像素见方，更大的圈由画布自己画。 */
export const RING_MOST = 60;

/** 笔尖有多大就画多大的圈；太小看不见的，外面加四道短线好找。 */
export const ring = (radius: number): string => {
    const r = Math.round(radius * 2) / 2;
    return url(`ring ${r}`, () => {
        const size = (Math.ceil(Math.max(r, 9)) * 2) + 5;
        const c = size / 2;
        const ticks = r < 4 ? lined([[0, -1], [0, 1], [-1, 0], [1, 0]].map(([x, y]) =>
            `M${c + (x * (r + 3))} ${c + (y * (r + 3))}L${c + (x * (r + 7))} ${c + (y * (r + 7))}`).join('')) : '';
        const at = (colour: string, width: number): string =>
            `<circle cx="${c}" cy="${c}" r="${Math.max(1, r)}" fill="none" stroke="${colour}" stroke-width="${width}"/>`;
        return {size, x: Math.floor(c), y: Math.floor(c), body: at('rgba(0,0,0,.55)', 3) + at(HALO, 1.2) + ticks};
    }, 'crosshair');
};

/** 吸管，取的是左下角尖上那一点。 */
export const pipette = (): string => url('pipette', () => ({
    size: 26, x: 2, y: 23, body: `<g transform="translate(1 1)">${lined('m2 22 1-1h3l9-9M3 21v-3l9-9', 1.8, 4.4)}` +
        `<path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z" fill="${INK}" stroke="${HALO}" stroke-width="1.3"/></g>`
}), 'crosshair');

/** 油漆桶，倒的是右下角那滴油漆落下的地方。 */
export const bucket = (): string => url('bucket', () => ({
    size: 28, x: 21, y: 24, body: `<g transform="translate(1 1)"><path d="m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11Z" fill="${HALO}"/>` +
        `${lined('m19 11-8-8-8.6 8.6a2 2 0 0 0 0 2.8l5.2 5.2c.8.8 2 .8 2.8 0L19 11ZM5 2l5 5M2.5 13h14.5', 1.7, 4)}` +
        `<path d="M22 20a2 2 0 1 1-4 0c0-1.6 1.7-2.4 2-4 .3 1.6 2 2.4 2 4Z" fill="${INK}" stroke="${HALO}" stroke-width="1.3"/></g>`
}), 'crosshair');

const turned = (name: string, d: string, angle: number, fallback: string): string => {
    // 每 5° 一张就够顺了，不用每转一点都新画一张。
    const turn = ((Math.round(angle * 36 / Math.PI) * 5) % 360 + 360) % 360;
    return url(`${name} ${turn}`, () => ({
        size: 29, x: 14, y: 14, body: `<g transform="rotate(${turn} 14.5 14.5)">${lined(d, 1.6, 4)}</g>`
    }), fallback);
};

/** 往两头拉的箭头，angle 是拉的方向（弧度，0 是横的）。 */
export const stretch = (angle: number): string => {
    // 正着的用系统自带的，和别处一个样子。
    const eighth = angle / (Math.PI / 4);
    const near = Math.round(eighth);
    return Math.abs(eighth - near) < 0.02 ? `${['ew', 'nwse', 'ns', 'nesw'][((near % 4) + 4) % 4]}-resize` :
        turned('stretch', 'M4.5 14.5H24.5M8.5 10.5L4.5 14.5L8.5 18.5M20.5 10.5L24.5 14.5L20.5 18.5', angle, 'move');
};

/** 旋转的弯箭头，angle 是指针在中心的哪个方向（弧度，0 是右边）。 */
export const spin = (angle: number): string =>
    turned('spin', 'M10 5.5A13 13 0 0 1 10 23.5M8.5 9.8L9.6 5.2L14.2 6.3M8.5 19.2L9.6 23.8L14.2 22.7', angle, 'grab');
