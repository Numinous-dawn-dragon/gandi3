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
    glow: [['one', 'one'], ['zero', 'one']],
    /** 从后面的颜色里减掉。第三项是怎么合，不写是相加。 */
    subtract: [['one', 'one', 'reverse-subtract'], ['zero', 'one']],
    /** 后面越亮这里越暗。 */
    invert: [['one-minus-dst', 'one-minus-src'], ['zero', 'one']],
    // 画在透明的画笔层上时，不透明度也要跟着减、跟着乘
    subtractInk: [['one', 'one', 'reverse-subtract'], ['one', 'one', 'reverse-subtract']],
    multiplyInk: [['dst', 'one-minus-src-alpha'], ['dst-alpha', 'one-minus-src-alpha']],
    invertInk: [['one-minus-dst', 'one-minus-src'], ['one-minus-dst-alpha', 'one-minus-src-alpha']]
};

export const GL_FACTORS = {
    one: 'ONE', zero: 'ZERO', dst: 'DST_COLOR', 'dst-alpha': 'DST_ALPHA', 'one-minus-dst': 'ONE_MINUS_DST_COLOR', 'one-minus-dst-alpha': 'ONE_MINUS_DST_ALPHA',
    'one-minus-src': 'ONE_MINUS_SRC_COLOR', 'one-minus-src-alpha': 'ONE_MINUS_SRC_ALPHA'
};

export const blendOf = name => (BLENDS[name] ? name : 'alpha');
/** 画在画笔层上时用哪一种。 */
export const inkBlend = name => (BLENDS[`${name}Ink`] ? `${name}Ink` : blendOf(name));

/** WebGPU 管线的 blend 字段。 */
export const blendState = name => {
    const [color, alpha] = BLENDS[blendOf(name)].map(([srcFactor, dstFactor, operation = 'add']) => ({srcFactor, dstFactor, operation}));
    return {color, alpha};
};
