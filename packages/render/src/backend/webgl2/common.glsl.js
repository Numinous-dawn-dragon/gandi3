import {PAGE_SHIFT, PAGE_ROWS} from '../../core/Table';

/** 表放在纹理里，一页正好占一行。 */
export const common = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp usampler2D;
precision highp sampler2DArray;
uniform sampler2D sprites;
uniform usampler2D links;
uniform sampler2D images;
ivec2 cell (uint row, int width, int column) {
    return ivec2(int(row & ${PAGE_ROWS - 1}u) * width + column, int(row >> ${PAGE_SHIFT}u));
}
vec4 sprite (uint id, int column) { return texelFetch(sprites, cell(id, 5, column), 0); }
vec4 image (uint id, int column) { return texelFetch(images, cell(id, 3, column), 0); }
uvec4 link (uint id) { return texelFetch(links, cell(id, 1, 0), 0); }
`;

export const project = `
uniform vec4 linear;
uniform vec2 offset;
uniform vec4 pinned;
uniform vec4 depths[64]; // 每个跟随层两格：线性部分，平移
/** 这个角色用的矩阵。 */
void lensOf (uint flags, out vec4 m, out vec2 o) {
    int depth = int((flags >> 8) & 31u);
    m = linear;
    o = offset;
    if ((flags & 8u) != 0u) { m = vec4(pinned.x, 0, 0, pinned.y); o = pinned.zw; }
    else if (depth != 0) { m = depths[depth * 2]; o = depths[depth * 2 + 1].xy; }
}
vec4 project (vec2 at, uint flags) {
    vec4 m;
    vec2 o;
    lensOf(flags, m, o);
    return vec4(m.xy * at.x + m.zw * at.y + o, 0, 1);
}`;
