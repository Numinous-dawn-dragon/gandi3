import {
    OPACITY, HUE, BRIGHTNESS, SATURATION, LIGHTNESS, FISHEYE, WHIRL, PIXELATE, MOSAIC
} from '../core/World';

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

/** 积木里的特效名 → 角色表里的哪一列，以及积木的数怎么换算成着色器要的数。 */
export const EFFECTS = {
    color: [HUE, x => x / 200 % 1],
    fisheye: [FISHEYE, x => Math.max(0, (x + 100) / 100)],
    whirl: [WHIRL, x => -x * Math.PI / 180],
    pixelate: [PIXELATE, x => Math.abs(x) / 10],
    mosaic: [MOSAIC, x => clamp(Math.round((Math.abs(x) + 10) / 10), 1, 512)],
    brightness: [BRIGHTNESS, x => clamp(x, -100, 100) / 100],
    ghost: [OPACITY, x => 1 - clamp(x, 0, 100) / 100],
    saturation: [SATURATION, x => 1 + clamp(x, -100, 100) / 100],
    lightness: [LIGHTNESS, x => clamp(x, -100, 100) / 100]
};
