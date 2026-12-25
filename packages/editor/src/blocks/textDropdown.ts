import {engine} from '@/vm/engine';
import {targetIdOfWorkspace} from './dynamicCategories';
import {shaderMenu} from './shaderMenus';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

// 左侧色点只提供快捷改色。文本、连接、撤销和 SB3 字段仍走原来的字符串输入。
const shaderColor = (field: Any): string | undefined => {
    const block = field.sourceBlock_;
    if (block?.type !== 'text' || !/^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(field.text_)) return;
    const parent = block.getParent?.();
    if (!/^gandiShader_(?:attach|attachPart|attachTile|attachCell|setParameter|setShared|fadeNumber)$/.test(parent?.type)) return;
    if (!parent.inputList.some((i: Any) => /^VALUE\d*$/.test(i.name) && i.connection?.targetBlock?.() === block)) return;
    return field.text_.length < 6 ? '#' + field.text_.slice(1).split('').map((c: string) => c + c).join('') : field.text_;
};

const installShaderColor = (field: Any): void => {
    const display = field?.getDisplayText_;
    const render = field?.render_;
    if (!display || !render) return;
    field.getDisplayText_ = function (this: Any): string {
        return (shaderColor(this) ? '●\u00a0' : '') + display.call(this);
    };
    field.render_ = function (this: Any): void {
        render.call(this);
        const text = this.textElement_ as SVGTextElement;
        if (!text?.textContent?.startsWith('●')) return;
        const rgb = shaderColor(this);
        if (!rgb) return;
        const dot = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
        dot.textContent = '●';
        dot.style.setProperty('fill', rgb.slice(0, 7), 'important');
        dot.style.stroke = 'rgba(0,0,0,.38)';
        dot.style.strokeWidth = '0.6';
        dot.style.cursor = 'pointer';
        dot.style.pointerEvents = 'all';
        dot.setAttribute('class', 'gandi-shader-color');
        dot.addEventListener('pointerdown', event => event.stopPropagation());
        dot.addEventListener('mousedown', event => event.stopPropagation());
        dot.addEventListener('touchstart', event => event.stopPropagation());
        dot.addEventListener('click', event => {
            event.stopPropagation();
            if (!this.sourceBlock_?.isEditable() || this.sourceBlock_.isInFlyout) return;
            const input = document.createElement('input');
            input.type = 'color';
            input.value = rgb.slice(0, 7);
            input.style.cssText = `position:fixed;left:${event.clientX}px;top:${event.clientY}px;opacity:0;width:1px;height:1px;pointer-events:none`;
            input.onchange = () => {
                if (this.sourceBlock_?.workspace) this.setValue(input.value + rgb.slice(7));
                input.remove();
            };
            input.oncancel = () => input.remove();
            document.body.append(input);
            input.click();
        });
        text.replaceChildren(dot, document.createTextNode(text.textContent.slice(1)));
    };
};

type Labels = Map<string, string>;

const labelsOf = (items: unknown): Labels => {
    const labels: Labels = new Map();
    if (Array.isArray(items)) {
        for (const item of items) {
            if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
            const key = String(item[1]);
            if (!labels.has(key)) labels.set(key, item[0]);
        }
    }
    return labels;
};

/** 可输入下拉的值仍是作者输入的字符串。只在显示和量字时把已知键换成菜单文案。 */
export const installTextDropdown = (blockly: Any): void => {
    const field = blockly?.FieldTextDropdown?.prototype;
    if (!field?.getOptions) return;
    installShaderColor(blockly.FieldTextInput?.prototype);
    const options = field.getOptions;
    const reading = new WeakSet<object>();
    field.getOptions = function (this: Any, ...args: unknown[]) {
        const block = this.sourceBlock_;
        const source = this.menuGenerator_;
        const dynamic = typeof source === 'function';
        // 有些扩展枚举工作区时会再读到当前菜单。回调重入或临时不可用时仍然允许输入。
        if (dynamic && reading.has(source)) return [];
        if (dynamic) reading.add(source);
        try {
            if (block?.type?.startsWith('gandiShader_menu_')) {
                const specific = shaderMenu(block);
                if (specific) return specific;
            }
            const items = options.apply(this, args);
            return Array.isArray(items) ? items : [];
        } catch {
            return [];
        } finally {
            if (dynamic) reading.delete(source);
        }
    };
    // 同一批积木会反复量字和绘制。静态选项跟随数组，动态选项只在一次同步渲染内复用。
    // 打开菜单始终走上面的实时查询，不依赖显示缓存。
    const fixed = new WeakMap<object, Labels>();
    type Entry = {scene: unknown; target: unknown; labels: Labels};
    let current: WeakMap<object, Entry> | undefined;
    const display = (input: Any): string => {
        const raw = input.text_;
        const block = input.sourceBlock_;
        const source = input.menuGenerator_;
        if (!block?.workspace || raw == null || !source || reading.has(source)) return raw;
        if (Array.isArray(source)) {
            let labels = fixed.get(source);
            if (!labels) fixed.set(source, labels = labelsOf(source));
            return labels.get(raw) ?? raw;
        }
        // 瓦片和图层完全按原名显示，避免为了量字再遍历整张图的资源。
        if (block.type === 'gandiShader_menu_tiles' || block.type === 'gandiShader_menu_layers') return raw;
        if (!current) {
            current = new WeakMap();
            queueMicrotask(() => { current = undefined; });
        }
        const runtime = engine.vm.runtime as Any;
        const scene = runtime.scenes?.editingId ?? runtime.scenes?.currentId;
        const target = targetIdOfWorkspace(block.workspace) ?? runtime.getEditingTarget()?.id;
        // 自定义菜单可能用 this 访问当前字段，不能跨字段复用。作用对象清单只依赖场景和目标。
        const key = block.type?.endsWith('_menu_gandiActors') ? source : input;
        let entry = current.get(key);
        if (!entry || entry.scene !== scene || entry.target !== target) {
            entry = {scene, target, labels: labelsOf(input.getOptions())};
            current.set(key, entry);
        }
        return entry.labels.get(raw) ?? raw;
    };
    for (const method of ['getDisplayText_', 'updateTextNode_']) {
        const original = field[method];
        if (!original) continue;
        field[method] = function (this: Any, ...args: unknown[]): unknown {
            const raw = this.text_;
            const label = display(this);
            if (label === raw) return original.apply(this, args);
            try {
                this.text_ = label;
                return original.apply(this, args);
            } finally {
                this.text_ = raw;
            }
        };
    }
};
