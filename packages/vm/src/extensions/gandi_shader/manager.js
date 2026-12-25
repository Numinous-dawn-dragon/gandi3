const {load, number, parseValue} = require('./source');
const {sceneClockOf} = require('../../engine/animation/scene-clock');
const {kindOf} = require('../../engine/gandi-targets');
const {TexturePool, resolveTexture} = require('./textures');
const {sample} = require('./live');

const paramOf = (shader, prop) => {
    const key = String(prop).trim();
    const param = shader.source.params.find(p => p.key === key || p.label === key || 'p_' + p.key === key);
    if (!param) throw Error('没有参数 ' + key);
    return param;
};

const copyValue = value => Array.isArray(value) ? value.slice() : value;
const equals = (a, b) => a === b || (Array.isArray(a) && Array.isArray(b) &&
    a.length === b.length && a.every((v, i) => v === b[i]));

const write = (shader, param, value) => {
    const result = parseValue(param, value);
    const old = shader.values[param.key];
    if (equals(result, old)) return false;
    if (param.type === 'sampler2D' && shader.texturePool) shader.texturePool.set(shader, param, result);
    else shader.values[param.key] = result;
    return true;
};

const put = (shader, prop, value) => {
    const param = paramOf(shader, prop);
    // 先验证和加载。新输入无效时旧值、渐变和跟随照常使用。
    write(shader, param, value);
    // 即使赋值恰好等于初值，也要保留作者单独设置的意图。
    shader.origins?.set(param.key, 'instance');
    const track = shader.tracks.get(param.key);
    if (track) {
        track.done = true;
        shader.tracks.delete(param.key);
    }
};

const inherited = (resource, param) => {
    const shared = resource?.shared.get(param.key);
    return shared?.type === param.type ? shared.value : param.initial;
};

const defaults = (source, resource) => {
    const values = Object.create(null);
    for (const p of source.params) values[p.key] = copyValue(inherited(resource, p));
    return values;
};

const reconcile = (resource, source) => {
    if (resource.assetId === source.assetId) return;
    for (const [key, shared] of resource.shared) {
        if (!source.params.some(p => p.key === key && p.type === shared.type)) resource.shared.delete(key);
    }
    resource.assetId = source.assetId;
};

const dispose = shader => {
    shader.bucket.delete(shader);
    shader.resource?.members.delete(shader);
    shader.texturePool?.detach(shader);
    shader.bindings?.clear();
    for (const t of shader.tracks.values()) t.done = true;
    shader.tracks.clear();
    if (shader.node) {
        shader.node.materials = shader.node.materials?.filter(m => m !== shader);
        shader.ui.dirty = true;
    }
};

const split = (items, channel, shader) => {
    let layers = items.get(channel);
    if (!layers) items.set(channel, layers = []);
    // ID、多个分组与直接绑定可以落在同一个 drawable 上。只跳过超额的这一项，
    // 同组其它 drawable 仍然生效，前面的效果移除后按顺序自动补位。
    if (layers.length >= 8) {
        if (!shader.overflow) shader.onError('同一目标最多叠加 8 个效果');
        shader.overflow = true;
        return;
    }
    if (shader.textureCount && shader.textureCount + layers.reduce((n, layer) => n + layer.textureCount, 0) > 8) {
        if (!shader.overflow) shader.onError('同一目标最多叠加 8 张纹理');
        shader.overflow = true;
        return;
    }
    layers.push(shader);
};

