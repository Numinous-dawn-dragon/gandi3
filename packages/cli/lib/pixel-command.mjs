/** gandi pixel: run a drawing script, write its costumes and animation clips, show the result. See gandi guide pixel. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {drawArt, Layer} from './pixel-art.mjs';
import {boundsOf, decodeDrawing, encodeDrawing, encodeGif, encodePng, enlarge, flatten, markOf} from './pixel-file.mjs';
import {decodePng, describePicture, pngToText} from './image-text.mjs';

const fail = (message, details) => { throw Object.assign(new Error(message), {code: 'E_PIXEL', ...(details ? {details} : {})}); };
const SCRIPT = /\.pixel\.mjs$/i;
const hashOf = text => createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex').slice(0, 16);

const markIn = file => {
    try { return JSON.parse(markOf(fs.readFileSync(file)) ?? 'null'); } catch { return null; }
};

/** Pictures of a PNG file: its layers when the editor or this CLI wrote it, one layer otherwise. Enlarged art is reduced. */
const readArt = file => {
    const bytes = fs.readFileSync(file), saved = decodeDrawing(bytes);
    if (saved) return saved;
    const {width, height, pixels} = decodePng(bytes);
    const words = new Uint32Array(Uint8Array.from(pixels).buffer);
    const cell = [16, 12, 10, 8, 6, 5, 4, 3, 2].find(f => width % f === 0 && height % f === 0 &&
        words.every((word, i) => { const x = i % width, y = Math.floor(i / width); return word === words[(y - y % f) * width + x - x % f]; })) ?? 1;
    const small = new Uint32Array(width / cell * (height / cell)).map((_, i) => words[Math.floor(i / (width / cell)) * cell * width + i % (width / cell) * cell]);
    return {width: width / cell, height: height / cell, cell, centre: [width / cell / 2, height / cell / 2], palette: [],
        layers: [{name: 'art', kind: 'paint', pixels: new Uint8ClampedArray(small.buffer)}]};
};
const paintsOf = layers => layers.flatMap(layer => layer.kind === 'group' ? paintsOf(layer.children) : layer.kind === 'paint' ? [layer] : []);

/** art.open: an existing PNG as a stamp; .layers holds its layers by name. */
const openArt = (file, dir) => {
    const {width, height, layers} = readArt(path.resolve(dir, file)), paints = paintsOf(layers);
    const stampOf = pixels => { const stamp = new Layer(null, width, height); stamp.pixels.set(pixels); return stamp; };
    return Object.assign(stampOf(flatten(paints, width, height)), {layers: Object.fromEntries(paints.map(layer => [layer.name, stampOf(layer.pixels)]))});
};

const run = async file => {
    const module = await import(`${pathToFileURL(file)}?at=${fs.statSync(file).mtimeMs}`).catch(error => broken(error, file));
    if (typeof module.default !== 'function') fail(`${path.basename(file)} must export default art => { ... } (gandi guide pixel)`);
    return drawArt(art => module.default(Object.assign(art, {open: name => openArt(name, path.dirname(file))}))).catch(error => broken(error, file));
};
const broken = (error, file) => {
    const line = new RegExp(`${path.basename(file).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^:\\s]*:(\\d+)`).exec(decodeURI(String(error?.stack).replace(/%(?![0-9A-F]{2})/gi, '%25')))?.[1];
    fail(`${path.basename(file)}${line ? ` line ${line}` : ''}: ${error?.message ?? error}`);
};

/** Pictures side by side on a checkerboard, one clip per row, every pixel zoomed. */
const contactSheet = (rows, zoom) => {
    const gap = 2, width = Math.max(...rows.map(row => row.reduce((sum, p) => sum + p.width + gap, gap)));
    const height = rows.reduce((sum, row) => sum + Math.max(...row.map(p => p.height)) + gap, gap);
    const pixels = new Uint8ClampedArray(width * height * 4).fill(255);
    for (let y = 0, p = 0; y < height; y++) for (let x = 0; x < width; x++, p += 4) pixels.set([96, 100, 110], p);
    let top = gap;
    for (const row of rows) {
        let left = gap;
        for (const picture of row) {
            const flat = flatten(picture.layers, picture.width, picture.height);
            for (let y = 0, p = 0; y < picture.height; y++) for (let x = 0; x < picture.width; x++, p += 4) {
                const at = ((top + y) * width + left + x) * 4, a = flat[p + 3] / 255, back = (x >> 2) + (y >> 2) & 1 ? 176 : 190;
                for (let i = 0; i < 3; i++) pixels[at + i] = flat[p + i] * a + back * (1 - a);
            }
            left += picture.width + gap;
        }
        top += Math.max(...row.map(p => p.height)) + gap;
    }
    const scale = zoom ?? Math.max(1, Math.min(12, Math.floor(1400 / width), Math.floor(1400 / height)));
    if (width * scale > 8192 || height * scale > 8192) fail('The preview would be over 8192 pixels; use a smaller --zoom or --only NAME');
    return {bytes: encodePng(enlarge(pixels, width, {x: 0, y: 0, width, height}, scale)), zoom: scale, width: width * scale, height: height * scale};
};

