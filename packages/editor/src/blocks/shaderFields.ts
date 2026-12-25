import {t} from '@/i18n';
import {initialValue, parameterOfValue, shaderTextures, updateSuggestedSlot, type Parameter} from './shaderMenus';
import './shaderFields.css';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const parts = (raw: string, length: number): number[] | undefined => {
    if (length >= 3 && /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(raw)) {
        const hex = raw.length < 6 ? raw.slice(1).split('').map(d => d + d).join('') : raw.slice(1);
        return (hex + 'ff').slice(0, length * 2).match(/../g)?.map(n => parseInt(n, 16) / 255);
    }
    const values = raw.trim().replace(/^\[|\]$/g, '').split(/[\s,，]+/).map(Number);
    return values.length === length && values.every(Number.isFinite) ? values : undefined;
};

// 用原来的 text 影子承载数值。切换来源、撤销、接入读数或打开旧项目都无需转换积木。
const showValue = (B: Any, field: Any, p: Parameter): void => {
    const block = field.sourceBlock_;
    const popup = B.DropDownDiv;
    popup.hideWithoutAnimation();
    popup.clearContent();
    const host: HTMLElement = popup.getContentDiv();
    const doc = host.ownerDocument;
    const form = doc.createElement('form');
    form.className = 'gandi-shader-value';
    const heading = doc.createElement('strong');
    heading.textContent = p.text;
    const tag = doc.createElement('code');
    tag.textContent = p.type;
    heading.append(tag);
    form.append(heading);
    const raw = doc.createElement('input');
    raw.value = field.getValue();
    raw.placeholder = initialValue(p);
    raw.setAttribute('aria-label', p.value);
    raw.spellcheck = false;
    const save = (value: string) => {
        if (field.sourceBlock_?.workspace && field.sourceBlock_.getParent() && block.isEditable()) field.setValue(value);
        popup.hideWithoutAnimation();
    };
    const row = doc.createElement('div');
    row.className = 'gandi-shader-entry';
    const ok = doc.createElement('button');
    ok.type = 'submit';
    ok.textContent = t('确定');
    row.append(raw, ok);
    let focus = raw;
    const length = Number(p.type.slice(-1));
    if (p.type === 'sampler2D') {
        const list = doc.createElement('div');
        list.className = 'gandi-shader-textures';
        for (const item of shaderTextures(block)) {
            const button = doc.createElement('button');
            button.type = 'button';
            button.textContent = item.text;
            button.title = item.value;
            button.dataset.value = item.value;
            button.setAttribute('aria-pressed', String(raw.value === item.value));
            button.onclick = () => save(item.value);
            list.append(button);
        }
        form.append(list);
    } else {
        const components = doc.createElement('div');
        components.className = 'gandi-shader-vector';
        const boxes = Array.from({length}, (_, index) => {
            const label = doc.createElement('label');
            label.textContent = 'XYZW'[index];
            const box = doc.createElement('input');
            box.type = 'number';
            box.step = 'any';
            box.addEventListener('input', () => {
                if (boxes.every(b => b.value && Number.isFinite(b.valueAsNumber))) raw.value = boxes.map(b => b.value).join(', ');
            });
            label.append(box);
            components.append(label);
            return box;
        });
        const fill = () => {
            const values = parts(raw.value, length);
            boxes.forEach((box, i) => { box.value = values ? String(values[i]) : ''; });
        };
        fill();
        raw.addEventListener('input', fill);
        focus = boxes[0];
        form.append(components);
    }
    form.append(row);
    form.onsubmit = e => { e.preventDefault(); save(raw.value); };
    form.onkeydown = e => {
        e.stopPropagation();
        if (e.isComposing) return;
        if (e.key === 'Escape') { e.preventDefault(); popup.hideWithoutAnimation(); }
    };
    form.onmousedown = e => e.stopPropagation();
    host.append(form);
    popup.setColour('var(--g-panel-solid)', 'var(--g-line)');
    popup.setCategory('gandiShader');
    popup.setBoundsElement(block.workspace.getParentSvg().parentNode);
    const pos = block.getSvgRoot().getBoundingClientRect();
    const x = (pos.left + pos.right) / 2;
    popup.show(field, x, pos.bottom, x, pos.top, () => form.remove());
    focus.focus();
    focus.select();
};

