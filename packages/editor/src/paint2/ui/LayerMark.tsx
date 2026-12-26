import React from 'react';
import {
    LuFilm, LuImage, LuList, LuMousePointerClick, LuSlidersHorizontal, LuSquareDashed, LuTextCursorInput, LuToggleRight, LuType
} from 'react-icons/lu';
import {Doc, NodeId, PathNode, SceneNode, tightBoundsIn, walk} from '../model/doc';
import {writePath} from '../io/svgPath';
import {t, tm} from '@/i18n';

/** 图层列表里一层叫什么、画成什么。 */

/* 名字 -------------------------------------------------------------------- */

/** 没起名的那些按形状和内容说清楚是什么。 */
const KINDS = {
    text: tm('文字'), image: tm('图片'), media: tm('视频'), group: tm('组'), mask: tm('蒙版组'), star: tm('星形'),
    compound: tm('复合路径'), line: tm('线条'), ellipse: tm('椭圆'), quad: tm('四边形'), path: tm('路径')
};
type Kind = keyof typeof KINDS;

const kindOf = (node: SceneNode): Kind => {
    if (node.kind === 'text') return 'text';
    if (node.kind === 'raster') return node.media ? 'media' : 'image';
    if (node.kind === 'group') return node.clip ? 'mask' : 'group';
    if (node.star) return 'star';
    const [sub, more] = node.path.subPaths;
    if (more) return 'compound';
    if (!sub) return 'path';
    if (!sub.closed) return 'line';
    if (sub.anchors.length !== 4) return 'path';
    const bent = sub.anchors.filter(a => Math.hypot(a.in.x, a.in.y) + Math.hypot(a.out.x, a.out.y) > 0.01).length;
    return bent === 4 ? 'ellipse' : bent === 0 ? 'quad' : 'path';
};

export const kindName = (node: SceneNode): string => t(KINDS[kindOf(node)]);

/**
 * 编号记在图层的 id 上：换了顺序、删了别的，号码都不变。
 *
 * 只是显示用的，不写进作品。界面造型不编号：积木按图层名找控件，看到的必须就是运行时的那个名字。
 */
const numbers = new Map<NodeId, {kind: Kind; n: number}>();

export const numberLayers = (doc: Doc): void => {
    const top = new Map<Kind, number>();
    const fresh: {id: NodeId; kind: Kind}[] = [];
    for (const node of walk(doc.children)) {
        if (node.name || node.kind === 'text') continue;
        const kind = kindOf(node);
        const had = numbers.get(node.id);
        if (had?.kind === kind) top.set(kind, Math.max(top.get(kind) ?? 0, had.n));
        else fresh.push({id: node.id, kind});
    }
    for (const {id, kind} of fresh) {
        const n = (top.get(kind) ?? 0) + 1;
        top.set(kind, n);
        numbers.set(id, {kind, n});
    }
};

export const layerName = (node: SceneNode, fixed?: Map<NodeId, string> | null): string => {
    const given = node.name || fixed?.get(node.id);
    if (given) return given;
    if (node.kind === 'text') return node.text.slice(0, 18) || kindName(node);
    const had = numbers.get(node.id);
    return had ? `${kindName(node)} ${had.n}` : kindName(node);
};

/* 图标 -------------------------------------------------------------------- */

const ROLES: Record<string, React.ReactNode> = {
    button: <LuMousePointerClick />, input: <LuTextCursorInput />, slider: <LuSlidersHorizontal />, progress: <LuSlidersHorizontal />,
    toggle: <LuToggleRight />, scroll: <LuList />, list: <LuList />
};
const MASK = (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
        <path d="M2.5 2.5h7v7h-7zM13.5 10a3.6 3.6 0 1 1-7.2 0a3.6 3.6 0 0 1 7.2 0" />
    </svg>
);

/** 画的就是这个图形自己的轮廓。 */
const Outline: React.FC<{node: PathNode}> = ({node}) => {
    const box = tightBoundsIn(node);
    if (!box) return null;
    const m = node.transform;
    // 一条直线有一边是 0，viewBox 不能是 0：给它垫宽一点，放在正中。
    const least = Math.max(box.width, box.height, 0.01) * 0.05;
    const w = Math.max(box.width, least);
    const h = Math.max(box.height, least);
    return (
        <svg className="is-outline" viewBox={`${box.x - ((w - box.width) / 2)} ${box.y - ((h - box.height) / 2)} ${w} ${h}`}
            fill="none" stroke="currentColor" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
            <path d={writePath(node.path)} transform={`matrix(${m.a} ${m.b} ${m.c} ${m.d} ${m.e} ${m.f})`} vectorEffect="non-scaling-stroke" />
        </svg>
    );
};

const iconOf = (node: SceneNode): React.ReactNode => {
    switch (node.kind) {
    case 'text': return <LuType />;
    case 'raster': return node.media ? <LuFilm /> : <LuImage />;
    case 'group': return node.clip ? MASK : <LuSquareDashed />;
    default: return <Outline node={node} />;
    }
};

/** role：界面造型里这一层用作什么控件。 */
export const LayerMark: React.FC<{node: SceneNode; role?: string}> = React.memo(({node, role}) => {
    const control = role ? ROLES[role] : null;
    return <span className={`ve-mark${control ? ' is-ui' : ''}`}>{control ?? iconOf(node)}</span>;
});
