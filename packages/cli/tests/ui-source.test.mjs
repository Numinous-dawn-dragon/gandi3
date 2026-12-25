import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {compileUI, importUI, uiGuide} from '../lib/ui-source.mjs';
import {pull, push, readManifest, sha256} from '../lib/sync.mjs';

const local = '主场景/Hero/造型/HUD.ui.json';
const art = '主场景/Hero/造型/HUD.svg';
const source = (text = 'Buy') => ({
    width: 320, height: 180, children: [
        {type: 'button', id: 'buy', name: 'Buy', text, x: 4, y: 8, width: 80, height: 24,
            radius: 6, fill: '#3355aa', ripple: true, data: 'accept', motion: {hover: {scale: 104, easing: 'spring'}}}
    ]
});
const design = svg => JSON.parse(svg.match(/<metadata id="gandi-ui">(.+?)<\/metadata>/s)[1]
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));

test('portable source produces actual layers, grouped control artwork, native layout and bindings', () => {
    const sample = JSON.parse(uiGuide.split('Example (valid JSON):\n')[1].split('\nSupply')[0]);
    const svg = compileUI(sample);
    const {manual, names, layers} = design(svg);
    assert.equal(manual, true);
    assert.equal(names.e4, 'Buy');
    assert.equal(layers.e1.layout, 'row');
    assert.equal(layers.e2.image, 'Coin');
    assert.equal(layers.e3.kind, 'label');
    assert.equal(layers.e3.controlOnly, true);
    assert.equal(layers.e4.motion.hover.easing, 'spring');
    assert.equal(layers.e4.ripple, true);
    assert.equal(layers.__frame_e1.floating, true);
    assert.match(svg, /<g data-p2-id="e1" transform="translate\(24 24\)">/);
    assert.equal(compileUI(importUI(svg)), svg);
    assert.equal(compileUI(JSON.stringify(sample)), svg);
});

test('layer identities and metadata survive metacharacters, import and editing', () => {
    const src = source('A & B <3 </metadata> "$&"');
    src.children.push({type: 'group', id: 'coins', name: '钱包', children: [
        {type: 'path', id: 'star', name: '★', d: 'M0 0L30 0L0 30Z', fill: '#fed', kind: 'button', hit: 'alpha'},
        {type: 'circle', id: 'gold', r: 6, x: 30, y: 5, opacity: 75},
        {type: 'slider', id: 'bar', name: '音量', width: 100, height: 20, bind: 'volume', writable: true}
    ]});
    const svg = compileUI(src);
    assert.equal((svg.match(/<\/metadata>/g) ?? []).length, 1);
    const doc = importUI(svg);
    assert.equal(doc.children[0].text, src.children[0].text);
    assert.equal(doc.children[1].children[1].opacity, 75);
    doc.children[0].text = '新游戏';
    const edited = design(compileUI(doc));
    assert.equal(edited.layers.buy.text, '新游戏');
    assert.equal(edited.layers.star.hit, 'alpha');
    assert.equal(edited.layers.bar.bind, 'volume');
});

test('imports hand-authored native UI and preserves unsupported vector features', () => {
    const body = '<metadata id="gandi-ui">{"manual":true,"names":{"a":"Start","b":"Text"},' +
        '"layers":{"a":{"kind":"button","hit":"alpha","motion":"{\\"hover\\":{\\"scale\\":105}}"},' +
        '"b":{"kind":"label","controlOnly":true,"text":"Go"}}}</metadata>' +
        '<g data-p2-id="a"><rect data-p2-id="b" x="2" y="3" width="70" height="32" fill="#aaff00"/></g>';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40">' + body + '</svg>';
    const doc = importUI(svg);
    assert.equal(doc.children[0].type, 'button');
    assert.equal(doc.children[0].motion.hover.scale, 105);
    assert.equal(doc.children[0].children[0].text, 'Go');
    assert.equal(Object.keys(design(compileUI(doc)).names).length, 2);
    const transformed = svg.replace('<g ', '<g transform="rotate(17)" ');
    const preserved = importUI(transformed);
    assert.match(preserved.svg, /rotate\(17\)/);
    preserved.layers.b.text = 'Play';
    const rebuilt = compileUI(preserved);
    assert.match(rebuilt, /rotate\(17\)/);
    assert.equal(design(rebuilt).layers.b.text, 'Play');
});

