import {getImageResources} from '@gandi-engine/fx-core/src/image-resources.js';
import {usesScreenCoordinates} from '@gandi-engine/fx-core/src/script/coordinates.js';
import {builtinFire, fireAtlasURL} from './fire-appearance.js';
import {atlasOf, emissiveGain, prepareInstances, PRIMITIVES} from './instances.js';
import {lintShader, lookCodeOf, shaderParams} from './shaders.js';
import {LOOK_PARAMS, LOOK_SHELL} from './look-shell.js';
import {quarantineShader, shaderQuarantined} from '@gandi-engine/fx-core/src/shader-check.js';

const RECHECK = 30; // 每隔这么多帧重新认一次图片来源，编辑器里改了造型也能跟上
const NO_REGION = -1;

/**
 * 粒子交给引擎画：每个发射器一团（见 render 的 core/Cloud），挂在自己的可画对象上。
 * 这里只管三件事：几何有变才重新交一次、贴图认领和释放、排在哪个角色前后。
 */
export class CloudRenderer {
    constructor (runtime, registry) {
        this.runtime = runtime;
        this.registry = registry;
        this.renderer = runtime.renderer;
        this.images = getImageResources(runtime);
        this.entries = new Map();
        this.backend = 'gpu';
        this.interceptSupported = true;
        this.fallbackReason = this.error = '';
        this.lost = false;
        this.fusedShaders = new Set();
        this.frameStats = {drawCalls: 0, visible: 0, culled: 0, fill: 0, uploadBytes: 0};
        this.off = this.renderer.beforeDraw(() => this.sync());
    }

    add (simulation) {
        const {renderer} = this;
        const drawableID = renderer.createDrawable('sprite');
        const entry = {simulation, drawableID, revision: -1, data: new Float32Array(0), count: 0, cloud: renderer.createCloud(), look: ''};
        this.entries.set(simulation.config.id, entry);
        simulation.drawableID = drawableID;
        this.configureResources(entry);
        return entry;
    }

    remove (id) {
        const entry = this.entries.get(id);
        if (!entry) return;
        for (const kind of ['image', 'normal']) {
            this.images.release(entry[kind]);
            this.images.release(entry[`${kind}Pending`]);
        }
        this.renderer.destroyDrawable(entry.drawableID, 'sprite');
        this.entries.delete(id);
    }

    /** 每次画之前。 */
    sync () {
        const stats = this.frameStats = {drawCalls: 0, visible: 0, culled: 0, fill: 0, uploadBytes: 0};
        const on = !this.shouldRender || this.shouldRender();
        for (const entry of this.entries.values()) {
            this.configureResources(entry);
            const {hidden, prewarming} = entry.simulation;
            const visible = Boolean(on && !hidden && !prewarming);
            this.renderer.updateDrawableVisible(entry.drawableID, visible);
            if (visible) this._dress(entry, stats);
        }
        this._arrange();
    }

    prepare (entry) {
        prepareInstances(entry);
    }

    _dress (entry, stats) {
        this.prepare(entry);
        const {renderer} = this;
        const {simulation, cloud, count, data} = entry;
        const {appearance, lighting} = simulation.config;
        if (entry.needsUpload) {
            cloud.set(data, count, entry.shaderActive || lookCodeOf(appearance) ? this._extra(entry) : null);
            entry.needsUpload = false;
            stats.uploadBytes += count * 64;
            const [width, height] = renderer.getNativeSize();
            entry.fill = 0;
            for (let i = 0; i < count; i++) entry.fill += Math.abs(data[i * 16 + 2] * data[i * 16 + 3]);
            entry.fill /= width * height;
        }
        renderer.pinDrawable(entry.drawableID, usesScreenCoordinates(simulation));
        const lit = Boolean(renderer.lighting && renderer.lighting.active);
        const fire = builtinFire(appearance);
        const atlas = atlasOf(simulation, appearance);
        const region = this._region(simulation);
        const effect = this._effect(entry, simulation.config, simulation.time);
        const look = {
            image: this.textureFor(entry).image, shape: PRIMITIVES[appearance.primitive] || 0, columns: atlas.columns, rows: atlas.rows,
            blendFrames: Boolean(appearance.frameBlend) && !fire, flip: Boolean(appearance.flipY),
            receive: lit && lighting.receive ? 1 : 0, brightness: lit ? emissiveGain(lighting.glow) : 1, ...region
        };
        const key = JSON.stringify([look, appearance.blend, lighting.glow, lit, effect ? entry.effectSerial : 0]);
        stats.visible += count;
        stats.fill += entry.fill;
        const glows = !lit && lighting.glow > 0 && !effect;
        if (count > 0) stats.drawCalls += glows ? 2 : 1;
        if (key === entry.look) return;
        entry.look = key;
        const parts = [{cloud, look: renderer.cloudLook(entry.drawableID, look), image: look.image, blend: appearance.blend, material: effect && effect.material}];
        if (glows) {
            const gain = Math.min(lighting.glow * 0.18, 0.5) * (fire ? 0.12 : 1);
            parts.push({cloud, image: look.image, blend: 'glow', look: renderer.cloudLook(entry.drawableID, {...look, shape: 0, expand: 2.4, gain})});
        }
        renderer.dressDrawable(entry.drawableID, parts);
    }

