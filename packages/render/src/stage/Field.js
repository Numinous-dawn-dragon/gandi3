import {Camera, View} from '../core/Camera';
import {Cloud, cloudLook, SHAPES} from '../core/Cloud';
import {ELEVATION, World} from '../core/World';

/**
 * 一团点揉成一片：每个点画成一个中间浓、边上淡的圆，叠加进一张图，再由效果去看「够不够浓」。
 * 液体的水面就是这么来的。图和画面同一个镜头，所以画面上每个像素都能找到自己那一点的浓度。
 */
export class Field {
    constructor (stage) {
        this.stage = stage;
        this.world = new World(['field']);
        this.camera = new Camera(1, 1);
        this.view = new View(this.world, this.camera);
        this.cloud = new Cloud();
        this.image = 0;
        this.size = '';
        const row = this.world.create('field');
        this.world.set(row, ELEVATION, 0);
        this.world.dress(row, [{cloud: this.cloud, look: cloudLook({owner: row, shape: SHAPES.field}), image: 0, blend: 'add'}]);
    }

    /** @param {number} resolution 图是画面的几成大。pinned：点是屏幕坐标。 */
    update (resolution, pinned) {
        const {stage, camera} = this;
        const width = Math.max(1, Math.ceil(stage.canvas.width * resolution));
        const height = Math.max(1, Math.ceil(stage.canvas.height * resolution));
        camera.matrix = pinned ? stage.camera.pinned() : stage.camera.transform(false);
        const size = `${width},${height}`;
        if (size === this.size) return this.image;
        this.size = size;
        if (this.image) stage.images.destroy(this.image);
        this.image = stage.images.createSurface(width, height, {width: 1, height: 1, centerX: 0, centerY: 0, views: [this.view]});
        return this.image;
    }

    /** 画面四角在世界的哪里：左上、右上、左下、右下。 */
    corners () {
        return [[-1, 1], [1, 1], [-1, -1], [1, -1]].map(([u, v]) => this.camera.unproject(u, v));
    }

    dispose () {
        if (this.image) this.stage.images.destroy(this.image);
        this.stage.engine.releaseWorld(this.world);
    }
}