// 只查询当前地图使用的图块集。store.cellFor 会给地图追加槽，视觉效果不能改写地图。
const selectTiles = (map, store, query) => {
    if (query.kind === '_cell_') {
        const col = number(query.col);
        const row = number(query.row);
        if (!Number.isInteger(col) || !Number.isInteger(row)) throw Error('列和行需要整数');
        return {kind: 'cell', col, row};
    }
    const key = String(query.id).trim();
    if (query.kind === '_tag_') {
        const builtIn = key === '实心' || key === 'solid' ? '_solid_' :
            key === '平台' || key === 'platform' ? '_platform_' : key;
        const tag = store.tagOf(key)?.id || builtIn;
        const mask = store.tagMask(tag);
        if (mask) return {kind: 'tag', tag, mask};
        throw Error('找不到瓦片标签 ' + key);
    }
    if (query.kind !== '_tile_') throw Error('请选择瓦片或瓦片标签');
    let fallback = null;
    for (let slot = 0; slot < map.tilesets.length; slot++) {
        const set = store.getTileset(map.tilesets[slot]);
        const tile = set?.indexOf(key);
        if (!tile) continue;
        const result = {kind: 'tile', slot, tile, tileset: set.id};
        if (set.tiles[tile]?.name === key) return result;
        if (!fallback) fallback = result;
    }
    if (fallback) return fallback;
    throw Error('找不到地图中的瓦片 ' + key);
};

const mapped = target => target?.tilemapState || target?.sprite?.tilemap?.maps?.length;

const validate = (rt, m) => {
    if (m.source.overlay) {
        const subject = m.kind === 'id' ? rt.resolveGandiTarget?.(m.match, m.owner, 'id') : m.actor;
        if (subject?.isStage || mapped(subject) || !['actor', 'id', 'tag', 'actors'].includes(m.kind)) {
            throw Error('overlay 只适用于普通角色、造型或克隆体，地图层可以遮挡角色');
        }
    }
    if (m.source.deform && m.kind !== 'map') throw Error('顶点变形请用于地图层、瓦片或单格');
    if (m.source.material && (m.actor?.isStage || !['actor', 'map', 'id', 'tag', 'actors'].includes(m.kind))) {
        throw Error('material 只适用于角色、造型、地图层、瓦片或单格');
    }
    const err = rt.renderer?.checkGameMaterial?.(m);
    if (err) throw Error(err);
};

// 材质归调用脚本的角色（克隆自己持有一份）。可视对象会随场景重新获得 drawable，不能把当前数值存在 drawable 上。
class Manager {
    constructor (runtime) {
        this.runtime = runtime;
        this.clock = sceneClockOf(runtime);
        this.byOwner = new Map();
        this.resources = new Map();
        this.textures = new TexturePool(runtime);
        this.clear();
        runtime.on('PROJECT_STOP_ALL', () => this.clear());
        runtime.on('RUNTIME_DISPOSED', () => this.clear());
        runtime.on('targetWasCreated', (target, from) => {
            const previous = this.byOwner.get(from);
            if (!previous || target.isOriginal || target.sprite !== from.sprite) return;
            for (const [name, m] of previous) {
                if (m.actor !== from || m.kind !== 'actor') continue;
                const values = Object.create(null);
                for (const p of m.source.params) values[p.key] = copyValue(m.values[p.key]);
                const copy = {...m, actor: target, values, tracks: new Map(), origins: m.origins && new Map(m.origins)};
                if (m.bindings) {
                    copy.bindings = new Map();
                    for (const [key, binding] of m.bindings) copy.bindings.set(key, {...binding});
                }
                try {
                    this.store(target, name, copy);
                } catch (error) {
                    this.errors.set(target, name + ' · ' + error.message);
                }
            }
        });
        runtime.on('targetWasRemoved', target => {
            for (const name of this.byOwner.get(target)?.keys() || []) this.remove(target, name);
            for (const bucket of this.channels.get(target)?.values() || []) {
                for (const m of bucket) this.remove(m.owner, m.name);
            }
            if (target.isStage) this.release(m => m.stage === target);
        });
        runtime.on('SCENE_STATE_UPDATE', () => {
            this.release(m => {
                const id = m.stage?.sceneId;
                return id && id !== '*' && runtime.scenes.get(id)?.state !== 'live';
            });
            this.changed = true;
        });
    }

