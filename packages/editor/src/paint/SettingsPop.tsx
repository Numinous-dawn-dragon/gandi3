import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {LuRotateCcw} from 'react-icons/lu';
import {t} from '@/i18n';

/**
 * 造型条上往上开的设置面板（补间、洋葱皮），连同里面的行和开关。
 *
 * portal 到 body：造型条既 overflow: hidden 又带 backdrop-filter（自成层叠上下文），留在里面会被剪掉。
 */

/** 一行：左边说明，右边控件。 */
export const Row: React.FC<{label: string; hint?: string; children: React.ReactNode}> = ({label, hint, children}) => (
    <div className="p2-tw-row">
        <span className="p2-tw-label">
            {label}
            {hint ? <em>{hint}</em> : null}
        </span>
        {children}
    </div>
);

export const Toggle: React.FC<{on: boolean; onChange: (on: boolean) => void}> = ({on, onChange}) => (
    <button
        type="button"
        role="switch"
        aria-checked={on}
        className={`p2-tw-switch${on ? ' is-on' : ''}`}
        onClick={() => onChange(!on)}
    ><i /></button>
);

const SettingsPop: React.FC<{
    title: string;
    /** 面板的右下角对到这个点，页面坐标。 */
    at: {x: number; y: number};
    onReset: () => void;
    onClose: () => void;
    children: React.ReactNode;
}> = ({title, at, onReset, onClose, children}) => {
    const root = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState(at);

    // 先按锚点渲染，量出真实尺寸再夹回视口内。
    useLayoutEffect(() => {
        const box = root.current?.getBoundingClientRect();
        if (!box) {
            return;
        }
        const pad = 8;
        setPos({
            x: Math.max(pad, Math.min(at.x - box.width, window.innerWidth - box.width - pad)),
            y: Math.max(pad, Math.min(at.y - box.height, window.innerHeight - box.height - pad))
        });
    }, [at]);

    useEffect(() => {
        const onDown = (e: PointerEvent): void => {
            const node = e.target as Element | null;
            // 面板里的下拉是 portal 到 body 的，点选项不算点在外面。
            if (!node?.closest?.('.p2-select-menu, .p2-cp') && !root.current?.contains(node as Node)) {
                onClose();
            }
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [onClose]);

    return createPortal(
        <div ref={root} className="p2-tw-panel" style={{left: pos.x, top: pos.y}}>
            <div className="p2-tw-head">
                <span>{title}</span>
                <button type="button" title={t('恢复默认')} onClick={onReset}><LuRotateCcw size={13} /></button>
            </div>
            {children}
        </div>,
        document.body
    );
};

export default SettingsPop;
