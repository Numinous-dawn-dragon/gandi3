import {GroupLayer, Layer, newLayerId, paintLayer} from '../../model/doc';
import {Surface, SurfaceEdit} from '../../model/surface';
import {BLENDS, Notes, straighten} from './sai2';
import {Pt, Reader, drawLine, smoothed} from './saiLine';
import {Drawing} from './types';
import {Intake, checkCanvas, cleanName, docFrom, need, passBlend, paste, solidSurface} from './unpack';

/**
 * 老版 PaintTool SAI 的 .sai。
 *
 * 整个文件是一个加密的小文件系统：4096 字节一块，每 512 块的第一块是表，记着后面各块的校验和、下一块是谁；校验和同时是
 * 那一块的密钥。里面 /canvas 是画布，/laytbl 从下到上列出图层，/layers/ 是图层，/sublayers/ 是蒙版。
 * 像素是 32 见方的小块，16 位、预乘，高低字节分开各自压缩。
 *
 * 移植自 libsai（Copyright 2017-2023 Wunkolo）和 sumi（Copyright 2026 Congyue Mao），都是 MIT，见仓库的 COPYRIGHT.md。
 */

const KEYS = Uint32Array.from([
    '9913d29e83f58d3dd0be152686442eb77ec69bfb89d75f64fb51b239ff097c56a206ef1e973d668dc383770d1cb4cceb36f7108b40336bcd84d123bdafef5df3',
    '90326747cbffa8dd25b94703d7c5a4bae40a17a0eadae6f26b73825076ecf24a6f2746cc9bf95e241eca68c5e71c59297817e56c2f99c471395a32b961438343',
    '5e3e4f8880a9332c1879c69f7a03d35412e89720f980448e03643576963c1d7bbbed01d6c512a6b151cb492b44badec9b2d54bc14e7c28931531c9a343a32ca5',
    '55b25a8770d9fa79ef5b4ae38ae7f495923a85051d92650cc94a9a5c27d4bb141372a9f70c19a7fe64fa1a53f1a2eb6d9feb910f4ce10c4e208256017dfc98c4',
    'a046c8088e90e7be601de357f360f37c00cd6f77cc6ab9d424cc4e78ab1e0bfc6a8bc585fd70abf0d4a752611abf583445dcfe175f67e136948fd91565ad9ef5',
    '81ab20e9d36eaf420f7f45c71bae72d9be116ac6df58b4d53f0b960ec2613f98b065f8b06259f975c49aee84297189630b6d991d09cf7a37692a6df867b68b02',
    '2e10dbc26c34e93ca84b50a1ac6fc0bb5ca6184c34e4618342b379a979883ab60875092135af2b19f7aa886a49f281d3a176805914568cfd8b3625f63e1b2d9d',
    'f60e14ce1157270adb5c7eb3738a0afa19c248e5590cbd627b37c312fc00b148d808cf07d6bd1c82bd50f1d891dea3b8fa86b340f5df2a809a7bea6e1720b8f1',
    'ed94a56bbf02be280d419fa8073b4dbc829e3144029f43e171e6d51fa9381f09583075e0e398d789f0e3110675073eb55704863e6ef1043bbc407f338dbcfb25',
    '886c8f225af4dd7a2ceaca358fc969dc9db8d6b4c65edc2fe60f93160a84519a3a294011dcf3063f41621623228cb75b28e9d166ae631b7f06d8c267da693c94',
    '54a5e8607c2170f4f2e294cb5b77a0f9b91522a6ec54950010dd78a73823e45877d3635a018e3069e039d055d5c341bf9c2400ea85c0a1d166059c860416ff1a',
    'e27e05c8b19c4c2dfe4df58fd2f0ce2a32e013c0eed637d7e9fec1e8a4890dcaf41803137291738ce1b053a29801267e2da15bdbadc4da4fcf95d474c0265781',
    '1f226ceda74729523c5f0273c152ba68dd66f09b93c7edcf4f1474043193425d26b5768a0e683b2e952fdf302a6bae46a3559270b781d897eb4ecb51de49394d',
    '483f629c2153845eb40d64e247db0ed0302d8e4b4bf8125f2bd2b0ac3dc836ecc7871965b64c5cde9ea8bc27d18534903b42ec6f63a4fd91aa289d184d2b1e49',
    'b8a060adb5f6c7996d1f7d1cba8daae6e51a0fc3d94890e7167df6d2879bcd415096ac1b05acb5da375d24ee7f2eb6aaa535f738cad0ad10f8456e3a23fd5492',
    'b374553253c1a272469dfcdfe897bf7da6bbe2ae68ce38af5d783d0b524f21e44a257b31ce7a07b2562ce04533b708a48cee8aefc8fb71ff74e52fabcdb18796'
].join('').match(/.{8}/g) ?? [], word => parseInt(word, 16));

