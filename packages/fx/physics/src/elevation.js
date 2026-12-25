// 高度是物理世界中身体的运行时状态。XY、Planck 的形状和几何查询仍然在地面上。
// 这里 x/y 是物理米，z、厚度、速度和积木读数一律是舞台单位。
import {AABB} from 'planck';
import {UNIT_SCALE as U, number} from './config.js';

const EPS = 1e-5;
const height = n => number(n, 0, 0, 100000);
const gravity = (world, record) => Math.abs(world.config.gravityY * record.config.gravityScale) || 980;

export const configureSurface = (world, record, direction, from, to, thickness) => {
    world.contactsDirty = true;
    if (direction === 'off') {
        record.elevation = null;
        return;
    }
    if (!['static', 'kinematic'].includes(record.config.type)) throw Error('请把地面设为静态或运动学物体');
    const axis = ['left', 'right'].includes(direction) ? 'x' : ['up', 'down'].includes(direction) ? 'y' : '';
    const flip = direction === 'left' || direction === 'down';
    record.elevation = {
        kind: direction === 'water' ? 'water' : 'surface', axis,
        lo: height(flip ? to : from), hi: height(axis ? (flip ? from : to) : from),
        thickness: height(thickness)
    };
};

// 取整个物体的投影范围，组合多边形分解成多个凸片时坡度也连续。
const surfaceZ = (r, x, y) => {
    const e = r.elevation;
    if (!e.axis) return e.lo;
    let a = Infinity, b = -Infinity;
    const box = new AABB(), xf = r.native.getTransform();
    for (const f of r.fixtures) {
        const shape = f.getShape();
        if (f.isSensor() || !shape.getChildCount()) continue;
        shape.computeAABB(box, xf, 0);
        const pad = shape.getType() === 'polygon' ? shape.getRadius() : 0;
        a = Math.min(a, box.lowerBound[e.axis] + pad);
        b = Math.max(b, box.upperBound[e.axis] - pad);
    }
    const t = b > a ? ((e.axis === 'x' ? x : y) - a) / (b - a) : 0;
    return e.lo + (e.hi - e.lo) * Math.max(0, Math.min(1, t));
};

// 没有设置高度的墙贯穿所有层。两段区间只接边时允许平移。
export const overlapZ = (a, b) => {
    const A = a?.elevation, B = b?.elevation;
    if (!A || !B) return true;
    if (A.kind === 'water' || B.kind === 'water') return false;
    if (A.kind === 'actor' && B.kind === 'actor') return A.z < B.z + B.height - EPS && B.z < A.z + A.height - EPS;
    if (A.kind !== 'actor' && B.kind !== 'actor') return true;
    const actor = A.kind === 'actor' ? a : b, p = actor.native.getPosition();
    return blocksAt(actor.elevation, actor === a ? b : a, p.x, p.y, 0);
};

export const blocksAt = (actor, r, x, y, step = actor.grounded ? actor.step : 0) => {
    const e = r?.elevation;
    if (!e) return true;
    if (e.kind === 'water') return false;
    if (e.kind === 'actor') return actor.z < e.z + e.height - EPS && e.z < actor.z + actor.height - EPS;
    if (e.thickness === 0 || r.config.oneWay || r.id === actor.support) return false;
    const top = surfaceZ(r, x, y);
    // 脚印前缘会比脚心先碰到坡顶衔接面。允许接缝，实际踏上时仍按脚心核对步高和净空。
    if (actor.grounded && actor.rampEnd && Math.abs(actor.rampEnd - top) <= EPS) return false;
    return actor.z + step < top - EPS && actor.z + actor.height > top - e.thickness + EPS;
};

