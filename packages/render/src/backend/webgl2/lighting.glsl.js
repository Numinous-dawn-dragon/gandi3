import {SECTORS} from '../../core/walls';
import {common, project} from './common.glsl';

/** 光能照进墙里多深：地面朝光那一面的亮边。 */
const RIM = '14.0';

/** 从造型的法线贴图，或者它自己的轮廓和明暗，得到凹凸。 */
export const embossed = `
float heightAt (vec2 texel, vec4 rect, float page, vec4 weights) {
    vec2 at = clamp(texel, vec2(0.5), rect.zw - 0.5);
    return dot(textureLod(atlas, vec3((rect.xy + at) / vec2(textureSize(atlas, 0).xy), page), 0.0), weights);
}

vec3 reliefOf (vec2 uv, vec4 rect, float page, uint id, float relief, float bevel, bool flip) {
    float map = image(link(id).x, 2).z;
    if (map > 0.5 && relief > 0.001) {
        vec4 r = image(uint(map), 0);
        vec2 spot = clamp(uv * r.zw, vec2(0.5), r.zw - 0.5);
        vec3 n = textureLod(masks, vec3((r.xy + spot) / vec2(textureSize(masks, 0).xy), image(uint(map), 1).x), 0.0).rgb * 2.0 - 1.0;
        n.xy *= sign(sprite(id, 1).xy) * relief * vec2(1, flip ? -1 : 1);
        float a = sprite(id, 0).z;
        return normalize(vec3(cos(a) * n.x - sin(a) * n.y, sin(a) * n.x + cos(a) * n.y, max(n.z, 0.05)));
    }
    if (relief <= 0.001 || bevel <= 0.1) return vec3(0, 0, 1);
    vec4 place = sprite(id, 0);
    vec4 shape = sprite(id, 1);
    vec2 grain = rect.zw / max(image(link(id).x, 1).yz * abs(shape.xy), vec2(1e-3));
    vec2 texel = uv * rect.zw;
    vec2 slope = vec2(0);
    for (int i = 0; i < 2; i++) {
        vec2 reach = grain * bevel * (i == 0 ? 1.0 : 0.3);
        vec4 w = i == 0 ? vec4(0, 0, 0, 1) : vec4(0.191, 0.644, 0.065, 0.55);
        vec2 du = vec2(reach.x, 0);
        vec2 dv = vec2(0, reach.y);
        vec2 g = vec2(heightAt(texel + du, rect, page, w) - heightAt(texel - du, rect, page, w),
            heightAt(texel - dv, rect, page, w) - heightAt(texel + dv, rect, page, w));
        slope += g * (i == 0 ? 0.5 : 0.6);
    }
    slope *= sign(shape.xy);
    float c = cos(place.z);
    float n = sin(place.z);
    return normalize(vec3(-vec2(c * slope.x - n * slope.y, n * slope.x + c * slope.y) * relief * 1.6, 1));
}
`;

