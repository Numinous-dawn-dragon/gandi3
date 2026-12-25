import {SoftSampling} from './soft-sampling.js';

const WHITE = [1, 1, 1];

/** 在变形后的网格上取颜色。三角形的格子索引沿用 SoftSampling，像素直接问造型。 */
class MeshSampling extends SoftSampling {
    sample(point, out) {
        this.prepare();
        const alpha = this.colorAt(point[0], point[1], out);
        out[3] = alpha * 255;
        for (let k = 0; k < 3; k++) out[k] *= alpha;
        return out;
    }
    /** 颜色 0–255、没预乘，写进 out；返回不透明度。后画的三角形盖住先画的，取最上面有颜色的那个。 */
    colorAt(x, y, out) {
        out[0] = out[1] = out[2] = 0;
        const e = this.entry,
            list = this.cells.get(Math.floor(x / this.cell) + ',' + Math.floor(y / this.cell));
        if (!list) return 0;
        const picture = e.owner.renderer.pictureOf(e.sourceSkin.id),
            style = e.style?.();
        if (!picture) return 0;
        for (let n = list.length - 1; n >= 0; n--) {
            const t = this.triangles[list[n]],
                a = ((t.by - t.cy) * (x - t.cx) + (t.cx - t.bx) * (y - t.cy)) / t.det,
                b = ((t.cy - t.ay) * (x - t.cx) + (t.ax - t.cx) * (y - t.cy)) / t.det,
                c = 1 - a - b;
            if (a < -1e-8 || b < -1e-8 || c < -1e-8) continue;
            let u = a * t.uvA[0] + b * t.uvB[0] + c * t.uvC[0];
            const v = a * t.uvA[1] + b * t.uvB[1] + c * t.uvC[1];
            if (style?.repeat) u -= Math.floor(u);
            const px = Math.max(0, Math.min(picture.width - 1, Math.floor(u * picture.width))),
                py = Math.max(0, Math.min(picture.height - 1, Math.floor(v * picture.height))),
                at = (py * picture.width + px) * 4,
                alpha = (picture.data[at + 3] / 255) * (style ? style.alpha : 1);
            if (alpha <= 0) continue;
            for (let k = 0; k < 3; k++) out[k] = picture.data[at + k] * (style ? style.rgb[k] : 1);
            return alpha;
        }
        return 0;
    }
}

/**
 * 软体和绳子：每帧把节点位置写进网格，交给引擎画。角色照常穿着造型，网格用的就是它那张图，
 * 所以颜色、虚像这些特效、光照、图层都和普通角色一样。
 */