    /** 每颗粒子给着色器的那 12 个数。没开自定义着色器、只是用了「扭曲」时没有，给一份空的。 */
    _extra ({extra, count}) {
        if (extra && extra.length >= count * 12) return extra;
        if (!this.blank || this.blank.length < count * 12) this.blank = new Float32Array(count * 12);
        return this.blank;
    }

    /** 作者写的外观。写错了、停用了就是 null，照默认的样子画，原因记在 shaderError。 */
    _effect (entry, config, time) {
        const code = lookCodeOf(config.appearance);
        if (!code) {
            entry.lookCode = '';
            return null;
        }
        if (entry.lookCode !== code) {
            entry.lookCode = code;
            entry.effect = null;
            entry.effectSerial = (entry.effectSerial || 0) + 1;
            entry.revision = -1; // 几何里要补上给着色器的数
            entry.shaderError = null;
            const lint = lintShader(code);
            if (shaderQuarantined(code)) entry.shaderError = [{line: 1, message: '上次用这段着色器时显卡出了问题，已停用'}];
            else if (lint) entry.shaderError = [lint];
            else {
                const effect = this.renderer.createEffect(LOOK_SHELL, LOOK_PARAMS, code);
                const problem = effect.problem();
                if (problem) entry.shaderError = [{line: 1, message: problem}];
                else entry.effect = effect;
            }
        }
        const {effect} = entry;
        if (!effect || this.fusedShaders.has(code)) return null;
        if (effect.error) {
            quarantineShader(code);
            entry.shaderError = [{line: 1, message: effect.error}];
            entry.effect = null;
            entry.effectSerial++;
            return null;
        }
        const values = shaderParams(config);
        effect.set({
            time: time % 3600, distort: config.appearance.distort ?? 16, hasTexture: this.textureFor(entry).image ? 1 : 0,
            params0: [...values.subarray(0, 4)], params1: [...values.subarray(4, 8)],
            params2: [...values.subarray(8, 12)], params3: [...values.subarray(12, 16)]
        });
        return effect;
    }

    _region (simulation) {
        if (!simulation.config.region?.render) return {};
        const region = this.registry.getCapability('particles')?.regions.forSource(simulation);
        if (!region?.ready || !region.source?.image) return {region: NO_REGION};
        return {region: region.source.image, threshold: region.threshold, matrix: region.matrix};
    }

    /** 排次序。已经在位的不动，所以平常每个发射器只比两个数。 */
    _arrange () {
        if (this.entries.size === 0) return;
        const {renderer} = this;
        const targets = this.runtime.targets || [];
        const back = [];
        const front = [];
        const overlay = [];
        const around = new Map();
        for (const {simulation, drawableID} of this.entries.values()) {
            const {mode, targetId, targetName} = simulation.config.order;
            const beside = mode === 'before' || mode === 'after';
            const target = beside && targets.find(t => (targetId ? t.id === targetId : targetName && t.getName?.() === targetName));
            if (target && Number.isInteger(target.drawableID)) {
                const spots = around.get(target.drawableID) || around.set(target.drawableID, {before: [], after: []}).get(target.drawableID);
                spots[mode].push(drawableID);
            } else (mode === 'back' ? back : mode === 'overlay' ? overlay : front).push(drawableID);
        }
        renderer.arrangeAround('sprite', {back, front: [...front, ...overlay], around});
    }

    configureResources (entry) {
        const {simulation} = entry;
        const {appearance, binding} = simulation.config;
        const target = simulation.boundTarget || this.runtime.targets?.find(t => t.id === binding?.targetId);
        const source = builtinFire(appearance) ? fireAtlasURL() : (simulation.sheet?.url || appearance.source);
        const costume = target?.getCostumes?.()?.[target.currentCostume];
        const memo = `${source}|${appearance.normalSource}|${target?.id || ''}|${target?.currentCostume ?? ''}|${costume?.assetId || ''}`;
        const waiting = entry.imageBudgetBlocked || entry.normalBudgetBlocked;
        if (!waiting && entry.memo === memo && (entry.memoAge = (entry.memoAge || 0) + 1) < RECHECK) return;
        entry.memo = memo;
        entry.memoAge = 0;
        this._claim(entry, 'image', source, target);
        this._claim(entry, 'normal', appearance.normalSource, target);
        // 镜头斜着看时：从谁身上冒出来的就跟着谁站着，没有主人的铺在地上
        const {renderer} = this;
        if (renderer.setDrawablePosture) renderer.setDrawablePosture(entry.drawableID, Number.isInteger(target?.drawableID) ? {of: target.drawableID, shadow: false} : {lie: true});
    }

