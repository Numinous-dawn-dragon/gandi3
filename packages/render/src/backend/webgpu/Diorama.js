import {ACTOR_WIDTH, LAMP_TILES, SPACE_ROWS, Staging, TIERS, solidRun} from '../../core/Staging';
import {SOLID_WIDTH} from '../../core/Solid';
import {BLOCK} from '../../core/Material';
import {IMAGE_WIDTH} from '../../core/Images';
import {MeshPool} from '../meshes';
import {BLENDS, blendOf} from '../blends';
import {skyTint} from '../mood';
import code, {dressed, screens} from './diorama.wgsl';
import flatCode from './sprites.wgsl';
import {clouds as flatClouds} from './clouds.wgsl';

const TILE = 256;
const KEEP = 300;
const DEEP = 'depth32float';
const BLOCK_BYTES = SPACE_ROWS * 16;
const BLOCK_STRIDE = 512;
const OVER = {srcFactor: 'one', dstFactor: 'one-minus-src-alpha'};
const ADD = {srcFactor: 'one', dstFactor: 'one'};
const both = blend => ({color: blend, alpha: blend});

/** 斜着看的画面。和 WebGL 2 那边的 Diorama 对应。 */
export class Diorama {
    /** @param {function(object): object} makeOrder 造一条次序的显存镜像。 */
    constructor (backend, makeOrder) {
        this.backend = backend;
        this.makeOrder = makeOrder;
        const {device} = backend;
        const {VERTEX, FRAGMENT} = GPUShaderStage;
        const both_ = VERTEX | FRAGMENT;
        const layout = entries => device.createBindGroupLayout({entries: entries.map((entry, binding) => ({binding, ...entry}))});
        const storage = {type: 'read-only-storage'};
        this.spaceLayout = layout([{visibility: both_, buffer: {type: 'uniform', hasDynamicOffset: true, minBindingSize: BLOCK_BYTES}}]);
        this.lightLayout = layout([
            {visibility: FRAGMENT, buffer: storage}, {visibility: both_, buffer: storage}, {visibility: FRAGMENT, buffer: storage},
            {visibility: FRAGMENT, texture: {sampleType: 'depth'}}, {visibility: FRAGMENT, texture: {sampleType: 'depth'}},
            {visibility: FRAGMENT, sampler: {type: 'comparison'}}, {visibility: FRAGMENT, texture: {}}, {visibility: FRAGMENT, sampler: {}}
        ]);
        // 比上面那组多了作者的参数和一份已经画好的内容，见 materials.wgsl 的外壳
        this.richLayout = layout([
            {visibility: both_, buffer: {type: 'uniform', hasDynamicOffset: true, minBindingSize: BLOCK_BYTES}}, {visibility: both_, buffer: {type: 'uniform', hasDynamicOffset: true}},
            {visibility: FRAGMENT, texture: {}}, {visibility: FRAGMENT, sampler: {}}
        ]);
        this.screenLayouts = [false, true].map(multisampled => layout([
            {visibility: FRAGMENT, buffer: {}}, {visibility: FRAGMENT, texture: {}}, {visibility: FRAGMENT, texture: {}},
            {visibility: FRAGMENT, texture: {sampleType: 'depth', multisampled}}, {visibility: FRAGMENT, sampler: {}}
        ]));
        this.module = device.createShaderModule({code});
        this.flatModule = device.createShaderModule({code: flatCode + flatClouds.replace(/@fragment fn litCloud[\s\S]*$/, '')});
        this.screenModules = [false, true].map(many => device.createShaderModule({code: screens(many)}));
        const group = layouts => device.createPipelineLayout({bindGroupLayouts: layouts});
        this.sceneLayout = group([this.spaceLayout, backend.worldLayout, backend.imageLayout, this.lightLayout]);
        this.richSceneLayout = group([this.richLayout, backend.worldLayout, backend.imageLayout, this.lightLayout]);
        this.modules = new Map(); // 作者的着色器 → 编好的模块
        this.flatLayout = group([backend.viewLayout, backend.worldLayout, backend.imageLayout]);
        this.compared = device.createSampler({compare: 'less-equal', magFilter: 'linear', minFilter: 'linear'});
        this.pipelines = new Map();
        const floats = (first, sizes) => {
            let offset = 0;
            return sizes.map((size, i) => {
                const attribute = {shaderLocation: first + i, offset, format: size === 1 ? 'float32' : `float32x${size}`};
                offset += size * 4;
                return attribute;
            });
        };
        const actor = at => ({arrayStride: ACTOR_WIDTH * 4, stepMode: 'instance', attributes: floats(at, [4, 4])});
        const solid = {arrayStride: SOLID_WIDTH * 4, attributes: floats(1, [3, 2, 3, 3, 2])};
        this.kinds = {
            sprite: ['actorVertex', 'actorFragment', 'castActor', [actor(7)], 'triangle-strip'],
            mesh: ['meshActor', 'laidFragment', 'castLaid', [actor(7), backend.cornerStep], 'triangle-list'],
            tile: ['tileActor', 'laidFragment', 'castLaid', [actor(7), backend.cornerStep, backend.dresser.extraStep], 'triangle-list'],
            solid: ['solidVertex', 'solidFragment', 'castSolid', [actor(7), solid], 'triangle-list'],
            cloud: ['cloudActor', 'smokeFragment', null, [...backend.richSteps.slice(0, 2), actor(9)], 'triangle-strip'],
            overlay: ['actorVertex', null, null, [actor(7)], 'triangle-strip'],
            richMesh: ['richMeshVertex', null, null, [actor(7), backend.cornerStep], 'triangle-list'],
            richTile: ['richTileVertex', null, null, [actor(7), backend.cornerStep, backend.dresser.extraStep], 'triangle-list'],
            richCloud: ['richCloudActor', null, null, [...backend.richSteps, actor(12)], 'triangle-strip'],
            halo: ['haloVertex', 'haloFragment', null, [], 'triangle-strip'],
            sky: ['cover', 'sky', null, [], 'triangle-list'],
            wipe: ['cover', null, 'wipe', [], 'triangle-list']
        };
        this.solids = new MeshPool(() => ({buffer: null}), (item, {floats: data, vertexCount}) => {
            const length = vertexCount * SOLID_WIDTH;
            if (!item.buffer || item.buffer.size < length * 4) {
                if (item.buffer) item.buffer.destroy();
                item.buffer = device.createBuffer({size: Math.max(SOLID_WIDTH * 4, data.byteLength), usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST});
            }
            if (length > 0) device.queue.writeBuffer(item.buffer, 0, data, 0, length);
        }, item => item.buffer && item.buffer.destroy());
        this.blankDepth = this._texture(1, 1, DEEP);
        this.blank = this._texture(1, 1, 'rgba8unorm');
        this.stages = new Map();
        this.turn = 0;
    }

