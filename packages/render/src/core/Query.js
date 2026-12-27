import {Grid} from './Grid';
import {
    X, Y, ROTATION, ELEVATION, SCALE_X, SCALE_Y, PIVOT_X, PIVOT_Y, OPACITY, HUE, BRIGHTNESS, SATURATION,
    FISHEYE, WHIRL, PIXELATE, MOSAIC, LIGHTNESS, SPRITE_WIDTH, LINK_WIDTH, FLAGS, EFFECTS, MASK
} from './World';
import {invert} from './Camera';
import {IMAGE_WIDTH} from './Images';
import {hullOf} from './silhouette';

const SOLID = 1; // alpha 达到多少算实心

/** 一张图片的像素，第一次被问到时才读出来。 */
export const readPixels = (source, whole) => {
    const canvas = new OffscreenCanvas(source.width, source.height);
    const context = canvas.getContext('2d', {willReadFrequently: true});
    context.drawImage(source, 0, 0);
    const {data, width, height} = context.getImageData(0, 0, source.width, source.height);
    let left = width;
    let top = height;
    let right = 0;
    let bottom = 0;
    for (let y = 0, at = 3; y < height; y++) {
        for (let x = 0; x < width; x++, at += 4) {
            if (data[at] < SOLID) continue;
            if (x < left) left = x;
            if (x >= right) right = x + 1;
            if (y < top) top = y;
            if (y >= bottom) bottom = y + 1;
        }
    }
    if (whole) return {source, data, width, height, left: 0, top: 0, right: width, bottom: height, empty: false};
    return {source, data, width, height, left, top, right, bottom, empty: right === 0};
};

/** 实心部分的凸包，像素坐标。每行只有最左和最右的像素可能在凸包上。 */
const outlineOf = ({data, width, height, left, top, right, bottom}) => {
    if (!data) return [[0, 0], [width, 0], [width, height], [0, height]];
    const points = [];
    for (let y = top; y < bottom; y++) {
        const row = y * width;
        let from = left;
        while (from < right && data[(row + from) * 4 + 3] < SOLID) from++;
        if (from === right) continue;
        let to = right;
        while (data[(row + to - 1) * 4 + 3] < SOLID) to--;
        points.push([from, y], [to, y], [from, y + 1], [to, y + 1]);
    }
    return hullOf(points);
};

/** 世界坐标 → 纹素的仿射，加上取样要用的一切。每次查询前填好，内层循环只剩加法和乘法。 */
export class Probe {
    fill (sprites, at, info, imageAt, pixels, warped) {
        const c = Math.cos(sprites[at + ROTATION]);
        const n = Math.sin(sprites[at + ROTATION]);
        const kx = pixels.width / (info[imageAt + 5] * sprites[at + SCALE_X]);
        const ky = pixels.height / (info[imageAt + 6] * sprites[at + SCALE_Y]);
        const x = sprites[at + X];
        const y = sprites[at + Y] + sprites[at + ELEVATION];
        this.ux = c * kx;
        this.uy = n * kx;
        this.vx = n * ky;
        this.vy = -c * ky;
        this.u0 = (sprites[at + PIVOT_X] + info[imageAt + 8]) * pixels.width / info[imageAt + 5] -
            x * this.ux - y * this.uy;
        this.v0 = (info[imageAt + 9] - sprites[at + PIVOT_Y]) * pixels.height / info[imageAt + 6] -
            x * this.vx - y * this.vy;
        this.width = pixels.width;
        this.height = pixels.height;
        this.data = pixels.data;
        this.warped = warped;
        this.sprites = sprites;
        this.at = at;
        this.stageWidth = info[imageAt + 5];
        this.stageHeight = info[imageAt + 6];
        return this;
    }

    /** 这一点落在哪个像素上，返回它在 data 里的起点，图外是 -1。 */
    pixel (x, y) {
        let u = x * this.ux + y * this.uy + this.u0;
        let v = x * this.vx + y * this.vy + this.v0;
        if (!(u >= 0 && v >= 0 && u < this.width && v < this.height)) return -1;
        if (this.warped) {
            [u, v] = this._warp(u / this.width, v / this.height);
            if (!(u >= 0 && v >= 0 && u <= 1 && v <= 1)) return -1;
            u = Math.min(u * this.width, this.width - 1);
            v = Math.min(v * this.height, this.height - 1);
        }
        return ((v | 0) * this.width + (u | 0)) * 4;
    }

