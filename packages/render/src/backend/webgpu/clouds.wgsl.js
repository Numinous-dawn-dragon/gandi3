/** 粒子。和 ../webgl2/clouds.glsl.js 逐行对应，改一边必须改另一边。接在 lighting.wgsl.js 后面一起编译。 */
export const clouds = `
struct Mote {
    @location(0) look0: vec4f, @location(1) look1: vec4f, @location(2) look2: vec4f, @location(3) look3: vec4f, @location(4) look4: vec4f,
    @location(5) box: vec4f, @location(6) pose: vec4f, @location(7) tint: vec4f, @location(8) join: vec4f,
}
struct Puff {
    @builtin(position) position: vec4f,
    @location(0) spot: vec2f,
    @location(1) world: vec2f,
    @location(2) color: vec4f,
    @location(3) @interpolate(flat) frame: vec4f, // 这一帧在哪一格，下一帧在哪一格
    @location(4) @interpolate(flat) kind: vec2f, // 是不是拖尾，往下一帧混多少
    @location(5) @interpolate(flat) look0: vec4f,
    @location(6) @interpolate(flat) look1: vec4f,
    @location(7) @interpolate(flat) look2: vec4f,
    @location(8) @interpolate(flat) look3: vec4f,
    @location(9) @interpolate(flat) look4: vec4f,
}
struct RichMote {
    @location(0) look0: vec4f, @location(1) look1: vec4f, @location(2) look2: vec4f, @location(3) look3: vec4f, @location(4) look4: vec4f,
    @location(5) box: vec4f, @location(6) pose: vec4f, @location(7) tint: vec4f, @location(8) join: vec4f,
    @location(9) custom: vec4f, @location(10) about: vec4f, @location(11) motion: vec4f,
}
struct RichPuff {
    @builtin(position) position: vec4f,
    @location(0) spot: vec2f,
    @location(1) world: vec2f,
    @location(2) color: vec4f,
    @location(3) @interpolate(flat) frame: vec4f,
    @location(5) @interpolate(flat) look0: vec4f,
    @location(6) @interpolate(flat) look1: vec4f,
    @location(7) @interpolate(flat) look2: vec4f,
    @location(8) @interpolate(flat) look3: vec4f,
    @location(9) @interpolate(flat) look4: vec4f,
    @location(10) @interpolate(flat) custom: vec4f,
    @location(11) @interpolate(flat) about: vec4f,
    @location(12) @interpolate(flat) motion: vec4f,
}
/** 每颗另带 12 个数，给作者写的外观用。 */
@vertex fn richCloudVertex(@builtin(vertex_index) index: u32, r: RichMote) -> RichPuff {
    let v = cloudVertex(index, Mote(r.look0, r.look1, r.look2, r.look3, r.look4, r.box, r.pose, r.tint, r.join));
    return RichPuff(v.position, v.spot, v.world, v.color, v.frame, v.look0, v.look1, v.look2, v.look3, v.look4, r.custom, r.about, r.motion);
}
/** 在限定的区域里是 1，外面是 0。 */
fn regionAt(world: vec2f, look2: vec4f, look3: vec4f, look4: vec4f) -> f32 {
    if (look2.z == 0.0) { return 1.0; }
    let at = world.x * look3.xy + world.y * look3.zw + look4.xy;
    if (look2.z < 0.0 || any(at < vec2f(0)) || any(at >= vec2f(1))) { return 0.0; }
    let image = images[u32(max(look2.z, 0.0))];
    let inner = image.rect.xy + clamp(at * image.rect.zw, vec2f(0.5), image.rect.zw - 0.5);
    let a = textureSampleLevel(masks, smooth_, inner / vec2f(textureDimensions(masks)), u32(image.info.x), 0.0).a;
    return step(max(look2.w, 1.0 / 255.0), a);
}
fn cellOf(f: f32, columns: f32) -> vec2f { return vec2f(f - columns * floor(f / columns), floor(f / columns)); }

@vertex fn cloudVertexMain(@builtin(vertex_index) index: u32, m: Mote) -> Puff { return cloudVertex(index, m); }
fn cloudVertex(index: u32, m: Mote) -> Puff {
    let q = vec2f(f32(index & 1u), f32(index >> 1u)) - 0.5;
    let c = cos(m.pose.x);
    let n = sin(m.pose.x);
    var p = q * m.box.zw * m.look1.z;
    if (m.pose.z > 0.5) {
        let t = q.y + 0.5;
        let x = q.x * 2.0 * mix(m.join.x, m.join.y, t) * m.look1.z;
        p = vec2f(x, q.y * m.box.w + x * mix(m.join.z, m.join.w, t));
    }
    let world = vec2f(p.x * c + p.y * n, p.y * c - p.x * n) + m.box.xy;
    let first = floor(m.pose.y + 1e-4);
    let frames = m.look1.x * m.look1.y;
    let next = first + 1.0 - frames * floor((first + 1.0) / frames);
    var color = m.tint;
    if (m.pose.z > 0.5) { color.a = mix(m.pose.w, m.tint.a, q.y + 0.5); }
    return Puff(project(world, links[u32(m.look0.x)].y), q * 2.0, world, color,
        vec4f(cellOf(first, m.look1.x), cellOf(next, m.look1.x)),
        vec2f(m.pose.z, (m.look0.w % 2.0) * clamp(m.pose.y - first, 0.0, 1.0)),
        m.look0, m.look1, m.look2, m.look3, m.look4);
}

fn picture(v: Puff, cell: vec2f) -> vec4f {
    let image = images[u32(v.look0.y)];
    let size = image.rect.zw / v.look1.xy;
    let at = vec2f(v.spot.x, select(-v.spot.y, v.spot.y, v.look0.w > 1.5)) * 0.5 + 0.5;
    let texel = image.rect.xy + cell * size + clamp(at * size, vec2f(0.5), size - 0.5);
    return textureSampleLevel(atlas, smooth_, texel / vec2f(textureDimensions(atlas)), u32(image.info.x), 0.0);
}
fn star(start: vec2f) -> f32 {
    let an = 0.628318531;
    let en = 1.308996939;
    let acs = vec2f(cos(an), sin(an));
    let ecs = vec2f(cos(en), sin(en));
    let turn = atan2(start.x, start.y);
    let bn = turn - 2.0 * an * floor(turn / (2.0 * an)) - an;
    var p = length(start) * vec2f(cos(bn), abs(sin(bn))) - acs;
    p += ecs * clamp(-dot(p, ecs), 0.0, acs.y / ecs.y);
    return length(p) * sign(p.x);
}
fn shapeAt(p: vec2f, shape: i32) -> f32 {
    let r = length(p);
    if (shape == 0) { return exp(-4.0 * r * r) * (1.0 - smoothstep(0.85, 1.0, r)); }
    if (shape == 1) { return 1.0 - smoothstep(0.94, 1.0, r); }
    if (shape == 3) { return (1.0 - smoothstep(0.3, 1.0, abs(p.x))) * (1.0 - abs(p.y)); }
    if (shape == 4) { return 1.0 - smoothstep(0.1, 0.22, abs(r - 0.78)); }
    if (shape == 5) { return 1.0 - smoothstep(-0.04, 0.04, star(p * 1.05)); }
    if (shape == 7) { return max(0.0, 1.0 - r * r) * max(0.0, 1.0 - r * r); }
    if (shape == 6) {
        let a = abs(p);
        let across = exp(-18.0 * a.x * a.x) * (1.0 - a.y) + exp(-18.0 * a.y * a.y) * (1.0 - a.x);
        return clamp(across, 0.0, 1.0) * (1.0 - smoothstep(0.9, 1.0, r)) + exp(-10.0 * r * r) * 0.6;
    }
    return 1.0;
}
fn paintCloud(v: Puff) -> vec4f {
    var texel = vec4f(1);
    var cover = 1.0;
    if (v.look0.y > 0.5) {
        texel = picture(v, v.frame.xy);
        if (v.kind.y > 0.001) { texel = mix(texel, picture(v, v.frame.zw), v.kind.y); }
    } else { cover = shapeAt(select(v.spot, vec2f(v.spot.x, 0), v.kind.x > 0.5), i32(v.look0.z)); }
    var alpha = clamp(texel.a * v.color.a * cover * v.look1.w, 0.0, 1.0);
    alpha *= regionAt(v.world, v.look2, v.look3, v.look4);
    if (alpha <= 0.0) { return vec4f(0); }
    return vec4f(texel.rgb / max(texel.a, 1e-5) * v.color.rgb * alpha, alpha);
}
@fragment fn cloudFragment(v: Puff) -> @location(0) vec4f { return paintCloud(v); }
@fragment fn litCloud(v: Puff) -> @location(0) vec4f {
    let c = shine(paintCloud(v), u32(v.look0.x), vec3f(0, 0, 1), v.position.xy,
        array<vec4f, 3>(vec4f(v.look2.y, 0, 0, 1), vec4f(0), vec4f(0)));
    return vec4f(c.rgb * v.look2.x, c.a);
}
`;
