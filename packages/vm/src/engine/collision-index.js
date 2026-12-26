/**
 * 形状碰撞索引：宽相（谁可能碰谁）+ 位姿缓存（形状现在在舞台的哪儿）。
 *
 * 为什么要有它：像素版 `touching sprite?` 是 O(n²) 的 —— 每个克隆体每帧问一次，每次
 * 都把「那个角色的全部克隆体」摊成一个数组交给渲染器，再逐个过包围盒。800 只克隆体
 * 时一次问句 104.6 µs，整帧 97.4% 花在这一块积木上。这里做两件事：
 *
 *   1. **不再摊数组。** 快路径直接问格子要邻居，候选表从来不存在。
 *   2. **格子跨帧维护。** 每个角色自己一份均匀格，只有位姿变过的那几只重新入格
 *      （`markMoved` 在 RenderedTarget 的几个位姿出口上打记号）。按查询重建格子的话
 *      省下来的全会还回去。
 *
 * 格子是**按角色（sprite）分的**：一次问句只关心一个角色的克隆体，分开建格子的话
 * 扫到的全是有用的候选，不用在格子里跳过别的角色。
 *
 * 语义上要和像素版对齐的地方（不对齐就是玩法 bug）：
 *   - 自己不可见 → 一律 false；
 *   - 候选不可见 / 正在被拖 → 跳过；
 *   - 自己不算自己。
 *
 * 语义上**故意**和像素版不同的地方：画了碰撞体的那只，判定用的是作者画的形状，不是造型。
 * 对方没画也一样，这时拿形状去碰对方造型的不透明像素。所以一对里有几边画了就有几边按形状，
 * 两边谁问谁都是同一个答案。两边都没画才整个交回像素判定。
 */

const {CIRCLE, CAPSULE, POLY, localShapesOf, scaleOf, isIsotropic, degenerateAniso, hostVersion} =
    require('./collision-shapes');
const {shapesTouch, shapeHasPoint, spanOf} = require('./collision-narrow');

/** 格子边长（舞台单位）。480×360 的舞台是 10×8 格。 */
const CELL = 48;
/** 一个形状占超过这么多格就不入格，改放「大件」表，每次查询都过一遍。 */
const MAX_CELLS = 64;
// 密集桶额外维护一个实际包围盒。普通桶仍走原来的逐对短路。
const DENSE_BUCKET = 128;

/** 查询结果：两边都没画碰撞体，交回像素判定。 */
const FALLBACK = -1;

/** 舞台上的一个形状，换成渲染器认的样子（见渲染器的 isTouchingRegions）。 */
class Region {
    constructor (shape) {
        this.shape = shape;
        this.left = this.bottom = this.right = this.top = 0;
    }

    /** 形状是原地改的，动过以后外框要重新量。 */
    measure () {
        const s = this.shape;
        const r = s.t === POLY ? 0 : s.r;
        const pts = s.t === CIRCLE ? [s.x, s.y] : s.t === CAPSULE ? [s.x0, s.y0, s.x1, s.y1] : s.pts;
        this.left = this.bottom = Infinity;
        this.right = this.top = -Infinity;
        for (let i = 0; i < pts.length; i += 2) {
            this.left = Math.min(this.left, pts[i] - r);
            this.right = Math.max(this.right, pts[i] + r);
            this.bottom = Math.min(this.bottom, pts[i + 1] - r);
            this.top = Math.max(this.top, pts[i + 1] + r);
        }
    }

    span (y, out) {
        return spanOf(this.shape, y, out);
    }
}

class Entry {
    /**
     * @param {object} target RenderedTarget。
     */
    constructor (target) {
        this.target = target;
        this.sprite = target.sprite;
        /** 有没有可用的形状。false = 这只角色走像素判定。 */
        this.fast = false;
        /** 本地形状表（collision-shapes 的缓存对象，只读）。 */
        this.local = null;
        /** 非等比缩放下退化出来的本地形状表，键是 (来源表, sx, sy)。 */
        this.aniso = null;
        this.anisoFrom = null;
        this.anisoSx = NaN;
        this.anisoSy = NaN;
        /** 舞台坐标下的形状，原地复用，不每帧新建。 */
        this.world = [];
        /** 同一批形状交给渲染器时的样子，要和像素比时才做。 */
        this.regions = null;
        this.regionsOf = null;
        this.regionsAt = 0;
        this.m = null;
        this.revision = 0;
        this.lastOtherRevision = 0;
        this.lastHit = false;
        this.n = 0;
        this.left = 0;
        this.right = 0;
        this.bottom = 0;
        this.top = 0;
        /** 上次入格的格子范围；cx0 < 0 表示不在格子里。 */
        this.cx0 = -1;
        this.cy0 = 0;
        this.cx1 = 0;
        this.cy1 = 0;
        /**
         * 反向索引：入格时第 k 个格子里，自己在那个桶的第几位。离开格子时按它直接定位，不用 indexOf。
         * @type {Array<number>}
         */
        this.pos = [];
        this.inLarge = false;
        /** 在「大件」表里的下标；不在是 -1。 */
        this.largeAt = -1;
        this.dirty = true;
        this.queued = true;
        this.stamp = 0;
        this.rec = null;
    }
}

