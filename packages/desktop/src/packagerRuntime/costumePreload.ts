/**
 * 打包作品的「预先加载造型」。换掉 gandi-runtime 自带的那份：它读的是旧渲染器的内部字段。
 * 新引擎里图集和显存由引擎自己管，这里只要把场景都装进来、把矢量造型都转成图。
 */
export interface CostumePreloadReport {
    scenesLoaded: number;
    skins: number;
}

interface Context {
    signal: AbortSignal;
    progress?(message: string): void;
}

const LIMIT_MS = 120000;

const wait = (signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
        signal.removeEventListener('abort', abort);
        resolve();
    }, 32);
    const abort = (): void => {
        clearTimeout(timer);
        reject(signal.reason);
    };
    signal.addEventListener('abort', abort, {once: true});
});

const bounded = async <T>(work: Promise<T>, signal: AbortSignal): Promise<T> => {
    const deadline = Date.now() + LIMIT_MS;
    let done = false;
    const watch = (async (): Promise<never> => {
        while (!done && Date.now() < deadline) await wait(signal);
        if (done) return new Promise<never>(() => undefined);
        throw new Error('Costume preloading timed out while loading scene assets.');
    })();
    try {
        return await Promise.race([work, watch]);
    } finally {
        done = true;
        watch.catch(() => undefined);
    }
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const preloadCostumes = async (vm: any, renderer: any, {signal, progress}: Context): Promise<CostumePreloadReport> => {
    signal.throwIfAborted();
    const {scenes} = vm.runtime;
    const records = scenes.scenes.slice();
    let scenesLoaded = 0;
    for (const [index, scene] of records.entries()) {
        progress?.(`Preparing scene assets… ${index}/${records.length}`);
        if (scene.state !== 'unloaded' && scene.state !== 'loading') continue;
        if (!await bounded(scenes.loadScene(scene.id), signal)) throw new Error('Could not load a scene for costume preloading.');
        scenesLoaded++;
    }
    const deadline = Date.now() + LIMIT_MS;
    while (vm.runtime.asyncLoadingProjectAssets) {
        if (Date.now() > deadline) throw new Error('Costume preloading timed out while loading assets.');
        await wait(signal);
    }
    const ids = new Set<number>();
    for (const target of scenes.allOriginalTargets()) {
        for (const {skinId} of target.sprite?.costumes || []) if (Number.isInteger(skinId)) ids.add(skinId);
    }
    progress?.(`Decoding costumes… 0/${ids.size}`);
    await bounded(renderer.loadPictures([...ids]), signal);
    // 顺手按平常的大小进图集，第一次穿上时不用再画
    for (const id of ids) renderer.imageOf(id);
    signal.throwIfAborted();
    progress?.(`Costume preloading complete: ${ids.size}`);
    return {scenesLoaded, skins: ids.size};
};
