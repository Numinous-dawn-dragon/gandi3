import {useSyncExternalStore} from 'react';

/** 洋葱皮：显示前后几帧、多浓、要不要按前后分色。跟人走，不进作品。 */
export interface OnionPrefs {
    before: number;
    after: number;
    /** 紧挨着的那一帧的不透明度，越远越淡。 */
    opacity: number;
    /** 前面的帧偏红、后面的偏蓝。 */
    tint: boolean;
}

export const DEFAULT_ONION: OnionPrefs = {before: 1, after: 1, opacity: 0.32, tint: false};
const KEY = 'paint2.onion';
const listeners = new Set<() => void>();

const count = (value: unknown, fallback: number): number =>
    (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 5 ? value as number : fallback);

const load = (): OnionPrefs => {
    try {
        const raw = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Partial<OnionPrefs>;
        return {
            before: count(raw.before, DEFAULT_ONION.before), after: count(raw.after, DEFAULT_ONION.after),
            opacity: Number(raw.opacity) > 0 && Number(raw.opacity) <= 1 ? Number(raw.opacity) : DEFAULT_ONION.opacity,
            tint: raw.tint === true
        };
    } catch {
        return DEFAULT_ONION;
    }
};
let current: OnionPrefs | null = null;
const snapshot = (): OnionPrefs => (current ??= load());

export const setOnionPrefs = (patch: Partial<OnionPrefs>): void => {
    current = {...snapshot(), ...patch};
    try {
        window.localStorage.setItem(KEY, JSON.stringify(current));
    } catch {
        // 记不住也照样能用。
    }
    listeners.forEach(fn => fn());
};

export const useOnionPrefs = (): OnionPrefs => useSyncExternalStore(fn => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
}, snapshot, snapshot);

export interface Skin {
    /** 在 order 里的位置。 */
    pos: number;
    side: 'prev' | 'next';
    alpha: number;
    tint?: string;
}

/** 第 at 帧要垫哪几张。远的在前，先画；wrap 是循环播放的片段，首尾相接。 */
export const skinsAt = (at: number, length: number, wrap: boolean, prefs: OnionPrefs): Skin[] => {
    const out: Skin[] = [];
    const used = new Set([at]);
    for (let k = 1; k <= Math.max(prefs.before, prefs.after); k++) {
        for (const side of ['prev', 'next'] as const) {
            const limit = side === 'prev' ? prefs.before : prefs.after;
            const raw = side === 'prev' ? at - k : at + k;
            const pos = wrap ? ((raw % length) + length) % length : raw;
            if (k > limit || pos < 0 || pos >= length || used.has(pos)) {
                continue;
            }
            used.add(pos);
            out.push({pos, side, alpha: prefs.opacity * (1 - ((k - 1) / (limit + 0.5))),
                ...(prefs.tint ? {tint: side === 'prev' ? '#ff4d5e' : '#2f8bff'} : {})});
        }
    }
    return out.reverse();
};

const dyed = new WeakMap<HTMLImageElement, Map<string, HTMLCanvasElement>>();

/** 把一张图染成一个颜色，明暗还在。矢量图放大些再染，免得放大看发糊。 */
export const tinted = (image: HTMLImageElement, colour: string | undefined, vector: boolean): CanvasImageSource => {
    if (!colour) {
        return image;
    }
    const known = dyed.get(image) ?? new Map<string, HTMLCanvasElement>();
    dyed.set(image, known);
    let canvas = known.get(colour);
    if (!canvas) {
        const k = vector ? Math.min(4, 2048 / Math.max(image.naturalWidth, image.naturalHeight)) : 1;
        canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * k));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * k));
        const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
        ctx.imageSmoothingEnabled = vector;
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        ctx.globalCompositeOperation = 'source-atop';
        ctx.globalAlpha = 0.6;
        ctx.fillStyle = colour;
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        known.set(colour, canvas);
    }
    return canvas;
};
