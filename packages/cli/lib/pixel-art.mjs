/**
 * Drawing pixel art with code: what a *.pixel.mjs script gets (gandi guide pixel).
 *
 * A layer is a grid of RGBA pixels with tools that work the way pixel artists do: hard edges, whole pixels, shapes with an
 * optional outline, shading along a ramp, drawing only on what is already there. Nothing is anti-aliased.
 * Coordinates start at the top-left pixel, y down; fractions are rounded, so sin() can drive a position directly.
 */
import {BLENDS, boundsOf} from './pixel-file.mjs';

const fail = message => { throw Object.assign(new Error(message), {code: 'E_PIXEL'}); };
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

export const PALETTES = Object.fromEntries(Object.entries({
    pico8: '000000 1d2b53 7e2553 008751 ab5236 5f574f c2c3c7 fff1e8 ff004d ffa300 ffec27 00e436 29adff 83769c ff77a8 ffccaa',
    sweetie16: '1a1c2c 5d275d b13e53 ef7d57 ffcd75 a7f070 38b764 257179 29366f 3b5dc9 41a6f6 73eff7 f4f4f4 94b0c2 566c86 333c57',
    endesga32: 'be4a2f d77643 ead4aa e4a672 b86f50 733e39 3e2731 a22633 e43b44 f77622 feae34 fee761 63c74d 3e8948 265c42 193c3e 124e89 0099db 2ce8f5 ffffff c0cbdc 8b9bb4 5a6988 3a4466 262b44 181425 ff0044 68386c b55088 f6757a e8b796 c28569',
    gameboy: '0f380f 306230 8bac0f 9bbc0f'
}).map(([name, list]) => [name, list.split(' ').map(hex => '#' + hex)]));

const hex2 = value => Math.round(clamp(value, 0, 255)).toString(16).padStart(2, '0');
export const toHex = ([r, g, b, a = 255]) => `#${hex2(r)}${hex2(g)}${hex2(b)}${a >= 255 ? '' : hex2(a)}`;
export const parseHex = text => {
    const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(text);
    if (!match) return null;
    const hex = match[1].length === 3 ? [...match[1]].map(ch => ch + ch).join('') : match[1];
    return [0, 2, 4, 6].map(i => i < hex.length ? parseInt(hex.slice(i, i + 2), 16) : 255);
};
const toHsl = ([r, g, b]) => {
    r /= 255; g /= 255; b /= 255;
    const high = Math.max(r, g, b), low = Math.min(r, g, b), l = (high + low) / 2, span = high - low;
    if (!span) return [0, 0, l];
    const h = high === r ? (g - b) / span + (g < b ? 6 : 0) : high === g ? (b - r) / span + 2 : (r - g) / span + 4;
    return [h * 60, span / (1 - Math.abs(2 * l - 1)), l];
};
const fromHsl = ([h, s, l]) => {
    const a = clamp(s, 0, 1) * Math.min(l, 1 - l);
    const at = n => { const k = (n + h / 30 + 24) % 12; return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255); };
    return [at(0), at(8), at(4), 255];
};
/** One step lighter (n > 0) or darker the way painters do it: lights lean to yellow, shadows to blue. */
const shift = (rgba, n) => {
    const [h, s, l] = toHsl(rgba), goal = n > 0 ? 60 : 240, turn = ((goal - h + 540) % 360) - 180;
    const next = fromHsl([(h + clamp(turn, -12, 12) * Math.min(1, Math.abs(n)) + 360) % 360, s * (n > 0 ? 0.98 : 1.03), clamp(l + n * 0.11, 0.03, 0.97)]);
    next[3] = rgba[3];
    return next;
};

