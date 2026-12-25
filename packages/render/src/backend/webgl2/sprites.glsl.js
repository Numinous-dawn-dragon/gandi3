import {common, project} from './common.glsl';
import {lit} from './lighting.glsl';

/** 和 ../webgpu/sprites.wgsl.js 逐行对应，改一边必须改另一边。 */
const tone = `vec3 tone (vec3 rgb, vec4 t, float lightness) {
    float top = max(rgb.r, max(rgb.g, rgb.b));
    float chroma = top - min(rgb.r, min(rgb.g, rgb.b));
    float hue = 0.0;
    if (chroma > 0.0) {
        if (top == rgb.r) hue = (rgb.g - rgb.b) / chroma;
        else if (top == rgb.g) hue = 2.0 + (rgb.b - rgb.r) / chroma;
        else hue = 4.0 + (rgb.r - rgb.g) / chroma;
        hue = fract(hue / 6.0);
    }
    float value = top;
    float sat = chroma / max(top, 1e-4);
    if (t.y != 0.0) {
        if (value < 0.055) { value = 0.055; sat = 1.0; hue = 0.0; }
        else if (sat < 0.09) { sat = 0.09; hue = 0.0; }
        hue = fract(hue + t.y);
    }
    sat = clamp(sat * t.w, 0.0, 1.0);
    value += lightness * (lightness < 0.0 ? value : 1.0 - value);
    vec3 pure = clamp(abs(fract(vec3(hue) + vec3(0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, 0.0, 1.0);
    return clamp(value * mix(vec3(1), pure, sat) + t.z, 0.0, 1.0);
}
`;

export const vertex = `${common}
layout(location = 0) in uint id;
${project}
uniform uint mask;
out vec2 uv;
flat out vec4 rect;
flat out uint who;
flat out vec4 info; // 页号、最近邻（循环的加 2）、不透明度、有特效时的角色编号（没有是 0）
void main () {
    uvec4 l = link(id);
    vec4 shade = sprite(id, 2);
    uv = vec2(0);
    rect = info = vec4(0);
    who = id;
    if ((l.y & 1u) == 0u || (l.w & mask) == 0u || shade.x <= 0.0 || (l.x == 0u && (l.y & 4u) == 0u)) {
        gl_Position = vec4(2, 2, 2, 1);
        return;
    }
    vec4 place = sprite(id, 0);
    vec4 shape = sprite(id, 1);
    if ((l.y & 4u) != 0u) {
        vec2 span = place.zw - place.xy;
        float reach = length(span);
        vec2 along = reach > 1e-6 ? span / reach : vec2(1, 0);
        float radius = shape.x;
        float pad = radius + 1.0;
        vec2 end = vec2(gl_VertexID & 1, gl_VertexID >> 1);
        uv = vec2(mix(-pad, reach + pad, end.x), mix(-pad, pad, end.y));
        vec2 at = place.xy + along * uv.x + vec2(-along.y, along.x) * uv.y;
        gl_Position = project(at, l.y);
        rect = sprite(id, 3);
        info = vec4(-1, reach, radius, 0);
        return;
    }
    vec4 size = image(l.x, 1);
    vec4 center = image(l.x, 2);
    vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    if ((l.y & 192u) != 0u) { // 一直重复到画面外：先看画面四角落在第几份上
        vec4 m;
        vec2 o;
        lensOf(l.y, m, o);
        vec2 low = vec2(1e9);
        vec2 high = vec2(-1e9);
        for (int i = 0; i < 4; i++) {
            vec2 q = vec2(i & 1, i >> 1) * 2.0 - 1.0 - o;
            vec2 w = vec2(m.w * q.x - m.z * q.y, m.x * q.y - m.y * q.x) / (m.x * m.w - m.y * m.z) - place.xy - vec2(0, place.w);
            vec2 p = vec2(cos(place.z) * w.x + sin(place.z) * w.y, cos(place.z) * w.y - sin(place.z) * w.x) / shape.xy + shape.zw;
            vec2 cell = vec2(p.x + center.x, center.y - p.y) / size.yz;
            low = min(low, cell);
            high = max(high, cell);
        }
        vec2 spread = mix(floor(low), ceil(high), corner);
        if ((l.y & 64u) != 0u) corner.x = spread.x;
        if ((l.y & 128u) != 0u) corner.y = spread.y;
    }
    vec2 local = vec2(corner.x * size.y - center.x, center.y - corner.y * size.z);
    vec2 p = (local - shape.zw) * shape.xy;
    float c = cos(place.z);
    float n = sin(place.z);
    vec2 world = vec2(c * p.x - n * p.y, n * p.x + c * p.y) + place.xy + vec2(0, place.w);
    gl_Position = project(world, l.y);
    uv = corner;
    rect = image(l.x, 0);
    info = vec4(size.x, size.w + ((l.y & 192u) != 0u ? 2.0 : 0.0), shade.x, (l.y & 2u) != 0u ? float(id) : 0.0);
}`;

