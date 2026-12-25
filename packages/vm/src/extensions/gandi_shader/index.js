const BlockType = require('../../extension-support/block-type');
const ArgumentType = require('../../extension-support/argument-type');
const {expandedSlots} = require('../../extension-support/expandable-blocks');
const {Manager, paramOf} = require('./manager');
const {library, load} = require('./source');
const {textureChoices} = require('./textures');
const {bindingOf, inputsOf, vector} = require('./live');
const {nameToken} = require('../../engine/gandi-targets');
const {items: actorItems} = require('../../extension-support/targetable-blocks');
const {actorValue, properties} = require('./actors');

const svg = text => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
const menuIcon = svg(
    '<svg width="40" height="40" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg"><path d="M18.5 4.1A16 16 0 0 0 18.5 35.9Z" fill="#5B93F5"/><path d="M21.5 4.1A16 16 0 0 1 21.5 35.9Z" fill="#FF6F91"/><path d="M21.5 15.5c4-3 8 2 13.2-1A16 16 0 0 1 21.5 35.9Z" fill="#FFB155"/><path d="M21.5 25.5c4-3 8 2 13.55-1A16 16 0 0 1 21.5 35.9Z" fill="#5FE3D0"/></svg>');
// 积木底色也是蓝色，左半边换成浅色才看得见
const blockIcon = svg(
    '<svg width="40" height="40" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg"><path d="M18.5 4.1A16 16 0 0 0 18.5 35.9Z" fill="#DCE8FF"/><path d="M21.5 4.1A16 16 0 0 1 21.5 35.9Z" fill="#FF6F91"/><path d="M21.5 15.5c4-3 8 2 13.2-1A16 16 0 0 1 21.5 35.9Z" fill="#FFB155"/><path d="M21.5 25.5c4-3 8 2 13.55-1A16 16 0 0 1 21.5 35.9Z" fill="#5FE3D0"/></svg>');
const str = defaultValue => ({type: ArgumentType.STRING, defaultValue});
const menu = (name, value) => ({...str(value), menu: name});

class GandiShader {
    constructor (runtime) {
        this.runtime = runtime;
        this.manager = runtime.gameShaders || (runtime.gameShaders = new Manager(runtime));
        this.language = runtime.getFormatMessage({'zh-cn': {'gandiShader.language': 'zh'}, en: {'gandiShader.language': 'en'}});
    }

    tr (cn, en) {
        return this.language({id: 'gandiShader.language', default: 'zh'}) === 'en' ? en : cn;
    }

