import {Face, GROUND, Kind, Layer, Part, Poly, Surf, V3, add, boxOf, cross, dot, isCarvable, isRound, scaled, sub} from './geometry';
import type {Picture} from '../io/pictures';

/** 对形体的改动。都是纯函数，改一次得到新的一份，撤销只要留着旧的。 */

export const COLOURS = ['#c9cdd6', '#8d93a1', '#b98b5e', '#7a4f35', '#d2604f', '#e6b450', '#6fa86a', '#4f8fc9', '#6c5fa8', '#f1ead9'];
/** 挖出来的里面默认暗一点，看得出是凹进去的。 */
export const INSIDE = '#4a4652';

let serial = 0;
export const newId = (): string => `p${Date.now().toString(36)}${(serial++).toString(36)}`;
export const makePart = (kind: Kind, name: string, more: Partial<Part> = {}): Part => ({
    id: newId(), name, kind, at: [0, 0, 0], axes: GROUND, size: [40, 40, 40], sides: 24, taper: 1, colour: COLOURS[0], faces: {}, ...more
});
export const round = (n: number, step: number): number => Math.round(Math.round(n / step) * step * 1e4) / 1e4;

/** 这个面能不能往里掏空（四周留一圈壁）。 */
export const canHollow = (part: Part, face: string): boolean => !part.cut && isCarvable(part.kind) &&
    ((part.kind === 'box' && face !== 'bottom') || (face === 'top' && (part.kind === 'cylinder' || part.kind === 'outline')));
/** 掏空的这个面：两边多宽、往里多深。 */
export const spanOf = ({size: [w, d, h]}: Part, face: string): {across: number; deep: number} =>
    (face === 'top' || face === 'bottom' ? {across: Math.min(w, d), deep: h} :
        face === 'front' || face === 'back' ? {across: Math.min(w, h), deep: d} : {across: Math.min(d, h), deep: w});
export const wallFor = (part: Part, face: string): number => Math.max(1, Math.round(spanOf(part, face).across * 0.12));

/** 选中的，连同挖在它们身上的坑。 */
export const withCuts = (parts: Part[], ids: string[]): Set<string> => new Set(parts.filter(({id, cut}) => ids.includes(id) || (cut && ids.includes(cut))).map(({id}) => id));
/** 选中的一起挪、一起转。 */
export const carry = (parts: Part[], ids: string[], move: (p: V3) => V3, turn?: (v: V3) => V3): Part[] => {
    const all = withCuts(parts, ids);
    return parts.map(part => (all.has(part.id) ? {...part, at: move(part.at), axes: turn ? part.axes.map(turn) as Part['axes'] : part.axes} : part));
};
/** 绕 axis 转 angle 弧度。 */
export const spin = (axis: V3, angle: number) => (v: V3): V3 => {
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    return add(add(scaled(v, c), cross(axis, v), s), axis, dot(axis, v) * (1 - c)).map(n => Math.round(n * 1e6) / 1e6) as V3;
};
export const remove = (parts: Part[], ids: string[]): Part[] => {
    const gone = withCuts(parts, ids);
    return parts.filter(({id}) => !gone.has(id));
};

export const duplicate = (parts: Part[], ids: string[], by: V3): {parts: Part[]; ids: string[]} => {
    const names = new Map([...withCuts(parts, ids)].map(id => [id, newId()]));
    const copies = parts.filter(({id}) => names.has(id)).map(part => ({
        ...part, id: names.get(part.id) as string, at: add(part.at, by), ...(part.cut ? {cut: names.get(part.cut) ?? part.cut} : {})
    }));
    return {parts: [...parts, ...copies], ids: ids.flatMap(id => names.get(id) ?? [])};
};

/** 换大小。轮廓跟着缩放。 */
export const resized = (part: Part, size: V3): Part => ({
    ...part, size, ...(part.path ? {path: part.path.map(([x, y]) => [x * size[0] / part.size[0], y * size[1] / part.size[1]] as [number, number])} : {})
});

