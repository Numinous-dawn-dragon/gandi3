import {invert} from './Camera';
import {ELEVATION, LINK_WIDTH, MASK, OPACITY, ROTATION, SCALE_X, SCALE_Y, X, Y} from './World';
import {IMAGE_WIDTH} from './Images';
import {SPACE_ROWS, Space, lampView, sunView} from './Space';

export {SPACE_ROWS};
/** 灯影图：每行放两盏灯，每盏六个方向。 */
export const LAMP_TILES = 5;
export const MAX_CASTING = LAMP_TILES * 2;
/** 灯格：镜头周围这么多格见方，每格记最要紧的 16 盏灯。 */
export const CELLS = 48;
export const CELL_LAMPS = 16;
export const MAX_LAMPS = 96;
export const LAMP_WIDTH = 16;
/** 一件东西 8 个数：编号 怎么摆 脚下 x y / 脚下多高 不透明度 倒影 离地。 */
export const ACTOR_WIDTH = 8;
const STAND = 0;
const LIE = 1;
const SQUAT = -1; // 立着，但又矮又宽：投影时仍朝着镜头，不转向光
const SOLID = 4;
const WALL = 5;

/** 画质分档。samples 多重采样，lamps 几盏灯投影子，taps 影子取几个点，mirror 倒影缩小几倍，sun 太阳影子图多大，pixels 最多画多少像素、再多就画小了放大。 */
export const TIERS = [
    {samples: 1, lamps: 4, taps: 1, mirror: 4, blur: false, sun: 1024, pixels: 1280 * 720},
    {samples: 4, lamps: 8, taps: 4, mirror: 3, blur: true, sun: 2048, pixels: 1600 * 900},
    {samples: 4, lamps: 10, taps: 4, mirror: 2, blur: true, sun: 4096, pixels: 2560 * 1440}
];

/** 这一档该画成多大 [宽, 高]；不用缩就是 null。 */
export const reduced = (width, height, tier) => {
    const k = Math.sqrt(TIERS[tier].pixels / (width * height));
    return k > 0.95 ? null : [Math.max(1, Math.round(width * k)), Math.max(1, Math.round(height * k))];
};

/** 核显和手机从流畅起步，别的从均衡起步。精细要作者自己选。 */
export const startingTier = gpu => (/Intel|UHD|Iris|Mali|Adreno|PowerVR|Apple|SwiftShader|Basic Render|llvmpipe/i.test(gpu) ? 0 : 1);

/**
 * 立着的图投影时一张当两张：光几乎顺着纸面来时影子会细成一条线，就让两张各往一边转开一点，拼出最起码的宽度。
 * 平常两张重合，第二张由着色器收掉，见 space.glsl 的 placed。
 */
const twinned = items => items.flatMap(item => (item.kind === STAND ? [item, {...item, twin: true}] : [item]));

/** 这一段里有不透明的，能先写深度。 */
export const solidRun = ({type, ghost, soft, piece, material}) => type !== 'cloud' && !ghost && !soft && !material && !(piece && piece.blend && piece.blend !== 'alpha');

const TINY = 12; // 比这小的不投灯影：它们一动，附近每盏灯的影子图都得重画
const EDGE = 0.05; // 脚正好踩在两格交界上时算北边那格
const PROBES = [[0, 0.12], [0, 0.4], [0, 0.65], [0, 0.9], [-0.3, 0.35], [0.3, 0.35], [-0.25, 0.75], [0.25, 0.75]];
const CROWD = 4000; // 比这还多时，小东西不投灯影

const number = (value, otherwise) => (Number.isFinite(Number(value)) ? Number(value) : otherwise);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** 斜着看一个世界时，这一帧画什么、摆在哪、谁投影子。每块画面一份，和后端无关。 */
export class Staging {
    constructor () {
        this.instances = new Float32Array(1024 * ACTOR_WIDTH);
        this.count = 0;
        this.box = new Float64Array(4);
        this.lampTable = new Float32Array(MAX_LAMPS * LAMP_WIDTH);
        this.cellTable = new Float32Array(CELLS * CELLS * CELL_LAMPS);
        this.seats = []; // 灯影图的每个位置现在给了哪盏灯
        this.fades = new Map(); // 挡着人的东西 → 透了几成
        this.busy = false; // 下一帧就算什么都没变也要接着画
        this.last = 0;
        this.flat = {behind: flatOrder(), front: flatOrder()};
    }

