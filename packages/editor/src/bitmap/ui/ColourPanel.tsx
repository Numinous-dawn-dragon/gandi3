import React, {useEffect, useRef, useState} from 'react';
import {LuArrowLeftRight, LuChevronDown, LuLock, LuLockOpen, LuPlus} from 'react-icons/lu';
import {fromHsv, paletteFrom, parseHex, toHex, toHsv} from '../model/colour';
import {flattenDoc} from '../model/doc';
import {Dither, PALETTES, rampBetween, rampFrom, readPalette, writeGpl} from '../model/palette';
import {BitmapSession} from './session';
import {Btn, Pop, pickFile, saveFile, usePrefs, useSession} from './use';
import {t} from '@/i18n';
import {Segmented, Select, SliderField} from '@/paint2/ui/bits';
import ContextMenu, {ContextMenuState} from '@/ui/ContextMenu';
import {toast} from '@/ui/toast';

const drag = (move: (x: number, y: number) => void) => (e: React.PointerEvent<HTMLElement>): void => {
    const el = e.currentTarget;
    const box = el.getBoundingClientRect();
    const at = (ev: {clientX: number; clientY: number}): void => move(
        Math.min(1, Math.max(0, (ev.clientX - box.left) / box.width)), Math.min(1, Math.max(0, (ev.clientY - box.top) / box.height)));
    el.setPointerCapture(e.pointerId);
    at(e);
    el.onpointermove = at;
    el.onpointerup = el.onpointercancel = () => {
        el.onpointermove = null;
    };
};

