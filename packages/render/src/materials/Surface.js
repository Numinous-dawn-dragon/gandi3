// 片元接口的颜色是直通 alpha。只在进入、离开整组运算时与舞台的预乘 alpha 互转。
// 直接读造型和瓦片使用同一份 UV（左上原点），读屏幕快照时才翻转 Y。
const materialLight = require('./MaterialLight');
const vertex = [
    'attribute vec2 a_position;',
    'varying vec2 gdmUV;',
    'void main() {',
    '    gl_Position = vec4(a_position * 2., 0., 1.);',
    '    gdmUV = vec2(.5 + a_position.x, .5 - a_position.y);',
    '}'
].join('\n');

const panelVertex = [
    'attribute vec2 a_position;',
    'uniform mat3 gdmPanel;',
    'varying vec2 gdmUV;',
    'void main() {',
    '    gdmUV = a_position + .5;',
    '    vec2 p = (gdmPanel * vec3(gdmUV, 1.)).xy;',
    '    gl_Position = vec4(p * vec2(2., -2.) + vec2(-1., 1.), 0., 1.);',
    '}'
].join('\n');

const struct = (tile, hasOverlay, scene, front) =>
    (scene ? 'precision highp float; uniform highp vec2 gdmSelf;\n' : '') +
    'struct Surface { vec4 color; vec2 uv; vec2 screenUV; vec2 pixelSize; float time; float delta;' +
    (scene ? ' highp float objectID; highp float layer;' : '') +
    (hasOverlay ? ' float occlusion;' : '') +
    (front ? ' highp float frontID; highp float frontLayer;' : '') +
    (tile ? ' vec2 mapXY; vec2 worldXY; vec2 cell; float seed; float tile; float frame; vec2 corner;' : '') + ' };';

// 程序只随选择方式变化，格子、类型、标签掩码和作者参数都是 uniform。按实例在顶点里判一次，
// 片元与顶点共用同一个选中结果，避免按材质把相邻瓦片拆成成百上千次绘制。
const tileVaryings = qualifier => [
    qualifier + ' highp vec4 gdmPoint;',       // mapXY、worldXY
    qualifier + ' highp vec4 gdmCoords;',      // 翻转后的 uv、未翻转的 corner
    'flat ' + qualifier + ' highp vec4 gdmRect;',
    'flat ' + qualifier + ' highp vec4 gdmCell;', // col、row、seed、tile
    'flat ' + qualifier + ' highp vec3 gdmFrame;', // frame、pixelSize
    'flat ' + qualifier + ' highp uint gdmHits;'
].join('\n');

