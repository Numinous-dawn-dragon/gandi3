import {BLOCK, footprint} from '../../core/Material';
import {SPACE_ROWS, flatSpace} from '../../core/Space';
import {IMAGE_WIDTH} from '../../core/Images';
import {
    RELAXED, cloudMaterial, meshMaterial, overlayMaterial, ranks, screenMaterial, spriteMaterial, tileVertex
} from './materials.wgsl';
import {EXTRA_WIDTH} from '../../core/Mesh';
import {blendOf, blendState} from '../blends';
import {clouds} from './clouds.wgsl';
import {Brush} from './Brush';
import {VIEW_BYTES} from './view';
import {lit} from './lighting.wgsl';
import sprites, {wide} from './sprites.wgsl';

const BYTES = BLOCK * 16;
const KEEP = 128; // 最多留这么多条管线，久不用的先扔
const flipped = matrix => matrix.map((n, i) => (i % 2 ? -n : n));

/** 给角色和画面穿上作者写的着色器。和 WebGL 2 那边的 Dresser 对应。 */
export class Dresser {
    constructor (backend) {
        this.backend = backend;
        const {VERTEX, FRAGMENT} = GPUShaderStage;
        this.layout = backend.device.createBindGroupLayout({entries: [
            {binding: 0, visibility: VERTEX | FRAGMENT, buffer: {type: 'uniform', hasDynamicOffset: true}},
            {binding: 1, visibility: VERTEX | FRAGMENT, buffer: {type: 'uniform', hasDynamicOffset: true}},
            {binding: 2, visibility: FRAGMENT, texture: {}},
            {binding: 3, visibility: FRAGMENT, sampler: {}}
        ]});
        this.deepLayouts = [false, true].map(multisampled => backend.device.createBindGroupLayout({entries: [
            {binding: 0, visibility: FRAGMENT, buffer: {type: 'uniform'}}, {binding: 1, visibility: FRAGMENT, texture: {sampleType: 'depth', multisampled}},
            {binding: 2, visibility: FRAGMENT, texture: {sampleType: 'depth'}}, {binding: 3, visibility: FRAGMENT, sampler: {type: 'comparison'}}
        ]}));
        this.frontLayout = backend.device.createBindGroupLayout({entries: [0, 1].map(binding => ({binding, visibility: FRAGMENT, texture: {}}))});
        this.extraStep = {arrayStride: EXTRA_WIDTH * 4, attributes: [0, 1, 2].map(k => ({shaderLocation: 4 + k, offset: k * 16, format: 'float32x4'}))};
        this.pastLayout = backend.device.createBindGroupLayout({entries: [{binding: 0, visibility: FRAGMENT, texture: {}}]});
        this.past = null; // 上一帧画完的样子，见 Material.past
        this.front = null; // 前景那一遍的两张图，见 uncover
        this.pipelines = new Map();
        this.behind = null;
        this.retired = []; // 换下来的图。录好还没提交的命令可能还指着它们，下一帧再放
        this.blocks = null;
        this.at = 0;
        this.group = null;
    }

    tick () {
        this.at = 0;
        for (const texture of this.retired.splice(0)) texture.destroy();
    }

    /** 换成这个材质的管线。编不过就返回 false，照普通角色画。 */
    dress (brush, material, world, id, blend) {
        const {backend} = this;
        const pipeline = this._pipeline(brush.lit ? 'lit' : 'sprite', brush.texture.format, material, blend);
        if (!pipeline) return false;
        if (material.behind) {
            const matrix = flipped(brush.camera.through(world, id));
            const box = footprint(world, backend.imageTable, id, matrix, brush.area);
            if (box) this._copy(brush, box);
        }
        const at = world.imageOf(id) * IMAGE_WIDTH;
        const {data} = backend.imageTable.table;
        this._bind(brush, pipeline, material.pack(brush.area, -1, [data[at + 5], data[at + 6]], world, id, material.place));
        return true;
    }

    /** 网格和瓦片。 */
    dressMesh (brush, material, world, id, tile, blend) {
        const pipeline = this._pipeline(`${brush.lit ? 'lit ' : ''}${tile ? 'tile' : 'mesh'}`, brush.texture.format, material, blend);
        if (!pipeline) return false;
        const [left, top, width, height] = brush.area;
        if (material.behind) this._copy(brush, [left, top, left + width, top + height]);
        this._bind(brush, pipeline, material.pack(brush.area, -1, [1, 1], world, id, material.place));
        return true;
    }

