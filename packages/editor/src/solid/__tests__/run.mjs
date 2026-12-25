// 把测试打成一个文件在 Node 里跑，不开浏览器、不起开发服务器。
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = await build({
    entryPoints: [path.join(here, 'all.test.ts')], bundle: true, write: false, platform: 'node', format: 'esm', target: 'node20',
    alias: {'@': path.resolve(here, '../..')}, define: {'import.meta.env': '{}', 'import.meta.glob': 'globalThis.__noFiles'}, logLevel: 'warning'
});
globalThis.__noFiles = () => ({});
globalThis.window ??= globalThis;
await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].contents).toString('base64')}`);
