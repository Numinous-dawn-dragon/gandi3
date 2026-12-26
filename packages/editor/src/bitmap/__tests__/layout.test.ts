// @i18n-ignore-file
import assert from 'node:assert/strict';
import {Desk, PANES, PaneId, arrange, defaultDesk, groupOf, movePanes, opened, patchGroup, tidyDesk} from '../ui/layout';

const all = (desk: Desk): PaneId[] => [
    ...[...desk.left, ...desk.right, ...desk.floats, ...desk.icons].flatMap(g => g.tabs), ...(desk.top ? ['tool' as const] : [])
].sort();
const whole = (desk: Desk, why: string): void => {
    assert.deepEqual(all(desk), [...PANES].sort(), why);
    [...desk.left, ...desk.right, ...desk.floats, ...desk.icons].forEach(g => assert.ok(g.tabs.includes(g.now), why));
};

export const desks: [string, () => void][] = [];
const test = (name: string, run: () => void): void => {
    desks.push([name, run]);
};

{
    test('面板布局：搬到哪都一块不多一块不少', () => {
        for (const pixel of [false, true]) {
            let desk = defaultDesk(pixel);
            whole(desk, '默认');
            let seed = 7;
            const random = (n: number): number => {
                seed = (seed * 1103515245 + 12345) % 2147483648;
                return seed % n;
            };
            for (let i = 0; i < 3000; i++) {
                const id = PANES[random(PANES.length)];
                const at = groupOf(desk, id);
                const ids = at && random(2) ? at.group.tabs : [id];
                const of = PANES[random(PANES.length)];
                const spot = [
                    {to: 'left'}, {to: 'right'}, {to: 'icon'}, {to: 'top'}, {to: 'tab', of}, {to: 'before', of}, {to: 'after', of},
                    {to: 'float', edge: 'right', x: random(300), y: random(300)}
                ][random(8)] as Parameters<typeof movePanes>[2];
                desk = movePanes(desk, ids, spot);
                whole(desk, `${ids} ${JSON.stringify(spot)}`);
                whole(tidyDesk(JSON.parse(JSON.stringify(desk)), pixel), '存了再读');
            }
        }
    });

    test('面板布局：叠成标签、拆出来、落在自己身上', () => {
        const desk = defaultDesk(false);
        const split = movePanes(desk, ['palette'], {to: 'after', of: 'colour'});
        assert.deepEqual(split.left.map(g => g.tabs), [['colour'], ['palette'], ['tool']]);
        const joined = movePanes(split, ['palette'], {to: 'tab', of: 'layers'});
        assert.deepEqual(joined.right[1], {tabs: ['layers', 'palette'], now: 'palette', open: undefined});
        assert.equal(movePanes(desk, ['colour', 'palette'], {to: 'before', of: 'palette'}), desk);
        assert.equal(movePanes(desk, ['palette'], {to: 'tab', of: 'colour'}), desk);
        const float = movePanes(desk, ['nav'], {to: 'float', edge: 'right', x: 10, y: 20});
        assert.deepEqual([float.floats[0].w, float.floats[0].x, float.right.length], [264, 10, 1]);
        const wider = patchGroup(float, 'nav', {w: 300, h: 220});
        const moved = movePanes(wider, ['nav'], {to: 'float', edge: 'left', x: 1, y: 2});
        assert.deepEqual([moved.floats[0].w, moved.floats[0].h, moved.floats[0].edge], [300, 220, 'left'], '挪动时大小不变');
        assert.equal(movePanes(desk, ['nav'], {to: 'top'}), desk, '只有工具设置能进顶栏');
    });

    test('面板布局：坏的存档、缺的面板补回来', () => {
        whole(tidyDesk(undefined, true), '没存过');
        const got = tidyDesk({left: [{tabs: ['colour', 'colour', 'nope' as PaneId], now: 'nope' as PaneId}], right: null as never, leftW: 9999, rightW: NaN}, false);
        whole(got, '坏的');
        assert.deepEqual([got.left[0].now, got.leftW, got.rightW], ['colour', 360, 264]);
        const top = tidyDesk({top: true, left: [{tabs: ['tool'], now: 'tool'}]}, false);
        whole(top, '在顶栏时别处不再有');
        assert.equal(groupOf(top, 'tool'), null);
    });

    test('面板布局：窄窗口并成一栏，收起时工具设置去顶栏', () => {
        const desk = defaultDesk(false);
        const wide = arrange(desk, {wide: true, shown: true});
        assert.deepEqual([wide.left.length, wide.right.length, wide.top, wide.sliders], [2, 2, false, false]);
        const narrow = arrange(desk, {wide: false, shown: true});
        assert.deepEqual([narrow.left.length, narrow.right.map(g => g.tabs), narrow.top, narrow.sliders], [0, [['colour', 'palette'], ['nav'], ['layers']], true, true]);
        const hidden = arrange(desk, {wide: true, shown: false});
        assert.deepEqual([hidden.left.length + hidden.right.length + hidden.floats.length, hidden.top, hidden.sliders], [0, true, true]);
        const iconised = arrange(movePanes(desk, ['tool'], {to: 'icon'}), {wide: true, shown: true});
        assert.deepEqual([iconised.top, iconised.sliders], [false, true], '收成图标时大小和不透明度还在工具栏上');
    });

    test('面板布局：放不下的先收着，动过的听人的', () => {
        const groups = arrange(defaultDesk(false), {wide: false, shown: true}).right;
        assert.deepEqual(opened(groups, 900), [true, true, true]);
        assert.deepEqual(opened(groups, 620), [true, false, true], '导航器先收');
        assert.deepEqual(opened(groups, 300), [false, false, true], '图层总在');
        assert.deepEqual(opened([{...groups[0], open: false}, groups[1], groups[2]], 620), [false, true, true]);
    });
}
