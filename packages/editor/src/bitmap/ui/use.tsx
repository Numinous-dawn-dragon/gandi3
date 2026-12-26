import React, {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {Brush, BrushPath} from '../model/brush';
import {RGB} from '../model/colour';
import {Ink, PixelLine, paintInk, stampDabs} from '../model/stroke';
import {Surface} from '../model/surface';
import {Piece} from '../model/transform';
import {loadImage, pixelsOf} from '../io/costume';
import {Prefs, onPrefs, prefs} from '../io/prefs';
import {BitmapSession, State} from './session';
import {AnchorPop, PopRect, popRect} from '@/ui/AnchorPop';
import {useThemeRevision} from '@/theme';

/** 面板共用的几个小件。 */

export const useSession = (session: BitmapSession): State => useSyncExternalStore(session.onState, () => session.state);

export const usePrefs = (): Prefs => useSyncExternalStore(onPrefs, prefs);

/** 图标按钮。 */
export const Btn: React.FC<{
    title: string; on?: boolean; disabled?: boolean; onClick: (e: React.MouseEvent<HTMLButtonElement>) => void; children: React.ReactNode;
}> = ({title, on, disabled, onClick, children}) => (
    <button type="button" className={`p2-tool${on ? ' is-on' : ''}`} title={title} aria-label={title} aria-pressed={on}
        disabled={disabled} onClick={onClick}>{children}</button>
);

/** 点一下弹出一块设置。 */
export const Pop: React.FC<{
    title: string; label: React.ReactNode; className?: string; width?: number;
    children: (close: () => void) => React.ReactNode;
}> = ({title, label, className = 'be-text', width = 264, children}) => {
    const [anchor, setAnchor] = useState<PopRect | null>(null);
    const opener = useRef<HTMLButtonElement>(null);
    const close = useCallback(() => setAnchor(null), []);
    return (
        <>
            <button ref={opener} type="button" title={title} aria-expanded={Boolean(anchor)}
                className={`${className}${anchor ? ' is-on' : ''}`}
                onClick={e => setAnchor(anchor ? null : popRect(e.currentTarget))}>{label}</button>
            {anchor ? <AnchorPop anchor={anchor} label={title} opener={opener.current} width={width} className="be-pop"
                onClose={close}>{children(close)}</AnchorPop> : null}
        </>
    );
};

const rgbOf = (css: string): RGB => (css.match(/\d+/g) ?? ['210', '210', '210']).slice(0, 3).map(Number) as unknown as RGB;

/** 笔刷的样子：和画布上同一套代码画出来的一道 S 形。 */
export const BrushArt: React.FC<{brush: Brush; width: number; height: number; size?: number}> = ({brush, width, height, size}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    // 字的颜色画在图里，换主题要重画。
    const theme = useThemeRevision();
    useEffect(() => {
        const canvas = ref.current as HTMLCanvasElement;
        const k = brush.pixel ? 0.5 : 2;
        const [w, h] = [Math.round(width * k), Math.round(height * k)];
        canvas.width = w;
        canvas.height = h;
        const surface = new Surface(w, h);
        const ink = rgbOf(getComputedStyle(canvas).color);
        const big = size ? size * k : Math.min(h * 0.5, (5 + (brush.size * 0.22)) * k);
        const points = Array.from({length: 61}, (_, i) => {
            const t = i / 60;
            return {
                x: (w * 0.08) + (t * w * 0.84), y: (h / 2) - (Math.sin(t * Math.PI * 2) * h * 0.2),
                pressure: Math.sin(t * Math.PI) ** 0.7, time: i * 8
            };
        });
        paintInk(surface, {mode: 'paint', colour: ink, opacity: 1, keepAlpha: false, selection: null, wet: brush.wet}, to => {
            if (brush.pixel) {
                const pen = new PixelLine(to, {size: Math.min(6, brush.size), clean: brush.size === 1, ...brush.pixel});
                points.forEach(p => pen.to(p.x, p.y));
                return;
            }
            // 太淡的笔刷照实画看不见，预览里加浓一点。
            const shown = {...brush, flow: Math.min(1, brush.flow * 1.6)};
            const path = new BrushPath(shown, {size: big, smoothing: 0, hasPressure: true, seed: 3, colour: ink});
            points.forEach(p => path.add(p));
            path.finish();
            stampDabs(to, shown, path.dabs);
        });
        canvas.getContext('2d')?.putImageData(
            new ImageData(surface.read({x: 0, y: 0, width: w, height: h}) as Uint8ClampedArray<ArrayBuffer>, w, h), 0, 0
        );
    }, [brush, width, height, size, theme]);
    return <canvas ref={ref} className="be-art" aria-hidden="true"
        style={{width, height, imageRendering: brush.pixel ? 'pixelated' : undefined}} />;
};

/** 只盖一个印章：挑笔尖时看形状。 */
export const TipArt: React.FC<{tip: Brush['tip']}> = ({tip}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const theme = useThemeRevision();
    useEffect(() => {
        const canvas = ref.current as HTMLCanvasElement;
        canvas.width = canvas.height = 64;
        const surface = new Surface(64, 64);
        paintInk(surface, {mode: 'paint', colour: rgbOf(getComputedStyle(canvas).color), opacity: 1, keepAlpha: false, selection: null},
            (ink: Ink) => stampDabs(ink, {
                id: '', name: '', group: '', size: 52, tip, hardness: 1, roundness: 1, angle: 0, turn: 'fixed', spacing: 1, flow: 1,
                scatter: 0, sizeJitter: 0, flowJitter: 0, minSize: 1, minFlow: 1, taperIn: 0, taperOut: 0
            }, [{x: 32, y: 32, size: 52, angle: 0, flow: 1, at: 0}]));
        canvas.getContext('2d')?.putImageData(
            new ImageData(surface.read({x: 0, y: 0, width: 64, height: 64}) as Uint8ClampedArray<ArrayBuffer>, 64, 64), 0, 0
        );
    }, [tip, theme]);
    return <canvas ref={ref} aria-hidden="true" />;
};

/** 选文件；取消时什么都不发生。 */
export const pickFile = (accept: string): Promise<File | null> => new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
});

/** 读一个图片文件的像素。 */
export const imagePiece = async (blob: Blob): Promise<Piece> => {
    const url = URL.createObjectURL(blob);
    try {
        const image = await loadImage(url);
        const [width, height] = [image.naturalWidth, image.naturalHeight];
        return {width, height, data: pixelsOf(image, width, height)};
    } finally {
        URL.revokeObjectURL(url);
    }
};

export const saveFile = (blob: Blob, name: string): void => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
};
