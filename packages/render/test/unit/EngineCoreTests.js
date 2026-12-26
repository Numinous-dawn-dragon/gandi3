// 新引擎里不需要显卡的部分：绘制次序、角色表、镜头换算、图集、影子、灯组、着色器翻译。
// 源码是 ES 模块，这里用 esbuild 就地转成 CommonJS 再载入。
const path = require('path');
const Module = require('module');
const {test} = require('tap');

const CORE = path.resolve(__dirname, '../../src/core');
const fromEditor = Module.createRequire(path.resolve(__dirname, '../../../editor/package.json'));
const esbuild = Module.createRequire(fromEditor.resolve('vite'))('esbuild');

const load = names => {
    const {outputFiles} = esbuild.buildSync({
        stdin: {contents: names.map(name => `export * as ${name} from './${name}.js';`).join('\n'), resolveDir: CORE},
        bundle: true, write: false, format: 'cjs', platform: 'node'
    });
    const built = new Module('core');
    built._compile(outputFiles[0].text, path.join(CORE, 'bundle.cjs'));
    return built.exports;
};
const {Order, World, Camera, Images, Lighting, silhouette, walls, glsl} = load(['Order', 'World', 'Camera', 'Images', 'Lighting', 'silhouette', 'walls', 'glsl']);

const makeRandom = seed => {
    let s = seed;
    return () => {
        s = Math.imul(s ^ (s >>> 15), 2246822519) + 1 | 0;
        return (s >>> 0) / 4294967296;
    };
};

test('绘制次序和数组逐次一致', t => {
    const random = makeRandom(7);
    const order = new Order.Order(8);
    const list = [];
    const live = () => {
        const ids = [];
        for (let i = order.head; i < order.tail; i++) if (order.list[i]) ids.push(order.list[i]);
        return ids;
    };
    let next = 1;
    for (let step = 0; step < 4000; step++) {
        const r = random();
        const at = Math.floor(random() * list.length);
        const id = list[at];
        if (r < 0.3 || list.length === 0) {
            order.reserve(next);
            if (r < 0.2) {
                order.pushFront(next);
                list.push(next++);
            } else {
                order.pushBack(next);
                list.unshift(next++);
            }
        } else if (r < 0.5) {
            order.remove(id);
            list.splice(at, 1);
        } else if (r < 0.6) {
            order.toFront(id);
            list.push(...list.splice(at, 1));
        } else if (r < 0.7) {
            order.toBack(id);
            list.unshift(...list.splice(at, 1));
        } else {
            const to = Math.floor(random() * list.length);
            order.moveTo(id, to);
            list.splice(to, 0, ...list.splice(at, 1));
        }
        if (step % 50 === 0 && live().join() !== list.join()) {
            t.fail(`第 ${step} 步不一致`);
            break;
        }
    }
    t.same(live(), list);
    t.ok(list.every((id, i) => order.rank(id) === i));
    t.end();
});

test('普通角色连着画，独立纹理的单独一段', t => {
    const world = new World.World(['sprite']);
    const ids = Array.from({length: 6}, () => world.create('sprite'));
    world.wear(ids[3], 9, true);
    t.same(world.plan('sprite').runs.map(({count, solo}) => [count, solo]), [[3, 0], [1, 9], [2, 0]]);
    world.show(ids[3], false);
    t.equal(world.plan('sprite').runs.length, 1, '看不见的不用断开');
    t.end();
});

test('镜头：换算可逆，跟随层各走各的，固定层不动', t => {
    const camera = new Camera.Camera(480, 360);
    Object.assign(camera, {x: 120, y: -40, zoom: 1.7, rotation: 0.4});
    const [a, b, c, d, tx, ty] = camera.transform();
    const spot = camera.unproject(a * 33 + c * 21 + tx, b * 33 + d * 21 + ty);
    t.ok(Math.abs(spot[0] - 33) < 1e-9 && Math.abs(spot[1] - 21) < 1e-9);
    const depth = (moveX, moveY, lens) => camera.depth({moveX, moveY, lens, driftX: 0, driftY: 0});
    const near = (x, y) => x.every((n, i) => Math.abs(n - y[i]) < 1e-9);
    t.ok(near(depth(1, 1, 1), camera.transform()), '全跟着就是世界本身');
    t.ok(near(depth(0, 0, 0), camera.pinned()), '全不跟就是固定在屏幕上');
    camera.shakeX = 50;
    t.same(camera.unproject(0, 0).map(Math.round), [120, -40], '震动不影响换算');
    camera.matrix = [a, b, c, d, tx, ty];
    t.ok(Math.abs(camera.pose().zoom - 1.7) < 1e-9 && Math.abs(camera.pose().rotation - 0.4) < 1e-9, '矩阵能反推回来');
    t.end();
});

test('图集：互不重叠，删掉的地方会再用上', t => {
    const random = makeRandom(3);
    const images = new Images.Images();
    const live = new Set();
    const sizes = Array.from({length: 40}, () => [8 + Math.floor(random() * 120), 8 + Math.floor(random() * 120)]);
    for (let i = 0; i < 1500; i++) {
        if (random() < 0.6 || live.size === 0) {
            const [width, height] = sizes[Math.floor(random() * sizes.length)];
            live.add(images.create({width, height}, {width, height, centerX: 0, centerY: 0}));
        } else {
            const [id] = [...live].slice(Math.floor(random() * live.size));
            live.delete(id);
            images.destroy(id);
            images.sweep();
        }
    }
    const spots = [...live].map(id => images.spots[id]);
    const clash = spots.some((a, i) => spots.slice(i + 1).some(b => a.page === b.page &&
        a.x < b.x + b.pixelWidth && b.x < a.x + a.pixelWidth && a.y < b.y + b.pixelHeight && b.y < a.y + a.pixelHeight));
    t.notOk(clash);
    t.ok(images.pages.length <= 3, `用了 ${images.pages.length} 页`);
    t.end();
});

