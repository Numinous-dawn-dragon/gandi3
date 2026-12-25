import {Material} from './Material';

/**
 * 引擎和扩展自己写的效果：一份 GLSL，两个后端通用。
 *
 * 外壳固定，作者只补一个函数：水面补 water(Water)，粒子补 look(Particle)，灯补 light(Light)。
 * 外壳里用 p_名字 读参数，作者写的 time、param(i) 换成对应的参数。
 */
export class Effect {
    /**
     * @param {string} shell 外壳，要有 vec4 shade(Surface s)。
     * @param {object} params 参数名 → 类型。
     * @param {string} [user] 作者补的那一段。
     */
    constructor (shell, params, user = '') {
        const swap = text => text.replace(/(^|[^.\w])time\b/g, '$1p_time').replace(/(^|[^.\w])distortion\b/g, '$1p_distort');
        const code = strip(shell.replace('/*USER*/', () => swap(user)));
        this.source = {
            code, raw: true, behind: /\b(?:sampleBehind|behindAt|behind|scene)\s*\(/.test(code), timed: true,
            params: Object.entries(params).map(([key, type]) => ({key, type}))
        };
        this.layer = {source: this.source, values: {}, textures: {}, time: 0, delta: 0};
        for (const {key, type} of this.source.params) this.layer.values[key] = type.startsWith('vec') ? Array(Number(type[3])).fill(0) : 0;
        this.material = new Material([this.layer]);
        this.material.pictures = picture => picture || null;
        this.error = '';
        this.layer.onError = message => {
            this.error = message;
        };
    }

    /** 参数名 → 值；图片是 [图片编号, 宽, 高]。 */
    set (values) {
        for (const {key, type} of this.source.params) {
            if (!(key in values)) continue;
            if (type === 'sampler2D') this.layer.textures[key] = values[key];
            else this.layer.values[key] = values[key];
        }
        return this;
    }

    /** 哪里写得不对，没有就是空串。 */
    problem () {
        return this.error || this.material.problem();
    }
}

const strip = text => text.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '');