const define = (header, source, i, vertex, read) => {
    const ns = 'gdm' + i + '_';
    header.push('#line 10000 0', 'uniform vec2 ' + ns + 'clock;');
    let raw = vertex ? source.deform : source.code;
    for (const p of source.params) {
        if (p.type === 'sampler2D') {
            if (vertex) continue;
            header.push('uniform vec2 ' + ns + 'gdmSize_' + p.key + ';');
        }
        header.push('uniform ' + p.type + ' ' + ns + 'p_' + p.key + ';');
    }
    // 作品统一写 texture / textureSize。兼容精灵的 GLSL ES 1.00 和瓦片的 3.00。
    if (!vertex) {
        raw = raw.replace(/\btextureSize\s*\(\s*p_(\w+)\s*,\s*0\s*\)/g, (call, key) =>
            'ivec2(' + ns + 'gdmSize_' + key + ')' + call.replace(/[^\n]/g, ''))
            .replace(/\btexture\b/g, read);
    }
    const functions = new Set();
    for (const m of raw.matchAll(/\b(?:void|float|bool|int|[bi]?vec[234]|mat[234]|Material)\s+(\w+)\s*\(/g)) {
        functions.add(m[1]);
    }
    const code = raw.replace(/\b[a-zA-Z_]\w*\b/g, key =>
        (functions.has(key) || key.startsWith('p_')) ? ns + key : key);
    header.push('#line 1 ' + (i + 1), code);
    return ns;
};

const surface = (stack, mode) => {
    const tile = mode === 'tile';
    const material = stack.some(m => m.source.material);
    const hasOverlay = stack.some(m => m.source.overlay);
    const front = stack.some(m => m.source.frontQuery);
    const scene = front || stack.some(m => m.source.sceneQuery);
    const overlay = mode === 'overlay';
    const read = tile ? 'texture' : 'texture2D';
    const behind = stack.some(m => m.source.behind);
    const sample = mode === 'trail' ? 'gdmTrailColor(p)' : mode === 'instance' ? 'instanceSkin(p)' : tile ?
        'texture(u_atlas, gdmRect.xy + clamp(p, gdmFrame.yz*.5, vec2(1.)-gdmFrame.yz*.5) * gdmRect.zw)' :
        mode === 'screen' ? 'texture2D(u_skin, vec2(p.x, 1.-p.y))' : 'texture2D(u_skin, p)';
    const header = [
        struct(tile, hasOverlay, scene, front),
        material ? materialLight : '',
        'uniform vec2 gdmPixel, gdmSize;',
        tile ? tileVaryings('in') : '',
        'vec4 gdmStraight(vec4 c) { return c.a > 0. ? vec4(c.rgb / c.a, c.a) : vec4(0.); }',
        'vec4 sampleSource(vec2 p) {',
        '    if (min(p.x,p.y) < 0. || max(p.x,p.y) > 1.) return vec4(0.);',
        '    return gdmStraight(' + sample + ');',
        '}'
    ];
    if (overlay) {
        // 用实际片元作原点，邻域偏移沿当前造型在屏幕中的两个轴投影，兼容镜像、旋转和相机。
        header.push(
            'uniform sampler2D gdmMask;',
            'uniform mat2 gdmAxes;',
            'vec2 gdmHere;',
            'bool gdmReading = false;',
            'float sampleOcclusion(vec2 p) {',
            '    if (!gdmReading) return 0.;',
            '    vec2 xy = gl_FragCoord.xy / gdmSize + gdmAxes * (p - gdmHere);',
            '    if (min(xy.x,xy.y) < 0. || max(xy.x,xy.y) >= 1.) return 0.;',
            '    return texture2D(gdmMask,xy).a;',
            '}'
        );
        if (front) header.push(
            'uniform highp sampler2D gdmLayers, gdmObjects;',
            'uniform vec2 gdmTableSize;',
            'float gdmDecode(vec3 c){return dot(floor(c*255.+.5),vec3(1.,256.,65536.));}',
            'float sampleLayer(vec2 p){',
            '    if (!gdmReading) return 0.;',
            '    vec2 xy = gl_FragCoord.xy / gdmSize + gdmAxes*(p-gdmHere);',
            '    if (min(xy.x,xy.y)<0. || max(xy.x,xy.y)>=1.) return 0.;',
            '    float n = gdmDecode(texture2D(gdmLayers,xy).rgb);',
            '    return n>gdmSelf.y ? n : 0.;',
            '}',
            'float gdmLookup(float n){',
            '    if (n<=0.) return 0.;',
            '    vec2 cell = vec2(mod(n,gdmTableSize.x),floor(n/gdmTableSize.x));',
            '    return gdmDecode(texture2D(gdmObjects,(cell+.5)/gdmTableSize).rgb);',
            '}',
            'float sampleObject(vec2 p){return gdmLookup(sampleLayer(p));}'
        );
    } else if (hasOverlay) {
        header.push('float sampleOcclusion(vec2 p) { return 0.; }');
        if (front) header.push('float sampleLayer(vec2 p){return 0.;}', 'float sampleObject(vec2 p){return 0.;}');
    }
    if (behind) {
        header.push(
            'uniform sampler2D gdmBehind;',
            'uniform vec4 gdmClip;',
            'vec4 sampleBehind(vec2 offset) {',
            '    vec2 p = (gl_FragCoord.xy - gdmClip.xy + clamp(offset,-32.,32.)*vec2(1.,-1.)) / gdmClip.zw;',
            '    return gdmStraight(' + read + '(gdmBehind, clamp(p, vec2(0.), vec2(1.))));',
            '}'
        );
    }
    const operations = [];
    if (material) operations.push(
        'gdmHasMat = false;',
        'gdmMat = Material(vec3(0.,0.,1.), vec3(0.), .5, 0., 1., 0.);'
    );
    stack.forEach(({source, selection}, i) => {
        const ns = define(header, source, i, false, read);
        if (tile && selection) operations.push('if ((gdmHits & (1u << ' + i + 'u)) != 0u) {');
        operations.push(
            's.time = ' + ns + 'clock.x;',
            's.delta = ' + ns + 'clock.y;',
            's.color = ' + ns + 'shade(s);'
        );
        if (source.material && !overlay) operations.push('gdmMat = ' + ns + 'material(s, gdmMat);', 'gdmHasMat = true;');
        if (tile && selection) operations.push('}');
    });
    if (overlay) {
        // 各层都读最终底色，不把前一层叠加的颜色混进下一层输入。按原顺序做预乘 alpha 合成。
        operations.push('gdmHere = uv;', 'gdmReading = true;', 's.occlusion = sampleOcclusion(uv);',
            'vec4 result = vec4(0.);', 'vec4 c;');
        if (front) operations.push('s.frontLayer = sampleLayer(uv);', 's.frontID = gdmLookup(s.frontLayer);');
        stack.forEach(({source}, i) => {
            if (!source.overlay) return;
            const ns = 'gdm' + i + '_';
            operations.push('s.time = ' + ns + 'clock.x;', 's.delta = ' + ns + 'clock.y;',
                'c = clamp(' + ns + 'overlay(s), 0., 1.);',
                'result = vec4(c.rgb*c.a,c.a) + result*(1.-c.a);');
        });
        operations.push('return result;');
    } else {
        operations.push('vec4 c = clamp(s.color,0.,1.);', 'return vec4(c.rgb*c.a, c.a);');
    }
    return header.concat([
        '#line 10000 0',
        'vec4 gdmRun(vec4 color, vec2 uv) {',
        '    Surface s = Surface(gdmStraight(color), uv, gl_FragCoord.xy / gdmSize, ' +
            (tile ? 'gdmFrame.yz' : 'gdmPixel') + ', 0., 0.' +
            (scene ? ', gdmSelf.x, gdmSelf.y' : '') + (hasOverlay ? ', 0.' : '') + (front ? ', 0., 0.' : '') +
            (tile ? ', gdmPoint.xy, gdmPoint.zw, gdmCell.xy, gdmCell.z, gdmCell.w, gdmFrame.x, gdmCoords.zw' : '') + ');',
        '    s.screenUV.y = 1.-s.screenUV.y;',
        ...operations,
        '}'
    ]).join('\n') + '\n';
};

const screen = (stack, mode) => [
    mode === 'panel' ? panelVertex : vertex,
    [
        '#ifdef GL_FRAGMENT_PRECISION_HIGH',
        'precision highp float;',
        '#else',
        'precision mediump float;',
        '#endif',
        'varying vec2 gdmUV;',
        'uniform sampler2D u_skin;',
        surface(stack, mode),
        'void main() {',
        '    vec4 color = texture2D(u_skin, ' + (mode === 'screen' ? 'vec2(gdmUV.x,1.-gdmUV.y)' : 'gdmUV') + ');',
        '    gl_FragColor = gdmRun(color, gdmUV);',
        '}'
    ].join('\n')
];

const sprite = (stack, vs, fs, instanced, overlay) => [
    vs,
    fs.replace('void main() {', () => surface(stack, overlay ? 'overlay' : instanced ? 'instance' : 'sprite') + 'void main() {')
        .replace('// GDM_SURFACE', 'gl_FragColor = gdmRun(gl_FragColor, texcoord0);')
];

const tile = (stack, vs, fs) => {
    const scene = stack.some(m => m.source.sceneQuery);
    const header = [struct(true, false, scene), tileVaryings('out'), 'uniform int gdmSlot;',
        'uniform usampler2D gdmTags;', 'uniform vec2 gdmCellSize;',
        'vec2 gdmModel(vec2 p) {',
        '    vec2 t = (p - u_rect.xy) / u_rect.zw;',
        '    return (u_modelMatrix * vec4(.5 - t.x, t.y - .5, 0., 1.)).xy;',
        '}'];
    const run = [
        'ivec2 cell = ivec2(u_chunk) + ivec2(a_cell.xy);',
        'gdmCoords = vec4(c, a_corner);',
        'gdmRect = vec4(vec2(region.xy)/u_atlasSize, size/u_atlasSize);',
        'gdmCell = vec4(vec2(cell), cellPhase(cell), float(tile));',
        'gdmFrame = vec3(float(frame), 1. / max(size, vec2(1.)));',
        'gdmHits = 0u;'
    ];
    if (stack.some(m => m.selection?.kind === 'tag')) {
        run.push('uint tags = texelFetch(gdmTags, ivec2(tile & 127, tile >> 7), 0).r;');
    }
    const moving = stack.some(m => m.source.deform);
    if (moving) {
        run.push('vec2 original = pos;', 'vec2 world = gdmModel(pos);',
            'vec4 projected = u_projectionMatrix * vec4(world, 0., 1.);',
            'Surface s = Surface(vec4(1.), c, projected.xy / projected.w * vec2(.5,-.5) + .5, gdmFrame.yz, 0., 0.,' +
            (scene ? ' gdmSelf.x, gdmSelf.y,' : '') +
            ' pos, world, vec2(cell), gdmCell.z, float(tile), float(frame), a_corner);');
    }
    stack.forEach(({source, selection}, i) => {
        const prefix = 'gdm' + i + '_';
        if (selection) {
            const key = prefix + 'pick';
            header.push('uniform ' + (selection.kind === 'tag' ? 'uint ' : 'ivec2 ') + key + ';');
            const condition = selection.kind === 'tag' ? '(tags & ' + key + ') != 0u' :
                (selection.kind === 'cell' ? 'cell' : 'ivec2(gdmSlot, tile)') + ' == ' + key;
            run.push('if (' + condition + ') {', 'gdmHits |= 1u << ' + i + 'u;');
        }
        if (source.deform) {
            define(header, source, i, true);
            run.push('s.time = ' + prefix + 'clock.x;', 's.delta = ' + prefix + 'clock.y;',
                'pos += ' + prefix + 'deform(s);');
        }
        if (selection) run.push('}');
    });
    if (moving) run.push('pos = original + clamp(pos-original, -2.*gdmCellSize, 2.*gdmCellSize);');
    run.push('gdmPoint = vec4(pos, gdmModel(pos));');
    return [
        vs.replace('void main() {', () => header.join('\n') + '\n#line 10000 0\nvoid main() {')
            .replace('// GDM_TILE_VERTEX', () => run.join('\n')),
        fs.replace('precision mediump float;', 'precision highp float;\nprecision highp int;')
            .replace('void main() {', () => surface(stack, 'tile') + 'void main() {')
            .replace('// GDM_TILE_FRAGMENT', 'colour = gdmRun(colour, gdmCoords.xy);')
    ];
};

const trail = stack => [
    [
        'attribute vec4 a_strip;',
        'uniform mat4 u_projectionMatrix;',
        'varying vec2 gdmUV;',
        'void main() {',
        '    gl_Position = u_projectionMatrix * vec4(a_strip.xy, 0., 1.);',
        '    gdmUV = a_strip.zw;',
        '}'
    ].join('\n'),
    [
        'precision mediump float;',
        'varying vec2 gdmUV;',
        'uniform vec3 gdmTint;',
        // x 沿斩击方向（尾部 0，最新横截面 1），y 从刀根到刀尖。
        'vec4 gdmTrailColor(vec2 uv) {',
        '    float edge = smoothstep(.0,.14,uv.y)*(1.-smoothstep(.96,1.,uv.y));',
        '    float core = smoothstep(.60,.92,uv.y)*.65;',
        '    float alpha = edge*uv.x*uv.x*(.28+.72*uv.y);',
        '    return vec4(mix(gdmTint,vec3(1.),core)*alpha,alpha);',
        '}',
        surface(stack, 'trail'),
        'void main() { gl_FragColor = gdmRun(gdmTrailColor(gdmUV), gdmUV); }'
    ].join('\n')
];

// 沿用正常片元程序的采样、变形、透明度和 discard。只把最终有覆盖的片元改写成精确层序，
// 不经颜色混合。实例绘制时复用本遍空闲的深度槽，不按角色拆批。
const rank = ([vs, fs], instanced, isTile) => {
    if (instanced) {
        vs = vs.replace('void main() {', 'varying highp float gdmRank;\nvoid main() {')
            .replace('gl_Position.z = a_instanceDepth * gl_Position.w;', 'gdmRank = a_instanceDepth;');
    }
    const output = isTile ? 'fragColor' : 'gl_FragColor';
    const prefix = instanced ? 'varying highp float gdmRank;' : 'uniform highp vec2 gdmOrder;';
    fs = fs.replace('void main() {', prefix + '\nvoid main() {')
        .replace(/}\s*$/, '    if (' + output + '.a <= 0.) discard;\n' +
            '    highp float r = ' + (instanced ? 'floor(gdmRank+.5)' : 'gdmOrder.y') + ';\n' +
            '    ' + output + ' = vec4(mod(r,256.),mod(floor(r/256.),256.),floor(r/65536.),255.) / 255.;\n}\n');
    return [vs, fs];
};

module.exports = {screen, sprite, tile, trail, rank};
