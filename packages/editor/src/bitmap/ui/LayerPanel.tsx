import React, {useEffect, useRef, useState} from 'react';
import {
    LuChevronDown, LuChevronRight, LuCircleDashed, LuContrast, LuCornerLeftDown, LuEye, LuEyeOff, LuFolder, LuFolderPlus, LuLock,
    LuPlus, LuSparkles, LuSquareStack, LuTrash2, LuType
} from 'react-icons/lu';
import {BLENDS} from '../model/blend';
import {parseHex, toHex} from '../model/colour';
import {Layer, flattenDoc, findLayer, patchLayer} from '../model/doc';
import {Effect} from '../model/effects';
import {BitmapSession, defaultWork, isPaint} from './session';
import {AdjustEditor, ADJUST_NAMES} from './FilterPanel';
import {Btn, Pop, useSession} from './use';
import {canPaste, pasteCopied} from './clipboard';
import {t} from '@/i18n';
import {Segmented, Select, SliderField} from '@/paint2/ui/bits';
import {Switch} from '@/paint2/ui/kit';
import {Scrub} from '@/paint2/ui/Scrub';
import {ColourSwatch} from '@/ui/ColourPicker';
import ContextMenu, {ContextMenuItem, ContextMenuState} from '@/ui/ContextMenu';
import NameDialog from '@/ui/NameDialog';

const Thumb: React.FC<{session: BitmapSession; layer: Layer; mask?: boolean}> = ({session, layer, mask}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const art = mask ? layer.mask : isPaint(layer) ? layer.surface : layer;
    useEffect(() => {
        // 边画边刷缩略图会拖慢下笔，停一下再画。
        const timer = window.setTimeout(() => {
            const {doc} = session.state;
            const canvas = ref.current;
            if (!canvas) {
                return;
            }
            const full = document.createElement('canvas');
            const box = session.frame;
            full.width = box.width;
            full.height = box.height;
            const pixels = mask ? (layer.mask as NonNullable<Layer['mask']>).read(box) :
                flattenDoc({...doc, layers: [{...layer, visible: true, clip: false, opacity: 1, effects: undefined} as Layer]}, box);
            full.getContext('2d')?.putImageData(new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, box.width, box.height), 0, 0);
            canvas.width = canvas.height = 72;
            const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
            ctx.imageSmoothingEnabled = !doc.pixel;
            if (mask) {
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, 72, 72);
            }
            const k = Math.min(72 / box.width, 72 / box.height);
            ctx.drawImage(full, (72 - (box.width * k)) / 2, (72 - (box.height * k)) / 2, box.width * k, box.height * k);
        }, 180);
        return () => window.clearTimeout(timer);
    }, [session, art, mask, session.art, layer.mask, layer.maskOff]);
    return <canvas ref={ref} className={`be-thumb${mask ? ' is-mask' : ''}`} aria-hidden="true" />;
};

/** 复制的图层效果。 */
let copiedEffects: readonly Effect[] | null = null;

