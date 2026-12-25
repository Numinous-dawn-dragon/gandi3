const {test} = require('tap');
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const fixture = async t => {
    const vm = makeTestVM();
    t.teardown(() => vm.quit());
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    vm.extensionManager.loadExtensionIdSync('gandiShader');
    const rt = vm.runtime;
    const hero = rt.targets.find(a => !a.isStage);
    const stage = rt.getTargetForStage();
    const manager = rt.gameShaders;
    manager.clock = {delta: () => 0.1};
    const cmd = (op, args = {}, target = hero, util = {}) => rt.getOpcodeFunction('gandiShader_' + op)(
        {NAME: 'light', PROP: 'strength', ...args}, {target, stackFrame: {}, ...util});
    const attach = (SOURCE = 'flash', target = hero, TARGET = '_myself_') => {
        cmd('attach', {TARGET, SOURCE}, target);
        return manager.get(target, 'light');
    };
    const bind = (MODE, INPUT = '', PROP = 'strength', target = hero) => cmd('bindParameter', {MODE, INPUT, PROP}, target);
    const variable = (target, id, name, value) => {
        target.createVariable(id, name, '');
        target.variables[id].value = value;
        return target.variables[id];
    };
    return {vm, rt, hero, stage, manager, cmd, attach, bind, variable};
};

test('新绑定在时钟首步为零时仍读取物理和跟随更新后的坐标', async t => {
    const {hero, manager, attach, bind} = await fixture(t);
    manager.clock = {delta: () => 0};
    const shader = attach('uniform vec2 p_xy;\nvec4 shade(Surface s){return s.color * p_xy.x;}');
    bind('xy', '', 'xy');
    hero.setXY(10, 5);
    manager.step();
    t.same(shader.values.xy, [10, 5]);
    hero.setXY(16, 8);
    manager.step();
    t.same(shader.values.xy, [10, 5]);
});

test('CLI reads shader bindings from their owner and reports a failed attachment', async t => {
    const {rt, hero, attach, cmd, manager} = await fixture(t);
    const ext = rt.ext_gandiShader;
    const m = attach();
    m.bindings = new Map([['strength', {}]]);
    const snapshot = ext.agentState(hero);
    t.equal(snapshot.count, 1);
    t.same(snapshot.effects[0].bindings, ['strength']);
    t.equal(snapshot.effects[0].values.strength, m.values.strength);
    t.same(ext.agentDiagnostics(), []);
    cmd('attach', {NAME: 'bad', TARGET: '_myself_', SOURCE: 'missing.glsl'});
    const result = ext.agentDiagnostics();
    t.equal(result[0].kind, 'shader');
    t.equal(result[0].sprite, hero.getName());
    t.match(result[0].message, /bad/);
    manager.failedAttach.delete(hero);
});

// 创建真实的积木链。INPUT 确实接了变量、运算或向量，不能把其第一次读数误当成变量名。
const script = (target, id, input, prop = 'strength', as = '') => {
    const literal = (value, parent, name) => {
        const key = parent + '_' + name;
        target.blocks.createBlock({
            id: key, opcode: 'text', parent, shadow: true, topLevel: false, next: null, inputs: {},
            fields: {TEXT: {name: 'TEXT', value: String(value)}}
        });
        return {name, block: key, shadow: key};
    };
    const put = (row, parent, name) => {
        if (typeof row !== 'object') return literal(row, parent, name);
        const inputs = {};
        const key = parent + '_' + name;
        for (const [slot, value] of Object.entries(row.inputs || {})) inputs[slot] = put(value, key, slot);
        target.blocks.createBlock({
            id: key, opcode: row.opcode, parent, inputs, fields: row.fields || {}, shadow: false, topLevel: false, next: null
        });
        return {name, block: key, shadow: null};
    };
    const inputs = {NAME: literal('light', id, 'NAME'), PROP: literal(prop, id, 'PROP'), INPUT: put(input, id, 'INPUT')};
    if (as) inputs.AS1 = literal(as, id, 'AS1');
    target.blocks.createBlock({id, opcode: 'gandiShader_bindParameter', parent: null, next: null, inputs,
        fields: {MODE: {name: 'MODE', value: 'auto'}}, topLevel: true, shadow: false});
};
const data = v => ({opcode: 'data_variable', fields: {VARIABLE: {name: 'VARIABLE', id: v.id, value: v.name}}});