    getInfo () {
        const tr = this.tr.bind(this);
        const NAME = str(tr('效果1', 'Effect1'));
        const SOURCE = menu('sources', 'flash');
        const PROP = menu('params', 'strength');
        const VALUE = str('0.5');
        const LAYER = menu('layers', this.layerMenu()[0]);
        const file = this.files()[0] || '';
        const shared = file && this.parameterChoices(null, '', file)[0];
        const coord = {type: ArgumentType.NUMBER, defaultValue: 0};
        const expandable = {
            slot: [{name: 'KEY', ...PROP}, {text: '='}, {name: 'VALUE', ...str('1')}],
            min: 0, start: 0, max: 16, between: tr('，', ', ')
        };
        // 目标、材质和每对参数单独成行。最常用的角色挂载在未加参数时仍保持一行。
        const attachOptions = (summary, local = true) => ({
            expandable,
            layout: {summary, rows: [
                ...(local ? [{before: 'SOURCE'}] : []),
                {before: 'KEY', repeat: true}
            ]}
        });
        const cmd = (opcode, cn, en, args, options) => ({
            opcode, text: tr(cn, en), blockType: BlockType.COMMAND, arguments: args, compile: 'sync',
            targetable: !options?.expandable, ...options
        });
        const reporter = {blockType: BlockType.REPORTER, disableMonitor: true};
        return {
            id: 'gandiShader', name: tr('着色器', 'Shaders'), color1: '#396bc7', color2: '#315ca8', color3: '#284a8b',
            menuIconURI: menuIcon, blockIconURI: blockIcon,
            blockVariants: [
                [
                    {opcode: 'attachTile', label: tr('瓦片', 'tiles'),
                        text: tr('给 [LAYER] 层的 [VARIANT] [KIND] [ID] 加上 [SOURCE] 叫 [NAME] [EXPAND]', 'on [LAYER] [VARIANT] [KIND] [ID] add [SOURCE] as [NAME] [EXPAND]')},
                    {opcode: 'attachCell', label: tr('单格', 'cell'),
                        text: tr('给 [LAYER] 层的 [VARIANT] 列 [COL] 行 [ROW] 加上 [SOURCE] 叫 [NAME] [EXPAND]', 'on [LAYER] [VARIANT] col [COL] row [ROW] add [SOURCE] as [NAME] [EXPAND]')}
                ]
            ],
            blocks: [
                cmd('attach', '给 [TARGET] 加上 [SOURCE] 叫 [NAME] [EXPAND]', 'on [TARGET] add [SOURCE] as [NAME] [EXPAND]',
                    {TARGET: menu('targets', '_myself_'), SOURCE, NAME}, attachOptions(tr('添加效果', 'Add effect'), false)),
                cmd('setParameter', '将 [NAME] 的 [PROP] 设为 [VALUE]', 'set [NAME] [PROP] to [VALUE]', {NAME, PROP, VALUE}),
                cmd('fadeNumber', '用 [SECONDS] 秒将 [NAME] 的 [PROP] 渐变到 [VALUE]', 'over [SECONDS] secs change [NAME] [PROP] to [VALUE]',
                    {SECONDS: {type: ArgumentType.NUMBER, defaultValue: 0.3}, NAME, PROP, VALUE: str('0')}, {compile: undefined}),
                cmd('bindParameter', '让 [NAME] 的 [PROP] [MODE] [INPUT]', '[NAME] [PROP] [MODE] [INPUT]',
                    {NAME, PROP, MODE: menu('bindings', 'auto'), INPUT: menu('liveInputs', '')}, {
                        tooltip: tr('可从右侧选变量，或拖入变量、算式和向量。选时间或坐标时无需填写。设值和渐变会接管该参数。',
                            'Choose a variable or drop in a variable, expression or vector. Time and position ignore the last input. Setting or fading replaces the link.')
                    }),
                cmd('vector', '向量 [X] [Y] [EXPAND]', 'vector [X] [Y] [EXPAND]', {X: coord, Y: coord}, {
                    ...reporter, expandable: {slot: [{name: 'V', ...coord}], min: 0, max: 2, start: 0}
                }),
                cmd('remove', '移除效果 [NAME]', 'remove effect [NAME]', {NAME}),

                '---' + tr('材质与调试', 'Materials and debugging') + '|fold-closed',
                cmd('setShared', '将材质 [SOURCE] 的 [PROP] 共享值设为 [VALUE]', 'set material [SOURCE] shared [PROP] to [VALUE]',
                    {SOURCE: menu('materials', file), PROP: menu('params', shared?.value || 'roughness'),
                        VALUE: str(String(shared?.defaultValue ?? 0.32))}, {
                        targetable: false,
                        tooltip: tr('同一个 GLSL 文件的所有效果共用。已单独设值、渐变或跟随变量的参数保持不变。',
                            'Updates every instance of a GLSL file except parameters set, animated or linked locally.')
                    }),
                cmd('setEnabled', '[ON] 效果 [NAME]', '[ON] effect [NAME]', {ON: menu('toggle', 'on'), NAME}),
                cmd('getParameter', '[NAME] 的 [PROP]', '[NAME] [PROP]', {NAME, PROP}, reporter),
                cmd('actorValue', '[TARGET] 的 [PROP]', '[TARGET] [PROP]',
                    {TARGET: menu('actorTargets', '_myself_'), PROP: menu('actorProps', 'objectID')}, {
                        ...reporter,
                        tooltip: tr('绘制编号可与 s.frontID 比较。物理读数查询我和所选对象的接触，选「任意角色」查看所有接触。多项时取最前一项。',
                            'Compare draw ID with s.frontID. Physics checks my contacts with the selected sprites. Choose any sprite for all contacts. The frontmost match wins.')
                    }),
                cmd('isBound', '[NAME] 的 [PROP] 正在跟随？', 'is [NAME] [PROP] linked?', {NAME, PROP},
                    {blockType: BlockType.BOOLEAN, disableMonitor: true}),
                cmd('lastError', '上次着色器错误', 'last shader error', {}, reporter),

                '---' + tr('局部挂载', 'Local effects') + '|fold-closed',
                cmd('attachPart', '给 [KIND] [ID] 加上 [SOURCE] 叫 [NAME] [EXPAND]', 'on [KIND] [ID] add [SOURCE] as [NAME] [EXPAND]',
                    {KIND: menu('parts', '_node_'), ID: str(tr('按钮', 'Button')), SOURCE, NAME}, attachOptions(tr('局部效果', 'Local effect'))),
                cmd('attachTile', '给 [LAYER] 层的 [KIND] [ID] 加上 [SOURCE] 叫 [NAME] [EXPAND]',
                    'on layer [LAYER] [KIND] [ID] add [SOURCE] as [NAME] [EXPAND]',
                    {LAYER, KIND: menu('tileKinds', '_tile_'), ID: menu('tiles', this.tileMenu()[0]),
                        SOURCE: menu('sources', 'wind'), NAME}, attachOptions(tr('瓦片效果', 'Tile effect'))),
                cmd('attachCell', '给 [LAYER] 层列 [COL] 行 [ROW] 加上 [SOURCE] 叫 [NAME] [EXPAND]',
                    'on layer [LAYER] column [COL] row [ROW] add [SOURCE] as [NAME] [EXPAND]',
                    {LAYER, COL: coord, ROW: coord, SOURCE, NAME}, attachOptions(tr('单格效果', 'Cell effect')))
            ],
            menus: {
                actorTargets: {acceptReporters: true, isTypeable: true, items: 'actorMenu'},
                actorProps: {acceptReporters: false, items: properties.map(([value, cn, en]) => ({value, text: tr(cn, en)}))},
                targets: {acceptReporters: true, isTypeable: true, items: 'targetMenu'},
                materials: {acceptReporters: true, isTypeable: true, items: 'files'},
                sources: {acceptReporters: true, isTypeable: true, items: 'sourceMenu'},
                params: {acceptReporters: true, isTypeable: true, items: 'parameterMenu'},
                liveInputs: {acceptReporters: true, isTypeable: true, items: 'liveInputsMenu'},
                bindings: {acceptReporters: false, items: [
                    ['auto', '变量或算式', 'variable or expression'], ['time', '效果时间（秒）', 'effect time (s)'],
                    ['delta', '帧间隔（秒）', 'frame duration (s)'], ['mouseX', '鼠标 x', 'mouse x'],
                    ['mouseY', '鼠标 y', 'mouse y'], ['mouseXY', '鼠标位置', 'mouse position'],
                    ['x', '角色 x', 'sprite x'], ['y', '角色 y', 'sprite y'], ['xy', '角色位置', 'sprite position'],
                    ['direction', '角色方向', 'sprite direction'], ['size', '角色大小', 'sprite size'],
                    ['visible', '角色可见', 'sprite visible']
                ].map(([value, cn, en]) => ({value, text: tr('持续跟随' + cn, 'follow ' + en)})).concat([
                    {value: 'shared', text: tr('跟随材质', 'follow material')},
                    {value: 'stop', text: tr('停止跟随', 'unlink')},
                    {value: 'reset', text: tr('恢复默认值', 'reset to default')}
                ])},
                layers: {acceptReporters: true, isTypeable: true, items: 'layerMenu'},
                tiles: {acceptReporters: true, isTypeable: true, items: 'tileMenu'},
                tileKinds: {acceptReporters: false, items: [
                    {text: tr('瓦片', 'tile'), value: '_tile_'}, {text: tr('瓦片标签', 'tile tag'), value: '_tag_'}
                ]},
                parts: {acceptReporters: false, items: [
                    {text: tr('界面元素', 'UI element'), value: '_node_'}, {text: tr('地图层', 'map layer'), value: '_layer_'},
                    {text: tr('双点轨迹', 'trail'), value: '_trail_'},
                    {text: tr('多莉 ID', 'Dolly ID'), value: '_dollyID_'},
                    {text: tr('多莉标签', 'Dolly tag'), value: '_dollyTag_'}
                ]},
                toggle: {acceptReporters: false, items: [
                    {text: tr('启用', 'enable'), value: 'on'}, {text: tr('停用', 'disable'), value: 'off'}
                ]}
            }
        };
    }

