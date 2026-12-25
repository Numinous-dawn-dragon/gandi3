import {SurfaceEdit, Box, unionBox} from './surface';
import {Point} from './select';
import {Piece, drop} from './transform';

/** 像素画专用的画法：全程整数格。 */

export interface Cell {
    x: number;
    y: number;
}

/** 框里的椭圆，一格宽、不多一格也不少一格（Zingl 的整数算法）。 */
export const ellipseCells = (a: Cell, b: Cell): Cell[] => {
    const out: Cell[] = [];
    let x0 = Math.min(a.x, b.x);
    let x1 = Math.max(a.x, b.x);
    const w = x1 - x0;
    const h = Math.abs(b.y - a.y);
    const odd = h & 1;
    let dx = 4 * (1 - w) * h * h;
    let dy = 4 * (odd + 1) * w * w;
    let error = dx + dy + (odd * w * w);
    let y0 = Math.min(a.y, b.y) + ((h + 1) >> 1);
    let y1 = y0 - odd;
    const stepY = 8 * w * w;
    const stepX = 8 * h * h;
    do {
        out.push({x: x1, y: y0}, {x: x0, y: y0}, {x: x0, y: y1}, {x: x1, y: y1});
        const twice = 2 * error;
        if (twice <= dy) {
            y0++;
            y1--;
            dy += stepY;
            error += dy;
        }
        if (twice >= dx || 2 * error > dy) {
            x0++;
            x1--;
            dx += stepX;
            error += dx;
        }
    } while (x0 <= x1);
    while (y0 - y1 <= h) {
        out.push({x: x0 - 1, y: y0}, {x: x1 + 1, y: y0}, {x: x0 - 1, y: y1}, {x: x1 + 1, y: y1});
        y0++;
        y1--;
    }
    const [top, bottom] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    return out.filter(c => c.y >= top && c.y <= bottom);
};

export const rectCells = (a: Cell, b: Cell): Cell[] => {
    const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    const out: Cell[] = [];
    for (let x = x0; x <= x1; x++) {
        out.push({x, y: y0}, {x, y: y1});
    }
    for (let y = y0 + 1; y < y1; y++) {
        out.push({x: x0, y}, {x: x1, y});
    }
    return out;
};

/** 每一行从最左填到最右；椭圆、矩形这类没有凹口的轮廓填实用。 */
export const fillRows = (outline: readonly Cell[]): Cell[] => {
    const rows = new Map<number, [number, number]>();
    for (const {x, y} of outline) {
        const row = rows.get(y);
        rows.set(y, row ? [Math.min(row[0], x), Math.max(row[1], x)] : [x, x]);
    }
    return [...rows].flatMap(([y, [x0, x1]]) => Array.from({length: x1 - x0 + 1}, (_, i) => ({x: x0 + i, y})));
};

/** 按住 Shift 画线：卡到台阶整齐的几个角度（横竖、45°、2:1 等距线）。 */
export const snapLine = (from: Cell, to: Cell): Cell => {
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    const [w, h] = [Math.abs(dx), Math.abs(dy)];
    const sx = Math.sign(dx) || 1;
    const sy = Math.sign(dy) || 1;
    const slope = Math.atan2(h, w);
    const angles: [number, () => Cell][] = [
        [0, () => ({x: to.x, y: from.y})],
        // 两格一阶，长度取偶数，最后一阶才完整。
        [Math.atan2(1, 2), () => {
            const n = Math.max(1, Math.round((w + 1) / 2));
            return {x: from.x + (sx * ((n * 2) - 1)), y: from.y + (sy * (n - 1))};
        }],
        [Math.PI / 4, () => {
            const n = Math.round((w + h) / 2);
            return {x: from.x + (sx * n), y: from.y + (sy * n)};
        }],
        [Math.atan2(2, 1), () => {
            const n = Math.max(1, Math.round((h + 1) / 2));
            return {x: from.x + (sx * (n - 1)), y: from.y + (sy * ((n * 2) - 1))};
        }],
        [Math.PI / 2, () => ({x: from.x, y: to.y})]
    ];
    return angles.reduce((a, b) => (Math.abs(b[0] - slope) < Math.abs(a[0] - slope) ? b : a))[1]();
};

/** 彩色笔刷：从选区取下来的一小块，沿路径一格一格盖。 */
export class ImageStamp {
    private readonly edit: SurfaceEdit;
    private readonly piece: Piece;
    private readonly keepAlpha: boolean;
    private last: Cell | null = null;

    constructor (edit: SurfaceEdit, piece: Piece, keepAlpha: boolean) {
        this.edit = edit;
        this.piece = piece;
        this.keepAlpha = keepAlpha;
    }

    to (point: Point): Box | null {
        const x = Math.floor(point.x - (this.piece.width / 2) + 0.5);
        const y = Math.floor(point.y - (this.piece.height / 2) + 0.5);
        const from = this.last ?? {x, y};
        if (this.last && from.x === x && from.y === y) {
            return null;
        }
        const steps = Math.max(1, Math.abs(x - from.x), Math.abs(y - from.y));
        let changed: Box | null = null;
        for (let i = 1; i <= steps; i++) {
            const box = {
                x: Math.round(from.x + ((x - from.x) * i / steps)), y: Math.round(from.y + ((y - from.y) * i / steps)),
                width: this.piece.width, height: this.piece.height
            };
            drop(this.edit, {box, data: this.piece.data}, this.keepAlpha);
            changed = unionBox(changed, box);
        }
        this.last = {x, y};
        return changed;
    }
}
