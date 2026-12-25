import {Blend} from '../../model/blend';
import {paletteFrom, parseHex} from '../../model/colour';
import {BitmapDoc, GroupLayer, Layer, PaintLayer, flattenDoc, newLayerId, paintLayer} from '../../model/doc';
import {Box, Surface, SurfaceEdit} from '../../model/surface';
import {Loss, simplify} from './bake';
import {Read, Write} from './types';
import {Intake, checkCanvas, cleanName, copyLayer, passBlend, paste} from './unpack';
import {AseCel, AseFile, parseAseFile} from '@/animation/aseFile';
import type {AseTag, ClipPlan} from '@/animation/importers';
import {t} from '@/i18n/core';

/**
 * Aseprite 工程。读在 animation/aseFile.ts，这里换成文档；写按公开的格式说明：
 * https://github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md
 */

const BLENDS: Blend[] = ['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'dodge', 'burn', 'hard', 'soft', 'difference',
    'exclusion', 'hue', 'saturation', 'colour', 'luminosity', 'add', 'subtract', 'divide'];
/** 没有的那几种换成最像的。 */
const NEAR: Partial<Record<Blend, Blend>> = {
    dissolve: 'normal', linearBurn: 'burn', darker: 'darken', lighter: 'lighten', vivid: 'hard', linear: 'hard', pin: 'hard', hardMix: 'hard'
};
/** 一格放大几像素，和新建的像素画一样。 */
const CELL = 8;

/** 标签 → 片段，规则和动画那边导入 Aseprite 时一样；那个文件要浏览器和作品才能加载，这里不能引。 */
const clipOf = (tag: AseTag, durations: readonly number[]): ClipPlan | null => {
    const last = durations.length - 1;
    const [from, to] = [Math.min(tag.from, tag.to, last), Math.min(Math.max(tag.from, tag.to), last)];
    const order = Array.from({length: to - from + 1}, (_, i) => from + i);
    if (tag.direction === 'reverse' || tag.direction === 'pingpong_reverse') {
        order.reverse();
    }
    const fps = Math.min(60, Math.max(1, Math.round(100000 / Math.min(...order.map(i => durations[i]))) / 100));
    return {
        name: tag.name || t('动画'), fps, loop: tag.direction.startsWith('pingpong') ? 'pingpong' : tag.repeat === 1 ? 'hold' : 'loop',
        frames: order.map(src => ({src, d: Math.max(0.5, Math.round(durations[src] * fps / 500) / 2)}))
    };
};

export const read: Read = async bytes => {
    const ase = await parseAseFile(bytes);
    const {width, height} = ase;
    checkCanvas(width, height);
    const intake = new Intake();
    // 链接的帧是同一个 cel 对象：像素只放一次，各帧共用块。
    const made = new Map<AseCel, Surface>();
    const surfaceOf = async (cel: AseCel | undefined): Promise<Surface> => {
        const surface = (cel && made.get(cel)) ?? new Surface(width, height);
        if (cel && !made.has(cel)) {
            const edit = new SurfaceEdit(surface);
            paste(edit, {x: cel.x, y: cel.y, width: cel.w, height: cel.h}, cel.rgba);
            edit.commit();
            made.set(cel, surface);
            await intake.settle(surface);
        }
        return surface;
    };
    ase.layers.forEach(layer => intake.enter(layer.level));
    const frames: BitmapDoc[] = [];
    for (const {cels} of ase.frames) {
        const byLayer = new Map(cels.map(cel => [cel.layer, cel]));
        /** 从第几个起、这一级的图层，文件里从下往上。 */
        const level = async (from: number, depth: number): Promise<Layer[]> => {
            const out: {layer: Layer; order: number; z: number}[] = [];
            for (let i = from; i < ase.layers.length && ase.layers[i].level >= depth; i++) {
                const {name, level: own, group, shown, strength, locked, blend} = ase.layers[i];
                if (own !== depth) {
                    continue;
                }
                const cel = byLayer.get(i);
                const base = {
                    name: cleanName(name, i + 1), visible: shown, locked, opacity: strength * (cel?.opacity ?? 1), blend: BLENDS[blend] ?? 'normal'
                };
                let layer: Layer;
                if (group) {
                    const children = await level(i + 1, depth + 1);
                    layer = {
                        ...base, id: newLayerId(), kind: 'group', clip: false, children, ...(ase.isolated ? {} : {blend: passBlend(children, intake)})
                    };
                } else {
                    layer = copyLayer(paintLayer(base.name, await surfaceOf(cel), base));
                }
                out.push({layer, order: i + (cel?.z ?? 0), z: cel?.z ?? 0});
            }
            return out.sort((a, b) => a.order - b.order || a.z - b.z).map(one => one.layer).reverse();
        };
        const layers = await level(0, 0);
        const list = layers.length ? layers : [paintLayer(t('图层 {n}', {n: 1}), new Surface(width, height))];
        const firstPaint = (from: readonly Layer[]): Layer | undefined =>
            from.map(layer => (layer.kind === 'group' ? firstPaint(layer.children) : layer)).find(Boolean);
        frames.push({
            width, height, pixel: true, cell: CELL, layers: list, active: (firstPaint(list) ?? list[0]).id, palette: [],
            centre: {x: width / 2, y: height / 2}, ...(ase.indexed ? {indexed: true} : {})
        });
    }
    const palette = ase.palette.length ? ase.palette : paletteFrom(flattenDoc(frames[0]), 64);
    const durations = ase.frames.map(frame => frame.duration);
    const tags = ase.tags.length ? ase.tags : [{name: '', from: 0, to: frames.length - 1, direction: 'forward', repeat: 0}];
    return {
        frames: frames.map(doc => ({...doc, palette})), durations: frames.length > 1 ? durations : [],
        clips: frames.length > 1 ? tags.map(tag => clipOf(tag, durations)).filter((clip): clip is ClipPlan => clip !== null) : [],
        lost: [...intake.lost(), ...lostOf(ase)]
    };
};