    dressCloud (brush, material, world, id, blend) {
        const pipeline = this._pipeline(`${brush.lit ? 'lit ' : ''}cloud`, brush.texture.format, material, blend);
        if (!pipeline) return false;
        const [left, top, width, height] = brush.area;
        if (material.behind) this._copy(brush, [left, top, left + width, top + height]);
        this._bind(brush, pipeline, material.pack(brush.area, -1, [1, 1], world, id));
        return true;
    }

    /** 作者写了形状的灯。编不过是 null。 */
    lamp (material, make) {
        const key = `lamp\n${material.key}`;
        if (!this.pipelines.has(key)) this.pipelines.set(key, this._guard(key, material, make));
        return this.pipelines.get(key);
    }

    /** 只有一块参数的绑定组，返回 setBindGroup 后两个参数。 */
    block (layout, data) {
        const at = this._reserve(data);
        if (this.lampGroupFor !== this.blocks) {
            this.lampGroupFor = this.blocks;
            this.lampGroup = this.backend._group(layout, [{buffer: this.blocks, size: BYTES}]);
        }
        return [this.lampGroup, [at]];
    }

    /**
     * 有 overlay 的角色：把盖在它上面的东西单独画一遍，看哪里挡住了它，再照作者的意思补一层。
     * 从最前面的往后做，前景只添不减，每样东西最多多画一遍。
     */
    uncover (brush, {world, without}, mirror) {
        const runs = [];
        for (const [name, plan] of mirror.plans) if (name !== without) for (const run of plan.runs) runs.push([run, mirror.orders.get(name).buffer]);
        const subjects = runs.map(([{material, parts, id}], i) => (material && material.overlay && !parts && world.isVisible(id) ? i : -1)).filter(i => i >= 0);
        if (subjects.length === 0) return;
        const {backend} = this;
        const front = this._front(...brush.size);
        const paint = (texture, loadOp, from, to, kinds) => brush.pause(encoder => {
            const side = new Brush(encoder, texture, loadOp);
            Object.assign(side, {area: brush.area, offset: brush.offset, camera: brush.camera});
            side.use(pass => {
                pass.setViewport(...brush.area, 0, 1);
                pass.setScissorRect(...brush.area);
                pass.setBindGroup(1, mirror.group);
            });
            for (let i = from; i < to; i++) backend._drawRun(side, runs[i][0], kinds, null, runs[i][1], world);
            side.end();
        });
        if (subjects.some(i => runs[i][0].material.layers.some(({source}) => source.frontQuery))) {
            paint(front.ranks, 'clear', subjects[0] + 1, runs.length, front.pipelines);
        }
        const format = 'rgba8unorm';
        const plain = {plain: true, sprite: backend.spritePipelines[format], mesh: backend.meshPipelines[format], cloud: backend.cloudPipelines[format]};
        let end = runs.length;
        let loadOp = 'clear';
        for (const at of subjects.reverse()) {
            paint(front.cover, loadOp, at + 1, end, plain);
            loadOp = 'load';
            end = at + 1;
            const [run, owners] = runs[at];
            const pipeline = this._pipeline('overlay', brush.texture.format, run.material);
            if (!pipeline) continue;
            const row = world.imageOf(run.id) * IMAGE_WIDTH;
            const {data} = backend.imageTable.table;
            this._bind(brush, pipeline, run.material.pack(brush.area, -1, [data[row + 5], data[row + 6]], world, run.id));
            const {pass} = brush;
            pass.setBindGroup(2, run.solo ? backend._surfaceGroup(run.solo) : backend.imageGroup);
            pass.setBindGroup(3, front.group);
            pass.setVertexBuffer(0, owners);
            pass.draw(4, run.count, 0, run.from);
        }
    }

    _front (width, height) {
        const {backend} = this;
        const {device} = backend;
        const old = this.front;
        if (old && old.cover.width === width && old.cover.height === height) return old;
        const make = () => device.createTexture({
            size: [width, height], format: 'rgba8unorm', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT
        });
        if (old) this.retired.push(old.cover, old.ranks);
        const cover = make();
        const rankMap = make();
        let pipelines = old && old.pipelines;
        if (!pipelines) {
            const module = device.createShaderModule({code: sprites + ranks});
            const layout = device.createPipelineLayout({bindGroupLayouts: [backend.viewLayout, backend.worldLayout, backend.imageLayout]});
            const pipe = (vertex, fragment, buffers, topology) => device.createRenderPipeline({
                layout, vertex: {module, entryPoint: vertex, buffers}, primitive: {topology},
                fragment: {module, entryPoint: fragment, targets: [{format: 'rgba8unorm'}]}
            });
            const sprite = pipe('vertex', 'rankFragment', [backend.ownerStep], 'triangle-strip');
            const mesh = pipe('meshVertex', 'rankMesh', [backend.ownerStep, backend.cornerStep], 'triangle-list');
            pipelines = {plain: true, cloud: null, sprite: () => sprite, mesh: () => mesh};
        }
        this.front = {cover, ranks: rankMap, pipelines, group: backend._group(this.frontLayout, [cover.createView(), rankMap.createView()])};
        return this.front;
    }

