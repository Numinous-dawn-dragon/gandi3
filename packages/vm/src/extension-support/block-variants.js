const BlockType = require('./block-type');
const log = require('../util/log');

// 只合并插口、作用域相同的定义。形状选项是编辑器元数据，不能变成运行参数。
const supported = new Set([BlockType.COMMAND, BlockType.REPORTER, BlockType.BOOLEAN, BlockType.EVENT, BlockType.HAT]);
const tokens = text => text.match(/\[[^\]]+\]/g) || [];
const sameInputs = (text, original) => {
    const a = tokens(text);
    const b = tokens(original);
    const expand = part => part.startsWith('[EXPAND');
    return a.filter(part => part === '[VARIANT]').length === 1 &&
        a.filter(expand).join() === b.filter(expand).join() &&
        a.filter(part => part !== '[VARIANT]').sort().join() === b.sort().join();
};

const prepareVariants = extension => {
    const groups = new Map();
    if (!Array.isArray(extension.blockVariants)) return groups;
    const byOp = new Map(extension.blocks.filter(b => b && b.opcode).map(b => [b.opcode, b]));
    for (const group of extension.blockVariants) {
        const seen = new Set();
        let shape;
        const valid = Array.isArray(group) && group.length >= 2 && group.every(item => {
            const block = item && byOp.get(item.opcode);
            if (!block || groups.has(item.opcode) || seen.has(item.opcode) || block.isDynamic || block.hideFromPalette ||
                !supported.has(block.blockType || BlockType.COMMAND) || typeof item.label !== 'string' || !item.label.trim() ||
                typeof block.text !== 'string' || block.arguments?.VARIANT || tokens(block.text).includes('[VARIANT]') ||
                (item.text !== undefined && (typeof item.text !== 'string' || !sameInputs(item.text, block.text)))) return false;
            seen.add(item.opcode);
            const key = JSON.stringify([block.blockType || BlockType.COMMAND, !!block.isTerminal, block.filter, !!block.gandiEnhanced]);
            if (!shape) shape = key;
            return key === shape;
        });
        if (!valid) {
            log.warn('[blockVariants] ' + extension.id + ' 忽略无效的联动组，保留各自入口：' + [...seen].join(','));
            continue;
        }
        for (const item of group) groups.set(item.opcode, group);
    }
    return groups;
};

module.exports = prepareVariants;
