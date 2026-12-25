/**
 * 角色着色器。顶点阶段直接按编号去表里取角色和图片，CPU 不为任何角色算矩阵、填实例。
 * 和 ../webgl2/sprites.glsl.js 逐行对应，改一边必须改另一边。
 */
const sprites = ({start, take}) => `
struct View { linear: vec4f, offset: vec2f, mask: u32, unused: u32, background: vec4f, pinned: vec4f, depths: array<vec4f, 64> }
struct Sprite { place: vec4f, shape: vec4f, tone: vec4f, warp: vec4f, extra: vec4f }
struct Image { rect: vec4f, info: vec4f, center: vec4f }

@group(0) @binding(0) var<uniform> view: View;
@group(1) @binding(0) var<storage, read> sprites: array<Sprite>;
@group(1) @binding(1) var<storage, read> links: array<vec4u>;
@group(2) @binding(0) var<storage, read> images: array<Image>;
@group(2) @binding(1) var atlas: texture_2d_array<f32>;
@group(2) @binding(2) var smooth_: sampler;
@group(2) @binding(3) var masks: texture_2d_array<f32>;

struct Lens { m: vec4f, o: vec2f }
/** 这个角色用的矩阵：固定在屏幕上的只有缩放和平移，跟随层各有一份。 */
fn lensOf(flags: u32) -> Lens {
    if ((flags & 8u) != 0u) { return Lens(vec4f(view.pinned.x, 0, 0, view.pinned.y), view.pinned.zw); }
    let depth = (flags >> 8u) & 31u;
    if (depth != 0u) { return Lens(view.depths[depth * 2u], view.depths[depth * 2u + 1u].xy); }
    return Lens(view.linear, view.offset);
}
/** 世界坐标到画面。 */
fn project(at: vec2f, flags: u32) -> vec4f {
    let l = lensOf(flags);
    return vec4f(l.m.xy * at.x + l.m.zw * at.y + l.o, 0, 1);
}

struct Varying {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
    @location(1) @interpolate(flat) rect: vec4f,
    // 页号、最近邻（循环的加 2）、不透明度、有特效时的角色编号（没有是 0）
    @location(2) @interpolate(flat) info: vec4f,
    @location(3) @interpolate(flat) id: u32,
}

@vertex fn vertex(@builtin(vertex_index) index: u32, @location(0) id: u32) -> Varying {
    let link = links[id];
    let s = sprites[id];
    // 看不见的角色收成一个点，光栅化阶段直接丢掉
    if ((link.y & 1u) == 0u || (link.w & view.mask) == 0u || s.tone.x <= 0.0 || (link.x == 0u && (link.y & 4u) == 0u)) {
        return Varying(vec4f(2, 2, 2, 1), vec2f(0), vec4f(0), vec4f(0), 0u);
    }
    var corner = vec2f(f32(index & 1u), f32(index >> 1u));
    if ((link.y & 4u) != 0u) {
        // 线条：uv 是沿线、垂直线的距离，info.x = -1 作记号
        let span = s.place.zw - s.place.xy;
        let reach = length(span);
        let along = select(vec2f(1, 0), span / max(reach, 1e-6), reach > 1e-6);
        let radius = s.shape.x;
        let pad = radius + 1.0;
        let uv = vec2f(mix(-pad, reach + pad, corner.x), mix(-pad, pad, corner.y));
        let at = s.place.xy + along * uv.x + vec2f(-along.y, along.x) * uv.y;
        return Varying(project(at, link.y), uv, s.warp,
            vec4f(-1, reach, radius, 0), id);
    }
    let image = images[link.x];
    let pivot = s.shape.zw;
    if ((link.y & 192u) != 0u) { // 一直重复到画面外：先看画面四角落在第几份上
        let l = lensOf(link.y);
        var low = vec2f(1e9);
        var high = vec2f(-1e9);
        for (var i = 0u; i < 4u; i++) {
            let q = vec2f(f32(i & 1u), f32(i >> 1u)) * 2.0 - 1.0 - l.o;
            let w = vec2f(l.m.w * q.x - l.m.z * q.y, l.m.x * q.y - l.m.y * q.x) / (l.m.x * l.m.w - l.m.y * l.m.z) - s.place.xy - vec2f(0, s.place.w);
            let p = vec2f(cos(s.place.z) * w.x + sin(s.place.z) * w.y, cos(s.place.z) * w.y - sin(s.place.z) * w.x) / s.shape.xy + pivot;
            let cell = vec2f(p.x + image.center.x, image.center.y - p.y) / image.info.yz;
            low = min(low, cell);
            high = max(high, cell);
        }
        let spread = mix(floor(low), ceil(high), corner);
        corner = select(corner, spread, vec2<bool>((link.y & 64u) != 0u, (link.y & 128u) != 0u));
    }
    let local = vec2f(corner.x * image.info.y - image.center.x, image.center.y - corner.y * image.info.z);
    let p = (local - pivot) * s.shape.xy;
    let c = cos(s.place.z);
    let n = sin(s.place.z);
    let world = vec2f(c * p.x - n * p.y, n * p.x + c * p.y) + s.place.xy + vec2f(0, s.place.w);
    return Varying(project(world, link.y), corner, image.rect,
        vec4f(image.info.x, image.info.w + select(0.0, 2.0, (link.y & 192u) != 0u), s.tone.x, f32(select(0u, id, (link.y & 2u) != 0u))), id);
}

fn warp(start: vec2f, w: vec4f, size: vec2f) -> vec2f {
    var uv = fract(start * w.w);
    if (w.z > 0.0) {
        let cells = size / w.z;
        uv = (floor(uv * cells) + 0.5) / cells;
    }
    let d = uv - 0.5;
    let reach = max(1.0 - 2.0 * length(d), 0.0);
    let a = w.y * reach * reach;
    uv = vec2f(cos(a) * d.x + sin(a) * d.y, cos(a) * d.y - sin(a) * d.x) + 0.5;
    let e = (uv - 0.5) * 2.0;
    let r = length(e);
    if (r > 0.0) { uv = 0.5 + 0.5 * pow(min(r, 1.0), w.x) * max(r, 1.0) * e / r; }
    return uv;
}

fn tone(rgb: vec3f, t: vec4f, lightness: f32) -> vec3f {
    let top = max(rgb.r, max(rgb.g, rgb.b));
    let chroma = top - min(rgb.r, min(rgb.g, rgb.b));
    var hue = 0.0;
    if (chroma > 0.0) {
        if (top == rgb.r) { hue = (rgb.g - rgb.b) / chroma; }
        else if (top == rgb.g) { hue = 2.0 + (rgb.b - rgb.r) / chroma; }
        else { hue = 4.0 + (rgb.r - rgb.g) / chroma; }
        hue = fract(hue / 6.0);
    }
    var value = top;
    var sat = chroma / max(top, 1e-4);
    if (t.y != 0.0) {
        // 黑白灰没有色相可转，给一点底色，颜色特效才看得出来
        if (value < 0.055) { value = 0.055; sat = 1.0; hue = 0.0; }
        else if (sat < 0.09) { sat = 0.09; hue = 0.0; }
        hue = fract(hue + t.y);
    }
    sat = clamp(sat * t.w, 0.0, 1.0);
    value += lightness * select(1.0 - value, value, lightness < 0.0);
    let pure = clamp(abs(fract(vec3f(hue) + vec3f(0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0) - 1.0, vec3f(0), vec3f(1));
    return clamp(value * mix(vec3f(1), pure, sat) + t.z, vec3f(0), vec3f(1));
}

fn looped(uv: vec2f, kind: f32) -> vec2f { return select(uv, fract(uv), kind > 1.5); }
fn paint(v: Varying) -> vec4f {
    ${start}
    let grain = length(vec2f(dpdx(v.uv.y), dpdy(v.uv.y))); // 一个屏幕像素有多大，只有线条用
    if (v.info.x < 0.0) {
        let d = length(vec2f(v.uv.x - clamp(v.uv.x, 0.0, v.info.y), v.uv.y));
        let cover = clamp((v.info.z - d) / grain + 0.5, 0.0, 1.0);
        if (cover == 0.0) { return vec4f(0); }
        return v.rect * cover;
    }
    let id = u32(v.info.w);
    var uv = looped(v.uv, v.info.y);
    if (id != 0u) { uv = warp(uv, sprites[id].warp, images[links[id].x].info.yz); }
    if (any(uv < vec2f(0)) || any(uv > vec2f(1))) { return vec4f(0); }
    ${take}
    if (color.a == 0.0) { return vec4f(0); }
    if (id != 0u && sprites[id].extra.y > 0.0) {
        let shape = images[u32(sprites[id].extra.y)];
        let at = clamp(uv * shape.rect.zw, vec2f(0.5), shape.rect.zw - 0.5);
        color *= textureSampleLevel(masks, smooth_, (shape.rect.xy + at) / vec2f(textureDimensions(masks)), u32(shape.info.x), 0.0).a;
        if (color.a == 0.0) { return vec4f(0); }
    }
    if (id != 0u) { color = vec4f(tone(color.rgb / color.a, sprites[id].tone, sprites[id].extra.x) * color.a, color.a); }
    return color * v.info.z;
}
@fragment fn fragment(v: Varying) -> @location(0) vec4f { return paint(v); }

struct Corner { @location(0) id: u32, @location(1) place: vec2f, @location(2) uv: vec2f, @location(3) color: vec4f }
struct Painted {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
    @location(1) color: vec4f,
    @location(2) @interpolate(flat) id: u32,
}
@vertex fn meshVertex(v: Corner) -> Painted {
    let s = sprites[v.id];
    let p = (v.place - s.shape.zw) * s.shape.xy;
    let c = cos(s.place.z);
    let n = sin(s.place.z);
    let world = vec2f(c * p.x - n * p.y, n * p.x + c * p.y) + s.place.xy + vec2f(0, s.place.w);
    let flags = links[v.id].y;
    let spot = project(select(world, v.place, (flags & 16u) != 0u), flags);
    return Painted(select(vec4f(2, 2, 2, 1), spot, (flags & 1u) != 0u), v.uv, v.color, v.id);
}
fn paintMesh(v: Painted) -> vec4f {
    let id = v.id;
    let l = links[id];
    var at = v.uv;
    var page = 0u;
    if (l.x != 0u) {
        let image = images[l.x];
        var spot = clamp(select(v.uv, fract(v.uv), (l.y & 32u) != 0u) * image.rect.zw, vec2f(0.5), image.rect.zw - 0.5);
        if (image.info.w > 0.0) { spot = floor(spot) + 0.5; }
        at = (image.rect.xy + spot) / vec2f(textureDimensions(atlas));
        page = u32(image.info.x);
    }
    var color = textureSampleLevel(atlas, smooth_, at, page, 0.0) * v.color;
    if (color.a == 0.0) { return vec4f(0); }
    if ((links[id].y & 2u) != 0u) { color = vec4f(tone(color.rgb / color.a, sprites[id].tone, sprites[id].extra.x) * color.a, color.a); }
    return color * sprites[id].tone.x;
}
@fragment fn meshFragment(v: Painted) -> @location(0) vec4f { return paintMesh(v); }

@vertex fn fill(@builtin(vertex_index) index: u32) -> @builtin(position) vec4f {
    return vec4f(f32(index & 1u) * 4.0 - 1.0, f32(index >> 1u) * 4.0 - 1.0, 0, 1);
}
@fragment fn background() -> @location(0) vec4f { return view.background; }
`;
export default sprites({start: '', take: `var texel = uv * v.rect.zw;
    if (v.info.y % 2.0 > 0.5) { texel = floor(texel) + 0.5; }
    texel = clamp(texel, vec2f(0.5), v.rect.zw - 0.5);
    var color = textureSampleLevel(atlas, smooth_, (v.rect.xy + texel) / vec2f(textureDimensions(atlas)), u32(v.info.x), 0.0);`});
/** 立体画面取色的办法不一样，见 diorama.wgsl.js。 */
export const spritesWith = sprites;
