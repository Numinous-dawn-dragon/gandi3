import {COLOURS, INSIDE, firstLayer, spin} from '../model/edit';
import {Face, GROUND, Kind, Layer, Part, SceneMaker, Surf, V3, cleanSolid} from '../model/geometry';
import type {Picture} from './pictures';

/**
 * 立体造型的文字写法：造型/<名字>.solid.json，给 CLI 用。和存在造型里的那份只差几处好写的地方：
 * 贴图写造型的名字；形体互相引用可以写名字；转多少度写 turn；贴图不写大小就自动铺；面名 "*" 是所有的面。
 */

type Row = Record<string, unknown>;
const KINDS: Kind[] = ['box', 'cylinder', 'cone', 'sphere', 'wedge', 'prism', 'outline', 'card', 'voxel', 'mesh'];
const KEYS = new Set(['id', 'name', 'kind', 'at', 'size', 'turn', 'axes', 'sides', 'taper', 'colour', 'faces', 'group', 'mirror', 'hidden', 'cut', 'wall', 'on', 'path', 'grid', 'cells', 'palette', 'mesh']);
const LAYER_KEYS = new Set(['costume', 'x', 'y', 'sx', 'sy', 'r', 'repeat', 'base', 'bump', 'map', 'glow', 'glowAt']);
const SELF = 'self';

export const SOLID_TEXT_FIELDS = {
    parts: 'a list of shapes. x right, y away from the viewer, z up; origin = the feet of the sprite; stage units.',
    kind: 'box | cylinder | cone | sphere | wedge (ramp, high at the back) | prism (gabled roof, ridge left-right) | outline (path: [[x, y], ...] counter-clockwise, pulled up) | card (one upright picture) | voxel {grid: [w, d, h] cells, palette: ["#rrggbb"], cells: text, bottom layer first, front to back, left to right, as count + letter: "." empty, A first colour; "3.2AB"} | mesh (an imported model, keep as it is)',
    at: '[x, y, z] middle of the bottom', size: '[width, depth, height]', turn: 'degrees around the vertical axis, counter-clockwise (or axes: three unit vectors, the third is the pulling direction)',
    sides: 'cylinder/cone/sphere: 3-64, 24 is round, 6 a hexagon', taper: 'box/cylinder: size of the top compared with the bottom, 1 straight, 0 pointed',
    group: 'name of the group this shape belongs to; people select, move and copy a group as one',
    mirror: 'true: a second copy on the other side of x = 0', cut: 'name or id of another shape: this one is dug out of it instead of added. Its axes point into that shape; for hollowing use wall + on and leave at out',
    'wall, on': 'with cut: hollow the shape from this face (top, front/back/left/right of a box, or left/right of a prism, which leaves two slabs and no floor), leaving walls this thick; size[2] is the depth',
    faces: '{face: look}. box: front back left right top bottom; cylinder/cone: side top bottom; sphere: all; wedge: slope back left right bottom; prism: front back (slopes) left right (gables) bottom; outline: top bottom side0 side1 ...; card: front back; "*" = every face. A look is a costume name, "#rrggbb", or {colour, layers: [...]} painted bottom to top',
    layer: 'a costume name, or {costume, x, y offset from the middle of the face, sx, sy scale (both left out = fitted: stretched when the size is close, tiled when opaque, a sticker when it has transparency), r degrees, repeat: true tiles, base: true covers the face, bump 0-4 relief strength (needs light), map: costume holding a normal map, glow: "self" or a costume with only the bright parts, glowAt: "dark" shines at night only}'
};

const isRow = (value: unknown): value is Row => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isColour = (value: unknown): value is string => /^#[0-9a-f]{6}$/i.test(String(value));
const tidy = (n: number): number => Math.round(n * 1000) / 1000;
const isNumbers = (value: unknown, count: number): value is number[] => Array.isArray(value) && value.length === count && value.every(Number.isFinite);

/** 只绕竖直方向转过的，转了多少度；别的朝向是 null。 */
const turnOf = ({axes: [right, , up]}: Part): number | null => (up[2] > 0.99999 ? tidy((Math.atan2(right[1], right[0]) * 180) / Math.PI) : null);