    /**
     * 画好一帧，结果留在 target 里（受光时是 Glow 的浮点场景图），或者自己的一张图里。
     * @returns {?GPUTexture} 自己的那张，由 show 画到屏幕上；target 给了就是 null。
     */
    draw (encoder, view, offset, [, , width, height], target) {
        const {backend} = this;
        const {device} = backend;
        const tier = TIERS[backend.tier];
        const stage = this._stageOf(view, width, height, tier, target);
        const staging = stage.staging.build(view, backend.imageTable, true, tier, [width, height]);
        const stale = staging.lamps.filter(({slot, key}) => stage.slots[slot] !== key).map(lamp => ({...lamp, list: lamp.runs(), blocks: lamp.views()}));
        // 所有要用的参数一次传完，画的时候只换偏移量
        const blocks = [staging.block, staging.mirror, staging.sun && staging.sun.block, ...stale.flatMap(lamp => lamp.blocks)].filter(Boolean);
        this._reserve(stage, blocks, staging);
        const at = block => blocks.indexOf(block) * BLOCK_STRIDE;
        const world = backend.worlds.get(view.world);
        this._castShadows(encoder, stage, staging, stale, at, world);
        const lights = mirror => this._lightGroup(stage, staging, view.world, mirror);

        if (staging.mirror) {
            const pass = this._pass(encoder, stage.mirror, stage.mirrorDepth, view.background || [0, 0, 0, 0]);
            const surface = {pass, format: stage.format, samples: 1, world: view.world, size: [stage.mirror.width, stage.mirror.height]};
            this._flat(surface, view, offset, staging.flat.behind, stage.orders[0], world);
            this._bind(pass, at(staging.mirror), stage, world, lights(this.blank));
            this._veil(surface, view);
            this._scene(surface, staging, at(staging.mirror), stage, world, lights(this.blank));
            pass.end();
        }
        const blur = tier.blur && view.camera.blur > 0;
        const out = target || stage.out;
        const flat = blur ? stage.clear : out;
        const [r, g, b, a] = view.background || [0, 0, 0, 0];
        // 有着色器要看后面画了什么，就得中途停下来抄一份，多重采样的那张得留着
        const peeks = staging.runs.some(({material}) => material && material.behind);
        const pass = this._pass(encoder, stage.many || flat, stage.depth, [r, g, b, a], stage.many ? flat : null, peeks);
        const surface = {pass, format: stage.format, samples: tier.samples, world: view.world, size: [width, height]};
        surface.peek = () => {
            surface.pass.end();
            if (!stage.behind) stage.behind = this._texture(width, height, stage.format);
            if (stage.many) this._pass(encoder, stage.many, null, null, stage.behind, true).end();
            else encoder.copyTextureToTexture({texture: flat}, {texture: stage.behind}, [width, height]);
            surface.pass = this._pass(encoder, stage.many || flat, stage.depth, null, stage.many ? flat : null, true);
        };
        this._flat(surface, view, offset, staging.flat.behind, stage.orders[0], world);
        this._bind(pass, at(staging.block), stage, world, lights(staging.mirror ? stage.mirror : this.blank));
        this._veil(surface, view);
        this._scene(surface, staging, at(staging.block), stage, world, lights(staging.mirror ? stage.mirror : this.blank));
        this._flat(surface, view, offset, staging.flat.front, stage.orders[1], world);
        surface.pass.end();
        if (blur) {
            const {space} = staging;
            device.queue.writeBuffer(stage.lens, 0, new Float32Array([space.distance, view.camera.blur, 1 / width, 1 / height, space.near, space.far, 0, 0]));
            this._screen(encoder, stage, 'soft', stage.soft, stage.clear, this.blank);
            this._screen(encoder, stage, 'spread', stage.spread, stage.clear, stage.soft);
            this._screen(encoder, stage, 'focus', out, stage.clear, stage.spread);
        }
        return target ? null : stage;
    }

