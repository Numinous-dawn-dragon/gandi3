import {variantFor, eventOutputs} from '@gandi-engine/fx-core/src/block-palette.js';
import {parseShaderLog, shaderFileMenu, shaderProblemText, shaderSource} from '@gandi-engine/fx-core/src/shader-check.js';
import {hasEditor, redrawAfterCommands} from '@gandi-engine/fx-core/src/host.js';
import {createBlockText} from '@gandi-engine/fx-core/src/l10n.js';
import {parseColor} from '@gandi-engine/fx-core/src/color.js';
import {appendSprites, explicitTarget, literalResource, markActorBlocks, resourceName, resourceValue, selectedTargets}
    from '@gandi-engine/fx-core/src/targets.js';
import {SCENE_STYLES, STYLE_KEYS, findStyle} from './styles.js';
import {LIGHT_PRESETS, findPreset} from './model.js';
import {LIGHT_RANGES, SCENE_RANGES, MATERIAL_RANGES, clampProp} from './runtime.js';
import {EXTENSION_ID} from './constants.js';
import {groupWeights} from './rig.js';
import {EN} from './l10n-en.js';

/**
 * 风格下拉里的「开始时的样子」：这个场景在编辑器里配好的那一套。
 * 积木把画面变成别的风格之后，要变回去就选它（马上变或者在几秒内变都行）。
 */
const ORIGINAL_STYLE = '_original_';

/**
 * 光照的积木。
 *
 * 规矩（和物理、粒子同一套）：
 * - **设置在装配和场景里配**，积木只管运行起来以后的事：开关、调一调、渐变、闪一下、读亮度。
 *   积木改的都是临时的，永远不写进作品：停止之后回到装配和场景里的设置。
 * - **灯按名字找**，一个下拉：「我的灯」（我身上全部；在舞台上是这个场景里的全部）→ 我身上每一盏的
 *   名字 → 场景里每一盏的名字。先找我身上的，找不到再找场景里的；重名的一起响应，读数读第一盏。
 * - **值都是选的**：颜色给色块，闪烁、预设、风格给下拉。属性下拉里只有数，单位和界面上一样
 *   （「多亮、多强」是百分比）。纯枚举的下拉定死，只有名字类的能塞积木。
 * - **写了时长的积木等到做完**（和原版「在 … 秒内滑行到」一样）：五块「在 N 秒内…」是等待型，
 *   停止、角色被删、被同一项的新设置顶掉时立刻放行。「闪一下」没写时长，不等。
 *
 * opcode、参数名、菜单键是存进作品的，上线后不能改。
 * 画面那一组叫 `…Screen`（`scene` 留给「场景」功能）。积木上的字可以再润色：这里的中文原文就是
 * 译文表的键（l10n-en.js）。
 */

const MINE = '_mine_';
const ALL = '_all_';

/* ---- 菜单：键 → 中文显示名。键是最终 API ---- */

const SWITCHES = [['on', '打开'], ['off', '关掉']];
const LIGHT_PROPS = [
    ['intensity', '强度'], ['radius', '范围'], ['falloff', '衰减'], ['halo', '光晕'], ['height', '高度'],
    ['direction', '方向'], ['angle', '张角'], ['softness', '柔边'], ['shadowSoftness', '影子柔和']
];
const LIGHT_VALUES = [...LIGHT_PROPS, ['color', '颜色'], ['x', 'x'], ['y', 'y'], ['shaderError', '着色器错误']];
const FLICKERS = [['none', '不闪'], ['fire', '火光'], ['breathe', '呼吸'], ['pulse', '脉冲']];
const SCREEN_SWITCHES = [['lighting', '光照'], ['sun', '日月光'], ['sunShadows', '日月光的影子'], ['film', '电影感']];
/** 积木里的开关键 → 场景数据里的键。 */
const SCREEN_SWITCH_KEYS = {lighting: 'on', sun: 'sun', sunShadows: 'sunShadows', film: 'film'};
const SCREEN_COLORS = [['ambient', '环境光'], ['sky', '天光'], ['sun', '日月光']];
const SCREEN_COLOR_KEYS = {ambient: 'ambientColor', sky: 'skyColor', sun: 'sunColor'};
const SCREEN_PROPS = [
    ['exposure', '曝光'], ['ambientIntensity', '环境光强度'], ['sunIntensity', '日月光强度'], ['sunDirection', '日月光方向'],
    ['sunElevation', '日月光高度'], ['bloom', '泛光'], ['mist', '雾气'], ['vignette', '暗角'], ['saturation', '饱和度'],
    ['contrast', '对比度'], ['warmth', '色温'], ['relief', '立体感'], ['skyIntensity', '天光强度'], ['sunShadowSoftness', '日月光影子柔和'],
    ['bevel', '自动浮雕宽度'], ['specular', '边缘高光']
];
const MY_PROPS = [
    ['emission', '自发光'], ['receive', '受光'], ['receiveLights', '受灯光'], ['relief', '立体感'], ['lift', '离地'], ['height', '高度'],
    ['bevel', '自动浮雕宽度'], ['specular', '边缘高光']
];
const SURFACES = [['auto', '自动'], ['flat', '平面受光'], ['normal', '只用法线贴图'], ['bevel', '自动浮雕']];
const SURFACE_PROPS = MY_PROPS.filter(([key]) => key !== 'lift' && key !== 'height');
const CASTS = [['auto', '自动'], ['wall', '墙体'], ['object', '物体'], ['none', '不挡']];
const COMPARE = [['above', '高于'], ['below', '低于']];

