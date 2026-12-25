import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {drawArt} from '../lib/pixel-art.mjs';
import {decodeDrawing, encodeDrawing, encodeGif, flatten, markOf} from '../lib/pixel-file.mjs';
import {pixelCommand, staleDrawings} from '../lib/pixel-command.mjs';
import {checkSvg} from '../lib/svg-command.mjs';
import {decodePng} from '../lib/image-text.mjs';
import {push} from '../lib/sync.mjs';

const temp = t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-pixel-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    return dir;
};
const one = async (size, draw, setup = {}) => {
    const {pictures: [picture]} = await drawArt(art => art.setup({width: size, height: size, ...setup}).picture('a', draw));
    return picture.layers[0].pixels.reduce((rows, value, i, all) => {
        if (i % 4 === 0) rows[Math.floor(i / 4 / size)] += all[i + 3] ? '#' : '.';
        return rows;
    }, Array(size).fill(''));
};

test('shapes land on whole pixels', async () => {
    assert.deepEqual(await one(5, f => f.circle(2, 2, 2, '#fff')), ['.###.', '#####', '#####', '#####', '.###.']);
    assert.deepEqual(await one(4, f => f.oval(0, 0, 4, 4, '#fff')), ['.##.', '####', '####', '.##.']);
    // width 1 has no doubled corner
    assert.deepEqual(await one(4, f => f.path([[0, 0], [2, 0], [2, 1], [3, 1]], '#fff')), ['##..', '..##', '....', '....']);
    assert.deepEqual(await one(4, f => f.rect(1, 1, 2, 2, '#fff').outline('#000')), ['.##.', '####', '####', '.##.']);
    assert.deepEqual(await one(4, f => f.rect(0, 0, 1, 2, '#fff').rotate(90)), ['..##', '....', '....', '....']);
    assert.deepEqual(await one(4, f => f.rect(0, 0, 2, 1, '#fff').mirror('x').move(0, 1)), ['....', '####', '....', '....']);
    assert.deepEqual(await one(4, f => f.rect(0, 0, 4, 2, '#fff').inside(l => l.rect(0, 0, 4, 4, null))), ['....', '....', '....', '....']);
    assert.deepEqual(await one(4, f => f.rows(0, 0, `
        .ab
        b.a`, {flip: true, legend: {a: '#123456', b: '#fff'}})), ['##..', '#.#.', '....', '....']);
});

test('colours come from the palette, ramps step, mistakes are named', async () => {
    await drawArt(art => {
        art.setup({width: 2, height: 2, palette: {a: '#101010', b: '#808080', c: '#f0f0f0'}, ramps: ['abc']});
        assert.deepEqual([art.step('a', 1), art.step('b', 5), art.step('#808080', -1)], ['#808080', '#f0f0f0', '#101010']);
        art.picture('p', f => { f.set(0, 0, 'b'); assert.equal(f.get(0, 0), '#808080'); assert.equal(f.get(1, 1), null); });
    });
    await assert.rejects(drawArt(art => art.setup({width: 2, height: 2, palette: {a: '#111111'}}).picture('p', f => f.set(0, 0, 'z'))), /Unknown colour "z".*palette: a/);
    await assert.rejects(drawArt(() => {}), /drew nothing/);
    await assert.rejects(drawArt(art => art.setup({width: 2, height: 2}).picture('1', () => {})), /only digits/);
});

test('a wrapped tile repeats without a seam', async () => {
    const {pictures: [sheet]} = await drawArt(art => art.setup({scale: 1}).tiles('t', {size: 8, columns: 2, count: 2, wrap: true},
        (tile, i) => tile.rect(6, 6, 4, 4, i ? '#fff' : '#000')));
    const at = (x, y) => sheet.layers[0].pixels[(y * 16 + x) * 4 + 3];
    assert.deepEqual([at(0, 0), at(1, 1), at(2, 2), at(6, 6), at(8, 0), at(5, 5)], [255, 255, 0, 255, 255, 0]);
    assert.equal(sheet.crop, false);
});

