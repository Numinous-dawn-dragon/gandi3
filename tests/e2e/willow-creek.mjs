// SPDX-License-Identifier: MIT
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import {boot, launch, loadSb3, sleep, OUT, checker} from './lib.mjs';

const file = fileURLToPath(new URL('../../examples/engine/willow-creek.sb3', import.meta.url));
const {browser, page} = await launch({width: 1160, height: 700});
const {check, finish} = checker();
const shot = name => page.screenshot({path: path.join(OUT, 'creek-' + name + '.png')});
const read = () => page.evaluate(() => {
    const rt = window.__engine.vm.runtime;
    const stage = rt.getTargetForStage();
    const value = (name, type = '') => stage.lookupVariableByNameAndType(name, type)?.value;
    const tree = rt.gameUI.current;
    const target = n => rt.getSpriteTargetByName(n);
    const crops = value('作物', 'list');
    const seed = crops.indexOf('防风草');
    return {
        pearls: +value('宝珠数'), gemLane: +value('珠道'), dinners: +value('开席'), served: +value('待客'),
        fontReady: rt.fontManager.fonts.some(f => f.family === tree.get('序/标题')?.p.font &&
            [...document.fonts].some(face => face.family === f.family && face.status === 'loaded')),
        vegetation: target('物件').sprite.clones.slice(1).map(t => t.currentCostume).join(','),
        inn: value('夜市信'), navigation: value('航路提示'),
        orders: +value('交单'), fishStock: +value('鱼篓'), hull: +value('耐久'), greenhouse: +value('暖棚'),
        oil: +value('灯油'), tower: +value('灯塔'), trips: +value('靠岸'), freight: +value('运费'),
        cargo: +value('本航'), leg: +value('水程'), lane: +value('箱道'), reef: +value('石道'),
        stamina: +value('体力'), saved: +value('有记录'), savedDay: +value('记录日'), woodDone: +value('木已交'),
        canContinue: !!tree.get('序/续行')?.onStage, cropClones: target('作物').sprite.clones.length - 1,
        fish: +value('鱼获'), landed: +value('连中'), festival: +value('灯会'), harvest: +value('初收'),
        lit: target('春灯').visible, message: value('春宴提示'),
        state: value('状态'), day: +value('天'), money: +value('钱'), slot: +value('选中'),
        item: value('物品'), items: value('物品名', 'list'), counts: value('物品数', 'list').map(Number),
        tilled: value('土', 'list').includes('干'), seed, age: +value('作物天', 'list')[seed],
        hint: +value('工具提示'), farmer: value('农场主'), quest: +value('水车修复'),
        met: +value('结识小满'), width: +value('地图列数'), height: +value('地图行数'),
        hero: target('主角').x, camera: target('取景器')._sceneView?.camera?.x,
        wheel: target('溪涧水车').currentCostume, indoors: +value('室内'),
        issues: [...tree.bindings].filter(n => n.bindingError).map(n => n.bindingError),
        title: !!tree.get('序/日落')?.image, empty: !tree.get('田/图8')?.image,
        time: +value('时间'), heroY: target('主角').y, aim: +value('目标格') - 1
    };
});
async function expect(name, test, timeout = 8000) {
    const start = Date.now();
    let s;
    do {
        s = await read();
        if (test(s)) {
            check(name, true);
            return s;
        }
        await sleep(125);
    } while (Date.now() - start < timeout);
    throw Error(name + ' ' + JSON.stringify(s));
}
async function click(name) {
    // Query only the position. Browser pointer events must pass through the real stage.
    const pos = await page.evaluate(id => {
        const rt = window.__engine.vm.runtime;
        const tree = rt.gameUI.current;
        const n = tree.get(id);
        if (!n?.onStage) throw Error('控件未显示 ' + id);
        const [x, y] = tree.position(n);
        const box = document.querySelector('.stage-panel.is-fullscreen .stage-stack').getBoundingClientRect();
        return [box.left + box.width * (.5 + x / rt.stageWidth), box.top + box.height * (.5 - y / rt.stageHeight)];
    }, name);
    await page.mouse.click(...pos);
    await sleep(480);
}
async function press(key) {
    await page.keyboard.down(key);
    await sleep(350);
    await page.keyboard.up(key);
    await sleep(650);
}
async function walk(key, axis, limit, sign) {
    await page.keyboard.down(key);
    try {
        await page.waitForFunction((prop, goal, direction) =>
            window.__engine.vm.runtime.getSpriteTargetByName('主角')[prop] * direction >= goal * direction,
        {timeout: 6500}, axis, limit, sign);
    } finally {
        await page.keyboard.up(key);
    }
    await sleep(350);
}
async function fish(capture = false) {
    await click('宴/莲池');
    if (capture) await shot('pond');
    for (let i = 1; i <= 3; i++) {
        await page.waitForFunction(() => {
            const stage = window.__engine.vm.runtime.getTargetForStage();
            const val = name => +stage.lookupVariableByNameAndType(name, '').value;
            return !val('鱼锁') && Math.abs(val('浮标') - val('鱼位')) < 14;
        }, {timeout: 12000});
        if (i === 2) await click('钓/提竿');
        else await page.keyboard.press('Space');
        await expect('收线命中 ' + i, s => s.landed === i);
    }
}
async function sail(route, mixed = false) {
    await click('港/出航' + route);
    const legs = route ? 8 : 6;
    for (let i = 1; i <= legs; i++) {
        await page.waitForFunction(leg => {
            const rt = window.__engine.vm.runtime;
            return +rt.getTargetForStage().lookupVariableByNameAndType('水程', '').value === leg &&
                rt.gameUI.current.get('舟/灯油箱')?.onStage;
        }, {timeout: 5000}, i);
        const s = await read();
        if (s.lane === s.reef) throw Error('灯油和礁石占用同一水道');
        if (i % 2 === 0 && new Set([s.lane, s.reef, s.gemLane]).size !== 3) throw Error('宝珠水道冲突');
        if (mixed) await page.keyboard.press('asd'[i === 1 ? s.reef : i % 2 ? s.lane : s.gemLane]);
        else if (i === 1 && !route) await click('舟/驶' + s.lane);
        else await page.keyboard.press('asd'[s.lane]);
        if (i === 2 && !route && !mixed) {
            await sleep(870);
            await shot('river');
        }
    }
    if (mixed) return expect('触礁扣耐久，三珠两箱，货仓加成且连收中断', s => s.state === '归' &&
        s.trips === 3 && s.hull === 4 && s.pearls === 3 && s.cargo === 2 && s.freight === 175 && s.oil === 6);
    return expect(route ? '急流全收集、连收奖励' : '浅滩全收集、连收奖励', s => s.state === '归' &&
        s.trips === route + 1 && s.cargo === legs && s.hull === 5 && s.freight === (route ? 206 : 92));
}
try {
    await boot(page);
    await loadSb3(page, file);
    const missing = await page.evaluate(() => [
        'gandiUI', 'gandiScene', 'gandiPhysics', 'gandiInput', 'gandiTilemap',
        'gandiAnimation', 'gandiParticles', 'gandiLighting'
    ].filter(id => !window.__engine.vm.extensionManager.isExtensionLoaded(id)));
    check('八个扩展加载成功', !missing.length, missing.join(', '));
    await page.evaluate(compiled => {
        const vm = window.__engine.vm;
        vm.setCompilerOptions({enabled: compiled});
        const el = document.querySelector('.stage-panel button[title="全屏"],.stage-panel button[title="Fullscreen"]');
        el.click();
    }, process.env.COMPILED !== '0');
    await page.waitForSelector('.stage-panel.is-fullscreen .stage-stack');
    await page.evaluate(() => window.__engine.vm.greenFlag());
    await page.waitForFunction(() => window.__engine.vm.runtime.gameUI?.current?.get('序/启程')?.onStage);
    await expect('标题图加载，地图为 48 × 32', s => s.title && s.width === 48 && s.height === 32 && s.state === '标题');
    await sleep(900);
    await expect('作品自带的像素字体已载入', s => s.fontReady);
    await shot('title');
    await click('序/启程');
    await expect('进入农场，空槽没有图标', s => s.state === '玩' && s.empty && s.money === 500 && s.counts[5] === 15);
    await sleep(1800);
    const lights = await page.evaluate(() => {
        const rt = window.__engine.vm.runtime;
        const fx = rt[Symbol.for('gandi.lighting.runtime')].lighting;
        return fx.collectLights(rt.getTargetForStage()).filter(l => l.shader).map(l => ({
            compiled: !!fx.pipeline._customLights?.get(l.shader), params: l.shaderParams,
            error: fx.pipeline.shaderError(l.shader)
        }));
    });
    check('两份 GLSL 在舞台编译成功且灯光参数独立', lights.length === 2 &&
        lights.every(l => l.compiled && !l.error) &&
        lights.some(l => l.params[0] === .46 && l.params[1] === 0) &&
        lights.some(l => l.params[0] === 0 && l.params[1] === 1.65), JSON.stringify(lights));
    await shot('farm');
    const wind = (await read()).vegetation;
    await expect('风吹动不同位置的树木和花草', s => wind && s.vegetation !== wind);
    await press('h');
    await expect('赏景时隐藏操作栏', s => s.state === '景');
    await shot('meadow');
    await press('h');
    await expect('退出赏景，恢复操作', s => s.state === '玩');
    await press('j');
    await expect('锄头翻土', s => s.tilled);
    await click('田/行囊');
    await click('包/格6');
    await shot('bag');
    await click('包/装备');
    await expect('背包装备种子', s => s.slot === 6 && s.item === '防风草种子');
    await press('j');
    const planted = await expect('播种一次，消耗一包', s => s.seed >= 0 && s.counts[5] === 14);
    await click('田/偏好');
    await click('设/提示开关');
    await expect('开关写回', s => s.hint === 0);
    await click('设/农场主');
    await page.keyboard.down('Control');
    await page.keyboard.press('a');
    await page.keyboard.up('Control');
    await page.keyboard.sendCharacter('青苗');
    await click('设/关闭');
    await expect('中文输入写回', s => s.farmer === '青苗');
    await click('田/小满');
    await sleep(750);
    await shot('dialog');
    for (let i = 0; i < 3; i++) await click('话/继续');
    await expect('三页对话后接受委托', s => s.met === 1 && s.state === '玩');
    await click('田/水车');
    await click('修/修好');
    await expect('缺材料无法修复', s => s.state === '修' && s.quest === 0);
    await click('修/集市');
    for (const id of ['木头', '木头', '石头']) await click('店/' + id);
    await expect('购买材料，扣除 85 金', s => s.money === 415 && s.counts[7] === 2 && s.counts[8] === 1);
    await click('店/关闭');
    await click('田/水车');
    await click('修/修好');
    await expect('交付材料后修复水车', s => s.state === '庆' && s.quest === 1 && !s.items[7] && !s.items[8]);
    await click('庆/继续');
    const frame = (await read()).wheel;
    await expect('水车动画推进', s => s.wheel !== frame);
    await click('田/偏好');
    await click('设/黄昏');
    await expect('时间进入黄昏', s => s.time >= 1080);
    await sleep(1500);
    await shot('dusk');
    const before = await read();
    await page.keyboard.down('d');
    try {
        await expect('角色和相机向右移动', s => s.hero > before.hero + 14 && s.camera > before.camera + 5);
    } finally {
        await page.keyboard.up('d');
    }
    await click('田/休息');
    await click('话/继续');
    await expect('过夜结算', s => s.state === '结算');
    await click('夜/明日');
    const end = await expect('次日醒来，未浇水的作物自动生长', s => s.day === 2 && s.indoors === 1 &&
        s.state === '玩' && s.seed === planted.seed && s.age === 1 && s.money === 415);
    await shot('morning');
    for (let day = 3; day <= 5; day++) {
        await click('田/休息');
        await click('话/继续');
        await expect('第 ' + day + ' 天前结算', s => s.state === '结算');
        await click('夜/明日');
        await expect('第 ' + day + ' 天作物生长', s => s.state === '玩' && s.day === day &&
            s.seed === planted.seed && s.age === day - 1);
    }
    // Walk from the bed to the doorway and face the original plot.
    await walk('a', 'x', 2533, -1);
    await walk('s', 'y', -277, -1);
    await expect('走出农舍', s => !s.indoors && s.state === '玩');
    await walk('d', 'x', 331, 1);
    await walk('s', 'y', -363, -1);
    await expect('面前是成熟的防风草', s => s.aim === planted.seed && s.age === 4);
    await shot('harvest');
    await press('k');
    await expect('收获进入背包', s => s.seed < 0 && s.items[7] === '防风草' && s.counts[7] === 1);
    await click('田/行囊');
    await click('包/格8');
    await click('包/出售');
    await expect('出售后腾出格子，增加 35 金', s => !s.items[7] && s.money === 450 && s.empty);
    await click('包/关闭');
    await click('田/水车');
    await click('宴/点灯');
    await expect('出售后保留初收记录，缺鱼不能点灯', s => s.harvest === 1 &&
        s.state === '宴' && !s.festival && s.message.includes('还缺'));
    await fish(true);
    await expect('钓获锦鲤后回到请柬', s => s.fish === 1 && s.state === '宴');
    await click('宴/点灯');
    await expect('首次点灯', s => s.festival === 1 && s.state === '灯' && s.lit);
    await sleep(2400);
    await shot('festival');
    await click('灯/继续');
    await expect('灯会后继续经营，农舍挂灯', s => s.state === '玩' && s.lit);
    await click('田/偏好');
    await click('设/黄昏');
    await sleep(1900);
    await shot('lanterns');
    await click('田/偏好');
    await click('设/黄昏');
    await expect('月夜仍能经营', s => s.time >= 1200 && s.state === '玩' && s.lit);
    await sleep(1200);
    await shot('night');
    await press('h');
    await shot('moonlight');
    await press('h');
    await click('田/格6');
    await press('j');
    const second = await expect('原地补种第二批作物', s => s.seed === planted.seed && s.age === 0);
    await click('田/市集');
    await click('店/木头');
    await click('店/木头');
    await click('店/关闭');
    await click('田/商会');
    await shot('guild');
    await click('会/记账');
    await expect('开放渡口的第五天手记', s => s.savedDay === 5 && s.saved && s.state === '会');
    // Copy the game's portable checkpoint only. Do not capture live clone or UI state.
    const snapshot = await page.evaluate(() => {
        const stage = window.__engine.vm.runtime.getTargetForStage();
        const names = ['手记', '记物品名', '记物品数', '记出货名', '记出货数',
            '田号', '田土', '田种', '田龄', '已清理', '有记录', '记录日'];
        return Object.fromEntries(names.map(name => [name,
            stage.lookupVariableByNameAndType(name, ['有记录', '记录日'].includes(name) ? '' : 'list').value]));
    });
    fs.writeFileSync(path.join(OUT, 'creek-day5.json'), JSON.stringify(snapshot));
    await click('会/菜单');
    await expect('缺菜不扣货、不结算', s => !s.orders && s.money === 390);
    await click('会/木单');
    await click('会/木单');
    await expect('同日同单只能交一次', s => s.orders === 1 && s.money === 458 && !s.items[7]);
    await click('会/鱼单');
    await expect('茶楼消耗一尾鱼，保留灯会印记', s => s.orders === 2 && !s.fishStock && s.fish === 1 && s.money === 554);
    await click('会/暖棚');
    await click('会/暖棚');
    await click('会/包铜');
    await expect('暖棚和包铜各扣一次', s => s.greenhouse === 1 && s.money === 249);
    await click('会/前往');
    await click('港/修建');
    await click('港/出航1');
    await expect('未通航不能重燃灯塔或进入急流', s => !s.tower && s.state === '港' && s.money === 249);
    await shot('wharf');
    await click('港/出航0');
    await click('舟/撤退');
    await expect('半途返航没有运费', s => s.state === '归' && !s.trips && !s.oil && s.money === 249);
    await click('归/继续');
    await sail(0);
    await shot('haul');
    await click('归/继续');
    await sail(1);
    await click('归/继续');
    await click('港/修建');
    await expect('修复灯塔只消耗八箱灯油和 150 金', s => s.state === '塔' && s.tower === 1 && s.oil === 6 && s.money === 397);
    await sleep(1400);
    await shot('beacon');
    await click('塔/继续');
    await click('田/商会');
    await click('会/前往');
    await click('港/小馆');
    await click('栈/鲤席');
    await expect('小馆缺食材不扣灯油', s => s.state === '栈' && s.inn.includes('需要') && !s.dinners && s.oil === 6);
    await click('栈/关门');
    await click('港/返回');
    await click('会/记账');
    await expect('记录商会进度', s => s.saved && s.savedDay === 5 && s.state === '会');
    await click('会/关闭');
    check('没有绑定错误', !end.issues.length, end.issues.join(', '));
    await page.evaluate(async () => {
        const engine = window.__engine;
        engine.vm.stopAll();
        const blob = await engine.vm.saveProjectSb3();
        await engine.loadProject(await blob.arrayBuffer());
        engine.vm.greenFlag();
    });
    await page.waitForFunction(() => window.__engine.vm.runtime.gameUI?.current?.get('序/启程')?.onStage);
    await expect('保存并重新载入后可回到标题', s => s.title && s.width === 48 && s.state === '标题');
    await sleep(800);
    await expect('标题可继续旅程，像素字体随存档恢复', s => s.canContinue && s.fontReady);
    await click('序/续行');
    await expect('读档重建作物、建筑、背包与当日订单', s => s.state === '玩' && s.tower &&
        s.greenhouse && s.lit && s.woodDone && s.trips === 2 && s.oil === 6 && s.money === 397 &&
        s.day === 5 && s.seed === second.seed && s.cropClones === 1 && s.counts[5] === second.counts[5]);
    await click('田/休息');
    await click('话/继续');
    await expect('读档后再次结算', s => s.state === '结算');
    await click('夜/明日');
    await expect('暖棚加速、订单刷新、清晨自动记录', s => s.state === '玩' && s.day === 6 &&
        s.age === 2 && !s.woodDone && s.savedDay === 6);
    await click('田/市集');
    await click('店/木头');
    await click('店/木头');
    await click('店/关闭');
    await click('田/商会');
    await click('会/木单');
    await expect('灯塔带来每单 20 金加成', s => s.money === 425 && s.orders === 3);
    await click('会/货仓');
    await click('会/前往');
    await click('港/小馆');
    await expect('小馆白天歇业', s => s.state === '港' && s.navigation.includes('傍晚'));
    await click('港/关闭');
    await click('田/水车');
    await fish();
    await expect('新钓的鱼可以留给小馆', s => s.fishStock === 1 && s.state === '宴');
    await click('宴/关闭');
    await click('田/偏好');
    await click('设/黄昏');
    await click('田/商会');
    await click('会/前往');
    await click('港/小馆');
    await shot('inn');
    await click('栈/鲤席');
    await click('栈/鲤席');
    await expect('一晚一席，扣一尾鱼和两箱灯油', s => s.served && s.dinners === 1 && s.inn.includes('打烊') &&
        s.oil === 4 && !s.fishStock && s.money === 443);
    await click('栈/关门');
    await sail(0, true);
    await click('归/关闭');
    await expect('关闭清单回到农场，结算一次', s => s.state === '玩' && s.money === 618 && !s.issues.length);
    await click('田/休息');
    await click('话/继续');
    await expect('夜市后结算', s => s.state === '结算');
    await click('夜/明日');
    await expect('隔日可再开席', s => s.day === 7 && !s.served && s.dinners === 1 && s.savedDay === 7);
    await page.evaluate(() => window.__engine.vm.greenFlag());
    await page.waitForFunction(() => window.__engine.vm.runtime.gameUI?.current?.get('序/启程')?.onStage);
    await sleep(900);
    await click('序/启程');
    await expect('新游戏恢复初始物品和委托', s => s.state === '玩' && s.quest === 0 &&
        s.met === 0 && s.money === 500 && s.counts[5] === 15 && s.seed === -1 && s.day === 1 &&
        !s.lit && !s.festival && !s.harvest && !s.fish);
    check('没有未捕获异常', !page.errs.length, page.errs.join('\n'));
} catch (err) {
    check('实机流程', false, String(err.stack || err));
    await shot('failure').catch(() => {});
} finally {
    finish();
    await browser.close();
}
