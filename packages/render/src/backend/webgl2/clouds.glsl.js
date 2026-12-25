import {common, project} from './common.glsl';
import {lit} from './lighting.glsl';

/** 粒子。和 ../webgpu/clouds.wgsl.js 逐行对应，改一边必须改另一边。 */
/** @param {string} place 声明，put 把世界坐标 world 变成 gl_Position。 */
export const cloudVertexOf = (rich, place = project, put = 'gl_Position = project(world, link(uint(look[0].x)).y);') => `${common}
layout(location = 0) in vec4 box;
layout(location = 1) in vec4 pose;
layout(location = 2) in vec4 tint;
layout(location = 3) in vec4 join;
${rich ? `layout(location = 4) in vec4 customIn;
layout(location = 5) in vec4 aboutIn;
layout(location = 6) in vec4 motionIn;
flat out vec4 custom;
flat out vec4 about;
flat out vec4 motion;` : ''}
${place}
uniform vec4 look[5];
out vec2 spot;
out vec2 world;
out vec4 color;
flat out vec4 frame; // 这一帧在哪一格，下一帧在哪一格
flat out vec2 kind; // 是不是拖尾，往下一帧混多少
vec2 cellOf (float f) { return vec2(mod(f, look[1].x), floor(f / look[1].x)); }
void main () {
    vec2 q = vec2(gl_VertexID & 1, gl_VertexID >> 1) - 0.5;
    float c = cos(pose.x);
    float n = sin(pose.x);
    vec2 p = q * box.zw * look[1].z;
    if (pose.z > 0.5) {
        float t = q.y + 0.5;
        float x = q.x * 2.0 * mix(join.x, join.y, t) * look[1].z;
        p = vec2(x, q.y * box.w + x * mix(join.z, join.w, t));
    }
    world = vec2(p.x * c + p.y * n, p.y * c - p.x * n) + box.xy;
    ${put}
    float first = floor(pose.y + 1e-4);
    frame = vec4(cellOf(first), cellOf(mod(first + 1.0, look[1].x * look[1].y)));
    kind = vec2(pose.z, mod(look[0].w, 2.0) * clamp(pose.y - first, 0.0, 1.0));
    spot = q * 2.0;
    color = tint;
    if (pose.z > 0.5) color.a = mix(pose.w, tint.a, q.y + 0.5);
    ${rich ? 'custom = customIn;\n    about = aboutIn;\n    motion = motionIn;' : ''}
}`;
export const cloudVertex = cloudVertexOf(false);
/** 每颗另带 12 个数，给作者写的外观用。 */
export const richCloudVertex = cloudVertexOf(true);

export const cloudInputs = `${common}
uniform sampler2DArray atlas;
uniform sampler2DArray masks;
uniform vec4 look[5];
in vec2 spot;
in vec2 world;
in vec4 color;
flat in vec4 frame;
flat in vec2 kind;
out vec4 result;

/** 在限定的区域里是 1，外面是 0。 */
float regionAt () {
    if (look[2].z == 0.0) return 1.0;
    vec2 at = world.x * look[3].xy + world.y * look[3].zw + look[4].xy;
    if (look[2].z < 0.0 || any(lessThan(at, vec2(0))) || any(greaterThanEqual(at, vec2(1)))) return 0.0;
    uint id = uint(look[2].z);
    vec4 rect = image(id, 0);
    vec2 inner = rect.xy + clamp(at * rect.zw, vec2(0.5), rect.zw - 0.5);
    float a = textureLod(masks, vec3(inner / vec2(textureSize(masks, 0).xy), image(id, 1).x), 0.0).a;
    return step(max(look[2].w, 1.0 / 255.0), a);
}
`;

export const paintCloud = `${cloudInputs}vec4 picture (vec2 cell) {
    uint id = uint(look[0].y);
    vec4 rect = image(id, 0);
    vec2 size = rect.zw / look[1].xy;
    vec2 at = vec2(spot.x, look[0].w > 1.5 ? spot.y : -spot.y) * 0.5 + 0.5;
    vec2 texel = rect.xy + cell * size + clamp(at * size, vec2(0.5), size - 0.5);
    return textureLod(atlas, vec3(texel / vec2(textureSize(atlas, 0).xy), image(id, 1).x), 0.0);
}
float star (vec2 p) {
    const float an = 0.628318531;
    const float en = 1.308996939;
    vec2 acs = vec2(cos(an), sin(an));
    vec2 ecs = vec2(cos(en), sin(en));
    float bn = mod(atan(p.x, p.y), 2.0 * an) - an;
    p = length(p) * vec2(cos(bn), abs(sin(bn))) - acs;
    p += ecs * clamp(-dot(p, ecs), 0.0, acs.y / ecs.y);
    return length(p) * sign(p.x);
}
float shapeAt (vec2 p, int shape) {
    float r = length(p);
    if (shape == 0) return exp(-4.0 * r * r) * (1.0 - smoothstep(0.85, 1.0, r));
    if (shape == 1) return 1.0 - smoothstep(0.94, 1.0, r);
    if (shape == 3) return (1.0 - smoothstep(0.3, 1.0, abs(p.x))) * (1.0 - abs(p.y));
    if (shape == 4) return 1.0 - smoothstep(0.1, 0.22, abs(r - 0.78));
    if (shape == 5) return 1.0 - smoothstep(-0.04, 0.04, star(p * 1.05));
    if (shape == 7) return max(0.0, 1.0 - r * r) * max(0.0, 1.0 - r * r);
    if (shape == 6) {
        vec2 a = abs(p);
        float cross = exp(-18.0 * a.x * a.x) * (1.0 - a.y) + exp(-18.0 * a.y * a.y) * (1.0 - a.x);
        return clamp(cross, 0.0, 1.0) * (1.0 - smoothstep(0.9, 1.0, r)) + exp(-10.0 * r * r) * 0.6;
    }
    return 1.0;
}
// 这里不能用 discard：后面接着算光照时 D3D 编不过。透明的地方返回 0，混合出来一样
vec4 paint () {
    vec4 texel = vec4(1);
    float cover = 1.0;
    if (look[0].y > 0.5) {
        texel = picture(frame.xy);
        if (kind.y > 0.001) texel = mix(texel, picture(frame.zw), kind.y);
    } else cover = shapeAt(kind.x > 0.5 ? vec2(spot.x, 0) : spot, int(look[0].z));
    float alpha = clamp(texel.a * color.a * cover * look[1].w, 0.0, 1.0);
    alpha *= regionAt();
    if (alpha <= 0.0) return vec4(0);
    return vec4(texel.rgb / max(texel.a, 1e-5) * color.rgb * alpha, alpha);
}
`;

export const cloudFragment = `${paintCloud}
void main () { result = paint(); }`;

export const litCloudFragment = `${paintCloud}${lit}
void main () {
    result = shine(paint(), uint(look[0].x), vec3(0, 0, 1), vec4(look[2].y, look[4].zw, 1), look[4].zwzw);
    result.rgb *= look[2].x;
}`;
