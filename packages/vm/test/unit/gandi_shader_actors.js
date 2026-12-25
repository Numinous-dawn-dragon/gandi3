const {test} = require('tap');
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const {parse} = require('../../src/extensions/gandi_shader/source');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const fixture = async t => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    vm.extensionManager.loadExtensionIdSync('gandiShader');
    const rt = vm.runtime;
    const hero = rt.targets.find(x => !x.isStage);
    const stage = rt.getTargetForStage();
    const renderer = rt.renderer;
    const order = new Map([[0, 2], [1, 7], [2, 3]]);
    hero.drawableID = 0;
    const clone = (id, drawable) => {
        const copy = hero.makeClone();
        copy.drawableID = drawable;
        copy.DollyPro = {ID: id, isInGroup: {fish: true, no: false}};
        rt.addTarget(copy);
        return copy;
    };
    const first = clone(0, 1);
    const second = clone('B', 2);
    t.teardown(() => {
        rt.renderer = renderer;
        vm.quit();
    });
    rt.renderer = {getMaterialOrder: id => order.get(id) ?? 0};
    const read = (TARGET, PROP, owner = hero, args = {}) => rt.getOpcodeFunction('gandiShader_actorValue')(
        {TARGET, PROP, ...args}, {target: owner, thread: {}, stackFrame: {}});
    return {vm, rt, hero, stage, first, second, read, order};
};

test('只按实用字段启用场景与前景查询，普通着色器和注释不增加开销', t => {
    const basic = parse('// s.frontID\nvec4 shade(Surface s){return s.color;}');
    t.notOk(basic.sceneQuery || basic.frontQuery);
    const mask = parse('vec4 overlay(Surface s){return vec4(s.occlusion);}');
    t.notOk(mask.sceneQuery || mask.frontQuery);
    const layer = parse('vec2 deform(Surface s){return vec2(s.objectID, s.layer);}');
    t.ok(layer.sceneQuery);
    t.notOk(layer.frontQuery);
    for (const id of ['s.frontID', 's. frontLayer', 'sampleObject(s.uv)', 'sampleLayer (s.uv)']) {
        t.ok(parse('vec4 overlay(Surface s){return vec4(' + id + ');}').frontQuery);
        t.throws(() => parse('vec4 shade(Surface s){return vec4(' + id + ');}'), /overlay/);
    }
    t.end();
});

test('角色编号区分渲染和多莉 ID，跨场景与删除立即失效，多选按实际绘制次序', async t => {
    const {rt, hero, first, second, stage, read, order} = await fixture(t);
    hero.x = 4;
    first.x = 7;
    first.y = 4;
    hero.y = 0;
    t.equal(read('_myself_', 'objectID'), 1, 'drawable 0 可用');
    t.equal(read('tag:fish', 'targetId'), '0');
    t.equal(read('id:0', 'objectID'), 2);
    t.equal(read(0, 'layer'), 7);
    t.equal(read('_original_', 'objectID', first), 1);
    t.equal(read('_myself_', 'objectID', stage), 0);
    t.equal(read('tag:fish', 'xy'), '7,4');
    t.equal(read('tag:fish', 'distance'), 5);
    t.equal(read('tag:fish', 'dx'), 3);
    t.equal(read('id:0', 'inFront'), 1);
    t.equal(read('id:0', 'tags'), '["fish"]');
    t.equal(read('id:0', 'costume'), first.currentCostume + 1);
    t.equal(read('id:0', 'costumeName'), first.sprite.costumes[first.currentCostume].name);
    t.equal(read('_myself_', 'targetId', stage, {AS1: 'id:0'}), '0');
    order.set(2, 16);
    t.equal(read('tag:fish', 'targetId'), 'B');
    second.sceneId = 'elsewhere';
    t.equal(read('tag:fish', 'targetId'), '0');
    t.equal(read('id:B', 'objectID'), 0);
    rt.disposeTarget(first);
    t.equal(read('tag:fish', 'targetId'), '');
    t.equal(read('tag:fish', 'xy'), '0,0');
});

