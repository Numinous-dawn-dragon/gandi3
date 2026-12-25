/**
 * 一颗粒子 16 个数，世界坐标：
 *   0  x  y  宽  高
 *   4  旋转（弧度，顺时针）  第几帧  是拖尾的一节吗  拖尾起点的不透明度
 *   8  r  g  b  a（没预乘）
 *  12  拖尾两端的半宽，两端的斜率
 */
export const PARTICLE_WIDTH = 16;

/**
 * 整团粒子共用的样子，20 个数：
 *   0  属于哪个角色  图片编号（0 是画图形）  图形  标志（1 帧间混合 2 图片上下颠倒）
 *   4  图片分几列  几行  放大几倍  浓度
 *   8  亮度  受光  只留在哪张图里面（0 不限 -1 全不画）  那张图不透明到多少算里面
 *  12  世界坐标 → 那张图的 uv，2×3 矩阵
 */
export const LOOK_WIDTH = 20;

/** 没有图片时画的图形。 */
export const SHAPES = {soft: 0, circle: 1, square: 2, streak: 3, flame: 0, ring: 4, star: 5, spark: 6, field: 7};

/** 作者写了外观时每颗另带的数：给着色器的属性 4 个、进度 年龄 随机数 大小、速度 x y 寿命 第几帧。 */
export const RICH_WIDTH = 12;

export const cloudLook = ({
    owner, image = 0, shape = 0, blendFrames = false, flip = false, columns = 1, rows = 1, expand = 1, gain = 1,
    brightness = 1, receive = 0, region = 0, threshold = 0, matrix = [1, 0, 0, 1, 0, 0]
}) => new Float32Array([
    owner, image, shape, (blendFrames ? 1 : 0) + (flip ? 2 : 0), columns, rows, expand, gain,
    brightness, receive, region, threshold, ...matrix, 0, 0
]);

/** 一团粒子：一次实例化绘制画完，几十万颗也只是一条命令。 */
export class Cloud {
    constructor () {
        this.data = new Float32Array(0);
        this.extra = null; // 见 RICH_WIDTH
        this.count = 0;
        this.version = 0;
    }

    /** 直接用调用方那块内存，画之前别再改；改完再 set 一次。 */
    set (data, count, extra = null) {
        this.extra = extra;
        this.data = data;
        this.count = count;
        this.version++;
    }
}
