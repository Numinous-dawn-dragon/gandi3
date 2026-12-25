import {SECTORS} from '../../core/walls';

/** 光能照进墙里多深：地面朝光那一面的亮边。 */
const RIM = '14.0';

/** 凹凸。 */
export const embossed = `
fn heightAt(texel: vec2f, rect: vec4f, page: u32, weights: vec4f) -> f32 {
    let at = clamp(texel, vec2f(0.5), rect.zw - 0.5);
    return dot(textureSampleLevel(atlas, smooth_, (rect.xy + at) / vec2f(textureDimensions(atlas)), page, 0.0), weights);
}

/** 从造型自己的轮廓和明暗猜出凹凸，得到世界坐标里的法线。 */
fn reliefOf(uv: vec2f, rect: vec4f, page: u32, id: u32, relief: f32, bevel: f32, flip: bool) -> vec3f {
    let map = u32(images[links[id].x].center.z);
    if (map > 0u && relief > 0.001) {
        let r = images[map].rect;
        let spot = clamp(uv * r.zw, vec2f(0.5), r.zw - 0.5);
        var n = textureSampleLevel(masks, smooth_, (r.xy + spot) / vec2f(textureDimensions(masks)), u32(images[map].info.x), 0.0).rgb * 2.0 - 1.0;
        let tilt = n.xy * sign(sprites[id].shape.xy) * relief * vec2f(1, select(1.0, -1.0, flip));
        let a = sprites[id].place.z;
        return normalize(vec3f(cos(a) * tilt.x - sin(a) * tilt.y, sin(a) * tilt.x + cos(a) * tilt.y, max(n.z, 0.05)));
    }
    if (relief <= 0.001 || bevel <= 0.1) { return vec3f(0, 0, 1); }
    let s = sprites[id];
    let size = images[links[id].x].info.yz;
    let grain = rect.zw / max(size * abs(s.shape.xy), vec2f(1e-3)); // 一个舞台单位几个像素
    let texel = uv * rect.zw;
    var slope = vec2f(0);
    for (var i = 0; i < 2; i++) {
        let reach = grain * bevel * select(0.3, 1.0, i == 0);
        let w = select(vec4f(0.191, 0.644, 0.065, 0.55), vec4f(0, 0, 0, 1), i == 0);
        let du = vec2f(reach.x, 0);
        let dv = vec2f(0, reach.y);
        let g = vec2f(heightAt(texel + du, rect, page, w) - heightAt(texel - du, rect, page, w),
            heightAt(texel - dv, rect, page, w) - heightAt(texel + dv, rect, page, w));
        slope += g * select(0.6, 0.5, i == 0);
    }
    slope *= sign(s.shape.xy);
    let c = cos(s.place.z);
    let n = sin(s.place.z);
    return normalize(vec3f(-vec2f(c * slope.x - n * slope.y, n * slope.x + c * slope.y) * relief * 1.6, 1));
}
`;

