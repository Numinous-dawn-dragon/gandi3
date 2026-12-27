import {BLOCK} from '../../core/Material';
import {SPACE_ROWS} from '../../core/Staging';
import {projecting, reachScreen} from '../space.glsl';
import {MATERIAL, SURFACE} from '../../core/glsl';
import {common, project} from './common.glsl';
import {lit, litMaterial} from './lighting.glsl';
import {paint, paintMesh} from './sprites.glsl';
import {cloudInputs} from './clouds.glsl';

const struct = (name, fields) => `struct ${name} { ${Object.entries(fields).map(([key, type]) => `${type} ${key};`).join(' ')} };`;

/** 作者代码看得到的一切。和 ../webgpu/materials.wgsl.js 逐段对应，改一边必须改另一边。 */
const NOTHING_IN_FRONT = `
float sampleOcclusion (vec2 p) { return 0.0; }
float sampleLayer (vec2 p) { return 0.0; }
float sampleObject (vec2 p) { return 0.0; }`;

/** 前景：盖在自己上面的东西有多实、最上面的是谁。grid 是 uv 走一格屏幕上走多远。 */
const IN_FRONT = `
uniform sampler2D foreMap;
uniform sampler2D rankMap;
mat2 grid;
vec2 origin;
ivec2 spotOf (vec2 p) { return ivec2(floor(gl_FragCoord.xy + grid * (p - origin))); }
bool outside (ivec2 at) { return any(lessThan(at, ivec2(gdm[0].xy))) || any(greaterThanEqual(at, ivec2(gdm[0].xy + gdm[0].zw))); }
float sampleOcclusion (vec2 p) {
    ivec2 at = spotOf(p);
    return outside(at) ? 0.0 : texelFetch(foreMap, at, 0).a;
}
uint frontRow (vec2 p) {
    ivec2 at = spotOf(p);
    if (outside(at)) return 0u;
    uvec3 b = uvec3(texelFetch(rankMap, at, 0).rgb * 255.0 + 0.5);
    return b.r + b.g * 256u + b.b * 65536u;
}
float sampleLayer (vec2 p) {
    uint row = frontRow(p);
    float n = row == 0u ? 0.0 : sprite(row, 4).w;
    return n > gdm[2].y ? n : 0.0;
}
float sampleObject (vec2 p) { return sampleLayer(p) > 0.0 ? sprite(frontRow(p), 4).z : 0.0; }`;

const DARK = 'vec3 lightHere () { return vec3(1); }';
const BRIGHT = `vec3 lightHere () {
    Light g = gather(0u, vec3(0, 0, 1), vec4(1, 0, 0, 1), vec4(0));
    return g.ambient + g.near + g.sun;
}`;

/** 平着看的画面没有深度，给个中性的值。 */
const NO_SPACE = `
vec3 placeAt (vec2 uv) { return vec3(0); }
float depthAt (vec2 uv) { return 0.0; }
float focusDepth () { return 0.0; }
vec3 screenOf (vec3 place) { return vec3(0); }
float sunAt (vec3 place) { return 1.0; }
vec3 eyePlace () { return vec3(0, 0, 1); }
vec3 sunToward () { return vec3(0, 0, 1); }
vec3 sunTint () { return vec3(0); }
vec4 sampleMirror (vec3 place) { return vec4(0); }`;
/** 整屏的效果：能看到每个像素在世界的哪里。 */
const SEES_ALL = `
uniform vec4 space[${SPACE_ROWS}];
uniform highp sampler2D deepMap;
uniform highp sampler2DShadow sunMap;
float deepAt (vec2 at) { return textureLod(deepMap, vec2(at.x, 1.0 - at.y), 0.0).r; }
float sunDepth (vec3 at) { return textureLod(sunMap, at, 0.0); }
${projecting}
${reachScreen}
vec4 sampleMirror (vec3 place) { return vec4(0); }`;

/** 角色特效里的形变、颜色、和放大几倍取色。只有平着看的角色有。 */
const STILL = `
vec2 bentAt (vec2 p) { return p; }
vec4 tonedAs (vec4 c) { return c; }
vec4 takeAt (vec2 p, vec2 k) { return sampleSource(p); }`;
const MOVED = `
vec2 bentAt (vec2 p) {
    uint id = uint(info.w);
    return id == 0u ? p : warp(p, sprite(id, 3), image(link(id).x, 1).yz);
}
vec4 tonedAs (vec4 c) {
    uint id = uint(info.w);
    return id == 0u ? c : vec4(tone(c.rgb, sprite(id, 2), sprite(id, 4).x), c.a);
}
vec4 takeAt (vec2 p, vec2 k) {
    vec2 was = gStep;
    gStep *= k;
    vec4 c = sampleSource(p);
    gStep = was;
    return c;
}`;
/** 上一帧画完的样子，uv 左上角起。 */
const PAST = `
uniform sampler2D foreMap;
vec4 samplePast (vec2 p) {
    vec2 at = gdm[0].xy + vec2(p.x, gdm[1].z > 0.0 ? 1.0 - p.y : p.y) * gdm[0].zw;
    return textureLod(foreMap, clamp(at, gdm[0].xy + 0.5, gdm[0].xy + gdm[0].zw - 0.5) / vec2(textureSize(foreMap, 0)), 0.0);
}`;

