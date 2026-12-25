// SPDX-License-Identifier: MIT
// The viewer must also work under file://, including browsers that disallow local fetch().
import {writeFileSync} from 'node:fs';
import {resolve} from 'node:path';

export function writeViewer(dir, manifest) {
    const {width, height, fps, frames} = manifest;
    if (![width, height, fps].every(v => Number.isFinite(v) && v > 0) ||
        !Number.isSafeInteger(manifest.every ?? 1) || (manifest.every ?? 1) < 1 ||
        !Array.isArray(frames) || !frames.length ||
        frames.some(f => !Number.isSafeInteger(f?.frame) || f.frame <= 0 ||
            typeof f.file !== 'string' || !/^frames\/[0-9]+\.png$/i.test(f.file))) {
        throw new TypeError('无效的录制尺寸、帧率、帧号或图像路径');
    }
    const file = resolve(dir, 'index.html');
    const json = JSON.stringify(manifest).replaceAll('<', '\\u003c');
    writeFileSync(file, template + '<script type="application/json" id="data">' + json +
        '</script><script>(' + viewer.toString() + ')()</script></body></html>');
    return file;
}

const template = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>逐帧查看 · Gandi 3</title>
<style>
:root{color-scheme:dark;--bg:#101217;--pane:#191c23;--line:#2d313b;--dim:#a6adbd;--ink:#edf1fa;--mint:#67ebcb;--amber:#ffca75;--mono:ui-monospace,Consolas,monospace}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.5 system-ui,"Microsoft YaHei",sans-serif;height:100dvh;display:flex;flex-direction:column}
header,.row,.tools,.transport,.events,.brand{display:flex;align-items:center;gap:10px}
header{padding:0 22px;height:60px;flex:none;border-bottom:1px solid var(--line);justify-content:space-between}
.brand{font-size:16px;font-weight:650;letter-spacing:.2px}
.brand svg{color:var(--mint);width:27px;height:27px}
.brand span{font-size:14px;color:var(--dim);font-weight:500;border-left:1px solid #424754;padding-left:15px;margin-left:4px}
.mono,output,time,.num,.key,kbd{font:13px var(--mono);font-variant-numeric:tabular-nums}
.muted,.tools,.events,.num,header .mono{color:var(--dim)}
main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) clamp(330px,26vw,430px)}
section{display:flex;flex-direction:column;min-width:0;min-height:0}
.tools{padding:12px 18px;flex-wrap:wrap;gap:6px}
#coords{margin-left:auto;color:var(--mint)}
button,select,input{font:inherit;color:inherit;min-width:0}
button,select,#number{border:1px solid var(--line);background:var(--pane);border-radius:7px;min-height:32px;padding:5px 11px}
button,select,input[type=range]{cursor:pointer}
button:hover:not(:disabled),select:hover{background:#303642;border-color:#474e5f;color:white}
button[aria-pressed=true]{background:#193c37;color:var(--mint);border-color:#317568}
button:disabled{opacity:.35;cursor:default}
:focus-visible{outline:2px solid var(--mint);outline-offset:2px}
button svg{display:block;width:17px;height:17px;fill:currentColor}
#viewport{position:relative;flex:1;min-height:150px;overflow:auto;background:#0a0b0f;background-image:radial-gradient(#1c2029 .8px,transparent .9px);background-size:16px 16px;border-block:1px solid var(--line);display:flex}
#stage{position:relative;margin:auto;flex:none;overflow:hidden;background:#050609}
#stage img,#marks{position:absolute;inset:0;width:100%;height:100%}
#stage img{image-rendering:pixelated}
#marks{cursor:crosshair}
#missing{position:absolute;inset:0;display:grid;place-items:center;color:var(--amber)}
[hidden]{display:none!important}
footer{padding:14px 18px 12px}
.transport{gap:6px;flex-wrap:wrap}
#play{background:var(--mint);color:#0c2826;border-color:transparent;padding-inline:15px}
#play:hover{background:#abf8e8}
#speed{font-family:var(--mono);margin-right:6px}
#number{width:78px;text-align:right;color:white;font:14px var(--mono);padding-inline:7px}
.time{margin-left:auto;display:flex;align-items:center;gap:7px;color:var(--dim)}
#current{color:var(--ink)}
#rail{position:relative;margin:12px 7px 8px;height:24px}
#rail canvas{position:absolute;width:100%;height:100%}
#seek{position:absolute;top:0;left:-7px;width:calc(100% + 14px);height:20px;margin:0;accent-color:var(--mint);background:none}
#strip{display:grid;gap:5px;grid-auto-flow:column;grid-auto-columns:1fr}
#strip button{padding:0;position:relative;overflow:hidden;aspect-ratio:16/10;border:2px solid transparent;min-height:0;max-height:84px;background:#0a0b10}
#strip img{width:100%;height:100%;object-fit:contain}
#strip .active{border-color:var(--mint)}
#strip span{position:absolute;bottom:1px;left:1px;background:#080911bf;color:white;border-radius:4px;font:11px var(--mono);padding:1px 4px}
#strip .active span{background:var(--mint);color:#09211d}
.events{margin-top:10px;font-size:12px;gap:14px;flex-wrap:wrap}
.events i{display:inline-block;width:7px;height:7px;border-radius:2px;margin-right:5px;background:#99a9ff}
.events .warn i{background:var(--amber)}
.events button{border:none;padding:0;background:none;min-height:20px}
.keys{margin-left:auto}
kbd{font-size:11px;border:1px solid #393e49;color:#c8cedb;border-radius:4px;padding:1px 5px}
aside{background:var(--pane);border-left:1px solid var(--line);display:flex;flex-direction:column;min-height:0;min-width:0}
.inspect{padding:16px;display:grid;gap:12px;border-bottom:1px solid var(--line)}
.inspect .row{justify-content:space-between;font-size:15px}
#actor{width:100%;background:#242831;padding:8px 10px}
#diff{font-size:12px;min-height:27px}
#readings{overflow:auto;scrollbar-color:#424856 transparent;overflow-anchor:none;padding-bottom:15px}
details{border-bottom:1px solid var(--line)}
summary{cursor:pointer;padding:12px 16px;font-weight:600;font-size:13px;overflow-wrap:anywhere}
summary::marker{color:#777e92}
dl{margin:0 10px 10px}
.entry{display:grid;grid-template-columns:minmax(78px,40%) minmax(0,1fr);align-items:baseline;padding:5px 8px;border-radius:5px;gap:8px;overflow-wrap:anywhere;font-size:13px}
dt{color:var(--dim)}
dd{margin:0;text-align:right;font:13px/1.5 var(--mono);white-space:pre-wrap}
.changed{background:#1a302f}
.changed dd,.linked{color:var(--mint)}
.old{font-size:11px;color:var(--dim);display:block}
.linked{font-size:10px;padding-left:6px}
.note{padding:7px 16px 12px;overflow-wrap:anywhere;color:var(--dim);font-size:13px}
.warning{color:var(--amber)}
@media(max-width:900px){main{grid-template-columns:minmax(0,1fr) 300px}.keys{display:none}.time{width:100%}.tools{padding-inline:10px}footer{padding:10px}.transport{gap:4px}}
@media(max-width:730px),(max-height:540px){body{height:auto}main{display:block}#viewport{flex:none;height:clamp(225px,48vh,530px)}header{padding:0 12px;height:52px}.brand span{display:none}header .mono{font-size:11px}.tools button{padding-inline:8px}.time{width:auto}aside{border:0;border-top:1px solid var(--line)}.inspect{padding:12px}.entry{padding:7px 10px}#readings{overflow:visible}}
@media(max-width:730px){#viewport{height:clamp(200px,65vw,45vh)}}
</style></head>
<body>
<header>
<div class="brand"><svg viewBox="0 0 28 28" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"><path d="M3 7h3v15h14v3H3z" fill="currentColor" stroke="none"/><rect x="9" y="3" width="16" height="16" rx="3"/><path d="m15 7 6 4-6 4z" stroke="none" fill="currentColor"/></svg>Gandi 3 <span>逐帧查看</span></div>
<span class="mono" id="meta"></span>
</header>
<main><section aria-label="帧预览">
<div class="tools">
<button id="grid" aria-pressed="false">网格</button>
<button id="positions" aria-pressed="false">位置</button>
<button id="trail" aria-pressed="false">轨迹</button>
<button id="actual" aria-pressed="false" title="切换原始图像尺寸和适应窗口">原尺寸</button>
<output id="coords">X —　Y —</output></div>
<div id="viewport"><div id="stage"><img id="image" alt="当前帧"><canvas id="marks"></canvas><div id="missing" hidden></div></div></div>
<footer>
<div class="transport">
<button id="prev" aria-label="上一帧" title="上一帧 (←)"><svg viewBox="0 0 18 18"><path d="M3 3h2v12H3zm12 0v12L6 9z"/></svg></button>
<button id="play" title="播放 / 暂停 (空格)" aria-label="播放"><svg viewBox="0 0 18 18"><path id="symbol" d="M4 2v14l12-7z"/></svg></button>
<button id="next" aria-label="下一帧" title="下一帧 (→)"><svg viewBox="0 0 18 18"><path d="M13 3h2v12h-2zM3 3v12l9-6z"/></svg></button>
<select id="speed" aria-label="播放速度"><option value=".1">0.1×</option><option value=".25">0.25×</option><option value=".5">0.5×</option><option value="1" selected>1×</option><option value="2">2×</option><option value="4">4×</option></select>
<button id="loop" aria-pressed="false" title="循环整个录制">循环</button>
<label class="time">帧 <input id="number" type="number" min="1" step="1" aria-label="跳转到帧"><span class="num" id="total"></span>　<time id="current"></time></label>
</div>
<div id="rail"><canvas id="ticks"></canvas><input type="range" id="seek" min="0" value="0" aria-label="帧进度"></div>
<div id="strip" aria-label="相邻帧"></div>
<div class="events"><button id="inputs" title="跳到下一次输入"><i></i>输入 <span id="inputCount"></span></button><button id="warnings" class="warn" title="跳到下一条警告"><i></i>警告 <span id="warningCount"></span></button>
<span class="keys"><kbd>空格</kbd> 播放　<kbd>←</kbd> <kbd>→</kbd> 单步　<kbd>Shift</kbd> 快进 10 帧</span></div>
</footer></section>
<aside><div class="inspect"><div class="row"><strong>帧检查器</strong><button id="diff" aria-pressed="false">仅看变化</button></div>
<select id="actor" aria-label="检查角色"></select>
</div><div id="readings"></div></aside>
</main>`;

// Embedded verbatim. Keep this function independent of the node process and the filesystem.
function viewer() {
    const el = id => document.getElementById(id);
    const {width, height, fps, frames, every = 1} = JSON.parse(el('data').textContent);
    const last = frames.length - 1;
    const clamp = i => Math.max(0, Math.min(last, i));
    const read = (i, name) => {
        const sprites = frames[i]?.state?.sprites;
        return sprites && Object.hasOwn(sprites, name) ? sprites[name] : undefined;
    };
    const make = (tag, parent, text, cls) => {
        const item = document.createElement(tag);
        if (text != null) item.textContent = text;
        if (cls) item.className = cls;
        parent.append(item);
        return item;
    };
    const on = id => el(id).getAttribute('aria-pressed') === 'true';
    const toggle = id => el(id).setAttribute('aria-pressed', String(!on(id)));
    const names = new Set();
    const jumps = {inputs: [], warnings: []};
    frames.forEach((f, i) => {
        for (const name of Object.keys(f.state?.sprites || {})) names.add(name);
        for (const key of Object.keys(jumps)) if (f[key]?.length) jumps[key].push(i);
    });
    const actor = el('actor');
    for (const name of names) actor.add(new Option(name, name));
    if (!names.size) {
        actor.add(new Option('未录制角色状态', ''));
        actor.disabled = true;
    }
    const byShader = [...names].find(n => read(0, n)?.engine?.gandiShader?.effects?.length);
    if (byShader) actor.value = byShader;
    let index = 0;
    let desired = 0;
    let pointer = null;
    const stage = el('stage');
    const view = el('viewport');
    const seek = el('seek');
    const number = el('number');
    number.min = frames[0].frame;
    number.max = frames[last].frame;
    el('meta').textContent = width + ' × ' + height + '　' + fps + ' FPS　' +
        (every > 1 ? '每 ' + every + ' 帧采样 · ' + frames.length + ' 张' : frames.length + ' 帧');
    el('total').textContent = '/ ' + frames[last].frame;
    seek.max = last;
    seek.disabled = el('play').disabled = !last;
    const fmt = value => {
        if (value === undefined) return '—';
        if (typeof value === 'number') return String(+value.toFixed(4));
        if (typeof value === 'string') return value || '""';
        if (typeof value === 'boolean') return value ? '是' : '否';
        if (Array.isArray(value) && value.every(n => typeof n === 'number')) return '[' + value.map(fmt).join(', ') + ']';
        return JSON.stringify(value);
    };
    const labels = {x: 'X', y: 'Y', direction: '方向', size: '大小 (%)', visible: '可见', costume: '造型',
        costumeNumber: '造型编号', layer: '图层', clones: '克隆数'};
    const panel = el('readings');
    const folded = new Map();
    function inspect() {
        const oldScroll = panel.scrollTop;
        const f = frames[index];
        const before = frames[index - 1];
        const name = actor.value;
        const sprite = read(index, name);
        const prev = read(index - 1, name);
        const diff = on('diff');
        const frag = document.createDocumentFragment();
        const note = (text, warn) => make('div', frag, text, warn ? 'note warning' : 'note');
        for (const value of f.warnings || []) note('警告　' + fmt(value), true);
        for (const value of f.inputs || []) {
            if (Number.isSafeInteger(value?.frame)) {
                const {frame, ...event} = value;
                note('第 ' + (frame + 1) + ' 帧输入　' + fmt(event));
            } else note('输入　' + fmt(value));
        }
        if (names.size && !sprite) note('本帧没有此角色');
        let found = false;
        function group(title, values = {}, previous = {}, bound = [], label = {}, key = title) {
            const box = document.createElement('details');
            box.open = !folded.get(key);
            const heading = make('summary', box, title);
            heading.onclick = () => folded.set(key, box.open);
            const rows = make('dl', box);
            for (const k of new Set([...Object.keys(values), ...Object.keys(previous)])) {
                const v = Object.hasOwn(values, k) ? values[k] : undefined;
                const old = Object.hasOwn(previous, k) ? previous[k] : undefined;
                const changed = !!before && JSON.stringify(old) !== JSON.stringify(v);
                if (diff && !changed) continue;
                const line = make('div', rows, '', changed ? 'entry changed' : 'entry');
                const field = make('dt', line, Object.hasOwn(label, k) ? label[k] : k);
                if (Array.isArray(bound) ? bound.includes(k) : Object.hasOwn(bound, k)) make('span', field, '绑定', 'linked');
                const value = make('dd', line, fmt(v));
                value.title = JSON.stringify(v) ?? '本帧已移除';
                if (changed) {
                    const oldValue = make('span', value, '第 ' + before.frame + ' 帧  ' + fmt(old), 'old');
                    oldValue.title = JSON.stringify(old) ?? '前帧不存在';
                }
            }
            if (rows.childElementCount) {
                frag.append(box);
                found = true;
            }
        }
        const props = s => Object.fromEntries(Object.keys(labels).filter(k => Object.hasOwn(s || {}, k)).map(k => [k, s[k]]));
        group('角色状态', props(sprite), props(prev), [], labels);
        group('物理刚体', sprite?.engine?.gandiPhysics?.body, prev?.engine?.gandiPhysics?.body, [],
            {vx: '水平速度', vy: '垂直速度', active: '启用', awake: '唤醒', mass: '质量', type: '类型',
                driveRemaining: '控速剩余秒数'});
        const effects = s => new Map((s?.engine?.gandiShader?.effects || []).map(e => [e.name, e]));
        const current = effects(sprite);
        const prior = effects(prev);
        for (const k of new Set([...current.keys(), ...prior.keys()])) {
            const fx = current.get(k);
            const priorFx = prior.get(k);
            group('Shader · ' + k + (!fx ? ' · 已移除' : fx.enabled === false ? ' · 已停用' : ''),
                fx?.values, priorFx?.values, fx?.bindings, {}, 'fx-' + k);
        }
        group('角色变量', sprite?.locals?.variables, prev?.locals?.variables);
        group('全局变量', f.state?.variables, before?.state?.variables);
        group('角色列表', sprite?.locals?.lists, prev?.locals?.lists);
        if (!found) note(diff ? before ? '与前一帧相比没有变化' : '第一帧没有可比较的前帧' : '本帧未记录状态');
        panel.replaceChildren(frag);
        panel.scrollTop = oldScroll;
    }

    function canvas(id) {
        const node = el(id);
        const ratio = window.devicePixelRatio || 1;
        const w = node.clientWidth;
        const h = node.clientHeight;
        const x = Math.round(w * ratio);
        const y = Math.round(h * ratio);
        if (node.width !== x || node.height !== y) {
            node.width = x;
            node.height = y;
        }
        const ctx = node.getContext('2d');
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, w, h);
        return {ctx, w, h};
    }
    const valid = s => s && Number.isFinite(s.x) && Number.isFinite(s.y) && s.visible !== false;
    function marks() {
        const {ctx, w, h} = canvas('marks');
        if (!w || !h) return;
        const x = n => (.5 + n / width) * w;
        const y = n => (.5 - n / height) * h;
        const line = (x1, y1, x2, y2, color, size = 1) => {
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.lineWidth = size;
            ctx.strokeStyle = color;
            ctx.stroke();
        };
        ctx.font = '12px monospace';
        const label = (tx, ty, text, color) => {
            const tw = ctx.measureText(text).width + 10;
            const left = Math.max(0, Math.min(tx, w - tw));
            const top = Math.max(0, Math.min(ty, h - 20));
            ctx.fillStyle = '#101421dd';
            ctx.fillRect(left, top, tw, 19);
            ctx.fillStyle = color;
            ctx.fillText(text, left + 5, top + 14);
        };
        if (on('grid')) {
            const unit = 2 ** Math.ceil(Math.log2(width * 52 / w));
            const guide = '#eaf7ff44';
            const axis = '#eefaffbf';
            for (let i = Math.ceil(-width / (2 * unit)); i <= width / (2 * unit); i++) {
                line(x(i * unit), 0, x(i * unit), h, i ? guide : axis);
                label(x(i * unit), 0, String(i * unit), 'white');
            }
            for (let i = Math.ceil(-height / (2 * unit)); i <= height / (2 * unit); i++) {
                line(0, y(i * unit), w, y(i * unit), i ? guide : axis);
                label(0, y(i * unit), String(i * unit), 'white');
            }
        }
        const name = actor.value;
        const mint = '#65ffda';
        if (on('trail')) {
            const start = Math.max(0, index - 30);
            for (let i = start + 1; i <= index; i++) {
                const a = read(i - 1, name);
                const b = read(i, name);
                if (!valid(a) || !valid(b)) continue;
                ctx.globalAlpha = 1 - (index - i) / 32;
                line(x(a.x), y(a.y), x(b.x), y(b.y), '#12172f', 4);
                line(x(a.x), y(a.y), x(b.x), y(b.y), mint, 2);
                ctx.fillStyle = 'white';
                ctx.fillRect(x(a.x) - 1.5, y(a.y) - 1.5, 3, 3);
            }
            ctx.globalAlpha = 1;
        }
        if (on('positions') || on('trail')) {
            const list = on('positions') ? Object.keys(frames[index].state?.sprites || {}).filter(k => k !== name) : [];
            list.push(name);
            for (const key of list) {
                const target = read(index, key);
                if (!valid(target)) continue;
                const a = x(target.x);
                const b = y(target.y);
                if (a < 0 || a > w || b < 0 || b > h) continue;
                const color = key === name ? mint : '#fff';
                ctx.beginPath();
                ctx.arc(a, b, 6, 0, Math.PI * 2);
                ctx.fillStyle = '#141321ba';
                ctx.fill();
                ctx.strokeStyle = color;
                ctx.lineWidth = 2;
                ctx.stroke();
                label(a + 8, b - 24, key + '  ' + fmt(target.x) + ', ' + fmt(target.y), color);
            }
        }
        if (pointer && on('grid')) {
            line(pointer.x, 0, pointer.x, h, mint);
            line(0, pointer.y, w, pointer.y, mint);
        }
    }

    const cursor = e => {
        const rect = stage.getBoundingClientRect();
        pointer = {x: e.clientX - rect.left, y: e.clientY - rect.top};
        const x = Math.round((pointer.x / rect.width - .5) * width);
        const y = Math.round((.5 - pointer.y / rect.height) * height);
        el('coords').textContent = 'X ' + x + '　Y ' + y;
        if (on('grid')) marks();
    };
    stage.onpointermove = cursor;
    stage.onpointerleave = () => {
        pointer = null;
        el('coords').textContent = 'X —　Y —';
        marks();
    };
    stage.onclick = e => {
        cursor(e);
        if (!on('positions')) return;
        let best = 18;
        for (const name of names) {
            const s = read(index, name);
            if (!valid(s)) continue;
            const distance = Math.hypot((.5 + s.x / width) * stage.clientWidth - pointer.x,
                (.5 - s.y / height) * stage.clientHeight - pointer.y);
            if (distance < best) {
                actor.value = name;
                best = distance;
            }
        }
        inspect();
        marks();
    };

    const strip = el('strip');
    let stripKey;
    function thumbnails() {
        const count = Math.min(last + 1, Math.max(3, Math.min(11, Math.floor(strip.clientWidth / 87))));
        const start = Math.floor(index / count) * count;
        const first = Math.max(0, Math.min(start, last + 1 - count));
        const key = first + '/' + count;
        if (key !== stripKey) {
            stripKey = key;
            strip.replaceChildren();
            for (let i = first; i < first + count; i++) {
                const b = make('button', strip);
                b.dataset.index = i;
                b.title = '跳转到第 ' + frames[i].frame + ' 帧';
                b.onclick = () => go(i);
                const img = make('img', b);
                img.alt = '';
                img.onerror = () => { img.hidden = true; b.title = '无法读取 ' + frames[i].file; };
                img.src = frames[i].file;
                make('span', b, frames[i].frame);
            }
        }
        for (const b of strip.children) b.classList.toggle('active', Number(b.dataset.index) === index);
    }
    function resize() {
        const scale = on('actual') ? 1 : Math.min(view.clientWidth / width, view.clientHeight / height);
        stage.style.width = Math.floor(width * scale) + 'px';
        stage.style.height = Math.floor(height * scale) + 'px';
        const {ctx, w, h} = canvas('ticks');
        for (const key of Object.keys(jumps)) {
            ctx.fillStyle = key === 'inputs' ? '#99a9ff' : '#ffca75';
            for (const i of jumps[key]) ctx.fillRect(Math.min(w - 3, w * i / Math.max(1, last)), h - 5, 3, 5);
        }
        thumbnails();
        marks();
    }
    let playing = false;
    let raf = 0;
    let anchor = 0;
    let began = 0;
    let loading = false;
    const cache = new Map();
    function preload(i) {
        if (!cache.has(i)) {
            const image = new Image();
            image.src = frames[i].file;
            cache.set(i, image);
        }
        return cache.get(i);
    }
    function show(i) {
        desired = clamp(i);
        const target = desired;
        const image = preload(target);
        // Never display new readings on the previous image, even while scrubbing uncached frames.
        const present = () => {
            if (desired !== target) return;
            loading = false;
            index = target;
            const f = frames[index];
            const missing = !image.naturalWidth;
            image.hidden = missing;
            image.id = 'image';
            image.alt = '第 ' + f.frame + ' 帧';
            if (stage.firstElementChild !== image) stage.firstElementChild.replaceWith(image);
            el('missing').hidden = !missing;
            el('missing').textContent = missing ? '无法读取 ' + f.file : '';
            seek.value = index;
            seek.setAttribute('aria-valuetext', '第 ' + f.frame + ' 帧');
            number.value = f.frame;
            el('current').textContent = (f.frame / fps).toFixed(3) + ' s';
            el('prev').disabled = !index;
            el('next').disabled = index === last;
            inspect();
            thumbnails();
            marks();
            for (const n of cache.keys()) if (n < index - 2 || n > index + 6) cache.delete(n);
            for (let n = index + 1; n <= Math.min(index + 6, last); n++) preload(n);
        };
        loading = true;
        if (image.complete) present();
        else image.onload = image.onerror = present;
    }
    function play(enabled) {
        cancelAnimationFrame(raf);
        playing = enabled && last > 0;
        el('play').setAttribute('aria-label', playing ? '暂停' : '播放');
        el('symbol').setAttribute('d', playing ? 'M4 2h4v14H4zm7 0h4v14h-4z' : 'M4 2v14l12-7z');
        if (!playing) return;
        if (desired === last) show(0);
        anchor = desired;
        began = performance.now();
        raf = requestAnimationFrame(tick);
    }
    function tick(time) {
        if (!playing) return;
        if (!loading) {
            const advance = Math.floor(Math.max(0, time - began) * fps * Number(el('speed').value) / (1000 * every));
            const i = anchor + advance;
            if (i > last && !on('loop')) {
                if (desired !== last) show(last);
                play(false);
                return;
            }
            const next = i % frames.length;
            if (next !== desired) show(next);
        }
        raf = requestAnimationFrame(tick);
    }
    function go(i) {
        play(false);
        show(i);
    }
    for (const key of Object.keys(jumps)) {
        const points = jumps[key];
        const button = el(key);
        button.disabled = !points.length;
        button.querySelector('span').textContent = points.length;
        button.onclick = () => go(points.find(i => i > desired) ?? points[0]);
    }
    el('prev').onclick = () => go(desired - 1);
    el('next').onclick = () => go(desired + 1);
    el('play').onclick = () => play(!playing);
    el('speed').onchange = () => { if (playing) play(true); };
    for (const id of ['grid', 'positions', 'trail', 'loop', 'diff', 'actual']) {
        el(id).onclick = () => {
            toggle(id);
            if (id === 'diff') inspect();
            else if (id === 'actual') resize();
            else marks();
        };
    }
    actor.onchange = () => { inspect(); marks(); };
    seek.oninput = () => go(Number(seek.value));
    number.onfocus = () => { play(false); number.select(); };
    number.onchange = () => {
        const frame = Math.round(Number(number.value));
        const i = frames.findIndex(f => f.frame >= frame);
        go(number.value ? (i === -1 ? last : i) : desired);
    };
    number.onkeydown = e => {
        if (e.key === 'Escape') number.value = frames[index].frame;
        if (e.key === 'Enter' || e.key === 'Escape') number.blur();
    };
    document.onkeydown = e => {
        if (e.ctrlKey || e.metaKey || e.altKey || e.target === number || e.target.tagName === 'SELECT') return;
        const amount = e.shiftKey ? 10 : 1;
        if (e.code === 'Space') {
            if (!e.repeat) play(!playing);
        } else if (e.key === 'ArrowLeft') go(desired - amount);
        else if (e.key === 'ArrowRight') go(desired + amount);
        else if (e.key === 'Home') go(0);
        else if (e.key === 'End') go(last);
        else return;
        e.preventDefault();
    };
    document.onvisibilitychange = () => { if (document.hidden) play(false); };
    new ResizeObserver(resize).observe(view);
    resize();
    show(0);
}
