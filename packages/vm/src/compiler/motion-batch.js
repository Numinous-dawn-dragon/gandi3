const {isNumberSlot, packRows} = require('./numeric-variables');
const vectorize = require('./numeric-vector');
const MathUtil = require('../util/math-util');
const RenderedTarget = require('../sprites/rendered-target');
const Runtime = require('../engine/runtime');
const Motion = require('../blocks/scratch3_motion');

let stamp = 0;
const number = value => ({kind: 'motion.number', value});
const sum = (left, right) => ({kind: 'motion.sum', left, right});
const input = variable => ({kind: 'var.get', variable});
const assign = (variable, value) => ({kind: 'var.set', variable, value});
// 内部列用独立标识，作品里的同名变量仍按自己的 ID 绑定。
const component = key => ({id: Symbol(key), key, numeric: true, scope: 'motion'});
const x = component('x');
const y = component('y');
const direction = component('direction');
const cosine = component('cosine');
const sine = component('sine');

// 读取位置积木有自己的舍入规则，不能直接替换为未舍入的坐标。
// 按需复制表达式，保留编译器缓存里原来的 IR。
const translate = expr => {
    if (expr.kind === 'motion.x' || expr.kind === 'motion.y') {
        return {kind: 'motion.precision', value: input(expr.kind === 'motion.x' ? x : y)};
    }
    if (expr.kind === 'motion.direction') return input(direction);
    if (!expr.kind.startsWith('op.')) return expr;
    if (expr.operand) return {...expr, operand: translate(expr.operand)};
    if (expr.left && expr.right) return {...expr, left: translate(expr.left), right: translate(expr.right)};
    if (expr.value && expr.value.kind) return {...expr, value: translate(expr.value)};
    return expr;
};

const lower = body => {
    const state = {turned: false, steps: false, moved: false, lastTurn: -1, branched: false, temp: component('temp')};
    const ops = lowerInto(state, body);
    if (!ops) return null;
    const {turned, steps, moved, lastTurn, branched} = state;
    // 后面不再读取方向时，留到提交阶段处理，整个算术部分仍可交给 SIMD。有「如果」时不挪，次序说不准。
    const readsDirection = expr => expr && (expr.variable === direction || readsDirection(expr.left) ||
        readsDirection(expr.right) || (expr.value && expr.value.kind && readsDirection(expr.value)));
    const deferTurn = turned && !branched && !ops.slice(lastTurn + 1).some(op => readsDirection(op.value));
    if (deferTurn) ops[lastTurn].value = ops[lastTurn].value.value;
    return {ops, turned, steps, moved, deferTurn};
};

const lowerInto = (state, body) => {
    const ops = [];
    const {temp} = state;
    for (const cmd of body) {
        switch (cmd.kind) {
        case 'control.if': {
            state.branched = true;
            const condition = translate(cmd.condition);
            const whenTrue = lowerInto(state, cmd.whenTrue);
            const whenFalse = whenTrue && lowerInto(state, cmd.whenFalse);
            if (!whenFalse) return null;
            ops.push({kind: 'control.if', condition, whenTrue, whenFalse});
            break;
        }
        case 'var.set':
            ops.push(assign(cmd.variable, translate(cmd.value)));
            break;
        case 'motion.changeX':
            ops.push(assign(x, sum(input(x), number(translate(cmd.dx)))));
            state.moved = true;
            break;
        case 'motion.changeY':
            ops.push(assign(y, sum(input(y), number(translate(cmd.dy)))));
            state.moved = true;
            break;
        case 'motion.setX':
        case 'motion.setY':
        case 'motion.setXY':
            // 两个参数都应在更新坐标之前求值，例如移到 (y, x)。
            if (cmd.x && cmd.y) ops.push(assign(temp, number(translate(cmd.y))));
            if (cmd.x) ops.push(assign(x, number(translate(cmd.x))));
            if (cmd.y) ops.push(assign(y, cmd.x ? input(temp) : number(translate(cmd.y))));
            state.moved = true;
            break;
        case 'motion.step': {
            ops.push(assign(temp, number(translate(cmd.steps))));
            const dx = state.turned ? {kind: 'motion.cos', value: input(direction)} : input(cosine);
            const dy = state.turned ? {kind: 'motion.sin', value: input(direction)} : input(sine);
            ops.push(assign(x, sum(input(x), {kind: 'motion.product', left: input(temp), right: dx})));
            ops.push(assign(y, sum(input(y), {kind: 'motion.product', left: input(temp), right: dy})));
            state.steps = state.moved = true;
            break;
        }
        case 'motion.setDirection':
            state.turned = true;
            state.lastTurn = ops.length;
            ops.push(assign(direction, {kind: 'motion.wrap', value: number(translate(cmd.direction)), old: input(direction)}));
            break;
        default:
            return null;
        }
    }
    return ops;
};

