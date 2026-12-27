import {SPACE_ROWS} from '../../core/Staging';
import {BLOCK} from '../../core/Material';
import {MATERIAL, SURFACE} from '../../core/glsl';
import {focus, placing, projecting, reachOwn, shading} from '../space.glsl';
import {FROM_CLOUD, shell, start, struct} from './materials.glsl';
import {common} from './common.glsl';
import {embossed, screenVertex} from './lighting.glsl';
import {painting, paintingMesh} from './sprites.glsl';
import {cloudInputs, cloudVertexOf, paintCloud} from './clouds.glsl';

/** 立体画面。摆放、取色、光照在 ../space.glsl，这里只是接口。和 ../webgpu/diorama.wgsl.js 对应。 */
const space = `uniform vec4 space[${SPACE_ROWS}];\n`;
const actor = `layout(location = 7) in vec4 a; // 编号 怎么摆 脚下 x y
layout(location = 8) in vec4 b; // 脚下多高 不透明度 倒影 离地
${space}${placing}
out vec3 here;
flat out vec4 root;
void put (vec3 p) {
    here = p;
    root = vec4(a.zw, b.x, a.y < -0.5 ? 2 : a.y < 0.5 ? 1 : 0);
    gl_Position = projected(p);
}
`;
const turnedLocal = `vec2 toWorld (vec2 at, uint id) {
    vec4 place = sprite(id, 0);
    vec4 shape = sprite(id, 1);
    vec2 p = (at - shape.zw) * shape.xy;
    float c = cos(place.z);
    float n = sin(place.z);
    return vec2(c * p.x - n * p.y, n * p.x + c * p.y) + place.xy + vec2(0, place.w);
}
`;

export const actorVertex = `${common}${actor}${turnedLocal}
out vec2 uv;
flat out vec4 rect;
flat out uint who;
flat out vec4 info;
void main () {
    who = uint(a.x + 0.5);
    uvec4 l = link(who);
    vec4 size = image(l.x, 1);
    vec4 center = image(l.x, 2);
    uv = vec2(gl_VertexID & 1, gl_VertexID >> 1);
    put(placed(toWorld(vec2(uv.x * size.y - center.x, center.y - uv.y * size.z), who), a, b));
    rect = image(l.x, 0);
    info = vec4(size.x, size.w, b.y, (l.y & 2u) != 0u ? float(who) : 0.0);
}`;

export const tileVertex = `${common}
layout(location = 1) in vec2 corner;
layout(location = 2) in vec2 texcoord;
layout(location = 3) in vec4 tint;
layout(location = 4) in vec4 regionIn;
layout(location = 5) in vec4 sheetIn;
layout(location = 6) in vec4 aboutIn;
${actor}${turnedLocal}
out vec2 uv;
out vec4 color;
flat out uint owner;
flat out vec4 region;
flat out vec4 sheet;
flat out vec4 about; // 翻转 法线贴图 边缘清楚 倒影
void main () {
    owner = uint(a.x + 0.5);
    put(placed((link(owner).y & 16u) != 0u ? corner : toWorld(corner, owner), a, b));
    uv = texcoord;
    color = tint * b.y / max(sprite(owner, 2).x, 0.001);
    region = regionIn;
    sheet = sheetIn;
    about = vec4(aboutIn.zw, fract(a.y) > 0.1 ? 1 : 0, b.z);
}`;

export const solidVertex = `${common}
layout(location = 1) in vec3 corner;
layout(location = 2) in vec2 texcoord;
layout(location = 3) in vec3 facingIn;
layout(location = 4) in vec3 picture;
layout(location = 5) in vec2 style;
${actor}
out vec2 uv;
out vec3 facing;
flat out vec3 images_; // 贴图 发光 法线
flat out vec4 more; // 编号 不透明度 出了图怎么办 凹凸
void main () {
    uint id = uint(a.x + 0.5);
    put(solidAt(corner, sprite(id, 0), sprite(id, 1), a, b));
    facing = solidFacing(facingIn, sprite(id, 0), a);
    uv = texcoord;
    images_ = picture;
    more = vec4(a.x, b.y, style);
}`;

