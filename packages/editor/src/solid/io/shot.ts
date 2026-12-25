import {Part, Scene, SceneMaker, V3, boxOf} from '../model/geometry';
import {HOME, Lens, flatEye} from '../model/lens';
import {View} from '../ui/view';
import type {Picture} from './pictures';
import {t} from '@/i18n/core';

/**
 * 立体造型平时的那张图：镜头没倾斜的舞台、造型条、角色栏上看到的样子。从斜上方看过去，没有透视，
 * 一个舞台单位还是一个单位，旋转中心是造型的原点（脚下）。
 */

/** 位图造型固定是分辨率 2，见 VM 的 updateBitmapBytesById。 */
export const RESOLUTION = 2;
const MAX_SIDE = 4096;
export interface Shot {canvas: HTMLCanvasElement; centre: {x: number; y: number}}

let view: View | null = null;

export const shootSolid = (parts: Part[], pictures: Map<string, Picture>, scene: Scene = new SceneMaker().make(parts)): Shot => {
    const out = document.createElement('canvas');
    out.width = out.height = 2;
    const box = boxOf(scene.polys);
    if (!box) {
        return {canvas: out, centre: {x: 1, y: 1}};
    }
    // 先量模型在画面上占多大，再正好裁到那么大
    const probe = new Lens({...HOME, flat: true, target: [0, 0, 0]}, 2, 2);
    const [xs, ys]: [number[], number[]] = [[], []];
    for (const {v} of scene.polys) {
        for (const {p} of v) {
            const [x, y] = probe.project(p);
            xs.push((x - 1) / probe.scale);
            ys.push((y - 1) / probe.scale);
        }
    }
    const least = (list: number[]): number => list.reduce((a, b) => Math.min(a, b), Infinity);
    const most = (list: number[]): number => list.reduce((a, b) => Math.max(a, b), -Infinity);
    const [left, right, top, bottom] = [least(xs), most(xs), least(ys), most(ys)];
    const width = Math.min(MAX_SIDE, Math.max(2, Math.ceil((right - left) * RESOLUTION) + 2));
    const height = Math.min(MAX_SIDE, Math.max(2, Math.ceil((bottom - top) * RESOLUTION) + 2));
    const middle = [(left + right) / 2, (top + bottom) / 2];
    const target = probe.right.map((n, i) => (n * middle[0]) - (probe.up[i] * middle[1])) as V3;
    view ??= new View(document.createElement('canvas'));
    view.canvas.width = width;
    view.canvas.height = height;
    view.load(scene, pictures);
    view.draw(new Lens(flatEye(target, height, RESOLUTION), width, height), {ink: '#000000', accent: '#000000', dpr: 1, bare: true});
    out.width = width;
    out.height = height;
    out.getContext('2d')?.drawImage(view.canvas, 0, 0);
    return {canvas: out, centre: {x: (width / 2) - (middle[0] * RESOLUTION), y: (height / 2) - (middle[1] * RESOLUTION)}};
};

export const pngOf = ({canvas}: Shot): Uint8Array => {
    const url = canvas.toDataURL('image/png');
    const text = atob(url.slice(url.indexOf(',') + 1));
    if (!text) {
        throw new Error(t('图片编码失败，可能是画布太大'));
    }
    return Uint8Array.from(text, c => c.charCodeAt(0));
};
