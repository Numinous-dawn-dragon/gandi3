import {ROTATION, SCALE_X, SCALE_Y, World, X, Y} from '../core/World';
import {Camera, View} from '../core/Camera';

/** 盖在画面上的一层：自己一个世界、一个不动的镜头。 */
export class Overlay {
    constructor (stage) {
        this.stage = stage;
        this.world = new World(['panels', 'overlay', 'top']);
        this.sprite = this.world.create('overlay');
        this.view = new View(this.world, new Camera(1, 1));
        this.image = 0;
        this.top = {sprite: this.world.create('top'), image: 0};
        this.shown = false;
    }

    /** 有没有东西要盖上去。 */
    get active () {
        return this.shown || this.top.image > 0 || this.world.layers.get('panels').count > 0;
    }

    /** 摆一块面板。坐标以画面高度为 1，左上角起，y 向下，角度顺时针。 */
    place (sprite, x, y, angle, width, height, aspect) {
        this.view.camera.width = aspect;
        const {world} = this;
        world.set(this.sprite, SCALE_X, aspect);
        world.set(this.top.sprite, SCALE_X, aspect);
        world.set(sprite, X, x - aspect / 2);
        world.set(sprite, Y, 0.5 - y);
        world.set(sprite, ROTATION, -angle);
        world.set(sprite, SCALE_X, width);
        world.set(sprite, SCALE_Y, height);
    }

    set (canvas) {
        this.shown = Boolean(canvas);
        this._cover(this, canvas);
    }

    setTop (canvas) {
        this._cover(this.top, canvas);
    }

    /** 让 holder 的角色穿上这张画布，铺满画面。 */
    _cover (holder, canvas) {
        const {images} = this.stage;
        if (!canvas) {
            if (holder.image) images.destroy(holder.image);
            holder.image = 0;
            this.world.wear(holder.sprite, 0);
            return;
        }
        if (!holder.image) {
            holder.image = images.createSurface(canvas.width, canvas.height, {width: 1, height: 1, centerX: 0.5, centerY: 0.5});
            this.world.wear(holder.sprite, holder.image, true);
        }
        images.writeSurface(holder.image, canvas);
    }
}
