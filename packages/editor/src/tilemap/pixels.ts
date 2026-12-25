import {Costume, RESOLUTION, Shot, canvasOf, encode, encodeNow, isBitmapCostume, openCostume, whole} from '@/bitmap/io/costume';
import {centreOfPng} from '@/bitmap/io/source';
import {reachOfAll} from '@/bitmap/model/blend';
import {paletteFrom, parseHex, toHex} from '@/bitmap/model/colour';
import {Layer, PaintLayer, flattenDoc, paintable} from '@/bitmap/model/doc';
import {reframe, spillOf} from '@/bitmap/model/extent';
import {Box, SurfaceEdit, TILE, clipBox, unionBox} from '@/bitmap/model/surface';
import {BitmapSession} from '@/bitmap/ui/session';
import {canEdit, inCollab} from '@/collab/session';
import {t} from '@/i18n';
import {presetShare} from '@/library/session';
import {flushEditors, onFlushRequest, onPendingEdits} from '@/paint2/ui/editorSync';
import {askChoice} from '@/ui/askChoice';
import {toast} from '@/ui/toast';
import {engine, targetById} from '@/vm/engine';
import {
    INDEX_MASK, SLOT_MASK, SLOT_SHIFT, flipOfCell, manager, storeOf, type TileLayer, type Tilemap, type Tileset
} from './api';
import {lineCells} from './edit';
import {pushUndo, sessionOf, update, type OpEntry} from './session';

/**
 * 在地图上画瓦片图的像素。
 *
 * 瓦片集的图是一张造型，可能带图层，所以经过位图编辑器的 BitmapSession 打开、画进图层、再连图层一起存回去。
 * 画的时候只改图集里动过的那几块，松手后才编码写回造型。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const SAVE_MS = 120;

export interface Problem {
    text: string;
    /** 去画板里能解决：打开这一套的图。 */
    paint?: Tileset;
}

/** 和 VM 的 `_costumeOf` 同一条规则。 */
export const sheetCostume = (target: Any, tileset: Tileset): Costume | null => {
    const costumes: Costume[] = target.sprite.costumes;
    return costumes.find(c => c.id && c.id === tileset.costumeId) ?? costumes.find(c => c.name === tileset.costumeName) ?? null;
};

/* ---- 瓦片图的会话 ---- */

let counter = 0;
let stroking: PixelStroke | null = null;
/** 一步撤销动了哪几张图：图在别处换掉之后，这些步骤要跟着作废。 */
const stepsOf = new WeakMap<OpEntry, Sheet[]>();

export class Sheet {
    readonly id = ++counter;
    dead = false;
    private saved: number;
    private share: 'all' | 'fork' | null = null;
    private asking = false;
    private saving = false;
    private writing = false;
    private timer = 0;
    private turn = 0;
    private stale: Box | null = null;
    /** 换给 tileset.image 的那张画布，缩略图从它取。 */
    private image: HTMLCanvasElement | null = null;
    private readonly versions = new Map<Tileset, number>();

    constructor (
        readonly target: Any, readonly costumeId: string, readonly session: BitmapSession, public assetId: string
    ) {
        this.saved = session.art;
        this.tilesets.forEach(tileset => this.versions.set(tileset, tileset.atlas.version));
    }

    get costume (): Costume | null {
        const target = targetById(this.target.id);
        return target?.getCostumes().find((c: Costume) => c.id === this.costumeId) ?? null;
    }

    /** 同一张图可以切成好几套瓦片集，要一起变。 */
    private get tilesets (): Tileset[] {
        return (storeOf(this.target)?.tilesets ?? []).filter(tileset =>
            tileset.atlas?.pixels && sheetCostume(this.target, tileset)?.id === this.costumeId);
    }

    get dirty (): boolean {
        return !this.dead && this.session.art !== this.saved;
    }

    /** 文档的一格在图集里是几个像素。 */
    scaleOf (atlas: Any): number {
        return this.session.state.doc.cell * atlas.resolution / RESOLUTION;
    }

    /** 画进当前图层；它画不了就画进最上面能画的那层。 */
    layer (): PaintLayer | null {
        const {doc} = this.session.state;
        const now = paintable(doc);
        if ('layer' in now) {
            return now.layer;
        }
        const find = (layers: readonly Layer[]): PaintLayer | null => {
            for (const layer of layers) {
                if (!layer.visible || layer.locked) {
                    continue;
                }
                // 文字层画过就不能再改字，不替作者选它。
                const hit = layer.kind === 'group' ? find(layer.children) : layer.kind === 'paint' && !layer.text ? layer : null;
                if (hit) {
                    return hit;
                }
            }
            return null;
        };
        return find(doc.layers);
    }

