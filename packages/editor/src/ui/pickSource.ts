/**
 * 从画布上取一个颜色，给别处的颜色框用。
 *
 * 浏览器自带的取色器一开就跟着一个很大的放大镜，样子改不了。造型画布开着的时候由画布来取：光标是吸管，
 * 按下去才显示取到什么颜色。没有画布时才用浏览器自带的（见 ColourPicker）。
 */

export interface PickSource {
    host: HTMLElement;
    /** 下一次按在画布上是取色，按着拖会一直报，松手时画布叫一声 endAsk。null 是不取了。 */
    ask: (take: ((colour: string) => void) | null) => void;
}

const sources: PickSource[] = [];
let current: {source: PickSource; end: () => void} | null = null;

export const endAsk = (): void => {
    const was = current;
    current = null;
    was?.end();
};

export const registerPickSource = (source: PickSource): (() => void) => {
    sources.push(source);
    return () => {
        sources.splice(sources.indexOf(source), 1);
        if (current?.source === source) {
            endAsk();
        }
    };
};

/** 看得见的那块画布；后开的盖在上面，先问它。 */
const seen = (): PickSource | undefined => [...sources].reverse().find(({host}) => {
    const {width, height} = host.getBoundingClientRect();
    return width > 40 && height > 40;
});

export const hasCanvas = (): boolean => seen() !== undefined;

/** 让看得见的那块画布取一个颜色；没有画布时返回 false。end 是取完了或者不取了。 */
export const askCanvas = (take: (colour: string) => void, end: () => void): boolean => {
    const source = seen();
    if (!source) {
        return false;
    }
    endAsk();
    current = {source, end};
    source.ask(take);
    return true;
};

export const stopAsking = (): void => {
    current?.source.ask(null);
    endAsk();
};

export const isAsking = (): boolean => current !== null;

/** 这一下是按在画布上取色：弹层不能当成点了外面收起来。 */
export const askedAt = (target: EventTarget | null): boolean => current !== null && target instanceof Node && current.source.host.contains(target);
