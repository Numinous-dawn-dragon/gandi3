import React, {useMemo, useState} from 'react';
import {LuBookmark, LuBookmarkCheck, LuCopy, LuDownload, LuPin, LuPinOff, LuPlus, LuTrash2, LuUpload, LuX} from 'react-icons/lu';
import {Brush, TipImage, baseBrush} from '../model/brush';
import {GRAINS, GROUPS, TIPS} from '../model/library';
import {allBrushes, brushById, prefs, setPrefs} from '../io/prefs';
import {readAbr} from '../io/abr';
import {loadImage, pixelsOf} from '../io/costume';
import {BitmapSession, inkToolOf} from './session';
import {BrushArt, Btn, TipArt, pickFile, saveFile, usePrefs, useSession} from './use';
import {t, tm} from '@/i18n';
import {Scrub} from '@/paint2/ui/Scrub';
import {Segmented, Select, SliderField} from '@/paint2/ui/bits';
import {Switch} from '@/paint2/ui/kit';
import {toast} from '@/ui/toast';

const keep = (patch: Parameters<typeof setPrefs>[0]): void => {
    if (!setPrefs(patch)) {
        toast.warn(t('浏览器存储空间已满，这次的改动下次打开会丢失'));
    }
};

const saveBrush = (brush: Brush, custom: readonly Brush[]): void =>
    keep({custom: custom.some(b => b.id === brush.id) ? custom.map(b => (b.id === brush.id ? brush : b)) : [brush, ...custom]});

/** 笔刷文件：就是笔刷设置的 JSON，笔尖图写成 base64。 */
const FORMAT = 'gandi-brushes';
const pack = (_: string, value: unknown): unknown => (value instanceof Uint8Array ?
    {$bytes: btoa(Array.from(value, b => String.fromCharCode(b)).join(''))} : value);
const unpack = (_: string, value: unknown): unknown => {
    const bytes = (value as {$bytes?: unknown} | null)?.$bytes;
    return typeof bytes === 'string' ? Uint8Array.from(atob(bytes), c => c.charCodeAt(0)) : value;
};

const isTip = (tip: unknown): tip is Brush['tip'] => {
    const image = tip as TipImage;
    return tip === 'round' || (Number.isInteger(image?.size) && image.size > 0 && image.size <= 1024 &&
        image.data instanceof Uint8Array && image.data.length === image.size ** 2);
};

/** 文件是别人给的：数值夹到范围里，图的大小对不上就不收。 */
const cleanBrush = (raw: Brush): Brush | null => {
    if (!isTip(raw?.tip) || (raw.grain && !isTip(raw.grain.image)) || (raw.dual && !isTip(raw.dual.tip))) {
        return null;
    }
    const brush = {...baseBrush, ...raw, id: `my.${crypto.randomUUID()}`, name: String(raw.name ?? t('笔刷')).slice(0, 40), group: 'mine'};
    const ranges: Partial<Record<keyof Brush, [number, number]>> = {
        size: [1, 500], hardness: [0, 1], roundness: [0.05, 1], angle: [-7, 7], spacing: [0.01, 10], flow: [0.01, 1], scatter: [0, 10],
        sizeJitter: [0, 1], flowJitter: [0, 1], minSize: [0, 1], minFlow: [0, 1], taperIn: [0, 50], taperOut: [0, 50]
    };
    for (const [key, high] of [['tiltSize', 10], ['tiltFlow', 1]] as const) {
        const value = Number(brush[key]);
        brush[key] = value > 0 ? Math.min(high, value) : undefined;
    }
    for (const [key, [low, high]] of Object.entries(ranges) as [keyof Brush, [number, number]][]) {
        const value = Number(brush[key]);
        Object.assign(brush, {[key]: Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : baseBrush[key as keyof typeof baseBrush]});
    }
    return brush;
};