    /* 地图画面 ------------------------------------------------------------- */

    touch (box: Box | 'all' | null): void {
        const {doc} = this.session.state;
        const all = {x: 0, y: 0, width: doc.width, height: doc.height};
        if (box === 'all') {
            this.stale = all;
        } else if (box) {
            const reach = reachOfAll(doc.layers);
            this.stale = unionBox(this.stale, clipBox({
                x: box.x - reach, y: box.y - reach, width: box.width + (reach * 2), height: box.height + (reach * 2)
            }, doc.width, doc.height));
        }
        showSoon();
    }

    /** 把变了的那一块换进图集。 */
    show (): void {
        let box = this.stale;
        this.stale = null;
        if (this.dead || !box) {
            return;
        }
        const {doc} = this.session.state;
        const {tilesets} = this;
        // 图集被别的改动重拼过（改切法、重新装图）：里面是旧像素，整张补一遍
        if (tilesets.some(tileset => tileset.atlas.version !== this.versions.get(tileset))) {
            box = {x: 0, y: 0, width: doc.width, height: doc.height};
        }
        const pixels = flattenDoc(doc, box);
        for (const tileset of tilesets) {
            const {atlas} = tileset;
            const k = this.scaleOf(atlas);
            if (atlas.imageWidth !== doc.width * k || atlas.imageHeight !== doc.height * k) {
                continue;
            }
            const area = {x: box.x * k, y: box.y * k, width: box.width * k, height: box.height * k};
            const big = k === 1 ? pixels : enlarge(pixels, box.width, box.height, k);
            for (let y = 0; y < area.height; y++) {
                const from = y * area.width * 4;
                atlas.pixels.set(big.subarray(from, from + (area.width * 4)), (((area.y + y) * atlas.imageWidth) + area.x) * 4);
            }
            let {image} = this;
            if (image && image.width === atlas.imageWidth && image.height === atlas.imageHeight) {
                image.getContext('2d')?.putImageData(
                    new ImageData(big as Uint8ClampedArray<ArrayBuffer>, area.width, area.height), area.x, area.y);
            } else {
                image = this.image = canvasOf(atlas.imageWidth, atlas.imageHeight);
                image.getContext('2d')?.putImageData(new ImageData(atlas.pixels, atlas.imageWidth, atlas.imageHeight), 0, 0);
            }
            tileset.image = image;
            if (!patchAtlas(atlas, area)) {
                // 整张重拼会同步发「瓦片集变了」，那是自己发的
                this.writing = true;
                try {
                    manager().tilesetChanged(this.target.sprite, tileset);
                } finally {
                    this.writing = false;
                }
            }
            this.versions.set(tileset, atlas.version);
        }
        engine.vm.runtime.requestRedraw();
    }

    /** 图集刚被重拼：有没存的笔迹就补上去。 */
    rebuilt (): void {
        if (!this.writing && (this.dirty || stroking) &&
            this.tilesets.some(tileset => tileset.atlas.version !== this.versions.get(tileset))) {
            this.touch('all');
        }
    }

    /* 撤销 ----------------------------------------------------------------- */

    step (back: boolean): void {
        const {session} = this;
        if (this.dead || !(back ? session.history.canUndo : session.history.canRedo)) {
            return;
        }
        if (back) {
            session.undo();
        } else {
            session.redo();
        }
        this.touch(session.history.changed);
        this.changed();
    }

    /* 存回造型 ------------------------------------------------------------- */

    changed (): void {
        this.ask();
        this.schedule();
    }

    private schedule (): void {
        if (!this.timer && !this.dead) {
            this.timer = window.setTimeout(() => {
                this.timer = 0;
                if (stroking || this.asking || this.saving) {
                    this.schedule();
                } else {
                    void this.save();
                }
            }, SAVE_MS);
        }
    }

    /** 这张图别处也在用时问一次。和画板（bitmap/io/keeper.ts）同一套话。 */
    private ask (): void {
        this.share ??= presetShare.take(this.costumeId);
        const uses = Number(engine.vm.library?.usesOf?.(this.costume?.libraryId) ?? 0);
        if (this.share || this.asking || uses <= 1) {
            return;
        }
        if (inCollab()) {
            this.share = 'all';
            return;
        }
        this.asking = true;
        void askChoice(t('这张图别处还在用'), t('还有 {n} 处使用同一张图。', {n: uses - 1}), [
            {key: 'fork', label: t('仅修改此角色'), detail: t('存为独立副本，其他地方不变。'), primary: true},
            {key: 'all', label: t('全部更新'), detail: t('所有用到它的地方一起变。')}
        ], 'fork').then(key => {
            this.asking = false;
            this.share = key === 'all' ? 'all' : 'fork';
        });
    }

