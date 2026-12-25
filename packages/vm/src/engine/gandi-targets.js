// 只读多莉 Pro 的当前登记。getIDOfTarget 会注入数据，getTargetById 也可能被多莉接管，
// 因此不通过它们查活性，避免删除中的克隆或已改名的旧登记误中另一个对象。
const uid = require('../util/uid');

const owns = (table, key) => table && Object.prototype.hasOwnProperty.call(table, key);
const publicId = target => String(target?.DollyPro?.ID ?? target?.id ?? '');
const kindOf = value => {
    if (typeof value !== 'string') return 'auto';
    if (value.startsWith('id:')) return 'id';
    if (value.startsWith('tag:')) return 'tag';
    if (value.startsWith('name:')) return 'name';
    if (value.startsWith('actors:')) return 'actors';
    return 'auto';
};

const nameToken = key => kindOf(key) === 'auto' && key !== '_myself_' && key !== '_original_' &&
    key !== '_mouse_' && key !== '_all_' && key !== '_any_' ? key : 'name:' + key;

const sceneOf = (rt, self) => self?.sceneId && self.sceneId !== '*' ?
    self.sceneId : rt._sceneCtx?.id || rt.scenes?.currentId || null;
const visible = (target, scene) => !!target && !target.isStage && !target.DollyPro?.isDeleting &&
    (!scene || !target.sceneId || target.sceneId === scene ||
        (target.sceneId === '*' && (!target.sceneSet || target.sceneSet === '*' || target.sceneSet.has(scene))));
const live = (rt, target, scene) => visible(target, scene) && rt._targetLookup().ids.get(target.id) === target;
const tagged = (target, tag) => {
    const groups = target?.DollyPro?.isInGroup;
    return !!(owns(groups, tag) && groups[tag]);
};

// 嵌入环境可能只挂了 DollyPro 字段，未把扩展实例注册到 VM。只记原生 ID，不持有已删除对象。
// 这种环境没有改 ID 的通知，所以每次命中仍复核，不缓存未命中。
const fallbackIds = new WeakMap();
const byId = (rt, key, scene) => {
    const table = rt['ext_witCat.dollyPro']?.IDtoTargets;
    if (owns(table, key)) {
        const target = table[key];
        return live(rt, target, scene) && publicId(target) === key ? target : null;
    }
    const lookup = rt._targetLookup();
    const native = lookup.ids.get(key);
    if (native?.id === key && visible(native, scene)) return native;
    if (table) return null;
    let saved = fallbackIds.get(lookup);
    if (saved) {
        const previous = lookup.ids.get(saved.get(key));
        if (visible(previous, scene) && publicId(previous) === key) return previous;
        saved.delete(key);
    }
    const list = rt._targets;
    // 首次读到未登记的自定义 ID 时一次收集全表，以免每只克隆第一次查询都要单独扫表。
    // 重建时也丢弃已经删除或改名的旧项，连续生成与销毁克隆不会无限积累字符串。
    if (saved) saved.clear();
    let found = null;
    for (let i = 0; i < list.length; i++) {
        const target = list[i];
        if (!target.DollyPro || !live(rt, target, null)) continue;
        if (!saved) fallbackIds.set(lookup, saved = new Map());
        const id = publicId(target);
        saved.set(id, target.id);
        if (id === key && visible(target, scene)) found = target;
    }
    return found;
};

// 名字沿用现有文件夹路径和别名。调用方指定了另一场景时，不能借用前台的同名角色。
const byName = (rt, key, scene) => {
    const lookup = rt._targetLookup();
    let named = lookup.firstNamed(key, scene, '*');
    if (!named) {
        named = (rt._sceneCtx?.id || null) === scene ? rt.getSpriteTargetByName(key) :
            rt.withSceneContext({id: scene}, () => rt.getSpriteTargetByName(key));
    }
    if (!named || !visible(named, scene)) return null;
    if (named.isOriginal !== false) return named;
    const original = named.sprite?.clones?.[0];
    return original?.isOriginal && live(rt, original, scene) ? original : null;
};

const group = (rt, key, scene, many) => {
    const result = many ? [] : null;
    let first = null;
    const dolly = rt['ext_witCat.dollyPro'];
    const groups = dolly?.groupsOfClones;
    // 真实分组按加入顺序保存 ID。仅有目标字段的嵌入环境则按场景里的顺序读取。
    const indexed = groups && dolly.IDtoTargets;
    const list = indexed ? owns(groups, key) && groups[key] : rt._targets;
    if (!Array.isArray(list)) return result;
    for (let i = 0; i < list.length; i++) {
        const target = indexed ? byId(rt, String(list[i]), scene) : list[i];
        if (!tagged(target, key) || !live(rt, target, scene)) continue;
        if (many) result.push(target);
        else if (first && first !== target) return null;
        else first = target;
    }
    return many ? result : first;
};

