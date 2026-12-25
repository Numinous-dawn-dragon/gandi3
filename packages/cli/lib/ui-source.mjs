/**
 * Local authoring format for a costume. The editor still owns the SVG importer,
 * native controls, layout, hit testing, motion and compilation to gandiUI.nodes.
 * This file ships in the standalone CLI and cannot depend on the editor or DOM.
 */
const kinds = new Set('panel group label button slider toggle progress input image scroll list canvas'.split(' '));
const shapes = new Set(['rect', 'ellipse', 'circle', 'path']);
const unsafe = new Set(['__proto__', 'constructor', 'prototype']);
const geometry = new Set('type id name x y width height fill children d r rx ry outline outlineWidth props'.split(' '));
const forbidden = new Set(['artwork', 'parent', 'id', 'name', 'x', 'y', 'width', 'height']);
const layoutModes = new Set(['free', 'column', 'row', 'grid', 'wrap', 'radial', 'path',
    '自由', '竖排', '横排', '网格', '换行', '环形', '沿路径']);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attribute = value => escape(value).replace(/"/g, '&quot;');
const unescape = text => text.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const error = (file, node, message) => {
    const details = {file, node, message};
    throw Object.assign(new Error(file + ' ' + node + ' — ' + message), {code: 'E_UI', details});
};
const parse = (source, file, at) => {
    if (typeof source !== 'string') return source;
    try { return JSON.parse(source.replace(/^\uFEFF/, '')); }
    catch (e) { error(file, at, e.message); }
};
const metadata = /<metadata\s+id=["']gandi-ui["']\s*>([\s\S]*?)<\/metadata>/g;
const opening = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/;
const checkSvg = (svg, file) => {
    if (typeof svg !== 'string' || !/^\s*(?:<\?xml[^>]*>\s*)?<svg\b/.test(svg) || !opening.test(svg) ||
        /<!DOCTYPE|<!ENTITY|<\s*(?:script|foreignObject|iframe|object|embed|animate|set)\b|\bon[a-z]+\s*=|@import\b|url\(\s*(?!#|["']#)[^)]/i.test(svg) ||
        /\b(?:xlink:)?href\s*=\s*["'](?!#|data:image\/(?:png|jpeg|webp);base64,)/i.test(svg)) {
        error(file, '$', 'Expected an SVG costume without scripts or external resources.');
    }
    if (Buffer.byteLength(svg) > 2 * 1024 * 1024) error(file, '$', 'SVG exceeds the editor limit of 2 MiB.');
};

// The complete property map travels to the editor. Keep new fields usable with
// older CLI releases, while catching invalid structure before any files change.
const properties = (value, file, at) => {
    if (!record(value)) error(file, at, 'Expected UI properties.');
    const props = {...value};
    for (const key of Object.keys(props)) {
        if (forbidden.has(key) || unsafe.has(key)) error(file, at, 'Reserved UI property ' + key);
    }
    if (props.kind !== undefined && !kinds.has(props.kind)) error(file, at, 'Unknown control ' + props.kind);
    if (props.layout !== undefined && !layoutModes.has(props.layout)) error(file, at + '.layout', 'Unknown layout ' + props.layout);
    if (props.motion !== undefined && props.motion !== '') {
        const motion = parse(props.motion, file, at + '.motion');
        if (!record(motion) || !Object.values(motion).every(record)) error(file, at + '.motion', 'Expected a state map.');
        props.motion = motion;
    }
    if (Array.isArray(props.pathPoints)) {
        if (!props.pathPoints.every(point => Array.isArray(point) && point.length === 2 && point.every(Number.isFinite)))
            error(file, at + '.pathPoints', 'Expected an array of [x,y] points.');
        props.pathPoints = JSON.stringify(props.pathPoints);
    }
    return props;
};

const withMetadata = (svg, {manual, names, layers}, file) => {
    checkSvg(svg, file);
    if (/<metadata\b[^>]*\bid\s*=\s*["']gandi-ui["']/.test(svg)) error(file, '$', 'Duplicate UI metadata.');
    const tag = '<metadata id="gandi-ui">' + escape(JSON.stringify({manual, names, layers})) + '</metadata>';
    return svg.replace(opening, start => start + tag);
};

/**
 * Coordinates are local to the containing group and increase down/right.
 * An invisible floating guide preserves authored dimensions because the paint
 * editor measures the union of its artwork, including for empty layout groups.
 */
export const compileUI = (source, file = '<ui>') => {
    const doc = parse(source, file, '$');
    if (!record(doc)) error(file, '$', 'Expected a UI object.');
    if (doc.manual !== undefined && typeof doc.manual !== 'boolean') error(file, '$.manual', 'Expected true or false.');
    const manual = doc.manual ?? true;
    const names = Object.create(null), layers = Object.create(null), taken = new Set();
    const add = (id, name, props, at) => {
        if (typeof id !== 'string' || !id.trim() || unsafe.has(id) || /[\s<>"'&]/.test(id)) error(file, at, 'Invalid layer id.');
        if (typeof name !== 'string' || !name.trim() || name !== name.trim()) error(file, at, 'Name must be a nonempty trimmed string.');
        if (Object.hasOwn(names, id)) error(file, at, 'Duplicate layer id ' + id);
        if (taken.has(name)) error(file, at, 'Duplicate layer name ' + name);
        taken.add(name);
        names[id] = name;
        layers[id] = properties(props, file, at);
    };
    // Advanced editor artwork (gradients, masks, filters) remains intact. Its
    // metadata stays independently editable, even when the SVG is too rich to
    // turn into the simple shape vocabulary below without losing information.
    if (doc.svg !== undefined) {
        if (doc.children !== undefined || !record(doc.names) || !record(doc.layers))
            error(file, '$', 'A preserved SVG needs names and layers, without children.');
        if (typeof doc.svg !== 'string') error(file, '$.svg', 'Expected SVG text.');
        const refs = new Set([...doc.svg.matchAll(/\bdata-p2-id\s*=\s*["']([^"']+)["']/g)].map(match => unescape(match[1])));
        for (const id of new Set([...Object.keys(doc.names), ...Object.keys(doc.layers)])) {
            if (!refs.has(id)) error(file, '$.layers.' + id, 'Missing SVG element with data-p2-id="' + id + '".');
            add(id, doc.names[id] ?? id, doc.layers[id] ?? {}, '$.layers.' + id);
        }
        return withMetadata(doc.svg, {manual, names, layers}, file);
    }
    const number = (value, at, min = -Infinity) => {
        if (!Number.isFinite(value) || value < min) error(file, at, min > 0 ? 'Expected a positive size.' : 'Expected a finite number.');
        return value;
    };
    const size = (value, at) => number(value, at, Number.MIN_VALUE);
    const width = size(doc.width, '$.width'), height = size(doc.height, '$.height');
    let count = 0;
    const bounds = (id, w, h) => {
        const key = '__frame_' + id;
        add(key, key, {hit: 'ignore', floating: true, controlOnly: true, appearance: 'none'}, '$');
        return '<rect data-p2-id="' + key + '" width="' + w + '" height="' + h + '" fill="#000" opacity="0"/>';
    };
    const draw = (item, path, depth) => {
        if (!record(item)) error(file, path, 'Expected a node.');
        const id = item.id ?? 'e' + (count + 1);
        const name = item.name ?? id;
        const at = path + (item.name ? ' (' + name + ')' : '');
        if (++count > 10000 || depth > 64) error(file, at, 'Too many nodes or nesting levels.');
        const type = item.type ?? item.kind ?? (item.children ? 'group' : 'rect');
        const kind = type === 'text' ? 'label' : type === 'icon' ? 'image' : type;
        const shape = shapes.has(type);
        if (!shape && !kinds.has(kind)) error(file, at, 'Unknown node type ' + type);
        if (item.props !== undefined && !record(item.props)) error(file, at + '.props', 'Expected an object.');
        const props = {...Object.fromEntries(Object.entries(item).filter(([key]) => !geometry.has(key))), ...item.props};
        const opacity = number(props.opacity ?? 100, at + '.opacity', 0);
        if (opacity > 100) error(file, at + '.opacity', 'Use 0 to 100.');
        delete props.opacity;
        if (props.visible === false) error(file, at, 'Hide a mounted control with gandiUI.set instead of hiding its source geometry.');
        if (!shape) props.kind = kind;
        const x = number(item.x ?? 0, at + '.x'), y = number(item.y ?? 0, at + '.y');
        const translate = x || y ? ' transform="translate(' + x + ' ' + y + ')"' : '';
        const common = ' data-p2-id="' + attribute(id) + '"' + (opacity === 100 ? '' : ' opacity="' + opacity / 100 + '"');
        if (item.children !== undefined || type === 'group') {
            if (shape || !Array.isArray(item.children ?? [])) error(file, at, 'Only controls and groups accept a children array.');
            if (item.fill !== undefined) props.bg ??= item.fill;
            add(id, name, props, at);
            let body = '';
            if (item.width !== undefined || item.height !== undefined)
                body = bounds(id, size(item.width, at + '.width'), size(item.height, at + '.height'));
            body += (item.children ?? []).map((child, i) => draw(child, at + '.children[' + i + ']', depth + 1)).join('');
            if (!body) error(file, at, 'An empty group needs width and height.');
            return '<g' + common + translate + '>' + body + '</g>';
        }
        if (type === 'icon' && !props.image) error(file, at, 'An icon needs image (costume name).');
        if (!shape && (item.fill === undefined || props.image)) props.controlOnly ??= true;
        if (!props.kind || props.kind === 'label' || props.kind === 'image') props.hit ??= 'pass';
        add(id, name, props, at);
        const fill = item.fill ?? (shape ? '#ffffff' : '#151927');
        const style = ' fill="' + attribute(fill) + '"' + (item.outline === undefined ? '' :
            ' stroke="' + attribute(item.outline) + '" stroke-width="' + number(item.outlineWidth ?? 1, at + '.outlineWidth', 0) + '"');
        if (type === 'path') {
            if (typeof item.d !== 'string' || !/^\s*[Mm]\s*[-+.\d]/.test(item.d)) error(file, at, 'A path needs SVG d beginning with M.');
            return '<path' + common + translate + ' d="' + attribute(item.d) + '"' + style + '/>';
        }
        const w = size(item.width ?? (item.r === undefined ? undefined : item.r * 2), at + '.width');
        const h = size(item.height ?? (item.r === undefined ? undefined : item.r * 2), at + '.height');
        if (type === 'circle' && w !== h) error(file, at, 'A circle needs equal width and height or a radius r.');
        if (type === 'ellipse' || type === 'circle')
            return '<ellipse' + common + ' cx="' + (x + w / 2) + '" cy="' + (y + h / 2) + '" rx="' + w / 2 + '" ry="' + h / 2 + '"' + style + '/>';
        const rx = number(item.rx ?? props.radius ?? 0, at + '.rx', 0);
        const ry = number(item.ry ?? rx, at + '.ry', 0);
        return '<rect' + common + ' x="' + x + '" y="' + y + '" width="' + w + '" height="' + h +
            '" rx="' + rx + '" ry="' + ry + '"' + style + '/>';
    };
    if (!Array.isArray(doc.children) || !doc.children.length) error(file, '$.children', 'Expected one or more nodes.');
    const frame = doc.frame === false ? '' : bounds('root', width, height);
    const body = doc.children.map((child, i) => draw(child, '$.children[' + i + ']', 1)).join('');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
        '" viewBox="0 0 ' + width + ' ' + height + '">' + frame + body + '</svg>';
    return withMetadata(svg, {manual, names, layers}, file);
};

// Recognize the deliberately small SVG subset used by generated costumes.
// Refuse to approximate unsupported transforms, CSS, paint servers or artwork.
const attrsOf = tag => {
    const attrs = Object.create(null);
    const rest = tag.replace(/^<[\w-]+/, '').replace(/\/?>$/, '').replace(
        /\s+([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g, (_, key, a, b) => {
            attrs[key] = unescape(a ?? b);
            return '';
        });
    return rest.trim() ? null : attrs;
};
const supported = {
    svg: ['width', 'height', 'viewBox', 'xmlns'],
    g: ['transform'],
    path: ['transform', 'd'],
    rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
    ellipse: ['cx', 'cy', 'rx', 'ry']
};
const describe = (svg, {manual, names, layers}) => {
    const root = opening.exec(svg)?.[0], attrs = root && attrsOf(root);
    if (!attrs || Object.keys(attrs).some(key => !supported.svg.includes(key))) return;
    const width = Number(attrs.width), height = Number(attrs.height);
    if (!(width > 0 && height > 0) || (attrs.viewBox && attrs.viewBox !== '0 0 ' + width + ' ' + height)) return;
    const result = {width, height, manual, frame: false, children: []};
    const stack = [result], seen = new Set();
    const body = svg.trim().slice(root.length, -6);
    if (!svg.trim().startsWith(root) || !svg.trim().endsWith('</svg>')) return;
    const tokenizer = /\s*(<\/?[\w-]+(?:[^>"']|"[^"]*"|'[^']*')*>)/y;
    for (let offset = 0; offset < body.length;) {
        tokenizer.lastIndex = offset;
        const match = tokenizer.exec(body);
        if (!match) {
            if (!body.slice(offset).trim()) break;
            return;
        }
        offset = tokenizer.lastIndex;
        const tag = match[1];
        if (tag === '</g>') {
            if (stack.length < 2) return;
            stack.pop();
            continue;
        }
        const type = /^<(\w+)/.exec(tag)?.[1], a = attrsOf(tag);
        if (!a || type === 'svg' || !Object.hasOwn(supported, type) || tag.endsWith('/>') === (type === 'g')) return;
        const keys = ['data-p2-id', 'opacity', ...supported[type]];
        if (type !== 'g') keys.push('fill', 'stroke', 'stroke-width');
        if (Object.keys(a).some(key => !keys.includes(key))) return;
        const id = a['data-p2-id'];
        if (!id || seen.has(id)) return;
        seen.add(id);
        const parent = stack.at(-1);
        if (id === '__frame_' + (parent === result ? 'root' : parent.id) && a.opacity === '0' &&
            layers[id]?.appearance === 'none' && layers[id]?.floating) {
            if (parent === result) delete result.frame;
            else Object.assign(parent, {width: +a.width, height: +a.height});
            continue;
        }
        const props = {...layers[id]};
        const node = {type: type === 'g' ? props.kind || 'group' : type, id, name: names[id] ?? id};
        if (type === 'g') delete props.kind;
        if (type === 'rect') {
            Object.assign(node, {x: +(a.x ?? 0), y: +(a.y ?? 0), width: +a.width, height: +a.height});
            if (a.rx !== undefined) node.rx = +a.rx;
            if (a.ry !== undefined && a.ry !== a.rx) node.ry = +a.ry;
        }
        if (type === 'ellipse') {
            Object.assign(node, {x: +(a.cx ?? 0) - a.rx, y: +(a.cy ?? 0) - a.ry, width: 2 * a.rx, height: 2 * a.ry});
        }
        if (a.transform) {
            const translate = /^translate\(\s*([+\-\d.eE]+)[ ,]+([+\-\d.eE]+)\s*\)$/.exec(a.transform);
            if (!translate) return;
            node.x = +translate[1];
            node.y = +translate[2];
        }
        if (type === 'path') node.d = a.d;
        if (type !== 'g') node.fill = a.fill ?? '#000';
        if (a.opacity !== undefined) node.opacity = +a.opacity * 100;
        if (a.stroke !== undefined) Object.assign(node, {outline: a.stroke, outlineWidth: +(a['stroke-width'] ?? 1)});
        if (Object.keys(props).some(k => geometry.has(k) || k === 'opacity')) node.props = props;
        else Object.assign(node, props);
        parent.children.push(node);
        if (type === 'g') {
            node.children = [];
            stack.push(node);
        }
    }
    if (stack.length !== 1 || [...Object.keys(layers), ...Object.keys(names)].some(id => !seen.has(id))) return;
    return result;
};

/** Import the editor's virtual SVG (including gandi-ui metadata). */
export const importUI = (source, file = '<svg>') => {
    const tags = [...source.matchAll(metadata)];
    if (tags.length !== 1) error(file, '$', 'Expected one <metadata id="gandi-ui"> in a Gandi UI costume.');
    const svg = source.replace(tags[0][0], '');
    checkSvg(svg, file);
    const data = parse(unescape(tags[0][1]), file, '$.metadata');
    if (!record(data) || !record(data.layers) || !record(data.names ?? {})) error(file, '$.metadata', 'Expected names and layers.');
    const original = {manual: data.manual ?? false, names: data.names ?? {}, layers: {}, svg};
    for (const [id, layer] of Object.entries(data.layers)) {
        if (unsafe.has(id)) error(file, '$.layers', 'Invalid layer id ' + id);
        original.layers[id] = properties(layer, file, '$.layers.' + id);
    }
    const structured = describe(svg, original);
    if (structured) {
        try { compileUI(structured, file); return structured; }
        catch (e) { if (e.code !== 'E_UI') throw e; }
    }
    compileUI(original, file);
    return original;
};

export const uiGuide = [
    'Create 主场景/Hero/造型/HUD.ui.json. Build and push compile this local file into one editable SVG costume named HUD. Keep one source per costume.',
    'Example (valid JSON):',
    '{"width":768,"height":432,"children":[{"type":"group","name":"Bar","x":24,"y":24,"width":268,"height":44,"layout":"row","gap":8,"children":[',
    '{"type":"icon","name":"Gold","sprite":"Hero","image":"Coin","width":32,"height":32},',
    '{"type":"text","name":"Amount","text":"45","fontSize":20,"color":"#ffe4aa","width":64,"height":36},',
    '{"type":"button","name":"Buy","text":"Buy","data":"buy","width":144,"height":36,"fill":"#634ace","radius":8,"ripple":true,"motion":{"hover":{"scale":106,"easing":"spring","duration":0.2}}}]}]}',
    'Supply a Coin costume on Hero or replace the icon. Include gandiUI in gandi.json extensions. In Hero/main.js:',
    'when.flagclicked(()=>{ gandiUI.mountCostume("HUD","hud"); gandiUI.set("hud/Amount","text","32"); });',
    'gandiUI.when("*","click",()=>{ if(gandiUI.get(gandiUI.event("ref"),"data")=="buy"){ looks.say("Purchased"); } });',
    'Root width and height set the artboard. manual defaults to true for mountCostume. Use manual:false for automatic UI on the current costume. Name controls uniquely across the costume. IDs are optional stable layer IDs. x,y start at the parent top left and grow right/down. Opacity uses 0–100. A sized group has an invisible floating bounds guide.',
    'Draw rect, circle (r), ellipse, path (SVG d). Style with fill, rx, outline and outlineWidth. Nest children inside groups or controls. Types include panel, group, text/label, button, slider, toggle, progress, input, image/icon, scroll, list and canvas. Use kind:"button" on a path and hit:"alpha" to make a shaped hit area.',
    'Pass native properties directly or in props. Examples include layout:"row"|"column"|"grid"|"wrap"|"radial"|"path", padding, gap, fit, clip, floating, motion, bind, writable, slot, template, data, maskImage, hoverImage, draggable. Use {icon:Hero/Coin} inside label text. Supply interaction logic in the owner sprite DSL.',
    'gandi ui check HUD.ui.json validates the source. gandi ui compile HUD.ui.json --output HUD.svg writes a copy for inspection. gandi ui import HUD.svg --output HUD.ui.json converts a Gandi UI costume. Pass --force to replace that output file.',
    'Pull keeps SVG by default. After converting the SVG to .ui.json, keep only the JSON source in the project. Pull retains that format and local edits. Imported advanced art can use {svg,names,layers,manual} to preserve the original vector drawing and editable properties.'
].join('\n');
