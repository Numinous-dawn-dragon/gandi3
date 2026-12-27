/** 镜头在 (x, y)、放大 zoom 倍、转了 rotation 时，世界 → 裁剪空间的 [a, b, c, d, tx, ty]。 */
const looking = (x, y, zoom, rotation, width, height) => {
    const cos = Math.cos(rotation) * zoom;
    const sin = Math.sin(rotation) * zoom;
    const sx = 2 / width;
    const sy = 2 / height;
    return [cos * sx, -sin * sy, sin * sx, cos * sy, -(cos * x + sin * y) * sx, (sin * x - cos * y) * sy];
};

/** 上面那种矩阵反过来：画面里的一点（-1 到 1，y 向上）对着哪里。 */
export const invert = ([a, b, c, d, tx, ty], u, v) => {
    const det = a * d - b * c;
    return [(d * (u - tx) - c * (v - ty)) / det, (a * (v - ty) - b * (u - tx)) / det];
};

/**
 * 世界里的一片 [左, 下, 右, 上] 在目标上占哪些像素 [x, y, 宽, 高]，一个都不占是 null。
 * @param {Array<number>} matrix 世界到裁剪空间，目标的 y 朝下时已经翻过来。
 * @param {Array<number>} area 画面在目标上的 [x, y, 宽, 高]。
 */
export const trimmed = ([a, b, c, d, tx, ty], [left, bottom, right, top], [ax, ay, width, height]) => {
    const spots = [[left, bottom], [right, bottom], [left, top], [right, top]];
    const xs = spots.map(([x, y]) => Math.round((a * x + c * y + tx + 1) / 2 * width));
    const ys = spots.map(([x, y]) => Math.round((b * x + d * y + ty + 1) / 2 * height));
    const [x0, x1] = [Math.max(0, Math.min(...xs)), Math.min(width, Math.max(...xs))];
    const [y0, y1] = [Math.max(0, Math.min(...ys)), Math.min(height, Math.max(...ys))];
    return x1 > x0 && y1 > y0 ? [ax + x0, ay + y0, x1 - x0, y1 - y0] : null;
};

/**
 * 镜头：看世界的哪里。画面（View）：哪个镜头看哪个世界，放在屏幕的哪一块。
 * 分屏、小地图、画中画就是多几个画面，走的是同一段绘制代码。
 */
export class Camera {
    constructor (width, height) {
        this.x = 0;
        this.y = 0;
        this.zoom = 1;
        this.rotation = 0;
        this.width = width;
        this.height = height;
        this.mask = 0xffffffff; // 看得见哪些可见层
        this.shakeX = 0; // 只作用在画面上，不影响瞄准换算
        this.shakeY = 0;
        this.jolt = [0, 0]; // 震屏的偏移，屏幕上的舞台单位；几个镜头共用一份
        // 斜着看：tilt 是从正上方倒下来多少（弧度），0 就是普通的平面画面。下面几个只有斜着看时才有用
        this.tilt = 0;
        this.fov = 27 * Math.PI / 180;
        this.z = 0; // 看着的那一点离地多高
        this.blur = 0; // 远近虚化，0 到 1
        this.mist = 0; // 远处的雾，0 到 1
        this.fade = 0.76; // 挡住 keep 的东西变透几成
        this.keep = []; // 这几个角色被挡住时，挡着的东西变透
        this.matrix = null; // 直接给定的 [a, b, c, d, tx, ty]，有它就不看位置、缩放、旋转
    }

    /**
     * 世界 → 裁剪空间的 2×3 仿射，写成 [a, b, c, d, tx, ty]。
     * @param {boolean} shaken 带不带震动。
     */
    transform (shaken = true) {
        if (this.matrix) return this._jolted([...this.matrix], shaken);
        return this._jolted(looking(this.x + (shaken ? this.shakeX : 0), this.y + (shaken ? this.shakeY : 0),
            this.zoom, this.rotation, this.width, this.height), shaken);
    }

    _jolted (matrix, shaken) {
        if (shaken) {
            matrix[4] += this.jolt[0] * 2 / this.width;
            matrix[5] += this.jolt[1] * 2 / this.height;
        }
        return matrix;
    }

