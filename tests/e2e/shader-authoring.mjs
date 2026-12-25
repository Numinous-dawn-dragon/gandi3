// SPDX-License-Identifier: MIT
// Exercise a new project in a local editor. Never start another copy of the game for the preview.
import path from 'node:path';
import {boot, checker, launch, OUT, sleep} from './lib.mjs';

const {page, browser} = await launch({width: 1500, height: 920});
const {check, finish} = checker();
const picture = name => page.screenshot({path: path.join(OUT, 'material-' + name + '.png')});
const slider = '.gm-field[data-property=roughness] input[type=range]';
const current = () => page.$eval(slider, node => Number(node.value));
try {
    await boot(page);
    await page.evaluate(async () => {
        const {vm} = window.__engine;
        vm.setEditingTarget(vm.runtime.getTargetForStage().id);
        await vm.extensionManager.loadExtensionURL('gandiShader');
    });
    await page.click('.sp2-tool.sp2-new, .sx-tool.sx-new');
    await page.waitForSelector('::-p-text(新建材质)');
    await picture('new');
    await page.click('::-p-text(新建材质)');
    await page.waitForSelector('.is-adding .sx-rename', {visible: true});
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.type('Steel');
    await page.keyboard.press('Enter');
    await page.waitForSelector(slider, {visible: true});
    await sleep(400);
    check('new material supplies the six annotated properties', await current() === .32 &&
        await page.$$eval('.gm-field', rows => rows.length === 6));
    await picture('initial');
    await page.click(slider);
    const edited = await current();
    await page.click('.gm-sheet header button');
    check('one undo restores the slider', edited !== .32 && await current() === .32);
    await page.click('.gm-sheet header button:nth-of-type(2)');
    check('redo uses the same editor history', await current() === edited);
    await page.click('.gm-toggle');
    await sleep(200);
    await picture('source');
    const read = () => page.evaluate(async () => {
        const {readFileById} = await import('/src/files/gandiFiles.ts');
        return readFileById(document.querySelector('.gm-toggle').closest('.gf').dataset.fileId);
    });
    await sleep(600);
    const source = await read();
    check('the source reflects the slider', source.includes('@粗糙度 ' + edited));
    const original = source.replace('return m;', 'm.roughness *= 0.75; /* keep */ return m;');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.sendCharacter(original);
    await sleep(900);
    const fromSource = await read();
    // Monaco auto-indents typed multiline code. Preserve even this whitespace in the subsequent panel edit.
    const compact = text => text.split('\n').map(line => line.trim()).join('\n');
    check('code mode accepts custom material logic', compact(fromSource) === compact(original));
    await page.click('.gm-toggle');
    await page.waitForFunction(() => document.querySelector('.gm-stage video')?.readyState >= 2, {timeout: 7000});
    const darkPixels = () => page.evaluate(() => {
        const v = document.querySelector('.gm-stage video');
        window.previewTrack = v.srcObject.getVideoTracks()[0];
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.drawImage(v, 0, 0, 300, 150);
        const image = ctx.getImageData(0, 0, 300, 150).data;
        let dark = 0;
        for (let i = 0; i < image.length; i += 4) if (image[i] < 100) dark++;
        return dark;
    });
    const first = await darkPixels();
    const size = () => page.evaluate(() => {
        const canvas = window.__engine.vm.runtime.renderer.canvas;
        return [canvas.width, canvas.height];
    });
    const previewSize = await size();
    check('preview has enough pixels even with the floating stage minimized', Math.max(...previewSize) >= 540, previewSize);
    await page.evaluate(() => window.__engine.vm.runtime.targets.find(t => !t.isStage).setVisible(false));
    for (let i = 0; i < 30 && await darkPixels() === first; i++) await sleep(100);
    const hidden = await darkPixels();
    check('stage mirror starts with actual pixels and follows a sprite without a flag', first > 50 &&
        first < 30000 && hidden < first, [first, hidden]);
    await page.evaluate(() => window.__engine.vm.runtime.targets.find(t => !t.isStage).setVisible(true));
    await page.focus(slider);
    await page.keyboard.press('ArrowRight');
    const newValue = await current();
    await page.waitForSelector('.gm-save:disabled');
    await picture('panel');
    const saved = await read();
    check('save only changes the annotated default, preserving custom GLSL', newValue !== edited &&
        saved === fromSource.replace('@粗糙度 ' + edited, '@粗糙度 ' + newValue));
    await page.click('.gm-toggle');
    check('leaving preview stops capture', await page.evaluate(() => window.previewTrack.readyState === 'ended'));
    const closedSize = await size();
    await page.evaluate(() => {
        const canvas = window.__engine.vm.runtime.renderer.canvas;
        Object.defineProperty(canvas, 'captureStream', {value: undefined, configurable: true});
    });
    await page.click('.gm-toggle');
    await page.waitForSelector('.gm-stage img', {visible: true});
    check('without captureStream an explicit snapshot refresh remains available',
        await page.$eval('.gm-stage img', img => img.src.startsWith('data:image/') && img.naturalWidth > 0));
    await page.click('.gm-stage button');
    await page.click('.gm-toggle');
    await page.evaluate(() => {delete window.__engine.vm.runtime.renderer.canvas.captureStream;});
    check('closing the fallback restores the stage dimensions', (await size()).join() === closedSize.join(), closedSize);
    const results = await page.evaluate(async () => {
        const {vm} = window.__engine;
        const rt = vm.runtime;
        const stage = () => rt.getTargetForStage();
        const sprite = rt.targets.find(t => !t.isStage);
        vm.setEditingTarget(sprite.id);
        vm.setEditingTarget(stage().id);
        const {callTool} = await import('/src/agent/tools.tsx');
        const script = (await callTool('list_files', {includeRig: true})).find(f => f.path.endsWith('.js') && f.path.includes('/stage/'));
        const target = JSON.stringify(sprite.getName());
        const content = [
            'when.flagclicked(() => {',
            '    gandiShader.attach(' + target + ', "Steel.glsl", "shared");',
            '    gandiShader.attach(' + target + ', "Steel.glsl", "local", {roughness:0.9});',
            '    gandiShader.attach(' + target + ', "Steel.glsl", "back", {roughness:0.7});',
            '    gandiShader.setShared("Steel.glsl", "roughness", 0.6);',
            '    gandiShader.bindParameter("back", "roughness", "shared", "");',
            '});'
        ].join('\n');
        await callTool('write_file', {ref: script.path, baseRev: script.rev, content});
        const results = [];
        const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
        const find = () => window.Blockly.getMainWorkspace()?.getAllBlocks(false).find(b => b.type === 'gandiShader_setShared');
        for (let i = 0; i < 75 && !find(); i++) await sleep(60);
        const block = find();
        const keys = block?.getInputTargetBlock('PROP').getField('params').getOptions().map(([, value]) => value);
        results.push(['shared parameter menu follows the GLSL file before running',
            keys?.join() === 'roughness,specular,metallic,lightMask,emission,normal', JSON.stringify(keys)]);
        const blob = await vm.saveProjectSb3();
        await vm.loadProject(await blob.arrayBuffer());
        for (const enabled of [false, true]) {
            vm.setCompilerOptions({enabled});
            vm.greenFlag();
            const manager = rt.gameShaders;
            const get = name => manager.byOwner.get(stage())?.get(name)?.values.roughness;
            for (let i = 0; i < 50 && get('back') !== .6; i++) await sleep(60);
            const values = ['shared', 'local', 'back'].map(get);
            results.push(['reopen retains sharing, local override and resume, compiler=' + enabled,
                values.join() === '0.6,0.9,0.6', JSON.stringify([values, manager.errors.get(stage())])]);
            vm.stopAll();
        }
        return results;
    });
    for (const row of results) check(...row);
    check('no uncaught browser errors', !page.errs.length, page.errs.join('; '));
    finish();
} catch (error) {
    await picture('failure');
    throw error;
} finally {
    await browser.close();
}