    /** 整张图，不裁透明边：切格是从图的左上角数的，裁了就全错位。 */
    private shot (): Shot {
        const {session, session: {state: {doc}}} = this;
        session.settle();
        return {
            canvas: whole(doc, session.canvas), at: {x: 0, y: 0}, centre: {x: doc.centre.x * doc.cell, y: doc.centre.y * doc.cell}
        };
    }

    private write (bytes: Uint8Array, {canvas, centre}: Shot, art: number): void {
        const {target} = this;
        const {tilesets} = this;
        this.writing = true;
        try {
            engine.vm.updateBitmapBytesById(target.id, this.costumeId, bytes, canvas, centre.x, centre.y, RESOLUTION,
                {propagate: this.share === 'all'});
            this.assetId = this.costume?.assetId ?? '';
            this.saved = art;
            for (const tileset of tilesets) {
                // 图集里已经是这些像素了，不用 VM 再解一遍图
                (tileset as Any).loadedAssetId = this.assetId;
                if (tileset.resolution === RESOLUTION) {
                    engine.vm.runtime.emit('TILEMAP_CHANGED', {sprite: target.sprite, what: 'tileset', tileset});
                } else {
                    // 分辨率 1 的老图存成了 2，像素密了一倍：图集照新的重拼
                    tileset.image = canvas;
                    tileset.resolution = RESOLUTION;
                    manager().tilesetChanged(target.sprite, tileset);
                    this.touch('all');
                }
            }
            engine.vm.runtime.emitProjectChanged();
        } finally {
            this.writing = false;
        }
    }

    private async save (): Promise<void> {
        if (!this.dirty || !this.costume || !canEdit('edit.costumes')) {
            return;
        }
        const {turn} = this;
        const {art} = this.session;
        this.saving = true;
        try {
            const shot = this.shot();
            const bytes = await encode(this.session.state.doc, shot);
            // 等编码时已经当场存过，或者图在别处换掉了：这份旧的不要
            if (turn === this.turn && !this.dead && this.costume) {
                this.write(bytes, shot, art);
            }
        } catch (error) {
            toast.error(t('保存失败：{message}', {message: (error as Error).message}));
            return;
        } finally {
            this.saving = false;
        }
        if (this.dirty) {
            this.schedule();
        }
    }

    /** 当场存完：存作品、关窗口之前。 */
    flush (): void {
        if (!this.dirty || !this.costume || !canEdit('edit.costumes')) {
            return;
        }
        window.clearTimeout(this.timer);
        this.timer = 0;
        this.turn++;
        if (this.asking) {
            this.share = 'fork';
        }
        try {
            const shot = this.shot();
            this.write(encodeNow(this.session.state.doc, shot), shot, this.session.art);
        } catch (error) {
            toast.error(t('保存失败：{message}', {message: (error as Error).message}));
        }
    }

    /** 造型在别处变了：没有没存的笔迹就丢掉这份会话，下次重新打开。 */
    outside (op: string, assetId: unknown): void {
        if (this.writing) {
            return;
        }
        if (op === 'delete') {
            this.drop();
            return;
        }
        if (op !== 'update' || typeof assetId !== 'string' || assetId === this.assetId) {
            return;
        }
        if (!this.dirty) {
            this.drop();
            return;
        }
        if (!inCollab()) {
            this.share = 'fork';
            engine.vm.forkCostumeUse?.(this.target.id, this.costumeId);
            toast.info(t('这张图在别处被修改，已改为独立副本'));
        }
        this.assetId = assetId;
    }

    drop (): void {
        this.dead = true;
        window.clearTimeout(this.timer);
        this.timer = 0;
        sheets.delete(keyOf(this.target, this.costumeId));
        const alive = (entry: {kind?: string}): boolean => {
            const used = stepsOf.get(entry as OpEntry);
            return !used || used.some(sheet => !sheet.dead);
        };
        const {undo, redo} = sessionOf(this.target.id);
        if (![...undo, ...redo].every(alive)) {
            update(this.target.id, {undo: undo.filter(alive), redo: redo.filter(alive)});
        }
    }
}

const enlarge = (from: Uint8ClampedArray, width: number, height: number, k: number): Uint8ClampedArray => {
    const source = new Uint32Array(from.buffer, from.byteOffset, width * height);
    const out = new Uint32Array(width * height * k * k);
    for (let y = 0, i = 0; y < height * k; y++) {
        const row = Math.floor(y / k) * width;
        for (let x = 0; x < width * k; x++, i++) {
            out[i] = source[row + Math.floor(x / k)];
        }
    }
    return new Uint8ClampedArray(out.buffer);
};