    /** 画面画完了，再过它自己的几叠效果。 */
    finish (brush, view) {
        for (const material of view.effects) {
            const stage = material.deep && this.backend.diorama ? this.backend.diorama.recall(view) : null;
            const many = Boolean(stage && stage.many);
            const pipeline = this._pipeline(material.deep ? `deep${many ? ' many' : ''} screen` : 'screen', brush.texture.format, material);
            if (!pipeline) continue;
            const [left, top, width, height] = brush.area;
            this._copy(brush, [left, top, left + width, top + height]);
            this._bind(brush, pipeline, material.pack(brush.area, -1, [width, height]));
            brush.pass.setBindGroup(1, this.backend.worlds.get(view.world).group);
            brush.pass.setBindGroup(2, this.backend.imageGroup);
            if (material.deep) brush.pass.setBindGroup(3, this._reveal(view, stage, many));
            const past = material.past && this._remembered(brush.texture);
            if (past) brush.pass.setBindGroup(3, past.group);
            brush.pass.draw(3);
            if (!past) continue;
            const spot = {origin: [left, top]};
            brush.pause(encoder => encoder.copyTextureToTexture({texture: brush.texture, ...spot}, {texture: past.texture, ...spot}, [width, height]));
        }
    }

    /** 和画面一样大的一张图，画完一帧抄进去。大小变了就从空的开始。 */
    _remembered ({width, height, format}) {
        const {backend, past: old} = this;
        if (old && old.texture.width === width && old.texture.height === height && old.texture.format === format) return old;
        if (old) this.retired.push(old.texture);
        const texture = backend.device.createTexture({size: [width, height], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST});
        return (this.past = {texture, group: backend._group(this.pastLayout, [texture.createView()])});
    }

    /** 整屏的效果要的深度和太阳影子。平着看的画面只能换算坐标。 */
    _reveal (view, stage, many) {
        const {backend} = this;
        const {device} = backend;
        if (!this.compared) {
            this.compared = device.createSampler({compare: 'less-equal'});
            this.blankDepth = device.createTexture({size: [1, 1], format: 'depth32float', usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT});
        }
        const size = SPACE_ROWS * 16;
        let space = stage && {buffer: stage.blocks, size};
        if (!space) {
            const offset = this._reserve(flatSpace(view.camera.transform(), view.world.lighting, true));
            space = {buffer: this.blocks, offset, size};
        }
        return backend._group(this.deepLayouts[Number(many)], [
            space, (stage ? stage.depth : this.blankDepth).createView(), (stage && stage.staging.sun ? stage.sun : this.blankDepth).createView(), this.compared
        ]);
    }

    /** 斜着看的画面用的管线，make 编不过或者显卡不认就是 null。 */
    keep (key, material, make) {
        let pipeline = this.pipelines.get(key);
        if (pipeline === undefined) {
            pipeline = this._guard(key, material, make);
            if (this.pipelines.size >= KEEP) this.pipelines.delete(this.pipelines.keys().next().value);
        } else this.pipelines.delete(key);
        this.pipelines.set(key, pipeline);
        return pipeline;
    }

    _bind (brush, pipeline, data) {
        const {backend} = this;
        const at = this._reserve(data);
        const behind = this.behind || this._makeBehind(1, 1, 'rgba8unorm');
        if (!this.group || this.groupFor !== backend.viewBuffer) {
            this.groupFor = backend.viewBuffer;
            this.group = backend._group(this.layout, [
                {buffer: backend.viewBuffer, size: VIEW_BYTES}, {buffer: this.blocks, size: BYTES}, behind.createView(), backend.sampler
            ]);
        }
        brush.pass.setPipeline(pipeline);
        brush.pass.setBindGroup(0, this.group, [brush.offset, at]);
    }

