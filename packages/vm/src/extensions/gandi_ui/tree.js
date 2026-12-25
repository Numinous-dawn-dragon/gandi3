const schema = require('./schema');
const {layout, pick, point, local, inside} = require('./layout');
const paint = require('./paint');
const {context} = require('./coverage');
const {create, coerce, fields, own, kinds, clamp, iconRef, parts} = schema;
const partKeys = Object.keys(parts);
const Input = require('./input');
const motion = require('./motion');
const tracks = require('./tracks');
const costumes = require('./costumes');
const params = require('./parameters');
const views = require('./data-view');
const bindings = require('./bindings');
const {Library, styleKeys} = require('./library');

let serial = 0;
const makeNode = p => ({
    p, ref: '@ui:' + (++serial), children: [], visible: [], transition: 1, art: [], items: [],
    tracks: new Map(), source: Object.create(null), display: '', start: 0, end: 0
});
const depth = n => n.parent ? 1 + depth(n.parent) : 0;
const height = n => n.children.reduce((h, c) => Math.max(h, 1 + height(c)), 1);

class Tree extends Input {
    constructor (host, stage, records, preview = false, scope = '') {
        super();
        this.host = host;
        this.stage = stage;
        this.preview = preview;
        this.root = makeNode(create('group', ''));
        this.nodes = new Map();
        this.costumeInstances = new Map();
        this.manualCostumes = new Set();
        this.members = new Map();
        this.badges = new Map();
        this.effects = new Set();
        this.links = new Set();
        this.bindings = new Set();
        this.dataCache = new WeakMap();
        this.rowSerial = 0;
        this.hitRevision = 0;
        this.refs = new Map();
        this.ids = new Map();
        this.order = [];
        this.windows = [];
        this.width = host.runtime.stageWidth || 480;
        this.height = host.runtime.stageHeight || 360;
        this.dirty = true;
        this.result = '';
        this.library = new Library(records);
        this.revealed = new Set();
        this.library.mount(this, scope);
        this.scope = scope && this.get(scope);
        if (this.scope) this.revealed.add(this.scope);
        for (const n of this.nodes.values()) if (n.styleFrom) this.syncStyle(n);
    }

    syncStyle (n) {
        const source = this.get(n.styleFrom);
        const row = this.library.byName.get(n.styleFrom);
        if (!row || row.styleFrom || row.instanceOf || row.kind !== n.p.kind) return;
        // 单独打开一张界面时，外观来源可能在另一张界面里，无须将它实例化。
        const values = source ? source.p : {...create(row.kind, row.name), ...row};
        for (const key of styleKeys) {
            if (n.localStyle.has(key) || n.source[key] || n.p[key] === values[key]) continue;
            n.p[key] = coerce(key, values[key], n.p.kind);
            this.dirty = true;
        }
    }

    get modal () {
        const win = this.windows[this.windows.length - 1];
        return win && win.node;
    }

    get (name) {
        return this.refs.get(String(name)) || this.nodes.get(String(name)) || this.ids.get(String(name));
    }

    properties (kind, name, parent, row) {
        const p = create(kind, name, parent, typeof row.id === 'string' ? row.id : '');
        for (const key of Object.keys(fields)) {
            if (own(row, key) && ['number', 'boolean', 'string'].includes(typeof row[key])) p[key] = coerce(key, row[key], kind);
        }
        return p;
    }

    add (kind, name, parent = this.root, row = {}) {
        if (!own(kinds, kind) || !name || this.get(name) || name.startsWith('@ui:') || name.startsWith('@design:') || !parent ||
            parent.virtual || depth(parent) >= 64 || this.nodes.size >= 20000) return null;
        const p = this.properties(kind, name, parent.p.name, row);
        const n = makeNode(p);
        n.artwork = row.artwork;
        n.parent = parent;
        parent.children.push(n);
        this.nodes.set(name, n);
        this.refs.set(n.ref, n);
        if (row.binding) bindings.configure(this, n, row.binding);
        if (p.id) this.ids.set('@design:' + p.id, n);
        if (p.visible && p.duration && !this.preview) this.appear(n);
        this.dirty = true;
        return n;
    }