const gifOf = ({pictures, fps, loop}, zoom) => {
    const [{width, height}] = pictures;
    const scale = zoom ?? Math.max(1, Math.min(12, Math.floor(480 / Math.max(width, height))));
    const frames = pictures.map(picture => ({...enlarge(flatten(picture.layers, width, height), width, {x: 0, y: 0, width, height}, scale),
        seconds: picture.duration / fps}));
    return encodeGif(loop === 'pingpong' ? [...frames, ...frames.slice(1, -1).reverse()] : frames, loop === 'loop' || loop === 'pingpong');
};

/** Put the clips into the sprite's 动画.json, keeping other clips, and events, sounds and tracks of the same ones. */
const mergeClips = (file, clips, gone) => {
    let whole = {};
    if (fs.existsSync(file)) try { whole = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { fail(`${file} is not valid JSON`); }
    const value = whole.value ?? whole, list = Array.isArray(value.clips) ? [...value.clips] : [];
    for (const clip of clips) {
        const at = list.findIndex(item => item.name === clip.name);
        const {auto: _auto, ...kept} = at < 0 ? {} : list[at];
        list.splice(at < 0 ? list.length : at, 1, {...kept, name: clip.name, fps: clip.fps, loop: clip.loop,
            frames: {...kept.frames, '': clip.pictures.map(picture => ({costume: picture.name, d: picture.duration}))}});
    }
    const next = {...value, clips: list.filter(clip => !(clip.frames?.['']?.length && clip.frames[''].every(frame => gone.has(frame.costume))))};
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, JSON.stringify(whole.value ? {...whole, value: next} : next, null, 2) + '\n');
};

const describe = picture => {
    const flat = flatten(picture.layers, picture.width, picture.height), colours = new Set(new Uint32Array(flat.buffer));
    const box = boundsOf(flat, picture.width, picture.height);
    return {name: picture.name, pixels: box ? `${box.width}x${box.height}` : 'empty',
        stage: box ? `${box.width * picture.cell / 2}x${box.height * picture.cell / 2}` : '0x0', colours: colours.size - (flat.some((v, i) => i % 4 === 3 && !v) ? 1 : 0),
        layers: picture.layers.map(layer => layer.name)};
};

const draw = async (file, {output, preview, only, zoom, text, force}) => {
    if (!SCRIPT.test(file)) fail('A drawing script is called NAME.pixel.mjs');
    const source = path.resolve(file), script = path.basename(source);
    if (!fs.existsSync(source)) fail(`${file} does not exist`);
    const dir = output ? path.resolve(output) : path.basename(path.dirname(source)) === '造型' ? path.dirname(source) : null;
    if (!dir && !preview && !text) fail('Keep the script in <sprite>/造型/, or say where the costumes go: --output DIR. --preview FILE.png only shows them');
    const {pictures, clips} = await run(source);

    const shown = only ? clips.filter(clip => clip.name === only) : clips;
    const loose = pictures.filter(p => only ? p.name === only : !clips.some(clip => clip.pictures.includes(p)));
    if (only && !shown.length && !loose.length) fail(`--only ${only}: the script draws ${[...clips.map(c => c.name), ...pictures.map(p => p.name)].join(', ')}`);
    const rows = [...shown.map(clip => clip.pictures), ...loose.map(picture => [picture])];
    const report = {ok: true, script, ...(dir ? {dir} : {}), clips: clips.map(({name, fps, loop, pictures: list}) =>
        ({name, fps, loop, frames: list.length, seconds: Math.round(list.reduce((sum, p) => sum + p.duration, 0) / fps * 100) / 100})),
    costumes: pictures.map(describe)};
    const warnings = report.costumes.filter(item => item.pixels === 'empty').map(item => `${item.name} is empty`);
    for (const clip of clips) clip.pictures.forEach((picture, i, all) => {
        const next = all[i + 1];
        if (next && next.layers.length === picture.layers.length && next.layers.every((layer, k) => Buffer.from(layer.pixels.buffer).equals(Buffer.from(picture.layers[k].pixels.buffer))))
            warnings.push(`${picture.name} and ${next.name} are the same picture; frame.hold(2) shows one longer`);
    });
    if (warnings.length) report.warnings = warnings;

    let sheet = null;
    if (preview && /\.gif$/i.test(preview)) {
        if (!shown.length) fail('A .gif preview needs an art.clip; use .png for single pictures');
        fs.writeFileSync(preview, gifOf(shown[0], zoom));
        report.preview = {path: path.resolve(preview), clip: shown[0].name};
    } else if (preview || text) {
        sheet = contactSheet(rows, zoom);
        if (preview) {
            if (!/\.png$/i.test(preview)) fail('--preview takes FILE.png (all pictures) or FILE.gif (one clip playing)');
            fs.writeFileSync(preview, sheet.bytes);
            report.preview = {path: path.resolve(preview), zoom: sheet.zoom, size: `${sheet.width}x${sheet.height}`, rows: [...shown.map(c => c.name), ...loose.map(p => p.name)]};
        }
        if (text) report.text = describePicture(pngToText(sheet.bytes, {cols: 160}));
    }
    if (!dir) return report;

    const hash = hashOf(fs.readFileSync(source, 'utf8')), names = new Set(pictures.map(p => p.name.toLowerCase()));
    fs.mkdirSync(dir, {recursive: true});
    const files = fs.readdirSync(dir), edited = [], twins = [];
    for (const name of files) {
        const match = /^(.+?)\.(png|svg|ui\.json|pixels\.txt)$/i.exec(name);
        if (!match || !names.has(match[1].toLowerCase())) continue;
        if (match[2].toLowerCase() !== 'png') twins.push(name);
        else if (markIn(path.join(dir, name))?.script !== script) edited.push(name);
    }
    if (twins.length) fail(`${twins.join(', ')}: another source of the same costume. Delete it first, or give the drawing another name`);
    if (edited.length && !force) fail(`${edited.join(', ')} ${edited.length > 1 ? 'were' : 'was'} not drawn by ${script}, or edited since (by hand in the editor?). ` +
        '--force replaces; to build on the edited picture use art.open in the script', {files: edited});
    const mark = JSON.stringify({script, hash}), written = [];
    for (const picture of pictures) {
        fs.writeFileSync(path.join(dir, picture.name + '.png'), encodeDrawing(picture, {crop: picture.crop, mark}));
        written.push(picture.name + '.png');
    }
    const removed = files.filter(name => /\.png$/i.test(name) && !names.has(name.slice(0, -4).toLowerCase()) && markIn(path.join(dir, name))?.script === script);
    for (const name of removed) fs.unlinkSync(path.join(dir, name));
    if (removed.length) report.removed = removed;
    report.written = written.length;
    if (clips.length && path.basename(dir) === '造型') {
        const rig = path.join(path.dirname(dir), '装配', '@角色', '动画.json');
        mergeClips(rig, clips, new Set(removed.map(name => name.slice(0, -4))));
        report.animation = rig;
    }
    report.next = 'gandi push DIR, or gandi build DIR --output game.sb3 --preview shot.png';
    return report;
};

