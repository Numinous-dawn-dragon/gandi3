/**
 * 从造型条往模型上拖图。
 *
 * 浏览器自带的拖放由系统报位置，比鼠标慢，还拖着一张浮影，贴在面上的图跟不上手。所以在立体造型编辑器里
 * 一开始拖就接过来自己跟指针，再照样派发 dragover、drop 这些事件：造型条重排、拖给别的角色都还是原来那套代码。
 * 到了模型上不画浮影，看到的就是贴在面上的那张。
 */
const EDGE = 44;

export const followCostumeDrag = (panel: () => Element | null, world: () => Element | null): (() => void) => {
    let stop: (() => void) | null = null;
    const begin = (e: DragEvent): void => {
        const source = e.target as HTMLElement;
        if (!e.isTrusted || !e.dataTransfer || e.defaultPrevented || !e.dataTransfer.types.includes('application/x-gandi-asset-costume') || !panel()?.contains(source)) {
            return;
        }
        const data = new DataTransfer();
        for (const type of e.dataTransfer.types) {
            data.setData(type, e.dataTransfer.getData(type));
        }
        e.preventDefault();
        stop?.();

        const ghost = document.createElement('div');
        ghost.className = 'se-ghost';
        const picture = source.querySelector('img');
        if (picture) {
            ghost.append(picture.cloneNode());
        }
        document.body.append(ghost);

        let over: Element | null = null;
        let taken = false;
        let at = {x: e.clientX, y: e.clientY};
        const fire = (type: string, target: Element, from: MouseEvent, to: Element | null = null): boolean => {
            const event = new DragEvent(type, {
                bubbles: true, cancelable: true, dataTransfer: data, clientX: from.clientX, clientY: from.clientY, relatedTarget: to,
                shiftKey: from.shiftKey, ctrlKey: from.ctrlKey, altKey: from.altKey, metaKey: from.metaKey
            });
            target.dispatchEvent(event);
            return event.defaultPrevented;
        };
        const move = (p: PointerEvent): void => {
            at = {x: p.clientX, y: p.clientY};
            const target = document.elementFromPoint(at.x, at.y);
            if (target !== over) {
                const was = over;
                over = target;
                if (target) {
                    fire('dragenter', target, p, was);
                }
                if (was) {
                    fire('dragleave', was, p, target);
                }
            }
            taken = target !== null && fire('dragover', target, p);
            ghost.style.transform = `translate(${at.x + 10}px, ${at.y + 10}px)`;
            ghost.style.visibility = taken && world()?.contains(target) ? 'hidden' : 'visible';
        };
        const end = (p: MouseEvent, drop: boolean): void => {
            stop?.();
            if (over) {
                fire(drop && taken ? 'drop' : 'dragleave', over, p);
            }
            fire('dragend', source, p);
        };
        const up = (p: PointerEvent): void => {
            // 拖完松手不算点了一下造型
            const click = (c: MouseEvent): void => c.stopPropagation();
            window.addEventListener('click', click, {capture: true, once: true});
            window.setTimeout(() => window.removeEventListener('click', click, true));
            end(p, true);
        };
        const cancel = (p: PointerEvent): void => end(p, false);
        const key = (k: KeyboardEvent): void => {
            if (k.key === 'Escape') {
                k.preventDefault();
                k.stopPropagation();
                end(new MouseEvent('mousemove', {clientX: at.x, clientY: at.y}), false);
            }
        };
        // 停在造型条两头时接着往那边滚
        const scroll = window.setInterval(() => {
            const track = over?.closest('.p2-tl-track');
            const box = track?.getBoundingClientRect();
            if (track && box) {
                track.scrollLeft += at.x < box.left + EDGE ? -14 : at.x > box.right - EDGE ? 14 : 0;
            }
        }, 16);
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
        window.addEventListener('pointercancel', cancel, true);
        window.addEventListener('keydown', key, true);
        stop = () => {
            stop = null;
            ghost.remove();
            window.clearInterval(scroll);
            window.removeEventListener('pointermove', move, true);
            window.removeEventListener('pointerup', up, true);
            window.removeEventListener('pointercancel', cancel, true);
            window.removeEventListener('keydown', key, true);
        };
    };
    document.addEventListener('dragstart', begin);
    return () => {
        document.removeEventListener('dragstart', begin);
        stop?.();
    };
};