/**
 * 只重拼图集里碰到 area（原图像素）的那几块，摆法和外扩一圈的规则同渲染器的 TileAtlas._buildAtlas。
 * 拿不到图集的画布时返回 false，由调用方整张重拼。
 */
const patchAtlas = (atlas: Any, area: Box): boolean => {
    const {renderer} = engine.vm.runtime;
    const canvas = renderer?.images?.sources?.[atlas.image];
    const ctx = canvas?.getContext?.('2d');
    if (!ctx || !atlas.where || canvas.width !== atlas.atlasWidth || canvas.height !== atlas.atlasHeight) {
        return false;
    }
    const {rects, where, imageWidth, imageHeight, tilePixelWidth: tw, tilePixelHeight: th, spacingPixels: gap} = atlas;
    const source = new Uint32Array(atlas.pixels.buffer, atlas.pixels.byteOffset, imageWidth * imageHeight);
    const total = Math.max(atlas.count, atlas.entries);
    const offset = (at: number, cell: number): number => at + (Math.floor(at / cell) * gap);
    for (let i = 1; i <= total; i++) {
        const [sx, sy, sw, sh] = rects.subarray(i * 4, (i * 4) + 4);
        if (sx >= area.x + area.width || sy >= area.y + area.height ||
            sx + offset(sw - 1, tw) < area.x || sy + offset(sh - 1, th) < area.y) {
            continue;
        }
        const width = sw + 2;
        const tile = new Uint32Array(width * (sh + 2));
        let seen = false;
        for (let y = 0; y < sh + 2; y++) {
            const row = Math.min(imageHeight - 1, sy + offset(Math.max(0, Math.min(sh - 1, y - 1)), th)) * imageWidth;
            for (let x = 0; x < width; x++) {
                const value = source[row + Math.min(imageWidth - 1, sx + offset(Math.max(0, Math.min(sw - 1, x - 1)), tw))];
                if (value >>> 24) {
                    tile[(y * width) + x] = value;
                    seen = true;
                }
            }
        }
        atlas.blank[i] = seen ? 0 : 1;
        ctx.putImageData(new ImageData(new Uint8ClampedArray(tile.buffer), width, sh + 2), where[i * 2] - 1, where[(i * 2) + 1] - 1);
    }
    renderer.writeTexture(atlas.image, canvas);
    return true;
};

/* ---- 打开和收起 ---- */

export interface Slot {
    sheet?: Sheet;
    problem?: Problem;
    opening?: Promise<void>;
    assetId: string;
}

const sheets = new Map<string, Slot>();
const keyOf = (target: Any, costumeId: string): string => `${target.id}/${costumeId}`;
const openSheets = (): Sheet[] => [...sheets.values()].flatMap(slot => slot.sheet ?? []);

let showing = 0;
let shownAt = 0;
let cost = 0;
/** 一帧最多换一次图集；图大、换一次慢时自动拉开间隔。 */
const showSoon = (): void => {
    if (showing) {
        return;
    }
    const run = (): void => {
        if (performance.now() - shownAt < cost * 3) {
            showing = requestAnimationFrame(run);
            return;
        }
        showing = 0;
        const from = performance.now();
        openSheets().forEach(sheet => sheet.show());
        shownAt = performance.now();
        cost = shownAt - from;
    };
    showing = requestAnimationFrame(run);
};

let armed = false;
/** 正要落笔、先让画板存盘的那一下：自己的不用跟着存。 */
let flushingOthers = false;
const arm = (): void => {
    if (armed) {
        return;
    }
    armed = true;
    const {runtime} = engine.vm;
    runtime.on('TARGET_COSTUME_CHANGED', (targetId: string, change: unknown) => {
        if (Array.isArray(change)) {
            sheets.get(`${targetId}/${change[1]}`)?.sheet?.outside(change[0], change[2]?.assetId);
        }
    });
    runtime.on('TILEMAP_CHANGED', ({what}: {what?: string}) => {
        if (what === 'tileset') {
            openSheets().forEach(sheet => sheet.rebuilt());
        }
    });
    engine.vm.on('PROJECT_LOADED', () => {
        stroking = null;
        openSheets().forEach(sheet => sheet.drop());
        sheets.clear();
    });
    onFlushRequest(() => {
        if (!flushingOthers) {
            openSheets().forEach(sheet => sheet.flush());
        }
    });
    onPendingEdits(() => openSheets().some(sheet => sheet.dirty));
};

const loaded = (tileset: Tileset, costume: Costume): boolean =>
    Boolean(tileset.atlas?.pixels) && !(tileset as Any).loading && (tileset as Any).loadedAssetId === costume.assetId;

