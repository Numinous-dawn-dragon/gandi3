import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {recordingOptions, saveRecording} from '../lib/recording.mjs';
import {uiCommand} from '../lib/authoring.mjs';

const folder = t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-record-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    return dir;
};
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('sampling stays local, bounds images and rejects inconsistent plans', t => {
    const dir = folder(t);
    const opts = {record: path.join(dir, 'frames'), every: '3', from: '2'};
    assert.deepEqual(recordingOptions({frames: 1800}, opts), {frames: 1800, capture: {from: 2, every: 3}});
    for (const [args, options] of [[{frames: 1802}, opts], [{}, {every: '2'}], [{runner: 'host-stage'}, opts],
        [{}, {record: dir}], [{}, {...opts, from: '61'}], [{}, {...opts, every: '0'}], [{capture: {}}, opts]]) {
        assert.throws(() => recordingOptions(args, options), {code: 'E_CAPTURE'});
    }
});
test('recording exports PNG + offline inspector, isolates paths and reports incomplete frames', t => {
    const dir = path.join(folder(t), 'one');
    const capture = {width: 1, height: 1, fps: 60, every: 2, frames: [
        {frame: 4, image, warnings: [{kind: 'shader'}], file: '../outside.png'},
        {frame: 6, image, skinsReady: false, state: {variables: {score: 3}}}
    ]};
    assert.throws(() => saveRecording({capture: {...capture, every: 1}}, dir), {code: 'E_CAPTURE'});
    assert.ok(!fs.existsSync(dir));
    const result = saveRecording({capture, frames: 6}, dir);
    assert.deepEqual(result.recording.shaderErrors, [4]);
    assert.deepEqual(result.recording.incomplete, [6]);
    assert.equal(result.capture, undefined);
    const frames = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'))).frames;
    assert.equal(frames[0].file, 'frames/000004.png');
    assert.ok(fs.existsSync(path.join(dir, frames[0].file)));
    assert.equal(frames[1].state.variables.score, 3);
    assert.ok(fs.existsSync(result.recording.index));
    assert.throws(() => saveRecording({capture}, dir), {code: 'EEXIST'});
});
test('UI authoring commands preserve input and avoid unintentional overwrites', t => {
    const dir = folder(t);
    const src = path.join(dir, 'A.ui.json'), svg = path.join(dir, 'A.svg');
    fs.writeFileSync(src, JSON.stringify({width: 12, height: 12, children: [{type: 'button', name: 'GO', width: 10, height: 10}]}));
    assert.ok(uiCommand('check', src).ok);
    assert.ok(uiCommand('compile', src, svg).ok);
    assert.throws(() => uiCommand('import', svg, src), {code: 'EEXIST'});
    assert.ok(uiCommand('import', svg, src, true).ok);
    assert.ok(uiCommand('check', src).ok);
    assert.throws(() => uiCommand('compile', svg, svg, true), {code: 'E_ARGS'});
});
