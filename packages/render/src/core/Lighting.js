import {Table} from './Table';
import {CAST_WIDTH, standing, fromLamp, fromSun, oneFigure, writeCast} from './silhouette';
import {WALL_WIDTH, lampWalls, outOfWalls, sunWalls, writeWalls} from './walls';

/** 灯一行 24 个数，世界坐标。
 *   0  x  y  半径  高度
 *   4  r  g  b（已乘强度）  衰减
 *   8  朝向 x  y  外锥角余弦  内锥角余弦（太阳：后两个是垂直方向上的起点和跨度）
 *  12  种类（0 点 1 聚光 2 太阳）  光晕  墙影的方向名单在哪一行（加一，0 没有）  光源大小
 *  16  物体影子在投影表里的起始行  几个  收到几成（灯组）  看得见的灯比照亮的地方高多少（斜俯视）
 *  20  算墙影时灯在哪 x  y  太阳半径的张角  0
 */
export const LIGHT_WIDTH = 24;
/**
 * 角色怎么受光，一行 12 个数：第 8 个是用灯图的哪一层（收哪些灯组），第 9 个是瓦片要不要按图案做浮雕，后 2 个空着。前 8 个：受光 浮雕（负的是法线贴图上下颠倒） 自发光 受灯光 / 斜面 高光 立着
 * 影子（0 逐像素 1 不受 2 整个角色一个值，不贴着表面的再加 4）。0 号是默认。
 */
export const SURFACE_WIDTH = 12;
const MAX_LIGHTS = 768;
const MAX_SHADOWS = 64;
const SHADOW_MODES = {pixel: 0, none: 1, sprite: 2, whole: 2, center: 2};
const FAR = 1e6;

const number = (value, otherwise) => (Number.isFinite(Number(value)) ? Number(value) : otherwise);
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

export const DEFAULT_SCENE = Object.freeze({
    ambient: [1, 1, 1], sky: [0, 0, 0], exposure: 1, bloom: 0.6, bloomThreshold: 1, bloomKnee: 0.4,
    haze: 0, hazeTint: [1, 1, 1], vignette: 0, vignetteTint: [0, 0, 0], saturation: 1, contrast: 1,
    warmth: 0, tonemap: 'keep', relief: 1, bevel: 5, specular: 0.35, resolution: 0.5, view: 'side'
});

/** 一个世界的光：灯、挡光的多边形、各角色怎么受光、整个画面的调子。 */
export class Lighting {
    constructor () {
        this.enabled = false;
        this.scene = {...DEFAULT_SCENE};
        this.lights = new Table('f32', LIGHT_WIDTH);
        this.surfaces = new Table('f32', SURFACE_WIDTH);
        this.shadows = new Table('f32', WALL_WIDTH);
        this.casts = new Table('f32', CAST_WIDTH);
        this.count = 0;
        // 每层灯图画哪几行 [{first, count, custom: [{row, effect}]}]。0 号是没分组的灯，每一层都有它们
        this.batches = [{first: 0, count: 0, custom: []}];
        this.sun = {color: [0, 0, 0], direction: [0, 0, 1], masked: false, casts: false};
        this.sources = []; // 原样的灯，斜着看的画面自己算
        this.version = 0;
        this.setSurface(0, {});
    }

    setSurface (row, {receive = 1, relief = 1, emission = 0, local = 1, bevel = -1, specular = -1, upright = false, shadow = 'pixel', surface = 'auto', back = true, flipY = false}) {
        const flat = surface === 'flat';
        this.surfaces.grow(row + 1);
        this.surfaces.data.set([
            clamp(receive, 0, 1), flat ? 0 : clamp(relief, 0, 4) * (flipY ? -1 : 1), clamp(emission, 0, 16), clamp(local, 0, 1),
            flat || surface === 'normal' ? 0 : bevel, specular, upright ? 1 : 0, (SHADOW_MODES[shadow] || 0) + (back ? 0 : 4),
            0, surface === 'bevel' ? 1 : 0, 0, 0
        ], row * SURFACE_WIDTH);
        this.surfaces.touch(row);
        this.version++;
    }

    /** 这一行用第几层灯图。 */
    setLayer (row, layer) {
        const at = row * SURFACE_WIDTH + 8;
        if (this.surfaces.data[at] === layer) return;
        this.surfaces.data[at] = layer;
        this.surfaces.touch(row);
    }