/** 光照。和 ../webgl2/lighting.glsl.js 逐段对应，改一边必须改另一边。接在 sprites.wgsl.js 后面一起编译。 */
export const lit = `
struct Mood {
    ambient: vec4f, sky: vec4f, sun: vec4f, sunward: vec4f, // sunward.w：太阳有没有影子
    surface: vec4f, // 浮雕 斜面 高光 视角（0 侧面 1 俯视 2 斜俯视）
    size: vec4f, // 画面几个像素
}
@group(3) @binding(0) var<uniform> mood: Mood;
@group(3) @binding(1) var<storage, read> surfaces: array<array<vec4f, 3>>;
@group(3) @binding(2) var lightMap: texture_2d_array<f32>; // 一层是一种「收哪些灯组」
@group(3) @binding(3) var towardMap: texture_2d_array<f32>;
@group(3) @binding(4) var even: sampler;
@group(3) @binding(5) var apartMap: texture_2d_array<f32>;

${embossed}
fn facing(normal: vec3f, toward: vec3f, upright: bool) -> f32 {
    let d = dot(normal, toward);
    if (upright) { return clamp((d + 0.45) / 1.45, 0.0, 1.0) * 1.25; }
    return min(max(d, 0.0) / max(toward.z, 0.3), 2.2);
}

fn sheen(normal: vec3f, toward: vec3f) -> f32 {
    return pow(max(dot(normal, normalize(toward + vec3f(0, 0, 1))), 0.0), 24.0) * (1.0 - normal.z);
}

var<private> lightFrom: vec2f = vec2f(-1); // 从画面的别处取光（立着的瓦片取脚下的），x 是负的就是就地
var<private> bare: bool = false; // 只收墙的影子
struct Light { ambient: vec3f, near: vec3f, l: vec3f, sun: vec3f, sunward: vec3f, focus: f32, specular: f32, upright: bool }
fn gather(id: u32, normal: vec3f, pixel: vec2f, row: array<vec4f, 3>) -> Light {
    let layer = u32(surfaces[links[id].z][2].x);
    let size = mood.size.xy;
    let upright = row[1].z > 0.5 && mood.surface.w > 1.5;
    var at = pixel / size;
    if (upright) {
        // 立着的东西受的是脚下那块地面的光
        let s = sprites[id];
        let image = images[links[id].x];
        let foot = project(vec2f(s.place.x, s.place.y + (image.center.y - image.info.z) * abs(s.shape.y) + 2.0), links[id].y);
        at.y = clamp(0.5 - foot.y * 0.5, 0.0, 1.0);
    }
    if (lightFrom.x >= 0.0) { at = lightFrom; }
    var spot = at;
    let loose = row[1].w > 3.5; // 不贴着表面：悬空物体的影子不落在它身上
    let mode = select(row[1].w, row[1].w - 4.0, loose);
    if (mode > 1.5 && !upright) {
        let place = sprites[id].place;
        spot = clamp(project(place.xy + vec2f(0, place.w), links[id].y).xy * vec2f(0.5, -0.5) + 0.5, vec2f(0), vec2f(1));
    }
    var light = textureSampleLevel(lightMap, even, at, layer, 0.0);
    let apart = textureSampleLevel(apartMap, even, spot, layer, 0.0);
    let there = textureSampleLevel(lightMap, even, spot, layer, 0.0);
    let behind = dot(there.rgb, vec3f(0.2126, 0.7152, 0.0722));
    let free = mode > 0.5 && mode < 1.5;
    if (free) { light = vec4f(select(vec3f(apart.w), light.rgb * apart.w / max(behind, 1e-3), behind > 1e-3), 0); }
    else if (behind > 1e-4 && !bare) { light = vec4f(light.rgb * clamp(select(apart.x, apart.y, loose) / behind, 0.0, 1.0), 0); }
    let covered = select(clamp(select(there.a, apart.z, loose || bare), 0.0, 1.0), 0.0, free);
    let toward = textureSampleLevel(towardMap, even, at, layer, 0.0);
    let reach = length(toward.xyz);
    var l = select(vec3f(0, 0, 1), toward.xyz / max(reach, 1e-4), reach > 1e-4);
    var sunward = mood.sunward.xyz;
    if (upright) {
        l = vec3f(l.x, l.z, -l.y);
        sunward = vec3f(sunward.x, sunward.z, -sunward.y);
    }
    let focus = clamp(reach / max(toward.w, 1e-4), 0.0, 1.0);
    let specular = select(row[1].y, mood.surface.z, row[1].y < 0.0);
    let up = select(vec3f(0, 1, 0), vec3f(0, 0, 1), mood.surface.w > 0.5 && !upright);
    let ambient = max(mood.ambient.rgb + mood.sky.rgb * dot(normal, up) * 1.2, vec3f(0));
    let near = light.rgb * row[0].w;
    let sun = mood.sun.rgb * (1.0 - covered);
    return Light(ambient, near, l, sun, sunward, focus, specular, upright);
}

fn shine(color: vec4f, id: u32, normal: vec3f, pixel: vec2f, row: array<vec4f, 3>) -> vec4f {
    let g = gather(id, normal, pixel, row);
    let arriving = g.ambient + g.sun * facing(normal, g.sunward, g.upright) + g.near * mix(1.0, facing(normal, g.l, g.upright), g.focus);
    let gleam = (g.near * sheen(normal, g.l) * g.focus + g.sun * sheen(normal, g.sunward)) * g.specular * color.a;
    return vec4f(mix(color.rgb, color.rgb * arriving + gleam, row[0].x) + color.rgb * row[0].z, color.a);
}

/** 造型自己的法线，跟着角色转、跟着镜像。 */
fn turned(id: u32, n: vec3f) -> vec3f {
    let p = n.xy * sign(sprites[id].shape.xy);
    let a = sprites[id].place.z;
    let t = vec3f(cos(a) * p.x - sin(a) * p.y, sin(a) * p.x + cos(a) * p.y, n.z);
    return select(vec3f(0, 0, 1), t / max(length(t), 1e-4), length(t) > 1e-4);
}

@fragment fn litFragment(v: Varying) -> @location(0) vec4f {
    let color = paint(v);
    if (v.info.x < 0.0) { return color; }
    let row = surfaces[links[v.id].z];
    let bevel = select(row[1].x, mood.surface.y, row[1].x < 0.0);
    let normal = reliefOf(looped(v.uv, v.info.y), v.rect, u32(v.info.x), v.id, abs(row[0].y) * mood.surface.x, bevel, row[0].y < 0.0);
    return shine(color, v.id, normal, v.position.xy, row);
}
@fragment fn litMesh(v: Painted) -> @location(0) vec4f {
    let row = surfaces[links[v.id].z];
    return shine(paintMesh(v), v.id, vec3f(0, 0, 1), v.position.xy, row);
}
/** 受光的瓦片，extra 见 TileSkin._quad。 */
struct TileIn {
    @location(0) id: u32, @location(1) place: vec2f, @location(2) uv: vec2f, @location(3) color: vec4f,
    @location(4) region: vec4f, @location(5) sheet: vec4f, @location(6) about: vec4f,
}
struct Tiled {
    @builtin(position) position: vec4f,
    @location(0) uv: vec2f,
    @location(1) color: vec4f,
    @location(2) @interpolate(flat) id: u32,
    @location(3) @interpolate(flat) region: vec4f,
    @location(4) @interpolate(flat) sheet: vec4f,
    @location(5) @interpolate(flat) about: vec4f, // 脚下在画面的哪里 x y，翻转和立着，法线贴图
}
fn tileWorld(id: u32, at: vec2f) -> vec2f {
    let q = sprites[id];
    let p = (at - q.shape.zw) * q.shape.xy;
    let c = cos(q.place.z);
    let n = sin(q.place.z);
    return vec2f(c * p.x - n * p.y, n * p.x + c * p.y) + q.place.xy + vec2f(0, q.place.w);
}
@vertex fn litTileVertex(v: TileIn) -> Tiled {
    let flags = links[v.id].y;
    let spot = select(vec4f(2, 2, 2, 1), project(tileWorld(v.id, v.place), flags), (flags & 1u) != 0u);
    let foot = project(tileWorld(v.id, v.about.xy), flags).xy * vec2f(0.5, -0.5) + 0.5;
    return Tiled(spot, v.uv, v.color, v.id, v.region, v.sheet, vec4f(foot, v.about.zw));
}
fn tileHeight(at: vec2f, region: vec4f, grain: vec2f) -> f32 {
    return dot(textureSampleLevel(atlas, smooth_, clamp(at, region.xy + grain * 0.5, region.xy + region.zw - grain * 0.5), 0, 0.0), vec4f(0.12, 0.33, 0.05, 0.5));
}
@fragment fn litTile(v: Tiled) -> @location(0) vec4f {
    let row = surfaces[links[v.id].z];
    let turned = u32(v.about.z + 0.5);
    let strength = abs(row[0].y) * mood.surface.x;
    var map = vec3f(0, 0, 1);
    if (v.about.w > 0.5) {
        let image = images[u32(v.about.w)];
        let r = image.rect;
        let at = (v.sheet.xy + (v.uv - v.region.xy) / v.region.zw * v.sheet.zw) * r.zw;
        map = textureSampleLevel(masks, smooth_, (r.xy + clamp(at, vec2f(0.5), r.zw - 0.5)) / vec2f(textureDimensions(masks)), u32(image.info.x), 0.0).rgb * 2.0 - 1.0;
        map = vec3f(map.xy * vec2f(1, select(1.0, -1.0, row[0].y < 0.0)) * strength, map.z);
    } else if (row[2].y > 0.5) {
        let grain = 1.0 / vec2f(textureDimensions(atlas));
        let d = grain * select(row[1].x, mood.surface.y, row[1].x < 0.0);
        map = vec3f(vec2f(tileHeight(v.uv - vec2f(d.x, 0), v.region, grain) - tileHeight(v.uv + vec2f(d.x, 0), v.region, grain),
            tileHeight(v.uv + vec2f(0, d.y), v.region, grain) - tileHeight(v.uv - vec2f(0, d.y), v.region, grain)) * 1.6 * strength, 1);
    }
    if ((turned & 4u) != 0u) { map = map.yxz; }
    map *= vec3f(select(1.0, -1.0, (turned & 1u) != 0u), select(1.0, -1.0, (turned & 2u) != 0u), 1);
    if ((turned & 8u) != 0u) {
        if (mood.surface.w > 1.5) { lightFrom = clamp(v.about.xy, vec2f(0), vec2f(1)); }
        else { bare = true; }
    }
    return shine(paintMesh(Painted(v.position, v.uv, v.color, v.id)), v.id, normalize(vec3f(map.xy, max(map.z, 0.05))), v.position.xy, row);
}
@fragment fn litBackground(@builtin(position) at: vec4f) -> @location(0) vec4f {
    return shine(view.background, 0u, vec3f(0, 0, 1), at.xy, surfaces[0]);
}
`;