/** 一个状态对应的密钥，加密和解密一样。 */
export const keyOf = (state: number): number => ((KEYS[state & 255] + KEYS[(state >>> 8) & 255] + KEYS[(state >>> 16) & 255] +
    KEYS[state >>> 24]) ^ state) >>> 0;

/** 校验和同时是密钥；表自己的那一项不算在内。 */
export const checksum = (words: Uint32Array, from = 0): number => {
    let sum = 0;
    for (let i = from; i < words.length; i++) {
        sum = ((sum << 1) | (sum >>> 31)) ^ words[i];
    }
    return (sum | 1) >>> 0;
};

type Version = 0 | 1 | 2;

/** 三个版本的加密略有不同：最早的两种只加密一部分表。 */
const decrypt = (words: Uint32Array, version: Version, block: number, table: boolean, sum: number): void => {
    if (table && version < 2 && block % (version ? 512 : 4096)) {
        return;
    }
    let state = (table || version === 2 ? block + sum : sum) >>> 0;
    for (let i = 0; i < words.length; i++) {
        const cipher = words[i];
        const key = keyOf(state);
        const mixed = key ^ cipher;
        words[i] = table && version < 2 ? (mixed << 16) | (mixed >>> 16) : cipher - key;
        state = (version === 2 ? cipher + key : cipher) >>> 0;
    }
};

const MAX_FILE = 512 * 1024 * 1024;
const RECORD = 64;

class Archive {
    private readonly bytes: Uint8Array;
    private readonly version: Version;
    private readonly size: number;
    private table: Uint32Array = new Uint32Array(0);
    private tableAt = -1;
    private readonly folders = new Map<string, Map<string, {first: number; size: number}>>();
    private readonly root: {first: number; size: number};

    constructor (bytes: Uint8Array) {
        this.bytes = bytes;
        for (const version of [1, 2, 0] as const) {
            const probe = this.words(0, 16);
            decrypt(probe, version, 0, true, 0);
            const size = probe[1];
            if (size < 128 || size > 4096 || size & (size - 1) || bytes.length < size * 2) {
                continue;
            }
            const head = this.words(size, 128);
            decrypt(head, version, 1, false, probe[2]);
            if (new TextDecoder().decode(new Uint8Array(head.buffer, 8, 8)) === `VFS-000${version}`) {
                [this.version, this.size] = [version, size];
                this.root = {first: head[26], size: head[27]};
                return;
            }
        }
        need(false);
        throw new Error();
    }

    private words (at: number, length: number): Uint32Array {
        need(at + length <= this.bytes.length);
        return new Uint32Array(this.bytes.slice(at, at + length).buffer);
    }

    /** 解一块写进 out，返回下一块是谁。 */
    private block (id: number, out: Uint8Array, at: number): number {
        const slot = id % (this.size / 8);
        need(slot);
        if (this.tableAt !== id - slot) {
            this.table = this.words((id - slot) * this.size, this.size);
            decrypt(this.table, this.version, id - slot, true, 0);
            need(this.table[0] === checksum(this.table, 1));
            this.tableAt = id - slot;
        }
        const words = this.words(id * this.size, this.size);
        decrypt(words, this.version, id, false, this.table[slot * 2]);
        need(checksum(words) === this.table[slot * 2]);
        out.set(new Uint8Array(words.buffer, 0, Math.min(this.size, out.length - at)), at);
        return this.table[(slot * 2) + 1];
    }

