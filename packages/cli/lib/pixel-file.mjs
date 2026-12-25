/**
 * Pixel art files, both ways: a PNG that carries its layers, and GIF.
 *
 * The bitmap editor keeps a drawing's layers in a private `gdLR` chunk of the costume's own PNG
 * (packages/editor/src/bitmap/io/source.ts is the reference; packages/editor/src/bitmap/__tests__ reads what this
 * writes). A PNG made here opens in the editor with its layers, palette, grid and rotation centre.
 */
import zlib from 'node:zlib';
import {decodePng} from './image-text.mjs';

const TILE = 256;
const TILE_PIXELS = TILE * TILE;
const REPEAT = 0x80000000;
const LAYERS = 'gdLR';
const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const fail = message => { throw Object.assign(new Error(message), {code: 'E_PIXEL'}); };

const CRC = new Uint32Array(256).map((_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
const crcOf = (bytes, from = 0) => {
    let c = ~from >>> 0;
    for (const byte of bytes) c = CRC[(c ^ byte) & 255] ^ (c >>> 8);
    return ~c >>> 0;
};
const chunk = (type, body) => {
    const out = Buffer.alloc(12 + body.length);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, 'latin1');
    out.set(body, 8);
    out.writeUInt32BE(crcOf(out.subarray(4, 8 + body.length)), 8 + body.length);
    return out;
};
const chunksOf = png => {
    if (png.length < 20 || !png.subarray(0, 8).equals(SIGNATURE)) fail('Not a PNG image');
    const out = [];
    for (let at = 8; at + 12 <= png.length;) {
        const length = png.readUInt32BE(at);
        if (at + 12 + length > png.length) break;
        out.push({type: png.toString('latin1', at + 4, at + 8), body: png.subarray(at + 8, at + 8 + length)});
        at += 12 + length;
    }
    return out;
};
const imageCrc = chunks => chunks.reduce((crc, part) => part.type === 'IDAT' ? crcOf(part.body, crc) : crc, 0);

/* ---- compositing: the same arithmetic as the editor, so the picture equals what it shows for these layers ---- */

const hard = (u, o) => o <= 0.5 ? 2 * u * o : 1 - 2 * (1 - u) * (1 - o);
const MIX = {
    multiply: (u, o) => u * o,
    screen: (u, o) => u + o - u * o,
    overlay: (u, o) => hard(o, u),
    darken: Math.min,
    lighten: Math.max,
    add: (u, o) => Math.min(1, u + o),
    dodge: (u, o) => u === 0 ? 0 : o >= 1 ? 1 : Math.min(1, u / (1 - o)),
    burn: (u, o) => u >= 1 ? 1 : o <= 0 ? 0 : 1 - Math.min(1, (1 - u) / o),
    hard,
    difference: (u, o) => Math.abs(u - o),
    subtract: (u, o) => Math.max(0, u - o)
};
export const BLENDS = ['normal', ...Object.keys(MIX)];

/** Layers, first one on top, as one RGBA picture. */
export const flatten = (layers, width, height) => {
    const out = new Uint8ClampedArray(width * height * 4);
    let base = null, shown = true;
    for (const layer of [...layers].reverse()) {
        if (!layer.clip) { shown = layer.visible !== false; base = layer.pixels; }
        const opacity = layer.opacity ?? 1, mix = MIX[layer.blend];
        if (layer.visible === false || !shown || opacity <= 0) continue;
        for (let p = 0; p < out.length; p += 4) {
            const a = layer.pixels[p + 3] / 255 * opacity * (layer.clip && base ? base[p + 3] / 255 : 1);
            if (a <= 0) continue;
            const back = out[p + 3] / 255, whole = a + back * (1 - a), k = a / whole;
            for (let i = 0; i < 3; i++) {
                let value = layer.pixels[p + i];
                if (back > 0 && mix) value = (1 - back) * value + back * mix(out[p + i] / 255, value / 255) * 255;
                out[p + i] += (value - out[p + i]) * k;
            }
            out[p + 3] = whole * 255;
        }
    }
    return out;
};

/** The smallest box holding every visible pixel, or null for an empty picture. */
export const boundsOf = (pixels, width, height) => {
    let left = width, top = height, right = -1, bottom = -1;
    for (let y = 0, p = 3; y < height; y++) for (let x = 0; x < width; x++, p += 4) {
        if (!pixels[p]) continue;
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
    }
    return right < 0 ? null : {x: left, y: top, width: right - left + 1, height: bottom - top + 1};
};

/** Cut a box out and enlarge every pixel to cell × cell. */
export const enlarge = (pixels, width, box, cell) => {
    const from = new Uint32Array(pixels.buffer, pixels.byteOffset, pixels.length / 4);
    const out = new Uint32Array(box.width * box.height * cell * cell);
    const stride = box.width * cell;
    for (let y = 0; y < box.height; y++) {
        const row = y * cell * stride;
        for (let x = 0; x < box.width; x++) out.fill(from[(y + box.y) * width + x + box.x], row + x * cell, row + (x + 1) * cell);
        for (let k = 1; k < cell; k++) out.copyWithin(row + k * stride, row, row + stride);
    }
    return {width: stride, height: box.height * cell, pixels: new Uint8ClampedArray(out.buffer)};
};

/** @param extra chunks to put before the image data */
export const encodePng = ({width, height, pixels}, extra = []) => {
    const head = Buffer.alloc(13);
    head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 6, 0, 0, 0], 8);
    const raw = Buffer.alloc((width * 4 + 1) * height);
    for (let y = 0; y < height; y++) raw.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
    return Buffer.concat([SIGNATURE, chunk('IHDR', head), ...extra, chunk('IDAT', zlib.deflateSync(raw, {level: 9})), chunk('IEND', Buffer.alloc(0))]);
};

