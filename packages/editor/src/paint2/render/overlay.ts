import {Doc, NodeId, findNode, localBounds, matrixTo} from '../model/doc';
import {Guide, SpacingGuide} from '../model/snap';
import {Mat, Rect, Vec, apply, rectTransform, vec} from '../model/geom';
import {segments} from '../model/path';
import {PenTip, backward, forward, tipIndex} from '../model/penEdit';
import {HandleId, handlePositions, selectionBounds} from '../model/transform';
import {GradientRig, drawGradientRig} from './gradientHandles';
import {Theme} from './render';
import {Viewport, toScreen, zoomOf} from './viewport';

/**
 * The chrome over the drawing: selection, handles, guides, rubber band.
 *
 * Drawn in *screen* space, not document space. A selection outline must be one
 * pixel wide at every zoom, and a handle must be the same size to grab whether
 * the drawing is at 10% or 800% -- both of which happen for free when the
 * geometry is converted to screen coordinates first and drawn without a
 * transform, and neither of which is possible if the canvas is scaled.
 */

export const HANDLE_SIZE = 7;
export const ROTATE_GAP = 22;

/** Where each handle is on screen, for drawing and for hit testing. */
export const screenHandles = (
    view: Viewport, box: Rect
): Record<HandleId, Vec> => {
    const points = handlePositions(box);
    const out = {} as Record<HandleId, Vec>;
    for (const key of Object.keys(points) as HandleId[]) {
        out[key] = toScreen(view, points[key]);
    }
    // The rotation handle stands off the top edge by a fixed screen distance,
    // so it never lands on top of the box however small the selection is.
    out.rotate = vec(out.n.x, out.n.y - ROTATE_GAP);
    return out;
};

const dot = (
    ctx: CanvasRenderingContext2D, at: Vec, theme: Theme, size = HANDLE_SIZE
): void => {
    const half = size / 2;
    ctx.fillStyle = theme.handle;
    ctx.strokeStyle = theme.handleEdge;
    ctx.lineWidth = 1.25;
    // Rounded rather than square: a square handle at a rotated corner reads as
    // part of the drawing.
    ctx.beginPath();
    ctx.roundRect?.(
        Math.round(at.x - half) + 0.5, Math.round(at.y - half) + 0.5,
        size, size, 1.5
    );
    if (!ctx.roundRect) {
        ctx.rect(Math.round(at.x - half) + 0.5, Math.round(at.y - half) + 0.5, size, size);
    }
    ctx.fill();
    ctx.stroke();
};

/**
 * The outline of a node, following its actual shape.
 *
 * A box would be easier and is what a first version usually draws, but a box
 * around a rotated or curved shape says very little about what is selected. So
 * the path is traced through its own matrix, flattened into screen space.
 */
const traceNodeOutline = (
    ctx: CanvasRenderingContext2D, doc: Doc, id: NodeId, view: Viewport
): boolean => {
    const node = findNode(doc, id);
    if (!node) {
        return false;
    }
    const m = matrixTo(doc, id);
    const toS = (p: Vec): Vec => toScreen(view, apply(m, p));

    if (node.kind === 'path') {
        for (const sub of node.path.subPaths) {
            if (sub.anchors.length === 0) {
                continue;
            }
            const first = toS(sub.anchors[0].at);
            ctx.moveTo(first.x, first.y);
            for (const {cubic} of segments(sub)) {
                const c0 = toS(cubic.c0);
                const c1 = toS(cubic.c1);
                const p1 = toS(cubic.p1);
                ctx.bezierCurveTo(c0.x, c0.y, c1.x, c1.y, p1.x, p1.y);
            }
            if (sub.closed) {
                ctx.closePath();
            }
        }
        return true;
    }

    const box = localBounds(node);
    if (!box) {
        return false;
    }
    const corners = [
        vec(box.x, box.y), vec(box.x + box.width, box.y),
        vec(box.x + box.width, box.y + box.height), vec(box.x, box.y + box.height)
    ].map(toS);
    ctx.moveTo(corners[0].x, corners[0].y);
    for (let i = 1; i < corners.length; i++) {
        ctx.lineTo(corners[i].x, corners[i].y);
    }
    ctx.closePath();
    return true;
};

