/** gandi svg: check a hand-written SVG costume before it goes to the project, and look at it. See gandi guide svg. */
import fs from 'node:fs';
import path from 'node:path';
import {openBrowser} from './build-runtime.mjs';

const fail = message => { throw Object.assign(new Error(message), {code: 'E_SVG'}); };
const LIMIT = 2 * 1024 * 1024;
// what the editor refuses (packages/editor/src/agent/vmProject.ts validateSvg)
const REFUSED = [[/<!DOCTYPE|<!ENTITY/i, 'DOCTYPE and entities'], [/<\s*(script|foreignObject|iframe|object|embed)\b/i, 'scripts and embedded HTML'],
    [/<\s*(animate\w*|set)\b/i, 'SVG animation (draw several costumes and an animation clip instead)'], [/\son[a-z]+\s*=/i, 'event attributes'],
    [/@import\b/i, '@import'], [/url\(\s*(?!#|["']#)[^)]/i, 'url(...) that is not #id'], [/<\?(?!xml\b)/i, 'processing instructions']];

const attribute = (tag, name) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i').exec(tag)?.slice(1).find(value => value !== undefined);
const lineOf = (text, index) => text.slice(0, index).split('\n').length;

/** Tags closed in order, quotes and ampersands sound. Returns {line, message} or null. */
const malformed = text => {
    const open = [], token = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<\/([\w:.-]+)\s*>|<([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|<|&(?!(?:#\d+|#x[\da-f]+|amp|lt|gt|quot|apos);)/gi;
    for (let match; (match = token.exec(text));) {
        const at = lineOf(text, match.index);
        if (match[0] === '<') return {line: at, message: 'This tag is not well-formed (unquoted attribute, stray "<" or missing ">")'};
        if (match[0] === '&') return {line: at, message: 'Write & as &amp;'};
        if (match[1]) {
            const last = open.pop();
            if (last?.name !== match[1]) return {line: at, message: `</${match[1]}> closes ${last ? `<${last.name}> from line ${last.line}` : 'nothing'}`};
        } else if (match[2]) {
            const names = [...match[3].matchAll(/([\w:.-]+)\s*=\s*(?:"[^"]*"|'[^']*')/g)].map(item => item[1]);
            const twice = names.find((name, i) => names.indexOf(name) !== i);
            if (twice) return {line: at, message: `<${match[2]}> has ${twice} twice`};
            if (!match[4]) open.push({name: match[2], line: at});
        }
    }
    return open.length ? {line: open.at(-1).line, message: `<${open.at(-1).name}> is never closed`} : null;
};

export const checkSvg = text => {
    const errors = [], warnings = [];
    if (Buffer.byteLength(text) > LIMIT) errors.push({message: 'Over 2 MiB'});
    for (const [pattern, what] of REFUSED) {
        const hit = pattern.exec(text);
        if (hit) errors.push({line: lineOf(text, hit.index), message: `Not allowed: ${what}`});
    }
    for (const match of text.matchAll(/\b(?:xlink:)?href\s*=\s*["']([^"']*)["']/gi)) {
        if (!match[1].trim().startsWith('#') && !/^data:image\/(png|jpeg|webp);base64,/i.test(match[1].trim()))
            errors.push({line: lineOf(text, match.index), message: 'href must be #id or an embedded data:image (png, jpeg, webp)'});
    }
    const bad = malformed(text);
    if (bad) errors.push(bad);
    const root = /<svg\b[^>]*>/i.exec(text)?.[0];
    if (!root) return {ok: false, errors: [...errors, {message: 'No <svg> element'}], warnings};
    if (attribute(root, 'xmlns') !== 'http://www.w3.org/2000/svg') errors.push({message: 'The root needs xmlns="http://www.w3.org/2000/svg"'});

    const box = attribute(root, 'viewBox')?.trim().split(/[\s,]+/).map(Number);
    const side = name => /^\s*[\d.]+(px)?\s*$/.test(attribute(root, name) ?? '') ? parseFloat(attribute(root, name)) : null;
    const [width, height] = [side('width') ?? box?.[2], side('height') ?? box?.[3]];
    if (box ? box.length !== 4 || !box.every(Number.isFinite) || !(box[2] > 0 && box[3] > 0) : !(width > 0 && height > 0))
        errors.push({message: 'Give the root a viewBox="0 0 W H" (or width and height in px)'});
    else if (box && (Math.abs(width - box[2]) > 0.01 || Math.abs(height - box[3]) > 0.01))
        warnings.push(`width and height (${width}x${height}) differ from the viewBox (${box[2]}x${box[3]}): on the stage the viewBox is the size`);
    const [left, top, w, h] = box ?? [0, 0, width, height];
    const given = ['x', 'y'].map(axis => attribute(root, `data-rotation-center-${axis}`)).map(value => value === undefined || !value.trim() ? NaN : Number(value));
    const centre = given.every(Number.isFinite) ? given : [left + w / 2, top + h / 2];

    const ids = new Set([...text.matchAll(/\sid\s*=\s*["']([^"']+)["']/g)].map(match => match[1]));
    const missing = new Set([...text.matchAll(/url\(\s*["']?#([^"')\s]+)|href\s*=\s*["']#([^"']+)["']/g)].map(match => match[1] ?? match[2]).filter(id => !ids.has(id)));
    if (missing.size) errors.push({message: `No element has the id ${[...missing].map(id => '#' + id).join(', ')}`});
    const lost = ['mask', 'filter', 'pattern', 'marker'].filter(tag => new RegExp(`<${tag}\\b`, 'i').test(text) && !/data-p2-/.test(text));
    if (lost.length) warnings.push(`<${lost.join('>, <')}> shows on the stage, but is lost when a person edits this costume in the vector editor`);
    if (/<text\b/i.test(text)) warnings.push('<text> uses the fonts of the viewer\'s computer; the project fonts under 字体/ are safe (font-family="GandiUI_...")');
    if (Math.max(w, h) > 2000) warnings.push(`${w}x${h} stage units is far larger than the stage`);
    return {ok: !errors.length, size: [w, h], centre, elements: (text.match(/<(path|rect|circle|ellipse|line|poly\w+|text|image|use)\b/gi) ?? []).length,
        layers: [...text.matchAll(/<g\b[^>]*>/gi)].map(match => attribute(match[0], 'inkscape:label') ?? attribute(match[0], 'data-p2-name') ?? attribute(match[0], 'id')).filter(Boolean).slice(0, 40),
        ...(errors.length ? {errors} : {}), ...(warnings.length ? {warnings} : {})};
};

const render = async (items, zoom) => {
    const wide = items.reduce((sum, item) => sum + item.size[0], 0), high = Math.max(...items.map(item => item.size[1]));
    const scale = zoom ?? Math.min(8, Math.max(0.1, 1400 / wide, 0), Math.max(0.1, 1000 / high));
    const browser = await openBrowser(60000);
    try {
        const page = await browser.newPage();
        const pad = 12, cells = items.map(({text, size: [w, h]}) =>
            `<img width="${w * scale}" height="${h * scale}" src="data:image/svg+xml;base64,${Buffer.from(text).toString('base64')}">`);
        await page.setViewport({width: Math.min(8000, Math.ceil(wide * scale + pad * (items.length + 1))), height: Math.min(8000, Math.ceil(high * scale + pad * 2))});
        await page.setContent(`<style>body{margin:0;padding:${pad}px;display:flex;gap:${pad}px;background:#60646e}img{flex:none;background:repeating-conic-gradient(#b0b0b0 0 25%,#bebebe 0 50%) 0 0/16px 16px}</style>${cells.join('')}`);
        const loaded = await page.evaluate(() => Promise.all([...document.images].map(image => image.decode().then(() => true, () => false))));
        const at = loaded.indexOf(false);
        if (at >= 0) fail(`${items[at].name}: the browser cannot draw this SVG`);
        return {bytes: Buffer.from(await page.screenshot({type: 'png'})), zoom: Math.round(scale * 100) / 100};
    } finally { await browser.close(); }
};

export const svgCommand = async (files, {preview, zoom, force}) => {
    const items = files.map(file => {
        if (!/\.svg$/i.test(file)) fail(`${file} is not an .svg file`);
        const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
        return {name: path.basename(file), text, ...checkSvg(text)};
    });
    const report = {ok: items.every(item => item.ok), files: items.map(({text: _text, ...item}) => item)};
    if (!preview || !report.ok) return report;
    if (!/\.png$/i.test(preview)) fail('--preview takes FILE.png');
    if (fs.existsSync(preview) && !force) fail(`${preview} exists; --force replaces it`);
    if (zoom !== undefined && !(Number(zoom) > 0 && Number(zoom) <= 32)) fail('--zoom is a number up to 32');
    const {bytes, zoom: used} = await render(items, zoom === undefined ? undefined : Number(zoom));
    fs.writeFileSync(preview, bytes);
    return {...report, preview: {path: path.resolve(preview), zoom: used}};
};
