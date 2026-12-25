import {Camera, View} from '../core/Camera';
import {MASK_IMAGE, ON_SCREEN, OPACITY, SCALE_X, SCALE_Y, World, X, Y} from '../core/World';
import {makeCanvas} from './skins/Skin';

const MAX_FRAMES = 31; // 可见层掩码一位一个画面，最高一位留给盖在上面的那层
const SHAPE_SIZE = 512;

const inPolygon = (points, u, v) => {
    let within = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [ax, ay] = points[i];
        const [bx, by] = points[j];
        if ((ay > v) !== (by > v) && u < (bx - ax) * (v - ay) / (by - ay) + ax) within = !within;
    }
    return within;
};

/** 屏幕上的一块画面：放在哪、什么形状、用哪个镜头看。形状是矩形的直接画到屏幕上，别的先画成一张图再裁。 */
class Frame {
    constructor (stage, id, bit) {
        this.stage = stage;
        this.id = id;
        this.bit = bit;
        this.main = id === 'main';
        this.camera = this.main ? stage.camera : new Camera(1, 1);
        this.view = this.main ? stage.view : new View(stage.world, this.camera);
        this.view.background = stage.background;
        this.view.lit = true;
        this.camera.mask = 1 << bit;
        this.camera.jolt = stage.jolt;
        this.cover = null; // 异形画面和描边用的小世界，铺满屏幕
        this.look = '';
    }

    /** spec 见 Stage.setViews。 */
    place (spec) {
        const {stage, camera} = this;
        const {left, right, bottom, top} = stage.edges;
        const [width, height] = [right - left, top - bottom];
        const {x = 0, y = 0, w = width, h = height, shape = 'rect', opacity = 1, border = 0} = spec;
        this.spec = {...spec, x, y, w, h, shape, opacity, border};
        this.rect = [(x - w / 2) / width + 0.5, 0.5 - (y + h / 2) / height, w / width, h / height];
        const full = x === 0 && y === 0 && w === width && h === height;
        // 主画面铺满时镜头的坐标系就是舞台的，别的画面以自己的中心为原点
        Object.assign(camera, {width: w, height: h, home: stage.camera.home, matrix: null, ...spec.camera});
        camera.keep = ((spec.camera && spec.camera.keep) || []).map(id => stage.drawables[id]).filter(Boolean);
        this.boxed = !full || shape !== 'rect' || opacity < 1;
        this.cut = shape !== 'rect' || spec.radius > 0 || opacity < 1 || spec.every > 0;
        this._dress();
    }

    /** 要画的画面，从后到前。 */
    get views () {
        if (!this.cut) {
            this.view.rect = this.rect;
            return this.cover ? [this.view, this.cover.view] : [this.view];
        }
        return [this.cover.view];
    }

    /** 画面里的点（0 到 1，左上角起）算不算在形状里。 */
    holds (u, v) {
        if (u < 0 || v < 0 || u > 1 || v > 1) return false;
        const {shape, points, radius = 0, w, h, maskSkin} = this.spec;
        if (shape === 'circle') return (2 * u - 1) ** 2 + (2 * v - 1) ** 2 <= 1;
        if (shape === 'polygon' && points) return inPolygon(points, u, v);
        if (shape === 'costume') {
            const skin = this.stage.skins[maskSkin];
            const pixels = skin && this.stage.world.query.picture(skin.imageFor(1));
            if (!pixels) return true;
            const at = Math.min(pixels.height - 1, v * pixels.height | 0) * pixels.width + Math.min(pixels.width - 1, u * pixels.width | 0);
            return pixels.data[at * 4 + 3] > 0;
        }
        const r = Math.min(radius, w / 2, h / 2);
        const dx = Math.max(0, Math.abs(u - 0.5) * w - w / 2 + r);
        const dy = Math.max(0, Math.abs(v - 0.5) * h - h / 2 + r);
        return r <= 0 || dx * dx + dy * dy <= r * r;
    }

