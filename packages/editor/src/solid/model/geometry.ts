import * as raw from '@gandi3/render/src/stage/solid/geometry.js';
import {cleanSolid as clean} from '@gandi3/render/src/stage/solid/data.js';

/**
 * 立体造型的几何和存法都在渲染器里（stage/solid/），舞台和编辑器用同一份。这里只补上类型。
 */

export type V3 = [number, number, number];
export type Kind = 'box' | 'cylinder' | 'cone' | 'sphere' | 'wedge' | 'prism' | 'outline' | 'card' | 'voxel' | 'mesh';

/** 面上的一张贴图，字段的意思见渲染器的 stage/solid/data.js。 */
export interface Layer {
    costume: string;
    x: number;
    y: number;
    sx: number;
    sy: number;
    r: number;
    repeat?: boolean;
    base?: boolean;
    bump?: number;
    map?: string;
    glow?: string;
    glowAt?: 'dark';
}
export interface Face {colour?: string; /** 底下不垫纯色，图透明的地方镂空。 */ bare?: boolean; layers?: Layer[]}
export interface MeshData {key: string; span: number; groups: Array<{face: string; first: number; count: number}>; vertices: string; indices: string}
export interface Part {
    id: string;
    name: string;
    kind: Kind;
    at: V3;
    axes: [V3, V3, V3];
    size: V3;
    sides: number;
    taper: number;
    colour: string;
    faces: Record<string, Face>;
    /** 编在哪一组，就是组的名字。 */
    group?: string;
    mirror?: boolean;
    hidden?: boolean;
    cut?: string;
    wall?: number;
    on?: string;
    path?: Array<[number, number]>;
    grid?: V3;
    cells?: string;
    palette?: string[];
    /** 正在搭的半成品：格子直接给，cells 先空着。只出现在画面上，不会存进作品。 */
    raw?: {mesh: unknown};
    mesh?: MeshData;
}
export interface Solid {version: 1; parts: Part[]}

export interface Vertex {p: V3; n: V3; u: number; v: number}
export interface Poly {v: Vertex[]; n: V3; w: number; part: string; face: string; flip: boolean; colour?: string}
/** 一个面展平以后多大，以及展平图上一点在形体自己坐标的哪里。mapped 是自带展开图的，贴图不能在面上直接摆。 */
export interface Surf {W: number; H: number; curved: boolean; mapped?: boolean; at: (u: number, v: number) => V3}
export interface Hit {part: string; face: string; p: V3; n: V3; u: number; v: number; flip: boolean; t: number}
export interface Box {min: V3; max: V3}

export const add = (a: V3, b: V3, k = 1): V3 => [a[0] + (b[0] * k), a[1] + (b[1] * k), a[2] + (b[2] * k)];
export const sub = (a: V3, b: V3): V3 => add(a, b, -1);
export const dot = (a: V3, b: V3): number => (a[0] * b[0]) + (a[1] * b[1]) + (a[2] * b[2]);
export const cross = (a: V3, b: V3): V3 => [(a[1] * b[2]) - (a[2] * b[1]), (a[2] * b[0]) - (a[0] * b[2]), (a[0] * b[1]) - (a[1] * b[0])];
export const scaled = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
export const unit = (a: V3): V3 => scaled(a, 1 / (Math.hypot(...a) || 1));
/** 左右对称的那一边。 */
export const flipX = (p: V3): V3 => [-p[0], p[1], p[2]];

export const GROUND = raw.GROUND as [V3, V3, V3];
export const isRound = raw.isRound as (kind: Kind) => boolean;
export const isCarvable = raw.isCarvable as (kind: Kind) => boolean;
export const local = raw.local as unknown as (part: Part, p: V3) => V3;
export const settle = raw.settle as unknown as (part: Part, parts: Part[]) => Part;
export const boxOf = raw.boxOf as unknown as (polys: Poly[]) => Box | null;
export const pick = raw.pick as unknown as (polys: Poly[], from: V3, way: V3, only?: ((poly: Poly) => boolean) | null) => Hit | null;
export const uvOf = raw.uvOf as unknown as (layer: Layer, surf: Surf, width: number, height: number, poly: Poly) => Array<[number, number]>;
export const cleanSolid = clean as unknown as (value: unknown) => Solid | null;
const build = raw.build as unknown as (part: Part) => {polys: Poly[]; surfs: Record<string, Surf>};

/** 一批形体算好的样子。 */
export interface Scene {
    parts: Part[];
    /** 换算过的：掏空的坑有了具体的位置和大小。 */
    placed: Map<string, Part>;
    polys: Poly[];
    /** 同样的面，一块块的：没变的块还是上次那个数组。 */
    chunks: Poly[][];
    surfs: (id: string) => Record<string, Surf>;
}
export class SceneMaker {
    private readonly builder = new raw.Builder() as unknown as {build: (parts: Part[], rough: boolean, other: unknown) => Poly[]; chunks: Poly[][]};
    private last: {parts: Part[]; scene: Scene} | null = null;

    /** still 是手势开始前的那一份：和它一样的形体直接用它的，变了的先画粗一档。 */
    make (parts: Part[], still: SceneMaker | null = null): Scene {
        if (this.last && this.last.parts === parts) {
            return this.last.scene;
        }
        const placed = new Map(parts.map(part => [part.id, settle(part, parts)]));
        const surfs = new Map<string, Record<string, Surf>>();
        const scene: Scene = {
            parts, placed, polys: this.builder.build([...placed.values()], still !== null, still?.builder ?? null), chunks: this.builder.chunks,
            surfs: id => {
                const part = placed.get(id);
                if (part && !surfs.has(id)) {
                    surfs.set(id, build(part).surfs);
                }
                return surfs.get(id) ?? {};
            }
        };
        this.last = {parts, scene};
        return scene;
    }
}