/** Which anchors the node tool has picked out, as `nodeId:sub:index`. */
export type AnchorKey = string;

export const anchorKey = (id: NodeId, sub: number, index: number): AnchorKey =>
    `${id}:${sub}:${index}`;

/**
 * 钢笔指针正对着什么，按下去会怎样。坐标都是文档坐标。
 *
 * close：闭合到这条线的另一头；tip：手上刚放下的那个点（拖是调出手柄，点是去掉手柄）；
 * connect：接到另一条开放线的端点上；continue：从这个端点接着画；vertex：已有的中间点；
 * segment：线上（点一下加点）；editAnchor / bend：按住 Ctrl 时的调点 / 弯线。
 */
export type PenTarget =
    | {kind: 'close' | 'tip' | 'connect' | 'continue' | 'vertex' | 'editAnchor'; at: Vec}
    | {kind: 'segment' | 'bend'; id: NodeId; sub: number; index: number; at: Vec};

export interface PenView {
    /** 正在画的那一头；没在画是 null。 */
    tip: PenTip | null;
    /** 指针（吸附、约束过的），预览段画到这里。 */
    to: Vec | null;
    target: PenTarget | null;
    /** 锚点常显的路径：正在画的和选中的。 */
    shown: NodeId[];
    /** 画手柄的那几个点。 */
    focus: AnchorKey[];
    /** 指针下面那条没选中的线，亮出它的两头。 */
    hoverEnds: NodeId | null;
}

export interface OverlayState {
    doc: Doc;
    selection: NodeId[];
    /** Under the pointer but not selected, drawn faintly. */
    hover: NodeId | null;
    /** The rubber band, in document coordinates. */
    band: Rect | null;
    theme: Theme;
    /** Hide the handles while something is being dragged. */
    dragging?: boolean;
    /** Show anchors and handles rather than the transform box. */
    nodeMode?: boolean;
    /** The anchors picked out in node mode. */
    anchors?: Set<AnchorKey>;
    /** 钢笔在手上时的那一层，见 PenView。 */
    pen?: PenView | null;
    /**
     * 矢量画笔 / 橡皮正在画的这一笔：轨迹是文档坐标，笔宽是文档单位。抬手前只活在这里。
     * 画笔按当前颜色和笔型的透明度画（画上去就是这个样子），橡皮画一道半透明的灰，看得出
     * 擦到哪了。
     */
    paintStroke?: {points: Vec[]; width: number; colour: string; alpha?: number; erase: boolean} | null;
    /** 拖动时的对齐参考线。 */
    guides?: Guide[];
    /** 拖动时的等距分布标注。 */
    spacing?: SpacingGuide[];
    /** 舞台边界(文档坐标)。给了就画那个框;关掉时不给。 */
    stage?: Rect | null;
    /**
     * 渐变控制器。几何已经算成屏幕坐标了（见 gradientHandles.ts）。
     *
     * 拖动时照画不误：拖的就是它自己，这时候藏起来等于把人的手挡住。
     */
    gradient?: GradientRig | null;
}

/**
 * 舞台边界。
 *
 * 画在图形之上,否则一个铺满的造型就把它盖没了 —— 而这个框的用处恰恰是告诉人
 * 「铺出去的这部分在舞台上看不见」。两条紧挨着的细线:里面一条跟着画布主题,外
 * 面一条是反过来的淡色,这样压在任何颜色的图形上都还有一条能看见。
 */
