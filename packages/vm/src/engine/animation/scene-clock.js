/**
 * 按场景的引擎时钟：光照、粒子、物理、动画读同一个时间。
 *
 * 这是 gandi-engine 的 `fx-core/src/scene-clock.js` 的一份拷贝：引擎扩展是单独打的包，拿不到 VM 的模块，
 * VM 也不能反过来引用扩展。两份用同一个全局 Symbol 挂在 runtime 上，谁先要谁建，后来的拿到的是同一个对象，
 * 所以不会有两个起点不同的钟。规矩（改一边要改另一边）：
 *
 *  - 走的是真实流逝的时间，一步最多算十分之一秒；
 *  - 作品暂停时不走（VM 暂停时没有 BEFORE_EXECUTE）；
 *  - 场景暂停时那个场景不走；场景不在场上时不走。
 */

const KEY = Symbol.for('gandi.engine.sceneClock');
const MAX_STEP = 0.1;

const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());

const createClock = runtime => {
    const times = new WeakMap();
    const bare = {t: 0, dt: 0, at: 0};
    let last = null;
    let step = 0;

    const entry = stage => {
        if (!stage) return bare;
        let e = times.get(stage);
        if (!e) {
            e = {t: 0, dt: 0, at: 0};
            times.set(stage, e);
        }
        return e;
    };
    const advance = (e, d) => {
        e.realDt = d;
        e.real = (e.real || 0) + d;
        const held = Math.min(d, e.hold || 0);
        e.hold = Math.max(0, (e.hold || 0) - held);
        e.dt = Math.min(MAX_STEP, d - held) * (e.rate === undefined ? 1 : e.rate);
        e.t += e.dt;
        e.at = step;
    };
    const deltaOf = e => (e.at === step ? e.dt : 0);
    const foreground = () => {
        if (typeof runtime.getForegroundStage === 'function') {
            const s = runtime.getForegroundStage();
            if (s) return s;
        }
        return typeof runtime.getTargetForStage === 'function' ? runtime.getTargetForStage() : null;
    };
    const stageOf = target => {
        const s = target && typeof runtime.getStageForTarget === 'function' ? runtime.getStageForTarget(target) : null;
        return s || (typeof runtime.getTargetForStage === 'function' ? runtime.getTargetForStage() : null);
    };

    const tick = () => {
        const now = nowMs();
        const dt = last === null ? 0 : Math.max(0, (now - last) / 1000);
        last = now;
        step++;
        advance(bare, dt);
        const scenes = runtime.scenes;
        const list = scenes && Array.isArray(scenes.scenes) ? scenes.scenes : null;
        let any = false;
        if (list) {
            for (const scene of list) {
                if (!scene || scene.state !== 'live') continue;
                let stage = null;
                try {
                    stage = scenes.stageOfScene(scene);
                } catch (e) {
                    stage = null;
                }
                if (!stage) continue;
                any = true;
                advance(entry(stage), scene.paused ? 0 : dt);
            }
        }
        if (!any) {
            const stage = foreground();
            if (stage) advance(entry(stage), dt);
        }
    };
    const shake = () => {
        const renderer = runtime.renderer;
        if (!renderer || !renderer.updateWorldShake) return;
        const e = entry(foreground());
        const t = (e.real || 0) - e.start;
        if (t >= 0 && t < e.duration) {
            const a = e.amplitude * Math.pow(1 - (t / e.duration), 2);
            renderer.updateWorldShake(a * Math.cos(t * 79), a * Math.sin(t * 103));
        } else if (renderer._worldShake) {
            renderer.updateWorldShake(0, 0);
        }
    };
    const controls = new Set();
    const control = stage => {
        const e = entry(stage || foreground());
        controls.add(e);
        return e;
    };
    const reset = () => {
        for (const e of controls) {
            e.hold = 0;
            e.rate = 1;
            e.duration = 0;
        }
        controls.clear();
        shake();
    };
    const pause = () => {
        last = null;
    };
    runtime.on('BEFORE_EXECUTE', tick);
    runtime.on('AFTER_EXECUTE', shake);
    runtime.on('PROJECT_STOP_ALL', reset);
    runtime.on('PROJECT_RUN_PAUSE', pause);

    const clock = {
        realNow: stage => entry(stage || foreground()).real || 0,
        realDelta: stage => {
            const e = entry(stage || foreground());
            return e.at === step ? e.realDt || 0 : 0;
        },
        rate: stage => {
            const e = entry(stage || foreground());
            return e.rate === undefined ? 1 : e.rate;
        },
        remaining: stage => entry(stage || foreground()).hold || 0,
        setRate: (stage, rate) => {
            control(stage).rate = Math.max(0, Math.min(4, Number.isFinite(rate) ? rate : 1));
        },
        freeze: (stage, seconds) => {
            const e = control(stage);
            e.hold = seconds > 0 ? Math.max(e.hold || 0, Math.min(60, seconds)) : 0;
        },
        shake: (stage, amplitude, seconds) => {
            const e = control(stage);
            e.start = e.real || 0;
            e.amplitude = Math.min(1000, Math.max(0, Number(amplitude) || 0));
            e.duration = Math.min(60, Math.max(0, Number(seconds) || 0));
        },
        now: stage => entry(stage || foreground()).t,
        delta: stage => deltaOf(entry(stage || foreground())),
        nowFor: target => entry(stageOf(target)).t,
        deltaFor: target => deltaOf(entry(stageOf(target))),
        get step () {
            return step;
        },
        dispose () {
            runtime.off('BEFORE_EXECUTE', tick);
            runtime.off('AFTER_EXECUTE', shake);
            runtime.off('PROJECT_STOP_ALL', reset);
            runtime.off('PROJECT_RUN_PAUSE', pause);
            reset();
            if (runtime[KEY] === clock) delete runtime[KEY];
        }
    };
    return clock;
};

/**
 * 这个 runtime 的场景时钟（一个 runtime 共用一份）。
 * @param {Runtime} runtime 运行时
 * @returns {object} 时钟
 */
const sceneClockOf = runtime => {
    let clock = runtime[KEY];
    if (!clock) {
        clock = createClock(runtime);
        Object.defineProperty(runtime, KEY, {value: clock, configurable: true, enumerable: false, writable: true});
    }
    return clock;
};

module.exports = {sceneClockOf};
