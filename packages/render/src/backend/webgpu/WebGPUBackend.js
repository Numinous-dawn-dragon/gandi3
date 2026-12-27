import {PAGE_SIZE} from '../../core/Images';
import {MARK_WIDTH} from '../../core/Ink';
import {VERTEX_WIDTH} from '../../core/Mesh';
import {MeshPool, quadIndices} from '../meshes';
import {fit} from '../fit';
import {Glow} from './Glow';
import {Lighting} from '../../core/Lighting';
import {Brush} from './Brush';
import {VIEW_BYTES, VIEW_STRIDE} from './view';
import {Dresser} from './Dresser';
import {Diorama} from './Diorama';
import {reduced, startingTier} from '../../core/Staging';
import {lit} from './lighting.wgsl';
import code, {ink} from './sprites.wgsl';
import {clouds} from './clouds.wgsl';
import {PARTICLE_WIDTH, LOOK_WIDTH, RICH_WIDTH} from '../../core/Cloud';
import {blendOf, blendState, inkBlend} from '../blends';
import {trimmed} from '../../core/Camera';

const ATLAS_FORMAT = 'rgba8unorm';
const PREMULTIPLIED = {srcFactor: 'one', dstFactor: 'one-minus-src-alpha'};
const LOOK_BYTES = LOOK_WIDTH * 4;

/** 一张表在显存里的镜像。表换了内存就重建，否则只传改过的页。 */
class Mirror {
    constructor (device, usage) {
        this.device = device;
        this.usage = usage | GPUBufferUsage.COPY_DST;
        this.buffer = null;
    }

    /** @returns {boolean} 缓冲是不是新建的（绑定组要跟着重建）。 */
    sync (table) {
        const {device} = this;
        const {data, width} = table;
        if (this.buffer && this.buffer.size === data.byteLength) {
            table.flush((row, rows) => device.queue.writeBuffer(
                this.buffer, row * width * 4, data, row * width, rows * width));
            return false;
        }
        if (this.buffer) this.buffer.destroy();
        this.buffer = device.createBuffer({size: data.byteLength, usage: this.usage});
        device.queue.writeBuffer(this.buffer, 0, data);
        table.flush(() => {});
        return true;
    }

    destroy () {
        if (this.buffer) this.buffer.destroy();
    }
}

class OrderMirror {
    constructor (device) {
        this.device = device;
        this.buffer = null;
    }

    sync (order) {
        const {device} = this;
        const {list} = order;
        if (!this.buffer || this.buffer.size !== list.byteLength) {
            if (this.buffer) this.buffer.destroy();
            this.buffer = device.createBuffer({
                size: list.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
            });
            device.queue.writeBuffer(this.buffer, 0, list);
        } else if (order.dirtyTo > order.dirtyFrom) {
            const from = order.dirtyFrom;
            device.queue.writeBuffer(this.buffer, from * 4, list, from, order.dirtyTo - from);
        }
        order.clean();
    }

    destroy () {
        if (this.buffer) this.buffer.destroy();
    }
}

/** 画笔层的账。只传新添的几笔。 */
class MarkMirror {
    constructor (device) {
        this.device = device;
        this.buffer = null;
        this.written = 0;
        this.epoch = -1;
    }

    sync ({marks, count, epoch}) {
        const {device} = this;
        if (!this.buffer || this.buffer.size !== marks.byteLength) {
            this.destroy();
            this.buffer = device.createBuffer({size: marks.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST});
            this.written = 0;
        }
        if (this.epoch !== epoch) {
            this.epoch = epoch;
            this.written = 0;
        }
        if (count <= this.written) return;
        const from = this.written * MARK_WIDTH;
        device.queue.writeBuffer(this.buffer, from * 4, marks, from, count * MARK_WIDTH - from);
        this.written = count;
    }

    destroy () {
        if (this.buffer) this.buffer.destroy();
    }
}

export class WebGPUBackend {
    static async create (canvas, options = {}) {
        if (typeof navigator === 'undefined' || !navigator.gpu) return null;
        const adapter = await navigator.gpu.requestAdapter({powerPreference: options.powerPreference});
        if (!adapter) return null;
        const {maxBufferSize, maxStorageBufferBindingSize} = adapter.limits;
        const device = await adapter.requestDevice({requiredLimits: {maxBufferSize, maxStorageBufferBindingSize}});
        const context = canvas.getContext('webgpu');
        if (!context) {
            device.destroy();
            return null;
        }
        const {vendor = '', architecture = '', description = ''} = adapter.info || {};
        return new WebGPUBackend(canvas, context, device, description || `${vendor} ${architecture}`.trim());
    }

