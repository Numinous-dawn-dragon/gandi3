import {EXTRA_WIDTH, Mesh, packColor} from '../../core/Mesh';
import {Skin} from '../skins/Skin';
import {cellPhase} from './TileAtlas';

/** 格子里的位，和 VM 的 engine/tilemap/tile-layer.js 是约定。 */
const INDEX = 0xffff;
const SLOT_SHIFT = 16;
const SLOT = 0x3f;
const FLIP_H = 1 << 22;
const FLIP_V = 1 << 23;
const TRANSPOSE = 1 << 24;
const TINT_SHIFT = 25;
const TINT = 0x7f;
const TILE = INDEX | (SLOT << SLOT_SHIFT);
const CHUNK_SHIFT = 5;
const CHUNK = 1 << CHUNK_SHIFT;
const WHITE = [1, 1, 1, 1];

/** 瓦片变换的循环动画：[起, 止, ±周期秒, 波形 + 起始相位]，周期为负是每格错开。 */
const animate = (rule, seconds, phase, otherwise) => {
    if (!rule) return otherwise;
    const [from, to, period, wave] = rule;
    return from + (to - from) * progress(rule, seconds, phase, period, wave);
};
const progress = (rule, seconds, phase, period = rule[2], wave = rule[3]) => {
    if (period === 0) return 0;
    const raw = seconds / Math.abs(period) - wave % 1 + (period < 0 ? phase : 0);
    const u = raw - Math.floor(raw);
    if (wave >= 2) return u;
    if (wave >= 1) return 1 - Math.abs(2 * u - 1);
    return 0.5 - 0.5 * Math.cos(2 * Math.PI * u);
};

/**
 * 地图的一个瓦片层。格子数据在 VM 那边（source），这里把看得见的块变成网格。
 * 一块一张网格，里面按行、行内从左到右排好，所以既能整块画，也能只画某几行。
 */
export class TileSkin extends Skin {
    constructor (stage, id) {
        super(stage, id);
        this.isTilemap = true;
        this.source = null;
        this.rect = [0, 0, 1, 1]; // 在地图坐标里占的矩形 [左, 上, 宽, 高]，y 向下
        this.chunks = new Map();
        this.material = null; // 地图层上作者的着色器，见 Tilemaps
        this.relief = null; // 受光时每个图块集的法线贴图，见 Tilemaps._relief
        this.version = 0;
        this.shape = {
            rect: () => {
                const [left, top, width, height] = this.rect;
                const [ox, oy] = this.source.origin;
                return this.source.visible ? [left - ox, oy - top - height, left - ox + width, oy - top] : null;
            },
            solidAt: (x, y) => this._hit(x, y, false),
            visibleAt: (x, y) => this._hit(x, y, true),
            colorAt: (x, y, out) => this._color(x, y, out)
        };
    }

    setSource (source) {
        this.source = source;
        this.refresh();
    }

    /** 层的范围、原点变了。 */
    refresh () {
        const s = this.source;
        const {c0, r0, c1, r1} = s.bounds;
        const {tileWidth: w, tileHeight: h} = s;
        let rect = [c0 * w, r0 * h, (c1 - c0) * w, (r1 - r0) * h];
        if (s.iso) rect = [(c0 - r1) * w / 2, (c0 + r0) * h / 2, (c1 - c0 + r1 - r0) * w / 2, (c1 - c0 + r1 - r0) * h / 2];
        else if (this.staggered) rect = [c0 * w, r0 * s.rowPitch, (c1 - c0) * w + w / 2, (r1 - r0 - 1) * s.rowPitch + h];
        rect[2] = Math.max(1, rect[2]);
        rect[3] = Math.max(1, rect[3]);
        this.rect = rect;
        [, , this.width, this.height] = rect;
        this.centerX = s.origin[0] - rect[0];
        this.centerY = s.origin[1] - rect[1];
        this.touch();
    }