const open = async (target: Any, tileset: Tileset, slot: Slot): Promise<void> => {
    const costume = sheetCostume(target, tileset);
    // 画板刚存过：等 VM 把新图装进图集
    for (let i = 0; costume && i < 100 && !loaded(tileset, costume); i++) {
        await new Promise(done => {
            setTimeout(done, 30);
        });
    }
    if (!costume || !loaded(tileset, costume)) {
        slot.problem = {text: t('瓦片图还没有加载好')};
        // 下次再问时重试
        slot.assetId = '';
        return;
    }
    const {assetId} = costume;
    slot.assetId = assetId;
    slot.problem = undefined;
    let doc = await openCostume(costume);
    const {atlas} = tileset;
    // 图层源里的画布可以比图大（存的时候裁过边）：切格认的是图，文档收成和图一样大
    const centre = await centreOfPng(costume.asset.data, atlas.imageWidth, atlas.imageHeight);
    const k = doc.cell * atlas.resolution / RESOLUTION;
    const box = {
        x: centre ? Math.round(doc.centre.x - (centre[0] / doc.cell)) : 0, y: centre ? Math.round(doc.centre.y - (centre[1] / doc.cell)) : 0,
        width: atlas.imageWidth / k, height: atlas.imageHeight / k
    };
    // 图只会比画布小，大了就是图层源和图对不上，存回去会错位
    if (!Number.isInteger(box.width) || !Number.isInteger(box.height) || box.width > doc.width || box.height > doc.height) {
        slot.problem = {text: t('这张瓦片图只能在画板中绘制'), paint: tileset};
        return;
    }
    if (box.x || box.y || box.width !== doc.width || box.height !== doc.height) {
        if (spillOf(doc, box)) {
            slot.problem = {text: t('有图层画到了瓦片图外面，请在画板中绘制'), paint: tileset};
            return;
        }
        doc = {...reframe(doc, -box.x, -box.y, box.width, box.height), origin: undefined};
    }
    if (costume.assetId !== assetId) {
        await open(target, tileset, slot);
        return;
    }
    const session = new BitmapSession(doc);
    session.fixed = true;
    slot.sheet = new Sheet(target, costume.id, session, assetId);
};

/** 一套瓦片集的图：能画、画不了的原因，或者正在打开。 */
export const sheetOf = (target: Any, tileset: Tileset): Slot => {
    arm();
    const costume = sheetCostume(target, tileset);
    if (!costume?.id) {
        return {problem: {text: t('找不到这套瓦片的图')}, assetId: ''};
    }
    if (!isBitmapCostume(costume)) {
        return {problem: {text: t('这套瓦片的图是矢量造型，转为位图后才能画像素'), paint: tileset}, assetId: ''};
    }
    const key = keyOf(target, costume.id);
    const old = sheets.get(key)?.sheet;
    // 角色删了又撤销回来：编号一样，已经是另一个对象
    if (old && old.target.sprite !== target.sprite) {
        old.drop();
    }
    const had = sheets.get(key);
    if (had && (had.sheet || had.opening || had.assetId === costume.assetId)) {
        return had;
    }
    const slot: Slot = {assetId: costume.assetId};
    sheets.set(key, slot);
    slot.opening = open(target, tileset, slot).catch((error: Error) => {
        slot.problem = {text: error.message};
    }).finally(() => {
        slot.opening = undefined;
    });
    return slot;
};

/* ---- 地图上的一点 → 图上的像素 ---- */

export interface Hit {
    tileset: Tileset;
    /** 图集那张图上的像素，带小数。 */
    x: number;
    y: number;
    /** 这块瓦片画在地图坐标的哪里。 */
    box: Box;
}

interface Placed {
    tileset: Tileset;
    box: Box;
    own: boolean;
    index: number;
    flip: number;
}

/** 视差层在舞台上比地图角色偏多少；只有第二层起才会偏（渲染器的 Tilemaps._parallax）。 */
export const layerShift = (target: Any, map: Tilemap, layer: TileLayer): [number, number] => (map.layers[0] === layer ? [0, 0] :
    [target.x * ((layer.parallax?.[0] ?? 1) - 1), target.y * ((layer.parallax?.[1] ?? 1) - 1)]);

/** 找地图坐标上的一点画的是哪块瓦片的哪个像素。只认方格地图。 */
export class Finder {
    private readonly near = new Map<string, Placed[]>();
    private readonly reach: [number, number];

    constructor (private readonly target: Any, private readonly map: Tilemap, private readonly layer: TileLayer) {
        let far = 0;
        for (const id of map.tilesets) {
            const atlas = id ? storeOf(target)?.getTileset(id)?.atlas : null;
            if (atlas?.count) {
                far = Math.max(far, atlas.overhang * Math.max(map.tileWidth / atlas.tileWidth, map.tileHeight / atlas.tileHeight));
            }
        }
        this.reach = [Math.min(64, Math.ceil(far / map.tileWidth)), Math.min(64, Math.ceil(far / map.tileHeight))];
    }

