import {Point, ellipsePoints} from './select';

/**
 * 停笔成形：手画的一笔认成直线、圆、三角形、四边形或折线。
 *
 * 只看形状不看大小，认不出就返回 null，原来那一笔照留。
 */
export interface Found {
    kind: 'line' | 'ellipse' | 'polygon' | 'polyline';
    points: Point[];
    closed: boolean;
}

const far = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y);

const toSegment = (p: Point, a: Point, b: Point): number => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const length = (dx * dx) + (dy * dy);
    const t = length ? Math.min(1, Math.max(0, (((p.x - a.x) * dx) + ((p.y - a.y) * dy)) / length)) : 0;
    return Math.hypot(p.x - a.x - (dx * t), p.y - a.y - (dy * t));
};

/** 每隔一样远取一点，画得慢的地方不会占更多分量。 */
const even = (points: readonly Point[], count: number): Point[] => {
    const total = points.slice(1).reduce((sum, p, i) => sum + far(p, points[i]), 0);
    const step = total / (count - 1);
    const out = [points[0]];
    let left = step;
    for (let i = 1; i < points.length; i++) {
        let from = points[i - 1];
        let length = far(from, points[i]);
        while (length >= left && length > 0 && out.length < count) {
            const t = left / length;
            from = {x: from.x + ((points[i].x - from.x) * t), y: from.y + ((points[i].y - from.y) * t)};
            out.push(from);
            length = far(from, points[i]);
            left = step;
        }
        left -= length;
    }
    return out;
};

const simplify = (points: readonly Point[], slack: number): Point[] => {
    if (points.length < 3) {
        return [...points];
    }
    const last = points[points.length - 1];
    let worst = 0;
    let at = 0;
    for (let i = 1; i < points.length - 1; i++) {
        const d = toSegment(points[i], points[0], last);
        if (d > worst) {
            worst = d;
            at = i;
        }
    }
    return worst <= slack ? [points[0], last] :
        [...simplify(points.slice(0, at + 1), slack).slice(0, -1), ...simplify(points.slice(at), slack)];
};

const turn = (a: Point, b: Point, c: Point): number => {
    const d = Math.atan2(c.y - b.y, c.x - b.x) - Math.atan2(b.y - a.y, b.x - a.x);
    return Math.abs(Math.atan2(Math.sin(d), Math.cos(d)));
};

const offPath = (points: readonly Point[], path: readonly Point[], closed: boolean): number =>
    points.reduce((sum, p) => {
        let best = Infinity;
        for (let i = 0; i + (closed ? 0 : 1) < path.length; i++) {
            best = Math.min(best, toSegment(p, path[i], path[(i + 1) % path.length]));
        }
        return sum + best;
    }, 0) / points.length;

const ellipseOf = (points: readonly Point[]): Point[] => {
    const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
    const cy = points.reduce((s, p) => s + p.y, 0) / points.length;
    let xx = 0;
    let yy = 0;
    let xy = 0;
    for (const p of points) {
        xx += ((p.x - cx) ** 2) / points.length;
        yy += ((p.y - cy) ** 2) / points.length;
        xy += ((p.x - cx) * (p.y - cy)) / points.length;
    }
    const spread = Math.hypot((xx - yy) / 2, xy);
    // 圆周上的点，方差是半径平方的一半。
    let rx = Math.sqrt(2 * (((xx + yy) / 2) + spread));
    let ry = Math.sqrt(2 * Math.max(0, ((xx + yy) / 2) - spread));
    let angle = Math.atan2(2 * xy, xx - yy) / 2;
    if (ry > rx * 0.9) {
        rx = ry = (rx + ry) / 2;
        angle = 0;
    }
    const straight = Math.round(angle / (Math.PI / 2)) * (Math.PI / 2);
    if (Math.abs(angle - straight) < 0.17) {
        angle = straight;
    }
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    return ellipsePoints({x: -rx, y: -ry}, {x: rx, y: ry})
        .map(p => ({x: cx + (p.x * cos) - (p.y * sin), y: cy + (p.x * sin) + (p.y * cos)}));
};

/** 四条边都差不多横平竖直时，收成端正的矩形。 */
const squareUp = (corners: Point[]): Point[] => {
    const upright = corners.length === 4 && corners.every((p, i) => {
        const q = corners[(i + 1) % 4];
        const angle = Math.atan2(q.y - p.y, q.x - p.x);
        return Math.abs(angle - (Math.round(angle / (Math.PI / 2)) * (Math.PI / 2))) < 0.21;
    });
    if (!upright) {
        return corners;
    }
    const xs = corners.map(p => p.x).sort((a, b) => a - b);
    const ys = corners.map(p => p.y).sort((a, b) => a - b);
    const [l, r] = [(xs[0] + xs[1]) / 2, (xs[2] + xs[3]) / 2];
    const [t, b] = [(ys[0] + ys[1]) / 2, (ys[2] + ys[3]) / 2];
    return [{x: l, y: t}, {x: r, y: t}, {x: r, y: b}, {x: l, y: b}];
};

export const recognise = (raw: readonly Point[]): Found | null => {
    const total = raw.slice(1).reduce((sum, p, i) => sum + far(p, raw[i]), 0);
    if (raw.length < 3 || total <= 0) {
        return null;
    }
    const points = even(raw, 96);
    const first = points[0];
    const last = points[points.length - 1];
    const chord = far(first, last);
    if (chord > total * 0.85 && points.every(p => toSegment(p, first, last) < chord * 0.07)) {
        return {kind: 'line', points: [first, last], closed: false};
    }
    const xs = points.map(p => p.x);
    const ys = points.map(p => p.y);
    const size = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (chord > total * 0.18) {
        const bends = simplify(points, size * 0.05);
        return bends.length <= 5 && offPath(points, bends, false) < size * 0.02 ?
            {kind: 'polyline', points: bends, closed: false} : null;
    }
    // 从离起点最远的一点切开分两段简化，再去掉起点那种其实没拐弯的点。
    const split = points.reduce((best, p, i) => (far(p, first) > far(points[best], first) ? i : best), 0);
    let corners = [
        ...simplify(points.slice(0, split + 1), size * 0.06).slice(0, -1),
        ...simplify([...points.slice(split), first], size * 0.06).slice(0, -1)
    ];
    for (let i = 0; i < corners.length && corners.length > 3;) {
        const n = corners.length;
        const near = far(corners[i], corners[(i + 1) % n]) < size * 0.12;
        if (near || turn(corners[(i + n - 1) % n], corners[i], corners[(i + 1) % n]) < 0.5) {
            corners = corners.filter((_, at) => at !== i);
            i = 0;
        } else {
            i++;
        }
    }
    const round = ellipseOf(points);
    const roundOff = offPath(points, round, true);
    const cornerOff = corners.length <= 4 ? offPath(points, corners, true) : Infinity;
    if (Math.min(roundOff, cornerOff) > size * 0.05) {
        return null;
    }
    return cornerOff < roundOff ? {kind: 'polygon', points: squareUp(corners), closed: true} :
        {kind: 'ellipse', points: round, closed: true};
};
