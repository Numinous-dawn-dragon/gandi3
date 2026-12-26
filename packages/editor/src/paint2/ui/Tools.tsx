import React, {useRef, useState} from 'react';
import {ColourPicker} from '@/ui/ColourPicker';
import {icons} from './icons';

/**
 * 工具条。
 *
 * 图标一律是 icons.tsx 那一套，不用字符 —— 一个绘图编辑器的工具条是它给人的第一
 * 印象，而 emoji 在不同系统上是不同的画。
 *
 * 分四段：选择 | 画（钢笔、画笔、橡皮）| 图形和对象 | 颜色（取色、油漆桶、当前颜色），
 * 最后隔开一段画布的显示开关。每段之间一道发丝线，段内不再画线。
 */

export type ToolId =
    | 'select'
    | 'node'
    | 'pen'
    /* 铅笔并进了画笔，是它的一种笔型；这个名字只留给 N 键和存下来的状态，见 useEditor 的 setTool。 */
    | 'pencil'
    /* 画笔：几种笔型（铅笔、毛笔、马克笔、色块），见 brushes.ts。 */
    | 'brush'
    /* 橡皮：擦掉图形上经过的地方。 */
    | 'eraser'
    | 'rect'
    | 'ellipse'
    | 'line'
    | 'text'
    | 'polygon'
    | 'star'
    | 'eyedropper'
    /* 油漆桶：点一个图形，把当前颜色（或选项条里选的渐变，见 PaintBar 的 BucketBar）倒进点到的那一层。 */
    | 'fill'
    /* 拉出一块空白位图，松手就进像素模式。 */
    | 'bitmap'
    /* 不是工具，是一个动作：选文件、落一张位图、直接进像素模式（GIF 动图落成会动的组件）。见 CostumeEditor。 */
    | 'image'
    /* 同上：选一段视频（mp4 / webm），落成一个会动的组件。 */
    | 'video';
import {comboFor, readable} from '@/ui/keymap';
import {t as i18nT, tm} from '@/i18n';

interface Tool {
    id: ToolId;
    name: string;
    key: string;
    icon: React.ReactNode;
    /** 还没做的工具照常显示，但点不动 —— 点了没反应比灰着更让人困惑。 */
    soon?: boolean;
}

/**
 * 工具栏上写的那个键位。
 *
 * 读设置里的表，不读工具定义里那个写死的 `key` —— 用户在设置里把工具键改掉之后，
 * 工具栏上还写着出厂那个字母就是在骗人。
 *
 * 清空了这一条就返回空串：`readable('')` 给的是「未设置」，那是设置页里要说的话，
 * 工具提示上写「取色 未设置」不如什么都不写。
 */
const toolKey = (id: string): string => {
    const combo = comboFor(`paint.vec.${id}`);
    return combo ? readable(combo) : '';
};

/** 工具按钮上的提示：名字加键位。选项条里那排形状（PaintBar 的 ShapeBar）写的是同一句。 */
export const toolTitle = (id: ToolId): string => {
    const tool = TOOLS.find(each => each.id === id);
    return tool ? `${i18nT(tool.name)}  ${toolKey(id)}` : '';
};

export const TOOLS: Tool[] = [
    {id: 'select', name: tm('选择'), key: 'V', icon: icons.select},
    {id: 'node', name: tm('节点'), key: 'A', icon: icons.node},
    {id: 'pen', name: tm('钢笔'), key: 'P', icon: icons.pen},
    // 画笔、橡皮、油漆桶、取色跟位图模式竖栏里那几颗是同一幅图（见 icons.tsx）。
    {id: 'brush', name: tm('画笔', '工具'), key: 'B', icon: icons.brush},
    {id: 'eraser', name: tm('橡皮'), key: 'E', icon: icons.eraser},
    {id: 'rect', name: tm('矩形'), key: 'R', icon: icons.rect},
    {id: 'ellipse', name: tm('椭圆'), key: 'O', icon: icons.ellipse},
    {id: 'line', name: tm('直线'), key: 'L', icon: icons.line},
    {id: 'polygon', name: tm('多边形'), key: 'Y', icon: icons.polygon},
    {id: 'star', name: tm('星形'), key: 'K', icon: icons.star},
    {id: 'bitmap', name: tm('位图'), key: 'M', icon: icons.bitmap},
    {id: 'text', name: tm('文字'), key: 'T', icon: icons.text},
    {id: 'image', name: tm('导入图片'), key: '', icon: icons.image},
    {id: 'video', name: tm('导入视频'), key: '', icon: icons.video},
    {id: 'eyedropper', name: tm('取色'), key: 'I', icon: icons.eyedropper},
    {id: 'fill', name: tm('油漆桶'), key: 'G', icon: icons.fill}
];

/** 图形这一组：工具条上只露上次用过的那个，小箭头里换。 */
export const SHAPE_TOOLS: ToolId[] = ['rect', 'ellipse', 'polygon', 'star', 'line'];

/**
 * 当前颜色。
 *
 * 新画的图形、油漆桶用的都是它，取色取到的也落在这里 —— 没有这一块的时候，吸完
 * 一个颜色，只能画一笔才知道手上拿的是什么。
 *
 * 点开是跟属性栏同一个拾色器。选着图形时改的也是选中的图形（#596，跟 Gandi 2 一样）；
 * 选中一个图形时这里会换成它的颜色（#595），见 useEditor 的 setCurrentColour。
 */
export const CurrentColour: React.FC<{
    value: string;
    onChange: (colour: string) => void;
}> = ({value, onChange}) => {
    const [at, setAt] = useState<DOMRect | null>(null);
    const chip = useRef<HTMLButtonElement | null>(null);
    /*
     * 拾色器开着时再点这一块是收起。
     *
     * 拾色器在 pointerdown 时就把「点在外面」当成关闭，这一下的 click 到的时候它已经关
     * 了 —— 不拦着的话 click 又把它打开，看起来像点了没反应。
     */
    const closedAt = useRef(0);
    return (
        <>
            <button
                type="button"
                ref={chip}
                className={`p2-tool p2-current${at ? ' is-open' : ''}`}
                title={i18nT('当前颜色')}
                aria-label={i18nT('当前颜色')}
                onClick={() => {
                    if (performance.now() - closedAt.current < 400) {
                        return;
                    }
                    setAt(at ? null : chip.current?.getBoundingClientRect() ?? null);
                }}
            >
                <span className="p2-current-chip">
                    <span style={{background: value}} />
                </span>
            </button>
            {at ? (
                <ColourPicker
                    value={value}
                    onChange={onChange}
                    anchor={at}
                    home={chip.current}
                    onClose={() => {
                        closedAt.current = performance.now();
                        setAt(null);
                    }}
                />
            ) : null}
        </>
    );
};