/** 光照。和 ../webgpu/lighting.wgsl.js 逐段对应，改一边必须改另一边。 */
export const lit = `
${project}
uniform vec4 mood[6]; // 环境光 天光 阳光 太阳方向 [浮雕 斜面 高光 视角] 画面尺寸
uniform sampler2D surfaces;
uniform sampler2DArray lightMap; // 一层是一种「收哪些灯组」
uniform sampler2DArray towardMap;
uniform sampler2DArray apartMap;
vec4 surface (uint id, int column) { return texelFetch(surfaces, cell(id, 3, column), 0); }
${embossed}
float facing (vec3 normal, vec3 toward, bool upright) {
    float d = dot(normal, toward);
    if (upright) return clamp((d + 0.45) / 1.45, 0.0, 1.0) * 1.25;
    return min(max(d, 0.0) / max(toward.z, 0.3), 2.2);
}

float sheen (vec3 normal, vec3 toward) {
    return pow(max(dot(normal, normalize(toward + vec3(0, 0, 1))), 0.0), 24.0) * (1.0 - normal.z);
}

vec2 lightFrom = vec2(-1); // 从画面的别处取光（立着的瓦片取脚下的），x 是负的就是就地
bool bare = false; // 只收墙的影子
struct Light { vec3 ambient; vec3 near; vec3 l; vec3 sun; vec3 sunward; float focus; float specular; bool upright; };
Light gather (uint id, vec3 normal, vec4 a, vec4 b) {
    bool upright = b.z > 0.5 && mood[4].w > 1.5;
    float layer = surface(link(id).z, 2).x;
    vec2 at = gl_FragCoord.xy / mood[5].xy;
    if (upright) {
        vec4 place = sprite(id, 0);
        uvec4 l = link(id);
        float foot = place.y + (image(l.x, 2).y - image(l.x, 1).z) * abs(sprite(id, 1).y) + 2.0;
        at.y = clamp(0.5 + project(vec2(place.x, foot), l.y).y * 0.5, 0.0, 1.0);
    }
    if (lightFrom.x >= 0.0) at = lightFrom;
    vec2 spot = at;
    bool loose = b.w > 3.5; // 不贴着表面：悬空物体的影子不落在它身上
    float mode = loose ? b.w - 4.0 : b.w;
    if (mode > 1.5 && !upright) {
        vec4 place = sprite(id, 0);
        spot = clamp(project(place.xy + vec2(0, place.w), link(id).y).xy * 0.5 + 0.5, 0.0, 1.0);
    }
    vec4 light = textureLod(lightMap, vec3(at, layer), 0.0);
    vec4 apart = textureLod(apartMap, vec3(spot, layer), 0.0);
    float behind = dot(textureLod(lightMap, vec3(spot, layer), 0.0).rgb, vec3(0.2126, 0.7152, 0.0722));
    if (mode > 0.5 && mode < 1.5) light.rgb = behind > 1e-3 ? light.rgb * apart.w / behind : vec3(apart.w);
    else if (behind > 1e-4 && !bare) light.rgb *= clamp((loose ? apart.y : apart.x) / behind, 0.0, 1.0);
    float hidden = mode > 0.5 && mode < 1.5 ? 0.0 : clamp(loose || bare ? apart.z : textureLod(lightMap, vec3(spot, layer), 0.0).a, 0.0, 1.0);
    vec4 toward = textureLod(towardMap, vec3(at, layer), 0.0);
    float reach = length(toward.xyz);
    vec3 l = reach > 1e-4 ? toward.xyz / reach : vec3(0, 0, 1);
    vec3 sunward = mood[3].xyz;
    if (upright) {
        l = vec3(l.x, l.z, -l.y);
        sunward = vec3(sunward.x, sunward.z, -sunward.y);
    }
    float focus = clamp(reach / max(toward.w, 1e-4), 0.0, 1.0);
    float specular = b.y < 0.0 ? mood[4].z : b.y;
    vec3 up = mood[4].w > 0.5 && !upright ? vec3(0, 0, 1) : vec3(0, 1, 0);
    vec3 ambient = max(mood[0].rgb + mood[1].rgb * dot(normal, up) * 1.2, vec3(0));
    vec3 near = light.rgb * a.w;
    vec3 sun = mood[2].rgb * (1.0 - hidden);
    return Light(ambient, near, l, sun, sunward, focus, specular, upright);
}

vec4 shine (vec4 color, uint id, vec3 normal, vec4 a, vec4 b) {
    Light g = gather(id, normal, a, b);
    vec3 arriving = g.ambient + g.sun * facing(normal, g.sunward, g.upright) + g.near * mix(1.0, facing(normal, g.l, g.upright), g.focus);
    vec3 gleam = (g.near * sheen(normal, g.l) * g.focus + g.sun * sheen(normal, g.sunward)) * g.specular * color.a;
    return vec4(mix(color.rgb, color.rgb * arriving + gleam, a.x) + color.rgb * a.z, color.a);
}
/** 造型自己的法线，跟着角色转、跟着镜像。 */
vec3 turned (uint id, vec3 n) {
    vec2 p = n.xy * sign(sprite(id, 1).xy);
    float a = sprite(id, 0).z;
    vec3 t = vec3(cos(a) * p.x - sin(a) * p.y, sin(a) * p.x + cos(a) * p.y, n.z);
    return length(t) > 1e-4 ? normalize(t) : vec3(0, 0, 1);
}
`;

