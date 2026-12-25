import {Adjust, applyAdjust} from '../../model/adjust';
import {flatten} from '../../model/blend';
import {BitmapDoc, GroupLayer, Layer, PaintLayer, newLayerId, paintLayer} from '../../model/doc';
import {reachOf} from '../../model/effects';
import {Surface, SurfaceEdit, TILE_PIXELS, Tile, clipBox} from '../../model/surface';
import {Drawing} from './types';
import {paste} from './unpack';
import {t} from '@/i18n/core';

/**
 * 写文件之前，把对方没有的东西合并进像素：蒙版、效果、剪贴、调整图层。
 * 图层一个不少地留着，画面尽量不变；原来的文档不动，改过的都是新的 Surface。
 */

/** 写出去时没能原样带走的，按种类数。 */
export class Loss {
    mask = 0;
    effect = 0;
    group = 0;
    clip = 0;
    adjust = 0;
    text = 0;
    blend = 0;
    frames = false;
    private rested = Date.now();

    lines (): string[] {
        return [
            ...(this.frames ? [t('每一帧存成了一个图层组，时长和片段没有保存')] : []),
            ...(this.text ? [t('{n} 个文字图层转成了像素', {n: this.text})] : []),
            ...(this.mask ? [t('{n} 个图层蒙版合并进了图层', {n: this.mask})] : []),
            ...(this.effect ? [t('{n} 个图层的效果合并进了图层', {n: this.effect})] : []),
            ...(this.group ? [t('{n} 个带效果的图层组合并成了一个图层', {n: this.group})] : []),
            ...(this.clip ? [t('{n} 个剪贴图层按剪贴后的样子保存', {n: this.clip})] : []),
            ...(this.adjust ? [t('{n} 个调整图层合并进了下面的图层', {n: this.adjust})] : []),
            ...(this.blend ? [t('{n} 个图层的混合模式换成了相近的', {n: this.blend})] : [])
        ];
    }

    /** 隔一会儿让出主线程。 */
    async rest (): Promise<void> {
        if (Date.now() - this.rested > 12) {
            await new Promise(done => setTimeout(done));
            this.rested = Date.now();
        }
    }
}

/** 只能存一张画的格式：一帧一个组，第一帧在最下面、只有它露着。 */
export const singleDoc = ({frames}: Pick<Drawing, 'frames'>, loss: Loss): BitmapDoc => {
    if (frames.length === 1) {
        return frames[0];
    }
    loss.frames = true;
    const layers = frames.map(({layers: children}, i): GroupLayer => ({
        id: newLayerId(), kind: 'group', name: t('第 {n} 帧', {n: i + 1}), visible: i === 0, locked: false, opacity: 1,
        blend: 'normal', clip: false, children
    }));
    return {...frames[0], layers: layers.reverse(), active: layers[layers.length - 1].id};
};

const mapTiles = (surface: Surface, change: (tile: Tile, key: number) => void): Surface => {
    const out = new Surface(surface.width, surface.height);
    surface.tiles.forEach((tile, key) => {
        const copy = tile.slice();
        change(copy, key);
        out.tiles.set(key, copy);
    });
    return out;
};

const mapPixels = (layer: Layer, change: (tile: Tile, key: number) => void): Layer =>
    (layer.kind === 'group' ? {...layer, children: layer.children.map(child => mapPixels(child, change))} :
        layer.kind === 'paint' ? {...layer, surface: mapTiles(layer.surface, change)} : layer);

const hideBy = (mask: Surface) => (tile: Tile, key: number): void => {
    const hide = mask.tiles.get(key);
    for (let p = 3; hide && p < tile.length; p += 4) {
        tile[p] = tile[p] * (255 - hide[p]) / 255;
    }
};

const keepIn = (shape: Surface) => (tile: Tile, key: number): void => {
    const keep = shape.tiles.get(key);
    for (let p = 3; p < tile.length; p += 4) {
        tile[p] = keep ? tile[p] * keep[p] / 255 : 0;
    }
};

/** 一层单独画出来的样子，连蒙版和效果，不算不透明度和混合模式。 */
const alone = (layer: Exclude<Layer, {kind: 'adjust'}>, width: number, height: number): Surface => {
    const own = layer.kind === 'paint' ? layer.surface.bounds() : {x: 0, y: 0, width, height};
    const reach = reachOf(layer.effects);
    const box = own && clipBox({x: own.x - reach, y: own.y - reach, width: own.width + (reach * 2), height: own.height + (reach * 2)}, width, height);
    const edit = new SurfaceEdit(new Surface(width, height));
    if (box) {
        paste(edit, box, flatten([{...layer, visible: true, opacity: 1, blend: 'normal', clip: false}], box));
    }
    return edit.surface;
};