/** 一个角色的记录：它的格子、它的克隆体、以及里面有几只走不了快路径。 */
class SpriteRec {
    /**
     * @param {object} sprite Sprite。
     */
    constructor (sprite) {
        this.sprite = sprite;
        this.entries = new Map();
        /** 克隆体表变过没有；变过就重新登记一遍。 */
        this.stale = true;
        this.buckets = null;
        this.bounds = [];
        this.revision = 0;
        /** 和 buckets 一一对应：桶里每个条目是它自己的第几个格子（反向索引的另一半）。 */
        this.bucketK = null;
        this.large = [];
        /** 没画碰撞体的克隆体数。 */
        this.slowCount = 0;
        this.slowStale = true;
        /** 它们的 drawableID → 角色。 */
        this.slow = new Map();
        /** 问渲染器时说哪些算数：正在拖的不算。 */
        this.slowWanted = {has: id => {
            const target = this.slow.get(id);
            return target !== undefined && !target.dragging && target.drawableID === id;
        }};
    }
}

class CollisionIndex {
    /**
     * @param {object} runtime Runtime。
     */
    constructor (runtime) {
        this.runtime = runtime;
        this.entries = new WeakMap();
        this.entryCount = 0;
        this.scale = [0, 0];
        this.cell = CELL;
        this.recs = new Map();
        this.dirtyList = [];
        this.revision = 0;
        this.stamp = 0;
        this.cols = 0;
        this.rows = 0;
        this.stageW = 0;
        this.stageH = 0;
        this.minX = 0;
        this.minY = 0;
        /** 上次对过的编辑器装配版本号；见 flush。 */
        this.hostStamp = 0;
        /** 探针读这几个数判断这一层值不值，产品代码不读。 */
        this.stats = {queries: 0, fastQueries: 0, fallbacks: 0, narrow: 0, cellVisits: 0, refreshes: 0};
    }

    /* -------------------------------------------------------------- 登记 */

    /**
     * 取（或建）一只角色的条目。
     * @param {object} target RenderedTarget。
     * @returns {Entry} 条目。
     */
    entryOf (target) {
        let e = this.entries.get(target);
        if (e === undefined) {
            e = new Entry(target);
            this.entries.set(target, e);
            this.entryCount++;
            e.rec = this.recOf(target.sprite);
            e.rec.entries.set(target, e);
            // 新条目按「走不了快路径」记账，refresh() 判出有形状时再减回去
            e.rec.slowCount++;
            e.rec.slowStale = true;
            this.dirtyList.push(e);
        }
        return e;
    }

    /**
     * 取（或建）一个角色的记录。
     * @param {object} sprite Sprite。
     * @returns {SpriteRec} 记录。
     */
    recOf (sprite) {
        let rec = this.recs.get(sprite);
        if (rec === undefined) {
            rec = new SpriteRec(sprite);
            this.recs.set(sprite, rec);
        }
        return rec;
    }

    /** 位姿变了。RenderedTarget 的几个位姿出口调这里。
     * @param {object} target RenderedTarget。
     */
    markMoved (target) {
        // Every move, turn and costume switch of every sprite lands here; most projects index nobody.
        if (this.entryCount === 0) return;
        const e = this.entries.get(target);
        if (e === undefined || e.queued) return;
        e.dirty = true;
        e.queued = true;
        this.dirtyList.push(e);
    }

    /** 登记过的全部标脏，下次 flush 重算。 */
    markAllDirty () {
        for (const rec of this.recs.values()) {
            for (const e of rec.entries.values()) {
                if (e.queued) continue;
                e.dirty = true;
                e.queued = true;
                this.dirtyList.push(e);
            }
        }
    }

