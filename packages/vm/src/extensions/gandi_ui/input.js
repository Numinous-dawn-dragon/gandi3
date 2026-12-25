const {local, inside, interactive, point, caretAt, pick} = require('./layout');
const {clamp, thumbRadius} = require('./schema');
const bindings = require('./bindings');
const {catchDrag} = require('./motion');

// 按最近一小段真实位移估计释放速度，避免最后两个事件重合或同毫秒内集中送达时甩出异常速度。
const velocity = (capture, x, y, now, coords) => {
    const history = capture.history;
    const last = history[history.length - 1];
    if (x !== last.x || y !== last.y) {
        // 长按再甩出只取最近的移动，不让最初按住的几秒钟冲淡速度。
        if (now - last.now > 90) {
            history.length = 0;
            history.push({x: last.x, y: last.y, now: now - 60});
        }
        history.push({x, y, now});
        while (history.length > 2 && (history[1].now < now - 60 || history.length > 32)) history.shift();
    }
    const start = history[0];
    const elapsed = Math.max(8, now - start.now);
    const factor = now - last.now > 90 && x === last.x && y === last.y ? 0 : 1000 / elapsed;
    const vx = (x - start.x) * factor;
    const vy = (start.y - y) * factor;
    coords.velocityX = vx;
    coords.velocityY = vy;
    // dx、dy 是父级坐标系里的偏移，且 Scratch 朝上为正。速度只反变换线性部分。
    const [a, b, c, d] = capture.n.parent.matrix;
    const det = a * d - b * c;
    coords.localVelocityX = det ? (d * vx + c * vy) / det : 0;
    coords.localVelocityY = det ? (b * vx + a * vy) / det : 0;
};

class Input {
    constructor () {
        this.captures = new Map();
        this.focus = null;
        this.keyboardFocus = false;
        this.hover = null;
    }

    emit (n, event, extra = {}) {
        if (!n || this.preview || this.muted) return;
        const v = n.virtual;
        const target = v ? v.owner : n;
        let context = target;
        while (context && !context.itemKey && !context.category) context = context.parent;
        const data = {event, name: target.p.name, ref: target.ref, key: context?.itemKey || '', category: context?.category || '',
            origin: target.origin || (v && target.p.template) || n.p.name,
            part: n.p.name, instance: target.instance || '', value: n.p.value, item: v ? v.item : '', index: v ? v.index : 0,
            x: 0, y: 0, velocityX: 0, velocityY: 0, localVelocityX: 0, localVelocityY: 0, ...bindings.eventData(target), ...extra};
        this.host.runtime.startHats('gandiUI_when', {EVENT: event}, target.owner || null, {gandiUI: data}, this.stage.sceneId);
        return data;
    }

    pressed (n) {
        for (const c of this.captures.values()) if (c.n === n && !c.scrolling) return true;
        return false;
    }

    focusOn (n, caret) {
        if (n && (!n.active || !n.onStage || (this.modal && !inside(n, this.modal)))) return;
        if (this.focus === n) {
            if (caret !== undefined) this.host.selectText(this, n, caret, caret);
            return;
        }
        const old = this.focus;
        this.focus = n;
        this.dirty = true;
        if (old) {
            old.editing = false;
            old.composition = null;
            this.emit(old, 'blur');
        }
        if (n) this.emit(n, 'focus');
        if (!this.preview && ((old && old.p.kind === 'input') || (n && n.p.kind === 'input'))) {
            this.host.edit(this, n && n.p.kind === 'input' ? n : null, caret);
        }
    }

    activate (n, coords) {
        if (!n.active) return;
        bindings.choose(this, n);
        if (n.member && !this.preview) this.host.runtime.ioDevices?.mouse?._activateClickHats(n.member);
        if (n.action && !this.preview) n.action();
        if (n.virtual) {
            n.virtual.owner.selected = n.virtual.index - 1;
            this.dirty = true;
        }
        if (n.p.kind === 'toggle') this.set(n, 'value', n.p.value ? 0 : 1, 'player');
        this.emit(n, 'click', coords);
    }

    cancel (key) {
        for (const [id, c] of this.captures) {
            if (key !== undefined && key !== id) continue;
            this.captures.delete(id);
            if (c.dragged && c.n.p.draggable && !c.selecting) {
                this.set(c.n, 'dx', c.dx);
                this.set(c.n, 'dy', c.dy);
            }
            this.emit(c.n, 'cancel');
            this.dirty = true;
        }
    }