    /**
     * 排好这一帧的灯和影子。
     * @param {Array<object>} lights 灯，字段见 fx/lighting。
     * @param {Array<object>} occluders 挡光的多边形 {owner, points, kind: 'wall' | 'object', z0, z1, outline}。
     * @param {Array<number>} view 画面盖住的范围 [左, 下, 右, 上]，外面的灯不算。
     * @param {Array<Map<string, number>>} receivers 灯图从第 1 层起，每层收哪些灯组、各收百分之几。
     */
    update (lights, occluders, view, receivers = []) {
        const shapes = occluders.map(shape => this._measure(shape));
        const oblique = this.scene.view === 'oblique';
        const sun = {color: [0, 0, 0], direction: [0, 0, 0], masked: false, casts: false};
        this.sources = lights;
        const walls = shapes.filter(shape => shape.wall);
        const solids = shapes.filter(shape => shape.solid);
        oneFigure(solids);
        let wallRow = writeWalls(this.shadows, walls);
        const longest = Math.hypot(view[2] - view[0], view[3] - view[1]) * 1.5;
        let shadows = 0;
        let row = 0;
        this.count = 0;
        const lamps = []; // [这一行的数, 灯]
        for (const light of lights) {
            const intensity = light && light.on !== false ? Math.max(0, number(light.intensity, 1)) : 0;
            if (intensity === 0 || lamps.length >= MAX_LIGHTS) continue;
            const color = (light.color || [1, 1, 1]).map(c => number(c, 0) * intensity);
            const cast = light.shadows !== false && shapes.length > 0;
            const heading = number(light.direction, light.type === 'sun' ? -45 : 90) * Math.PI / 180;
            const dx = Math.sin(heading);
            const dy = Math.cos(heading);
            if (light.type === 'sun') {
                const height = clamp(number(light.elevation, 45), 0, 90) * Math.PI / 180;
                const weight = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
                color.forEach((c, k) => { sun.color[k] += c; });
                [dx * Math.cos(height), dy * Math.cos(height), Math.sin(height)].forEach((d, k) => { sun.direction[k] += d * weight; });
                sun.casts = sun.casts || light.shadows !== false;
                if (!cast || sun.masked || shadows >= MAX_SHADOWS) continue;
                sun.masked = true;
                const across = [-dy, dx];
                const spans = [[view[0], view[1]], [view[2], view[1]], [view[0], view[3]], [view[2], view[3]]]
                    .map(([x, y]) => x * across[0] + y * across[1]);
                const start = Math.min(...spans);
                const span = Math.max(...spans) - start;
                // 从上面看，墙也只有它自己那么高，影子和物体的一样算
                const tall = this.scene.view === 'side' ? walls : [];
                const size = clamp(number(light.softness, 2), 0.2, 30) * Math.PI / 180;
                const next = sunWalls(this.shadows, wallRow, tall, dx, dy, start, span, size, longest);
                const list = next > wallRow ? wallRow + 1 : 0;
                wallRow = next;
                const first = row;
                let count = 0;
                for (const {solid, owner} of solids) {
                    if (owner !== undefined && owner === light.owner) continue;
                    const thrown = fromSun(solid, dx, dy, Math.max(height, 0.09), size, longest);
                    const next = thrown ? writeCast(this.casts, row, thrown, view) : row;
                    if (next > row) count++;
                    row = next;
                }
                lamps.push([[0, 0, FAR, 1, 0, 0, 0, 0, dx, dy, start, span, 2, 0, list, 0, first, count, 1, 0, 0, 0, size, 0], {}]);
                shadows++;
                continue;
            }
            const height = Math.max(1, number(light.height, 80));
            const x = number(light.x, 0);
            const y = number(light.y, 0) - (oblique ? height : 0); // 斜俯视：灯照的是它正下方的地面
            const radius = Math.max(1, number(light.radius, 160));
            if (x + radius < view[0] || x - radius > view[2] || y + radius + height < view[1] || y - radius > view[3]) continue;
            const near = cast && shadows < MAX_SHADOWS ? walls.filter(s => !(s.owner === light.owner && s.owner !== undefined) &&
                s.left < x + radius && s.right > x - radius && s.bottom < y + radius && s.top > y - radius && s.height >= height * 0.95) : [];
            const size = Math.max(0.5, number(light.sourceRadius, 10));
            const from = near.length > 0 ? outOfWalls(near, x, y, radius / 2) : null;
            // 出不来的（整个埋在墙里）：不算埋着它的那几面
            const around = from ? near : near.filter(s => !holds(s, x, y));
            const [sx, sy] = from || [x, y];
            const nextWall = lampWalls(this.shadows, wallRow, around, sx, sy, radius, size);
            const list = nextWall > wallRow ? wallRow + 1 : 0;
            wallRow = nextWall;
            const first = row;
            let count = 0;
            const lit = [Math.max(view[0], x - radius), Math.max(view[1], y - radius), Math.min(view[2], x + radius), Math.min(view[3], y + radius)];
            for (const s of cast ? solids : []) {
                if (s.owner === light.owner && s.owner !== undefined) continue;
                if (s.left > x + radius * 2 || s.right < x - radius * 2 || s.bottom > y + radius * 2 || s.top < y - radius * 2) continue;
                if (s.wall && s.height >= height * 0.95) continue;
                const thrown = fromLamp(s.solid, x, y, height, size);
                const next = thrown ? writeCast(this.casts, row, thrown, lit) : row;
                if (next > row) count++;
                row = next;
            }
            const outer = clamp(number(light.angle, 60), 1, 179) / 2;
            const inner = Math.max(0, outer - clamp(number(light.softness, 8), 0, outer));
            lamps.push([[
                x, y, radius, height, ...color, clamp(number(light.falloff, 2), 0, 16),
                dx, dy, Math.cos(outer * Math.PI / 180), Math.cos(inner * Math.PI / 180) + 1e-4,
                light.type === 'spot' ? 1 : 0, clamp(number(light.halo, 0), 0, 8),
                list, size, first, count, 1, oblique ? height : 0, sx, sy, 0, 0
            ], light]);
            if (list > 0) shadows++;
        }
        this.batches = [this._batch(lamps.filter(([, light]) => !light.group), () => 100)];
        // 光晕是全屏的，分组的灯不能把它叠到别的组上
        const grouped = lamps.filter(([, light]) => light.group).map(([values, light]) => [values.map((n, k) => (k === 13 ? 0 : n)), light]);
        for (const weights of receivers) this.batches.push(this._batch(grouped, light => weights.get(light.group) || 0));
        const length = Math.hypot(...sun.direction);
        sun.direction = length > 0 ? sun.direction.map(d => d / length) : [0, 0, 1];
        this.sun = sun;
        this.version++;
    }