    reparent (n, parent, index, keep) {
        if (!n || !parent || n.virtual || parent.virtual || inside(parent, n) || depth(parent) + height(n) > 64) return;
        this.ensure();
        const pivot = () => point(n.matrix, n.w * n.p.pivotX / 100, n.h * n.p.pivotY / 100);
        const old = keep && n.onStage && pivot();
        n.parent.children.splice(n.parent.children.indexOf(n), 1);
        n.parent = parent;
        n.p.parent = parent.p.name;
        parent.children.splice(clamp(index, 0, parent.children.length), 0, n);
        this.dirty = true;
        if (old) {
            this.ensure();
            if (!n.onStage) return;
            const before = local(parent.matrix, ...old);
            const after = local(parent.matrix, ...pivot());
            this.set(n, 'dx', n.p.dx + before[0] - after[0]);
            this.set(n, 'dy', n.p.dy - before[1] + after[1]);
        }
    }

    copy (n, parent, name) {
        if (!n || n.virtual || !parent || inside(parent, n)) return null;
        const clone = this.add(n.p.kind, name, parent, {...n.p, id: ''});
        if (clone) {
            clone.art = n.art.slice();
            clone.artwork = n.artwork;
            clone.origin = n.origin || n.p.name;
            clone.owner = n.owner;
            for (const child of n.children) {
                if (child !== n.slotNode) this.copy(child, clone, name + '/' + child.p.name);
            }
        }
        return clone;
    }

    remove (n) {
        if (!n || n.virtual) return;
        if (!this.refs.has(n.ref)) return;
        if (n.member) {
            this.members.delete(n.member);
            this.host.restoreMember(n.member);
        }
        if (n.badge) this.badges.delete(n.badge);
        if (n.materials) this.host.runtime.gameShaders?.releaseUI(n);
        this.effects.delete(n);
        this.links.delete(n);
        this.bindings.delete(n);
        this.manualCostumes.delete(n);
        this.release(n);
        for (const c of n.children.slice()) this.remove(c);
        n.parent.children.splice(n.parent.children.indexOf(n), 1);
        if (this.nodes.get(n.p.name) === n) this.nodes.delete(n.p.name);
        if (n.parent.view?.body === n) n.parent.view = null;
        this.refs.delete(n.ref);
        if (n.p.id) this.ids.delete('@design:' + n.p.id);
        motion.dispose(n);
        this.dirty = true;
    }

    variable (key, type = '', owner) {
        if (!key || !this.stage) return null;
        if (owner && owner.variables) {
            const local = own(owner.variables, key) ? owner.variables[key] : owner.lookupVariableByNameAndType(key, type);
            if (local && local.type === type) return local;
        }
        const vars = this.stage.variables;
        const value = vars && own(vars, key) && vars[key].type === type ?
            vars[key] : this.stage.lookupVariableByNameAndType(key, type);
        return this.previewLists?.get(value) || value;
    }

    set (n, key, raw, source = 'script') {
        if (!n || !own(fields, key)) return;
        const p = n.p;
        if (source !== 'animation') this.stop(n, key);
        let v = coerce(key, raw, p.kind);
        if (key === 'value') {
            if (p.kind === 'toggle') v = v ? 1 : 0;
            if (p.kind === 'slider' || p.kind === 'progress') {
                if (p.step) v = Number((p.min + Math.round((v - p.min) / p.step) * p.step).toFixed(8));
                v = clamp(v, Math.min(p.min, p.max), Math.max(p.min, p.max));
            }
            if (n.binding?.props && own(n.binding.props, 'value')) {
                if (source === 'player' || source === 'script') bindings.write(this, n, v);
            } else if (p.parameter && p.writable && source !== 'binding' && !this.preview) {
                params.put(this, params.scope(n, p.parameter) || n, p.parameter, v);
            } else if (p.bind && p.writable && source !== 'binding' && !this.preview) {
                const variable = this.variable(p.bind, '', n.owner);
                if (variable) variable.value = v;
            }
        }
        if (p[key] === v) {
            if (key === 'slotContent' && (!v || this.refs.has(n.slotNode?.ref))) n.slotError = '';
            return;
        }
        if (key === 'slotContent' && !this.fillSlot(n, v)) return;
        p[key] = v;
        n.source[key] = source;
        this.dirty = true;
        if ((key === 'enabled' || key === 'visible') && !v) this.release(n);
        if (key === 'visible' && v && p.duration) this.appear(n);
        if (key === 'value' && source === 'player') this.emit(n, 'change');
    }

