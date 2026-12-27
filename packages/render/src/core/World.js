import {Table} from './Table';
import {Order} from './Order';
import {Ground} from './Ground';

/**
 * 角色一行 20 个浮点数，显卡直接读它算顶点，CPU 上不存在矩阵。
 *   0  x  y  旋转（弧度，逆时针）  离地高度
 *   4  横向缩放  纵向缩放  旋转中心偏移 x  y
 *   8  不透明度  颜色  亮度  饱和度
 *  12  鱼眼  漩涡  像素化  马赛克
 *  16  明度  蒙版图片  给着色器看的编号  给着色器看的层序
 */
export const X = 0;
export const Y = 1;
export const ROTATION = 2;
export const ELEVATION = 3;
export const SCALE_X = 4;
export const SCALE_Y = 5;
export const PIVOT_X = 6;
export const PIVOT_Y = 7;
export const OPACITY = 8;
export const HUE = 9;
export const BRIGHTNESS = 10;
export const SATURATION = 11;
export const FISHEYE = 12;
export const WHIRL = 13;
export const PIXELATE = 14;
export const MOSAIC = 15;
export const LIGHTNESS = 16;
/** 只留下这张图片不透明的部分，0 是不裁。蒙版要在图集里。 */
export const MASK_IMAGE = 17;
export const TAG = 18;
export const RANK = 19;
export const SPRITE_WIDTH = 20;

/** 每个角色另有一行 4 个整数：图片、标志位、材质、可见层掩码。 */
export const IMAGE = 0;
export const FLAGS = 1;
export const MATERIAL = 2;
export const MASK = 3;
export const LINK_WIDTH = 4;

export const VISIBLE = 1;
/** 有任何颜色或形变特效。没有的角色在片元里一步跳过整段特效。 */
export const EFFECTS = 2;
/** 固定在屏幕上：不跟镜头走，血条、按钮用。 */
export const PINNED = 8;
/** 网格的顶点已经是世界坐标，不再按角色的位置、方向、大小摆：软体、绳子。 */
export const FREE = 16;
/** 网格的贴图首尾相接地重复。 */
export const REPEAT = 32;
/** 造型横着、竖着一直重复到画面外：视差背景。 */
export const LOOP_X = 64;
export const LOOP_Y = 128;
/** 标志位的第 8 到 12 位是跟随层的编号，0 是跟着世界走。 */
const DEPTH_SHIFT = 8;
export const MAX_DEPTHS = 32;
/** 可见层掩码：最高一位留给盖在所有画面上面的那一层，见 stage/Frames。 */
export const ON_SCREEN = 0x80000000;
export const EVERY_VIEW = 0x7fffffff;

const DEFAULTS = new Float32Array(SPRITE_WIDTH);
DEFAULTS.set([1, 1], SCALE_X);
DEFAULTS.set([1, 0, 0, 1], OPACITY);
DEFAULTS.set([1, 0, 0, 1], FISHEYE);

/**
 * 一个世界：一批角色和它们的次序。场景就是世界，后台场景、小地图、画中画都只是
 * 「另一个镜头看另一个世界」，不需要单独的离屏机制。
 */
export class World {
    /** @param {Array<string>} layers 图层组，从后到前。 */
    constructor (layers) {
        this.sprites = new Table('f32', SPRITE_WIDTH);
        this.links = new Table('u32', LINK_WIDTH);
        this.layers = new Map(layers.map(name => [name, new Order()]));
        this.home = [null]; // 角色编号 → 所在的图层组
        this.free = [];
        this.solo = new Set(); // 穿着独立纹理（画布、场景画面）的角色，不能和别人合批
        this.parts = new Map(); // 角色编号 → 它的网格 [{mesh, image, first, count, blend}]（image 不给就用角色穿着的那张） 和粒子团 [{cloud, look, image, blend}]，按画的先后
        this.materials = new Map(); // 角色编号 → 作者写的着色器，见 Material
        this.mixes = new Map(); // 角色编号 → {clip: 只画这一片 [左, 下, 右, 上]，世界坐标, blend: 怎么混合}
        this.shapes = new Map(); // 角色编号 → 自己回答「碰到」的东西，见 Query
        // 镜头斜着看时才用得上的，见 Staging。没写的都是一张立着的图
        this.postures = new Map(); // 角色编号 → {lie: 贴着地面, of: 跟着谁的脚下, height, mirror: 地图层的高度和倒影}
        this.solids = new Map(); // 角色编号 → Solid
        this.ground = new Ground();
        this.planner = null; // 接管某一层的次序（按行遮挡的地图），见 plan
        this.lighting = null; // 见 Lighting
        // 跟随层：镜头走多少、放大多少，这一层跟几成 {moveX, moveY, lens, driftX, driftY}。0 号是世界本身
        this.depths = [null];
        this.watcher = null; // 有空间查询时是它的网格，角色一动就告诉它
        this.version = 0; // 任何改动都加一，画面不变时整帧可以跳过
    }

