import {PAGE_ROWS, PAGE_SHIFT} from '../../core/Table';
import {PAGE_SIZE} from '../../core/Images';
import {EXTRA_WIDTH, VERTEX_WIDTH} from '../../core/Mesh';
import {fit} from '../fit';
import {Glow} from './Glow';
import {UNITS} from './units';
import {MeshPool, quadIndices} from '../meshes';
import {BLENDS, GL_FACTORS, blendOf, inkBlend} from '../blends';
import {trimmed} from '../../core/Camera';
import {PARTICLE_WIDTH, RICH_WIDTH} from '../../core/Cloud';
import {MARK_WIDTH} from '../../core/Ink';
import {vertex, fragment, meshVertex, meshFragment, inkVertex, inkFragment} from './sprites.glsl';
import {cloudVertex, cloudFragment} from './clouds.glsl';
import {Dresser} from './Dresser';
import {Diorama} from './Diorama';
import {reduced, startingTier} from '../../core/Staging';


/** 一张表的纹理镜像：一页占一行，只传改过的行。 */
class Mirror {
    constructor (gl) {
        this.gl = gl;
        this.texture = null;
        this.rows = 0;
    }

    sync (table) {
        const {gl} = this;
        const float = table.type === 'f32';
        const width = PAGE_ROWS * table.width / 4;
        const format = float ? gl.RGBA : gl.RGBA_INTEGER;
        const type = float ? gl.FLOAT : gl.UNSIGNED_INT;
        const write = (row, rows) => gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, row >>> PAGE_SHIFT, width,
            rows >>> PAGE_SHIFT, format, type, table.data, row * table.width);
        if (this.rows === table.rows) {
            if (!table.anyDirty) return;
            gl.bindTexture(gl.TEXTURE_2D, this.texture);
            table.flush(write);
            return;
        }
        this.destroy();
        this.rows = table.rows;
        this.texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this.texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, float ? gl.RGBA32F : gl.RGBA32UI, width, table.rows >>> PAGE_SHIFT);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        write(0, table.rows);
        table.flush(() => {});
    }

    destroy () {
        if (this.texture) this.gl.deleteTexture(this.texture);
    }
}

class OrderMirror {
    constructor (gl) {
        this.gl = gl;
        this.size = 0;
        this.buffer = gl.createBuffer();
        this.array = gl.createVertexArray();
        gl.bindVertexArray(this.array);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribDivisor(0, 1);
        gl.bindVertexArray(null);
    }

    sync (order) {
        const {gl} = this;
        const {list} = order;
        const fresh = this.size !== list.length;
        if (fresh || order.dirtyTo > order.dirtyFrom) {
            gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
            if (fresh) gl.bufferData(gl.ARRAY_BUFFER, list, gl.DYNAMIC_DRAW);
            else {
                const from = order.dirtyFrom;
                gl.bufferSubData(gl.ARRAY_BUFFER, from * 4, list, from, order.dirtyTo - from);
            }
            this.size = list.length;
        }
        order.clean();
    }

    draw (from, count) {
        const {gl} = this;
        gl.bindVertexArray(this.array);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 4, from * 4);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }

    destroy () {
        this.gl.deleteBuffer(this.buffer);
        this.gl.deleteVertexArray(this.array);
    }
}

/** 画笔层的账。只传新添的几笔。 */
class MarkMirror {
    constructor (gl) {
        this.gl = gl;
        this.buffer = gl.createBuffer();
        this.array = gl.createVertexArray();
        this.size = 0;
        this.written = 0;
        this.epoch = -1;
        gl.bindVertexArray(this.array);
        for (const at of [0, 1, 2]) {
            gl.enableVertexAttribArray(at);
            gl.vertexAttribDivisor(at, 1);
        }
        gl.bindVertexArray(null);
    }

    sync ({marks, count, epoch}) {
        const {gl} = this;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        if (this.size !== marks.length || this.epoch !== epoch) {
            // 从头写起时换一块新的，不等显卡用完上一帧的
            this.size = marks.length;
            this.epoch = epoch;
            this.written = 0;
            gl.bufferData(gl.ARRAY_BUFFER, marks.byteLength, gl.DYNAMIC_DRAW);
        }
        if (count > this.written) {
            const from = this.written * MARK_WIDTH;
            gl.bufferSubData(gl.ARRAY_BUFFER, from * 4, marks, from, count * MARK_WIDTH - from);
            this.written = count;
        }
    }

