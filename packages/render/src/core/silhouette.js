/**
 * 物体投在地面（或后墙）上的影子：每盏灯、每个物体各一个凸多边形。
 * 物体占着 z0 到 z1 这一段高度，影子就是它在这两个高度上的投影合起来的凸包。
 */

/** 物体高过灯的这个比例，影子就当成无限长。 */
const NEAR_LAMP = 0.95;
/** 立着的东西没说多厚时：较短那边的这个比例，至少这么多。 */
const DEPTH = 0.35;
const MIN_DEPTH = 4;
/** 立着的东西从脚下这一条地面取光，它自己的影子要让开这一条。 */
const FOOT_FRONT = 6;
const FOOT_BEHIND = 4;
const MAX_CORNERS = 32;
/** 灯挂在立着的东西头顶时，影子会糊成脚下一团，按距离淡掉。 */
const OVERHEAD = 12;

/** 影子落在谁身上：悬空的只落在贴着地面的东西上；着地的两种都落，但让开自己脚下。 */
export const FLOATING = 1;
export const GROUNDED = 2;
export const UPRIGHT = 3;

const smoothstep = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
};

/** 逆时针的凸包，单调链。 */
export const hullOf = points => {
    const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = list => {
        const out = [];
        for (const p of list) {
            while (out.length > 1) {
                const [ax, ay] = out[out.length - 2];
                const [bx, by] = out[out.length - 1];
                if ((bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax) > 1e-9) break;
                out.pop();
            }
            out.push(p);
        }
        out.pop();
        return out;
    };
    return [...half(sorted), ...half(sorted.reverse())];
};

