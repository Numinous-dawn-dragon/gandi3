import {lamps, finish} from './lighting.wgsl';
import {lampMaterial} from './materials.wgsl';
import {mood, look} from '../mood';

const HDR = 'rgba16float';
const LEVELS = 5;
const SETS = 4;
const ADD = {srcFactor: 'one', dstFactor: 'one'};

/** 一个受光画面要的全部：灯图、浮点场景、泛光链和最后的调色。 */
export class Glow {
    constructor (backend) {
        this.backend = backend;
        const {device} = backend;
        const {VERTEX, FRAGMENT} = GPUShaderStage;
        const storage = {type: 'read-only-storage'};
        const texture = {visibility: FRAGMENT, texture: {}};
        const layered = {visibility: FRAGMENT, texture: {viewDimension: '2d-array'}};
        const layout = entries => device.createBindGroupLayout({entries: entries.map((entry, binding) => ({binding, ...entry}))});
        this.surfaceLayout = layout([
            {visibility: FRAGMENT, buffer: {}}, {visibility: FRAGMENT, buffer: storage}, layered, layered,
            {visibility: FRAGMENT, sampler: {}}, layered
        ]);
        this.lampLayout = layout([{visibility: VERTEX | FRAGMENT, buffer: storage}, {visibility: FRAGMENT, buffer: storage}, {visibility: FRAGMENT, buffer: storage}]);
        this.finishLayout = layout([
            {visibility: FRAGMENT, buffer: {}}, texture, texture, texture, texture, {visibility: FRAGMENT, sampler: {}}
        ]);
        const module = device.createShaderModule({code: lamps()});
        const lampPipe = (module, layouts) => device.createRenderPipeline({
            layout: device.createPipelineLayout({bindGroupLayouts: [backend.viewLayout, this.lampLayout, ...layouts]}),
            vertex: {module, entryPoint: 'vertex'},
            fragment: {module, entryPoint: 'fragment', targets: [0, 1, 2, 3].map(() => ({format: HDR, blend: {color: ADD, alpha: ADD}}))},
            primitive: {topology: 'triangle-strip'}
        });
        this.lampPipeline = lampPipe(module, []);
        this.blockLayout = layout([{visibility: FRAGMENT, buffer: {hasDynamicOffset: true}}]);
        this.ownLamp = code => lampPipe(device.createShaderModule({code}), [this.blockLayout]);
        const screen = device.createShaderModule({code: finish});
        const pipe = (entryPoint, format, blend) => device.createRenderPipeline({
            layout: device.createPipelineLayout({bindGroupLayouts: [this.finishLayout]}),
            vertex: {module: screen, entryPoint: 'vertex'},
            fragment: {module: screen, entryPoint, targets: [{format, ...(blend && {blend: {color: blend, alpha: blend}})}]}
        });
        this.prefilter = pipe('prefilter', HDR);
        this.down = pipe('down', HDR);
        this.up = pipe('up', HDR, ADD);
        this.develop = {};
        for (const format of new Set([backend.format, 'rgba8unorm'])) this.develop[format] = pipe('develop', format);
        const {UNIFORM, COPY_DST} = GPUBufferUsage;
        this.moodBuffer = device.createBuffer({size: 96, usage: UNIFORM | COPY_DST});
        this.lookBuffer = device.createBuffer({size: 96, usage: UNIFORM | COPY_DST});
        this.mirrors = {};
        this.sets = new Map(); // 画面大小 → 一套图和绑定组
    }

    /** 准备好 width × height 的各张图和这一帧的数据。 */
    prepare (lighting, width, height, Mirror) {
        const {device} = this.backend;
        let stale = false;
        for (const name of ['lights', 'surfaces', 'shadows', 'casts']) {
            if (!this.mirrors[name]) this.mirrors[name] = new Mirror(device, GPUBufferUsage.STORAGE);
            stale = this.mirrors[name].sync(lighting[name]) || stale;
        }
        device.queue.writeBuffer(this.moodBuffer, 0, mood(lighting, width, height));
        device.queue.writeBuffer(this.lookBuffer, 0, look(lighting, width / height));
        const size = [width, height, lighting.scene.resolution, lighting.batches.length].join();
        // 分屏、小地图大小不一，各留一套，不用每帧重建
        if (stale || (!this.sets.has(size) && this.sets.size >= SETS)) {
            for (const {textures} of this.sets.values()) for (const texture of textures) texture.destroy();
            this.sets.clear();
        }
        if (!this.sets.has(size)) this.sets.set(size, this._make(lighting, width, height));
        Object.assign(this, this.sets.get(size));
    }

