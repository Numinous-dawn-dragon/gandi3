// Run with node packages/fx/lighting/test/shaders.mjs using the same fx-core alias as build.mjs.
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';

const root = fileURLToPath(new URL('../../', import.meta.url));
const {outputFiles} = await build({
    stdin: {contents: `export {lightingMethods} from './lighting/src/blocks.js';
        export {LightingRuntime} from './lighting/src/runtime.js';`, resolveDir: root},
    bundle: true, write: false, format: 'esm', platform: 'node',
    alias: {'@gandi-engine/fx-core': root + 'core'}
});
const {lightingMethods, LightingRuntime} = await import('data:text/javascript;base64,' +
    Buffer.from(outputFiles[0].contents).toString('base64'));
const a = {name: 'canopy', data: {}};
const b = {name: 'water', data: {}};
const stage = {isStage: true};
const file = {assetId: '1', asset: 'vec3 light(Light l){ return l.result; }'};
const runtime = {gandi: {findAssetByPath: name => name === 'water.glsl' ? file : null}};
const lighting = Object.assign(Object.create(LightingRuntime.prototype), {
    runtime, stageFor: () => stage, sceneLamps: () => [a, b],
    patchLamp (scene, name, patch) {
        Object.assign(this.lampsNamed(scene, name)[0].data, patch);
    }
});
Object.defineProperty(lighting, 'pipeline', {
    value: {shaderError: code => code.includes('wrong') ? 'ERROR: 0:1: wrong' : ''}
});
const ext = {...lightingMethods, lighting, runtime};
const util = {target: stage};
const scene = settings => lighting._sceneForPipeline(settings, null, 'topdown', 0);
const legacy = scene({});
assert.equal(legacy.bevel, 5);
assert.equal(legacy.specular, 0.35);
const flat = scene({bevel: 0, specular: 0, relief: 80});
assert.equal(flat.bevel, 0);
assert.equal(flat.specular, 0);
assert.equal(flat.relief, 0.8);
lighting._sceneSignature = [];
assert.equal(lighting._sameScene(legacy, true), false);
assert.equal(lighting._sameScene(legacy, true), true);
assert.equal(lighting._sameScene(scene({bevel: 0}), true), false);
assert.equal(lighting._sameScene(scene({bevel: 0, specular: 0}), true), false);
const patch = {};
const controls = {...ext, lighting: {stageFor: () => stage, setScene: (_, data) => Object.assign(patch, data)}};
controls.setScreen({PROP: 'bevel', VALUE: -1}, util);
controls.setScreen({PROP: 'specular', VALUE: 800}, util);
assert.deepEqual(patch, {bevel: 0, specular: 400});
const set = (NAME, CODE) => ext.setLightShader({NAME, CODE}, util);
const params = (NAME, INDEX, VALUE) => ext.setLightParam({NAME, INDEX, VALUE}, util);
const error = NAME => ext.lightValue({NAME, PROP: 'shaderError'}, util);

params(a.name, 0, 3);
params(b.name, 1, 6);
params('_mine_', 2, 7);
assert.deepEqual(a.data.shaderParams, [3, 0, 7, 0]);
assert.deepEqual(b.data.shaderParams, [0, 6, 7, 0]);
set(a.name, 'vec3 light(Light l){ return wrong; }');
set(b.name, 'water.glsl');
assert.equal(error(b.name), '');
assert.match(error(a.name), /wrong/);
set(a.name, 'missing.glsl');
assert.match(error(a.name), /missing/);
assert.equal(error(b.name), '');
file.assetId = '2';
file.asset = 'broken';
assert.ok(error(b.name));
assert.match(lighting.lightShaderOf(b.data), /return l.result/);
set(a.name, '');
assert.equal(error(a.name), '');
assert.ok(error(b.name));
file.assetId = '3';
file.asset = 'vec3 light(Light l){ return l.color; }';
assert.equal(error(b.name), '');
assert.equal(lighting.lightShaderOf(b.data), file.asset);
console.log('ok - independent light parameters, diagnostics and file reload');

const overrides = {};
const boat = {drawableID: 5, tilemapState: {entries: [
    {layer: {id: 'a'}, drawableID: 5}, {layer: {id: 'b'}, drawableID: 7}
]}};
const drawables = new Map();
lighting._backs = new WeakMap();
lighting.matTweens = new Map();
lighting.pipeline.setDrawable = (id, data) => drawables.set(id, data);
runtime.tilemaps = {mapOf: () => ({getLayer: name => name === '水面' ? {id: 'b'} : null})};
ext.materialRig = {override: (target, data) => Object.assign(overrides, data), dataFor: () => overrides};
ext.setSurface({TARGET: '_myself_', MODE: 'normal', KEY1: 'specular', VALUE1: 999}, {target: boat});
ext.setSurface({TARGET: '水面', MODE: 'flat', KEY1: '边缘高光', VALUE1: 0, KEY2: 'emission', VALUE2: 120}, {target: boat});
lighting._applyDrawable(boat, overrides, null);
assert.equal(drawables.get(5).surface, 'normal');
assert.equal(drawables.get(5).specular, 4);
assert.equal(drawables.get(7).surface, 'flat');
assert.equal(drawables.get(7).specular, 0);
assert.equal(drawables.get(7).emission, 1.2);
assert.equal(drawables.get(5).bevel, -1);
ext.setSurface({TARGET: '水面', MODE: 'auto'}, {target: boat});
lighting._applyDrawable(boat, overrides, null);
assert.deepEqual(drawables.get(5), drawables.get(7));
lighting._applyDrawable(boat, null, null);
assert.equal(drawables.get(7), null);
console.log('ok - per-layer surface, inherited defaults, reset and removal');