    // 组本身是插槽。只替换它托管的子树，作者手绘的底板、装饰与交互仍属于原来的组。
    fillSlot (n, source) {
        if (n.virtual || n.p.kind === 'list') return false;
        const old = n.slotNode;
        let next = null;
        try {
            if (source) {
                const definition = bindings.sourceFor(this, n, source);
                const name = '@slot:' + n.ref + ':' + (++this.rowSerial);
                next = costumes.definition(definition) ? costumes.mount(this, definition, name, n.owner, n) :
                    this.library.instantiate(this, source, n, name);
                if (!next) throw Error('无法使用此组件 ' + source);
            }
        } catch (error) {
            if (source === n.p.slotContent) n.slotSource = source;
            n.slotError = error.message;
            return false;
        }
        n.slotSource = source;
        n.slotError = '';
        if (old) this.remove(old);
        n.slotNode = next || null;
        return true;
    }

    stop (n, key) {
        if (!n) return;
        tracks.stop(n.tracks, key);
        if (n.releaseSpeed && (key === 'dx' || key === 'dy')) delete n.releaseSpeed[key];
    }

    tween (n, key, to, secs, mode, end, options) {
        if (!n || !this.refs.has(n.ref) || (key !== 'transition' && (!own(fields, key) || typeof n.p[key] !== 'number'))) return null;
        if (key === 'dx' || key === 'dy') {
            // 拖动期间位置由被捕获的指针决定，避免循环里的追随积木与玩家争抢。
            if (n.p.draggable && this.pressed(n)) return null;
            if (n.releaseSpeed && own(n.releaseSpeed, key)) {
                options = {velocity: n.releaseSpeed[key], ...options};
                delete n.releaseSpeed[key];
            }
        }
        const from = key === 'transition' ? n.transition : n.p[key];
        const old = n.tracks.get(key);
        if (!old && from === to && !options?.velocity && !end) return null;
        const track = tracks.play(n.tracks, key, from, to, secs, mode, n.p, options, end);
        if (track !== old) this.animate(n, key, track, 0);
        return track;
    }

    animate (n, key, track, dt) {
        if (dt) tracks.step(track, dt);
        if (track.elapsed < 0) return;
        if (key === 'transition') {
            n.transition = Math.max(0, track.value);
            this.dirty = true;
        } else this.set(n, key, track.value, 'animation');
        if (track.done) {
            n.tracks.delete(key);
            const end = track.end;
            track.end = null;
            if (end) end();
        }
    }

    tweenLayer (n, layer, key, to, secs, mode, options) {
        return motion.tweenLayer(this, n, layer, key, to, secs, mode, options);
    }

    impulse (n, layer, key, speed, secs, mode = 'spring', options) {
        return motion.impulse(this, n, layer, key, speed, secs, mode, options);
    }

    layerAction (n, layer, action, secs = 0.3, mode = 'spring') {
        return motion.layerAction(this, n, layer, action, secs, mode);
    }

    layerValue (n, layer, key) {
        return motion.layerValue(n, layer, key);
    }

    disposeAnimations () {
        for (const win of this.windows) win.done = true;
        this.windows.length = 0;
        for (const n of this.nodes.values()) {
            motion.dispose(n);
            n.transition = 1;
            n.waves = n.shift = null;
            n.speed = 0;
        }
        this.effects.clear();
        this.dirty = true;
    }

    appear (n) {
        this.stop(n, 'transition');
        n.transition = 0;
        this.tween(n, 'transition', 1, n.p.duration, n.p.easing);
    }

    open (n, secs, mode, context) {
        if (!n || n.virtual) return null;
        if (!this.refs.has(n.ref)) return null;
        const old = this.windows.find(win => win.node === n);
        if (old) {
            if (this.modal !== n) return old;
            old.closing = false;
        } else {
            this.cancel();
            this.windows.push({node: n, previous: this.focus, done: false});
            this.focusOn(null);
            this.stop(n, 'transition');
            n.transition = 0;
            n.p.visible = true;
        }
        n.itemContext = context;
        this.tween(n, 'transition', 1, secs, mode);
        return this.windows[this.windows.length - 1];
    }

    close (n, secs, result) {
        if (!n || this.modal !== n) return;
        const win = this.windows[this.windows.length - 1];
        win.closing = true;
        this.cancel();
        this.tween(n, 'transition', 0, secs, 'smooth', () => {
            this.result = win.result = result;
            this.set(n, 'visible', false);
            this.emit(n, 'close', {value: result});
        });
    }