    /** 格子、显示、透明度变了。 */
    touch () {
        this.version++;
        for (const {world, row} of this.wearers) if (world.watcher) world.watcher.note(row);
        this.stage.dirty = true;
    }

    get staggered () {
        return this.source.orientation === 'stagger' || this.source.orientation === 'hex';
    }

    /** 块内第 band 条横线：正交是行，等距是「列 + 行」。 */
    get bandsPerChunk () {
        return this.source.iso ? 2 * CHUNK - 1 : CHUNK;
    }

    /** 一格的图左上角在地图坐标里的哪里。 */
    place (column, row) {
        const s = this.source;
        const {tileWidth: w, tileHeight: h} = s;
        if (s.iso) return [(column - row - 1) * w / 2, (column + row) * h / 2];
        if (this.staggered) return [column * w + (row & 1 ? w / 2 : 0), row * s.rowPitch];
        return [column * w, row * h];
    }

    /** 最多伸出格子多远：大瓦片、立着的高图、瓦片变换。 */
    reach () {
        const {atlases, tileWidth, tileHeight, transforms} = this.source;
        let far = 0;
        for (const atlas of atlases) {
            if (!atlas || !atlas.count) continue;
            const k = this.source.iso || this.staggered ? tileWidth / atlas.tileWidth : Math.max(tileWidth / atlas.tileWidth, tileHeight / atlas.tileHeight);
            const tall = this.source.iso || this.staggered ? Math.max(0, atlas.tileHeight * k - tileHeight) : 0;
            far = Math.max(far, atlas.overhang * k + tall);
        }
        if (!transforms) return far;
        const size = Math.max(tileWidth, tileHeight) + far;
        return far + transforms.offset + (transforms.rotates ? 2 * (size + transforms.pivot) * (transforms.scale + 1) :
            (transforms.scale - 1) * size + transforms.scale * transforms.pivot);
    }

    /**
     * 地图坐标里 [x0, y0, x1, y1] 看得见的块，按从后到前。
     * @returns {Array<object>} {mesh, bands, segments, cx, cy, base}
     */
    visible (view, now) {
        const s = this.source;
        const far = this.reach();
        const {tileWidth: w, tileHeight: h} = s;
        let [x0, y0, x1, y1] = [view[0] - far, view[1] - far, view[2] + far, view[3] + far];
        const {c0, r0, c1, r1} = s.bounds;
        let columns = [x0 / w - 1, x1 / w + 1];
        let rows = [y0 / (this.staggered ? s.rowPitch : h) - 1, y1 / (this.staggered ? s.rowPitch : h) + 1];
        if (s.iso) {
            const corners = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
            const cs = corners.map(([x, y]) => x / w + y / h);
            const rs = corners.map(([x, y]) => y / h - x / w);
            columns = [Math.min(...cs) - 1, Math.max(...cs) + 1];
            rows = [Math.min(...rs) - 1, Math.max(...rs) + 1];
        }
        const box = [
            Math.floor(Math.max(c0, columns[0])) >> CHUNK_SHIFT, Math.floor(Math.max(r0, rows[0])) >> CHUNK_SHIFT,
            Math.floor(Math.min(c1 - 1, columns[1])) >> CHUNK_SHIFT, Math.floor(Math.min(r1 - 1, rows[1])) >> CHUNK_SHIFT
        ];
        const found = [];
        const add = chunk => {
            if (chunk && chunk.n > 0) found.push(this._chunk(chunk, now));
        };
        if ((box[2] - box[0] + 1) * (box[3] - box[1] + 1) > 4096 && s.occupiedChunks) {
            for (const chunk of s.occupiedChunks()) {
                if (chunk.cx >= box[0] && chunk.cx <= box[2] && chunk.cy >= box[1] && chunk.cy <= box[3]) add(chunk);
            }
        } else {
            for (let cy = box[1]; cy <= box[3]; cy++) for (let cx = box[0]; cx <= box[2]; cx++) add(s.getChunk(cx, cy));
        }
        return found.sort((a, b) => a.base - b.base || a.cx - b.cx);
    }