/** 作者给了材质时怎么反光。接在 lit 和 Material 结构体后面。 */
export const litMaterial = `
vec3 reflected (vec4 base, vec3 n, vec3 l, float focus, bool upright, Material m) {
    float angle = dot(n, l);
    float metal = clamp(m.metallic, 0.0, 1.0);
    float gloss = 1.0 - clamp(m.roughness, 0.0, 1.0);
    float shiny = 0.0;
    if (angle > 0.0 && focus > 0.0) {
        shiny = pow(clamp(dot(n, normalize(l + vec3(0, 0, 1))), 0.0, 1.0), 4.0 + 124.0 * gloss * gloss) *
            (0.12 + 0.88 * gloss * gloss) * clamp(m.specular, 0.0, 1.0) * focus * smoothstep(0.0, 0.1, angle);
    }
    return base.rgb * mix(1.0, facing(n, l, upright), focus) * (1.0 - 0.9 * metal) + mix(vec3(base.a), base.rgb, metal) * shiny;
}
vec4 shineMaterial (vec4 color, uint id, vec3 normal, vec4 a, vec4 b, Material m) {
    Light g = gather(id, normal, a, b);
    vec3 c = color.rgb * g.ambient + g.near * reflected(color, normal, g.l, g.focus, g.upright, m) +
        g.sun * reflected(color, normal, g.sunward, 1.0, g.upright, m);
    c = mix(color.rgb, c, a.x * clamp(m.lightMask, 0.0, 1.0)) + color.rgb * a.z + clamp(m.emission, 0.0, 16.0) * color.a;
    return vec4(c, color.a);
}
`;

export const screenVertex = `#version 300 es
precision highp float;
out vec2 uv;
void main () {
    vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
    uv = p;
    gl_Position = vec4(p * 2.0 - 1.0, 0, 1);
}`;

/** 舞台底色受光。 */
export const litFill = `${common}
uniform sampler2DArray atlas;
uniform sampler2DArray masks;
uniform vec4 background;
out vec4 result;
${lit}
void main () { result = shine(background, 0u, vec3(0, 0, 1), surface(0u, 0), surface(0u, 1)); }`;

export const lampVertex = `${common}
uniform sampler2D lights;
uniform vec4 linear;
uniform vec2 offset;
uniform int firstLamp;
out vec2 at;
flat out uint lamp;
void main () {
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
    lamp = uint(gl_InstanceID + firstLamp);
    if (texelFetch(lights, cell(lamp, 6, 3), 0).x > 1.5) {
        vec2 p = corner - offset;
        at = vec2(linear.w * p.x - linear.z * p.y, linear.x * p.y - linear.y * p.x) / (linear.x * linear.w - linear.y * linear.z);
        gl_Position = vec4(corner, 0, 1);
        return;
    }
    vec4 l = texelFetch(lights, cell(lamp, 6, 0), 0);
    float lift = texelFetch(lights, cell(lamp, 6, 4), 0).w;
    at = l.xy + vec2(0, lift * 0.5) + corner * (l.z + lift * 0.5);
    gl_Position = vec4(linear.xy * at.x + linear.zw * at.y + offset, 0, 1);
}`;

