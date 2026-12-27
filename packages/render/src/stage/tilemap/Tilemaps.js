import {Order} from '../../core/Order';
import {Mesh, packColor} from '../../core/Mesh';
import {X, Y, SPRITE_WIDTH} from '../../core/World';
import {TileAtlas} from './TileAtlas';
import {TileSkin} from './TileSkin';
import {Terrain} from './Terrain';

/** 舞台上的地图：每帧把看得见的块交给引擎，按行遮挡的层和角色穿插着排。 */
export class Tilemaps {
    constructor (stage) {
        this.stage = stage;
        this.skins = new Set();
        this.clock = null; // VM 给的作品时钟，暂停时不走
        this.time = 0;
        this.fogs = new Map();
        this.terrain = new Terrain(stage);
    }

    createAtlas () {
        return new TileAtlas(this.stage);
    }

    destroyAtlas (atlas) {
        atlas.dispose();
        this.stage.dirty = true;
    }

    createSkin (source) {
        const skin = this.stage.addSkin(TileSkin);
        this.skins.add(skin);
        if (source) skin.setSource(source);
        return skin.id;
    }

    getSkin (id) {
        const skin = this.stage.skins[id];
        return skin && skin.isTilemap ? skin : null;
    }

    /** 让 follower 跟着 leader 走：地图的第二层起各有自己的 drawable，但和角色是一体的。 */
    follow (followerId, leaderId) {
        const {drawables} = this.stage;
        const follower = drawables[followerId];
        const leader = drawables[leaderId];
        if (!follower || !leader || follower === leader) return;
        this.unfollow(followerId);
        leader.followers = [...(leader.followers || []), follower];
        follower.leader = leader;
        this.stage.placements++;
        const from = leader.row * SPRITE_WIDTH;
        for (let field = 0; field < SPRITE_WIDTH; field++) follower.world.set(follower.row, field, leader.world.sprites.data[from + field]);
        follower.show(leader.visible);
        follower.refresh();
    }

    unfollow (id) {
        const follower = this.stage.drawables[id];
        if (!follower || !follower.leader) return;
        const rest = follower.leader.followers.filter(other => other !== follower);
        follower.leader.followers = rest.length > 0 ? rest : null;
        follower.leader = null;
    }

    /** 画之前：给每个穿着地图层的角色配好网格。 */
    update () {
        if (this.skins.size === 0) return;
        this.time = this.clock ? this.clock() : performance.now();
        const sorted = new Set();
        const layers = new Map();
        for (const skin of this.skins) {
            for (const drawable of skin.wearers) {
                const {world, row} = drawable;
                const {source} = skin;
                if (source && !world.postures.has(row)) drawable.posture = {lie: true, height: 0, mirror: 0};
                if (source && (!world.postures.has(row) || drawable.posture.height !== (source.height || 0) || drawable.posture.mirror !== (source.reflect || 0))) {
                    Object.assign(drawable.posture, {height: source.height || 0, mirror: source.reflect || 0});
                    drawable.settle();
                }
                if (!source || !source.visible || !drawable.visible) {
                    world.dress(row, []);
                    continue;
                }
                if (source.fog) {
                    world.dress(row, this._fog(skin));
                    continue;
                }
                if (!layers.has(world)) layers.set(world, []);
                layers.get(world).push({source, drawable});
                this._parallax(drawable, source.parallax);
                skin.material = world.materials.get(row) || null;
                if (skin.material) skin.material.place = [...source.origin, source.tileWidth, source.tileHeight];
                const receive = typeof source.receive === 'number' ? source.receive : 1;
                if (drawable.receive !== receive) {
                    drawable.receive = receive;
                    this.stage.lighting.dress(drawable.id);
                }
                skin.relief = this._relief(drawable, source);
                const items = skin.visible(this._viewOn(drawable), this.time);
                skin.items = items;
                this._dress(world, row, skin.parts(items));
                if (source.sort === 'row') sorted.add(world);
            }
        }
        for (const world of this.stage.allWorlds()) {
            world.planner = sorted.has(world) ? (name, order) => this._planRows(world, name, order) : null;
            if (sorted.has(world)) world.version++;
        }
        this.terrain.update(layers);
    }

