import React, {useEffect, useRef} from 'react';
import {Sample} from '../model/brush';
import {curveAt} from '../model/adjust';
import {Point, edgesOf, loopsOf} from '../model/select';
import {GuideKind, axesAt, pointsOf} from '../model/guides';
import {onPrefs, prefs} from '../io/prefs';
import {meshPoint} from '../model/transform';
import {Plane, spotsOf} from '../model/plane';
import {
    CurveModal, CutDrag, PlaneCorners, PolyLasso, Gesture, Mods, Pick, RemoveBrush, beginGesture, colourAt, handleAt, pinHandleAt, planeAt
} from './gestures';
import {RING_MOST, bucket, cross, pipette, ring, speck, spin, stretch} from './cursors';
import {ScrollEdges} from './Navigator';
import {Rulers, dragLine} from './Ruler';
import {usePrefs} from './use';
import {BitmapSession, CutModal, Handle, LiquifyModal, PinModal, TransformModal, View as Look, inkToolOf, viewMatrix} from './session';
import type {OnionGhost} from '@/paint2/ui/CostumeEditor';
import {RESOLUTION} from '../io/costume';
import {tinted} from '@/paint/onion';
import {onThemeApplied} from '@/themes/apply';
import {compositeOver, inkOn, mix} from '@/themes/colour';
import {endAsk, registerPickSource} from '@/ui/pickSource';
import {collabActive, dragsOn, livePeers, onCollabActive, onLivePeers, registerSurface, reportDrag, surfaceMoved} from '@/collab/surfaces';

/**
 * 画布：两层。底下一层是画面，上面一层是选区、辅助线、光标 —— 光标动一下不用重画整张图。
 *
 * 所有绘制都在一个 requestAnimationFrame 里，指针事件只攒数据。
 */

const images = new Map<string, HTMLImageElement>();
const imageOf = (url: string, ready: () => void): HTMLImageElement | null => {
    let image = images.get(url);
    if (!image) {
        image = new Image();
        image.onload = ready;
        image.src = url;
        images.set(url, image);
        if (images.size > 24) {
            images.delete(images.keys().next().value as string);
        }
    }
    return image.complete && image.naturalWidth ? image : null;
};

/** 画着的一笔，发给看着同一张画的人。坐标不随画布变大而变。 */
interface PeerStroke {
    points: number[];
    size: number;
    colour: string;
    erase: boolean;
}

/** 像素画缩放只停在整齐的倍数上。 */
const STEPS = [1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 32, 40, 48, 64, 80];
export const stepZoom = (session: BitmapSession, at: Point, dir: 1 | -1): void => {
    const {view: {scale}, doc} = session.state;
    session.zoomAt(at, doc.pixel ?
        (dir > 0 ? STEPS.find(s => s > scale + 1e-6) : [...STEPS].reverse().find(s => s < scale - 1e-6)) ?? scale :
        scale * (dir > 0 ? 1.25 : 0.8));
};

/** 没转过时，画布的左上角落在整个屏幕像素上：差半个像素，整张画都是糊的。 */
const crisp = (view: Look, dpr: number): DOMMatrix => {
    const m = viewMatrix(view);
    if (Math.abs(m.b) < 1e-9 && Math.abs(m.c) < 1e-9) {
        m.e = Math.round(m.e * dpr) / dpr;
        m.f = Math.round(m.f * dpr) / dpr;
    }
    return m;
};

const checker = (a: string, b: string, size: number): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size * 2;
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    ctx.fillStyle = a;
    ctx.fillRect(0, 0, size * 2, size * 2);
    ctx.fillStyle = b;
    ctx.fillRect(0, 0, size, size);
    ctx.fillRect(size, size, size, size);
    return canvas;
};