// 范围查询返回可放进普通变量的快照。原生 ID 可能在导入工程时重用，故还要校验对象实例。
// 只缓存最近一次解析的字符串和数值，碰撞谓词可以反复使用，不阻止删除的克隆被回收。
const queries = new WeakMap();
const queryState = rt => {
    let state = queries.get(rt);
    if (!state) {
        state = {instance: uid(), stamps: new WeakMap(), next: 1, parsed: new Map()};
        queries.set(rt, state);
    }
    return state;
};
const snapshot = (rt, key, scene, many, candidate) => {
    const miss = candidate ? false : many ? [] : null;
    const state = queries.get(rt);
    if (!state) return miss;
    if (state.key !== key) {
        state.key = key;
        state.parsed.clear();
        state.scene = null;
        try {
            const data = JSON.parse(key);
            if (Array.isArray(data) && data[0] === state.instance && Array.isArray(data[2])) {
                state.scene = data[1];
                for (const entry of data[2]) {
                    if (Array.isArray(entry) && typeof entry[0] === 'string' && Number.isInteger(entry[1])) {
                        state.parsed.set(entry[0], entry[1]);
                    }
                }
            }
        } catch (e) {
            // 手填的无效快照视为空选，不回落到同名角色。
        }
    }
    if (state.scene !== scene) return miss;
    if (candidate) return state.stamps.has(candidate) && state.stamps.get(candidate) === state.parsed.get(candidate.id);
    const lookup = rt._targetLookup().ids;
    let result = miss;
    for (const [id, stamp] of state.parsed) {
        const target = lookup.get(id);
        if (!visible(target, scene) || state.stamps.get(target) !== stamp) continue;
        if (many) result.push(target);
        else if (result) return null;
        else result = target;
    }
    return result;
};

const inRadius = (rt, value, self, x, y, radius, asObjects) => {
    x = Number(x);
    y = Number(y);
    radius = Number(radius);
    const empty = asObjects ? [] : 'actors:[]';
    if (![x, y, radius].every(Number.isFinite) || radius < 0) return empty;
    const scene = sceneOf(rt, self);
    const targets = value === '_all_' || value === '_any_' ? rt._targets : resolve(rt, value, self, 'auto', true);
    const selected = [];
    const r2 = radius * radius;
    const state = !asObjects && queryState(rt);
    for (const target of targets) {
        if (!live(rt, target, scene)) continue;
        const dx = target.x - x;
        const dy = target.y - y;
        if (!(dx * dx + dy * dy <= r2)) continue;
        if (asObjects) selected.push(target);
        else {
            if (!state.stamps.has(target)) state.stamps.set(target, state.next++);
            selected.push([target.id, state.stamps.get(target)]);
        }
    }
    if (asObjects || !selected.length) return asObjects ? selected : empty;
    return 'actors:' + JSON.stringify([state.instance, scene, selected]);
};

// 单选、批量和碰撞谓词共用优先级。谓词按名字也匹配该角色的克隆，不需要每次接触都展开分组。
const resolve = (rt, value, self, kind = 'auto', many = false, candidate = null) => {
    const scene = sceneOf(rt, self);
    const miss = candidate ? false : many ? [] : null;
    if (candidate && !live(rt, candidate, scene)) return false;
    let key = String(value ?? '');
    if (kind === 'auto') {
        kind = kindOf(key);
        if (kind !== 'auto') key = key.slice(kind.length + 1);
    }
    if (!key) return miss;
    if (kind === 'actors') return snapshot(rt, key, scene, many, candidate);
    let target = null;
    let name = false;
    if (kind === 'auto' && (key === '_myself_' || key === '_original_')) {
        target = key === '_myself_' || self?.isOriginal ? self : self?.sprite?.clones?.[0];
        if (!live(rt, target, scene)) return miss;
    } else {
        if (kind === 'auto' || kind === 'name') {
            target = byName(rt, key, scene);
            name = !!target;
        }
        if (!target && (kind === 'auto' || kind === 'id')) {
            if (candidate && kind === 'id' && key !== publicId(candidate) && key !== candidate.id) return false;
            target = byId(rt, key, scene);
        }
        if (!target && (kind === 'auto' || kind === 'tag')) {
            return candidate ? tagged(candidate, key) : group(rt, key, scene, many);
        }
        if (!target) return miss;
    }
    if (candidate) return candidate === target || (name && !!target.sprite && candidate.sprite === target.sprite);
    return many ? [target] : target;
};

module.exports = {resolve, publicId, kindOf, nameToken, inRadius, live, sceneOf};
