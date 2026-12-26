import React, {useState} from 'react';
import {LuImages} from 'react-icons/lu';
import {MATERIALS, MATERIAL_MIME, Source, heldMaterial, materialSource, materialUrl, wear, wornBy} from '../io/sources';
import {Picture, picturesOf} from '../io/pictures';
import {firstLayer, putLayer, setFaces, tiled} from '../model/edit';
import type {Layer, Surf} from '../model/geometry';
import type {SolidSession} from './session';
import {t, tm} from '@/i18n';
import LibraryPick from '@/library/PickDialog';
import {Group} from '@/paint2/ui/bits';
import {toast} from '@/ui/toast';
import {targetById} from '@/vm/engine';

/** 点一下就贴上的材质。选着一个面只贴那一面，选着形体贴满整个。 */

/** 一张图在一个面上先怎么摆。tile 是内置材质的，按它铺。 */
export const layerFor = (picture: Picture, surf: Surf, u: number, v: number, tile?: number): Layer => (tile ? tiled(picture, surf, tile) : firstLayer(picture, surf, u, v));

/** 收进角色以后重新读一遍能用的图，返回新的那张。 */
export const settled = async (session: SolidSession, targetId: string, id: string | null): Promise<Picture | undefined> => {
    const pictures = await picturesOf(targetById(targetId)?.getCostumes() ?? []);
    session.invite(null);
    session.setPictures(pictures);
    return id === null ? undefined : pictures.get(id);
};

const cover = (session: SolidSession, picture: Picture, tile?: number): void => {
    const {tool, sel} = session.state;
    const face = tool === 'skin' && sel.ids.length === 1 ? sel.face : null;
    let {parts} = session;
    let layer = 0;
    for (const id of sel.ids) {
        const part = session.still.placed.get(id);
        if (!part || part.kind === 'voxel' || part.kind === 'mesh') {
            continue;
        }
        const surfs = session.still.surfs(id);
        parts = setFaces(parts, id, face ? [face] : Object.keys(surfs), (old, name) => {
            const got = putLayer(old, layerFor(picture, surfs[name], surfs[name].W / 2, surfs[name].H / 2, tile));
            layer = got.at;
            return got.face;
        });
    }
    session.commit(parts, face ? {sel: {...sel, layer}} : {});
};

export const Materials: React.FC<{session: SolidSession; targetId: string}> = ({session, targetId}) => {
    /** 选图的对话框开着，记着打开前角色穿的是哪张。 */
    const [picking, setPicking] = useState<string | null>(null);
    const {tool, sel} = session.state;
    const one = tool === 'skin' && sel.face !== null;
    const use = (source: Source): void => {
        source.keep().then(id => settled(session, targetId, id)).then(picture => picture && cover(session, picture, source.tile)).catch((error: Error) => toast.error(error.message));
    };
    return (
        <Group title={tm('材质')} id="solid-mats">
            <div className="se-mats">{MATERIALS.map(({id, name}) => (
                <button key={id} type="button" data-material={id} draggable title={one ? t('贴到这个面，也可以拖到任意一个面上') : t('贴满整个形体，也可以拖到某一个面上')}
                    onClick={() => use(materialSource(id, targetId))}
                    onDragStart={e => {
                        heldMaterial.id = id;
                        e.dataTransfer.setData(MATERIAL_MIME, id);
                        e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onDragEnd={() => {
                        heldMaterial.id = null;
                    }}>
                    <img src={materialUrl(id)} alt="" draggable={false} /><span>{t(name)}</span></button>
            ))}</div>
            <div className="se-buttons"><button type="button" className="p2-text-button" onClick={() => setPicking(wornBy(targetId) ?? '')}><LuImages size={13} />{t('从资源库选…')}</button></div>
            {picking === null ? null : <LibraryPick type="image" targetId={targetId} onClose={() => setPicking(null)} onPicked={({itemId}) => {
                wear(targetId, picking);
                void settled(session, targetId, itemId).then(picture => picture && cover(session, picture));
            }} />}
        </Group>
    );
};
