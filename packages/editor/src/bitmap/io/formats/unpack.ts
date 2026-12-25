import JSZip from 'jszip';
import {Blend} from '../../model/blend';
import {BitmapDoc, Layer, PaintLayer, newLayerId, paintLayer} from '../../model/doc';
import {Box, Surface, SurfaceEdit, TILE, TILE_PIXELS, Tile} from '../../model/surface';
import {MAX_READ_SIDE} from './types';
import {t} from '@/i18n/core';

/**
 * 读别的软件的文件共用的东西：浏览器没有的几种解压、尺寸和内存的上限、把像素放进图层。
 *
 * 文件是别人给的，长度、偏移、个数一律不信。解压都写进事先定好大小的缓冲，越界就抛 Bad；
 * 循环每一步要么吃掉输入、要么写出输出，所以坏数据不会转不出来。
 *
 * 几个解码器照公开的格式说明写：LZO1X 看 Linux 内核文档 lzo.rst，LZ4 看官方的 Block Format，Zstd 看 RFC 8878。
 */

/** 数据坏了。单个图层坏了可以跳过，别的错误（太大之类）不能吞。 */
export class Bad extends Error {
    constructor (message = t('文件已损坏，无法读取')) {
        super(message);
        this.name = 'Bad';
    }
}

export function need (ok: unknown): asserts ok {
    if (!ok) {
        throw new Bad();
    }
}

/* ------------------------------------------------------------------ 解压 */

const join = (parts: readonly Uint8Array[], size: number): Uint8Array => {
    if (parts.length === 1) {
        return parts[0];
    }
    const out = new Uint8Array(size);
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
};

/** zlib；解出来超过 limit 就停。 */
export const inflate = async (bytes: Uint8Array, limit: number): Promise<Uint8Array> => {
    const reader = new Blob([bytes as BlobPart]).stream()
        .pipeThrough(new DecompressionStream('deflate') as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader();
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
        const {done, value} = await reader.read().catch(() => {
            throw new Bad();
        });
        if (done) {
            return join(parts, size);
        }
        size += value.length;
        if (size > limit) {
            void reader.cancel().catch(() => undefined);
            throw new Bad();
        }
        parts.push(value);
    }
};

export const openZip = (bytes: Uint8Array): Promise<JSZip> => JSZip.loadAsync(bytes).catch(() => {
    throw new Bad();
});

interface ZipStream {
    on (event: 'data', run: (chunk: Uint8Array) => void): ZipStream;
    on (event: 'error' | 'end', run: () => void): ZipStream;
    resume (): void;
    pause (): void;
}

/** 解一个文件，边解边数。文件头里写的大小可以是假的，所以不用 async()，它会先全解完。 */
export const unzip = (entry: JSZip.JSZipObject, limit: number): Promise<Uint8Array> => new Promise((done, fail) => {
    const stream = (entry as unknown as {internalStream (type: 'uint8array'): ZipStream}).internalStream('uint8array');
    const parts: Uint8Array[] = [];
    let size = 0;
    stream.on('data', chunk => {
        size += chunk.length;
        if (size > limit) {
            stream.pause();
            fail(new Bad());
        } else {
            parts.push(chunk);
        }
    }).on('error', () => fail(new Bad())).on('end', () => done(join(parts, size))).resume();
});

/** 从已经写出来的内容里抄一段；两段可以重叠，重叠就是重复花样。 */
const repeat = (out: Uint8Array, at: number, distance: number, length: number, end: number): number => {
    need(distance > 0 && distance <= at && at + length <= end);
    if (distance >= length) {
        out.copyWithin(at, at - distance, at - distance + length);
    } else if (distance === 1) {
        out.fill(out[at - 1], at, at + length);
    } else {
        for (let i = at; i < at + length; i++) {
            out[i] = out[i - distance];
        }
    }
    return at + length;
};

/** 短的一段逐字节抄比建 subarray 快得多，画稿里绝大多数都很短。 */
const literal = (src: Uint8Array, from: number, out: Uint8Array, at: number, length: number, end: number): number => {
    need(from + length <= src.length && at + length <= end);
    if (length > 32) {
        out.set(src.subarray(from, from + length), at);
    } else {
        for (let i = 0; i < length; i++) {
            out[at + i] = src[from + i];
        }
    }
    return at + length;
};

