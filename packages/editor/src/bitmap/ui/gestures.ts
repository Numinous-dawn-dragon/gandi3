import {baseBrush, Brush, BrushPath, Dab, Sample} from '../model/brush';
import {adjust, parseHex, toHex} from '../model/colour';
import {runFilter} from '../model/filter';
import {renderGradient} from '../model/gradient';
import {BitmapDoc} from '../model/doc';
import {Guide, along, axisToward, pointsOf} from '../model/guides';
import {ImageStamp, ellipseCells, fillRows, rectCells, snapLine} from '../model/pixel';
import {Point, ellipsePoints, polygonMask, rectPoints, selectionOf} from '../model/select';
import {recognise} from '../model/shape';
import {nearestSegment, splineThrough} from '../model/spline';
import {Pin, Plane, scaleAt, spotsOf} from '../model/plane';
import {Smudge} from '../model/smudge';
import {Ink, InkStyle, PixelLine, inkMask, rampOf, settleInk, stampDabs} from '../model/stroke';
import {Box, SurfaceEdit, TILE, unionBox} from '../model/surface';
import {Mesh, Quad, drop, isConvex, mapQuad} from '../model/transform';
import {noteColour, prefs} from '../io/prefs';
import {BitmapSession, CutModal, Hand, Handle, LiquifyModal, Modal, PinModal, State, Target, ToneKind, TransformModal, inkToolOf, isPaint} from './session';
import {t} from '@/i18n/core';
import {endAsk} from '@/ui/pickSource';

/** 按下到抬起的一次操作。坐标都是画布像素。 */
export interface Gesture {
    move (samples: readonly Sample[], mods: Mods): void;
    /** 每帧一次，手停着不动也会来。 */
    tick? (time: number): void;
    up (mods: Mods): void;
    cancel (): void;
    /** 重放时先攒着不合进图层，放完再合一次。 */
    hold? (on: boolean): void;
    /** 画在画面上层的辅助线：套索、形状的轮廓。 */
    guide? (): {points: readonly Point[]; closed: boolean} | null;
}

export interface Mods {
    shift: boolean;
    ctrl: boolean;
    alt: boolean;
    pen: boolean;
    /** 屏幕上一个像素是画布上的多少，命中手柄用。 */
    reach: number;
    /** 笔刷随机的种子：重画同一笔要一模一样。 */
    seed?: number;
}

/** 对称和平铺：一个印章要落到哪几处。 */
type Place = (dab: Dab) => Dab;

const placesOf = ({state}: BitmapSession): Place[] => {
    const {mode, count, x, y} = state.symmetry;
    const across: Place = d => ({...d, x: (2 * x) - d.x, angle: Math.PI - d.angle});
    const down: Place = d => ({...d, y: (2 * y) - d.y, angle: -d.angle});
    const same: Place = d => d;
    switch (mode) {
    case 'x':
        return [same, across];
    case 'y':
        return [same, down];
    case 'xy':
        return [same, across, down, d => across(down(d))];
    case 'radial':
        return Array.from({length: count}, (_, i): Place => {
            const turn = i / count * Math.PI * 2;
            const [c, s] = [Math.cos(turn), Math.sin(turn)];
            return d => ({
                ...d, x: x + ((d.x - x) * c) - ((d.y - y) * s), y: y + ((d.x - x) * s) + ((d.y - y) * c), angle: d.angle + turn
            });
        });
    default:
        return [same];
    }
};

const pointAt = (place: Place, {x, y}: Point): Point => place({x, y, size: 0, angle: 0, flow: 0, at: 0});

/** 平铺时，压着边的印章在对面也盖一份。 */
const wrapDabs = (dabs: readonly Dab[], width: number, height: number): Dab[] => dabs.flatMap(dab => {
    const reach = (dab.size * 0.75) + 2;
    const x = ((dab.x % width) + width) % width;
    const y = ((dab.y % height) + height) % height;
    const xs = [x, ...(x < reach ? [x + width] : []), ...(x > width - reach ? [x - width] : [])];
    const ys = [y, ...(y < reach ? [y + height] : []), ...(y > height - reach ? [y - height] : [])];
    return ys.flatMap(ny => xs.map(nx => ({...dab, x: nx, y: ny})));
});

const styleOf = (session: BitmapSession, target: Target, erase: boolean): InkStyle => {
    const {doc, colour, shade} = session.state;
    const hand = session.state.hands[erase ? 'eraser' : 'brush'];
    const ramp = shade && !erase && !target.mask && hand.brush.pixel ? rampOf(doc.palette.map(parseHex), shade) : null;
    return {
        mode: erase ? 'erase' : ramp ? 'shade' : 'paint', colour: parseHex(colour), opacity: hand.opacity,
        keepAlpha: !target.mask && isPaint(target.layer) && target.layer.keepAlpha,
        selection: doc.selection?.mask ?? null, wet: hand.brush.wet, ...(ramp ? {ramp} : {}),
        ...(erase || target.mask ? {} : {blend: session.state.blend, source: session.fabricOf(target)})
    };
};

/** 仿制图章：来源和落笔在同一个透视平面里时，沿着平面取，远近大小跟着变。 */
const alongPlane = (session: BitmapSession, from: Point, first: Point): Partial<NonNullable<InkStyle['source']>> => {
    const {clonePlane, doc} = session.state;
    const plane = clonePlane && !doc.pixel ? session.planes.find(p => p.holds(from) && p.holds(first)) : undefined;
    const [a, b] = [plane?.toPlane(from), plane?.toPlane(first)];
    return plane && a && b ? {from: (x, y) => {
        const p = plane.toPlane({x, y});
        return p && plane.toImage({x: p.x + a.x - b.x, y: p.y + a.y - b.y});
    }} : {};
};

/** 局部处理：每一块处理后的样子，用到时才算，一笔之内只算一次。 */
const toneOf = (kind: ToneKind, edit: SurfaceEdit, size: number): ((key: number) => Uint8ClampedArray) => {
    const made = new Map<number, Uint8ClampedArray>();
    const {columns} = edit.surface;
    const radius = Math.min(24, Math.max(2, size * 0.12));
    const margin = kind === 'blur' || kind === 'sharpen' ? Math.ceil(radius * 2) : 0;
    const side = TILE + (margin * 2);
    return key => {
        let tile = made.get(key);
        if (!tile) {
            const data = edit.readOriginal({
                x: ((key % columns) * TILE) - margin, y: (Math.floor(key / columns) * TILE) - margin, width: side, height: side
            });
            if (margin) {
                const out = runFilter({width: side, height: side, data}, kind === 'blur' ? {type: 'blur', radius} :
                    {type: 'sharpen', amount: 1.2, radius: Math.min(6, radius)});
                tile = new Uint8ClampedArray(TILE * TILE * 4);
                for (let y = 0; y < TILE; y++) {
                    const from = (((y + margin) * side) + margin) * 4;
                    tile.set(out.subarray(from, from + (TILE * 4)), y * TILE * 4);
                }
            } else {
                adjust(data, null, {
                    hue: 0, contrast: 0, lightness: {dodge: 40, burn: -40}[kind as string] ?? 0,
                    saturation: {vivid: 60, dull: -70}[kind as string] ?? 0
                });
                tile = data;
            }
            made.set(key, tile);
        }
        return tile;
    };
};

/**
 * 贴着辅助线走。起笔后走出一小段才定方向，定了就不再换。
 *
 * 像素笔要一格一格给：两点之间随便连，台阶会长短不齐。
 */
class Rail {
    private readonly guide: Guide;
    private readonly from: Point;
    private readonly far: number;
    private axis: Point | null = null;
    private last: number | null = null;

    constructor (guide: Guide, from: Point, reach: number) {
        this.guide = guide;
        this.from = from;
        this.far = reach * 7;
    }

    /** 还没定方向时是 null：这个点先不画。 */
    at (p: Point): Point | null {
        if (!this.axis) {
            if (Math.hypot(p.x - this.from.x, p.y - this.from.y) < this.far) {
                return null;
            }
            this.axis = axisToward(this.guide, this.from, p);
        }
        return this.axis ? along(this.from, this.axis, p) : p;
    }

    cells (p: Point): Point[] {
        const {axis, from} = this;
        if (!axis) {
            return [];
        }
        const flat = Math.abs(axis.x) >= Math.abs(axis.y);
        const [m0, o0, slope] = flat ? [from.x, from.y, axis.y / axis.x] : [from.y, from.x, axis.x / axis.y];
        const end = Math.floor(flat ? p.x : p.y);
        let m = this.last ?? Math.floor(m0);
        const out: Point[] = [];
        while (m !== end) {
            m += Math.sign(end - m);
            const o = Math.floor(o0) + Math.floor(((m - Math.floor(m0)) * slope) + 1e-6) + 0.5;
            out.push(flat ? {x: m + 0.5, y: o} : {x: o, y: m + 0.5});
        }
        this.last = m;
        return out;
    }
}

