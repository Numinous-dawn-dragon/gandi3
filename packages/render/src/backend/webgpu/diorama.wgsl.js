import {SPACE_ROWS} from '../../core/Staging';
import {focusWGSL, placingWGSL, reachOwnWGSL, shadingWGSL} from '../space.glsl';
import {FROM_CLOUD, RELAXED, shell} from './materials.wgsl';
import {embossed} from './lighting.wgsl';
import {spritesWith} from './sprites.wgsl';
import {clouds} from './clouds.wgsl';

/** 立体画面。摆放、取色、光照在 ../space.glsl（自动翻译过来），这里只是接口。和 ../webgl2/diorama.glsl.js 对应。 */
const sprites = spritesWith({
    start: 'gStep = grainOf(v.uv * v.rect.zw);',
    take: 'var color = s_picked(v.rect, v.info.x, uv * v.rect.zw, gStep, v.info.y % 2.0);',
    meshStart: 'let step_ = grainOf(v.uv * image.rect.zw);'
}).replace('@group(0) @binding(0) var<uniform> view: View;', `@group(0) @binding(0) var<uniform> space: array<vec4f, ${SPACE_ROWS}>;
var<private> view: View;
var<private> gStep: vec2f;`);

/** wear、bend、light 是作者的着色器插进来的地方，见 dressed。 */
const solidWith = ({name = 'solidFragment', wear = '', bend = '', light = 's_shaded(color, v.here, n, face, vec4f(0), row[0], row[1])'}) => `@fragment fn ${name}(v: Block) -> @location(0) vec4f {
    let image = images[u32(v.pictures.x + 0.5)];
    let rect = image.rect;
    let on = wrapped(v.uv, v.more.z);
    let at = on * rect.zw;
    let grain = grainOf(v.uv * rect.zw);
    let p1 = dpdx(v.here);
    let p2 = dpdy(v.here);
    let u1 = dpdx(v.uv);
    let u2 = dpdy(v.uv);
    var color = s_picked(rect, image.info.x, at, grain, image.info.w) * inside(v.uv, v.more.z);
    ${wear}
    if (color.a > 0.01) {
        let row = surfaces[links[u32(v.more.x + 0.5)].z];
        let face = normalize(v.facing);
        var n = face;
        let strength = abs(row[0].y) * space[19].w * v.more.w;
        if (strength > 0.001 && max(grain.x, grain.y) < 4.0) {
            var m = vec3f(0, 0, 1);
            let normals = select(image.center.z, v.pictures.z, v.pictures.z > 0.5);
            if (normals > 0.5) {
                let map = images[u32(normals)];
                m = textureSampleLevel(masks, smooth_, (map.rect.xy + clamp(on * map.rect.zw, vec2f(0.5), map.rect.zw - 0.5)) / vec2f(textureDimensions(masks)), u32(map.info.x), 0.0).rgb * 2.0 - 1.0;
            } else {
                let e = max(rect.zw / max(image.info.yz, vec2f(1)), vec2f(1));
                m = vec3f(bump(rect, image.info.x, at - vec2f(e.x, 0)) - bump(rect, image.info.x, at + vec2f(e.x, 0)),
                    bump(rect, image.info.x, at + vec2f(0, e.y)) - bump(rect, image.info.x, at - vec2f(0, e.y)), 1);
            }
            let turn = sign(u1.x * u2.y - u2.x * u1.y);
            let right = (p1 * u2.y - p2 * u1.y) * turn;
            let down = (p2 * u1.x - p1 * u2.x) * turn;
            if (length(right) > 1e-9 && length(down) > 1e-9) { n = normalize(normalize(right) * m.x * strength - normalize(down) * m.y * strength + face * max(m.z, 0.2)); }
        }
        ${bend}
        var shine = vec3f(0);
        if (abs(v.pictures.y) > 0.5) {
            let glow = images[u32(abs(v.pictures.y) + 0.5)];
            shine = s_picked(glow.rect, glow.info.x, on * glow.rect.zw, grain, glow.info.w).rgb * color.a * s_glowing(v.pictures.y);
        }
        color = ${light};
        color = vec4f(color.rgb + shine * 1.5 * (1.0 - s_mistAt(v.here)), color.a) * v.more.y;
    }
    if (color.a < 0.02 || v.here.z < space[15].x) { discard; }
    return color;
}`;