    /** 画小了再放大时，调色和整屏效果先画在这张上。 */
    canvasOf (view, width, height) {
        const stage = this.stages.get(view);
        if (!stage.small) stage.small = this._texture(width, height, 'rgba8unorm');
        return stage.small;
    }

    enlarge (pass, view, format) {
        const stage = this.stages.get(view);
        pass.setPipeline(this._screenPipeline('show', format, false));
        pass.setBindGroup(0, this._screenGroup(stage, stage.small, this.blank, this.blankDepth, false));
        pass.draw(3);
    }

    /** 把 draw 的结果画到正在画的那一遍上。 */
    show (pass, stage, format) {
        pass.setPipeline(this._screenPipeline('show', format, false));
        pass.setBindGroup(0, this._screenGroup(stage, stage.out, this.blank, this.blankDepth, false));
        pass.draw(3);
    }

    /** 这个画面刚画好的那一套；它自己不是斜着看的（盖在最上面的界面），就取这一帧画过的。 */
    recall (view) {
        const own = this.stages.get(view);
        return own && view.camera.tilted ? own : [...this.stages.values()].find(({used}) => used === this.turn) || null;
    }

    tick () {
        this.solids.tick();
        this.turn++;
        for (const [view, stage] of this.stages) {
            if (this.turn - stage.used < KEEP) continue;
            this._drop(stage);
            this.stages.delete(view);
        }
    }

