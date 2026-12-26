import {VoxelMesh, unpackVoxels} from '../voxels.js';
import {subtract} from './carve.js';
import {readMesh} from './mesh.js';
import {add, cross, dot, sub, unit} from './vector.js';

/**
 * 立体造型的几何：形体 → 多边形 → 挖空 → 左右对称。舞台和立体造型编辑器用同一份，不依赖渲染器别的部分。
 *
 * 坐标以角色的脚下为原点：x 往右，y 往里，z 往上，单位和舞台一样。一个形体有自己的位置 at（底面中心）和
 * 三个方向 axes（第三个是拉起来的方向），size 是在这三个方向上多大。
 *
 *   box 方块   cylinder 圆柱   cone 圆锥   sphere 球   wedge 斜坡   prism 屋顶   outline 画出来的轮廓 path
 *   card 立着的一张图   voxel 搭方块（grid 是三个方向各几格，cells、palette 见 voxels.js）   mesh 导入的模型（格式见 mesh.js）
 *
 * cut 是「挖在哪个形体上」，有它的就不是实体。wall 是掏空：坑的外形跟着被挖的形体走，四周留这么厚的壁，
 * on 是从哪个面往里挖，size[2] 是多深。mirror 是左右各一份。
 */
export const KINDS = ['box', 'cylinder', 'cone', 'sphere', 'wedge', 'prism', 'outline', 'card', 'voxel', 'mesh'];
export const GROUND = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
/** 导入的模型自带展开图，展平以后就当是这么大的一张。 */
export const MESH_SPAN = 100;

export const isRound = kind => kind === 'cylinder' || kind === 'cone' || kind === 'sphere';
/** 能不能在它身上挖。 */
export const isCarvable = kind => kind !== 'voxel' && kind !== 'mesh' && kind !== 'card';
/** 形体自己的坐标 → 整个造型的坐标。 */
export const local = (part, p) => add(add(add(part.at, part.axes[0], p[0]), part.axes[1], p[1]), part.axes[2], p[2]);

// ---- 掏空

const inset = (points, by) => points.map(([x, y], i) => {
    const [px, py] = points[(i + points.length - 1) % points.length];
    const [nx, ny] = points[(i + 1) % points.length];
    const a = Math.hypot(x - px, y - py) || 1;
    const b = Math.hypot(nx - x, ny - y) || 1;
    const n1 = [-(y - py) / a, (x - px) / a];
    const n2 = [-(ny - y) / b, (nx - x) / b];
    const k = by / Math.max(0.3, 1 + n1[0] * n2[0] + n1[1] * n2[1]);
    return [x + (n1[0] + n2[0]) * k, y + (n1[1] + n2[1]) * k];
});

/** 掏空的坑换算成具体的位置和大小。别的形体原样返回。 */
export const settle = (part, parts) => {
    const body = part.wall === undefined ? null : parts.find(({id}) => id === part.cut);
    if (!body) return part;
    const [w, d, h] = body.size;
    const [X, Y, Z] = body.axes;
    const neg = v => v.map(n => -n);
    const less = n => Math.max(1, n - part.wall * 2);
    const deep = part.size[2];
    if (body.kind === 'prism') {
        // 屋顶从山墙往里掏，底下敞开，剩两片一样厚的坡
        const b = d / 2;
        const high = Math.max(0.5, h - part.wall * Math.hypot(b, h) / b);
        const half = b * high / h;
        const left = part.on === 'left';
        return {
            ...part, kind: 'outline', taper: 1, at: local(body, [left ? -w / 2 : w / 2, 0, high / 2]), axes: left ? [Y, Z, X] : [neg(Y), Z, neg(X)],
            size: [half * 2, high, deep], path: [[-half, -high / 2], [half, -high / 2], [0, high / 2]]
        };
    }
    const place = (at, axes, size) => ({...part, kind: body.kind, sides: body.sides, taper: 1, at: local(body, at), axes, size});
    switch (part.on) {
        case 'front': return place([0, -d / 2, h / 2], [X, neg(Z), Y], [less(w), less(h), deep]);
        case 'back': return place([0, d / 2, h / 2], [neg(X), neg(Z), neg(Y)], [less(w), less(h), deep]);
        case 'right': return place([w / 2, 0, h / 2], [Y, neg(Z), neg(X)], [less(d), less(h), deep]);
        case 'left': return place([-w / 2, 0, h / 2], [neg(Y), neg(Z), X], [less(d), less(h), deep]);
        default: {
            const top = place([0, 0, h], [X, neg(Y), neg(Z)], [less(w * body.taper), less(d * body.taper), deep]);
            return body.path ? {...top, path: inset(body.path, part.wall).map(([x, y]) => [x, -y]).reverse()} : top;
        }
    }
};