    /** 受光时瓦片要多带的东西：每个图块集的法线贴图（图片编号），或者 null 表示平着受光就行。 */
    _relief ({id}, {atlases}) {
        const {lighting, skins} = this.stage;
        if (!lighting.enabled) return null;
        const own = lighting.given.get(id);
        const flat = own && own.surface === 'flat';
        const normals = atlases.map(atlas => {
            const skin = atlas && !flat && skins[atlas.skinId];
            return (skin && skin.normal) || 0;
        });
        const wanted = (own && own.surface === 'bevel') || normals.some(Boolean) || atlases.some(atlas => atlas && atlas.stands);
        return wanted ? normals : null;
    }

    _dress (world, row, parts) {
        const old = world.parts.get(row);
        const same = old && old.length === parts.length && old.every((part, i) => part.mesh === parts[i].mesh &&
            part.image === parts[i].image && part.first === parts[i].first && part.count === parts[i].count);
        if (!same) world.dress(row, parts);
    }

    /** 视差：这一层挪多少是角色挪的几成。 */
    _parallax (drawable, parallax) {
        const {leader, world, row} = drawable;
        const from = leader || drawable;
        if (!parallax || (parallax[0] === 1 && parallax[1] === 1)) {
            if (!drawable.shifted) return;
            drawable.shifted = false;
            world.move(row, from.x, from.y);
            return;
        }
        // 只有跟随层能偏：本体的位置就是角色的位置
        if (!leader) return;
        drawable.shifted = true;
        const x = Math.fround(from.x * parallax[0]);
        const y = Math.fround(from.y * parallax[1]);
        if (world.get(row, X) !== x || world.get(row, Y) !== y) world.move(row, x, y);
    }

    /** 画面盖住地图的哪一块（地图坐标，y 向下）。后台场景可能被任意镜头看，整张都算看得见。 */
    _viewOn ({world, row}) {
        const {stage} = this;
        const [width, height] = stage.getNativeSize();
        if (world !== stage.world || stage.scenes.size > 0) return [-Infinity, -Infinity, Infinity, Infinity];
        const box = [Infinity, Infinity, -Infinity, -Infinity];
        const origin = this._originOf(world, row);
        for (const [wx, wy] of stage.corners(world, row)) {
            const [x, y] = world.query.toLocal(row, wx, wy);
            box[0] = Math.min(box[0], x + origin[0]);
            box[1] = Math.min(box[1], origin[1] - y);
            box[2] = Math.max(box[2], x + origin[0]);
            box[3] = Math.max(box[3], origin[1] - y);
        }
        // 震屏会露出边上一点
        const pad = Math.max(width, height) / 16;
        return Number.isFinite(box[0] + box[3]) ? [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad] :
            [-Infinity, -Infinity, Infinity, Infinity];
    }

    _originOf (world, row) {
        return world.owners[row].skin.source.origin;
    }

    /** 按行遮挡：这一层和排在它前面的角色按脚底穿插，站在树南边的挡住树干，走到北边被树冠挡住。 */
    _planRows (world, name, order) {
        const rowSorted = id => {
            const drawable = world.owners[id];
            const skin = drawable && drawable.skin;
            return skin && skin.isTilemap && skin.source && !skin.source.fog && skin.source.visible && world.isVisible(id) ? skin : null;
        };
        const ids = [];
        for (let i = order.head; i < order.tail; i++) if (order.list[i]) ids.push(order.list[i]);
        const sequence = []; // [角色, 网格段或 null]
        for (let i = 0; i < ids.length; i++) {
            const skin = rowSorted(ids[i]);
            if (!skin || skin.source.sort !== 'row') {
                sequence.push([ids[i], world.parts.get(ids[i]) || null]);
                continue;
            }
            let end = i + 1;
            while (end < ids.length && !rowSorted(ids[end])) end++;
            const actors = ids.slice(i + 1, end).map((id, at) => ({id, at, band: this._bandOf(world, id, ids[i], skin)}));
            actors.sort((a, b) => a.band - b.band || a.at - b.at);
            let from = -Infinity;
            for (const {id, band} of actors) {
                if (band > from) {
                    sequence.push([ids[i], skin.parts(skin.items || [], from, band)]);
                    from = band;
                }
                sequence.push([id, world.parts.get(id) || null]);
            }
            if (from < Infinity) sequence.push([ids[i], skin.parts(skin.items || [], from, Infinity)]);
            i = end - 1;
        }
        return this._planOf(world, name, sequence);
    }

