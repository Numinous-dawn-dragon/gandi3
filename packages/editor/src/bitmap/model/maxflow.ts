/**
 * 最小割（Boykov–Kolmogorov）。抠图用它在颜色变化最大的地方下刀。
 *
 * 每个点有一份留在前景的分量和一份归到背景的分量，相邻两点分开要付边上的代价；总代价
 * 最小的分法就是结果。容量都用整数，免得浮点误差让增广停不下来。
 */
const NONE = -1;
const ROOT = -2;
const ORPHAN = -3;

export class Graph {
    private readonly count: number;
    private readonly first: Int32Array;
    private readonly head: Int32Array;
    private readonly next: Int32Array;
    private readonly cap: Int32Array;
    /** 正的连着前景，负的连着背景。 */
    private readonly root: Int32Array;
    private arcs = 0;

    constructor (count: number, edges: number) {
        this.count = count;
        this.first = new Int32Array(count).fill(-1);
        this.head = new Int32Array(edges * 2);
        this.next = new Int32Array(edges * 2);
        this.cap = new Int32Array(edges * 2);
        this.root = new Int32Array(count);
    }

    /** keep 是分到背景要付的代价，drop 是分到前景要付的。 */
    pull (i: number, keep: number, drop: number): void {
        this.root[i] += Math.round(keep) - Math.round(drop);
    }

    /** a、b 分到两边要付的代价。 */
    link (a: number, b: number, cost: number): void {
        const {first, head, next, cap} = this;
        const n = this.arcs;
        this.arcs += 2;
        head[n] = b;
        next[n] = first[a];
        first[a] = n;
        head[n + 1] = a;
        next[n + 1] = first[b];
        first[b] = n + 1;
        cap[n] = cap[n + 1] = Math.round(cost);
    }

    /** 1 是前景。 */
    solve (): Uint8Array {
        const {count, first, head, next, cap, root} = this;
        // 每个点通向父节点的那条边；两棵树分别从前景、背景长出来。
        const parent = new Int32Array(count).fill(NONE);
        const back = new Uint8Array(count);
        const seen = new Int32Array(count);
        const depth = new Int32Array(count);
        const queue = new Int32Array(count + 1);
        const queued = new Uint8Array(count);
        let from = 0;
        let to = 0;
        let time = 0;
        const wake = (i: number): void => {
            if (!queued[i]) {
                queued[i] = 1;
                queue[to] = i;
                to = to === count ? 0 : to + 1;
            }
        };
        for (let i = 0; i < count; i++) {
            if (root[i]) {
                parent[i] = ROOT;
                back[i] = root[i] < 0 ? 1 : 0;
                depth[i] = 1;
                wake(i);
            }
        }
        const orphans: number[] = [];

        /** 沿找到的那条路推到有一段满了为止。 */
        const push = (middle: number): void => {
            let flow = cap[middle];
            let i = head[middle ^ 1];
            for (let a = parent[i]; a !== ROOT; a = parent[i]) {
                flow = Math.min(flow, cap[a ^ 1]);
                i = head[a];
            }
            flow = Math.min(flow, root[i]);
            i = head[middle];
            for (let a = parent[i]; a !== ROOT; a = parent[i]) {
                flow = Math.min(flow, cap[a]);
                i = head[a];
            }
            flow = Math.min(flow, -root[i]);

            cap[middle] -= flow;
            cap[middle ^ 1] += flow;
            const cut = (n: number): void => {
                parent[n] = ORPHAN;
                orphans.push(n);
            };
            i = head[middle ^ 1];
            for (let a = parent[i]; a !== ROOT;) {
                const up = head[a];
                cap[a] += flow;
                cap[a ^ 1] -= flow;
                if (!cap[a ^ 1]) cut(i);
                i = up;
                a = parent[i];
            }
            root[i] -= flow;
            if (!root[i]) cut(i);
            i = head[middle];
            for (let a = parent[i]; a !== ROOT;) {
                const up = head[a];
                cap[a ^ 1] += flow;
                cap[a] -= flow;
                if (!cap[a]) cut(i);
                i = up;
                a = parent[i];
            }
            root[i] += flow;
            if (!root[i]) cut(i);
        };

        /** 断了父节点的点另找一个还通到根的；找不到就脱离这棵树。 */
        const adopt = (i: number): void => {
            const side = back[i];
            let best = NONE;
            let least = Infinity;
            for (let a = first[i]; a >= 0; a = next[a]) {
                let j = head[a];
                if (!cap[side ? a : a ^ 1] || back[j] !== side || parent[j] === NONE) {
                    continue;
                }
                let d = 0;
                for (;;) {
                    if (seen[j] === time) {
                        d += depth[j];
                        break;
                    }
                    const up = parent[j];
                    d++;
                    if (up === ROOT) {
                        seen[j] = time;
                        depth[j] = 1;
                        break;
                    }
                    if (up === ORPHAN || up === NONE) {
                        d = Infinity;
                        break;
                    }
                    j = head[up];
                }
                if (d === Infinity) {
                    continue;
                }
                if (d < least) {
                    best = a;
                    least = d;
                }
                for (j = head[a]; seen[j] !== time; j = head[parent[j]]) {
                    seen[j] = time;
                    depth[j] = d--;
                }
            }
            parent[i] = best;
            if (best !== NONE) {
                seen[i] = time;
                depth[i] = least + 1;
                return;
            }
            for (let a = first[i]; a >= 0; a = next[a]) {
                const j = head[a];
                const up = parent[j];
                if (back[j] !== side || up === NONE) {
                    continue;
                }
                if (cap[side ? a : a ^ 1]) {
                    wake(j);
                }
                if (up >= 0 && head[up] === i) {
                    parent[j] = ORPHAN;
                    orphans.push(j);
                }
            }
        };

        let current = -1;
        for (;;) {
            let i = current;
            if (i >= 0) {
                queued[i] = 0;
                if (parent[i] === NONE) i = -1;
            }
            while (i < 0 && from !== to) {
                const j = queue[from];
                from = from === count ? 0 : from + 1;
                queued[j] = 0;
                if (parent[j] !== NONE) i = j;
            }
            if (i < 0) {
                break;
            }
            const side = back[i];
            let middle = -1;
            for (let a = first[i]; a >= 0; a = next[a]) {
                if (!cap[side ? a ^ 1 : a]) {
                    continue;
                }
                const j = head[a];
                if (parent[j] === NONE) {
                    back[j] = side;
                    parent[j] = a ^ 1;
                    seen[j] = seen[i];
                    depth[j] = depth[i] + 1;
                    wake(j);
                } else if (back[j] !== side) {
                    middle = side ? a ^ 1 : a;
                    break;
                } else if (seen[j] <= seen[i] && depth[j] > depth[i]) {
                    parent[j] = a ^ 1;
                    seen[j] = seen[i];
                    depth[j] = depth[i] + 1;
                }
            }
            time++;
            if (middle < 0) {
                current = -1;
                continue;
            }
            // 这个点可能还有别的路，留在手上接着找。
            queued[i] = 1;
            current = i;
            push(middle);
            for (let n = 0; n < orphans.length; n++) {
                adopt(orphans[n]);
            }
            orphans.length = 0;
        }
        return Uint8Array.from(parent, (up, i) => (up !== NONE && !back[i] ? 1 : 0));
    }
}