const Effects: React.FC<{session: BitmapSession; layer: Layer}> = ({session, layer}) => {
    const {doc} = useSession(session);
    const list = layer.effects ?? [];
    const unit = Math.max(1, Math.round(Math.min(doc.width, doc.height) / 100));
    const blank: Record<Effect['type'], Effect> = {
        outline: {type: 'outline', colour: [0, 0, 0], opacity: 1, size: doc.pixel ? 1 : unit, side: 'outside', smooth: !doc.pixel},
        shadow: {type: 'shadow', colour: [0, 0, 0], opacity: 0.5, dx: unit, dy: unit, blur: doc.pixel ? 0 : unit * 2},
        glow: {type: 'glow', colour: [255, 220, 120], opacity: 0.8, size: unit * 2},
        inner: {type: 'inner', colour: [0, 0, 0], opacity: 0.5, dx: unit, dy: unit, blur: doc.pixel ? 0 : unit * 2},
        overlay: {type: 'overlay', colour: [255, 255, 255], opacity: 1},
        gradient: {type: 'gradient', colour: [255, 226, 120], to: [240, 96, 60], opacity: 1, angle: 90},
        bevel: {type: 'bevel', colour: [255, 255, 255], shade: [0, 0, 0], opacity: 0.6, size: doc.pixel ? 1 : unit, angle: -120, smooth: !doc.pixel}
    };
    const set = (type: Effect['type'], effect: Effect | null): void => {
        const rest = list.filter(e => e.type !== type);
        const effects = effect ? [...rest, effect] : rest;
        session.slideLayer(layer.id, {effects: effects.length ? effects : undefined});
    };
    const names: Record<Effect['type'], string> = {outline: t('描边'), shadow: t('投影'), glow: t('外发光'), inner: t('内阴影'), overlay: t('颜色叠加'),
        gradient: t('渐变叠加'), bevel: t('斜面')};
    const colour = (e: Effect): React.ReactNode => (
        <div className="p2-field"><span className="p2-field-label">{e.type === 'gradient' ? t('起点') : e.type === 'bevel' ? t('亮面') : t('颜色')}</span>
            <ColourSwatch value={toHex(...e.colour as [number, number, number])} showHex onChange={c => set(e.type, {...e, colour: parseHex(c)})} />
        </div>
    );
    const other = (label: string, value: readonly number[], onChange: (c: string) => void): React.ReactNode => (
        <div className="p2-field"><span className="p2-field-label">{label}</span>
            <ColourSwatch value={toHex(...value as [number, number, number])} showHex onChange={onChange} /></div>
    );
    return <>{(['outline', 'shadow', 'glow', 'gradient', 'bevel', 'inner', 'overlay'] as const).map(type => {
        const e = list.find(x => x.type === type);
        return (
            <div key={type} className="be-effect">
                <label className="be-line"><b>{names[type]}</b><Switch on={Boolean(e)} title={names[type]} onChange={on => set(type, on ? blank[type] : null)} /></label>
                {e ? <>
                    {colour(e)}
                    {e.type === 'gradient' ? other(t('终点'), e.to, c => set(type, {...e, to: parseHex(c)})) : null}
                    {e.type === 'bevel' ? other(t('暗面'), e.shade, c => set(type, {...e, shade: parseHex(c)})) : null}
                    <SliderField label={t('不透明度')} value={Math.round(e.opacity * 100)} min={1} max={100} suffix="%"
                        onChange={n => set(type, {...e, opacity: n / 100})} />
                    {e.type === 'outline' ? <>
                        <SliderField label={t('粗细')} value={e.size} min={1} max={doc.pixel ? 8 : 60} onChange={size => set(type, {...e, size})} />
                        <Segmented value={e.side} onChange={side => set(type, {...e, side})}
                            options={[{value: 'outside', label: t('外侧')}, {value: 'inside', label: t('内侧')}]} />
                        {doc.pixel ? <label className="be-line"><span>{t('包住拐角')}</span><Switch on={Boolean(e.corners)} title={t('包住拐角')}
                            onChange={corners => set(type, {...e, corners})} /></label> : null}
                    </> : null}
                    {e.type === 'bevel' ? <SliderField label={t('粗细')} value={e.size} min={1} max={doc.pixel ? 8 : 60} onChange={size => set(type, {...e, size})} /> : null}
                    {e.type === 'gradient' || e.type === 'bevel' ? <SliderField label={e.type === 'bevel' ? t('光的方向') : t('角度')} value={e.angle} min={-180} max={180} suffix="°"
                        onChange={angle => set(type, {...e, angle})} /> : null}
                    {e.type === 'glow' ? <SliderField label={t('大小')} value={e.size} min={1} max={doc.pixel ? 16 : 120}
                        onChange={size => set(type, {...e, size})} /> : null}
                    {e.type === 'shadow' || e.type === 'inner' ? <>
                        <SliderField label="X" value={e.dx} min={-100} max={100} onChange={dx => set(type, {...e, dx})} />
                        <SliderField label="Y" value={e.dy} min={-100} max={100} onChange={dy => set(type, {...e, dy})} />
                        <SliderField label={t('模糊')} value={e.blur} min={0} max={100} onChange={blur => set(type, {...e, blur})} />
                    </> : null}
                </> : null}
            </div>
        );
    })}</>;
};