/** 方块加色相条。色相单独记着：颜色拖到纯黑、纯灰再拖回来，还是原来的色相。 */
const Picker: React.FC<{colour: string; onChange: (colour: string) => void}> = ({colour, onChange}) => {
    const [hsv, setHsv] = useState(() => toHsv(parseHex(colour)));
    const [text, setText] = useState<string | null>(null);
    const mine = useRef(colour);
    useEffect(() => {
        if (colour !== mine.current) {
            mine.current = colour;
            const next = toHsv(parseHex(colour));
            setHsv(old => (next[1] === 0 || next[2] === 0 ? [old[0], next[1], next[2]] : next));
        }
    }, [colour]);
    const set = (h: number, s: number, v: number): void => {
        setHsv([h, s, v]);
        mine.current = toHex(...fromHsv(h, s, v));
        onChange(mine.current);
    };
    const [h, s, v] = hsv;
    return (
        <>
            <div className="be-sv" role="slider" aria-label={t('饱和度和明度')} aria-valuetext={colour} aria-valuenow={Math.round(v * 100)}
                style={{background: `linear-gradient(to top,#000,transparent),linear-gradient(to right,#fff,${toHex(...fromHsv(h, 1, 1))})`}}
                onPointerDown={drag((x, y) => set(h, x, 1 - y))}>
                <i style={{left: `${s * 100}%`, top: `${(1 - v) * 100}%`, background: colour}} />
            </div>
            <div className="be-hue" role="slider" aria-label={t('色相')} aria-valuemin={0} aria-valuemax={360} aria-valuenow={Math.round(h)}
                onPointerDown={drag(x => set(x * 360, s, v))}><i style={{left: `${h / 3.6}%`}} /></div>
            <div className="be-hex">
                <input value={text ?? colour.slice(1).toUpperCase()} aria-label={t('十六进制颜色')} spellCheck={false}
                    onFocus={e => e.currentTarget.select()} onChange={e => setText(e.target.value)}
                    onKeyDown={e => {
                        e.stopPropagation();
                        if (e.key === 'Enter') e.currentTarget.blur();
                    }}
                    onBlur={e => {
                        setText(null);
                        const clean = e.target.value.trim().replace(/^#/, '');
                        if (/^[0-9a-f]{6}$/i.test(clean)) {
                            onChange(`#${clean.toLowerCase()}`);
                        }
                    }} />
                {[0, 1, 2].map(i => <input key={i} type="number" min={0} max={i ? 100 : 360} title={'HSB'[i]} aria-label={'HSB'[i]}
                    value={Math.round(i ? hsv[i] * 100 : h)} onKeyDown={e => e.stopPropagation()}
                    onChange={e => {
                        const next = [...hsv] as [number, number, number];
                        next[i] = i ? Math.min(100, Math.max(0, Number(e.target.value))) / 100 : Math.min(360, Math.max(0, Number(e.target.value)));
                        set(...next);
                    }} />)}
            </div>
        </>
    );
};

const Reduce: React.FC<{session: BitmapSession; close: () => void}> = ({session, close}) => {
    const {doc} = useSession(session);
    const [from, setFrom] = useState(doc.palette.length ? 'now' : PALETTES[0].id);
    const [count, setCount] = useState(16);
    const [dither, setDither] = useState<Dither>('none');
    const palette = (): readonly string[] => (from === 'now' ? doc.palette : from === 'auto' ? paletteFrom(flattenDoc(doc), count) :
        PALETTES.find(p => p.id === from)?.colours ?? doc.palette);
    return (
        <>
            <div className="anchor-pop-title">{t('减少颜色')}</div>
            <Select value={from} onChange={setFrom} options={[
                ...(doc.palette.length ? [{value: 'now', label: t('当前调色板')}] : []), {value: 'auto', label: t('从图片提取')},
                ...PALETTES.map(p => ({value: p.id, label: t(p.name)}))
            ]} />
            {from === 'auto' ? <SliderField label={t('颜色数')} value={count} min={2} max={64} onChange={setCount} /> : null}
            <Select value={dither} onChange={setDither} options={[
                {value: 'none', label: t('不抖动')}, {value: 'bayer2', label: t('有序抖动 {n}', {n: '2 × 2'})},
                {value: 'bayer4', label: t('有序抖动 {n}', {n: '4 × 4'})}, {value: 'bayer8', label: t('有序抖动 {n}', {n: '8 × 8'})},
                {value: 'diffuse', label: t('误差扩散')}
            ]} />
            <button type="button" className="be-primary" onClick={() => {
                session.reduce(palette(), dither, Boolean(doc.indexed));
                close();
            }}>{t('应用', {_: '变换'})}</button>
        </>
    );
};

const Ramp: React.FC<{session: BitmapSession; close: () => void}> = ({session, close}) => {
    const {doc, colour, back} = useSession(session);
    const [kind, setKind] = useState<'one' | 'two'>('one');
    const [count, setCount] = useState(5);
    const ramp = kind === 'one' ? rampFrom(colour, count) : rampBetween(colour, back, count);
    return (
        <>
            <div className="anchor-pop-title">{t('生成色阶')}</div>
            <Segmented value={kind} onChange={setKind} options={[
                {value: 'one', label: t('由前景色')}, {value: 'two', label: t('前景到背景')}
            ]} />
            <SliderField label={t('颜色数')} value={count} min={3} max={12} onChange={setCount} />
            <div className="be-ramp">{ramp.map((c, i) => <i key={i} style={{background: c}} />)}</div>
            <button type="button" className="be-primary" onClick={() => {
                session.setPalette([...doc.palette, ...ramp.filter(c => !doc.palette.includes(c))].slice(0, 256));
                close();
            }}>{t('加入调色板')}</button>
        </>
    );
};

const Palette: React.FC<{session: BitmapSession}> = ({session}) => {
    const {doc, colour} = useSession(session);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [editing, setEditing] = useState<{at: number; to: string} | null>(null);
    const [from, setFrom] = useState<number | null>(null);
    const {palette} = doc;
    const load = async (): Promise<void> => {
        const file = await pickFile('.gpl,.pal,.hex,.txt,.act,.ase,image/png');
        if (!file) {
            return;
        }
        const list = readPalette(new Uint8Array(await file.arrayBuffer()));
        if (list) {
            session.setPalette(list);
        } else {
            toast.error(t('读不出这个调色板文件'));
        }
    };
    const items = (at: number): ContextMenuState['items'] => [
        {label: t('改颜色'), onClick: () => setEditing({at, to: palette[at]})},
        {label: t('换成当前颜色'), onClick: () => session.recolour(at, colour)},
        {label: t('删除'), dangerous: true, onClick: () => session.setPalette(palette.filter((_, i) => i !== at))}
    ];
    return (
        <>
            <div className="be-pal">
                {palette.map((c, i) => <button key={`${c}${i}`} type="button" title={c} draggable className={c === colour ? 'is-on' : ''}
                    style={{background: c}} onClick={() => session.set({colour: c})}
                    onContextMenu={e => {
                        e.preventDefault();
                        setMenu({x: e.clientX, y: e.clientY, items: items(i)});
                    }}
                    onDragStart={() => setFrom(i)} onDragOver={e => from !== null && e.preventDefault()} onDragEnd={() => setFrom(null)}
                    onDrop={() => {
                        if (from !== null && from !== i) {
                            const next = palette.filter((_, n) => n !== from);
                            next.splice(i, 0, palette[from]);
                            session.setPalette(next);
                        }
                    }} />)}
                <button type="button" className="is-add" title={t('加入当前颜色')} disabled={palette.includes(colour) || palette.length >= 256}
                    onClick={() => session.setPalette([...palette, colour])}><LuPlus size={14} /></button>
            </div>
            {editing ? <div className="be-editing">
                <Picker colour={editing.to} onChange={to => setEditing({...editing, to})} />
                <div className="be-row">
                    <button type="button" onClick={() => setEditing(null)}>{t('取消')}</button>
                    <button type="button" className="be-primary" onClick={() => {
                        session.recolour(editing.at, editing.to);
                        setEditing(null);
                    }}>{doc.indexed ? t('整张图一起换') : t('确定')}</button>
                </div>
            </div> : null}
            <div className="be-row">
                <Pop title={t('调色板')} label={<>{t('调色板')}<LuChevronDown size={13} /></>} width={220}>{close => <>
                    {PALETTES.map(p => <button key={p.id} type="button" className="be-palrow" onClick={() => {
                        session.setPalette(p.colours);
                        close();
                    }}><span>{t(p.name)}</span><span>{p.colours.slice(0, 16).map(c => <i key={c} style={{background: c}} />)}</span></button>)}
                    <button type="button" className="be-wide" onClick={() => {
                        session.setPalette(paletteFrom(flattenDoc(doc), 32));
                        close();
                    }}>{t('从图片提取')}</button>
                    <button type="button" className="be-wide" onClick={() => {
                        close();
                        void load();
                    }}>{t('导入调色板文件…')}</button>
                    <button type="button" className="be-wide" onClick={() => saveFile(
                        new Blob([writeGpl('Gandi', palette)], {type: 'text/plain'}), 'palette.gpl')}>{t('导出 .gpl')}</button>
                </>}</Pop>
                <Pop title={t('生成色阶')} label={t('色阶')} width={240}>{close => <Ramp session={session} close={close} />}</Pop>
                <Pop title={t('减少颜色')} label={t('减色')} width={240}>{close => <Reduce session={session} close={close} />}</Pop>
                <span className="be-gap" />
                <Btn title={doc.indexed ? t('已锁定调色板：只会画出板上的颜色') : t('锁定调色板')} on={doc.indexed}
                    disabled={!palette.length} onClick={() => (doc.indexed ?
                        session.commit({...doc, indexed: false}) : session.reduce(palette, 'none', true))}>
                    {doc.indexed ? <LuLock /> : <LuLockOpen />}
                </Btn>
            </div>
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </>
    );
};

const ColourPanel: React.FC<{session: BitmapSession}> = ({session}) => {
    const {doc, colour, back} = useSession(session);
    const {recentColours} = usePrefs();
    // 像素画主要用板上的颜色，拾色方块收起来，要时再开。
    const [open, setOpen] = useState(!doc.pixel);
    return (
        <section className="be-colour">
            <div className="be-head"><b>{doc.pixel ? t('调色板') : t('颜色')}</b><span className="be-gap" />
                <Btn title={t('互换前景和背景')} onClick={() => session.swapColours()}><LuArrowLeftRight /></Btn>
                <button type="button" className="be-pair" title={doc.pixel ? t('自选颜色') : t('前景色和背景色')} aria-expanded={open}
                    onClick={() => setOpen(v => !v)}><i style={{background: colour}} /><i style={{background: back}} /></button></div>
            {open ? <Picker colour={colour} onChange={next => session.set({colour: next})} /> : null}
            {doc.pixel ? <Palette session={session} /> : <>
                {recentColours.length ? <div className="be-recent">{recentColours.slice(0, 10).map(c =>
                    <button key={c} type="button" title={c} style={{background: c}} onClick={() => session.set({colour: c})} />)}</div> : null}
                {doc.palette.length || doc.indexed ? <Palette session={session} /> : null}
            </>}
        </section>
    );
};

export default ColourPanel;