const code = `${sprites}${clouds.replace(/@fragment fn litCloud[\s\S]*$/, '')}
@group(3) @binding(0) var<storage, read> surfaces: array<array<vec4f, 3>>;
@group(3) @binding(1) var<storage, read> lampTable: array<array<vec4f, 4>>;
@group(3) @binding(2) var<storage, read> cellTable: array<vec4f>;
@group(3) @binding(3) var sunMap: texture_depth_2d;
@group(3) @binding(4) var lampMap: texture_depth_2d;
@group(3) @binding(5) var compared: sampler_comparison;
@group(3) @binding(6) var mirrorMap: texture_2d<f32>;
@group(3) @binding(7) var evenly: sampler;
fn atlasAt(at: vec2f, page: f32) -> vec4f { return textureSampleLevel(atlas, evenly, at / vec2f(textureDimensions(atlas)), u32(page), 0.0); }
fn lampRow(row: i32, column: i32) -> vec4f { return lampTable[row][column]; }
fn cellRow(row: i32, column: i32) -> vec4f { return cellTable[row * 4 + column]; }
fn sunDepth(at: vec3f) -> f32 { return textureSampleCompareLevel(sunMap, compared, at.xy, at.z); }
fn lampDepth(at: vec3f) -> f32 { return textureSampleCompareLevel(lampMap, compared, at.xy, at.z); }
fn mirrorAt(at: vec2f) -> vec4f { return textureSampleLevel(mirrorMap, evenly, at * space[20].xy + space[20].zw, 0.0); }
${placingWGSL}
${shadingWGSL}
${embossed.replace(/mood\.surface\.\w/g, '0.0')}
fn grainOf(texel: vec2f) -> vec2f {
    let x = dpdx(texel);
    let y = dpdy(texel);
    return max(vec2f(length(vec2f(x.x, y.x)), length(vec2f(x.y, y.y))), vec2f(1e-4));
}
struct Actor { @location(7) a: vec4f, @location(8) b: vec4f }
fn rootOf(who: Actor) -> vec4f { return vec4f(who.a.zw, who.b.x, select(select(0.0, 1.0, who.a.y < 0.5), 2.0, who.a.y < -0.5)); }
fn toWorld(at: vec2f, id: u32) -> vec2f {
    let s = sprites[id];
    let p = (at - s.shape.zw) * s.shape.xy;
    let c = cos(s.place.z);
    let n = sin(s.place.z);
    return vec2f(c * p.x - n * p.y, n * p.x + c * p.y) + s.place.xy + vec2f(0, s.place.w);
}

struct Standing {
    @builtin(position) @invariant position: vec4f,
    @location(0) uv: vec2f,
    @location(1) @interpolate(flat) rect: vec4f,
    @location(2) @interpolate(flat) info: vec4f,
    @location(3) @interpolate(flat) id: u32,
    @location(4) here: vec3f,
    @location(5) @interpolate(flat) root: vec4f,
}
@vertex fn actorVertex(@builtin(vertex_index) index: u32, who: Actor) -> Standing {
    let id = u32(who.a.x + 0.5);
    let link = links[id];
    let image = images[link.x];
    let uv = vec2f(f32(index & 1u), f32(index >> 1u));
    let p = s_placed(toWorld(vec2f(uv.x * image.info.y - image.center.x, image.center.y - uv.y * image.info.z), id), who.a, who.b);
    return Standing(s_projected(p), uv, image.rect, vec4f(image.info.x, image.info.w, who.b.y, f32(select(0u, id, (link.y & 2u) != 0u))), id, p, rootOf(who));
}
fn varyingOf(v: Standing) -> Varying { return Varying(v.position, v.uv, v.rect, v.info, v.id); }
@fragment fn actorFragment(v: Standing) -> @location(0) vec4f {
    var color = paint(varyingOf(v));
    if (color.a > 0.01) {
        let row = surfaces[links[v.id].z];
        let n = reliefOf(v.uv, v.rect, u32(max(v.info.x, 0.0)), v.id, abs(row[0].y) * space[19].w, select(row[1].x, space[18].w, row[1].x < 0.0), row[0].y < 0.0);
        let lies = 1.0 - v.root.w;
        color = s_shaded(color, v.here, s_facingOf(n, lies), s_facingOf(vec3f(0, 0, 1), lies), v.root, row[0], row[1]);
    }
    if (color.a < 0.02 || v.here.z < space[15].x) { discard; }
    return color;
}
@fragment fn castActor(v: Standing) { if (paint(varyingOf(v)).a < space[15].w || v.here.z < space[15].x) { discard; } }

struct Laid {
    @builtin(position) @invariant position: vec4f,
    @location(0) uv: vec2f,
    @location(1) color: vec4f,
    @location(2) @interpolate(flat) id: u32,
    @location(3) @interpolate(flat) region: vec4f,
    @location(4) @interpolate(flat) sheet: vec4f,
    @location(5) @interpolate(flat) about: vec4f, // 翻转 法线贴图 边缘清楚 倒影
    @location(6) here: vec3f,
    @location(7) @interpolate(flat) root: vec4f,
}
struct Spot { @location(1) corner: vec2f, @location(2) uv: vec2f, @location(3) tint: vec4f }
struct Extra { @location(4) region: vec4f, @location(5) sheet: vec4f, @location(6) about: vec4f }
fn laid(v: Spot, e: Extra, who: Actor) -> Laid {
    let id = u32(who.a.x + 0.5);
    let p = s_placed(select(toWorld(v.corner, id), v.corner, (links[id].y & 16u) != 0u), who.a, who.b);
    return Laid(s_projected(p), v.uv, v.tint * who.b.y, id, e.region, e.sheet, vec4f(e.about.zw, select(0.0, 1.0, fract(who.a.y) > 0.1), who.b.z), p, rootOf(who));
}
@vertex fn meshActor(v: Spot, who: Actor) -> Laid { return laid(v, Extra(vec4f(0), vec4f(0), vec4f(0)), who); }
@vertex fn tileActor(v: Spot, e: Extra, who: Actor) -> Laid { return laid(v, e, who); }
fn paintLaid(v: Laid) -> vec4f {
    let l = links[v.id];
    let size = vec2f(textureDimensions(atlas));
    var rect = vec4f(0, 0, size);
    var page = 0.0;
    var sharp = v.about.z;
    if (l.x != 0u) {
        rect = images[l.x].rect;
        page = images[l.x].info.x;
        sharp = images[l.x].info.w;
    }
    let grain = grainOf(v.uv * rect.zw);
    var frame = rect;
    var at = select(v.uv, fract(v.uv), (l.y & 32u) != 0u) * rect.zw;
    if (v.region.z > 0.0) {
        frame = v.region * rect.zwzw;
        at = v.uv * rect.zw - frame.xy;
    }
    var color = s_picked(frame, page, at, grain, sharp) * v.color;
    if (color.a == 0.0) { return vec4f(0); }
    if ((l.y & 2u) != 0u) { color = vec4f(tone(color.rgb / color.a, sprites[v.id].tone, sprites[v.id].extra.x) * color.a, color.a); }
    return color;
}
@fragment fn laidFragment(v: Laid) -> @location(0) vec4f {
    var color = paintLaid(v);
    if (color.a > 0.01) {
        let row = surfaces[links[v.id].z];
        var n = vec3f(0, 0, 1);
        if (v.region.z > 0.0 && v.about.y > 0.999) {
            let map = images[u32(v.about.y)];
            let at = (v.sheet.xy + (v.uv - v.region.xy) / v.region.zw * v.sheet.zw) * map.rect.zw;
            n = textureSampleLevel(masks, smooth_, (map.rect.xy + clamp(at, vec2f(0.5), map.rect.zw - 0.5)) / vec2f(textureDimensions(masks)), u32(map.info.x), 0.0).rgb * 2.0 - 1.0;
            n *= vec3f(vec2f(1, select(1.0, -1.0, row[0].y < 0.0)) * abs(row[0].y) * space[19].w, 1);
            let turned = u32(v.about.x + 0.5);
            if ((turned & 4u) != 0u) { n = n.yxz; }
            n *= vec3f(select(1.0, -1.0, (turned & 1u) != 0u), select(1.0, -1.0, (turned & 2u) != 0u), 1);
            n = normalize(vec3f(n.xy, max(n.z, 0.05)));
        }
        let lies = 1.0 - v.root.w;
        color = s_shaded(color, v.here, s_facingOf(n, lies), s_facingOf(vec3f(0, 0, 1), lies), v.root, row[0], row[1]);
        if (v.about.w > 0.0) { color = s_watered(color, v.here, v.position.xy, v.about.w); }
    }
    if (color.a < 0.02 || v.here.z < space[15].x) { discard; }
    return color;
}
@fragment fn castLaid(v: Laid) { if (paintLaid(v).a < space[15].w || v.here.z < space[15].x) { discard; } }

struct Block {
    @builtin(position) @invariant position: vec4f,
    @location(0) uv: vec2f,
    @location(1) facing: vec3f,
    @location(2) here: vec3f,
    @location(3) @interpolate(flat) pictures: vec3f, // 贴图 发光 法线
    @location(4) @interpolate(flat) more: vec4f, // 编号 不透明度 出了图怎么办 凹凸
}
struct Face { @location(1) corner: vec3f, @location(2) uv: vec2f, @location(3) facing: vec3f, @location(4) pictures: vec3f, @location(5) style: vec2f }
// 贴图出了边：重复铺的取小数部分，贴纸外面透明
fn wrapped(at: vec2f, wrap: f32) -> vec2f { return select(at, fract(at), wrap > 0.5 && wrap < 1.5); }
fn inside(at: vec2f, wrap: f32) -> f32 { return select(0.0, 1.0, wrap < 1.5 || (all(at >= vec2f(0)) && all(at <= vec2f(1)))); }
@vertex fn solidVertex(v: Face, who: Actor) -> Block {
    let s = sprites[u32(who.a.x + 0.5)];
    let p = s_solidAt(v.corner, s.place, s.shape, who.a, who.b);
    return Block(s_projected(p), v.uv, s_solidFacing(v.facing, s.place, who.a), p, v.pictures, vec4f(who.a.x, who.b.y, v.style));
}
fn bump(rect: vec4f, page: f32, at: vec2f) -> f32 { return dot(atlasAt(rect.xy + clamp(at, vec2f(0.5), rect.zw - 0.5), page), vec4f(0.3, 0.55, 0.15, 0)); }
${solidWith({})}
@fragment fn castSolid(v: Block) {
    let image = images[u32(v.pictures.x + 0.5)];
    let at = wrapped(v.uv, v.more.z) * image.rect.zw;
    if (s_picked(image.rect, image.info.x, at, grainOf(v.uv * image.rect.zw), image.info.w).a * inside(v.uv, v.more.z) < space[15].w || v.here.z < space[15].x) { discard; }
}

struct Smoke {
    @builtin(position) @invariant position: vec4f,
    @location(0) spot: vec2f, @location(1) world: vec2f, @location(2) color: vec4f,
    @location(3) @interpolate(flat) frame: vec4f, @location(4) @interpolate(flat) kind: vec2f,
    @location(5) @interpolate(flat) look0: vec4f, @location(6) @interpolate(flat) look1: vec4f, @location(7) @interpolate(flat) look2: vec4f,
    @location(8) @interpolate(flat) look3: vec4f, @location(9) @interpolate(flat) look4: vec4f,
    @location(10) here: vec3f, @location(11) @interpolate(flat) root: vec4f,
}
struct Standpoint { @location(9) a: vec4f, @location(10) b: vec4f }
@vertex fn cloudActor(@builtin(vertex_index) index: u32, m: Mote, who: Standpoint) -> Smoke {
    let v = cloudVertex(index, m);
    let p = s_placed(v.world, who.a, who.b);
    return Smoke(s_projected(p), v.spot, v.world, v.color, v.frame, v.kind, v.look0, v.look1, v.look2, v.look3, v.look4, p, rootOf(Actor(who.a, who.b)));
}
@fragment fn smokeFragment(v: Smoke) -> @location(0) vec4f {
    var color = paintCloud(Puff(v.position, v.spot, v.world, v.color, v.frame, v.kind, v.look0, v.look1, v.look2, v.look3, v.look4));
    let face = s_facingOf(vec3f(0, 0, 1), 1.0 - v.root.w);
    if (color.a > 0.002) { color = s_shaded(color, v.here, face, face, v.root, vec4f(v.look2.y, 0, 0, 1), vec4f(0)); }
    if (v.here.z < space[15].x) { discard; }
    return vec4f(color.rgb * v.look2.x, color.a);
}

struct Halo { @builtin(position) @invariant position: vec4f, @location(0) uv: vec2f, @location(1) @interpolate(flat) tint: vec3f }
@vertex fn haloVertex(@builtin(vertex_index) index: u32, @builtin(instance_index) id: u32) -> Halo {
    let lamp = lampTable[id];
    let uv = vec2f(f32(index & 1u), f32(index >> 1u)) * 2.0 - 1.0;
    let away = normalize(space[4].xyz - lamp[0].xyz);
    let right = vec3f(space[5].xy, 0);
    let up = cross(away, right);
    let spot = s_projected(lamp[0].xyz + (right * uv.x + up * uv.y) * lamp[0].w * 0.36 + away * 14.0);
    return Halo(select(spot, vec4f(2, 2, 2, 1), lamp[3].w <= 0.0 || lamp[0].z < space[15].x), uv, lamp[1].rgb * lamp[3].w);
}
@fragment fn haloFragment(v: Halo) -> @location(0) vec4f { return vec4f(v.tint * s_haloAt(v.uv), 0); }

@vertex fn cover(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f { return vec4f(f32(index & 1u) * 4.0 - 1.0, f32(index >> 1u) * 4.0 - 1.0, 1, 1); }
@fragment fn sky() -> @location(0) vec4f { return vec4f(space[7].rgb * space[7].w * 0.6, 0); }
@fragment fn wipe() {}
`;

