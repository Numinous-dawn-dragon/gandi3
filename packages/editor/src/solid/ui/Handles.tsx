import React, {useRef} from 'react';
import {Part, V3, add, dot, flipX, local, scaled, sub, unit} from '../model/geometry';
import type {Lens} from '../model/lens';
import {RINGS, dragGizmo, dragHandle, dragPoint, dragRing, dragZoom, gizmoAt, handleAt, ringAt} from './gestures';
import type {Gesture, SolidSession} from './session';
import {t, tm} from '@/i18n';

/** 选中以后画面上的手柄：移动、旋转、改大小三种，一次只出一种。 */

export type Grab = (e: React.PointerEvent, start: (x: number, y: number) => Gesture | null) => void;
type Spot = NonNullable<ReturnType<typeof gizmoAt>>;
interface Props {
    session: SolidSession;
    grab: Grab;
    spot: Spot;
    /** 手柄正中，画面上看到的那一份的。 */
    at: V3;
    /** 正中那么远的地方，一个单位占几个像素。 */
    scale: number;
    see: (p: V3) => V3;
}

export const at2 = (lens: Lens, p: V3): string => lens.project(p).map(n => n.toFixed(1)).join();
const line = (lens: Lens, points: V3[]): string => points.map(p => at2(lens, p)).join(' ');

/** 左右、前后、上下三根轴。前后的箭头朝着人，斜着看不会藏到模型背后。 */
const AXES: Array<{way: V3; name: string; turn: string; key: string}> = [
    {way: [1, 0, 0], name: tm('左右移动'), turn: tm('前后翻'), key: 'x'}, {way: [0, -1, 0], name: tm('前后移动'), turn: tm('左右歪'), key: 'y'}, {way: [0, 0, 1], name: tm('上下移动'), turn: tm('水平转'), key: 'z'}
];
const PLANES: Array<{which: [number, number]; name: string; key: string}> = [
    {which: [0, 1], name: tm('贴着地面移动'), key: 'z'}, {which: [0, 2], name: tm('左右、上下移动'), key: 'y'}, {which: [1, 2], name: tm('前后、上下移动'), key: 'x'}
];

/** 拖着哪个，别的就淡下去。 */
const useActive = (session: SolidSession): {look: (id: string) => string; hold: (id: string) => void} => {
    const active = useRef('');
    return {
        look: id => (session.gesture && active.current ? (active.current === id ? ' is-on' : ' is-dim') : ''),
        hold: id => {
            active.current = id;
        }
    };
};

/** 箭头只走一个方向，小方块走一个平面，中间的跟着鼠标走。 */
const Moves: React.FC<Props> = ({session, grab, spot, at, scale}) => {
    const {lens} = session;
    const {look, hold} = useActive(session);
    const [cx, cy] = lens.project(at);
    const start = (id: string, which: number[]) => (e: React.PointerEvent): void => {
        hold(id);
        grab(e, (x, y) => dragGizmo(session, which, x, y));
    };
    const [near, wide] = [17 / scale, 31 / scale];
    return (
        <g className="se-gizmo">
            {AXES.map(({way, name, key}, i) => {
                const [dx, dy] = [dot(way, lens.right) * scale, -dot(way, lens.up) * scale];
                const long = Math.hypot(dx, dy);
                // 正对着人的那根拖不动，不画
                if (long < scale * 0.2) {
                    return null;
                }
                const reach = Math.max(62, Math.min(104, (spot.half[i] * long) + 26));
                const [ux, uy] = [dx / long, dy / long];
                const [x, y] = [cx + (ux * reach), cy + (uy * reach)];
                return (
                    <g key={key} data-move={i} className={`se-axis is-${key}${look(key)}`} onPointerDown={start(key, [i])}>
                        <title>{t(name)}</title>
                        <line x1={cx} y1={cy} x2={x} y2={y} /><line className="se-fat" x1={cx + (ux * 22)} y1={cy + (uy * 22)} x2={x} y2={y} />
                        <polygon points="-3,-6.5 12,0 -3,6.5" transform={`translate(${x} ${y}) rotate(${(Math.atan2(dy, dx) * 180) / Math.PI})`} />
                    </g>
                );
            })}
            {PLANES.map(({which: [a, b], name, key}) => {
                const facing = Math.abs(dot(lens.forward, AXES[3 - a - b].way));
                const points = ([[near, near], [wide, near], [wide, wide], [near, wide]] as const).map(([i, j]) => add(add(at, AXES[a].way, i), AXES[b].way, j));
                return facing < 0.15 ? null : <g key={key} data-move={`${a}${b}`} className={`se-plane is-${key}${look(`p${key}`)}`} onPointerDown={start(`p${key}`, [a, b])}>
                    <title>{t(name)}</title><polygon points={line(lens, points)} /></g>;
            })}
            <g data-move="012" className={`se-free${look('free')}`} onPointerDown={start('free', [0, 1, 2])}>
                <title>{t('随意移动')}</title><circle className="se-fat" cx={cx} cy={cy} r={2} /><rect x={cx - 6} y={cy - 6} width={12} height={12} rx={2} /></g>
        </g>
    );
};