/** 对方认得、不用合并的。 */
interface Keeps {
    clip?: boolean;
    groupMask?: boolean;
    /** 蒙版和效果都认得，图层原样留着。 */
    whole?: boolean;
    adjust?: (adjust: Adjust) => boolean;
}

/** 剩下的只有像素图层和组，keeps 里说了认得的才原样留着。 */
export const simplify = async (
    layers: readonly Layer[], {width, height}: {width: number; height: number}, loss: Loss, keeps: Keeps = {}
): Promise<(PaintLayer | GroupLayer)[]> => {
    /** 从下往上。 */
    let out: Layer[] = [];
    let under: Layer | null = null;
    let shape: Surface | null = null;
    /** 剪贴认的是下面那层没算效果时的轮廓。 */
    const shapeOf = (): Surface | null => {
        if (!shape && under && under.kind !== 'adjust') {
            shape = under.kind === 'paint' && (!under.mask || under.maskOff) ? under.surface : alone({...under, effects: undefined}, width, height);
        }
        return shape;
    };
    for (const layer of [...layers].reverse()) {
        await loss.rest();
        if (!layer.clip) {
            [under, shape] = [layer, null];
        }
        const base = layer.clip ? under : null;
        const visible = layer.visible && (!base || base.visible);
        const clipped = Boolean(base && base.kind !== 'adjust' && keeps.clip);
        const plain = {visible: clipped ? layer.visible : visible, clip: clipped};
        if (layer.kind === 'adjust' ? keeps.adjust?.(layer.adjust) : keeps.whole) {
            loss.text += layer.kind === 'paint' && layer.text ? 1 : 0;
            out.push(layer.kind === 'group' ? {...layer, ...plain, children: await simplify(layer.children, {width, height}, loss, keeps)} :
                {...layer, ...plain});
            continue;
        }
        if (layer.kind === 'adjust') {
            loss.adjust++;
            if (visible && layer.opacity > 0) {
                const inside = base ? shapeOf() : null;
                const hide = layer.maskOff ? null : layer.mask;
                out = out.map(one => mapPixels(one, (tile, key) => {
                    const amount = new Uint8Array(TILE_PIXELS);
                    const [skip, keep] = [hide?.tiles.get(key), inside?.tiles.get(key)];
                    for (let i = 0, p = 3; i < amount.length; i++, p += 4) {
                        amount[i] = Math.round(layer.opacity * (skip ? 255 - skip[p] : 255) * (inside ? (keep?.[p] ?? 0) / 255 : 1));
                    }
                    applyAdjust(tile, amount, layer.adjust);
                }));
            }
            continue;
        }
        const {effects, mask, maskOff, ...rest} = layer;
        const masked = mask && !maskOff ? mask : null;
        const cut = base && !clipped ? shapeOf() : null;
        let done: Layer;
        if (layer.kind === 'group' && !effects?.length) {
            const children = await simplify(layer.children, {width, height}, loss, keeps);
            done = {...(rest as GroupLayer), ...plain, children, ...(keeps.groupMask && mask ? {mask, maskOff} : {})};
            if (masked && !keeps.groupMask) {
                loss.mask++;
                done = mapPixels(done, hideBy(masked));
            }
        } else {
            const {name, locked, opacity, blend} = layer;
            loss.text += layer.kind === 'paint' && layer.text ? 1 : 0;
            loss.mask += layer.kind === 'paint' && masked ? 1 : 0;
            loss.effect += layer.kind === 'paint' && effects?.length ? 1 : 0;
            loss.group += layer.kind === 'group' ? 1 : 0;
            const surface = effects?.length || layer.kind === 'group' ? alone(layer, width, height) :
                masked ? mapTiles(layer.surface, hideBy(masked)) : layer.surface;
            done = paintLayer(name, surface, {...plain, locked, opacity, blend, keepAlpha: layer.kind === 'paint' && layer.keepAlpha});
        }
        if (cut) {
            loss.clip++;
            done = mapPixels(done, keepIn(cut));
        }
        out.push(done);
    }
    return out.reverse() as (PaintLayer | GroupLayer)[];
};
