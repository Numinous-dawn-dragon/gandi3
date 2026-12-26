import {Box, clipBox} from './surface';
import {Piece} from './transform';

export type LiquifyTool = 'push' | 'twirl' | 'untwirl' | 'pinch' | 'bloat' | 'restore';

/** 网格最稀隔多少像素记一个点。 */
const COARSEST = 16;

/**
 * 液化：不动像素，只记「每个点该去原图哪里取」。
 *
 * 推多少次都从原图取一次样，所以不会越推越糊，「恢复」也能真的回到原样。
 * 位移是平滑的，不用每个像素都记：隔 cell 个像素记一个点，中间按直线算。笔刷越大隔得越开，大笔刷按一下和小笔刷一样快；
 * 换成小笔刷时再加密。
 */
export class Liquify {
    private readonly source: Piece;
    private cell = 0;
    private columns = 0;
    private rows = 0;
    /** 每个点两个数：取样位置相对自己的偏移，像素。 */
    private field = new Float32Array(0);
    /** 这一下的结果先写在这里，写完再放回去：每个点都要按没动过的位移算。 */
    private next = new Float32Array(0);

    constructor (source: Piece) {
        this.source = source;
    }

    /** 半径里至少有六十四个点：再稀，推上几十下之后和逐像素算的能差出好几个像素。 */
    private fit (radius: number): void {
        let want = COARSEST;
        while (want > 1 && want * 64 > radius) {
            want /= 2;
        }
        if (!this.cell) {
            this.spread(want);
        }
        while (this.cell > want) {
            this.refine();
        }
    }

    private spread (cell: number): void {
        const {width, height} = this.source;
        this.cell = cell;
        this.columns = Math.floor((width - 1) / cell) + 2;
        this.rows = Math.floor((height - 1) / cell) + 2;
        this.field = new Float32Array(this.columns * this.rows * 2);
    }

    /** 加密一倍。新的点正好落在原来两点的正中，算出来的位移一点不变。 */
    private refine (): void {
        const {field, columns, rows} = this;
        this.spread(this.cell / 2);
        for (let y = 0, o = 0; y < this.rows; y++) {
            const y0 = y >> 1;
            const y1 = Math.min(rows - 1, y0 + (y & 1));
            for (let x = 0; x < this.columns; x++) {
                const x0 = x >> 1;
                const x1 = Math.min(columns - 1, x0 + (x & 1));
                for (let axis = 0; axis < 2; axis++, o++) {
                    this.field[o] = (field[(((y0 * columns) + x0) * 2) + axis] + field[(((y0 * columns) + x1) * 2) + axis] +
                        field[(((y1 * columns) + x0) * 2) + axis] + field[(((y1 * columns) + x1) * 2) + axis]) / 4;
                }
            }
        }
    }

    /** 在 (x, y) 按一下；dx、dy 是手这一步走了多远，只有 push 用。返回要重画的范围。 */
    dab (
        tool: LiquifyTool, x: number, y: number, dx: number, dy: number, radius: number, strength: number
    ): Box | null {
        this.fit(radius);
        const {cell, columns, rows, field} = this;
        // 像素的中心在半格处，点记在像素上。
        const x0 = Math.max(0, Math.ceil((x - 0.5 - radius) / cell));
        const y0 = Math.max(0, Math.ceil((y - 0.5 - radius) / cell));
        const x1 = Math.min(columns - 1, Math.floor((x - 0.5 + radius) / cell));
        const y1 = Math.min(rows - 1, Math.floor((y - 0.5 + radius) / cell));
        if (x1 < x0 || y1 < y0) {
            return null;
        }
        const wide = (x1 - x0 + 1) * 2;
        if (this.next.length < wide * (y1 - y0 + 1)) {
            this.next = new Float32Array(wide * (y1 - y0 + 1));
        }
        const {next} = this;
        for (let gy = y0, i = 0; gy <= y1; gy++) {
            const ry = (gy * cell) + 0.5 - y;
            for (let gx = x0; gx <= x1; gx++, i += 2) {
                const at = ((gy * columns) + gx) * 2;
                const rx = (gx * cell) + 0.5 - x;
                const far = ((rx * rx) + (ry * ry)) / (radius * radius);
                if (far >= 1) {
                    next[i] = field[at];
                    next[i + 1] = field[at + 1];
                    continue;
                }
                const k = (1 - far) * (1 - far) * strength;
                if (tool === 'restore') {
                    next[i] = field[at] * (1 - k);
                    next[i + 1] = field[at + 1] * (1 - k);
                    continue;
                }
                let mx: number;
                let my: number;
                if (tool === 'push') {
                    mx = -dx * k;
                    my = -dy * k;
                } else if (tool === 'pinch' || tool === 'bloat') {
                    const by = k * (tool === 'pinch' ? 0.12 : -0.12);
                    mx = rx * by;
                    my = ry * by;
                } else {
                    const turn = k * (tool === 'twirl' ? -0.12 : 0.12);
                    const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
                    mx = (rx * cos) - (ry * sin) - rx;
                    my = (rx * sin) + (ry * cos) - ry;
                }
                // 先挪到新位置，再接着走那里原来的偏移，一次次才能叠起来。
                const px = Math.min(columns - 1, Math.max(0, gx + (mx / cell)));
                const py = Math.min(rows - 1, Math.max(0, gy + (my / cell)));
                const ax = Math.min(columns - 2, Math.floor(px));
                const ay = Math.min(rows - 2, Math.floor(py));
                const fx = px - ax;
                const fy = py - ay;
                const a = ((ay * columns) + ax) * 2;
                const b = a + (columns * 2);
                next[i] = mx + (((field[a] * (1 - fx)) + (field[a + 2] * fx)) * (1 - fy)) + (((field[b] * (1 - fx)) + (field[b + 2] * fx)) * fy);
                next[i + 1] = my + (((field[a + 1] * (1 - fx)) + (field[a + 3] * fx)) * (1 - fy)) +
                    (((field[b + 1] * (1 - fx)) + (field[b + 3] * fx)) * fy);
            }
        }
        for (let gy = y0, i = 0; gy <= y1; gy++, i += wide) {
            field.set(next.subarray(i, i + wide), ((gy * columns) + x0) * 2);
        }
        // 一个点动了，到旁边四个点之间的都跟着动。
        return clipBox({
            x: (x0 - 1) * cell, y: (y0 - 1) * cell, width: (x1 - x0 + 2) * cell, height: (y1 - y0 + 2) * cell
        }, this.source.width, this.source.height);
    }

