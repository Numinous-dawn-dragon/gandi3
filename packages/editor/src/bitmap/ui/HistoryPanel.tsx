import React, {useEffect, useRef} from 'react';
import {BitmapSession} from './session';
import {useSession} from './use';
import {t} from '@/i18n';

/** 历史记录：点哪一步就回到哪一步，后面的灰着，画了新的才会丢掉。 */
const HistoryPanel: React.FC<{session: BitmapSession}> = ({session}) => {
    useSession(session);
    const {names, depth} = session.history;
    const list = useRef<HTMLDivElement>(null);
    useEffect(() => {
        // 只滚这一块自己；scrollIntoView 会把整个右栏也带着滚。
        const el = list.current;
        const now = el?.querySelector<HTMLElement>('.is-on');
        if (el && now) {
            const [top, bottom] = [now.offsetTop - el.offsetTop, now.offsetTop - el.offsetTop + now.offsetHeight];
            el.scrollTop = Math.min(top, Math.max(el.scrollTop, bottom - el.clientHeight));
        }
    }, [depth, names.length]);
    const row = (at: number, name: string): React.ReactNode => (
        <button key={at} type="button" aria-current={at === depth || undefined}
            className={at === depth ? 'is-on' : at > depth ? 'is-off' : ''} onClick={() => session.jump(at)}>{name}</button>
    );
    return (
        <div ref={list} className="be-steps">
            {row(0, t('打开时的样子'))}
            {names.map((name, i) => row(i + 1, t(name)))}
        </div>
    );
};

export default HistoryPanel;