/** 沿着现成的点画一遍：直线、形状、停笔成形。 */
const tracePath = (session: BitmapSession, ink: Ink, hand: Hand, points: readonly Point[], closed: boolean): void => {
    const {doc, tiled, clean} = session.state;
    const {brush, size} = hand;
    const line = closed ? [...points, points[0]] : points;
    for (const place of placesOf(session)) {
        if (brush.pixel) {
            const pen = new PixelLine(ink, {size, clean: clean && size === 1, wrap: tiled, ...brush.pixel});
            line.forEach(p => {
                const q = pointAt(place, p);
                pen.to(q.x, q.y);
            });
            continue;
        }
        // 形状的边粗细要匀，不套压感和起收笔。
        const path = new BrushPath(brush, {
            size, smoothing: 0, hasPressure: true, seed: 7, colour: parseHex(session.state.colour), back: parseHex(session.state.back)
        });
        let time = 0;
        for (let i = 0; i < line.length; i++) {
            const from = line[Math.max(0, i - 1)];
            const steps = i ? Math.max(1, Math.ceil(Math.hypot(line[i].x - from.x, line[i].y - from.y) / 6)) : 1;
            for (let n = 1; n <= steps; n++) {
                const k = n / steps;
                path.add({x: from.x + ((line[i].x - from.x) * k), y: from.y + ((line[i].y - from.y) * k), pressure: 1, time: time++});
            }
            // 拐角处重复一点，曲线不会把角磨圆。
            path.add({...line[i], pressure: 1, time: time++});
        }
        path.finish();
        const dabs = path.dabs.map(place);
        stampDabs(ink, brush, tiled ? wrapDabs(dabs, doc.width, doc.height) : dabs);
    }
};

class Stroke implements Gesture {
    private readonly session: BitmapSession;
    private readonly target: Target;
    private readonly edit: SurfaceEdit;
    private readonly hand: Hand;
    private readonly places: Place[];
    private readonly style: InkStyle | null;
    private readonly erase: boolean;
    private ink: Ink;
    private path: BrushPath | null = null;
    private dual: {path: BrushPath; brush: Brush} | null = null;
    private readonly pens: PixelLine[] = [];
    private readonly smudges: Smudge[] = [];
    private readonly stamps: ImageStamp[] = [];
    private readonly raw: Sample[] = [];
    private total: Box | null = null;
    private still = 0;
    private snapped = false;
    private held = false;
    private readonly rail: Rail | null;

    constructor (session: BitmapSession, target: Target, first: Sample, mods: Mods) {
        const {state} = session;
        const {tool, doc, colour, back} = state;
        const slot = inkToolOf(tool) ?? 'brush';
        const hand = state.hands[slot];
        this.session = session;
        this.target = target;
        this.hand = hand;
        this.erase = tool === 'eraser';
        const {guide} = state;
        this.rail = guide.kind !== 'none' && guide.snap && !(mods.shift && session.lastPoint) ? new Rail(guide, first, mods.reach) : null;
        this.edit = new SurfaceEdit(target.surface);
        this.ink = new Ink(target.surface);
        this.places = placesOf(session);
        const {brush, size} = hand;
        const keepAlpha = !target.mask && isPaint(target.layer) && target.layer.keepAlpha;
        const selection = doc.selection?.mask ?? null;
        const mixing = tool === 'brush' && brush.mix;
        if (tool === 'brush' && state.stamp && !target.mask) {
            const {stamp} = state;
            this.style = null;
            this.places.forEach(() => this.stamps.push(new ImageStamp(this.edit, stamp, keepAlpha)));
        } else if (tool === 'smudge' || mixing) {
            this.style = null;
            this.places.forEach(() => this.smudges.push(new Smudge(this.edit, brush, size, {
                strength: mixing ? mixing.strength : hand.opacity * 0.98, selection, keepAlpha,
                ...(mixing ? {paint: {colour: parseHex(colour), load: mixing.load}} : {})
            })));
        } else if (tool === 'tone') {
            this.style = {mode: 'replace', colour: [0, 0, 0], opacity: hand.opacity, keepAlpha, selection, made: toneOf(state.tone, this.edit, size)};
        } else {
            this.style = styleOf(session, target, this.erase);
            if (tool === 'clone' && session.cloneFrom) {
                const all = {x: 0, y: 0, width: doc.width, height: doc.height};
                this.style.source = {
                    width: doc.width, height: doc.height, data: target.surface.read(all), wrap: state.tiled,
                    dx: Math.round(session.cloneFrom.x - first.x), dy: Math.round(session.cloneFrom.y - first.y),
                    ...alongPlane(session, session.cloneFrom, first)
                };
            }
        }
        if (brush.pixel && this.style) {
            const pen = {size, clean: state.clean && size === 1, wrap: state.tiled, ...brush.pixel};
            this.places.forEach(() => this.pens.push(new PixelLine(this.ink, pen)));
        } else {
            const options = {
                size, smoothing: state.smoothing, hasPressure: mods.pen, seed: mods.seed ?? Math.floor(Math.random() * 1e9),
                colour: parseHex(colour), back: parseHex(back)
            };
            this.path = new BrushPath(brush, options);
            if (brush.dual && this.style) {
                const second: Brush = {...baseBrush, id: '', name: '', group: '', tip: brush.dual.tip, spacing: brush.dual.spacing,
                    scatter: brush.dual.scatter, turn: 'random'};
                this.dual = {brush: second, path: new BrushPath(second, {...options, size: size * brush.dual.scale})};
                this.ink.second = new Ink(target.surface);
            }
        }
        if (mods.shift && session.lastPoint) {
            // 从上一笔的终点连一条直线过来。
            const from = session.lastPoint;
            const length = Math.hypot(first.x - from.x, first.y - from.y);
            const steps = this.pens.length ? 1 : Math.max(1, Math.ceil(length / 8));
            for (let i = 0; i <= steps; i++) {
                const k = i / steps;
                this.put({...first, x: from.x + ((first.x - from.x) * k), y: from.y + ((first.y - from.y) * k), time: first.time - ((steps - i) * 60)});
            }
        }
        this.put(first);
        this.show();
    }

    private put (sample: Sample): void {
        this.raw.push(sample);
        this.pens.forEach((pen, i) => {
            const p = pointAt(this.places[i], sample);
            pen.to(p.x, p.y);
        });
        this.stamps.forEach((stamp, i) => this.touch(stamp.to(pointAt(this.places[i], sample))));
        if (this.path && !this.stamps.length) {
            this.lay(this.path.add(sample));
        }
        this.layDual(this.dual?.path.add(sample));
    }

    private spread (dabs: readonly Dab[], place: Place): readonly Dab[] {
        const {tiled, doc} = this.session.state;
        const placed = dabs.map(place);
        return tiled ? wrapDabs(placed, doc.width, doc.height) : placed;
    }

    private lay (dabs: readonly Dab[]): void {
        if (!dabs.length) {
            return;
        }
        this.places.forEach((place, i) => {
            if (this.smudges.length) {
                // 涂抹要连着走，平铺时跳到对面会把颜色甩过去，所以不绕。
                this.touch(this.smudges[i].add(dabs.map(place)));
            } else {
                stampDabs(this.ink, this.hand.brush, this.spread(dabs, place));
            }
        });
    }

    private layDual (dabs?: readonly Dab[]): void {
        const {second} = this.ink;
        if (dabs?.length && second && this.dual) {
            const {brush} = this.dual;
            this.places.forEach(place => stampDabs(second, brush, this.spread(dabs, place)));
            this.ink.dirty = unionBox(this.ink.dirty, second.dirty);
            second.dirty = null;
        }
    }

    private touch (box: Box | null): void {
        this.total = unionBox(this.total, box);
        this.session.refresh(box);
    }

    private show (): void {
        if (this.style && !this.held) {
            this.touch(settleInk(this.edit, this.ink, this.style));
        }
    }

    hold (on: boolean): void {
        this.held = on;
        this.show();
    }

    move (samples: readonly Sample[], mods: Mods): void {
        if (this.snapped) {
            return;
        }
        const last = this.raw[this.raw.length - 1];
        const now = samples[samples.length - 1];
        if (now && Math.hypot(now.x - last.x, now.y - last.y) > mods.reach * 3) {
            this.still = now.time;
        }
        samples.forEach(sample => {
            const at = this.rail ? this.rail.at(sample) : sample;
            if (this.rail && at && this.pens.length) {
                this.rail.cells(at).forEach(cell => this.put({...sample, ...cell}));
            } else if (at) {
                this.put({...sample, ...at});
            }
        });
        this.show();
    }

    tick (time: number): void {
        if (this.snapped) {
            return;
        }
        if (this.path && !this.stamps.length) {
            this.lay(this.path.tick(time));
            this.layDual(this.dual?.path.tick(time));
            this.show();
        }
        const {quickShape, quickShapeDelay} = prefs();
        if (quickShape && this.style && !this.pens.length && this.still && time - this.still > quickShapeDelay) {
            this.still = 0;
            const found = recognise(this.raw);
            const span = this.raw.reduce((most, p) => Math.max(most, Math.hypot(p.x - this.raw[0].x, p.y - this.raw[0].y)), 0);
            if (found && span > this.hand.size * 1.5) {
                this.snapped = true;
                this.ink.clear();
                this.ink.second = null;
                tracePath(this.session, this.ink, this.hand, found.points, found.closed);
                this.show();
            }
        }
    }

    up (): void {
        const {session, style} = this;
        if (!this.snapped && this.path && !this.stamps.length) {
            const {dabs, redraw} = this.path.finish();
            if (redraw && style) {
                // 收笔变细改了前面的印章，整笔重盖。
                this.ink.clear();
                this.lay(this.path.dabs);
                this.layDual(this.dual?.path.dabs);
            } else {
                this.lay(dabs);
            }
            this.layDual(this.dual?.path.finish().dabs);
            this.show();
        }
        const end = this.raw[this.raw.length - 1];
        session.lastPoint = {x: end.x, y: end.y};
        if (!this.erase && style?.mode === 'paint' && !this.target.mask && session.state.tool !== 'clone') {
            noteColour(session.state.colour);
        }
        if (!session.settleEdit(this.edit, this.total, this.target)) {
            this.diagnose(end);
        }
    }

