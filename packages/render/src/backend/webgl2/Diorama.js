import {ACTOR_WIDTH, CELLS, CELL_LAMPS, LAMP_TILES, LAMP_WIDTH, MAX_LAMPS, Staging, TIERS, solidRun} from '../../core/Staging';
import {SOLID_WIDTH} from '../../core/Solid';
import {IMAGE_WIDTH} from '../../core/Images';
import {MeshPool} from '../meshes';
import {skyTint} from '../mood';
import {UNITS} from './units';
import {
    richActor, richCloud, richCloudVertex, richOverlay, richSolid, richTile, richTileVertex,
    actorFragment, actorVertex, castActor, castSolid, castTile, cloudFragment, cloudVertex, focusFragment, haloFragment, haloVertex, screenVertex,
    showFragment, skyFragment, softFragment, solidFragment, solidVertex, spreadFragment, tileFragment, tileVertex
} from './diorama.glsl';

const TILE = 256; // 一盏灯一个方向的影子图多大
const KEEP = 300; // 画了这么多次都没用到的画面，它的图放掉

/** 斜着看的画面。和 WebGPU 那边的 Diorama 对应。 */
export class Diorama {
    /** @param {function(object): object} makeOrder 造一条次序的显存镜像。 */
    constructor (backend, makeOrder) {
        this.backend = backend;
        this.makeOrder = makeOrder;
        const {gl} = backend;
        const program = (vertex, fragment) => backend._program(vertex, fragment);
        this.programs = {sprite: program(actorVertex, actorFragment), mesh: program(tileVertex, tileFragment), solid: program(solidVertex, solidFragment), cloud: program(cloudVertex, cloudFragment)};
        this.casts = {sprite: program(actorVertex, castActor), mesh: program(tileVertex, castTile), solid: program(solidVertex, castSolid)};
        this.halo = program(haloVertex, haloFragment);
        this.sky = program(screenVertex, skyFragment);
        this.passes = {soft: softFragment, spread: spreadFragment, focus: focusFragment, show: showFragment};
        for (const name of Object.keys(this.passes)) this.passes[name] = program(screenVertex, this.passes[name]);
        this.buffer = gl.createBuffer();
        this.size = 0;
        this.actors = gl.createVertexArray();
        gl.bindVertexArray(this.actors);
        for (const at of [7, 8]) {
            gl.enableVertexAttribArray(at);
            gl.vertexAttribDivisor(at, 1);
        }
        this.empty = gl.createVertexArray();
        gl.bindVertexArray(null);
        this.solids = new MeshPool(() => this._makeSolid(), (item, solid) => {
            gl.bindVertexArray(null);
            gl.bindBuffer(gl.ARRAY_BUFFER, item.buffer);
            gl.bufferData(gl.ARRAY_BUFFER, solid.floats, gl.STATIC_DRAW, 0, solid.vertexCount * SOLID_WIDTH);
        }, item => {
            gl.deleteVertexArray(item.array);
            gl.deleteBuffer(item.buffer);
        });
        // 地图的图是按最近点取的，这里要自己算边缘，一律换成平滑取
        this.even = gl.createSampler();
        for (const [key, value] of [
            [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]
        ]) gl.samplerParameteri(this.even, key, value);
        this.lampTable = this._table(LAMP_WIDTH / 4, MAX_LAMPS);
        this.cellTable = this._table(CELLS * CELL_LAMPS / 4, CELLS);
        this.blank = this._depth(1, 1, true);
        this.stages = new Map(); // 画面 → 它的一套
        this.canvases = new Map(); // 画面 → 画小了再放大时用的那张
        this.turn = 0;
    }

