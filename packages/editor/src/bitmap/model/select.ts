import {Box} from './surface';
import {softBlur} from './blur';
import {growMask} from './fill';

/**
 * 选区：和画布一样大的一张 0–255 遮罩。
 *
 * 选框、套索、魔棒、画笔选区都只是造遮罩的不同办法，加减交、羽化、扩展对它们一视同仁。
 */

export interface Point {
    x: number;
    y: number;
}

export interface Selection {
    mask: Uint8Array;
    box: Box;
}

export type Combine = 'new' | 'add' | 'subtract' | 'intersect';

/** 一个像素都没选中时是 null。 */
export const selectionOf = (mask: Uint8Array, width: number): Selection | null => {
    const height = mask.length / width;
    let x0 = width;
    let y0 = height;
    let x1 = -1;
    let y1 = -1;
    for (let y = 0, i = 0; y < height; y++) {
        for (let x = 0; x < width; x++, i++) {
            if (mask[i]) {
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                y1 = y;
            }
        }
    }
    return x1 < 0 ? null : {mask, box: {x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1}};
};

export const combine = (
    old: Selection | null, mask: Uint8Array, how: Combine, width: number
): Selection | null => {
    if (how === 'new' || (!old && how === 'add')) {
        return selectionOf(mask, width);
    }
    if (!old) {
        // 没有选区就是全都选中：从里面减、和它相交都说得通。
        return selectionOf(how === 'subtract' ? mask.map(v => 255 - v) : mask, width);
    }
    return selectionOf(mask.map((v, i) => {
        const was = old.mask[i];
        return how === 'add' ? Math.max(was, v) : how === 'intersect' ? Math.min(was, v) : Math.min(was, 255 - v);
    }), width);
};

export const invert = (old: Selection | null, width: number, height: number): Selection | null =>
    selectionOf(old ? old.mask.map(v => 255 - v) : new Uint8Array(width * height).fill(255), width);

export const grow = (old: Selection, width: number, by: number, smooth: boolean): Selection | null =>
    selectionOf(growMask(old.mask.map(v => (v >= 128 ? 1 : 0)), width, old.mask.length / width, by, smooth), width);

export const feather = (old: Selection, width: number, radius: number): Selection | null =>
    selectionOf(Uint8Array.from(
        softBlur(Float32Array.from(old.mask), width, old.mask.length / width, 1, radius / 2), v => Math.round(v)
    ), width);

/** 多边形内部；自己交叉的地方也算里面。smooth 为假时只看像素中心。 */
export const polygonMask = (points: readonly Point[], width: number, height: number, smooth: boolean): Uint8Array => {
    const out = new Uint8Array(width * height);
    if (points.length < 3) {
        return out;
    }
    const lines = smooth ? 4 : 1;
    const row = new Float32Array(width);
    const top = Math.max(0, Math.floor(Math.min(...points.map(p => p.y))));
    const bottom = Math.min(height, Math.ceil(Math.max(...points.map(p => p.y))));
    for (let y = top; y < bottom; y++) {
        row.fill(0);
        for (let n = 0; n < lines; n++) {
            const at = y + ((n + 0.5) / lines);
            const hits: {x: number; turn: number}[] = [];
            for (let i = 0; i < points.length; i++) {
                const a = points[i];
                const b = points[(i + 1) % points.length];
                if ((a.y <= at) !== (b.y <= at)) {
                    hits.push({x: a.x + ((at - a.y) * (b.x - a.x) / (b.y - a.y)), turn: a.y < b.y ? 1 : -1});
                }
            }
            hits.sort((a, b) => a.x - b.x);
            let turns = 0;
            for (let i = 0; i + 1 < hits.length; i++) {
                turns += hits[i].turn;
                if (turns === 0) {
                    continue;
                }
                const from = Math.max(0, hits[i].x);
                const to = Math.min(width, hits[i + 1].x);
                if (smooth) {
                    for (let x = Math.floor(from); x < to; x++) {
                        row[x] += Math.max(0, Math.min(to, x + 1) - Math.max(from, x));
                    }
                } else {
                    for (let x = Math.ceil(from - 0.5); x + 0.5 < to; x++) {
                        row[x] = 1;
                    }
                }
            }
        }
        for (let x = 0; x < width; x++) {
            out[(y * width) + x] = Math.round(Math.min(1, row[x] / lines) * 255);
        }
    }
    return out;
};

