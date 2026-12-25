const {test} = require('tap');
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const Scene = require('../../src/extensions/gandi_scene');
const Tilemap = require('../../src/extensions/gandi_tilemap');
const UI = require('../../src/extensions/gandi_ui');
const Animation = require('../../src/extensions/gandi_animation');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const load = async t => {
    const vm = makeTestVM();
    t.teardown(() => vm.quit());
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    const rt = vm.runtime;
    const hero = rt.targets.find(target => !target.isStage);
    const stage = rt.getTargetForStage();
    // 和多莉 Pro 的真实登记结构相同。测试中故意让登记表晚于删除、改名和退组事件。
    const table = Object.create(null);
    const groups = Object.create(null);
    const register = (target, id, ...tags) => {
        const isInGroup = Object.create(null);
        target.DollyPro = {ID: id, isInGroup, extraData: Object.create(null)};
        table[id] = target;
        for (const tag of tags) {
            isInGroup[tag] = true;
            if (!groups[tag]) groups[tag] = [];
            groups[tag].push(String(id));
        }
        return target;
    };
    const clone = (id, ...tags) => {
        const target = hero.makeClone();
        rt.addTarget(target);
        return register(target, id, ...tags);
    };
    rt['ext_witCat.dollyPro'] = {IDtoTargets: table, groupsOfClones: groups};
    register(hero, 'hero');
    return {vm, rt, hero, stage, table, groups, clone, register};
};

test('单选不猜测多成员分组，批量按真实分组，碰撞按角色也包括该角色的克隆', async t => {
    const {hero, stage, clone, table, rt} = await load(t);
    const a = clone('0', '敌人', '火', '__proto__');
    const b = clone(hero.getName(), '敌人', '冰');
    t.equal(rt.resolveGandiTarget(0, hero), a);
    t.equal(rt.resolveGandiTarget('id:0', hero), a);
    t.equal(rt.resolveGandiTarget('tag:火', hero), a);
    t.equal(rt.resolveGandiTarget('冰', hero), b);
    t.equal(rt.resolveGandiTarget('tag:__proto__', hero), a);
    t.equal(rt.resolveGandiTarget('tag:toString', hero), null);
    t.equal(rt.resolveGandiTarget('tag:敌人', hero), null);
    t.same(rt.resolveGandiTargets('敌人', hero, 'tag').map(rt.gandiTargetId), ['0', hero.getName()]);
    t.equal(rt.resolveGandiTarget(hero.getName(), hero), hero);
    t.equal(rt.resolveGandiTarget(hero.getName(), hero, 'id'), b);
    t.equal(rt.resolveGandiTarget('id:' + hero.getName(), hero), b);
    t.equal(rt.resolveGandiTarget('name:' + hero.getName(), hero), hero);
    t.equal(rt.resolveGandiTargets(hero.getName(), hero).length, 1);
    t.ok(rt.matchesGandiTarget(a, hero.getName(), b));
    t.ok(rt.matchesGandiTarget(a, 'tag:敌人', b));
    t.notOk(rt.matchesGandiTarget(a, '冰', b, 'tag'));
    t.equal(rt.resolveGandiTarget('_myself_', a), a);
    t.equal(rt.resolveGandiTarget('_original_', a), hero);
    t.equal(rt.resolveGandiTarget('_myself_', stage), null);
    t.equal(rt.resolveGandiTarget(stage.id, a), null);
    t.equal(rt.gandiTargetKind('id:boss'), 'id');
    t.equal(rt.gandiTargetKind('tag:boss'), 'tag');
    t.equal(rt.gandiTargetKind('name:boss'), 'name');
    t.equal(rt.gandiTargetKind(0), 'auto');
    delete a.DollyPro.isInGroup.敌人;
    t.equal(rt.resolveGandiTarget('tag:敌人', hero), b);
    a.DollyPro.ID = 'new';
    table.new = a;
    t.equal(rt.resolveGandiTarget('id:0', hero), null);
    t.equal(rt.resolveGandiTarget('id:new', hero), a);
    t.equal(rt.resolveGandiTarget(a.id, hero), a);
    a.DollyPro.isDeleting = true;
    t.equal(rt.resolveGandiTarget('new', hero, 'id'), null);
    t.notOk(rt.matchesGandiTarget(a, hero.getName(), hero));
    delete a.DollyPro.isDeleting;
    rt.disposeTarget(a);
    t.equal(rt.resolveGandiTarget('new', hero, 'id'), null);
    const replacement = clone('new');
    t.equal(rt.resolveGandiTarget('new', hero, 'id'), replacement);
});