export const cloudVertex = cloudVertexOf(false, actor, 'put(placed(world, a, b));');

/** 片元这边：把取色和光照要的几个口子接上。 */
const lighting = `${space}
uniform sampler2D surfaces;
uniform sampler2D lampTable;
uniform sampler2D cellTable;
uniform highp sampler2DShadow sunMap;
uniform highp sampler2DShadow lampMap;
uniform sampler2D mirrorMap;
in vec3 here;
flat in vec4 root;
vec4 surface (uint id, int column) { return texelFetch(surfaces, cell(id, 3, column), 0); }
vec4 atlasAt (vec2 at, float page) { return textureLod(atlas, vec3(at / vec2(textureSize(atlas, 0).xy), page), 0.0); }
vec4 lampRow (int row, int column) { return texelFetch(lampTable, ivec2(column, row), 0); }
vec4 cellRow (int row, int column) { return texelFetch(cellTable, ivec2(row % textureSize(cellTable, 0).y * 4 + column, row / textureSize(cellTable, 0).y), 0); }
float sunDepth (vec3 at) { return textureLod(sunMap, at, 0.0); }
float lampDepth (vec3 at) { return textureLod(lampMap, at, 0.0); }
vec4 mirrorAt (vec2 at) { return textureLod(mirrorMap, at * space[20].xy + space[20].zw, 0.0); }
${shading}
vec2 grainOf (vec2 texel) {
    vec2 x = dFdx(texel);
    vec2 y = dFdy(texel);
    return max(vec2(length(vec2(x.x, y.x)), length(vec2(x.y, y.y))), vec2(1e-4));
}
#define KEEP if (result.a < 0.02 || here.z < space[15].x) discard;
`;

const paintActor = painting({
    head: `${lighting}vec2 gStep;`, start: 'gStep = grainOf(uv * rect.zw);',
    take: 'vec4 color = picked(rect, info.x, at * rect.zw, gStep, mod(info.y, 2.0));'
});
export const actorFragment = `${paintActor}${embossed}
void main () {
    result = paint();
    if (result.a > 0.01) {
        uint row = link(who).z;
        vec4 a = surface(row, 0);
        vec4 b = surface(row, 1);
        vec3 n = reliefOf(uv, rect, info.x, who, abs(a.y) * space[19].w, b.x < 0.0 ? space[18].w : b.x, a.y < 0.0);
        float lies = 1.0 - root.w;
        result = shaded(result, here, facingOf(n, lies), facingOf(vec3(0, 0, 1), lies), root, a, b);
    }
    KEEP
}`;

const paintTileWith = inputs => paintingMesh(`${lighting}
flat in vec4 region;
flat in vec4 about;
${inputs}`, `uint worn = link(owner).x;
    vec4 rect = worn == 0u ? vec4(0, 0, textureSize(atlas, 0).xy) : image(worn, 0);
    vec2 step_ = grainOf(uv * rect.zw);
    vec4 frame = region.z > 0.0 ? vec4(region.xy * rect.zw, region.zw * rect.zw) : rect;
    vec2 spot_ = region.z > 0.0 ? uv * rect.zw - frame.xy : ((link(owner).y & 32u) != 0u ? fract(uv) : uv) * rect.zw;
    float sharp = worn == 0u ? about.z : image(worn, 1).w;
    vec4 texel = picked(frame, worn == 0u ? 0.0 : image(worn, 1).x, spot_, step_, sharp) * color;`);
