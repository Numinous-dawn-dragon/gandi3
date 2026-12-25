// SPDX-License-Identifier: MIT
// 原生积木 → 文件或造型 → 两个真实 WebGL 上下文。读像素检验单位冲突、上下翻转和跨对象串图。
import {boot, checker, launch} from './lib.mjs';

const {page, browser} = await launch({width: 1400, height: 960});
const {check, finish} = checker();
try {
    await boot(page);
    const rows = await page.evaluate(async () => {
        const {vm} = window.__engine;
        await vm.extensionManager.loadExtensionURL('gandiShader');
        const rt = vm.runtime;
        const stage = rt.getTargetForStage();
        const actor = rt.targets.find(t => t.isOriginal && !t.isStage);
        const r = rt.renderer;
        const gl = r.gl;
        const shaders = rt.gameShaders;
        const out = [];
        const test = (name, ok, detail) => out.push([name, !!ok, JSON.stringify(detail)]);
        const call = (op, args, target = actor) => rt.getOpcodeFunction('gandiShader_' + op)({NAME: 'A', ...args},
            {target, stackFrame: {}});
        const error = (owner = actor) => shaders.errors.get(owner);
        const current = (owner = actor) => shaders.get(owner, 'A');
        const ready = async (owner = actor) => {
            for (let i = 0; i < 200; i++) {
                if (error(owner)) throw Error(error(owner));
                if (Object.values(current(owner).textures).every(record => !record || record.image)) return;
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            throw Error('纹理未就绪');
        };
        const draw = () => {
            shaders.step();
            r.dirty = true;
            r.draw();
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const issue = gl.getError();
            if (issue || error()) throw Error('WebGL ' + issue + ' ' + error());
        };
        const pixel = (x = 0, y = 0) => {
            const bytes = new Uint8Array(4);
            gl.readPixels((.5 + x / rt.stageWidth) * gl.canvas.width,
                (.5 + y / rt.stageHeight) * gl.canvas.height, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
            return Array.from(bytes.slice(0, 3)).join(',');
        };
        const canvas = (color, size = 8) => {
            const c = document.createElement('canvas');
            c.width = c.height = size;
            const ctx = c.getContext('2d');
            ctx.fillStyle = color;
            ctx.fillRect(0, 0, size, size);
            return c;
        };
        const png = c => {
            const bytes = Uint8Array.from(atob(c.toDataURL().split(',')[1]), ch => ch.charCodeAt(0));
            const asset = rt.storage.createAsset(rt.storage.AssetType.ImageBitmap, 'png', bytes, null, true);
            return {asset, dataFormat: 'png', assetId: asset.assetId};
        };
        const pose = canvas('#00f');
        pose.getContext('2d').fillStyle = '#0f0';
        pose.getContext('2d').fillRect(0, 0, 8, 4);
        const add = (target, file) => target.sprite.addCostumeAt({name: '同名', ...file}, target.sprite.costumes.length);
        add(actor, png(pose));
        add(stage, png(canvas('#f00')));
        const project = {name: 'noise', id: 'tex', ...png(canvas('#ff0'))};
        rt.gandi.assets.push(project);
        const skin = r.createBitmapSkin(canvas('#f00', 64), 1, [32, 32]);
        actor.setXY(0, 0);
        actor.setVisible(true);
        r.updateDrawableSkinId(actor.drawableID, skin);
        const SOURCE = [
            'uniform sampler2D p_noise; // @纹理 同名',
            'vec4 shade(Surface s) {',
            '  if (textureSize(p_noise, 0).x != 8) return vec4(1.,0.,1.,1.);',
            '  return texture(p_noise, s.uv);',
            '}'
        ].join('\n');
        call('attach', {SOURCE, TARGET: '_myself_'});
        await ready();
        const entry = current().textures.noise;
        const before = gl.getParameter(gl.TEXTURE_BINDING_2D);
        const pre = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        r._materials.uniforms([current()], [64, 64]);
        test('首次上传恢复之前的 GL 纹理和解包设置', before === gl.getParameter(gl.TEXTURE_BINDING_2D) &&
            gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL));
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, pre);
        draw();
        test('角色按左上原点取样，纹理尺寸正确', pixel(0, 12) === '0,255,0' && pixel(0, -12) === '0,0,255',
            [pixel(0, 12), pixel(0, -12)]);
        const local = canvas('#fff').getContext('2d');
        local.drawImage(r.applyUIMaterials(canvas('#000'), [current()]), 0, 0);
        test('局部界面在独立 WebGL 上下文取样', local.getImageData(2, 2, 1, 1).data[1] === 255 && entry.releases.size === 2);
        call('attach', {TARGET: '_world_', SOURCE}, stage);
        await ready(stage);
        test('不同脚本的同名造型不能合批', !r._materials.canShare([current()], [current(stage)]));
        draw();
        test('世界取样使用舞台自己的造型', pixel() === '255,0,0', pixel());
        call('setParameter', {PROP: '纹理', VALUE: 'sprite:' + actor.getName() + '/同名'}, stage);
        await ready(stage);
        test('指定另一角色造型，共用一次解码', current(stage).textures.noise === entry && shaders.textures.entries.size === 1);
        call('remove', {}, stage);
        const variable = 'texture-variable';
        actor.createVariable(variable, '贴图', '');
        actor.variables[variable].value = 'asset:noise.png';
        call('bindParameter', {PROP: 'noise', MODE: 'auto', INPUT: '贴图'});
        await ready();
        draw();
        test('变量可取工程 PNG，旧纹理在两个上下文都释放', pixel() === '255,255,0' && entry.releases.size === 0 &&
            !r._materials.local.textures.items.size, pixel());
        actor.variables[variable].value = 'costume:同名';
        shaders.step();
        await ready();
        draw();
        test('变量换造型并读回原引用', pixel(0, 12) === '0,255,0' &&
            call('getParameter', {PROP: 'noise'}) === 'costume:同名');
        call('setParameter', {PROP: '纹理', VALUE: 'asset:missing.png'});
        test('无效引用保留旧值并给出诊断', error()?.includes('missing.png') && current().values.noise === 'costume:同名', error());
        call('setParameter', {PROP: '纹理', VALUE: 'asset:noise.png'});
        await ready();
        Object.assign(project, png(canvas('#0ff')));
        for (let i = 0; i < 8; i++) shaders.step();
        await ready();
        draw();
        test('图片资源原地更新会重新解码', pixel() === '0,255,255', pixel());
        // 资源库会把 1x 位图转换成 2x，这里保持测试图的八像素原尺寸。
        const libraryId = await rt.library.add({name: '调色', bitmapResolution: 2, ...png(canvas('#14f'))});
        const choice = rt.ext_gandiShader.textureMenu(actor).find(item => item.value === 'library:' + libraryId);
        call('setParameter', {PROP: '纹理', VALUE: 'library:' + libraryId});
        await ready();
        draw();
        test('资源库未加入造型的图片也可从菜单选择并采样', choice && pixel() === '17,68,255', [choice, pixel()]);
        call('remove', {});
        const tm = rt.tilemaps;
        const tag = tm.addTag(actor, '树');
        const set = tm.addTileset(actor, {name: 'forest', tileWidth: 32, tileHeight: 32,
            tiles: {1: {name: '树', tags: [tag.id]}, 2: {name: '土'}}});
        const atlas = canvas('#f00', 64);
        set.atlas = r.tilemap.createAtlas();
        tm._fillAtlas(set, atlas, 1);
        const map = tm.addMap(actor, {name: 'A', cols: 2, rows: 2, tileWidth: 32, tileHeight: 32, layers: ['景物']});
        map.slotOf(set.id);
        map.getLayer('景物').set(0, 0, 1);
        map.getLayer('景物').set(1, 0, 2);
        tm._syncAtlases(actor.sprite);
        tm.ensure(actor);
        call('attachTile', {LAYER: '景物', KIND: '_tag_', ID: '树', SOURCE, KEY1: '纹理', VALUE1: 'asset:noise.png'});
        await ready();
        draw();
        test('地图图片、标签整数表及图集同时取样', pixel(-16, 16) === '0,255,255' && pixel(16, 16) === '255,0,0',
            [pixel(-16, 16), pixel(16, 16)]);
        vm.stopAll();
        test('停止释放全部引用和已上传图片', !shaders.textures.entries.size && !shaders.textures.pixels &&
            !r._materials.textures.items.size && !r._materials.local.textures.items.size);
        return out;
    });
    for (const row of rows) check(...row);
    check('浏览器无异常', !page.errs.length, page.errs.join('\n'));
    finish();
} finally {
    await browser.close();
}
