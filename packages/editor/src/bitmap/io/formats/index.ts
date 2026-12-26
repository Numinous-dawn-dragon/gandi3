import type {Drawing, Read, Saved, Write} from './types';
import {t} from '@/i18n/core';

/**
 * 认得哪些绘画软件的文件，用到时才加载对应的那一份。
 *
 * 先看文件头再看扩展名：从手机里传来的文件常被改过名字。
 */

export type FormatId = 'psd' | 'aseprite' | 'hsj' | 'procreate' | 'clip' | 'sai2' | 'sai' | 'kra' | 'ora';

interface Format {
    id: FormatId;
    /** 软件的名字，不翻译。 */
    name: string;
    extensions: string[];
    load: () => Promise<{read: Read; write?: Write}>;
}

export const FORMATS: readonly Format[] = [
    {id: 'psd', name: 'Photoshop', extensions: ['psd', 'psb'], load: () => import('./psd')},
    {id: 'aseprite', name: 'Aseprite', extensions: ['aseprite', 'ase'], load: () => import('./ase')},
    {id: 'hsj', name: 'HSJ', extensions: ['hsj'], load: () => import('./hsj')},
    {id: 'procreate', name: 'Procreate', extensions: ['procreate'], load: () => import('./procreate')},
    {id: 'clip', name: 'Clip Studio Paint', extensions: ['clip'], load: () => import('./clip')},
    {id: 'sai2', name: 'PaintTool SAI 2', extensions: ['sai2'], load: () => import('./sai2')},
    {id: 'sai', name: 'PaintTool SAI', extensions: ['sai'], load: () => import('./sai1')},
    {id: 'kra', name: 'Krita', extensions: ['kra'], load: () => import('./kra')},
    {id: 'ora', name: 'OpenRaster', extensions: ['ora'], load: () => import('./ora')}
];

/** 给选文件的框用。 */
export const DRAWING_ACCEPT = FORMATS.flatMap(format => format.extensions.map(ext => `.${ext}`)).join(',');

const formatOf = (name: string): Format | null => {
    const ext = /\.([^.]+)$/.exec(name)?.[1]?.toLowerCase() ?? '';
    return FORMATS.find(format => format.extensions.includes(ext)) ?? null;
};
export const isDrawingFile = (file: {name: string}): boolean => formatOf(file.name) !== null;

/** 文件头认得出来的就听它的；压缩包类的几种（Procreate、Krita、OpenRaster）看不出是谁，听扩展名。 */
const sniff = (bytes: Uint8Array): FormatId | null => {
    const starts = (text: string, at = 0): boolean => [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));
    return starts('8BPS') ? 'psd' : starts('CSFCHUNK') ? 'clip' : starts('SAI-CANVAS') ? 'sai2' : bytes[4] === 0xe0 && bytes[5] === 0xa5 ? 'aseprite' : null;
};

export const readDrawing = async (file: File): Promise<Drawing> => {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const id = sniff(bytes) ?? formatOf(file.name)?.id;
    const format = FORMATS.find(f => f.id === id);
    if (!format) {
        throw new Error(t('不认识这种文件'));
    }
    return (await format.load()).read(bytes);
};

export const writeDrawing = async (id: 'psd' | 'ora' | 'aseprite', drawing: Omit<Drawing, 'lost'>): Promise<Saved> => {
    const {write} = await (FORMATS.find(f => f.id === id) as Format).load();
    return (write as Write)(drawing);
};
