import React, {useEffect, useRef} from 'react';
import {Vec, vec} from '../model/geom';
import {Editor} from './useEditor';
import {endAsk, registerPickSource} from '@/ui/pickSource';
import {pipette} from '@/bitmap/ui/cursors';

/**
 * 取色时的放大镜：按下鼠标才出来，拖着找，松手取到。没按着时只有一支吸管光标，不挡住画面。
 *
 * 圆里是指针周围放大的像素，正中那
 * 一格描了黑白两圈，就是点下去会取到的那个；外圈那道粗环涂的正是这个颜色，底下
 * 再贴一小块色值。光看光标尖分不清落在抗锯齿边上的哪个像素，取色要的是准。
 *
 * 像素从哪来跟取色一致：读画布上画好的文档层（不含选框这些覆盖层，见 CostumeEditor 的 onCanvas）。
 * 所以正中那一格和点下去取到的永远是同一个像素。
 *
 * 跟 BrushCursor 一样是个 DOM 元素，指针事件直接改样式，不过 React。
 */

/** 放大镜里看多少个像素（边长）。奇数，正中那一格才落在正中。 */
const SPAN = 11;
/** 每个像素放大成几个屏幕像素。 */
const CELL = 7;
const SIZE = SPAN * CELL;

export interface Peek {
    /** SPAN × SPAN 的 RGBA，逐行。 */
    data: Uint8ClampedArray;
    /** 正中那一格，'#rrggbb'；全透明（像素模式里取不到颜色）时是 null。 */
    colour: string | null;
}

const hex2 = (n: number): string => n.toString(16).padStart(2, '0');

/**
 * 读 (x, y) 周围 span 见方的像素。出了画布的部分读出来是透明。
 * @param canvas 要读的画布。
 * @param x 正中那一格的列（画布像素）。
 * @param y 正中那一格的行。
 * @param span 边长，奇数。
 * @returns 像素和正中那一格的颜色；画布拿不到上下文时是 null。
 */
export const peekPixels = (
    canvas: HTMLCanvasElement, x: number, y: number, span: number
): Peek | null => {
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx || canvas.width === 0 || canvas.height === 0) {
        return null;
    }
    const half = (span - 1) / 2;
    const {data} = ctx.getImageData(x - half, y - half, span, span);
    const at = ((half * span) + half) * 4;
    return {
        data,
        colour: data[at + 3] === 0 ? null : `#${hex2(data[at])}${hex2(data[at + 1])}${hex2(data[at + 2])}`
    };
};

