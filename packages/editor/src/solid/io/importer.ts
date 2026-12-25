import {makePart} from '../model/edit';
import {Face, Layer, Part, V3} from '../model/geometry';
import {solidCostume} from './costume';
import {readGlb} from './glb';
import {picturesOf} from './pictures';
import {readVox} from './vox';
import {t} from '@/i18n/core';
import {engine, targetById} from '@/vm/engine';
import {storeAsset} from '@/vm/upload';

/** 把 .glb、.vox 变成一张立体造型。模型带的图各存成一张普通造型，改了图模型跟着变。 */

export const isModelFile = (file: File): boolean => /\.(glb|vox)$/i.test(file.name);
const MAX_BYTES = 32 * 1024 * 1024;
/** 进来时最长的一边多大，之后可以拖大拖小。 */
const SIZE = 100;
/** 展平以后的那张有多大，和渲染器 stage/solid/geometry.js 的 MESH_SPAN 一样。 */
const SPAN = 100;

const fromVox = (file: ArrayBuffer, name: string): Part[] => {
    const models = readVox(file);
    const low = [0, 1, 2].map(k => Math.min(...models.map(({corner}) => corner[k]))) as V3;
    const high = [0, 1, 2].map(k => Math.max(...models.map(({corner, grid}) => corner[k] + grid[k]))) as V3;
    const cell = Math.max(1, Math.round(SIZE / Math.max(...high.map((n, k) => n - low[k]))));
    // 整个的底面正中放在脚下，按整格挪
    const middle = [Math.round((low[0] + high[0]) / 2), Math.round((low[1] + high[1]) / 2), low[2]];
    return models.map(({name: own, grid, cells, palette, corner}, i) => makePart('voxel', own || (i ? `${name} ${i + 1}` : name), {
        grid, cells, palette, size: grid.map(n => n * cell) as V3,
        at: [(corner[0] + (grid[0] / 2) - middle[0]) * cell, (corner[1] + (grid[1] / 2) - middle[1]) * cell, (corner[2] - middle[2]) * cell]
    }));
};

const fromGlb = async (file: ArrayBuffer, name: string, targetId: string): Promise<Part[]> => {
    const {mesh, skins, images, size} = readGlb(file);
    const ids: string[] = [];
    const sizes: Array<[number, number]> = [];
    for (const [i, {bytes, format}] of images.entries()) {
        const {storage, vm} = engine;
        const {asset, assetId, md5} = storeAsset(storage.AssetType.ImageBitmap, format, bytes);
        const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
        const costume = {
            name: images.length > 1 ? `${name}${t('贴图')} ${i + 1}` : `${name}${t('贴图')}`, dataFormat: format, asset, assetId, md5, bitmapResolution: 2,
            rotationCenterX: bitmap.width / 2, rotationCenterY: bitmap.height / 2
        } as {id?: string};
        sizes.push([bitmap.width / 2, bitmap.height / 2]);
        bitmap.close();
        // 按次序一张张来：重名要看前一张叫了什么
        await vm.addCostume(md5, costume, targetId);
        ids.push(String(costume.id));
    }
    const faces = Object.fromEntries(skins.map(({face, colour, picture, relief, reliefScale, glow, bare}): [string, Face] => {
        if (picture === undefined) {
            return [face, {colour}];
        }
        const layer: Layer = {
            costume: ids[picture], x: 0, y: 0, sx: SPAN / sizes[picture][0], sy: SPAN / sizes[picture][1], r: 0, repeat: true, base: true,
            ...(relief === undefined ? {} : {map: ids[relief], bump: Math.max(0, Math.min(4, reliefScale))}), ...(glow === undefined ? {} : {glow: ids[glow]})
        };
        return [face, {colour, layers: [layer], ...(bare ? {bare: true} : {})}];
    }));
    const scale = SIZE / Math.max(...size);
    return [makePart('mesh', name, {mesh, faces, size: size.map(n => Math.max(0.1, n * scale)) as V3, colour: '#ffffff'})];
};

export const partsFromFile = async (file: File, targetId: string): Promise<Part[]> => {
    if (file.size > MAX_BYTES) {
        throw new Error(t('文件太大，最多 {n} MB', {n: MAX_BYTES / 1024 / 1024}));
    }
    const name = file.name.replace(/\.[^.]+$/, '') || t('模型', {_: '立体'});
    const bytes = await file.arrayBuffer();
    return /\.vox$/i.test(file.name) ? fromVox(bytes, name) : fromGlb(bytes, name, targetId);
};

/** 在造型条上传：做成一张新的立体造型，接在贴图后面。 */
export const importModel = async (file: File, targetId: string): Promise<void> => {
    const parts = await partsFromFile(file, targetId);
    const made = solidCostume(parts, await picturesOf(targetById(targetId)?.getCostumes() ?? []), file.name.replace(/\.[^.]+$/, ''));
    await engine.vm.addCostume(made.md5, made, targetId);
};
