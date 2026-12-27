import {BLOCK} from '../../core/Material';
import {SPACE_ROWS} from '../../core/Staging';
import {projectingWGSL, reachScreenWGSL} from '../space.glsl';
import {helpers, structs} from '../../core/glsl';
import {litMaterial} from './lighting.wgsl';

/** 作者代码看得到的一切。和 ../webgl2/materials.glsl.js 逐段对应，改一边必须改另一边。接在角色着色器后面。 */
const NOTHING_IN_FRONT = `
fn sampleOcclusion(p: vec2f) -> f32 { return 0.0; }
fn sampleLayer(p: vec2f) -> f32 { return 0.0; }
fn sampleObject(p: vec2f) -> f32 { return 0.0; }`;

/** 前景：盖在自己上面的东西有多实、最上面的是谁。grid 是 uv 走一格屏幕上走多远。 */
const IN_FRONT = `
@group(3) @binding(0) var foreMap: texture_2d<f32>;
@group(3) @binding(1) var rankMap: texture_2d<f32>;
var<private> grid: mat2x2f;
var<private> origin: vec2f;
fn spotOf(p: vec2f) -> vec2i { return vec2i(floor(here + grid * (p - origin))); }
fn outside(at: vec2i) -> bool { return any(at < vec2i(gdm[0].xy)) || any(at >= vec2i(gdm[0].xy + gdm[0].zw)); }
fn sampleOcclusion(p: vec2f) -> f32 {
    let at = spotOf(p);
    if (outside(at)) { return 0.0; }
    return textureLoad(foreMap, at, 0).a;
}
fn frontRow(p: vec2f) -> u32 {
    let at = spotOf(p);
    if (outside(at)) { return 0u; }
    let b = vec3u(textureLoad(rankMap, at, 0).rgb * 255.0 + 0.5);
    return b.r + b.g * 256u + b.b * 65536u;
}
fn sampleLayer(p: vec2f) -> f32 {
    let row = frontRow(p);
    let n = select(sprites[row].extra.w, 0.0, row == 0u);
    return select(0.0, n, n > gdm[2].y);
}
fn sampleObject(p: vec2f) -> f32 { return select(0.0, sprites[frontRow(p)].extra.z, sampleLayer(p) > 0.0); }`;

const DARK = 'fn lightHere() -> vec3f { return vec3f(1); }';
const BRIGHT = `fn lightHere() -> vec3f {
    let g = gather(0u, vec3f(0, 0, 1), here, array<vec4f, 3>(vec4f(1, 0, 0, 1), vec4f(0), vec4f(0)));
    return g.ambient + g.near + g.sun;
}`;

/** 平着看的画面没有深度，给个中性的值。 */
const NO_SPACE = `
fn placeAt(uv: vec2f) -> vec3f { return vec3f(0); }
fn depthAt(uv: vec2f) -> f32 { return 0.0; }
fn focusDepth() -> f32 { return 0.0; }
fn screenOf(place: vec3f) -> vec3f { return vec3f(0); }
fn sunAt(place: vec3f) -> f32 { return 1.0; }
fn eyePlace() -> vec3f { return vec3f(0, 0, 1); }
fn sunToward() -> vec3f { return vec3f(0, 0, 1); }
fn sunTint() -> vec3f { return vec3f(0); }
fn sampleMirror(place: vec3f) -> vec4f { return vec4f(0); }`;
/** 整屏的效果：能看到每个像素在世界的哪里。many：深度图是多重采样的。 */
const seesAll = many => `
@group(3) @binding(0) var<uniform> space: array<vec4f, ${SPACE_ROWS}>;
@group(3) @binding(1) var deepMap: ${many ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@group(3) @binding(2) var sunMap: texture_depth_2d;
@group(3) @binding(3) var compared: sampler_comparison;
fn deepAt(at: vec2f) -> f32 {
    let size = vec2f(textureDimensions(deepMap));
    return textureLoad(deepMap, vec2i(clamp(at * size, vec2f(0), size - 1.0)), 0);
}
fn sunDepth(at: vec3f) -> f32 { return textureSampleCompareLevel(sunMap, compared, at.xy, at.z); }
${projectingWGSL}
${reachScreenWGSL}
fn sampleMirror(place: vec3f) -> vec4f { return vec4f(0); }`;

