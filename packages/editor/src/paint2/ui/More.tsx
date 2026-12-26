import React, {useEffect, useState} from 'react';
import {
    LuBlend, LuChevronLeft, LuClipboardPaste, LuCombine, LuFlipHorizontal2, LuPaintRoller, LuPalette, LuPlus, LuReplace, LuScissors, LuSpline,
    LuSwatchBook, LuType, LuUnlink, LuWaves
} from 'react-icons/lu';
import {t, tm} from '@/i18n';
import {
    Pathfinder, Warp, applyStyle, blend, buildClip, buildCompound, canBlend, canClip, canReleaseCompound, canTextOnPath, hasClip, hasText,
    offsetCmd, pathfinder, recolorCmd, releaseClip, releaseCompound, roughenCmd, simplifyCmd, styleOf, warpCmd, zigzagCmd
} from '../model/commands';
import {Doc, NodeId, SceneNode, findNode, matrixTo, pathTo} from '../model/doc';
import {reflectionMatrix} from '../model/freeTransform';
import {invert, vec} from '../model/geom';
import {projectionIssue} from '../model/projectSelection';
import {applyToSelection, selectionBounds} from '../model/transform';
import {Item, Job, JobPage, Knob} from './Fly';
import {icons} from './icons';
import {useModes} from './Modes';
import {addStyle, onStylesChanged, removeStyle, styles} from './styles';
import type {Editor} from './useEditor';

/**
 * 右栏标题旁边的「更多操作」：不常用、但确实有人要用的那些。
 *
 * 用不上的不列出来。要填数的在同一块面板里拖，画布跟着变，点「应用」才算数。
 */

