const test = require('tap').test;
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const {library, load, parse} = require('../../src/extensions/gandi_shader/source');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const fixture = async () => {
    const vm = makeTestVM();
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    vm.extensionManager.loadExtensionIdSync('gandiShader');
    const rt = vm.runtime;
    const actor = rt.targets.find(t => !t.isStage);
    const manager = rt.gameShaders;
    const cmd = (opcode, args = {}, target = actor, util = {}) => rt.getOpcodeFunction('gandiShader_' + opcode)(
        {NAME: '光', ...args}, {target, stackFrame: {}, ...util});
    return {vm, rt, actor, manager, cmd};
};

test('内置片元共用作者的函数入口和参数解析规则', t => {
    for (const key of Object.keys(library)) t.equal(load({}, key).params[0].key, 'strength');
    t.same(parse('uniform vec4 p_rgba; // @颜色 #112233ff\nvec4 shade(Surface s){return p_rgba;}').params[0].initial,
        [17 / 255, 34 / 255, 51 / 255, 1]);
    t.throws(() => parse('vec4 shade(Surface s){return p_unknown;}'), /第 1 行/);
    t.throws(() => parse('vec4 shade(Surface s){while(true){}return s.color;}'), /while/);
    t.throws(() => parse('vec4 shade(Surface s){for(int i=0;i<10;i++){ (i) -=1; }return s.color;}'), /循环/);
    t.throws(() => parse('vec4 shade(Surface s){for(int i=0;i<10;i++){ i%=2; }return s.color;}'), /循环/);
    t.end();
});

test('角色与克隆独立调参、造型切换，删除和停止释放绑定', async t => {
    const {vm, rt, actor, manager, cmd} = await fixture();
    cmd('attach', {TARGET: '_myself_', SOURCE: 'flash'});
    t.equal(cmd('lastError'), '');
    cmd('attach', {TARGET: '_costume_', NAME: '当前', SOURCE: 'tint', KEY1: 'color', VALUE1: '#0f0'});
    t.equal(cmd('getParameter', {NAME: '当前', PROP: '颜色'}), '0,1,0');
    manager.step();
    t.ok(manager.get(actor, '当前').mounted);
    const clone = actor.makeClone();
    rt.addTarget(clone);
    cmd('setParameter', {PROP: 'strength', VALUE: 0.3}, clone);
    t.equal(cmd('getParameter', {PROP: '强度'}, clone), 0.3);
    t.equal(cmd('getParameter', {PROP: '强度'}), 1);
    actor.setCostume(1);
    manager.step();
    t.notOk(manager.get(actor, '当前').mounted);
    actor.setCostume(0);
    manager.step();
    t.ok(manager.get(actor, '当前').mounted);
    rt.disposeTarget(clone);
    t.notOk(manager.byOwner.has(clone));
    vm.stopAll();
    t.equal(manager.byOwner.size, 0);
    vm.quit();
});

test('颜色渐变受时钟控制，改写、移除与停止能唤醒等待中的脚本', async t => {
    const {vm, manager, actor, cmd} = await fixture();
    cmd('attach', {TARGET: '_world_', SOURCE: 'tint', KEY1: 'color', VALUE1: '#f00'});
    let yields = 0;
    const frame = {};
    const run = () => cmd('fadeNumber', {PROP: 'color', SECONDS: 1, VALUE: '#00f'}, actor,
        {stackFrame: frame, yield: () => yields++});
    run();
    t.equal(yields, 1);
    manager.clock = {delta: () => 0};
    manager.step();
    t.equal(cmd('getParameter', {PROP: 'color'}), '1,0,0');
    manager.clock = {delta: () => 0.5};
    manager.step();
    t.equal(cmd('getParameter', {PROP: 'color'}), '0.5,0,0.5');
    cmd('setParameter', {PROP: 'color', VALUE: '#fff'});
    run();
    t.ok(frame.track.done);
    t.equal(yields, 1);
    t.equal(cmd('getParameter', {PROP: 'color'}), '1,1,1');
    delete frame.track;
    run();
    cmd('remove');
    t.ok(frame.track.done);
    vm.quit();
});

