import {BitmapDoc} from '../model/doc';
import {Costume, RESOLUTION, shoot} from './costume';
import {t} from '@/i18n/core';
import {Doc, newId} from '@/paint2/model/doc';
import {vec} from '@/paint2/model/geom';
import {simplifyPath} from '@/paint2/model/pathFx';
import {traceColours} from '@/paint2/model/trace';
import {writeSVG} from '@/paint2/io/svgOut';
import {displayName} from '@/vm/displayName';
import {engine} from '@/vm/engine';

/** 描成矢量：每种颜色一层路径。空画布返回 null。 */
export const vectorCostume = (doc: BitmapDoc, flat: HTMLCanvasElement, name: string): Costume | null => {
    const {canvas, centre} = shoot(doc, flat);
    const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    const layers = traceColours(ctx.getImageData(0, 0, canvas.width, canvas.height), doc.pixel ? 64 : 12);
    if (!layers.length) {
        return null;
    }
    const scale = 1 / RESOLUTION;
    const vector: Doc = {
        rotationCentre: vec(centre.x * scale, centre.y * scale),
        children: layers.map(layer => ({
            id: newId(), kind: 'path' as const, transform: {a: scale, b: 0, c: 0, d: scale, e: 0, f: 0},
            // 像素画的台阶就是它的样子，不磨。
            path: doc.pixel ? layer.path : simplifyPath(layer.path, 1.6),
            fills: [{kind: 'solid' as const, colour: layer.colour}], strokes: []
        }))
    };
    const written = writeSVG(vector);
    const {storage} = engine;
    const asset = storage.createAsset(storage.AssetType.ImageVector, 'svg', new TextEncoder().encode(written.svg), null, true);
    return {
        name: t('{name} 矢量', {name: displayName(name)}), dataFormat: 'svg', asset, assetId: asset.assetId, md5: `${asset.assetId}.svg`,
        rotationCenterX: written.rotationCentre.x, rotationCenterY: written.rotationCentre.y
    };
};
