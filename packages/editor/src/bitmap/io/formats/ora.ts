import JSZip from 'jszip';
import {Blend} from '../../model/blend';
import {GroupLayer, Layer, PaintLayer, flattenDoc, newLayerId, paintLayer} from '../../model/doc';
import {Surface, SurfaceEdit} from '../../model/surface';
import {Loss, simplify, singleDoc} from './bake';
import {FROM_KRITA, TO_KRITA} from './kritaBlend';
import {inherited, inverted, place} from './place';
import {decodePng, encodePng, shrink} from './png';
import {Read, Write} from './types';
import {Intake, checkCanvas, cleanName, docFrom, need, openZip, passBlend, unzip} from './unpack';
import {Tag, parseXml, quoted, whole} from './xml';
import {t} from '@/i18n/core';

/**
 * OpenRaster：一个 zip，stack.xml 是图层树，每层一张 PNG。Krita、MyPaint、GIMP 都认。
 * 规格 https://www.openraster.org 。
 *
 * 规格里没有蒙版和剪贴。组的蒙版写成组里最上面一层「svg:dst-in」，效果一样，也读得回来；剪贴写成 svg:src-atop，
 * 它认的是同一个 stack 里下面所有的层，所以连着被剪贴的那层单独包一个 stack（clip-group 是我们自己的记号，读回时拆掉）。
 */

const SVG: Partial<Record<Blend, string>> = {
    normal: 'src-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten',
    dodge: 'color-dodge', burn: 'color-burn', hard: 'hard-light', soft: 'soft-light', difference: 'difference',
    colour: 'color', luminosity: 'luminosity', hue: 'hue', saturation: 'saturation', add: 'plus'
};
const FROM_SVG = new Map(Object.entries(SVG).map(([blend, op]) => [`svg:${op}`, blend as Blend]));

const MAX_FILE = 1024 * 1024 * 1024;

export const read: Read = async bytes => {
    const zip = await openZip(bytes);
    const intake = new Intake();
    let [skipped, hidden, cropped, count] = [0, 0, 0, 0];
    let active = '';
    const manifest = zip.file('stack.xml');
    need(manifest);
    const image = parseXml(await unzip(manifest, 16 * 1024 * 1024));
    const stack = image.children.find(tag => tag.name === 'stack');
    const [width, height] = [whole(image, 'w'), whole(image, 'h')];
    need(image.name === 'image' && stack);
    checkCanvas(width, height);

    const pixels = async (tag: Tag): Promise<Surface> => {
        const surface = new Surface(width, height);
        await intake.guard(async () => {
            const file = zip.file(tag.attrs.get('src') ?? '');
            need(file);
            const {data, ...size} = await decodePng(await unzip(file, MAX_FILE));
            const edit = new SurfaceEdit(surface);
            cropped += place(edit, {x: whole(tag, 'x'), y: whole(tag, 'y'), ...size}, data) ? 1 : 0;
            edit.commit();
        });
        await intake.settle(surface);
        return surface;
    };

    const walk = async (tags: readonly Tag[], depth: number, group: boolean): Promise<{layers: Layer[]; mask?: Surface; maskOff?: boolean}> => {
        const layers: Layer[] = [];
        const settled = new Set<string>();
        let mask: {mask?: Surface; maskOff?: boolean} = {};
        for (const tag of tags) {
            const op = tag.attrs.get('composite-op') || 'svg:src-over';
            const visible = tag.attrs.get('visibility') !== 'hidden';
            if (tag.name === 'stack' && tag.attrs.get('clip-group') === 'true') {
                const inside = (await walk(tag.children, depth, false)).layers;
                inside.forEach(layer => settled.add(layer.id));
                layers.push(...inside);
                continue;
            }
            if (tag.name !== 'stack' && (tag.name !== 'layer' || /\.svg$/i.test(tag.attrs.get('src') ?? ''))) {
                skipped++;
                continue;
            }
            intake.enter(depth);
            const hole = op === 'svg:dst-in' || op === 'svg:dst-out';
            // 组里最上面一层挖空下面的，就是组的蒙版；别处的没有对应，留着但藏起来，不然会盖住画面。
            if (hole && tag.name === 'layer' && group && !layers.length && !mask.mask) {
                const shape = await pixels(tag);
                mask = {mask: op === 'svg:dst-in' ? inverted(shape) : shape, ...(visible ? {} : {maskOff: true})};
                continue;
            }
            hidden += hole ? 1 : 0;
            const clip = op === 'svg:src-atop' || tag.attrs.get('alpha-preserve') === 'true';
            const blend = op === 'svg:src-atop' ? 'normal' : FROM_SVG.get(op) ?? FROM_KRITA.get(op.replace(/^krita:/, ''));
            intake.blend += blend || hole ? 0 : 1;
            const strength = Number(tag.attrs.get('opacity') ?? 1);
            const base = {
                name: cleanName(tag.attrs.get('name') ?? '', ++count), visible: visible && !hole, clip, blend: blend ?? 'normal',
                locked: tag.attrs.get('edit-locked') === 'true', opacity: Number.isFinite(strength) ? Math.min(1, Math.max(0, strength)) : 1
            };
            if (tag.name === 'stack') {
                const {layers: children, ...hide} = await walk(tag.children, depth + 1, true);
                layers.push({
                    ...base, id: newLayerId(), kind: 'group', children, ...hide,
                    ...(tag.attrs.get('isolation') === 'auto' ? {blend: passBlend(children, intake)} : {})
                });
                continue;
            }
            const layer = paintLayer(base.name, await pixels(tag), base);
            active = tag.attrs.get('selected') === 'true' ? layer.id : active;
            layers.push(layer);
        }
        return {layers: inherited(layers, settled), ...mask};
    };
    const doc = docFrom(width, height, (await walk(stack.children, 0, false)).layers);
    return {
        frames: [active ? {...doc, active} : doc], durations: [], clips: [],
        lost: [
            ...intake.lost(), ...(hidden ? [t('{n} 个图层的混合模式不支持，已隐藏', {n: hidden})] : []),
            ...(skipped ? [t('{n} 个图层的类型不支持，没有读入', {n: skipped})] : []),
            ...(cropped ? [t('{n} 个图层超出画布的部分已裁掉', {n: cropped})] : [])
        ]
    };
};

