import {BitmapDoc, Layer, LayerId, findLayer, replaceLayer} from './doc';
import {limitOf, reframe} from './extent';
import {Surface, TILE_PIXELS, Tile} from './surface';

/**
 * 多人同画一张位图：三方合并。
 *
 * base 是两边共同的起点，各自改了什么都和它比。没人动过的跟着动过的走；同一层里按像素分，
 * 同一个像素两边都动过才算冲突，这时留自己的。撤销在协作里也走这里：把「我那一步」反着合进现在的画面，
 * 别人后来画的不会被带走。
 *
 * 块是写时复制的，所以留一份「那时的样子」只要抄一遍引用。
 */

const copyOf = (from: Surface): Surface => {
    const to = new Surface(from.width, from.height);
    from.tiles.forEach((tile, key) => to.tiles.set(key, tile));
    return to;
};

/** 现在的样子留一份，之后接着画不影响它。 */
export const snapshot = (doc: BitmapDoc): BitmapDoc => {
    const walk = (layers: readonly Layer[]): Layer[] => layers.map(layer => {
        const mask = layer.mask ? {mask: copyOf(layer.mask)} : {};
        return layer.kind === 'group' ? {...layer, ...mask, children: walk(layer.children)} :
            layer.kind === 'paint' ? {...layer, ...mask, surface: copyOf(layer.surface)} : {...layer, ...mask};
    });
    return {...doc, layers: walk(doc.layers), selection: null};
};

const words = (tile: Tile): Uint32Array => new Uint32Array(tile.buffer, tile.byteOffset, TILE_PIXELS);
/** 全透明的像素颜色是什么都算一样。 */
const differs = (a: number, b: number): boolean => a !== b && ((a | b) >>> 24) !== 0;

const sameTile = (a: Tile | undefined, b: Tile | undefined): boolean => {
    if (a === b) {
        return true;
    }
    if (!a || !b) {
        return false;
    }
    const [x, y] = [words(a), words(b)];
    for (let i = 0; i < TILE_PIXELS; i++) {
        if (differs(x[i], y[i])) {
            return false;
        }
    }
    return true;
};

const sameSurface = (a: Surface | undefined, b: Surface | undefined): boolean => a === b || Boolean(a && b &&
    a.width === b.width && a.height === b.height && a.tiles.size === b.tiles.size &&
    [...a.tiles].every(([key, tile]) => sameTile(tile, b.tiles.get(key))));

const mergeSurface = (base: Surface | undefined, mine: Surface, theirs: Surface): Surface => {
    const out = new Surface(mine.width, mine.height);
    for (const key of new Set([...mine.tiles.keys(), ...theirs.tiles.keys()])) {
        const [b, m, h] = [base?.tiles.get(key), mine.tiles.get(key), theirs.tiles.get(key)];
        let pick: Tile | undefined;
        if (sameTile(m, h) || sameTile(h, b)) {
            pick = m;
        } else if (sameTile(m, b)) {
            pick = h;
        } else {
            const [from, own, other] = [b, m, h].map(tile => (tile ? words(tile) : new Uint32Array(TILE_PIXELS)));
            const made = new Uint32Array(TILE_PIXELS);
            let any = 0;
            for (let i = 0; i < TILE_PIXELS; i++) {
                made[i] = differs(own[i], from[i]) ? own[i] : other[i];
                any |= made[i] >>> 24;
            }
            pick = any ? new Uint8ClampedArray(made.buffer) : undefined;
        }
        if (pick) {
            out.tiles.set(key, pick);
        }
    }
    return out;
};

const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b);
const three = <T>(base: T, mine: T, theirs: T): T => (same(mine, base) ? theirs : mine);

const APART = new Set(['id', 'kind', 'children', 'surface', 'mask']);
const plainKeys = (...layers: (Layer | undefined)[]): string[] =>
    [...new Set(layers.flatMap(layer => Object.keys(layer ?? {})))].filter(key => !APART.has(key));
const valueOf = (layer: Layer | undefined, key: string): unknown => (layer as unknown as Record<string, unknown> | undefined)?.[key];

/** 只看这一层自己，不看组里有什么。 */
const sameLayer = (a: Layer, b: Layer): boolean => a === b || (a.kind === b.kind &&
    plainKeys(a, b).every(key => same(valueOf(a, key), valueOf(b, key))) && sameSurface(a.mask, b.mask) &&
    (a.kind !== 'paint' || b.kind !== 'paint' || sameSurface(a.surface, b.surface)));

const mergeLayer = (base: Layer | undefined, mine: Layer | undefined, theirs: Layer | undefined): Layer => {
    if (!mine || !theirs) {
        return (mine ?? theirs) as Layer;
    }
    if (mine.kind !== theirs.kind) {
        return mine.kind === base?.kind ? theirs : mine;
    }
    const out: Record<string, unknown> = {...mine};
    for (const key of plainKeys(base, mine, theirs)) {
        const value = base ? three(valueOf(base, key), valueOf(mine, key), valueOf(theirs, key)) : valueOf(theirs, key);
        if (value === undefined) {
            delete out[key];
        } else {
            out[key] = value;
        }
    }
    const mask = mine.mask && theirs.mask ? mergeSurface(base?.mask, mine.mask, theirs.mask) :
        Boolean(mine.mask) === Boolean(base?.mask) ? theirs.mask : mine.mask;
    if (mask) {
        out.mask = mask;
    } else {
        delete out.mask;
    }
    if (mine.kind === 'paint' && theirs.kind === 'paint') {
        out.surface = mergeSurface(base?.kind === 'paint' ? base.surface : undefined, mine.surface, theirs.surface);
    }
    return out as unknown as Layer;
};