    clear () {
        for (const items of this.byOwner.values()) for (const m of items.values()) dispose(m);
        this.byOwner.clear();
        this.resources.clear();
        this.textures.clear();
        this.channels = new WeakMap();
        this.errors = new WeakMap();
        this.readErrors = new WeakMap();
        this.failedAttach = new WeakMap();
        this.renderer?.setGameMaterials?.(null);
        this.renderer?.clearUIBackdrops?.();
        this.renderer = null;
        this.changed = false;
        this.order = 0;
    }

    release (test) {
        for (const [owner, items] of this.byOwner) {
            for (const [name, m] of items) if (test(m)) this.remove(owner, name);
        }
    }

    releaseUI (node) {
        for (const m of node.materials || []) this.remove(m.owner, m.name);
    }

    remove (owner, name) {
        if (this.failedAttach.get(owner)?.name === name) {
            this.failedAttach.delete(owner);
            this.readErrors.delete(owner);
        }
        const items = this.byOwner.get(owner);
        const m = items?.get(name);
        if (!m) return;
        dispose(m);
        items.delete(name);
        if (!items.size) this.byOwner.delete(owner);
        this.changed = true;
    }

    get (owner, name) {
        const m = this.byOwner.get(owner)?.get(String(name));
        if (!m) throw Error('还没有名为 ' + name + ' 的效果');
        return m;
    }

    store (owner, name, shader) {
        // 只检查这个目标的同一图层。创建大量克隆时不扫描其余角色。
        const target = shader.trail || shader.node || shader.actor || shader.stage;
        const key = shader.kind + '/' + (shader.layer || '');
        let channels = this.channels.get(target);
        if (!channels) this.channels.set(target, channels = new Map());
        let bucket = channels.get(key);
        if (!bucket) channels.set(key, bucket = new Set());
        let items = this.byOwner.get(owner);
        const old = items?.get(name);
        if (!shader.match && bucket.size >= 8 && !bucket.has(old)) throw Error('同一目标最多叠加 8 个效果');
        this.textures.attach(shader, owner);
        shader.textureCount = shader.source.params.filter(p => p.type === 'sampler2D').length;
        if (!items) this.byOwner.set(owner, items = new Map());
        if (old) dispose(old);
        shader.bucket = bucket;
        bucket.add(shader);
        shader.resource?.members.add(shader);
        shader.name = name;
        shader.owner = owner;
        shader.order = old ? old.order : ++this.order;
        shader.onError = message => this.errors.set(owner, name + ' · ' + message);
        items.set(name, shader);
        if (shader.node) {
            const node = shader.node;
            node.materials = (node.materials || []).concat(shader).sort((a, b) => a.order - b.order);
            shader.ui.dirty = true;
        }
        this.changed = true;
    }

    attach (owner, target, name, source, args, part, query) {
        name = String(name);
        if (!name.trim()) throw Error('效果需要一个名字');
        const rt = this.runtime;
        const stage = rt.getStageForTarget(owner);
        const explicit = kindOf(target);
        const resource = source.file ? this.resourceFor(source) : null;
        const m = {stage, owner, source, resource, origins: resource && new Map(), values: defaults(source, resource),
            tracks: new Map(), enabled: true, time: 0, delta: 0};
        if (target === '_node_') {
            m.kind = 'node';
            m.ui = rt.gameUI?.tree(stage);
            m.node = m.ui?.get(part);
            if (!m.node) throw Error('找不到界面元素 ' + part);
        } else if (target === '_trail_') {
            m.kind = 'trail';
            m.trail = rt.gameTrails?.get(owner, part);
            if (!m.trail) throw Error('找不到双点轨迹 ' + part);
        } else if (target === '_layer_') {
            m.kind = 'map';
            m.actor = rt.tilemaps.targetFor(owner);
            m.map = m.actor && rt.tilemaps.mapOf(m.actor);
            const layer = m.map?.getLayer(String(part));
            if (!layer) throw Error('找不到地图层 ' + part);
            m.layer = layer.id;
            if (query) m.selection = selectTiles(m.map, rt.tilemaps.storeOf(m.actor), query);
        } else if (target === '_dollyID_' || target === '_dollyTag_' || explicit === 'id' || explicit === 'tag' || explicit === 'actors') {
            m.kind = explicit === 'auto' ? (target === '_dollyID_' ? 'id' : 'tag') : explicit;
            m.match = String(explicit === 'auto' ? part : target.slice(explicit.length + 1)).trim();
            if (!m.match) throw Error('请填写多莉 ID 或标签');
        } else if (['_world_', '_ui_', '_final_'].includes(target)) {
            m.kind = target.slice(1, -1);
        } else {
            m.kind = 'actor';
            m.actor = target === '_myself_' || target === '_costume_' ? owner :
                rt.resolveGandiTarget ? rt.resolveGandiTarget(target, owner) : rt.getSpriteTargetByName(String(target));
            if (!m.actor) throw Error('找不到角色 ' + target);
            if (target === '_costume_') m.costume = owner.sprite.costumes[owner.currentCostume];
        }
        for (const a of args) put(m, a.KEY, a.VALUE);
        // 语法错误不可破坏正在显示的旧效果。着色器未接入的运行环境仍可读写参数。
        validate(rt, m);
        this.store(owner, name, m);
        if (resource) reconcile(resource, source);
    }

