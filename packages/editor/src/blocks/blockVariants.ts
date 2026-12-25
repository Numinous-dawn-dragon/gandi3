import {replaceStack} from './replaceStack';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Choice {
    opcode: string;
    label: string;
    slots?: Record<string, string>;
}

interface Entry {
    info: {
        opcode: string;
        variantGroup: Choice[];
        arguments: Record<string, {type?: string; menu?: string}>;
        expandable?: {names: string[]; start: number; min: number; max: number}[];
    };
    xml: string;
    json: {type: string};
}

const cacheAttr = 'variantinputs';
const tag = (el: Element): string => el.tagName.toLowerCase();
const nameOf = (el: Element): string => el.getAttribute('name') || '';
const isSlot = (el: Element): boolean => ['value', 'field'].includes(tag(el));
const mutationOf = (el: Element): Element | undefined => [...el.children].find(child => tag(child) === 'mutation');
const segments = (entry: Entry) => Array.isArray(entry.info.expandable) ? entry.info.expandable : [];

// 共用参数必须同名且同类型。数值、布尔、颜色和两个不同的菜单不应互相覆盖。
const slotKey = (entry: Entry, name: string): string => {
    const choice = entry.info.variantGroup.find(item => item.opcode === entry.info.opcode);
    const alias = choice?.slots?.[name];
    const arg = entry.info.arguments[name];
    const group = segments(entry).find(spec => spec.names.some(prefix =>
        name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length))));
    if (group && !alias) return 'expand:' + group.names.join(',') + ':' + name;
    return JSON.stringify([typeof alias === 'string' ? alias : name, arg?.type, arg?.menu]);
};

// 不活跃的输入跟着 mutation 存，不能放进 block.inputs，否则隐藏的表达式仍会运行。
// 只保存槽，不保存整块、下一块或其它形态的缓存。切回时为副本重新分配子积木 ID。
const readCache = (mutation?: Element): Map<string, string> => {
    try {
        const pairs = JSON.parse(mutation?.getAttribute(cacheAttr) || '[]');
        return new Map(pairs.filter((pair: unknown) => Array.isArray(pair) && pair.length === 2 &&
            pair.every(value => typeof value === 'string')));
    } catch {
        return new Map();
    }
};

const parseXml = (B: Any, xml: string): Element =>
    B.Xml.textToDom('<xml xmlns="http://www.w3.org/1999/xhtml">' + xml + '</xml>').firstElementChild;

const reshape = (B: Any, node: Element, from: Entry, to: Entry): void => {
    const mutation = mutationOf(node);
    const cache = readCache(mutation);
    const active = new Map<string, Element>();
    const template = parseXml(B, to.xml);
    const defaults = new Map([...template.children].filter(isSlot).map(el => [nameOf(el), el]));
    const names = new Set([...Object.keys(to.info.arguments), ...defaults.keys()]);
    const oldCounts = (mutation?.getAttribute('items') || '').split(';');
    const oldTypes = (mutation?.getAttribute('argtypes') || '').split(';');
    for (const [k, segment] of segments(from).entries()) {
        cache.set('#' + segment.names.join(','), (oldCounts[k] || String(segment.start)) + ':' + (oldTypes[k] || ''));
    }
    const result = node.ownerDocument.createElement('mutation');
    const view = mutation?.getAttribute('gandiview');
    if (view) result.setAttribute('gandiview', view);
    const counts: number[] = [];
    const types: string[] = [];
    for (const spec of segments(to)) {
        const key = '#' + spec.names.join(',');
        const stored = cache.get(key);
        const [raw, letters] = (stored || String(spec.start)).split(':');
        const n = Number.isInteger(Number(raw)) ? Math.max(spec.min, Math.min(spec.max, Number(raw))) : spec.start;
        cache.delete(key);
        counts.push(n);
        types.push(letters || '');
        for (const prefix of spec.names) {
            for (let i = 1; i <= Math.max(spec.start, n); i++) {
                const name = prefix + i;
                if (i > n) names.delete(name);
                else names.add(name);
            }
        }
    }
    if (counts.length) {
        result.setAttribute('items', counts.join(';'));
        result.setAttribute('prefix', segments(to).map(spec => spec.names.join(',')).join(';'));
        if (types.some(Boolean)) result.setAttribute('argtypes', types.join(';'));
    }
    mutation?.remove();
    for (const el of [...node.children].filter(isSlot)) {
        active.set(slotKey(from, nameOf(el)), el);
        el.remove();
    }
    const anchor = node.firstChild;
    for (const name of names) {
        const key = slotKey(to, name);
        let el = active.get(key);
        if (!el && cache.has(key)) {
            const saved = parseXml(B, cache.get(key)!);
            if (saved && isSlot(saved)) el = saved;
        }
        cache.delete(key);
        active.delete(key);
        el ??= defaults.get(name);
        if (!el) continue;
        el.setAttribute('name', name);
        node.insertBefore(node.ownerDocument.importNode(el, true), anchor);
    }
    for (const [key, el] of active) {
        for (const child of el.querySelectorAll('block,shadow,comment')) child.removeAttribute('id');
        cache.set(key, B.Xml.domToText(el));
    }
    if (cache.size) result.setAttribute(cacheAttr, JSON.stringify([...cache]));
    if (result.attributes.length) node.insertBefore(result, node.firstChild);
    node.setAttribute('type', to.json.type);
};

