import {Rough, enlarge, settle, shrunk} from '../model/matte';
import type {Ask, Reply} from './smart';

/**
 * 识别主体和物体的模型，整个跑在这个后台线程里，图片不离开这台机器。
 *
 * 选主体用 BiRefNet lite（512 见方），点选物体用 SlimSAM（1024 见方，图先编码一次，之后每点一下
 * 只要几十毫秒）。有 WebGPU 就用显卡，没有就用处理器，慢三四倍。
 */

interface Tensor {
    data: unknown;
    getData (): Promise<ArrayLike<number>>;
    dispose (): void;
}
interface Session {
    run (feeds: Record<string, unknown>): Promise<Record<string, Tensor>>;
}
interface Ort {
    env: {logLevel: string; wasm: {wasmPaths: {mjs: string; wasm: string}; numThreads: number; wasmBinary: ArrayBuffer}};
    Tensor: new (type: string, data: unknown, dims: number[]) => Tensor;
    InferenceSession: {create (bytes: ArrayBuffer, options: object): Promise<Session>};
}

const MEAN = [0.485, 0.456, 0.406];
const DEVIATION = [0.229, 0.224, 0.225];
const SUBJECT = 512;
const OBJECT = 1024;

let ort: Ort | null = null;
let gpu = false;
/** 编码好的那张图。 */
let seen: {key: number; embeddings: Tensor; places: Tensor; width: number; height: number} | null = null;

/** 模型要的排法：先一整张红，再绿、再蓝。 */
const planes = (rgb: Float32Array, w: number, h: number, side: number): Float32Array => {
    const out = new Float32Array(side * side * 3);
    for (let c = 0; c < 3; c++) {
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                out[(c * side * side) + (y * side) + x] = ((rgb[(((y * w) + x) * 3) + c] / 255) - MEAN[c]) / DEVIATION[c];
            }
        }
    }
    return out;
};

const curve = (v: number, sharp = 1): number => 1 / (1 + Math.exp(-Math.min(30, Math.max(-30, v * sharp))));

const files = new Map<string, ArrayBuffer>();
const sessions = new Map<string, Session>();
/** 用到才打开。一次只能开一个：显卡上同时开两个会报错。 */
const open = async (name: string): Promise<Session> => {
    const old = sessions.get(name);
    if (old) {
        return old;
    }
    const made = await (ort as Ort).InferenceSession.create(files.get(name) as ArrayBuffer, {executionProviders: [gpu ? 'webgpu' : 'wasm']});
    files.delete(name);
    sessions.set(name, made);
    return made;
};

const start = async (ask: Extract<Ask, {type: 'start'}>): Promise<boolean> => {
    // 用整条地址：开发服务器会给 / 开头的动态 import 加参数，public 里的文件就读不到了。
    ort = await import(/* @vite-ignore */ `${ask.base}ort.webgpu.min.js`) as Ort;
    ort.env.logLevel = 'error';
    const runtime = `${ask.base}ort-wasm-simd-threaded.asyncify`;
    ort.env.wasm.wasmPaths = {mjs: `${runtime}.js`, wasm: `${runtime}.wasm`};
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = ask.files['ort-wasm-simd-threaded.asyncify.wasm'];
    Object.entries(ask.files).forEach(([name, bytes]) => files.set(name, bytes));
    if (ask.gpu) {
        const adapter = await (navigator as unknown as {gpu?: {requestAdapter (): Promise<{features: Set<string>} | null>}}).gpu?.requestAdapter();
        gpu = Boolean(adapter?.features.has('shader-f16'));
    }
    return gpu;
};

const findSubject = async ({pixels, width, height, box}: Extract<Ask, {type: 'subject'}>): Promise<Uint8Array> => {
    const session = await open('birefnet-lite-512.onnx');
    const input = new (ort as Ort).Tensor('float32', planes(shrunk(pixels, width, box, SUBJECT, SUBJECT), SUBJECT, SUBJECT, SUBJECT), [1, 3, SUBJECT, SUBJECT]);
    const {output_image: logits} = await session.run({input_image: input});
    const rough: Rough = {width: SUBJECT, height: SUBJECT, data: Float32Array.from(await logits.getData(), v => curve(v))};
    logits.dispose();
    const out = new Uint8Array(width * height);
    enlarge(pixels, width, box, rough, 4, out);
    return out;
};