    private contents ({first, size}: {first: number; size: number}): Uint8Array {
        need(size <= MAX_FILE && size <= this.bytes.length);
        const out = new Uint8Array(size);
        // 坏文件里的链可能绕成圈；要写满 size 才停，所以不会没完。
        for (let at = 0, id = first; at < size; at += this.size) {
            need(id > 1);
            id = this.block(id, out, at);
        }
        return out;
    }

    private folder (name: string): Map<string, {first: number; size: number}> {
        let files = this.folders.get(name);
        if (!files) {
            files = new Map();
            const where = name ? this.folder('').get(name) : this.root;
            const list = where ? this.contents(where) : new Uint8Array(0);
            for (let at = 0; at + RECORD <= list.length; at += RECORD) {
                const r = new Reader(list.subarray(at, at + RECORD));
                if (r.u32()) {
                    const text = String.fromCharCode(...r.take(32));
                    r.take(4);
                    files.set(text.slice(0, `${text}\0`.indexOf('\0')), {first: r.u32(), size: r.u32()});
                }
            }
            this.folders.set(name, files);
        }
        return files;
    }

    file (name: string, folder = ''): Uint8Array | null {
        const found = this.folder(folder).get(name);
        return found ? this.contents(found) : null;
    }
}

/** 名字按画画那台电脑的系统编码写。日文里的假名按 GBK 也读得通，读出来是一串怪字，所以先看有没有假名。 */
export const nameOf = (bytes: Uint8Array): string => {
    const end = bytes.indexOf(0);
    const own = end < 0 ? bytes : bytes.subarray(0, end);
    const read = (encoding: string): string | null => {
        try {
            return new TextDecoder(encoding, {fatal: true}).decode(own);
        } catch {
            return null;
        }
    };
    const japanese = read('shift_jis');
    return read('utf-8') ?? (japanese && /[\u3041-\u30fe]/.test(japanese) && !/[\uff61-\uff9f]/.test(japanese) ? japanese :
        read('gbk') ?? japanese ?? read('big5') ?? '');
};

/** 标记在文件里是倒着写的。 */
const tagOf = (r: Reader): string => String.fromCharCode(...r.take(4).slice().reverse()).replace(/[\0 ]+$/, '');

interface Entry {
    kind: number;
    id: number;
    x: number;
    y: number;
    width: number;
    height: number;
    opacity: number;
    visible: boolean;
    keepAlpha: boolean;
    clip: boolean;
    blend: string;
    name: string;
    folder: number;
    owner: number;
    maskOn: boolean;
    dressed: boolean;
    rest: Reader;
}

const [PAINT, PEN, MASK, FOLDER] = [3, 5, 6, 8];

const entryOf = (bytes: Uint8Array): Entry => {
    const r = new Reader(bytes);
    const entry: Entry = {
        kind: r.u32(), id: r.u32(), x: r.i32() - 8, y: r.i32() - 8, width: r.u32(), height: r.u32(),
        opacity: (r.take(4), Math.min(100, r.u8()) / 100), visible: r.u8() !== 0, keepAlpha: r.u8() !== 0, clip: r.u8() !== 0,
        blend: (r.take(1), tagOf(r)), name: '', folder: 0, owner: 0, maskOn: true, dressed: false, rest: r
    };
    entry.dressed = entry.blend === 'cbin';
    for (let tag = tagOf(r); tag; tag = tagOf(r)) {
        const body = r.take(r.u32());
        const part = new Reader(body);
        if (tag === 'name') {
            entry.name = nameOf(body);
        } else if (tag === 'pfid') {
            entry.folder = part.u32();
        } else if (tag === 'plid') {
            entry.owner = part.u32();
        } else if (tag === 'lmfl') {
            entry.maskOn = (part.u32() & 2) !== 0;
        } else if (tag === 'texn') {
            entry.dressed ||= body.length > 0 && body[0] !== 0;
        } else if (tag === 'peff') {
            entry.dressed ||= part.u8() === 1;
        }
    }
    return entry;
};

