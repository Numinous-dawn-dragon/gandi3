import {meshOf} from './voxels.js';

/**
 * 立体造型的几何：一件形状有哪些面、每个面在哪、贴图怎么铺。舞台（solids.js）和编辑器共用。这是以前的写法，只给已有作品用，新的在 solid/。
 * 不依赖渲染器别的部分。坐标以角色的脚下为原点：x 往右，y 往里（往北），z 往上，单位和舞台一样。
 *
 * 一件 {type, x, y, z, angle, ...尺寸, faces}：
 *   box     方盒     w 宽 d 深 h 高                面 front side back top
 *   tube    圆筒     r 底半径 r2 顶半径 h 高 n 几边 inside 看得见里面   面 side top
 *   roof    斜顶     w 宽 d 深 h 屋脊多高 eave 出檐 thick 厚 along: x 屋脊左右走 | y 屋脊前后走   面 roof gable edge
 *   stairs  台阶     w 宽 d 深 h 高 n 几级          面 top（踏面） front（立面） side
 *   slope   斜面     w 宽 d 深 h 里边比外边高多少     面 top
 *   panel   一块板   w 宽 h 高，立着，x y 是正中     面 front
 *   quad    四个点   points 左上 右上 左下 右下      面 front
 * 下面三种的外形是从贴图的透明边量出来的，图画成什么样就是什么样：
 *   slab    厚片     w h 图的大小 d 多厚 lie 平躺    面 front（图） edge（边，不给就用图边上的颜色）
 *   lathe   旋转     w 直径 h 高 n 几边              面 side（图，绕竖直的中线转一圈） top
 *   carve   两视图   w 宽 d 深 h 高 round 底有多圆 both 上下都圆 hollow 挖多深 rim 边多厚   面 top（俯视图） side（侧视图） inside
 *   voxel   方块模型 见 voxels.js，颜色在自己的 palette 里，没有面
 * 方盒和方块模型的 x y 是正面底边的正中，圆筒和旋转的是圆心。
 * faces 里每个面是 {图, fit: stretch | repeat, rect: 取图上哪一块 [x y 宽 高]} 或者 {color: '#rrggbb'} 纯色。
 */
export const SIZES = {w: 32, d: 32, h: 32, r: 16};
const FALLBACK = {side: ['front'], back: ['front', 'side'], front: ['side'], top: ['roof'], bottom: ['side', 'front'], roof: ['top', 'front'], gable: ['side', 'front'], edge: ['roof', 'top', 'front']};
const PLAIN = new Set(['top', 'bottom', 'edge']); // 没给图时只取一个颜色，不把正面的画贴上去
/** 外形从哪个面的图上量。 */
export const DRAWN = {slab: 'front', lathe: 'side', carve: 'top'};

const unit = v => {
    const length = Math.hypot(...v) || 1;
    return v.map(n => n / length);
};
const minus = (a, b) => a.map((n, i) => n - b[i]);
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const mix = (a, b, t) => a.map((n, i) => n + (b[i] - n) * t);
const blend = (a, b, t) => a + (b - a) * t;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const number = (value, otherwise) => (Number.isFinite(Number(value)) ? Number(value) : otherwise);

// ---- 从图上量外形

const grids = new WeakMap(); // 像素 → 取过的格子

/** 把图上那一块变成有没有颜色的格子。像素画一个像素一格，别的图细分到够圆滑。 */
const gridOf = ({pixels, width, height, crisp}, rect) => {
    const {data, width: pw, height: ph} = pixels;
    const [rx, ry, rw, rh] = rect || [0, 0, width, height];
    const key = [rx, ry, rw, rh, crisp].join();
    if (!grids.has(data)) grids.set(data, new Map());
    const known = grids.get(data);
    if (known.has(key)) return known.get(key);
    const count = (size, whole, dots) => clamp(Math.round(crisp ? size / whole * dots : size * 2), 1, crisp ? 256 : 160);
    const [cols, rows] = [count(rw, width, pw), count(rh, height, ph)];
    const cells = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            const px = Math.floor((rx + (c + 0.5) / cols * rw) / width * pw);
            const py = Math.floor((ry + (r + 0.5) / rows * rh) / height * ph);
            if (px >= 0 && py >= 0 && px < pw && py < ph && data[(py * pw + px) * 4 + 3] > 100) cells[r * cols + c] = 1;
        }
    }
    const grid = {cols, rows, crisp, on: (c, r) => c >= 0 && r >= 0 && c < cols && r < rows && cells[r * cols + c] === 1};
    known.set(key, grid);
    return grid;
};