    /** 镜头的位置、缩放、旋转。矩阵是外面直接给的就反推出来。 */
    pose () {
        const {matrix, x, y, zoom, rotation, width, height} = this;
        if (!matrix) return {x, y, zoom, rotation};
        const [px, py] = invert(matrix, 0, 0);
        const cos = matrix[0] * width / 2;
        const sin = -matrix[1] * height / 2;
        return {x: px, y: py, zoom: Math.hypot(cos, sin), rotation: Math.atan2(sin, cos)};
    }

    /** 某一层看到的样子，见 World.depths。 */
    depth ({moveX, moveY, lens, driftX, driftY}, shaken = true) {
        const {home = [0, 0]} = this;
        const {x, y, zoom, rotation} = this.pose();
        const sx = shaken ? this.shakeX : 0;
        const sy = shaken ? this.shakeY : 0;
        return this._jolted(looking(home[0] + (x + sx - home[0]) * moveX - driftX, home[1] + (y + sy - home[1]) * moveY - driftY,
            zoom ** lens, rotation * lens, this.width, this.height), shaken);
    }

    /** 画这个角色时用的矩阵：固定在屏幕上的、在某一层的各不一样。 */
    through (world, id, shaken = true) {
        if (world.isPinned(id)) return this.pinned();
        const depth = world.depthOf(id);
        return depth ? this.depth(depth, shaken) : this.transform(shaken);
    }

    get tilted () {
        return this.tilt > 1e-3 && !this.matrix;
    }

    /** 固定在屏幕上的角色用的：镜头停在原点、原大、不转、不震时的样子。 */
    pinned () {
        const {home = [0, 0]} = this;
        return [2 / this.width, 0, 0, 2 / this.height, -home[0] * 2 / this.width, -home[1] * 2 / this.height];
    }

    /** 画面里的一点（-1 到 1，y 向上）对着世界的哪里。 */
    unproject (u, v) {
        return invert(this.transform(false), u, v);
    }
}

export class View {
    /**
     * @param {World} world 看哪个世界。
     * @param {Camera} camera 用哪个镜头。
     * @param {Array<number>} rect 屏幕上的 [x, y, 宽, 高]，0 到 1，左上角起。
     */
    constructor (world, camera, rect = [0, 0, 1, 1]) {
        this.world = world;
        this.camera = camera;
        this.rect = rect;
        this.effects = []; // 画完之后整个画面再过这几叠着色器，见 Material
        this.plain = false; // 不受光：界面
        this.lit = false; // 画进一张图时要不要受光；直接画到屏幕上的总是受光
        this.background = null; // [r, g, b, a]，null 就叠在已有画面上
        this.without = ''; // 不画哪个图层组
        this.cut = null; // {row, above} 只画排在 row 下面的，或者从它起往上的
    }

    /**
     * 这个画面要画哪几段，从后到前。
     * @param {Map} plans 图层组 → World.plan 的结果。
     * @returns {Array<[string, object]>} [图层组, 一段]。
     */
    runs (plans) {
        const {cut} = this;
        const found = [];
        let past = false; // 分界线过了没有
        for (const [name, {order, runs}] of plans) {
            if (order.count === 0 || name === this.without) continue;
            const at = cut && !past ? order.list.indexOf(cut.row, order.head) : -1;
            for (const run of runs) {
                const end = run.from + run.count;
                const split = !cut ? end : at < 0 ? (past ? run.from : end) : Math.max(run.from, Math.min(end, at));
                const [from, to] = cut && cut.above ? [split, end] : [run.from, split];
                if (to > from) found.push([name, from === run.from && to === end ? run : {...run, from, count: to - from}]);
            }
            past = past || at >= 0;
        }
        return found;
    }

    /** 在 width × height 的目标上占哪些像素 [x, y, 宽, 高]，左上角起；一个像素都没有是 null。 */
    area (width, height) {
        const left = Math.max(0, Math.round(this.rect[0] * width));
        const top = Math.max(0, Math.round(this.rect[1] * height));
        const right = Math.min(width, Math.round((this.rect[0] + this.rect[2]) * width));
        const bottom = Math.min(height, Math.round((this.rect[1] + this.rect[3]) * height));
        return right > left && bottom > top ? [left, top, right - left, bottom - top] : null;
    }
}
