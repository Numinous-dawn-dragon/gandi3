// 新引擎画水面：一张盖住水体的矩形网格，配一份写好的效果（见 render 的 core/effect.js）。
// 效果是 GLSL 写的，WebGPU、WebGL 2 都用它。作者可以补一个 vec4 water(Water w) 接管颜色。
import {getImageResources} from '@gandi-engine/fx-core/src/image-resources.js';
import {
    lintUserShader,
    quarantineShader,
    shaderFileChanged,
    shaderProblemText,
    shaderQuarantined
} from '@gandi-engine/fx-core/src/shader-check.js';
import {WATER_CELL, WATER_COLUMNS} from './water.js';

const ENTRY = 'vec4 water(Water w)';
const CIRCLE = 1;
const RIPPLE_RANGE = 40; // 和 water.js 的 SPLASH_LIMIT 一致：涟漪存进 8 位的图时按它归一
const SPEED_RANGE = 80;

const PARAMS = {
    time: 'float', world: 'vec4', color: 'vec3', deep: 'vec3', params: 'vec4', scroll: 'vec2', level: 'float', wave: 'float',
    waveSpeed: 'float', alpha: 'float', reach: 'float', refraction: 'float', caustics: 'float', rays: 'float', reflection: 'float',
    pixel: 'float', steps: 'float', scale: 'float', strength: 'float', sun: 'vec3', flowing: 'float', flowRect: 'vec4', cell: 'float',
    hasPicture: 'float', hasCaustic: 'float', ripples: 'sampler2D', flow: 'sampler2D', picture: 'sampler2D', causticMap: 'sampler2D'
};