export const rectPoints = (a: Point, b: Point): Point[] => [a, {x: b.x, y: a.y}, b, {x: a.x, y: b.y}];

export const ellipsePoints = (a: Point, b: Point): Point[] => {
    const cx = (a.x + b.x) / 2;
    const cy = (a.y + b.y) / 2;
    const rx = Math.abs(b.x - a.x) / 2;
    const ry = Math.abs(b.y - a.y) / 2;
    const n = Math.min(360, Math.max(24, Math.ceil(Math.max(rx, ry) * 2)));
    return Array.from({length: n}, (_, i) => {
        const t = i / n * Math.PI * 2;
        return {x: cx + (Math.cos(t) * rx), y: cy + (Math.sin(t) * ry)};
    });
};

/** 首尾相接的线段连成一圈一圈的，虚线才能顺着走，不会在每个拐角从头来。每圈是 [x, y, x, y, …]，末尾不重复起点。 */
export const loopsOf = (edges: readonly number[]): number[][] => {
    const at = new Map<string, number[]>();
    const key = (x: number, y: number): string => `${x},${y}`;
    const count = edges.length / 4;
    for (let i = 0; i < count; i++) {
        for (const end of [0, 2]) {
            const k = key(edges[(i * 4) + end], edges[(i * 4) + end + 1]);
            const list = at.get(k);
            if (list) list.push(i); else at.set(k, [i]);
        }
    }
    const used = new Uint8Array(count);
    const loops: number[][] = [];
    for (let first = 0; first < count; first++) {
        if (used[first]) {
            continue;
        }
        used[first] = 1;
        const loop = [edges[first * 4], edges[(first * 4) + 1]];
        let [x, y] = [edges[(first * 4) + 2], edges[(first * 4) + 3]];
        while (x !== loop[0] || y !== loop[1]) {
            loop.push(x, y);
            const next = at.get(key(x, y))?.find(i => !used[i]);
            if (next === undefined) {
                break;
            }
            used[next] = 1;
            const o = next * 4;
            [x, y] = edges[o] === x && edges[o + 1] === y ? [edges[o + 2], edges[o + 3]] : [edges[o], edges[o + 1]];
        }
        loops.push(loop);
    }
    return loops;
};

/** 选区的边：一段段横竖线 [x0, y0, x1, y1]，沿像素格子走，给蚂蚁线用。 */
export const edgesOf = ({mask, box}: Selection, width: number): number[] => {
    const out: number[] = [];
    const right = box.x + box.width;
    const bottom = box.y + box.height;
    const inside = (x: number, y: number): boolean =>
        x >= box.x && y >= box.y && x < right && y < bottom && mask[(y * width) + x] >= 128;
    const scan = (rows: number, columns: number, put: (row: number, from: number, to: number) => void,
        differ: (row: number, column: number) => boolean): void => {
        for (let row = 0; row <= rows; row++) {
            let from = -1;
            for (let column = 0; column <= columns; column++) {
                const edge = column < columns && differ(row, column);
                if (edge && from < 0) {
                    from = column;
                } else if (!edge && from >= 0) {
                    put(row, from, column);
                    from = -1;
                }
            }
        }
    };
    scan(box.height, box.width, (row, from, to) => out.push(box.x + from, box.y + row, box.x + to, box.y + row),
        (row, column) => inside(box.x + column, box.y + row) !== inside(box.x + column, box.y + row - 1));
    scan(box.width, box.height, (row, from, to) => out.push(box.x + row, box.y + from, box.x + row, box.y + to),
        (row, column) => inside(box.x + row, box.y + column) !== inside(box.x + row - 1, box.y + column));
    return out;
};
