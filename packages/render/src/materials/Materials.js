const twgl = require('twgl.js');
const Surface = require('./Surface');
const TextureCache = require('./TextureCache');
const Occlusion = require('./Occlusion');
const tiles = require('../tilemap/shaders');

const keyOf = source => JSON.stringify([source.code, source.deform, !!source.material, !!source.overlay,
    source.params.map(p => [p.key, p.type])]);
const signature = new WeakMap();
const destroyProgram = (gl, info) => {
    if (!info) return;
    if (info._instanceVao) gl.deleteVertexArray(info._instanceVao);
    gl.deleteProgram(info.program);
};
const programKey = layer => {
    if (!signature.has(layer.source)) signature.set(layer.source, keyOf(layer.source));
    const key = signature.get(layer.source);
    return layer.selection ? layer.selection.kind + ':' + key : key;
};

// 单个对象只拷投影包围盒加最大折射半径。斜切、镜像、旋转都使用绘制时的矩阵。
const crop = (width, height, m, p) => {
    if (!m) return [0, 0, width, height];
    let minX = width;
    let minY = height;
    let maxX = 0;
    let maxY = 0;
    for (let i = 0; i < 4; i++) {
        const u = i & 1;
        const v = i >> 1;
        let x;
        let y;
        if (p) {
            const a = m[0] * (u - .5) + m[4] * (v - .5) + m[12];
            const b = m[1] * (u - .5) + m[5] * (v - .5) + m[13];
            x = (p[0] * a + p[4] * b + p[12] + 1) * .5 * width;
            y = (p[1] * a + p[5] * b + p[13] + 1) * .5 * height;
        } else {
            x = (m[0] * u + m[2] * v + m[4]) * width;
            y = (1 - m[1] * u - m[3] * v - m[5]) * height;
        }
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
    }
    const w = Math.min(width, Math.ceil((maxX - minX + 68) / 64) * 64);
    const h = Math.min(height, Math.ceil((maxY - minY + 68) / 64) * 64);
    if (!(w > 0 && h > 0)) return [0, 0, width, height];
    const left = Math.max(0, Math.min(width - w, Math.floor(minX - 33)));
    const bottom = Math.max(0, Math.min(height - h, Math.floor(minY - 33)));
    return [left, bottom, w, h];
};

const texture = gl => {
    const result = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, result);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return result;
};

const upload = (gl, image) => {
    const old = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
    const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    } finally {
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, old);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip);
    }
};

// 自行取编译日志，避免 twgl 将整段作品源码和引擎代码打印到控制台。
const compile = (gl, sources, names) => {
    const program = gl.createProgram();
    if (!program) throw Error('WebGL 不可用');
    try {
        for (let i = 0; i < 2; i++) {
            const shader = gl.createShader(i ? gl.FRAGMENT_SHADER : gl.VERTEX_SHADER);
            try {
                gl.shaderSource(shader, sources[i]);
                gl.compileShader(shader);
                if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                    throw Error(gl.getShaderInfoLog(shader) || '着色器编译失败');
                }
                gl.attachShader(program, shader);
            } finally {
                gl.deleteShader(shader);
            }
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program) || '着色器链接失败');
        if (!names) return twgl.createProgramInfoFromProgram(gl, program);
        // 地图程序包含整数瓦片表，纹理单元 0~5 由 TilemapRenderer 自行绑定。
        const uniformLocations = {};
        for (const name of names) uniformLocations[name] = gl.getUniformLocation(program, name);
        uniformLocations.gdmBehind = gl.getUniformLocation(program, 'gdmBehind');
        // 瓦片的 0–5 是图集、瓦片表和光照，6 是背景，7 是标签整数纹理。
        // 不能让 twgl 按活动 uniform 的顺序把作品图片排进这些单元。
        const uniformSetters = twgl.createUniformSetters(gl, program);
        for (const name of Object.keys(uniformSetters)) {
            if (!/^gdm\d+_p_/.test(name)) continue;
            const location = gl.getUniformLocation(program, name);
            uniformLocations[name] = location;
        }
        return {program, uniformLocations, uniformSetters};
    } catch (e) {
        gl.deleteProgram(program);
        throw e;
    }
};

class Materials {
    constructor (gl) {
        this.gl = gl;
        this.cache = new Map();
        this.panels = [];
        this.textures = new TextureCache(gl);
        this.units = gl.getParameter(gl.MAX_TEXTURE_IMAGE_UNITS);
    }

    dispose () {
        const gl = this.gl;
        for (const entry of this.cache.values()) destroyProgram(gl, entry.info);
        this.cache.clear();
        this.textures.dispose();
        this.setOcclusion(null);
        if (this.capture) gl.deleteTexture(this.capture.texture);
        this.capture = null;
        this.clearPanels();
        if (this.input) gl.deleteTexture(this.input);
        if (this.stripBuffer) gl.deleteBuffer(this.stripBuffer);
        if (this.stripArray) gl.deleteVertexArray(this.stripArray);
        if (this.local) this.local.dispose();
        this.local = null;
    }

