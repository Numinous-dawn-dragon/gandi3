const BlockType = require('./block-type');
const Cast = require('../util/cast');
const {live, sceneOf, nameToken, publicId} = require('../engine/gandi-targets');
const MESSAGES = {
    'zh-cn': {
        'actors.add': '指定作用对象', 'actors.remove': '收起作用对象',
        'actors.target': '作用对象', 'actors.self': '自己', 'actors.original': '原件',
        'actors.tag': '标签', 'actors.hint': '展开「作用对象」可指定角色，或输入 id:编号、tag:标签。'
    },
    en: {
        'actors.add': 'Choose target', 'actors.remove': 'Hide target',
        'actors.target': 'on', 'actors.self': 'myself', 'actors.original': 'original',
        'actors.tag': 'Tag', 'actors.hint': 'Expand to choose a sprite or enter id:ID or tag:group.'
    }
};

const items = (rt, t) => {
    const options = [[t('self'), '_myself_'], [t('original'), '_original_']];
    const pool = rt.scenes?.editingPanelTargets?.() || rt.targets;
    for (const target of pool) {
        if (!target.isStage && target.isOriginal) {
            const name = target.getName();
            options.push([name, nameToken(name)]);
        }
    }
    // 场景面板只列原件。标签、作者命名的多莉 ID 还要看活着的克隆，避免灌入几千个临时 ID。
    const scene = rt.scenes?.editingId || rt.scenes?.currentId;
    const tags = new Set();
    const ids = new Set();
    const table = rt['ext_witCat.dollyPro']?.IDtoTargets;
    for (const target of rt._targets) {
        const data = target.DollyPro;
        if (!data || !live(rt, target, scene)) continue;
        if (tags.size < 32 && data.isInGroup) {
            for (const tag of Object.keys(data.isInGroup)) {
                if (tag && data.isInGroup[tag]) tags.add(tag);
                if (tags.size >= 32) break;
            }
        }
        const id = publicId(target);
        if (ids.size < 32 && id && id !== target.id && (!table || table[id] === target)) ids.add(id);
        if (tags.size >= 32 && ids.size >= 32) break;
    }
    for (const tag of tags) options.push([t('tag') + ' · ' + tag, 'tag:' + tag]);
    for (const id of ids) options.push(['ID · ' + id, 'id:' + id]);
    return options;
};

// 在 applyExpandable 之前装菜单，展开段才会生成正确的可输入 shadow。不要改扩展缓存的声明。
const prepare = (rt, extension, block) => {
    const existing = block.expandable ? [].concat(block.expandable) : [];
    if (block.isDynamic || block.variadic || block.arguments?.AS1 ||
        existing.some(spec => !spec || [].concat(spec.slot).some(member => member?.name === 'AS')) ||
        typeof block.text !== 'string' ||
        ![BlockType.COMMAND, BlockType.BOOLEAN, BlockType.REPORTER].includes(block.blockType)) return false;
    const format = rt.getFormatMessage(MESSAGES);
    const t = key => format({id: 'actors.' + key, default: MESSAGES['zh-cn']['actors.' + key]});
    if (!extension.menus?.gandiActors) {
        extension.menus = Object.assign({}, extension.menus, {
            gandiActors: {acceptReporters: true, isTypeable: true, items: () => items(rt, t)}
        });
    }
    block.text += ' [EXPAND]';
    if (block.variantText) block.variantText += ' [EXPAND]';
    const selector = {
        label: t('add'),
        min: 0, start: 0, max: 1,
        addTooltip: t('add'), removeTooltip: t('remove'),
        slot: [{text: t('target')}, {name: 'AS', menu: 'gandiActors', defaultValue: '_myself_'}]
    };
    block.expandable = existing.length ? existing.concat(selector) : selector;
    if (!block.tooltip || typeof block.tooltip === 'string') {
        block.tooltip = (block.tooltip ? block.tooltip + '\n' : '') + t('hint');
    }
    if (block.filter?.length === 1 && block.filter[0] === 'sprite') {
        delete block.filter;
        block.actorOnly = true;
    }
    return true;
};

const view = (util, target, owner, frame) => ({
    __proto__: util,
    thread: util.thread,
    sequencer: util.sequencer,
    target,
    get gandiOwner () {
        return owner;
    },
    stackFrame: frame,
    yielded: 0,
    yield () {
        this.yielded = 1;
    },
    yieldTick () {
        this.yielded = 2;
    }
});

const promise = result => result && typeof result.then === 'function';
const anyTrue = results => results.some(value => Cast.toBoolean(value));

// 在参数已经由发起者求值后才换视图。thread、变量和执行栈的主人始终不变。
// 等待命令各有一份私有帧，第一次执行就固定对象和参数。重入只轮询尚未结束的成员。
const wrap = (rt, block, run) => {
    const pending = Symbol('pendingActorCalls');
    const fast = block.func;
    const reporter = block.blockType === BlockType.REPORTER;
    const boolean = block.blockType === BlockType.BOOLEAN;
    const empty = boolean ? false : reporter ? '' : undefined;
    const sync = block.compileSpec?.sync;
    return (args, util) => {
        if (!Object.prototype.hasOwnProperty.call(args, 'AS1')) {
            if (block.actorOnly && util.target?.isStage) return empty;
            return fast(args, util);
        }
        const owner = util.target;
        if (reporter) {
            const target = rt.resolveGandiTarget(args.AS1, owner);
            if (!target) return '';
            const child = view(util, target, owner, sync ? {} : util.stackFrame);
            const result = run(args, child);
            if (child.yielded === 2) util.yieldTick();
            else if (child.yielded) util.yield();
            return result;
        }
        const frame = !sync && util.stackFrame;
        const batch = frame && frame[pending];
        const targets = batch ? batch.targets : rt.resolveGandiTargets(args.AS1, owner);
        const scene = sceneOf(rt, owner);
        const waiting = [];
        const promises = batch ? batch.promises : [];
        const previous = promises.length;
        let success = false;
        let tick = false;
        if (batch) {
            delete frame[pending];
            args = batch.args;
        }
        for (const entry of targets) {
            const target = batch ? entry.target : entry;
            if (!live(rt, target, scene)) continue;
            const child = view(util, target, owner, batch ? entry.frame : {});
            const result = run(args, child);
            if (child.yielded) {
                waiting.push({target, frame: child.stackFrame});
                tick = tick || child.yielded === 2;
            } else if (promise(result)) {
                promises.push(result);
            } else if (boolean && Cast.toBoolean(result)) {
                if (!promises.length) return true;
                success = true;
                break;
            }
        }
        if (waiting.length && !success) {
            // 混合 Promise 与 yield 的命令可能要等几帧才消费 Promise，提前保留拒绝处理。
            for (let i = previous; i < promises.length; i++) Promise.resolve(promises[i]).catch(() => {});
            frame[pending] = {targets: waiting, args: batch ? args : Object.assign({}, args), promises};
            if (tick) util.yieldTick();
            else util.yield();
            return;
        }
        if (promises.length) {
            return Promise.all(promises).then(values => boolean ? !!success || anyTrue(values) : undefined);
        }
        if (boolean) return !!success;
    };
};

module.exports = {prepare, wrap, items};