    solid (x, y) {
        const at = this.pixel(x, y);
        return at >= 0 && (this.data === null || this.data[at + 3] >= SOLID);
    }

    /** 这一点的颜色（0 到 255，没预乘）写进 out，返回不透明度。 */
    sample (x, y, out) {
        const at = this.pixel(x, y);
        if (at < 0 || this.data === null || this.data[at + 3] === 0) return 0;
        for (let k = 0; k < 3; k++) out[k] = this.data[at + k];
        if (this.warped) tone(out, this.sprites, this.at);
        return this.data[at + 3] / 255 * Math.min(1, this.sprites[this.at + OPACITY]);
    }

    /** 和着色器里的 warp 一致。 */
    _warp (u, v) {
        const {sprites, at} = this;
        const mosaic = sprites[at + MOSAIC];
        const block = sprites[at + PIXELATE];
        u = u * mosaic % 1;
        v = v * mosaic % 1;
        if (block > 0) {
            const cx = this.stageWidth / block;
            const cy = this.stageHeight / block;
            u = (Math.floor(u * cx) + 0.5) / cx;
            v = (Math.floor(v * cy) + 0.5) / cy;
        }
        const dx = u - 0.5;
        const dy = v - 0.5;
        const reach = Math.max(1 - 2 * Math.hypot(dx, dy), 0);
        const angle = sprites[at + WHIRL] * reach * reach;
        const c = Math.cos(angle);
        const n = Math.sin(angle);
        const ex = (c * dx + n * dy) * 2;
        const ey = (c * dy - n * dx) * 2;
        const r = Math.hypot(ex, ey);
        if (r === 0) return [0.5, 0.5];
        const k = 0.5 * Math.min(r, 1) ** sprites[at + FISHEYE] * Math.max(r, 1) / r;
        return [0.5 + k * ex, 0.5 + k * ey];
    }
}

/** 不是图片的东西（地图层）：把点换到角色自己的坐标里，问它自己。 */
class ShapeProbe {
    fill (world, shape, id, picking) {
        this.shape = shape;
        this.picking = picking;
        const {data} = world.sprites;
        const at = id * SPRITE_WIDTH;
        this.opacity = Math.min(1, data[at + OPACITY]);
        // 和 Query.toLocal 一样的换算，每次查询前算好
        const c = shape.free ? 1 : Math.cos(data[at + ROTATION]);
        const n = shape.free ? 0 : Math.sin(data[at + ROTATION]);
        const [sx, sy] = shape.free ? [1, 1] : [data[at + SCALE_X], data[at + SCALE_Y]];
        this.ux = c / sx;
        this.uy = n / sx;
        this.vx = -n / sy;
        this.vy = c / sy;
        const x = shape.free ? 0 : data[at + X];
        const y = shape.free ? 0 : data[at + Y] + data[at + ELEVATION];
        this.u0 = (shape.free ? 0 : data[at + PIVOT_X]) - x * this.ux - y * this.uy;
        this.v0 = (shape.free ? 0 : data[at + PIVOT_Y]) - x * this.vx - y * this.vy;
        return this;
    }

    solid (x, y) {
        const u = x * this.ux + y * this.uy + this.u0;
        const v = x * this.vx + y * this.vy + this.v0;
        return this.picking ? this.shape.visibleAt(u, v) : this.shape.solidAt(u, v);
    }

    sample (x, y, out) {
        return this.shape.colorAt(x * this.ux + y * this.uy + this.u0, x * this.vx + y * this.vy + this.v0, out) * this.opacity;
    }
}

