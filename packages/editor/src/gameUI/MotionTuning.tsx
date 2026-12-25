import {useState} from 'react';
import {getLocale, t} from '@/i18n';

export type Timing = {easing?: string; duration?: number; delay?: number; frequency?: number; damping?: number; spring?: number};
export type Axis = 'scale' | 'rotation' | 'dx' | 'dy' | 'opacity' | 'fillPercent';
export type MotionSpec = Timing & Partial<Record<Axis, number>> & {axes?: Partial<Record<Axis, Timing>>};
export const initial: Record<Axis, number> = {scale: 100, rotation: 0, dx: 0, dy: 0, opacity: 100, fillPercent: 100};
export const axes = Object.keys(initial) as Axis[];
export const own = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);
export const numeric = (raw: unknown, fallback: number, min: number, max: number) => {
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};
export const seconds = (spec: Timing) => numeric(spec.duration, .16, 0, 60) + numeric(spec.delay, 0, 0, 60);
export const axisTitle = (key: Axis) => ({
    scale: t('缩放', {_: '状态动效'}), rotation: t('旋转'), dx: t('水平偏移'), dy: t('垂直偏移'), opacity: t('不透明度'), fillPercent: t('填充比例')
})[key];
export const curveTitle = (schema: any, key: string) => {
    if (getLocale() !== 'en') return schema.options.easing[key] || key;
    const names: Record<string, string> = {
        linear: 'Linear', in: 'Ease in', out: 'Ease out', smooth: 'Ease in & out', back: 'Back',
        elastic: 'Elastic', bounce: 'Bounce', spring: 'Spring', glide: 'Glide'
    };
    return names[key] || key;
};

type NumberProps = {
    label: string; value: number; min: number; max: number; step: number; unit?: string; change: (value: number) => void;
};
export const MotionNumber = ({label, value, min, max, step, unit, change}: NumberProps) => {
    const [draft, type] = useState<string | null>(null);
    return <span className="gm-number">
        <input aria-label={label} type="number" step={step} min={min} max={max}
            value={draft ?? Number(value.toFixed(3))} onChange={e => {
                type(e.target.value);
                const next = e.target.valueAsNumber;
                if (Number.isFinite(next)) change(numeric(next, value, min, max));
            }}
            onBlur={() => type(null)} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}/>
        {unit && <span aria-hidden="true">{unit}</span>}
    </span>;
};

export const MotionDuration = ({spec, change}: {spec: Timing; change: (patch: Timing) => void}) =>
    <div className="gm-times">
        <label>{t('时长')}<MotionNumber label={t('时长（秒）')} value={numeric(spec.duration, .16, 0, 60)}
            min={0} max={60} step={.01} unit="s" change={duration => change({duration})}/></label>
        <label>{t('延迟')}<MotionNumber label={t('延迟（秒）')} value={numeric(spec.delay, 0, 0, 60)}
            min={0} max={60} step={.01} unit="s" change={delay => change({delay})}/></label>
    </div>;

type TuningProps = {
    schema: any; mode: string; spec: Record<string, unknown>; change: (patch: Timing) => void;
};
export const MotionTuning = ({mode, schema, spec, change}: TuningProps) => {
    const slider = (key: 'frequency' | 'damping' | 'spring', label: string, hint: string, min: number, max: number) => {
        const value = numeric(spec[key], schema.defaults[key], min, max);
        const set = (next: number) => change({[key]: next});
        return <div key={key} className="gm-slider" title={hint}>
            <span>{label}</span>
            <input aria-label={label} type="range" min={min} max={max} step={.05} value={value}
                style={{'--gm-percent': (value - min) / (max - min) * 100 + '%'} as React.CSSProperties}
                onChange={e => set(e.target.valueAsNumber)}/>
            <MotionNumber label={label} value={value} min={min} max={max} step={.05} change={set}/>
        </div>;
    };
    return <div className="gm-tuning">
        {mode === 'back' && slider('spring', t('回弹'), t('数值越大，越过终点的幅度越大'), 0, 12)}
        {mode === 'spring' && <>
            {slider('frequency', t('跟手'), t('数值越大，越快追上目标。时长不变时，往复次数也会增加。'), .25, 20)}
            {slider('damping', t('阻尼'), t('数值越大，回摆越快减弱。改目标时会保留当前速度。'), 0, 40)}
        </>}
        {mode === 'elastic' && <>
            {slider('frequency', t('次数'), t('弹性次数'), .25, 20)}
            {slider('damping', t('衰减'), t('衰减速度'), 0, 40)}
        </>}
        {mode === 'glide' && <p>{t('平滑追向目标，缩短时长更跟手。')}</p>}
    </div>;
};
