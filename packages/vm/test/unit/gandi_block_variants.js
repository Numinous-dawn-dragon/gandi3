const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');
const ArgumentType = require('../../src/extension-support/argument-type');
const prepareVariants = require('../../src/extension-support/block-variants');

test('下拉联动拒绝不兼容的插口、缺失参数和重复成员，保留原积木', t => {
    const blocks = [
        {opcode: 'start', text: 'start [X] [Y]'},
        {opcode: 'end', text: 'end'},
        {opcode: 'value', blockType: 'reporter', text: 'value'}
    ];
    const choice = (opcode, text) => ({opcode, text, label: opcode});
    const start = choice('start', '[VARIANT] [Y] [X]');
    const end = choice('end');
    const parse = (...group) => prepareVariants({id: 'test', blocks, blockVariants: [group]});
    t.equal(parse(start, end).size, 2);
    t.equal(parse(start, choice('value')).size, 0);
    t.equal(parse(start, start).size, 0);
    t.equal(parse(choice('start', '[VARIANT] [Y]'), end).size, 0);
    t.equal(parse(start, choice('unknown')).size, 0);
    t.equal(blocks[0].text, 'start [X] [Y]');
    t.end();
});

if (typeof global.document === 'undefined') global.document = {hidden: true};

// Count palette entries separately from all registered opcodes, including legacy shapes.
const expected = {
    animation: [24, 4, ['pause resume stop', 'whenEnter whenExit']],
    input: [22, 6, ['enableGroup disableGroup', 'simulate simulateTap']],
    ui: [71, 11, ['set text', 'itemData parentData', 'open openItem']],
    shader: [14, 2, ['attachTile attachCell']],
    tilemap: [56, 11, ['walkTo walkToXY', 'fillTiles paintCircle', 'isTagAt isTagAtCell',
        'setLayer changeLayer fadeLayer tintLayer']],
    scene: [39, 7, ['whenSceneStarts whenSceneStartsWithParams', 'switchTo switchToWithParams',
        'currentScene previousScene entryScene', 'broadcastTo broadcastAll', 'runScene runScenes',
        'pauseScene resumeScene', 'preload preloadScenes', 'unloadScene unloadScenes']]
};

const hatKeys = {
    animation: {whenFinished: ['CLIP'], whenEvent: ['CUE'], whenEnter: ['STATE'], whenExit: ['STATE']},
    input: {whenAction: ['ACTION_ID'], whenDeviceChanged: ['DEVICE']},
    ui: {when: ['REF', 'VALUE']},
    tilemap: {whenTouchTile: ['COL', 'ROW'], whenRegion: ['REGION'], whenMapSwitched: ['MAP_NAME']}
};

// 换行依赖插口名，不能跟着中文文字位置走。动态行按槽名前缀定位，未展开时没有对应插口。
const layouts = {
    animation: {attack: 'DELAY'},
    input: {},
    scene: {switchToWithParams: 'KEY*'},
    shader: {attach: 'KEY*', attachPart: 'SOURCE KEY*', attachTile: 'SOURCE KEY*', attachCell: 'SOURCE KEY*'},
    tilemap: {fillTiles: 'COL COL2', paintCircle: 'RADIUS', setTileTransform: 'SCOPE TO*'},
    ui: {animate: 'TIME PROP*', animateWait: 'TIME PROP*', impulse: 'KEY PROP*', overlay: 'KEY TIME PROP*', ripple: 'COLOR', draw: 'X COLOR'}
};
const checkLayout = (t, blocks, choices, english) => {
    const actual = {};
    for (const b of blocks) {
        if (!b.layout) continue;
        const {summary, rows} = b.layout;
        t.equal(/[\u4e00-\u9fff]/.test(summary), !english, b.opcode);
        if (!rows) continue; // 只写摘要，不分行
        const text = choices.get(b.opcode)?.find(item => item.opcode === b.opcode).text || b.text;
        let last = -1;
        actual[b.opcode] = rows.map(({before, repeat, label}) => {
            if (label) t.equal(/[\u4e00-\u9fff]/.test(label), !english);
            if (repeat) t.ok(b.expandable.slot.some(member => member.name === before), before);
            else t.ok(Object.hasOwn(b.arguments, before), before);
            const index = text.indexOf(repeat ? '[EXPAND]' : `[${before}]`);
            t.ok(index > last, b.opcode + ' ' + before);
            last = index;
            return before + (repeat ? '*' : '');
        }).join(' ');
    }
    return actual;
};

