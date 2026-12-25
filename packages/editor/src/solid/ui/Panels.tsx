import React, {useState} from 'react';
import {LuChevronUp, LuEye, LuEyeOff, LuFlipHorizontal2, LuTrash2} from 'react-icons/lu';
import {countFootprints, makeFootprints} from '../io/footprint';
import {remove, resized, setFaces, setLayer} from '../model/edit';
import {Face, Layer, Part, V3, isRound} from '../model/geometry';
import {withCell} from './cubes';
import {NONE, SolidSession} from './session';
import {iconOf} from './Toolbar';
import {openRigPage} from '@/engine/rigSession';
import {t, tm} from '@/i18n';
import {ColourField, Group, NumberField, Segmented, Select, SliderField} from '@/paint2/ui/bits';
import {Switch} from '@/paint2/ui/kit';

/** 左边的形体列表和右边的属性。 */

const Row: React.FC<{session: SolidSession; part: Part; deep: boolean; readOnly: boolean; renaming: boolean; onRename: (id: string | null) => void; onMenu: (x: number, y: number, part: string) => void}> =
    ({session, part, deep, readOnly, renaming, onRename, onMenu}) => {
        const {sel, tool} = session.state;
        const on = sel.ids.includes(part.id);
        const patch = (change: Partial<Part>): void => session.commit(session.parts.map(one => (one.id === part.id ? {...one, ...change} : one)));
        return (
            <div className={`p2-layer${on ? ' is-on' : ''}${part.hidden ? ' is-hidden' : ''}`} data-part={part.id} style={{paddingLeft: `calc(${deep ? 30 : 12}px * var(--g-ui, 1))`}}
                onClick={e => {
                    session.select({ids: e.ctrlKey || e.metaKey || e.shiftKey ? (on ? sel.ids.filter(id => id !== part.id) : [...sel.ids, part.id]) : [part.id]});
                    if (!readOnly && tool !== 'skin' && !(tool === 'voxel' && part.kind === 'voxel')) {
                        session.setTool('select');
                    }
                }}
                onDoubleClick={() => !readOnly && onRename(part.id)}
                onContextMenu={e => {
                    e.preventDefault();
                    onMenu(e.clientX, e.clientY, part.id);
                }}>
                <span className="p2-layer-icon se-icon">{iconOf(part.kind, Boolean(part.cut))}</span>
                {renaming ? <input className="p2-layer-rename" autoFocus defaultValue={part.name} onFocus={e => e.currentTarget.select()} onClick={e => e.stopPropagation()}
                    onBlur={e => {
                        const name = e.target.value.trim();
                        if (name && name !== part.name) {
                            patch({name});
                        }
                        onRename(null);
                    }}
                    onKeyDown={e => {
                        e.stopPropagation();
                        if (e.nativeEvent.isComposing) {
                            return;
                        }
                        if (e.key === 'Escape') {
                            e.currentTarget.value = part.name;
                        }
                        if (e.key === 'Enter' || e.key === 'Escape') {
                            e.currentTarget.blur();
                        }
                    }} /> : <span className="p2-layer-name">{part.name}</span>}
                {part.mirror ? <span className="se-twin" title={t('左右各一份')}><LuFlipHorizontal2 size={12} /></span> : null}
                {readOnly ? null : <button type="button" className={`p2-layer-btn${part.hidden ? ' is-active' : ''}`} title={part.hidden ? t('显示') : t('隐藏')} onClick={e => {
                    e.stopPropagation();
                    patch({hidden: !part.hidden || undefined});
                }}>{part.hidden ? <LuEyeOff size={13} /> : <LuEye size={13} />}</button>}
            </div>
        );
    };