    create (layer) {
        const id = this.free.length > 0 ? this.free.pop() : this.home.length;
        this.sprites.grow(id + 1);
        this.links.grow(id + 1);
        this.sprites.data.set(DEFAULTS, id * SPRITE_WIDTH);
        this.links.data.set([0, VISIBLE, 0, EVERY_VIEW], id * LINK_WIDTH);
        const order = this.layers.get(layer);
        this.home[id] = order;
        order.reserve(id);
        order.pushFront(id);
        this._changed(this.sprites, id);
        this._changed(this.links, id);
        return id;
    }

    destroy (id) {
        this.home[id].remove(id);
        this.home[id] = null;
        this.solo.delete(id);
        this.parts.delete(id);
        this.materials.delete(id);
        this.mixes.delete(id);
        this.shapes.delete(id);
        this.postures.delete(id);
        this.solids.delete(id);
        this.links.data[id * LINK_WIDTH + FLAGS] = 0;
        this._changed(this.links, id);
        this.free.push(id);
    }

    get (id, field) {
        return this.sprites.data[id * SPRITE_WIDTH + field];
    }

    set (id, field, value) {
        const {data} = this.sprites;
        const at = id * SPRITE_WIDTH + field;
        if (data[at] === Math.fround(value)) return;
        data[at] = value;
        if (field >= HUE && field < TAG) this._refreshEffects(id);
        this._changed(this.sprites, id);
    }

    /** 走一步是最热的调用，单独留一条不经过字段判断的路。 */
    move (id, x, y) {
        const {data} = this.sprites;
        const at = id * SPRITE_WIDTH;
        data[at] = x;
        data[at + 1] = y;
        this._changed(this.sprites, id);
    }

    /** 一批角色各走到 xs[i], ys[i]。 */
    moveRows (rows, xs, ys) {
        const {sprites, watcher} = this;
        const {data} = sprites;
        for (let i = 0; i < rows.length; i++) {
            const at = rows[i] * SPRITE_WIDTH;
            data[at] = xs[i];
            data[at + 1] = ys[i];
            sprites.touch(rows[i]);
        }
        if (watcher !== null) for (let i = 0; i < rows.length; i++) watcher.note(rows[i]);
        this.version++;
    }

    /** 换图片。solo：这张图有自己的纹理，不在图集里。 */
    wear (id, image, solo = false) {
        this.link(id, IMAGE, image);
        if (solo) this.solo.add(id);
        else this.solo.delete(id);
    }

    /** 只画 clip 里的部分，用 blend 混合；都不要就是平常的样子。 */
    mix (id, clip, blend) {
        if (clip || blend) this.mixes.set(id, {clip, blend});
        else if (!this.mixes.delete(id)) return;
        this.version++;
    }

    /** 照 other 世界里的 source 新建一个一模一样的。 */
    copy (layer, other, source) {
        const id = this.create(layer);
        const sprite = source * SPRITE_WIDTH;
        const link = source * LINK_WIDTH;
        this.sprites.data.set(other.sprites.data.subarray(sprite, sprite + SPRITE_WIDTH), id * SPRITE_WIDTH);
        this.links.data.set(other.links.data.subarray(link, link + LINK_WIDTH), id * LINK_WIDTH);
        if (other.solo.has(source)) this.solo.add(id);
        this._changed(this.sprites, id);
        return id;
    }

    /** 换图层组的次序，没有的补上。 */
    arrange (layers) {
        const old = this.layers;
        this.layers = new Map(layers.map(name => [name, old.get(name) || new Order()]));
        this.version++;
    }

    /** 从后到前的角色编号。 */
    inOrder () {
        const ids = [];
        for (const {list, head, tail} of this.layers.values()) {
            for (let i = head; i < tail; i++) if (list[i]) ids.push(list[i]);
        }
        return ids;
    }

    /** 给角色换一组网格，null 是不要了。 */
    dress (id, parts) {
        if (parts) this.parts.set(id, parts);
        else this.parts.delete(id);
        this._changed(this.links, id);
    }