for (const compiled of [false, true]) {
    test('真实拖入变量、复合表达式和向量 ' + (compiled ? '编译' : '解释'), async t => {
        const {vm, hero, stage, rt, cmd, manager, attach, variable} = await fixture(t);
        vm.setCompilerOptions({enabled: compiled});
        const v = variable(hero, 'v1', '亮度', 5);
        variable(hero, 'v2', '5', 999);
        const global = variable(stage, 'v3', '全局', 2);
        const m = attach('tint');
        hero.x = 9;
        script(hero, 'single', data(v));
        script(hero, 'multi', {opcode: 'gandiShader_vector', inputs: {
            X: {opcode: 'operator_divide', inputs: {NUM1: data(v), NUM2: 10}},
            Y: data(global), V1: {opcode: 'motion_xposition'}
        }}, 'color');
        const threads = ['single', 'multi'].map(id => rt._pushThread(id, hero));
        rt._step();
        t.same(threads.map(th => th.isCompiled), [compiled, compiled]);
        t.equal(cmd('lastError'), '');
        t.equal(cmd('isBound'), true);
        t.equal(m.values.strength, 5);
        t.same(m.values.color, [0.5, 2, 9]);
        v.name = '改名';
        v.value = 8;
        global.value = 7;
        hero.setXY(-4, 5);
        manager.step();
        t.equal(m.values.strength, 8);
        t.equal(cmd('getParameter', {PROP: 'color'}), '0.8,7,-4');
        const clone = hero.makeClone();
        rt.addTarget(clone);
        clone.variables.v1.value = 3;
        clone.x = 45;
        manager.step();
        t.same(manager.get(clone, 'light').values.color, [0.3, 7, 45]);
        t.same(m.values.color, [0.8, 7, -4]);
        cmd('setParameter', {VALUE: 11}, clone);
        t.notOk(cmd('isBound', {}, clone));
        t.ok(cmd('isBound'));
        delete hero.variables.v1;
        manager.step();
        t.notOk(cmd('isBound'));
        t.equal(m.values.strength, 8, '丢失变量时冻结最后一个合法值');
        t.match(cmd('lastError'), /删除/);
    });

    test('远程现场读数与命名变量作用域 ' + (compiled ? '编译' : '解释'), async t => {
        const {vm, hero, rt, cmd, manager, attach, variable} = await fixture(t);
        vm.setCompilerOptions({enabled: compiled});
        const v = variable(hero, 'a', '能量', 0.1);
        const target = hero.makeClone();
        rt.addTarget(target);
        target.DollyPro = {ID: 0};
        target.variables.a.value = 0.9;
        const m = attach('flash', target);
        script(hero, 'follow', data(v), 'strength', 'id:0');
        const thread = rt._pushThread('follow', hero);
        rt._step();
        t.equal(thread.isCompiled, compiled);
        t.equal(cmd('lastError', {}, target), '');
        t.equal(m.values.strength, 0.1, '拖进来的变量属于调用者');
        v.value = 0.5;
        manager.step();
        t.equal(m.values.strength, 0.5);
        cmd('bindParameter', {MODE: 'auto', INPUT: '能量', AS1: 'id:0'});
        manager.step();
        t.equal(m.values.strength, 0.9, '按名字找变量时读取效果持有者的局部值');
        cmd('bindParameter', {MODE: 'x', AS1: 'id:0'});
        target.setXY(66, 0);
        manager.step();
        t.equal(m.values.strength, 66);
        cmd('bindParameter', {MODE: 'stop', AS1: 'id:0'});
        target.setXY(77, 0);
        manager.step();
        t.equal(m.values.strength, 66);
        t.notOk(cmd('isBound', {AS1: 'id:0'}));
        rt.disposeTarget(target);
        t.equal(manager.byOwner.size, 0);
    });
}

test('标量、时间、向量、布尔与鼠标，暂停、停用与渐变的优先级', async t => {
    const {vm, rt, manager, hero, cmd, attach, bind} = await fixture(t);
    const m = attach('uniform float p_gain; // @增益 0.4\nuniform vec2 p_xy;\nuniform bool p_show;\n' +
        'vec4 shade(Surface s){return p_show ? s.color * (p_xy.x + p_gain) : s.color;}');
    t.equal(cmd('vector', {X: 1, Y: -2, V1: 0, V2: 4}), '1,-2,0,4');
    t.equal(cmd('vector', {X: '0', Y: '9'}), '0,9');
    bind('time', '', 'gain');
    bind('mouseXY', '', 'xy');
    bind('visible', '', 'show');
    rt.ioDevices.mouse.getScratchX = () => 18;
    rt.ioDevices.mouse.getScratchY = () => -8;
    manager.step();
    t.equal(m.values.gain, 0.1);
    t.same(m.values.xy, [18, -8]);
    t.equal(m.values.show, true);
    hero.visible = false;
    cmd('setEnabled', {ON: 'off'});
    manager.clock = {delta: () => 0};
    manager.step();
    t.equal(m.values.show, true);
    manager.clock = {delta: () => 0.05};
    manager.step();
    t.equal(m.values.show, false);
    t.equal(m.values.gain, 0.1 + 0.05);
    const frame = {};
    cmd('fadeNumber', {PROP: 'gain', VALUE: 1, SECONDS: 1}, hero, {stackFrame: frame, yield: () => {}});
    t.notOk(cmd('isBound', {PROP: 'gain'}));
    bind('delta', '', 'gain');
    t.ok(frame.track.done);
    t.equal(m.values.gain, 0.05);
    bind('reset', '', 'gain');
    t.equal(m.values.gain, 0.4);
    t.notOk(cmd('isBound', {PROP: 'gain'}));
    t.ok(cmd('isBound', {PROP: 'show'}));
    vm.stopAll();
    t.notOk(cmd('isBound', {PROP: 'show'}));
    t.equal(cmd('getParameter', {PROP: 'show'}), '');
    t.equal(m.bindings.size, 0);
});

