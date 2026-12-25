import {Box, clipBox} from './surface';
import {Piece} from './transform';

export type LiquifyTool = 'push' | 'twirl' | 'untwirl' | 'pinch' | 'bloat' | 'restore';

/**
 * 液化：不动像素，只记「每个点该去原图哪里取」。
 *
 * 推多少次都从原图取一次样，所以不会越推越糊，「恢复」也能真的回到原样。
 */
export class Liquify {
    private readonly source: Piece;
    /** 每个像素两个数：取样位置相对自己的偏移。 */
    private readonly field: Float32Array;

    constructor (source: Piece) {
        this.source = source;
        this.field = new Float32Array(source.width * source.height * 2);
    }

    /** 在 (x, y) 按一下；dx、dy 是手这一步走了多远，只有 push 用。返回要重画的范围。 */
    dab (
        tool: LiquifyTool, x: number, y: number, dx: number, dy: number, radius: number, strength: number
    ): Box | null {
        const {width, height} = this.source;
        const area = clipBox({x: x - radius, y: y - radius, width: radius * 2, height: radius * 2}, width, height);
        if (!area) {
            return null;
        }
        const next = new Float32Array(area.width * area.height * 2);
        for (let py = area.y, i = 0; py < area.y + area.height; py++) {
            for (let px = area.x; px < area.x + area.width; px++, i += 2) {
                const at = ((py * width) + px) * 2;
                const [rx, ry] = [px + 0.5 - x, py + 0.5 - y];
                const d = Math.hypot(rx, ry) / radius;
                if (d >= 1) {
                    next[i] = this.field[at];
                    next[i + 1] = this.field[at + 1];
                    continue;
                }
                const k = ((1 - (d * d)) ** 2) * strength;
                let [mx, my] = [0, 0];
                if (tool === 'restore') {
                    next[i] = this.field[at] * (1 - k);
                    next[i + 1] = this.field[at + 1] * (1 - k);
                    continue;
                } else if (tool === 'push') {
                    [mx, my] = [-dx * k, -dy * k];
                } else if (tool === 'pinch' || tool === 'bloat') {
                    const by = k * (tool === 'pinch' ? 0.12 : -0.12);
                    [mx, my] = [rx * by, ry * by];
                } else {
                    const turn = k * (tool === 'twirl' ? -0.12 : 0.12);
                    mx = (rx * Math.cos(turn)) - (ry * Math.sin(turn)) - rx;
                    my = (rx * Math.sin(turn)) + (ry * Math.cos(turn)) - ry;
                }
                // 先挪到新位置，再接着走那里原来的偏移，一次次才能叠起来。
                next[i] = mx + this.offset(px + mx, py + my, 0);
                next[i + 1] = my + this.offset(px + mx, py + my, 1);
            }
        }
        for (let py = 0; py < area.height; py++) {
            this.field.set(
                next.subarray(py * area.width * 2, (py + 1) * area.width * 2),
                (((area.y + py) * width) + area.x) * 2
            );
        }
        return area;
    }

    private offset (x: number, y: number, axis: 0 | 1): number {
        const {width, height} = this.source;
        const cx = Math.min(width - 1, Math.max(0, x));
        const cy = Math.min(height - 1, Math.max(0, y));
        const [x0, y0] = [Math.floor(cx), Math.floor(cy)];
        const [x1, y1] = [Math.min(width - 1, x0 + 1), Math.min(height - 1, y0 + 1)];
        const [fx, fy] = [cx - x0, cy - y0];
        const at = (px: number, py: number): number => this.field[(((py * width) + px) * 2) + axis];
        return (((at(x0, y0) * (1 - fx)) + (at(x1, y0) * fx)) * (1 - fy)) +
            (((at(x0, y1) * (1 - fx)) + (at(x1, y1) * fx)) * fy);
    }

    render (box: Box): Uint8ClampedArray {
        const {width, height, data} = this.source;
        const out = new Uint8ClampedArray(box.width * box.height * 4);
        for (let y = box.y, o = 0; y < box.y + box.height; y++) {
            for (let x = box.x; x < box.x + box.width; x++, o += 4) {
                const f = ((y * width) + x) * 2;
                const [ox, oy] = [this.field[f], this.field[f + 1]];
                if (ox === 0 && oy === 0) {
                    const p = ((y * width) + x) * 4;
                    out[o] = data[p];
                    out[o + 1] = data[p + 1];
                    out[o + 2] = data[p + 2];
                    out[o + 3] = data[p + 3];
                    continue;
                }
                const [x0, y0] = [Math.floor(x + ox), Math.floor(y + oy)];
                const [fx, fy] = [x + ox - x0, y + oy - y0];
                let [r, g, b, a] = [0, 0, 0, 0];
                for (let n = 0; n < 4; n++) {
                    const sx = x0 + (n & 1);
                    const sy = y0 + (n >> 1);
                    if (sx < 0 || sy < 0 || sx >= width || sy >= height) {
                        continue;
                    }
                    const p = ((sy * width) + sx) * 4;
                    const k = (n & 1 ? fx : 1 - fx) * (n >> 1 ? fy : 1 - fy) * data[p + 3];
                    r += data[p] * k;
                    g += data[p + 1] * k;
                    b += data[p + 2] * k;
                    a += k;
                }
                if (a > 0) {
                    out[o] = r / a;
                    out[o + 1] = g / a;
                    out[o + 2] = b / a;
                    out[o + 3] = a;
                }
            }
        }
        return out;
    }
}