test('按发起者场景或当前线程场景解析，共享目标可见，另一个场景的同名对象不可见', async t => {
    const {hero, rt, clone, vm, register} = await load(t);
    await vm.duplicateSprite(hero.id);
    const other = rt.targets.find(target => !target.isStage && target !== hero);
    const local = clone('local', 'any');
    const shared = clone('shared', 'any');
    shared.sceneId = '*';
    other.sceneId = 'background';
    other.sprite.name = hero.getName();
    register(other, 'next', 'any');
    t.equal(rt.resolveGandiTarget(hero.getName(), hero), hero);
    t.equal(rt.resolveGandiTarget(hero.getName(), other), other);
    t.equal(rt.resolveGandiTarget('next', hero, 'id'), null);
    t.equal(rt.resolveGandiTarget('local', other, 'id'), null);
    t.equal(rt.resolveGandiTarget('shared', other, 'id'), shared);
    t.same(rt.resolveGandiTargets('tag:any', hero).map(rt.gandiTargetId), ['local', 'shared']);
    t.same(rt.resolveGandiTargets('tag:any', other).map(rt.gandiTargetId), ['shared', 'next']);
    t.notOk(rt.matchesGandiTarget(local, 'tag:any', other));
    rt.withSceneContext({id: 'background'}, () => {
        t.equal(rt.resolveGandiTarget('id:local'), null);
        t.equal(rt.resolveGandiTarget('id:next'), other);
    });
    t.equal(rt.resolveGandiTarget('id:next'), null);
    shared.sprite.sceneSet = new Set(['background']);
    t.equal(rt.resolveGandiTarget('shared', hero, 'id'), null);
    t.equal(rt.resolveGandiTarget('shared', other, 'id'), shared);
});

test('没有扩展登记实例时兼容字段，改名、改组和删除后不沿用旧缓存', async t => {
    const {rt, hero, clone} = await load(t);
    delete rt['ext_witCat.dollyPro'];
    const a = clone(0, 'A');
    t.equal(rt.resolveGandiTarget(0, hero), a);
    t.equal(rt.resolveGandiTarget('tag:A', hero), a);
    a.DollyPro.ID = 'abc';
    t.equal(rt.resolveGandiTarget(0, hero), null);
    t.equal(rt.resolveGandiTarget('id:abc', hero), a);
    delete a.DollyPro.isInGroup.A;
    t.equal(rt.resolveGandiTarget('tag:A', hero), null);
    rt.disposeTarget(a);
    t.equal(rt.resolveGandiTarget('id:abc', hero), null);
});

test('跟随绑定只保存原生身份，多莉接管 getTargetById 不会重定向，删除后清除', async t => {
    const {hero, rt, clone} = await load(t);
    const a = clone('pilot', 'leader');
    const b = clone('decoy');
    a.setXY(30, 75);
    rt.setFollowTarget(hero, 'tag:leader', 2, -4, 'position', 'detach');
    t.same([hero.x, hero.y], [32, 71]);
    a.setXY(55, 32);
    const original = rt.getTargetById;
    rt.getTargetById = id => id === a.id ? b : original.call(rt, id);
    rt.stepFollowTargets();
    t.same([hero.x, hero.y], [57, 28]);
    rt.getTargetById = original;
    rt.disposeTarget(a);
    t.notOk(rt._followBindings.has(hero.id));
});