export const PartList: React.FC<{session: SolidSession; readOnly: boolean; renaming: string | null; onRename: (id: string | null) => void; onMenu: (x: number, y: number, part: string) => void}> =
    ({session, readOnly, renaming, onRename, onMenu}) => {
        const {parts, state: {sel}} = session;
        const bodies = parts.filter(({cut}) => !cut).reverse();
        const row = (part: Part, deep: boolean): React.ReactNode =>
            <Row key={part.id} session={session} part={part} deep={deep} readOnly={readOnly} renaming={renaming === part.id} onRename={onRename} onMenu={onMenu} />;
        return (
            <div className="p2-layers">
                <div className="p2-layers-head">
                    <span className="p2-layers-title">{t('形体')}</span>
                    <span className="p2-layers-order">{readOnly ? null : <button type="button" className="p2-order-btn" title={t('删除')} disabled={!sel.ids.length} onClick={() => session.removeSelected()}><LuTrash2 size={13} /></button>}</span>
                </div>
                <div className="p2-layers-list" onClick={e => e.target === e.currentTarget && session.select({})}>
                    {bodies.map(body => <React.Fragment key={body.id}>{row(body, false)}{parts.filter(({cut}) => cut === body.id).map(part => row(part, true))}</React.Fragment>)}
                    {bodies.length ? null : <div className="se-none">{t('还没有形体')}</div>}
                </div>
            </div>
        );
    };

const FACES: Record<string, string> = {
    top: tm('顶面'), bottom: tm('底面'), side: tm('侧面', '立体'), front: tm('正面'), back: tm('背面'), left: tm('左面'), right: tm('右面'), slope: tm('坡面'), all: tm('表面', '立体')
};
const faceName = ({kind, cut}: Part, face: string): string => {
    if (cut) {
        const sides: Record<string, number> = {front: 1, back: 2, left: 3, right: 4};
        return face === 'top' ? t('坑底') : face === 'side' || face === 'all' ? t('内壁') : t('内壁 {n}', {n: sides[face] ?? (Number(face.replace(/\D/g, '')) + 1)});
    }
    if (kind === 'prism' && (face === 'front' || face === 'back')) {
        return face === 'front' ? t('前坡') : t('后坡');
    }
    return kind === 'mesh' ? face : FACES[face] ? t(FACES[face]) : t('侧面 {n}', {n: Number(face.slice(4)) + 1});
};

const Form: React.FC<{session: SolidSession; part: Part}> = ({session, part}) => {
    const change = (patch: Partial<Part>): void => session.change(old => ({...old, ...patch}));
    const {kind, size, wall} = part;
    if (wall !== undefined) {
        return (
            <Group title={tm('外形')} id="solid-form">
                <SliderField label={t('壁厚')} value={wall} min={1} max={400} sliderMax={30} onChange={n => change({wall: n})} />
                <SliderField label={t('挖深')} value={size[2]} min={1} max={2000} sliderMax={200} onChange={n => change({size: [size[0], size[1], n]})} />
            </Group>
        );
    }
    const cell = kind === 'voxel' ? size[0] / Math.max(1, part.grid?.[0] ?? 1) : 1;
    return (
        <Group title={tm('外形')} id="solid-form">
            {kind === 'voxel' ? <SliderField label={t('一格')} value={cell} min={0.1} max={100} sliderMax={32} onChange={n => session.change(old => withCell(old, n))} /> : (
                <div className="se-size">{[t('宽'), t('深', {_: '尺寸'}), part.cut ? t('挖深') : t('高')].map((label, i) => (
                    kind === 'card' && i === 1 ? null : <NumberField key={i} label={label} value={size[i]} min={1} onChange={n => {
                        const next = [...size] as V3;
                        next[i] = n;
                        session.change(old => resized(old, next));
                    }} />
                ))}</div>
            )}
            {isRound(kind) ? <SliderField label={t('圆滑')} value={part.sides} min={3} max={64} sliderMax={48} title={t('3 是三棱柱，6 是六棱柱，越大越圆')} onChange={n => change({sides: Math.round(n)})} /> : null}
            {kind === 'box' || kind === 'cylinder' ? <SliderField label={t('收口')} value={Math.round((1 - part.taper) * 100)} min={-100} max={100} suffix="%" title={t('顶面往里收，负数是往外张')} onChange={n => change({taper: 1 - (n / 100)})} /> : null}
            <label className="se-line"><span>{t('左右各一份')}</span><Switch on={Boolean(part.mirror)} title={t('左右各一份')} onChange={on => change({mirror: on || undefined})} /></label>
        </Group>
    );
};

const Swatch: React.FC<{session: SolidSession; face: Face | undefined; colour: string}> = ({session, face, colour}) => {
    const top = face?.layers?.[face.layers.length - 1];
    const picture = top && session.pictures.get(top.costume);
    return <i style={picture ? {backgroundImage: `url("${picture.url}")`, imageRendering: picture.crisp ? 'pixelated' : undefined} : {backgroundColor: face?.colour ?? colour}} />;
};

