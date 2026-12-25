// 内置运算也走作者可用的片元接口。参数默认值写在声明旁，菜单与运行时只解析同一遍。
const strength = 'uniform float p_strength; // @强度 1\n';
const tint = 'uniform vec3 p_color; // @颜色 #ffb646\n';
const effect = (zh, en, code, params = '') => ({
    zh, en, code: strength + params +
        'vec4 shade(Surface s) {\n    vec4 c = s.color;\n    ' + code + '\n    return mix(s.color, c, clamp(p_strength, 0.0, 1.0));\n}'
});
const library = Object.freeze({
    flash: effect('闪白', 'Flash', 'c.rgb = vec3(1.0);'),
    grayscale: effect('去色', 'Grayscale', 'c.rgb = vec3(dot(c.rgb, vec3(.2126,.7152,.0722)));'),
    tint: effect('着色', 'Tint', 'c.rgb = p_color;', tint),
    invert: effect('反色', 'Invert', 'c.rgb = 1.0 - c.rgb;'),
    sweep: effect('流光', 'Sweep', [
        'float x = s.uv.x + s.uv.y * .25 - (fract(s.time*p_speed)*1.8-.27);',
        'c.rgb += (1.0-smoothstep(0.0,max(.001,p_width),abs(x)))*p_color;'
    ].join('\n    '), tint + 'uniform float p_speed; // @速度 0.6\nuniform float p_width; // @宽度 0.15\n'),
    dissolve: effect('溶解', 'Dissolve', [
        'vec2 q = floor(s.uv * 84.0);',
        'float n = fract(sin(dot(q,vec2(12.9898,78.233)))*4375.545);',
        'float d = n - clamp(p_progress,0.0,1.0);',
        'if (d < 0.0) c.a = 0.0;',
        'else if (d < .04 && p_progress > 0.0) c.rgb = p_color;'
    ].join('\n    '), tint + 'uniform float p_progress; // @进度 0.4\n'),
    scan: effect('扫描线', 'Scanlines',
        'c.rgb *= mix(.68,1.0,step(.5,fract(s.uv.y/max(.00001,s.pixelSize.y)/max(1.0,p_width))));',
        'uniform float p_width; // @宽度 4\n'),
    wind: {
        zh: '风吹', en: 'Wind',
        code: strength + 'uniform float p_speed; // @速度 0.65\nuniform float p_offset; // @偏移 4\n' + [
            'vec2 deform(Surface s) {',
            '    float p = 6.2831853 * (s.time * p_speed + s.seed);',
            '    float wave = .8 * sin(p) + .2 * sin(p * 2.0);',
            '    return vec2(wave * p_offset * clamp(p_strength,0.,1.) * (1. - s.corner.y), 0.);',
            '}'
        ].join('\n')
    },
    outline: effect('内描边', 'Inner outline', [
        'vec2 d = s.pixelSize * p_width;',
        'float a = min(sampleSource(s.uv + vec2(d.x,0.)).a, sampleSource(s.uv - vec2(d.x,0.)).a);',
        'a = min(a, min(sampleSource(s.uv + vec2(0.,d.y)).a, sampleSource(s.uv - vec2(0.,d.y)).a));',
        'c.rgb = mix(p_color,c.rgb,a);'
    ].join('\n    '), tint + 'uniform float p_width; // @宽度 2\n'),
    pixel: effect('像素化', 'Pixelate', [
        'vec2 size = clamp(s.pixelSize * max(1.0,p_size), vec2(.00001),vec2(1.0));',
        'c = sampleSource(min((floor(s.uv / size) + .5)*size,vec2(1.0)));'
    ].join('\n    '), 'uniform float p_size; // @大小 6\n'),
    glass: effect('毛玻璃', 'Frosted glass', [
        'vec2 d = vec2(clamp(p_radius,0.,32.),0.);',
        'vec3 a = sampleBehind(vec2(0.)).rgb * 4.0;',
        'a += sampleBehind(d.xy).rgb + sampleBehind(-d.xy).rgb + sampleBehind(d.yx).rgb + sampleBehind(-d.yx).rgb;',
        'a += sampleBehind(d.xx).rgb + sampleBehind(-d.xx).rgb + sampleBehind(vec2(-d.x,d.x)).rgb + sampleBehind(vec2(d.x,-d.x)).rgb;',
        'c.rgb = a / 12.0;'
    ].join('\n    '), 'uniform float p_radius; // @半径 3\n'),
    wave: effect('折射', 'Refraction', [
        'vec2 p = s.uv * 30.0;',
        'c.rgb = sampleBehind(vec2(sin(p.y + s.time * 4.0),cos(p.x+s.time*3.0))*p_offset).rgb;'
    ].join('\n    '), 'uniform float p_offset; // @偏移 5\n')
});

