import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {LuBox, LuCylinder, LuPenTool} from 'react-icons/lu';
import {partsFromFile, isModelFile} from '../io/importer';
import type {Picture} from '../io/pictures';
import {canHollow, firstLayer, makePart, putLayer, round, setFaces, wallFor} from '../model/edit';
import {Layer, Part, V3, add, cross, dot, flipX, isRound, local, scaled, settle, sub} from '../model/geometry';
import type {Lens} from '../model/lens';
import {followCostumeDrag} from './costumeDrag';
import {groundCells, hoverCubes} from './cubes';
import {
    HINTS, dragHandle, dragLamp, dragLayer, dragLift, dragPoint, dragTurn, handleAt, layerHandles, planeAt, press, snapped
} from './gestures';
import {Gesture, NONE, Sel, SolidSession, Tool, isShapeTool} from './session';
import {View} from './view';
import {t, tm} from '@/i18n';
import {ASSET_MIME, hasAssetType} from '@/library/dnd';
import {toast} from '@/ui/toast';
import {targetById} from '@/vm/engine';

/** 中间那块画面：模型、手柄、指针和拖放。 */

const at2 = (lens: Lens, p: V3): string => lens.project(p).map(n => n.toFixed(1)).join();

/** 掏空工具指着一个面时，先画出会挖开的口子。 */
const mouthOf = (session: SolidSession): V3[] | null => {
    const {tool, over} = session.state;
    const body = tool === 'hollow' && over && !session.gesture ? session.scene.placed.get(over.part) : null;
    if (!body || !over || !canHollow(body, over.face)) {
        return null;
    }
    const pit = settle(makePart(body.kind, '', {cut: body.id, wall: wallFor(body, over.face), on: over.face, size: [1, 1, 1]}), [body]);
    const [a, b] = [pit.size[0] / 2, pit.size[1] / 2];
    const ring: V3[] = pit.path ? pit.path.map(([x, y]) => [x, y, 0]) :
        isRound(pit.kind) ? Array.from({length: 48}, (_, i) => [Math.cos(i * Math.PI / 24) * a, Math.sin(i * Math.PI / 24) * b, 0]) :
            [[-a, -b, 0], [a, -b, 0], [a, b, 0], [-a, b, 0]];
    return ring.map(p => (over.flip ? flipX(local(pit, p)) : local(pit, p)));
};

/** 选中一个形体时的手柄。 */
const Handles: React.FC<{session: SolidSession; part: Part; grab: (e: React.PointerEvent, start: (x: number, y: number) => Gesture | null) => void; host: React.RefObject<HTMLDivElement>}> =
    ({session, part, grab, host}) => {
        const {lens, state: {sel}} = session;
        const see = (p: V3): V3 => (sel.flip ? flipX(p) : p);
        const corner = useRef(0);
        const top = local(part, [0, 0, part.size[2]]);
        const [low, high] = [20, 52].map(n => lens.project(see(add(top, part.axes[2], n / lens.scale))));
        const lean = (Math.atan2(high[1] - low[1], high[0] - low[0]) * 180) / Math.PI;
        const out = 20 / lens.scale;
        const spots = ([[1, -1], [-1, -1], [1, 1], [-1, 1]] as const).map(([a, b]) => lens.project(see(local(part, [a * ((part.size[0] / 2) + out), b * ((part.size[1] / 2) + out), 0]))));
        // 旋转手柄放在底面一角。那一角被舞台小窗、面板盖住就换一角；拖的时候不换
        const box = host.current?.getBoundingClientRect();
        if (!session.gesture && box) {
            corner.current = Math.max(0, spots.findIndex(([x, y]) => host.current?.contains(document.elementFromPoint(x + box.left, y + box.top))));
        }
        const dots = ([[0, -1], [0, 1], [1, -1], [1, 1], [2, 1]] as const).filter(([dir]) => part.kind !== 'card' || dir !== 1);
        return (
            <>
                {part.cut ? null : <g className="se-lift" onPointerDown={e => grab(e, (x, y) => dragLift(session, x, y))}>
                    <title>{t('抬高、放低')}</title>
                    <line x1={low[0]} y1={low[1]} x2={high[0]} y2={high[1]} /><line className="se-fat" x1={low[0]} y1={low[1]} x2={high[0]} y2={high[1]} />
                    <polygon points="-5,2 5,2 0,-8" transform={`translate(${high[0]} ${high[1]}) rotate(${lean + 90})`} />
                </g>}
                {part.kind === 'outline' && part.path ? part.path.map(([x, y], i) => {
                    const [px, py] = lens.project(see(local(part, [x, y, part.size[2]])));
                    return <g key={`p${i}`} className="se-corner" data-point={i} onPointerDown={e => grab(e, () => dragPoint(session, i))}>
                        <circle className="se-fat" cx={px} cy={py} r={9} /><rect x={px - 3.5} y={py - 3.5} width={7} height={7} rx={1} /></g>;
                }) : null}
                {dots.map(([dir, side]) => {
                    const p = see(handleAt(part, dir, side));
                    const way = see(scaled(part.axes[dir], side));
                    const far = !part.cut && dot(sub(lens.from, p), way) <= 0;
                    const [x, y] = lens.project(p);
                    return <g key={`${dir}${side}`} className={`se-dot${far ? ' is-far' : ''}`} data-handle={`${dir}${side}`} onPointerDown={e => grab(e, (sx, sy) => dragHandle(session, dir, side, sx, sy))}>
                        <title>{t('拖住这一侧拉长、缩短')}</title><circle className="se-fat" cx={x} cy={y} r={12} /><circle cx={x} cy={y} r={5} /></g>;
                })}
                {part.wall === undefined ? <g className="se-turn" transform={`translate(${spots[corner.current].join(' ')})`} onPointerDown={e => grab(e, (x, y) => dragTurn(session, x, y))}>
                    <title>{t('旋转')}</title><circle r={11} /><path d="M-4.2,-2.4 A4.8,4.8 0 1 1 -4.4,2 M-4.6,-5.6 V-2 H-1" /></g> : null}
            </>
        );
    };

