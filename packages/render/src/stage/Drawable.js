import {EVERY_VIEW, FREE, LOOP_X, LOOP_Y, MASK, ON_SCREEN, REPEAT, TAG, X, Y, ROTATION, ELEVATION, SCALE_X, SCALE_Y, PIVOT_X, PIVOT_Y} from '../core/World';
import {EFFECTS} from './effects';

/** 舞台上的一个可画对象：角色表里的一行，加上它穿着哪个造型。样子全在表里，这里不另存一份。 */
export class Drawable {
    constructor (stage, id, world, group) {
        this.stage = stage;
        this.id = id;
        this.world = world;
        this.group = group;
        this.row = world.create(group);
        world.owners[this.row] = this;
        world.set(this.row, TAG, id + 1);
        this.skin = null;
        this.shown = null; // 新造型还没转好时，画面上仍是它
        this.followers = null; // 跟着它走的（地图的其余各层）
        this.leader = null;
        this.shifted = false;
        this.parts = null; // 自己带的网格和粒子团，见 World.parts
        this.shape = null; // 自己回答「碰到」，见 Query
        this.free = this.repeat = this.layered = false;
        this.receive = 1; // 地图层自己的受光比例
        this.seen = EVERY_VIEW; // 哪几个画面看得见，一位一个
        this.posture = null; // 镜头斜着看时怎么摆，见 Stage.setDrawablePosture
        this.depth = null; // 跟着镜头走几成，见 Stage.setDrawableDepth
        this.clip = null; // 只画这一片 [左, 下, 右, 上]，世界坐标
        this.blend = null; // 怎么混合，见 backend/blends
    }

    /** 裁剪框和混合方式变了。 */
    mix () {
        this.world.mix(this.row, this.clip, this.blend);
        this._follow(d => Object.assign(d, {clip: this.clip, blend: this.blend}).mix());
    }

    settle () {
        const {world, row, posture} = this;
        if (posture) world.postures.set(row, posture);
        else world.postures.delete(row);
        world.version++;
        this.stage.dirty = true;
    }

    sink () {
        const {depth, world, row, stage} = this;
        const above = Boolean(depth && depth.screen);
        if (above) stage.frames.fixed.add(this);
        else stage.frames.fixed.delete(this);
        world.link(row, MASK, above ? ON_SCREEN : this.seen);
        world.sink(row, depth ? stage.depthIn(world, depth) : 0);
        world.mark(row, LOOP_X, Boolean(depth && depth.loopX));
        world.mark(row, LOOP_Y, Boolean(depth && depth.loopY));
        if (this.followers !== null) {
            for (const follower of this.followers) {
                follower.depth = depth && {...depth, loopX: false, loopY: false};
                follower.sink();
            }
        }
    }

    get visible () {
        return this.world.isVisible(this.row);
    }

    get x () {
        return this.world.get(this.row, X);
    }

    get y () {
        return this.world.get(this.row, Y);
    }

    wear (skin) {
        if (skin === this.skin) return;
        const {skin: old, shown} = this;
        this.skin = skin;
        if (skin) skin.wearers.add(this);
        if (old && old !== shown) old.wearers.delete(this);
        this.refresh();
    }

    /** 大小、造型内容或画布变了：重新挑一张清晰度合适的图。 */
    refresh () {
        const {skin, shown, world, row} = this;
        const scale = Math.max(Math.abs(world.get(row, SCALE_X)), Math.abs(world.get(row, SCALE_Y))) * this.stage.density;
        let from = skin;
        let image = skin ? skin.imageFor(scale) : 0;
        if (!image && skin && skin.pending && shown && shown !== skin) {
            image = shown.imageFor(scale);
            from = shown;
        }
        if (shown && shown !== from && shown !== skin) shown.wearers.delete(this);
        this.shown = from;
        world.wear(row, image, image !== 0 && from.isSolo(image));
        this._reshape();
        // 造型自己分了层；扩展给它挂了网格时以扩展的为准
        const layers = from && from.layersFor && !this.parts ? from.layersFor(scale) : null;
        if (layers || this.layered) world.dress(row, layers);
        this.layered = Boolean(layers);
        this.stage.dirty = true;
    }