test('invalid nodes report their source and path before transport', () => {
    for (const invalid of [{type: 'banana'}, {width: -1}, {id: '__proto__'}, {motion: {hover: 'bad'}},
        {motion: '{'}, {children: 'bad'}, {props: {width: 2}}, {type: 'icon'}, {layout: 'banana'},
        {pathPoints: [[0, 1], ['x', 0]]}]) {
        const doc = source();
        Object.assign(doc.children[0], invalid);
        assert.throws(() => compileUI(doc, local), e => e.code === 'E_UI' && e.details.file === local &&
            e.details.node.includes('children[0]') && e.message.includes('Buy'));
    }
    const identical = source();
    identical.children.push({...identical.children[0]});
    assert.throws(() => compileUI(identical), /Duplicate layer/);
    assert.throws(() => compileUI('{', local), {code: 'E_UI'});
    assert.throws(() => compileUI({svg: '<svg><script/></svg>', names: {}, layers: {}}), /without scripts/);
    assert.throws(() => importUI('<svg/>'), /metadata/);
});

const fixture = t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-ui-'));
    t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
    const files = new Map(), writes = [];
    const add = (content, id = 'costume:h:c', ref = '/主场景~s/Hero~h/造型/HUD~c.svg', kind = 'svg') =>
        files.set(id, {id, path: ref, kind, content, rev: sha256(content), writable: true});
    const request = async (method, args) => {
        if (method === 'list_files') return [...files.values()].map(({content: _content, ...file}) => file);
        if (method === 'read_file') return files.get(args.ref);
        assert.equal(method, 'write_files');
        const result = [];
        for (const change of args.changes) {
            if (args.dryRun) { result.push({}); continue; }
            writes.push(change);
            const target = files.get(change.ref);
            if (target) assert.equal(change.baseRev, target.rev);
            if (change.delete) { files.delete(change.ref); result.push({}); continue; }
            let id = 'costume:h:c';
            if (change.ref.endsWith('/sprite.json')) {
                id = 'sprite:h';
                add(change.content, id, '/主场景~s/Hero~h/sprite.json', 'sprite');
                add(JSON.parse(change.content).costumes[0].svg);
            } else {
                if (!target) assert.equal(change.ref, '/' + art);
                add(change.content);
            }
            const file = files.get(id);
            result.push({...file, ref: id, sha256: sha256(file.content)});
        }
        return {files: result};
    };
    const write = (file, text) => {
        fs.mkdirSync(path.dirname(path.join(dir, file)), {recursive: true});
        fs.writeFileSync(path.join(dir, file), text);
    };
    const read = file => fs.readFileSync(path.join(dir, file), 'utf8');
    const exists = file => fs.existsSync(path.join(dir, file));
    return {dir, request, add, write, read, exists, files, writes};
};

test('push and transient builds inline UI on new sprites with local filenames and independent hashes', async t => {
    const {dir, request, write, exists, writes} = fixture(t);
    write('主场景/Hero/sprite.json', '{"name":"Hero"}');
    write(local, JSON.stringify(source()));
    const dry = await push(request, dir, {dryRun: true});
    assert.ok(dry.created.includes(local));
    assert.equal(writes.length, 0);
    const result = await push(request, dir, {transient: true});
    assert.ok(result.created.includes(local));
    assert.equal(result.pushed, true);
    assert.equal(exists(art), false);
    assert.equal(readManifest(dir), null);
    const first = JSON.parse(writes[0].content).costumes[0];
    assert.equal(first.name, 'HUD');
    assert.equal(design(first.svg).layers.buy.text, 'Buy');
});