/**
 * 手打的、变量给的值也认：键本身、中文显示名、英文显示名都行，认不出回 null（那一块就不做事）。
 * @param {Array<Array<string>>} list 菜单 [[键, 中文名], …]
 * @returns {(value: *) => ?string} 认键
 */
const keyFinder = list => {
    const map = new Map();
    for (const [key, label] of list) {
        map.set(key, key);
        map.set(key.toLowerCase(), key);
        map.set(label, key);
        if (typeof EN[label] === 'string') {
            map.set(EN[label], key);
            map.set(EN[label].toLowerCase(), key);
        }
    }
    return value => {
        const text = String(value ?? '').trim();
        return map.get(text) ?? map.get(text.toLowerCase()) ?? null;
    };
};
const lightPropOf = keyFinder(LIGHT_PROPS);
const lightValueOf = keyFinder(LIGHT_VALUES);
const flickerOf = keyFinder(FLICKERS);
const screenSwitchOf = keyFinder(SCREEN_SWITCHES);
const screenColorOf = keyFinder(SCREEN_COLORS);
const screenPropOf = keyFinder(SCREEN_PROPS);
const myPropOf = keyFinder(MY_PROPS);
const surfaceOf = keyFinder(SURFACES);
const surfacePropOf = keyFinder(SURFACE_PROPS);
const castOfKey = keyFinder(CASTS);
const compareOf = keyFinder(COMPARE);
const isMine = keyFinder([[MINE, '我的灯']]);
const isAll = keyFinder([[ALL, '全部放的']]);

/** 开 / 关：下拉给的键，或者手打的 开 / 关 / 1 / 0 / true / false。认不出回 null。 */
const switchOf = value => {
    if (value === true || value === 1) {
        return true;
    }
    if (value === false || value === 0) {
        return false;
    }
    const text = String(value ?? '').trim().toLowerCase();
    if (['on', 'true', '1', '打开', '开', 'turn on'].includes(text)) {
        return true;
    }
    if (['off', 'false', '0', '关掉', '关', 'turn off'].includes(text)) {
        return false;
    }
    return null;
};

/** 一个数；不是数回 null（那一块就不做事）。 */
const numberOf = value => {
    if (value === '' || value === null || typeof value === 'undefined' || typeof value === 'boolean') {
        return null;
    }
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
};
const round2 = v => Math.round(v * 100) / 100;

/** 几条渐变一起等：有要等的就回一个 Promise，没有就马上往下走。 */
const waitAll = waits => {
    const list = waits.filter(Boolean);
    if (list.length === 0) {
        return;
    }
    return list.length === 1 ? list[0] : Promise.all(list).then(() => undefined);
};

const num = v => ({type: 'number', defaultValue: v});
const text = v => ({type: 'string', defaultValue: v});
const menu = (name, value) => ({type: 'string', menu: name, ...(typeof value === 'undefined' ? {} : {defaultValue: value})});
const color = v => ({type: 'color', defaultValue: v});

