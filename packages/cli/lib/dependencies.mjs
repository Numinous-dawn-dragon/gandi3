/** Static references only. Never execute project sources or open paths mentioned inside them. */
import fs from 'node:fs';
import path from 'node:path';

export const refsGuide = `Offline project references
  gandi refs game
  gandi refs game "hud.ui.json"
  gandi refs game "variable:score"
  gandi refs game --check
Use a pulled folder or a new source folder. No hub or editor is required.
A query is a case-insensitive literal substring of a relative path, symbol name or kind:name.
incoming gives use sites with 1-based line/column and outgoing gives dependencies. impact lists
other files transitively depending on the matches. cycles groups mutually dependent files,
including broadcast flows. Cycles need not imply runtime recursion.
Check covers the whole folder even with a query. Only missing references and errors fail
--check. dynamic includes computed, ambiguous and runtime-only selectors. Inspect these manually.
This is a static index of supported Gandi DSL and metadata conventions. It cannot prove code
execution, enumerate clones, resolve arbitrary JavaScript, or replace gandi push DIR --dry-run.
Paths are local, relative to DIR. Hidden directories, links and node_modules are skipped.`;

function collect(root, dir = '', files = []) {
    for (const entry of fs.readdirSync(path.join(root,dir), {withFileTypes:true})) {
        if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.isSymbolicLink()) continue;
        const file = dir ? dir + '/' + entry.name : entry.name;
        if (entry.isDirectory()) collect(root,file,files);
        else if (entry.isFile()) files.push(file);
    }
    return files;
}

const decode = s => {
    try { return decodeURIComponent(s); } catch { return s; }
};
const plain = s => typeof s === 'string' && s.length > 0;
const literal = value => ({type:'str', value});
const unescape = str => str.replace(/\\(u[\da-f]{4}|x[\da-f]{2}|.)/gi, (_, ch) =>
    ch.length > 1 ? String.fromCharCode(parseInt(ch.slice(1),16)) : ({n:'\n',t:'\t',r:'\r'})[ch] ?? ch);