/** 去掉几乎在一条直线上的点。 */
const thin = (points, slack) => {
    if (points.length < 3) return points;
    const [a, b] = [points[0], points[points.length - 1]];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    let far = 0;
    let at = 0;
    for (let i = 1; i < points.length - 1; i++) {
        const p = points[i];
        const off = length < 1e-9 ? Math.hypot(p[0] - a[0], p[1] - a[1]) : Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / length;
        if (off > far) [far, at] = [off, i];
    }
    return far <= slack ? [a, b] : [...thin(points.slice(0, at + 1), slack).slice(0, -1), ...thin(points.slice(at), slack)];
};

/** 图的轮廓（包括里面的洞），每圈一串 [u, v]，实心的在走的方向的右手边。 */
const outlineOf = grid => {
    if (grid.outline) return grid.outline;
    const {cols, rows, crisp, on} = grid;
    const next = new Map();
    const edge = (a, b) => {
        const key = a[1] * (cols + 1) + a[0];
        if (!next.has(key)) next.set(key, []);
        next.get(key).push(b);
    };
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            if (!on(c, r)) continue;
            if (!on(c, r - 1)) edge([c, r], [c + 1, r]);
            if (!on(c + 1, r)) edge([c + 1, r], [c + 1, r + 1]);
            if (!on(c, r + 1)) edge([c + 1, r + 1], [c, r + 1]);
            if (!on(c - 1, r)) edge([c, r + 1], [c, r]);
        }
    }
    const loops = [];
    for (const [key, ways] of next) {
        while (ways.length > 0) {
            const start = [key % (cols + 1), Math.floor(key / (cols + 1))];
            let points = [start];
            let at = ways.pop();
            while (at[0] !== start[0] || at[1] !== start[1]) {
                points.push(at);
                at = next.get(at[1] * (cols + 1) + at[0]).pop();
            }
            if (!crisp) {
                // 一格格的台阶磨成曲线
                if (points.length < 8) continue;
                for (let k = 0; k < 3; k++) points = points.map((p, i) => mix(p, points[(i + 1) % points.length], 0.5));
            }
            const half = points.length >> 1;
            const slack = crisp ? 1e-6 : 0.3;
            loops.push([...thin(points.slice(0, half + 1), slack).slice(0, -1), ...thin([...points.slice(half), points[0]], slack).slice(0, -1)].map(([x, y]) => [x / cols, y / rows]));
        }
    }
    return (grid.outline = loops);
};

/** 每一列（或每一行）从哪到哪有颜色：[[在哪, 起, 止]…]，都是 0 到 1。两头的空列去掉。 */
const spansOf = (grid, across) => {
    const [count, depth] = across ? [grid.rows, grid.cols] : [grid.cols, grid.rows];
    const on = across ? (i, k) => grid.on(k, i) : grid.on;
    const out = [];
    for (let i = 0; i < count; i++) {
        let from = -1;
        let to = -1;
        for (let k = 0; k < depth; k++) {
            if (!on(i, k)) continue;
            if (from < 0) from = k;
            to = k + 1;
        }
        if (from >= 0) out.push([(i + 0.5) / count, from / depth, to / depth]);
    }
    if (out.length === 0) return null;
    // 格子量出来的边有半格的跳动，直接拿来转一圈就是一道道棱：和左右几个平均一下，两头不动
    const wide = grid.crisp ? 1 : 3;
    out.splice(0, out.length, ...out.map((span, i) => {
        const near = Math.min(wide, i, out.length - 1 - i);
        const around = out.slice(i - near, i + near + 1);
        return [span[0], ...[1, 2].map(k => around.reduce((sum, one) => sum + one[k], 0) / around.length)];
    }));
    return [[out[0][0] - 0.5 / count, out[0][1], out[0][2]], ...out, [out[out.length - 1][0] + 0.5 / count, out[out.length - 1][1], out[out.length - 1][2]]];
};

