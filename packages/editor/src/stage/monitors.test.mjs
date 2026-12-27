import assert from 'node:assert/strict';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles} = await build({
    entryPoints: [fileURLToPath(new URL('./monitors.ts', import.meta.url))],
    bundle: true, write: false, platform: 'node', format: 'cjs', external: ['@/vm/engine', 'react']
});

test('list monitor edits preserve live object identities even with a stale display snapshot', () => {
    const object = new Map([['score', 7]]);
    const nested = [1, 2];
    let value = [object, nested, 3];
    const engine = {vm: {
        runtime: {getTargetForStage: () => ({id: 'stage'}), monitorBlocks: {monitoredVariableId: id => id.slice(2)}},
        getVariableValue: (target, id) => target === 'stage' && id === 'list' ? value : null,
        setVariableValue(target, id, next) {
            assert.deepEqual([target, id], ['stage', 'list']);
            value = next;
            return true;
        }
    }};
    const module = {exports: {}};
    new Function('module', 'require', outputFiles[0].text)(module, id => id === '@/vm/engine' ? {engine} : {});
    const {editListRow} = module.exports;
    const monitor = {id: 'm:list', targetId: null, value: ['[object Map]', '1,2']};
    const before = value;
    assert.equal(editListRow(monitor, {kind: 'add'}), 3);
    assert.equal(before.length, 3);
    assert.equal(value[3], '');
    editListRow(monitor, {kind: 'replace', index: 3, text: 'new'});
    editListRow(monitor, {kind: 'replace', index: 0, text: String(object)});
    editListRow(monitor, {kind: 'remove', index: 2});
    assert.equal(value[0], object);
    assert.equal(value[1], nested);
    assert.equal(value[2], 'new');
    assert.equal(editListRow(monitor, {kind: 'replace', index: 3, text: 'late'}), null);
    assert.equal(value.length, 3);
});