test('灯组：每层都有没分组的灯，分组的灯按比例只进收它的那层', t => {
    const lighting = new Lighting.Lighting();
    const lamp = (x, group) => ({type: 'point', x, y: 0, color: [1, 1, 1], intensity: 1, radius: 50, halo: 1, group});
    lighting.update([lamp(0, ''), lamp(10, '红'), lamp(20, '蓝')], [], [-240, -180, 240, 180], [new Map([['红', 40]])]);
    t.same(lighting.batches.map(({first, count}) => [first, count]), [[0, 1], [1, 1]]);
    const {data} = lighting.lights;
    const row = Lighting.LIGHT_WIDTH;
    t.equal(data[row], 10);
    t.ok(Math.abs(data[row + 18] - 0.4) < 1e-6);
    t.equal(data[row + 13], 0, '分组的灯不带光晕');
    t.end();
});

test('墙影：内角带上接着的那条边，空边不打乱；灯在墙里会挪到墙外', t => {
    const lighting = new Lighting.Lighting();
    const slope = {points: [0, 0, 100, 0, 100, 100, 0, 0], outline: [0, 0, 100, 100, 50, 0, 50, 0]};
    const ground = {points: [-200, 0, 0, 0, 0, -100, -200, -100], outline: [-200, 0, 0, 0, -200, -100, 0, -100]};
    const list = [slope, ground];
    walls.writeWalls(lighting.shadows, list);
    const flat = list[1].edges.find(edge => edge[1] === 0 && edge[3] === 0);
    t.ok(flat.join().includes('100,100'), `地面那条边接着斜坡：${flat}`);
    t.equal(list[0].edges.length, 1);
    const box = {points: [0, 0, 100, 0, 100, 100, 0, 100]};
    walls.writeWalls(lighting.shadows, [box]);
    t.same(walls.outOfWalls([box], 98, 50, 30), [101, 50]);
    t.equal(walls.outOfWalls([box], 50, 50, 30), null, '埋得太深就不挪');
    t.end();
});

test('影子：物体越高影子越长，高过灯就很长；脚下那块不算', t => {
    const post = z1 => silhouette.standing({points: [-5, -5, 5, -5, 5, 5, -5, 5], z0: 0, z1}, 'top');
    const reach = z1 => Math.max(...silhouette.fromLamp(post(z1), -100, 0, 80, 10).corners.map(([x]) => x));
    t.ok(reach(20) < reach(50) && reach(50) < reach(200));
    t.same(silhouette.fromLamp(post(20), -100, 0, 80, 10).foot.length, 4);
    t.equal(silhouette.fromLamp(silhouette.standing({points: [-5, -5, 5, -5, 5, 5], z0: 90, z1: 95}, 'top'), 0, 50, 80, 10), null, '比灯还高的照不到');
    t.end();
});

test('着色器：GLSL 翻成 WGSL，不认识的说得出哪里不对', t => {
    const code = 'float wave (vec2 p) { return sin(p.x * 6.0) * 0.5 + 0.5; }\nvec4 shade (Surface s) { vec4 c = s.color; c.rgb *= wave(s.uv); if (s.uv.x > 0.5) c.a = 0.0; return c; }';
    const {code: out} = glsl.translate(code, 'g0_', new Map());
    t.match(out, /fn g0_wave\w*\s*\(/);
    t.match(out, /fn g0_shade\w*\s*\(/);
    t.throws(() => glsl.translate('vec4 shade (Surface s) { return nothing(s.uv); }', 'g0_', new Map()), /nothing/);
    t.end();
});

test('图层文件夹：按层级和排序值排，前移后移只在自己那一层，克隆多了也不乱', t => {
    const {outputFiles} = esbuild.buildSync({entryPoints: [path.resolve(CORE, '../stage/Folders.js')], bundle: true, write: false, format: 'cjs', platform: 'node'});
    const built = new Module('folders');
    built._compile(outputFiles[0].text, 'folders.cjs');
    const world = new World.World(['background', 'sprite']);
    world.owners = [];
    const stage = {world, drawables: [], dirty: false};
    const folders = [];
    const add = () => {
        const drawable = {id: stage.drawables.length, group: 'sprite', world, row: world.create('sprite'), leader: null, followers: null};
        world.owners[drawable.row] = drawable;
        stage.drawables.push(drawable);
        folders.forEach(f => f.adopt(drawable));
        return drawable.id;
    };
    const [a, b, c] = [add(), add(), add()];
    folders.push(new built.exports.Folders(stage));
    const [manager] = folders;
    const order = () => {
        manager.settle();
        return world.inOrder().map(row => world.owners[row].id);
    };
    t.same(order(), [a, b, c], '没开时不动');
    manager.enableLayerSorting(true);
    const back = manager.createLayerFolder('背景层');
    const front = manager.createLayerFolder('UI层');
    back.layerIndex = -1;
    front.layerIndex = 1;
    front.add(a);
    back.add(c);
    t.same(order(), [c, b, a]);
    t.equal(manager.createLayerFolder('UI层'), front, '重名的是同一个');
    const d = add();
    front.add(d);
    manager.setIndex(d, -5);
    t.same(order(), [c, b, d, a], '层级内按排序值');
    front.changeDrawableOrder(d, 1, Infinity);
    t.same(order(), [c, b, a, d], '移到最前，仍在自己那一层');
    manager.setSortInAscendingOrder(false);
    t.equal(order()[0], a, '反过来');
    manager.drop(d);
    t.equal(front.items.length, 1);
    t.end();
});