    /** 一笔下去什么都没变：说清楚为什么。 */
    private diagnose (at: Point): void {
        const {session} = this;
        const {doc, hands} = session.state;
        const selection = doc.selection;
        const [x, y] = [Math.floor(at.x), Math.floor(at.y)];
        const inside = x >= 0 && y >= 0 && x < doc.width && y < doc.height;
        if (!inside) {
            return;
        }
        if (selection && !selection.mask[(y * doc.width) + x]) {
            session.explain(at, t('这里在选区外面'), {label: t('取消选区'), run: () => session.select(null)});
        } else if (isPaint(this.target.layer) && this.target.layer.keepAlpha && !this.erase) {
            const {id} = this.target.layer;
            session.explain(at, t('已锁定透明，只能画在已有像素上'), {label: t('解除'), run: () => session.patch(id, {keepAlpha: false})});
        } else if (hands[this.erase ? 'eraser' : 'brush'].opacity < 0.02) {
            session.explain(at, t('不透明度是 0'), {label: t('调到 100%'), run: () => session.setHand({opacity: 1})});
        }
    }

    cancel (): void {
        this.edit.cancel();
        this.session.refresh(this.total);
    }
}

/** 拖出来的东西：每动一下从头重画。形状、渐变、圈填共用。 */
abstract class Redraw implements Gesture {
    protected readonly session: BitmapSession;
    protected readonly target: Target;
    protected readonly edit: SurfaceEdit;
    protected readonly from: Sample;
    protected to: Point;
    protected mods: Mods;
    private shown: Box | null = null;
    private fresh = false;
    private held = false;

    constructor (session: BitmapSession, target: Target, first: Sample, mods: Mods) {
        this.session = session;
        this.target = target;
        this.edit = new SurfaceEdit(target.surface);
        this.from = first;
        this.to = first;
        this.mods = mods;
    }

    protected abstract draw (): Box | null;

    move (samples: readonly Sample[], mods: Mods): void {
        this.to = samples[samples.length - 1] ?? this.to;
        this.mods = mods;
        this.fresh = true;
    }

    hold (on: boolean): void {
        this.held = on;
    }

    /** 一帧最多重画一次。 */
    tick (): void {
        if (this.fresh && !this.held) {
            this.fresh = false;
            this.edit.cancel();
            const box = this.draw();
            this.session.refresh(unionBox(this.shown, box));
            this.shown = box;
        }
    }

    up (mods: Mods): void {
        this.mods = mods;
        this.fresh = true;
        this.tick();
        this.session.settleEdit(this.edit, this.shown, this.target);
    }

    cancel (): void {
        this.edit.cancel();
        this.session.refresh(this.shown);
    }
}

class ShapeDrag extends Redraw {
    protected draw (): Box | null {
        const {session, from, mods} = this;
        const {shape, hands, doc} = session.state;
        const hand = hands.brush;
        const pixel = Boolean(hand.brush.pixel);
        const ink = new Ink(this.target.surface);
        const cell = (p: Point): Point => (pixel ? {x: Math.floor(p.x), y: Math.floor(p.y)} : p);
        let [a, b] = [cell(from), cell(this.to)];
        if (mods.shift) {
            if (shape.kind === 'line' || shape.kind === 'curve') {
                if (pixel) {
                    b = snapLine(a, b);
                } else {
                    const angle = Math.round(Math.atan2(b.y - a.y, b.x - a.x) / (Math.PI / 12)) * (Math.PI / 12);
                    const length = Math.hypot(b.x - a.x, b.y - a.y);
                    b = {x: a.x + (Math.cos(angle) * length), y: a.y + (Math.sin(angle) * length)};
                }
            } else {
                const side = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
                b = {x: a.x + (Math.sign(b.x - a.x || 1) * side), y: a.y + (Math.sign(b.y - a.y || 1) * side)};
            }
        }
        if (mods.alt) {
            a = {x: (2 * a.x) - b.x, y: (2 * a.y) - b.y};
        }
        const open = shape.kind === 'line' || shape.kind === 'curve';
        const {guide} = session.state;
        const axis = open && !mods.shift && guide.kind !== 'none' && guide.snap ? axisToward(guide, a, b) : null;
        if (axis) {
            b = cell(along(a, axis, b));
        }
        if (pixel && (shape.kind === 'rect' || shape.kind === 'ellipse')) {
            const cells = (shape.kind === 'rect' ? rectCells : ellipseCells)(a, b);
            const dot = {size: 1, shape: 'square' as const, dither: false, clean: false, wrap: session.state.tiled};
            const put = (list: readonly Point[], size: number): void => placesOf(session).forEach(place => list.forEach(c => {
                const p = pointAt(place, {x: c.x + 0.5, y: c.y + 0.5});
                new PixelLine(ink, {...dot, size}).to(p.x, p.y);
            }));
            if (shape.fill) {
                put(fillRows(cells), 1);
            }
            if (shape.stroke || !shape.fill) {
                put(cells, hand.size);
            }
        } else {
            const points = open ? [a, b] : shape.kind === 'rect' ? rectPoints(a, b) :
                shape.kind === 'ellipse' ? ellipsePoints(a, b) : starless(a, b, shape.sides);
            if (shape.fill && !open) {
                placesOf(session).forEach(place =>
                    inkMask(ink, polygonMask(points.map(p => pointAt(place, p)), doc.width, doc.height, !pixel)));
            }
            if (shape.stroke || !shape.fill || open) {
                tracePath(session, ink, hand, points, !open);
            }
        }
        return settleInk(this.edit, ink, {...styleOf(session, this.target, false), mode: 'paint'});
    }
}

/** 框里的正多边形，尖朝上。 */
const starless = (a: Point, b: Point, sides: number): Point[] => Array.from({length: sides}, (_, i) => {
    const turn = (i / sides * Math.PI * 2) - (Math.PI / 2);
    return {
        x: ((a.x + b.x) / 2) + (Math.cos(turn) * Math.abs(b.x - a.x) / 2),
        y: ((a.y + b.y) / 2) + (Math.sin(turn) * Math.abs(b.y - a.y) / 2)
    };
});

/**
 * 曲线：线经过放下的每个点，点和线都能接着拖，满意了再落到图层上。
 *
 * 先拖出一段，再点别处接着加点，按在线上拖就是从那里弯。
 */
export class CurveModal implements Modal {
    readonly kind = 'curve';
    points: readonly Point[];
    closed = false;
    private readonly session: BitmapSession;
    private readonly target: Target;
    private readonly edit: SurfaceEdit;
    private readonly unwatch: () => void;
    private shown: Box | null = null;
    private stale = true;
    private look: readonly unknown[] = [];
    private done: {points: readonly Point[]; closed: boolean}[] = [];
    private undone: {points: readonly Point[]; closed: boolean}[] = [];

    static begin (session: BitmapSession, first: Point): Gesture | null {
        const a = session.state.doc.origin ?? {x: 0, y: 0};
        // 先腾出地方，画到外面也看得见。图层对象跟着换了，之后再取。
        session.makeRoom();
        const b = session.state.doc.origin ?? {x: 0, y: 0};
        const at = {x: first.x + b.x - a.x, y: first.y + b.y - a.y};
        const target = session.target(at);
        if (!target) {
            session.shrink();
            return null;
        }
        session.focus(target.layer.id);
        const modal = new CurveModal(session, target, at);
        session.set({modal, tick: session.state.tick + 1});
        return new CurveDrag(modal, 1, at, true);
    }

    private constructor (session: BitmapSession, target: Target, first: Point) {
        this.session = session;
        this.target = target;
        this.edit = new SurfaceEdit(target.surface);
        this.points = [first, first];
        this.look = CurveModal.lookOf(session.state);
        // 画着的时候换颜色、粗细、笔刷，线跟着变。
        this.unwatch = session.onState(() => {
            const look = CurveModal.lookOf(session.state);
            if (look.some((v, i) => v !== this.look[i])) {
                this.look = look;
                this.change();
            }
        });
    }

    private static lookOf ({colour, back, hands, fabric, blend, clean, symmetry, tiled}: State): readonly unknown[] {
        return [colour, back, hands.brush, fabric, blend, clean, symmetry, tiled];
    }

    /** 按下：按在点上是拖它，按在线上是从那里弯，按在别处是接着加一个点。 */
    press (at: Point, mods: Mods): Gesture | null {
        const hit = this.hit(at, mods.reach);
        if (hit.point === 0 && !this.closed && this.points.length > 2) {
            this.note();
            this.closed = true;
            this.change();
            return new CurveDrag(this, 0, at, false);
        }
        this.note();
        if (hit.point >= 0) {
            return new CurveDrag(this, hit.point, at, false, true);
        }
        if (hit.segment < 0 && this.closed) {
            this.done.pop();
            return null;
        }
        const index = hit.segment >= 0 ? hit.segment + 1 : this.points.length;
        this.points = [...this.points.slice(0, index), {x: at.x, y: at.y}, ...this.points.slice(index)];
        this.change();
        return new CurveDrag(this, index, at, false);
    }