function scan(text, report) {
    const tokens = [], stack = [];
    const pairs = {')':'(', ']':'[', '}':'{'};
    const lex = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?:[$_\p{ID_Start}][$_\p{ID_Continue}]*)|(?:\d+(?:\.\d+)?)|=>|\+\+|--|[+*/-]=|./guy;
    let offset = 0, line = 1, lineStart = 0, template = false;
    while (offset < text.length) {
        const start = offset;
        lex.lastIndex = start;
        let raw = lex.exec(text)[0], type = 'punct', value = raw;
        const token = {start, line, column:start-lineStart+1};
        if (template || /^['"`]$/.test(raw)) {
            const quote = template ? '`' : raw;
            let i = template ? start : start + 1;
            while (i < text.length && text[i] !== quote && !(quote === '`' && text.startsWith('$'+'{', i))) {
                i += text[i] === '\\' ? 2 : 1;
            }
            if (i >= text.length) report(token, 'Unterminated string');
            const opens = text[i] === '$';
            raw = text.slice(start, opens ? i + 2 : i + 1);
            value = opens ? '{' : unescape(text.slice(start+1, i));
            type = opens ? 'template' : template ? 'tail' : 'str';
            template = false;
        } else if (/^\/[/*]|^\s/.test(raw)) {
            if (raw.startsWith('/*') && !raw.endsWith('*/')) report(token, 'Unterminated comment');
            type = 'skip';
        } else if (/^[$_\p{ID_Start}]/u.test(raw)) type = 'id';
        else if (/^\d/.test(raw)) type = 'num';
        for (let i=0; i<raw.length; i++) if (text[offset++] === '\n') { line++; lineStart = offset; }
        if (type === 'skip') continue;
        if (type === 'punct' || type === 'template') {
            if (['(', '[', '{'].includes(value)) stack.push(tokens.length);
            if (Object.hasOwn(pairs, value)) {
                const j = stack.pop();
                if (tokens[j]?.value !== pairs[value]) report(token, 'Unmatched ' + value);
                else {
                    token.pair = j;
                    tokens[j].pair = tokens.length;
                    template = tokens[j].type === 'template';
                }
            }
        }
        tokens.push({...token, value, type, end:offset});
    }
    for (const i of stack) report(tokens[i], 'Unmatched ' + tokens[i].value);
    return tokens;
}

// Skip complete nested calls, object arguments and lambdas when splitting arguments.
function argsOf(ts, open) {
    const result = [], close = ts[open].pair;
    let start = open+1;
    for (let i = start; i <= close; i++) {
        if (ts[i].pair > i) { i = ts[i].pair; continue; }
        if (i < close && !(ts[i].value === ',' && ts[i].type === 'punct')) continue;
        if (start < i) result.push(i === start+1 ? ts[start] : {...ts[start], type:'expr', end:ts[i-1].end});
        else if (i !== close) result.push(null);
        start = i+1;
    }
    return result;
}

function parsePage(source, report) {
    const ts = scan(source, report), calls = [], ignore = new Set(), locals = new Map();
    for (const [i,t] of ts.entries()) {
        if (t.type !== 'punct') continue;
        if (t.value === '=>') {
            const from = ts[i-1]?.value === ')' ? ts[i-1].pair+1 : i-1;
            for (let j = from; j < i; j++) if (ts[j]?.type === 'id') {
                const key = ts[j].value;
                if (!locals.has(key)) locals.set(key, []);
                locals.get(key).push([from, ts[i+1]?.pair ?? i]);
            }
        }
        if (t.value !== '(' || !t.pair) continue;
        const prev = ts[i-1];
        if (prev?.value === ']' && ts[prev.pair-1]?.value === 'call') {
            calls.push({op:'call', args:argsOf(ts, prev.pair)});
        } else if (prev?.type === 'id') {
            const dot = ts[i-2]?.value === '.' && ts[i-3]?.type === 'id';
            const first = dot ? i-3 : i-1;
            const op = dot ? ts[first].value + '.' + prev.value : prev.value;
            const alias = ts[first-1]?.value === '=' && ['let','const'].includes(ts[first-3]?.value) ?
                ts[first-2] : null;
            if (alias) ignore.add(alias);
            calls.push({op, args:argsOf(ts, i), alias});
        }
    }
    const uses = [];
    for (const [i,t] of ts.entries()) {
        const next = ts[i+1]?.value;
        if (t.type !== 'id' || ignore.has(t) || ts[i-1]?.value === '.' ||
            next === '(' || (next === ':' && ['{', ','].includes(ts[i-1]?.value)) ||
            locals.get(t.value)?.some(([from,to]) => i>=from && i<=to)) continue;
        const write = ['=','+=','-=','*=','/=','++','--'].includes(next) ||
            (next === '.' && ['push','pop','insert','remove','clear'].includes(ts[i+2]?.value)) ||
            (next === '[' && ts[ts[i+1].pair+1]?.value === '=');
        uses.push({token:t, action:write ? 'write' : 'read'});
    }
    return {source, calls, uses, aliases:new Map()};
}

// A new page's procedures enter the editor's symbol table only after write_files commits.
// Scope by scene and sprite, including pages nested in folders under that sprite.
export function orderProcedurePages(items) {
    const definitions = new Map(), pages = [];
    for (const item of items) {
        if (item.phase !== 5) continue;
        const owner = item.relative.split('/').slice(0, 2).join('/');
        const refs = new Set();
        const {calls} = parsePage(item.change.content, () => {});
        for (const {op, args: [name]} of calls) {
            if (name?.type !== 'str' || (op !== 'define' && op !== 'call')) continue;
            const key = owner + '\0' + name.value.replace(/(%[nsbc])\[[^\]]+\]/g, '$1');
            if (op === 'define') definitions.set(key, item);
            else refs.add(key);
        }
        pages.push({item, refs});
    }
    const pending = new Map(pages.map(({item, refs}) => [item,
        new Set([...refs].map(key => definitions.get(key)).filter(other => other && other !== item))]));
    let layer = 0;
    while (pending.size) {
        const ready = [...pending].filter(([, deps]) => ![...deps].some(dep => pending.has(dep)));
        // Leave cycles together so the editor can validate against existing definitions.
        for (const [item] of ready.length ? ready : pending) {
            item.pageLayer = layer;
            pending.delete(item);
        }
        layer++;
    }
}