/** 正在调的贴图的框。 */
const LayerFrame: React.FC<{session: SolidSession; part: Part; layer: Layer; grab: (e: React.PointerEvent, start: (x: number, y: number) => Gesture | null) => void}> = ({session, part, layer, grab}) => {
    const {lens, state: {sel}} = session;
    const surf = session.scene.surfs(part.id)[sel.face ?? ''];
    const handles = surf && !surf.mapped ? layerHandles(session, layer, surf) : null;
    if (!handles) {
        return null;
    }
    const spot = ([u, v]: [number, number]): [number, number] => {
        const p = local(part, surf.at(u, v));
        return lens.project(sel.flip ? flipX(p) : p);
    };
    const {corners} = handles;
    // 圆的面上框要跟着弯
    const pieces = surf.curved ? 14 : 1;
    const edge = corners.flatMap(([u, v], i) => {
        const [u2, v2] = corners[(i + 1) % 4];
        return Array.from({length: pieces}, (_, k) => spot([u + (((u2 - u) * k) / pieces), v + (((v2 - v) * k) / pieces)]));
    });
    const [middle, turn] = [spot(handles.middle), spot(handles.turn)];
    return (
        <g className="se-frame">
            <polygon points={edge.map(p => p.map(n => n.toFixed(1)).join()).join(' ')} />
            <line x1={middle[0]} y1={middle[1]} x2={turn[0]} y2={turn[1]} />
            {corners.map((corner, i) => {
                const [x, y] = spot(corner);
                return <g key={i} data-corner={i} onPointerDown={e => grab(e, (sx, sy) => dragLayer(session, sx, sy, 'scale'))}>
                    <title>{t('缩放贴图')}</title><circle className="se-fat" cx={x} cy={y} r={12} /><rect x={x - 4.5} y={y - 4.5} width={9} height={9} rx={1.5} /></g>;
            })}
            <g className="is-turn" onPointerDown={e => grab(e, (x, y) => dragLayer(session, x, y, 'turn'))}>
                <title>{t('旋转贴图')}</title><circle className="se-fat" cx={turn[0]} cy={turn[1]} r={12} /><circle cx={turn[0]} cy={turn[1]} r={5} /></g>
        </g>
    );
};

