import React, {useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {LuEye, LuEyeOff, LuLock, LuLockOpen} from 'react-icons/lu';
import {
    NodeId, SceneNode, findNode, groupNode, parentOf, pathTo, updateNode
} from '../model/doc';
import {moveNode} from '../model/commands';
import ContextMenu, {type Item as MenuItem} from './ContextMenu';
import {Editor, heldByOthers, onPaintLocks, paintLocks} from './useEditor';
import {LayerMark, layerName, numberLayers} from './LayerMark';
import {layerNames} from '@/gameUI/costume';
import {t} from '@/i18n';

/**
 * 图层树。
 *
 * 顺序跟画布上的层叠反着：列表最上面是画布最前面的东西，这是所有图层面板的
 * 惯例，也是人对「上面」的直觉 —— 文档里 children[0] 画在最底下，所以这里倒
 * 过来显示。
 */

/** 拖着一层悬在另一行上时，落下去会到哪：它前面一层、后面一层，还是放进这个组。 */
type Place = 'above' | 'below' | 'into';

/** 拖着的时候落点在哪：某一行的某一截、列表底下的空白（放到最后面），或者 null（列表外，放手不动）。 */
type Over = {id: NodeId; place: Place} | 'end' | null;

interface Dnd {
    dragId: NodeId | null;
    over: Over;
    /** 在一行上按下：挪过几像素才算开始拖，没挪就是普通的点击。 */
    press: (e: React.PointerEvent<HTMLElement>, id: NodeId) => void;
}

/** 按下之后挪多远才算拖，免得点一下手抖就变成换位。 */
const DRAG_SLOP = 4;
/** 拖到列表上下边这么近时自动滚。 */
const EDGE = 24;

/**
 * 指针在这一行的哪一截。组分三截（上 1/4 放前面、下 1/4 放后面、中间放进组里），
 * 别的两截 —— 图形里放不进东西。
 */
const placeAt = (row: HTMLElement, clientY: number, group: boolean): Place => {
    const box = row.getBoundingClientRect();
    const f = (clientY - box.top) / Math.max(1, box.height);
    if (group) {
        return f < 0.25 ? 'above' : f > 0.75 ? 'below' : 'into';
    }
    return f < 0.5 ? 'above' : 'below';
};

const Row: React.FC<{
    node: SceneNode;
    depth: number;
    editor: Editor;
    open: Set<NodeId>;
    setOpen: (next: Set<NodeId>) => void;
    dnd: Dnd;
    /** 正在改名的那一层。放在外面管，右键菜单里的「重命名」也要能让某一行进改名。 */
    renamingId: NodeId | null;
    setRenamingId: (id: NodeId | null) => void;
    onMenu: (at: {x: number; y: number}, id: NodeId) => void;
    /** 界面造型里每一层运行时的名字：积木按它找控件，所以照原样显示。 */
    names: Map<NodeId, string> | null;
    /** 它外面的组选中了。 */
    inside: boolean;
}> = ({node, depth, editor, open, setOpen, dnd, renamingId, setRenamingId, onMenu, names, inside}) => {
    const selected = editor.selection.includes(node.id);
    const name = layerName(node, names);
    const isGroup = node.kind === 'group';
    const expanded = open.has(node.id);
    const renaming = renamingId === node.id;
    const setRenaming = (on: boolean): void => setRenamingId(on ? node.id : null);
    /** 按了 Esc：接下来那个 blur 不算数。 */
    const renameCancelled = useRef(false);
    /*
     * 哪一层都能拖，跨组也行（见 commands 的 moveNode）。
     *
     * 以前只让顶层拖 —— 可导入的造型通常整张是一个大组，看得见的图层全在组里，结果
     * 一层都拖不动。改名的时候不拖：输入框里选字的拖动会变成拖图层。协作里别人正拿着的
     * 也不拖（见 useEditor 的 heldByOthers）。
     */
    const draggable = !renaming && !heldByOthers(editor.doc, node.id);
    const over = dnd.over && dnd.over !== 'end' && dnd.over.id === node.id && dnd.dragId !== node.id
        ? dnd.over.place
        : null;

    const set = (patch: Partial<SceneNode>): void => {
        editor.setDoc(updateNode(editor.doc, node.id, n => ({...n, ...patch} as SceneNode)));
    };

    return (
        <>
            <div
                className={`p2-layer${selected ? ' is-on' : inside ? ' is-inside' : ''}${editor.hover === node.id ? ' is-hover' : ''}${
                    node.hidden ? ' is-hidden' : ''}${over ? ` is-drop-${over}` : ''}${
                    dnd.dragId === node.id ? ' is-lifted' : ''}`}
                data-layer-id={node.id}
                data-layer-group={isGroup ? '1' : undefined}
                style={{paddingLeft: `calc(${4 + (depth * 16)}px * var(--g-ui, 1))`}}
                onPointerDown={draggable ? e => dnd.press(e, node.id) : undefined}
                onClick={e => {
                    if (e.shiftKey) {
                        editor.setSelection(selected
                            ? editor.selection.filter(id => id !== node.id)
                            : [...editor.selection, node.id]);
                    } else {
                        editor.setSelection([node.id]);
                    }
                }}
                onPointerEnter={() => editor.setHover(node.id)}
                onPointerLeave={() => editor.setHover(null)}
                onDoubleClick={() => setRenaming(true)}
                onContextMenu={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    // 右键没选中的那一层：先选它，菜单里的命令都是对选中的。
                    if (!selected) {
                        editor.setSelection([node.id]);
                    }
                    onMenu({x: e.clientX, y: e.clientY}, node.id);
                }}
            >
                {isGroup ? (
                    <button
                        type="button"
                        className={`p2-caret${expanded ? ' is-open' : ''}`}
                        onClick={e => {
                            e.stopPropagation();
                            const next = new Set(open);
                            if (expanded) {
                                next.delete(node.id);
                            } else {
                                next.add(node.id);
                            }
                            setOpen(next);
                        }}
                    >
                        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                            <path
                                d="M3.5 2l3 3-3 3"
                                fill="none" stroke="currentColor" strokeWidth="1.4"
                                strokeLinecap="round" strokeLinejoin="round"
                            />
                        </svg>
                    </button>
                ) : <span className="p2-caret-space" />}

                <span className="p2-layer-icon"><LayerMark node={node} role={editor.doc.costumeUI?.layers[node.id]?.kind as string | undefined} /></span>

                {renaming ? (
                    <input
                        className="p2-layer-rename"
                        autoFocus
                        defaultValue={name}
                        onClick={e => e.stopPropagation()}
                        onKeyDown={e => {
                            e.stopPropagation();
                            if (e.key === 'Enter') {
                                // 改名不受「正在编辑哪一层」限制，见 useEditor 的 renameNode。
                                const next = (e.target as HTMLInputElement).value;
                                // 没改就不写：把「路径 3」这种自动名字存成真名字，它就再也不会跟着变了。
                                if (next !== name) editor.renameNode(node.id, next);
                                // 卸载时还会补一个 blur，那一份闭包里的文档是改名前的，别再写一次。
                                renameCancelled.current = true;
                                setRenaming(false);
                            }
                            if (e.key === 'Escape') {
                                // 输入框卸载时浏览器还会补一个 blur，别让它把放弃的名字写进去。
                                renameCancelled.current = true;
                                setRenaming(false);
                            }
                        }}
                        onBlur={e => {
                            if (renameCancelled.current) {
                                renameCancelled.current = false;
                            } else if (e.target.value !== name) {
                                editor.renameNode(node.id, e.target.value);
                            }
                            setRenaming(false);
                        }}
                    />
                ) : (
                    <span className="p2-layer-name">{name}</span>
                )}

                <button
                    type="button"
                    className={`p2-layer-btn${node.hidden ? ' is-active' : ''}`}
                    title={node.hidden ? t('显示') : t('隐藏')}
                    onClick={e => {
                        e.stopPropagation();
                        set({hidden: !node.hidden});
                    }}
                >
                    {node.hidden ? <LuEyeOff size={14} /> : <LuEye size={14} />}
                </button>
                <button
                    type="button"
                    className={`p2-layer-btn${node.locked ? ' is-active' : ''}`}
                    title={node.locked ? t('解锁') : t('锁定')}
                    onClick={e => {
                        e.stopPropagation();
                        set({locked: !node.locked});
                    }}
                >
                    {node.locked ? <LuLock size={13} /> : <LuLockOpen size={13} />}
                </button>
            </div>
            {isGroup && expanded
                ? [...node.children].reverse().map(child => (
                    <Row
                        key={child.id}
                        node={child}
                        depth={depth + 1}
                        editor={editor}
                        open={open}
                        setOpen={setOpen}
                        dnd={dnd}
                        renamingId={renamingId}
                        setRenamingId={setRenamingId}
                        onMenu={onMenu}
                        names={names}
                        inside={inside || selected}
                    />
                ))
                : null}
        </>
    );
};