test('地图位置、图层锚点、克隆来源及场景搬移共用选择器，场景只搬原件', async t => {
    const {hero, rt, clone, register, vm} = await load(t);
    const tilemap = rt.ext_gandiTilemap || new Tilemap(rt);
    const scene = rt.ext_gandiScene || new Scene(rt);
    const menus = tilemap.getInfo().menus;
    for (const key of ['whos', 'sprites', 'targets', 'mapSprites']) t.ok(menus[key].acceptReporters);
    t.ok(scene.getInfo().menus.spritesOrMyself.acceptReporters);
    const a = clone('0', 'enemy');
    a.setXY(56, 87);
    const util = {target: hero};
    t.same(tilemap._whoPoint(util, 0), [56, 87]);
    t.same(tilemap._whoPoint(util, 'tag:enemy'), [56, 87]);
    t.equal(tilemap._sprite(util, 'id:0'), a);
    t.equal(tilemap._sprite({target: a}, hero.getName()), a);
    t.equal(tilemap._sprite({target: a}, 'name:' + hero.getName()), hero);
    t.equal(scene._spriteFromMenu('id:0', util), null);
    t.equal(scene._spriteFromMenu('id:hero', util), hero);
    await vm.duplicateSprite(hero.id);
    const world = rt.targets.find(target => !target.isStage && target.isOriginal && target !== hero);
    register(world, 'ground', 'map');
    rt.tilemaps.addMap(world, {name: 'room', cols: 4, rows: 4, tileWidth: 16, tileHeight: 16, layers: ['land']});
    tilemap.useMap({SPRITE: 'tag:map'}, util);
    t.equal(hero.tilemapUse, world);
    clone('second', 'enemy');
    t.equal(tilemap._whoPoint(util, 'tag:enemy'), null);
    tilemap.useMap({SPRITE: 'tag:enemy'}, util);
    t.equal(hero.tilemapUse, world);
    let anchor;
    rt.tilemaps.moveLayer = (map, layer, where, other) => {
        anchor = other;
    };
    tilemap.moveLayer({LAYER: 'land', SPRITE: 'id:0', WHERE: 'front'}, util);
    t.equal(anchor, a);
    t.equal(scene._spriteFromMenu('tag:map', util), world);
    world.sprite.name = 'id:0';
    t.ok(tilemap.mapSpriteMenu().some(item => item.value === 'name:id:0'));
    t.equal(tilemap._sprite(util, 'name:id:0'), world);
    t.equal(tilemap._sprite(util, 'id:0'), a);
    t.equal(scene._spriteFromMenu('name:id:0', util), world);
});

test('UI 读指定克隆的当前位置和造型，数字零不回退到自己，删除后清空', async t => {
    const {hero, rt, clone} = await load(t);
    const a = clone('0', 'leader');
    a.currentCostume = 1;
    a.setXY(40, -12);
    const api = new UI(rt);
    const ui = rt.gameUI.tree();
    const n = ui.add('image', 'avatar');
    rt.gameUI.assetPicture = (_, costume) => costume || null;
    api.set({ID: 'avatar', KEY: 'follow', VALUE: 'tag:leader'});
    api.costume({ID: 'avatar', SPRITE: 0, IMAGE: '', SLICE: 0}, {target: hero});
    api.mask({ID: 'avatar', MASK: 'alpha', SPRITE: 0, IMAGE: ''}, {target: hero});
    api.skin({ID: 'avatar', PART: 'hoverImage', SPRITE: 0, IMAGE: hero.sprite.costumes[0].name}, {target: hero});
    ui.step(0);
    t.equal(n.p.sprite, '0');
    t.equal(n.p.maskSprite, '0');
    t.equal(n.image, a.sprite.costumes[1]);
    t.equal(n.mask, a.sprite.costumes[1]);
    t.equal(n.skins.hoverImage, hero.sprite.costumes[0]);
    t.same(ui.position(n), [40, -12]);
    t.equal(api.icon({SPRITE: 0, IMAGE: 'a'}, {target: hero}), '{icon:0/a}');
    api.set({ID: 'avatar', KEY: 'follow', VALUE: '_myself_'}, {target: a});
    ui.step(0);
    t.same(ui.position(n), [40, -12]);
    rt.disposeTarget(a);
    ui.step(0);
    t.notOk(n.image);
    t.notOk(n.world);
});