/** LZ4 裸块，从 out 的 at 写起，可以引用 at 之前的内容。返回写到哪。 */
export const lz4 = (src: Uint8Array, out: Uint8Array, at = 0, end = out.length): number => {
    let i = 0;
    let o = at;
    const more = (length: number): number => {
        let sum = length;
        for (let byte = 255; byte === 255;) {
            need(i < src.length);
            byte = src[i++];
            sum += byte;
        }
        return sum;
    };
    while (i < src.length) {
        const token = src[i++];
        const count = token >> 4 === 15 ? more(15) : token >> 4;
        o = literal(src, i, out, o, count, end);
        i += count;
        if (i === src.length) {
            break;
        }
        need(i + 2 <= src.length);
        const distance = src[i] | (src[i + 1] << 8);
        i += 2;
        o = repeat(out, o, distance, ((token & 15) === 15 ? more(15) : token & 15) + 4, end);
    }
    return o;
};

const word = (src: Uint8Array, at: number): number => {
    need(at >= 0 && at + 4 <= src.length);
    return (src[at] | (src[at + 1] << 8) | (src[at + 2] << 16) | (src[at + 3] << 24)) >>> 0;
};

const [BV41, BV4_, BV4E] = [0x31347662, 0x2d347662, 0x24347662];

/** Apple 的 LZ4 分帧：一串 bv41（压缩）、bv4-（原样）块，bv4$ 结尾；后面的块可以引用前面块的内容。 */
export const lz4Apple = (src: Uint8Array, size: number): Uint8Array => {
    const out = new Uint8Array(size);
    let o = 0;
    for (let i = 0; ;) {
        const magic = word(src, i);
        if (magic === BV4E) {
            need(o === size);
            return out;
        }
        const length = word(src, i + 4);
        need(length <= size - o);
        if (magic === BV41) {
            const packed = word(src, i + 8);
            need(i + 12 + packed <= src.length);
            need(lz4(src.subarray(i + 12, i + 12 + packed), out, o, o + length) === o + length);
            i += 12 + packed;
        } else {
            need(magic === BV4_);
            // 官方两页文档说法不一：原样块的头是一个长度还是两个。看后面接不接得上下一块。
            const next = i + 8 + length;
            const short = next + 4 <= src.length && [BV41, BV4_, BV4E].includes(word(src, next));
            const from = short ? i + 8 : i + 12;
            literal(src, from, out, o, length, size);
            i = from + length;
        }
        o += length;
    }
};

export const lzo1x = (src: Uint8Array, size: number): Uint8Array => {
    const out = new Uint8Array(size);
    let i = 0;
    let o = 0;
    /** 上一条指令之后抄了几个字面字节：0、1–3，4 表示四个以上。下一条短指令的意思由它定。 */
    let state = 0;
    const byte = (): number => {
        need(i < src.length);
        return src[i++];
    };
    const lengthOf = (first: number, mask: number): number => {
        if (first & mask) {
            return first & mask;
        }
        let sum = mask;
        for (;;) {
            const next = byte();
            if (next) {
                return sum + next;
            }
            sum += 255;
        }
    };
    const plain = (count: number): void => {
        o = literal(src, i, out, o, count, size);
        i += count;
    };
    need(src.length > 0);
    if (src[0] > 17) {
        const count = byte() - 17;
        plain(count);
        state = Math.min(4, count);
    }
    for (;;) {
        const code = byte();
        let length: number;
        let distance: number;
        let after = code & 3;
        if (code >= 64) {
            length = code >= 128 ? 5 + ((code >> 5) & 3) : 3 + ((code >> 5) & 1);
            distance = (byte() << 3) + ((code >> 2) & 7) + 1;
        } else if (code >= 16) {
            length = 2 + lengthOf(code, code >= 32 ? 31 : 7);
            const tail = byte() | (byte() << 8);
            after = tail & 3;
            distance = (tail >> 2) + (code >= 32 ? 1 : 16384 + ((code & 8) << 11));
            if (code < 32 && distance === 16384) {
                need(o === size);
                return out;
            }
        } else if (state === 0) {
            plain(3 + lengthOf(code, 15));
            state = 4;
            continue;
        } else {
            length = state === 4 ? 3 : 2;
            distance = (byte() << 2) + (code >> 2) + (state === 4 ? 2049 : 1);
        }
        o = repeat(out, o, distance, length, size);
        plain(after);
        state = after;
    }
};