    _dress () {
        const {stage, spec, cut} = this;
        const wantsBorder = spec.border > 0;
        if (!cut && !wantsBorder) {
            this._undress();
            return;
        }
        if (!this.cover) {
            const world = new World(['picture', 'border']);
            this.cover = {
                world, picture: world.create('picture'), border: world.create('border'), view: new View(world, new Camera(1, 1)),
                image: 0, mask: 0, line: 0
            };
        }
        const {cover} = this;
        const {images} = stage;
        const {world, picture, border} = cover;
        const {left, right, bottom, top} = stage.edges;
        const [width, height] = [right - left, top - bottom];
        Object.assign(cover.view.camera, {width, height});
        for (const sprite of [picture, border]) {
            world.set(sprite, X, spec.x);
            world.set(sprite, Y, spec.y);
            world.set(sprite, SCALE_X, spec.w);
            world.set(sprite, SCALE_Y, spec.h);
        }
        world.set(picture, OPACITY, spec.opacity);
        world.set(border, OPACITY, spec.opacity);
        world.show(picture, cut);
        world.show(border, wantsBorder);
        const unit = {width: 1, height: 1, centerX: 0.5, centerY: 0.5};
        if (cut) {
            const pixels = [spec.w, spec.h].map(n => Math.max(1, Math.min(4096, Math.round(n * stage.density))));
            const old = cover.image && images.surfaces.get(cover.image);
            if (!old || old.width !== pixels[0] || old.height !== pixels[1]) {
                if (cover.image) images.destroy(cover.image);
                cover.image = images.createSurface(...pixels, unit);
                world.wear(picture, cover.image, true);
            }
            this.view.rect = [0, 0, 1, 1];
            images.surfaces.get(cover.image).views = [this.view];
        } else if (cover.image) {
            images.destroy(cover.image);
            cover.image = 0;
            world.wear(picture, 0);
        }
        const look = JSON.stringify([spec.shape, spec.points, spec.radius, spec.border, spec.borderColor, Math.round(spec.w), Math.round(spec.h)]);
        if (look !== this.look) {
            this.look = look;
            cover.mask = this._paint(cover.mask, spec.shape !== 'costume', context => context.fill());
            cover.line = this._paint(cover.line, wantsBorder && spec.shape !== 'costume', (context, k) => {
                context.clip(); // 描边画在里面，不超出画面的范围
                context.lineWidth = spec.border * 2 * k;
                context.strokeStyle = spec.borderColor || '#ffffff';
                context.stroke();
            });
            world.wear(border, cover.line);
        }
        const skin = spec.shape === 'costume' ? stage.skins[spec.maskSkin] : null;
        world.set(picture, MASK_IMAGE, skin ? skin.imageFor(stage.density) : cover.mask);
    }

    /** 照形状描出轮廓，再由 draw 填或者勾边。 */
    _paint (old, wanted, draw) {
        const {images, density} = this.stage;
        if (!wanted) {
            if (old) images.destroy(old);
            return 0;
        }
        const {w, h, shape, points, radius = 0} = this.spec;
        const k = Math.min(density, SHAPE_SIZE * 2 / Math.max(w, h));
        const [canvas, context] = makeCanvas(w * k, h * k);
        const {width, height} = canvas;
        context.beginPath();
        if (shape === 'circle') context.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
        else if (shape === 'polygon' && points) points.forEach(([u, v], i) => (i ? context.lineTo(u * width, v * height) : context.moveTo(u * width, v * height)));
        else context.roundRect(0, 0, width, height, Math.min(radius * k, width / 2, height / 2));
        context.closePath();
        draw(context, k);
        const info = {width: 1, height: 1, centerX: 0.5, centerY: 0.5};
        if (!old) return images.create(canvas, info);
        images.update(old, canvas, info);
        return old;
    }