test('一次命中两只同名克隆，各事件读取各自的对方 ID，帽子外读取最近一次', async t => {
    const {hero, rt, clone} = await load(t);
    const action = new Animation(rt);
    const events = [];
    const a = clone('left');
    const b = clone('right');
    const start = rt.startHats;
    rt.startHats = (opcode, fields, owner, params) => events.push(params);
    rt.animation.combat.emit(hero, a, 'hit', 10, 20);
    rt.animation.combat.emit(hero, b, 'hit', 30, 40);
    rt.startHats = start;
    const read = hatParam => action.combatValue({PROP: 'targetId'}, {target: hero, thread: {hatParam}});
    t.equal(events[0].OTHER, hero.getName());
    t.equal(events[1].OTHER, hero.getName());
    t.equal(rt.resolveGandiTarget(read(events[0]), hero), a);
    t.equal(rt.resolveGandiTarget(read(events[1]), hero), b);
    t.equal(read(), 'right');
});

test('范围选择按角色中心，重用时只保留原场景同一批仍存活的对象', async t => {
    const {rt, hero, stage, clone} = await load(t);
    hero.setXY(0, 0);
    const a = clone(0, '敌');
    const b = clone('b', '敌');
    const c = clone('c', '敌');
    a.setXY(3, -4);
    b.setXY(5, 0);
    c.setXY(-8, 0);
    const radius = (v, r, objects = false) => rt.gandiActorsInRadius(v, stage, 0, 0, r, objects);
    const ids = value => rt.resolveGandiTargets(value, stage).map(o => o.id);
    const snapshot = radius('tag:敌', 5);
    t.equal(rt.gandiTargetKind(snapshot), 'actors');
    t.same(ids(snapshot), [a.id, b.id]);
    t.same(ids(radius('_all_', 5)), [hero.id, a.id, b.id]);
    t.same(radius('_all_', 5, true).map(o => o.id), [hero.id, a.id, b.id]);
    t.same(ids(radius(0, 5)), [a.id]);
    t.same(ids(radius('_all_', 0)), [hero.id]);
    t.same(ids(radius('_all_', -1)), []);
    t.same(ids(radius('', 8)), []);
    t.same(ids('actors:bad'), []);
    t.equal(rt.resolveGandiTarget(snapshot, stage), null);
    t.ok(rt.matchesGandiTarget(a, snapshot, stage));
    t.notOk(rt.matchesGandiTarget(c, snapshot, stage));
    b.setXY(99, 0);
    c.setXY(0, 0);
    a.DollyPro.isInGroup.敌 = false;
    t.same(ids(snapshot), [a.id, b.id], '移出范围、标签变化不重选');
    t.same(ids(radius(snapshot, 5)), [a.id], '快照可继续筛选');
    t.same(rt.resolveGandiTargets(snapshot, {sceneId: 'other'}), []);
    const old = b.id;
    rt.disposeTarget(b);
    const replacement = hero.makeClone();
    replacement.id = old;
    rt.addTarget(replacement);
    t.equal(rt.resolveGandiTarget(snapshot, stage), a, '重用原生 ID 的新对象不能冒充旧成员');
    t.notOk(rt.matchesGandiTarget(replacement, snapshot, stage));
    a.sceneId = 'other';
    t.same(ids(snapshot), []);
    t.equal(require('../../src/engine/gandi-targets').nameToken(snapshot), 'name:' + snapshot);
});

