const {test} = require('tap');
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const {parse} = require('../../src/extensions/gandi_shader/source');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const material = 'Material material(Surface s, Material m) { m.roughness = p_gain; return m; }';
const shade = 'vec4 shade(Surface s) { return s.color * p_gain; }';
const deform = 'vec2 deform(Surface s) { return vec2(s.corner.x * p_gain); }';
const defaults = (n = 0.5) => 'uniform float p_gain; // @增益 ' + n + '\nuniform vec3 p_color; // @颜色 #00f\n';

const fixture = async (t, code = defaults() + material) => {
    const vm = makeTestVM();
    t.teardown(() => vm.quit());
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    vm.extensionManager.loadExtensionIdSync('gandiShader');
    const rt = vm.runtime;
    const hero = rt.targets.find(a => !a.isStage);
    const stage = rt.getTargetForStage();
    const manager = rt.gameShaders;
    manager.clock = {delta: () => 0.25};
    const file = {name: '湿石', dataFormat: 'glsl', assetId: 'a', asset: code};
    rt.gandi.assets.push(file);
    const cmd = (op, args = {}, target = hero) => rt.getOpcodeFunction('gandiShader_' + op)(
        {SOURCE: '湿石.glsl', TARGET: '_myself_', NAME: '石面', PROP: 'gain', ...args}, {target, stackFrame: {}});
    const current = (target = hero, name = '石面') => manager.get(target, name);
    const share = (VALUE, PROP = 'gain') => cmd('setShared', {VALUE, PROP}, stage);
    const load = (assetId, asset) => {
        Object.assign(file, {assetId, asset});
        manager.step();
    };
    const clone = () => {
        const copy = hero.makeClone();
        rt.addTarget(copy);
        return copy;
    };
    return {vm, rt, hero, stage, manager, file, cmd, share, current, load, clone};
};

test('材质可单独使用或与颜色、顶点变形共用参数，错误指向源码行', t => {
    const only = parse(defaults() + material);
    t.ok(only.material);
    t.match(only.code, /return s.color;/);
    t.ok(!only.deform);
    const all = parse(defaults() + deform + material + shade);
    t.ok(all.material);
    t.match(all.code, /m.roughness = p_gain/);
    t.match(all.code, /return s.color \* p_gain/);
    t.notMatch(all.code, /deform/);
    t.match(all.deform, /s.corner.x/);
    t.notMatch(all.deform, /material/);
    t.equal(all.params.length, 2);
    t.notOk(parse('vec4 shade(Surface s) { float material = 1.; return s.color * material; }').material);
    t.throws(() => parse(defaults() + material + '\n' + material), /第 4 行.*重复/);
    t.throws(() => parse('Material material(Surface s){return m;}'), /第 1 行.*Material material/);
    t.throws(() => parse('Material material(Surface s, Material m){return m;'), /完整/);
    t.throws(() => parse('Material material(Surface s, Material m){return;}'), /返回材质/);
    t.throws(() => parse('Material material(Surface s, Material m){return material(s,m);}'), /递归/);
    t.throws(() => parse(material), /未声明/);
    t.end();
});

test('仅世界物件支持材质，目标或参数不兼容时保留原效果', async t => {
    const {vm, rt, hero, stage, cmd, current} = await fixture(t);
    cmd('attach');
    const first = current();
    vm.extensionManager.loadExtensionIdSync('gandiUI');
    rt.gameUI.tree().add('button', '按钮');
    for (const TARGET of ['_world_', '_ui_', '_final_']) {
        cmd('attach', {TARGET});
        t.match(cmd('lastError'), /material/);
        t.equal(current(), first);
    }
    cmd('attachPart', {KIND: '_node_', ID: '按钮'});
    t.match(cmd('lastError'), /material/);
    cmd('attach', {}, stage);
    t.match(cmd('lastError', {}, stage), /material/);
    t.equal(current(), first);
    cmd('attach', {TARGET: '_costume_', NAME: '限定'});
    t.ok(current(hero, '限定').costume);
    cmd('attachPart', {KIND: '_dollyTag_', ID: '敌人', NAME: '阵营'});
    t.equal(current(hero, '阵营').kind, 'tag');
    rt.tilemaps.addMap(hero, {name: 'A', cols: 4, rows: 4, layers: ['地面']});
    cmd('attachCell', {LAYER: '地面', COL: 1, ROW: 1, NAME: '局部', SOURCE: defaults() + deform + material + shade});
    t.equal(cmd('lastError'), '');
    t.ok(current(hero, '局部').source.material);
    t.ok(current(hero, '局部').source.deform);
    cmd('setShared', {SOURCE: 'flash', PROP: 'strength', VALUE: 1});
    t.match(cmd('lastError'), /GLSL 文件/);
    cmd('bindParameter', {NAME: '局部', MODE: 'shared'});
    t.match(cmd('lastError'), /GLSL 文件/);
});

