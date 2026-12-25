/**
 * 同一片海，四种画法。全部用位图编辑器自己的笔刷、滤镜和图层画，和手画走同一套代码。
 *
 * 坐标一律按 960 × 720 写，像素画那一版按比例缩到 160 × 120 格。
 */
const load = path => import(/* @vite-ignore */ `${location.origin}/${path}`);
const [{BitmapSession}, {beginGesture}, {blankDoc, encode, shoot}, {brushById}, {PALETTES}] = await Promise.all([
    load('src/bitmap/ui/session.ts'), load('src/bitmap/ui/gestures.ts'), load('src/bitmap/io/costume.ts'),
    load('src/bitmap/io/prefs.ts'), load('src/bitmap/model/palette.ts')
]);

const rng = seed => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** 一张画：按名字开图层，用真工具画。 */
class Easel {
    constructor ({pixel = false, width = 960, height = 720, k = 1} = {}) {
        this.k = k;
        const doc = blankDoc(pixel, width, height);
        this.s = new BitmapSession(pixel ? {...doc, cell: 6, palette: PALETTES.find(p => p.id === 'endesga32').colours} : doc);
        this.s.set({smoothing: 0});
        this.first = true;
        this.time = 0;
    }

    layer (name, patch = {}) {
        if (!this.first) {
            this.s.addLayer();
        }
        this.first = false;
        this.s.patch(this.s.state.doc.active, {name, ...patch});
        return this.s.state.doc.active;
    }

    get mods () {
        return {shift: false, ctrl: false, alt: false, pen: true, reach: 1};
    }

    /** 从当前图层里挖掉这一片。 */
    cut (points) {
        this.s.setTool('lassoFill');
        this.run([...points, points[0]], undefined, true);
    }

    run (points, pressure = () => 1, ctrl = false) {
        const {k} = this;
        const list = points.map(([x, y], i) => ({x: x * k, y: y * k, pressure: pressure(i / Math.max(1, points.length - 1)), time: this.time += 8}));
        const g = beginGesture(this.s, list[0], {...this.mods, ctrl});
        if (g) {
            list.slice(1).forEach(p => g.move([p], this.mods));
            g.tick?.(this.time);
            g.up(this.mods);
        }
    }

    stroke (brush, size, colour, points, {opacity = 1, pressure} = {}) {
        this.s.set({colour, blend: 'normal'});
        this.s.setTool('brush');
        this.s.setHand({brush: brushById(brush), size: Math.max(1, size * this.k), opacity});
        this.run(points, pressure);
    }

    erase (brush, size, points) {
        this.s.setTool('eraser');
        this.s.setHand({brush: brushById(brush), size: Math.max(1, size * this.k), opacity: 1});
        this.run(points);
    }

    fill (colour, points) {
        this.s.set({colour});
        this.s.setTool('lassoFill');
        this.s.setHand({opacity: 1}, 'brush');
        this.run([...points, points[0]]);
    }

    gradient (from, to, a, b, patch = {}) {
        this.s.set({colour: from, back: to, gradient: {...this.s.state.gradient, kind: 'linear', to: 'back', dither: this.k < 1 ? 4 : 0, ...patch}});
        this.s.setTool('gradient');
        this.s.setHand({opacity: 1}, 'brush');
        this.run([a, b]);
    }

    only (id, run) {
        this.s.selectLayer(id);
        run();
        this.s.select(null);
    }

    async filter (work) {
        this.s.beginFilter(work);
        await this.s.state.modal.update(work);
        this.s.state.modal.apply();
    }

    async done (set, name) {
        const {s} = this;
        s.finish();
        s.settle();
        const bytes = await encode(s.state.doc, shoot(s.state.doc, s.canvas));
        let text = '';
        for (let i = 0; i < bytes.length; i += 8192) {
            text += String.fromCharCode(...bytes.subarray(i, i + 8192));
        }
        return {set, name, layers: s.state.doc.layers.length, data: btoa(text)};
    }
}

/* 画面里有什么 ---------------------------------------------------------- */