test('可选作用对象从 VM 声明贯通动态菜单、舞台、各扩展和等待帧', async t => {
    const {vm, rt, stage, hero, clone} = await load(t);
    const a = clone(0, '队');
    const b = clone('2', '队');
    const gone = clone('gone', '队');
    const away = clone('away', '别处');
    away.sceneId = 'other';
    for (const ext of ['gandiAnimation', 'gandiScene', 'gandiTilemap', 'gandiUI', 'gandiShader']) {
        vm.extensionManager.loadExtensionIdSync(ext);
    }
    const info = id => rt._blockInfo.find(i => i.id === id);
    const block = (id, op) => info(id).blocks.find(bi => bi.info?.opcode === op).info;
    const menu = info('gandiAnimation').menuInfo.gandiActors;
    t.ok(menu.acceptReporters && menu.isTypeable);
    const category = info('gandiAnimation');
    const editable = rt._buildMenuForScratchBlocks('gandiActors', menu, category).json;
    const regular = rt._buildMenuForScratchBlocks('gandiActors', {...menu, isTypeable: false}, category).json;
    t.equal(editable.args0[0].type, 'field_textdropdown');
    t.equal(regular.args0[0].type, 'field_dropdown');
    for (const prop of ['colour', 'colourSecondary', 'colourTertiary', 'colourGradient', 'outputShape', 'output']) {
        t.same(editable[prop], regular[prop], prop + ' follows the regular reporter menu');
    }
    const values = menu.items().map(pair => pair[1]);
    t.same(values.slice(0, 2), ['_myself_', '_original_']);
    t.ok(values.includes('id:0') && values.includes('tag:队'));
    t.notOk(values.includes('id:away') || values.includes('tag:别处'));
    for (const [id, opcode] of [['gandiAnimation', 'setFrame'], ['gandiTilemap', 'walkToXY'],
        ['gandiScene', 'restoreCostume'], ['gandiUI', 'myBadge'], ['gandiShader', 'getParameter']]) {
        const meta = block(id, opcode);
        t.notOk(meta.filter);
        const spec = meta.expandable[0];
        t.same([spec.min, spec.start, spec.max, spec.names, spec.defaults.AS], [0, 0, 1, ['AS'], ['_myself_']]);
        t.same(spec.members[1].shadow, {type: id + '_menu_gandiActors', field: 'gandiActors'});
    }
    t.notOk(block('gandiAnimation', 'whenCombat').expandable);
    t.same(block('gandiShader', 'attach').expandable[0].names, ['KEY', 'VALUE']);
    t.notOk(block('gandiUI', 'create').expandable);
    const call = (opcode, args, util) => rt.getOpcodeFunction('gandiAnimation_' + opcode)(args, util);
    const log = [];
    const anim = rt.animation;
    anim.setFrame = (target, val) => log.push([target.id, val]);
    anim.paramValue = actor => actor.id;
    anim.inState = actor => actor === b;
    call('setFrame', {VALUE: 1}, {target: stage});
    call('setFrame', {VALUE: 2}, {target: a});
    call('setFrame', {VALUE: 3, AS1: ''}, {target: a});
    call('setFrame', {VALUE: 4, AS1: '_original_'}, {target: a});
    call('setFrame', {VALUE: 5, AS1: 'tag:队'}, {target: stage});
    t.same(log, [[a.id, 2], [hero.id, 4], [a.id, 5], [b.id, 5], [gone.id, 5]]);
    t.equal(call('paramValue', {AS1: 'tag:队'}, {target: stage}), '');
    t.equal(call('paramValue', {AS1: 0}, {target: stage}), a.id);
    t.equal(call('isInState', {AS1: 'tag:队'}, {target: stage}), true);
    t.equal(call('isInState', {AS1: ''}, {target: a}), false);
    const starts = [];
    const polls = [];
    const done = new Set();
    anim.waitMark = target => ({id: target.id});
    anim.play = target => starts.push(target.id);
    anim.finishedOnce = (target, name, mark) => {
        polls.push([target.id, name, mark.id]);
        return done.has(target);
    };
    let yields = 0;
    const util = {target: stage, thread: {target: stage}, stackFrame: {}, yield: () => yields++};
    call('playAndWait', {AS1: 'tag:队', NAME: 'run'}, util);
    rt.disposeTarget(gone);
    clone('new', '队');
    done.add(a);
    call('playAndWait', {AS1: 'tag:队', NAME: 'changed'}, util);
    done.add(b);
    call('playAndWait', {AS1: 'tag:队', NAME: 'changed'}, util);
    t.same(starts, [a.id, b.id, gone.id]);
    t.same(polls, [[a.id, 'run', a.id], [b.id, 'run', b.id], [b.id, 'run', b.id]]);
    t.equal(yields, 2);
    t.equal(util.thread.target, stage);
    t.equal(util.target, stage);
    t.same(Reflect.ownKeys(util.stackFrame), []);
});