/** 从头走到 t（0 到 1）那里的 [在哪, 起, 止]。 */
const along = (spans, t) => {
    const at = blend(spans[0][0], spans[spans.length - 1][0], t);
    const i = clamp(spans.findIndex(span => span[0] >= at), 1, spans.length - 1);
    const [a, b] = [spans[i - 1], spans[i]];
    return mix(a, b, clamp((at - a[0]) / Math.max(1e-9, b[0] - a[0]), 0, 1));
};

// ---- 每种形状列出它的面：[面的名字, 左上, 右上, 左下, 右下, 图上取哪]。取哪是 [u, v, 宽, 高]，或者四个角各自的 [u, v]

const ring = (count, i) => [Math.cos(i / count * Math.PI * 2 - Math.PI / 2), Math.sin(i / count * Math.PI * 2 - Math.PI / 2)];

const SHAPES = {
    box ({w, d, h}) {
        const [l, r] = [-w / 2, w / 2];
        return [
            ['front', [l, 0, h], [r, 0, h], [l, 0, 0], [r, 0, 0]], ['back', [r, d, h], [l, d, h], [r, d, 0], [l, d, 0]],
            ['side', [l, d, h], [l, 0, h], [l, d, 0], [l, 0, 0]], ['side', [r, 0, h], [r, d, h], [r, 0, 0], [r, d, 0]],
            ['top', [l, d, h], [r, d, h], [l, 0, h], [r, 0, h]]
        ];
    },
    tube ({r, r2 = r, h, n = 16, inside}) {
        const count = clamp(Math.round(n), 3, 64);
        const out = [];
        const at = (i, radius, z) => [...ring(count, i).map(k => k * radius), z];
        for (let i = 0; i < count; i++) {
            const span = [i / count, 0, 1 / count, 1];
            if (inside) out.push(['side', at(i + 1, r2, h), at(i, r2, h), at(i + 1, r, 0), at(i, r, 0), span]);
            else out.push(['side', at(i, r2, h), at(i + 1, r2, h), at(i, r, 0), at(i + 1, r, 0), span]);
        }
        // 顶面照着圆切成一片片，图是方的也不会露出角
        const z = inside ? 0 : h;
        const reach = inside ? r : r2;
        const spot = i => ring(count, i).map((k, axis) => 0.5 + (axis ? -k : k) / 2);
        if (reach > 0) for (let i = 0; i < count; i++) out.push(['top', [0, 0, z], [0, 0, z], at(i, reach, z), at(i + 1, reach, z), [[0.5, 0.5], [0.5, 0.5], spot(i), spot(i + 1)]]);
        return out;
    },
    roof ({w, d, h, eave = 0, thick = 4, along: way = 'x'}) {
        // 按屋脊左右走来算，前后走的绕正中转 90 度
        const turned = way === 'y';
        const [wide, deep] = turned ? [d, w] : [w, d];
        const place = ([x, y, z]) => (turned ? [deep / 2 - y, x + wide / 2, z] : [x, y, z]);
        const low = -h * eave / (deep / 2);
        const [l, r, f, b, m] = [-wide / 2 - eave, wide / 2 + eave, -eave, deep + eave, deep / 2];
        const g = wide / 2 - 1; // 山墙往里收一点：下面的墙常常自己画到屋脊，贴在一起会闪
        const out = [
            ['roof', [l, m, h], [r, m, h], [l, f, low], [r, f, low]], ['roof', [r, m, h], [l, m, h], [r, b, low], [l, b, low]],
            ['gable', [-g, m, h], [-g, m, h], [-g, deep, 0], [-g, 0, 0]], ['gable', [g, m, h], [g, m, h], [g, 0, 0], [g, deep, 0]]
        ];
        for (const [p, q] of [[[l, f, low], [r, f, low]], [[r, b, low], [l, b, low]], [[l, m, h], [l, f, low]], [[l, b, low], [l, m, h]], [[r, f, low], [r, m, h]], [[r, m, h], [r, b, low]]]) {
            if (thick > 0) out.push(['edge', p, q, [p[0], p[1], p[2] - thick], [q[0], q[1], q[2] - thick]]);
        }
        return out.map(([name, ...corners]) => [name, ...corners.map(place)]);
    },
    stairs ({w, d, h, n = 6}) {
        const count = clamp(Math.round(n), 1, 64);
        const [l, r] = [-w / 2, w / 2];
        const out = [];
        for (let i = 0; i < count; i++) {
            const [y0, y1, z] = [d * i / count, d * (i + 1) / count, h * (i + 1) / count];
            const low = h * i / count;
            out.push(['top', [l, y1, z], [r, y1, z], [l, y0, z], [r, y0, z]], ['front', [l, y0, z], [r, y0, z], [l, y0, low], [r, y0, low]]);
            out.push(['side', [l, y1, z], [l, y0, z], [l, y1, 0], [l, y0, 0], [1 - (i + 1) / count, 1 - z / h, 1 / count, z / h]]);
            out.push(['side', [r, y0, z], [r, y1, z], [r, y0, 0], [r, y1, 0], [i / count, 1 - z / h, 1 / count, z / h]]);
        }
        return out;
    },
    slope ({w, d, h}) {
        return [['top', [-w / 2, d, h], [w / 2, d, h], [-w / 2, 0, 0], [w / 2, 0, 0]]];
    },
    panel ({w, h}) {
        return [['front', [-w / 2, 0, h], [w / 2, 0, h], [-w / 2, 0, 0], [w / 2, 0, 0]]];
    },
    quad ({points}) {
        return Array.isArray(points) && points.length === 4 ? [['front', ...points]] : [];
    },

    slab ({w, d, h, lie}, look, given) {
        const grid = look('front');
        if (!grid) return lie ? SHAPES.box({w, d: h, h: d}).map(([name, ...rest]) => [name === 'top' ? 'front' : 'edge', ...rest]) : SHAPES.box({w, d, h}).map(([name, ...rest]) => [name === 'front' || name === 'back' ? 'front' : 'edge', ...rest]);
        const put = lie ? ([u, v], k) => [(u - 0.5) * w, (1 - v) * h, d * (1 - k)] : ([u, v], k) => [(u - 0.5) * w, d * k, (1 - v) * h];
        const face = k => [[0, 0], [1, 0], [0, 1], [1, 1]].map(p => put(p, k));
        const [a, b, c, e] = face(1);
        const out = [['front', ...face(0)], ['front', b, a, e, c, [[1, 0], [0, 0], [1, 1], [0, 1]]]];
        for (const loop of outlineOf(grid)) {
            let walked = 0;
            loop.forEach((p, i) => {
                const q = loop[(i + 1) % loop.length];
                const [dx, dy] = [(q[0] - p[0]) * grid.cols, (q[1] - p[1]) * grid.rows];
                const length = Math.hypot(dx, dy) || 1;
                // 往里半格取颜色，不取到透明的
                const inward = s => [s[0] - dy / length * 0.5 / grid.cols, s[1] + dx / length * 0.5 / grid.rows];
                const step = length / Math.max(grid.cols, grid.rows);
                out.push(['edge', put(q, 0), put(p, 0), put(q, 1), put(p, 1), given('edge') ? [walked % 1, 0, step, 1] : [inward(q), inward(p), inward(q), inward(p)]]);
                walked += step;
            });
        }
        return out;
    },
    lathe ({w, h, n = 20}, look, given) {
        const grid = look('side');
        const spans = grid && spansOf(grid, true);
        if (!spans) return SHAPES.tube({r: w / 2, h, n});
        const count = clamp(Math.round(n), 3, 64);
        const [left, right] = [Math.min(...spans.map(s => s[1])), Math.max(...spans.map(s => s[2]))];
        const middle = (left + right) / 2;
        const rows = thin(spans.map(([v, a, b]) => [Math.max(middle - a, b - middle), v]), 0.5 / Math.max(grid.cols, grid.rows));
        const at = (i, [r, v]) => [...ring(count, i).map(k => k * r * w), (1 - v) * h];
        // 图从正面贴上去，后面一半是镜像。往里收一点，边上不取到透明的
        const spot = (i, [r, v]) => [middle + ring(count, i)[0] * Math.max(0, r - 0.6 / grid.cols), clamp(v, spans[1][0], spans[spans.length - 2][0])];
        const out = [];
        for (let k = 0; k < rows.length - 1; k++) {
            for (let i = 0; i < count; i++) {
                const four = [[i, rows[k]], [i + 1, rows[k]], [i, rows[k + 1]], [i + 1, rows[k + 1]]];
                out.push(['side', ...four.map(p => at(...p)), four.map(p => spot(...p))]);
            }
        }
        const [first] = rows;
        const flat = i => ring(count, i).map((k, axis) => 0.5 + (axis ? -k : k) / 2);
        for (let i = 0; first[0] > 0 && i < count; i++) {
            const centre = [0, 0, (1 - first[1]) * h];
            out.push([given('top') ? 'top' : 'side', centre, centre, at(i, first), at(i + 1, first), given('top') ? [[0.5, 0.5], [0.5, 0.5], flat(i), flat(i + 1)] : [[middle, spans[1][0]], [middle, spans[1][0]], spot(i, first), spot(i + 1, first)]]);
        }
        return out;
    },
    carve ({w, d, h, round = 0.6, both, hollow = 0, rim = 2}, look, given) {
        const [above, beside] = [look('top'), look('side')];
        const [plan, wall] = [above && spansOf(above, false), beside && spansOf(beside, false)];
        if (!plan && !wall) return SHAPES.box({w, d, h}).map(([name, ...rest]) => [name === 'top' ? 'top' : 'side', ...rest]);
        const count = clamp(Math.round(w / 3), 10, 40);
        const bands = round > 0 ? 6 : 1;
        const width = t => 1 + clamp(round, 0, 1) * (Math.sqrt(Math.max(0, 1 - (both ? (t * 2 - 1) ** 2 : t * t))) - 1);
        const stations = Array.from({length: count + 1}, (_, i) => {
            const s = i / count;
            const [u, back, front] = plan ? along(plan, s) : [s, 0, 1];
            const [su, high, low] = wall ? along(wall, s) : [s, 0, 1];
            const [y0, y1] = [(1 - front) * d, (1 - back) * d];
            return {x: ((plan ? u : su) - 0.5) * w, u, back, front, su, high, low, middle: (y0 + y1) / 2, half: (y1 - y0) / 2, top: (1 - high) * h, base: (1 - low) * h};
        });
        const inset = beside ? 0.7 / beside.rows : 0;
        const at = (s, side, t) => [s.x, s.middle + side * s.half * width(t), blend(s.top, s.base, t)];
        const onWall = (s, t) => [s.su, clamp(blend(s.high, s.low, t), s.high + inset, Math.max(s.high + inset, s.low - inset))];
        const deck = (s, y) => [s.u, clamp(1 - y / d, s.back + 0.01, Math.max(s.back + 0.01, s.front - 0.01))];
        const out = [];
        const depth = clamp(hollow, 0, 0.95);
        for (let i = 0; i < count; i++) {
            const [a, b] = [stations[i], stations[i + 1]];
            for (let k = 0; k < bands; k++) {
                const [t0, t1] = [k / bands, (k + 1) / bands];
                const uv = [onWall(a, t0), onWall(b, t0), onWall(a, t1), onWall(b, t1)];
                out.push(['side', at(a, -1, t0), at(b, -1, t0), at(a, -1, t1), at(b, -1, t1), uv], ['side', at(b, 1, t0), at(a, 1, t0), at(b, 1, t1), at(a, 1, t1), [uv[1], uv[0], uv[3], uv[2]]]);
            }
            const strip = (name, p, q, r, s) => out.push([name, p, q, r, s, given(name) && name === 'inside' ? [i / count, 0, 1 / count, 1] : [deck(a, p[1]), deck(b, q[1]), deck(a, r[1]), deck(b, s[1])]]);
            if (depth === 0) {
                strip('top', at(a, 1, 0), at(b, 1, 0), at(a, -1, 0), at(b, -1, 0));
                continue;
            }
            const inner = (s, side) => [s.x, s.middle + side * Math.max(0, s.half * width(0) - rim), s.top];
            const floor = (s, side) => [s.x, s.middle + side * Math.max(0, Math.min(s.half * width(0), s.half * width(depth)) - rim), blend(s.top, s.base, depth)];
            strip('top', at(a, 1, 0), at(b, 1, 0), inner(a, 1), inner(b, 1));
            strip('top', inner(a, -1), inner(b, -1), at(a, -1, 0), at(b, -1, 0));
            strip('inside', inner(a, 1), inner(b, 1), floor(a, 1), floor(b, 1));
            strip('inside', inner(b, -1), inner(a, -1), floor(b, -1), floor(a, -1));
            strip('top', floor(a, 1), floor(b, 1), floor(a, -1), floor(b, -1));
        }
        // 两头齐的要封上
        for (const [s, side] of [[stations[0], 1], [stations[count], -1]]) {
            for (let k = 0; s.half > 0.5 && k < bands; k++) {
                const [t0, t1] = [k / bands, (k + 1) / bands];
                out.push(['side', at(s, side, t0), at(s, -side, t0), at(s, side, t1), at(s, -side, t1), [onWall(s, t0), onWall(s, t0), onWall(s, t1), onWall(s, t1)]]);
            }
        }
        return out;
    }
};
export const SHAPE_TYPES = Object.keys(SHAPES);

