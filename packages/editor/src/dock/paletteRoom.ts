/**
 * 屏幕上没有积木工作区时，停靠着的积木栏把地方让给旁边的编辑区。
 *
 * 判据是「有没有地方放积木」，不是「现在在哪个页签」：旁边另开着一个工作区、或者工作区浮成了窗口，
 * 积木栏就照常显示。让的只是内容，标题留在原位 —— 编辑区那排页签紧挨着它，整列消失的话页签会
 * 跟着左移，刚点完的位置就换了东西。
 *
 * 布局树一点不动，只是画法不同：积木栏的内容藏起来（尺寸不变，切回来不用重排），编辑区的内容往它
 * 那边伸过去。所以只在两组真的左右贴着、一样高的时候做；积木栏和别的面板叠在一组、或者没挨着编辑区，
 * 就照常显示。
 *
 * 点积木栏的标题可以展开、再收起，按编辑区当前页签的种类记在本机。设置里的「积木栏自动收起」可以整个关掉。
 */
import {useSyncExternalStore} from 'react';
import {getSettings, useSettings} from '@/settings';
import {DockGroup, DockLayout, DockNode, isGroup} from './model';
import {groupContextKind, kindOf, presentFloat} from './floatContext';

const KEY = 'gandi.paletteRoom';

let shown: Record<string, boolean> = (() => {
    try {
        const raw = JSON.parse(window.localStorage.getItem(KEY) ?? '{}');
        return raw && typeof raw === 'object' ? raw : {};
    } catch {
        return {};
    }
})();
const listeners = new Set<() => void>();

/** 用户在这个页签下要不要看到积木栏。 */
export const showPalette = (kind: string, on: boolean): void => {
    shown = {...shown, [kind]: on};
    try {
        window.localStorage.setItem(KEY, JSON.stringify(shown));
    } catch {
        // 存不下就只在这次会话里生效。
    }
    listeners.forEach(fn => fn());
};

export const usePaletteChoice = (): void => {
    useSettings();
    useSyncExternalStore(fn => {
        listeners.add(fn);
        return () => {
            listeners.delete(fn);
        };
    }, () => shown);
};

export interface PaletteRoom {
    /** 积木栏那一组。 */
    palette: string;
    /** 接收地方的编辑区那一组。 */
    editor: string;
    /** 两组之间的分隔条：哪个分栏的第几条。 */
    split: string;
    divider: number;
    /** 积木栏在编辑区的哪一边。 */
    side: 'left' | 'right';
    /** 编辑区当前页签的种类，展开 / 收起按它记。 */
    kind: string;
    /** 此刻真的让出来了；false 是用户在这个页签下点开过。 */
    given: boolean;
}

/** 有一组能放积木。工作区窗口正在看文件时不算，那里是代码编辑器。 */
const hasWorkspace = (node: DockNode): boolean =>
    (isGroup(node) ? groupContextKind(node) === 'blocks' : node.children.some(hasWorkspace));

const EDITORS = ['blocks', 'costumes', 'sounds', 'rig', 'tilemap'];
const isEditor = (group: DockGroup): boolean => group.panels.some(p => EDITORS.includes(kindOf(p)));
const isPalette = (group: DockGroup): boolean => group.panels.length === 1 && kindOf(group.active) === 'toolbox';

/** 一支最左 / 最右、和整支一样高的那一组；中间隔着上下分栏就没有。 */
const edgeOf = (node: DockNode, last: boolean): DockGroup | null => {
    if (isGroup(node)) {
        return node;
    }
    return node.direction === 'row' ? edgeOf(node.children[last ? node.children.length - 1 : 0], last) : null;
};

const pairIn = (node: DockNode): Omit<PaletteRoom, 'kind' | 'given'> & {group: DockGroup} | null => {
    if (isGroup(node)) {
        return null;
    }
    for (let i = 0; node.direction === 'row' && i + 1 < node.children.length; i++) {
        const left = edgeOf(node.children[i], true);
        const right = edgeOf(node.children[i + 1], false);
        if (left && right) {
            const at = {split: node.id, divider: i};
            if (isPalette(left) && isEditor(right)) {
                return {...at, palette: left.id, editor: right.id, side: 'left', group: right};
            }
            if (isPalette(right) && isEditor(left)) {
                return {...at, palette: right.id, editor: left.id, side: 'right', group: left};
            }
        }
    }
    for (const child of node.children) {
        const hit = pairIn(child);
        if (hit) {
            return hit;
        }
    }
    return null;
};

/** 积木栏此刻能不能让、让没让；用不上积木栏让位时是 null。 */
export const paletteRoom = (layout: DockLayout): PaletteRoom | null => {
    if (!getSettings().toolboxGiveWay || (layout.maximised && kindOf(layout.maximised) === 'toolbox')) {
        return null;
    }
    if (hasWorkspace(layout.root) || layout.floating.some(w => presentFloat(layout, w).mode !== 'hidden' &&
        (w.layout ? hasWorkspace(w.layout) : kindOf(w.active) === 'blocks'))) {
        return null;
    }
    const pair = pairIn(layout.root);
    if (!pair) {
        return null;
    }
    const {group, ...where} = pair;
    const kind = groupContextKind(group);
    return {...where, kind, given: shown[kind] !== true};
};