    /**
     * 一片块要画成哪几段。会互相盖住的层逐行穿插着画，否则一块一段。
     * @param {number} from 只画这条横线之后的（不含）。
     * @param {number} to 只画到这条横线（含）。
     */
    parts (items, from = -Infinity, to = Infinity) {
        const out = [];
        const push = (item, first, last) => {
            const a = item.bands[Math.max(0, first)];
            const b = item.bands[Math.min(this.bandsPerChunk, last + 1)];
            for (const segment of item.segments) {
                const start = Math.max(a, segment.from);
                const stop = Math.min(b, segment.to);
                if (stop > start) {
                    out.push({mesh: item.mesh, image: this.source.atlases[segment.slot].image, first: start * 6, count: (stop - start) * 6});
                }
            }
        };
        if (this.reach() === 0) {
            for (const item of items) push(item, from - item.base + 1, Math.min(this.bandsPerChunk - 1, to - item.base));
            return out;
        }
        let low = Infinity;
        let high = -Infinity;
        for (const {base} of items) {
            low = Math.min(low, base);
            high = Math.max(high, base + this.bandsPerChunk - 1);
        }
        for (let band = Math.max(low, from + 1); band <= Math.min(high, to); band++) {
            for (const item of items) {
                const local = band - item.base;
                if (local >= 0 && local < this.bandsPerChunk) push(item, local, local);
            }
        }
        return out;
    }

    /** 脚底在地图坐标 y 的角色，前面该先画到第几条横线。 */
    bandAbove (y) {
        const {iso, tileHeight, rowPitch} = this.source;
        if (iso) return Math.floor(y / (tileHeight / 2)) - 2;
        return Math.floor((y - tileHeight) / (rowPitch || tileHeight));
    }

    imageFor () {
        return 0;
    }

    dispose () {
        this.stage.tilemap.skins.delete(this);
        this.source = null;
    }

    _chunk (chunk, now) {
        const s = this.source;
        const key = chunk.cx * 65536 + chunk.cy;
        let item = this.chunks.get(key);
        if (!item) {
            item = {mesh: new Mesh(), cx: chunk.cx, cy: chunk.cy, stamp: '', moving: false, bands: null, segments: null};
            item.base = s.iso ? (chunk.cx + chunk.cy) * CHUNK : chunk.cy * CHUNK;
            this.chunks.set(key, item);
        }
        const motion = s.transforms;
        const local = motion && motion.chunkAt(chunk.cx, chunk.cy);
        const versions = s.atlases.map(atlas => (atlas ? atlas.version : 0));
        const stamp = [
            chunk.version, chunk.owner ? 1 : 0, s.orientation, s.tileWidth, s.tileHeight, s.tint, s.opacity, versions,
            s.palette ? s.palette.version || 0 : 0, motion ? motion.version : 0, local ? local.version : 0,
            this.material ? JSON.stringify(this.material.layers.map(layer => layer.selection || 0)) : '', this.relief || '-'
        ].join();
        if (item.stamp !== stamp || item.ids !== chunk.ids || (item.moving && item.time !== now)) {
            this._build(item, chunk, now, motion, local);
            item.stamp = stamp;
            item.ids = chunk.ids;
            item.time = now;
        }
        return item;
    }

