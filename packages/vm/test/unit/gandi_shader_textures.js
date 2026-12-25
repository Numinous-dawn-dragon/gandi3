const test = require('tap').test;
const {parse, parseValue} = require('../../src/extensions/gandi_shader/source');
const {TexturePool, textureChoices, resolveTexture} = require('../../src/extensions/gandi_shader/textures');

const fragment = 'vec4 shade(Surface s){return texture(p_noise, s.uv);}';
const declaration = 'uniform sampler2D p_noise; // @噪声 云 图\n';

test('纹理语法与访问边界', t => {
    const source = parse(declaration + fragment);
    t.same(source.params, [{type: 'sampler2D', key: 'noise', label: '噪声', initial: '云 图'}]);
    t.equal(parseValue(source.params[0], ' asset:云.png '), 'asset:云.png');
    t.equal(parse('uniform sampler2D p_noise;\n' + fragment).params[0].initial, '');
    t.ok(parse(declaration + 'vec4 shade(Surface s){return texture(p_noise,s.uv/vec2(textureSize(p_noise,0)));}'));
    for (const bad of ['texture(u_skin, s.uv)', 'texture(gdmBehind, s.uv)', 'texelFetch(p_noise,ivec2(0),0)',
        'textureLod(p_noise,s.uv,0.)', 'texture2D(p_noise,s.uv)', 'textureSize(p_noise,1)', 'texture(p_bad, s.uv)']) {
        t.throws(() => parse(declaration + 'vec4 shade(Surface s){return ' + bad + ';}'), /第 2 行/);
    }
    t.throws(() => parse('uniform float p_noise;\n' + fragment), /sampler2D/);
    t.throws(() => parse(declaration + 'vec2 deform(Surface s){return texture(p_noise,s.uv).rg;}'), /顶点/);
    const slots = Array.from({length: 9}, (_, i) => 'uniform sampler2D p_tex' + i + ';').join('\n');
    t.throws(() => parse(slots + '\n' + fragment), /8 张纹理/);
    t.end();
});

const file = name => ({name, dataFormat: 'png', asset: {data: new Uint8Array([1])}});
const actor = name => ({getName: () => name, sprite: {costumes: [file('云 图')]}});
test('造型、跨对象同名、工程文件和资源库的选择规则', t => {
    const a = actor('我');
    const b = actor('背景/天空');
    a.sprite.costumes.push(file('asset:云 图'));
    const asset = file('云 图');
    const library = file('不同图片');
    const rt = {targets: [a, b], resolveGandiTarget: key => key === 'name:背景/天空' ? b : null,
        gandi: {assets: [asset], findAssetByPath: name => name === '云 图' ? asset : null, pathOf: f => f.name},
        library: {list: () => [{...library, id: '1'}], get: id => id === '1' ? {...library, type: 'image'} : null,
            assetOf: () => library.asset}};
    const choices = textureChoices(rt, a);
    t.equal(choices.length, 5);
    t.equal(resolveTexture(rt, a, '云 图'), a.sprite.costumes[0]);
    t.equal(resolveTexture(rt, a, 'costume:asset:云 图'), a.sprite.costumes[1]);
    t.equal(resolveTexture(rt, a, choices[2].value), b.sprite.costumes[0]);
    t.equal(resolveTexture(rt, a, 'asset:云 图'), asset);
    t.equal(resolveTexture(rt, a, 'library:1').asset, library.asset);
    t.equal(resolveTexture(rt, a, ''), null);
    t.throws(() => resolveTexture(rt, a, 'https://example.invalid/image.png'), /找不到/);
    t.throws(() => resolveTexture(rt, a, 'library:2'), /找不到/);
    asset.dataFormat = 'glsl';
    t.throws(() => resolveTexture(rt, a, 'asset:云 图'), /PNG/);
    t.end();
});

test('纹理解码去重、替换回退、迟到的结果释放，克隆独立销毁', async t => {
    const pending = [];
    const orig = global.createImageBitmap;
    const restore = global.Image;
    const pool = new TexturePool({renderer: {}});
    try {
        global.Image = undefined;
        global.createImageBitmap = () => new Promise(resolve => pending.push(resolve));
        const owner = actor('A');
        owner.sprite.costumes.push(file('雨'), file('雪'));
        const m = {owner, ui: {}, source: parse(declaration + fragment), values: {noise: '云 图'}};
        const p = m.source.params[0];
        pool.attach(m, owner);
        const clone = {...m, values: {...m.values}};
        pool.attach(clone, owner);
        t.equal(pending.length, 1);
        t.equal(m.textures.noise, clone.textures.noise);
        t.not(m.textures, clone.textures);
        let scans = 0;
        const costumes = owner.sprite.costumes;
        Object.defineProperty(owner.sprite, 'costumes', {get: () => {
            scans++;
            return costumes;
        }});
        for (let i = 0; i < 8; i++) pool.step();
        t.equal(scans, 1, '共享同一张造型的克隆每轮只检查一次资源变更');
        pending.shift()({width: 8, height: 8});
        await Promise.resolve();
        t.ok(m.ui.dirty && pool.rt.renderer.dirty);
        t.equal(pool.pixels, 64);
        t.throws(() => pool.set(m, p, '缺图'), /找不到/);
        t.equal(m.values.noise, '云 图');
        pool.set(m, p, '雨');
        pool.set(m, p, '雪');
        let closed = false;
        pending.shift()({width: 1, height: 1, close: () => { closed = true; }});
        await Promise.resolve();
        t.ok(closed);
        t.equal(pool.entries.size, 2);
        t.equal(m.textures.noise.image, null);
        pending.shift()({width: 2049, height: 1});
        await Promise.resolve();
        t.match(m.textures.noise.error, /2048/);
        t.equal(pool.pixels, 64);
        pool.detach(clone);
        t.equal(pool.pixels, 0);
        pool.clear();
        t.equal(pool.entries.size, 0);
        t.equal(pool.bindings.size, 0);
        const large = [];
        for (let i = 0; i < 5; i++) {
            const target = actor('大图' + i);
            const layer = {owner: target, source: m.source, values: {noise: '云 图'}};
            pool.attach(layer, target);
            pending.shift()({width: 2048, height: 2048});
            await Promise.resolve();
            large.push(layer);
        }
        t.equal(pool.pixels, 16 * 1024 * 1024);
        t.match(large[4].textures.noise.error, /16 MP/);
        t.equal(large[4].textures.noise.image, null);
        pool.clear();
        t.equal(pool.pixels, 0);
    } finally {
        global.createImageBitmap = orig;
        global.Image = restore;
    }
});