/* ---- the layer chunk ---- */

const tilesOf = (pixels, width, height) => {
    const from = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
    const out = new Map(), columns = Math.ceil(width / TILE);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const value = from[y * width + x];
        if (!(pixels[(y * width + x) * 4 + 3])) continue;
        const key = Math.floor(y / TILE) * columns + Math.floor(x / TILE);
        if (!out.has(key)) out.set(key, new Uint32Array(TILE_PIXELS));
        out.get(key)[y % TILE * TILE + x % TILE] = value;
    }
    return out;
};
const squeeze = tile => {
    const out = [];
    for (let i = 0; i < TILE_PIXELS;) {
        let run = 1;
        while (i + run < TILE_PIXELS && tile[i + run] === tile[i]) run++;
        if (run >= 3) { out.push((run | REPEAT) >>> 0, tile[i]); i += run; continue; }
        const head = out.push(0) - 1, start = i;
        while (i < TILE_PIXELS && !(i + 2 < TILE_PIXELS && tile[i] === tile[i + 1] && tile[i] === tile[i + 2])) out.push(tile[i++]);
        out[head] = i - start;
    }
    return Buffer.from(Uint32Array.from(out).buffer);
};

const plain = layers => layers.length === 1 && layers[0].visible !== false && (layers[0].opacity ?? 1) === 1 &&
    (layers[0].blend ?? 'normal') === 'normal' && !layers[0].clip;

/**
 * A drawing as costume PNG bytes.
 * @param doc {width, height, cell, centre: [x, y], palette: ['#rrggbb'], layers: [{name, pixels, opacity, blend, clip, visible}]},
 *   first layer on top; cell = image pixels per drawn pixel (2 per stage unit)
 * @param options crop: cut the empty border (the stage tests edges against the whole picture); mark: text kept in the file
 */
export const encodeDrawing = (doc, {crop = true, mark = ''} = {}) => {
    const {width, height, cell, layers} = doc;
    const flat = flatten(layers, width, height);
    const box = crop ? boundsOf(flat, width, height) ?? {x: width >> 1, y: height >> 1, width: 1, height: 1} : {x: 0, y: 0, width, height};
    const png = encodePng(enlarge(flat, width, box, cell),
        mark ? [chunk('tEXt', Buffer.from('Gandi\0' + encodeURIComponent(mark), 'latin1'))] : []);
    const single = plain(layers), tiles = [];
    const saved = layers.map((layer, index) => {
        const kept = single ? new Map() : tilesOf(layer.pixels, width, height);
        tiles.push(...kept.values());
        return {id: `l${index + 1}`, kind: 'paint', name: layer.name, visible: layer.visible !== false, locked: false, opacity: layer.opacity ?? 1,
            blend: layer.blend ?? 'normal', clip: Boolean(layer.clip), keepAlpha: false, reference: false, tiles: [...kept.keys()]};
    });
    const head = Buffer.from(JSON.stringify({width, height, pixel: true, cell, active: 'l1', palette: doc.palette ?? [],
        centre: {x: doc.centre[0], y: doc.centre[1]}, flat: single ? {x: box.x, y: box.y} : null, layers: saved}));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(head.length);
    const packed = zlib.deflateSync(Buffer.concat([length, head, ...tiles.map(squeeze)]), {level: 9});
    const stamp = Buffer.alloc(6);
    stamp[0] = 1; stamp.writeUInt32BE(imageCrc(chunksOf(png)), 1); stamp[5] = 1;
    return Buffer.concat([png.subarray(0, png.length - 12), chunk(LAYERS, Buffer.concat([stamp, packed])), png.subarray(png.length - 12)]);
};

/** The text encodeDrawing was told to keep, or null. The editor drops it as soon as someone draws on the costume. */
export const markOf = png => {
    const found = chunksOf(png).find(part => part.type === 'tEXt' && part.body.toString('latin1', 0, 6) === 'Gandi\0');
    return found ? decodeURIComponent(found.body.toString('latin1', 6)) : null;
};

