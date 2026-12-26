import React, {useEffect, useRef, useState} from 'react';
import {LuChevronRight, LuRedo2, LuUndo2} from 'react-icons/lu';
import {BitmapSession} from './session';
import {ColourBlock, PaletteBlock, Pair} from './ColourPanel';
import HistoryPanel from './HistoryPanel';
import LayerPanel from './LayerPanel';
import {NavigatorPanel} from './Navigator';
import {Btn, usePrefs, useSession} from './use';
import {prefs, setPrefs} from '../io/prefs';
import {t} from '@/i18n';
import {uiPx} from '@/ui/uiScale';

/**
 * 右栏：导航器、颜色、调色板、图层、历史记录，一直在同一个位置。
 *
 * 每一块都能收起。没动过的按栏有多高决定开哪几块，动过的记住。
 */

type Id = 'nav' | 'colour' | 'palette' | 'history';

/** 打开要多高；图层那一块至少留 LAYERS。 */
const TALL: Record<Id, number> = {nav: 216, colour: 256, palette: 150, history: 124};
const LAYERS = 260;
const HEAD = 34;

const Section: React.FC<{title: string; open: boolean; onToggle: () => void; actions?: React.ReactNode; children: React.ReactNode}> =
    ({title, open, onToggle, actions, children}) => (
        <section className={`be-sec${open ? ' is-open' : ''}`}>
            <div className="be-head">
                <button type="button" className="be-sec-name" aria-expanded={open} onClick={onToggle}><LuChevronRight /><b>{title}</b></button>
                <span className="be-gap" />{actions}
            </div>
            {open ? children : null}
        </section>
    );

const Side: React.FC<{session: BitmapSession; undo: () => void; redo: () => void}> = ({session, undo, redo}) => {
    const {doc} = useSession(session);
    const {sections} = usePrefs();
    const {history} = session;
    const root = useRef<HTMLDivElement>(null);
    const [height, setHeight] = useState(700);
    /** 正在改调色板上的第几个颜色：上面的拾色器直接改它。 */
    const [editing, setEditing] = useState<number | null>(null);
    const at = editing !== null && editing < doc.palette.length ? editing : null;
    useEffect(() => {
        const el = root.current as HTMLDivElement;
        const measure = (): void => setHeight(el.getBoundingClientRect().height);
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    // 像素画和普通位图常用的不一样，分开记。
    const keyOf = (id: Id): string => (doc.pixel ? `pixel.${id}` : id);
    const order: Id[] = doc.pixel ? ['palette', 'colour', 'history', 'nav'] : ['colour', 'history', 'nav', 'palette'];
    let room = height - uiPx(LAYERS + (HEAD * order.length));
    const open = new Map<Id, boolean>();
    order.forEach(id => {
        const chosen = sections[keyOf(id)];
        const on = chosen ?? room >= uiPx(TALL[id]);
        open.set(id, on);
        room -= on ? uiPx(TALL[id]) : 0;
    });
    const toggle = (id: Id, on = !open.get(id)): void => {
        setPrefs({sections: {...prefs().sections, [keyOf(id)]: on}});
    };
    return (
        <div ref={root} className="be-side">
            <Section title={t('导航器')} open={Boolean(open.get('nav'))} onToggle={() => toggle('nav')}>
                <NavigatorPanel session={session} />
            </Section>
            <Section title={at === null ? t('颜色') : t('修改色板颜色')} open={Boolean(open.get('colour'))} onToggle={() => toggle('colour')}
                actions={at === null ? null : <button type="button" className="be-text" onClick={() => setEditing(null)}>{t('完成', {_: '编辑'})}</button>}>
                <ColourBlock session={session} editing={at} />
            </Section>
            <Section title={t('调色板')} open={Boolean(open.get('palette'))} onToggle={() => toggle('palette')}>
                <PaletteBlock session={session} editing={at} onEdit={next => {
                    setEditing(next);
                    if (next !== null && !open.get('colour')) toggle('colour', true);
                }} />
            </Section>
            <LayerPanel session={session} />
            <Section title={t('历史记录')} open={Boolean(open.get('history'))} onToggle={() => toggle('history')} actions={<>
                <Btn title={`${t('撤销')}  Ctrl + Z`} disabled={!history.canUndo} onClick={undo}><LuUndo2 /></Btn>
                <Btn title={`${t('重做')}  Ctrl + Shift + Z`} disabled={!history.canRedo} onClick={redo}><LuRedo2 /></Btn></>}>
                <HistoryPanel session={session} />
            </Section>
        </div>
    );
};

/** 右栏收起后留的一条：当前颜色还看得见，点一下打开右栏。 */
export const SideStrip: React.FC<{session: BitmapSession; onOpen: () => void}> = ({session, onOpen}) => (
    <div className="be-strip"><Pair session={session} onOpen={onOpen} /></div>
);

export default Side;