    /** 新克隆体进来了。
     * @param {object} sprite Sprite。
     */
    onCloneAdded (sprite) {
        const rec = this.recs.get(sprite);
        if (rec !== undefined) rec.stale = true;
    }

    /** 角色没了：从格子里摘掉，别让它继续参与判定。
     * @param {object} target RenderedTarget。
     */
    onTargetRemoved (target) {
        const e = this.entries.get(target);
        if (e === undefined) return;
        this.unbucket(e);
        e.rec.entries.delete(target);
        if (!e.fast) e.rec.slowCount--;
        e.rec.stale = true;
        e.rec.slowStale = true;
        this.entries.delete(target);
        this.entryCount--;
    }

    /** 角色换了 drawable（场景休眠、醒来）。
     * @param {object} target RenderedTarget。
     */
    onDrawableChanged (target) {
        const e = this.entries.get(target);
        if (e !== undefined) e.rec.slowStale = true;
    }

    /* ------------------------------------------------------ 位姿 → 舞台形状 */

    /**
     * 重算一只角色的舞台形状和包围盒，并重新入格。
     * @param {Entry} e 条目。
     * @returns {void}
     */
    refresh (e) {
        this.stats.refreshes++;
        // 全局递增，缓存不持有对方克隆体的引用。任一方更新都会失效。
        e.revision = ++this.revision;
        e.rec.revision = e.revision;
        e.lastOtherRevision = 0;
        const t = e.target;
        // 换造型、编辑器改了装配数据，形状表都会变 —— localShapesOf 自己带缓存，
        // 这里每次问一遍，省掉在 VM 里到处埋失效钩子。
        const local = localShapesOf(t);
        const wasFast = e.fast;
        const fast = local !== null;
        if (fast !== wasFast) {
            if (fast) e.rec.slowCount--;
            else e.rec.slowCount++;
            e.rec.slowStale = true;
        }
        e.fast = fast;
        if (!fast) {
            e.local = null;
            e.n = 0;
            this.unbucket(e);
            return;
        }
        // 角色可以被两个轴各缩各的（size2d）。等比时 sx === sy，下面的式子退回原样。
        const sc = scaleOf(t, this.scale);
        const sx = sc[0];
        const sy = sc[1];
        if (sx === 0 || sy === 0) {
            // 缩到零的角色没有面积。留着算会让「所有顶点重合」的多边形对任何点都返回
            // 命中（叉积全是 0），那是假命中，直接当作没有形状。
            e.n = 0;
            this.unbucket(e);
            return;
        }
        // 不等比时圆不再是圆、胶囊不再是胶囊，换成多边形再走仿射（和物理一致）。
        // 退化结果按 (来源表, sx, sy) 记在条目上：缩放一变就重算，不变就一直用。
        let shapes = local;
        if (!isIsotropic(sx, sy)) {
            if (e.anisoFrom !== local || e.anisoSx !== sx || e.anisoSy !== sy) {
                e.aniso = degenerateAniso(local, sx, sy);
                e.anisoFrom = local;
                e.anisoSx = sx;
                e.anisoSy = sy;
            }
            shapes = e.aniso;
        }
        if (e.local !== shapes) {
            e.local = shapes;
            this.allocWorld(e, shapes);
        }
        e.n = e.world.length;

        // 绕自身圆心转动不会改变碰撞范围。弹幕每帧同时移动和转向时省去三角函数。
        const offset = t.rotationCenterOffset;
        const single = shapes[0];
        if (e.n === 1 && single.t === CIRCLE && single.x === 0 && single.y === 0 &&
            (!offset || (!offset[0] && !offset[1]))) {
            const w = e.world[0];
            w.x = t.x || 0;
            w.y = t.y || 0;
            w.r = single.r * Math.abs(sx);
            e.left = w.x - w.r;
            e.right = w.x + w.r;
            e.bottom = w.y - w.r;
            e.top = w.y + w.r;
            this.rebucket(e);
            return;
        }
        const dir = typeof t.direction === 'number' ? t.direction : 90;
        const style = t.rotationStyle;
        let a;
        let b;
        let c;
        let d;
        if (style === 'all around' || style === undefined || style === null) {
            const rad = (90 - dir) * Math.PI / 180;
            const cs = Math.cos(rad);
            const sn = Math.sin(rad);
            // (a, b) 是第一行、(c, d) 是第二行：x 那一列吃 sx，y 那一列吃 sy
            a = sx * cs;
            b = sy * sn;
            c = sx * sn;
            d = -sy * cs;
        } else {
            const flip = style === 'left-right' && dir < 0 ? -1 : 1;
            a = sx * flip;
            b = 0;
            c = 0;
            d = -sy;
        }
        let tx = t.x || 0;
        let ty = t.y || 0;
        /*
         * 旋转中心偏移（「将旋转中心偏移设为 x y」）：形状是相对造型原来的旋转中心量的
         * （y 向下），现在转轴挪到了 (ox, -oy)，等于每个点先减掉它再变换 —— 线性部分
         * 不变，平移里扣掉 M·o 就行。和渲染器 Drawable 里的算法对得上。
         */
        if (offset && (offset[0] || offset[1])) {
            const ox = offset[0];
            const oy = -offset[1];
            tx -= (a * ox) + (b * oy);
            ty -= (c * ox) + (d * oy);
        }
        // 半径只在等比时还有意义（不等比的圆和胶囊上面已经换成多边形了，
        // 留下来的都是半径为零的那种点 / 线段）
        const rs = Math.abs(sx);

        let left = Infinity;
        let right = -Infinity;
        let bottom = Infinity;
        let top = -Infinity;
        for (let i = 0; i < e.n; i++) {
            const s = shapes[i];
            const w = e.world[i];
            if (s.t === CIRCLE) {
                const x = tx + (a * s.x) + (b * s.y);
                const y = ty + (c * s.x) + (d * s.y);
                const r = s.r * rs;
                w.x = x;
                w.y = y;
                w.r = r;
                if (x - r < left) left = x - r;
                if (x + r > right) right = x + r;
                if (y - r < bottom) bottom = y - r;
                if (y + r > top) top = y + r;
            } else if (s.t === CAPSULE) {
                const x0 = tx + (a * s.x0) + (b * s.y0);
                const y0 = ty + (c * s.x0) + (d * s.y0);
                const x1 = tx + (a * s.x1) + (b * s.y1);
                const y1 = ty + (c * s.x1) + (d * s.y1);
                const r = s.r * rs;
                w.x0 = x0;
                w.y0 = y0;
                w.x1 = x1;
                w.y1 = y1;
                w.r = r;
                const lo = (x0 < x1 ? x0 : x1) - r;
                const hi = (x0 > x1 ? x0 : x1) + r;
                const bo = (y0 < y1 ? y0 : y1) - r;
                const to = (y0 > y1 ? y0 : y1) + r;
                if (lo < left) left = lo;
                if (hi > right) right = hi;
                if (bo < bottom) bottom = bo;
                if (to > top) top = to;
            } else {
                const src = s.pts;
                const dst = w.pts;
                for (let k = 0; k < src.length; k += 2) {
                    const x = tx + (a * src[k]) + (b * src[k + 1]);
                    const y = ty + (c * src[k]) + (d * src[k + 1]);
                    dst[k] = x;
                    dst[k + 1] = y;
                    if (x < left) left = x;
                    if (x > right) right = x;
                    if (y < bottom) bottom = y;
                    if (y > top) top = y;
                }
            }
        }
        e.left = left;
        e.right = right;
        e.bottom = bottom;
        e.top = top;
        // 叠加层画凹多边形的外圈要用同一个变换（shapesOnStage），判定路径不读它
        const matrix = e.m || (e.m = new Float64Array(6));
        matrix[0] = a;
        matrix[1] = b;
        matrix[2] = c;
        matrix[3] = d;
        matrix[4] = tx;
        matrix[5] = ty;
        this.rebucket(e);
    }

