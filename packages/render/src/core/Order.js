/**
 * 绘制次序：从后到前排着的角色编号，中间允许有空洞（0 号是永远不画的空角色）。
 *
 * 两头都留着余地，所以移到最前、移到最后、新建、删除都不用搬动别人。
 * 只有「前移 n 层」这种要落在中间的才搬内存，搬的也是一整段连续的整数。
 */
const EMPTY = 0;

export class Order {
    constructor (capacity = 1024) {
        this.list = new Uint32Array(capacity);
        this.slot = new Uint32Array(capacity); // 角色编号 → 在 list 里的位置
        this.head = this.tail = capacity >>> 1; // [head, tail) 是用着的一段
        this.count = 0;
        this.dirtyFrom = 0;
        this.dirtyTo = capacity;
    }

    pushFront (id) {
        if (this.tail === this.list.length) this._respace();
        this._put(this.tail++, id);
        this.count++;
    }

    pushBack (id) {
        if (this.head === 0) this._respace();
        this._put(--this.head, id);
        this.count++;
    }

    remove (id) {
        this._put(this.slot[id], EMPTY);
        this.count--;
        // 空洞占到一半就收紧一次，摊到每次删除上是常数
        if (this.tail - this.head > 1024 && this.count * 2 < this.tail - this.head) this._respace();
    }

    toFront (id) {
        if (this.slot[id] === this.tail - 1) return;
        this.remove(id);
        this.pushFront(id);
    }

    toBack (id) {
        if (this.slot[id] === this.head) return;
        this.remove(id);
        this.pushBack(id);
    }

    /** 它前面（更靠后的）有几个角色。 */
    rank (id) {
        this._compact();
        return this.slot[id] - this.head;
    }

    /** 挪到第 rank 个（0 是最后面），越界就停在两头。 */
    moveTo (id, rank) {
        this._compact();
        const {list, head} = this;
        const from = this.slot[id];
        const to = head + Math.max(0, Math.min(this.count - 1, Math.trunc(rank)));
        if (from === to) return;
        if (from < to) list.copyWithin(from, from + 1, to + 1);
        else list.copyWithin(to + 1, to, from);
        list[to] = id;
        const low = Math.min(from, to);
        const high = Math.max(from, to);
        for (let i = low; i <= high; i++) this.slot[list[i]] = i;
        this._mark(low, high + 1);
    }

    /** 整个重排成 ids 这个次序，没提到的留在最后面。返回真的变了没有。 */
    rearrange (ids) {
        this._compact();
        const {list, slot, head, tail} = this;
        const named = new Set(ids);
        const next = [...list.subarray(head, tail)].filter(id => !named.has(id)).concat(ids);
        if (next.every((id, i) => list[head + i] === id)) return false;
        next.forEach((id, i) => {
            list[head + i] = id;
            slot[id] = head + i;
        });
        this._mark(head, tail);
        return true;
    }

    /** 保证装得下编号 id。 */
    reserve (id) {
        if (id < this.slot.length) return;
        const slot = new Uint32Array(Math.max(id + 1, this.slot.length * 2));
        slot.set(this.slot);
        this.slot = slot;
    }

    /** 上传之后调用。 */
    clean () {
        this.dirtyFrom = Infinity;
        this.dirtyTo = 0;
    }

    _put (at, id) {
        this.list[at] = id;
        if (id !== EMPTY) this.slot[id] = at;
        this._mark(at, at + 1);
    }

    _mark (from, to) {
        if (from < this.dirtyFrom) this.dirtyFrom = from;
        if (to > this.dirtyTo) this.dirtyTo = to;
    }

    _compact () {
        if (this.tail - this.head === this.count) return;
        const {list} = this;
        let to = this.head;
        for (let i = this.head; i < this.tail; i++) {
            const id = list[i];
            if (id === EMPTY) continue;
            this.slot[id] = to;
            list[to++] = id;
        }
        this._mark(this.head, this.tail);
        this.tail = to;
    }

    /** 收掉空洞，重新放到正中间，两头各留出至少和现有角色一样多的位置。 */
    _respace () {
        this._compact();
        const used = this.list.subarray(this.head, this.tail);
        let size = this.list.length;
        while (size < this.count * 3 + 2) size *= 2;
        const list = new Uint32Array(size);
        const head = (size - this.count) >>> 1;
        list.set(used, head);
        this.list = list;
        this.head = head;
        this.tail = head + this.count;
        for (let i = head; i < this.tail; i++) this.slot[list[i]] = i;
        this._mark(0, size);
    }
}