    draw (from, count) {
        const {gl} = this;
        const stride = MARK_WIDTH * 4;
        gl.bindVertexArray(this.array);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        gl.vertexAttribPointer(0, 4, gl.FLOAT, false, stride, from * stride);
        gl.vertexAttribPointer(1, 1, gl.FLOAT, false, stride, from * stride + 16);
        gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, stride, from * stride + 20);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    }

    destroy () {
        this.gl.deleteBuffer(this.buffer);
        this.gl.deleteVertexArray(this.array);
    }
}

export class WebGL2Backend {
    static async create (canvas, options = {}) {
        const gl = canvas.getContext('webgl2', {
            alpha: true, antialias: false, depth: false, stencil: false, powerPreference: options.powerPreference
        });
        return gl ? new WebGL2Backend(canvas, gl) : null;
    }

    constructor (canvas, gl) {
        this.name = 'webgl2';
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        this.gpu = String((info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) || '');
        this.canvas = canvas;
        this.gl = gl;
        this.lost = new Promise(resolve => canvas.addEventListener('webglcontextlost', event => {
            event.preventDefault();
            resolve(event);
        }, {once: true}));
        this.restored = new Promise(resolve => {
            canvas.addEventListener('webglcontextrestored', resolve, {once: true});
        });
        this.programs = {sprite: this._program(vertex, fragment), mesh: this._program(meshVertex, meshFragment), cloud: this._program(cloudVertex, cloudFragment), ink: this._program(inkVertex(false), inkFragment(false)), line: this._program(inkVertex(true), inkFragment(true))};
        // 光照要能往浮点图里画
        this.loser = gl.getExtension('WEBGL_lose_context');
        this.canGlow = Boolean(gl.getExtension('EXT_color_buffer_float'));
        this.glow = null;
        this.meshes = new MeshPool(() => this._makeMesh(), (item, mesh) => this._writeMesh(item, mesh), item => {
            gl.deleteVertexArray(item.array);
            gl.deleteBuffer(item.vertices);
            if (item.indices) gl.deleteBuffer(item.indices);
            if (item.extra) gl.deleteBuffer(item.extra);
        });
        this.clouds = new MeshPool(() => this._makeCloud(), (item, cloud) => this._writeCloud(item, cloud), item => {
            gl.deleteVertexArray(item.array);
            gl.deleteBuffer(item.buffer);
            if (item.extra) gl.deleteBuffer(item.extra);
        });
        this.dresser = new Dresser(this);
        this.diorama = null;
        this.tier = startingTier(this.gpu); // 斜着看时的画质，见 Staging.TIERS
        this.quads = {buffer: gl.createBuffer(), count: 0};
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.enable(gl.SCISSOR_TEST);
        this.images = new Mirror(gl);
        this.worlds = new Map();
        this.inks = new Map();
        this.maxSide = Math.min(8192, gl.getParameter(gl.MAX_TEXTURE_SIZE));
        this.surfaces = new Map();
        this.fences = []; // 每帧末尾一个记号，显卡做到那儿就亮
        this.spent = 0; // 显卡做一帧大约几毫秒
        this.finished = 0;
        this.atlas = null;
        this.pages = 0;
        this.reservePages(1);
    }

    /** 上下文丢了，请浏览器还回来。有的浏览器不要就一直不还。 */
    askBack () {
        try {
            if (this.loser && this.gl.isContextLost()) this.loser.restoreContext();
        } catch (error) {
            // 还没丢干净，或者浏览器不准再要：等下一次
        }
    }

