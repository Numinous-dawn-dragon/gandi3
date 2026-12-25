import {Box} from '../model/surface';
import {modelBase} from '@/config/site';

/**
 * 智能识别：选主体、点选物体。模型在 smart.worker.ts 里跑，这里管下载、存在本机和后台线程的生死。
 *
 * 模型文件由部署的人放（`VITE_GANDI_MODELS` 或宿主给的 `modelBase`，用 scripts/fetch-models.mjs 下好），
 * 没配就没有这项功能。一百多兆，用户点了才下，下过存在 IndexedDB 里。
 */

/** 文件名、字节数。名字里带着是哪一版，换模型要换名字，本机存的旧的才不会被当成新的。 */
export const FILES: readonly [string, number][] = [
    ['ort-wasm-simd-threaded.asyncify.wasm', 28747738],
    ['birefnet-lite-512.onnx', 98484532],
    ['slimsam-encoder.onnx', 12170657],
    ['slimsam-decoder.onnx', 8550118]
];
export const DOWNLOAD = FILES.reduce((sum, [, size]) => sum + size, 0);

export interface Spot {
    x: number;
    y: number;
    keep: boolean;
}

export type Ask =
    | {type: 'start'; base: string; gpu: boolean; files: Record<string, ArrayBuffer>}
    | {type: 'subject'; pixels: Uint8ClampedArray; width: number; height: number; box: Box}
    | {type: 'object'; key: number; pixels: Uint8ClampedArray; width: number; height: number; points: Spot[]; small: boolean; box?: Box};
export interface Reply {
    id: number;
    value?: unknown;
    error?: string;
}

/** none：没配；missing：配了还没下；loading：正在下。 */
export interface SmartState {
    status: 'none' | 'missing' | 'loading' | 'ready';
    /** 0–1。 */
    progress: number;
    error: string | null;
}

let state: SmartState = {status: 'none', progress: 0, error: null};
let looked = false;
const watchers = new Set<() => void>();
const tell = (patch: Partial<SmartState>): void => {
    state = {...state, ...patch};
    watchers.forEach(fn => fn());
};

/* 存在本机 ---------------------------------------------------------------- */

const store = <T>(mode: IDBTransactionMode, run: (files: IDBObjectStore) => IDBRequest<T>): Promise<T | null> => new Promise(done => {
    let request: IDBOpenDBRequest;
    try {
        request = indexedDB.open('gandi3-models', 1);
    } catch {
        done(null);
        return;
    }
    request.onupgradeneeded = () => request.result.createObjectStore('files');
    request.onerror = request.onblocked = () => done(null);
    request.onsuccess = () => {
        const db = request.result;
        try {
            const tx = db.transaction('files', mode);
            const asked = run(tx.objectStore('files'));
            tx.oncomplete = () => {
                db.close();
                done(asked.result);
            };
            // 存不下不算错：这次照样能用，下次再下。
            tx.onerror = tx.onabort = () => {
                db.close();
                done(null);
            };
        } catch {
            db.close();
            done(null);
        }
    };
});

const look = async (): Promise<void> => {
    const have = await store('readonly', files => files.getAllKeys());
    if (state.status === 'missing' && FILES.every(([name]) => have?.includes(name))) {
        tell({status: 'ready'});
    }
};

export const smartState = (): SmartState => {
    if (!looked && typeof window !== 'undefined') {
        looked = true;
        if (modelBase()) {
            state = {...state, status: 'missing'};
            void look();
        }
    }
    return state;
};
export const onSmart = (fn: () => void): (() => void) => {
    watchers.add(fn);
    return () => {
        watchers.delete(fn);
    };
};

/** 刚下完、可能没存进本机的那份。 */
const fresh = new Map<string, ArrayBuffer>();

const readFile = async (name: string, size: number): Promise<ArrayBuffer | null> => {
    const held = fresh.get(name) ?? await store<unknown>('readonly', files => files.get(name));
    return held instanceof ArrayBuffer && held.byteLength === size ? held : null;
};

export const downloadSmart = async (): Promise<void> => {
    if (smartState().status !== 'missing') {
        return;
    }
    tell({status: 'loading', progress: 0, error: null});
    let done = 0;
    try {
        for (const [name, size] of FILES) {
            // eslint-disable-next-line no-await-in-loop
            if (!await readFile(name, size)) {
                // eslint-disable-next-line no-await-in-loop
                const response = await fetch(modelBase() + name);
                const reader = response.ok ? response.body?.getReader() : null;
                if (!reader) {
                    throw new Error(`${name} ${response.status}`);
                }
                const bytes = new Uint8Array(size);
                let at = 0;
                for (;;) {
                    // eslint-disable-next-line no-await-in-loop
                    const {done: end, value} = await reader.read();
                    if (end) {
                        break;
                    }
                    // 大小不对就不是这个文件：多半是服务器回了一张网页。
                    if (at + value.length > size) {
                        throw new Error(name);
                    }
                    bytes.set(value, at);
                    at += value.length;
                    const progress = (done + at) / DOWNLOAD;
                    if (progress - state.progress > 0.005) {
                        tell({progress});
                    }
                }
                if (at !== size) {
                    throw new Error(name);
                }
                fresh.set(name, bytes.buffer);
                // eslint-disable-next-line no-await-in-loop
                await store('readwrite', files => files.put(bytes.buffer, name));
            }
            done += size;
        }
        tell({status: 'ready', progress: 1});
    } catch (error) {
        tell({status: 'missing', error: (error as Error).message});
    }
};

