import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';

const code = await readFile(new URL('../editor/material.ts', import.meta.url), 'utf8');
const js = await transform(code, {loader: 'ts', format: 'esm'});
const {newMaterial, inspectMaterial} = await import('data:text/javascript;base64,' + Buffer.from(js.code).toString('base64'));

test('translated labels leave the six GLSL defaults intact', () => {
    const source = newMaterial(key => 'Long label ' + key);
    const {fields, sample} = inspectMaterial(source);
    assert.ok(sample);
    assert.ok(fields.every(f => f.label.startsWith('Longlabel') && !/\s/.test(f.label)));
    assert.deepEqual(fields.map(f => f.value), ['0.32', '0.65', '0.2', '1', '#07111f', '0,0,1']);
});

test('non-material shaders offer an optional preview and commented entries are ignored', () => {
    const shade = 'vec4 shade(Surface s) {return s.color;}';
    assert.equal(inspectMaterial(shade).material, false);
    assert.equal(inspectMaterial('/* ' + newMaterial(key => key) + ' */\n' + shade).material, false);
    assert.equal(inspectMaterial('// ' + shade), null);
    const overlay = 'uniform float p_x; // @x 1\nvec4 overlay(Surface s) {return vec4(s.color.rgb, s.occlusion);}';
    assert.equal(inspectMaterial(overlay).overlay, true);
    assert.equal(inspectMaterial(overlay).fields[0].value, '1');
    assert.equal(inspectMaterial(newMaterial(key => key) + overlay).sample, false);
});

test('only independent, well-formed annotations yield edit ranges even with UTF-16 and CRLF', () => {
    const source = [
        '/*', 'uniform float p_hidden; // @ignore 0.1', '*/',
        '  uniform float p_a;  // @💡Power  0.3   ',
        'uniform bool p_enabled; // @Enabled true',
        'uniform vec2 p_uv; // @UV 0.25, 1',
        'uniform float p_error; // @Unsafe 0.2 + myFn()',
        'uniform vec4 p_incomplete; // @Missing 1,2,3',
        'Material material(Surface s, Material metal) {return metal;}'
    ].join('\r\n');
    const {fields, sample} = inspectMaterial(source);
    assert.equal(sample, false);
    assert.deepEqual(fields.map(f => f.key), ['a', 'enabled', 'uv']);
    for (const {range, value} of fields) {
        const line = source.split('\r\n')[range.startLineNumber - 1];
        assert.equal(line.slice(range.startColumn - 1, range.endColumn - 1), value);
    }
});
