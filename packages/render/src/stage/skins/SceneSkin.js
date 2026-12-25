import {World, IMAGE, MASK_IMAGE} from '../../core/World';
import {Camera, View} from '../../core/Camera';
import {Skin} from './Skin';

/**
 * 场景画面：另一个世界此刻的样子，给角色当造型穿（小地图、画中画、传送门）。
 * 带 maskSkinId 的是把一张场景画面按某个造型的形状裁出来。
 */
export class SceneSkin extends Skin {
    constructor (stage, id, key, options = {}) {
        super(stage, id);
        this.key = key || null;
        this.camera = {x: 0, y: 0, zoom: 1, ...options.camera};
        this.source = typeof options.source === 'number' ? options.source : null;
        this.maskSkinId = typeof options.maskSkinId === 'number' ? options.maskSkinId : null;
        this.lens = new Camera(1, 1);
        this.cutout = null; // 裁切时用的小世界，里面只有一张画面
        this.image = 0;
        this.rebuild();
    }

    configure (changes) {
        if ('key' in changes) this.key = changes.key || null;
        if (changes.camera) Object.assign(this.camera, changes.camera);
        if (typeof changes.source === 'number') this.source = changes.source;
        if ('maskSkinId' in changes) this.maskSkinId = changes.maskSkinId;
        this.rebuild();
    }

    /** 尺寸、来源变了就重建那张图；只是镜头动了不用。 */
    rebuild () {
        const {stage, lens} = this;
        const [stageWidth, stageHeight] = stage.getNativeSize();
        const mask = this.maskSkinId === null ? null : stage.skins[this.maskSkinId];
        const cut = this.source !== null && mask && mask.width > 0;
        const width = cut ? mask.width : stageWidth;
        const height = cut ? mask.height : stageHeight;
        [this.centerX, this.centerY] = cut ? mask.rotationCenter : [width / 2, height / 2];
        const k = Math.min(Math.max(1, stage.density) * Math.max(1, cut ? 1 : this.camera.zoom),
            4096 / stageWidth, 4096 / stageHeight);
        const pixels = [Math.max(1, Math.round(stageWidth * k)), Math.max(1, Math.round(stageHeight * k))];
        const old = this.image && stage.images.surfaces.get(this.image);
        if (!old || old.width !== pixels[0] || old.height !== pixels[1] || this.width !== width || this.height !== height) {
            if (this.image) stage.images.destroy(this.image);
            this.width = width;
            this.height = height;
            this.image = stage.images.createSurface(...pixels, {
                width, height, centerX: this.centerX, centerY: this.centerY, nearest: false
            });
            this.changed();
        }
        const surface = stage.images.surfaces.get(this.image);
        lens.width = stageWidth;
        lens.height = stageHeight;
        if (this.source !== null) {
            surface.views = [this._cutView(mask)];
            return;
        }
        lens.x = this.camera.x;
        lens.y = this.camera.y;
        lens.zoom = this.camera.zoom;
        const view = new View(stage.worldOf(this.key), lens);
        view.background = stage.background;
        surface.views = [view];
    }

    _cutView (mask) {
        const {stage} = this;
        if (!this.cutout) {
            this.cutout = new World(['picture']);
            this.picture = this.cutout.create('picture');
        }
        const source = stage.skins[this.source];
        this.cutout.wear(this.picture, source ? source.image : 0, true);
        this.cutout.set(this.picture, MASK_IMAGE, mask ? mask.imageFor(stage.density) : 0);
        this.lens.x = this.lens.y = 0;
        this.lens.zoom = 1;
        return new View(this.cutout, this.lens);
    }

    tick () {
        // 来源、蒙版的图可能换了编号
        if (this.source === null) return;
        const source = this.stage.skins[this.source];
        const mask = this.maskSkinId === null ? null : this.stage.skins[this.maskSkinId];
        const image = source ? source.image : 0;
        const cut = mask ? mask.imageFor(this.stage.density) : 0;
        if (this.cutout.imageOf(this.picture) !== image) this.cutout.link(this.picture, IMAGE, image);
        this.cutout.set(this.picture, MASK_IMAGE, cut);
    }

    /** 画面上的一点（造型坐标，中心为原点，y 向上）对着场景里的哪里。 */
    toScene (x, y) {
        const camera = this.source === null ? this.camera : this.stage.skins[this.source].camera;
        const [width, height] = this.stage.getNativeSize();
        return [
            camera.x + (x + this.centerX - this.width / 2) / this.width * width / camera.zoom,
            camera.y + (y - this.centerY + this.height / 2) / this.height * height / camera.zoom
        ];
    }

    imageFor () {
        return this.image;
    }

    dispose () {
        this.stage.scenes.delete(this);
        this.stage.images.destroy(this.image);
        if (this.cutout) this.stage.engine.releaseWorld(this.cutout);
    }
}
