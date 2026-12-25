// One grid cell stores triangle IDs in draw order, preserving alpha blending
// when a deformed sheet folds across itself. The sampler never advances physics.
// 屏幕坐标的软体也在屏幕坐标里取：渲染器按「固定在屏幕上」画它，问的点已经换算好。
export class SoftSampling {
    constructor(entry) {
        this.entry = entry;
        this.cells = new Map();
        this.triangles = [];
        this.builds = 0;
    }
    prepare() {
        const e = this.entry,
            system = e.world.points,
            geometry = e.geometry?.(),
            mesh = geometry?.mesh || e.record.mesh,
            key =
                (geometry?.revision ?? system.positionRevision) +
                ':' +
                (e.record.topologyRevision || 0);
        if (this.key === key && this.mesh === mesh) return;
        const p = geometry?.pool || system.pool,
            ids = geometry?.indices || e.record.indices,
            nodes = mesh.nodes;
        this.cells.clear();
        this.triangles = [];
        let left = Infinity,
            right = -Infinity,
            bottom = Infinity,
            top = -Infinity;
        for (const i of ids) {
            left = Math.min(left, p.x[i]);
            right = Math.max(right, p.x[i]);
            bottom = Math.min(bottom, p.y[i]);
            top = Math.max(top, p.y[i]);
        }
        const cell = Math.max(
            4,
            Math.sqrt(Math.max(1, (right - left) * (top - bottom)) / Math.max(1, mesh.triangles.length))
        );
        this.cell = cell;
        let entries = 0;
        for (const [a, b, c] of mesh.triangles) {
            const ia = ids[a],
                ib = ids[b],
                ic = ids[c],
                ax = p.x[ia],
                ay = p.y[ia],
                bx = p.x[ib],
                by = p.y[ib],
                cx = p.x[ic],
                cy = p.y[ic],
                det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
            if (Math.abs(det) < 1e-12) continue;
            const index = this.triangles.length;
            this.triangles.push({
                a,
                b,
                c,
                ax,
                ay,
                bx,
                by,
                cx,
                cy,
                det,
                uvA: nodes[a].uv || [0, 0],
                uvB: nodes[b].uv || [0, 0],
                uvC: nodes[c].uv || [0, 0]
            });
            const x0 = Math.floor(Math.min(ax, bx, cx) / cell),
                x1 = Math.floor(Math.max(ax, bx, cx) / cell),
                y0 = Math.floor(Math.min(ay, by, cy) / cell),
                y1 = Math.floor(Math.max(ay, by, cy) / cell);
            if (
                ![x0, x1, y0, y1].every(Number.isSafeInteger) ||
                (x1 - x0 + 1) * (y1 - y0 + 1) > 200000 ||
                entries + (x1 - x0 + 1) * (y1 - y0 + 1) > 200000
            )
                throw Error('软体采样网格超出预算');
            for (let y = y0; y <= y1; y++)
                for (let x = x0; x <= x1; x++) {
                    const k = x + ',' + y;
                    if (!this.cells.has(k)) this.cells.set(k, []);
                    this.cells.get(k).push(index);
                    entries++;
                }
        }
        this.key = key;
        this.mesh = mesh;
        this.builds++;
    }
}