    /** 指针落在第几个点上、哪一段线上；都不在是 -1。 */
    hit (at: Point, reach: number): {point: number; segment: number} {
        const point = this.points.findIndex(p => Math.hypot(p.x - at.x, p.y - at.y) <= 9 * reach);
        const {segment, distance} = nearestSegment(this.points, this.closed, at);
        return {point, segment: point < 0 && this.points.length > 1 && distance <= 7 * reach ? segment : -1};
    }

    /** 点一下没拖开：只有一个起点，另一头等下一次点。 */
    settle (): void {
        const [a, b] = this.points;
        if (this.points.length === 2 && a.x === b.x && a.y === b.y) {
            this.points = [a];
            this.change();
        }
    }

    place (index: number, to: Point): void {
        this.points = this.points.map((p, i) => (i === index ? {x: to.x, y: to.y} : p));
        this.change();
    }

    remove (index: number): void {
        if (this.points.length > 2) {
            this.note();
            this.points = this.points.filter((_, i) => i !== index);
            this.closed &&= this.points.length > 2;
            this.change();
        }
    }

    close (on: boolean): void {
        this.note();
        this.closed = on;
        this.change();
    }

    private note (): void {
        this.done.push({points: this.points, closed: this.closed});
        this.undone = [];
    }

    /** 按了一下点、没拖开：刚记的那一步不算。 */
    idle (): void {
        this.done.pop();
    }

    private change (): void {
        this.stale = true;
        this.session.set({tick: this.session.state.tick + 1});
    }

    step (back: boolean): boolean {
        const [from, to] = back ? [this.done, this.undone] : [this.undone, this.done];
        const last = from.pop();
        if (!last) {
            return !back;
        }
        to.push({points: this.points, closed: this.closed});
        Object.assign(this, last);
        this.change();
        return true;
    }

    catchUp (): boolean {
        if (this.stale) {
            this.stale = false;
            const {session, points, closed} = this;
            this.edit.cancel();
            const ink = new Ink(this.target.surface);
            tracePath(session, ink, session.state.hands.brush, splineThrough(points, closed), closed && points.length > 2);
            const box = settleInk(this.edit, ink, {...styleOf(session, this.target, false), mode: 'paint'});
            session.refresh(unionBox(this.shown, box));
            this.shown = box;
        }
        return false;
    }

    apply (): void {
        if (this.points.length < 2) {
            this.cancel();
            return;
        }
        const {session} = this;
        this.catchUp();
        this.unwatch();
        noteColour(session.state.colour);
        session.close();
        session.settleEdit(this.edit, this.shown, this.target);
        session.shrink();
    }

    cancel (): void {
        const {session} = this;
        this.unwatch();
        this.edit.cancel();
        session.focus(null);
        session.close();
        session.refresh(this.shown);
        session.shrink();
    }
}

/** 拖曲线上的一个点。first 是刚起笔，拖出来的是第一段。 */
class CurveDrag implements Gesture {
    private readonly modal: CurveModal;
    private readonly index: number;
    private readonly from: Point;
    private readonly start: Point;
    private readonly first: boolean;
    private readonly old: boolean;
    private moved = false;

    /** first 是刚起笔；old 是按在已有的点上。 */
    constructor (modal: CurveModal, index: number, from: Point, first: boolean, old = false) {
        this.modal = modal;
        this.index = index;
        this.from = from;
        this.start = modal.points[index];
        this.first = first;
        this.old = old;
    }

    move (samples: readonly Sample[], mods: Mods): void {
        const to = samples[samples.length - 1];
        const {from, start, first, modal} = this;
        if (!this.moved && Math.hypot(to.x - from.x, to.y - from.y) < 3 * mods.reach) {
            return;
        }
        this.moved = true;
        let at = {x: start.x + to.x - from.x, y: start.y + to.y - from.y};
        if (first && mods.shift) {
            const angle = Math.round(Math.atan2(at.y - from.y, at.x - from.x) / (Math.PI / 12)) * (Math.PI / 12);
            const length = Math.hypot(at.x - from.x, at.y - from.y);
            at = {x: from.x + (Math.cos(angle) * length), y: from.y + (Math.sin(angle) * length)};
        }
        modal.place(this.index, at);
    }

    up (): void {
        if (this.first) {
            this.modal.settle();
        } else if (this.old && !this.moved) {
            this.modal.idle();
        }
    }

    cancel (): void {
        if (this.first) {
            this.modal.cancel();
        } else {
            this.modal.step(true);
        }
    }
}

class GradientDrag extends Redraw {
    protected draw (): Box | null {
        const {session, from, to, mods} = this;
        const {gradient, colour, back, doc, hands} = session.state;
        let end = to;
        if (mods.shift) {
            const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4)) * (Math.PI / 4);
            const length = Math.hypot(to.x - from.x, to.y - from.y);
            end = {x: from.x + (Math.cos(angle) * length), y: from.y + (Math.sin(angle) * length)};
        }
        const {opacity} = hands.brush;
        const box = doc.selection?.box ?? {x: 0, y: 0, width: doc.width, height: doc.height};
        drop(this.edit, renderGradient({
            kind: gradient.kind, from, to: end, repeat: gradient.repeat, dither: gradient.dither, stops: [
                {at: 0, colour: parseHex(colour), alpha: opacity},
                {at: 1, colour: parseHex(gradient.to === 'back' ? back : colour), alpha: gradient.to === 'back' ? opacity : 0}
            ]
        }, box, doc.selection ?? null, doc.width), !this.target.mask && isPaint(this.target.layer) && this.target.layer.keepAlpha);
        return box;
    }
}

/** 拖灭点。 */
class GuideDrag implements Gesture {
    private readonly session: BitmapSession;
    private readonly index: number;
    private readonly before: Guide;

    constructor (session: BitmapSession, index: number) {
        this.session = session;
        this.index = index;
        this.before = session.state.guide;
    }

    move (samples: readonly Sample[], mods: Mods): void {
        const {x, y} = samples[samples.length - 1];
        const {guide} = this.session.state;
        // 两点、三点透视的左右灭点在同一条地平线上；按住 Ctrl 单独动。
        const level = this.index < 2 && guide.kind !== 'one' && !mods.ctrl;
        this.session.set({guide: {...guide, points: guide.points.map((p, i) => (
            i === this.index ? {x, y} : level && i < 2 ? {x: p.x, y} : p)) as unknown as Guide['points']}});
    }

    up (): void { /* 位置已经放进去了。 */ }

    cancel (): void {
        this.session.set({guide: this.before});
    }
}

/** 旋转中心跟着指针走，松手记一步。 */
class CentreDrag implements Gesture {
    private readonly session: BitmapSession;
    private readonly before: BitmapDoc;

    constructor (session: BitmapSession, first: Sample) {
        this.session = session;
        this.before = session.state.doc;
        this.move([first]);
    }

    move (samples: readonly Sample[], mods?: Mods): void {
        const last = samples[samples.length - 1];
        const {doc} = this.session.state;
        if (last) {
            const reach = 8 * (mods?.reach ?? 0);
            const at = {x: this.session.snap('x', last.x, reach, mods?.alt), y: this.session.snap('y', last.y, reach, mods?.alt)};
            // 像素画落在格线或格子正中，别的落在整像素上。
            const snap = (n: number): number => (doc.pixel ? Math.round(n * 2) / 2 : Math.round(n));
            this.session.set({doc: {...doc, centre: {x: snap(at.x), y: snap(at.y)}}});
        }
    }

    up (): void {
        const {session, before} = this;
        const {doc} = session.state;
        session.set({doc: before});
        if (doc.centre.x !== before.centre.x || doc.centre.y !== before.centre.y) {
            session.commit(doc);
        }
    }

    cancel (): void {
        this.session.set({doc: this.before});
    }
}

/** 多边形套索：点一下一个角，点回起点、双击或回车闭合。跨好几次按下抬起，所以不是普通手势。 */
export class PolyLasso {
    private readonly session: BitmapSession;
    private readonly points: Point[];
    private aim: Point;

    constructor (session: BitmapSession, first: Point) {
        this.session = session;
        this.points = [first];
        this.aim = first;
    }

    guide (): {points: readonly Point[]; closed: boolean} {
        return {points: [...this.points, this.aim], closed: this.points.length > 1};
    }

    to (p: Point): void {
        this.aim = p;
        this.session.repaint();
    }

    /** 点了一下；返回 true 是闭合了。 */
    add (p: Point, reach: number): boolean {
        const near = (q: Point, r: number): boolean => Math.hypot(p.x - q.x, p.y - q.y) < r * reach;
        if ((this.points.length > 2 && near(this.points[0], 10)) || near(this.points[this.points.length - 1], 3)) {
            this.close();
            return true;
        }
        this.points.push(p);
        this.to(p);
        return false;
    }

    close (): void {
        const {session, points} = this;
        const {doc} = session.state;
        if (points.length > 2) {
            session.selectMask(polygonMask(points, doc.width, doc.height, !doc.pixel));
        }
        session.repaint();
    }
}

/** 依次点出透视平面的四个角。 */
export class PlaneCorners {
    private readonly session: BitmapSession;
    private readonly points: Point[];
    private aim: Point;

    constructor (session: BitmapSession, first: Point) {
        this.session = session;
        this.points = [first];
        this.aim = first;
    }

    guide (): {points: readonly Point[]; closed: boolean} {
        return {points: [...this.points, this.aim], closed: this.points.length > 1};
    }

    to (p: Point): void {
        this.aim = p;
        this.session.repaint();
    }