const boxOf = points => {
    const xs = points.map(p => p[0]);
    const ys = points.map(p => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};

/** 面积重心，和一样大的圆的半径。 */
const middleOf = corners => {
    let [area, x, y] = [0, 0, 0];
    corners.forEach(([ax, ay], i) => {
        const [bx, by] = corners[(i + 1) % corners.length];
        const part = ax * by - bx * ay;
        area += part;
        x += (ax + bx) * part;
        y += (ay + by) * part;
    });
    return [x / area / 3, y / area / 3, Math.sqrt(area / 2 / Math.PI)];
};

/** 把一个挡光的多边形整理成好投影的样子。 */
export const standing = ({points, z0, depth, z1, upright, base, thickness}, view) => {
    const all = [];
    for (let i = 0; i < points.length; i += 2) all.push([points[i], points[i + 1]]);
    let corners = hullOf(all);
    if (corners.length < 3) return null;
    const step = Math.ceil(corners.length / MAX_CORNERS);
    if (step > 1) corners = corners.filter((_, i) => i % step === 0);
    const box = boxOf(corners);
    const [x, y, radius] = middleOf(corners);
    const low = Math.max(0, Number(z0 ?? depth) || 0);
    const top = Number(z1);
    const shape = {
        corners, low, high: Number.isFinite(top) ? Math.max(low, top) : low, upright: Boolean(upright) && view !== 'side',
        x, y, radius, foot: null, base: 0, back: 0, box
    };
    if (!shape.upright) {
        if (low < 0.5) shape.foot = corners;
        return shape;
    }
    shape.base = Number.isFinite(base) ? Math.min(box[1], base) : box[1];
    shape.back = thickness > 0 ? thickness : Math.max(Math.min(box[2] - box[0], box[3] - box[1]) * DEPTH, MIN_DEPTH);
    shape.y = shape.base + shape.back / 2;
    const [left, right, front, behind] = [box[0] - 3, box[2] + 3, shape.base - FOOT_FRONT, shape.base + FOOT_BEHIND];
    shape.foot = [[left, front], [right, front], [right, behind], [left, behind]];
    return shape;
};

/** 一个立着的角色可能由几块拼成（树干、树冠）：脚下那条按整个角色算，才不会站在自己的影子里。 */
export const oneFigure = shapes => {
    const figures = new Map();
    for (const {owner, solid} of shapes) {
        if (!solid.upright || owner === undefined) continue;
        if (figures.has(owner)) figures.get(owner).push(solid);
        else figures.set(owner, [solid]);
    }
    for (const parts of figures.values()) {
        if (parts.length < 2) continue;
        const corners = parts.flatMap(part => part.foot);
        const [left, front, right] = boxOf(corners);
        const behind = front + FOOT_FRONT + FOOT_BEHIND;
        for (const part of parts) part.foot = [[left, front], [right, front], [right, behind], [left, behind]];
    }
};

/** 高度 z 上、正下方是 (x, y) 的每个点，在两个高度各来一份。 */
const lift = ({corners, low, high, upright, base, back}) => {
    if (!upright) return corners.flatMap(([x, y]) => [[x, y, low], [x, y, high]]);
    return corners.flatMap(([x, y]) => [[x, base, y - base], [x, base + back, y - base]]);
};

const kindOf = shape => {
    if (shape.upright) return UPRIGHT;
    return shape.low < 0.5 ? GROUNDED : FLOATING;
};

/** 一盏灯（脚下在 x, y，高 lamp）照着这个物体的影子，没有就是 null。 */
export const fromLamp = (shape, x, y, lamp, size) => {
    if (shape.low >= lamp * NEAR_LAMP) return null;
    const reach = z => lamp / (lamp - Math.min(z, lamp * NEAR_LAMP));
    let keep = 1;
    if (shape.upright) {
        const [left, front, right, behind] = boxOf(shape.foot);
        const aside = Math.hypot(Math.max(left - x, 0, x - right), Math.max(front - y, 0, y - behind));
        const tall = (shape.box[3] - shape.base) / lamp;
        keep = 1 - (1 - smoothstep(0, OVERHEAD, aside)) * smoothstep(0.6, 0.85, tall);
        if (keep < 0.01) return null;
    }
    const corners = hullOf(lift(shape).map(([px, py, z]) => [x + (px - x) * reach(z), y + (py - y) * reach(z)]));
    // 影子从物体边上开始发虚；灯就在它头顶时，从它自己的半径算起
    const sharp = Math.max(1, shape.upright ? 0 : shape.radius, Math.hypot(shape.x - x, shape.y - y));
    const least = shape.foot ? 0 : size * (reach(shape.low) - 1);
    return {corners, foot: shape.foot, kind: kindOf(shape), origin: [x, y], heading: [keep, 0], soft: [0, size / sharp, sharp, least]};
};

/** 太阳（方向 dx, dy 朝着太阳，仰角 elevation）下的影子。longest：最长到多远。 */
export const fromSun = (shape, dx, dy, elevation, size, longest) => {
    const rise = Math.max(Math.tan(elevation), 0.05);
    const slide = z => Math.min(z / rise, longest);
    if (!shape.upright && shape.high <= 0) return null;
    const corners = hullOf(lift(shape).map(([x, y, z]) => [x - dx * slide(z), y - dy * slide(z)]));
    const rate = Math.tan(size) / Math.max(Math.cos(elevation), 0.05);
    const edge = shape.upright ? 0 : Math.max(...shape.corners.map(([x, y]) => (shape.x - x) * dx + (shape.y - y) * dy));
    const least = shape.foot ? 0 : rate * slide(shape.low);
    return {corners, foot: shape.foot, kind: kindOf(shape), origin: [shape.x, shape.y], heading: [-dx, -dy], soft: [1, rate, edge, least]};
};

/** 每行 8 个数：头两行是范围、起点、软边，后面一行放两条边 [外法线 x, y, 距离, 0]。 */
export const CAST_WIDTH = 8;

/** 写进表里，从 row 行起。返回下一个空行；影子根本不碰 view 就不写，返回 row。 */
export const writeCast = (table, row, cast, view) => {
    const {corners, foot, kind, origin, heading, soft} = cast;
    if (corners.length < 3) return row;
    const box = boxOf(corners);
    const widest = Math.max(soft[3], ...corners.map(([x, y]) => {
        const dx = x - origin[0];
        const dy = y - origin[1];
        return soft[1] * ((soft[0] ? dx * heading[0] + dy * heading[1] : Math.hypot(dx, dy)) - soft[2]);
    })) + 1;
    const bounds = [box[0] - widest, box[1] - widest, box[2] + widest, box[3] + widest];
    if (bounds[0] > view[2] || bounds[2] < view[0] || bounds[1] > view[3] || bounds[3] < view[1]) return row;
    const edges = [];
    for (const ring of [corners, foot || []]) {
        ring.forEach(([x, y], i) => {
            const [nx, ny] = ring[(i + 1) % ring.length];
            const length = Math.hypot(nx - x, ny - y) || 1;
            const out = [(ny - y) / length, (x - nx) / length];
            edges.push(out[0], out[1], out[0] * x + out[1] * y, 0);
        });
    }
    const footCount = foot ? foot.length : 0;
    // 边两条一行，凑成整行
    const values = [...bounds, ...origin, ...heading, ...soft, corners.length, footCount, kind, 0, ...edges];
    const end = row + Math.ceil(values.length / CAST_WIDTH);
    table.grow(end);
    table.data.set(values, row * CAST_WIDTH);
    for (let r = row; r < end; r++) table.touch(r);
    return end;
};