    /** 换贴图：新的到手才放旧的，中间不闪。 */
    _claim (entry, kind, source, target) {
        let key = '';
        try {
            key = source ? this.images.describe(source, target).key : '';
        } catch (error) {
            entry.resourceError = error.message;
            return;
        }
        const blocked = entry[`${kind}BudgetBlocked`];
        const limit = this.registry.getCapability('particles')?.state.quality?.textureMiB ?? 256;
        const stillFull = !blocked || (limit <= blocked.maximumMiB && this.images.memory().gpuBytes >= blocked.usedBytes);
        if (entry[`${kind}Key`] === key && stillFull) return;
        entry[`${kind}Key`] = key;
        entry[`${kind}BudgetBlocked`] = null;
        this.images.release(entry[`${kind}Pending`]);
        entry[`${kind}Pending`] = null;
        if (!source) {
            this.images.release(entry[kind]);
            entry[kind] = null;
            return;
        }
        let resource;
        try {
            resource = this.images.acquire(source, target);
        } catch (error) {
            entry.resourceError = error.message;
            return;
        }
        entry[`${kind}Pending`] = resource;
        resource.promise.then(result => {
            if (this.entries.get(entry.simulation.config.id) !== entry || entry[`${kind}Pending`] !== resource) return;
            entry[`${kind}Pending`] = null;
            if (result.ok) {
                this.images.release(entry[kind]);
                entry[kind] = resource;
                entry.resourceError = '';
                entry.simulation.revision++;
            } else {
                this.images.release(resource);
                entry.resourceError = result.error;
                if (result.reason === 'texture-budget') entry[`${kind}BudgetBlocked`] = result;
            }
            this.runtime.requestRedraw?.();
            this.renderer.dirty = true;
        });
    }

    textureFor (entry) {
        const {videoTargetId, videoTargetName} = entry.simulation.config.appearance;
        if (videoTargetId || videoTargetName) {
            const target = this.runtime.targets?.find(t => t.id === videoTargetId || (!videoTargetId && t.getName?.() === videoTargetName));
            const drawable = target && this.renderer._allDrawables[target.drawableID];
            if (drawable?.skin) return {image: this.renderer.imageOf(drawable.skin.id), revision: 0};
        }
        const {image} = entry;
        return {
            image: image?.ready ? this.renderer.imageOf(image.skinId) : 0, revision: image?.id || 0, pixels: image?.pixels,
            key: image, width: image?.width, height: image?.height
        };
    }

    /** 灯取粒子的平均颜色。 */
    sourceSampler (entry) {
        if (builtinFire(entry.simulation.config.appearance)) return null;
        const source = this.textureFor(entry);
        return source.pixels ? frame => this._meanColor(entry, frame, source) : null;
    }

    _meanColor (entry, frame, source) {
        const {columns, rows} = atlasOf(entry.simulation, entry.simulation.config.appearance);
        const signature = `${source.revision}:${columns}:${rows}`;
        if (entry.meanKey !== signature) {
            entry.meanKey = signature;
            entry.means = new Map();
        }
        if (entry.means.has(frame)) return entry.means.get(frame);
        const {width, height, data} = source.pixels;
        const cell = [width / columns, height / rows];
        const steps = cell.map(size => Math.max(1, Math.min(8, Math.floor(size))));
        const sum = [0, 0, 0, 0];
        for (let y = 0; y < steps[1]; y++) {
            for (let x = 0; x < steps[0]; x++) {
                const px = Math.min(width - 1, Math.floor((frame % columns + (x + 0.5) / steps[0]) * cell[0]));
                const py = Math.min(height - 1, Math.floor((Math.floor(frame / columns) + (y + 0.5) / steps[1]) * cell[1]));
                const at = (py * width + px) * 4;
                const alpha = data[at + 3] / 255;
                for (let k = 0; k < 3; k++) sum[k] += data[at + k] / 255 * alpha;
                sum[3] += alpha;
            }
        }
        const mean = sum[3] > 0 ? [sum[0] / sum[3], sum[1] / sum[3], sum[2] / sum[3], sum[3] / (steps[0] * steps[1])] : [0, 0, 0, 0];
        entry.means.set(frame, mean);
        return mean;
    }

    inspect () {
        const entries = [...this.entries.values()];
        return {
            available: true, backend: this.backend, fallbackReason: '', error: '', interceptSupported: true,
            capabilities: {additive: true, opticalSurfaces: true, ordering: true},
            batches: entries.length, frame: {...this.frameStats}, gpu: null, contextLost: false, graphics: null,
            resources: this.images.inspect(), bufferBytes: entries.reduce((sum, e) => sum + e.data.byteLength, 0),
            resourceErrors: entries.filter(e => e.resourceError).map(e => ({id: e.simulation.config.id, error: e.resourceError})),
            shaderErrors: entries.filter(e => e.shaderError).map(e => ({id: e.simulation.config.id, error: e.shaderError}))
        };
    }

    dispose () {
        this.off();
        for (const id of [...this.entries.keys()]) this.remove(id);
    }
}
