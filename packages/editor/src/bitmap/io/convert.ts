import {BitmapDoc, Layer, flattenDoc} from '../model/doc';
import {Surface, SurfaceEdit} from '../model/surface';
import {BitmapSession} from '../ui/session';
import {Costume, RESOLUTION, blankDoc, costumeFrom, loadImage, openCostume, pixelsOf} from './costume';
import {t} from '@/i18n/core';
import {displayName} from '@/vm/displayName';
import {engine} from '@/vm/engine';

/** 矢量造型变成位图造型；几张造型对齐成一样大的画面。别的软件的文件见 drawing.ts。 */

const made = (doc: BitmapDoc, name: string): Costume => {
    const session = new BitmapSession(doc);
    session.settle();
    return costumeFrom(doc, session.canvas, name);
};

const viewBoxOf = (svg: string): {x: number; y: number} => {
    const found = /<svg[^>]*\sviewBox\s*=\s*["']\s*([^"']+?)\s*["']/i.exec(svg)?.[1].split(/[\s,]+/).map(Number) ?? [];
    return found.length === 4 && found.every(Number.isFinite) ? {x: found[0], y: found[1]} : {x: 0, y: 0};
};

/** 矢量造型画成一张位图，舞台上大小和位置不变。 */
export const bitmapOf = async (costume: Costume): Promise<Costume> => {
    const image = await loadImage(costume.asset?.encodeDataURI?.() ?? '');
    const k = Math.min(RESOLUTION, 4096 / Math.max(1, image.naturalWidth, image.naturalHeight));
    const [width, height] = [image.naturalWidth, image.naturalHeight].map(n => Math.max(1, Math.round(n * k)));
    const origin = viewBoxOf(costume.asset?.decodeText?.() ?? '');
    const centre = {x: (costume.rotationCenterX - origin.x) * k, y: (costume.rotationCenterY - origin.y) * k};
    // 画布和舞台一样大、旋转中心在正中，和新建的一样；图比舞台大就跟着图。
    const [sw, sh] = [Math.round(engine.stageWidth * k), Math.round(engine.stageHeight * k)];
    const [x, y] = [Math.round(centre.x - (sw / 2)), Math.round(centre.y - (sh / 2))];
    const [left, top] = [Math.min(0, x), Math.min(0, y)];
    const [wide, high] = [Math.max(width, x + sw) - left, Math.max(height, y + sh) - top];
    // 旋转中心离画很远时画布会大得没道理，那就只留图。
    const fits = wide <= 4096 && high <= 4096;
    const [dx, dy] = fits ? [-left, -top] : [0, 0];
    const doc = fits ? blankDoc(false, wide, high) : blankDoc(false, width, height);
    const surface = new Surface(doc.width, doc.height);
    const edit = new SurfaceEdit(surface);
    edit.write({x: dx, y: dy, width, height}, pixelsOf(image, width, height));
    edit.commit();
    const layer = {...doc.layers[0], surface} as Layer;
    return made({
        ...doc, layers: [layer], centre: {x: centre.x + dx, y: centre.y + dy}
    }, t('{name} 位图', {name: displayName(costume.name)}));
};

/** 几张造型按旋转中心对齐，铺到一样大的画面上。像素画按原来的格子，不带放大。 */
export const alignedFrames = async (costumes: Costume[]): Promise<{width: number; height: number; frames: ImageData[]}> => {
    const parts = await Promise.all(costumes.map(async costume => {
        if (costume.dataFormat === 'svg') {
            return openCostume(await bitmapOf(costume));
        }
        return openCostume(costume);
    }));
    // 单位统一到最细的那种格子；全是一样大的像素画时就是一格一像素。
    const unit = Math.min(...parts.map(doc => doc.cell));
    const flats = parts.map(doc => {
        const session = new BitmapSession(doc);
        session.settle();
        const k = doc.cell / unit;
        const box = Surface.from(flattenDoc(doc), doc.width, doc.height).bounds() ?? {x: doc.centre.x, y: doc.centre.y, width: 0, height: 0};
        return {canvas: session.canvas, k, x: -Math.round(doc.centre.x * k), y: -Math.round(doc.centre.y * k), box};
    });
    const left = Math.min(...flats.map(f => Math.floor(f.x + (f.box.x * f.k))));
    const top = Math.min(...flats.map(f => Math.floor(f.y + (f.box.y * f.k))));
    const width = Math.max(1, Math.max(...flats.map(f => Math.ceil(f.x + ((f.box.x + f.box.width) * f.k)))) - left);
    const height = Math.max(1, Math.max(...flats.map(f => Math.ceil(f.y + ((f.box.y + f.box.height) * f.k)))) - top);
    if (width > 8192 || height > 8192) {
        throw new Error(t('画面太大，无法导出'));
    }
    return {width, height, frames: flats.map(({canvas, k, x, y}) => {
        const out = document.createElement('canvas');
        out.width = width;
        out.height = height;
        const ctx = out.getContext('2d', {willReadFrequently: true}) as CanvasRenderingContext2D;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(canvas, x - left, y - top, canvas.width * k, canvas.height * k);
        return ctx.getImageData(0, 0, width, height);
    })};
};
