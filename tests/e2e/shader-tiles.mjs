// SPDX-License-Identifier: MIT
// One instanced layer: selectors, animated and mirrored cells, world positions and real vertex motion.
import {boot, checker, launch} from './lib.mjs';

const {page, browser} = await launch();
const {check, finish} = checker();
try {
    await boot(page);
    const result = await page.evaluate(async () => {
        const {vm} = window.__engine;
        await vm.extensionManager.loadExtensionURL('gandiShader');
        const rt = vm.runtime;
        const actor = rt.targets.find(t => !t.isStage && t.isOriginal);
        const tm = rt.tilemaps;
        const r = rt.renderer;
        const gl = r.gl;
        const shaders = rt.gameShaders;
        shaders.clock = {delta: () => 0};
        const op = (name, args = {}) => {
            rt.getOpcodeFunction('gandiShader_' + name)(args, {target: actor, stackFrame: {}});
            if (shaders.errors.has(actor)) throw Error(shaders.errors.get(actor));
        };
        const draw = (time = 0) => {
            r.tilemap.clock = () => time;
            shaders.step();
            r.dirty = true;
            r.draw();
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            const err = gl.getError();
            if (err || shaders.errors.has(actor)) throw Error('WebGL ' + err + ' ' + shaders.errors.get(actor));
        };
        const rgb = (x, y) => {
            const out = new Uint8Array(4);
            gl.readPixels((.5 + x / rt.stageWidth) * gl.canvas.width,
                (.5 + y / rt.stageHeight) * gl.canvas.height, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, out);
            return Array.from(out.slice(0, 3));
        };
        const row = () => [-48, -16, 16, 48].map(x => rgb(x, 16));
        const clone = actor.makeClone();
        rt.addTarget(clone);
        const swatch = document.createElement('canvas');
        swatch.width = swatch.height = 30;
        swatch.getContext('2d').fillStyle = '#f00';
        swatch.getContext('2d').fillRect(0, 0, 30, 30);
        const skin = r.createBitmapSkin(swatch, 1, [15, 15]);
        for (const [i, target] of [actor, clone].entries()) {
            target.setXY(i ? 40 : -40, 0);
            target.setVisible(true);
            r.updateDrawableSkinId(target.drawableID, skin);
            target.DollyPro = {ID: i ? 0 : 'hero', isInGroup: {hits: !i}};
        }
        op('attachPart', {KIND: '_dollyTag_', ID: 'hits', NAME: 'group', SOURCE: 'invert'});
        draw();
        const group = [rgb(-40, 0), rgb(40, 0)];
        actor.DollyPro.isInGroup.hits = false;
        clone.DollyPro.isInGroup.hits = true;
        draw();
        const changed = [rgb(-40, 0), rgb(40, 0)];
        op('attachPart', {KIND: '_dollyID_', ID: 0, NAME: 'clone', SOURCE: 'flash'});
        draw();
        const direct = rgb(40, 0);
        rt.disposeTarget(clone);
        draw();
        const detached = !r._gameMaterials?.size;
        op('remove', {NAME: 'group'});
        op('remove', {NAME: 'clone'});
        const atlas = (name, tiles, colors) => {
            const set = tm.addTileset(actor, {name, tileWidth: 32, tileHeight: 32, tiles});
            const canvas = document.createElement('canvas');
            canvas.width = colors.length * 32;
            canvas.height = 32;
            const ctx = canvas.getContext('2d');
            colors.forEach((color, i) => {
                ctx.fillStyle = color;
                ctx.fillRect(32 * i, 0, 32, 32);
            });
            set.atlas = r.tilemap.createAtlas();
            tm._fillAtlas(set, canvas, 1);
            return set;
        };
        const tag = tm.addTag(actor, '草木');
        const trees = atlas('forest', {
            1: {name: '树', frames: 2, duration: 100, tags: [tag.id], collide: 'solid'},
            3: {name: '草', tags: [tag.id]},
            4: {name: '横梁', span: [2, 1]}
        }, ['#f00', '#0f0', '#00f', '#f00', '#00f']);
        const stones = atlas('rocks', {1: {name: '石'}}, ['#fff']);
        const map = tm.addMap(actor, {name: 'A', cols: 4, rows: 2, tileWidth: 32, tileHeight: 32, layers: ['景物']});
        map.slotOf(trees.id);
        map.slotOf(stones.id);
        const layer = map.getLayer('景物');
        const ids = [1, 1 | (1 << 22), 3, 1 | (1 << 16)];
        ids.forEach((id, x) => layer.set(x, 0, id));
        layer.set(1, 1, 4);
        tm._syncAtlases(actor.sprite);
        tm.ensure(actor);
        actor.setXY(0, 0);
        actor.setVisible(true);
        const pick = (KIND, ID, NAME, SOURCE) => op('attachTile', {LAYER: '景物', KIND, ID, NAME, SOURCE});
        const single = (COL, NAME, SOURCE) => op('attachCell', {LAYER: '景物', COL, ROW: 0, NAME, SOURCE});
        const remove = NAME => op('remove', {NAME});
        draw();
        const plain = row();
        const draws = r.tilemap.stats.draws;
        pick('_tile_', '树', 'type', 'invert');
        draw();
        const type = row();
        draw(125);
        const animated = row();
        pick('_tag_', '草木', 'tag', 'vec4 shade(Surface s){return vec4(s.color.rg,0.,s.color.a);}');
        single(1, 'cell', 'flash');
        draw();
        const stack = row();
        const sameBatch = draws === r.tilemap.stats.draws;
        tm.setTile(actor, trees, 3, {tags: []});
        draw();
        const edited = row();
        remove('type');
        remove('tag');
        remove('cell');
        op('attachCell', {LAYER: '景物', COL: 1, ROW: 1, NAME: 'beam',
            SOURCE: 'vec4 shade(Surface s){return vec4(s.uv.x,s.cell.x,64.*s.pixelSize.x,1.);}'});
        draw();
        const beam = [rgb(-16, -16), rgb(16, -16)];
        remove('beam');
        op('attachPart', {KIND: '_layer_', ID: '景物', NAME: 'world', SOURCE:
            'vec4 shade(Surface s){return vec4(s.mapXY.x/128.,(s.worldXY.x+64.)/128.,s.cell.x/3.,1.);}'});
        draw();
        const coords = row();
        actor.setXY(16, 0);
        draw();
        const moved = rgb(-32, 16);
        actor.setXY(0, 0);
        remove('world');
        pick('_tile_', '树', 'frame', 'vec4 shade(Surface s){return vec4(s.uv.x,s.seed,s.frame,1.);}');
        draw(125);
        const flipped = [rgb(-58, 16), rgb(-26, 16)];
        remove('frame');
        single(0, 'bend', 'vec2 deform(Surface s){return vec2(-18.*(1.-s.corner.y),0.);}');
        draw();
        const bend = [rgb(-75, 27), rgb(-75, 4), rgb(-60, 4)];
        remove('bend');
        op('attachTile', {LAYER: '景物', KIND: '_tile_', ID: '树', NAME: 'wind', SOURCE: 'wind', KEY1: 'offset', VALUE1: 18});
        const wind = shaders.get(actor, 'wind');
        wind.time = 1.15;
        draw();
        const canopy = [rgb(-71, 27), rgb(-71, 3)];
        wind.time = .38;
        draw();
        const reverse = rgb(-71, 27);
        const intact = ids.every((id, x) => layer.get(x, 0) === id) && !!(trees.atlas.flags[1] & 1);
        tm.addMap(actor, {name: 'B', cols: 4, rows: 2, tileWidth: 32, tileHeight: 32, layers: ['景物']});
        tm.switchMap(actor, 'B');
        shaders.step();
        return {group, changed, direct, detached, plain, type, animated, stack, sameBatch, edited, beam, coords, moved, flipped, bend, canopy, reverse,
            intact, released: !shaders.byOwner.has(actor)};
    });
    const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const red = [255, 0, 0];
    const blue = [0, 0, 255];
    const white = [255, 255, 255];
    const cyan = [0, 255, 255];
    check('多莉组成员进出后自动改绑', eq(result.group, [cyan, red]) && eq(result.changed, [red, cyan]));
    check('多莉 ID 0 命中克隆，删除后释放绘制引用', eq(result.direct, white) && result.detached);
    check('同层不同图块集的相同序号互不影响', eq(result.plain, [red, red, blue, white]) &&
        eq(result.type, [cyan, cyan, blue, white]), JSON.stringify(result.type));
    check('动画换帧仍按原始瓦片匹配', eq(result.animated[0], [255, 0, 255]), JSON.stringify(result.animated));
    check('按添加顺序叠加类型、标签与单格，不增加绘制次数', result.sameBatch &&
        eq(result.stack, [[0, 255, 0], white, [0, 0, 0], white]), JSON.stringify(result.stack));
    check('重刷标签立即失效', eq(result.edited[2], blue));
    check('跨两格大瓦片使用同一份 UV、完整图宽和原格坐标', result.beam.every(([x, col, width], i) =>
        Math.abs(x - (64 + i * 128)) < 6 && col === 255 && width === 255), JSON.stringify(result.beam));
    check('地图连续坐标和世界坐标随角色平移分离', result.coords.every(([x, y, col], i) =>
        Math.abs(x - (32 + 64 * i)) <= 4 && x === y && Math.abs(col - i * 85) <= 1) &&
        Math.abs(result.moved[0] - result.coords[0][0]) <= 3 && result.moved[1] - result.moved[0] > 29,
    JSON.stringify([result.coords, result.moved]));
    const [a, b] = result.flipped;
    check('横向翻转只改变纹理方向，动画帧与每格种子可读', a[0] < 80 && b[0] > 175 && a[1] !== b[1] &&
        a[2] === 255 && b[2] === 255, JSON.stringify(result.flipped));
    check('顶点可越过瓦片外沿，底部留在原地', eq(result.bend[0], red) && !eq(result.bend[1], red) &&
        eq(result.bend[2], red), JSON.stringify(result.bend));
    check('风吹让树冠往返且不改变实心和格子数据', result.intact && eq(result.canopy[0], red) &&
        !eq(result.canopy[1], red) && !eq(result.reverse, red), JSON.stringify(result.canopy));
    check('更换同名层地图清理材质', result.released);
    check('无未捕获错误', !page.errs.length, page.errs.join('\n'));
    finish();
} finally {
    await browser.close();
}