const drawStage = (
    ctx: CanvasRenderingContext2D, view: Viewport, stage: Rect, theme: Theme
): void => {
    const box = rectTransform(view.matrix, stage);
    // 半像素偏移，一像素的线才是实的而不是两像素灰的。
    const x = Math.round(box.x) + 0.5;
    const y = Math.round(box.y) + 0.5;
    const w = Math.round(box.width);
    const h = Math.round(box.height);
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = theme.stageEdgeSoft;
    ctx.strokeRect(x - 1, y - 1, w + 2, h + 2);
    ctx.strokeStyle = theme.stageEdge;
    ctx.strokeRect(x, y, w, h);
    ctx.restore();
};

/**
 * The anchors and handles of every selected path.
 *
 * Drawn in screen space like everything else here, so a point is the same size
 * to grab at any zoom. Handles are drawn before anchors so that a short handle
 * sitting almost on top of its anchor does not hide it.
 */
const drawNodes = (
    ctx: CanvasRenderingContext2D, view: Viewport, state: OverlayState
): void => {
    const picked = state.anchors ?? new Set<AnchorKey>();

    for (const id of state.selection) {
        const node = findNode(state.doc, id);
        if (!node || node.kind !== 'path') {
            continue;
        }
        const m = matrixTo(state.doc, id);
        const toS = (p: Vec): Vec => toScreen(view, apply(m, p));

        // Handles first, as lines from their anchors.
        ctx.save();
        ctx.strokeStyle = state.theme.selection;
        ctx.globalAlpha = 0.65;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let s = 0; s < node.path.subPaths.length; s++) {
            const {anchors} = node.path.subPaths[s];
            for (let i = 0; i < anchors.length; i++) {
                // Only for the points being worked on: every handle of every
                // point at once is a thicket nobody can aim into.
                if (!picked.has(anchorKey(id, s, i)) && picked.size > 0) {
                    continue;
                }
                const a = anchors[i];
                const at = toS(a.at);
                for (const side of ['in', 'out'] as const) {
                    const h = a[side];
                    if (h.x === 0 && h.y === 0) {
                        continue;
                    }
                    const end = toS(vec(a.at.x + h.x, a.at.y + h.y));
                    ctx.moveTo(at.x, at.y);
                    ctx.lineTo(end.x, end.y);
                }
            }
        }
        ctx.stroke();
        ctx.restore();

        // The handle knobs.
        for (let s = 0; s < node.path.subPaths.length; s++) {
            const {anchors} = node.path.subPaths[s];
            for (let i = 0; i < anchors.length; i++) {
                if (!picked.has(anchorKey(id, s, i)) && picked.size > 0) {
                    continue;
                }
                const a = anchors[i];
                for (const side of ['in', 'out'] as const) {
                    const h = a[side];
                    if (h.x === 0 && h.y === 0) {
                        continue;
                    }
                    const end = toS(vec(a.at.x + h.x, a.at.y + h.y));
                    ctx.save();
                    ctx.fillStyle = state.theme.selection;
                    ctx.beginPath();
                    ctx.arc(end.x, end.y, 3.2, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.restore();
                }
            }
        }

        // The anchors themselves: square for a corner, round for a smooth
        // point, which is the convention every vector editor uses and tells
        // you what dragging a handle will do before you drag it.
        for (let s = 0; s < node.path.subPaths.length; s++) {
            const {anchors} = node.path.subPaths[s];
            for (let i = 0; i < anchors.length; i++) {
                const at = toS(anchors[i].at);
                const on = picked.has(anchorKey(id, s, i));
                const smooth = anchors[i].join && anchors[i].join !== 'sharp';
                ctx.save();

                /*
                 * 挑中的点要一眼看得出来。
                 *
                 * 以前只是把填充从白换成蓝，形状和大小都不变 —— 在一圈同样大小的白点里，
                 * 那一个蓝点得盯着找。现在挑中的点画大一圈、加一圈淡淡的光晕；没挑中的
                 * 维持原样。大小和光晕是形状上的差别，扫一眼就分得清，不用比颜色。
                 */
                const r = on ? 5.5 : 4;
                if (on) {
                    ctx.beginPath();
                    ctx.fillStyle = state.theme.selection;
                    ctx.globalAlpha = 0.25;
                    ctx.arc(at.x, at.y, r + 3.5, 0, Math.PI * 2);
                    ctx.fill();
                    ctx.globalAlpha = 1;
                }

                ctx.fillStyle = on ? state.theme.selection : state.theme.handle;
                ctx.strokeStyle = on ? state.theme.handle : state.theme.selection;
                ctx.lineWidth = on ? 1.75 : 1.25;
                ctx.beginPath();
                if (smooth) {
                    ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
                } else {
                    const half = on ? 4.5 : 3.5;
                    ctx.rect(
                        Math.round(at.x - half) + 0.5, Math.round(at.y - half) + 0.5,
                        half * 2, half * 2
                    );
                }
                ctx.fill();
                ctx.stroke();
                ctx.restore();
            }
        }
    }
};

