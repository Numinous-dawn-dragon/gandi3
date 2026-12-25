// 视觉编辑器和积木使用同一份 GLSL。这里仅定位独立 uniform 行上的可编辑初值，
// 不编译或重排用户代码。函数体可任意改写，编译与错误报告仍由着色器扩展负责。
const body = [
    'Material material(Surface s, Material m) {',
    '    m.roughness = p_roughness;',
    '    m.specular = p_specular;',
    '    m.metallic = p_metallic;',
    '    m.lightMask = p_lightMask;',
    '    m.emission = p_emission;',
    '    m.normal = normalize(p_normal + vec3(0.0, 0.0, 0.00001));',
    '    return m;',
    '}'
].join('\n');

const label = (s: string) => s.replace(/\s+/g, '');
export const newMaterial = (t: (key: string) => string): string => [
    'uniform float p_roughness; // @' + label(t('粗糙度')) + ' 0.32',
    'uniform float p_specular; // @' + label(t('高光')) + ' 0.65',
    'uniform float p_metallic; // @' + label(t('金属度')) + ' 0.2',
    'uniform float p_lightMask; // @' + label(t('受光量')) + ' 1',
    'uniform vec3 p_emission; // @' + label(t('自发光')) + ' #07111f',
    'uniform vec3 p_normal; // @' + label(t('法线')) + ' 0,0,1',
    '', body, ''
].join('\n');

export interface MaterialField {
    key: string;
    label: string;
    value: string;
    kind: 'number' | 'color' | 'switch' | 'vector';
    range: {startLineNumber: number; startColumn: number; endLineNumber: number; endColumn: number};
}

export interface MaterialPanel {
    fields: MaterialField[];
    sample: boolean;
    material: boolean;
    overlay: boolean;
}

const finite = (part: string) => part !== '' && Number.isFinite(Number(part)) && Math.abs(Number(part)) <= 1e20;
const entry = /\bMaterial\s+material\s*\(\s*Surface\s+[a-zA-Z_]\w*\s*,\s*Material\s+[a-zA-Z_]\w*\s*\)\s*\{/;
const line = /^(\s*uniform\s+(float|vec[234]|bool)\s+p_([A-Za-z]\w*)\s*;\s*\/\/\s*@(\S+)\s+)(\S(?:.*\S)?)\s*$/;
const kindOf = (type: string, value: string): MaterialField['kind'] | null => {
    if (type === 'float') return finite(value) ? 'number' : null;
    if (type === 'bool') return /^(?:0|1|true|false)$/i.test(value) ? 'switch' : null;
    if (type === 'vec3' && /^#[\da-f]{6}$/i.test(value)) return 'color';
    const parts = value.split(/[\s,，]+/);
    return parts.length === Number(type[3]) && parts.every(finite) ? 'vector' : null;
};

export const inspectMaterial = (source: string): MaterialPanel | null => {
    if (source.length > 8192 || !source.includes('Surface')) return null;
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, comment => comment.replace(/[^\n]/g, ' '));
    const material = entry.test(code);
    const overlay = /\bvec4\s+overlay\s*\(\s*Surface\s+[a-zA-Z_]\w*\s*\)\s*\{/.test(code);
    if (!material && !overlay && !/\b(?:vec4\s+shade|vec2\s+deform)\s*\(\s*Surface\s+[a-zA-Z_]\w*\s*\)\s*\{/.test(code)) return null;
    const lines = code.split('\n');
    const fields: MaterialField[] = [];
    source.split('\n').forEach((text, index) => {
        if (!/^\s*uniform\b/.test(lines[index])) return;
        const match = line.exec(text);
        if (!match) return;
        const [, prefix, type, key, label, value] = match;
        const kind = kindOf(type, value);
        if (!kind) return;
        const startColumn = prefix.length + 1;
        fields.push({key, label, value, kind, range: {
            startLineNumber: index + 1, endLineNumber: index + 1, startColumn, endColumn: startColumn + value.length
        }});
    });
    return {fields, material, overlay, sample: !overlay && code.includes(body) && fields.length === 6 &&
        fields.map(f => f.key).join() === 'roughness,specular,metallic,lightMask,emission,normal' &&
        fields.map(f => f.kind).join() === 'number,number,number,number,color,vector'};
};
