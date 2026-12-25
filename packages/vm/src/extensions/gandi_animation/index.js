const BlockType = require('../../extension-support/block-type');
const ArgumentType = require('../../extension-support/argument-type');
const TargetType = require('../../extension-support/target-type');
const Cast = require('../../util/cast');
const SoundTransport = require('../../util/sound-transport');

const EXT_ID = 'gandiAnimation';

/** 积木栏那颗「打开动画编辑器」按下去发的事件，编辑器听 runtime 上这一条。 */
const OPEN_EDITOR_EVENT = 'GANDI_ANIMATION_OPEN';

const svgURI = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
// 分类图标：连着的几帧
// eslint-disable-next-line max-len
const menuIconURI = svgURI('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><path d="M5 15v10" stroke="#EE5C98" stroke-width="4" stroke-linecap="round" opacity=".4"/><path d="M11.500 12v16" stroke="#EE5C98" stroke-width="4" stroke-linecap="round" opacity=".7"/><rect x="16" y="8" width="22" height="24" rx="6" fill="#EE5C98"/><path d="M24 15.500v9l7-4.500z" fill="#FFF" stroke="#FFF" stroke-width="2" stroke-linejoin="round"/></svg>');
// 积木底色也是粉色，换成白的才看得见
// eslint-disable-next-line max-len
const blockIconURI = svgURI('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><path d="M5 15v10" stroke="#FFF" stroke-width="4" stroke-linecap="round" opacity=".4"/><path d="M11.500 12v16" stroke="#FFF" stroke-width="4" stroke-linecap="round" opacity=".7"/><rect x="16" y="8" width="22" height="24" rx="6" fill="#FFF"/><path d="M24 15.500v9l7-4.500z" fill="#D9558C" stroke="#D9558C" stroke-width="2" stroke-linejoin="round"/></svg>');

/**
 * 文案表：[key, 中文, 英文]。
 *
 * opcode、参数名、菜单的键上线后不能改（作品里存的、文本写法里写的都是它们）；字可以改，
 * **但 [参数] 在一句话里的先后不能动，中英文必须一样**：代码模式里参数的顺序就是 arguments 的键序
 * （gandi-gui-3.0/src/dsl/schema.ts），getInfo 里 arguments 的键也按这个先后写。
 * @type {Array.<Array.<string>>}
 */
