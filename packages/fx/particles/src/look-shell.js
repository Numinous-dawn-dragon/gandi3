/**
 * 粒子外观着色器的外壳（新引擎）。作者写 vec4 look(Particle p)，写法和旧渲染器完全一样；
 * 外壳是 GLSL，WebGPU 上由引擎翻译。
 *
 * Surface 的字段借来装粒子的数据：corner 进度、年龄，seed 随机数，layer 大小，cell 速度，
 * tile 寿命，frame 第几帧，mapXY 和 worldXY 是「给着色器」的四个属性（见 render 的 cloudMaterial）。
 */
export const LOOK_PARAMS = {
    time: 'float', distort: 'float', params0: 'vec4', params1: 'vec4', params2: 'vec4', params3: 'vec4', hasTexture: 'float'
};

export const LOOK_SHELL = `
struct Particle { vec2 uv; vec2 local; vec4 color; float progress; float age; float life; float seed; float size; vec2 velocity; vec4 custom; float frame; };
vec4 behind (vec2 offset) { return sampleBehind(vec2(offset.x, -offset.y)); }
float param (int i) {
    int k = clamp(i, 0, 15);
    vec4 row = p_params0;
    if (k >= 4) row = p_params1;
    if (k >= 8) row = p_params2;
    if (k >= 12) row = p_params3;
    return row[k % 4];
}
vec4 sampleMain (vec2 uv) { return p_hasTexture > .5 ? sampleSource(vec2(uv.x, 1.-uv.y)) : vec4(1.); }
float hash21 (vec2 p) { p = fract(p*vec2(123.34, 456.21)); p += dot(p, p+45.32); return fract(p.x*p.y); }
float noise (vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f*f*(3.-2.*f);
    return mix(mix(hash21(i), hash21(i+vec2(1., 0.)), f.x), mix(hash21(i+vec2(0., 1.)), hash21(i+vec2(1., 1.)), f.x), f.y)*2.-1.;
}
float fbm (vec2 p) {
    float v = 0.;
    float a = .5;
    for (int i=0; i<5; i++) { v += a*noise(p); p = p*2.03+vec2(17.1, 3.7); a *= .5; }
    return v;
}
float voronoi (vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    float d = 8.;
    for (int k=0; k<9; k++) {
        vec2 g = vec2(float(k % 3)-1., float(k / 3)-1.);
        d = min(d, length(g+vec2(hash21(i+g), hash21(i+g+19.7))-f));
    }
    return d;
}
vec3 hsv2rgb (vec3 c) { vec3 p = abs(fract(c.xxx+vec3(1., 2./3., 1./3.))*6.-3.); return c.z*mix(vec3(1.), clamp(p-1., 0., 1.), c.y); }
vec3 rgb2hsv (vec3 c) {
    vec4 K = vec4(0., -1./3., 2./3., -1.);
    vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
    vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
    float d = q.x-min(q.w, q.y);
    return vec3(abs(q.z+(q.w-q.y)/(6.*d+1e-10)), d/(q.x+1e-10), q.x);
}
float sdCircle (vec2 p, float r) { return length(p)-r; }
float sdBox (vec2 p, vec2 b) { vec2 d = abs(p)-b; return length(max(d, 0.))+min(max(d.x, d.y), 0.); }
float sdStar (vec2 p, float r) {
    vec2 acs = vec2(.809017, .587785);
    vec2 ecs = vec2(.258819, .965926);
    float bn = mod(atan(p.x, p.y), 1.256637)-.628318;
    p = length(p)*vec2(cos(bn), abs(sin(bn)));
    p -= r*acs;
    p += ecs*clamp(-dot(p, ecs), 0., r*acs.y/ecs.y);
    return length(p)*sign(p.x);
}
/*USER*/
vec4 shade (Surface s) {
    Particle p = Particle(s.uv, s.uv*2.-1., s.color, s.corner.x, s.corner.y, s.tile, s.seed, s.layer, s.cell, vec4(s.mapXY, s.worldXY), s.frame);
    return look(p);
}`;
