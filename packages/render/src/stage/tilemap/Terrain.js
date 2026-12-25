import {Solid} from '../../core/Solid';
import {IMAGE_WIDTH} from '../../core/Images';

const SLOT_SHIFT = 16;

/**
 * 地图的高低：每层自己有多高，叠起来就是一张高度图；高低相接的地方自动长出侧面。
 * 只有斜着看、而且真有哪层不在 0 高度时才算。
 */
export class Terrain {
    constructor (stage) {
        this.stage = stage;
        this.seen = new Map(); // 世界 → 上次照着算的样子
    }

    /** @param {Map<World, Array<{source, drawable}>>} layers 每个世界里看得见的地图层，从下到上。 */
    update (layers) {
        for (const world of this.stage.allWorlds()) {
            const list = (layers.get(world) || []).filter(({source}) => !source.fog && source.orientation === 'ortho');
            const raised = list.some(({source}) => source.height);
            if (!raised) {
                if (this.seen.delete(world)) this._level(world);
                continue;
            }
            const stamp = list.map(({source, drawable: {x, y}}) => [
                source.height, source.side, source.sideSkin, this._image(source.sideSkin), source.stamp, x, y, source.atlases.map(atlas => (atlas ? atlas.version : 0)).join('.')
            ].join()).join('|');
            if (this.seen.get(world) === stamp) continue;
            this.seen.set(world, stamp);
            this._build(world, list);
        }
    }

    _image (skin) {
        return skin === null || skin === undefined ? 0 : this.stage.imageOf(skin);
    }

    _level ({ground}) {
        ground.set(0, 0, 1, 1, 1, 1, new Float32Array(1));
        ground.walls = null;
    }

    _build (world, list) {
        // 一个世界里通常只有一张地图；有几张时以有高低的那张为准
        const {source: main, drawable} = list.find(({source}) => source.height);
        const same = list.filter(item => item.source.map === main.map);
        const {tileWidth: w, tileHeight: h} = main;
        const [cols, rows] = [main.map.cols, main.map.rows];
        const [ox, oy] = main.origin;
        const left = drawable.x - ox;
        const top = drawable.y + oy;
        const heights = new Float32Array(cols * rows).fill(NaN);
        const owner = new Array(cols * rows).fill(null);
        for (const {source} of same) {
            const height = source.height || 0;
            for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                    const at = r * cols + c;
                    if (!source.cellAt(c, r) || heights[at] > height) continue;
                    heights[at] = height;
                    owner[at] = source;
                }
            }
        }
        const data = new Float32Array(cols * rows);
        for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) data[(rows - 1 - r) * cols + c] = heights[r * cols + c] || 0;
        world.ground.set(left, top - rows * h, w, h, cols, rows, data);
        world.ground.walls = this._walls(world.ground.walls || new Solid(), {heights, owner, cols, rows, left, top, w, h});
        world.version++;
    }

    _walls (solid, {heights, owner, cols, rows, left, top, w, h}) {
        const at = (c, r) => (c >= 0 && r >= 0 && c < cols && r < rows ? heights[r * cols + c] : NaN);
        solid.begin();
        for (let r = 0; r < rows; r++) {
            for (let c = 0; c < cols; c++) {
                const source = owner[r * cols + c];
                if (!source || source.side === '_none_') continue;
                const z = at(c, r);
                const [x0, x1, y0, y1] = [left + c * w, left + (c + 1) * w, top - (r + 1) * h, top - r * h];
                for (const [low, a, b, normal, along] of [
                    [at(c, r + 1), [x0, y0], [x1, y0], [0, -1, 0], c], [at(c - 1, r), [x0, y1], [x0, y0], [-1, 0, 0], r],
                    [at(c + 1, r), [x1, y0], [x1, y1], [1, 0, 0], r + 3], [at(c, r - 1), [x1, y1], [x0, y1], [0, 1, 0], c]
                ]) {
                    if (!(low < z)) continue;
                    const cell = source.cellAt(c, r);
                    this._wall(solid, source, cell, a, b, z, low, normal, along, normal[0] === 0 ? w : h);
                }
            }
        }
        solid.end();
        solid.reach = Infinity;
        return solid;
    }

    /** 一格宽的一段侧面。给了侧面造型就横着接着贴、从上沿往下取，没给就用这一格瓦片自己的图。 */
    _wall (solid, source, cell, a, b, high, low, normal, along, wide) {
        const {stage} = this;
        const corners = (from, to) => [[...a, from], [...b, from], [...a, to], [...b, to]];
        const image = this._image(source.sideSkin);
        if (image) {
            const row = image * IMAGE_WIDTH;
            const [width, height] = [stage.images.table.data[row + 5], stage.images.table.data[row + 6]];
            const u = (along * wide % width + width) % width / width;
            // 比图还高的墙，图竖着重复
            for (let z = high; z > low + 1e-3; z -= height) {
                const next = Math.max(low, z - height);
                solid.quad(corners(z, next), normal, [u, 0, Math.min(1, wide / width), (z - next) / height], image, 0, stage.images.surfaces.has(image));
            }
            return;
        }
        const atlas = source.atlases[(cell >>> SLOT_SHIFT) & 0x3f];
        if (!atlas || !atlas.image) return;
        const index = cell & 0xffff;
        const rect = [atlas.where[index * 2] / atlas.atlasWidth, atlas.where[index * 2 + 1] / atlas.atlasHeight, atlas.rects[index * 4 + 2] / atlas.atlasWidth, atlas.rects[index * 4 + 3] / atlas.atlasHeight];
        for (let z = high; z > low + 1e-3; z -= wide) {
            const next = Math.max(low, z - wide);
            solid.quad(corners(z, next), normal, [rect[0], rect[1], rect[2], rect[3] * (z - next) / wide], atlas.image, 0, true);
        }
    }
}