const PickLoupe: React.FC<{
    editor: Editor;
    /** 矢量模式的取样：画布上的屏幕点 → 周围 span 见方的像素。CostumeEditor 在 onCanvas 里填。 */
    peek: React.MutableRefObject<((screen: Vec, span: number) => Peek | null) | null>;
}> = ({editor, peek}) => {
    const wrap = useRef<HTMLDivElement>(null);
    const view = useRef<HTMLCanvasElement>(null);
    const dot = useRef<HTMLElement>(null);
    const text = useRef<HTMLSpanElement>(null);
    /** 一张 SPAN 见方的中转画布：ImageData 没有放大的 API，得先贴进来再放大着画过去。 */
    const src = useRef<HTMLCanvasElement | null>(null);
    /** 指针最后停在哪（画布坐标）；换到取色工具时指针还没动过，也得马上画出来。 */
    const last = useRef<Vec | null>(null);

    const shown = editor.tool === 'eyedropper';
    const latest = useRef({shown});
    latest.current = {shown};
    /** 别处的颜色框要一个颜色：下一次按在画布上归它，见 ui/pickSource。 */
    const asking = useRef<((colour: string) => void) | null>(null);

    const sample = (screen: Vec): string | null => {
        const el = wrap.current;
        const canvas = view.current;
        if (!el || !canvas) {
            return null;
        }
        const got = latest.current.shown || asking.current ? peek.current?.(screen, SPAN) ?? null : null;
        if (!got) {
            el.classList.remove('is-on');
            return null;
        }

        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const px = Math.round(SIZE * dpr);
        if (canvas.width !== px) {
            canvas.width = px;
            canvas.height = px;
        }
        const ctx = canvas.getContext('2d');
        if (!src.current) {
            src.current = document.createElement('canvas');
            src.current.width = SPAN;
            src.current.height = SPAN;
        }
        const srcCtx = src.current.getContext('2d');
        if (!ctx || !srcCtx) {
            return null;
        }
        const image = srcCtx.createImageData(SPAN, SPAN);
        image.data.set(got.data);
        srcCtx.putImageData(image, 0, 0);

        // 关掉平滑，每个像素放大成一个整齐的方块 —— 要看清的就是单个像素。
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, px, px);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(src.current, 0, 0, px, px);

        // 正中那一格描一黑一白两圈：单一颜色的描边总会在某种底色上看不见。
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const from = (SPAN - 1) / 2 * CELL;
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.85)';
        ctx.strokeRect(from - 1.5, from - 1.5, CELL + 3, CELL + 3);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
        ctx.strokeRect(from - 0.5, from - 0.5, CELL + 1, CELL + 1);

        el.style.setProperty('--p2-loupe-colour', got.colour ?? 'transparent');
        el.classList.toggle('is-clear', !got.colour);
        if (dot.current && text.current) {
            dot.current.style.background = got.colour ?? 'transparent';
            text.current.textContent = got.colour ? got.colour.toUpperCase() : '—';
        }
        el.style.transform = `translate(${screen.x}px, ${screen.y}px)`;
        el.classList.add('is-on');
        return got.colour;
    };

    useEffect(() => {
        const host = wrap.current?.parentElement;
        if (!host) {
            return undefined;
        }
        const move = (e: PointerEvent): void => {
            if (!(e.buttons & 1)) {
                return;
            }
            const box = host.getBoundingClientRect();
            last.current = vec(e.clientX - box.left, e.clientY - box.top);
            const colour = sample(last.current);
            if (asking.current) {
                e.stopPropagation();
                e.preventDefault();
                if (colour) asking.current(colour);
            }
        };
        const hide = (): void => {
            last.current = null;
            wrap.current?.classList.remove('is-on');
        };
        const ask = (take: ((colour: string) => void) | null): void => {
            asking.current = take;
            host.style.setProperty('--p2-asking', take ? pipette() : '');
            host.classList.toggle('is-asking', Boolean(take));
        };
        const up = (e: PointerEvent): void => {
            hide();
            if (asking.current) {
                e.stopPropagation();
                ask(null);
                endAsk();
            }
        };
        // 捕获阶段：给颜色框取色的那一下，不能再当成在画布上点东西。
        host.addEventListener('pointermove', move, true);
        host.addEventListener('pointerdown', move, true);
        host.addEventListener('pointerup', up, true);
        host.addEventListener('pointercancel', up, true);
        const off = registerPickSource({host, ask});
        return () => {
            off();
            host.removeEventListener('pointermove', move, true);
            host.removeEventListener('pointerdown', move, true);
            host.removeEventListener('pointerup', up, true);
            host.removeEventListener('pointercancel', up, true);
        };
    // sample 只读 ref，挂一次就够。
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /*
     * 指针没动、底下的画面变了（换了工具、滚轮缩放、撤销），也要重取一次。
     *
     * 等两帧：文档层是在渲染之后的那一帧里重烤的（见 Canvas 的 repaint），这时候
     * 读还是旧的那张。
     */
    useEffect(() => {
        let second = 0;
        const first = requestAnimationFrame(() => {
            second = requestAnimationFrame(() => {
                if (last.current) {
                    sample(last.current);
                } else if (!latest.current.shown) {
                    wrap.current?.classList.remove('is-on');
                }
            });
        });
        return () => {
            cancelAnimationFrame(first);
            cancelAnimationFrame(second);
        };
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [shown, editor.view, editor.doc]);

    return (
        <div ref={wrap} className="p2-loupe" aria-hidden="true">
            <canvas ref={view} />
            <div className="p2-loupe-chip">
                <i ref={dot} />
                <span ref={text} />
            </div>
        </div>
    );
};

export default PickLoupe;