    constructor (canvas, context, device, gpu) {
        this.name = 'webgpu';
        this.gpu = gpu;
        this.canvas = canvas;
        this.context = context;
        this.device = device;
        this.lost = device.lost;
        this.surfaces = new Map();
        this.inks = new Map();
        this.maxSide = device.limits.maxTextureDimension2D;
        this.waiting = 0;
        this.spent = 0; // 显卡做一帧大约几毫秒
        this.finished = 0;
        this.format = navigator.gpu.getPreferredCanvasFormat();
        this.wake = () => {}; // 要重画一帧时叫，见 Engine
        context.configure({
            device, format: this.format, alphaMode: 'premultiplied', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
        });

        const module = device.createShaderModule({code: code + ink + lit + clouds});
        const {VERTEX, FRAGMENT} = GPUShaderStage;
        const storage = {type: 'read-only-storage'};
        const layout = entries => device.createBindGroupLayout({
            entries: entries.map((entry, binding) => ({binding, ...entry}))
        });
        this.viewLayout = layout([
            {visibility: VERTEX | FRAGMENT, buffer: {type: 'uniform', hasDynamicOffset: true}}
        ]);
        this.worldLayout = layout([
            {visibility: VERTEX | FRAGMENT, buffer: storage},
            {visibility: VERTEX | FRAGMENT, buffer: storage}
        ]);
        this.imageLayout = layout([
            {visibility: VERTEX | FRAGMENT, buffer: storage},
            {visibility: VERTEX | FRAGMENT, texture: {viewDimension: '2d-array'}},
            {visibility: FRAGMENT, sampler: {}},
            {visibility: FRAGMENT, texture: {viewDimension: '2d-array'}}
        ]);
        const pipeline = (format, bindGroupLayouts, vertex, fragment, buffers, topology, blend = {color: PREMULTIPLIED, alpha: PREMULTIPLIED}) => device.createRenderPipeline({
            layout: device.createPipelineLayout({bindGroupLayouts}),
            vertex: {module, entryPoint: vertex, buffers},
            fragment: {module, entryPoint: fragment, targets: [
                {format, blend}
            ]},
            primitive: {topology}
        });
        this.spritePipelines = {};
        this.fillPipelines = {};
        this.meshPipelines = {};
        const owner = {arrayStride: 4, stepMode: 'instance', attributes: [{shaderLocation: 0, offset: 0, format: 'uint32'}]};
        this.ownerStep = owner;
        const corners = {arrayStride: VERTEX_WIDTH * 4, attributes: [
            {shaderLocation: 1, offset: 0, format: 'float32x2'},
            {shaderLocation: 2, offset: 8, format: 'float32x2'},
            {shaderLocation: 3, offset: 16, format: 'unorm8x4'}
        ]};
        const step = (width, first, stepMode, stride) => ({arrayStride: stride, stepMode, attributes: Array.from({length: width / 4},
            (_, i) => ({shaderLocation: first + i, offset: i * 16, format: 'float32x4'}))});
        // 整团共用的样子步长是 0：每颗读到的都是同一份
        const motes = [step(LOOK_WIDTH, 0, 'instance', 0), step(PARTICLE_WIDTH, 5, 'instance', PARTICLE_WIDTH * 4)];
        /** 同一种东西每种混合方式一条管线，用到才建。 */
        const byBlend = (format, layouts, vertex, fragment, buffers, topology) => {
            const made = {};
            return name => {
                const key = blendOf(name);
                if (!made[key]) made[key] = pipeline(format, layouts, vertex, fragment, buffers, topology, blendState(key));
                return made[key];
            };
        };
        this.richSteps = [...motes, step(RICH_WIDTH, 9, 'instance', RICH_WIDTH * 4)];
        this.cloudPipelines = {};
        this.cornerStep = corners;
        for (const format of new Set([this.format, ATLAS_FORMAT])) {
            this.spritePipelines[format] = byBlend(format,
                [this.viewLayout, this.worldLayout, this.imageLayout], 'vertex', 'fragment',
                [owner], 'triangle-strip');
            this.meshPipelines[format] = byBlend(format, [this.viewLayout, this.worldLayout, this.imageLayout],
                'meshVertex', 'meshFragment', [owner, corners], 'triangle-list');
            this.cloudPipelines[format] = byBlend(format, [this.viewLayout, this.worldLayout, this.imageLayout],
                'cloudVertexMain', 'cloudFragment', motes, 'triangle-strip');
            this.spritePipelines[format]('alpha');
            this.fillPipelines[format] = pipeline(format, [this.viewLayout], 'fill', 'background', [], 'triangle-list');
        }

        this.inkPipelines = ['ink', 'line'].map(kind => byBlend(ATLAS_FORMAT, [this.viewLayout, this.worldLayout, this.imageLayout], `${kind}Vertex`, `${kind}Fragment`,
            [{arrayStride: MARK_WIDTH * 4, stepMode: 'instance', attributes: [
                {shaderLocation: 0, offset: 0, format: 'float32x4'}, {shaderLocation: 1, offset: 16, format: 'float32'}, {shaderLocation: 2, offset: 20, format: 'uint32'}
            ]}], 'triangle-strip'));

        this.sampler = device.createSampler({magFilter: 'linear', minFilter: 'linear'});
        this.glow = null;
        this.makeLit = () => {
            this.glow = new Glow(this);
            const layouts = [this.viewLayout, this.worldLayout, this.imageLayout, this.glow.surfaceLayout];
            const hdr = 'rgba16float';
            this.litPipelines = {
                sprite: byBlend(hdr, layouts, 'vertex', 'litFragment', [owner], 'triangle-strip'),
                mesh: byBlend(hdr, layouts, 'meshVertex', 'litMesh', [owner, corners], 'triangle-list'),
                tile: byBlend(hdr, layouts, 'litTileVertex', 'litTile', [owner, corners, this.dresser.extraStep], 'triangle-list'),
                cloud: byBlend(hdr, layouts, 'cloudVertexMain', 'litCloud', motes, 'triangle-strip'),
                fill: pipeline(hdr, layouts, 'fill', 'litBackground', [], 'triangle-list')
            };
        };
        this.sharp = device.createSampler();
        this.dresser = new Dresser(this);
        this.diorama = null;
        this.tier = startingTier(this.gpu); // 斜着看时的画质，见 Staging.TIERS
        this.meshes = new MeshPool(mesh => this._makeMesh(mesh), (item, mesh) => this._writeMesh(item, mesh), item => {
            item.vertices.destroy();
            if (item.indices) item.indices.destroy();
            if (item.extra) item.extra.destroy();
        });
        this.clouds = new MeshPool(() => ({buffer: null, extra: null}), (item, cloud) => this._writeCloud(item, cloud), item => {
            for (const buffer of [item.buffer, item.extra]) if (buffer) buffer.destroy();
        });
        this.looks = null; // 这一次绘制里各团粒子的样子，挨个往后放
        this.lookAt = 0;
        this.quads = null;
        this.images = new Mirror(device, GPUBufferUsage.STORAGE);
        this.worlds = new Map();
        this.atlas = null;
        this.imageGroup = null;
        this.reservePages(1);
        this._reserveViews(4);
    }

