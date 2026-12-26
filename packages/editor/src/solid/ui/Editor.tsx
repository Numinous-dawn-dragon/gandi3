import React, {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {Costume, partsOf} from '../io/costume';
import {SolidKeeper} from '../io/keeper';
import {picturesOf} from '../io/pictures';
import {add, boxOf, scaled} from '../model/geometry';
import {carry, cloned, duplicate, groupOf, setFaces, wholeOf, withCuts} from '../model/edit';
import {followOnStage, onStage, peekStage, watchOnStage} from '../io/stage';
import type {Part, V3} from '../model/geometry';
import {Grip, NONE, SolidSession, Tool} from './session';
import {Inspector, PartList} from './Panels';
import {Stage, ViewCube} from './Stage';
import {GRIPS, TOOLS, Toolbar, keyOf} from './Toolbar';
import './editor.css';
import {canEdit} from '@/collab/session';
import {t} from '@/i18n';
import {batchAtBoundary, batchHot, canRedoBatch, canUndoBatch, clearCostumeRedo, coolBatch, redoBatch, undoBatch} from '@/paint/batchCostumes';
import {onSidePanelsChanged, setSidePanel, sidePanels} from '@/paint/panelPrefs';
import Drawer from '@/paint2/ui/Drawer';
import Hold from '@/paint2/ui/Hold';
import {onFlushRequest, onHistoryPosition, onPendingEdits} from '@/paint2/ui/editorSync';
import {focusPaintSurface, ownsPaintKey} from '@/paint2/ui/keyboard';
import '@/paint2/ui/paint2.css';
import '@/paint2/ui/kit.css';
import ContextMenu, {ContextMenuItem} from '@/ui/ContextMenu';
import {comboOf} from '@/ui/keymap';
import {targetById} from '@/vm/engine';

/** 立体造型的编辑器。几何在渲染器的 stage/solid/，改动在 model/，存盘在 io/，手势在 gestures.ts，这里只管摆界面和分键盘。 */

/** 复制的形体，别的立体造型里也能粘贴。 */
let copied: Part[] = [];

const Workspace: React.FC<{
    session: SolidSession; targetId: string; costumeId: string; onSelectionChange: (selected: boolean) => void; inspectorPin: React.ReactNode;
    narrowLayers?: {open: boolean; onToggle: () => void};
}> = ({session, targetId, costumeId, onSelectionChange, inspectorPin, narrowLayers}) => {
    const {sel, tool} = useSyncExternalStore(session.onState, () => session.state);
    const panels = useSyncExternalStore(onSidePanelsChanged, sidePanels);
    const root = useRef<HTMLDivElement>(null);
    const stage = useRef<HTMLDivElement>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [menu, setMenu] = useState<{x: number; y: number; items: ContextMenuItem[]} | null>(null);
    const readOnly = !canEdit('edit.costumes');

    useEffect(() => session.mount(), [session]);
    const selected = sel.ids.length > 0;
    useEffect(() => onSelectionChange(selected), [selected, onSelectionChange]);
    useEffect(() => {
        session.room = () => {
            const box = stage.current;
            const inset = box ? parseFloat(getComputedStyle(box).getPropertyValue('--p2-tl-h')) || 44 : 44;
            return {width: (box?.clientWidth ?? 900) * 0.6, height: Math.max(120, (box?.clientHeight ?? 600) - inset - 110)};
        };
        const at = document.activeElement;
        if (!at || at === document.body) {
            root.current?.focus({preventScroll: true});
        }
        if (import.meta.env.DEV) {
            (window as unknown as {__solid?: unknown}).__solid = session;
        }
    }, [session]);

    /* 撤销：造型条上的批量修改和这里谁是最近的一下，先撤谁。 */
    const sheet = `${targetId}/${costumeId}`;
    /* 舞台上跟着斜着看这个角色，形体一改镜头也跟着调。 */
    const staged = useSyncExternalStore(watchOnStage, onStage);
    useEffect(() => {
        if (!staged) {
            return undefined;
        }
        let {parts} = session;
        const show = (): void => peekStage(targetId, boxOf(session.still.polys));
        const stop = followOnStage(show);
        const off = session.onState(() => {
            if (session.parts !== parts) {
                parts = session.parts;
                show();
            }
        });
        return () => {
            off();
            stop();
        };
    }, [session, targetId, staged]);
    const undo = useCallback(() => {
        const batch = !session.gesture && canUndoBatch(targetId) && (batchHot(targetId) === 'undo' || batchAtBoundary(targetId, sheet, session.depth, true) || !session.canUndo);
        if (batch) {
            void undoBatch(targetId);
        } else {
            coolBatch();
            session.undo();
        }
    }, [session, targetId, sheet]);
    const redo = useCallback(() => {
        const batch = canRedoBatch(targetId) && (batchHot(targetId) === 'redo' || batchAtBoundary(targetId, sheet, session.depth, false) || !session.canRedo);
        if (batch) {
            void redoBatch(targetId);
        } else {
            coolBatch();
            session.redo();
        }
    }, [session, targetId, sheet]);
    useEffect(() => {
        let {parts} = session;
        return session.onState(() => {
            if (session.parts !== parts) {
                parts = session.parts;
                if (!session.canRedo) {
                    coolBatch();
                    clearCostumeRedo(targetId);
                }
            }
        });
    }, [session, targetId]);
    useEffect(() => onHistoryPosition(() => ({sheet, depth: session.depth})), [session, sheet]);

    const actions = useMemo(() => {
        const ids = (): string[] => session.state.sel.ids;
        const place = (parts: Part[], by: V3): void => {
            // 从别的角色粘过来的，贴图在这边没有，去掉
            const fresh = cloned(parts, session.parts, by).map(part => setFaces([part], part.id, Object.keys(part.faces), face => ({
                ...face, ...(face.layers ? {layers: face.layers.filter(({costume}) => session.pictures.has(costume))} : {})
            }))[0]);
            session.commit([...session.parts, ...fresh], {sel: {...NONE, ids: fresh.filter(({cut}) => !cut).map(({id}) => id)}, tool: 'select', inside: null});
        };
        return {
            copy: () => {
                const all = withCuts(session.parts, ids());
                // 坑离了外形没有意义
                const bodies = session.parts.filter(({id, cut}) => all.has(id) && (!cut || all.has(cut)));
                copied = bodies.length > 0 ? bodies : copied;
            },
            paste: () => {
                if (copied.length > 0) {
                    place(copied, [0, 0, 0]);
                }
            },
            duplicate: () => {
                const {part} = session;
                if (ids().length > 0 && part?.wall === undefined) {
                    const next = duplicate(session.parts, ids(), part ? scaled(part.axes[0], Math.max(8, part.size[0] * 0.5)) : [12, 0, 0]);
                    session.commit(next.parts, {sel: {...NONE, ids: next.ids}});
                }
            },
            group: () => session.group(t('组')),
            all: () => session.select({ids: session.parts.filter(({cut}) => !cut).map(({id}) => id)}),
            nudge: (by: V3) => session.commit(carry(session.parts, ids(), p => add(p, by)))
        };
    }, [session]);

    const latest = useRef({undo, redo, actions, readOnly});
    latest.current = {undo, redo, actions, readOnly};
    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            const plain = comboOf(e).replace(/^meta\+/, 'ctrl+').replace(/\+meta\+/, '+ctrl+');
            const history = ['ctrl+z', 'ctrl+shift+z', 'ctrl+y'].includes(plain);
            // 单按修饰键是空串，会和没绑键位的工具对上
            if (!plain || !ownsPaintKey(root.current, e, history)) {
                return;
            }
            if ((e.target as Element | null)?.closest?.('.p2-tl-track') && ['delete', 'backspace', 'ctrl+a', 'ctrl+c', 'ctrl+v'].includes(plain)) {
                return;
            }
            if (e.key === 'Escape' && document.querySelector('.anchor-pop, .context-menu, .cp[role="dialog"]')) {
                return;
            }
            const {undo: back, redo: ahead, actions: act, readOnly: locked} = latest.current;
            const {state} = session;
            const step = e.shiftKey ? 10 : 1;
            const arrow = ({arrowleft: [-1, 0, 0], arrowright: [1, 0, 0], arrowup: [0, 1, 0], arrowdown: [0, -1, 0], pageup: [0, 0, 1], pagedown: [0, 0, -1]} as Record<string, V3>)[e.key.toLowerCase()];
            // 在组里先退回整组，再按才取消选中
            const leave = (): void => {
                const {inside, sel: {ids: [first]}} = state;
                session.set({inside: null, sel: inside && first ? {...NONE, ids: wholeOf(session.parts, first).ids} : NONE});
            };
            const edits: Record<string, () => void> = {
                'ctrl+z': back, 'ctrl+shift+z': ahead, 'ctrl+y': ahead, 'delete': () => session.removeSelected(), 'backspace': () => session.removeSelected(), 'ctrl+d': act.duplicate, 'end': () => session.land(), 'ctrl+g': act.group, 'ctrl+shift+g': () => session.ungroup(), 'ctrl+v': act.paste
            };
            const views: Record<string, () => void> = {
                'enter': () => void session.settle(), 'escape': () => (session.gesture ? session.cancel() : state.tool !== 'select' ? session.setTool('select') : leave()), 'ctrl+c': act.copy, 'ctrl+a': act.all
            };
            if (plain === 'enter' && !session.gesture?.settle) {
                return;
            }
            const run = views[plain] ?? (locked ? undefined : edits[plain]) ??
                (arrow && !e.ctrlKey && !e.altKey && state.sel.ids.length > 0 && !locked ? () => act.nudge(scaled(arrow, step)) : undefined) ??
                (keyOf('fit') === plain ? () => session.fit() : undefined) ??
                (keyOf('mirror') === plain && !locked ? () => session.set({mirror: !state.mirror}) : undefined);
            const grip = (Object.keys(GRIPS) as Grip[]).find(id => keyOf(id) === plain);
            if (grip && !run && !locked) {
                e.preventDefault();
                e.stopPropagation();
                session.setTool('select');
                session.set({grip});
                return;
            }
            const next = (Object.keys(TOOLS) as Tool[]).find(id => keyOf(id) === plain);
            if (run || (next && !locked)) {
                e.preventDefault();
                e.stopPropagation();
                (run ?? (() => session.setTool(next as Tool)))();
            }
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [session]);

    const openMenu = (x: number, y: number, part: string | null): void => {
        if (part && !sel.ids.includes(part)) {
            session.pickPart(part);
        }
        const some = Boolean(part);
        const {ids} = session.state.sel;
        setMenu({x, y, items: [
            {label: t('复制'), hint: 'Ctrl+C', disabled: !some, onClick: actions.copy},
            {label: t('粘贴'), hint: 'Ctrl+V', disabled: readOnly || copied.length === 0, onClick: actions.paste},
            {label: t('创建副本'), hint: 'Ctrl+D', disabled: readOnly || !some, onClick: actions.duplicate},
            {label: t('重命名…'), disabled: readOnly || !some, onClick: () => setRenaming(part)},
            {label: t('编组'), hint: 'Ctrl+G', border: true, disabled: readOnly || ids.length < 2 || groupOf(session.parts, ids) !== null, onClick: actions.group},
            {label: t('取消编组'), hint: 'Ctrl+Shift+G', disabled: readOnly || !session.parts.some(one => one.group && ids.includes(one.id)), onClick: () => session.ungroup()},
            {label: t('落到下面'), hint: 'End', disabled: readOnly || !some, onClick: () => session.land()},
            {label: t('全选'), hint: 'Ctrl+A', border: true, onClick: actions.all},
            {label: t('适应内容'), onClick: () => session.fit()},
            {label: t('删除'), hint: 'Delete', border: true, dangerous: true, disabled: readOnly || !some, onClick: () => session.removeSelected()}
        ]});
    };
    const layersOn = narrowLayers ? narrowLayers.open : panels.layers;
    return (
        <div ref={root} className={`p2 se${!layersOn && !narrowLayers ? ' is-layers-off' : ''}`} tabIndex={-1} data-instant-tips="" data-mode={tool} onPointerDownCapture={e => focusPaintSurface(e.currentTarget, e.target)}>
            <div className="p2-body">
                <div className="p2-stage" ref={stage}>
                    <Stage session={session} targetId={targetId} readOnly={readOnly} onMenu={openMenu} />
                    <Hold when={session.busy}><Toolbar session={session} readOnly={readOnly} undo={undo} redo={redo} canUndo={session.canUndo || canUndoBatch(targetId)} canRedo={session.canRedo || canRedoBatch(targetId)} /></Hold>
                    <ViewCube session={session} />
                    <Drawer side="left" open={layersOn} onToggle={narrowLayers ? narrowLayers.onToggle : () => setSidePanel('layers', !panels.layers)} className="p2-layers-card" titles={{open: t('收起形体'), closed: t('保持展开形体')}}>
                        <Hold when={session.busy}><PartList session={session} readOnly={readOnly} renaming={renaming} onRename={setRenaming} onMenu={openMenu} /></Hold>
                    </Drawer>
                </div>
                <Hold when={session.busy}><Inspector session={session} targetId={targetId} costumeId={costumeId} pin={inspectorPin} readOnly={readOnly} /></Hold>
            </div>
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </div>
    );
};