/** 找到这个面用的图。没单独给的借别的面，顶面这些只借一个颜色。 */
const faceOf = (type, faces, name) => {
    if (faces[name]) return {face: faces[name], plain: false};
    if (DRAWN[type]) {
        // 外形和颜色都来自画好的图：边、内壁就用图上那一处的颜色
        const other = faces[type === 'carve' && name === 'inside' ? 'top' : DRAWN[type]] || Object.values(faces)[0];
        return other ? {face: other, plain: type === 'carve' && name !== 'inside'} : null;
    }
    const other = (FALLBACK[name] || []).find(key => faces[key]);
    const face = other ? faces[other] : faces.all || Object.values(faces)[0];
    if (face && name === 'gable' && !other) return {face, plain: true};
    return face ? {face, plain: PLAIN.has(name) && !(name === 'edge' && faces.roof) && other !== 'top' && other !== 'roof'} : null;
};

/** 图上最有代表性的一个像素：离平均颜色最近的那个，返回它在图上的 [u, v]。 */
export const mainColor = pixels => {
    if (!pixels) return [0.5, 0.5];
    const {data, width, height} = pixels;
    if (pixels.main) return pixels.main;
    const sum = [0, 0, 0];
    let count = 0;
    const step = Math.max(1, Math.floor(width * height / 4000));
    for (let i = 0; i < width * height; i += step) {
        if (data[i * 4 + 3] < 200) continue;
        for (let k = 0; k < 3; k++) sum[k] += data[i * 4 + k];
        count++;
    }
    let best = 0;
    let least = Infinity;
    for (let i = 0; i < width * height; i += step) {
        if (data[i * 4 + 3] < 200) continue;
        const gap = [0, 1, 2].reduce((all, k) => all + Math.abs(data[i * 4 + k] - sum[k] / count), 0);
        if (gap < least) [least, best] = [gap, i];
    }
    return (pixels.main = [(best % width + 0.5) / width, (Math.floor(best / width) + 0.5) / height]);
};