    reservePages (count) {
        const {device} = this;
        const old = this.atlas;
        if (old && old.depthOrArrayLayers >= count) return;
        const pages = old ? Math.max(count, old.depthOrArrayLayers * 2) : count;
        const {TEXTURE_BINDING, COPY_DST, COPY_SRC, RENDER_ATTACHMENT} = GPUTextureUsage;
        this.atlas = device.createTexture({
            size: [PAGE_SIZE, PAGE_SIZE, Math.min(pages, device.limits.maxTextureArrayLayers)],
            format: ATLAS_FORMAT,
            usage: TEXTURE_BINDING | COPY_DST | COPY_SRC | RENDER_ATTACHMENT
        });
        if (old) {
            const encoder = device.createCommandEncoder();
            encoder.copyTextureToTexture({texture: old}, {texture: this.atlas},
                [PAGE_SIZE, PAGE_SIZE, old.depthOrArrayLayers]);
            device.queue.submit([encoder.finish()]);
            old.destroy();
            for (const surface of this.surfaces.values()) surface.group = null;
        }
        this.imageGroup = null;
    }

    writeImage (page, x, y, source) {
        this.device.queue.copyExternalImageToTexture({source},
            {texture: this.atlas, origin: [x, y, page], premultipliedAlpha: true}, [source.width, source.height]);
    }

