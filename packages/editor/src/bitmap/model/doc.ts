import {Box, Surface, TILE, TilePatch, applyPatch, patchBytes, unionBox} from './surface';
import {Selection} from './select';
import {Blend, flatten} from './blend';
import {Effect} from './effects';
import {Adjust} from './adjust';
import type {Quad} from './transform';

/**
 * 位图造型的文档：图层树加画布设置。
 *
 * 结构（图层顺序、名字、不透明度……）不可变，改一处换一份新的，撤销直接留旧的那份；
 * 像素在 Surface 里原地改，撤销靠 TilePatch 换块。两样在 History 里合成一步。
 */

export type LayerId = string;

interface LayerBase {
    id: LayerId;
    name: string;
    visible: boolean;
    /** 锁住：不能画、不能移动。 */
    locked: boolean;
    opacity: number;
    blend: Blend;
    /** 剪贴到下面第一个不剪贴的图层。 */
    clip: boolean;
    /**
     * 图层蒙版：alpha 是「遮住多少」，没有块的地方就是全露出。
     * 这样画笔是遮、橡皮是露，画图层的那套工具、撤销、存盘原样都能用。
     */
    mask?: Surface;
    /** 蒙版暂时停用。 */
    maskOff?: boolean;
    /** 描边、投影、发光，随图层内容实时算，不改像素。 */
    effects?: readonly Effect[];
    /** 颜色标记，0 是没有。 */
    tag?: number;
}

/** 文字图层的内容；surface 里是画好的样子。直接在上面画就变成普通图层。 */
export interface TextSpec {
    text: string;
    font: string;
    size: number;
    colour: string;
    align: 'left' | 'center' | 'right';
    bold: boolean;
    italic: boolean;
    lineHeight: number;
    letterSpacing: number;
    x: number;
    y: number;
    /** 像素画：关掉抗锯齿。 */
    crisp: boolean;
    /** 弯成弧形：正的往上拱，负的往下弯，±100 是半圆。 */
    curve?: number;
}

export interface PaintLayer extends LayerBase {
    kind: 'paint';
    surface: Surface;
    /** 锁透明：只能画在已有像素上。 */
    keepAlpha: boolean;
    /** 参考图层：油漆桶和魔棒选「参考图层」时看它。整份文档最多一个。 */
    reference: boolean;
    text?: TextSpec;
}

export interface GroupLayer extends LayerBase {
    kind: 'group';
    children: readonly Layer[];
}

/** 调整图层：改它下面看到的颜色，不动像素。 */
export interface AdjustLayer extends LayerBase {
    kind: 'adjust';
    adjust: Adjust;
}

export type Layer = PaintLayer | GroupLayer | AdjustLayer;

export interface BitmapDoc {
    width: number;
    height: number;
    /** 像素画：像素笔、网格、最近邻变换、整数倍缩放，存盘时整数倍放大。 */
    pixel: boolean;
    /** 锁定调色板：画出来的颜色只会是板上的。 */
    indexed?: boolean;
    /** 存成 PNG 时一格放大成几像素；不是像素画就是 1。 */
    cell: number;
    /** 改嵌在矢量造型里的图时提高过几倍精细度：像素多了，在造型里的大小不变。不存盘，放回去时折进节点的变换。 */
    detail?: number;
    /** 画布扩大、裁剪时，原点累计挪了多少：减掉它就是不随画布变化的坐标。见 extent.ts。 */
    origin?: {x: number; y: number};
    /** 下标 0 在最上面，和图层列表同序。 */
    layers: readonly Layer[];
    active: LayerId;
    palette: readonly string[];
    /** 旋转中心，画布像素坐标。 */
    centre: {x: number; y: number};
    /** 参考线：竖线的 x、横线的 y，画布像素坐标。 */
    lines?: {x: readonly number[]; y: readonly number[]};
    /** 透视平面的四个角，画布像素坐标。见 plane.ts。 */
    planes?: readonly Quad[];
    /** 整张旋转、缩放、转像素画之后换一个：前后的像素对不上，合并时不能逐个比。 */
    era?: string;
    /** 多人同画：这一份里合进过哪几次保存（资源 id），新的在前。只在存盘和读盘时有。 */
    seen?: readonly string[];
    /** 选区跟着文档走，撤销才能连它一起退；不存盘。 */
    selection?: Selection | null;
}

let counter = 0;
export const newLayerId = (): LayerId => `l${Date.now().toString(36)}${(counter++).toString(36)}`;

export const paintLayer = (name: string, surface: Surface, over: Partial<PaintLayer> = {}): PaintLayer => ({
    id: newLayerId(), kind: 'paint', name, surface, visible: true, locked: false, opacity: 1, blend: 'normal',
    clip: false, keepAlpha: false, reference: false, ...over
});

export const findLayer = (layers: readonly Layer[], id: LayerId): Layer | null => {
    for (const layer of layers) {
        const hit = layer.id === id ? layer : layer.kind === 'group' ? findLayer(layer.children, id) : null;
        if (hit) {
            return hit;
        }
    }
    return null;
};

