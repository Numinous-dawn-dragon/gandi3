const tracks = require('./tracks');
const {clamp, own, num} = require('./schema');

const identity = {dx: 0, dy: 0, scale: 100, rotation: 0, opacity: 100, fillPercent: 100};
const axes = Object.keys(identity);
const parse = raw => {
    try {
        const result = JSON.parse(raw);
        if (result && typeof result === 'object' && !Array.isArray(result)) return result;
    } catch (e) {
        // Unfinished author edits temporarily use the neutral pose.
    }
    return null;
};

// 未声明悬停等状态时，保留已选中等低优先级状态。
const choose = (ui, n, table) => {
    const has = key => own(table, key) && table[key] && typeof table[key] === 'object';
    const result = ['normal'];
    if (n.p.kind === 'toggle' && n.p.value && has('on')) result.push('on');
    if (n.highlight && has('selected')) result.push('selected');
    if (n.p.state && has(n.p.state)) result.push(n.p.state);
    if (ui.keyboardFocus && ui.focus === n && has('focus')) result.push('focus');
    if (ui.hover === n && has('hover')) result.push('hover');
    if (ui.pressed(n) && has('pressed')) result.push('pressed');
    if (!n.p.enabled && has('disabled')) result.push('disabled');
    return result;
};

// 状态按属性合并。未改变目标的通道保留原有时钟和余速，按下时不会让尚未结束的悬停位移重播。
const retarget = (state, active) => {
    const key = active[active.length - 1];
    const next = state.table[key];
    const curve = next || state.curve || {};
    state.active = active;
    state.key = key;
    state.curve = curve;
    state.passive = key === 'hover' || key === 'pressed' ? {} : null;
    for (const axis of axes) {
        let target = identity[axis];
        let owner = null;
        let passive;
        for (const name of active) {
            const entry = state.table[name];
            if (entry && own(entry, axis)) {
                if (state.passive && (name === 'hover' || name === 'pressed') && passive === undefined) {
                    passive = state.passive[axis] = target;
                }
                owner = entry;
                target = num(entry[axis]);
            }
        }
        const old = state.tracks.get(axis);
        if ((old ? old.to : state.pose[axis]) === target) continue;
        // 离开自定义状态且未写普通态时，沿用进入该属性的参数返回。
        const source = owner || next || state.sources[axis] || curve;
        state.sources[axis] = source;
        const over = source.axes?.[axis];
        const duration = clamp(num(over?.duration ?? source.duration ?? 0.16), 0, 60);
        const delay = clamp(num(over?.delay ?? source.delay), 0, 60);
        const easing = over?.easing || source.easing || 'out';
        const options = {delay, spring: over?.spring, frequency: over?.frequency, damping: over?.damping};
        tracks.play(state.tracks, axis, state.pose[axis], target, duration, easing, source, options);
    }
};

const tick = (channel, dt) => {
    if (!channel.tracks.size) return false;
    let changed = false;
    for (const [axis, track] of channel.tracks) {
        tracks.step(track, dt);
        if (track.elapsed >= 0 && channel.pose[axis] !== track.value) {
            channel.pose[axis] = track.value;
            changed = true;
        }
        if (track.done) channel.tracks.delete(axis);
    }
    return changed;
};

const advanceState = (ui, n, dt) => {
    const raw = n.p.motion;
    let state = n.motion;
    if (!raw) {
        if (!state) return false;
        tracks.clear(state.tracks);
        n.motion = null;
        n.motionError = '';
        return true;
    }
    if (!state) state = n.motion = {tracks: new Map(), pose: {...identity}, sources: {}};
    if (state.raw !== raw) {
        const table = parse(raw);
        state.raw = raw;
        state.table = table || {};
        state.active = null;
        n.motionError = table ? '' : '状态动效需要 JSON 对象';
    }
    const active = choose(ui, n, state.table);
    const changed = !state.active || state.active.length !== active.length || active.some((key, i) => state.active[i] !== key);
    if (changed) retarget(state, active);
    return tick(state, dt) || changed;
};

const mix = (pose, layer) => {
    pose.dx += layer.dx;
    pose.dy += layer.dy;
    pose.rotation += layer.rotation;
    pose.scale = pose.scale * layer.scale / 100;
    pose.opacity = pose.opacity * layer.opacity / 100;
    pose.fillPercent = pose.fillPercent * layer.fillPercent / 100;
};

const bound = pose => {
    pose.dx = num(pose.dx);
    pose.dy = num(pose.dy);
    pose.rotation = num(pose.rotation);
    pose.scale = clamp(num(pose.scale), 0.01, 10000);
    pose.opacity = Math.max(0, num(pose.opacity));
    pose.fillPercent = Math.max(0, num(pose.fillPercent));
};

