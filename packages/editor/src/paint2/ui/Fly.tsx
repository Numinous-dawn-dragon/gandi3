import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {LuCheck, LuChevronDown, LuChevronLeft} from 'react-icons/lu';
import {Doc, NodeId} from '../model/doc';
import {Segmented, SliderField} from './bits';
import type {Editor} from './useEditor';
import {t} from '@/i18n';
import './fly.css';

/**
 * 矢量编辑器的弹层：贴着打开它的按钮，紧凑，带图标。
 *
 * 按下就开：可以按住拖到某一项上再松手，一下选完；也可以点开再点。再点一次按钮、点外面、Esc 都收起。
 * 设置类的（`is-form`）开在右栏左边，不盖住正在改的那一行。
 */

type Align = 'start' | 'end' | 'center';

const GAP = 6;
const EDGE = 8;
/** 按住多久才算「拖过去选」：点一下的按下和抬起也会落在刚弹出来的面板上。 */
const HOLD_MS = 160;

const Panel: React.FC<{
    opener: HTMLElement; title: string; align: Align; className?: string; close: () => void; children: React.ReactNode;
}> = ({opener, title, align, className = '', close, children}) => {
    const root = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState<{x: number; y: number} | null>(null);
    // 拆出去的窗口有自己的 document。
    const doc = opener.ownerDocument;
    const win = doc.defaultView ?? window;

    useLayoutEffect(() => {
        const el = root.current as HTMLDivElement;
        const place = (): void => {
            const at = (opener.closest('.ve-tool') ?? opener).getBoundingClientRect();
            const bar = (opener.closest('.ve-bar') ?? opener.closest('.ve-tools'))?.getBoundingClientRect();
            const {offsetWidth: w, offsetHeight: h} = el;
            const [mostX, mostY] = [win.innerWidth - w - EDGE, win.innerHeight - h - EDGE];
            const side = className.includes('is-form') ? opener.closest('.ve-right, .gui-inspector')?.getBoundingClientRect() : null;
            if (side) {
                setPos({x: Math.max(EDGE, side.left - w - EDGE), y: Math.max(EDGE, Math.min(at.top - EDGE, mostY))});
                return;
            }
            const x = align === 'start' ? at.left : align === 'end' ? at.right - w : at.left + ((at.width - w) / 2);
            const below = Math.max(at.bottom, bar?.bottom ?? 0) + GAP;
            const above = at.top - h - GAP;
            setPos({
                x: Math.max(EDGE, Math.min(x, mostX)),
                y: below <= mostY ? below : above >= EDGE ? above : Math.max(EDGE, mostY)
            });
        };
        place();
        el.querySelector('[aria-checked="true"]')?.scrollIntoView({block: 'nearest'});
        const ro = new ResizeObserver(place);
        ro.observe(el);
        win.addEventListener('resize', place);
        el.focus({preventScroll: true});
        return () => {
            ro.disconnect();
            win.removeEventListener('resize', place);
            // 焦点还给画布，接着按快捷键不用先点一下。
            if (!doc.activeElement || doc.activeElement === doc.body || el.contains(doc.activeElement)) {
                opener.closest<HTMLElement>('.p2')?.focus({preventScroll: true});
            }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [opener, align]);

    useEffect(() => {
        const born = performance.now();
        const down = (e: PointerEvent): void => {
            const at = e.target as Element;
            // 拾色器、下一层下拉都挂在 body 上，点它们不算点外面。
            if (!root.current?.contains(at) && !opener.contains(at) && !at.closest?.('.cp, .p2-select-menu, .fly')) {
                close();
            }
        };
        const up = (e: PointerEvent): void => {
            win.removeEventListener('pointerup', up, true);
            const item = (e.target as Element).closest?.<HTMLElement>('[data-fly-item]');
            if (item && root.current?.contains(item) && performance.now() - born > HOLD_MS) {
                item.click();
            }
        };
        const key = (e: KeyboardEvent): void => {
            if (e.key !== 'Escape' || doc.querySelector('.cp')) {
                return;
            }
            // 不只是停止冒泡：画板也在窗口上听，弹层一关，它就会把选中也取消。
            e.stopImmediatePropagation();
            close();
        };
        win.addEventListener('pointerdown', down, true);
        win.addEventListener('pointerup', up, true);
        win.addEventListener('keydown', key, true);
        return () => {
            win.removeEventListener('pointerdown', down, true);
            win.removeEventListener('pointerup', up, true);
            win.removeEventListener('keydown', key, true);
        };
    }, [opener, close, doc, win]);

    return createPortal(
        // p2-pop：画板见到它就把 Esc 让出来。样子全在 fly.css。
        <div ref={root} className={`p2-pop fly ${className}`} role="dialog" aria-label={title} tabIndex={-1} data-instant-tips=""
            style={{
                minWidth: className.includes('is-list') ? opener.offsetWidth : undefined,
                ...(pos ? {left: pos.x, top: pos.y} : {left: 0, top: 0, visibility: 'hidden' as const})
            }}
            onKeyDown={e => {
                e.stopPropagation();
                if ((e.target as Element).closest('input, [role="slider"]') || !e.key.startsWith('Arrow')) {
                    return;
                }
                const items = [...(root.current as HTMLDivElement).querySelectorAll<HTMLElement>('[data-fly-item]')];
                const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
                const now = items.indexOf(doc.activeElement as HTMLElement);
                e.preventDefault();
                items[now < 0 ? (step > 0 ? 0 : items.length - 1) : (now + step + items.length) % items.length]?.focus();
            }}>{children}</div>,
        doc.body
    );
};

export const Fly: React.FC<{
    title: string;
    label: React.ReactNode;
    className?: string;
    /** 弹层自己的类名：is-form 设置，is-list 下拉，is-more、is-zoom。 */
    panel?: string;
    align?: Align;
    /** 一出来就开着。 */
    start?: boolean;
    disabled?: boolean;
    children: (close: () => void) => React.ReactNode;
}> = ({title, label, className = 'p2-tool', panel, align = 'end', start = false, disabled, children}) => {
    const [open, setOpen] = useState(false);
    const button = useRef<HTMLButtonElement>(null);
    // 第一次渲染还没有按钮可贴，等一拍。
    useEffect(() => {
        if (start) setOpen(true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const close = useCallback(() => setOpen(false), []);
    return (
        <>
            <button ref={button} type="button" title={open ? undefined : title} aria-label={title} aria-expanded={open} disabled={disabled}
                className={`${className}${open ? ' is-open' : ''}`}
                onPointerDown={e => {
                    // 外面的 fieldset 禁用时按钮自己没有 disabled，指针事件照样会来。
                    if (e.button === 0 && !e.currentTarget.matches(':disabled')) {
                        e.preventDefault();
                        setOpen(!open);
                    }
                }}
                onClick={e => {
                    // 键盘按出来的 click。
                    if (e.detail === 0) setOpen(!open);
                }}>{label}</button>
            {open && button.current ? <Panel opener={button.current} title={title} align={align} className={panel} close={close}>
                {children(close)}</Panel> : null}
        </>
    );
};

/** 一行：图标、名字、右边的快捷键。给了 check 就是可以勾的，左边留勾的位置。 */
export const Item: React.FC<{
    icon?: React.ReactNode; check?: boolean; hint?: string; onClick: () => void; onPointerEnter?: () => void; children: React.ReactNode;
}> = ({icon, check, hint, onClick, onPointerEnter, children}) => (
    <button type="button" data-fly-item="" className="fly-item" role={check === undefined ? 'menuitem' : 'menuitemcheckbox'}
        aria-checked={check} onClick={onClick} onPointerEnter={onPointerEnter}>
        {check === undefined ? icon : <span className="fly-check">{check ? <LuCheck /> : null}</span>}
        <span>{children}</span>
        {hint ? <kbd>{hint}</kbd> : null}
    </button>
);

/** 一排图标，点一个就选好。 */
export const Strip = <T extends string>({value, items, onPick}: {
    value?: string | null; items: {id: T; icon: React.ReactNode; title: string}[]; onPick: (id: T) => void;
}): React.ReactElement => (
    <div className="fly-strip">
        {items.map(({id, icon, title}) => (
            <button key={id} type="button" data-fly-item="" title={title} aria-label={title} aria-pressed={value === id}
                onClick={() => onPick(id)}>{icon}</button>
        ))}
    </div>
);

/**
 * 画布上先看效果，定下来才改文档、记一步撤销。
 *
 * 看的时候只是换画布上画的那一份（见 useEditor 的 trial）：文档没动，不会存进作品，也不会让协作的人
 * 跟着看你一项项试。面板一关就没了。
 */
export const useTry = (editor: Editor): {show: (doc: Doc) => void; keep: (doc: Doc, ids?: NodeId[]) => void} => {
    const {setTrial, setDoc} = editor;
    useEffect(() => () => setTrial(null), [setTrial]);
    return {
        show: setTrial,
        keep: (doc, ids) => {
            setTrial(null);
            setDoc(doc, ids);
        }
    };
};

export interface Knob {id: string; label: string; min: number; max: number; from: number; step?: number; suffix?: string}

export interface Job {
    title: string;
    knobs: Knob[];
    kinds?: {value: string; label: string}[];
    /** 返回同一份就是没有变化；ids 是做完之后选中哪些，不给就照旧。 */
    run: (doc: Doc, values: Record<string, number>, kind: string) => {doc: Doc; ids?: NodeId[]};
    /** 写在滑杆下面的一句：改成了什么。 */
    note?: (before: Doc, after: Doc) => string;
}

/** 要填数的操作：在同一块面板里拖，画布跟着变。 */
export const JobPage: React.FC<{editor: Editor; job: Job; back: () => void; close: () => void}> = ({editor, job, back, close}) => {
    const {show, keep} = useTry(editor);
    const [values, setValues] = useState<Record<string, number>>(() => Object.fromEntries(job.knobs.map(k => [k.id, k.from])));
    const [kind, setKind] = useState(job.kinds?.[0].value ?? '');
    const made = React.useMemo(() => job.run(editor.doc, values, kind), [job, editor.doc, values, kind]);
    useEffect(() => show(made.doc), [made, show]);
    return (
        <div className="fly-job">
            <button type="button" className="fly-back" onClick={back}><LuChevronLeft />{job.title}</button>
            {job.kinds ? <Segmented value={kind} options={job.kinds} onChange={setKind} /> : null}
            {job.knobs.map(k => (
                <SliderField key={k.id} label={k.label} value={values[k.id]} min={k.min} max={k.max} step={k.step} sliderStep={k.step}
                    suffix={k.suffix} onChange={n => setValues(was => ({...was, [k.id]: n}))} />
            ))}
            {job.note ? <p>{job.note(editor.doc, made.doc)}</p> : null}
            <button type="button" className="fly-go" onClick={() => {
                keep(made.doc, made.ids);
                close();
            }}>{t('应用')}</button>
        </div>
    );
};

/* 下拉选择 ------------------------------------------------------------------ */

const textOf = (node: React.ReactNode): string => {
    if (Array.isArray(node)) return node.map(textOf).join('');
    if (React.isValidElement<{children?: React.ReactNode}>(node)) return textOf(node.props.children);
    return node === null || node === undefined || typeof node === 'boolean' ? '' : String(node);
};

interface OptionProps {value?: string | number; label?: string; disabled?: boolean; children?: React.ReactNode}
interface ChoiceRow {group?: string; value: string; text: string; off?: boolean}

const rowsOf = (nodes: React.ReactNode, out: ChoiceRow[] = []): ChoiceRow[] => {
    React.Children.forEach(nodes, child => {
        if (!React.isValidElement<OptionProps>(child)) return;
        const {props, type} = child;
        if (type === 'option') {
            const text = textOf(props.children);
            out.push({value: String(props.value ?? text), text, off: props.disabled});
            return;
        }
        if (type === 'optgroup') out.push({group: props.label, value: '', text: ''});
        rowsOf(props.children, out);
    });
    return out;
};

/**
 * 写法和原生 `<select>` 一样（里面照写 option / optgroup），样子是我们自己的：系统画的那张选项表
 * 在深色界面里是一块白，而且跟别的弹层不是一套。
 */
export const Choice: React.FC<{
    value: string;
    onChange: (e: {target: {value: string}}) => void;
    children: React.ReactNode;
    className?: string;
    title?: string;
    disabled?: boolean;
    'aria-label'?: string;
}> = ({value, onChange, children, className = '', title, disabled, 'aria-label': label}) => {
    const rows = rowsOf(children);
    const now = rows.find(row => row.group === undefined && row.value === String(value));
    return (
        <Fly title={label ?? title ?? now?.text ?? ''} className={`ve-choice ${className}`} panel="is-list" align="start" disabled={disabled}
            label={<><span>{now?.text}</span><LuChevronDown /></>}>
            {close => rows.map((row, i) => {
                if (row.group !== undefined) return <div key={i} className="fly-group">{row.group}</div>;
                return row.off ? null : (
                    <Item key={i} check={row === now} onClick={() => {
                        close();
                        onChange({target: {value: row.value}});
                    }}>{row.text === '—' ? t('无') : row.text}</Item>
                );
            })}
        </Fly>
    );
};