    actorMenu () {
        const labels = {self: this.tr('自己', 'myself'), original: this.tr('原件', 'original'), tag: this.tr('标签', 'Tag')};
        const options = actorItems(this.runtime, key => labels[key]).map(([text, value]) => ({text, value}));
        options.splice(1, 0, {text: this.tr('任意角色', 'any sprite'), value: '_all_'});
        return options;
    }

    actorValue (args, util) {
        return actorValue(this.runtime, util.target, args.TARGET, args.PROP);
    }

    targetMenu () {
        const tr = this.tr.bind(this);
        return [
            {text: tr('自己', 'myself'), value: '_myself_'},
            {text: tr('当前造型', 'current costume'), value: '_costume_'},
            {text: tr('世界', 'world'), value: '_world_'},
            {text: tr('整个界面', 'UI'), value: '_ui_'},
            {text: tr('最终画面', 'final frame'), value: '_final_'}
        ].concat(this.runtime.targets.filter(t => t.isOriginal && !t.isStage).map(t => {
            const text = t.getName();
            const value = ['_costume_', '_world_', '_ui_', '_final_', '_layer_', '_trail_', '_node_', '_dollyID_', '_dollyTag_']
                .includes(text) ? 'name:' + text : nameToken(text);
            return value === text ? text : {text, value};
        }));
    }

