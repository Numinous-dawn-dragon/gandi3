import React, {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {
    LuChevronRight, LuEllipsis, LuHistory, LuLayers, LuLayoutDashboard, LuMap, LuPalette, LuPanelLeftOpen, LuSlidersHorizontal, LuSwatchBook, LuX
} from 'react-icons/lu';
import {
    Desk, Float, Group, LEFT_W, PANES, PaneId, RIGHT_W, Shown, Spot, WIDTH, arrange, defaultDesk, groupOf, movePanes, opened, patchGroup, tidyDesk
} from './layout';
import {BitmapSession} from './session';
import {ColourBlock, PaletteBlock} from './ColourPanel';
import HistoryPanel from './HistoryPanel';
import LayerPanel from './LayerPanel';
import {NavigatorPanel} from './Navigator';
import {Btn, Pop, usePrefs, useSession} from './use';
import {prefs, setPrefs} from '../io/prefs';
import {t, tm} from '@/i18n';
import {Select} from '@/paint2/ui/bits';
import ContextMenu, {ContextMenuState} from '@/ui/ContextMenu';
import {uiPx, uiScale} from '@/ui/uiScale';

/**
 * 面板：左右两栏、浮在画布上的、收成图标的。拖标题就能换地方，摆法记在这台机器上。
 *
 * 摆法本身是 layout.ts 里的数据，这里负责画出来和拖动。
 */

const PANE: Record<PaneId, {name: string; icon: React.ReactNode}> = {
    colour: {name: tm('颜色'), icon: <LuPalette />},
    palette: {name: tm('调色板'), icon: <LuSwatchBook />},
    tool: {name: tm('工具设置'), icon: <LuSlidersHorizontal />},
    nav: {name: tm('导航器'), icon: <LuMap />},
    layers: {name: tm('图层'), icon: <LuLayers />},
    history: {name: tm('历史记录'), icon: <LuHistory />}
};

/** 编辑器至少这么宽才摆得下两栏，未缩放的像素。 */
const WIDE = 980;
/** 拖到画布边上这么近，算放进那一栏（那一栏空着的时候）。 */
const EDGE = 44;
const DRAG_SLOP = 5;

const css = (n: number): string => `calc(${n}px * var(--g-ui, 1))`;

interface Drag {name: string; x: number; y: number; live: boolean; mark: {left: number; top: number; width: number; height: number; line?: boolean} | null}

export interface DeskApi {
    session: BitmapSession;
    desk: Desk;
    shown: Shown;
    set: (desk: Desk) => void;
    /** 打开着的那颗图标，按里面任意一块面板认。 */
    popup: PaneId | null;
    setPopup: (id: PaneId | null) => void;
    /** 让这一块看得见：换到它的标签、展开、点开图标。 */
    reveal: (id: PaneId) => void;
    startDrag: (e: React.PointerEvent<HTMLElement>, ids: PaneId[]) => void;
    drag: Drag | null;
    /** 正在改调色板上的第几个颜色：拾色器直接改它。 */
    editing: number | null;
    edit: (at: number | null) => void;
    /** 工具设置：标题是手上工具的名字。 */
    tool: {name: string; body: React.ReactNode};
    reset: () => void;
}

const boxOf = (el: Element): DOMRect => el.getBoundingClientRect();

/** 指针在这里松手，面板会去哪；画出来的提示也在这里算。 */
const spotAt = (root: HTMLElement, shown: Shown, ids: PaneId[], x: number, y: number, card: {width: number; height: number; dx: number; dy: number}):
    {spot: Spot; mark: Drag['mark']} | null => {
    const hit = document.elementFromPoint(x, y);
    const stage = root.querySelector('.be-stage');
    if (!hit || !stage || !root.contains(hit)) {
        return null;
    }
    const line = (r: DOMRect, at: number): Drag['mark'] => ({left: r.left, top: at - 1.5, width: r.width, height: 3, line: true});
    const rect = ({left, top, width, height}: DOMRect): Drag['mark'] => ({left, top, width, height});

    const icon = hit.closest<HTMLElement>('[data-icon]');
    if (icon && !ids.includes(icon.dataset.icon as PaneId)) {
        return {spot: {to: 'tab', of: icon.dataset.icon as PaneId}, mark: rect(boxOf(icon))};
    }
    const top = hit.closest('.be-top');
    if (top) {
        const r = boxOf(top);
        // 工具设置能整条铺开；别的收成一颗图标。
        return ids.length === 1 && ids[0] === 'tool' ? {spot: {to: 'top'}, mark: rect(r)} :
            {spot: {to: 'icon'}, mark: {left: r.right - Math.min(r.width, 320), top: r.top, width: Math.min(r.width, 320), height: r.height}};
    }
    const over = hit.closest<HTMLElement>('.be-group');
    const column = hit.closest<HTMLElement>('.be-side');
    if (over) {
        const of = over.dataset.pane as PaneId;
        const head = over.querySelector('.be-head') as HTMLElement;
        const [r, h] = [boxOf(over), boxOf(head)];
        const inHead = (y - h.top) / h.height;
        if (inHead <= 1 && (!column || (inHead > 0.25 && inHead < 0.75))) {
            return {spot: {to: 'tab', of}, mark: rect(h)};
        }
        if (column) {
            const before = y < r.top + (r.height / 2);
            return {spot: {to: before ? 'before' : 'after', of}, mark: line(r, before ? r.top : r.bottom)};
        }
    }
    if (column) {
        const last = [...column.querySelectorAll('.be-group')].pop();
        const side = column.classList.contains('is-left') ? 'left' : 'right';
        return {spot: {to: side}, mark: last ? line(boxOf(last), boxOf(last).bottom) : rect(boxOf(column))};
    }
    const s = boxOf(stage);
    if (x < s.left || x > s.right || y < s.top || y > s.bottom) {
        return null;
    }
    const near = uiPx(EDGE);
    if (!shown.left.length && x < s.left + near) {
        return {spot: {to: 'left'}, mark: {left: s.left, top: s.top, width: near, height: s.height}};
    }
    if (!shown.right.length && x > s.right - near) {
        return {spot: {to: 'right'}, mark: {left: s.right - near, top: s.top, width: near, height: s.height}};
    }
    const left = Math.max(0, Math.min(s.width - card.width, x - card.dx - s.left));
    const y0 = Math.max(0, Math.min(s.height - uiPx(40), y - card.dy - s.top));
    const edge = left + (card.width / 2) > s.width / 2 ? 'right' : 'left';
    const k = uiPx(1) || 1;
    return {
        spot: {to: 'float', edge, x: Math.round((edge === 'left' ? left : s.width - left - card.width) / k), y: Math.round(y0 / k), w: Math.round(card.width / k)},
        mark: {left: s.left + left, top: s.top + y0, width: card.width, height: Math.min(card.height, s.height - y0)}
    };
};

/** room：编辑器有多宽，未缩放的像素。visible：面板有没有按 Tab 收起来。 */
export const useDesk = (session: BitmapSession, root: React.RefObject<HTMLElement | null>, room: number, visible: boolean, tool: DeskApi['tool']): DeskApi => {
    const {doc} = useSession(session);
    const {desks} = usePrefs();
    const kind = doc.pixel ? 'pixel' : 'paint';
    const desk = useMemo(() => tidyDesk(desks[kind], doc.pixel), [desks, kind, doc.pixel]);
    const shown = useMemo(() => arrange(desk, {wide: room >= WIDE, shown: visible}), [desk, room >= WIDE, visible]);
    const [popup, setPopup] = useState<PaneId | null>(null);
    const [drag, setDrag] = useState<Drag | null>(null);
    const [picked, setPicked] = useState<number | null>(null);
    const editing = picked !== null && picked < doc.palette.length ? picked : null;
    const set = useCallback((next: Desk): void => {
        setPrefs({desks: {...prefs().desks, [kind]: next}});
    }, [kind]);

    const reveal = (id: PaneId): void => {
        const at = groupOf(desk, id);
        if (!at) {
            return;
        }
        set(patchGroup(desk, id, at.place === 'icons' ? {now: id} : {now: id, open: true}));
        if (at.place === 'icons') setPopup(id);
    };
    const edit = (at: number | null): void => {
        const together = groupOf(desk, 'colour')?.group.tabs.includes('palette');
        if (at !== null && editing === null) reveal('colour');
        // 改完回到刚才那张标签。
        if (at === null && editing !== null && together) reveal('palette');
        setPicked(at);
    };

    const latest = useRef({desk, shown});
    latest.current = {desk, shown};
    const startDrag = (e: React.PointerEvent<HTMLElement>, ids: PaneId[]): void => {
        const host = root.current;
        const el = e.currentTarget.closest<HTMLElement>('.be-group');
        if (e.button > 0 || !host || !el) {
            return;
        }
        const from = boxOf(el);
        const [x0, y0] = [e.clientX, e.clientY];
        const {desk: now} = latest.current;
        const at = groupOf(now, ids[0]);
        const live = at?.place === 'floats' && at.group.tabs.length === ids.length;
        const w = uiPx(at?.place === 'floats' ? (at.group as Float).w : at?.place === 'left' ? now.leftW : now.rightW);
        const card = {width: w, height: from.height, dx: Math.min(x0 - from.left, w - 24), dy: y0 - from.top};
        const name = ids.map(id => (id === 'tool' ? tool.name : t(PANE[id].name))).join(' · ');
        let moved = false;
        let to: ReturnType<typeof spotAt> = null;
        const move = (ev: PointerEvent): void => {
            if (ev.pointerId !== e.pointerId || (!moved && Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_SLOP)) {
                return;
            }
            if (!moved) {
                moved = true;
                document.documentElement.classList.add('be-moving');
                // 自己别挡着找落点。
                el.style.pointerEvents = 'none';
            }
            to = spotAt(host, latest.current.shown, ids, ev.clientX, ev.clientY, card);
            const free = live && to?.spot.to === 'float';
            el.style.transform = live ? `translate(${ev.clientX - x0}px, ${ev.clientY - y0}px)` : '';
            setDrag({name, x: ev.clientX, y: ev.clientY, live, mark: free ? null : to?.mark ?? null});
        };
        const stop = (drop: boolean): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
            window.removeEventListener('keydown', key, true);
            if (!moved) {
                return;
            }
            document.documentElement.classList.remove('be-moving');
            Object.assign(el.style, {pointerEvents: '', transform: ''});
            setDrag(null);
            // 松手还会补一个 click，别让它把刚放好的面板又收起来。
            const swallow = (ce: MouseEvent): void => {
                ce.stopPropagation();
                ce.preventDefault();
            };
            window.addEventListener('click', swallow, {capture: true, once: true});
            window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
            if (drop && to) {
                setPopup(null);
                set(movePanes(latest.current.desk, ids, to.spot));
            }
        };
        const up = (ev: PointerEvent): void => {
            if (ev.pointerId === e.pointerId) stop(true);
        };
        const cancel = (ev: PointerEvent): void => {
            if (ev.pointerId === e.pointerId) stop(false);
        };
        const key = (ev: KeyboardEvent): void => {
            if (ev.key === 'Escape' && moved) {
                ev.preventDefault();
                ev.stopImmediatePropagation();
                stop(false);
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
        window.addEventListener('keydown', key, true);
    };
    const reset = (): void => {
        setPopup(null);
        setPrefs({desks: {...prefs().desks, [kind]: undefined}});
    };
    return {session, desk, shown, set, popup, setPopup, reveal, startDrag, drag, editing, edit, tool, reset};
};

/* 一组面板 ------------------------------------------------------------------ */

type PlaceId = 'left' | 'right' | 'float' | 'icon' | 'top';
const placesOf = (id: PaneId): {value: PlaceId; label: string}[] => [
    {value: 'left', label: t('左栏')}, {value: 'right', label: t('右栏')}, {value: 'float', label: t('浮动')}, {value: 'icon', label: t('收成图标')},
    ...(id === 'tool' ? [{value: 'top' as const, label: t('铺在顶栏')}] : [])
];
const placeOf = (desk: Desk, id: PaneId): PlaceId => {
    const place = groupOf(desk, id)?.place;
    return place === 'floats' ? 'float' : place === 'icons' ? 'icon' : place ?? 'top';
};
/** 不用拖，直接指定地方。浮动的错开放，不叠成一摞。 */
const send = (api: DeskApi, ids: PaneId[], to: PlaceId): void => {
    const n = api.desk.floats.length;
    api.setPopup(null);
    api.set(movePanes(api.desk, ids, to === 'float' ? {to, edge: 'right', x: 16 + (n * 24), y: 16 + (n * 24)} : {to}));
};

const Body: React.FC<{id: PaneId; api: DeskApi}> = ({id, api}) => {
    const {session, editing, edit} = api;
    switch (id) {
    case 'colour': return <ColourBlock session={session} editing={editing} />;
    case 'palette': return <PaletteBlock session={session} editing={editing} onEdit={edit} />;
    case 'tool': return <>{api.tool.body}</>;
    case 'nav': return <NavigatorPanel session={session} />;
    case 'layers': return <LayerPanel session={session} />;
    default: return <HistoryPanel session={session} />;
    }
};

const GroupCard: React.FC<{
    group: Group; api: DeskApi; open?: boolean; grow?: boolean; className?: string; style?: React.CSSProperties;
    /** 浮着的和图标点开的：右上角有关闭，不能折叠。 */
    onClose?: {title: string; run: () => void};
    children?: React.ReactNode;
}> = ({group, api, open = true, grow, className = '', style, onClose, children}) => {
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const {tabs, now} = group;
    const nameOf = (id: PaneId): string => (id === 'tool' ? api.tool.name : id === 'colour' && api.editing !== null ? t('修改色板颜色') : t(PANE[id].name));
    const toggle = (): void => api.set(patchGroup(api.desk, now, {open: !open}));
    const items = (at: {clientX: number; clientY: number}): void => setMenu({x: at.clientX, y: at.clientY, items: [
        ...placesOf(tabs.length === 1 ? now : 'nav').filter(p => p.value !== placeOf(api.desk, now)).map(p => ({label: p.label, onClick: () => send(api, tabs, p.value)})),
        ...(tabs.length > 1 ? [{label: t('把「{name}」单独拿出来', {name: nameOf(now)}), border: true, onClick: () => send(api, [now], 'float')}] : []),
        {label: t('恢复默认布局'), border: true, onClick: api.reset}
    ]});
    return (
        <section className={`be-sec be-group${open ? ' is-open' : ''}${grow && open ? ' is-grow' : ''} ${className}`} data-pane={now} style={style}>
            <div className="be-head" onPointerDown={e => !(e.target as Element).closest('button') && api.startDrag(e, tabs)}
                onContextMenu={e => {
                    e.preventDefault();
                    items(e);
                }}>
                {onClose ? null : <button type="button" className="be-fold" aria-expanded={open} aria-label={open ? t('收起') : t('展开')} onClick={toggle}><LuChevronRight /></button>}
                <div className="be-names" role={tabs.length > 1 ? 'tablist' : undefined}>
                    {tabs.map(id => <button key={id} type="button" role={tabs.length > 1 ? 'tab' : undefined} aria-selected={tabs.length > 1 ? id === now : undefined}
                        className={`be-sec-name${tabs.length > 1 ? ' is-tab' : ''}${id === now ? ' is-on' : ''}`} title={t('拖动可以换位置')}
                        onPointerDown={e => api.startDrag(e, [id])}
                        onClick={() => {
                            if (id !== now) {
                                api.set(patchGroup(api.desk, id, {now: id, ...(onClose ? {} : {open: true})}));
                            } else if (!onClose) {
                                toggle();
                            }
                        }}><b>{nameOf(id)}</b></button>)}
                </div>
                <span className="be-gap" />
                {now === 'colour' && api.editing !== null && open ? <button type="button" className="be-text" onClick={() => api.edit(null)}>{t('完成', {_: '编辑'})}</button> : null}
                <span className="be-head-more"><Btn title={t('面板位置')} onClick={e => {
                    const r = boxOf(e.currentTarget);
                    items({clientX: r.left, clientY: r.bottom + 4});
                }}><LuEllipsis /></Btn></span>
                {onClose ? <Btn title={onClose.title} onClick={onClose.run}>{onClose.title === t('关闭') ? <LuX /> : <LuPanelLeftOpen />}</Btn> : null}
            </div>
            {open ? <div className="be-pane"><Body id={now} api={api} /></div> : null}
            {children}
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </section>
    );
};

/* 栏 ---------------------------------------------------------------------- */

/** 按住拖：过程中只动元素自己的样子，松手才存。 */
const hold = (e: React.PointerEvent<HTMLElement>, move: (dx: number, dy: number) => void, done: () => void): void => {
    if (e.button > 0) {
        return;
    }
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    const [x, y, k] = [e.clientX, e.clientY, uiPx(1) || 1];
    el.setPointerCapture(e.pointerId);
    const on = (ev: PointerEvent): void => move((ev.clientX - x) / k, (ev.clientY - y) / k);
    const off = (): void => {
        el.removeEventListener('pointermove', on);
        el.removeEventListener('pointerup', off);
        el.removeEventListener('pointercancel', off);
        done();
    };
    el.addEventListener('pointermove', on);
    el.addEventListener('pointerup', off);
    el.addEventListener('pointercancel', off);
};

export const Column: React.FC<{side: 'left' | 'right'; api: DeskApi}> = ({side, api}) => {
    const root = useRef<HTMLDivElement>(null);
    const groups = api.shown[side];
    const key = side === 'left' ? 'leftW' : 'rightW';
    const [height, setHeight] = useState(700);
    useLayoutEffect(() => {
        const el = root.current as HTMLDivElement;
        const panel = side === 'right' ? el.closest<HTMLElement>('.paint-panel') : null;
        const measure = (): void => {
            if (el.clientHeight) setHeight(el.clientHeight / uiScale());
            // 舞台小窗要让开右栏。它盯的是造型窗口自己的行内样式，所以写在那上面，右栏一开一合它才知道要挪。
            panel?.style.setProperty('--be-side-w', `${el.offsetWidth}px`);
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => {
            ro.disconnect();
            panel?.style.removeProperty('--be-side-w');
        };
    }, [side]);
    const open = opened(groups, height);
    // 剩下的地方给图层；没有图层给历史记录。
    const grow = Math.max(groups.findIndex((g, i) => open[i] && g.now === 'layers'), -1);
    const tall = grow >= 0 ? grow : groups.findIndex((g, i) => open[i] && g.now === 'history');
    const width = useRef(0);
    return (
        <div ref={root} className={`be-side is-${side}`} style={{['--be-w' as string]: css(api.desk[key])}}>
            <div className="be-side-list">{groups.map((g, i) => <GroupCard key={g.tabs[0]} group={g} api={api} open={open[i]} grow={i === tall} />)}</div>
            <div className="be-edge" title={t('拖动调整宽度，双击恢复默认')} onDoubleClick={() => api.set({...api.desk, [key]: side === 'left' ? LEFT_W : RIGHT_W})}
                onPointerDown={e => {
                    width.current = api.desk[key];
                    hold(e, dx => {
                        const [least, most] = WIDTH[side];
                        width.current = Math.round(Math.max(least, Math.min(most, api.desk[key] + (side === 'left' ? dx : -dx))));
                        root.current?.style.setProperty('--be-w', css(width.current));
                    }, () => width.current !== api.desk[key] && api.set({...api.desk, [key]: width.current}));
                }} />
        </div>
    );
};

/* 浮着的、点开的 -------------------------------------------------------------- */

const FloatCard: React.FC<{float: Float; api: DeskApi}> = ({float, api}) => {
    const {edge, x, y, w, h} = float;
    const corner = useRef<HTMLElement>(null);
    const size = useRef({w, h: h ?? 0, x});
    const home = groupOf(defaultDesk(Boolean(api.session.state.doc.pixel)), float.now)?.place;
    return (
        <GroupCard group={float} api={api} className="is-float" grow
            style={{
                [edge]: `max(0px, min(${css(x)}, 100% - ${css(w)}))`, top: `min(${css(y)}, 100% - ${css(40)})`, width: css(w),
                height: h ? css(h) : undefined, maxHeight: `calc(100% - min(${css(y)}, 100% - ${css(40)}) - 8px)`
            }}
            onClose={{title: t('放回侧栏'), run: () => send(api, float.tabs, home === 'left' ? 'left' : 'right')}}>
            <i ref={corner} className="be-corner" title={t('拖动调整大小')} onPointerDown={e => {
                const card = corner.current?.closest<HTMLElement>('.be-group');
                if (!card) return;
                const tall = card.offsetHeight / (uiPx(1) || 1);
                size.current = {w, h: tall, x};
                hold(e, (dx, dy) => {
                    const wide = Math.max(WIDTH.float[0], Math.min(WIDTH.float[1], w + dx));
                    size.current = {w: Math.round(wide), h: Math.round(Math.max(120, tall + dy)), x: edge === 'right' ? Math.max(0, Math.round(x - (wide - w))) : x};
                    Object.assign(card.style, {width: css(size.current.w), height: css(size.current.h), [edge]: css(size.current.x)});
                }, () => api.set(patchGroup(api.desk, float.now, size.current)));
            }} />
        </GroupCard>
    );
};

/** 画布上面那一层：浮着的面板、点开的图标、拖动时的提示。放在 .be-stage 里。 */
export const DeskFloats: React.FC<{api: DeskApi}> = ({api}) => {
    const {shown, popup, drag} = api;
    const open = popup ? shown.icons.find(g => g.tabs.includes(popup)) : null;
    return (
        <>
            {shown.floats.map(f => <FloatCard key={f.tabs[0]} float={f} api={api} />)}
            {open ? <GroupCard key={`icon ${open.tabs[0]}`} group={open} api={api} className="is-float is-popup" grow
                onClose={{title: t('关闭'), run: () => api.setPopup(null)}} /> : null}
            {drag ? createPortal(<>
                {drag.mark ? <div className={`be-drop${drag.mark.line ? ' is-line' : ''}`}
                    style={{left: drag.mark.left, top: drag.mark.top, width: drag.mark.width, height: drag.mark.height}} /> : null}
                {drag.live ? null : <div className="be-ghost" style={{left: drag.x + 12, top: drag.y + 10}}>{drag.name}</div>}
            </>, document.body) : null}
        </>
    );
};

/** 顶栏上收着的面板：点一下打开，再点一下收起，画画的时候一直开着。 */
export const DeskIcons: React.FC<{api: DeskApi}> = ({api}) => (
    <>{api.shown.icons.map(g => {
        const on = Boolean(api.popup && g.tabs.includes(api.popup));
        return <span key={g.tabs[0]} data-icon={g.now} className="be-icon">
            <Btn title={g.tabs.map(id => (id === 'tool' ? api.tool.name : t(PANE[id].name))).join(' · ')} on={on}
                onClick={() => api.setPopup(on ? null : g.now)}>{PANE[g.now].icon}</Btn></span>;
    })}</>
);

/** 顶栏的「面板布局」：不用拖，直接选每一块放在哪。 */
export const DeskLayout: React.FC<{api: DeskApi}> = ({api}) => (
    <Pop title={t('面板布局')} width={252} className="p2-tool" label={<LuLayoutDashboard />}>{close => <>
        {PANES.map(id => <div key={id} className="p2-field be-where"><span className="p2-field-label">{t(PANE[id].name)}</span>
            <Select value={placeOf(api.desk, id)} onChange={to => send(api, [id], to)} options={placesOf(id)} /></div>)}
        <p className="be-note">{t('也可以直接拖面板的标题：拖到另一个标题上叠成标签，拖到画布上浮动，拖到顶栏收成图标。')}</p>
        <button type="button" className="be-wide" onClick={() => {
            api.reset();
            close();
        }}>{t('恢复默认布局')}</button>
    </>}</Pop>
);

/** 编辑器有多宽，未缩放的像素；还没量到是 0。 */
export const useRoom = (root: React.RefObject<HTMLElement | null>): number => {
    const [room, setRoom] = useState(0);
    useLayoutEffect(() => {
        const el = root.current;
        if (!el) {
            return undefined;
        }
        const measure = (): void => {
            // 停靠标签切走时宽度是 0，别为这一下重排。
            if (el.clientWidth) setRoom(Math.round(el.clientWidth / uiScale()));
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [root]);
    return room;
};

/** 换了作品、面板收起来，图标点开的那一块也收。 */
export const useClosePopup = (api: DeskApi): void => {
    const gone = api.popup !== null && !api.shown.icons.some(g => g.tabs.includes(api.popup as PaneId));
    useEffect(() => {
        if (gone) api.setPopup(null);
    });
};
