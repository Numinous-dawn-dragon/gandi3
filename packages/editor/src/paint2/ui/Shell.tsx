import React, {useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from 'react';
import {
    LuChevronDown, LuImage, LuImagePlus, LuMaximize, LuMinus, LuPanelLeft, LuPanelRight, LuPlus, LuRedo2, LuUndo2
} from 'react-icons/lu';
import {onSidePanelsChanged, setSidePanel, sidePanels} from '@/paint/panelPrefs';
import {uiPx, uiScale} from '@/ui/uiScale';
import {t} from '@/i18n';
import {viewportOf} from '../render/viewport';
import {useCanvasTheme, useGrid, useRulers, useSnapping, useStageFrame} from './canvasPrefs';
import ComponentsPanel from './ComponentsPanel';
import {Component} from './components';
import {Fly, Item, Strip} from './Fly';
import {icons} from './icons';
import Layers from './Layers';
import {ModeBar, useModes} from './Modes';
import NodeTools from './NodeTools';
import PaintBar, {BucketBar, PenBar, ShapeBar} from './PaintBar';
import {CurrentColour, SHAPE_TOOLS, TOOLS, ToolId, toolTitle} from './Tools';
import type {Editor} from './useEditor';

/**
 * 矢量编辑器的骨架：左边图层，右边属性，中间是画布，画布上面一小条工具。
 *
 * 两栏各收各的，宽度能拖。窗口窄了，先是左栏、再是右栏改成盖在画布上，一次只开一边。
 */

export const Btn: React.FC<{
    title: string; on?: boolean; off?: boolean; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; children: React.ReactNode;
}> = ({title, on, off, onClick, children}) => (
    <button type="button" className={`ve-btn${on ? ' is-on' : ''}`} title={title} aria-label={title} aria-pressed={on} disabled={off}
        // 别把焦点抢过去，接着按快捷键之前不用先点回画布。
        onMouseDown={e => e.preventDefault()} onClick={onClick}>{children}</button>
);

/* 两栏 -------------------------------------------------------------------- */

type Side = 'left' | 'right';

const WIDTH = 240;
const RANGE = {left: [180, 420], right: [WIDTH, 420]} as const;
const KEY = {left: 'paint2.leftW', right: 'paint2.rightW'} as const;
/** 窗口（100% 界面大小下）窄到多少，那一栏改成盖在画布上。 */
const FLOAT = {left: 860, right: 600} as const;
/** 工具条、它左边那颗、右边那组各要多宽；一行放不下就排成两行。 */
const NEED = {tools: 512, left: 48, right: 216};

const readWidth = (side: Side): number => {
    try {
        const saved = Number(window.localStorage.getItem(KEY[side]));
        return saved >= RANGE[side][0] && saved <= RANGE[side][1] ? saved : WIDTH;
    } catch {
        return WIDTH;
    }
};

const saveWidth = (side: Side, width: number): void => {
    try {
        window.localStorage.setItem(KEY[side], String(width));
    } catch {
        // 记不住就只管这一次。
    }
};

export interface Shell {
    /** 这一栏现在在不在。 */
    left: boolean;
    right: boolean;
    /** 在的话，是不是盖在画布上。 */
    floats: Record<Side, boolean>;
    widths: Record<Side, number>;
    /** 工具条一行放不下，撤销缩放那组排到它上面。 */
    stacked: boolean;
    toggle: (side: Side) => void;
    resize: (side: Side, width: number) => void;
}

/** bare：两栏由外面（场景布局）自己摆，这里只有画布和工具条。 */
export const useShell = (host: React.RefObject<HTMLElement | null>, editor: Editor, posed: boolean, bare: boolean): Shell => {
    const prefs = useSyncExternalStore(onSidePanelsChanged, sidePanels);
    const [room, setRoom] = useState(1200);
    const [over, setOver] = useState<Side | null>(null);
    const [widths, setWidths] = useState(() => ({left: readWidth('left'), right: readWidth('right')}));

    useLayoutEffect(() => {
        const el = host.current;
        if (!el) {
            return undefined;
        }
        const measure = (): void => {
            // 停靠标签切走时宽度是 0，别为这一下把两栏都收了。
            if (el.clientWidth > 0) setRoom(Math.round(el.clientWidth / uiScale()));
        };
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const floats = {left: room < FLOAT.left, right: room < FLOAT.right};
    const shown = (side: Side): boolean => !bare && (floats[side] ? over === side : prefs[side]);
    const left = shown('left');
    const right = shown('right');

    // 左栏一开一合、一拖宽，画布的左边就挪了：把视图挪回去，画面留在原来的地方。
    const edge = useRef<number | null>(null);
    const latest = useRef(editor);
    latest.current = editor;
    useLayoutEffect(() => {
        const el = host.current;
        const canvas = el?.querySelector('.p2-canvas');
        if (!el || !canvas) {
            return;
        }
        const now = canvas.getBoundingClientRect().left - el.getBoundingClientRect().left;
        const by = edge.current === null || !posed ? 0 : edge.current - now;
        edge.current = now;
        if (by) {
            const {matrix} = latest.current.view;
            latest.current.setView(viewportOf({...matrix, e: matrix.e + by}));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [left, floats.left, widths.left]);

    const canvas = room - (left && !floats.left ? widths.left : 0) - (right && !floats.right ? widths.right : 0);
    return {
        left,
        right,
        floats,
        widths,
        stacked: canvas < NEED.tools + (left || bare ? 0 : NEED.left) + (right ? 0 : NEED.right),
        toggle: side => (floats[side] ? setOver(was => (was === side ? null : side)) : setSidePanel(side, !prefs[side])),
        resize: (side, width) => setWidths(was => ({...was, [side]: width}))
    };
};

/** 栏边上那条能拖的线，双击回到默认宽度。 */
const Edge: React.FC<{side: Side; shell: Shell}> = ({side, shell}) => (
    <div className={`ve-edge is-${side}`} title={t('拖动调整宽度，双击恢复默认')}
        onDoubleClick={() => {
            shell.resize(side, WIDTH);
            saveWidth(side, WIDTH);
        }}
        onPointerDown={e => {
            if (e.button !== 0) return;
            const el = e.currentTarget;
            const from = e.clientX;
            const base = shell.widths[side];
            const [least, most] = RANGE[side];
            let last = base;
            el.setPointerCapture(e.pointerId);
            const move = (ev: PointerEvent): void => {
                const by = (ev.clientX - from) / (uiPx(1) || 1);
                last = Math.round(Math.max(least, Math.min(most, base + (side === 'left' ? by : -by))));
                shell.resize(side, last);
            };
            const up = (): void => {
                el.removeEventListener('pointermove', move);
                el.removeEventListener('pointerup', up);
                el.removeEventListener('pointercancel', up);
                saveWidth(side, last);
            };
            el.addEventListener('pointermove', move);
            el.addEventListener('pointerup', up);
            el.addEventListener('pointercancel', up);
        }} />
);

export const Column: React.FC<{side: Side; shell: Shell; children: React.ReactNode}> = ({side, shell, children}) => {
    const root = useRef<HTMLDivElement>(null);
    const floating = shell.floats[side];
    /*
     * 舞台小窗要让开右栏。它盯的是造型窗口自己的行内样式，所以宽度写在那上面，右栏一开一合它才知道要挪
     * （位图编辑器写的是同一个变量）。盖在画布上的时候不让：那么窄的窗口，小窗没有别处可去。
     */
    useLayoutEffect(() => {
        const el = root.current;
        const panel = side === 'right' && !floating ? el?.closest<HTMLElement>('.paint-panel') : null;
        if (!el || !panel) {
            return undefined;
        }
        const tell = (): void => panel.style.setProperty('--be-side-w', `${el.offsetWidth}px`);
        tell();
        const ro = new ResizeObserver(tell);
        ro.observe(el);
        return () => {
            ro.disconnect();
            panel.style.removeProperty('--be-side-w');
        };
    }, [side, floating]);
    return (
        <div ref={root} className={`ve-${side}${floating ? ' is-over' : ''}`}
            style={{['--ve-w' as string]: `calc(${shell.widths[side]}px * var(--g-ui, 1))`}}>
            {children}
            {floating ? null : <Edge side={side} shell={shell} />}
        </div>
    );
};

export const Fold: React.FC<{side: Side; shell: Shell}> = ({side, shell}) => {
    const title = side === 'left' ? (shell.left ? t('收起图层') : t('展开图层')) : (shell.right ? t('收起属性栏') : t('展开属性栏'));
    return <Btn title={title} onClick={() => shell.toggle(side)}>{side === 'left' ? <LuPanelLeft /> : <LuPanelRight />}</Btn>;
};

export const LeftColumn: React.FC<{shell: Shell; editor: Editor; onStamp: (item: Component) => void}> = ({shell, editor, onStamp}) => {
    const [tab, setTab] = useState<'layers' | 'parts'>('layers');
    return (
        <Column side="left" shell={shell}>
            <div className="ve-bar" role="tablist">
                <button type="button" role="tab" className="ve-tab" aria-selected={tab === 'layers'} onClick={() => setTab('layers')}>{t('图层')}</button>
                <button type="button" role="tab" className="ve-tab" aria-selected={tab === 'parts'} onClick={() => setTab('parts')}>{t('组件')}</button>
                <span className="ve-gap" />
                <Fold side="left" shell={shell} />
            </div>
            {tab === 'layers' ? <Layers editor={editor} /> : <ComponentsPanel editor={editor} onStamp={onStamp} />}
        </Column>
    );
};

/* 撤销、画布、缩放 ---------------------------------------------------------- */

export interface ViewProps {
    zoom: number;
    zoomTo: (zoom: number) => void;
    fitAll: () => void;
    fitStage: () => void;
    posed: boolean;
    undo: () => void;
    redo: () => void;
    canUndo: boolean;
    canRedo: boolean;
}

const ZoomMenu: React.FC<ViewProps> = ({zoom, zoomTo, fitAll, fitStage, posed}) => {
    const stage = useStageFrame();
    const grid = useGrid();
    const rulers = useRulers();
    const snap = useSnapping();
    const {measuring, setMeasuring} = useModes();
    const [text, setText] = useState<string | null>(null);
    // 相机还没摆好时这个数没有意义，先空着。
    const now = posed ? `${Math.round(zoom * 100)}%` : '';
    return (
        <Fly title={t('缩放和视图')} className="ve-zoom" panel="is-zoom" label={<><span>{now}</span><LuChevronDown /></>}>
            {close => <>
                <div className="fly-zoom">
                    <button type="button" title={t('缩小')} onClick={() => zoomTo(zoom / 1.25)}><LuMinus /></button>
                    <input value={text ?? now} aria-label={t('缩放')} spellCheck={false} onFocus={e => e.currentTarget.select()}
                        onChange={e => setText(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Enter') e.currentTarget.blur();
                        }}
                        onBlur={e => {
                            const n = parseFloat(e.target.value);
                            setText(null);
                            if (n > 0 && e.target.value !== now) zoomTo(n / 100);
                        }} />
                    <button type="button" title={t('放大')} onClick={() => zoomTo(zoom * 1.25)}><LuPlus /></button>
                </div>
                <div className="fly-steps">
                    {[50, 100, 200, 400].map(n => <button key={n} type="button" data-fly-item="" onClick={() => zoomTo(n / 100)}>{n}%</button>)}
                </div>
                <hr />
                <Item icon={<LuMaximize />} onClick={() => {
                    close();
                    fitAll();
                }}>{t('适应内容')}</Item>
                <Item icon={icons.stage} onClick={() => {
                    close();
                    fitStage();
                }}>{t('适应舞台')}</Item>
                <hr />
                <Item check={stage.shown} onClick={stage.toggle}>{t('舞台框')}</Item>
                <Item check={grid.on} onClick={grid.toggle}>{t('网格')}</Item>
                <Item check={rulers.on} onClick={rulers.toggle}>{t('标尺')}</Item>
                <Item check={snap.on} onClick={snap.toggle}>{t('吸附')}</Item>
                <hr />
                <Item check={measuring} onClick={() => setMeasuring(!measuring)}>{t('测量长度和夹角')}</Item>
            </>}
        </Fly>
    );
};

const Undo: React.FC<ViewProps> = ({undo, redo, canUndo, canRedo}) => (
    <>
        <Btn title={t('撤销  Ctrl+Z')} off={!canUndo} onClick={undo}><LuUndo2 /></Btn>
        <Btn title={t('重做  Ctrl+Shift+Z')} off={!canRedo} onClick={redo}><LuRedo2 /></Btn>
    </>
);

/** 画布深浅：一颗按钮，点一下换一种。 */
const Backdrop: React.FC = () => {
    const {theme, toggle} = useCanvasTheme();
    return (
        <Btn title={theme === 'dark' ? t('画布换成浅色') : t('画布换成深色')} onClick={toggle}>
            {theme === 'dark' ? icons.moon : icons.sun}</Btn>
    );
};

/** 右栏最上面那一条。 */
export const TopBar: React.FC<{shell: Shell; view: ViewProps}> = ({shell, view}) => (
    <div className="ve-bar">
        <Undo {...view} />
        <span className="ve-gap" />
        <Backdrop />
        <ZoomMenu {...view} />
        <Fold side="right" shell={shell} />
    </div>
);

/* 工具条 ------------------------------------------------------------------ */

const LINES: (ToolId | 'shape' | 'insert')[][] = [
    ['select', 'node'], ['shape', 'pen', 'brush', 'eraser'], ['text', 'insert'], ['fill', 'eyedropper']
];
const iconOf = (id: ToolId): React.ReactNode => TOOLS.find(tool => tool.id === id)?.icon;

const ToolStrip: React.FC<{editor: Editor; pick: (id: ToolId) => void}> = ({editor, pick}) => {
    const {tool} = editor;
    /** 图形露在外面的是上次用过的那个。 */
    const [shape, setShape] = useState<ToolId>('rect');
    useEffect(() => {
        if (SHAPE_TOOLS.includes(tool)) setShape(tool);
    }, [tool]);
    const button = (id: ToolId): React.ReactNode =>
        <Btn key={id} title={toolTitle(id)} on={tool === id} onClick={() => pick(id)}>{iconOf(id)}</Btn>;
    const then = (close: () => void, id: ToolId) => (): void => {
        close();
        pick(id);
    };
    const paint = editor.style.fills[0];
    return (
        <div className="ve-tools" role="toolbar" aria-label={t('工具')}>
            {LINES.map((line, i) => (
                <React.Fragment key={line[0]}>
                    {i > 0 ? <i /> : null}
                    {line.map(id => {
                        if (id === 'shape') {
                            return <span key={id} className="ve-tool">
                                {button(shape)}
                                <Fly title={t('换一种形状')} className="ve-caret" align="center" label={<LuChevronDown />}>
                                    {close => <Strip value={tool} items={SHAPE_TOOLS.map(x => ({id: x, icon: iconOf(x), title: toolTitle(x)}))}
                                        onPick={x => then(close, x)()} />}
                                </Fly>
                            </span>;
                        }
                        if (id === 'insert') {
                            return <span key={id} className="ve-tool">
                                <Btn title={t('插入图片或视频')} on={tool === 'bitmap'} onClick={() => pick('image')}><LuImagePlus /></Btn>
                                <Fly title={t('更多插入方式')} className="ve-caret" align="start" label={<LuChevronDown />}>
                                    {close => <>
                                        <Item icon={<LuImage />} onClick={then(close, 'image')}>{t('图片或视频…')}</Item>
                                        <Item icon={icons.bitmap} hint={toolTitle('bitmap').split(/\s+/).pop()} onClick={then(close, 'bitmap')}>{t('空白位图')}</Item>
                                    </>}
                                </Fly>
                            </span>;
                        }
                        return button(id);
                    })}
                </React.Fragment>
            ))}
            <i />
            <CurrentColour value={paint?.kind === 'solid' ? paint.colour : 'transparent'} onChange={editor.setCurrentColour} />
        </div>
    );
};

/** 手上这个工具的设置；没有就是 null。 */
export const toolOptions = (editor: Editor): React.ReactNode => {
    const {tool} = editor;
    if (tool === 'node') return <div className="p2-nodebar p2-ctx"><NodeTools editor={editor} /></div>;
    if (tool === 'brush' || tool === 'eraser') return <PaintBar editor={editor} />;
    if (tool === 'pen') return <PenBar editor={editor} />;
    if (tool === 'fill') return <BucketBar editor={editor} />;
    return SHAPE_TOOLS.includes(tool) ? <ShapeBar editor={editor} /> : null;
};

/** 画布上面那一条：左边那颗、工具、右边那组。右栏开着时它自己有撤销和缩放，这里就只剩工具。 */
export const Lane: React.FC<{
    shell: Shell; editor: Editor; view: ViewProps; pick: (id: ToolId) => void; bare: boolean;
}> = ({shell, editor, view, pick, bare}) => {
    const stop = useCallback((e: React.PointerEvent) => e.stopPropagation(), []);
    return (
        <div className={`ve-lane${shell.stacked ? ' is-stacked' : ''}`}>
            <div className="ve-lane-left">
                {shell.left || bare ? null : <div className="ve-card" onPointerDown={stop}><Fold side="left" shell={shell} /></div>}
            </div>
            <div className="ve-lane-mid">
                <div className="ve-card is-tools" onPointerDown={stop}><ToolStrip editor={editor} pick={pick} /></div>
                {shell.right ? null : <div className="ve-under" onPointerDown={stop}>{toolOptions(editor)}</div>}
                <div className="ve-under" onPointerDown={stop}><ModeBar /></div>
            </div>
            <div className="ve-lane-right">
                {shell.right ? null : <div className="ve-card" onPointerDown={stop}>
                    <Undo {...view} /><Backdrop /><ZoomMenu {...view} />{bare ? null : <Fold side="right" shell={shell} />}
                </div>}
            </div>
        </div>
    );
};
