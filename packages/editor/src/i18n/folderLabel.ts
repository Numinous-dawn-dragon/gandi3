import {t, tm} from './core';

// 文件夹路径保留作品中的原名，只有界面上的默认文件夹名称随语言切换。
const defaults = new Map([
    ['造型', tm('造型')], ['声音', tm('声音')], ['背景', tm('背景')]
]);

export const folderLabel = (name: string): string => {
    const label = defaults.get(name);
    return label ? t(label) : name;
};
