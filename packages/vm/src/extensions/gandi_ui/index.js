const BlockType = require('../../extension-support/block-type');
const ArgumentType = require('../../extension-support/argument-type');
const Manager = require('./manager');
const {nameToken} = require('../../engine/gandi-targets');
const costumes = require('./costumes');
const views = require('./data-view');
const params = require('./parameters');
const bindings = require('./bindings');
const {expandedSlots} = require('../../extension-support/expandable-blocks');
const {fields, kinds, defaults, options, num, own, ease, iconToken, parts} = require('./schema');

const svg = text => 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(text);
const menuIcon = svg('<svg width="40" height="40" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg"><path d="M9 5h22a5 5 0 0 1 5 5v9H20a7 7 0 0 0-7 7v5H9a5 5 0 0 1-5-5V10a5 5 0 0 1 5-5z" fill="#8B74F5"/><path d="M10.5 12h13" stroke="#FFF" stroke-width="4" stroke-linecap="round"/><rect x="16" y="22" width="22" height="13" rx="6.5" fill="#5FE3B8"/><path d="M25 25.4v6.2l5.4-3.1z" fill="#FFF" stroke="#FFF" stroke-width="1.2" stroke-linejoin="round"/></svg>');
// 积木底色也是紫色，面板换成白的才看得见
const blockIcon = svg('<svg width="40" height="40" viewBox="0 0 40 40" xmlns="http://www.w3.org/2000/svg"><path d="M9 5h22a5 5 0 0 1 5 5v9H20a7 7 0 0 0-7 7v5H9a5 5 0 0 1-5-5V10a5 5 0 0 1 5-5z" fill="#FFF"/><path d="M10.5 12h13" stroke="#8B74F5" stroke-width="4" stroke-linecap="round"/><rect x="16" y="22" width="22" height="13" rx="6.5" fill="#5FE3B8"/><path d="M25 25.4v6.2l5.4-3.1z" fill="#FFF" stroke="#FFF" stroke-width="1.2" stroke-linejoin="round"/></svg>');
// 数字 0 是可用的多莉 ID。直接传“自己”时锁定调用方的克隆，不能重算成同名原件。
const spriteKey = (value, target) => {
    const key = String(value ?? '');
    if (key === '_myself_') return target.isStage ? '@stage' : 'id:' + target.id;
    if (key === '_original_') return target.isStage ? '@stage' : 'name:' + target.getName();
    return key || (target.isStage ? '@stage' : nameToken(target.getName()));
};
const events = {click: '被点击', change: '值改变', itemCreated: '数据项创建', itemUpdated: '数据项更新', itemRemoved: '数据项移除',
    down: '按下', up: '松开', drag: '拖动', drop: '拖放结束', cancel: '取消操作',
    enter: '指针进入', leave: '指针离开', focus: '获得焦点', blur: '失去焦点', submit: '提交输入', close: '关闭'};
const payload = {name: '名字', ref: '元素引用', value: '值', key: '数据项 ID', category: '分类', item: '列表项', index: '项编号', part: '部件', origin: '原件', instance: '组件实例', x: '局部 X', y: '局部 Y', pointer: '指针'};
Object.assign(payload, {dropRef: '放到的元素引用', dropName: '放到的元素名', dropX: '落点 X', dropY: '落点 Y',
    velocityX: '指针横速（舞台/秒）', velocityY: '指针纵速（舞台/秒）',
    localVelocityX: '拖动横速（局部/秒）', localVelocityY: '拖动纵速（局部/秒）',
    dropIndex: '落点项编号', dropKey: '落点数据项 ID', container: '所属数据容器', parentData: '上一级数据'});
const read = {...fields, slotElement: '插槽中的实例', name: '名字', ref: '引用', parent: '父元素', count: '子元素数量', screenX: '舞台 X', screenY: '舞台 Y',
    measuredW: '文字宽度', measuredH: '文字高度', actualW: '排版宽度', actualH: '排版高度', display: '显示文字', maxScroll: '最大滚动位置'};
const english = key => key.replace(/([A-Z])/g, ' $1').toLowerCase();
const layerAxes = ['dx', 'dy', 'rotation', 'scale', 'opacity', 'fillPercent'];
const menuLabels = {
    easing: {spring: 'physical spring', glide: 'smooth follow'},
    motionModes: {spring: 'spring back', inertia: 'coast'},
    layerActions: {return: 'return to rest', stop: 'freeze', resume: 'resume', release: 'remove'},
    payload: {
        velocityX: 'pointer X speed (stage/s)', velocityY: 'pointer Y speed (stage/s)',
        localVelocityX: 'drag X speed (local/s)', localVelocityY: 'drag Y speed (local/s)'
    }
};

class GandiUI {
    constructor (runtime) {
        this.runtime = runtime;
        this.host = runtime.gameUI || (runtime.gameUI = new Manager(runtime));
        this.lang = runtime.getFormatMessage({'zh-cn': {'gandiUI.language': 'zh'}, en: {'gandiUI.language': 'en'}});
        this.last = new WeakMap();
    }