    scroller (n) {
        while (n && n.p.kind !== 'scroll' && n.p.kind !== 'list') n = n.parent;
        return n;
    }

    ripple (n, x, y, color, duration) {
        if (!n || !n.onStage || duration <= 0) return;
        const cx = x + n.w / 2;
        const cy = n.h / 2 - y;
        const radius = Math.hypot(Math.max(cx, n.w - cx), Math.max(cy, n.h - cy));
        n.waves = (n.waves || []).slice(-3);
        n.waves.push({cx, cy, radius, color, duration: Math.min(30, duration) * 1000, t: 0});
        this.effects.add(n);
        this.dirty = true;
    }

    advanceEffects (dt) {
        for (const n of this.effects) {
            if (n.waves?.length || n.speed || n.shift) this.dirty = true;
            if (n.releaseSpeed && (n.releaseSpeed.left -= dt) <= 0) n.releaseSpeed = null;
            if (n.waves) n.waves = n.waves.filter(w => (w.t += dt / w.duration) < 1);
            if (n.speed) {
                const old = n.p.scroll;
                this.set(n, 'scroll', clamp(old + n.speed * dt, 0, n.maxScroll));
                n.speed *= Math.exp(-dt / 190);
                if (Math.abs(n.speed) < 0.01 || (dt && old === n.p.scroll)) n.speed = 0;
            }
            if (n.shift) {
                n.shift.t += dt / n.shift.duration;
                if (n.shift.t >= 1) n.shift = null;
            }
            if (!n.waves?.length && !n.speed && !n.shift && !n.releaseSpeed) this.effects.delete(n);
        }
    }

    wheel (x, y, delta) {
        const hit = this.pick(x, y);
        const scroller = this.scroller(hit);
        if (scroller && scroller.active) {
            scroller.speed = 0;
            this.set(scroller, 'scroll', scroller.p.scroll + delta);
        }
        return !!(hit || this.modal);
    }

