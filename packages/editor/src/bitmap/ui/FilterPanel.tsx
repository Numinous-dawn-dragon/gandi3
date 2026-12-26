import React, {useRef, useState} from 'react';
import {LuSquareSplitHorizontal} from 'react-icons/lu';
import {Adjust, Curve, STRAIGHT, curveAt} from '../model/adjust';
import {RGB, parseHex, toHex} from '../model/colour';
import {Filter} from '../model/filter';
import {BitmapSession, FilterModal, defaultWork, isAdjust} from './session';
import {useSession} from './use';
import {t} from '@/i18n';
import {Segmented, SliderField} from '@/paint2/ui/bits';
import {Switch} from '@/paint2/ui/kit';
import {ColourSwatch} from '@/ui/ColourPicker';

/** 调色和滤镜的参数。同一套控件，图层里的调整图层也用它。 */

export const ADJUST_NAMES = (): {type: Adjust['type']; name: string}[] => [
    {type: 'tone', name: t('色相饱和度')}, {type: 'levels', name: t('色阶')}, {type: 'curves', name: t('曲线')},
    {type: 'balance', name: t('色彩平衡')}, {type: 'map', name: t('渐变映射')}, {type: 'posterize', name: t('色调分离')},
    {type: 'threshold', name: t('阈值')}, {type: 'invert', name: t('反相')}, {type: 'replace', name: t('替换颜色')}
];
const FILTER_NAMES = (): {type: Filter['type']; name: string}[] => [
    {type: 'blur', name: t('高斯模糊')}, {type: 'motion', name: t('动感模糊')}, {type: 'sharpen', name: t('锐化')},
    {type: 'mosaic', name: t('马赛克')}, {type: 'noise', name: t('杂色')}, {type: 'bloom', name: t('辉光')},
    {type: 'chroma', name: t('色散')}, {type: 'outline', name: t('描边')}, {type: 'offset', name: t('位移')},
    {type: 'lines', name: t('亮度转透明')}, {type: 'median', name: t('去杂点')}, {type: 'halftone', name: t('半调网点')},
    {type: 'wave', name: t('波浪')}, {type: 'twirl', name: t('旋涡')}, {type: 'vignette', name: t('暗角')}, {type: 'normal', name: t('法线贴图')}
];

const SIDE = 208;

/** 曲线：点空白加点，拖动改，拖出去或双击删。两头只能上下动。 */
export const CurveBox: React.FC<{curve: Curve; colour?: string; onChange: (curve: Curve) => void}> = ({curve, colour = 'currentColor', onChange}) => {
    const box = useRef<SVGSVGElement>(null);
    const at = curveAt(curve);
    const point = (e: {clientX: number; clientY: number}): {x: number; y: number} => {
        const r = (box.current as SVGSVGElement).getBoundingClientRect();
        return {x: (e.clientX - r.left) / r.width, y: 1 - ((e.clientY - r.top) / r.height)};
    };
    const start = (e: React.PointerEvent, index: number): void => {
        e.preventDefault();
        e.stopPropagation();
        let list = [...curve];
        let i = index;
        if (i < 0) {
            const p = point(e);
            i = list.findIndex(q => q.x > p.x);
            i = i < 0 ? list.length - 1 : Math.max(1, i);
            list.splice(i, 0, {x: p.x, y: Math.min(1, Math.max(0, p.y))});
            onChange(list);
        }
        const full = list;
        const move = (ev: PointerEvent): void => {
            const p = point(ev);
            const end = i === 0 || i === full.length - 1;
            if (!end && (p.y < -0.12 || p.y > 1.12)) {
                list = full.filter((_, n) => n !== i);
            } else {
                const x = end ? full[i].x : Math.min(full[i + 1].x - 0.01, Math.max(full[i - 1].x + 0.01, p.x));
                list = full.map((q, n) => (n === i ? {x, y: Math.min(1, Math.max(0, p.y))} : q));
            }
            onChange(list);
        };
        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };
    return (
        <svg ref={box} className="be-curve" viewBox={`0 0 ${SIDE} ${SIDE}`} onPointerDown={e => start(e, -1)}>
            {[1, 2, 3].map(i => <path key={i} className="is-grid" d={`M${i * SIDE / 4} 0V${SIDE}M0 ${i * SIDE / 4}H${SIDE}`} />)}
            <path className="is-line" style={{stroke: colour}} d={Array.from({length: 65}, (_, i) =>
                `${i ? 'L' : 'M'}${(i / 64 * SIDE).toFixed(1)} ${((1 - at(i / 64)) * SIDE).toFixed(1)}`).join('')} />
            {curve.map((p, i) => <circle key={i} cx={p.x * SIDE} cy={(1 - p.y) * SIDE} r={5} onPointerDown={e => start(e, i)}
                onDoubleClick={() => i > 0 && i < curve.length - 1 && onChange(curve.filter((_, n) => n !== i))} />)}
        </svg>
    );
};