    getInfo () {
        const en = this.lang({id: 'gandiUI.language', default: 'zh'}) === 'en';
        const tr = (cn, eng) => en ? eng : cn;
        const menus = {elements: {acceptReporters: false, items: 'elementMenu'},
            uiCostumes: {acceptReporters: true, isTypeable: true, items: 'costumeMenu'}};
        for (const [key, table] of Object.entries({...options, kinds, events, payload, read, fields, parts,
            motionModes: {spring: '弹回', inertia: '惯性滑行'},
            layerActions: {return: '回正', stop: '定住', resume: '继续', release: '移除'},
            navigation: {up: '上', down: '下', left: '左', right: '右', next: '下一个', previous: '上一个', confirm: '确认', back: '返回'},
            dataSources: {variable: '变量', list: '列表', param: '组件参数', literal: '直接传值', item: '当前数据项'},
            shapes: {rect: '矩形', ellipse: '椭圆', line: '线段'}, modes: {show: '显示', hide: '隐藏'},
            direction: {both: '双向', read: '只读'}, pause: {pause: '暂停', resume: '继续'}})) {
            menus[key] = {acceptReporters: false, items: Object.entries(table).map(([value, cn]) =>
                ({value, text: tr(cn, menuLabels[key]?.[value] ?? english(value))}))};
        }
        // The first property remains a fixed field for old projects. Additional pairs are real inputs.
        menus.motionProps = {acceptReporters: true, items: menus.fields.items.filter(item =>
            typeof defaults[item.value] === 'number')};
        const layerItems = layerAxes.map(key => menus.fields.items.find(item => item.value === key));
        menus.layerProps = {acceptReporters: false, items: layerItems};
        menus.extraLayerProps = {acceptReporters: true, items: layerItems};
        const str = defaultValue => ({type: ArgumentType.STRING, defaultValue});
        const number = defaultValue => ({type: ArgumentType.NUMBER, defaultValue});
        const menu = (key, value) => ({...str(value), menu: key});
        const name = tr('按钮', 'Button');
        const ID = str(name);
        const KEY = menu('fields', 'opacity');
        const PARENT = str('');
        const TIME = number(0.3);
        const EASE = menu('easing', 'out');
        const tween = {ID, KEY, TO: number(50), TIME, EASE};
        // 多个属性共享一套时长和曲线。每次点加号只给新属性另起一行。
        const extraProperty = {before: 'PROP', repeat: true};
        const motionLayout = {summary: tr('界面动效', 'Animate UI'), rows: [{before: 'TIME'}, extraProperty]};
        const parallel = {
            min: 0, start: 0, max: 16, between: tr('，', ', '),
            slot: [
                {name: 'PROP', ...menu('motionProps', i => ['dy', 'rotation', 'scale', 'opacity'][i - 1] || 'dx')},
                {text: tr('到', 'to')}, {name: 'VALUE', ...number(0)}
            ]
        };
        const popup = {ID, TIME, EASE: menu('easing', 'back')};
        const layer = {ID, LAYER: str(tr('反馈', 'feedback'))};
        const axis = menu('layerProps', 'dx');
        // Keep the same pair shape as animate, including the DSL's trailing property object.
        const extraAxes = velocity => ({
            min: 0, start: 0, max: layerAxes.length - 1, between: tr('，', ', '),
            slot: [
                {name: 'PROP', ...menu('extraLayerProps', i => layerAxes[i] || 'dy')},
                {text: velocity ? tr('初速度', 'initial speed') : tr('到', 'to')},
                {name: 'VALUE', ...number(i => (velocity ? [420, -120, 340, -280, -250] : [8, -6, 108, 80, 60])[i - 1])}
            ]
        });
        const actorOps = new Set(['costumePart', 'joinContainer', 'myNode', 'leaveContainer', 'badge', 'myBadge',
            'unbadge', 'attach', 'detach']);
        const command = (opcode, cn, eng, args = {}) =>
            ({opcode, blockType: BlockType.COMMAND, arguments: args, text: tr(cn, eng), compile: 'sync',
                targetable: actorOps.has(opcode)});
        const reporter = (opcode, cn, eng, args, bool = false) => ({
            ...command(opcode, cn, eng, args), blockType: bool ? BlockType.BOOLEAN : BlockType.REPORTER, disableMonitor: true
        });
        const group = (cn, eng) => '---' + tr(cn, eng) + '|fold-closed';
        return {
            id: 'gandiUI', name: tr('游戏界面', 'Game UI'), color1: '#7563db', color2: '#6050c3', color3: '#4c3ca2',
            blockIconURI: blockIcon, menuIconURI: menuIcon, menus,
            blockVariants: [
                [
                    {opcode: 'set', label: tr('设置属性', 'set property'),
                        text: tr('[VARIANT] [ID] 的 [KEY] 为 [VALUE]', '[VARIANT] [ID] [KEY] to [VALUE]')},
                    {opcode: 'text', label: tr('设置文字', 'set text'),
                        text: tr('[VARIANT] [ID] 为 [TEXT]', '[VARIANT] of [ID] to [TEXT]'), slots: {TEXT: 'VALUE'}}
                ],
                [
                    {opcode: 'itemData', label: tr('当前数据', 'item data'),
                        text: tr('[VARIANT] 的 [PATH]', '[VARIANT] at [PATH]')},
                    {opcode: 'parentData', label: tr('上一级数据', 'parent data'),
                        text: tr('[VARIANT] 的 [PATH]', '[VARIANT] at [PATH]')}
                ],
                [
                    {opcode: 'open', label: tr('弹出', 'open'),
                        text: tr('[VARIANT] [ID] 用 [TIME] 秒 [EASE]', '[VARIANT] [ID] in [TIME] s [EASE]')},
                    {opcode: 'openItem', label: tr('弹出并传入本项', 'open with item'),
                        text: '[VARIANT] [ID]'}
                ]
            ],
            blocks: [
                {func: 'DESIGN', blockType: BlockType.BUTTON, text: tr('在造型中设计…', 'Design in Costumes…')},
                {opcode: 'when', blockType: BlockType.HAT, isEdgeActivated: false, shouldRestartExistingThreads: false,
                    text: tr('当界面元素 [ID] [EVENT] [REF] 值 [VALUE]', 'when UI [ID] [EVENT] [REF] value [VALUE]'),
                    arguments: {ID, EVENT: menu('events', 'click'),
                        REF: {type: ArgumentType.CCW_HAT_PARAMETER}, VALUE: {type: ArgumentType.CCW_HAT_PARAMETER}},
                    tooltip: tr('填 * 接收任意元素的事件。', 'Use * for all elements.')},
                command('mountCostume', '显示造型界面 [COSTUME] 命名为 [ID]', 'show costume UI [COSTUME] named [ID]',
                    {COSTUME: menu('uiCostumes', ''), ID: str(tr('菜单', 'Menu'))}),
                {...command('create', '在 [PARENT] 中建立 [KIND] 叫 [ID]', 'in [PARENT] create [KIND] named [ID]',
                    {PARENT, KIND: menu('kinds', 'button'), ID}), tooltip: tr('父元素留空时放到舞台上。', 'Leave the parent empty for the stage.')},
                command('move', '将 [ID] 移到 x [X] y [Y]', 'move [ID] to x [X] y [Y]', {ID, X: number(0), Y: number(0)}),
                command('show', '[MODE] 元素 [ID]', '[MODE] element [ID]', {MODE: menu('modes', 'show'), ID}),
                command('set', '将 [ID] 的 [KEY] 设为 [VALUE]', 'set [ID] [KEY] to [VALUE]', {ID, KEY, VALUE: str('100')}),
                command('text', '将 [ID] 的文字设为 [TEXT]', 'set [ID] text to [TEXT]', {ID, TEXT: str(tr('开始', 'Start'))}),
                reporter('get', '[ID] 的 [KEY]', '[ID] [KEY]', {ID, KEY: menu('read', 'value')}),
                reporter('event', '本次事件的 [KEY]', 'event [KEY]', {KEY: menu('payload', 'name')}),
                {...command('animate', '[ID] 的 [KEY] 变到 [TO] 用 [TIME] 秒 [EASE] [EXPAND]',
                    '[ID] [KEY] to [TO] in [TIME] s [EASE] [EXPAND]', tween), expandable: parallel, layout: motionLayout},

                group('组件与实例', 'Components and instances'),
                reporter('costumePart', '我的造型界面中的 [PART]', 'my costume UI part [PART]', {PART: str(name)}),
                command('instantiate', '在 [PARENT] 中使用组件 [SOURCE] 叫 [ID]', 'in [PARENT] instantiate [SOURCE] as [ID]',
                    {PARENT, SOURCE: str(tr('物品格', 'Slot')), ID: str(tr('格子1', 'Slot1'))}),
                command('slot', '[ID] 部件位置 [SLOT]', '[ID] part placement [SLOT]', {ID, SLOT: menu('slot', 'thumb')}),
                command('param', '将 [ID] 的参数 [PARAM] 设为 [VALUE]', 'set [ID] parameter [PARAM] to [VALUE]',
                    {ID, PARAM: str('value'), VALUE: str('100')}),
                reporter('readParam', '[ID] 的参数 [PARAM]', '[ID] parameter [PARAM]', {ID, PARAM: str('value')}),

                group('焦点与导航', 'Focus and navigation'),
                command('navigate', '界面导航 [ACTION]', 'UI navigation [ACTION]', {ACTION: menu('navigation', 'next')}),
                command('focus', '将焦点移到 [ID]', 'focus [ID]', {ID}),
                reporter('pressed', '[ID] 正被按住？', '[ID] pressed?', {ID}, true),
                reporter('focused', '获得焦点的元素', 'focused element'),

                group('子元素与布局', 'Children and layout'),
                command('layout', '[ID] 按 [LAYOUT] 排列 间隔 [GAP]', '[ID] layout [LAYOUT] gap [GAP]', {ID, LAYOUT: menu('layout', 'column'), GAP: number(8)}),
                command('size', '[ID] 宽 [W] 高 [H]', '[ID] width [W] height [H]', {ID, W: number(160), H: number(36)}),
                command('change', '将 [ID] 的 [KEY] 增加 [BY]', 'change [ID] [KEY] by [BY]', {ID, KEY, BY: number(10)}),
                command('copy', '复制 [ID] 到 [PARENT] 叫 [NAME]', 'copy [ID] into [PARENT] as [NAME]', {ID, PARENT, NAME: str(name + '2')}),
                command('reparent', '保持位置 移动 [ID] 到 [PARENT] 第 [INDEX] 层', 'keep position move [ID] into [PARENT] layer [INDEX]', {ID, PARENT, INDEX: number(1)}),
                reporter('child', '[PARENT] 的第 [INDEX] 个子元素', 'child of [PARENT] at [INDEX]', {PARENT, INDEX: number(1)}),
                reporter('created', '刚建立的元素', 'last created element'),
                reporter('element', '设计中的 [ELEMENT]', 'designed element [ELEMENT]', {ELEMENT: menu('elements', '')}),
                reporter('exists', '存在元素 [ID]？', 'element [ID] exists?', {ID}, true),
                command('remove', '移除 [ID] 和子元素', 'remove [ID] and children', {ID}),

                group('数据源与模板', 'Data and templates'),
                command('dataSource', '[ID] 的数据源设为 [SOURCE] [NAME] 路径 [PATH]', 'set [ID] data to [SOURCE] [NAME] path [PATH]',
                    {ID, SOURCE: menu('dataSources', 'variable'), NAME: str(''), PATH: str('')}),
                command('repeatData', '让 [ID] 重复使用组件 [TEMPLATE] 标识字段 [KEY]', 'repeat [TEMPLATE] in [ID] key field [KEY]',
                    {ID, TEMPLATE: menu('uiCostumes', ''), KEY: str('')}),
                command('mapTemplate', '[ID] 按字段 [PATH] 匹配 [TAG] 使用组件 [TEMPLATE]', '[ID] when [PATH] equals [TAG] use [TEMPLATE]',
                    {ID, PATH: str('type'), TAG: str(''), TEMPLATE: menu('uiCostumes', '')}),
                command('bindProperty', '[ID] 的 [KEY] 绑定数据路径 [PATH]', 'bind [KEY] of [ID] to path [PATH]',
                    {ID, KEY: menu('fields', 'text'), PATH: str('@item')}),
                command('selectData', '点击 [ID] 的数据项时将标识存入变量 [VAR]', 'store clicked key of [ID] in variable [VAR]',
                    {ID, VAR: str('')}),
                reporter('dataNode', '[ID] 中标识为 [KEY] 的实例', 'item in [ID] with key [KEY]', {ID, KEY: str('1')}),
                reporter('itemData', '当前数据的 [PATH]', 'item data at [PATH]', {PATH: str('')}),
                reporter('parentData', '上一级数据的 [PATH]', 'parent data at [PATH]', {PATH: str('')}),
                command('unbindData', '解除 [ID] 的数据绑定', 'unbind data of [ID]', {ID}),

                group('JSON生成与诊断', 'JSON and diagnostics'),
                command('bindJSON', '让容器 [ID] 随 JSON 变量 [VAR] 更新', 'populate [ID] from JSON variable [VAR]',
                    {ID, VAR: str(tr('设置数据', 'settings'))}),
                reporter('jsonError', '容器 [ID] 的绑定错误', 'binding error for [ID]', {ID}),
                command('fromJSON', '在容器 [ID] 中按 JSON 生成 [JSON]', 'populate [ID] from JSON [JSON]',
                    {ID, JSON: str('[{"id":"volume","type":"slider","label":"Volume","default":60}]')}),
                reporter('valuesJSON', '容器 [ID] 的数据 JSON', 'values of [ID] as JSON', {ID}),
                reporter('dataError', '上次界面数据错误', 'last UI data error', {}),

                group('变量与列表', 'Variables and lists'),
                command('bind', '[ID] 的值与变量 [VAR] [MODE] 同步', 'bind [ID] to variable [VAR] [MODE]', {ID, VAR: str(tr('音量', 'Volume')), MODE: menu('direction', 'both')}),
                command('list', '[ID] 显示列表 [LIST] 行模板 [TEMPLATE]', '[ID] show list [LIST] row template [TEMPLATE]', {ID, LIST: str(tr('物品', 'Items')), TEMPLATE: str('')}),

                group('动效控制', 'Motion controls'),
                {...command('ripple', '在 [ID] 内 x [X] y [Y] 播放涟漪 颜色 [COLOR] 用 [TIME] 秒',
                    'ripple on [ID] at x [X] y [Y] color [COLOR] over [TIME] s',
                    {ID, X: number(0), Y: number(0), COLOR: str('#ffffff66'), TIME}),
                layout: {summary: tr('播放涟漪', 'Ripple'), rows: [{before: 'COLOR'}]}},
                {...command('animateWait', '[ID] 的 [KEY] 变到 [TO] 用 [TIME] 秒 [EASE] 并等待 [EXPAND]',
                    '[ID] [KEY] to [TO] in [TIME] s [EASE] and wait [EXPAND]', tween), expandable: parallel, compile: null,
                layout: {...motionLayout, summary: tr('界面动效并等待', 'Animate UI and wait')}},
                command('stop', '停止 [ID] 的 [KEY] 动画', 'stop [ID] [KEY] animation', {ID, KEY}),
                reporter('easing', '[EASE] 进度 [T] % 的值', '[EASE] at [T] %', {EASE, T: number(50)}),

                group('弹窗', 'Popups'),
                command('open', '弹出 [ID] 用 [TIME] 秒 [EASE]', 'open [ID] in [TIME] s [EASE]', popup),
                command('openItem', '弹出 [ID] 传入本次列表项', 'open [ID] with this list item', {ID}),
                {...command('openWait', '弹出 [ID] 用 [TIME] 秒 [EASE] 等待关闭', 'open [ID] in [TIME] s [EASE] and wait for close', popup), compile: null},
                command('close', '关闭 [ID] 用 [TIME] 秒 返回 [RESULT]', 'close [ID] in [TIME] s return [RESULT]', {ID, TIME: number(0.15), RESULT: str('OK')}),
                reporter('result', '弹窗返回值', 'dialog result'),
                command('pause', '[MODE] 本场景玩法', '[MODE] gameplay in this scene', {MODE: menu('pause', 'pause')}),

                group('叠加动效', 'Motion layers'),
                {...command('overlay', '[ID] 叠加 [LAYER] [KEY] 到 [TO] 用 [TIME] 秒 [EASE] [EXPAND]',
                    '[ID] layer [LAYER] [KEY] to [TO] in [TIME] s [EASE] [EXPAND]',
                    {...layer, KEY: axis, TO: number(16), TIME: number(0.4), EASE: menu('easing', 'spring')}),
                expandable: extraAxes(false),
                layout: {summary: tr('叠加动效', 'Overlay motion'), rows: [{before: 'KEY'}, {before: 'TIME'}, extraProperty]},
                tooltip: tr('不同层同时播放。偏移和旋转相加，百分比相乘。', 'Layers play together. Offsets and rotation add, percentages multiply.')},
                {...command('impulse', '[ID] 的 [LAYER] [MODE] [KEY] 初速度 [SPEED] 用 [TIME] 秒 [EXPAND]',
                    '[ID] layer [LAYER] [MODE] [KEY] initial speed [SPEED] over [TIME] s [EXPAND]',
                    {...layer, MODE: menu('motionModes', 'spring'), KEY: axis, SPEED: number(760), TIME: number(0.5)}),
                expandable: extraAxes(true),
                layout: {summary: tr('动效层初速度', 'Layer impulse'), rows: [{before: 'KEY'}, extraProperty]},
                tooltip: tr('初速度按每秒计算。拖动松手时可用本次事件的局部横速和纵速。',
                    'Speed is per second. On release, use the local X and Y drag speeds from the event.')},
                {...command('controlLayer', '[ID] 的动效层 [LAYER] [ACTION]', '[ID] layer [LAYER] [ACTION]',
                    {...layer, ACTION: menu('layerActions', 'return')}),
                layout: {summary: tr('控制动效层', 'Control motion layer')}},
                {...reporter('layerValue', '[ID] 的动效层 [LAYER] 的 [KEY]', '[ID] layer [LAYER] [KEY]',
                    {...layer, KEY: axis}),
                layout: {summary: tr('动效层属性', 'Motion layer property')}},

                group('角色与容器', 'Sprites and containers'),
                command('joinContainer', '自己加入容器 [PARENT] 局部 x [X] y [Y]', 'join [PARENT] at local x [X] y [Y]',
                    {PARENT, X: number(0), Y: number(0)}),
                reporter('myNode', '自己的容器元素', 'my container element', {}),
                command('leaveContainer', '自己离开界面容器', 'leave UI container', {}),
                command('badge', '在自己头顶显示界面造型 [COSTUME] 偏移 x [X] y [Y]',
                    'show UI costume [COSTUME] above me offset x [X] y [Y]', {COSTUME: menu('uiCostumes', ''), X: number(0), Y: number(6)}),
                reporter('myBadge', '自己的头顶界面', 'my overhead UI', {}),
                command('unbadge', '移除自己的头顶界面', 'remove my overhead UI', {}),
                command('attach', '让自己跟随界面元素 [ID]', 'follow element [ID]', {ID}),
                command('detach', '解除自己与界面的跟随', 'stop following UI'),

                group('造型与绘制', 'Costumes and drawing'),
                command('mask', '将 [ID] 的 [MASK] 设为 [SPRITE] 的造型 [IMAGE]', 'set [ID] [MASK] to [SPRITE] costume [IMAGE]',
                    {ID, MASK: menu('maskMode', 'alpha'), SPRITE: str(''), IMAGE: str('')}),
                command('appearance', '[ID] 外观 [MODE]', '[ID] appearance [MODE]', {ID, MODE: menu('appearance', 'custom')}),
                command('skin', '[ID] 的 [PART] 用 [SPRITE] 的造型 [IMAGE]', 'set [ID] [PART] to [SPRITE] costume [IMAGE]',
                    {ID, PART: menu('parts', 'pressedImage'), SPRITE: str(''), IMAGE: str('')}),
                reporter('icon', '图标 [SPRITE] 的造型 [IMAGE]', 'icon from [SPRITE] costume [IMAGE]', {SPRITE: str(''), IMAGE: str('')}),
                command('costume', '[ID] 显示 [SPRITE] 的造型 [IMAGE] 九宫格边距 [SLICE]', '[ID] show [SPRITE] costume [IMAGE] slice [SLICE]', {ID, SPRITE: str(''), IMAGE: str(''), SLICE: number(0)}),
                {...command('draw', '在 [ID] 画 [SHAPE] 左上 x [X] y [Y] 宽 [W] 高 [H] 颜色 [COLOR] 粗细或圆角 [SIZE]',
                    'on [ID] draw [SHAPE] top left x [X] y [Y] width [W] height [H] color [COLOR] size [SIZE]',
                    {ID, SHAPE: menu('shapes', 'rect'), X: number(0), Y: number(0), W: number(50), H: number(24), COLOR: str('#7563db'), SIZE: number(4)}),
                layout: {summary: tr('绘制界面图形', 'Draw UI shape'), rows: [{before: 'X'}, {before: 'COLOR'}]}},
                command('clear', '擦除 [ID] 上的绘制', 'clear drawings on [ID]', {ID})
            ]
        };
    }