    /**
     * @param {Array<View>} views 从后到前。
     * @param {Images} images 图片表。
     * @param {?object} surface 画进哪张图，null 是屏幕。
     */
    draw (views, images, surface = null) {
        const {device} = this;
        this._syncImages(images);
        for (const world of new Set(views.map(view => view.world))) this._syncWorld(world);
        this._writeViews(views);

        const target = surface ? this.surfaces.get(surface.id).texture : this.context.getCurrentTexture();
        this.meshes.tick();
        this.clouds.tick();
        if (this.diorama) this.diorama.tick();
        this.lookAt = 0;
        this.dresser.tick();
        let encoder = device.createCommandEncoder();
        let brush = null;
        let loadOp = 'clear';
        const start = () => {
            brush = new Brush(encoder, target, loadOp);
            loadOp = 'load';
        };
        const send = () => {
            brush.end();
            device.queue.submit([encoder.finish()]);
        };
        views.forEach((view, i) => {
            const area = view.area(target.width, target.height);
            if (!area) return;
            const offset = i * VIEW_STRIDE;
            const lit = (!surface || view.lit) && !view.plain && Boolean(view.world.lighting && view.world.lighting.enabled);
            const {tilted} = view.camera;
            let stage = null;
            const size = tilted ? reduced(area[2], area[3], this.tier) : null;
            const box = size ? [0, 0, ...size] : area;
            if (lit || tilted) {
                // 灯图和参数各画面共用一份，前一个画面的命令要先交出去
                if (brush) {
                    send();
                    encoder = device.createCommandEncoder();
                }
                if (tilted) stage = this._drawTilted(encoder, view, offset, box, lit);
                else this._drawLit(encoder, view, offset, area);
                brush = null;
            }
            const aim = place => brush.use(pass => {
                pass.setViewport(...place, 0, 1);
                pass.setScissorRect(...place);
            });
            const small = size ? this.diorama.canvasOf(view, ...size) : null;
            const {format} = small || target;
            if (small) brush = new Brush(encoder, small, 'clear');
            else if (!brush) start();
            Object.assign(brush, {area: box, offset, camera: view.camera});
            aim(box);
            const enlarge = () => {
                if (!small) return;
                brush.end();
                start();
                aim(area);
                this.diorama.enlarge(brush.pass, view, target.format);
            };
            if (lit) {
                brush.pass.setPipeline(this.glow.develop[format]);
                brush.pass.setBindGroup(0, this.glow.fromScene);
                brush.pass.draw(3);
                this.dresser.finish(brush, view);
                enlarge();
                return;
            }
            if (tilted) {
                this.diorama.show(brush.pass, stage, format);
                this.dresser.finish(brush, view);
                enlarge();
                return;
            }
            if (view.background) {
                brush.pass.setPipeline(this.fillPipelines[target.format]);
                brush.pass.setBindGroup(0, this.viewGroup, [offset]);
                brush.pass.draw(3);
            }
            const {[target.format]: sprite} = this.spritePipelines;
            this._drawView(brush, view, {sprite, mesh: this.meshPipelines[target.format], cloud: this.cloudPipelines[target.format]}, surface);
            this.dresser.finish(brush, view);
        });
        if (!brush) start();
        send();
        if (surface) return;
        this.waiting++;
        const sent = performance.now();
        const done = () => {
            this.waiting--;
            const now = performance.now();
            this.spent += (now - Math.max(sent, this.finished) - this.spent) * 0.1;
            this.finished = now;
        };
        device.queue.onSubmittedWorkDone().then(done, done);
    }