    files () {
        const gandi = this.runtime.gandi;
        return (gandi?.assets || []).filter(a => a.dataFormat === 'glsl').map(a => gandi.pathOf(a));
    }

    editingMap (owner) {
        const tm = this.runtime.tilemaps;
        const actor = tm?.targetFor(owner || this.runtime.getEditingTarget());
        return actor && {map: tm.mapOf(actor), store: tm.storeOf(actor)};
    }

    layerMenu () {
        return this.tileChoices(null, 'layers');
    }

    tileMenu () {
        return this.tileChoices(null, 'tiles');
    }

    tileChoices (owner, kind) {
        const view = this.editingMap(owner);
        if (kind === 'layers') {
            const layers = view?.map?.layers.map(l => l.name);
            return layers?.length ? layers : [this.tr('地面', 'Ground')];
        }
        const tags = (view?.store.tags || []).map(tag => tag.name);
        tags.push(this.tr('实心', 'solid'), this.tr('平台', 'platform'));
        if (kind === '_tag_') return tags;
        const names = new Set();
        for (const id of view?.map.tilesets || []) {
            const tileset = view.store.getTileset(id);
            for (const {name} of tileset?.namedTiles() || []) names.add(name);
        }
        if (!names.size) names.add('1');
        if (kind === 'tiles') for (const tag of tags) names.add(tag);
        return Array.from(names);
    }

    sourceMenu () {
        return Object.entries(library).map(([value, entry]) => ({value, text: this.tr(entry.zh, entry.en)})).concat(this.files());
    }