const BLOCK = 32;
const CELLS = BLOCK * BLOCK;
/** 16 位的 1 是 0xff80，也就是 255.5。 */
const ONE = 0xff80;

/** 一个字节一个字节地压：负数是重复，正数是照抄。 */
const unrun = (src: Uint8Array, out: Uint8Array): void => {
    let i = 0;
    for (let o = 0; o < CELLS;) {
        need(i < src.length);
        const control = src[i++];
        const count = (control < 128 ? control : 256 - control) + 1;
        need(o + count <= CELLS && i + (control < 128 ? count : 1) <= src.length);
        if (control < 128) {
            out.set(src.subarray(i, i + count), o);
            i += count;
        } else {
            out.fill(src[i++], o, o + count);
        }
        o += count;
    }
};

const pixels = async (entry: Entry, mask: boolean, edit: SurfaceEdit, intake: Intake): Promise<void> => {
    const {rest: r, x, y, width, height} = entry;
    need(width % BLOCK === 0 && height % BLOCK === 0 && width <= 200000 && height <= 200000);
    const [columns, rows] = [width / BLOCK, height / BLOCK];
    // 先是一张格子表，写着哪些小块有东西。
    const grid = r.take(columns * rows);
    const [block, plane, rgba] = [new Uint16Array(CELLS * 4), new Uint8Array(CELLS), new Uint8ClampedArray(CELLS * 4)];
    for (const [i, used] of grid.entries()) {
        if (!used) {
            continue;
        }
        block.fill(0);
        // 图层先高字节后低字节，蒙版反过来。
        for (const shift of mask ? [0, 8] : [8, 0]) {
            for (let c = mask ? 3 : 0; c < 4; c++) {
                unrun(r.take(r.u16()), plane);
                for (let p = 0; p < CELLS; p++) {
                    block[(p * 4) + c] |= plane[p] << shift;
                }
            }
        }
        const box = {x: x + ((i % columns) * BLOCK), y: y + (Math.floor(i / columns) * BLOCK), width: BLOCK, height: BLOCK};
        if (mask) {
            // 它记的是露出多少，我们记遮住多少。
            for (let p = 3; p < rgba.length; p += 4) {
                rgba[p] = 255 - (Math.min(0x4000, block[p]) * 255 / 0x4000);
            }
            edit.write(box, rgba);
        } else {
            straighten(block, ONE, rgba);
            paste(edit, box, rgba);
        }
        // eslint-disable-next-line no-await-in-loop
        await intake.rest();
    }
};

const pen = async ({rest: r}: Entry, edit: SurfaceEdit, intake: Intake): Promise<void> => {
    while (r.u32()) {
        const [step, count] = [r.u32(), r.u32()];
        need(step >= 15 && step <= 64 && count <= 100000);
        const [hardness, size, density] = [r.u32(), r.i32() / 65536, r.i32() / 256];
        r.take(5);
        const pressed = r.u8() !== 0;
        const [blue, green, red] = [r.u16(), r.u16(), r.u16()].map(v => Math.min(255, v * 255 / ONE));
        r.take(2);
        for (let tag = r.u32(); tag; tag = r.u32()) {
            r.take(r.u32());
        }
        const nodes = Array.from({length: count}, () => {
            const n = new Reader(r.take(step));
            const at: Pt = [(n.i32() / 65536) - 8, (n.i32() / 65536) - 8];
            const weight = n.i32() / 65536;
            return {at, weight: pressed ? Math.min(2, Math.max(0, weight)) : 1, sharp: n.u16() === 0};
        });
        const handles = smoothed(nodes.map(n => n.at), nodes.map(n => n.sharp));
        drawLine(edit, {
            nodes: nodes.map(({at, weight}, i) => ({at, weight, ...handles[i], density: 1, marks: []})), closed: false,
            size: Math.min(5000, Math.max(0, size)), hardness: [0, 1, 3, 4][Math.min(3, hardness)], colour: [red, green, blue],
            opacity: Math.min(1, Math.max(0, density))
        });
        // eslint-disable-next-line no-await-in-loop
        await intake.rest();
    }
};