const importBrushes = async (custom: readonly Brush[]): Promise<Brush | null> => {
    const file = await pickFile('.gdbrush,.json,.abr');
    if (!file) {
        return null;
    }
    try {
        let found: Brush[];
        if (/\.abr$/i.test(file.name)) {
            found = readAbr(new Uint8Array(await file.arrayBuffer()), file.name.replace(/\.[^.]+$/, '')) ?? [];
        } else {
            const data = JSON.parse(await file.text(), unpack) as {format?: string; brushes?: Brush[]};
            found = data.format === FORMAT ? data.brushes ?? [] : [];
        }
        const list = found.slice(0, 500).map(cleanBrush).filter((b): b is Brush => b !== null);
        if (!list.length) {
            throw new Error(t('文件里没有能用的笔刷'));
        }
        keep({custom: [...list, ...custom]});
        toast.success(t('已导入 {n} 支笔刷', {n: list.length}));
        return list[0];
    } catch (error) {
        toast.error(t('导入失败：{message}', {message: (error as Error).message}));
        return null;
    }
};

export const BrushLibrary: React.FC<{session: BitmapSession; onEdit: () => void}> = ({session, onEdit}) => {
    const {doc, hands, tool} = useSession(session);
    const {custom, recent, favourite} = usePrefs();
    const current = hands[inkToolOf(tool) ?? 'brush'].brush;
    const [group, setGroup] = useState(current.group === 'mine' ? 'mine' : doc.pixel ? 'pixel' : current.group);
    const [query, setQuery] = useState('');
    const groups = [
        {id: 'recent', name: t('最近')}, {id: 'favourite', name: t('收藏')}, {id: 'mine', name: t('我的')},
        ...GROUPS.map(g => ({id: g.id, name: t(g.name)}))
    ];
    const list = useMemo(() => {
        const byIds = (ids: readonly string[]): Brush[] => ids.map(brushById).filter((b): b is Brush => Boolean(b));
        const text = query.trim().toLowerCase();
        return text ? allBrushes().filter(b => t(b.name).toLowerCase().includes(text)) :
            group === 'recent' ? byIds(recent) : group === 'favourite' ? byIds(favourite) :
                group === 'mine' ? custom : allBrushes().filter(b => b.group === group && !custom.includes(b));
    }, [group, query, custom, recent, favourite]);

    const make = (from: Partial<Brush>): void => {
        const brush: Brush = {...baseBrush, ...from, id: `my.${crypto.randomUUID()}`, group: 'mine', name: from.name ?? t('我的笔刷')};
        saveBrush(brush, custom);
        session.pickBrush(brush);
        onEdit();
    };
    return (
        <div className="be-col be-lib">
            <div className="be-head">
                <input className="be-search" value={query} placeholder={t('搜索笔刷')} onChange={e => setQuery(e.target.value)} />
                <Btn title={t('导入笔刷（.gdbrush、.abr）')} onClick={() => void importBrushes(custom).then(b => b && session.pickBrush(b))}><LuUpload /></Btn>
                <Btn title={t('新建笔刷')} onClick={() => make({size: 24})}><LuPlus /></Btn>
            </div>
            <div className="be-split">
                <div className="be-tabs" role="tablist">
                    {groups.map(g => <button key={g.id} type="button" role="tab" aria-selected={!query && g.id === group}
                        className={!query && g.id === group ? 'is-on' : ''} onClick={() => {
                            setQuery('');
                            setGroup(g.id);
                        }}>{g.name}</button>)}
                </div>
                <div className="be-cards">
                    {list.length ? list.map(brush => (
                        <div key={brush.id} className={`be-card${brush.id === current.id ? ' is-on' : ''}`}>
                            <button type="button" className="be-card-main" onClick={() => session.pickBrush(brush)} onDoubleClick={onEdit}>
                                <span><em>{t(brush.name)}</em><small>{brush.size}</small></span>
                                <BrushArt brush={brush} width={172} height={42} />
                            </button>
                            <Btn title={favourite.includes(brush.id) ? t('取消收藏') : t('收藏')} on={favourite.includes(brush.id)}
                                onClick={() => keep({favourite: favourite.includes(brush.id) ?
                                    favourite.filter(id => id !== brush.id) : [brush.id, ...favourite]})}>
                                {favourite.includes(brush.id) ? <LuBookmarkCheck /> : <LuBookmark />}
                            </Btn>
                        </div>
                    )) : <p className="be-empty">{group === 'mine' ? t('自己做的、导入的笔刷会出现在这里') : t('这里还没有笔刷')}</p>}
                </div>
            </div>
        </div>
    );
};