test('未挂载可预设共享值，克隆继承共享或局部状态，停止时清空', async t => {
    const {vm, rt, hero, stage, manager, file, cmd, share, current, clone} = await fixture(t);
    share(0);
    t.equal(cmd('lastError', {}, stage), '');
    cmd('attach', {SOURCE: '湿石'});
    t.equal(current().values.gain, 0);
    t.ok(cmd('isBound'));
    const shared = clone();
    cmd('setParameter', {VALUE: 0});
    const local = clone();
    share(0.75);
    t.equal(current(shared).values.gain, 0.75);
    t.equal(current(local).values.gain, 0);
    t.equal(current().values.gain, 0);
    t.notOk(cmd('isBound'));
    cmd('bindParameter', {MODE: 'shared'});
    t.equal(current().values.gain, 0.75);
    t.ok(cmd('isBound'));
    cmd('bindParameter', {MODE: 'stop'});
    cmd('bindParameter', {MODE: 'reset'}, local);
    share(0.125);
    t.equal(current(shared).values.gain, 0.125);
    t.equal(current().values.gain, 0.75);
    t.equal(current(local).values.gain, 0.5);
    share('#f00', '颜色');
    t.same(current().values.color, [1, 0, 0]);
    t.not(current().values.color, current(shared).values.color);
    t.not(current().values.color, current().resource.shared.get('color').value);
    share('错误', 'p_color');
    t.match(cmd('lastError', {}, stage), /数字/);
    t.same(current(shared).values.color, [1, 0, 0]);
    rt.gandi.assets.push({...file, name: '干石'});
    cmd('attach', {NAME: '另一个', SOURCE: '干石.glsl'});
    t.same(current(hero, '另一个').values.color, [0, 0, 1], '同内容、不同文件按路径隔离');
    const members = current().resource.members;
    t.equal(members.size, 3);
    rt.disposeTarget(shared);
    t.equal(members.size, 2);
    cmd('remove');
    t.equal(members.size, 1);
    vm.stopAll();
    t.equal(members.size, 0);
    t.equal(manager.resources.size, 0);
    cmd('attach');
    t.equal(current().values.gain, 0.5);
    t.notOk(cmd('isBound'));
});

test('普通 GLSL 的共享值可跨角色、UI、世界、地图层，解绑一次即可恢复跟随', async t => {
    const {vm, rt, hero, manager, cmd, current, share} = await fixture(t, defaults() + shade);
    vm.extensionManager.loadExtensionIdSync('gandiUI');
    const ui = rt.gameUI.tree();
    ui.add('button', '按钮');
    rt.tilemaps.addMap(hero, {name: 'A', cols: 4, rows: 4, layers: ['地面']});
    cmd('attach', {TARGET: '_world_', NAME: '世界'});
    cmd('attachPart', {KIND: '_node_', ID: '按钮', NAME: '界面'});
    cmd('attachPart', {KIND: '_layer_', ID: '地面', NAME: '雪地', KEY1: 'gain', VALUE1: 0});
    cmd('attach');
    ui.dirty = false;
    share(0.375);
    t.ok(ui.dirty);
    t.equal(current().values.gain, 0.375);
    t.equal(current(hero, '世界').values.gain, 0.375);
    t.equal(current(hero, '界面').values.gain, 0.375);
    t.equal(current(hero, '雪地').values.gain, 0);
    cmd('bindParameter', {NAME: '雪地', MODE: 'shared'});
    const fade = manager.set(current(), 'gain', 1, 0.5);
    share(0.625);
    t.equal(current(hero, '雪地').values.gain, 0.625);
    t.equal(current().values.gain, 0.375);
    cmd('bindParameter', {MODE: 'shared'});
    t.ok(fade.done);
    t.equal(current().values.gain, 0.625);
});