    /** 盖到这一格的瓦片，画在上面的在前。大瓦片会从别的格子伸过来。 */
    private around (c: number, r: number): Placed[] {
        const key = `${c},${r}`;
        const had = this.near.get(key);
        if (had) {
            return had;
        }
        const {map} = this;
        const {tileWidth: w, tileHeight: h} = map;
        const data = this.layer.data();
        const out: Placed[] = [];
        for (let row = r + this.reach[1]; row >= r - this.reach[1]; row--) {
            for (let column = c + this.reach[0]; column >= c - this.reach[0]; column--) {
                const cell = data.get(column, row);
                const id = cell ? map.tilesets[(cell >>> SLOT_SHIFT) & SLOT_MASK] : null;
                const tileset = id ? storeOf(this.target)?.getTileset(id) : null;
                const atlas = tileset?.atlas;
                const index = cell & INDEX_MASK;
                if (!tileset || !atlas?.pixels || index < 1 || index > atlas.count) {
                    continue;
                }
                const kx = w / atlas.tileWidth / atlas.resolution;
                const ky = h / atlas.tileHeight / atlas.resolution;
                const box = {
                    x: (column * w) + (atlas.originX[index] * kx), y: (row * h) + (atlas.originY[index] * ky),
                    width: atlas.rects[(index * 4) + 2] * kx, height: atlas.rects[(index * 4) + 3] * ky
                };
                if (box.x < (c + 1) * w && box.y < (r + 1) * h && box.x + box.width > c * w && box.y + box.height > r * h) {
                    out.push({tileset, box, own: column === c && row === r, index, flip: flipOfCell(cell)});
                }
            }
        }
        this.near.set(key, out);
        return out;
    }

    at (mx: number, my: number): Hit | null {
        const {tileWidth, tileHeight} = this.map;
        let own: Hit | null = null;
        let first: Hit | null = null;
        for (const {tileset, box, own: mine, index, flip} of this.around(Math.floor(mx / tileWidth), Math.floor(my / tileHeight))) {
            const cx = (mx - box.x) / box.width;
            const cy = (my - box.y) / box.height;
            if (cx < 0 || cy < 0 || cx >= 1 || cy >= 1) {
                continue;
            }
            // 和渲染器 TileSkin._quad 同一个顺序：先转置，再水平、垂直翻
            let [u, v] = flip & 4 ? [cy, cx] : [cx, cy];
            u = flip & 1 ? 1 - u : u;
            v = flip & 2 ? 1 - v : v;
            const {rects, tilePixelWidth: tw, tilePixelHeight: th, spacingPixels: gap, imageWidth, pixels} = tileset.atlas;
            const [sx, sy, sw, sh] = rects.subarray(index * 4, (index * 4) + 4);
            const px = Math.min(sw - 1e-6, Math.max(0, u * sw));
            const py = Math.min(sh - 1e-6, Math.max(0, v * sh));
            const hit = {
                tileset, box, x: sx + px + (Math.floor(px / tw) * gap), y: sy + py + (Math.floor(py / th) * gap)
            };
            // 大瓦片的透明角盖着旁边的格子：看得见的那块优先，都透明才轮到这一格自己的
            if (pixels[(((Math.floor(hit.y) * imageWidth) + Math.floor(hit.x)) * 4) + 3]) {
                return hit;
            }
            own = mine ? hit : own;
            first ??= hit;
        }
        return own ?? first;
    }
}

/** 瓦片图上的颜色；透明的地方是 null。 */
export const colourAt = ({tileset: {atlas}, x, y}: Hit): string | null => {
    const at = ((Math.floor(y) * atlas.imageWidth) + Math.floor(x)) * 4;
    const [r, g, b, a] = atlas.pixels.subarray(at, at + 4);
    return a ? toHex(r, g, b) : null;
};

/** 一个像素在地图坐标里多大。图还没打开时是 null。 */
export const pixelStep = (target: Any, map: Tilemap, tileset: Tileset): [number, number] | null => {
    const {atlas} = tileset;
    const sheet = atlas?.pixels ? sheetOf(target, tileset).sheet : null;
    if (!sheet) {
        return null;
    }
    const k = sheet.scaleOf(atlas);
    return [k * map.tileWidth / atlas.tileWidth / atlas.resolution, k * map.tileHeight / atlas.tileHeight / atlas.resolution];
};