/** Layers saved in a costume PNG by the editor or encodeDrawing; null when it has none (or the picture was changed since). */
export const decodeDrawing = png => {
    const chunks = chunksOf(png), found = chunks.find(part => part.type === LAYERS);
    if (!found || found.body.length < 10 || found.body[0] !== 1 || found.body.readUInt32BE(1) !== imageCrc(chunks)) return null;
    const raw = found.body[5] ? zlib.inflateSync(found.body.subarray(6)) : found.body.subarray(6);
    const size = raw.readUInt32BE(0);
    const head = JSON.parse(raw.toString('utf8', 4, 4 + size));
    const words = new Uint32Array(Uint8Array.from(raw.subarray(4 + size)).buffer);
    const {width, height} = head, columns = Math.ceil(width / TILE);
    let at = 0;
    const paint = keys => {
        const out = new Uint32Array(width * height);
        for (const key of keys ?? []) {
            const left = key % columns * TILE, top = Math.floor(key / columns) * TILE;
            for (let i = 0; i < TILE_PIXELS;) {
                const word = words[at++], run = word & 0x7fffffff;
                if (!run || i + run > TILE_PIXELS) fail('The layers in this PNG are damaged');
                for (let k = 0; k < run; k++) {
                    const x = left + (i + k) % TILE, y = top + Math.floor((i + k) / TILE);
                    if (x < width && y < height) out[y * width + x] = words[word >= REPEAT ? at : at + k];
                }
                at += word >= REPEAT ? 1 : run;
                i += run;
            }
        }
        return new Uint8ClampedArray(out.buffer);
    };
    const load = saved => {
        const {maskTiles, tiles, children, ...layer} = saved;
        if (maskTiles) layer.mask = paint(maskTiles);
        return layer.kind === 'group' ? {...layer, children: children.map(load)} : layer.kind === 'paint' ? {...layer, pixels: paint(tiles)} : layer;
    };
    const layers = head.layers.map(load);
    if (head.flat) {
        // a single plain layer is stored once, as the picture itself
        const image = decodePng(png), {cell, flat} = head, from = new Uint32Array(Uint8Array.from(image.pixels).buffer);
        const to = new Uint32Array(layers[0].pixels.buffer);
        for (let y = 0; y < image.height / cell; y++) for (let x = 0; x < image.width / cell; x++) {
            if (x + flat.x < width && y + flat.y < height) to[(y + flat.y) * width + x + flat.x] = from[y * cell * image.width + x * cell];
        }
    }
    return {...head, centre: [head.centre.x, head.centre.y], layers};
};

/* ---- GIF ---- */

const lzw = (indexes, bits) => {
    const out = [], clear = 1 << bits;
    let size = bits + 1, next = clear + 2, table = new Map(), held = 0, count = 0;
    const put = code => {
        held |= code << count;
        for (count += size; count >= 8; count -= 8) { out.push(held & 255); held >>>= 8; }
    };
    put(clear);
    let prefix = indexes[0];
    for (let i = 1; i < indexes.length; i++) {
        const key = prefix << 8 | indexes[i], hit = table.get(key);
        if (hit !== undefined) { prefix = hit; continue; }
        put(prefix);
        if (next < 4096) {
            table.set(key, next);
            if (next++ === 1 << size && size < 12) size++;
        } else { put(clear); table = new Map(); next = clear + 2; size = bits + 1; }
        prefix = indexes[i];
    }
    put(prefix); put(clear + 1);
    if (count) out.push(held & 255);
    return out;
};

/** @param frames [{width, height, pixels, seconds}] all one size; at most 255 colours in a frame */
export const encodeGif = (frames, loop = true) => {
    const [{width, height}] = frames;
    const out = [...Buffer.from('GIF89a'), width & 255, width >> 8, height & 255, height >> 8, 0x70, 0, 0];
    if (loop) out.push(0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0);
    for (const {pixels, seconds} of frames) {
        const colours = new Map(), indexes = new Uint8Array(width * height);
        for (let i = 0; i < indexes.length; i++) {
            if (pixels[i * 4 + 3] < 128) continue; // 0 is transparent
            const key = pixels[i * 4] << 16 | pixels[i * 4 + 1] << 8 | pixels[i * 4 + 2];
            if (!colours.has(key)) colours.set(key, colours.size + 1);
            if (colours.size > 255) fail('A GIF frame holds at most 255 colours; use --preview FILE.png instead');
            indexes[i] = colours.get(key);
        }
        const bits = Math.max(2, Math.ceil(Math.log2(colours.size + 1)));
        const table = new Uint8Array(3 << bits);
        for (const [key, index] of colours) table.set([key >> 16, key >> 8 & 255, key & 255], index * 3);
        const delay = Math.max(2, Math.round(seconds * 100));
        out.push(0x21, 0xf9, 4, 0x09, delay & 255, delay >> 8, 0, 0,
            0x2c, 0, 0, 0, 0, width & 255, width >> 8, height & 255, height >> 8, 0x80 | bits - 1);
        for (const byte of table) out.push(byte);
        out.push(bits);
        const data = lzw(indexes, bits);
        for (let at = 0; at < data.length; at += 255) {
            const part = data.slice(at, at + 255);
            out.push(part.length, ...part);
        }
        out.push(0);
    }
    out.push(0x3b);
    return Buffer.from(out);
};
