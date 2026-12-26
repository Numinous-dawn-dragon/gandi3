import {Choice} from '@/paint2/ui/Fly';
import {useMemo, useState} from 'react';
import {LuClock3, LuLink2, LuPlus, LuSparkles, LuTrash2, LuX} from 'react-icons/lu';
import {t} from '@/i18n';
import {MotionPreview} from './MotionPreview';
import {
    axes, axisTitle, curveTitle, initial, MotionDuration, MotionNumber, MotionTuning, numeric, own,
    type Axis, type MotionSpec, type Timing
} from './MotionTuning';
import './motion.css';

type States = Record<string, MotionSpec>;
type Props = {
    schema: any;
    value: string;
    change: (value: string) => void;
    source: object;
    preview: () => {ui: any; node: any};
};

const parse = (raw: string): States | null => {
    if (!raw) return {};
    try {
        const result = JSON.parse(raw);
        if (result && typeof result === 'object' && !Array.isArray(result) &&
            Object.values(result).every(s => s && typeof s === 'object' && !Array.isArray(s))) return result;
    } catch { /* Preserve malformed data until the author chooses to replace it. */ }
    return null;
};

const example: Record<Axis, number> = {scale: 110, rotation: -5, dx: 8, dy: 6, opacity: 70, fillPercent: 50};
const dynamic = (key: string) => key === 'spring' || key === 'glide';

