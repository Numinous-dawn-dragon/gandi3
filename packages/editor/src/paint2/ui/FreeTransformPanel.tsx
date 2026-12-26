import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import type {Editor} from './useEditor';
import {selectionBounds} from '../model/transform';
import {type ProjectionIssue, projectionIssue, projectSelection} from '../model/projectSelection';
import {type Doc, findNode, matrixTo, pathTo} from '../model/doc';
import {scopeDirectIds} from '../model/isolation';
import {type Rect, type Vec, vec} from '../model/geom';
import {snapBox, snapTargets, stageRect} from '../model/snap';
import {toScreen, zoomOf} from '../render/viewport';
import {draw, paintTheme} from '../render/render';
import {useCanvasTheme, useRulers, useSnapping, useStageFrame} from './canvasPrefs';
import {useThemeRevision} from '@/theme';
import {toast} from '@/ui/toast';
import {InModeBar, useModeStart} from './Modes';
import {t} from '@/i18n';

/** 四角各拉向不同方向的梯形：透视变形。 */
const PerspectiveIcon: React.FC = () => <svg width="14" height="14" viewBox="0 0 16 16" fill="none"
    stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
    <path d="M5 3h6l3 10H2z" /></svg>;

type Session = {
    base: Doc; draft: Doc; ids: string[]; box: Rect; quad: Vec[];
    tool: Editor['tool']; isolation: string[];
};
const sameIds = (a: string[], b: string[]): boolean => a.length === b.length && a.every((id, i) => id === b[i]);
const ownsSession = (session: Session, editor: Editor): boolean => session.base === editor.doc &&
    session.tool === editor.tool && !editor.bitmap && sameIds(session.ids, editor.selection) &&
    sameIds(session.isolation, editor.isolation);

const issueMessage = (issue: ProjectionIssue | 'geometry'): string => {
    switch (issue) {
    case 'node-kind': return t('变形暂不支持文字或位图；请选择矢量路径');
    case 'stroke': return t('变形暂不支持普通描边；请先将描边转为轮廓');
    case 'paint': return t('变形暂不支持渐变或图片填充；请改用纯色');
    case 'effects': return t('变形暂不支持图层效果；请先关闭所选内容及其父组的效果');
    case 'blend': return t('变形暂不支持混合模式；请将所选内容及其父组设为正常');
    case 'opacity': return t('变形暂不支持不透明度设置；请将填充、所选内容及其父组的不透明度设为 100%');
    case 'selection': return t('变形不可用：请选择未锁定且可见的非空矢量路径');
    case 'geometry': return t('该变换不可用：请选择矢量路径并保持四边形凸出');
    }
};

/** 拖角时每一帧都可能不合法，提示两秒内只说一次。 */
let lastWarn = 0;
const warnGeometry = (): void => {
    const now = Date.now();
    if (now - lastWarn > 2000) {lastWarn = now; toast.warn(issueMessage('geometry'));}
};