const shell = (source, front = NOTHING_IN_FRONT, light = DARK, reach = NO_SPACE, moved = STILL) => `
${light}
mat2 across; // uv 走一格，屏幕上走多远
vec2 anchor;
uniform vec4 gdm[${BLOCK}];
uniform sampler2D behindMap;
${struct('Surface', SURFACE)}
${struct('Material', MATERIAL)}
vec4 straight (vec4 c) { return c.a > 0.0 ? vec4(c.rgb / c.a, c.a) : vec4(0); }
vec4 readPicture (float id, vec2 at) {
    if (id < 0.5) return vec4(0);
    vec4 r = image(uint(id), 0);
    vec2 inner = r.xy + clamp(at * r.zw, vec2(0.5), r.zw - 0.5);
    return straight(textureLod(masks, vec3(inner / vec2(textureSize(masks, 0).xy), image(uint(id), 1).x), 0.0));
}
vec4 sampleBehind (vec2 offset) {
    vec2 at = gl_FragCoord.xy + clamp(offset, -32.0, 32.0) * vec2(1, -gdm[1].z);
    return straight(textureLod(behindMap, clamp(at, gdm[0].xy + 0.5, gdm[0].xy + gdm[0].zw - 0.5) / vec2(textureSize(behindMap, 0)), 0.0));
}
/** 屏幕上对着 uv 为 p 的那一点，后面画了什么。 */
vec4 behindAt (vec2 p) {
    vec2 at = gl_FragCoord.xy + across * (p - anchor);
    return straight(textureLod(behindMap, clamp(at, gdm[0].xy + 0.5, gdm[0].xy + gdm[0].zw - 0.5) / vec2(textureSize(behindMap, 0)), 0.0));
}
vec4 sampleSource (vec2 p) {
    if (min(p.x, p.y) < 0.0 || max(p.x, p.y) > 1.0) return vec4(0);
    ${source}
}
vec4 samplePrevious (vec2 p) { return sampleSource(p); }
${moved}
${front}
${reach}
Surface surfaceAt (vec4 color, vec2 at) {
    vec2 screen = (gl_FragCoord.xy - gdm[0].xy) / gdm[0].zw;
    if (gdm[1].z > 0.0) screen.y = 1.0 - screen.y;
    return Surface(straight(color), at, screen, gdm[1].xy, 0.0, 0.0, gdm[2].x, gdm[2].y, 0.0, 0.0, 0.0,
        vec2(0), vec2(0), vec2(0), 0.0, 0.0, 0.0, vec2(0), vec3(0), vec3(0, 0, 1), gdm[2].z);
}
`;

const ending = `
    vec4 c = clamp(s.color, 0.0, 1.0);
    return vec4(c.rgb * c.a, c.a);`;

const FROM_ATLAS = `
    return straight(picked(rect, info.x, p * rect.zw, gStep, mod(info.y, 2.0)));`;
const FROM_SCREEN = `
    vec2 at = gdm[0].xy + vec2(p.x, gdm[1].z > 0.0 ? 1.0 - p.y : p.y) * gdm[0].zw;
    return straight(textureLod(behindMap, clamp(at, gdm[0].xy + 0.5, gdm[0].xy + gdm[0].zw - 0.5) / vec2(textureSize(behindMap, 0)), 0.0));`;

const start = 'Material m = Material(vec3(0, 0, 1), vec3(0), 0.5, 0.0, 1.0, 0.0);';

/** 角色。不透明度在作者的效果之后才乘。 */
export const spriteMaterial = ({code, run}, lighting, hasMaterial, raw = false) => `${paint}${lighting ? lit : ''}${shell(FROM_ATLAS, NOTHING_IN_FRONT, DARK, NO_SPACE, MOVED)}${lighting && hasMaterial ? litMaterial : ''}
${start}
${code}
#line 10000 0
vec4 dressed (vec4 color, vec2 at) {
    Surface s = surfaceAt(color, at);
    ${run}
    ${raw ? 'return s.color;' : ending}
}
void main () {
    vec4 color = paint();
    color = dressed(color / info.z, info.y > 1.5 ? fract(uv) : uv) * info.z;
    ${lighting ? `uint row = link(who).z;
    vec4 a = surface(row, 0);
    vec4 b = surface(row, 1);
    ${hasMaterial ? 'result = shineMaterial(color, who, turned(who, m.normal), a, b, m);' : `vec3 normal = reliefOf(info.y > 1.5 ? fract(uv) : uv, rect, info.x, who, abs(a.y) * mood[4].x, b.x < 0.0 ? mood[4].y : b.x, a.y < 0.0);
    result = shine(color, who, normal, a, b);`}` : 'result = color;'}
}`;