/** 角色特效里的形变、颜色、和放大几倍取色。只有平着看的角色有。 */
const STILL = `
fn bentAt(p: vec2f) -> vec2f { return p; }
fn tonedAs(c: vec4f) -> vec4f { return c; }
fn takeAt(p: vec2f, k: vec2f) -> vec4f { return sampleSource(p); }`;
const MOVED = `
fn bentAt(p: vec2f) -> vec2f {
    let id = u32(gInfo.w);
    if (id == 0u) { return p; }
    return warp(p, sprites[id].warp, images[links[id].x].info.yz);
}
fn tonedAs(c: vec4f) -> vec4f {
    let id = u32(gInfo.w);
    if (id == 0u) { return c; }
    return vec4f(tone(c.rgb, sprites[id].tone, sprites[id].extra.x), c.a);
}
fn takeAt(p: vec2f, k: vec2f) -> vec4f {
    let was = gStep;
    gStep *= k;
    let c = sampleSource(p);
    gStep = was;
    return c;
}`;
/** 上一帧画完的样子，uv 左上角起。 */
const PAST = `
@group(3) @binding(0) var pastMap: texture_2d<f32>;
fn samplePast(p: vec2f) -> vec4f {
    let at = gdm[0].xy + vec2f(p.x, select(p.y, 1.0 - p.y, gdm[1].z > 0.0)) * gdm[0].zw;
    return textureSampleLevel(pastMap, behindSampler, clamp(at, gdm[0].xy + 0.5, gdm[0].xy + gdm[0].zw - 0.5) / vec2f(textureDimensions(pastMap)), 0.0);
}`;

const shell = (source, front = NOTHING_IN_FRONT, light = DARK, reach = NO_SPACE, own = helpers, moved = STILL) => `
${light}
var<private> across: mat2x2f; // uv 走一格，屏幕上走多远
var<private> anchor: vec2f;
@group(0) @binding(1) var<uniform> gdm: array<vec4f, ${BLOCK}>;
@group(0) @binding(2) var behindMap: texture_2d<f32>;
@group(0) @binding(3) var behindSampler: sampler;
${structs}
${own}
var<private> here: vec2f;
var<private> gRect: vec4f;
var<private> gInfo: vec4f;
var<private> m: Material;
fn straight(c: vec4f) -> vec4f { return select(vec4f(0), vec4f(c.rgb / max(c.a, 1e-6), c.a), c.a > 0.0); }
fn readPicture(id: f32, at: vec2f) -> vec4f {
    if (id < 0.5) { return vec4f(0); }
    let r = images[u32(id)].rect;
    let inner = r.xy + clamp(at * r.zw, vec2f(0.5), r.zw - 0.5);
    return straight(textureSampleLevel(masks, smooth_, inner / vec2f(textureDimensions(masks)), u32(images[u32(id)].info.x), 0.0));
}
fn sampleBehind(offset: vec2f) -> vec4f {
    let at = here + clamp(offset, vec2f(-32), vec2f(32)) * vec2f(1, -gdm[1].z);
    return straight(textureSampleLevel(behindMap, behindSampler, clamp(at, gdm[0].xy + 0.5, gdm[0].xy + gdm[0].zw - 0.5) / vec2f(textureDimensions(behindMap)), 0.0));
}
/** 屏幕上对着 uv 为 p 的那一点，后面画了什么。 */
fn behindAt(p: vec2f) -> vec4f {
    let at = here + across * (p - anchor);
    return straight(textureSampleLevel(behindMap, behindSampler, clamp(at, gdm[0].xy + 0.5, gdm[0].xy + gdm[0].zw - 0.5) / vec2f(textureDimensions(behindMap)), 0.0));
}
fn sampleSource(p: vec2f) -> vec4f {
    if (min(p.x, p.y) < 0.0 || max(p.x, p.y) > 1.0) { return vec4f(0); }
    ${source}
}
fn samplePrevious(p: vec2f) -> vec4f { return sampleSource(p); }
${moved}
${front}
${reach}
fn surfaceAt(color: vec4f, at: vec2f) -> Surface {
    var s: Surface;
    s.color = straight(color);
    s.uv = at;
    s.screenUV = (here - gdm[0].xy) / gdm[0].zw;
    if (gdm[1].z > 0.0) { s.screenUV.y = 1.0 - s.screenUV.y; }
    s.pixelSize = gdm[1].xy;
    s.objectID = gdm[2].x;
    s.layer = gdm[2].y;
    s.normal = vec3f(0, 0, 1);
    s.cover = gdm[2].z;
    return s;
}
`;