const lostOf = ({layers}: AseFile): string[] => {
    const tiles = layers.filter(layer => layer.tiles).length;
    return tiles ? [t('{n} 个瓦片图层转成了像素', {n: tiles})] : [];
};

/* ------------------------------------------------------------------ 写 */

class Writer {
    private bytes = new Uint8Array(4096);
    size = 0;
    private room (n: number): DataView {
        if (this.size + n > this.bytes.length) {
            const wider = new Uint8Array(Math.max(this.bytes.length * 2, this.size + n));
            wider.set(this.bytes);
            this.bytes = wider;
        }
        this.size += n;
        return new DataView(this.bytes.buffer);
    }
    byte (...values: number[]): this {
        values.forEach(value => this.room(1).setUint8(this.size - 1, value));
        return this;
    }
    word (...values: number[]): this {
        values.forEach(value => this.room(2).setInt16(this.size - 2, value, true));
        return this;
    }
    dword (...values: number[]): this {
        values.forEach(value => this.room(4).setInt32(this.size - 4, value, true));
        return this;
    }
    blank (n: number): this {
        this.room(n);
        return this;
    }
    put (data: Uint8Array): this {
        this.room(data.length);
        this.bytes.set(data, this.size - data.length);
        return this;
    }
    string (text: string): this {
        const data = new TextEncoder().encode(text);
        return this.word(data.length).put(data);
    }
    done (): Uint8Array {
        return this.bytes.slice(0, this.size);
    }
}

const chunk = (type: number, body: Writer): Uint8Array => new Writer().dword(body.size + 6).word(type).put(body.done()).done();

/** 各帧的图层对到一起的一行。Aseprite 的图层是整个文件共用的，每帧只有像素和不透明度各不相同。 */
interface Row {
    group: boolean;
    name: string;
    /** 每帧里是哪个图层；那一帧没有就是空的。 */
    at: Map<number, PaintLayer | GroupLayer>;
    children: Row[];
}

/** 名字和种类一样、是第几个同名的也一样，就当成同一个图层；多出来的插在它上面那个的后面。 */
const align = (rows: Row[], layers: readonly Layer[], frame: number): void => {
    const seen = new Map<Row, true>();
    let after = -1;
    for (const layer of layers as (PaintLayer | GroupLayer)[]) {
        const group = layer.kind === 'group';
        let row = rows.find(one => one.group === group && one.name === layer.name && !seen.has(one));
        if (!row) {
            row = {group, name: layer.name, at: new Map(), children: []};
            rows.splice(after + 1, 0, row);
        }
        seen.set(row, true);
        after = rows.indexOf(row);
        row.at.set(frame, layer);
        if (layer.kind === 'group') {
            align(row.children, layer.children, frame);
        }
    }
};

const deflate = async (data: Uint8ClampedArray): Promise<Uint8Array> => new Uint8Array(await new Response(
    new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>)
).arrayBuffer());

const hashOf = (data: Uint8ClampedArray): number => {
    let hash = 0x811c9dc5;
    for (const word of new Uint32Array(data.buffer, data.byteOffset, data.length / 4)) {
        hash = Math.imul(hash ^ word, 0x01000193);
        hash ^= hash >>> 15;
    }
    return hash;
};