/** 整个画面过一遍。 */
export const screenMaterial = ({code, run}, deep = false, past = false) => `${common}
uniform sampler2DArray masks;
in vec2 uv;
out vec4 result;
${shell(FROM_SCREEN, NOTHING_IN_FRONT, DARK, deep ? SEES_ALL : NO_SPACE)}${past ? PAST : ''}
${start}
${code}
#line 10000 0
vec4 dressed (vec4 color, vec2 at) {
    Surface s = surfaceAt(color, at);
    ${run}
    ${ending}
}
void main () {
    vec2 at = vec2(uv.x, gdm[1].z > 0.0 ? 1.0 - uv.y : uv.y);
    vec4 c = sampleSource(at);
    result = dressed(vec4(c.rgb * c.a, c.a), at);
}`;

/** 角色被挡住时再画一层。颜色先照常算一遍，再交给 overlay。 */
export const overlayMaterial = ({code, run, over}) => `${paint}${shell(FROM_ATLAS, IN_FRONT)}
${start}
${code}
#line 10000 0
void main () {
    mat2 slope = mat2(dFdx(uv), dFdy(uv));
    vec4 color = paint();
    grid = inverse(slope);
    origin = uv;
    Surface s = surfaceAt(color / info.z, uv);
    ${run}
    s.occlusion = sampleOcclusion(uv);
    s.frontLayer = sampleLayer(uv);
    s.frontID = sampleObject(uv);
    vec4 put = vec4(0);
    vec4 c;
    ${over}
    result = put * info.z;
}`;

/** 只写下「这个像素上是谁」。 */
export const rankFragment = `${paint}
void main () {
    if (paint().a <= 0.0) discard;
    result = vec4(uvec4(who, who >> 8, who >> 16, 255u) & 255u) / 255.0;
}`;
export const rankMeshFragment = `${paintMesh}
void main () {
    if (paint().a <= 0.0) discard;
    result = vec4(uvec4(owner, owner >> 8, owner >> 16, 255u) & 255u) / 255.0;
}`;

const FROM_MESH = `
    uint worn = link(owner).x;
    if (worn == 0u) return straight(textureLod(atlas, vec3(p, 0), 0.0));
    vec4 r = image(worn, 0);
    return straight(textureLod(atlas, vec3((r.xy + clamp(p * r.zw, vec2(0.5), r.zw - 0.5)) / vec2(textureSize(atlas, 0).xy), image(worn, 1).x), 0.0));`;
const FROM_TILE = `
    vec2 grain = 0.5 / (region.zw * vec2(textureSize(atlas, 0).xy));
    return straight(textureLod(atlas, vec3(region.xy + clamp(p, grain, 1.0 - grain) * region.zw, 0), 0.0));`;

const TILE_FIELDS = `
    s.mapXY = spots.xy;
    s.worldXY = spots.zw;
    s.cell = cellInfo.xy;
    s.tile = cellInfo.z;
    s.frame = cellInfo.w;
    s.corner = corners.xy;
    s.seed = corners.w;
    s.pixelSize = 1.0 / max(region.zw * vec2(textureSize(atlas, 0).xy), vec2(1));`;

/** 网格（软体、轨迹）和瓦片。 */
export const meshMaterial = ({code, run}, lighting, hasMaterial, tile, raw) => `${paintMesh}${tile ? `
flat in vec4 region;
flat in vec4 cellInfo;
in vec4 corners;
in vec4 spots;` : ''}${lighting ? lit : ''}${shell(tile ? FROM_TILE : FROM_MESH, NOTHING_IN_FRONT, lighting ? BRIGHT : DARK)}${lighting && hasMaterial ? litMaterial : ''}
${start}
${code}
#line 10000 0
void main () {
    uint hits = ${tile ? 'uint(corners.z + 0.5)' : '255u'};
    vec2 at = ${tile ? '(uv - region.xy) / region.zw' : 'uv'};
    ${raw ? 'across = inverse(mat2(dFdx(at), dFdy(at)));\n    anchor = at;' : ''}
    Surface s = surfaceAt(paint(), at);
    ${tile ? TILE_FIELDS : ''}
    ${run}
    ${raw ? 'result = s.color * sprite(owner, 2).x;\n    return;' : ''}
    vec4 c = clamp(s.color, 0.0, 1.0);
    vec4 color = vec4(c.rgb * c.a, c.a);
    ${lighting ? `uint row = link(owner).z;
    result = ${hasMaterial ? 'shineMaterial(color, owner, turned(owner, m.normal), surface(row, 0), surface(row, 1), m)' : 'shine(color, owner, vec3(0, 0, 1), surface(row, 0), surface(row, 1))'};` : 'result = color;'}
}`;