    /** 把一块参数放进缓冲，返回放在哪。 */
    _reserve (data) {
        const {device} = this.backend;
        if (!this.blocks || this.at + BYTES > this.blocks.size) {
            this.blocks = device.createBuffer({size: Math.max(BYTES * 16, this.at * 2), usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
            this.at = 0;
            this.group = null;
        }
        const {at} = this;
        device.queue.writeBuffer(this.blocks, at, data);
        this.at += BYTES;
        return at;
    }

    _pipeline (kind, format, material, blend = 'alpha') {
        const key = `${kind} ${blendOf(blend)} ${format}\n${material.key}`;
        let pipeline = this.pipelines.get(key);
        if (pipeline === undefined) {
            pipeline = this._make(kind, format, material, key, blend);
            if (this.pipelines.size >= KEEP) this.pipelines.delete(this.pipelines.keys().next().value);
        } else this.pipelines.delete(key);
        this.pipelines.set(key, pipeline);
        return pipeline;
    }

    _make (kind, format, material, key, mode) {
        const {backend} = this;
        const {device} = backend;
        const lighting = kind.startsWith('lit');
        const screen = kind.endsWith('screen');
        const many = kind.includes('many');
        const overlay = kind === 'overlay';
        const tile = kind.endsWith('tile');
        const mesh = tile || kind.endsWith('mesh');
        const cloud = kind.includes('cloud');
        let code;
        try {
            const written = material.write('wgsl');
            code = RELAXED + sprites + (lighting ? lit : '') + this._body(written, {screen, many, overlay, mesh, tile, cloud, lighting}, material);
        } catch (error) {
            material.fail(error.message);
            return null;
        }
        const blend = screen ? undefined : blendState(mode);
        return this._guard(key, material, () => {
            const module = device.createShaderModule({code});
            return device.createRenderPipeline({
                layout: device.createPipelineLayout({bindGroupLayouts: [
                    this.layout, backend.worldLayout, backend.imageLayout, ...(lighting ? [backend.glow.surfaceLayout] : []), ...(overlay ? [this.frontLayout] : []), ...(screen && material.deep ? [this.deepLayouts[Number(many)]] : screen && material.past ? [this.pastLayout] : [])
                ]}),
                vertex: cloud ? {module, entryPoint: 'richCloudVertex', buffers: backend.richSteps} : mesh ? {module, entryPoint: tile ? 'tileVertex' : 'meshVertex', buffers: [backend.ownerStep, backend.cornerStep, ...(tile ? [this.extraStep] : [])]} :
                    {module, entryPoint: screen ? 'cover' : material.wide && !overlay ? 'wideVertex' : 'vertex', buffers: screen ? [] : [backend.ownerStep]},
                fragment: {module, entryPoint: cloud ? 'dressedCloud' : screen ? 'screenFragment' : overlay ? 'overlayFragment' : mesh ? 'dressedMesh' : 'dressedFragment', targets: [{format, blend}]},
                primitive: {topology: screen || mesh ? 'triangle-list' : 'triangle-strip'}
            });
        });
    }

    /** 对不对要过一会儿才知道；错了就停用，下一帧照普通的画。 */
    _guard (key, material, make) {
        const {backend} = this;
        backend.device.pushErrorScope('validation');
        let pipeline = null;
        try {
            pipeline = make();
        } catch (error) {
            material.fail(error.message);
        }
        backend.device.popErrorScope().then(error => {
            if (!error) return;
            this.pipelines.set(key, null);
            material.fail(error.message.slice(0, 512));
            backend.wake();
        });
        return pipeline;
    }

    _body (written, {screen, many, overlay, mesh, tile, cloud, lighting}, material) {
        if (cloud) return clouds.replace(/@fragment fn litCloud[\s\S]*$/, '') + cloudMaterial(written, lighting);
        if (screen) return screenMaterial(written, material.deep, many, material.past && !material.deep);
        if (overlay) return overlayMaterial(written);
        if (mesh) return meshMaterial(written, lighting, material.lit, tile, material.raw) + (tile ? tileVertex(written) : '');
        return spriteMaterial(written, lighting, material.lit, material.raw) + (material.wide ? wide : '');
    }

    _makeBehind (width, height, format) {
        if (this.behind) this.retired.push(this.behind);
        this.group = null;
        this.behind = this.backend.device.createTexture({
            size: [width, height], format, usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        });
        return this.behind;
    }

    /** 把目标上 [左, 上, 右, 下] 这块原样抄到一张同样大小的图里。 */
    _copy (brush, [left, top, right, bottom]) {
        const {texture} = brush;
        const old = this.behind;
        if (!old || old.width !== texture.width || old.height !== texture.height || old.format !== texture.format) {
            this._makeBehind(texture.width, texture.height, texture.format);
        }
        const origin = [left, top];
        brush.pause(encoder => encoder.copyTextureToTexture({texture, origin}, {texture: this.behind, origin}, [right - left, bottom - top]));
    }
}
