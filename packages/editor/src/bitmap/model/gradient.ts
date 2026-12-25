import {ColourStop, stopsAt} from './adjust';
import {Box} from './surface';
import {Point, Selection} from './select';

export type GradientKind = 'linear' | 'reflect' | 'radial' | 'angle' | 'diamond';

export interface GradientStop extends ColourStop {
    alpha: number;
}

export interface Gradient {
    kind: GradientKind;
    from: Point;
    to: Point;
    stops: readonly GradientStop[];
    repeat: 'none' | 'repeat' | 'mirror';
    /** 0 是平滑；2 / 4 / 8 是有序抖动的格子，过渡只用色标上的颜色，像素画用。 */
    dither: 0 | 2 | 4 | 8;
}

/** 有序抖动的阈值，0–1，不含两头。 */
export const bayer = (size: 2 | 4 | 8, x: number, y: number): number => {
    let value = 0;
    for (let bit = size >> 1, weight = 1; bit > 0; bit >>= 1, weight *= 4) {
        const [bx, by] = [(x & bit) ? 1 : 0, (y & bit) ? 1 : 0];
        value += ((bx ^ by) * 2 + by) * weight;
    }
    return (value + 0.5) / (size * size);
};

const place = ({kind, from, to}: Gradient): ((x: number, y: number) => number) => {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const length = Math.max(1e-6, Math.hypot(dx, dy));
    const [ux, uy] = [dx / length, dy / length];
    const start = Math.atan2(dy, dx);
    return (x, y) => {
        const [px, py] = [x - from.x, y - from.y];
        const along = ((px * ux) + (py * uy)) / length;
        switch (kind) {
        case 'linear':
            return along;
        case 'reflect':
            return Math.abs(along);
        case 'radial':
            return Math.hypot(px, py) / length;
        case 'angle':
            return (((Math.atan2(py, px) - start) / (Math.PI * 2)) + 1) % 1;
        case 'diamond':
            return Math.abs(along) + (Math.abs((py * ux) - (px * uy)) / length);
        }
    };
};

/** 渐变铺出来的一片，直接叠到图层上。 */
export const renderGradient = (
    gradient: Gradient, box: Box, selection: Selection | null, width: number
): {box: Box; data: Uint8ClampedArray} => {
    const at = place(gradient);
    const stops = [...gradient.stops].sort((a, b) => a.at - b.at);
    const alphas = stops.map(s => ({at: s.at, colour: [s.alpha * 255, 0, 0] as const}));
    const smooth = Array.from({length: 1025}, (_, i) => [...stopsAt(stops, i / 1024), stopsAt(alphas, i / 1024)[0]]);
    const data = new Uint8ClampedArray(box.width * box.height * 4);
    for (let y = box.y, p = 0; y < box.y + box.height; y++) {
        for (let x = box.x; x < box.x + box.width; x++, p += 4) {
            const k = selection ? selection.mask[(y * width) + x] / 255 : 1;
            if (k === 0) {
                continue;
            }
            let t = at(x + 0.5, y + 0.5);
            if (gradient.repeat === 'repeat') {
                t -= Math.floor(t);
            } else if (gradient.repeat === 'mirror') {
                t = 1 - Math.abs((((t % 2) + 2) % 2) - 1);
            }
            t = Math.min(1, Math.max(0, t));
            if (gradient.dither) {
                let i = 0;
                while (i < stops.length - 2 && t > stops[i + 1].at) {
                    i++;
                }
                const next = stops[Math.min(stops.length - 1, i + 1)];
                const within = (t - stops[i].at) / Math.max(1e-6, next.at - stops[i].at);
                const stop = within > bayer(gradient.dither, x, y) ? next : stops[i];
                data.set([...stop.colour, stop.alpha * k * 255], p);
            } else {
                const c = smooth[Math.round(t * 1024)];
                data[p] = c[0];
                data[p + 1] = c[1];
                data[p + 2] = c[2];
                data[p + 3] = c[3] * k;
            }
        }
    }
    return {box, data};
};
