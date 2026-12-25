// 新引擎画液体：点先揉成一张浓度图（见 render 的 stage/Field.js），再按「够浓的地方是水」画出液面。
// 「圆点」模式直接画圆。
import {getImageResources} from '@gandi-engine/fx-core/src/image-resources.js';

const PARAMS = {
    color: 'vec4', smoothness: 'float', scale: 'float', unit: 'float', corner: 'vec2', across: 'vec2', down: 'vec2',
    hasPicture: 'float', glow: 'float', picture: 'sampler2D'
};
const SHELL = `
// 网格贴的就是浓度图
float fieldAt (vec2 p) { return sampleSource(clamp(p, 0., 1.)).a; }
vec4 shade (Surface s) {
    vec2 world = p_corner + p_across * s.uv.x + p_down * s.uv.y;
    // 往上探水面在多远：越深颜色越暗、越不透；紧贴水面亮一条
    // 每一层按场的值连续地算，不是「到了没到」：不然一层一层的色带看得清清楚楚
    float rows = 0.;
    float still = 1.;
    for (int i=1; i<=14; i++) {
        still *= smoothstep(.55, .85, fieldAt(s.uv - vec2(0., p_unit*float(i))));
        rows += still;
    }
    float deep = smoothstep(0., 14., rows);
    float edge = 1. - smoothstep(0., 1.6, rows);
    vec4 tex = p_hasPicture > .5 ? texture(p_picture, fract(vec2(world.x, -world.y)/p_scale)) : vec4(1.);
    float alpha = smoothstep(.7-p_smoothness, .7+p_smoothness, fieldAt(s.uv)) * p_color.a * tex.a;
    vec3 rgb = p_color.rgb * tex.rgb * mix(1., .55, deep) + vec3(.35, .45, .5)*edge;
    alpha = min(1., alpha*mix(1., 1.25, deep));
    return vec4(rgb*(lightHere() + p_glow)*alpha, alpha);
}`;
const rgb = value => [1, 3, 5].map(i => parseInt(value.slice(i, i + 2), 16) / 255);