/** 和着色器里的 tone 一致，0 到 255，原地改 rgb。 */
const tone = (rgb, sprites, at) => {
    const shift = sprites[at + HUE];
    const r = rgb[0] / 255;
    const g = rgb[1] / 255;
    const b = rgb[2] / 255;
    let value = Math.max(r, g, b);
    const chroma = value - Math.min(r, g, b);
    let hue = 0;
    if (chroma > 0) {
        if (value === r) hue = (g - b) / chroma;
        else if (value === g) hue = 2 + (b - r) / chroma;
        else hue = 4 + (r - g) / chroma;
        hue = (hue / 6 + 1) % 1;
    }
    let sat = chroma / Math.max(value, 1e-4);
    if (shift !== 0) {
        if (value < 0.055) {
            value = 0.055;
            sat = 1;
            hue = 0;
        } else if (sat < 0.09) {
            sat = 0.09;
            hue = 0;
        }
        hue += shift;
    }
    sat = Math.max(0, Math.min(1, sat * sprites[at + SATURATION]));
    const lightness = sprites[at + LIGHTNESS];
    value += lightness * (lightness < 0 ? value : 1 - value);
    for (let k = 0; k < 3; k++) {
        const turn = hue + [0, 2 / 3, 1 / 3][k];
        const pure = Math.max(0, Math.min(1, Math.abs((turn - Math.floor(turn)) * 6 - 3) - 1));
        const lit = value * (1 - sat + sat * pure) + sprites[at + BRIGHTNESS];
        rgb[k] = Math.max(0, Math.min(1, lit)) * 255;
    }
};

/** 图片像素 → 世界坐标的 2×3 矩阵，和 2D 画布的 transform 同一个次序。 */
export const placement = (world, images, id, pixelWidth, pixelHeight) => {
    const get = field => world.get(id, field);
    const info = images.table.data;
    const row = world.imageOf(id) * IMAGE_WIDTH;
    const c = Math.cos(get(ROTATION));
    const n = Math.sin(get(ROTATION));
    const sx = get(SCALE_X);
    const sy = get(SCALE_Y);
    const kx = info[row + 5] / pixelWidth * sx;
    const ky = info[row + 6] / pixelHeight * sy;
    const ox = (info[row + 8] + get(PIVOT_X)) * sx;
    const oy = (info[row + 9] - get(PIVOT_Y)) * sy;
    return [
        c * kx, n * kx, n * ky, -c * ky,
        get(X) - c * ox - n * oy, get(Y) + get(ELEVATION) - n * ox + c * oy
    ];
};

const close = (a, b) => ((a[0] ^ b[0]) & 0xf8) === 0 && ((a[1] ^ b[1]) & 0xf8) === 0 && ((a[2] ^ b[2]) & 0xf0) === 0;

/**
 * 一个世界的空间查询：边界、碰撞、点选、碰到颜色。全部在 CPU 上当场算完，
 * 不从显卡读回，所以两个后端答案一样，也不会卡住绘制。
 */
export class Query {
    constructor (world, images) {
        this.world = world;
        this.images = images;
        this.pixels = [];
        this.imagesVersion = -1;
        this.grid = new Grid((id, box) => this.bounds(id, box));
        world.watcher = this.grid;
        this.selfBox = new Float64Array(4);
        this.otherBox = new Float64Array(4);
        this.found = [];
        this.probes = [new Probe()];
        this.color = [0, 0, 0];
    }