    parameterChoices (owner, name, source) {
        try {
            const effect = source ? load(this.runtime, source) : this.manager.byOwner.get(owner)?.get(name)?.source;
            if (!effect) return [];
            return effect.params.map(p => ({
                text: this.tr(p.label, p.key), value: p.key, type: p.type, defaultValue: Array.isArray(p.initial) ? p.initial.slice() : p.initial
            }));
        } catch (e) {
            return [];
        }
    }

    textureMenu (target) {
        return textureChoices(this.runtime, this.menuOwner(target));
    }

    menuOwner (target) {
        if (target && typeof target === 'object') return target;
        return (target && this.runtime.getNativeTargetById(target)) || this.runtime.getEditingTarget() || this.runtime.getTargetForStage();
    }

    liveInputsMenu (target) {
        return inputsOf(this.runtime, this.menuOwner(target));
    }

    parameterMenu (owner) {
        // Scratch 动态菜单只传当前编辑角色。先列这个角色正在用的参数，绿旗前也从积木输入取声明。
        const rt = this.runtime;
        const target = this.menuOwner(owner);
        const params = new Map();
        const include = source => {
            for (const p of source.params) {
                if (!params.has(p.key)) params.set(p.key, {text: this.tr(p.label, p.key), value: p.key});
            }
        };
        for (const m of this.manager.byOwner.get(target)?.values() || []) include(m.source);
        const blocks = target?.blocks?._blocks || {};
        const sources = new Set();
        for (const b of Object.values(blocks)) {
            if (!['gandiShader_attach', 'gandiShader_attachPart', 'gandiShader_attachTile', 'gandiShader_attachCell', 'gandiShader_setShared'].includes(b.opcode)) continue;
            const input = b.inputs.SOURCE;
            const fields = blocks[input?.block || input?.shadow]?.fields;
            if (fields) sources.add(fields.sources?.value ?? fields.materials?.value ?? fields.TEXT?.value);
        }
        for (const key of [...sources, ...this.files(), ...Object.keys(library)]) {
            try {
                include(load(rt, key));
            } catch (_) {
                // 编辑中的文件可能暂时不完整，仍允许选择其它参数。
            }
        }
        return Array.from(params.values());
    }

    run (util, work, attachName) {
        try {
            const result = work(util.target);
            if (attachName !== undefined && this.manager.failedAttach.get(util.target)?.name === String(attachName)) {
                this.manager.failedAttach.delete(util.target);
            }
            this.manager.errors.delete(util.target);
            this.manager.readErrors.delete(util.target);
            return result;
        } catch (e) {
            if (attachName !== undefined) {
                this.manager.failedAttach.set(util.target, {name: String(attachName), message: e.message});
            }
            this.manager.errors.set(util.target, e.message);
            return '';
        }
    }

    attach (args, util) {
        return this.run(util, owner => this.manager.attach(owner, args.TARGET, args.NAME, load(this.runtime, args.SOURCE),
            expandedSlots(args, ['KEY', 'VALUE'])), args.NAME);
    }

    attachPart (args, util) {
        return this.run(util, owner => this.manager.attach(owner, args.KIND, args.NAME, load(this.runtime, args.SOURCE),
            expandedSlots(args, ['KEY', 'VALUE']), String(args.ID)), args.NAME);
    }

    attachTile (args, util) {
        return this.run(util, owner => this.manager.attach(owner, '_layer_', args.NAME, load(this.runtime, args.SOURCE),
            expandedSlots(args, ['KEY', 'VALUE']), args.LAYER, {kind: args.KIND, id: args.ID}), args.NAME);
    }

    attachCell (args, util) {
        return this.run(util, owner => this.manager.attach(owner, '_layer_', args.NAME, load(this.runtime, args.SOURCE),
            expandedSlots(args, ['KEY', 'VALUE']), args.LAYER, {kind: '_cell_', col: args.COL, row: args.ROW}), args.NAME);
    }

    setParameter (args, util) {
        return this.run(util, owner => this.manager.set(this.manager.get(owner, args.NAME), args.PROP, args.VALUE));
    }