/** 改手上的笔刷：自己的存下来；内置的只改手上这一份，要留就另存。 */
const changeBrush = (session: BitmapSession, patch: Partial<Brush>): void => {
    const {brush} = session.state.hands[inkToolOf(session.state.tool) ?? 'brush'];
    const {custom} = prefs();
    const next = {...brush, ...patch};
    session.setHand({brush: next, ...(patch.size ? {size: patch.size} : {})});
    if (custom.some(b => b.id === brush.id)) {
        saveBrush(next, custom);
    }
};

interface Param {
    name: string;
    min: number;
    max: number;
    suffix?: string;
    step?: number;
    read: (brush: Brush) => number;
    write: (value: number) => Partial<Brush>;
}
type Plain = 'hardness' | 'roundness' | 'spacing' | 'flow' | 'scatter' | 'sizeJitter' | 'flowJitter';
const percentOf = (key: Plain, name: string, max = 100, min = 0): Param =>
    ({name, min, max, suffix: '%', read: brush => brush[key] * 100, write: n => ({[key]: n / 100})});
/** 能单独固定到画笔设置里的参数。 */
const PARAMS = {
    hardness: percentOf('hardness', tm('硬度')),
    roundness: percentOf('roundness', tm('圆度'), 100, 5),
    angle: {name: tm('角度'), min: -180, max: 180, suffix: '°', read: b => b.angle * 180 / Math.PI, write: n => ({angle: n * Math.PI / 180})},
    spacing: percentOf('spacing', tm('间距'), 300, 1),
    flow: percentOf('flow', tm('流量'), 100, 1),
    scatter: percentOf('scatter', tm('散布'), 400),
    sizeJitter: percentOf('sizeJitter', tm('大小随机')),
    flowJitter: percentOf('flowJitter', tm('浓淡随机')),
    taperIn: {name: tm('起笔变细'), min: 0, max: 20, step: 0.5, read: b => b.taperIn, write: taperIn => ({taperIn})},
    taperOut: {name: tm('收笔变细'), min: 0, max: 20, step: 0.5, read: b => b.taperOut, write: taperOut => ({taperOut})},
    minSize: {name: tm('压力改变大小'), min: 0, max: 100, suffix: '%', read: b => (1 - b.minSize) * 100, write: n => ({minSize: 1 - (n / 100)})},
    minFlow: {name: tm('压力改变浓淡'), min: 0, max: 100, suffix: '%', read: b => (1 - b.minFlow) * 100, write: n => ({minFlow: 1 - (n / 100)})},
    tiltSize: {name: tm('倾斜时变大'), min: 0, max: 600, suffix: '%', read: b => (b.tiltSize ?? 0) * 100, write: n => ({tiltSize: n / 100 || undefined})},
    tiltFlow: {name: tm('倾斜时变淡'), min: 0, max: 100, suffix: '%', read: b => (b.tiltFlow ?? 0) * 100, write: n => ({tiltFlow: n / 100 || undefined})},
    wet: {name: tm('湿边'), min: 0, max: 90, suffix: '%', read: b => (b.wet ?? 0) * 100, write: n => ({wet: n / 100 || undefined})}
} satisfies Record<string, Param>;
type ParamId = keyof typeof PARAMS;
const valueOf = (param: Param, brush: Brush): number => Math.round(param.read(brush) / (param.step ?? 1)) * (param.step ?? 1);