test('热改只更新未覆盖初值，兼容的跟随、共享和渐变继续，删改类型终止等待', async t => {
    const {manager, cmd, share, current, load, clone, hero} = await fixture(t);
    cmd('attach');
    const copy = clone();
    cmd('setParameter', {VALUE: 0.5}, copy);
    load('b', defaults(0.25) + material);
    t.equal(current().values.gain, 0.25);
    t.equal(current(copy).values.gain, 0.5, '显式设置过相同的数值');
    cmd('bindParameter', {MODE: 'x'}, copy);
    copy.x = 13;
    share('#0f0', 'color');
    const fade = manager.set(current(), 'gain', 0.75, 1);
    load('c', defaults(0.1) + material + shade);
    t.equal(current().values.gain, 0.375);
    t.same(current().values.color, [0, 1, 0]);
    t.ok(cmd('isBound', {}, copy));
    t.equal(current(copy).values.gain, 13);
    t.notOk(fade.done);
    share(0.9);
    load('d', 'invalid');
    t.match(cmd('lastError'), /shade/);
    t.equal(current().values.gain, 0.5);
    t.equal(current().source.assetId, 'c');
    load('e', 'uniform vec2 p_gain;\nvec4 shade(Surface s){return s.color * p_gain.x;}');
    t.ok(fade.done);
    t.notOk(cmd('isBound', {}, copy));
    t.same(current().values.gain, [0, 0]);
    t.notOk(current().resource.shared.size);
    load('f', defaults(0.2) + material);
    t.equal(current(hero).values.gain, 0.2);
    t.equal(current(copy).values.gain, 0.2);
});

test('同名共享纹理按各自持有者解析，缺图不替换任一实例且释放预留引用', async t => {
    const code = 'uniform sampler2D p_tex;\nvec4 shade(Surface s){return texture(p_tex,s.uv);}';
    const {vm, hero, stage, manager, cmd, share, current, load} = await fixture(t, code);
    const decode = global.createImageBitmap;
    global.createImageBitmap = async () => ({width: 1, height: 1});
    t.teardown(() => {
        if (decode) global.createImageBitmap = decode;
        else delete global.createImageBitmap;
    });
    const make = name => ({name, dataFormat: 'png', asset: {data: new Uint8Array([1])}});
    const a = make('雨');
    const b = make('雨');
    hero.sprite.costumes.push(a, make('雪'));
    stage.sprite.costumes.push(b);
    cmd('attach');
    cmd('attach', {TARGET: '_world_'}, stage);
    share('雨', 'tex');
    t.equal(cmd('lastError', {}, stage), '');
    t.equal(current().textures.tex.key, a.asset);
    t.equal(current(stage).textures.tex.key, b.asset);
    share('雪', 'tex');
    t.match(cmd('lastError', {}, stage), /找不到纹理/);
    t.equal(current().textures.tex.key, a.asset);
    t.equal(current(stage).textures.tex.key, b.asset);
    t.equal(manager.textures.entries.size, 2);
    cmd('setParameter', {VALUE: '雨', PROP: 'tex'}, stage);
    share('雪', 'tex');
    t.equal(cmd('lastError', {}, stage), '');
    t.equal(current().values.tex, '雪');
    t.equal(current(stage).values.tex, '雨');
    cmd('bindParameter', {PROP: 'tex', MODE: 'shared'}, stage);
    t.match(cmd('lastError', {}, stage), /找不到纹理/);
    t.notOk(cmd('isBound', {PROP: 'tex'}, stage));
    load('b', code.replace('p_tex;', 'p_tex; // @纹理 缺图'));
    t.equal(current().values.tex, '雪');
    t.equal(current(stage).values.tex, '雨');
    t.equal(current().source.assetId, 'b');
    vm.stopAll();
    t.notOk(manager.textures.entries.size);
});