    render (box: Box): Uint8ClampedArray {
        const {width, height, data} = this.source;
        const {cell, columns, field} = this;
        const out = new Uint8ClampedArray(box.width * box.height * 4);
        const right = box.x + box.width;
        for (let y = box.y, o = 0; y < box.y + box.height; y++) {
            const row = y * width;
            if (!cell) {
                out.set(data.subarray((row + box.x) * 4, (row + right) * 4), o);
                o += box.width * 4;
                continue;
            }
            const gy = Math.floor(y / cell);
            const fy = (y - (gy * cell)) / cell;
            for (let x = box.x; x < right;) {
                // 一格一格走：一格里位移是直线变的，每个像素加一点就行。
                const gx = Math.floor(x / cell);
                const end = Math.min(right, (gx + 1) * cell);
                const a = ((gy * columns) + gx) * 2;
                const b = a + (columns * 2);
                const lx = field[a] + ((field[b] - field[a]) * fy);
                const ly = field[a + 1] + ((field[b + 1] - field[a + 1]) * fy);
                const sx = (field[a + 2] + ((field[b + 2] - field[a + 2]) * fy) - lx) / cell;
                const sy = (field[a + 3] + ((field[b + 3] - field[a + 3]) * fy) - ly) / cell;
                if (lx === 0 && ly === 0 && sx === 0 && sy === 0) {
                    out.set(data.subarray((row + x) * 4, (row + end) * 4), o);
                    o += (end - x) * 4;
                    x = end;
                    continue;
                }
                for (let step = x - (gx * cell); x < end; x++, step++, o += 4) {
                    const px = x + lx + (sx * step);
                    const py = y + ly + (sy * step);
                    const x0 = Math.floor(px);
                    const y0 = Math.floor(py);
                    if (x0 < -1 || y0 < -1 || x0 >= width || y0 >= height) {
                        continue;
                    }
                    const fx = px - x0;
                    const down = py - y0;
                    // 画布外面的点权重是 0，颜色随便读一个画布里的。
                    const left = x0 >= 0;
                    const more = x0 + 1 < width;
                    const top = y0 >= 0;
                    const below = y0 + 1 < height;
                    const u = (top ? y0 : 0) * width;
                    const d = (below ? y0 + 1 : y0) * width;
                    const p0 = (u + (left ? x0 : 0)) * 4;
                    const p1 = (u + (more ? x0 + 1 : x0)) * 4;
                    const p2 = (d + (left ? x0 : 0)) * 4;
                    const p3 = (d + (more ? x0 + 1 : x0)) * 4;
                    const k0 = left && top ? (1 - fx) * (1 - down) * data[p0 + 3] : 0;
                    const k1 = more && top ? fx * (1 - down) * data[p1 + 3] : 0;
                    const k2 = left && below ? (1 - fx) * down * data[p2 + 3] : 0;
                    const k3 = more && below ? fx * down * data[p3 + 3] : 0;
                    const sum = k0 + k1 + k2 + k3;
                    if (sum > 0) {
                        out[o] = ((k0 * data[p0]) + (k1 * data[p1]) + (k2 * data[p2]) + (k3 * data[p3])) / sum;
                        out[o + 1] = ((k0 * data[p0 + 1]) + (k1 * data[p1 + 1]) + (k2 * data[p2 + 1]) + (k3 * data[p3 + 1])) / sum;
                        out[o + 2] = ((k0 * data[p0 + 2]) + (k1 * data[p1 + 2]) + (k2 * data[p2 + 2]) + (k3 * data[p3 + 2])) / sum;
                        out[o + 3] = sum;
                    }
                }
            }
        }
        return out;
    }
}
