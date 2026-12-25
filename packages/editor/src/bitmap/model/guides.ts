import {Point} from './select';

/**
 * 透视和等距辅助线。
 *
 * 只回答一件事：在这一点上，线该往哪几个方向走。画辅助线和让笔迹贴线都用它。
 */
export type GuideKind = 'none' | 'one' | 'two' | 'three' | 'iso';

export interface Guide {
    kind: GuideKind;
    /** 灭点，画布像素坐标，可以在画布外面。三个都留着，切换种类不丢位置。 */
    points: readonly [Point, Point, Point];
    /** 笔迹贴着辅助线走。 */
    snap: boolean;
}

export const guideFor = (width: number, height: number): Guide => ({
    kind: 'none', snap: true, points: [
        {x: width / 2, y: height * 0.4}, {x: width * 1.5, y: height * 0.4}, {x: width / 2, y: height * 2.2}
    ]
});

/** 换到两点、三点透视时，第一个灭点从正中挪到左边。 */
export const withKind = (guide: Guide, kind: GuideKind, width: number): Guide => {
    const [a, b, c] = guide.points;
    const middle = Math.abs(a.x - (width / 2)) < 1;
    return {...guide, kind, points: [kind === 'two' || kind === 'three' ? (middle ? {x: -width / 2, y: a.y} : a) :
        kind === 'one' && a.x === -width / 2 ? {x: width / 2, y: a.y} : a, b, c]};
};

/** 这一种透视用到几个灭点。 */
export const pointsOf = ({kind, points}: Guide): readonly Point[] =>
    points.slice(0, {none: 0, one: 1, two: 2, three: 3, iso: 0}[kind]);

/** 这一点上的几个方向，单位向量。 */
export const axesAt = (guide: Guide, p: Point): Point[] => {
    const toward = pointsOf(guide).flatMap(v => {
        const length = Math.hypot(v.x - p.x, v.y - p.y);
        return length < 1 ? [] : [{x: (v.x - p.x) / length, y: (v.y - p.y) / length}];
    });
    const [across, down] = [{x: 1, y: 0}, {x: 0, y: 1}];
    switch (guide.kind) {
    case 'one':
        return [...toward, across, down];
    case 'two':
        return [...toward, down];
    case 'iso':
        // 像素画的等距线是走两格升一格。
        return [{x: 2 / Math.sqrt(5), y: 1 / Math.sqrt(5)}, {x: 2 / Math.sqrt(5), y: -1 / Math.sqrt(5)}, down];
    default:
        return toward;
    }
};

/** 从 from 往 to 画，最接近哪个方向。 */
export const axisToward = (guide: Guide, from: Point, to: Point): Point | null => {
    const [dx, dy] = [to.x - from.x, to.y - from.y];
    return axesAt(guide, from).reduce<Point | null>((best, axis) => (
        !best || Math.abs((axis.x * dx) + (axis.y * dy)) > Math.abs((best.x * dx) + (best.y * dy)) ? axis : best), null);
};

export const along = (from: Point, axis: Point, to: Point): Point => {
    const k = ((to.x - from.x) * axis.x) + ((to.y - from.y) * axis.y);
    return {x: from.x + (axis.x * k), y: from.y + (axis.y * k)};
};