    /** 点了一下；返回 true 是四个角齐了。 */
    add (p: Point, reach: number): boolean {
        const last = this.points[this.points.length - 1];
        if (Math.hypot(p.x - last.x, p.y - last.y) < 3 * reach) {
            return false;
        }
        this.points.push(p);
        this.to(p);
        if (this.points.length < 4) {
            return false;
        }
        this.session.addPlane(this.points);
        return true;
    }

    close (): void {
        this.session.repaint();
    }
}

/** 指针落在哪个透视平面的哪里：0–3 是角，4–7 是上右下左的边，-1 是里面。选中的那个优先。 */
export const planeAt = (session: BitmapSession, p: Point, reach: number): {index: number; spot: number} | null => {
    const {planes, state} = session;
    const at = Math.min(state.plane, planes.length - 1);
    const order = [at, ...planes.map((_, i) => i).filter(i => i !== at)].filter(i => i >= 0);
    for (const index of order) {
        const spot = spotsOf(planes[index]).findIndex(q => Math.hypot(p.x - q.x, p.y - q.y) <= 10 * reach);
        if (spot >= 0) {
            return {index, spot};
        }
    }
    const index = order.find(i => planes[i].holds(p));
    return index === undefined ? null : {index, spot: -1};
};

/** 拖平面的角、边；按住 Ctrl 拖边，拉出和它垂直的另一个面。松手记一步。 */
class PlaneDrag implements Gesture {
    private readonly session: BitmapSession;
    private readonly before: BitmapDoc;
    private readonly hit: {index: number; spot: number};
    private readonly plane: Plane;
    private readonly from: Point;
    private readonly raise: boolean;

    constructor (session: BitmapSession, hit: {index: number; spot: number}, first: Point, mods: Mods) {
        this.session = session;
        this.before = session.state.doc;
        this.hit = hit;
        this.plane = session.planes[hit.index];
        this.from = first;
        this.raise = mods.ctrl && hit.spot >= 4;
        session.set({plane: hit.index});
    }

    move (samples: readonly Sample[]): void {
        const {session, before, plane, from, hit: {index, spot}} = this;
        const to = samples[samples.length - 1];
        const planes = before.planes ?? [];
        if (!to || spot < 0) {
            return;
        }
        if (this.raise) {
            const quad = plane.raise(spot - 4, to);
            if (quad) session.set({doc: {...before, planes: [...planes, quad]}, plane: planes.length});
            return;
        }
        const quad = spot >= 4 ? plane.stretch(spot - 4, to) : plane.quad.map((p, i) => (
            i === spot ? {x: p.x + to.x - from.x, y: p.y + to.y - from.y} : p)) as unknown as Quad;
        if (quad && isConvex(quad)) {
            session.set({doc: {...before, planes: planes.map((q, i) => (i === index ? quad : q))}});
        }
    }

    up (): void {
        const {session, before} = this;
        const {doc, plane} = session.state;
        session.set({doc: before});
        session.commit(doc);
        session.set({plane});
    }

    cancel (): void {
        this.session.set({doc: this.before, plane: this.hit.index});
    }
}

/** 指针落在贴图的角上、里面还是外面。 */
export const pinHandleAt = ({pin, plane, corners}: PinModal, at: Point, reach: number): 'move' | 'scale' | 'turn' => {
    if (corners?.some(p => Math.hypot(p.x - at.x, p.y - at.y) <= 10 * reach)) {
        return 'scale';
    }
    const p = plane.toPlane(at);
    const [c, s] = [Math.cos(pin.angle), Math.sin(pin.angle)];
    const [dx, dy] = p ? [p.x - pin.x, p.y - pin.y] : [Infinity, Infinity];
    return Math.abs((dx * c) + (dy * s)) <= pin.width / 2 && Math.abs((dy * c) - (dx * s)) <= pin.height / 2 ? 'move' : 'turn';
};

/** 在平面上移动、缩放、旋转贴图；拖到另一个平面里就换过去。 */
class PinDrag implements Gesture {
    private readonly session: BitmapSession;
    private readonly modal: PinModal;
    private readonly handle: 'move' | 'scale' | 'turn';
    private readonly start: Pin;
    private readonly plane: Plane;
    private readonly from: Point | null;
    private next: {to: Point; mods: Mods} | null = null;

    constructor (session: BitmapSession, modal: PinModal, first: Point, mods: Mods) {
        this.session = session;
        this.modal = modal;
        this.start = modal.pin;
        this.plane = modal.plane;
        this.from = modal.plane.toPlane(first);
        this.handle = pinHandleAt(modal, first, mods.reach);
    }

    /** 离贴图中心多远，按贴图自己的横竖算。 */
    private local (p: Point): [number, number] {
        const {x, y, angle} = this.start;
        const [c, s] = [Math.cos(angle), Math.sin(angle)];
        return [((p.x - x) * c) + ((p.y - y) * s), ((p.y - y) * c) - ((p.x - x) * s)];
    }

    move (samples: readonly Sample[], mods: Mods): void {
        this.next = {to: samples[samples.length - 1], mods};
    }

    tick (): void {
        const {modal, start, from, handle, plane, next} = this;
        this.next = null;
        const at = next && plane.toPlane(next.to);
        if (!next || !from) {
            return;
        }
        if (handle === 'move') {
            const other = plane.holds(next.to) ? undefined : this.session.planes.find(p => p.holds(next.to));
            const there = other?.toPlane(next.to);
            if (other && there) {
                // 换到另一个面：手底下看上去一样大。
                const k = (at ? scaleAt(plane, at) : 0) / Math.max(1e-6, scaleAt(other, there));
                const size = k > 0.01 && k < 100 ? k : 1;
                modal.change({x: there.x + ((start.x - from.x) * size), y: there.y + ((start.y - from.y) * size),
                    width: start.width * size, height: start.height * size, angle: start.angle}, true, other);
            } else if (at) {
                modal.change({...start, tile: modal.pin.tile, x: start.x + at.x - from.x, y: start.y + at.y - from.y}, true, plane);
            }
            return;
        }
        if (!at) {
            return;
        }
        if (handle === 'turn') {
            const by = Math.atan2(at.y - start.y, at.x - start.x) - Math.atan2(from.y - start.y, from.x - start.x);
            const angle = start.angle + by;
            modal.change({angle: next.mods.shift ? Math.round(angle / (Math.PI / 12)) * (Math.PI / 12) : angle}, true);
            return;
        }
        const [[a, b], [c, d]] = [this.local(from), this.local(at)];
        const both = Math.hypot(c, d) / Math.max(1e-6, Math.hypot(a, b));
        const [kx, ky] = next.mods.shift ? [Math.abs(c / (a || 1e-6)), Math.abs(d / (b || 1e-6))] : [both, both];
        modal.change({width: start.width * kx, height: start.height * ky}, true);
    }

    up (): void {
        this.tick();
        this.modal.draw(false);
    }

    cancel (): void {
        this.modal.change(this.start, false, this.plane);
    }
}

/** 涂要移除的东西，松手按周围的样子补上。 */
export class RemoveBrush implements Gesture {
    readonly points: Point[];
    readonly radius: number;
    private readonly session: BitmapSession;

    constructor (session: BitmapSession, first: Point) {
        this.session = session;
        this.radius = Math.max(0.5, session.state.hands.brush.size / 2);
        this.points = [{x: first.x, y: first.y}];
    }

    move (samples: readonly Sample[]): void {
        this.points.push(...samples.map(({x, y}) => ({x, y})));
    }

    up (): void {
        const {session, points, radius} = this;
        const {width, height} = session.state.doc;
        session.mending = {points, radius};
        void session.heal(strokeMask(points, radius, width, height), points[0]);
    }

    cancel (): void { /* 还没动像素。 */ }
}

/** 套索圈一圈：圈填或者选区。 */
class Lasso implements Gesture {
    protected readonly session: BitmapSession;
    private readonly points: Point[];
    private readonly done: (points: readonly Point[]) => void;

    constructor (session: BitmapSession, first: Point, done: (points: readonly Point[]) => void) {
        this.session = session;
        this.points = [first];
        this.done = done;
    }

    guide (): {points: readonly Point[]; closed: boolean} {
        return {points: this.points, closed: true};
    }

    move (samples: readonly Sample[]): void {
        this.points.push(...samples.map(({x, y}) => ({x, y})));
        this.session.repaint();
    }

    up (): void {
        this.done(this.points);
        this.session.repaint();
    }

    cancel (): void {
        this.session.repaint();
    }
}

class Marquee implements Gesture {
    private readonly session: BitmapSession;
    private readonly from: Point;
    private to: Point;
    private mods: Mods;

    constructor (session: BitmapSession, first: Point, mods: Mods) {
        this.session = session;
        this.from = this.to = first;
        this.mods = mods;
    }