// ---- 形体 → 多边形

/**
 * 一个多边形：v 是逆时针（从外面看）的顶点 {p 位置, n 朝向, u, v 在展平图上的位置}，n w 是它所在的平面。
 * flip 是左右对称出来的那一份。
 */
const polygon = (v, part, face, extra) => {
    let n = [0, 0, 0];
    for (let i = 0; i < v.length; i++) n = add(n, cross(v[i].p, v[(i + 1) % v.length].p));
    n = unit(n);
    return {v, n, w: dot(n, v[0].p), part, face, flip: false, ...extra};
};

/** 凹多边形切成三角：挖空只认凸的。 */
export const triangulate = points => {
    const left = points.map((_, i) => i);
    const out = [];
    const area = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const ear = i => {
        const [a, b, c] = [left[(i + left.length - 1) % left.length], left[i], left[(i + 1) % left.length]];
        const [p, q, r] = [points[a], points[b], points[c]];
        if (area(p, q, r) <= 0) return null;
        const blocked = left.some(k => k !== a && k !== b && k !== c && area(p, q, points[k]) >= 0 && area(q, r, points[k]) >= 0 && area(r, p, points[k]) >= 0);
        return blocked ? null : [a, b, c];
    };
    while (left.length > 3) {
        const at = left.findIndex((_, i) => ear(i));
        // 自己和自己交叉的轮廓切不完，剩下的不要
        if (at < 0) return out;
        out.push(ear(at));
        left.splice(at, 1);
    }
    out.push([...left]);
    return out;
};

const X = [1, 0, 0];
const Y = [0, 1, 0];
const Z = [0, 0, 1];
const BACK = [-1, 0, 0];
const TOWARD = [0, -1, 0];

/** 收形体的面。flat 是平的面：corners 是形体自己的坐标，right、up 是这个面上的右和上。 */
class Faces {
    constructor (part) {
        this.part = part;
        this.polys = [];
        this.surfs = {};
    }

    turn (n) {
        const {axes} = this.part;
        return add(add(axes[0].map(k => k * n[0]), axes[1], n[1]), axes[2], n[2]);
    }

    flat (face, corners, right, up, pieces = [corners.map((_, i) => i)]) {
        const us = corners.map(c => dot(c, right));
        const vs = corners.map(c => dot(c, up));
        const l = Math.min(...us);
        const t = Math.max(...vs);
        const n = unit(cross(right, up));
        const k = dot(corners[0], n);
        this.surfs[face] = {
            W: Math.max(...us) - l, H: t - Math.min(...vs), curved: false,
            at: (u, v) => add(add(right.map(a => a * (l + u)), up, t - v), n, k)
        };
        const normal = this.turn(n);
        for (const piece of pieces) {
            this.polys.push(polygon(piece.map(i => ({p: local(this.part, corners[i]), n: normal, u: us[i] - l, v: t - vs[i]})), this.part.id, face));
        }
    }
}

/** 斜着的面，往上是哪边。 */
const lean = (x, y, z) => unit([x, y, z]);