const paintTile = paintTileWith('flat in vec4 sheet;\n');
export const tileFragment = `${paintTile}
void main () {
    result = paint();
    if (result.a > 0.01) {
        uint row = link(owner).z;
        vec4 a = surface(row, 0);
        vec4 b = surface(row, 1);
        vec3 n = vec3(0, 0, 1);
        if (region.z > 0.0 && about.y > 0.999) {
            vec4 r = image(uint(about.y), 0);
            vec2 at = (sheet.xy + (uv - region.xy) / region.zw * sheet.zw) * r.zw;
            n = textureLod(masks, vec3((r.xy + clamp(at, vec2(0.5), r.zw - 0.5)) / vec2(textureSize(masks, 0).xy), image(uint(about.y), 1).x), 0.0).rgb * 2.0 - 1.0;
            n.xy *= vec2(1, a.y < 0.0 ? -1 : 1) * abs(a.y) * space[19].w;
            int turned = int(about.x + 0.5);
            if ((turned & 4) != 0) n.xy = n.yx;
            n.xy *= vec2((turned & 1) != 0 ? -1 : 1, (turned & 2) != 0 ? -1 : 1);
            n = normalize(vec3(n.xy, max(n.z, 0.05)));
        }
        float lies = 1.0 - root.w;
        vec3 face = facingOf(vec3(0, 0, 1), lies);
        result = shaded(result, here, facingOf(n, lies), face, root, a, b);
        if (about.w > 0.0) result = watered(result, here, gl_FragCoord.xy, about.w);
    }
    KEEP
}`;

/** 贴图出了边：重复铺的取小数部分，贴纸外面透明。 */
const wrapping = `vec2 wrapped (vec2 at, float wrap) { return wrap > 0.5 && wrap < 1.5 ? fract(at) : at; }
float inside (vec2 at, float wrap) { return wrap < 1.5 || (all(greaterThanEqual(at, vec2(0))) && all(lessThanEqual(at, vec2(1)))) ? 1.0 : 0.0; }`;
const solidInputs = `${common}
uniform sampler2DArray atlas;
uniform sampler2DArray masks;
in vec2 uv;
in vec3 facing;
flat in vec3 images_;
flat in vec4 more;
out vec4 result;
${wrapping}
`;
const bumping = 'float bump (vec4 rect, float page, vec2 at) { return dot(atlasAt(rect.xy + clamp(at, vec2(0.5), rect.zw - 0.5), page), vec4(0.3, 0.55, 0.15, 0)); }\n';
/** head、wear、light 是作者的着色器插进来的地方，见 richSolid。 */
const solidWith = ({head = '', wear = '', bend = '', light = 'shaded(result, here, n, face, vec4(0), a, b)'}) => `${solidInputs}${lighting}${bumping}${head}
void main () {
    uint id = uint(images_.x + 0.5);
    vec4 rect = image(id, 0);
    float page = image(id, 1).x;
    vec2 on = wrapped(uv, more.z);
    vec2 at = on * rect.zw;
    vec2 grain = grainOf(uv * rect.zw);
    vec3 p1 = dFdx(here);
    vec3 p2 = dFdy(here);
    vec2 u1 = dFdx(uv);
    vec2 u2 = dFdy(uv);
    result = picked(rect, page, at, grain, image(id, 1).w) * inside(uv, more.z);
    ${wear}
    if (result.a > 0.01) {
        uint row = link(uint(more.x + 0.5)).z;
        vec4 a = surface(row, 0);
        vec4 b = surface(row, 1);
        vec3 face = normalize(facing);
        vec3 n = face;
        float strength = abs(a.y) * space[19].w * more.w;
        if (strength > 0.001 && max(grain.x, grain.y) < 4.0) {
            float map = images_.z > 0.5 ? images_.z : image(id, 2).z;
            vec3 m;
            if (map > 0.5) {
                vec4 r = image(uint(map), 0);
                m = textureLod(masks, vec3((r.xy + clamp(on * r.zw, vec2(0.5), r.zw - 0.5)) / vec2(textureSize(masks, 0).xy), image(uint(map), 1).x), 0.0).rgb * 2.0 - 1.0;
            } else {
                vec2 e = max(rect.zw / max(image(id, 1).yz, vec2(1)), vec2(1));
                m = vec3(bump(rect, page, at - vec2(e.x, 0)) - bump(rect, page, at + vec2(e.x, 0)), bump(rect, page, at + vec2(0, e.y)) - bump(rect, page, at - vec2(0, e.y)), 1);
            }
            float turn = sign(u1.x * u2.y - u2.x * u1.y);
            vec3 right = (p1 * u2.y - p2 * u1.y) * turn;
            vec3 down = (p2 * u1.x - p1 * u2.x) * turn;
            float wide = length(right);
            float tall = length(down);
            if (wide > 1e-9 && tall > 1e-9) n = normalize(right / wide * m.x * strength - down / tall * m.y * strength + face * max(m.z, 0.2));
        }
        ${bend}
        vec3 shine = vec3(0);
        if (abs(images_.y) > 0.5) {
            uint glow = uint(abs(images_.y) + 0.5);
            shine = picked(image(glow, 0), image(glow, 1).x, on * image(glow, 0).zw, grain, image(glow, 1).w).rgb * result.a * glowing(images_.y);
        }
        result = ${light};
        result.rgb += shine * 1.5 * (1.0 - mistAt(here));
        result *= more.y;
    }
    KEEP
}`;
export const solidFragment = solidWith({});

