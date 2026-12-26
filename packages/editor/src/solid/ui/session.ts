import type {Picture} from '../io/pictures';
import {COLOURS, carry, dropOf, groupOf, grouped, remove, ungrouped, wholeOf, withCuts} from '../model/edit';
import {Hit, Kind, Layer, Part, Scene, SceneMaker, V3, add, boxOf, pick} from '../model/geometry';
import {Eye, HOME, Lens, above, fitting} from '../model/lens';

/** 立体造型编辑器的状态：形体、撤销、选中了什么、从哪里看。手势在 gestures.ts，存盘在 io/keeper.ts。 */

export type Tool = 'select' | Exclude<Kind, 'card' | 'mesh'> | 'hollow' | 'hole' | 'skin' | 'fill';
export const isShapeTool = (tool: Tool): tool is Exclude<Tool, 'select' | 'hollow' | 'hole' | 'skin' | 'fill' | 'voxel'> =>
    !['select', 'hollow', 'hole', 'skin', 'fill', 'voxel'].includes(tool);

/** 选中以后出哪种手柄：移动、旋转、改大小。一次只有一种，不挤在一起。 */
export type Grip = 'move' | 'turn' | 'size';

export interface Sel {
    ids: string[];
    face: string | null;
    /** 点的是左右对称的另一份。 */
    flip: boolean;
    /** 正在调这个面上的第几张贴图。 */
    layer: number;
}
export const NONE: Sel = {ids: [], face: null, flip: false, layer: 0};

export interface Keys {altKey: boolean; shiftKey: boolean; ctrlKey?: boolean}
/** 一次手势。松手以后还没定下来的（拉高度、画轮廓）有 press：再按一下时问它，返回 true 就是做完了。 */
export interface Gesture {
    move: (x: number, y: number, keys: Keys) => void;
    up?: () => void;
    cancel: () => void;
    press?: (x: number, y: number) => boolean;
    /** 就按现在的样子定下来：换工具、按回车时用。没有的就是放弃。 */
    settle?: () => void;
}

export type CubeTool = 'add' | 'erase' | 'paint' | 'pull' | 'fill' | 'pick';
export interface CubeKit {
    tool: CubeTool;
    form: 'dot' | 'line' | 'rect' | 'disc' | 'box';
    width: number;
    /** 推拉整片面，还是只有颜色一样的部分。 */
    whole: boolean;
    /** 填整个模型里同色的，还是只填连着的。 */
    everywhere: boolean;
    /** 新搭的一格多大。 */
    cell: number;
}

/** 搭方块时先画出来的一个面：要放的方块、要擦的方块，或者只是面上的一片。twin 是左右对称的那一份。 */
export interface Mark {points: V3[]; look: 'cube' | 'gone' | 'face'; colour?: string; twin?: boolean}

export interface State {
    tool: Tool;
    /** 画完一个接着画，不回到选择。 */
    again: boolean;
    grip: Grip;
    /** 进到哪一组里面了：里面的形体可以单独选。 */
    inside: string | null;
    /** 开洞开成方的还是圆的。 */
    hole: 'box' | 'cylinder';
    sel: Sel;
    /** 列表里指着的形体。 */
    peek: string | null;
    over: Hit | null;
    mirror: boolean;
    snap: boolean;
    colour: string;
    eye: Eye;
    size: {width: number; height: number};
    /** 跟着鼠标的读数。 */
    note: {x: number; y: number; text: string} | null;
    /** 辅助线，只有一个点的画成圆点。 */
    guides: V3[][];
    hint: string | null;
    lamp: V3 | null;
    cubes: CubeKit;
    /** 搭方块时这一下会动到哪些方块。 */
    marks: Mark[];
}

const HISTORY = 200;

export class SolidSession {
    state: State = {
        tool: 'select', again: false, grip: 'move', inside: null, hole: 'box', sel: NONE, peek: null, over: null, mirror: false, snap: true, colour: COLOURS[0], eye: HOME, size: {width: 1, height: 1}, note: null, guides: [], hint: null, lamp: null,
        cubes: {tool: 'add', form: 'dot', width: 1, whole: false, everywhere: false, cell: 4}, marks: []
    };
    parts: Part[];
    /** 能贴的图，造型 id → 图。 */
    pictures = new Map<string, Picture>();
    /** 正拖过来、还没收进角色的那张图，只在画面上先看个样子。 */
    private guest: Picture | null = null;
    private dressed: {pictures: Map<string, Picture>; guest: Picture; all: Map<string, Picture>} | null = null;
    gesture: Gesture | null = null;
    /** 起笔的平面，按住 Shift 时一直用它。 */
    plane: {at: V3; axes: [V3, V3, V3]; host: Hit | null} | null = null;
    /** 开着的面板多宽多高会挡住画面，适应窗口时要让开。 */
    room: () => {width: number; height: number} = () => this.state.size;
    private live: Part[] | null = null;
    private readonly makers = {live: new SceneMaker(), still: new SceneMaker()};
    private back: Part[][] = [];
    private ahead: Part[][] = [];
    private readonly listeners = new Set<() => void>();
    private lensOf: {eye: Eye; size: State['size']; lens: Lens} | null = null;
    /** 在面板上按住拖动的第几次：同一次里的改动只记一步撤销。 */
    private press = 0;
    private merged = 0;
    private held = false;
    private flight = 0;

