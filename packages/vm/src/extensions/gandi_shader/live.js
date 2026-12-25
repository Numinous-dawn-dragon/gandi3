const Cast = require('../../util/cast');
const Variable = require('../../engine/variable');
const {lookupBlockInfo} = require('../../compiler/extension-compile');
const BlockUtility = require('../../engine/block-utility');

const scalar = v => v && v.type === '' && !Variable.isSceneGhost(v);
const inputsOf = (rt, owner) => {
    if (!owner) return [];
    const names = new Set();
    const stage = rt.getStageForTarget(owner);
    for (const target of owner === stage ? [stage] : [owner, stage]) {
        for (const v of Object.values(target?.variables || {})) if (scalar(v)) names.add(v.name);
    }
    return Array.from(names, name => ({text: name, value: name}));
};

// 逗号分隔的值也能接进已有的“设为”、渐变、字符串和变量读数。
const vector = args => {
    const values = [args.X, args.Y];
    if (typeof args.V1 !== 'undefined') values.push(args.V1);
    if (typeof args.V2 !== 'undefined') values.push(args.V2);
    return values.map(Cast.toNumber).join(',');
};

const missing = message => {
    const error = new Error(message);
    error.sourceRemoved = true;
    throw error;
};
const variable = (id, name) => target => {
    const v = target.lookupVariableById(id);
    if (!scalar(v)) missing('跟随的变量已删除或不在当前场景：' + name);
    return v.value;
};

const modes = {
    time: (rt, m) => m.time,
    delta: (rt, m) => m.delta,
    mouseX: rt => rt.ioDevices.mouse.getScratchX(),
    mouseY: rt => rt.ioDevices.mouse.getScratchY(),
    mouseXY: rt => [rt.ioDevices.mouse.getScratchX(), rt.ioDevices.mouse.getScratchY()],
    x: (rt, m) => actorOf(m).x,
    y: (rt, m) => actorOf(m).y,
    xy: (rt, m) => [actorOf(m).x, actorOf(m).y],
    size: (rt, m) => actorOf(m).size,
    direction: (rt, m) => actorOf(m).direction,
    visible: (rt, m) => actorOf(m).visible
};
const actorOf = m => {
    const actor = m.actor || m.owner;
    if (actor.isStage) throw Error('此效果没有对应的角色，请拖入角色读数或变量');
    return actor;
};

// 只重放无副作用的读数。捕获运算和常量，不长期持有发起线程、积木树或每帧拼接代码。
const readers = new Set([
    'control_isclone', 'control_target_id', 'motion_distancebetween',
    'looks_layer', 'looks_visible', 'looks_stretch', 'looks_effectvalue',
    'sensing_touchingobject', 'sensing_of', 'sound_effectvalue', 'sound_duration', 'sound_isplaying', 'sound_tagvolume',
    'motion_xposition', 'motion_yposition', 'motion_direction', 'motion_directionbetween',
    'looks_size', 'looks_costumenumbername', 'looks_backdropnumbername',
    'sensing_timer', 'sensing_deltatime', 'sensing_persecond', 'sensing_framerate',
    'sensing_stagewidth', 'sensing_stageheight', 'sensing_mousex', 'sensing_mousey',
    'sensing_mousedown', 'sensing_mousebutton', 'sensing_keypressed', 'sensing_distanceto',
    'sensing_current', 'sensing_dayssince2000', 'sensing_loudness', 'sensing_loud',
    'sensing_answer', 'sound_volume'
]);
// 这些读数没有线程事件、等待或写回，按目标所在场景求值。其它扩展可以声明同步纯读数。
const engineReaders = new Set([
    'gandiShader_actorValue', 'gandiScene_worldTime', 'gandiPhysics_isTouching', 'gandiPhysics_isOnGround',
    'gandiScene_currentScene', 'gandiScene_isCurrent', 'gandiScene_getParam', 'gandiScene_hasParam',
    'gandiScene_sceneExists', 'gandiScene_previousScene', 'gandiScene_entryScene',
    'gandiInput_actionIs', 'gandiInput_deviceIs', 'gandiInput_groupEnabled',
    'gandiTilemap_layerValue', 'gandiTilemap_cellAt', 'gandiTilemap_cellPoint', 'gandiTilemap_tileAt',
    'gandiTilemap_cellUnder', 'gandiTilemap_isTagAt', 'gandiTilemap_isTagAtCell', 'gandiTilemap_tileValueAt',
    'gandiTilemap_myMarkerValue', 'gandiTilemap_isInRegion', 'gandiTilemap_isSeen',
    'gandiLighting_screenValue', 'gandiLighting_myValue', 'gandiLighting_isLightOn',
    'gandiUI_get', 'gandiUI_readParam', 'gandiUI_pressed', 'gandiUI_easing', 'gandiUI_layerValue',
    'gandiUI_exists', 'gandiUI_focused', 'gandiUI_child', 'gandiUI_dataNode', 'gandiUI_myNode', 'gandiUI_myBadge',
    'gandiAnimation_clipValue', 'gandiAnimation_isPlaying', 'gandiAnimation_paramValue', 'gandiAnimation_isInState',
    'gandiAnimation_beatValue', 'gandiInput_moveInput', 'gandiInput_vector', 'gandiInput_axis',
    'gandiInput_value', 'gandiInput_heldTime', 'gandiPhysics_myValue', 'gandiPhysics_charValue',
    'gandiPhysics_elevationValue', 'gandiPhysics_immersion', 'gandiPhysics_waterLevel'
]);
// 同一读数的其它模式可能读取事件参数或触发着色器诊断。只接受已知的固定菜单项。
const safeFields = new Map([
    ['gandiAnimation_combatValue', new Set(['attack', 'guard', 'invincible', 'count', 'remaining'])],
    ['gandiLighting_lightValue', new Set([
        'intensity', 'radius', 'falloff', 'halo', 'height', 'direction', 'angle', 'softness',
        'shadowSoftness', 'color', 'x', 'y'
    ])]
]);
const constants = new Set(['text', 'colour_picker', 'math_number', 'math_integer', 'math_whole_number',
    'math_positive_number', 'math_angle', 'sensing_keyoptions', 'sensing_distancetomenu', 'sensing_touchingobjectmenu', 'sensing_of_object_menu']);

