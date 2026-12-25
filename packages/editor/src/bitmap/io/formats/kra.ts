import {Adjust} from '../../model/adjust';
import {AdjustLayer, GroupLayer, Layer, PaintLayer, newLayerId, paintLayer} from '../../model/doc';
import {Surface, SurfaceEdit} from '../../model/surface';
import {FROM_KRITA} from './kritaBlend';
import {covered, inherited, inverted, passing, place, unwrapped} from './place';
import {decodePng} from './png';
import {Read} from './types';
import {Bad, Intake, checkCanvas, cleanName, copyLayer, docFrom, need, openZip, solidSurface, unzip} from './unpack';
import {Tag, parseXml, whole} from './xml';
import {t} from '@/i18n/core';

/**
 * Krita 工程：一个 zip，maindoc.xml 是图层树，像素在「文档名/layers/文件名」里，一层一个文件。
 *
 * 像素文件先是几行文字的头，再是一块块 64 × 64 的瓦片：每块一行「x,y,LZF,字节数」，后面第一个字节说压没压，
 * 压过的按平面分开存（先是所有像素的第一个字节，再是第二个……）。更老的文件没有压缩，头只有一行块数。
 * 整数的颜色是 BGRA，浮点的是 RGBA。
 */

const MAX_FILE = 1024 * 1024 * 1024;
const MAX_FRAMES = 1000;

const lzf = (src: Uint8Array, out: Uint8Array): void => {
    let [i, o] = [0, 0];
    while (i < src.length) {
        const head = src[i++];
        if (head < 32) {
            const length = head + 1;
            need(i + length <= src.length && o + length <= out.length);
            out.set(src.subarray(i, i + length), o);
            i += length;
            o += length;
            continue;
        }
        let length = head >> 5;
        if (length === 7) {
            need(i < src.length);
            length += src[i++];
        }
        need(i < src.length);
        let from = o - ((head & 31) << 8) - src[i++] - 1;
        need(from >= 0 && o + length + 2 <= out.length);
        for (length += 2; length > 0; length--) {
            out[o++] = out[from++];
        }
    }
    need(o === out.length);
};

/** 一个像素换成 RGBA8，从 at 读，写到 out 的 p。 */
interface Space {
    size: number;
    /** 换算到 8 位 sRGB 会有出入。 */
    rough: boolean;
    pixel (view: DataView, at: number, out: Uint8ClampedArray, p: number): void;
}

const half = (n: number): number => {
    const [sign, power, rest] = [n & 0x8000 ? -1 : 1, (n >> 10) & 31, n & 1023];
    return sign * (power === 31 ? 65504 : power ? (2 ** (power - 15)) * (1 + (rest / 1024)) : (2 ** -14) * (rest / 1024));
};

const DEPTHS: Record<string, {bytes: number; read (view: DataView, at: number): number}> = {
    '': {bytes: 1, read: (view, at) => view.getUint8(at) / 255},
    '16': {bytes: 2, read: (view, at) => view.getUint16(at, true) / 65535},
    F16: {bytes: 2, read: (view, at) => half(view.getUint16(at, true))},
    F32: {bytes: 4, read: (view, at) => view.getFloat32(at, true)}
};

const spaceOf = (name: string, profile: string): Space | null => {
    const found = /^(RGBA|GRAYA|CMYKA?)U?(16|F16|F32|)$/.exec(name);
    if (!found) {
        return null;
    }
    const {bytes, read: value} = DEPTHS[found[2]];
    const float = found[2].startsWith('F');
    // 浮点图默认是线性的；名字里带 srgbtrc 的配置不是。
    const linear = float ? !/srgbtrc/i.test(profile) : /g10|linear/i.test(profile);
    const shown = (v: number): number => 255 * (!linear ? v : v <= 0.0031308 ? v * 12.92 : (1.055 * (v ** (1 / 2.4))) - 0.055);
    const rough = Boolean(found[2]) || linear || found[1].startsWith('CMYK');
    if (found[1] === 'RGBA') {
        const [r, b] = float ? [0, 2] : [2, 0];
        return {size: bytes * 4, rough, pixel: (view, at, out, p) => {
            out[p] = shown(value(view, at + (r * bytes)));
            out[p + 1] = shown(value(view, at + bytes));
            out[p + 2] = shown(value(view, at + (b * bytes)));
            out[p + 3] = value(view, at + (3 * bytes)) * 255;
        }};
    }
    if (found[1] === 'GRAYA') {
        return {size: bytes * 2, rough, pixel: (view, at, out, p) => {
            out[p] = out[p + 1] = out[p + 2] = shown(value(view, at));
            out[p + 3] = value(view, at + bytes) * 255;
        }};
    }
    return {size: bytes * 5, rough, pixel: (view, at, out, p) => {
        const ink = 1 - value(view, at + (3 * bytes));
        for (let c = 0; c < 3; c++) {
            out[p + c] = 255 * ink * (1 - value(view, at + (c * bytes)));
        }
        out[p + 3] = value(view, at + (4 * bytes)) * 255;
    }};
};

