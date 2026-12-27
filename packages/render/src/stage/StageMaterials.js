import {WebGL2Backend} from '../backend/webgl2/WebGL2Backend';
import {Camera, View} from '../core/Camera';
import {Images} from '../core/Images';
import {Material} from '../core/Material';
import {RANK, World} from '../core/World';
import {makeCanvas} from './skins/Skin';

/** 效果用到的图片：VM 解好码的 entry → 图片编号，没人用了就放掉。 */
class Pictures {
    constructor (images) {
        this.images = images;
        this.known = new Map();
        this.find = entry => this._find(entry);
    }

    _find (entry) {
        if (!entry || !entry.image) return null;
        let item = this.known.get(entry);
        if (!item) {
            const width = entry.image.naturalWidth || entry.image.width;
            const height = entry.image.naturalHeight || entry.image.height;
            const [canvas, context] = makeCanvas(width, height);
            context.drawImage(entry.image, 0, 0);
            item = [this.images.create(canvas, {width, height, centerX: 0, centerY: 0}), width, height];
            this.known.set(entry, item);
            const release = () => {
                this.images.destroy(item[0]);
                this.known.delete(entry);
                entry.releases.delete(release);
            };
            entry.releases.add(release);
        }
        return item;
    }
}

/**
 * 界面上单个元素的效果要当场拿到结果，交给 2D 画布接着画。单独开一块小画布，用同一个后端画。
 * 固定用 WebGL 2：它是同步的。
 */
class Filter {
    constructor () {
        const canvas = new OffscreenCanvas(1, 1);
        const gl = canvas.getContext('webgl2', {alpha: true, antialias: false, premultipliedAlpha: true});
        this.canvas = canvas;
        this.backend = gl && new WebGL2Backend(canvas, gl);
        if (!gl) return;
        this.images = new Images();
        this.images.attach(this.backend);
        this.pictures = new Pictures(this.images);
        this.world = new World(['only']);
        this.sprite = this.world.create('only');
        this.view = new View(this.world, new Camera(1, 1));
        this.image = 0;
        this.lost = false;
        this.backend.lost.then(() => {
            this.lost = true;
        });
    }

    run (source, layers) {
        const {canvas, images, world, sprite} = this;
        const {width, height} = source;
        canvas.width = width;
        canvas.height = height;
        const info = {width: 1, height: 1, centerX: 0.5, centerY: 0.5};
        if (!this.image) {
            this.image = images.createSurface(width, height, info);
            world.wear(sprite, this.image, true);
        }
        images.writeSurface(this.image, source);
        images.send();
        const material = new Material(layers);
        material.pictures = this.pictures.find;
        world.materials.set(sprite, material);
        this.backend.draw([this.view], images);
        images.sweep();
        return canvas;
    }
}

const UNMIXED = {
    source: {code: 'vec4 shade (Surface s) { return vec4(s.color.rgb / max(s.color.a, 0.0001), s.color.a); }', params: []}, values: {}, textures: {}, time: 0, delta: 0
};

/** 着色器扩展看到的接口：哪个角色、哪个画面叠了哪些效果。 */
export class StageMaterials {
    constructor (stage) {
        this.stage = stage;
        this.pictures = new Pictures(stage.images);
        this.bindings = null;
        this.worn = new Map(); // 扩展给角色加的效果：可画对象 → Map(哪个扩展的 → 一层)，排在作者的下面
        this.panels = [];
        this.filter = null;
        this.problems = new WeakMap();
    }

    /** 写得对不对，对就是空串。 */
    check (layer) {
        if (!this.problems.has(layer.source)) this.problems.set(layer.source, new Material([layer]).problem());
        return this.problems.get(layer.source);
    }

    set (bindings) {
        const {stage} = this;
        for (const world of stage.allWorlds()) world.materials.clear();
        this.bindings = bindings;
        const ids = bindings ? [...bindings.keys()].filter(id => typeof id === 'number') : [];
        for (const drawable of new Set([...ids.map(id => stage.drawables[id]).filter(Boolean), ...this.worn.keys()])) this._dress(drawable);
        this.arrange();
        stage.dirty = true;
    }

    /** 扩展给角色加（换、去掉）一层效果。 */
    wear (drawable, owner, layer) {
        const layers = this.worn.get(drawable) || new Map();
        if (layer) layers.set(owner, layer);
        else if (!layers.delete(owner)) return;
        if (layers.size > 0) this.worn.set(drawable, layers);
        else this.worn.delete(drawable);
        this._dress(drawable);
        this.stage.dirty = true;
    }

    forget (drawable) {
        this.worn.delete(drawable);
    }

