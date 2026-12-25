/**
 * 一张按行增长的数据表，CPU 上是一整块连续内存，显卡上是它的镜像。
 * 改了哪几页就只上传哪几页，没动过的行没有任何开销。
 */
export const PAGE_SHIFT = 9;
export const PAGE_ROWS = 1 << PAGE_SHIFT;

export class Table {
    /**
     * @param {'f32'|'u32'} type 元素类型。
     * @param {number} width 一行几个元素，4 的倍数（显卡上按 vec4 取）。
     * @param {number} rows 初始行数。
     */
    constructor (type, width, rows = PAGE_ROWS) {
        this.type = type;
        this.width = width;
        this.rows = 0;
        this.grow(rows);
    }

    grow (rows) {
        if (rows <= this.rows) return;
        let size = Math.max(this.rows, PAGE_ROWS);
        while (size < rows) size *= 2;
        const data = new (this.type === 'f32' ? Float32Array : Uint32Array)(size * this.width);
        if (this.data) data.set(this.data);
        this.data = data;
        this.rows = size;
        // 换了一块内存，显卡上那份也要重建，全部重传
        this.dirty = new Uint8Array(size >>> PAGE_SHIFT).fill(1);
        this.anyDirty = true;
    }

    touch (row) {
        this.dirty[row >>> PAGE_SHIFT] = 1;
        this.anyDirty = true;
    }

    /**
     * 把改过的页合并成连续的几段交出去，并清掉记号。
     * @param {function(number, number): void} upload 收 (起始行, 行数)。
     */
    flush (upload) {
        if (!this.anyDirty) return;
        this.anyDirty = false;
        const {dirty} = this;
        for (let page = 0; page < dirty.length; page++) {
            if (!dirty[page]) continue;
            const first = page;
            while (page < dirty.length && dirty[page]) dirty[page++] = 0;
            upload(first << PAGE_SHIFT, (page - first) << PAGE_SHIFT);
        }
    }
}
