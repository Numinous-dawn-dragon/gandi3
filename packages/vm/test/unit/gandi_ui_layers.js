const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const GandiUI = require('../../src/extensions/gandi_ui');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const fixture = async t => {
    const vm = makeTestVM();
    t.teardown(() => vm.quit());
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    await vm.extensionManager.loadExtensionURL('gandiUI');
    const rt = vm.runtime;
    const ui = rt.gameUI.tree();
    const card = ui.add('button', 'card');
    ui.step(0);
    const call = (op, args = {}, event) => rt.getOpcodeFunction('gandiUI_' + op)({ID: 'card', LAYER: 'fx', ...args}, {
        target: rt.getTargetForStage(), stackFrame: {}, thread: {hatParam: {gandiUI: event}}
    });
    return {rt, ui, card, call};
};

test('叠加动效保留固定首属性、可替换的五组扩展输入和双语菜单顺序', async t => {
    const {rt} = await fixture(t);
    const info = rt._blockInfo.find(category => category.id === 'gandiUI');
    const axes = ['dx', 'dy', 'rotation', 'scale', 'opacity', 'fillPercent'];
    t.equal(info.menuInfo.layerProps.acceptReporters, false);
    t.equal(info.menuInfo.extraLayerProps.acceptReporters, true);
    t.same(info.menuInfo.layerProps.items.map(item => item.value), axes);
    for (const id of ['overlay', 'impulse']) {
        const {xml, info: block} = info.blocks.find(b => b.info?.opcode === id);
        const group = block.expandable[0];
        t.same([group.min, group.start, group.max], [0, 0, 5]);
        t.same(group.defaults.PROP, axes.slice(1));
        t.ok(group.defaults.VALUE.every(v => Number.isFinite(v) && v !== 0));
        t.match(xml, /<field name="KEY">dx<\/field>/);
        t.match(xml, /<field name="(?:EASE|MODE)">spring<\/field>/);
    }
    const labels = lang => GandiUI.prototype.getInfo.call({lang: () => lang});
    const cn = labels('zh');
    const en = labels('en');
    for (const key of ['easing', 'layerActions', 'motionModes', 'layerProps', 'extraLayerProps', 'payload']) {
        const values = book => book.menus[key].items.map(item => item.value);
        t.same(values(cn), values(en));
        t.equal(new Set(values(en)).size, values(en).length);
        t.ok(en.menus[key].items.every(v => v.text && !/[\u4e00-\u9fff]/.test(v.text)));
    }
    for (const key of ['overlay', 'impulse', 'controlLayer', 'layerValue']) {
        const params = book => book.blocks.find(b => b.opcode === key).text.match(/\[\w+\]/g);
        t.same(params(cn), params(en));
    }
});

test('叠加动效积木独立控制各层，收回、暂停和清除不会改写基础值', async t => {
    const {ui, card, call} = await fixture(t);
    const value = KEY => call('layerValue', {KEY});
    call('set', {KEY: 'dx', VALUE: 8});
    call('overlay', {KEY: 'dx', TO: 20, TIME: 0, EASE: 'linear', PROP1: 'dy', VALUE1: -30,
        PROP2: 'scale', VALUE2: 85, PROP3: 'rotation', VALUE3: 8, PROP4: 'opacity', VALUE4: 60,
        PROP5: 'fillPercent', VALUE5: 40});
    t.same(['dx', 'dy', 'rotation', 'scale', 'opacity', 'fillPercent'].map(value), [20, -30, 8, 85, 60, 40]);
    call('overlay', {LAYER: 'other', KEY: 'dx', TO: -7, TIME: 0, EASE: 'linear', PROP1: 'scale', VALUE1: 110});
    t.same([card.pose.dx, card.p.dx], [13, 8]);
    t.ok(Math.abs(card.pose.scale - 93.5) < 1e-9);
    call('overlay', {KEY: 'dx', TO: 60, TIME: 0.4, EASE: 'linear'});
    ui.step(100);
    t.equal(value('dx'), 30);
    call('controlLayer', {ACTION: 'stop'});
    ui.step(500);
    t.equal(value('dx'), 30);
    call('controlLayer', {ACTION: 'resume'});
    ui.step(300);
    t.equal(value('dx'), 60);
    call('controlLayer', {ACTION: 'return'});
    ui.step(60);
    t.ok(value('dx') > 0 && value('dx') < 60);
    ui.step(240);
    t.equal(value('dx'), 0);
    t.equal(value('scale'), 100);
    t.equal(card.pose.dx, -7);
    call('controlLayer', {LAYER: 'other', ACTION: 'release'});
    t.notOk(card.layers);
    t.equal(card.p.dx, 8);
    call('overlay', {KEY: 'x', TO: 20, TIME: 0, EASE: 'linear', PROP1: '__proto__', VALUE1: 10});
    t.notOk(card.layers, '不接受非视觉属性');
    t.equal(call('layerValue', {ID: 'missing', KEY: 'dx'}), 0);
});

test('松手事件的方向速度可直接作为双轴惯性输入，弹回层不抢占滑行层', async t => {
    const {ui, card, call} = await fixture(t);
    const event = {velocityX: 1200, velocityY: -600, localVelocityX: 600, localVelocityY: -300};
    const read = KEY => call('event', {KEY}, event);
    for (const k of Object.keys(event)) t.equal(read(k), event[k]);
    t.equal(call('event', {KEY: 'localVelocityX'}), '');
    call('impulse', {MODE: 'inertia', KEY: 'dx', SPEED: read('localVelocityX'), TIME: 0.3,
        PROP1: 'dy', VALUE1: read('localVelocityY')});
    call('impulse', {LAYER: 'impact', MODE: 'spring', KEY: 'dx', SPEED: 760, TIME: 0.5,
        PROP1: 'rotation', VALUE1: -90});
    ui.step(50);
    t.ok(card.pose.dx > call('layerValue', {KEY: 'dx'}));
    t.ok(card.pose.dy < 0 && card.pose.rotation < 0);
    ui.step(450);
    t.same([card.pose.dx, card.pose.dy, card.pose.rotation], [60, -30, 0]);
    t.same([card.p.dx, card.p.dy], [0, 0]);
    t.equal(card.layers.size, 1);
});