    /**
     * 这一层怎么画。平常就是按次序从头到尾，分成几段：连着的普通角色一段画完，
     * 独立纹理的、带网格的各自一段。
     * @param {string} name 图层组。
     * @returns {{order: Order, runs: Array<{from: number, count: number, solo: number, parts: ?Array}>}}
     */
    plan (name) {
        const order = this.layers.get(name);
        const planned = this.planner && this.planner(name, order);
        if (planned) return planned;
        const breaks = new Set();
        for (const special of [this.solo, this.parts.keys(), this.materials.keys(), this.mixes.keys()]) {
            for (const id of special) if (this.home[id] === order && this.isVisible(id)) breaks.add(order.slot[id]);
        }
        const runs = [];
        const plain = (from, to) => {
            if (to > from) runs.push({from, count: to - from, solo: 0, parts: null});
        };
        let from = order.head;
        for (const at of [...breaks].sort((a, b) => a - b)) {
            plain(from, at);
            this.extend(runs, this.runOf(order.list[at], at));
            from = at + 1;
        }
        plain(from, order.tail);
        return {order, runs};
    }

    runOf (id, at) {
        const parts = this.parts.get(id) || null;
        return {from: at, count: 1, solo: !parts && this.solo.has(id) ? this.imageOf(id) : 0, parts, worn: this.imageOf(id), material: this.materials.get(id) || null, mix: this.mixes.get(id) || null, id};
    }

    /** 挨着的、着色器和参数、混合方式都一样的角色并成一段。 */
    extend (runs, run) {
        const last = runs[runs.length - 1];
        const joins = last && (last.material || last.mix) && !last.parts && !run.parts && !last.solo && !run.solo &&
            last.from + last.count === run.from && (last.material ? Boolean(run.material) && last.material.matches(run.material) : !run.material) &&
            this._mixesAlike(last, run);
        if (joins) last.count++;
        else runs.push(run);
    }

    _mixesAlike ({mix: a, id: one}, {mix: b, id: other}) {
        if (!a || !b) return a === b;
        if (a.blend !== b.blend || Boolean(a.clip) !== Boolean(b.clip)) return false;
        // 裁剪框按镜头换算，跟不跟镜头走也要一样
        return !a.clip || (a.clip.every((n, i) => n === b.clip[i]) && this.isPinned(one) === this.isPinned(other) && this.depthOf(one) === this.depthOf(other));
    }

    link (id, field, value) {
        const at = id * LINK_WIDTH + field;
        if (this.links.data[at] === value >>> 0) return;
        this.links.data[at] = value;
        this._changed(this.links, id);
    }

    imageOf (id) {
        return this.links.data[id * LINK_WIDTH + IMAGE];
    }

    show (id, on) {
        const flags = this.links.data[id * LINK_WIDTH + FLAGS];
        this.link(id, FLAGS, on ? flags | VISIBLE : flags & ~VISIBLE);
    }

    /** 放进第几个跟随层。 */
    sink (id, depth) {
        const flags = this.links.data[id * LINK_WIDTH + FLAGS];
        this.link(id, FLAGS, (flags & ~((MAX_DEPTHS - 1) << DEPTH_SHIFT)) | (depth << DEPTH_SHIFT));
    }

    depthOf (id) {
        return this.depths[(this.links.data[id * LINK_WIDTH + FLAGS] >>> DEPTH_SHIFT) & (MAX_DEPTHS - 1)] || null;
    }

    pin (id, on) {
        this.mark(id, PINNED, on);
    }

    mark (id, flag, on) {
        const flags = this.links.data[id * LINK_WIDTH + FLAGS];
        this.link(id, FLAGS, on ? flags | flag : flags & ~flag);
    }

    isVisible (id) {
        return (this.links.data[id * LINK_WIDTH + FLAGS] & VISIBLE) !== 0;
    }

    /** 这个可见层掩码的画面看不看得见它。 */
    seenBy (id, mask) {
        return (this.links.data[id * LINK_WIDTH + MASK] & mask) !== 0;
    }

    isPinned (id) {
        return (this.links.data[id * LINK_WIDTH + FLAGS] & PINNED) !== 0;
    }

    /** 次序变了要调用：Order 自己不知道属于哪个世界。 */
    reorder (id, change) {
        change(this.home[id]);
        this.version++;
    }

    get count () {
        let n = 0;
        for (const order of this.layers.values()) n += order.count;
        return n;
    }

    _refreshEffects (id) {
        const {data} = this.sprites;
        const at = id * SPRITE_WIDTH;
        let used = false;
        for (let k = HUE; k < TAG; k++) used = used || data[at + k] !== DEFAULTS[k];
        const flags = this.links.data[id * LINK_WIDTH + FLAGS];
        this.link(id, FLAGS, used ? flags | EFFECTS : flags & ~EFFECTS);
    }

    _changed (table, id) {
        table.touch(id);
        if (this.watcher !== null) this.watcher.note(id);
        this.version++;
    }
}
