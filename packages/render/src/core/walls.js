/**
 * 墙影要用的边。着色器按「灯这个圆盘被这条边遮住几成」算，离墙越远影子越软。
 * 一盏灯把方向（太阳是把横向）分成 SECTORS 份，每份记下哪些边可能遮到它，像素只看自己那份。
 */

export const SECTORS = 64;
/** 一行 8 个数：一条边 [A x, y, B x, y, 前一条边的远端 x, y, 后一条边的远端 x, y]，或者 4 份方向 [从第几个编号起, 几个]，或者 8 个编号。 */
export const WALL_WIDTH = 8;
const TURN = Math.PI * 2;
const MOST = 48; // 一份方向最多几条边，超出的留近的

const cross = (ax, ay, bx, by) => ax * by - ay * bx;

/** 轮廓的每条边接着哪两条：[前一条的远端, 后一条的远端]，不确定的是 null。轮廓不变就不用重算。 */
const neighbours = new WeakMap();
const link = outlines => {
    const fresh = outlines.filter(line => !neighbours.has(line));
    if (fresh.length === 0) return;
    const corners = new Map(); // 角 → 挨着它的边的另一头
    const key = (x, y) => `${Math.round(x * 100)},${Math.round(y * 100)}`;
    const add = (x, y, item) => {
        const k = key(x, y);
        if (corners.has(k)) corners.get(k).push(item);
        else corners.set(k, [item]);
    };
    for (const line of outlines) {
        for (let i = 0; i < line.length; i += 4) {
            if (empty(line, i)) continue;
            add(line[i], line[i + 1], {line, i, far: [line[i + 2], line[i + 3]]});
            add(line[i + 2], line[i + 3], {line, i, far: [line[i], line[i + 1]]});
        }
    }
    for (const line of fresh) {
        const found = [];
        for (let i = 0; i < line.length; i += 4) {
            // 只有两条边碰头的角才知道往哪接；两块只碰一个尖的不算
            const other = (x, y) => {
                const met = corners.get(key(x, y)) || [];
                const rest = met.filter(item => item.line !== line || item.i !== i);
                return met.length === 2 && rest.length === 1 ? rest[0].far : null;
            };
            found.push([other(line[i], line[i + 1]), other(line[i + 2], line[i + 3])]);
        }
        neighbours.set(line, found);
    }
};

const empty = (line, i) => Math.hypot(line[i + 2] - line[i], line[i + 3] - line[i + 1]) < 1e-3;

const areaOf = points => {
    let area = 0;
    for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) area += cross(points[j], points[j + 1], points[i], points[i + 1]);
    return area;
};

/** 一面墙的边，逆时针（墙在左手边）。往里拐的角带上接着的那条边，光照进墙的深度从那里量起。 */
const edgesOf = ({points, outline}) => {
    const flip = areaOf(points) < 0;
    const edges = [];
    const add = (ax, ay, bx, by, before, after) => {
        if (Math.hypot(bx - ax, by - ay) < 1e-3) return;
        const inFrom = before && cross(ax - before[0], ay - before[1], bx - ax, by - ay) < -1e-6;
        const inTo = after && cross(bx - ax, by - ay, after[0] - bx, after[1] - by) < -1e-6;
        edges.push([ax, ay, bx, by, ...(inFrom ? before : [ax, ay]), ...(inTo ? after : [bx, by])]);
    };
    if (outline) {
        const near = neighbours.get(outline);
        for (let i = 0; i < outline.length; i += 4) {
            const [before, after] = near[i / 4];
            if (flip) add(outline[i + 2], outline[i + 3], outline[i], outline[i + 1], after, before);
            else add(outline[i], outline[i + 1], outline[i + 2], outline[i + 3], before, after);
        }
        return edges;
    }
    const n = points.length / 2;
    const at = i => {
        const k = ((flip ? -i : i) % n + n) % n * 2;
        return [points[k], points[k + 1]];
    };
    for (let i = 0; i < n; i++) add(...at(i), ...at(i + 1), at(i - 1), at(i + 2));
    return edges;
};

const inside = (points, x, y) => {
    let within = false;
    for (let i = 0, j = points.length - 2; i < points.length; j = i, i += 2) {
        if ((points[i + 1] > y) !== (points[j + 1] > y) &&
            x < (points[j] - points[i]) * (y - points[i + 1]) / (points[j + 1] - points[i + 1]) + points[i]) within = !within;
    }
    return within;
};

/** 线段 ab 上离 p 最近的点。 */
const nearest = (ax, ay, bx, by, x, y) => {
    const ex = bx - ax;
    const ey = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (y - ay) * ey) / (ex * ex + ey * ey || 1)));
    return [ax + ex * t, ay + ey * t];
};

