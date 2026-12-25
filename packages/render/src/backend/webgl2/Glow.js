import {litFragment, litMeshFragment, litTileFragment, litTileVertex, vertex, meshVertex} from './sprites.glsl';
import {litFill, screenVertex, lampVertex, lampFragment, prefilter, down, up, develop} from './lighting.glsl';
import {mood, look} from '../mood';
import {UNITS} from './units';
import {lampMaterial} from './materials.glsl';
import {cloudVertex, litCloudFragment} from './clouds.glsl';

const LEVELS = 5;
const SETS = 4;

/** 一个受光画面要的全部，和 WebGPU 那边的 Glow 对应。 */
export class Glow {
    constructor (backend) {
        this.backend = backend;
        const {gl} = backend;
        const program = (v, f) => backend._program(v, f);
        this.programs = {sprite: program(vertex, litFragment), mesh: program(meshVertex, litMeshFragment), tile: program(litTileVertex, litTileFragment), cloud: program(cloudVertex, litCloudFragment)};
        this.fill = program(screenVertex, litFill);
        this.lamps = program(lampVertex, lampFragment());
        this.passes = {prefilter, down, up, develop};
        for (const name of Object.keys(this.passes)) this.passes[name] = program(screenVertex, this.passes[name]);
        this.empty = gl.createVertexArray();
        this.mirrors = {};
        this.sets = new Map(); // 画面大小 → 一套图
        this.targets = [];
    }

    /** still：这一帧不画灯图（斜着看的画面自己算光），留一张空的给最后调色。 */
    prepare (lighting, width, height, Mirror, still = false) {
        const {gl} = this.backend;
        for (const name of ['lights', 'surfaces', 'shadows', 'casts']) {
            gl.activeTexture(gl.TEXTURE0 + UNITS[name]);
            if (!this.mirrors[name]) this.mirrors[name] = new Mirror(gl);
            this.mirrors[name].sync(lighting[name]);
            this.backend._bind(UNITS[name], this.mirrors[name].texture);
        }
        this.mood = mood(lighting, width, height);
        this.look = look(lighting, width / height);
        const k = lighting.scene.resolution;
        const layers = lighting.batches.length;
        const size = [width, height, k, layers].join();
        // 分屏、小地图大小不一，各留一套，不用每帧重建
        if (!this.sets.has(size)) {
            if (this.sets.size >= SETS) this._drop();
            this.sets.set(size, {
                scene: this._make(width, height), lit: this._makeLayers(width * k, height * k, layers),
                levels: Array.from({length: LEVELS}, (_, i) => this._make(width / 2 ** (i + 1), height / 2 ** (i + 1)))
            });
        }
        Object.assign(this, this.sets.get(size));
        if (!still) return;
        this.look.fill(0, 16, 20);
        this._target({...this.lit, framebuffer: this.lit.framebuffers[0]}, true);
    }

