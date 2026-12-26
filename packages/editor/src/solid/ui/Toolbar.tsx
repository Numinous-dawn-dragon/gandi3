import React, {useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {
    LuBlocks, LuBox, LuBoxes, LuCircle, LuCone, LuCylinder, LuEraser, LuFlipHorizontal2, LuImage, LuLayers, LuLightbulb, LuMagnet, LuMaximize, LuPaintBucket, LuPaintbrush, LuPenTool,
    LuMove, LuPipette, LuPyramid, LuRotate3D, LuScaling, LuTheater, LuRedo2, LuRotateCw, LuTriangleRight, LuUndo2, LuX
} from 'react-icons/lu';
import {firstLayer, setFaces, setLayer} from '../model/edit';
import {Layer, Part, V3, add, boxOf} from '../model/geometry';
import {onStage, setOnStage, watchOnStage} from '../io/stage';
import {CubeKit, CubeTool, Grip, SolidSession, Tool, isShapeTool} from './session';
import {t, tm} from '@/i18n';
import {Segmented} from '@/paint2/ui/bits';
import {Scrub} from '@/paint2/ui/Scrub';
import {CurrentColour} from '@/paint2/ui/Tools';
import {comboFor, readable} from '@/ui/keymap';
import {uiScale} from '@/ui/uiScale';

const HollowIcon = (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <ellipse cx="12" cy="6" rx="9" ry="3.6" /><ellipse cx="12" cy="6" rx="4.6" ry="1.5" /><path d="M3 6v12c0 2 4 3.6 9 3.6s9-1.6 9-3.6V6" /><path d="M7.4 11v4.6M16.6 11v4.6" strokeDasharray="1.6 2.4" />
    </svg>
);
const PullIcon = (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 15l8 4 8-4M4 15l8-4 8 4M12 11V3M9 6l3-3 3 3" />
    </svg>
);
/** 墙上开了一扇门。 */
const HoleIcon = (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
        <rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M9 20v-8.5a3 3 0 0 1 6 0V20" />
    </svg>
);
export const GRIPS: Record<Grip, {name: string; icon: React.ReactNode}> = {
    move: {name: tm('移动'), icon: <LuMove />}, turn: {name: tm('旋转'), icon: <LuRotate3D />}, size: {name: tm('改大小'), icon: <LuScaling />}
};
export const TOOLS: Record<Tool, {name: string; icon: React.ReactNode}> = {
    select: {name: tm('选择'), icon: <LuMove />},
    box: {name: tm('方块', '立体'), icon: <LuBox />}, cylinder: {name: tm('圆柱'), icon: <LuCylinder />}, prism: {name: tm('屋顶'), icon: <LuPyramid />},
    wedge: {name: tm('斜坡', '立体'), icon: <LuTriangleRight />}, cone: {name: tm('圆锥'), icon: <LuCone />}, sphere: {name: tm('球', '立体'), icon: <LuCircle />},
    outline: {name: tm('画轮廓'), icon: <LuPenTool />}, voxel: {name: tm('搭方块'), icon: <LuBlocks />},
    hollow: {name: tm('掏空'), icon: HollowIcon}, hole: {name: tm('开洞'), icon: HoleIcon}, skin: {name: tm('贴图'), icon: <LuImage />}, fill: {name: tm('填色'), icon: <LuPaintBucket />}
};
const GROUPS: Tool[][] = [['box', 'cylinder', 'prism', 'wedge', 'cone', 'sphere', 'outline', 'voxel'], ['hole', 'hollow'], ['skin', 'fill']];

export const keyOf = (id: string): string => comboFor(`paint.solid.${id}`);
export const withKey = (name: string, id: string): string => {
    const key = keyOf(id);
    return key ? `${name}  ${readable(key)}` : name;
};
const Button: React.FC<{title: string; on?: boolean; toggle?: boolean; disabled?: boolean; onClick: () => void; onDoubleClick?: () => void; children: React.ReactNode; id?: string}> = ({title, on, toggle, disabled, onClick, onDoubleClick, children, id}) => (
    <button type="button" className={`p2-tool${toggle ? ' p2-toggle' : ''}${on ? ' is-on' : ''}`} aria-pressed={on} title={title} aria-label={title.split('  ')[0]} disabled={disabled} data-tool={id} onClick={onClick} onDoubleClick={onDoubleClick}>{children}</button>
);

const CUBES: Record<CubeTool, {name: string; icon: React.ReactNode}> = {
    add: {name: tm('放置'), icon: <LuBlocks />}, erase: {name: tm('擦除'), icon: <LuEraser />}, paint: {name: tm('涂色'), icon: <LuPaintbrush />},
    pull: {name: tm('推拉：把一片面拉高或推低'), icon: PullIcon}, fill: {name: tm('填色'), icon: <LuPaintBucket />}, pick: {name: tm('吸色，其他工具按住 Alt 也行'), icon: <LuPipette />}
};
const CubeBar: React.FC<{session: SolidSession}> = ({session}) => {
    const {cubes: kit} = session.state;
    const set = (patch: Partial<CubeKit>): void => session.set({cubes: {...kit, ...patch}});
    const draws = kit.tool === 'add' || kit.tool === 'erase' || kit.tool === 'paint';
    return (
        <div className="p2-nodebar se-bar">
            {(Object.keys(CUBES) as CubeTool[]).map(id => <Button key={id} id={`cube-${id}`} title={t(CUBES[id].name)} on={kit.tool === id} onClick={() => set({tool: id})}>{CUBES[id].icon}</Button>)}
            <div className="p2-sep" />
            {draws ? <Segmented value={kit.tool === 'paint' && kit.form === 'box' ? 'rect' : kit.form} onChange={form => set({form})} options={([
                {value: 'dot', label: t('画笔', {_: '方块'}), title: t('一格一格画')}, {value: 'line', label: t('直线'), title: t('拖出一条直线')}, {value: 'rect', label: t('矩形'), title: t('拖出一个矩形')},
                {value: 'disc', label: t('圆形'), title: t('从中心拖出一个圆')}, {value: 'box', label: t('方体'), title: t('拖出底面，松手后上下移动定高度')}
            ] as Array<{value: CubeKit['form']; label: string; title: string}>).filter(({value}) => value !== 'box' || kit.tool !== 'paint')} /> : null}
            {draws && (kit.form === 'dot' || kit.form === 'line') ? <Scrub label={t('粗细')} value={kit.width} min={1} max={16} onChange={n => set({width: Math.round(n)})} /> : null}
            {kit.tool === 'pull' ? <Segmented value={kit.whole ? 'whole' : 'colour'} onChange={v => set({whole: v === 'whole'})} options={[
                {value: 'colour', label: t('同色'), title: t('只推拉颜色相同的部分')}, {value: 'whole', label: t('整面'), title: t('推拉整个面，不分颜色')}
            ]} /> : null}
            {kit.tool === 'fill' ? <Segmented value={kit.everywhere ? 'all' : 'near'} onChange={v => set({everywhere: v === 'all'})} options={[
                {value: 'near', label: t('相连'), title: t('只填连在一起的')}, {value: 'all', label: t('全部'), title: t('填模型里所有同色的方块')}
            ]} /> : null}
            {session.part?.kind === 'voxel' ? null : <Scrub label={t('一格')} value={kit.cell} min={1} max={32} title={t('新搭的模型一格多大')} onChange={n => set({cell: Math.round(n)})} />}
        </div>
    );
};

/** 一行放得下工具条和撤销条要多宽，不够就把按钮收紧；还不够时撤销条折到第二行，视角方块跟着往下让。 */
const ROOMY = 860;
const useLane = (): {lane: React.RefObject<HTMLDivElement>; hud: React.RefObject<HTMLDivElement>; tight: boolean} => {
    const [lane, hud] = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
    const [tight, setTight] = useState(false);
    useLayoutEffect(() => {
        const [el, corner] = [lane.current as HTMLDivElement, hud.current as HTMLDivElement];
        const watch = new ResizeObserver(() => {
            setTight(el.clientWidth / uiScale() < ROOMY);
            el.closest<HTMLElement>('.se')?.style.setProperty('--se-hud-b', `${el.offsetTop + corner.offsetTop + corner.offsetHeight}px`);
        });
        watch.observe(el);
        return () => watch.disconnect();
    }, []);
    return {lane, hud, tight};
};

/** 灯放在模型的左前上方。 */
const lampFor = (session: SolidSession): V3 => {
    const box = boxOf(session.scene.polys);
    if (!box) {
        return [-40, -60, 60];
    }
    const reach = Math.max(24, (box.max[0] - box.min[0]) * 0.35);
    return add(add(box.min, box.max).map(n => n / 2) as V3, [-reach, box.min[1] - ((box.min[1] + box.max[1]) / 2) - reach, reach]);
};

const LayerBar: React.FC<{session: SolidSession; layer: Layer}> = ({session, layer}) => {
    const {state: {sel, lamp}, part, scene} = session;
    const picture = session.pictures.get(layer.costume);
    const face = sel.face ?? '';
    const surf = part && scene.surfs(part.id)[face];
    if (!part || !picture || !surf) {
        return null;
    }
    const change = (patch: (old: Layer) => Layer): void => session.commit(setLayer(session.parts, part.id, face, sel.layer, patch));
    const [fx, fy] = [surf.W / picture.width, surf.H / picture.height];
    const filled = Math.abs(Math.abs(layer.sx) - fx) < 0.01 && Math.abs(Math.abs(layer.sy) - fy) < 0.01;
    const lay = (how: 'one' | 'tile' | 'fill'): void => change(old => {
        if (how === 'tile') {
            return {...old, repeat: true};
        }
        const {repeat: _repeat, ...rest} = old;
        if (how === 'fill') {
            return {...rest, x: 0, y: 0, r: 0, sx: fx, sy: fy};
        }
        const fresh = firstLayer({...picture, cover: 0, width: picture.width * 1000, height: picture.height * 1000}, surf, surf.W / 2, surf.H / 2);
        return {...rest, x: 0, y: 0, sx: Math.min(1, fresh.sx * 1000), sy: Math.min(1, fresh.sy * 1000)};
    });
    return (
        <div className="p2-nodebar se-bar">
            {surf.mapped ? null : <>
                <Segmented value={layer.repeat ? 'tile' : filled ? 'fill' : 'one'} onChange={lay}
                    options={[{value: 'one', label: t('贴一张')}, {value: 'tile', label: t('平铺')}, {value: 'fill', label: t('撑满')}]} />
                <Button title={t('左右翻转')} onClick={() => change(old => ({...old, sx: -old.sx}))}><LuFlipHorizontal2 /></Button>
                <Button title={t('转 90°')} onClick={() => change(old => ({...old, r: (old.r + 90) % 360}))}><LuRotateCw /></Button>
                <button type="button" className="p2-text-button" title={t('把这张图按同样的疏密铺到所有面')}
                    onClick={() => session.commit(setFaces(session.parts, part.id, Object.keys(scene.surfs(part.id)), old => ({...old, layers: [{...layer, x: 0, y: 0, repeat: true, base: true}]})), {sel: {...sel, layer: 0}})}>
                    <LuLayers size={13} />{t('用到整个形体')}</button>
            </>}
            <Button id="lamp" toggle title={t('试光：放一盏能拖的灯，看凹凸和发光')} on={lamp !== null} onClick={() => session.set({lamp: lamp ? null : lampFor(session)})}><LuLightbulb /></Button>
            <Button title={t('去掉贴图')} onClick={() => session.commit(setFaces(session.parts, part.id, [face], old => ({...old, layers: old.layers?.filter((_, i) => i !== sel.layer)})), {sel: {...sel, layer: Math.max(0, sel.layer - 1)}})}><LuX /></Button>
        </div>
    );
};

export const Toolbar: React.FC<{session: SolidSession; readOnly: boolean; undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean}> = ({session, readOnly, undo, redo, canUndo, canRedo}) => {
    const {state: {tool, again, grip, hole, colour, mirror, snap, sel}, layer} = session;
    const {lane, hud, tight} = useLane();
    const staged = useSyncExternalStore(watchOnStage, onStage);
    const paint = (next: string): void => {
        session.set({colour: next});
        // 选着形体时改的就是它
        if (sel.ids.length > 0 && tool === 'select') {
            session.change(part => ({...part, colour: next}));
        }
    };
    return (
        <div ref={lane} className={`p2-lane${tight ? ' is-tight' : ''}`}>
            <div className="p2-toolbar">
                {readOnly ? null : <div className="p2-tools" role="toolbar">
                    {(Object.keys(GRIPS) as Grip[]).map(id => <Button key={id} id={`grip-${id}`} title={withKey(t(GRIPS[id].name), id)} on={tool === 'select' && grip === id}
                        onClick={() => {
                            session.setTool('select');
                            session.set({grip: id});
                        }}>{GRIPS[id].icon}</Button>)}
                    {GROUPS.map((group, i) => <React.Fragment key={i}>
                        <div className="p2-sep" />
                        {group.map(id => {
                            const repeats = isShapeTool(id) || id === 'hollow';
                            const name = t(TOOLS[id].name);
                            return <Button key={id} id={id} title={withKey(repeats ? t('{tool}，双击连续画', {tool: name}) : name, id)} on={tool === id}
                                onClick={() => session.setTool(id)} onDoubleClick={repeats ? () => session.setTool(id, true) : undefined}>
                                {TOOLS[id].icon}{again && tool === id ? <i className="se-again" /> : null}</Button>;
                        })}
                    </React.Fragment>)}
                    <CurrentColour value={colour} onChange={paint} />
                    <div className="p2-sep" />
                    <Button toggle title={withKey(t('左右对称：画一边，另一边跟着有'), 'mirror')} on={mirror} onClick={() => session.set({mirror: !mirror})}><LuFlipHorizontal2 /></Button>
                    <Button toggle title={t('吸附：正中、边、角和格子（按住 Alt 临时关闭）')} on={snap} onClick={() => session.set({snap: !snap})}><LuMagnet /></Button>
                </div>}
                {readOnly ? null : tool === 'voxel' ? <CubeBar session={session} /> : tool === 'hole' ? <div className="p2-nodebar se-bar"><Segmented value={hole} onChange={next => session.set({hole: next})} options={[{value: 'box', label: t('方的')}, {value: 'cylinder', label: t('圆的')}]} /></div> : tool === 'skin' && layer ? <LayerBar session={session} layer={layer} /> : null}
            </div>
            <div ref={hud} className="p2-hud">
                <div className="p2-zoom">
                    <button type="button" title={t('撤销  Ctrl+Z')} disabled={!canUndo} onClick={undo}><LuUndo2 size={17} /></button>
                    <button type="button" title={t('重做  Ctrl+Shift+Z')} disabled={!canRedo} onClick={redo}><LuRedo2 size={17} /></button>
                    <div className="p2-sep" />
                    <button type="button" data-on-stage="" className={staged ? 'is-on' : ''} aria-pressed={staged} title={t('在舞台上斜着看')} onClick={() => setOnStage(!staged)}><LuTheater size={16} /></button>
                    <button type="button" title={withKey(t('适应内容'), 'fit')} onClick={() => session.fit()}><LuMaximize size={16} /></button>
                </div>
            </div>
        </div>
    );
};

export const iconOf = ({kind, cut, wall}: Part): React.ReactNode => (cut ? (wall === undefined ? HoleIcon : HollowIcon) : kind === 'mesh' ? <LuBoxes /> : kind === 'card' ? <LuImage /> : TOOLS[kind as Tool]?.icon ?? <LuBox />);
