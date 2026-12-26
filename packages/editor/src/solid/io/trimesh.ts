import {triangulate} from '@gandi3/render/src/stage/solid/geometry.js';
import {MAX_TRIANGLES, packMesh} from '@gandi3/render/src/stage/solid/mesh.js';
import {MeshData, V3, add, cross, dot, sub, unit} from '../model/geometry';
import {t} from '@/i18n/core';

/** 各种模型文件读出来都变成这一份：一堆三角、几种表面、几张图。坐标和立体造型一样，x 往右、y 往里、z 往上。 */

export interface ModelImage {name: string; bytes: Uint8Array; format: 'png' | 'jpg'}
/** 一种表面。picture、relief、glow 是图在 images 里的编号。 */
export interface Skin {
    name: string;
    colour: string;
    picture?: number;
    relief?: number;
    reliefScale: number;
    glow?: number;
    /** 图透明的地方要镂空（树叶、栏杆）。 */
    bare: boolean;
}
export interface Model {
    mesh: MeshData;
    skins: Array<Skin & {face: string}>;
    images: ModelImage[];
    size: V3;
    triangles: number;
    /** 模型要用、但没有一起给的文件。 */
    missing: string[];
}

/** 一个角。n 是 null 就按面的朝向，成硬边。u 往右，v 往下。 */
export interface Corner {p: V3; n: V3 | null; u: number; v: number}

/** 存进作品时最多这么多种，见渲染器 stage/solid/data.js。 */
const MAX_SKINS = 64;

export class TriMesh {
    private readonly at: number[] = [];
    private readonly normals: number[] = [];
    private readonly uvs: number[] = [];
    private readonly lists = new Map<number, number[]>();
    private readonly known = new Map<string, number>();
    triangles = 0;

    /** 加一个多边形，角从外面看是逆时针。both 是背面也要看得见。 */
    face (skin: number, corners: Corner[], both = false): void {
        let n: V3 = [0, 0, 0];
        corners.forEach(({p}, i) => {
            n = add(n, cross(sub(p, corners[0].p), sub(corners[(i + 1) % corners.length].p, corners[0].p)));
        });
        if (Math.hypot(...n) === 0) {
            return;
        }
        n = unit(n);
        for (const [a, b, c] of corners.length === 3 ? [[0, 1, 2]] : pieces(corners, n)) {
            this.triangle(skin, [corners[a], corners[b], corners[c]], n);
            if (both) {
                this.triangle(skin, [corners[a], corners[c], corners[b]].map(one => ({...one, n: one.n && one.n.map(k => -k) as V3})), n.map(k => -k) as V3);
            }
        }
    }

    private triangle (skin: number, corners: Corner[], own: V3): void {
        if (++this.triangles > MAX_TRIANGLES) {
            throw new Error(t('模型太精细了，最多 {n} 个三角面，先在建模软件里减面', {n: MAX_TRIANGLES}));
        }
        const list = this.lists.get(skin) ?? [];
        this.lists.set(skin, list);
        for (const {p, n, u, v} of corners) {
            const facing = n && Math.hypot(...n) > 1e-6 ? unit(n) : own;
            const key = [...p, ...facing.map(k => Math.round(k * 1000)), u, v].join();
            let index = this.known.get(key);
            if (index === undefined) {
                index = this.at.length / 3;
                this.known.set(key, index);
                this.at.push(...p);
                this.normals.push(...facing);
                this.uvs.push(u, v);
            }
            list.push(index);
        }
    }