test('像素碰撞按标签、ID、范围识别具体克隆，空间索引排除远处候选，普通读数不触发碰撞', async t => {
    const {rt, hero, first, second, order, read} = await fixture(t);
    const checks = [];
    rt.renderer.isTouchingDrawables = (self, ids) => {
        checks.push(...ids);
        return ids.includes(1) || ids.includes(2);
    };
    t.equal(read('tag:fish', 'layer'), 7);
    t.equal(read('_all_', 'contactCount'), 0);
    t.equal(checks.length, 0);
    t.equal(read('tag:fish', 'overlapCount'), 2);
    t.equal(read('tag:fish', 'overlapId'), '0');
    t.equal(read('id:B', 'overlapObjectID'), 3);
    t.same(JSON.parse(read('_all_', 'overlaps')).map(a => a.targetId), ['0', 'B']);
    order.set(2, 12);
    t.equal(read('tag:fish', 'overlapId'), 'B');
    first.x = first.y = 0;
    second.x = 100;
    const selection = rt.gandiActorsInRadius('_all_', hero, 0, 0, 10);
    t.equal(read(selection, 'overlapCount'), 1);
    t.equal(read(selection, 'overlapId'), '0');
    checks.length = 0;
    rt.renderer.nearbyCloneIndices = (id, map) => [map.get(1)];
    t.equal(read('_all_', 'overlapCount'), 1);
    t.same(checks, [1]);
    first.dragging = true;
    t.equal(read('tag:fish', 'overlap'), 0);
    t.equal(read('tag:fish', 'overlapObjectID'), 0);
    t.equal(read('tag:fish', 'overlaps'), '[]');
});

test('多个接触按前后选择，当前流形覆盖旧碰撞点，法线朝向对方，无流形时返回空标记', async t => {
    const {rt, hero, first, second, order, read} = await fixture(t);
    const world = {contacts: new Map(), eventFor: c => c};
    const body = (target, id) => ({target, id, world, record: {config: {type: 'dynamic'}}});
    const own = body(hero, 'hero');
    const bodies = [own, body(first, 'A'), body(second, 'B')];
    const states = new Map();
    rt.ext_gandiPhysics = {controller: {targets: new Map(bodies.map(e => [e.target.id, e])),
        objects: new Map(bodies.map(e => [e.id, e])), characters: {states}}};
    const point = {a: 'A', b: 'hero', nx: 1, ny: 0, x: 90, y: 35};
    world.contacts.set('one', {event: {...point, x: 10, y: 20}, contacts: new Set([point])});
    world.contacts.set('two', {event: {a: 'hero', b: 'B', sensor: true, x: 15, y: 12}});
    t.equal(read('tag:fish', 'contactCount'), 2);
    t.equal(read('_all_', 'contactObjectID'), 2);
    t.equal(read('id:0', 'contactId'), '0');
    t.equal(read('id:0', 'contactTags'), '["fish"]');
    t.equal(read('tag:fish', 'contactPoint'), '90,35');
    point.x = 95;
    t.equal(read('id:0', 'contactPoint'), '95,35');
    t.equal(read('id:0', 'contactNormal'), '-1,0');
    t.equal(read('_all_', 'contactNormal', first), '1,0');
    t.equal(read('id:B', 'contactNormal'), '0,0');
    t.equal(read('tag:no', 'touching'), 0);
    t.equal(read('tag:fish', 'touching'), 1);
    t.equal(read(hero.sprite.name, 'contactCount'), 2);
    order.set(2, 11);
    const details = JSON.parse(read('_all_', 'contacts'));
    t.same(details.map(h => h.targetId), ['B', '0']);
    t.equal(details[0].normal, null);
    t.same(details[1].point, [95, 35]);
    world.contacts.delete('one');
    t.equal(read('id:0', 'touching'), 0);
    own.record.config.type = 'character';
    states.set('hero', {touching: new Map([['A|side', {other: 'A'}]]), overlaps: new Set(['A|hero'])});
    t.equal(read('_all_', 'contactCount'), 2);
    t.equal(read('id:0', 'contactPoint'), '0,0');
    rt.disposeTarget(first);
    t.equal(read('_all_', 'contactCount'), 1);
    world.contacts = new Map();
    t.equal(read('_all_', 'contacts'), '[]');
});

test('瓦片层单独读取绘制编号和层序，写属性列表保持原样', async t => {
    const {rt, hero, vm, order} = await fixture(t);
    vm.extensionManager.loadExtensionIdSync('gandiTilemap');
    const map = rt.tilemaps.addMap(hero, {name: 'A', cols: 4, rows: 3, layers: ['地面', '屋檐']});
    const old = hero.tilemapState;
    hero.tilemapState = {entries: map.layers.map((layer, i) => ({layer, drawableID: i + 10}))};
    try {
        order.set(11, 23);
        const read = (LAYER, PROP) => rt.getOpcodeFunction('gandiTilemap_layerValue')({LAYER, PROP}, {target: hero});
        t.equal(read('地面', 'objectID'), 11);
        t.equal(read('屋檐', 'objectID'), 12);
        t.equal(read('屋檐', 'layer'), 23);
        t.equal(read('不存在', 'objectID'), 0);
        t.equal(read('地面', 'opacity'), 100);
        t.same(rt.ext_gandiTilemap.getInfo().menus.layerProps.items.map(p => p.value), ['opacity', 'parallax', 'height']);
    } finally {
        hero.tilemapState = old;
    }
});
