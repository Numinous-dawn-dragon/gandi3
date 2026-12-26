/**
 * 面板摆在哪。
 *
 * 每一块面板都在且只在一个地方：左栏、右栏、浮在画布上，或者收成顶栏上的一颗图标。几块可以叠成一组，用标签切换。
 * 「工具设置」还可以平铺在顶栏里（top）。这里只有数据和规则，不碰界面。
 */

export type PaneId = 'colour' | 'palette' | 'tool' | 'nav' | 'layers' | 'history';
export const PANES: readonly PaneId[] = ['colour', 'palette', 'tool', 'nav', 'layers', 'history'];

export interface Group {
    tabs: PaneId[];
    /** 正在看哪一张。 */
    now: PaneId;
    /** 展开没有；没动过的不记，按栏有多高决定。 */
    open?: boolean;
}

/** 位置从 edge 那一侧量起：窗口宽了窄了，靠右放的还贴着右边。 */
export interface Float extends Group {
    edge: 'left' | 'right';
    x: number;
    y: number;
    w: number;
    /** 拖过高度才有，没有就是内容有多高就多高。 */
    h?: number;
}

export interface Desk {
    left: Group[];
    right: Group[];
    floats: Float[];
    icons: Group[];
    /** 工具设置平铺在顶栏。 */
    top: boolean;
    leftW: number;
    rightW: number;
}

/** 栏宽的上下限，未缩放的像素。 */
export const WIDTH = {left: [208, 360], right: [220, 400], float: [208, 460]} as const;
export const LEFT_W = 240;
export const RIGHT_W = 264;

const alone = (id: PaneId): Group => ({tabs: [id], now: id});

/** 像素画调色板一直要看，和色盘上下摆着；普通位图叠成一组。 */
export const defaultDesk = (pixel: boolean): Desk => ({
    left: [...(pixel ? [alone('colour'), alone('palette')] : [{tabs: ['colour', 'palette'], now: 'colour'} as Group]), alone('tool')],
    right: [alone('nav'), alone('layers')],
    floats: [],
    icons: [alone('history')],
    top: false,
    leftW: LEFT_W,
    rightW: RIGHT_W
});

type Place = 'left' | 'right' | 'floats' | 'icons';
const PLACES: readonly Place[] = ['left', 'right', 'floats', 'icons'];

const eachPlace = (desk: Desk, map: (list: Group[], place: Place) => Group[]): Desk => ({
    ...desk, left: map(desk.left, 'left'), right: map(desk.right, 'right'), floats: map(desk.floats, 'floats') as Float[], icons: map(desk.icons, 'icons')
});

export const groupOf = (desk: Desk, id: PaneId): {place: Place; group: Group} | null => {
    for (const place of PLACES) {
        const group = desk[place].find(g => g.tabs.includes(id));
        if (group) {
            return {place, group};
        }
    }
    return null;
};

/** 拿走几块。空了的组一起没。 */
const without = (desk: Desk, ids: readonly PaneId[]): Desk => eachPlace(desk, list => list.flatMap(g => {
    const tabs = g.tabs.filter(id => !ids.includes(id));
    if (tabs.length === g.tabs.length) {
        return [g];
    }
    return tabs.length ? [{...g, tabs, now: tabs.includes(g.now) ? g.now : tabs[0]}] : [];
}));

export type Spot =
    | {to: 'left' | 'right' | 'icon' | 'top'}
    /** 叠进 of 所在的那一组，或者放在它的上面、下面。 */
    | {to: 'tab' | 'before' | 'after'; of: PaneId}
    | {to: 'float'; edge: 'left' | 'right'; x: number; y: number; w?: number; h?: number};

/** 把几块（一张标签，或者一整组）搬到别处。落在自己身上等于没动。 */
export const movePanes = (desk: Desk, ids: readonly PaneId[], spot: Spot): Desk => {
    const from = groupOf(desk, ids[0]);
    const now = from && ids.includes(from.group.now) ? from.group.now : ids[0];
    const moved: Group = {tabs: [...ids], now, ...(spot.to !== 'icon' && from?.group.open !== undefined ? {open: from.group.open} : {})};
    if ('of' in spot) {
        // 从自己那一组里拆出来时，用留下的那几张认位置。
        const host = groupOf(desk, spot.of);
        const of = host?.group.tabs.find(id => !ids.includes(id));
        if (!host || !of || (host.place !== 'left' && host.place !== 'right' && spot.to !== 'tab')) {
            return desk;
        }
        if (spot.to === 'tab' && host.group === from?.group) {
            return desk;
        }
        return {...eachPlace(without(desk, ids), list => list.flatMap(g => {
            if (!g.tabs.includes(of)) {
                return [g];
            }
            if (spot.to === 'tab') {
                return [{...g, tabs: [...g.tabs, ...ids], now, open: g.open === false ? true : g.open}];
            }
            return spot.to === 'before' ? [moved, g] : [g, moved];
        })), top: desk.top && !ids.includes('tool')};
    }
    const rest = {...without(desk, ids), top: desk.top && !ids.includes('tool')};
    switch (spot.to) {
    case 'left': return {...rest, left: [...rest.left, moved]};
    case 'right': return {...rest, right: [...rest.right, moved]};
    case 'icon': return {...rest, icons: [...rest.icons, moved]};
    case 'top': return ids.length === 1 && ids[0] === 'tool' ? {...rest, top: true} : desk;
    default: {
        const {edge, x, y, h} = spot;
        const was = from?.place === 'floats' ? from.group as Float : null;
        const w = spot.w ?? was?.w ?? (from?.place === 'left' ? desk.leftW : desk.rightW);
        const tall = h ?? was?.h;
        return {...rest, floats: [...rest.floats, {...moved, open: true, edge, x, y, w, ...(tall ? {h: tall} : {})}]};
    }
    }
};

