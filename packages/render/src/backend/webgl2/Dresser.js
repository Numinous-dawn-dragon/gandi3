import {BLOCK, footprint} from '../../core/Material';
import {flatSpace} from '../../core/Space';
import {IMAGE_WIDTH} from '../../core/Images';
import {
    cloudMaterial, spriteMaterial, screenMaterial, meshMaterial, overlayMaterial, rankFragment, rankMeshFragment, tileVertex
} from './materials.glsl';
import {screenVertex} from './lighting.glsl';
import {meshVertex, vertex, wideVertex} from './sprites.glsl';
import {richCloudVertex} from './clouds.glsl';
import {UNITS} from './units';

const KEEP = 128; // 最多留这么多个编好的程序，久不用的先扔

/** 给角色和画面穿上作者写的着色器：编译、备份后面的画面、填参数。 */
export class Dresser {
    constructor (backend) {
        this.backend = backend;
        this.programs = new Map();
        this.behind = null;
        this.front = null; // 前景那一遍的两张图，见 uncover
        this.past = null; // 上一帧画完的样子，见 Material.past
    }

    /** 换成这个材质的程序。编不过就什么也不换，照普通角色画。 */
    dress (material, world, id) {
        const {backend} = this;
        const {gl, brush} = backend;
        const item = this._program(brush.lit ? 'lit' : 'sprite', material, material.wide ? () => wideVertex(BLOCK) : vertex,
            written => spriteMaterial(written, brush.lit, material.lit, material.raw));
        if (!item) return false;
        if (material.behind) {
            const box = footprint(world, backend.imageTable, id, brush.through(id), brush.area);
            if (box) this._copy(box);
        }
        brush.aim(item);
        if (brush.lit) gl.uniform4fv(item.uniforms.mood, backend.glow.mood);
        const at = world.imageOf(id) * IMAGE_WIDTH;
        const {data} = backend.imageTable.table;
        this._fill(item, material, [data[at + 5], data[at + 6]], id, world);
        return true;
    }

    /** 网格和瓦片的程序，没有就照普通的画。 */
    dressMesh (material, world, id, tile) {
        const {backend} = this;
        const {gl, brush} = backend;
        const kind = `${brush.lit ? 'lit ' : ''}${tile ? 'tile' : 'mesh'}`;
        const item = this._program(kind, material, tile ? tileVertex : meshVertex, written => meshMaterial(written, brush.lit, material.lit, tile, material.raw));
        if (!item) return null;
        const [left, bottom, width, height] = brush.area;
        if (material.behind) this._copy([left, bottom, left + width, bottom + height]);
        brush.aim(item);
        if (brush.lit) gl.uniform4fv(item.uniforms.mood, backend.glow.mood);
        this._fill(item, material, [1, 1], id, world);
        return item;
    }

    dressCloud (material, world, id) {
        const {backend} = this;
        const {gl, brush} = backend;
        const item = this._program(brush.lit ? 'lit cloud' : 'cloud', material, richCloudVertex, written => cloudMaterial(written, brush.lit));
        if (!item) return null;
        const [left, bottom, width, height] = brush.area;
        if (material.behind) this._copy([left, bottom, left + width, bottom + height]);
        brush.aim(item);
        if (brush.lit) gl.uniform4fv(item.uniforms.mood, backend.glow.mood);
        this._fill(item, material, [1, 1], id, world);
        return item;
    }

    program (...rest) {
        return this._program(...rest);
    }