/** 固定的那几项。 */
export const PinnedParams: React.FC<{session: BitmapSession; brush: Brush}> = ({session, brush}) => {
    const {params} = usePrefs();
    return <>{params.filter((id): id is ParamId => id in PARAMS && (id !== 'hardness' || brush.tip === 'round')).map(id => {
        const param: Param = PARAMS[id];
        return <Scrub key={id} label={t(param.name)} value={valueOf(param, brush)} min={param.min} max={param.max} suffix={param.suffix}
            onChange={n => changeBrush(session, param.write(n))} />;
    })}</>;
};

type Page = 'tip' | 'path' | 'pen' | 'grain' | 'mix' | 'colour';

export const BrushStudio: React.FC<{session: BitmapSession; onClose: () => void}> = ({session, onClose}) => {
    const {hands, tool, doc} = useSession(session);
    const {custom, params} = usePrefs();
    const {brush} = hands[inkToolOf(tool) ?? 'brush'];
    const [page, setPage] = useState<Page>('tip');
    const own = custom.some(b => b.id === brush.id);
    const original = brushById(brush.id);
    const changed = !own && original !== brush;

    const change = (patch: Partial<Brush>): void => changeBrush(session, patch);
    const field = (id: ParamId): React.ReactNode => {
        const param: Param = PARAMS[id];
        const on = params.includes(id);
        return <SliderField label={t(param.name)} value={valueOf(param, brush)} min={param.min} max={param.max} step={param.step}
            suffix={param.suffix} onChange={n => change(param.write(n))}>
            <Btn title={on ? t('从画笔设置移除') : t('固定到画笔设置')} on={on} onClick={() =>
                keep({params: on ? params.filter(p => p !== id) : [...params, id]})}>{on ? <LuPinOff /> : <LuPin />}</Btn>
        </SliderField>;
    };
    const percent = (label: string, value: number, set: (n: number) => void, max = 100, min = 0): React.ReactNode => (
        <SliderField label={label} value={Math.round(value * 100)} min={min} max={max} suffix="%" onChange={n => set(n / 100)} />
    );
    const tips = (value: Brush['tip'] | undefined, pick: (tip: Brush['tip']) => void): React.ReactNode => (
        <div className="be-tips">
            {TIPS.map(o => <button key={o.id} type="button" title={t(o.name)} className={o.tip === value ? 'is-on' : ''}
                onClick={() => pick(o.tip)}><TipArt tip={o.tip} /></button>)}
            {value && value !== 'round' && !TIPS.some(o => o.tip === value) ?
                <button type="button" className="is-on" title={t('自定义笔尖')}><TipArt tip={value} /></button> : null}
            <button type="button" className="is-add" title={t('用图片做笔尖')} onClick={() => void tipFromFile().then(tip => tip && pick(tip))}>
                <LuPlus size={16} />
            </button>
        </div>
    );
    const {grain, mix, dual, tint} = brush;
    const pages: {id: Page; name: string}[] = [
        {id: 'tip', name: t('笔尖')}, {id: 'path', name: t('笔迹')}, {id: 'pen', name: t('压感')}, {id: 'grain', name: t('纹理')},
        {id: 'mix', name: t('混色')}, {id: 'colour', name: t('变色')}
    ];
    const toggle = (label: string, on: boolean, set: (on: boolean) => void): React.ReactNode => (
        <label className="be-line"><span>{label}</span><Switch on={on} title={label} onChange={set} /></label>
    );
    return (
        <div className="be-col be-studio">
            <div className="be-head">
                <input className="be-search" value={t(brush.name)} readOnly={!own} aria-label={t('笔刷名')}
                    onChange={e => change({name: e.target.value.slice(0, 40)})} />
                {own ? <Btn title={t('导出')} onClick={() => saveFile(
                    new Blob([JSON.stringify({format: FORMAT, brushes: [brush]}, pack)], {type: 'application/json'}), `${brush.name}.gdbrush`
                )}><LuDownload /></Btn> : null}
                {own ? <Btn title={t('删除笔刷')} onClick={() => {
                    keep({custom: custom.filter(b => b.id !== brush.id)});
                    session.pickBrush(brushById(doc.pixel ? 'pixel.one' : 'line.ink') as Brush);
                    onClose();
                }}><LuTrash2 /></Btn> : null}
                <Btn title={t('关闭')} onClick={onClose}><LuX /></Btn>
            </div>
            <div className="be-sample"><BrushArt brush={brush} width={300} height={72} size={brush.pixel ? undefined : 24} /></div>
            {brush.pixel ? (
                <div className="be-params">
                    <div className="p2-field"><span className="p2-field-label">{t('形状')}</span>
                        <Segmented value={brush.pixel.shape} onChange={shape => change({pixel: {...brush.pixel as object, shape} as Brush['pixel']})}
                            options={[{value: 'round', label: t('圆形')}, {value: 'square', label: t('方形')}]} /></div>
                    {toggle(t('抖动（隔一格画一格）'), brush.pixel.dither, dither => change({pixel: {...brush.pixel as object, dither} as Brush['pixel']}))}
                </div>
            ) : <div className="be-split">
                <div className="be-tabs" role="tablist">{pages.map(p => <button key={p.id} type="button" role="tab" aria-selected={p.id === page}
                    className={p.id === page ? 'is-on' : ''} onClick={() => setPage(p.id)}>{p.name}</button>)}</div>
                <div className="be-params">
                    {page === 'tip' ? <>
                        {tips(brush.tip, tip => change({tip}))}
                        {brush.tip === 'round' ? field('hardness') : null}
                        {field('roundness')}
                        {field('angle')}
                        <div className="p2-field"><span className="p2-field-label">{t('方向')}</span>
                            <Segmented value={brush.turn} onChange={turn => change({turn})} options={[
                                {value: 'fixed', label: t('固定')}, {value: 'follow', label: t('沿笔迹')}, {value: 'random', label: t('随机')}, {value: 'pen', label: t('跟笔杆'), title: t('跟着笔杆倒的方向，需要支持倾斜的压感笔')}
                            ]} /></div>
                        {toggle(t('双重笔刷'), Boolean(dual), on => change({dual: on ? {tip: TIPS[2].tip, scale: 0.8, spacing: 0.4, scatter: 0.3} : undefined}))}
                        {dual ? <>
                            {tips(dual.tip, tip => change({dual: {...dual, tip}}))}
                            {percent(t('大小'), dual.scale, scale => change({dual: {...dual, scale}}), 200, 10)}
                            {percent(t('间距'), dual.spacing, spacing => change({dual: {...dual, spacing}}), 200, 1)}
                            {percent(t('散布'), dual.scatter, scatter => change({dual: {...dual, scatter}}), 200)}
                        </> : null}
                    </> : null}
                    {page === 'path' ? <>
                        {field('spacing')}{field('flow')}{field('scatter')}{field('sizeJitter')}{field('flowJitter')}{field('taperIn')}{field('taperOut')}
                        <p className="be-note">{t('起收笔变细用于鼠标和手指；压感笔由压力决定粗细。')}</p>
                    </> : null}
                    {page === 'pen' ? <>
                        {field('minSize')}{field('minFlow')}{field('tiltSize')}{field('tiltFlow')}
                        <p className="be-note">{t('笔杆放平时生效，需要支持倾斜的压感笔。')}</p>
                    </> : null}
                    {page === 'grain' ? <>
                        {toggle(t('纸张纹理'), Boolean(grain), on => change({grain: on ? {image: GRAINS[0].image, scale: 1, depth: 0.7} : undefined}))}
                        {grain ? <>
                            <Select value={GRAINS.find(g => g.image === grain.image)?.id ?? 'own'}
                                onChange={id => {
                                    const found = GRAINS.find(g => g.id === id);
                                    if (found) change({grain: {...grain, image: found.image}});
                                }}
                                options={[...GRAINS.map(g => ({value: g.id, label: t(g.name)})),
                                    ...(GRAINS.some(g => g.image === grain.image) ? [] : [{value: 'own', label: t('自定义')}])]} />
                            <button type="button" className="be-wide" onClick={() => void tipFromFile(256).then(image =>
                                image && change({grain: {...grain, image}}))}>{t('用图片做纹理')}</button>
                            <SliderField label={t('缩放')} value={grain.scale} min={0.5} max={8} step={0.5} suffix="×"
                                onChange={scale => change({grain: {...grain, scale}})} />
                            {percent(t('深度'), grain.depth, depth => change({grain: {...grain, depth}}))}
                        </> : null}
                    </> : null}
                    {page === 'mix' ? <>
                        {toggle(t('和底下的颜色混合'), Boolean(mix), on => change({mix: on ? {load: 0.2, strength: 0.7} : undefined}))}
                        {mix ? <>
                            {percent(t('颜料量'), mix.load, load => change({mix: {...mix, load}}))}
                            {percent(t('拖动强度'), mix.strength, strength => change({mix: {...mix, strength}}), 99)}
                        </> : field('wet')}
                    </> : null}
                    {page === 'colour' ? <>
                        {toggle(t('颜色变化'), Boolean(tint), on => change({
                            tint: on ? {hue: 0.05, saturation: 0.1, value: 0.1, back: 0, perStroke: false} : undefined
                        }))}
                        {tint ? <>
                            {percent(t('色相'), tint.hue, hue => change({tint: {...tint, hue}}))}
                            {percent(t('饱和度'), tint.saturation, saturation => change({tint: {...tint, saturation}}))}
                            {percent(t('明度'), tint.value, value => change({tint: {...tint, value}}))}
                            {percent(t('混入背景色'), tint.back, back => change({tint: {...tint, back}}))}
                            {toggle(t('一笔一个颜色'), tint.perStroke, perStroke => change({tint: {...tint, perStroke}}))}
                        </> : null}
                    </> : null}
                </div>
            </div>}
            <div className="be-foot">
                {own ? null : <button type="button" disabled={!changed} onClick={() => original && change(original)}>{t('还原')}</button>}
                <button type="button" onClick={() => {
                    const copy = {...brush, id: `my.${crypto.randomUUID()}`, group: 'mine', name: t('{name} 副本', {name: t(brush.name)})};
                    saveBrush(copy, custom);
                    session.setHand({brush: copy});
                }}><LuCopy size={14} />{t('另存为我的笔刷')}</button>
            </div>
        </div>
    );
};