    private outline (): Point[] {
        const {doc, select} = this.session.state;
        const whole = (p: Point, up: boolean): Point =>
            ({x: up ? Math.ceil(p.x) : Math.floor(p.x), y: up ? Math.ceil(p.y) : Math.floor(p.y)});
        let to = this.to;
        const {from, mods} = this;
        if (mods.shift) {
            const side = Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y));
            to = {x: from.x + (Math.sign(to.x - from.x || 1) * side), y: from.y + (Math.sign(to.y - from.y || 1) * side)};
        }
        // 选框永远贴着像素格子，按下和抬起的那一格都算在里面。
        const low = whole({x: Math.min(from.x, to.x), y: Math.min(from.y, to.y)}, false);
        const high = whole({x: Math.max(from.x, to.x), y: Math.max(from.y, to.y)}, true);
        const clip = (p: Point): Point => ({x: Math.min(doc.width, Math.max(0, p.x)), y: Math.min(doc.height, Math.max(0, p.y))});
        return select.kind === 'ellipse' ? ellipsePoints(low, high) : rectPoints(clip(low), clip(high));
    }

    guide (): {points: readonly Point[]; closed: boolean} {
        return {points: this.outline(), closed: true};
    }

    move (samples: readonly Sample[], mods: Mods): void {
        this.to = samples[samples.length - 1] ?? this.to;
        this.mods = mods;
        this.session.repaint();
    }

    up (mods: Mods): void {
        const {session} = this;
        const {doc, select} = session.state;
        if (Math.hypot(this.to.x - this.from.x, this.to.y - this.from.y) < mods.reach * 3) {
            // 只是点了一下：取消选区。
            if (select.how === 'new') {
                session.select(null);
            }
            return;
        }
        session.selectMask(polygonMask(this.outline(), doc.width, doc.height, !doc.pixel && select.kind === 'ellipse'));
    }

    cancel (): void {
        this.session.repaint();
    }
}

/** 对象选择：点一下选中那个物体，拉个框就选框里那个。 */
class ObjectPick implements Gesture {
    private readonly session: BitmapSession;
    private readonly from: Point;
    private to: Point;

    constructor (session: BitmapSession, first: Point) {
        this.session = session;
        this.from = this.to = {x: first.x, y: first.y};
    }

    guide (): {points: readonly Point[]; closed: boolean} {
        return {points: rectPoints(this.from, this.to), closed: true};
    }

    move (samples: readonly Sample[]): void {
        this.to = samples[samples.length - 1] ?? this.to;
        this.session.repaint();
    }

    up (mods: Mods): void {
        const {session, from, to} = this;
        const {width, height} = session.state.doc;
        if (Math.hypot(to.x - from.x, to.y - from.y) < mods.reach * 4) {
            if (from.x >= 0 && from.y >= 0 && from.x < width && from.y < height) {
                void session.selectSmart({at: from});
            }
            return;
        }
        const [x, y] = [Math.max(0, Math.floor(Math.min(from.x, to.x))), Math.max(0, Math.floor(Math.min(from.y, to.y)))];
        const box = {x, y, width: Math.min(width, Math.ceil(Math.max(from.x, to.x))) - x, height: Math.min(height, Math.ceil(Math.max(from.y, to.y))) - y};
        if (box.width > 1 && box.height > 1) {
            void session.selectSmart({box});
        }
    }

    cancel (): void {
        this.session.repaint();
    }
}

/** 一笔扫过的地方，255 是扫到了。 */
const strokeMask = (points: readonly Point[], radius: number, width: number, height: number): Uint8Array => {
    const mask = new Uint8Array(width * height);
    points.forEach((p, i) => {
        const from = points[Math.max(0, i - 1)];
        const steps = Math.max(1, Math.ceil(Math.hypot(p.x - from.x, p.y - from.y) / Math.max(1, radius / 2)));
        for (let n = 1; n <= steps; n++) {
            const [cx, cy] = [from.x + ((p.x - from.x) * n / steps), from.y + ((p.y - from.y) * n / steps)];
            for (let y = Math.max(0, Math.floor(cy - radius)); y < Math.min(height, cy + radius); y++) {
                for (let x = Math.max(0, Math.floor(cx - radius)); x < Math.min(width, cx + radius); x++) {
                    if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) <= radius) mask[(y * width) + x] = 255;
                }
            }
        }
    });
    return mask;
};

/** 用笔刷涂出选区。 */
class SelectBrush implements Gesture {
    private readonly session: BitmapSession;
    private readonly points: Point[];

    constructor (session: BitmapSession, first: Point) {
        this.session = session;
        this.points = [first];
    }

    guide (): {points: readonly Point[]; closed: boolean} {
        return {points: this.points, closed: false};
    }

    move (samples: readonly Sample[]): void {
        this.points.push(...samples);
        this.session.repaint();
    }

    up (): void {
        const {session, points} = this;
        const {doc, hands, select} = session.state;
        const mask = strokeMask(points, Math.max(0.5, hands.brush.size / 2), doc.width, doc.height);
        session.selectMask(mask, select.how === 'new' ? 'add' : select.how);
    }

    cancel (): void {
        this.session.repaint();
    }
}

/** 按在选区里拖：只挪选区的框，不动像素。 */
class MoveSelection implements Gesture {
    private readonly session: BitmapSession;
    private readonly from: Point;
    private dx = 0;
    private dy = 0;

    constructor (session: BitmapSession, first: Point) {
        this.session = session;
        this.from = first;
    }

    guide (): {points: readonly Point[]; closed: boolean} | null {
        const box = this.session.state.doc.selection?.box;
        return box ? {closed: true, points: rectPoints(
            {x: box.x + this.dx, y: box.y + this.dy}, {x: box.x + box.width + this.dx, y: box.y + box.height + this.dy}
        )} : null;
    }

    move (samples: readonly Sample[]): void {
        const to = samples[samples.length - 1];
        this.dx = Math.round(to.x - this.from.x);
        this.dy = Math.round(to.y - this.from.y);
        this.session.repaint();
    }

    up (): void {
        const {doc} = this.session.state;
        const old = doc.selection;
        if (!old || (!this.dx && !this.dy)) {
            this.session.select(null);
            return;
        }
        const mask = new Uint8Array(old.mask.length);
        for (let y = old.box.y; y < old.box.y + old.box.height; y++) {
            for (let x = old.box.x; x < old.box.x + old.box.width; x++) {
                const [nx, ny] = [x + this.dx, y + this.dy];
                if (nx >= 0 && ny >= 0 && nx < doc.width && ny < doc.height) {
                    mask[(ny * doc.width) + nx] = old.mask[(y * doc.width) + x];
                }
            }
        }
        this.session.select(selectionOf(mask, doc.width));
    }

    cancel (): void {
        this.session.repaint();
    }
}

/** 指针落在变换框的哪个手柄上。 */
export const handleAt = (modal: TransformModal, p: Point, reach: number): Handle => {
    const near = (q: Point, r = 9): boolean => Math.hypot(p.x - q.x, p.y - q.y) <= r * reach;
    if (modal.mesh) {
        const at = modal.mesh.points.findIndex(q => near(q));
        const {x, y, width, height} = modal.bounds;
        return at >= 0 ? {node: at} : p.x >= x && p.y >= y && p.x <= x + width && p.y <= y + height ? 'move' : 'rotate';
    }
    const corner = modal.quad.findIndex(q => near(q));
    if (corner >= 0) {
        return corner as 0 | 1 | 2 | 3;
    }
    const edge = modal.edges.findIndex(q => near(q));
    if (edge >= 0) {
        return (['top', 'right', 'bottom', 'left'] as const)[edge];
    }
    let inside = 0;
    modal.quad.forEach((a, i) => {
        const b = modal.quad[(i + 1) % 4];
        inside += Math.sign(((b.x - a.x) * (p.y - a.y)) - ((b.y - a.y) * (p.x - a.x)));
    });
    return Math.abs(inside) === 4 ? 'move' : 'rotate';
};

class TransformDrag implements Gesture {
    private readonly session: BitmapSession;
    private readonly modal: TransformModal;
    private readonly handle: Handle;
    private readonly start: Quad;
    private readonly mesh: Mesh | null;
    private readonly box: Box;
    private readonly spots: {x: number[]; y: number[]} | null;
    private readonly from: Point;
    private readonly centre: Point;
    private next: {to: Point; mods: Mods} | null = null;

    constructor (session: BitmapSession, modal: TransformModal, first: Point, mods: Mods) {
        this.session = session;
        this.modal = modal;
        this.handle = handleAt(modal, first, mods.reach);
        this.start = modal.quad;
        this.mesh = modal.mesh;
        this.box = modal.bounds;
        modal.grab(true);
        this.spots = prefs().snap ? session.snaps(modal.held) : null;
        this.from = first;
        this.centre = modal.centre;
    }

    move (samples: readonly Sample[], mods: Mods): void {
        this.next = {to: samples[samples.length - 1], mods};
    }

    tick (): void {
        if (!this.next) {
            return;
        }
        const {modal, handle, start, mesh, from} = this;
        const {to, mods} = this.next;
        this.next = null;
        if (typeof handle === 'object') {
            const [node] = [mesh?.points[handle.node] as Point];
            modal.pull(handle.node, {x: node.x + to.x - from.x, y: node.y + to.y - from.y}, true);
        } else if (handle === 'move' || !mesh) {
            const quad = this.shape(to, mods);
            const by = {x: quad[0].x - start[0].x, y: quad[0].y - start[0].y};
            modal.set(quad, true, mesh && {...mesh, points: mesh.points.map(p => ({x: p.x + by.x, y: p.y + by.y}))});
        } else {
            const turn = this.turned(to, mods);
            modal.map(turn, true, {quad: start, mesh});
        }
    }

    /** 边和中线里离得最近的那一处吸上去，返回要多挪多少。 */
    private stick (axis: 'x' | 'y', values: readonly number[], reach: number): number {
        let [best, at]: [number, number | null] = [8 * reach, null];
        for (const n of this.spots?.[axis] ?? []) {
            for (const v of values) {
                if (Math.abs(n - v) < Math.abs(best) || (at === null && Math.abs(n - v) <= best)) {
                    [best, at] = [n - v, n];
                }
            }
        }
        const {stuck} = this.session.state;
        this.session.set({stuck: {x: null, y: null, ...stuck, [axis]: at}});
        return at === null ? 0 : best;
    }

