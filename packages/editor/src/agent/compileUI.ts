import {readSVG} from '@/paint2/io/svgIn';
import {compileCostume, withBindings} from '@/gameUI/costume';
import {FileError} from './virtualFiles';
import type {CompileUI} from './uiSvg';

export const compileUI: CompileUI = async (svg, [x, y], design) => {
    const doc = await readSVG(svg, {x, y});
    const nodes = Object.entries(design.names).map(([id, name]) => ({id, name}));
    const ui = compileCostume(withBindings(doc, {gandiUI: {...design, version: 1, nodes}}))!;
    const ids = new Set(ui.nodes.map(node => node.id));
    for (const id of [...Object.keys(design.layers), ...Object.keys(design.names)]) {
        if (!ids.has(id)) throw new FileError('E_MEDIA', 'Missing visible SVG element with data-p2-id="' + id + '"');
    }
    if (ids.size !== ui.nodes.length) throw new FileError('E_MEDIA', 'Duplicate UI layer id');
    return ui as typeof ui & {nodes: Array<{id: string; name: string}>};
};
