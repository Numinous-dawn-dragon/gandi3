const test = require('tap').test;
const Tree = require('../../src/extensions/gandi_ui/tree');
const {Library} = require('../../src/extensions/gandi_ui/library');
const costumes = require('../../src/extensions/gandi_ui/costumes');

const make = (rows, variables = {}) => {
    const events = [];
    const host = {runtime: {stageWidth: 640, stageHeight: 360,
        startHats: (opcode, fields, target, data) => events.push(data.gandiUI)}, edit: () => {}};
    const ui = new Tree(host, {variables, lookupVariableByNameAndType: () => null}, rows);
    ui.events = events;
    ui.step(0);
    return ui;
};

const definitions = [
    {kind: 'group', name: 'price', id: 'p', unit: 'component'},
    {kind: 'label', name: 'amount', id: 'q', parent: 'price', text: '10'},
    {kind: 'group', name: 'card', id: 'c', unit: 'component'},
    {kind: 'group', name: 'retail', id: 'r', instanceOf: 'price', parent: 'card', patches: {q: {text: '20'}}},
    {kind: 'group', name: 'sale', id: 's', instanceOf: 'price', parent: 'card'}
];

test('嵌套组件按稳定路径隔离覆盖，列表模板也使用相同的定义', t => {
    const ui = make([...definitions, {kind: 'group', name: 'first', id: '1', instanceOf: 'card',
        patches: {'r/q': {text: '99'}}}, {kind: 'group', name: 'second', id: '2', instanceOf: 'card'}]);
    const label = ui.get('first/retail/amount');
    t.equal(label.p.text, '99');
    t.equal(label.partKey, 'r/q');
    t.equal(label.instance, 'first');
    t.equal(ui.get('@design:1/r/q'), label);
    t.equal(ui.get('first/sale/amount').p.text, '10');
    t.equal(ui.get('second/retail/amount').p.text, '20');
    t.equal(ui.library.template(ui, 'card').children[0].children[0].p.text, '20');
    ui.remove(ui.get('first'));
    t.notOk(ui.get('@design:1/r/q'));
    t.equal(ui.nodes.size, 5);
    t.end();
});

test('循环链可读，坏实例完整回滚', t => {
    const rows = [...definitions, {kind: 'group', name: 'loop', parent: 'price', instanceOf: 'card'}];
    const patch = {kind: 'group', name: 'instance', instanceOf: 'price', parent: 'card',
        patches: {p: {slotContent: 'card'}}};
    t.same(new Library([...definitions, patch]).cycle(), ['card', 'instance', 'card']);
    t.same(new Library(rows).cycle(), ['price', 'loop', 'card', 'retail', 'price']);
    const ui = make(rows);
    t.notOk(ui.library.instantiate(ui, 'card', ui.root, 'bad'));
    t.equal(ui.nodes.size, 0);
    t.equal(ui.refs.size, 0);
    t.equal(ui.root.children.length, 0);
    t.end();
});

test('插槽可在造型和组件间替换，失效引用保留原内容，销毁时释放材质', t => {
    const ui = make([...definitions, {kind: 'group', name: 'frame', slotContent: 'price'}]);
    const slot = ui.get('frame');
    const old = slot.slotNode;
    let released;
    ui.host.runtime.gameShaders = {releaseUI: n => { released = n; }};
    old.materials = [{}];
    ui.set(slot, 'slotContent', 'missing');
    ui.step(16);
    t.equal(slot.slotNode, old);
    t.match(slot.slotError, /missing/);
    const badge = {name: 'badge', gandiUI: {version: 1, width: 48, height: 20,
        nodes: [{kind: 'group', name: 'wrapper', id: 'wrap', slotContent: 'badge'}]}};
    slot.owner = {sprite: {costumes: [badge]}};
    ui.set(slot, 'slotContent', 'badge');
    ui.step(16);
    t.equal(released, old);
    t.notOk(ui.get(old.ref));
    t.equal(slot.slotNode.owner, slot.owner);
    t.match(slot.slotNode.children[0].slotError, /循环/);
    t.equal(ui.nodes.size, 3);
    ui.set(slot, 'slotContent', '');
    t.equal(ui.nodes.size, 1);
    t.notOk(slot.slotNode);
    t.end();
});

test('原生造型插槽进入同一棵运行树，绑定原角色的组件，彼此独立', t => {
    const badge = {name: 'badge', gandiUI: {version: 1, width: 30, height: 20,
        nodes: [{kind: 'button', name: 'price', id: 'label'}]}};
    const bag = {name: 'bag', gandiUI: {version: 1, width: 100, height: 100,
        nodes: [{kind: 'group', name: 'item', slotContent: 'badge'}]}};
    const owner = {sprite: {costumes: [badge, bag]}};
    const ui = make([]);
    costumes.mount(ui, bag, 'a', owner);
    costumes.mount(ui, bag, 'b', owner);
    ui.step(16);
    const a = ui.get('a/item').slotNode;
    const b = ui.get('b/item').slotNode;
    t.not(a.ref, b.ref);
    t.equal(a.children[0].owner, owner);
    ui.remove(ui.get('b'));
    t.equal(ui.get(a.ref), a);
    t.notOk(ui.get(b.ref));
    t.end();
});