    // ---- 画

    _scene (surface, staging, offset, stage, world, lights) {
        const bind = () => {
            this._bind(surface.pass, offset, stage, world, lights);
            surface.rich = false;
        };
        // 倒影里不画平铺的地面：从下往上看只会看见它的背面
        const runs = surface.peek ? staging.runs : staging.runs.filter(({lies}) => !lies);
        surface.offset = offset;
        bind();
        // 先只写一遍深度：被盖住的地面、墙就不用算光了
        for (const run of runs) if (solidRun(run)) this._run(surface, run, stage, 'before');
        for (const run of runs) {
            const {material, piece, type} = run;
            if (material && material.behind && surface.peek) {
                surface.peek();
                bind();
            }
            const veiled = (run.ghost || run.soft) && type !== 'cloud';
            if (veiled) this._run(surface, run, stage, 'mask');
            // 穿着作者着色器的没有先写过深度：形状可能被它改了
            const own = material && !veiled && type !== 'cloud' && !(piece && piece.blend && piece.blend !== 'alpha');
            this._run(surface, run, stage, own ? 'own' : 'through');
        }
        if (surface.peek) for (const run of staging.runs) if (run.type === 'sprite' && run.material && run.material.overlay) this._run(surface, run, stage, 'over');
        if (!staging.halos) return;
        bind();
        const {pass} = surface;
        pass.setPipeline(this._pipeline('halo', surface, 'add', 'through'));
        pass.setBindGroup(2, this.backend.imageGroup);
        pass.draw(4, staging.halos.count);
    }

    _bind (pass, offset, stage, world, lights) {
        pass.setBindGroup(0, stage.spaceGroup, [offset]);
        pass.setBindGroup(1, world.group);
        pass.setBindGroup(3, lights);
    }

    /** 换上管线。穿着作者着色器的用它自己的，编不过就照普通的画。@returns {boolean} 用的是不是作者的。 */
    _use (surface, run, kind, blend, how, stage) {
        const {backend} = this;
        const {pass, world, size} = surface;
        const {material, id} = run;
        const wanted = material && how !== 'cast' && how !== 'before' && !(material.behind && !surface.peek);
        const pipeline = wanted ? this._richPipeline(how === 'over' ? 'overlay' : kind, surface, blend, how, material) : null;
        if (!pipeline) {
            if (how === 'over') return null;
            if (surface.rich) pass.setBindGroup(0, stage.spaceGroup, [surface.offset]);
            surface.rich = false;
            pass.setPipeline(this._pipeline(kind, surface, blend, how));
            return false;
        }
        const at = world.imageOf(id) * IMAGE_WIDTH;
        const {data} = backend.imageTable.table;
        const {dresser} = backend;
        const block = dresser._reserve(material.pack([0, 0, ...size], -1, kind === 'sprite' || kind === 'solid' ? [data[at + 5], data[at + 6]] : [1, 1], world, id, material.place, run.cover));
        const behind = material.behind ? stage.behind : this.blank;
        const known = stage.richGroup;
        if (!known || known.blocks !== dresser.blocks || known.space !== stage.blocks || known.behind !== behind) {
            stage.richGroup = {blocks: dresser.blocks, space: stage.blocks, behind, group: backend._group(this.richLayout, [
                {buffer: stage.blocks, size: BLOCK_BYTES}, {buffer: dresser.blocks, size: BLOCK * 16}, behind.createView(), backend.sampler
            ])};
        }
        pass.setBindGroup(0, stage.richGroup.group, [surface.offset, block]);
        surface.rich = true;
        pass.setPipeline(pipeline);
        return true;
    }