const HORIZON = 430;
const curve = (points, n = 14) => {
    const out = [];
    for (let i = 0; i < points.length - 1; i++) {
        const [a, b, c, d] = [points[Math.max(0, i - 1)], points[i], points[i + 1], points[Math.min(points.length - 1, i + 2)]];
        for (let j = 0; j < n; j++) {
            const t = j / n;
            out.push([0, 1].map(m => 0.5 * ((2 * b[m]) + ((c[m] - a[m]) * t) + (((2 * a[m]) - (5 * b[m]) + (4 * c[m]) - d[m]) * t * t) +
                (((3 * b[m]) - a[m] - (3 * c[m]) + d[m]) * t * t * t))));
        }
    }
    return [...out, points[points.length - 1]];
};
const CLIFF = [...curve([[560, 446], [590, 396], [626, 372], [660, 330], [716, 318], [768, 300], [838, 306], [900, 286], [968, 292]]), [968, 520],
    ...curve([[968, 506], [900, 496], [830, 500], [760, 482], [700, 486], [640, 466], [560, 446]])];
const GRASS = [...curve([[618, 378], [660, 330], [716, 318], [768, 300], [838, 306], [900, 286], [968, 292]]), [968, 336],
    ...curve([[968, 336], [900, 326], [846, 342], [790, 334], [730, 352], [676, 358], [618, 378]])];
const TOWER = [[752, 306], [768, 128], [820, 128], [836, 306]];
const BANDS = [[166, 206], [246, 284]];
const band = ([top, bottom]) => {
    const x = (y, side) => (side ? 836 - ((306 - y) * 16 / 178) : 752 + ((306 - y) * 16 / 178));
    return [[x(top, 0), top], [x(top, 1), top], [x(bottom, 1), bottom], [x(bottom, 0), bottom]];
};
const LAMP = [[774, 128], [774, 94], [814, 94], [814, 128]];
const ROOF = [[764, 96], [794, 62], [824, 96]];
const RAIL = [[758, 128], [830, 128], [830, 138], [758, 138]];
const HOUSE = [[856, 304], [856, 258], [922, 258], [922, 300]];
const HOUSETOP = [[846, 262], [868, 226], [912, 226], [934, 262]];
const SUN = {x: 262, y: 236, r: 58};
const circle = ({x, y, r}, n = 48) => Array.from({length: n}, (_, i) => [x + (Math.cos(i / n * Math.PI * 2) * r), y + (Math.sin(i / n * Math.PI * 2) * r)]);
const cloud = (x, y, w) => {
    const h = w * 0.3;
    return curve([[x - (w / 2), y], [x - (w * 0.42), y - (h * 0.5)], [x - (w * 0.24), y - (h * 0.55)], [x - (w * 0.1), y - h], [x + (w * 0.12), y - (h * 0.95)],
        [x + (w * 0.25), y - (h * 0.5)], [x + (w * 0.42), y - (h * 0.45)], [x + (w / 2), y]], 8);
};
const CLOUDS = [[150, 128, 210], [480, 92, 240], [410, 190, 130], [640, 214, 150]];
const wave = (x, y, w, bend = 6) => curve([[x - (w / 2), y], [x - (w / 4), y - bend], [x, y], [x + (w / 4), y + bend], [x + (w / 2), y]], 6);
const swell = p => Math.sin(p * Math.PI) ** 0.6;

const HULL = [...curve([[40, 196], [150, 206], [286, 190]], 10), ...curve([[286, 190], [262, 236], [230, 250]], 6), ...curve([[230, 250], [140, 256], [78, 246]], 8), [40, 196]];
const MAIN = [...curve([[158, 26], [214, 96], [256, 178]], 10), ...curve([[256, 178], [206, 188], [160, 180]], 8), [158, 26]];
const JIB = [...curve([[146, 44], [104, 112], [62, 176]], 10), ...curve([[62, 176], [104, 182], [146, 178]], 8), [146, 44]];
const MAST = [[148, 14], [156, 14], [157, 204], [148, 204]];
const FLAG = [[156, 16], [192, 26], [156, 38]];