    private turned (to: Point, mods: Mods): (p: Point) => Point {
        const {from, centre} = this;
        let turn = Math.atan2(to.y - centre.y, to.x - centre.x) - Math.atan2(from.y - centre.y, from.x - centre.x);
        if (mods.shift) {
            turn = Math.round(turn / (Math.PI / 12)) * (Math.PI / 12);
        }
        const [c, s] = [Math.cos(turn), Math.sin(turn)];
        return p => ({
            x: centre.x + ((p.x - centre.x) * c) - ((p.y - centre.y) * s), y: centre.y + ((p.x - centre.x) * s) + ((p.y - centre.y) * c)
        });
    }

    private shape (to: Point, mods: Mods): Quad {
        const {handle, start, from, centre} = this;
        const pixel = this.session.state.doc.pixel;
        // 保持比例的开关管角也管边；按住 Shift 临时反过来。
        const keep = prefs().ratio !== mods.shift;
        const flat = Math.abs(start[0].y - start[1].y) < 1e-6 && Math.abs(start[0].x - start[3].x) < 1e-6;
        const [dx, dy] = [to.x - from.x, to.y - from.y];
        if (handle === 'move') {
            const lock = mods.shift ? (Math.abs(dx) > Math.abs(dy) ? [1, 0] : [0, 1]) : [1, 1];
            const {box} = this;
            const slide = (axis: 'x' | 'y', by: number, low: number, size: number): number => {
                const free = mods.alt || !by;
                return by + (free ? this.stick(axis, [], mods.reach) : this.stick(axis, [low + by, low + by + (size / 2), low + by + size], mods.reach));
            };
            // 整格地挪：不重采样，画面不会变糊。
            const [mx, my] = [Math.round(slide('x', dx * lock[0], box.x, box.width)), Math.round(slide('y', dy * lock[1], box.y, box.height))];
            return mapQuad(start, p => ({x: p.x + mx, y: p.y + my}));
        }
        if (handle === 'rotate') {
            return mapQuad(start, this.turned(to, mods));
        }
        const index = typeof handle === 'number' ? handle : ['top', 'right', 'bottom', 'left'].indexOf(handle as string);
        if (mods.ctrl) {
            // Ctrl：角是单独拉（透视），边是整条推（斜切）。
            const moving = typeof handle === 'number' ? [index] : [index, (index + 1) % 4];
            return start.map((p, i) => (moving.includes(i) ? {x: p.x + dx, y: p.y + dy} : p)) as unknown as Quad;
        }
        const edges = start.map((p, i) => ({x: (p.x + start[(i + 1) % 4].x) / 2, y: (p.y + start[(i + 1) % 4].y) / 2}));
        const grab = typeof handle === 'number' ? start[index] : edges[index];
        const anchor = mods.alt ? centre : typeof handle === 'number' ? start[(index + 2) % 4] : edges[(index + 2) % 4];
        const u = {x: start[1].x - start[0].x, y: start[1].y - start[0].y};
        const v = {x: start[3].x - start[0].x, y: start[3].y - start[0].y};
        const det = (u.x * v.y) - (u.y * v.x);
        const split = (p: Point): [number, number] => {
            const [px, py] = [p.x - anchor.x, p.y - anchor.y];
            return [((px * v.y) - (py * v.x)) / det, ((u.x * py) - (u.y * px)) / det];
        };
        const [a0, b0] = split(grab);
        // 横平竖直时，拖着的那条边也能吸。
        const pull = {x: dx, y: dy};
        if (flat && typeof handle !== 'number') {
            const axis = handle === 'left' || handle === 'right' ? 'x' : 'y';
            pull[axis] += this.stick(axis, [grab[axis] + pull[axis]], mods.reach);
        } else if (flat && !keep) {
            pull.x += this.stick('x', [grab.x + dx], mods.reach);
            pull.y += this.stick('y', [grab.y + dy], mods.reach);
        }
        const [a1, b1] = split({x: grab.x + pull.x, y: grab.y + pull.y});
        let kx = Math.abs(a0) > 1e-6 ? a1 / a0 : 1;
        let ky = Math.abs(b0) > 1e-6 ? b1 / b0 : 1;
        if (typeof handle !== 'number' && keep) {
            kx = ky = handle === 'left' || handle === 'right' ? kx : ky;
        } else if (keep) {
            const [gx, gy] = [grab.x - anchor.x, grab.y - anchor.y];
            kx = ky = (((gx + dx) * gx) + ((gy + dy) * gy)) / ((gx * gx) + (gy * gy));
        }
        if (Math.abs(kx) < 1e-3 || Math.abs(ky) < 1e-3) {
            return this.modal.quad;
        }
        return mapQuad(start, p => {
            const [a, b] = split(p);
            const q = {x: anchor.x + (u.x * a * kx) + (v.x * b * ky), y: anchor.y + (u.y * a * kx) + (v.y * b * ky)};
            return pixel && flat ? {x: Math.round(q.x), y: Math.round(q.y)} : q;
        });
    }

    up (): void {
        this.tick();
        this.modal.grab(false);
        this.session.set({stuck: null});
        this.modal.draw(false);
    }

    cancel (): void {
        this.session.set({stuck: null});
        this.modal.forget();
    }
}

class LiquifyDrag implements Gesture {
    private readonly modal: LiquifyModal;
    /** 推到哪了、手在哪。 */
    private last: Point;
    private now: Point;

    constructor (modal: LiquifyModal, first: Point) {
        this.modal = modal;
        this.last = this.now = first;
    }

    /** 高刷新率的鼠标一帧报十几次，每次挪不到一个像素：攒够半径的二十分之一再推一下，效果一样。 */
    move (samples: readonly Sample[]): void {
        for (const p of samples) {
            this.now = p;
            if (this.modal.tool !== 'push' || Math.hypot(p.x - this.last.x, p.y - this.last.y) >= Math.max(1, this.modal.radius / 20)) {
                this.follow();
            }
        }
    }

    private follow (): void {
        const {modal, last, now} = this;
        const [dx, dy] = [now.x - last.x, now.y - last.y];
        this.last = now;
        if (modal.tool === 'push' && (dx || dy)) {
            const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / Math.max(1, modal.radius / 5)));
            for (let i = 1; i <= steps; i++) {
                modal.dab({x: last.x + (dx * i / steps), y: last.y + (dy * i / steps)}, dx / steps, dy / steps);
            }
        }
    }

    tick (): void {
        // 旋转、捏合这几种，按住不动也一直起作用。
        this.follow();
        if (this.modal.tool !== 'push') {
            this.modal.dab(this.last, 0, 0);
        }
    }

    /** 每一下都已经画上去了，点「应用」才算完。 */
    up (): void {
        this.follow();
    }

    cancel (): void { /* 同上。 */ }
}

/** 抠图时涂要保留、要去除的地方；按住 Alt 涂的是另一种。 */
export class CutDrag implements Gesture {
    readonly keep: boolean;
    readonly points: Point[];
    private readonly modal: CutModal;

    constructor (modal: CutModal, first: Point, alt: boolean) {
        this.modal = modal;
        this.keep = modal.keep !== alt;
        this.points = [{x: first.x, y: first.y}];
    }

    move (samples: readonly Sample[]): void {
        this.points.push(...samples.map(({x, y}) => ({x, y})));
    }

    up (): void {
        this.modal.stroke(this.points, this.keep);
    }

    cancel (): void { /* 还没算进去。 */ }
}

/** 取色：按住拖着找，抬手为止。 */
/** 取色：按下就取，按着拖一路换，松手定下来。 */
export class Pick implements Gesture {
    /** 取之前是什么颜色，色环下半圈画它，好比较。 */
    readonly before: string;
    private readonly session: BitmapSession;
    private readonly give: (colour: string) => void;
    private readonly asked: boolean;

    constructor (session: BitmapSession, first: Point) {
        const {asking} = session;
        this.session = session;
        this.before = session.state.colour;
        this.asked = Boolean(asking);
        this.give = asking ?? (colour => session.set({colour}));
        this.take(first);
    }

    private take ({x, y}: Point): void {
        const found = colourAt(this.session, {x, y});
        if (found) {
            this.give(found);
        }
        this.session.repaint();
    }

    move (samples: readonly Sample[]): void {
        this.take(samples[samples.length - 1]);
    }

    up (): void {
        if (this.asked) {
            this.session.asking = null;
            endAsk();
        }
        this.session.set({tick: this.session.state.tick + 1});
    }

    cancel (): void {
        if (!this.asked) {
            this.give(this.before);
        }
        this.up();
    }
}

/** 透明的地方是 null。 */
export const colourAt = (session: BitmapSession, at: Point): string | null => {
    const {doc, pickAll} = session.state;
    const [x, y] = [Math.floor(at.x), Math.floor(at.y)];
    if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) {
        return null;
    }
    const active = session.active;
    let pixel: Uint8ClampedArray;
    if (pickAll || !isPaint(active)) {
        session.settle();
        pixel = (session.canvas.getContext('2d') as CanvasRenderingContext2D).getImageData(x, y, 1, 1).data;
    } else {
        pixel = active.surface.read({x, y, width: 1, height: 1});
    }
    return pixel[3] < 8 ? null : toHex(pixel[0], pixel[1], pixel[2]);
};