/** 正在调的贴图：叠了几张、凹凸、发光。 */
const Texture: React.FC<{session: SolidSession; part: Part; face: string; layer: Layer}> = ({session, part, face, layer}) => {
    const {sel} = session.state;
    const layers = part.faces[face]?.layers ?? [];
    const change = (patch: Partial<Layer>): void => session.commit(setLayer(session.parts, part.id, face, sel.layer, old => ({...old, ...patch})));
    const pictures = [...session.pictures.values()].map(({id, name}) => ({value: id, label: name}));
    const bump = layer.bump ?? (layer.map ? 1 : 0);
    const relief = bump === 0 ? 'off' : layer.map ? 'map' : 'auto';
    const glow = !layer.glow ? 'off' : layer.glow === 'self' ? 'self' : 'map';
    const other = pictures.find(({value}) => value !== layer.costume)?.value ?? layer.costume;
    return (
        <Group title={tm('贴图')} id="solid-skin">
            {layers.length > 1 ? <div className="se-faces">{layers.map((one, i) => (
                <div key={i} className={`se-stack${i === sel.layer ? ' is-on' : ''}`}>
                    <button type="button" onClick={() => session.set({sel: {...sel, layer: i}})}><Swatch session={session} face={{layers: [one]}} colour="#888888" /><span>{session.pictures.get(one.costume)?.name ?? t('造型已删除')}</span></button>
                    <button type="button" className="p2-layer-btn" title={t('上移一层')} disabled={i === layers.length - 1} onClick={() => {
                        const next = [...layers];
                        [next[i], next[i + 1]] = [next[i + 1], next[i]];
                        session.commit(setFaces(session.parts, part.id, [face], old => ({...old, layers: next})), {sel: {...sel, layer: i + 1}});
                    }}><LuChevronUp size={13} /></button>
                </div>
            )).reverse()}</div> : null}
            <div className="p2-field"><span className="p2-field-label">{t('凹凸')}</span>
                <Segmented value={relief} title={t('受光时看起来有起伏，外形不变')} onChange={v => change(v === 'off' ? {bump: 0, map: undefined} : v === 'auto' ? {bump: bump || 1, map: undefined} : {bump: bump || 1, map: other})}
                    options={[{value: 'off', label: t('关')}, {value: 'auto', label: t('自动'), title: t('按图的明暗算')}, {value: 'map', label: t('用图'), title: t('用一张法线贴图')}]} /></div>
            {relief === 'map' ? <div className="p2-field"><span className="p2-field-label">{t('凹凸图')}</span><Select value={layer.map ?? other} options={pictures} onChange={map => change({map})} /></div> : null}
            {relief === 'off' ? null : <SliderField label={t('强度')} value={Math.round(bump * 100)} min={1} max={400} sliderMax={300} suffix="%" onChange={n => change({bump: n / 100})} />}
            <div className="p2-field"><span className="p2-field-label">{t('发光')}</span>
                <Segmented value={glow} onChange={v => change(v === 'off' ? {glow: undefined, glowAt: undefined} : {glow: v === 'self' ? 'self' : other})}
                    options={[{value: 'off', label: t('关')}, {value: 'self', label: t('整张')}, {value: 'map', label: t('用图'), title: t('用一张只画了亮处的图')}]} /></div>
            {glow === 'map' ? <div className="p2-field"><span className="p2-field-label">{t('发光图')}</span><Select value={layer.glow ?? other} options={pictures} onChange={one => change({glow: one})} /></div> : null}
            {glow === 'off' ? null : <label className="se-line"><span>{t('天黑才亮')}</span><Switch on={layer.glowAt === 'dark'} title={t('天黑才亮')} onChange={on => change({glowAt: on ? 'dark' : undefined})} /></label>}
        </Group>
    );
};

