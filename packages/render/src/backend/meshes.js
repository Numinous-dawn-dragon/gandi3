const KEEP = 600; // 这么多帧没画过的网格，显存放掉，再用时重传

/** 第 i 个四边形的四个顶点是 4i 到 4i+3：左上、右上、左下、右下。 */
export const quadIndices = count => {
    const data = new Uint32Array(count * 6);
    for (let i = 0; i < count; i++) data.set([0, 1, 2, 2, 1, 3].map(k => i * 4 + k), i * 6);
    return data;
};

/** 网格在显存里的镜像：内容变了才重传，久不用就放掉。 */
export class MeshPool {
    constructor (make, write, drop) {
        this.make = make;
        this.write = write;
        this.drop = drop;
        this.items = new Map();
        this.frame = 0;
    }

    get (mesh) {
        let item = this.items.get(mesh);
        if (!item) {
            item = this.make(mesh);
            item.version = -1;
            this.items.set(mesh, item);
        }
        if (item.version !== mesh.version) {
            this.write(item, mesh);
            item.version = mesh.version;
        }
        item.used = this.frame;
        return item;
    }

    tick () {
        if (++this.frame % KEEP !== 0) return;
        for (const [mesh, item] of this.items) {
            if (this.frame - item.used < KEEP) continue;
            this.drop(item);
            this.items.delete(mesh);
        }
    }
}
