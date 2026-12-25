// VM 决定可见场景、原件和克隆的身份。FX 不保留查找表，以免克隆销毁或标签变动后错选。
export const explicitTarget = (runtime, value) => (runtime.gandiTargetKind?.(value) ?? 'auto') !== 'auto';

// 用户可以给灯、挂点和发射器起名叫 tag:foo。下拉自动转义这些名字，
// 即便标签为空也不能把发给标签的命令发给同名资源。
export const literalResource = value => typeof value === 'string' && value.startsWith('resource:');
export const resourceValue = (runtime, name) =>
    explicitTarget(runtime, name) || literalResource(name) ? 'resource:' + name : name;
export const resourceName = value => literalResource(value) ? value.slice('resource:'.length) : value;

export const targetId = (runtime, target) => !target || target.isStage ? '' :
    runtime.gandiTargetId?.(target) ?? String(target.id ?? '');

// 单目标操作不能从多成员标签中任意挑选一只。旧宿主只提供角色名查找。
export const singleTarget = (runtime, value, self) => {
    if (value == null || value === '') return null;
    if (runtime.resolveGandiTarget) return runtime.resolveGandiTarget(value, self);
    return runtime.getSpriteTargetByName?.(String(value)) ?? null;
};

export const selectedTargets = (runtime, value, self) => {
    if (value == null || value === '') return [];
    if (runtime.resolveGandiTargets) return runtime.resolveGandiTargets(value, self);
    const target = singleTarget(runtime, value, self);
    return target ? [target] : [];
};

// 保留旧宿主的 filter。新 VM 看到 targetable 后追加可选对象槽，在舞台也显示这些积木。
// 事件在发生对象的线程中执行。普通参数段可与作用对象共存，显式 TARGET 仍由积木自行处理。
export function markActorBlocks (blocks, byOwner) {
    for (const block of blocks) {
        if (!block.opcode || block.blockType === 'hat' || block.arguments?.TARGET) continue;
        if (block.filter?.includes('sprite') || byOwner(block)) block.targetable = true;
    }
}

// 只把可持久化的角色名放进下拉。ID 和标签可以从积木读数传入，避免把临时克隆写进作品。
// name: 用于和挂点、地图层、灯、发射器同一个下拉的情况；物理的纯角色菜单沿用原有裸名。
const reservedNames = new Set(['_all_', '_any_', '_myself_', '_original_', '_mouse_', '_world_', '世界', '任意物体', '任意液体']);
export function appendSprites (runtime, list, label, include) {
    const values = new Set(list.map(item => item.value));
    const targets = runtime.scenes?.editingPanelTargets?.() ?? runtime.targets ?? [];
    for (const target of targets) {
        if (target.isStage || target.isOriginal === false) continue;
        const name = target.getName?.() ?? target.sprite?.name;
        if (!name) continue;
        const escape = runtime.gandiTargetKind && (label || reservedNames.has(name) || explicitTarget(runtime, name));
        const value = escape ? 'name:' + name : name;
        if (values.has(value) || (include && !include(target))) continue;
        list.push({text: label ? label + ' · ' + name : name, value});
        values.add(value);
    }
    return list;
}