/** 作者给了材质时怎么反光。接在 lit 和 Material 结构体后面。 */
export const litMaterial = `
fn reflected(base: vec4f, n: vec3f, l: vec3f, focus: f32, upright: bool, m: Material) -> vec3f {
    let angle = dot(n, l);
    let metal = clamp(m.metallic, 0.0, 1.0);
    let gloss = 1.0 - clamp(m.roughness, 0.0, 1.0);
    var shiny = 0.0;
    if (angle > 0.0 && focus > 0.0) {
        shiny = pow(clamp(dot(n, normalize(l + vec3f(0, 0, 1))), 0.0, 1.0), 4.0 + 124.0 * gloss * gloss) *
            (0.12 + 0.88 * gloss * gloss) * clamp(m.specular, 0.0, 1.0) * focus * smoothstep(0.0, 0.1, angle);
    }
    return base.rgb * mix(1.0, facing(n, l, upright), focus) * (1.0 - 0.9 * metal) + mix(vec3f(base.a), base.rgb, metal) * shiny;
}
fn shineMaterial(color: vec4f, id: u32, normal: vec3f, pixel: vec2f, row: array<vec4f, 3>, m: Material) -> vec4f {
    let g = gather(id, normal, pixel, row);
    var c = color.rgb * g.ambient + g.near * reflected(color, normal, g.l, g.focus, g.upright, m) +
        g.sun * reflected(color, normal, g.sunward, 1.0, g.upright, m);
    c = mix(color.rgb, c, row[0].x * clamp(m.lightMask, 0.0, 1.0)) + color.rgb * row[0].z + clamp(m.emission, vec3f(0), vec3f(16)) * color.a;
    return vec4f(c, color.a);
}
`;