    release (n) {
        for (const [key, c] of this.captures) {
            if (inside(c.n, n)) this.cancel(key);
        }
        if (this.focus && inside(this.focus, n)) this.focusOn(null);
        if (this.hover && inside(this.hover, n)) this.hover = null;
        for (let i = this.windows.length - 1; i >= 0; i--) {
            const win = this.windows[i];
            if (!inside(win.node, n)) continue;
            this.windows.splice(i, 1);
            win.done = true;
            this.stop(win.node, 'transition');
            win.node.transition = 1;
            if (i === this.windows.length && win.previous && !inside(win.previous, n) && this.refs.has(win.previous.ref)) {
                this.focusOn(win.previous);
            }
        }
    }

    resolve (n, item, index) {
        const p = n.p;
        if (index === undefined) {
            const data = n.itemContext || n.parent.contextData;
            n.contextData = data;
            if (data) ({item, index} = data);
        }
        const scope = p.parameter && params.scope(n, p.parameter);
        const bound = n.binding?.props && own(n.binding.props, 'value');
        if (scope && !n.editing && !bound) {
            this.set(n, 'value', scope.params[p.parameter], 'binding');
        } else if (p.bind && !n.editing && !bound && !(this.preview && n.source.value === 'player')) {
            const variable = this.variable(p.bind, '', n.owner);
            if (variable) this.set(n, 'value', variable.value, 'binding');
        }
        let text = p.text;
        let icons = null;
        let offset = 0;
        if (n.composition != null) text = n.composition;
        else if (p.kind === 'input' && p.value) text = String(p.value);
        else if (text.includes('{') && !(n.binding?.props && own(n.binding.props, 'text'))) text = text.replace(/\{([^{}]+)\}/g, (token, name, at) => {
            // 只解析作者写进模板的图标。玩家输入、列表值和变量里的同名标记都按原文显示。
            const ref = name.startsWith('icon:') && iconRef(token);
            if (ref) {
                if (!icons) icons = [];
                icons.push({at: at + offset, token, image: this.host.picture(this, ref.sprite, ref.image, n.owner)});
                return token;
            }
            if (name.startsWith('param:')) return String(params.get(n, name.slice(6)));
            const variable = this.variable(name, '', n.owner);
            const list = index !== undefined && name.startsWith('list:') && this.variable(name.slice(5), 'list', n.owner);
            const value = item !== undefined && name === 'item' ? String(item) :
                index !== undefined && name === 'index' ? String(index) : list ? String(list.value[index - 1] ?? '') :
                    variable ? String(variable.value) : token;
            offset += value.length - token.length;
            return value;
        });
        if (icons || n.icons) {
            if (!icons || !n.icons || icons.length !== n.icons.length || icons.some((icon, i) =>
                icon.at !== n.icons[i].at || icon.image !== n.icons[i].image)) {
                n.metrics = null;
                this.dirty = true;
            }
            n.icons = icons;
        }
        if (n.display !== text) {
            n.display = text;
            this.dirty = true;
        }
        if (p.kind === 'list') {
            const list = this.variable(p.list, 'list', n.owner);
            const version = list && list.version;
            if (n.version !== version || n.list !== list || (list && n.items !== list.value)) {
                n.version = version;
                n.list = list;
                n.items = list ? list.value : [];
                n.selected = -1;
                this.dirty = true;
            }
        }
        if (p.follow || p.sprite || n.world || n.image || n.artwork || n.member || n.badge ||
            (n.binding?.props && own(n.binding.props, 'image') && n.owner)) this.host.updateSprite(this, n, item);
        if (p.maskMode !== 'none' || n.mask) this.host.updateMask(this, n);
        for (const key of partKeys) {
            if (!p[key] && !n.skins) continue;
            if (!n.skins) n.skins = {};
            const ref = p[key] && iconRef(p[key]);
            const image = p[key] && (ref ? this.host.picture(this, ref.sprite, ref.image, n.owner) : this.host.picture(this, p.sprite, p[key], n.owner));
            if (image !== n.skins[key]) {
                n.skins[key] = image;
                this.dirty = true;
            }
        }
    }

