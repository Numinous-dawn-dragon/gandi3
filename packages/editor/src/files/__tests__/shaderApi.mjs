import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';

const source = await readFile(new URL('../editor/shaderApi.ts', import.meta.url), 'utf8');
const js = await transform(source.replace("import {t} from '@/i18n';", 'const t = key => key;'), {loader: 'ts', format: 'esm'});
const {shaderHints} = await import('data:text/javascript;base64,' + Buffer.from(js.code).toString('base64'));
const hints = text => shaderHints(text, text.length);
const keys = text => hints(text).map(h => h.name);

test('top-level snippets preserve partial return types and exclude duplicate or incompatible declarations', () => {
    assert.deepEqual(keys('vec4 '), ['shade', 'overlay']);
    assert.ok(hints('vec4 ').every(h => h.insert.startsWith(h.name)));
    const vertex = 'vec2 deform(Surface input) { return vec2(0.0); }\n';
    assert.deepEqual(keys(vertex), ['shade', 'material', 'uniform']);
    assert.deepEqual(keys('/* vec4 overlay(Surface s) { */\n'), keys(''));
    assert.deepEqual(keys('/* next\n'), []);
    assert.deepEqual(keys('// insert here'), []);
    assert.match(hints('uniform float p_amount; // @amount 1\n').find(h => h.name === 'uniform').insert, /amount2/);
});

test('members follow actual argument names and current scope', () => {
    const prior = 'vec4 shade(Surface x) {return x.color;}\n';
    const body = prior + 'Material material(Surface pixel, Material coat) {\nif (pixel.time > 1.) {\n';
    assert.deepEqual(keys(body + 'coat.'), ['roughness', 'specular', 'metallic', 'lightMask', 'normal', 'emission']);
    assert.deepEqual(keys(body + 'x.'), []);
    assert.ok(keys(body + 'pixel.').includes('uv'));
    assert.ok(!keys(body + 'pixel.').includes('occlusion'));
    assert.ok(!keys(body + 'pixel.').includes('frontID'));
    assert.ok(!keys(body).includes('sampleObject'));
    assert.ok(keys(body + 'pixel.').includes('objectID'));
    assert.ok(keys('vec2 deform(Surface vert) { vert.').includes('layer'));
    assert.ok(!keys(body).includes('sampleOcclusion'));
    assert.deepEqual(keys('vec2 deform(Surface s) {\n'), []);
});

test('overlay offers local sampling and declared textures without map-only fields', () => {
    const body = 'uniform sampler2D p_mask;\nvec4 overlay(Surface face) {\n';
    const fields = keys(body + 'face.');
    assert.ok(fields.includes('occlusion') && !fields.includes('mapXY'));
    assert.ok(fields.includes('frontID') && fields.includes('frontLayer'));
    assert.ok(hints(body).find(h => h.name === 'sampleObject').insert.includes('face.uv'));
    assert.ok(hints(body).find(h => h.name === 'sampleLayer').insert.includes('face.uv'));
    assert.ok(hints(body).find(h => h.name === 'sampleOcclusion').insert.includes('face.uv'));
    assert.ok(hints(body).find(h => h.name === 'texture').insert.includes('p_mask'));
    assert.ok(!keys('vec4 overlay(Surface s) {\n').includes('texture'));
});