export function lightingBlocks (ext) {
    const t = createBlockText(ext.runtime, {en: EN});
    /** 马上做完的积木：标给编译器，脚本不用为它变成生成器。 */
    const cmd = (opcode, label, args = {}, extra = {}) =>
        ({opcode, blockType: 'command', text: t(label), arguments: args, compile: {sync: true}, ...extra});
    /** 等待型的积木（写了时长的）：回 Promise，不能标 sync。 */
    const wait = (opcode, label, args = {}, extra = {}) =>
        ({opcode, blockType: 'command', text: t(label), arguments: args, ...extra});
    const rep = (opcode, label, args = {}, extra = {}) =>
        ({opcode, blockType: 'reporter', text: t(label), arguments: args, disableMonitor: true, compile: {sync: true}, ...extra});
    const boo = (opcode, label, args = {}, extra = {}) =>
        ({opcode, blockType: 'Boolean', text: t(label), arguments: args, disableMonitor: true, compile: {sync: true, returns: 'boolean'}, ...extra});
    const items = list => list.map(([value, label]) => ({text: t(label), value}));
    const fold = (title, closed) => `---${t(title)}|${closed ? 'fold-closed' : 'fold'}`;
    const me = {filter: ['sprite']};
    const mine = () => menu('lights', MINE);

    const variant = variantFor(t);
    const info = {
        blockVariants: [
            [
                variant('setStyle', '立即切换', '画面 [VARIANT] 为 [STYLE]'),
                variant('fadeStyle', '渐变', '画面 [VARIANT] [SECONDS] 秒到 [STYLE]')
            ],
            [
                variant('setLight', '设为', '[NAME] 的 [PROP] [VARIANT] [VALUE]'),
                variant('changeLight', '增加', '[NAME] 的 [PROP] [VARIANT] [VALUE]'),
                variant('fadeLight', '渐变到', '在 [SECONDS] 秒内将 [NAME] 的 [PROP] [VARIANT] [VALUE]'),
                variant('setLightColor', '设置颜色', '[NAME] [VARIANT] [COLOR]')
            ],
            [
                variant('setScreenColor', '设置颜色', '[VARIANT] [PROP] 为 [COLOR]'),
                variant('fadeScreenColor', '渐变颜色', '[VARIANT] [SECONDS] 秒内 [PROP] 变为 [COLOR]')
            ],
            [
                variant('setScreen', '设为', '画面的 [PROP] [VARIANT] [VALUE]'),
                variant('changeScreen', '增加', '画面的 [PROP] [VARIANT] [VALUE]'),
                variant('fadeScreen', '渐变到', '在 [SECONDS] 秒内将画面的 [PROP] [VARIANT] [VALUE]')
            ],
            [
                variant('setMine', '设为', '我的 [PROP] [VARIANT] [VALUE]'),
                variant('changeMine', '增加', '我的 [PROP] [VARIANT] [VALUE]'),
                variant('fadeMine', '渐变到', '在 [SECONDS] 秒内将我的 [PROP] [VARIANT] [VALUE]')
            ]
        ],
        blocks: [
            ...(hasEditor() ? [{blockType: 'button', text: t('打开装配编辑器'), func: 'openRig'}] : []),

            fold('常用', false),
            cmd('setStyle', '把画面变成 [STYLE]', {STYLE: menu('styles', 'night')}),
            wait('fadeStyle', '在 [SECONDS] 秒内把画面变成 [STYLE]', {SECONDS: num(2), STYLE: menu('styles', 'night')}),
            cmd('switchLight', '让 [NAME] [ONOFF]', {NAME: mine(), ONOFF: menu('switches', 'on')}),
            cmd('setLight', '把 [NAME] 的 [PROP] 设为 [VALUE]', {NAME: mine(), PROP: menu('lightProps', 'intensity'), VALUE: num(200)}),
            cmd('changeLight', '把 [NAME] 的 [PROP] 增加 [VALUE]', {NAME: mine(), PROP: menu('lightProps', 'intensity'), VALUE: num(50)}),
            wait('fadeLight', '在 [SECONDS] 秒内把 [NAME] 的 [PROP] 变为 [VALUE]', {
                SECONDS: num(1), NAME: mine(), PROP: menu('lightProps', 'intensity'), VALUE: num(0)
            }),
            cmd('setLightColor', '把 [NAME] 的颜色设为 [COLOR]', {NAME: mine(), COLOR: color('#ff5a4d')}),
            cmd('flashLight', '让 [NAME] 闪一下', {NAME: mine()}),
            cmd('flashAt', '在 x [X] y [Y] 闪一下 [COLOR] 范围 [RADIUS]', {X: num(0), Y: num(0), COLOR: color('#ffd28a'), RADIUS: num(200)}),
            // 问的是「我」：舞台监视器上没有「我」，不给那个勾（和物理的「我的 …」一样）
            rep('brightness', '我这里的亮度', {}, {...me, compile: {sync: true, returns: 'number'}}),
            rep('lightValue', '[NAME] 的 [PROP]', {NAME: mine(), PROP: menu('lightValues', 'intensity')}),
            boo('isLightOn', '[NAME] 亮着？', {NAME: mine()}),

            fold('画面', true),
            cmd('flashScreen', '画面闪一下 [COLOR]', {COLOR: color('#dfe8ff')}),
            cmd('switchScreen', '让 [PROP] [ONOFF]', {PROP: menu('screenSwitches', 'lighting'), ONOFF: menu('switches', 'off')}),
            cmd('setScreenColor', '把 [PROP] 的颜色设为 [COLOR]', {PROP: menu('screenColors', 'ambient'), COLOR: color('#34416f')}),
            wait('fadeScreenColor', '在 [SECONDS] 秒内把 [PROP] 的颜色变为 [COLOR]', {
                SECONDS: num(2), PROP: menu('screenColors', 'ambient'), COLOR: color('#ffffff')
            }),
            cmd('setScreen', '把画面的 [PROP] 设为 [VALUE]', {PROP: menu('screenProps', 'exposure'), VALUE: num(100)}),
            cmd('changeScreen', '把画面的 [PROP] 增加 [VALUE]', {PROP: menu('screenProps', 'exposure'), VALUE: num(10)}),
            wait('fadeScreen', '在 [SECONDS] 秒内把画面的 [PROP] 变为 [VALUE]', {
                SECONDS: num(1), PROP: menu('screenProps', 'exposure'), VALUE: num(100)
            }),
            rep('screenValue', '画面的 [PROP]', {PROP: menu('screenProps', 'exposure')}, {compile: {sync: true, returns: 'number'}}),

            fold('灯与材质', true),
            cmd('setLightGroup', '把 [NAME] 的灯组设为 [GROUP]', {NAME: mine(), GROUP: text(t('灯组1'))}),
            cmd('setLightShader', '把 [NAME] 的着色器设为 [CODE]', {NAME: mine(), CODE: menu('shaderFiles', '')}),
            cmd('setLightParam', '把 [NAME] 的着色器参数 [INDEX] 设为 [VALUE]', {NAME: mine(), INDEX: num(0), VALUE: num(0)}),
            cmd('setLightFlicker', '把 [NAME] 的闪烁设为 [FLICKER]', {NAME: mine(), FLICKER: menu('flickers', 'fire')}),
            cmd('resetLight', '把 [NAME] 恢复原样', {NAME: mine()}),

            fold('放灯', true),
            cmd('placeLight', '在 x [X] y [Y] 放一盏 [PRESET] 叫 [NAME]', {
                X: num(0), Y: num(0), PRESET: menu('presets', 'torch'), NAME: text(t('灯1'))
            }),
            cmd('moveLight', '把灯 [NAME] 移到 x [X] y [Y]', {NAME: menu('sceneLights'), X: num(0), Y: num(0)}),
            cmd('removeLight', '删除灯 [NAME]', {NAME: menu('removable')}),

            fold('受光', true),
            cmd('setGroupReceive', '把我对灯组 [GROUP] 的接收设为 [VALUE] %', {GROUP: text(t('灯组1')), VALUE: num(100)}, me),
            cmd('setMine', '把我的 [PROP] 设为 [VALUE]', {PROP: menu('myProps', 'emission'), VALUE: num(150)}, me),
            cmd('changeMine', '把我的 [PROP] 增加 [VALUE]', {PROP: menu('myProps', 'emission'), VALUE: num(10)}, me),
            wait('fadeMine', '在 [SECONDS] 秒内把我的 [PROP] 变为 [VALUE]', {
                SECONDS: num(1), PROP: menu('myProps', 'emission'), VALUE: num(0)
            }, me),
            rep('myValue', '我的 [PROP]', {PROP: menu('myProps', 'emission')}, {...me, compile: {sync: true, returns: 'number'}}),
            cmd('setCast', '把我的挡光设为 [CAST]', {CAST: menu('casts', 'none')}, me),
            cmd('setSurface', '把 [TARGET] 的表面设为 [MODE] [EXPAND]', {
                TARGET: menu('surfaces', '_myself_'), MODE: menu('surfaceModes', 'flat')
            }, {layout: {summary: t('设置受光表面'), rows: [{before: 'KEY', repeat: true}]}, expandable: {
                slot: [{name: 'KEY', ...menu('surfaceProps', 'specular')}, {text: '='}, {name: 'VALUE', ...num(0)}],
                min: 0, start: 0, max: 6, between: ', '
            }}),
            {
                opcode: 'whenBrightness',
                blockType: 'hat',
                text: t('当我这里的亮度 [OP] [VALUE] [EXPAND]'),
                arguments: {OP: menu('compare', 'above'), VALUE: num(50)},
                // 条件从不成立变成成立的那一刻触发一次，每只角色、每个克隆体各算各的
                isEdgeActivated: true,
                shouldRestartExistingThreads: false,
                ...me,
                ...eventOutputs(['LIGHT'], t('拖出触发事件时的实际亮度。'))
            }
        ],
        menus: {
            // 名字类的能塞积木（名字可能是拼出来的）；这几个菜单名跟着存进作品，不能改
            styles: {acceptReporters: true, items: 'styleMenu'},
            lights: {acceptReporters: true, isTypeable: true, items: 'lightMenu'},
            shaderFiles: {acceptReporters: true, isTypeable: true, items: 'shaderFileMenu'},
            sceneLights: {acceptReporters: true, items: 'sceneLightMenu'},
            removable: {acceptReporters: true, items: 'removableMenu'},
            presets: {acceptReporters: true, items: LIGHT_PRESETS.map(p => ({text: t(p.label), value: p.id}))},
            // 纯枚举定死
            switches: {items: items(SWITCHES)},
            lightProps: {items: items(LIGHT_PROPS)},
            lightValues: {items: items(LIGHT_VALUES)},
            flickers: {items: items(FLICKERS)},
            screenSwitches: {items: items(SCREEN_SWITCHES)},
            screenColors: {items: items(SCREEN_COLORS)},
            screenProps: {items: items(SCREEN_PROPS)},
            myProps: {items: items(MY_PROPS)},
            surfaces: {acceptReporters: true, isTypeable: true, items: 'surfaceMenu'},
            surfaceModes: {items: items(SURFACES)},
            surfaceProps: {acceptReporters: true, items: items(SURFACE_PROPS)},
            casts: {items: items(CASTS)},
            compare: {items: items(COMPARE)}
        }
    };
    markActorBlocks(info.blocks, block => block.arguments.NAME?.menu === 'lights');
    redrawAfterCommands(ext, info.blocks);
    return info;
}