export const solidText = (parts: Part[], nameOf: (id: string) => string | null): string => {
    const layerOf = ({costume, x, y, r, map, glow, ...rest}: Layer): Row | null => {
        const name = nameOf(costume);
        return name === null ? null : {
            costume: name, ...(x ? {x: tidy(x)} : {}), ...(y ? {y: tidy(y)} : {}), ...rest, sx: tidy(rest.sx), sy: tidy(rest.sy), ...(r ? {r: tidy(r)} : {}),
            ...(map ? {map: nameOf(map)} : {}), ...(glow ? {glow: glow === SELF ? SELF : nameOf(glow)} : {})
        };
    };
    const rows = parts.map((part): Row => {
        const {id, name, kind, at, size, axes, sides, taper, colour, faces, wall, ...rest} = part;
        const turn = turnOf(part);
        const looks = Object.fromEntries(Object.entries(faces).map(([face, {layers, ...look}]) => [face, {...look, ...(layers?.length ? {layers: layers.map(layerOf).filter(Boolean)} : {})}])
            .filter(([, look]) => Object.keys(look as Row).length > 0));
        return {
            id, name, kind, ...(wall === undefined ? {at: at.map(tidy)} : {}), size: size.map(tidy), ...(wall !== undefined || turn === 0 ? {} : turn === null ? {axes} : {turn}),
            ...(kind === 'cylinder' || kind === 'cone' || kind === 'sphere' ? {sides} : {}), ...(taper === 1 ? {} : {taper: tidy(taper)}), colour,
            ...(wall === undefined ? {} : {wall}), ...rest, ...(Object.keys(looks).length ? {faces: looks} : {})
        };
    });
    return `${JSON.stringify({$fields: SOLID_TEXT_FIELDS, value: {parts: rows}}, null, 2)}\n`;
};