/* 厚涂：黄昏，颜色在画布上混 --------------------------------------------- */

const oilSea = async () => {
    const e = new Easel();
    const next = rng(5);
    const sky = e.layer('天空');
    e.gradient('#3d3f7a', '#f7a35c', [480, 0], [480, HORIZON]);
    const tones = ['#4a4a8c', '#7d5a9a', '#b0688f', '#dc7f78', '#f39a63', '#ffc06a'];
    for (let i = 0; i < 90; i++) {
        const y = next() * HORIZON;
        const x = next() * 960;
        const tone = tones[Math.min(5, Math.max(0, Math.floor((y / HORIZON * 6) + (next() * 1.6) - 0.8)))];
        e.stroke('paint.flat', 34 + (next() * 38), tone, wave(x, y, 160 + (next() * 220), 8), {opacity: 0.5, pressure: swell});
    }
    e.layer('太阳');
    e.stroke('paint.soft', 330, '#ffb35c', [[SUN.x, SUN.y + 90], [SUN.x + 1, SUN.y + 90]], {opacity: 0.8});
    e.fill('#fff0c0', circle({...SUN, y: SUN.y + 90, r: 46}));
    e.layer('云');
    for (const [x, y, w] of CLOUDS) {
        for (let i = 0; i < 16; i++) {
            const px = x + ((next() - 0.5) * w * 0.8);
            const py = y - (next() * w * 0.2);
            e.stroke('paint.thick', w * 0.2, i < 8 ? '#6d5592' : i < 13 ? '#e58a7c' : '#ffd19a', wave(px, py, w * 0.36, 5), {opacity: 0.8, pressure: swell});
        }
    }
    const sea = e.layer('海');
    e.fill('#2c3f74', [[-10, HORIZON], [970, HORIZON], [970, 730], [-10, 730]]);
    e.only(sea, () => {
        for (let i = 0; i < 170; i++) {
            const d = next() ** 1.3;
            const y = HORIZON + 6 + (d * 290);
            const tone = ['#24346a', '#3a5590', '#5a6da6', '#8f6f9e', '#c97f8a'][Math.floor(next() * (5 - (d * 2.4)))];
            e.stroke('paint.oil', 12 + (d * 34), tone, wave(next() * 960, y, 90 + (d * 260), 3 + (d * 8)), {opacity: 0.75, pressure: swell});
        }
        for (let i = 0; i < 46; i++) {
            const d = next();
            e.stroke('paint.flat', 6 + (d * 10), i % 3 ? '#ffb469' : '#fff0c0', wave(SUN.x + ((next() - 0.5) * (50 + (d * 190))), HORIZON + 6 + (d * 230), 40 + (d * 80), 2), {pressure: swell});
        }
    });
    const cliff = e.layer('山崖');
    e.fill('#3b3557', CLIFF);
    e.only(cliff, () => {
        for (let i = 0; i < 80; i++) {
            const x = 570 + (next() * 400);
            const y = 330 + (next() * 170);
            e.stroke('paint.flat', 14 + (next() * 16), ['#4c4268', '#6a4f74', '#8d5f74', '#2d2a48'][Math.floor(next() * 4)],
                [[x, y], [x - 8, y + 24], [x - 20, y + 52]], {opacity: 0.85, pressure: swell});
        }
    });
    const grass = e.layer('草地');
    e.fill('#5d6b4c', GRASS);
    e.only(grass, () => {
        for (let i = 0; i < 70; i++) {
            const x = 620 + (next() * 350);
            e.stroke('scatter.meadow', 30, ['#7f8a4e', '#a89a52', '#4c5c48'][Math.floor(next() * 3)], [[x, 300 + (next() * 50)], [x + 30, 298 + (next() * 50)]]);
        }
    });
    const tower = e.layer('灯塔');
    e.fill('#d9c3b4', HOUSE);
    e.fill('#7c3b46', HOUSETOP);
    e.fill('#f1d9c0', TOWER);
    BANDS.forEach(b => e.fill('#b34a45', band(b)));
    e.fill('#3b3557', RAIL);
    e.fill('#ffe9a8', LAMP);
    e.fill('#7c2f3d', ROOF);
    e.only(tower, () => {
        for (let i = 0; i < 12; i++) {
            e.stroke('paint.soft', 34, '#4a3560', [[830, 80 + (i * 20)], [838, 100 + (i * 20)]], {opacity: 0.35});
            e.stroke('paint.soft', 20, '#ffb469', [[760, 80 + (i * 20)], [758, 100 + (i * 20)]], {opacity: 0.4});
        }
        e.stroke('paint.soft', 30, '#4a3560', [[916, 236], [920, 296]], {opacity: 0.6});
    });
    e.s.patch(tower, {effects: [{type: 'shadow', colour: [30, 24, 56], opacity: 0.45, dx: 10, dy: 6, blur: 14}]});
    e.layer('光');
    e.stroke('paint.air', 220, '#ffd98a', [[794, 112], [795, 112], [796, 112]], {opacity: 0.9});
    e.s.patch(e.s.state.doc.active, {blend: 'screen'});
    e.s.patch(sky, {locked: true});
    e.s.addAdjust({type: 'balance', shadows: [-10, 0, 14], middle: [4, 0, 0], lights: [10, 4, -10]}, '调色');
    return e.done('sea', '1 厚涂');
};