    DESIGN () {
        this.runtime.emit('GANDI_UI_OPEN');
    }

    fromJSON ({ID, JSON: raw}, util) {
        const root = this.ui.get(ID);
        util.thread.uiDataError = views.generate(this.ui, root, raw, util.target);
        if (!util.thread.uiDataError) views.bind(this.ui, root, '', util.target);
    }

    bindJSON ({ID, VAR}, util) {
        util.thread.uiDataError = views.bind(this.ui, this.ui.get(ID), String(VAR), util.target);
    }

    jsonError ({ID}) {
        const node = this.ui.get(ID);
        return node?.bindingError || node?.slotError || node?.motionError || node?.link?.error || '';
    }

    configure (id, patch, util) {
        const ui = this.ui;
        const node = ui.get(id);
        if (!node || node.virtual) return;
        bindings.configure(ui, node, {...node.binding, ...patch}, util.target);
        bindings.refresh(ui, node);
    }

    dataSource ({ID, SOURCE, NAME, PATH}, util) {
        this.configure(ID, {source: SOURCE, name: String(NAME), path: String(PATH)}, util);
    }

    repeatData ({ID, TEMPLATE, KEY}, util) {
        this.configure(ID, {template: String(TEMPLATE), key: String(KEY)}, util);
    }

    mapTemplate ({ID, PATH, TAG, TEMPLATE}, util) {
        const previous = this.ui.get(ID)?.binding;
        const cases = previous?.by === PATH && Array.isArray(previous.cases) ?
            previous.cases.filter(pair => pair?.[0] !== String(TAG)) : [];
        cases.push([String(TAG), String(TEMPLATE)]);
        this.configure(ID, {by: String(PATH), cases}, util);
    }

