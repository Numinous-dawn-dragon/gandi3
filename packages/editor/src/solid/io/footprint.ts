import {footprints} from '../model/edit';
import type {Part, Poly} from '../model/geometry';
import {HULL_DEFAULTS, HULL_NS, HULL_VERSION} from '@/engine/pages/collision/register.js';
import * as objects from '@/engine/objects';
import {t} from '@/i18n';
import {costumeKey} from '@/vm/displayName';
import {targetById} from '@/vm/engine';

/** 占地碰撞：把站在地上的部分变成这张造型的碰撞体。靠名字认出自己生成的，重新生成时只换这些，手画的不动。 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const ownerOf = (targetId: string, costumeId: string): Any => {
    const target = targetById(targetId);
    const costume = target?.getCostumes()[target.getCostumeIndexById(costumeId)];
    return costume ? objects.objectById(targetId, objects.costumeScope(costumeKey(costume))) : null;
};
const isOurs = (item: Any): boolean => String(item.name ?? '').startsWith(t('占地'));

export const countFootprints = (targetId: string, costumeId: string): number => (ownerOf(targetId, costumeId)?.items(HULL_NS) ?? []).filter(isOurs).length;

/** 返回生成了几件。 */
export const makeFootprints = (targetId: string, costumeId: string, parts: Part[], polys: Poly[]): number => {
    const owner = ownerOf(targetId, costumeId);
    if (!owner) {
        return 0;
    }
    const rings = footprints(parts, polys);
    objects.transaction(t('生成占地碰撞'), () => {
        for (const item of owner.items(HULL_NS).filter(isOurs)) {
            owner.removeItem(HULL_NS, item.id);
        }
        for (const ring of rings) {
            // 碰撞体的 y 往下，立体造型的 y 往里（往上）
            owner.addItem(HULL_NS, {...HULL_DEFAULTS, v: HULL_VERSION, source: 'polygon', polygon: ring.map(([x, y]) => [x, -y])}, t('占地'));
        }
    });
    return rings.length;
};