    setOcclusion (bindings) {
        const ids = new Set();
        let query = false;
        let front = false;
        if (bindings) {
            for (const [id, stack] of bindings) {
                if (stack.some(m => m.source.overlay)) ids.add(id);
                if (stack.some(m => m.source.sceneQuery)) query = true;
                if (stack.some(m => m.source.frontQuery)) front = true;
            }
        }
        if (ids.size || query) {
            if (!this.occlusion) this.occlusion = new Occlusion(this.gl);
            this.occlusion.ids = ids;
            this.occlusion.query = query || front;
            this.occlusion.front = front;
            if (!front) this.occlusion.releaseRanks();
            if (!ids.size) this.occlusion.dispose();
        } else if (this.occlusion) {
            this.occlusion.dispose();
            this.occlusion = null;
        }
    }

    program (stack, key, sources, names) {
        const id = key + ':' + stack.map(programKey).join('\n');
        let entry = this.cache.get(id);
        if (entry) {
            this.cache.delete(id);
        } else {
            if (this.cache.size >= 64) {
                const oldest = this.cache.keys().next().value;
                const first = this.cache.get(oldest);
                destroyProgram(this.gl, first.info);
                this.cache.delete(oldest);
            }
            try {
                let count = 0;
                for (const layer of stack) for (const p of layer.source.params) if (p.type === 'sampler2D') count++;
                const budget = Math.min(8, this.units - (names ? 8 :
                    1 + Number(stack.some(m => m.source.behind)) + Number(stack.some(m => m.source.overlay)) +
                    2 * Number(stack.some(m => m.source.frontQuery))));
                if (count > budget) throw Error('同组效果最多使用 ' + budget + ' 张纹理');
                entry = {info: compile(this.gl, sources(), names)};
            } catch (e) {
                entry = {info: null, error: String(e.message || 'WebGL 不可用').slice(0, 512)};
            }
        }
        this.cache.set(id, entry);
        if (entry.error) for (const m of stack) if (m.onError) m.onError(entry.error);
        return entry;
    }

    check (m) {
        if (m.source.overlay) {
            return this.program([m], 'overlay-check', () => Surface.screen([m], 'overlay')).error;
        }
        if (m.kind === 'map') {
            return this.program([m], 'tile-check', () => Surface.tile([m], tiles.vertex, tiles.fragment(false)), []).error;
        }
        return this.program([m], 'screen', () => Surface.screen([m], 'screen')).error;
    }

    sprite (stack, manager, mode, bits, variant = null, overlay = false, ranks = false) {
        const name = ranks ? 'rank:' : overlay ? 'overlay:' : 'sprite:';
        return this.program(stack, name + variant + ':' + bits,
            () => manager._compileShader(mode, bits, variant, (vs, fs) => {
                const pair = stack.length ? Surface.sprite(stack, vs, fs, variant, overlay) : [vs, fs];
                return ranks ? Surface.rank(pair, variant && variant !== 'tiled', false) : pair;
            })).info;
    }

    // 只能把连续、实参相同的实例放在一起。不能按材质重排，背景采样必须看见更早绘制的每个实例。
    canShare (first, next) {
        if (!next || next.length !== first.length) return false;
        for (let i = 0; i < first.length; i++) {
            const a = first[i];
            const b = next[i];
            if (a === b) continue;
            if (a.source !== b.source && programKey(a) !== programKey(b)) return false;
            if (a.source.timed && (a.time !== b.time || a.delta !== b.delta)) return false;
            for (const p of a.source.params) {
                if (p.type === 'sampler2D') {
                    if (a.textures?.[p.key] !== b.textures?.[p.key]) return false;
                    continue;
                }
                const x = a.values[p.key];
                const y = b.values[p.key];
                if (x === y) continue;
                if (!Array.isArray(x) || !Array.isArray(y) || x.length !== y.length) return false;
                for (let j = 0; j < x.length; j++) if (x[j] !== y[j]) return false;
            }
        }
        return true;
    }

    tile (stack, lit, vs, fs, names, ranks) {
        return this.program(stack, (ranks ? 'tile-rank:' : 'tile:') + lit, () => {
            const pair = Surface.tile(stack, vs, fs());
            return ranks ? Surface.rank(pair, false, true) : pair;
        }, names).info;
    }