    bindProperty ({ID, KEY, PATH}, util) {
        if (!own(fields, KEY)) return;
        this.configure(ID, {props: {...this.ui.get(ID)?.binding?.props, [KEY]: String(PATH)}}, util);
    }

    selectData ({ID, VAR}, util) {
        this.configure(ID, {select: String(VAR)}, util);
    }

    unbindData ({ID}) {
        const ui = this.ui;
        const node = ui.get(ID);
        if (!node) return;
        for (const row of node.repeated?.values() || []) ui.remove(row);
        node.binding = node.repeatContext = node.repeated = node.boundValues = node.valueLink = null;
        node.bindingError = '';
        ui.bindings.delete(node);
    }

    dataNode ({ID, KEY}) {
        return this.ui.get(ID)?.repeated?.get(String(KEY))?.ref || '';
    }

    itemData ({PATH}, util) {
        return bindings.readEvent(util.thread.hatParam?.gandiUI?.item, String(PATH));
    }

    parentData ({PATH}, util) {
        return bindings.readEvent(util.thread.hatParam?.gandiUI?.parentData, String(PATH));
    }

    dataError (args, util) {
        return util.thread.uiDataError || '';
    }

    valuesJSON ({ID}) {
        return JSON.stringify(views.values(this.ui.get(ID)));
    }