/**
 * 钢笔的那一层：正在画的和选中的路径的锚点、手上那个点的手柄、跟着指针的预览段、
 * 指针停着的那个目标。
 *
 * 样子照 Figma：锚点是白底蓝边的小圆，手上那个点是实心蓝；手柄是一根细线加一个小
 * 圆头；预览段是一像素实线，画的就是按下去会得到的那段曲线（带上一个点的出手柄）。
 * 停在能接上的点上，那个点放大填蓝；停在线上，那一段加粗、落点处一个空心小圆。
 */
const drawPen = (
    ctx: CanvasRenderingContext2D, view: Viewport, state: OverlayState
): void => {
    const pen = state.pen;
    if (!pen) {
        return;
    }
    const {doc, theme} = state;
    const blue = theme.selection;
    const white = theme.handle;
    const toS = (id: NodeId): ((p: Vec) => Vec) => {
        const m = matrixTo(doc, id);
        return (p: Vec) => toScreen(view, apply(m, p));
    };
    const circle = (at: Vec, r: number, fill: string, stroke: string, width: number): void => {
        ctx.beginPath();
        ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = width;
        ctx.strokeStyle = stroke;
        ctx.stroke();
    };

    ctx.save();

    // 指针停在一段线上：这一段加粗。先画，压在锚点底下。
    const target = pen.target;
    if (target && (target.kind === 'segment' || target.kind === 'bend')) {
        const node = findNode(doc, target.id);
        const sub = node && node.kind === 'path' ? node.path.subPaths[target.sub] : null;
        if (sub && sub.anchors.length > 1) {
            const s = toS(target.id);
            const a = sub.anchors[target.index];
            const b = sub.anchors[(target.index + 1) % sub.anchors.length];
            const p0 = s(a.at);
            const c0 = s(vec(a.at.x + a.out.x, a.at.y + a.out.y));
            const c1 = s(vec(b.at.x + b.in.x, b.at.y + b.in.y));
            const p1 = s(b.at);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.bezierCurveTo(c0.x, c0.y, c1.x, c1.y, p1.x, p1.y);
            ctx.strokeStyle = blue;
            ctx.lineWidth = 2;
            ctx.stroke();
        }
    }

    // 预览段：从手上那一头到指针（或到要闭合 / 接上的那个点）。
    const tip = pen.tip;
    if (tip && pen.to && !state.dragging) {
        const node = findNode(doc, tip.id);
        const sub = node && node.kind === 'path' ? node.path.subPaths[tip.sub] : null;
        if (sub && sub.anchors.length) {
            const s = toS(tip.id);
            const last = sub.anchors[tipIndex(sub, tip.end)];
            const fwd = last[forward(tip.end)];
            const from = s(last.at);
            const c0 = s(vec(last.at.x + fwd.x, last.at.y + fwd.y));
            let to = toScreen(view, pen.to);
            let c1 = to;
            if (target && target.kind === 'close' && sub.anchors.length > 1) {
                const first = sub.anchors[tipIndex(sub, tip.end === 'end' ? 'start' : 'end')];
                const back = first[backward(tip.end)];
                to = s(first.at);
                c1 = s(vec(first.at.x + back.x, first.at.y + back.y));
            } else if (target && (target.kind === 'connect' || target.kind === 'vertex')) {
                to = toScreen(view, target.at);
                c1 = to;
            }
            ctx.beginPath();
            ctx.moveTo(from.x, from.y);
            ctx.bezierCurveTo(c0.x, c0.y, c1.x, c1.y, to.x, to.y);
            ctx.strokeStyle = blue;
            ctx.lineWidth = 1;
            ctx.stroke();
        }
    }

    // 手柄：只画手上那个点和它旁边的（以及按住 Ctrl 挑中的），全画出来会是一团线。
    const focus = new Set(pen.focus);
    for (const id of pen.shown) {
        const node = findNode(doc, id);
        if (!node || node.kind !== 'path') {
            continue;
        }
        const s = toS(id);
        node.path.subPaths.forEach((sub, si) => {
            sub.anchors.forEach((a, ai) => {
                if (!focus.has(anchorKey(id, si, ai))) {
                    return;
                }
                const at = s(a.at);
                for (const side of ['in', 'out'] as const) {
                    const h = a[side];
                    if (h.x === 0 && h.y === 0) {
                        continue;
                    }
                    const end = s(vec(a.at.x + h.x, a.at.y + h.y));
                    ctx.beginPath();
                    ctx.moveTo(at.x, at.y);
                    ctx.lineTo(end.x, end.y);
                    ctx.strokeStyle = blue;
                    ctx.globalAlpha = 0.85;
                    ctx.lineWidth = 1;
                    ctx.stroke();
                    ctx.globalAlpha = 1;
                    circle(end, 2.75, white, blue, 1.25);
                }
            });
        });
    }

    // 锚点。手上那一头实心。
    const tipKey = (() => {
        if (!tip) {
            return null;
        }
        const node = findNode(doc, tip.id);
        const sub = node && node.kind === 'path' ? node.path.subPaths[tip.sub] : null;
        return sub && sub.anchors.length ? anchorKey(tip.id, tip.sub, tipIndex(sub, tip.end)) : null;
    })();
    const picked = state.anchors ?? new Set<AnchorKey>();
    for (const id of pen.shown) {
        const node = findNode(doc, id);
        if (!node || node.kind !== 'path') {
            continue;
        }
        const s = toS(id);
        node.path.subPaths.forEach((sub, si) => {
            sub.anchors.forEach((a, ai) => {
                const key = anchorKey(id, si, ai);
                const on = key === tipKey || picked.has(key);
                circle(s(a.at), 3.5, on ? blue : white, on ? white : blue, 1.25);
            });
        });
    }

    // 指针下面那条没选中的线：把它两头亮出来，告诉人这里能接着画。
    if (pen.hoverEnds && !pen.shown.includes(pen.hoverEnds)) {
        const node = findNode(doc, pen.hoverEnds);
        if (node && node.kind === 'path') {
            const s = toS(node.id);
            for (const sub of node.path.subPaths) {
                if (sub.closed || !sub.anchors.length) {
                    continue;
                }
                circle(s(sub.anchors[0].at), 3.5, white, blue, 1.25);
                circle(s(sub.anchors[sub.anchors.length - 1].at), 3.5, white, blue, 1.25);
            }
        }
    }

    // 指针正对着的目标。
    if (target) {
        const at = toScreen(view, target.at);
        if (target.kind === 'segment') {
            circle(at, 3.5, white, blue, 1.5);
        } else if (target.kind !== 'bend') {
            ctx.beginPath();
            ctx.arc(at.x, at.y, 7, 0, Math.PI * 2);
            ctx.fillStyle = blue;
            ctx.globalAlpha = 0.2;
            ctx.fill();
            ctx.globalAlpha = 1;
            circle(at, 4.5, blue, white, 1.5);
        }
    }
    ctx.restore();
};

