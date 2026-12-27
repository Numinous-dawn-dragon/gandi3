/**
 * 旧扩展写的着色器是一整段片元程序：#version、宏、uniform、in / out、main。引擎里的效果只是一个 shade 函数，
 * 两个后端各有外壳。这里把前者改写成后者：宏先展开，uniform 变成参数，main 由 shade 去叫。
 */
const LEX = /\s+|0[xX][\da-fA-F]+[uU]?|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?[fuFU]?|[A-Za-z_]\w*|\S/g;
const WORD = /^[A-Za-z_]\w*$/;
const QUALIFIERS = new Set(['highp', 'mediump', 'lowp', 'flat', 'smooth', 'centroid', 'invariant']);
const SIZES = {float: 1, int: 1, bool: 1, uint: 1};
const LOOKS = new Set(['texture', 'texture2D', 'textureLod', 'texture2DLod', 'texture2DLodEXT', 'textureGrad', 'texture2DGradEXT']);
/** 这些名字外壳里有别的意思。 */
const TAKEN = new Set(['shade', 'material', 'overlay', 'deform', 'Surface', 'Material', 'sampleSource', 'samplePrevious', 'sampleBehind']);
/** 老版本的 GLSL 里可以当变量名，新的不行。 */
const NEWER = new Set(['sample', 'smooth', 'flat', 'centroid', 'layout', 'patch', 'buffer', 'shared', 'coherent', 'resource', 'switch', 'case', 'default', 'uint']);
const ROOM = 100; // 参数最多占多少格，见 Material 的 BLOCK

const lex = text => text.match(LEX) || [];
const blank = token => /^\s/.test(token);

// ---- 宏

const argumentsOf = (tokens, open) => {
    const list = [[]];
    let depth = 0;
    for (let i = open; i < tokens.length; i++) {
        const token = tokens[i];
        if ('([{'.includes(token)) depth++;
        if (')]}'.includes(token) && --depth === 0) return {list: list.map(arg => trim(arg)), end: i};
        if (token === ',' && depth === 1) list.push([]);
        else if (i > open) list[list.length - 1].push(token);
    }
    return null;
};

const trim = tokens => {
    let from = 0;
    let to = tokens.length;
    while (from < to && blank(tokens[from])) from++;
    while (to > from && blank(tokens[to - 1])) to--;
    return tokens.slice(from, to);
};

const expand = (tokens, macros, busy = new Set()) => {
    const out = [];
    for (let i = 0; i < tokens.length; i++) {
        const macro = busy.has(tokens[i]) ? null : macros.get(tokens[i]);
        if (!macro) {
            out.push(tokens[i]);
            continue;
        }
        let {body} = macro;
        const name = tokens[i];
        if (macro.args) {
            let open = i + 1;
            while (open < tokens.length && blank(tokens[open])) open++;
            const given = tokens[open] === '(' && argumentsOf(tokens, open);
            if (!given) {
                out.push(tokens[i]);
                continue;
            }
            const values = given.list.map(arg => expand(arg, macros, busy));
            body = body.flatMap(token => (macro.args.includes(token) ? values[macro.args.indexOf(token)] || [] : [token]));
            i = given.end;
        }
        out.push(...expand(body, macros, new Set([...busy, name])));
    }
    return out;
};

const truth = (text, macros) => {
    const known = text.replace(/\bdefined\s*(?:\(\s*(\w+)\s*\)|(\w+))/g, (_, a, b) => (macros.has(a || b) ? '1' : '0'));
    const plain = expand(lex(known), macros).join('').replace(/\b[A-Za-z_]\w*\b/g, '0');
    if (!/^[\d\s()<>=!&|+\-*/%]+$/.test(plain)) return false;
    return Boolean(new Function(`return (${plain});`)());
};