/* ------------------------------------------------------------------ Zstd */

const highBit = (n: number): number => 31 - Math.clz32(n);

/** 倒着读的位流：最后一个字节里最高的 1 是起点。读过了头的位算 0，left 变负。 */
class Backward {
    left: number;
    private readonly src: Uint8Array;
    private readonly from: number;

    constructor (src: Uint8Array, from: number, to: number) {
        need(to > from && src[to - 1]);
        this.src = src;
        this.from = from;
        this.left = ((to - from - 1) * 8) + highBit(src[to - 1]);
    }

    /** n 最多 24 位。 */
    peek (n: number): number {
        const {src, left} = this;
        const start = left - n;
        if (start < 0) {
            return left > 0 && left < 25 ? (word(src, this.from) & ((1 << left) - 1)) << -start : 0;
        }
        const at = this.from + (start >> 3);
        return ((src[at] | (src[at + 1] << 8) | (src[at + 2] << 16) | (src[at + 3] << 24)) >>> (start & 7)) & ((1 << n) - 1);
    }

    read (n: number): number {
        const value = this.peek(n);
        this.left -= n;
        return value;
    }
}

/** FSE 解码表：到了某个状态，出哪个符号、再读几位、加上多少是下一个状态。 */
interface Fse {
    log: number;
    symbol: Uint8Array;
    bits: Uint8Array;
    base: Uint16Array;
}

const fseTable = (counts: ArrayLike<number>, log: number): Fse => {
    const size = 1 << log;
    const symbol = new Uint8Array(size);
    const next = new Uint16Array(counts.length);
    let high = size - 1;
    for (let s = 0; s < counts.length; s++) {
        next[s] = Math.abs(counts[s]);
        if (counts[s] === -1) {
            symbol[high--] = s;
        }
    }
    const step = (size >> 1) + (size >> 3) + 3;
    let at = 0;
    for (let s = 0; s < counts.length; s++) {
        for (let n = 0; n < counts[s]; n++) {
            symbol[at] = s;
            do {
                at = (at + step) & (size - 1);
            } while (at > high);
        }
    }
    need(at === 0);
    const bits = new Uint8Array(size);
    const base = new Uint16Array(size);
    for (let i = 0; i < size; i++) {
        const x = next[symbol[i]]++;
        bits[i] = log - highBit(x);
        base[i] = (x << bits[i]) - size;
    }
    return {log, symbol, bits, base};
};

/** 只有一个符号的表。 */
const constant = (symbol: number): Fse =>
    ({log: 0, symbol: new Uint8Array([symbol]), bits: new Uint8Array(1), base: new Uint16Array(1)});

/** 读 FSE 的概率表（正着读的位流）。 */
const fseCounts = (src: Uint8Array, from: number, to: number, maxLog: number, symbols: number): {table: Fse; next: number} => {
    let bit = from * 8;
    const peek = (n: number): number => (word(src, bit >> 3) >>> (bit & 7)) & ((1 << n) - 1);
    const log = peek(4) + 5;
    bit += 4;
    need(log <= maxLog);
    const counts: number[] = [];
    let left = (1 << log) + 1;
    let threshold = 1 << log;
    let width = log + 1;
    while (left > 1) {
        need(counts.length < symbols && bit < to * 8);
        const most = (2 * threshold) - 1 - left;
        let count = peek(width - 1);
        if (count < most) {
            bit += width - 1;
        } else {
            count = peek(width);
            count -= count >= threshold ? most : 0;
            bit += width;
        }
        count--;
        left -= Math.abs(count);
        need(left >= 1);
        counts.push(count);
        for (let more = count === 0 ? 3 : 0; more === 3;) {
            more = peek(2);
            bit += 2;
            need(counts.length + more <= symbols);
            for (let n = 0; n < more; n++) {
                counts.push(0);
            }
        }
        while (left < threshold) {
            width--;
            threshold >>= 1;
        }
    }
    const next = (bit + 7) >> 3;
    need(next <= to);
    return {table: fseTable(counts, log), next};
};