const grids = new Map(); // 存的文字 → 拼好的面。同一个模型只拼一次
const meshOfText = ({grid, cells, palette = []}) => {
    const size = `${grid},${palette.length}`;
    const known = grids.get(cells);
    if (known && known.size === size) return known.mesh;
    const mesh = new VoxelMesh(unpackVoxels({w: grid[0], d: grid[1], h: grid[2], cells, palette}));
    if (grids.size >= 32) grids.delete(grids.keys().next().value);
    grids.set(cells, {size, mesh});
    return mesh;
};
const turned = new WeakMap(); // 一块面 → 摆到空间里的多边形
/** 方块模型的面，一块块的。raw 是正在搭的半成品：格子直接给，不用先写成文字。 */
const voxelChunks = part => {
    const {id, at, axes, size, raw, palette = []} = part;
    const mesh = raw ? raw.mesh : meshOfText(part);
    const {w, d, h} = mesh.grid;
    const scale = [size[0] / w, size[1] / d, size[2] / h];
    // 正在搭的只会往后面加颜色，前面的不变
    const key = JSON.stringify([id, at, axes, size, raw ? 0 : palette]);
    return mesh.chunks.map(chunk => {
        const known = turned.get(chunk);
        if (known && known.key === key) return known.polys;
        const turn = n => add(add(axes[0].map(k => k * n[0]), axes[1], n[1]), axes[2], n[2]);
        const normal = turn(chunk[0].normal);
        const put = ([x, y, z], [u, v]) => ({p: local(part, [x * scale[0] - size[0] / 2, y * scale[1] - size[1] / 2, z * scale[2]]), n: normal, u, v});
        const polys = chunk.map(({color, corners, uv}) => polygon([2, 3, 1, 0].map(i => put(corners[i], uv[i])), id, 'all', {colour: palette[color - 1]}));
        turned.set(chunk, {key, polys});
        return polys;
    });
};