/** 灯戳进墙里了（提灯贴着墙）：从最近的墙外照。挪得比 limit 还远就算了，返回 null。 */
export const outOfWalls = (walls, x, y, limit) => {
    let [px, py] = [x, y];
    for (let turn = 0; turn < 4; turn++) {
        const wall = walls.find(({points}) => inside(points, px, py));
        if (!wall) break;
        let best = null;
        for (const [ax, ay, bx, by] of wall.edges) {
            const [qx, qy] = nearest(ax, ay, bx, by, px, py);
            const far = Math.hypot(qx - px, qy - py);
            if (!best || far < best[2]) best = [qx, qy, far];
        }
        if (!best) return null;
        const far = best[2] || 1;
        [px, py] = [best[0] + (best[0] - px) / far, best[1] + (best[1] - py) / far];
    }
    return Math.hypot(px - x, py - y) > limit ? null : [px, py];
};

/** 把所有墙的边写进表里，每面墙记住自己的边和它们的行号。返回下一个空行。 */
export const writeWalls = (table, walls) => {
    link(walls.filter(wall => wall.outline).map(wall => wall.outline));
    let row = 0;
    for (const wall of walls) {
        wall.edges = edgesOf(wall);
        wall.first = row;
        table.grow(row + wall.edges.length + 1);
        for (const edge of wall.edges) {
            table.data.set(edge, row * WALL_WIDTH);
            table.touch(row++);
        }
    }
    return row;
};

/** 每份方向的名单写进表里，返回下一个空行。sectors[k] 是 [行号, 多远]。 */
const writeSectors = (table, row, sectors) => {
    const lists = row + SECTORS / 4;
    let at = lists * WALL_WIDTH;
    const total = sectors.reduce((sum, list) => sum + Math.min(list.length, MOST), 0);
    const end = lists + Math.ceil(total / WALL_WIDTH);
    table.grow(end + 1);
    const {data} = table;
    sectors.forEach((list, k) => {
        if (list.length > MOST) list.sort((a, b) => a[1] - b[1]).length = MOST;
        data[row * WALL_WIDTH + k * 2] = at;
        data[row * WALL_WIDTH + k * 2 + 1] = list.length;
        for (const [edge] of list) data[at++] = edge;
    });
    for (let r = row; r < end; r++) table.touch(r);
    return end;
};

const sectorsOf = () => Array.from({length: SECTORS}, () => []);

/** 一盏灯四周的墙影。够不着任何墙返回 row，什么都不写。 */
export const lampWalls = (table, row, walls, x, y, reach, size) => {
    const sectors = sectorsOf();
    let any = false;
    for (const {edges, first} of walls) {
        edges.forEach(([ax, ay, bx, by], i) => {
            const [qx, qy] = nearest(ax, ay, bx, by, x, y);
            const far = Math.hypot(qx - x, qy - y);
            if (far > reach) return;
            any = true;
            const from = Math.atan2(ay - y, ax - x);
            let sweep = Math.atan2(by - y, bx - x) - from;
            if (sweep > Math.PI) sweep -= TURN;
            if (sweep < -Math.PI) sweep += TURN;
            // 圆盘的另一侧看过去，影子会往外斜出一点
            const lean = Math.atan2(size, Math.max(far, 1e-3));
            const low = Math.floor((Math.min(from, from + sweep) - lean) / TURN * SECTORS);
            const high = Math.min(low + SECTORS - 1, Math.floor((Math.max(from, from + sweep) + lean) / TURN * SECTORS));
            for (let k = low; k <= high; k++) sectors[(k % SECTORS + SECTORS) % SECTORS].push([first + i, far]);
        });
    }
    return any ? writeSectors(table, row, sectors) : row;
};

/** 太阳的墙影：方向 (dx, dy) 朝着太阳，横向从 start 起跨 span，half 是太阳半径的张角。 */
export const sunWalls = (table, row, walls, dx, dy, start, span, half, longest) => {
    const sectors = sectorsOf();
    let any = false;
    const lean = Math.tan(half) * longest;
    for (const {edges, first} of walls) {
        edges.forEach(([ax, ay, bx, by], i) => {
            const [a, b] = [[ax, ay], [bx, by]].map(([x, y]) => (y * dx - x * dy - start) / span * SECTORS);
            const low = Math.max(0, Math.floor(Math.min(a, b) - lean / span * SECTORS));
            const high = Math.min(SECTORS - 1, Math.floor(Math.max(a, b) + lean / span * SECTORS));
            const toward = -Math.max(ax * dx + ay * dy, bx * dx + by * dy);
            for (let k = low; k <= high; k++) {
                sectors[k].push([first + i, toward]);
                any = true;
            }
        });
    }
    return any ? writeSectors(table, row, sectors) : row;
};