/** 画灯：每盏一个方块，叠加进半分辨率的浮点图。 */
export const lamps = (own = null) => `
struct View { linear: vec4f, offset: vec2f, mask: u32, unused: u32, background: vec4f, pinned: vec4f }
@group(0) @binding(0) var<uniform> view: View;
@group(1) @binding(0) var<storage, read> lights: array<array<vec4f, 6>>;
@group(1) @binding(1) var<storage, read> shadows: array<array<vec4f, 2>>;
@group(1) @binding(2) var<storage, read> casts: array<array<vec4f, 2>>;

struct Beam { @builtin(position) position: vec4f, @location(0) at: vec2f, @location(1) @interpolate(flat) id: u32 }

@vertex fn vertex(@builtin(vertex_index) index: u32, @builtin(instance_index) id: u32) -> Beam {
    let corner = vec2f(f32(index & 1u), f32(index >> 1u)) * 2.0 - 1.0;
    let l = lights[id];
    let m = view.linear;
    if (l[3].x > 1.5) { // 太阳铺满画面
        let p = corner - view.offset;
        let world = vec2f(m.w * p.x - m.z * p.y, m.x * p.y - m.y * p.x) / (m.x * m.w - m.y * m.z);
        return Beam(vec4f(corner, 0, 1), world, id);
    }
    let world = l[0].xy + vec2f(0, l[4].w * 0.5) + corner * (l[0].z + l[4].w * 0.5);
    return Beam(vec4f(m.xy * world.x + m.zw * world.y + view.offset, 0, 1), world, id);
}

/** 圆盘在 x（-1 到 1）左边的面积，减去一半。 */
fn chord(at: f32) -> f32 {
    let x = clamp(at, -1.0, 1.0);
    return (x * sqrt(1.0 - x * x) + asin(x)) / 3.14159265;
}
fn turnTo(a: vec2f, b: vec2f) -> f32 { return atan2(a.x * b.y - a.y * b.x, dot(a, b)); }
fn reachTo(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    let e = b - a;
    return length(p - a - e * clamp(dot(p - a, e) / max(dot(e, e), 1e-4), 0.0, 1.0));
}
/** 光源被墙挡住几成。at 是第几份方向（0 到 1），toward 朝着光源，lamp 是灯在哪和 1，太阳是 0，radius 和 spread 是光源半径的张角和它的正弦。 */
fn walled(list: f32, at: f32, p: vec2f, toward: vec2f, lamp: vec3f, radius: f32, spread: f32) -> f32 {
    if (list < 0.5) { return 0.0; }
    let k = u32(clamp(i32(at * ${SECTORS}.0), 0, ${SECTORS - 1}));
    let pair = shadows[u32(list) - 1u + k / 4u][(k % 4u) / 2u];
    let some = vec2u(select(pair.xy, pair.zw, k % 2u == 1u));
    var dark = 0.0;
    for (var i = some.x; i < some.x + some.y; i++) {
        let row = u32(shadows[i / 8u][(i % 8u) / 4u][i % 4u]);
        let ab = shadows[row][0];
        let e = ab.zw - ab.xy;
        let l = select(toward, lamp.xy - ab.xy, lamp.z > 0.5);
        let q = p - ab.xy;
        if ((e.x * q.y - e.y * q.x) * (e.x * l.y - e.y * l.x) >= 0.0) { continue; } // 和光在同一侧
        let a = turnTo(toward, ab.xy - p);
        let b = turnTo(toward, ab.zw - p);
        if (abs(a - b) >= 3.14159265) { continue; }
        var hidden = chord(sin(clamp(max(a, b), -radius, radius)) / spread) - chord(sin(clamp(min(a, b), -radius, radius)) / spread);
        if (hidden <= 0.0) { continue; }
        let outward = vec2f(e.y, -e.x) / length(e);
        if (dot(outward, l) > 0.0) { // 朝着光的这一面：光照进去一点，慢慢黑
            let ends = shadows[row][1];
            let along = dot(q, e) / dot(e, e);
            var deep = abs(dot(q, outward));
            if (along > 1.0 && any(ends.zw != ab.zw)) { deep = reachTo(p, ab.zw, ends.zw); }
            else if (along < 0.0 && any(ends.xy != ab.xy)) { deep = reachTo(p, ends.xy, ab.xy); }
            hidden *= smoothstep(0.0, ${RIM}, deep);
        }
        dark += hidden;
    }
    return min(dark, 1.0);
}

struct Glow { @location(0) light: vec4f, @location(1) toward: vec4f, @location(2) halo: vec4f, @location(3) apart: vec4f }

fn beyond(row: u32, first: u32, count: u32, p: vec2f) -> f32 {
    var far = -1e9;
    for (var i = first; i < first + count; i++) {
        let edge = casts[row + 2u + i / 2u][i % 2u];
        far = max(far, dot(edge.xy, p) - edge.z);
    }
    return far;
}
${own ? own.head : ''}
/** 物体的影子还剩下多少光：x 贴着地面的，y 别的物体。 */
fn past(list: vec4f, p: vec2f) -> vec2f {
    var left = vec2f(1);
    var row = u32(list.x);
    for (var i = 0u; i < u32(list.y); i++) {
        let box = casts[row][0];
        let info = casts[row + 1u][1];
        let corners = u32(info.x);
        let foot = u32(info.y);
        if (all(p > box.xy) && all(p < box.zw)) {
            let start = casts[row][1];
            let soft = casts[row + 1u][0];
            let along = select(dot(p - start.xy, start.zw), length(p - start.xy), soft.x < 0.5);
            let edge = max(max(soft.w, soft.y * (along - soft.z)), 0.6);
            var dark = 0.5 - chord(beyond(row, 0u, corners, p) / edge);
            if (soft.x < 0.5) { dark *= start.z; }
            var kept = dark;
            if (foot > 0u) { kept *= smoothstep(-0.6, 0.6, beyond(row, corners, foot, p)); }
            left *= 1.0 - vec2f(select(dark, kept, info.z > 1.5 && info.z < 2.5), select(kept, 0.0, info.z < 1.5));
        }
        row += 2u + (corners + foot + 1u) / 2u;
    }
    return left;
}
@fragment fn fragment(b: Beam) -> Glow {
    let l = lights[b.id];
    if (l[3].x > 1.5) {
        let across = vec2f(-l[2].y, l[2].x);
        let left = past(l[4], b.at) * (1.0 - walled(l[3].z, (dot(b.at, across) - l[2].z) / l[2].w, b.at, l[2].xy, vec3f(0), l[5].z, sin(l[5].z)));
        return Glow(vec4f(0, 0, 0, 1.0 - left.x), vec4f(0), vec4f(0), vec4f(0, 0, 1.0 - left.y, 0));
    }
    let away = b.at - l[0].xy;
    let distance = length(away);
    let d = min(distance / l[0].z, 1.0);
    let dh = length(away - vec2f(0, l[4].w)) / l[0].z; // 离看得见的那盏灯多远
    if (d >= 1.0 && dh >= 1.0) { discard; }
    let window = (1.0 - d * d) * (1.0 - d * d);
    var cone = 1.0;
    if (l[3].x > 0.5) { cone = smoothstep(l[2].z, l[2].w, dot(select(l[2].xy, away / max(distance, 1e-4), distance > 0.5), l[2].xy)); }
    let back = l[5].xy - b.at; // 灯戳进墙里时，墙影从墙外算
    let gap = length(back);
    let spread = min(l[3].w / max(gap, 1e-3), 1.0);
    let seen = select(1.0 - walled(l[3].z, fract(atan2(-back.y, -back.x) / 6.283185307), b.at, back / max(gap, 1e-3), vec3f(l[5].xy, 1), asin(spread), spread), 1.0, gap <= l[3].w);
    var open = l[1].rgb * window / (1.0 + l[1].w * 4.0 * d * d) * cone;
    ${own ? `var s: Surface;
    s.uv = away / l[0].z;
    s.color = l[1];
    s.seed = d;
    s.frame = atan2(away.y, away.x);
    s.tile = cone;
    s.worldXY = open.rg / max(window, 1e-6);
    s.layer = open.b / max(window, 1e-6);
    ${own.run}
    open = max(s.color.rgb, vec3f(0)) * window;` : ''}
    open *= l[4].z;
    let arriving = open * seen;
    let amount = dot(arriving, vec3f(0.2126, 0.7152, 0.0722));
    let fade = max(1.0 - dh, 0.0) * max(1.0 - dh, 0.0);
    let air = select(select(exp(-dh * dh * 30.0) * 0.32 + fade * fade * fade * 0.05, cone * fade * 0.14, l[3].x > 0.5), 0.0, dh >= 1.0);
    return Glow(vec4f(arriving, 0), vec4f(normalize(vec3f(-away, l[0].w)) * amount, amount), vec4f(l[1].rgb * air * l[3].y * seen, 0),
        vec4f(amount * past(l[4], b.at), 0, dot(open, vec3f(0.2126, 0.7152, 0.0722))));
}
`;