const oilBoat = async () => {
    const e = new Easel({width: 320, height: 280});
    const next = rng(3);
    const sails = e.layer('帆');
    e.fill('#f4e0c4', MAIN);
    e.fill('#e9bfa0', JIB);
    e.only(sails, () => {
        for (let i = 0; i < 40; i++) {
            const y = 40 + (next() * 140);
            e.stroke('paint.flat', 14, ['#fff3dc', '#f0c9a4', '#d9a08f', '#fbdcb2'][Math.floor(next() * 4)], [[70 + (next() * 170), y], [100 + (next() * 160), y + 34]], {opacity: 0.7, pressure: swell});
        }
        e.stroke('paint.soft', 26, '#a06a86', [[164, 40], [164, 180]], {opacity: 0.6});
    });
    e.layer('桅杆');
    e.fill('#4d3246', MAST);
    e.fill('#c8443f', FLAG);
    const hull = e.layer('船身');
    e.fill('#8a3f3f', HULL);
    e.only(hull, () => {
        for (let i = 0; i < 26; i++) {
            const y = 200 + (next() * 48);
            e.stroke('paint.oil', 10, ['#a9524a', '#6e2f3a', '#c97058', '#532639'][Math.floor(next() * 4)], wave(60 + (next() * 200), y, 90, 2), {pressure: swell});
        }
    });
    e.stroke('paint.flat', 7, '#ffd19a', curve([[44, 198], [150, 208], [282, 192]], 10));
    e.s.patch(hull, {effects: [{type: 'inner', colour: [40, 20, 50], opacity: 0.5, dx: -4, dy: -8, blur: 10}]});
    return e.done('boat', '1 厚涂');
};

/* 水彩：留白的纸，湿边 ---------------------------------------------------- */

