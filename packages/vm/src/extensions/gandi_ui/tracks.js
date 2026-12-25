const {sample} = require('./curves');
const {num, defaults} = require('./schema');

// 一个通道只持有一条在播轨道。等待积木持有原句柄，因此替换和删除都要先结束旧句柄。
const stop = (tracks, key, result = 'stopped') => {
    const track = tracks.get(key);
    if (!track) return;
    tracks.delete(key);
    track.done = true;
    track.result = result;
    track.end = null;
    track.velocity = 0;
};

const clear = tracks => {
    for (const key of tracks.keys()) stop(tracks, key, 'removed');
};

const step = (track, dt) => {
    track.elapsed += dt;
    sample(track.spec, track.elapsed / 1000, track);
    if (track.done) track.result = 'finished';
};

const play = (tracks, key, from, to, seconds, mode, params, options, end) => {
    const old = tracks.get(key);
    const duration = Math.max(0, num(seconds));
    const delay = Math.max(0, num(options?.delay));
    const spring = num(options?.spring ?? params.spring ?? defaults.spring);
    const frequency = num(options?.frequency ?? params.frequency ?? defaults.frequency);
    const damping = num(options?.damping ?? params.damping ?? defaults.damping);
    const p = old?.spec;
    if (p && to === p.to && duration === p.duration && delay === p.delay && mode === p.easing &&
        spring === p.spring && frequency === p.frequency && damping === p.damping && options?.velocity === undefined) return old;
    const spec = {from, to, duration, delay, easing: mode, spring, frequency, damping};
    if (old) {
        spec.velocity = old.velocity;
        stop(tracks, key, 'replaced');
    }
    if (options?.velocity !== undefined) spec.velocity = num(options.velocity);
    const track = {spec, from, to, mode, duration: duration * 1000, elapsed: -delay * 1000, end};
    tracks.set(key, track);
    step(track, 0);
    return track;
};

module.exports = {play, stop, step, clear};