/** 整屏的几遍：泛光往下缩、往上叠，最后调色。 */
export const finish = `
struct Look {
    tint: vec4f,     // 曝光后的色彩平衡 rgb、泛光强度
    grade: vec4f,    // 饱和度 对比度 暗角 色调映射
    haze: vec4f,     // 雾的颜色 rgb、雾的浓度
    vignette: vec4f, // 暗角颜色 rgb、宽高比
    sun: vec4f,      // 阳光散在空气里的颜色
    bloom: vec4f,    // 阈值 过渡 0 0
}
@group(0) @binding(0) var<uniform> look: Look;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var halo: texture_2d<f32>;
@group(0) @binding(3) var light: texture_2d<f32>;
@group(0) @binding(4) var glow: texture_2d<f32>;
@group(0) @binding(5) var even: sampler;

struct Screen { @builtin(position) position: vec4f, @location(0) uv: vec2f }
@vertex fn vertex(@builtin(vertex_index) index: u32) -> Screen {
    let p = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return Screen(vec4f(p * 2.0 - 1.0, 0, 1), vec2f(p.x, 1.0 - p.y));
}
fn blur(uv: vec2f, spread: f32) -> vec3f {
    let t = spread / vec2f(textureDimensions(source));
    var c = textureSampleLevel(source, even, uv, 0.0).rgb * 4.0;
    for (var y = -1; y <= 1; y++) {
        for (var x = -1; x <= 1; x++) {
            if (x == 0 && y == 0) { continue; }
            c += textureSampleLevel(source, even, uv + vec2f(f32(x), f32(y)) * t, 0.0).rgb * select(1.0, 2.0, x == 0 || y == 0);
        }
    }
    return c / 16.0;
}
@fragment fn prefilter(v: Screen) -> @location(0) vec4f {
    let c = min(blur(v.uv, 1.0) + textureSampleLevel(halo, even, v.uv, 0.0).rgb, vec3f(64));
    let top = max(c.r, max(c.g, c.b));
    var soft = clamp(top - look.bloom.x, 0.0, 2.0 * look.bloom.y);
    soft = soft * soft / (4.0 * look.bloom.y + 1e-4);
    return vec4f(c * max(soft, top - look.bloom.x - look.bloom.y) / max(top, 1e-4), 1);
}
@fragment fn down(v: Screen) -> @location(0) vec4f { return vec4f(blur(v.uv, 1.5), 1); }
@fragment fn up(v: Screen) -> @location(0) vec4f { return vec4f(blur(v.uv, 1.0), 1); }

@fragment fn develop(v: Screen) -> @location(0) vec4f {
    let scene = textureSampleLevel(source, even, v.uv, 0.0);
    let lit = textureSampleLevel(light, even, v.uv, 0.0);
    var c = scene.rgb + textureSampleLevel(halo, even, v.uv, 0.0).rgb + lit.rgb * look.haze.rgb * look.haze.w +
        look.sun.rgb * (1.0 - clamp(lit.a, 0.0, 1.0)) + textureSampleLevel(glow, even, v.uv, 0.0).rgb * look.tint.w;
    c *= look.tint.rgb;
    if (look.grade.w > 0.5) {
        let x = pow(max(c, vec3f(0)), vec3f(2.2)) * 1.25;
        c = pow(clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0), vec3f(1)), vec3f(1.0 / 2.2));
    } else {
        let peak = max(c.r, max(c.g, c.b));
        if (peak > 1.0) { c = mix(c / peak, vec3f(1), (1.0 - 1.0 / peak) * 0.6); }
    }
    c = (mix(vec3f(dot(c, vec3f(0.2126, 0.7152, 0.0722))), c, look.grade.x) - 0.5) * look.grade.y + 0.5;
    let q = (v.uv - 0.5) * vec2f(look.vignette.w, 1) * 2.0;
    let edge = smoothstep(0.55, 1.6, length(q) / max(sqrt(look.vignette.w * look.vignette.w + 1.0) * 0.72, 1e-3));
    c = mix(c, c * look.vignette.rgb, edge * look.grade.z);
    c += (fract(sin(dot(v.position.xy, vec2f(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
    return vec4f(min(clamp(c, vec3f(0), vec3f(1)), vec3f(max(scene.a, 0.0))), scene.a);
}
`;