/** 去掉注释，展开宏，删掉没选中的分支。行数不变，报错的行号才对得上。 */
const preprocess = raw => {
    const text = raw.replace(/\r\n?/g, '\n').replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, '')
        .replace(/\\\n/g, ' ');
    const macros = new Map([['GL_ES', {body: ['1']}], ['GL_FRAGMENT_PRECISION_HIGH', {body: ['1']}], ['__VERSION__', {body: [/#version\s+300/.test(text) ? '300' : '100']}]]);
    const branches = []; // {on: 这一支要不要, done: 已经有一支选中了, outer}
    const out = [];
    let kept = [];
    const flush = () => {
        if (kept.length > 0) out.push(expand(lex(kept.join('\n')), macros).join(''));
        kept = [];
    };
    const on = () => branches.every(branch => branch.on);
    for (const line of text.split('\n')) {
        const hit = /^\s*#\s*(\w*)\s*(.*)$/.exec(line);
        if (!hit) {
            kept.push(on() ? line : '');
            continue;
        }
        flush();
        kept.push('');
        const [, word, rest] = hit;
        const top = branches[branches.length - 1];
        const choose = yes => branches.push({on: yes, done: yes});
        if (word === 'ifdef') choose(macros.has(rest.trim()));
        else if (word === 'ifndef') choose(!macros.has(rest.trim()));
        else if (word === 'if') choose(on() && truth(rest, macros));
        else if (word === 'elif' && top) {
            top.on = !top.done && truth(rest, macros);
            top.done = top.done || top.on;
        } else if (word === 'else' && top) {
            top.on = !top.done;
            top.done = true;
        } else if (word === 'endif') branches.pop();
        else if (!on()) continue;
        else if (word === 'undef') macros.delete(rest.trim());
        else if (word === 'define') {
            const [, name, args, body] = /^(\w+)(?:\(([^)]*)\))?\s*(.*)$/.exec(rest) || [];
            if (name) macros.set(name, {args: args === undefined ? null : args.split(',').map(arg => arg.trim()), body: trim(lex(body))});
        }
    }
    flush();
    return out.join('\n');
};

// ---- 拆成一段段声明

/** 最外层的一段段：到分号为止，或者一个函数。 */
const split = tokens => {
    const items = [];
    let item = [];
    let depth = 0;
    let round = 0;
    for (const token of tokens) {
        item.push(token);
        if (token === '(') round++;
        if (token === ')') round--;
        if (token === '{') depth++;
        const closed = token === '}' && --depth === 0;
        if (depth > 0 || round > 0 || !(token === ';' || closed)) continue;
        // struct 后面还有个分号；数组的初值也用大括号
        if (closed && !item.includes('(')) continue;
        items.push(item);
        item = [];
    }
    return items;
};

const wordsOf = tokens => tokens.filter(token => !blank(token));

/** 「类型 a[3], b」→ [{name, count}]。 */
const namesOf = words => {
    const list = [];
    for (const part of words.join(' ').split(/\s*,\s*(?![^([]*[)\]])/)) {
        const hit = /^([A-Za-z_]\w*)\s*(?:\[\s*(\d+)\s*\])?/.exec(part);
        if (hit) list.push({name: hit[1], count: Number(hit[2] || 0)});
    }
    return list;
};

const functionOf = tokens => {
    const open = tokens.indexOf('(');
    const body = tokens.indexOf('{');
    if (open < 0 || (body >= 0 && body < open) || tokens.slice(0, open).includes('=')) return null;
    const head = wordsOf(tokens.slice(0, open)).filter(word => !QUALIFIERS.has(word));
    const given = argumentsOf(tokens, open);
    if (head.length !== 2 || !given) return null;
    const params = given.list.map(arg => {
        const words = wordsOf(arg).filter(word => !QUALIFIERS.has(word) && !['in', 'const'].includes(word));
        return {sampler: words[0] === 'sampler2D', name: words[words[0] === 'out' || words[0] === 'inout' ? 2 : 1]};
    });
    return {result: head[0], name: head[1], params, open, close: given.end, args: given.list};
};

/** 把纹理当参数传的函数，按传进来的是谁各抄一份：外壳里没有能当参数的纹理。 */
const specialize = (items, samplers) => {
    const generic = new Map();
    const settled = [];
    for (const tokens of items) {
        const about = functionOf(tokens);
        if (about && about.params.some(({sampler}) => sampler)) generic.set(about.name, [...(generic.get(about.name) || []), {tokens, about, copies: new Map()}]);
        else settled.push({tokens});
    }
    if (generic.size === 0) return items;
    const calls = item => {
        const {tokens} = item;
        for (let i = 0; i < tokens.length; i++) {
            const kinds = generic.get(tokens[i]);
            const given = kinds && argumentsOf(tokens, tokens.findIndex((token, k) => k > i && !blank(token)));
            const kind = given && kinds.filter(({about}) => about.args.length === given.list.length);
            if (!kind || kind.length === 0) continue;
            const {params} = kind[0].about;
            const chosen = given.list.filter((_, k) => params[k].sampler).map(arg => arg.join(''));
            if (!chosen.every(name => samplers.has(name))) continue;
            const name = [tokens[i], ...chosen].join('_');
            const rest = given.list.filter((_, k) => !params[k].sampler);
            tokens.splice(i, given.end - i + 1, name, '(', ...rest.flatMap((arg, k) => (k > 0 ? [',', ...arg] : arg)), ')');
            for (const {about, tokens: from, copies} of kind) {
                if (copies.has(name)) continue;
                const renamed = new Map(params.map(({sampler, name: own}, k) => [own, sampler, k]).filter(([, sampler]) => sampler).map(([own], k) => [own, chosen[k]]));
                const args = about.args.filter((_, k) => !about.params[k].sampler);
                const body = from.slice(about.close + 1).map(token => renamed.get(token) || token);
                const copy = {tokens: [about.result, ' ', name, '(', ...args.flatMap((arg, k) => (k > 0 ? [',', ...arg] : arg)), ')', ...body]};
                copies.set(name, copy);
                calls(copy);
            }
        }
    };
    settled.forEach(calls);
    // 抄出来的放回原来的位置
    const plain = settled[Symbol.iterator]();
    return items.flatMap(tokens => {
        const about = functionOf(tokens);
        const kinds = about && generic.get(about.name);
        const own = kinds && kinds.find(kind => kind.tokens === tokens);
        return own ? [...own.copies.values()].map(copy => copy.tokens) : [plain.next().value.tokens];
    });
};

// ---- 改写

/** 一个 uniform 占几个参数：[{key, type}]。 */
const partsOf = ({name, type, count}) => {
    const matrix = /^mat([234])$/.exec(type);
    const one = suffix => (matrix ? Array.from({length: Number(matrix[1])}, (_, i) => ({key: `${name}${suffix}_${i}`, type: `vec${matrix[1]}`})) :
        [{key: name + suffix, type: SIZES[type] ? 'float' : `vec${type.slice(-1)}`}]);
    return count ? Array.from({length: count}, (_, i) => one(`_${i}`)).flat() : one('');
};

const loading = uniform => {
    const {name, type, count} = uniform;
    const parts = partsOf(uniform);
    const each = parts.length / (count || 1);
    const value = from => {
        const keys = parts.slice(from, from + each).map(({key}) => `p_${key}`);
        if (type === 'bool') return `(${keys[0]} != 0.0)`;
        return type === 'float' || type.startsWith('vec') ? keys[0] : `${type}(${keys.join(', ')})`;
    };
    if (!count) return [`${name} = ${value(0)};`];
    return Array.from({length: count}, (_, i) => `${name}[${i}] = ${value(i * each)};`);
};

/** 按纹理怎么来的，写出取色的几个函数。 */
const looker = (name, kind, main) => {
    const take = !main ? `return texture(p_${name}, fract(at));` : `vec2 edge = clamp(at, 0.0, 1.0);
    vec4 c = sampleSource(${kind === 'screen' ? 'vec2(edge.x, 1.0 - edge.y)' : 'edge'});
    return vec4(c.rgb * c.a, c.a);`;
    const size = main ? `ivec2(${kind === 'screen' ? 'p_canvas_' : 'grain_'} + 0.5)` : `textureSize(p_${name}, 0)`;
    return `vec4 look_${name}(vec2 at) { ${take} }
vec4 look_${name}(vec2 at, float level) { return look_${name}(at); }
vec4 look_${name}(vec2 at, vec2 dx, vec2 dy) { return look_${name}(at); }
ivec2 size_${name}(int level) { return ${size}; }
vec4 fetch_${name}(ivec2 at, int level) { return look_${name}((vec2(at) + 0.5) / vec2(size_${name}(0))); }`;
};

const rewrite = (raw, kind) => {
    const text = preprocess(raw);
    const old = !/#version\s+300/.test(raw);
    const tokens = lex(text).map(token => (/^0[xX]/.test(token) ? `${parseInt(token, 16)}${/[uU]$/.test(token) ? 'u' : ''}` : token));
    const uniforms = [];
    const samplers = new Set();
    const globals = [];
    const structs = [];
    const declared = [];
    let output = 'gl_FragColor';
    let kept = [];
    for (const item of split(tokens)) {
        let words = wordsOf(item);
        if (words[0] === ';' || words[0] === 'precision') continue;
        if (words[0] === 'layout') words = words.slice(words.indexOf(')') + 1);
        words = words.filter(word => !QUALIFIERS.has(word));
        const [role, type, ...rest] = words;
        if (role === 'uniform') {
            if (rest[0] === '{' || type.startsWith('sampler') !== (type === 'sampler2D')) throw new Error(`不支持 uniform ${type}`);
            for (const {name, count} of namesOf(rest)) {
                if (type === 'sampler2D') samplers.add(name);
                else uniforms.push({name, type, count});
            }
        } else if (['in', 'varying', 'out'].includes(role)) {
            for (const {name} of namesOf(rest)) {
                if (role === 'out') output = name;
                declared.push(`${type} ${name};`);
                globals.push(name);
            }
        } else {
            kept.push(item);
            if (role === 'struct') structs.push(type);
            else if (!functionOf(item)) globals.push(...namesOf((role === 'const' ? rest : words.slice(1)).join(' ').replace(/=[^,;]*/g, '').split(' ')).map(({name}) => name));
        }
    }
    kept = specialize(kept, samplers);
    // 没用到的 uniform 不占参数
    const used = new Set(kept.flat());
    const wanted = uniforms.filter(({name}) => used.has(name));
    const mains = new Set(kind === 'screen' ? ['tDiffuse'] : ['tDiffuse', 'u_skin']);
    const renamed = new Map([['main', 'main_'], ['gl_FragCoord', 'frag_'], ['gl_FragColor', 'gl_FragColor_'], ['gl_FragData', 'gl_FragColor_']]);
    const rename = (token, next) => {
        if (renamed.has(token)) return renamed.get(token);
        if (TAKEN.has(token) || token.startsWith('p_') || (old && NEWER.has(token)) || (token === 'texture' && next !== '(')) return `own_${token}`;
        return token;
    };
    const body = kept.map(item => {
        const about = functionOf(item);
        const words = item.map((token, i) => {
            if (!WORD.test(token)) return token;
            let next = i + 1;
            while (next < item.length && blank(item[next])) next++;
            if (item[i - 1] === '.') return token;
            if (token === 'discard') return `{ gone_ = true; return${about && about.result !== 'void' ? ` ${about.result}(0.0)` : ''}; }`;
            return rename(token, item[next]);
        });
        // 取色：第一个参数是哪张纹理，就叫它自己的函数
        for (let i = 0; i < words.length; i++) {
            const verb = LOOKS.has(item[i]) ? 'look' : {textureSize: 'size', texelFetch: 'fetch'}[item[i]];
            if (!verb) continue;
            const given = argumentsOf(words, words.findIndex((token, k) => k > i && !blank(token)));
            if (!given || !samplers.has(given.list[0].join(''))) continue;
            const rest = given.list.slice(1);
            words.splice(i, given.end - i + 1, `${verb}_${given.list[0].join('')}`, '(', ...rest.flatMap((arg, k) => (k > 0 ? [',', ...arg] : arg)), ')');
            item.splice(i, given.end - i + 1, ...words.slice(i, i + rest.flat().length + Math.max(0, rest.length - 1) + 3));
        }
        return words.join('').replace(/\bgl_FragColor_\s*\[\s*0\s*\]/g, 'gl_FragColor_');
    }).join('\n');
    if (!/\bvoid\s+main_\s*\(/.test(body)) throw new Error('没有 main');
    const pictures = [...samplers].filter(name => !mains.has(name) && used.has(name));
    const params = [...wanted.flatMap(partsOf), ...pictures.map(key => ({key, type: 'sampler2D'})), {key: 'canvas_', type: 'vec2'}];
    if (params.length > ROOM) throw new Error('uniform 太多了');
    const own = new Map(wanted.map(uniform => [uniform.name, {...uniform, name: rename(uniform.name)}]));
    const place = output === 'gl_FragColor' ? 'gl_FragColor_' : rename(output);
    const code = `${wanted.map(({name, type, count}) => `${type} ${rename(name)}${count ? `[${count}]` : ''};`).join('\n')}
${declared.map(line => lex(line).map(token => rename(token)).join('')).join('\n')}
vec4 gl_FragColor_;
vec4 frag_;
vec2 grain_;
bool gone_;
${[...samplers].filter(name => used.has(name)).map(name => looker(name, kind, mains.has(name))).join('\n')}
${body}
vec4 shade(Surface s) {
    ${wanted.flatMap(uniform => loading(uniform).map(line => line.replace(uniform.name, own.get(uniform.name).name))).join('\n    ')}
    ${globals.includes('vUv') ? `vUv = ${kind === 'screen' ? 'vec2(s.uv.x, 1.0 - s.uv.y)' : 's.uv'};` : ''}
    grain_ = 1.0 / s.pixelSize;
    frag_ = vec4(vec2(s.screenUV.x, 1.0 - s.screenUV.y) * p_canvas_, 0.0, 1.0);
    ${place} = vec4(0.0);
    gone_ = false;
    main_();
    vec4 put = clamp(${place}, 0.0, 1.0);
    if (gone_) { put = vec4(0.0); }
    ${kind === 'screen' ? 'return vec4(put.rgb + s.color.rgb * (1.0 - put.a), max(s.color.a, put.a));' : 'return put;'}
}`;
    return {
        uniforms: [...wanted, ...pictures.map(name => ({name, type: 'sampler2D', count: 0}))], pictures,
        source: {
            code, params, loose: true, raw: kind !== 'screen', structs,
            globals: [...new Set([...globals, ...wanted.map(({name}) => name)].map(name => rename(name)).concat(structs, ['gl_FragColor_', 'frag_', 'grain_', 'gone_']))]
        }
    };
};

/**
 * @param {string} text 整段片元程序。
 * @param {'screen'|'sprite'} kind 整个画面过一遍，还是给一个角色用。前者的 vUv 左下角起，后者左上角起。
 * @returns {{source: object, uniforms: Array<{name: string, type: string, count: number}>, pictures: Array<string>, error: string}}
 */
export const programOf = (text, kind) => {
    const key = `${kind}\n${text}`;
    if (!known.has(key)) {
        if (known.size > 64) known.clear();
        let made;
        try {
            made = {...rewrite(text, kind), error: ''};
        } catch (error) {
            made = {source: null, uniforms: [], pictures: [], error: error.message};
        }
        known.set(key, made);
    }
    return known.get(key);
};
const known = new Map();

/** 一层效果，字段见 Material。 */
export const layerOf = source => ({
    source, values: Object.fromEntries(source.params.map(({key, type}) => [key, type.startsWith('vec') ? Array(Number(type[3])).fill(0) : 0])),
    textures: {}, time: 0, delta: 0
});

/** 把扩展给的 uniform 值拆进参数。没有这个 uniform 就不管。 */
export const assign = ({values}, uniforms, given) => {
    for (const uniform of uniforms) {
        const value = given[uniform.name];
        if (value === undefined || value === null || uniform.type === 'sampler2D') continue;
        const numbers = typeof value === 'object' ? Array.from(value, Number) : [Number(value)];
        let at = 0;
        for (const {key, type} of partsOf(uniform)) {
            const size = type === 'float' ? 1 : Number(type[3]);
            const part = Array.from({length: size}, (_, i) => numbers[at + i] || 0);
            values[key] = size === 1 ? part[0] : part;
            at += size;
        }
    }
};