    /**
     * @param {View} view 斜着看的画面。
     * @param {Array<number>} area 画到目标的 [x, y, 宽, 高]，左下角起。
     * @param {?WebGLFramebuffer} framebuffer 目标，null 是屏幕。
     * @param {?Glow} glow 受光时由它泛光、调色。
     */
    draw (view, area, framebuffer, glow) {
        const {backend} = this;
        const {gl} = backend;
        const [, , width, height] = area;
        const tier = TIERS[backend.tier];
        const stage = this._stageOf(view, width, height, tier, Boolean(glow));
        const staging = stage.staging.build(view, backend.imageTable, false, tier, [width, height]);
        backend._bindWorld(view.world);
        // 灯影图里变了的才重画，先把要画的都排进去，再一起传
        const stale = staging.lamps.filter(({slot, key}) => stage.slots[slot] !== key).map(lamp => ({...lamp, list: lamp.runs()}));
        this._upload(staging);
        backend._bind(UNITS.lampTable, this.lampTable);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, LAMP_WIDTH / 4, MAX_LAMPS, gl.RGBA, gl.FLOAT, staging.lampTable);
        backend._bind(UNITS.cellTable, this.cellTable);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CELLS * CELL_LAMPS / 4, CELLS, gl.RGBA, gl.FLOAT, staging.cellTable);
        backend._bind(UNITS.mirrorMap, null);
        backend._bind(UNITS.sunMap, this.blank);
        backend._bind(UNITS.lampMap, this.blank);
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.bindSampler(UNITS.atlas, this.even);
        this._castShadows(stage, staging, stale, tier);
        backend._bind(UNITS.sunMap, stage.sun ? stage.sun.texture : this.blank);
        backend._bind(UNITS.lampMap, stage.lamps ? stage.lamps.texture : this.blank);

        if (staging.mirror) {
            this._target(stage.mirror, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, view.background || [0, 0, 0, 0]);
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            gl.bindSampler(UNITS.atlas, null);
            this._flat(view, staging.flat.behind, stage, [0, 0, stage.mirror.width, stage.mirror.height]);
            this._veil(view, staging);
            gl.bindSampler(UNITS.atlas, this.even);
            this._scene(staging, staging.mirror, view.world, stage.mirror);
            backend._bind(UNITS.mirrorMap, stage.mirror.texture);
        }
        const {scene} = stage;
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this._target(scene, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, view.background || [0, 0, 0, 0]);
        gl.bindSampler(UNITS.atlas, null);
        this._flat(view, staging.flat.behind, stage, area);
        this._veil(view, staging);
        gl.bindSampler(UNITS.atlas, this.even);
        this._scene(staging, staging.block, view.world, scene, stage.clear);
        gl.bindSampler(UNITS.atlas, null);
        gl.disable(gl.DEPTH_TEST);
        this._flat(view, staging.flat.front, stage, area);

        const blur = tier.blur && view.camera.blur > 0;
        const out = glow ? {framebuffer: glow.scene.framebuffer, width, height} : stage.out;
        this._resolve(scene, blur ? stage.clear : out, blur);
        // 整屏的效果要看深度
        if (!blur) this._resolve(scene, stage.clear, true, false);
        gl.disable(gl.BLEND);
        if (blur) this._blur(stage, staging, view.camera.blur, out);
        for (const unit of [UNITS.behindMap, UNITS.mirrorMap, UNITS.sunMap, UNITS.lampMap, UNITS.softMap, UNITS.deepMap]) backend._bind(unit, null);
        if (!glow) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
            gl.viewport(...area);
            gl.scissor(...area);
            backend._bind(UNITS.sceneMap, stage.out.texture);
            this._screen(this.passes.show, [0, 0, 0, 0, 1, 2, framebuffer ? 1 : 0, 0]);
            backend._bind(UNITS.sceneMap, null);
        }
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    /** 这个画面刚画好的那一套；它自己不是斜着看的（盖在最上面的界面），就取这一帧画过的。 */
    recall (view) {
        const own = this.stages.get(view);
        return own && view.camera.tilted ? own : [...this.stages.values()].find(({used}) => used === this.turn) || null;
    }

    /** 画小了再放大时，调色和整屏效果先画在这张上。 */
    canvasOf (view, width, height) {
        let canvas = this.canvases.get(view);
        if (!canvas || canvas.width !== width || canvas.height !== height) {
            this._forget(view);
            canvas = this._make(width, height, this.backend.gl.RGBA8, false);
            this.canvases.set(view, canvas);
        }
        return canvas;
    }

    _forget (view) {
        const canvas = this.canvases.get(view);
        if (!canvas) return;
        this.backend.gl.deleteFramebuffer(canvas.framebuffer);
        this.backend.gl.deleteTexture(canvas.texture);
        this.canvases.delete(view);
    }

    /** 每次整帧开始时叫一次。 */
    tick () {
        this.solids.tick();
        this.turn++;
        for (const [view, stage] of this.stages) {
            if (this.turn - stage.used < KEEP) continue;
            this._drop(stage);
            this._forget(view);
            this.stages.delete(view);
        }
    }

    // ---- 画

    /** 立体的那些，从远到近。挡着人的先只写深度，不然会看见它里面的面。 */
    _scene (staging, block, world, target, peek = null) {
        // 倒影里不画平铺的地面：从下往上看只会看见它的背面
        const runs = peek ? staging.runs : staging.runs.filter(({lies}) => !lies);
        const {gl} = this.backend;
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        // 先只写一遍深度：被盖住的地面、墙就不用算光了
        gl.colorMask(false, false, false, false);
        for (const item of Object.values(this.casts)) this._aim(item, block);
        for (const run of runs) if (solidRun(run)) this._run(run, this.casts, staging);
        gl.colorMask(true, true, true, true);
        for (const item of Object.values(this.programs)) this._aim(item, block);
        for (const run of runs) {
            const own = run.material ? this._wear(run, block, world, target, peek) : null;
            const programs = own ? {...this.programs, [run.type]: own} : this.programs;
            const veiled = (run.ghost || run.soft) && run.type !== 'cloud';
            if (veiled) {
                gl.colorMask(false, false, false, false);
                this._run(run, programs, staging);
                gl.colorMask(true, true, true, true);
            }
            // 穿着作者着色器的没有先写过深度：形状可能被它改了
            gl.depthMask(Boolean(run.material) && !veiled && run.type !== 'cloud' && !(run.piece && run.piece.blend && run.piece.blend !== 'alpha'));
            this._run(run, programs, staging);
            gl.depthMask(true);
        }
        const hidden = peek ? runs.filter(({type, material}) => type === 'sprite' && material && material.overlay) : [];
        if (hidden.length > 0) {
            gl.depthFunc(gl.GREATER);
            gl.depthMask(false);
            for (const run of hidden) {
                const own = this._wear(run, block, world, target, peek, 'overlay');
                if (own) this._run(run, {sprite: own}, staging);
            }
            gl.depthMask(true);
            gl.depthFunc(gl.LEQUAL);
        }
        if (staging.halos) {
            this._aim(this.halo, block);
            gl.bindVertexArray(this.empty);
            gl.blendFunc(gl.ONE, gl.ONE);
            gl.depthMask(false);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, staging.halos.count);
            gl.depthMask(true);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        }
    }

    /** 换成作者写的程序并填好参数，编不过是 null。peek 是用来抄一份已画内容的图，画倒影时没有。 */
    _wear (run, block, world, target, peek, as = null) {
        const {backend} = this;
        const {gl, dresser} = backend;
        const {material, type, piece, id} = run;
        if (material.behind && !peek) return null;
        const kind = as || (type === 'mesh' && piece.mesh.extra ? 'tile' : type);
        if (kind === 'cloud' && !piece.cloud.extra) return null;
        const {lit} = material;
        const [vertex, build] = {
            sprite: [actorVertex, written => richActor(written, lit, material.raw)], overlay: [actorVertex, richOverlay], solid: [solidVertex, written => richSolid(written, lit)],
            tile: [richTileVertex(true), written => richTile(written, material)], mesh: [richTileVertex(false), written => richTile(written, material)],
            cloud: [richCloudVertex, richCloud]
        }[kind];
        const item = dresser.program(`tilted ${kind}`, material, vertex, build);
        if (!item) return null;
        if (material.behind) {
            this._resolve(target, peek, false);
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        }
        backend._bind(UNITS.behindMap, material.behind ? peek.texture : null);
        this._aim(item, block);
        const at = world.imageOf(id) * IMAGE_WIDTH;
        const {data} = backend.imageTable.table;
        const size = type === 'mesh' || type === 'cloud' ? [1, 1] : [data[at + 5], data[at + 6]];
        gl.uniform4fv(item.uniforms.gdm, material.pack([0, 0, target.width, target.height], 1, size, world, id, material.place, run.cover));
        return item;
    }

    _run (run, programs, staging) {
        const {backend} = this;
        const {gl} = backend;
        const {type, from} = run;
        const usable = image => backend.surfaces.has(image);
        const page = image => (usable(image) ? backend.surfaces.get(image).texture : backend.atlas);
        if (type === 'sprite') {
            if (run.solo && !usable(run.solo)) return;
            backend._bindArray(run.solo ? page(run.solo) : backend.atlas);
            gl.useProgram(programs.sprite.program);
            gl.bindVertexArray(this.actors);
            gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
            for (const k of [0, 1]) gl.vertexAttribPointer(7 + k, 4, gl.FLOAT, false, ACTOR_WIDTH * 4, (from * ACTOR_WIDTH + k * 4) * 4);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, run.count);
            return;
        }
        const one = staging.instances.subarray(from * ACTOR_WIDTH, (from + 1) * ACTOR_WIDTH);
        gl.vertexAttrib4f(7, ...one.subarray(0, 4));
        gl.vertexAttrib4f(8, ...one.subarray(4, 8));
        if (type === 'solid') {
            const {array} = this.solids.get(run.solid);
            const indices = backend._quadBuffer(run.solid.vertexCount / 4);
            gl.useProgram(programs.solid.program);
            gl.bindVertexArray(array);
            gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
            for (const {image, first, count} of run.solid.groups) {
                if (image && !usable(image)) continue;
                backend._bindArray(image ? page(image) : backend.atlas);
                gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, first * 4);
            }
            return;
        }
        const {piece} = run;
        if (type === 'cloud') {
            const {cloud, look, image, blend} = piece;
            if (cloud.count === 0) return;
            gl.useProgram(programs.cloud.program);
            gl.uniform4fv(programs.cloud.uniforms.look, look);
            backend._bindArray(page(image));
            backend._blend(blend);
            gl.bindVertexArray(backend.clouds.get(cloud).array);
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, cloud.count);
            backend._blend('alpha');
            return;
        }
        const {mesh, image = run.worn, first = 0, count = mesh.indexCount} = piece;
        if (count === 0 || !image) return;
        const item = backend.meshes.get(mesh);
        const indices = item.indices || backend._quadBuffer(mesh.vertexCount / 4);
        gl.useProgram(programs.mesh.program);
        backend._bindArray(page(image));
        backend._blend(piece.blend);
        gl.bindVertexArray(item.array);
        // 0 号属性在这里没人读，但开着就得有东西
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        gl.vertexAttribIPointer(0, 1, gl.UNSIGNED_INT, 4, 0);
        for (const at of [4, 5, 6]) if (!mesh.extra) gl.vertexAttrib4f(at, 0, 0, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
        gl.drawElementsInstanced(gl.TRIANGLES, count, gl.UNSIGNED_INT, first * 4, 1);
        backend._blend('alpha');
    }

    _castShadows (stage, staging, stale, tier) {
        const {gl} = this.backend;
        gl.disable(gl.BLEND);
        const cast = (block, runs) => {
            for (const item of Object.values(this.casts)) this._aim(item, block);
            for (const run of runs) this._run(run, this.casts, staging);
        };
        if (staging.sun) {
            if (!stage.sun) stage.sun = this._shadowMap(tier.sun, tier.sun);
            this._target(stage.sun, gl.DEPTH_BUFFER_BIT);
            gl.disable(gl.BLEND);
            cast(staging.sun.block, staging.sun.runs);
        }
        if (stale.length === 0) return;
        if (!stage.lamps) stage.lamps = this._shadowMap(TILE * 12, TILE * LAMP_TILES);
        gl.bindFramebuffer(gl.FRAMEBUFFER, stage.lamps.framebuffer);
        for (const {slot, key, list, views} of stale) {
            stage.slots[slot] = key;
            views().forEach((block, side) => {
                const spot = [(side + 6 * (slot % 2)) * TILE, (slot >> 1) * TILE, TILE, TILE];
                gl.viewport(...spot);
                gl.scissor(...spot);
                gl.clear(gl.DEPTH_BUFFER_BIT);
                cast(block, list);
            });
        }
    }

    /** 背景这些不进立体的，照平面的画法画。 */
    _flat (view, order, stage, [, , width, height]) {
        if (order.runs.length === 0) return;
        const {backend} = this;
        const {gl} = backend;
        gl.disable(gl.DEPTH_TEST);
        stage.order.sync(order);
        backend.brush = {area: [0, 0, width, height], flip: 1, format: gl.RGBA8, lit: false, size: [width, height]};
        const programs = {...backend.programs, plain: true};
        backend._aimView(view, programs, 1);
        for (const run of order.runs) backend._drawRun(stage.order, run, programs, null, view.world);
        gl.enable(gl.DEPTH_TEST);
    }

    /** 天色：背景跟着光照变暗，远处蒙上雾。 */
    _veil ({world, camera}, staging) {
        const tint = skyTint(world.lighting);
        if (camera.mist <= 0 && tint.every(c => c === 1)) return;
        const {gl} = this.backend;
        gl.disable(gl.DEPTH_TEST);
        this._aim(this.sky, staging.block);
        gl.blendColor(...tint.map(c => c * (1 - camera.mist * 0.6)), 1);
        gl.blendFuncSeparate(gl.ONE, gl.CONSTANT_COLOR, gl.ZERO, gl.ONE);
        gl.bindVertexArray(this.empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        gl.enable(gl.DEPTH_TEST);
    }

    _blur (stage, {space}, strength, out) {
        const {backend, passes} = this;
        const {soft, spread, clear} = stage;
        const lens = target => [space.distance, strength, 1 / target.width, 1 / target.height, space.near, space.far, 0, 0];
        backend._bind(UNITS.softMap, null);
        backend._bind(UNITS.sceneMap, clear.texture);
        backend._bind(UNITS.deepMap, clear.depth);
        this._target(soft, 0);
        this._screen(passes.soft, lens(clear));
        this._target(spread, 0);
        backend._bind(UNITS.softMap, soft.texture);
        this._screen(passes.spread, lens(clear));
        this._target(out, 0);
        backend._bind(UNITS.softMap, spread.texture);
        this._screen(passes.focus, lens(clear));
        backend._bind(UNITS.sceneMap, null);
    }

    _screen ({program, uniforms}, lens) {
        const {gl} = this.backend;
        gl.useProgram(program);
        gl.uniform4fv(uniforms.lens, lens);
        gl.bindVertexArray(this.empty);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    _aim ({program, uniforms}, block) {
        const {gl} = this.backend;
        gl.useProgram(program);
        gl.uniform4fv(uniforms.space, block);
    }

    _upload ({instances, count}) {
        const {gl} = this.backend;
        gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
        const length = Math.max(1, count) * ACTOR_WIDTH;
        if (this.size < length) {
            this.size = instances.length;
            gl.bufferData(gl.ARRAY_BUFFER, this.size * 4, gl.DYNAMIC_DRAW);
        }
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, instances, 0, length);
    }

    // ---- 图

    _stageOf (view, width, height, tier, hdr) {
        const key = [width, height, TIERS.indexOf(tier), hdr].join();
        let stage = this.stages.get(view);
        if (!stage || stage.key !== key) {
            const staging = stage ? stage.staging : new Staging();
            if (stage) this._drop(stage);
            const {gl} = this.backend;
            const format = hdr ? gl.RGBA16F : gl.RGBA8;
            const half = [Math.max(1, width >> 1), Math.max(1, height >> 1)];
            const small = [Math.max(1, Math.ceil(width / tier.mirror)), Math.max(1, Math.ceil(height * 1.25 / tier.mirror))];
            stage = {
                key, staging, slots: [], sun: null, lamps: null, order: this.makeOrder(),
                scene: this._smoothTarget(width, height, format, tier.samples), mirror: this._make(...small, format, true),
                clear: this._make(width, height, format, true), out: hdr ? null : this._make(width, height, format, false),
                soft: this._make(...half, format, false), spread: this._make(...half, format, false)
            };
            this.stages.set(view, stage);
        }
        stage.used = this.turn;
        return stage;
    }

    _target ({framebuffer, width, height}, bits, colour = [0, 0, 0, 0]) {
        const {gl} = this.backend;
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.viewport(0, 0, width, height);
        gl.scissor(0, 0, width, height);
        if (!bits) return;
        gl.clearColor(...colour);
        gl.clearDepth(1);
        gl.clear(bits);
    }

    _resolve (from, to, deep, colour = true) {
        const {gl} = this.backend;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from.framebuffer);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to.framebuffer);
        gl.scissor(0, 0, from.width, from.height);
        const size = [0, 0, from.width, from.height];
        gl.blitFramebuffer(...size, ...size, (colour ? gl.COLOR_BUFFER_BIT : 0) | (deep ? gl.DEPTH_BUFFER_BIT : 0), gl.NEAREST);
    }

    _smoothTarget (width, height, format, wanted) {
        const {gl} = this.backend;
        const framebuffer = gl.createFramebuffer();
        const most = kind => (gl.getInternalformatParameter(gl.RENDERBUFFER, kind, gl.SAMPLES) || [0])[0] || 0;
        const samples = wanted > 1 ? Math.min(wanted, most(format), most(gl.DEPTH_COMPONENT24)) : 0;
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        const buffers = [[format, gl.COLOR_ATTACHMENT0], [gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT]].map(([kind, at]) => {
            const buffer = gl.createRenderbuffer();
            gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
            gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, kind, width, height);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, buffer);
            return buffer;
        });
        return {framebuffer, buffers, width, height};
    }

    _make (width, height, format, deep) {
        const {gl} = this.backend;
        const texture = gl.createTexture();
        this.backend._bind(UNITS.sceneMap, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, format, width, height);
        this._smooth(gl.LINEAR);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        const depth = deep ? this._depth(width, height, false) : null;
        if (deep) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
        this.backend._bind(UNITS.sceneMap, null);
        return {framebuffer, texture, depth, width, height};
    }

    _shadowMap (width, height) {
        const {gl} = this.backend;
        const texture = this._depth(width, height, true);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
        gl.drawBuffers([gl.NONE]);
        this.backend._bind(UNITS.sceneMap, null);
        return {framebuffer, texture, width, height};
    }

    _depth (width, height, compared) {
        const {gl} = this.backend;
        const texture = gl.createTexture();
        this.backend._bind(UNITS.sceneMap, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, width, height);
        this._smooth(compared ? gl.LINEAR : gl.NEAREST);
        if (compared) gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        return texture;
    }

    _table (width, height) {
        const {gl} = this.backend;
        const texture = gl.createTexture();
        this.backend._bind(UNITS.sceneMap, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, width, height);
        this._smooth(gl.NEAREST);
        return texture;
    }

    _smooth (mode) {
        const {gl} = this.backend;
        for (const [key, value] of [
            [gl.TEXTURE_MIN_FILTER, mode], [gl.TEXTURE_MAG_FILTER, mode], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]
        ]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    }

    _makeSolid () {
        const {gl} = this.backend;
        const item = {array: gl.createVertexArray(), buffer: gl.createBuffer()};
        gl.bindVertexArray(item.array);
        gl.bindBuffer(gl.ARRAY_BUFFER, item.buffer);
        for (const [at, size, offset] of [[1, 3, 0], [2, 2, 3], [3, 3, 5], [4, 3, 8], [5, 2, 11]]) {
            gl.enableVertexAttribArray(at);
            gl.vertexAttribPointer(at, size, gl.FLOAT, false, SOLID_WIDTH * 4, offset * 4);
        }
        gl.bindVertexArray(null);
        return item;
    }

    _drop (stage) {
        const {gl} = this.backend;
        for (const target of [stage.scene, stage.mirror, stage.clear, stage.out, stage.soft, stage.spread, stage.sun, stage.lamps]) {
            if (!target) continue;
            gl.deleteFramebuffer(target.framebuffer);
            for (const texture of [target.texture, target.depth]) if (texture) gl.deleteTexture(texture);
            for (const buffer of target.buffers || []) gl.deleteRenderbuffer(buffer);
        }
        stage.order.destroy();
    }
}