    /**
     * 按本地形状表给舞台形状开好位置（只在形状表换了的时候做）。
     * @param {Entry} e 条目。
     * @param {Array<object>} local 本地形状表。
     * @returns {void}
     */
    allocWorld (e, local) {
        const w = [];
        for (let i = 0; i < local.length; i++) {
            const s = local[i];
            if (s.t === CIRCLE) w.push({t: CIRCLE, x: 0, y: 0, r: 0});
            else if (s.t === CAPSULE) w.push({t: CAPSULE, x0: 0, y0: 0, x1: 0, y1: 0, r: 0});
            else w.push({t: POLY, pts: new Float64Array(s.pts.length)});
        }
        e.world = w;
    }

    /* ------------------------------------------------------------ 格子 */

    /**
     * 舞台尺寸变了就重排格子；变了的话所有条目都要重新入格。
     * @returns {void}
     */
    syncGrid () {
        const w = this.runtime.stageWidth || 480;
        const h = this.runtime.stageHeight || 360;
        // 按宽高比，不按格数：470 和 480 的格数一样多，但原点差 5，两边都用同一个原点
        // 虽然不会漏配对，格子却会偏出舞台一整条。
        // 密集场景用细格，避免每颗小弹丸都要排除同格内几十个远邻。上下阈值错开，防止反复重建。
        const cell = this.entryCount >= (this.cell === 16 ? 384 : 512) && w * h <= 1048576 ? 16 : CELL;
        if (w === this.stageW && h === this.stageH && cell === this.cell) return;
        this.cell = cell;
        this.stageW = w;
        this.stageH = h;
        this.cols = Math.max(1, Math.ceil(w / this.cell));
        this.rows = Math.max(1, Math.ceil(h / this.cell));
        this.minX = -w / 2;
        this.minY = -h / 2;
        for (const rec of this.recs.values()) {
            rec.buckets = null;
            rec.bounds.length = 0;
            rec.bucketK = null;
            rec.large.length = 0;
            for (const e of rec.entries.values()) {
                e.cx0 = -1;
                e.inLarge = false;
                e.largeAt = -1;
                if (!e.queued) {
                    e.dirty = true;
                    e.queued = true;
                    this.dirtyList.push(e);
                }
            }
        }
    }