    _build (item, chunk, now, motion, local) {
        const s = this.source;
        const {mesh} = item;
        const bands = this.bandsPerChunk;
        const order = [];
        for (let i = 0; i < CHUNK * CHUNK; i++) if (chunk.ids[i] !== 0) order.push(i);
        const bandOf = i => (s.iso ? (i & (CHUNK - 1)) + (i >> CHUNK_SHIFT) : i >> CHUNK_SHIFT);
        if (s.iso) order.sort((a, b) => bandOf(a) - bandOf(b) || (a & (CHUNK - 1)) - (b & (CHUNK - 1)));
        const starts = new Uint32Array(bands + 1);
        const segments = [];
        const layer = [...(s.tint || WHITE), s.opacity];
        const seconds = motion ? (now - motion.epoch) / 1000 : 0;
        let quads = 0;
        item.moving = false;
        mesh.reserve(order.length * 4);
        mesh.extra = this.material || this.relief ? new Float32Array(order.length * 4 * EXTRA_WIDTH) : null;
        mesh.begin();
        for (const i of order) {
            const cell = chunk.ids[i];
            const slot = (cell >>> SLOT_SHIFT) & SLOT;
            const atlas = s.atlases[slot];
            const index = cell & INDEX;
            if (!atlas || !atlas.image || index > atlas.count) continue;
            const column = chunk.cx * CHUNK + (i & (CHUNK - 1));
            const row = chunk.cy * CHUNK + (i >> CHUNK_SHIFT);
            const common = motion && motion.rules.get(cell & TILE);
            const single = local && local.rules.get(i);
            const rules = common && single ? {...common, ...single} : single || common || null;
            this._quad(mesh, atlas, cell, index, column, row, now, layer, rules, seconds);
            if (atlas.frames[index] > 1 || (rules && Object.values(rules).some(rule => rule[2] !== 0))) item.moving = true;
            const last = segments[segments.length - 1];
            if (last && last.slot === slot) last.to = quads + 1;
            else segments.push({slot, from: quads, to: quads + 1});
            quads++;
            starts[bandOf(i) + 1]++;
        }
        for (let k = 1; k <= bands; k++) starts[k] += starts[k - 1];
        item.bands = starts;
        item.segments = segments;
        mesh.end();
    }

