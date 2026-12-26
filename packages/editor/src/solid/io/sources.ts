import {Picture, picturesOf} from './pictures';
import {assetUrl} from '@/embed/assetBase';
import {copyAssetTo} from '@/files/assets';
import {t, tm} from '@/i18n/core';
import {useInTarget} from '@/library/library';
import {thumbUrl} from '@/library/thumbs';
import {getLibrarySnapshot} from '@/library/useLibrary';
import {engine, targetById} from '@/vm/engine';
import {storeAsset} from '@/vm/upload';

/**
 * 贴图从哪来：内置材质、资源库、别的角色的造型。贴图只能是本角色的造型，所以松手以后先收进来。
 * look 是拖着的时候先看个样子，不改作品；keep 才真的收进角色，返回造型 id。
 */
export interface Source {
    key: string;
    look: () => Promise<Picture | null>;
    keep: () => Promise<string | null>;
    /** 平铺时一块多大（相对原图），内置材质才有。 */
    tile?: number;
}

/** 造型记录是 VM 的活对象，没有类型。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Costume = any;
const costumesOf = (targetId: string): Costume[] => targetById(targetId)?.getCostumes() ?? [];

/** 角色现在穿着哪张。 */
export const wornBy = (targetId: string): string | null => costumesOf(targetId)[targetById(targetId)?.currentCostume ?? -1]?.id ?? null;
export const wear = (targetId: string, costumeId: string | null): void => {
    const at = costumesOf(targetId).findIndex(({id}) => id === costumeId);
    if (at >= 0) {
        targetById(targetId)?.setCostume(at);
    }
};
/** 往角色里加造型会当场换上新的那张，加完换回原来穿的。 */
export const keepingWorn = async <T>(targetId: string, add: () => Promise<T>): Promise<T> => {
    const worn = wornBy(targetId);
    try {
        return await add();
    } finally {
        wear(targetId, worn);
    }
};
const lookAt = async (key: string, costume: Costume): Promise<Picture | null> => (await picturesOf([{...costume, id: key, solid: undefined}])).get(key) ?? null;

// ---- 内置材质

/** 图在 public/solid/，由 _design 里的 materials.py 生成，接缝对得上。 */
export const MATERIALS = [
    {id: 'stone', name: tm('石墙', '材质')}, {id: 'plaster', name: tm('白墙', '材质')}, {id: 'paving', name: tm('石板', '材质')}, {id: 'grass', name: tm('草地', '材质')}
];
export const materialUrl = (id: string): string => assetUrl(`solid/${id}.png`);
const loaded = new Map<string, Promise<ReturnType<typeof storeAsset>>>();
const material = (id: string): Promise<ReturnType<typeof storeAsset>> => {
    const got = loaded.get(id) ?? fetch(materialUrl(id)).then(async answer => {
        if (!answer.ok) {
            throw new Error(t('材质没有加载出来，检查网络后再试'));
        }
        return storeAsset(engine.storage.AssetType.ImageBitmap, 'png', new Uint8Array(await answer.arrayBuffer()));
    });
    loaded.set(id, got);
    got.catch(() => loaded.delete(id));
    return got;
};
/** 原图 192 像素、分辨率 2，是 96 个单位；铺的时候一块 48。 */
const SIDE = 192;
export const materialSource = (id: string, targetId: string): Source => ({
    key: `material:${id}`, tile: 0.5,
    look: async () => lookAt(`material:${id}`, {...await material(id), bitmapResolution: 2}),
    keep: async () => {
        const stored = await material(id);
        const had = costumesOf(targetId).find(({assetId, solid}) => assetId === stored.assetId && !solid);
        if (had) {
            return String(had.id);
        }
        const costume: Costume = {...stored, name: t(MATERIALS.find(one => one.id === id)?.name ?? id), bitmapResolution: 2, rotationCenterX: SIDE / 2, rotationCenterY: SIDE / 2};
        await keepingWorn(targetId, () => engine.vm.addCostume(costume.md5, costume, targetId));
        return String(costume.id);
    }
});
/** 正拖着哪种内置材质。拖的途中读不到拖放里的内容，所以记在这里。 */
export const MATERIAL_MIME = 'application/x-gandi-solid-material';
export const heldMaterial: {id: string | null} = {id: null};

// ---- 资源库、别的角色

export const librarySource = (entryId: string, targetId: string): Source => ({
    key: `library:${entryId}`,
    look: async () => {
        const entry = getLibrarySnapshot().byId.get(entryId);
        const url = entry && thumbUrl(entry);
        // 图的地址会被回收，不能和正式的那份混在一起记
        return entry && url ? lookAt(`library:${entryId}`, {name: entry.name, assetId: `library:${entryId}:${entry.assetId}`, dataFormat: entry.dataFormat, bitmapResolution: 2, asset: {encodeDataURI: () => url}}) : null;
    },
    keep: async () => {
        const had = costumesOf(targetId).find(({libraryId, solid}) => libraryId === entryId && !solid);
        return had ? String(had.id) : (await keepingWorn(targetId, () => useInTarget(entryId, targetId)))?.itemId || null;
    }
});
export const costumeSource = (fromTargetId: string, index: number, targetId: string): Source | null => {
    const costume = costumesOf(fromTargetId)[index];
    return !costume || costume.solid ? null : {
        key: `costume:${fromTargetId}/${costume.id}`,
        look: () => lookAt(`costume:${fromTargetId}/${costume.id}`, costume),
        keep: async () => {
            const same = (): Costume => costumesOf(targetId).find(({assetId, solid}) => assetId === costume.assetId && !solid);
            if (!same()) {
                await keepingWorn(targetId, () => copyAssetTo(fromTargetId, 'costume', index, targetId));
            }
            return same() ? String(same().id) : null;
        }
    };
};
