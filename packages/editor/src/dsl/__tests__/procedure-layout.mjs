import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const get = (blocks, opcode) => Object.values(blocks).find(b => b.opcode === opcode);
const compile = (src, baseBlocks) => {
    const result = compileDsl(src, {baseBlocks});
    assert.deepEqual(result.diagnostics, []);
    return result.blocks;
};
const print = blocks => printDsl(blocks, false, {}, {}, undefined, {}, {anchors: true});
const src = `when.flagclicked(() => { call["Launch %s %s %s"]("Go", "Up", "#0088FF"); });
@row(tint) @row(direction, "Path, \\"route\\"") @foldRows
@menu(direction, ["Up", "Down"]) @colour(tint)
define("Launch %s %s %s", (name, direction, tint) => {});`;
const first = compile(src);
const proto = get(first, 'procedures_prototype');
const call = get(first, 'procedures_call');
const ids = JSON.parse(proto.mutation.argumentids);
assert.equal(ids.length, 3);
assert.deepEqual(JSON.parse(proto.mutation.argumentoptions), [null, ['Up', 'Down'], {type: 'colour'}]);
assert.equal(call.mutation.blocklayout, proto.mutation.blocklayout, 'a call before the definition gets the layout');
assert.deepEqual(JSON.parse(proto.mutation.blocklayout), {
    rows: [{before: ids[1], label: 'Path, "route"'}, {before: ids[2]}], collapsed: true
});
call.mutation.gandiview = 'compact';
const text = print(first);
assert.match(text, /@row\(direction,/);
assert.match(text, /@row\(tint\)/);
assert.match(text, /@foldRows/);
const again = compile(text, first);
assert.equal(get(again, 'procedures_call').mutation.gandiview, 'compact');
assert.deepEqual(again, first);
const reordered = compile(text.replace('(name, direction, tint)', '(tint, direction, name)')
    .replace('"Go", "Up", "#0088FF"', '"#0088FF", "Up", "Go"'), first);
const after = get(reordered, 'procedures_prototype').mutation;
assert.deepEqual(JSON.parse(after.argumentids), [ids[2], ids[1], ids[0]]);
assert.deepEqual(JSON.parse(after.blocklayout).rows, [{before: ids[2]}, {before: ids[1], label: 'Path, "route"'}]);
const flat = compile(text.replace(/@row\([^)]*\)|@foldRows/g, ''), first);
for (const opcode of ['procedures_call', 'procedures_prototype']) {
    assert.equal(get(flat, opcode).mutation.blocklayout, undefined);
}
assert.equal(get(flat, 'procedures_call').mutation.gandiview, 'compact');
assert.deepEqual(get(flat, 'procedures_prototype').mutation.argumentoptions, proto.mutation.argumentoptions);
const legacy = compile('define("Launch %s", (x) => {});');
assert.equal(get(legacy, 'procedures_prototype').mutation.blocklayout, undefined);
for (const invalid of [
    '@row(x) when.flagclicked(() => {});',
    '@row(none) define("A %s", (x) => {});',
    '@row(x) @row(x) define("A %s", (x) => {});',
    '@row(doIt) define("A %c", (doIt) => {});',
    '@foldRows define("A %s", (x) => {});'
]) assert.ok(compileDsl(invalid).diagnostics.some(d => d.code === 'E_PROC'), invalid);
console.log('Custom block row layout passed');
