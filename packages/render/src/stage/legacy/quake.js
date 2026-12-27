import {assign, layerOf, programOf} from './program';

/**
 * 「雷神」扩展的全屏特效。名字、字段、每帧怎么走都是扩展认得的那套，画法是引擎自己的效果。
 * 几个特效都读没加特效的画面，后一个盖在前一个上面，所以是一叠里的几层。
 */

const between = (low, high) => low + Math.random() * (high - low);

/** 屏幕上的一点，左下角起；出了边取边上的颜色。 */
const AT = 'vec4 at (vec2 p) { vec2 e = clamp(p, 0.0, 1.0); return sampleSource(vec2(e.x, 1.0 - e.y)); }\n';
const NOISE = 'float noise (vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }\n';
const sourceOf = (code, params, extra) => ({code, params: Object.entries(params).map(([key, type]) => ({key, type})), ...extra});

const SOURCES = {
    glitch: sourceOf(`${AT}${NOISE}vec4 shade (Surface s) {
    vec2 p = vec2(s.uv.x, 1.0 - s.uv.y);
    if (p.y > p_bands.x - 0.001 && p.y < p_bands.x + 0.05) { p.y = p_turn.x > 0.0 ? 1.0 - p.y - p_bands.y : p_bands.y; }
    if (p.x > p_bands.y - 0.001 && p.x < p_bands.y + 0.05) { p.x = p_turn.y > 0.0 ? p_bands.x : 1.0 - p.x - p_bands.x; }
    p += p_turn * p_slip;
    vec4 middle = at(p);
    float snow = noise(floor(s.uv / s.pixelSize * 2.0) * vec2(0.02, 1.0)) * p_snow;
    return vec4(vec3(at(p + p_split).r, middle.g, at(p - p_split).b) + snow, 1.0);
}`, {bands: 'vec2', turn: 'vec2', slip: 'float', split: 'vec2', snow: 'float'}),
    film: sourceOf(`${NOISE}vec4 shade (Surface s) {
    vec3 c = sampleSource(s.uv).rgb;
    float grain = clamp(0.1 + noise(vec2(s.uv.x, 1.0 - s.uv.y) + p_clock), 0.0, 1.0);
    float line = (1.0 - s.uv.y) * p_lines;
    vec3 aged = c * (grain + vec3(sin(line), cos(line), sin(line)) * p_scan);
    c += aged * clamp(p_grain, 0.0, 1.0);
    if (p_grey > 0.5) { c = vec3(dot(c, vec3(0.3, 0.59, 0.11))); }
    return vec4(c, 1.0);
}`, {clock: 'float', lines: 'float', scan: 'float', grain: 'float', grey: 'float'}),
    shadow: sourceOf(`vec4 shade (Surface s) {
    vec3 past = samplePast(s.uv).rgb;
    return vec4(max(sampleSource(s.uv).rgb, past * step(vec3(0.1), past) * p_damp), 1.0);
}`, {damp: 'float'}, {past: true}),
    shake: sourceOf(`${AT}vec4 shade (Surface s) { return vec4(at(vec2(s.uv.x, 1.0 - s.uv.y) + p_offset).rgb, 1.0); }`, {offset: 'vec2'}),
    shockwave: sourceOf(`${AT}vec4 shade (Surface s) {
    vec2 p = vec2(s.uv.x, 1.0 - s.uv.y);
    vec2 away = p - p_center;
    float reach = length(away);
    float along = (reach - p_front) / max(p_size, 0.0001);
    if (along > 0.0 && along < 1.0 && p_size > 0.0) { p -= away / max(reach, 0.0001) * sin(along * 3.14159265) * p_power; }
    return vec4(at(p).rgb, 1.0);
}`, {center: 'vec2', front: 'float', size: 'float', power: 'float'}),
    bloom: sourceOf('vec4 shade (Surface s) { return vec4(sampleSource(s.uv).rgb * 2.0, 1.0); }', {})
};