/**
 * 选中图形（多选时是整组包围盒）的中心：一个小十字（反馈 #513）。
 *
 * 比造型中心那个十字小一圈、不带圆，颜色跟选择框走，两个叠在一起时也分得出谁是谁；
 * 底下垫一道浅色描边，压在什么颜色的图形上都看得见。正好落在造型中心上时换成参考线
 * 的洋红 —— 跟吸住时画出来的那两条线同一个颜色，说的是同一件事。
 */
const drawSelectionCentre = (
    ctx: CanvasRenderingContext2D, view: Viewport, box: Rect, origin: Vec, theme: Theme
): void => {
    const centre = vec(box.x + (box.width / 2), box.y + (box.height / 2));
    const s = toScreen(view, centre);
    const o = toScreen(view, origin);
    const onOrigin = Math.abs(s.x - o.x) < 0.5 && Math.abs(s.y - o.y) < 0.5;
    const x = Math.round(s.x) + 0.5;
    const y = Math.round(s.y) + 0.5;
    const arm = 4;
    ctx.save();
    ctx.setLineDash([]);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - arm, y);
    ctx.lineTo(x + arm, y);
    ctx.moveTo(x, y - arm);
    ctx.lineTo(x, y + arm);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.strokeStyle = onOrigin ? '#ff3ea5' : theme.selection;
    ctx.lineWidth = 1.25;
    ctx.stroke();
    ctx.restore();
};