module.exports = (body, mode, pool, analyze, javascript) => {
    if (mode === 'off' || body.length < 2 || body.length > 64) return null;
    const motion = lower(body);
    if (!motion) return null;
    const {ops, turned, steps, moved, deferTurn} = motion;
    const plan = analyze(ops, true);
    if (!plan || plan.variables.some(v => v.scope !== 'motion' && v.scope !== 'target')) return null;
    const variables = plan.variables.filter(v => v.scope === 'target');
    const columnIds = variables.map(v => plan.variables.indexOf(v));
    const writes = columnIds.map(id => plan.outputs.includes(id));
    const xi = plan.variables.indexOf(x);
    const yi = plan.variables.indexOf(y);
    const di = plan.variables.indexOf(direction);
    const ci = plan.variables.indexOf(cosine);
    const si = plan.variables.indexOf(sine);
    const slotColumns = [];
    let directSlots;
    const scratch = [];
    const columns = [];
    let warmup = 0;
    let contiguous;
    let page;
    let rows;
    let capacity = 0;
    let calculate;
    let ticket;
    let renderer;
    let ids;
    let scaleX;
    let scaleY;
    let spareX;
    let spareY;
    let ready;
    // 起始位置 → 上一帧从这里开始的那一段 {threads, version, epoch, start, end, stable: 连续几帧没变, roster: 可以直接用的名册}。
    // 中间夹着被拖动、挂了气泡的角色时，前后各段各记各的
    const segments = new Map();
    let roster = null; // 这一段的名册
    let known = false; // 这一帧用的是名册
    let turnedTo; // 每一行的余弦、正弦是按哪个方向算的

    const allowed = runtime => !runtime.runtimeOptions.fencing && runtime.requestRedraw === Runtime.prototype.requestRedraw &&
        runtime.requestTargetsUpdate === Runtime.prototype.requestTargetsUpdate &&
        (!steps || Boolean(runtime.ext_scratch3_motion && runtime.ext_scratch3_motion._moveSteps === Motion.prototype._moveSteps));

    const fits = (t, proto) => !(t.isStage || t.isModule || t.dragging || t._animVis ||
        t.onTargetMoved || t.onTargetVisualChange || t.emitVisualChange !== proto.emitVisualChange ||
        t.setXY !== proto.setXY || t.setDirection !== proto.setDirection || t._collisionMoved !== proto._collisionMoved ||
        t._getRenderedDirectionAndScale !== proto._getRenderedDirectionAndScale ||
        (turned && t.rotationStyle !== 'all around'));

    const same = (item, threads, start, runtime) => item !== null && item.threads === threads && item.start === start &&
        item.length === threads.length && item.version === runtime._threadsVersion && item.epoch === runtime._motionEpoch;

    /** 乘 0 再加起来：全是有限数才等于 0。 */
    const finite = (list, count) => {
        let sum = 0;
        for (let i = 0; i < count; i++) sum += list[i] * 0;
        return sum === 0;
    };

    /** 这一批连着几帧没变过：记下来，以后不再逐条检查。 */
    const remember = (threads, start, end, runtime) => {
        const last = segments.get(start) || null;
        if (!same(last, threads, start, runtime) || last.end !== end) {
            if (segments.size >= 64) segments.clear();
            segments.set(start, {threads, start, end, length: threads.length, version: runtime._threadsVersion, epoch: runtime._motionEpoch, stable: 0, roster: null});
            return;
        }
        if (++last.stable < 4 || turned || !page || !contiguous || (columnIds.length && !directSlots)) return;
        const count = end - start;
        const drawables = new Float64Array(count);
        const originals = [];
        let shown = false;
        for (let i = 0; i < count; i++) {
            const {target} = threads[start + i];
            drawables[i] = target.drawableID;
            if (target.isOriginal) originals.push(target);
            shown = shown || target.visible;
        }
        const track = renderer && renderer.trackMotion ? renderer.trackMotion(count, drawables) : null;
        last.roster = {end, page, slots: slotColumns.slice(), renderer, track, drawables, originals, shown, turn: 0};
    };

    return {
        /** 上一帧那一批还作数就返回它的结尾，否则返回 start。 */
        resume (threads, start, runtime) {
            known = false;
            const segment = segments.get(start) || null;
            if (!same(segment, threads, start, runtime) || !segment.roster || !allowed(runtime)) return start;
            ({roster} = segment);
            const count = roster.end - start;
            if (roster.renderer && (roster.renderer !== runtime.renderer || (roster.track && !roster.track.valid()))) return start;
            if (!finite(roster.page.x, count) || !finite(roster.page.y, count)) return start;
            // 有的扩展直接换掉某个角色的方法，没有记号可看：每帧抽查一段，几十帧轮完一遍
            const proto = RenderedTarget.prototype;
            const from = roster.turn;
            roster.turn = from + 256 < count ? from + 256 : 0;
            for (let i = from; i < Math.min(count, from + 256); i++) if (!fits(threads[start + i].target, proto)) return start;
            if (di >= 0 || ci >= 0) {
                let sum = 0;
                for (let i = 0; i < count; i++) {
                    const {direction: heading} = threads[start + i].target;
                    if (di >= 0) scratch[di][i] = heading;
                    sum += heading * 0;
                }
                if (sum !== 0) return start;
            }
            known = ready = contiguous = true;
            rows = count;
            ({page, renderer} = roster);
            directSlots = columnIds.length > 0;
            for (let j = 0; j < roster.slots.length; j++) slotColumns[j] = roster.slots[j];
            return roster.end;
        },
        variables,
        motion: true,
        bind (slots) {
            return slots.every(isNumberSlot) && new Set(slots).size === slots.length ? slots : null;
        },
        begin () {
            ticket = ++stamp;
            renderer = undefined;
            rows = 0;
            ready = true;
            contiguous = true;
            directSlots = columnIds.length > 0;
        },
        accept (thread, slots, runtime) {
            const t = thread.target;
            const proto = RenderedTarget.prototype;
            if (!rows && !allowed(runtime)) return false;
            if (t._motionTicket === ticket || !fits(t, proto) ||
                !Number.isFinite(t.x) || !Number.isFinite(t.y) || !Number.isFinite(t.direction)) return false;
            if (renderer === undefined) renderer = t.renderer || null;
            if (renderer !== (t.renderer || null) || (renderer && (!renderer.canBatchMotion ||
                !renderer.canBatchMotion(t.drawableID)))) return false;
            if (rows === 0) page = t._motionPage;
            if (page !== t._motionPage || (page && t._motionRow !== rows)) contiguous = false;
            t._motionTicket = ticket;
            for (let j = 0; j < slots.length; j++) {
                const slot = slots[j];
                if (slot.motionTicket === ticket) return false;
                slot.motionTicket = ticket;
                if (directSlots) {
                    if (!rows) slotColumns[j] = slot.column;
                    if (!slot.column || slot.column !== slotColumns[j] || slot.row !== rows) directSlots = false;
                }
            }
            if (rows >= capacity) ready = false;
            else if (di >= 0) scratch[di][rows] = t.direction;
            rows++;
            return true;
        },
        run (threads, start, end) {
            const count = end - start;
            if (!calculate) {
                const run = javascript(plan, 'columns');
                calculate = vectorize(plan, (c, from, to) => run(c, from, 1, to - from), mode, 'columns', pool);
            }
            if (count > capacity) {
                capacity = Math.max(count, capacity * 2, 32);
                ids = new Float64Array(capacity);
                if (ci >= 0) turnedTo = new Float64Array(capacity).fill(NaN);
                if (turned) {
                    scaleX = new Float64Array(capacity);
                    scaleY = new Float64Array(capacity);
                }
                if (moved && xi < 0) spareX = new Float64Array(capacity);
                if (moved && yi < 0) spareY = new Float64Array(capacity);
                for (let j = 0; j < plan.variables.length; j++) scratch[j] = new Float64Array(capacity);
            }
            const {runtime} = threads[start].target;
            // 只迁移稳定的大批次，页内只有数字，不会因为一只存活的克隆体留住整组对象。
            // 克隆体删过一些、行号断了的，等这一批又稳定下来再排一次。
            const segment = segments.get(start);
            const scattered = !contiguous && Boolean(segment) && segment.end === end && segment.stable >= 8;
            if (moved && !known && count >= 128 && ((contiguous && !page && ++warmup >= 8) || scattered)) {
                contiguous = true;
                page = {x: new Float64Array(count), y: new Float64Array(count)};
                for (let i = 0; i < count; i++) {
                    const t = threads[start + i].target;
                    page.x[i] = t.x;
                    page.y[i] = t.y;
                    t._motionRow = i;
                    t._motionPage = page;
                }
                if (columnIds.length) packRows(threads, start, end, columnIds.length, scattered);
                runtime._motionEpoch++;
            }
            const direct = contiguous && page;
            for (let j = 0; j < scratch.length; j++) columns[j] = scratch[j];
            if (direct) {
                if (xi >= 0) columns[xi] = page.x;
                if (yi >= 0) columns[yi] = page.y;
            }
            if (directSlots) {
                for (let j = 0; j < columnIds.length; j++) columns[columnIds[j]] = slotColumns[j];
            }
            const xs = columns[xi] || (direct ? page.x : spareX);
            const ys = columns[yi] || (direct ? page.y : spareY);
            const dirs = columns[di];
            const gather = !direct || !ready || (!directSlots && columnIds.length);
            for (let i = 0; ci >= 0 && i < count; i++) {
                const {direction: heading} = threads[start + i].target;
                if (heading === turnedTo[i]) continue;
                turnedTo[i] = heading;
                const rad = MathUtil.degToRad(90 - heading);
                columns[ci][i] = Math.cos(rad);
                columns[si][i] = Math.sin(rad);
            }
            for (let i = 0; gather && i < count; i++) {
                const thread = threads[start + i];
                const target = thread.target;
                if (!direct) {
                    if (xs) xs[i] = target.x;
                    if (ys) ys[i] = target.y;
                }
                if (dirs && !ready) dirs[i] = target.direction;
                if (!directSlots && columnIds.length) {
                    const slots = (thread.loopBody || thread.generator).slots;
                    for (let j = 0; j < columnIds.length; j++) columns[columnIds[j]][i] = slots[j].v;
                }
            }
            calculate(columns, 0, count);
            // 坐标和变量都就地算好了，剩下的只是告诉渲染器
            if (known) {
                const {track, drawables, originals, shown} = roster;
                const index = runtime.collisionIndex;
                if (index && index.entryCount > 0) for (let i = 0; i < count; i++) index.markMoved(threads[start + i].target);
                for (const target of originals) runtime.requestTargetsUpdate(target);
                if (!renderer) return;
                if (track) track.move(xs, ys);
                else renderer.updateMotionBatch(count, drawables, moved ? xs : null, ys, null);
                if (shown) runtime.requestRedraw();
                return;
            }
            let redraw = false;
            for (let i = 0; i < count; i++) {
                const thread = threads[start + i];
                const target = thread.target;
                if (!direct) {
                    if (xs) target.x = xs[i];
                    if (ys) target.y = ys[i];
                }
                if (turned && Number.isFinite(dirs[i])) {
                    target.direction = deferTurn ? MathUtil.wrapClamp(dirs[i], -179, 180) : dirs[i];
                }
                if (!directSlots && columnIds.length) {
                    const slots = (thread.loopBody || thread.generator).slots;
                    for (let j = 0; j < columnIds.length; j++) {
                        if (writes[j]) slots[j].v = columns[columnIds[j]][i];
                    }
                }
                if (renderer) {
                    ids[i] = target.drawableID;
                    if (turned) {
                        dirs[i] = target.direction;
                        scaleX[i] = target._size2d[0];
                        scaleY[i] = target._size2d[1];
                    }
                }
                if (runtime.collisionIndex) runtime.collisionIndex.markMoved(target);
                if (target.isOriginal) runtime.requestTargetsUpdate(target);
                if (target.visible) redraw = true;
            }
            if (renderer) {
                renderer.updateMotionBatch(count, ids, moved ? xs : null, ys, turned ? dirs : null, scaleX, scaleY);
                if (redraw) runtime.requestRedraw();
            }
            remember(threads, start, end, runtime);
        }
    };
};
