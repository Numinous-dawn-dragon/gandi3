const {Rig, keepIn, clamp, LENS} = require('./rig');
const {Figures} = require('./figures');
const {sceneClockOf} = require('../animation/scene-clock');

const MAIN = 'main';
const MAX_VIEWS = 16;
const RECOVER = 1.4; // 一次冲击一秒里退掉多少
const SHAKE = 14; // 冲击满格时晃几个单位
const SHAKE_TURN = 2.5; // 和几度

const hash = (n, seed) => {
    let h = Math.imul(n ^ Math.imul(seed, 374761393), 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 2147483647.5 - 1;
};
/** 平滑噪声，-1 到 1，同一时刻总是同一个值。 */
const noise = (t, seed) => {
    const i = Math.floor(t);
    const f = t - i;
    return hash(i, seed) + (hash(i + 1, seed) - hash(i, seed)) * f * f * (3 - 2 * f);
};
const wrap = degrees => ((degrees + 180) % 360 + 360) % 360 - 180;

/** 一块画面：放在屏幕哪里、什么形状、现在用哪个相机。相机换了从此刻画面在的地方平滑过去。 */
class Screen {
    constructor (id, width, height) {
        this.id = id;
        this.x = 0;
        this.y = 0;
        this.w = width;
        this.h = height;
        this.shape = 'rect';
        this.points = null;
        this.radius = 0;
        this.maskOf = null; // 当蒙版的造型 {target, name}
        this.opacity = 1;
        this.border = 0;
        this.borderColor = '#ffffff';
        this.order = 0;
        this.requests = []; // 排队要用的相机 [{rig, serial}]
        this.live = null;
        this.blend = null;
        this.waiting = 0; // 下一次换相机用几秒过渡
        this.still = {x: 0, y: 0, z: 0, zoom: 1, rotation: 0, tilt: 0, fov: 27, blur: 0, mist: 0, fade: 0.76};
        this.before = {...this.still};
        this.cut = true;
        this.sees = null; // {mode: 'only' | 'not', test}
        this.split = null; // 会合并的分屏，见 CameraManager.split
    }

    get size () {
        return {width: this.w, height: this.h};
    }

    pick () {
        let best = null;
        for (const request of this.requests) {
            if (!best || request.rig.priority > best.rig.priority ||
                (request.rig.priority === best.rig.priority && request.serial > best.serial)) best = request;
        }
        return best && best.rig;
    }

    /** @returns {boolean} 这一步是不是换了相机。 */
    step (dt, solve) {
        const {still} = this;
        Object.assign(this.before, still);
        this.cut = false;
        const rig = this.pick();
        if (!rig) return false;
        const changed = rig !== this.live;
        if (changed && !rig.busy) rig.snap();
        const view = solve(rig, this.size);
        if (changed) {
            const seconds = this.live ? this.waiting : 0;
            this.blend = seconds > 0 ? {
                t: 0, seconds, x: still.x - view.x, y: still.y - view.y,
                zoom: Math.log(still.zoom / view.zoom), rotation: wrap(still.rotation - view.rotation),
                lens: LENS.map(key => still[key] - view[key])
            } : null;
            this.cut = seconds <= 0;
            this.live = rig;
        } else if (this.blend) this.blend.t += dt;
        Object.assign(still, view);
        const {blend} = this;
        if (blend) {
            const t = clamp(blend.t / blend.seconds, 0, 1);
            const left = 1 - t * t * (3 - 2 * t);
            still.x += blend.x * left;
            still.y += blend.y * left;
            still.zoom *= Math.exp(blend.zoom * left);
            still.rotation += blend.rotation * left;
            LENS.forEach((key, i) => { still[key] += blend.lens[i] * left; });
            keepIn(still, rig.limit, this.size);
            if (t >= 1) this.blend = null;
        }
        return changed;
    }

    /** 补帧时画的样子，f 和角色用同一个进度。切镜那一步不补。 */
    present (f) {
        const {before: a, still: b} = this;
        if (this.cut || f >= 1) return {...b};
        const lens = {};
        for (const key of ['z', ...LENS]) lens[key] = a[key] + (b[key] - a[key]) * f;
        return {
            ...lens, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f,
            zoom: a.zoom * (b.zoom / a.zoom) ** f, rotation: a.rotation + wrap(b.rotation - a.rotation) * f
        };
    }
}

/** 用一条过中心、垂直于 (nx, ny) 的直线把 w × h 切开，取背着 (nx, ny) 的那一半，点是 0 到 1、左上角起。 */
const halfOf = (w, h, nx, ny) => {
    const corners = [[-w / 2, h / 2], [w / 2, h / 2], [w / 2, -h / 2], [-w / 2, -h / 2]];
    const out = [];
    corners.forEach((a, i) => {
        const b = corners[(i + 1) % 4];
        const da = a[0] * nx + a[1] * ny;
        const db = b[0] * nx + b[1] * ny;
        if (da <= 0) out.push(a);
        if (da * db < 0) {
            const t = da / (da - db);
            out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
    });
    return out.map(([x, y]) => [x / w + 0.5, 0.5 - y / h]);
};

/**
 * 相机。规则都在这里，积木（extensions/gandi_camera）只是外壳。
 * 没有执行过相机积木的作品什么都不做；停止、点绿旗回到最初的样子。
 */
class CameraManager {
    constructor (runtime) {
        this.runtime = runtime;
        this.clock = sceneClockOf(runtime);
        this.serial = 0;
        this.figures = new Figures(runtime);
        this.reset();
        this._reset = () => this.reset();
        runtime.on('PROJECT_STOP_ALL', this._reset);
        runtime.on('PROJECT_START', this._reset);
        runtime.on('targetWasCreated', (target, source) => {
            const depth = source && this.depths.get(source);
            if (depth) this.setDepth(target, {...depth.spec});
        });
        runtime.on('targetWasRemoved', target => this.depths.delete(target));
    }

    get supported () {
        const {renderer} = this.runtime;
        return Boolean(renderer && renderer.setViews);
    }

    reset () {
        const {renderer} = this.runtime;
        if (this.active && renderer && renderer.setViews) {
            renderer.setViews(null);
            this.figures.reset();
            for (const target of this.depths.keys()) if (target.renderer) renderer.setDrawableDepth(target.drawableID, null);
            for (const target of this.hidden || []) if (target.renderer) renderer.setDrawableSeen(target.drawableID, 0xffffffff);
        }
        this.active = false;
        this.rigs = new Map();
        this.screens = new Map();
        this.depths = new Map(); // 角色 → {spec, since}
        this.hidden = new Set(); // 不是所有画面都看得见的角色
        this.stress = 0;
        this.time = 0;
        this.scene = null;
        this.peeking = null;
        this.borrowed = false;
    }

    /**
     * 编辑器借主画面斜着看一眼：不碰作品的相机，还回去或者一运行就恢复。
     * @param {?{x: number, y: number, z: number, zoom: number, tilt: number}} spec 看哪里、倾斜几度，null 是还回去。
     */
    peek (spec) {
        if (!this.supported) return;
        if (!spec) {
            const {borrowed} = this;
            this.peeking = null;
            this.borrowed = false;
            if (borrowed) this.reset();
            this.runtime.requestRedraw();
            return;
        }
        if (!this.active) {
            this._wake();
            this.borrowed = true;
        }
        this.peeking = {...spec, t: this.peeking ? this.peeking.t : 0, sent: ''};
        this.runtime.requestRedraw();
    }

    // ---- 相机

    /** 叫这个名字的相机，没有就建一个，停在主画面现在看的地方。 */
    rig (name) {
        const key = String(name).trim() || MAIN;
        // 先醒：醒的时候会放好主相机，晚了会把刚建的那个顶掉
        this._wake();
        let rig = this.rigs.get(key);
        if (!rig) {
            rig = new Rig(key);
            const main = this.screens.get(MAIN);
            if (main) Object.assign(rig, {x: main.still.x, y: main.still.y, zoom: main.still.zoom});
            this.rigs.set(key, rig);
        }
        return rig;
    }

    /** 主画面此刻用的相机。 */
    current () {
        this._wake();
        return this.screens.get(MAIN).pick();
    }

    /** 跟着谁。target 是角色，null 是不跟了。 */
    follow (rig, target, weight = 1) {
        rig.targets = target ? [this._targetOf(target, weight)] : [];
        rig.moves.delete('x');
        rig.moves.delete('y');
    }

    addTarget (rig, target, weight) {
        rig.targets = [...rig.targets.filter(item => item.key !== target), this._targetOf(target, weight)];
    }

    removeTarget (rig, target) {
        rig.targets = rig.targets.filter(item => item.key !== target);
    }

    _targetOf (target, weight) {
        // 角色被删掉（克隆体）以后镜头停在原处
        return {key: target, weight, find: () => (this.runtime.getTargetById(target.id) === target ? target : null)};
    }

    /** 画面用这个相机，seconds 秒过渡过去。 */
    use (view, rig, seconds) {
        const screen = this.screen(view);
        screen.requests = screen.requests.filter(request => request.rig !== rig);
        screen.requests.push({rig, serial: ++this.serial});
        screen.waiting = Math.max(0, seconds);
    }

    /** 不用这个相机了，画面回到还在排队的那个。 */
    giveBack (view, rig, seconds) {
        const screen = this.screens.get(view);
        if (!screen || screen.requests.length < 2) return;
        screen.requests = screen.requests.filter(request => request.rig !== rig);
        screen.waiting = Math.max(0, seconds);
    }

    punch (amount) {
        this._wake();
        this.stress = clamp(this.stress + amount, 0, 1);
    }

    // ---- 画面

    screen (id) {
        const key = String(id).trim() || MAIN;
        this._wake();
        let screen = this.screens.get(key);
        if (!screen && this.screens.size < MAX_VIEWS) {
            screen = new Screen(key, ...this._stageSize());
            screen.order = ++this.serial;
            this.screens.set(key, screen);
        }
        return screen || this.screens.get(MAIN);
    }

    removeScreen (id) {
        if (id !== MAIN) this.screens.delete(id);
    }

    /** 分屏。kind：left 左右，top 上下，merge 走近时合成一个，off 不分。 */
    split (kind, rigs) {
        this._wake();
        const [width, height] = this._stageSize();
        const count = kind === 'off' || rigs.length < 2 ? 1 : Math.min(4, rigs.length);
        // 换一种分法时画面还是那几块，看得见谁这些设置留着
        for (let i = 2; i <= 4; i++) if (i > count) this.screens.delete(`分屏${i}`);
        const main = this.screens.get(MAIN);
        main.split = null;
        if (count === 1) {
            Object.assign(main, {x: 0, y: 0, w: width, h: height, shape: 'rect', points: null});
            return;
        }
        const screens = rigs.slice(0, 4).map((rig, i) => {
            const screen = i === 0 ? main : this.screen(`分屏${i + 1}`);
            this.use(screen.id, rig, 0);
            return Object.assign(screen, {x: 0, y: 0, w: width, h: height, shape: 'rect', points: null, asleep: false});
        });
        if (kind === 'merge') {
            main.split = {pair: screens.slice(0, 2), apart: false};
            return;
        }
        const n = screens.length;
        screens.forEach((screen, i) => {
            const place = (columns, rows, column, row) => Object.assign(screen, {
                w: width / columns, h: height / rows, x: (column + 0.5) * width / columns - width / 2, y: height / 2 - (row + 0.5) * height / rows
            });
            if (n === 4) place(2, 2, i % 2, i >> 1);
            else if (kind === 'top') place(1, n, 0, i);
            else place(n, 1, i, 0);
        });
    }

    // ---- 跟随层

    /** 角色跟着镜头走几成，null 是正常跟着世界。spec 见渲染器的 setDrawableDepth，再加 speedX、speedY（每秒自己走多少）。 */
    setDepth (target, spec) {
        this._wake();
        if (spec) this.depths.set(target, {spec, since: this.time, sent: ''});
        else {
            this.depths.delete(target);
            if (this.supported && target.renderer) this.runtime.renderer.setDrawableDepth(target.drawableID, null);
        }
    }

    _sendDepths () {
        const {renderer} = this.runtime;
        // 背景默认铺在每个画面后面不动，不然镜头一走就露出底色。舞台自己设过的听它的
        const stage = this.runtime.getForegroundStage && this.runtime.getForegroundStage();
        if (stage && !this.depths.has(stage)) this.depths.set(stage, {spec: {moveX: 0, moveY: 0, lens: 0}, since: this.time, sent: ''});
        for (const [target, depth] of this.depths) {
            if (!target.renderer || target.drawableID === null) continue;
            const {speedX = 0, speedY = 0, ...rest} = depth.spec;
            const t = this.time - depth.since;
            const moving = speedX !== 0 || speedY !== 0;
            const sent = moving ? '' : `${target.drawableID}`;
            if (!moving && depth.sent === sent) continue;
            depth.sent = sent;
            // 自己走的各占一层，不和别人共用
            renderer.setDrawableDepth(target.drawableID, moving ?
                {...rest, driftX: speedX * t, driftY: speedY * t, group: `${speedX},${speedY},${depth.since}`} : rest);
        }
    }

    // ---- 每一步

    /** 物理、动画、跟随都算完之后，画之前。 */
    step () {
        if (!this.active) return;
        const {runtime} = this;
        const scene = runtime.scenes && runtime.scenes.currentId;
        const dt = Math.min(0.1, this.clock.realDelta());
        this.time += dt;
        this.stress = Math.max(0, this.stress - dt * RECOVER);
        // 换了场景：直接到位，不从上一个场景平移过来
        if (scene !== this.scene) {
            this.scene = scene;
            for (const rig of this.rigs.values()) rig.snap();
        }
        const solved = new Map(); // 两块画面用同一个相机时只往前走一次
        const solve = (rig, size) => {
            if (!solved.has(rig)) solved.set(rig, {...rig.solve(dt, size)});
            return solved.get(rig);
        };
        for (const rig of this.rigs.values()) rig.busy = [...this.screens.values()].some(screen => screen.live === rig);
        const changed = [];
        for (const screen of this.screens.values()) if (screen.step(dt, solve)) changed.push(screen);
        this._merge();
        if (this.supported) {
            this._sendDepths();
            this._sendSeen();
            if (this.peeking) this.peeking.t += dt;
            if (this.peeking || [...this.screens.values()].some(({still}) => still.tilt > 0)) this._stand(dt);
            this.present(1);
        }
        for (const {id, live} of changed) {
            runtime.startHats('gandiCamera_whenCut', null, null, {gandiCamera: {view: id, camera: live.name}});
        }
    }

    /** 有画面斜着看：角色站起来，镜头跟着脚下的地面高低走。 */
    _stand (dt) {
        const {renderer} = this.runtime;
        this.figures.sync();
        for (const {still, live, cut} of this.screens.values()) {
            const spots = live ? live.targets.map(({find}) => find()).filter(Boolean) : [];
            const heights = spots.map(({x, y}) => renderer.groundAt(x, y + 0.05));
            const height = heights.length > 0 ? heights.reduce((sum, n) => sum + n, 0) / heights.length : 0;
            still.z = cut ? height : still.z + (height - still.z) * (1 - Math.exp(-5 * dt));
        }
    }

    /** 会合并的分屏：两人走远时沿连线的垂直方向切开，走近时两个镜头重合成一个。 */
    _merge () {
        const main = this.screens.get(MAIN);
        const pair = main.split && main.split.pair;
        if (!pair || !pair.every(screen => this.screens.get(screen.id) === screen)) return;
        const [a, b] = pair.map(screen => screen.still);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const far = Math.hypot(dx, dy) || 1;
        const [nx, ny] = [dx / far, dy / far];
        const keep = Math.min(main.w, main.h) / 4 / Math.max(a.zoom, 0.05); // 分开后每人离画面中心多远
        const shift = Math.min(far / 2, keep);
        main.split.apart = far > keep * 2;
        a.x += nx * shift;
        a.y += ny * shift;
        b.x -= nx * shift;
        b.y -= ny * shift;
        const [first, second] = pair;
        Object.assign(second, {x: first.x, y: first.y, w: first.w, h: first.h, shape: 'polygon', points: halfOf(first.w, first.h, -nx, -ny)});
        second.asleep = !main.split.apart;
    }

    /** 交给渲染器画。f 是补帧的进度。 */
    present (f) {
        if (!this.active || !this.supported) return;
        if (this.peeking) {
            this._presentPeek();
            return;
        }
        const force = this.stress * this.stress;
        const t = this.time * 18;
        const shown = [...this.screens.values()].filter(screen => screen.live && !screen.asleep).sort((a, b) => a.order - b.order);
        // 主画面在最下面
        shown.sort((a, b) => Number(b.id === MAIN) - Number(a.id === MAIN));
        this.runtime.renderer.setViews(shown.map(screen => {
            const view = screen.present(f);
            return {
                id: screen.id, bit: screen.bit, x: screen.x, y: screen.y, w: screen.w, h: screen.h, shape: screen.shape, points: screen.points,
                radius: screen.radius, maskSkin: this._maskSkin(screen), opacity: screen.opacity, border: screen.border, borderColor: screen.borderColor,
                camera: {
                    x: view.x, y: view.y, zoom: view.zoom, rotation: (view.rotation + noise(t, 3) * force * SHAKE_TURN) * Math.PI / 180,
                    shakeX: noise(t, 1) * force * SHAKE / view.zoom, shakeY: noise(t, 2) * force * SHAKE / view.zoom,
                    tilt: view.tilt * Math.PI / 180, fov: view.fov * Math.PI / 180, z: view.z, blur: view.blur, mist: view.mist, fade: view.fade,
                    keep: view.tilt > 0 ? screen.live.targets.map(({key}) => key.drawableID).filter(id => typeof id === 'number') : []
                }
            };
        }));
    }

    _presentPeek () {
        const {renderer} = this.runtime;
        const [w, h] = this._stageSize();
        const {x, y, z, zoom, tilt, t} = this.peeking;
        // 从平面慢慢倒下来，看得出是镜头在动
        const k = clamp(t / 0.6, 0, 1);
        const ground = renderer.groundAt ? renderer.groundAt(x, y + 0.05) : 0;
        // 停住以后不用每帧交一次，不然编辑时舞台一直在重画
        const sent = `${k},${ground},${w},${h}`;
        if (sent === this.peeking.sent) return;
        this.peeking.sent = sent;
        renderer.setViews([{
            id: MAIN, bit: 0, x: 0, y: 0, w, h, shape: 'rect', points: null, radius: 0, maskSkin: null, opacity: 1, border: 0, borderColor: '#ffffff',
            camera: {
                x, y, zoom, rotation: 0, shakeX: 0, shakeY: 0, tilt: tilt * k * k * (3 - 2 * k) * Math.PI / 180, fov: 27 * Math.PI / 180, z: z + ground,
                blur: 0, mist: 0, fade: 0, keep: []
            }
        }]);
    }

    _maskSkin ({maskOf}) {
        if (!maskOf) return null;
        const costume = maskOf.target.getCostumes()[maskOf.target.getCostumeIndexByName(maskOf.name)];
        return costume && typeof costume.skinId === 'number' ? costume.skinId : null;
    }

    /** 每块画面看得见谁：角色的可见层掩码，一位一块画面。 */
    _sendSeen () {
        const {renderer, targets} = this.runtime;
        let bit = 0;
        const picky = [];
        for (const screen of this.screens.values()) {
            screen.bit = screen.id === MAIN ? 0 : ++bit;
            if (screen.sees) picky.push(screen);
        }
        if (picky.length === 0 && this.hidden.size === 0) return;
        const hidden = new Set();
        for (const target of targets) {
            if (target.isStage || !target.renderer || target.drawableID === null) continue;
            let bits = 0xffffffff;
            for (const {sees, bit: at} of picky) {
                const hit = sees.test(target);
                if (sees.mode === 'only' ? !hit : hit) bits &= ~(1 << at);
            }
            if (bits !== -1 && bits !== 0xffffffff) hidden.add(target);
            else if (!this.hidden.has(target)) continue;
            renderer.setDrawableSeen(target.drawableID, bits >>> 0);
        }
        this.hidden = hidden;
    }

    // ---- 坐标

    /** 屏幕上的点（舞台坐标）对着世界的哪里 {id, x, y}。没用相机就是它自己。 */
    toWorld (x, y) {
        if (!this.active || !this.supported) return {id: MAIN, x, y};
        return this.runtime.renderer.lookAt(x, y) || {id: MAIN, x, y};
    }

    /** 世界里的点在主画面的哪里。 */
    toScreen (x, y) {
        const main = this.active && this.screens.get(MAIN);
        if (!main) return [x, y];
        const {renderer} = this.runtime;
        if (main.still.tilt > 0 && renderer && renderer.screenOf) return renderer.screenOf(x, y) || [NaN, NaN];
        const {x: cx, y: cy, zoom, rotation} = main.still;
        const c = Math.cos(rotation * Math.PI / 180) * zoom;
        const s = Math.sin(rotation * Math.PI / 180) * zoom;
        return [main.x + (x - cx) * c + (y - cy) * s, main.y + (y - cy) * c - (x - cx) * s];
    }

    /** 主画面盖住的世界范围 [左, 下, 右, 上]。 */
    bounds () {
        const [width, height] = this._stageSize();
        const main = this.active && this.screens.get(MAIN);
        if (!main) return [-width / 2, -height / 2, width / 2, height / 2];
        const {x, y, zoom, rotation, tilt} = main.still;
        const {renderer} = this.runtime;
        if (tilt > 0 && renderer && renderer.corners) {
            const corners = renderer.corners();
            return [0, 1].map(k => Math.min(...corners.map(p => p[k]))).concat([0, 1].map(k => Math.max(...corners.map(p => p[k]))));
        }
        const c = Math.abs(Math.cos(rotation * Math.PI / 180));
        const s = Math.abs(Math.sin(rotation * Math.PI / 180));
        const w = (main.w * c + main.h * s) / 2 / zoom;
        const h = (main.w * s + main.h * c) / 2 / zoom;
        return [x - w, y - h, x + w, y + h];
    }

    /**
     * 鼠标对这个角色来说在哪：跟着世界走的看世界坐标，固定在屏幕上的看屏幕坐标。
     * @returns {?Array<number>} 没用相机是 null，照原来的读。
     */
    mouseFor (target) {
        if (!this.active || !this.supported) return null;
        const {mouse} = this.runtime.ioDevices;
        const x = mouse.getScratchX();
        const y = mouse.getScratchY();
        const depth = this.depths.get(target);
        if (depth && depth.spec.screen) return [x, y];
        const spot = this.toWorld(x, y);
        return [spot.x, spot.y];
    }

    // ---- 内部

    _stageSize () {
        return [this.runtime.stageWidth || 480, this.runtime.stageHeight || 360];
    }

    /** 第一次用到相机：主画面配上主相机，看着原来的地方。 */
    _wake () {
        // 作品自己用上了，预览收起时不能把它的相机一起清掉
        this.borrowed = false;
        if (this.active) return;
        this.active = true;
        this.scene = this.runtime.scenes && this.runtime.scenes.currentId;
        const main = new Screen(MAIN, ...this._stageSize());
        this.screens.set(MAIN, main);
        const rig = new Rig(MAIN);
        this.rigs.set(MAIN, rig);
        main.requests.push({rig, serial: ++this.serial});
        this.runtime.requestRedraw();
    }
}

module.exports = {CameraManager, MAIN};