test('GLSL 文件热改保留同类型值，错误不替换当前效果', async t => {
    const {vm, rt, actor, manager, cmd} = await fixture();
    const asset = {name: '笔触', dataFormat: 'glsl', assetId: 'a', asset:
        'uniform float p_gain; // @增益 0.5\nvec4 shade(Surface s){return s.color * p_gain;}'};
    rt.gandi.assets.push(asset);
    cmd('attach', {TARGET: '_ui_', SOURCE: '笔触.glsl', KEY1: '增益', VALUE1: '0.8'});
    t.equal(cmd('lastError'), '');
    const m = manager.get(actor, '光');
    t.equal(m.values.gain, 0.8);
    asset.assetId = 'b';
    asset.asset = 'broken';
    manager.step();
    t.match(cmd('lastError'), /shade/);
    t.equal(m.source.assetId, 'a');
    asset.assetId = 'c';
    asset.asset = 'uniform float p_gain;\nvec4 shade(Surface s){return s.color * sin(s.time) * p_gain;}';
    manager.step();
    t.equal(m.values.gain, 0.8);
    t.equal(m.source.assetId, 'c');
    t.ok(m.source.timed);
    t.equal(cmd('lastError'), '');
    vm.quit();
});

test('地图层和 UI 子树各自绑定；释放局部 UI 不中断地图', async t => {
    const {vm, rt, actor, manager, cmd} = await fixture();
    vm.extensionManager.loadExtensionIdSync('gandiUI');
    const ui = rt.gameUI.tree();
    const node = ui.add('button', '卡片');
    cmd('attachPart', {KIND: '_node_', ID: '卡片', SOURCE: 'glass'});
    t.equal(cmd('lastError'), '');
    t.ok(node.materials[0].source.behind);
    const map = rt.tilemaps.addMap(actor, {name: 'A', cols: 4, rows: 4, tileWidth: 16, tileHeight: 16, layers: ['地面', '屋顶']});
    cmd('attachPart', {KIND: '_layer_', ID: '地面', NAME: '地表', SOURCE: 'tint'});
    t.equal(cmd('lastError'), '');
    manager.releaseUI(node);
    t.equal(node.materials.length, 0);
    t.equal(manager.get(actor, '地表').layer, map.getLayer('地面').id);
    vm.quit();
});

test('地图选择不写回格子，标签按 ID 跟随重命名，换图和移除标签释放效果', async t => {
    const {vm, rt, actor, manager, cmd} = await fixture();
    const tm = rt.tilemaps;
    const tag = tm.addTag(actor, '植物');
    const set = tm.addTileset(actor, {name: '森林', tileWidth: 32, tileHeight: 32, tiles: {2: {name: '松树', tags: [tag.id]}}});
    const unused = tm.addTileset(actor, {name: '别处', tileWidth: 32, tileHeight: 32, tiles: {1: {name: '石头'}}});
    const map = tm.addMap(actor, {name: 'A', cols: 6, rows: 4, layers: ['地面']});
    map.slotOf(set.id);
    const by = (KIND, ID) => cmd('attachTile', {LAYER: '地面', KIND, ID, SOURCE: 'wind'});
    by('_tile_', '松树');
    t.equal(cmd('lastError'), '');
    const first = manager.get(actor, '光');
    t.same(first.selection, {kind: 'tile', slot: 0, tile: 2, tileset: set.id});
    t.ok(first.source.deform && first.source.timed);
    by('_tile_', '石头');
    t.match(cmd('lastError'), /瓦片/);
    t.notOk(map.tilesets.includes(unused.id), '未添加图块集槽');
    cmd('attachCell', {LAYER: '地面', COL: .5, ROW: 1, SOURCE: 'flash'});
    t.match(cmd('lastError'), /整数/);
    t.equal(manager.get(actor, '光'), first);
    cmd('attachCell', {NAME: '格子', LAYER: '地面', COL: -2, ROW: 8,
        SOURCE: 'vec2 deform(Surface s){if(s.corner.y>0.){return vec2(0.);}return vec2(1.);}'});
    t.same(manager.get(actor, '格子').selection, {kind: 'cell', col: -2, row: 8});
    t.equal(map.getLayer('地面').get(0, 0), 0);
    by('_tag_', '植物');
    tm.renameTag(actor, tag.id, '草木');
    manager.step();
    t.equal(manager.get(actor, '光').selection.tag, tag.id);
    tm.removeTag(actor, tag.id);
    manager.step();
    t.notOk(manager.byOwner.get(actor).has('光'));
    tm.addMap(actor, {name: 'B', cols: 6, rows: 4, layers: ['地面']});
    tm.switchMap(actor, 'B');
    manager.step();
    t.notOk(manager.byOwner.has(actor));
    cmd('attach', {TARGET: '_myself_', SOURCE: 'wind'});
    t.match(cmd('lastError'), /地图/);
    t.throws(() => parse('vec2 deform(Surface s){return sampleSource(s.uv).xy;}'), /纹理/);
    t.throws(() => parse('vec2 deform(Surface s){return vec2(s.time);'), /deform/);
    vm.quit();
});