function graph(files, edges) {
    const forward = new Map(files.map(f=>[f,new Set()]));
    const reverse = new Map(files.map(f=>[f,new Set()]));
    const self = new Set();
    for (const edge of edges) {
        if (edge.from === edge.to) {
            if (edge.action === 'include') self.add(edge.from);
            continue;
        }
        forward.get(edge.from).add(edge.to);
        reverse.get(edge.to).add(edge.from);
    }
    // Iterative Kosaraju to avoid stack overflow on long event chains.
    const order = [], seen = new Set();
    for (const file of files) {
        const todo = [file];
        while (todo.length) {
            const f = todo.pop();
            if (typeof f !== 'string') { order.push(f.finished); continue; }
            if (seen.has(f)) continue;
            seen.add(f);
            todo.push({finished:f});
            for (const child of forward.get(f)) todo.push(child);
        }
    }
    function callers(roots, visited = new Set()) {
        const queue = [...roots], result = [];
        while (queue.length) {
            const file = queue.pop();
            if (visited.has(file)) continue;
            visited.add(file);
            result.push(file);
            for (const other of reverse.get(file)) queue.push(other);
        }
        return result.sort();
    }
    const cycles = [];
    seen.clear();
    for (const file of order.reverse()) if (!seen.has(file)) {
        const group = callers([file], seen);
        if (group.length > 1 || self.has(file)) cycles.push(group);
    }
    return {cycles, callers};
}

const scoped = (kind, scope, name) => JSON.stringify([kind,scope,name]);
const attachments = new Map([['attach',1],['attachPart',2],['attachTile',3],['attachCell',3]]);
const roles = new Set(['motion.goto','motion.pointtowards','sensing.touchingobject','sensing.distanceto',
    'control.create_clone_of','gandiShader.actorValue','gandiPhysics.inRadius','gandiPhysics.blast']);
const uiReads = new Set(('set get when move size text exists animate overlay impulse controlLayer layerValue slot ' +
    'child attach copy remove setState dataNode dataSource repeatData mapTemplate bindProperty selectData ' +
    'skin change bindJSON unbindData jsonError readParam pressed joinContainer').split(' '));