export const AdjustEditor: React.FC<{session: BitmapSession; adjust: Adjust; onChange: (adjust: Adjust) => void}> = ({adjust, onChange}) => {
    const [channel, setChannel] = useState<'rgb' | 'r' | 'g' | 'b'>('rgb');
    const [range, setRange] = useState<'shadows' | 'middle' | 'lights'>('middle');
    switch (adjust.type) {
    case 'tone':
        return <>
            <SliderField label={t('色相')} value={adjust.hue} min={-180} max={180} onChange={hue => onChange({...adjust, hue})} />
            <SliderField label={t('饱和度')} value={adjust.saturation} min={-100} max={100} onChange={saturation => onChange({...adjust, saturation})} />
            <SliderField label={t('明度')} value={adjust.lightness} min={-100} max={100} onChange={lightness => onChange({...adjust, lightness})} />
            <SliderField label={t('对比度')} value={adjust.contrast} min={-100} max={100} onChange={contrast => onChange({...adjust, contrast})} />
        </>;
    case 'levels':
        return <>
            <SliderField label={t('黑场')} value={adjust.black} min={0} max={254} onChange={black => onChange({...adjust, black, white: Math.max(black + 1, adjust.white)})} />
            <SliderField label={t('中间调')} value={adjust.gamma} min={0.1} max={4} step={0.05} onChange={gamma => onChange({...adjust, gamma})} />
            <SliderField label={t('白场')} value={adjust.white} min={1} max={255} onChange={white => onChange({...adjust, white, black: Math.min(white - 1, adjust.black)})} />
            <SliderField label={t('输出暗部')} value={adjust.low} min={0} max={255} onChange={low => onChange({...adjust, low})} />
            <SliderField label={t('输出亮部')} value={adjust.high} min={0} max={255} onChange={high => onChange({...adjust, high})} />
        </>;
    case 'curves':
        return <>
            <Segmented value={channel} onChange={setChannel} options={[
                {value: 'rgb', label: 'RGB'}, {value: 'r', label: t('红')}, {value: 'g', label: t('绿')}, {value: 'b', label: t('蓝')}
            ]} />
            <CurveBox curve={adjust[channel]} colour={{rgb: undefined, r: '#ff5a5a', g: '#4ccb6a', b: '#5a9bff'}[channel]}
                onChange={curve => onChange({...adjust, [channel]: curve})} />
            <button type="button" className="be-wide" onClick={() => onChange({...adjust, [channel]: STRAIGHT})}>{t('还原这条曲线')}</button>
        </>;
    case 'balance':
        return <>
            <Segmented value={range} onChange={setRange} options={[
                {value: 'shadows', label: t('暗部')}, {value: 'middle', label: t('中间调')}, {value: 'lights', label: t('亮部')}
            ]} />
            {[t('青 — 红'), t('洋红 — 绿'), t('黄 — 蓝')].map((label, i) => <SliderField key={label} label={label} value={adjust[range][i]}
                min={-100} max={100} onChange={v => onChange({...adjust, [range]: adjust[range].map((o, n) => (n === i ? v : o)) as unknown as RGB})} />)}
        </>;
    case 'map':
        return <>
            {[...adjust.stops].map((stop, i) => (
                <div key={i} className="be-stop">
                    <ColourSwatch value={toHex(...stop.colour as [number, number, number])}
                        onChange={c => onChange({...adjust, stops: adjust.stops.map((s, n) => (n === i ? {...s, colour: parseHex(c)} : s))})} />
                    <SliderField label="" value={Math.round(stop.at * 100)} min={0} max={100} suffix="%"
                        onChange={v => onChange({...adjust, stops: adjust.stops.map((s, n) => (n === i ? {...s, at: v / 100} : s))})} />
                    <button type="button" title={t('删除')} disabled={adjust.stops.length <= 2}
                        onClick={() => onChange({...adjust, stops: adjust.stops.filter((_, n) => n !== i)})}>×</button>
                </div>
            ))}
            <button type="button" className="be-wide" disabled={adjust.stops.length >= 8}
                onClick={() => onChange({...adjust, stops: [...adjust.stops, {at: 0.75, colour: [255, 200, 120]}]})}>{t('添加颜色')}</button>
        </>;
    case 'posterize':
        return <SliderField label={t('级数')} value={adjust.levels} min={2} max={24} onChange={levels => onChange({...adjust, levels})} />;
    case 'threshold':
        return <SliderField label={t('阈值')} value={adjust.at} min={0} max={255} onChange={at => onChange({...adjust, at})} />;
    case 'invert':
        return null;
    case 'replace':
        return <>
            {(['from', 'to'] as const).map(side => <div key={side} className="p2-field">
                <span className="p2-field-label">{side === 'from' ? t('原来的') : t('换成')}</span>
                <ColourSwatch value={toHex(...adjust[side] as [number, number, number])} showHex onChange={c => onChange({...adjust, [side]: parseHex(c)})} />
            </div>)}
            <SliderField label={t('容差')} value={adjust.tolerance} min={0} max={255} onChange={tolerance => onChange({...adjust, tolerance})} />
        </>;
    }
};