/** 一个特效。bypass 大于 0 是关着的。 */
class Effector {
    constructor (source) {
        this.bypass = true;
        this.dirty = false;
        this.uniforms = {};
        this.layer = source && layerOf(source);
    }

    /** 走一步。@returns {boolean} 这一帧画不画它。 */
    advance () {
        return true;
    }

    /** 出了错就一直不画，只说一次。 */
    fail (message) {
        console.error('Gandi Shader Error -', message);
        this.layer = null;
    }
}

class Glitch extends Effector {
    constructor () {
        super(SOURCES.glitch);
        this._duration = 0;
        this.options = {amount: 100, distortion: 1};
    }

    get duration () {
        return this._duration;
    }

    set duration (steps) {
        this._duration = steps;
    }

    advance () {
        if (--this._duration < 0) return false;
        const {amount, distortion} = this.options;
        const split = Math.random() / amount;
        const angle = between(-Math.PI, Math.PI);
        Object.assign(this.layer.values, {
            bands: [between(0, distortion), between(0, distortion)], turn: [between(-1, 1), between(-1, 1)], slip: Math.random() * 0.004,
            split: [Math.cos(angle) * split, Math.sin(angle) * split], snow: split * 40
        });
        return true;
    }
}

class Film extends Effector {
    constructor () {
        super(SOURCES.film);
        this.uniforms = {nIntensity: 0.15, sIntensity: 0.05, sCount: 4096, grayscale: false};
        this.time = 0.1;
    }

    advance () {
        this.time += 0.01;
        const {nIntensity, sIntensity, sCount, grayscale} = this.uniforms;
        Object.assign(this.layer.values, {clock: this.time, lines: sCount, scan: sIntensity, grain: nIntensity, grey: grayscale ? 1 : 0});
        return true;
    }
}

class Shadow extends Effector {
    constructor () {
        super(SOURCES.shadow);
        this.damp = 0.95;
    }

    advance () {
        this.layer.values.damp = this.damp;
        return true;
    }
}

class Shake extends Effector {
    constructor () {
        super(SOURCES.shake);
        this.offset = [1, 1];
        this.step = 0.05;
        this.skip = 1;
        this.count = 0;
    }

    shake (x, y, step = 0.05, skip = 1) {
        Object.assign(this, {offset: [Math.abs(x), Math.abs(y)], step: Math.abs(step), skip, count: 0});
    }

    advance () {
        const reach = this.offset.map(n => Math.max(0, n));
        if (reach[0] === 0 && reach[1] === 0) return false;
        this.offset = this.offset.map(n => n - this.step);
        if (++this.count % this.skip !== 0) return false;
        this.layer.values.offset = reach.map(n => between(-n, n) / 100);
        return true;
    }
}

class ShockWave extends Effector {
    constructor () {
        super(SOURCES.shockwave);
        this.uniforms = {center: [0.5, 0.5], waveSize: 0.1, amplitude: 0.1, decay: 0.01};
        this.time = 3; // 大于 1 是已经走完
        this.step = 0.05;
    }

    drop (x, y, amplitude = 0.1, waveSize = 0.1, decay = 0.01, step = 0.05) {
        this.uniforms = {center: [x, y], waveSize, amplitude, decay};
        this.time = 0;
        this.step = step;
    }

    advance () {
        this.time += this.step;
        if (this.time > 1) return false;
        const {uniforms} = this;
        uniforms.amplitude = Math.max(0, uniforms.amplitude - uniforms.decay / 3);
        uniforms.waveSize -= uniforms.decay;
        Object.assign(this.layer.values, {center: uniforms.center, front: this.time, size: uniforms.waveSize, power: uniforms.amplitude});
        return true;
    }
}

/** 扩展自己带的整段程序。 */
class Program extends Effector {
    constructor (text, uniforms, renderLoop, config) {
        const program = programOf(unpacked(text), 'screen');
        super(program.source);
        if (program.error) this.fail(program.error);
        Object.assign(this, {program, uniforms: uniforms || {}, renderLoop, config: config || {}, time: 0, step: (config && config.step) || 0});
    }