const FreeTransformPanel: React.FC<{editor: Editor}> = ({editor}) => {
    const [state, setState] = useState<Session | null>(null);
    const latest = useRef(editor); latest.current = editor;
    const session = useRef<Session | null>(null);
    const dragging = useRef<{pointer: number; corner: number} | null>(null);
    const host = useRef<HTMLDivElement>(null);
    const preview = useRef<HTMLCanvasElement>(null);
    const overlay = useRef<SVGSVGElement>(null);
    const {on: snapping} = useSnapping();
    const {on: rulers} = useRulers();
    const {theme} = useCanvasTheme();
    const {shown: stageShown} = useStageFrame();
    const themeRevision = useThemeRevision();
    const active = state && ownsSession(state, editor) ? state : null;
    const change = (next: Session | null): void => {session.current = next; setState(next);};
    const cancel = (): void => {
        // Drafts never enter editor.doc: no rollback can clobber a newer edit,
        // and autosave/unmount cannot persist a preview without an undo step.
        change(null); dragging.current = null;
    };
    const apply = (): void => {
        const current = session.current;
        if (current && ownsSession(current, latest.current) && current.draft !== current.base) {
            // Commit exactly once. Isolation may clone ancestor shells here; no
            // preview identity handshake with useEditor's scope guard is needed.
            latest.current.setDoc(current.draft);
        }
        cancel();
    };
    useEffect(() => {
        if (state && !active) cancel();
    }, [state, active]);
    useEffect(() => {
        const owner = host.current?.closest('.p2');
        if (!owner || !active) return;
        const key = (event: Event): void => {
            const e = event as KeyboardEvent;
            if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey ||
                (e.target as HTMLElement)?.closest('input, textarea, select, [contenteditable="true"]')) return;
            if (e.key !== 'Escape' && e.key !== 'Enter') return;
            e.preventDefault(); e.stopPropagation();
            if (e.key === 'Escape') cancel(); else apply();
        };
        owner.addEventListener('keydown', key, true);
        return () => owner.removeEventListener('keydown', key, true);
    }, [active]);
    // Both the draft canvas and its handles use the real canvas content box,
    // including ruler insets. Render the full scene, retaining clips and groups.
    useLayoutEffect(() => {
        const source = host.current?.closest('.p2-stage')?.querySelector(':scope > .p2-canvas');
        if (!source || !active) return;
        const align = (): void => {
            const parent = host.current!.getBoundingClientRect(), box = source.getBoundingClientRect();
            for (const element of [preview.current, overlay.current]) {
                if (!element) continue;
                Object.assign(element.style, {left: `${box.left - parent.left}px`, top: `${box.top - parent.top}px`,
                    width: `${box.width}px`, height: `${box.height}px`});
            }
            const canvas = preview.current, ctx = canvas?.getContext('2d');
            if (!canvas || !ctx || box.width < 1 || box.height < 1) return;
            const ratio = Math.max(2, window.devicePixelRatio || 1);
            canvas.width = Math.round(box.width * ratio); canvas.height = Math.round(box.height * ratio);
            draw(ctx, {doc: active.draft, view: editor.view, theme: paintTheme(theme),
                width: canvas.width, height: canvas.height, ratio,
                stage: stageShown ? stageRect(active.draft) : null});
        };
        align();
        const observer = new ResizeObserver(align); observer.observe(source);
        return () => observer.disconnect();
    }, [active, editor.view, rulers, theme, themeRevision, stageShown]);
    const start = (): void => {
        const issue = projectionIssue(editor.doc, editor.selection);
        if (issue) {toast.warn(issueMessage(issue)); return;}
        const box = selectionBounds(editor.doc, editor.selection);
        if (!box || box.width <= 0 || box.height <= 0) {toast.warn(issueMessage('geometry')); return;}
        const quad = [vec(box.x, box.y), vec(box.x + box.width, box.y),
            vec(box.x + box.width, box.y + box.height), vec(box.x, box.y + box.height)];
        // Validate the entire tree up front, but don't bake curves for a no-op.
        if (!projectSelection(editor.doc, editor.selection, box, quad)) {toast.warn(issueMessage('geometry')); return;}
        change({base: editor.doc, draft: editor.doc, ids: [...editor.selection], box, quad,
            tool: editor.tool, isolation: [...editor.isolation]});
    };
    useModeStart('warp', start);
    return <div className="p2-free-transform" ref={host}>
        {active ? <canvas ref={preview} aria-hidden="true" style={{position: 'absolute',
            pointerEvents: 'none', background: 'transparent'}} /> : null}
        {active ? <InModeBar>
            <span className="p2-ctx-title"><PerspectiveIcon />{t('透视变形')}</span>
            <span className="p2-ctx-hint">{t('拖动四角调整透视')}</span>
            <button type="button" className="p2-ctx-button" onClick={cancel}>{t('取消')}</button>
            <button type="button" className="p2-ctx-button is-primary" onClick={apply}
                title={t('应用后，圆角、描边轮廓和星形参数会固化为路径；可撤销')}>{t('应用')}</button>
        </InModeBar> : null}
        {active ? <svg className="p2-free-overlay" ref={overlay} aria-label={t('变形控制框')}>
            <polygon points={active.quad.map(p => {const s = toScreen(editor.view, p); return `${s.x},${s.y}`;}).join(' ')} />
            {active.quad.map((p, i) => {
                const screen = toScreen(editor.view, p);
                return <circle key={i} cx={screen.x} cy={screen.y} r={7} style={{touchAction: 'none'}}
                    aria-label={`${t('变换角点')} ${i + 1}`}
                    onPointerDown={e => {
                        if (dragging.current || e.button !== 0) return;
                        e.preventDefault(); e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId);
                        dragging.current = {pointer: e.pointerId, corner: i};
                    }}
                    onPointerMove={e => {
                        const current = session.current, drag = dragging.current;
                        if (!drag || drag.pointer !== e.pointerId || drag.corner !== i || !current) return;
                        if (!ownsSession(current, latest.current)) {cancel(); return;}
                        e.stopPropagation();
                        const canvas = host.current?.closest('.p2-stage')?.querySelector(':scope > .p2-canvas');
                        if (!canvas) return;
                        const b = canvas.getBoundingClientRect();
                        let at = latest.current.toDocumentPoint(vec(e.clientX - b.left, e.clientY - b.top));
                        if (snapping && !e.ctrlKey) {
                            // snapTargets walks direct children. Supply world-space
                            // siblings, not ancestor boxes containing the selection.
                            const scope = current.isolation[current.isolation.length - 1] ?? null;
                            const snapDoc = {...current.base, children: scopeDirectIds(current.base, scope)
                                .filter(id => !current.ids.some(selected => pathTo(current.base.children, selected)
                                    ?.some(node => node.id === id)))
                                .map(id => ({...findNode(current.base, id)!, transform: matrixTo(current.base, id)}))};
                            const snap = snapBox(snapTargets(snapDoc, [], null),
                                {x: at.x, y: at.y, width: 0, height: 0}, 6 / zoomOf(latest.current.view));
                            at = vec(at.x + snap.dx, at.y + snap.dy);
                        }
                        if (at.x === current.quad[i].x && at.y === current.quad[i].y) return;
                        const quad = current.quad.map((point, n) => n === i ? at : point);
                        const {x, y, width, height} = current.box;
                        const original = [vec(x, y), vec(x + width, y), vec(x + width, y + height), vec(x, y + height)];
                        const unchanged = quad.every((point, n) => point.x === original[n].x && point.y === original[n].y);
                        const next = unchanged ? current.base : projectSelection(current.base, current.ids, current.box, quad);
                        if (!next) warnGeometry();
                        if (next) change({...current, draft: next, quad});
                    }}
                    onPointerUp={e => {
                        if (dragging.current?.pointer !== e.pointerId) return;
                        e.stopPropagation(); dragging.current = null;
                        if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
                    }}
                    onLostPointerCapture={() => {dragging.current = null;}}
                    onPointerCancel={e => {if (dragging.current?.pointer === e.pointerId) cancel();}}
                />;
            })}
        </svg> : null}
    </div>;
};
export default FreeTransformPanel;