const washSea = async () => {
    const e = new Easel();
    const next = rng(11);
    e.layer('纸');
    e.fill('#fbf7ec', [[-10, -10], [970, -10], [970, 730], [-10, 730]]);
    e.stroke('texture.paper', 260, '#efe6d2', Array.from({length: 40}, (_, i) => [(i % 2) * 960, i * 19]), {opacity: 0.7});
    e.layer('天', {blend: 'multiply'});
    for (let i = 0; i < 26; i++) {
        const y = 20 + (next() * 260);
        e.stroke('paint.wash', 150 + (next() * 90), ['#8fc7dc', '#a9d8e2', '#c8e4e0', '#f6d3b0'][Math.floor((y / 300 * 3) + next())], wave(next() * 960, y, 380, 18), {opacity: 0.75, pressure: swell});
    }
    CLOUDS.forEach(([x, y, w]) => e.erase('paint.half', w * 0.2, [...cloud(x, y, w * 0.8), [x - (w * 0.3), y - 14], [x + (w * 0.3), y - 14]]));
    e.layer('太阳', {blend: 'multiply'});
    e.stroke('paint.wet', 104, '#f7a14a', [[SUN.x, SUN.y], [SUN.x + 2, SUN.y]], {opacity: 0.9});
    const sea = e.layer('海', {blend: 'multiply'});
    e.fill('#bfe0e0', [[-10, HORIZON], [970, HORIZON], [970, 730], [-10, 730]]);
    e.only(sea, () => {
        for (let i = 0; i < 46; i++) {
            const d = next();
            e.stroke('paint.wet', 16 + (d * 46), ['#5fb0bd', '#3d92a8', '#7cc4c4', '#2f7d9a'][Math.floor(next() * 4)], wave(next() * 960, HORIZON + 12 + (d * 280), 140 + (d * 300), 4 + (d * 10)), {opacity: 0.55, pressure: swell});
        }
    });
    e.cut(CLIFF);
    const cliff = e.layer('山崖', {blend: 'multiply'});
    e.fill('#d8c3a0', CLIFF);
    e.only(cliff, () => {
        for (let i = 0; i < 34; i++) {
            const x = 580 + (next() * 390);
            const y = 340 + (next() * 130);
            e.stroke('paint.wet', 26 + (next() * 30), ['#b7926a', '#a57f62', '#c9a878', '#8c7468'][Math.floor(next() * 4)], [[x, y], [x - 10, y + 40], [x - 6, y + 80]], {opacity: 0.5, pressure: swell});
        }
    });
    const grass = e.layer('草地', {blend: 'multiply'});
    e.fill('#c3d39a', GRASS);
    e.only(grass, () => {
        for (let i = 0; i < 20; i++) {
            e.stroke('paint.wet', 34, ['#8fb45c', '#a9c46c', '#6d9a5a'][Math.floor(next() * 3)], wave(630 + (next() * 330), 318 + (next() * 34), 90, 6), {opacity: 0.6, pressure: swell});
        }
    });
    const tower = e.layer('灯塔');
    [[HOUSE, '#fbf2e2'], [HOUSETOP, '#d9866a'], [TOWER, '#fdf8ee'], [RAIL, '#7a6a68'], [LAMP, '#fbe08a'], [ROOF, '#cf5f52']].forEach(([p, c]) => e.fill(c, p));
    BANDS.forEach(b => e.fill('#de7a66', band(b)));
    e.only(tower, () => e.stroke('paint.wet', 24, '#a9b4c4', [[826, 140], [832, 220], [834, 306]], {opacity: 0.6}));
    e.layer('铅笔线');
    const line = (points, size = 3) => e.stroke('sketch.pencil', size, '#5b5450', points, {pressure: t => 0.55 + (Math.sin(t * 9) * 0.25)});
    const edge = points => line(curve([...points, points[0]], 8));
    [TOWER, LAMP, ROOF, HOUSE, HOUSETOP].forEach(shape => shape.forEach((p, i) => line(curve([p, [(p[0] + shape[(i + 1) % shape.length][0]) / 2 + 1, (p[1] + shape[(i + 1) % shape.length][1]) / 2], shape[(i + 1) % shape.length]], 5))));
    edge([[876, 274], [896, 274], [896, 292], [876, 292]]);
    line(CLIFF.slice(0, 113));
    line(wave(300, HORIZON, 640, 1));
    for (let i = 0; i < 26; i++) {
        const d = next();
        line(wave(next() * 900, HORIZON + 24 + (d * 240), 40 + (d * 70), 5), 2.4);
    }
    e.layer('飞溅', {blend: 'multiply'});
    [[90, 330, '#5fb0bd'], [500, 300, '#f7a14a'], [380, 640, '#2f7d9a'], [900, 600, '#8fb45c']].forEach(([x, y, c]) => e.stroke('scatter.splash', 70, c, [[x, y], [x + 60, y + 24]], {opacity: 0.35}));
    return e.done('sea', '2 水彩');
};

