import type * as Monaco from 'monaco-editor';
import {t} from '@/i18n';

interface Hint {
    name: string;
    type: string;
    help: string;
    insert?: string;
}

const hint = (name: string, type: string, help: string, insert?: string): Hint => ({name, type, help, insert});

const fields = (material: boolean, overlay: boolean, map: boolean, vertex: boolean): Hint[] => {
    if (material) return [
        hint('roughness', 'float', t('粗糙度。越小，高光越集中。')),
        hint('specular', 'float', t('高光强度，0 表示关闭。')),
        hint('metallic', 'float', t('金属度，范围 0 到 1。')),
        hint('lightMask', 'float', t('受光量，0 保持原色，1 完全受光。')),
        hint('normal', 'vec3', t('单位法线。X 向右，Y 向上，Z 朝向观察者。')),
        hint('emission', 'vec3', t('自发光 RGB，关闭光照后仍可见。'))
    ];
    const items = [
        hint('uv', 'vec2', t('原图坐标，左上角为 (0, 0)。')),
        hint('screenUV', 'vec2', t('当前输出表面的坐标，左上角为 (0, 0)。')),
        hint('pixelSize', 'vec2', t('原图中一个像素对应的 UV 步长。')),
        hint('objectID', 'float', t('当前绘制对象编号。角色与地图可用，其他目标为 0。')),
        hint('layer', 'float', t('当前绘制顺序，由远到近从 1 开始。非世界对象为 0。')),
        hint('time', 'float', t('从添加效果开始经过的秒数。')),
        hint('delta', 'float', t('当前更新步长，单位为秒。')),
        hint('place', 'vec3', t('倾斜画面。像素在世界里的 X、Y 和离地高度。')),
        hint('normal', 'vec3', t('倾斜画面。表面在世界里的朝向。')),
        hint('cover', 'float', t('倾斜画面。挡住镜头目标的程度，0 到 1。'))
    ];
    if (!vertex) items.unshift(hint('color', 'vec4', t('输入颜色与透明度，RGB 未预乘 alpha。')));
    if (overlay) items.unshift(
        hint('occlusion', 'float', t('当前像素的前景遮挡程度。0 未遮挡，1 完全遮挡。')),
        hint('frontID', 'float', t('最前方非透明像素的绘制编号。无遮挡时为 0。')),
        hint('frontLayer', 'float', t('最前方非透明像素的绘制顺序。无遮挡时为 0。'))
    );
    if (map) items.push(
        hint('mapXY', 'vec2', t('仅瓦片地图。连续地图坐标，向右、向下为正。')),
        hint('worldXY', 'vec2', t('仅瓦片地图。摄像机投影前的世界坐标，向右、向上为正。')),
        hint('cell', 'vec2', t('仅瓦片地图。原始列、行，支持负坐标。')),
        hint('corner', 'vec2', t('仅瓦片地图。未翻转的格内位置，右下角为 (1, 1)。')),
        hint('seed', 'float', t('仅瓦片地图。由列行决定的稳定随机数。')),
        hint('tile', 'float', t('仅瓦片地图。原始瓦片号，从 1 开始。')),
        hint('frame', 'float', t('仅瓦片地图。当前动画帧，从 0 开始。'))
    );
    return items;
};

// 仅替换光标之前正在输入的词。保留同一行其余文本，避免重复生成已有的入口或参数。
const declarations = (code: string): Hint[] => {
    const used = (name: string) => new RegExp('\\b' + name + '\\s*\\(').test(code);
    const items = [];
    if (!used('shade')) items.push(hint('shade', 'vec4', t('改变像素颜色，返回未预乘的 RGBA。'),
        'vec4 shade(Surface s) {\n\treturn ${1:s.color};\n}\n'));
    if (!used('material')) items.push(hint('material', 'Material', t('控制角色或地图的受光和自发光。'),
        'Material material(Surface s, Material m) {\n\tm.roughness = ${1:0.32};\n\tm.specular = ${2:0.65};\n\treturn m;\n}\n'));
    if (!used('overlay') && !used('deform')) {
        items.push(hint('overlay', 'vec4', t('在前景上方绘制角色的叠加颜色，自行计算透明度。'),
            'vec4 overlay(Surface s) {\n\treturn vec4(${1:s.color.rgb}, ${2:s.color.a * s.occlusion});\n}\n'));
        items.push(hint('deform', 'vec2', t('返回瓦片顶点的位移，碰撞仍按原格计算。'),
            'vec2 deform(Surface s) {\n\treturn ${1:vec2(0.0)};\n}\n'));
    }
    const params = Array.from(code.matchAll(/\buniform\s+(\w+)\s+p_(\w+)/g));
    if (params.length < 16) {
        let key = 'amount';
        for (let i = 2; params.some(p => p[2] === key); i++) key = 'amount' + i;
        items.push(hint('uniform', 'float', t('声明可用积木调节的参数。按 Tab 依次填写名称和初值。'),
            'uniform float p_${1:' + key + '}; // @$1 ${2:1}\n'));
    }
    return items;
};