/**
 * 拖住一侧拉，对面那侧不动。dir 是形体自己的哪个方向（2 是高），side 是哪一头。
 * even 是两边一起，one 是只改这一个方向（圆的、导入的模型平时整个一起变）。
 */
export const stretch = (parts: Part[], id: string, dir: number, side: number, by: number, {even, one}: {even: boolean; one: boolean}): Part[] => {
    const part = parts.find(p => p.id === id);
    if (!part) {
        return parts;
    }
    if (part.wall !== undefined && dir < 2) {
        const body = parts.find(p => p.id === part.cut);
        const most = body ? (spanOf(body, part.on ?? 'top').across / 2) - 1 : Infinity;
        return parts.map(p => (p.id === id ? {...p, wall: Math.max(1, Math.min(most, (part.wall as number) - by))} : p));
    }
    const whole = part.kind === 'voxel' || (part.kind === 'mesh' && !one);
    const both = dir < 2 && (even || whole || isRound(part.kind));
    const grown = Math.max(1, part.size[dir] + (by * (both ? 2 : 1)));
    const real = (grown - part.size[dir]) / (both ? 2 : 1);
    const k = grown / part.size[dir];
    const size = part.size.map((n, i) => (
        i === dir ? grown : whole || (part.kind === 'sphere' && !one && dir < 2) || (isRound(part.kind) && !one && dir < 2 && i < 2) ? Math.max(1, n * k) : n
    )) as V3;
    const next = {...resized(part, size), at: dir === 2 || both ? part.at : add(part.at, part.axes[dir], (side * real) / 2)};
    return parts.map(p => {
        if (p.id === id) {
            return next;
        }
        if (p.cut !== id || p.wall !== undefined) {
            return p;
        }
        // 开在这一侧面上的洞跟着这一侧走
        const along = dot(sub(p.at, part.at), part.axes[dir]);
        const edge = dir === 2 ? part.size[2] : (side * part.size[dir]) / 2;
        return Math.abs(along - edge) < 0.6 ? {...p, at: add(p.at, part.axes[dir], dir === 2 ? real : side * real)} : p;
    });
};

// ---- 贴图

/** 改一个形体的一个面，face 是 null 就是全部的面。 */
export const setFaces = (parts: Part[], id: string, names: string[], change: (face: Face, name: string) => Face): Part[] => parts.map(part => (part.id === id ?
    {...part, faces: {...part.faces, ...Object.fromEntries(names.map(name => [name, change(part.faces[name] ?? {}, name)]))}} : part));
export const setLayer = (parts: Part[], id: string, face: string, at: number, change: (layer: Layer) => Layer): Part[] =>
    setFaces(parts, id, [face], old => ({...old, layers: old.layers?.map((layer, i) => (i === at ? change(layer) : layer))}));

