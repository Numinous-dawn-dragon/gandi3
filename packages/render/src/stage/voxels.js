/**
 * 方块模型：一格一格的小方块，每格一种颜色。舞台和编辑器共用，不依赖渲染器别的部分。
 *
 * 存成 {type: 'voxel', w, d, h 三个方向各几格, size 一格多大（舞台单位）, palette: ['#rrggbb', …], cells}。
 * cells 从最下面一层起，每层从前往后一行行、每行从左到右，连着相同的写成「个数 + 字母」：
 * `.` 是空，A 是第一种颜色，B 是第二种……个数是 1 就不写。例如 3.2AB 是三格空、两格第一种、一格第二种。
 */
export const MAX_SIDE = 128;

const codeOf = i => (i === 0 ? '.' : i <= 26 ? String.fromCharCode(64 + i) : i <= 52 ? String.fromCharCode(70 + i) : String.fromCharCode(0x4E00 + i - 53));
const indexOf = code => (code === 46 ? 0 : code >= 65 && code <= 90 ? code - 64 : code >= 97 && code <= 122 ? code - 70 : code >= 0x4E00 && code < 0x9FFF ? code - 0x4E00 + 53 : -1);
const count = value => Math.max(0, Math.min(MAX_SIDE, Math.floor(Number(value) || 0)));

/** 读出来：每格是 0（空）或者第几种颜色（从 1 起）。写错的地方当空的，problem 说错在哪。 */
export const unpackVoxels = ({w, d, h, cells, palette}) => {
    const [wide, deep, tall] = [w, d, h].map(count);
    const out = new Uint16Array(wide * deep * tall);
    const text = String(cells || '');
    const colors = Array.isArray(palette) ? palette : [];
    let problem = null;
    let at = 0;
    let run = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code >= 48 && code <= 57) {
            run = run * 10 + code - 48;
            continue;
        }
        const color = indexOf(code);
        const next = at + (run || 1);
        if (color < 0 || color > colors.length) problem = problem || `"${text[i]}" has no colour in palette`;
        else if (color > 0) out.fill(color, at, Math.min(next, out.length));
        at = next;
        run = 0;
    }
    if (!problem && at !== out.length) problem = `cells describes ${at} cells, w × d × h is ${out.length}`;
    return {w: wide, d: deep, h: tall, cells: out, palette: colors, problem};
};

/** 存成文字。没用到的颜色去掉。 */
export const packVoxels = (w, d, h, cells, palette) => {
    const known = new Map([[0, 0]]);
    const colors = [];
    let text = '';
    for (let at = 0; at < cells.length;) {
        let end = at + 1;
        while (end < cells.length && cells[end] === cells[at]) end++;
        if (!known.has(cells[at])) {
            colors.push(palette[cells[at] - 1]);
            known.set(cells[at], colors.length);
        }
        text += `${end - at > 1 ? end - at : ''}${codeOf(known.get(cells[at]))}`;
        at = end;
    }
    return {w, d, h, palette: colors, cells: text};
};

/** 每个方向、每一层有没有露着的面。先一遍全找出来，空的层就不用再看。 */
const bareLayers = ({w, d, h, cells}) => {
    const [wd, last] = [w * d, cells.length];
    const bare = [w, w, d, d, h, h].map(n => new Uint8Array(n));
    for (let at = 0, z = 0; z < h; z++) {
        for (let y = 0; y < d; y++) {
            for (let x = 0; x < w; x++, at++) {
                if (cells[at] === 0) continue;
                if (x === 0 || cells[at - 1] === 0) bare[0][x] = 1;
                if (x === w - 1 || cells[at + 1] === 0) bare[1][x] = 1;
                if (y === 0 || cells[at - w] === 0) bare[2][y] = 1;
                if (y === d - 1 || cells[at + w] === 0) bare[3][y] = 1;
                if (at < wd || cells[at - wd] === 0) bare[4][z] = 1;
                if (at + wd >= last || cells[at + wd] === 0) bare[5][z] = 1;
            }
        }
    }
    return bare;
};

