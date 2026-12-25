import {Part, Scene, Solid, cleanSolid} from '../model/geometry';
import {Picture, picturesOf} from './pictures';
import {RESOLUTION, pngOf, shootSolid} from './shot';
import {readSolidText, solidText} from './text';
import {engine} from '@/vm/engine';

/** 立体造型 ↔ VM 的造型记录。形体在 costume.solid 里，图是一张分辨率 2 的 PNG。 */

/** 造型记录是 VM 的活对象，没有类型。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Costume = any;

export const isSolidCostume = (costume: Costume): boolean => Boolean(costume?.solid);
export const partsOf = (costume: Costume): Part[] => cleanSolid(costume?.solid)?.parts ?? [];
export const solidWith = (parts: Part[]): Solid => ({version: 1, parts});

/** 做成一条还没进角色的造型记录，交给 vm.addCostume。 */
export const solidCostume = (parts: Part[], pictures: Map<string, Picture>, name: string): Costume => {
    const {storage} = engine;
    const shot = shootSolid(parts, pictures);
    const asset = storage.createAsset(storage.AssetType.ImageBitmap, 'png', pngOf(shot), null, true);
    return {
        name, dataFormat: 'png', asset, assetId: asset.assetId, md5: `${asset.assetId}.png`, bitmapResolution: RESOLUTION,
        rotationCenterX: shot.centre.x, rotationCenterY: shot.centre.y, solid: solidWith(parts)
    };
};

/** 重画造型平时的那张图。 */
export const writePicture = (targetId: string, costumeId: string, parts: Part[], pictures: Map<string, Picture>, scene?: Scene): void => {
    const shot = shootSolid(parts, pictures, scene);
    engine.vm.updateBitmapBytesById(targetId, costumeId, pngOf(shot), shot.canvas, shot.centre.x, shot.centre.y, RESOLUTION);
};

/** CLI 读写立体造型的口子，agent/vmProject.ts 用。 */
export const solidFiles = {
    text: (costume: Costume, costumes: Costume[]): string => solidText(partsOf(costume), id => costumes.find(one => one.id === id)?.name ?? null),
    read: async (text: string, costumes: Costume[]): Promise<{parts: Part[]; pictures: Map<string, Picture>}> => {
        const pictures = await picturesOf(costumes);
        return {parts: readSolidText(text, pictures), pictures};
    },
    make: solidCostume,
    /** 形体和图一起换，中间不让出，回执里的版本号才对得上。 */
    write: (targetId: string, costumeId: string, {parts, pictures}: {parts: Part[]; pictures: Map<string, Picture>}): void => {
        engine.vm.updateSolidById(targetId, costumeId, solidWith(parts), {origin: 'agent'});
        writePicture(targetId, costumeId, parts, pictures);
    }
};