const Surface: React.FC<{session: SolidSession; part: Part}> = ({session, part}) => {
    const {tool, sel} = session.state;
    // 坑口那一面挖掉了，看不见
    const names = Object.keys(session.scene.surfs(part.id)).filter(face => !(part.cut && face === 'bottom'));
    return (
        <Group title={tm('表面', '立体')} id="solid-faces">
            {part.kind === 'mesh' || part.kind === 'voxel' || part.kind === 'card' ? null : <ColourField value={part.colour} onChange={colour => session.change(old => ({...old, colour: colour.slice(0, 7)}))} />}
            {part.kind === 'voxel' ? <div className="se-palette">{(part.palette ?? []).slice(0, 96).map(colour => (
                <button key={colour} type="button" style={{background: colour}} title={colour} aria-label={colour} className={colour === session.state.colour ? 'is-on' : ''} onClick={() => session.set({colour})} />))}</div> : (
                <div className="se-faces">{names.map(face => (
                    <button key={face} type="button" data-face={face} className={sel.face === face && tool === 'skin' ? 'is-on' : ''} onClick={() => {
                        session.setTool('skin');
                        session.select({ids: [part.id], face, flip: sel.flip, layer: Math.max(0, (part.faces[face]?.layers?.length ?? 1) - 1)});
                    }}>
                        <Swatch session={session} face={part.faces[face]} colour={part.colour} /><span>{faceName(part, face)}</span>
                        <small>{(part.faces[face]?.layers ?? []).map(({costume}) => session.pictures.get(costume)?.name ?? '').filter(Boolean).join(t('、'))}</small>
                    </button>
                ))}</div>
            )}
        </Group>
    );
};

const Whole: React.FC<{session: SolidSession; targetId: string; costumeId: string; readOnly: boolean}> = ({session, targetId, costumeId, readOnly}) => {
    const [count, setCount] = useState(() => countFootprints(targetId, costumeId));
    const {parts} = session;
    if (parts.length === 0) {
        return null;
    }
    return (
        <Group title={tm('占地碰撞')} id="solid-foot">
            <div className="se-buttons">
                <button type="button" className="p2-text-button" disabled={readOnly} title={t('按站在地上的部分生成这张造型的碰撞体')} onClick={() => setCount(makeFootprints(targetId, costumeId, parts, session.still.polys))}>{count ? t('按底部重新生成') : t('按底部生成')}</button>
                {count ? <button type="button" className="p2-text-button" onClick={() => openRigPage('builtin.collision')}>{t('在「碰撞」中查看（{n}）', {n: count})}</button> : null}
            </div>
        </Group>
    );
};

const Several: React.FC<{session: SolidSession; ids: string[]}> = ({session, ids}) => {
    const own = session.parts.filter(({id}) => ids.includes(id));
    return (
        <Group title={tm('一起修改')} id="solid-many">
            <ColourField value={own[0].colour} mixed={own.some(({colour}) => colour !== own[0].colour)} onChange={colour => session.change(part => ({...part, colour: colour.slice(0, 7)}))} />
            <label className="se-line"><span>{t('左右各一份')}</span><Switch on={own.every(({mirror}) => mirror)} title={t('左右各一份')} onChange={on => session.change(part => ({...part, mirror: on || undefined}))} /></label>
            <div className="se-buttons">
                <button type="button" className="p2-text-button" onClick={() => session.change(part => ({...part, at: [0, part.at[1], part.at[2]]}))}>{t('摆到正中')}</button>
                <button type="button" className="p2-text-button" onClick={() => session.commit(remove(session.parts, ids), {sel: NONE})}>{t('删除')}</button>
            </div>
        </Group>
    );
};

export const Inspector: React.FC<{session: SolidSession; targetId: string; costumeId: string; pin: React.ReactNode; readOnly: boolean}> = ({session, targetId, costumeId, pin, readOnly}) => {
    const {state: {sel, tool}, part, layer} = session;
    return (
        <div className="p2-dock p2-costume-dock">
            <div className="p2-inspector-heading"><span>{part ? part.name : sel.ids.length > 1 ? t('{n} 个形体', {n: sel.ids.length}) : t('属性栏')}</span>{pin}</div>
            <div className="p2-dock-props"><div className={`p2-design${readOnly ? ' se-locked' : ''}`}>
                {part ? <>
                    {tool === 'skin' && sel.face && layer ? <Texture session={session} part={part} face={sel.face} layer={layer} /> : null}
                    <Form session={session} part={part} />
                    <Surface session={session} part={part} />
                </> : sel.ids.length > 1 ? <Several session={session} ids={sel.ids} /> : <>
                    <Whole session={session} targetId={targetId} costumeId={costumeId} readOnly={readOnly} />
                    <div className="p2-hint">{t('选中一个形体后可在此调整')}</div>
                </>}
            </div></div>
        </div>
    );
};
