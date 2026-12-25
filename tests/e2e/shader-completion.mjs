// SPDX-License-Identifier: MIT
// Real Monaco edits, without relying on internal editor models or a pre-made project.
import path from 'node:path';
import {boot, checker, launch, OUT, sleep} from './lib.mjs';

const {page, browser} = await launch({width: 1500, height: 920});
const {check, finish} = checker();
const shot = part => page.screenshot({path: path.join(OUT, 'completion-' + part + '.png')});
const key = name => page.keyboard.press(name);
const list = '.suggest-widget.visible .monaco-list-row';
const options = () => page.$$eval(list, rows => rows.map(row => row.textContent));
const waitFor = word => page.waitForFunction((selector, prefix) =>
    Array.from(document.querySelectorAll(selector)).some(el => el.textContent.startsWith(prefix)),
{timeout: 10000}, list, word);
const select = async (letters, name) => {
    await page.keyboard.type(letters);
    await waitFor(name);
    await sleep(150);
    await key('Enter');
    await sleep(100);
};
const read = () => page.evaluate(async () => {
    const {readFileById} = await import('/src/files/gandiFiles.ts');
    return readFileById(document.querySelector('.gm-api').closest('.gf').dataset.fileId);
});
try {
    await boot(page);
    await page.evaluate(async () => {
        const {vm} = window.__engine;
        vm.setEditingTarget(vm.runtime.getTargetForStage().id);
        await vm.extensionManager.loadExtensionURL('gandiShader');
    });
    await page.click('.sp2-tool.sp2-new, .sx-tool.sx-new');
    await page.waitForSelector('::-p-text(新建文件)');
    await page.click('::-p-text(新建文件)');
    await page.waitForSelector('.is-adding .sx-rename', {visible: true});
    await page.keyboard.type('Veil.glsl');
    await key('Enter');
    await page.waitForSelector('.gm-api', {visible: true});
    await page.click('.gm-api');
    await waitFor('overlay');
    const root = await options();
    check('empty GLSL offers annotated entry points and parameters',
        ['shade', 'material', 'overlay', 'deform', 'uniform'].every(name =>
            root.some(item => item.startsWith(name) && item.length > name.length)));
    await shot('entries');
    await select('unif', 'uniform');
    await key('Escape');
    await page.keyboard.down('Control');
    await key('End');
    await page.keyboard.up('Control');
    await page.keyboard.sendCharacter('// keep this line');
    await key('Enter');
    await select('ov', 'overlay');
    await page.keyboard.type('s.');
    await waitFor('occlusion');
    await shot('fields');
    const fields = await options();
    check('overlay offers current and foremost drawing IDs and order',
        ['objectID', 'layer', 'frontID', 'frontLayer'].every(name => fields.some(item => item.startsWith(name))));
    check('Surface members follow overlay without tile-only fields', fields.some(x => x.startsWith('uv')) &&
        !fields.some(x => x.startsWith('mapXY')));
    await key('Escape');
    await page.keyboard.sendCharacter('color.rgb');
    await key('Tab');
    await page.keyboard.sendCharacter('p_amount * s.color.a * ');
    await page.click('.gm-api');
    await waitFor('sampleOcclusion');
    await shot('functions');
    check('the overlay completion lists local UV sampling', (await options()).some(s => s.startsWith('sampleSource')));
    const calls = await options();
    check('the overlay exposes foreground ID and layer sampling',
        ['sampleObject', 'sampleLayer'].every(name => calls.some(item => item.startsWith(name))));
    await select('sampleOcc', 'sampleOcclusion');
    await key('Escape');
    await sleep(900);
    const source = await read();
    check('typed comments, uniform declaration and expression survive snippet insertion',
        source.includes('uniform float p_amount; // @amount 1') && source.includes('// keep this line') &&
        source.includes('vec4 overlay(Surface s)') && source.includes('p_amount * s.color.a * sampleOcclusion(s.uv)'), source);
    await shot('source');
    await page.click('.gm-toggle');
    const range = '.gm-field[data-property=amount] input[type=range]';
    await page.waitForSelector(range, {visible: true, timeout: 8000});
    await page.focus(range);
    await key('ArrowLeft');
    await page.waitForSelector('.gm-save:disabled');
    await shot('panel');
    await page.click('.gm-toggle');
    const saved = await read();
    check('optional preview edits only the selected default', saved === source.replace('@amount 1', '@amount 0.99'));
    const choices = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const rt = vm.runtime;
        const blob = await vm.saveProjectSb3();
        await vm.loadProject(await blob.arrayBuffer());
        return rt.ext_gandiShader.parameterChoices(rt.getTargetForStage(), '', 'Veil.glsl');
    });
    check('the parameter menu reads overlay defaults after reopening the project',
        choices.some(p => p.value === 'amount' && p.defaultValue === 0.99), JSON.stringify(choices));
    check('no uncaught browser errors', !page.errs.length, page.errs.join('; '));
    finish();
} catch (error) {
    await shot('failure');
    throw error;
} finally {
    await browser.close();
}
