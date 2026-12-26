import {Box, Surface, SurfaceEdit, TILE, TILE_PIXELS, TilePatch, clipBox, unionBox} from './surface';
import {Brush, Dab, TipImage} from './brush';
import {Blend, mixerOf} from './blend';

/**
 * 一笔的墨，和把墨合进图层。
 *
 * 墨先攒在自己的一层里（Ink），图层上的像素每次都从落笔前的那份重算：
 * 流量在一笔之内累积，不透明度是整笔的上限，两样互不相干。
 */

/** 墨量，按块存。印章画的是 0–1；像素笔存的是「这一格被盖了几次」，用的时候都夹到 1。 */
export class Ink {
    readonly surface: Surface;
    readonly tiles = new Map<number, Float32Array>();
    /** 颜色变化的笔刷：每格是什么颜色，三个数一组。 */
    readonly colours = new Map<number, Float32Array>();
    /** 双重笔刷的第二层墨：两层相乘才是最后的墨量。 */
    second: Ink | null = null;
    /** 上次合进图层之后又动过的范围。 */
    dirty: Box | null = null;

    constructor (surface: Surface) {
        this.surface = surface;
    }

    tile (key: number): Float32Array {
        let tile = this.tiles.get(key);
        if (!tile) {
            tile = new Float32Array(TILE_PIXELS);
            this.tiles.set(key, tile);
        }
        return tile;
    }

    touch (box: Box): void {
        this.dirty = unionBox(this.dirty, clipBox(box, this.surface.width, this.surface.height));
    }

    /** 清空重来；原来有墨的地方也要重算。 */
    clear (): void {
        this.second?.clear();
        this.colours.forEach(tile => tile.fill(0));
        for (const [key, tile] of this.tiles) {
            tile.fill(0);
            this.touch({
                x: (key % this.surface.columns) * TILE, y: Math.floor(key / this.surface.columns) * TILE,
                width: TILE, height: TILE
            });
        }
    }
}

/** 缩小用的多级笔尖图：512 的笔尖盖成 10 像素时，直接取样会漏掉大部分内容。 */
const chains = new WeakMap<TipImage, TipImage[]>();
const chainOf = (tip: TipImage): TipImage[] => {
    let chain = chains.get(tip);
    if (chain) {
        return chain;
    }
    chain = [tip];
    let last = tip;
    while (last.size > 1) {
        const size = Math.max(1, last.size >> 1);
        const data = new Uint8Array(size * size);
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                const i = (y * 2 * last.size) + (x * 2);
                data[(y * size) + x] =
                    (last.data[i] + last.data[i + 1] + last.data[i + last.size] + last.data[i + last.size + 1] + 2) >> 2;
            }
        }
        last = {size, data};
        chain.push(last);
    }
    chains.set(tip, chain);
    return chain;
};

/** 双线性取样，图外是 0。 */
const sampleTip = (tip: TipImage, u: number, v: number): number => {
    const x = u - 0.5;
    const y = v - 0.5;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const at = (px: number, py: number): number =>
        (px < 0 || py < 0 || px >= tip.size || py >= tip.size ? 0 : tip.data[(py * tip.size) + px]);
    return ((((at(x0, y0) * (1 - fx)) + (at(x0 + 1, y0) * fx)) * (1 - fy)) +
        (((at(x0, y0 + 1) * (1 - fx)) + (at(x0 + 1, y0 + 1) * fx)) * fy)) / 255;
};

