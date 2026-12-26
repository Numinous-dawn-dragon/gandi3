import type {Box} from '../model/geometry';
import {canEdit} from '@/collab/session';
import {t} from '@/i18n/core';
import {engine, targetById} from '@/vm/engine';

/**
 * 在舞台上看：借用舞台的镜头斜着看这个角色，不改作品，运行作品时自动收起。
 * 作品自己要斜着看，得有「相机」扩展的积木，putTilt 替作者放好。
 */

/** 俯角 38 度，HD-2D 作品常用的样子。 */
const TILT = 52;

const KEY = 'gandi3.solid.onStage';
let shown = ((): boolean => {
    try {
        return window.localStorage.getItem(KEY) !== 'off';
    } catch {
        return true;
    }
})();
const listeners = new Set<() => void>();
export const onStage = (): boolean => shown;
export const watchOnStage = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
};
export const setOnStage = (on: boolean): void => {
    shown = on;
    try {
        window.localStorage.setItem(KEY, on ? 'on' : 'off');
    } catch {
        // 记不住就只管这一次
    }
    listeners.forEach(listener => listener());
};

export const peekStage = (targetId: string, box: Box | null): void => {
    const target = targetById(targetId);
    const {runtime} = engine.vm;
    // 作品在运行时镜头归作品
    if (!target || runtime._nonMonitorThreadCount > 0) {
        return;
    }
    const k = (target.size ?? 100) / 100;
    const [w, d, h] = box ? [0, 1, 2].map(i => (box.max[i] - box.min[i]) * k) : [100, 100, 60];
    const stage = runtime.stageHeight || 360;
    // 小东西凑近看，大的退远，整个都在画面里
    const zoom = Math.max(0.3, Math.min(4, (stage * 0.68) / Math.max((h * 0.8) + (d * 0.62), w * 0.6, 20)));
    runtime.peekCamera({x: target.x, y: target.y, z: box ? ((box.min[2] + box.max[2]) / 2) * k : 0, zoom, tilt: TILT});
};
export const unpeekStage = (): void => engine.vm.runtime.peekCamera?.(null);

/** 编辑器开着时舞台跟着看这个角色，运行时让开，停了再回来。返回收起。 */
export const followOnStage = (show: () => void): (() => void) => {
    const {runtime} = engine.vm;
    let timer = 0;
    // 停止时相机自己也要清一遍，等它清完
    const again = (): void => {
        window.clearTimeout(timer);
        timer = window.setTimeout(show, 60);
    };
    runtime.on('PROJECT_RUN_START', unpeekStage);
    runtime.on('PROJECT_RUN_STOP', again);
    runtime.on('PROJECT_STOP_ALL', again);
    show();
    return () => {
        window.clearTimeout(timer);
        runtime.off('PROJECT_RUN_START', unpeekStage);
        runtime.off('PROJECT_RUN_STOP', again);
        runtime.off('PROJECT_STOP_ALL', again);
        unpeekStage();
    };
};

/** 作品里有没有让镜头倾斜的积木。 */
export const tiltsAlready = (): boolean => (engine.vm.runtime.targets as Array<{blocks?: {_blocks?: Record<string, {opcode?: string}>}}>)
    .some(({blocks}) => Object.values(blocks?._blocks ?? {}).some(block => block?.opcode === 'gandiCamera_lean'));

/** 在这个角色里放「当绿旗被点击 → 镜头倾斜」。没装相机扩展先装上。 */
export const putTilt = async (targetId: string): Promise<void> => {
    const {vm} = engine;
    const target = vm.runtime.getTargetById(targetId);
    if (!target || !canEdit('edit.blocks')) {
        throw new Error(t('现在不能修改这个角色的积木'));
    }
    if (!vm.extensionManager.isExtensionLoaded('gandiCamera')) {
        await vm.extensionManager.loadExtensionURL('gandiCamera');
    }
    // 摆在现有积木的右边
    const tops = (Object.values(target.blocks._blocks ?? {}) as Array<{topLevel?: boolean; x?: number; y?: number}>).filter(block => block?.topLevel);
    const x = tops.length ? Math.max(...tops.map(block => Number(block.x) || 0)) + 320 : 40;
    const y = tops.length ? Math.min(...tops.map(block => Number(block.y) || 0)) : 40;
    const number = (name: string, n: number): string => `<value name="${name}"><shadow type="math_number"><field name="NUM">${n}</field></shadow></value>`;
    const dom = new DOMParser().parseFromString(
        `<block type="event_whenflagclicked" x="${x}" y="${y}"><next><block type="gandiCamera_lean">${number('SECONDS', 0)}${number('TILT', TILT)}</block></next></block>`, 'text/xml');
    await vm.shareBlocksToTarget(vm.xmlAdapter(dom.documentElement), targetId);
    vm.refreshWorkspace?.();
};