    resourceFor (source) {
        if (!source.file) throw Error('共享参数需要选择作品里的 GLSL 文件');
        let resource = this.resources.get(source.file);
        if (!resource) {
            resource = {assetId: source.assetId, shared: new Map(), members: new Set()};
            this.resources.set(source.file, resource);
        }
        return resource;
    }

    setShared (owner, source, prop, value) {
        const resource = this.resourceFor(source);
        const param = paramOf({source}, prop);
        const {key, type} = param;
        const result = parseValue(param, value);
        const texture = type === 'sampler2D';
        const pending = [];
        let checkedTexture = false;
        try {
            for (const m of resource.members) {
                if (m.origins.get(key) === 'instance') continue;
                // 热改时某个实例可能因目标不兼容而保留了旧版本。
                if (m.source !== source && !m.source.params.some(p => p.key === key && p.type === type)) continue;
                if (texture) {
                    const image = resolveTexture(this.runtime, m.owner, result);
                    checkedTexture = true;
                    if (m.values[key] === result && m.textures[key]?.key === image?.asset) continue;
                    pending.push(this.textures.slot(m, m.owner, key, result, image));
                } else if (!equals(m.values[key], result)) pending.push(m);
            }
            if (texture && !checkedTexture) resolveTexture(this.runtime, owner, result);
        } catch (e) {
            if (texture) for (const slot of pending) this.textures.release(slot);
            throw e;
        }
        reconcile(resource, source);
        resource.shared.set(key, {type, value: result});
        if (texture) {
            for (const slot of pending) this.textures.commit(slot);
        } else if (pending.length) {
            for (const m of pending) {
                m.values[key] = copyValue(result);
                if (m.ui) m.ui.dirty = true;
            }
            if (this.runtime.renderer) this.runtime.renderer.dirty = true;
            this.runtime.requestRedraw();
        }
    }

    inherit (m, param) {
        if (!m.resource) throw Error('跟随材质需要选择作品里的 GLSL 文件');
        this.set(m, param.key, inherited(m.resource, param));
        m.origins.set(param.key, 'shared');
    }

    freeze (m, param) {
        this.unbind(m, param.key);
        m.origins?.set(param.key, 'instance');
    }

    isBound (m, param) {
        if (m.bindings?.has(param.key)) return true;
        const origin = m.origins?.get(param.key);
        return origin === 'shared' || (!origin && m.resource?.shared.get(param.key)?.type === param.type);
    }

    bind (m, param, binding) {
        const value = sample(this.runtime, m, binding);
        this.set(m, param.key, value);
        if (!m.bindings) m.bindings = new Map();
        m.bindings.set(param.key, binding);
        m.pendingSample = true;
    }