    _reshape () {
        const {world, row, skin} = this;
        const shape = this.shape || (skin && skin.shape);
        if (shape) world.shapes.set(row, shape);
        else if (world.shapes.delete(row) && !this.parts) world.dress(row, null);
    }

    /** 造型被删了。 */
    lose (skin) {
        if (this.skin === skin) this.skin = null;
        if (this.shown === skin) this.shown = null;
        this.refresh();
    }

    /**
     * 不画造型，改画这些网格和粒子团；null 是换回造型。
     * @param {?Array} parts 见 World.parts。
     * @param {object} [options] {free: 顶点是世界坐标, repeat: 贴图重复, shape: 自己回答碰撞}。
     */
    dress (parts, {free = false, repeat = false, shape = null} = {}) {
        this.parts = parts;
        this.shape = shape;
        this.free = free;
        this.repeat = repeat;
        const {world, row} = this;
        world.dress(row, parts);
        world.mark(row, FREE, free);
        world.mark(row, REPEAT, repeat);
        this._reshape();
        if (world.watcher) world.watcher.note(row);
        this.stage.dirty = true;
    }

    move (x, y) {
        this.world.move(this.row, x, y);
        this._follow(d => d.move(x, y));
    }

    turn (direction) {
        this.world.set(this.row, ROTATION, (90 - direction) * Math.PI / 180);
        this._follow(d => d.turn(direction));
    }

    /** 百分数。 */
    resize (x, y) {
        const {world, row} = this;
        if (world.get(row, SCALE_X) !== Math.fround(x / 100) || world.get(row, SCALE_Y) !== Math.fround(y / 100)) {
            world.set(row, SCALE_X, x / 100);
            world.set(row, SCALE_Y, y / 100);
            this.refresh();
        }
        this._follow(d => d.resize(x, y));
    }

    pivot (x, y) {
        this.world.set(this.row, PIVOT_X, x);
        this.world.set(this.row, PIVOT_Y, y);
        this._follow(d => d.pivot(x, y));
    }

    lift (height) {
        this.world.set(this.row, ELEVATION, height);
        this._follow(d => d.lift(height));
    }

    show (on) {
        this.world.show(this.row, on);
        this._follow(d => d.show(on));
    }

    effect (name, value) {
        const effect = EFFECTS[name];
        if (!effect) return;
        this.world.set(this.row, effect[0], effect[1](value));
        this._follow(d => d.effect(name, value));
    }

    /** 搬去另一个世界（场景切到后台、被别的角色当画面看），样子原样带走。 */
    transfer (world) {
        const {world: old, row} = this;
        if (world === old) return;
        const next = world.copy(this.group, old, row);
        if (old.materials.has(row)) world.materials.set(next, old.materials.get(row));
        world.mix(next, this.clip, this.blend);
        old.owners[row] = null;
        old.destroy(row);
        this.world = world;
        this.row = next;
        this.stage.placements++;
        world.owners[next] = this;
        if (this.parts) world.dress(next, this.parts);
        if (this.depth) this.sink();
        if (this.posture) this.settle();
        this.refresh();
    }

    dispose () {
        this.stage.frames.fixed.delete(this);
        this.stage.solids.set(this, null);
        this.stage.materials.forget(this);
        this.stage.placements++;
        this.stage.tilemap.unfollow(this.id);
        if (this.followers) for (const follower of this.followers) follower.leader = null;
        for (const skin of [this.skin, this.shown]) if (skin) skin.wearers.delete(this);
        this.world.owners[this.row] = null;
        this.world.destroy(this.row);
        this.skin = this.shown = null;
    }

    _follow (change) {
        if (this.followers !== null) this.followers.forEach(change);
        this.stage.dirty = true;
    }
}