test('a costume PNG keeps its layers, and a flat one needs no second copy', async () => {
    const {pictures} = await drawArt(art => art.setup({width: 300, height: 40, scale: 1.5}).picture('p', f => {
        f.layer('base').rect(4, 4, 280, 20, '#336699');
        f.layer('light', {opacity: 0.5, blend: 'screen', clip: true}).rect(0, 0, 300, 10, '#ffcc00');
    }).picture('q', f => f.rect(4, 4, 6, 6, '#fff')));
    const bytes = encodeDrawing(pictures[0], {mark: '{"a":"画"}'}), back = decodeDrawing(bytes);
    assert.deepEqual(back.layers.map(l => [l.name, l.opacity, l.blend, l.clip]), [['light', 0.5, 'screen', true], ['base', 1, 'normal', false]]);
    back.layers.forEach((layer, i) => assert.deepEqual(layer.pixels, pictures[0].layers[i].pixels));
    assert.equal(markOf(bytes), '{"a":"画"}');
    const {width, height} = decodePng(bytes);
    assert.deepEqual([width, height, back.cell], [280 * 3, 20 * 3, 3]);
    assert.ok(encodeDrawing(pictures[1]).length < 600);
});

/** A small GIF reader: enough to prove the bytes decode to the same pixels. */
const readGif = bytes => {
    const frames = [];
    let at = 13, delay = 0;
    while (bytes[at] !== 0x3b) {
        if (bytes[at] === 0x21) {
            if (bytes[at + 1] === 0xf9) delay = bytes.readUInt16LE(at + 4);
            for (at += 2; bytes[at]; at += bytes[at] + 1);
            at++;
            continue;
        }
        const size = bytes.readUInt16LE(at + 5) * bytes.readUInt16LE(at + 7), colours = 2 << (bytes[at + 9] & 7), table = at + 10;
        at = table + colours * 3;
        const bits = bytes[at++], data = [];
        for (; bytes[at]; at += bytes[at] + 1) data.push(...bytes.subarray(at + 1, at + 1 + bytes[at]));
        at++;
        const clear = 1 << bits, out = [];
        let width = bits + 1, dict = [], last = null, bit = 0;
        for (;;) {
            let code = 0;
            for (let i = 0; i < width; i++, bit++) code |= (data[bit >> 3] >> (bit & 7) & 1) << i;
            if (code === clear) { dict = Array.from({length: clear + 2}, (_, i) => [i]); width = bits + 1; last = null; continue; }
            if (code === clear + 1) break;
            const entry = dict[code] ?? [...last, last[0]];
            out.push(...entry);
            if (last && dict.length < 4096) dict.push([...last, entry[0]]);
            if (dict.length === 1 << width && width < 12) width++;
            last = entry;
        }
        assert.equal(out.length, size);
        frames.push({delay, colours: out.map(i => i ? [...bytes.subarray(table + i * 3, table + i * 3 + 3)].join() : null)});
    }
    return frames;
};

test('GIF frames decode to the same pixels', async () => {
    const {pictures} = await drawArt(art => art.setup({width: 90, height: 70}).clip('n', {frames: 2}, (f, i) =>
        f.each((x, y) => (x * 7 + y * 13 + i) % 11 ? `#${((x * 40503 + y * 9973 + i) % 200 + 16).toString(16).repeat(3)}` : null)));
    const flats = pictures.map(p => flatten(p.layers, 90, 70));
    const frames = readGif(encodeGif(flats.map((pixels, i) => ({width: 90, height: 70, pixels, seconds: 0.1 * (i + 1)}))));
    assert.deepEqual(frames.map(f => f.delay), [10, 20]);
    frames.forEach((frame, i) => frame.colours.forEach((colour, n) =>
        assert.equal(colour, flats[i][n * 4 + 3] ? [...flats[i].subarray(n * 4, n * 4 + 3)].join() : null)));
});