for (const compiled of [false, true]) {
    test('真实积木写共享参数并接回材质 ' + (compiled ? '编译' : '解释'), async t => {
        const {vm, rt, hero, cmd, current, share} = await fixture(t);
        vm.setCompilerOptions({enabled: compiled});
        cmd('attach', {KEY1: 'gain', VALUE1: 0.1});
        const script = (id, args, next = null, parent = null) => {
            const inputs = {};
            for (const [name, value] of Object.entries(args)) {
                const key = id + '_' + name;
                hero.blocks.createBlock({id: key, opcode: 'text', parent: id, shadow: true, topLevel: false,
                    next: null, fields: {TEXT: {name: 'TEXT', value}}, inputs: {}});
                inputs[name] = {name, block: key, shadow: key};
            }
            const fields = id === 'bindParameter' ? {MODE: {name: 'MODE', value: 'shared'}} : {};
            hero.blocks.createBlock({id, opcode: 'gandiShader_' + id, parent, next, inputs, fields, topLevel: !parent, shadow: false});
        };
        script('bindParameter', {NAME: '石面', PROP: 'gain', INPUT: ''}, null, 'setShared');
        script('setShared', {SOURCE: '湿石.glsl', PROP: 'gain', VALUE: '0.7'}, 'bindParameter');
        const thread = rt._pushThread('setShared', hero);
        rt._step();
        t.equal(thread.isCompiled, compiled);
        t.equal(cmd('lastError'), '');
        t.equal(current().values.gain, 0.7);
        share(0.25);
        t.equal(current().values.gain, 0.25);
        t.ok(cmd('isBound'));
    });
}

test('仪表盘持续读参数保留同名挂载和热改错误，重新挂载成功后解除', async t => {
    const {cmd, load} = await fixture(t);
    cmd('attach', {SOURCE: 'Material material(Surface s, Material m){ return; }'});
    const original = cmd('lastError');
    t.match(original, /返回材质/);
    for (let i = 0; i < 3; i++) {
        t.equal(cmd('getParameter'), '');
        t.equal(cmd('lastError'), original);
    }
    cmd('attach', {NAME: '其它', SOURCE: 'flash'});
    cmd('getParameter');
    t.equal(cmd('lastError'), original);
    cmd('attach');
    t.equal(cmd('lastError'), '');
    t.equal(cmd('getParameter'), 0.5);
    load('b', 'invalid');
    t.equal(cmd('getParameter'), 0.5);
    t.match(cmd('lastError'), /shade/);
    load('c', defaults(0.8) + material);
    t.equal(cmd('lastError'), '');
    t.equal(cmd('getParameter'), 0.8);
    cmd('remove');
    cmd('getParameter');
    t.match(cmd('lastError'), /还没有名为/);
});

const overlay = 'vec4 overlay(Surface s) { return vec4(p_color, s.color.a * s.occlusion * p_gain); }';

test('前景合成可单独定义，或与材质、颜色和纹理共享参数，诊断指向源文件行', t => {
    const only = parse(defaults() + overlay);
    t.ok(only.overlay);
    t.notOk(only.material || only.behind);
    t.match(only.code, /vec4 shade\(Surface s\) \{ return s.color; \}/);
    const together = parse(defaults() + 'uniform sampler2D p_mask;\n' + shade + material +
        'vec4 overlay(Surface point) { float amount = sampleOcclusion(point.uv);' +
        'return mix(sampleBehind(vec2(0.)), texture(p_mask, point.uv), amount * sin(point.time)); }');
    t.ok(together.overlay && together.material && together.timed && together.behind);
    t.equal(together.params[2].type, 'sampler2D');
    t.equal(together.code.match(/\bshade\b/g).length, 1);
    t.notOk(parse('vec4 overlay(vec4 a,vec4 b){return a+b;} vec4 shade(Surface s){return overlay(s.color,s.color);}').overlay,
        '不误认已有的混色辅助函数');
    t.throws(() => parse(defaults() + overlay + '\n' + overlay), /第 4 行.*重复/);
    t.throws(() => parse('vec4 overlay(Surface s) { return overlay(s); }'), /递归/);
    t.throws(() => parse('float overlay(Surface s){return 1.;}'), /vec4 overlay/);
    t.throws(() => parse('vec4 overlay(Surface s){return;}'), /返回 vec4/);
    t.throws(() => parse('vec4 overlay(Surface s){return s.color;'), /完整/);
    t.throws(() => parse(defaults() + overlay + deform), /overlay.*deform/);
    t.throws(() => parse('vec2 deform(Surface s){return vec2(sampleOcclusion(s.uv));}'), /遮挡数据/);
    t.throws(() => parse('vec4 shade(Surface s){return vec4(s.occlusion);}'), /遮挡数据/);
    t.throws(() => parse('vec4 overlay(Surface s){ return texture(p_bad,s.uv); }'), /sampler2D/);
    t.throws(() => parse('vec4 overlay(Surface s){ while(true){}return s.color; }'), /while/);
    t.end();
});