// ---- 作者写的着色器

const SOURCE = `
    return straight(picked(gRect, gInfo.x, p * gRect.zw, gGrain, mod(gInfo.y, 2.0)));`;
const REACH = `
${projecting}
vec3 herePlace () { return here; }
${reachOwn}
vec4 sampleMirror (vec3 place) { vec2 at = mirrored(place); return straight(mirrorAt(vec2(at.x, 1.0 - at.y))); }`;
const LIGHT = `vec4 gRect; // 现在这张图在图集的哪里
vec4 gInfo;
vec2 gGrain;
vec3 faceNow;
vec3 lightHere () { return space[16].w < 0.5 ? vec3(1) : arriving(here, faceNow, faceNow, root, 1.0); }`;
/** 看得见就是没被挡，画的是被挡住的那些像素，所以处处是 1。 */
const HIDDEN = `
float sampleOcclusion (vec2 p) { return 1.0; }
float sampleLayer (vec2 p) { return gdm[2].y + 1.0; }
float sampleObject (vec2 p) { return 0.0; }`;
const rich = ({code}, source = SOURCE, front = undefined) => `${shell(source, front, LIGHT, REACH)}${start}
${code}
#line 10000 0
`;
/** 把作者的几层跑一遍，worn 是没预乘的结果。 */
const wear = ({run}, color, at, more = '') => `Surface s = surfaceAt(${color}, ${at});
    s.place = vec3(here.xy, here.z / max(space[4].w, 0.01));
    s.normal = faceNow;
    ${more}
    ${run}
    vec4 worn = clamp(s.color, 0.0, 1.0);`;
const lightBy = lit => (lit ? 'glossed(result, here, n, face, root, a, vec4(m.roughness, m.specular, m.lightMask, m.metallic), m.emission)' : 'shaded(result, here, n, face, root, a, b)');
const actorStart = `result = paint();
    float lies = 1.0 - root.w;
    faceNow = facingOf(vec3(0, 0, 1), lies);
    gRect = rect;
    gInfo = info;
    gGrain = grainOf(uv * rect.zw);`;

export const richActor = (written, lit, raw = false) => `${paintActor}${embossed}${rich(written)}
void main () {
    ${actorStart}
    ${wear(written, 'result / max(info.z, 0.001)', 'uv')}
    result = ${raw ? 'worn' : 'vec4(worn.rgb * worn.a, worn.a)'} * info.z;
    if (result.a > 0.01) {
        uint row = link(who).z;
        vec4 a = surface(row, 0);
        vec4 b = surface(row, 1);
        vec3 face = faceNow;
        ${lit ? `float turn = sprite(who, 0).z;
        vec3 way = normalize(m.normal);
        vec3 n = facingOf(vec3(cos(turn) * way.x - sin(turn) * way.y, sin(turn) * way.x + cos(turn) * way.y, way.z), lies);` :
        'vec3 n = facingOf(reliefOf(uv, rect, info.x, who, abs(a.y) * space[19].w, b.x < 0.0 ? space[18].w : b.x, a.y < 0.0), lies);'}
        result = ${lightBy(lit)};
    }
    KEEP
}`;