const STRINGS = [
    ['lang', 'zh', 'en'],
    ['name', '动画', 'Animation'],
    ['button.open', '打开动画编辑器', 'Open the animation editor'],

    ['play', '播放动画 [NAME] [MODE]', 'play animation [NAME] [MODE]'],
    ['play.tooltip', '循环的片段记成平时播的那个；只播一次的（攻击、受伤）盖在上面播，播完自动回到平时那个。已经在播的不会从头来，选「从头」才会',
        'A looping clip becomes the one played normally; a play-once clip (attack, hurt) plays over it and then goes back. A clip that is already playing keeps going unless you choose "from start"'],
    ['playAndWait', '播放动画 [NAME] 并等待播完', 'play animation [NAME] until done'],
    ['playAndWait.tooltip', '循环的片段播完一遍就往下走', 'For a looping clip, continues after one loop'],
    ['stop', '停止动画', 'stop animation'],
    ['stop.tooltip', '停在当前这一帧，动画机也不再走，直到下一次播放或「继续动画」',
        'Stays on the current frame and the state machine stops until the next play or "resume animation"'],
    ['pause', '暂停动画', 'pause animation'],
    ['resume', '继续动画', 'resume animation'],
    ['resume.tooltip', '用积木换过造型、暂停过、停止过，都从这里接着播；有动画机的交回动画机',
        'Continues after costume blocks, pause or stop; hands control back to the state machine if there is one'],
    ['setSpeed', '把动画速度设为 [VALUE] %', 'set animation speed to [VALUE] %'],
    ['setSpeed.tooltip', '100 是原速，负数倒放', '100 is normal speed; negative plays backwards'],
    ['setFrame', '跳到动画第 [VALUE] 帧', 'go to animation frame [VALUE]'],

    ['setParam', '把动画参数 [NAME] 设为 [VALUE]', 'set animation parameter [NAME] to [VALUE]'],
    ['trigger', '触发 [NAME]', 'trigger [NAME]'],
    ['trigger.tooltip', '动画机里的转移用掉它就熄灭；0.1 秒内没被用掉也熄灭',
        'Goes off when a transition uses it, or after 0.1 seconds if none does'],
    ['travel', '[MODE] 到状态 [NAME]', '[MODE] to state [NAME]'],
    ['travel.tooltip', '「走过去」沿动画机里的转移一段一段走过去（每一段照它自己的时机），走不通就直接切',
        '"Walk" follows the transitions one by one, each at its own timing; jumps straight there if there is no path'],
    ['setVariant', '把外观设为 [NAME]', 'set look to [NAME]'],
    ['setVariant.tooltip', '同一套动画换一组帧（小 / 大 / 火），接着当前的进度', 'Switches to another set of frames for the same animations, keeping progress'],
    ['setLayerWeight', '把动画层 [NAME] 的权重设为 [VALUE] %', 'set animation layer [NAME] weight to [VALUE] %'],
    ['setLayerWeight.tooltip', '0 是不叠，100 是照动画层里配的全叠上；停止后回到动画编辑器里设的',
        '0 adds nothing, 100 adds the layer fully; goes back to the editor setting when the project stops'],

    ['clipValue', '动画的 [PROP]', 'animation [PROP]'],
    ['paramValue', '动画参数 [NAME]', 'animation parameter [NAME]'],
    ['isPlaying', '正在播放 [NAME]？', 'playing [NAME]?'],
    ['isInState', '在状态 [NAME]？', 'in state [NAME]?'],

    ['whenFinished', '当动画 [NAME] 播完 [CLIP]', 'when animation [NAME] finishes [CLIP]'],
    ['whenFinished.tooltip', '循环的片段每播完一遍一次', 'Once per loop for a looping clip'],
    ['whenEvent', '当到达动画事件 [EVENT] [CUE]', 'when animation event [EVENT] [CUE]'],
    ['whenEvent.tooltip', '事件在动画编辑器的时间轴上加，只在播到它的那只角色或克隆体上触发',
        'Events are added on the timeline in the animation editor; runs only on the sprite or clone that reached it'],
    ['waitEvent', '等待动画事件 [EVENT]', 'wait for animation event [EVENT]'],
    ['waitEvent.tooltip', '等到这只角色的动画播到这个事件；动画停了就不再等', 'Waits until this sprite\'s animation reaches the event; stops waiting if the animation stops'],
    ['whenEnter', '当进入状态 [NAME] [STATE]', 'when entering state [NAME] [STATE]'],
    ['whenExit', '当离开状态 [NAME] [STATE]', 'when leaving state [NAME] [STATE]'],

    ['group.machine', '动画机', 'State machine'],
    ['group.actions', '动作判定', 'Action windows'],
    ['hurtCircle', '设受击圈 x [X] y [Y] 半径 [RADIUS]（0 关）',
        'set hurt circle at x [X] y [Y] radius [RADIUS] (0 off)'],
    ['attack', '攻击 x [X] y [Y] 半径 [RADIUS] 延迟 [DELAY] 秒 持续 [SECONDS] 秒',
        'attack at x [X] y [Y] radius [RADIUS] after [DELAY] s for [SECONDS] s'],
    ['attack.tooltip', 'x、y 是相对我的偏移。每次攻击只命中每只角色或克隆体一次，持续 0 秒取消。',
        'X and Y are offsets from me. Each attack can hit each sprite or clone once. Use 0 seconds to cancel.'],
    ['guard', '[MODE] 延迟 [DELAY] 秒 持续 [SECONDS] 秒', '[MODE] after [DELAY] s for [SECONDS] s'],
    ['combatValue', '动作的 [PROP]', 'action [PROP]'],
    ['whenCombat', '当我 [EVENT] 对方 [OTHER] x [X] y [Y]', 'when I [EVENT] other [OTHER] x [X] y [Y]'],
    ['beatValue', '声音 [SOUND] 每分钟 [BPM] 拍 每小节 [METER] 拍 起点 [OFFSET] 秒的 [PROP]',
        'sound [SOUND] at [BPM] bpm [METER] beats per bar from [OFFSET] s [PROP]'],
    ['menu.hit', '命中', 'land a hit'],
    ['menu.hurt', '受击', 'take a hit'],
    ['menu.guard', '格挡成功', 'block a hit'],
    ['menu.blocked', '被格挡', 'get blocked'],
    ['menu.block', '格挡', 'guard'],
    ['menu.invincible', '无敌', 'invincible'],
    ['menu.attacking', '在攻击有效期', 'in active attack window'],
    ['menu.guarding', '在格挡有效期', 'in guard window'],
    ['menu.immune', '在无敌有效期', 'in invincibility window'],
    ['menu.count', '本次命中数（含格挡）', 'hit count (including blocks)'],
    ['menu.remaining', '攻击剩余秒数', 'attack seconds left'],
    ['menu.targetId', '对方 ID', 'other target ID'],
    ['menu.beat', '第几拍', 'beat number'],
    ['menu.bar', '第几小节', 'bar number'],
    ['menu.inBar', '小节内第几拍', 'beat in bar'],
    ['menu.phase', '拍内进度 %', 'beat progress %'],
    ['menu.position', '播放秒数', 'position in seconds'],
    ['group.read', '读数', 'Readings'],
    ['group.events', '事件', 'Events'],

    ['menu.carry', '接着', 'continue'],
    ['menu.restart', '从头', 'from start'],
    ['menu.walk', '走过去', 'walk'],
    ['menu.jump', '直接切', 'jump'],
    ['menu.clip', '当前动画', 'clip'],
    ['menu.state', '当前状态', 'state'],
    ['menu.variant', '当前外观', 'look'],
    ['menu.frame', '当前帧', 'frame'],
    ['menu.progress', '进度', 'progress'],
    ['menu.any', '任意', 'any'],
    ['menu.none', '（无）', '(none)']
];