    /**
     * 从格子里摘掉。
     * @param {Entry} e 条目。
     * @returns {void}
     */
    unbucket (e) {
        const rec = e.rec;
        if (e.inLarge) this.unlarge(e);
        if (e.cx0 < 0 || rec.buckets === null) {
            e.cx0 = -1;
            return;
        }
        // 交换删除：拿桶里最后一个补到自己的位置，并改它的反向索引。桶里的顺序对答案没有影响。
        // 原来每个格子一次 indexOf，克隆体挤在同一格里时是 O(桶长)。
        const pos = e.pos;
        let k = 0;
        for (let cy = e.cy0; cy <= e.cy1; cy++) {
            const row = cy * this.cols;
            for (let cx = e.cx0; cx <= e.cx1; cx++) {
                const bucket = rec.buckets[row + cx];
                const ks = rec.bucketK[row + cx];
                const at = pos[k];
                const last = bucket.length - 1;
                if (at !== last) {
                    const moved = bucket[last];
                    const movedK = ks[last];
                    bucket[at] = moved;
                    ks[at] = movedK;
                    moved.pos[movedK] = at;
                }
                bucket.pop();
                ks.pop();
                k++;
            }
        }
        e.cx0 = -1;
    }

    /**
     * 从「大件」表里摘掉（交换删除，同上）。
     * @param {Entry} e 条目。
     * @returns {void}
     */
    unlarge (e) {
        const large = e.rec.large;
        const at = e.largeAt;
        const last = large.pop();
        if (last !== e) {
            large[at] = last;
            last.largeAt = at;
        }
        e.largeAt = -1;
        e.inLarge = false;
    }

    /**
     * 按当前包围盒重新入格。格子范围没变就什么都不做（慢慢挪的角色绝大多数是这样）。
     * @param {Entry} e 条目。
     * @returns {void}
     */
    rebucket (e) {
        const cols = this.cols;
        const rows = this.rows;
        let cx0 = Math.floor((e.left - this.minX) / this.cell);
        let cx1 = Math.floor((e.right - this.minX) / this.cell);
        let cy0 = Math.floor((e.bottom - this.minY) / this.cell);
        let cy1 = Math.floor((e.top - this.minY) / this.cell);
        // 舞台外的东西夹到边上那一圈：格子只是加速结构，夹住不会漏配对
        if (cx0 < 0) cx0 = 0;
        if (cy0 < 0) cy0 = 0;
        if (cx1 > cols - 1) cx1 = cols - 1;
        if (cy1 > rows - 1) cy1 = rows - 1;
        if (cx1 < cx0 || cy1 < cy0) {
            // 包围盒整个在舞台外的同一侧，夹完是空的：夹到最近的那一格
            if (cx1 < cx0) cx1 = cx0 = Math.min(cols - 1, Math.max(0, cx0));
            if (cy1 < cy0) cy1 = cy0 = Math.min(rows - 1, Math.max(0, cy0));
        }
        const span = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
        const rec = e.rec;
        if (span > MAX_CELLS) {
            if (e.cx0 >= 0) this.unbucket(e);
            if (!e.inLarge) {
                e.largeAt = rec.large.length;
                rec.large.push(e);
                e.inLarge = true;
            }
            return;
        }
        if (e.inLarge) this.unlarge(e);
        if (e.cx0 === cx0 && e.cy0 === cy0 && e.cx1 === cx1 && e.cy1 === cy1) return;
        if (e.cx0 >= 0) this.unbucket(e);
        if (rec.buckets === null) {
            rec.buckets = new Array(cols * rows);
            rec.bucketK = new Array(cols * rows);
        }
        const pos = e.pos;
        let k = 0;
        for (let cy = cy0; cy <= cy1; cy++) {
            const row = cy * cols;
            for (let cx = cx0; cx <= cx1; cx++) {
                const at = row + cx;
                const bucket = rec.buckets[at] || (rec.buckets[at] = []);
                const ks = rec.bucketK[at] || (rec.bucketK[at] = []);
                pos[k] = bucket.length;
                bucket.push(e);
                ks.push(k);
                k++;
            }
        }
        pos.length = k;
        e.cx0 = cx0;
        e.cy0 = cy0;
        e.cx1 = cx1;
        e.cy1 = cy1;
    }

