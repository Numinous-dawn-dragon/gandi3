/**
 * 三遍方框模糊，近似高斯。耗时和半径无关。
 *
 * channels 个数挨着存；RGBA 要先预乘，不然透明处的颜色会渗出来。返回的可能是另一个数组。
 */
export const softBlur = (
    data: Float32Array, width: number, height: number, channels: number, radius: number
): Float32Array => {
    const r = Math.max(1, Math.round(radius));
    let from: Float32Array = data;
    let to: Float32Array = new Float32Array(data.length);
    const pass = (lines: number, length: number, step: number, stride: number): void => {
        for (let n = 0; n < lines; n++) {
            for (let c = 0; c < channels; c++) {
                const start = (n * stride) + c;
                let sum = 0;
                for (let i = 0; i <= r && i < length; i++) {
                    sum += from[start + (i * step)];
                }
                for (let i = 0; i < length; i++) {
                    to[start + (i * step)] = sum / ((2 * r) + 1);
                    if (i + r + 1 < length) sum += from[start + ((i + r + 1) * step)];
                    if (i - r >= 0) sum -= from[start + ((i - r) * step)];
                }
            }
        }
        [from, to] = [to, from];
    };
    for (let i = 0; i < 3; i++) {
        pass(height, width, channels, width * channels);
        pass(width, height, width * channels, channels);
    }
    return from;
};