    _quad (mesh, atlas, cell, index, column, row, now, layer, rules, seconds) {
        const s = this.source;
        const upright = s.iso || this.staggered;
        const entry = atlas.frameAt(index, now, column, row);
        const [px, py] = [atlas.where[entry * 2], atlas.where[entry * 2 + 1]];
        const [pw, ph] = [atlas.rects[entry * 4 + 2], atlas.rects[entry * 4 + 3]];
        // 图集一个像素在地图上多大。斜着摆的按宽对齐、底边对齐，正着摆的铺满一格
        const kx = s.tileWidth / atlas.tileWidth / atlas.resolution;
        const ky = upright ? kx : s.tileHeight / atlas.tileHeight / atlas.resolution;
        const at = this.place(column, row);
        const lift = upright ? atlas.tileHeight * atlas.resolution * ky - s.tileHeight : 0;
        const x = at[0] + atlas.originX[index] * kx - s.origin[0];
        const y = at[1] + atlas.originY[index] * ky - lift - s.origin[1];
        const w = pw * kx;
        const h = ph * ky;
        const palette = s.palette;
        const tag = ((cell >>> TINT_SHIFT) & TINT) * 4;
        const tint = palette && tag ? [palette[tag], palette[tag + 1], palette[tag + 2], palette[tag + 3]] : WHITE;
        let color = [layer[0] * tint[0], layer[1] * tint[1], layer[2] * tint[2], layer[3] * tint[3]];
        let turn = null;
        if (rules) {
            const phase = cellPhase(column, row);
            const get = (name, otherwise) => animate(rules[name], seconds, phase, otherwise);
            const angle = get('angle', 0) * Math.PI / 180;
            turn = {
                c: Math.cos(angle), n: Math.sin(angle), x: get('x', 0), y: -get('y', 0),
                px: get('pivotX', 0), py: -get('pivotY', 0), sx: get('scaleX', 100) / 100, sy: get('scaleY', 100) / 100
            };
            color[3] *= 1 - get('alpha', 0) / 100;
            if (rules.color) {
                const t = progress(rules.color, seconds, phase);
                const mix = shift => (((rules.color[0] >> shift) & 255) * (1 - t) + ((rules.color[1] >> shift) & 255) * t) / 255;
                color = [color[0] * mix(16), color[1] * mix(8), color[2] * mix(0), color[3]];
            }
        }
        const rgba = packColor(...color);
        if (this.material) {
            const hits = this._hits(atlas, (cell >>> SLOT_SHIFT) & SLOT, index, column, row);
            const region = [px / atlas.atlasWidth, py / atlas.atlasHeight, pw / atlas.atlasWidth, ph / atlas.atlasHeight];
            const about = [...region, column, row, index, entry, 0, 0, hits, cellPhase(column, row)];
            for (let k = 0; k < 4; k++) {
                about[8] = k & 1;
                about[9] = k >> 1;
                mesh.extra.set(about, (mesh.vertexCount + k) * EXTRA_WIDTH);
            }
        } else if (this.relief) {
            const {rects, imageWidth, imageHeight, standing} = atlas;
            const foot = this._foot(column, row, standing[entry] & 2 ? 1.15 : 0.85);
            const turned = (cell & FLIP_H ? 1 : 0) + (cell & FLIP_V ? 2 : 0) + (cell & TRANSPOSE ? 4 : 0) + (standing[entry] & 1 ? 8 : 0);
            const about = [
                px / atlas.atlasWidth, py / atlas.atlasHeight, pw / atlas.atlasWidth, ph / atlas.atlasHeight,
                rects[entry * 4] / imageWidth, rects[entry * 4 + 1] / imageHeight, pw / imageWidth, ph / imageHeight,
                foot[0] - s.origin[0], s.origin[1] - foot[1], turned, this.relief[(cell >>> SLOT_SHIFT) & SLOT]
            ];
            for (let k = 0; k < 4; k++) mesh.extra.set(about, (mesh.vertexCount + k) * EXTRA_WIDTH);
        }
        for (let k = 0; k < 4; k++) {
            const cx = k & 1;
            const cy = k >> 1;
            let u = cell & TRANSPOSE ? cy : cx;
            let v = cell & TRANSPOSE ? cx : cy;
            if (cell & FLIP_H) u = 1 - u;
            if (cell & FLIP_V) v = 1 - v;
            let mx = x + cx * w;
            let my = y + cy * h;
            if (turn) {
                const dx = (cx - 0.5) * w - turn.px;
                const dy = (cy - 0.5) * h - turn.py;
                mx += turn.x + turn.c * dx * turn.sx - turn.n * dy * turn.sy - dx;
                my += turn.y + turn.n * dx * turn.sx + turn.c * dy * turn.sy - dy;
            }
            mesh.vertex(mx, -my, (px + u * pw) / atlas.atlasWidth, (py + v * ph) / atlas.atlasHeight, rgba);
        }
    }

    /** 这一格往下 down 格的正中间在地图坐标的哪里：立着的东西从那儿取光。 */
    _foot (column, row, down) {
        const s = this.source;
        const {tileWidth: w, tileHeight: h} = s;
        const [c, r] = [column + 0.5, row + down];
        if (s.iso) return [(c - r) * w / 2, (c + r) * h / 2];
        if (this.staggered) return [c * w + (row & 1 ? w / 2 : 0), r * s.rowPitch];
        return [c * w, r * h];
    }

    /** 每层效果挑没挑中这一格，按位记。没有挑选条件的都算中。 */
    _hits (atlas, slot, index, column, row) {
        let bits = 0;
        this.material.layers.forEach(({selection: s}, i) => {
            const hit = !s || (s.kind === 'cell' && s.col === column && s.row === row) ||
                (s.kind === 'tile' && s.slot === slot && s.tile === index) || (s.kind === 'tag' && (atlas.flags[index] & s.mask) !== 0);
            if (hit) bits |= 1 << i;
        });
        return bits;
    }