// 在脚点采样可落面和头顶第一层实体。用现有的宽阶段和过滤位，地图不必生成高度网格。
const column = (world, record, actor, x, y) => {
    const p = {x, y}, box = new AABB(p, p);
    let floor = 0, id = null, ceiling = Infinity, water = 0;
    const foot = actor.z, step = actor.grounded ? actor.step : 0;
    world.engine.queryAABB(box, f => {
        const r = world.bodies.get(f.getUserData()?.bodyId), e = r?.elevation;
        if (!e || e.kind === 'actor' || f.isSensor() || !f.testPoint(p) ||
            !record.fixtures.some(own => !own.isSensor() && own.shouldCollide(f) && f.shouldCollide(own))) return true;
        const z = surfaceZ(r, x, y);
        if (e.kind === 'water') water = Math.max(water, z);
        else if (z <= foot + step + EPS || (actor.grounded && r.id === actor.support && e.axis)) {
            if (z > floor || (z === floor && (id === null || r.id === actor.support))) {
                floor = z;
                id = r.id;
            }
        } else if (e.thickness && !r.config.oneWay) ceiling = Math.min(ceiling, z - e.thickness);
        return true;
    });
    const depth = Math.max(0, water - floor);
    const swimming = actor.swim > 0 && depth >= (actor.swimming ? actor.swim * 0.8 : actor.swim);
    if (swimming) floor = Math.max(floor, water - actor.swim);
    const slope = id && world.bodies.get(id)?.elevation;
    const rampEnd = slope?.axis ? Math.max(slope.lo, slope.hi) : 0;
    return {floor, id, ceiling, water, depth, swimming, rampEnd};
};

export const configureElevation = (world, record, z, size) => {
    world.contactsDirty = true;
    if (!(height(size) > 0)) {
        record.elevation = null;
        return;
    }
    const a = record.elevation = {kind: 'actor', z: height(z), height: height(size), step: 8, vz: 0, projection: 1,
        grounded: false, support: null, floor: 0, clearance: -1, swim: 0, swimming: false, depth: 0, immersed: 0};
    const p = record.native.getPosition();
    if (record.config.type === 'character') advanceElevation(world, record, p, p.x, p.y, 0);
    return a;
};

export const changeElevation = (world, record, prop, value) => {
    const a = record.elevation;
    if (a?.kind !== 'actor') return;
    if (prop === 'jump') {
        if (a.grounded && height(value) > 0) {
            a.vz = Math.sqrt(2 * gravity(world, record) * height(value));
            a.grounded = false;
            a.support = null;
        }
    } else if (prop === 'z') {
        a.z = height(value);
        a.vz = 0;
        a.grounded = false;
        a.support = null;
        world.contactsDirty = true;
        const p = record.native.getPosition();
        if (record.config.type === 'character') advanceElevation(world, record, p, p.x, p.y, 0);
    } else if (prop === 'height') {
        a.height = Math.max(EPS, height(value));
        world.contactsDirty = true;
    } else if (prop === 'step' || prop === 'swim') a[prop] = height(value);
    else if (prop === 'projection') a.projection = number(value, 1, -10, 10);
    else if (prop === 'painted') a.painted = Number(value) !== 0;
};

export const projection = a => a?.kind === 'actor' ? (a.z - (a.painted ? a.floor : 0)) * a.projection : 0;

// XY 的整段扫掠交给角色控制器。高度按路程分段，避免顺坡上行时跳阶、穿过桥底或落到下一层。
export const advanceElevation = (world, record, start, x, y, dt) => {
    const a = record.elevation, initial = a.z, g = gravity(world, record);
    const n = Math.min(64, Math.max(1, Math.ceil(Math.hypot(x - start.x, y - start.y) * U / 3)));
    let px = start.x, py = start.y, bumped = false, stopped = false;
    for (let i = 1; i <= n; i++) {
        const nx = stopped ? px : start.x + (x - start.x) * i / n;
        const ny = stopped ? py : start.y + (y - start.y) * i / n;
        let c = column(world, record, a, nx, ny);
        // 水平踏上台阶后头顶也要有净空。退回本段起点，不能挤进两个面之间。
        if (Math.max(c.floor, a.z) + a.height > c.ceiling + EPS && (nx !== px || ny !== py)) {
            stopped = true;
            c = column(world, record, a, px, py);
        } else {
            px = nx;
            py = ny;
        }
        const h = dt / n;
        const follow = a.grounded && (c.floor >= a.z - a.step - EPS || (a.support && c.id === a.support));
        let next = follow ? c.floor : a.z + (a.vz - g * h / 2) * h;
        a.vz = follow ? 0 : a.vz - g * h;
        if (next + a.height > c.ceiling + EPS) {
            next = Math.max(c.floor, c.ceiling - a.height);
            a.vz = Math.min(0, a.vz);
            bumped = true;
        }
        a.grounded = next <= c.floor + EPS && a.vz <= 0;
        if (a.grounded) a.vz = 0;
        a.z = Math.max(c.floor, next);
        a.support = a.grounded ? c.id : null;
        a.rampEnd = c.rampEnd;
        a.floor = c.floor;
        a.clearance = Number.isFinite(c.ceiling) ? c.ceiling - c.floor : -1;
        a.depth = c.depth;
        a.immersed = Math.max(0, Math.min(c.water - a.z, a.height));
        a.swimming = c.swimming && a.grounded;
    }
    if (a.z !== initial) world.contactsDirty = true;
    return {x: px, y: py, bumped};
};

