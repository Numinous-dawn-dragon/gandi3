import {Doc, NodeId, SceneNode, findNode, localBounds, matrixTo, paintShows, widestStroke} from '../model/doc';
import {Rect, Vec, apply, rectTransform, vec} from '../model/geom';
import {segments} from '../model/path';
import {HandleId, selectionBounds} from '../model/transform';
import {Theme} from './render';
import {Viewport, toScreen, zoomOf} from './viewport';
import {spin} from '@/bitmap/ui/cursors';

/**
 * 选中了什么。
 *
 * 外面一圈细实线、四个角，下面一个尺寸。拖边改宽高，拖角缩放，角的外侧旋转 —— 能拖的地方靠光标说，
 * 不摆一圈手柄。多选时再描一条合在一起的外轮廓：挨着的图形之间不描线，不然一个角色选中就是一团蓝线。
 */

export interface FrameState {
    doc: Doc;
    selection: NodeId[];
    hover: NodeId | null;
    band: Rect | null;
    dragging?: boolean;
    theme: Theme;
}

/* 外轮廓 ------------------------------------------------------------------- */

interface Leaf {path: Path2D; filled: boolean; stroke: number; rule: CanvasFillRule}

/** 一个节点里真正画出来的那些图形，换成屏幕坐标。 */
const leavesOf = (doc: Doc, node: SceneNode, view: Viewport, out: Leaf[]): void => {
    if (node.hidden) {
        return;
    }
    if (node.kind === 'group') {
        (node.clip ? node.children.slice(0, 1) : node.children).forEach(child => leavesOf(doc, child, view, out));
        return;
    }
    const m = matrixTo(doc, node.id);
    const at = (p: Vec): Vec => toScreen(view, apply(m, p));
    const path = new Path2D();
    if (node.kind === 'path') {
        // 没闭合的线填了颜色，里面一样是实的。
        let filled = node.fills.some(paintShows);
        for (const sub of node.path.subPaths) {
            if (!sub.anchors.length) {
                continue;
            }
            const first = at(sub.anchors[0].at);
            path.moveTo(first.x, first.y);
            for (const {cubic} of segments(sub)) {
                const [a, b, c] = [at(cubic.c0), at(cubic.c1), at(cubic.p1)];
                path.bezierCurveTo(a.x, a.y, b.x, b.y, c.x, c.y);
            }
            if (sub.closed) {
                path.closePath();
                filled = true;
            }
        }
        const scale = Math.sqrt(Math.abs((m.a * m.d) - (m.b * m.c))) * zoomOf(view);
        out.push({path, filled, rule: node.fillRule ?? 'nonzero', stroke: widestStroke(node) * scale});
        return;
    }
    const box = localBounds(node);
    if (!box) {
        return;
    }
    [vec(box.x, box.y), vec(box.x + box.width, box.y), vec(box.x + box.width, box.y + box.height), vec(box.x, box.y + box.height)]
        .map(at).forEach((p, i) => (i ? path.lineTo(p.x, p.y) : path.moveTo(p.x, p.y)));
    path.closePath();
    out.push({path, filled: true, rule: 'nonzero', stroke: 0});
};

interface Sheet {canvas: HTMLCanvasElement; doc: Doc; view: Viewport; key: string}
/** 悬停和选中各留一张：文档、视图、选中没变就直接贴，指针每动一下都会重画覆盖层。 */
const sheets: Partial<Record<'hover' | 'picked', Sheet>> = {};

