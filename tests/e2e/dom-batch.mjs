// Exercise the real Worker proxy and sandbox bootstrap with a deterministic DOM extension.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {transformWithEsbuild} from 'vite';
import {launch} from './lib.mjs';

const source = name => readFile(new URL('../../packages/editor/src/player/' + name, import.meta.url), 'utf8');
const frame = await source('domFrameRuntime.js');
const {code} = await transformWithEsbuild(await source('worker/domExtension.ts'), 'domExtension.ts', {
    format: 'esm', target: 'es2020'
});
const fixture = `
window.tempExt = {Extension: class {
    getInfo() {
        return {id: 'fixture', blocks: ['add', 'later', 'resume', 'fail', 'element', 'read'].map(opcode => ({opcode}))};
    }
    add({value}) { return value + 1; }
    later() { return new Promise(resolve => { this.resolve = resolve; }); }
    resume() { this.resolve('done'); return 1; }
    fail() { throw Error('fixture failure'); }
    element() { return document.createElement('button'); }
    read({node}) { return node.tagName; }
}};`;
const worker = code.replace(/export \{[^}]+\};/, '').replace(/import \{ verifiedBytes \} from .*?;/, `const verifiedBytes = async () =>
    new TextEncoder().encode(${JSON.stringify(fixture)}).buffer;`) + `
self.onmessage = async ({data: port}) => {
    try {
        let ext;
        const vm = {runtime: {on() {}}, extensionManager: {registerExtension(id, value) { ext = value; }}};
        let messages = 0;
        const post = MessagePort.prototype.postMessage;
        MessagePort.prototype.postMessage = function (...args) {
            messages++;
            return post.apply(this, args);
        };
        await installDomExtension(vm, 'fixture', {file: 'fixture.js'}, ({port: vmPort}) =>
            port.postMessage(vmPort, [vmPort]));
        const util = {};
        const node = await ext.element({}, util);
        const tag = await ext.read({node}, util);
        const mixed = await Promise.allSettled([ext.later({}, util), ext.fail({}, util), ext.resume({}, util)]);
        const invalid = await Promise.allSettled([ext.add({value: () => {}}, util), ext.add({value: 4}, util)]);
        const times = [];
        for (let round = 0; round < 13; round++) {
            const start = performance.now();
            messages = 0;
            for (let i = 0; i < 20; i++) {
                const result = await Promise.all(Array.from({length: 256}, (_, value) => ext.add({value}, util)));
                if (!result.every((item, index) => item === index + 1)) throw Error('out of order');
            }
            if (round >= 2) times.push(performance.now() - start);
        }
        self.postMessage({tag, mixed: mixed.map(x => x.value ?? x.status), invalid: invalid.map(x => x.value ?? x.status),
            messages, medianMs: times.sort((a, b) => a - b)[5]});
    } catch (error) { self.postMessage({error: String(error)}); }
};`;
const {browser, page} = await launch();
try {
    const result = await page.evaluate(({worker, frame}) => new Promise((resolve, reject) => {
        const url = URL.createObjectURL(new Blob([worker], {type: 'text/javascript'}));
        const thread = new Worker(url);
        const sandbox = document.createElement('iframe');
        sandbox.sandbox.add('allow-scripts');
        const timer = setTimeout(() => reject(Error('Worker timeout')), 30000);
        thread.onerror = e => reject(Error(e.message));
        thread.onmessage = ({data}) => {
            clearTimeout(timer);
            thread.terminate();
            URL.revokeObjectURL(url);
            sandbox.remove();
            resolve(data);
        };
        sandbox.onload = () => {
            const {port1, port2} = new MessageChannel();
            port1.onmessage = ({data: port}) => sandbox.contentWindow.postMessage({}, '*', [port, new MessageChannel().port2]);
            thread.postMessage(port2, [port2]);
        };
        sandbox.srcdoc = '<div id="stage"><canvas id="surface"></canvas></div><script>' + frame + '</script>';
        document.body.appendChild(sandbox);
    }), {worker, frame});
    assert.ifError(result.error);
    assert.equal(result.tag, 'BUTTON');
    assert.deepEqual(result.mixed, ['done', 'rejected', 1]);
    assert.deepEqual(result.invalid, ['rejected', 5]);
    console.log(result);
    assert.equal(result.messages, 40);
    assert.deepEqual(page.errs, []);
} finally {
    await browser.close();
}
