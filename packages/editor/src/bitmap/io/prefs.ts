import {Curve, STRAIGHT} from '../model/adjust';
import {Brush} from '../model/brush';
import {BUILTIN} from '../model/library';

/** 这个人在这台机器上的习惯：自己的笔刷、最近和收藏、压感曲线、钉在工具栏上的工具。不进作品。 */
export interface Prefs {
    custom: Brush[];
    recent: string[];
    favourite: string[];
    pressure: Curve;
    pinned: string[];
    /** 固定到顶栏的笔刷参数。 */
    params: string[];
    quickShape: boolean;
    /** 停多久认成形状，毫秒。 */
    quickShapeDelay: number;
    recentColours: string[];
    /** 画出画布边界时自动扩大；像素画的尺寸通常是定好的，单独一个开关。 */
    expand: boolean;
    expandPixel: boolean;
    /** 移动、缩放时吸住边、中线和参考线。 */
    snap: boolean;
    rulers: boolean;
}

const KEY = 'gandi3.bitmap';

const DEFAULTS: Prefs = {
    custom: [], recent: [], favourite: [], pressure: STRAIGHT, pinned: [], params: [], quickShape: true, quickShapeDelay: 600,
    recentColours: [], expand: true, expandPixel: false, snap: true, rulers: false
};

/** 笔尖图是字节数组，JSON 里写成 base64。 */
const pack = (_: string, value: unknown): unknown => (value instanceof Uint8Array ?
    {$bytes: btoa(Array.from(value, b => String.fromCharCode(b)).join(''))} : value);
const unpack = (_: string, value: unknown): unknown => {
    const bytes = (value as {$bytes?: unknown} | null)?.$bytes;
    return typeof bytes === 'string' ? Uint8Array.from(atob(bytes), c => c.charCodeAt(0)) : value;
};

let current: Prefs | null = null;
const listeners = new Set<() => void>();

export const prefs = (): Prefs => {
    if (!current) {
        try {
            current = {...DEFAULTS, ...JSON.parse(window.localStorage.getItem(KEY) ?? '{}', unpack)};
        } catch {
            current = DEFAULTS;
        }
    }
    return current as Prefs;
};

/** 返回存下来没有：空间满了时这次还能用，下次就没了，界面要说一声。 */
export const setPrefs = (patch: Partial<Prefs>): boolean => {
    current = {...prefs(), ...patch};
    listeners.forEach(fn => fn());
    try {
        window.localStorage.setItem(KEY, JSON.stringify(current, pack));
        return true;
    } catch {
        return false;
    }
};

export const onPrefs = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const allBrushes = (): Brush[] => [...prefs().custom, ...BUILTIN];
export const brushById = (id: string): Brush | undefined => allBrushes().find(b => b.id === id);

export const noteBrush = (id: string): void => {
    const {recent} = prefs();
    if (recent[0] !== id) {
        setPrefs({recent: [id, ...recent.filter(r => r !== id)].slice(0, 12)});
    }
};

export const noteColour = (colour: string): void => {
    const {recentColours} = prefs();
    if (recentColours[0] !== colour) {
        setPrefs({recentColours: [colour, ...recentColours.filter(c => c !== colour)].slice(0, 20)});
    }
};