    /** 把一批灯写进表里，形状由作者写的排在后面单独画。gain 是收到百分之几。 */
    _batch (lamps, gain) {
        const first = this.count;
        const custom = [];
        const own = ([, light]) => Boolean(light.effect);
        for (const [values, light] of [...lamps.filter(lamp => !own(lamp)), ...lamps.filter(own)]) {
            const share = gain(light) / 100;
            if (share <= 0) continue;
            if (light.effect) custom.push({row: this.count, effect: light.effect});
            this._write(values.map((n, k) => (k === 18 ? share : n)));
        }
        return {first, count: this.count - first, custom};
    }

    _write (values) {
        this.lights.grow(this.count + 1);
        this.lights.data.set(values, this.count * LIGHT_WIDTH);
        this.lights.touch(this.count++);
    }

    _measure (shape) {
        const {points} = shape;
        const box = {left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity};
        for (let i = 0; i < points.length; i += 2) {
            box.left = Math.min(box.left, points[i]);
            box.right = Math.max(box.right, points[i]);
            box.bottom = Math.min(box.bottom, points[i + 1]);
            box.top = Math.max(box.top, points[i + 1]);
        }
        const wall = shape.kind !== 'object';
        const top = wall && this.scene.view === 'side' ? Infinity : number(shape.z1, wall ? Infinity : 0);
        const side = this.scene.view === 'side';
        // 俯视的墙有高度，对比它矮的墙、对太阳，它就是一个从地面立起来的物体
        const solid = wall && side ? null : standing(wall ? {...shape, z1: Math.min(top, 1e4), upright: false} : shape, this.scene.view);
        return {...box, owner: shape.owner, points, outline: Array.isArray(shape.outline) ? shape.outline : null, wall, height: top, solid};
    }
}

const holds = ({points}, x, y) => {
    let within = false;
    for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
        if ((points[i + 1] > y) !== (points[j + 1] > y) &&
            x < (points[j] - points[i]) * (y - points[i + 1]) / (points[j + 1] - points[i + 1]) + points[i]) within = !within;
    }
    return within;
};
