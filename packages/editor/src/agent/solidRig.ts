/**
 * 立体.json：镜头倾斜时角色怎么摆，和它的立体造型。一个物体一份文件，按造型分开写：
 *   {"*": {stand: "lie"}, "木箱": {stand: "solid", shapes: [...]}}
 * "*" 是整个物体共用的，造型名是只属于那一张的。写回时没出现的造型清掉。
 * 规则在 VM 的 engine/camera/figures.js，形状在渲染器的 stage/shapes.js。
 */
import {unpackVoxels} from '@gandi3/render/src/stage/voxels.js';

export const SOLID_FILE = '立体.json'; // @i18n-ignore virtual path
export const SOLID_NS = 'solid';
export const SOLID_VERSION = 1;
const SHARED = '*';

type Row = Record<string, unknown>;

const STANDS = ['auto', 'stand', 'lie', 'solid'];
const NUMBERS: Record<string, string[]> = {
    box: ['w', 'd', 'h'], tube: ['r', 'r2', 'h', 'n'], roof: ['w', 'd', 'h', 'eave', 'thick'], stairs: ['w', 'd', 'h', 'n'],
    slope: ['w', 'd', 'h'], panel: ['w', 'h'], quad: [], slab: ['w', 'h', 'd'], lathe: ['w', 'h', 'n'], carve: ['w', 'd', 'h', 'round', 'hollow', 'rim'],
    voxel: ['w', 'd', 'h', 'size']
};
const FACES: Record<string, string[]> = {
    box: ['front', 'side', 'back', 'top'], tube: ['side', 'top'], roof: ['roof', 'gable', 'edge'], stairs: ['top', 'front', 'side'],
    slope: ['top'], panel: ['front'], quad: ['front'], slab: ['front', 'edge'], lathe: ['side', 'top'], carve: ['top', 'side', 'inside'], voxel: []
};
const FLAGS: Record<string, string> = {tube: 'inside', slab: 'lie', carve: 'both'};

export const SOLID_FIELDS = {
    '(key)': 'a costume name of this sprite, or "*" for every costume that has no entry of its own',
    stand: 'auto (default: solid costumes, 造型/<name>.solid.json, show their shapes, others stand) | stand (an upright picture) | lie (flat on the ground) | solid (built from the shapes below). Only visible while a gandiCamera camera is tilted; the flat view, coordinates and collisions stay the same.', // @i18n-ignore 路径是给智能体看的
    'shapes[]': 'Older projects only; make new solid things as a costume 造型/<name>.solid.json (gandi guide solid). {type, x, y, z, angle, sizes, faces}. Origin = the sprite position on the ground, x right, y away from the viewer (north), z up, stage units. x y is the middle of the front bottom edge (centre for tube).', // @i18n-ignore 同上
    'shapes[].type': 'box {w,d,h; faces front side back top} | tube {r, r2 top radius, h, n sides, inside: true to see the inner wall; faces side top} | roof {w,d,h ridge height, eave, thick, along: "x" ridge left-right or "y" front-back; faces roof gable edge} | stairs {w,d,h,n steps; faces top front side; can be walked up} | slope {w,d,h rise} | panel {w,h, one upright sheet} | quad {points: [top-left, top-right, bottom-left, bottom-right] each [x,y,z]}. Three types take their outline from the transparent edge of a costume (pixel art keeps square pixels, vector art gets smooth curves): slab {w,h picture size, d thickness, lie: true to lay it flat; faces front = the drawing, edge optional} | lathe {w diameter, h, n; faces side = the drawing spun around its vertical middle, top} | carve {w,d,h, round 0-1 how rounded the bottom is, both: true rounds the top too, hollow 0-0.95 how deep it is dug out, rim edge thickness; faces top = drawing seen from above, side = drawing seen from the side, inside}. voxel {w,d,h = how many cells (max 128 each), size = stage units per cell (use the pixel size of the sprite, usually 1), palette: ["#rrggbb", ...], cells: text; no faces}. cells lists every cell from the bottom layer up, each layer front to back, each row left to right, as count + letter: "." empty, A first palette colour, B second; count 1 is left out, e.g. "3.2AB". Best for pixel art: generate it with a script.',
    'shapes[].faces': '{face name: costume name, or {costume, glow: costume that shines, glowAt: "always"|"dark" (dark = windows that light up at night), fit: "stretch"|"repeat", rect: [x,y,w,h] part of the costume} or {color: "#rrggbb"}}. A missing face borrows another one; top borrows only a colour.'
};

const isRecord = (value: unknown): value is Row => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const isPoint = (value: unknown): boolean => Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);