    /**
     * @param {View} view 倾斜的画面。
     * @param {Images} images 图片表。
     * @param {boolean} zeroToOne WebGPU 的深度和 y 的方向。
     * @param {object} tier 见 TIERS。
     * @param {Array<number>} size 画面几个像素。
     */
    build ({world, camera}, images, zeroToOne, tier, size) {
        const now = performance.now();
        const dt = Math.min(0.1, (now - this.last) / 1000);
        this.last = now;
        this.world = world;
        this.images = images;
        this.info = images.table.data;
        this.tier = tier;
        this.count = 0;
        const space = this.space = new Space(camera, zeroToOne);
        const lighting = world.lighting && world.lighting.enabled ? world.lighting : null;
        const items = this._gather(space, camera);
        const level = test => items.reduce((height, item) => (item.seen && test(item) ? Math.max(height, item.base) : height), -Infinity);
        this.water = level(({mirror}) => mirror > 0);
        // 没有水面，但有着色器要看倒影（积水、亮地板）：就从它自己的高度映
        const shiny = level(({material}) => material && material.mirrors);
        if (this.water === -Infinity) this.water = shiny;
        this.frame = space.mirrorFrame(this.water, shiny);
        this._fade(items, space, camera, dt);
        this.runs = this._emit(items.filter(item => item.seen));
        const casters = items.filter(item => item.casts);
        this._light(lighting, space, casters);
        this._blocks(lighting, space, camera, tier, size, now / 1000);
        this.busy = this.water > -Infinity || [...this.fades.values()].some(fade => fade.moving);
        return this;
    }

    // ---- 谁在场上

    _gather (space, camera) {
        const {world} = this;
        const lying = [];
        const standing = [];
        const {behind, front} = this.flat;
        behind.begin();
        front.begin();
        let started = false;
        for (const [name, {list, head, tail}] of world.layers) {
            for (let i = head; i < tail; i++) {
                const id = list[i];
                if (!id || !world.isVisible(id) || (world.links.data[id * LINK_WIDTH + MASK] & camera.mask) === 0) continue;
                if (world.get(id, OPACITY) <= 0) continue;
                if (name === 'background' || world.isPinned(id) || world.depthOf(id)) {
                    (started ? front : behind).add(world, id);
                    continue;
                }
                started = true;
                const posture = world.postures.get(id) || null;
                const lies = posture ? posture.lie : name === 'pen' || name === 'video';
                const item = this._item(id, posture, lies, space);
                if (item) (lies ? lying : standing).push(item);
            }
        }
        // 平放的一张压一张，同一排站着的也分个前后，不然深度一样会闪
        lying.forEach((item, i) => { item.base += Math.min(0.05, 3 / lying.length) * i; });
        standing.forEach((item, i) => {
            const nudge = Math.min(0.01, 1.5 / standing.length) * i;
            item.x -= space.back[0] * nudge;
            item.y -= space.back[1] * nudge;
        });
        const {walls} = world.ground;
        if (walls && walls.vertexCount > 0) {
            standing.push({
                id: 0, kind: WALL, x: 0, y: 0, base: 0, opacity: 1, mirror: 0, lift: 0, solid: walls, depth: Infinity, reach: Infinity, seen: true, casts: true
            });
        }
        standing.sort((a, b) => b.depth - a.depth);
        return [...lying, ...standing];
    }