    _richPipeline (kind, {format, samples}, blend, how, material) {
        const {backend} = this;
        const name = `tilted ${kind}\n${material.key}`;
        return backend.dresser.keep(`${[format, samples, blend, how].join()} ${name}`, material, () => {
            if (!this.modules.has(name)) {
                if (this.modules.size > 64) this.modules.clear();
                this.modules.set(name, backend.device.createShaderModule({code: dressed(kind, material.write('wgsl'), material)}));
            }
            const module = this.modules.get(name);
            const [vertex, , , buffers, topology] = this.kinds[{mesh: 'richMesh', tile: 'richTile', cloud: 'richCloud'}[kind] || kind];
            const [color, alpha] = BLENDS[blend].map(([srcFactor, dstFactor]) => ({srcFactor, dstFactor}));
            return backend.device.createRenderPipeline({
                layout: this.richSceneLayout, vertex: {module, entryPoint: vertex, buffers},
                fragment: {module, entryPoint: 'rich', targets: [{format, blend: {color, alpha}, writeMask: how === 'mask' ? 0 : GPUColorWrite.ALL}]},
                primitive: {topology}, multisample: {count: samples},
                depthStencil: {format: DEEP, depthWriteEnabled: how === 'mask' || how === 'own', depthCompare: how === 'over' ? 'greater' : 'less-equal'}
            });
        });
    }

    /** @param {string} how through 照常画、不写深度，own 照常画也写深度，over 只画被挡住的部分，before 和 mask 只写深度（前者只管不透明的），cast 影子。 */
    _run (surface, run, stage, how) {
        const {backend} = this;
        const {pass} = surface;
        const {type, from} = run;
        const usable = image => backend.surfaces.has(image);
        const page = image => pass.setBindGroup(2, usable(image) ? backend._surfaceGroup(image) : backend.imageGroup);
        if (type === 'sprite') {
            if (run.solo && !usable(run.solo)) return;
            page(run.solo);
            if (this._use(surface, run, 'sprite', 'alpha', how, stage) === null) return;
            pass.setVertexBuffer(0, stage.actors);
            pass.draw(4, run.count, 0, from);
            return;
        }
        if (type === 'solid') {
            this._use(surface, run, 'solid', 'alpha', how, stage);
            pass.setVertexBuffer(0, stage.actors);
            pass.setVertexBuffer(1, this.solids.get(run.solid).buffer);
            pass.setIndexBuffer(backend._quadBuffer(run.solid.vertexCount / 4), 'uint32');
            for (const {image, first, count} of run.solid.groups) {
                if (image && !usable(image)) continue;
                page(image);
                pass.drawIndexed(count, 1, first, 0, from);
            }
            return;
        }
        const {piece} = run;
        if (type === 'cloud') {
            const {cloud, look, image, blend} = piece;
            if (cloud.count === 0) return;
            page(image);
            const [looks, at, bytes] = backend._putLook(look);
            const item = backend.clouds.get(cloud);
            const rich = this._use(surface, cloud.extra ? run : {...run, material: null}, 'cloud', blendOf(blend), 'through', stage);
            pass.setVertexBuffer(0, looks, at, bytes);
            pass.setVertexBuffer(1, item.buffer);
            if (rich) pass.setVertexBuffer(2, item.extra);
            // 每颗都读同一件东西的摆法
            pass.setVertexBuffer(rich ? 3 : 2, stage.actors, from * ACTOR_WIDTH * 4);
            pass.draw(4, cloud.count);
            return;
        }
        const {mesh, image = run.worn, first = 0, count = mesh.indexCount} = piece;
        if (count === 0 || !image) return;
        const item = backend.meshes.get(mesh);
        const blend = blendOf(piece.blend);
        page(image);
        this._use(surface, run, mesh.extra ? 'tile' : 'mesh', blend, how, stage);
        pass.setVertexBuffer(0, stage.actors);
        pass.setVertexBuffer(1, item.vertices);
        if (mesh.extra) pass.setVertexBuffer(2, item.extra);
        pass.setIndexBuffer(item.indices || backend._quadBuffer(mesh.vertexCount / 4), 'uint32');
        pass.drawIndexed(count, 1, first, 0, from);
    }