const SCRIPT = `export default art => {
    art.setup({width: 8, height: 8, centre: [4, 7]});
    art.clip('walk', {frames: FRAMES, fps: 12}, (f, i) => { f.layer('body').rect(i, 2, 4, 6, '#d8394f'); if (i === 1) f.hold(2); });
};`;

test('draw writes costumes and clips, keeps hand edits, and cleans up after itself', async t => {
    const root = temp(t), dir = path.join(root, '主场景', 'Hero', '造型');
    fs.mkdirSync(dir, {recursive: true});
    const file = path.join(dir, 'hero.pixel.mjs'), rig = path.join(root, '主场景', 'Hero', '装配', '@角色', '动画.json');
    const relative = '主场景/Hero/造型/hero.pixel.mjs';
    fs.writeFileSync(file, SCRIPT.replace('FRAMES', '3'));
    assert.match(staleDrawings(root, [relative])[0], /none of its costumes/);
    // a look at the draft writes only the picture
    const sheet = path.join(root, 'sheet.gif');
    const report = await pixelCommand('draw', file, {preview: sheet});
    assert.deepEqual([report.written, report.clips[0].frames, fs.existsSync(sheet)], [3, 3, true]);
    assert.deepEqual(JSON.parse(fs.readFileSync(rig)).clips[0].frames[''], [{costume: 'walk1', d: 1}, {costume: 'walk2', d: 2}, {costume: 'walk3', d: 1}]);
    assert.deepEqual(staleDrawings(root, [relative]), []);

    const clips = JSON.parse(fs.readFileSync(rig));
    clips.clips[0].events = [{at: 1, name: 'step'}];
    clips.clips.push({name: 'mine', frames: {'': [{costume: 'other'}]}});
    fs.writeFileSync(rig, JSON.stringify({$fields: {}, value: clips}));
    fs.writeFileSync(file, SCRIPT.replace('FRAMES', '2'));
    assert.match(staleDrawings(root, [relative])[0], /changed since/);
    await new Promise(done => setTimeout(done, 20));
    fs.utimesSync(file, new Date(), new Date(Date.now() + 1000));
    assert.deepEqual((await pixelCommand('draw', file, {})).removed, ['walk3.png']);
    const {value} = JSON.parse(fs.readFileSync(rig));
    assert.deepEqual(value.clips.map(clip => [clip.name, clip.frames[''].length, clip.events?.length]), [['walk', 2, 1], ['mine', 1, undefined]]);

    // the editor writes a PNG without the mark
    fs.writeFileSync(path.join(dir, 'walk1.png'), encodeDrawing({width: 2, height: 2, cell: 4, centre: [1, 1], layers: [{name: 'x', pixels: new Uint8ClampedArray(16).fill(255)}]}));
    await assert.rejects(pixelCommand('draw', file, {}), /walk1\.png was not drawn by hero\.pixel\.mjs/);
    await pixelCommand('draw', file, {force: true});
    fs.writeFileSync(path.join(dir, 'walk1.svg'), '<svg/>');
    await assert.rejects(pixelCommand('draw', file, {force: true}), /another source/);
    const info = await pixelCommand('info', path.join(dir, 'walk1.png'));
    assert.deepEqual([info.width, info.scale, info.layers[0].name, info.mostUsed, info.drawnBy], [8, 2, 'body', ['#d8394f'], 'hero.pixel.mjs']);
});