test('overlay 只对角色绘制体生效，错误目标不覆盖旧效果，地图切入时暂停', async t => {
    const {vm, rt, hero, stage, cmd, current, manager} = await fixture(t, defaults() + overlay);
    vm.extensionManager.loadExtensionIdSync('gandiUI');
    rt.gameUI.tree().add('button', '卡片');
    cmd('attach');
    const old = current();
    for (const TARGET of ['_ui_', '_world_', '_final_']) {
        cmd('attach', {TARGET});
        t.match(cmd('lastError'), /overlay.*角色/);
        t.equal(current(), old);
    }
    cmd('attachPart', {KIND: '_node_', ID: '卡片'});
    t.match(cmd('lastError'), /overlay.*角色/);
    cmd('attach', {}, stage);
    t.match(cmd('lastError', {}, stage), /overlay.*角色/);
    manager.step();
    t.ok(old.mounted);
    hero.DollyPro = {ID: 0};
    rt.tilemaps.addMap(hero, {name: 'A', cols: 2, rows: 2, layers: ['地面']});
    manager.step();
    t.notOk(old.mounted);
    cmd('attachPart', {KIND: '_layer_', ID: '地面'});
    t.match(cmd('lastError'), /overlay.*地图/);
    cmd('attachPart', {KIND: '_dollyID_', ID: 0});
    t.match(cmd('lastError'), /overlay.*地图/);
    cmd('attach');
    t.match(cmd('lastError'), /overlay.*地图/);
    t.equal(current(), old);
});

test('overlay 的克隆、标签与范围跟踪 drawable，地图分组成员不附加合成', async t => {
    const {rt, hero, cmd, manager, current, clone} = await fixture(t, defaults() + overlay);
    hero.drawableID = 7;
    cmd('attach', {TARGET: '_costume_'});
    const a = clone();
    const b = clone();
    a.drawableID = 8;
    b.drawableID = 9;
    a.DollyPro = {ID: 0, isInGroup: {同伴: true}};
    b.DollyPro = {ID: 1, isInGroup: {同伴: true}};
    cmd('attach', {TARGET: 'id:0', NAME: '单个'});
    cmd('attach', {TARGET: 'tag:同伴', NAME: '群组'});
    cmd('attach', {TARGET: rt.gandiActorsInRadius('_all_', hero, 0, 0, 4096), NAME: '范围'});
    manager.step();
    t.ok(current(a).source.overlay);
    t.same(current(hero, '单个').ids, [8]);
    t.same(current(hero, '群组').ids, [8, 9]);
    t.same(current(hero, '范围').ids, [7, 8, 9]);
    a.setCostume(1);
    b.tilemapState = {entries: [{drawableID: 10}]};
    manager.step();
    t.notOk(current(a).mounted);
    t.notOk(current(b).mounted);
    t.same(current(hero, '群组').ids, [8]);
    t.same(current(hero, '范围').ids, [7, 8]);
    b.tilemapState = null;
    a.DollyPro.isInGroup.同伴 = false;
    rt.disposeTarget(a);
    manager.step();
    t.same(current(hero, '单个').ids, []);
    t.same(current(hero, '群组').ids, [9]);
    t.same(current(hero, '范围').ids, [7, 9]);
});

test('普通 GLSL 热改为 overlay，实例覆盖、共享值与跟随保留，非法修改不覆盖原程序', async t => {
    const {cmd, current, share, hero, clone, load} = await fixture(t, defaults() + shade);
    cmd('attach');
    const a = clone();
    share('#f00', 'color');
    cmd('bindParameter', {MODE: 'x'});
    hero.x = 8;
    cmd('setParameter', {PROP: 'color', VALUE: '#0f0'}, a);
    load('b', defaults() + shade + material + overlay);
    t.ok(current().source.overlay && current().source.material);
    t.equal(current().values.gain, 8);
    t.same(current().values.color, [1, 0, 0]);
    t.same(current(a).values.color, [0, 1, 0]);
    load('c', defaults() + overlay + overlay);
    t.match(cmd('lastError'), /重复.*overlay/);
    t.equal(current().source.assetId, 'b');
    load('d', defaults() + shade);
    t.notOk(current().source.overlay);
    t.equal(cmd('lastError'), '');
});
