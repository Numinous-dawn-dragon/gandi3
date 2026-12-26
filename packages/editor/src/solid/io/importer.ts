import {makePart} from '../model/edit';
import {Face, Layer, Part, V3} from '../model/geometry';
import {solidCostume} from './costume';
import {readFbx} from './fbx';
import {readGlb} from './glb';
import {loadImage} from './image';
import {readObj} from './obj';
import {picturesOf} from './pictures';
import type {Model} from './trimesh';
import {readVox} from './vox';
import {t} from '@/i18n/core';
import type {DroppedFile} from '@/library/dropFiles';
import {toast} from '@/ui/toast';
import {engine, targetById} from '@/vm/engine';
import {storeAsset} from '@/vm/upload';

/** 把 .glb、.fbx、.obj、.vox 变成一张立体造型。模型带的图各存成一张普通造型，改了图模型跟着变。 */

export const isModelFile = (file: File): boolean => /\.(glb|fbx|obj|vox)$/i.test(file.name);
/** 选文件时放行的：模型，和跟着模型一起选的材质、贴图。 */
export const MODEL_ACCEPT = '.glb,.fbx,.obj,.vox,.mtl,.tga';
const MAX_BYTES = 64 * 1024 * 1024;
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

const fromModel = async ({mesh, skins, images, size}: Model, name: string, targetId: string): Promise<Part[]> => {
    const ids: string[] = [];
    const sizes: Array<[number, number]> = [];
    for (const [i, {name: own, bytes, format}] of images.entries()) {
        const {storage, vm} = engine;
        const {asset, assetId, md5} = storeAsset(storage.AssetType.ImageBitmap, format, bytes);
        const bitmap = await createImageBitmap(new Blob([bytes as BlobPart]));
        const costume = {
            name: own.replace(/\.[^.]+$/, '') || (images.length > 1 ? `${name}${t('贴图')} ${i + 1}` : `${name}${t('贴图')}`), dataFormat: format, asset, assetId, md5, bitmapResolution: 2,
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

/**
 * 模型里写的贴图、材质文件，在一起给的文件里找。路径多半是作者电脑上的，只认文件名；几个同名的取文件夹对得上最多的。
 * 用到的记进 used。
 */
const finder = (given: DroppedFile[], used: Set<File>) => async (path: string): Promise<Uint8Array | null> => {
    const wanted = path.toLowerCase().split(/[\\/]+/).reverse();
    const score = ({file, folder}: DroppedFile): number => {
        const own = `${folder.replace(/\/\//g, '/')}/${file.name}`.toLowerCase().split('/').reverse();
        const miss = own.findIndex((one, i) => one !== wanted[i]);
        return miss < 0 ? own.length : miss;
    };
    const best = given.map(one => ({one, n: score(one)})).filter(({n}) => n > 0).sort((a, b) => b.n - a.n)[0]?.one.file;
    if (!best || best.size > MAX_BYTES) {
        return null;
    }
    used.add(best);
    return new Uint8Array(await best.arrayBuffer());
};

/** given 是和模型一起选、一起拖进来的文件，贴图从里面找。 */
export const partsFromFile = async (file: File, targetId: string, given: DroppedFile[] = []): Promise<{parts: Part[]; used: Set<File>}> => {
    if (file.size > MAX_BYTES) {
        throw new Error(t('文件太大，最多 {n} MB', {n: MAX_BYTES / 1024 / 1024}));
    }
    const name = file.name.replace(/\.[^.]+$/, '') || t('模型', {_: '立体'});
    const bytes = await file.arrayBuffer();
    const used = new Set<File>();
    if (/\.vox$/i.test(file.name)) {
        return {parts: fromVox(bytes, name), used};
    }
    const nearby = finder(given.filter(one => one.file !== file), used);
    const model = /\.glb$/i.test(file.name) ? readGlb(bytes) : await (/\.fbx$/i.test(file.name) ? readFbx : readObj)(new Uint8Array(bytes), nearby, loadImage);
    const parts = await fromModel(model, name, targetId);
    if (model.missing.length > 0) {
        toast.warn(t('模型导入了，还缺这些文件：{names}。和模型一起选中再导入，贴图才完整', {names: model.missing.slice(0, 5).join(t('、'))}));
    }
    return {parts, used};
};

/** 在造型条上传：做成一张新的立体造型，接在贴图后面。 */
export const importModel = async (file: File, targetId: string, given: DroppedFile[] = []): Promise<Set<File>> => {
    const {parts, used} = await partsFromFile(file, targetId, given);
    const made = solidCostume(parts, await picturesOf(targetById(targetId)?.getCostumes() ?? []), file.name.replace(/\.[^.]+$/, ''));
    await engine.vm.addCostume(made.md5, made, targetId);
    return used;
};
