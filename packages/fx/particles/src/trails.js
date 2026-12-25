import {anchorsOf, anchorOnStage, localOnStage} from '@gandi-engine/fx-core/src/host.js';
import {hexToRgb, parseColor} from '@gandi-engine/fx-core/src/color.js';

const LIMIT = 256;
const MAX_OWN = 16;
const MAX_TOTAL = 256;
const finite = value => Number.isFinite(value) && Math.abs(value) < 1e7;

const point = (ax, ay, bx, by, time) => ({ax, ay, bx, by, time});
const anchor = (target, name) => {
    if (name === '_center_') return {x: target.x, y: target.y};
    if (name === '_tip_') return localOnStage(target, {x: 36, y: 0});
    const entry = anchorsOf(target).find(a => a.id === name || a.name === name);
    return entry ? anchorOnStage(target, entry.id) : null;
};

// 保存的是刀根和刀尖的配对截面。低帧率按两端位移与角度补帧，沿短弧插值，转向时刀刃不会缩成一条线。
export class Strip {
    constructor () {
        this.points = [];
        this.time = 0;
        this.life = .18;
        this.vertices = new Float32Array(24 * 16);
        this.cut = false;
    }

    sample (ax, ay, bx, by) {
        if (![ax, ay, bx, by].every(finite) || Math.hypot(bx - ax, by - ay) < .001) {
            this.cut = true;
            return;
        }
        const list = this.points;
        const before = list[list.length - 1];
        const end = point(ax, ay, bx, by, this.time);
        if (!before || this.cut) {
            end.split = true;
            this.cut = false;
        } else {
            const root = Math.hypot(ax - before.ax, ay - before.ay);
            const tip = Math.hypot(bx - before.bx, by - before.by);
            const l0 = Math.hypot(before.bx - before.ax, before.by - before.ay);
            const l1 = Math.hypot(bx - ax, by - ay);
            const angle = Math.atan2(before.by - before.ay, before.bx - before.ax);
            const delta = Math.atan2(by - ay, bx - ax) - angle;
            const turn = Math.atan2(Math.sin(delta), Math.cos(delta));
            if (Math.max(root, tip) < .04) {
                // 静止期间保留末端，恢复运动时从现在开始接，不延长前面那一段。
                if (list.length === 1) before.time = this.time;
                return;
            }
            if (root > Math.max(96, 1.5 * l0) || tip > Math.max(128, 2.5 * l0) ||
                this.time - before.time > this.life || Math.abs(turn) > 2.97) {
                end.split = true;
            } else {
                const count = Math.min(40, Math.ceil(Math.max(root / 6, tip / 6, Math.abs(turn) / .10)));
                for (let i = 1; i < count; i++) {
                    const k = i / count;
                    const x = before.ax + (ax - before.ax) * k;
                    const y = before.ay + (ay - before.ay) * k;
                    const radius = l0 + (l1 - l0) * k;
                    const theta = angle + turn * k;
                    list.push(point(x, y, x + radius * Math.cos(theta), y + radius * Math.sin(theta),
                        before.time + (this.time - before.time) * k));
                }
            }
        }
        list.push(end);
        if (list.length > LIMIT) list.splice(0, list.length - LIMIT);
    }

    advance (seconds) {
        this.time += seconds;
        let first = 0;
        while (first < this.points.length && this.time - this.points[first].time >= this.life) first++;
        if (first) this.points.splice(0, first);
    }

    mesh () {
        const list = this.points;
        if (this.vertices.length < list.length * 24) this.vertices = new Float32Array(list.length * 48);
        const data = this.vertices;
        let at = 0;
        const put = (p, tip) => {
            data[at++] = tip ? p.bx : p.ax;
            data[at++] = tip ? p.by : p.ay;
            data[at++] = Math.max(0, 1 - (this.time - p.time) / this.life);
            data[at++] = tip ? 1 : 0;
        };
        for (let i = 1; i < list.length; i++) {
            const a = list[i - 1];
            const b = list[i];
            if (b.split) continue;
            put(a, false); put(a, true); put(b, true);
            put(a, false); put(b, true); put(b, false);
        }
        return data.subarray(0, at);
    }
}

export class Trails {
    constructor (runtime, controller) {
        this.runtime = runtime;
        this.controller = controller;
        this.byOwner = new Map();
        this.count = 0;
        this.onRemove = target => this.clear(null, target);
        this.onScene = () => {
            for (const items of this.byOwner.values()) {
                for (const strip of items.values()) {
                    const id = strip.stage?.sceneId;
                    if (id && id !== '*' && runtime.scenes?.get(id)?.state !== 'live') this.remove(strip);
                }
            }
        };
        runtime.on?.('targetWasRemoved', this.onRemove);
        runtime.on?.('SCENE_STATE_UPDATE', this.onScene);
        runtime.gameTrails = this;
    }

    get (target, name) {
        return this.byOwner.get(target)?.get(String(name));
    }