    pointer (action, x, y, id = 0, now) {
        const hit = this.pick(x, y);
        let c = this.captures.get(id);
        if ((c || action === 'down') && now === undefined) now = Date.now();
        if (action === 'cancel') {
            this.cancel(id);
            return !!c;
        }
        if (action === 'move' && id === 0 && hit !== this.hover) {
            this.emit(this.hover, 'leave');
            this.hover = hit;
            this.emit(hit, 'enter');
            this.dirty = true;
        }
        if (action === 'down') {
            // 即使点中已有焦点的控件，也应收起键盘提示，保留输入光标与焦点事件。
            if (this.keyboardFocus) {
                this.keyboardFocus = false;
                this.dirty = true;
            }
            if (c) this.cancel(id);
            const closing = this.modal && this.windows[this.windows.length - 1].closing;
            if (!hit || !hit.active || closing) {
                this.focusOn(null);
                return !!(hit || this.modal);
            }
            const caret = !this.preview && !hit.virtual && hit.p.kind === 'input' && hit.composition == null ?
                caretAt(this, hit, local(hit.matrix, x, y)[0]) : undefined;
            this.focusOn(hit.virtual ? hit.virtual.owner : hit, caret);
            const scroll = this.scroller(hit);
            if (scroll) scroll.speed = 0;
            c = {n: hit, x, y, dx: hit.p.dx, dy: hit.p.dy, scroll, top: scroll && scroll.p.scroll, row: hit.virtual};
            c.time = now;
            c.history = [{x, y, now: c.time}];
            if (hit.p.draggable) {
                // 按下这一帧就接住，不能等移出拖动死区才停掉回弹。
                hit.releaseSpeed = null;
                this.stop(hit, 'dx');
                this.stop(hit, 'dy');
                catchDrag(this, hit);
                c.start = local(hit.parent.matrix, x, y);
            }
            c.caret = caret;
            this.captures.set(id, c);
            this.dirty = true;
        }
        if (!c) return action === 'move' && !!(hit || this.modal);
        const n = c.n;
        const p = n.p;
        const [lx, ly] = local(n.matrix, x, y);
        const coords = {x: lx - n.w / 2, y: n.h / 2 - ly, pointer: id};
        if (action === 'move' || action === 'up') velocity(c, x, y, now, coords);
        const moved = Math.hypot(x - c.x, y - c.y) > 3;
        if (action === 'down') {
            if (p.ripple) this.ripple(n, coords.x, coords.y, p.rippleColor, p.rippleTime);
            this.emit(n, 'down', coords);
        }
        if (action === 'move' && moved && c.caret !== undefined && !c.scrolling &&
            (!c.scroll || Math.abs(x - c.x) >= Math.abs(y - c.y))) c.selecting = true;
        // 浏览器可以合并移动事件，最后一次移动和松手的位置未必相同。
        if ((action === 'move' || action === 'up') && p.draggable && !c.selecting && !c.scrolling && (moved || c.dragged)) {
            const m = n.parent.matrix;
            const start = c.start || local(m, c.x, c.y);
            const end = local(m, x, y);
            if (Number.isFinite(start[0]) && Number.isFinite(end[0])) {
                this.set(n, 'dx', c.dx + end[0] - start[0]);
                this.set(n, 'dy', c.dy + start[1] - end[1]);
                c.dragged = true;
            }
        }
        if (action === 'move') {
            if (c.selecting) {
                this.host.selectText(this, n, c.caret, caretAt(this, n, lx));
                c.dragged = true;
            } else if (c.scrolling || (moved && c.scroll?.maxScroll > 0 && !p.draggable && p.kind !== 'slider' &&
                Math.abs(local(c.scroll.matrix, x, y)[1] - local(c.scroll.matrix, c.x, c.y)[1]) > 3)) {
                c.scrolling = true;
                const m = c.scroll.matrix;
                const old = c.scroll.p.scroll;
                this.set(c.scroll, 'scroll', c.top + local(m, c.x, c.y)[1] - local(m, x, y)[1]);
                c.speed = clamp((c.scroll.p.scroll - old) / Math.max(8, now - c.time), -3, 3);
                c.time = now;
            } else {
                // A single-threaded hat can only start once before the VM runs it.
                // Coalesce moves on this capture only, keeping the latest local
                // position without changing a running script's event next tick.
                const runtime = this.host.runtime;
                if (runtime.runtimeOptions?.hatsConcurrency === 1) {
                    const tick = runtime.projectMSecs;
                    if (c.dragEvent && c.dragTick === tick) {
                        Object.assign(c.dragEvent, coords);
                    } else {
                        c.dragEvent = this.emit(n, 'drag', coords);
                        c.dragTick = tick;
                    }
                } else {
                    this.emit(n, 'drag', coords);
                }
            }
        }
        if (p.kind === 'slider') {
            const r = thumbRadius(n);
            this.set(n, 'value', p.min + (p.max - p.min) * clamp((lx - r) / Math.max(1, n.w - 2 * r), 0, 1), 'player');
        }
        if (action === 'up') {
            if (c.scrolling && c.scroll.p.inertia && now - c.time < 90) {
                c.scroll.speed = c.speed;
                this.effects.add(c.scroll);
            }
            this.captures.delete(id);
            this.dirty = true;
            if (c.scrolling || (c.row && c.row.version !== c.row.owner.version)) this.emit(n, 'cancel');
            else {
                if (p.draggable && c.dragged && !c.selecting) {
                    n.releaseSpeed = {dx: coords.localVelocityX, dy: coords.localVelocityY, left: 100};
                    this.effects.add(n);
                }
                this.emit(n, 'up', coords);
                if (p.draggable && c.dragged) {
                    let target = pick(this, x, y, false, n);
                    while (target && !target.p.dropTarget) target = target.parent;
                    if (!target?.active) target = null;
                    const [u, v] = target ? local(target.matrix, x, y) : [0, 0];
                    const dest = target?.virtual?.owner || target;
                    this.emit(n, 'drop', {...coords, dropName: dest?.p.name || '', dropRef: dest?.ref || '',
                        dropIndex: target?.virtual?.index || 0, dropKey: target ? bindings.eventData(target).key || '' : '',
                        dropX: target ? u - target.w / 2 : 0, dropY: target ? target.h / 2 - v : 0});
                }
                if (hit === n && !c.dragged) this.activate(n, coords);
            }
        }
        return true;
    }

