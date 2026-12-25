/**
 * 油漆桶和魔棒：从一张图里找出一片，结果是一张 0–255 的遮罩。
 *
 * 看哪张图（当前图层、参考图层、所有图层）由外面决定，这里只认像素。
 */

export interface FillOptions {
    /** 0–255，四个通道里最大的差。 */
    tolerance: number;
    /** 只要和落点连着的一片。 */
    contiguous: boolean;
    /** 不超过这么宽的缺口当成封上的。 */
    gap: number;
    /** 往外扩（正）或往里收（负）几像素；填色时压到线稿底下，不留白边。 */
    grow: number;
    /** 边缘平滑；像素画关掉。 */
    smooth: boolean;
}

/**
 * 每个像素到最近目标像素的距离平方（Felzenszwalb 的两遍抛物线法，精确的欧氏距离）。
 */
export const distanceSquared = (target: Uint8Array, width: number, height: number): Float64Array => {
    const FAR = 1e12;
    const out = new Float64Array(width * height);
    for (let i = 0; i < out.length; i++) {
        out[i] = target[i] ? 0 : FAR;
    }
    const n = Math.max(width, height);
    const line = new Float64Array(n);
    const at = new Int32Array(n);
    const from = new Float64Array(n + 1);
    const pass = (start: number, step: number, count: number): void => {
        for (let i = 0; i < count; i++) {
            line[i] = out[start + (i * step)];
        }
        let k = 0;
        at[0] = 0;
        from[0] = -Infinity;
        from[1] = Infinity;
        for (let q = 1; q < count; q++) {
            let s: number;
            do {
                const p = at[k];
                s = ((line[q] + (q * q)) - (line[p] + (p * p))) / (2 * (q - p));
            } while (s <= from[k] && --k >= 0);
            k++;
            at[k] = q;
            from[k] = s;
            from[k + 1] = Infinity;
        }
        k = 0;
        for (let q = 0; q < count; q++) {
            while (from[k + 1] < q) {
                k++;
            }
            out[start + (q * step)] = ((q - at[k]) * (q - at[k])) + line[at[k]];
        }
    };
    for (let x = 0; x < width; x++) {
        pass(x, width, height);
    }
    for (let y = 0; y < height; y++) {
        pass(y * width, 1, width);
    }
    return out;
};

/** 从 seeds 出发，在 open 为 1 的地方四连通地铺开，写进 mark；最多走 limit 步。 */
const spread = (
    open: Uint8Array, mark: Uint8Array, seeds: number[], width: number, height: number, limit = Infinity
): number[] => {
    let edge = seeds;
    const all = [...seeds];
    for (let step = 0; edge.length && step < limit; step++) {
        const next: number[] = [];
        for (const i of edge) {
            const x = i % width;
            const visit = (j: number): void => {
                if (open[j] && !mark[j]) {
                    mark[j] = 1;
                    next.push(j);
                    all.push(j);
                }
            };
            if (x > 0) visit(i - 1);
            if (x < width - 1) visit(i + 1);
            if (i >= width) visit(i - width);
            if (i < width * (height - 1)) visit(i + width);
        }
        edge = next;
    }
    return all;
};

/** 封着缺口铺开。落点挨着线、落在封口带里时返回 null，外面退回普通填充。 */
const spreadClosed = (open: Uint8Array, seed: number, width: number, height: number, gap: number): Uint8Array | null => {
    const radius = gap / 2;
    const wall = open.map(v => (v ? 0 : 1));
    const distance = distanceSquared(wall, width, height);
    // 离线太近的都不走：宽度不超过 gap 的缺口两边的带子接上了，过不去。
    const roomy = new Uint8Array(open.length);
    for (let i = 0; i < roomy.length; i++) {
        roomy[i] = open[i] && distance[i] > radius * radius ? 1 : 0;
    }
    if (!roomy[seed]) {
        return null;
    }
    const mark = new Uint8Array(open.length);
    mark[seed] = 1;
    let filled = spread(roomy, mark, [seed], width, height);
    // 退回到线边上。走的步数刚好是带子的宽，缺口处最多走到口子上。
    filled = spread(open, mark, filled, width, height, Math.ceil(radius));
    /*
     * 尖角里离得远，上面走不到，会漏一小块。剩下的空地里，面积很小、又挨着已填部分的
     * 一并填上；缺口外面是一大片，不会被当成漏掉的角。
     */
    const small = Math.max(4, Math.ceil(gap * gap));
    const seen = mark.slice();
    for (const i of filled) {
        for (const j of [i - 1, i + 1, i - width, i + width]) {
            if (j < 0 || j >= open.length || !open[j] || seen[j] || Math.abs((j % width) - (i % width)) > 1) {
                continue;
            }
            seen[j] = 1;
            const patch = spread(open, seen, [j], width, height);
            if (patch.length <= small) {
                patch.forEach(k => {
                    mark[k] = 1;
                });
            }
        }
    }
    return mark;
};

export const growMask = (mask: Uint8Array, width: number, height: number, by: number, smooth: boolean): Uint8Array => {
    if (by === 0) {
        return mask.map(v => (v ? 255 : 0));
    }
    const out = new Uint8Array(mask.length);
    // 往里收就是把外面往里扩。
    const target = by > 0 ? mask : mask.map(v => (v ? 0 : 1));
    const distance = distanceSquared(target, width, height);
    const reach = Math.abs(by);
    for (let i = 0; i < out.length; i++) {
        const over = reach + 0.5 - Math.sqrt(distance[i]);
        const cover = smooth ? Math.min(1, Math.max(0, over)) : over >= 0.5 ? 1 : 0;
        out[i] = Math.round((by > 0 ? cover : 1 - cover) * 255);
    }
    return out;
};

/** 从 (x, y) 选出一片；落点在图外时是 null。 */
export const pickArea = (
    pixels: Uint8ClampedArray, width: number, height: number, x: number, y: number, options: FillOptions
): Uint8Array | null => {
    const px = Math.floor(x);
    const py = Math.floor(y);
    if (px < 0 || py < 0 || px >= width || py >= height) {
        return null;
    }
    const seed = (py * width) + px;
    const s = seed * 4;
    const [r, g, b, a] = [pixels[s], pixels[s + 1], pixels[s + 2], pixels[s + 3]];
    const open = new Uint8Array(width * height);
    for (let i = 0, p = 0; i < open.length; i++, p += 4) {
        const alpha = pixels[p + 3];
        // 两边都全透明就是一样，不管底下残留的颜色。
        open[i] = (alpha === 0 && a === 0) || Math.max(
            Math.abs(pixels[p] - r), Math.abs(pixels[p + 1] - g), Math.abs(pixels[p + 2] - b), Math.abs(alpha - a)
        ) <= options.tolerance ? 1 : 0;
    }
    let mask: Uint8Array = open;
    if (options.contiguous) {
        const closed = options.gap > 0 ? spreadClosed(open, seed, width, height, options.gap) : null;
        if (closed) {
            mask = closed;
        } else {
            mask = new Uint8Array(open.length);
            mask[seed] = 1;
            spread(open, mask, [seed], width, height);
        }
    }
    return growMask(mask, width, height, options.grow, options.smooth);
};