/** 图片 → 灰度图：有透明就按透明度，没有就越黑越浓。 */
export const tipFromImage = (data: Uint8ClampedArray, size: number): TipImage => {
    let clear = false;
    for (let p = 3; p < data.length; p += 4) {
        clear ||= data[p] < 250;
    }
    return {size, data: Uint8Array.from({length: size * size}, (_, i) => {
        const p = i * 4;
        return clear ? data[p + 3] : 255 - Math.round((data[p] * 0.3) + (data[p + 1] * 0.59) + (data[p + 2] * 0.11));
    })};
};

const tipFromFile = async (size = 128): Promise<TipImage | null> => {
    const file = await pickFile('image/*');
    if (!file) {
        return null;
    }
    const url = URL.createObjectURL(file);
    try {
        const image = await loadImage(url);
        // 不拉伸：短的一边两头留空。
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = Math.max(image.naturalWidth, image.naturalHeight);
        canvas.getContext('2d')?.drawImage(image, (canvas.width - image.naturalWidth) / 2, (canvas.width - image.naturalHeight) / 2);
        const small = document.createElement('canvas');
        small.width = small.height = size;
        const ctx = small.getContext('2d') as CanvasRenderingContext2D;
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(canvas, 0, 0, size, size);
        return tipFromImage(pixelsOf(small, size, size), size);
    } catch (error) {
        toast.error((error as Error).message);
        return null;
    } finally {
        URL.revokeObjectURL(url);
    }
};