/** Huffman 解码表：拿最长码那么多位直接查；低 8 位是码长，高 8 位是符号。 */
interface Huffman {
    log: number;
    cells: Uint16Array;
}

const huffman = (src: Uint8Array, from: number, to: number): {tree: Huffman; next: number} => {
    need(from < to);
    const head = src[from];
    const weights: number[] = [];
    let next: number;
    if (head >= 128) {
        const count = head - 127;
        next = from + 1 + ((count + 1) >> 1);
        need(next <= to);
        for (let i = 0; i < count; i++) {
            const pair = src[from + 1 + (i >> 1)];
            weights.push(i & 1 ? pair & 15 : pair >> 4);
        }
    } else {
        next = from + 1 + head;
        need(next <= to);
        const {table, next: start} = fseCounts(src, from + 1, next, 6, 16);
        const bits = new Backward(src, start, next);
        const states = [bits.read(table.log), bits.read(table.log)];
        need(bits.left >= 0);
        for (let turn = 0; ; turn ^= 1) {
            const state = states[turn];
            weights.push(table.symbol[state]);
            states[turn] = table.base[state] + bits.read(table.bits[state]);
            if (bits.left < 0) {
                weights.push(table.symbol[states[turn ^ 1]]);
                break;
            }
            need(weights.length < 255);
        }
    }
    const sum = weights.reduce((total, w) => total + (w ? 1 << (w - 1) : 0), 0);
    need(sum > 0 && weights.length <= 255);
    const log = highBit(sum) + 1;
    const rest = (1 << log) - sum;
    need(log <= 11 && (rest & (rest - 1)) === 0);
    weights.push(highBit(rest) + 1);
    const cells = new Uint16Array(1 << log);
    let at = 0;
    for (let w = 1; w <= log; w++) {
        for (let s = 0; s < weights.length; s++) {
            if (weights[s] === w) {
                need(at + (1 << (w - 1)) <= cells.length);
                cells.fill((s << 8) | (log + 1 - w), at, at + (1 << (w - 1)));
                at += 1 << (w - 1);
            }
        }
    }
    need(at === cells.length);
    return {tree: {log, cells}, next};
};

const huffmanStream = (src: Uint8Array, from: number, to: number, {log, cells}: Huffman, out: Uint8Array, at: number, end: number): void => {
    const bits = new Backward(src, from, to);
    for (let o = at; o < end; o++) {
        const cell = cells[bits.peek(log)];
        bits.left -= cell & 255;
        out[o] = cell >> 8;
    }
    need(bits.left === 0);
};

const codes = (plain: number, tail: number[]): {base: Uint32Array; bits: Uint8Array} => {
    const bits = new Uint8Array([...new Array<number>(plain).fill(0), ...tail]);
    const base = new Uint32Array(bits.length);
    for (let i = 1; i < bits.length; i++) {
        base[i] = base[i - 1] + (2 ** bits[i - 1]);
    }
    return {base, bits};
};

