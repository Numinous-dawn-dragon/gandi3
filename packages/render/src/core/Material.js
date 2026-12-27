import {translate} from './glsl';
import {ELEVATION, PIVOT_X, PIVOT_Y, RANK, ROTATION, SCALE_X, SCALE_Y, TAG, X, Y} from './World';
import {IMAGE_WIDTH} from './Images';

/**
 * 着色器用的一块数，每格 4 个：
 *   0  画面在目标上的起点 x  y  宽  高（像素，和片元坐标同一个原点）
 *   1  造型的一个像素多大 x  y  片元坐标的 y 朝上是 1 朝下是 -1  0
 *   2  绘制编号  层序  正挡着镜头跟随的角色几成  0
 *   3  地图原点 x  y  一格多宽 多高（只有地图用）
 *   4 起每层一格 [时间, 间隔]，后面每个参数一格；图片参数是 [图片编号, 宽, 高]
 */
const HEADER = 4;
export const BLOCK = 144;
const MARGIN = 33; // sampleBehind 最远读 32 像素
const SIZES = {float: '.x', vec2: '.xy', vec3: '.xyz', vec4: ''};

const keys = new WeakMap();
/** 哪几层是挑着瓦片用的，写进程序里；挑的是谁按顶点数据来。 */
const keyOf = source => {
    if (!keys.has(source)) {
        keys.set(source, JSON.stringify([source.code, source.deform, source.params.map(({key, type}) => [key, type])]));
    }
    return keys.get(source);
};

const slotOf = (type, slot) => (type === 'bool' ? `(gdm[${slot}].x > 0.5)` : `gdm[${slot}]${SIZES[type]}`);