const Layers: React.FC<{editor: Editor}> = ({editor}) => {
    const [open, setOpen] = useState<Set<NodeId>>(() => new Set());
    const [dragId, setDragId] = useState<NodeId | null>(null);
    const [over, setOver] = useState<Over>(null);
    const [renamingId, setRenamingId] = useState<NodeId | null>(null);
    /** 右键菜单开在哪、指着哪一层。 */
    const [menu, setMenu] = useState<{at: {x: number; y: number}; id: NodeId | null} | null>(null);
    const list = [...editor.doc.children].reverse();
    const names = useMemo(() => {
        numberLayers(editor.doc);
        return editor.doc.costumeUI ? layerNames(editor.doc) : null;
    }, [editor.doc]);
    // 协作里谁拿着哪几个图形变了，拖不拖得动跟着变。
    useSyncExternalStore(onPaintLocks, paintLocks);

    const listRef = useRef<HTMLDivElement>(null);
    // 只有选区真的换了才滚一次；不然用户手翻列表时每次重渲染都会被拽回去。
    const wantScroll = useRef(false);
    const selKey = editor.selection.join(',');

    useEffect(() => {
        wantScroll.current = true;
        // 选中的东西要是藏在折起来的组里，先把祖先展开，不然没有行可以滚过去。
        setOpen(prev => {
            const trail = editor.selection.length
                ? pathTo(editor.doc.children, editor.selection[0])
                : null;
            if (!trail || trail.length < 2) {
                return prev;
            }
            const next = new Set(prev);
            for (const node of trail.slice(0, -1)) {
                next.add(node.id);
            }
            return next.size === prev.size ? prev : next;
        });
        // doc 也在依赖里的话，随便改个颜色都会重滚一次，所以只认选区。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selKey]);

    // 展开祖先会多渲染一轮，所以找不到行就把标记留着下一轮再试。
    useEffect(() => {
        const root = listRef.current;
        if (!wantScroll.current || !root || editor.selection.length === 0) {
            return;
        }
        const want = new Set(editor.selection);
        const rows = Array.from(root.querySelectorAll<HTMLElement>('[data-layer-id]'));
        const hit = rows.find(row => want.has(row.dataset.layerId as NodeId));
        if (hit) {
            wantScroll.current = false;
            hit.scrollIntoView({block: 'nearest'});
        }
    });

    /** 窗口上的监听器是按下那一刻挂的，读文档要读最新的那份。 */
    const editorRef = useRef(editor);
    editorRef.current = editor;

    /** 放手：落到某一行的某一截，或者列表底下（放到最底下、顶层 —— 从组里拖出来最直接的一条路）。 */
    const drop = (dragged: NodeId, at: Over): void => {
        const ed = editorRef.current;
        const doc = ed.doc;
        if (at === 'end') {
            const bottom = doc.children[0];
            if (bottom && bottom.id !== dragged) {
                const next = moveNode(doc, dragged, bottom.id, 'below');
                if (next !== doc) {
                    ed.setDoc(next, [dragged]);
                }
            }
            return;
        }
        if (!at) {
            return;
        }
        const {id, place} = at;
        // 放进去的那个组此刻在别人手里（协作）：不动。
        const into = place === 'into' ? id : parentOf(doc, id);
        if (!(into && heldByOthers(doc, into))) {
            const next = moveNode(doc, dragged, id, place);
            if (next !== doc) {
                // 挪完它还是选中的那个 —— 接着拖、接着改都不用再点一次。
                ed.setDoc(next, [dragged]);
                if (place === 'into') {
                    setOpen(prev => new Set(prev).add(id));
                }
            }
        }
    };

    /*
     * 拖图层用指针事件自己做，不用 HTML5 拖放。
     *
     * HTML5 拖放的光标归系统管：Windows 上拖着的时候是「箭头 + 虚线框」，CSS 的
     * cursor 和 dropEffect 都改不了它（反馈 #58）。自己跟指针，拖着的那一路光标是
     * 抓着东西的手（按下的那一行捕获了指针，光标跟着它的 grabbing 走）。
     */
    const press = (e: React.PointerEvent<HTMLElement>, id: NodeId): void => {
        // 触屏的 pointerdown 常报 button: -1；右键、中键不拖。
        if (e.button > 0) {
            return;
        }
        // 行里的小按钮（展开、显示、锁定）和改名框自己管自己的指针。
        if ((e.target as HTMLElement).closest('button, input')) {
            return;
        }
        const row = e.currentTarget;
        const pointerId = e.pointerId;
        const startX = e.clientX;
        const startY = e.clientY;
        let lifted = false;
        let at: Over = null;
        let lastX = startX;
        let lastY = startY;
        let scrolling = 0;

        const aim = (x: number, y: number): void => {
            const list = listRef.current;
            const hit = document.elementFromPoint(x, y);
            let next: Over = null;
            if (list && hit && list.contains(hit)) {
                const target = hit.closest<HTMLElement>('[data-layer-id]');
                next = target && list.contains(target)
                    ? {
                        id: target.dataset.layerId as NodeId,
                        place: placeAt(target, y, target.dataset.layerGroup === '1')
                    }
                    : 'end';
            }
            at = next;
            setOver(prev => {
                if (prev === next) {
                    return prev;
                }
                if (prev && next && prev !== 'end' && next !== 'end' &&
                    prev.id === next.id && prev.place === next.place) {
                    return prev;
                }
                return next;
            });
        };
        // 拖到列表上下沿：一帧滚一点，原生拖放自带的那个自动滚动不能丢。
        const autoScroll = (): void => {
            scrolling = 0;
            const list = listRef.current;
            if (!lifted || !list) {
                return;
            }
            const box = list.getBoundingClientRect();
            const step = lastY < box.top + EDGE ? -6 : lastY > box.bottom - EDGE ? 6 : 0;
            if (step && lastY > box.top - EDGE && lastY < box.bottom + EDGE) {
                const was = list.scrollTop;
                list.scrollTop += step;
                if (list.scrollTop !== was) {
                    aim(lastX, lastY);
                    scrolling = window.requestAnimationFrame(autoScroll);
                }
            }
        };
        const move = (ev: PointerEvent): void => {
            if (ev.pointerId !== pointerId) {
                return;
            }
            if (!lifted) {
                if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < DRAG_SLOP) {
                    return;
                }
                lifted = true;
                try {
                    // 捕获之后光标跟着这一行走（拖着时是 grabbing），拖出面板也不断线。
                    row.setPointerCapture(pointerId);
                } catch {
                    /* 有的输入源不给捕获，监听器挂在 window 上照样能拖。 */
                }
                setDragId(id);
            }
            lastX = ev.clientX;
            lastY = ev.clientY;
            aim(ev.clientX, ev.clientY);
            if (!scrolling) {
                scrolling = window.requestAnimationFrame(autoScroll);
            }
        };
        const finish = (commit: boolean): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            window.removeEventListener('pointercancel', cancel);
            window.removeEventListener('keydown', key, true);
            if (scrolling) {
                window.cancelAnimationFrame(scrolling);
            }
            if (!lifted) {
                return;
            }
            try {
                row.releasePointerCapture(pointerId);
            } catch {
                /* 已经松开了。 */
            }
            // 拖完松手还会补一个 click：别让它把选区改成指针底下那一行。
            const swallow = (ce: MouseEvent): void => {
                ce.stopPropagation();
                ce.preventDefault();
            };
            window.addEventListener('click', swallow, {capture: true, once: true});
            window.setTimeout(() => window.removeEventListener('click', swallow, true), 0);
            if (commit) {
                drop(id, at);
            }
            setDragId(null);
            setOver(null);
        };
        const up = (ev: PointerEvent): void => {
            if (ev.pointerId === pointerId) {
                finish(true);
            }
        };
        const cancel = (ev: PointerEvent): void => {
            if (ev.pointerId === pointerId) {
                finish(false);
            }
        };
        // 拖到一半按 Esc：放弃这次拖动，原地不动。
        const key = (ev: KeyboardEvent): void => {
            if (ev.key === 'Escape' && lifted) {
                ev.preventDefault();
                ev.stopPropagation();
                finish(false);
            }
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
        window.addEventListener('keydown', key, true);
    };

    const dnd: Dnd = {dragId, over, press};

    /** 右键某一层时菜单最前面那几项：只对这一层才有意义的。 */
    const layerItems = (id: NodeId): MenuItem[] => {
        const node = findNode(editor.doc, id);
        if (!node) {
            return [];
        }
        const set = (patch: Partial<SceneNode>): void =>
            editor.setDoc(updateNode(editor.doc, id, n => ({...n, ...patch} as SceneNode)));
        // 这几项直接改这一层，不经过选中；协作里别人正拿着它时点不动。
        const held = heldByOthers(editor.doc, id);
        return [
            // 图层一多，画布上很难双击到压在下面的那张位图（#801）。动图 / 视频不能改像素（见 useEditor 双击那段）。
            ...(node.kind === 'raster' && !node.media ? [{
                label: t('编辑位图'),
                off: held || node.hidden || node.locked,
                run: () => editor.enterBitmap(id)
            }] : []),
            {label: t('重命名'), off: held, run: () => setRenamingId(id)},
            {label: node.hidden ? t('显示') : t('隐藏'), off: held, run: () => set({hidden: !node.hidden})},
            {label: node.locked ? t('解锁') : t('锁定'), off: held, run: () => set({locked: !node.locked})}
        ];
    };

    const createGroup = (): void => {
        const node = groupNode([]);
        // 组就是图层树里的文件夹，走编辑器提交以沿用撤销与协作同步。
        editor.setDoc({...editor.doc, children: [...editor.doc.children, node]}, [node.id]);
        setOpen(prev => new Set([...prev, node.id]));
        setRenamingId(node.id);
    };

    return (
        <div
            className="p2-layers"
            onContextMenu={e => {
                e.preventDefault();
                // 图层行有自己的菜单；只有空白区才使用不指向任何图层的菜单。
                if ((e.target as Element).closest('[data-layer-id]')) return;
                editor.setSelection([]);
                setMenu({at: {x: e.clientX, y: e.clientY}, id: null});
            }}
        >
            <div
                ref={listRef}
                className={`p2-layers-list${dragId ? ' is-dragging' : ''}${dragId && over === 'end' ? ' is-drop-end' : ''}`}
            >
                {list.length === 0 ? (
                    <div className="p2-hint p2-hint-tight">{t('暂无内容。')}</div>
                ) : list.map(node => (
                    <Row
                        key={node.id}
                        node={node}
                        depth={0}
                        editor={editor}
                        open={open}
                        setOpen={setOpen}
                        dnd={dnd}
                        renamingId={renamingId}
                        setRenamingId={setRenamingId}
                        onMenu={(at, id) => setMenu({at, id})}
                        names={names}
                        inside={false}
                    />
                ))}
            </div>
            {/* 跟画布上右键是同一份菜单（删除、编组、复制……），前面多几项只对这一层的。 */}
            <ContextMenu
                editor={editor}
                at={menu?.at ?? null}
                onClose={() => setMenu(null)}
                extra={menu ? (menu.id === null ? [
                    {label: t('新建文件夹'), run: createGroup}
                ] : layerItems(menu.id)) : undefined}
            />
        </div>
    );
};

export default Layers;