test('incremental push, repull, local and editor edits, force and removal use one SVG identity', async t => {
    const {dir, request, add, write, read, exists, writes, files} = fixture(t);
    const text = JSON.stringify(source());
    write(local, text);
    assert.deepEqual((await push(request, dir)).created, [local]);
    const entry = readManifest(dir).files[local];
    assert.equal(entry.local, sha256(text));
    assert.equal(entry.sha256, sha256(compileUI(text)));
    assert.equal((await push(request, dir)).unchanged, 1);
    const formatted = JSON.stringify(source(), null, 2) + '\n';
    write(local, formatted);
    assert.equal((await push(request, dir)).unchanged, 1);
    await pull(request, dir);
    assert.equal(read(local), formatted);
    assert.equal(exists(art), false);
    add(compileUI(source('Editor')));
    await pull(request, dir);
    assert.equal(JSON.parse(read(local)).children[0].text, 'Editor');
    write(local, JSON.stringify(source('Local')));
    add(compileUI(source('Concurrent edit')));
    assert.deepEqual((await pull(request, dir)).keptLocalChanges, [local]);
    const conflict = await push(request, dir);
    assert.equal(conflict.conflicts[0].file, local);
    assert.equal(writes.length, 1);
    assert.deepEqual((await push(request, dir, {force: true})).updated, [local]);
    assert.equal(writes[1].ref, entry.id);
    assert.equal(design(writes[1].content).layers.buy.text, 'Local');
    fs.unlinkSync(path.join(dir, local));
    assert.deepEqual((await push(request, dir, {remove: true})).deleted, [local]);
    assert.equal(files.size, 0);
});

test('first pull keeps SVG, explicit conversion cannot delete its target, double sources are rejected', async t => {
    const {dir, request, add, write, read, exists, writes} = fixture(t);
    add(compileUI(source()));
    await pull(request, dir);
    assert.equal(exists(art), true);
    const doc = importUI(read(art));
    write(local, JSON.stringify(doc));
    await assert.rejects(push(request, dir, {force: true}), {code: 'E_UI_CONFLICT'});
    await assert.rejects(pull(request, dir), {code: 'E_UI_CONFLICT'});
    fs.unlinkSync(path.join(dir, art));
    const result = await push(request, dir, {remove: true});
    assert.deepEqual(result.deleted, []);
    assert.deepEqual(Object.keys(readManifest(dir).files), [local]);
    doc.children[0].text = 'Converted';
    write(local, JSON.stringify(doc));
    assert.deepEqual((await push(request, dir)).updated, [local]);
    assert.equal(writes.at(-1).ref, 'costume:h:c');
});

test('a same-named untracked editor costume needs an explicit replacement', async t => {
    const {dir, request, add, write, writes} = fixture(t);
    add(compileUI(source('Existing')));
    write(local, JSON.stringify(source('Local')));
    assert.equal((await push(request, dir)).conflicts[0].file, local);
    assert.equal(writes.length, 0);
    assert.deepEqual((await push(request, dir, {force: true})).updated, [local]);
});

test('push distinguishes aliases of one SVG, ambiguous names and non-vector conflicts', async t => {
    const {dir, request, add, write, files, writes} = fixture(t);
    write(local, JSON.stringify(source()));
    add('sprite pixels', 'costume:h:c', '/主场景~s/Hero~h/造型/HUD~c.png', 'png');
    await assert.rejects(push(request, dir), /non-vector/);
    add(compileUI(source()));
    add(compileUI(source('Other')), 'costume:h:d', '/主场景~s/Hero~h/造型/HUD~d.svg');
    await assert.rejects(push(request, dir), /several costumes/);
    files.delete('costume:h:d');
    write('主场景/Hero/造型/HUD~c.svg', compileUI(source()));
    await assert.rejects(push(request, dir, {force: true}), /resolve to the same costume/);
    assert.equal(writes.length, 0);
});
