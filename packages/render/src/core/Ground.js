/** 地面有多高：一张按格子存的高度图。没有地图时处处是 0。角色站在上面，灯挂在它上面多高也从这里算起。 */
export class Ground {
    constructor () {
        this.left = 0;
        this.bottom = 0;
        this.wide = 1; // 一格多宽多高，世界单位
        this.tall = 1;
        this.cols = 1;
        this.rows = 1;
        this.data = new Float32Array(1);
        this.low = 0;
        this.high = 0;
        this.version = 0; // 显卡上那份据此重传
        this.walls = null; // 落差处的侧面（Solid），见 stage/tilemap/Terrain
        this.ramps = []; // 台阶、斜坡：[左, 下, 右, 上, 下边多高, 上边多高, 几级, 是哪个角色的]，见 Stage.setDrawableSolid
    }

    /** 换一张。data 从最下面一行起。 */
    set (left, bottom, wide, tall, cols, rows, data) {
        Object.assign(this, {left, bottom, wide, tall, cols, rows, data});
        this.low = 0;
        this.high = 0;
        for (const height of data) {
            if (height < this.low) this.low = height;
            if (height > this.high) this.high = height;
        }
        this.version++;
    }

    /** @param {number} self 问的是哪个角色：台阶不会站在它自己上面。 */
    at (x, y, self = 0) {
        for (const [left, bottom, right, top, low, high, steps, owner] of this.ramps) {
            if (owner === self || x < left || x > right || y < bottom || y >= top) continue;
            return low + (high - low) * Math.min(1, Math.ceil((y - bottom) / (top - bottom) * steps + 1e-6) / steps);
        }
        return this.flatAt(x, y);
    }

    /** 不算台阶、斜坡，只看地图。 */
    flatAt (x, y) {
        const column = Math.floor((x - this.left) / this.wide);
        const row = Math.floor((y - this.bottom) / this.tall);
        return column >= 0 && row >= 0 && column < this.cols && row < this.rows ? this.data[row * this.cols + column] : 0;
    }
}