    _castShadows (encoder, stage, staging, stale, at, world) {
        const lights = this._lightGroup(stage, null, staging.world, this.blank);
        const begin = (texture, depthLoadOp) => encoder.beginRenderPass({
            colorAttachments: [], depthStencilAttachment: {view: texture.createView(), depthLoadOp, depthClearValue: 1, depthStoreOp: 'store'}
        });
        const surface = pass => ({pass, format: null, samples: 1});
        if (staging.sun) {
            const pass = begin(stage.sun, 'clear');
            this._bind(pass, at(staging.sun.block), stage, world, lights);
            for (const run of staging.sun.runs) this._run(surface(pass), run, stage, 'cast');
            pass.end();
        }
        if (stale.length === 0) return;
        const pass = begin(stage.lamps, stage.lampsUsed ? 'load' : 'clear');
        stage.lampsUsed = true;
        for (const {slot, key, list, blocks} of stale) {
            stage.slots[slot] = key;
            blocks.forEach((block, side) => {
                const spot = [(side + 6 * (slot % 2)) * TILE, (slot >> 1) * TILE, TILE, TILE];
                pass.setViewport(...spot, 0, 1);
                pass.setScissorRect(...spot);
                this._bind(pass, at(block), stage, world, lights);
                pass.setBindGroup(2, this.backend.imageGroup);
                pass.setPipeline(this._pipeline('wipe', surface(pass), 'alpha', 'cast'));
                pass.draw(3);
                for (const run of list) this._run(surface(pass), run, stage, 'cast');
            });
        }
        pass.end();
    }

    /** 背景这些不进立体的，照平面的画法画。 */
    _flat (surface, view, offset, order, mirror, world) {
        if (order.runs.length === 0) return;
        const {backend} = this;
        const {pass} = surface;
        mirror.sync(order);
        pass.setBindGroup(0, backend.viewGroup, [offset]);
        pass.setBindGroup(1, world.group);
        const steps = {mesh: [backend.ownerStep, backend.cornerStep], cloud: backend.richSteps.slice(0, 2)};
        const pipelines = {
            plain: true, sprite: this._flatPipeline('vertex', 'fragment', [backend.ownerStep], surface, 'alpha', 'triangle-strip'),
            mesh: blend => this._flatPipeline('meshVertex', 'meshFragment', steps.mesh, surface, blendOf(blend), 'triangle-list'),
            cloud: blend => this._flatPipeline('cloudVertexMain', 'cloudFragment', steps.cloud, surface, blendOf(blend), 'triangle-strip')
        };
        const brush = {pass, offset, camera: view.camera, lit: false};
        for (const run of order.runs) backend._drawRun(brush, run, pipelines, null, mirror.buffer, view.world);
    }

    _veil (surface, {world, camera}) {
        const tint = skyTint(world.lighting);
        if (camera.mist <= 0 && tint.every(c => c === 1)) return;
        const {pass} = surface;
        pass.setBlendConstant([...tint.map(c => c * (1 - camera.mist * 0.6)), 1]);
        pass.setPipeline(this._pipeline('sky', surface, 'veil', 'flat'));
        pass.setBindGroup(2, this.backend.imageGroup);
        pass.draw(3);
    }

    _screen (encoder, stage, name, target, scene, soft) {
        const pass = this._pass(encoder, target, null, [0, 0, 0, 0]);
        const many = Boolean(stage.many);
        pass.setPipeline(this._screenPipeline(name, target.format, many));
        pass.setBindGroup(0, this._screenGroup(stage, scene, soft, stage.depth, many));
        pass.draw(3);
        pass.end();
    }