/** 角色被挡住的部分，交给作者的 overlay。画的时候只留比已有深度更远的像素。 */
export const richOverlay = written => `${paintActor}${rich(written, SOURCE, HIDDEN)}
void main () {
    ${actorStart}
    ${wear(written, 'result / max(info.z, 0.001)', 'uv', 's.occlusion = 1.0;\n    s.frontLayer = gdm[2].y + 1.0;')}
    vec4 put = vec4(0);
    vec4 c;
    ${written.over}
    result = put * info.z;
    if (result.a < 0.004 || here.z < space[15].x) discard;
}`;

export const richTileVertex = tile => ({vertex, move}) => `${common}
layout(location = 1) in vec2 corner;
layout(location = 2) in vec2 texcoord;
layout(location = 3) in vec4 tint;
layout(location = 4) in vec4 regionIn;
layout(location = 5) in vec4 cellIn;
layout(location = 6) in vec4 cornersIn;
${actor}${turnedLocal}
uniform vec4 gdm[${BLOCK}];
uniform sampler2DArray atlas;
out vec2 uv;
out vec4 color;
flat out uint owner;
flat out vec4 region;
flat out vec4 about; // 0 0 边缘清楚 倒影
flat out vec4 cellInfo;
out vec4 corners;
out vec4 spots;
${struct('Surface', SURFACE)}
${struct('Material', MATERIAL)}
${vertex}
#line 10000 0
void main () {
    owner = uint(a.x + 0.5);
    vec2 at = corner;
    vec2 onMap = vec2(at.x + gdm[3].x, gdm[3].y - at.y);
    ${tile && move ? `uint hits = uint(cornersIn.z + 0.5);
    vec2 world = toWorld(at, owner);
    vec3 p = placed(world, a, b);
    vec4 seen = projected(p);
    Surface s = Surface(vec4(1), (texcoord - regionIn.xy) / regionIn.zw, seen.xy / max(seen.w, 0.001) * vec2(0.5, -0.5) + 0.5,
        1.0 / max(regionIn.zw * vec2(textureSize(atlas, 0).xy), vec2(1)), 0.0, 0.0, gdm[2].x, gdm[2].y, 0.0, 0.0, 0.0,
        onMap, world, cellIn.xy, cornersIn.w, cellIn.z, cellIn.w, cornersIn.xy, vec3(p.xy, p.z / max(space[4].w, 0.01)), vec3(0, 0, 1), 0.0);
    vec2 moved = vec2(0);
    ${move}
    moved = clamp(moved, -2.0 * gdm[3].zw, 2.0 * gdm[3].zw);
    onMap += moved;
    at += vec2(moved.x, -moved.y);` : ''}
    vec2 there = (link(owner).y & 16u) != 0u ? at : toWorld(at, owner);
    put(placed(there, a, b));
    uv = texcoord;
    color = tint * b.y / max(sprite(owner, 2).x, 0.001);
    region = ${tile ? 'regionIn' : 'vec4(0)'};
    about = vec4(0, 0, fract(a.y) > 0.1 ? 1 : 0, b.z);
    cellInfo = cellIn;
    corners = cornersIn;
    spots = vec4(onMap, there);
}`;

