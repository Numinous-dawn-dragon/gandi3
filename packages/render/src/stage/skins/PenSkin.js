import {Camera, View} from '../../core/Camera';
import {Ink, cellKey, cellOf} from '../../core/Ink';
import {Mesh} from '../../core/Mesh';
import {Paper} from '../../core/Paper';
import {startingTier} from '../../core/Staging';
import {World} from '../../core/World';
import {Skin, makeCanvas} from './Skin';

const BUDGET = 32e6; // 几张图加起来大约这么多像素
const SHEET = 16e6; // 一张最多这么多
/** 一帧最多往上画这么多像素，再多就画粗一档：显卡跟不上时，流畅比清晰要紧。 */
const EFFORT = {strong: 100e6, weak: 12e6, weakest: 5e6};
const IDLE = 120; // 擦掉以后这么多帧没再用上，就把图还回去

/**
 * 画笔层。世界按舞台大小分成一格格，镜头看得见、又有笔迹的格子各有一张图，按屏幕的像素画，所以总是清楚的。
 * 笔迹记在 Ink 里，显卡每帧只补画新添的；换了清晰度、镜头转到别处，就照着账重画。
 */
export class PenSkin extends Skin {
    constructor (stage, id) {
        super(stage, id);
        this.ink = new Ink();
        this.level = 1; // 镜头放大时画细一档，拉远时画粗一档
        this.effort = 0; // 最近每帧要画多大一片
        this.ease = 1; // 显卡吃力时画粗到几成
        this.pixels = [0, 0]; // 一格几个像素
        this.parts = [];
        this.shown = '';
        const {ink} = this;
        const paper = new Paper(ink);
        ink.prepare = () => this._prepare();
        ink.under = sheet => this._under(sheet);
        ink.onGrow = () => {
            for (const {world, row} of this.wearers) if (world.watcher) world.watcher.note(row);
        };
        // 画面在显卡上，「碰到颜色」由它自己回答
        this.shape = {
            rect: () => (ink.box[0] <= ink.box[2] ? ink.box : null),
            solidAt: (x, y) => paper.solid(x, y), visibleAt: (x, y) => paper.solid(x, y), colorAt: (x, y, out) => paper.sample(x, y, out)
        };
        stage.images.inks.add(ink);
        this.resize();
    }

    /** 舞台尺寸变了。清晰度等到真要画时再看。 */
    resize () {
        [this.width, this.height] = this.stage.getNativeSize();
        this.centerX = this.width / 2;
        this.centerY = this.height / 2;
        this.stage.dirty = true;
    }

    clear () {
        const {ink, stage} = this;
        ink.clear();
        for (const sheet of ink.sheets.values()) {
            sheet.inked = 0;
            sheet.under = null;
            stage.images.surfaces.get(sheet.image).fresh = true;
        }
        stage.dirty = true;
    }

    line ({color4f, diameter}, x0, y0, x1, y1) {
        this.ink.stroke(x0, y0, x1, y1, diameter || 1, color4f || [0, 0, 1, 1]);
        this.stage.dirty = true;
    }

    /** 接下来的几笔照 drawable 的裁剪框和混合方式画。 */
    follow (drawable) {
        this.ink.use((drawable && drawable.world.mixes.get(drawable.row)) || null);
    }

    stamp (drawable) {
        const {world, row} = drawable;
        this.follow(drawable);
        this.stage.images.send(world.imageOf(row)); // 盖的是此刻的样子，画布后面还会变
        this.ink.stamp(world, row, this.stage.images);
        this.stage.dirty = true;
    }

    /** 画面由几张图拼成，见 Drawable.refresh。 */
    layersFor () {
        return this.parts;
    }

    dispose () {
        const {ink, stage} = this;
        stage.images.inks.delete(ink);
        for (const {image} of ink.sheets.values()) stage.images.destroy(image);
        ink.sheets.clear();
        stage.engine.releaseInk(ink);
    }

    // ---- 动笔之前

    _prepare () {
        const {ink, stage} = this;
        const {sheets} = ink;
        if (this.wearers.size === 0 || (sheets.size === 0 && ink.box[0] > ink.box[2])) return;
        const sights = [...this.wearers].flatMap(({world, row}) => stage.sightsOf(world, row));
        if (sights.length === 0) {
            // 后台场景没人看：不用画，账太长了才画出来存着
            if (!ink.crowded) return;
            const [left, bottom, right, top] = ink.boxOf(0, 0);
            sights.push({zoom: 1, box: [left, bottom, right, top], middle: [(left + right) / 2, (bottom + top) / 2]});
        }
        this._fit(Math.max(...sights.map(({zoom}) => zoom)));
        const most = Math.max(4, Math.min(24, Math.floor(BUDGET / (this.pixels[0] * this.pixels[1]))));
        const seen = this._seen(sights, most);
        for (const cell of seen) if (!sheets.has(cell.key)) this._lay(cell);
        this._tidy(new Set(seen.map(({key}) => key)), sights[0].middle, most);
        const used = [...sheets.values()].filter(({cx, cy}) => ink.has(cx, cy));
        const shown = used.map(({image}) => image).join();
        if (shown === this.shown) return;
        this.shown = shown;
        this.parts = used.map(({mesh, image}) => ({mesh, image}));
        this.changed();
    }

