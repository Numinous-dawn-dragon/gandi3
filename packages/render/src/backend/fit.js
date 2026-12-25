/** 源图和目标尺寸不一样时先缩放。 */
export const fit = (source, width = source.width, height = source.height) => {
    if (source.width === width && source.height === height) return source;
    const canvas = new OffscreenCanvas(width, height);
    canvas.getContext('2d').drawImage(source, 0, 0, width, height);
    return canvas;
};