const washBoat = async () => {
    const e = new Easel({width: 320, height: 280});
    e.layer('白底');
    [MAIN, JIB, HULL].forEach(p => e.fill('#fffaf0', p));
    const colour = e.layer('颜色', {clip: true});
    e.stroke('paint.wet', 70, '#f2b45e', [[190, 80], [214, 150]], {opacity: 0.8});
    e.stroke('paint.wet', 54, '#ef8a5e', [[120, 110], [92, 160]], {opacity: 0.7});
    for (let i = 0; i < 4; i++) e.stroke('paint.wet', 34, ['#3d92a8', '#2f7d9a'][i % 2], wave(160, 212 + (i * 10), 230, 3), {opacity: 0.6});
    e.s.patch(colour, {blend: 'multiply'});
    e.layer('铅笔线');
    const line = points => e.stroke('sketch.pencil', 3.4, '#5b5450', points, {pressure: t => 0.6 + (Math.sin(t * 8) * 0.25)});
    [MAIN, JIB, HULL, FLAG.concat([FLAG[0]])].forEach(line);
    line([[152, 14], [152, 100], [153, 204]]);
    e.stroke('paint.wet', 20, '#cf5f52', [[166, 24], [178, 28]], {opacity: 0.8});
    return e.done('boat', '2 水彩');
};

/* 漫画：墨线加网点 -------------------------------------------------------- */

const inkSea = async () => {
    const e = new Easel();
    const next = rng(23);
    e.layer('底');
    e.fill('#ffffff', [[-10, -10], [970, -10], [970, 730], [-10, 730]]);
    e.layer('天空网点');
    e.gradient('#6c6c6c', '#ffffff', [480, -60], [480, 330]);
    await e.filter({type: 'halftone', size: 9, angle: Math.PI / 4, colour: [24, 24, 30]});
    e.layer('海面网点');
    e.fill('#8c8c8c', [[-10, HORIZON], [970, HORIZON], [970, 730], [-10, 730]]);
    e.s.set({colour: '#dddddd'});
    for (let i = 0; i < 40; i++) {
        const d = next();
        e.stroke('line.ink', 14 + (d * 36), i % 2 ? '#e8e8e8' : '#505050', wave(next() * 960, HORIZON + 14 + (d * 270), 180 + (d * 280), 4 + (d * 8)), {pressure: swell});
    }
    await e.filter({type: 'halftone', size: 8, angle: Math.PI / 4, colour: [24, 24, 30]});
    e.layer('云和太阳');
    CLOUDS.forEach(([x, y, w]) => e.fill('#ffffff', cloud(x, y, w)));
    e.fill('#ffffff', circle(SUN));
    const land = e.layer('陆地');
    e.fill('#ffffff', CLIFF);
    e.fill('#d7d7d7', GRASS);
    [HOUSE, TOWER, LAMP].forEach(p => e.fill('#ffffff', p));
    [HOUSETOP, ROOF, RAIL, ...BANDS.map(band)].forEach(p => e.fill('#17171c', p));
    e.s.patch(land, {name: '陆地'});
    e.layer('墨线');
    const ink = (points, size = 6) => e.stroke('line.ink', size, '#17171c', points, {pressure: t => 0.35 + (Math.sin(t * Math.PI) * 0.65)});
    const outline = (shape, size) => shape.forEach((p, i) => ink([p, shape[(i + 1) % shape.length]], size));
    [HOUSE, TOWER, LAMP].forEach(p => outline(p, 6));
    outline([[876, 272], [898, 272], [898, 292], [876, 292]], 5);
    ink(CLIFF.slice(0, 113), 9);
    ink(GRASS.slice(86), 5);
    ink([[-10, HORIZON], [240, HORIZON - 1], [560, HORIZON]], 4);
    CLOUDS.forEach(([x, y, w]) => {
        ink(cloud(x, y, w), 7);
        ink([[x - (w / 2), y], [x + (w / 2), y]], 4);
    });
    ink([...circle(SUN), circle(SUN)[0]], 7);
    for (let i = 0; i < 24; i++) {
        const a = i / 24 * Math.PI * 2;
        const [r0, r1] = [SUN.r + 14, SUN.r + (i % 2 ? 34 : 50)];
        ink([[SUN.x + (Math.cos(a) * r0), SUN.y + (Math.sin(a) * r0)], [SUN.x + (Math.cos(a) * r1), SUN.y + (Math.sin(a) * r1)]], 6);
    }
    // 排线：山崖的暗面。
    for (let i = 0; i < 74; i++) {
        const x = 588 + (i * 5.1);
        const top = 392 + (Math.sin(i * 0.5) * 12) - ((x - 588) * 0.1);
        ink([[x + 12, top], [x, top + 46 + (next() * 34)]], 3.4);
    }
    for (let i = 0; i < 40; i++) {
        const d = next();
        ink(wave(next() * 960, HORIZON + 26 + (d * 256), 60 + (d * 150), 5 + (d * 6)), 4 + (d * 5));
    }
    [[566, 452], [610, 466], [690, 486], [790, 488]].forEach(([x, y]) => ink(wave(x, y, 70, 8), 6));
    return e.done('sea', '3 漫画');
};

