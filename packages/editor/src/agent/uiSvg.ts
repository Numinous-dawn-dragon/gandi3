import {FileError} from './virtualFiles';
import type {CostumeBindings} from '@/gameUI/costume';

type Design = CostumeBindings & {names: Record<string, string>};
type RecordUI = CostumeBindings & {nodes: Array<{id: string; name: string}>};
export type CompileUI = (svg: string, center: [number, number], design: Design) => Promise<RecordUI>;

// Metadata travels with the virtual SVG. The shared media asset stays free of
// bindings, since different costumes may use the same image with different UI.
export const uiSource = (svg: string, ui?: RecordUI): string => {
    if (!ui) return svg;
    const names = Object.fromEntries(ui.nodes.map(node => [node.id, node.name]));
    const layers = Object.fromEntries(Object.entries(ui.layers).map(([id, layer]) => {
        if (layer.motion && typeof layer.motion === 'string') {
            try {
                const states = JSON.parse(layer.motion);
                if (validStates(states)) return [id, {...layer, motion: states}];
            } catch { /* Keep partially edited strings intact. */ }
        }
        return [id, layer];
    }));
    const json = JSON.stringify({manual: !!ui.manual, names, layers}, null, 2)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const metadata = '<metadata id="gandi-ui">' + json + '</metadata>';
    return svg.replace(/<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/, start =>
        start.endsWith('/>') ? start.slice(0, -2) + '>' + metadata + '</svg>' : start + metadata);
};

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const validStates = (v: unknown) => record(v) && Object.values(v).every(record);
const kinds = new Set('panel group label button slider toggle progress input image scroll list canvas'.split(' '));
const unsafeKeys = new Set(['__proto__', 'constructor', 'prototype']);
const reserved = new Set([...unsafeKeys, ...'artwork parent id name x y width height'.split(' ')]);

export const parseUI = (source: string, existing = false): {svg: string; design?: Design; clear?: boolean} => {
    const tags = [...source.matchAll(/<metadata\s+id=["']gandi-ui["']\s*>([\s\S]*?)<\/metadata>/g)];
    if (!tags.length && !existing && !/<metadata\b[^>]*\bid=["']gandi-ui["']/.test(source)) return {svg: source};
    if (tags.length !== 1) throw new FileError('E_MEDIA',
        'Expected one <metadata id="gandi-ui">. Set its content to null to remove UI explicitly.');
    const svg = source.replace(tags[0][0], '');
    let data: unknown;
    try {
        data = JSON.parse(tags[0][1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
    } catch {
        throw new FileError('E_MEDIA', 'Invalid JSON in gandi-ui metadata');
    }
    if (data === null) return {svg, clear: true};
    if (!record(data) || !record(data.layers) || !record(data.names ?? {}) ||
        (data.manual !== undefined && typeof data.manual !== 'boolean')) {
        throw new FileError('E_MEDIA', 'Expected {manual?: boolean, names?: object, layers: object}');
    }
    for (const [id, layer] of Object.entries(data.layers)) {
        if (unsafeKeys.has(id) ||
            !record(layer) || Object.keys(layer).some(key => reserved.has(key)) ||
            (layer.kind !== undefined && (typeof layer.kind !== 'string' || !kinds.has(layer.kind)))) {
            throw new FileError('E_MEDIA', 'Invalid control or reserved geometry in layer ' + id);
        }
        if (layer.motion !== undefined && typeof layer.motion !== 'string') {
            if (!validStates(layer.motion)) throw new FileError('E_MEDIA', 'Expected a motion state map in layer ' + id);
            layer.motion = JSON.stringify(layer.motion);
        }
    }
    const names = data.names ?? {};
    for (const [id, name] of Object.entries(names)) {
        if (unsafeKeys.has(id) || typeof name !== 'string' || !name.trim()) {
            throw new FileError('E_MEDIA', 'Expected valid layer ids and nonempty UI layer names');
        }
    }
    return {svg, design: {manual: !!data.manual, names, layers: data.layers} as Design};
};