export const MotionControls = ({schema, value, change, preview, source}: Props) => {
    const [open, expand] = useState(false);
    const parsed = useMemo(() => parse(value), [value]);
    const [state, select] = useState(() => parsed?.hover ? 'hover' : Object.keys(parsed || {})[0] || 'hover');
    const [custom, name] = useState<string | null>(null);
    const [editing, edit] = useState<Axis | null>(null);
    const states = parsed || {};
    const labels: Record<string, string> = {
        normal: t('普通'), hover: t('悬停'), pressed: t('按下'), focus: t('焦点'),
        selected: t('选中'), on: t('开启'), disabled: t('禁用')
    };
    const nameOf = (key: string) => own(labels, key) ? labels[key] : key;
    const keys = [...new Set([...Object.keys(labels), ...Object.keys(states), state])];
    const spec = own(states, state) ? states[state] : null;
    const enabled = !!spec;
    // The miniature is a disposable VM tree, never a second running copy of the project.
    const tree = useMemo(() => open && enabled ? preview() : undefined, [open, enabled, source, value]);
    const used = axes.filter(key => spec && own(spec, key));
    const axis = editing && used.includes(editing) ? editing : null;
    const tune = axis ? {...spec, ...spec?.axes?.[axis]} : spec || {};
    const easing = String(tune.easing || 'out');
    const [lastCurve, remember] = useState('out');
    const update = (patch: MotionSpec) => change(JSON.stringify({...states, [state]: patch}));
    const save = (patch: Timing) => {
        if (!axis) return update({...spec, ...patch});
        const separate = {...spec?.axes, [axis]: {...spec?.axes?.[axis], ...patch}};
        update({...spec, axes: separate});
    };
    const clearTiming = (key: Axis, remove = false) => {
        const next = {...spec};
        const separate = {...next.axes};
        delete separate[key];
        if (Object.keys(separate).length) next.axes = separate;
        else delete next.axes;
        if (remove) delete next[key];
        update(next);
        if (axis === key) edit(null);
    };
    const choose = (key: string) => { select(key); name(null); edit(null); };
    const create = (key: string) => {
        choose(key);
        if (own(states, key)) return;
        const start = {duration: .32, easing: 'out', ...(key === 'disabled' ? {opacity: 55} :
            {scale: key === 'normal' ? 100 : key === 'pressed' ? 92 : 108})};
        change(JSON.stringify({...states, [key]: start}));
    };
    const remove = () => {
        const next = {...states};
        delete next[state];
        change(Object.keys(next).length ? JSON.stringify(next) : '');
        edit(null);
    };
    const newState = () => { if (custom?.trim()) create(custom.trim()); };
    const title = axis ? axisTitle(axis) : t('共用动效');
    return <details className="p2-section gui-motion" onToggle={e => expand(e.currentTarget.open)}>
        <summary><LuSparkles size={14}/>{t('状态动效')} {Object.keys(states).length || ''}</summary>
        {open && <div className="gm-panel">
            {!parsed && <p role="alert">{t('动效数据无效，新增状态会替换原数据')}</p>}
            <div className="gm-state">
                <Choice value={state} aria-label={t('状态')} onChange={e => choose(e.target.value)}>
                    {keys.map(key => <option key={key} value={key}>{own(states, key) ? '● ' : ''}{nameOf(key)}</option>)}
                </Choice>
                <button type="button" aria-label={t('自定义状态')} title={t('自定义状态')} aria-expanded={custom !== null}
                    onClick={() => name(custom === null ? '' : null)}><LuPlus/></button>
                {spec && <button type="button" aria-label={t('移除此状态动效')} title={t('移除此状态动效')}
                    onClick={remove}><LuTrash2/></button>}
            </div>
            {custom !== null && <div className="gm-custom">
                <input autoFocus value={custom} placeholder={t('状态名称')} aria-label={t('状态名称')}
                    onChange={e => name(e.target.value)}
                    onKeyDown={e => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Enter') newState();
                        if (e.key === 'Escape') name(null);
                    }}/>
                <button type="button" disabled={!custom.trim()} onClick={newState}>{t('确定')}</button>
            </div>}
            {!spec ? <button type="button" className="gm-enable" onClick={() => create(state)}><LuPlus/>{t('启用动效')}</button> :
                <>
                    {tree?.node ? <MotionPreview key={state} tree={tree} state={state} raw={value} label={nameOf(state)}
                        schema={schema} states={states} axis={axis}/> : <p>{t('当前元素无法预览')}</p>}
                    <div className="gm-timing" key={'timing ' + state + (axis || '')}>
                        <div className="gm-heading">
                            <strong>{title}</strong>
                            {axis && <>
                                {spec.axes?.[axis] && <button type="button" title={t('恢复共用动效')}
                                    aria-label={t('恢复共用动效')} onClick={() => clearTiming(axis)}><LuLink2/></button>}
                                <button type="button" onClick={() => edit(null)}>{t('完成')}</button>
                            </>}
                        </div>
                        <div className="gm-modes" role="group" aria-label={t('曲线')}>
                            {(['curve', 'spring', 'glide'] as const).map(key => <button key={key} type="button"
                                data-motion={key}
                                aria-pressed={key === 'curve' ? !dynamic(easing) : easing === key}
                                onClick={() => {
                                    if (key === 'curve' && !dynamic(easing)) return;
                                    if (!dynamic(easing)) remember(easing);
                                    save({easing: key === 'curve' ? lastCurve : key});
                                }}>
                                {key === 'curve' ? t('曲线') : key === 'spring' ? t('弹簧') : t('跟随')}
                            </button>)}
                        </div>
                        {!dynamic(easing) && <Choice value={easing} aria-label={t('缓动曲线')}
                            onChange={e => save({easing: e.target.value})}>
                            {Object.keys(schema.options.easing).filter(key => !dynamic(key)).map(key =>
                                <option key={key} value={key}>{curveTitle(schema, key)}</option>)}
                        </Choice>}
                        <MotionDuration spec={tune} change={save}/>
                        <MotionTuning schema={schema} mode={easing} spec={tune} change={save}/>
                    </div>
                    <div className="gm-properties">
                        <div className="gm-heading">
                            <strong>{t('目标值')}</strong>
                            {used.length < axes.length && <Choice aria-label={t('添加属性')} value="" onChange={e => {
                                const key = e.target.value as Axis;
                                if (axes.includes(key)) update({...spec, [key]: example[key]});
                            }}>
                                <option value="" disabled>{t('添加属性')}</option>
                                {axes.filter(key => !used.includes(key)).map(key =>
                                    <option key={key} value={key}>{axisTitle(key)}</option>)}
                            </Choice>}
                        </div>
                        {used.map(key => {
                            const percent = key === 'opacity' || key === 'fillPercent';
                            const min = percent ? 0 : key === 'scale' ? .01 : -1e7;
                            const max = percent ? 100 : key === 'scale' ? 1e4 : 1e7;
                            const timingLabel = t('单独调整{name}的动效', {name: axisTitle(key)});
                            return <div className="gm-property" key={key} data-axis={key} data-custom={!!spec.axes?.[key]}>
                                <span>{axisTitle(key)}</span>
                                <MotionNumber label={axisTitle(key)} unit={percent || key === 'scale' ? '%' : key === 'rotation' ? '°' : ''}
                                    value={numeric(spec[key], initial[key], min, max)} min={min} max={max} step={1}
                                    change={next => update({...spec, [key]: next})}/>
                                <button type="button" title={timingLabel} aria-label={timingLabel} aria-pressed={axis === key}
                                    onClick={() => edit(axis === key ? null : key)}><LuClock3/></button>
                                <button type="button" title={t('移除属性')} aria-label={t('移除属性')}
                                    onClick={() => clearTiming(key, true)}><LuX/></button>
                            </div>;
                        })}
                    </div>
                </>}
        </div>}
    </details>;
};