/**
 * 积木的实现，挂在扩展实例上。`this.lighting` 是 LightingRuntime，`this.lightRig` /
 * `this.materialRig` 是物体 → 运行时的同步，`this.t` 是积木文字的翻译。
 */
export const lightingMethods = {
    openRig () {
        // 翻到光照那一页；老宿主没有这个口子就只打开装配编辑器
        if (globalThis.__gandi3OpenRigPage) {
            globalThis.__gandi3OpenRigPage(EXTENSION_ID);
        } else {
            globalThis.__gandi3OpenBeside?.('rig', 'blocks');
        }
    },

    /* ---------------------------------------------------------------- 找灯 */

    /**
     * 按名字找灯：先我身上的，再到我所在的场景里找，最后按角色查找身上所有灯。
     * 显式对象选择不与灯名混用，也不在找不到对象时改动其他灯。
     * @param {object} util 积木的 util（要它的 target）
     * @param {*} name NAME 参数
     * @returns {{stage: object, rig: Array<{target: object, item: object}>, scene: Array<object>}}
     */
    _find (util, name) {
        const target = util.target;
        const stage = this.lighting.stageFor(target);
        const key = String(resourceName(name) ?? '').trim();
        const rig = [];
        if (!key) return {stage, rig, scene: []};
        if (!explicitTarget(this.runtime, name)) {
            const all = !literalResource(name) && isMine(key);
            if (target && !target.isStage) {
                for (const item of this.lightRig.items(target)) {
                    if (all || item.name === key || item.id === key) rig.push({target, item});
                }
            }
            if (all) return {stage, rig, scene: target?.isStage ? this.lighting.sceneLamps(stage) : []};
            if (rig.length || util.gandiOwner) return {stage, rig, scene: []};
            const scene = this.lighting.lampsNamed(stage, key);
            if (scene.length || literalResource(name)) return {stage, rig, scene};
        }
        // 已展开作用对象时，灯名只筛选该角色身上的挂灯，不改场景灯或另一组角色。
        if (util.gandiOwner) return {stage, rig, scene: []};
        for (const owner of selectedTargets(this.runtime, name, target)) {
            for (const item of this.lightRig.items(owner)) rig.push({target: owner, item});
        }
        return {stage, rig, scene: []};
    },

    /** 给对上的每一盏灯写一个值：`valueOf(现在的数据)` 回要写的补丁，回 null 就跳过这一盏。 */
    _write (found, valueOf) {
        for (const {target, item: it} of found.rig) {
            const patch = valueOf(it);
            if (!patch) {
                continue;
            }
            for (const key of Object.keys(patch)) {
                this.lighting.cancelRigTween(target, it.id, key);
            }
            this.lightRig.override(target, patch, it.id);
        }
        // 场景里重名的共用一份改动：按名字各写一次
        const done = new Set();
        for (const lamp of found.scene) {
            if (done.has(lamp.name)) {
                continue;
            }
            done.add(lamp.name);
            const patch = valueOf(lamp.data);
            if (patch) {
                this.lighting.patchLamp(found.stage, lamp.name, patch);
            }
        }
    },

    /* ---------------------------------------------------------------- 灯 */

    switchLight (args, util) {
        const on = switchOf(args.ONOFF);
        if (on === null) {
            return;
        }
        this._write(this._find(util, args.NAME), () => ({on}));
    },
    setLight (args, util) {
        const key = lightPropOf(args.PROP);
        const value = numberOf(args.VALUE);
        if (!key || value === null) {
            return;
        }
        this._write(this._find(util, args.NAME), () => ({[key]: clampProp(LIGHT_RANGES, key, value)}));
    },
    changeLight (args, util) {
        const key = lightPropOf(args.PROP);
        const by = numberOf(args.VALUE);
        if (!key || by === null) {
            return;
        }
        this._write(this._find(util, args.NAME), d => ({[key]: clampProp(LIGHT_RANGES, key, (numberOf(d[key]) ?? 0) + by)}));
    },
    fadeLight (args, util) {
        const key = lightPropOf(args.PROP);
        const to = numberOf(args.VALUE);
        const seconds = numberOf(args.SECONDS) ?? 0;
        if (!key || to === null) {
            return;
        }
        const value = clampProp(LIGHT_RANGES, key, to);
        const found = this._find(util, args.NAME);
        const waits = [];
        for (const {target, item} of found.rig) {
            waits.push(this.lighting.fadeRigLight(target, item, key, value, seconds));
        }
        for (const name of new Set(found.scene.map(l => l.name))) {
            waits.push(this.lighting.fadeLamp(found.stage, name, key, value, seconds));
        }
        return waitAll(waits);
    },
    setLightGroup (args, util) {
        if (args.GROUP == null || args.NAME == null) return;
        this._write(this._find(util, args.NAME), () => ({lightGroup: String(args.GROUP).trim()}));
    },
    setLightColor (args, util) {
        const hex = parseColor(args.COLOR);
        if (!hex) {
            return;
        }
        this._write(this._find(util, args.NAME), () => ({color: hex}));
    },
    /** 灯的着色器：写一个 vec3 light(Light l)。编不过的灯照旧亮，原因用「灯的 [着色器错误]」读。 */
    setLightShader (args, util) {
        const found = this._find(util, args.NAME);
        let source;
        try {
            source = shaderSource(this.runtime, args.CODE);
        } catch (error) {
            this._write(found, () => ({shaderLint: error.message}));
            return;
        }
        const code = this.lighting.checkLightShader(source.code);
        const shaderLint = this.lighting.shaderProblem;
        this._write(found, () => code === null ? {shaderLint} :
            {shader: code, shaderFile: source.file, shaderLint: ''});
    },
    setLightParam (args, util) {
        const index = Math.max(0, Math.min(3, Math.floor(Number(args.INDEX) || 0))),
            value = Number(args.VALUE);
        if (!Number.isFinite(index) || !Number.isFinite(value)) return;
        this._write(this._find(util, args.NAME), lamp => {
            const params = [...(lamp.shaderParams || [0, 0, 0, 0])];
            params[index] = value;
            return {shaderParams: params};
        });
    },
    setLightFlicker (args, util) {
        const flicker = flickerOf(args.FLICKER);
        if (!flicker) {
            return;
        }
        this._write(this._find(util, args.NAME), () => ({flicker}));
    },
    flashLight (args, util) {
        const found = this._find(util, args.NAME);
        for (const {target, item} of found.rig) {
            this.lighting.flashRigLight(target, item.id);
        }
        for (const name of new Set(found.scene.map(l => l.name))) {
            this.lighting.flashLamp(found.stage, name);
        }
    },
    lightValue (args, util) {
        const key = lightValueOf(args.PROP);
        if (!key) {
            return '';
        }
        const found = this._find(util, args.NAME);
        if (key === 'shaderError') {
            const lamp = found.rig[0]?.item || found.scene[0]?.data;
            if (!lamp) return '';
            const code = this.lighting.lightShaderOf(lamp);
            const problem = lamp.shaderLint || this.lighting.shaderFileProblem(lamp);
            if (problem || !code) return problem || '';
            const log = this.lighting.pipeline?.shaderError?.(code);
            return log ? shaderProblemText(parseShaderLog(log)) || String(log).slice(0, 300) : '';
        }
        let value;
        if (found.rig.length) {
            const {target, item: it} = found.rig[0];
            if (key === 'x' || key === 'y') {
                // 挂在角色上的灯：这一刻在舞台上的位置（挂点算出来的）
                const at = this.lighting.rigLightPosition(target, it.id);
                value = at ? at[key] : '';
            } else {
                // 方向读设的那个数：身上的是相对我面朝的方向
                value = it[key];
            }
        } else if (found.scene.length) {
            value = found.scene[0].data[key];
        } else {
            return '';
        }
        return typeof value === 'number' ? round2(value) : (value ?? '');
    },
    isLightOn (args, util) {
        const found = this._find(util, args.NAME);
        return found.rig.some(({item, target}) => item.on !== false && (target.visible !== false || item.whenHidden === 'keep')) ||
            found.scene.some(lamp => lamp.data.on !== false);
    },
    resetLight (args, util) {
        const found = this._find(util, args.NAME);
        for (const {target, item} of found.rig) {
            this.lighting.clearRigLight(target, item.id);
            this.lightRig.clearOverride(target, item.id);
        }
        for (const name of new Set(found.scene.map(l => l.name))) {
            this.lighting.resetLamp(found.stage, name);
        }
    },

    /* ---------------------------------------------------------------- 放灯 */

    placeLight (args, util) {
        const preset = findPreset(args.PRESET);
        const x = numberOf(args.X);
        const y = numberOf(args.Y);
        if (!preset || x === null || y === null) {
            return;
        }
        const name = String(args.NAME ?? '').trim() || this.t('灯1');
        this.lighting.placeLamp(this.lighting.stageFor(util.target), name, x, y, preset);
    },
    moveLight (args, util) {
        const x = numberOf(args.X);
        const y = numberOf(args.Y);
        const name = String(args.NAME ?? '').trim();
        if (x === null || y === null || !name) {
            return;
        }
        const stage = this.lighting.stageFor(util.target);
        // 只管场景里的灯：挂在角色身上的跟着挂点走
        if (this.lighting.lampsNamed(stage, name).length) {
            this.lighting.patchLamp(stage, name, {x, y});
        }
    },
    removeLight (args, util) {
        const stage = this.lighting.stageFor(util.target);
        const name = String(args.NAME ?? '').trim();
        if (isAll(name)) {
            this.lighting.removePlaced(stage);
        } else if (name) {
            this.lighting.removeLamp(stage, name);
        }
    },

    /* ---------------------------------------------------------------- 画面 */

    _styleFor (stage, value) {
        const text = String(value ?? '').trim();
        if (text === ORIGINAL_STYLE || text === '开始时的样子' || text === this.t('开始时的样子')) {
            // 存档里那一套（没存的键就是默认值，sceneData 已经合并过）：风格管的键逐个取回来
            const saved = this.lighting.sceneData(stage);
            const patch = {};
            for (const key of STYLE_KEYS) {
                patch[key] = saved[key];
            }
            return {id: saved.style, patch};
        }
        return findStyle(value, this.lighting.sceneData(stage).styles) ||
            // 英文界面下拉里显示的名字手打进来
            SCENE_STYLES.find(s => this.t(s.label) === String(value ?? '').trim()) || null;
    },
    setStyle (args, util) {
        const stage = this.lighting.stageFor(util.target);
        const style = this._styleFor(stage, args.STYLE);
        if (style) {
            this.lighting.applyStyle(stage, style, 0);
        }
    },
    fadeStyle (args, util) {
        const stage = this.lighting.stageFor(util.target);
        const style = this._styleFor(stage, args.STYLE);
        if (!style) {
            return;
        }
        return this.lighting.applyStyle(stage, style, numberOf(args.SECONDS) ?? 0) || undefined;
    },
    switchScreen (args, util) {
        const what = screenSwitchOf(args.PROP);
        const on = switchOf(args.ONOFF);
        if (!what || on === null) {
            return;
        }
        this.lighting.setScene(this.lighting.stageFor(util.target), {[SCREEN_SWITCH_KEYS[what]]: on});
    },
    setScreenColor (args, util) {
        const what = screenColorOf(args.PROP);
        const hex = parseColor(args.COLOR);
        if (!what || !hex) {
            return;
        }
        this.lighting.setScene(this.lighting.stageFor(util.target), {[SCREEN_COLOR_KEYS[what]]: hex});
    },
    fadeScreenColor (args, util) {
        const what = screenColorOf(args.PROP);
        const hex = parseColor(args.COLOR);
        if (!what || !hex) {
            return;
        }
        return this.lighting.fadeScene(this.lighting.stageFor(util.target), SCREEN_COLOR_KEYS[what], hex,
            numberOf(args.SECONDS) ?? 0, {wait: true}) || undefined;
    },
    setScreen (args, util) {
        const key = screenPropOf(args.PROP);
        const value = numberOf(args.VALUE);
        if (!key || value === null) {
            return;
        }
        this.lighting.setScene(this.lighting.stageFor(util.target), {[key]: clampProp(SCENE_RANGES, key, value)});
    },
    changeScreen (args, util) {
        const key = screenPropOf(args.PROP);
        const by = numberOf(args.VALUE);
        if (!key || by === null) {
            return;
        }
        const stage = this.lighting.stageFor(util.target);
        const now = numberOf(this.lighting.scene(stage)[key]) ?? 0;
        this.lighting.setScene(stage, {[key]: clampProp(SCENE_RANGES, key, now + by)});
    },
    fadeScreen (args, util) {
        const key = screenPropOf(args.PROP);
        const to = numberOf(args.VALUE);
        if (!key || to === null) {
            return;
        }
        return this.lighting.fadeScene(this.lighting.stageFor(util.target), key, clampProp(SCENE_RANGES, key, to),
            numberOf(args.SECONDS) ?? 0, {wait: true}) || undefined;
    },
    screenValue (args, util) {
        const key = screenPropOf(args.PROP);
        if (!key) {
            return '';
        }
        const value = this.lighting.scene(this.lighting.stageFor(util.target))[key];
        return typeof value === 'number' ? round2(value) : (numberOf(value) ?? '');
    },
    flashScreen (args, util) {
        const hex = parseColor(args.COLOR);
        if (hex) {
            this.lighting.flashScene(this.lighting.stageFor(util.target), hex);
        }
    },
    flashAt (args, util) {
        const x = numberOf(args.X);
        const y = numberOf(args.Y);
        const radius = numberOf(args.RADIUS);
        const hex = parseColor(args.COLOR);
        if (x === null || y === null || radius === null || !hex) {
            return;
        }
        this.lighting.flashAt(this.lighting.stageFor(util.target), x, y, hex, clampProp(LIGHT_RANGES, 'radius', radius));
    },

    /* ---------------------------------------------------------------- 我 */

    setGroupReceive (args, util) {
        const name = String(args.GROUP ?? '').trim();
        const value = numberOf(args.VALUE);
        if (!name || value === null || util.target.isStage) return;
        const groups = groupWeights(this.materialRig.dataFor(util.target).lightGroups);
        if (value > 0) groups.set(name, Math.min(100, value));
        else groups.delete(name);
        this.materialRig.override(util.target, {lightGroups: [...groups]});
    },
    surfaceMenu () {
        const list = [{text: this.t('自己'), value: '_myself_'}];
        const target = this.runtime.getEditingTarget?.();
        const map = target && this.runtime.tilemaps?.mapOf?.(target);
        for (const layer of map?.layers || []) list.push({text: layer.name, value: resourceValue(this.runtime, layer.id)});
        return appendSprites(this.runtime, list, this.t('角色'));
    },
    setSurface (args, util) {
        const target = util.target;
        const surface = surfaceOf(args.MODE);
        if (!surface || args.TARGET == null || args.TARGET === '') return;
        const patch = {surface};
        for (let i = 1; i <= 6; i++) {
            const key = surfacePropOf(args['KEY' + i]);
            const value = numberOf(args['VALUE' + i]);
            if (key && value !== null) patch[key] = clampProp(MATERIAL_RANGES, key, value);
        }
        const apply = owner => {
            for (const key of Object.keys(patch)) this.lighting.cancelMaterialTween(owner, key);
            this.materialRig.override(owner, patch);
        };
        if (args.TARGET === '_myself_' || args.TARGET === '自己') {
            if (!target.isStage) apply(target);
            return;
        }
        const layer = !target.isStage && !explicitTarget(this.runtime, args.TARGET) &&
            this.runtime.tilemaps?.mapOf?.(target)?.getLayer(String(resourceName(args.TARGET)));
        if (!layer) {
            if (literalResource(args.TARGET)) return;
            for (const owner of selectedTargets(this.runtime, args.TARGET, target)) apply(owner);
            return;
        }
        const existing = this.materialRig.dataFor(target).layerSurfaces;
        const surfaces = new Map(Array.isArray(existing) ? existing : []);
        if (surface === 'auto' && Object.keys(patch).length === 1) surfaces.delete(layer.id);
        else surfaces.set(layer.id, {...surfaces.get(layer.id), ...patch});
        this.materialRig.override(target, {layerSurfaces: [...surfaces]});
    },
    setMine (args, util) {
        const key = myPropOf(args.PROP);
        const value = numberOf(args.VALUE);
        if (!key || value === null || util.target.isStage) {
            return;
        }
        this.lighting.cancelMaterialTween(util.target, key);
        this.materialRig.override(util.target, {[key]: clampProp(MATERIAL_RANGES, key, value)});
    },
    changeMine (args, util) {
        const key = myPropOf(args.PROP);
        const by = numberOf(args.VALUE);
        if (!key || by === null || util.target.isStage) {
            return;
        }
        const now = numberOf(this.materialRig.dataFor(util.target)[key]) ?? 0;
        this.lighting.cancelMaterialTween(util.target, key);
        this.materialRig.override(util.target, {[key]: clampProp(MATERIAL_RANGES, key, now + by)});
    },
    fadeMine (args, util) {
        const key = myPropOf(args.PROP);
        const to = numberOf(args.VALUE);
        if (!key || to === null || util.target.isStage) {
            return;
        }
        const now = numberOf(this.materialRig.dataFor(util.target)[key]) ?? 0;
        return this.lighting.fadeMaterial(util.target, key, now, clampProp(MATERIAL_RANGES, key, to), numberOf(args.SECONDS) ?? 0) || undefined;
    },
    myValue (args, util) {
        const key = myPropOf(args.PROP);
        if (!key || util.target.isStage) {
            return '';
        }
        return round2(numberOf(this.materialRig.dataFor(util.target)[key]) ?? 0);
    },
    setCast (args, util) {
        const cast = castOfKey(args.CAST);
        if (cast && !util.target.isStage) {
            this.materialRig.override(util.target, {cast});
        }
    },
    brightness (args, util) {
        return this.lighting.brightnessOf(util.target);
    },
    whenBrightness (args, util) {
        const op = compareOf(args.OP);
        const value = numberOf(args.VALUE);
        if (!op || value === null) {
            return false;
        }
        const now = this.lighting.brightnessOf(util.target);
        const matches = op === 'below' ? now < value : now > value;
        // 阈值帽子由 VM 做边沿检测。把这次采样留在线程上，后续帧的亮度变化不会覆盖它。
        if (matches && util.thread) util.thread.hatParam = {LIGHT: now};
        return matches;
    },

    /* ---------------------------------------------------------------- 下拉 */

    styleMenu () {
        const stage = this.runtime.getEditingStage?.() ?? this.runtime.getTargetForStage?.();
        const own = this.lighting.sceneData(stage).styles;
        // 值存的是 id：内置的是键，自己存的是存的时候发的那个 id（改了名字积木不会断）
        const list = SCENE_STYLES.map(s => ({text: this.t(s.label), value: s.id}));
        for (const s of Array.isArray(own) ? own : []) {
            if (s && typeof s === 'object' && (s.id || s.name)) {
                list.push({text: String(s.name ?? s.id), value: String(s.id ?? s.name)});
            }
        }
        list.push({text: this.t('开始时的样子'), value: ORIGINAL_STYLE});
        return list;
    },
    /** 场景里灯的名字：编辑器摆的、积木此刻放着的、作品里「放一盏 … 叫 …」写过的。 */
    _sceneLightNames () {
        const rt = this.runtime;
        const stage = rt.getEditingStage?.() ?? rt.getTargetForStage?.();
        const names = new Set();
        for (const lamp of this.lighting.sceneLamps(stage)) {
            if (lamp.name) {
                names.add(lamp.name);
            }
        }
        const opcode = `${EXTENSION_ID}_placeLight`;
        // 只看正在编辑的这个场景里的角色（它可能休眠着，不在 runtime.targets 里）
        let targets = null;
        try {
            targets = rt.scenes?.editingPanelTargets?.() ?? null;
        } catch {
            targets = null;
        }
        for (const target of targets || rt.targets || []) {
            const blocks = target && target.isOriginal !== false && target.blocks && target.blocks._blocks;
            if (!blocks) {
                continue;
            }
            for (const id in blocks) {
                const block = blocks[id];
                if (block.opcode !== opcode) {
                    continue;
                }
                const input = block.inputs && block.inputs.NAME;
                const shadow = input && blocks[input.shadow];
                const value = shadow && shadow.fields && shadow.fields.TEXT && shadow.fields.TEXT.value;
                if (typeof value === 'string' && value.trim()) {
                    names.add(value.trim());
                }
            }
        }
        return [...names];
    },
    shaderFileMenu () {
        return shaderFileMenu(this.runtime);
    },
    lightMenu () {
        const target = this.runtime.getEditingTarget?.();
        // 「我的灯」在舞台上也列着：那里它指这个场景里的全部
        const list = [{text: this.t('我的灯'), value: MINE}];
        const seen = new Set();
        if (target && !target.isStage) {
            for (const it of this.lightRig.items(target)) {
                const name = String(it.name || it.id);
                if (!seen.has(name)) {
                    seen.add(name);
                    list.push({text: name, value: resourceValue(this.runtime, name)});
                }
            }
        }
        for (const name of this._sceneLightNames()) {
            if (!seen.has(name)) {
                seen.add(name);
                list.push({text: name, value: resourceValue(this.runtime, name)});
            }
        }
        return appendSprites(this.runtime, list, this.t('角色'), owner => this.lightRig.items(owner).length > 0);
    },
    sceneLightMenu () {
        const names = this._sceneLightNames();
        return names.length ? names.map(name => ({text: name, value: name})) : [{text: this.t('灯1'), value: this.t('灯1')}];
    },
    removableMenu () {
        const names = this._sceneLightNames();
        return [
            ...(names.length ? names : [this.t('灯1')]).map(name => ({text: name, value: name})),
            {text: this.t('全部放的'), value: ALL}
        ];
    }
};
