/**
 * 图层文件夹：角色按文件夹和排序值自动排次序。「图层管理」扩展靠它，名字和行为都是扩展认得的那套。
 *
 * 没人用就不建（见 legacy 的 layerManager）。开着排序时，次序只由文件夹说了算；画之前排一次，写进世界的次序表。
 */
const GROUP = 'sprite';

/** 要删的克隆体多半在两头，从两头往中间找。 */
const placeOf = (items, item) => {
    for (let low = 0, high = items.length - 1; low <= high; low++, high--) {
        if (items[high] === item) return high;
        if (items[low] === item) return low;
    }
    return -1;
};

export class Folder {
    constructor (manager, name, unique = false) {
        this.manager = manager;
        this.name = name;
        this.items = []; // 可画对象编号，或者子文件夹
        this.parent = null;
        this.index = 0;
        this.messy = false;
        this.nameToSubFolder = unique ? Object.create(null) : null;
    }

    get layerIndex () {
        return this.index;
    }

    set layerIndex (index) {
        if (this.index === index) return;
        this.index = index;
        if (this.parent) this.parent.setOrderDirty(true);
    }

    setOrderDirty (messy) {
        this.messy = messy;
        if (messy) this.manager.dirty = true;
    }

    /** 放进来，原来在别的文件夹里就挪出来。 */
    add (item, deleteEmpty = false) {
        const {manager, nameToSubFolder: names} = this;
        const folder = item instanceof Folder;
        const from = manager.folderOf(item);
        if (item === this || from === this || (folder && names && names[item.name])) return;
        if (from) from.remove(item, deleteEmpty);
        if (folder) {
            item.parent = this;
            if (names) names[item.name] = item;
        } else {
            manager.homes.set(item, this);
        }
        this.items.push(item);
        this.setOrderDirty(true);
    }

    remove (item, deleteEmpty = false) {
        const at = placeOf(this.items, item);
        if (at < 0) return;
        this.items.splice(at, 1);
        if (item instanceof Folder) {
            item.parent = null;
            if (this.nameToSubFolder) delete this.nameToSubFolder[item.name];
        } else {
            this.manager.homes.delete(item);
        }
        this.manager.dirty = true;
        if (deleteEmpty && this.items.length === 0 && this.parent) this.parent.remove(this, true);
    }

    /** 前移、后移、移到最前：只在文件夹里挪，排序值跟着改成新位置两边的中间，以后再排也不会回去。 */
    changeDrawableOrder (item, sign, order, relative = false) {
        this.sort(sign);
        const {items, manager} = this;
        const from = placeOf(items, item);
        if (from < 0 || items.length < 2 || Number.isNaN(Number(order))) return;
        items.splice(from, 1);
        const to = Math.max(0, Math.min(items.length, Math.trunc(relative ? from + order : order)));
        const near = [items[to - 1], items[to]].filter(other => typeof other !== 'undefined').map(other => manager.indexOf(other));
        const index = near.reduce((sum, n) => sum + n, 0) / near.length;
        if (item instanceof Folder) item.index = index;
        else manager.indices.set(item, index);
        items.splice(to, 0, item);
        manager.dirty = true;
    }

    sort (sign, force = false) {
        if (!this.messy && !force) return;
        const {manager} = this;
        this.items.sort((a, b) => sign * (manager.indexOf(a) - manager.indexOf(b)));
        this.messy = false;
    }

    /** 从后到前摊平成一串编号。 */
    flatten (sign, out = []) {
        this.sort(sign);
        for (const item of this.items) {
            if (item instanceof Folder) item.flatten(sign, out);
            else out.push(item);
        }
        return out;
    }
}

export class Folders {
    constructor (stage) {
        this.stage = stage;
        this.homes = new Map(); // 可画对象编号 → 所在的文件夹
        this.indices = new Map(); // 可画对象编号 → 排序值，没写的是 0
        this.order = 1; // 1 是排序值大的在上，-1 反过来
        this.layerSortingEnabled = false;
        this.dirty = true;
        this.rootFolder = new Folder(this, '__ROOT_FOLDER__', true);
        this.defaultFolderDrawableAddTo = this.rootFolder;
        for (const row of stage.world.inOrder()) this.adopt(stage.world.owners[row]);
        // 后台场景里的也收着，回到台上时有地方去
        for (const drawable of stage.drawables) if (drawable) this.adopt(drawable);
    }

