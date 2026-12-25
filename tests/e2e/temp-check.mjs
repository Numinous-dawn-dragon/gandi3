// SPDX-License-Identifier: MIT
// node tests/e2e/temp-check.mjs — 真浏览器，无需启动编辑器。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {launchBrowser} from './lib.mjs';
import {testTemp} from './temp.mjs';

const suite = testTemp();
const base = suite.work;
const names = () => fs.readdirSync(base);
try {
    // 模拟 Node 在清理前退出。第二个目录的浏览器 PID 仍在，不能回收。
    const child = `
        import {testTemp} from '${new URL('./temp.mjs', import.meta.url).href}';
        testTemp(process.argv[1]);
        testTemp(process.argv[1]).track(process.ppid);
    `;
    execFileSync(process.execPath, ['--input-type=module', '-e', child, base], {env: suite.env});
    assert.equal(names().length, 2);
    fs.mkdirSync(path.join(base, 'run-12345678-abcdef'));
    const other = testTemp(base);
    assert.equal(names().length, 3);
    fs.writeFileSync(path.join(other.work, 'still-active'), 'ok');
    const keep = names();
    await assert.rejects(launchBrowser({executablePath: path.join(base, 'missing.exe')}, undefined, base));
    assert.deepEqual(names(), keep);
    await assert.rejects(launchBrowser({headless: true}, () => {
        throw Error('page setup failed');
    }, base), /page setup failed/);
    assert.deepEqual(names(), keep);
    const browser = await launchBrowser({headless: true}, undefined, base);
    try {
        const arg = browser.process().spawnargs.find(s => s.startsWith('--user-data-dir='));
        const profile = arg.slice('--user-data-dir='.length);
        assert.ok(profile.startsWith(base + path.sep));
        assert.ok(fs.existsSync(profile));
        assert.equal(names().length, keep.length + 1);
        assert.equal(await (await browser.newPage()).evaluate(() => 6 * 7), 42);
    } finally {
        await browser.close();
    }
    assert.deepEqual(names(), keep);
    assert.equal(fs.readFileSync(path.join(other.work, 'still-active'), 'utf8'), 'ok');
    other.cleanup();
    console.log('OK: browser exit, launch and page failures, stale sessions, live owners and unmarked directories');
} finally {
    suite.cleanup();
}
assert.equal(fs.existsSync(base), false);
