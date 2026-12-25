import {RasterNode} from './doc';

/** 矢量造型里的图片节点：像素的读和换。改像素的界面在 bitmap/ui/ImageEditor。 */

/** 把节点的像素抄进一张可以画的画布。 */
export const toCanvas = (node: RasterNode): HTMLCanvasElement => {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(node.width));
    canvas.height = Math.max(1, Math.round(node.height));
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (ctx) {
        ctx.drawImage(node.image, 0, 0, canvas.width, canvas.height);
    }
    return canvas;
};

/**
 * 换掉一个位图节点的像素。
 *
 * `source` 一并清掉：它记的是「这张图原封不动来自哪个文件」，用来在存回去的时
 * 候原样搬运而不重新编码。像素动过之后那份来源就是假的了，留着会把改动丢掉。
 */
export const withPixels = (
    node: RasterNode, canvas: HTMLCanvasElement
): RasterNode => ({
    ...node,
    image: canvas,
    width: canvas.width,
    height: canvas.height,
    source: undefined,
    // 像素动过就不再是那段动图 / 视频了，见 RasterNode.media
    media: undefined
});