    /** 不透明部分的外接框 [左, 下, 右, 上]。空图片、已销毁的返回 false。形变过的按整张图算。 */
    bounds (id, box) {
        const {world} = this;
        const shape = world.shapes.get(id);
        if (shape) return this._shapeBounds(id, shape, box);
        const image = world.home[id] ? world.imageOf(id) : 0;
        const pixels = image && this._pixelsOf(image);
        if (!pixels || pixels.empty) return false;
        const sprites = world.sprites.data;
        const at = id * SPRITE_WIDTH;
        const info = this.images.table.data;
        const row = image * IMAGE_WIDTH;
        const warped = this._warped(id);
        const kx = info[row + 5] / pixels.width;
        const ky = info[row + 6] / pixels.height;
        const left = (warped ? 0 : pixels.left) * kx - info[row + 8] - sprites[at + PIVOT_X];
        const right = (warped ? pixels.width : pixels.right) * kx - info[row + 8] - sprites[at + PIVOT_X];
        const top = info[row + 9] - (warped ? 0 : pixels.top) * ky - sprites[at + PIVOT_Y];
        const bottom = info[row + 9] - (warped ? pixels.height : pixels.bottom) * ky - sprites[at + PIVOT_Y];
        const c = Math.cos(sprites[at + ROTATION]);
        const n = Math.sin(sprites[at + ROTATION]);
        // 中心加半径：旋转后的外接框不用逐个变换四角
        const midX = (left + right) / 2 * sprites[at + SCALE_X];
        const midY = (top + bottom) / 2 * sprites[at + SCALE_Y];
        const halfX = Math.abs((right - left) / 2 * sprites[at + SCALE_X]);
        const halfY = Math.abs((top - bottom) / 2 * sprites[at + SCALE_Y]);
        const x = sprites[at + X] + c * midX - n * midY;
        const y = sprites[at + Y] + sprites[at + ELEVATION] + n * midX + c * midY;
        const reachX = Math.abs(c) * halfX + Math.abs(n) * halfY;
        const reachY = Math.abs(n) * halfX + Math.abs(c) * halfY;
        box[0] = x - reachX;
        box[1] = y - reachY;
        box[2] = x + reachX;
        box[3] = y + reachY;
        return true;
    }

    /**
     * 碰到的第一个角色，没有是 0。隐藏的角色碰不到别人也不被碰到。
     * @param {number} id 谁在问。
     * @param {function(number): boolean} accept 哪些角色算数。
     */
    touching (id, accept) {
        const box = this.selfBox;
        if (!this.world.isVisible(id) || !this.bounds(id, box)) return 0;
        const self = this._probe(0, id);
        for (const other of this._near(box)) {
            if (other === id || !accept(other) || !this.world.isVisible(other)) continue;
            if (!this.bounds(other, this.otherBox)) continue;
            if (this._overlap(box, this.otherBox, self, this._probe(1, other))) return other;
        }
        return 0;
    }

    /**
     * 几块区域压在谁的实心部分上，没有是 0。隐藏的角色不算。
     * @param {number} id 区域是谁的，不和它自己比。
     * @param {Array<{left: number, bottom: number, right: number, top: number, span: function(number, Array<number>): boolean}>} regions
     *     世界坐标，每块都是凸的。span(y, out) 把这一行从哪到哪写进 out，这一行没有就返回 false。
     * @param {function(number): boolean} accept 哪些角色算数。
     */
    covering (id, regions, accept) {
        const box = this.selfBox;
        box[0] = box[1] = Infinity;
        box[2] = box[3] = -Infinity;
        for (const {left, bottom, right, top} of regions) {
            box[0] = Math.min(box[0], left);
            box[1] = Math.min(box[1], bottom);
            box[2] = Math.max(box[2], right);
            box[3] = Math.max(box[3], top);
        }
        if (!(box[0] <= box[2] && box[1] <= box[3])) return 0;
        for (const other of this._near(box)) {
            if (other === id || !accept(other) || !this.world.isVisible(other) || !this.bounds(other, this.otherBox)) continue;
            const probe = this._probe(0, other);
            if (regions.some(region => this._covers(region, this.otherBox, probe))) return other;
        }
        return 0;
    }

    /** 不透明部分最下面在哪（世界的 y，不算离地高度）：立着的东西就站在这儿。没有图是它自己的 y。 */
    foot (id) {
        const box = this.otherBox;
        return this.bounds(id, box) ? box[1] - this.world.get(id, ELEVATION) : this.world.get(id, Y);
    }

    /** 外框和 id 挨着的角色，不含自己。 */
    around (id) {
        const box = this.selfBox;
        if (!this.world.isVisible(id) || !this.bounds(id, box)) return [];
        return this._near(box).filter(other => {
            if (other === id || !this.bounds(other, this.otherBox)) return false;
            const [left, bottom, right, top] = this.otherBox;
            return left <= box[2] && right >= box[0] && bottom <= box[3] && top >= box[1];
        });
    }

