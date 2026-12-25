import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {buildProject, buildConfig, initProject} from '../lib/build.mjs';
import {push} from '../lib/sync.mjs';

const fixture = t => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-compile-'));
    t.after(() => fs.rmSync(temp, {recursive: true, force: true}));
    return {dir: path.join(temp, 'source'), destination: path.join(temp, 'demo.sb3')};
};
const cli = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));

test('init works offline and never overwrites a source folder', t => {
    const {dir} = fixture(t);
    const result = JSON.parse(execFileSync(process.execPath, [cli, 'init', dir], {encoding: 'utf8'}));
    assert.ok(result.files.includes('主场景/Hero/main.js'));
    assert.equal(buildConfig(dir).settings.framerate, 60);
    assert.throws(() => initProject(dir), {code: 'EEXIST'});
    assert.match(execFileSync(process.execPath, [cli, 'guide', 'build', '--text'], {encoding: 'utf8'}), /gandiShader/);
});

test('validate config, run input, output and runtime before touching an archive', async t => {
    const {dir, destination} = fixture(t);
    initProject(dir);
    const config = path.join(dir, 'gandi.json');
    const validate = opts => buildProject(dir, {destination, ...opts}, () => assert.fail('must not launch'));
    await assert.rejects(validate({preview: 'bad.bmp'}), {code: 'E_IMAGE_FORMAT'});
    await assert.rejects(validate({frames: '0'}), {code: 'E_ARGS'});
    await assert.rejects(validate({frames: '4', run: {frames: 4}}), /once/);
    await assert.rejects(validate({run: {runner: 'host-stage'}}), /background/);
    await assert.rejects(buildProject(dir, {destination, runtime: dir}), {code: 'E_BUILD_RUNTIME'});
    for (const invalid of [{extensions: ['https://untrusted.invalid']}, {setting: {}}, {settings: {unknown: true}}]) {
        fs.writeFileSync(config, JSON.stringify(invalid));
        await assert.rejects(validate({}));
    }
    assert.equal(fs.existsSync(destination), false);
    fs.writeFileSync(destination, 'keep');
    await assert.rejects(validate({}), {code: 'EEXIST'});
    assert.equal(fs.readFileSync(destination, 'utf8'), 'keep');
});

test('a fresh build ignores sync history, preserves it and reports DSL errors before publishing', async t => {
    const {dir, destination} = fixture(t);
    initProject(dir);
    fs.mkdirSync(path.join(dir, '.gandi'));
    const history = path.join(dir, '.gandi/sync.json');
    fs.writeFileSync(history, 'foreign');
    const request = async (name, args) => {
        if (name === 'list_files') return {files: []};
        if (name === 'set_project_settings') return {};
        assert.equal(name, 'write_files');
        assert.ok(args.changes.some(c => c.ref.endsWith('sprite.json')));
        throw Object.assign(new Error('invalid draft'), {code: 'E_DSL', path: args.changes[0].ref});
    };
    const r = await push(request, dir, {transient: true});
    assert.equal(r.pushed, false);
    assert.equal(r.error.code, 'E_DSL');
    await assert.rejects(buildProject(dir, {destination}, (_, work) => work(request)), {code: 'E_DSL'});
    assert.equal(fs.existsSync(destination), false);
    assert.equal(fs.readFileSync(history, 'utf8'), 'foreign');
});
