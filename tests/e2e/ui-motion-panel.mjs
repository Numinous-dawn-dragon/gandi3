// SPDX-License-Identifier: MIT
import {boot, checker, launch, OUT} from './lib.mjs';

const {page, browser} = await launch({width: 1660, height: 1012});
const {check, finish} = checker();
const click = async selector => {
    await page.waitForSelector(selector, {visible: true});
    await page.click(selector);
};
try {
    await page.evaluateOnNewDocument(() => {
        localStorage.setItem('gandi3.tourSeen', '1');
        localStorage.setItem('gandi3.settings', JSON.stringify({version: 2, locale: 'zh-cn'}));
        localStorage.setItem('paint2.sidePanels', JSON.stringify({propsPinned: true}));
    });
    await boot(page);
    const bar = 'button[data-entry="costumes"][data-where="bar"]';
    if (!await page.$('.p2-canvas')) {
        if (await page.$(bar + '.is-on')) await page.click(bar);
        await click(bar);
    }
    await page.waitForFunction(() => window.__paint2?.posed && !window.__paint2.loading);
    await click('.p2-ui-start button');
    await click('.p2-mode-tabs button:last-child');
    if (await page.$('.p2-ui-accent[aria-expanded=false]')) await click('.p2-ui-accent');
    await click('.p2-control-grid button:first-child');
    await click('.p2-ui-controls .gui-motion summary');
    await click('.gui-motion .gm-enable');
    await click('[data-motion=spring]');
    await page.select('.gm-properties select', 'dy');
    await page.waitForSelector('.gm-property[data-axis=dy]');
    await page.waitForFunction(() => {
        const canvas = document.querySelector('.gm-stage canvas');
        const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
        return data.some((v, i) => i % 4 === 3 && v > 0);
    });
    const panel = await page.$('.gui-motion');
    await panel.screenshot({path: OUT + '/motion-shared.png'});
    await click('.gm-property[data-axis=dy] button');
    await click('[data-motion=glide]');
    // The paint probe is published in a passive effect, one paint after the input changes.
    const state = async (key, expected) => (await page.waitForFunction((field, value) => {
        const ed = window.__paint2;
        const hover = JSON.parse(ed.doc.costumeUI.layers[ed.selection[0]].motion).hover;
        return (field === 'delay' ? hover.axes?.dy.delay : hover.frequency) === value && hover;
    }, {}, key, expected)).jsonValue();
    const setNumber = (selector, value) => page.$eval(selector, (input, n) => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, n);
        input.dispatchEvent(new Event('input', {bubbles: true}));
    }, value);
    await setNumber('.gm-times label:last-child input', .08);
    const timing = await state('delay', .08);
    check('垂直偏移单独延迟并跟随，缩放仍用共用弹簧',
        timing.easing === 'spring' && timing.scale === 108 &&
        timing.axes?.dy.easing === 'glide' && timing.axes.dy.delay === .08);
    await panel.screenshot({path: OUT + '/motion-axis.png'});
    await click('.gm-timing .gm-heading button[title]');
    await page.waitForSelector('.gm-property[data-axis=dy][data-custom=false]');
    await setNumber('.gui-motion .gm-slider input[type=range]', 4.8);
    const shared = await state('frequency', 4.8);
    check('恢复共用参数，调节跟手后保留两个目标', !shared.axes && shared.frequency === 4.8 &&
        shared.dy === timing.dy && shared.scale === timing.scale, JSON.stringify(shared));

    // 只旁听预览绘制。所有点击与定位在同一浏览器任务中完成，避免慢机器上两个操作间走完整段动画。
    const trace = await page.evaluate(() => {
        const host = window.__engine.vm.runtime.gameUI;
        const proto = Object.getPrototypeOf(host.tree());
        const paint = proto.paintMotion;
        let last;
        proto.paintMotion = function (ctx, node, key, ...args) {
            const result = paint.call(this, ctx, node, key, ...args);
            if (ctx.canvas.closest('.gm-stage')) {
                const track = node.motion.tracks.get('scale');
                last = {key, value: node.motion.pose.scale, velocity: track?.velocity, spec: track?.spec};
            }
            return result;
        };
        try {
            const seek = n => {
                const slider = document.querySelector('.gm-curve input');
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, n);
                slider.dispatchEvent(new Event('input', {bubbles: true}));
                return last;
            };
            const before = seek(21);
            document.querySelector('.gm-stage').click();
            const after = last;
            const samples = [46, 22, 72, 31].map(ratio => {
                const actual = seek(ratio);
                const expected = host.schema.sampleMotion(after.spec, after.spec.duration * ratio / 100);
                return actual.key === 'normal' && Math.abs(expected.value - actual.value) < 1e-6 &&
                    Math.abs(expected.velocity - actual.velocity) < 1e-6;
            });
            return {before, after, samples};
        } finally {
            proto.paintMotion = paint;
        }
    });
    const {before, after, samples} = trace;
    check('点预览反向，位置与速度连续', before.key === 'hover' && after.key === 'normal' &&
        Math.abs(before.velocity) > .01 && Math.abs(before.velocity - after.velocity) < 1e-6 &&
        Math.abs(before.value - after.value) < 1e-6);
    check('反向后拖动曲线，保留中断时的轨道', samples.every(Boolean));
    await click('[data-motion=curve]');
    const options = await page.$$eval('.gm-timing select option', rows => rows.map(row => row.value));
    check('原有曲线保留', ['linear', 'in', 'out', 'smooth', 'back', 'elastic', 'bounce'].every(k => options.includes(k)));
    check('没有未捕获错误', page.errs.length === 0, page.errs.join('\n'));
    finish();
} catch (error) {
    await page.screenshot({path: OUT + '/motion-failure.png'});
    throw error;
} finally {
    await browser.close();
}