// 每次都从独立基准合成，绝不能把上一帧的叠加值再作为下一帧的起点。
const project = (ui, n) => {
    ui.dirty = true;
    if (!n.layers && !n.motion) {
        n.pose = n.hitPose = null;
        return;
    }
    const pose = n.pose = Object.assign(n.pose || {}, n.motion?.pose || identity);
    const hit = n.hitPose = n.motion?.passive ? Object.assign(n.hitPose || {}, n.motion.pose, n.motion.passive) : null;
    if (n.layers) {
        for (const layer of n.layers.values()) {
            mix(pose, layer.pose);
            if (hit) mix(hit, layer.pose);
        }
    }
    bound(pose);
    if (hit) bound(hit);
};

const neutral = layer => !layer.tracks.size && axes.every(key => layer.pose[key] === identity[key]);
const prune = (n, name, layer) => {
    if (!neutral(layer)) return;
    n.layers.delete(name);
    if (!n.layers.size) n.layers = null;
};

const advance = (ui, n, dt) => {
    let changed = advanceState(ui, n, dt);
    if (n.layers && dt > 0) {
        for (const [name, layer] of n.layers) {
            if (layer.paused || !layer.tracks.size) continue;
            changed = tick(layer, dt) || changed;
            if (!layer.tracks.size) {
                prune(n, name, layer);
                changed = true;
            }
        }
    }
    if (changed) project(ui, n);
};

const layerValue = (n, name, key) => own(identity, key) ? n?.layers?.get(name)?.pose[key] ?? identity[key] : 0;
const playLayer = (n, layer, key, to, secs, mode, options) => {
    const track = tracks.play(layer.tracks, key, layer.pose[key], to, secs, mode, n.p, options);
    if (track.done && !layer.paused) {
        layer.pose[key] = track.value;
        layer.tracks.delete(key);
    }
    return track;
};

const tweenLayer = (ui, n, name, key, to, secs, mode, options) => {
    if (!n || !ui.refs.has(n.ref) || !own(identity, key)) return null;
    to = num(to);
    let layer = n.layers?.get(name);
    if (!options?.velocity && !layer?.tracks.has(key) && (layer ? layer.pose[key] : identity[key]) === to) return null;
    if (!n.layers) n.layers = new Map();
    if (!layer) {
        layer = {pose: {...identity}, tracks: new Map()};
        n.layers.set(name, layer);
    }
    const track = playLayer(n, layer, key, to, secs, mode, options);
    if (track.done && !layer.paused) {
        prune(n, name, layer);
        project(ui, n);
    }
    return track;
};

const impulse = (ui, n, name, key, velocity, secs, mode, options) => {
    if (!n || !own(identity, key)) return null;
    const old = n.layers?.get(name)?.tracks.get(key);
    const speed = num(velocity) + (old?.velocity || 0);
    // 惯性以当前速度出发，按三次缓出减到零；弹回始终以该层的中性值为终点。
    const to = mode === 'inertia' ? layerValue(n, name, key) + speed * Math.max(0, num(secs)) / 3 : identity[key];
    const track = tweenLayer(ui, n, name, key, to, secs, mode === 'inertia' ? 'glide' : 'spring', {...options, velocity: speed});
    if (track) track.impulse = true;
    return track;
};

// 二次接住抛掷物时保留落点，同时让旋转和独立的装饰层继续。不要把位移烘进作者属性。
const catchDrag = (ui, n) => {
    if (!n.layers) return;
    let changed = false;
    for (const [name, layer] of n.layers) {
        for (const key of ['dx', 'dy']) {
            if (layer.tracks.get(key)?.impulse) {
                tracks.stop(layer.tracks, key);
                changed = true;
            }
        }
        prune(n, name, layer);
    }
    if (changed) project(ui, n);
};

const layerAction = (ui, n, name, action, secs, mode) => {
    const layer = n?.layers?.get(name);
    if (!layer) return [];
    const result = [];
    if (action === 'stop' || action === 'resume') {
        layer.paused = action === 'stop';
    } else if (action === 'release') {
        tracks.clear(layer.tracks);
        n.layers.delete(name);
        if (!n.layers.size) n.layers = null;
        project(ui, n);
    } else if (action === 'return') {
        layer.paused = false;
        for (const key of axes) {
            if (layer.pose[key] === identity[key] && !layer.tracks.has(key)) continue;
            result.push(playLayer(n, layer, key, identity[key], secs, mode));
        }
        prune(n, name, layer);
        project(ui, n);
    }
    return result;
};

// 预览拖动时间线时，同一检查点会被反复使用。表和配置只读，但每次必须复制轨道和采样值。
const snapshot = state => {
    if (!state) return null;
    const copy = {...state, pose: {...state.pose}, sources: {...state.sources}, tracks: new Map()};
    for (const [axis, track] of state.tracks) copy.tracks.set(axis, {...track});
    return copy;
};

const dispose = n => {
    tracks.clear(n.tracks);
    if (n.layers) {
        for (const layer of n.layers.values()) tracks.clear(layer.tracks);
        n.layers.clear();
        n.layers = null;
    }
    if (n.motion) tracks.clear(n.motion.tracks);
    n.motion = n.pose = n.hitPose = n.releaseSpeed = null;
};

module.exports = {advance, tweenLayer, impulse, catchDrag, layerValue, layerAction, dispose, snapshot};