/** 换掉一个图层；返回空数组就是删掉，返回两个就是在旁边插一个。没变的分支保持原来的引用。 */
export const replaceLayer = (
    layers: readonly Layer[], id: LayerId, change: (layer: Layer) => readonly Layer[]
): readonly Layer[] => {
    const at = layers.findIndex(layer => layer.id === id);
    if (at >= 0) {
        return [...layers.slice(0, at), ...change(layers[at]), ...layers.slice(at + 1)];
    }
    let touched = false;
    const next = layers.map(layer => {
        if (layer.kind !== 'group') {
            return layer;
        }
        const children = replaceLayer(layer.children, id, change);
        if (children === layer.children) {
            return layer;
        }
        touched = true;
        return {...layer, children};
    });
    return touched ? next : layers;
};

export const patchLayer = (doc: BitmapDoc, id: LayerId, patch: Partial<LayerBase & Omit<PaintLayer, 'kind'> & Omit<AdjustLayer, 'kind'>>): BitmapDoc => {
    const layers = replaceLayer(doc.layers, id, layer => [{...layer, ...patch} as Layer]);
    return layers === doc.layers ? doc : {...doc, layers};
};

export type Blocked = 'none' | 'group' | 'adjust' | 'hidden' | 'locked';

/** 现在能不能画，不能的话卡在哪、是哪一层：外面的组锁着、藏着也算。画不上时界面照这个说原因。 */
export const paintable = (doc: BitmapDoc): {layer: PaintLayer} | {why: Blocked; at: Layer | null} => {
    const walk = (layers: readonly Layer[], blocked: {why: Blocked; at: Layer} | null):
        {layer: PaintLayer} | {why: Blocked; at: Layer | null} | null => {
        for (const layer of layers) {
            const here = blocked ?? (layer.visible ? layer.locked ? {why: 'locked' as const, at: layer} : null :
                {why: 'hidden' as const, at: layer});
            if (layer.id === doc.active) {
                return here ?? (layer.kind === 'paint' ? {layer} : {why: layer.kind, at: layer});
            }
            const inside = layer.kind === 'group' ? walk(layer.children, here) : null;
            if (inside) {
                return inside;
            }
        }
        return null;
    };
    return walk(doc.layers, null) ?? {why: 'none', at: null};
};

export const flattenDoc = (doc: BitmapDoc, box?: Box): Uint8ClampedArray =>
    flatten(doc.layers, box ?? {x: 0, y: 0, width: doc.width, height: doc.height});

export interface Step {
    before: BitmapDoc;
    after: BitmapDoc;
    patches: readonly TilePatch[];
    bytes: number;
    /** 历史记录里显示的名字，经过 tm()。 */
    name: string;
}

const changeOf = ({before, after, patches}: Step): Box | 'all' | null => (before.layers !== after.layers ? 'all' :
    patches.reduce<Box | null>((sum, {surface, before: tiles}) => [...tiles.keys()].reduce<Box | null>((box, key) =>
        unionBox(box, {x: (key % surface.columns) * TILE, y: Math.floor(key / surface.columns) * TILE, width: TILE, height: TILE}),
    sum), null));

/** 撤销占的内存封顶：大画布上一笔可能换几十块，按步数封顶管不住。 */
const MAX_BYTES = 256 * 1024 * 1024;

export class History {
    private readonly done: Step[] = [];
    private undone: Step[] = [];
    private bytes = 0;
    /** 刚撤销 / 重做的那一步动了哪一块像素；'all' 是图层结构变了，整张都要重画。 */
    changed: Box | 'all' | null = null;

    /** extra：没放进 patches、但因为留着 before 而多占的字节。 */
    push (before: BitmapDoc, after: BitmapDoc, patches: readonly (TilePatch | null)[] = [], extra = 0, name = ''): void {
        const kept = patches.filter((patch): patch is TilePatch => patch !== null);
        if (before === after && !kept.length) {
            return;
        }
        const bytes = kept.reduce((sum, patch) => sum + patchBytes(patch), extra);
        this.done.push({before, after, patches: kept, bytes, name});
        this.undone = [];
        this.bytes += bytes;
        // 至少留一步，再大也能撤掉刚才那一下。
        while (this.bytes > MAX_BYTES && this.done.length > 1) {
            this.bytes -= (this.done.shift() as Step).bytes;
        }
    }

    /** 从最早的一步到最后能重做的那一步；前 depth 个是做了的。 */
    get names (): string[] {
        return [...this.done, ...[...this.undone].reverse()].map(step => step.name);
    }

    /** 下一次撤销 / 重做会动哪一步。 */
    peek (back: boolean): Step | null {
        const list = back ? this.done : this.undone;
        return list[list.length - 1] ?? null;
    }

    clear (): void {
        this.done.length = 0;
        this.undone = [];
        this.bytes = 0;
    }

    /** 最近一步的身份：「填完再调」靠它认出中间没做过别的。 */
    get last (): unknown {
        return this.done[this.done.length - 1] ?? null;
    }

    get depth (): number {
        return this.done.length;
    }

    get canUndo (): boolean {
        return this.done.length > 0;
    }

    get canRedo (): boolean {
        return this.undone.length > 0;
    }

    undo (): BitmapDoc | null {
        const step = this.done.pop();
        if (!step) {
            return null;
        }
        [...step.patches].reverse().forEach(patch => applyPatch(patch, 'before'));
        this.undone.push(step);
        this.changed = changeOf(step);
        this.bytes -= step.bytes;
        return step.before;
    }

    redo (): BitmapDoc | null {
        const step = this.undone.pop();
        if (!step) {
            return null;
        }
        step.patches.forEach(patch => applyPatch(patch, 'after'));
        this.done.push(step);
        this.changed = changeOf(step);
        this.bytes += step.bytes;
        return step.after;
    }
}