    /** 把位姿变过的那几只重新算一遍。每帧总共 O(动过的只数)，和问句数无关。
     * @returns {void}
     */
    flush () {
        this.syncGrid();
        /*
         * 编辑器里改了装配数据（加、删、改碰撞体）：角色一步没动，条目就不会被标脏，形状
         * 一直停在上次算的那份 —— 舞台上照旧画着删掉的框，新画的框也不参与判定、还按像素走，
         * 要等角色动一下才对。版本号一变就把登记过的全部重算；这只在编辑时发生，播放器里
         * 版本恒 0，永远不进去。
         */
        const stamp = hostVersion();
        if (stamp !== this.hostStamp) {
            this.hostStamp = stamp;
            this.markAllDirty();
        }
        const list = this.dirtyList;
        for (let i = 0; i < list.length; i++) {
            const e = list[i];
            e.queued = false;
            e.dirty = false;
            // 已经被摘掉的条目（克隆体删了）不要再入格
            if (this.entries.get(e.target) !== e) continue;
            this.refresh(e);
        }
        list.length = 0;
    }

    /**
     * 这个角色的克隆体全都登记过了吗。
     * @param {SpriteRec} rec 记录。
     * @returns {void}
     */
    ensure (rec) {
        if (!rec.stale) return;
        rec.stale = false;
        const clones = rec.sprite.clones;
        for (let i = 0; i < clones.length; i++) this.entryOf(clones[i]);
        rec.slowStale = true;
    }

    /* ------------------------------------------------------------ 查询 */

    /**
     * 自己有没有碰到这个角色的任何一只克隆体。画了碰撞体的那边按碰撞体，没画的按造型像素。
     * @param {object} self 提问方。
     * @param {object} sprite 被问的角色。
     * @returns {number|boolean} true/false，或 FALLBACK（两边都没画，这一问交回像素判定）。
     */
    touchingSprite (self, sprite) {
        this.stats.queries++;
        const se = this.entryOf(self);
        const rec = this.recOf(sprite);
        this.ensure(rec);
        this.flush();
        const slow = rec.slowCount > 0;
        if (!se.fast && rec.slowCount === rec.entries.size) {
            this.stats.fallbacks++;
            return FALLBACK;
        }
        // 自己不可见就碰不到任何东西 —— 和像素版一致
        if (self.visible === false) return false;
        this.stats.fastQueries++;
        const {renderer} = this.runtime;
        if (!se.fast) {
            if (!renderer) return false;
            return this.pixelsTouchShapes(self, rec, renderer) || (slow &&
                renderer.isTouchingDrawables(self.drawableID, [...this.slowOf(rec).keys()].filter(id => rec.slowWanted.has(id))));
        }
        if (se.n === 0) return false;
        if (this.near(rec, se, e => this.pairTouches(se, e))) return true;
        if (!slow || !renderer || typeof self.drawableID !== 'number') return false;
        this.slowOf(rec);
        return renderer.isTouchingRegions(self.drawableID, this.regionsIn(se), rec.slowWanted);
    }