/** 选区和蒙版：一个字节，写进 alpha。 */
const COVER: Space = {size: 1, rough: false, pixel: (view, at, out, p) => {
    out[p + 3] = view.getUint8(at);
}};

/** 一个像素文件铺进图层，dx、dy 是图层的偏移，rest 是没有瓦片的地方的那个像素。返回有没有画到画布外面。 */
const layTiles = (file: Uint8Array, rest: Uint8Array | null, space: Space, surface: Surface, dx: number, dy: number): boolean => {
    let at = 0;
    const line = (): string => {
        const end = file.indexOf(10, at);
        need(end >= 0 && end - at < 100);
        const text = String.fromCharCode(...file.subarray(at, end));
        at = end + 1;
        return text;
    };
    const {size} = space;
    let [wide, high, packed] = [64, 64, false];
    let first = line();
    if (first.startsWith('VERSION')) {
        packed = true;
        for (first = line(); !first.startsWith('DATA '); first = line()) {
            const [key, value] = first.split(' ');
            const n = Number(value);
            [wide, high] = [key === 'TILEWIDTH' ? n : wide, key === 'TILEHEIGHT' ? n : high];
            need(key !== 'PIXELSIZE' || n === size);
        }
        first = first.slice(5);
    }
    need([wide, high].every(n => Number.isInteger(n) && n > 0 && n <= 1024));
    const edit = new SurfaceEdit(surface);
    const ground = new Uint8ClampedArray(4);
    if (rest && rest.length === size) {
        space.pixel(new DataView(rest.buffer, rest.byteOffset, size), 0, ground, 0);
        if (ground[3]) {
            solidSurface(surface.width, surface.height, [ground[0], ground[1], ground[2], ground[3]])
                .tiles.forEach((tile, key) => surface.tiles.set(key, tile));
        }
    }
    let out = false;
    for (let left = Number(first); left > 0; left--) {
        const [x, y, kind, length] = line().split(',').map((word, i) => (packed && i === 2 ? word : Number(word)));
        need(Number.isInteger(x) && Number.isInteger(y));
        let [w, h] = [wide, high];
        if (!packed) {
            [w, h] = [kind as number, length as number];
            need([w, h].every(n => Number.isInteger(n) && n > 0 && n <= 1024));
        }
        const count = w * h;
        let raw: Uint8Array;
        if (!packed) {
            raw = file.slice(at, at + (count * size));
            at += count * size;
        } else {
            const n = length as number;
            need(kind === 'LZF' && n > 0 && at + n <= file.length);
            raw = file.slice(at + 1, at + n);
            if (file[at]) {
                const planes = new Uint8Array(count * size);
                lzf(raw, planes);
                raw = new Uint8Array(count * size);
                for (let plane = 0, from = 0; plane < size; plane++) {
                    for (let o = plane; o < raw.length; o += size) {
                        raw[o] = planes[from++];
                    }
                }
            }
            at += n;
        }
        need(raw.length === count * size);
        const view = new DataView(raw.buffer);
        const pixels = new Uint8ClampedArray(count * 4);
        for (let i = 0; i < count; i++) {
            space.pixel(view, i * size, pixels, i * 4);
        }
        const box = {x: (x as number) + dx, y: (y as number) + dy, width: w, height: h};
        if (ground[3]) {
            // 底色不透明时，瓦片里透明的地方也要写进去。
            edit.write(box, pixels);
        } else {
            out = place(edit, box, pixels) || out;
        }
    }
    edit.commit();
    return out;
};

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** 滤镜图层里有对应调整的那几种；别的是 null。 */
const adjustOf = (name: string, params: Map<string, string>): Adjust | null => {
    const n = (key: string, fallback: number): number => {
        const value = Number(params.get(key) ?? fallback);
        return Number.isFinite(value) ? value : fallback;
    };
    switch (name) {
    case 'invert':
        return {type: 'invert'};
    case 'posterize':
        return {type: 'posterize', levels: clamp(Math.round(n('steps', 16)), 2, 256)};
    case 'threshold':
        return {type: 'threshold', at: clamp(Math.round(n('threshold', 128)), 0, 255)};
    case 'levels':
        return {
            type: 'levels', black: clamp(n('blackvalue', 0), 0, 255), white: clamp(n('whitevalue', 255), 0, 255),
            gamma: clamp(n('gammavalue', 1), 0.1, 10), low: clamp(n('outblackvalue', 0), 0, 255), high: clamp(n('outwhitevalue', 255), 0, 255)
        };
    case 'hsvadjustment':
        return params.get('colorize') === 'true' || n('type', 1) > 1 ? null : {
            type: 'tone', hue: clamp(n('h', 0), -180, 180), saturation: clamp(n('s', 0), -100, 100), lightness: clamp(n('v', 0), -100, 100), contrast: 0
        };
    default:
        return null;
    }
};