const dressed = ({code, run}, raw = false) => `
${code}
fn dressed(color: vec4f, at: vec2f) -> vec4f {
    m = Material(vec3f(0, 0, 1), vec3f(0), 0.5, 0.0, 1.0, 0.0);
    var s = surfaceAt(color, at);
    ${run}
    ${raw ? 'return s.color;' : `let c = clamp(s.color, vec4f(0), vec4f(1));
    return vec4f(c.rgb * c.a, c.a);`}
}`;

const FROM_ATLAS = `
    return straight(s_picked(gRect, gInfo.x, p * gRect.zw, gStep, gInfo.y % 2.0));`;
const FROM_SCREEN = `
    let at = gdm[0].xy + vec2f(p.x, select(p.y, 1.0 - p.y, gdm[1].z > 0.0)) * gdm[0].zw;
    return straight(textureSampleLevel(behindMap, behindSampler, clamp(at, gdm[0].xy + 0.5, gdm[0].xy + gdm[0].zw - 0.5) / vec2f(textureDimensions(behindMap)), 0.0));`;

/** 作者用了导数就可能落在分支里，关掉那条一致性检查（GLSL 没有这条规矩）。 */
export const RELAXED = 'diagnostic(off, derivative_uniformity);\n';

/** 角色。不透明度在作者的效果之后才乘。 */
export const spriteMaterial = (written, lighting, hasMaterial, raw = false) => `${shell(FROM_ATLAS, NOTHING_IN_FRONT, DARK, NO_SPACE, helpers, MOVED)}${lighting && hasMaterial ? litMaterial : ''}${dressed(written, raw)}
@fragment fn dressedFragment(v: Varying) -> @location(0) vec4f {
    here = v.position.xy;
    gRect = v.rect;
    gInfo = v.info;
    var color = paint(v);
    color = dressed(color / v.info.z, looped(v.uv, v.info.y)) * v.info.z;
    ${lighting ? `let row = surfaces[links[v.id].z];
    ${hasMaterial ? 'return shineMaterial(color, v.id, turned(v.id, m.normal), v.position.xy, row, m);' : `let bevel = select(row[1].x, mood.surface.y, row[1].x < 0.0);
    let normal = reliefOf(looped(v.uv, v.info.y), v.rect, u32(v.info.x), v.id, abs(row[0].y) * mood.surface.x, bevel, row[0].y < 0.0);
    return shine(color, v.id, normal, v.position.xy, row);`}` : 'return color;'}
}`;

/** 整个画面过一遍。 */
export const screenMaterial = (written, deep = false, many = false, past = false) => `${shell(FROM_SCREEN, NOTHING_IN_FRONT, DARK, deep ? seesAll(many) : NO_SPACE)}${past ? PAST : ''}${dressed(written)}
@vertex fn cover(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    return vec4f(f32(index & 1u) * 4.0 - 1.0, f32(index >> 1u) * 4.0 - 1.0, 0, 1);
}
@fragment fn screenFragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    here = position.xy;
    var at = (here - gdm[0].xy) / gdm[0].zw;
    if (gdm[1].z > 0.0) { at.y = 1.0 - at.y; }
    let c = sampleSource(at);
    return dressed(vec4f(c.rgb * c.a, c.a), at);
}`;

/** 角色被挡住时再画一层。颜色先照常算一遍，再交给 overlay。 */
export const overlayMaterial = ({code, run, over}) => `${shell(FROM_ATLAS, IN_FRONT)}
${code}
@fragment fn overlayFragment(v: Varying) -> @location(0) vec4f {
    let slope = mat2x2f(dpdx(v.uv), dpdy(v.uv));
    here = v.position.xy;
    gRect = v.rect;
    gInfo = v.info;
    m = Material(vec3f(0, 0, 1), vec3f(0), 0.5, 0.0, 1.0, 0.0);
    let color = paint(v);
    grid = mat2x2f(slope[1].y, -slope[0].y, -slope[1].x, slope[0].x) * (1.0 / determinant(slope));
    origin = v.uv;
    var s = surfaceAt(color / v.info.z, v.uv);
    ${run}
    s.occlusion = sampleOcclusion(v.uv);
    s.frontLayer = sampleLayer(v.uv);
    s.frontID = sampleObject(v.uv);
    var put = vec4f(0);
    var c: vec4f;
    ${over}
    return put * v.info.z;
}`;

