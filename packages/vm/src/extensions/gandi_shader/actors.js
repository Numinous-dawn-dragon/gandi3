const {live, sceneOf} = require('../../engine/gandi-targets');

const properties = [
    ['objectID', '绘制编号', 'draw ID'],
    ['layer', '绘制层序', 'draw order'],
    ['targetId', '角色 ID', 'sprite ID'],
    ['name', '角色名', 'sprite name'],
    ['tags', '多莉标签', 'Dolly tags'],
    ['x', 'x 坐标', 'x position'], ['y', 'y 坐标', 'y position'],
    ['xy', '位置向量', 'position vector'],
    ['direction', '方向', 'direction'], ['size', '大小', 'size'],
    ['visible', '可见', 'visible'],
    ['costume', '造型编号', 'costume number'], ['costumeName', '造型名', 'costume name'],
    ['dx', '相对我的 x', 'x relative to me'], ['dy', '相对我的 y', 'y relative to me'],
    ['distance', '到我的距离', 'distance to me'],
    ['inFront', '在我前面', 'in front of me'],
    ['overlap', '与我像素重叠', 'pixel overlap with me'],
    ['overlapCount', '与我像素重叠的数量', 'pixel overlap count'],
    ['overlapObjectID', '重叠对象绘制编号', 'overlap draw ID'],
    ['overlapId', '重叠对象角色 ID', 'overlap sprite ID'],
    ['overlapName', '重叠对象名字', 'overlap name'],
    ['overlaps', '全部像素重叠 JSON', 'all pixel overlaps as JSON'],
    ['touching', '与我物理接触', 'physics contact with me'],
    ['contactCount', '与我物理接触的数量', 'physics contact count'],
    ['contactObjectID', '接触对象绘制编号', 'contact draw ID'],
    ['contactId', '接触对象角色 ID', 'contact sprite ID'],
    ['contactName', '接触对象名字', 'contact name'],
    ['contactTags', '接触对象多莉标签', 'contact Dolly tags'],
    ['contactPoint', '接触点向量', 'contact point vector'],
    ['contactNormal', '接触法线向量', 'contact normal vector'],
    ['contacts', '全部物理接触 JSON', 'all physics contacts as JSON']
];

const all = key => key === '_all_' || key === '_any_';
const tags = actor => {
    const table = actor?.DollyPro?.isInGroup;
    return table ? Object.keys(table).filter(tag => table[tag]).sort() : [];
};
const drawID = actor => actor?.tilemapState?.entries[0]?.drawableID ?? actor?.drawableID;
const objectID = actor => {
    const id = drawID(actor);
    return Number.isInteger(id) && id >= 0 ? id + 1 : 0;
};
const order = (rt, actor) => {
    const id = drawID(actor);
    if (id == null || id < 0) return 0;
    return rt.renderer?.getMaterialOrder?.(id) ?? actor.getSpriteLayer?.() ?? 0;
};
const targetsFor = (rt, self, key) => {
    if (!all(key)) return rt.resolveGandiTargets(key, self);
    const scene = sceneOf(rt, self);
    return rt.targets.filter(t => t !== self && live(rt, t, scene));
};
const frontmost = (rt, list) => {
    if (list.length <= 1) return list[0];
    let target;
    let best = -1;
    for (const item of list) {
        const rank = order(rt, item);
        if (!target || rank > best || (rank === best && item.id < target.id)) {
            target = item;
            best = rank;
        }
    }
    return target;
};

// 只在明确查询像素时读取造型碰撞，不读取舞台颜色。宽泛选择优先让渲染器网格缩小范围。
const candidates = (rt, self, key) => {
    const scene = sceneOf(rt, self);
    const matches = t => t && t !== self && !t.dragging && live(rt, t, scene) &&
        (all(key) || rt.matchesGandiTarget(t, key, self));
    const lookup = rt._targetLookup();
    const nearby = rt.renderer.nearbyCloneIndices?.(self.drawableID, {size: lookup.drawables.size, get: id => id});
    if (nearby) {
        const result = [];
        for (const id of nearby) {
            const t = lookup.drawables.get(id);
            if (t && !t.tilemapState && matches(t)) result.push(t);
        }
        // 多图层地图的其它 drawable 不在角色主编号表里。
        for (const t of rt.tilemaps?._attached || []) if (matches(t)) result.push(t);
        return result;
    }
    if (all(key)) return rt.targets.filter(matches);
    const list = rt.resolveGandiTargets(key, self);
    const root = list[0];
    if (list.length === 1 && root.isOriginal && (key === root.sprite.name || rt.gandiTargetKind(key) === 'name')) {
        return root.sprite.clones.filter(matches);
    }
    return list.filter(t => t !== self && !t.dragging);
};

const overlaps = (rt, self, key, prop) => {
    const hits = [];
    if (rt.renderer?.isTouchingDrawables && !self.isStage && self.drawableID != null) {
        const list = candidates(rt, self, key);
        const idsOf = t => t.tilemapState ? t.tilemapState.entries.map(e => e.drawableID) : [t.drawableID];
        if (prop === 'overlap') {
            return Number(list.length > 0 && rt.renderer.isTouchingDrawables(self.drawableID, list.flatMap(idsOf)));
        }
        for (const item of list) {
            if (item.drawableID == null || !rt.renderer.isTouchingDrawables(self.drawableID, idsOf(item))) continue;
            hits.push(item);
        }
    }
    if (prop === 'overlapCount') return hits.length;
    if (prop === 'overlaps') {
        return JSON.stringify(hits.map(t => ({
            targetId: rt.gandiTargetId(t), objectID: objectID(t), layer: order(rt, t), name: t.sprite.name, tags: tags(t)
        })).sort((a, b) => b.layer - a.layer || a.objectID - b.objectID));
    }
    const first = frontmost(rt, hits);
    if (prop === 'overlapId') return rt.gandiTargetId(first);
    if (prop === 'overlapObjectID') return objectID(first);
    if (prop === 'overlapName') return first?.sprite.name || '';
    return 0;
};

