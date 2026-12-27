import {PAGE_SIZE} from '../../core/Images';
import {makeCanvas} from '../skins/Skin';
import {assign, layerOf, programOf} from './program';

/**
 * 给扩展用的 gl 替身。真正的上下文不外借：两种后端里有一种根本没有 gl。
 *
 * 多数扩展只查画布尺寸、顺手建张纹理，那些调用什么也不做。自己编译着色器画角色的（Better Quake）
 * 是记下来的：编译时翻译成引擎的效果，画的时候记住用了哪个程序、哪些 uniform，再给那个角色穿上。
 */

const LINK_STATUS = 35714;
const COMPILE_STATUS = 35713;
const SHADER_TYPE = 35663;
const FRAGMENT_SHADER = 35632;
const ACTIVE_UNIFORMS = 35718;
const TEXTURE0 = 33984;
const TYPES = {
    float: 5126, vec2: 35664, vec3: 35665, vec4: 35666, int: 5124, ivec2: 35667, ivec3: 35668, ivec4: 35669, bool: 35670,
    mat2: 35674, mat3: 35675, mat4: 35676, sampler2D: 35678, uint: 5125
};
/** 扩展靠 instanceof 认纹理。 */
const makeTexture = () => Object.assign(Object.create(globalThis.WebGLTexture ? globalThis.WebGLTexture.prototype : null), {entry: null});
/** 「角色现在的造型」：扩展拿它当一张纹理，画的时候原样还回来。 */
export const COSTUME = makeTexture();

const constants = globalThis.WebGL2RenderingContext ? globalThis.WebGL2RenderingContext.prototype : {};

/** texImage2D 最后给的像素变成一张图。显卡自己填的（只给尺寸）没有。 */
const imageOf = args => {
    const last = args[args.length - 1];
    if (args.length === 6) return last && (last.naturalWidth || last.width) ? last : null;
    const [, , , width, height] = args;
    if (!(last instanceof Uint8Array || last instanceof Uint8ClampedArray) || last.length < width * height * 4) return null;
    const [canvas, context] = makeCanvas(width, height);
    context.putImageData(new ImageData(new Uint8ClampedArray(last.subarray(0, width * height * 4)), width, height), 0, 0);
    return canvas;
};

const fitted = image => {
    const width = image.naturalWidth || image.width;
    const height = image.naturalHeight || image.height;
    const k = Math.min(1, PAGE_SIZE / Math.max(width, height));
    const [canvas, context] = makeCanvas(width * k, height * k);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas;
};

const release = texture => {
    if (texture.entry) for (const drop of [...texture.entry.releases]) drop();
    texture.entry = null;
};

export class Recorder {
    constructor (stage) {
        this.stage = stage;
        this.programs = 0; // 扩展编译过几个程序
        this.units = [];
        this.unit = 0;
        this.program = null;
        this.onDraw = () => {};
        this.worn = new Map(); // 可画对象 → {program, layer}
        this.warned = false;
        const methods = this._methods();
        this.gl = new Proxy({canvas: stage.canvas, ...methods}, {
            get: (target, key) => {
                if (key in target) return target[key];
                if (typeof key === 'string' && /^[A-Z][A-Z0-9_]*$/.test(key)) return key in constants ? constants[key] : 0;
                return () => ({});
            }
        });
    }