/**
 * 画出画布边界时，把画布扩大了接着画。
 *
 * 图层的块按画布宽度编号，一笔画到一半不能换画布。所以记下手走过的每一步，碰到边界就退掉、
 * 扩大、从头重放一遍；一次扩到整个视野，一笔里最多重放一两次。落笔的地方就在外面时，开头直接扩。
 */
class Reaching implements Gesture {
    private readonly session: BitmapSession;
    private readonly make: (first: Sample, mods: Mods) => Gesture;
    private readonly seed = Math.floor(Math.random() * 1e9);
    private first: Sample;
    private last: Point;
    private readonly mods: Mods;
    private steps: ({samples: readonly Sample[]; mods: Mods} | number)[] = [];
    private need: Box | null = null;
    private inner: Gesture | null = null;

    constructor (session: BitmapSession, first: Sample, mods: Mods, make: (first: Sample, mods: Mods) => Gesture) {
        this.session = session;
        this.make = make;
        this.first = this.last = first;
        this.mods = {...mods, seed: this.seed};
        this.follow([first], mods);
        this.inner ??= make(this.first, this.mods);
    }

    /** 手走到了这些地方，不够画就扩。返回坐标挪了多少。 */
    private follow (samples: readonly Sample[], mods: Mods): Point {
        const {session} = this;
        const {doc, tool, hands: {brush: hand, smudge}} = session.state;
        const {size, brush} = tool === 'smudge' ? smudge : hand;
        const margin = tool === 'lassoFill' ? 1 : (size * (0.75 + brush.scatter)) + 2;
        const places = placesOf(session);
        const points = tool === 'shape' && mods.alt ?
            samples.flatMap(p => [p, {x: (2 * this.first.x) - p.x, y: (2 * this.first.y) - p.y}]) : samples;
        points.forEach(p => places.forEach(place => {
            const {x, y} = pointAt(place, p);
            this.need = unionBox(this.need, {x: x - margin, y: y - margin, width: margin * 2, height: margin * 2});
        }));
        const need = this.need as Box;
        if ((need.x >= 0 && need.y >= 0 && need.x + need.width <= doc.width && need.y + need.height <= doc.height) || session.isFull(need)) {
            return {x: 0, y: 0};
        }
        this.inner?.cancel();
        const before = session.state.doc.origin ?? {x: 0, y: 0};
        session.makeRoom(need);
        const after = session.state.doc.origin ?? {x: 0, y: 0};
        const by = {x: after.x - before.x, y: after.y - before.y};
        const shift = <P extends Point>(q: P): P => ({...q, x: q.x + by.x, y: q.y + by.y});
        this.last = shift(this.last);
        this.need = {...need, x: need.x + by.x, y: need.y + by.y};
        this.first = shift(this.first);
        this.steps = this.steps.map(step => (typeof step === 'number' ? step : {...step, samples: step.samples.map(shift)}));
        const inner = this.make(this.first, this.mods);
        inner.hold?.(true);
        this.steps.forEach(step => (typeof step === 'number' ? inner.tick?.(step) : inner.move(step.samples, step.mods)));
        inner.hold?.(false);
        this.inner = inner;
        return by;
    }

    guide (): {points: readonly Point[]; closed: boolean} | null {
        return this.inner?.guide?.() ?? null;
    }

    move (samples: readonly Sample[], mods: Mods): void {
        const by = this.follow(samples, mods);
        const here = by.x || by.y ? samples.map(p => ({...p, x: p.x + by.x, y: p.y + by.y})) : samples;
        this.last = here[here.length - 1] ?? this.last;
        this.steps.push({samples: here, mods});
        this.inner?.move(here, mods);
    }

    tick (time: number): void {
        this.steps.push(time);
        this.inner?.tick?.(time);
    }

    up (mods: Mods): void {
        const {session, last} = this;
        const {width, height} = session.state.doc;
        const out = last.x < 0 || last.y < 0 || last.x > width || last.y > height;
        const a = session.state.doc.origin ?? {x: 0, y: 0};
        this.inner?.up(mods);
        session.shrink();
        if (out) {
            const {width: w, height: h, origin: b = {x: 0, y: 0}} = session.state.doc;
            session.explain({
                x: Math.min(w, Math.max(0, last.x + b.x - a.x)), y: Math.min(h, Math.max(0, last.y + b.y - a.y))
            }, t('画布已经是最大尺寸'));
        }
    }

    cancel (): void {
        this.inner?.cancel();
        this.session.shrink();
    }
}

/** 往图层上画的几种工具。 */
const draw = (session: BitmapSession, target: Target, first: Sample, mods: Mods): Gesture => {
    const {tool, doc} = session.state;
    if (tool === 'lassoFill') {
        return new Lasso(session, first, points =>
            session.fillMask(polygonMask(points, doc.width, doc.height, !doc.pixel), target, mods.ctrl));
    }
    return tool === 'shape' ? new ShapeDrag(session, target, first, mods) : new Stroke(session, target, first, mods);
};

/** 按下去该做什么。返回 null 是这一下已经处理完，或者做不了（原因已经说了）。 */
export const beginGesture = (session: BitmapSession, first: Sample, mods: Mods): Gesture | null => {
    const {state} = session;
    const {tool, modal, doc, select} = state;
    if (state.blocked) {
        session.set({blocked: null});
    }
    if (session.asking) {
        return new Pick(session, first);
    }
    if (modal instanceof TransformModal) {
        return new TransformDrag(session, modal, first, mods);
    }
    if (modal instanceof LiquifyModal) {
        return new LiquifyDrag(modal, first);
    }
    if (modal instanceof CutModal) {
        return new CutDrag(modal, first, mods.alt);
    }
    if (modal instanceof PinModal) {
        return new PinDrag(session, modal, first, mods);
    }
    if (modal instanceof CurveModal) {
        return modal.press(first, mods);
    }
    if (tool === 'plane') {
        const hit = planeAt(session, first, mods.reach);
        return hit && new PlaneDrag(session, hit, first, mods);
    }
    if (tool === 'remove') {
        return state.busy || !session.target(first) ? null : new RemoveBrush(session, first);
    }
    if (tool === 'cutout') {
        // 上次这一层锁着、藏着，没开始成。
        session.beginCut();
        return null;
    }
    if (state.guiding) {
        const at = pointsOf(state.guide).findIndex(p => Math.hypot(p.x - first.x, p.y - first.y) < 12 * mods.reach);
        if (at >= 0) {
            return new GuideDrag(session, at);
        }
    }
    if (modal) {
        // 滤镜开着、文字在编辑：点画布等于应用；文字工具再点一下是新开一段。
        if (tool === 'text') {
            session.beginText(first);
        } else {
            modal.apply();
        }
        return null;
    }
    if (tool === 'pick' || (mods.alt && ['brush', 'eraser', 'fill', 'lassoFill', 'gradient'].includes(tool))) {
        return new Pick(session, first);
    }
    if (tool === 'centre') {
        return new CentreDrag(session, first);
    }
    if (tool === 'select') {
        const inside = doc.selection?.mask[(Math.floor(first.y) * doc.width) + Math.floor(first.x)];
        if (select.how === 'new' && inside && !['brush', 'wand', 'object'].includes(select.kind)) {
            return new MoveSelection(session, first);
        }
        if (select.kind === 'wand') {
            void session.pickArea(first, {
                tolerance: select.tolerance, contiguous: select.contiguous, gap: 0, grow: 0, smooth: false
            }, select.look).then(mask => {
                if (mask && session.state.doc === doc) {
                    session.selectMask(mask);
                }
            });
            return null;
        }
        if (select.kind === 'object') {
            return session.smartReady(first) ? new ObjectPick(session, first) : null;
        }
        return select.kind === 'brush' ? new SelectBrush(session, first) : select.kind === 'lasso' ?
            new Lasso(session, first, points => session.selectMask(polygonMask(points, doc.width, doc.height, !doc.pixel))) :
            new Marquee(session, first, mods);
    }
    if (tool === 'text') {
        session.beginText(first);
        return null;
    }
    if (tool === 'move') {
        session.beginTransform();
        const {modal: begun} = session.state;
        return begun instanceof TransformModal ? new TransformDrag(session, begun, first, mods) : null;
    }
    if (tool === 'fill') {
        void session.fillAt(first);
        return null;
    }
    if (tool === 'clone' && (mods.alt || !session.cloneFrom)) {
        if (mods.alt) {
            session.cloneFrom = {x: first.x, y: first.y};
            session.repaint();
        } else {
            session.explain(first, t('先按住 Alt 点一下要复制的位置'));
        }
        return null;
    }
    if (tool === 'shape' && state.shape.kind === 'curve') {
        return CurveModal.begin(session, first);
    }
    const target = session.target(first);
    if (!target) {
        return null;
    }
    if (tool === 'gradient') {
        return new GradientDrag(session, target, first, mods);
    }
    // 擦和局部处理在画布外面没有东西可改；有选区、锁了透明、画蒙版时，外面也画不上。
    const outward = tool !== 'eraser' && tool !== 'tone' && !doc.selection && !target.mask && !(isPaint(target.layer) && target.layer.keepAlpha);
    // 只有这一层在变：下面、上面的叠一次就存着。一笔记进历史时会扔掉。
    session.focus(target.layer.id);
    return outward && session.expands ?
        new Reaching(session, first, mods, (at, how) => draw(session, session.target(at) as Target, at, how)) :
        draw(session, target, first, mods);
};