export const stampDabs = (ink: Ink, brush: Brush, dabs: readonly Dab[]): void => {
    const {surface} = ink;
    const {grain} = brush;
    for (const dab of dabs) {
        // 不到一像素的笔尖按一像素画，靠浓度变淡，细线才不会断。
        const size = Math.max(1, dab.size);
        const flow = Math.min(1, dab.flow) * Math.min(1, dab.size);
        if (flow <= 0) {
            continue;
        }
        const radius = size / 2;
        const reach = (brush.tip === 'round' ? radius : radius * Math.SQRT2) + 1;
        const box = {x: dab.x - reach, y: dab.y - reach, width: reach * 2, height: reach * 2};
        const cos = Math.cos(dab.angle);
        const sin = Math.sin(dab.angle);
        const squash = 1 / Math.max(0.05, brush.roundness);
        const chain = brush.tip === 'round' ? null : chainOf(brush.tip);
        const tip = chain && chain[Math.min(chain.length - 1, Math.max(0, Math.floor(Math.log2(chain[0].size / size))))];
        const thin = Math.min(1, dab.size);
        // 软边从实心半径衰减到边缘。全硬的没有软边，浓度就是盖住这一格多少。
        const hard = radius * (1 - brush.hardness) <= 0.5;
        const core = Math.min(radius - 0.5, radius * brush.hardness);
        const fade = Math.max(1, radius + 0.5 - core);
        // 大部分格子不在边上：里面的全实，外面的没有，都不用算离边多远。
        // 软边够宽的本来就是渐变，叠多少遍都不会有锯齿，不封顶。
        const soft = fade >= 3;
        const full = Math.max(0, radius - squash);
        const inner = Math.max(0, Math.min(core, full)) ** 2;
        const outer = (radius + (squash / 2)) ** 2;

        surface.eachTile(box, (key, x0, y0, x1, y1) => {
            const tile = ink.tile(key);
            let tint = ink.colours.get(key);
            if (dab.colour && !tint) {
                tint = new Float32Array(TILE_PIXELS * 3);
                ink.colours.set(key, tint);
            }
            for (let y = y0; y < y1; y++) {
                const dy = y + 0.5 - dab.y;
                let i = ((y % TILE) * TILE) + (x0 % TILE);
                for (let x = x0; x < x1; x++, i++) {
                    const dx = x + 0.5 - dab.x;
                    const u = (dx * cos) + (dy * sin);
                    const v = ((dy * cos) - (dx * sin)) * squash;
                    let a: number;
                    // 这一格最多能有多浓。印章一个叠一个，不封顶的话边上那圈半透明会叠成实的，抗锯齿就没了。
                    let most = 1;
                    if (tip) {
                        a = sampleTip(tip, ((u / size) + 0.5) * tip.size, ((v / size) + 0.5) * tip.size);
                    } else if (soft) {
                        const t = (Math.sqrt((u * u) + (v * v)) - core) / fade;
                        a = t <= 0 ? 1 : t >= 1 ? 0 : 1 - (t * t * (3 - (2 * t)));
                    } else {
                        const far = (u * u) + (v * v);
                        if (far >= outer) {
                            continue;
                        }
                        if (far <= inner) {
                            a = 1;
                            most = thin;
                        } else {
                            const d = Math.sqrt(far);
                            most = thin;
                            if (d > full) {
                                // 压扁的笔尖：换算回真正离边多少像素。
                                const steep = squash === 1 ? 1 : Math.max(1, Math.sqrt((u * u) + (v * v * squash * squash)) / d);
                                const cover = 0.5 - ((d - radius) / steep);
                                most = cover <= 0 ? 0 : cover < 1 ? cover * thin : thin;
                            }
                            const t = (d - core) / fade;
                            a = hard ? most : t <= 0 ? 1 : t >= 1 ? 0 : 1 - (t * t * (3 - (2 * t)));
                        }
                    }
                    if (a <= 0) {
                        continue;
                    }
                    if (grain) {
                        const n = grain.image.size;
                        const gx = Math.floor(x / grain.scale) % n;
                        const gy = Math.floor(y / grain.scale) % n;
                        a *= 1 - (grain.depth * (1 - (grain.image.data[(gy * n) + gx] / 255)));
                    }
                    a *= flow;
                    const was = tile[i];
                    tile[i] += a * (1 - was);
                    if (tile[i] > most) {
                        tile[i] = was > most ? was : most;
                    }
                    if (tint && dab.colour && tile[i] > 0) {
                        const k = Math.min(1, a / tile[i]);
                        for (let c = 0; c < 3; c++) {
                            tint[(i * 3) + c] += (dab.colour[c] - tint[(i * 3) + c]) * k;
                        }
                    }
                }
            }
        });
        ink.touch(box);
    }
};

export interface PixelPen {
    size: number;
    shape: 'round' | 'square';
    /** 棋盘格抖动。 */
    dither: boolean;
    /** 去掉 L 形拐角中间那一格。 */
    clean: boolean;
    /** 无缝平铺：画出边界的从另一边回来。 */
    wrap?: boolean;
}

/** 像素笔：全程整数，不经过抗锯齿。 */
export class PixelLine {
    private readonly ink: Ink;
    private readonly pen: PixelPen;
    private readonly cells: {x: number; y: number}[] = [];
    private readonly tip: {x: number; y: number}[] = [];