for (const [key, [count, folds, groups]] of Object.entries(expected)) {
    test(`${key}: both languages keep parameter sockets, event data and palette groups`, t => {
        const vm = makeTestVM();
        const runtime = vm.runtime;
        const Ext = require('../../src/extensions/gandi_' + key);
        runtime.getFormatMessage = messages => msg => messages.en[msg.id] || msg.default;
        const ext = new Ext(runtime);
        const en = ext.getInfo();
        ext.lang = ext.language = ext.formatMessage = msg => msg.default;
        const zh = ext.getInfo();
        t.not(en.name, zh.name);
        for (const info of [en, zh]) {
            t.same(info.blockVariants.map(group => group.map(opt => opt.opcode).join(' ')), groups);
            const byOp = prepareVariants(info);
            const blocks = info.blocks.filter(b => b.opcode);
            t.same(checkLayout(t, blocks, byOp, info === en), layouts[key], '行首和重复参数');
            const headings = info.blocks.filter(b => typeof b === 'string');
            t.equal(headings.length, folds);
            t.ok(headings.every(s => s.startsWith('---') && s.endsWith('|fold-closed')));
            t.equal(byOp.size, info.blockVariants.flat().length, 'all variants validated including [EXPAND]');
            const visible = blocks.filter(b => !b.hideFromPalette &&
                (!byOp.has(b.opcode) || byOp.get(b.opcode)[0].opcode === b.opcode));
            t.equal(visible.length, count);
            for (const [op, keys] of Object.entries(hatKeys[key] || {})) {
                const block = blocks.find(b => b.opcode === op);
                t.same(Object.keys(block.arguments).filter(k =>
                    block.arguments[k].type === ArgumentType.CCW_HAT_PARAMETER), keys);
                t.ok(keys.every(k => block.text.includes('[' + k + ']')));
            }
        }
        const labels = info => info.blockVariants.flat().map(item => item.label);
        t.ok(labels(zh).every((label, i) => label !== labels(en)[i]), 'variant labels localized');
        vm.quit();
        t.end();
    });
}

test('animation hats keep each event isolated and ignore unrelated names', t => {
    const vm = makeTestVM();
    const Ext = require('../../src/extensions/gandi_animation');
    const ext = new Ext(vm.runtime);
    for (const [op, value, key] of [
        ['whenFinished', 'clip', 'CLIP'], ['whenEvent', 'event', 'CUE'],
        ['whenEnter', 'enter', 'STATE'], ['whenExit', 'exit', 'STATE']
    ]) {
        const data = {animation: {[value]: 'run'}};
        const util = {thread: {hatParam: data}};
        t.notOk(ext[op]({NAME: 'walk', EVENT: 'walk'}, util));
        t.equal(util.thread.hatParam, data);
        t.ok(ext[op]({NAME: 'run', EVENT: 'run'}, util));
        t.equal(util.thread.hatParam[key], 'run');
        t.equal(data[key], undefined);
    }
    vm.quit();
    t.end();
});

test('snapshot only the matching input action, preserving concurrent hats and alias filtering', t => {
    const Ext = require('../../src/extensions/gandi_input');
    const ext = new Ext({getFormatMessage: () => msg => msg.default, input: {refId: id => id, device: 'touch'}});
    const payload = {gandiInput: [
        {event: 'press', action: 'move', alias: true},
        {event: 'press', action: 'jump'},
        {event: 'press', action: 'dash'}
    ]};
    const a = {thread: {hatParam: payload}};
    const b = {thread: {hatParam: payload}};
    t.ok(ext.whenAction({ACTION: '_any_', EVENT: 'press'}, a));
    t.ok(ext.whenAction({ACTION: 'dash', EVENT: 'press'}, b));
    t.equal(a.thread.hatParam.ACTION_ID, 'jump');
    t.equal(b.thread.hatParam.ACTION_ID, 'dash');
    t.equal(payload.ACTION_ID, undefined);
    t.notOk(ext.whenAction({ACTION: 'jump', EVENT: 'release'}, b));
    t.ok(ext.whenDeviceChanged({}, b));
    t.equal(b.thread.hatParam.DEVICE, 'touch');
    t.end();
});
