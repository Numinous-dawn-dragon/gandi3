/**
 * 一个相机：跟着谁、死区、阻尼、前视、缩放、边界。纯计算，不碰渲染器。
 * 阻尼按微分方程的精确解走，所以跟随的手感不随帧率变。
 */
const LN10 = Math.log(10);
const SOFTEN = 0.25; // 前视用的速度平滑多久
const TURN = Math.PI / 180;

/** 镜头的样子，直接照着设的来，不用追。 */
const LENS = ['tilt', 'fov', 'blur', 'mist', 'fade'];

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const beyond = (distance, half) => (distance > half ? distance - half : distance < -half ? distance + half : 0);

/** 目标从差 before 走到差 after 的这段时间里一直在追，走完还差多少。 */
const chase = (before, after, damp, dt) => {
    if (damp <= 0) return 0;
    if (dt <= 0) return after;
    const k = LN10 / damp;
    const lag = (after - before) / dt / k;
    return lag + (before - lag) * Math.exp(-k * dt);
};

/** 画面在世界里占的半宽、半高，转过之后取外接框。 */
const reachOf = ({width, height}, zoom, rotation) => {
    const c = Math.abs(Math.cos(rotation * TURN));
    const s = Math.abs(Math.sin(rotation * TURN));
    const w = width / 2 / zoom;
    const h = height / 2 / zoom;
    return [w * c + h * s, w * s + h * c];
};

/** 夹进活动范围。范围比画面还小时居中。 */
const keepIn = (view, limit, size) => {
    if (!limit) return view;
    const [w, h] = reachOf(size, view.zoom, view.rotation);
    const [left, bottom, right, top] = limit;
    view.x = right - left <= w * 2 ? (left + right) / 2 : clamp(view.x, left + w, right - w);
    view.y = top - bottom <= h * 2 ? (bottom + top) / 2 : clamp(view.y, bottom + h, top - h);
    return view;
};

class Rig {
    constructor (name) {
        this.name = name;
        this.x = 0;
        this.y = 0;
        this.zoom = 1;
        this.rotation = 0;
        this.offsetX = 0;
        this.offsetY = 0;
        this.deadX = 0; // 占画面的几成
        this.deadY = 0;
        this.damp = 0; // 追上九成要几秒
        this.look = 0; // 往前看几秒之后的位置
        this.minZoom = 0; // 大于 0 时按目标自动缩放
        this.maxZoom = 0;
        this.margin = 60;
        this.priority = 0;
        // 斜着看：倾斜几度、视野几度、远近虚化和雾各几成
        this.tilt = 0;
        this.fov = 27;
        this.blur = 0;
        this.mist = 0;
        this.fade = 0.76; // 挡住目标的东西变透几成
        this.limit = null; // [左, 下, 右, 上]
        this.targets = []; // [{key, weight, find}]，find() 返回 {x, y} 或 null
        this.moves = new Map(); // 属性 → 正在进行的渐变 {from, to, t, seconds}
        this.view = {x: 0, y: 0, zoom: 1, rotation: 0, tilt: 0, fov: 27, blur: 0, mist: 0, fade: 0.76};
        this.fresh = true;
        this.aim = [0, 0];
        this.last = [0, 0];
        this.speed = [0, 0];
    }

    /** 下一次求解直接到位，不追。 */
    snap () {
        this.fresh = true;
    }

    /** 用几秒把一个属性变过去。 */
    ease (key, to, seconds) {
        if (seconds > 0) this.moves.set(key, {from: this[key], to, t: 0, seconds});
        else {
            this.moves.delete(key);
            this[key] = to;
        }
    }

    _step (dt) {
        for (const [key, move] of this.moves) {
            move.t += dt;
            const t = clamp(move.t / move.seconds, 0, 1);
            const k = t * t * (3 - 2 * t);
            // 缩放按倍数走，放大和缩小一样匀
            this[key] = key === 'zoom' ? move.from * (move.to / move.from) ** k : move.from + (move.to - move.from) * k;
            if (t >= 1) this.moves.delete(key);
        }
    }

