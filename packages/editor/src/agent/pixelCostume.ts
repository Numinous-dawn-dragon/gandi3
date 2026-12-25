import {BLENDS, Blend} from '@/bitmap/model/blend';
import {BitmapDoc, flattenDoc, paintLayer} from '@/bitmap/model/doc';
import {Surface} from '@/bitmap/model/surface';
import {embedSource, packSource, readSource} from '@/bitmap/io/source';
import {PixelImage, PixelMeta, PixelSyntaxError, PixelLayer, STORED_RESOLUTION, encodePng, fromStored, grow, parsePixelText,
    shrink, toPixelText, toStored} from './pixels';

/** 位图造型 ↔ 字符画：图层跟着走（图层源见 bitmap/io/source.ts）。 */

export interface PixelCostume {
    bytes: Uint8Array;
    image: PixelImage;
    resolution: number;
    centre: [number, number];
    meta: PixelMeta;
    layers?: PixelLayer[];
}

const KNOWN = new Set<string>(BLENDS.flat().map(blend => blend.id));

const crop = (image: PixelImage, x: number, y: number, width: number, height: number): PixelImage => {
    const data = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
        const from = ((row + y) * image.width + x) * 4;
        data.set(image.data.subarray(from, from + width * 4), row * width * 4);
    }
    return {width, height, data};
};

/** 字符画 → 要存的造型。写错了抛 PixelSyntaxError。 */
export const costumeOfText = async (text: string): Promise<PixelCostume> => {
    const {image, meta, layers} = parsePixelText(text);
    const centre = meta.rotationCenter ?? [image.width / 2, image.height];
    const scale = meta.scale ?? 1;
    if (!layers) {
        const stored = toStored(image, scale, centre);
        return {bytes: encodePng(stored.image), image: stored.image, resolution: stored.resolution, centre: stored.rotationCenter, meta};
    }
    const cell = scale * STORED_RESOLUTION;
    toStored({width: image.width, height: image.height, data: new Uint8ClampedArray(0)}, scale, centre, true);
    const wrong = layers.find(layer => !KNOWN.has(layer.blend));
    if (wrong) throw new PixelSyntaxError(`layer "${wrong.name}": unknown blend ${wrong.blend} (known: ${[...KNOWN].join(', ')})`, 1);
    const made = layers.map(layer => paintLayer(layer.name, Surface.from(layer.image.data, image.width, image.height), {
        opacity: layer.opacity, blend: layer.blend as Blend, clip: layer.clip, visible: layer.visible
    }));
    const doc: BitmapDoc = {
        width: image.width, height: image.height, pixel: true, cell, layers: made, active: made[0].id,
        palette: [...(meta.palette?.keys() ?? [])].map(colour => colour.slice(0, 7)).filter((c, i, all) => all.indexOf(c) === i),
        centre: {x: centre[0], y: centre[1]}
    };
    const flat = flattenDoc(doc);
    const box = Surface.from(flat, doc.width, doc.height).bounds() ?? {x: doc.width >> 1, y: doc.height >> 1, width: 1, height: 1};
    const picture = grow(crop({width: doc.width, height: doc.height, data: flat}, box.x, box.y, box.width, box.height), cell);
    return {bytes: embedSource(encodePng(picture), await packSource(doc)), image: picture, resolution: STORED_RESOLUTION, meta, layers,
        centre: [(centre[0] - box.x) * cell, (centre[1] - box.y) * cell]};
};

/** 造型 → 字符画。text 是 null 就是写不成，why 说原因。 */
export const textOfCostume = async (bytes: Uint8Array, bitmap: PixelImage, resolution: number, centre: [number, number],
    palette?: Map<string, string>): Promise<{text: string; colours: number} | {text: null; why: string}> => {
    const tooMany = (n: number): {text: null; why: string} => ({text: null, why: `${n} colours: too many for pixel art as text`});
    const source = await readSource(bytes);
    const doc = source?.doc;
    if (doc && !source.flat) {
        const layers: PixelLayer[] = [];
        for (const layer of doc.layers) {
            if (!doc.pixel || layer.kind !== 'paint' || layer.mask || layer.effects?.length || layer.text) {
                return {text: null, why: 'layers that text cannot hold (groups, masks, effects, adjustments, text or not pixel art)'};
            }
            layers.push({name: layer.name, opacity: layer.opacity, blend: layer.blend, clip: layer.clip, visible: layer.visible,
                image: {width: doc.width, height: doc.height, data: layer.surface.read({x: 0, y: 0, width: doc.width, height: doc.height})}});
        }
        const result = toPixelText(layers[0].image, {rotationCenter: [doc.centre.x, doc.centre.y], scale: doc.cell / resolution, palette}, layers);
        return result.text === null ? tooMany(result.colours) : result;
    }
    const cell = doc?.pixel && bitmap.width % doc.cell === 0 && bitmap.height % doc.cell === 0 ? doc.cell : 0;
    const view = cell ? {image: shrink(bitmap, cell), scale: cell / resolution, rotationCenter: [centre[0] / cell, centre[1] / cell] as [number, number]} :
        fromStored(bitmap, resolution, centre);
    const result = toPixelText(view.image, {rotationCenter: view.rotationCenter, scale: view.scale, palette});
    return result.text === null ? tooMany(result.colours) : result;
};
