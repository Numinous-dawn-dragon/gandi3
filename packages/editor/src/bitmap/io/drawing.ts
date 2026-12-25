import {BitmapDoc} from '../model/doc';
import {reframe, limitOf} from '../model/extent';
import {BitmapSession} from '../ui/session';
import {Costume, RESOLUTION, costumeFrom, openCostume} from './costume';
import {bitmapOf} from './convert';
import {isDrawingFile, readDrawing, writeDrawing} from './formats';
import type {ClipPlan} from '@/animation/importers';
import {t} from '@/i18n/core';
import {allowTakeOut} from '@/client/sourcePolicy';
import {askChoice} from '@/ui/askChoice';
import {toast} from '@/ui/toast';
import {displayName} from '@/vm/displayName';
import {engine} from '@/vm/engine';

/** 别的绘画软件的文件：变成造型，或者把造型存成那种文件。 */

const baseOf = (name: string): string => name.replace(/\.[^.]+$/, '');

/** 没能原样带过来的说一声，好几句合成一条。 */
export const tellLost = (lost: readonly string[]): void => {
    if (lost.length) {
        toast.info(lost.slice(0, 4).join('；') + (lost.length > 4 ? '……' : ''), {life: 9000});
    }
};

/** 手机、平板上的画动辄四五千像素，舞台用不着那么大：问一句。返回要缩到几倍。 */
const askScale = async (doc: BitmapDoc): Promise<number> => {
    const {width, height, pixel} = doc;
    const long = Math.max(width, height);
    const limit = limitOf(doc);
    const [w, h] = [engine.stageWidth * RESOLUTION, engine.stageHeight * RESOLUTION];
    const fit = Math.min(1, w / width, h / height);
    if (pixel || long <= Math.max(w, h) * 1.5) {
        return Math.min(1, limit / long);
    }
    const size = (k: number): string => `${Math.max(1, Math.round(width * k))} × ${Math.max(1, Math.round(height * k))}`;
    const most = Math.min(1, limit / long);
    const key = await askChoice(t('这张画比舞台大'), `${width} × ${height}`, [
        {key: 'stage', label: t('缩到舞台大小'), detail: size(fit), primary: true},
        {key: 'keep', label: most < 1 ? t('保留到最大尺寸') : t('保留原尺寸'), detail: size(most)}
    ], 'stage');
    return key === 'keep' ? most : fit;
};

/** 像素画按舞台挑一格放多大；边长几百格以上的多半是普通的画，按普通位图打开。 */
const sized = (doc: BitmapDoc): BitmapDoc => {
    const long = Math.max(doc.width, doc.height);
    if (!doc.pixel) {
        return doc;
    }
    if (long > 512) {
        return {...doc, pixel: false, cell: 1, palette: []};
    }
    const room = Math.min(engine.stageWidth * RESOLUTION / doc.width, engine.stageHeight * RESOLUTION / doc.height);
    return {...doc, cell: Math.max(1, Math.min(doc.cell, Math.floor(room)))};
};

/** 一个文件变成一张或一串造型。动画的每帧一张，标签和时长写成片段。 */
export const drawingCostumes = async (file: File): Promise<{costumes: Costume[]; clips: ClipPlan[]}> => {
    const {clips, lost, ...read} = await readDrawing(file);
    const frames = read.frames.map(sized);
    const scale = await askScale(frames[0]);
    const costumes: Costume[] = [];
    for (const [i, frame] of frames.entries()) {
        const session = new BitmapSession(frame);
        if (scale < 1) {
            session.resizeImage(Math.max(1, Math.round(frame.width * scale)), Math.max(1, Math.round(frame.height * scale)), 'smooth');
        }
        session.settle();
        costumes.push(costumeFrom(session.state.doc, session.canvas, frames.length > 1 ? `${baseOf(file.name)}${i + 1}` : baseOf(file.name)));
        // 一张大画编码要几百毫秒，帧多时中间让一让。
        // eslint-disable-next-line no-await-in-loop
        await new Promise(done => {
            window.setTimeout(done);
        });
    }
    tellLost(lost);
    return {costumes, clips: frames.length > 1 ? clips : []};
};

export {isDrawingFile};

export type SaveAs = 'psd' | 'ora' | 'aseprite';

const save = (bytes: Uint8Array, name: string): void => {
    const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
};

/** 几张造型按旋转中心对齐，铺到一样大的画布上，图层都在。 */
const aligned = (docs: readonly BitmapDoc[]): BitmapDoc[] => {
    const cell = Math.min(...docs.map(doc => doc.cell));
    const same = docs.map(doc => {
        if (doc.cell === cell) {
            return doc;
        }
        const k = doc.cell / cell;
        const session = new BitmapSession(doc);
        session.resizeImage(Math.round(doc.width * k), Math.round(doc.height * k), doc.pixel ? 'nearest' : 'smooth');
        return {...session.state.doc, cell};
    });
    const edges = same.map(({width, height, centre}) => [Math.round(centre.x), Math.round(centre.y), width, height]);
    const left = Math.max(...edges.map(e => e[0]));
    const top = Math.max(...edges.map(e => e[1]));
    const width = left + Math.max(...edges.map(e => e[2] - e[0]));
    const height = top + Math.max(...edges.map(e => e[3] - e[1]));
    if (width > 8192 || height > 8192) {
        throw new Error(t('画面太大，无法导出'));
    }
    return same.map((doc, i) => (left === edges[i][0] && top === edges[i][1] && doc.width === width && doc.height === height ? doc :
        reframe(doc, left - edges[i][0], top - edges[i][1], width, height)));
};

const docOf = async (costume: Costume): Promise<BitmapDoc> => openCostume(costume.dataFormat === 'svg' ? await bitmapOf(costume) : costume);

/** 大画要编码一两秒，这期间界面不动：先说一声，等它画出来再开始。 */
const working = async (): Promise<void> => {
    toast.info(t('正在导出…'), {life: 1500});
    await new Promise(done => {
        window.setTimeout(done, 60);
    });
};

/** 正开着的这张画存成文件。 */
export const saveDoc = async (doc: BitmapDoc, name: string, as: SaveAs): Promise<void> => {
    if (allowTakeOut()) {
        await working();
        const {bytes, lost} = await writeDrawing(as, {frames: [doc], durations: [], clips: []});
        save(bytes, `${displayName(name)}.${as}`);
        tellLost(lost);
    }
};

/** 造型条上的一串造型存成带图层的动画文件。durations 是每帧多少毫秒。 */
export const saveAnimation = async (costumes: readonly Costume[], durations: number[], name: string, clips: ClipPlan[]): Promise<void> => {
    if (!allowTakeOut()) {
        return;
    }
    await working();
    const docs: BitmapDoc[] = [];
    for (const costume of costumes) {
        // eslint-disable-next-line no-await-in-loop
        docs.push(await docOf(costume));
    }
    const {bytes, lost} = await writeDrawing('aseprite', {frames: aligned(docs), durations, clips});
    save(bytes, `${name}.aseprite`);
    tellLost(lost);
};