export const richTile = (written, {lit, raw, mirrors}) => `${paintTileWith('flat in vec4 cellInfo;\nin vec4 corners;\nin vec4 spots;\n')}${bumping}${rich(written)}
void main () {
    uint worn_ = link(owner).x;
    vec2 size = vec2(textureSize(atlas, 0).xy);
    vec4 whole = worn_ == 0u ? vec4(0, 0, size) : image(worn_, 0);
    bool tiled = region.z > 0.0;
    gRect = tiled ? region * whole.zwzw : whole;
    gInfo = worn_ == 0u ? vec4(0, about.z, 0, 0) : vec4(image(worn_, 1).x, image(worn_, 1).w, 0, 0);
    gGrain = grainOf(uv * whole.zw);
    float lies = 1.0 - root.w;
    faceNow = facingOf(vec3(0, 0, 1), lies);
    uint hits = tiled ? uint(corners.z + 0.5) : 255u;
    vec2 at = tiled ? (uv - region.xy) / region.zw : uv;
    ${raw ? 'across = inverse(mat2(dFdx(at), dFdy(at)));\n    anchor = at;' : ''}
    ${wear(written, 'paint()', 'at', `if (tiled) {
        s.mapXY = spots.xy;
        s.worldXY = spots.zw;
        s.cell = cellInfo.xy;
        s.tile = cellInfo.z;
        s.frame = cellInfo.w;
        s.corner = corners.xy;
        s.seed = corners.w;
        s.pixelSize = 1.0 / max(gRect.zw, vec2(1));
    }`)}
    ${raw ? 'result = s.color * sprite(owner, 2).x;\n    KEEP\n    return;' : ''}
    result = vec4(worn.rgb * worn.a, worn.a);
    if (result.a > 0.01) {
        uint row = link(owner).z;
        vec4 a = surface(row, 0);
        vec4 b = surface(row, 1);
        vec3 face = faceNow;
        vec3 way = normalize(m.normal);
        float strength = abs(a.y) * space[19].w;
        if (${lit ? 'way.z > 0.999 && ' : ''}tiled && strength > 0.001 && max(gGrain.x, gGrain.y) < 4.0) {
            vec2 on = at * gRect.zw;
            way = normalize(vec3(bump(gRect, gInfo.x, on - vec2(1, 0)) - bump(gRect, gInfo.x, on + vec2(1, 0)),
                bump(gRect, gInfo.x, on + vec2(0, 1)) - bump(gRect, gInfo.x, on - vec2(0, 1)), 1) * vec3(strength, strength, 1));
        }
        vec3 n = facingOf(way, lies);
        result = ${lightBy(lit)};
        ${mirrors ? '' : 'if (about.w > 0.0) result = watered(result, here, gl_FragCoord.xy, about.w);'}
    }
    KEEP
}`;

export const richSolid = (written, lit) => solidWith({
    head: rich(written),
    wear: `faceNow = normalize(facing);
    gRect = rect;
    gInfo = vec4(page, image(id, 1).w, 0, 0);
    gGrain = grain;
    ${wear(written, 'result', 'on', 's.pixelSize = 1.0 / max(image(id, 1).yz, vec2(1));')}
    result = vec4(worn.rgb * worn.a, worn.a);`,
    bend: lit ? `vec3 way = normalize(m.normal);
        if (way.z < 0.999) {
            float turn_ = sign(u1.x * u2.y - u2.x * u1.y);
            vec3 right_ = (p1 * u2.y - p2 * u1.y) * turn_;
            vec3 down_ = (p2 * u1.x - p1 * u2.x) * turn_;
            if (length(right_) > 1e-9 && length(down_) > 1e-9) n = normalize(normalize(right_) * way.x - normalize(down_) * way.y + face * way.z);
        }` : '',
    light: lightBy(lit)
});

export const richCloudVertex = cloudVertexOf(true, actor, 'put(placed(world, a, b));');
/** 粒子。字段借来装粒子的数据，和 materials.glsl 的 cloudMaterial 一样。 */
export const richCloud = written => `${cloudInputs}
flat in vec4 custom;
flat in vec4 about;
flat in vec4 motion;
${lighting}${rich(written, FROM_CLOUD)}
void main () {
    float inside = regionAt();
    faceNow = facingOf(vec3(0, 0, 1), 1.0 - root.w);
    Surface s = surfaceAt(vec4(0), spot * 0.5 + 0.5);
    s.color = color;
    s.corner = about.xy;
    s.seed = about.z;
    s.layer = about.w;
    s.cell = motion.xy;
    s.tile = motion.z;
    s.frame = motion.w;
    s.mapXY = custom.xy;
    s.worldXY = custom.zw;
    s.place = vec3(here.xy, here.z / max(space[4].w, 0.01));
    ${written.run}
    float alpha = clamp(s.color.a * look[1].w, 0.0, 1.0) * inside;
    result = vec4(clamp(s.color.rgb, 0.0, 64.0) * alpha * look[2].x, alpha);
    if (here.z < space[15].x) discard;
}`;