/** @param {?object} own 作者写的形状 {head, run}，没有就是普通的灯。 */
export const lampFragment = (own = null) => `${common}
uniform sampler2D lights;
uniform sampler2D shadows;
uniform sampler2D casts;
in vec2 at;
flat in uint lamp;
layout(location = 0) out vec4 light;
layout(location = 1) out vec4 toward;
layout(location = 2) out vec4 halo;
layout(location = 3) out vec4 apart; // 贴地的收到多少 物体收到多少 物体那份太阳被挡多少 没有影子时多少

vec4 castAt (int row, int column) { return texelFetch(casts, cell(uint(row), 2, column), 0); }
float beyond (int row, int from, int count, vec2 p) {
    float far = -1e9;
    for (int i = from; i < from + count; i++) {
        vec4 edge = castAt(row + 2 + i / 2, i % 2);
        far = max(far, dot(edge.xy, p) - edge.z);
    }
    return far;
}
${own ? own.head : ''}
/** 圆盘在 x（-1 到 1）左边的面积，减去一半。 */
float chord (float x) {
    x = clamp(x, -1.0, 1.0);
    return (x * sqrt(1.0 - x * x) + asin(x)) / 3.14159265;
}
/** 物体的影子还剩下多少光：x 贴着地面的，y 别的物体。 */
vec2 past (vec4 list, vec2 p) {
    vec2 left = vec2(1);
    int row = int(list.x);
    for (int i = 0; i < int(list.y); i++) {
        vec4 box = castAt(row, 0);
        vec4 info = castAt(row + 1, 1);
        int corners = int(info.x);
        int foot = int(info.y);
        if (all(greaterThan(p, box.xy)) && all(lessThan(p, box.zw))) {
            vec4 from = castAt(row, 1);
            vec4 soft = castAt(row + 1, 0);
            float along = soft.x < 0.5 ? length(p - from.xy) : dot(p - from.xy, from.zw);
            float edge = max(max(soft.w, soft.y * (along - soft.z)), 0.6);
            float dark = 0.5 - chord(beyond(row, 0, corners, p) / edge);
            if (soft.x < 0.5) dark *= from.z;
            float kept = foot > 0 ? dark * smoothstep(-0.6, 0.6, beyond(row, corners, foot, p)) : dark;
            left *= 1.0 - vec2(info.z > 1.5 && info.z < 2.5 ? kept : dark, info.z < 1.5 ? 0.0 : kept);
        }
        row += 2 + (corners + foot + 1) / 2;
    }
    return left;
}

float turnTo (vec2 from, vec2 to) { return atan(from.x * to.y - from.y * to.x, dot(from, to)); }
float reachTo (vec2 p, vec2 a, vec2 b) {
    vec2 e = b - a;
    return length(p - a - e * clamp(dot(p - a, e) / max(dot(e, e), 1e-4), 0.0, 1.0));
}
/** 光源被墙挡住几成。at 是第几份方向（0 到 1），toward 朝着光源，from 是灯在哪和 1，太阳是 0，half_ 和 spread 是光源半径的张角和它的正弦。 */
float walled (float list, float at, vec2 p, vec2 toward, vec3 from, float half_, float spread) {
    if (list < 0.5) return 0.0;
    int k = clamp(int(at * ${SECTORS}.0), 0, ${SECTORS - 1});
    vec4 pair = texelFetch(shadows, cell(uint(int(list) - 1 + k / 4), 2, (k % 4) / 2), 0);
    vec2 some = k % 2 == 1 ? pair.zw : pair.xy;
    float dark = 0.0;
    for (int i = int(some.x); i < int(some.x + some.y); i++) {
        uint row = uint(texelFetch(shadows, cell(uint(i / 8), 2, (i % 8) / 4), 0)[i % 4]);
        vec4 ab = texelFetch(shadows, cell(row, 2, 0), 0);
        vec2 e = ab.zw - ab.xy;
        vec2 l = from.z > 0.5 ? from.xy - ab.xy : toward;
        vec2 q = p - ab.xy;
        if ((e.x * q.y - e.y * q.x) * (e.x * l.y - e.y * l.x) >= 0.0) continue; // 和光在同一侧
        float a = turnTo(toward, ab.xy - p);
        float b = turnTo(toward, ab.zw - p);
        if (abs(a - b) >= 3.14159265) continue;
        float hidden = chord(sin(clamp(max(a, b), -half_, half_)) / spread) - chord(sin(clamp(min(a, b), -half_, half_)) / spread);
        if (hidden <= 0.0) continue;
        vec2 out_ = vec2(e.y, -e.x) / length(e);
        if (dot(out_, l) > 0.0) { // 朝着光的这一面：光照进去一点，慢慢黑
            vec4 ends = texelFetch(shadows, cell(row, 2, 1), 0);
            float along = dot(q, e) / dot(e, e);
            float deep = abs(dot(q, out_));
            if (along > 1.0 && ends.zw != ab.zw) deep = reachTo(p, ab.zw, ends.zw);
            else if (along < 0.0 && ends.xy != ab.xy) deep = reachTo(p, ends.xy, ab.xy);
            hidden *= smoothstep(0.0, ${RIM}, deep);
        }
        dark += hidden;
    }
    return min(dark, 1.0);
}

void main () {
    vec4 a = texelFetch(lights, cell(lamp, 6, 0), 0);
    vec4 b = texelFetch(lights, cell(lamp, 6, 1), 0);
    vec4 c = texelFetch(lights, cell(lamp, 6, 2), 0);
    vec4 d = texelFetch(lights, cell(lamp, 6, 3), 0);
    if (d.x > 1.5) {
        float half_ = texelFetch(lights, cell(lamp, 6, 5), 0).z;
        float open = 1.0 - walled(d.z, (dot(at, vec2(-c.y, c.x)) - c.z) / c.w, at, c.xy, vec3(0), half_, sin(half_));
        vec2 left = past(texelFetch(lights, cell(lamp, 6, 4), 0), at) * open;
        light = vec4(0, 0, 0, 1.0 - left.x);
        apart = vec4(0, 0, 1.0 - left.y, 0);
        toward = halo = vec4(0);
        return;
    }
    vec2 away = at - a.xy;
    float distance = length(away);
    vec2 more = texelFetch(lights, cell(lamp, 6, 4), 0).zw;
    float r = min(distance / a.z, 1.0);
    float rh = length(away - vec2(0, more.y)) / a.z; // 离看得见的那盏灯多远
    if (r >= 1.0 && rh >= 1.0) discard;
    float window = (1.0 - r * r) * (1.0 - r * r);
    float cone = 1.0;
    if (d.x > 0.5) cone = smoothstep(c.z, c.w, dot(distance > 0.5 ? away / distance : c.xy, c.xy));
    vec2 from = texelFetch(lights, cell(lamp, 6, 5), 0).xy; // 灯戳进墙里时，墙影从墙外算
    vec2 back = from - at;
    float gap = length(back);
    float spread = d.w / max(gap, 1e-3);
    float seen = gap <= d.w ? 1.0 : 1.0 - walled(d.z, fract(atan(-back.y, -back.x) / 6.283185307), at, back / gap, vec3(from, 1), asin(spread), spread);
    vec3 open = b.rgb * window / (1.0 + b.w * 4.0 * r * r) * cone;
    ${own ? `Surface s;
    s.uv = away / a.z;
    s.color = vec4(b.rgb, b.w);
    s.seed = r;
    s.frame = atan(away.y, away.x);
    s.tile = cone;
    s.worldXY = open.rg / max(window, 1e-6);
    s.layer = open.b / max(window, 1e-6);
    ${own.run}
    open = max(s.color.rgb, vec3(0)) * window;` : ''}
    open *= more.x;
    vec3 arriving = open * seen;
    float amount = dot(arriving, vec3(0.2126, 0.7152, 0.0722));
    float fade = max(1.0 - rh, 0.0) * max(1.0 - rh, 0.0);
    float air = rh >= 1.0 ? 0.0 : d.x > 0.5 ? cone * fade * 0.14 : exp(-rh * rh * 30.0) * 0.32 + fade * fade * fade * 0.05;
    light = vec4(arriving, 0);
    toward = vec4(normalize(vec3(-away, a.w)) * amount, amount);
    halo = vec4(b.rgb * air * d.y * seen, 0);
    apart = vec4(amount * past(texelFetch(lights, cell(lamp, 6, 4), 0), at), 0, dot(open, vec3(0.2126, 0.7152, 0.0722)));
}`;

