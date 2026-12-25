// SPDX-License-Identifier: MIT
// 同一几何、同一灯光。对照像素同时检查材质效果和不应改变的对象。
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
        const light = editor.lightingHandle().extension;
        const shaders = rt.gameShaders;
        let tick = 0;
        shaders.clock = {delta: () => tick};
        const out = [];
        const test = (name, ok, detail) => out.push([name, !!ok, JSON.stringify(detail)]);
        const op = (name, args) => rt.getOpcodeFunction('gandiShader_' + name)(
            {NAME: '测试', ...args}, {target: actor, stackFrame: {}});
        const attach = (SOURCE, NAME = '测试') => op('attach', {TARGET: '_myself_', SOURCE, NAME});
        const remove = (NAME = '测试') => op('remove', {NAME});
        const code = body => 'Material material(Surface s, Material m){ ' + body + ' return m; }';
        const draw = (allowError = false) => {
            light.lightRig.refresh();
            light.materialRig.refresh();
            light.lighting.flush();
            shaders.step();
            r.dirty = true;
            r.draw();
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const err = gl.getError();
            const message = shaders.errors.get(actor);
            if (err || r.lighting.error || (!allowError && message)) throw Error('WebGL ' + err + ' ' + (message || r.lighting.error));
        };
        const pixel = (x, y = 0) => {
            const rgba = new Uint8Array(4);
            gl.readPixels((.5 + x / rt.stageWidth) * gl.canvas.width, (.5 + y / rt.stageHeight) * gl.canvas.height,
                1, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
            return Array.from(rgba.slice(0, 3));
        };
        const equal = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 1);
        const canvas = (color, width = 64, height = 64) => {
            const c = document.createElement('canvas');
            c.width = width;
            c.height = height;
            const ctx = c.getContext('2d');
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, width, height);
            return c;
        };
        const clone = actor.makeClone();
        rt.addTarget(clone);
        const skin = r.createBitmapSkin(canvas('#585858'), 1, [32, 32]);
        for (const [i, target] of [actor, clone].entries()) {
            target.setXY(i ? 60 : -60, 0);
            target.setVisible(true);
            r.updateDrawableSkinId(target.drawableID, skin);
        }
        const scene = {on: true, sun: true, sunDirection: 90, sunElevation: 90, sunIntensity: 55, sunColor: '#ffffff',
            sunShadows: false, ambientColor: '#ffffff', ambientIntensity: 12, skyIntensity: 0, film: false,
            bevel: 0, relief: 0, specular: 0, bloom: 0, mist: 0};
        editor.setScene(scene);
        draw();
        const old = pixel(-60);
        test('未加材质的原件与克隆受光相同', equal(old, pixel(60)), old);
        attach(code('m.specular = step(.5, s.uv.x); m.roughness = 0.;'));
        draw();
        const glossy = pixel(-44);
        test('材质可独用，定向光只照亮指定区域，不影响同造型克隆',
            glossy[0] > old[0] + 40 && equal(pixel(-76), old) && equal(pixel(60), old), [pixel(-76), glossy, pixel(60)]);
        attach(code('m.specular = 1.; m.roughness = 1.;'));
        draw();
        test('粗糙表面高光峰值较低', pixel(-60)[0] < glossy[0] - 30 && pixel(-60)[0] > old[0], pixel(-60));
        attach('vec4 shade(Surface s){return vec4(.5,.08,.04,s.color.a);}' +
            code('m.specular = .8; m.roughness = .05; m.metallic = step(.5, s.uv.x);'));
        draw();
        const dielectric = pixel(-76);
        const metal = pixel(-44);
        test('金属反射使用 shade 的底色，非金属保留灯光颜色',
            dielectric[1] > metal[1] + 30 && metal[0] > metal[1] + 25, [dielectric, metal]);
        attach(code('m.lightMask = 0.; m.emission = vec3(.15,0.,0.);'));
        attach(code('m.emission.r *= 2.; m.emission.g = .1;'), '叠加');
        draw();
        const masked = pixel(-60);
        test('叠加依次传递，遮罩为零仍保留原色和加色自发光',
            masked[0] > masked[1] + 25 && masked[1] > masked[2] + 10 && masked[2] > old[2] + 15, masked);
        editor.setScene({on: false});
        draw();
        test('关闭光照仍有自发光，克隆只显示原图', equal(masked, pixel(-60)) && equal(pixel(60), [88, 88, 88]),
            [pixel(-60), pixel(60)]);
        remove('叠加');
        editor.setScene({...scene, sunElevation: 25});
        attach(code('m.normal = vec3(s.uv.x < .5 ? -.8 : .8,0.,.6);'));
        draw();
        const first = [pixel(-76)[0], pixel(-44)[0]];
        editor.setScene({sunDirection: -90});
        draw();
        const second = [pixel(-76)[0], pixel(-44)[0]];
        test('改变太阳方向，法线的亮暗翻转', first[1] > first[0] + 25 && second[0] > second[1] + 25, [first, second]);
        actor.setRotationStyle('left-right');
        actor.setDirection(90);
        attach(code('m.normal = vec3(.8,0.,.6);'));
        draw();
        const facing = pixel(-60);
        actor.setDirection(-90);
        draw();
        test('角色镜像后局部法线跟着翻转', pixel(-60)[0] > facing[0] + 25, [facing, pixel(-60)]);
        actor.setDirection(90);
        editor.setScene({...scene, sun: false});
        light.lighting.previewLight({on: true, x: -60, y: 0, radius: 180, height: 60, color: '#ffffff',
            intensity: 70, halo: 0, shadows: false});
        attach(code('m.specular = 1.; m.roughness = 0.;'));
        draw();
        const local = pixel(-60);
        attach(code('m.specular = 0.;'));
        draw();
        test('点光源的方向和强度进入材质高光', local[0] > pixel(-60)[0] + 25, [local, pixel(-60)]);
        light.lighting.previewLight(null);
        editor.setScene(scene);
        const mask = canvas('#000', 8, 8);
        const ctx = mask.getContext('2d');
        ctx.fillStyle = '#fff';
        ctx.fillRect(4, 0, 4, 8);
        const data = Uint8Array.from(atob(mask.toDataURL().split(',')[1]), c => c.charCodeAt(0));
        const asset = rt.storage.createAsset(rt.storage.AssetType.ImageBitmap, 'png', data, null, true);
        actor.sprite.addCostumeAt({name: '遮罩', dataFormat: 'png', assetId: asset.assetId, asset}, actor.sprite.costumes.length);
        attach('uniform sampler2D p_mask; // @遮罩 遮罩\n' + code(
            'm.specular = texture(p_mask,s.uv).r; m.roughness = step(.5,fract(s.time));'));
        for (let i = 0; i < 150 && !shaders.get(actor, '测试').textures.mask.image; i++) {
            await new Promise(resolve => setTimeout(resolve, 20));
        }
        draw();
        const bright = pixel(-44);
        tick = .6;
        draw();
        tick = 0;
        test('贴图与时间控制同一个像素的高光', equal(pixel(-76), old) && bright[0] > pixel(-44)[0] + 30,
            [pixel(-76), bright, pixel(-44)]);
        const file = {name: 'coat', assetId: 'v1', dataFormat: 'glsl', asset: code('m.emission.r = .3;')};
        rt.gandi.assets.push(file);
        attach('coat.glsl');
        draw();
        const red = pixel(-60);
        file.assetId = 'v2';
        file.asset = code('m.emission.b = .3;');
        draw();
        const blue = pixel(-60);
        file.assetId = 'v3';
        file.asset = code('m.brokenField = .4;');
        draw(true);
        test('文件热改，错误版本保留上一份有效材质',
            red[0] > red[2] + 40 && blue[2] > blue[0] + 40 && equal(pixel(-60), blue) && shaders.errors.has(actor),
            [red, blue, shaders.errors.get(actor)]);
        attach('vec4 shade(Surface s) {return s.color;}');
        draw();
        test('切回普通着色器时照明与旧画面一致', equal(pixel(-60), old));
        remove();
        rt.disposeTarget(clone);
        const tm = rt.tilemaps;
        const tag = tm.addTag(actor, '晶体');
        const set = tm.addTileset(actor, {name: 'tiles', tileWidth: 32, tileHeight: 32,
            tiles: {1: {name: '矿', tags: [tag.id]}, 2: {name: '地面'}}});
        set.atlas = r.tilemap.createAtlas();
        tm._fillAtlas(set, canvas('#585858', 64, 32), 1);
        const map = tm.addMap(actor, {name: '地图', cols: 2, rows: 2, tileWidth: 32, tileHeight: 32, layers: ['景物']});
        map.slotOf(set.id);
        const layer = map.getLayer('景物');
        layer.set(0, 0, 1);
        layer.set(1, 0, 2);
        tm._syncAtlases(actor.sprite);
        tm.ensure(actor);
        actor.setXY(0, 0);
        draw();
        const unmodified = pixel(16, 16);
        op('attachTile', {LAYER: '景物', KIND: '_tag_', ID: '晶体', SOURCE: code('m.specular = 1.; m.roughness = 0.;')});
        draw();
        test('同一地图层只给带标签的瓦片加高光',
            pixel(-16, 16)[0] > unmodified[0] + 40 && equal(pixel(16, 16), unmodified),
            [pixel(-16, 16), pixel(16, 16), unmodified]);
        op('attachCell', {LAYER: '景物', COL: 0, ROW: 0, NAME: '单格',
            SOURCE: code('m.roughness = 1.; m.emission.b = .3;')});
        draw();
        const cell = pixel(-16, 16);
        test('单格材质继承标签材质，邻格保持不变', cell[2] > cell[0] + 35 && cell[0] > unmodified[0] &&
            equal(pixel(16, 16), unmodified), [cell, unmodified]);
        editor.setScene({on: false});
        draw();
        test('不启用灯光时也仅命中目标格', pixel(-16, 16)[2] > pixel(16, 16)[2] + 35);
        remove('单格');
        remove();
        editor.setScene(scene);
        draw();
        test('移除最后一个材质后瓦片还原', equal(pixel(-16, 16), unmodified) && equal(pixel(16, 16), unmodified));
        layer.set(1, 0, 1 | (1 << 22));
        editor.setScene({...scene, sunElevation: 25});
        op('attachPart', {KIND: '_layer_', ID: '景物', SOURCE: code('m.normal = vec3(.8,0.,.6);')});
        draw();
        test('整层材质的同种瓦片镜像时，法线随格子翻转', pixel(-16, 16)[0] > pixel(16, 16)[0] + 25,
            [pixel(-16, 16), pixel(16, 16)]);
        remove();
        return out;
    });
    for (const info of tests) check(...info);
    check('浏览器无异常', !page.errs.length, page.errs.join('\n'));
    finish();
} finally {
    await browser.close();
}