    /** clearValue 是 null 就接着原来的画。 */
    _pass (encoder, texture, depth, clearValue, resolve = null, keep = false) {
        const loadOp = clearValue ? 'clear' : 'load';
        return encoder.beginRenderPass({
            colorAttachments: [{
                view: texture.createView(), loadOp, ...(clearValue && {clearValue}), storeOp: resolve && !keep ? 'discard' : 'store', ...(resolve && {resolveTarget: resolve.createView()})
            }],
            ...(depth && {depthStencilAttachment: {view: depth.createView(), depthLoadOp: loadOp, depthClearValue: 1, depthStoreOp: 'store'}})
        });
    }

    // ---- 管线和绑定组

    _keep (key, make) {
        if (!this.pipelines.has(key)) this.pipelines.set(key, make());
        return this.pipelines.get(key);
    }

    _pipeline (kind, {format, samples}, blend, how) {
        return this._keep([kind, format, samples, blend, how].join(), () => {
            const {module} = this;
            const [vertex, fragment, cast, buffers, topology] = this.kinds[kind];
            const shadow = how === 'cast' || how === 'before';
            const mixing = {
                add: both(ADD), veil: {color: {srcFactor: 'one', dstFactor: 'constant'}, alpha: {srcFactor: 'zero', dstFactor: 'one'}}
            }[blend] || (([color, alpha]) => ({color, alpha}))(BLENDS[blend].map(([srcFactor, dstFactor]) => ({srcFactor, dstFactor})));
            return this.backend.device.createRenderPipeline({
                layout: this.sceneLayout, vertex: {module, entryPoint: vertex, buffers},
                fragment: {module, entryPoint: shadow ? cast : fragment, targets: how === 'cast' ? [] : how === 'before' ? [{format, writeMask: 0}] : [{format, blend: mixing, writeMask: how === 'mask' ? 0 : GPUColorWrite.ALL}]},
                primitive: {topology}, multisample: {count: samples},
                depthStencil: {
                    format: DEEP, depthWriteEnabled: how !== 'through' && how !== 'flat', depthCompare: how === 'flat' || kind === 'wipe' ? 'always' : 'less-equal'
                }
            });
        });
    }

    _flatPipeline (vertex, fragment, buffers, {format, samples}, blend, topology) {
        return this._keep(['flat', vertex, format, samples, blend].join(), () => {
            const [color, alpha] = blend === 'alpha' ? [OVER, OVER] : BLENDS[blend].map(([srcFactor, dstFactor]) => ({srcFactor, dstFactor}));
            return this.backend.device.createRenderPipeline({
                layout: this.flatLayout, vertex: {module: this.flatModule, entryPoint: vertex, buffers},
                fragment: {module: this.flatModule, entryPoint: fragment, targets: [{format, blend: {color, alpha}}]},
                primitive: {topology}, multisample: {count: samples}, depthStencil: {format: DEEP, depthWriteEnabled: false, depthCompare: 'always'}
            });
        });
    }

    _screenPipeline (name, format, many) {
        return this._keep(['screen', name, format, many].join(), () => {
            const module = this.screenModules[Number(many)];
            const {device} = this.backend;
            return device.createRenderPipeline({
                layout: device.createPipelineLayout({bindGroupLayouts: [this.screenLayouts[Number(many)]]}),
                vertex: {module, entryPoint: 'vertex'}, fragment: {module, entryPoint: name, targets: [{format}]}
            });
        });
    }

    _screenGroup (stage, scene, soft, depth, many) {
        return this.backend._group(this.screenLayouts[Number(many)], [
            {buffer: stage.lens}, scene.createView(), soft.createView(), depth.createView(), this.backend.sampler
        ]);
    }