export const cloudFragment = `${paintCloud}${lighting}
void main () {
    result = paint();
    float lies = 1.0 - root.w;
    vec3 face = facingOf(vec3(0, 0, 1), lies);
    if (result.a > 0.002) result = shaded(result, here, face, face, root, vec4(look[2].y, 0, 0, 1), vec4(0));
    result.rgb *= look[2].x;
    if (here.z < space[15].x) discard;
}`;

// ---- 只要轮廓：影子，和正式画之前先写的那一遍深度
const CUT = 'if (result.a < space[15].w || here.z < space[15].x) discard;';
export const castActor = `${paintActor}
void main () { result = paint(); ${CUT} }`;
export const castTile = `${paintTile}
void main () { result = paint(); ${CUT} }`;
export const castSolid = `${solidInputs}${lighting}
void main () {
    uint id = uint(images_.x + 0.5);
    vec4 rect = image(id, 0);
    result = picked(rect, image(id, 1).x, wrapped(uv, more.z) * rect.zw, grainOf(uv * rect.zw), image(id, 1).w) * inside(uv, more.z);
    ${CUT}
}`;

// ---- 灯的光晕

export const haloVertex = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D lampTable;
${space}${placing}
out vec2 uv;
flat out vec3 tint;
void main () {
    vec4 where = texelFetch(lampTable, ivec2(0, gl_InstanceID), 0);
    float strength = texelFetch(lampTable, ivec2(3, gl_InstanceID), 0).w;
    uv = vec2(gl_VertexID & 1, gl_VertexID >> 1) * 2.0 - 1.0;
    tint = texelFetch(lampTable, ivec2(1, gl_InstanceID), 0).rgb * strength;
    vec3 away = normalize(space[4].xyz - where.xyz);
    vec3 right = vec3(space[5].xy, 0);
    vec3 up = cross(away, right);
    gl_Position = strength <= 0.0 || where.z < space[15].x ? vec4(2, 2, 2, 1) : projected(where.xyz + (right * uv.x + up * uv.y) * where.w * 0.36 + away * 14.0);
}`;
export const haloFragment = `#version 300 es
precision highp float;
precision highp int;
in vec2 uv;
flat in vec3 tint;
out vec4 result;
float haloAt (vec2 uv) {
    float d = length(uv);
    float fade = max(1.0 - d, 0.0) * max(1.0 - d, 0.0);
    return exp(-d * d * 18.0) * 0.4 + fade * fade * 0.12;
}
void main () { result = vec4(tint * haloAt(uv), 0); }`;

// ---- 整屏的几遍

const screen = run => `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D sceneMap;
uniform sampler2D softMap;
uniform sampler2D deepMap;
uniform vec4 lens[2]; // 对焦的距离 虚化多强 一个像素多大 / 近处 远处 要不要上下颠倒
in vec2 uv;
out vec4 result;
vec4 sceneAt (vec2 at) { return textureLod(sceneMap, at, 0.0); }
vec4 softAt (vec2 at) { return textureLod(softMap, at, 0.0); }
float deepAt (vec2 at) { return lens[1].x * lens[1].y / (lens[1].y - textureLod(deepMap, at, 0.0).r * (lens[1].y - lens[1].x)); }
${focus}
void main () { ${run} }`;
export {screenVertex};
export const softFragment = screen('result = softened(uv);');
export const spreadFragment = screen('result = spread(uv);');
export const focusFragment = screen('result = focused(uv);');
export const showFragment = screen('result = sceneAt(vec2(uv.x, lens[1].z > 0.5 ? 1.0 - uv.y : uv.y));');
/** 天空和背景：乘上光的颜色（混合常数），远处蒙上雾。 */
export const skyFragment = `#version 300 es
precision highp float;
precision highp int;
${space}
out vec4 result;
void main () { result = vec4(space[7].rgb * space[7].w * 0.6, 0); }`;
