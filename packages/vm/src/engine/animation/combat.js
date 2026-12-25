// 攻击和受击范围由脚本指定。只报告判定，伤害、阵营、硬直与反馈由作品处理。
// 上一次物理结束到这一次之间，两圆按相对运动做连续检测，时间只取攻击有效的那一段。
const seconds = n => Math.min(3600, Math.max(0, Number(n) || 0));
const coordinate = n => Math.min(1e6, Math.max(-1e6, Number(n) || 0));
const point = (target, shape) => ({x: target.x + shape.dx, y: target.y + shape.dy});

const impact = (a, b, from, to) => {
    const x = a.prev.x - b.prev.x;
    const y = a.prev.y - b.prev.y;
    const dx = a.next.x - b.next.x - x;
    const dy = a.next.y - b.next.y - y;
    const radius = a.radius + b.radius;
    const sx = x + (from * dx);
    const sy = y + (from * dy);
    if ((sx * sx) + (sy * sy) <= radius * radius) return from;
    const speed = (dx * dx) + (dy * dy);
    if (!speed) return null;
    const dot = (x * dx) + (y * dy);
    const disc = (dot * dot) - (speed * ((x * x) + (y * y) - (radius * radius)));
    if (disc < 0) return null;
    const t = (-dot - Math.sqrt(disc)) / speed;
    return t >= from && t <= to ? t : null;
};

class Combat {
    constructor (manager) {
        this.manager = manager;
        this.states = new Map();
        this.lastId = new WeakMap();
    }

    clear () {
        this.states.clear();
        this.lastId = new WeakMap();
    }

    dispose (target) {
        this.states.delete(target);
        this.lastId.delete(target);
    }

    state (target) {
        let s = this.states.get(target);
        if (!s) {
            s = {target, hurt: null, attack: null, guard: null, count: 0};
            this.states.set(target, s);
        }
        return s;
    }

    shape (target, args) {
        const shape = {dx: coordinate(args.X), dy: coordinate(args.Y), radius: Math.max(0, coordinate(args.RADIUS))};
        shape.prev = point(target, shape);
        return shape;
    }

    hurt (target, args) {
        const s = this.state(target);
        s.hurt = Number(args.RADIUS) > 0 ? this.shape(target, args) : null;
    }

    window (target, args) {
        const now = this.manager.clock.nowFor(target);
        const begin = now + seconds(args.DELAY);
        return {begin, end: begin + seconds(args.SECONDS), last: now};
    }

    attack (target, args) {
        const s = this.state(target);
        s.count = 0;
        s.attack = Number(args.RADIUS) > 0 && Number(args.SECONDS) > 0 ?
            Object.assign(this.shape(target, args), this.window(target, args), {seen: new WeakSet()}) : null;
    }

    guard (target, args) {
        const s = this.state(target);
        s.guard = Number(args.SECONDS) > 0 ? Object.assign(this.window(target, args), {mode: args.MODE}) : null;
    }

    value (target, prop) {
        if (prop === 'targetId') return this.lastId.get(target) ?? '';
        const s = this.states.get(target);
        const now = this.manager.clock.nowFor(target);
        const active = w => !!w && now >= w.begin && now < w.end;
        if (prop === 'count') return s ? s.count : 0;
        if (prop === 'remaining') return s && s.attack ? Math.max(0, s.attack.end - now) : 0;
        if (prop === 'attack') return !!s && active(s.attack);
        return !!s && active(s.guard) && prop === s.guard.mode;
    }

    clone (parent, target) {
        const source = this.states.get(parent);
        if (!source || !source.hurt) return;
        const h = source.hurt;
        this.hurt(target, {X: h.dx, Y: h.dy, RADIUS: h.radius});
    }

    emit (target, other, event, x, y) {
        const rt = this.manager.runtime;
        const name = other.getName ? other.getName() : other.sprite.name;
        // 一次出招可能在同一帧命中多人。每个事件保存自己的 ID，帽子外再读最后一次。
        const targetId = rt.gandiTargetId(other);
        this.lastId.set(target, targetId);
        rt.startHats('gandiAnimation_whenCombat', null, target, {
            combat: event, OTHER: name, X: x, Y: y, targetId
        });
    }

    step () {
        if (!this.states.size) return;
        const clock = this.manager.clock;
        const actors = [];
        const victims = [];
        const physics = this.manager.providers.elevation;
        for (const s of this.states.values()) {
            const target = s.target;
            if (!s.hurt && !s.attack && !s.guard) {
                this.states.delete(target);
                continue;
            }
            s.z = physics && physics(target);
            if (s.hurt) {
                s.hurt.next = point(target, s.hurt);
                if (target.visible !== false) victims.push(s);
            }
            if (s.attack) {
                s.attack.next = point(target, s.attack);
                actors.push(s);
            }
        }
        for (const s of actors) {
            const a = s.attack;
            const target = s.target;
            const now = clock.nowFor(target);
            const span = now - a.last;
            if (target.visible !== false && now >= a.begin && a.last < a.end && clock.deltaFor(target) > 0) {
                const from = span > 0 ? Math.max(0, (a.begin - a.last) / span) : 0;
                const to = span > 0 ? Math.min(1, (a.end - a.last) / span) : 1;
                for (const v of victims) {
                    if (target === v.target || target.sceneId !== v.target.sceneId || a.seen.has(v.target)) continue;
                    if (s.z && v.z && (s.z.z >= v.z.z + v.z.height || v.z.z >= s.z.z + s.z.height)) continue;
                    const t = impact(a, v.hurt, from, to);
                    if (t === null) continue;
                    const when = a.last + (span * t);
                    const guard = v.guard && v.guard.begin <= when && when < v.guard.end ? v.guard.mode : null;
                    if (guard === 'invincible') continue;
                    a.seen.add(v.target);
                    s.count++;
                    const x = a.prev.x + (t * (a.next.x - a.prev.x));
                    const y = a.prev.y + (t * (a.next.y - a.prev.y));
                    this.emit(target, v.target, guard ? 'blocked' : 'hit', x, y);
                    this.emit(v.target, target, guard ? 'guard' : 'hurt', x, y);
                }
            }
            a.last = now;
            a.prev = a.next;
            if (now >= a.end) s.attack = null;
        }
        for (const s of this.states.values()) {
            if (s.hurt) s.hurt.prev = s.hurt.next;
            if (s.guard && clock.nowFor(s.target) >= s.guard.end) s.guard = null;
        }
    }
}

module.exports = Combat;