const seenColours = new WeakMap<object, {of: string; colours: string[]}>();
/** 这张图里用得最多的颜色，从暗到亮。 */
export const coloursOf = (tileset: Tileset | null): string[] => {
    const atlas = tileset?.atlas;
    if (!atlas?.pixels) {
        return [];
    }
    const of = `${(tileset as Any).loadedAssetId}/${atlas.version}`;
    const had = seenColours.get(atlas);
    if (had && had.of === of) {
        return had.colours;
    }
    // 图大时隔几个像素看一个，几百万像素全数一遍会卡
    const all = new Uint32Array(atlas.pixels.buffer, atlas.pixels.byteOffset, atlas.imageWidth * atlas.imageHeight);
    const skip = Math.max(1, Math.ceil(Math.sqrt(all.length / 262144)));
    const some: number[] = [];
    for (let y = 0; y < atlas.imageHeight; y += skip) {
        for (let x = 0; x < atlas.imageWidth; x += skip) {
            some.push(all[(y * atlas.imageWidth) + x]);
        }
    }
    const colours = paletteFrom(new Uint8ClampedArray(new Uint32Array(some).buffer), 16);
    seenColours.set(atlas, {of, colours});
    return colours;
};

/** 笔尖盖住的格子，相对指针那一格。形状和画板的像素笔一样：两格以内是方的，再大是圆的。 */
export const tipOf = (size: number): Array<[number, number]> => {
    const back = (size - 1) >> 1;
    const middle = (size - 1) / 2;
    const out: Array<[number, number]> = [];
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            if (size <= 2 || Math.hypot(x - middle, y - middle) <= size / 2) {
                out.push([x - back, y - back]);
            }
        }
    }
    return out;
};

/* ---- 一笔 ---- */

export interface Pen {
    colour: string;
    size: number;
    erase: boolean;
}

interface Part {
    layer: PaintLayer;
    edit: SurfaceEdit;
    box: Box | null;
}

export const isStroking = (): boolean => stroking !== null;
export const cancelStroke = (): void => stroking?.cancel();
export const settleStroke = (): void => stroking?.settle();

/** 从按下到松开。图还在打开时先记着走过的点，打开了再补画。 */
export class PixelStroke {
    private readonly finder: Finder;
    private readonly tip: Array<[number, number]>;
    private readonly rgb: readonly [number, number, number];
    private readonly parts = new Map<Sheet, Part>();
    /** 画过的格子。擦的时候大瓦片擦空了会露出下面那块，同一笔不能接着擦下去。 */
    private readonly done = new Set<string>();
    private readonly queue: Array<[number, number]> = [];
    private last: [number, number] | null = null;
    private said = false;
    private closed = false;
    private waiting = false;

    constructor (
        private readonly target: Any, private readonly map: Tilemap, layer: TileLayer, private readonly pen: Pen,
        private step: [number, number] | null, private readonly say: (problem: Problem) => void
    ) {
        stroking?.settle();
        flushingOthers = true;
        try {
            flushEditors();
        } finally {
            flushingOthers = false;
        }
        this.finder = new Finder(target, map, layer);
        this.tip = tipOf(pen.size);
        this.rgb = parseHex(pen.colour);
        this.empty = {text: t('图层「{name}」这里没有瓦片', {name: layer.name})};
        stroking = this;
    }

    private readonly empty: Problem;

    to (mx: number, my: number): void {
        this.queue.push([mx, my]);
        this.pump();
    }

    end (): void {
        this.closed = true;
        this.pump();
    }

    /** 不等了：画到哪算哪，记成一步。 */
    settle (): void {
        this.queue.length = 0;
        this.finish();
    }

    cancel (): void {
        stroking = null;
        this.queue.length = 0;
        for (const [sheet, {edit, box}] of this.parts) {
            if (!sheet.dead) {
                edit.cancel();
                sheet.session.refresh(box);
                sheet.touch(box);
            }
        }
        this.parts.clear();
    }

    private tell (problem: Problem): void {
        if (!this.said) {
            this.said = true;
            this.say(problem);
        }
    }

    private wait (opening: Promise<void>): void {
        this.waiting = true;
        void opening.then(() => {
            this.waiting = false;
            this.pump();
        });
    }

    private pump (): void {
        while (stroking === this && !this.waiting && this.queue.length) {
            const [mx, my] = this.queue[0];
            const opening = this.line(mx, my);
            if (opening) {
                this.wait(opening);
                return;
            }
            this.queue.shift();
        }
        if (stroking === this && !this.waiting && this.closed) {
            this.finish();
        }
    }