/** p_world 是矩形 [左, 下, 右, 上]。uv 左上是 (0, 0)。 */
const SHELL = `
struct Water { vec2 position; vec2 screen; float depth; float fade; vec3 behind; vec3 light; vec4 result; float ripple; };
vec2 uvAt (vec2 p) { return vec2(p.x - p_world.x, p_world.w - p.y) / (p_world.zw - p_world.xy); }
vec3 scene (vec2 p) { return behindAt(uvAt(p)).rgb; }
vec4 picture (vec2 p) { return texture(p_picture, fract(vec2(p.x, -p.y) / p_scale)); }
float param (int i) { return p_params[clamp(i, 0, 3)]; }
float swell (float x) {
    float t = p_time * p_waveSpeed;
    return p_wave * (.5*sin(x*.021+t*1.1) + .3*sin(x*.047-t*1.7+1.3) + .2*sin(x*.093+t*2.3+4.1));
}
vec2 rippleAt (float x) {
    float column = x / ${WATER_CELL.toFixed(1)} - .5;
    float i = floor(column);
    vec4 a = texture(p_ripples, vec2((mod(i, ${WATER_COLUMNS}.) + .5) / ${WATER_COLUMNS}., .5));
    vec4 b = texture(p_ripples, vec2((mod(i + 1., ${WATER_COLUMNS}.) + .5) / ${WATER_COLUMNS}., .5));
    vec4 c = mix(a, b, column - i) * 255.;
    return (vec2(c.r * 256. + c.g, c.b * 256.) / 65535. * 2. - 1.) * vec2(${RIPPLE_RANGE}., ${SPEED_RANGE}.);
}
float caustic (vec2 p) {
    float t = p_time * .9;
    vec2 q = p + .7 * vec2(sin(p.y*1.7+t), cos(p.x*1.3-t*.8));
    float n = abs(sin(q.x*2.1+t*.6) + sin(q.y*2.3-t*.5) + sin((q.x+q.y)*1.4+t*.4)) / 3.;
    return pow(max(1.-n, 0.), 10.);
}
float stepped (float v) { return p_steps > .5 ? floor(v*p_steps+.5)/p_steps : v; }
/*USER*/
vec4 shade (Surface s) {
    vec2 world = vec2(mix(p_world.x, p_world.z, s.uv.x), mix(p_world.w, p_world.y, s.uv.y));
    vec2 at = world;
    bool pixelated = p_pixel > .5;
    if (pixelated) at = (floor(at/p_pixel)+.5) * p_pixel;
    float x = at.x;
    float d = 0.;
    float cover = 0.;
    float foamNow = 0.;
    float rippleHere = 0.;
    float edge = pixelated ? p_pixel : max(fwidth(world.y), .001);
    if (p_flowing > .5) {
        // 流动的水：水量场取 0.5 的等值线就是水的轮廓，线性插值让它不是一格一格的方块
        vec4 f = texture(p_flow, vec2(at.x - p_flowRect.x, p_flowRect.y - at.y) / p_flowRect.zw);
        d = max((f.g * 255. + f.b) - .5, 0.) * p_cell;
        cover = pixelated ? step(.5, f.r * 2.) : smoothstep(.42, .52, f.r * 2.);
    } else {
        vec2 ripple = rippleAt(x);
        rippleHere = ripple.x;
        d = p_level + swell(x) + ripple.x - at.y;
        cover = pixelated ? step(0., d) : clamp(d/edge+.5, 0., 1.);
        foamNow = smoothstep(14., 70., abs(ripple.y));
    }
    float top = at.y + d;
    vec4 behind = behindAt(s.uv);
    float settle = min(max(d, 0.)/24., 1.);
    vec2 wobble = vec2(sin(at.y*.07+p_time*1.6+x*.013) + .5*sin(at.y*.19-p_time*2.3+x*.031),
        .6*sin(x*.05+p_time*1.3+at.y*.021)) * p_refraction * settle;
    vec2 seen = at + wobble;
    seen.y = min(seen.y, top - 1.);
    vec3 under = scene(seen);
    float depth = stepped(1. - exp(-max(d, 0.)/p_reach));
    // 水自己的颜色不该亮过原色：白天光加起来大于 1，乘上去整片泛白；灯的光晕已经在背景里了
    vec3 light = lightHere();
    light = light / max(1., max(light.r, max(light.g, light.b)));
    vec3 deeper = light * mix(1., .45, depth);
    float thick = p_alpha + (1.-p_alpha) * pow(depth, 1.5) * .95;
    vec3 tint = mix(p_color, p_deep, depth);
    if (p_hasPicture > .5) {
        vec4 t = picture(at + wobble*.5 - p_scroll*p_time);
        tint = mix(tint, t.rgb, t.a*p_strength);
    }
    vec3 c = mix(under, tint*deeper, thick);
    float nearTop = exp(-max(d, 0.)/(p_reach*.55));
    if (p_caustics > 0.) {
        float a = 0.;
        if (p_hasCaustic > .5) {
            vec4 lace = texture(p_causticMap, fract(vec2(at.x, -at.y)/p_scale + vec2(sin(p_time*.4), p_time*.08)*.1));
            a = dot(lace.rgb, vec3(.33)) * lace.a;
        } else a = caustic(vec2(at.x*.055, at.y*.055+p_time*.05));
        if (pixelated) a = step(.45, a);
        c += light * vec3(.75, .95, 1.) * a * p_caustics * nearTop * .3;
    }
    if (p_rays > 0.) {
        // 光柱顺着日月的方向斜着往下
        float slant = x + d * clamp(p_sun.x/max(p_sun.z, .25), -1.5, 1.5) * .6;
        float beam = .5 + .5*sin(slant*.031+p_time*.21)*sin(slant*.073-p_time*.13);
        c += light * vec3(.7, .9, 1.) * stepped(pow(beam, 3.)) * p_rays * nearTop * .16;
    }
    if (p_reflection > 0.) {
        vec2 up = vec2(x+wobble.x*.6, top+d*.8+1.5);
        c = mix(c, scene(up), p_reflection * exp(-max(d, 0.)/18.));
    }
    float line = pixelated ? step(d, p_pixel) : exp(-pow(max(d, 0.)/2.2, 2.));
    float foam = foamNow * exp(-max(d, 0.)/7.);
    c += light * (vec3(.65, .85, 1.)*line*.5 + vec3(1.)*foam*.5);
    /*MINE*/
    // 换掉后面的画面，不是叠上去：水后面透出来的已经算在 c 里了
    return vec4(c * cover, cover);
}`;
const MINE = `Water w = Water(at, s.screenUV, max(d, 0.), depth, under, light, vec4(c, 1.), rippleHere);
    vec4 mine = water(w);
    c = mix(under, mine.rgb, clamp(mine.a, 0., 1.));`;