/** 三个圈各绕一根轴转。背对着人的半圈画淡一些。 */
const Rings: React.FC<Props> = ({session, grab, spot: now, at: middle, scale, see}) => {
    const {lens} = session;
    const {look, hold} = useActive(session);
    const size = Math.max(54, Math.min(120, (Math.hypot(...now.half) * scale) + 12)) / scale;
    // 转的时候外框会变，圈停在开始的地方
    const held = useRef({spot: now, at: middle, r: size});
    if (!session.gesture) {
        held.current = {spot: now, at: middle, r: size};
    }
    const {spot, at, r} = held.current;
    return (
        <g className="se-gizmo">
            {RINGS.map((ring, i) => {
                const {key, turn} = AXES[i];
                const runs: Array<{front: boolean; points: V3[]}> = [];
                for (let k = 0; k <= 64; k++) {
                    const p = see(ringAt(spot.at, ring, r, (k * Math.PI) / 32));
                    const front = dot(sub(p, at), lens.forward) <= r * 0.03;
                    const last = runs[runs.length - 1];
                    if (last?.front === front) {
                        last.points.push(p);
                    } else {
                        // 接着上一段的最后一点，中间不断开
                        runs.push({front, points: last ? [last.points[last.points.length - 1], p] : [p]});
                    }
                }
                return (
                    <g key={key} data-ring={i} className={`se-ring is-${key}${look(key)}`} onPointerDown={e => {
                        hold(key);
                        grab(e, (x, y) => dragRing(session, i, r, x, y));
                    }}>
                        <title>{t(turn)}</title>
                        {runs.map(({front, points}, k) => <React.Fragment key={k}>
                            <polyline className={front ? '' : 'is-back'} points={line(lens, points)} />{front ? <polyline className="se-fat" points={line(lens, points)} /> : null}</React.Fragment>)}
                    </g>
                );
            })}
        </g>
    );
};

/** 六面上的圆点改这一侧，正中的方块整个缩放。 */
const Sizes: React.FC<Props & {part: Part | null}> = ({session, grab, at, see, part}) => {
    const {lens} = session;
    const [cx, cy] = lens.project(at);
    const dots = part ? ([[0, -1], [0, 1], [1, -1], [1, 1], [2, 1]] as const).filter(([dir]) => part.kind !== 'card' || dir !== 1) : [];
    return (
        <g>
            {part?.kind === 'outline' && part.path && part.wall === undefined ? part.path.map(([x, y], i) => {
                const [px, py] = lens.project(see(local(part, [x, y, part.size[2]])));
                return <g key={`p${i}`} className="se-corner" data-point={i} onPointerDown={e => grab(e, () => dragPoint(session, i))}>
                    <circle className="se-fat" cx={px} cy={py} r={9} /><rect x={px - 3.5} y={py - 3.5} width={7} height={7} rx={1} /></g>;
            }) : null}
            {part ? dots.map(([dir, side]) => {
                const p = see(handleAt(part, dir, side));
                const way = see(scaled(part.axes[dir], side));
                // 正对着看过去的方向拖不动，不画
                if (Math.abs(dot(lens.eye.flat ? lens.forward : unit(sub(lens.from, p)), way)) > 0.985) {
                    return null;
                }
                const far = !part.cut && dot(sub(lens.from, p), way) <= 0;
                let [x, y] = lens.project(p);
                // 小东西的圆点会挤在一起，往外让开
                const gap = Math.hypot(x - cx, y - cy);
                if (gap < 30 && part.wall === undefined) {
                    const [wx, wy] = [dot(way, lens.right), -dot(way, lens.up)];
                    const k = (30 - gap) / (Math.hypot(wx, wy) || 1);
                    [x, y] = [x + (wx * k), y + (wy * k)];
                }
                return <g key={`${dir}${side}`} className={`se-dot${far ? ' is-far' : ''}`} data-handle={`${dir}${side}`} onPointerDown={e => grab(e, (sx, sy) => dragHandle(session, dir, side, sx, sy))}>
                    <title>{t('拖住这一侧拉长、缩短')}</title><circle className="se-fat" cx={x} cy={y} r={7} /><circle cx={x} cy={y} r={5.5} /></g>;
            }) : null}
            {part?.wall === undefined ? <g className="se-zoom" data-zoom="" onPointerDown={e => grab(e, (x, y) => dragZoom(session, x, y))}>
                <title>{t('整个放大、缩小')}</title><rect x={cx - 9} y={cy - 9} width={18} height={18} rx={4} /><path transform={`translate(${cx} ${cy})`} d="M-4,4 L4,-4 M0.5,-4 H4 V-0.5 M-4,0.5 V4 H-0.5" /></g> : null}
        </g>
    );
};

export const Handles: React.FC<{session: SolidSession; grab: Grab}> = ({session, grab}) => {
    const {lens, part, state: {sel, grip}} = session;
    const spot = gizmoAt(session);
    if (!spot) {
        return null;
    }
    const see = (p: V3): V3 => (sel.flip ? flipX(p) : p);
    const at = see(spot.at);
    const scale = lens.eye.flat ? lens.scale : (lens.scale * lens.eye.dist) / Math.max(1, dot(sub(at, lens.from), lens.forward));
    const props = {session, grab, spot, at, scale, see};
    // 掏空的坑跟着外形走，只有壁厚和深浅能改
    return grip === 'size' || part?.wall !== undefined ? <Sizes {...props} part={part} /> : grip === 'turn' ? <Rings {...props} /> : <Moves {...props} />;
};