const hash = (x, y, seed) => {
    let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
    h = Math.imul(h ^ h >>> 13, 1103515245);
    return ((h ^ h >>> 16) >>> 0) / 4294967296;
};
const smooth = t => t * t * (3 - 2 * t);
/** Value noise, 0..1. size = pixels per blob; wrap = [w, h] makes it tile seamlessly (w and h multiples of size). */
export const noise = (x, y, {size = 8, seed = 1, octaves = 2, wrap = null} = {}) => {
    let sum = 0, weight = 0;
    for (let o = 0, step = size, part = 1; o < octaves && step >= 1; o++, step /= 2, part /= 2) {
        const u = x / step, v = y / step, i = Math.floor(u), j = Math.floor(v), fx = smooth(u - i), fy = smooth(v - j);
        const [w, h] = wrap ? wrap.map(n => Math.max(1, Math.round(n / step))) : [0, 0];
        const at = (a, b) => hash(w ? ((a % w) + w) % w : a, h ? ((b % h) + h) % h : b, seed + o);
        const top = at(i, j) * (1 - fx) + at(i + 1, j) * fx, low = at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx;
        sum += (top * (1 - fy) + low * fy) * part; weight += part;
    }
    return sum / weight;
};

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
/** Ordered dithering: which of the two neighbouring steps this pixel takes. at is 0..1 along the ramp. */
const stepOf = (at, count, x, y, dither) => {
    const place = clamp(at, 0, 1) * (count - 1);
    const threshold = 0.5 + ((BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16 - 0.5) * dither;
    return clamp(Math.floor(place) + (place % 1 > threshold ? 1 : 0), 0, count - 1);
};

const lineOf = (x0, y0, x1, y1) => {
    [x0, y0, x1, y1] = [x0, y0, x1, y1].map(Math.round);
    const out = [], dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
    for (let error = dx + dy; ;) {
        out.push([x0, y0]);
        if (x0 === x1 && y0 === y1) return out;
        const twice = 2 * error;
        if (twice >= dy) { error += dy; x0 += sx; }
        if (twice <= dx) { error += dx; y0 += sy; }
    }
};

// 3 wide, 5 high, one octal digit per row
const FONT = Object.fromEntries(('A25755 B65656 C34443 D65556 E74647 F74644 G34553 H55755 I72227 J11152 K55655 L44447 M57755 N65555 O25552 P65644 Q25563 ' +
    'R65655 S34216 T72222 U55557 V55552 W55775 X55255 Y55222 Z71247 025552 126227 261247 361216 455711 574616 634652 771222 825252 925316 ' +
    '!22202 ?61202 .00002 ,00024 :02020 -00700 +02720 =07070 /11244 *52525 %51245 (12221 )42224 <12421 >42124 \'22000 "55000 #57575 &25253').split(' ')
    .map(item => [item[0], [...item.slice(1)].map(Number)]));

const SIDES = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const AROUND = [...SIDES, [1, 1], [-1, 1], [1, -1], [-1, -1]];

export class Layer {
    #kit; #only = null;
    constructor (kit, width, height, name = '', options = {}) {
        this.#kit = kit;
        this.width = width; this.height = height; this.name = name;
        this.opacity = options.opacity ?? 1; this.blend = options.blend ?? 'normal';
        this.clip = Boolean(options.clip); this.visible = options.visible !== false;
        this.wrap = Boolean(options.wrap);
        if (!BLENDS.includes(this.blend)) fail(`Unknown blend "${this.blend}"; use ${BLENDS.join(', ')}`);
        this.pixels = new Uint8ClampedArray(width * height * 4);
    }

    /* ---- single pixels ---- */

    #at (x, y) {
        x = Math.round(x); y = Math.round(y);
        if (this.wrap) { x = ((x % this.width) + this.width) % this.width; y = ((y % this.height) + this.height) % this.height; }
        return x < 0 || y < 0 || x >= this.width || y >= this.height ? -1 : (y * this.width + x) * 4;
    }
    #put (x, y, rgba) {
        const at = this.#at(x, y);
        if (at >= 0 && (!this.#only || this.#only(at / 4))) this.pixels.set(rgba, at);
    }
    has (x, y) { const at = this.#at(x, y); return at >= 0 && this.pixels[at + 3] > 0; }
    /** '#rrggbb', or null where nothing is drawn. */
    get (x, y) { const at = this.#at(x, y); return at >= 0 && this.pixels[at + 3] ? toHex(this.pixels.subarray(at, at + 4)) : null; }
    set (x, y, colour) { this.#put(x, y, this.#kit.rgba(colour)); return this; }
    erase (x, y, width = 1, height = 1) { return this.rect(x, y, width, height, null); }
    clear () { return this.each(() => null); }
    bounds () { return boundsOf(this.pixels, this.width, this.height); }
    /** draw(x, y, colour) for every pixel; return a colour, null to erase, undefined to leave it. */
    each (draw) {
        const from = this.pixels.slice();
        for (let y = 0; y < this.height; y++) for (let x = 0; x < this.width; x++) {
            const at = (y * this.width + x) * 4;
            const next = draw(x, y, from[at + 3] ? toHex(from.subarray(at, at + 4)) : null);
            if (next !== undefined) this.#put(x, y, this.#kit.rgba(next));
        }
        return this;
    }

    /* ---- limits ---- */

    #limit (test, draw) {
        const before = this.#only;
        this.#only = before ? at => before(at) && test(at) : test;
        try { draw(this); } finally { this.#only = before; }
        return this;
    }
    /** Everything draw() does lands only on pixels that are already drawn, here or on another layer. */
    inside (draw, other = this) {
        const kept = other.pixels.slice();
        return this.#limit(at => kept[at * 4 + 3] > 0, draw);
    }
    /** Everything draw() does lands only on empty pixels: painting behind. */
    behind (draw) {
        const kept = this.pixels.slice();
        return this.#limit(at => !kept[at * 4 + 3], draw);
    }
    within (x, y, width, height, draw) {
        return this.#limit(at => {
            const px = at % this.width, py = Math.floor(at / this.width);
            return px >= x && py >= y && px < x + width && py < y + height;
        }, draw);
    }

    /* ---- shapes: fill colour (undefined = none, null = erase), then an optional outline colour inside the edge ---- */

    #shape (x0, y0, x1, y1, inside, fill, line) {
        const body = fill === undefined ? null : this.#kit.rgba(fill), edge = line === undefined || line === null ? null : this.#kit.rgba(line);
        // beyond the canvas there is nothing to do, except in wrapped drawings
        if (!this.wrap) { x0 = Math.max(x0, 0); y0 = Math.max(y0, 0); x1 = Math.min(x1, this.width - 1); y1 = Math.min(y1, this.height - 1); }
        for (let y = Math.floor(y0); y <= y1; y++) for (let x = Math.floor(x0); x <= x1; x++) {
            if (!inside(x, y)) continue;
            const rim = edge && SIDES.some(([dx, dy]) => !inside(x + dx, y + dy));
            if (rim || body) this.#put(x, y, rim ? edge : body);
        }
        return this;
    }
    rect (x, y, width, height, fill, line) {
        [x, y, width, height] = [x, y, width, height].map(Math.round);
        return this.#shape(x, y, x + width - 1, y + height - 1, (px, py) => px >= x && py >= y && px < x + width && py < y + height, fill, line);
    }
    /** Fills the box exactly: width × height pixels. */
    oval (x, y, width, height, fill, line) {
        [x, y, width, height] = [x, y, width, height].map(Math.round);
        const rx = width / 2, ry = height / 2;
        return this.#shape(x, y, x + width - 1, y + height - 1, (px, py) => {
            if (px < x || py < y || px >= x + width || py >= y + height) return false;
            const u = (px + 0.5 - x - rx) / rx, v = (py + 0.5 - y - ry) / ry;
            return u * u + v * v <= (Math.min(width, height) > 4 ? 1 : 1.12);
        }, fill, line);
    }
    /** Centred on a pixel, 2r + 1 across. */
    circle (x, y, r, fill, line) { return this.oval(Math.round(x) - Math.round(r), Math.round(y) - Math.round(r), Math.round(r) * 2 + 1, Math.round(r) * 2 + 1, fill, line); }
    polygon (points, fill, line) {
        const dots = points.map(([x, y]) => [Math.round(x), Math.round(y)]);
        const rim = new Set(dots.flatMap((from, i) => lineOf(...from, ...dots[(i + 1) % dots.length]).map(String)));
        const xs = dots.map(p => p[0]), ys = dots.map(p => p[1]);
        return this.#shape(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (x, y) => rim.has(`${x},${y}`) ||
            dots.reduce((odd, [ax, ay], i) => {
                const [bx, by] = dots[(i + 1) % dots.length];
                return (ay > y) !== (by > y) && x < (bx - ax) * (y - ay) / (by - ay) + ax ? !odd : odd;
            }, false), fill, line);
    }
    /** A tapered capsule between two points: arms, legs, tails, trunks. w0 and w1 are the thickness at each end. */
    limb (x0, y0, x1, y1, w0, w1, fill, line) {
        const dx = x1 - x0, dy = y1 - y0, long = dx * dx + dy * dy, r = Math.max(w0, w1) / 2;
        return this.#shape(Math.floor(Math.min(x0, x1) - r), Math.floor(Math.min(y0, y1) - r), Math.ceil(Math.max(x0, x1) + r), Math.ceil(Math.max(y0, y1) + r),
            (x, y) => {
                const t = long ? clamp(((x - x0) * dx + (y - y0) * dy) / long, 0, 1) : 0;
                return Math.hypot(x - x0 - dx * t, y - y0 - dy * t) <= (w0 + (w1 - w0) * t) / 2;
            }, fill, line);
    }
    line (x0, y0, x1, y1, colour, width = 1) { return this.path([[x0, y0], [x1, y1]], colour, {width}); }
    /** Through all points. width 1 leaves no doubled corners; smooth bends through the points; close joins the ends. */
    path (points, colour, {width = 1, close = false, smooth: bend = false} = {}) {
        let list = close ? [...points, points[0]] : points;
        if (bend && points.length > 2) {
            const at = i => close ? points[(i + points.length) % points.length] : points[clamp(i, 0, points.length - 1)];
            list = [];
            for (let i = 0; i < points.length - (close ? 0 : 1); i++) {
                const [a, b, c, d] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
                for (let k = 0; k <= 12; k++) {
                    const t = k / 12;
                    list.push([0, 1].map(n => 0.5 * (2 * b[n] + (c[n] - a[n]) * t + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * t * t + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * t ** 3)));
                }
            }
        }
        let dots = list.slice(1).flatMap((to, i) => lineOf(...list[i], ...to));
        dots = dots.filter((dot, i) => !i || dot[0] !== dots[i - 1][0] || dot[1] !== dots[i - 1][1]);
        const rgba = this.#kit.rgba(colour);
        if (width > 1) { for (const [x, y] of dots) this.oval(x - (width - 1) / 2, y - (width - 1) / 2, width, width, colour); return this; }
        for (let i = 1; i < dots.length - 1; i++) {
            const [a, b, c] = [dots[i - 1], dots[i], dots[i + 1]];
            if ((a[0] === b[0] || a[1] === b[1]) && (b[0] === c[0] || b[1] === c[1]) && a[0] !== c[0] && a[1] !== c[1]) dots.splice(i--, 1);
        }
        for (const [x, y] of dots) this.#put(x, y, rgba);
        return this;
    }
    /** Character rows: palette letters, "." or a space leaves the pixel alone. rows is an array or a multi-line string. */
    rows (x, y, rows, {legend = {}, flip = false} = {}) {
        const list = (Array.isArray(rows) ? rows : rows.replace(/^\s*\n|\n\s*$/g, '').split('\n').map((row, _, all) =>
            row.slice(Math.min(...all.filter(line => line.trim()).map(line => /^ */.exec(line)[0].length))))).map(row => [...row]);
        const wide = Math.max(...list.map(row => row.length));
        list.forEach((row, dy) => row.forEach((ch, dx) => {
            if (ch !== '.' && ch !== ' ') this.set(x + (flip ? wide - 1 - dx : dx), y + dy, Object.hasOwn(legend, ch) ? legend[ch] : ch);
        }));
        return this;
    }
    /** Tiny 3×5 capitals, digits and punctuation, 4 pixels apart. */
    text (x, y, text, colour) {
        [...String(text).toUpperCase()].forEach((ch, i) => FONT[ch]?.forEach((bits, dy) => {
            for (let dx = 0; dx < 3; dx++) if (bits & 4 >> dx) this.set(x + i * 4 + dx, y + dy, colour);
        }));
        return this;
    }

    /* ---- filling and shading ---- */

    /** Paint bucket: the connected area of one colour. */
    fill (x, y, colour) {
        const start = this.#at(x, y);
        if (start < 0) return this;
        const from = new Uint32Array(this.pixels.slice().buffer), goal = from[start / 4], seen = new Set([start / 4]), queue = [start / 4], rgba = this.#kit.rgba(colour);
        while (queue.length) {
            const at = queue.pop(), px = at % this.width, py = Math.floor(at / this.width);
            this.#put(px, py, rgba);
            for (const [dx, dy] of SIDES) {
                const next = this.#at(px + dx, py + dy) / 4;
                if (next >= 0 && !seen.has(next) && from[next] === goal) { seen.add(next); queue.push(next); }
            }
        }
        return this;
    }
    /** Ramp from one point to another over the whole layer (use inside / within to limit it). dither 0 = bands, 1 = full pattern. */
    gradient (ramp, {from = [0, 0], to = [0, this.height - 1], dither = 1, radial = false} = {}) {
        const list = this.#kit.ramp(ramp), dx = to[0] - from[0], dy = to[1] - from[1], long = dx * dx + dy * dy || 1;
        return this.each((x, y) => list[stepOf(radial ? Math.hypot(x - from[0], y - from[1]) / Math.sqrt(long) :
            ((x - from[0]) * dx + (y - from[1]) * dy) / long, list.length, x, y, dither)]);
    }
    /** Noise through a ramp: grass, stone, clouds. Options of art.noise, plus dither. Tiles by itself in a wrapped drawing. */
    texture (ramp, {dither = 0, ...options} = {}) {
        const list = this.#kit.ramp(ramp), wrap = options.wrap ?? (this.wrap ? [this.width, this.height] : null);
        return this.each((x, y) => list[stepOf(clamp((noise(x, y, {...options, wrap}) - 0.2) / 0.6, 0, 1), list.length, x, y, dither)]);
    }
    /** Scattered single pixels on what is drawn. amount 0..1. */
    speckle (colour, amount = 0.08, seed = 1) { return this.each((x, y, c) => c && hash(x, y, seed) < amount ? colour : undefined); }
    /**
     * Light the edges: pixels facing the light go one step up their ramp, those facing away one step down.
     * from = [dx, dy] towards the light. depth = how many pixels deep.
     */
    shade ({from = [-1, -1], depth = 1, light = 1, dark = 1} = {}) {
        const [lx, ly] = from.map(Math.sign), kept = this.pixels.slice();
        const has = (x, y) => { const at = this.#at(x, y); return at >= 0 && kept[at + 3] > 0; };
        return this.each((x, y, c) => {
            if (!c) return undefined;
            for (let d = 1; d <= depth; d++) {
                if (dark && !has(x - lx * d, y - ly * d)) return this.#kit.step(c, -dark);
                if (light && !has(x + lx * d, y + ly * d)) return this.#kit.step(c, light);
            }
            return undefined;
        });
    }
    /** A line around what is drawn. colour "auto" takes a darker step of the neighbour. inside draws on the edge instead of around it. */
    outline (colour = 'auto', {corners = false, inside = false} = {}) {
        const near = corners ? AROUND : SIDES, kept = this.pixels.slice();
        const at = (x, y) => { const i = this.#at(x, y); return i >= 0 && kept[i + 3] ? toHex(kept.subarray(i, i + 4)) : null; };
        return this.each((x, y, c) => {
            if (inside ? !c : c) return undefined;
            const hit = near.map(([dx, dy]) => at(x + dx, y + dy));
            if (inside ? hit.every(Boolean) : !hit.some(Boolean)) return undefined;
            return colour === 'auto' ? this.#kit.step(inside ? c : hit.find(Boolean), -2) : colour;
        });
    }
    /** {from: to} by palette letter or #hex. */
    replace (map) {
        const table = new Map(Object.entries(map).map(([from, to]) => [toHex(this.#kit.rgba(from)), to]));
        return this.each((x, y, c) => c && table.has(c) ? table.get(c) : undefined);
    }

    /* ---- moving what is drawn ---- */

    #remap (source) {
        const from = new Uint32Array(this.pixels.slice().buffer);
        for (let y = 0; y < this.height; y++) for (let x = 0; x < this.width; x++) {
            const [sx, sy] = source(x, y), at = this.#at(sx, sy);
            this.#put(x, y, at < 0 ? [0, 0, 0, 0] : new Uint8Array(from.buffer, at, 4));
        }
        return this;
    }
    move (dx, dy) { dx = Math.round(dx); dy = Math.round(dy); return this.#remap((x, y) => [x - dx, y - dy]); }
    flip (axis = 'x', about = ((axis === 'x' ? this.width : this.height) - 1) / 2) {
        return this.#remap((x, y) => axis === 'x' ? [2 * about - x, y] : [x, 2 * about - y]);
    }
    /** Copy the left half over the right one ("y": top over bottom). about = the middle, .5 between two pixels. */
    mirror (axis = 'x', about = ((axis === 'x' ? this.width : this.height) - 1) / 2) {
        return this.#remap((x, y) => axis === 'x' ? [x > about ? 2 * about - x : x, y] : [x, y > about ? 2 * about - y : y]);
    }
    /** Offset each row by rowShift(y) and each column by columnShift(x): cloth, hair, waves, leaning. */
    bend (rowShift, columnShift = () => 0) { return this.#remap((x, y) => [x - Math.round(rowShift(y)), y - Math.round(columnShift(x))]); }
    /** Squash and stretch about a point, usually the feet. */
    stretch (sx, sy, about = [(this.width - 1) / 2, this.height - 1]) {
        return this.#remap((x, y) => [about[0] + (x - about[0]) / sx, about[1] + (y - about[1]) / sy]);
    }
    /** Clockwise degrees. Edges are rebuilt from an enlarged copy, so lines stay clean. */
    rotate (degrees, about = [(this.width - 1) / 2, (this.height - 1) / 2]) {
        if (degrees % 90 === 0) {
            const [c, s] = [[1, 0], [0, 1], [-1, 0], [0, -1]][((degrees / 90) % 4 + 4) % 4];
            return this.#remap((x, y) => [about[0] + (x - about[0]) * c + (y - about[1]) * s, about[1] - (x - about[0]) * s + (y - about[1]) * c]);
        }
        let big = new Uint32Array(this.pixels.slice().buffer), w = this.width, h = this.height;
        for (let pass = 0; pass < 3; pass++) {
            const next = new Uint32Array(w * h * 4), at = (x, y) => big[clamp(y, 0, h - 1) * w + clamp(x, 0, w - 1)];
            for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
                const p = at(x, y), up = at(x, y - 1), right = at(x + 1, y), left = at(x - 1, y), down = at(x, y + 1);
                const open = left !== right && up !== down, to = y * 4 * w + x * 2;
                next[to] = open && left === up ? left : p; next[to + 1] = open && up === right ? right : p;
                next[to + w * 2] = open && left === down ? left : p; next[to + w * 2 + 1] = open && down === right ? right : p;
            }
            big = next; w *= 2; h *= 2;
        }
        const angle = degrees * Math.PI / 180, c = Math.cos(angle), s = Math.sin(angle), bytes = new Uint8Array(big.buffer);
        for (let y = 0; y < this.height; y++) for (let x = 0; x < this.width; x++) {
            const dx = x - about[0], dy = y - about[1];
            const sx = Math.floor((about[0] + dx * c + dy * s + 0.5) * 8), sy = Math.floor((about[1] - dx * s + dy * c + 0.5) * 8);
            this.#put(x, y, sx < 0 || sy < 0 || sx >= w || sy >= h ? [0, 0, 0, 0] : bytes.subarray((sy * w + sx) * 4, (sy * w + sx) * 4 + 4));
        }
        return this;
    }
    /** Copy another layer or stamp on top of this one. */
    draw (source, dx = 0, dy = 0, {flip = false} = {}) {
        for (let y = 0; y < source.height; y++) for (let x = 0; x < source.width; x++) {
            const at = (y * source.width + x) * 4;
            if (source.pixels[at + 3]) this.#put(Math.round(dx) + (flip ? source.width - 1 - x : x), Math.round(dy) + y, source.pixels.subarray(at, at + 4));
        }
        return this;
    }
}

/** One picture: named layers, the first one made is the bottom. Drawing on the frame itself draws on its last layer. */
class Frame {
    #kit; #wrap;
    layers = [];
    duration = 1;
    constructor (kit, {width, height, wrap}, index, count) {
        this.#kit = kit; this.#wrap = wrap;
        Object.assign(this, {width, height, index, count, t: index / count});
    }
    layer (name = 'art', options = {}) {
        const known = this.layers.find(layer => layer.name === name);
        if (known) return known;
        const made = new Layer(this.#kit, this.width, this.height, String(name), {wrap: this.#wrap, ...options});
        this.layers.push(made);
        return made;
    }
    /** sin over the loop: amount × sin(2π (t + phase)). */
    wave (amount = 1, phase = 0) { return amount * Math.sin(2 * Math.PI * (this.t + phase)); }
    /** Show this frame n times as long. */
    hold (n) { this.duration = n; return this; }
}
for (const key of Object.getOwnPropertyNames(Layer.prototype)) {
    if (key !== 'constructor') Frame.prototype[key] = function (...args) { return (this.layers.at(-1) ?? this.layer())[key](...args); };
}

const nameCheck = (name, taken) => {
    if (typeof name !== 'string' || !name.trim() || name.length > 60 || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) fail(`"${name}" cannot be a costume name`);
    if (/^\d+$/.test(name)) fail(`"${name}": a name of only digits would be read as a costume number`);
    if (taken.has(name.toLowerCase())) fail(`Two drawings are called "${name}"`);
    taken.add(name.toLowerCase());
};

/** Runs a script's default export. Returns {pictures, clips}. */
export const drawArt = async script => {
    const setup = {width: 0, height: 0, scale: 2, centre: null, palette: [], wrap: false};
    const named = new Map(), steps = new Map(), pictures = [], clips = [], taken = new Set();
    const rgba = colour => {
        if (colour === null || colour === undefined || colour === 'transparent') return [0, 0, 0, 0];
        if (Array.isArray(colour)) return [colour[0], colour[1], colour[2], colour[3] ?? 255];
        const found = named.get(String(colour)) ?? parseHex(String(colour));
        return found ?? fail(`Unknown colour ${JSON.stringify(colour)}. Use #rrggbb, or one of the palette: ${[...named.keys()].join(' ') || '(empty, see art.setup)'}`);
    };
    const step = (colour, n) => {
        const from = rgba(colour), hit = steps.get(toHex(from));
        return hit ? hit.list[clamp(hit.at + Math.round(n), 0, hit.list.length - 1)] : toHex(shift(from, n));
    };
    const kit = {rgba, step, ramp: ramp => (typeof ramp === 'string' && !ramp.startsWith('#') ? [...ramp] : [].concat(ramp)).map(c => toHex(rgba(c)))};

    const size = (options, crop) => {
        const own = {...setup, crop, ...options};
        for (const key of ['width', 'height']) if (!Number.isInteger(own[key]) || own[key] < 1 || own[key] > 1024) fail(`${key} must be 1..1024 pixels; set it in art.setup({width, height})`);
        const cell = own.scale * 2;
        if (!Number.isInteger(cell) || cell < 1 || cell > 64) fail('scale is stage units per pixel: 0.5, 1, 1.5, 2, ...');
        if (Math.max(own.width, own.height) * cell > 8192) fail('The enlarged picture would be over 8192 pixels; lower scale');
        return own;
    };
    const render = (name, own, index, count, draw) => {
        const frame = new Frame(kit, own, index, count);
        const result = draw(frame, index);
        if (result?.then) fail(`${name}: the draw function must not be async`);
        if (!frame.layers.length) frame.layer();
        const picture = {name, width: own.width, height: own.height, cell: own.scale * 2, crop: own.crop, duration: frame.duration,
            centre: own.centre ?? [own.width / 2, own.crop ? own.height : own.height / 2],
            palette: own.palette, layers: [...frame.layers].reverse()};
        if (!(frame.duration > 0)) fail(`${name}: hold must be more than 0`);
        pictures.push(picture);
        return picture;
    };
    const art = {
        /** Defaults for everything drawn afterwards; call it again to change them. */
        setup (options) {
            const {palette, ramps, ...rest} = options;
            Object.assign(setup, rest);
            if (palette) {
                const list = typeof palette === 'string' ? PALETTES[palette] ?? fail(`Unknown palette "${palette}"; use ${Object.keys(PALETTES).join(', ')}`) : palette;
                named.clear(); steps.clear();
                for (const [key, value] of Array.isArray(list) ? list.map((value, i) => [String(i), value]) : Object.entries(list)) {
                    named.set(key, parseHex(value) ?? fail(`palette.${key}: ${value} is not #rrggbb`));
                }
                setup.palette = [...new Set([...named.values()].map(colour => toHex(colour).slice(0, 7)))].slice(0, 256);
            }
            for (const ramp of ramps ?? []) kit.ramp(ramp).forEach((colour, at, list) => { if (!steps.has(colour)) steps.set(colour, {list, at}); });
            return art;
        },
        /** An animation: costumes name1..nameN and the clip that plays them. */
        clip (name, {frames, fps = 8, loop = 'loop', ...options}, draw) {
            if (!Number.isInteger(frames) || frames < 1 || frames > 240) fail(`${name}: frames must be 1..240`);
            if (!(fps >= 1 && fps <= 60)) fail(`${name}: fps must be 1..60`);
            if (!['once', 'hold', 'loop', 'pingpong'].includes(loop)) fail(`${name}: loop is once, hold, loop or pingpong`);
            const own = size(options, options.crop ?? true), made = [];
            for (let i = 0; i < frames; i++) {
                const costume = frames === 1 ? name : name + (i + 1);
                nameCheck(costume, taken);
                made.push(render(costume, own, i, frames, draw));
            }
            clips.push({name, fps, loop, pictures: made});
            return art;
        },
        /** One picture. */
        picture (name, options, draw) {
            if (typeof options === 'function') [options, draw] = [{}, options];
            nameCheck(name, taken);
            render(name, size(options, options.crop ?? true), 0, 1, draw);
            return art;
        },
        /** A tile sheet: draw(tile, index) once per tile, each on its own size × size canvas. Never cropped. */
        tiles (name, {size: side, columns = 8, count, wrap = false, ...options}, draw) {
            nameCheck(name, taken);
            if (!Number.isInteger(side) || !Number.isInteger(count) || count < 1) fail(`${name}: tiles need size and count`);
            const own = size({...options, width: columns * side, height: Math.ceil(count / columns) * side}, false);
            render(name, own, 0, 1, sheet => {
                for (let i = 0; i < count; i++) {
                    const tile = new Frame(kit, {width: side, height: side, wrap}, i, count);
                    draw(tile, i);
                    for (const layer of tile.layers) {
                        const {opacity, blend, clip, visible} = layer;
                        sheet.layer(layer.name, {opacity, blend, clip, visible}).draw(layer, i % columns * side, Math.floor(i / columns) * side);
                    }
                }
            });
            return art;
        },
        /** A drawing to reuse: layer.draw(stamp, x, y, {flip}). */
        stamp (width, height, draw) { const layer = new Layer(kit, width, height); draw(layer); return layer; },
        /** The colour n steps lighter (or darker, n < 0) on its ramp; without a ramp, a hue-shifted lighter or darker colour. */
        step,
        /** count colours around a base, dark to light, hue-shifted. */
        shades: (base, count = 5) => Array.from({length: count}, (_, i) => toHex(shift(rgba(base), (i - (count - 1) / 2) * 1.2))),
        mix: (a, b, t = 0.5) => { const from = rgba(a), to = rgba(b); return toHex(from.map((v, i) => v + (to[i] - v) * t)); },
        noise,
        /** A repeatable random generator: const r = art.random(7); r() is 0..1. */
        random: (seed = 1) => { let n = 0; return () => hash(n++, 0, seed); }
    };
    await script(art);
    if (!pictures.length) fail('The script drew nothing: call art.clip, art.picture or art.tiles');
    return {pictures, clips};
};