export default code;

// ---- 作者写的着色器

const SOURCE = `
    return straight(s_picked(gRect, gInfo.x, p * gRect.zw, gGrain, gInfo.y % 2.0));`;
const REACH = `
fn herePlace() -> vec3f { return spotNow; }
${reachOwnWGSL}
fn sampleMirror(place: vec3f) -> vec4f { return straight(mirrorAt(mirrored(place))); }`;
const LIGHT = `var<private> gGrain: vec2f;
var<private> spotNow: vec3f;
var<private> faceNow: vec3f;
var<private> rootNow: vec4f;
fn lightHere() -> vec3f {
    if (space[16].w < 0.5) { return vec3f(1); }
    return s_arriving(spotNow, faceNow, faceNow, rootNow, 1.0);
}`;
/** 画的是被挡住的那些像素，所以处处是 1。 */
const HIDDEN = `
fn sampleOcclusion(p: vec2f) -> f32 { return 1.0; }
fn sampleLayer(p: vec2f) -> f32 { return gdm[2].y + 1.0; }
fn sampleObject(p: vec2f) -> f32 { return 0.0; }`;
/** 把作者的几层跑一遍，worn 是没预乘的结果。 */
const wear = ({run}, color, at, more = '') => `m = Material(vec3f(0, 0, 1), vec3f(0), 0.5, 0.0, 1.0, 0.0);
    var s = surfaceAt(${color}, ${at});
    s.place = vec3f(spotNow.xy, spotNow.z / max(space[4].w, 0.01));
    s.normal = faceNow;
    ${more}
    ${run}
    let worn = clamp(s.color, vec4f(0), vec4f(1));`;
