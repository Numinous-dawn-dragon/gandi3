import {MAX_SIDE, packVoxels} from '@gandi3/render/src/stage/voxels.js';
import {V3} from '../model/geometry';
import {t} from '@/i18n/core';

/**
 * 读 MagicaVoxel 的 .vox。坐标和这里一样：x 往右，y 往里，z 往上。
 * 一个文件可以摆好几个模型，每个有自己的位置和转向；超过 MAX_SIDE 格的切成几块。
 */
export interface VoxModel {name: string; grid: V3; cells: string; palette: string[]; /** 左前下角，单位是格。 */ corner: V3}

interface Model {size: V3; points: Uint8Array}
interface Pose {move: V3; turn: V3[]}
type Node = {kind: 'move'; child: number; pose: Pose; name: string; hidden: boolean} | {kind: 'group'; children: number[]} | {kind: 'shape'; models: number[]};

const STRAIGHT: Pose = {move: [0, 0, 0], turn: [[1, 0, 0], [0, 1, 0], [0, 0, 1]]};
const bad = (): Error => new Error(t('文件不完整，或不是 .vox 模型'));

class Reader {
    at: number;
    constructor (readonly view: DataView, start: number, readonly end: number) {
        this.at = start;
    }
    int (): number {
        if (this.at + 4 > this.end) {
            throw bad();
        }
        this.at += 4;
        return this.view.getInt32(this.at - 4, true);
    }
    text (): string {
        const length = this.int();
        if (length < 0 || this.at + length > this.end) {
            throw bad();
        }
        this.at += length;
        return new TextDecoder().decode(new Uint8Array(this.view.buffer, this.at - length, length));
    }
    list (): number[] {
        const count = this.int();
        if (count < 0 || count > 1e6) {
            throw bad();
        }
        return Array.from({length: count}, () => this.int());
    }
    dict (): Record<string, string> {
        const out: Record<string, string> = {};
        for (let left = this.int(); left > 0; left--) {
            const key = this.text();
            out[key] = this.text();
        }
        return out;
    }
}
/** 转向存在一个字节里：头两行非零的在第几列，和三行的正负。 */
const turnOf = (code: number): V3[] => {
    const [a, b] = [code & 3, (code >> 2) & 3];
    const columns = [a, b, 3 - a - b];
    if (columns.some(c => c < 0 || c > 2) || a === b) {
        return STRAIGHT.turn;
    }
    return columns.map((c, row) => [0, 1, 2].map(k => (k === c ? (code & (16 << row) ? -1 : 1) : 0)) as V3);
};
const applied = (turn: V3[], p: V3): V3 => turn.map(row => (row[0] * p[0]) + (row[1] * p[1]) + (row[2] * p[2])) as V3;
const joined = (outer: Pose, inner: Pose): Pose => {
    const moved = applied(outer.turn, inner.move);
    return {
        move: moved.map((n, i) => n + outer.move[i]) as V3,
        turn: outer.turn.map(row => [0, 1, 2].map(k => row.reduce((sum, n, i) => sum + (n * inner.turn[i][k]), 0)) as V3)
    };
};

