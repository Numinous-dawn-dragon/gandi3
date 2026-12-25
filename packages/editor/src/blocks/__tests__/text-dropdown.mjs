// Keep menu labels independent from the serialized value and the current edit scene.
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles} = await build({
    entryPoints: [fileURLToPath(new URL('../textDropdown.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false,
    plugins: [{name: 'workspace', setup(plugin) {
        plugin.onResolve({filter: /^(?:@\/vm\/engine|\.\/dynamicCategories|\.\/toolbox)$/},
            () => ({path: 'context', namespace: 'fixture'}));
        plugin.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({
            contents: 'export const engine = {vm: {runtime: globalThis.testRuntime}};' +
                'export const targetIdOfWorkspace = w => w.targetId, targetById = id => id, paletteTarget = () => "palette"'
        }));
    }}]
});
const runtime = globalThis.testRuntime = {scenes: {editingId: 'a'}, getEditingTarget: () => null};
const {installTextDropdown} = await import('data:text/javascript;base64,' +
    Buffer.from(outputFiles[0].contents).toString('base64'));
delete globalThis.testRuntime;
class Dropdown {
    constructor(text, options, type = 'ext_menu_items') {
        this.text_ = text;
        this.menuGenerator_ = options;
        this.sourceBlock_ = {type, workspace: {targetId: 'sprite'}};
    }
    getOptions() { return typeof this.menuGenerator_ === 'function' ? this.menuGenerator_() : this.menuGenerator_; }
    getDisplayText_() { return this.text_; }
    updateTextNode_() { this.drawn = this.text_; }
}
installTextDropdown({FieldTextDropdown: Dropdown});
const fixed = new Dropdown('0', [['Zero', 0], ['Other', 'x']]);
fixed.updateTextNode_();
assert.equal(fixed.drawn, 'Zero');
assert.equal(fixed.getDisplayText_(), 'Zero');
assert.equal(fixed.text_, '0');
fixed.text_ = 'custom:0';
assert.equal(fixed.getDisplayText_(), 'custom:0');
const broken = new Dropdown('x', () => { throw Error('temporarily unavailable'); });
assert.equal(broken.getDisplayText_(), 'x');
assert.deepEqual(broken.getOptions(), []);
let reads = 0;
const options = function () {
    reads++;
    assert.equal(this.getDisplayText_(), '_myself_');
    return [[runtime.scenes.editingId, '_myself_']];
};
for (let i = 0; i < 1000; i++) {
    const item = new Dropdown('_myself_', options, 'gandiPhysics_menu_gandiActors');
    item.updateTextNode_();
    assert.equal(item.drawn, 'a');
    assert.equal(item.getDisplayText_(), 'a');
    assert.equal(item.text_, '_myself_');
}
assert.equal(reads, 1, 'actor list shared while drawing one workspace');
const next = new Dropdown('_myself_', options, 'gandiPhysics_menu_gandiActors');
runtime.scenes.editingId = 'b';
assert.equal(next.getDisplayText_(), 'b');
next.sourceBlock_.workspace.targetId = 'other';
assert.equal(next.getDisplayText_(), 'b');
assert.equal(reads, 3);
await Promise.resolve();
assert.equal(next.getDisplayText_(), 'b');
assert.equal(reads, 4, 'dynamic list is not cached across renders');
next.getOptions();
assert.equal(reads, 5, 'opening a menu always refreshes its choices');
const custom = function () { return [[this.name, 'x']]; };
for (const name of ['one', 'two']) {
    const item = new Dropdown('x', custom);
    item.name = name;
    assert.equal(item.getDisplayText_(), name);
}
console.log('Text dropdown labels, dynamic scopes, recursion and render caching passed');