const BUILD = {
    box (faces, {size: [w, d, h], taper}) {
        const [a, b] = [w / 2, d / 2];
        const [p, q] = [a * taper, b * taper];
        faces.flat('front', [[-a, -b, 0], [a, -b, 0], [p, -q, h], [-p, -q, h]], X, lean(0, b - q, h));
        faces.flat('back', [[a, b, 0], [-a, b, 0], [-p, q, h], [p, q, h]], BACK, lean(0, q - b, h));
        faces.flat('right', [[a, -b, 0], [a, b, 0], [p, q, h], [p, -q, h]], Y, lean(p - a, 0, h));
        faces.flat('left', [[-a, b, 0], [-a, -b, 0], [-p, -q, h], [-p, q, h]], TOWARD, lean(a - p, 0, h));
        if (taper > 0.01) faces.flat('top', [[-p, -q, h], [p, -q, h], [p, q, h], [-p, q, h]], X, Y);
        faces.flat('bottom', [[-a, b, 0], [a, b, 0], [a, -b, 0], [-a, -b, 0]], X, TOWARD);
    },
    wedge (faces, {size: [w, d, h]}) {
        const [a, b] = [w / 2, d / 2];
        faces.flat('slope', [[-a, -b, 0], [a, -b, 0], [a, b, h], [-a, b, h]], X, lean(0, d, h));
        faces.flat('back', [[a, b, 0], [-a, b, 0], [-a, b, h], [a, b, h]], BACK, Z);
        faces.flat('left', [[-a, b, 0], [-a, -b, 0], [-a, b, h]], TOWARD, Z);
        faces.flat('right', [[a, -b, 0], [a, b, 0], [a, b, h]], Y, Z);
        faces.flat('bottom', [[-a, b, 0], [a, b, 0], [a, -b, 0], [-a, -b, 0]], X, TOWARD);
    },
    prism (faces, {size: [w, d, h]}) {
        const [a, b] = [w / 2, d / 2];
        faces.flat('front', [[-a, -b, 0], [a, -b, 0], [a, 0, h], [-a, 0, h]], X, lean(0, b, h));
        faces.flat('back', [[a, b, 0], [-a, b, 0], [-a, 0, h], [a, 0, h]], BACK, lean(0, -b, h));
        faces.flat('left', [[-a, b, 0], [-a, -b, 0], [-a, 0, h]], TOWARD, Z);
        faces.flat('right', [[a, -b, 0], [a, b, 0], [a, 0, h]], Y, Z);
        faces.flat('bottom', [[-a, b, 0], [a, b, 0], [a, -b, 0], [-a, -b, 0]], X, TOWARD);
    },
    card (faces, {size: [w, , h]}) {
        // 正反两面隔开一点点，不然两张图叠在同一处会闪
        const [a, b] = [w / 2, 0.1];
        faces.flat('front', [[-a, -b, 0], [a, -b, 0], [a, -b, h], [-a, -b, h]], X, Z);
        faces.flat('back', [[a, b, 0], [-a, b, 0], [-a, b, h], [a, b, h]], BACK, Z);
    },
    outline (faces, {size: [, , h], path}) {
        if (!path || path.length < 3) return;
        const pieces = triangulate(path);
        faces.flat('top', path.map(([x, y]) => [x, y, h]), X, Y, pieces);
        faces.flat('bottom', path.map(([x, y]) => [x, y, 0]), X, TOWARD, pieces.map(piece => [...piece].reverse()));
        path.forEach(([x, y], i) => {
            const [x2, y2] = path[(i + 1) % path.length];
            faces.flat(`side${i}`, [[x, y, 0], [x2, y2, 0], [x2, y2, h], [x, y, h]], unit([x2 - x, y2 - y, 0]), Z);
        });
    },
    voxel (faces, part) {
        const {size: [w, d, h]} = part;
        faces.surfs.all = {W: w, H: h, curved: false, at: (u, v) => [u - w / 2, -d / 2, h - v]};
        for (const chunk of voxelChunks(part)) for (const poly of chunk) faces.polys.push(poly);
    },
    mesh (faces, part) {
        const {size: [w, d, h]} = part;
        const {at, normals, uvs, indices, groups} = readMesh(part.mesh);
        const vertex = i => ({
            p: local(part, [(at[i * 3] - 0.5) * w, (at[i * 3 + 1] - 0.5) * d, at[i * 3 + 2] * h]),
            // 三个方向缩放不一样时，朝向要反着缩放才还垂直于面
            n: faces.turn(unit([normals[i * 3] / w, normals[i * 3 + 1] / d, normals[i * 3 + 2] / h])),
            u: uvs[i * 2] * MESH_SPAN, v: uvs[i * 2 + 1] * MESH_SPAN
        });
        for (const {face, first, count} of groups) {
            faces.surfs[face] = {W: MESH_SPAN, H: MESH_SPAN, curved: false, mapped: true, at: () => [0, 0, 0]};
            for (let i = first; i + 2 < first + count; i += 3) {
                faces.polys.push(polygon([indices[i], indices[i + 1], indices[i + 2]].map(vertex), part.id, face));
            }
        }
    }
};

