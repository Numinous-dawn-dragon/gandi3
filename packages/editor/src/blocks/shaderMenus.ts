import {engine, targetById} from '@/vm/engine';
import {targetIdOfWorkspace} from './dynamicCategories';
import {paletteTarget} from './toolbox';

// Blockly、VM 和扩展的运行时对象都来自宿主。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
type Option = {text: string; value: string};
export type Parameter = Option & {type: string; defaultValue: unknown};
const attaches = new Set(['gandiShader_attach', 'gandiShader_attachPart', 'gandiShader_attachTile', 'gandiShader_attachCell']);
const ownerOf = (workspace: Any) => targetById(targetIdOfWorkspace(workspace)) || paletteTarget(workspace);
const extension = () => (engine.vm.runtime as Any).ext_gandiShader;

// 只读可见的常量槽，绝不把被读数积木盖住的原影子当作当前值。
const literal = (block: Any, name: string): string | undefined => {
    const child = block?.getInputTargetBlock?.(name);
    if (!child || !child.isShadow?.()) return;
    const value = child.type === 'text' ? child.getFieldValue('TEXT') :
        child.type?.startsWith('gandiShader_menu_') ? child.getFieldValue(child.type.slice('gandiShader_menu_'.length)) : null;
    return value == null ? undefined : String(value);
};

const storedLiteral = (blocks: Any, block: Any, name: string): string | undefined => {
    const child = blocks[block.inputs?.[name]?.block];
    if (!child?.shadow) return;
    const value = child.fields?.TEXT?.value ?? child.fields?.sources?.value;
    return value == null ? undefined : String(value);
};

// 先看本条脚本上方，尊重同名效果先后覆盖的顺序。跨脚本没有执行顺序，只有唯一来源才可推断。
const choicesFor = (block: Any, shader: Any, owner: Any): Parameter[] | undefined => {
    const name = literal(block, 'NAME');
    if (attaches.has(block.type) || block.type === 'gandiShader_setShared') {
        const source = literal(block, 'SOURCE');
        return source === undefined ? undefined : source ? shader.parameterChoices(owner, name, source) : [];
    }
    if (name === undefined) return;
    let host = owner;
    if (block.getInput('AS1')) {
        const actor = literal(block, 'AS1');
        if (actor === undefined) return;
        if (actor !== '_myself_' && actor !== '_original_') {
            host = (engine.vm.runtime as Any).resolveGandiTarget?.(actor, owner);
            if (!host) return [];
        }
    }
    const sources = new Set<string>();
    const seen = new Set<string>();
    const add = (source?: string) => { if (source) sources.add(source); };
    if (host === owner) {
        for (let cursor = block.getParent(); cursor; cursor = cursor.getParent()) {
            if (attaches.has(cursor.type) && literal(cursor, 'NAME') === name) {
                const source = literal(cursor, 'SOURCE');
                if (source !== undefined) return source ? shader.parameterChoices(owner, name, source) : [];
                const current = shader.parameterChoices(owner, name);
                return current.length ? current : undefined;
            }
        }
    }
    const live = shader.parameterChoices(host, name);
    if (live.length) return live;
    if (host === owner && !block.isInFlyout) {
        for (const other of block.workspace.getAllBlocks(false)) {
            if (!attaches.has(other.type)) continue;
            seen.add(other.id);
            if (literal(other, 'NAME') === name) add(literal(other, 'SOURCE'));
        }
    }
    const blocks = host?.blocks?._blocks ?? {};
    for (const stored of Object.values(blocks) as Any[]) {
        if (!attaches.has(stored.opcode) || seen.has(stored.id)) continue;
        if (storedLiteral(blocks, stored, 'NAME') === name) add(storedLiteral(blocks, stored, 'SOURCE'));
    }
    if (sources.size === 1) return shader.parameterChoices(host, name, [...sources][0]);
    return [];
};

const pairs = (items: Option[]): string[][] => items.map(({text, value}) => [text, value]);
export const shaderMenu = (shadow: Any): string[][] | undefined => {
    const shader = extension();
    if (!shader || !shadow?.workspace) return;
    const owner = ownerOf(shadow.workspace);
    const block = shadow.getParent?.();
    if (shadow.type === 'gandiShader_menu_liveInputs') return pairs(shader.liveInputsMenu(owner));
    if (shadow.type === 'gandiShader_menu_params' && block && shader.parameterChoices) {
        const choices = choicesFor(block, shader, owner) ?? shader.parameterMenu(owner);
        return pairs(choices);
    }
    if (shadow.type === 'gandiShader_menu_tiles' || shadow.type === 'gandiShader_menu_layers') {
        const kind = shadow.type === 'gandiShader_menu_layers' ? 'layers' : block?.getFieldValue('KIND');
        if (kind && shader.tileChoices) return shader.tileChoices(owner, kind).map((name: string) => [name, name]);
    }
};

