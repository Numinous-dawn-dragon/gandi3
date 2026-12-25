/**
 * 打包作品里造型装完就丢掉原始文件，瓦片集的图要改从渲染器里取。
 * 换掉 gandi-runtime 自带的那份：它读的是旧渲染器的内部字段。
 */
const VECTOR_RESOLUTION = 2; // 和 VM 装矢量瓦片集时一样

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 造型的图和它的分辨率（几个像素算一个舞台单位）；取不到是 null。 */
const pictureOf = async (renderer: Any, costume: Any): Promise<{image: Any; resolution: number} | null> => {
    const skin = renderer.getSkin(costume.skinId);
    if (!skin) return null;
    if (typeof skin.whenReady === 'function') {
        await skin.whenReady(0);
        if (!skin.image) return null;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(skin.width * VECTOR_RESOLUTION));
        canvas.height = Math.max(1, Math.ceil(skin.height * VECTOR_RESOLUTION));
        canvas.getContext('2d')?.drawImage(skin.image, 0, 0, canvas.width, canvas.height);
        return {image: canvas, resolution: VECTOR_RESOLUTION};
    }
    const pixels = renderer.pictureOf(costume.skinId);
    if (!pixels) return null;
    return {
        image: new ImageData(new Uint8ClampedArray(pixels.data), pixels.width, pixels.height),
        resolution: Math.max(1, Math.round(pixels.width / skin.width))
    };
};

export const installPackagedTilemapSupport = (vm: Any, renderer: Any): (() => void) => {
    const {tilemaps} = vm.runtime;
    if (!tilemaps) return () => undefined;
    const original = tilemaps._loadTileset;
    let disposed = false;

    const load = async (sprite: Any, tileset: Any, costume: Any): Promise<void> => {
        const {assetId} = costume;
        tileset.loading = true;
        const picture = await pictureOf(renderer, costume).catch(() => null);
        tileset.loading = false;
        // 等图的工夫作品可能换了
        if (disposed || !picture || !sprite.tilemap?.tilesets.includes(tileset)) return;
        if (!tileset.atlas) tileset.atlas = renderer.tilemap.createAtlas();
        tileset.atlas.skinId = costume.skinId;
        tilemaps._fillAtlas(tileset, picture.image, picture.resolution);
        tileset.loadedAssetId = assetId;
        tilemaps._syncAtlases(sprite);
        renderer.dirty = true;
        vm.runtime.requestRedraw();
        vm.runtime.emit('TILEMAP_CHANGED', {sprite, what: 'tileset', tileset});
    };

    const wrapped = function (this: Any, sprite: Any, tileset: Any): void {
        const costume = tilemaps._costumeOf(sprite, tileset);
        if (costume?.asset?.data) {
            original.call(this, sprite, tileset);
            return;
        }
        if (disposed || tileset.loading || typeof costume?.skinId !== 'number') return;
        if (tileset.atlas) tileset.atlas.skinId = costume.skinId;
        if (tileset.atlas && tileset.loadedAssetId === costume.assetId) return;
        void load(sprite, tileset, costume);
    };
    tilemaps._loadTileset = wrapped;
    return () => {
        disposed = true;
        if (tilemaps._loadTileset === wrapped) tilemaps._loadTileset = original;
    };
};
