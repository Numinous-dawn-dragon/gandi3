import {Lighting, DEFAULT_SCENE} from '../core/Lighting';
import {MATERIAL} from '../core/World';
import {Effect} from '../core/effect';
import {PAGE_SIZE} from '../core/Images';
import {makeCanvas} from './skins/Skin';

const MAX_RECEIVERS = 15;

/** 作者写 vec3 light(Light l)。Surface 的字段借来装灯的数据，和 lampFragment 里对应。 */
const LIGHT_PARAMS = {time: 'float', params: 'vec4'};
const LIGHT_SHELL = `
struct Light { vec2 offset; float distance; float angle; vec3 color; float falloff; float cone; vec3 result; };
float param (int i) { return p_params[clamp(i, 0, 3)]; }
/*USER*/
vec4 shade (Surface s) {
    Light l = Light(s.uv, s.seed, s.frame, s.color.rgb, s.color.a, s.tile, vec3(s.worldXY, s.layer));
    return vec4(light(l), 1.0);
}`;

/** 光照扩展、粒子、地图看到的光照接口：收集各处的灯和挡光体，每帧交给引擎。 */
export class StageLighting {
    constructor (stage) {
        this.stage = stage;
        this.core = new Lighting();
        this.supported = true;
        this.error = '';
        this.lights = [];
        this.extraLights = new Map();
        this.occluders = [];
        this.extraOccluders = new Map();
        this.rows = new Map(); // 受光方式 → {row, users, groups}，一样的共用，没人用了行号收回
        this.looks = new Map(); // drawable 编号 → 上面那一项的键
        this.given = new Map(); // drawable 编号 → 扩展给的受光方式
        this.spare = []; // 收回来的行号
        this.nextRow = 1;
        this.normals = new Map();
        this.stats = {lights: 0, drawn: 0, shadowed: 0, occluders: 0, edges: 0, frames: 0, ms: 0};
        this.stamp = '';
        this.shapes = new Map(); // 作者写的灯 → 效果
        this.time = 0;
        this.version = 0;
    }

    get enabled () {
        return this.core.enabled;
    }

    get active () {
        return this.core.enabled;
    }

    get view () {
        return this.core.scene.view;
    }

    setEnabled (on) {
        this.core.enabled = Boolean(on);
        this._changed();
    }

    setScene (patch) {
        this.core.scene = {...this.core.scene, ...patch};
        for (const key of Object.keys(DEFAULT_SCENE)) if (this.core.scene[key] === undefined) this.core.scene[key] = DEFAULT_SCENE[key];
        this._changed();
    }

    getScene () {
        return JSON.parse(JSON.stringify(this.core.scene));
    }

    setLights (lights) {
        this.lights = (lights || []).map(light => (light && light.shader ? {...light, effect: this._shape(light)} : light));
        this._changed();
    }

    setExtraLights (key, lights) {
        this._extra(this.extraLights, key, lights && lights.filter(light => light && light.type !== 'sun').slice(0, 256));
    }

    setOccluders (list) {
        this.occluders = list || [];
        this._changed();
    }

    setExtraOccluders (key, list) {
        this._extra(this.extraOccluders, key, list);
    }

    /** 一个角色怎么受光，null 回到默认。 */
    setDrawable (id, params) {
        if (!this.stage.drawables[id]) return;
        if (params) this.given.set(id, params);
        else this.given.delete(id);
        this.dress(id);
    }

    /** 按扩展给的，再乘上地图层自己的受光比例。 */
    dress (id) {
        const drawable = this.stage.drawables[id];
        const own = this.given.get(id) || null;
        const {receive} = drawable;
        const params = receive === 1 ? own : {...own, receive: (own && own.receive !== undefined ? own.receive : 1) * receive};
        const key = params ? JSON.stringify(params) : '';
        if ((this.looks.get(id) || '') === key) return;
        let look = null;
        if (key) {
            look = this.rows.get(key);
            if (!look) {
                look = {row: this.spare.length > 0 ? this.spare.pop() : this.nextRow++, users: 0, groups: params.groups || null};
                this.rows.set(key, look);
                this.core.setSurface(look.row, params);
            }
            look.users++;
        }
        this.forget(id);
        if (key) this.looks.set(id, key);
        drawable.world.link(drawable.row, MATERIAL, look ? look.row : 0);
        if (look && look.groups) this._changed();
        this.stage.dirty = true;
    }

    /** 角色没了。 */
    drop (id) {
        this.given.delete(id);
        this.forget(id);
    }