/** 一个方向（way：0 左 1 右 2 前 3 后 4 下 5 上）第 s 层的面，同一层里颜色相同、挨着的并成一个大矩形，收进 out。 */
const meshLayer = ({w, d, h, cells}, way, s, out) => {
    const size = [w, d, h];
    const step = [1, w, w * d];
    const axis = way >> 1;
    const side = way & 1 ? 1 : -1;
    const [a, b] = [axis === 0 ? 1 : 0, axis === 2 ? 1 : 2];
    const [wide, tall] = [size[a], size[b]];
    const mask = new Uint16Array(wide * tall);
    const normal = [0, 0, 0];
    normal[axis] = side;
    // 从外面看过去：往右是不是 a 变大，往上是不是 b 变大
    const right = axis === 0 ? side > 0 : axis === 1 ? side < 0 : true;
    const up = axis !== 2 || side > 0;
    const [across, along, next] = [step[a], step[b], side * step[axis]];
    const edge = side > 0 ? s === size[axis] - 1 : s === 0;
    for (let j = 0, m = 0; j < tall; j++) {
        let at = s * step[axis] + j * along;
        for (let i = 0; i < wide; i++, m++, at += across) {
            const color = cells[at];
            mask[m] = color !== 0 && (edge || cells[at + next] === 0) ? color : 0;
        }
    }
    const plane = s + (side > 0 ? 1 : 0);
    const point = (i, j) => {
        const p = [0, 0, 0];
        p[axis] = plane;
        p[a] = i;
        p[b] = j;
        return p;
    };
    for (let j = 0; j < tall; j++) {
        const row = j * wide;
        for (let i = 0; i < wide;) {
            const color = mask[row + i];
            if (color === 0) {
                i++;
                continue;
            }
            let i1 = i + 1;
            while (i1 < wide && mask[row + i1] === color) i1++;
            let j1 = j + 1;
            for (let same = true; j1 < tall; j1++) {
                for (let k = i; k < i1 && same; k++) same = mask[j1 * wide + k] === color;
                if (!same) break;
            }
            for (let k = j; k < j1; k++) mask.fill(0, k * wide + i, k * wide + i1);
            const [l, r] = right ? [i, i1] : [i1, i];
            const [t, u] = up ? [j1, j] : [j, j1];
            const uv = [[l, t], [r, t], [l, u], [r, u]];
            out.push({color, corners: uv.map(p => point(...p)), normal, uv});
            i = i1;
        }
    }
};

/**
 * 露在外面的面。
 * @returns {Array<object>} {color 第几种颜色, corners 左上 右上 左下 右下（单位是格）, normal, uv 四个角在这个面上是第几格}。
 */
export const meshVoxels = grid => {
    const out = [];
    bareLayers(grid).forEach((layers, way) => layers.forEach((bare, s) => bare && meshLayer(grid, way, s, out)));
    return out;
};

const THICK = 8;
/**
 * 同样的面，但是分成一块块记着（一个方向上连着的 8 层是一块）。改了几格只重拼碰到的那几块，别的块还是原来那个数组，
 * 用它的人靠引用就知道哪块没变。编辑器里搭方块要跟得上手，靠的是这个。
 */
export class VoxelMesh {
    constructor (grid) {
        this.reset(grid);
    }

    reset (grid) {
        this.grid = grid;
        this.pieces = [grid.w, grid.w, grid.d, grid.d, grid.h, grid.h].map(n => Array.from({length: Math.ceil(n / THICK)}, () => []));
        bareLayers(grid).forEach((layers, way) => layers.forEach((bare, s) => bare && meshLayer(grid, way, s, this.pieces[way][Math.floor(s / THICK)])));
    }

    /** 这几格就地改过了。 */
    touch (cells) {
        const {grid} = this;
        const size = [grid.w, grid.d, grid.h];
        // 每个方向上碰到了哪几层：这一格自己的面，和两边邻居朝着它的面
        const layers = size.map(n => [new Uint8Array(n), new Uint8Array(n)]);
        for (const cell of cells) {
            for (let axis = 0; axis < 3; axis++) {
                const s = cell[axis];
                layers[axis][0][s] = layers[axis][1][s] = 1;
                if (s + 1 < size[axis]) layers[axis][0][s + 1] = 1;
                if (s > 0) layers[axis][1][s - 1] = 1;
            }
        }
        this.pieces.forEach((pieces, way) => {
            const dirty = layers[way >> 1][way & 1];
            for (let k = 0; k < pieces.length; k++) {
                const [from, to] = [k * THICK, Math.min(dirty.length, (k + 1) * THICK)];
                if (!dirty.subarray(from, to).includes(1)) continue;
                const piece = [];
                for (let s = from; s < to; s++) meshLayer(grid, way, s, piece);
                pieces[k] = piece;
            }
        });
    }

    get chunks () {
        return this.pieces.flatMap(pieces => pieces.filter(({length}) => length > 0));
    }
}

const meshes = new Map(); // 存的文字 → 拼好的面。同一个模型的克隆体只拼一次
export const meshOf = shape => {
    const key = `${shape.w},${shape.d},${shape.h};${(shape.palette || []).length};${shape.cells}`;
    let mesh = meshes.get(key);
    if (!mesh) {
        mesh = meshVoxels(unpackVoxels(shape));
        if (meshes.size >= 64) meshes.delete(meshes.keys().next().value);
        meshes.set(key, mesh);
    }
    return mesh;
};
