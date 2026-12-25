const Cast = require('../../util/cast');
const {chunkKey, CHUNK_SHIFT, CHUNK_MASK, COORD_LIMIT} = require('./tile-layer');

const valueOf = (prop, raw) => {
    if (prop === 'color') {
        const {r, g, b} = Cast.toRgbColorObject(raw);
        return (r << 16) | (g << 8) | b;
    }
    const n = Cast.toNumber(raw);
    if (!Number.isFinite(n)) return 0;
    if (prop === 'alpha') return Math.min(100, Math.max(0, n));
    if (prop === 'scaleX' || prop === 'scaleY') return Math.min(1000, Math.max(0, n));
    if (prop === 'angle') return n % 360000;
    return Math.max(-4096, Math.min(4096, n));
};

/**
 * Runtime-only visual properties. One rule per tile ID, plus sparse cell overrides
 * indexed by chunk. No grid writes, collision changes or per-frame VM work.
 */
class TileTransforms {
    constructor (now) {
        this.epoch = now;
        this.rules = new Map();
        this.chunks = new Map();
        this.version = 0;
        this.offset = 0;
        this.pivot = 0;
        this.scale = 1;
        this.rotates = false;
    }

    get empty () {
        return !this.rules.size && !this.chunks.size;
    }

    chunkAt (cx, cy) {
        return this.chunks.get(chunkKey(cx, cy));
    }

    // tile === 0 addresses a single cell. Colour values are packed RGB, exactly representable in float32.
    set (c, r, tile, prop, raw, end, seconds, wave, random, now) {
        if (!(c >= -COORD_LIMIT && c < COORD_LIMIT && r >= -COORD_LIMIT && r < COORD_LIMIT)) return false;
        const key = chunkKey(c >> CHUNK_SHIFT, r >> CHUNK_SHIFT);
        const index = tile || (((r & CHUNK_MASK) << CHUNK_SHIFT) | (c & CHUNK_MASK));
        let group = this;
        if (!tile) {
            group = this.chunks.get(key);
            if (!group) {
                if (prop === 'reset') return false;
                group = {rules: new Map(), version: 0};
                this.chunks.set(key, group);
            }
        }
        if (prop === 'reset') {
            if (!group.rules.delete(index)) return false;
            if (!tile && !group.rules.size) this.chunks.delete(key);
        } else {
            const props = group.rules.get(index) || {};
            const from = valueOf(prop === 'scale' ? 'scaleX' : prop, raw);
            const period = Cast.toNumber(seconds);
            const loop = end !== undefined && Number.isFinite(period) && period > 0;
            const to = loop ? valueOf(prop === 'scale' ? 'scaleX' : prop, end) : from;
            const duration = to === from ? 0 : Math.max(0.001, period);
            const names = prop === 'scale' ? ['scaleX', 'scaleY'] : [prop];
            if (!duration && names.every(name => props[name] && !props[name][2] && props[name][0] === from)) return false;
            // Sign of duration selects staggered phase. Integer part of the fourth
            // component is the wave, fraction is the start phase on the layer clock.
            const phase = duration ? (((now - this.epoch) / 1000 / duration) % 1 + 1) % 1 : 0;
            const shape = wave === 'saw' ? 2 : wave === 'triangle' ? 1 : 0;
            const spec = [from, to, random ? -duration : duration, shape + Math.min(phase, 0.999999)];
            for (const name of names) props[name] = spec;
            group.rules.set(index, props);
            // Conservative bounds for camera culling. Do not rescan other cells on a write.
            const amount = Math.max(Math.abs(from), Math.abs(to));
            if (prop === 'x' || prop === 'y') this.offset = Math.max(this.offset, amount);
            if (prop === 'pivotX' || prop === 'pivotY') this.pivot = Math.max(this.pivot, amount);
            if (prop.startsWith('scale')) this.scale = Math.max(this.scale, amount / 100);
            if (prop === 'angle') this.rotates = true;
        }
        group.version++;
        return true;
    }
}

module.exports = TileTransforms;