    param ({ID, PARAM, VALUE}) {
        params.put(this.ui, this.ui.get(ID), String(PARAM), VALUE);
    }

    readParam ({ID, PARAM}) {
        return params.get(this.ui.get(ID), String(PARAM));
    }

    ripple ({ID, X, Y, COLOR, TIME}) {
        this.ui.ensure();
        this.ui.ripple(this.ui.get(ID), num(X), num(Y), String(COLOR), num(TIME));
    }

    mask ({ID, MASK, SPRITE, IMAGE}, util) {
        this.assign(ID, {maskMode: MASK, maskSprite: spriteKey(SPRITE, util.target), maskImage: IMAGE});
    }

    joinContainer ({PARENT, X, Y}, util) {
        const node = costumes.join(this.ui, util.target, this.ui.get(PARENT), num(X), num(Y));
        this.last.set(util.thread, node?.ref || '');
    }

    myNode (args, util) {
        return this.ui.members.get(util.target)?.ref || '';
    }

    leaveContainer (args, util) {
        const tag = this.ui.badges.get(util.target);
        if (tag && tag.parent !== this.ui.root) {
            this.ui.reparent(tag, this.ui.root, this.ui.root.children.length);
            this.ui.set(tag, 'anchorY', 50);
        }
        this.ui.remove(this.ui.members.get(util.target));
        if (!util.target.isStage) costumes.sync(this.ui, util.target);
    }