/** 圆柱、圆锥、球。接缝放在背后，展平图的正中就是正面。rough 是拖动时先凑合着画的粗一档。 */
const buildRound = (faces, {kind, size: [w, d, h], sides, taper}, rough) => {
    const [a, b] = [w / 2, d / 2];
    const ball = kind === 'sphere';
    const count = rough && ball ? Math.min(sides, 16) : sides;
    const smooth = count >= 12;
    const rings = ball ? (rough ? 6 : 12) : 1;
    const top = kind === 'cone' ? 0 : taper;
    const W = Math.PI * (a + b);
    const H = ball ? Math.PI * h / 2 : Math.hypot((1 - top) * (a + b) / 2, h);
    const angle = i => Math.PI / 2 - Math.PI / count + i * 2 * Math.PI / count;
    const spot = (t, s) => {
        const r = ball ? Math.sin(s * Math.PI) : top + (1 - top) * s;
        return [Math.cos(t) * a * r, Math.sin(t) * b * r, ball ? h / 2 + Math.cos(s * Math.PI) * h / 2 : h * (1 - s)];
    };
    const facing = (t, s) => (ball ?
        unit([Math.cos(t) * Math.sin(s * Math.PI) / a, Math.sin(t) * Math.sin(s * Math.PI) / b, Math.cos(s * Math.PI) * 2 / h]) :
        unit([Math.cos(t) / a, Math.sin(t) / b, (1 - top) / h]));
    const name = ball ? 'all' : 'side';
    faces.surfs[name] = {W, H, curved: true, at: (u, v) => spot(Math.PI / 2 + u / W * 2 * Math.PI, Math.max(0, Math.min(1, v / H)))};
    for (let j = 0; j < rings; j++) {
        const [s0, s1] = [j / rings, (j + 1) / rings];
        for (let i = 0; i < count; i++) {
            const [t0, t1] = [angle(i), angle(i + 1)];
            const at = (t, s, k) => ({p: local(faces.part, spot(t, s)), n: faces.turn(facing(smooth ? t : (t0 + t1) / 2, s)), u: (k - 0.5) / count * W, v: s * H});
            const four = [at(t0, s1, i), at(t1, s1, i + 1), at(t1, s0, i + 1), at(t0, s0, i)];
            // 尖的那头只有三个角
            const tip = (ball || top < 0.001) && j === 0;
            const tail = ball && j === rings - 1;
            faces.polys.push(polygon(tip ? four.slice(0, 3) : tail ? [four[0], four[2], four[3]] : four, faces.part.id, name));
        }
    }
    if (ball) return;
    const rim = (r, z) => Array.from({length: count}, (_, i) => [Math.cos(angle(i)) * a * r, Math.sin(angle(i)) * b * r, z]);
    if (top > 0.001) faces.flat('top', rim(top, h), X, Y);
    faces.flat('bottom', rim(1, 0).reverse(), X, TOWARD);
};

/** 一个形体的所有多边形，和每个面展平以后多大（surfs）。 */
export const build = (part, rough = false) => {
    const faces = new Faces(part);
    if (isRound(part.kind)) buildRound(faces, part, rough);
    else BUILD[part.kind](faces, part);
    return {polys: faces.polys, surfs: faces.surfs};
};

export const mirrored = polys => polys.map(poly => ({
    ...poly, flip: !poly.flip, n: [-poly.n[0], poly.n[1], poly.n[2]],
    v: poly.v.map(x => ({...x, p: [-x.p[0], x.p[1], x.p[2]], n: [-x.n[0], x.n[1], x.n[2]]})).reverse()
}));

// ---- 整个造型

const alike = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((one, i) => alike(one, b[i])));
/** 外形一不一样：贴图、颜色、名字不算。 */
const SHAPE = ['id', 'kind', 'at', 'axes', 'size', 'sides', 'taper', 'mirror', 'cut', 'path', 'grid', 'cells', 'palette', 'raw'];
const sameShape = (a, b) => a === b || (SHAPE.every(key => alike(a[key], b[key])) && (a.mesh && a.mesh.key) === (b.mesh && b.mesh.key));

/** 记着每个形体上次拼好的样子：拖一个的时候别的不用重算，没变的还是原来那个数组。 */
export class Builder {
    constructor () {
        this.known = new Map();
        /** 上次拼出来的面，一块块的。 */
        this.chunks = [];
    }

    _find (all, rough) {
        const known = this.known.get(all[0].id);
        return known && known.rough === rough && known.all.length === all.length && known.all.every((one, i) => sameShape(one, all[i])) ? known : null;
    }