    constructor (ink: Ink, pen: PixelPen) {
        this.ink = ink;
        this.pen = pen;
        const size = Math.max(1, Math.round(pen.size));
        // 偶数宽的笔尖，指针那一格放在左上。
        const back = (size - 1) >> 1;
        const middle = (size - 1) / 2;
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                if (pen.shape === 'round' && size > 2 && Math.hypot(x - middle, y - middle) > (size / 2)) {
                    continue;
                }
                this.tip.push({x: x - back, y: y - back});
            }
        }
    }

    /** 画到这一格（坐标带小数也行，取它所在的格子）。 */
    to (px: number, py: number): void {
        const x1 = Math.floor(px);
        const y1 = Math.floor(py);
        const last = this.cells[this.cells.length - 1];
        if (!last) {
            this.push(x1, y1);
            return;
        }
        let {x, y} = last;
        const dx = Math.abs(x1 - x);
        const dy = -Math.abs(y1 - y);
        const sx = x < x1 ? 1 : -1;
        const sy = y < y1 ? 1 : -1;
        let error = dx + dy;
        while (x !== x1 || y !== y1) {
            const twice = 2 * error;
            if (twice >= dy) {
                error += dy;
                x += sx;
            }
            if (twice <= dx) {
                error += dx;
                y += sy;
            }
            this.push(x, y);
        }
    }

    private push (x: number, y: number): void {
        const {cells} = this;
        cells.push({x, y});
        this.stamp(x, y, 1);
        if (!this.pen.clean || cells.length < 3) {
            return;
        }
        const a = cells[cells.length - 3];
        const b = cells[cells.length - 2];
        // 前后两格斜着挨着，中间这格就是多出来的拐角。
        if (Math.abs(a.x - x) === 1 && Math.abs(a.y - y) === 1 &&
            (b.x === a.x || b.y === a.y) && (b.x === x || b.y === y)) {
            cells.splice(cells.length - 2, 1);
            this.stamp(b.x, b.y, -1);
        }
    }

    /** 记次数而不是直接涂：去拐角时减掉一次，别处也盖过的格子不会被误擦。 */
    private stamp (x: number, y: number, by: 1 | -1): void {
        const {surface} = this.ink;
        for (const cell of this.tip) {
            let px = x + cell.x;
            let py = y + cell.y;
            if (this.pen.wrap) {
                px = ((px % surface.width) + surface.width) % surface.width;
                py = ((py % surface.height) + surface.height) % surface.height;
            }
            if (px < 0 || py < 0 || px >= surface.width || py >= surface.height ||
                (this.pen.dither && ((px + py) & 1))) {
                continue;
            }
            const key = (Math.floor(py / TILE) * surface.columns) + Math.floor(px / TILE);
            this.ink.tile(key)[((py % TILE) * TILE) + (px % TILE)] += by;
        }
        if (this.pen.wrap) {
            this.ink.touch({x: 0, y: 0, width: surface.width, height: surface.height});
            return;
        }
        const size = Math.max(1, Math.round(this.pen.size));
        this.ink.touch({x: x - size, y: y - size, width: size * 2 + 1, height: size * 2 + 1});
    }
}

/** shade：不涂颜色，把色阶里的颜色挪一档（见 InkStyle.ramp）。replace：换成 InkStyle.made 里处理过的像素。 */
export type InkMode = 'paint' | 'erase' | 'shade' | 'replace';

/** 笔刷怎么叠：图层那些混合模式，加一种「只画在已有内容的后面」。 */
export type InkBlend = Blend | 'behind';

export interface InkStyle {
    mode: InkMode;
    colour: readonly [number, number, number];
    opacity: number;
    /** 锁透明：只换颜色，不动原来的透明度。 */
    keepAlpha: boolean;
    /** 选区，和图层一样大，255 是全选中。 */
    selection: Uint8Array | null;
    /** shade 用：0xRRGGBB → 换成哪个颜色。不在里面的颜色不动；一笔只挪一档。 */
    ramp?: ReadonlyMap<number, readonly [number, number, number]>;
    /** 颜色从这张图里取：仿制图章、图案笔刷。画布上的 (x, y) 取图里的 (x + dx, y + dy)。 */
    source?: {width: number; height: number; data: Uint8ClampedArray; dx: number; dy: number; wrap: boolean;
        /** 有它就不看 dx、dy：画布上的 (x, y) 取图里的哪一点，可以带小数；null 是没有。 */
        from?: (x: number, y: number) => {x: number; y: number} | null};
    /** 湿边，0–1。 */
    wet?: number;
    blend?: InkBlend;
    /** replace 用：这一块处理之后的样子（模糊、加深……），用到哪块算哪块。 */
    made?: (key: number) => Uint8ClampedArray;
}