export const glyph = (d: string): React.ReactElement => (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round"
        strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const MASK = glyph('M2.5 2.5h7v7h-7zM13.5 10a3.6 3.6 0 1 1-7.2 0a3.6 3.6 0 0 1 7.2 0');
const RING = glyph('M14 8A6 6 0 1 1 2 8a6 6 0 0 1 12 0M10.4 8a2.4 2.4 0 1 1-4.8 0a2.4 2.4 0 0 1 4.8 0');
const TILT = glyph('M5 3h6l3 10H2z');
const THIN = glyph('M2.5 11.5C5 3 11 3 13.5 11.5M1.2 11.5h2.6v2.6H1.2zM12.2 11.5h2.6v2.6h-2.6z');
const NEST = glyph('M6 6h4v4H6zM2.5 2.5h11v11h-11z');
const ROUGH = glyph('M1.5 8.5l2-3 1.8 5 2-7 2 8.5 1.8-5.5 1.5 3 1.9-2');
const TEETH = glyph('M1.5 10.5l2.6-5 2.6 5 2.6-5 2.6 5 2.6-5');

const FINDERS: {mode: Pathfinder; label: string; title: string}[] = [
    {mode: 'divide', label: tm('分割'), title: tm('将所有重叠处切分为独立区块')},
    {mode: 'trim', label: tm('修边'), title: tm('删除被上层覆盖的部分，各层保留各自颜色')},
    {mode: 'crop', label: tm('裁剪'), title: tm('仅保留最上层形状内的部分')},
    {mode: 'minusBack', label: tm('减后'), title: tm('最上层减去其下所有层')}
];

const countAnchors = (doc: Doc, ids: NodeId[]): number => ids.reduce((sum, id) => {
    const node = findNode(doc, id);
    return sum + (node?.kind === 'path' ? node.path.subPaths.reduce((n, sub) => n + sub.anchors.length, 0) : 0);
}, 0);

/** 沿一条过中心的轴翻过去。锁着的、藏着的不动；组和它里面的都选了，只算组。 */
const mirror = (doc: Doc, selection: NodeId[], angle: number): Doc => {
    const box = selectionBounds(doc, selection);
    const matrix = box && reflectionMatrix(angle, vec(box.x + (box.width / 2), box.y + (box.height / 2)));
    if (!matrix) {
        return doc;
    }
    const picked = new Set(selection);
    const ids: NodeId[] = [];
    for (const id of picked) {
        const chain = pathTo(doc.children, id);
        if (!chain || chain.some(node => node.locked || node.hidden) || !invert(matrixTo(doc, id))) {
            return doc;
        }
        if (!chain.slice(0, -1).some(node => picked.has(node.id))) {
            ids.push(id);
        }
    }
    return applyToSelection(doc, ids, matrix);
};

const jobs = (ids: NodeId[]): Record<'thin' | 'offset' | 'rough' | 'teeth' | 'warp' | 'mirror' | 'blend' | 'recolour', Job> => {
    const size = (from: number, more: Partial<Knob> = {}): Knob => ({id: 'n', label: t('大小'), min: 0, max: 30, from, ...more});
    const only = (run: (doc: Doc, v: Record<string, number>, kind: string) => Doc): Job['run'] => (doc, v, kind) => ({doc: run(doc, v, kind)});
    return {
        thin: {
            title: t('简化节点'), knobs: [size(1, {label: t('程度'), max: 10, step: 0.1})], run: only((d, {n}) => simplifyCmd(d, ids, n)),
            note: (before, after) => t('{before} → {after} 个节点', {before: countAnchors(before, ids), after: countAnchors(after, ids)})
        },
        offset: {title: t('偏移'), knobs: [size(4, {label: t('距离'), min: -30})], run: only((d, {n}) => (n ? offsetCmd(d, ids, n) : d))},
        rough: {title: t('粗糙化'), knobs: [size(3)], run: only((d, {n}) => (n ? roughenCmd(d, ids, n, n * 2) : d))},
        teeth: {
            title: t('锯齿'), knobs: [size(4)], kinds: [{value: 'sharp', label: t('尖齿')}, {value: 'wave', label: t('波浪')}],
            run: only((d, {n}, kind) => (n ? zigzagCmd(d, ids, n, n * 2, kind === 'wave') : d))
        },
        warp: {
            title: t('封套'), knobs: [size(30, {label: t('弯曲'), min: -100, max: 100, suffix: '%'})],
            kinds: [{value: 'arch', label: t('弧形')}, {value: 'wave', label: t('波浪')}, {value: 'bulge', label: t('膨胀')}],
            run: only((d, {n}, kind) => (n ? warpCmd(d, ids, kind as Warp, n / 100) : d))
        },
        mirror: {title: t('镜像'), knobs: [size(45, {label: t('角度'), max: 180, suffix: '°'})], run: only((d, {n}) => mirror(d, ids, n))},
        blend: {
            title: t('混合过渡'), knobs: [size(5, {label: t('份数'), min: 1, max: 40})],
            run: (d, {n}) => {
                const made = blend(d, ids, Math.round(n));
                return made.ids.length ? made : {doc: d};
            }
        },
        recolour: {
            title: t('调整颜色'),
            knobs: [{id: 'h', label: t('色相'), min: -180, max: 180, from: 0, suffix: '°'}, {id: 's', label: t('饱和度'), min: 0, max: 300, from: 100, suffix: '%'},
                {id: 'l', label: t('明度'), min: 0, max: 300, from: 100, suffix: '%'}],
            run: only((d, {h, s, l}) => (h || s !== 100 || l !== 100 ? recolorCmd(d, ids, h, s / 100, l / 100) : d))
        }
    };
};

const Page: React.FC<{title: string; back: () => void; children: React.ReactNode}> = ({title, back, children}) => (
    <div className="fly-job">
        <button type="button" className="fly-back" onClick={back}><LuChevronLeft />{title}</button>
        {children}
    </div>
);

/** 存下来的一整套外观：填充、描边、效果、不透明度、混合。 */
const Styles: React.FC<{editor: Editor; back: () => void; close: () => void}> = ({editor, back, close}) => {
    const [list, setList] = useState(styles);
    useEffect(() => onStylesChanged(() => setList(styles())), []);
    const {doc, selection} = editor;
    const node = selection.length === 1 ? findNode(doc, selection[0]) : null;
    return (
        <Page title={t('样式库')} back={back}>
            {list.length ? <div className="fly-styles">
                {list.map(style => {
                    const paint = style.fills.find(fill => fill.kind === 'solid');
                    return <button key={style.name} type="button" title={t('{name}，右键删除', {name: style.name})}
                        style={{background: paint?.kind === 'solid' ? paint.colour : '#8891a0'}}
                        onClick={() => {
                            close();
                            editor.setDoc(applyStyle(doc, selection, style));
                        }}
                        onContextMenu={e => {
                            e.preventDefault();
                            removeStyle(style.name);
                        }} />;
                })}
            </div> : <p>{t('还没有存过样式。')}</p>}
            {node ? <button type="button" className="fly-wide" onClick={() => {
                const taken = new Set(list.map(style => style.name));
                let n = list.length + 1;
                while (taken.has(t('样式 {p}', {p: n}))) n++;
                addStyle(t('样式 {p}', {p: n}), styleOf(node));
            }}><LuPlus />{t('存入当前外观')}</button> : null}
        </Page>
    );
};

export const More: React.FC<{
    editor: Editor;
    nodes: SceneNode[];
    /** 阵列、替换颜色有自己的浮层，开在这里。 */
    at: () => {x: number; y: number};
    onArray: (at: {x: number; y: number}) => void;
    onRecolour: (at: {x: number; y: number}) => void;
    close: () => void;
}> = ({editor, nodes, at, onArray, onRecolour, close}) => {
    const {doc, selection} = editor;
    const {begin} = useModes();
    const [page, setPage] = useState<keyof ReturnType<typeof jobs> | 'finders' | 'styles' | null>(null);
    const [made] = useState(() => jobs(selection));
    const back = (): void => setPage(null);
    if (page === 'styles') {
        return <Styles editor={editor} back={back} close={close} />;
    }
    const paths = nodes.every(node => node.kind === 'path');
    const many = nodes.length > 1;
    const done = (r: {doc: Doc; id?: NodeId | null; ids?: NodeId[]}): void => editor.setDoc(r.doc, r.ids ?? (r.id ? [r.id] : []));
    if (page === 'finders') {
        return (
            <Page title={t('路径查找器')} back={back}>
                <div className="fly-finders">
                    {FINDERS.map(({mode, label, title}) => <button key={mode} type="button" className="fly-wide" title={t(title)} onClick={() => {
                        close();
                        done(pathfinder(doc, selection, mode));
                    }}>{t(label)}</button>)}
                </div>
            </Page>
        );
    }
    if (page) {
        return <JobPage editor={editor} job={made[page]} back={back} close={close} />;
    }

    type Row = [when: boolean, icon: React.ReactNode, name: string, go: () => void];
    const act = (go: () => void) => (): void => {
        close();
        go();
    };
    const sets: Row[][] = [
        [
            [canClip(doc, selection), MASK, t('剪切蒙版'), act(() => done(buildClip(doc, selection)))],
            [hasClip(doc, selection), <LuUnlink key="clip" />, t('释放蒙版'), act(() => editor.setDoc(releaseClip(doc, selection)))],
            [many && paths, RING, t('复合路径'), act(() => done(buildCompound(doc, selection)))],
            [canReleaseCompound(doc, selection), <LuUnlink key="compound" />, t('释放复合'), act(() => done(releaseCompound(doc, selection)))],
            [paths, <LuCombine key="builder" />, t('形状生成器'), act(() => begin('builder'))],
            [many && paths, <LuScissors key="finders" />, t('路径查找器'), () => setPage('finders')]
        ],
        [
            [true, icons.array, t('阵列复制'), act(() => onArray(at()))],
            // 有描边、渐变这些做不了，但先列出来：点了会说要先改什么。
            [paths || !projectionIssue(doc, selection), TILT, t('透视变形'), act(() => begin('warp'))],
            [true, <LuFlipHorizontal2 key="mirror" />, t('镜像'), () => setPage('mirror')],
            [canBlend(doc, selection), <LuBlend key="blend" />, t('混合过渡'), () => setPage('blend')],
            [canTextOnPath(doc, selection), <LuSpline key="on" />, t('文字绕路径'), act(() => editor.textOnPathSelection())],
            [hasText(doc, selection), <LuType key="text" />, t('转为轮廓'), act(() => editor.textToPathSelection())]
        ],
        [
            [paths, THIN, t('简化节点'), () => setPage('thin')],
            [paths, NEST, t('偏移'), () => setPage('offset')],
            [paths, ROUGH, t('粗糙化'), () => setPage('rough')],
            [paths, TEETH, t('锯齿'), () => setPage('teeth')],
            [paths, <LuWaves key="warp" />, t('封套'), () => setPage('warp')]
        ],
        [
            [true, <LuPalette key="colour" />, t('调整颜色'), () => setPage('recolour')],
            [true, <LuReplace key="replace" />, t('替换颜色'), act(() => onRecolour(at()))],
            [true, <LuPaintRoller key="copy" />, t('复制样式'), act(editor.copyStyle)],
            [editor.styleCopied, <LuClipboardPaste key="paste" />, t('粘贴样式'), act(editor.pasteStyleSelection)],
            [true, <LuSwatchBook key="styles" />, t('样式库'), () => setPage('styles')]
        ]
    ];
    return (
        <>
            {sets.map((list, i) => {
                const rows = list.filter(row => row[0]);
                return rows.length ? <div key={i} className="fly-set">
                    {rows.map(([, icon, name, go]) => <Item key={name} icon={icon} onClick={go}>{name}</Item>)}
                </div> : null;
            })}
        </>
    );
};