    /** staging 是 null 时画的就是影子，影子图不能同时又读又写。 */
    _lightGroup (stage, staging, world, mirror) {
        const {backend} = this;
        return backend._group(this.lightLayout, [
            {buffer: backend.surfaceBuffer(world)}, {buffer: stage.lampTable}, {buffer: stage.cellTable},
            (staging && staging.sun ? stage.sun : this.blankDepth).createView(), (staging ? stage.lamps : this.blankDepth).createView(),
            this.compared, mirror.createView(), backend.sampler
        ]);
    }

    _reserve (stage, blocks, {instances, count, lampTable, cellTable}) {
        const {device} = this.backend;
        const {queue} = device;
        const bytes = blocks.length * BLOCK_STRIDE;
        if (!stage.blocks || stage.blocks.size < bytes) {
            stage.blocks = device.createBuffer({size: Math.max(bytes, BLOCK_STRIDE * 16), usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
            stage.spaceGroup = this.backend._group(this.spaceLayout, [{buffer: stage.blocks, size: BLOCK_BYTES}]);
        }
        const data = new Float32Array(bytes / 4);
        blocks.forEach((block, i) => data.set(block, i * BLOCK_STRIDE / 4));
        queue.writeBuffer(stage.blocks, 0, data);
        if (!stage.actors || stage.actors.size < count * ACTOR_WIDTH * 4) {
            stage.actors = device.createBuffer({size: instances.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST});
        }
        if (count > 0) queue.writeBuffer(stage.actors, 0, instances, 0, count * ACTOR_WIDTH);
        queue.writeBuffer(stage.lampTable, 0, lampTable);
        queue.writeBuffer(stage.cellTable, 0, cellTable);
    }

    // ---- 图

    _stageOf (view, width, height, tier, target) {
        const format = target ? target.format : 'rgba8unorm';
        const key = [width, height, TIERS.indexOf(tier), format].join();
        let stage = this.stages.get(view);
        if (!stage || stage.key !== key) {
            const {device} = this.backend;
            const staging = stage ? stage.staging : new Staging();
            if (stage) this._drop(stage);
            const half = [Math.max(1, width >> 1), Math.max(1, height >> 1)];
            const small = [Math.max(1, Math.ceil(width / tier.mirror)), Math.max(1, Math.ceil(height * 1.25 / tier.mirror))];
            const make = (w, h, kind = format, samples = 1) => this._texture(w, h, kind, samples);
            const table = data => device.createBuffer({size: data.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST});
            stage = {
                key, format, staging, slots: [], orders: [this.makeOrder(), this.makeOrder()], lampsUsed: false,
                many: tier.samples > 1 ? make(width, height, format, tier.samples) : null, depth: make(width, height, DEEP, tier.samples),
                clear: make(width, height), out: target ? null : make(width, height), soft: make(...half), spread: make(...half),
                mirror: make(...small), mirrorDepth: make(...small, DEEP), sun: make(tier.sun, tier.sun, DEEP), lamps: make(TILE * 12, TILE * LAMP_TILES, DEEP),
                lampTable: table(staging.lampTable), cellTable: table(staging.cellTable),
                lens: device.createBuffer({size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST})
            };
            this.stages.set(view, stage);
        }
        stage.used = this.turn;
        return stage;
    }

    _texture (width, height, format, sampleCount = 1) {
        return this.backend.device.createTexture({
            size: [width, height], format, sampleCount,
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | (sampleCount > 1 ? 0 : GPUTextureUsage.COPY_SRC | GPUTextureUsage.COPY_DST)
        });
    }

    _drop (stage) {
        for (const name of ['many', 'depth', 'clear', 'out', 'soft', 'spread', 'mirror', 'mirrorDepth', 'sun', 'lamps', 'lampTable', 'cellTable', 'lens', 'blocks', 'actors', 'behind', 'small']) {
            if (stage[name]) this.backend.dresser.retired.push(stage[name]);
        }
        for (const order of stage.orders) order.destroy();
    }
}