/** 一段色阶（从暗到亮）里每个颜色往 step 方向挪一档之后是谁。 */
export const rampOf = (
    colours: readonly (readonly [number, number, number])[], step: 1 | -1
): Map<number, readonly [number, number, number]> => {
    const out = new Map<number, readonly [number, number, number]>();
    colours.forEach(([r, g, b], i) => {
        const to = colours[i + step];
        if (to) {
            out.set((r << 16) | (g << 8) | b, to);
        }
    });
    return out;
};

/** 图上带小数的一点是什么颜色，写进 out，返回不透明度。 */
const blendAt = (
    {width, height, data}: {width: number; height: number; data: Uint8ClampedArray}, x: number, y: number, out: number[]
): number => {
    out[0] = out[1] = out[2] = 0;
    let alpha = 0;
    const [x0, y0] = [Math.floor(x), Math.floor(y)];
    for (let n = 0; n < 4; n++) {
        const [u, v] = [x0 + (n & 1), y0 + (n >> 1)];
        if (u >= 0 && v >= 0 && u < width && v < height) {
            const p = ((v * width) + u) * 4;
            const k = (n & 1 ? x - x0 : 1 - x + x0) * (n >> 1 ? y - y0 : 1 - y + y0) * data[p + 3];
            out[0] += data[p] * k;
            out[1] += data[p + 1] * k;
            out[2] += data[p + 2] * k;
            alpha += k;
        }
    }
    if (alpha > 0) {
        out[0] /= alpha;
        out[1] /= alpha;
        out[2] /= alpha;
    }
    return alpha;
};