    configure (target, args) {
        const name = String(args.NAME ?? '');
        const life = Number(args.SECONDS);
        const color = parseColor(args.COLOR);
        if (!name.trim() || !color || !Number.isFinite(life) || life <= 0) return;
        this.controller.wake();
        let strip = this.get(target, name);
        if (!strip) {
            const r = this.runtime.renderer;
            const items = this.byOwner.get(target) || new Map();
            if (!r || items.size >= MAX_OWN || this.count >= MAX_TOTAL) return;
            strip = new Strip();
            strip.name = name;
            strip.target = target;
            strip.stage = this.runtime.getStageForTarget(target);
            strip.drawableID = r.createDrawable('sprite');
            r.setDrawablePosture?.(strip.drawableID, {of: target.drawableID, shadow: false});
            strip.unregister = this.attach(strip);
            this.byOwner.set(target, items);
            items.set(name, strip);
            this.count++;
        }
        strip.life = Math.max(.02, Math.min(5, life));
        strip.color = hexToRgb(color);
        return strip;
    }

    /** 画之前把截面写进网格。 */
    attach (strip) {
        const r = this.runtime.renderer;
        const mesh = r.createMesh();
        const white = 0xffffffff;
        let texture = 0;
        let tint = '';
        const off = r.beforeDraw(() => {
            const on = strip.points.length > 1 && strip.stage === this.controller.foregroundStage() &&
                this.controller.state.enabled && !this.controller.stopped;
            r.updateDrawableVisible(strip.drawableID, on);
            if (!on) return;
            if (tint !== String(strip.color)) {
                if (texture) r.destroyTexture(texture);
                texture = r.createTrailTexture(strip.color);
                tint = String(strip.color);
                r.dressDrawable(strip.drawableID, [{mesh, image: texture}], {free: true});
            }
            const data = strip.mesh();
            const count = data.length / 4;
            mesh.reserve(count);
            mesh.begin();
            for (let i = 0; i < data.length; i += 4) mesh.vertex(data[i], data[i + 1], data[i + 2], data[i + 3], white);
            mesh.end(Uint32Array.from({length: count}, (_, i) => i));
        });
        return () => {
            off();
            if (texture) r.destroyTexture(texture);
        };
    }

    bind (target, args) {
        if (!args.ROOT || !args.TIP) return;
        const strip = this.configure(target, args);
        if (!strip) return;
        if (strip.root !== args.ROOT || strip.tip !== args.TIP) strip.cut = true;
        strip.root = String(args.ROOT);
        strip.tip = String(args.TIP);
        strip.pending = null;
    }

    record (target, args) {
        const points = [args.X1, args.Y1, args.X2, args.Y2].map(Number);
        if (!points.every(finite)) return;
        const strip = this.configure(target, args);
        if (!strip) return;
        strip.root = null;
        strip.pending = points;
    }

    control (target, name, action) {
        const strip = this.get(target, name);
        if (!strip) return;
        if (action === 'clear') this.remove(strip);
        if (action === 'cut') strip.cut = true;
        if (action === 'stop') {
            strip.pending = null;
            strip.root = null;
        }
    }

    step () {
        const c = this.controller;
        if (!this.count || !c.state.enabled || c.stopped || c.paused) return;
        let dirty = false;
        for (const items of this.byOwner.values()) {
            for (const strip of items.values()) {
                const dt = c.sceneDelta(strip.stage) * c.state.timeScale;
                if (dt <= 0) continue;
                const existed = strip.points.length > 1;
                strip.advance(dt);
                if (strip.root) {
                    const a = anchor(strip.target, strip.root);
                    const b = anchor(strip.target, strip.tip);
                    if (a && b && strip.target.visible !== false) strip.sample(a.x, a.y, b.x, b.y);
                    else strip.cut = true;
                } else if (strip.pending) {
                    strip.sample(...strip.pending);
                    strip.pending = null;
                } else if (!strip.points.length) {
                    this.remove(strip);
                }
                if (existed || strip.points.length > 1) dirty = true;
            }
        }
        if (dirty) c.requestDraw();
    }

    remove (strip) {
        const items = this.byOwner.get(strip.target);
        if (!items?.delete(strip.name)) return;
        this.count--;
        strip.unregister();
        this.runtime.gameShaders?.release(m => m.trail === strip);
        const r = this.runtime.renderer;
        if (r?._allDrawables?.[strip.drawableID]) r.destroyDrawable(strip.drawableID, 'sprite');
        if (!items.size) this.byOwner.delete(strip.target);
    }

    clear (stage, target) {
        const all = target ? [this.byOwner.get(target)] : this.byOwner.values();
        for (const items of all) {
            for (const strip of items?.values() || []) {
                if (!stage || strip.stage === stage) this.remove(strip);
            }
        }
    }

    dispose () {
        this.clear();
        this.runtime.off?.('targetWasRemoved', this.onRemove);
        this.runtime.off?.('SCENE_STATE_UPDATE', this.onScene);
        if (this.runtime.gameTrails === this) this.runtime.gameTrails = null;
    }
}
