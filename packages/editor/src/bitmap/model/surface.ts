/**
 * 一层的像素：按 256 见方分块，空块不占内存。
 *
 * 存的是不预乘的 RGBA8。不用 canvas 当底：2D canvas 内部预乘，半透明的像素读出来再写回去颜色会变。
 *
 * 块写时复制：一次改动（SurfaceEdit）第一次碰到某块时换成副本再写，原来那份原样留着，
 * 撤销就是把旧块的引用放回去。所以拿到手的块一律当只读，要写只能经过 SurfaceEdit。
 */

export const TILE = 256;
export const TILE_PIXELS = TILE * TILE;

export interface Box {
    x: number;
    y: number;
    width: number;
    height: number;
}

export type Tile = Uint8ClampedArray;

export const unionBox = (a: Box | null, b: Box | null): Box | null => {
    if (!a || !b) {
        return a ?? b;
    }
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return {
        x, y,
        width: Math.max(a.x + a.width, b.x + b.width) - x,
        height: Math.max(a.y + a.height, b.y + b.height) - y
    };
};

/** 取整并夹进 width × height；没有交集时是 null。 */
export const clipBox = (box: Box, width: number, height: number): Box | null => {
    const x0 = Math.max(0, Math.floor(box.x));
    const y0 = Math.max(0, Math.floor(box.y));
    const x1 = Math.min(width, Math.ceil(box.x + box.width));
    const y1 = Math.min(height, Math.ceil(box.y + box.height));
    return x1 > x0 && y1 > y0 ? {x: x0, y: y0, width: x1 - x0, height: y1 - y0} : null;
};

export class Surface {
    readonly width: number;
    readonly height: number;
    readonly columns: number;
    readonly rows: number;
    readonly tiles = new Map<number, Tile>();
    /** 像素每动一次加一：占多大这类要整层看一遍的结果按它存着。 */
    version = 0;

    constructor (width: number, height: number) {
        this.width = width;
        this.height = height;
        this.columns = Math.ceil(width / TILE);
        this.rows = Math.ceil(height / TILE);
    }

    /** 逐块走一遍 box 盖住的地方。回调里的坐标是图层坐标，两头都夹好了。 */
    eachTile (box: Box, visit: (key: number, x0: number, y0: number, x1: number, y1: number) => void): void {
        const area = clipBox(box, this.width, this.height);
        if (!area) {
            return;
        }
        const right = area.x + area.width;
        const bottom = area.y + area.height;
        for (let ty = Math.floor(area.y / TILE); ty * TILE < bottom; ty++) {
            for (let tx = Math.floor(area.x / TILE); tx * TILE < right; tx++) {
                visit(
                    (ty * this.columns) + tx,
                    Math.max(area.x, tx * TILE), Math.max(area.y, ty * TILE),
                    Math.min(right, (tx + 1) * TILE), Math.min(bottom, (ty + 1) * TILE)
                );
            }
        }
    }

    /** 读一块出来，没有像素的地方是全透明。 */
    read (box: Box, tileAt = (key: number): Tile | null | undefined => this.tiles.get(key)): Uint8ClampedArray {
        const out = new Uint8ClampedArray(box.width * box.height * 4);
        this.eachTile(box, (key, x0, y0, x1, y1) => {
            const tile = tileAt(key);
            if (!tile) {
                return;
            }
            for (let y = y0; y < y1; y++) {
                const from = (((y % TILE) * TILE) + (x0 % TILE)) * 4;
                out.set(tile.subarray(from, from + ((x1 - x0) * 4)), (((y - box.y) * box.width) + (x0 - box.x)) * 4);
            }
        });
        return out;
    }

    /** 有内容的范围；整层透明时是 null。 */
    bounds (): Box | null {
        let x0 = this.width;
        let y0 = this.height;
        let x1 = -1;
        let y1 = -1;
        const {columns} = this;
        // 从外往里看：已经被范围包住的块不会再把它撑大，大画布上能少看九成。
        const outward = [...this.tiles.keys()].sort((a, b) => {
            const depth = (key: number): number => Math.min(key % columns, columns - 1 - (key % columns),
                Math.floor(key / columns), this.rows - 1 - Math.floor(key / columns));
            return depth(a) - depth(b);
        });
        for (const key of outward) {
            const left = (key % columns) * TILE;
            const top = Math.floor(key / columns) * TILE;
            if (left >= x0 && top >= y0 && left + TILE - 1 <= x1 && top + TILE - 1 <= y1) {
                continue;
            }
            const tile = this.tiles.get(key) as Tile;
            for (let i = 0; i < TILE_PIXELS; i++) {
                if (tile[(i * 4) + 3] === 0) {
                    continue;
                }
                const x = left + (i % TILE);
                const y = top + Math.floor(i / TILE);
                if (x < x0) x0 = x;
                if (x > x1) x1 = x;
                if (y < y0) y0 = y;
                if (y > y1) y1 = y;
            }
        }
        return x1 < 0 ? null : {x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1};
    }