const functions = (code: string, input: string, overlay: boolean): Hint[] => {
    const items = [
        hint('sampleSource', 'vec4', t('按原图 UV 采样，越界返回透明色。'),
            'sampleSource(${1:' + input + '.uv})'),
        hint('samplePrevious', 'vec4', t('采样前面几层处理完的画面，用于世界和最终画面。'),
            'samplePrevious(${1:' + input + '.uv})'),
        hint('sampleBehind', 'vec4', t('读取已绘制的背景。偏移单位为屏幕像素，每轴最多 32。'),
            'sampleBehind(${1:vec2(0.0)})'),
        hint('placeAt', 'vec3', t('倾斜画面。画面上一点在世界里的位置。'), 'placeAt(${1:' + input + '.uv})'),
        hint('depthAt', 'float', t('倾斜画面。画面上一点离镜头多远。'), 'depthAt(${1:' + input + '.uv})'),
        hint('focusDepth', 'float', t('倾斜画面。镜头对焦的距离。'), 'focusDepth()'),
        hint('screenOf', 'vec3', t('倾斜画面。世界里一点在画面的位置和距离。'), 'screenOf(${1:' + input + '.place})'),
        hint('sunAt', 'float', t('倾斜画面。太阳照得到是 1，影子里是 0。'), 'sunAt(${1:' + input + '.place})'),
        hint('sampleMirror', 'vec4', t('倾斜画面。从这一点看到的倒影。'), 'sampleMirror(${1:' + input + '.place})')
    ];
    if (overlay) items.unshift(
        hint('sampleOcclusion', 'float', t('按造型 UV 读取前景遮挡程度，可超出造型，舞台外为 0。'),
            'sampleOcclusion(${1:' + input + '.uv})'),
        hint('sampleObject', 'float', t('按造型 UV 读取最前方的绘制编号。舞台外或无遮挡时为 0。'),
            'sampleObject(${1:' + input + '.uv})'),
        hint('sampleLayer', 'float', t('按造型 UV 读取最前方的绘制顺序。舞台外或无遮挡时为 0。'),
            'sampleLayer(${1:' + input + '.uv})')
    );
    const texture = /\buniform\s+sampler2D\s+(p_\w+)/.exec(code)?.[1];
    if (texture) items.push(
        hint('texture', 'vec4', t('按 UV 采样已声明的图片参数。'),
            'texture(${1:' + texture + '}, ${2:' + input + '.uv})'),
        hint('textureSize', 'ivec2', t('读取图片参数的像素宽高。'), 'textureSize(${1:' + texture + '}, 0)')
    );
    return items;
};

export const shaderHints = (source: string, offset: number): Hint[] => {
    let comment = false;
    const code = source.replace(/\/\*[\s\S]*?(?:\*\/|$)|\/\/[^\n]*/g, (part: string, at: number) => {
        if (at < offset && (offset < at + part.length || (offset === at + part.length && !part.endsWith('*/')))) {
            comment = true;
        }
        return part.replace(/[^\n]/g, ' ');
    });
    if (comment) return [];
    const before = code.slice(0, offset);
    const start = before.slice(before.lastIndexOf('\n') + 1);
    let depth = 0;
    let open = -1;
    for (let i = 0; i < before.length; i++) {
        if (before[i] === '{' && depth++ === 0) open = i;
        else if (before[i] === '}') depth = Math.max(0, depth - 1);
    }
    if (!depth) {
        const typed = start.trim();
        if (!typed) return declarations(code);
        if (!/^(?:vec[24]|Material)$/.test(typed)) return [];
        return declarations(code).filter(d => d.type === typed && d.name !== 'uniform')
            .map(d => ({...d, insert: d.insert?.slice(typed.length + 1)}));
    }
    const entry = /\b(shade|overlay|deform|material)\s*\(\s*Surface\s+(\w+)(?:\s*,\s*Material\s+(\w+))?\s*\)\s*$/
        .exec(before.slice(0, open));
    if (!entry) return [];
    const [, name, input, material] = entry;
    const member = /(\w+)\s*\.\s*$/.exec(start);
    if (member) {
        if (member[1] !== input && member[1] !== material) return [];
        return fields(member[1] === material, name === 'overlay', !/\boverlay\s*\(/.test(code), name === 'deform');
    }
    return name === 'deform' ? [] : functions(code, input, name === 'overlay');
};

export const registerShaderApi = (monaco: typeof Monaco) => {
    const {CompletionItemKind: kind, CompletionItemInsertTextRule: rule} = monaco.languages;
    const selector = {scheme: 'gandi-file', language: 'glsl', pattern: '**/*.glsl'};
    monaco.languages.registerCompletionItemProvider(selector, {
        triggerCharacters: ['.'],
        provideCompletionItems(model, position) {
            if (model.getValueLength() > 8192) return;
            const word = model.getWordUntilPosition(position);
            const range = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, position.column);
            const items = shaderHints(model.getValue(), model.getOffsetAt(range.getStartPosition()));
            return {suggestions: items.map((item, index) => ({
                label: {label: item.name, description: item.help},
                detail: item.type + ' ' + item.name,
                documentation: item.help,
                sortText: String(index).padStart(2, '0'),
                kind: item.insert ? kind.Function : kind.Field,
                insertText: item.insert ?? item.name,
                insertTextRules: rule.InsertAsSnippet,
                range
            }))};
        }
    });
};