/** @param {{start: string, take: string}} how 怎么从图集里取色：take 要给出 vec4 color，start 放在最前面。 */
export const painting = ({head = '', start, take}) => `${common}
uniform sampler2DArray atlas;
uniform sampler2DArray masks;
in vec2 uv;
flat in vec4 rect;
flat in uint who;
flat in vec4 info;
out vec4 result;
${head}
vec2 warp (vec2 start, vec4 w, vec2 size) {
    vec2 at = fract(start * w.w);
    if (w.z > 0.0) {
        vec2 cells = size / w.z;
        at = (floor(at * cells) + 0.5) / cells;
    }
    vec2 d = at - 0.5;
    float reach = max(1.0 - 2.0 * length(d), 0.0);
    float a = w.y * reach * reach;
    at = vec2(cos(a) * d.x + sin(a) * d.y, cos(a) * d.y - sin(a) * d.x) + 0.5;
    vec2 e = (at - 0.5) * 2.0;
    float r = length(e);
    if (r > 0.0) at = 0.5 + 0.5 * pow(min(r, 1.0), w.x) * max(r, 1.0) * e / r;
    return at;
}

${tone}
// 这里不能用 discard：后面接着算光照、算作者的效果时 D3D 编不过。透明的地方返回 0，混合出来一样
vec4 paint () {
    ${start}
    float grain = length(vec2(dFdx(uv.y), dFdy(uv.y)));
    if (info.x < 0.0) {
        float d = length(vec2(uv.x - clamp(uv.x, 0.0, info.y), uv.y));
        float cover = clamp((info.z - d) / grain + 0.5, 0.0, 1.0);
        if (cover == 0.0) return vec4(0);
        return rect * cover;
    }
    uint id = uint(info.w);
    vec2 at = info.y > 1.5 ? fract(uv) : uv;
    if (id != 0u) at = warp(at, sprite(id, 3), image(link(id).x, 1).yz);
    if (any(lessThan(at, vec2(0))) || any(greaterThan(at, vec2(1)))) return vec4(0);
    ${take}
    if (color.a == 0.0) return vec4(0);
    if (id != 0u && sprite(id, 4).y > 0.0) {
        uint mask = uint(sprite(id, 4).y);
        vec4 shape = image(mask, 0);
        vec2 spot = clamp(at * shape.zw, vec2(0.5), shape.zw - 0.5);
        color *= textureLod(masks, vec3((shape.xy + spot) / vec2(textureSize(masks, 0).xy), image(mask, 1).x), 0.0).a;
        if (color.a == 0.0) return vec4(0);
    }
    if (id != 0u) color = vec4(tone(color.rgb / color.a, sprite(id, 2), sprite(id, 4).x) * color.a, color.a);
    return color * info.z;
}
`;

export const paint = painting({start: '', take: `vec2 texel = at * rect.zw;
    if (mod(info.y, 2.0) > 0.5) texel = floor(texel) + 0.5;
    texel = clamp(texel, vec2(0.5), rect.zw - 0.5);
    vec4 color = textureLod(atlas, vec3((rect.xy + texel) / vec2(textureSize(atlas, 0).xy), info.x), 0.0);`});

export const fragment = `${paint}
void main () { result = paint(); }`;

export const litFragment = `${paint}${lit}
void main () {
    result = paint();
    if (info.x < 0.0) return;
    uint row = link(who).z;
    vec4 a = surface(row, 0);
    vec4 b = surface(row, 1);
    vec3 normal = reliefOf(info.y > 1.5 ? fract(uv) : uv, rect, info.x, who, abs(a.y) * mood[4].x, b.x < 0.0 ? mood[4].y : b.x, a.y < 0.0);
    result = shine(result, who, normal, a, b);
}`;

export const meshVertex = `${common}
layout(location = 0) in uint id;
layout(location = 1) in vec2 corner;
layout(location = 2) in vec2 texcoord;
layout(location = 3) in vec4 tint;
${project}
out vec2 uv;
out vec4 color;
flat out uint owner;
void main () {
    vec4 place = sprite(id, 0);
    vec4 shape = sprite(id, 1);
    vec2 p = (corner - shape.zw) * shape.xy;
    float c = cos(place.z);
    float n = sin(place.z);
    vec2 world = vec2(c * p.x - n * p.y, n * p.x + c * p.y) + place.xy + vec2(0, place.w);
    uint flags = link(id).y;
    gl_Position = project((flags & 16u) != 0u ? corner : world, flags);
    if ((flags & 1u) == 0u) gl_Position = vec4(2, 2, 2, 1);
    uv = texcoord;
    color = tint;
    owner = id;
}`;