/** 作者的函数、全局常量、参数各加前缀，几层叠在一起不撞名。 */
const prefixed = ({globals = [], ...source}, field, prefix, params) => {
    const code = source[field];
    const names = new Set(globals);
    for (const [, name] of code.matchAll(/\b(?:void|float|bool|int|uint|[biu]?vec[234]|mat[234]|Material)\s+(\w+)\s*\(/g)) names.add(name);
    let depth = 0;
    for (const [token, name] of code.matchAll(/[{}]|\bconst\s+(?:(?:highp|mediump|lowp)\s+)?\w+\s+(\w+)/g)) {
        if (token === '{') depth++;
        else if (token === '}') depth--;
        else if (depth === 0) names.add(name);
    }
    return code
        .replace(/\btextureSize\s*\(\s*p_(\w+)\s*,\s*0\s*\)/g, (_, key) => `ivec2(gdm[${params.get(key).slot}].yz)`)
        .replace(/\btexture\s*\(\s*p_(\w+)\s*,/g, (_, key) => `readPicture(gdm[${params.get(key).slot}].x,`)
        .replace(/(?<!\.)\b[A-Za-z_]\w*\b/g, word => {
            if (names.has(word)) return prefix + word;
            if (word === 'behindAt' || word === 'lightHere') return word;
            const param = word.startsWith('p_') && params.get(word.slice(2));
            return param ? `(${param.code})` : word;
        });
};

/** 一叠效果：从下到上依次作用在同一个画面上。样子相同（key 一样）的共用一个程序。 */
export class Material {
    /** @param {Array<object>} layers VM 的效果实例，字段见 gandi_shader/manager.js。 */
    constructor (layers) {
        this.layers = layers;
        this.key = layers.map(({source, selection}) => (selection ? '?' : '') + keyOf(source)).join('\n');
        const any = field => layers.some(({source}) => source[field]);
        this.behind = any('behind');
        this.lit = any('material');
        this.overlay = any('overlay');
        this.ranked = any('frontQuery') || any('sceneQuery');
        this.deform = any('deform');
        this.alone = this.behind || this.overlay || any('sceneQuery'); // 要知道自己是谁、后面是什么，不能和别人一起画
        this.deep = any('deep'); // 要读整个画面的深度、太阳影子
        this.covers = any('covers'); // 挡住人时怎么显示由它自己定，引擎不再变透
        this.mirrors = any('mirrors'); // 倒影由它自己画
        this.raw = Boolean(layers[layers.length - 1].source.raw); // 给出的颜色已经预乘好，外壳不再夹、不再乘；网格的光照也由它自己算
        this.past = any('past'); // 要看上一帧画完的样子
        this.wide = any('wide'); // 画得比造型大：place 的前两个数是横着、竖着放大几倍，绕造型正中
        const sized = layers.find(layer => layer.place);
        this.place = sized ? sized.place : null;
        this.pictures = null; // 图片参数 → 图片编号，见 Stage
        this.data = new Float32Array(BLOCK * 4);
    }

    /** 这两个能不能一次画完：程序一样，而且所有参数此刻都相等。 */
    matches (other) {
        if (this === other) return !this.alone;
        if (this.alone || this.key !== other.key || (this.wide && String(this.place) !== String(other.place))) return false;
        return this.layers.every((a, i) => {
            const b = other.layers[i];
            if (a.source.timed && (a.time !== b.time || a.delta !== b.delta)) return false;
            return a.source.params.every(({key, type}) => {
                if (type === 'sampler2D') return (a.textures && a.textures[key]) === (b.textures && b.textures[key]);
                const x = a.values[key];
                const y = b.values[key];
                return x === y || (Array.isArray(x) && Array.isArray(y) && x.every((v, k) => v === y[k]));
            });
        });
    }

    /** 填好这一次绘制用的数。 */
    pack ([x, y, width, height], up, size, world = null, id = 0, place = null, cover = 0) {
        const {data} = this;
        data.set([x, y, width, height, 1 / Math.max(1, size[0]), 1 / Math.max(1, size[1]), up, 0]);
        data.set(world ? [world.get(id, TAG), world.get(id, RANK), cover, 0] : [0, 0, 0, 0], 8);
        data.set(place || [0, 0, 1, 1], 12);
        let slot = HEADER;
        for (const layer of this.layers) {
            data[slot * 4] = layer.time;
            data[slot * 4 + 1] = layer.delta;
            slot++;
            for (const {key, type} of layer.source.params) {
                const at = slot++ * 4;
                if (type === 'sampler2D') {
                    const picture = this.pictures ? this.pictures(layer.textures && layer.textures[key], layer) : null;
                    data.set(picture || [0, 1, 1], at);
                } else if (Array.isArray(layer.values[key])) data.set(layer.values[key], at);
                else data[at] = Number(layer.values[key]);
            }
        }
        return data;
    }

    /** 每层的参数放在哪一格。 */
    _slots () {
        let slot = HEADER;
        return this.layers.map(({source}) => {
            const clock = slot++;
            const params = new Map();
            for (const {key, type} of source.params) params.set(key, {type, slot, code: slotOf(type, slot++)});
            return {clock, params};
        });
    }

    /**
     * 作者的代码，加一个把整叠跑一遍的函数体。
     * @param {'glsl'|'wgsl'} language 目标语言。
     * @returns {{code: string, run: string, over: string, vertex: string, move: string}}
     *     run 里 s 是 Surface、m 是 Material；over 是前景合成；vertex 和 move 是顶点变形。
     */
    write (language) {
        const wgsl = language === 'wgsl';
        const code = [];
        const run = [];
        const over = [];
        const vertex = [];
        const move = [];
        this._slots().forEach(({clock, params}, i) => {
            const {source, selection} = this.layers[i];
            const picked = body => (selection ? [`if ((hits & ${1 << i}u) != 0u) {`, ...body, '}'] : body);
            const clocks = [`s.time = gdm[${clock}].x;`, `s.delta = gdm[${clock}].y;`];
            const prefix = `g${i}_`;
            let name = word => prefix + word;
            if (wgsl) {
                const wired = new Map([...params].map(([key, {type, slot, code: value}]) => [key, type === 'sampler2D' ?
                    {type, sample: uv => `readPicture(gdm[${slot}].x, ${uv})`, size: `gdm[${slot}].yz`} : {type, code: value}]));
                // 结构体的名字几层之间也会撞
                const own = source.structs && source.structs.length > 0 ? source.code.replace(new RegExp(`\\b(?:${source.structs.join('|')})\\b`, 'g'), word => prefix + word) : source.code;
                const translated = translate(own, prefix, wired, {loose: source.loose});
                code.push(translated.code);
                name = translated.entry;
                if (source.deform) {
                    const bent = translate(source.deform, `d${i}_`, wired);
                    vertex.push(bent.code);
                    move.push(...picked([...clocks, `moved += ${bent.entry('deform')}(s);`]));
                }
            } else code.push(`#line 1 ${i + 1}\n${prefixed(source, 'code', prefix, params)}`);
            if (!wgsl && source.deform) {
                vertex.push(`#line 1 ${i + 1}\n${prefixed(source, 'deform', `d${i}_`, params)}`);
                move.push(...picked([...clocks, `moved += d${i}_deform(s);`]));
            }
            run.push(...picked([...clocks, `s.color = ${name('shade')}(s);`, ...(source.material ? [`m = ${name('material')}(s, m);`] : [])]));
            if (source.overlay) over.push(...clocks, `c = clamp(${name('overlay')}(s), ${wgsl ? 'vec4f(0), vec4f(1)' : '0.0, 1.0'});`, `put = ${wgsl ? 'vec4f' : 'vec4'}(c.rgb * c.a, c.a) + put * (1.0 - c.a);`);
        });
        return {code: code.join('\n'), run: run.join('\n    '), over: over.join('\n    '), vertex: vertex.join('\n'), move: move.join('\n    ')};
    }

    /** 能不能翻译，不能就返回哪里不对。两个后端都先过这一关，作品换一台机器不会突然不认。 */
    problem () {
        try {
            this.write('wgsl');
            return '';
        } catch (error) {
            return error.message;
        }
    }

    fail (message) {
        for (const layer of this.layers) if (layer.onError) layer.onError(message);
    }
}

/**
 * 角色在目标上占的像素框 [左, 下, 右, 上]，外扩到 sampleBehind 读得到的地方；一点都不露是 null。
 * @param {Array<number>} area 画面在目标上的 [x, y, 宽, 高]，左下角起。
 */
export const footprint = (world, images, id, matrix, [ax, ay, width, height]) => {
    const get = field => world.get(id, field);
    const info = images.table.data;
    const row = world.imageOf(id) * IMAGE_WIDTH;
    const c = Math.cos(get(ROTATION));
    const n = Math.sin(get(ROTATION));
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const px = (u * info[row + 5] - info[row + 8] - get(PIVOT_X)) * get(SCALE_X);
        const py = (info[row + 9] - v * info[row + 6] - get(PIVOT_Y)) * get(SCALE_Y);
        const x = c * px - n * py + get(X);
        const y = n * px + c * py + get(Y) + get(ELEVATION);
        const sx = ax + (matrix[0] * x + matrix[2] * y + matrix[4] + 1) / 2 * width;
        const sy = ay + (matrix[1] * x + matrix[3] * y + matrix[5] + 1) / 2 * height;
        box[0] = Math.min(box[0], sx);
        box[1] = Math.min(box[1], sy);
        box[2] = Math.max(box[2], sx);
        box[3] = Math.max(box[3], sy);
    }
    const left = Math.max(ax, Math.floor(box[0] - MARGIN));
    const bottom = Math.max(ay, Math.floor(box[1] - MARGIN));
    const right = Math.min(ax + width, Math.ceil(box[2] + MARGIN));
    const top = Math.min(ay + height, Math.ceil(box[3] + MARGIN));
    return right > left && top > bottom ? [left, bottom, right, top] : null;
};
