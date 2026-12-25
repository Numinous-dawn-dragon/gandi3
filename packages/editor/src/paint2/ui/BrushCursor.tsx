import React, {useEffect, useRef} from 'react';
import {zoomOf} from '../render/viewport';
import {Editor} from './useEditor';

/**
 * 画笔 / 橡皮在指针处画的那个圈。
 *
 * 是一个 DOM 元素，不画在覆盖层上：覆盖层重画一次要把烤好的文档层整张贴一遍，
 * 指针每动一下都这么来太贵；而挪一个 div 的 transform 连 React 都不用过 ——
 * 指针事件直接改样式。圈的直径是笔尖在屏幕上的实际大小，缩放变了它跟着变。
 *
 * 用键盘调大小时在圈旁边闪一下读数（`sizeFlash`），几百毫秒后自己消失。
 */
const BrushCursor: React.FC<{editor: Editor}> = ({editor}) => {
    const ring = useRef<HTMLDivElement>(null);
    const {view, sizeFlash} = editor;
    const shown = editor.tool === 'brush' || editor.tool === 'eraser';
    // 笔宽是文档单位，屏幕上多大跟着缩放走。
    const size = editor.tool === 'eraser' ? editor.paintSizes.eraser : editor.paintSizes[editor.brushKind];
    const diameter = shown ? Math.max(2, size * zoomOf(view)) : 0;

    useEffect(() => {
        const el = ring.current;
        const host = el?.parentElement;
        if (!el || !host || !shown) {
            return undefined;
        }
        const move = (e: PointerEvent): void => {
            const box = host.getBoundingClientRect();
            el.style.transform = `translate(${e.clientX - box.left}px, ${e.clientY - box.top}px)`;
            el.style.opacity = '1';
        };
        const leave = (): void => {
            el.style.opacity = '0';
        };
        host.addEventListener('pointermove', move);
        host.addEventListener('pointerdown', move);
        host.addEventListener('pointerleave', leave);
        return () => {
            host.removeEventListener('pointermove', move);
            host.removeEventListener('pointerdown', move);
            host.removeEventListener('pointerleave', leave);
        };
    }, [shown]);

    if (!shown) {
        return null;
    }
    return (
        <div ref={ring} className="p2-brush-cursor" style={{opacity: 0}}>
            <div
                className="p2-brush-ring"
                style={{width: diameter, height: diameter, marginLeft: -diameter / 2, marginTop: -diameter / 2}}
            />
            {sizeFlash ? (
                <div key={sizeFlash.n} className="p2-brush-readout" style={{left: (diameter / 2) + 10}}>
                    {sizeFlash.text}
                </div>
            ) : null}
        </div>
    );
};

export default BrushCursor;