// 刚体接触表只在接触对变更时替换。该表生命周期内按身体建一次索引，避免每个角色遍历全世界。
const indices = new WeakMap();
const pairsOf = world => {
    const pairs = world.contacts;
    let index = indices.get(pairs);
    if (!index || index.size !== pairs.size) {
        const linked = new Map();
        const add = (id, other, row) => {
            let neighbors = linked.get(id);
            if (!neighbors) linked.set(id, neighbors = new Map());
            neighbors.set(other, row);
        };
        for (const row of pairs.values()) {
            add(row.event.a, row.event.b, row);
            add(row.event.b, row.event.a, row);
        }
        index = {size: pairs.size, linked};
        indices.set(pairs, index);
    }
    return index.linked;
};

const contactsOf = (rt, self, filter) => {
    const controller = rt.ext_gandiPhysics?.controller;
    const own = controller?.targets?.get(self.id);
    if (!own || own.target !== self || !own.world?.contacts) return [];
    const neighbors = pairsOf(own.world).get(own.id);
    const hits = [];
    const scene = sceneOf(rt, self);
    const add = (id, pair) => {
        const other = controller.objects.get(id);
        if (!other || other.world !== own.world || other === own) return;
        const target = other.target;
        if (target && !live(rt, target, scene)) return;
        const name = target?.sprite?.name ?? other.record?.config?.name ?? '';
        if (!all(filter) && !(target ? rt.matchesGandiTarget(target, filter, self) : name && name === String(filter))) return;
        hits.push({own, id, pair, target, name, layer: order(rt, target)});
    };
    if (neighbors) for (const [id, pair] of neighbors) add(id, pair);
    // 角色控制器的滑动与重叠没有刚体流形，不能拿两人中心连线冒充法线。
    const state = controller.characters?.states?.get(own.id);
    if (state && own.record?.config?.type === 'character') {
        const ids = new Set();
        for (const {other} of state.touching.values()) ids.add(other);
        for (const key of state.overlaps) {
            const at = key.indexOf('|');
            const a = key.slice(0, at);
            ids.add(a === own.id ? key.slice(at + 1) : a);
        }
        for (const id of ids) if (!neighbors?.has(id)) add(id);
    }
    return hits.sort((a, b) => b.layer - a.layer || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
};

const geometry = hit => {
    const pair = hit?.pair;
    if (!pair) return {point: null, normal: null};
    const current = pair.contacts?.values().next().value;
    // event 保存的是开始接触时的位置。持续接触中重新取当前流形，滑动时接触点才会跟着走。
    const event = (current && hit.own.world.eventFor?.(current)) || pair.event;
    if (event.sensor || (!event.nx && !event.ny)) return {point: null, normal: null};
    const sign = event.a === hit.own.id ? 1 : -1;
    return {point: [event.x, event.y], normal: [event.nx * sign, event.ny * sign]};
};

const contactValue = (rt, self, key, prop) => {
    const hits = contactsOf(rt, self, key);
    const hit = hits[0];
    switch (prop) {
    case 'touching': return Number(!!hit);
    case 'contactCount': return hits.length;
    case 'contactObjectID': return objectID(hit?.target);
    case 'contactId': return rt.gandiTargetId(hit?.target);
    case 'contactName': return hit?.name || '';
    case 'contactTags': return JSON.stringify(tags(hit?.target));
    case 'contactPoint': return geometry(hit).point?.join(',') || '0,0';
    case 'contactNormal': return geometry(hit).normal?.join(',') || '0,0';
    case 'contacts':
        return JSON.stringify(hits.map(h => ({
            targetId: rt.gandiTargetId(h.target), objectID: objectID(h.target), layer: h.layer, name: h.name,
            tags: tags(h.target), ...geometry(h)
        })));
    }
    return '';
};

const actorValue = (rt, self, key, prop) => {
    if (prop === 'touching' || String(prop).startsWith('contact')) return contactValue(rt, self, key, prop);
    if (String(prop).startsWith('overlap')) return overlaps(rt, self, key, prop);
    const list = targetsFor(rt, self, key);
    const target = frontmost(rt, list);
    switch (prop) {
    case 'objectID': return objectID(target);
    case 'layer': return order(rt, target);
    case 'targetId': return rt.gandiTargetId(target);
    case 'name': return target?.sprite?.name || '';
    case 'tags': return JSON.stringify(tags(target));
    case 'x': case 'y': case 'direction': case 'size': return target?.[prop] ?? 0;
    case 'xy': return target ? target.x + ',' + target.y : '0,0';
    case 'visible': return Number(!!target?.visible);
    case 'costume': return target ? target.currentCostume + 1 : 0;
    case 'costumeName': return target?.sprite.costumes[target.currentCostume]?.name || '';
    case 'dx': return target && !self.isStage ? target.x - self.x : 0;
    case 'dy': return target && !self.isStage ? target.y - self.y : 0;
    case 'distance': return target && !self.isStage ? Math.hypot(target.x - self.x, target.y - self.y) : 0;
    case 'inFront': return Number(!!target && order(rt, target) > order(rt, self));
    }
    return '';
};

module.exports = {actorValue, properties};