    badge ({COSTUME, X, Y}, util) {
        const costume = util.target.sprite.costumes.find(c => c.name === String(COSTUME));
        const node = costumes.badge(this.ui, util.target, costume, num(X), num(Y));
        this.last.set(util.thread, node?.ref || '');
    }

    myBadge (args, util) {
        return this.ui.badges.get(util.target)?.ref || '';
    }

    unbadge (args, util) {
        this.ui.remove(this.ui.badges.get(util.target));
    }

    costumeMenu () {
        const target = this.runtime.getEditingTarget();
        const pool = target?.isStage ? this.runtime.scenes?.editingPanelTargets?.() || this.runtime.targets : [target];
        const names = new Set();
        for (const actor of pool) {
            if (!actor || actor.isOriginal === false) continue;
            for (const c of actor.sprite?.costumes || []) if (costumes.definition(c)) names.add(c.name);
        }
        const items = Array.from(names, name => ({text: name, value: name}));
        return items.length ? items : [{text: '—', value: ''}];
    }

    mountCostume ({COSTUME, ID}, util) {
        const costume = util.target.sprite.costumes.find(c => c.name === String(COSTUME));
        const root = costumes.mount(this.ui, costume, String(ID), util.target);
        if (root) this.ui.manualCostumes.add(root);
        this.last.set(util.thread, root ? root.ref : '');
    }

    costumePart ({PART}, util) {
        const root = costumes.sync(this.ui, util.target);
        if (!root) return '';
        const n = PART === '' ? root : root.partsByName.get(String(PART));
        return n && this.ui.refs.has(n.ref) ? n.ref : '';
    }

    openItem ({ID}, util) {
        const ui = this.ui;
        const n = ui.get(ID);
        const e = util.thread.hatParam && util.thread.hatParam.gandiUI;
        if (n) ui.open(n, n.p.duration, n.p.easing, e && e.index ? {item: e.item, index: e.index} : null);
    }