    _make (lighting, width, height) {
        const {device, sampler} = this.backend;
        const textures = [];
        const make = (w, h, layers = 0) => {
            const texture = device.createTexture({
                size: [Math.max(1, Math.round(w)), Math.max(1, Math.round(h)), Math.max(1, layers)], format: HDR,
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC
            });
            textures.push(texture);
            return layers ? texture : texture.createView();
        };
        const k = lighting.scene.resolution;
        const scene = make(width, height);
        const [sceneTexture] = textures;
        const lampMaps = [0, 1, 2, 3].map(() => make(width * k, height * k, lighting.batches.length));
        // 第几层 → 四张图在那一层的视图
        const lampViews = lighting.batches.map((_, layer) => lampMaps.map(map => map.createView({dimension: '2d', baseArrayLayer: layer, arrayLayerCount: 1})));
        const levels = Array.from({length: LEVELS}, (_, i) => make(width / 2 ** (i + 1), height / 2 ** (i + 1)));
        const group = (layout, resources) => this.backend._group(layout, resources);
        const [light, , halo] = lampViews[0];
        const [lights, toward, , apart] = lampMaps.map(map => map.createView({dimension: '2d-array'}));
        const buffer = name => ({buffer: this.mirrors[name].buffer});
        const lampGroup = group(this.lampLayout, [buffer('lights'), buffer('shadows'), buffer('casts')]);
        const surfaceGroup = group(this.surfaceLayout, [{buffer: this.moodBuffer}, buffer('surfaces'), lights, toward, sampler, apart]);
        const pass = (source, glow = halo) => group(this.finishLayout, [{buffer: this.lookBuffer}, source, halo, light, glow, sampler]);
        return {
            textures, scene, sceneTexture, lampViews, levels, lampGroup, surfaceGroup,
            fromScene: pass(scene, levels[0]), prefilterGroup: pass(scene), fromLevel: levels.map(level => pass(level))
        };
    }

    /** 斜着看的画面自己算光：灯图留空，太阳的光束也不要。 */
    rest (encoder, lighting, aspect) {
        const plain = look(lighting, aspect);
        plain.fill(0, 16, 20);
        this.backend.device.queue.writeBuffer(this.lookBuffer, 0, plain);
        encoder.beginRenderPass({colorAttachments: this.lampViews[0].map(view => ({view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0]}))}).end();
    }

    drawLamps (encoder, viewGroup, offset, {batches}) {
        batches.forEach((batch, layer) => {
            const pass = encoder.beginRenderPass({colorAttachments: this.lampViews[layer].map(view => ({
                view, loadOp: 'clear', storeOp: 'store', clearValue: [0, 0, 0, 0]
            }))});
            this._drawBatches(pass, viewGroup, offset, layer > 0 ? [batches[0], batch] : [batch]);
            pass.end();
        });
    }

    _drawBatches (pass, viewGroup, offset, batches) {
        const {dresser} = this.backend;
        pass.setBindGroup(0, viewGroup, [offset]);
        pass.setBindGroup(1, this.lampGroup);
        for (const {first, count, custom} of batches) {
            pass.setPipeline(this.lampPipeline);
            if (count > custom.length) pass.draw(4, count - custom.length, 0, first);
            for (const {row, effect} of custom) {
                const {material} = effect;
                const pipeline = dresser.lamp(material, () => this.ownLamp(lamps(lampMaterial(material.write('wgsl')))));
                pass.setPipeline(pipeline || this.lampPipeline);
                if (pipeline) pass.setBindGroup(2, ...dresser.block(this.blockLayout, material.pack([0, 0, 1, 1], 1, [1, 1])));
                pass.draw(4, 1, 0, row);
            }
        }
    }

    drawBloom (encoder) {
        const run = (target, pipeline, group, loadOp = 'clear') => {
            const pass = encoder.beginRenderPass({colorAttachments: [{view: target, loadOp, storeOp: 'store'}]});
            pass.setPipeline(pipeline);
            pass.setBindGroup(0, group);
            pass.draw(3);
            pass.end();
        };
        run(this.levels[0], this.prefilter, this.prefilterGroup);
        for (let i = 1; i < LEVELS; i++) run(this.levels[i], this.down, this.fromLevel[i - 1]);
        for (let i = LEVELS - 1; i > 0; i--) run(this.levels[i - 1], this.up, this.fromLevel[i], 'load');
    }
}
