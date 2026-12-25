import type {SolidSession} from '../ui/session';
import {Costume, partsOf, solidWith, writePicture} from './costume';
import {canEdit} from '@/collab/session';
import {t} from '@/i18n/core';
import {toast} from '@/ui/toast';
import {engine, targetById} from '@/vm/engine';

/**
 * 把会话写回造型。形体每定一步当场写，舞台跟着变；造型平时的那张图停手后再重画。
 * 别处（协作、CLI、版本历史）换了这张造型的形体，会话跟着换。
 */

const SETTLE_MS = 500;

export class SolidKeeper {
    private saved: SolidSession['parts'];
    /** 造型上现在的那份形体，靠引用认是不是自己写的。 */
    solid: unknown;
    private drawn: {parts: SolidSession['parts']; pictures: SolidSession['pictures']};
    private timer = 0;
    private readonly stop: () => void;

    constructor (readonly targetId: string, readonly costumeId: string, private readonly session: SolidSession) {
        this.saved = session.parts;
        this.solid = this.costume?.solid;
        this.drawn = {parts: session.parts, pictures: session.pictures};
        const unwatch = session.onState(() => this.changed());
        const {vm} = engine;
        const outside = (id: string): void => {
            if (id === targetId) {
                this.outside();
            }
        };
        vm.on('SOLID_REPLACED', outside);
        vm.runtime.on('TARGET_COSTUME_CHANGED', outside);
        this.stop = () => {
            unwatch();
            vm.off('SOLID_REPLACED', outside);
            vm.runtime.off('TARGET_COSTUME_CHANGED', outside);
        };
    }

    private get costume (): Costume | null {
        const target = targetById(this.targetId);
        return target?.getCostumes()[target.getCostumeIndexById(this.costumeId)] ?? null;
    }
    get dirty (): boolean {
        return this.timer !== 0;
    }

    private changed (): void {
        const {session} = this;
        if (session.parts !== this.saved) {
            this.saved = session.parts;
            if (!this.costume || !canEdit('edit.costumes')) {
                return;
            }
            const solid = solidWith(session.parts);
            this.solid = solid;
            engine.vm.updateSolidById(this.targetId, this.costumeId, solid);
        }
        // 第一次读完图不算改动：打开看一眼不该改作品
        if (this.drawn.pictures.size === 0 && this.drawn.parts === session.parts) {
            this.drawn = {parts: session.parts, pictures: session.pictures};
        }
        if (session.parts !== this.drawn.parts || session.pictures !== this.drawn.pictures) {
            this.drawn = {parts: session.parts, pictures: session.pictures};
            this.later();
        }
    }
    /** 手上正拖着东西就再等等：画图、存图要卡一下。 */
    private later (): void {
        window.clearTimeout(this.timer);
        this.timer = window.setTimeout(() => (this.session.gesture ? this.later() : this.flush()), SETTLE_MS);
    }

    /** 图现在就画好存进去。 */
    flush (): void {
        if (!this.timer) {
            return;
        }
        window.clearTimeout(this.timer);
        this.timer = 0;
        if (!this.costume || !canEdit('edit.costumes')) {
            return;
        }
        try {
            writePicture(this.targetId, this.costumeId, this.session.parts, this.session.pictures, this.session.still);
        } catch (error) {
            toast.error(t('保存失败：{message}', {message: (error as Error).message}));
        }
    }

    private outside (): void {
        const {costume} = this;
        if (!costume?.solid || costume.solid === this.solid) {
            return;
        }
        const same = JSON.stringify(costume.solid) === JSON.stringify(this.solid);
        this.solid = costume.solid;
        if (same) {
            // 只是图换了一张（协作里别人那边重画的），形体没动，撤销记录留着
            return;
        }
        const parts = partsOf(costume);
        this.saved = parts;
        this.drawn = {...this.drawn, parts};
        this.session.replace(parts);
    }

    dispose (): void {
        this.flush();
        this.stop();
    }
}