    setShared (args, util) {
        return this.run(util, owner => this.manager.setShared(owner, load(this.runtime, args.SOURCE), args.PROP, args.VALUE));
    }

    vector (args) {
        return vector(args);
    }

    bindParameter (args, util) {
        return this.run(util, owner => {
            const m = this.manager.get(owner, args.NAME);
            const param = paramOf(m, args.PROP);
            if (args.MODE === 'shared') return this.manager.inherit(m, param);
            if (args.MODE === 'stop') return this.manager.freeze(m, param);
            if (args.MODE === 'reset') return this.manager.set(m, param.key, param.initial);
            this.manager.bind(m, param, bindingOf(this.runtime, util, args));
        });
    }

    isBound (args, util) {
        try {
            const m = this.manager.get(util.target, args.NAME);
            return this.manager.isBound(m, paramOf(m, args.PROP));
        } catch (e) {
            return false;
        }
    }

    fadeNumber (args, util) {
        const frame = util.stackFrame;
        if (!frame.track) {
            frame.track = this.run(util, owner => this.manager.set(this.manager.get(owner, args.NAME), args.PROP, args.VALUE, args.SECONDS));
        }
        if (frame.track && !frame.track.done) util.yield();
    }

    remove (args, util) {
        this.manager.remove(util.target, String(args.NAME));
    }

    setEnabled (args, util) {
        return this.run(util, owner => {
            const m = this.manager.get(owner, args.NAME);
            m.enabled = args.ON === 'on';
            if (m.ui) m.ui.dirty = true;
            this.manager.changed = true;
        });
    }

    getParameter (args, util) {
        // 监视器逐帧查询时，保留挂载或热改的原始错误。一次失败只留一个名字，避免动态名称无限增长。
        const owner = util.target;
        try {
            const m = this.manager.get(owner, args.NAME);
            const v = m.values[paramOf(m, args.PROP).key];
            this.manager.readErrors.delete(owner);
            return Array.isArray(v) ? v.join(',') : v;
        } catch (e) {
            const failed = this.manager.failedAttach.get(owner);
            this.manager.readErrors.set(owner, failed?.name === String(args.NAME) ? failed.message : e.message);
            return '';
        }
    }

    // 以挂载积木的角色为准。只读有界快照，避免把纹理、VM 对象和持续变化的数组交给 CLI。
    agentState (target) {
        const items = this.manager.byOwner.get(target);
        if (!items?.size) return;
        const effects = [];
        for (const m of items.values()) {
            const values = Object.entries(m.values).slice(0, 32).map(([key, value]) => [key,
                Array.isArray(value) ? value.slice(0, 4) : typeof value === 'string' ? value.slice(0, 128) :
                    typeof value === 'number' || typeof value === 'boolean' ? value : null]);
            effects.push({name: m.name.slice(0, 128), file: m.source.file || null, kind: m.kind, enabled: m.enabled,
                bindings: Array.from(m.bindings?.keys() || []).slice(0, 32), values: Object.fromEntries(values)});
            if (effects.length === 16) break;
        }
        return {count: items.size, effects};
    }

    // 着色器编译失败时积木仍能继续执行。让运行报告明确指出发生问题的角色。
    agentDiagnostics () {
        const warnings = [];
        for (const target of this.runtime.targets) {
            const failure = this.manager.failedAttach.get(target);
            const message = failure?.message || this.manager.errors.get(target) || this.manager.readErrors.get(target);
            if (!message) continue;
            const name = target.getName().slice(0, 128);
            warnings.push({kind: 'shader', sprite: name, message: (name + ' · ' +
                (failure ? failure.name + ' · ' : '') + message).slice(0, 1024)});
            if (warnings.length === 50) break;
        }
        return warnings;
    }

    lastError (args, util) {
        return this.manager.errors.get(util.target) || this.manager.readErrors.get(util.target) || '';
    }
}

module.exports = GandiShader;