const EMPTY = {width: 1, height: 1, data: new Uint8ClampedArray(4)};

export const write: Write = async drawing => {
    const loss = new Loss();
    const doc = singleDoc(drawing, loss);
    const {width, height} = doc;
    const zip = new JSZip();
    // 规格要求 mimetype 是第一个文件、不压缩，别的软件靠它认格式。PNG 自己压过，也不用再压。
    const put = (name: string, data: Uint8Array | string): void => {
        zip.file(name, data, {compression: name === 'stack.xml' ? 'DEFLATE' : 'STORE', createFolders: false});
    };
    put('mimetype', 'image/openraster');
    let files = 0;
    let foreign = 0;
    const picture = async (surface: Surface): Promise<string> => {
        const box = surface.bounds();
        const src = `data/layer${String(files++).padStart(3, '0')}.png`;
        put(src, await encodePng(box ? {width: box.width, height: box.height, data: surface.read(box)} : EMPTY));
        return `src="${src}" x="${box?.x ?? 0}" y="${box?.y ?? 0}"`;
    };
    const opOf = (layer: Layer): string => (SVG[layer.blend] ? `svg:${SVG[layer.blend]}` : `krita:${TO_KRITA[layer.blend]}`);
    const common = (layer: Layer): string => {
        // 剪贴加混合模式规格里写不出来，照 Krita 的写法。
        const mixed = layer.clip && layer.blend !== 'normal';
        foreign += mixed || !SVG[layer.blend] ? 1 : 0;
        return `name="${quoted(layer.name)}" opacity="${Number(layer.opacity.toFixed(4))}" visibility="${layer.visible ? 'visible' : 'hidden'}" ` +
            `composite-op="${layer.clip && !mixed ? 'svg:src-atop' : opOf(layer)}"${mixed ? ' alpha-preserve="true"' : ''}` +
            `${layer.locked ? ' edit-locked="true"' : ''}`;
    };
    const one = async (layer: PaintLayer | GroupLayer): Promise<string> => {
        if (layer.kind === 'paint') {
            return `<layer ${common(layer)} ${await picture(layer.surface)}/>`;
        }
        let hole = '';
        if (layer.mask) {
            hole = `<layer name="${quoted(t('蒙版', {_: '位图'}))}" composite-op="svg:dst-in" visibility="${layer.maskOff ? 'hidden' : 'visible'}" ` +
                `${await picture(inverted(layer.mask))}/>`;
        }
        return `<stack ${common(layer)} isolation="isolate">${hole}${await each(layer.children as (PaintLayer | GroupLayer)[])}</stack>`;
    };
    const each = async (layers: readonly (PaintLayer | GroupLayer)[]): Promise<string> => {
        let out = '';
        for (let i = 0; i < layers.length; i++) {
            const last = layers.findIndex((layer, n) => n >= i && !layer.clip);
            if (last <= i) {
                out += await one(layers[i]);
                continue;
            }
            const base = layers[last];
            let inside = '';
            for (; i < last; i++) {
                inside += await one(layers[i]);
            }
            out += `<stack name="${quoted(base.name)}" visibility="${base.visible ? 'visible' : 'hidden'}" composite-op="${opOf(base)}" ` +
                `isolation="isolate" clip-group="true">${inside}${await one(base)}</stack>`;
        }
        return out;
    };
    const body = await each(await simplify(doc.layers, doc, loss, {clip: true, groupMask: true}));
    put('stack.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.6" w="${width}" h="${height}" xres="72" yres="72"><stack>${body}</stack></image>\n`);
    const merged = {width, height, data: flattenDoc(doc)};
    put('mergedimage.png', await encodePng(merged));
    put('Thumbnails/thumbnail.png', await encodePng(shrink(merged, 256)));
    return {
        bytes: await zip.generateAsync({type: 'uint8array'}),
        lost: [...loss.lines(), ...(foreign ? [t('{n} 个图层的混合模式只有 Krita 能识别', {n: foreign})] : [])]
    };
};