const expression = (rt, blocks, root) => {
    let nodes = 0;
    const visit = (block, depth) => {
        if (!block || ++nodes > 128 || depth > 32) throw Error('跟随算式不完整或过长，请拆分到变量');
        const {opcode, fields, inputs} = block;
        if (opcode === 'data_variable') {
            const field = fields.VARIABLE;
            if (!field?.id) throw Error('请重新选择跟随的变量');
            return variable(field.id, field.value);
        }
        if (constants.has(opcode) || (block.shadow && !Object.keys(inputs).length)) {
            const value = Object.values(fields)[0]?.value ?? '';
            return () => value;
        }
        const arithmetic = opcode.startsWith('operator_') && opcode !== 'operator_random';
        let primitive = opcode === 'gandiShader_vector' ? vector :
            (arithmetic || readers.has(opcode)) && rt._corePrimitives?.[opcode];
        if (!primitive) {
            const allowed = safeFields.get(opcode);
            const known = allowed ? !inputs.PROP && allowed.has(fields.PROP?.value) : engineReaders.has(opcode);
            const syncReader = () => {
                const info = lookupBlockInfo(rt, opcode)?.info;
                const spec = info?.compileSpec;
                if (spec?.sync && /^(?:boolean|reporter)$/i.test(info.blockType) &&
                    (known || (!allowed && spec.pure))) return rt.getOpcodeFunction(opcode);
            };
            let fn = syncReader();
            if (fn) {
                primitive = (args, context) => {
                    if (rt.getOpcodeFunction(opcode) !== fn) fn = syncReader();
                    if (!fn) missing('跟随的读数已更新，请重新绑定：' + opcode);
                    return fn(args, context);
                };
            }
        }
        if (typeof primitive !== 'function') throw Error('不能持续跟随积木 ' + opcode + '，请先将结果存入变量');
        const args = Object.create(null);
        args.mutation = block.mutation;
        for (const [key, field] of Object.entries(fields)) args[key] = field.value;
        const parts = [];
        for (const [key, input] of Object.entries(inputs)) {
            const child = input.block || input.shadow;
            if (!child) args[key] = 0;
            else parts.push([key, visit(blocks.getBlock(child), depth + 1)]);
        }
        return (actor, context) => {
            for (const [key, read] of parts) args[key] = read(actor, context);
            return primitive(args, context);
        };
    };
    return visit(root, 0);
};

// 用原脚本的 INPUT 结构区分变量读数和名字。变量即便当前值恰好等于另一变量名，也绝不把值当名字。
const bindingOf = (rt, util, args) => {
    const mode = args.MODE || 'auto';
    if (mode !== 'auto') {
        if (!Object.prototype.hasOwnProperty.call(modes, mode)) throw Error('未知跟随来源 ' + mode);
        return {mode, sample: modes[mode]};
    }
    const thread = util.thread;
    const id = thread?.peekStack?.();
    const owner = util.target;
    const caller = util.gandiOwner || owner;
    const containers = [thread?.getCurrentGlobalTarget?.()?.blocks, thread?.blockContainer, caller.blocks, rt.flyoutBlocks];
    const blocks = id && containers.find(c => c?.getBlock(id)?.opcode === 'gandiShader_bindParameter');
    const input = blocks && blocks.getBlock(id).inputs.INPUT;
    const root = input?.block && blocks.getBlock(input.block);
    if (root && !root.shadow && root.opcode !== 'text' && root.opcode !== 'gandiShader_menu_liveInputs') {
        const evaluate = expression(rt, blocks, root);
        // 远程积木里的读数按发起者求值。本地脚本克隆后则读新实例自己的局部变量。
        return {
            mode,
            remote: caller === owner ? null : {id: caller.id, instances: new WeakSet([caller])},
            sample: (runtime, material, target) => {
                const read = () => evaluate(target, {target, runtime, sequencer: runtime.sequencer, ioQuery: BlockUtility.prototype.ioQuery});
                const scene = runtime.scenes?.sceneOf(target);
                return scene && runtime._sceneCtx !== scene ? runtime.withSceneContext(scene, read) : read();
            }
        };
    }
    const name = String(args.INPUT ?? '');
    const v = owner.lookupVariableByNameAndType(name, '');
    if (!name || !scalar(v)) throw Error(name ? '找不到变量 ' + name : '请选变量或拖入算式');
    const read = variable(v.id, name);
    return {mode, sample: (runtime, material) => read(material.owner)};
};

const sample = (rt, m, binding) => {
    const remote = binding.remote && rt.getNativeTargetById(binding.remote.id);
    if (binding.remote && (!binding.remote.instances.has(remote) || remote.DollyPro?.isDeleting ||
        (remote.sceneId && remote.sceneId !== '*' && m.owner.sceneId !== '*' && remote.sceneId !== m.owner.sceneId))) {
        missing('跟随算式的发起角色已删除或离开场景');
    }
    return binding.sample(rt, m, remote || m.owner);
};

module.exports = {bindingOf, inputsOf, sample, vector};