const lightBy = (lit, root) => (lit ? `s_glossed(color, v.here, n, face, ${root}, row[0], vec4f(m.roughness, m.specular, m.lightMask, m.metallic), m.emission)` : `s_shaded(color, v.here, n, face, ${root}, row[0], row[1])`);
const begin = `here = v.position.xy;
    spotNow = v.here;
    rootNow = v.root;
    let lies = 1.0 - v.root.w;
    faceNow = s_facingOf(vec3f(0, 0, 1), lies);`;
const beginActor = `${begin}
    gRect = v.rect;
    gInfo = v.info;
    gGrain = grainOf(v.uv * v.rect.zw);
    var color = paint(varyingOf(v));`;

const ENTRIES = {
    sprite: (written, {lit, raw}) => `@fragment fn rich(v: Standing) -> @location(0) vec4f {
    ${beginActor}
    ${wear(written, 'color / max(v.info.z, 0.001)', 'v.uv')}
    color = ${raw ? 'worn' : 'vec4f(worn.rgb * worn.a, worn.a)'} * v.info.z;
    if (color.a > 0.01) {
        let row = surfaces[links[v.id].z];
        let face = faceNow;
        ${lit ? `let turn = sprites[v.id].place.z;
        let way = normalize(m.normal);
        let n = s_facingOf(vec3f(cos(turn) * way.x - sin(turn) * way.y, sin(turn) * way.x + cos(turn) * way.y, way.z), lies);` :
        'let n = s_facingOf(reliefOf(v.uv, v.rect, u32(max(v.info.x, 0.0)), v.id, abs(row[0].y) * space[19].w, select(row[1].x, space[18].w, row[1].x < 0.0), row[0].y < 0.0), lies);'}
        color = ${lightBy(lit, 'v.root')};
    }
    if (color.a < 0.02 || v.here.z < space[15].x) { discard; }
    return color;
}`,
    overlay: written => `@fragment fn rich(v: Standing) -> @location(0) vec4f {
    ${beginActor}
    ${wear(written, 'color / max(v.info.z, 0.001)', 'v.uv', 's.occlusion = 1.0;\n    s.frontLayer = gdm[2].y + 1.0;')}
    var put = vec4f(0);
    var c: vec4f;
    ${written.over}
    if (put.a * v.info.z < 0.004 || v.here.z < space[15].x) { discard; }
    return put * v.info.z;
}`,
    mesh: (written, {lit, raw, mirrors}) => `struct RichLaid {
    @builtin(position) @invariant position: vec4f,
    @location(0) uv: vec2f,
    @location(1) color: vec4f,
    @location(2) @interpolate(flat) id: u32,
    @location(3) @interpolate(flat) region: vec4f,
    @location(4) @interpolate(flat) cell: vec4f,
    @location(5) corners: vec4f,
    @location(6) spots: vec4f,
    @location(7) here: vec3f,
    @location(8) @interpolate(flat) root: vec4f,
    @location(9) @interpolate(flat) more: vec2f, // 边缘清楚 倒影
}
${written.vertex}
fn richLaid(v: Spot, e: Extra, who: Actor) -> RichLaid {
    let id = u32(who.a.x + 0.5);
    var at = v.corner;
    var onMap = vec2f(at.x + gdm[3].x, gdm[3].y - at.y);
    ${written.move ? `if (e.region.z > 0.0) {
        let hits = u32(e.about.z + 0.5);
        let world = toWorld(at, id);
        let p = s_placed(world, who.a, who.b);
        let seen = s_projected(p);
        var s: Surface;
        s.color = vec4f(1);
        s.uv = (v.uv - e.region.xy) / e.region.zw;
        s.screenUV = seen.xy / max(seen.w, 0.001) * vec2f(0.5, -0.5) + 0.5;
        s.pixelSize = 1.0 / max(e.region.zw * vec2f(textureDimensions(atlas)), vec2f(1));
        s.objectID = gdm[2].x;
        s.layer = gdm[2].y;
        s.mapXY = onMap;
        s.worldXY = world;
        s.cell = e.sheet.xy;
        s.tile = e.sheet.z;
        s.frame = e.sheet.w;
        s.corner = e.about.xy;
        s.seed = e.about.w;
        s.place = vec3f(p.xy, p.z / max(space[4].w, 0.01));
        s.normal = vec3f(0, 0, 1);
        var moved = vec2f(0);
        ${written.move}
        moved = clamp(moved, -2.0 * gdm[3].zw, 2.0 * gdm[3].zw);
        onMap += moved;
        at += vec2f(moved.x, -moved.y);
    }` : ''}
    let there = select(toWorld(at, id), at, (links[id].y & 16u) != 0u);
    let p = s_placed(there, who.a, who.b);
    return RichLaid(s_projected(p), v.uv, v.tint * who.b.y, id, e.region, e.sheet, e.about, vec4f(onMap, there), p, rootOf(who), vec2f(select(0.0, 1.0, fract(who.a.y) > 0.1), who.b.z));
}
@vertex fn richMeshVertex(v: Spot, who: Actor) -> RichLaid { return richLaid(v, Extra(vec4f(0), vec4f(0), vec4f(0)), who); }
@vertex fn richTileVertex(v: Spot, e: Extra, who: Actor) -> RichLaid { return richLaid(v, e, who); }
@fragment fn rich(v: RichLaid) -> @location(0) vec4f {
    ${begin}
    let worn_ = links[v.id].x;
    var whole = vec4f(0, 0, vec2f(textureDimensions(atlas)));
    gInfo = vec4f(0, v.more.x, 0, 0);
    if (worn_ != 0u) {
        whole = images[worn_].rect;
        gInfo = vec4f(images[worn_].info.x, images[worn_].info.w, 0, 0);
    }
    let tiled = v.region.z > 0.0;
    gRect = select(whole, v.region * whole.zwzw, tiled);
    gGrain = grainOf(v.uv * whole.zw);
    let hits = select(255u, u32(v.corners.z + 0.5), tiled);
    let at = select(v.uv, (v.uv - v.region.xy) / max(v.region.zw, vec2f(1e-9)), tiled);
    ${raw ? `anchor = at;
    let slope = mat2x2f(dpdx(at), dpdy(at));
    across = mat2x2f(slope[1].y, -slope[0].y, -slope[1].x, slope[0].x) * (1.0 / determinant(slope));` : ''}
    var color = paintLaid(Laid(v.position, v.uv, v.color, v.id, v.region, vec4f(0), vec4f(0, 0, v.more), v.here, v.root));
    ${wear(written, 'color', 'at', `if (tiled) {
        s.mapXY = v.spots.xy;
        s.worldXY = v.spots.zw;
        s.cell = v.cell.xy;
        s.tile = v.cell.z;
        s.frame = v.cell.w;
        s.corner = v.corners.xy;
        s.seed = v.corners.w;
        s.pixelSize = 1.0 / max(gRect.zw, vec2f(1));
    }`)}
    ${raw ? `if (v.here.z < space[15].x) { discard; }
    if (true) { return s.color * sprites[v.id].tone.x; }` : ''}
    color = vec4f(worn.rgb * worn.a, worn.a);
    if (color.a > 0.01) {
        let row = surfaces[links[v.id].z];
        let face = faceNow;
        var way = normalize(m.normal);
        let strength = abs(row[0].y) * space[19].w;
        if (${lit ? 'way.z > 0.999 && ' : ''}tiled && strength > 0.001 && max(gGrain.x, gGrain.y) < 4.0) {
            let on = at * gRect.zw;
            way = normalize(vec3f((bump(gRect, gInfo.x, on - vec2f(1, 0)) - bump(gRect, gInfo.x, on + vec2f(1, 0))) * strength,
                (bump(gRect, gInfo.x, on + vec2f(0, 1)) - bump(gRect, gInfo.x, on - vec2f(0, 1))) * strength, 1));
        }
        let n = s_facingOf(way, lies);
        color = ${lightBy(lit, 'v.root')};
        ${mirrors ? '' : 'if (v.more.y > 0.0) { color = s_watered(color, v.here, v.position.xy, v.more.y); }'}
    }
    if (color.a < 0.02 || v.here.z < space[15].x) { discard; }
    return color;
}`,
    solid: (written, {lit}) => solidWith({
        name: 'rich',
        wear: `here = v.position.xy;
    spotNow = v.here;
    rootNow = vec4f(0);
    faceNow = normalize(v.facing);
    gRect = rect;
    gInfo = vec4f(image.info.x, image.info.w, 0, 0);
    gGrain = grain;
    ${wear(written, 'color', 'on', 's.pixelSize = 1.0 / max(image.info.yz, vec2f(1));')}
    color = vec4f(worn.rgb * worn.a, worn.a);`,
        bend: lit ? `let way = normalize(m.normal);
        if (way.z < 0.999) {
            let turn_ = sign(u1.x * u2.y - u2.x * u1.y);
            let right_ = (p1 * u2.y - p2 * u1.y) * turn_;
            let down_ = (p2 * u1.x - p1 * u2.x) * turn_;
            if (length(right_) > 1e-9 && length(down_) > 1e-9) { n = normalize(normalize(right_) * way.x - normalize(down_) * way.y + face * way.z); }
        }` : '',
        light: lightBy(lit, 'vec4f(0)')
    }),
    cloud: written => `struct RichSmoke {
    @builtin(position) @invariant position: vec4f,
    @location(0) spot: vec2f, @location(1) world: vec2f, @location(2) color: vec4f,
    @location(3) @interpolate(flat) frame: vec4f, @location(4) @interpolate(flat) custom: vec4f,
    @location(5) @interpolate(flat) look0: vec4f, @location(6) @interpolate(flat) look1: vec4f, @location(7) @interpolate(flat) look2: vec4f,
    @location(8) @interpolate(flat) look3: vec4f, @location(9) @interpolate(flat) look4: vec4f,
    @location(10) here: vec3f, @location(11) @interpolate(flat) root: vec4f, @location(12) @interpolate(flat) about: vec4f, @location(13) @interpolate(flat) motion: vec4f,
}
struct RichPoint { @location(12) a: vec4f, @location(13) b: vec4f }
@vertex fn richCloudActor(@builtin(vertex_index) index: u32, r: RichMote, who: RichPoint) -> RichSmoke {
    let v = cloudVertex(index, Mote(r.look0, r.look1, r.look2, r.look3, r.look4, r.box, r.pose, r.tint, r.join));
    let p = s_placed(v.world, who.a, who.b);
    return RichSmoke(s_projected(p), v.spot, v.world, v.color, v.frame, r.custom, v.look0, v.look1, v.look2, v.look3, v.look4, p, rootOf(Actor(who.a, who.b)), r.about, r.motion);
}
@fragment fn rich(v: RichSmoke) -> @location(0) vec4f {
    ${begin}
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
    s.place = vec3f(v.here.xy, v.here.z / max(space[4].w, 0.01));
    ${written.run}
    let alpha = clamp(s.color.a * v.look1.w, 0.0, 1.0) * inside;
    if (v.here.z < space[15].x) { discard; }
    return vec4f(clamp(s.color.rgb, vec3f(0), vec3f(64)) * alpha * v.look2.x, alpha);
}`
};
ENTRIES.tile = ENTRIES.mesh;