    // 列表只建立可见行及上下各一行。按下时记下数据版本，替换数据后不会把释放送给新项。
    rows (n, prepare) {
        const p = n.p;
        const size = p.rowHeight + p.gap;
        const first = Math.max(0, Math.floor(p.scroll / size) - 1) * n.cols;
        const last = Math.min(n.items.length, (Math.ceil((p.scroll + n.h) / size) + 1) * n.cols, first + 4096);
        const source = this.get(p.template) || this.library.template(this, p.template);
        const oldRows = n.rows || new Map();
        const rows = new Map();
        const width = Math.max(0, (n.w - p.padding * 2 - p.gap * (n.cols - 1)) / n.cols);
        const build = (parent, src, item, index, prev, level) => {
            const row = prev || makeNode({});
            // 列表的行模板是可复用视图，不能再递归引用另一份列表。
            const props = src ? {...src.p} : create('button', p.name);
            if (!level) {
                Object.assign(props, {visible: true, width, height: p.rowHeight, fit: 'fixed', x: 0, y: 0, anchorX: 50, anchorY: 50, hit: 'block'});
                if (!src) Object.assign(props, {text: p.text, font: p.font, color: p.color, fontSize: p.fontSize, iconSize: p.iconSize,
                    bg: index % 2 ? '#ffffff10' : '#ffffff1a', align: p.align, padding: 6});
            }
            row.p = props;
            row.parent = parent;
            row.owner = n.owner;
            row.art = src ? src.art : [];
            row.artwork = src && src.artwork;
            row.virtual = {owner: n, index, item, version: n.version};
            this.resolve(row, item, index);
            row.children = src && level < 12 ? src.children.filter(c => c.p.kind !== 'list').map((c, i) =>
                build(row, c, item, index, row.children[i], level + 1)) : [];
            return row;
        };
        for (let i = first; i < last; i++) {
            const prev = oldRows.get(i);
            const row = build(n, source && source.p.kind !== 'list' ? source : null, n.items[i], i + 1,
                prev && prev.virtual.version === n.version ? prev : null, 0);
            prepare(this, row, width);
            row.highlight = n.selected === i;
            row.slotX = (i % n.cols) * (width + p.gap);
            row.slotY = Math.floor(i / n.cols) * size;
            n.visible.push(row);
            rows.set(i, row);
        }
        n.rows = rows;
    }

    step (dt, ctx) {
        if (!(dt > 0 && Number.isFinite(dt))) dt = 0;
        for (const n of this.links) views.refresh(this, n);
        for (const n of this.bindings) bindings.refresh(this, n);
        this.advanceEffects(dt);
        const runtime = this.host.runtime;
        this.waitingForImage = false;
        if (this.context !== ctx || this.width !== runtime.stageWidth || this.height !== runtime.stageHeight) {
            this.context = ctx;
            this.width = runtime.stageWidth;
            this.height = runtime.stageHeight;
            for (const n of this.nodes.values()) n.metrics = null;
            this.dirty = true;
        }
        for (const n of this.nodes.values()) {
            if (n.p.slotContent && n.slotSource !== n.p.slotContent) this.fillSlot(n, n.p.slotContent);
            for (const [key, track] of n.tracks) this.animate(n, key, track, dt);
            if (n.styleFrom) this.syncStyle(n);
            this.resolve(n);
            if (n.p.motion || n.motion || n.layers) motion.advance(this, n, dt);
        }
        for (const n of this.order) {
            if (n.virtual && (n.p.motion || n.motion)) motion.advance(this, n, dt);
        }
        // 视口里的模板也可以读取其他列表、变量和异步造型。变化时只重排一次。
        if (!this.dirty) {
            for (const n of this.order) if (n.virtual) this.resolve(n, n.virtual.item, n.virtual.index);
        }
        this.ensure();
        if (ctx && this.repaint) {
            paint(this, ctx);
            this.repaint = false;
            return true;
        }
        return false;
    }

    // 只在预览树记录当前目标和余速。拖动进度时从同一次打断重新采样，避免沿上一帧继续累加。
    captureMotion (node) {
        if (!this.preview || !node || !this.refs.has(node.ref)) return null;
        const state = motion.snapshot(node.motion);
        const pose = node.pose && {...node.pose};
        const hit = node.hitPose && {...node.hitPose};
        const key = node.p.state;
        const {hover, focus, keyboardFocus} = this;
        const captures = new Map(this.captures);
        return () => {
            if (!this.refs.has(node.ref)) return;
            node.p.state = key;
            node.motion = motion.snapshot(state);
            node.pose = pose && {...pose};
            node.hitPose = hit && {...hit};
            this.hover = hover;
            this.focus = focus;
            this.keyboardFocus = keyboardFocus;
            this.captures = new Map(captures);
            this.dirty = true;
        };
    }

