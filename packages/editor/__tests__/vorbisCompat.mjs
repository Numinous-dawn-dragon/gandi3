import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transform} from 'esbuild';
import {createRequire} from 'node:module';

const load = source => import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));
const plugin = await transform(await readFile(new URL('../vite-plugin-vorbis.ts', import.meta.url), 'utf8'),
    {loader: 'ts', format: 'esm'});
const {asyncVorbis} = await load(plugin.code);

test('Vorbis compatibility transform avoids synchronous WebAssembly.Instance', async t => {
    const require = createRequire(import.meta.url);
    const path = createRequire(require.resolve('spessasynth_core')).resolve('stb-vorbis');
    const source = await readFile(path, 'utf8');
    const original = WebAssembly.Instance;
    t.after(() => { WebAssembly.Instance = original; });
    WebAssembly.Instance = class {
        constructor() { throw new Error('WebAssembly.Instance is disallowed on the main thread'); }
    };
    await assert.rejects((await load(source)).StbVorbis.ready, /is disallowed/);
    const patched = asyncVorbis().transform(source, path);
    const {StbVorbis} = await load(patched);
    await StbVorbis.ready;
    assert.equal(typeof StbVorbis.exports.vorbis_decode, 'function');
});