    // ---- 碰到、取色：直接按格子算

    /** 角色坐标里的一点落在哪一格，以及在那一格图上的位置。 */
    _cellAt (x, y) {
        const s = this.source;
        const {tileWidth: w, tileHeight: h} = s;
        const mx = x + s.origin[0];
        const my = s.origin[1] - y;
        let column;
        let row;
        let inside = null; // 等距时格子平面上的位置，碰撞形状按它算
        if (s.iso) {
            const c = mx / w + my / h;
            const r = my / h - mx / w;
            column = Math.floor(c);
            row = Math.floor(r);
            inside = [c - column, r - row];
        } else if (s.orientation === 'stagger') {
            const a = Math.round(mx / w + my / h);
            const b = Math.round(my / h - mx / w);
            const odd = (a + b) & 1;
            const k = (a + b - (odd ? 1 : 2)) / 2;
            column = k - b;
            row = odd ? 2 * k : 2 * k + 1;
        } else if (s.orientation === 'hex') {
            const rf = (my - h / 2) / (h * 0.75);
            const qf = (mx - w / 2) / w - rf / 2;
            let q = Math.round(qf);
            row = Math.round(rf);
            const t = Math.round(-qf - rf);
            const dq = Math.abs(q - qf);
            const dr = Math.abs(row - rf);
            const dt = Math.abs(t + qf + rf);
            if (dq > dr && dq > dt) q = -row - t;
            else if (dr > dt) row = -q - t;
            column = q + (row - (row & 1)) / 2;
        } else {
            column = Math.floor(mx / w);
            row = Math.floor(my / h);
        }
        const chunk = s.getChunk(column >> CHUNK_SHIFT, row >> CHUNK_SHIFT);
        const cell = chunk ? chunk.ids[((row & (CHUNK - 1)) << CHUNK_SHIFT) | (column & (CHUNK - 1))] : 0;
        const atlas = cell && s.atlases[(cell >>> SLOT_SHIFT) & SLOT];
        if (!atlas) return null;
        const [left, top] = this.place(column, row);
        let u = (mx - left) / w;
        let v = (my - top) / h;
        if (s.iso || this.staggered) {
            const tall = atlas.tileHeight / atlas.tileWidth * w;
            v = (tall - h + v * h) / tall;
        } else if (cell & TRANSPOSE) [u, v] = [v, u];
        if (cell & FLIP_H) u = 1 - u;
        if (cell & FLIP_V && !s.iso && !this.staggered) v = 1 - v;
        return {cell, atlas, column, row, u, v, inside, index: cell & INDEX};
    }

    _hit (x, y, picking) {
        const s = this.source;
        if (!s || !s.visible || s.fog || (!picking && !s.collide)) return false;
        const hit = this._cellAt(x, y);
        if (!hit) return false;
        const {atlas, index} = hit;
        if (picking) return atlas.opaqueAt(atlas.frameAt(index, this.stage.tilemap.time, hit.column, hit.row), hit.u, hit.v);
        if ((atlas.flags[index] & s.solidMask) === 0) return false;
        if (this.staggered) return true;
        return hit.inside ? atlas.solidAt(index, ...hit.inside) : atlas.solidAt(index, hit.u, hit.v);
    }

    _color (x, y, out) {
        const s = this.source;
        const hit = s && s.visible && !s.fog && this._cellAt(x, y);
        if (!hit) return 0;
        const rgba = hit.atlas.sample(hit.atlas.frameAt(hit.index, this.stage.tilemap.time, hit.column, hit.row), hit.u, hit.v, [0, 0, 0, 0]);
        if (rgba[3] === 0) return 0;
        for (let k = 0; k < 3; k++) out[k] = rgba[k] * 255 / rgba[3] * (s.tint ? s.tint[k] : 1);
        return rgba[3] / 255 * s.opacity;
    }
}