    _undress () {
        const {cover, stage} = this;
        this.view.rect = this.rect || [0, 0, 1, 1];
        if (!cover) return;
        for (const image of [cover.image, cover.mask, cover.line]) if (image) stage.images.destroy(image);
        stage.engine.releaseWorld(cover.world);
        this.cover = null;
        this.look = '';
    }

    dispose () {
        this._undress();
        if (!this.main) return;
        // 主画面还给舞台
        const {left, right, bottom, top} = this.stage.edges;
        this.view.rect = [0, 0, 1, 1];
        this.view.effects = [];
        Object.assign(this.camera, {
            mask: 0xffffffff, width: right - left, height: top - bottom, x: (left + right) / 2, y: (bottom + top) / 2,
            zoom: 1, rotation: 0, shakeX: 0, shakeY: 0, tilt: 0, z: 0, blur: 0, mist: 0, fade: 0.76, keep: []
        });
    }
}

/** 舞台上的几块画面。没人用相机时是空的，画法和以前一模一样。 */
export class Frames {
    constructor (stage) {
        this.stage = stage;
        this.list = [];
        this.specs = null;
        this.resting = false;
        // 固定在屏幕上的角色：不跟任何镜头，整屏只画一遍，盖在所有画面上面，不受光
        this.fixed = new Set();
        this.above = new View(stage.world, new Camera(1, 1));
        this.above.plain = true;
        this.above.camera.mask = ON_SCREEN;
    }

    /** 屏幕上的点在「固定在屏幕上」那一层的位置。 */
    onScreen (x, y) {
        return {camera: this.above.camera, u: 2 * x - 1, v: 1 - 2 * y};
    }

    get active () {
        return this.list.length > 0;
    }

    set (specs) {
        this.specs = specs;
        if (this.resting) return;
        const known = new Map(this.list.map(frame => [frame.id, frame]));
        const next = [];
        for (const spec of (specs || []).slice(0, MAX_FRAMES)) {
            const {id} = spec;
            const bit = id === 'main' ? 0 : spec.bit;
            const frame = known.get(id) || new Frame(this.stage, id, bit);
            known.delete(id);
            frame.place(spec);
            next.push(frame);
        }
        for (const frame of known.values()) frame.dispose();
        const changed = next.length !== this.list.length || next.some((frame, i) => frame !== this.list[i]);
        this.list = next;
        if (changed) this.stage.materials.arrange();
        this.stage.arrangeViews();
        this.stage.dirty = true;
    }

    /** 编辑器借走镜头时收起来，还回来再照最后一次的样子摆上。 */
    rest (on) {
        const {specs} = this;
        this.resting = false;
        this.set(on ? null : specs);
        this.specs = specs;
        this.resting = on;
    }

    /** 舞台、画布的大小变了。 */
    rebuild () {
        if (this.active) this.set(this.specs);
    }

    get views () {
        if (!this.active) return [this.stage.view];
        const {left, right, bottom, top} = this.stage.edges;
        Object.assign(this.above.camera, {width: right - left, height: top - bottom, x: (left + right) / 2, y: (bottom + top) / 2, home: this.stage.camera.home});
        return [...this.list.flatMap(frame => frame.views), this.above];
    }

    /** 屏幕上的点（0 到 1，左上角起）在哪个画面里：{id, camera, u, v}，u、v 是 -1 到 1、y 向上。都不在是 null。 */
    at (x, y) {
        if (!this.active) return {id: 'main', camera: this.stage.camera, u: 2 * x - 1, v: 1 - 2 * y, bit: -1};
        for (let i = this.list.length - 1; i >= 0; i--) {
            const {id, camera, bit, rect: [left, top, width, height]} = this.list[i];
            const u = (x - left) / width;
            const v = (y - top) / height;
            if (this.list[i].holds(u, v)) return {id, camera, bit, u: 2 * u - 1, v: 1 - 2 * v};
        }
        return null;
    }
}
