import * as reg from './registry';
import type {SectionDef} from './types';
import {tm} from '@/i18n';
import {engine} from '@/vm/engine';

/**
 * 「镜头倾斜时」一节：这张造型立着、贴在地上，还是用立体造型。画在碰撞页的右栏顶上（那里已经会按
 * 「整个角色 / 一组 / 只这张造型」逐层覆盖），作品里装了相机才有。
 *
 * 存在角色的 data.solid.stand，规则在 VM 的 engine/camera/figures.js：没设过时，带着立体造型的造型就是立体，别的立着。
 */
const NS = 'solid';
const VERSION = 1;
const PLUGIN = 'builtin.stand';

export const installStandSection = (): (() => void) => {
    let off: (() => void) | null = null;
    const {runtime} = engine.vm;
    const check = (): void => {
        // 编辑器预览也会用到 runtime.camera，要看扩展装没装
        if (!engine.vm.extensionManager.isExtensionLoaded('gandiCamera') || off) {
            return;
        }
        off = reg.addObjectSection(PLUGIN, {
            id: NS, title: tm('镜头倾斜时'), page: 'collision', layered: true, version: VERSION, defaults: {stand: 'auto'},
            rows: [{kind: 'seg', key: 'stand', wide: true, options: [
                {value: 'auto', label: tm('自动'), title: tm('立体造型显示成立体，其他造型立着')}, {value: 'stand', label: tm('立着'), title: tm('一张立起来的图')},
                {value: 'lie', label: tm('贴地'), title: tm('平铺在地面上')}
            ]}]
        } as SectionDef);
    };
    check();
    runtime.on('EXTENSION_ADDED', check);
    return () => {
        runtime.off('EXTENSION_ADDED', check);
        off?.();
    };
};