    /** 参数和 WebGL2Backend.drawInk 一样。 */
    drawInk (ink, jobs, images) {
        const {device} = this;
        this._syncImages(images);
        let mirror = this.inks.get(ink);
        if (!mirror) {
            mirror = {sprites: new Mirror(device, GPUBufferUsage.STORAGE), links: new Mirror(device, GPUBufferUsage.STORAGE), marks: new MarkMirror(device), group: null};
            this.inks.set(ink, mirror);
        }
        const sprites = mirror.sprites.sync(ink.sprites);
        const links = mirror.links.sync(ink.links);
        if (sprites || links) mirror.group = this._group(this.worldLayout, [{buffer: mirror.sprites.buffer}, {buffer: mirror.links.buffer}]);
        mirror.marks.sync(ink);
        this._reserveViews(jobs.length);
        jobs.forEach(({sheet: {matrix, box, gap}}, i) => {
            const floats = new Float32Array(this.viewData, i * VIEW_STRIDE, 16);
            floats.set(matrix);
            new Uint32Array(this.viewData, i * VIEW_STRIDE, 12)[6] = 0xffffffff;
            floats.set([box[0], box[1], gap[0], gap[1]], 12); // 像素格，见 inkVertex
        });
        device.queue.writeBuffer(this.viewBuffer, 0, this.viewData, 0, jobs.length * VIEW_STRIDE);
        const encoder = device.createCommandEncoder();
        jobs.forEach(({sheet, surface, from, clear}, i) => {
            const whole = [0, 0, surface.width, surface.height];
            const matrix = sheet.matrix.map((n, k) => (k % 2 ? -n : n)); // 图是从上往下存的
            const pass = encoder.beginRenderPass({colorAttachments: [{
                view: this.surfaces.get(surface.id).texture.createView(), loadOp: clear ? 'clear' : 'load', storeOp: 'store', clearValue: [0, 0, 0, 0]
            }]});
            pass.setBindGroup(0, this.viewGroup, [i * VIEW_STRIDE]);
            pass.setBindGroup(1, mirror.group);
            pass.setVertexBuffer(0, mirror.marks.buffer);
            for (const {from: at, count, solo, plain, mix} of ink.runs(from)) {
                if (solo && !this.surfaces.has(solo)) continue;
                const box = mix && mix.clip ? trimmed(matrix, mix.clip, whole) : whole;
                if (!box) continue;
                pass.setScissorRect(...box);
                pass.setPipeline(this.inkPipelines[plain ? 1 : 0](inkBlend(mix && mix.blend)));
                pass.setBindGroup(2, solo ? this._surfaceGroup(solo) : this.imageGroup);
                pass.draw(4, count, 0, at);
            }
            pass.end();
        });
        device.queue.submit([encoder.finish()]);
    }

    releaseInk (ink) {
        const mirror = this.inks.get(ink);
        if (!mirror) return;
        for (const part of [mirror.sprites, mirror.links, mirror.marks]) part.destroy();
        this.inks.delete(ink);
    }

    /** 读回一张图的像素：预乘的 rgba8，从上往下。显卡做完才有，不等在那儿。 */
    async readSurface (id, width, height) {
        const {device} = this;
        const stride = Math.ceil(width * 4 / 256) * 256;
        const buffer = device.createBuffer({size: stride * height, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ});
        const encoder = device.createCommandEncoder();
        encoder.copyTextureToBuffer({texture: this.surfaces.get(id).texture}, {buffer, bytesPerRow: stride}, [width, height]);
        device.queue.submit([encoder.finish()]);
        await buffer.mapAsync(GPUMapMode.READ);
        const rows = new Uint8Array(buffer.getMappedRange());
        const data = new Uint8Array(width * height * 4);
        for (let y = 0; y < height; y++) data.set(rows.subarray(y * stride, y * stride + width * 4), y * width * 4);
        buffer.destroy();
        return data;
    }