export class MeshRenderer {
    constructor(controller) {
        this.controller = controller;
        this.renderer = controller.runtime.renderer;
        this.entries = new Map();
        this.error = '';
        this.uploads = 0;
        this.off = this.renderer?.beforeDraw?.(() => this.sync()); // 命令行里没有渲染器
    }
    bind(world, record, target, sourceSkin, options = {}) {
        const {renderer} = this,
            drawable = renderer._allDrawables[target?.drawableID],
            mesh = options.geometry ? options.geometry().mesh : record.mesh;
        if (!drawable || !sourceSkin || !mesh.triangles.length || mesh.nodes.some(n => !n.uv))
            throw Error('软体显示需要有效角色、纹理和带 UV 的三角形');
        if (this.entries.has(drawable.id)) throw Error('角色已经绑定软体显示');
        const e = {
            owner: this, renderer, world, record, target, drawable, drawableID: drawable.id, sourceSkin, sourceRevision: 0,
            own: drawable.skin, // 角色本来穿着的，解绑时换回去
            restoreSkin: null, mesh: renderer.createMesh(), revision: '', shown: false, rect: null, ...options
        };
        // 软体不换造型，所以在别处看来「现在穿着的」就是对的那张
        Object.defineProperty(e, 'proxy', {get: () => drawable.skin});
        e.altered = () => {
            e.sourceRevision++;
            e.revision = '';
            this.controller.requestDraw();
        };
        e.sampling = new MeshSampling(e);
        e.shape = {
            free: true,
            rect: () => e.rect,
            solidAt: (x, y) => this._colorAt(e, x, y, [0, 0, 0]) > 0,
            visibleAt: (x, y) => this._colorAt(e, x, y, [0, 0, 0]) > 0,
            colorAt: (x, y, out) => this._colorAt(e, x, y, out)
        };
        this.entries.set(drawable.id, e);
        this._write(e);
        this.controller.requestDraw();
        return e;
    }
    _colorAt(e, x, y, out) {
        e.sampling.prepare();
        return e.sampling.colorAt(x, y, out);
    }
    /** 别的扩展接管了角色的位置：先按普通造型画。 */
    setForeignSuspended(e, value) {
        if (Boolean(e.foreignSuspended) === Boolean(value)) return;
        e.foreignSuspended = Boolean(value);
        e.revision = '';
        this.controller.requestDraw();
    }
    sync() {
        if (this.controller.disposed) return;
        for (const [id, e] of this.entries) {
            if (
                this.controller.worlds.get(e.world.id) !== e.world ||
                e.world._softBodies?.entries.get(e.record.id) !== e.record ||
                this.renderer._allDrawables[id] !== e.drawable
            )
                this.remove(id);
            else this._write(e);
        }
    }
    _write(e) {
        const {renderer} = this,
            {drawable} = e;
        if (drawable.skin !== e.sourceSkin) {
            e.own = drawable.skin;
            drawable.wear(e.sourceSkin);
        }
        if (e.foreignSuspended || !this.controller.state.enabled || !e.record.config.enabled) {
            if (e.shown !== 'off') renderer.dressDrawable(e.drawableID, e.foreignSuspended ? null : []);
            e.shown = 'off';
            e.revision = '';
            return;
        }
        const system = e.world.points,
            geometry = e.geometry?.(),
            mesh = geometry?.mesh || e.record.mesh,
            pool = geometry?.pool || system.pool,
            ids = geometry?.indices || e.record.indices,
            style = e.style?.(),
            screen = e.world.config.space === 'screen',
            revision = [geometry?.revision ?? system.positionRevision, e.record.topologyRevision || 0, e.sourceRevision, style?.alpha, style?.rgb].join();
        if (e.shown !== 'on' || e.source !== mesh || e.repeat !== Boolean(style?.repeat)) {
            e.repeat = Boolean(style?.repeat);
            renderer.dressDrawable(e.drawableID, [{mesh: e.mesh}], {free: true, repeat: e.repeat, shape: e.shape});
            renderer.pinDrawable(e.drawableID, screen);
            e.shown = 'on';
            e.indices = Uint32Array.from(mesh.triangles.flat());
        } else if (e.revision === revision) return;
        e.source = mesh;
        e.revision = revision;
        const color = renderer.constructor.packColor(...(style ? style.rgb : WHITE), style ? style.alpha : 1),
            rect = [Infinity, Infinity, -Infinity, -Infinity];
        e.mesh.reserve(mesh.nodes.length);
        e.mesh.begin();
        mesh.nodes.forEach(({uv}, n) => {
            const x = pool.x[ids[n]],
                y = pool.y[ids[n]];
            e.mesh.vertex(x, y, uv[0], uv[1], color);
            rect[0] = Math.min(rect[0], x);
            rect[1] = Math.min(rect[1], y);
            rect[2] = Math.max(rect[2], x);
            rect[3] = Math.max(rect[3], y);
        });
        e.mesh.end(e.indices);
        e.rect = rect;
        this.uploads++;
        renderer.drawableMoved(e.drawableID);
    }
    remove(id) {
        const e = this.entries.get(id);
        if (!e) return false;
        this.entries.delete(id);
        if (this.renderer._allDrawables[id] === e.drawable) {
            this.renderer.dressDrawable(id, null);
            if (e.own && e.own !== e.sourceSkin && this.renderer._allSkins[e.own.id] === e.own) e.drawable.wear(e.own);
        }
        this.controller.requestDraw();
        return true;
    }
    setSource(e, skin) {
        if (e.sourceSkin === skin) return;
        e.sourceSkin = skin;
        e.altered();
    }
    inspect() {
        return {
            available: true, error: '', drawCalls: this.entries.size, uploads: this.uploads,
            objects: [...this.entries.values()].map(e => ({
                id: e.record.id, drawable: e.drawableID, triangles: (e.indices?.length || 0) / 3, error: '', samplingBuilds: e.sampling.builds
            }))
        };
    }
    dispose() {
        this.off?.();
        for (const id of [...this.entries.keys()]) this.remove(id);
    }
}