    adopt ({id, group}) {
        if (group === GROUP && !this.homes.has(id)) this.defaultFolderDrawableAddTo.add(id);
    }

    drop (id) {
        const home = this.homes.get(id);
        if (home) home.remove(id);
        this.indices.delete(id);
    }

    folderOf (item) {
        return (item instanceof Folder ? item.parent : this.homes.get(item)) || null;
    }

    indexOf (item) {
        return item instanceof Folder ? item.index : this.indices.get(item) || 0;
    }

    setIndex (id, index) {
        if (this.indexOf(id) === index) return;
        this.indices.set(id, index);
        const home = this.homes.get(id);
        if (home) home.setOrderDirty(true);
    }

    get needResort () {
        return this.layerSortingEnabled && this.dirty;
    }

    enableLayerSorting (on) {
        this.layerSortingEnabled = Boolean(on);
        this.dirty = true;
    }

    setSortInAscendingOrder (ascending) {
        const order = ascending ? 1 : -1;
        if (order === this.order) return;
        this.order = order;
        if (this.unshaded && this.unshaded[0] === 0) this.unshaded[1] *= -1;
        else if (this.unshaded && this.unshaded[0] === 2) this.unshaded[1][0] *= -1;
        const walk = folder => {
            folder.setOrderDirty(true);
            folder.items.forEach(item => item instanceof Folder && walk(item));
        };
        walk(this.rootFolder);
    }

    createLayerFolder (name, parent = this.rootFolder) {
        const same = parent.nameToSubFolder && parent.nameToSubFolder[name];
        if (same) return same;
        const folder = new Folder(this, name);
        parent.add(folder);
        return folder;
    }

    /**
     * 从哪里往上不受雷神特效影响。
     * @param {number} type 0 是排序值，1 是可画对象编号，2 是 [排序值, 文件夹]。
     * @param {number|Array} value 分界。
     */
    setMinUnshadedInfo (type, value) {
        this.unshaded = [type, value];
        this.stage.dirty = true;
    }

    /** 不受影响的里面最靠后的那个可画对象，没有是 null。 */
    get firstUnshaded () {
        const {unshaded, order, stage, rootFolder, layerSortingEnabled: sorted} = this;
        if (!unshaded) return null;
        const [type, value] = unshaded;
        if (type === 1) return stage.drawables[value] || null;
        const [limit, folder] = type === 2 ? value : [value, rootFolder];
        if (type === 0 && limit === Infinity * order) return null;
        const past = item => order * (this.indexOf(item) - limit) >= 0;
        const all = stage.world.inOrder().map(row => stage.world.owners[row].id);
        if (!sorted) return folder === rootFolder ? stage.drawables[all.filter(id => this.homes.has(id)).find(past)] || null : null;
        const item = folder.items.find(past);
        if (item !== undefined) return stage.drawables[item instanceof Folder ? item.flatten(order)[0] : item] || null;
        // 都没过分界：从这个文件夹后面开始
        const inside = folder.flatten(order);
        return type === 2 && inside.length > 0 ? stage.drawables[all[all.indexOf(inside[inside.length - 1]) + 1]] || null : null;
    }

    /** 变过就重新排，写进世界。跟着别人走的（地图的其余各层）接在本体后面。 */
    settle () {
        if (!this.needResort) return;
        this.dirty = false;
        const {stage} = this;
        const {world} = stage;
        const rows = [];
        for (const id of this.rootFolder.flatten(this.order)) {
            const drawable = stage.drawables[id];
            if (!drawable || drawable.world !== world || drawable.leader) continue;
            rows.push(drawable.row);
            for (const follower of drawable.followers || []) if (follower.world === world && follower.group === GROUP) rows.push(follower.row);
        }
        if (world.layers.get(GROUP).rearrange(rows)) {
            world.version++;
            stage.dirty = true;
        }
    }
}