    reservePages (count) {
        const {gl} = this;
        if (this.pages >= count) return;
        const old = this.atlas;
        const oldPages = this.pages;
        this.pages = Math.min(Math.max(count, oldPages * 2), gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS));
        this.atlas = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0 + UNITS.atlas);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlas);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, PAGE_SIZE, PAGE_SIZE, this.pages);
        this._filter();
        if (!old) return;
        const reader = gl.createFramebuffer();
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, reader);
        for (let page = 0; page < oldPages; page++) {
            gl.framebufferTextureLayer(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, old, 0, page);
            gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, page, 0, 0, PAGE_SIZE, PAGE_SIZE);
        }
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.deleteFramebuffer(reader);
        gl.deleteTexture(old);
    }

    writeImage (page, x, y, source) {
        this._upload(this.atlas, page, x, y, source);
    }

    /** 参数和 WebGPUBackend.draw 一样。 */
    draw (views, images, surface = null) {
        const {gl} = this;
        const target = surface ? this.surfaces.get(surface.id) : this.canvas;
        gl.activeTexture(gl.TEXTURE0 + UNITS.images);
        this.images.sync(images.table);
        this.imageTable = images;
        for (const world of new Set(views.map(view => view.world))) this._syncWorld(world);

        gl.bindFramebuffer(gl.FRAMEBUFFER, surface ? target.framebuffer : null);
        gl.scissor(0, 0, target.width, target.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        this.meshes.tick();
        this.clouds.tick();
        if (this.diorama) this.diorama.tick();
        this._bind(UNITS.images, this.images.texture);
        gl.activeTexture(gl.TEXTURE0 + UNITS.masks);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlas);
        // 屏幕的原点在左下角；画进图里时上下翻过来存，取的时候就和普通图片一样是从上往下
        const flip = surface ? -1 : 1;
        for (const view of views) {
            const area = view.area(target.width, target.height);
            if (!area) continue;
            const [left, top, width, height] = area;
            const bottom = surface ? top : target.height - top - height;
            const {lighting} = view.world;
            const size = view.camera.tilted ? reduced(width, height, this.tier) : null;
            if (size) {
                this._drawReduced(view, size, [left, bottom, width, height], surface ? target.framebuffer : null);
                continue;
            }
            if (view.camera.tilted) {
                this._drawTilted(view, [left, bottom, width, height], surface ? target.framebuffer : null);
                this.brush = {area: [left, bottom, width, height], flip, format: gl.RGBA8, lit: false, size: [target.width, target.height]};
                this.dresser.finish(view);
                continue;
            }
            if ((!surface || view.lit) && !view.plain && this.canGlow && lighting && lighting.enabled) {
                this._drawLit(view, [left, bottom, width, height], surface ? target.framebuffer : null);
                this.brush = {area: [left, bottom, width, height], flip, format: gl.RGBA8, lit: false, size: [target.width, target.height]};
                this.dresser.finish(view);
                continue;
            }
            gl.viewport(left, bottom, width, height);
            gl.scissor(left, bottom, width, height);
            if (view.background) {
                gl.clearColor(...view.background);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
            this.brush = {area: [left, bottom, width, height], flip, format: gl.RGBA8, lit: false, size: [target.width, target.height]};
            this._drawView(view, this.programs, flip, surface);
            this.dresser.finish(view);
        }
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        if (surface) return;
        this.fences.push({sync: gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0), sent: performance.now()});
        gl.flush();
        // 没人来问也不能越攒越多
        if (this.fences.length > 8) gl.deleteSync(this.fences.shift().sync);
    }

    /** 往画笔层的几张图上补几笔。jobs 是 [{sheet, surface, from: 从第几笔起, clear: 先擦干净}]。 */
    drawInk (ink, jobs, images) {
        const {gl} = this;
        const {ink: mixed, line} = this.programs;
        let mirror = this.inks.get(ink);
        if (!mirror) this.inks.set(ink, mirror = {sprites: new Mirror(gl), links: new Mirror(gl), marks: new MarkMirror(gl)});
        for (const [unit, table, own] of [[UNITS.images, images.table, this.images], [UNITS.sprites, ink.sprites, mirror.sprites], [UNITS.links, ink.links, mirror.links]]) {
            gl.activeTexture(gl.TEXTURE0 + unit);
            own.sync(table);
            gl.bindTexture(gl.TEXTURE_2D, own.texture);
        }
        gl.activeTexture(gl.TEXTURE0 + UNITS.masks);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.atlas);
        mirror.marks.sync(ink);
        gl.useProgram(mixed.program);
        gl.uniform1ui(mixed.uniforms.mask, 0xffffffff);
        for (const {sheet: {matrix, box, gap}, surface, from, clear} of jobs) {
            const {framebuffer, width, height} = this.surfaces.get(surface.id);
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            gl.viewport(0, 0, width, height);
            gl.scissor(0, 0, width, height);
            if (clear) {
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
            // 图是从上往下存的，见 draw
            for (const {program, uniforms} of [mixed, line]) {
                gl.useProgram(program);
                gl.uniform4f(uniforms.linear, matrix[0], 0, 0, -matrix[3]);
                gl.uniform2f(uniforms.offset, matrix[4], -matrix[5]);
                gl.uniform4f(uniforms.cells, box[0], box[1], gap[0], gap[1]);
            }
            const whole = [0, 0, width, height];
            for (const {from: at, count, solo, plain, mix} of ink.runs(from)) {
                if (solo && !this.surfaces.has(solo)) continue;
                const spot = mix && mix.clip ? trimmed(matrix.map((n, k) => (k % 2 ? -n : n)), mix.clip, whole) : whole;
                if (!spot) continue;
                gl.scissor(...spot);
                this._blend(inkBlend(mix && mix.blend));
                gl.useProgram((plain ? line : mixed).program);
                if (!plain) this._bindArray(solo ? this.surfaces.get(solo).texture : this.atlas);
                mirror.marks.draw(at, count);
            }
            this._blend('alpha');
        }
        gl.bindVertexArray(null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }

    releaseInk (ink) {
        const mirror = this.inks.get(ink);
        if (!mirror) return;
        for (const part of Object.values(mirror)) part.destroy();
        this.inks.delete(ink);
    }

    /** 读回一张图的像素：预乘的 rgba8，从上往下。显卡做完才有，不等在那儿。 */
    async readSurface (id, width, height) {
        const {gl} = this;
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, width * height * 4, gl.STREAM_READ);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.surfaces.get(id).framebuffer);
        gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        while (gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED) await new Promise(resolve => setTimeout(resolve, 4));
        if (gl.isContextLost()) throw new Error('显卡断开了');
        gl.deleteSync(sync);
        const data = new Uint8Array(width * height * 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buffer);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteBuffer(buffer);
        return data;
    }

    /** 交出去的画面显卡还有几帧没做完。 */
    get backlog () {
        const {gl, fences} = this;
        while (fences.length > 0 && gl.getSyncParameter(fences[0].sync, gl.SYNC_STATUS) !== gl.UNSIGNALED) {
            const {sync, sent} = fences.shift();
            gl.deleteSync(sync);
            const now = performance.now();
            this.spent += (now - Math.max(sent, this.finished) - this.spent) * 0.1;
            this.finished = now;
        }
        return fences.length;
    }

    /** 用这个镜头看时，正因为挡着人而变透的角色。 */
    faded (camera) {
        for (const [view, {staging}] of this.diorama ? this.diorama.stages : []) {
            if (view.camera === camera) return new Set([...staging.fades].filter(([, {on}]) => on).map(([id]) => id));
        }
        return new Set();
    }

    /** 这块斜着看的画面还有东西在动，下一帧要接着画。 */
    restless (view) {
        const stage = this.diorama && this.diorama.stages.get(view);
        return Boolean(stage && stage.staging.busy);
    }

    _bindWorld (world) {
        const mirror = this.worlds.get(world);
        this._bind(UNITS.sprites, mirror.sprites.texture);
        this._bind(UNITS.links, mirror.links.texture);
        return mirror;
    }

    /** 斜着看的画面，见 Diorama。受光时借 Glow 泛光、调色。 */
    _drawTilted (view, area, framebuffer) {
        const {gl} = this;
        const {lighting} = view.world;
        if (!this.diorama) this.diorama = new Diorama(this, () => new OrderMirror(gl));
        if (!(this.canGlow && lighting && lighting.enabled)) {
            this.diorama.draw(view, area, framebuffer, null);
            return;
        }
        if (!this.glow) this.glow = new Glow(this);
        const {glow} = this;
        glow.prepare(lighting, area[2], area[3], Mirror, true);
        this.diorama.draw(view, area, framebuffer, glow);
        glow.finish(framebuffer, area);
    }

    /** 画小一点，连整屏的效果一起做完，再放大到 area。中间那张和普通图片一样从上往下存。 */
    _drawReduced (view, [w, h], [left, bottom, width, height], framebuffer) {
        const {gl} = this;
        if (!this.diorama) this.diorama = new Diorama(this, () => new OrderMirror(gl));
        const small = this.diorama.canvasOf(view, w, h);
        this._drawTilted(view, [0, 0, w, h], small.framebuffer);
        this.brush = {area: [0, 0, w, h], flip: -1, format: gl.RGBA8, lit: false, size: [w, h]};
        this.dresser.finish(view);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, small.framebuffer);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
        gl.scissor(left, bottom, width, height);
        const [from, to] = framebuffer ? [bottom, bottom + height] : [bottom + height, bottom];
        gl.blitFramebuffer(0, 0, w, h, left, from, left + width, to, gl.COLOR_BUFFER_BIT, gl.LINEAR);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
    }

    /** 让这几个程序按这个镜头画。 */
    _aimView (view, programs, flip) {
        const {gl} = this;
        const matrix = view.camera.transform();
        const pinned = view.camera.pinned();
        this.brush.mask = view.camera.mask;
        this.brush.framebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
        this.brush.through = id => view.camera.through(view.world, id).map((n, i) => (i % 2 ? n * flip : n));
        const {depths} = view.world;
        const layers = depths.length > 1 ? new Float32Array(depths.length * 8) : null;
        depths.forEach((depth, i) => {
            if (!depth) return;
            const [a, b, c, d, tx, ty] = view.camera.depth(depth);
            layers.set([a, b * flip, c, d * flip, tx, ty * flip], i * 8);
        });
        this.brush.aim = ({program, uniforms}) => {
            gl.useProgram(program);
            gl.uniform4f(uniforms.linear, matrix[0], matrix[1] * flip, matrix[2], matrix[3] * flip);
            gl.uniform2f(uniforms.offset, matrix[4], matrix[5] * flip);
            gl.uniform4f(uniforms.pinned, pinned[0], pinned[3] * flip, pinned[4], pinned[5] * flip);
            gl.uniform1ui(uniforms.mask, view.camera.mask);
            if (layers) gl.uniform4fv(uniforms.depths, layers);
        };
        for (const item of [programs.cloud, programs.mesh, programs.tile, programs.sprite]) if (item) this.brush.aim(item);
    }

    _drawView (view, programs, flip, surface) {
        this._aimView(view, programs, flip);
        const mirror = this._bindWorld(view.world);
        for (const [name, run] of view.runs(mirror.plans)) this._drawRun(mirror.orders.get(name), run, programs, surface, view.world);
        this.dresser.uncover(view, mirror, programs);
    }

    /** 受光的画面先画进浮点图，再调色画到屏幕上。 */
    _drawLit (view, area, framebuffer) {
        if (!this.glow) this.glow = new Glow(this);
        const {glow} = this;
        const {gl} = this;
        const {lighting} = view.world;
        glow.prepare(lighting, area[2], area[3], Mirror);
        glow.drawLamps(lighting, view.camera.transform());
        this._bindWorld(view.world);
        this._bindArray(this.atlas);
        glow.beginScene(view.background);
        this.brush = {area: [0, 0, glow.scene.width, glow.scene.height], flip: 1, format: gl.RGBA16F, lit: true, size: [glow.scene.width, glow.scene.height]};
        this._drawView(view, glow.programs, 1, null);
        glow.finish(framebuffer, area);
    }

    makeSurface (id, width, height, nearest = false) {
        const {gl} = this;
        this.dropSurface(id);
        const texture = gl.createTexture();
        this._bindArray(texture);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, width, height, 1);
        this._filter(nearest ? gl.NEAREST : gl.LINEAR);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, texture, 0, 0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        this.surfaces.set(id, {texture, framebuffer, width, height});
    }

    /** 画布直接往纹理数组里传，浏览器会先整张读回内存。先传到一张普通纹理上再搬过去，全程在显卡上，快好几倍。 */
    writeSurface (id, source, width, height) {
        const {gl} = this;
        const image = fit(source, width, height);
        if (!this.stop) this.stop = {texture: gl.createTexture(), framebuffer: gl.createFramebuffer(), width: 0, height: 0};
        const {stop} = this;
        gl.activeTexture(gl.TEXTURE0 + UNITS.atlas);
        gl.bindTexture(gl.TEXTURE_2D, stop.texture);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        if (stop.width === image.width && stop.height === image.height) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
        else {
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, image);
            [stop.width, stop.height] = [image.width, image.height];
        }
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, stop.framebuffer);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, stop.texture, 0);
        this._bindArray(this.surfaces.get(id).texture);
        gl.copyTexSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, 0, 0, image.width, image.height);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null);
    }

    dropSurface (id) {
        const surface = this.surfaces.get(id);
        if (!surface) return;
        this.gl.deleteFramebuffer(surface.framebuffer);
        this.gl.deleteTexture(surface.texture);
        this.surfaces.delete(id);
    }

    _bindArray (texture) {
        const {gl} = this;
        gl.activeTexture(gl.TEXTURE0 + UNITS.atlas);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    }

    _filter (mode = this.gl.LINEAR) {
        const {gl} = this;
        for (const [key, value] of [
            [gl.TEXTURE_MIN_FILTER, mode], [gl.TEXTURE_MAG_FILTER, mode],
            [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]
        ]) gl.texParameteri(gl.TEXTURE_2D_ARRAY, key, value);
    }

    _upload (texture, page, x, y, source) {
        const {gl} = this;
        this._bindArray(texture);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, x, y, page, source.width, source.height, 1,
            gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    }

    /** 有裁剪框的，画之前收住，画完放开。 */
    _drawRun (owners, run, programs, surface, world) {
        const {gl, brush} = this;
        const {clip} = run.mix || {};
        const box = clip && trimmed(brush.through(run.id), clip, brush.area);
        if (clip && !box) return;
        if (box) gl.scissor(...box);
        this._drawPieces(owners, run, programs, surface, world);
        if (box) gl.scissor(...brush.area);
    }

    _drawPieces (owners, {from, count, solo, parts, worn, material, mix, id}, programs, surface, world) {
        const {gl} = this;
        const mode = (mix && mix.blend) || 'alpha';
        const usable = id => this.surfaces.has(id) && !(surface && surface.id === id);
        if (!parts) {
            if (solo && !usable(solo)) return;
            this._bindArray(solo ? this.surfaces.get(solo).texture : this.atlas);
            const dressed = material && !programs.plain && this.dresser.dress(material, world, id);
            if (mix) this._blend(mode);
            owners.draw(from, count);
            if (mix) this._blend('alpha');
            if (dressed) gl.useProgram(programs.sprite.program);
            return;
        }
        // 图片在顶点着色器里按可见层筛，网格和粒子在这里筛
        if (!world.seenBy(id, this.brush.mask)) return;
        let worker = null;
        let mesher = programs.mesh;
        for (const piece of parts) {
            const {mesh, image = worn, first = 0} = piece;
            if (piece.cloud) {
                if (programs.cloud) this._drawCloud(mix ? {...piece, blend: piece.blend || mode} : piece, programs, usable, world, id);
                worker = null;
                mesher = programs.mesh;
                continue;
            }
            const {count: indices = mesh.indexCount} = piece;
            const shared = !this.surfaces.has(image);
            if (indices === 0 || !image || (!shared && !usable(image))) continue;
            const wanted = programs.plain ? null : piece.material || material;
            if (wanted !== worker) {
                worker = wanted;
                mesher = (wanted && this.dresser.dressMesh(wanted, world, id, Boolean(mesh.extra))) || programs.mesh;
            }
            gl.useProgram((!wanted && mesh.extra && programs.tile ? programs.tile : mesher).program);
            const item = this.meshes.get(mesh);
            this._bindArray(shared ? this.atlas : this.surfaces.get(image).texture);
            this._blend(piece.blend || mode);
            gl.bindVertexArray(item.array);
            gl.bindBuffer(gl.ARRAY_BUFFER, owners.buffer);
            gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 4, from * 4);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, item.indices || this._quadBuffer(mesh.vertexCount / 4));
            gl.drawElementsInstanced(gl.TRIANGLES, indices, gl.UNSIGNED_INT, first * 4, 1);
        }
        this._blend('alpha');
        gl.useProgram(programs.sprite.program);
    }

    _blend (name) {
        const {gl} = this;
        const pairs = BLENDS[blendOf(name)];
        const [color, alpha] = pairs.map(([from, to]) => [gl[GL_FACTORS[from]], gl[GL_FACTORS[to]]]);
        gl.blendFuncSeparate(...color, ...alpha);
        gl.blendEquationSeparate(...pairs.map(([, , how]) => (how === 'reverse-subtract' ? gl.FUNC_REVERSE_SUBTRACT : gl.FUNC_ADD)));
    }

    _drawCloud ({cloud, look, image, blend, material}, programs, usable, world, id) {
        const {gl} = this;
        if (cloud.count === 0) return;
        const solo = usable(image);
        if (!solo && this.surfaces.has(image)) return;
        const item = this.clouds.get(cloud);
        const {program, uniforms} = (material && cloud.extra && !programs.plain && this.dresser.dressCloud(material, world, id)) || programs.cloud;
        gl.useProgram(program);
        gl.uniform4fv(uniforms.look, look);
        this._bindArray(solo ? this.surfaces.get(image).texture : this.atlas);
        this._blend(blend);
        gl.bindVertexArray(item.array);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cloud.count);
    }

    _makeCloud () {
        const {gl} = this;
        const item = {array: gl.createVertexArray(), buffer: gl.createBuffer(), size: 0};
        gl.bindVertexArray(item.array);
        gl.bindBuffer(gl.ARRAY_BUFFER, item.buffer);
        for (let i = 0; i < 4; i++) {
            gl.enableVertexAttribArray(i);
            gl.vertexAttribPointer(i, 4, gl.FLOAT, false, PARTICLE_WIDTH * 4, i * 16);
            gl.vertexAttribDivisor(i, 1);
        }
        gl.bindVertexArray(null);
        return item;
    }

    _writeCloud (item, {data, count, extra}) {
        const {gl} = this;
        const length = count * PARTICLE_WIDTH;
        gl.bindBuffer(gl.ARRAY_BUFFER, item.buffer);
        // 一次爆发撑大之后，用不着那么多了就缩回来
        if (item.size < length || item.size > length * 8 + 65536) {
            item.size = Math.ceil(length * 1.5);
            gl.bufferData(gl.ARRAY_BUFFER, item.size * 4, gl.DYNAMIC_DRAW);
        }
        if (length > 0) gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, length);
        if (!extra || count === 0) return;
        if (!item.extra) {
            item.extra = gl.createBuffer();
            gl.bindVertexArray(item.array);
            gl.bindBuffer(gl.ARRAY_BUFFER, item.extra);
            for (let i = 0; i < 3; i++) {
                gl.vertexAttribPointer(4 + i, 4, gl.FLOAT, false, RICH_WIDTH * 4, i * 16);
                gl.vertexAttribDivisor(4 + i, 1);
                gl.enableVertexAttribArray(4 + i);
            }
            gl.bindVertexArray(null);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, item.extra);
        // 普通的画法不读这一份，但缓冲短了 WebGL 会拒绝整次绘制，所以按现在的颗数留够
        gl.bufferData(gl.ARRAY_BUFFER, Math.ceil(item.size / PARTICLE_WIDTH) * RICH_WIDTH * 4, gl.DYNAMIC_DRAW);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, extra, 0, count * RICH_WIDTH);
    }

    _makeMesh () {
        const {gl} = this;
        const item = {array: gl.createVertexArray(), vertices: gl.createBuffer(), indices: null};
        gl.bindVertexArray(item.array);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribDivisor(0, 1);
        gl.bindBuffer(gl.ARRAY_BUFFER, item.vertices);
        const stride = VERTEX_WIDTH * 4;
        for (const [at, size, type, unit, offset] of [
            [1, 2, gl.FLOAT, false, 0], [2, 2, gl.FLOAT, false, 8], [3, 4, gl.UNSIGNED_BYTE, true, 16]
        ]) {
            gl.enableVertexAttribArray(at);
            gl.vertexAttribPointer(at, size, type, unit, stride, offset);
        }
        gl.bindVertexArray(null);
        return item;
    }

    _writeMesh (item, mesh) {
        const {gl} = this;
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, item.vertices);
        gl.bufferData(gl.ARRAY_BUFFER, mesh.floats, gl.DYNAMIC_DRAW, 0, mesh.vertexCount * VERTEX_WIDTH);
        if (mesh.extra) {
            if (!item.extra) {
                item.extra = gl.createBuffer();
                gl.bindVertexArray(item.array);
                gl.bindBuffer(gl.ARRAY_BUFFER, item.extra);
                for (let k = 0; k < 3; k++) {
                    gl.enableVertexAttribArray(4 + k);
                    gl.vertexAttribPointer(4 + k, 4, gl.FLOAT, false, EXTRA_WIDTH * 4, k * 16);
                }
                gl.bindVertexArray(null);
            }
            gl.bindBuffer(gl.ARRAY_BUFFER, item.extra);
            gl.bufferData(gl.ARRAY_BUFFER, mesh.extra, gl.DYNAMIC_DRAW);
        }
        if (mesh.indices) {
            item.indices = item.indices || gl.createBuffer();
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, item.indices);
            gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.DYNAMIC_DRAW);
        } else if (item.indices) {
            gl.deleteBuffer(item.indices);
            item.indices = null;
        }
    }

    _quadBuffer (count) {
        const {gl, quads} = this;
        if (quads.count < count) {
            quads.count = Math.max(1024, count * 2);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, quads.buffer);
            gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, quadIndices(quads.count), gl.STATIC_DRAW);
        }
        return quads.buffer;
    }

    releaseWorld (world) {
        const mirror = this.worlds.get(world);
        if (!mirror) return;
        mirror.sprites.destroy();
        mirror.links.destroy();
        for (const order of mirror.orders.values()) order.destroy();
        this.worlds.delete(world);
    }

    destroy () {
        for (const world of [...this.worlds.keys()]) this.releaseWorld(world);
        for (const ink of [...this.inks.keys()]) this.releaseInk(ink);
        this.images.destroy();
        this.gl.deleteTexture(this.atlas);
        for (const {program} of Object.values(this.programs)) this.gl.deleteProgram(program);
        // 一页只给十几个上下文，用完马上还
        if (this.loser) this.loser.loseContext();
    }

    _syncWorld (world) {
        const {gl} = this;
        let mirror = this.worlds.get(world);
        if (!mirror) {
            mirror = {sprites: new Mirror(gl), links: new Mirror(gl), orders: new Map()};
            this.worlds.set(world, mirror);
        }
        gl.activeTexture(gl.TEXTURE0 + UNITS.sprites);
        mirror.sprites.sync(world.sprites);
        mirror.links.sync(world.links);
        mirror.plans = new Map();
        for (const name of world.layers.keys()) {
            const plan = world.plan(name);
            mirror.plans.set(name, plan);
            const {order} = plan;
            if (!mirror.orders.has(name)) mirror.orders.set(name, new OrderMirror(gl));
            mirror.orders.get(name).sync(order);
        }
    }

    _bind (unit, texture) {
        this.gl.activeTexture(this.gl.TEXTURE0 + unit);
        this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    }

    _program (vertex, fragment) {
        const {gl} = this;
        const program = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            gl.attachShader(program, shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
                throw new Error(gl.getShaderInfoLog(shader) || '着色器编译失败');
            }
            gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
            throw new Error(gl.getProgramInfoLog(program) || '着色器链接失败');
        }
        gl.useProgram(program);
        for (const [name, unit] of Object.entries(UNITS)) gl.uniform1i(gl.getUniformLocation(program, name), unit);
        const uniforms = {};
        for (const name of ['linear', 'offset', 'mask', 'pinned', 'mood', 'look', 'background', 'origin', 'gdm', 'firstLamp', 'depths', 'flip', 'space', 'lens', 'cells']) uniforms[name] = gl.getUniformLocation(program, name);
        return {program, uniforms};
    }
}