export const write: Write = async ({frames, durations, clips}) => {
    const [{width, height}] = frames;
    if (width > 65535 || height > 65535 || frames.length > 65535) {
        throw new Error(t('画面太大，无法导出'));
    }
    let loss = new Loss();
    const rows: Row[] = [];
    for (const [i, doc] of frames.entries()) {
        const own = new Loss();
        align(rows, await simplify(doc.layers, doc, own), i);
        // 每帧都有一份同样的图层，按最多的那帧报。
        loss = own.lines().length > loss.lines().length ? own : loss;
    }

    const head: Uint8Array[] = [chunk(0x2007, new Writer().word(1, 0).dword(0).blank(8))];
    const colours = (frames[0].palette.length ? frames[0].palette : paletteFrom(flattenDoc(frames[0]), 64)).slice(0, 256);
    if (colours.length) {
        const palette = new Writer().dword(colours.length, 0, colours.length - 1).blank(8);
        colours.forEach(colour => palette.word(0).byte(...parseHex(colour), 255));
        head.push(chunk(0x2019, palette));
    }

    const bodies: Uint8Array[][] = frames.map(() => []);
    let [index, mixed] = [0, 0];
    /** fades 是外面的组在各帧里比写进文件的那份淡多少：组的不透明度没法一帧一个，乘到里面的格子上。 */
    const lay = async (list: readonly Row[], depth: number, fades: readonly number[]): Promise<void> => {
        for (const row of [...list].reverse()) {
            const all = [...row.at.values()];
            const visible = all.some(layer => layer.visible);
            const shown = (layer: Layer): number => (layer.visible || !visible ? layer.opacity : 0);
            const opacity = Math.max(...all.map(shown));
            const {blend, locked} = all[0];
            const near = NEAR[blend] ?? blend;
            mixed += near !== blend || all.some(layer => layer.blend !== blend) ? 1 : 0;
            head.push(chunk(0x2004, new Writer()
                .word((visible ? 1 : 0) | (locked ? 0 : 2), row.group ? 1 : 0, depth, 0, 0, BLENDS.indexOf(near))
                .byte(Math.round(opacity * 255), 0, 0, 0).string(row.name)));
            const own = frames.map((_, i) => {
                const layer = row.at.get(i);
                return layer && opacity > 0 ? fades[i] * shown(layer) / opacity : fades[i];
            });
            const at = index++;
            if (row.group) {
                await lay(row.children, depth + 1, own);
                continue;
            }
            const drawn: {hash: number; box: Box; fade: number; frame: number; surface: Surface}[] = [];
            for (let i = 0; i < frames.length; i++) {
                await loss.rest();
                const layer = row.at.get(i);
                const box = layer?.kind === 'paint' ? layer.surface.bounds() : null;
                if (!box || layer?.kind !== 'paint') {
                    continue;
                }
                const data = layer.surface.read(box);
                const [hash, fade] = [hashOf(data), Math.round(own[i] * 255)];
                const cel = new Writer().word(at, box.x, box.y).byte(fade);
                const same = drawn.find(one => one.hash === hash && one.fade === fade && one.box.x === box.x && one.box.y === box.y &&
                    one.box.width === box.width && one.box.height === box.height && one.surface.read(box).every((v, p) => v === data[p]));
                if (same) {
                    cel.word(1, 0).blank(5).word(same.frame);
                } else {
                    cel.word(2, 0).blank(5).word(box.width, box.height).put(await deflate(data));
                    drawn.push({hash, box, fade, frame: i, surface: layer.surface});
                }
                bodies[i].push(chunk(0x2005, cel));
            }
        }
    };
    await lay(rows, 0, frames.map(() => 1));

    const lost: string[] = [];
    const runs = clips.map(clip => ({clip, order: clip.frames.map(frame => frame.src).filter(src => src >= 0 && src < frames.length)}))
        .filter(({order}) => order.length > 0);
    if (runs.length) {
        const tags = new Writer().word(runs.length).blank(8);
        for (const {clip, order} of runs) {
            const back = order[order.length - 1] < order[0];
            const [from, to] = [Math.min(...order), Math.max(...order)];
            const plain = (back ? [...order].reverse() : order).every((src, i) => src === from + i) && order.length === to - from + 1;
            if (!plain) {
                lost.push(t('片段「{name}」的帧不是连续的，标签盖住了中间所有帧', {name: clip.name}));
            }
            tags.word(from, to).byte((clip.loop === 'pingpong' ? 2 : 0) + (back ? 1 : 0)).word(clip.loop === 'loop' || clip.loop === 'pingpong' ? 0 : 1)
                .blank(6).byte(0, 0, 0, 0).string(clip.name);
        }
        head.push(chunk(0x2018, tags));
    }

    const out = new Writer();
    // 1 是图层不透明度有效，2 是组也有自己的混合模式和不透明度。
    out.dword(0).word(0xa5e0, frames.length, width, height, 32).dword(3).word(100).dword(0, 0).byte(0, 0, 0, 0)
        .word(colours.length).byte(1, 1).word(0, 0, 16, 16).blank(84);
    bodies.forEach((body, i) => {
        const chunks = i ? body : [...head, ...body];
        const own = clips.flatMap(({fps, frames: list}) => list.filter(frame => frame.src === i).map(frame => frame.d * 1000 / fps))[0];
        const time = Math.min(65535, Math.max(1, Math.round(durations[i] ?? own ?? 100)));
        out.dword(16 + chunks.reduce((sum, one) => sum + one.length, 0)).word(0xf1fa, Math.min(0xffff, chunks.length), time, 0).dword(chunks.length);
        chunks.forEach(one => out.put(one));
    });
    const bytes = out.done();
    new DataView(bytes.buffer).setUint32(0, bytes.length, true);
    loss.blend += mixed;
    return {bytes, lost: [...loss.lines(), ...lost]};
};
