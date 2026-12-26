import React from 'react';

/**
 * 一颗把标签、进度和数字揉进同一个胶囊里的数值控件：左边是名字，右边是数字，底下亮起来的一段就是现在的值。
 *
 * - **点哪儿到哪儿，按着拖就跟着指针走**：亮着的边一直在指针底下，拖到两头正好是最小和最大。按住 Shift 是精调。
 * - **点数字**：要一个准数时直接打字，回车 / 失焦落，Esc 撤销。从数字上拖不会先跳一下。
 * - 拖的时候捕获指针，手甩出胶囊外面也照样跟着，触摸屏上顺带把页面的滚动/缩放压住（touch-action: none）。
 */

const clampTo = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n));

export const Scrub: React.FC<{
    label: string;
    value: number;
    min: number;
    max: number;
    onChange: (value: number) => void;
    suffix?: string;
    /**
     * 按对数走。
     *
     * 笔尖大小是 1..400：线性的话前一半全是没人用的粗笔，而 1 到 10 之间根本停不
     * 住。对数下拖动是按比例缩放，两头都好调。
     */
    log?: boolean;
    title?: string;
}> = ({label, value, min, max, onChange, suffix, log = false, title}) => {
    const [text, setText] = React.useState<string | null>(null);
    const [scrubbing, setScrubbing] = React.useState(false);
    const drag = React.useRef<{from: number; base: number; width: number; moved: boolean; onValue: boolean} | null>(null);
    const input = React.useRef<HTMLInputElement>(null);

    /* 进度条的占比：对数量程下按对数画，不然 1..400 的笔尖一路到 200 都还贴着左边。 */
    const fraction = log
        ? Math.log(Math.max(1, value) / Math.max(1, min)) / Math.log(Math.max(2, max) / Math.max(1, min))
        : (value - min) / Math.max(1, max - min);

    /** 占比换回数值。 */
    const at = (part: number): number => {
        const k = clampTo(part, 0, 1);
        return clampTo(Math.round(log ? Math.max(1, min) * Math.exp(k * Math.log(Math.max(2, max) / Math.max(1, min))) : min + (k * (max - min))), min, max);
    };

    const commit = (raw: string): void => {
        setText(null);
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
            onChange(clampTo(parsed, min, max));
        }
    };

    const startTyping = (): void => {
        setText(String(Math.round(value)));
        // 值要等这一帧渲染出 input 才能选中。
        window.setTimeout(() => {
            input.current?.focus();
            input.current?.select();
        }, 0);
    };

    const typing = text !== null;

    return (
        <div
            className={`p2-scrub${scrubbing ? ' is-scrub' : ''}${typing ? ' is-typing' : ''}`}
            title={title}
            onPointerDown={e => {
                if (typing || e.button !== 0) {
                    return;
                }
                e.preventDefault();
                const box = e.currentTarget.getBoundingClientRect();
                const onValue = (e.target as HTMLElement).classList.contains('p2-scrub-value');
                const base = onValue ? clampTo(fraction, 0, 1) : (e.clientX - box.left) / box.width;
                drag.current = {from: e.clientX, base, width: box.width, moved: !onValue, onValue};
                (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
                if (!onValue) {
                    setScrubbing(true);
                    onChange(at(base));
                }
            }}
            onPointerMove={e => {
                const d = drag.current;
                if (!d) {
                    return;
                }
                const dx = e.clientX - d.from;
                if (!d.moved && Math.abs(dx) < 3) {
                    return;
                }
                if (!d.moved) {
                    d.moved = true;
                    setScrubbing(true);
                }
                onChange(at(d.base + (dx / d.width * (e.shiftKey ? 0.15 : 1))));
            }}
            onPointerUp={e => {
                const d = drag.current;
                drag.current = null;
                (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
                if (!d) {
                    return;
                }
                if (d.moved) {
                    setScrubbing(false);
                } else if (d.onValue) {
                    // 没拖动、又点在数字上 = 要打字。
                    startTyping();
                }
            }}
        >
            <div className="p2-scrub-fill" style={{width: `${clampTo(fraction, 0, 1) * 100}%`}} />
            <span className="p2-scrub-label">{label}</span>
            {typing ? (
                <input
                    ref={input}
                    className="p2-scrub-input"
                    type="text"
                    inputMode="decimal"
                    value={text ?? ''}
                    onChange={e => setText(e.target.value)}
                    onBlur={e => commit(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            commit((e.target as HTMLInputElement).value);
                        } else if (e.key === 'Escape') {
                            setText(null);
                        }
                        // 画布的快捷键（[ ] X D 之类）不该在打字时触发。
                        e.stopPropagation();
                    }}
                />
            ) : (
                <span className="p2-scrub-value">
                    {Math.round(value)}{suffix ?? ''}
                </span>
            )}
        </div>
    );
};

export default Scrub;
