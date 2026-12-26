import {Point} from './select';

/** 每两个点之间切成几段。 */
const STEPS = 24;

/**
 * 依次经过每个点的光滑曲线（向心 Catmull-Rom）。两个点就是直线。
 *
 * 点挨得有近有远时也不打圈、不冒尖，所以点到哪里线就从哪里过。返回的点里，第 i 段从 i × STEPS 开始。
 */
export const splineThrough = (points: readonly Point[], closed = false): Point[] => {
    const n = points.length;
    if (n < 3) {
        return [...points];
    }
    const at = (i: number): Point => {
        if (closed) {
            return points[((i % n) + n) % n];
        }
        // 两头各补一个对称的点，线从头尾自然地出去。
        return i < 0 ? {x: (2 * points[0].x) - points[1].x, y: (2 * points[0].y) - points[1].y} :
            i >= n ? {x: (2 * points[n - 1].x) - points[n - 2].x, y: (2 * points[n - 1].y) - points[n - 2].y} : points[i];
    };
    const out: Point[] = [];
    for (let i = 0; i < (closed ? n : n - 1); i++) {
        const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
        const gap = (p: Point, q: Point): number => Math.max(1e-3, Math.sqrt(Math.hypot(q.x - p.x, q.y - p.y)));
        const t1 = gap(a, b);
        const t2 = t1 + gap(b, c);
        const t3 = t2 + gap(c, d);
        const mix = (p: Point, q: Point, from: number, to: number, t: number): Point => {
            const k = (t - from) / (to - from);
            return {x: p.x + ((q.x - p.x) * k), y: p.y + ((q.y - p.y) * k)};
        };
        for (let s = 0; s < STEPS; s++) {
            const t = t1 + ((t2 - t1) * s / STEPS);
            const [p, q, r] = [mix(a, b, 0, t1, t), mix(b, c, t1, t2, t), mix(c, d, t2, t3, t)];
            out.push(mix(mix(p, q, 0, t2, t), mix(q, r, t1, t3, t), t1, t2, t));
        }
    }
    if (!closed) {
        out.push(points[n - 1]);
    }
    return out;
};

/** p 离曲线最近的是第几段（插在它后面），离得有多远。 */
export const nearestSegment = (points: readonly Point[], closed: boolean, p: Point): {segment: number; distance: number} => {
    const line = splineThrough(points, closed);
    const best = {segment: 0, distance: Infinity};
    const last = closed ? line.length : line.length - 1;
    for (let i = 0; i < last; i++) {
        const a = line[i];
        const b = line[(i + 1) % line.length];
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const k = Math.min(1, Math.max(0, (((p.x - a.x) * dx) + ((p.y - a.y) * dy)) / Math.max(1e-9, (dx * dx) + (dy * dy))));
        const distance = Math.hypot(a.x + (dx * k) - p.x, a.y + (dy * k) - p.y);
        if (distance < best.distance) {
            best.distance = distance;
            best.segment = points.length < 3 ? i : Math.floor(i / STEPS);
        }
    }
    return best;
};