    constructor (parts: Part[]) {
        this.parts = parts;
        if (parts.length > 0) {
            this.state = {...this.state, eye: fitting(HOME, boxOf(this.scene.polys), 900, 520)};
        }
    }

    /** 挂到界面上。返回拿下来。 */
    mount (): () => void {
        const down = (): void => {
            this.press++;
            this.held = true;
        };
        const up = (): void => {
            this.held = false;
        };
        window.addEventListener('pointerdown', down, true);
        window.addEventListener('pointerup', up, true);
        window.addEventListener('pointercancel', up, true);
        return () => {
            window.removeEventListener('pointerdown', down, true);
            window.removeEventListener('pointerup', up, true);
            window.removeEventListener('pointercancel', up, true);
            cancelAnimationFrame(this.flight);
            this.cancel();
        };
    }

    onState = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };
    private tell (): void {
        this.listeners.forEach(listener => listener());
    }
    set (patch: Partial<State>): void {
        this.state = {...this.state, ...patch, ...(patch.eye ? {eye: above(patch.eye)} : {})};
        this.tell();
    }
    setPictures (pictures: Map<string, Picture>): void {
        this.pictures = pictures;
        this.set({});
    }

    /** 画面上要用的图：角色里的，加上正拖过来的那张。 */
    get looks (): Map<string, Picture> {
        const {guest, pictures} = this;
        if (!guest) {
            return pictures;
        }
        if (this.dressed?.guest !== guest || this.dressed.pictures !== pictures) {
            this.dressed = {pictures, guest, all: new Map(pictures).set(guest.id, guest)};
        }
        return this.dressed.all;
    }
    invite (guest: Picture | null): void {
        this.guest = guest;
    }

    // ---- 形体

    /** 现在画面上的：手势做到一半时是半成品。 */
    get shown (): Part[] {
        return this.live ?? this.parts;
    }
    get scene (): Scene {
        return this.live ? this.makers.live.make(this.live, (this.still, this.makers.still)) : this.still;
    }
    /** 手势开始前的样子。 */
    get still (): Scene {
        return this.makers.still.make(this.parts);
    }
    /** 手上正拖着东西：这时候面板不用跟着重画。 */
    get busy (): boolean {
        return this.gesture !== null || this.live !== null;
    }
    preview (parts: Part[] | null): void {
        this.live = parts;
        this.set({});
    }
    commit (parts: Part[], also: Partial<State> = {}): void {
        this.live = null;
        if (parts !== this.parts) {
            if (!(this.held && this.merged === this.press)) {
                this.back.push(this.parts);
                if (this.back.length > HISTORY) {
                    this.back.shift();
                }
            }
            this.merged = this.press;
            this.ahead = [];
            this.parts = parts;
        }
        this.set(also);
    }
    /** 别处改了这张造型：换成它，之前的撤销记录不作数了。 */
    replace (parts: Part[]): void {
        this.cancel();
        this.parts = parts;
        this.back = [];
        this.ahead = [];
        this.keepSelected();
    }

    get canUndo (): boolean {
        return this.back.length > 0;
    }
    get canRedo (): boolean {
        return this.ahead.length > 0;
    }
    get depth (): number {
        return this.back.length;
    }
    undo (): void {
        this.step(this.back, this.ahead);
    }
    redo (): void {
        this.step(this.ahead, this.back);
    }
    private step (from: Part[][], to: Part[][]): void {
        this.cancel();
        const next = from.pop();
        if (next) {
            to.push(this.parts);
            this.parts = next;
            this.keepSelected();
        }
    }
    private keepSelected (): void {
        const {sel} = this.state;
        const ids = sel.ids.filter(id => this.parts.some(part => part.id === id));
        const layers = ids.length === 1 && sel.face ? this.parts.find(({id}) => id === ids[0])?.faces[sel.face]?.layers?.length ?? 0 : 0;
        this.set({sel: ids.length === sel.ids.length ? {...sel, layer: Math.max(0, Math.min(sel.layer, layers - 1))} : {...NONE, ids}});
    }

    // ---- 选中

    /** 只选中一个时是它，换算过位置和大小的。 */
    get part (): Part | null {
        const {ids} = this.state.sel;
        return ids.length === 1 ? this.scene.placed.get(ids[0]) ?? null : null;
    }
    get layer (): Layer | null {
        const {sel} = this.state;
        return (sel.face && this.part?.faces[sel.face]?.layers?.[sel.layer]) || null;
    }
    select (sel: Partial<Sel>): void {
        this.set({sel: {...NONE, ...sel}});
    }
    /** 点中一个形体：在组里就选中整组，已经进到组里的选它自己。 */
    pickPart (id: string, more: Partial<Sel> = {}): void {
        const {sel: {ids: had}, inside} = this.state;
        const {ids, group} = wholeOf(this.parts, id, inside);
        this.set({sel: {...NONE, ...more, ids: had.includes(ids[0]) ? had : ids}, inside: group === inside ? inside : null});
    }
    /** 进到组里，单独选中这一个。不在组里的返回 false。 */
    enter (id: string): boolean {
        const {group} = wholeOf(this.parts, id);
        if (group === null || group === this.state.inside) {
            return false;
        }
        this.set({inside: group, sel: {...NONE, ids: [id]}});
        return true;
    }
    group (name: string): void {
        const ids = this.state.sel.ids.filter(id => this.parts.some(part => part.id === id && !part.cut));
        if (ids.length > 1 && groupOf(this.parts, ids) === null) {
            this.commit(grouped(this.parts, ids, name), {sel: {...NONE, ids}, inside: null});
        }
    }
    ungroup (): void {
        const {ids} = this.state.sel;
        if (this.parts.some(part => part.group && ids.includes(part.id))) {
            this.commit(ungrouped(this.parts, ids), {inside: null});
        }
    }
    removeSelected (): void {
        const {ids} = this.state.sel;
        if (ids.length > 0) {
            this.commit(remove(this.parts, ids), {sel: NONE});
        }
    }
    /** 改选中的那些。 */
    change (patch: (part: Part) => Part): void {
        const {ids} = this.state.sel;
        this.commit(this.parts.map(part => (ids.includes(part.id) ? patch(part) : part)));
    }

    // ---- 工具和手势

    setTool (tool: Tool, again = false): void {
        this.settle();
        this.cancel();
        this.set({tool, again, hint: null, over: null});
    }
    /** 正拉着高度的就按现在这样定下来，返回有没有。 */
    settle (): boolean {
        const {gesture} = this;
        if (!gesture?.settle) {
            return false;
        }
        this.gesture = null;
        gesture.settle();
        return true;
    }
    /** 选中的落到下面的形体或者地面上。 */
    land (): void {
        const {ids} = this.state.sel;
        const drop = dropOf(this.parts, this.still.polys, ids);
        if (drop && Math.abs(drop.gap) > 0.01) {
            this.commit(carry(this.parts, ids, ([x, y, z]) => [x, y, z - drop.gap]));
        }
    }
    cancel (): void {
        const {gesture} = this;
        this.gesture = null;
        gesture?.cancel();
        this.live = null;
        this.set({note: null, guides: [], hint: null, marks: []});
    }

    // ---- 镜头

    get lens (): Lens {
        const {eye, size} = this.state;
        if (!this.lensOf || this.lensOf.eye !== eye || this.lensOf.size !== size) {
            this.lensOf = {eye, size, lens: new Lens(eye, size.width, size.height)};
        }
        return this.lensOf.lens;
    }
    hit (x: number, y: number, scene = this.scene, only: Parameters<typeof pick>[3] = null): Hit | null {
        const {from, way} = this.lens.ray(x, y);
        return pick(scene.polys, from, way, only);
    }
    /** 滚轮：朝鼠标指着的地方推近、拉远。 */
    zoom (x: number, y: number, k: number): void {
        const {eye, size} = this.state;
        const {lens} = this;
        cancelAnimationFrame(this.flight);
        const dist = Math.max(20, Math.min(3000, eye.dist * k));
        const pull = (1 - (dist / eye.dist)) / lens.scale;
        this.set({eye: {...eye, dist, target: add(add(eye.target, lens.right, (x - (size.width / 2)) * pull), lens.up, ((size.height / 2) - y) * pull)}});
    }
    fly (to: Partial<Eye>): void {
        cancelAnimationFrame(this.flight);
        const {eye: from} = this.state;
        const end = {...from, ...to};
        const turn = Math.atan2(Math.sin(end.yaw - from.yaw), Math.cos(end.yaw - from.yaw));
        const start = performance.now();
        const tick = (): void => {
            const t = Math.min(1, (performance.now() - start) / 260);
            const k = 1 - ((1 - t) ** 3);
            const between = (a: number, b: number): number => a + ((b - a) * k);
            this.set({eye: {
                flat: t < 1 ? false : end.flat, yaw: from.yaw + (turn * k), pitch: between(from.pitch, end.pitch), dist: between(from.dist, end.dist),
                target: from.target.map((n, i) => between(n, end.target[i])) as V3
            }});
            if (t < 1) {
                this.flight = requestAnimationFrame(tick);
            }
        };
        tick();
    }
    /** 选中的（没有就是全部）正好摆在没被面板挡住的那块里。 */
    fit (): void {
        const {eye, size, sel} = this.state;
        const {polys} = this.scene;
        const wanted = withCuts(this.parts, sel.ids);
        const {width, height} = this.room();
        const box = boxOf(sel.ids.length > 0 ? polys.filter(({part}) => wanted.has(part)) : polys);
        const next = fitting(eye, box, width, height);
        this.fly({target: next.target, dist: Math.min(3000, next.dist * Math.max(1, size.height / Math.max(80, height)))});
    }
}