    advance (stage) {
        if (this.renderLoop) this.uniforms = this.renderLoop(this.uniforms, this.time) || this.uniforms;
        assign(this.layer, this.program.uniforms, {...this.uniforms, ...(this.config.useTimer ? {time: this.time} : {}), byp: 0});
        this.layer.values.canvas_ = [stage.canvas.width, stage.canvas.height];
        return true;
    }
}

const KINDS = {
    glitch: () => new Glitch(), film: () => new Film(), shadow: () => new Shadow(), shake: () => new Shake(), shockwave: () => new ShockWave(),
    bloom: () => new Effector(SOURCES.bloom)
};

/** 扩展把着色器压成了 LZ-string 的 UTF16 形式。没压过的原样返回。 */
const unpacked = text => {
    if (text.startsWith('//') || text.startsWith('#version')) return text;
    try {
        return inflate(text) || text;
    } catch (error) {
        return text;
    }
};

const inflate = text => {
    let at = 0;
    let mask = 0;
    let value = 0;
    const read = count => {
        let number = 0;
        for (let k = 0; k < count; k++) {
            if (mask === 0) {
                value = text.charCodeAt(at++) - 32;
                mask = 16384;
            }
            if (value & mask) number |= 1 << k;
            mask >>= 1;
        }
        return number;
    };
    const literal = kind => (kind === 2 ? '' : String.fromCharCode(read(kind === 0 ? 8 : 16)));
    const words = [null, null, null];
    let width = 3;
    let room = 4; // 还能添几个词，码就要长一位
    const add = word => {
        words.push(word);
        if (--room === 0) room = 2 ** width++;
    };
    let last = literal(read(2));
    words.push(last);
    const out = [last];
    while (at <= text.length) {
        let code = read(width);
        if (code === 2) return out.join('');
        if (code < 2) {
            add(literal(code));
            code = words.length - 1;
        }
        const word = words[code] || (code === words.length ? last + last[0] : null);
        if (!word) return '';
        out.push(word);
        add(last + word[0]);
        last = word;
    }
    return '';
};

export class Quake {
    constructor (stage) {
        this.stage = stage;
        this.effectors = new Map();
        this.postProcessing = [];
        this.layers = []; // 这一帧画哪几层
        this.isSupported = true;
    }

    register (name, bypass = true, vertex = null, fragment = null, uniforms = {}, renderLoop = null, config = {}) {
        const make = KINDS[name];
        if (fragment === null && !make) return null;
        const effector = fragment === null ? make() : new Program(fragment, uniforms, renderLoop, config);
        this.unregister(name);
        effector.bypass = bypass;
        effector.dirty = !bypass;
        this.postProcessing.push(effector);
        this.effectors.set(name, effector);
        this.stage.dirty = true;
        return effector;
    }

    unregister (name) {
        const old = this.effectors.get(name);
        if (!old) return;
        old.bypass = true;
        this.effectors.delete(name);
        this.postProcessing = this.postProcessing.filter(effector => effector !== old);
    }

    effector (name) {
        return this.effectors.get(name);
    }

    reset () {
        this.effectors.clear();
        this.postProcessing = [];
    }

    /** 画之前叫，每帧一次。 */
    update () {
        const {stage} = this;
        const active = this.postProcessing.filter(effector => {
            if (effector instanceof Program && effector.config.useTimer) effector.time += effector.step;
            return !(effector.bypass > 0) && effector.layer && effector.advance(stage);
        });
        for (const effector of active) if (!effector.layer.onError) effector.layer.onError = message => effector.fail(message);
        const layers = active.map(({layer}) => layer);
        const changed = layers.length !== this.layers.length || layers.some((layer, i) => layer !== this.layers[i]);
        this.layers = layers;
        if (changed) stage.materials.arrange();
        if (changed || layers.length > 0) stage.dirty = true;
    }
}