const finish = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform vec4 look[6];
uniform float flip; // 画进图里时上下翻过来存 // 色彩平衡+泛光 [饱和 对比 暗角 色调] 雾 暗角色+宽高比 阳光 泛光阈值
uniform sampler2D source;
uniform sampler2DArray haloMap;
uniform sampler2DArray lightMap;
uniform sampler2D glowMap;
in vec2 uv;
out vec4 result;
vec3 blur (float spread) {
    vec2 t = spread / vec2(textureSize(source, 0));
    vec3 c = textureLod(source, uv, 0.0).rgb * 4.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
        if (x == 0 && y == 0) continue;
        c += textureLod(source, uv + vec2(x, y) * t, 0.0).rgb * (x == 0 || y == 0 ? 2.0 : 1.0);
    }
    return c / 16.0;
}
`;

export const prefilter = `${finish}
void main () {
    vec3 c = min(blur(1.0) + textureLod(haloMap, vec3(uv, 0), 0.0).rgb, vec3(64));
    float top = max(c.r, max(c.g, c.b));
    float soft = clamp(top - look[5].x, 0.0, 2.0 * look[5].y);
    soft = soft * soft / (4.0 * look[5].y + 1e-4);
    result = vec4(c * max(soft, top - look[5].x - look[5].y) / max(top, 1e-4), 1);
}`;
export const down = `${finish}
void main () { result = vec4(blur(1.5), 1); }`;
export const up = `${finish}
void main () { result = vec4(blur(1.0), 1); }`;

export const develop = `${finish}
uniform vec2 origin; // 画面左上角，抖动的花纹按它对齐
void main () {
    vec2 at = vec2(uv.x, flip > 0.5 ? 1.0 - uv.y : uv.y);
    vec4 scene = textureLod(source, at, 0.0);
    vec4 lit = textureLod(lightMap, vec3(at, 0), 0.0);
    vec3 c = scene.rgb + textureLod(haloMap, vec3(at, 0), 0.0).rgb + lit.rgb * look[2].rgb * look[2].w +
        look[4].rgb * (1.0 - clamp(lit.a, 0.0, 1.0)) + textureLod(glowMap, at, 0.0).rgb * look[0].w;
    c *= look[0].rgb;
    if (look[1].w > 0.5) {
        vec3 x = pow(max(c, vec3(0)), vec3(2.2)) * 1.25;
        c = pow(clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0), vec3(1.0 / 2.2));
    } else {
        float peak = max(c.r, max(c.g, c.b));
        if (peak > 1.0) c = mix(c / peak, vec3(1), (1.0 - 1.0 / peak) * 0.6);
    }
    c = (mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, look[1].x) - 0.5) * look[1].y + 0.5;
    float aspect = look[3].w;
    vec2 q = (uv - 0.5) * vec2(aspect, 1) * 2.0;
    float edge = smoothstep(0.55, 1.6, length(q) / max(sqrt(aspect * aspect + 1.0) * 0.72, 1e-3));
    c = mix(c, c * look[3].rgb, edge * look[1].z);
    vec2 pixel = vec2(gl_FragCoord.x, origin.y - gl_FragCoord.y);
    c += (fract(sin(dot(pixel, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
    result = vec4(min(clamp(c, 0.0, 1.0), vec3(max(scene.a, 0.0))), scene.a);
}`;
