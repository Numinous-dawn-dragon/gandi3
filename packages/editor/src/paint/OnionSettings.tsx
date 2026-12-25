import React from 'react';
import {NumberField} from '@/paint2/ui/bits';
import SettingsPop, {Row, Toggle} from './SettingsPop';
import {DEFAULT_ONION, setOnionPrefs, useOnionPrefs} from './onion';
import {t} from '@/i18n';

const OnionSettings: React.FC<{at: {x: number; y: number}; onClose: () => void}> = ({at, onClose}) => {
    const prefs = useOnionPrefs();
    return (
        <SettingsPop title={t('洋葱皮')} at={at} onReset={() => setOnionPrefs(DEFAULT_ONION)} onClose={onClose}>
            <Row label={t('前面的帧')}>
                <NumberField value={prefs.before} min={0} max={5} scale={0.05} suffix={t('张')} onChange={n => setOnionPrefs({before: Math.round(n)})} />
            </Row>
            <Row label={t('后面的帧')}>
                <NumberField value={prefs.after} min={0} max={5} scale={0.05} suffix={t('张')} onChange={n => setOnionPrefs({after: Math.round(n)})} />
            </Row>
            <Row label={t('不透明度')}>
                <NumberField value={Math.round(prefs.opacity * 100)} min={5} max={100} scale={0.3} suffix="%" onChange={n => setOnionPrefs({opacity: n / 100})} />
            </Row>
            <Row label={t('按前后分色')} hint={t('前面的帧偏红，后面的偏蓝')}>
                <Toggle on={prefs.tint} onChange={tint => setOnionPrefs({tint})} />
            </Row>
        </SettingsPop>
    );
};

export default OnionSettings;