    _spots () {
        const spots = [];
        for (const {find, weight} of this.targets) {
            const spot = find();
            if (spot && weight > 0 && Number.isFinite(spot.x) && Number.isFinite(spot.y)) spots.push([spot.x, spot.y, weight]);
        }
        return spots;
    }

    _zoomFor (spots, size) {
        if (!(this.maxZoom > 0) || spots.length < 2) return this.zoom;
        const xs = spots.map(spot => spot[0]);
        const ys = spots.map(spot => spot[1]);
        const wide = Math.max(...xs) - Math.min(...xs) + this.margin * 2;
        const tall = Math.max(...ys) - Math.min(...ys) + this.margin * 2;
        return clamp(Math.min(size.width / wide, size.height / tall), this.minZoom || 0.05, this.maxZoom);
    }

    /**
     * 往前走 dt 秒。
     * @param {number} dt 秒。
     * @param {{width: number, height: number}} size 画面有多大，舞台单位。
     */
    solve (dt, size) {
        this._step(dt);
        const {view} = this;
        const spots = this._spots();
        let [tx, ty] = [this.x, this.y];
        if (spots.length > 0) {
            const total = spots.reduce((sum, spot) => sum + spot[2], 0);
            tx = spots.reduce((sum, spot) => sum + spot[0] * spot[2], 0) / total;
            ty = spots.reduce((sum, spot) => sum + spot[1] * spot[2], 0) / total;
        }
        tx += this.offsetX;
        ty += this.offsetY;
        const zoom = this._zoomFor(spots, size);
        view.rotation = this.rotation;
        for (const key of LENS) view[key] = this[key];
        // 没有目标时位置就是设的那个，不用追
        if (this.fresh || spots.length === 0) {
            this.fresh = false;
            Object.assign(view, {x: tx, y: ty, zoom});
            this.aim = [tx, ty];
            this.last = [tx, ty];
            this.speed = [0, 0];
        } else if (dt > 0) {
            this._follow(tx, ty, zoom, dt, size);
        }
        keepIn(view, this.limit, size);
        if (spots.length > 0) {
            // 停止跟随时从这里接着，不会跳回老位置
            this.x = view.x;
            this.y = view.y;
        }
        return view;
    }

    _follow (tx, ty, zoom, dt, size) {
        const {view, speed, last, aim} = this;
        const gap = Math.log(zoom / view.zoom);
        view.zoom = zoom / Math.exp(chase(gap, gap, this.damp, dt));
        const blend = 1 - Math.exp(-LN10 * dt / SOFTEN);
        speed[0] += ((tx - last[0]) / dt - speed[0]) * blend;
        speed[1] += ((ty - last[1]) / dt - speed[1]) * blend;
        this.last = [tx, ty];
        const ahead = [size.width, size.height].map((n, k) => clamp(speed[k] * this.look, -n / 4, n / 4));
        const next = [tx + ahead[0], ty + ahead[1]];
        // 死区按画面的横竖算，镜头转了也对
        const c = Math.cos(view.rotation * TURN);
        const s = Math.sin(view.rotation * TURN);
        const half = [this.deadX * size.width / 2 / view.zoom, this.deadY * size.height / 2 / view.zoom];
        const turned = ([x, y]) => [(x - view.x) * c + (y - view.y) * s, (y - view.y) * c - (x - view.x) * s];
        const before = turned(aim);
        const after = turned(next);
        const [mx, my] = after.map((distance, k) => {
            const now = beyond(distance, half[k]);
            return now - chase(beyond(before[k], half[k]), now, this.damp, dt);
        });
        view.x += mx * c - my * s;
        view.y += mx * s + my * c;
        this.aim = next;
    }
}

module.exports = {Rig, keepIn, clamp, LENS};
