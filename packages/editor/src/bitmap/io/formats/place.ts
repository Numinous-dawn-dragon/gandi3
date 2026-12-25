import {GroupLayer, Layer, newLayerId} from '../../model/doc';
import {Box, Surface, SurfaceEdit, TILE, TILE_PIXELS} from '../../model/surface';
import {Intake, passBlend, paste} from './unpack';

/** 把一块 RGBA 放进图层。画布外面还有像素时返回 true：文档只存画布里的。 */
export const place = (edit: SurfaceEdit, box: Box, data: Uint8Array | Uint8ClampedArray): boolean => {
    paste(edit, box, data);
    const {width, height} = edit.surface;
    if (box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height) {
        return false;
    }
    for (let y = 0; y < box.height; y++) {
        const inside = box.y + y >= 0 && box.y + y < height;
        for (let x = 0; x < box.width; x++) {
            if (data[(((y * box.width) + x) * 4) + 3] && !(inside && box.x + x >= 0 && box.x + x < width)) {
                return true;
            }
        }
    }
    return false;
};

/** 「露出多少」和「遮住多少」互换。只看 alpha。 */
export const inverted = (surface: Surface): Surface => {
    const {width, height} = surface;
    const out = new Surface(width, height);
    const edit = new SurfaceEdit(out);
    surface.eachTile({x: 0, y: 0, width, height}, (key, x0, y0, x1, y1) => {
        const from = surface.tiles.get(key);
        const tile = edit.writable(key);
        for (let y = y0; y < y1; y++) {
            for (let p = ((((y % TILE) * TILE) + (x0 % TILE)) * 4) + 3, end = p + ((x1 - x0) * 4); p < end; p += 4) {
                tile[p] = 255 - (from ? from[p] : 0);
            }
        }
    });
    edit.commit();
    return out;
};

/**
 * 「穿透」的组。里面有调整图层时，它们管的是组下面的整张画，关进组里就没用了：组自己没设过什么就拆开，图层放到外面来。
 * held 是组上面有剪贴到它的图层，那就不能拆。返回空的是没拆。
 */
export const unwrapped = (group: GroupLayer, held: boolean, intake: Intake): readonly Layer[] | null => {
    if (!group.visible || !group.children.some(layer => layer.kind === 'adjust' && layer.visible && !layer.clip)) {
        return null;
    }
    if (held || group.clip || group.mask || group.opacity < 1 || group.effects?.length) {
        intake.pass = true;
        return null;
    }
    const last = group.children.length - 1;
    return group.children.map((layer, i) => (i === last && layer.clip ? {...layer, clip: false} : layer));
};

export const passing = (group: GroupLayer, intake: Intake): GroupLayer => ({...group, blend: passBlend(group.children, intake)});

/** 一层就把画布盖满了。 */
const covers = (layer: Layer): boolean => {
    if (layer.kind !== 'paint' || !layer.visible || layer.clip || layer.mask || layer.opacity < 1) {
        return false;
    }
    const {tiles, width, height, columns, rows} = layer.surface;
    if (tiles.size < columns * rows) {
        return false;
    }
    return [...tiles].every(([key, tile]) => {
        const [w, h] = [Math.min(TILE, width - ((key % columns) * TILE)), Math.min(TILE, height - (Math.floor(key / columns) * TILE))];
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (tile[(((y * TILE) + x) * 4) + 3] < 255) {
                    return false;
                }
            }
        }
        return true;
    });
};

/**
 * Krita 和 ORA 的剪贴认的是同一组里下面所有的层，我们只认下面第一个。
 * 底下有铺满的就等于没剪；不然把下面那几层收成一个组来剪，画面不变。settled 里的已经剪对了，不用管。
 */
export const inherited = (layers: readonly Layer[], settled?: ReadonlySet<string>): Layer[] => {
    let out: Layer[] = [];
    for (const layer of [...layers].reverse()) {
        const under = out.filter(one => !one.clip);
        if (!layer.clip || under.length < 2 || settled?.has(layer.id)) {
            out.unshift(layer);
        } else if (under.some(covers)) {
            out.unshift({...layer, clip: false});
        } else {
            const group: GroupLayer = {
                id: newLayerId(), kind: 'group', name: under[0].name, visible: true, locked: false, opacity: 1, blend: 'normal', clip: false, children: out
            };
            out = [layer, group];
        }
    }
    return out;
};

/** 两张蒙版叠在一起：哪张遮了都算。 */
export const covered = (a: Surface, b: Surface): Surface => {
    const out = new Surface(a.width, a.height);
    for (const key of new Set([...a.tiles.keys(), ...b.tiles.keys()])) {
        const [one, two] = [a.tiles.get(key), b.tiles.get(key)];
        const tile = new Uint8ClampedArray(TILE_PIXELS * 4);
        for (let p = 3; p < tile.length; p += 4) {
            tile[p] = 255 - ((255 - (one?.[p] ?? 0)) * (255 - (two?.[p] ?? 0)) / 255);
        }
        out.tiles.set(key, tile);
    }
    return out;
};