for (const compiled of [false, true]) {
    test('作用对象按调用者求值，等待全部成员，模板不可绕开分发 ' + (compiled ? '编译' : '解释'), async t => {
        const {vm, rt, hero, clone} = await load(t);
        const a = clone(0, '队');
        const b = clone('另一个', '队');
        hero.x = 17;
        a.x = -20;
        b.x = -30;
        const ticks = [];
        const read = [];
        const owners = [];
        const ext = {
            getInfo: () => ({id: 'probeActors', name: 'probeActors', blocks: [
                {opcode: 'waitFor', blockType: 'command', targetable: true, text: 'wait for [X]',
                    arguments: {X: {type: 'number'}}},
                {opcode: 'read', blockType: 'reporter', targetable: true, text: 'read',
                    compile: {js: '900', returns: 'number'}}
            ]}),
            waitFor ({X}, util) {
                const n = util.stackFrame.n = (util.stackFrame.n || 0) + 1;
                ticks.push([util.target.id, X, n]);
                owners.push(util.gandiOwner === hero && util.thread.target === hero);
                if (n <= (util.target === a ? 1 : 2)) util.yieldTick();
            },
            read (args, util) {
                read.push(util.target.id);
                return util.target.x;
            }
        };
        vm.extensionManager.registerExtension('probeActors', ext);
        const link = name => ({name, block: name, shadow: null});
        const put = (id, opcode, parent, next = null, inputs = {}, fields = {}) =>
            hero.blocks.createBlock({id, opcode, parent, next, inputs, fields, topLevel: !parent, shadow: false});
        put('wait', 'probeActors_waitFor', null, 'set', {X: link('getX'), AS1: link('group')});
        put('getX', 'motion_xposition', 'wait');
        put('group', 'text', 'wait', null, {}, {TEXT: {name: 'TEXT', value: 'tag:队'}});
        put('set', 'motion_sety', 'wait', null, {Y: link('remote')});
        put('remote', 'probeActors_read', 'set', null, {AS1: link('id0')});
        put('id0', 'probeActors_menu_gandiActors', 'remote', null, {}, {gandiActors: {name: 'gandiActors', value: 'id:0'}});
        vm.setCompilerOptions({enabled: compiled});
        const thread = rt._pushThread('wait', hero);
        rt._step();
        t.equal(thread.isCompiled, compiled);
        t.equal(ticks.length, 2);
        hero.x = 35;
        rt._step();
        t.same(read, []);
        rt._step();
        t.same(ticks, [[a.id, 17, 1], [b.id, 17, 1], [a.id, 17, 2], [b.id, 17, 2], [b.id, 17, 3]]);
        t.same(read, [a.id]);
        t.equal(hero.y, a.x);
        t.ok(owners.every(Boolean));
        t.equal(thread.target, hero);
    });
}

test('远程调用保留独立的异步视图，命令等待最后一个 Promise', async t => {
    const {vm, rt, hero, clone} = await load(t);
    const a = clone(0, '队');
    const b = clone('b', '队');
    const resume = [];
    const seen = [];
    vm.extensionManager.registerExtension('asyncActors', {
        getInfo: () => ({id: 'asyncActors', blocks: [
            {opcode: 'async', blockType: 'command', targetable: true, text: 'async'}
        ]}),
        async async (args, u) {
            await new Promise(resolve => resume.push(resolve));
            seen.push([u.target.id, u.thread.target.id, u.gandiOwner.id]);
        }
    });
    const util = {target: hero, thread: {target: hero}, stackFrame: {}};
    const done = rt.getOpcodeFunction('asyncActors_async')({AS1: 'tag:队'}, util);
    t.equal(resume.length, 2);
    util.thread = {target: a};
    util.target = a;
    resume[1]();
    await Promise.resolve();
    t.same(seen, [[b.id, hero.id, hero.id]]);
    resume[0]();
    await done;
    t.same(seen, [[b.id, hero.id, hero.id], [a.id, hero.id, hero.id]]);
});