const View: React.FC<{
    session: BitmapSession;
    ghosts: OnionGhost[] | null;
    /** 造型条在播放：整张盖上这一帧。 */
    frame: OnionGhost | null;
    /** 舞台框；改单张图片时没有，旋转中心也不画。 */
    stage: {width: number; height: number} | null;
    /** 画面重叠过一次。 */
    onSettled: () => void;
    size: React.MutableRefObject<{width: number; height: number}>;
    /** 协作时认是哪张画：看着同一张的人互相看得见指针。 */
    where?: string;
}> = ({session, ghosts, frame, stage, onSettled, size, where}) => {
    const {rulers} = usePrefs();
    const host = useRef<HTMLDivElement>(null);
    const base = useRef<HTMLCanvasElement>(null);
    const over = useRef<HTMLCanvasElement>(null);
    const live = useRef({ghosts, frame, stage, onSettled, where});
    live.current = {ghosts, frame, stage, onSettled, where};
    const redraw = useRef<() => void>(() => undefined);

    useEffect(() => {
        const unit = RESOLUTION / session.state.doc.cell;
        session.stage = stage && {width: stage.width * unit, height: stage.height * unit};
        redraw.current();
    }, [session, ghosts, frame, stage?.width, stage?.height]);
    useEffect(() => onPrefs(() => redraw.current()), []);

    useEffect(() => {
        if (!where) {
            return undefined;
        }
        // 指针按「不随画布变大而变」的坐标发，两边画布不一样大时也指着同一处。
        const matrix = (): DOMMatrix => {
            const {doc: {origin}, view} = session.state;
            return viewMatrix(view).translate(origin?.x ?? 0, origin?.y ?? 0);
        };
        const el = host.current as HTMLDivElement;
        let off: (() => void) | null = null;
        const join = (): void => {
            off?.();
            off = collabActive() ? registerSurface({
                key: `paint:${where}`, host: el,
                toDoc: (x, y) => {
                    const box = el.getBoundingClientRect();
                    const p = matrix().inverse().transformPoint({x: x - box.left, y: y - box.top});
                    return {x: p.x, y: p.y};
                },
                toClient: p => {
                    const box = el.getBoundingClientRect();
                    const q = matrix().transformPoint(p);
                    return {x: box.left + q.x, y: box.top + q.y};
                },
                panTo: (x, y, scale) => {
                    const {width, height} = el.getBoundingClientRect();
                    const {doc: {origin}, view} = session.state;
                    const k = Math.min(32, Math.max(0.02, scale));
                    session.set({view: {...view, scale: k, angle: 0, flip: false,
                        x: (width / 2) - ((x + (origin?.x ?? 0)) * k), y: (height / 2) - ((y + (origin?.y ?? 0)) * k)}});
                }
            }) : null;
        };
        join();
        const offs = [onCollabActive(join), onLivePeers(() => livePeers().length && redraw.current()), session.onState(() => collabActive() && surfaceMoved())];
        return () => {
            off?.();
            offs.forEach(fn => fn());
        };
    }, [session, where]);

    useEffect(() => {
        const el = host.current as HTMLDivElement;
        const canvas = base.current as HTMLCanvasElement;
        const top = over.current as HTMLCanvasElement;
        const css = getComputedStyle(el);
        let themed: {page: string; cells: HTMLCanvasElement; squares: HTMLCanvasElement} | undefined;
        const squares = {light: checker('#ffffff', '#e4e6ea', 8), dark: checker('#2b2e35', '#363a42', 8)};
        const cells = {light: checker('#ffffff', '#e9ebee', 2), dark: checker('#2b2e35', '#33373f', 2)};
        let raf = 0;
        let dirty = true;
        let hover: Point | null = null;
        let inside = false;
        let space = false;
        let pan: {id: number; x: number; y: number; turn: boolean} | null = null;
        /** 缩放工具正拖着：从多大开始，拖了没有。 */
        let zooming: {id: number; at: Point; scale: number; moved: boolean} | null = null;
        let keys = {alt: false, ctrl: false, shift: false};
        /** 拖变换框时按下的是哪个手柄；光标一直是它。 */
        let held: Handle | null = null;
        let stylus = false;
        let cursor = '';
        let corners: PolyLasso | PlaneCorners | null = null;
        let pen = false;
        let pressure = curveAt(prefs().pressure);
        let pressureFrom = prefs().pressure;
        let ants: {selection: unknown; loops: number[][]; at: string; path: Path2D} | null = null;
        const touches = new Map<number, Point>();
        let pinch: {distance: number; angle: number; middle: Point; moved: boolean; count: number; at: number} | null = null;
        let wheel = 0;
        /** 手指按住不动：取色。timer 还在就是没到时候，null 就是正在取。 */
        let hold: {id: number; at: Point; timer: number | null} | null = null;

        const need = (): void => {
            if (!raf) {
                raf = requestAnimationFrame(paint);
            }
        };
        const all = (): void => {
            dirty = true;
            need();
        };
        redraw.current = all;

        const toDoc = (p: Point): Point => {
            const q = viewMatrix(session.state.view).inverse().transformPoint(p);
            return {x: q.x, y: q.y};
        };
        const local = (e: {clientX: number; clientY: number}): Point => {
            const box = el.getBoundingClientRect();
            return {x: e.clientX - box.left, y: e.clientY - box.top};
        };

        const drawGhost = (ctx: CanvasRenderingContext2D, ghost: OnionGhost): void => {
            const image = imageOf(ghost.url, all);
            if (!image) {
                return;
            }
            const {doc} = session.state;
            const k = RESOLUTION / doc.cell / ghost.res;
            const box = ghost.box ?? {x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight};
            ctx.globalAlpha = ghost.alpha;
            ctx.drawImage(tinted(image, ghost.tint, Boolean(ghost.box)), doc.centre.x + ((box.x - ghost.rcx) * k), doc.centre.y + ((box.y - ghost.rcy) * k), box.width * k, box.height * k);
            ctx.globalAlpha = 1;
        };

        const drawBase = (): void => {
            const {doc, view, tiled, grid} = session.state;
            const dpr = window.devicePixelRatio || 1;
            const {width, height} = size.current;
            const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
            const m = crisp(view, dpr);
            const place = (): void => {
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
            };
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            // 主题带背景图时底色是半透明的，直接铺盖不掉上一帧，画布一动就拖出残影。压成不透明的再铺。
            ctx.fillStyle = compositeOver(css.getPropertyValue('--g-page').trim() || '#191e25', css.getPropertyValue('--g-bg-solid').trim() || '#16191f');
            ctx.fillRect(0, 0, width, height);
            const [w, h] = [doc.width, doc.height];
            const {shown} = session;
            const spots = tiled ? [-1, 0, 1].flatMap(y => [-1, 0, 1].map(x => [x * w, y * h])) : [[0, 0]];
            ctx.save();
            place();
            ctx.beginPath();
            spots.forEach(([x, y]) => ctx.rect(x + shown.x, y + shown.y, shown.width, shown.height));
            ctx.clip();
            const {backdrop} = prefs();
            let tile: HTMLCanvasElement;
            if (backdrop === 'theme') {
                const page = String(ctx.fillStyle);
                if (!themed || themed.page !== page) {
                    const ink = inkOn(page);
                    const a = mix(page, ink, 0.06);
                    const b = mix(page, ink, 0.14);
                    themed = {page, cells: checker(a, b, 2), squares: checker(a, b, 8)};
                }
                tile = doc.pixel ? themed.cells : themed.squares;
            } else {
                tile = doc.pixel ? cells[backdrop] : squares[backdrop];
            }
            ctx.fillStyle = ctx.createPattern(tile, 'repeat') as CanvasPattern;
            if (doc.pixel) {
                ctx.imageSmoothingEnabled = false;
                ctx.fillRect(-w, -h, w * 3, h * 3);
            } else {
                // 方格钉在画布上，跟着一起挪、一起转；只有大小不变，缩得再小也看得清。
                const {x, y} = m.transformPoint(doc.origin ?? {x: 0, y: 0});
                const k = view.scale;
                const far = Math.hypot(x, y) + Math.hypot(x - width, y - height) + width + height;
                ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
                ctx.transform(m.a / k, m.b / k, m.c / k, m.d / k, x, y);
                ctx.imageSmoothingEnabled = Math.abs(m.b) > 1e-9;
                ctx.fillRect(-far, -far, far * 2, far * 2);
            }
            ctx.restore();
            ctx.save();
            place();
            // 放大到两倍就能看清一个个像素，再平滑只会糊。
            ctx.imageSmoothingEnabled = !doc.pixel && (view.scale < 1.999 || view.angle !== 0) && view.scale < 3;
            ctx.imageSmoothingQuality = 'high';
            const {frame: playing, ghosts: onion} = live.current;
            if (playing) {
                drawGhost(ctx, playing);
            } else {
                onion?.forEach(ghost => drawGhost(ctx, ghost));
                spots.forEach(([x, y]) => ctx.drawImage(session.canvas, x, y));
            }
            const rule = (gap: number): void => {
                const [right, bottom] = [shown.x + shown.width, shown.y + shown.height];
                for (let x = shown.x + gap; x < right; x += gap) {
                    ctx.moveTo(x, shown.y);
                    ctx.lineTo(x, bottom);
                }
                for (let y = shown.y + gap; y < bottom; y += gap) {
                    ctx.moveTo(shown.x, y);
                    ctx.lineTo(right, y);
                }
            };
            if (grid && view.scale >= 6) {
                ctx.lineWidth = 1 / view.scale / dpr;
                ctx.strokeStyle = prefs().backdrop === 'dark' ? 'rgba(140,146,158,.34)' : 'rgba(20,24,32,.2)';
                ctx.beginPath();
                rule(1);
                ctx.stroke();
            }
            const {cells: step} = session.state;
            if (step && step * view.scale >= 6) {
                ctx.lineWidth = 1 / view.scale;
                ctx.strokeStyle = 'rgba(45,120,255,.55)';
                ctx.beginPath();
                rule(step);
                ctx.stroke();
            }
            ctx.restore();
        };

        /** 透视、等距辅助线，画在画布范围里。每个方向一种颜色。 */
        const drawGuide = (ctx: CanvasRenderingContext2D, m: DOMMatrix): void => {
            const {guide, doc, guiding} = session.state;
            if (guide.kind === 'none') {
                return;
            }
            const {x: ox, y: oy, width: w, height: h} = session.frame;
            const vanish = pointsOf(guide).map(p => ({x: p.x - ox, y: p.y - oy}));
            const colours = ['#ff5a5a', '#2d8cff', '#35b56a'];
            const far = (Math.hypot(w, h) + Math.max(0, ...vanish.map(p => Math.hypot(p.x - (w / 2), p.y - (h / 2))))) * 2;
            ctx.save();
            ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
            ctx.translate(ox, oy);
            ctx.lineWidth = 1 / session.state.view.scale;
            ctx.save();
            ctx.beginPath();
            ctx.rect(0, 0, w, h);
            ctx.clip();
            ctx.globalAlpha = 0.45;
            if (guide.kind === ('iso' satisfies GuideKind)) {
                const gap = Math.max(4, doc.pixel ? 8 : Math.round(Math.min(w, h) / 16));
                axesAt(guide, {x: 0, y: 0}).forEach((axis, i) => {
                    ctx.strokeStyle = colours[i];
                    ctx.beginPath();
                    const slope = axis.x ? axis.y / axis.x : 0;
                    for (let n = axis.x ? -w : 0; n <= (axis.x ? h + w : w); n += axis.x ? gap : gap * 2) {
                        ctx.moveTo(axis.x ? 0 : n, axis.x ? n : 0);
                        ctx.lineTo(axis.x ? w : n, axis.x ? n + (slope * w) : h);
                    }
                    ctx.stroke();
                });
            }
            vanish.forEach((p, i) => {
                ctx.strokeStyle = colours[i];
                ctx.beginPath();
                // 灭点离得越远，一圈里落进画布的就越少，要画得越密。
                const rays = Math.min(720, Math.max(48, Math.round(Math.hypot(p.x - (w / 2), p.y - (h / 2)) / Math.max(w, h) * 144)));
                for (let n = 0; n < rays; n++) {
                    const turn = n / rays * Math.PI * 2;
                    ctx.moveTo(p.x, p.y);
                    ctx.lineTo(p.x + (Math.cos(turn) * far), p.y + (Math.sin(turn) * far));
                }
                ctx.stroke();
            });
            ctx.restore();
            ctx.restore();
            if (guiding) {
                pointsOf(guide).forEach((p, i) => {
                    const q = m.transformPoint(p);
                    ctx.beginPath();
                    ctx.arc(q.x, q.y, 6, 0, Math.PI * 2);
                    ctx.fillStyle = colours[i];
                    ctx.fill();
                    ctx.lineWidth = 2;
                    ctx.strokeStyle = '#ffffff';
                    ctx.stroke();
                });
            }
        };

        /** 别人正在画的那一笔：等对方保存之前先画个大概，保存一到就换成真的。 */
        const drawPeers = (ctx: CanvasRenderingContext2D, m: DOMMatrix): void => {
            const key = live.current.where;
            if (!key || !collabActive()) {
                return;
            }
            const {doc: {origin}, view} = session.state;
            for (const {data} of dragsOn<PeerStroke>(`paint:${key}`, 'ink')) {
                ctx.save();
                ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
                ctx.translate(origin?.x ?? 0, origin?.y ?? 0);
                ctx.globalAlpha = data.erase ? 0.35 : 0.8;
                ctx.strokeStyle = data.erase ? '#ffffff' : data.colour;
                ctx.lineWidth = Math.max(1 / view.scale, data.size);
                ctx.lineCap = ctx.lineJoin = 'round';
                ctx.beginPath();
                for (let i = 0; i + 1 < data.points.length; i += 2) {
                    ctx.lineTo(data.points[i], data.points[i + 1]);
                }
                ctx.stroke();
                ctx.restore();
            }
        };

        const drawOver = (time: number): void => {
            const {state} = session;
            const {doc, view, symmetry, modal, tool} = state;
            const dpr = window.devicePixelRatio || 1;
            const {width, height} = size.current;
            const ctx = top.getContext('2d') as CanvasRenderingContext2D;
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, width, height);
            if (live.current.frame) {
                return;
            }
            const m = crisp(view, dpr);
            const at = (p: Point): Point => {
                const q = m.transformPoint(p);
                return {x: q.x, y: q.y};
            };
            const accent = css.getPropertyValue('--g-accent') || '#2d8cff';
            drawPeers(ctx, m);
            // 横平竖直的线落在屏幕像素正中，才是清清楚楚的一像素。
            const mid = (v: number): number => (Math.floor(v * dpr) + 0.5) / dpr;
            const line = (points: readonly Point[], closed: boolean): void => {
                ctx.beginPath();
                const spots = points.map(at);
                const square = spots.every((p, i) => {
                    const q = spots[i ? i - 1 : closed ? spots.length - 1 : 0];
                    return Math.abs(p.x - q.x) < 0.01 || Math.abs(p.y - q.y) < 0.01;
                });
                spots.map(p => (square ? {x: mid(p.x), y: mid(p.y)} : p)).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
                if (closed) {
                    ctx.closePath();
                }
            };
            // 黑白两道叠着，什么底色上都看得见。
            const both = (dash: number[] = [], colour = '#ffffff'): void => {
                ctx.setLineDash([]);
                ctx.lineWidth = 3;
                ctx.strokeStyle = 'rgba(0,0,0,.45)';
                ctx.stroke();
                ctx.lineWidth = 1;
                ctx.setLineDash(dash);
                ctx.strokeStyle = colour;
                ctx.stroke();
                ctx.setLineDash([]);
            };

            const {stage: frameSize} = live.current;
            const unit = RESOLUTION / doc.cell;
            const [sw, sh] = [(frameSize?.width ?? 0) * unit / 2, (frameSize?.height ?? 0) * unit / 2];
            if (frameSize && prefs().stageFrame) line([{x: doc.centre.x - sw, y: doc.centre.y - sh}, {x: doc.centre.x + sw, y: doc.centre.y - sh},
                {x: doc.centre.x + sw, y: doc.centre.y + sh}, {x: doc.centre.x - sw, y: doc.centre.y + sh}], true);
            if (frameSize && prefs().stageFrame) {
                ctx.lineWidth = 1;
                ctx.strokeStyle = css.getPropertyValue('--g-line-strong') || '#566276';
                ctx.stroke();
            }
            // 旋转中心只在拿着它的工具时才画，平时像是选中了什么。
            if (frameSize && tool === 'centre') {
                const c = at(doc.centre);
                ctx.beginPath();
                ctx.moveTo(c.x - 7, c.y);
                ctx.lineTo(c.x + 7, c.y);
                ctx.moveTo(c.x, c.y - 7);
                ctx.lineTo(c.x, c.y + 7);
                both([], accent);
            }

            drawGuide(ctx, m);
            if (symmetry.mode !== 'none') {
                const span = doc.width + doc.height;
                const count = symmetry.mode === 'radial' ? symmetry.count : 0;
                const rays = count ? Array.from({length: count}, (_, i) => i / count * Math.PI * 2) :
                    [...(symmetry.mode !== 'y' ? [Math.PI / 2, -Math.PI / 2] : []), ...(symmetry.mode !== 'x' ? [0, Math.PI] : [])];
                rays.forEach(turn => {
                    line([symmetry, {x: symmetry.x + (Math.cos(turn) * span), y: symmetry.y + (Math.sin(turn) * span)}], false);
                    both([6, 5], accent);
                });
            }

            const selection = modal instanceof TransformModal ? modal.selection : doc.selection;
            if (selection) {
                const where = `${m.a},${m.b},${m.c},${m.d},${m.e},${m.f},${dpr}`;
                if (ants?.selection !== selection || ants.at !== where) {
                    const loops: number[][] = ants?.selection === selection ? ants.loops : loopsOf(edgesOf(selection, doc.width));
                    const path = new Path2D();
                    const square = Math.abs(m.b) < 1e-9 && Math.abs(m.c) < 1e-9;
                    for (const loop of loops) {
                        for (let i = 0; i < loop.length; i += 2) {
                            const [x, y] = [(loop[i] * m.a) + (loop[i + 1] * m.c) + m.e, (loop[i] * m.b) + (loop[i + 1] * m.d) + m.f];
                            const [px, py] = square ? [mid(x), mid(y)] : [x, y];
                            if (i) path.lineTo(px, py); else path.moveTo(px, py);
                        }
                        path.closePath();
                    }
                    ants = {selection, loops, at: where, path};
                }
                ctx.save();
                ctx.lineWidth = 1;
                ctx.strokeStyle = '#ffffff';
                ctx.stroke(ants.path);
                ctx.strokeStyle = '#000000';
                ctx.setLineDash([4, 4]);
                ctx.lineDashOffset = -Math.floor(time / 60 % 8);
                ctx.stroke(ants.path);
                ctx.restore();
            }

            const {pulling, stuck} = state;
            if (prefs().rulers || pulling) {
                const rule = (axis: 'x' | 'y', n: number, colour: string): void => {
                    // 贯穿整个视野：两头都伸到看不见的地方。
                    const far = (width + height) * 2 / view.scale;
                    line(axis === 'x' ? [{x: n, y: -far}, {x: n, y: far}] : [{x: -far, y: n}, {x: far, y: n}], false);
                    ctx.lineWidth = 1;
                    ctx.strokeStyle = colour;
                    ctx.stroke();
                };
                (['x', 'y'] as const).forEach(axis => doc.lines?.[axis].forEach((n, i) =>
                    (pulling?.axis === axis && pulling.index === i ? undefined : rule(axis, n, '#2fb6c8'))));
                if (pulling && pulling.at !== null) {
                    rule(pulling.axis, pulling.at, accent);
                }
            }
            if (stuck) {
                (['x', 'y'] as const).forEach(axis => {
                    const n = stuck[axis];
                    if (n !== null) {
                        const far = (width + height) * 2 / view.scale;
                        line(axis === 'x' ? [{x: n, y: -far}, {x: n, y: far}] : [{x: -far, y: n}, {x: far, y: n}], false);
                        ctx.lineWidth = 1;
                        ctx.strokeStyle = '#ff4d8d';
                        ctx.stroke();
                    }
                });
            }

            /** 透视平面：按真实比例画成正方形的格子。 */
            const drawPlane = (plane: Plane, strong: boolean): void => {
                // 正在贴图时只画外框，格子会挡着看不清效果。
                const cell = modal instanceof PinModal ? Infinity : Math.max(Math.min(1, plane.ratio) / 4, Math.max(1, plane.ratio) / 40);
                ctx.beginPath();
                const rule = (a: Point | null, b: Point | null): void => {
                    if (a && b) {
                        const [p, q] = [at(a), at(b)];
                        ctx.moveTo(p.x, p.y);
                        ctx.lineTo(q.x, q.y);
                    }
                };
                for (let x = cell; x < plane.ratio - 1e-6; x += cell) rule(plane.toImage({x, y: 0}), plane.toImage({x, y: 1}));
                for (let y = cell; y < 1 - 1e-6; y += cell) rule(plane.toImage({x: 0, y}), plane.toImage({x: plane.ratio, y}));
                ctx.lineWidth = 1;
                ctx.strokeStyle = strong ? 'rgba(45,140,255,.75)' : 'rgba(45,140,255,.35)';
                ctx.stroke();
                line(plane.quad, true);
                both([], strong ? accent : 'rgba(255,255,255,.7)');
            };
            const knob = (q: Point): void => {
                const p = at(q);
                ctx.beginPath();
                ctx.rect(mid(p.x) - 4, mid(p.y) - 4, 8, 8);
                ctx.fillStyle = '#ffffff';
                ctx.fill();
                ctx.lineWidth = 1;
                ctx.strokeStyle = accent;
                ctx.stroke();
            };
            if (tool === 'plane') {
                const {planes} = session;
                const active = Math.min(state.plane, planes.length - 1);
                planes.forEach((plane, i) => drawPlane(plane, i === active && !modal));
                if (modal instanceof PinModal) {
                    const quad = modal.corners;
                    if (quad) {
                        line(quad, true);
                        both([], accent);
                        quad.forEach(knob);
                    }
                } else if (planes[active]) {
                    spotsOf(planes[active]).forEach(knob);
                }
            }

            const mend = session.gesture instanceof RemoveBrush ? session.gesture : session.mending;
            if (mend) {
                ctx.save();
                ctx.lineCap = ctx.lineJoin = 'round';
                line(mend.points.length > 1 ? mend.points : [mend.points[0], mend.points[0]], false);
                ctx.lineWidth = mend.radius * 2 * view.scale;
                ctx.strokeStyle = 'rgba(240,68,68,.45)';
                ctx.stroke();
                ctx.restore();
            }

            const guide = corners?.guide() ?? session.gesture?.guide?.();
            if (guide && guide.points.length > 1) {
                line(guide.points, guide.closed);
                both([5, 4]);
            }

            if (modal instanceof CutModal) {
                const drag = session.gesture instanceof CutDrag ? [{keep: session.gesture.keep, points: session.gesture.points, radius: modal.radius}] : [];
                ctx.save();
                ctx.lineCap = ctx.lineJoin = 'round';
                [...modal.fresh, ...drag].forEach(({keep, points, radius}) => {
                    line(points.length > 1 ? points : [points[0], points[0]], false);
                    ctx.lineWidth = radius * 2 * view.scale;
                    ctx.strokeStyle = keep ? 'rgba(52,199,110,.5)' : 'rgba(240,68,68,.5)';
                    ctx.stroke();
                });
                ctx.restore();
            }

            if (modal instanceof TransformModal) {
                const {mesh} = modal;
                if (mesh) {
                    const {side} = mesh;
                    ctx.beginPath();
                    for (let i = 0; i <= side; i++) {
                        for (const down of [false, true]) {
                            for (let n = 0; n <= side * 8; n++) {
                                const [a, b] = [i / side, n / side / 8];
                                const p = at(down ? meshPoint(mesh, a, b) : meshPoint(mesh, b, a));
                                if (n) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y);
                            }
                        }
                    }
                } else {
                    line(modal.quad, true);
                }
                both([], accent);
                (mesh ? mesh.points : [...modal.quad, ...modal.edges]).forEach(knob);
            }
            if (modal instanceof CurveModal) {
                modal.points.forEach(knob);
            }

            if (tool === 'clone' && session.cloneFrom) {
                const p = at(session.cloneFrom);
                ctx.beginPath();
                ctx.arc(p.x, p.y, 7, 0, Math.PI * 2);
                ctx.moveTo(p.x - 11, p.y);
                ctx.lineTo(p.x + 11, p.y);
                ctx.moveTo(p.x, p.y - 11);
                ctx.lineTo(p.x, p.y + 11);
                both();
            }

            const gesture = session.gesture;
            const picking = gesture instanceof Pick || Boolean(hold && !hold.timer);
            if (!hover || pan || zooming || (!inside && !picking)) {
                return;
            }
            const spot = toDoc(hover);
            if (picking) {
                // 上半圈是取到的颜色，下半圈是原来的。手指挡着，圈要大一些。
                const wide = hold ? 50 : 22;
                const colour = colourAt(session, spot);
                const [x, y] = [hover.x, hover.y];
                const arc = (r: number, width: number, style: string, from = 0, to = Math.PI * 2): void => {
                    ctx.beginPath();
                    ctx.arc(x, y, r, from, to);
                    ctx.lineWidth = width;
                    ctx.strokeStyle = style;
                    ctx.stroke();
                };
                arc(wide, 12, '#ffffff');
                arc(wide, 9, colour ?? '#c9ccd2', Math.PI, Math.PI * 2);
                arc(wide, 9, gesture instanceof Pick ? gesture.before : colour ?? '#c9ccd2', 0, Math.PI);
                arc(wide + 6.5, 1, 'rgba(0,0,0,.45)');
                arc(wide - 6.5, 1, 'rgba(0,0,0,.45)');
                return;
            }
            if (space || tool === 'hand' || tool === 'zoom' || session.asking) {
                return;
            }
            const slot = inkToolOf(tool);
            const inking = slot && !modal && !(tool === 'shape' && doc.pixel);
            if (doc.pixel && !modal && view.scale >= 4 && (!inking || state.hands[slot].brush.pixel) || (inking && state.hands[slot].brush.pixel)) {
                // 框住要画的那几格。
                const n = inking ? Math.max(1, Math.round(state.hands[slot].size)) : 1;
                const [x, y] = [Math.floor(spot.x) - ((n - 1) >> 1), Math.floor(spot.y) - ((n - 1) >> 1)];
                line([{x, y}, {x: x + n, y}, {x: x + n, y: y + n}, {x, y: y + n}], true);
                both();
                return;
            }
            const radius = ringOf();
            if (radius !== null && (stylus || radius > RING_MOST)) {
                ctx.beginPath();
                ctx.arc(hover.x, hover.y, Math.max(1.5, radius), 0, Math.PI * 2);
                both();
            }
        };

        /** 笔尖在屏幕上多大；手上不是画笔一类的是 null。 */
        const ringOf = (): number | null => {
            const {modal, tool, hands, select, doc, view: {scale}} = session.state;
            if (modal instanceof LiquifyModal || modal instanceof CutModal) {
                return modal.radius * scale;
            }
            const slot = inkToolOf(tool);
            if (modal || (!slot && !(tool === 'select' && select.kind === 'brush'))) {
                return null;
            }
            const hand = hands[slot ?? 'brush'];
            return tool === 'shape' || (slot && hand.brush.pixel) || (doc.pixel && !slot) ? null : hand.size / 2 * scale;
        };

        /** 按下去会做什么，光标就是什么样。 */
        const cursorNow = (): string => {
            const {state} = session;
            const {tool, modal, doc, select, view} = state;
            const {scale} = view;
            if (session.asking || session.gesture instanceof Pick) {
                return pipette();
            }
            if (space || pan || tool === 'hand') {
                return pan?.turn || (space && keys.shift) ? spin(hover ? Math.atan2(hover.y - (size.current.height / 2), hover.x - (size.current.width / 2)) : 0) :
                    pan ? 'grabbing' : 'grab';
            }
            if (tool === 'zoom') {
                return zooming?.moved ? 'ew-resize' : keys.alt ? 'zoom-out' : 'zoom-in';
            }
            if (!hover) {
                return cross();
            }
            const [spot, reach] = [toDoc(hover), 1 / scale];
            const m = viewMatrix(view);
            const angleFrom = (a: Point, b: Point): number => {
                const [p, q] = [m.transformPoint(a), m.transformPoint(b)];
                return Math.atan2(q.y - p.y, q.x - p.x);
            };
            if (modal instanceof TransformModal) {
                const handle = held ?? handleAt(modal, spot, reach);
                if (handle === 'move' || typeof handle === 'object') {
                    return 'move';
                }
                if (handle === 'rotate') {
                    return spin(angleFrom(modal.centre, spot));
                }
                if (typeof handle === 'number') {
                    return keys.ctrl ? 'move' : stretch(angleFrom(modal.centre, modal.quad[handle]));
                }
                const [a, b, c] = modal.quad;
                const upright = handle === 'top' || handle === 'bottom';
                // Ctrl 拖边是斜切，沿着边走。
                return stretch(upright === keys.ctrl ? angleFrom(a, b) : angleFrom(b, c));
            }
            if (modal instanceof PinModal) {
                const at = pinHandleAt(modal, spot, reach);
                const middle = modal.plane.toImage(modal.pin) ?? spot;
                return at === 'move' ? 'move' : at === 'turn' ? spin(angleFrom(middle, spot)) : stretch(angleFrom(middle, spot));
            }
            if (modal instanceof CurveModal) {
                const {point, segment} = modal.hit(spot, reach);
                return point >= 0 ? 'move' : cross(segment >= 0 ? 'add' : 'curve');
            }
            const along = prefs().rulers && !modal ? lineAt(hover) : null;
            if (along) {
                return along.axis === 'x' ? 'ew-resize' : 'ns-resize';
            }
            const slot = inkToolOf(tool);
            if (keys.alt && !modal && ['brush', 'eraser', 'fill', 'lassoFill', 'gradient', 'pick'].includes(tool)) {
                return pipette();
            }
            const radius = ringOf();
            if (radius !== null) {
                return stylus || radius > RING_MOST ? 'none' : ring(radius);
            }
            if (modal) {
                return cross();
            }
            switch (tool) {
            case 'pick':
                return pipette();
            case 'fill':
                return bucket();
            case 'text':
                return 'text';
            case 'move':
                return 'default';
            case 'lassoFill':
                return cross('lasso');
            case 'gradient':
                return cross('gradient');
            case 'shape':
                return cross(state.shape.kind);
            case 'plane':
                return planeAt(session, spot, reach) ? 'move' : cross();
            case 'select': {
                const inside = spot.x >= 0 && spot.y >= 0 && spot.x < doc.width && spot.y < doc.height &&
                    doc.selection?.mask[(Math.floor(spot.y) * doc.width) + Math.floor(spot.x)];
                return select.how !== 'new' ? cross(select.how) :
                    inside && !['brush', 'wand', 'object'].includes(select.kind) ? 'move' :
                        cross(select.kind === 'wand' || select.kind === 'object' ? 'wand' : select.kind === 'lasso' || select.kind === 'polygon' ? 'lasso' : undefined);
            }
            default: {
                // 像素笔：格子够大时十字缩到最小，不挡住要画的那一格。
                const wide = slot ? Math.max(1, Math.round(state.hands[slot].size)) * scale : 0;
                return wide >= 12 ? speck() : cross();
            }
            }
        };
        const point = (): void => {
            const next = cursorNow();
            if (next !== cursor) {
                cursor = next;
                el.style.cursor = next;
            }
        };

        const paint = (time: number): void => {
            raf = 0;
            session.gesture?.tick?.(performance.now());
            const more = session.settle(12);
            if (dirty) {
                dirty = false;
                drawBase();
                live.current.onSettled();
            }
            drawOver(time);
            point();
            if (more) {
                all();
            } else if (session.gesture || session.state.doc.selection) {
                need();
            }
        };

        /** 笔杆的倾斜，换到画布的方向上：画布转过、镜像着看时也对。竖着拿的板子一直报 0，等于没有。 */
        const tiltOf = ({pointerType, tiltX, tiltY}: PointerEvent): {tilt?: number; lean?: number} => {
            if (pointerType !== 'pen' || (!tiltX && !tiltY)) {
                return {};
            }
            const [x, y] = [Math.tan(tiltX * Math.PI / 180), Math.tan(tiltY * Math.PI / 180)];
            const {angle, flip} = session.state.view;
            // 45° 以内是正常握笔，不算侧着涂。
            const lean = Math.atan2(y, x) - angle;
            return {
                tilt: Math.min(1, Math.max(0, (Math.atan(Math.hypot(x, y)) / (Math.PI / 2) - 0.4) / 0.4)), lean: flip ? Math.PI - lean : lean
            };
        };
        const sampleOf = (e: PointerEvent): Sample => {
            const now = prefs().pressure;
            if (now !== pressureFrom) {
                pressureFrom = now;
                pressure = curveAt(now);
            }
            return {
                ...toDoc(local(e)), time: e.timeStamp,
                // 鼠标、手指报的压力是假的（按下就是 0.5），当满压。
                pressure: e.pointerType === 'pen' ? pressure(e.pressure) : 1, ...tiltOf(e)
            };
        };
        const modsOf = (e: PointerEvent): Mods => ({
            shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, pen: e.pointerType === 'pen', reach: 1 / session.state.view.scale
        });
        let trail: number[] | null = null;
        /** 把手走过的地方报给别人；点太多时隔一个丢一个，形状还在。 */
        const tell = (samples: readonly Sample[]): void => {
            const key = live.current.where;
            const slot = inkToolOf(session.state.tool);
            if (!trail || !key || !slot) {
                return;
            }
            const {doc: {origin}, hands, colour} = session.state;
            samples.forEach(p => trail?.push(Math.round(p.x - (origin?.x ?? 0)), Math.round(p.y - (origin?.y ?? 0))));
            if (trail.length > 400) {
                trail = trail.filter((_, i) => Math.floor(i / 2) % 2 === 0);
            }
            reportDrag({key: `paint:${key}`, kind: 'ink', data: {
                points: trail, size: hands[slot].size, colour, erase: slot === 'eraser'
            } satisfies PeerStroke});
        };
        const hush = (): void => {
            if (trail) {
                trail = null;
                reportDrag(null);
            }
        };
        const finish = (gesture: Gesture | null): void => {
            session.gesture = gesture;
            hush();
            trail = gesture && collabActive() && !session.state.modal && inkToolOf(session.state.tool) && session.state.tool !== 'remove' ? [] : null;
            all();
        };
        const drop = (): void => {
            session.gesture?.cancel();
            finish(null);
        };

        /** 移动、变换、旋转中心这几种工具能抓参考线；画画时抓不到，免得一笔下去拖走了线。 */
        const lineAt = (p: Point): {axis: 'x' | 'y'; index: number} | null => {
            const {doc: {lines}, tool} = session.state;
            if (!lines || !['move', 'select', 'centre'].includes(tool)) {
                return null;
            }
            const [at, reach] = [toDoc(p), 5 / session.state.view.scale];
            for (const axis of ['x', 'y'] as const) {
                const index = lines[axis].findIndex(n => Math.abs(n - at[axis]) <= reach);
                if (index >= 0) {
                    return {axis, index};
                }
            }
            return null;
        };

        const HOLD = 450;
        const pickHere = (p: Point): void => {
            const colour = colourAt(session, toDoc(p));
            if (colour) {
                session.set({colour});
            }
            need();
        };
        const letGo = (): void => {
            if (hold?.timer) {
                window.clearTimeout(hold.timer);
            }
            hold = null;
        };
        const press = (e: PointerEvent, p: Point): void => {
            if (session.state.modal || !inkToolOf(session.state.tool)) {
                return;
            }
            hold = {id: e.pointerId, at: p, timer: window.setTimeout(() => {
                if (hold) {
                    hold.timer = null;
                    drop();
                    pan = null;
                    pickHere(hold.at);
                }
            }, HOLD)};
        };

        const spread = (): {distance: number; angle: number; middle: Point} => {
            const [a, b] = [...touches.values()];
            return {
                distance: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x),
                middle: {x: (a.x + b.x) / 2, y: (a.y + b.y) / 2}
            };
        };

        const onDown = (e: PointerEvent): void => {
            const p = local(e);
            hover = p;
            pen ||= e.pointerType === 'pen';
            el.setPointerCapture(e.pointerId);
            if (e.pointerType === 'touch') {
                touches.set(e.pointerId, p);
                if (touches.size >= 2) {
                    // 第二根手指落下：前面那一笔不算，改成缩放。
                    letGo();
                    drop();
                    pan = null;
                    pinch = {...spread(), moved: pinch?.moved ?? false, count: touches.size, at: pinch?.at ?? e.timeStamp};
                    return;
                }
                press(e, p);
                if (pen) {
                    pan = {id: e.pointerId, ...p, turn: false};
                    return;
                }
            }
            if (e.button === 1 || (e.button === 0 && space)) {
                e.preventDefault();
                pan = {id: e.pointerId, ...p, turn: space && e.shiftKey};
                need();
                return;
            }
            if (session.asking) {
                if (e.button === 0) finish(beginGesture(session, sampleOf(e), modsOf(e)));
                return;
            }
            const line = e.button === 0 && prefs().rulers ? lineAt(p) : null;
            if (line) {
                dragLine(session, line.axis, line.index, el, e);
                return;
            }
            const {tool, select, modal, view} = session.state;
            if (e.button === 0 && tool === 'hand') {
                pan = {id: e.pointerId, ...p, turn: false};
                need();
                return;
            }
            if (e.button === 0 && tool === 'zoom') {
                zooming = {id: e.pointerId, at: p, scale: view.scale, moved: false};
                need();
                return;
            }
            if (e.button === 0 && tool === 'select' && select.kind === 'polygon' && !modal) {
                const at = toDoc(p);
                if (!corners) {
                    corners = new PolyLasso(session, at);
                } else if (corners.add(at, 1 / session.state.view.scale)) {
                    corners = null;
                }
                need();
                return;
            }
            if (e.button === 0 && tool === 'plane' && !modal && (corners || !planeAt(session, toDoc(p), 1 / session.state.view.scale))) {
                const at = toDoc(p);
                if (session.state.blocked) {
                    session.set({blocked: null});
                }
                if (!corners) {
                    corners = new PlaneCorners(session, at);
                } else if (corners.add(at, 1 / session.state.view.scale)) {
                    corners = null;
                }
                need();
                return;
            }
            corners = null;
            if (e.button === 2) {
                const hit = modal instanceof CurveModal ? modal.hit(toDoc(p), 1 / view.scale).point : -1;
                if (hit >= 0) {
                    (modal as CurveModal).remove(hit);
                } else {
                    // 右键取色，按着可以拖着找。
                    session.gesture?.cancel();
                    session.gesture = new Pick(session, toDoc(p));
                    all();
                }
                return;
            }
            if (e.button === 0) {
                held = modal instanceof TransformModal ? handleAt(modal, toDoc(p), 1 / view.scale) : null;
                finish(beginGesture(session, sampleOf(e), modsOf(e)));
            }
        };
        const onMove = (e: PointerEvent): void => {
            const p = local(e);
            hover = p;
            inside = true;
            stylus = e.pointerType === 'pen';
            keys = {alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey};
            if (touches.has(e.pointerId)) {
                touches.set(e.pointerId, p);
            }
            if (hold?.id === e.pointerId) {
                if (!hold.timer) {
                    hold.at = p;
                    pickHere(p);
                    return;
                }
                if (Math.hypot(p.x - hold.at.x, p.y - hold.at.y) > 8) {
                    letGo();
                }
            }
            if (pinch && touches.size >= 2) {
                const now = spread();
                const {view} = session.state;
                const scale = view.scale * now.distance / Math.max(1, pinch.distance);
                const turn = now.angle - pinch.angle;
                if (!pinch.moved && Math.abs(now.distance - pinch.distance) < 8 && Math.abs(turn) < 0.08 &&
                    Math.hypot(now.middle.x - pinch.middle.x, now.middle.y - pinch.middle.y) < 8) {
                    return;
                }
                const k = scale / view.scale;
                const [c, s] = [Math.cos(turn) * k, Math.sin(turn) * k];
                const [dx, dy] = [view.x - pinch.middle.x, view.y - pinch.middle.y];
                session.set({view: {...view, scale, angle: view.angle + turn, x: now.middle.x + (dx * c) - (dy * s), y: now.middle.y + (dx * s) + (dy * c)}});
                pinch = {...pinch, ...now, moved: true};
                return;
            }
            if (pan && pan.id === e.pointerId) {
                const {view} = session.state;
                if (pan.turn) {
                    const {width, height} = size.current;
                    const angle = (q: Point): number => Math.atan2(q.y - (height / 2), q.x - (width / 2));
                    session.turnView(width, height, angle(p) - angle(pan));
                } else {
                    session.set({view: {...view, x: view.x + p.x - pan.x, y: view.y + p.y - pan.y}});
                }
                pan = {...pan, ...p};
                return;
            }
            if (zooming?.id === e.pointerId) {
                // 往右拖放大，往左拖缩小。
                const by = p.x - zooming.at.x;
                zooming.moved ||= Math.abs(by) > 4;
                if (zooming.moved) {
                    const to = zooming.scale * Math.exp(by * 0.01);
                    session.zoomAt(zooming.at, session.state.doc.pixel && to > 1 ? Math.round(to) : to);
                }
                need();
                return;
            }
            const events = e.getCoalescedEvents?.() ?? [];
            const samples = (events.length ? events : [e]).map(sampleOf);
            if (corners) {
                corners.to(samples[samples.length - 1]);
            } else {
                session.gesture?.move(samples, modsOf(e));
                tell(samples);
            }
            need();
        };
        const onUp = (e: PointerEvent): void => {
            touches.delete(e.pointerId);
            const picked = hold?.id === e.pointerId && !hold.timer;
            letGo();
            if (picked) {
                need();
                return;
            }
            if (pinch) {
                if (!touches.size) {
                    // 点一下就抬起：两指撤销，三指重做。
                    if (!pinch.moved && e.timeStamp - pinch.at < 350) {
                        if (pinch.count >= 3) session.redo(); else session.undo();
                    }
                    pinch = null;
                }
                return;
            }
            if (pan?.id === e.pointerId) {
                pan = null;
                need();
                return;
            }
            if (zooming?.id === e.pointerId) {
                if (!zooming.moved) {
                    stepZoom(session, zooming.at, e.altKey ? -1 : 1);
                }
                zooming = null;
                need();
                return;
            }
            held = null;
            const {gesture} = session;
            if (!gesture) {
                return;
            }
            session.gesture = null;
            hush();
            gesture.up(modsOf(e));
            all();
        };
        const onCancel = (e: PointerEvent): void => {
            touches.delete(e.pointerId);
            letGo();
            pan = null;
            pinch = null;
            zooming = null;
            held = null;
            drop();
        };
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            const {view, doc} = session.state;
            // 触控板两指捏合也报成按着 Ctrl 的滚轮，那个永远是缩放。
            const held = e.ctrlKey || e.metaKey;
            const zooms = held && !ctrl ? true : held !== (prefs().wheel === 'zoom');
            if (!zooms || e.shiftKey) {
                const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
                session.set({view: {...view, x: view.x - dx, y: view.y - dy}});
                return;
            }
            const p = local(e);
            if (!doc.pixel) {
                session.zoomAt(p, view.scale * Math.exp(-e.deltaY * (Math.abs(e.deltaY) < 40 ? 0.01 : 0.0022)));
                return;
            }
            wheel += e.deltaY;
            if (Math.abs(wheel) >= 40) {
                stepZoom(session, p, wheel < 0 ? 1 : -1);
                wheel = 0;
            }
        };
        let ctrl = false;
        const onKey = (e: KeyboardEvent): void => {
            ctrl = e.key === 'Control' || e.key === 'Meta' ? e.type === 'keydown' : e.ctrlKey || e.metaKey;
            keys = {alt: e.altKey, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey};
            if (inside) {
                need();
            }
            if (e.code === 'Space' && (e.type === 'keyup' || el.closest('.paint-panel')?.matches(':hover'))) {
                const typing = (e.target as HTMLElement | null)?.closest?.('input, textarea, select, [contenteditable]');
                if (!typing) {
                    space = e.type === 'keydown';
                    need();
                    if (space) e.preventDefault();
                }
            } else if (corners && e.type === 'keydown' && (e.key === 'Escape' || e.key === 'Enter')) {
                e.preventDefault();
                e.stopImmediatePropagation();
                if (e.key === 'Enter') corners.close();
                corners = null;
                need();
            } else if (e.key === 'Escape' && e.type === 'keydown' && session.gesture) {
                e.stopImmediatePropagation();
                drop();
            } else if (e.key === 'Escape' && e.type === 'keydown' && session.asking) {
                e.stopImmediatePropagation();
                session.asking = null;
                endAsk();
                need();
            }
        };
        const onLeave = (): void => {
            inside = false;
            need();
        };

        const measure = (): void => {
            const box = el.getBoundingClientRect();
            const dpr = window.devicePixelRatio || 1;
            if (box.width < 2 || box.height < 2) {
                return;
            }
            const first = !size.current.width;
            const before = size.current;
            size.current = session.viewport = {width: box.width, height: box.height};
            // 画布的每个像素正好对着屏幕的一个像素：面板的宽、位置常带小数，直接铺满会整张糊掉。
            const shift = [box.left, box.top].map(v => (Math.ceil((v * dpr) - 0.01) / dpr) - v);
            for (const layer of [canvas, top]) {
                layer.width = Math.ceil(box.width * dpr);
                layer.height = Math.ceil(box.height * dpr);
                Object.assign(layer.style, {
                    left: `${shift[0]}px`, top: `${shift[1]}px`, width: `${layer.width / dpr}px`, height: `${layer.height / dpr}px`
                });
            }
            if (first) {
                session.fitView(box.width, box.height, false);
            } else {
                // 旁边的栏开合：画布正中的那一点留在正中。
                const {view} = session.state;
                session.set({view: {...view, x: view.x + ((box.width - before.width) / 2), y: view.y + ((box.height - before.height) / 2)}});
            }
            // 改了尺寸画布就空了，等下一帧再画会闪一下。
            cancelAnimationFrame(raf);
            dirty = true;
            paint(performance.now());
        };
        size.current = {width: 0, height: 0};
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        const stopPaint = session.onPaint(all);
        const offTheme = onThemeApplied(need);
        const offPick = registerPickSource({host: el, ask: take => {
            session.asking = take;
            need();
        }});
        const prevent = (e: Event): void => e.preventDefault();
        const onDouble = (): void => {
            const {modal} = session.state;
            if (modal instanceof CurveModal) modal.apply();
        };
        el.addEventListener('dblclick', onDouble);
        el.addEventListener('pointerdown', onDown);
        el.addEventListener('pointermove', onMove);
        el.addEventListener('pointerup', onUp);
        el.addEventListener('pointercancel', onCancel);
        el.addEventListener('pointerleave', onLeave);
        el.addEventListener('contextmenu', prevent);
        el.addEventListener('wheel', onWheel, {passive: false});
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('keyup', onKey, true);
        return () => {
            cancelAnimationFrame(raf);
            hush();
            session.gesture?.cancel();
            session.gesture = null;
            ro.disconnect();
            stopPaint();
            offTheme();
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('keyup', onKey, true);
            el.removeEventListener('dblclick', onDouble);
            offPick();
            el.removeEventListener('pointerdown', onDown);
            el.removeEventListener('pointermove', onMove);
            el.removeEventListener('pointerup', onUp);
            el.removeEventListener('pointercancel', onCancel);
            el.removeEventListener('pointerleave', onLeave);
            el.removeEventListener('contextmenu', prevent);
            el.removeEventListener('wheel', onWheel);
        };
    }, [session, size]);

    return (
        <>
            <div ref={host} className={`be-host${rulers ? ' has-rulers' : ''}`}>
                <canvas ref={base} />
                <canvas ref={over} />
            </div>
            {rulers ? <Rulers session={session} host={host} /> : null}
            <ScrollEdges session={session} />
        </>
    );
};

export default View;