export class LiquidSurface {
    constructor(controller) {
        this.controller = controller;
        this.renderer = controller.runtime.renderer;
        this.images = getImageResources(controller.runtime);
        this.entries = new Map();
        this.error = '';
        this.uploads = 0;
        this.off = this.renderer?.beforeDraw?.(() => this.sync()); // 命令行里没有渲染器
    }
    sync() {
        if (this.controller.disposed) return;
        const expected = new Set();
        for (const world of this.controller.worlds.values())
            for (const group of world._points?.groups.values() || []) {
                if (group.external || group.structure) continue;
                const key = JSON.stringify([world.id, group.id]);
                expected.add(key);
                let e = this.entries.get(key);
                if (e && e.world !== world) {
                    this.remove(key);
                    e = null;
                }
                if (!e) {
                    e = {
                        key, world, group: group.id, drawableID: this.renderer.createDrawable('sprite'),
                        cloud: null, data: new Float32Array(0), count: 0
                    };
                    this.entries.set(key, e);
                }
                this.syncImage(e, group.config.appearance.texture);
                const on = group.config.enabled && group.nativeCount > 0 && this.controller.state.enabled;
                this.renderer.updateDrawableVisible(e.drawableID, on);
                if (on) this.draw(e, group);
            }
        for (const key of [...this.entries.keys()]) if (!expected.has(key)) this.remove(key);
    }
    syncImage(e, source) {
        if (source === e.source) return;
        this.images.release(e.image);
        e.source = source;
        e.image = null;
        if (!source) return;
        try {
            e.image = this.images.acquire(source);
        } catch (error) {
            e.error = error.message;
        }
    }
    draw(e, group) {
        const {renderer} = this,
            a = group.config.appearance,
            {lighting} = group.config,
            screen = e.world.config.space === 'screen',
            surface = a.mode === 'surface',
            mode = `${surface}|${screen}`;
        if (e.mode !== mode) {
            this.undress(e);
            e.mode = mode;
            if (surface) {
                e.field = renderer.createField();
                e.cloud = e.field.cloud;
                e.mesh = renderer.createMesh();
                e.effect = renderer.createEffect(SHELL, PARAMS);
            } else e.cloud = renderer.createCloud();
            renderer.pinDrawable(e.drawableID, screen);
        }
        this.fill(e, group, surface ? [1, 1, 1, 1] : [...rgb(a.color), a.alpha]);
        const picture = e.image?.ready ? [renderer.imageOf(e.image.skinId), e.image.width, e.image.height] : null;
        if (!surface) {
            const look = JSON.stringify([lighting.receive, picture]);
            if (e.look === look) return;
            e.look = look;
            const lit = renderer.lighting?.active && lighting.receive ? 1 : 0;
            renderer.dressDrawable(e.drawableID, [{
                cloud: e.cloud, image: picture ? picture[0] : 0, blend: 'alpha',
                look: renderer.cloudLook(e.drawableID, {shape: 1, image: picture ? picture[0] : 0, receive: lit})
            }]);
            return;
        }
        const density = e.field.update(a.resolution, screen),
            [topLeft, topRight, bottomLeft, bottomRight] = e.field.corners(),
            corners = [topLeft, topRight, bottomLeft, bottomRight],
            [, height] = renderer.getNativeSize(),
            place = corners.join();
        if (e.density !== density) {
            e.density = density;
            renderer.dressDrawable(e.drawableID, [{mesh: e.mesh, image: density, material: e.effect.material}], {free: true});
        }
        if (e.place !== place) {
            e.place = place;
            e.mesh.reserve(4);
            e.mesh.begin();
            corners.forEach(([x, y], i) => e.mesh.vertex(x, y, i & 1, i >> 1, 0xffffffff));
            e.mesh.end();
        }
        e.effect.set({
            color: [...rgb(a.color), a.alpha], smoothness: a.smoothness, scale: a.textureScale, corner: topLeft,
            across: [topRight[0] - topLeft[0], topRight[1] - topLeft[1]], down: [bottomLeft[0] - topLeft[0], bottomLeft[1] - topLeft[1]],
            unit: 4 / Math.max(1, Math.hypot(bottomLeft[0] - topLeft[0], bottomLeft[1] - topLeft[1]) || height),
            hasPicture: picture ? 1 : 0, glow: lighting.glow || 0, picture
        });
        if (e.field.fresh !== e.cloud.version) {
            e.field.fresh = e.cloud.version;
            e.mesh.version++;
        }
    }
    fill(e, group, color) {
        const system = e.world.points,
            {pool} = system,
            {radius} = group.config.appearance,
            key = [system.positionRevision, radius, color, e.mode].join();
        if (e.revision === key) return;
        e.revision = key;
        if (e.data.length < group.nativeCount * 16) e.data = new Float32Array(Math.max(group.nativeCount * 16, e.data.length * 2));
        let count = 0;
        for (let n = 0; n < pool.count; n++) {
            const i = pool.alive[n];
            if (pool.group[i] !== group.index || pool.owner[i]) continue;
            const at = count++ * 16;
            e.data[at] = pool.x[i];
            e.data[at + 1] = pool.y[i];
            e.data[at + 2] = e.data[at + 3] = radius * 2;
            e.data.set(color, at + 8);
        }
        e.count = count;
        e.cloud.set(e.data, count);
        this.uploads++;
    }
    undress(e) {
        this.renderer.dressDrawable(e.drawableID, null);
        if (e.field) e.field.dispose();
        e.field = e.effect = e.mesh = null;
        e.density = 0;
        e.look = e.place = e.revision = '';
    }
    remove(key) {
        const e = this.entries.get(key);
        if (!e) return;
        this.undress(e);
        this.images.release(e.image);
        this.renderer.destroyDrawable(e.drawableID, 'sprite');
        this.entries.delete(key);
    }
    inspect() {
        return {
            available: true, error: '', drawCalls: this.entries.size, uploads: this.uploads, surfacePasses: 0,
            groups: [...this.entries.values()].map(e => ({id: e.key, count: e.count, error: e.error || e.image?.error || '', textureBytes: 0}))
        };
    }
    dispose() {
        this.off?.();
        for (const key of [...this.entries.keys()]) this.remove(key);
    }
}