    /** 该画多细。变了就全部换新的。 */
    _fit (zoom) {
        const {ink, stage, width, height, pixels} = this;
        const {canvas, edges} = stage;
        const {maxSide} = stage.engine.backend;
        if (zoom > 0) {
            const wanted = Math.max(0.25, Math.min(2, 2 ** Math.ceil(Math.log2(zoom / 1.25))));
            // 降一档要多退一点，免得在边上来回换
            if (wanted > this.level || zoom <= this.level * 0.525) this.level = wanted;
        }
        const detail = Math.max(this.level * this._easing(canvas.width * this.level / width), Math.min(this.level, width / canvas.width));
        const wide = canvas.width * detail;
        const tall = canvas.height * detail;
        const k = Math.min(1, (maxSide - 2) / Math.max(wide, tall), Math.sqrt(SHEET / (wide * tall)));
        const size = [Math.max(1, Math.round(wide * k)), Math.max(1, Math.round(tall * k))];
        const {grid} = ink;
        const left = Math.min(edges.left, edges.right);
        const bottom = Math.min(edges.bottom, edges.top);
        const moved = grid.left !== left || grid.bottom !== bottom || grid.width !== width || grid.height !== height;
        if (!moved && size[0] === pixels[0] && size[1] === pixels[1]) return;
        const old = [...ink.sheets.values()];
        ink.sheets.clear();
        this.pixels = size;
        if (moved) ink.regrid({left, bottom, width, height});
        // 账是全的就照着重画，一笔都不会糊；有画不回来的才把旧画面搬过来
        if (!ink.whole) this._carry(old);
        for (const {image} of old) stage.images.destroy(image); // 这一帧画完才真的删，见 Images.destroy
    }

    /** 不降就是 1。density 是不降的话一个舞台单位几个像素。 */
    _easing (density) {
        const {ink, stage} = this;
        const {backend} = stage.engine;
        this.effort = Math.max(ink.area, this.effort * 0.98);
        ink.area = 0;
        const most = startingTier(backend.gpu) > 0 ? EFFORT.strong : backend.name === 'webgpu' ? EFFORT.weak : EFFORT.weakest;
        const load = this.effort * density * density;
        // 降了以后要轻很多才升回去，免得来回换
        while (this.ease > 0.125 && load * this.ease * this.ease > most) this.ease /= 2;
        while (this.ease < 1 && load * this.ease * this.ease * 4 < most * 0.7) this.ease *= 2;
        return this.ease;
    }

    _carry (old) {
        const {ink} = this;
        const inked = Math.min(...old.map(sheet => sheet.inked));
        for (const {box, gap} of old) {
            const [x0, y0, x1, y1] = ink.cellsOf(box[0] + 2 * gap[0], box[1] + 2 * gap[1], box[2] - 2 * gap[0], box[3] - 2 * gap[1]);
            for (let cx = x0; cx <= x1; cx++) {
                for (let cy = y0; cy <= y1; cy++) {
                    const key = cellKey(cx, cy);
                    if (ink.sheets.has(key) || !ink.has(cx, cy)) continue;
                    const sheet = this._lay({key, cx, cy});
                    sheet.under = this._copyOf(old, sheet.box);
                    sheet.inked = inked;
                }
            }
        }
    }

    /** 镜头看得见、又有笔迹的格子，离画面中间近的在前。账太长要存画面时，看不见的也算。 */
    _seen (sights, most) {
        const {ink} = this;
        const {box} = ink;
        if (box[0] > box[2]) return [];
        const found = new Map();
        const add = (cx, cy, away) => {
            const key = cellKey(cx, cy);
            if (ink.has(cx, cy) && !(found.has(key) && found.get(key).away <= away)) found.set(key, {key, cx, cy, away});
        };
        for (const {box: whole, middle} of sights) {
            // 正好压在边上的不算看得见，不然画到舞台边的作品要多建几张
            const [ex, ey] = [(whole[2] - whole[0]) * 1e-3, (whole[3] - whole[1]) * 1e-3];
            const view = [whole[0] + ex, whole[1] + ey, whole[2] - ex, whole[3] - ey];
            const near = [Math.max(view[0], box[0]), Math.max(view[1], box[1]), Math.min(view[2], box[2]), Math.min(view[3], box[3])];
            if (!(near[0] <= near[2] && near[1] <= near[3])) continue;
            const [mx, my] = ink.cellsOf(...middle, ...middle);
            const [x0, y0, x1, y1] = ink.cellsOf(...near);
            for (let cx = Math.max(x0, mx - most); cx <= Math.min(x1, mx + most); cx++) {
                for (let cy = Math.max(y0, my - most); cy <= Math.min(y1, my + most); cy++) add(cx, cy, Math.hypot(cx - mx, cy - my));
            }
        }
        if (ink.crowded && !ink.reading) {
            for (const key of ink.touched) {
                const [cx, cy] = cellOf(key);
                add(cx, cy, 1e4 + Math.hypot(cx, cy));
            }
        }
        return [...found.values()].sort((a, b) => a.away - b.away).slice(0, most);
    }