const LayerPanel: React.FC<{session: BitmapSession}> = ({session}) => {
    const {doc, onMask, picked} = useSession(session);
    const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [naming, setNaming] = useState<Layer | null>(null);
    const [dragging, setDragging] = useState<string | null>(null);
    const [drop, setDrop] = useState<{id: string; where: 'above' | 'below' | 'inside'} | null>(null);
    const active = findLayer(doc.layers, doc.active);

    const manyOf = (count: number, layer: Layer): ContextMenuItem[] => [
        {label: t('创建副本'), hint: 'Ctrl+J', onClick: () => session.duplicate(layer.id)},
        {label: t('合并 {n} 个图层', {n: count}), hint: 'Ctrl+E', onClick: () => session.mergeDown(layer.id)},
        {label: t('编组'), hint: 'Ctrl+G', onClick: () => session.group(layer.id)},
        ...(copiedEffects ? [{label: t('粘贴图层效果'), onClick: () => session.patchAll(layer.id, {effects: copiedEffects ?? undefined})}] : []),
        {label: layer.visible ? t('隐藏') : t('显示'), border: true, onClick: () => session.patchAll(layer.id, {visible: !layer.visible})},
        {label: layer.locked ? t('解锁') : t('锁定'), onClick: () => session.patchAll(layer.id, {locked: !layer.locked})},
        {label: t('删除'), dangerous: true, border: true, hint: 'Delete', onClick: () => session.remove(layer.id)}
    ];
    const itemsOf = (layer: Layer): ContextMenuItem[] => (session.reachOf(layer.id).length > 1 ? manyOf(session.reachOf(layer.id).length, layer) : [
        {label: t('新建图层'), hint: 'Ctrl+Shift+N', onClick: () => session.addLayer()},
        {label: t('重命名…'), onClick: () => setNaming(layer)},
        {label: t('创建副本'), hint: 'Ctrl+J', onClick: () => session.duplicate(layer.id)},
        {label: layer.kind === 'group' ? t('合并组') : t('向下合并'), hint: 'Ctrl+E', onClick: () => session.mergeDown(layer.id)},
        {label: t('盖印可见图层'), onClick: () => session.stampVisible()},
        {label: t('编组'), hint: 'Ctrl+G', border: true, onClick: () => session.group(layer.id)},
        ...(layer.kind === 'group' ? [{label: t('取消编组'), onClick: () => session.ungroup(layer.id)}] : []),
        ...(isPaint(layer) ? [{
            label: layer.reference ? t('取消参考图层') : t('设为参考图层'), hint: t('填充看它'), onClick: () => session.setReference(layer.id)
        }] : []),
        ...(layer.effects?.length ? [{label: t('复制图层效果'), onClick: () => {
            copiedEffects = layer.effects ?? null;
        }}] : []),
        ...(copiedEffects && layer.kind !== 'adjust' ? [{label: t('粘贴图层效果'), onClick: () => session.patch(layer.id, {effects: copiedEffects ?? undefined})}] : []),
        {label: t('载入选区'), border: true, onClick: () => session.selectLayer(layer.id)},
        ...(layer.mask ? [
            {label: layer.maskOff ? t('启用蒙版') : t('停用蒙版'), onClick: () => session.patch(layer.id, {maskOff: !layer.maskOff})},
            ...(isPaint(layer) ? [{label: t('应用蒙版'), onClick: () => session.removeMask(layer.id, true)}] : []),
            {label: t('删除蒙版'), onClick: () => session.removeMask(layer.id, false)}
        ] : [{label: t('添加蒙版'), onClick: () => session.addMask(layer.id)}]),
        {label: layer.locked ? t('解锁') : t('锁定'), onClick: () => session.patch(layer.id, {locked: !layer.locked})},
        {label: t('删除'), dangerous: true, border: true, hint: 'Delete', onClick: () => session.remove(layer.id)}
    ]);

    const blendName = (layer: Layer): string => t(BLENDS.flat().find(b => b.id === layer.blend)?.name ?? '');
    const noteOf = (layer: Layer): string => [
        isPaint(layer) && layer.reference ? t('参考') : '', layer.blend === 'normal' ? '' : blendName(layer),
        layer.opacity < 1 ? `${Math.round(layer.opacity * 100)}%` : ''
    ].filter(Boolean).join(' · ');

    const row = (layer: Layer, depth: number): React.ReactNode => {
        const on = layer.id === doc.active;
        const also = picked.includes(layer.id);
        const note = noteOf(layer);
        return (
            <React.Fragment key={layer.id}>
                <div className={`be-layer${on ? ' is-on' : also ? ' is-also' : ''}${layer.clip ? ' is-clip' : ''}${layer.visible ? '' : ' is-off'}${
                    drop?.id === layer.id ? ` is-${drop.where}` : ''}`}
                    style={{paddingLeft: 6 + (depth * 14)}} draggable role="treeitem" aria-selected={on || also} tabIndex={-1}
                    onClick={e => session.activate(layer.id, false, e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'more' : 'only')} onDoubleClick={() => setNaming(layer)}
                    onContextMenu={e => {
                        e.preventDefault();
                        if (!on && !also) session.activate(layer.id);
                        setMenu({x: e.clientX, y: e.clientY, items: itemsOf(layer)});
                    }}
                    onDragStart={() => setDragging(layer.id)} onDragEnd={() => {
                        setDragging(null);
                        setDrop(null);
                    }}
                    onDragOver={e => {
                        if (!dragging || dragging === layer.id) {
                            return;
                        }
                        e.preventDefault();
                        const box = e.currentTarget.getBoundingClientRect();
                        const y = (e.clientY - box.top) / box.height;
                        const where = layer.kind === 'group' && y > 0.3 && y < 0.7 ? 'inside' : y < 0.5 ? 'above' : 'below';
                        if (drop?.id !== layer.id || drop.where !== where) {
                            setDrop({id: layer.id, where});
                        }
                    }}
                    onDrop={() => {
                        if (dragging && drop) {
                            session.move(dragging, drop.id, drop.where);
                        }
                        setDragging(null);
                        setDrop(null);
                    }}>
                    <Btn title={layer.visible ? t('隐藏') : t('显示')} onClick={e => {
                        e.stopPropagation();
                        session.patchAll(layer.id, {visible: !layer.visible});
                    }}>{layer.visible ? <LuEye /> : <LuEyeOff />}</Btn>
                    {layer.kind === 'group' ? <Btn title={closed.has(layer.id) ? t('展开') : t('收起')} onClick={e => {
                        e.stopPropagation();
                        setClosed(was => new Set(was.has(layer.id) ? [...was].filter(id => id !== layer.id) : [...was, layer.id]));
                    }}>{closed.has(layer.id) ? <LuChevronRight /> : <LuChevronDown />}</Btn> : null}
                    {layer.kind === 'adjust' ? <span className="be-thumb is-icon"><LuContrast /></span> :
                        layer.kind === 'group' ? <span className="be-thumb is-icon"><LuFolder /></span> :
                            <Thumb session={session} layer={layer} />}
                    {layer.mask ? <button type="button" title={t('蒙版：用画笔遮住，用橡皮露出')}
                        className={`be-mask${on && onMask ? ' is-on' : ''}${layer.maskOff ? ' is-off' : ''}`} onClick={e => {
                            e.stopPropagation();
                            session.activate(layer.id, true);
                        }}><Thumb session={session} layer={layer} mask /></button> : null}
                    <span className="be-layer-name"><em>{isPaint(layer) && layer.text ? <LuType size={12} /> : null}{layer.name}</em>
                        {note ? <small>{note}</small> : null}</span>
                    {layer.locked ? <LuLock size={13} /> : null}
                </div>
                {layer.kind === 'group' && !closed.has(layer.id) ? layer.children.map(c => row(c, depth + 1)) : null}
            </React.Fragment>
        );
    };

    return (
        <div className="be-layers">
            {active ? <div className="be-lopt">
                {active.kind === 'adjust' ? null : <Select value={active.blend} onChange={blend => session.patchAll(active.id, {blend})}
                    options={BLENDS.flat().map(b => ({value: b.id, label: t(b.name)}))} />}
                <Scrub label={t('不透明度')} value={Math.round(active.opacity * 100)} min={0} max={100} suffix="%"
                    onChange={n => session.patchAll(active.id, {opacity: n / 100}, true)} />
            </div> : null}
            {active?.kind === 'adjust' ? <div className="be-adjust"><AdjustEditor session={session} adjust={active.adjust}
                onChange={adjust => session.slide(patchLayer(session.state.doc, active.id, {adjust}))} /></div> : null}
            <div className="be-list" role="tree" aria-label={t('图层')} aria-multiselectable="true" onContextMenu={e => {
                if (e.target !== e.currentTarget) return;
                e.preventDefault();
                setMenu({x: e.clientX, y: e.clientY, items: [
                    {label: t('新建图层'), hint: 'Ctrl+Shift+N', onClick: () => session.addLayer()},
                    {label: t('粘贴'), hint: 'Ctrl+V', disabled: !canPaste(), onClick: () => pasteCopied(session)},
                    {label: t('盖印可见图层'), onClick: () => session.stampVisible()},
                    {label: t('选中所有图层'), border: true, onClick: () => {
                        session.activate(doc.layers[0].id);
                        session.activate(doc.layers[doc.layers.length - 1].id, false, 'range');
                    }}
                ]});
            }}>{doc.layers.map(layer => row(layer, 0))}</div>
            <div className="be-lfoot">
                {active ? <div className="be-lbtns">
                    <Btn title={t('剪贴到下一层')} on={active.clip} onClick={() => session.patch(active.id, {clip: !active.clip})}><LuCornerLeftDown /></Btn>
                    {isPaint(active) ? <Btn title={t('锁定透明：只能画在已有像素上')} on={active.keepAlpha}
                        onClick={() => session.patch(active.id, {keepAlpha: !active.keepAlpha})}><LuSquareStack /></Btn> : null}
                    <Btn title={active.mask ? t('编辑蒙版') : t('添加蒙版')} on={Boolean(active.mask) && onMask}
                        onClick={() => (active.mask ? session.activate(active.id, !onMask) : session.addMask(active.id))}><LuCircleDashed /></Btn>
                    {active.kind === 'adjust' ? null : <Pop title={t('图层效果')} width={270} label={<LuSparkles />}
                        className={`p2-tool${active.effects?.length ? ' is-on' : ''}`}>{() => <Effects session={session} layer={active} />}</Pop>}
                    <Btn title={active.locked ? t('解锁图层') : t('锁定图层')} on={active.locked}
                        onClick={() => session.patchAll(active.id, {locked: !active.locked})}><LuLock /></Btn>
                </div> : null}
                <div className="be-lbtns">
                    <button type="button" className="be-new" title={`${t('新建图层')}  Ctrl + Shift + N`} onClick={() => session.addLayer()}><LuPlus />{t('新建图层')}</button>
                    <Pop title={t('新建调整图层')} className="p2-tool" width={180} label={<LuContrast />}>{close => <>
                        {ADJUST_NAMES().map(a => <button key={a.type} type="button" className="be-wide" onClick={() => {
                            session.addAdjust(defaultWork(a.type, '#000000') as Parameters<typeof session.addAdjust>[0], a.name);
                            close();
                        }}>{a.name}</button>)}
                    </>}</Pop>
                    <Btn title={t('编组')} onClick={() => active && session.group(active.id)}><LuFolderPlus /></Btn>
                    <Btn title={`${t('删除图层')}  Delete`} onClick={() => active && session.remove(active.id)}><LuTrash2 /></Btn>
                </div>
            </div>
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
            {naming ? <NameDialog title={t('图层名字')} initial={naming.name} onCancel={() => setNaming(null)} onOk={name => {
                session.patch(naming.id, {name});
                setNaming(null);
            }} /> : null}
        </div>
    );
};

export default LayerPanel;