/** 读文字。写错的一次全报出来。pictures 是这个角色能当贴图的造型。 */
export const readSolidText = (text: string, pictures: Map<string, Picture>): Part[] => {
    const fail = (list: string[]): never => {
        throw new Error(list.slice(0, 12).join('\n'));
    };
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch (error) {
        return fail([`invalid JSON: ${(error as Error).message}`]);
    }
    const value = isRow(raw) && '$fields' in raw && isRow(raw.value) ? raw.value : raw;
    if (!isRow(value) || !Array.isArray(value.parts)) {
        return fail(['expected {"parts": [{"kind": "box", "at": [0, 0, 0], "size": [40, 40, 40]}]}']);
    }
    const errors: string[] = [];
    const byName = new Map([...pictures.values()].map(picture => [picture.name, picture]));
    const picture = (name: unknown, where: string): Picture | null => {
        const found = byName.get(String(name)) ?? pictures.get(String(name)) ?? null;
        if (!found) {
            errors.push(`${where}: no costume named ${JSON.stringify(name)} to use as a texture (known: ${[...byName.keys()].slice(0, 20).join(', ')})`);
        }
        return found;
    };
    const rows = value.parts.map((row, i) => (isRow(row) ? row : {kind: `parts[${i}] is not an object`}));
    const ids = rows.map((row, i) => String(row.id ?? row.name ?? `part${i + 1}`));
    ids.forEach((id, i) => {
        if (ids.indexOf(id) !== i) {
            ids[i] = `${id} ${i + 1}`;
        }
    });
    const parts = rows.map((row, i): Part => {
        const where = `parts[${i}]${row.name ? ` "${row.name}"` : ''}`;
        const kind = row.kind as Kind;
        if (!KINDS.includes(kind)) {
            errors.push(`${where}.kind: use ${KINDS.join(', ')}`);
        }
        for (const key of Object.keys(row)) {
            if (!KEYS.has(key)) {
                errors.push(`${where}.${key}: unknown field (known: ${[...KEYS].join(', ')})`);
            }
        }
        for (const key of ['at', 'size', 'grid']) {
            if (row[key] !== undefined && !isNumbers(row[key], 3)) {
                errors.push(`${where}.${key}: expected three numbers`);
            }
        }
        for (const key of ['turn', 'sides', 'taper', 'wall']) {
            if (row[key] !== undefined && !Number.isFinite(row[key])) {
                errors.push(`${where}.${key}: expected a number`);
            }
        }
        if (row.colour !== undefined && !isColour(row.colour)) {
            errors.push(`${where}.colour: use "#rrggbb"`);
        }
        if (row.axes !== undefined && !(Array.isArray(row.axes) && row.axes.length === 3 && row.axes.every(axis => isNumbers(axis, 3)))) {
            errors.push(`${where}.axes: three vectors of three numbers`);
        }
        if (kind === 'outline' && !(Array.isArray(row.path) && row.path.length > 2 && row.path.every(point => isNumbers(point, 2)))) {
            errors.push(`${where}.path: at least three [x, y] points`);
        }
        if (kind === 'voxel' && !(row.grid && typeof row.cells === 'string' && Array.isArray(row.palette) && row.palette.every(isColour))) {
            errors.push(`${where}: a voxel needs grid [w, d, h], palette ["#rrggbb", ...] and cells`);
        }
        if (kind === 'mesh' && !isRow(row.mesh)) {
            errors.push(`${where}.mesh: import .glb, .fbx or .obj files in the editor; this field cannot be written by hand`);
        }
        const cut = row.cut === undefined ? undefined : ids.find((id, k) => k !== i && (id === row.cut || rows[k].name === row.cut));
        if (row.cut !== undefined && !cut) {
            errors.push(`${where}.cut: no other shape has the id or name ${JSON.stringify(row.cut)}`);
        }
        const turn = Number(row.turn ?? 0);
        return {
            sides: 24, taper: 1, colour: cut ? INSIDE : COLOURS[0], ...row, id: ids[i], name: String(row.name ?? ids[i]), kind, at: (row.at ?? [0, 0, 0]) as V3,
            // 方块模型不写大小就一格一个单位
            size: (row.size ?? (kind === 'voxel' ? row.grid : null) ?? [40, 40, 40]) as V3,
            axes: (row.axes ?? (turn ? GROUND.map(spin([0, 0, 1], (turn * Math.PI) / 180)) : GROUND)) as Part['axes'], faces: {}, ...(cut ? {cut} : {})
        } as Part;
    });
    // 形体本身写错了就摊不出面，那时只查贴图的名字，不量大小
    const scene = errors.length > 0 ? null : new SceneMaker().make(parts);
    const layerOf = (row: unknown, where: string, surf: Surf | undefined): Layer | null => {
        const given: Row = typeof row === 'string' ? {costume: row} : isRow(row) ? row : {};
        for (const key of Object.keys(given)) {
            if (!LAYER_KEYS.has(key)) {
                errors.push(`${where}.${key}: unknown field (known: ${[...LAYER_KEYS].join(', ')})`);
            }
        }
        for (const key of ['x', 'y', 'sx', 'sy', 'r', 'bump']) {
            if (given[key] !== undefined && !Number.isFinite(given[key])) {
                errors.push(`${where}.${key}: expected a number`);
            }
        }
        const own = picture(given.costume, `${where}.costume`);
        const map = given.map === undefined ? null : picture(given.map, `${where}.map`);
        const glow = given.glow === undefined || given.glow === SELF ? given.glow : picture(given.glow, `${where}.glow`)?.id;
        if (!own || !surf) {
            return null;
        }
        const sized = given.sx !== undefined || given.sy !== undefined;
        const scale = Number(given.sx ?? given.sy ?? 1);
        const start: Layer = sized ? {costume: own.id, x: 0, y: 0, sx: scale, sy: Number(given.sy ?? scale), r: 0} : firstLayer(own, surf, surf.W / 2, surf.H / 2);
        return {...start, ...given, costume: own.id, sx: start.sx, sy: start.sy, ...(map ? {map: map.id} : {}), ...(glow ? {glow} : {})} as Layer;
    };
    const dressed = parts.map((part, i): Part => {
        const {faces} = rows[i];
        if (faces === undefined || part.kind === 'voxel') {
            return part;
        }
        const looks = isRow(faces) ? faces : {'*': faces};
        const surfs = scene?.surfs(part.id) ?? {};
        const names = scene ? Object.keys(surfs) : Object.keys(looks);
        const out: Record<string, Face> = {};
        for (const [key, look] of Object.entries(looks)) {
            const where = `parts[${i}].faces.${key}`;
            if (key !== '*' && !names.includes(key)) {
                errors.push(`${where}: this ${part.kind} has ${names.join(', ')}`);
                continue;
            }
            for (const name of key === '*' ? names.filter(one => !(one in looks)) : [key]) {
                const full: Row = isColour(look) ? {colour: look} : typeof look === 'string' ? {layers: [look]} : isRow(look) ? look : {};
                const layers = Array.isArray(full.layers) ? full.layers.map((layer, k) => layerOf(layer, `${where}.layers[${k}]`, surfs[name])).filter(layer => layer !== null) : [];
                out[name] = {...(isColour(full.colour) ? {colour: full.colour} : {}), ...(full.bare === true ? {bare: true} : {}), ...(layers.length ? {layers} : {})};
            }
        }
        return {...part, faces: out};
    });
    if (errors.length > 0) {
        return fail([...new Set(errors)]);
    }
    return cleanSolid({version: 1, parts: dressed})?.parts ?? [];
};