    // 预览树与正在运行的作品互相独立，时间线支持从头定位与连续播放。
    paintMotion (ctx, node, key, elapsed, continuous = false) {
        if (!this.preview || !node) return;
        if (!this.sampleFrame || this.sampleFrame.node !== node) {
            for (let a = node; a && a !== this.root; a = a.parent) this.revealed.add(a);
            this.dirty = true;
            node.p.state = '';
            this.step(0);
            const [a, b, c, d, e, f] = node.matrix;
            const k = a * d - b * c;
            if (!k || !node.w || !node.h) return;
            const size = Math.max(node.w * 1.6, node.h * 1.7 * ctx.canvas.width / ctx.canvas.height);
            const height = size * ctx.canvas.height / ctx.canvas.width;
            const inverse = [d / k, -b / k, -c / k, a / k,
                (c * f - d * e) / k + (size - node.w) / 2, (b * e - a * f) / k + (height - node.h) / 2];
            this.sampleFrame = {node, inverse, width: size, height, subtree: true};
        }
        node.p.state = key;
        if (!continuous) {
            node.motion = node.pose = node.hitPose = null;
            this.dirty = true;
        }
        this.hover = key === 'hover' ? node : null;
        this.keyboardFocus = key === 'focus';
        this.focus = this.keyboardFocus ? node : null;
        this.captures.clear();
        if (key === 'pressed') this.captures.set(0, {n: node});
        this.step(elapsed);
        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
        paint(this, ctx, this.sampleFrame);
    }

    // A group can be a button with a transparent backplate, text and several passthrough SVG paths.
    // Rasterize only on demand, in local coordinates before shaders, with one cached alpha plane per revision.
    groupHit (node, x, y) {
        if (!(x >= 0 && x < node.w && y >= 0 && y < node.h)) return false;
        const width = Math.max(1, Math.min(1024, Math.ceil(node.w * 2)));
        const height = Math.max(1, Math.min(1024, Math.ceil(node.h * 2)));
        if (node.hitRevision !== this.hitRevision) {
            const ctx = this.hitContext || (this.hitContext = context(width, height, {willReadFrequently: true}));
            if (!ctx) return true;
            if (ctx.canvas.width !== width) ctx.canvas.width = width;
            if (ctx.canvas.height !== height) ctx.canvas.height = height;
            ctx.clearRect(0, 0, width, height);
            this.paintLayer(ctx, node, true, true);
            try {
                const data = ctx.getImageData(0, 0, width, height).data;
                if (node.hitAlpha?.length !== width * height) node.hitAlpha = new Uint8Array(width * height);
                for (let i = 0; i < node.hitAlpha.length; i++) node.hitAlpha[i] = data[4 * i + 3];
            } catch (e) {
                this.hitContext = null;
                node.hitAlpha = null;
            }
            node.hitRevision = this.hitRevision;
        }
        return !!node.hitAlpha?.[Math.floor(y * height / node.h) * width + Math.floor(x * width / node.w)];
    }

    paintLayer (ctx, node, subtree = false, hitTest = false) {
        if ((!this.preview && !hitTest) || !node.onStage || !node.w || !node.h) return;
        const [a, b, c, d, e, f] = node.matrix;
        const k = a * d - b * c;
        if (!k) return;
        const inverse = [d / k, -b / k, -c / k, a / k, (c * f - d * e) / k, (b * e - a * f) / k];
        paint(this, ctx, {node, inverse, subtree, hitTest});
    }

    ensure () {
        if (!this.dirty) return;
        this.hitRevision++;
        layout(this);
        this.dirty = false;
        this.repaint = true;
    }

    pick (x, y, edit) {
        this.ensure();
        return pick(this, x, y, edit);
    }

    position (n) {
        this.ensure();
        if (!n || !n.onStage) return [0, 0];
        const [x, y] = point(n.matrix, n.w / 2, n.h / 2);
        return [x - this.width / 2, this.height / 2 - y];
    }
}

module.exports = Tree;
