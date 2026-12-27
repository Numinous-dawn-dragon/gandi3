import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import JSZip from 'jszip';

const {outputFiles} = await build({
    entryPoints: [fileURLToPath(new URL('./exportAsset.ts', import.meta.url))],
    bundle: true, write: false, format: 'cjs', platform: 'node',
    plugins: [{name: 'host', setup(b) {
        b.onResolve({filter: /^(@\/(vm\/engine|ui\/toast|i18n|client\/.*)|\.\/(gandiFiles|fileSession))$/},
            ({path}) => ({path, namespace: 'stub'}));
        b.onLoad({filter: /.*/, namespace: 'stub'}, () => ({contents: `
            export const targetById = () => host.target, clientBridge = () => host, allowTakeOut = () => host.allowed;
            export const t = s => s, toast = {warn() {}, error() {}};
            export const flushSession = () => {}, readFileBytes = () => {}, getFileById = () => {};
        `}));
    }}]
});

test('asset export preserves bytes, disambiguates names and stops at cancellation', async () => {
    const saved = [];
    const host = {allowed: true, target: {getCostumes: () => [1, 2].map(i => ({
        name: i + '//cat', dataFormat: 'png', asset: {data: Uint8Array.of(i)}
    }))}, saveFile: async file => { saved.push(file); return true; }};
    const mod = {exports: {}};
    new Function('module', 'host', outputFiles[0].text)(mod, host);
    const {exportAssets} = mod.exports;
    const items = [0, 1].map(index => ({index, kind: 'costume', targetId: 'sprite'}));
    assert.equal(await exportAssets(items, true), true);
    const zip = await JSZip.loadAsync(saved.pop().bytes);
    assert.deepEqual([...await zip.file('cat.png').async('uint8array')], [1]);
    assert.deepEqual([...await zip.file('cat (2).png').async('uint8array')], [2]);
    host.saveFile = async file => { saved.push(file); return false; };
    assert.equal(await exportAssets(items, false), false);
    assert.equal(saved.length, 1);
    host.allowed = false;
    assert.equal(await exportAssets(items, true), false);
    assert.equal(saved.length, 1);
});