/** 图拖到面上先怎么摆：能当整面用就撑满，花纹平铺，带透明的当贴纸贴在松手的地方。 */
export const firstLayer = (picture: Picture, surf: Surf, u: number, v: number): Layer => {
    const [kx, ky] = [surf.W / picture.width, surf.H / picture.height];
    const layer: Layer = {costume: picture.id, x: 0, y: 0, sx: 1, sy: 1, r: 0};
    const near = (k: number): boolean => k > 0.6 && k < 1.7;
    if (surf.mapped || (near(kx) && near(ky))) {
        return {...layer, base: true, sx: kx, sy: ky, ...(surf.mapped ? {repeat: true} : {})};
    }
    if (picture.cover > 0.97) {
        // 圆的侧面上转一圈正好是整数张，接缝对得上
        const turns = surf.curved ? Math.max(1, Math.round(kx)) : 0;
        return {...layer, base: true, repeat: true, ...(turns ? {sx: kx / turns, sy: kx / turns} : {})};
    }
    const k = Math.min(1, (surf.W * (surf.curved ? 0.45 : 0.95)) / picture.width, (surf.H * (surf.curved ? 0.6 : 0.95)) / picture.height);
    return {...layer, sx: k, sy: k, x: u - (surf.W / 2), y: v - (surf.H / 2)};
};
/** 底图换底图，贴纸叠上去。at 是新的那张在第几层。 */
export const putLayer = (face: Face, layer: Layer): {face: Face; at: number} => {
    const old = face.layers ?? [];
    const layers = layer.base ? [layer, ...old.filter(({base}) => !base)] : [...old, layer];
    return {face: {...face, layers}, at: layer.base ? 0 : layers.length - 1};
};
/** 这一点上最上面的是第几张贴图，没有是 -1。 */
export const layerAt = (face: Face | undefined, pictures: Map<string, Picture>, surf: Surf, u: number, v: number): number => {
    const layers = face?.layers ?? [];
    for (let i = layers.length - 1; i >= 0; i--) {
        const {costume, x, y, sx, sy, r, repeat} = layers[i];
        const picture = pictures.get(costume);
        if (!picture) {
            continue;
        }
        const angle = (-r * Math.PI) / 180;
        let a = u - (surf.W / 2) - x;
        const b = v - (surf.H / 2) - y;
        if (surf.curved) {
            a -= Math.round(a / surf.W) * surf.W;
        }
        const [px, py] = [(a * Math.cos(angle)) - (b * Math.sin(angle)), (a * Math.sin(angle)) + (b * Math.cos(angle))];
        if (repeat || (Math.abs(px) <= Math.abs(picture.width * sx) / 2 && Math.abs(py) <= Math.abs(picture.height * sy) / 2)) {
            return i;
        }
    }
    return -1;
};
/** 贴图四个角在展平图上的位置。 */
export const cornersOf = ({x, y, sx, sy, r}: Layer, picture: Picture, surf: Surf): Array<[number, number]> => {
    const [c, s] = [Math.cos((r * Math.PI) / 180), Math.sin((r * Math.PI) / 180)];
    return ([[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] as const).map(([px, py]) => {
        const [a, b] = [px * picture.width * sx, py * picture.height * sy];
        return [(surf.W / 2) + x + (a * c) - (b * s), (surf.H / 2) + y + (a * s) + (b * c)];
    });
};

// ---- 占地

/** 平面上一堆点的凸包，逆时针。 */
const hull = (points: Array<[number, number]>): Array<[number, number]> => {
    const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const half = (list: Array<[number, number]>): Array<[number, number]> => {
        const out: Array<[number, number]> = [];
        for (const p of list) {
            while (out.length > 1) {
                const [a, b] = [out[out.length - 2], out[out.length - 1]];
                if (((b[0] - a[0]) * (p[1] - a[1])) - ((b[1] - a[1]) * (p[0] - a[0])) > 1e-6) {
                    break;
                }
                out.pop();
            }
            out.push(p);
        }
        return out.slice(0, -1);
    };
    return [...half(sorted), ...half(sorted.reverse())];
};
/** 离地多高以内算是站在地上的。 */
const LOW = 6;
/** 站在地上的每个形体占哪一块地，坐标 y 往里。落在别的里面的不另算；斜坡走得上去，不算。 */
export const footprints = (parts: Part[], polys: Poly[]): Array<Array<[number, number]>> => {
    const rings: Array<Array<[number, number]>> = [];
    for (const part of parts) {
        if (part.cut || part.hidden || part.kind === 'wedge') {
            continue;
        }
        for (const flip of [false, true]) {
            const own = polys.filter(poly => poly.part === part.id && poly.flip === flip);
            const box = boxOf(own);
            if (box && box.min[2] < LOW) {
                const low = own.flatMap(({v}) => v.map(({p}) => p)).filter(p => p[2] < box.min[2] + LOW);
                const ring = hull(low.map(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]));
                if (ring.length > 2) {
                    rings.push(ring);
                }
            }
        }
    }
    const inside = (p: [number, number], ring: Array<[number, number]>): boolean => ring.every((a, i) => {
        const b = ring[(i + 1) % ring.length];
        return ((b[0] - a[0]) * (p[1] - a[1])) - ((b[1] - a[1]) * (p[0] - a[0])) >= -0.01;
    });
    return rings.filter((ring, i) => !rings.some((other, k) => k !== i && ring.every(p => inside(p, other)) && (!other.every(p => inside(p, ring)) || k < i)));
};