export const shaderTextures = (block: Any): Option[] => extension()?.textureMenu(ownerOf(block.workspace)) ?? [];

const matches = (p: Parameter, key: string) => p.value === key || p.text === key || 'p_' + p.value === key;

export const parameterOfValue = (value: Any): Parameter | undefined => {
    if (value?.type !== 'text' || !value.isShadow?.()) return;
    const parent = value.getParent();
    if (!parent || (!attaches.has(parent.type) && !/^gandiShader_(setShared|setParameter)$/.test(parent.type))) return;
    const input = parent.inputList.find((i: Any) => /^VALUE\d*$/.test(i.name) && i.connection?.targetBlock() === value);
    if (!input) return;
    const key = literal(parent, input.name === 'VALUE' ? 'PROP' : input.name.replace('VALUE', 'KEY'));
    if (!key) return;
    const shader = extension();
    if (shader?.parameterChoices) return choicesFor(parent, shader, ownerOf(parent.workspace))?.find(p => matches(p, key.trim()));
};

export const initialValue = (p: Parameter): string => {
    const value = p.defaultValue;
    if (!Array.isArray(value)) return String(value ?? '');
    if (/color|colour|颜色|emission|自发光/i.test(p.value + p.text) && value.length >= 3 &&
        value.every(n => n >= 0 && n <= 1 && Number.isInteger(n * 255))) {
        return '#' + value.map(n => (n * 255).toString(16).padStart(2, '0')).join('');
    }
    return value.join(', ');
};

// 只在作者点击加号时读取声明。加载 XML、恢复撤销或重接被盖住的影子都不改作品数据。
export const suggestShaderSlot = (block: Any): {KEY: string; VALUE: string} | undefined => {
    if (!attaches.has(block.type)) return;
    const shader = extension();
    if (!shader?.parameterChoices) return;
    const choices = choicesFor(block, shader, ownerOf(block.workspace));
    const used = block.inputList.filter((i: Any) => /^KEY\d+$/.test(i.name)).map((i: Any) => literal(block, i.name));
    const choice = choices?.find(p => !used.some((key?: string) => key && matches(p, key)));
    if (choice) return {KEY: choice.value, VALUE: initialValue(choice)};
};

// 标记只跟随本次添加的默认影子。手写过值、读取作品或换成读数之后都不再代填。
const defaults = new WeakMap<object, {KEY: string; VALUE: string}>();
export const rememberShaderSlot = (parent: Any, index: number, suggested: {KEY: string; VALUE: string}): void => {
    const value = parent.getInputTargetBlock('VALUE' + index);
    if (value?.type === 'text') defaults.set(value, suggested);
};

export const updateSuggestedSlot = (shadow: Any, previousText: string): void => {
    const parent = shadow?.getParent?.();
    // 扩展装入时作品可能还没有材质。作者首次选择文件后才有可选参数。
    if (!previousText && parent?.type === 'gandiShader_setShared' && shadow === parent.getInputTargetBlock('SOURCE')) {
        const prop = parent.getInputTargetBlock('PROP');
        const value = parent.getInputTargetBlock('VALUE');
        if (literal(parent, 'PROP') !== 'roughness' || literal(parent, 'VALUE') !== '0.32') return;
        const [first] = choicesFor(parent, extension(), ownerOf(parent.workspace)) ?? [];
        if (!first) return;
        prop.setFieldValue(first.value, 'params');
        value.setFieldValue(initialValue(first), 'TEXT');
        return;
    }
    if (!attaches.has(parent?.type)) return;
    const choices = choicesFor(parent, extension(), ownerOf(parent.workspace));
    if (!choices?.length) return;
    const sourceChanged = shadow === parent.getInputTargetBlock('SOURCE');
    for (const input of parent.inputList) {
        if (!/^KEY\d+$/.test(input.name)) continue;
        const key = input.connection.targetBlock();
        if (!sourceChanged && shadow !== key) continue;
        const value = parent.getInputTargetBlock(input.name.replace('KEY', 'VALUE'));
        const previous = defaults.get(value);
        if (!previous || key?.type !== 'gandiShader_menu_params' || value.getFieldValue('TEXT') !== previous.VALUE) continue;
        const selected = key.getFieldValue('params');
        let next = choices.find(p => matches(p, selected));
        if (!next && sourceChanged && previous.KEY === selected) {
            const replacement = suggestShaderSlot(parent);
            if (replacement) {
                next = choices.find(p => p.value === replacement.KEY);
                key.setFieldValue(replacement.KEY, 'params');
            }
        }
        if (!next) continue;
        const text = initialValue(next);
        value.setFieldValue(text, 'TEXT');
        defaults.set(value, {KEY: sourceChanged ? next.value : '', VALUE: text});
    }
};
