import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import {createBridge} from '../lib/bridge.mjs';
import {Transfers, sendParts, FRAME_BYTES, TRANSFER_BYTES, slices} from '../lib/transfer.mjs';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
test('incomplete, cancelled, oversized and mismatched transfers cannot dispatch', async () => {
    const frames = [];
    const text = JSON.stringify({id: 7, type: 'request', data: 'x'.repeat(1024 * 1024)});
    await sendParts({send: data => frames.push(JSON.parse(data))}, 7, text, () => {});
    const incoming = new Transfers();
    const accept = frame => incoming.accept(frame, 'request');
    assert.throws(() => accept(frames[1]));
    assert.throws(() => accept({...frames[0], length: TRANSFER_BYTES + 1}));
    assert.equal(accept(frames[0]), null);
    assert.throws(() => accept(frames[0]));
    incoming.clear(7);
    assert.throws(() => accept(frames[1]));
    assert.equal(accept({...frames[0], id: 8}), null);
    assert.throws(() => accept({...frames[1], id: 8}));
    const unicode = 'a'.repeat(1024 * 1024 - 1) + '🌏';
    assert.equal([...slices(unicode)].map(part => Buffer.from(part).toString()).join(''), unicode);
});

test('CLI pull, push and export cross the legacy frame limit through the loopback bridge', async t => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-parts-'));
    const code = 'e'.repeat(48);
    const bridge = createBridge({code, wsPort: 0, httpPort: 0, log() {}});
    t.after(async () => {
        await bridge.close();
        fs.rmSync(home, {recursive: true, force: true});
    });
    await bridge.ready;
    fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code}));
    const cli = (...args) => promisify(execFile)(process.execPath,
        [fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url)), ...args],
        {cwd: home, env: {...process.env, GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: '',
            GANDI_CLI_HTTP_PORT: String(bridge.http.address().port)}});
    const socket = new WebSocket(`ws://127.0.0.1:${bridge.wss.address().port}`, {maxPayload: FRAME_BYTES});
    await once(socket, 'open');
    socket.send(JSON.stringify({type: 'pair', parts: true, code, generation: 'epoch'}));
    const paired = JSON.parse((await once(socket, 'message'))[0]);
    assert.equal(paired.parts, true);
    const asset = Buffer.alloc(10 * 1024 * 1024, 65);
    const file = {id: 'sound:a:1', path: '/Scene/Hero/声音/sound.wav', kind: 'wav', writable: true, encoding: 'base64', rev: hash(asset)};
    const incoming = new Transfers();
    const writes = [];
    socket.on('message', async raw => {
        const frame = JSON.parse(raw);
        const req = frame.type === 'part' ? incoming.accept(frame, 'request') : frame;
        if (!req) return;
        let result;
        if (req.method === 'get_overview') result = {};
        else if (req.method === 'list_files') result = [file];
        else if (req.method === 'read_file') result = {...file, content: asset.toString('base64')};
        else if (req.method === 'write_files') {
            writes.push(hash(Buffer.from(req.args.changes[0].content, 'base64')));
            result = {files: [{...file, ref: file.id, rev: writes[0], sha256: writes[0]}]};
        } else if (req.method === 'write_file') {
            result = {...file, content: req.args.content};
        } else if (req.method === 'export_project') {
            result = {mime: 'application/x.scratch.sb3', encoding: 'base64', content: asset.toString('base64'),
                bytes: asset.length, sha256: hash(asset)};
        } else assert.fail(req.method);
        const text = JSON.stringify({type: 'response', id: req.id, result});
        if (text.length > FRAME_BYTES) await sendParts(socket, req.id, text, () => {});
        else socket.send(text);
    });
    await cli('bind');
    await cli('pull', 'game');
    const local = path.join(home, 'game', 'Scene/Hero/声音/sound.wav');
    assert.equal(hash(fs.readFileSync(local)), hash(asset));
    asset[10]++;
    fs.writeFileSync(local, asset);
    const pushed = await cli('push', 'game');
    assert.equal(writes.length, 1, pushed.stdout.slice(0, 800));
    assert.deepEqual(writes, [hash(asset)]);
    const echoed = await bridge.call('write_file', {ref: file.id, content: asset.toString('base64'), baseRev: writes[0]}, paired.session);
    assert.equal(hash(Buffer.from(echoed.content, 'base64')), hash(asset));
    asset.set([80, 75, 3, 4]);
    await cli('export', '--output', 'test.sb3');
    assert.equal(hash(fs.readFileSync(path.join(home, 'test.sb3'))), hash(asset));
});
