import React, {useEffect, useRef, useState} from 'react';
import {LuMaximize, LuMinus, LuPlus, LuRotateCcw} from 'react-icons/lu';
import {BitmapSession, viewMatrix} from './session';
import {Btn, usePrefs, useSession} from './use';
import {t} from '@/i18n';
import {NumberField, Slider} from '@/paint2/ui/bits';
import {Bar, barFor} from '@/paint2/ui/Scrollbars';

/** 导航器：整张画的缩略图，框住的是现在看到的地方，拖它就移动画布。下面是缩放和旋转画布。 */

const STEP_MS = 120;
const [LEAST, MOST] = [0.05, 32];

export const NavigatorPanel: React.FC<{session: BitmapSession}> = ({session}) => {
    const {view, doc} = useSession(session);
    const {backdrop} = usePrefs();
    const ref = useRef<HTMLCanvasElement>(null);
    const {frame, viewport} = session;

    useEffect(() => {
        const canvas = ref.current as HTMLCanvasElement;
        let timer = 0;
        const paint = (): void => {
            timer = 0;
            const box = canvas.getBoundingClientRect();
            const dpr = window.devicePixelRatio || 1;
            const [w, h] = [Math.round(box.width * dpr), Math.round(box.height * dpr)];
            if (!w || !h) {
                return;
            }
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
            }
            const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
            const area = session.frame;
            const k = Math.min(w / area.width, h / area.height);
            const [x, y] = [Math.round((w - (area.width * k)) / 2), Math.round((h - (area.height * k)) / 2)];
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.clearRect(0, 0, w, h);
            ctx.fillStyle = backdrop === 'dark' ? '#30343b' : '#ffffff';
            ctx.fillRect(x, y, Math.round(area.width * k), Math.round(area.height * k));
            ctx.imageSmoothingEnabled = k < 1;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(session.canvas, area.x, area.y, area.width, area.height, x, y, Math.round(area.width * k), Math.round(area.height * k));
        };
        const later = (): void => {
            timer ||= window.setTimeout(paint, STEP_MS);
        };
        paint();
        const off = session.onPaint(later);
        const ro = new ResizeObserver(paint);
        ro.observe(canvas);
        return () => {
            window.clearTimeout(timer);
            off();
            ro.disconnect();
        };
    }, [session, backdrop]);

    const back = viewMatrix(view).inverse();
    const seen = viewport ? [[0, 0], [viewport.width, 0], [viewport.width, viewport.height], [0, viewport.height]].map(([x, y]) => {
        const p = back.transformPoint({x, y});
        return `${p.x - frame.x},${p.y - frame.y}`;
    }).join(' ') : '';
    const move = (e: React.PointerEvent<HTMLElement>): void => {
        const box = e.currentTarget.getBoundingClientRect();
        const k = Math.min(box.width / frame.width, box.height / frame.height);
        const at = {
            x: ((e.clientX - box.left - (box.width / 2)) / k) + (frame.width / 2) + frame.x,
            y: ((e.clientY - box.top - (box.height / 2)) / k) + (frame.height / 2) + frame.y
        };
        const now = viewMatrix(session.state.view).transformPoint(at);
        if (viewport) {
            const {view: v} = session.state;
            session.set({view: {...v, x: v.x + (viewport.width / 2) - now.x, y: v.y + (viewport.height / 2) - now.y}});
        }
    };
    const degrees = Math.round(((view.angle * 180 / Math.PI) % 360 + 540) % 360 - 180);
    const log = (n: number): number => Math.log(n / LEAST) / Math.log(MOST / LEAST) * 100;
    return (
        <div className="be-nav">
            <div className="be-nav-map" onPointerDown={e => {
                e.currentTarget.setPointerCapture(e.pointerId);
                move(e);
            }} onPointerMove={e => e.buttons & 1 && move(e)}>
                <canvas ref={ref} />
                <svg viewBox={`0 0 ${frame.width} ${frame.height}`} aria-hidden="true"><polygon points={seen} /></svg>
            </div>
            <div className="be-nav-row">
                <Btn title={t('缩小')} onClick={() => session.zoomTo(view.scale / 1.25)}><LuMinus /></Btn>
                <Slider title={t('缩放')} min={0} max={100} step={0.5} value={Math.min(100, Math.max(0, log(view.scale)))}
                    onChange={n => session.zoomTo(doc.pixel ? Math.max(1, Math.round(LEAST * ((MOST / LEAST) ** (n / 100)))) : LEAST * ((MOST / LEAST) ** (n / 100)))} />
                <Btn title={t('放大')} onClick={() => session.zoomTo(view.scale * 1.25)}><LuPlus /></Btn>
                <Btn title={t('适应窗口')} onClick={() => viewport && session.fitView(viewport.width, viewport.height)}><LuMaximize /></Btn>
            </div>
            <div className="be-nav-row">
                <span>{t('旋转画布')}</span>
                <Slider title={t('旋转画布')} min={-180} max={180} step={1} value={degrees} onChange={n => session.turnTo(n * Math.PI / 180)} />
                <span className="be-num"><NumberField value={degrees} min={-180} max={180} suffix="°" onChange={n => session.turnTo(n * Math.PI / 180)} /></span>
                <Btn title={t('转正')} disabled={!degrees} onClick={() => session.turnTo(0)}><LuRotateCcw /></Btn>
            </div>
        </div>
    );
};