export const paintingMesh = (head, take) => `${common}
uniform sampler2DArray atlas;
uniform sampler2DArray masks;
in vec2 uv;
in vec4 color;
flat in uint owner;
out vec4 result;
${tone}${head}
vec4 paint () {
    ${take}
    if (texel.a == 0.0) return vec4(0);
    vec4 shade = sprite(owner, 2);
    if ((link(owner).y & 2u) != 0u) texel = vec4(tone(texel.rgb / texel.a, shade, sprite(owner, 4).x) * texel.a, texel.a);
    return texel * shade.x;
}
`;
export const paintMesh = paintingMesh('', `uvec4 l = link(owner);
    vec3 at = vec3(uv, 0);
    if (l.x != 0u) {
        vec4 rect = image(l.x, 0);
        vec2 spot = clamp(((l.y & 32u) != 0u ? fract(uv) : uv) * rect.zw, vec2(0.5), rect.zw - 0.5);
        if (image(l.x, 1).w > 0.0) spot = floor(spot) + 0.5;
        at = vec3((rect.xy + spot) / vec2(textureSize(atlas, 0).xy), image(l.x, 1).x);
    }
    vec4 texel = textureLod(atlas, at, 0.0) * color;`);

export const meshFragment = `${paintMesh}
void main () { result = paint(); }`;

/** 受光的瓦片：图块集有法线贴图、要按图案做浮雕，或者有立着的瓦片时用。extra 见 TileSkin._quad。 */
export const litTileVertex = `${common}
layout(location = 0) in uint id;
layout(location = 1) in vec2 corner;
layout(location = 2) in vec2 texcoord;
layout(location = 3) in vec4 tint;
layout(location = 4) in vec4 regionIn;
layout(location = 5) in vec4 sheetIn;
layout(location = 6) in vec4 aboutIn;
${project}
out vec2 uv;
out vec4 color;
flat out uint owner;
flat out vec4 region;
flat out vec4 sheet;
flat out vec4 about; // 脚下在画面的哪里 x y，翻转和立着，法线贴图
vec2 toWorld (vec2 at) {
    vec4 place = sprite(id, 0);
    vec4 shape = sprite(id, 1);
    vec2 p = (at - shape.zw) * shape.xy;
    float c = cos(place.z);
    float n = sin(place.z);
    return vec2(c * p.x - n * p.y, n * p.x + c * p.y) + place.xy + vec2(0, place.w);
}
void main () {
    uint flags = link(id).y;
    gl_Position = (flags & 1u) == 0u ? vec4(2, 2, 2, 1) : project(toWorld(corner), flags);
    uv = texcoord;
    color = tint;
    owner = id;
    region = regionIn;
    sheet = sheetIn;
    about = vec4(project(toWorld(aboutIn.xy), flags).xy * 0.5 + 0.5, aboutIn.zw);
}`;

export const litTileFragment = `${paintMesh}
flat in vec4 region;
flat in vec4 sheet;
flat in vec4 about;
${lit}
float tileHeight (vec2 at, vec2 grain) {
    return dot(textureLod(atlas, vec3(clamp(at, region.xy + grain * 0.5, region.xy + region.zw - grain * 0.5), 0), 0.0), vec4(0.12, 0.33, 0.05, 0.5));
}
void main () {
    uint row = link(owner).z;
    vec4 a = surface(row, 0);
    vec4 b = surface(row, 1);
    int turned = int(about.z + 0.5);
    float strength = abs(a.y) * mood[4].x;
    vec3 map = vec3(0, 0, 1);
    if (about.w > 0.5) {
        vec4 r = image(uint(about.w), 0);
        vec2 at = (sheet.xy + (uv - region.xy) / region.zw * sheet.zw) * r.zw;
        map = textureLod(masks, vec3((r.xy + clamp(at, vec2(0.5), r.zw - 0.5)) / vec2(textureSize(masks, 0).xy), image(uint(about.w), 1).x), 0.0).rgb * 2.0 - 1.0;
        map.xy *= vec2(1, a.y < 0.0 ? -1 : 1) * strength;
    } else if (surface(row, 2).y > 0.5) {
        vec2 grain = 1.0 / vec2(textureSize(atlas, 0).xy);
        vec2 d = grain * (b.x < 0.0 ? mood[4].y : b.x);
        map.xy = vec2(tileHeight(uv - vec2(d.x, 0), grain) - tileHeight(uv + vec2(d.x, 0), grain),
            tileHeight(uv + vec2(0, d.y), grain) - tileHeight(uv - vec2(0, d.y), grain)) * 1.6 * strength;
    }
    if ((turned & 4) != 0) map.xy = map.yx;
    map.xy *= vec2((turned & 1) != 0 ? -1 : 1, (turned & 2) != 0 ? -1 : 1);
    if ((turned & 8) != 0) {
        if (mood[4].w > 1.5) lightFrom = clamp(about.xy, 0.0, 1.0);
        else bare = true;
    }
    result = shine(paint(), owner, normalize(vec3(map.xy, max(map.z, 0.05))), a, b);
}`;

export const litMeshFragment = `${paintMesh}${lit}
void main () {
    uint row = link(owner).z;
    result = shine(paint(), owner, vec3(0, 0, 1), surface(row, 0), surface(row, 1));
}`;