const change = (B: Any, block: Any, from: Entry, to: Entry): void => {
    const ws = block.workspace;
    if (!ws || from === to || !B.Blocks[to.json.type] || ws.isDragging?.()) return;
    if (block.isInFlyout) {
        const flyout = ws.targetWorkspace?.getFlyout?.();
        if (!flyout?.replaceVariant) return;
        const xml = B.Xml.blockToDom(block, true);
        reshape(B, xml, from, to);
        flyout.replaceVariant(block, xml);
        return;
    }
    const root = block.getRootBlock();
    if (ws.options.readOnly || block.isShadow() || !block.isEditable() || block.locked || root.frame_?.locked) return;
    const before = B.Xml.blockToDomWithXY(root);
    const after = before.cloneNode(true) as Element;
    const node = [after, ...after.querySelectorAll('block')].find(el => el.getAttribute('id') === block.id);
    if (!node) return;
    reshape(B, node, from, to);
    replaceStack(B, block, before, after);
};

/** 所有形态都走原生积木工厂（包括可扩展段），只有菜单不参与参数序列化。 */
export const installVariants = (B: Any, entries: Entry[]): void => {
    const byOp = new Map(entries.filter(e => e.info?.variantGroup).map(e => [e.info.opcode, e]));
    for (const entry of byOp.values()) {
        const def = B.Blocks[entry.json.type];
        if (!def) continue;
        const {init, mutationToDom, domToMutation} = def;
        const {opcode, variantGroup} = entry.info;
        B.Blocks[entry.json.type] = {
            ...def,
            init(this: Any) {
                init.call(this);
                const field = this.getField('VARIANT');
                if (!field) return;
                field.SERIALIZABLE = false;
                B.Events.disable();
                try { field.setValue(opcode); }
                finally { B.Events.enable(); }
                field.setValidator((selected: string) => {
                    const target = byOp.get(selected);
                    if (selected !== opcode && target && variantGroup.some(item => item.opcode === selected)) {
                        // 下拉菜单收起之后再重建，避免旧字段销毁时抢回焦点。
                        queueMicrotask(() => change(B, this, entry, target));
                    }
                    return null;
                });
            },
            mutationToDom(this: Any): Element | null {
                const xml = mutationToDom?.call(this);
                if (!this.variantInputs_) return xml || null;
                const result = xml || document.createElement('mutation');
                result.setAttribute(cacheAttr, this.variantInputs_);
                return result;
            },
            domToMutation(this: Any, xml: Element) {
                this.variantInputs_ = xml.getAttribute(cacheAttr);
                domToMutation?.call(this, xml);
            }
        };
    }
};