test('并行状态只接管声明的属性，打断从采样值继续，姿态不覆盖作者属性', t => {
    const motion = JSON.stringify({selected: {dy: 10, duration: 0}, hover: {scale: 140, duration: 1, easing: 'linear'},
        pressed: {scale: 80, duration: 0.5, easing: 'linear'}, normal: {duration: 0.2, easing: 'linear'}});
    const ui = make([{kind: 'button', name: 'card', width: 100, height: 40, state: 'selected', motion},
        {kind: 'label', name: 'icon', parent: 'card', x: 16}]);
    const n = ui.get('card');
    t.equal(n.pose.dy, 10);
    ui.pointer('move', 320, 170);
    ui.step(500);
    t.equal(n.pose.scale, 120);
    t.equal(n.pose.dy, 10);
    t.equal(ui.get('icon').matrix[0], 1.2);
    ui.pointer('down', 320, 170);
    ui.step(0);
    t.equal(n.pose.scale, 120);
    ui.step(250);
    t.equal(n.pose.scale, 100);
    ui.step(250);
    t.equal(n.pose.scale, 80);
    t.equal(ui.pick(365, 180), n);
    t.equal(n.p.scale, 100);
    ui.set(n, 'motion', '');
    ui.step(1);
    t.notOk(n.pose);
    t.end();
});

test('放下目标跳过被拖动元素，坐标逆变换，捕获取消不再放下', t => {
    const ui = make([{kind: 'group', name: 'drop', dropTarget: true, rotation: 90, x: 100, width: 90, height: 80},
        {kind: 'button', name: 'drag', draggable: true, x: -100}]);
    ui.pointer('down', 220, 180);
    ui.pointer('move', 420, 190);
    ui.pointer('up', 420, 190);
    const event = ui.events.find(e => e.event === 'drop');
    t.equal(event.dropName, 'drop');
    t.equal(event.dropRef, ui.get('drop').ref);
    t.ok(Math.abs(event.dropX - 10) < 0.001);
    t.ok(Math.abs(event.dropY) < 0.001);
    ui.pointer('down', 420, 190);
    ui.pointer('move', 100, 100);
    ui.set(ui.get('drag'), 'enabled', false);
    ui.pointer('up', 100, 100);
    t.equal(ui.get('drag').p.dx, 200);
    t.equal(ui.get('drag').p.dy, -10);
    t.equal(ui.events.filter(e => e.event === 'drop').length, 1);
    t.ok(ui.events.some(e => e.event === 'cancel'));
    t.end();
});

test('展开动画同时启动，替换一个通道后等待其余通道，停止时解除暂停和按压', t => {
    const Manager = require('../../src/extensions/gandi_ui/manager');
    const Extension = require('../../src/extensions/gandi_ui');
    const {EventEmitter} = require('events');
    const runtime = new EventEmitter();
    const resumed = [];
    const stage = {sceneId: 'shop'};
    Object.assign(runtime, {stageWidth: 640, stageHeight: 360, startHats: () => {}, getTargetForStage: () => stage,
        scenes: {pauseScene: () => true, resumeScene: id => resumed.push(id)}});
    const host = new Manager(runtime);
    const ext = Object.create(Extension.prototype);
    ext.host = host;
    const ui = host.current = host.tree();
    const card = ui.add('button', 'card');
    ui.step(0);
    let yields = 0;
    const util = {stackFrame: {}, yield: () => yields++};
    const args = {ID: 'card', KEY: 'dx', TO: 30, TIME: 1, EASE: 'linear',
        PROP1: 'dy', VALUE1: 12, PROP2: 'rotation', VALUE2: -14};
    ext.animateWait(args, util);
    ui.step(500);
    t.same([card.p.dx, card.p.dy, card.p.rotation], [15, 6, -7]);
    ui.set(card, 'dx', 0);
    ext.animateWait(args, util);
    t.equal(yields, 2);
    ui.step(500);
    ext.animateWait(args, util);
    t.equal(yields, 2);
    t.same([card.p.dx, card.p.dy, card.p.rotation], [0, 12, -14]);
    host.pointer('down', 0.5, 0.5);
    t.equal(ui.captures.size, 1);
    host.pause(stage, true);
    const wait = ui.tween(card, 'scale', 120, 1, 'out');
    host.reset();
    t.equal(wait.done, true);
    t.same(resumed, ['shop']);
    t.equal(ui.captures.size, 0);
    t.equal(host.current, null);
    t.end();
});

test('手柄动作复用焦点分发，自动滚入视口，屏蔽穿透组', t => {
    const ui = make([{kind: 'group', name: 'ignore', hit: 'ignore'}, {kind: 'button', name: 'skip', parent: 'ignore'},
        {kind: 'scroll', name: 'scroll', layout: 'column', width: 120, height: 60},
        ...[1, 2, 3].map(i => ({kind: 'button', name: String(i), height: 48, parent: 'scroll'}))]);
    ui.navigate('next');
    t.equal(ui.focus.p.name, '1');
    ui.navigate('down');
    ui.navigate('down');
    t.equal(ui.focus.p.name, '3');
    t.ok(ui.get('scroll').p.scroll > 0);
    ui.navigate('confirm');
    t.ok(ui.events.some(event => event.event === 'click' && event.name === '3'));
    ui.navigate('back');
    t.notOk(ui.focus);
    t.end();
});