const layVoxels = (shape, emit) => {
    const angle = number(shape.angle, 0) * Math.PI / 180;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const [x, y, z] = [number(shape.x, 0), number(shape.y, 0), number(shape.z, 0)];
    const size = Math.max(0.01, number(shape.size, 1));
    const middle = number(shape.w, 0) / 2;
    const spin = (px, py) => [c * px - s * py, s * px + c * py];
    const put = p => {
        const [px, py] = spin((p[0] - middle) * size, p[1] * size);
        return [x + px, y + py, z + p[2] * size];
    };
    const faces = (shape.palette || []).map(color => ({color}));
    for (const {color, corners, normal, uv: cells} of meshOf(shape)) {
        if (faces[color - 1]) emit({name: 'voxel', face: faces[color - 1], plain: true, corners: corners.map(put), normal: [...spin(normal[0], normal[1]), normal[2]], uv: null, cells});
    }
};

/**
 * 把一件形状摊成一个个四边形。
 * @param {object} shape 见文件开头。
 * @param {function(object): ?{width: number, height: number, crisp: boolean, pixels: ?object}} look 面的图：舞台单位的大小、是不是像素画、像素
 *     {data, width, height}。还没准备好是 null。纯色的面不问。
 * @param {function(object)} emit 收一个四边形 {name 面的名字, face, plain 只用图上一个颜色, corners 左上 右上 左下 右下, normal, uv 四个角在图上的位置}。
 */
