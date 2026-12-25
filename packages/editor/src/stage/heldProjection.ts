/**
 * 借用舞台的镜头。
 *
 * 作品里的镜头（相机积木、G 相机这类扩展）每走一步都会改画面。借舞台的一方（地图页）每帧写回去的话，
 * 两边轮流赢，画面一秒闪上百次。所以交给渲染器：借着的时候只按借的一方给的投影画，作品改的先收着，还回去再用。
 */
type Matrix = ArrayLike<number>;

interface Stage {
    holdCamera: (matrix: Matrix | null) => void;
}

const owners = new WeakMap<object, object>();

/** 中心在 (x, y)、看得见 width × height 这么大一块舞台的投影（4×4，列主序）。 */
export const projectionAt = (x: number, y: number, width: number, height: number): Matrix => new Float32Array([
    2 / width, 0, 0, 0,
    0, 2 / height, 0, 0,
    0, 0, -1, 0,
    -2 * x / width, -2 * y / height, 0, 1
]);

/**
 * 让渲染器从现在起用这张投影画，直到 `releaseProjection`。重复调用只换矩阵；换了借的人就转给他。
 * @param renderer 渲染器。
 * @param owner 借的一方（同一个对象才能归还）。
 * @param matrix 投影矩阵。
 */
export const holdProjection = (renderer: object, owner: object, matrix: Matrix): void => {
    owners.set(renderer, owner);
    (renderer as Stage).holdCamera(matrix);
};

/** 归还。不是自己借的就什么都不做。 */
export const releaseProjection = (renderer: object, owner: object): void => {
    if (owners.get(renderer) !== owner) return;
    owners.delete(renderer);
    (renderer as Stage).holdCamera(null);
};