const MESSAGES = {'zh-cn': {}, 'en': {}};
for (const [key, zh, en] of STRINGS) {
    MESSAGES['zh-cn'][`${EXT_ID}.${key}`] = zh;
    MESSAGES.en[`${EXT_ID}.${key}`] = en;
}

/** 定死的下拉：菜单名 → [[键, 文案的 key], …]。键存进作品，上线后不能改。 */
const FIXED_MENUS = {
    defenses: [['guard', 'menu.block'], ['invincible', 'menu.invincible']],
    results: [['hit', 'menu.hit'], ['hurt', 'menu.hurt'], ['guard', 'menu.guard'], ['blocked', 'menu.blocked']],
    combatValues: [['attack', 'menu.attacking'], ['guard', 'menu.guarding'], ['invincible', 'menu.immune'],
        ['count', 'menu.count'], ['remaining', 'menu.remaining'], ['targetId', 'menu.targetId']],
    beatValues: [['beat', 'menu.beat'], ['bar', 'menu.bar'], ['inBar', 'menu.inBar'],
        ['phase', 'menu.phase'], ['position', 'menu.position']],
    playModes: [['carry', 'menu.carry'], ['restart', 'menu.restart']],
    travelModes: [['walk', 'menu.walk'], ['jump', 'menu.jump']],
    props: [['clip', 'menu.clip'], ['state', 'menu.state'], ['variant', 'menu.variant'], ['frame', 'menu.frame'], ['progress', 'menu.progress']]
};

/** 定死的下拉的值认成键：键本身、两种语言的字都认（把下拉拖进变量再填回来、别的界面语言存的）。 */
const LOOKUP = {};
for (const name of Object.keys(FIXED_MENUS)) {
    const map = new Map();
    for (const [key, textKey] of FIXED_MENUS[name]) {
        map.set(key, key);
        for (const language of Object.keys(MESSAGES)) {
            const text = MESSAGES[language][`${EXT_ID}.${textKey}`];
            if (text && !map.has(text)) map.set(text, key);
        }
    }
    LOOKUP[name] = map;
}
const keyOf = (menu, value) => LOOKUP[menu].get(Cast.toString(value).trim()) || null;

const ANY = '_any_';

/**
 * 动画积木。实例不存状态：数据在角色的引擎存档里，播放状态在 target._anim，读写都走 runtime.animation
 * （engine/animation/manager.js）。所有积木都只管「我」：舞台上不显示。
 */
class GandiAnimationBlocks {
    constructor (runtime) {
        this.runtime = runtime;
        this.formatMessage = runtime.getFormatMessage(MESSAGES);
    }

    t (key) {
        const id = `${EXT_ID}.${key}`;
        return this.formatMessage({id, default: MESSAGES['zh-cn'][id]});
    }

    get anim () {
        return this.runtime.animation;
    }