test('errors name the script line; existing art opens as a stamp', async t => {
    const dir = temp(t), file = path.join(dir, 'a.pixel.mjs');
    fs.writeFileSync(file, 'export default art => {\n  art.setup({width: 4, height: 4});\n  art.picture("a", f => f.nothing());\n};');
    await assert.rejects(pixelCommand('draw', file, {output: dir}), /a\.pixel\.mjs line 3: .*nothing/);
    await assert.rejects(pixelCommand('draw', file, {}), /--output DIR/);
    const base = path.join(dir, 'b.pixel.mjs');
    fs.writeFileSync(base, 'export default art => art.setup({width: 9, height: 9}).picture("b", f => { f.layer("low").rect(2, 2, 5, 5, "#ff0000"); f.layer("hat").set(4, 2, "#00ff00"); });');
    await pixelCommand('draw', base, {output: dir});
    fs.writeFileSync(path.join(dir, 'c.pixel.mjs'), 'export default art => { const b = art.open("b.png"); art.setup({width: 9, height: 9}).picture("c", f => f.draw(b.layers.hat, 0, 3)); };');
    await pixelCommand('draw', path.join(dir, 'c.pixel.mjs'), {output: dir});
    const c = decodeDrawing(fs.readFileSync(path.join(dir, 'c.png')));
    assert.equal((await pixelCommand('info', path.join(dir, 'c.png'))).colours, 1);
    assert.equal(c.width, 9);
});

test('push leaves the script at home and says when its costumes are old', async t => {
    const root = temp(t), dir = path.join(root, '主场景', 'Hero', '造型');
    fs.mkdirSync(dir, {recursive: true});
    fs.writeFileSync(path.join(root, '主场景', 'Hero', 'sprite.json'), '{"name":"Hero"}');
    fs.writeFileSync(path.join(dir, 'hero.pixel.mjs'), SCRIPT.replace('FRAMES', '10'));
    await pixelCommand('draw', path.join(dir, 'hero.pixel.mjs'), {});
    fs.appendFileSync(path.join(dir, 'hero.pixel.mjs'), '\n// later');
    const sent = [];
    const result = await push(async (name, args) => {
        if (name === 'list_files') return [];
        if (name === 'write_files') { sent.push(...args.changes); return {files: args.changes.map(change => ({ref: change.ref, path: change.ref, rev: 'r'}))}; }
        throw new Error(name);
    }, root, {transient: true});
    assert.equal(result.pushed, true);
    assert.match(result.notes[0], /changed since/);
    const sprite = JSON.parse(sent.find(change => change.ref.endsWith('/sprite.json')).content);
    assert.deepEqual(sprite.costumes.map(c => c.name), Array.from({length: 10}, (_, i) => `walk${i + 1}`));
    assert.ok(!JSON.stringify(sent).includes('pixel.mjs'));
});

test('svg check finds what the editor would refuse', () => {
    const wrap = (body, root = 'viewBox="0 0 40 60"') => `<svg xmlns="http://www.w3.org/2000/svg" ${root}>\n${body}\n</svg>`;
    const good = checkSvg(wrap('<g id="hat"><path d="M0 0H9" fill="url(#a)"/></g><defs><linearGradient id="a"/></defs>', 'viewBox="0 0 40 60" data-rotation-center-x="20" data-rotation-center-y="60"'));
    assert.deepEqual([good.ok, good.size, good.centre, good.layers], [true, [40, 60], [20, 60], ['hat']]);
    for (const [body, pattern] of [['<g><path d="M0 0"/>', /closes <g>|never closed/], ['<script>1</script>', /scripts/], ['<animate/>', /animation/],
        ['<image href="https://a.b/c.png"/>', /href/], ['<path fill="url(#no)"/>', /#no/], ['<text>a & b</text>', /&amp;/], ['<path d=1/>', /well-formed/]]) {
        const {ok, errors} = checkSvg(wrap(body));
        assert.equal(ok, false, body);
        assert.match(JSON.stringify(errors), pattern);
    }
    assert.equal(checkSvg(wrap('<path/><g>')).errors[0].line, 3);
    assert.match(checkSvg('<svg viewBox="0 0 1 1"/>').errors[0].message, /xmlns/);
    assert.match(checkSvg(wrap('<filter id="f"/>')).warnings[0], /lost when a person edits/);
});
