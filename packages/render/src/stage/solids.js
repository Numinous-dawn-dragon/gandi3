import {Solid, WRAP} from '../core/Solid';
import {IMAGE_WIDTH} from '../core/Images';
import {SCALE_X} from '../core/World';
import {makeCanvas} from './skins/Skin';
import {SIZES, layShape, mainColor} from './shapes';
import {cleanSolid} from './solid/data.js';
import {Builder, build, settle, uvOf} from './solid/geometry.js';

/** 模型的网格很长，认它的编号就够了。 */
const keyOf = shapes => JSON.stringify(shapes, (name, value) => (name === 'mesh' ? value.key : value));
const facesOf = shapes => (shapes.parts || shapes).flatMap(({faces = {}}) => Object.values(faces));
const number = (value, otherwise) => (Number.isFinite(Number(value)) ? Number(value) : otherwise);

/** 舞台上所有立体造型。造型换了、转好了就重拼。 */
export class Solids {
    constructor (stage) {
        this.stage = stage;
        this.items = new Map(); // drawable → {shapes, solid, seen}
        this.built = new Map(); // 形状和图都一样的共用一份 Solid，很多克隆体时省内存
        this.count = 0;
        this.swatches = new Map(); // 颜色 → 那个颜色的一小块图
        this.enough = 128; // 颜色存到这么多就清一次
        this.scale = 1;
    }

    /**
     * 给角色换一个立体的样子，null 是变回一张图。
     * shapes 是 {parts}（立体造型，见 solid/data.js），或者一串老的形状（见 shapes.js）。里面的贴图都写造型编号。
     */
    set (drawable, given) {
        const shapes = given && given.parts ? cleanSolid(given) : given;
        if (!shapes || (shapes.parts || shapes).length === 0) {
            if (!this.items.delete(drawable)) return;
            drawable.world.solids.delete(drawable.row);
        } else this.items.set(drawable, {shapes, key: keyOf(shapes), solid: null, seen: null});
        drawable.world.version++;
        this.stage.dirty = true;
    }

    update () {
        let changed = false;
        const worlds = new Map(this.stage.allWorlds().map(world => [world, []]));
        for (const [drawable, item] of this.items) {
            const {world, row} = drawable;
            this.scale = this._scaleOf(drawable);
            const seen = this._stamp(item.shapes);
            if (seen !== item.seen) {
                item.seen = seen;
                const key = `${seen}|${item.key}`;
                if (!this.built.has(key)) this.built.set(key, this._build(item.shapes));
                item.solid = this.built.get(key);
                world.version++;
                changed = true;
            }
            world.solids.set(row, item.solid);
            if (drawable.visible && worlds.has(world)) worlds.get(world).push(...this._ramps(drawable, item.shapes));
        }
        for (const [world, ramps] of worlds) world.ground.ramps = ramps;
        if (changed || this.built.size > this.items.size) {
            const used = new Set([...this.items.values()].map(({solid}) => solid));
            for (const [key, solid] of this.built) if (!used.has(solid)) this.built.delete(key);
        }
        if (this.swatches.size > this.enough) this._sweep();
    }

    /** 一个舞台单位占几个屏幕像素：镜头推近了，矢量贴图换更清楚的一档。 */
    _scaleOf ({world, row}) {
        const {stage} = this;
        return stage.density * Math.max(1, Math.abs(stage.camera.zoom) || 1) * Math.max(1, Math.abs(world.get(row, SCALE_X)));
    }

    _swatch (color) {
        let image = this.swatches.get(color);
        if (image === undefined) {
            const [canvas, context] = makeCanvas(4, 4);
            context.fillStyle = color;
            context.fillRect(0, 0, 4, 4);
            image = this.stage.images.create(canvas, {width: 4, height: 4, centerX: 0, centerY: 0});
            this.swatches.set(color, image);
        }
        return image;
    }

    /** 调色时会经过很多颜色，没人用的放掉。 */
    _sweep () {
        const used = new Set([...this.items.values()].flatMap(({shapes}) => (shapes.parts || shapes).flatMap(({colour, faces = {}, palette = []}) => [colour, ...Object.values(faces).map(face => face.color || face.colour), ...palette])));
        for (const [color, image] of this.swatches) {
            if (used.has(color)) continue;
            this.stage.images.destroy(image);
            this.swatches.delete(color);
        }
        this.enough = Math.max(128, this.swatches.size * 2);
    }

    _skins (shapes) {
        return facesOf(shapes).flatMap(face => (face.layers ? face.layers.flatMap(({costume, map, glow}) => [costume, map, glow].map(Number)) : [face.skin, face.glow]))
            .filter(id => id !== undefined && id !== null && !Number.isNaN(id));
    }

    _stamp (shapes) {
        const {images} = this.stage;
        return this._skins(shapes).map(id => {
            const image = this.stage.imageOf(id, this.scale);
            return `${image}:${image ? `${images.revisions[image]}/${images.table.data[image * IMAGE_WIDTH + 10]}` : 0}`;
        }).join();
    }