/* 后台线程 ---------------------------------------------------------------- */

interface Brain {
    ask (ask: Ask): Promise<unknown>;
    end (): void;
}

let brain: Promise<Brain> | null = null;
/** 显卡上跑崩过一次，这次打开页面就不再用它。 */
let noGpu = false;
let idle = 0;

const hire = (): Brain => {
    const worker = new Worker(new URL('./smart.worker.ts', import.meta.url), {type: 'module'});
    const waiting = new Map<number, {done: (value: unknown) => void; fail: (error: Error) => void}>();
    let serial = 0;
    const failAll = (why: string): void => {
        waiting.forEach(({fail}) => fail(new Error(why)));
        waiting.clear();
    };
    worker.onmessage = (e: MessageEvent<Reply>) => {
        const {id, value, error} = e.data;
        const asked = waiting.get(id);
        waiting.delete(id);
        if (error) asked?.fail(new Error(error)); else asked?.done(value);
    };
    worker.onerror = e => failAll(e.message || 'worker');
    return {
        ask: ask => new Promise((done, fail) => {
            const id = ++serial;
            waiting.set(id, {done, fail});
            worker.postMessage({id, ask});
        }),
        end: () => {
            worker.terminate();
            failAll('ended');
        }
    };
};

const wake = async (): Promise<Brain> => {
    const files: Record<string, ArrayBuffer> = {};
    for (const [name, size] of FILES) {
        // eslint-disable-next-line no-await-in-loop
        const bytes = await readFile(name, size);
        if (!bytes) {
            // 浏览器清过数据：回到没下过的样子。
            tell({status: 'missing', progress: 0});
            throw new Error(name);
        }
        files[name] = bytes;
    }
    const made = hire();
    noGpu = !await made.ask({type: 'start', base: new URL(modelBase(), window.location.href).href, gpu: !noGpu, files}).catch(error => {
        made.end();
        throw error;
    });
    // 存进本机了就不用在内存里再留一份。
    void look();
    fresh.clear();
    return made;
};

const sleep = (): void => {
    const old = brain;
    brain = null;
    void old?.then(b => b.end(), () => undefined);
};

const ask = async (what: Ask): Promise<Uint8Array> => {
    window.clearTimeout(idle);
    try {
        brain ??= wake();
        return await (await brain).ask(what) as Uint8Array;
    } catch (error) {
        sleep();
        if (noGpu || state.status !== 'ready') {
            throw error;
        }
        // 显卡内存不够、驱动不认：换处理器再来一次。
        noGpu = true;
        brain = wake();
        return await (await brain).ask(what) as Uint8Array;
    } finally {
        // 模型占几百兆，一阵子不用就放掉。
        window.clearTimeout(idle);
        idle = window.setTimeout(sleep, 5 * 60 * 1000);
    }
};

interface Picture {
    pixels: Uint8ClampedArray;
    width: number;
    height: number;
}

const keys = new WeakMap<Uint8ClampedArray, number>();
let lastKey = 0;

/** box 里的主体，返回整张图那么大的遮罩，0–255。 */
export const smartSubject = ({pixels, width, height}: Picture, box: Box = {x: 0, y: 0, width, height}): Promise<Uint8Array> =>
    ask({type: 'subject', pixels, width, height, box});

/** 点中的物体。同一份 pixels 只编码一次。small：几种都说得通时要小的。 */
export const smartObject = ({pixels, width, height}: Picture, points: Spot[], small = false): Promise<Uint8Array> => {
    const key = keys.get(pixels) ?? ++lastKey;
    keys.set(pixels, key);
    return ask({type: 'object', key, pixels, width, height, points, small});
};

/** 框里的物体：中间那一块多半就是它，取五个点去问，再挑外框最贴合的。 */
export const smartBox = ({pixels, width, height}: Picture, box: Box): Promise<Uint8Array> => {
    const key = keys.get(pixels) ?? ++lastKey;
    keys.set(pixels, key);
    const [x, y, dx, dy] = [box.x + (box.width / 2), box.y + (box.height / 2), box.width / 5, box.height / 5];
    return ask({type: 'object', key, pixels, width, height, box, small: false,
        points: [[0, 0], [-dx, 0], [dx, 0], [0, -dy], [0, dy]].map(([u, v]) => ({x: x + u, y: y + v, keep: true}))});
};