    elementMenu (targetId) {
        const stage = this.runtime.getEditingStage();
        const rows = stage && this.host.records(stage);
        const items = (rows || []).filter(r => r && r.name).map(r => ({text: r.parent ? r.parent + ' / ' + r.name : r.name,
            value: r.id ? '@design:' + r.id : r.name}));
        const target = (targetId && this.runtime.getTargetById(targetId)) || this.runtime.getEditingTarget();
        for (const costume of target?.sprite?.costumes || []) {
            const doc = costumes.definition(costume);
            if (!doc) continue;
            for (const row of doc.nodes) {
                if (row?.id && row.name) items.push({text: costume.name + ' / ' + row.name,
                    value: costumes.layerKey(costume, row.id)});
            }
        }
        return items.length ? items : [{text: '—', value: ''}];
    }

    element ({ELEMENT}, util) {
        if (String(ELEMENT).startsWith('@layer:') && util?.target) {
            const ui = this.ui;
            const event = util.thread?.hatParam?.gandiUI;
            const mine = root => root?.owner === util.target && ui.refs.has(root.ref) && root.partsById?.has(ELEMENT);
            // 依次看触发事件的那一份、正穿着的造型、用积木创建的（同一张建了几份时取最后建的）、头顶名牌。
            const instance = [event && ui.get(event.instance), costumes.sync(ui, util.target),
                ...Array.from(ui.manualCostumes).reverse(), ui.badges.get(util.target)].find(mine);
            const part = instance?.partsById.get(ELEMENT);
            return part && ui.refs.has(part.ref) ? part.ref : '';
        }
        const n = this.ui.get(ELEMENT);
        return n ? n.ref : '';
    }

    get ui () {
        return this.host.tree();
    }

    when ({ID, EVENT}, util) {
        const e = util.thread.hatParam && util.thread.hatParam.gandiUI;
        if (!e || e.event !== EVENT ||
            ![e.name, e.ref, e.origin, '*', ...(e.container ? [e.container] : [])].includes(String(ID))) return false;
        util.thread.hatParam = {...util.thread.hatParam, REF: e.ref ?? e.name, VALUE: e.value ?? ''};
        return true;
    }

    event ({KEY}, util) {
        const e = util.thread.hatParam && util.thread.hatParam.gandiUI;
        return e && own(payload, KEY) ? e[KEY] ?? '' : '';
    }

    navigate ({ACTION}) {
        this.ui.navigate(ACTION);
    }

    parent (name) {
        return String(name) ? this.ui.get(name) || null : this.ui.root;
    }

    create ({KIND, ID, PARENT}, util) {
        const n = this.ui.add(KIND, String(ID), this.parent(PARENT));
        this.last.set(util.thread, n ? n.ref : '');
    }

    copy ({ID, PARENT, NAME}, util) {
        const n = this.ui.copy(this.ui.get(ID), this.parent(PARENT), String(NAME));
        this.last.set(util.thread, n ? n.ref : '');
    }

    instantiate ({PARENT, SOURCE, ID}, util) {
        const ui = this.ui;
        const node = ui.library.instantiate(ui, String(SOURCE), this.parent(PARENT), String(ID));
        this.last.set(util.thread, node ? node.ref : '');
    }

    slot ({ID, SLOT}) { this.assign(ID, {slot: SLOT}); }

    created (_, util) {
        return this.last.get(util.thread) || '';
    }

    remove ({ID}) {
        this.ui.remove(this.ui.get(ID));
    }

    reparent ({ID, PARENT, INDEX}) {
        this.ui.reparent(this.ui.get(ID), this.parent(PARENT), num(INDEX) - 1, true);
    }

    child ({PARENT, INDEX}) {
        const n = this.parent(PARENT);
        const child = n && n.children[num(INDEX) - 1];
        return child ? child.ref : '';
    }

    exists ({ID}) {
        return !!this.ui.get(ID);
    }

    assign (id, values) {
        const ui = this.ui;
        const n = ui.get(id);
        for (const [key, value] of Object.entries(values)) ui.set(n, key, value);
    }

    set ({ID, KEY, VALUE}, util) {
        if (util?.target && (VALUE === '_myself_' || VALUE === '_original_') &&
            (KEY === 'follow' || KEY === 'sprite' || KEY === 'maskSprite')) VALUE = spriteKey(VALUE, util.target);
        this.ui.set(this.ui.get(ID), KEY, VALUE);
    }

    get ({ID, KEY}) {
        const ui = this.ui;
        const n = ui.get(ID);
        if (!n || !own(read, KEY)) return '';
        ui.resolve(n);
        if (own(n.p, KEY)) return n.p[KEY];
        ui.ensure();
        switch (KEY) {
        case 'slotElement': return ui.refs.has(n.slotNode?.ref) ? n.slotNode.ref : '';
        case 'count': return n.children.length;
        case 'screenX': return ui.position(n)[0];
        case 'screenY': return ui.position(n)[1];
        case 'measuredW': return n.metrics ? n.metrics.width : 0;
        case 'measuredH': return n.metrics ? n.metrics.height : 0;
        case 'actualW': return n.w || 0;
        case 'actualH': return n.h || 0;
        default: return n[KEY] || '';
        }
    }

    change ({ID, KEY, BY}) {
        this.set({ID, KEY, VALUE: num(this.get({ID, KEY})) + num(BY)});
    }

    text ({ID, TEXT}) { this.assign(ID, {text: TEXT}); }
    move ({ID, X, Y}) { this.assign(ID, {x: X, y: Y}); }
    size ({ID, W, H}) { this.assign(ID, {width: W, height: H}); }
    show ({ID, MODE}) { this.assign(ID, {visible: MODE === 'show'}); }
    layout ({ID, LAYOUT, GAP}) { this.assign(ID, {layout: LAYOUT, gap: GAP}); }
    bind ({ID, VAR, MODE}) { this.assign(ID, {bind: VAR, writable: MODE === 'both'}); }
    list ({ID, LIST, TEMPLATE}) { this.assign(ID, {list: LIST, template: TEMPLATE}); }
    pressed ({ID}) { return this.ui.pressed(this.ui.get(ID)); }
    focused () { return this.ui.focus ? this.ui.focus.ref : ''; }
    focus ({ID}) {
        const n = this.ui.get(ID);
        this.ui.ensure();
        this.ui.focusOn(n && n.active && n.onStage ? n : null);
    }