const checkShape = (shape: unknown, at: string, costumes: Set<string>): string[] => {
    if (!isRecord(shape)) return [`${at}: must be an object`];
    const type = String(shape.type);
    if (!NUMBERS[type]) return [`${at}.type: "${type}" is not one of ${Object.keys(NUMBERS).join(', ')}`];
    const errors: string[] = [];
    const sizes = new Set(['x', 'y', 'z', 'angle', ...NUMBERS[type]]);
    for (const [key, value] of Object.entries(shape)) {
        if (sizes.has(key)) {
            if (!Number.isFinite(value)) errors.push(`${at}.${key}: expected number`);
        } else if (key === 'along' && type === 'roof') {
            if (value !== 'x' && value !== 'y') errors.push(`${at}.along: use "x" or "y"`);
        } else if (key === 'points' && type === 'quad') {
            if (!Array.isArray(value) || value.length !== 4 || !value.every(isPoint)) errors.push(`${at}.points: four [x, y, z] points`);
        } else if (type === 'voxel' && (key === 'palette' || key === 'cells')) {
            continue;
        } else if (key !== 'type' && key !== 'faces' && key !== 'name' && key !== FLAGS[type]) errors.push(`${at}.${key}: unknown field for ${type}`);
    }
    if (type === 'quad' && !shape.points) errors.push(`${at}.points: four [x, y, z] points`);
    if (type === 'voxel') {
        const {palette} = shape;
        if (!Array.isArray(palette) || !palette.every(color => /^#[0-9a-f]{6}$/i.test(String(color)))) return [...errors, `${at}.palette: a list of "#rrggbb" colours`];
        const {problem} = unpackVoxels(shape as never);
        return problem ? [...errors, `${at}.cells: ${problem}`] : errors;
    }
    const faces = isRecord(shape.faces) ? shape.faces : {};
    if (Object.keys(faces).length === 0) errors.push(`${at}.faces: give at least one of ${FACES[type].join(', ')}`);
    for (const [name, face] of Object.entries(faces)) {
        if (!FACES[type].includes(name)) errors.push(`${at}.faces.${name}: ${type} has ${FACES[type].join(', ')}`);
        const full = typeof face === 'string' ? {costume: face} : face;
        if (!isRecord(full)) {
            errors.push(`${at}.faces.${name}: expected a costume name or an object`);
            continue;
        }
        if (full.color !== undefined) {
            if (!/^#[0-9a-f]{6}$/i.test(String(full.color))) errors.push(`${at}.faces.${name}.color: use "#rrggbb"`);
            continue;
        }
        for (const key of ['costume', 'glow']) {
            const costume = full[key];
            if ((key === 'costume' || costume !== undefined) && !costumes.has(String(costume))) errors.push(`${at}.faces.${name}.${key}: no costume named ${String(costume)}`);
        }
        if (full.glowAt !== undefined && full.glowAt !== 'always' && full.glowAt !== 'dark') errors.push(`${at}.faces.${name}.glowAt: use "always" or "dark"`);
        if (full.fit !== undefined && full.fit !== 'stretch' && full.fit !== 'repeat') errors.push(`${at}.faces.${name}.fit: use "stretch" or "repeat"`);
        if (full.rect !== undefined && !(Array.isArray(full.rect) && full.rect.length === 4 && full.rect.every(Number.isFinite))) errors.push(`${at}.faces.${name}.rect: [x, y, w, h]`);
    }
    return errors;
};

/** 整份检查，返回错误列表。names 是这个物体的造型全名，costumes 是整个角色能拿来贴图的名字。 */
export const checkSolid = (value: unknown, names: string[], costumes: Set<string>): string[] => {
    if (!isRecord(value)) return [`${SOLID_FILE} holds {"costume name or *": {stand, shapes}}`];
    return Object.entries(value).flatMap(([name, row]) => {
        if (name !== SHARED && !names.includes(name)) return [`${name}: no such costume in this object (known: ${names.slice(0, 20).join(', ')})`];
        if (!isRecord(row)) return [`${name}: must be an object`];
        const errors = Object.keys(row).filter(key => !['stand', 'shapes', 'v'].includes(key)).map(key => `${name}.${key}: unknown field (known: stand, shapes)`);
        if (row.stand !== undefined && !STANDS.includes(String(row.stand))) errors.push(`${name}.stand: use ${STANDS.join(', ')}`);
        if (row.shapes === undefined) return row.stand === 'solid' && name !== SHARED ? [...errors, `${name}.shapes: a solid needs shapes`] : errors;
        if (!Array.isArray(row.shapes)) return [...errors, `${name}.shapes: expected a list`];
        return [...errors, ...row.shapes.flatMap((shape, i) => checkShape(shape, `${name}.shapes[${i}]`, costumes))];
    });
};

/** 读出来的样子：只列设过的。 */
export const solidValue = (read: (name: string | null) => Row | undefined, names: string[]): Row => {
    const out: Row = {};
    for (const name of [null, ...names]) {
        const row = read(name);
        if (!row || (row.stand === undefined && row.shapes === undefined)) continue;
        const {v: _v, ...rest} = row;
        out[name ?? SHARED] = rest;
    }
    return out;
};

export const solidRow = (value: Row, name: string | null): Row | undefined => value[name ?? SHARED] as Row | undefined;