    _item (id, posture, lies, space) {
        const {world} = this;
        const solid = world.solids.get(id) || null;
        const image = world.imageOf(id);
        const parts = world.parts.get(id) || null;
        if (!solid && !parts && !image) return null;
        const x = world.get(id, X);
        const y = world.get(id, Y);
        const root = posture && posture.of && posture.of.world === world ? posture.of.row : id;
        const {box} = this;
        const stands = !lies && !solid && world.query.bounds(root, box);
        const foot = stands ? box[1] - world.get(root, ELEVATION) : y;
        const squat = stands && root === id && box[2] - box[0] > box[3] - box[1];
        const at = root === id ? x : world.get(root, X);
        const ground = lies ? 0 : posture && posture.fly ? 0 : world.ground.at(at, foot + EDGE, id);
        const height = (posture && posture.height) || 0;
        const scale = Math.max(Math.abs(world.get(id, SCALE_X)), Math.abs(world.get(id, SCALE_Y)));
        const row = image * IMAGE_WIDTH;
        const lift = world.get(id, ELEVATION);
        const reach = parts ? Infinity : solid ? solid.reach * scale : Math.hypot(this.info[row + 5], this.info[row + 6]) * scale + Math.abs(lift);
        const item = {
            id, kind: solid ? SOLID : lies ? LIE : squat ? SQUAT : STAND, x: at, y: foot, base: (ground + height) * space.lean[1], opacity: Math.min(1, world.get(id, OPACITY)),
            material: world.materials.get(id) || null, cover: 0,
            mirror: (posture && posture.mirror) || 0, lift, solid, parts, solo: !parts && world.solo.has(id) ? image : 0, reach
        };
        const from = [at - space.eye[0], foot - space.eye[1], item.base - space.eye[2]];
        item.depth = dot(from, space.forward);
        const across = Math.abs(dot(from, space.right));
        const upward = Math.abs(dot(from, space.up));
        const wide = Math.max(0, item.depth) + reach;
        item.seen = reach === Infinity || (item.depth > -reach && item.depth < space.far && across < wide * space.lens[0] + reach && upward < wide * space.lens[1] + reach);
        item.tiny = !solid && !parts && Math.hypot(this.info[row + 5], this.info[row + 6]) * scale < TINY;
        item.full = item.opacity; // 变透只是给镜头看的，影子照旧
        item.casts = !lies && !(posture && posture.shadow === false) && (reach === Infinity || Math.hypot(at - space.target[0], foot - space.target[1]) < space.distance * 1.6 + reach);
        return item;
    }

    /** 挡在镜头和人之间的东西慢慢变透，走开再变回来。按真实的形状算，擦着边不算挡。 */
    _fade (items, space, {keep, fade: strength}, dt) {
        const {world, fades} = this;
        const people = [];
        for (const {world: home, row} of keep) {
            const item = home === world && items.find(({id}) => id === row);
            if (!item || !item.seen) continue;
            const box = new Float64Array(4);
            if (!world.query.bounds(row, box)) continue;
            const [wide, tall] = [box[2] - box[0], box[3] - box[1]];
            people.push({id: row, depth: item.depth, spots: PROBES.map(([u, v]) => [
                item.x + space.right[0] * wide * u + space.back[0] * v * tall * space.lean[0],
                item.y + space.right[1] * wide * u + space.back[1] * v * tall * space.lean[0], item.base + v * tall * space.lean[1]
            ])});
        }
        for (const item of items) {
            if (item.kind === LIE || item.kind === WALL) continue;
            const old = fades.get(item.id);
            if (people.length === 0 && !old) continue;
            const hidden = people.some(({id, depth, spots}) => {
                if (id === item.id || item.depth > depth + item.reach || (item.kind <= STAND && item.reach < 60)) return false;
                const blocked = spots.filter(spot => this._covers(item, space, spot)).length;
                return blocked >= (old && old.on ? 2 : 4);
            });
            if (!hidden && !old) continue;
            const fade = old || {amount: 0};
            const target = hidden ? 1 : 0;
            fade.on = hidden;
            fade.amount += (target - fade.amount) * (1 - Math.exp(-8 * dt));
            fade.moving = Math.abs(target - fade.amount) > 0.01;
            if (!fade.moving) fade.amount = target;
            if (fade.amount === 0) fades.delete(item.id);
            else fades.set(item.id, fade);
            item.cover = fade.amount;
            if (item.material && item.material.covers) {
                item.ghost = fade.amount > 0;
                continue;
            }
            item.opacity *= 1 - strength * fade.amount;
            item.ghost = fade.amount > 0 && strength > 0;
        }
        for (const id of fades.keys()) if (!world.home[id]) fades.delete(id);
    }