export const tileVertex = ({vertex, move}) => `${common}
layout(location = 0) in uint id;
layout(location = 1) in vec2 corner;
layout(location = 2) in vec2 texcoord;
layout(location = 3) in vec4 tint;
layout(location = 4) in vec4 regionIn;
layout(location = 5) in vec4 cellIn;
layout(location = 6) in vec4 cornersIn;
${project}
uniform vec4 gdm[${BLOCK}];
uniform sampler2DArray atlas;
out vec2 uv;
out vec4 color;
flat out uint owner;
flat out vec4 region;
flat out vec4 cellInfo;
out vec4 corners;
out vec4 spots;
${struct('Surface', SURFACE)}
${struct('Material', MATERIAL)}
${vertex}
#line 10000 0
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
    vec2 at = corner;
    vec2 onMap = vec2(at.x + gdm[3].x, gdm[3].y - at.y);
    ${move ? `uint hits = uint(cornersIn.z + 0.5);
    vec2 world = toWorld(at);
    vec4 seen = project(world, flags);
    Surface s = Surface(vec4(1), (texcoord - regionIn.xy) / regionIn.zw, seen.xy * vec2(0.5, -0.5 * gdm[1].z) + 0.5,
        1.0 / max(regionIn.zw * vec2(textureSize(atlas, 0).xy), vec2(1)), 0.0, 0.0, gdm[2].x, gdm[2].y, 0.0, 0.0, 0.0,
        onMap, world, cellIn.xy, cornersIn.w, cellIn.z, cellIn.w, cornersIn.xy, vec3(world, 0), vec3(0, 0, 1), 0.0);
    vec2 moved = vec2(0);
    ${move}
    moved = clamp(moved, -2.0 * gdm[3].zw, 2.0 * gdm[3].zw);
    onMap += moved;
    at += vec2(moved.x, -moved.y);` : ''}
    vec2 there = toWorld(at);
    gl_Position = (flags & 1u) == 0u ? vec4(2, 2, 2, 1) : project(there, flags);
    uv = texcoord;
    color = tint;
    owner = id;
    region = regionIn;
    cellInfo = cellIn;
    corners = cornersIn;
    spots = vec4(onMap, there);
}`;

const FROM_CLOUD = `
    if (look[0].y < 0.5) return vec4(1);
    uint id = uint(look[0].y);
    vec4 r = image(id, 0);
    vec2 size = r.zw / look[1].xy;
    vec2 texel = r.xy + frame.xy * size + clamp(p * size, vec2(0.5), size - 0.5);
    return straight(textureLod(atlas, vec3(texel / vec2(textureSize(atlas, 0).xy), image(id, 1).x), 0.0));`;

/** 粒子。Surface 的字段借来装粒子的数据，对应关系见 fx 的 particles/src/look-shell.js。 */
export const cloudMaterial = ({code, run}, lighting) => `${cloudInputs}
flat in vec4 custom;
flat in vec4 about;
flat in vec4 motion;
${lighting ? lit : ''}${shell(FROM_CLOUD, NOTHING_IN_FRONT, lighting ? BRIGHT : DARK)}
${start}
${code}
#line 10000 0
void main () {
    float inside = regionAt();
    Surface s = surfaceAt(vec4(0), spot * vec2(0.5, 0.5) + 0.5);
    s.color = color;
    s.corner = about.xy;
    s.seed = about.z;
    s.layer = about.w;
    s.cell = motion.xy;
    s.tile = motion.z;
    s.frame = motion.w;
    s.mapXY = custom.xy;
    s.worldXY = custom.zw;
    ${run}
    float alpha = clamp(s.color.a * look[1].w, 0.0, 1.0) * inside;
    result = vec4(clamp(s.color.rgb, 0.0, 64.0) * alpha * look[2].x, alpha);
}`;

export {FROM_CLOUD, shell, start, struct};

/** 灯的形状由作者写。放在 lampFragment 里，见 lighting.glsl.js 的 LAMP_HOOK。 */
export const lampMaterial = ({code, run}) => ({
    head: `uniform vec4 gdm[${BLOCK}];
${struct('Surface', SURFACE)}
${struct('Material', MATERIAL)}
Material m;
vec4 readPicture (float id, vec2 at) { return vec4(0); }
${code}
#line 10000 0`,
    run
});