export const read = async (bytes: Uint8Array): Promise<Drawing> => {
    const archive = new Archive(bytes);
    const canvas = new Reader(archive.file('canvas') ?? new Uint8Array(0));
    canvas.u32();
    const [width, height] = [canvas.u32(), canvas.u32()];
    checkCanvas(width, height);
    const intake = new Intake();
    const notes = new Notes();
    /** 用到哪个再解哪个：坏了一个图层，别的照读，也不用全放在内存里。 */
    const listOf = (table: string, folder: string): (() => Entry)[] => {
        const list = archive.file(table);
        const r = new Reader(list ?? new Uint8Array(4));
        const count = r.u32();
        need(count <= 4096);
        return Array.from({length: count}, () => {
            const id = r.u32();
            r.take(4);
            return () => entryOf(archive.file(id.toString(16).padStart(8, '0'), folder) ?? new Uint8Array(0));
        });
    };

    const masks = new Map<number, {mask: Surface; maskOff: boolean}>();
    for (const load of listOf('subtbl', 'sublayers')) {
        await intake.guard(async () => {
            const entry = load();
            if (entry.kind === MASK && entry.owner) {
                const mask = solidSurface(width, height, [0, 0, 0, 255]);
                const edit = new SurfaceEdit(mask);
                await pixels(entry, true, edit, intake);
                edit.commit();
                await intake.settle(mask);
                masks.set(entry.owner, {mask, maskOff: !entry.maskOn});
            }
        });
    }

    /** 组还没装东西的时候先记着，等都读完再套起来。 */
    const inside = new Map<number, {entry: Entry; layer: Layer}[]>();
    const folders = new Set<number>([0]);
    let n = 0;
    for (const load of listOf('laytbl', 'layers')) {
        n++;
        await intake.guard(async () => {
            const entry = load();
            const {kind, id, blend} = entry;
            if (kind !== PAINT && kind !== PEN && kind !== FOLDER) {
                notes.other++;
                return;
            }
            intake.enter(0);
            intake.blend += BLENDS[blend] || entry.dressed ? 0 : 1;
            notes.effect += entry.dressed ? 1 : 0;
            const base = {
                name: cleanName(entry.name, n), visible: entry.visible, locked: false, opacity: entry.opacity, blend: BLENDS[blend] ?? 'normal',
                clip: entry.clip, ...masks.get(id)
            };
            let layer: Layer;
            if (kind === FOLDER) {
                folders.add(id);
                layer = {...base, id: newLayerId(), kind: 'group', children: []};
            } else {
                const surface = new Surface(width, height);
                const edit = new SurfaceEdit(surface);
                notes.line += kind === PEN ? 1 : 0;
                await intake.guard(() => (kind === PEN ? pen(entry, edit, intake) : pixels(entry, false, edit, intake)));
                edit.commit();
                await intake.settle(surface);
                layer = paintLayer(base.name, surface, {...base, keepAlpha: entry.keepAlpha});
            }
            const list = inside.get(entry.folder);
            if (list) {
                list.push({entry, layer});
            } else {
                inside.set(entry.folder, [{entry, layer}]);
            }
        });
    }
    // 表里从下到上，我们从上到下。
    const nest = (id: number, depth: number): Layer[] => (inside.get(id) ?? []).map(({entry, layer}) => {
        if (layer.kind !== 'group') {
            return layer;
        }
        need(depth < 16);
        const children = nest(entry.id, depth + 1);
        const group: GroupLayer = {...layer, children};
        group.blend = entry.blend === 'pass' ? passBlend(children, intake) : group.blend;
        return group;
    }).reverse();
    const layers = [...inside.keys()].filter(id => !folders.has(id)).flatMap(id => nest(id, 1)).concat(nest(0, 0));
    return {
        frames: [docFrom(width, height, layers)], durations: [], clips: [], lost: [...intake.lost(), ...notes.lost()]
    };
};