// 搜索状态包含支撑面。脚下相同 XY 的桥下和桥上是两个节点。
// 每条边和走路共用碰撞扫掠、步高和净空检查，不生成从悬崖跳下或穿过天花板的路径。
const walkEdge = (world, record, node, x, y) => {
    const dx = x - node.x, dy = y - node.y, a = {...node.a};
    const count = Math.max(1, Math.ceil(Math.hypot(dx, dy) * U / 3));
    for (let i = 0; i < count; i++) {
        const px = node.x + dx * i / count, py = node.y + dy * i / count;
        const hit = world.castBody(record, px, py, record.native.getAngle(), dx / count, dy / count, f => {
            const r = world.bodies.get(f.getUserData()?.bodyId);
            return r?.config.type !== 'character' && blocksAt(a, r, px, py);
        }, {grazing: false, grazingCos: 1e-5});
        if (hit) return null;
        const c = column(world, record, a, px + dx / count, py + dy / count);
        if (c.floor + a.height > c.ceiling + EPS ||
            (c.floor < a.z - a.step - EPS && !(a.support && a.support === c.id))) return null;
        a.z = c.floor;
        a.support = c.id;
        a.rampEnd = c.rampEnd;
        a.swimming = c.swimming;
    }
    return a;
};

export const nextElevationStep = (world, record, x, y, z, spacing = 16) => {
    const start = record.native.getPosition(), actor = record.elevation;
    if (actor?.kind !== 'actor' || !actor.grounded) return null;
    const cell = number(spacing, 16, 4, 64) / U;
    const goalX = number(x, 0) / U, goalY = number(y, 0) / U, goalZ = height(z);
    const goal = column(world, record, {...actor, z: goalZ, support: null, step: 0}, goalX, goalY);
    if (Math.abs(goal.floor - goalZ) > EPS || goal.ceiling < goalZ + actor.height - EPS) return null;
    const todo = [{x: start.x, y: start.y, a: actor, i: 0, j: 0, g: 0, f: 0, first: null}];
    const seen = new Set();
    for (let n = 0; todo.length && n < 768; n++) {
        let k = 0;
        for (let i = 1; i < todo.length; i++) if (todo[i].f < todo[k].f) k = i;
        const node = todo[k];
        todo[k] = todo[todo.length - 1];
        todo.pop();
        const key = node.i + ',' + node.j + ',' + (node.a.support ?? '');
        if (seen.has(key)) continue;
        seen.add(key);
        const vx = goalX - node.x, vy = goalY - node.y;
        if (Math.hypot(vx, vy) <= cell * 1.001) {
            const a = walkEdge(world, record, node, goalX, goalY);
            if (a && Math.abs(a.z - goalZ) <= EPS) {
                const length = Math.hypot(vx, vy) || 1;
                return node.first || {x: vx / length, y: vy / length, distance: Math.hypot(vx, vy) * U};
            }
        }
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const i = node.i + dx, j = node.j + dy;
            const px = start.x + i * cell, py = start.y + j * cell;
            const a = walkEdge(world, record, node, px, py);
            if (!a || seen.has(i + ',' + j + ',' + (a.support ?? ''))) continue;
            const g = node.g + 1;
            const f = g + (Math.abs(goalX - px) + Math.abs(goalY - py)) / cell;
            todo.push({i, j, x: px, y: py, a, g, f, first: node.first || {x: dx, y: dy}});
        }
    }
    return null;
};
