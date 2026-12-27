import {Table} from './Table';

/**
 * 图片一行 12 个浮点数。
 *   0  在图集页上的 x  y  宽  高（像素）
 *   4  页号  舞台上的宽  高（100% 大小）  1 = 最近邻采样
 *   8  旋转中心 x  y（舞台单位，左上角起）  法线贴图是哪张图片  0
 */
export const IMAGE_WIDTH = 12;
export const PAGE_SIZE = 2048;

/** 一页图集：按高度分行的货架，删掉的格子留给同样放得下的图片。 */
class Page {
    constructor () {
        this.shelves = [];
        this.bottom = 0;
        this.used = 0;
    }

    place (width, height) {
        let best = null;
        for (const shelf of this.shelves) {
            if (shelf.height < height || shelf.height > height * 1.5 + 8) continue;
            if (best && best.height <= shelf.height) continue;
            if (shelf.x + width <= PAGE_SIZE || shelf.holes.some(hole => hole.width >= width)) best = shelf;
        }
        if (!best) {
            if (this.bottom + height > PAGE_SIZE) return null;
            best = {y: this.bottom, height, x: 0, holes: []};
            this.shelves.push(best);
            this.bottom += height;
        }
        this.used++;
        const hole = best.holes.findIndex(h => h.width >= width);
        if (hole >= 0) {
            const [{x, width: room}] = best.holes.splice(hole, 1);
            if (room > width) best.holes.push({x: x + width, width: room - width});
            return {shelf: best, x, y: best.y, width};
        }
        const x = best.x;
        best.x += width;
        return {shelf: best, x, y: best.y, width};
    }

    release (spot) {
        if (--this.used === 0) {
            this.shelves.length = 0;
            this.bottom = 0;
            return;
        }
        spot.shelf.holes.push({x: spot.x, width: spot.width});
    }
}

/**
 * 所有图片放在同一个纹理数组里，所以穿什么造型都不影响合批：整个世界一次画完。
 * 0 号是空图片。
 */
export class Images {
    constructor () {
        this.backend = null; // 没连上显卡时照样能增删，连上那一刻再传
        this.table = new Table('f32', IMAGE_WIDTH);
        this.pages = [];
        this.surfaces = new Map();
        this.unsent = new Set(); // 换了内容、还没传给显卡的，画之前一起传
        this.inks = new Set(); // 画笔层的账：上面的图章还要用的图片不能放，见 Ink
        this.flush = () => {}; // 叫画笔层现在就把账上的画完
        this.doomed = new Set(); // 删掉了但这一帧还可能要画（图章）的，画完再放
        this.spots = [null];
        this.sources = [null]; // 换设备后要重传
        this.revisions = [0]; // 每张图片自己的版本，像素缓存靠它作废
        this.free = [];
        this.version = 0;
    }

    /**
     * @param {ImageBitmap|HTMLCanvasElement|OffscreenCanvas} source 像素。
     * @param {object} info {width, height, centerX, centerY, nearest}，舞台单位。
     */
    create (source, info) {
        const id = this.free.length > 0 ? this.free.pop() : this.spots.length;
        this.table.grow(id + 1);
        this.spots[id] = null;
        this.update(id, source, info);
        return id;
    }

    update (id, source, info) {
        const {width, height} = source;
        for (const ink of this.inks) {
            if (!ink.uses.has(id)) continue;
            this._keep(id);
            break;
        }
        const old = this.spots[id];
        const same = old && old.pixelWidth === width && old.pixelHeight === height;
        const spot = same ? old : this._place(width, height);
        if (old && !same) this.pages[old.page].release(old);
        this.spots[id] = spot;
        this.sources[id] = source;
        if (this.backend) this.backend.writeImage(spot.page, spot.x, spot.y, source);
        this.table.data.set([
            spot.x, spot.y, width, height,
            spot.page, info.width, info.height, info.nearest ? 1 : 0,
            info.centerX, info.centerY, info.normal || 0, 0
        ], id * IMAGE_WIDTH);
        this._changed(id);
    }

    /**
     * 一张能往里画的图：画笔层、场景画面、小地图。有自己的纹理，不进图集。
     * @param {number} width 像素宽。
     * @param {number} height 像素高。
     * @param {object} info 和 create 一样，外加 views（每次重画要画的画面）、raw（着色器不管边缘清不清楚，由显卡取最近的一格）。
     */
    createSurface (width, height, info) {
        const id = this.free.length > 0 ? this.free.pop() : this.spots.length;
        this.table.grow(id + 1);
        this.spots[id] = this.sources[id] = null;
        const surface = {id, width, height, views: info.views || [], nearest: Boolean(info.nearest), raw: Boolean(info.raw), fresh: true, drawn: '', revision: 0};
        this.surfaces.set(id, surface);
        if (this.backend) this.backend.makeSurface(id, width, height, surface.raw);
        this.table.data.set([
            0, 0, width, height, 0, info.width, info.height, info.nearest ? 1 : 0, info.centerX, info.centerY, info.normal || 0, 0
        ], id * IMAGE_WIDTH);
        this._changed(id);
        return id;
    }