const info = file => {
    const art = readArt(path.resolve(file));
    const tree = layers => layers.map(layer => ({name: layer.name, kind: layer.kind ?? 'paint', ...(layer.visible === false ? {visible: false} : {}),
        ...((layer.opacity ?? 1) < 1 ? {opacity: layer.opacity} : {}), ...(layer.blend && layer.blend !== 'normal' ? {blend: layer.blend} : {}),
        ...(layer.clip ? {clip: true} : {}), ...(layer.children ? {children: tree(layer.children)} : {})}));
    const flat = flatten(paintsOf(art.layers), art.width, art.height), colours = new Map();
    for (let p = 0; p < flat.length; p += 4) if (flat[p + 3]) {
        const key = '#' + [...flat.subarray(p, p + 3)].map(v => v.toString(16).padStart(2, '0')).join('');
        colours.set(key, (colours.get(key) ?? 0) + 1);
    }
    return {ok: true, width: art.width, height: art.height, scale: art.cell / 2, centre: art.centre, layers: tree(art.layers),
        colours: colours.size, mostUsed: [...colours].sort((a, b) => b[1] - a[1]).slice(0, 32).map(([colour]) => colour), drawnBy: markIn(path.resolve(file))?.script ?? null};
};

export const pixelCommand = async (mode, file, options) => {
    if (mode === 'info') return info(file);
    if (mode !== 'draw') fail('Use gandi pixel draw FILE.pixel.mjs or gandi pixel info FILE.png');
    const zoom = options.zoom === undefined ? undefined : Number(options.zoom);
    if (zoom !== undefined && !(Number.isInteger(zoom) && zoom >= 1 && zoom <= 32)) fail('--zoom is a whole number, 1..32');
    return draw(file, {...options, zoom});
};

/** Notes for push and build: scripts that changed after their costumes were drawn, or were never drawn. */
export const staleDrawings = (root, files) => files.filter(file => SCRIPT.test(file) && /\/造型\/[^/]+$/.test(file)).flatMap(file => {
    const dir = path.dirname(path.join(root, file)), script = path.basename(file);
    const marks = fs.readdirSync(dir).filter(name => /\.png$/i.test(name)).map(name => markIn(path.join(dir, name))).filter(mark => mark?.script === script);
    const hash = hashOf(fs.readFileSync(path.join(root, file), 'utf8'));
    return marks.length && marks.every(mark => mark.hash === hash) ? [] :
        [`${file}: ${marks.length ? 'changed since its costumes were drawn' : 'none of its costumes are here'}; run gandi pixel draw ${JSON.stringify(path.join(root, file))}`];
});