    /** 从上一点画到这一点。碰到还没打开的图就停下，返回要等的东西；画过的格子记着，重来不会重画。 */
    private line (mx: number, my: number): Promise<void> | null {
        if (!this.step) {
            const hit = this.finder.at(mx, my);
            const slot = hit && sheetOf(this.target, hit.tileset);
            if (slot?.opening) {
                return slot.opening;
            }
            this.step = hit && pixelStep(this.target, this.map, hit.tileset);
            if (!this.step) {
                this.tell(slot?.problem ?? this.empty);
                return null;
            }
        }
        const [sx, sy] = this.step;
        const to: [number, number] = [Math.floor(mx / sx), Math.floor(my / sy)];
        const from = this.last ?? to;
        for (const [gx, gy] of lineCells(from[0], from[1], to[0], to[1])) {
            for (const [dx, dy] of this.tip) {
                const key = `${gx + dx},${gy + dy}`;
                if (this.done.has(key)) {
                    continue;
                }
                const opening = this.dot(gx + dx, gy + dy, !dx && !dy);
                if (opening) {
                    return opening;
                }
                this.done.add(key);
            }
        }
        this.last = to;
        return null;
    }

    private dot (gx: number, gy: number, middle: boolean): Promise<void> | null {
        const [sx, sy] = this.step as [number, number];
        const hit = this.finder.at((gx + 0.5) * sx, (gy + 0.5) * sy);
        if (!hit) {
            if (middle) {
                this.tell(this.empty);
            }
            return null;
        }
        const {sheet, opening, problem} = sheetOf(this.target, hit.tileset);
        if (!sheet) {
            if (problem) {
                this.tell(problem);
            }
            return opening ?? null;
        }
        let part = this.parts.get(sheet);
        if (!part) {
            const layer = sheet.layer();
            if (!layer) {
                this.tell({text: t('瓦片图没有能画的图层：都锁定或隐藏了'), paint: hit.tileset});
                return null;
            }
            part = {layer, edit: new SurfaceEdit(layer.surface), box: null};
            this.parts.set(sheet, part);
        }
        // 走到像素更细的另一套瓦片上：这一格盖住它的好几个像素
        const fine = pixelStep(this.target, this.map, hit.tileset) ?? this.step as [number, number];
        const nx = Math.max(1, Math.round(sx / fine[0]));
        const ny = Math.max(1, Math.round(sy / fine[1]));
        for (let j = 0; j < ny; j++) {
            for (let i = 0; i < nx; i++) {
                const at = nx * ny === 1 ? hit : this.finder.at((gx + ((i + 0.5) / nx)) * sx, (gy + ((j + 0.5) / ny)) * sy);
                if (at?.tileset === hit.tileset) {
                    const k = sheet.scaleOf(at.tileset.atlas);
                    this.put(sheet, part, Math.floor(at.x / k), Math.floor(at.y / k));
                }
            }
        }
        return null;
    }

    private put (sheet: Sheet, part: Part, x: number, y: number): void {
        const {surface, keepAlpha} = part.layer;
        if (x < 0 || y < 0 || x >= surface.width || y >= surface.height) {
            return;
        }
        const key = (Math.floor(y / TILE) * surface.columns) + Math.floor(x / TILE);
        const at = (((y % TILE) * TILE) + (x % TILE)) * 4;
        const was = surface.tiles.get(key);
        const alpha = was ? was[at + 3] : 0;
        const [r, g, b] = this.pen.erase ? [0, 0, 0] : this.rgb;
        const a = this.pen.erase ? 0 : keepAlpha ? alpha : 255;
        // 没真的变就不碰，免得记下一步空的撤销
        if ((keepAlpha && (this.pen.erase || !alpha)) || (alpha === a && (!a || (was?.[at] === r && was[at + 1] === g && was[at + 2] === b)))) {
            return;
        }
        part.edit.writable(key).set([r, g, b, a], at);
        const dot = {x, y, width: 1, height: 1};
        part.box = unionBox(part.box, dot);
        sheet.session.refresh(dot);
        sheet.touch(dot);
    }

    private finish (): void {
        stroking = null;
        const changed: Sheet[] = [];
        for (const [sheet, {layer, edit, box}] of this.parts) {
            if (!sheet.dead && sheet.session.settleEdit(edit, box, {layer, surface: layer.surface, mask: false})) {
                // 锁定调色板的图收笔时颜色会再变一次
                sheet.touch(box);
                changed.push(sheet);
            }
        }
        if (!changed.length) {
            return;
        }
        const entry: OpEntry = {
            kind: 'op',
            undo: () => changed.forEach(sheet => sheet.step(true)),
            redo: () => changed.forEach(sheet => sheet.step(false))
        };
        stepsOf.set(entry, changed);
        pushUndo(this.target.id, entry);
        changed.forEach(sheet => sheet.changed());
    }
}