const inkBoat = async () => {
    const e = new Easel({width: 320, height: 280});
    e.layer('白底');
    [MAIN, JIB, HULL].forEach(p => e.fill('#ffffff', p));
    e.layer('网点', {clip: true});
    e.stroke('line.hard', 50, '#8a8a8a', [[176, 60], [180, 190]]);
    e.stroke('line.hard', 40, '#8a8a8a', [[130, 90], [134, 190]]);
    e.stroke('line.hard', 40, '#404040', wave(160, 236, 260, 2));
    await e.filter({type: 'halftone', size: 7, angle: Math.PI / 4, colour: [24, 24, 30]});
    e.layer('墨线');
    const ink = (points, size = 7) => e.stroke('line.ink', size, '#17171c', points, {pressure: t => 0.45 + (Math.sin(t * Math.PI) * 0.55)});
    [MAIN, JIB, HULL].forEach(p => ink(p, 8));
    e.fill('#17171c', MAST);
    e.fill('#17171c', FLAG);
    ink(curve([[52, 212], [150, 222], [274, 206]], 10), 4);
    return e.done('boat', '3 漫画');
};

/* 像素：160 × 120 格，32 色 ------------------------------------------------ */

const pixelSea = async () => {
    const e = new Easel({pixel: true, width: 160, height: 120, k: 1 / 6});
    const next = rng(31);
    const c = {deep: '#124e89', sea: '#0099db', foam: '#2ce8f5', white: '#ffffff', sky: '#0099db', pale: '#c0cbdc'};
    e.layer('天空');
    e.gradient(c.deep, c.sea, [480, 0], [480, 260]);
    e.s.select({mask: new Uint8Array(160 * 120).map((_, i) => (i >= 160 * 34 ? 255 : 0)), box: {x: 0, y: 34, width: 160, height: 86}});
    e.gradient(c.sea, c.foam, [480, 204], [480, HORIZON]);
    e.s.select(null);
    e.layer('太阳');
    e.fill('#fee761', circle(SUN));
    e.fill('#ffffff', circle({...SUN, r: 38}));
    e.layer('云');
    CLOUDS.forEach(([x, y, w]) => {
        e.fill(c.pale, cloud(x, y, w));
        e.fill(c.white, cloud(x - 6, y - 14, w * 0.9));
    });
    const sea = e.layer('海');
    e.fill(c.deep, [[0, HORIZON], [960, HORIZON], [960, 720], [0, 720]]);
    e.gradient(c.sea, c.deep, [480, HORIZON - 10], [480, 620], {});
    e.only(sea, () => undefined);
    const seaOnly = e.s.state.doc.active;
    e.s.selectLayer(seaOnly);
    const keep = new Uint8Array(160 * 120).map((_, i) => (i < 160 * 72 ? 255 : 0));
    e.s.selectMask(keep, 'new');
    e.s.clear();
    e.s.select(null);
    e.layer('浪花');
    for (let i = 0; i < 70; i++) {
        const d = next();
        const [x, y] = [next() * 960, HORIZON + 10 + (d * 280)];
        const w = 18 + (d * 60);
        e.stroke('pixel.one', 6, d < 0.3 ? c.foam : i % 4 ? c.sea : c.foam, [[x, y], [x + w, y]]);
        if (d > 0.4) e.stroke('pixel.one', 6, c.foam, [[x + (w * 0.3), y - 6], [x + (w * 0.6), y - 6]]);
    }
    for (let i = 0; i < 26; i++) {
        const d = next();
        const x = SUN.x + ((next() - 0.5) * (40 + (d * 120)));
        e.stroke('pixel.one', 6, i % 2 ? '#fee761' : c.white, [[x, HORIZON + 10 + (d * 200)], [x + 18 + (d * 24), HORIZON + 10 + (d * 200)]]);
    }
    const cliff = e.layer('山崖');
    e.fill('#733e39', CLIFF);
    e.only(cliff, () => {
        for (let i = 0; i < 60; i++) {
            const [x, y] = [576 + (next() * 390), 340 + (next() * 150)];
            e.stroke('pixel.one', 6, ['#b86f50', '#3e2731', '#be4a2f'][i % 3], [[x, y], [x + 12 + (next() * 24), y]]);
        }
    });
    const grass = e.layer('草地');
    e.fill('#3e8948', GRASS);
    e.only(grass, () => {
        for (let i = 0; i < 46; i++) {
            const [x, y] = [620 + (next() * 346), 292 + (next() * 56)];
            e.stroke('pixel.one', 6, i % 3 ? '#63c74d' : '#265c42', [[x, y], [x + 12, y]]);
        }
    });
    const tower = e.layer('灯塔');
    [[HOUSE, '#ead4aa'], [HOUSETOP, '#a22633'], [TOWER, '#ffffff'], [RAIL, '#3a4466'], [LAMP, '#fee761'], [ROOF, '#a22633']].forEach(([p, colour]) => e.fill(colour, p));
    BANDS.forEach(b => e.fill('#e43b44', band(b)));
    e.fill('#3a4466', [[876, 274], [894, 274], [894, 290], [876, 290]]);
    e.only(tower, () => {
        e.stroke('pixel.block', 12, '#c0cbdc', [[822, 142], [832, 304]]);
        BANDS.forEach(([t, b]) => e.stroke('pixel.block', 12, '#a22633', [[824, t + 4], [828, b - 4]]));
    });
    e.s.patch(tower, {effects: [{type: 'outline', colour: [24, 20, 37], opacity: 1, size: 1, side: 'outside', smooth: false}]});
    return e.done('sea', '4 像素');
};

const pixelBoat = async () => {
    const e = new Easel({pixel: true, width: 54, height: 48, k: 1 / 6});
    const art = e.layer('小船');
    e.fill('#ffffff', MAIN);
    e.fill('#ead4aa', JIB);
    e.fill('#a22633', HULL);
    e.fill('#3e2731', [[146, 14], [158, 14], [158, 206], [146, 206]]);
    e.fill('#fee761', FLAG);
    e.only(art, () => {
        e.stroke('pixel.block', 12, '#c0cbdc', [[166, 60], [166, 176]]);
        e.stroke('pixel.one', 6, '#e43b44', [[48, 204], [276, 204]]);
        e.stroke('pixel.one', 6, '#e4a672', [[138, 80], [138, 172]]);
        e.stroke('pixel.one', 6, '#3e2731', [[84, 240], [230, 240]]);
    });
    e.s.patch(art, {effects: [{type: 'outline', colour: [24, 20, 37], opacity: 1, size: 1, side: 'outside', smooth: false}]});
    return e.done('boat', '4 像素');
};

window.paintSeas = [pixelBoat, pixelSea, inkBoat, inkSea, washBoat, oilBoat, washSea, oilSea];