    /** 交出去的画面显卡还有几帧没做完。 */
    get backlog () {
        return this.waiting;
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

    _drawView (brush, view, pipelines, surface) {
        const {world} = view;
        const mirror = this.worlds.get(world);
        const {setup} = brush;
        brush.use(pass => {
            setup(pass);
            pass.setBindGroup(1, mirror.group);
        });
        for (const [name, run] of view.runs(mirror.plans)) this._drawRun(brush, run, pipelines, surface, mirror.orders.get(name).buffer, world);
        this.dresser.uncover(brush, view, mirror);
    }

    /** 斜着看的画面，见 Diorama。受光时画进 Glow 的场景图，由它泛光、调色。 */
    _drawTilted (encoder, view, offset, area, lit) {
        if (!this.diorama) this.diorama = new Diorama(this, () => new OrderMirror(this.device));
        if (!lit) return this.diorama.draw(encoder, view, offset, area, null);
        if (!this.glow) this.makeLit();
        const {glow} = this;
        glow.prepare(view.world.lighting, area[2], area[3], Mirror);
        glow.rest(encoder, view.world.lighting, area[2] / area[3]);
        this.diorama.draw(encoder, view, offset, area, glow.sceneTexture);
        glow.drawBloom(encoder);
        return null;
    }

    /** 各角色怎么受光的那张表。没开过光照的世界用一张默认的。 */
    surfaceBuffer ({lighting}) {
        if (!lighting) {
            if (!this.plainSurfaces) this.plainSurfaces = new Lighting();
            return this._surfaces(this.plainSurfaces);
        }
        return this._surfaces(lighting);
    }

    _surfaces ({surfaces}) {
        if (!this.surfaceMirrors) this.surfaceMirrors = new Map();
        if (!this.surfaceMirrors.has(surfaces)) this.surfaceMirrors.set(surfaces, {buffer: null, bytes: 0, version: -1});
        const known = this.surfaceMirrors.get(surfaces);
        const {data} = surfaces;
        if (known.bytes !== data.byteLength) {
            known.bytes = data.byteLength;
            known.buffer = this.device.createBuffer({size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST});
        }
        // 改没改过那张表自己记着，但记号归 Glow 清，这里每帧整张传（通常只有几十行有东西）
        this.device.queue.writeBuffer(known.buffer, 0, data);
        return known.buffer;
    }

    /** 受光的画面先画进浮点图，再调色画到屏幕上。 */
    _drawLit (encoder, view, offset, area) {
        if (!this.glow) this.makeLit();
        const {lighting} = view.world;
        const {glow, litPipelines} = this;
        glow.prepare(lighting, area[2], area[3], Mirror);
        glow.drawLamps(encoder, this.viewGroup, offset, lighting);
        const brush = new Brush(encoder, glow.sceneTexture, 'clear');
        Object.assign(brush, {area: [0, 0, area[2], area[3]], offset, camera: view.camera, lit: true});
        brush.use(pass => pass.setBindGroup(3, glow.surfaceGroup));
        const {pass} = brush;
        pass.setBindGroup(0, this.viewGroup, [offset]);
        if (view.background) {
            pass.setPipeline(litPipelines.fill);
            pass.setBindGroup(1, this.worlds.get(view.world).group);
            pass.setBindGroup(2, this.imageGroup);
            pass.draw(3);
        }
        this._drawView(brush, view, litPipelines, null);
        brush.end();
        glow.drawBloom(encoder);
    }

    makeSurface (id, width, height, nearest = false) {
        this.dropSurface(id);
        const {TEXTURE_BINDING, COPY_DST, COPY_SRC, RENDER_ATTACHMENT} = GPUTextureUsage;
        const texture = this.device.createTexture({
            size: [width, height], format: ATLAS_FORMAT, usage: TEXTURE_BINDING | COPY_DST | COPY_SRC | RENDER_ATTACHMENT
        });
        this.surfaces.set(id, {texture, nearest, group: null});
    }

    writeSurface (id, source, width, height) {
        const image = fit(source, width, height);
        this.device.queue.copyExternalImageToTexture({source: image},
            {texture: this.surfaces.get(id).texture, premultipliedAlpha: true}, [image.width, image.height]);
    }

    dropSurface (id) {
        const surface = this.surfaces.get(id);
        if (!surface) return;
        surface.texture.destroy();
        this.surfaces.delete(id);
    }

    _surfaceGroup (id) {
        const surface = this.surfaces.get(id);
        if (!surface.group) {
            surface.group = this._group(this.imageLayout, [
                {buffer: this.images.buffer}, surface.texture.createView({dimension: '2d-array'}),
                surface.nearest ? this.sharp : this.sampler,
                this.atlas.createView({dimension: '2d-array'})
            ]);
        }
        return surface.group;
    }

    /** 有裁剪框的，画之前收住，画完放开。 */
    _drawRun (brush, run, pipelines, surface, owners, world) {
        const {clip} = run.mix || {};
        if (!clip) {
            this._drawPieces(brush, run, pipelines, surface, owners, world);
            return;
        }
        const matrix = brush.camera.through(world, run.id).map((n, i) => (i % 2 ? -n : n));
        brush.trim = trimmed(matrix, clip, brush.area);
        if (brush.trim) {
            brush.pass.setScissorRect(...brush.trim);
            this._drawPieces(brush, run, pipelines, surface, owners, world);
            brush.pass.setScissorRect(...brush.area);
        }
        brush.trim = null;
    }

    _drawPieces (brush, {from, count, solo, parts, worn, material, mix, id}, pipelines, surface, owners, world) {
        const mode = (mix && mix.blend) || 'alpha';
        const usable = id => this.surfaces.has(id) && !(surface && surface.id === id);
        if (parts) {
            // 图片在顶点着色器里按可见层筛，网格和粒子在这里筛
            if (!world.seenBy(id, brush.camera.mask)) return;
            let worker;
            let dressed = false;
            for (const piece of parts) {
                const {mesh, image = worn, first = 0} = piece;
                if (piece.cloud) {
                    if (pipelines.cloud) this._drawCloud(brush, mix ? {...piece, blend: piece.blend || mode} : piece, pipelines, usable, world, id);
                    worker = undefined;
                    continue;
                }
                const {count: indices = mesh.indexCount} = piece;
                const shared = !this.surfaces.has(image);
                if (indices === 0 || !image || (!shared && !usable(image))) continue;
                const wanted = pipelines.plain ? null : piece.material || material || null;
                if (wanted !== worker) {
                    worker = wanted;
                    dressed = Boolean(wanted) && this.dresser.dressMesh(brush, wanted, world, id, Boolean(mesh.extra), piece.blend || mode);
                    if (!dressed) brush.pass.setBindGroup(0, this.viewGroup, [brush.offset]);
                }
                const {pass} = brush;
                const item = this.meshes.get(mesh);
                if (!dressed) pass.setPipeline((mesh.extra && pipelines.tile ? pipelines.tile : pipelines.mesh)(piece.blend || mode));
                if (item.extra) pass.setVertexBuffer(2, item.extra);
                pass.setBindGroup(2, shared ? this.imageGroup : this._surfaceGroup(image));
                pass.setVertexBuffer(0, owners);
                pass.setVertexBuffer(1, item.vertices);
                pass.setIndexBuffer(item.indices || this._quadBuffer(mesh.vertexCount / 4), 'uint32');
                pass.drawIndexed(indices, 1, first, 0, from);
            }
            return;
        }
        if (solo && !usable(solo)) return;
        if (!(material && !pipelines.plain && this.dresser.dress(brush, material, world, id, mode))) {
            brush.pass.setPipeline(pipelines.sprite(mode));
            brush.pass.setBindGroup(0, this.viewGroup, [brush.offset]);
        }
        const {pass} = brush;
        pass.setVertexBuffer(0, owners);
        pass.setBindGroup(2, solo ? this._surfaceGroup(solo) : this.imageGroup);
        pass.draw(4, count, 0, from);
    }

    _drawCloud (brush, {cloud, look, image, blend, material}, pipelines, usable, world, id) {
        if (cloud.count === 0) return;
        const solo = usable(image);
        if (!solo && this.surfaces.has(image)) return;
        const [looks, at] = this._putLook(look);
        const item = this.clouds.get(cloud);
        const dressed = material && cloud.extra && !pipelines.plain && this.dresser.dressCloud(brush, material, world, id, blend);
        const {pass} = brush;
        if (dressed) pass.setVertexBuffer(2, item.extra);
        else {
            pass.setPipeline(pipelines.cloud(blend));
            pass.setBindGroup(0, this.viewGroup, [brush.offset]);
        }
        pass.setBindGroup(2, solo ? this._surfaceGroup(image) : this.imageGroup);
        pass.setVertexBuffer(0, looks, at, LOOK_BYTES);
        pass.setVertexBuffer(1, item.buffer);
        pass.draw(4, cloud.count);
    }

    /** 一团粒子共用的样子放进显存，返回 [缓冲, 起点, 多长]。 */
    _putLook (look) {
        const {device} = this;
        if (!this.looks || this.lookAt + LOOK_BYTES > this.looks.size) {
            // 前面录好的命令还指着旧的那条，不能销毁，等它自己回收
            this.looks = device.createBuffer({
                size: Math.max(LOOK_BYTES * 64, this.lookAt * 2), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
            });
            this.lookAt = 0;
        }
        device.queue.writeBuffer(this.looks, this.lookAt, look);
        const at = this.lookAt;
        this.lookAt += LOOK_BYTES;
        return [this.looks, at, LOOK_BYTES];
    }

    _writeCloud (item, {data, count, extra}) {
        const length = count * PARTICLE_WIDTH;
        const size = item.buffer ? item.buffer.size / 4 : 0;
        // 一次爆发撑大之后，用不着那么多了就缩回来
        if (!item.buffer || size < length || size > length * 8 + 65536) {
            if (item.buffer) item.buffer.destroy();
            item.buffer = this.device.createBuffer({
                size: Math.max(PARTICLE_WIDTH, Math.ceil(length * 1.5)) * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
            });
        }
        if (length > 0) this.device.queue.writeBuffer(item.buffer, 0, data, 0, length);
        if (!extra || count === 0) return;
        const bytes = count * RICH_WIDTH * 4;
        if (!item.extra || item.extra.size < bytes) {
            if (item.extra) item.extra.destroy();
            item.extra = this.device.createBuffer({size: Math.ceil(count * 1.5) * RICH_WIDTH * 4, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST});
        }
        this.device.queue.writeBuffer(item.extra, 0, extra, 0, count * RICH_WIDTH);
    }

    _makeMesh () {
        return {vertices: null, indices: null, extra: null};
    }

    _writeMesh (item, mesh) {
        const {VERTEX, INDEX, COPY_DST} = GPUBufferUsage;
        const write = (old, data, length, usage) => {
            let buffer = old;
            if (!buffer || buffer.size < length * 4) {
                if (buffer) buffer.destroy();
                buffer = this.device.createBuffer({size: Math.max(16, data.byteLength), usage: usage | COPY_DST});
            }
            if (length > 0) this.device.queue.writeBuffer(buffer, 0, data, 0, length);
            return buffer;
        };
        item.vertices = write(item.vertices, mesh.floats, mesh.vertexCount * VERTEX_WIDTH, VERTEX);
        if (mesh.extra) item.extra = write(item.extra, mesh.extra, mesh.extra.length, VERTEX);
        if (mesh.indices) item.indices = write(item.indices, mesh.indices, mesh.indices.length, INDEX);
        else if (item.indices) {
            item.indices.destroy();
            item.indices = null;
        }
    }

    _quadBuffer (count) {
        if (this.quads && this.quads.size >= count * 24) return this.quads;
        const data = quadIndices(Math.max(1024, count * 2));
        // 这一帧前面的绘制可能还用着旧的那条，等它自己回收
        this.quads = this.device.createBuffer({size: data.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST});
        this.device.queue.writeBuffer(this.quads, 0, data);
        return this.quads;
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
        this.device.destroy();
    }

    _syncImages (images) {
        this.imageTable = images;
        const fresh = this.images.sync(images.table);
        if (fresh) for (const surface of this.surfaces.values()) surface.group = null;
        if (!fresh && this.imageGroup) return;
        this.imageGroup = this._group(this.imageLayout, [
            {buffer: this.images.buffer}, this.atlas.createView({dimension: '2d-array'}), this.sampler,
            this.atlas.createView({dimension: '2d-array'})
        ]);
    }

    _syncWorld (world) {
        const {device} = this;
        let mirror = this.worlds.get(world);
        if (!mirror) {
            mirror = {
                sprites: new Mirror(device, GPUBufferUsage.STORAGE),
                links: new Mirror(device, GPUBufferUsage.STORAGE),
                orders: new Map(),
                group: null
            };
            this.worlds.set(world, mirror);
        }
        const sprites = mirror.sprites.sync(world.sprites);
        const links = mirror.links.sync(world.links);
        if (sprites || links) {
            mirror.group = this._group(this.worldLayout,
                [{buffer: mirror.sprites.buffer}, {buffer: mirror.links.buffer}]);
        }
        mirror.plans = new Map();
        for (const name of world.layers.keys()) {
            const plan = world.plan(name);
            mirror.plans.set(name, plan);
            const {order} = plan;
            if (!mirror.orders.has(name)) mirror.orders.set(name, new OrderMirror(device));
            mirror.orders.get(name).sync(order);
        }
    }

    _reserveViews (count) {
        if (this.viewData && this.viewData.byteLength >= count * VIEW_STRIDE) return;
        if (this.viewBuffer) this.viewBuffer.destroy();
        this.viewData = new ArrayBuffer(count * VIEW_STRIDE);
        this.viewBuffer = this.device.createBuffer({
            size: this.viewData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        });
        this.viewGroup = this._group(this.viewLayout, [{buffer: this.viewBuffer, size: VIEW_BYTES}]);
    }

    _writeViews (views) {
        this._reserveViews(views.length);
        views.forEach((view, i) => {
            const floats = new Float32Array(this.viewData, i * VIEW_STRIDE, VIEW_BYTES / 4);
            floats.set(view.camera.transform());
            new Uint32Array(this.viewData, i * VIEW_STRIDE, 12)[6] = view.camera.mask;
            floats.set(view.background || [0, 0, 0, 0], 8);
            const [sx, , , sy, tx, ty] = view.camera.pinned();
            floats.set([sx, sy, tx, ty], 12);
            view.world.depths.forEach((depth, k) => {
                if (depth) floats.set(view.camera.depth(depth), 16 + k * 8);
            });
        });
        this.device.queue.writeBuffer(this.viewBuffer, 0, this.viewData, 0, views.length * VIEW_STRIDE);
    }

    _group (layout, resources) {
        return this.device.createBindGroup({
            layout, entries: resources.map((resource, binding) => ({binding, resource}))
        });
    }
}