    /**
     * 自己没画碰撞体：拿造型的像素去碰对方的碰撞体。
     * @param {object} self 提问方。
     * @param {SpriteRec} rec 被问的角色。
     * @param {object} renderer 渲染器。
     * @returns {boolean} 碰到了。
     */
    pixelsTouchShapes (self, rec, renderer) {
        const ids = new Set(this.drawablesOf(self));
        const hits = e => e.fast && e.n !== 0 && e.target !== self && !e.target.dragging && e.target.visible !== false &&
            typeof e.target.drawableID === 'number' && renderer.isTouchingRegions(e.target.drawableID, this.regionsIn(e), ids);
        for (const id of ids) {
            const box = renderer.getBounds(id);
            if (this.near(rec, box, e => e.left <= box.right && e.right >= box.left && e.bottom <= box.top && e.top >= box.bottom && hits(e))) return true;
        }
        return false;
    }

    /**
     * 外框附近的条目里有没有一个满足 test。
     * @param {SpriteRec} rec 在哪个角色里找。
     * @param {{left: number, right: number, bottom: number, top: number}} box 外框。
     * @param {function(Entry): boolean} test 判定。
     * @returns {boolean} 有。
     */
    near (rec, box, test) {
        const stamp = ++this.stamp;
        const cols = this.cols;
        const rows = this.rows;
        // 舞台外的查询夹到最近的边格，与 rebucket 一样
        const clampX = v => Math.min(cols - 1, Math.max(0, Math.floor((v - this.minX) / this.cell)));
        const clampY = v => Math.min(rows - 1, Math.max(0, Math.floor((v - this.minY) / this.cell)));
        const cx0 = clampX(box.left);
        const cx1 = clampX(box.right);
        const cy0 = clampY(box.bottom);
        const cy1 = clampY(box.top);
        const buckets = rec.buckets;
        if (buckets !== null) {
            for (let cy = cy0; cy <= cy1; cy++) {
                const row = cy * cols;
                for (let cx = cx0; cx <= cx1; cx++) {
                    const bucket = buckets[row + cx];
                    if (bucket === undefined || bucket.length === 0) continue;
                    this.stats.cellVisits++;
                    if (bucket.length >= DENSE_BUCKET && this.outsideBucket(rec, row + cx, bucket, box)) continue;
                    for (let i = 0; i < bucket.length; i++) {
                        const e = bucket[i];
                        if (e.stamp === stamp) continue;
                        e.stamp = stamp;
                        if (test(e)) return true;
                    }
                }
            }
        }
        const large = rec.large;
        for (let i = 0; i < large.length; i++) {
            const e = large[i];
            if (e.stamp === stamp) continue;
            e.stamp = stamp;
            if (test(e)) return true;
        }
        return false;
    }

    /** 这只角色的形状，交给渲染器去和像素比。
     * @param {Entry} e 条目。
     * @returns {Array<Region>} 区域表。
     */
    regionsIn (e) {
        if (e.regionsOf !== e.world) {
            e.regionsOf = e.world;
            e.regions = e.world.map(shape => new Region(shape));
            e.regionsAt = 0;
        }
        if (e.regionsAt !== e.revision) {
            e.regionsAt = e.revision;
            for (const region of e.regions) region.measure();
        }
        return e.regions;
    }

    /** 角色画在哪几个 drawable 上：地图一层一个。
     * @param {object} target RenderedTarget。
     * @returns {Array<number>} drawableID 表。
     */
    drawablesOf (target) {
        if (target.sprite.tilemap) return this.runtime.tilemaps.drawableIdsOf(target);
        return typeof target.drawableID === 'number' ? [target.drawableID] : [];
    }

    // 当大量小物件挤在同一格的一侧，先用实体范围剔除擦边查询。
    // 每批位姿更新后只在第一次读到密集桶时重算，移动未跨格也会失效。
    // 单纯删除只会缩小范围，旧包围盒依旧保守。新加入的条目总会先 refresh。
    outsideBucket (rec, at, bucket, se) {
        let box = rec.bounds[at];
        if (!box || box.revision !== rec.revision) {
            let left = Infinity;
            let right = -Infinity;
            let top = -Infinity;
            let bottom = Infinity;
            for (let i = 0; i < bucket.length; i++) {
                const e = bucket[i];
                if (e.left < left) left = e.left;
                if (e.right > right) right = e.right;
                if (e.top > top) top = e.top;
                if (e.bottom < bottom) bottom = e.bottom;
            }
            if (!box) box = rec.bounds[at] = {};
            box.left = left;
            box.right = right;
            box.top = top;
            box.bottom = bottom;
            box.revision = rec.revision;
        }
        return box.left > se.right || box.right < se.left || box.bottom > se.top || box.top < se.bottom;
    }