/** 把墨合进图层，只算动过的范围，返回改了哪一块。 */
export const settleInk = (edit: SurfaceEdit, ink: Ink, style: InkStyle): Box | null => {
    const {dirty} = ink;
    ink.dirty = null;
    if (!dirty) {
        return null;
    }
    const {surface} = edit;
    const [r, g, b] = style.colour;
    const {selection, keepAlpha, source} = style;
    const found = [0, 0, 0];
    const erase = style.mode === 'erase';
    const shade = style.mode === 'shade' ? style.ramp : undefined;
    const behind = style.blend === 'behind';
    const mix = style.blend && style.blend !== 'behind' ? mixerOf(style.blend) : null;
    surface.eachTile(dirty, (key, x0, y0, x1, y1) => {
        const inked = ink.tiles.get(key);
        if (!inked) {
            return;
        }
        const from = edit.original(key);
        const tint = ink.colours.get(key);
        const second = ink.second?.tiles.get(key);
        if (ink.second && !second) {
            return;
        }
        // 透明的地方擦不出东西，锁透明也画不上，别白建一块。
        if (!from && (erase || keepAlpha || style.mode === 'shade')) {
            return;
        }
        const to = edit.writable(key);
        const made = style.mode === 'replace' ? style.made?.(key) : undefined;
        for (let y = y0; y < y1; y++) {
            let i = ((y % TILE) * TILE) + (x0 % TILE);
            for (let x = x0; x < x1; x++, i++) {
                const p = i * 4;
                const r0 = from ? from[p] : 0;
                const g0 = from ? from[p + 1] : 0;
                const b0 = from ? from[p + 2] : 0;
                const a0 = from ? from[p + 3] : 0;
                let a = Math.min(1, inked[i]);
                if (second) {
                    a *= second[i];
                }
                if (style.wet) {
                    a *= 1 - (style.wet * a * a);
                }
                a *= style.opacity;
                let cr = r;
                let cg = g;
                let cb = b;
                if (tint) {
                    cr = tint[i * 3];
                    cg = tint[(i * 3) + 1];
                    cb = tint[(i * 3) + 2];
                } else if (source?.from && a > 0) {
                    const at = source.from(x + 0.5, y + 0.5);
                    const alpha = at ? blendAt(source, at.x - 0.5, at.y - 0.5, found) : 0;
                    [cr, cg, cb] = found;
                    a *= alpha / 255;
                } else if (source && a > 0) {
                    let sx = x + source.dx;
                    let sy = y + source.dy;
                    if (source.wrap) {
                        sx = ((sx % source.width) + source.width) % source.width;
                        sy = ((sy % source.height) + source.height) % source.height;
                    }
                    if (sx < 0 || sy < 0 || sx >= source.width || sy >= source.height) {
                        a = 0;
                    } else {
                        const q = ((sy * source.width) + sx) * 4;
                        cr = source.data[q];
                        cg = source.data[q + 1];
                        cb = source.data[q + 2];
                        a *= source.data[q + 3] / 255;
                    }
                }
                if (selection) {
                    a *= selection[(y * surface.width) + x] / 255;
                }
                if (made) {
                    const [o, n] = [a0 * (1 - a), (keepAlpha ? a0 : made[p + 3]) * a];
                    const sum = o + n;
                    for (let c = 0; c < 3; c++) {
                        const was = from ? from[p + c] : 0;
                        to[p + c] = sum > 0 ? ((was * o) + (made[p + c] * n)) / sum : was;
                    }
                    to[p + 3] = sum;
                } else if (style.mode === 'shade') {
                    const next = a > 0 && a0 > 0 ? shade?.get((r0 << 16) | (g0 << 8) | b0) : undefined;
                    to[p] = next ? next[0] : r0;
                    to[p + 1] = next ? next[1] : g0;
                    to[p + 2] = next ? next[2] : b0;
                    to[p + 3] = a0;
                } else if (a <= 0 || (keepAlpha && a0 === 0)) {
                    to[p] = r0;
                    to[p + 1] = g0;
                    to[p + 2] = b0;
                    to[p + 3] = a0;
                } else if (erase) {
                    to[p] = r0;
                    to[p + 1] = g0;
                    to[p + 2] = b0;
                    to[p + 3] = keepAlpha ? a0 : a0 * (1 - a);
                } else if (behind) {
                    const own = a0 / 255;
                    const add = keepAlpha ? 0 : a * (1 - own);
                    const k = own + add > 0 ? add / (own + add) : 0;
                    to[p] = r0 + ((cr - r0) * k);
                    to[p + 1] = g0 + ((cg - g0) * k);
                    to[p + 2] = b0 + ((cb - b0) * k);
                    to[p + 3] = (own + add) * 255;
                } else {
                    if (mix && a0 > 0) {
                        const back = a0 / 255;
                        const m = mix([r0 / 255, g0 / 255, b0 / 255], [cr / 255, cg / 255, cb / 255]);
                        cr += ((m[0] * 255) - cr) * back;
                        cg += ((m[1] * 255) - cg) * back;
                        cb += ((m[2] * 255) - cb) * back;
                    }
                    const under = (a0 / 255) * (1 - a);
                    const out = a + under;
                    // 锁透明时按墨量直接混颜色。
                    const k = keepAlpha ? a : a / out;
                    to[p] = r0 + ((cr - r0) * k);
                    to[p + 1] = g0 + ((cg - g0) * k);
                    to[p + 2] = b0 + ((cb - b0) * k);
                    to[p + 3] = keepAlpha ? a0 : out * 255;
                }
            }
        }
    });
    return dirty;
};

/** 把一张现成的遮罩当墨用：油漆桶、圈填、实心形状。 */
export const inkMask = (ink: Ink, mask: Uint8Array): void => {
    const {width, height} = ink.surface;
    ink.surface.eachTile({x: 0, y: 0, width, height}, (key, x0, y0, x1, y1) => {
        let tile = ink.tiles.get(key);
        for (let y = y0; y < y1; y++) {
            for (let x = x0; x < x1; x++) {
                const v = mask[(y * width) + x];
                if (v) {
                    tile ??= ink.tile(key);
                    const i = ((y % TILE) * TILE) + (x % TILE);
                    tile[i] = Math.max(tile[i], v / 255);
                }
            }
        }
        if (tile) {
            ink.touch({x: x0, y: y0, width: x1 - x0, height: y1 - y0});
        }
    });
};

/** 一次性画完一笔：形状、直线、脚本和测试用。 */
export const paintInk = (surface: Surface, style: InkStyle, draw: (ink: Ink) => void): TilePatch | null => {
    const ink = new Ink(surface);
    const edit = new SurfaceEdit(surface);
    draw(ink);
    settleInk(edit, ink, style);
    return edit.commit();
};