/** 穿着作者着色器的一种东西的整段代码，片元入口叫 rich。 */
export const dressed = (kind, written, material) => `${RELAXED}${code}
${shell(kind === 'cloud' ? FROM_CLOUD : SOURCE, kind === 'overlay' ? HIDDEN : undefined, LIGHT, REACH, '')}
${written.code}
${ENTRIES[kind](written, material)}`;

/** 整屏的几遍。many：深度图是多重采样的。 */
export const screens = many => `
@group(0) @binding(0) var<uniform> lens: array<vec4f, 2>;
@group(0) @binding(1) var sceneMap: texture_2d<f32>;
@group(0) @binding(2) var softMap: texture_2d<f32>;
@group(0) @binding(3) var deepMap: ${many ? 'texture_depth_multisampled_2d' : 'texture_depth_2d'};
@group(0) @binding(4) var even: sampler;
fn sceneAt(at: vec2f) -> vec4f { return textureSampleLevel(sceneMap, even, at, 0.0); }
fn softAt(at: vec2f) -> vec4f { return textureSampleLevel(softMap, even, at, 0.0); }
fn deepAt(at: vec2f) -> f32 {
    let size = vec2f(textureDimensions(deepMap));
    return lens[1].x * lens[1].y / (lens[1].y - textureLoad(deepMap, vec2i(clamp(at * size, vec2f(0), size - 1.0)), 0) * (lens[1].y - lens[1].x));
}
${focusWGSL}
struct Screen { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex fn vertex(@builtin(vertex_index) index: u32) -> Screen {
    let p = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return Screen(vec4f(p * 2.0 - 1.0, 0, 1), vec2f(p.x, 1.0 - p.y));
}
@fragment fn soft(v: Screen) -> @location(0) vec4f { return s_softened(v.uv); }
@fragment fn spread(v: Screen) -> @location(0) vec4f { return s_spread(v.uv); }
@fragment fn focus(v: Screen) -> @location(0) vec4f { return s_focused(v.uv); }
@fragment fn show(v: Screen) -> @location(0) vec4f { return sceneAt(v.uv); }
`;