const FilterEditor: React.FC<{filter: Filter; pixel: boolean; onChange: (filter: Filter) => void}> = ({filter, pixel, onChange}) => {
    const slide = <K extends string>(label: string, key: K, min: number, max: number, step = 1, suffix?: string): React.ReactNode => (
        <SliderField label={label} value={(filter as unknown as Record<K, number>)[key]} min={min} max={max} step={step} suffix={suffix}
            onChange={v => onChange({...filter, [key]: v} as Filter)} />
    );
    const angle = 'angle' in filter ? <SliderField label={t('角度')} value={Math.round(filter.angle * 180 / Math.PI)} min={-180} max={180}
        suffix="°" onChange={v => onChange({...filter, angle: v * Math.PI / 180})} /> : null;
    switch (filter.type) {
    case 'blur':
        return slide(t('半径'), 'radius', 0, 100);
    case 'motion':
        return <>{slide(t('距离'), 'distance', 1, 200)}{angle}</>;
    case 'sharpen':
        return <>{slide(t('强度'), 'amount', 0, 3, 0.05)}{slide(t('半径'), 'radius', 1, 20)}</>;
    case 'mosaic':
        return slide(t('格子大小'), 'size', 2, 100);
    case 'noise':
        return <>
            {slide(t('强度'), 'amount', 0, 1, 0.01)}
            <label className="be-line"><span>{t('单色')}</span><Switch on={filter.mono} title={t('单色')} onChange={mono => onChange({...filter, mono})} /></label>
        </>;
    case 'bloom':
        return <>{slide(t('强度'), 'amount', 0, 3, 0.05)}{slide(t('半径'), 'radius', 2, 120)}</>;
    case 'chroma':
        return <>{slide(t('距离'), 'distance', 0, 40)}{angle}</>;
    case 'median':
        return slide(t('半径'), 'radius', 1, 3);
    case 'halftone':
        return <>
            <div className="p2-field"><span className="p2-field-label">{t('颜色')}</span>
                <ColourSwatch value={toHex(...filter.colour as [number, number, number])} showHex onChange={c => onChange({...filter, colour: parseHex(c)})} /></div>
            {slide(t('格子大小'), 'size', 3, 60)}{angle}
        </>;
    case 'wave':
        return <>{slide(t('起伏'), 'amount', 0, 60)}{slide(t('波长'), 'length', 4, 400)}{angle}</>;
    case 'twirl':
        return <>{angle}{slide(t('范围'), 'radius', 0.1, 1.5, 0.05)}</>;
    case 'vignette':
        return <>{slide(t('强度'), 'amount', 0, 1, 0.01)}{slide(t('范围'), 'size', 0.05, 1, 0.01)}</>;
    case 'normal':
        return <>{slide(t('起伏'), 'strength', 0.2, 10, 0.1)}<p className="be-note">{t('按明暗当高度，算出打光用的法线贴图。')}</p></>;
    case 'outline':
        return <>
            <div className="p2-field"><span className="p2-field-label">{t('颜色')}</span>
                <ColourSwatch value={toHex(...filter.colour as [number, number, number])} showHex onChange={c => onChange({...filter, colour: parseHex(c)})} /></div>
            {pixel ? <label className="be-line"><span>{t('包住拐角')}</span><Switch on={Boolean(filter.corners)} title={t('包住拐角')}
                onChange={corners => onChange({...filter, corners})} /></label> : null}
            {slide(t('粗细'), 'size', 1, pixel ? 8 : 60)}
            <Segmented value={filter.side} onChange={side => onChange({...filter, side})}
                options={[{value: 'outside', label: t('外侧')}, {value: 'inside', label: t('内侧')}]} />
        </>;
    case 'offset':
        return <>{slide('X', 'dx', -512, 512)}{slide('Y', 'dy', -512, 512)}</>;
    case 'lines':
        return <p className="be-note">{t('亮的地方变透明，暗的地方留下。用来去掉扫描线稿的白底。')}</p>;
    }
};