    drawLamps ({batches}, matrix) {
        const {gl} = this.backend;
        for (const unit of [UNITS.lightMap, UNITS.towardMap, UNITS.haloMap, UNITS.apartMap]) this._bindLayers(unit, null);
        const draw = ({program, uniforms}, first, some, values) => {
            gl.useProgram(program);
            gl.uniform4f(uniforms.linear, matrix[0], matrix[1], matrix[2], matrix[3]);
            gl.uniform2f(uniforms.offset, matrix[4], matrix[5]);
            gl.uniform1i(uniforms.firstLamp, first);
            if (values) gl.uniform4fv(uniforms.gdm, values);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, some);
        };
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.bindVertexArray(this.empty);
        batches.forEach((batch, layer) => {
            this._target({...this.lit, framebuffer: this.lit.framebuffers[layer]}, true);
            for (const {first, count, custom} of layer > 0 ? [batches[0], batch] : [batch]) {
                if (count > custom.length) draw(this.lamps, first, count - custom.length, null);
                for (const {row, effect} of custom) {
                    const {material} = effect;
                    // 编不过就照普通的灯画
                    const own = this.backend.dresser.program('lamp', material, lampVertex, written => lampFragment(lampMaterial(written)));
                    draw(own || this.lamps, row, 1, own && material.pack([0, 0, 1, 1], 1, [1, 1]));
                }
            }
        });
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    /** 开始画受光的场景。 */
    beginScene (background) {
        const {backend} = this;
        const {gl} = backend;
        this._target(this.scene, true);
        this._bindLayers(UNITS.lightMap, this.lit.textures[0]);
        this._bindLayers(UNITS.towardMap, this.lit.textures[1]);
        this._bindLayers(UNITS.apartMap, this.lit.textures[3]);
        for (const {program, uniforms} of [...Object.values(this.programs), this.fill]) {
            gl.useProgram(program);
            gl.uniform4fv(uniforms.mood, this.mood);
        }
        if (!background) return;
        gl.uniform4f(this.fill.uniforms.background, ...background);
        gl.bindVertexArray(this.empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    /** 泛光，然后调好色画到 framebuffer 的 [x, y, 宽, 高]（左下角起）。 */
    finish (framebuffer, area) {
        const {backend, passes, levels} = this;
        const {gl} = backend;
        // 这几个单元上可能还绑着正要画进去的图
        backend._bind(UNITS.glowMap, null);
        this._bindLayers(UNITS.towardMap, null);
        this._bindLayers(UNITS.haloMap, this.lit.textures[2]);
        gl.disable(gl.BLEND);
        this._screen(passes.prefilter, this.scene, levels[0]);
        for (let i = 1; i < LEVELS; i++) this._screen(passes.down, levels[i - 1], levels[i]);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        for (let i = LEVELS - 1; i > 0; i--) this._screen(passes.up, levels[i], levels[i - 1]);
        gl.disable(gl.BLEND);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.viewport(...area);
        gl.scissor(...area);
        backend._bind(UNITS.glowMap, levels[0].textures[0]);
        gl.useProgram(passes.develop.program);
        gl.uniform2f(passes.develop.uniforms.origin, area[0], area[1] + area[3]);
        gl.uniform1f(passes.develop.uniforms.flip, framebuffer ? 1 : 0);
        this._screen(passes.develop, this.scene, null);
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    _screen ({program, uniforms}, source, target) {
        const {gl} = this.backend;
        if (target) this._target(target, false);
        this.backend._bind(UNITS.source, source.textures[0]);
        gl.useProgram(program);
        gl.uniform4fv(uniforms.look, this.look);
        gl.bindVertexArray(this.empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    _target ({framebuffer, width, height}, clear) {
        const {gl} = this.backend;
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.viewport(0, 0, width, height);
        gl.scissor(0, 0, width, height);
        if (!clear) return;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
    }

    _make (w, h, count = 1) {
        const {gl} = this.backend;
        const width = Math.max(1, Math.round(w));
        const height = Math.max(1, Math.round(h));
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        const textures = Array.from({length: count}, (_, i) => {
            const texture = gl.createTexture();
            this.backend._bind(UNITS.source, texture);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, width, height);
            for (const [key, value] of [
                [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
                [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]
            ]) gl.texParameteri(gl.TEXTURE_2D, key, value);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, texture, 0);
            return texture;
        });
        gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
        const target = {framebuffer, textures, width, height};
        this.targets.push(target);
        return target;
    }

    _bindLayers (unit, texture) {
        const {gl} = this.backend;
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    }

    /** 灯图：光、方向、光晕、物体影子四张，各有 layers 层，一层一个帧缓冲。 */
    _makeLayers (w, h, layers) {
        const {gl} = this.backend;
        const width = Math.max(1, Math.round(w));
        const height = Math.max(1, Math.round(h));
        const textures = [0, 1, 2, 3].map(() => {
            const texture = gl.createTexture();
            this._bindLayers(UNITS.lightMap, texture);
            gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA16F, width, height, layers);
            this.backend._filter();
            return texture;
        });
        this._bindLayers(UNITS.lightMap, null);
        const framebuffers = Array.from({length: layers}, (_, layer) => {
            const framebuffer = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            textures.forEach((texture, i) => gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, texture, 0, layer));
            gl.drawBuffers(textures.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
            return framebuffer;
        });
        const target = {framebuffers, textures, width, height};
        this.targets.push(target);
        return target;
    }

    _drop () {
        const {gl} = this.backend;
        for (const {framebuffer, framebuffers = [framebuffer], textures} of this.targets) {
            for (const each of framebuffers) gl.deleteFramebuffer(each);
            for (const texture of textures) gl.deleteTexture(texture);
        }
        this.targets = [];
        this.sets.clear();
    }
}