// 模式改变时仅折叠原生占位框。已经接入的读数留在原位，便于检查或拔出。
const refresh = (field: Any): void => {
    const shadow = field.sourceBlock_;
    const parent = shadow?.getParent();
    if (!parent?.workspace || !parent.rendered || parent.isCollapsed?.()) return;
    if (shadow.type === 'gandiShader_menu_liveInputs' && parent.type === 'gandiShader_bindParameter') {
        const input = parent.getInput('INPUT');
        if (input?.connection?.targetBlock() !== shadow || !shadow.getSvgRoot()) return;
        const visible = parent.getFieldValue('MODE') === 'auto';
        if (input.isVisible() !== visible) {
            // Blockly 把 MODE 字段挂到后面的 INPUT 上。
            // 只折叠插槽，已有字段原样挪到前面的标签行，保留事件、菜单和当前选择。
            if (!visible && input.fieldRow.length && !parent.getInput('SHADER_MODE')) {
                const row = parent.appendDummyInput('SHADER_MODE');
                row.fieldRow.push(...input.fieldRow.splice(0));
                parent.moveInputBefore('SHADER_MODE', 'INPUT');
            }
            const children = input.setVisible(visible);
            for (const child of children) child.render();
            parent.render();
        }
    } else if (shadow.rendered && shadow.type === 'gandiShader_menu_params' &&
        field.textElement_?.textContent !== field.getDisplayText_()) {
        field.updateTextNode_();
        shadow.render();
    }
};

export const installShaderFields = (B: Any): void => {
    const text = B.FieldTextInput?.prototype;
    const menu = B.FieldTextDropdown?.prototype;
    if (!text?.showEditor_ || !menu?.init) return;
    // 纹理引用可能是不可读的内部 ID。只在显示时换成素材名，保存、编辑和复制仍使用完整引用。
    for (const method of ['getDisplayText_', 'updateTextNode_']) {
        const draw = text[method];
        text[method] = function (this: Any, ...args: unknown[]) {
            const raw = this.text_;
            const block = this.sourceBlock_;
            if (block?.type !== 'text' || !/^(?:library|sprite|asset|costume):/.test(raw) ||
                parameterOfValue(block)?.type !== 'sampler2D') return draw.apply(this, args);
            const item = shaderTextures(block).find(choice => choice.value === raw);
            if (!item) return draw.apply(this, args);
            try {
                this.text_ = item.text;
                return draw.apply(this, args);
            } finally {
                this.text_ = raw;
            }
        };
    }
    const original = text.showEditor_;
    text.showEditor_ = function (this: Any, ...args: unknown[]) {
        const param = parameterOfValue(this.sourceBlock_);
        if (param && /^(?:sampler2D|vec[234])$/.test(param.type) && !B.locked && this.sourceBlock_.isEditable()) {
            return showValue(B, this, param);
        }
        return original.apply(this, args);
    };
    const select = menu.onItemSelected;
    menu.onItemSelected = function (this: Any, ...args: unknown[]) {
        const shadow = this.sourceBlock_;
        if (!/^gandiShader_menu_(sources|materials|params)$/.test(shadow?.type)) return select.apply(this, args);
        const old = this.getValue();
        const start = !B.Events.getGroup();
        if (start) B.Events.setGroup(true);
        try {
            const result = select.apply(this, args);
            if (this.getValue() !== old) updateSuggestedSlot(shadow, old);
            return result;
        } finally {
            if (start) B.Events.setGroup(false);
        }
    };
    const workspaces = new WeakMap<object, Set<Any>>();
    const init = menu.init;
    const dispose = menu.dispose;
    menu.init = function (this: Any, ...args: unknown[]) {
        const result = init.apply(this, args);
        const block = this.sourceBlock_;
        const ws = block?.workspace;
        if (!ws || !/^gandiShader_menu_(params|liveInputs)$/.test(block.type)) return result;
        let fields = workspaces.get(ws);
        if (!fields) {
            fields = new Set();
            workspaces.set(ws, fields);
            const tracked = fields;
            let pending = false;
            ws.addChangeListener((event: Any) => {
                if (pending || !tracked.size || (event.type !== 'change' && event.type !== 'move')) return;
                const source = ws.getBlockById(event.blockId);
                const parent = ws.getBlockById(event.newParentId || event.oldParentId) ?? source?.getParent();
                if (!source?.type.startsWith('gandiShader_') && !parent?.type.startsWith('gandiShader_')) return;
                pending = true;
                queueMicrotask(() => {
                    pending = false;
                    tracked.forEach(refresh);
                });
            });
        }
        fields.add(this);
        queueMicrotask(() => refresh(this));
        return result;
    };
    menu.dispose = function (this: Any, ...args: unknown[]) {
        workspaces.get(this.sourceBlock_?.workspace)?.delete(this);
        return dispose.apply(this, args);
    };
};