/** 几个节点合在一起的外轮廓：先描粗，再把里面抠掉，叠着的地方自然没有线。 */
const contour = (
    ctx: CanvasRenderingContext2D, doc: Doc, view: Viewport, ids: NodeId[], which: 'hover' | 'picked', colour: string, width: number
): void => {
    const {width: w, height: h} = ctx.canvas;
    const key = [w, h, colour, ...ids].join(' ');
    let sheet = sheets[which];
    if (!sheet || sheet.doc !== doc || sheet.view !== view || sheet.key !== key) {
        const canvas = sheet?.canvas ?? document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const to = canvas.getContext('2d');
        if (!to) {
            return;
        }
        const leaves: Leaf[] = [];
        for (const id of ids) {
            const node = findNode(doc, id);
            if (node) {
                leavesOf(doc, node, view, leaves);
            }
        }
        to.setTransform(ctx.getTransform());
        to.lineJoin = 'round';
        to.lineCap = 'round';
        to.strokeStyle = colour;
        for (const leaf of leaves) {
            to.lineWidth = leaf.stroke + (width * 2);
            to.stroke(leaf.path);
        }
        to.globalCompositeOperation = 'destination-out';
        for (const leaf of leaves) {
            // 没有描边又没填色的线，抠掉就什么都不剩了。
            if (leaf.stroke > 0) {
                to.lineWidth = leaf.stroke;
                to.stroke(leaf.path);
            }
            if (leaf.filled) {
                to.fill(leaf.path, leaf.rule);
            }
        }
        sheet = {canvas, doc, view, key};
        sheets[which] = sheet;
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(sheet.canvas, 0, 0);
    ctx.restore();
};

/* 选框 -------------------------------------------------------------------- */

const CORNERS = ['nw', 'ne', 'se', 'sw'] as const;
type Corner = typeof CORNERS[number];

/** 选框在屏幕上的位置，落在像素中心，线才是一像素实的。 */
export const frameOn = (view: Viewport, bounds: Rect): Rect => {
    const s = rectTransform(view.matrix, bounds);
    const x = Math.round(s.x) + 0.5;
    const y = Math.round(s.y) + 0.5;
    return {x, y, width: Math.round(s.x + s.width) + 0.5 - x, height: Math.round(s.y + s.height) + 0.5 - y};
};

const cornersOf = ({x, y, width, height}: Rect): Record<Corner, Vec> => ({
    nw: vec(x, y), ne: vec(x + width, y), se: vec(x + width, y + height), sw: vec(x, y + height)
});

const rounded = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void => {
    ctx.beginPath();
    if (ctx.roundRect) {
        ctx.roundRect(x, y, w, h, r);
    } else {
        ctx.rect(x, y, w, h);
    }
};

/** 指针下面、还没选的那个。 */
export const drawHover = (ctx: CanvasRenderingContext2D, view: Viewport, state: FrameState): void => {
    if (state.hover && !state.dragging && !state.selection.includes(state.hover)) {
        contour(ctx, state.doc, view, [state.hover], 'hover', state.theme.selection, 1.5);
    }
};

export const drawFrame = (ctx: CanvasRenderingContext2D, view: Viewport, state: FrameState): void => {
    const {doc, selection, theme} = state;
    // 拖着的时候什么框都不画，眼睛只看图形；拉框选的时候轮廓跟着变。
    if (!selection.length || (state.dragging && !state.band)) {
        return;
    }
    if (selection.length > 1) {
        contour(ctx, doc, view, selection, 'picked', theme.selection, 1);
    }
    const bounds = selectionBounds(doc, selection);
    if (!bounds || state.band) {
        return;
    }
    const box = frameOn(view, bounds);
    ctx.save();
    ctx.strokeStyle = theme.selection;
    ctx.lineWidth = 1;
    ctx.strokeRect(box.x, box.y, box.width, box.height);
    ctx.fillStyle = theme.handle;
    for (const at of Object.values(cornersOf(box))) {
        rounded(ctx, at.x - 3.5, at.y - 3.5, 7, 7, 1);
        ctx.fill();
        ctx.stroke();
    }

    const text = `${Math.round(bounds.width)} × ${Math.round(bounds.height)}`;
    ctx.font = '500 11px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const w = Math.round(ctx.measureText(text).width) + 10;
    const x = Math.round(box.x + (box.width / 2) - (w / 2));
    const y = Math.round(box.y + box.height) + 8;
    ctx.fillStyle = theme.selection;
    rounded(ctx, x, y, w, 18, 4);
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(text, x + (w / 2), y + 9.5);
    ctx.restore();
};

/* 指针 -------------------------------------------------------------------- */

/** 指针在哪个角的外面，旋转的光标就朝那边弯。跟着最近一次 handleAt 走。 */
let turn = 0;

/**
 * 指针压着选框的哪里。
 *
 * cornersOnly：手上是画图形的工具，刚画完的那个旁边按下去是画下一个，只有四个角是改它。
 */
export const handleAt = (view: Viewport, bounds: Rect, p: Vec, cornersOnly = false): HandleId | null => {
    const box = frameOn(view, bounds);
    const {x, y, width: w, height: h} = box;
    const at = cornersOf(box);
    // 很小的图形，里面要留给「拖着走」。
    const [inX, inY] = [Math.min(6, w / 4), Math.min(6, h / 4)];
    for (const key of CORNERS) {
        const c = at[key];
        const dx = key.includes('e') ? p.x - c.x : c.x - p.x;
        const dy = key.includes('s') ? p.y - c.y : c.y - p.y;
        if (dx >= -inX && dx <= 7 && dy >= -inY && dy <= 7) {
            return key;
        }
        if (!cornersOnly && dx >= -2 && dy >= -2 && dx <= 20 && dy <= 20) {
            turn = Math.atan2(c.y - (y + (h / 2)), c.x - (x + (w / 2)));
            return 'rotate';
        }
    }
    if (cornersOnly) {
        return null;
    }
    const [edgeX, edgeY] = [Math.min(3, w / 6), Math.min(3, h / 6)];
    if (p.x > x && p.x < x + w) {
        if (p.y >= y - 5 && p.y <= y + edgeY) return 'n';
        if (p.y <= y + h + 5 && p.y >= y + h - edgeY) return 's';
    }
    if (p.y > y && p.y < y + h) {
        if (p.x >= x - 5 && p.x <= x + edgeX) return 'w';
        if (p.x <= x + w + 5 && p.x >= x + w - edgeX) return 'e';
    }
    return null;
};

const RESIZE = {e: 'ew', w: 'ew', n: 'ns', s: 'ns', nw: 'nwse', se: 'nwse', ne: 'nesw', sw: 'nesw'} as const;

export const handleCursor = (handle: HandleId): string =>
    (handle === 'rotate' ? spin(turn) : `${RESIZE[handle]}-resize`);
