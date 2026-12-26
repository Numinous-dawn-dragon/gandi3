import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {LuBox, LuCylinder, LuPenTool} from 'react-icons/lu';
import {partsFromFile, isModelFile} from '../io/importer';
import type {Picture} from '../io/pictures';
import {Source, costumeSource, heldMaterial, keepingWorn, librarySource, materialSource, MATERIAL_MIME} from '../io/sources';
import {canHollow, dropOf, makePart, putLayer, round, setFaces, wallFor} from '../model/edit';
import {Layer, Part, V3, add, cross, dot, flipX, isRound, local, settle} from '../model/geometry';
import {followCostumeDrag} from './costumeDrag';
import {groundCells, hoverCubes} from './cubes';
import {
    HINTS, dragLamp, dragLayer, footOf, layerHandles, planeAt, press, snapped, stampOf
} from './gestures';
import {Grab, Handles, at2} from './Handles';
import {layerFor, settled} from './Materials';
import {NONE, Sel, SolidSession, Tool, isShapeTool} from './session';
import {View} from './view';
import {t, tm} from '@/i18n';
import {hasAssetType, hasLibraryType, libEntryIdsOf, readAssetDrop, readLibraryDrop} from '@/library/dnd';
import {importDrop, type DroppedFile} from '@/library/dropFiles';
import {toast} from '@/ui/toast';
import {targetById} from '@/vm/engine';
import {uploadCostume} from '@/vm/upload';

/** 中间那块画面：模型、手柄、指针和拖放。 */

/** 手里拖着的图：本角色的造型只记编号；别处来的带着怎么收进来，picture 是先看个样子的那份。 */
interface Held {own: string | null; source: Source | null; picture: Picture | null}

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