    /** 画面上盖在 (x, y) 最上面的角色，没有是 0。完全透明的点不到。 */
    pick (x, y, accept = () => true) {
        const box = this.selfBox;
        box[0] = box[2] = x;
        box[1] = box[3] = y;
        let best = 0;
        for (const id of this._near(box)) {
            if (!this.world.isVisible(id) || this.world.get(id, OPACITY) <= 0 || !accept(id)) continue;
            if (best && this._above(best, id)) continue;
            if (this._probe(0, id, true).solid(x, y)) best = id;
        }
        return best;
    }

    /** (x, y) 上有没有看得见的东西，不管是谁。 */
    occupied (x, y, accept) {
        const box = this.selfBox;
        box[0] = box[2] = x;
        box[1] = box[3] = y;
        return this._near(box).some(id => this.world.isVisible(id) && this.world.get(id, OPACITY) > 0 && accept(id) &&
            this._probe(0, id, true).solid(x, y));
    }

    /**
     * 从某个镜头里看，画面上 (u, v) 那一点最上面是谁。固定在屏幕上的、视差层里的，各按自己那一层换算。
     * @param {Camera} camera 镜头。
     * @param {number} u 画面里的位置，-1 到 1。
     * @param {number} v 同上，y 向上。
     */
    pickThrough (camera, u, v, accept = () => true) {
        const {world} = this;
        const seen = id => (world.links.data[id * LINK_WIDTH + MASK] & camera.mask) !== 0 && accept(id);
        let best = 0;
        const consider = (matrix, belongs) => {
            const found = this.pick(...invert(matrix, u, v), id => belongs(id) && seen(id));
            if (found && (!best || this._above(found, best))) best = found;
        };
        consider(camera.transform(false), id => !world.isPinned(id) && !world.depthOf(id));
        consider(camera.pinned(), id => world.isPinned(id));
        for (const depth of world.depths) if (depth) consider(camera.depth(depth, false), id => !world.isPinned(id) && world.depthOf(id) === depth);
        return best;
    }

    /**
     * 角色的实心部分有没有压在某种颜色上。
     * @param {number} id 谁在问。
     * @param {Array<number>} color 要碰的颜色，0 到 255。
     * @param {?Array<number>} mask 只看自己身上这种颜色的部分。
     * @param {Array<number>} background 什么都没有的地方是什么颜色。
     */
    touchingColor (id, color, mask = null, background = [255, 255, 255]) {
        const box = this.selfBox;
        if (!this.bounds(id, box)) return false;
        const behind = this._near(box).filter(other => other !== id && this.world.isVisible(other))
            .sort((a, b) => (this._above(a, b) ? -1 : 1));
        const self = this._probe(0, id);
        const probes = behind.map((other, i) => this._probe(i + 1, other));
        const own = [0, 0, 0];
        for (let y = Math.floor(box[1]); y <= Math.ceil(box[3]); y++) {
            for (let x = Math.floor(box[0]); x <= Math.ceil(box[2]); x++) {
                if (!self.solid(x, y)) continue;
                if (mask && (self.sample(x, y, own) === 0 || !close(own, mask))) continue;
                if (close(this._blend(probes, x, y, background), color)) return true;
            }
        }
        return false;
    }

    /** 舞台上 (x, y) 这一点看起来是什么颜色。 */
    colorAt (x, y, background = [255, 255, 255]) {
        const box = this.selfBox;
        box[0] = box[2] = x;
        box[1] = box[3] = y;
        const probes = this._near(box).filter(id => this.world.isVisible(id))
            .sort((a, b) => (this._above(a, b) ? -1 : 1)).map((id, i) => this._probe(i, id));
        return this._blend(probes, x, y, background).slice();
    }

    /** 这一点在不在角色的实心部分上，隐藏的也算。 */
    hits (id, x, y) {
        return this.bounds(id, this.selfBox) && this._probe(0, id, true).solid(x, y);
    }