    /** 从镜头到 spot 的视线有没有被它挡住。 */
    _covers (item, space, spot) {
        const {world} = this;
        const along = spot.map((n, i) => (n - space.eye[i]) * 0.995);
        if (item.solid) {
            const angle = world.get(item.id, ROTATION);
            const scale = Math.abs(world.get(item.id, SCALE_X)) || 1;
            const [c, n] = [Math.cos(angle) / scale, Math.sin(angle) / scale];
            const turn = (x, y, z) => [c * x + n * y, c * y - n * x, z / scale / Math.max(0.01, space.lean[1])];
            const from = turn(space.eye[0] - item.x, space.eye[1] - item.y, space.eye[2] - item.base);
            return item.solid.hit(from, turn(...along)) !== null;
        }
        // 立着的图：视线穿过它那个面的哪一点，再看那一点是不是实心的
        const [t, dx, up] = this._cross(space, item, space.eye, along);
        return t > 0 && t < 1 && up > 0 && world.query.hits(item.id, item.x + dx, item.y + up);
    }

    /** 视线和一张立着的图所在的面相交：[在视线上的位置, 往右多少, 往上多少]（图自己的坐标）。 */
    _cross ({right, back, lean}, item, from, along) {
        const up = [back[0] * lean[0], back[1] * lean[0], lean[1]];
        const normal = [right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0]];
        const away = [item.x - from[0], item.y - from[1], item.base - from[2]];
        const t = dot(away, normal) / dot(along, normal);
        const at = along.map((n, i) => n * t - away[i]);
        return [t, dot(at, right), dot(at, up)];
    }

    /**
     * 画面上的一点最上面是谁，没有是 0。
     * @param {function(number): boolean} accept 哪些角色算数。
     */
    static pick (world, camera, images, u, v, accept) {
        const staging = new Staging();
        staging.world = world;
        staging.info = images.table.data;
        const space = new Space(camera, true, false);
        const {from, along} = space.ray(u, v);
        let best = 0;
        let nearest = Infinity;
        for (const item of staging._gather(space, camera)) {
            if (!item.id || !item.seen || !accept(item.id)) continue;
            let t;
            if (item.solid) {
                const angle = world.get(item.id, ROTATION);
                const scale = Math.abs(world.get(item.id, SCALE_X)) || 1;
                const [c, n] = [Math.cos(angle) / scale, Math.sin(angle) / scale];
                const turn = (x, y, z) => [c * x + n * y, c * y - n * x, z / scale / Math.max(0.01, space.lean[1])];
                t = item.solid.hit(turn(from[0] - item.x, from[1] - item.y, from[2] - item.base), turn(...along));
                if (t === null) continue;
            } else if (item.kind === LIE) {
                t = (item.base - from[2]) / along[2];
                if (!(t > 0) || !world.query.hits(item.id, from[0] + along[0] * t, from[1] + along[1] * t)) continue;
            } else {
                const [at, dx, up] = staging._cross(space, item, from, along);
                if (!(at > 0) || !world.query.hits(item.id, item.x + dx, item.y + up)) continue;
                t = at;
            }
            if (t <= nearest) {
                nearest = t;
                best = item.id;
            }
        }
        const flat = staging.flat;
        const above = list => {
            for (let i = list.runs.length - 1; i >= 0; i--) {
                const {id} = list.runs[i];
                if (accept(id) && world.query.hits(id, ...invert(camera.through(world, id, false), u, v))) return id;
            }
            return 0;
        };
        return above(flat.front) || best || above(flat.behind);
    }

    // ---- 排成一段段

    /** 挨着的普通角色并成一段，一次画完。 */
    _emit (items, shadow = false) {
        const runs = [];
        for (const item of shadow ? twinned(items) : items) {
            if (shadow && (item.solo || item.mirror > 0)) continue;
            if (shadow) item.opacity = item.full;
            const material = shadow ? null : item.material;
            const base = {count: 1, ghost: Boolean(item.ghost), id: item.id, material, cover: item.cover, lies: item.kind === LIE};
            if (item.solid) runs.push({...base, from: this._put(item), type: 'solid', solid: item.solid, soft: item.opacity < 0.99});
            else if (item.parts) {
                const worn = this.world.imageOf(item.id);
                for (const piece of item.parts) {
                    if (piece.cloud) {
                        if (!shadow) runs.push({...base, from: this._put(item), type: 'cloud', piece});
                        continue;
                    }
                    // 小数部分告诉着色器贴图要不要边缘清楚
                    const surface = this.images.surfaces.get(piece.image === undefined ? worn : piece.image);
                    runs.push({...base, from: this._put(surface && surface.nearest ? {...item, kind: item.kind + 0.25} : item), type: 'mesh', piece, worn, material: shadow ? null : piece.material || material});
                }
            } else {
                const from = this._put(item);
                const last = runs[runs.length - 1];
                if (last && last.type === 'sprite' && !last.solo && !item.solo && !last.material && !material && !last.ghost && !item.ghost && last.from + last.count === from) last.count++;
                else runs.push({...base, from, type: 'sprite', solo: item.solo});
            }
        }
        return runs;
    }

    _put ({id, kind, x, y, base, opacity, mirror, lift, twin}) {
        if ((this.count + 1) * ACTOR_WIDTH > this.instances.length) {
            const more = new Float32Array(this.instances.length * 2);
            more.set(this.instances);
            this.instances = more;
        }
        const at = this.count * ACTOR_WIDTH;
        const {instances} = this;
        instances[at] = id;
        instances[at + 1] = kind;
        instances[at + 2] = x;
        instances[at + 3] = y;
        instances[at + 4] = base;
        instances[at + 5] = opacity;
        instances[at + 6] = twin ? -1 : mirror;
        instances[at + 7] = lift;
        return this.count++;
    }

    // ---- 灯

    _light (lighting, space, casters) {
        this.lamps = [];
        this.sun = null;
        this.halos = null;
        this.cellTable.fill(-1);
        if (!lighting) return;
        const {color, direction} = lighting.sun;
        if (lighting.sun.casts && direction[2] > 0.02 && color.some(c => c > 0)) this.sun = {runs: this._emit(casters, true), blocks: null};
        const lamps = [];
        for (const light of lighting.sources) {
            const intensity = light && light.on !== false && light.type !== 'sun' ? Math.max(0, number(light.intensity, 1)) : 0;
            if (intensity > 0) lamps.push(this._lamp(light, intensity, space));
        }
        const far = ({at}) => Math.hypot(at[0] - space.target[0], at[1] - space.target[1]);
        lamps.sort((a, b) => far(a) - far(b));
        lamps.length = Math.min(lamps.length, MAX_LAMPS);
        this._seat(lamps.filter(lamp => lamp.casts).slice(0, this.tier.lamps));
        const few = casters.filter(item => item.solid || (!item.tiny && casters.length <= CROWD));
        lamps.forEach((lamp, i) => {
            this.lampTable.set([
                ...lamp.at, lamp.radius, ...lamp.color, lamp.falloff, ...lamp.aim, lamp.outer, lamp.inner, lamp.slot, lamp.near, lamp.halo
            ], i * LAMP_WIDTH);
            if (lamp.slot < 0) return;
            const near = few.filter(item => item.id !== lamp.owner && (item.reach === Infinity ||
                Math.hypot(item.x - lamp.at[0], item.y - lamp.at[1]) < lamp.radius + item.reach));
            const key = `${lamp.at.map(n => n.toFixed(1))}|${lamp.radius}|${near.map(item => this._stamp(item))}`;
            this.lamps.push({
                slot: lamp.slot, key, runs: () => this._emit(near, true),
                views: () => [0, 1, 2, 3, 4, 5].map(side => this._block(lampView(lamp.at, lamp.near, lamp.radius + 40, side, space.zeroToOne), [lamp.at[0], lamp.at[1], 2]))
            });
        });
        this._cells(lamps, space);
        const glowing = lamps.filter(lamp => lamp.halo > 0).length;
        if (glowing > 0) this.halos = {count: lamps.length};
    }

    /** 一件东西的样子变没变：灯影图据此决定要不要重画。 */
    _stamp ({id, x, y, base, lift, solid, parts}) {
        const {world} = this;
        const pieces = parts ? parts.map(({mesh, cloud}) => (mesh || cloud).version).join('+') : '';
        return [id, x.toFixed(1), y.toFixed(1), base.toFixed(1), lift, world.imageOf(id), world.get(id, SCALE_X), world.get(id, SCALE_Y), world.get(id, ROTATION), solid ? solid.version : 0, pieces].join();
    }

    /** 挂在角色身上的灯：和角色立在同一个面上。没有主人的灯：height 就是离地多高。 */
    _lamp (light, intensity, space) {
        const {world} = this;
        const {right, back, lean} = space;
        const x = number(light.x, 0);
        const y = number(light.y, 0);
        const holder = light.holder && light.holder.world === world ? light.holder.row : 0;
        const solid = holder ? world.solids.get(holder) : null;
        const foot = holder ? (solid ? world.get(holder, Y) : world.query.foot(holder)) : y;
        const root = holder ? world.get(holder, X) : x;
        const posture = holder ? world.postures.get(holder) : null;
        const base = posture && posture.fly ? 0 : world.ground.at(root, foot + EDGE);
        const up = holder ? y - foot + world.get(holder, ELEVATION) : Math.max(1, number(light.height, 40));
        const across = x - root;
        const at = holder ? [
            root + right[0] * across + back[0] * up * lean[0], foot + right[1] * across + back[1] * up * lean[0], (base + up) * lean[1]
        ] : [x, y, (base + up) * lean[1]];
        const heading = number(light.direction, 90) * Math.PI / 180;
        const [dx, dy] = [Math.sin(heading), Math.cos(heading)];
        const aim = holder ? [right[0] * dx + back[0] * dy * lean[0], right[1] * dx + back[1] * dy * lean[0], dy * lean[1]] : [dx * 0.86, dy * 0.86, -0.5];
        const spot = light.type === 'spot';
        const outer = Math.min(179, Math.max(1, number(light.angle, 60))) / 2;
        const inner = Math.max(0, outer - Math.max(0, Math.min(outer, number(light.softness, 8))));
        return {
            at, aim, radius: Math.max(1, number(light.radius, 160)), color: (light.color || [1, 1, 1]).map(c => number(c, 0) * intensity),
            falloff: Math.max(0, number(light.falloff, 2)), outer: spot ? Math.cos(outer * Math.PI / 180) : -2, inner: spot ? Math.cos(inner * Math.PI / 180) + 1e-4 : -1,
            halo: Math.max(0, number(light.halo, 0)), casts: light.shadows !== false, near: 4, slot: -1, owner: holder,
            name: holder ? `${holder}/${across.toFixed(0)},${up.toFixed(0)}` : at.map(n => n.toFixed(0)).join()
        };
    }

    /** 灯在影子图里的位置尽量不换，不动的灯就不用重画。 */
    _seat (lamps) {
        const seats = Array(lamps.length).fill(null);
        const late = [];
        for (const lamp of lamps) {
            const at = this.seats.indexOf(lamp.name);
            if (at >= 0 && at < seats.length && !seats[at]) seats[at] = lamp;
            else late.push(lamp);
        }
        seats.forEach((lamp, i) => {
            const seated = lamp || late.pop();
            seated.slot = i;
            seats[i] = seated;
        });
        this.seats = seats.map(lamp => lamp.name);
    }

    /** 每格地面记下照得到它的灯，亮的在前。 */
    _cells (lamps, space) {
        const {cellTable} = this;
        const size = this.cell = Math.max(8, space.distance * space.lens[0] * 7 / CELLS);
        const middle = [0, 1].map(k => space.target[k] + space.back[k] * space.distance * 0.35);
        const [left, bottom] = this.corner = middle.map(n => (Math.floor(n / size) - CELLS / 2) * size);
        const found = new Map();
        lamps.forEach(({at, radius, color}, i) => {
            // 很小的灯只照得到一格里的一点，不能把照亮整格的挤掉
            const strength = Math.max(...color) * Math.min(1, (radius / size) ** 2);
            const range = (from, k) => [Math.max(0, Math.floor((at[k] - radius - from) / size)), Math.min(CELLS - 1, Math.floor((at[k] + radius - from) / size))];
            const [c0, c1] = range(left, 0);
            const [r0, r1] = range(bottom, 1);
            for (let r = r0; r <= r1; r++) {
                for (let c = c0; c <= c1; c++) {
                    const away = Math.max(0, Math.hypot(left + (c + 0.5) * size - at[0], bottom + (r + 0.5) * size - at[1]) - size * 0.71) / radius;
                    if (away >= 1) continue;
                    const key = r * CELLS + c;
                    if (!found.has(key)) found.set(key, []);
                    found.get(key).push([strength * (1 - away) * (1 - away), i]);
                }
            }
        });
        for (const [key, list] of found) list.sort((a, b) => b[0] - a[0]).slice(0, CELL_LAMPS).forEach(([, i], k) => { cellTable[key * CELL_LAMPS + k] = i; });
    }

    // ---- 着色器用的那一块数，每格是什么见 backend/space.glsl

    _block (matrix, turn = null, clip = -1e9) {
        const {space} = this;
        const block = new Float32Array(SPACE_ROWS * 4);
        block.set(matrix);
        block.set(space.inverse, 112);
        block.set([...space.eye, space.lean[1], space.right[0], space.right[1], ...space.lean, ...(turn || [0, 0, 0]), 0], 16);
        block[60] = clip;
        block[63] = turn ? 0.5 : 0.95; // 影子半透明就算挡住，正式画的先只记完全不透明的
        return block;
    }

    _blocks (lighting, space, {mist, width, zoom}, tier, [w, h], time) {
        const scene = lighting ? lighting.scene : null;
        const direction = lighting ? lighting.sun.direction : [0, 0, 1];
        let shade = null;
        let toward = [0, 1];
        if (this.sun) {
            shade = sunView(space, direction, width / zoom, tier.sun);
            // 光平着从哪边来。正头顶时当作从正面来
            const flat = Math.hypot(direction[0], direction[1]);
            toward = flat > 1e-3 ? [direction[0] / flat, direction[1] / flat] : space.back.slice(0, 2);
            this.sun.block = this._block(shade, [...toward, 1]);
        }
        // 影子图里的位置从 -1 到 1 换成 0 到 1
        const half = space.zeroToOne ? [0.5, -0.5, 1, 0.5, 0.5, 0] : [0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
        const fill = block => {
            const fog = scene ? scene.ambient.map((c, k) => (c * 0.8 + lighting.sun.color[k] * 0.2) * scene.hazeTint[k]) : [0.8, 0.86, 0.94];
            block.set([...fog, mist, space.distance, Math.max(-1e9, this.water), time, 0], 28);
            if (shade) {
                for (let c = 0; c < 4; c++) for (let r = 0; r < 3; r++) block[36 + c * 4 + r] = shade[c * 4 + r] * half[r] + (c === 3 ? half[3 + r] : 0);
            }
            block.set([...toward, shade ? 1 : 0, tier.taps, ...(this.corner || [0, 0]), this.cell || 1, space.zeroToOne ? -1 : 1], 52);
            block.set([w, h], 61);
            const [wide, tall, x, y] = this.frame;
            block.set([1 / wide, 1 / tall, 0.5 - (1 + x) / wide / 2, 0.5 - (1 + (space.zeroToOne ? -y : y)) / tall / 2], 80);
            block.set(scene ? [
                ...scene.ambient, 1, ...scene.sky, scene.specular, ...lighting.sun.color, scene.bevel, ...direction, scene.relief
            ] : [1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0], 64);
            return block;
        };
        this.block = fill(this._block(space.matrix));
        this.mirror = null;
        if (this.water > -Infinity) {
            this.mirror = fill(this._block(space.mirrored(this.water, this.frame), null, this.water + 0.5));
            this.mirror[35] = 1;
        }
    }
}

/** 不进立体的角色（背景、固定在屏幕上的）另排一队，由平面那条路画。 */
const flatOrder = () => ({
    list: new Uint32Array(64), dirtyFrom: 0, dirtyTo: 0, runs: [], clean () {},
    begin () {
        this.runs = [];
        this.dirtyTo = 0;
    },
    add (world, id) {
        if (this.dirtyTo === this.list.length) {
            const more = new Uint32Array(this.list.length * 2);
            more.set(this.list);
            this.list = more;
        }
        this.list[this.dirtyTo] = id;
        this.runs.push(world.runOf(id, this.dirtyTo++));
    }
});

