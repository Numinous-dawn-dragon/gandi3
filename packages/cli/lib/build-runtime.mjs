import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const origin = 'https://build.gandi.invalid';
const fail = message => { throw Object.assign(new Error(message), {code: 'E_BUILD_RUNTIME'}); };
const browsers = {
    win32: ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'],
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Chromium.app/Contents/MacOS/Chromium'],
    linux: ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser']
};
const mime = {html: 'text/html;charset=utf-8', js: 'text/javascript', css: 'text/css', json: 'application/json',
    svg: 'image/svg+xml', wasm: 'application/wasm', png: 'image/png', woff2: 'font/woff2', woff: 'font/woff'};

// No listening port, editor cookies or hub. Only the trusted runtime tree is served, never the project directory.
const serve = async (request, root) => {
    try {
        const url = new URL(request.url());
        if (url.origin !== origin || request.method() !== 'GET') return await request.abort();
        const local = path.resolve(root, '.' + decodeURIComponent(url.pathname));
        const inside = file => file.startsWith(root + path.sep);
        if (!inside(local)) return await request.abort();
        const real = await fs.promises.realpath(local);
        if (!inside(real)) return await request.abort();
        const body = await fs.promises.readFile(real);
        await request.respond({status: 200, contentType: mime[path.extname(real).slice(1)] || 'application/octet-stream', body,
            headers: {'Content-Security-Policy': "default-src 'self' blob: data:; script-src 'self' 'unsafe-eval' 'unsafe-inline' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: data:; object-src 'none'"}});
    } catch {
        if (!request.isInterceptResolutionHandled()) await request.abort().catch(() => {});
    }
};

/** A private headless Chromium: no network, no profile. */
export const openBrowser = async timeout => {
    const executablePath = process.env.CHROME || browsers[process.platform]?.find(p => fs.existsSync(p));
    if (!executablePath) fail('Install Chromium or set CHROME to the full path of the executable.');
    let puppeteer;
    try { puppeteer = createRequire(import.meta.url)('puppeteer-core'); }
    catch { fail('Install puppeteer-core@23.11.1 alongside the CLI for local builds. See gandi guide build.'); }
    return puppeteer.launch({headless: true, pipe: true, executablePath, timeout, protocolTimeout: timeout,
        args: ['--disable-background-networking', '--disable-extensions', '--no-first-run', '--host-resolver-rules=MAP * ~NOTFOUND']});
};

export const withBuildRuntime = async ({runtime, timeout = 180000}, work) => {
    const dir = path.resolve(runtime || process.env.GANDI_CLI_RUNTIME || fileURLToPath(new URL('../../editor/dist-cli/', import.meta.url)));
    if (!fs.existsSync(path.join(dir, 'index.html')) || !fs.existsSync(path.join(dir, 'assets')) ||
        !fs.readdirSync(path.join(dir, 'assets'), {withFileTypes: true})
        .some(entry => entry.name.startsWith('localBuild-') && entry.name.endsWith('.js'))) {
        fail('Missing local runtime. Build it once with pnpm --filter @gandi3/editor build:cli and supply --runtime DIR or GANDI_CLI_RUNTIME. See gandi guide build.');
    }
    const root = fs.realpathSync(dir);
    const browser = await openBrowser(timeout);
    let timer;
    try {
        const page = await browser.newPage();
        const errors = [];
        page.on('pageerror', err => { if (errors.length < 3) errors.push(String(err).slice(0, 400)); });
        await page.setRequestInterception(true);
        page.on('request', request => { void serve(request, root); });
        const run = async () => {
            await page.goto(origin + '/index.html', {waitUntil: 'domcontentloaded', timeout});
            await page.waitForFunction(() => window.gandiBuildRequest && window.__engine?.vm?.editingTarget &&
                document.querySelector('.blocklySvg'), {timeout, polling: 100});
            const request = async (name, args = {}) => {
                const result = await page.evaluate(async (name, args) => {
                    try { return {value: await window.gandiBuildRequest(name, args)}; }
                    catch (e) { return {error: {message: e.message, code: e.code, details: e.details, path: e.path}}; }
                }, name, args);
                if (result.error) throw Object.assign(new Error(result.error.message), result.error);
                return result.value;
            };
            await request('initialize');
            return work(request);
        };
        return await Promise.race([run(), new Promise((_, reject) => {
            timer = setTimeout(() => reject(Object.assign(new Error('Build timed out. Check extensions in gandi.json or increase --timeout.'),
                {code: 'E_BUILD_TIMEOUT', details: {errors}})), timeout);
        })]);
    } finally {
        clearTimeout(timer);
        await browser.close();
    }
};
