const test = require('tap').test;
const path = require('path');
const fs = require('fs');
const JSZip = require('@turbowarp/jszip');
const Tree = require('../../src/extensions/gandi_ui/tree');
const costumes = require('../../src/extensions/gandi_ui/costumes');

test('晴溪手记可以作为跨平台运行时验收作品', async t => {
    const file = path.resolve(__dirname, '../../../../examples/engine/willow-creek.sb3');
    const zip = await JSZip.loadAsync(fs.readFileSync(file), {checkCRC32: true});
    const project = JSON.parse(await zip.file('project.json').async('string'));
    const targets = project.targets;
    const sprite = name => targets.find(s => s.name === name);
    const assets = new Set();
    t.same(project.gandi.assets.map(asset => asset.name).sort(), ['树隙光', '溪光']);
    for (const shader of project.gandi.assets) {
        t.equal(shader.dataFormat, 'glsl');
        assets.add(shader.md5ext);
    }
    const ids = new Set();
    const broken = [];
    const opcodes = new Set();
    for (const target of targets) {
        for (const asset of [...target.costumes, ...target.sounds]) assets.add(asset.md5ext);
        for (const [id, block] of Object.entries(target.blocks)) {
            if (ids.has(id)) broken.push(id);
            ids.add(id);
            if (Array.isArray(block)) continue;
            opcodes.add(block.opcode);
            const refs = [block.next, ...Object.values(block.inputs).flatMap(input => input.slice(1))];
            for (const ref of refs) {
                if (typeof ref === 'string' && target.blocks[ref]?.parent !== id) broken.push([id, ref]);
            }
        }
    }
    t.same([...assets].filter(name => !zip.file(name)), [], '造型和声音均在包内');
    t.same(broken, [], '积木标识唯一，脚本与输入的父子关系完整');
    for (const id of ['gandiUI', 'gandiScene', 'gandiPhysics', 'gandiTilemap', 'gandiInput',
        'gandiAnimation', 'gandiParticles', 'gandiLighting']) {
        t.ok(project.extensions.includes(id) && [...opcodes].some(op => op.startsWith(id + '_')), id);
    }

    const map = sprite('地面').gandi.tilemap.maps[0];
    t.same([map.cols, map.rows, map.tileWidth, map.tileHeight], [48, 32, 32, 32], '农场地图');
    const engine = target => target.extensionStorage['gandi3.engine'];
    t.equal(engine(targets.find(s => s.isStage)).scene.world.view, 'oblique');
    t.equal(engine(sprite('主角')).objects[''].data.physics.type, 'character');
    const wheel = sprite('溪涧水车');
    const clip = engine(wheel).objects[''].data.animation.clips[0];
    t.equal(clip.frames[''].length, 12);
    t.same(clip.frames[''].map(frame => frame.costume), wheel.costumes.map(c => c.name));

    const owner = sprite('晴溪手记');
    const [font] = project.customFonts;
    t.ok(zip.file(font.md5ext) && zip.file('licenses/FusionPixel.txt'), '像素字体与许可随包提供');
    const typefaces = new Set(owner.costumes.flatMap(c => c.gandiUI.nodes
        .filter(n => ['button', 'label', 'input'].includes(n.kind)).map(n => n.font)));
    t.same([...typefaces], [font.family], '所有界面使用工程内的同一字体');
    const trees = engine(sprite('物件')).costumes;
    for (const name of ['松树', '橡树', '杂草', '灌木']) {
        for (const frame of ['1', '-1']) {
            t.same(trees[name + frame]?.items.hull, trees[name].items.hull, name + frame + ' 随风帧不改变碰撞体');
        }
    }
    const host = {runtime: {stageWidth: 640, stageHeight: 360}};
    const tree = new Tree(host, owner, []);
    t.equal(owner.costumes.length, 20);
    const blocks = Object.values(owner.blocks);
    const mounts = new Map(blocks.filter(b => b.opcode === 'gandiUI_mountCostume').map(b => [
        owner.blocks[b.inputs.COSTUME[1]].fields.uiCostumes[0], b.inputs.ID[1][1]
    ]));
    const clicks = new Set(blocks.filter(b => b.opcode === 'gandiUI_when' && b.fields.EVENT[0] === 'click')
        .map(b => b.inputs.ID[1][1]));
    const unhandled = [];
    for (const costume of owner.costumes) {
        const root = costumes.mount(tree, costume, costume.name, owner);
        t.equal(root?.partsByName.size, costume.gandiUI.nodes.length, costume.name);
        for (const node of costume.gandiUI.nodes) {
            const id = mounts.get(costume.name) + '/' + node.name;
            if (node.kind === 'button' && !clicks.has(id)) unhandled.push(id);
        }
    }
    t.same(unhandled, [], '每个按钮都在挂载该界面的角色上处理点击');
    t.equal(tree.get('游戏设置/提示开关').p.bind, '工具提示');
    t.equal(tree.get('游戏设置/农场主').p.kind, 'input');
    t.equal(tree.get('随身行囊/图6').binding.props.image, '[6]');
});
