import React, {createContext, useContext, useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

/**
 * 「更多操作」和画布上那些模式之间的联络。
 *
 * 透视变形、形状生成器各有自己的状态和画布上的覆盖层，住在画布那边；打开它们的菜单在右栏。
 * 面板把「开始」登记在这里，菜单按名字喊一声。模式进行中的控件（取消 / 应用）由面板放进工具条
 * 下面那一条，平时那里什么都没有。
 */

export type ModeName = 'warp' | 'builder';

interface Shared {
    bar: HTMLElement | null;
    setBar: (el: HTMLElement | null) => void;
    starts: React.MutableRefObject<Partial<Record<ModeName, () => void>>>;
    measuring: boolean;
    setMeasuring: (on: boolean) => void;
}

const Context = createContext<Shared>({
    bar: null, setBar: () => undefined, starts: {current: {}}, measuring: false, setMeasuring: () => undefined
});

export const Modes: React.FC<{children: React.ReactNode}> = ({children}) => {
    const [bar, setBar] = useState<HTMLElement | null>(null);
    const [measuring, setMeasuring] = useState(false);
    const starts = useRef<Partial<Record<ModeName, () => void>>>({});
    const value = useMemo(() => ({bar, setBar, starts, measuring, setMeasuring}), [bar, measuring]);
    return <Context.Provider value={value}>{children}</Context.Provider>;
};

/** 模式条在哪：工具条下面放一个就行，没有模式时它是空的，不占地方。 */
export const ModeBar: React.FC = () => <div className="ve-mode" ref={useContext(Context).setBar} />;

/** 某个模式进行中的控件。 */
export const InModeBar: React.FC<{children: React.ReactNode}> = ({children}) => {
    const {bar} = useContext(Context);
    return bar ? createPortal(children, bar) : null;
};

/** 登记一个模式怎么开始。 */
export const useModeStart = (name: ModeName, start: () => void): void => {
    const {starts} = useContext(Context);
    useEffect(() => {
        starts.current[name] = start;
        return () => {
            delete starts.current[name];
        };
    });
};

export const useModes = (): {begin: (name: ModeName) => void; measuring: boolean; setMeasuring: (on: boolean) => void} => {
    const {starts, measuring, setMeasuring} = useContext(Context);
    return {begin: name => starts.current[name]?.(), measuring, setMeasuring};
};
