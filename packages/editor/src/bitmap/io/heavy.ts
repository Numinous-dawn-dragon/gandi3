import {CutInput, CutResult, cutout} from '../model/cutout';
import {FillOptions, pickArea} from '../model/fill';
import {Filter, runFilter} from '../model/filter';
import {heal} from '../model/heal';
import {unmix} from '../model/matte';
import {Piece} from '../model/transform';

/**
 * 算得久的几件事放到后台线程：大图上的油漆桶、魔棒、滤镜，还有抠图，免得界面卡住。
 *
 * 小图当场算完更快（来回搬像素也要时间）；后台线程起不来时也退回当场算。
 */
export type Job =
    | {type: 'area'; pixels: Uint8ClampedArray; width: number; height: number; x: number; y: number; options: FillOptions}
    | {type: 'filter'; piece: Piece; filter: Filter}
    | {type: 'cut'; input: CutInput}
    | {type: 'unmix'; pixels: Uint8ClampedArray; mask: Uint8Array; width: number; height: number}
    | {type: 'heal'; pixels: Uint8ClampedArray; mask: Uint8Array; width: number; height: number};

type Result<J extends Job> = J extends {type: 'area'} ? Uint8Array | null : J extends {type: 'cut'} ? CutResult :
    J extends {type: 'heal'} ? ReturnType<typeof heal> : Uint8ClampedArray;

export const work = (job: Job): Uint8Array | Uint8ClampedArray | CutResult | ReturnType<typeof heal> => (job.type === 'area' ?
    pickArea(job.pixels, job.width, job.height, job.x, job.y, job.options) : job.type === 'cut' ? cutout(job.input) :
        job.type === 'heal' ? heal(job.pixels, job.width, job.height, job.mask) : job.type === 'unmix' ? unmix(job.pixels, job.mask, job.width, job.height) : runFilter(job.piece, job.filter));

const SMALL = 600 * 600;

let worker: Worker | null | undefined;
let serial = 0;
const waiting = new Map<number, {job: Job; done: (value: unknown) => void}>();

const giveUp = (): void => {
    worker?.terminate();
    worker = null;
    for (const {job, done} of waiting.values()) {
        done(work(job));
    }
    waiting.clear();
};

const start = (): Worker | null => {
    if (worker === undefined) {
        try {
            worker = new Worker(new URL('./heavy.worker.ts', import.meta.url), {type: 'module'});
            worker.onmessage = (e: MessageEvent<{id: number; value: unknown}>) => {
                waiting.get(e.data.id)?.done(e.data.value);
                waiting.delete(e.data.id);
            };
            worker.onerror = giveUp;
        } catch {
            worker = null;
        }
    }
    return worker;
};

export const heavy = <J extends Job>(job: J): Promise<Result<J>> => {
    // 抠图、移除不管大小都要算上一阵。
    const size = job.type === 'cut' || job.type === 'heal' ? Infinity : job.type === 'area' || job.type === 'unmix' ? job.width * job.height : job.piece.width * job.piece.height;
    const to = size <= SMALL ? null : start();
    if (!to) {
        return Promise.resolve(work(job) as Result<J>);
    }
    return new Promise(done => {
        const id = ++serial;
        waiting.set(id, {job, done: done as (value: unknown) => void});
        to.postMessage({id, job});
    });
};