/** 最近开过的几张留着会话：切走再切回来，撤销记录还在。 */
const kept = new Map<string, {session: SolidSession; solid: unknown}>();
const KEEP = 4;

const SolidEditor: React.FC<{
    targetId: string; costume: Costume; onSelectionChange: (selected: boolean) => void; inspectorPin: React.ReactNode; narrowLayers?: {open: boolean; onToggle: () => void};
}> = ({targetId, costume, ...rest}) => {
    const costumeId = String(costume.id);
    const [live, setLive] = useState<{key: string; session: SolidSession} | null>(null);
    const latest = useRef(costume);
    latest.current = costume;
    const key = `${targetId}/${costumeId}`;

    useEffect(() => {
        const had = kept.get(key);
        const session = had && had.solid === latest.current.solid ? had.session : new SolidSession(partsOf(latest.current));
        const keeper = new SolidKeeper(targetId, costumeId, session);
        const offs = [onFlushRequest(() => keeper.flush()), onPendingEdits(() => keeper.dirty)];
        setLive({key, session});
        return () => {
            offs.forEach(off => off());
            keeper.dispose();
            kept.delete(key);
            kept.set(key, {session, solid: keeper.solid});
            if (kept.size > KEEP) {
                kept.delete(kept.keys().next().value as string);
            }
            setLive(null);
        };
    }, [targetId, costumeId, key]);

    /* 贴图就是这个角色的别的造型，改了图模型跟着变。 */
    const costumes: Costume[] = targetById(targetId)?.getCostumes() ?? [];
    const stamp = costumes.map(({id, name, assetId, solid, skinId}) => `${id}:${name}:${solid ? '' : assetId}:${typeof skinId}`).join();
    useEffect(() => {
        let gone = false;
        if (live) {
            void picturesOf(targetById(targetId)?.getCostumes() ?? []).then(pictures => {
                if (!gone) {
                    live.session.setPictures(pictures);
                }
            });
        }
        return () => {
            gone = true;
        };
    }, [live, targetId, stamp]);

    // 刚换造型的那一次渲染手里还是上一张的会话，不能拿它去建画布
    return live?.key === key ? <Workspace key={key} session={live.session} targetId={targetId} costumeId={costumeId} {...rest} /> : <div className="p2 se" />;
};

export default SolidEditor;