/** 只写下「这个像素上是谁」。 */
export const ranks = `
fn whoIs(id: u32) -> vec4f { return vec4f(vec4u(id, id >> 8u, id >> 16u, 255u) & vec4u(255u)) / 255.0; }
@fragment fn rankFragment(v: Varying) -> @location(0) vec4f {
    if (paint(v).a <= 0.0) { discard; }
    return whoIs(v.id);
}
@fragment fn rankMesh(v: Painted) -> @location(0) vec4f {
    if (paintMesh(v).a <= 0.0) { discard; }
    return whoIs(v.id);
}
`;

const FROM_MESH = `
    let worn = u32(gInfo.x);
    if (worn == 0u) { return straight(textureSampleLevel(atlas, smooth_, p, 0, 0.0)); }
    let r = images[worn].rect;
    return straight(textureSampleLevel(atlas, smooth_, (r.xy + clamp(p * r.zw, vec2f(0.5), r.zw - 0.5)) / vec2f(textureDimensions(atlas)), u32(images[worn].info.x), 0.0));`;
const FROM_TILE = `
    let grain = 0.5 / (gRect.zw * vec2f(textureDimensions(atlas)));
    return straight(textureSampleLevel(atlas, smooth_, gRect.xy + clamp(p, grain, 1.0 - grain) * gRect.zw, 0, 0.0));`;

const VARYING = `
struct Dressed {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
    @location(1) color: vec4f,
    @location(2) @interpolate(flat) id: u32,
    @location(3) @interpolate(flat) region: vec4f,
    @location(4) @interpolate(flat) cell: vec4f,
    @location(5) corners: vec4f,
    @location(6) spots: vec4f,
}`;

/** 网格（软体、轨迹）和瓦片。 */
export const meshMaterial = ({code, run}, lighting, hasMaterial, tile, raw) => `${shell(tile ? FROM_TILE : FROM_MESH, NOTHING_IN_FRONT, lighting ? BRIGHT : DARK)}${lighting && hasMaterial ? litMaterial : ''}${VARYING}
${code}
@fragment fn dressedMesh(v: ${tile ? 'Dressed' : 'Painted'}) -> @location(0) vec4f {
    here = v.position.xy;
    m = Material(vec3f(0, 0, 1), vec3f(0), 0.5, 0.0, 1.0, 0.0);
    ${raw ? `anchor = ${tile ? '(v.uv - v.region.xy) / v.region.zw' : 'v.uv'};
    let slope = mat2x2f(dpdx(anchor), dpdy(anchor));
    across = mat2x2f(slope[1].y, -slope[0].y, -slope[1].x, slope[0].x) * (1.0 / determinant(slope));` : ''}
    ${tile ? `gRect = v.region;
    let hits = u32(v.corners.z + 0.5);
    var s = surfaceAt(paintMesh(Painted(v.position, v.uv, v.color, v.id)), (v.uv - v.region.xy) / v.region.zw);
    s.mapXY = v.spots.xy;
    s.worldXY = v.spots.zw;
    s.cell = v.cell.xy;
    s.tile = v.cell.z;
    s.frame = v.cell.w;
    s.corner = v.corners.xy;
    s.seed = v.corners.w;
    s.pixelSize = 1.0 / max(v.region.zw * vec2f(textureDimensions(atlas)), vec2f(1));` : `gInfo = vec4f(f32(links[v.id].x), 0, 0, 0);
    let hits = 255u;
    var s = surfaceAt(paintMesh(v), v.uv);`}
    ${run}
    ${raw ? 'if (true) { return s.color * sprites[v.id].tone.x; }' : ''}
    let c = clamp(s.color, vec4f(0), vec4f(1));
    let color = vec4f(c.rgb * c.a, c.a);
    ${lighting ? `let row = surfaces[links[v.id].z];
    return ${hasMaterial ? 'shineMaterial(color, v.id, turned(v.id, m.normal), v.position.xy, row, m)' : 'shine(color, v.id, vec3f(0, 0, 1), v.position.xy, row)'};` : 'return color;'}
}`;