/** 动画图层：每个关键帧一份像素，从 time 那一帧起用。 */
type Keys = {time: number; surface: Surface}[];

export const read: Read = async bytes => {
    const zip = await openZip(bytes);
    const intake = new Intake();
    let [skipped, vectors, hidden, cropped, masks, opened, count] = [0, 0, 0, 0, 0, 0, 0];
    let [rough, moving, foreign] = [false, false, false];
    let active = '';
    const manifest = zip.file('maindoc.xml');
    need(manifest);
    const image = parseXml(await unzip(manifest, 16 * 1024 * 1024)).children.find(tag => tag.name === 'IMAGE');
    need(image);
    const [width, height] = [whole(image, 'width'), whole(image, 'height')];
    checkCanvas(width, height);
    const part = (tag: Tag | undefined, name: string): Tag | undefined => tag?.children.find(child => child.name.toLowerCase() === name);

    const files = new Map(Object.values(zip.files).filter(file => !file.dir)
        .map(file => [file.name.slice(file.name.lastIndexOf('/layers/') + 8), file]));
    const load = async (name: string): Promise<Uint8Array | null> => {
        const file = files.get(name);
        return file ? unzip(file, MAX_FILE) : null;
    };
    const pixels = async (name: string, space: Space, x: number, y: number, required = true): Promise<Surface> => {
        const surface = new Surface(width, height);
        await intake.guard(async () => {
            const file = await load(name);
            need(file || !required);
            if (file) {
                const out = layTiles(file, await load(`${name}.defaultpixel`), space, surface, x, y);
                cropped += out && space !== COVER ? 1 : 0;
            }
        });
        await intake.settle(surface);
        return surface;
    };
    const coverOf = async (tag: Tag, name: string): Promise<Surface | null> => {
        const file = [`${name}.pixelselection`, `${name}.selection`].find(one => files.has(one));
        const before = intake.broken;
        const mask = file && inverted(await pixels(file, COVER, whole(tag, 'x'), whole(tag, 'y')));
        // 读坏的蒙版宁可不要，不然整层都遮没了。
        if (intake.broken > before) {
            return null;
        }
        return mask && mask.tiles.size ? mask : null;
    };

    const keys = new Map<string, Keys>();
    const sources = new Map<string, PaintLayer>();
    const clones: {id: string; from: string; x: number; y: number}[] = [];

    const keysOf = async (tag: Tag, space: Space): Promise<Keys | null> => {
        const file = await load(tag.attrs.get('keyframes') ?? '');
        if (!file) {
            return null;
        }
        const channels = parseXml(file).children;
        moving ||= channels.some(channel => channel.attrs.get('name') !== 'content' && channel.children.length > 1);
        const found = channels.find(channel => channel.attrs.get('name') === 'content')?.children ?? [];
        const out: Keys = [];
        for (const key of found.slice(0, MAX_FRAMES)) {
            const offset = part(key, 'offset');
            out.push({
                time: whole(key, 'time'),
                surface: await pixels(key.attrs.get('frame') ?? '', space, offset ? whole(offset, 'x') : 0, offset ? whole(offset, 'y') : 0)
            });
        }
        return out.length ? out.sort((a, b) => a.time - b.time) : null;
    };

    const walk = async (tags: readonly Tag[], depth: number): Promise<Layer[]> => {
        const layers: Layer[] = [];
        for (const tag of tags) {
            intake.enter(depth);
            const get = (name: string): string => tag.attrs.get(name) ?? '';
            const kind = get('nodetype') || get('layertype');
            const file = get('filename');
            const [x, y] = [whole(tag, 'x'), whole(tag, 'y')];
            const op = get('compositeop');
            // 这几种是拿这一层去挖下面的，照正常画会把画面盖住。
            const hole = ['erase', 'destination-in', 'destination-atop', 'clear'].includes(op);
            const blend = FROM_KRITA.get(op || 'normal');
            hidden += hole ? 1 : 0;
            intake.blend += blend || hole ? 0 : 1;
            const base = {
                id: newLayerId(), name: cleanName(get('name'), ++count), visible: get('visible') !== '0' && !hole, locked: get('locked') === '1',
                opacity: clamp(whole(tag, 'opacity', 255) / 255, 0, 1), blend: blend ?? 'normal' as const,
                // 「继承透明度」存成关掉的 alpha 通道。
                clip: /^1+0$/.test(get('channelflags'))
            };
            let layer: Layer | null = null;
            if (kind === 'grouplayer') {
                const children = await walk(part(tag, 'layers')?.children ?? [], depth + 1);
                const group: GroupLayer = {...base, kind: 'group', children};
                const masked = Boolean(part(tag, 'masks')?.children.length);
                const loose = get('passthrough') === '1' ? unwrapped(group, masked, intake) : null;
                if (loose) {
                    opened++;
                    layers.push(...loose);
                    continue;
                }
                layer = get('passthrough') === '1' ? passing(group, intake) : group;
            } else if (kind === 'paintlayer') {
                const profile = get('profile') || (image.attrs.get('profile') ?? '');
                const space = spaceOf(get('colorspacename'), profile);
                if (space) {
                    rough ||= space.rough;
                    foreign ||= !space.rough && Boolean(profile) && !/srgb|gray/i.test(profile);
                    const frames = await keysOf(tag, space);
                    layer = paintLayer(base.name, frames?.[0].surface ?? await pixels(file, space, x, y),
                        {...base, keepAlpha: /^1+0$/.test(get('channellockflags'))});
                    if (frames) {
                        keys.set(layer.id, frames);
                    }
                }
            } else if (kind === 'clonelayer') {
                layer = paintLayer(base.name, new Surface(width, height), base);
                clones.push({id: base.id, from: get('clonefromuuid'), x, y});
            } else if (kind === 'adjustmentlayer' || (kind === 'generatorlayer' && get('generatorname') === 'color')) {
                const config = await load(`${file}.filterconfig`);
                const params = config ? parseXml(config).children : [];
                const mask = await coverOf(tag, file);
                if (kind === 'adjustmentlayer') {
                    const adjust = adjustOf(get('filtername'), new Map(params.map(one => [one.attrs.get('name') ?? '', one.text.trim()])));
                    layer = adjust && ({...base, kind: 'adjust', adjust} as AdjustLayer);
                } else {
                    const text = params.find(one => one.attrs.get('name') === 'color')?.text ?? '';
                    const rgb = text && /<!DOCTYPE|<color/i.test(text) ? part(parseXml(new TextEncoder().encode(text)), 'rgb') : undefined;
                    layer = rgb ? paintLayer(base.name, solidSurface(width, height,
                        [...['r', 'g', 'b'].map(c => clamp(Number(rgb.attrs.get(c)) || 0, 0, 1) * 255), 255] as [number, number, number, number]), base) : null;
                }
                layer = layer && mask ? {...layer, mask} : layer;
            }
            masks += get('hasmask') === '1' ? 1 : 0;
            if (!layer) {
                skipped += kind === 'shapelayer' ? 0 : 1;
                vectors += kind === 'shapelayer' ? 1 : 0;
                continue;
            }
            for (const mask of part(tag, 'masks')?.children ?? []) {
                const type = mask.attrs.get('nodetype') ?? '';
                if (type === 'transparencymask' && files.has(`${mask.attrs.get('filename')}.pixelselection`)) {
                    const hide = await coverOf(mask, mask.attrs.get('filename') as string);
                    const off = mask.attrs.get('visible') === '0';
                    // 关着的蒙版只有在它是唯一一张时才留得住。
                    if (hide && !(off && layer.mask)) {
                        layer = {...layer, mask: layer.mask && !layer.maskOff ? covered(layer.mask, hide) : hide, maskOff: off};
                    }
                } else if (type !== 'selectionmask' && mask.attrs.get('visible') !== '0') {
                    masks++;
                }
            }
            if (layer.kind === 'paint') {
                sources.set(get('uuid'), layer);
            }
            active = get('selected') === 'true' ? layer.id : active;
            layers.push(layer);
        }
        return inherited(layers);
    };
    const tree = await walk(part(image, 'layers')?.children ?? [], 0);
    const nothing = !sources.size && skipped + vectors > 0;
    skipped += clones.filter(clone => !sources.has(clone.from)).length;

    /** 某一刻的样子。每一帧的图层都是自己的，像素块共用。 */
    const shifted = (surface: Surface, x: number, y: number): Surface => {
        const box = x || y ? surface.bounds() : null;
        if (!box) {
            return surface;
        }
        const edit = new SurfaceEdit(new Surface(width, height));
        place(edit, {...box, x: box.x + x, y: box.y + y}, surface.read(box));
        return edit.surface;
    };
    const surfaceAt = (layer: PaintLayer, time: number): Surface => {
        const own = keys.get(layer.id);
        const clone = clones.find(one => one.id === layer.id);
        const from = clone && sources.get(clone.from);
        return own ? own.filter(key => key.time <= time).pop()?.surface ?? new Surface(width, height) :
            from && !clones.some(one => one.id === from.id) ? shifted(surfaceAt(from, time), clone.x, clone.y) : layer.surface;
    };
    let chosen = '';
    const at = (layers: readonly Layer[], time: number): Layer[] => layers.map(layer => {
        const made = layer.kind === 'group' ? {...copyLayer({...layer, children: []}), children: at(layer.children, time)} as GroupLayer :
            copyLayer(layer.kind === 'paint' ? {...layer, surface: surfaceAt(layer, time)} : layer);
        chosen = layer.id === active ? made.id : chosen;
        return made;
    });
    const docAt = (time: number): ReturnType<typeof docFrom> => {
        chosen = '';
        const doc = docFrom(width, height, at(tree, time));
        return chosen ? {...doc, active: chosen} : doc;
    };

    const film = part(image, 'animation');
    const [rate, range, now] = [part(film, 'framerate'), part(film, 'range'), part(film, 'currenttime')];
    const fps = clamp(rate ? whole(rate, 'value', 24) : 24, 1, 1000);
    const [start, end] = range ? [whole(range, 'from'), whole(range, 'to')] : [0, 0];
    const times = [start, ...[...new Set([...keys.values()].flat().map(key => key.time))].filter(time => time > start && time <= end)
        .sort((a, b) => a - b)];
    const animated = keys.size > 0 && times.length > 1;
    const cut = times.length > MAX_FRAMES;
    const kept = animated ? times.slice(0, MAX_FRAMES) : [now ? whole(now, 'value') : start];
    const ticks = kept.map((time, i) => (kept[i + 1] ?? end + 1) - time);

    const lost = [
        ...intake.lost(), ...(hidden ? [t('{n} 个图层的混合模式不支持，已隐藏', {n: hidden})] : []),
        ...(masks ? [t('{n} 个滤镜、变形或上色蒙版没有读入', {n: masks})] : []),
        ...(cropped ? [t('{n} 个图层超出画布的部分已裁掉', {n: cropped})] : []),
        ...(opened ? [t('{n} 个图层组已拆开，里面的调整图层才能作用到下面', {n: opened})] : []),
        ...(rough ? [t('颜色已换算成 8 位 sRGB，可能略有差别')] : []),
        ...(foreign ? [t('文件的色彩配置不是 sRGB，颜色可能有差别')] : []),
        ...(moving ? [t('图层不透明度和变形的动画没有读入')] : []),
        ...(cut ? [t('动画只读入了前 {n} 帧', {n: MAX_FRAMES})] : [])
    ];
    const merged = nothing ? zip.file('mergedimage.png') : null;
    if (merged) {
        // 一层像素都没有（全是矢量之类）：至少把画面拿进来。
        const picture = await decodePng(await unzip(merged, MAX_FILE)).catch(e => {
            if (e instanceof Bad) {
                return null;
            }
            throw e;
        });
        if (picture?.width === width && picture.height === height) {
            const layer = paintLayer(t('图层 {n}', {n: 1}), Surface.from(picture.data, width, height));
            return {frames: [docFrom(width, height, [layer])], durations: [], clips: [], lost: [t('图层的类型不支持，只读入了合并后的图像')]};
        }
    }
    return {
        frames: kept.map(docAt), durations: animated ? ticks.map(n => n * 1000 / fps) : [],
        clips: animated ? [{name: t('动画'), fps, loop: 'loop', frames: ticks.map((d, src) => ({src, d}))}] : [],
        lost: [...lost, ...(vectors ? [t('{n} 个矢量图层没有读入，可先在 Krita 中转为颜料图层', {n: vectors})] : []),
            ...(skipped ? [t('{n} 个图层的类型不支持，没有读入', {n: skipped})] : [])]
    };
};