const SIDES = [
    {name: tm('正', '视图'), n: [0, -1, 0], right: [1, 0, 0], yaw: 0, pitch: 0}, {name: tm('背', '视图'), n: [0, 1, 0], right: [-1, 0, 0], yaw: Math.PI, pitch: 0},
    {name: tm('右', '视图'), n: [1, 0, 0], right: [0, 1, 0], yaw: Math.PI / 2, pitch: 0}, {name: tm('左', '视图'), n: [-1, 0, 0], right: [0, -1, 0], yaw: -Math.PI / 2, pitch: 0},
    {name: tm('顶', '视图'), n: [0, 0, 1], right: [1, 0, 0], yaw: 0, pitch: 1.55}
] as Array<{name: string; n: V3; right: V3; yaw: number; pitch: number}>;
/** 右上角的方块：点一个面就从那边正对着看。 */
export const ViewCube: React.FC<{session: SolidSession}> = ({session}) => {
    const {lens, state: {eye}} = session;
    const at = (p: V3): string => `${36 + (dot(p, lens.right) * 19)},${36 - (dot(p, lens.up) * 19)}`;
    return (
        <div className="se-cube">
            <svg width="72" height="72" viewBox="0 0 72 72">
                {SIDES.filter(({n}) => dot(n, lens.forward) < -0.02).map(({name, n, right, yaw, pitch}) => {
                    const up = cross(n, right);
                    const corner = (a: number, b: number): V3 => add(add(n, right, a), up, b);
                    return <g key={name} onClick={() => session.fly({yaw, pitch, flat: true})}>
                        <polygon points={[corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)].map(at).join(' ')} />
                        <text transform={`matrix(${dot(right, lens.right)} ${-dot(right, lens.up)} ${-dot(up, lens.right)} ${dot(up, lens.up)} ${at(n)})`} dy="4.5">{t(name)}</text></g>;
                })}
            </svg>
            <button type="button" className={eye.flat ? 'is-on' : ''} title={t('回到斜着看')} onClick={() => session.fly({yaw: 0.42, pitch: 0.42, flat: false})}>{t('斜视')}</button>
        </div>
    );
};

const START: Array<{tool: Tool; name: string; icon: React.ReactNode}> = [
    {tool: 'box', name: tm('方块', '立体'), icon: <LuBox size={14} />}, {tool: 'cylinder', name: tm('圆柱'), icon: <LuCylinder size={14} />},
    {tool: 'outline', name: tm('画轮廓'), icon: <LuPenTool size={14} />}
];

