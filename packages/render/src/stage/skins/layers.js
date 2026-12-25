import {Effect} from '../../core/effect';
import {Mesh} from '../../core/Mesh';
import {makeCanvas} from './Skin';

/** 造型编辑器里的混合模式，次序就是着色器里的编号。 */
const MODES = [
    'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'color-dodge', 'color-burn', 'hard-light',
    'soft-light', 'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'
];

/** 公式照 W3C 的 Compositing and Blending。b 是后面的颜色，s 是这一层的。 */
const BLEND = `
float dodge (float b, float s) { return b <= 0. ? 0. : (s >= 1. ? 1. : min(1., b / max(1. - s, 1e-5))); }
float burn (float b, float s) { return b >= 1. ? 1. : (s <= 0. ? 0. : 1. - min(1., (1. - b) / max(s, 1e-5))); }
float hard (float b, float s) { return s <= .5 ? b * 2. * s : b + (2. * s - 1.) - b * (2. * s - 1.); }
float soft (float b, float s) {
    float d = b <= .25 ? ((16. * b - 12.) * b + 4.) * b : sqrt(max(b, 0.));
    return s <= .5 ? b - (1. - 2. * s) * b * (1. - b) : b + (2. * s - 1.) * (d - b);
}
float lum (vec3 c) { return dot(c, vec3(.3, .59, .11)); }
float satOf (vec3 c) { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }
vec3 setLum (vec3 c, float l) {
    vec3 v = c + (l - lum(c));
    float low = min(v.r, min(v.g, v.b));
    float high = max(v.r, max(v.g, v.b));
    float m = lum(v);
    if (low < 0.) v = m + (v - m) * m / max(m - low, 1e-5);
    if (high > 1.) v = m + (v - m) * (1. - m) / max(high - m, 1e-5);
    return v;
}
vec3 setSat (vec3 c, float s) {
    float low = min(c.r, min(c.g, c.b));
    float range = satOf(c);
    return range > 0. ? (c - low) * s / max(range, 1e-5) : vec3(0.);
}
vec3 mixed (vec3 b, vec3 s, float mode) {
    int m = int(mode + .5);
    if (m == 1) return b * s;
    if (m == 2) return b + s - b * s;
    if (m == 3) return vec3(hard(s.r, b.r), hard(s.g, b.g), hard(s.b, b.b));
    if (m == 4) return min(b, s);
    if (m == 5) return max(b, s);
    if (m == 6) return vec3(dodge(b.r, s.r), dodge(b.g, s.g), dodge(b.b, s.b));
    if (m == 7) return vec3(burn(b.r, s.r), burn(b.g, s.g), burn(b.b, s.b));
    if (m == 8) return vec3(hard(b.r, s.r), hard(b.g, s.g), hard(b.b, s.b));
    if (m == 9) return vec3(soft(b.r, s.r), soft(b.g, s.g), soft(b.b, s.b));
    if (m == 10) return abs(b - s);
    if (m == 11) return b + s - 2. * b * s;
    if (m == 12) return setLum(setSat(s, satOf(b)), lum(b));
    if (m == 13) return setLum(setSat(b, satOf(s)), lum(b));
    if (m == 14) return setLum(s, lum(b));
    if (m == 15) return setLum(b, lum(s));
    return s;
}
`;

const PLAIN = `vec4 shade (Surface s) {
    vec4 c = texture(p_picture, s.uv);
    return vec4(c.rgb * lightHere() * c.a, c.a);
}`;

/** 模糊用黄金角螺旋取 48 个点，一遍就够；半径按造型坐标算，跟着角色一起放大、旋转。 */
const OVER = `${BLEND}
vec4 shade (Surface s) {
    vec4 c = texture(p_picture, s.uv);
    float cover = p_blur > 0. ? texture(p_shape, s.uv).a : 0.;
    if (c.a <= 0. && cover <= 0.) return vec4(0.);
    vec3 back = behindAt(s.uv).rgb;
    if (cover > 0.) {
        vec3 sum = back;
        float total = 1.;
        for (int i=0; i<48; i++) {
            float t = (float(i) + .5) / 48.;
            float r = sqrt(-2. * log(1. - t * .98));
            float turn = float(i) * 2.399963;
            sum += behindAt(s.uv + vec2(cos(turn), sin(turn)) * r * p_blur / p_size).rgb;
            total += 1.;
        }
        back = mix(back, sum / total, cover);
    }
    vec3 light = lightHere();
    vec3 put = mix(back, mixed(clamp(back, 0., 1.), c.rgb * light, p_mode), c.a);
    return vec4(put, 1.);
}`;

const PARAMS = {picture: 'sampler2D', shape: 'sampler2D', mode: 'float', blur: 'float', size: 'vec2'};

/**
 * 带混合模式、背景模糊的造型：按绘制顺序一层一张图，每层一个效果，读着后面已经画好的画面往上画。
 * 同一档清晰度的图所有角色共用。
 */
export class Layers {
    /** @param {Array<object>} slices composite/svgSlices 的 loadSlices 给的。 */
    constructor (skin, slices) {
        this.skin = skin;
        this.slices = slices;
        this.levels = new Map(); // 清晰度 → {parts, images}
        const {width, height, centerX, centerY} = skin;
        this.quad = new Mesh();
        this.quad.reserve(4);
        this.quad.begin();
        for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) this.quad.vertex(u * width - centerX, centerY - v * height, u, v, 0xffffffff);
        this.quad.end();
    }

    /** 这一档清晰度的几层，见 World.parts。 */
    at (level) {
        let made = this.levels.get(level);
        if (made) return made.parts;
        const {width, height} = this.skin;
        const images = [];
        const draw = ({image, box}) => {
            const k = 2 ** level;
            const [canvas, context] = makeCanvas(width * k, height * k);
            if (box) context.drawImage(image, box.x, box.y, box.width, box.height, 0, 0, canvas.width, canvas.height);
            else context.drawImage(image, 0, 0, canvas.width, canvas.height);
            const id = this.skin.stage.images.create(canvas, {width, height, centerX: 0, centerY: 0});
            images.push(id);
            return [id, canvas.width, canvas.height];
        };
        const parts = this.slices.map(({colour, mask, mode, backdropBlur}) => {
            const number = Math.max(0, MODES.indexOf(mode));
            const effect = new Effect(number === 0 && !mask ? PLAIN : OVER, PARAMS);
            effect.set({picture: draw(colour), shape: mask ? draw(mask) : null, mode: number, blur: mask ? backdropBlur : 0, size: [width, height]});
            return {mesh: this.quad, material: effect.material};
        });
        made = {parts, images};
        this.levels.set(level, made);
        return made.parts;
    }

    dispose () {
        for (const {images} of this.levels.values()) for (const image of images) this.skin.stage.images.destroy(image);
        this.levels.clear();
    }
}
