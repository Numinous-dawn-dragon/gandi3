/**
 * 混合方式：颜色和不透明度各自的 [来源系数, 目标系数]，颜色都是预乘过的。
 * 名字用 WebGPU 的，WebGL 那边按 GL 名换算。
 */
export const BLENDS = {
    alpha: [['one', 'one-minus-src-alpha'], ['one', 'one-minus-src-alpha']],
    add: [['one', 'one'], ['one', 'one-minus-src-alpha']],
    multiply: [['dst', 'one-minus-src-alpha'], ['one', 'one-minus-src-alpha']],
    screen: [['one', 'one-minus-src'], ['one', 'one-minus-src-alpha']],
    /** 只添亮，不改不透明度：光晕。 */
    glow: [['one', 'one'], ['zero', 'one']]
};

export const GL_FACTORS = {
    one: 'ONE', zero: 'ZERO', dst: 'DST_COLOR', 'one-minus-src': 'ONE_MINUS_SRC_COLOR', 'one-minus-src-alpha': 'ONE_MINUS_SRC_ALPHA'
};

export const blendOf = name => (BLENDS[name] ? name : 'alpha');