    /**
     * 这个角色里没画碰撞体的那几只。
     * @param {SpriteRec} rec 记录。
     * @returns {Map<number, object>} drawableID → 角色。
     */
    slowOf (rec) {
        // 地图的层随时会增减，每次现查
        const map = Boolean(rec.sprite.tilemap);
        if (rec.slowStale || map) {
            rec.slowStale = false;
            rec.slow.clear();
            for (const e of rec.entries.values()) {
                if (e.fast) continue;
                for (const id of this.drawablesOf(e.target)) rec.slow.set(id, map ? {dragging: e.target.dragging, drawableID: id} : e.target);
            }
        }
        return rec.slow;
    }

    /**
     * 一对：两边都有形状才在这里判。
     * @param {Entry} se 提问方条目。
     * @param {Entry} e 候选条目。
     * @returns {boolean} 碰到了。
     */
    pairTouches (se, e) {
        if (e === se || !e.fast || e.n === 0) return false;
        const t = e.target;
        if (t.dragging || t.visible === false) return false;
        // 包围盒先挡一道：绝大多数对在这里就没了
        if (e.left > se.right || e.right < se.left || e.bottom > se.top || e.top < se.bottom) return false;
        if (e.revision && se.lastOtherRevision === e.revision) return se.lastHit;
        se.lastOtherRevision = e.revision;
        se.lastHit = false;
        const a = se.world;
        const b = e.world;
        const na = se.n;
        const nb = e.n;
        for (let i = 0; i < na; i++) {
            for (let k = 0; k < nb; k++) {
                this.stats.narrow++;
                if (shapesTouch(a[i], b[k])) {
                    se.lastHit = true;
                    return true;
                }
            }
        }
        return false;
    }

    /**
     * 自己有没有盖住这个点（`touching mouse-pointer?`）。
     * @param {object} self 提问方。
     * @param {number} x 舞台 x。
     * @param {number} y 舞台 y。
     * @returns {number|boolean} true/false，或 FALLBACK。
     */
    touchingPoint (self, x, y) {
        const se = this.entryOf(self);
        this.flush();
        if (!se.fast) return FALLBACK;
        if (self.visible === false) return false;
        if (x < se.left || x > se.right || y < se.bottom || y > se.top) return false;
        for (let i = 0; i < se.n; i++) {
            if (shapeHasPoint(se.world[i], x, y)) return true;
        }
        return false;
    }

    /**
     * 这只角色此刻在舞台上的碰撞形状，给编辑器画舞台叠加层用。
     *
     * 叠加层以前按「size + 方向」自己再算一遍，和判定不是同一份代码：两轴各自缩放、旋转中心
     * 偏移、造型自己加的那几件、克隆体，算漏一样画出来就和判定对不上。这里交出去的就是
     * `touchingPoint` / `touchingSprite` 用的那一份，看到的就是算的。
     * @param {object} target RenderedTarget。
     * @returns {?Array<object>} 形状表的拷贝（舞台坐标，y 向上）；null = 这只角色走像素判定。
     */
    shapesOnStage (target) {
        const e = this.entryOf(target);
        this.flush();
        if (!e.fast) return null;
        const out = [];
        for (let i = 0; i < e.n; i++) {
            const w = e.world[i];
            const s = e.local[i];
            if (w.t === POLY && s && s.outline && e.m) {
                // 凹多边形被切成了几个三角形：只交出作者画的那一圈，画一次
                if (s.part !== 0) continue;
                const [a, b, c, d, tx, ty] = e.m;
                const src = s.outline;
                const pts = new Array(src.length);
                for (let k = 0; k < src.length; k += 2) {
                    pts[k] = tx + (a * src[k]) + (b * src[k + 1]);
                    pts[k + 1] = ty + (c * src[k]) + (d * src[k + 1]);
                }
                out.push({t: POLY, pts});
                continue;
            }
            out.push(w.t === POLY ? {t: POLY, pts: Array.from(w.pts)} : Object.assign({}, w));
        }
        return out;
    }

    /** 这只角色走不走快路径（探针和测试用）。
     * @param {object} target RenderedTarget。
     * @returns {boolean} 走快路径。
     */
    isFast (target) {
        const e = this.entryOf(target);
        this.flush();
        return e.fast;
    }
}

module.exports = {CollisionIndex, FALLBACK, CELL, MAX_CELLS};
