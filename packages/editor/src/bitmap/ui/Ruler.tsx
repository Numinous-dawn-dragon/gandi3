import React, {useEffect, useRef} from 'react';
import {BitmapSession, viewMatrix} from './session';
import {useSession} from './use';
import {t} from '@/i18n';
import {uiPx} from '@/ui/uiScale';

/**
 * 标尺：从旋转中心量起，数的是画布像素。从标尺往画布里拖，拉出一条参考线；拖回标尺上就删掉。
 *
 * 画布斜着看时，横竖线都不再和标尺平行，读数没有意义，标尺就空着。
 */

const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000];

export type LineAxis = 'x' | 'y';

/** 按住一条参考线（或者从标尺上新拉一条）拖。index 是 null 就是新的。 */
export const dragLine = (session: BitmapSession, axis: LineAxis, index: number | null, host: HTMLElement, first: PointerEvent): void => {
    first.preventDefault();
    const origin = session.state.doc.origin ?? {x: 0, y: 0};
    const at = (e: PointerEvent): {value: number; out: boolean} => {
        const box = host.getBoundingClientRect();
        const p = viewMatrix(session.state.view).inverse().transformPoint({x: e.clientX - box.left, y: e.clientY - box.top});
        const now = session.state.doc.origin ?? {x: 0, y: 0};
        const {snap} = session;
        const raw = snap(axis, axis === 'x' ? p.x : p.y, 8 / session.state.view.scale, e.altKey);
        return {
            value: Math.round(raw * 2) / 2 - now[axis] + origin[axis],
            out: axis === 'x' ? e.clientX < box.left || e.clientX > box.right : e.clientY < box.top || e.clientY > box.bottom
        };
    };
    const move = (e: PointerEvent): void => {
        const {value, out} = at(e);
        session.set({pulling: {axis, index, at: out ? null : value}});
    };
    const end = (e: PointerEvent): void => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', end, true);
        window.removeEventListener('pointercancel', drop, true);
        const {value, out} = at(e);
        session.set({pulling: null});
        if (out && index === null) {
            return;
        }
        session.setLines((lines, by) => {
            const list = lines[axis].filter((_, i) => i !== index);
            return {...lines, [axis]: out ? list : [...list, value + by[axis]]};
        });
    };
    const drop = (): void => {
        window.removeEventListener('pointermove', move, true);
        window.removeEventListener('pointerup', end, true);
        window.removeEventListener('pointercancel', drop, true);
        session.set({pulling: null});
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', end, true);
    window.addEventListener('pointercancel', drop, true);
};

const Strip: React.FC<{session: BitmapSession; axis: LineAxis; host: React.RefObject<HTMLElement>}> = ({session, axis, host}) => {
    const {view, doc} = useSession(session);
    const ref = useRef<HTMLCanvasElement>(null);
    const across = axis === 'x';
    useEffect(() => {
        const canvas = ref.current as HTMLCanvasElement;
        const paint = (): void => {
            const box = canvas.getBoundingClientRect();
            const dpr = window.devicePixelRatio || 1;
            canvas.width = Math.round(box.width * dpr);
            canvas.height = Math.round(box.height * dpr);
            const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
            ctx.scale(dpr, dpr);
            const css = getComputedStyle(canvas);
            const quarter = Math.abs(Math.sin(view.angle)) > 1e-3;
            if (quarter) {
                return;
            }
            const m = viewMatrix(view);
            const k = across ? m.a : m.d;
            const zero = across ? (doc.centre.x * m.a) + m.e : (doc.centre.y * m.d) + m.f;
            const length = across ? box.width : box.height;
            const thick = across ? box.height : box.width;
            const step = STEPS.find(s => s * Math.abs(k) >= uiPx(56)) ?? 10000;
            const [from, to] = [(0 - zero) / k, (length - zero) / k].sort((a, b) => a - b);
            ctx.strokeStyle = ctx.fillStyle = css.color;
            ctx.font = `${uiPx(9)}px ${css.fontFamily}`;
            ctx.textBaseline = 'top';
            ctx.beginPath();
            for (let n = Math.floor(from / step) * 5; n <= Math.ceil(to / step) * 5; n++) {
                const value = n * step / 5;
                const p = Math.round(zero + (value * k)) + 0.5;
                const size = n % 5 ? thick * 0.25 : thick;
                if (across) {
                    ctx.moveTo(p, thick);
                    ctx.lineTo(p, thick - size);
                } else {
                    ctx.moveTo(thick, p);
                    ctx.lineTo(thick - size, p);
                }
                if (n % 5 === 0) {
                    ctx.save();
                    ctx.translate(across ? p + 3 : 2, across ? 2 : p + 3);
                    if (!across) {
                        ctx.rotate(Math.PI / 2);
                        ctx.translate(0, -thick + 5);
                    }
                    // 竖着往上为正，和舞台坐标一样。
                    ctx.fillText(String(across ? value : -value || 0), 0, 0);
                    ctx.restore();
                }
            }
            ctx.globalAlpha = 0.5;
            ctx.stroke();
        };
        paint();
        const ro = new ResizeObserver(paint);
        ro.observe(canvas);
        return () => ro.disconnect();
    }, [view, doc.centre, across]);
    return <canvas ref={ref} className={`be-ruler is-${axis}`} title={t('拖到画布上，拉出一条参考线')}
        onPointerDown={e => host.current && e.button === 0 && dragLine(session, across ? 'y' : 'x', null, host.current, e.nativeEvent)} />;
};

export const Rulers: React.FC<{session: BitmapSession; host: React.RefObject<HTMLElement>}> = ({session, host}) => <>
    <i className="be-ruler-corner" /><Strip session={session} axis="x" host={host} /><Strip session={session} axis="y" host={host} />
</>;
