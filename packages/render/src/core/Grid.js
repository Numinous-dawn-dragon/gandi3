/**
 * 均匀网格，回答「这一片附近有谁」。角色动了只记一笔，等有人问时才重新落格，
 * 所以没有碰撞判断的作品不付任何代价。
 */
const CELL = 64;
const MAX_CELLS = 16; // 占的格子比这还多的（背景、大地图）单独放一张表，每次都算候选

const key = (cx, cy) => (cx + 32768) * 65536 + (cy + 32768);
const cellOf = v => Math.max(-32768, Math.min(32767, Math.floor(v / CELL)));

const drop = (list, id) => {
    const last = list.pop();
    if (last !== id) list[list.indexOf(id)] = last;
};

export class Grid {
    /** @param {function(number, Float64Array): boolean} boundsOf 填 [左, 下, 右, 上]，没有范围返回 false。 */
    constructor (boundsOf) {
        this.boundsOf = boundsOf;
        this.cells = new Map();
        this.large = [];
        this.places = []; // 角色编号 → 它占着的那几张表
        this.queue = [];
        this.queued = [];
        this.box = new Float64Array(4);
        this.seen = [];
        this.round = 0;
    }

    note (id) {
        if (this.queued[id]) return;
        this.queued[id] = true;
        this.queue.push(id);
    }

    /** 和 box 可能相交的角色编号，不重复，顺序不定。 */
    near (box, out) {
        this._settle();
        out.length = 0;
        for (const id of this.large) out.push(id);
        const round = ++this.round;
        const right = cellOf(box[2]);
        const top = cellOf(box[3]);
        for (let cx = cellOf(box[0]); cx <= right; cx++) {
            for (let cy = cellOf(box[1]); cy <= top; cy++) {
                const list = this.cells.get(key(cx, cy));
                if (!list) continue;
                for (const id of list) {
                    if (this.seen[id] === round) continue;
                    this.seen[id] = round;
                    out.push(id);
                }
            }
        }
        return out;
    }

    _settle () {
        for (const id of this.queue) {
            this.queued[id] = false;
            this._place(id);
        }
        this.queue.length = 0;
    }

    _place (id) {
        const {box} = this;
        const old = this.places[id];
        if (!this.boundsOf(id, box)) {
            if (old) this._remove(id, old);
            this.places[id] = null;
            return;
        }
        const left = cellOf(box[0]);
        const bottom = cellOf(box[1]);
        const right = cellOf(box[2]);
        const top = cellOf(box[3]);
        if (old && old.left === left && old.bottom === bottom && old.right === right && old.top === top) return;
        if (old) this._remove(id, old);
        const lists = [];
        if ((right - left + 1) * (top - bottom + 1) > MAX_CELLS) lists.push(this.large);
        else {
            for (let cx = left; cx <= right; cx++) {
                for (let cy = bottom; cy <= top; cy++) {
                    const at = key(cx, cy);
                    let list = this.cells.get(at);
                    if (!list) this.cells.set(at, list = []);
                    lists.push(list);
                }
            }
        }
        for (const list of lists) list.push(id);
        this.places[id] = {left, bottom, right, top, lists};
    }

    _remove (id, place) {
        for (const list of place.lists) drop(list, id);
    }
}