export function analyzeProject(dir, {query = '', check = false} = {}) {
    const files = collect(path.resolve(dir)).sort();
    const edges = [], dynamic = [], unresolved = [], errors = [];
    const symbols = [], index = new Map(), pages = [], docs = [], pending = [], receivers = new Map();
    const ownerOf = f => f.split('/').slice(0,2).join('/');
    const read = file => fs.readFileSync(path.join(dir,file),'utf8').replace(/^\uFEFF/,'');
    function register(file,kind,scope,name,token,extra={}) {
        if (!plain(name)) return;
        const key = scoped(kind,scope,name);
        if (!index.has(key)) index.set(key, []);
        const choices = index.get(key);
        const repeated = ['variable','list','broadcast'].includes(kind);
        const v = {file, kind, scope, name, line:token?.line??1, column:token?.column??1, ...extra};
        if (!repeated || !choices.some(existing=>existing.file===file)) {
            choices.push(v);
            symbols.push(v);
        }
        return choices[0];
    }
    function lookup(kind,scope,name) {
        return index.get(scoped(kind,scope,name)) ?? [];
    }
    const request = (file,kind,scope,token,action,options={}) => {
        if (!token) return;
        const name = token.type === 'str' ? token.value : undefined;
        if (name === '') return;
        const ref = {from:file,line:token.line??1,column:token.column??1,kind,action};
        if (name === undefined) {
            const expression = options.source?.slice(token.start,token.end).slice(0,150) ?? token.value;
            dynamic.push({...ref,expression,reason:'computed'});
        } else pending.push({ref:{...ref,name},scope,options});
    };
    function json(file,text,line=1) {
        try { return JSON.parse(text); } catch (e) {
            const pos = Number(/position (\d+)/.exec(e.message)?.[1]??0);
            errors.push({file,line:line+text.slice(0,pos).split('\n').length-1,message:'Invalid JSON'});
        }
    }
    function at(text,offset) {
        const part = text.slice(0, Math.max(0,offset));
        return {line:part.split('\n').length,column:part.length-part.lastIndexOf('\n')};
    }
    for (const file of files) {
        const parts = file.split('/'), [scene,actor,folder] = parts;
        const owner = ownerOf(file), base = parts.at(-1);
        const symbolsFor = (kind,scope,name) => register(file,kind,scope,decode(name));
        if (scene === '代码' || scene === '资源' || scene === '素材') {
            const resource = parts.slice(1).join('/');
            symbolsFor('asset','',resource);
            if (base.endsWith('.glsl')) {
                symbolsFor('shader','',resource);
                const source = read(file);
                const pattern = /^\s*uniform\s+(?:\w+\s+)?(\w+)\s+p_(\w+)\s*;/gm;
                for (const match of source.matchAll(pattern)) {
                    register(file,'parameter',resource,match[2],at(source,match.index+match[0].indexOf('p_')),
                        {type:match[1]});
                }
            }
            continue;
        }
        if (parts.length < 3 || scene === '自动化') continue;
        if (base === 'sprite.json') {
            const data = json(file,read(file));
            register(file,'sprite',scene,data?.name || decode(actor));
        } else if (base === 'variables.json') {
            const data = json(file,read(file));
            for (const v of Object.values(data??{})) {
                const kind = v?.type === 'broadcast_msg' ? 'broadcast' : v?.type === 'list' ? 'list' : 'variable';
                register(file,kind,kind === 'broadcast'?scene:owner,v?.name);
            }
        } else if (folder === '声音' && /\.(wav|mp3|ogg|score\.json)$/i.test(base)) {
            symbolsFor('sound',owner,base.replace(/\.(wav|mp3|ogg|score\.json)$/i,''));
        } else if (folder === '造型' && /\.(svg|png|jpg|webp|ui\.json|solid\.json|pixels\.txt)$/i.test(base)) {
            const name = decode(base.replace(/\.(svg|png|jpg|webp|ui\.json|solid\.json|pixels\.txt)$/i,''));
            register(file,'costume',owner,name);
            if (!/\.(svg|ui\.json)$/i.test(base)) continue;
            const text = read(file);
            const metadata = /<metadata\b[^>]*\bid\s*=\s*["']gandi-ui["'][^>]*>([\s\S]*?)<\/metadata>/i.exec(text);
            if (!metadata && !base.endsWith('.ui.json')) continue;
            const source = metadata ? metadata[1].replace(/&quot;/g,'"').replace(/&lt;/g,'<')
                .replace(/&gt;/g,'>').replace(/&amp;/g,'&') : text;
            const start = metadata ? at(text,metadata.index).line : 1;
            const data = json(file,source,start);
            if (data) docs.push({file,owner,scene,name,data,source,start});
        } else if (base.endsWith('.js')) {
            const page = parsePage(read(file),(t,message)=>errors.push({file,line:t.line,column:t.column,message}));
            pages.push({...page,file,owner,scene});
        }
    }

    function image(file,owner,name,token,action) {
        if (!plain(name)) return;
        if (name.startsWith('asset:')) return request(file,'asset','',{...token,...literal(name.slice(6))},action);
        if (name.startsWith('library:')) return request(file,'asset','',{...token,...literal(name)},action,{runtime:true});
        const value = name.replace(/^sprite:/,'');
        const slash = value.lastIndexOf('/');
        const sprite = slash>0 && !name.startsWith('costume:') ? value.slice(0,slash) : '';
        const scene = owner.split('/')[0];
        if (sprite) request(file,'sprite',scene,{...token,...literal(sprite)},action);
        request(file,'costume',sprite ? scene+'/'+sprite : owner,
            {...token,...literal(sprite ? value.slice(slash+1) : name.replace(/^costume:/,''))},action);
    }
    const nodes = new Map();
    for (const {file,owner,scene,data,source,start} of docs) {
        const parts = [];
        nodes.set(file,parts);
        const loc = str => {
            const pos = at(source,source.indexOf(JSON.stringify(str)));
            return {...pos,line:start+pos.line-1,...literal(str)};
        };
        function node(row,label) {
            if (!row || typeof row !== 'object') return;
            if (row.props) row = {...row,...row.props};
            if (plain(label)) {
                const token = loc(label);
                parts.push({label,token});
                register(file,'node',owner,label,token);
            }
            if (plain(row.slotContent)) request(file,'costume',owner,loc(row.slotContent),'include',{shared:scene});
            for (const prop of ['image','maskImage','hoverImage','pressedImage','disabledImage','selectedImage']) {
                if (!plain(row[prop])) continue;
                const sprite = row[prop.slice(0,-5)+'Sprite'] ?? row.sprite;
                image(file,owner,(sprite && sprite !== '_myself_' ? sprite+'/' : '')+row[prop],loc(row[prop]),prop);
            }
            if (plain(row.text)) for (const m of row.text.matchAll(/\{icon:([^}]+)\}/g)) image(file,owner,m[1],loc(row.text),'icon');
            const bind = row.binding ?? row.bind;
            if (plain(bind?.name) && ['variable','list'].includes(bind.source)) {
                request(file,bind.source,owner,loc(bind.name),'binding',{global:scene+'/stage'});
            }
            if (plain(row.template)) request(file,'costume',owner,loc(row.template),'include',{shared:scene});
            if (Array.isArray(row.children)) for (const child of row.children) node(child,child?.name);
        }
        for (const id of new Set([...Object.keys(data.layers??{}), ...Object.keys(data.names??{})])) {
            node(data.layers?.[id]??{},data.names?.[id]??id);
        }
        if (Array.isArray(data.children)) for (const child of data.children) node(child,child?.name);
    }

    function texture(file,owner,shader,prop,token) {
        if (token?.type!=='str' || !token.value) return;
        if (lookup('parameter',shader,prop)[0]?.type==='sampler2D' ||
            /^(asset|library|costume|sprite):/.test(token.value)) image(file,owner,token.value,token,'texture');
    }

    // Declarations and mounted instances may follow their users or live on other pages.
    for (const {file,scene,owner,calls,aliases} of pages) {
        for (const {op,args,alias} of calls) {
            const [a,b,c] = args;
            const qualified = /^(stage|sprite|scene)\.(variable|list)$/.exec(op);
            if (a?.type === 'str' && (qualified || op === 'broadcast')) {
                const scope = qualified ? (qualified[1] === 'sprite'?owner:scene+'/stage') : scene;
                const symbol = register(file,qualified?.[2]??'broadcast',scope,a.value,a);
                if (alias && symbol) aliases.set(alias.value,symbol);
            }
            if (op === 'define' && a?.type === 'str') register(file,'procedure',owner,a.value.replace(/(%[nsbc])\[[^\]]+\]/g,'$1'),a);
            if (op === 'gandiUI.mountCostume' || op === 'gandiUI.instantiate') {
                const [costume,id] = op.endsWith('instantiate') ? [b,c] : [a,b];
                if (id?.type !== 'str') continue;
                register(file,'ui',scene,id.value,id,{costume:costume?.value});
                if (costume?.type !== 'str') continue;
                for (const def of lookup('costume',owner,costume.value)) {
                    for (const {label,token} of nodes.get(def.file)??[]) {
                        register(def.file,'ui',scene,id.value+'/'+label,token);
                    }
                }
            } else if (['gandiUI.create','gandiUI.copy'].includes(op) && c?.type === 'str') {
                register(file,'ui',scene,c.value,c);
            }
            const at = op.startsWith('gandiShader.') ? attachments.get(op.slice(12)) : undefined;
            if (at !== undefined && args[at+1]?.type === 'str') {
                const source = args[at]?.type === 'str' ? args[at].value : null;
                register(file,'effect',owner,args[at+1].value,args[at+1],{source});
            }
        }
    }

    for (const page of pages) {
        const {file,scene,owner,calls,aliases,source} = page;
        const global = scene+'/stage';
        const variable = (kind,token,action) => request(file,kind,owner,token,action,{global,source});
        function actor(token,op) {
            if (token?.type === 'str') {
                if (/^_[a-zA-Z]+_$/.test(token.value)) return;
                if (/^(id|tag):/.test(token.value)) return request(file,'sprite',scene,token,op,{runtime:true});
                if (token.value.startsWith('name:')) token = {...token,value:token.value.slice(5)};
            }
            request(file,'sprite',scene,token,op,{source});
        }
        const ui = (token,op) => {
            if (!token || (token.type === 'str' && ['*','_root_','_myself_','_parent_'].includes(token.value))) return;
            request(file,'ui',scene,token,op,{source,owner});
        };
        const applied = new Set();
        for (const {op,args} of calls) {
            const [a,b,c,d] = args;
            const [module,method] = op.split('.');
            if (op==='call') request(file,'procedure',owner,a,op,{source});
            if (['event.broadcast','event.broadcastandwait','when.broadcastreceived','event.whenbroadcastreceived'].includes(op)) {
                const alias = a?.type === 'id' && aliases.get(a.value);
                const arg = alias?.kind === 'broadcast' ? {...a, ...literal(alias.name)} : a;
                const receives = op.endsWith('received');
                applied.add(a);
                request(file,'broadcast',scene,arg,receives?'receive':'send',{source});
                if (receives && arg?.type === 'str') {
                    const key = scoped('broadcast',scene,arg.value);
                    if (!receivers.has(key)) receivers.set(key,[]);
                    receivers.get(key).push({file,line:arg.line});
                }
            }
            if (roles.has(op)) actor(a,op);
            if (['motion.glideto','sensing.of'].includes(op)) actor(b,op);
            if (['looks.switchcostumeto','looks.switchbackdropto','looks.switchbackdroptoandwait',
                'when.backdropswitchesto','sound.play','sound.playuntildone'].includes(op) && a?.type!=='num') {
                const stage = op.includes('backdrop');
                if (!stage || !['next backdrop','previous backdrop','random backdrop'].includes(a?.value)) {
                    request(file,module==='sound'?'sound':'costume',stage?global:owner,a,op,{source});
                }
            }
            if (module==='gandiUI') {
                if (uiReads.has(method)) ui(a,op);
                if (method==='show') ui(b,op);
                if (['create','instantiate'].includes(method)) ui(a,op);
                if (method==='mountCostume') request(file,'costume',owner,a,op,{source});
                if (['instantiate','repeatData','mapTemplate'].includes(method)) {
                    request(file,'costume',owner,method==='mapTemplate'?d:b,op,{shared:scene,source});
                }
                if (method==='dataSource' && ['variable','list'].includes(b?.value)) variable(b.value,c,op);
                if (method==='selectData') variable('variable',b,op);
                if (method==='skin' && c?.type==='str' && d?.type==='str') {
                    image(file,owner,(c.value && c.value!=='_myself_'?c.value+'/':'')+d.value,d,op);
                }
                if (method==='costumePart') request(file,'node',owner,a,op,{source,optional:true});
            }
            if (module==='gandiShader') {
                const sourceIndex=attachments.get(method);
                if (method==='attach') actor(a,op);
                if (method==='attachPart' && a?.value==='_node_') ui(b,op);
                if (sourceIndex!==undefined || method==='setShared') {
                    const token=args[sourceIndex??0];
                    if (token?.type!=='str' || token.value.endsWith('.glsl')) request(file,'shader','',token,op,{source});
                    const params = sourceIndex!==undefined && args[sourceIndex+2];
                    if (params?.type==='expr' && params.value==='{' && token?.type==='str' &&
                        lookup('shader','',token.value).length) {
                        const fields = scan(source.slice(params.start,params.end),()=>{});
                        for (let j=1; j<fields.length; j++) {
                            const key = fields[j];
                            if (key.pair>j) { j=key.pair; continue; }
                            if (fields[j+1]?.value!==':' || !['str','id'].includes(key.type)) continue;
                            const absolute = t=>({...t,line:t.line+params.line-1,
                                column:t.column+(t.line===1?params.column-1:0)});
                            request(file,'parameter',token.value,{...absolute(key),...literal(key.value)},op);
                            if (fields[j+2]?.type==='str' && [',','}'].includes(fields[j+3]?.value)) {
                                texture(file,owner,token.value,key.value,absolute(fields[j+2]));
                            }
                        }
                    }
                }
                if (method==='setEnabled') request(file,'effect',owner,b,op,{source,optional:true});
                if (['setShared','setParameter','fadeNumber','bindParameter','isBound','getParameter','remove'].includes(method)) {
                    const [id,param] = method==='fadeNumber' ? [b,c] : [a,b];
                    const shared = method==='setShared';
                    if (!shared) request(file,'effect',owner,id,op,{source,optional:true});
                    const effects=lookup('effect',owner,id?.value);
                    const shader=shared ? id?.value : effects.length===1 ? effects[0].source : '';
                    if (shader?.endsWith('.glsl') && lookup('shader','',shader).length) {
                        request(file,'parameter',shader,param,op,{source});
                        if (['setShared','setParameter'].includes(method)) texture(file,owner,shader,param?.value,c);
                    }
                    if (method==='bindParameter' && c?.value==='auto' && d?.type==='str') variable('variable',d,op);
                }
            }
        }
        for (const {token,action} of page.uses) {
            if (applied.has(token)) continue;
            const name = token.value;
            const variables = aliases.has(name) ? [aliases.get(name)] : ['variable','list'].flatMap(kind=>
                [...new Set([owner,global])].flatMap(scope=>lookup(kind,scope,name).slice(0,1)));
            if (variables.length===1) {
                const v = variables[0];
                request(file,v.kind,v.scope,{...token,...literal(v.name)},action);
            } else if (variables.length>1) {
                dynamic.push({from:file,line:token.line,column:token.column,kind:'variable',name,reason:'ambiguous'});
            }
        }
    }

    for (const {ref,scope,options} of pending) {
        const {kind,name,action} = ref;
        if (options.runtime) {
            dynamic.push({...ref,reason:'runtime'});
            continue;
        }
        let choices = lookup(kind,scope,name);
        if (!choices.length && options.global) choices=lookup(kind,options.global,name);
        // Pull repeats a symbol declaration on each page using it. Prefer the
        // canonical record if available, otherwise keep local references local.
        if (choices.length>1 && ['variable','list','broadcast'].includes(kind)) {
            choices=[choices.find(s=>s.file.endsWith('/variables.json')) ??
                choices.find(s=>s.file===ref.from) ?? choices[0]];
        }
        if (!choices.length && kind==='ui') choices=lookup('node',options.owner,name);
        if (!choices.length && kind==='ui' && !name.includes('/')) {
            choices=symbols.filter(s=>s.kind==='node' && s.scope.startsWith(scope+'/') && s.name===name);
        }
        const connect = (to,relation=action) => edges.push({...ref,action:relation,to:to.file,targetLine:to.line});
        if (kind==='broadcast' && action==='send') {
            for (const receiver of receivers.get(scoped(kind,scope,name))??[]) connect(receiver,'dispatch');
        }
        const [mount,part,...tail] = name.split('/');
        const knownMount = kind==='ui' && part && !tail.length && lookup('ui',scope,mount).some(s=>
            lookup('costume',ownerOf(s.file),s.costume).some(v=>nodes.has(v.file)));
        if (choices.length===1) connect(choices[0]);
        else if (choices.length || options.optional || (kind==='ui' && !knownMount) || kind==='broadcast') {
            dynamic.push({...ref,reason:choices.length?'ambiguous':'runtime',
                ...(choices.length?{candidates:choices.map(x=>x.file)}:{})});
        } else unresolved.push({...ref,scope,reason:'missing'});
    }

    const sort = (a,b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : a.line-b.line || a.column-b.column);
    for (const group of [edges,dynamic,unresolved]) group.sort(sort);
    const {cycles,callers} = graph(files,edges);
    const summary = {files:files.length,symbols:symbols.length,edges:edges.length,cycles:cycles.length,
        dynamic:dynamic.length,unresolved:unresolved.length,errors:errors.length};
    const result = {ok:!check || !(errors.length || unresolved.length),summary,files,edges,unresolved,dynamic,errors,cycles};
    if (!query) return {...result,symbols};
    const q = String(query).replaceAll('\\','/').replace(/^\/+/,'').toLowerCase();
    const matchesText = value => value.toLowerCase().includes(q);
    const matchesSymbol = s => matchesText(s.kind+':'+s.name);
    const direct = new Set(files.filter(matchesText));
    const matches = symbols.filter(s=>matchesSymbol(s)||direct.has(s.file));
    const roots = new Set([...direct,...matches.map(s=>s.file)]);
    const incoming = edges.filter(e=>direct.has(e.to)||matchesSymbol(e));
    const outgoing = edges.filter(e=>direct.has(e.from));
    const impact = callers(roots).filter(f=>!roots.has(f));
    const relevant = new Set([...incoming,...outgoing]);
    return {...result,query,matches,edges:edges.filter(e=>relevant.has(e)),incoming,outgoing,impact};
}