const shapeOf = (layers: readonly Layer[]): string =>
    layers.map(layer => (layer.kind === 'group' ? `${layer.id}(${shapeOf(layer.children)})` : layer.id)).join();

interface Spot {
    layer: Layer;
    parent: LayerId | null;
    /** 紧挨在它上面的那一层。 */
    above: LayerId | null;
}
const spotsOf = (layers: readonly Layer[], parent: LayerId | null = null, into = new Map<LayerId, Spot>()): Map<LayerId, Spot> => {
    layers.forEach((layer, i) => {
        into.set(layer.id, {layer, parent, above: layers[i - 1]?.id ?? null});
        if (layer.kind === 'group') {
            spotsOf(layer.children, layer.id, into);
        }
    });
    return into;
};

const mergeTree = (base: readonly Layer[], mine: readonly Layer[], theirs: readonly Layer[]): readonly Layer[] => {
    const [b, m, h] = [base, mine, theirs].map(layers => spotsOf(layers));
    const alive = (id: LayerId): boolean => {
        const [was, own, other] = [b.get(id), m.get(id), h.get(id)];
        // 一边删了、另一边没再动过它，才算删掉。
        return Boolean((own && other) || !was || !sameLayer((own ?? other as Spot).layer, was.layer));
    };
    const bone = shapeOf(theirs) === shapeOf(base) ? mine : theirs;
    const rest = bone === mine ? h : m;
    const merged = (id: LayerId): Layer => mergeLayer(b.get(id)?.layer, m.get(id)?.layer, h.get(id)?.layer);
    const walk = (layers: readonly Layer[]): Layer[] => layers.flatMap(layer => {
        const inside = layer.kind === 'group' ? walk(layer.children) : [];
        if (!alive(layer.id)) {
            return inside;
        }
        const next = merged(layer.id);
        return [next.kind === 'group' ? {...next, children: inside} : next];
    });
    let out: readonly Layer[] = walk(bone);
    const placed = spotsOf(bone);
    for (const [id, {parent, above}] of rest) {
        if (placed.has(id) || !alive(id)) {
            continue;
        }
        const next = merged(id);
        const layer = next.kind === 'group' ? {...next, children: []} : next;
        const beside = above !== null && findLayer(out, above);
        const inside = parent !== null && findLayer(out, parent);
        out = beside ? replaceLayer(out, above, old => [old, layer]) : inside && inside.kind === 'group' ?
            replaceLayer(out, inside.id, () => [{...inside, children: [layer, ...inside.children]}]) : [layer, ...out];
    }
    return out.length ? out : theirs;
};

/** 画布四条边在不随画布变化的坐标里的位置。 */
const edgesOf = ({width, height, origin = {x: 0, y: 0}}: BitmapDoc): [number, number, number, number] =>
    [-origin.x, -origin.y, width - origin.x, height - origin.y];

const SETTINGS = ['pixel', 'indexed', 'cell', 'palette'] as const;

/** 两边从 base 出发各改各的，合成一份。选区和当前图层是自己的。 */
export const merge = (base: BitmapDoc, mine: BitmapDoc, theirs: BitmapDoc): BitmapDoc => {
    const follow = (doc: BitmapDoc): BitmapDoc => ({
        ...doc, active: findLayer(doc.layers, mine.active) ? mine.active : doc.layers[0].id,
        selection: mine.selection && doc.width === mine.width && doc.height === mine.height && same(doc.origin, mine.origin) ? mine.selection : null
    });
    if (mine.era !== theirs.era) {
        // 整张旋转、缩放过，像素对不上了：没转过的那边跟着转过的；都转过就听对方的，两边才会停在同一份上。
        return theirs.era === base.era ? mine : follow(theirs);
    }
    if (mine.era !== base.era) {
        return follow(theirs);
    }
    const [b, m, h] = [base, mine, theirs].map(edgesOf);
    const edge = (i: number): number => (m[i] === b[i] ? h[i] : h[i] === b[i] ? m[i] : i < 2 ? Math.min(m[i], h[i]) : Math.max(m[i], h[i]));
    let to = [edge(0), edge(1), edge(2), edge(3)];
    if (Math.max(to[2] - to[0], to[3] - to[1]) > Math.max(limitOf(mine), mine.width, mine.height, theirs.width, theirs.height)) {
        to = h;
    }
    const [width, height] = [to[2] - to[0], to[3] - to[1]];
    const [wide, own, other] = [base, mine, theirs].map(doc => {
        const [x, y] = edgesOf(doc);
        return x === to[0] && y === to[1] && doc.width === width && doc.height === height ? doc : reframe(doc, x - to[0], y - to[1], width, height);
    });
    const layers = mergeTree(wide.layers, own.layers, other.layers);
    const settings = Object.fromEntries(SETTINGS.map(key => [key, three<unknown>(base[key], mine[key], theirs[key])]));
    return {
        ...own, ...settings, layers, active: findLayer(layers, mine.active) ? mine.active : layers[0].id,
        centre: three(wide.centre, own.centre, other.centre), lines: three(wide.lines, own.lines, other.lines), planes: three(wide.planes, own.planes, other.planes)
    };
};

/** 内容完全一样；选区、当前图层不算。 */
export const sameDoc = (a: BitmapDoc, b: BitmapDoc): boolean => {
    if (!same(edgesOf(a), edgesOf(b)) || shapeOf(a.layers) !== shapeOf(b.layers) || a.era !== b.era ||
        ![...SETTINGS, 'centre' as const, 'lines' as const, 'planes' as const].every(key => same(a[key], b[key]))) {
        return false;
    }
    const other = spotsOf(b.layers);
    return [...spotsOf(a.layers)].every(([id, {layer}]) => sameLayer(layer, (other.get(id) as Spot).layer));
};
