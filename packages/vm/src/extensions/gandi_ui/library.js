const {own, fields, kinds, parts} = require('./schema');

// 共享外观不改变布局、内容、动画、数值和行为。覆盖记录只存作者实际改过的键。
const styleKeys = [
    'sliceTop', 'sliceRight', 'sliceBottom', 'sliceLeft', 'ripple', 'rippleColor', 'rippleTime', 'maskMode', 'maskSprite', 'maskImage',
    'bg', 'color', 'accent', 'radius', 'border', 'stroke', 'shadow', 'font', 'fontSize', 'bold', 'spacing',
    'leading', 'iconSize', 'imageFit', 'sprite', 'image', 'slice', 'appearance', 'pixelated', 'trackColor',
    'thumbColor', 'trackHeight', 'thumbSize', 'hoverColor', 'pressedColor', ...Object.keys(parts)
];

class Library {
    constructor (records) {
        this.byName = new Map();
        this.children = new Map();
        this.templates = new Map();
        if (!Array.isArray(records)) return;
        for (const row of records) {
            if (!row || typeof row.name !== 'string' || !row.name || this.byName.has(row.name) || !own(kinds, row.kind)) continue;
            this.byName.set(row.name, row);
            const parent = row.parent || '';
            if (!this.children.has(parent)) this.children.set(parent, []);
            this.children.get(parent).push(row);
        }
    }

    // 组件根只保留在库里。实例只存位置、定义名和局部覆盖，不把生成的子树写回作品。
    mount (tree, scope) {
        const rows = scope ? [this.byName.get(scope)] : this.children.get('') || [];
        for (const row of rows) {
            if (!row || (!scope && row.unit === 'component')) continue;
            this.mountRow(tree, tree.root, row);
        }
    }

    // 编辑时直接给出闭环路径，避免套入组件后才发现预览整页消失。
    cycle () {
        const complete = new Set();
        const path = [];
        const visit = row => {
            if (!row || complete.has(row)) return null;
            const i = path.indexOf(row);
            if (i !== -1) return [...path.slice(i), row].map(r => r.name);
            if (path.length > 64) return null;
            path.push(row);
            const slots = [];
            if (row.patches) for (const patch of Object.values(row.patches)) {
                if (patch?.slotContent) slots.push(this.byName.get(patch.slotContent));
                if (patch?.template) slots.push(this.byName.get(patch.template));
            }
            for (const next of [this.byName.get(row.instanceOf), this.byName.get(row.slotContent),
                this.byName.get(row.template), ...slots, ...(this.children.get(row.name) || [])]) {
                const found = visit(next);
                if (found) return found;
            }
            path.pop();
            complete.add(row);
            return null;
        };
        for (const row of this.byName.values()) {
            const found = visit(row);
            if (found) return found;
        }
        return null;
    }

    // 列表模板只生成描述，不往舞台再挂一套可交互的节点。与普通实例共用嵌套、覆盖、外观解析。
    template (tree, name) {
        if (this.templates.has(name)) return this.templates.get(name);
        const node = this.expand(tree, name, null, name, {}, true);
        this.templates.set(name, node);
        return node;
    }

    mountRow (tree, parent, row) {
        if (row.instanceOf) return this.instantiate(tree, row.instanceOf, parent, row.name, row);
        const node = tree.add(row.kind, row.name, parent, row);
        if (!node) return null;
        node.styleFrom = typeof row.styleFrom === 'string' ? row.styleFrom : '';
        node.localStyle = new Set(Array.isArray(row.localStyle) ? row.localStyle : []);
        for (const child of this.children.get(row.name) || []) this.mountRow(tree, node, child);
        return node;
    }

    instantiate (tree, source, parent, name, instance = {}) {
        if (!parent || !name || tree.get(name)) return null;
        return this.expand(tree, source, parent, name, instance, false);
    }

    expand (tree, source, parent, name, instance, detached) {
        const active = new Set();
        for (let p = parent; p; p = p.parent) if (p.componentSource) active.add(p.componentSource);
        let budget = 20000;
        const expand = (definition, container, prefix, overlay, scopes, depth) => {
            if (!definition || definition.unit !== 'component' || active.has(definition)) return null;
            active.add(definition);
            const visit = (row, into, level) => {
                if (level > 64 || --budget < 0) return null;
                const root = row === definition;
                const key = row.id || row.name;
                const label = root ? prefix : prefix + '/' + row.name;
                if (row.instanceOf) {
                    // 每条覆盖路径只用稳定 ID。一个组件里可以同时摆两个同源子组件。
                    const nested = [{patches: row.patches, path: ''}, ...scopes.map(scope =>
                        ({patches: scope.patches, path: scope.path + key + '/'}))];
                    return expand(this.byName.get(row.instanceOf), into, label, row, nested, level + 1);
                }
                const values = {...row};
                if (root) {
                    values.x = overlay.x || 0;
                    values.y = overlay.y || 0;
                    values.visible = overlay.visible !== false;
                }
                const localStyle = new Set(Array.isArray(row.localStyle) ? row.localStyle : []);
                let partKey;
                // 从内层组件默认覆盖到最外层的实例覆盖，外层优先。
                for (const scope of scopes) {
                    partKey = scope.path + key;
                    const override = scope.patches && own(scope.patches, partKey) && scope.patches[partKey];
                    if (!override || typeof override !== 'object') continue;
                    for (const field of Object.keys(override)) {
                        if (!own(fields, field)) continue;
                        values[field] = override[field];
                        localStyle.add(field);
                    }
                }
                values.id = instance.id ? level ? instance.id + '/' + partKey : instance.id : '';
                const node = detached ? {
                    p: tree.properties(row.kind, level ? label.slice(name.length + 1) : name, '', values),
                    artwork: row.artwork, children: [], art: [], source: Object.create(null)
                } : tree.add(row.kind, label, into, values);
                if (!node) return null;
                node.origin = row.name;
                node.instance = name;
                node.definition = definition.name;
                if (root) node.componentSource = definition;
                node.styleFrom = row.styleFrom;
                node.localStyle = localStyle;
                node.partKey = partKey;
                if (detached && node.styleFrom) tree.syncStyle(node);
                if (!detached && parent.owner) node.owner = parent.owner;
                for (const child of this.children.get(row.name) || []) {
                    if (detached && (child.kind === 'list' || level >= 12)) continue;
                    const built = visit(child, node, level + 1);
                    if (!built) {
                        if (!detached) tree.remove(node);
                        return null;
                    }
                    if (detached) node.children.push(built);
                }
                if (detached && values.slotContent && level < 12) {
                    const slot = expand(this.byName.get(values.slotContent), node, label + '/@slot', {}, [], level + 1);
                    if (slot) node.children.push(slot);
                }
                return node;
            };
            const result = visit(definition, container, depth);
            active.delete(definition);
            return result;
        };
        return expand(this.byName.get(source), parent, name, instance, [{patches: instance.patches, path: ''}], 0);
    }
}
module.exports = {Library, styleKeys};