    // The input extension resolves gamepad buttons, remapping and repeat. Navigation only owns focus.
    navigate (action) {
        const keys = {next: 'Tab', previous: 'Tab', up: 'ArrowUp', down: 'ArrowDown',
            left: 'ArrowLeft', right: 'ArrowRight', confirm: 'Enter', back: 'Escape'};
        if (!Object.prototype.hasOwnProperty.call(keys, action)) return false;
        if (!this.focus && action !== 'back') return this.key('Tab', action === 'previous');
        return this.key(keys[action], action === 'previous');
    }

    revealFocus (n) {
        for (let a = n.parent; a && a !== this.root; a = a.parent) {
            if (!a.maxScroll || !a.p.clip) continue;
            const ys = [[0, 0], [n.w, 0], [0, n.h], [n.w, n.h]].map(([x, y]) =>
                local(a.matrix, ...point(n.matrix, x, y))[1]);
            const top = Math.min(...ys);
            const bottom = Math.max(...ys);
            const shift = top < 0 || bottom - top > a.h ? top : Math.max(0, bottom - a.h);
            if (shift) {
                a.speed = 0;
                this.set(a, 'scroll', clamp(a.p.scroll + shift, 0, a.maxScroll));
                this.ensure();
            }
        }
    }

    key (key, shift) {
        this.ensure();
        const modal = this.modal;
        const n = this.focus;
        if (key === 'Escape') {
            if (n && n.p.kind === 'input') this.focusOn(null);
            else if (modal) this.close(modal, 0.15, '');
            else this.focusOn(null);
            return !!(n || modal);
        }
        if (!n && !modal && key !== 'Tab') return false;
        if (!this.keyboardFocus && ['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) {
            this.keyboardFocus = true;
            this.dirty = true;
        }
        if (n && n.p.kind === 'list' && n.items.length &&
            ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Enter', ' '].includes(key)) {
            const last = n.items.length - 1;
            const delta = n.selected < 0 ? 0 : key === 'ArrowDown' ? n.cols : key === 'ArrowUp' ? -n.cols :
                key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0;
            n.selected = key === 'Home' ? 0 : key === 'End' ? last : clamp((n.selected ?? -1) + delta, 0, last);
            const y = Math.floor(n.selected / n.cols) * (n.p.rowHeight + n.p.gap);
            const bottom = y + n.p.rowHeight + n.p.padding * 2 - n.h;
            this.set(n, 'scroll', Math.max(bottom, Math.min(y, n.p.scroll)));
            this.dirty = true;
            this.ensure();
            const row = n.rows.get(n.selected);
            if (row && (key === 'Enter' || key === ' ')) this.activate(row);
            return true;
        }
        if (n && n.p.kind === 'slider' && (key === 'ArrowLeft' || key === 'ArrowRight')) {
            this.set(n, 'value', n.p.value + (key === 'ArrowLeft' ? -1 : 1) * (n.p.step || 1), 'player');
            return true;
        }
        if (n && (key === 'Enter' || key === ' ')) {
            if (n.p.kind === 'input') {
                this.emit(n, 'submit');
                this.focusOn(null);
            } else this.activate(n);
            return true;
        }
        const dir = {ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1]};
        if (key === 'Tab' || Object.prototype.hasOwnProperty.call(dir, key)) {
            const candidates = this.order.filter(k => {
                if (!k.active || !interactive(k) || k.p.hit === 'pass' || k.virtual ||
                    ['panel', 'scroll'].includes(k.p.kind) || (modal && !inside(k, modal))) return false;
                for (let a = k; a; a = a.parent) if (a.p.hit === 'ignore') return false;
                return true;
            });
            if (!candidates.length) return !!modal;
            const index = candidates.indexOf(n);
            let next = candidates[index < 0 ? (shift ? candidates.length - 1 : 0) : (index + (shift ? -1 : 1) + candidates.length) % candidates.length];
            if (index >= 0 && key !== 'Tab') {
                const [dx, dy] = dir[key];
                const [x, y] = point(n.matrix, n.w / 2, n.h / 2);
                let best = Infinity;
                for (const candidate of candidates) {
                    const [cx, cy] = point(candidate.matrix, candidate.w / 2, candidate.h / 2);
                    const along = (cx - x) * dx + (cy - y) * dy;
                    const score = along + Math.abs((cx - x) * dy - (cy - y) * dx) * 2;
                    if (along > 0 && score < best) {
                        best = score;
                        next = candidate;
                    }
                }
            }
            this.focusOn(next);
            this.revealFocus(next);
            return true;
        }
        return !!modal;
    }
}
module.exports = Input;
