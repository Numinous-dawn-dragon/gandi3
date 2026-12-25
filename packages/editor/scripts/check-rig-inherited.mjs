// The selected collider lives above the current object in the costume folder tree.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../src/engine/', import.meta.url));
const bundled = await build({
    stdin: {contents: "export * as objects from './objects'; export * from './registry';", resolveDir: root},
    bundle: true, platform: 'node', format: 'esm', write: false,
    plugins: [{name: 'rig-host', setup(b) {
        b.onResolve({filter: /^(@\/|react$)/}, args => ({path: args.path, namespace: 'host'}));
        b.onLoad({filter: /.*/, namespace: 'host'}, () => ({contents: `
            export const t=x=>x, listPlugins=()=>[], listAssetFolders=()=>[], enginePath=x=>x,
                engine={}, targetById=()=>globalThis.rigTarget, costumeKey=c=>c.name, pushUndoBarrier=()=>{},
                useSyncExternalStore=()=>{}, toast={};
        `}));
    }}]
});
globalThis.window = {};
globalThis.requestAnimationFrame = fn => setImmediate(fn);
globalThis.cancelAnimationFrame = clearImmediate;
const {objects, addObjectSection, toolContexts} = await import('data:text/javascript;base64,' +
    Buffer.from(bundled.outputFiles[0].contents).toString('base64'));
globalThis.rigTarget = {id: 'hero', extensionStorage: {[objects.STORE_KEY]: {
    v: 1, marks: ['hero', 'hero//walk'], objects: {
        hero: {items: {collision: [{id: 'body', width: 10, height: 12}]}},
        'hero//walk': {items: {collision: [{id: 'foot', width: 3}]}}
    }
}}};
addObjectSection('test', {id: 'collision', many: true});
const obj = objects.objectById('hero', 'hero//walk');
const tool = {id: 'box', section: 'collision'};
const read = () => toolContexts(tool, obj, 'hero//walk//1', id => id === 'body', undefined, 'body');
const initial = read();
assert.equal(initial[0].data.width, 10);
assert.equal(read(), initial);
objects.beginBatch('resize');
initial[0].set({width: 24});
assert.equal(read()[0].data.width, 24);
read()[0].set({height: 32, dx: 4});
assert.equal(read()[0].data.height, 32);
assert.equal(read()[0].data.dx, 4);
assert.equal(read()[1], initial[1]);
objects.endBatch();
assert.equal(read()[0].selected, true);
console.log('Inherited collider updates while selected, including during a drag batch');