    private extent: {version: number; tiles: number; box: Box | null} | null = null;

    /** 和 bounds 一样，像素没动过就用上次算的。 */
    get area (): Box | null {
        if (this.extent?.version !== this.version || this.extent.tiles !== this.tiles.size) {
            this.extent = {version: this.version, tiles: this.tiles.size, box: this.bounds()};
        }
        return this.extent.box;
    }

    static from (data: Uint8ClampedArray, width: number, height: number): Surface {
        const surface = new Surface(width, height);
        const edit = new SurfaceEdit(surface);
        edit.write({x: 0, y: 0, width, height}, data);
        edit.commit();
        return surface;
    }
}

/** 一次改动里变了的块。null 是「这里没有块」。 */
export interface TilePatch {
    surface: Surface;
    before: Map<number, Tile | null>;
    after: Map<number, Tile | null>;
}

export const applyPatch = (patch: TilePatch, which: 'before' | 'after'): void => {
    patch.surface.version++;
    for (const [key, tile] of patch[which]) {
        if (tile) {
            patch.surface.tiles.set(key, tile);
        } else {
            patch.surface.tiles.delete(key);
        }
    }
};

/** 这一步撤销占的字节数（只算旧块；新块还在图层里用着）。 */
export const patchBytes = (patch: TilePatch): number => {
    let bytes = 0;
    for (const tile of patch.before.values()) {
        bytes += tile ? tile.byteLength : 0;
    }
    return bytes;
};

const isEmpty = (tile: Tile): boolean => {
    for (let i = 3; i < tile.length; i += 4) {
        if (tile[i] !== 0) {
            return false;
        }
    }
    return true;
};

export class SurfaceEdit {
    readonly surface: Surface;
    readonly before = new Map<number, Tile | null>();

    constructor (surface: Surface) {
        this.surface = surface;
    }

    /** 这次改动之前的那一块。画笔每一帧都从它重算，一笔之内不会越叠越深。 */
    original (key: number): Tile | null {
        const had = this.before.get(key);
        return had === undefined ? this.surface.tiles.get(key) ?? null : had;
    }

    /** 读这次改动之前的样子。 */
    readOriginal (box: Box): Uint8ClampedArray {
        return this.surface.read(box, key => this.original(key));
    }

    writable (key: number): Tile {
        this.surface.version++;
        const had = this.surface.tiles.get(key) ?? null;
        if (this.before.has(key) && had) {
            return had;
        }
        if (!this.before.has(key)) {
            this.before.set(key, had);
        }
        const copy = had ? had.slice() : new Uint8ClampedArray(TILE_PIXELS * 4);
        this.surface.tiles.set(key, copy);
        return copy;
    }

    write (box: Box, data: Uint8ClampedArray): void {
        this.surface.eachTile(box, (key, x0, y0, x1, y1) => {
            const tile = this.writable(key);
            for (let y = y0; y < y1; y++) {
                const from = (((y - box.y) * box.width) + (x0 - box.x)) * 4;
                tile.set(data.subarray(from, from + ((x1 - x0) * 4)), (((y % TILE) * TILE) + (x0 % TILE)) * 4);
            }
        });
    }

    /** 收尾：擦空的块丢掉。什么都没碰过时返回 null。 */
    commit (): TilePatch | null {
        if (!this.before.size) {
            return null;
        }
        const after = new Map<number, Tile | null>();
        for (const key of this.before.keys()) {
            let tile = this.surface.tiles.get(key) ?? null;
            if (tile && isEmpty(tile)) {
                this.surface.tiles.delete(key);
                tile = null;
            }
            after.set(key, tile);
        }
        return {surface: this.surface, before: this.before, after};
    }

    cancel (): void {
        applyPatch({surface: this.surface, before: this.before, after: this.before}, 'before');
        this.before.clear();
    }
}