    /** 不再用原来那种受光方式。 */
    forget (id) {
        const key = this.looks.get(id);
        if (!key) return;
        this.looks.delete(id);
        const look = this.rows.get(key);
        if (--look.users > 0) return;
        this.rows.delete(key);
        this.spare.push(look.row);
    }

    /** 灯图除了公共的那层还要哪几层：收的灯组一样的角色共用一层。 */
    _receivers (lights) {
        const active = new Set(lights.map(light => light && light.group).filter(Boolean));
        const layers = new Map(); // 灯组和比例 → 第几层
        const receivers = [];
        for (const {row, groups} of this.rows.values()) {
            let layer = 0;
            if (groups && groups.some(([name]) => active.has(name))) {
                const key = JSON.stringify(groups);
                if (!layers.has(key) && receivers.length < MAX_RECEIVERS) layers.set(key, receivers.push(new Map(groups)));
                layer = layers.get(key) || 0;
            }
            this.core.setLayer(row, layer);
        }
        return receivers;
    }

    setNormalMap (skinId, image) {
        const {images, skins} = this.stage;
        const skin = skins[skinId];
        if (skin && skin.normal) images.destroy(skin.normal);
        if (image) this.normals.set(skinId, image);
        else this.normals.delete(skinId);
        if (skin) skin.setNormal(image ? this._storeNormal(image) : 0);
        this._changed();
    }

    normalMapOf (skinId) {
        return this.normals.get(skinId) || null;
    }

    normalMapSkins () {
        return [...this.normals.keys()];
    }

    shaderError (code) {
        const effect = this.shapes.get(code);
        return effect ? effect.problem() : '';
    }

    setShaderTime (seconds) {
        if (this.time === seconds) return;
        this.time = seconds;
        if (this.lights.some(light => light && light.effect)) this._changed();
    }

    /** 灯自己的形状。同一段代码、参数不同的灯各有一份参数。 */
    _shape ({shader, shaderParams}) {
        if (!this.shapes.has(shader)) this.shapes.set(shader, new Effect(LIGHT_SHELL, LIGHT_PARAMS, shader));
        const known = this.shapes.get(shader);
        if (known.problem()) return null;
        const effect = new Effect(LIGHT_SHELL, LIGHT_PARAMS, shader);
        return effect.set({time: this.time, params: Array.from({length: 4}, (_, i) => Number(shaderParams && shaderParams[i]) || 0)});
    }

    /** 画之前：灯、挡光体或镜头变了才重算。 */
    update () {
        if (!this.core.enabled) return;
        const corners = this.stage.corners();
        const view = [
            Math.min(...corners.map(p => p[0])), Math.min(...corners.map(p => p[1])),
            Math.max(...corners.map(p => p[0])), Math.max(...corners.map(p => p[1]))
        ];
        const stamp = `${this.version}|${view}|${this.stage.flatViews}`;
        if (stamp === this.stamp) return;
        this.stamp = stamp;
        const lights = [...this.lights, ...[...this.extraLights.values()].flat().slice(0, 256)];
        for (const light of this.lights) if (light && light.effect) light.effect.set({time: this.time});
        const occluders = [...this.occluders, ...[...this.extraOccluders.values()].flat()]
            .filter(shape => shape && shape.points && shape.points.length >= 6);
        // 挂在角色身上的灯：斜着看时要知道它站在哪
        const held = lights.map(light => (light && light.drawable !== undefined && light.drawable !== null ? {...light, holder: this.stage.drawables[light.drawable]} : light));
        // 没有平面的画面就不用算平面的影子
        this.core.update(held, this.stage.flatViews ? occluders : [], view, this._receivers(lights));
        this.stats.lights = lights.length;
        this.stats.drawn = this.core.count;
        this.stats.occluders = occluders.length;
    }

    _storeNormal (image) {
        const width = image.naturalWidth || image.width;
        const height = image.naturalHeight || image.height;
        const reduce = Math.min(1, PAGE_SIZE / Math.max(width, height));
        const [canvas, context] = makeCanvas(width * reduce, height * reduce);
        if (image instanceof ImageData) context.putImageData(image, 0, 0);
        else context.drawImage(image, 0, 0, canvas.width, canvas.height);
        return this.stage.images.create(canvas, {width, height, centerX: 0, centerY: 0});
    }

    _extra (map, key, list) {
        if (list && list.length > 0) map.set(key, list);
        else if (!map.delete(key)) return;
        this._changed();
    }

    _changed () {
        this.version++;
        this.core.version++;
        this.stage.dirty = true;
    }
}