export const patchGroup = (desk: Desk, id: PaneId, patch: Partial<Float>): Desk =>
    eachPlace(desk, list => list.map(g => (g.tabs.includes(id) ? {...g, ...patch} : g)));

/** 存下来的可能是旧的、坏的：每一块刚好出现一次，缺的放回默认的位置。 */
export const tidyDesk = (saved: Partial<Desk> | undefined, pixel: boolean): Desk => {
    const base = defaultDesk(pixel);
    if (!saved || typeof saved !== 'object') {
        return base;
    }
    const seen = new Set<PaneId>();
    const number = (n: unknown, [least, most]: readonly [number, number] | readonly number[], otherwise: number): number =>
        (typeof n === 'number' && Number.isFinite(n) ? Math.min(most, Math.max(least, n)) : otherwise);
    const read = (list: unknown): Group[] => (Array.isArray(list) ? list : []).flatMap((g: Partial<Float> | null) => {
        const tabs = (Array.isArray(g?.tabs) ? g?.tabs as PaneId[] : []).filter(id => {
            const fresh = PANES.includes(id) && !seen.has(id);
            if (fresh) seen.add(id);
            return fresh;
        });
        if (!g || !tabs.length) {
            return [];
        }
        return [{...g, tabs, now: tabs.includes(g.now as PaneId) ? g.now as PaneId : tabs[0], open: typeof g.open === 'boolean' ? g.open : undefined}];
    });
    const top = saved.top === true;
    if (top) {
        seen.add('tool');
    }
    const [left, right, floats, icons] = [read(saved.left), read(saved.right), read(saved.floats), read(saved.icons)];
    let desk: Desk = {
        left, right, icons, top,
        floats: (floats as Float[]).map(f => ({
            ...f, edge: f.edge === 'right' ? 'right' : 'left', x: number(f.x, [0, 9999], 16), y: number(f.y, [0, 9999], 16), w: number(f.w, WIDTH.float, LEFT_W),
            h: f.h === undefined ? undefined : number(f.h, [80, 4000], 300)
        })),
        leftW: number(saved.leftW, WIDTH.left, LEFT_W),
        rightW: number(saved.rightW, WIDTH.right, RIGHT_W)
    };
    for (const id of PANES) {
        if (!seen.has(id)) {
            const place = groupOf(base, id)?.place as 'left' | 'right' | 'icons';
            desk = {...desk, [place]: [...desk[place], alone(id)]};
        }
    }
    return desk;
};

export interface Shown {
    left: Group[];
    right: Group[];
    floats: Float[];
    icons: Group[];
    /** 工具设置平铺在顶栏。 */
    top: boolean;
    /** 大小和不透明度竖在左边的工具栏上：工具设置没摆在外面的时候。 */
    sliders: boolean;
}

/**
 * 这一刻实际画出来的样子，不改存着的布局。
 *
 * 窗口窄了两栏并成右边一栏，工具设置平铺到顶栏，画布不会被夹成一条；按 Tab 收起面板时只剩工具栏和顶栏。
 */
export const arrange = (desk: Desk, {wide, shown}: {wide: boolean; shown: boolean}): Shown => {
    const docked = [...desk.left, ...desk.right].some(g => g.tabs.includes('tool'));
    const floating = desk.floats.some(g => g.tabs.includes('tool'));
    if (!shown) {
        const top = desk.top || docked || floating;
        return {left: [], right: [], floats: [], icons: desk.icons, top, sliders: true};
    }
    if (wide) {
        return {left: desk.left, right: desk.right, floats: desk.floats, icons: desk.icons, top: desk.top, sliders: !docked && !floating};
    }
    const one = without({...desk, right: [...desk.left, ...desk.right], left: []}, docked ? ['tool'] : []);
    // 图层是最高的一块，放在最下面撑满。
    const layers = one.right.filter(g => g.tabs.includes('layers'));
    return {
        left: [], right: [...one.right.filter(g => !layers.includes(g)), ...layers], floats: desk.floats, icons: desk.icons,
        top: desk.top || docked, sliders: !floating
    };
};

/** 展开要多高，未缩放的像素；标题另算。 */
export const TALL: Record<PaneId, number> = {layers: 240, tool: 150, colour: 236, palette: 150, history: 130, nav: 190};
export const HEAD = 34;

/** 栏里每一组开着还是收着：动过的听人的，没动过的按重要的先开，放不下的先收着。 */
export const opened = (groups: readonly Group[], height: number): boolean[] => {
    let room = height - (HEAD * groups.length);
    const open = groups.map(() => false);
    const rank: PaneId[] = ['layers', 'tool', 'colour', 'palette', 'history', 'nav'];
    groups.map((g, i) => ({g, i})).sort((a, b) => Number(a.g.open === undefined) - Number(b.g.open === undefined) || rank.indexOf(a.g.now) - rank.indexOf(b.g.now))
        .forEach(({g, i}) => {
            open[i] = g.open ?? (room >= TALL[g.now] || g.now === 'layers');
            room -= open[i] ? TALL[g.now] : 0;
        });
    return open;
};
