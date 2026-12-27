import {layerOf} from './program';

/**
 * 「角色特效」扩展的九宫格、平铺、裁剪、模糊、着色。几种可以一起用，写在一个效果里。
 * 次序：先是角色自己的形变特效，再九宫格、平铺、裁剪，然后取色、颜色特效、着色。
 *
 * 九宫格的四个边距是 [左, 上, 右, 下]，都是占造型的几成；nine 是 [宽放大几倍, 高放大几倍, 模式, 0]，
 * 模式 0 不用、1 拉伸、2 中间平铺、3 中间挖空。
 */
const CODE = `
/** 一个方向上的一点落在造型的哪里：[位置, 造型被拉长到几分之一, 是不是中间那段] */
vec3 sliced (float t, float whole, float low, float high, bool again) {
    if (t <= low) { return vec3(t, 1.0, 0.0); }
    if (t >= whole - high) { return vec3(1.0 - whole + t, 1.0, 0.0); }
    float inner = max(1.0 - low - high, 0.0001);
    if (again) { return vec3(low + mod(t - low, inner), 1.0, 1.0); }
    float shrunk = inner / max(whole - low - high, 0.0001);
    return vec3(low + (t - low) * shrunk, shrunk, 1.0);
}
bool cut (vec2 p) {
    vec2 away = p - p_box.xy;
    if (p_clip.x > 1.5) { if (length(away) > p_box.z) { return true; } }
    else if (p_clip.x > 0.5 && (abs(away.x) > p_box.z * 0.5 || abs(away.y) > p_box.w * 0.5)) { return true; }
    if (p_clip.y < 0.5) { return false; }
    float angle = atan(away.y, away.x);
    if (angle < 0.0) { angle += 6.2831853; }
    return angle < p_clip.z || angle > p_clip.w;
}
vec4 shade (Surface s) {
    vec2 p = bentAt(s.uv);
    vec2 k = vec2(1.0);
    if (p_nine.z > 0.5) {
        vec2 t = p * p_nine.xy;
        vec3 x = sliced(t.x, p_nine.x, p_edge.x, p_edge.z, false);
        vec3 y = sliced(t.y, p_nine.y, p_edge.y, p_edge.w, false);
        if (x.z * y.z > 0.5 && p_nine.z > 1.5) {
            if (p_nine.z > 2.5) { return vec4(0.0); }
            x = sliced(t.x, p_nine.x, p_edge.x, p_edge.z, true);
            y = sliced(t.y, p_nine.y, p_edge.y, p_edge.w, true);
        }
        p = vec2(x.x, y.x);
        k = p_nine.xy * vec2(x.y, y.y);
    }
    if (p_tile.x > 0.0) {
        p = fract(p * p_tile);
        k *= p_tile;
    }
    if (cut(p)) { return vec4(0.0); }
    vec4 c;
    if (p_blur.x > 0.0) {
        vec4 sum = vec4(0.0);
        float total = 0.0;
        for (int i = -2; i <= 2; i++) {
            for (int j = -2; j <= 2; j++) {
                float weight = exp(-float(i * i + j * j) / 98.0);
                vec4 near = takeAt(p + vec2(float(i), float(j)) / p_blur, k);
                sum += vec4(near.rgb * near.a, near.a) * weight;
                total += weight;
            }
        }
        c = vec4(sum.rgb / max(sum.a, 0.0001), sum.a / total);
    } else { c = takeAt(p, k); }
    c = tonedAs(c);
    return vec4(mix(c.rgb, p_tint.rgb, p_tint.a), c.a);
}`;

const SOURCE = {
    code: CODE.replace(/\/\*[\s\S]*?\*\//g, ''), wide: true,
    params: Object.entries({nine: 'vec4', edge: 'vec4', tile: 'vec2', clip: 'vec4', box: 'vec4', blur: 'vec2', tint: 'vec4'}).map(([key, type]) => ({key, type}))
};

const numbers = (list, count) => Array.from({length: count}, (_, i) => Number(list && list[i]) || 0);

/** 照扩展记下的几种特效（名字 → 参数）做一层，一种都没有是 null。 */
export const effectLayer = effects => {
    const {nineSlice, gaussianBlur, tint, tile, clipBox} = effects;
    if (!nineSlice && !gaussianBlur && !tint && !tile && !clipBox) return null;
    const layer = layerOf(SOURCE);
    const grown = nineSlice && nineSlice.mode > 0 ? numbers(nineSlice.scale, 2) : [1, 1];
    const times = tile ? numbers(tile.size, 2) : [1, 1];
    layer.values = {
        nine: [...grown, (nineSlice && nineSlice.mode) || 0, 0], edge: numbers(nineSlice && nineSlice.padding, 4),
        tile: tile ? times : [0, 0], blur: numbers(gaussianBlur && gaussianBlur.skinSize, 2), tint: numbers(tint && tint.color, 4),
        clip: clipBox ? [clipBox.mode || 0, clipBox.startEndAngle && clipBox.startEndAngle[2] > 0.5 ? 1 : 0, ...numbers(clipBox.startEndAngle, 2)] : [0, 0, 0, 0],
        box: numbers(clipBox && clipBox.shape, 4)
    };
    layer.place = [grown[0] * times[0], grown[1] * times[1], 0, 0];
    return layer;
};
