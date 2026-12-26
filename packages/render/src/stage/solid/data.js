import {GROUND, KINDS} from './geometry.js';
import {MAX_TRIANGLES} from './mesh.js';

/**
 * 立体造型存成什么样：造型上的 solid: {version: 1, parts: [形体, …]}，形体的字段见 geometry.js。group 是编在哪一组，写组的名字，只有编辑器用。
 *
 * faces[面] 是 {colour, bare, layers: [贴图, …]}，layers 从下往上叠，bare 是底下不垫纯色，图透明的地方就镂空。一张贴图：
 *   costume 本角色的造型 id   x y 图的正中离面的正中多远   sx sy 放大几倍（负的是翻过来）   r 转多少度
 *   repeat 平铺   base 铺满整面的底图，没有就是贴纸
 *   bump 凹凸强几倍，0 是不要   map 凹凸用哪张造型，不给就从图的明暗算
 *   glow 发光：'self' 是整张，或者一张只画了亮处的造型   glowAt always 一直亮 | dark 天黑才亮
 */
export const VERSION = 1;
const MAX_PARTS = 500;
const MAX_POINTS = 400;
const MAX_LAYERS = 16;
const FAR = 20000;

const number = (value, otherwise, low = -FAR, high = FAR) => (Number.isFinite(value) ? Math.max(low, Math.min(high, value)) : otherwise);
const vector = (value, otherwise, low = -FAR) => [0, 1, 2].map(i => number(Array.isArray(value) ? value[i] : undefined, otherwise[i], low));
const text = value => (typeof value === 'string' && value ? value : undefined);
const colour = value => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value : undefined);
/** 没有的键不写出来。 */
const compact = object => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));

const cleanLayer = raw => compact({
    costume: raw.costume, x: number(raw.x, 0), y: number(raw.y, 0),
    sx: number(raw.sx, 1, -1000, 1000) || 1, sy: number(raw.sy, 1, -1000, 1000) || 1, r: number(raw.r, 0),
    repeat: raw.repeat === true || undefined, base: raw.base === true || undefined,
    bump: number(raw.bump, undefined, 0, 4), map: text(raw.map), glow: text(raw.glow), glowAt: raw.glowAt === 'dark' ? 'dark' : undefined
});
const cleanFace = raw => compact({
    colour: colour(raw.colour), bare: raw.bare === true || undefined,
    layers: Array.isArray(raw.layers) ? raw.layers.filter(layer => layer && text(layer.costume)).slice(0, MAX_LAYERS).map(cleanLayer) : undefined
});

const cleanMesh = raw => {
    if (!raw || !text(raw.key) || !text(raw.vertices) || !text(raw.indices) || !Array.isArray(raw.groups)) return undefined;
    let left = MAX_TRIANGLES * 3;
    const groups = raw.groups.filter(group => group && text(group.face)).slice(0, 64).map(({face, first, count}) => {
        const size = number(count, 0, 0, left);
        left -= size;
        return {face, first: number(first, 0, 0, Infinity), count: size};
    });
    return {key: raw.key, span: number(raw.span, 1, 1e-6, 1e6), groups, vertices: raw.vertices, indices: raw.indices};
};

const cleanPart = (raw, i) => {
    const {kind} = raw;
    const path = Array.isArray(raw.path) ? raw.path.slice(0, MAX_POINTS).map(p => [number(p && p[0], 0), number(p && p[1], 0)]) : undefined;
    const axes = Array.isArray(raw.axes) && raw.axes.length === 3 ? raw.axes.map((axis, k) => vector(axis, GROUND[k])) : GROUND;
    return compact({
        id: text(raw.id) || `part${i + 1}`, name: text(raw.name) || kind, kind,
        at: vector(raw.at, [0, 0, 0]), axes, size: vector(raw.size, [32, 32, 32], 0.01),
        sides: Math.round(number(raw.sides, 24, 3, 64)), taper: number(raw.taper, 1, 0, 4), colour: colour(raw.colour) || '#c9cdd6',
        faces: Object.fromEntries(Object.entries(raw.faces || {}).filter(([, face]) => face && typeof face === 'object').map(([name, face]) => [name, cleanFace(face)])),
        group: raw.cut ? undefined : text(raw.group), mirror: raw.mirror === true || undefined, hidden: raw.hidden === true || undefined,
        cut: text(raw.cut), wall: raw.cut ? number(raw.wall, undefined, 0.1) : undefined, on: raw.cut ? text(raw.on) : undefined,
        path: kind === 'outline' ? path : undefined,
        ...(kind === 'voxel' && {
            grid: vector(raw.grid, [0, 0, 0], 0).map(Math.floor), cells: String(raw.cells || ''),
            palette: Array.isArray(raw.palette) ? raw.palette.map(c => colour(c) || '#ff00ff') : []
        }),
        mesh: kind === 'mesh' ? cleanMesh(raw.mesh) : undefined
    });
};

/** 作品会互相传，读进来的每一项都当不可信的检查一遍。不是立体造型时是 null。 */
export const cleanSolid = raw => {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.parts)) return null;
    const parts = raw.parts.filter(part => part && KINDS.includes(part.kind)).slice(0, MAX_PARTS).map(cleanPart).filter(({kind, mesh, path}) => (kind !== 'mesh' || mesh) && (kind !== 'outline' || (path && path.length > 2)));
    const seen = new Set();
    for (const part of parts) {
        // 编号重了的换一个
        while (seen.has(part.id)) part.id += '+';
        seen.add(part.id);
    }
    // 挖在不见了的东西上的坑没有意义
    return {version: VERSION, parts: parts.filter(({cut}) => !cut || parts.some(({id}) => id === cut))};
};