/** 左侧一栏：先挑，再调。 */
const FilterPanel: React.FC<{session: BitmapSession}> = ({session}) => {
    const {doc, modal, colour, back} = useSession(session);
    const live = modal instanceof FilterModal ? modal : null;
    const list = (items: {type: Filter['type'] | Adjust['type']; name: string}[]): React.ReactNode => items.map(item =>
        <button key={item.type} type="button" className={live?.work.type === item.type ? 'is-on' : ''}
            onClick={() => session.beginFilter(defaultWork(item.type, colour, back, Math.max(doc.width, doc.height), doc.pixel))}>{item.name}</button>);
    const change = (work: Filter | Adjust): void => void live?.update(work);
    return (
        <div className="be-col be-filters">
            <div className="be-head"><b>{t('调色和滤镜')}</b></div>
            <div className="be-params">
                {live ? <>
                    {isAdjust(live.work) ? <AdjustEditor session={session} adjust={live.work} onChange={change} /> :
                        <FilterEditor filter={live.work} pixel={doc.pixel} onChange={change} />}
                    <div className="be-row">
                        <button type="button" className={`p2-tool${live.compare ? ' is-on' : ''}`} title={t('按住看原图')} aria-label={t('按住看原图')}
                            onPointerDown={e => {
                                e.currentTarget.setPointerCapture(e.pointerId);
                                live.peek(true);
                            }} onPointerUp={() => live.peek(false)} onPointerCancel={() => live.peek(false)}><LuSquareSplitHorizontal /></button>
                        <span className="be-hint be-gap" role="status">{live.busy ? t('处理中…') : ''}</span>
                        <button type="button" onClick={() => live.cancel()}>{t('取消')}</button>
                        <button type="button" className="be-primary" onClick={() => void live.land()}>{t('应用', {_: '变换'})}</button>
                    </div>
                </> : null}
                <div className="be-choices"><b>{t('调色')}</b>{list(ADJUST_NAMES())}</div>
                <div className="be-choices"><b>{t('滤镜')}</b>{list(FILTER_NAMES())}</div>
            </div>
        </div>
    );
};

export default FilterPanel;