    _dress (drawable) {
        const {id, world, row} = drawable;
        const worn = this.worn.get(drawable);
        const own = (this.bindings && this.bindings.get(id)) || [];
        const layers = worn ? ['effects', 'program'].map(owner => worn.get(owner)).filter(Boolean) : [];
        // 扩展的整段程序给的颜色是预乘过的，作者的效果要没预乘的
        if (own.length > 0 && layers.some(({source}) => source.raw)) layers.push(UNMIXED);
        layers.push(...own);
        if (layers.length > 0) world.materials.set(row, this._make(layers));
        else world.materials.delete(row);
        world.version++;
    }

    /** 整屏的几处：世界、界面、最终画面。界面开关时也要重来一遍。 */
    arrange () {
        const {view, overlay} = this.stage;
        const stack = name => {
            const layers = this.bindings && this.bindings.get(name);
            if (!layers) return [];
            // 要读前面几层结果的，从它起另画一遍
            const passes = [[]];
            for (const layer of layers) {
                if (layer.source.previous && passes[passes.length - 1].length > 0) passes.push([]);
                passes[passes.length - 1].push(layer);
            }
            return passes.map(pass => this._make(pass));
        };
        const {quake, frames, unshaded} = this.stage;
        const shaken = quake && quake.layers.length > 0 ? [this._make(quake.layers)] : [];
        view.effects = [...(frames.active ? [] : shaken), ...stack('world')];
        // 相机的每个画面：先是整个世界的，再是它自己的
        for (const frame of this.stage.frames.list) frame.view.effects = [...stack('world'), ...stack(`view:${frame.id}`)];
        overlay.world.materials.clear();
        const ui = this.bindings && this.bindings.get('ui');
        if (ui) overlay.world.materials.set(overlay.sprite, this._make(ui));
        const last = overlay.active ? overlay.view : frames.active ? frames.views.at(-1) : unshaded || view;
        overlay.view.effects = [];
        if (unshaded) unshaded.effects = [];
        // 有几块画面时，雷神的特效作用在整个屏幕上
        if (frames.active) frames.above.effects = shaken;
        last.effects = [...last.effects, ...stack('final')];
        for (const panel of this.panels) overlay.world.materials.set(panel.sprite, panel.material);
    }

    /** 有效果要看层序时，每帧把次序写给显卡。 */
    update () {
        if (!this.bindings) return;
        for (const world of this.stage.allWorlds()) {
            let ranked = false;
            for (const material of world.materials.values()) ranked = ranked || material.ranked;
            if (ranked) world.inOrder().forEach((row, i) => world.set(row, RANK, i + 1));
        }
    }

    applyTo (canvas, layers) {
        const active = layers.filter(layer => layer.enabled);
        if (active.length === 0 || active.some(({source}) => source.behind)) return canvas;
        if (!this.filter || this.filter.lost) this.filter = new Filter();
        return this.filter.backend ? this.filter.run(canvas, active) : canvas;
    }

    /** 毛玻璃这类要看见后面世界的界面底：排在界面画布下面，单独画。transform 是 uv → 画面（0 到 1，y 向下）。 */
    addPanel (source, layers, [a, b, c, d, e, f]) {
        const active = layers.filter(layer => layer.enabled);
        if (active.length === 0 || !source.width || !source.height || active.some(layer => this.check(layer))) return false;
        const {images, overlay} = this.stage;
        const [canvas, context] = makeCanvas(source.width, source.height);
        context.drawImage(source, 0, 0);
        const [stageWidth, stageHeight] = this.stage.getNativeSize();
        const aspect = stageWidth / stageHeight;
        const [ux, uy, vx, vy] = [a * aspect, b, c * aspect, d]; // 换成画面高度为 1 的坐标，转角才是真的
        const width = Math.hypot(ux, uy);
        const image = images.create(canvas, {width: 1, height: 1, centerX: 0, centerY: 0});
        const {world} = overlay;
        const sprite = world.create('panels');
        world.wear(sprite, image);
        overlay.place(sprite, e * aspect, f, Math.atan2(uy, ux), width, (ux * vy - uy * vx) / width, aspect);
        const material = this._make(active);
        world.materials.set(sprite, material);
        this.panels.push({sprite, image, material});
        this.stage.refreshOverlay();
        return true;
    }

    clearPanels () {
        if (this.panels.length === 0) return;
        for (const {sprite, image} of this.panels) {
            this.stage.overlay.world.destroy(sprite);
            this.stage.images.destroy(image);
        }
        this.panels = [];
        this.stage.refreshOverlay();
    }

    _make (layers) {
        const material = new Material(layers);
        material.pictures = this.pictures.find;
        return material;
    }
}