    /** 给一格建一张图。四周各多画一个像素：两张拼着画时，缝两边取到的颜色一样。 */
    _lay ({key, cx, cy}) {
        const {ink} = this;
        const {images} = this.stage;
        const [wide, tall] = this.pixels;
        const [left, bottom, right, top] = ink.boxOf(cx, cy);
        const gap = [(right - left) / wide, (top - bottom) / tall];
        const box = [left - gap[0], bottom - gap[1], right + gap[0], top + gap[1]];
        const [width, height] = [box[2] - box[0], box[3] - box[1]];
        const image = images.createSurface(wide + 2, tall + 2, {width, height, centerX: -box[0], centerY: box[3], nearest: false});
        const mesh = new Mesh();
        const [u, v] = [1 / (wide + 2), 1 / (tall + 2)];
        mesh.reserve(4);
        mesh.begin();
        mesh.vertex(left, top, u, v, 0xffffffff);
        mesh.vertex(right, top, 1 - u, v, 0xffffffff);
        mesh.vertex(left, bottom, u, 1 - v, 0xffffffff);
        mesh.vertex(right, bottom, 1 - u, 1 - v, 0xffffffff);
        mesh.end();
        const sheet = {
            key, cx, cy, image, box, gap, mesh, idle: 0,
            matrix: [2 / width, 0, 0, 2 / height, -(box[0] + box[2]) / width, -(box[1] + box[3]) / height],
            inked: 0, // 画到第几笔了
            under: null // 动笔之前先铺上的旧画面
        };
        ink.sheets.set(key, sheet);
        return sheet;
    }

    /** 把几张旧图照原来的位置画过来。 */
    _copyOf (old, box) {
        const world = new World(['picture']);
        for (const {image} of old) world.wear(world.create('picture'), image, true);
        const camera = new Camera(box[2] - box[0], box[3] - box[1]);
        camera.x = (box[0] + box[2]) / 2;
        camera.y = (box[1] + box[3]) / 2;
        return new View(world, camera);
    }

    /** 账上已经划掉的那些，用存下的画面垫底；没有是 null。 */
    _under ({image, box}) {
        const {base} = this.ink;
        const pictures = base.filter(({box: [left, bottom, right, top]}) => left < box[2] && right > box[0] && bottom < box[3] && top > box[1]);
        if (pictures.length === 0) return null;
        const {width, height} = this.stage.images.surfaces.get(image);
        const [canvas, context] = makeCanvas(width, height);
        const kx = width / (box[2] - box[0]);
        const ky = height / (box[3] - box[1]);
        for (const picture of pictures) {
            if (!picture.canvas) picture.canvas = canvasOf(picture);
            const [left, bottom, right, top] = picture.box;
            const [gx, gy] = [(right - left) / picture.width, (top - bottom) / picture.height];
            // 最外一圈是给相邻的图留的，不搬
            context.drawImage(picture.canvas, 1, 1, picture.width - 2, picture.height - 2,
                (left + gx - box[0]) * kx, (box[3] - top + gy) * ky, (right - left - 2 * gx) * kx, (top - bottom - 2 * gy) * ky);
        }
        return canvas;
    }

    /** 图太多了先放掉离镜头最远的，擦掉以后一直没用上的也放掉。 */
    _tidy (seen, [x, y], most) {
        const {ink} = this;
        const {sheets} = ink;
        for (const sheet of [...sheets.values()]) {
            sheet.idle = ink.has(sheet.cx, sheet.cy) ? 0 : sheet.idle + 1;
            if (sheet.idle > IDLE) this._drop(sheet);
        }
        if (sheets.size <= most) return;
        const away = ({box}) => Math.hypot((box[0] + box[2]) / 2 - x, (box[1] + box[3]) / 2 - y);
        const spare = [...sheets.values()].filter(({key}) => !seen.has(key)).sort((a, b) => away(b) - away(a));
        for (const sheet of spare.slice(0, sheets.size - most)) this._drop(sheet);
    }

    _drop ({key, image}) {
        this.ink.sheets.delete(key);
        this.stage.images.destroy(image);
    }
}

/** 显卡读回来的预乘像素变回一张画布。 */
const canvasOf = ({width, height, data}) => {
    const [canvas, context] = makeCanvas(width, height);
    const plain = new ImageData(width, height);
    for (let i = 0; i < data.length; i += 4) {
        const alpha = data[i + 3];
        if (alpha === 0) continue;
        for (let k = 0; k < 3; k++) plain.data[i + k] = data[i + k] * 255 / alpha;
        plain.data[i + 3] = alpha;
    }
    context.putImageData(plain, 0, 0);
    return canvas;
};