/** 画布右边和下边的滚动条。整张画都看得见时收起来。 */
export const ScrollEdges: React.FC<{session: BitmapSession}> = ({session}) => {
    const {view} = useSession(session);
    const [held, setHeld] = useState<'x' | 'y' | null>(null);
    const {viewport, frame} = session;
    if (!viewport) {
        return null;
    }
    const m = viewMatrix(view);
    const corners = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => m.transformPoint({x: frame.x + (x * frame.width), y: frame.y + (y * frame.height)}));
    const range = (axis: 'x' | 'y'): [number, number] => [Math.min(...corners.map(p => p[axis])), Math.max(...corners.map(p => p[axis]))];
    const side = (axis: 'x' | 'y'): React.ReactNode => {
        const length = (axis === 'x' ? viewport.width : viewport.height) - 12;
        const [low, high] = range(axis);
        const bar: Bar | null = low >= 0 && high <= length + 12 ? null : barFor({from: 0, to: length}, low, high);
        const pan = (by: number, from = session.state.view): void => session.set({view: {...from, [axis]: from[axis] - by}});
        return (
            <div key={axis} className={`be-scroll is-${axis}${bar ? '' : ' is-idle'}${held === axis ? ' is-held' : ''}`} aria-hidden="true" onPointerDown={e => {
                if (!bar || e.button) {
                    return;
                }
                e.preventDefault();
                const box = e.currentTarget.getBoundingClientRect();
                const at = axis === 'x' ? e.clientX - box.left : e.clientY - box.top;
                if (at < bar.start || at > bar.start + bar.size) {
                    pan((at < bar.start ? -0.9 : 0.9) * length);
                    return;
                }
                // 比例按按下时的算，拖的时候范围变了也不会和指针脱开。
                const [from, start] = [session.state.view, axis === 'x' ? e.clientX : e.clientY];
                const move = (ev: PointerEvent): void => pan(((axis === 'x' ? ev.clientX : ev.clientY) - start) * bar.scale, from);
                const stop = (): void => {
                    window.removeEventListener('pointermove', move);
                    window.removeEventListener('pointerup', stop);
                    window.removeEventListener('pointercancel', stop);
                    setHeld(null);
                };
                setHeld(axis);
                window.addEventListener('pointermove', move);
                window.addEventListener('pointerup', stop);
                window.addEventListener('pointercancel', stop);
            }}>{bar ? <i style={axis === 'x' ? {left: bar.start, width: bar.size} : {top: bar.start, height: bar.size}} /> : null}</div>
        );
    };
    return <>{side('x')}{side('y')}</>;
};