    copy (clip, format) {
        const gl = this.gl;
        gl.activeTexture(gl.TEXTURE0);
        if (!this.capture) this.capture = {texture: texture(gl)};
        const cap = this.capture;
        gl.bindTexture(gl.TEXTURE_2D, cap.texture);
        const [x, y, w, h] = clip;
        if (cap.w !== w || cap.h !== h || cap.format !== format) {
            const type = format === 'rgba16f' ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;
            const channels = format === 'rgb8' ? gl.RGB : gl.RGBA;
            const internal = format === 'rgba16f' ? gl.RGBA16F : channels;
            gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, channels, type, null);
            Object.assign(cap, {w, h, format});
        }
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, x, y, w, h);
        return cap.texture;
    }

    uniforms (stack, size, format, model, projection, snapshot, overlay) {
        const {width, height} = this.gl.canvas;
        const out = {gdmSize: [width, height], gdmPixel: [1 / Math.max(1, size[0]), 1 / Math.max(1, size[1])]};
        stack.forEach((m, i) => {
            const ns = 'gdm' + i + '_';
            out[ns + 'clock'] = [m.time, m.delta];
            for (const param of m.source.params) {
                const prop = ns + 'p_' + param.key;
                if (param.type !== 'sampler2D') {
                    out[prop] = m.values[param.key];
                    continue;
                }
                const item = this.textures.get(m.textures?.[param.key], m);
                out[prop] = item.texture;
                out[ns + 'gdmSize_' + param.key] = item.size;
            }
        });
        if (overlay) {
            out.gdmMask = overlay.mask.texture;
            if (overlay.ranks) {
                out.gdmLayers = overlay.ranks.texture;
                out.gdmObjects = overlay.table;
                out.gdmTableSize = overlay.tableSize;
            }
            const p = projection;
            const m = model;
            out.gdmAxes = [
                -.5 * (p[0] * m[0] + p[4] * m[1]), -.5 * (p[1] * m[0] + p[5] * m[1]),
                .5 * (p[0] * m[4] + p[4] * m[5]), .5 * (p[1] * m[4] + p[5] * m[5])
            ];
        }
        if (stack.some(m => m.source.behind)) {
            out.gdmClip = crop(width, height, model, projection);
            if (overlay && overlay.multi) {
                // 各角色的 overlay 都看未叠加的完整世界。不能读正在写入的叠加缓冲。
                const gl = this.gl;
                gl.bindFramebuffer(gl.FRAMEBUFFER, overlay.world.framebuffer);
                try {
                    out.gdmBehind = this.copy(out.gdmClip, overlay.world.format);
                } finally {
                    gl.bindFramebuffer(gl.FRAMEBUFFER, overlay.color.framebuffer);
                }
            } else {
                out.gdmBehind = snapshot || this.copy(out.gdmClip, format);
            }
        }
        return out;
    }

    tileUniforms (info, stack, size, format, order) {
        const gl = this.gl;
        const values = this.uniforms(stack, size, format);
        if (order) values.gdmOrder = values.gdmSelf = order;
        values.gdmCellSize = size;
        let unit = 8;
        stack.forEach((m, i) => {
            for (const param of m.source.params) {
                if (param.type !== 'sampler2D') continue;
                const key = 'gdm' + i + '_p_' + param.key;
                const location = info.uniformLocations[key];
                if (location) {
                    gl.activeTexture(gl.TEXTURE0 + unit);
                    gl.bindTexture(gl.TEXTURE_2D, values[key]);
                    gl.uniform1i(location, unit++);
                }
                delete values[key];
            }
            const sel = m.selection;
            if (!sel) return;
            values['gdm' + i + '_pick'] = sel.kind === 'tag' ? sel.mask :
                sel.kind === 'cell' ? [sel.col, sel.row] : [sel.slot, sel.tile];
        });
        if (unit > 8) gl.activeTexture(gl.TEXTURE0);
        if (values.gdmBehind) {
            gl.activeTexture(gl.TEXTURE0 + 6);
            gl.bindTexture(gl.TEXTURE_2D, values.gdmBehind);
            gl.uniform1i(info.uniformLocations.gdmBehind, 6);
            gl.activeTexture(gl.TEXTURE0);
            delete values.gdmBehind;
        }
        twgl.setUniforms(info, values);
    }

    screen (renderer, stack) {
        const gl = this.gl;
        const {width, height} = gl.canvas;
        const info = this.program(stack, 'screen', () => Surface.screen(stack, 'screen')).info;
        if (!info) return;
        renderer._doExitDrawRegion();
        renderer._regionId = null;
        twgl.bindFramebufferInfo(gl, null);
        gl.viewport(0, 0, width, height);
        const snapshot = this.copy([0, 0, width, height], 'rgb8');
        gl.useProgram(info.program);
        twgl.setBuffersAndAttributes(gl, info, renderer._bufferInfo);
        twgl.setUniforms(info, {
            u_skin: snapshot,
            ...this.uniforms(stack, [width, height], 'rgb8', null, null, snapshot)
        });
        gl.disable(gl.BLEND);
        twgl.drawBufferInfo(gl, renderer._bufferInfo, gl.TRIANGLES);
        gl.enable(gl.BLEND);
    }

    // UI 树由 Canvas 2D 合成；同一舞台只延迟开一个独立上下文，复用它的画布供 drawImage 即时读取。
    filter (input, layers) {
        const stack = layers.filter(m => m.enabled);
        if (!stack.length || stack.some(m => m.source.behind)) return input;
        if (!this.local) {
            const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
            const context = canvas.getContext('webgl2', {alpha: true, antialias: false}) ||
                canvas.getContext('webgl', {alpha: true, antialias: false});
            if (!context) {
                stack[0].onError('无法创建局部界面 WebGL 上下文');
                return input;
            }
            this.local = new Materials(context);
            const local = this.local;
            canvas.addEventListener('webglcontextlost', e => {
                e.preventDefault();
                if (this.local === local) {
                    local.dispose();
                    this.local = null;
                }
            });
            this.local.quad = twgl.createBufferInfoFromArrays(context, {
                a_position: {numComponents: 2, data: [-.5, -.5, .5, -.5, -.5, .5, -.5, .5, .5, -.5, .5, .5]}
            });
            this.local.input = texture(context);
        }
        const local = this.local;
        const gl = local.gl;
        const canvas = gl.canvas;
        const info = local.program(stack, 'local', () => Surface.screen(stack, 'local')).info;
        if (!info) return input;
        if (canvas.width !== input.width) canvas.width = input.width;
        if (canvas.height !== input.height) canvas.height = input.height;
        gl.viewport(0, 0, canvas.width, canvas.height);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, local.input);
        upload(gl, input);
        gl.useProgram(info.program);
        twgl.setBuffersAndAttributes(gl, info, local.quad);
        twgl.setUniforms(info, {u_skin: local.input, ...local.uniforms(stack, [canvas.width, canvas.height])});
        twgl.drawBufferInfo(gl, local.quad, gl.TRIANGLES);
        return canvas;
    }

    clearPanels () {
        for (const panel of this.panels) this.gl.deleteTexture(panel.texture);
        this.panels.length = 0;
    }

    // 双端轨迹由粒子扩展的绘制桥调度。所有实例复用一个流式缓冲，不创建离屏画布或逐段 drawable。
    trail (vertices, color, projection, format, stack) {
        const gl = this.gl;
        if (!vertices.length || !gl.createVertexArray) return;
        const info = this.program(stack, 'trail', () => Surface.trail(stack)).info;
        if (!info) {
            if (stack.length) this.trail(vertices, color, projection, format, []);
            return;
        }
        if (!this.stripBuffer) {
            this.stripArray = gl.createVertexArray();
            this.stripBuffer = gl.createBuffer();
        }
        gl.bindVertexArray(this.stripArray);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.stripBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STREAM_DRAW);
        gl.useProgram(info.program);
        twgl.setAttributes(info.attribSetters, {a_strip: {buffer: this.stripBuffer, numComponents: 4}});
        twgl.setUniforms(info, {
            gdmTint: color,
            u_projectionMatrix: projection,
            ...this.uniforms(stack, [gl.canvas.width, gl.canvas.height], format)
        });
        gl.enable(gl.BLEND);
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.DEPTH_TEST);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 4);
        gl.bindVertexArray(null);
    }

    addPanel (image, layers, transform) {
        const gl = this.gl;
        const stack = layers.filter(m => m.enabled);
        const info = this.program(stack, 'panel', () => Surface.screen(stack, 'panel')).info;
        if (!info || !image.width || !image.height || !transform || transform.length !== 6) return false;
        gl.activeTexture(gl.TEXTURE0);
        const input = texture(gl);
        upload(gl, image);
        this.panels.push({texture: input, transform: Array.from(transform), size: [image.width, image.height], stack});
        return true;
    }

    drawPanels (renderer) {
        const gl = this.gl;
        renderer._doExitDrawRegion();
        renderer._regionId = null;
        twgl.bindFramebufferInfo(gl, null);
        gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        for (const panel of this.panels) {
            const {stack, transform} = panel;
            const info = this.program(stack, 'panel', () => Surface.screen(stack, 'panel')).info;
            if (!info) continue;
            const [a, b, c, d, e, f] = transform;
            gl.useProgram(info.program);
            twgl.setBuffersAndAttributes(gl, info, renderer._bufferInfo);
            twgl.setUniforms(info, {
                u_skin: panel.texture,
                gdmPanel: [a, b, 0, c, d, 0, e, f, 1],
                ...this.uniforms(stack, panel.size, 'rgb8', transform)
            });
            twgl.drawBufferInfo(gl, renderer._bufferInfo, gl.TRIANGLES);
        }
    }
}

module.exports = Materials;