const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
const aliases = {strength: '强度', color: '颜色', speed: '速度', width: '宽度', progress: '进度', size: '大小', radius: '半径', offset: '偏移'};
const number = value => {
    const x = Number(value);
    if (!Number.isFinite(x) || Math.abs(x) > 1e20) throw Error('参数需要有限数值');
    return x;
};

const parseValue = (param, value) => {
    if (param.type === 'sampler2D') return String(value ?? '').trim();
    if (param.type === 'float') return number(value);
    if (param.type === 'bool') return !/^(?:0|false|否|关|off|)$/i.test(String(value).trim());
    let v = String(value).trim();
    const n = Number(param.type[3]);
    if (/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(v) && n >= 3) {
        v = v.slice(1);
        if (v.length < 5) v = v.split('').map(x => x + x).join('');
        return (v + 'ff').slice(0, n * 2).match(/../g).map(pair => parseInt(pair, 16) / 255);
    }
    const fields = v.replace(/^\[|\]$/g, '').split(/[\s,，]+/);
    if (fields.length !== n) throw Error('请填 ' + n + ' 个数字，用逗号分开');
    return fields.map(number);
};

// 片元和可选的地图顶点入口共用参数。先检查全部源码，避免另一个入口绕开定长循环等限制。
const parse = raw => {
    raw = String(raw || '');
    if (raw.length > 8192) throw Error('着色器超过 8192 个字符');
    const text = raw.replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, m => ' '.repeat(m.length));
    const problem = (index, message) => {
        throw Error('第 ' + raw.slice(0, index).split('\n').length + ' 行 ' + message);
    };
    const params = [];
    const code = text.replace(/\buniform\s+(float|vec[234]|bool|sampler2D)\s+p_([A-Za-z]\w*)\s*;/g, (line, type, key, start) => {
        if (params.length === 16) problem(start, '最多声明 16 个参数');
        if (type === 'sampler2D' && params.filter(p => p.type === type).length >= 8) problem(start, '最多声明 8 张纹理');
        const tail = raw.slice(start + line.length).split('\n')[0].match(/^\s*\/\/\s*@(\S+)(?:\s+(.+))?/);
        const label = tail?.[1] || (own(aliases, key) ? aliases[key] : key);
        if (params.some(p => [p.key, p.label].some(v => v === key || v === label))) problem(start, '参数名重复');
        const param = {key, label, type};
        const zero = type.startsWith('vec') ? Array(Number(type[3])).fill(0).join(',') : type === 'sampler2D' ? '' : 0;
        try {
            param.initial = parseValue(param, tail?.[2]?.trim() ?? (key === 'strength' && type === 'float' ? 1 : zero));
        } catch (e) {
            problem(start, e.message);
        }
        params.push(param);
        return line.replace(/[^\n]/g, ' ');
    });
    // 只允许直接读显式声明的作品纹理。保持列数和换行，让编译错误指回作者的源文件。
    const checked = code.replace(/\b(texture|textureSize)\b/g, (word, type, at) => {
        const match = /^\s*\(\s*p_(\w+)\s*,/.exec(code.slice(at + word.length));
        if (!match || !params.some(p => p.key === match[1] && p.type === 'sampler2D')) {
            problem(at, '请用 ' + type + ' 读取已声明的 sampler2D 参数');
        }
        if (type === 'textureSize' && !/^\s*0\s*\)/.test(code.slice(at + word.length + match[0].length))) {
            problem(at, '尺寸请写 textureSize(p_纹理名, 0)');
        }
        return ' '.repeat(word.length);
    });
    const bad = /[^\x20-\x7e\r\n\t]|[#\\]|\b(?:uniform|attribute|varying|in|out|inout|layout|buffer|shared|precision|struct|[iu]?sampler\w*|while|do|main|discard|gl_\w*|_?webgl_\w*|u_\w*|v_\w*|gdm\w*|texture\w*|texelFetch\w*)\b/.exec(checked);
    if (bad) problem(bad.index, '不支持 ' + bad[0]);
    const entry = /\bvec4\s+shade\s*\(\s*Surface\s+[a-zA-Z_]\w*\s*\)\s*\{/;
    const vertex = /\bvec2\s+deform\s*\(\s*Surface\s+[a-zA-Z_]\w*\s*\)\s*\{/.exec(code);
    const material = /\bMaterial\s+material\s*\(\s*Surface\s+[a-zA-Z_]\w*\s*,\s*Material\s+[a-zA-Z_]\w*\s*\)\s*\{/.exec(code);
    const overlay = /\bvec4\s+overlay\s*\(\s*Surface\s+[a-zA-Z_]\w*\s*\)\s*\{/.exec(code);
    const calls = Array.from(code.matchAll(/\boverlay\s*\(/g));
    // 旧作品可能已有 overlay(vec3,vec3) 混合辅助函数，只将 Surface 入口识别为前景合成。
    if (!overlay && calls.length && (/\boverlay\s*\(\s*Surface\b/.test(code) || (!entry.test(code) && !material && !vertex))) {
        problem(calls[0].index, '请写 vec4 overlay(Surface s) 函数');
    }
    if (overlay && calls.length > 1) problem(calls[1].index, '不能重复定义或递归调用 overlay');
    if (overlay && vertex) problem(overlay.index, '角色的 overlay 和地图的 deform 请分开写');
    const sceneQuery = /\.\s*(?:objectID|layer)\b/.test(code);
    const frontQuery = /\.\s*(?:frontID|frontLayer)\b|\bsample(?:Object|Layer)\s*\(/.exec(code);
    if (!overlay) {
        const sample = frontQuery || /\.\s*occlusion\b|\bsampleOcclusion\s*\(/.exec(code);
        if (sample) problem(sample.index, '前景遮挡数据只在 vec4 overlay(Surface s) 中可用');
    }
    const declarations = Array.from(code.matchAll(/\bmaterial\s*\(/g));
    if (!material && /\b(?:Material\s+material\s*\(|material\s*\(\s*Surface\b)/.test(code)) {
        problem(declarations[0].index, '请写 Material material(Surface s, Material m) 函数');
    }
    if (material && declarations.length > 1) problem(declarations[1].index, '不能重复定义或递归调用 material');
    if (!entry.test(code) && !vertex && !material && !overlay) {
        throw Error('请写 vec4 shade(Surface s)、Material material(Surface s, Material m)、vec4 overlay(Surface s) 或 vec2 deform(Surface s) 函数');
    }
    if ((code.match(/\bshade\b/g) || []).length !== Number(entry.test(code))) throw Error('不能重复定义或递归调用 shade');
    // 只放行常量上限且计数器不可写的循环，避免意外创建无限循环。
    for (const hit of code.matchAll(/\bfor\b/g)) {
        const loop = /^for\s*\(\s*int\s+([A-Za-z]\w*)\s*=\s*0\s*;\s*\1\s*<\s*(\d+)\s*;\s*(?:\+\+\s*\1|\1\s*\+\+)\s*\)\s*\{([^{}]*)\}/.exec(code.slice(hit.index));
        if (!loop || Number(loop[2]) > 64 || /\bfor\b/.test(loop[3]) ||
            new RegExp('(?:\\+\\+|--)[(\\s]*\\b' + loop[1] + '\\b|\\b' + loop[1] + '[)\\s]*(?:\\+\\+|--|[-+*/%&|^<>]*=(?!=))').test(loop[3])) {
            problem(hit.index, '循环请用 for (int i=0; i<8; i++) { ... }，最多 64 次，不嵌套，不修改计数器');
        }
    }
    // 允许简写 p_strength，其余类型不明的参数须显式声明。
    if (/\bp_strength\b/.test(code) && !params.some(p => p.key === 'strength')) {
        if (params.length >= 16) throw Error('最多声明 16 个参数');
        params.push({key: 'strength', type: 'float', label: '强度', initial: 1});
    }
    for (const m of code.matchAll(/\bp_(\w+)\b/g)) {
        if (!params.some(p => p.key === m[1])) problem(m.index, '未声明参数 ' + m[0]);
    }
    let fragment = code;
    let deform = '';
    const bodyEnd = (match, name) => {
        let end = match.index + match[0].length;
        let depth = 1;
        while (end < code.length && depth > 0) {
            if (code[end] === '{') depth++;
            if (code[end++] === '}') depth--;
        }
        if (depth !== 0) problem(match.index, '请完整定义一次 ' + name);
        return end;
    };
    if (material) {
        const end = bodyEnd(material, 'material');
        if (!/\breturn\s*[^;\s]/.test(code.slice(material.index + material[0].length, end))) {
            problem(material.index, 'material 需要返回材质，请写 return m;');
        }
    }
    if (overlay) {
        const end = bodyEnd(overlay, 'overlay');
        if (!/\breturn\s*[^;\s]/.test(code.slice(overlay.index + overlay[0].length, end))) {
            problem(overlay.index, 'overlay 需要返回 vec4 颜色');
        }
    }
    if (vertex) {
        const start = vertex.index;
        const end = bodyEnd(vertex, 'deform');
        if (code.match(/\bdeform\b/g).length !== 1) problem(start, '请完整定义一次 deform');
        deform = code.slice(0, start).replace(/[^\n]/g, ' ') + code.slice(start, end);
        if (/\b(?:sampleBehind|sampleSource|sampleOcclusion|texture|textureSize)\s*\(/.test(deform)) problem(start, '顶点变形不能取样纹理');
        fragment = code.slice(0, start) + code.slice(start, end).replace(/[^\n]/g, ' ') + code.slice(end);
    }
    if (!entry.test(fragment)) fragment += '\nvec4 shade(Surface s) { return s.color; }';
    return {code: fragment, material: !!material, overlay: !!overlay, sceneQuery, frontQuery: !!frontQuery, deform, params,
        behind: /\bsampleBehind\s*\(/.test(code), timed: /\.\s*(time|delta)\b/.test(code),
        // 斜着看的画面才有的数据，见渲染器的 backend/space.glsl
        deep: /\b(?:placeAt|depthAt|focusDepth|screenOf|sunAt|eyePlace|sunToward|sunTint)\s*\(/.test(code),
        covers: /\.\s*cover\b/.test(code), previous: /\bsamplePrevious\s*\(/.test(code), mirrors: /\bsampleMirror\s*\(/.test(code)};
};
const builtins = new Map();
// 同一文件的多个角色、热更新和逐帧共享调参复用解析结果，参数值留在实例和管理器里。
const parsedFiles = new WeakMap();
const load = (rt, input) => {
    const source = String(input ?? '').trim();
    const key = own(library, source) ? source : Object.keys(library).find(id => library[id].zh === source);
    if (key) {
        if (!builtins.has(key)) builtins.set(key, parse(library[key].code));
        return builtins.get(key);
    }
    if (/[;{\n]/.test(source)) return parse(source);
    const asset = rt.gandi?.findAssetByPath?.(source) || rt.gandi?.findAssetByPath?.(source + '.glsl');
    if (!asset || String(asset.dataFormat).toLowerCase() !== 'glsl') throw Error('找不到 GLSL 文件 ' + source);
    const file = rt.gandi.pathOf?.(asset) || source;
    const cached = parsedFiles.get(asset);
    if (cached?.input === asset.asset && cached?.parsed.file === file && cached?.parsed.assetId === asset.assetId) {
        return cached.parsed;
    }
    const parsed = parse(typeof asset.asset === 'string' ? asset.asset : asset.asset?.decodeText?.());
    Object.assign(parsed, {file, assetId: asset.assetId});
    parsedFiles.set(asset, {input: asset.asset, parsed});
    return parsed;
};

module.exports = {library, parse, load, parseValue, number};
