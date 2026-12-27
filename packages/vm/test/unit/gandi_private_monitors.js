const test = require('tap').test;
const Runtime = require('../../src/engine/runtime');
const Sprite = require('../../src/sprites/sprite');
const sb3 = require('../../src/serialization/sb3');
const Data = require('../../src/blocks/scratch3_data');

const setup = () => {
    const runtime = new Runtime();
    const targets = ['Stage', 'Module', 'Caller'].map((name, index) => {
        const sprite = new Sprite(null, runtime);
        sprite.name = name;
        const target = sprite.createClone();
        target.isStage = index === 0;
        runtime.targets.push(target);
        if (index) {
            target.createVariable('v', name, '');
            target.createVariable('l', name, 'list');
            target.variables.v.value = index;
            target.variables.l.value = [index];
        }
        return target;
    });
    return {runtime, targets, data: new Data(runtime)};
};

test('private monitors with identical variable IDs follow the calling sprite', t => {
    const {runtime, targets: [, a, b], data} = setup();
    const blocks = runtime.monitorBlocks;
    for (const target of [a, b]) {
        data.showVariable({VARIABLE: {id: 'v'}}, {target});
        data.showList({LIST: {id: 'l'}}, {target});
    }
    const state = () => runtime.getMonitorState();
    t.equal(state().size, 4);
    runtime._step();
    for (const id of ['v', 'l']) {
        const first = blocks.variableMonitorId(id, a);
        const second = blocks.variableMonitorId(id, b);
        t.not(first, second);
        t.equal(blocks.monitoredVariableId(second), id);
        t.same(state().get(first).value, a.variables[id].value);
        t.same(state().get(second).value, b.variables[id].value);
        blocks.changeBlock({id, element: 'checkbox', target: b, value: false});
        t.ok(state().get(first).visible);
        t.notOk(state().get(second).visible);
    }
    const saved = sb3.serializeMonitors(state(), runtime, new Set());
    t.same(saved.map(m => m.id), ['v', 'l', 'v', 'l']);
    const copy = setup();
    for (const m of saved) sb3.deserializeMonitor(m, copy.runtime, copy.targets, {extensionIDs: new Set()});
    t.equal(copy.runtime.getMonitorState().size, 4);
    const caller = copy.targets[2];
    const id = copy.runtime.monitorBlocks.variableMonitorId('v', caller);
    t.notOk(copy.runtime.getMonitorState().get(id).visible);
    t.equal(copy.runtime.monitorBlocks.monitoredVariableId(id), 'v');
    b.renameVariable('v', 'changed');
    t.equal(state().get(blocks.variableMonitorId('v', b)).params.VARIABLE, 'changed');
    t.equal(state().get('v').params.VARIABLE, 'Module');
    a.deleteVariable('v');
    t.notOk(state().has('v'));
    t.ok(state().has(blocks.variableMonitorId('v', b)));
    t.end();
});