    /** 台阶和斜坡能走上去：告诉地面这一块多高。转了的按转之前算不了，不算。 */
    _ramps (drawable, shapes) {
        const {ground} = drawable.world;
        if (shapes.parts) {
            return shapes.parts.filter(({kind, cut, hidden, axes: [right, , up]}) => kind === 'wedge' && !cut && !hidden && right[0] > 0.999 && up[2] > 0.999).flatMap(({at: [px, py, pz], size: [w, d, h], mirror}) => {
                const low = ground.flatAt(drawable.x, drawable.y + 1) + pz;
                return (mirror ? [px, -px] : [px]).map(middle => {
                    const [x, y] = [drawable.x + middle, drawable.y + py - d / 2];
                    return [x - w / 2, y, x + w / 2, y + d, low, low + h, 1000, drawable.row];
                });
            });
        }
        return shapes.filter(({type, angle}) => (type === 'stairs' || (type === 'slope')) && !angle).map(shape => {
            const {w, d, h} = {...SIZES, ...shape};
            const x = drawable.x + number(shape.x, 0);
            const y = drawable.y + number(shape.y, 0);
            const low = drawable.world.ground.flatAt(drawable.x, drawable.y + 1) + number(shape.z, 0);
            return [x - w / 2, y, x + w / 2, y + d, low, low + h, shape.type === 'stairs' ? Math.max(1, Math.round(number(shape.n, 6))) : 1000, drawable.row];
        });
    }

    /**
     * 形状怎么摊成面见 shapes.js。这里 faces 的每个面是 {skin 造型编号, glow 发光的那张, glowAt: always | dark（天黑才亮）, …} 或 {color}。
     */
    _build (shapes) {
        if (shapes.parts) return this._buildParts(shapes.parts);
        const solid = new Solid();
        const {stage, scale} = this;
        const {images} = stage;
        const look = face => {
            const image = stage.imageOf(face.skin, scale);
            if (!image) return null;
            const at = image * IMAGE_WIDTH;
            const {data} = images.table;
            return {image, width: data[at + 5], height: data[at + 6], crisp: data[at + 7] > 0, get pixels () { return stage.world.query.picture(image); }};
        };
        solid.begin();
        for (const shape of shapes) {
            layShape(shape, look, ({face, plain, corners, normal, uv}) => {
                const image = face.color ? this._swatch(face.color) : stage.imageOf(face.skin, scale);
                if (!image) return;
                // 负的编号是天黑才亮
                const glow = !plain && face.glow !== undefined && face.glow !== null ? stage.imageOf(face.glow, scale) * (face.glowAt === 'dark' ? -1 : 1) : 0;
                const spot = plain ? (face.color ? [0.5, 0.5] : mainColor(stage.world.query.picture(image))) : null;
                solid.quad(corners, normal, spot ? [...spot, 0, 0] : uv, image, glow, images.surfaces.has(image));
            });
        }
        return this._finish(solid);
    }

    _finish (solid) {
        solid.end();
        // 影子图按这个号认要不要重画，新拼的一份不能和旧的撞号
        solid.version = ++this.count;
        return solid;
    }

    /** 立体造型：每个面先铺一层纯色，再把贴图一张张叠上去。 */
    _buildParts (parts) {
        const solid = new Solid();
        solid.begin();
        const placed = parts.map(part => settle(part, parts));
        const known = new Map(placed.map(part => [part.id, {part, surfs: null}]));
        const polys = new Builder().build(placed);
        const layers = polys.map(poly => {
            const face = known.get(poly.part).part.faces[poly.face];
            return (face && face.layers) || [];
        });
        const deepest = layers.reduce((most, {length}) => Math.max(most, length), 0);
        polys.forEach((poly, i) => {
            const {part} = known.get(poly.part);
            const face = part.faces[poly.face];
            if (layers[i].length > 0 && (part.kind === 'card' || face.bare)) return;
            const image = this._swatch(poly.colour || (face && face.colour) || part.colour);
            solid.polygon(poly.v, poly.v.map(() => [0.5, 0.5]), {image, bump: 0});
        });
        for (let floor = 0; floor < deepest; floor++) {
            polys.forEach((poly, i) => {
                const layer = layers[i][floor];
                const look = layer && this._lookOf(layer);
                if (!look) return;
                const entry = known.get(poly.part);
                if (!entry.surfs) entry.surfs = build(entry.part).surfs;
                solid.polygon(poly.v, uvOf(layer, entry.surfs[poly.face], look.width, look.height, poly), look);
            });
        }
        return this._finish(solid);
    }

    _lookOf (layer) {
        const {stage, scale} = this;
        const {images} = stage;
        const image = stage.imageOf(Number(layer.costume), scale);
        if (!image) return null;
        const at = image * IMAGE_WIDTH;
        const {data} = images.table;
        // 凹凸图要在图集里；没说要不要凹凸的，造型自己配了法线贴图就用它
        const own = layer.map ? stage.imageOf(Number(layer.map), scale) : data[at + 10];
        const map = own && !images.surfaces.has(own) ? own : 0;
        const bump = layer.bump === undefined ? (map ? 1 : 0) : layer.bump;
        const glow = !layer.glow ? 0 : layer.glow === 'self' ? image : stage.imageOf(Number(layer.glow), scale) || 0;
        return {
            image, map, bump, width: data[at + 5], height: data[at + 6], glow: layer.glowAt === 'dark' ? -glow : glow,
            wrap: layer.repeat ? WRAP.repeat : WRAP.clear, solo: images.surfaces.has(image)
        };
    }
}
