/**
 * 作者写的 GLSL → WGSL。
 *
 * 语言是作品里允许的那个子集（没有结构体定义、宏、指针参数），所以能完整解析、推出每个表达式的类型。
 * 必须有类型：GLSL 的 max(vec3, 0.) 在 WGSL 里要写成 max(v, vec3f(0))，c.rgb = x 要拆成逐分量赋值。
 */

const SCALARS = {float: 'f32', int: 'i32', uint: 'u32', bool: 'bool'};
const BASES = {'': 'float', i: 'int', u: 'uint', b: 'bool'};
const TOKEN = /\s+|((?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?[fuFU]?|[A-Za-z_]\w*|<<=|>>=|\+\+|--|<<|>>|<=|>=|==|!=|&&|\|\||\^\^|[-+*/%&|^]=|[-+*/%<>=!~&|^?:;,.(){}[\]])/y;
const PRECEDENCE = [['||'], ['^^'], ['&&'], ['|'], ['^'], ['&'], ['==', '!='], ['<', '>', '<=', '>='], ['<<', '>>'], ['+', '-'], ['*', '/', '%']];
const ASSIGN = ['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='];
const COMPONENTS = {x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3, s: 0, t: 1, p: 2, q: 3};
const RENAMED = {inversesqrt: 'inverseSqrt', dFdx: 'dpdx', dFdy: 'dpdy'};
const SAME = new Set(('sin cos tan asin acos sinh cosh tanh asinh acosh atanh exp log exp2 log2 sqrt inversesqrt abs sign floor ceil ' +
    'trunc round roundEven fract radians degrees dFdx dFdy fwidth normalize').split(' '));
const SPREAD = new Set(['min', 'max', 'clamp', 'step', 'pow', 'mod', 'smoothstep', 'mix']);
const LOOSE = new Set(['const', 'highp', 'mediump', 'lowp', 'in']);
const BITS = {floatBitsToInt: 'int', floatBitsToUint: 'uint', intBitsToFloat: 'float', uintBitsToFloat: 'float'};
const COMPARE = {lessThan: '<', greaterThan: '>', lessThanEqual: '<=', greaterThanEqual: '>=', equal: '==', notEqual: '!='};

/** 类型写成 {base, size, columns, array}；结构体是 {struct}。 */
const typeOf = name => {
    if (SCALARS[name]) return {base: name, size: 1};
    const vector = /^([iub]?)vec([234])$/.exec(name);
    if (vector) return {base: BASES[vector[1]], size: Number(vector[2])};
    const matrix = /^mat([234])(?:x([234]))?$/.exec(name);
    if (matrix) return {base: 'float', size: Number(matrix[2] || matrix[1]), columns: Number(matrix[1])};
    if (name === 'void' || name === 'Surface' || name === 'Material') return {struct: name};
    return null;
};
const FLOAT = typeOf('float');
const BOOL = typeOf('bool');
const vec = (base, size) => ({base, size});
const same = (a, b) => a.struct === b.struct && a.base === b.base && a.size === b.size && a.columns === b.columns && a.array === b.array;

export const wgslType = type => {
    if (type.array) return `array<${wgslType({...type, array: 0})}, ${type.array}>`;
    if (type.struct) return type.struct;
    if (type.columns) return `mat${type.columns}x${type.size}<f32>`;
    return type.size === 1 ? SCALARS[type.base] : `vec${type.size}<${SCALARS[type.base]}>`;
};
const tag = type => wgslType(type).replace(/\W+/g, '_');

/** 着色器里自带的函数和字段：调用方给，见 Material。 */
export const SURFACE = {
    color: 'vec4', uv: 'vec2', screenUV: 'vec2', pixelSize: 'vec2', time: 'float', delta: 'float', objectID: 'float', layer: 'float',
    occlusion: 'float', frontID: 'float', frontLayer: 'float', mapXY: 'vec2', worldXY: 'vec2', cell: 'vec2', seed: 'float',
    tile: 'float', frame: 'float', corner: 'vec2', place: 'vec3', normal: 'vec3', cover: 'float'
};
export const MATERIAL = {normal: 'vec3', emission: 'vec3', roughness: 'float', specular: 'float', lightMask: 'float', metallic: 'float'};
const STRUCTS = {Surface: SURFACE, Material: MATERIAL};
const SAMPLERS = {
    sampleSource: 'vec4', samplePrevious: 'vec4', sampleBehind: 'vec4', behindAt: 'vec4', lightHere: 'vec3', sampleOcclusion: 'float', sampleLayer: 'float', sampleObject: 'float',
    samplePast: 'vec4', bentAt: 'vec2', tonedAs: 'vec4', takeAt: 'vec4', placeAt: 'vec3', depthAt: 'float', focusDepth: 'float', screenOf: 'vec3', sunAt: 'float', eyePlace: 'vec3', sunToward: 'vec3', sunTint: 'vec3', sampleMirror: 'vec4'
};

export const structs = Object.entries(STRUCTS).map(([name, fields]) =>
    `struct ${name} { ${Object.entries(fields).map(([key, type]) => `${key}: ${wgslType(typeOf(type))}`).join(', ')} }`).join('\n');

/** GLSL 里两端颠倒的 smoothstep 照样能用，WGSL 自带的不行。 */
export const helpers = [1, 2, 3, 4].map(size => {
    const t = wgslType(vec('float', size));
    return `fn smooth${size}(a: ${t}, b: ${t}, x: ${t}) -> ${t} { let t = clamp((x - a) / (b - a), ${t}(0), ${t}(1)); return t * t * (3.0 - 2.0 * t); }
fn modulo${size}(a: ${t}, b: ${t}) -> ${t} { return a - b * floor(a / b); }`;
}).join('\n');

const tokenize = text => {
    const tokens = [];
    let line = 1;
    TOKEN.lastIndex = 0;
    while (TOKEN.lastIndex < text.length) {
        const at = TOKEN.lastIndex;
        const match = TOKEN.exec(text);
        if (!match) throw new Error(`第 ${line} 行 不认识 ${text[at]}`);
        if (match[1]) tokens.push({text: match[1], line});
        line += match[0].split('\n').length - 1;
    }
    tokens.push({text: '', line});
    return tokens;
};

class Translator {
    /**
     * @param {string} code 作者的代码，注释和 uniform 声明已经去掉（见 VM 的 gandi_shader/source.js）。
     * @param {string} prefix 这一段代码里自己的函数、全局量加什么前缀，几个效果叠在一起时不撞名。
     * @param {Map} params 参数名（不带 p_）→ {type, code}；sampler2D 是 {type, sample: uv => 代码, size}。
     * @param {object} outside 外面已经有的 {values: {名字: 类型}, functions: {名字: 返回类型}}，引擎自己的着色器用。
     *     loose：准许可写的全局变量。旧扩展的整段程序才用，几层叠在一起时名字由调用方错开。
     */
    constructor (code, prefix, params, outside = {}) {
        this.tokens = tokenize(code);
        this.at = 0;
        this.prefix = prefix;
        this.params = params;
        this.outside = {...SAMPLERS, ...outside.functions};
        this.scopes = [new Map(Object.entries(outside.values || {}).map(([name, type]) => {
            const [, base, length] = /^(\w+)(?:\[(\d+)\])?$/.exec(type);
            return [name, {type: length ? {...typeOf(base), array: Number(length)} : typeOf(base), code: name}];
        }))];
        this.functions = new Map(); // 名字 → [{types, result, name}]
        this.result = null;
        this.structs = {...STRUCTS};
        this.loose = Boolean(outside.loose);
        this.before = []; // 正在译的这一句前面要先做的
        this.leave = []; // 函数返回前要交还的 out 参数
        this.count = 0;
    }

    _typeOf (name) {
        return typeOf(name) || (this.structs[name] ? {struct: name} : null);
    }

    /** struct Name { 类型 字段; … }; 先登记下来，函数签名里会用到。 */
    _collectStructs () {
        const {tokens} = this;
        for (let i = 0; i < tokens.length; i++) {
            if (tokens[i].text !== 'struct') continue;
            const fields = {};
            for (let k = i + 3; tokens[k].text !== '}'; k += 3) {
                if (!tokens[k].text) this.fail('struct 少了 }', tokens[i].line);
                fields[tokens[k + 1].text] = tokens[k].text;
            }
            this.structs[tokens[i + 1].text] = fields;
        }
    }

    _struct () {
        const name = this.next();
        while (this.next() !== '}');
        this.expect(';');
        // 字段名加个尾巴：from 这类词在 WGSL 里是保留的
        const fields = Object.entries(this.structs[name]).map(([key, type]) => `${key}_: ${wgslType(this._typeOf(type))}`);
        return `struct ${name} { ${fields.join(', ')} }`;
    }

    fail (message, line = this.tokens[this.at].line) {
        throw new Error(`第 ${line} 行 ${message}`);
    }

    peek (offset = 0) {
        return this.tokens[Math.min(this.at + offset, this.tokens.length - 1)].text;
    }

    next () {
        return this.tokens[this.at++].text;
    }

    take (text) {
        if (this.peek() !== text) return false;
        this.at++;
        return true;
    }

    expect (text) {
        if (!this.take(text)) this.fail(`这里应该是 ${text}，不是 ${this.peek() || '结尾'}`);
    }

    // ---- 声明

    program () {
        // 先登记所有函数：WGSL 不管先后，作者可能先用后写原型
        this._collectStructs();
        this._collect();
        const out = [];
        while (this.peek()) {
            if (this.take(';')) continue;
            out.push(this._topLevel());
        }
        return out.filter(Boolean).join('\n');
    }

    _collect () {
        const {tokens} = this;
        let depth = 0;
        for (let i = 0; i < tokens.length - 2; i++) {
            const {text} = tokens[i];
            if (text === '{') depth++;
            else if (text === '}') depth--;
            if (depth > 0 || !this._typeOf(text) || !/^[A-Za-z_]/.test(tokens[i + 1].text) || tokens[i + 2].text !== '(') continue;
            const name = tokens[i + 1].text;
            const types = [];
            const outs = [];
            let out = false;
            let k = i + 3;
            while (tokens[k] && tokens[k].text !== ')') {
                if (LOOSE.has(tokens[k].text) || [',', 'out', 'inout'].includes(tokens[k].text)) {
                    out = (out && tokens[k].text !== ',') || tokens[k].text.endsWith('out');
                    k++;
                    continue;
                }
                const type = this._typeOf(tokens[k].text);
                if (!type) this.fail(`不认识类型 ${tokens[k].text}`, tokens[k].line);
                if (type.struct !== 'void') {
                    types.push(type);
                    outs.push(out);
                }
                out = false;
                k++;
                if (tokens[k].text !== ',' && tokens[k].text !== ')') k++;
            }
            const list = this.functions.get(name) || [];
            if (!list.some(f => f.types.length === types.length && f.types.every((t, n) => same(t, types[n])))) {
                list.push({types, outs, result: this._typeOf(text), name: [this.prefix + name, ...types.map(tag)].join('_')});
            }
            this.functions.set(name, list);
        }
    }

    _type () {
        while (LOOSE.has(this.peek())) this.at++;
        const type = this._typeOf(this.peek());
        if (!type) this.fail(`不认识类型 ${this.peek()}`);
        this.at++;
        return type;
    }

    _topLevel () {
        if (this.take('struct')) return this._struct();
        const constant = this.peek() === 'const';
        const type = this._type();
        if (this.peek(1) === '(') return this._function(type);
        if (!constant && !this.loose) this.fail('全局变量请加 const');
        return this._declarators(type, constant ? 'const' : 'var<private>').join('\n');
    }

    _function (result) {
        const {line} = this.tokens[this.at];
        const name = this.next();
        this.expect('(');
        const args = [];
        while (!this.take(')')) {
            while (LOOSE.has(this.peek())) this.at++;
            const out = this.take('out') || this.take('inout');
            const type = this._type();
            if (type.struct === 'void') continue;
            args.push({type, out, name: /^\w/.test(this.peek()) ? this.next() : `unnamed${args.length}`});
            if (this.peek() === '[') this.fail('参数不支持数组');
            this.take(',');
        }
        if (this.take(';')) return ''; // 原型
        const known = this.functions.get(name).find(f => f.types.length === args.length && f.types.every((t, i) => same(t, args[i].type)));
        this.result = result;
        this.scopes.push(new Map());
        for (const {name: key, type} of args) this.scopes[1].set(key, {type, code: `${key}_`});
        this.expect('{');
        this.leave = args.filter(({out}) => out).map(({name: key}) => `*${key}_in = ${key}_;`);
        const body = this._block();
        this.scopes.pop();
        const empty = result.struct === 'void';
        body.push(...this.leave);
        // GLSL 允许只在分支里返回，WGSL 要求每条路都有
        if (!empty && !/^return\b/.test(body[body.length - 1] || '')) body.push(`return ${wgslType(result)}();`);
        if (!known) this.fail(`函数 ${name} 重复`, line);
        return [
            `fn ${known.name}(${args.map(a => `${a.name}_in: ${a.out ? `ptr<function, ${wgslType(a.type)}>` : wgslType(a.type)}`).join(', ')})${empty ? '' : ` -> ${wgslType(result)}`} {`,
            ...args.map(a => `var ${a.name}_ = ${a.out ? '*' : ''}${a.name}_in;`), ...body, '}'
        ].join('\n');
    }

    /** 一条声明里可以有几个名字：float a = 1., b; */
    _declarators (first, keyword) {
        const out = [];
        const global = keyword !== 'var';
        let base = first;
        if (this.take('[')) { // float[3] a
            base = {...first, array: Number(this.next())};
            this.expect(']');
        }
        do {
            const name = this.next();
            let type = base;
            if (this.take('[')) {
                const length = Number(this.next());
                if (!(length > 0)) this.fail('数组长度要写成数字');
                this.expect(']');
                type = {...base, array: length};
            }
            const code = global ? `${this.prefix}${name}` : `${name}_`;
            let value = null;
            if (this.take('=')) {
                value = this._expression();
                if (!same(value.type, type)) this.fail(`${name} 的类型对不上`);
            } else if (keyword === 'const') this.fail(`${name} 要有初值`);
            this.scopes[this.scopes.length - 1].set(name, {type, code, writable: keyword !== 'const'});
            out.push(`${keyword} ${code}: ${wgslType(type)}${value ? ` = ${value.code}` : ''};`);
        } while (this.take(','));
        this.expect(';');
        return out;
    }

    // ---- 语句

    _block () {
        this.scopes.push(new Map());
        const out = [];
        while (!this.take('}')) {
            if (!this.peek()) this.fail('少了 }');
            out.push(...this._statement());
        }
        this.scopes.pop();
        return out;
    }

    /** if、for 后面的一条或一块，总是包上大括号。 */
    _body () {
        if (this.take('{')) return `{\n${this._block().join('\n')}\n}`;
        this.scopes.push(new Map());
        const body = this._statement();
        this.scopes.pop();
        return `{\n${body.join('\n')}\n}`;
    }

    /** 有 out 参数的调用先单独做完，再用它的结果，所以一句可能变成几句。 */
    _statement () {
        const outer = this.before;
        this.before = [];
        const out = this._sentence();
        const all = [...this.before, ...out];
        this.before = outer;
        return all;
    }

    /** 跑一遍 work，它前面要先做的另外给出来。 */
    _apart (work) {
        const outer = this.before;
        this.before = [];
        const result = work();
        const {before} = this;
        this.before = outer;
        return [result, before];
    }

    _sentence () {
        if (this.take(';')) return [];
        if (this.take('{')) return [`{\n${this._block().join('\n')}\n}`];
        if (this.take('if')) return [this._if()];
        if (this.take('for')) return [this._for()];
        if (this.take('while')) {
            const [test, before] = this._apart(() => this._test('while'));
            const body = this._body();
            return [before.length > 0 ? `loop {\n${before.join('\n')}\nif (!${test}) { break; }\n${body}\n}` : `while (${test}) ${body}`];
        }
        if (this.take('do')) {
            const body = this._body();
            this.expect('while');
            const [test, before] = this._apart(() => this._test('while'));
            this.expect(';');
            return [`loop {\n${body}\ncontinuing {\n${before.join('\n')}\nbreak if !${test};\n}\n}`];
        }
        if (this.take('return')) {
            if (this.take(';')) return [...this.leave, 'return;'];
            const value = this._expression();
            if (!same(value.type, this.result)) this.fail('返回值的类型对不上');
            this.expect(';');
            if (this.leave.length === 0) return [`return ${value.code};`];
            const kept = `t${this.count++}_`;
            return [`let ${kept} = ${value.code};`, ...this.leave, `return ${kept};`];
        }
        for (const word of ['break', 'continue']) {
            if (!this.take(word)) continue;
            this.expect(';');
            return [`${word};`];
        }
        if (this._declares()) return this._declarators(this._type(), 'var');
        const out = [];
        do out.push(this._simple()); while (this.take(','));
        this.expect(';');
        return out.filter(Boolean);
    }

    _test (word) {
        this.expect('(');
        const test = this._expression();
        this.expect(')');
        if (!same(test.type, BOOL)) this.fail(`${word} 的条件要是真假值`);
        return `(${test.code})`;
    }

    _if () {
        const test = this._test('if');
        const yes = this._body();
        if (!this.take('else')) return `if ${test} ${yes}`;
        if (!this.take('if')) return `if ${test} ${yes} else ${this._body()}`;
        const [rest, before] = this._apart(() => this._if());
        return `if ${test} ${yes} else ${before.length > 0 ? `{\n${before.join('\n')}\n${rest}\n}` : rest}`;
    }

    _for () {
        this.scopes.push(new Map());
        this.expect('(');
        const starts = [];
        if (this._declares()) starts.push(...this._declarators(this._type(), 'var'));
        else if (!this.take(';')) {
            do starts.push(this._simple()); while (this.take(','));
            this.expect(';');
        }
        const [test, first] = this._apart(() => (this.peek() === ';' ? {code: 'true'} : this._expression()));
        this.expect(';');
        const [steps, late] = this._apart(() => {
            const list = [];
            if (this.peek() !== ')') do list.push(this._simple()); while (this.take(','));
            return list;
        });
        this.expect(')');
        const body = this._body();
        this.scopes.pop();
        const plain = starts.length === 1 && steps.length === 1 && first.length + late.length === 0 && !/^{/.test(starts[0] + steps[0]) && !steps[0].startsWith('{');
        if (plain) return `for (${starts[0]} ${test.code}; ${steps[0].replace(/;$/, '')}) ${body}`;
        return ['{', ...starts, 'loop {', ...first, `if (!(${test.code})) { break; }`, body, 'continuing {', ...late, ...steps, '}', '}', '}'].join('\n');
    }

    /** 接下来是不是在声明变量。 */
    _declares () {
        return LOOSE.has(this.peek()) || Boolean(this._typeOf(this.peek()) && this.peek(1) !== '(');
    }

    /** 赋值、自增或一次函数调用。 */
    _simple () {
        for (const op of ['++', '--']) {
            if (this.take(op)) return `${this._unary().code}${op};`;
        }
        const {line} = this.tokens[this.at];
        const target = this._expression();
        for (const op of ['++', '--']) {
            if (this.take(op)) return target.type.base === 'float' ? `${target.code} ${op[0]}= 1.0;` : `${target.code}${op};`;
        }
        const op = this.peek();
        if (!ASSIGN.includes(op)) {
            if (target.done) return '';
            if (!target.call) this.fail('这一句什么也没做', line);
            return target.type.struct === 'void' ? `${target.code};` : `_ = ${target.code};`;
        }
        return this._assign(target, line);
    }

    /** 从等号开始。a = b = c 先做后面的。 */
    _assign (target, line) {
        const op = this.next();
        if (!target.writable) this.fail('这里不能赋值', line);
        const value = this._expression();
        if (ASSIGN.includes(this.peek())) this.before.push(this._assign(value, line));
        const plain = op === '=';
        const result = plain ? value : this._binary(op.slice(0, -1), target, value);
        if (!same(result.type, target.type)) this.fail('等号两边的类型对不上', line);
        return this._store(target, result);
    }

    _store (target, result) {
        if (!target.parts || target.parts.length === 1) return `${target.code} = ${result.code};`;
        // c.rgb = x：WGSL 只能一个分量一个分量地写
        return `{ let swizzled = ${result.code}; ${target.parts.map((part, i) => `${target.base}.${part} = swizzled.${'xyzw'[i]};`).join(' ')} }`;
    }

    // ---- 表达式：每个都带 {code, type}

    _expression () {
        const test = this._operators(0);
        if (!this.take('?')) return test;
        const yes = this._expression();
        this.expect(':');
        const no = this._expression();
        if (!same(test.type, BOOL) || !same(yes.type, no.type)) this.fail('? : 两边的类型对不上');
        if (yes.type.struct || yes.type.columns || yes.type.array) {
            const kept = `t${this.count++}_`;
            this.before.push(`var ${kept} = ${no.code};`, `if (${test.code}) { ${kept} = ${yes.code}; }`);
            return {code: kept, type: yes.type};
        }
        return {code: `select(${no.code}, ${yes.code}, ${test.code})`, type: yes.type};
    }

    _operators (level) {
        if (level === PRECEDENCE.length) return this._unary();
        let left = this._operators(level + 1);
        while (PRECEDENCE[level].includes(this.peek())) {
            const op = this.next();
            left = this._binary(op, left, this._operators(level + 1));
        }
        return left;
    }

    _binary (op, a, b) {
        const code = `(${a.code} ${op} ${b.code})`;
        if (a.type.struct || b.type.struct) this.fail(`${op} 不能用在这里`);
        if (['&&', '||', '^^'].includes(op)) {
            if (!same(a.type, BOOL) || !same(b.type, BOOL)) this.fail(`${op} 两边要是真假值`);
            return {code: op === '^^' ? `(${a.code} != ${b.code})` : code, type: BOOL};
        }
        if (op === '==' || op === '!=') {
            if (!same(a.type, b.type)) this.fail(`${op} 两边的类型对不上`);
            return {code: a.type.size === 1 ? code : `${op === '==' ? 'all' : 'any'}${code}`, type: BOOL};
        }
        if (a.type.base !== b.type.base) this.fail(`${op} 两边一个是 ${a.type.base}，一个是 ${b.type.base}，请先转换`);
        if (['<', '>', '<=', '>='].includes(op)) return {code, type: BOOL};
        if (op === '<<' || op === '>>') return {code: `(${a.code} ${op} u32(${b.code}))`, type: a.type};
        const [matrixA, matrixB] = [a.type.columns, b.type.columns];
        if (op === '*' && matrixA && matrixB) return {code, type: {...a.type, columns: matrixB}};
        if (op === '*' && matrixA && b.type.size > 1) return {code, type: vec('float', a.type.size)};
        if (op === '*' && matrixB && a.type.size > 1) return {code, type: vec('float', matrixB)};
        if ((matrixA || matrixB) && !same(a.type, b.type)) {
            // 矩阵和单个数：WGSL 只有乘法
            const [matrix, scalar] = matrixA ? [a, b] : [b, a];
            if (op === '*') return {code, type: matrix.type};
            if (op === '/' && matrixA) return {code: `(${matrix.code} * (1.0 / ${scalar.code}))`, type: matrix.type};
            this.fail(`矩阵和数字不能 ${op}`);
        }
        if (a.type.size > 1 && b.type.size > 1 && a.type.size !== b.type.size) this.fail(`${op} 两边的长度不一样`);
        return {code, type: a.type.size >= b.type.size ? a.type : b.type};
    }

    _unary () {
        if (this.take('+')) return this._unary();
        for (const op of ['-', '!', '~']) {
            if (!this.take(op)) continue;
            const value = this._unary();
            return {code: `(${op}${value.code})`, type: value.type};
        }
        return this._postfix(this._primary());
    }

    _primary () {
        const {line} = this.tokens[this.at];
        const text = this.next();
        if (text === '(') {
            const inner = this._expression();
            this.expect(')');
            return {...inner, writable: false, parts: null, code: `(${inner.code})`};
        }
        if (/^[\d.]/.test(text)) {
            if (/[uU]$/.test(text)) return {code: text.toLowerCase(), type: this._typeOf('uint')};
            const float = /[.eE]/.test(text) || /[fF]$/.test(text);
            // 明写类型：不然 1/2 这种会被当成编译期的抽象数，规则和 GLSL 不一样
            return float ? {code: `${text.replace(/[fF]$/, '')}f`.replace(/^\./, '0.'), type: FLOAT} : {code: `${text}i`, type: this._typeOf('int')};
        }
        if (text === 'true' || text === 'false') return {code: text, type: BOOL};
        if (this.peek() === '(' || (this._typeOf(text) && this.peek() === '[')) return this._call(text, line);
        if (text.startsWith('p_')) {
            const param = this.params.get(text.slice(2));
            if (!param || param.sample) this.fail(`${text} 不能直接当数字用`, line);
            return {code: param.code, type: this._typeOf(param.type)};
        }
        for (let i = this.scopes.length - 1; i >= 0; i--) {
            const found = this.scopes[i].get(text);
            if (found) return {code: found.code, type: found.type, writable: i > 0 || Boolean(found.writable)};
        }
        return this.fail(`没有定义 ${text || '结尾'}`, line);
    }

    _postfix (start) {
        let value = start;
        while (true) {
            if (this.take('.')) value = this._member(value, this.next());
            else if (this.take('[')) {
                const index = this._expression();
                this.expect(']');
                const {type} = value;
                let inner = vec(type.base, 1);
                if (type.array) inner = {...type, array: undefined};
                else if (type.columns) inner = vec('float', type.size);
                else if (!(type.size > 1)) this.fail('这里不能用 [ ]');
                value = {code: `${value.code}[${index.code}]`, type: inner, writable: value.writable};
            } else return value;
        }
    }

    _member (value, name) {
        const {type} = value;
        if (type.array) {
            if (name !== 'length') this.fail('数组没有这个');
            this.expect('(');
            this.expect(')');
            return {code: `${type.array}i`, type: this._typeOf('int')};
        }
        if (type.struct) {
            const field = this.structs[type.struct] && this.structs[type.struct][name];
            if (!field) this.fail(`${type.struct} 没有 ${name}`);
            return {code: `${value.code}.${name}${STRUCTS[type.struct] ? '' : '_'}`, type: this._typeOf(field), writable: value.writable};
        }
        const parts = [...name].map(letter => COMPONENTS[letter]);
        if (type.columns || parts.length > 4 || parts.some(part => part === undefined || part >= type.size)) this.fail(`没有分量 .${name}`);
        const letters = parts.map(part => 'xyzw'[part]);
        const distinct = new Set(letters).size === letters.length;
        return {
            code: `${value.code}.${letters.join('')}`, type: vec(type.base, parts.length),
            writable: value.writable && distinct && !value.parts, parts: letters, base: value.code
        };
    }

    _arguments () {
        this.expect('(');
        const list = [];
        while (!this.take(')')) {
            list.push(this._expression());
            if (this.peek() !== ')') this.expect(',');
        }
        return list;
    }

    _call (name, line) {
        const type = this._typeOf(name);
        if (type && this.take('[')) {
            while (!this.take(']')) this.at++;
            const items = this._arguments();
            const array = {...type, array: items.length};
            return {code: `${wgslType(array)}(${items.map(item => item.code).join(', ')})`, type: array};
        }
        if (type) return this._construct(type, this._arguments(), line);
        if (name === 'texture' || name === 'textureSize') return this._texture(name, line);
        const args = this._arguments();
        const own = this.functions.get(name);
        if (own) {
            const match = own.find(f => f.types.length === args.length && f.types.every((t, i) => same(t, args[i].type)));
            if (!match) this.fail(`调用 ${name} 的参数类型对不上`, line);
            if (match.outs.some(Boolean)) return this._handing(match, args, line);
            return {code: `${match.name}(${args.map(a => a.code).join(', ')})`, type: match.result, call: true};
        }
        if (this.outside[name]) return {code: `${name}(${args.map(a => a.code).join(', ')})`, type: this._typeOf(this.outside[name]), call: true};
        return {...this._builtin(name, args, line), call: true};
    }

    /** 有 out 参数的调用：每个 out 先放进一个临时变量，调用完再写回去。 */
    _handing (match, args, line) {
        const {before} = this;
        const back = [];
        const codes = args.map((arg, i) => {
            if (!match.outs[i]) return arg.code;
            if (!arg.writable) this.fail('out 参数要给一个能写的变量', line);
            const kept = `t${this.count++}_`;
            before.push(`var ${kept} = ${arg.code};`);
            back.push(this._store(arg, {code: kept}));
            return `&${kept}`;
        });
        const call = `${match.name}(${codes.join(', ')})`;
        if (match.result.struct === 'void') {
            before.push(`${call};`, ...back);
            return {code: '', type: match.result, call: true, done: true};
        }
        const answer = `t${this.count++}_`;
        before.push(`let ${answer} = ${call};`, ...back);
        return {code: answer, type: match.result, call: true};
    }

    _texture (name, line) {
        this.expect('(');
        const param = this.params.get(this.next().slice(2));
        if (!param || !param.sample) this.fail(`${name} 只能读声明过的 sampler2D 参数`, line);
        this.expect(',');
        const at = this._expression();
        this.expect(')');
        if (name === 'textureSize') return {code: `vec2<i32>(${param.size})`, type: this._typeOf('ivec2')};
        return {code: param.sample(at.code), type: this._typeOf('vec4')};
    }

    /** 一个值换成另一种基本类型，长度不变。 */
    _cast ({code, type}, base) {
        if (type.base === base) return code;
        return `${wgslType(vec(base, type.size))}(${code})`;
    }

    _construct (type, args, line) {
        if (type.struct) {
            const fields = Object.values(this.structs[type.struct] || {});
            if (fields.length !== args.length || !fields.every((field, i) => same(this._typeOf(field), args[i].type))) this.fail(`${type.struct}(…) 的字段对不上`, line);
            return {code: `${type.struct}(${args.map(arg => arg.code).join(', ')})`, type};
        }
        if ( args.length === 0 || args.some(a => a.type.struct || a.type.array)) this.fail('这里的写法不对', line);
        const target = wgslType(type);
        const [first] = args;
        if (type.columns) {
            const whole = args.every(a => a.type.size === type.size) || args.every(a => a.type.size === 1);
            if (args.length > 1 && whole) return {code: `${target}(${args.map(a => this._cast(a, 'float')).join(', ')})`, type};
            if (first.type.columns) {
                if (same(first.type, type)) return {code: first.code, type};
                if (first.type.columns < type.columns || first.type.size < type.size) this.fail('不同大小的矩阵不能互相转换', line);
                return {code: `${target}(${Array.from({length: type.columns}, (_, c) => `${first.code}[${c}].${'xyzw'.slice(0, type.size)}`).join(', ')})`, type};
            }
            if (args.length > 1 || first.type.size > 1) {
                const flat = args.flatMap(a => (a.type.size === 1 ? [this._cast(a, 'float')] : [...'xyzw'.slice(0, a.type.size)].map(k => `${this._cast(a, 'float')}.${k}`)));
                if (flat.length !== type.columns * type.size) this.fail(`${target} 的分量数目不对`, line);
                return {code: `${target}(${flat.join(', ')})`, type};
            }
            // mat3(x) 是对角线上全是 x
            const cells = [];
            for (let c = 0; c < type.columns; c++) for (let r = 0; r < type.size; r++) cells.push(c === r ? this._cast(first, 'float') : '0.0');
            return {code: `${target}(${cells.join(', ')})`, type};
        }
        if (args.length === 1) {
            if (first.type.size < type.size && first.type.size > 1) this.fail(`${target} 的分量不够`, line);
            const cut = first.type.size > type.size ? {code: `${first.code}.${'xyzw'.slice(0, type.size)}`, type: vec(first.type.base, type.size)} : first;
            if (cut.type.size === type.size) return {code: `${target}(${cut.code})`, type};
            return {code: `${target}(${this._cast(cut, type.base)})`, type};
        }
        let room = type.size;
        const parts = args.map(arg => {
            if (room <= 0) this.fail(`${target} 的分量太多`, line);
            const cut = arg.type.size > room ? {code: `${arg.code}.${'xyzw'.slice(0, room)}`, type: vec(arg.type.base, room)} : arg;
            room -= cut.type.size;
            return this._cast(cut, type.base);
        });
        if (room > 0) this.fail(`${target} 的分量不够`, line);
        return {code: `${target}(${parts.join(', ')})`, type};
    }

    _builtin (name, args, line) {
        const [a, b, c] = args;
        const codes = args.map(arg => arg.code);
        const plain = renamed => `${renamed}(${codes.join(', ')})`;
        if (!a) this.fail(`没有函数 ${name}`, line);
        if (name === 'atan') {
            if (!b) return {code: plain('atan'), type: a.type};
            return {code: plain('atan2'), type: a.type};
        }
        if (BITS[name]) {
            const type = vec(BITS[name], a.type.size);
            return {code: `bitcast<${wgslType(type)}>(${a.code})`, type};
        }
        if (name === 'normalize' && a.type.size === 1) return {code: plain('sign'), type: a.type};
        if (SAME.has(name)) return {code: plain(name === 'roundEven' ? 'round' : RENAMED[name] || name), type: a.type};
        if (name === 'mix' && c && c.type.base === 'bool') return {code: `select(${codes.join(', ')})`, type: a.type};
        if (SPREAD.has(name)) {
            const size = Math.max(...args.map(arg => arg.type.size));
            const type = vec(a.type.base, size);
            if (args.some(arg => arg.type.base !== type.base || (arg.type.size !== 1 && arg.type.size !== size))) this.fail(`${name} 的参数类型对不上`, line);
            const spread = args.map(arg => (arg.type.size === size ? arg.code : `${wgslType(type)}(${arg.code})`)).join(', ');
            const renamed = {mod: `modulo${size}`, smoothstep: `smooth${size}`}[name] || name;
            return {code: `${renamed}(${spread})`, type};
        }
        if (name === 'length' || name === 'distance') return {code: plain(name), type: FLOAT};
        if (name === 'dot') return {code: a.type.size === 1 ? `(${codes.join(' * ')})` : plain('dot'), type: vec(a.type.base, 1)};
        if (name === 'cross' || name === 'reflect' || name === 'refract') return {code: plain(name), type: a.type};
        if (name === 'faceforward') return {code: plain('faceForward'), type: a.type};
        if (COMPARE[name]) return {code: `(${codes.join(` ${COMPARE[name]} `)})`, type: vec('bool', a.type.size)};
        if (name === 'any' || name === 'all') return {code: plain(name), type: BOOL};
        if (name === 'not') return {code: `(!${a.code})`, type: a.type};
        if (name === 'transpose') return {code: plain(name), type: {base: 'float', size: a.type.columns, columns: a.type.size}};
        if (name === 'determinant') return {code: plain(name), type: FLOAT};
        return this.fail(`没有函数 ${name}`, line);
    }
}

/**
 * @returns {{code: string, entry: function(string): ?string}} WGSL，和「按原名找入口函数的新名字」。
 */
export const translate = (code, prefix, params, outside) => {
    const translator = new Translator(code, prefix, params, outside);
    const wgsl = translator.program();
    return {
        code: wgsl,
        entry: name => {
            const found = translator.functions.get(name);
            return found ? found[0].name : null;
        }
    };
};