    /** 整张造型的外接框，透明边也算。 */
    frame (id, {width, height, centerX, centerY}) {
        const get = field => this.world.get(id, field);
        const c = Math.cos(get(ROTATION));
        const n = Math.sin(get(ROTATION));
        const halfX = Math.abs(width / 2 * get(SCALE_X));
        const halfY = Math.abs(height / 2 * get(SCALE_Y));
        const midX = (width / 2 - centerX - get(PIVOT_X)) * get(SCALE_X);
        const midY = (centerY - height / 2 - get(PIVOT_Y)) * get(SCALE_Y);
        const x = get(X) + c * midX - n * midY;
        const y = get(Y) + n * midX + c * midY;
        const reachX = Math.abs(c) * halfX + Math.abs(n) * halfY;
        const reachY = Math.abs(n) * halfX + Math.abs(c) * halfY;
        return [x - reachX, y - reachY, x + reachX, y + reachY];
    }

    /** 实心部分的凸包，世界坐标 [[x, y], …]。没有图片是空的。 */
    outline (id) {
        const image = this.world.home[id] && !this.world.shapes.has(id) ? this.world.imageOf(id) : 0;
        const pixels = image && this._pixelsOf(image);
        if (!pixels || pixels.empty) return [];
        if (!pixels.outline) pixels.outline = outlineOf(pixels);
        const [a, b, c, d, e, f] = placement(this.world, this.images, id, pixels.width, pixels.height);
        return pixels.outline.map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]);
    }

    /** 实心部分的凸包，造型自己的坐标：左上角起，y 向下，舞台单位。没有像素就是整个外框。 */
    hull (id, [width, height]) {
        const image = this.world.home[id] && !this.world.shapes.has(id) ? this.world.imageOf(id) : 0;
        const pixels = image && this._pixelsOf(image);
        if (!pixels || pixels.empty) return [[0, 0], [width, 0], [width, height], [0, height]];
        if (!pixels.outline) pixels.outline = outlineOf(pixels);
        return pixels.outline.map(([x, y]) => [x * width / pixels.width, y * height / pixels.height]);
    }

    /** 一张图片的像素 {data, width, height}，没预乘；只在显卡上的没有。 */
    picture (image) {
        const pixels = image && this._pixelsOf(image);
        return pixels && pixels.data ? pixels : null;
    }

    /** 见 Stage.regionOf。 */
    region (id) {
        const image = this.world.imageOf(id);
        const pixels = image && this._pixelsOf(image);
        if (!pixels || !pixels.data) return null;
        const [a, b, c, d, e, f] = placement(this.world, this.images, id, 1, 1);
        const det = a * d - b * c;
        if (Math.abs(det) < 1e-12) return null;
        return {
            id: `${image}:${pixels.revision}`, image: this.world.solo.has(id) ? 0 : image,
            pixels: pixels.data, width: pixels.width, height: pixels.height,
            matrix: [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]
        };
    }

    /** 舞台上的一点在造型坐标里是哪（原点在旋转中心，y 向上）。 */
    toLocal (id, x, y) {
        const get = field => this.world.get(id, field);
        const c = Math.cos(get(ROTATION));
        const n = Math.sin(get(ROTATION));
        const dx = x - get(X);
        const dy = y - get(Y) - get(ELEVATION);
        return [(c * dx + n * dy) / get(SCALE_X) + get(PIVOT_X), (c * dy - n * dx) / get(SCALE_Y) + get(PIVOT_Y)];
    }

    /** 把角色画到一块 2D 画布上，画布的 1 像素是 1/density 个舞台单位，左上角是 (left, top)。不含特效。 */
    paint (id, context, left, top, density) {
        const image = this.world.imageOf(id);
        const pixels = image && this._pixelsOf(image);
        if (!pixels || !pixels.source) return;
        const [a, b, c, d, e, f] = placement(this.world, this.images, id, pixels.width, pixels.height);
        context.save();
        context.setTransform(density, 0, 0, -density, -left * density, top * density);
        context.transform(a, b, c, d, e, f);
        context.globalAlpha = Math.max(0, Math.min(1, this.world.get(id, OPACITY)));
        context.drawImage(pixels.source, 0, 0);
        context.restore();
    }

    _blend (probes, x, y, background) {
        const {color} = this;
        const layer = [0, 0, 0];
        let rest = 1;
        color[0] = color[1] = color[2] = 0;
        for (let i = 0; i < probes.length && rest > 0.002; i++) {
            const probe = probes[i];
            const alpha = probe.sample(x, y, layer);
            if (alpha === 0) continue;
            for (let k = 0; k < 3; k++) color[k] += layer[k] * alpha * rest;
            rest *= 1 - alpha;
        }
        for (let k = 0; k < 3; k++) color[k] = Math.round(color[k] + background[k] * rest);
        return color;
    }

    _overlap (a, b, self, other) {
        const right = Math.ceil(Math.min(a[2], b[2]));
        const top = Math.ceil(Math.min(a[3], b[3]));
        for (let y = Math.floor(Math.max(a[1], b[1])); y <= top; y++) {
            for (let x = Math.floor(Math.max(a[0], b[0])); x <= right; x++) {
                if (self.solid(x, y) && other.solid(x, y)) return true;
            }
        }
        return false;
    }

    /** 每行、每列最多隔一个单位取一点，两头一定取到，再细的线也不会漏。 */
    _covers (region, box, probe) {
        const row = this.row || (this.row = [0, 0]);
        const top = Math.min(region.top, box[3]);
        for (let y = Math.max(region.bottom, box[1]); y <= top; y = y < top ? Math.min(top, y + 1) : Infinity) {
            if (!region.span(y, row)) continue;
            const right = Math.min(row[1], box[2]);
            for (let x = Math.max(row[0], box[0]); x <= right; x = x < right ? Math.min(right, x + 1) : Infinity) {
                if (probe.solid(x, y)) return true;
            }
        }
        return false;
    }

    _near (box) {
        if (this.imagesVersion !== this.images.version) {
            this.imagesVersion = this.images.version;
            for (let id = 1; id < this.world.home.length; id++) this.grid.note(id);
        }
        return this.grid.near(box, this.found);
    }

    _above (a, b) {
        const {home} = this.world;
        if (home[a] === home[b]) return home[a].slot[a] > home[b].slot[b];
        for (const order of this.world.layers.values()) {
            if (order === home[a]) return false;
            if (order === home[b]) return true;
        }
        return false;
    }

    _warped (id) {
        return (this.world.links.data[id * LINK_WIDTH + FLAGS] & EFFECTS) !== 0;
    }

    _pixelsOf (image) {
        const surface = this.images.surfaces.get(image);
        const source = this.images.sources[image];
        // 只有显卡上才有内容的图（场景画面）：当成一整块实心的，颜色不知道
        if (!source) {
            if (!surface) return null;
            const {width, height} = surface;
            return {source: null, data: null, width, height, left: 0, top: 0, right: width, bottom: height, empty: false};
        }
        const revision = this.images.revisions[image];
        const known = this.pixels[image];
        if (known && known.source === source && known.revision === revision) return known;
        const fresh = readPixels(source, Boolean(surface));
        fresh.revision = revision;
        return (this.pixels[image] = fresh);
    }

    _shapeBounds (id, shape, box) {
        const rect = shape.rect();
        if (!rect) return false;
        const [left, bottom, right, top] = rect;
        if (shape.free) {
            box.set(rect);
            return true;
        }
        const frame = this.frame(id, {width: right - left, height: top - bottom, centerX: -left, centerY: top});
        for (let k = 0; k < 4; k++) box[k] = frame[k] + (k & 1 ? this.world.get(id, ELEVATION) : 0);
        return true;
    }

    _probe (index, id, picking = false) {
        const shape = this.world.shapes.get(id);
        if (shape) return new ShapeProbe().fill(this.world, shape, id, picking);
        const probe = this.probes[index] || (this.probes[index] = new Probe());
        const image = this.world.imageOf(id);
        return probe.fill(this.world.sprites.data, id * SPRITE_WIDTH, this.images.table.data, image * IMAGE_WIDTH,
            this._pixelsOf(image), this._warped(id));
    }
}
