// SPDX-License-Identifier: MIT
// 真实世界绘制表、图层变更、地图切行和透明度。用纯色读像素，避免把抗锯齿或主题当成测试结果。
import {boot, checker, launch} from './lib.mjs';

const {page, browser} = await launch({width: 1400, height: 900});
const {check, finish} = checker();
try {
    await boot(page, {timeout: 120000});
    const tests = await page.evaluate(async () => {
        const {vm} = window.__engine;
        await vm.extensionManager.loadExtensionURL(location.origin + '/engine/gandi-lighting.js');
        await vm.extensionManager.loadExtensionURL('gandiShader');
        const rt = vm.runtime;
        const r = rt.renderer;
        const gl = r.gl;
        const editor = await import('/src/engine/pages/fx/data.ts');
        const actor = editor.sprites()[0];
        await vm.duplicateSprite(actor.id);
        const mapActor = editor.sprites().find(t => t !== actor);
        mapActor.setVisible(false);
        const light = editor.lightingHandle().extension;
        const shaders = rt.gameShaders;
        let tick = 0;
        shaders.clock = {delta: () => tick};
        const out = [];
        const test = (name, ok, detail) => out.push([name, !!ok, JSON.stringify(detail)]);
        const op = (name, args, target = actor) => rt.getOpcodeFunction('gandiShader_' + name)(
            {NAME: '主层', ...args}, {target, stackFrame: {}});
        const attach = (SOURCE, target = actor, NAME = '主层') => op('attach', {TARGET: '_myself_', SOURCE, NAME}, target);
        const red = 'vec4 overlay(Surface s) { return vec4(1.,0.,0.,s.color.a*s.occlusion); }';
        const query = 'vec4 overlay(Surface s) {return vec4(s.frontID/255.,s.frontLayer/255.,s.occlusion,1.);}';
        const value = (target, PROP) => op('actorValue', {TARGET: '_myself_', PROP}, target);
        const idPixel = (target, alpha = 255) => [value(target, 'objectID'), value(target, 'layer'), alpha];
        const exact = (a, b) => a.every((v, i) => v === b[i]);
        const draw = (allowError = false) => {
            light.lightRig.refresh();
            light.materialRig.refresh();
            light.lighting.flush();
            shaders.step();
            r.dirty = true;
            r.draw();
            if (gl.getParameter(gl.FRAMEBUFFER_BINDING)) throw Error('绘制结束时仍绑定离屏缓冲');
            const err = gl.getError();
            const msg = shaders.errors.get(actor) || shaders.errors.get(wall) || shaders.errors.get(mapActor);
            if (err || (msg && !allowError) || r.lighting.error) throw Error('WebGL ' + err + ' ' + (msg || r.lighting.error));
        };
        const pixel = (x = 0, y = 0) => {
            const rgba = new Uint8Array(4);
            gl.readPixels((.5 + x / rt.stageWidth) * gl.canvas.width, (.5 + y / rt.stageHeight) * gl.canvas.height,
                1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
            return Array.from(rgba.slice(0, 3));
        };
        const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 3);
        const canvas = (color, width = 96, height = 64) => {
            const c = document.createElement('canvas');
            c.width = width;
            c.height = height;
            const ctx = c.getContext('2d');
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, width, height);
            return c;
        };
        const wall = actor.makeClone();
        const second = actor.makeClone();
        rt.addTarget(wall);
        rt.addTarget(second);
        const blue = canvas('#00f');
        const black = canvas('#000');
        const hole = canvas('#000');
        hole.getContext('2d').clearRect(32, 0, 32, 64);
        const skin = (t, image) => r.updateDrawableSkinId(t.drawableID, r.createBitmapSkin(image, 1, [48, 32]));
        for (const t of [actor, wall, second]) {
            t.setVisible(true);
            t.setXY(0, 0);
            t.goToFront();
        }
        skin(actor, blue);
        skin(wall, hole);
        skin(second, black);
        second.setVisible(false);
        editor.setScene({on: false});
        draw();
        test('普通世界不创建遮挡缓冲', !r._materials?.occlusion && same(pixel(), [0, 0, 255]) &&
            same(pixel(-32), [0, 0, 0]), [pixel(), pixel(-32)]);
        attach(red);
        draw();
        const pass = r._materials.occlusion;
        test('单入口保留未遮挡底色，洞口透明，左右遮挡处叠加',
            same(pixel(), [0, 0, 255]) && same(pixel(-32), [255, 0, 0]) &&
            same(pixel(32), [255, 0, 0]) && pass.mask && !pass.color, [pixel(), pixel(-32), pixel(32)]);
        actor.goToFront();
        draw();
        test('换到前面后不把身后的克隆当成遮挡', same(pixel(-32), [0, 0, 255]), pixel(-32));
        wall.goToFront();
        second.setVisible(true);
        second.goToFront();
        wall.setEffect('ghost', 50);
        second.setEffect('ghost', 50);
        draw();
        test('两层 50% 幽灵前景合成 75% 遮挡，洞口只有一层',
            same(pixel(-32), [191, 0, 16]) && same(pixel(), [128, 0, 64]), [pixel(-32), pixel()]);
        test('只查询遮挡率时无需对象索引', !pass.ranks && !pass.table);
        attach(query);
        draw();
        const top = idPixel(second);
        test('半透明像素返回最前方克隆编号和顺序，覆盖率独立合成',
            exact(pixel(-32).slice(0, 2), top) && exact(pixel().slice(0, 2), top) &&
            Math.abs(pixel(-32)[2] - 192) <= 1 && Math.abs(pixel()[2] - 128) <= 1,
            [pixel(-32), pixel(), top]);
        wall.goToFront();
        draw();
        test('换序后同一位置穿过透明洞读取下一层', exact(pixel(-32).slice(0, 2), idPixel(wall)) &&
            exact(pixel().slice(0, 2), idPixel(second)), [pixel(-32), pixel(), idPixel(wall), idPixel(second)]);
        attach('vec4 overlay(Surface s){vec2 p = s.uv+vec2(32.*s.pixelSize.x,0.);' +
            'return vec4(sampleObject(p)/255.,sampleLayer(p)/255.,sampleObject(s.uv+vec2(30.)),1.);}');
        draw();
        test('邻域对象与图层读取相同位置，屏幕以外为零', exact(pixel(-32), idPixel(second, 0)) &&
            exact(pixel(), idPixel(wall, 0)), [pixel(-32), pixel()]);
        second.setVisible(false);
        wall.setEffect('ghost', 0);
        second.goToFront();
        attach(query);
        draw();
        test('仅有自身的像素不报告前景', exact(pixel(), [0, 0, 0]), pixel());
        const rankTexture = pass.ranks.texture;
        const table = pass.table;
        attach('vec4 shade(Surface s){ return vec4(s.objectID/255.,s.layer/255.,0.,1.); }');
        draw();
        test('自身编号与层序对齐积木，切换后释放前景索引',
            exact(pixel(), idPixel(actor, 0)) && !gl.isTexture(rankTexture) && !gl.isTexture(table) &&
            !pass.mask, [pixel(), idPixel(actor, 0)]);
        attach(red);
        attach('vec4 shade(Surface s){return vec4(0.,1.,0.,.5*s.color.a);}', wall);
        draw();
        test('前景 shader 改过的 alpha 也进入遮挡', same(pixel(-32), [128, 64, 64]), pixel(-32));
        op('remove', {}, wall);
        attach('vec4 overlay(Surface s){return vec4(sampleOcclusion(s.uv + vec2(32.*s.pixelSize.x,0.)),' +
            'sampleOcclusion(s.uv + vec2(20.,0.)),s.occlusion,1.);}');
        draw();
        test('造型 UV 邻域读取与舞台外取零', same(pixel(-32), [0, 0, 255]) &&
            same(pixel(), [255, 0, 0]), [pixel(-32), pixel()]);
        actor.setRotationStyle('left-right');
        actor.setDirection(-90);
        r.updateWorldShake(60, 20);
        draw();
        test('镜像和镜头移动后仍沿造型的正 U 取样', same(pixel(92, 20), [0, 0, 255]) &&
            same(pixel(60, 20), [255, 0, 0]), [pixel(92, 20), pixel(60, 20)]);
        r.updateWorldShake(0, 0);
        actor.setDirection(90);
        attach('vec4 shade(Surface s){return vec4(1.,s.occlusion,sampleOcclusion(s.uv),s.color.a);}' +
            'vec4 overlay(Surface s){return vec4(s.color.r*p_strength,s.time,sampleSource(s.uv).b,s.occlusion);}');
        op('setParameter', {PROP: 'strength', VALUE: .25});
        tick = .5;
        draw();
        tick = 0;
        test('shade 读数为零，overlay 读取完整底色、原图、时间及参数',
            same(pixel(-32), [64, 128, 255]) && same(pixel(), [255, 0, 0]), [pixel(-32), pixel()]);
        attach(red);
        attach('vec4 overlay(Surface s){return vec4(0.,1.,0.,.5*s.color.a*s.occlusion);}', actor, '补色');
        draw();
        test('同一角色多层按顺序合成', same(pixel(-32), [128, 128, 0]), pixel(-32));
        actor.setEffect('ghost', 50);
        draw();
        test('角色幽灵只在各层合成后乘一次', same(pixel(-32), [64, 64, 0]), pixel(-32));
        actor.setEffect('ghost', 0);
        op('remove', {NAME: '补色'});
        second.setVisible(true);
        second.setEffect('ghost', 0);
        attach('vec4 overlay(Surface s){return vec4(0.,1.,sampleBehind(vec2(0.)).r,.5*s.color.a*s.occlusion);}', wall);
        draw();
        test('多角色前排叠加仍在最上，sampleBehind 不读已叠加颜色',
            same(pixel(-32), [128, 128, 0]) && same(pixel(), [255, 0, 0]), [pixel(-32), pixel()]);
        op('remove', {}, wall);
        second.setVisible(false);
        attach(red + 'Material material(Surface s,Material m){m.emission = vec3(0.,.5,0.); return m;}');
        editor.setScene({on: true, sun: false, sunShadows: false, ambientIntensity: 0, skyIntensity: 0,
            film: false, bevel: 0, specular: 0, bloom: 0, mist: 0});
        draw();
        test('光照帧保留材质自发光，叠加色不二次受光', pixel()[1] > 100 &&
            pixel(-32)[0] > 220 && pixel(-32)[1] < 5, [pixel(), pixel(-32)]);
        editor.setScene({on: false});
        attach(red);
        op('attach', {TARGET: '_world_', NAME: '世界', SOURCE: 'invert'});
        const ui = canvas('#0f0', 16, 16);
        ui.getContext('2d').clearRect(0, 0, 8, 16);
        r.setUIOverlay(ui);
        draw();
        test('先叠加再经世界后处理，界面保持独立', same(pixel(-32), [0, 255, 255]) &&
            same(pixel(32), [0, 255, 0]), [pixel(-32), pixel(32)]);
        r.setUIOverlay(null);
        op('remove', {NAME: '世界'});
        rt.disposeTarget(second);
        rt.disposeTarget(wall);
        draw();
        test('克隆销毁后不留遮挡', same(pixel(-32), [0, 0, 255]), pixel(-32));
        const tm = rt.tilemaps;
        const set = tm.addTileset(mapActor, {name: '墙', tileWidth: 32, tileHeight: 32, tiles: {1: {name: '砖'}}});
        set.atlas = r.tilemap.createAtlas();
        tm._fillAtlas(set, canvas('#000', 32, 32), 1);
        const map = tm.addMap(mapActor, {name: '院子', cols: 2, rows: 2, tileWidth: 32, tileHeight: 32, layers: ['墙']});
        map.slotOf(set.id);
        const layer = map.getLayer('墙');
        layer.set(0, 0, 1);
        layer.set(1, 1, 1);
        tm._syncAtlases(mapActor.sprite);
        tm.ensure(mapActor);
        mapActor.setXY(0, 0);
        mapActor.setVisible(true);
        mapActor.goToFront();
        draw();
        test('世界内前景瓦片与空格逐像素区分', same(pixel(-16, 16), [255, 0, 0]) &&
            same(pixel(16, 16), [0, 0, 255]), [pixel(-16, 16), pixel(16, 16)]);
        attach(query);
        draw();
        test('地图层绘制编号逐像素生效', exact(pixel(-16, 16), idPixel(mapActor)) &&
            exact(pixel(16, 16), [0, 0, 0]), [pixel(-16, 16), idPixel(mapActor), pixel(16, 16)]);
        attach(red);
        layer.set(0, 0, 0);
        draw();
        test('当帧挖开地图后能看到角色原色', same(pixel(-16, 16), [0, 0, 255]), pixel(-16, 16));
        layer.set(0, 0, 1);
        layer.sort = 'row';
        actor.goToFront();
        actor.setXY(0, 18);
        draw();
        const above = [pixel(-16, 16), pixel(16, -8)];
        attach(query);
        draw();
        test('地图切行后层序反映实际绘制位置，同层不同切片共享编号',
            pixel(16, -8)[0] === value(mapActor, 'objectID') && pixel(16, -8)[1] > value(actor, 'layer') &&
            exact(pixel(-16, 16), [0, 0, 0]), [pixel(16, -8), idPixel(actor), pixel(-16, 16)]);
        attach(red);
        actor.setXY(0, -12);
        draw();
        test('按行遮挡只看脚底以南的部分，走到前面后解除',
            same(above[0], [0, 0, 255]) && same(above[1], [255, 0, 0]) &&
            same(pixel(16, -8), [0, 0, 255]), [...above, pixel(16, -8)]);
        layer.sort = 'layer';
        mapActor.goToFront();
        const mask = pass.mask.texture;
        const color = pass.color?.texture;
        op('remove', {});
        draw();
        test('移除最后一个 overlay 释放共享纹理并恢复普通绘制', !r._materials.occlusion &&
            !gl.isTexture(mask) && (!color || !gl.isTexture(color)) && same(pixel(16, -16), [0, 0, 0]), pixel(16, -16));
        const file = {name: 'veil', assetId: 'plain', dataFormat: 'glsl', asset: 'vec4 shade(Surface s){ return s.color; }'};
        rt.gandi.assets.push(file);
        attach('veil.glsl');
        draw();
        const plain = pixel(16, -16);
        file.asset = red;
        file.assetId = 'red';
        draw();
        const fresh = pixel(16, -16);
        file.asset = 'vec4 overlay(Surface s){return s.notAField;}';
        file.assetId = 'error';
        draw(true);
        test('文件新增入口后当帧显示，编译失败保留有效版本', same(plain, [0, 0, 0]) &&
            same(fresh, [255, 0, 0]) && same(pixel(16, -16), fresh) && shaders.errors.has(actor),
            [plain, fresh, pixel(16, -16), shaders.errors.get(actor)]);
        file.asset = 'vec4 shade(Surface s){return s.color;}';
        file.assetId = 'repaired';
        draw();
        test('热改回普通着色器不留缓冲和错误', !r._materials.occlusion &&
            same(pixel(16, -16), plain) && !shaders.errors.has(actor), pixel(16, -16));
        op('remove', {});
        layer.sort = 'row';
        actor.goToFront();
        const north = actor.makeClone();
        rt.addTarget(north);
        skin(north, blue);
        north.goToFront();
        north.setXY(0, 18);
        draw();
        draw();
        const a = [value(actor, 'layer'), value(north, 'layer')];
        actor.setXY(0, 18);
        north.setXY(0, -12);
        draw();
        const b = [value(actor, 'layer'), value(north, 'layer')];
        test('没有着色器也可按需读取切行层序，不创建额外纹理',
            a[0] > a[1] && b[0] < b[1] && !r._materials.occlusion && !r._orderObserver?.mask, [a, b]);
        rt.disposeTarget(north);
        layer.sort = 'layer';
        actor.setXY(0, 0);
        mapActor.goToFront();
        const roof = map.addLayer({name: '檐'});
        roof.set(0, 0, 1);
        const roofID = tm.ensure(mapActor).entries[1].drawableID;
        attach(query);
        draw();
        test('同一地图的不同图层返回各自的绘制编号和层序',
            exact(pixel(-16, 16), [roofID + 1, r.getMaterialOrder(roofID), 255]) &&
            exact(pixel(16, -16), idPixel(mapActor)) && pixel(-16, 16)[1] > pixel(16, -16)[1],
            [pixel(-16, 16), pixel(16, -16)]);
        op('remove', {});
        op('attachPart', {KIND: '_layer_', ID: '檐', SOURCE:
            'vec2 deform(Surface s){return vec2(s.layer > 0. ? 8. : 0.,0.);}' +
            'vec4 shade(Surface s){return vec4(s.objectID/255.,s.layer/255.,1.,1.);}'}, mapActor);
        draw();
        test('地图顶点和片元都能取得本层身份', exact(pixel(4, 16),
            [roofID + 1, r.getMaterialOrder(roofID), 255]), [pixel(4, 16), roofID + 1, r.getMaterialOrder(roofID)]);
        op('remove', {}, mapActor);
        mapActor.setVisible(false);
        const batch = [];
        const small = r.createBitmapSkin(canvas('#000', 8, 8), 1, [4, 4]);
        for (let i = 0; i < 264; i++) {
            const id = r.createDrawable('sprite');
            r.updateDrawableSkinId(id, small);
            r.updateDrawablePosition(id, [0, 0]);
            r.updateDrawableVisible(id, true);
            batch.push(id);
        }
        const tail = batch[batch.length - 1];
        const before = r._batchStats.sprites;
        attach('vec4 overlay(Surface s){return vec4(mod(s.frontID,256.),floor(s.frontID/256.),' +
            'floor(s.frontLayer/256.),255.)/255.;}');
        draw();
        const packed = pixel();
        test('实例批次中编号与层序超过 255 不会截断或串号',
            exact(packed, [(tail + 1) & 255, (tail + 1) >> 8, r.getMaterialOrder(tail) >> 8]) &&
            r._batchStats.sprites - before >= batch.length * 3, [packed, tail + 1, r.getMaterialOrder(tail), r._batchStats]);
        const capture = r._materials.occlusion;
        capture.releaseRanks();
        const create = gl.createTexture;
        let rejected;
        try {
            gl.createTexture = () => null;
            rejected = !capture.uploadTable();
        } finally {
            gl.createTexture = create;
        }
        draw();
        test('对象索引纹理创建失败后可在原顺序下重试',
            rejected && gl.isTexture(capture.table) && exact(pixel(), packed), pixel());
        for (const id of batch) r.destroyDrawable(id, 'sprite');
        r.destroySkin(small);
        op('remove', {});
        return out;
    });
    for (const result of tests) check(...result);
    check('浏览器无异常', !page.errs.length, page.errs.join('\n'));
    finish();
} finally {
    await browser.close();
}
