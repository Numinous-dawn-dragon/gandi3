// 接在光照图、投影阴影和灯组过滤之后。法线决定朝向，粗糙度控制高光的宽度与峰值。
// 这里的 local 是现有管线累积的局部灯，focus 表示主方向置信度，不再逐像素循环所有灯。
module.exports = `
#define GDM_MATERIAL
struct Material {
    vec3 normal;
    vec3 emission;
    float roughness;
    float specular;
    float lightMask;
    float metallic;
};
Material gdmMat;
bool gdmHasMat;

vec3 gdmNormal(vec3 n) {
    float len = length(n);
    return len > .0001 ? n / len : vec3(0., 0., 1.);
}
vec3 gdmGlow(float alpha) {
    return clamp(gdmMat.emission, 0., 16.) * alpha;
}
vec3 gdmDirect(vec4 base, vec3 n, vec3 l, float focus, bool upright) {
    float angle = dot(n, l);
    float diffuse = upright ? clamp((angle + .45) / 1.45, 0., 1.) * 1.25 :
        min(max(angle, 0.) / max(l.z, .3), 2.2);
    float metal = clamp(gdmMat.metallic, 0., 1.);
    float gloss = 1. - clamp(gdmMat.roughness, 0., 1.);
    float spec = clamp(gdmMat.specular, 0., 1.);
    vec3 reflectance = mix(vec3(base.a), base.rgb, metal);
    // 同一半角下，越粗糙的表面光斑越宽、峰值越低。背光面不产生镜面反射。
    float sheen = 0.;
    if (spec > 0. && angle > 0. && focus > 0.) {
        vec3 h = gdmNormal(l + vec3(0., 0., 1.));
        sheen = pow(clamp(dot(n, h), 0., 1.), 4. + 124. * gloss * gloss) *
            (.12 + .88 * gloss * gloss) * spec * focus * smoothstep(0., .1, angle);
    }
    return base.rgb * mix(1., diffuse, focus) * (1. - .9 * metal) + reflectance * sheen;
}
vec3 gdmIlluminate(vec4 base, vec3 n, vec3 ambient, vec3 local, vec3 l, float focus,
    vec3 sun, vec3 sunDir, bool upright, float receive, float emission) {
    vec3 lit = base.rgb * ambient;
    lit += local * gdmDirect(base, n, l, focus, upright);
    lit += sun * gdmDirect(base, n, sunDir, 1., upright);
    return mix(base.rgb, lit, receive * clamp(gdmMat.lightMask, 0., 1.)) + base.rgb * emission + gdmGlow(base.a);
}
`;