    _methods () {
        const uniform = (location, ...rest) => {
            if (location && this.program) this.program.values[location.name] = rest[rest.length - 1];
        };
        // 分量一个个给的
        const loose = (location, ...rest) => {
            if (location && this.program) this.program.values[location.name] = rest.length === 1 ? rest[0] : rest;
        };
        const setters = {};
        for (const size of [1, 2, 3, 4]) {
            for (const type of ['f', 'i', 'ui']) {
                setters[`uniform${size}${type}`] = loose;
                setters[`uniform${size}${type}v`] = uniform;
            }
            if (size > 1) setters[`uniformMatrix${size}fv`] = uniform;
        }
        return {
            ...setters,
            isContextLost: () => false,
            getError: () => 0,
            getParameter: name => ({7938: 'WebGL 2.0', 35724: 'WebGL GLSL ES 3.00'}[name] || 4096),
            getExtension: () => null,
            createShader: type => ({type, text: '', made: null}),
            shaderSource: (shader, text) => {
                shader.text = text;
            },
            compileShader: shader => {
                if (shader.type === FRAGMENT_SHADER) shader.made = programOf(shader.text, 'sprite');
            },
            getShaderSource: shader => shader.text,
            getShaderInfoLog: shader => (shader.made && shader.made.error) || '',
            getShaderParameter: (shader, name) => ({[COMPILE_STATUS]: !(shader.made && shader.made.error), [SHADER_TYPE]: shader.type}[name] || 0),
            createProgram: () => ({shaders: [], values: {}}),
            attachShader: (program, shader) => {
                program.shaders.push(shader);
            },
            detachShader: (program, shader) => {
                program.shaders = program.shaders.filter(other => other !== shader);
            },
            getAttachedShaders: program => [...program.shaders],
            linkProgram: program => {
                const fragment = program.shaders.find(({type}) => type === FRAGMENT_SHADER);
                program.made = fragment && fragment.made;
                if (program.made && program.made.source) this.programs++;
            },
            getProgramInfoLog: program => (program.made && program.made.error) || '',
            getProgramParameter: (program, name) => {
                if (name === LINK_STATUS) return Boolean(program.made && program.made.source);
                return name === ACTIVE_UNIFORMS && program.made ? program.made.uniforms.length : 0;
            },
            getActiveUniform: ({made}, i) => {
                const {name, type, count} = made.uniforms[i];
                return {name: count ? `${name}[0]` : name, size: count || 1, type: TYPES[type] || TYPES.float};
            },
            // 类型、个数由上面那个给；都不在 uniform 块里
            getActiveUniforms: (program, indices) => indices.map(() => -1),
            getUniformLocation: (program, name) => ({name: name.replace(/\[0\]$/, '')}),
            useProgram: program => {
                this.program = program;
            },
            createTexture: makeTexture,
            deleteTexture: texture => texture && release(texture),
            activeTexture: unit => {
                this.unit = unit - TEXTURE0;
            },
            bindTexture: (target, texture) => {
                this.units[this.unit] = texture;
            },
            texImage2D: (...args) => {
                const texture = this.units[this.unit];
                if (!texture || texture === COSTUME) return;
                release(texture);
                const image = imageOf(args);
                if (image) texture.entry = {image: fitted(image), releases: new Set()};
            },
            drawArrays: () => this.onDraw(),
            drawElements: () => this.onDraw()
        };
    }

    /** 让扩展照它原来的办法画一遍，把它给每个角色用的程序记下来，换成引擎的效果。 */
    replay () {
        const {stage, worn} = this;
        if (this.programs === 0 || !Object.prototype.hasOwnProperty.call(stage, '_drawThese')) return;
        const {dirty} = stage;
        const seen = new Set();
        let fresh = false;
        let drawable = null;
        this.onDraw = () => {
            if (!drawable || !this.program || !this.program.made || !this.program.made.source) return;
            seen.add(drawable);
            fresh = this._wear(drawable, this.program) || fresh;
        };
        try {
            stage._drawThese(stage._drawList, 'default', stage._projection, {
                filter: id => {
                    drawable = stage.drawables[id];
                    return Boolean(drawable && drawable.BetterQuake);
                }
            });
        } catch (error) {
            if (!this.warned) console.warn('扩展的着色器没能用上', error);
            this.warned = true;
        }
        this.onDraw = () => {};
        // 扩展画完会说要不要一直重画；没有角色用着色器时不听它的
        stage.dirty = dirty || fresh || (seen.size > 0 && stage.dirty);
        for (const one of worn.keys()) {
            if (seen.has(one)) continue;
            worn.delete(one);
            stage.materials.wear(one, 'program', null);
        }
    }

    /** @returns {boolean} 是不是刚换上的。 */
    _wear (drawable, {made, values}) {
        const {stage, worn} = this;
        let item = worn.get(drawable);
        const fresh = !item || item.made !== made;
        if (fresh) {
            item = {made, layer: layerOf(made.source)};
            item.layer.onError = message => {
                if (!made.failed) console.error('着色器编译失败', message);
                made.failed = true;
            };
            worn.set(drawable, item);
        }
        const {layer} = item;
        assign(layer, made.uniforms, values);
        layer.values.canvas_ = [stage.canvas.width, stage.canvas.height];
        for (const name of made.pictures) {
            const texture = this.units[values[name]];
            layer.textures[name] = (texture && texture.entry) || null;
        }
        if (fresh) stage.materials.wear(drawable, 'program', layer);
        return fresh;
    }
}