export const Stage: React.FC<{session: SolidSession; targetId: string; readOnly: boolean; onMenu: (x: number, y: number, part: string | null) => void}> = ({session, targetId, readOnly, onMenu}) => {
    const {state, lens, part, layer} = session;
    const {tool, sel, size, over, guides, marks, note, lamp} = state;
    const host = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const view = useRef<View | null>(null);
    const [failed, setFailed] = useState(false);
    /** 按着鼠标。松手以后还没定下来的手势（拉高度）不按着也跟手。 */
    const down = useRef(false);
    const pressed = useRef<[number, number]>([0, 0]);
    const dragged = useRef<string | null>(null);
    const empty = session.shown.length === 0 && !session.gesture;

    useLayoutEffect(() => {
        const el = host.current as HTMLDivElement;
        const watch = new ResizeObserver(() => session.set({size: {width: Math.max(1, el.clientWidth), height: Math.max(1, el.clientHeight)}}));
        watch.observe(el);
        try {
            view.current = new View(canvas.current as HTMLCanvasElement);
            view.current.onRestored = () => session.set({});
        } catch {
            setFailed(true);
        }
        return () => {
            watch.disconnect();
            view.current?.dispose();
            view.current = null;
        };
    }, [session]);

    useLayoutEffect(() => {
        const [c, v] = [canvas.current, view.current];
        if (!c || !v || size.width < 2) {
            return;
        }
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const [w, h] = [Math.round(size.width * dpr), Math.round(size.height * dpr)];
        if (c.width !== w || c.height !== h) {
            c.width = w;
            c.height = h;
        }
        const css = getComputedStyle(c);
        const colour = (name: string, otherwise: string): string => {
            const value = css.getPropertyValue(name).trim();
            return /^#[0-9a-f]{6}/i.test(value) ? value : otherwise;
        };
        v.load(session.scene, session.pictures);
        const wholes = tool === 'select' || tool === 'voxel' || isShapeTool(tool);
        const hot = over && !session.gesture && tool !== 'voxel' && !(tool === 'select' && sel.ids.includes(over.part)) ? `${over.part}/${over.face}` : null;
        v.draw(lens, {ink: colour('--g-text', '#c8ccd4'), accent: colour('--g-accent', '#4c97ff'), dpr, mirror: state.mirror, selected: wholes && !(tool === 'voxel' && session.gesture) ? sel.ids : [], hot, lamp, cells: tool === 'voxel' ? groundCells(session) : null});
    });

    const where = (e: {clientX: number; clientY: number}): [number, number] => {
        const box = (host.current as HTMLDivElement).getBoundingClientRect();
        return [e.clientX - box.left, e.clientY - box.top];
    };
    const grab = (e: React.PointerEvent, start: (x: number, y: number) => Gesture | null): void => {
        if (e.button || readOnly) {
            return;
        }
        e.stopPropagation();
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        session.gesture = start(...where(e));
        down.current = session.gesture !== null;
    };
    const onDown = (e: React.PointerEvent): void => {
        const [x, y] = where(e);
        pressed.current = [x, y];
        (e.currentTarget as Element).setPointerCapture(e.pointerId);
        if (session.gesture) {
            // 正拉着高度时右键不转镜头，不然高度跟着乱跳
            if (!e.button && session.gesture.press?.(x, y)) {
                session.gesture = null;
            }
            return;
        }
        const gesture = press(session, x, y, e, readOnly);
        session.gesture = gesture;
        down.current = gesture !== null && !gesture.press;
    };
    const onMove = (e: React.PointerEvent): void => {
        const [x, y] = where(e);
        if (session.gesture) {
            if (down.current || session.gesture.press) {
                session.gesture.move(x, y, e);
            }
            return;
        }
        if (readOnly) {
            return;
        }
        if (tool === 'voxel') {
            spot.current = [x, y];
            hoverCubes(session, x, y, e);
            return;
        }
        const next = session.hit(x, y);
        if (isShapeTool(tool)) {
            const plane = planeAt(session, x, y, e.shiftKey);
            const got = plane && snapped(session, plane.p, plane, e);
            session.set({over: next, guides: got ? [[got.p], ...got.lines] : []});
        } else if (next?.part !== over?.part || next?.face !== over?.face || next?.flip !== over?.flip) {
            session.set({over: next});
        }
    };
    const onUp = (): void => {
        if (!down.current) {
            return;
        }
        down.current = false;
        const {gesture} = session;
        session.gesture = null;
        gesture?.up?.();
        session.set({});
    };
    /* 定高度时没按着鼠标，手会经过舞台小窗、造型条：那时整个窗口都跟手，点哪儿都算确定。 */
    const latest = useRef(where);
    latest.current = where;
    useEffect(() => {
        const free = (e: PointerEvent): boolean => Boolean(session.gesture?.press && e.target !== canvas.current && !(e.target as Element).closest?.('.p2-tools'));
        const move = (e: PointerEvent): void => {
            if (free(e)) {
                session.gesture?.move(...latest.current(e), e);
            }
        };
        const click = (e: PointerEvent): void => {
            if (free(e) && !e.button) {
                e.preventDefault();
                e.stopPropagation();
                if (session.gesture?.press?.(...latest.current(e))) {
                    session.gesture = null;
                }
            }
        };
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerdown', click, true);
        return () => {
            window.removeEventListener('pointermove', move, true);
            window.removeEventListener('pointerdown', click, true);
        };
    }, [session]);
    /* 搭方块时按下、松开 Ctrl / Alt 会换成别的工具，鼠标没动也要马上看得出来。 */
    const spot = useRef<[number, number] | null>(null);
    useEffect(() => {
        if (tool !== 'voxel' || readOnly) {
            return undefined;
        }
        const change = (e: KeyboardEvent): void => {
            if (['Control', 'Alt', 'Meta'].includes(e.key) && spot.current && !session.gesture) {
                hoverCubes(session, ...spot.current, e);
            }
        };
        window.addEventListener('keydown', change);
        window.addEventListener('keyup', change);
        return () => {
            window.removeEventListener('keydown', change);
            window.removeEventListener('keyup', change);
        };
    }, [session, tool, readOnly]);
    /* 滚轮要拦下浏览器的缩放，React 的监听拦不住。 */
    useEffect(() => {
        const el = canvas.current as HTMLCanvasElement;
        const onWheel = (e: WheelEvent): void => {
            e.preventDefault();
            const {eye: was} = session.state;
            session.set({eye: {...was, dist: Math.max(20, Math.min(3000, was.dist * (1.0012 ** e.deltaY)))}});
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, [session]);

    /* 从造型条拖图过来。拖的途中读不到内容，开始拖的那一刻记下是哪张。 */
    useEffect(() => {
        const begin = (e: DragEvent): void => {
            dragged.current = null;
            const raw = e.dataTransfer?.getData(ASSET_MIME);
            if (raw) {
                const {kind, fromTargetId, index} = JSON.parse(raw) as {kind: string; fromTargetId: string; index: number};
                dragged.current = kind === 'costume' && fromTargetId === targetId ? String(targetById(targetId)?.getCostumes()[index]?.id ?? '') || null : null;
            }
        };
        document.addEventListener('dragstart', begin);
        const stop = followCostumeDrag(() => host.current?.closest('.paint-panel') ?? null, () => host.current);
        return () => {
            document.removeEventListener('dragstart', begin);
            stop();
        };
    }, [targetId]);
    const dropAt = (e: React.DragEvent): {parts: Part[]; sel: Sel; tool: Tool} | null => {
        const picture: Picture | undefined = dragged.current ? session.pictures.get(dragged.current) : undefined;
        if (!picture) {
            return null;
        }
        const [x, y] = where(e);
        const hit = session.hit(x, y, session.still);
        const target = hit && session.still.placed.get(hit.part);
        if (hit && target && target.kind !== 'voxel') {
            const surfs = session.still.surfs(hit.part);
            let at = 0;
            const parts = setFaces(session.parts, hit.part, e.shiftKey ? Object.keys(surfs) : [hit.face], (face, name) => {
                const here = name === hit.face;
                const put = putLayer(face, firstLayer(picture, surfs[name], here ? hit.u : surfs[name].W / 2, here ? hit.v : surfs[name].H / 2));
                at = here ? put.at : at;
                return put.face;
            });
            return {parts, sel: {ids: [hit.part], face: hit.face, flip: hit.flip, layer: at}, tool: 'skin'};
        }
        const p = lens.onPlane(x, y, [0, 0, 0], [0, 0, 1]);
        if (!p) {
            return null;
        }
        // 落在空地上：立起来一张，两面都看得见
        const own: Layer = {costume: picture.id, x: 0, y: 0, sx: 1, sy: 1, r: 0};
        const made = makePart('card', picture.name, {
            id: 'dropped', at: [round(p[0], 2), round(p[1], 2), 0], size: [picture.width, 1, picture.height],
            faces: {front: {layers: [own]}, back: {layers: [{...own, sx: -1}]}}
        });
        return {parts: [...session.parts, made], sel: {...NONE, ids: ['dropped']}, tool: 'select'};
    };
    const onDrop = (e: React.DragEvent): void => {
        const file = [...e.dataTransfer.files].find(isModelFile);
        if (file && !readOnly) {
            e.preventDefault();
            e.stopPropagation();
            session.set({hint: null});
            partsFromFile(file, targetId).then(parts => session.commit([...session.parts, ...parts], {sel: {...NONE, ids: parts.map(({id}) => id)}, tool: 'select'}))
                .catch((error: Error) => toast.error(error.message));
            return;
        }
        const got = readOnly ? null : dropAt(e);
        session.preview(null);
        session.set({hint: null});
        if (got) {
            e.preventDefault();
            e.stopPropagation();
            const {id} = makePart('card', '');
            const rename = (one: string): string => (one === 'dropped' ? id : one);
            session.commit(got.parts.map(one => (one.id === 'dropped' ? {...one, id} : one)), {sel: {...got.sel, ids: got.sel.ids.map(rename)}, tool: got.tool, over: null});
            host.current?.closest<HTMLElement>('.se')?.focus({preventScroll: true});
        }
    };

    const mouth = mouthOf(session);
    const hint = state.hint ?? (tool === 'select' ? null : t(HINTS[tool] ?? tm('在地面或任意一个面上按住拖出底面；按住 Shift 锁定鼠标所在的平面')));
    return (
        <>
            <div className="se-world" ref={host} data-tool={tool} data-draws={isShapeTool(tool) || undefined}
                onDragOver={e => {
                    const model = e.dataTransfer.types.includes('Files');
                    if (readOnly || (!model && !hasAssetType(e, 'costume'))) {
                        return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    e.dataTransfer.dropEffect = 'copy';
                    if (!model) {
                        session.preview(dropAt(e)?.parts ?? null);
                    }
                    session.set({hint: model ? t('松手导入 .glb 或 .vox 模型') : t('松手贴到这个面上；按住 Shift 贴满整个形体')});
                }}
                onDragLeave={e => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                        session.preview(null);
                        session.set({hint: null});
                    }
                }}
                onDrop={onDrop}>
                <canvas ref={canvas} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
                    onPointerLeave={() => {
                        spot.current = null;
                        if (!session.gesture) {
                            session.set({over: null, marks: []});
                        }
                    }}
                    onDoubleClick={e => {
                        const hit = session.hit(...where(e));
                        if (hit && !readOnly && tool === 'select' && session.scene.placed.get(hit.part)?.kind === 'voxel') {
                            session.setTool('voxel');
                        }
                    }}
                    onContextMenu={e => {
                        e.preventDefault();
                        const [x, y] = where(e);
                        // 右键拖是转镜头，没挪才是要菜单
                        if (Math.hypot(x - pressed.current[0], y - pressed.current[1]) < 4 && !session.gesture?.press) {
                            onMenu(e.clientX, e.clientY, session.hit(x, y)?.part ?? null);
                        }
                    }} />
                <svg className="se-over" width={size.width} height={size.height} onPointerMove={e => down.current && onMove(e)} onPointerUp={onUp} onPointerCancel={onUp}>
                    {marks.map(({points, look, colour, twin}, i) => <polygon key={i} className={`se-mark is-${look}${twin ? ' is-twin' : ''}`} style={colour ? {fill: colour} : undefined} points={points.map(p => at2(lens, p)).join(' ')} />)}
                    {guides.map((points, i) => (points.length === 1 ?
                        <circle key={i} className="se-start" cx={lens.project(points[0])[0]} cy={lens.project(points[0])[1]} r={tool === 'outline' ? 5 : 4} /> :
                        <polyline key={i} className={`se-guide${tool === 'outline' && session.gesture ? ' is-path' : ''}`} points={points.map(p => at2(lens, p)).join(' ')} />))}
                    {tool === 'outline' && guides[0]?.length > 1 ? <circle className="se-start" cx={lens.project(guides[0][0])[0]} cy={lens.project(guides[0][0])[1]} r={5} /> : null}
                    {mouth ? <polygon className="se-mouth" points={mouth.map(p => at2(lens, p)).join(' ')} /> : null}
                    {tool === 'select' && part && !readOnly ? <Handles session={session} part={part} grab={grab} host={host} /> : null}
                    {tool === 'skin' && part && layer && !readOnly ? <LayerFrame session={session} part={part} layer={layer} grab={grab} /> : null}
                    {lamp ? <g className="se-lamp" transform={`translate(${lens.project(lamp).join(' ')})`} onPointerDown={e => grab(e, () => dragLamp(session))}>
                        <title>{t('拖动灯，看凹凸的效果')}</title><circle className="se-halo" r={18} /><circle r={7} /></g> : null}
                </svg>
                {note ? <div className="se-note" style={{left: note.x + 16, top: note.y + 14}}>{note.text}</div> : null}
                {failed ? <div className="se-empty"><b>{t('此浏览器不支持 WebGL 2')}</b></div> : empty && tool === 'select' && !readOnly ? (
                    <div className="se-empty"><b>{t('从一个形体开始')}</b><span>{t('选方块或圆柱，在地面上按住拖出底面，松手后上下移动定高度')}</span>
                        <div>{START.map(one => <button key={one.tool} type="button" className="p2-text-button" onClick={() => session.setTool(one.tool)}>{one.icon}{t(one.name)}</button>)}</div></div>
                ) : null}
            </div>
            <div className="p2-status">{hint ? <span className="p2-chip">{hint}</span> : null}</div>
        </>
    );
};