    unbind (m, key) {
        if (!m.bindings) return;
        m.bindings.delete(key);
        if (!m.bindings.size) m.bindings = null;
    }

    sampleBindings (m) {
        let changed = false;
        for (const [key, binding] of m.bindings) {
            try {
                const value = sample(this.runtime, m, binding);
                if (write(m, paramOf(m, key), value)) changed = true;
                if (binding.error && this.errors.get(m.owner) === binding.error) this.errors.delete(m.owner);
                binding.error = null;
            } catch (error) {
                // 临时输入无效时保留最后一个可用值，变量或发起者被删除则停止采样。
                const message = m.name + ' · ' + key + ' · ' + error.message;
                if (binding.error !== message) this.errors.set(m.owner, message);
                binding.error = message;
                if (error.sourceRemoved) this.unbind(m, key);
            }
        }
        return changed;
    }

    set (m, prop, value, seconds = 0) {
        const param = paramOf(m, prop);
        const from = m.values[param.key];
        const duration = number(seconds);
        put(m, prop, value);
        this.unbind(m, param.key);
        if (m.ui) m.ui.dirty = true;
        if (duration > 0 && param.type !== 'bool' && param.type !== 'sampler2D') {
            const track = {duration, from, to: m.values[param.key], elapsed: 0, done: false};
            m.values[param.key] = from;
            m.tracks.set(param.key, track);
            return track;
        }
        if (this.runtime.renderer) this.runtime.renderer.dirty = true;
        this.runtime.requestRedraw();
    }

    reload (m) {
        const rt = this.runtime;
        const file = rt.gandi?.findAssetByPath?.(m.source.file);
        if (!file || file.assetId === (m.seen ?? m.source.assetId)) return;
        m.seen = file.assetId;
        try {
            const source = load(rt, m.source.file);
            validate(rt, {...m, source});
            const values = defaults(source, m.resource);
            const origins = new Map();
            for (const p of source.params) {
                const origin = m.origins.get(p.key);
                if (!origin || !m.source.params.some(q => p.key === q.key && q.type === p.type)) continue;
                origins.set(p.key, origin);
                if (origin === 'instance') values[p.key] = m.values[p.key];
            }
            this.textures.attach(m, m.owner, source, values);
            m.textureCount = source.params.filter(p => p.type === 'sampler2D').length;
            reconcile(m.resource, source);
            if (m.bindings) {
                for (const key of m.bindings.keys()) if (!origins.has(key)) this.unbind(m, key);
            }
            for (const [key, track] of m.tracks) {
                if (origins.has(key)) continue;
                track.done = true;
                m.tracks.delete(key);
            }
            m.origins = origins;
            m.source = source;
            m.values = values;
            this.errors.delete(m.owner);
            this.readErrors.delete(m.owner);
            if (m.ui) m.ui.dirty = true;
            this.changed = true;
        } catch (error) {
            m.onError(error.message);
        }
    }