export const tileVertex = ({vertex, move}) => `
${vertex}
struct TileCorner {
    @location(0) id: u32, @location(1) place: vec2f, @location(2) uv: vec2f, @location(3) color: vec4f,
    @location(4) region: vec4f, @location(5) cell: vec4f, @location(6) corners: vec4f,
}
fn toWorld(id: u32, at: vec2f) -> vec2f {
    let q = sprites[id];
    let p = (at - q.shape.zw) * q.shape.xy;
    let c = cos(q.place.z);
    let n = sin(q.place.z);
    return vec2f(c * p.x - n * p.y, n * p.x + c * p.y) + q.place.xy + vec2f(0, q.place.w);
}
@vertex fn tileVertex(v: TileCorner) -> Dressed {
    let flags = links[v.id].y;
    var at = v.place;
    var onMap = vec2f(at.x + gdm[3].x, gdm[3].y - at.y);
    ${move ? `let hits = u32(v.corners.z + 0.5);
    let world = toWorld(v.id, at);
    var s: Surface;
    s.color = vec4f(1);
    s.uv = (v.uv - v.region.xy) / v.region.zw;
    s.screenUV = project(world, flags).xy * vec2f(0.5, -0.5) + 0.5;
    s.pixelSize = 1.0 / max(v.region.zw * vec2f(textureDimensions(atlas)), vec2f(1));
    s.objectID = gdm[2].x;
    s.layer = gdm[2].y;
    s.mapXY = onMap;
    s.worldXY = world;
    s.cell = v.cell.xy;
    s.tile = v.cell.z;
    s.frame = v.cell.w;
    s.corner = v.corners.xy;
    s.seed = v.corners.w;
    s.place = vec3f(world, 0);
    s.normal = vec3f(0, 0, 1);
    var moved = vec2f(0);
    ${move}
    moved = clamp(moved, -2.0 * gdm[3].zw, 2.0 * gdm[3].zw);
    onMap += moved;
    at += vec2f(moved.x, -moved.y);` : ''}
    let there = toWorld(v.id, at);
    let spot = select(vec4f(2, 2, 2, 1), project(there, flags), (flags & 1u) != 0u);
    return Dressed(spot, v.uv, v.color, v.id, v.region, v.cell, v.corners, vec4f(onMap, there));
}`;

const FROM_CLOUD = `
    if (gRect.x < 0.5) { return vec4f(1); }
    let image = images[u32(gRect.x)];
    let size = image.rect.zw / gRect.yz;
    let texel = image.rect.xy + gInfo.xy * size + clamp(p * size, vec2f(0.5), size - 0.5);
    return straight(textureSampleLevel(atlas, smooth_, texel / vec2f(textureDimensions(atlas)), u32(image.info.x), 0.0));`;

/** 粒子。Surface 的字段借来装粒子的数据，对应关系见 fx 的 particles/src/look-shell.js。 */
export const cloudMaterial = ({code, run}, lighting) => `${shell(FROM_CLOUD, NOTHING_IN_FRONT, lighting ? BRIGHT : DARK)}
${code}
@fragment fn dressedCloud(v: RichPuff) -> @location(0) vec4f {
    here = v.position.xy;
    gRect = vec4f(v.look0.y, v.look1.xy, 0);
    gInfo = v.frame;
    m = Material(vec3f(0, 0, 1), vec3f(0), 0.5, 0.0, 1.0, 0.0);
    let inside = regionAt(v.world, v.look2, v.look3, v.look4);
    var s = surfaceAt(vec4f(0), v.spot * 0.5 + 0.5);
    s.color = v.color;
    s.corner = v.about.xy;
    s.seed = v.about.z;
    s.layer = v.about.w;
    s.cell = v.motion.xy;
    s.tile = v.motion.z;
    s.frame = v.motion.w;
    s.mapXY = v.custom.xy;
    s.worldXY = v.custom.zw;
    ${run}
    let alpha = clamp(s.color.a * v.look1.w, 0.0, 1.0) * inside;
    return vec4f(clamp(s.color.rgb, vec3f(0), vec3f(64)) * alpha * v.look2.x, alpha);
}`;

export {FROM_CLOUD, shell};

/** 灯的形状由作者写。接在画灯的着色器里，见 lighting.wgsl.js 的 LAMP_HOOK。 */
export const lampMaterial = ({code, run}) => ({
    head: `${structs}
${helpers}
@group(2) @binding(0) var<uniform> gdm: array<vec4f, ${BLOCK}>;
var<private> m: Material;
fn readPicture(id: f32, at: vec2f) -> vec4f { return vec4f(0); }
${code}`,
    run
});