    _fixedMenu (name) {
        return {
            acceptReporters: false,
            items: FIXED_MENUS[name].map(([value, textKey]) => ({text: this.t(textKey), value}))
        };
    }

    getInfo () {
        const en = this.t('lang') === 'en';
        const tr = (cn, eng) => en ? eng : cn;
        const number = defaultValue => ({type: ArgumentType.NUMBER, defaultValue});
        const menu = (name, defaultValue) => (typeof defaultValue === 'undefined' ?
            {type: ArgumentType.STRING, menu: name} : {type: ArgumentType.STRING, menu: name, defaultValue});
        const sprite = {filter: [TargetType.SPRITE], targetable: true};
        const sync = returns => (returns ? {sync: true, returns} : 'sync');
        const command = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.COMMAND, text: this.t(opcode), arguments: args || {}, compile: sync()
        }, sprite, extra);
        const reporter = (opcode, args, returns, extra) => Object.assign({
            opcode, blockType: BlockType.REPORTER, text: this.t(opcode), arguments: args || {},
            disableMonitor: true, compile: sync(returns)
        }, sprite, extra);
        const boolean = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.BOOLEAN, text: this.t(opcode), arguments: args || {},
            disableMonitor: true, compile: sync('boolean')
        }, sprite, extra);
        const hat = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.HAT, text: this.t(opcode), arguments: args || {},
            isEdgeActivated: false, shouldRestartExistingThreads: false, targetable: false
        }, sprite, extra);
        const tip = opcode => ({tooltip: this.t(`${opcode}.tooltip`)});
        // 积木拖出来就是这个角色真有的名字
        const first = items => (items.length ? items[0].value : '');
        const clip = first(this.clipMenu());
        const state = first(this.stateMenu());
        const param = first(this.paramMenu());
        const trig = first(this.triggerMenu());
        const variant = first(this.variantMenu());
        const event = first(this.eventMenu());
        const layer = first(this.layerMenu());

        return {
            id: EXT_ID,
            name: this.t('name'),
            color1: '#d9558c',
            color2: '#c2487c',
            color3: '#a83c6b',
            menuIconURI,
            blockIconURI,
            blockVariants: [
                [
                    {opcode: 'pause', label: tr('暂停', 'pause'),
                        text: tr('[VARIANT] 动画', '[VARIANT] animation')},
                    {opcode: 'resume', label: tr('继续', 'resume'),
                        text: tr('[VARIANT] 动画', '[VARIANT] animation')},
                    {opcode: 'stop', label: tr('停止', 'stop'),
                        text: tr('[VARIANT] 动画', '[VARIANT] animation')}
                ],
                [
                    {opcode: 'whenEnter', label: tr('进入', 'entering'),
                        text: tr('当 [VARIANT] 状态 [NAME] [STATE]', 'when [VARIANT] state [NAME] [STATE]')},
                    {opcode: 'whenExit', label: tr('离开', 'leaving'),
                        text: tr('当 [VARIANT] 状态 [NAME] [STATE]', 'when [VARIANT] state [NAME] [STATE]')}
                ]
            ],
            blocks: [
                {func: 'OPEN_EDITOR', blockType: BlockType.BUTTON, text: this.t('button.open')},
                command('play', {NAME: menu('clips', clip), MODE: menu('playModes', 'carry')}, tip('play')),
                Object.assign(command('playAndWait', {NAME: menu('clips', clip)}, tip('playAndWait')), {compile: null}),
                command('pause'),
                command('resume', {}, tip('resume')),
                command('stop', {}, tip('stop')),
                command('setSpeed', {VALUE: number(100)}, tip('setSpeed')),
                command('setFrame', {VALUE: number(1)}),
                reporter('clipValue', {PROP: menu('props', 'clip')}, null),
                boolean('isPlaying', {NAME: menu('clips', clip)}),
                hat('whenFinished', {NAME: menu('clipsAny', ANY), CLIP: {type: ArgumentType.CCW_HAT_PARAMETER}}, tip('whenFinished')),
                hat('whenEvent', {EVENT: menu('events', event), CUE: {type: ArgumentType.CCW_HAT_PARAMETER}}, tip('whenEvent')),
                '---' + tr('片段事件', 'Clip events') + '|fold-closed',
                Object.assign(command('waitEvent', {EVENT: menu('eventsWait', event)}, tip('waitEvent')), {compile: null}),

                `---${this.t('group.machine')}|fold-closed`,
                command('setParam', {NAME: menu('params', param), VALUE: number(0)}),
                command('trigger', {NAME: menu('triggers', trig)}, tip('trigger')),
                command('travel', {MODE: menu('travelModes', 'walk'), NAME: menu('states', state)}, tip('travel')),
                command('setVariant', {NAME: menu('variants', variant)}, tip('setVariant')),
                command('setLayerWeight', {NAME: menu('layers', layer), VALUE: number(100)}, tip('setLayerWeight')),
                reporter('paramValue', {NAME: menu('params', param)}, null),
                boolean('isInState', {NAME: menu('states', state)}),
                hat('whenEnter', {NAME: menu('statesHat', state), STATE: {type: ArgumentType.CCW_HAT_PARAMETER}}),
                hat('whenExit', {NAME: menu('statesHat', state), STATE: {type: ArgumentType.CCW_HAT_PARAMETER}}),
                `---${this.t('group.actions')}|fold-closed`,
                command('hurtCircle', {X: number(0), Y: number(0), RADIUS: number(12)}),
                command('attack', {
                    X: number(24), Y: number(0), RADIUS: number(16), DELAY: number(0), SECONDS: number(0.12)
                }, {...tip('attack'), layout: {summary: tr('攻击判定', 'Attack window'), rows: [{before: 'DELAY'}]}}),
                command('guard', {MODE: menu('defenses', 'guard'), DELAY: number(0), SECONDS: number(0.15)}),
                hat('whenCombat', {
                    EVENT: menu('results', 'hurt'), OTHER: {type: ArgumentType.CCW_HAT_PARAMETER},
                    X: {type: ArgumentType.CCW_HAT_PARAMETER}, Y: {type: ArgumentType.CCW_HAT_PARAMETER}
                }),
                reporter('combatValue', {PROP: menu('combatValues', 'attack')}, null),
                '---' + tr('节拍', 'Rhythm') + '|fold-closed',
                reporter('beatValue', {
                    SOUND: menu('sounds'), BPM: number(120), METER: number(4), OFFSET: number(0),
                    PROP: menu('beatValues', 'beat')
                }, 'number', {filter: [TargetType.SPRITE, TargetType.STAGE]})
            ],
            menus: Object.assign({
                // 能塞积木的：名字上线后不能改（存成影子积木 gandiAnimation_menu_<名>）
                clips: {acceptReporters: true, isTypeable: true, items: 'clipMenu'},
                params: {acceptReporters: true, isTypeable: true, items: 'paramMenu'},
                triggers: {acceptReporters: true, isTypeable: true, items: 'triggerMenu'},
                states: {acceptReporters: true, isTypeable: true, items: 'stateMenu'},
                variants: {acceptReporters: true, isTypeable: true, items: 'variantMenu'},
                layers: {acceptReporters: true, isTypeable: true, items: 'layerMenu'},
                eventsWait: {acceptReporters: true, isTypeable: true, items: 'eventMenu'},
                sounds: {acceptReporters: true, items: 'soundMenu'},
                // 帽子上的：存成字段
                clipsAny: {acceptReporters: false, items: 'clipAnyMenu'},
                events: {acceptReporters: false, items: 'eventMenu'},
                statesHat: {acceptReporters: false, items: 'stateMenu'}
            }, Object.keys(FIXED_MENUS).reduce((all, name) => {
                all[name] = this._fixedMenu(name);
                return all;
            }, {}))
        };
    }

    /** 积木栏的按钮。必须是类上的真方法（extension-manager 会把 callFunc 改写成按 func 派发）。 */
    OPEN_EDITOR () {
        this.runtime.emit(OPEN_EDITOR_EVENT);
    }

    // ------------------------------------------------------------------ 菜单（看正在编辑的角色）

    _editing () {
        const target = this.runtime.getEditingTarget && this.runtime.getEditingTarget();
        if (!target || !this.anim) return null;
        if (!target.isStage) return this.anim.describe(target);
        // 舞台发起的动画可选择场景中任一原件的片段。只合并下拉，不替用户指定作用对象。
        const clips = [];
        const variants = new Set();
        const machine = {states: [], params: [], layers: []};
        for (const actor of this.runtime.scenes?.editingPanelTargets?.() || this.runtime.targets) {
            if (actor.isStage || !actor.isOriginal) continue;
            const desc = this.anim.describe(actor);
            if (!desc) continue;
            for (const clip of desc.clips) clips.push(clip);
            for (const variant of desc.variants) variants.add(variant);
            for (const key of Object.keys(machine)) {
                for (const entry of desc.machine?.[key] || []) machine[key].push(entry);
            }
        }
        return {clips, variants: Array.from(variants), machine};
    }

    _orNone (items) {
        if (!items.length) return [{text: this.t('menu.none'), value: ''}];
        return Array.from(new Map(items.map(item => [item.value, item])).values());
    }

    clipMenu () {
        const d = this._editing();
        return this._orNone(d ? d.clips.map(c => ({text: c.name, value: c.name})) : []);
    }

    clipAnyMenu () {
        const d = this._editing();
        return [{text: this.t('menu.any'), value: ANY}].concat(d ? d.clips.map(c => ({text: c.name, value: c.name})) : []);
    }

    stateMenu () {
        const d = this._editing();
        return this._orNone(d && d.machine ? d.machine.states.map(s => ({text: s.name, value: s.name})) : []);
    }

    paramMenu () {
        const d = this._editing();
        return this._orNone(d && d.machine ? (d.machine.params || []).filter(p => p.type !== 'trigger')
            .map(p => ({text: p.name, value: p.name})) : []);
    }

    triggerMenu () {
        const d = this._editing();
        return this._orNone(d && d.machine ? (d.machine.params || []).filter(p => p.type === 'trigger')
            .map(p => ({text: p.name, value: p.name})) : []);
    }

    variantMenu () {
        const d = this._editing();
        return this._orNone(d ? d.variants.map(v => ({text: v, value: v})) : []);
    }

    layerMenu () {
        const d = this._editing();
        const layers = d && d.machine && Array.isArray(d.machine.layers) ? d.machine.layers : [];
        return this._orNone(layers.map(l => ({text: String(l.name), value: String(l.name)})));
    }

    eventMenu () {
        const d = this._editing();
        const seen = new Set();
        const items = [];
        for (const c of d ? d.clips : []) {
            for (const e of c.events) {
                if (seen.has(e.name)) continue;
                seen.add(e.name);
                items.push({text: e.name, value: e.name});
            }
        }
        return this._orNone(items);
    }

    // ------------------------------------------------------------------ 积木

    play (args, util) {
        this.anim.play(util.target, Cast.toString(args.NAME), keyOf('playModes', args.MODE) === 'restart');
    }

    playAndWait (args, util) {
        const frame = util.stackFrame;
        const name = Cast.toString(args.NAME);
        if (!frame.animWait) {
            const mark = this.anim.waitMark(util.target);
            if (!this.anim.play(util.target, name, false)) return;
            frame.animWait = mark;
            util.yield();
            return;
        }
        if (this.anim.finishedOnce(util.target, name, frame.animWait)) {
            frame.animWait = null;
            return;
        }
        util.yield();
    }

    stop (args, util) {
        this.anim.stop(util.target);
    }

    pause (args, util) {
        this.anim.pause(util.target);
    }

    resume (args, util) {
        this.anim.resume(util.target);
    }

    setSpeed (args, util) {
        this.anim.setSpeed(util.target, args.VALUE);
    }

    setFrame (args, util) {
        this.anim.setFrame(util.target, args.VALUE);
    }

    setParam (args, util) {
        this.anim.setParam(util.target, args.NAME, args.VALUE, false);
    }

    trigger (args, util) {
        this.anim.trigger(util.target, args.NAME);
    }

    travel (args, util) {
        this.anim.travel(util.target, args.NAME, keyOf('travelModes', args.MODE) !== 'jump');
    }

    setVariant (args, util) {
        this.anim.setVariant(util.target, args.NAME);
    }

    setLayerWeight (args, util) {
        this.anim.setLayerWeight(util.target, args.NAME, args.VALUE);
    }

    waitEvent (args, util) {
        const frame = util.stackFrame;
        const name = Cast.toString(args.EVENT);
        if (typeof frame.animEvent !== 'number') {
            frame.animEvent = this.anim.eventCount(util.target, name);
            util.yield();
            return;
        }
        if (this.anim.eventCount(util.target, name) > frame.animEvent || this.anim.isIdle(util.target)) {
            frame.animEvent = null;
            return;
        }
        util.yield();
    }

    clipValue (args, util) {
        const info = this.anim.info(util.target);
        switch (keyOf('props', args.PROP)) {
        case 'clip': return info.clip;
        case 'state': return info.state;
        case 'variant': return info.variant;
        case 'frame': return info.frame;
        case 'progress': return info.progress;
        default: return '';
        }
    }

    paramValue (args, util) {
        return this.anim.paramValue(util.target, args.NAME);
    }

    isPlaying (args, util) {
        const info = this.anim.info(util.target);
        return info.playing && info.clip === Cast.toString(args.NAME);
    }

    isInState (args, util) {
        return this.anim.inState(util.target, args.NAME);
    }

    // 帽子由 manager 在事情发生时对那一只角色发（startHats 带 hatParam），这里只认是不是说的这一个
    _event (util) {
        return util.thread && util.thread.hatParam && util.thread.hatParam.animation;
    }

    hurtCircle (args, util) {
        this.anim.combat.hurt(util.target, args);
    }

    attack (args, util) {
        this.anim.combat.attack(util.target, args);
    }

    guard (args, util) {
        this.anim.combat.guard(util.target, Object.assign({}, args, {MODE: keyOf('defenses', args.MODE)}));
    }

    whenCombat (args, util) {
        const params = util.thread && util.thread.hatParam;
        return !!params && !!params.combat && params.combat === keyOf('results', args.EVENT);
    }

    combatValue (args, util) {
        const prop = keyOf('combatValues', args.PROP);
        const event = util.thread?.hatParam;
        if (prop === 'targetId' && event?.combat && (!util.gandiOwner || util.target === util.gandiOwner)) return event.targetId ?? '';
        return this.anim.combat.value(util.target, prop);
    }

    soundMenu () {
        const t = this.runtime.getEditingTarget && this.runtime.getEditingTarget();
        const sounds = t && t.sprite && t.sprite.sounds;
        return this._orNone((sounds || []).map(s => ({text: s.name, value: s.name})));
    }

    beatValue (args, util) {
        const target = util.target;
        const audio = this.runtime.ext_scratch3_sound;
        if (!audio || !target.sprite.soundBank) return 0;
        const index = audio._getSoundIndex(args.SOUND, util);
        const sound = target.sprite.sounds[index];
        if (!sound) return 0;
        const player = audio._playersOf(target, sound.soundId).find(p => p.isPlaying);
        if (!player) return 0;
        const position = SoundTransport.position(player);
        const prop = keyOf('beatValues', args.PROP);
        if (prop === 'position') return position;
        const bpm = Math.min(9999, Math.max(1, Cast.toNumber(args.BPM)));
        const meter = Math.min(128, Math.max(1, Math.floor(Cast.toNumber(args.METER))));
        const beat = (position - Cast.toNumber(args.OFFSET)) * bpm / 60;
        if (beat < 0 || !Number.isFinite(beat)) return 0;
        const n = Math.floor(beat + 1e-9);
        if (prop === 'phase') return Math.max(0, beat - n) * 100;
        if (prop === 'bar') return Math.floor(n / meter) + 1;
        if (prop === 'inBar') return (n % meter) + 1;
        return n + 1;
    }

    // One event can launch several hats. Keep the result on the matching thread.
    _hatValue (util, key, value) {
        if (util.thread) util.thread.hatParam = {...util.thread.hatParam, [key]: value};
        return true;
    }

    whenFinished (args, util) {
        const ev = this._event(util);
        if (!ev || typeof ev.clip !== 'string') return false;
        const want = Cast.toString(args.NAME);
        return (want === ANY || want === ev.clip) && this._hatValue(util, 'CLIP', ev.clip);
    }

    whenEvent (args, util) {
        const ev = this._event(util);
        return Boolean(ev && typeof ev.event === 'string' && ev.event === Cast.toString(args.EVENT)) &&
            this._hatValue(util, 'CUE', ev.event);
    }

    whenEnter (args, util) {
        const ev = this._event(util);
        return Boolean(ev && ev.enter === Cast.toString(args.NAME)) &&
            this._hatValue(util, 'STATE', ev.enter);
    }

    whenExit (args, util) {
        const ev = this._event(util);
        return Boolean(ev && ev.exit === Cast.toString(args.NAME)) &&
            this._hatValue(util, 'STATE', ev.exit);
    }
}

module.exports = GandiAnimationBlocks;
