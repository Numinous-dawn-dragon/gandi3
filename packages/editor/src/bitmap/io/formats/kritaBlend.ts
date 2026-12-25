import {Blend} from '../../model/blend';

/** Krita 的混合模式名字。KRA 里直接写，ORA 里写成 krita:名字。 */
export const TO_KRITA: Record<Blend, string> = {
    normal: 'normal', dissolve: 'dissolve', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken',
    lighten: 'lighten', add: 'add', dodge: 'dodge', burn: 'burn', hard: 'hard_light', soft: 'soft_light_svg',
    difference: 'diff', hue: 'hue', saturation: 'saturation', colour: 'color', luminosity: 'luminize',
    linearBurn: 'linear_burn', darker: 'darker color', lighter: 'lighter color', vivid: 'vivid_light', linear: 'linear light',
    pin: 'pin_light', hardMix: 'hard_mix_photoshop', exclusion: 'exclusion', subtract: 'subtract', divide: 'divide'
};

/** 同一种混合在 Krita 里有好几个写法；差得多的不在表里，读的时候按正常叠、记一笔。 */
export const FROM_KRITA = new Map<string, Blend>([
    ...Object.entries(TO_KRITA).map(([blend, op]): [string, Blend] => [op, blend as Blend]),
    ['linear_dodge', 'add'], ['plus', 'add'], ['soft_light', 'soft'], ['alphadarken', 'normal'], ['hard mix', 'hardMix'],
    ['dodge_hdr', 'dodge'], ['vivid_light_hdr', 'vivid'], ['difference_sai', 'difference'], ['luminosity_sai', 'add'],
    ['pass through', 'normal'],
    ...['hsv', 'hsl', 'hsi'].flatMap((model): [string, Blend][] => [
        [`hue_${model}`, 'hue'], [`saturation_${model}`, 'saturation'], [`color_${model}`, 'colour']
    ]),
    ['value', 'luminosity'], ['lightness', 'luminosity'], ['intensity', 'luminosity']
]);