    /**
     * 有 overlay 的角色：把盖在它上面的东西单独画一遍，看哪里挡住了它，再照作者的意思补一层。
     * 从最前面的往后做，前景只添不减，每样东西最多多画一遍。
     */
    uncover ({world, without}, mirror, programs) {
        if (programs.plain) return;
        const runs = [];
        for (const [name, plan] of mirror.plans) if (name !== without) for (const run of plan.runs) runs.push([mirror.orders.get(name), run]);
        const subjects = runs.map(([, {material, parts, id}], i) => (material && material.overlay && !parts && world.isVisible(id) ? i : -1)).filter(i => i >= 0);
        if (subjects.length === 0) return;
        const {backend} = this;
        const {gl, brush} = backend;
        const [width, height] = brush.size;
        const front = this._front(width, height);
        const aim = target => {
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
            gl.clear(gl.COLOR_BUFFER_BIT);
        };
        const fresh = (from, to, kinds) => {
            for (const item of [kinds.mesh, kinds.sprite]) brush.aim(item);
            for (let i = from; i < to; i++) backend._drawRun(...runs[i], kinds, null, world);
        };
        const lit = brush.lit;
        const main = brush.framebuffer;
        brush.lit = false;
        gl.clearColor(0, 0, 0, 0);
        if (subjects.some(i => runs[i][1].material.layers.some(({source}) => source.frontQuery))) {
            aim(front.ranks);
            gl.disable(gl.BLEND);
            fresh(subjects[0] + 1, runs.length, front.programs);
            gl.enable(gl.BLEND);
        }
        aim(front.cover);
        let end = runs.length;
        for (const at of subjects.reverse()) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, front.cover.framebuffer);
            fresh(at + 1, end, {...backend.programs, plain: true});
            end = at + 1;
            const [owners, run] = runs[at];
            const item = this._program('overlay', run.material, vertex, overlayMaterial);
            if (!item) continue;
            gl.bindFramebuffer(gl.FRAMEBUFFER, main);
            brush.aim(item);
            const row = world.imageOf(run.id) * IMAGE_WIDTH;
            const {data} = backend.imageTable.table;
            this._fill(item, run.material, [data[row + 5], data[row + 6]], run.id, world);
            backend._bind(UNITS.foreMap, front.cover.texture);
            backend._bind(UNITS.rankMap, front.ranks.texture);
            backend._bindArray(run.solo ? backend.surfaces.get(run.solo).texture : backend.atlas);
            owners.draw(run.from, run.count);
            backend._bind(UNITS.foreMap, null);
            backend._bind(UNITS.rankMap, null);
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, main);
        brush.lit = lit;
    }

    _front (width, height) {
        const {gl} = this.backend;
        const old = this.front;
        if (old && old.width === width && old.height === height) return old;
        const make = () => {
            const texture = gl.createTexture();
            this.backend._bind(UNITS.foreMap, texture);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            const framebuffer = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
            this.backend._bind(UNITS.foreMap, null);
            return {texture, framebuffer};
        };
        if (old) {
            for (const {texture, framebuffer} of [old.cover, old.ranks]) {
                gl.deleteTexture(texture);
                gl.deleteFramebuffer(framebuffer);
            }
        }
        const programs = old ? old.programs : {
            plain: true, cloud: null, sprite: this.backend._program(vertex, rankFragment), mesh: this.backend._program(meshVertex, rankMeshFragment)
        };
        this.front = {width, height, cover: make(), ranks: make(), programs};
        return this.front;
    }

    /** 画面画完了，再过它自己的几叠效果。 */
    finish (view) {
        const {backend} = this;
        const {gl, brush} = backend;
        for (const material of view.effects) {
            const item = this._program(material.deep ? 'deep screen' : 'screen', material, screenVertex, written => screenMaterial(written, material.deep, material.past));
            if (!item) continue;
            const [left, bottom, width, height] = brush.area;
            this._copy([left, bottom, left + width, bottom + height]);
            gl.useProgram(item.program);
            this._fill(item, material, [width, height], 0, null);
            if (material.deep) this._reveal(item, view);
            if (material.past) backend._bind(UNITS.foreMap, this._remembered());
            gl.bindVertexArray(this.empty || (this.empty = gl.createVertexArray()));
            gl.disable(gl.BLEND);
            gl.drawArrays(gl.TRIANGLES, 0, 3);
            gl.enable(gl.BLEND);
            if (!material.past) continue;
            backend._bind(UNITS.foreMap, this.past.texture);
            gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, left, bottom, left, bottom, width, height);
            backend._bind(UNITS.foreMap, null);
        }
        for (const unit of [UNITS.deepMap, UNITS.sunMap]) backend._bind(unit, null);
    }

    /** 和画面一样大的一张图，画完一帧抄进去。大小变了就从空的开始。 */
    _remembered () {
        const {backend} = this;
        const {gl, brush} = backend;
        const [width, height] = brush.size;
        const old = this.past;
        if (old && old.width === width && old.height === height) return old.texture;
        if (old) gl.deleteTexture(old.texture);
        const texture = gl.createTexture();
        backend._bind(UNITS.foreMap, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, brush.format, width, height);
        for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.LINEAR);
        this.past = {texture, width, height};
        return texture;
    }

    /** 整屏的效果要的深度和太阳影子。平着看的画面只能换算坐标。 */
    _reveal ({uniforms}, view) {
        const {backend} = this;
        const {gl, diorama} = backend;
        const stage = diorama && diorama.recall(view);
        if (!this.blank) this.blank = [false, true].map(compared => this._blankDepth(compared));
        gl.uniform4fv(uniforms.space, stage ? stage.staging.block : flatSpace(view.camera.transform(), view.world.lighting, false));
        backend._bind(UNITS.deepMap, stage ? stage.clear.depth : this.blank[0]);
        backend._bind(UNITS.sunMap, stage && stage.staging.sun ? stage.sun.texture : this.blank[1]);
    }

    _blankDepth (compared) {
        const {gl} = this.backend;
        const texture = gl.createTexture();
        this.backend._bind(UNITS.deepMap, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, 1, 1);
        for (const key of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, key, gl.NEAREST);
        if (compared) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        return texture;
    }

    _fill ({uniforms}, material, size, id, world) {
        const {backend} = this;
        const {gl, brush} = backend;
        backend._bind(UNITS.behindMap, this.behind && this.behind.texture);
        gl.uniform4fv(uniforms.gdm, material.pack(brush.area, brush.flip, size, world, id, material.place));
    }

    _program (kind, material, vertexCode, build) {
        const key = `${kind}\n${material.key}`;
        let item = this.programs.get(key);
        if (item === undefined) {
            try {
                const written = material.write('glsl');
                item = this.backend._program(typeof vertexCode === 'function' ? vertexCode(written) : vertexCode, build(written));
            } catch (error) {
                item = null;
                material.fail(String(error.message).slice(0, 512));
            }
            if (this.programs.size >= KEEP) {
                const [oldest, old] = this.programs.entries().next().value;
                if (old) this.backend.gl.deleteProgram(old.program);
                this.programs.delete(oldest);
            }
        } else this.programs.delete(key);
        this.programs.set(key, item);
        return item;
    }

    /** 把目标上 [左, 下, 右, 上] 这块原样抄到一张同样大小的图里。 */
    _copy ([left, bottom, right, top]) {
        const {backend} = this;
        const {gl, brush} = backend;
        const [width, height] = brush.size;
        const old = this.behind;
        if (!old || old.width !== width || old.height !== height || old.format !== brush.format) {
            if (old) gl.deleteTexture(old.texture);
            const texture = gl.createTexture();
            this.behind = {texture, width, height, format: brush.format};
            backend._bind(UNITS.behindMap, texture);
            gl.texStorage2D(gl.TEXTURE_2D, 1, brush.format, width, height);
            for (const [key, value] of [
                [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
                [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]
            ]) gl.texParameteri(gl.TEXTURE_2D, key, value);
        } else backend._bind(UNITS.behindMap, old.texture);
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, left, bottom, left, bottom, right - left, top - bottom);
    }
}