const rgb = value => [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255);
const makeCanvas = (width, height) => {
    const canvas = new OffscreenCanvas(width, height);
    return {canvas, context: canvas.getContext('2d'), pixels: new ImageData(width, height)};
};

export class WaterSurface {
    constructor(controller) {
        this.controller = controller;
        this.waters = controller.waters;
        this.renderer = controller.runtime.renderer;
        this.images = getImageResources(controller.runtime);
        this.entries = new Map();
        this.error = '';
        this.off = this.renderer?.beforeDraw?.(() => this.sync()); // 命令行里没有渲染器
    }
    sync() {
        const {runtime} = this.controller;
        for (const water of this.waters.bodies.values()) {
            const id = water.target.drawableID;
            if (!Number.isInteger(id) || !this.renderer._allDrawables[id]) continue;
            // 写的是代码文件：编辑器里改完存盘，水马上跟着变
            if (water.shaderFile) {
                const code = shaderFileChanged(runtime, water.shaderFile, water);
                if (code !== null) {
                    water.code = code;
                    water.shaderError = '';
                }
            }
            let e = this.entries.get(water);
            if (e && e.drawableID !== id) {
                this.remove(water);
                e = null;
            }
            if (!e) {
                e = {
                    water, drawableID: id, mesh: this.renderer.createMesh(), drops: this.renderer.createCloud(),
                    dropData: new Float32Array(16 * 64), images: {}, code: null
                };
                this.entries.set(water, e);
            }
            this.syncImages(e);
            this.draw(e);
        }
        for (const water of [...this.entries.keys()]) if (this.waters.bodies.get(water.target.id) !== water) this.remove(water);
    }
    syncImages(e) {
        for (const slot of ['surface', 'caustics']) {
            const source = e.water.textures[slot] || '',
                had = e.images[slot];
            if ((had?.source || '') === source) continue;
            if (had) this.images.release(had.resource);
            delete e.images[slot];
            if (!source) continue;
            try {
                e.images[slot] = {source, resource: this.images.acquire(source, e.water.target)};
            } catch (error) {
                e.water.error = error.message;
                this.controller.error(error);
            }
        }
    }
    /** 作者的代码写得不对、上次把显卡搞出过问题，就退回默认样子，原因记在 water.shaderError。 */
    effectFor(e) {
        const {water} = e,
            code = water.code || '';
        if (e.code === code && e.effect) {
            if (code && e.effect.error) this.reject(e, e.effect.error);
            return e.effect;
        }
        e.code = code;
        let problem = '';
        if (code) {
            const lint = lintUserShader(code, /\bvec4\s+water\s*\(\s*Water\s+\w+\s*\)/, ENTRY);
            if (shaderQuarantined(code)) problem = '上次用这段着色器时显卡出了问题，已停用';
            else if (lint) problem = shaderProblemText([lint]);
            else {
                e.effect = this.renderer.createEffect(SHELL.replace('/*MINE*/', MINE), PARAMS, code);
                problem = e.effect.problem();
            }
        }
        if (!code || problem) e.effect = this.renderer.createEffect(SHELL, PARAMS);
        water.shaderError = problem;
        if (problem) this.controller.error(Error('水面着色器：' + problem));
        return e.effect;
    }
    reject(e, message) {
        const {water} = e;
        quarantineShader(water.code);
        water.shaderError = message;
        this.controller.error(Error('水面着色器：' + message));
        e.effect = this.renderer.createEffect(SHELL, PARAMS);
    }
    /** 涟漪：高度 16 位放在 r、g，速度 8 位放在 b。 */
    ripples(e) {
        const {water} = e;
        if (e.rippleFrame === water.frame) return e.rippleImage;
        const paper = (e.rippleCanvas ||= makeCanvas(WATER_COLUMNS, 1)),
            {data} = paper.pixels,
            pack = (value, range) => Math.max(0, Math.min(65535, Math.round((value / range / 2 + 0.5) * 65535)));
        for (let i = 0; i < WATER_COLUMNS; i++) {
            const height = pack(water.height[i], RIPPLE_RANGE);
            data[i * 4] = height >> 8;
            data[i * 4 + 1] = height & 255;
            data[i * 4 + 2] = pack(water.velocity[i], SPEED_RANGE) >> 8;
            data[i * 4 + 3] = 255;
        }
        e.rippleImage = this.upload(e.rippleImage, paper);
        e.rippleFrame = water.frame;
        return e.rippleImage;
    }
    /** 流动的水：水量放在 r（减半存，超过 1 格也装得下），深度整数部分放在 g、小数放在 b。 */
    flow(e) {
        const {grid} = e.water;
        if (!grid) return 0;
        const size = `${grid.cols},${grid.rows}`;
        if (e.flowSize !== size) {
            e.flowSize = size;
            e.flowCanvas = makeCanvas(grid.cols, grid.rows);
            e.flowData = new Float32Array(grid.cols * grid.rows * 2);
            e.flowFrame = -1;
        }
        if (e.flowFrame === grid.frame) return e.flowImage;
        grid.pack(e.flowData);
        const {data} = e.flowCanvas.pixels;
        for (let i = 0; i < grid.cols * grid.rows; i++) {
            const depth = Math.max(0, Math.min(255, e.flowData[i * 2 + 1]));
            data[i * 4] = Math.max(0, Math.min(255, e.flowData[i * 2] * 127.5));
            data[i * 4 + 1] = Math.floor(depth);
            data[i * 4 + 2] = (depth - Math.floor(depth)) * 255;
            data[i * 4 + 3] = 255;
        }
        e.flowImage = this.upload(e.flowImage, e.flowCanvas);
        e.flowFrame = grid.frame;
        return e.flowImage;
    }
    /** 小图放进图集，效果里按图片编号取。 */
    upload(image, {canvas, context, pixels}) {
        const {width, height} = canvas,
            {images} = this.renderer,
            info = {width, height, centerX: 0, centerY: 0};
        context.putImageData(pixels, 0, 0);
        if (!image) return images.create(canvas, info);
        images.update(image, canvas, info);
        return image;
    }
    draw(e) {
        const {water, mesh} = e,
            {renderer, waters} = this,
            c = water.config,
            {grid} = water,
            level = waters.level(water),
            left = grid ? grid.left : waters.left(water),
            right = grid ? grid.left + grid.cols * grid.cell : waters.right(water),
            top = grid ? grid.top : level + c.wave + 42,
            bottom = grid ? grid.top - grid.rows * grid.cell : waters.bottom(water),
            rect = [left, bottom, right, top].join();
        if (e.rect !== rect) {
            e.rect = rect;
            mesh.reserve(4);
            mesh.begin();
            for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]])
                mesh.vertex(left + (right - left) * u, top + (bottom - top) * v, u, v, 0xffffffff);
            mesh.end();
        }
        const effect = this.effectFor(e),
            picture = slot => {
                const resource = e.images[slot]?.resource;
                return resource?.ready ? [renderer.imageOf(resource.skinId), resource.width, resource.height] : null;
            },
            surface = picture('surface'),
            caustics = picture('caustics'),
            flow = this.flow(e),
            time = waters.time();
        effect.set({
            time, world: [left, bottom, right, top], color: rgb(c.color), deep: rgb(c.deepColor), params: water.params,
            scroll: [c.textureScrollX, c.textureScrollY], level, wave: c.wave, waveSpeed: c.waveSpeed, alpha: c.alpha,
            reach: 40 + 6 * c.clarity, refraction: c.refraction, caustics: c.caustics / 100, rays: c.rays / 100,
            reflection: c.reflection / 100, pixel: c.pixelSize, steps: c.colorSteps, scale: c.textureScale,
            strength: c.textureStrength / 100, sun: renderer.sunlight?.direction || [0, 0, 1], flowing: grid ? 1 : 0,
            flowRect: grid ? [left, top, right - left, top - bottom] : [0, 0, 1, 1], cell: grid?.cell || 1,
            hasPicture: surface ? 1 : 0, hasCaustic: caustics ? 1 : 0, ripples: [this.ripples(e), WATER_COLUMNS, 1],
            flow: grid ? [flow, grid.cols, grid.rows] : null, picture: surface, causticMap: caustics
        });
        const drops = this.droplets(e);
        if (e.dressed !== effect || e.dropped !== drops) {
            const image = (e.white ||= this.white());
            const parts = [{mesh, image, material: effect.material}];
            if (drops) parts.push({cloud: e.drops, look: drops, image: 0, blend: 'alpha'});
            renderer.dressDrawable(e.drawableID, parts, {free: true});
            e.dressed = effect;
            e.dropped = drops;
        }
        // 水一直在动，参数每帧都不同：只要画就重画这一块
        const moving = [time, water.frame, grid?.frame, c, water.droplets.length].join();
        if (e.moving !== moving) {
            e.moving = moving;
            mesh.version++;
        }
    }
    white() {
        const paper = makeCanvas(1, 1);
        paper.pixels.data.fill(255);
        return this.upload(0, paper);
    }
    /** 水花。没有就返回 null。 */
    droplets(e) {
        const list = e.water.droplets,
            c = e.water.config;
        if (!list.length) {
            if (e.drops.count) e.drops.set(e.dropData, 0);
            return null;
        }
        if (e.dropData.length < list.length * 16) e.dropData = new Float32Array(list.length * 32);
        const [r, g, b] = rgb(c.color).map(v => 0.45 + v * 0.55),
            snap = v => (c.pixelSize > 0 ? (Math.floor(v / c.pixelSize) + 0.5) * c.pixelSize : v);
        list.forEach((d, i) => {
            const size = c.pixelSize > 0 ? c.pixelSize : d.size * 2;
            e.dropData.set([snap(d.x), snap(d.y), size, size, 0, 0, 0, 0, r, g, b, 1, 0, 0, 0, 0], i * 16);
        });
        e.drops.set(e.dropData, list.length);
        const shape = c.pixelSize > 0 ? 2 : CIRCLE;
        if (!e.dropLook || e.dropShape !== shape) {
            e.dropShape = shape;
            e.dropLook = this.renderer.cloudLook(e.drawableID, {shape, receive: 1});
        }
        return e.dropLook;
    }
    remove(water) {
        const e = this.entries.get(water);
        if (!e) return;
        this.entries.delete(water);
        if (this.renderer._allDrawables[e.drawableID]) this.renderer.dressDrawable(e.drawableID, null);
        for (const image of [e.rippleImage, e.flowImage, e.white]) if (image) this.renderer.images.destroy(image);
        for (const {resource} of Object.values(e.images)) this.images.release(resource);
        this.controller.requestDraw();
    }
    inspect() {
        return {available: true, error: '', drawCalls: this.entries.size};
    }
    dispose() {
        this.off?.();
        for (const water of [...this.entries.keys()]) this.remove(water);
    }
}