test('多莉标签成员变化与 ID 0 实时更新，克隆删除后不留 drawable', async t => {
    const {vm, rt, actor, manager, cmd} = await fixture();
    const clone = actor.makeClone();
    rt.addTarget(clone);
    clone.DollyPro = {ID: 0, isInGroup: {敌人: true}};
    actor.DollyPro = {ID: 'player', isInGroup: {敌人: true}};
    clone.drawableID = 41;
    actor.drawableID = 42;
    cmd('attachPart', {KIND: '_dollyID_', ID: 0, SOURCE: 'flash'});
    cmd('attachPart', {KIND: '_dollyTag_', ID: '敌人', NAME: '受击', SOURCE: 'invert'});
    manager.step();
    t.same(manager.get(actor, '光').ids, [41]);
    t.same(manager.get(actor, '受击').ids.slice().sort(), [41, 42]);
    actor.DollyPro.isInGroup.敌人 = false;
    manager.step();
    t.same(manager.get(actor, '受击').ids, [41]);
    rt.disposeTarget(clone);
    manager.step();
    t.same(manager.get(actor, '受击').ids, []);
    t.same(manager.get(actor, '光').ids, []);
    vm.quit();
});

test('普通目标识别动态标签和 ID，多组重叠时按实际 drawable 限制 8 层', async t => {
    const {vm, rt, actor, manager, cmd} = await fixture();
    const targets = Array.from({length: 9}, (_, i) => {
        const target = actor.makeClone();
        rt.addTarget(target);
        target.drawableID = i + 1;
        target.DollyPro = {ID: i, isInGroup: {敌人: i < 2}};
        cmd('attach', {TARGET: 'id:' + i, NAME: '独立' + i, SOURCE: 'flash'});
        return target;
    });
    const renderer = rt.renderer;
    let bindings;
    rt.renderer = {setGameMaterials: m => { bindings = m; }};
    try {
        manager.step();
        t.equal(bindings.size, 9, '9 个不同对象均可独立挂载');
        t.equal(bindings.get(1)[0].name, '独立0');
        cmd('attach', {TARGET: 'tag:敌人', NAME: '分组', SOURCE: 'invert'});
        manager.step();
        t.same(manager.get(actor, '分组').ids, [1, 2]);
        targets[0].DollyPro.isInGroup.敌人 = false;
        targets[2].DollyPro.isInGroup.敌人 = true;
        targets[0].DollyPro.ID = 99;
        manager.step();
        t.same(manager.get(actor, '分组').ids, [2, 3]);
        t.same(manager.get(actor, '独立0').ids, []);
        t.notOk(bindings.has(1));
        for (let i = 0; i < 6; i++) cmd('attach', {TARGET: 'id:1', NAME: '叠加' + i, SOURCE: 'flash'});
        cmd('attachPart', {KIND: '_dollyTag_', ID: '敌人', NAME: '末层', SOURCE: 'flash'});
        manager.step();
        t.equal(bindings.get(2).length, 8);
        t.equal(bindings.get(3).length, 3);
        t.match(cmd('lastError'), /末层.*8/);
        cmd('remove', {NAME: '叠加0'});
        manager.step();
        t.equal(bindings.get(2)[7].name, '末层', '前面有空位时重新生效');
    } finally {
        rt.renderer = renderer;
        vm.quit();
    }
});

test('着色器角色菜单按字面名字转义多莉前缀与保留值', async t => {
    const {vm, rt, actor, manager, cmd} = await fixture();
    for (const text of ['tag:敌人', 'name:松树', 'id:0', '_world_']) {
        actor.sprite.name = text;
        const entry = rt.ext_gandiShader.targetMenu().find(item => item.text === text);
        t.same(entry, {text, value: 'name:' + text});
    }
    cmd('attach', {TARGET: 'name:_world_', SOURCE: 'flash'});
    t.equal(manager.get(actor, '光').actor, actor);
    vm.quit();
});

test('给半径快照批量加着色器，移出保留，删除即解绑', async t => {
    const {vm, rt, actor, manager, cmd} = await fixture();
    t.teardown(() => vm.quit());
    const a = actor.makeClone();
    const b = actor.makeClone();
    rt.addTarget(a);
    rt.addTarget(b);
    a.drawableID = 21;
    b.drawableID = 22;
    actor.setXY(110, 0);
    a.setXY(5, 0);
    b.setXY(10, 0);
    const selected = rt.gandiActorsInRadius('_all_', actor, 0, 0, 10);
    cmd('attach', {TARGET: selected, SOURCE: 'flash'});
    manager.step();
    t.same(manager.get(actor, '光').ids, [21, 22]);
    a.setXY(120, 0);
    actor.setXY(0, 0);
    rt.disposeTarget(b);
    manager.step();
    t.same(manager.get(actor, '光').ids, [21]);
    rt.disposeTarget(a);
    manager.step();
    t.same(manager.get(actor, '光').ids, []);
});
