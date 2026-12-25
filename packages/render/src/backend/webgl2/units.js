/** 每个采样器固定用哪个纹理单元，所有程序共用一套。 */
export const UNITS = {
    sprites: 0, links: 1, images: 2, atlas: 3, masks: 4,
    surfaces: 5, lightMap: 6, towardMap: 7, lights: 8, shadows: 9, source: 10, haloMap: 11, glowMap: 12,
    casts: 13, apartMap: 14, behindMap: 15,
    // 这两个只在前景那一遍用，借用收尾那几遍的单元
    foreMap: 10, rankMap: 11,
    // 斜着看的画面不用上面那几张灯图，单元拿来放自己的
    lampTable: 8, cellTable: 9, sunMap: 13, lampMap: 14, mirrorMap: 10, sceneMap: 10, softMap: 11, deepMap: 12
};