    step () {
        if (!this.byOwner.size && !this.changed) return;
        const rt = this.runtime;
        const stage = rt.getForegroundStage();
        this.textures.step();
        let redraw = false;
        for (const items of this.byOwner.values()) {
            for (const m of items.values()) {
                if (m.map) {
                    const sel = m.selection;
                    if (sel?.kind === 'tag') sel.mask = rt.tilemaps.storeOf(m.actor)?.tagMask(sel.tag) || 0;
                    if (rt.tilemaps.mapOf(m.actor) !== m.map || !m.map.getLayer(m.layer) ||
                        (sel?.kind === 'tile' && m.map.tilesets[sel.slot] !== sel.tileset) ||
                        (sel?.kind === 'tag' && !sel.mask)) {
                        this.remove(m.owner, m.name);
                        continue;
                    }
                }
                if (m.source.file) this.reload(m);
                const host = m.owner.sceneId === '*' ? stage : m.stage;
                const delta = rt.paused ? 0 : (m.ui || m.kind === 'ui') && this.clock.realDelta ?
                    this.clock.realDelta(host) : this.clock.delta(host);
                const active = m.stage === stage || m.owner.sceneId === '*';
                const id = m.trail ? m.trail.drawableID : m.actor?.drawableID;
                const mounted = active && m.enabled && !(m.source.overlay && mapped(m.actor)) &&
                    (!m.costume || m.actor.sprite.costumes[m.actor.currentCostume] === m.costume);
                // 多莉分组/ID 可在脚本里改变，没有单独的变更事件。只为动态绑定查询，不缓存已删除的克隆。
                if (m.match && mounted) {
                    const members = rt.resolveGandiTargets(m.match, m.owner, m.kind);
                    const ids = [];
                    for (const member of members) {
                        // 分组中可以同时有普通角色与地图角色。只给普通角色挂前景合成。
                        if (m.source.overlay && mapped(member)) continue;
                        if (member.tilemapState) {
                            for (const entry of member.tilemapState.entries) ids.push(entry.drawableID);
                        } else if (member.drawableID != null) ids.push(member.drawableID);
                    }
                    if (!m.ids || m.ids.length !== ids.length || ids.some((item, i) => item !== m.ids[i])) {
                        m.ids = ids;
                        this.changed = true;
                    }
                }
                const entries = m.actor?.tilemapState?.entries;
                if (m.mounted !== mounted || m.drawable !== id || m.entries !== entries) {
                    this.changed = true;
                    m.mounted = mounted;
                    m.drawable = id;
                    m.entries = entries;
                }
                m.delta = delta;
                m.time += delta;
                // 场景时钟第一步的 delta 为 0，物理和跟随却已经更新位置。
                // 新绑定在首次绘制前再取一次值，后续零步长仍保持暂停画面。
                const initial = m.pendingSample && active && !rt.paused && !rt.scenes?.sceneOf?.(host)?.paused &&
                    this.clock.rate?.(host) !== 0 && !this.clock.remaining?.(host);
                const changed = m.bindings && (delta > 0 || initial) && this.sampleBindings(m);
                m.pendingSample = false;
                const animate = changed || m.tracks.size || m.source.timed;
                for (const [key, track] of m.tracks) {
                    track.elapsed += delta;
                    const k = Math.min(1, track.elapsed / track.duration);
                    const {from, to} = track;
                    m.values[key] = Array.isArray(from) ? from.map((v, i) => v + (to[i] - v) * k) : from + (to - from) * k;
                    if (k === 1) {
                        track.done = true;
                        m.tracks.delete(key);
                    }
                }
                if (mounted && (changed || (animate && delta))) {
                    redraw = true;
                    if (m.ui) m.ui.dirty = true;
                }
            }
        }
        const renderer = rt.renderer;
        if (this.changed || renderer !== this.renderer) {
            if (this.renderer && this.renderer !== renderer) this.renderer.setGameMaterials?.(null);
            this.renderer = renderer;
            this.changed = false;
            const bindings = new Map();
            const list = [];
            for (const items of this.byOwner.values()) for (const m of items.values()) if (m.mounted && !m.node) list.push(m);
            list.sort((a, b) => a.order - b.order);
            for (const m of list) {
                m.overflow = false;
                if (m.match) {
                    for (const id of m.ids) split(bindings, id, m);
                } else if (m.trail) split(bindings, m.drawable, m);
                else if (!m.actor) split(bindings, m.kind, m);
                else if (m.entries) {
                    for (const entry of m.entries) if (!m.layer || entry.layer.id === m.layer) split(bindings, entry.drawableID, m);
                } else if (m.drawable != null && !m.layer) split(bindings, m.drawable, m);
            }
            renderer?.setGameMaterials?.(bindings.size ? bindings : null);
            redraw = true;
        }
        if (redraw) {
            if (renderer) renderer.dirty = true;
            rt.requestRedraw();
        }
    }
}

module.exports = {Manager, paramOf};