    animateTogether (args) {
        const {ID, KEY, TO, TIME, EASE} = args;
        const ui = this.ui;
        const n = ui.get(ID);
        const seconds = num(TIME);
        const tracks = [ui.tween(n, KEY, num(TO), seconds, EASE)];
        if (n && own(args, 'PROP1')) {
            for (const {PROP, VALUE} of expandedSlots(args, ['PROP', 'VALUE'])) {
                if (PROP && VALUE !== undefined) tracks.push(ui.tween(n, PROP, num(VALUE), seconds, EASE));
            }
        }
        return tracks;
    }

    animate (args) {
        this.animateTogether(args);
    }

    animateWait (args, util) {
        const frame = util.stackFrame;
        if (!frame.tracks) frame.tracks = this.animateTogether(args);
        if (frame.tracks.some(track => track && !track.done)) util.yield();
    }

    _layerMotion (args, impulse) {
        const ui = this.ui;
        const node = ui.get(args.ID);
        if (!node) return;
        const layer = String(args.LAYER ?? '');
        const seconds = num(args.TIME);
        const apply = (key, value) => {
            if (!layerAxes.includes(key) || value === undefined) return;
            if (impulse) ui.impulse(node, layer, key, num(value), seconds, args.MODE);
            else ui.tweenLayer(node, layer, key, num(value), seconds, args.EASE);
        };
        apply(args.KEY, impulse ? args.SPEED : args.TO);
        if (own(args, 'PROP1')) {
            for (const {PROP, VALUE} of expandedSlots(args, ['PROP', 'VALUE'])) apply(PROP, VALUE);
        }
    }

    overlay (args) {
        this._layerMotion(args, false);
    }

    impulse (args) {
        this._layerMotion(args, true);
    }

    controlLayer ({ID, LAYER, ACTION}) {
        const ui = this.ui;
        const node = ui.get(ID);
        if (node) ui.layerAction(node, String(LAYER ?? ''), ACTION);
    }

    layerValue ({ID, LAYER, KEY}) {
        const ui = this.ui;
        const node = ui.get(ID);
        return node && layerAxes.includes(KEY) ? ui.layerValue(node, String(LAYER ?? ''), KEY) : 0;
    }

    stop ({ID, KEY}) {
        const n = this.ui.get(ID);
        if (n) this.ui.stop(n, KEY);
    }

    easing ({EASE, T}) { return ease(EASE, num(T) / 100); }
    open ({ID, TIME, EASE}) { this.ui.open(this.ui.get(ID), num(TIME), EASE); }

    openWait ({ID, TIME, EASE}, util) {
        const frame = util.stackFrame;
        if (!frame.win) frame.win = this.ui.open(this.ui.get(ID), num(TIME), EASE);
        if (frame.win && !frame.win.done) util.yield();
        else util.thread.uiResult = frame.win && frame.win.result;
    }

    close ({ID, TIME, RESULT}) { this.ui.close(this.ui.get(ID), num(TIME), RESULT); }
    result (_, util) { return util.thread.uiResult === undefined ? this.ui.result : util.thread.uiResult; }
    pause ({MODE}) { this.host.pause(this.ui.stage, MODE === 'pause'); }

    costume ({ID, SPRITE, IMAGE, SLICE}, util) {
        this.assign(ID, {sprite: spriteKey(SPRITE, util.target), image: IMAGE, slice: SLICE});
    }

    appearance ({ID, MODE}) { this.assign(ID, {appearance: MODE}); }
    icon ({SPRITE, IMAGE}, util) {
        return iconToken(spriteKey(SPRITE, util.target), IMAGE);
    }
    skin ({ID, PART, SPRITE, IMAGE}, util) {
        if (own(parts, PART)) this.assign(ID, {[PART]: IMAGE || String(SPRITE ?? '') ? this.icon({SPRITE, IMAGE}, util) : ''});
    }

    draw ({ID, SHAPE, X, Y, W, H, COLOR, SIZE}) {
        const n = this.ui.get(ID);
        if (!n || n.art.length >= 50000) return;
        n.art.push({shape: SHAPE, x: num(X), y: num(Y), width: num(W), height: num(H), color: String(COLOR), size: Math.max(0, num(SIZE))});
        this.ui.dirty = true;
    }

    clear ({ID}) {
        const n = this.ui.get(ID);
        if (n) n.art.length = 0;
        this.ui.dirty = true;
    }

    attach ({ID}, util) {
        this.detach({}, util);
        const n = this.ui.get(ID);
        if (!n || util.target.isStage) return;
        if (!util.gandiOwner) {
            n.actor = util.target.id;
            return;
        }
        // 旧的“自己跟随”仍是单个关联。展开后同一节点可以同时带动一组克隆。
        if (!n.followers) n.followers = new Set();
        n.followers.add(util.target.id);
        this.host.followers.set(util.target, n.followers);
    }

    detach (_, util) {
        this.host.followers.get(util.target)?.delete(util.target.id);
        this.host.followers.delete(util.target);
        for (const n of this.ui.nodes.values()) if (n.actor === util.target.id) n.actor = null;
    }
}
module.exports = GandiUI;