/** 三种长度码的底数、附加位和默认概率。第一次用到时才建。 */
const makeCodes = () => ({
    literal: codes(16, [1, 1, 1, 1, 2, 2, 3, 3, 4, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
    match: codes(32, [1, 1, 1, 1, 2, 2, 3, 3, 4, 4, 5, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]),
    defaults: [
        fseTable([4, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 2, 3, 2, 1, 1, 1, 1, 1, -1, -1, -1, -1], 6),
        fseTable([1, 1, 1, 1, 1, 1, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, -1, -1, -1, -1, -1], 5),
        fseTable([1, 4, 3, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
            1, 1, 1, 1, 1, -1, -1, -1, -1, -1, -1, -1], 6)
    ]
});
let codeTables: ReturnType<typeof makeCodes> | null = null;

const BLOCK = 128 * 1024;
/** 字面长度、偏移、匹配长度：各自最多几个符号、表最多多大。 */
const LIMITS = [{symbols: 36, log: 9}, {symbols: 32, log: 8}, {symbols: 53, log: 9}];

/** 一个或几个 Zstd 帧，不支持字典。解出来不能超过 limit，返回实际那么长。 */
export const zstd = (packed: Uint8Array, limit: number): Uint8Array => {
    const {literal: LL, match: ML, defaults} = (codeTables ??= makeCodes());
    // 后面补几个零：位流一次读四个字节，读到末尾不越界。
    const src = new Uint8Array(packed.length + 8);
    src.set(packed);
    const total = packed.length;
    const out = new Uint8Array(limit);
    const literals = new Uint8Array(BLOCK);
    let i = 0;
    let o = 0;

    const frame = (): void => {
        const flags = src[i + 4];
        need(i + 6 <= total && !(flags & 8) && !(flags & 3));
        const single = (flags >> 5) & 1;
        i += 5 + (single ? 0 : 1) + (flags >> 6 ? 1 << (flags >> 6) : single);
        const begin = o;
        let tree: Huffman | null = null;
        const tables: (Fse | null)[] = [null, null, null];
        const recent = [1, 4, 8];

        const block = (end: number): void => {
            const kind = src[i] & 3;
            const form = (src[i] >> 2) & 3;
            let count: number;
            if (kind < 2) {
                const head = form === 1 ? 2 : form === 3 ? 3 : 1;
                count = head === 1 ? src[i] >> 3 : (word(src, i) & (head === 2 ? 0xffff : 0xffffff)) >> 4;
                i += head;
                need(count <= BLOCK && i + (kind ? 1 : count) <= end);
                if (kind) {
                    literals.fill(src[i++], 0, count);
                } else {
                    literals.set(src.subarray(i, i + count));
                    i += count;
                }
            } else {
                const head = form < 2 ? 3 : form + 2;
                const width = [10, 10, 14, 18][form];
                const low = word(src, i);
                count = (low >>> 4) & ((1 << width) - 1);
                const size = form === 3 ? (low >>> 22) | (src[i + 4] << 10) : (low >>> (4 + width)) & ((1 << width) - 1);
                i += head;
                const stop = i + size;
                need(count <= BLOCK && stop <= end);
                if (kind === 2) {
                    ({tree, next: i} = huffman(src, i, stop));
                }
                need(tree);
                if (form === 0) {
                    huffmanStream(src, i, stop, tree, literals, 0, count);
                } else {
                    const quarter = (count + 3) >> 2;
                    let from = i + 6;
                    need(from < stop && quarter * 3 <= count);
                    for (let n = 0; n < 4; n++) {
                        const to = n < 3 ? from + (src[i + (n * 2)] | (src[i + (n * 2) + 1] << 8)) : stop;
                        need(to <= stop);
                        huffmanStream(src, from, to, tree, literals, n * quarter, n < 3 ? (n + 1) * quarter : count);
                        from = to;
                    }
                }
                i = stop;
            }

            need(i < end);
            let sequences = src[i++];
            if (sequences === 255) {
                sequences = (src[i] | (src[i + 1] << 8)) + 0x7f00;
                i += 2;
            } else if (sequences > 127) {
                sequences = ((sequences - 128) << 8) | src[i++];
            }
            let used = 0;
            if (sequences) {
                need(i < end);
                const modes = src[i++];
                need(!(modes & 3));
                for (let n = 0; n < 3; n++) {
                    const mode = (modes >> (6 - (n * 2))) & 3;
                    if (mode === 0) {
                        tables[n] = defaults[n];
                    } else if (mode === 1) {
                        need(i < end && src[i] < LIMITS[n].symbols);
                        tables[n] = constant(src[i++]);
                    } else if (mode === 2) {
                        ({table: tables[n], next: i} = fseCounts(src, i, end, LIMITS[n].log, LIMITS[n].symbols));
                    }
                }
                const [ll, of, ml] = tables;
                need(ll && of && ml);
                const bits = new Backward(src, i, end);
                let a = bits.read(ll.log);
                let b = bits.read(of.log);
                let c = bits.read(ml.log);
                for (let n = 0; n < sequences; n++) {
                    const code = of.symbol[b];
                    need(code < 31);
                    let value = 2 ** code;
                    if (code > 16) {
                        value += bits.read(code - 16) * 65536;
                        value += bits.read(16);
                    } else {
                        value += bits.read(code);
                    }
                    const mcode = ml.symbol[c];
                    const lcode = ll.symbol[a];
                    const length = ML.base[mcode] + 3 + bits.read(ML.bits[mcode]);
                    const plain = LL.base[lcode] + bits.read(LL.bits[lcode]);
                    let distance: number;
                    if (value > 3) {
                        distance = value - 3;
                        recent[2] = recent[1];
                        recent[1] = recent[0];
                    } else {
                        const pick = value - 1 + (plain ? 0 : 1);
                        distance = pick === 3 ? recent[0] - 1 : recent[pick];
                        if (pick > 1) {
                            recent[2] = recent[1];
                        }
                        if (pick > 0) {
                            recent[1] = recent[0];
                        }
                    }
                    recent[0] = distance;
                    if (n < sequences - 1) {
                        a = ll.base[a] + bits.read(ll.bits[a]);
                        c = ml.base[c] + bits.read(ml.bits[c]);
                        b = of.base[b] + bits.read(of.bits[b]);
                    }
                    need(bits.left >= 0 && used + plain <= count);
                    o = literal(literals, used, out, o, plain, limit);
                    used += plain;
                    need(distance <= o - begin);
                    o = repeat(out, o, distance, length, limit);
                }
                need(bits.left === 0);
            }
            o = literal(literals, used, out, o, count - used, limit);
            i = end;
        };

        for (let last = false; !last;) {
            need(i + 3 <= total);
            const head = word(src, i) & 0xffffff;
            i += 3;
            last = Boolean(head & 1);
            const size = head >> 3;
            const kind = (head >> 1) & 3;
            if (kind === 0) {
                need(i + size <= total);
                o = literal(src, i, out, o, size, limit);
                i += size;
            } else if (kind === 1) {
                need(i < total && o + size <= limit);
                out.fill(src[i++], o, o += size);
            } else {
                need(kind === 2 && size > 1 && size <= BLOCK && i + size <= total);
                block(i + size);
            }
        }
        i += flags & 4 ? 4 : 0;
        need(i <= total);
    };

    need(total >= 4);
    while (i + 4 <= total) {
        const magic = word(src, i);
        if (magic >>> 4 === 0x184d2a5) {
            i += 8 + word(src, i + 4);
        } else {
            need(magic === 0xfd2fb528);
            frame();
        }
    }
    return out.subarray(0, o);
};

/* ------------------------------------------------------------------ 图层 */

/** 图层和组一共最多这么多、最多套这么深，和造型里存图层的上限一样：再多存下来就读不回去。 */
const MAX_LAYERS = 512;
const MAX_DEPTH = 16;
export const MAX_FRAMES = 1000;
/** 有像素的块最多这么多，合 4 GB。 */
const MAX_TILES = 16384;
/** 画布最多这么多像素，比 Procreate 允许的最大画布（1.34 亿）略大。 */
const MAX_PIXELS = 160e6;

/** 一份文件读下来的总账。 */
export class Intake {
    private layers = 0;
    private tiles = 0;
    private rested = Date.now();
    /** 没能原样带过来的，按种类数。 */
    blend = 0;
    text = 0;
    broken = 0;
    pass = false;

    /** 换一帧，图层从头数。 */
    page (): void {
        this.layers = 0;
    }

    /** 每多一层记一次。 */
    enter (depth: number): void {
        if (++this.layers > MAX_LAYERS) {
            throw new Error(t('图层太多，最多 {n} 个', {n: MAX_LAYERS}));
        }
        if (depth > MAX_DEPTH) {
            throw new Error(t('图层组嵌套太深，最多 {n} 层', {n: MAX_DEPTH}));
        }
    }

    /** 一个图层读完：记下占了多少，让出主线程。 */
    async settle (...surfaces: (Surface | undefined)[]): Promise<void> {
        this.tiles += surfaces.reduce((sum, surface) => sum + (surface ? new Set(surface.tiles.values()).size : 0), 0);
        if (this.tiles > MAX_TILES) {
            throw new Error(t('画布太大或图层太多，内存放不下'));
        }
        await this.rest();
    }

    /** 隔一会儿让出主线程。不用 setTimeout：标签页在后台时它一秒才走一次。 */
    async rest (): Promise<void> {
        if (Date.now() - this.rested < 20) {
            return;
        }
        await new Promise<void>(done => {
            const {port1, port2} = new MessageChannel();
            port1.onmessage = () => {
                port1.close();
                done();
            };
            port2.postMessage(0);
        });
        this.rested = Date.now();
    }

    /** 图层的数据坏了就留空，记一笔；别的错误照抛。套在里面的（一层里坏了好几块）只算一次。 */
    async guard (run: () => Promise<void> | void): Promise<void> {
        const before = this.broken;
        try {
            await run();
        } catch (e) {
            if (!(e instanceof Bad)) {
                throw e;
            }
            this.broken++;
        }
        this.broken = Math.min(this.broken, before + 1);
    }

    lost (): string[] {
        return [
            ...(this.broken ? [t('{n} 个图层的数据已损坏，缺失的部分留空', {n: this.broken})] : []),
            ...(this.text ? [t('{n} 个文字图层转成了像素', {n: this.text})] : []),
            ...(this.blend ? [t('{n} 个图层的混合模式换成了相近的', {n: this.blend})] : []),
            ...(this.pass ? [t('图层组里的混合模式改为只作用在组内，颜色可能有差别')] : [])
        ];
    }
}

export const checkCanvas = (width: number, height: number): void => {
    need(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0);
    if (width > MAX_READ_SIDE || height > MAX_READ_SIDE) {
        throw new Error(t('画布太大，边长最多 {n} 像素', {n: MAX_READ_SIDE}));
    }
    if (width * height > MAX_PIXELS) {
        throw new Error(t('画布太大，最多 {n} 百万像素', {n: MAX_PIXELS / 1e6}));
    }
};

export const cleanName = (name: string, n: number): string =>
    // eslint-disable-next-line no-control-regex
    name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) || t('图层 {n}', {n});

/**
 * 整张铺成一个颜色。同样的块共用一份：块写时才复制，画布再大也只占几块的内存。
 */
export const solidSurface = (width: number, height: number, colour: readonly [number, number, number, number]): Surface => {
    const surface = new Surface(width, height);
    const made = new Map<number, Tile>();
    surface.eachTile({x: 0, y: 0, width, height}, (key, x0, y0, x1, y1) => {
        const [w, h] = [x1 - x0, y1 - y0];
        let tile = made.get((w * 1000) + h);
        if (!tile) {
            tile = new Uint8ClampedArray(TILE_PIXELS * 4);
            for (let y = 0; y < h; y++) {
                for (let p = y * TILE * 4, end = p + (w * 4); p < end; p += 4) {
                    tile.set(colour, p);
                }
            }
            made.set((w * 1000) + h, tile);
        }
        surface.tiles.set(key, tile);
    });
    return surface;
};

/** 画布的底色，做成最底下的一层。 */
export const backgroundLayer = (
    width: number, height: number, colour: readonly [number, number, number, number], visible: boolean
): PaintLayer => paintLayer(t('背景', {_: '图层'}), solidSurface(width, height, colour), {visible});

/** 把一块 RGBA 放进图层，全透明的地方不建块。upward 是第一行在最下面。 */
export const paste = (edit: SurfaceEdit, box: Box, data: Uint8Array | Uint8ClampedArray, upward = false): void =>
    edit.surface.eachTile(box, (key, x0, y0, x1, y1) => {
        const bytes = (x1 - x0) * 4;
        const from = (y: number): number =>
            (((upward ? box.y + box.height - 1 - y : y - box.y) * box.width) + x0 - box.x) * 4;
        const seen = (): boolean => {
            for (let y = y0; y < y1; y++) {
                for (let p = from(y) + 3, end = p + bytes; p < end; p += 4) {
                    if (data[p]) {
                        return true;
                    }
                }
            }
            return false;
        };
        if (!seen()) {
            return;
        }
        const tile = edit.writable(key);
        for (let y = y0; y < y1; y++) {
            tile.set(data.subarray(from(y), from(y) + bytes), (((y % TILE) * TILE) + (x0 % TILE)) * 4);
        }
    });

/** 组里带混合模式的图层有没有盖到组内不透明的底子外面：没盖出去，混合只在组内也一样。 */
const spills = (children: readonly Layer[]): boolean => children.some((layer, i) => {
    if (layer.blend === 'normal' || layer.clip || !layer.visible) {
        return false;
    }
    if (layer.kind !== 'paint') {
        return true;
    }
    const under = children.slice(i + 1).filter((l): l is PaintLayer =>
        l.kind === 'paint' && l.visible && !l.clip && !l.mask && l.opacity === 1 && l.blend === 'normal');
    return [...layer.surface.tiles].some(([key, tile]) => {
        const floor = under.map(l => l.surface.tiles.get(key)).filter((f): f is Tile => Boolean(f));
        for (let p = 3; p < tile.length; p += 4) {
            if (tile[p] && !floor.some(f => f[p] === 255)) {
                return true;
            }
        }
        return false;
    });
});

/** 先把上面几层叠好再放下去，和一层层放下去结果一样的混合。 */
const ORDERLESS = new Set<Blend>(['normal', 'multiply', 'screen', 'add', 'darken', 'lighten', 'linearBurn']);

/**
 * 「穿透」的组：组里的混合直接作用到组下面。这里的组总是先自己叠好再放下去，没有对应的。
 * 组里全是同一种混合（一组正片叠底的阴影）时把它给组，结果一样；别的情况按普通的组，盖出去了就记一笔。
 */
export const passBlend = (children: readonly Layer[], intake: Intake): Blend => {
    const seen = children.filter(l => l.visible && !l.clip);
    if (seen.length === 1 || (seen.length && ORDERLESS.has(seen[0].blend) && seen.every(l => l.blend === seen[0].blend))) {
        return seen[0].blend;
    }
    intake.pass ||= spills(children);
    return 'normal';
};

const firstPaint = (layers: readonly Layer[]): PaintLayer | null => {
    for (const layer of layers) {
        const hit = !layer.visible || layer.locked || layer.kind === 'adjust' ? null :
            layer.kind === 'group' ? firstPaint(layer.children) : layer;
        if (hit) {
            return hit;
        }
    }
    return null;
};

export const docFrom = (width: number, height: number, layers: readonly Layer[]): BitmapDoc => {
    const list = layers.length ? layers : [paintLayer(t('图层 {n}', {n: 1}), new Surface(width, height))];
    return {
        width, height, pixel: false, cell: 1, layers: list, active: (firstPaint(list) ?? list[0]).id, palette: [],
        centre: {x: width / 2, y: height / 2}
    };
};

const copySurface = (surface: Surface): Surface => {
    const copy = new Surface(surface.width, surface.height);
    surface.tiles.forEach((tile, key) => copy.tiles.set(key, tile));
    return copy;
};

/** 同一个图层放进好几帧：各帧要有自己的 Surface，不然改一帧会动到别的帧；块照样共用。 */
export const copyLayer = (layer: Layer): Layer => {
    const base = {id: newLayerId(), ...(layer.mask ? {mask: copySurface(layer.mask)} : {})};
    return layer.kind === 'group' ? {...layer, ...base, children: layer.children.map(copyLayer)} :
        layer.kind === 'paint' ? {...layer, ...base, surface: copySurface(layer.surface)} : {...layer, ...base};
};