    /** 把画布整张放进一张 surface（扩展自己画的画布、视频）。一帧里写多少次都只在画之前传一次。 */
    writeSurface (id, source) {
        const surface = this.surfaces.get(id);
        for (const ink of this.inks) {
            if (!this.backend || !ink.uses.has(id)) continue;
            // 盖下的图章用着原来的内容：先画下来
            this.flush(ink);
            ink.forget(id);
        }
        if (surface.width !== source.width || surface.height !== source.height) {
            surface.width = source.width;
            surface.height = source.height;
            if (this.backend) this.backend.makeSurface(id, source.width, source.height, surface.raw);
            this.table.data[id * IMAGE_WIDTH + 2] = source.width;
            this.table.data[id * IMAGE_WIDTH + 3] = source.height;
        }
        this.sources[id] = source;
        this.unsent.add(id);
        this._changed(id);
    }

    /** 把攒着没传的传给显卡，画之前叫。给了 id 就只传那一张。 */
    send (id = 0) {
        if (!this.backend || this.unsent.size === 0) return;
        for (const one of id ? [id] : [...this.unsent]) {
            if (this.unsent.delete(one)) this.backend.writeSurface(one, this.sources[one]);
        }
    }

    /** 给一张图片配上（或摘掉）法线贴图。法线贴图要在图集里。 */
    setNormal (id, normal) {
        this.table.data[id * IMAGE_WIDTH + 10] = normal;
        this._changed(id);
    }

    setCenter (id, x, y) {
        this.table.data[id * IMAGE_WIDTH + 8] = x;
        this.table.data[id * IMAGE_WIDTH + 9] = y;
        this._changed(id);
    }

    /** 不要这张图了。真正释放在这一帧画完之后：已经盖下的图章还指着它。 */
    destroy (id) {
        if (id) this.doomed.add(id);
    }

    get bytes () {
        let pixels = this.pages.length * PAGE_SIZE * PAGE_SIZE;
        for (const {width, height} of this.surfaces.values()) pixels += width * height;
        return pixels * 4;
    }

    /** 一帧画完时由 Engine 调用。图章还要用的先留着。 */
    sweep () {
        for (const ink of this.inks) ink.spare = 0;
        for (const id of this.doomed) {
            let wanted = false;
            for (const ink of this.inks) {
                if (!ink.uses.has(id)) continue;
                wanted = true;
                ink.spare += this.table.data[id * IMAGE_WIDTH + 2] * this.table.data[id * IMAGE_WIDTH + 3];
            }
            if (wanted) continue;
            this.doomed.delete(id);
            this._release(id);
        }
    }

    /** 图片要换内容了，盖下的图章还要用原来的：原来的挪到新编号上，图章跟过去。 */
    _keep (id) {
        const kept = this.free.length > 0 ? this.free.pop() : this.spots.length;
        this.table.grow(kept + 1);
        const {data} = this.table;
        data.copyWithin(kept * IMAGE_WIDTH, id * IMAGE_WIDTH, (id + 1) * IMAGE_WIDTH);
        this.table.touch(kept);
        this.spots[kept] = this.spots[id];
        this.sources[kept] = this.sources[id];
        this.revisions[kept] = this.revisions[id];
        this.spots[id] = null;
        for (const ink of this.inks) ink.follow(id, kept);
        this.doomed.add(kept);
    }

    _release (id) {
        const spot = this.spots[id];
        const surface = this.surfaces.get(id);
        if (!spot && !surface) return;
        if (surface) {
            this.surfaces.delete(id);
            this.unsent.delete(id);
            if (this.backend) this.backend.dropSurface(id);
        } else this.pages[spot.page].release(spot);
        this.spots[id] = this.sources[id] = null;
        this.table.data.fill(0, id * IMAGE_WIDTH, (id + 1) * IMAGE_WIDTH);
        this._changed(id);
        this.free.push(id);
    }

    /** 连上（或换了）显卡：图片全部传一遍，位置不变。null 是断开了。 */
    attach (backend) {
        this.backend = backend;
        if (!backend) return;
        backend.reservePages(this.pages.length);
        this.spots.forEach((spot, id) => {
            if (spot) backend.writeImage(spot.page, spot.x, spot.y, this.sources[id]);
        });
        for (const surface of this.surfaces.values()) {
            backend.makeSurface(surface.id, surface.width, surface.height, surface.raw);
            surface.fresh = true;
            surface.drawn = '';
            const source = this.sources[surface.id];
            if (!source) continue;
            backend.writeSurface(surface.id, source, surface.width, surface.height);
            surface.fresh = false;
        }
        this.unsent.clear();
        for (const ink of this.inks) ink.restart();
    }

    _changed (id) {
        this.table.touch(id);
        this.revisions[id] = ++this.version;
    }

    _place (width, height) {
        if (width > PAGE_SIZE || height > PAGE_SIZE) {
            throw new RangeError(`图片 ${width}×${height} 超过图集页，要先缩小或切块`);
        }
        for (let page = 0; page <= this.pages.length; page++) {
            if (page === this.pages.length) {
                this.pages.push(new Page());
                if (this.backend) this.backend.reservePages(this.pages.length);
            }
            const spot = this.pages[page].place(width, height);
            if (spot) return Object.assign(spot, {page, pixelWidth: width, pixelHeight: height});
        }
        return null;
    }
}