const findObject = async ({key, pixels, width, height, points, small, box}: Extract<Ask, {type: 'object'}>): Promise<Uint8Array> => {
    const encoder = await open('slimsam-encoder.onnx');
    const decoder = await open('slimsam-decoder.onnx');
    const {Tensor: Make} = ort as Ort;
    const scale = OBJECT / Math.max(width, height);
    if (seen?.key !== key) {
        const [w, h] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
        const input = new Make('float32', planes(shrunk(pixels, width, {x: 0, y: 0, width, height}, w, h), w, h, OBJECT), [1, 3, OBJECT, OBJECT]);
        const made = await encoder.run({pixel_values: input});
        const keep = async (tensor: Tensor): Promise<Tensor> => {
            const data = Float32Array.from(await tensor.getData());
            tensor.dispose();
            return new Make('float32', data, [1, 256, 64, 64]);
        };
        seen = {key, width: w, height: h, embeddings: await keep(made.image_embeddings), places: await keep(made.image_positional_embeddings)};
    }
    const n = points.length;
    const result = await decoder.run({
        input_points: new Make('float32', Float32Array.from(points.flatMap(p => [p.x * scale, p.y * scale])), [1, 1, n, 2]),
        input_labels: new Make('int64', BigInt64Array.from(points, p => (p.keep ? 1n : 0n)), [1, 1, n]),
        image_embeddings: seen.embeddings, image_positional_embeddings: seen.places
    });
    const [scores, masks] = [await result.iou_scores.getData(), await result.pred_masks.getData()];
    const side = 256;
    const [w, h] = [Math.max(1, Math.round(seen.width / 4)), Math.max(1, Math.round(seen.height / 4))];
    /*
     * 一次给三张：局部、部件、整体。点中的地方要落在里面；去掉时挑分数差不多的里面最小的那张，免得
     * 涂一下把整个主体都去掉。
     */
    const choices = [0, 1, 2].map(m => {
        let area = 0;
        let [x0, y0, x1, y1] = [w, h, 0, 0];
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (masks[(m * side * side) + (y * side) + x] > 0) {
                    area++;
                    x0 = Math.min(x0, x);
                    y0 = Math.min(y0, y);
                    x1 = Math.max(x1, x + 1);
                    y1 = Math.max(y1, y + 1);
                }
            }
        }
        if (box) {
            // 拉了框：要外框和它最贴合的那张。
            const k = scale / 4;
            const [bx, by, bw, bh] = [box.x * k, box.y * k, box.width * k, box.height * k];
            const both = Math.max(0, Math.min(x1, bx + bw) - Math.max(x0, bx)) * Math.max(0, Math.min(y1, by + bh) - Math.max(y0, by));
            return {m, area, score: (both / Math.max(1, (bw * bh) + (Math.max(0, x1 - x0) * Math.max(0, y1 - y0)) - both)) + (scores[m] * 0.3)};
        }
        const inside = points.filter(p => p.keep === (masks[(m * side * side) + (Math.min(h - 1, Math.floor(p.y * scale / 4)) * side) +
            Math.min(w - 1, Math.floor(p.x * scale / 4))] > 0)).length;
        return {m, area, score: scores[m] - ((1 - (inside / n)) * 0.6)};
    });
    const best = Math.max(...choices.map(c => c.score));
    const {m} = choices.filter(c => c.score >= best - (small ? 0.12 : 0)).sort((a, b) => a.area - b.area)[0];
    const data = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            data[(y * w) + x] = curve(masks[(m * side * side) + (y * side) + x], 4);
        }
    }
    if (box) {
        // 框外面稍远的都不要；手拉的框不会很准，留一点余地。
        const k = scale / 4;
        const slack = Math.max(2, Math.max(box.width, box.height) * k * 0.08);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                if (x < (box.x * k) - slack || y < (box.y * k) - slack || x > ((box.x + box.width) * k) + slack || y > ((box.y + box.height) * k) + slack) {
                    data[(y * w) + x] = 0;
                }
            }
        }
    }
    settle({data, width: w, height: h});
    Object.values(result).forEach(tensor => tensor.dispose());
    const out = new Uint8Array(width * height);
    enlarge(pixels, width, {x: 0, y: 0, width, height}, {data, width: w, height: h}, 2, out);
    return out;
};

// 一件一件来：同一个会话不能同时跑两次。
let turn: Promise<unknown> = Promise.resolve();
self.onmessage = (e: MessageEvent<{id: number; ask: Ask}>) => {
    const {id, ask} = e.data;
    const answer = (reply: Omit<Reply, 'id'>): void => (self as unknown as Worker).postMessage({id, ...reply});
    turn = turn.then(async () => {
        try {
            answer({value: await (ask.type === 'start' ? start(ask) : ask.type === 'subject' ? findSubject(ask) : findObject(ask))});
        } catch (error) {
            answer({error: String((error as Error)?.message ?? error)});
        }
    });
};
