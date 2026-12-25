import React, {useEffect, useRef} from 'react';
import {LuRedo2, LuUndo2} from 'react-icons/lu';
import {BitmapSession} from './session';
import {Btn, useSession} from './use';
import {t} from '@/i18n';

/** 历史记录：点哪一步就回到哪一步，后面的灰着，画了新的才会丢掉。 */
const HistoryPanel: React.FC<{session: BitmapSession; undo: () => void; redo: () => void}> = ({session, undo, redo}) => {
    useSession(session);
    const {history} = session;
    const {names, depth} = history;
    const now = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        now.current?.scrollIntoView({block: 'nearest'});
    }, [depth, names.length]);
    const row = (at: number, name: string): React.ReactNode => (
        <button key={at} ref={at === depth ? now : undefined} type="button" aria-current={at === depth || undefined}
            className={at === depth ? 'is-on' : at > depth ? 'is-off' : ''} onClick={() => session.jump(at)}>{name}</button>
    );
    return (
        <div className="be-col be-more">
            <div className="be-head"><b>{t('历史记录')}</b><span className="be-gap" />
                <Btn title={t('撤销')} disabled={!history.canUndo} onClick={undo}><LuUndo2 /></Btn>
                <Btn title={t('重做')} disabled={!history.canRedo} onClick={redo}><LuRedo2 /></Btn></div>
            <div className="be-steps">
                {row(0, t('打开时的样子'))}
                {names.map((name, i) => row(i + 1, t(name)))}
            </div>
        </div>
    );
};

export default HistoryPanel;
