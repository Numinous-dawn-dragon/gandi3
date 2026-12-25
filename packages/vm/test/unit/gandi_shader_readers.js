const {test} = require('tap');
const path = require('path');
const makeTestVM = require('../fixtures/make-test-vm');
const {readFileToBuffer} = require('../fixtures/readProjectFile');
const {bindingOf, sample} = require('../../src/extensions/gandi_shader/live');

if (typeof global.document === 'undefined') global.document = {hidden: true};

const fixture = async t => {
    const vm = makeTestVM();
    t.teardown(() => vm.quit());
    await vm.loadProject(readFileToBuffer(path.resolve(__dirname, '../fixtures/default.sb3')));
    for (const id of ['gandiShader', 'gandiInput', 'gandiAnimation', 'gandiScene', 'gandiUI', 'gandiTilemap']) {
        if (!vm.extensionManager.isExtensionLoaded(id)) vm.extensionManager.loadExtensionIdSync(id);
    }
    const rt = vm.runtime;
    rt.gameShaders.clock = {delta: () => 1 / 60};
    const hero = rt.targets.find(target => !target.isStage);
    const m = {owner: hero};
    const track = (opcode, params = {}, fields = {}) => {
        const blocks = {
            bind: {opcode: 'gandiShader_bindParameter', inputs: {INPUT: {block: 'reader'}}},
            reader: {opcode, fields: {}, inputs: {}}
        };
        for (const [name, value] of Object.entries(fields)) blocks.reader.fields[name] = {name, value};
        for (const [name, value] of Object.entries(params)) {
            blocks[name] = {opcode: 'text', fields: {TEXT: {value}}, inputs: {}, shadow: true};
            blocks.reader.inputs[name] = {name, block: name, shadow: name};
        }
        const util = {target: hero, thread: {peekStack: () => 'bind', blockContainer: {getBlock: id => blocks[id]}}};
        const binding = bindingOf(rt, util, {MODE: 'auto'});
        return () => sample(rt, m, binding);
    };
    return {rt, hero, vm, track};
};

test('Shader reads actual scene, UI, input, tilemap and combat states without event threads', async t => {
    const {rt, hero, track} = await fixture(t);
    const has = track('gandiScene_hasParam', {KEY: 'sun'});
    const read = track('gandiScene_getParam', {KEY: 'sun'});
    const current = track('gandiScene_currentScene');
    t.equal(current(), rt.scenes.current().name);
    t.equal(track('gandiScene_isCurrent', {SCENE: current()})(), true);
    t.equal(track('gandiScene_sceneExists', {SCENE: 'missing'})(), false);
    t.equal(has(), false);
    rt.scenes.params.sun = 0.35;
    t.equal(has(), true);
    t.equal(read(), 0.35);
    rt.scenes.params.sun = 0.6;
    t.equal(read(), 0.6);
    t.equal(track('gandiInput_actionIs', {ACTION: 'missing'}, {STATE: 'held'})(), false);
    t.equal(track('gandiAnimation_combatValue', {}, {PROP: 'remaining'})(), 0);
    t.equal(track('gandiTilemap_isSeen', {}, {SEEN: 'visible'})(), true);
    t.equal(track('gandiTilemap_isTagAtCell', {COL: 0, ROW: 0, TAG: 'water'})(), false);
    const exists = track('gandiUI_exists', {ID: 'panel'});
    t.equal(exists(), false);
    const ui = rt.ext_gandiUI.ui;
    const node = ui.add('panel', 'panel', ui.root);
    t.equal(exists(), true);
    ui.remove(node);
    t.equal(exists(), false);
    t.equal(hero.tilemapHit, undefined);
});

test('Event payloads, hit memoization, map mutation and random values cannot be replayed', async t => {
    const {track} = await fixture(t);
    for (const op of ['gandiTilemap_isTile', 'gandiTilemap_isAgainst', 'gandiTilemap_isTouchingTile',
        'gandiTilemap_hitTileValue', 'gandiUI_itemData', 'gandiUI_event', 'gandiUI_created', 'gandiUI_result',
        'gandiPhysics_hitValue', 'gandiParticles_notifyValue', 'operator_random', 'GandiKamera_getX']) {
        t.throws(() => track(op), /不能持续跟随/, op);
    }
    t.throws(() => track('gandiAnimation_combatValue', {}, {PROP: 'targetId'}), /不能持续跟随/);
    t.throws(() => track('gandiAnimation_combatValue', {PROP: 'targetId'}, {PROP: 'remaining'}), /不能持续跟随/);
});

for (const compiled of [false, true]) {
    test('Scene Boolean stays live after binding, compiler=' + compiled, async t => {
        const {vm, rt, hero} = await fixture(t);
        vm.setCompilerOptions({enabled: compiled});
        const call = (name, args = {}) => rt.getOpcodeFunction('gandiShader_' + name)(
            {NAME: 'a', PROP: 'strength', ...args}, {target: hero, stackFrame: {}});
        call('attach', {TARGET: '_myself_', SOURCE: 'flash'});
        const create = (id, opcode, parent, inputs, fields, shadow = false) => {
            hero.blocks.createBlock({id, opcode, parent, inputs, fields, shadow, topLevel: !parent, next: null});
            return {name: id, block: id, shadow: shadow ? id : null};
        };
        const text = (name, value, parent = 'bind') =>
            create(name, 'text', parent, {}, {TEXT: {name: 'TEXT', value}}, true);
        const reader = create('INPUT', 'gandiScene_hasParam', 'bind', {KEY: text('KEY', 'rain', 'INPUT')}, {});
        create('bind', 'gandiShader_bindParameter', null, {
            NAME: text('NAME', 'a'), PROP: text('PROP', 'strength'), INPUT: reader
        }, {MODE: {name: 'MODE', value: 'auto'}});
        const thread = rt._pushThread('bind', hero);
        rt._step();
        t.equal(thread.isCompiled, compiled);
        t.equal(call('lastError'), '');
        t.equal(call('isBound'), true);
        const value = () => rt.gameShaders.get(hero, 'a').values.strength;
        t.equal(value(), 0);
        rt.scenes.params.rain = 'yes';
        rt.gameShaders.clock.delta = () => 0;
        rt.gameShaders.step();
        t.equal(value(), 0, 'frozen scene holds the sampled value');
        rt.gameShaders.clock.delta = () => 1 / 60;
        rt.gameShaders.step();
        t.equal(value(), 1);
        delete rt.scenes.params.rain;
        rt.gameShaders.step();
        t.equal(value(), 0);
    });
}