    /**
     * @param {Array<object>} parts 换算过（见 settle）的形体。
     * @param {boolean} rough 变了的先凑合着画粗一档。
     * @param {Builder} other 和它那里一样的直接拿来用。
     */
    build (parts, rough = false, other = null) {
        const next = new Map();
        this.chunks = [];
        for (const body of parts) {
            if (body.cut || body.hidden) continue;
            const all = [body, ...parts.filter(({cut, hidden}) => cut === body.id && !hidden)];
            const known = (other && other._find(all, false)) || this._find(all, rough) || {rough, chunks: this._one(body, all.slice(1), rough)};
            next.set(body.id, {rough: known.rough, chunks: known.chunks, all});
            for (const chunk of known.chunks) this.chunks.push(chunk);
        }
        this.known = next;
        return this.chunks.length === 1 ? this.chunks[0] : this.chunks.flat();
    }

    _one (body, cuts, rough) {
        if (body.kind === 'voxel') {
            const chunks = voxelChunks(body);
            return body.mirror ? chunks.concat(chunks.map(mirrored)) : chunks;
        }
        let {polys} = build(body, rough);
        for (const cut of isCarvable(body.kind) ? cuts : []) {
            const tool = build(cut, rough).polys;
            polys = subtract(polys, tool);
            if (cut.mirror) polys = subtract(polys, mirrored(tool));
        }
        return [body.mirror ? polys.concat(mirrored(polys)) : polys];
    }
}

/** 装下所有面的盒子，什么都没有是 null。 */
export const boxOf = polys => {
    if (polys.length === 0) return null;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const {v} of polys) {
        for (const {p} of v) {
            for (let i = 0; i < 3; i++) {
                if (p[i] < min[i]) min[i] = p[i];
                if (p[i] > max[i]) max[i] = p[i];
            }
        }
    }
    return {min, max};
};

/** 视线最先碰到哪个面：{part, face, p, n, u, v, flip, t}。背对着的不算。 */
export const pick = (polys, from, way, only = null) => {
    let best = null;
    for (const poly of polys) {
        const k = dot(poly.n, way);
        if (k >= -1e-9 || (only && !only(poly))) continue;
        const t = (poly.w - dot(poly.n, from)) / k;
        if (t <= 0 || (best && t >= best.t)) continue;
        const at = add(from, way, t);
        for (let i = 1; i < poly.v.length - 1; i++) {
            const [a, b, c] = [poly.v[0], poly.v[i], poly.v[i + 1]];
            const total = dot(cross(sub(b.p, a.p), sub(c.p, a.p)), poly.n);
            if (Math.abs(total) < 1e-9) continue;
            const wa = dot(cross(sub(b.p, at), sub(c.p, at)), poly.n) / total;
            const wb = dot(cross(sub(c.p, at), sub(a.p, at)), poly.n) / total;
            const wc = 1 - wa - wb;
            if (wa < -1e-5 || wb < -1e-5 || wc < -1e-5) continue;
            best = {part: poly.part, face: poly.face, p: at, n: poly.n, u: a.u * wa + b.u * wb + c.u * wc, v: a.v * wa + b.v * wb + c.v * wc, flip: poly.flip, t};
            break;
        }
    }
    return best;
};

// ---- 贴图

/**
 * 一张图在一个多边形的几个角上取哪里（0 到 1）。skin {x y 图的正中离面的正中多远, sx sy 放大几倍, r 转多少度}，
 * width、height 是图在舞台上多大。
 */
export const uvOf = (skin, surf, width, height, poly) => {
    const angle = -skin.r * Math.PI / 180;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    // 圆的侧面首尾相接：贴纸跨过背后的接缝也不断
    const middle = poly.v.reduce((sum, {u}) => sum + u, 0) / poly.v.length;
    const shift = !skin.repeat && surf.curved ? Math.round((middle - surf.W / 2 - skin.x) / surf.W) * surf.W : 0;
    return poly.v.map(({u, v}) => {
        const a = u - shift - surf.W / 2 - skin.x;
        const b = v - surf.H / 2 - skin.y;
        return [(a * c - b * s) / (width * skin.sx) + 0.5, (a * s + b * c) / (height * skin.sy) + 0.5];
    });
};