export const drawOverlay = (
    ctx: CanvasRenderingContext2D, view: Viewport, state: OverlayState
): void => {
    const {theme} = state;

    // 最先画，选择框、控制点、参考线都盖在它上面 —— 它是背景信息，不该抢手上的活。
    if (state.stage) {
        drawStage(ctx, view, state.stage, theme);
    }

    /*
     * 画笔 / 橡皮正在画的那一笔。
     *
     * 画在覆盖层而不是文档里：一笔几百个采样点，每动一下就重建一遍路径、重排
     * 一遍场景，长一点的线就开始掉帧，而中途那些形状根本没人要。整笔一次描出来，
     * 半透明的马克笔自己叠自己的地方也不会更深 —— 跟抬手之后那条描边一样。
     */
    if (state.paintStroke && state.paintStroke.points.length) {
        const {points, width, colour, erase, alpha} = state.paintStroke;
        const size = width * zoomOf(view);
        ctx.save();
        ctx.globalAlpha = alpha ?? 1;
        ctx.strokeStyle = erase ? 'rgba(128, 128, 128, 0.45)' : colour;
        ctx.fillStyle = ctx.strokeStyle;
        ctx.beginPath();
        if (points.length === 1) {
            // 点一下没拖：画一个圆点，抬手落下去的也是这个圆。
            const s = toScreen(view, points[0]);
            ctx.arc(s.x, s.y, size / 2, 0, Math.PI * 2);
            ctx.fill();
        } else {
            points.forEach((p, i) => {
                const s = toScreen(view, p);
                if (i === 0) {
                    ctx.moveTo(s.x, s.y);
                } else {
                    ctx.lineTo(s.x, s.y);
                }
            });
            ctx.lineWidth = size;
            ctx.lineJoin = 'round';
            ctx.lineCap = 'round';
            ctx.stroke();
        }
        ctx.restore();
    }

    /*
     * 对齐参考线。
     *
     * 洋红色，跟选中的蓝色分开 —— 拖动时这两样同时在屏幕上，同色会分不清哪条
     * 是「我现在的边界」哪条是「我对齐到的东西」。这也是 Figma、Sketch、
     * Illustrator 共同的选择。
     */
    if (state.guides && state.guides.length > 0) {
        ctx.save();
        ctx.lineWidth = 1;
        /*
         * 两档粗细：跟图形对齐是实洋红，吸到网格是淡一档的虚线。
         *
         * 分两趟画而不是一条一条设样式 —— strokeStyle 换一次就得 stroke() 一次，
         * 混着画等于每条参考线一次描边。这是每帧都跑的代码。
         */
        for (const weak of [false, true]) {
            const lines = state.guides.filter(guide => !!guide.weak === weak);
            if (lines.length === 0) {
                continue;
            }
            ctx.strokeStyle = weak ? 'rgba(255,62,165,0.45)' : '#ff3ea5';
            ctx.setLineDash(weak ? [3, 3] : []);
            ctx.beginPath();
            for (const guide of lines) {
                if (guide.x !== undefined) {
                    const top = toScreen(view, {x: guide.x, y: guide.from});
                    const bottom = toScreen(view, {x: guide.x, y: guide.to});
                    // 半像素偏移，线才是一像素实的而不是两像素灰的。
                    const x = Math.round(top.x) + 0.5;
                    ctx.moveTo(x, top.y);
                    ctx.lineTo(x, bottom.y);
                } else if (guide.y !== undefined) {
                    const left = toScreen(view, {x: guide.from, y: guide.y});
                    const right = toScreen(view, {x: guide.to, y: guide.y});
                    const y = Math.round(left.y) + 0.5;
                    ctx.moveTo(left.x, y);
                    ctx.lineTo(right.x, y);
                }
            }
            ctx.stroke();
        }
        ctx.restore();
    }

    /*
     * 等距分布标注。
     *
     * 两个图形之间那段相等的间距,画成一条带两端小帽的短线,中间标数值 —— 跟 Figma
     * 拖动时冒出来的粉色间距条一样,让人知道现在是「三个东西均匀分布」。
     */
    if (state.spacing && state.spacing.length > 0) {
        ctx.save();
        ctx.strokeStyle = '#ff3ea5';
        ctx.fillStyle = '#ff3ea5';
        ctx.lineWidth = 1;
        ctx.setLineDash([]);
        ctx.font = '10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        for (const sp of state.spacing) {
            const a = sp.horizontal
                ? toScreen(view, {x: sp.from, y: sp.at})
                : toScreen(view, {x: sp.at, y: sp.from});
            const b = sp.horizontal
                ? toScreen(view, {x: sp.to, y: sp.at})
                : toScreen(view, {x: sp.at, y: sp.to});
            ctx.beginPath();
            ctx.moveTo(a.x, a.y);
            ctx.lineTo(b.x, b.y);
            // 两端的小帽。
            if (sp.horizontal) {
                ctx.moveTo(a.x, a.y - 4);
                ctx.lineTo(a.x, a.y + 4);
                ctx.moveTo(b.x, b.y - 4);
                ctx.lineTo(b.x, b.y + 4);
            } else {
                ctx.moveTo(a.x - 4, a.y);
                ctx.lineTo(a.x + 4, a.y);
                ctx.moveTo(b.x - 4, b.y);
                ctx.lineTo(b.x + 4, b.y);
            }
            ctx.stroke();
            // 数值标签,带一小块底。
            const mid = {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2};
            const label = String(Math.round(Math.abs(sp.dist)));
            const w = ctx.measureText(label).width + 8;
            ctx.fillStyle = '#ff3ea5';
            const bx = mid.x - (w / 2);
            const by = mid.y - 7;
            ctx.beginPath();
            if (ctx.roundRect) {
                ctx.roundRect(bx, by, w, 14, 3);
            } else {
                ctx.rect(bx, by, w, 14);
            }
            ctx.fill();
            ctx.fillStyle = '#fff';
            ctx.fillText(label, mid.x, mid.y);
            ctx.fillStyle = '#ff3ea5';
        }
        ctx.restore();
    }

    // What the pointer is over, before it is chosen.
    if (state.hover && !state.selection.includes(state.hover)) {
        ctx.save();
        ctx.beginPath();
        if (traceNodeOutline(ctx, state.doc, state.hover, view)) {
            ctx.strokeStyle = theme.selection;
            ctx.globalAlpha = 0.55;
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }
        ctx.restore();
    }

    if (state.selection.length > 0) {
        ctx.save();
        ctx.beginPath();
        let any = false;
        for (const id of state.selection) {
            if (traceNodeOutline(ctx, state.doc, id, view)) {
                any = true;
            }
        }
        if (any) {
            ctx.strokeStyle = theme.selection;
            ctx.lineWidth = 1.5;
            ctx.stroke();
        }
        ctx.restore();

        const box = state.nodeMode || state.pen
            ? null : selectionBounds(state.doc, state.selection);
        if (box && !state.dragging) {
            const onScreen = rectTransform(view.matrix, box);
            ctx.save();
            /*
             * The bounding box is dashed and the shape's own outline is solid,
             * so the two are never confused: one is what is selected, the
             * other is what the handles act on.
             */
            ctx.strokeStyle = theme.selection;
            ctx.globalAlpha = 0.5;
            ctx.setLineDash([4, 3]);
            ctx.lineWidth = 1;
            ctx.strokeRect(
                Math.round(onScreen.x) + 0.5, Math.round(onScreen.y) + 0.5,
                Math.round(onScreen.width), Math.round(onScreen.height)
            );
            ctx.restore();

            const handles = screenHandles(view, box);
            ctx.save();
            // The stalk up to the rotation handle.
            ctx.strokeStyle = theme.selection;
            ctx.globalAlpha = 0.5;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(Math.round(handles.n.x) + 0.5, Math.round(handles.n.y) + 0.5);
            ctx.lineTo(Math.round(handles.rotate.x) + 0.5, Math.round(handles.rotate.y) + 0.5);
            ctx.stroke();
            ctx.restore();

            for (const key of ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as HandleId[]) {
                dot(ctx, handles[key], theme);
            }
            dot(ctx, handles.rotate, theme, HANDLE_SIZE + 1);
        }
        // 拖的时候也画：对正造型中心正是在拖着的时候。
        if (box) {
            drawSelectionCentre(ctx, view, box, state.doc.rotationCentre, theme);
        }
    }

    if (state.nodeMode) {
        drawNodes(ctx, view, state);
    }
    drawPen(ctx, view, state);

    if (state.band) {
        const onScreen = rectTransform(view.matrix, state.band);
        ctx.save();
        ctx.fillStyle = theme.selection;
        ctx.globalAlpha = 0.12;
        ctx.fillRect(onScreen.x, onScreen.y, onScreen.width, onScreen.height);
        ctx.globalAlpha = 0.8;
        ctx.strokeStyle = theme.selection;
        ctx.lineWidth = 1;
        ctx.strokeRect(
            Math.round(onScreen.x) + 0.5, Math.round(onScreen.y) + 0.5,
            Math.round(onScreen.width), Math.round(onScreen.height)
        );
        ctx.restore();
    }

    // 最后画，压在选择框和控制点上面 —— 手正按在它上面。
    if (state.gradient) {
        drawGradientRig(ctx, state.gradient, theme);
    }
};

/** Which handle is under a screen point, if any. */
export const handleAt = (
    view: Viewport, box: Rect, at: Vec
): HandleId | null => {
    const handles = screenHandles(view, box);
    const near = HANDLE_SIZE + 2;
    for (const key of Object.keys(handles) as HandleId[]) {
        const p = handles[key];
        if (Math.abs(p.x - at.x) <= near && Math.abs(p.y - at.y) <= near) {
            return key;
        }
    }
    return null;
};

/** The cursor for a handle, allowing for how far the box has been rotated. */
export const handleCursor = (handle: HandleId, m: Mat): string => {
    if (handle === 'rotate') {
        return 'grab';
    }
    const angles: Record<Exclude<HandleId, 'rotate'>, number> = {
        e: 0, se: 45, s: 90, sw: 135, w: 180, nw: 225, n: 270, ne: 315
    };
    const spin = (Math.atan2(m.b, m.a) * 180) / Math.PI;
    const turned = ((angles[handle as Exclude<HandleId, 'rotate'>] + spin) % 360 + 360) % 360;
    const names = ['ew', 'nwse', 'ns', 'nesw'];
    return `${names[Math.round(turned / 45) % 4]}-resize`;
};
