import type {V3} from '../model/geometry';
import {Corner, Decode, Model, Nearby, Pictures, Skin, TriMesh, hexOf} from './trimesh';
import {t} from '@/i18n/core';

/** 读 .obj（Wavefront）和旁边的 .mtl。y 朝上，z 朝着人；贴图坐标从左下角算起。 */

/** 有的软件按系统编码写名字，不是 UTF-8 就当中文系统的。 */
const textOf = (bytes: Uint8Array): string => {
    const mark = (bytes[0] << 8) | bytes[1];
    if (mark === 0xfeff || mark === 0xfffe) {
        return new TextDecoder(mark === 0xfeff ? 'utf-16be' : 'utf-16le').decode(bytes);
    }
    try {
        return new TextDecoder('utf-8', {fatal: true}).decode(bytes);
    } catch {
        return new TextDecoder('gbk').decode(bytes);
    }
};
/** 一行一条，行尾的反斜杠接着下一行。 */
const linesOf = (bytes: Uint8Array): Array<[string, string]> => textOf(bytes).replace(/\\\r?\n/g, ' ').split(/\r?\n/).flatMap(line => {
    const got = /^\s*([^\s#]\S*)(?:\s+(.*?))?\s*$/.exec(line);
    return got ? [[got[1], got[2] ?? ''] as [string, string]] : [];
});
const numbers = (text: string): number[] => text.split(/\s+/).filter(Boolean).map(Number);

interface Material {colour: number[]; picture?: string; relief?: string; reliefScale: number; glow?: string}
/** 贴图那一行前面可以有参数，后面的都是文件名，名字里可以有空格。 */
const fileOf = (text: string): {path: string; bump: number} => {
    let rest = text;
    let bump = 1;
    for (let got; (got = /^-(\w+)\s+/.exec(rest));) {
        rest = rest.slice(got[0].length);
        const values = /^(?:(?:-?[\d.]+(?:e[-+]?\d+)?|on|off|[rgbmlz]|sphere|cube_\w+)\s+)+/i.exec(rest)?.[0] ?? '';
        bump = got[1] === 'bm' ? Number(values.trim()) || 1 : bump;
        rest = rest.slice(values.length);
    }
    return {path: rest.trim(), bump};
};
const readMtl = (bytes: Uint8Array, into: Map<string, Material>): void => {
    let now: Material | null = null;
    for (const [word, rest] of linesOf(bytes)) {
        if (word === 'newmtl') {
            now = {colour: [1, 1, 1], reliefScale: 1};
            into.set(rest, now);
        } else if (now) {
            const {path, bump} = /^(map_|bump|norm)/i.test(word) ? fileOf(rest) : {path: '', bump: 1};
            switch (word.toLowerCase()) {
                case 'kd': now.colour = numbers(rest); break;
                case 'map_kd': now.picture = path; break;
                case 'map_ke': now.glow = path; break;
                case 'norm': case 'map_bump': case 'bump':
                    now.relief = path;
                    now.reliefScale = bump;
                    break;
            }
        }
    }
};

export const readObj = async (file: Uint8Array, nearby: Nearby, decode: Decode): Promise<Model> => {
    const spots: V3[] = [];
    const spreads: Array<[number, number]> = [];
    const facings: V3[] = [];
    const polygons: Array<{skin: number; corners: Corner[]}> = [];
    const names: string[] = [];
    const libraries: string[] = [];
    let skin = -1;
    const wear = (name: string): void => {
        skin = names.indexOf(name);
        if (skin < 0) {
            skin = names.push(name) - 1;
        }
    };
    for (const [word, rest] of linesOf(file)) {
        if (word === 'v') {
            const [x, y, z] = numbers(rest);
            spots.push([x, -z, y]);
        } else if (word === 'vn') {
            const [x, y, z] = numbers(rest);
            facings.push([x, -z, y]);
        } else if (word === 'vt') {
            const [u, v = 0] = numbers(rest);
            spreads.push([u, 1 - v]);
        } else if (word === 'usemtl') {
            wear(rest);
        } else if (word === 'mtllib') {
            libraries.push(rest);
        } else if (word === 'f') {
            if (skin < 0) {
                wear('');
            }
            const corners = rest.split(/\s+/).filter(Boolean).map((one): Corner => {
                // 负的从后往前数
                const [a, b, c] = one.split('/').map(Number);
                const pick = <T>(list: T[], i: number | undefined): T | undefined => (i ? list[i > 0 ? i - 1 : list.length + i] : undefined);
                const p = pick(spots, a);
                if (!p) {
                    throw new Error(t('文件不完整，或不是 .obj 模型'));
                }
                const [u, v] = pick(spreads, b) ?? [0, 0];
                return {p, n: pick(facings, c) ?? null, u, v};
            });
            if (corners.length > 2) {
                polygons.push({skin, corners});
            }
        }
    }

    const materials = new Map<string, Material>();
    const missing: string[] = [];
    for (const path of libraries) {
        // 一行里可以写几个文件，也可能是一个带空格的名字
        const whole = await nearby(path);
        const parts = whole ? [whole] : await Promise.all(path.split(/\s+/).map(nearby));
        const found = parts.filter((bytes): bytes is Uint8Array => bytes !== null);
        found.forEach(bytes => readMtl(bytes, materials));
        if (found.length === 0) {
            missing.push(path.split(/[\\/]/).pop() ?? path);
        }
    }
    const pictures = new Pictures(nearby, decode);
    const skins = await Promise.all(names.map(async (name): Promise<Skin> => {
        const {colour, picture, relief, reliefScale, glow} = materials.get(name) ?? {colour: [1, 1, 1], reliefScale: 1} as Material;
        const [own, bumps, lit] = [picture ? await pictures.take(picture) : undefined, relief ? await pictures.take(relief) : undefined, glow ? await pictures.take(glow) : undefined];
        return {name, colour: hexOf(colour), picture: own, relief: bumps, reliefScale, glow: lit, bare: pictures.bare(own)};
    }));
    const mesh = new TriMesh();
    for (const {skin: index, corners} of polygons) {
        mesh.face(index, corners, skins[index].bare);
    }
    return mesh.finish(index => skins[index], pictures.images, [...missing, ...pictures.missing]);
};
