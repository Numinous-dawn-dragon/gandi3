// SPDX-License-Identifier: MIT
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

// 放在仓库旁，和源码、截图、系统临时目录分开。只改测试子进程的环境。
const fallback = fileURLToPath(new URL('../../../_tmp/gandi-e2e/', import.meta.url));
const owned = /^run-([1-9]\d*)-[a-zA-Z0-9]{6}$/;
const marker = '.gandi-e2e-owner';
const alive = pid => {
    try {
        process.kill(pid, 0);
        return true;
    } catch (error) {
        return error.code !== 'ESRCH';
    }
};

// 只回收自己建的 work。保留标记到最后，Windows 文件占用时下次还能重试。
function reclaim(root, name, current = false) {
    const match = owned.exec(name);
    if (!match || (!current && alive(Number(match[1])))) return;
    const dir = path.join(root, name);
    const stamp = path.join(dir, marker);
    const work = path.join(dir, 'work');
    try {
        if (fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync(dir) !== dir ||
            !fs.lstatSync(stamp).isFile()) return;
        const pid = fs.readFileSync(stamp, 'utf8');
        if (!/^\d+$/.test(pid) || (!current && pid !== '0' && alive(Number(pid)))) return;
        const entry = fs.lstatSync(work, {throwIfNoEntry: false});
        if (entry) {
            if (!entry.isDirectory() || entry.isSymbolicLink() || fs.realpathSync(work) !== work) return;
            fs.rmSync(work, {recursive: true, force: true, maxRetries: 4, retryDelay: 100});
        }
        fs.unlinkSync(stamp);
        fs.rmdirSync(dir);
    } catch (error) {
        // 可能另一个测试已经抢先回收。
        if (error.code !== 'ENOENT') console.warn('测试临时目录清理失败', dir, error.message);
    }
}

export function testTemp(base = process.env.GANDI_E2E_TMP || fallback) {
    fs.mkdirSync(base, {recursive: true, mode: 0o700});
    const root = fs.realpathSync(base);
    for (const name of fs.readdirSync(root)) reclaim(root, name);
    const dir = fs.mkdtempSync(path.join(root, `run-${process.pid}-`));
    const work = path.join(dir, 'work');
    const track = pid => fs.writeFileSync(path.join(dir, marker), String(pid));
    const cleanup = () => reclaim(root, path.basename(dir), true);
    track(0);
    fs.mkdirSync(work);
    return {work, track, cleanup, env: {...process.env, TEMP: work, TMP: work, TMPDIR: work}};
}
