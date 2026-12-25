const BLOOM_LEVELS = 5;

/** 天空和背景收到多少光：没有位置，只看环境光和太阳。 */
export const skyTint = lighting => {
    if (!lighting || !lighting.enabled) return [1, 1, 1];
    const {scene, sun} = lighting;
    return scene.ambient.map((c, k) => Math.min(1.5, c + scene.sky[k] + sun.color[k] * Math.max(0, sun.direction[2])));
};

/** 着色器里的 Mood：24 个数。 */
export const mood = ({scene, sun}, width, height) => new Float32Array([
    ...scene.ambient, 0, ...scene.sky, 0, ...sun.color, 0, ...sun.direction, sun.masked ? 1 : 0,
    scene.relief, scene.bevel, scene.specular, ['side', 'top', 'oblique'].indexOf(scene.view === 'side' || scene.view === 'oblique' ? scene.view : 'top'),
    width, height, 0, 0
]);

/** 着色器里的 Look：24 个数。 */
export const look = ({scene, sun}, aspect) => {
    const {exposure, warmth, haze} = scene;
    const shafts = sun.masked && scene.view === 'side' ? haze * 0.1 : 0;
    return new Float32Array([
        exposure * (1 + 0.12 * warmth), exposure * (1 + 0.02 * warmth), exposure * (1 - 0.14 * warmth),
        scene.bloom * 1.6 / BLOOM_LEVELS,
        scene.saturation, scene.contrast, scene.vignette, scene.tonemap === 'film' ? 1 : 0,
        ...scene.hazeTint, haze * 0.12, ...scene.vignetteTint, aspect, ...sun.color.map(c => c * shafts), 0,
        scene.bloomThreshold, scene.bloomKnee, 0, 0
    ]);
};