export const readVox = (file: ArrayBuffer): VoxModel[] => {
    const view = new DataView(file);
    const tag = (at: number): string => String.fromCharCode(...new Uint8Array(file, at, 4));
    if (file.byteLength < 20 || tag(0) !== 'VOX ') {
        throw bad();
    }
    const models: Model[] = [];
    const nodes = new Map<number, Node>();
    let colours: string[] | null = null;
    let size: V3 | null = null;
    for (let at = 8; at + 12 <= file.byteLength;) {
        const [name, length] = [tag(at), view.getInt32(at + 4, true)];
        const [start, end] = [at + 12, at + 12 + length];
        if (length < 0 || end > file.byteLength) {
            throw bad();
        }
        const read = new Reader(view, start, end);
        // MAIN 自己没有内容，孩子紧跟在后面，按顺序读下去就行
        at = end;
        if (name === 'SIZE') {
            size = [read.int(), read.int(), read.int()];
        } else if (name === 'XYZI' && size) {
            const count = read.int();
            if (count < 0 || start + 4 + (count * 4) > end) {
                throw bad();
            }
            models.push({size, points: new Uint8Array(file, start + 4, count * 4)});
        } else if (name === 'RGBA') {
            colours = Array.from({length: Math.floor(length / 4)}, (_, i) => `#${(view.getUint32(start + (i * 4), false) >>> 8).toString(16).padStart(6, '0')}`);
        } else if (name === 'nTRN') {
            const [id, looks] = [read.int(), read.dict()];
            const child = read.int();
            read.at += 12;
            const pose = read.dict();
            const move = (pose._t ?? '0 0 0').split(' ').map(Number);
            nodes.set(id, {
                kind: 'move', child, name: looks._name ?? '', hidden: looks._hidden === '1',
                pose: {move: move.length === 3 && move.every(Number.isFinite) ? move as V3 : [0, 0, 0], turn: pose._r ? turnOf(Number(pose._r)) : STRAIGHT.turn}
            });
        } else if (name === 'nGRP') {
            const id = read.int();
            read.dict();
            nodes.set(id, {kind: 'group', children: read.list()});
        } else if (name === 'nSHP') {
            const id = read.int();
            read.dict();
            nodes.set(id, {kind: 'shape', models: Array.from({length: Math.max(0, Math.min(1, read.int()))}, () => read.int())});
        }
    }
    if (models.length === 0) {
        throw new Error(t('文件里没有模型'));
    }

    const placed: Array<{model: Model; pose: Pose; name: string}> = [];
    const visit = (id: number, pose: Pose, name: string, depth: number): void => {
        const node = nodes.get(id);
        if (!node || depth > 64) {
            return;
        }
        if (node.kind === 'move') {
            if (!node.hidden) {
                visit(node.child, joined(pose, node.pose), node.name || name, depth + 1);
            }
        } else if (node.kind === 'group') {
            node.children.forEach(child => visit(child, pose, name, depth + 1));
        } else {
            node.models.forEach(index => models[index] && placed.push({model: models[index], pose, name}));
        }
    };
    visit(0, STRAIGHT, '', 0);
    if (placed.length === 0) {
        placed.push(...models.map(model => ({model, pose: {...STRAIGHT, move: [0, 0, Math.floor(model.size[2] / 2)] as V3}, name: ''})));
    }
    return placed.flatMap(({model, pose, name}) => split(model, pose, name, colours ?? greys()));
};

/** 没带调色板的老文件：给一套灰阶，形状还在。 */
const greys = (): string[] => Array.from({length: 256}, (_, i) => `#${i.toString(16).padStart(2, '0').repeat(3)}`);

const split = ({size, points}: Model, {move, turn}: Pose, name: string, colours: string[]): VoxModel[] => {
    // 模型绕自己的正中转，正中按整格取
    const middle = size.map(n => Math.floor(n / 2));
    const all: Array<[number, number, number, number]> = [];
    for (let i = 0; i + 3 < points.length; i += 4) {
        const half = applied(turn, [0, 1, 2].map(k => points[i + k] - middle[k] + 0.5) as V3);
        const [x, y, z] = half.map((n, k) => Math.floor(n + move[k] + 1e-6));
        all.push([x, y, z, points[i + 3]]);
    }
    // 从模型自己的角上量起分块：按世界坐标分，跨过原点的小模型会被切开
    const start = [0, 1, 2].map(k => all.reduce((n, cell) => Math.min(n, cell[k]), Infinity));
    const blocks = new Map<string, typeof all>();
    for (const cell of all) {
        const key = start.map((n, k) => Math.floor((cell[k] - n) / MAX_SIDE)).join();
        const known = blocks.get(key);
        if (known) {
            known.push(cell);
        } else {
            blocks.set(key, [cell]);
        }
    }
    return [...blocks.values()].map(cells => {
        const low = [0, 1, 2].map(k => cells.reduce((n, cell) => Math.min(n, cell[k]), Infinity)) as V3;
        const grid = [0, 1, 2].map(k => cells.reduce((n, cell) => Math.max(n, cell[k]), -Infinity) - low[k] + 1) as V3;
        const flat = new Uint16Array(grid[0] * grid[1] * grid[2]);
        for (const [x, y, z, colour] of cells) {
            flat[x - low[0] + (grid[0] * (y - low[1] + (grid[1] * (z - low[2]))))] = colour;
        }
        // 文件里的颜色从 1 起，对着调色板的第 0 个
        const packed = packVoxels(...grid, flat, colours) as {cells: string; palette: string[]};
        return {name, grid, cells: packed.cells, palette: packed.palette, corner: low};
    });
};
