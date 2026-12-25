// 着色器纹理只从本作品的造型与图像文件取得二进制，不接受 URL、渲染器纹理 ID 或外部路径。
const formats = {svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp'};
const formatOf = file => String(file?.dataFormat || file?.asset?.dataFormat || '').toLowerCase();
const isImage = file => Object.prototype.hasOwnProperty.call(formats, formatOf(file));
const costumes = owner => owner?.sprite?.costumes || [];
const byName = (owner, name) => costumes(owner).find(c => c.name === name);
const pack = s => String(s).replace(/%/g, '%25').replace(/\//g, '%2F');
const unpack = s => s.replace(/%2f/ig, '/').replace(/%25/g, '%');

const textureChoices = (rt, owner) => {
    const list = costumes(owner).map(c => ({text: c.name, value: 'costume:' + c.name}));
    const seen = new Set(list.map(item => item.value));
    const add = (text, value) => {
        if (!seen.has(value)) list.push({text, value});
        seen.add(value);
    };
    for (const target of rt.scenes?.editingPanelTargets?.() || rt.targets || []) {
        if (target === owner || target.isStage || target.isOriginal === false) continue;
        const name = target.getName();
        for (const c of costumes(target)) add(name + ' / ' + c.name, 'sprite:' + pack(name) + '/' + c.name);
    }
    for (const file of rt.gandi?.assets || []) {
        if (!isImage(file)) continue;
        const path = rt.gandi.pathOf(file);
        add(path, 'asset:' + path);
    }
    for (const item of rt.library?.list?.('image') || []) {
        if (isImage(item)) add('▧ ' + (item.folder ? item.folder + '/' : '') + item.name, 'library:' + item.id);
    }
    return list;
};

const resolveTexture = (rt, owner, input) => {
    const value = String(input ?? '').trim();
    if (!value) return null;
    let found;
    if (value.startsWith('costume:')) found = byName(owner, value.slice(8));
    else if (value.startsWith('asset:')) found = rt.gandi?.findAssetByPath?.(value.slice(6));
    else if (value.startsWith('library:')) {
        const id = value.slice(8);
        const item = rt.library?.get?.(id);
        if (item?.type === 'image') found = {dataFormat: item.dataFormat, asset: rt.library.assetOf(id)};
    }
    else {
        const qualified = value.startsWith('sprite:');
        const path = qualified ? value.slice(7) : value;
        if (!qualified) found = byName(owner, path);
        const slash = path.indexOf('/');
        if (!found && slash > 0) {
            const who = qualified ? unpack(path.slice(0, slash)) : path.slice(0, slash);
            const target = rt.resolveGandiTarget ? rt.resolveGandiTarget('name:' + who, owner) : rt.getSpriteTargetByName?.(who);
            found = byName(target, path.slice(slash + 1));
        }
        if (!found && !qualified) found = rt.gandi?.findAssetByPath?.(path);
    }
    if (!found) throw Error('找不到纹理 ' + value);
    if (!isImage(found)) throw Error('纹理只支持 PNG、JPEG、WebP 或 SVG 图片');
    const bytes = found.asset?.data ?? found.asset;
    if (!(ArrayBuffer.isView(bytes) || bytes instanceof ArrayBuffer || (formatOf(found) === 'svg' && typeof bytes === 'string'))) {
        throw Error('纹理缺少图像数据 ' + value);
    }
    if ((bytes.byteLength || bytes.length) > 16 * 1024 * 1024) throw Error('纹理文件不能超过 16 MB');
    return found;
};

// 所有实例按底层资源对象共享一次解码。最后一个使用者离开时，通知舞台及 UI 两个 GL 上下文释放各自的副本。
class TexturePool {
    constructor (runtime) {
        this.rt = runtime;
        this.entries = new Map();
        this.bindings = new Map();
        this.pixels = 0;
        this.tick = 0;
    }

    redraw (m) {
        if (m.ui) m.ui.dirty = true;
        if (this.rt.renderer) this.rt.renderer.dirty = true;
        this.rt.requestRedraw?.();
    }

    acquire (file) {
        if (!file) return null;
        const key = file.asset;
        let entry = this.entries.get(key);
        if (entry) return entry;
        if (this.entries.size >= 64) throw Error('同一作品最多同时使用 64 张着色器纹理');
        entry = {image: null, users: new Set(), releases: new Set(), pixels: 0, key};
        this.entries.set(key, entry);
        const finish = (image, error) => {
            if (this.entries.get(key) !== entry) {
                image?.close?.();
                return;
            }
            const width = image?.naturalWidth || image?.width;
            const height = image?.naturalHeight || image?.height;
            const pixels = width * height;
            if (!error && (!pixels || width > 2048 || height > 2048)) error = '纹理长宽不能超过 2048 像素';
            if (!error && this.pixels + pixels > 16 * 1024 * 1024) error = '着色器纹理像素总量超过 16 MP';
            if (error) {
                entry.error = error;
                image?.close?.();
            } else {
                entry.image = image;
                entry.pixels = pixels;
                this.pixels += pixels;
            }
            for (const slot of entry.users) {
                if (error) slot.m.onError?.(slot.name + ' · ' + error);
                this.redraw(slot.m);
            }
        };
        try {
            const blob = new Blob([key.data ?? key], {type: formats[formatOf(file)]});
            if (typeof Image === 'function') {
                const image = new Image();
                const url = URL.createObjectURL(blob);
                entry.cancel = () => {
                    image.onload = image.onerror = null;
                    URL.revokeObjectURL(url);
                    entry.cancel = null;
                };
                image.onload = image.onerror = () => {
                    if (!entry.cancel) return;
                    entry.cancel();
                    finish(image, image.naturalWidth ? '' : '无法解码纹理');
                };
                image.src = url;
            } else {
                createImageBitmap(blob, {premultiplyAlpha: 'none'}).then(image => finish(image), () => finish(null, '无法解码纹理'));
            }
        } catch (e) {
            entry.cancel?.();
            this.entries.delete(key);
            throw Error('当前环境无法解码纹理');
        }
        return entry;
    }

    release (slot) {
        const entry = slot.entry;
        if (!entry || !entry.users.delete(slot) || entry.users.size) return;
        this.entries.delete(entry.key);
        entry.cancel?.();
        entry.image?.close?.();
        this.pixels -= entry.pixels;
        for (const release of entry.releases) release();
        entry.releases.clear();
        entry.image = null;
    }

    slot (m, owner, key, name, file = resolveTexture(this.rt, owner, name)) {
        const slot = {m, owner, key, name, file, entry: this.acquire(file)};
        slot.entry?.users.add(slot);
        return slot;
    }

    attach (m, owner, source = m.source, values = m.values) {
        // 克隆浅拷贝了原件字段。只释放本实例真正持有的引用，失败时原效果一个参数也不改。
        let slots;
        let map;
        try {
            for (const p of source.params) {
                if (p.type !== 'sampler2D') continue;
                const slot = this.slot(m, owner, p.key, values[p.key]);
                (slots || (slots = new Map())).set(p.key, slot);
                if (!map) map = Object.create(null);
                map[p.key] = slot.entry;
            }
        } catch (e) {
            if (slots) for (const slot of slots.values()) this.release(slot);
            throw e;
        }
        this.detach(m);
        if (slots) {
            m.texturePool = this;
            m.textures = map;
            this.bindings.set(m, slots);
        }
    }

    set (m, param, input, file) {
        this.commit(this.slot(m, m.owner, param.key, String(input ?? '').trim(), file));
    }

    // 共享纹理先为每位持有者独立解析，全部成功后才替换各实例的引用。
    commit (next) {
        const {m, key, name} = next;
        const slots = this.bindings.get(m);
        this.release(slots.get(key));
        slots.set(key, next);
        m.values[key] = name;
        m.textures[key] = next.entry;
        this.redraw(m);
    }

    // 每八步检查一次编辑中的图像替换。没有纹理的着色器不付出遍历开销。
    step () {
        if (!this.bindings.size || ++this.tick % 8) return;
        // 上千个克隆可能共用同一造型或库条目。每种引用本轮最多查一次，不为每只克隆遍历资源库。
        const checked = new Map();
        for (const slots of this.bindings.values()) for (const slot of slots.values()) {
            if (!slot.file) continue;
            try {
                const shared = slot.name.startsWith('asset:') || slot.name.startsWith('library:');
                const scope = shared ? this : slot.owner.sprite || slot.owner;
                let files = checked.get(scope);
                if (!files) checked.set(scope, files = new Map());
                let file = files.get(slot.name);
                if (!file) {
                    file = resolveTexture(this.rt, slot.owner, slot.name);
                    files.set(slot.name, file);
                }
                if (file.asset !== slot.entry.key) this.set(slot.m, slot, slot.name, file);
                slot.problem = null;
            } catch (e) {
                if (slot.problem !== e.message) slot.m.onError?.(e.message);
                slot.problem = e.message;
            }
        }
    }

    detach (m) {
        const slots = this.bindings.get(m);
        if (slots) for (const slot of slots.values()) this.release(slot);
        this.bindings.delete(m);
        m.texturePool = null;
        m.textures = null;
    }

    clear () {
        for (const m of this.bindings.keys()) this.detach(m);
    }
}

module.exports = {TexturePool, textureChoices, resolveTexture};