    /** 收尾：缩进 0 到 1 的盒子里，每种表面一组。 */
    finish (skinOf: (index: number) => Skin, images: ModelImage[], missing: string[] = []): Model {
        if (this.triangles === 0) {
            throw new Error(t('文件里没有网格'));
        }
        const [min, max]: [V3, V3] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
        this.at.forEach((n, i) => {
            min[i % 3] = Math.min(min[i % 3], n);
            max[i % 3] = Math.max(max[i % 3], n);
        });
        if (this.lists.size > MAX_SKINS) {
            throw new Error(t('模型的材质太多，最多 {n} 种，先在建模软件里合并', {n: MAX_SKINS}));
        }
        if (![...min, ...max].every(Number.isFinite)) {
            throw new Error(t('文件已损坏，无法读取'));
        }
        const size = max.map((n, i) => Math.max(1e-6, n - min[i])) as V3;
        const names = new Set<string>();
        const indices: number[] = [];
        const groups: MeshData['groups'] = [];
        const skins = [...this.lists].map(([index, list]) => {
            const skin = skinOf(index);
            const name = skin.name || t('表面', {_: '立体'});
            let face = name;
            for (let n = 2; names.has(face); n++) {
                face = `${name} ${n}`;
            }
            names.add(face);
            groups.push({face, first: indices.length, count: list.length});
            for (const i of list) {
                indices.push(i);
            }
            return {...skin, face};
        });
        const at = this.at.map((n, i) => (n - min[i % 3]) / size[i % 3]);
        const mesh = packMesh({at, normals: this.normals, uvs: this.uvs, indices, groups} as never, `${Date.now().toString(36)}${this.triangles}`) as MeshData;
        return {mesh, skins, images, size, triangles: this.triangles, missing};
    }
}

/** 多边形切成三角。凹的也要对，切不动的（自己交叉）退回扇形。 */
const pieces = (corners: Corner[], n: V3): number[][] => {
    const right = unit(cross(Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1], n));
    const up = cross(n, right);
    const cut = (triangulate as unknown as (points: number[][]) => number[][])(corners.map(({p}) => [dot(p, right), dot(p, up)]));
    return cut.length === corners.length - 2 ? cut : corners.slice(2).map((_, i) => [0, i + 1, i + 2]);
};

/** 颜色三个数，0 到 1。 */
export const hexOf = (rgb: number[]): string => `#${rgb.slice(0, 3).map(n => Math.round(Math.max(0, Math.min(1, Number.isFinite(n) ? n : 1)) * 255).toString(16).padStart(2, '0')).join('')}`;

/** 模型要用的一张图。holes 是有透明的地方。 */
export interface Loaded extends ModelImage {holes: boolean}
/** 按模型里写的路径找一起给的文件。 */
export type Nearby = (path: string) => Promise<Uint8Array | null>;
/** 把任意格式的图变成能存进作品的，认不出来是 null。 */
export type Decode = (bytes: Uint8Array, name: string) => Promise<Loaded | null>;

/** 一个模型用到的图：同一张只收一次，找不到的记下来。 */
export class Pictures {
    readonly images: ModelImage[] = [];
    readonly missing = new Set<string>();
    private readonly known = new Map<string, Promise<number | undefined>>();
    private readonly holes = new Set<number>();

    constructor (private readonly nearby: Nearby, private readonly decode: Decode) {}

    /** path 是模型里写的文件名，inside 是打包在模型里的内容。 */
    async take (path: string, inside: Uint8Array | null = null): Promise<number | undefined> {
        const key = path.toLowerCase();
        const known = this.known.get(key) ?? this.read(path, inside);
        this.known.set(key, known);
        return known;
    }
    private async read (path: string, inside: Uint8Array | null): Promise<number | undefined> {
        const name = path.split(/[\\/]/).pop() ?? path;
        const bytes = inside?.length ? inside : await this.nearby(path);
        const image = bytes && await this.decode(bytes, name);
        if (!image) {
            this.missing.add(name);
            return undefined;
        }
        const {holes, ...rest} = image;
        this.images.push(rest);
        if (holes) {
            this.holes.add(this.images.length - 1);
        }
        return this.images.length - 1;
    }
    bare (picture: number | undefined): boolean {
        return picture !== undefined && this.holes.has(picture);
    }
}