    _planOf (world, name, sequence) {
        const plans = world.rowPlans || (world.rowPlans = new Map());
        let order = plans.get(name);
        if (!order || order.list.length < sequence.length) {
            order = new Order(Math.max(1024, sequence.length * 2));
            plans.set(name, order);
        }
        order.head = 0;
        order.tail = order.count = sequence.length;
        const runs = [];
        sequence.forEach(([id, parts], at) => {
            order.list[at] = id;
            const last = runs[runs.length - 1];
            if (parts) runs.push({from: at, count: 1, solo: 0, parts, worn: world.imageOf(id), material: world.materials.get(id) || null, mix: world.mixes.get(id) || null, id});
            else if (world.solo.has(id) || world.materials.has(id) || world.mixes.has(id)) world.extend(runs, world.runOf(id, at));
            else if (last && !last.parts && !last.solo && !last.material && !last.mix) last.count++;
            else runs.push({from: at, count: 1, solo: 0, parts: null});
        });
        order.dirtyFrom = 0;
        order.dirtyTo = sequence.length;
        return {order, runs};
    }

    _bandOf (world, id, mapId, skin) {
        const drawable = world.owners[id];
        const box = new Float64Array(4);
        // 看不见的、没有脚的（对话气泡）排在最后，照原来的先后
        if (!world.isVisible(id) || (drawable && drawable.skin && drawable.skin.isBubble) || !world.query.bounds(id, box)) return Infinity;
        const [, y] = world.query.toLocal(mapId, (box[0] + box[2]) / 2, box[1]);
        return skin.bandAbove(skin.source.origin[1] - y);
    }

    /** 迷雾：盖在地图上的一张图，每格一个像素，去过的地方透明。 */
    _fog (skin) {
        const {fog, tint, opacity, iso, tileWidth, tileHeight} = skin.source;
        if (!(fog.cols > 0 && fog.rows > 0)) return [];
        let item = this.fogs.get(fog);
        if (!item) {
            item = {mesh: new Mesh(), image: 0, version: -1, look: ''};
            this.fogs.set(fog, item);
        }
        if (item.version !== fog.version) {
            const picture = new ImageData(fog.cols, fog.rows);
            for (let i = 0; i < fog.cols * fog.rows; i++) picture.data.fill(255, i * 4, i * 4 + 3)[i * 4 + 3] = 255 - fog.data[i];
            const canvas = new OffscreenCanvas(fog.cols, fog.rows);
            canvas.getContext('2d').putImageData(picture, 0, 0);
            const {images} = this.stage;
            if (!item.image) item.image = images.createSurface(fog.cols, fog.rows, {width: fog.cols, height: fog.rows, centerX: 0, centerY: 0});
            images.writeSurface(item.image, canvas);
            item.version = fog.version;
        }
        const plain = !tint || (tint[0] === 1 && tint[1] === 1 && tint[2] === 1);
        const color = packColor(...(plain ? [0, 0, 0] : tint), opacity);
        const look = [skin.rect, color, tileWidth, tileHeight].join();
        if (item.look !== look) {
            item.look = look;
            const [ox, oy] = skin.source.origin;
            const [left, top, width, height] = skin.rect;
            item.mesh.reserve(4);
            item.mesh.begin();
            for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
                const x = iso ? (u * fog.cols - v * fog.rows) * tileWidth / 2 : left + u * width;
                const y = iso ? (u * fog.cols + v * fog.rows) * tileHeight / 2 : top + v * height;
                item.mesh.vertex(x - ox, oy - y, u, v, color);
            }
            item.mesh.end();
        }
        return [{mesh: item.mesh, image: item.image, first: 0, count: 6}];
    }
}