/** 正在调的贴图的框。 */
const LayerFrame: React.FC<{session: SolidSession; part: Part; layer: Layer; grab: Grab}> = ({session, part, layer, grab}) => {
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
    const held = useRef<Held | null>(null);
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
        v.load(session.scene, session.looks);
        const wholes = tool === 'select' || tool === 'voxel' || isShapeTool(tool) || tool === 'hole';
        const hot = over && !session.gesture && tool !== 'voxel' && !(tool === 'select' && sel.ids.includes(over.part)) ? `${over.part}/${over.face}` : null;
        v.draw(lens, {ink: colour('--g-text', '#c8ccd4'), accent: colour('--g-accent', '#4c97ff'), dpr, mirror: state.mirror, selected: [...(wholes && !(tool === 'voxel' && session.gesture) ? sel.ids : []), ...(state.peek ? [state.peek] : [])], hot, lamp, cells: tool === 'voxel' ? groundCells(session) : null});
    });

    const where = (e: {clientX: number; clientY: number}): [number, number] => {
        const box = (host.current as HTMLDivElement).getBoundingClientRect();
        return [e.clientX - box.left, e.clientY - box.top];
    };
    const grab: Grab = (e, start) => {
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
        if (isShapeTool(tool) || tool === 'hole') {
            const plane = tool === 'hole' && !next ? null : planeAt(session, x, y, e.shiftKey);
            const got = plane && snapped(session, plane.p, plane, e);
            // 点一下会放在哪、多大，先画出来
            const foot = got && plane && isShapeTool(tool) && tool !== 'outline' ? [footOf(stampOf(session, tool, plane, got.p))] : [];
            session.set({over: next, guides: got ? [[got.p], ...got.lines, ...foot] : []});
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
            const box = el.getBoundingClientRect();
            session.zoom(e.clientX - box.left, e.clientY - box.top, 1.0012 ** e.deltaY);
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, [session]);

    /* 拖图过来：造型条、资源库、内置材质、别的角色的造型。拖的途中读不到内容，开始拖的那一刻记下是什么。 */
    useEffect(() => {
        const begin = (e: DragEvent): void => {
            held.current = null;
            const asset = readAssetDrop(e);
            const library = readLibraryDrop(e);
            const image = library && libEntryIdsOf(library, 'image')[0];
            if (asset?.kind === 'costume' && asset.fromTargetId === targetId) {
                held.current = {own: String(targetById(targetId)?.getCostumes()[asset.index]?.id ?? ''), source: null, picture: null};
                return;
            }
            const source = heldMaterial.id ? materialSource(heldMaterial.id, targetId) : image ? librarySource(image, targetId) :
                asset?.kind === 'costume' ? costumeSource(asset.fromTargetId, asset.index, targetId) : null;
            if (source) {
                const mine: Held = {own: null, source, picture: null};
                held.current = mine;
                source.look().then(picture => {
                    mine.picture = picture;
                }).catch(() => undefined);
            }
        };
        document.addEventListener('dragstart', begin);
        const stop = followCostumeDrag(() => host.current?.closest('.paint-panel') ?? null, () => host.current);
        return () => {
            document.removeEventListener('dragstart', begin);
            stop();
        };
    }, [targetId]);
    /** 正拖着的那张图，还没读好是 undefined。 */
    const inHand = (): Picture | undefined => {
        const {own, picture} = held.current ?? {};
        return (own ? session.pictures.get(own) : picture) ?? undefined;
    };
    const dropAt = (e: {clientX: number; clientY: number; shiftKey: boolean}, picture: Picture | undefined, tile?: number): {parts: Part[]; sel: Sel; tool: Tool} | null => {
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
                const put = putLayer(face, layerFor(picture, surfs[name], here ? hit.u : surfs[name].W / 2, here ? hit.v : surfs[name].H / 2, tile));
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
    const put = (got: ReturnType<typeof dropAt>): void => {
        if (got) {
            const {id} = makePart('card', '');
            const rename = (one: string): string => (one === 'dropped' ? id : one);
            session.commit(got.parts.map(one => (one.id === 'dropped' ? {...one, id} : one)), {sel: {...got.sel, ids: got.sel.ids.map(rename)}, tool: got.tool, over: null});
            host.current?.closest<HTMLElement>('.se')?.focus({preventScroll: true});
        }
    };
    /** 从电脑里拖来的文件：模型加进来，图片存成造型、贴到松手的那个面上。 */
    const take = async (files: DroppedFile[], at: {clientX: number; clientY: number; shiftKey: boolean}): Promise<void> => {
        const models = files.filter(({file}) => isModelFile(file));
        for (const {file} of models) {
            const {parts} = await keepingWorn(targetId, () => partsFromFile(file, targetId, files));
            session.commit([...session.parts, ...parts], {sel: {...NONE, ids: parts.map(({id}) => id)}, tool: 'select'});
        }
        const image = models.length > 0 ? null : files.find(({file}) => /\.(png|jpe?g|svg|webp|bmp)$/i.test(file.name));
        if (image) {
            const had = new Set((targetById(targetId)?.getCostumes() ?? []).map(({id}: {id: string}) => String(id)));
            await keepingWorn(targetId, () => uploadCostume(image.file, targetId));
            const fresh = (targetById(targetId)?.getCostumes() ?? []).find(({id}: {id: string}) => !had.has(String(id)));
            put(dropAt(at, await settled(session, targetId, fresh ? String(fresh.id) : null)));
        } else if (models.length === 0) {
            toast.error(t('这里可以拖入 .glb、.fbx、.obj、.vox 模型，或者当贴图用的图片'));
        }
    };
    const onDrop = (e: React.DragEvent): void => {
        const {clientX, clientY, shiftKey} = e;
        if (e.dataTransfer.types.includes('Files')) {
            // 不拦下来，浏览器会离开编辑器去打开它
            e.preventDefault();
            e.stopPropagation();
            session.set({hint: null});
            if (!readOnly) {
                void importDrop(e.dataTransfer, files => void take(files, {clientX, clientY, shiftKey}).catch((error: Error) => toast.error(error.message)));
            }
            return;
        }
        const mine = held.current;
        const {source} = mine ?? {};
        session.set({hint: null});
        if (readOnly || !mine) {
            session.preview(null);
            return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (!source) {
            const got = dropAt(e, inHand());
            session.preview(null);
            put(got);
            return;
        }
        // 先收进角色再贴上。这会儿画面上还是拖着时的样子，不闪
        source.keep().then(id => settled(session, targetId, id)).then(picture => put(dropAt({clientX, clientY, shiftKey}, picture, source.tile)))
            .catch((error: Error) => toast.error(error.message)).finally(() => {
                session.invite(null);
                session.preview(null);
            });
    };

    const mouth = mouthOf(session);
    const {scene, shown} = session;
    // 悬在半空的画一条线到落脚的地方，不然斜着看分不清是远还是高
    const drop = useMemo(() => {
        const got = tool === 'select' && sel.ids.length > 0 && !sel.ids.some(id => shown.find(one => one.id === id)?.cut) ? dropOf(shown, scene.polys, sel.ids) : null;
        return got && got.gap > 0.5 ? [got.low, add(got.low, [0, 0, -got.gap])].map(p => (sel.flip ? flipX(p) : p)) : null;
    }, [scene, shown, sel, tool]);
    // 正对着侧面看时地面是一条线
    const floor = lens.eye.flat && Math.abs(lens.eye.pitch) < 0.02 ? lens.project([lens.eye.target[0], lens.eye.target[1], 0])[1] : null;
    const hint = state.hint ?? (tool === 'select' ? null : t(HINTS[tool] ?? tm('点一下放一个；想自己定大小，就按住拖出底面，松手再定高度')));
    return (
        <>
            <div className="se-world" ref={host} data-tool={tool} data-draws={isShapeTool(tool) || undefined}
                onDragOver={e => {
                    const model = e.dataTransfer.types.includes('Files');
                    if (!model && (readOnly || !(hasAssetType(e, 'costume') || hasLibraryType(e, 'image') || e.dataTransfer.types.includes(MATERIAL_MIME)))) {
                        return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    if (readOnly) {
                        e.dataTransfer.dropEffect = 'none';
                        return;
                    }
                    e.dataTransfer.dropEffect = 'copy';
                    if (!model) {
                        const picture = inHand();
                        session.invite(held.current?.source ? picture ?? null : null);
                        session.preview(dropAt(e, picture, held.current?.source?.tile)?.parts ?? null);
                    }
                    session.set({hint: model ? t('松手导入模型，或者把图片贴到这个面上') : t('松手贴到这个面上；按住 Shift 贴满整个形体')});
                }}
                onDragLeave={e => {
                    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                        session.invite(null);
                        session.preview(null);
                        session.set({hint: null});
                    }
                }}
                onDrop={onDrop}
                // 挂在外层：第一下选中后手柄就出来了，第二下可能点在手柄上
                onDoubleClick={e => {
                    const hit = tool === 'select' ? session.hit(...where(e)) : null;
                    if (hit && !readOnly && session.scene.placed.get(hit.part)?.kind === 'voxel') {
                        session.setTool('voxel');
                    } else if (hit) {
                        session.enter(hit.part);
                    }
                }}>
                <canvas ref={canvas} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
                    onPointerLeave={() => {
                        spot.current = null;
                        if (!session.gesture) {
                            session.set({over: null, marks: []});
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
                    {floor === null ? null : <line className="se-floor" x1={0} x2={size.width} y1={floor} y2={floor} />}
                    {drop ? <g className="se-drop"><polyline points={drop.map(p => at2(lens, p)).join(' ')} /><circle cx={lens.project(drop[1])[0]} cy={lens.project(drop[1])[1]} r={3.5} /></g> : null}
                    {mouth ? <polygon className="se-mouth" points={mouth.map(p => at2(lens, p)).join(' ')} /> : null}
                    {tool === 'select' && !readOnly ? <Handles session={session} grab={grab} /> : null}
                    {tool === 'skin' && part && layer && !readOnly ? <LayerFrame session={session} part={part} layer={layer} grab={grab} /> : null}
                    {lamp ? <g className="se-lamp" transform={`translate(${lens.project(lamp).join(' ')})`} onPointerDown={e => grab(e, () => dragLamp(session))}>
                        <title>{t('拖动灯，看凹凸的效果')}</title><circle className="se-halo" r={18} /><circle r={7} /></g> : null}
                </svg>
                {note ? <div className="se-note" style={{left: note.x + 16, top: note.y + 14}}>{note.text}</div> : null}
                {failed ? <div className="se-empty"><b>{t('此浏览器不支持 WebGL 2')}</b></div> : empty && tool === 'select' && !readOnly ? (
                    <div className="se-empty"><b>{t('从一个形体开始')}</b><span>{t('选方块或圆柱，在地面上点一下就放好了，再拖手柄调整')}<br />{t('也可以把 .glb、.fbx、.obj、.vox 模型拖到这里')}</span>
                        <div>{START.map(one => <button key={one.tool} type="button" className="p2-text-button" onClick={() => session.setTool(one.tool)}>{one.icon}{t(one.name)}</button>)}</div></div>
                ) : null}
            </div>
            <div className="p2-status">{hint ? <span className="p2-chip">{hint}</span> : null}</div>
        </>
    );
};