test('非法替换保留旧跟随，变量类型临时不符时保持再恢复，换装与热改沿用同类型', async t => {
    const {rt, hero, cmd, manager, attach, bind, variable} = await fixture(t);
    const file = {name: '光束', dataFormat: 'glsl', assetId: 'a', asset:
        'uniform float p_gain; // @增益 1\nvec4 shade(Surface s){return s.color * p_gain;}'};
    rt.gandi.assets.push(file);
    const v = variable(hero, 'a', '强度', 4);
    const m = attach('光束.glsl', hero, '_costume_');
    bind('auto', '强度', 'gain');
    t.equal(m.values.gain, 4);
    bind('auto', 'bad', 'gain');
    t.match(cmd('lastError'), /找不到变量/);
    cmd('setParameter', {PROP: 'gain', VALUE: 'oops'});
    t.match(cmd('lastError'), /有限数/);
    hero.currentCostume = 1;
    v.value = 'oops';
    manager.step();
    t.equal(m.values.gain, 4);
    t.notOk(m.mounted);
    v.value = 8;
    manager.step();
    t.equal(m.values.gain, 8);
    file.assetId = 'b';
    file.asset = file.asset.replace('增益', '强度');
    hero.currentCostume = 0;
    manager.step();
    t.ok(m.mounted);
    t.ok(cmd('isBound', {PROP: 'gain'}));
    file.assetId = 'c';
    file.asset = 'uniform vec2 p_gain;\nvec4 shade(Surface s){return s.color * p_gain.x;}';
    manager.step();
    t.notOk(cmd('isBound', {PROP: 'gain'}));
    t.same(m.values.gain, [0, 0]);
});


test('界面数值跟随，含副作用或不支持的算式不得替换已绑定的来源', async t => {
    const {vm, rt, hero, manager, cmd, attach} = await fixture(t);
    vm.extensionManager.loadExtensionIdSync('gandiUI');
    const ui = rt.gameUI.tree();
    const n = ui.add('button', '按钮');
    ui.set(n, 'value', 0.25);
    const m = attach();
    script(hero, 'ui', {opcode: 'gandiUI_get', inputs: {ID: '按钮'}, fields: {KEY: {name: 'KEY', value: 'value'}}});
    rt._pushThread('ui', hero);
    rt._step();
    t.equal(cmd('lastError'), '');
    t.equal(m.values.strength, 0.25);
    script(hero, 'random', {opcode: 'operator_random', inputs: {FROM: 1, TO: 8}});
    rt._pushThread('random', hero);
    rt._step();
    t.match(cmd('lastError'), /不能持续跟随积木 operator_random/);
    t.ok(cmd('isBound'));
    ui.set(n, 'value', 0.9);
    manager.step();
    t.equal(m.values.strength, 0.9);
});

test('纹理跟随作品变量，更新失败保留上次有效图，恢复和重置释放引用', async t => {
    const {rt, hero, stage, manager, attach, bind, variable, cmd} = await fixture(t);
    // Node 的无头 VM 没有浏览器图像解码器。这里检查纹理引用和绑定的生命周期。
    const decode = global.createImageBitmap;
    global.createImageBitmap = async () => ({width: 1, height: 1});
    t.teardown(() => {
        if (decode) global.createImageBitmap = decode;
        else delete global.createImageBitmap;
    });
    hero.sprite.costumes[0].asset = {data: new Uint8Array([0, 0, 0, 0])};
    const v = variable(stage, 'image', '图', '');
    const m = attach('uniform sampler2D p_image;\nvec4 shade(Surface s){return texture(p_image,s.uv);}');
    bind('auto', '图', 'image');
    t.ok(cmd('isBound', {PROP: 'image'}));
    v.value = 'costume:' + hero.sprite.costumes[0].name;
    manager.step();
    t.equal(m.values.image, v.value);
    const slot = m.textures.image;
    t.ok(slot);
    v.value = '找不到';
    manager.step();
    t.match(cmd('lastError'), /找不到纹理/);
    t.equal(m.textures.image, slot);
    v.value = '';
    manager.step();
    t.equal(m.values.image, '');
    t.equal(manager.textures.entries.size, 0);
    bind('reset', '', 'image');
    t.notOk(cmd('isBound', {PROP: 'image'}));
    t.ok(rt.ext_gandiShader.textureMenu(hero).length > 0);
    t.ok(rt.ext_gandiShader.liveInputsMenu(hero.id).some(item => item.value === '图'));
    t.equal(rt.ext_gandiShader.parameterChoices(hero, 'light')[0].type, 'sampler2D');
    t.equal(rt.ext_gandiShader.parameterChoices(hero, '', 'flash')[0].value, 'strength');
});