export const layShape = (shape, look, emit) => {
    if (shape.type === 'voxel') {
        layVoxels(shape, emit);
        return;
    }
    const make = SHAPES[shape.type];
    if (!make) return;
    const faces = shape.faces || {};
    const angle = number(shape.angle, 0) * Math.PI / 180;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const [x, y, z] = [number(shape.x, 0), number(shape.y, 0), number(shape.z, 0)];
    const put = p => [x + c * p[0] - s * p[1], y + s * p[0] + c * p[1], z + p[2]];
    const gridIn = name => {
        const face = faces[name];
        const picture = face && !face.color ? look(face) : null;
        return picture && picture.pixels ? gridOf(picture, face.rect) : null;
    };
    for (const [name, a, b, d, e, span = [0, 0, 1, 1]] of make({...SIZES, ...shape}, gridIn, key => Boolean(faces[key]))) {
        const found = faceOf(shape.type, faces, name);
        if (!found) continue;
        const [tl, tr, bl, br] = [a, b, d, e].map(put);
        // 按两条对角线定朝向：有两个角重合（三角形）也对。整个塌成一条线的不画
        const facing = cross(minus(br, tl), minus(tr, bl));
        if (Math.hypot(...facing) < 1e-6) continue;
        const {face} = found;
        const base = {name, face, plain: found.plain || Boolean(face.color), corners: [tl, tr, bl, br], normal: unit(facing), uv: null};
        if (base.plain) {
            emit(base);
            continue;
        }
        const picture = look(face);
        if (!picture) continue;
        const {width, height} = picture;
        const [rx, ry, rw, rh] = face.rect || [0, 0, width, height];
        const part = ([u, v]) => [(rx + u * rw) / width, (ry + v * rh) / height];
        const box = (u, v, w, h) => [[u, v], [u + w, v], [u, v + h], [u + w, v + h]].map(part);
        if (span[0].length) {
            emit({...base, uv: span.map(part)});
            continue;
        }
        const flat = Math.hypot(...minus(tr, tl)) < 1e-6;
        const [u, v, w, h] = span;
        if (face.fit !== 'repeat' || flat) {
            // 山墙的尖顶对着图的上边正中
            emit({...base, uv: flat ? [[u + w / 2, v], [u + w / 2, v], [u, v + h], [u + w, v + h]].map(part) : box(u, v, w, h)});
            continue;
        }
        const wide = Math.max(Math.hypot(...minus(tr, tl)), Math.hypot(...minus(br, bl)));
        const tall = Math.max(Math.hypot(...minus(bl, tl)), Math.hypot(...minus(br, tr)));
        const columns = Math.min(64, wide / Math.max(1, rw));
        const rows = Math.min(64, tall / Math.max(1, rh));
        for (let r = 0; r < rows - 1e-3; r++) {
            for (let k = 0; k < columns - 1e-3; k++) {
                const [cw, ch] = [Math.min(1, columns - k), Math.min(1, rows - r)];
                const point = (pu, pv) => mix(mix(tl, tr, pu / columns), mix(bl, br, pu / columns), pv / rows);
                emit({...base, corners: [point(k, r), point(k + cw, r), point(k, r + ch), point(k + cw, r + ch)], uv: box(0, 0, cw, ch)});
            }
        }
    }
};

/** 视线 from + along × t 穿过四边形的哪里：{t, u, v}（u 往右、v 往下，0 到 1），没穿过是 null。 */
export const hitQuad = ([tl, tr, bl, br], from, way) => {
    for (const [o, p, q, spot] of [[tl, tr, bl, (a, b) => [a, b]], [br, bl, tr, (a, b) => [1 - a, 1 - b]]]) {
        const [e1, e2] = [minus(p, o), minus(q, o)];
        const n = cross(way, e2);
        const det = dot(e1, n);
        if (Math.abs(det) < 1e-9) continue;
        const off = minus(from, o);
        const a = dot(off, n) / det;
        const m = cross(off, e1);
        const b = dot(way, m) / det;
        const t = dot(e2, m) / det;
        if (a < -1e-6 || b < -1e-6 || a + b > 1 + 1e-6 || t <= 0) continue;
        const [u, v] = spot(a, b);
        return {t, u, v};
    }
    return null;
};
