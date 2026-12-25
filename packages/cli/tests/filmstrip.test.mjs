// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, readdirSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Script} from 'node:vm';
import {writeViewer} from '../lib/filmstrip.mjs';

function directory(t) {
    const path = mkdtempSync(join(tmpdir(), 'gandi-filmstrip-'));
    t.after(() => rmSync(path, {recursive: true, force: true}));
    return path;
}

const manifest = {
    version: 1, fps: 59.94, width: 768, height: 432,
    frames: [{frame: 1, file: 'frames/000001.png', inputs: [], warnings: []}]
};

test('the offline viewer is self-contained even when state recording is off', t => {
    const dir = directory(t);
    const file = writeViewer(dir, manifest);
    assert.equal(file, join(dir, 'index.html'));
    assert.deepEqual(readdirSync(dir), ['index.html']);
    const html = readFileSync(file, 'utf8');
    assert.doesNotMatch(html, /\bfetch\(|https?:\/\/|<script[^>]+src=/i);
    assert.match(html, /<meta http-equiv="Content-Security-Policy"/);
    const script = html.match(/<script>([^]*?)<\/script>/)[1];
    assert.doesNotThrow(() => new Script(script));
    assert.match(html, /frames\/000001.png/);
});

test('project strings round trip without closing script elements or creating markup', t => {
    const attack = '</ScRiPt><img src=x onerror=alert(1)><!--\u2028&"';
    const sprite = {x: 2, y: -3, locals: {variables: {[attack]: attack}}, engine: {
        gandiShader: {effects: [{name: attack, bindings: ['hit'], values: {hit: [1, 2]}}]}
    }};
    const recording = {...manifest, frames: [{...manifest.frames[0], state: {
        sprites: {[attack]: sprite}, variables: {['__proto__']: attack}
    }, inputs: [attack], warnings: [attack]}]};
    const html = readFileSync(writeViewer(directory(t), recording), 'utf8');
    assert.equal((html.match(/<\/script>/gi) || []).length, 2);
    assert.ok(!html.includes('<img src=x'));
    const json = html.match(/<script type="application\/json" id="data">([^]*?)<\/script>/)[1];
    assert.deepEqual(JSON.parse(json), recording);
    assert.doesNotMatch(html, /\.innerHTML|document\.write\(/);
});

test('refuse remote paths, traversal, missing images in the manifest and invalid timing before writing', t => {
    const dir = directory(t);
    for (const file of ['../../test.png', 'frames/../test.png', '//other/x.png', 'data:image/png;base64,AA==',
        'frames/%2f.png', 'frames/123.png?x', 'frames/1.svg', 'frames\\1.png', 'file:///tmp/1.png', undefined]) {
        assert.throws(() => writeViewer(dir, {...manifest, frames: [{frame: 1, file}]}), TypeError);
    }
    for (const bad of [{fps: 0}, {fps: Infinity}, {height: NaN}, {width: -1}, {frames: []}, {every: 0}, {every: 1.2},
        {frames: [{...manifest.frames[0], frame: 0}]}]) {
        assert.throws(() => writeViewer(dir, {...manifest, ...bad}), TypeError);
    }
    assert.deepEqual(readdirSync(dir), []);
});
