import {createTaskYield} from './yieldTask';
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 看得见的角色此刻穿着、图还没转好的造型。 */
const pendingSkins = (vm: Any, renderer: Any): Any[] => [...new Set<Any>(vm.runtime.targets
    .filter((target: Any) => target.visible || target.isStage)
    .map((target: Any) => renderer._allDrawables?.[target.drawableID]?.skin)
    .filter((skin: Any) => skin?.pending))];

export const hasPendingSkins = (vm: Any, renderer: Any): boolean => pendingSkins(vm, renderer).length > 0;

/** 后台预热不等浏览器给不可见 iframe 发 rAF；一次转几张由渲染器自己排队。 */
export const waitForSkins = async (vm: Any, renderer: Any, limitMs = 3000,
    progress: (pending: number) => void = () => {}): Promise<boolean> => {
    const deadline = performance.now() + limitMs;
    const tasks = createTaskYield();
    let previous = -1;
    try {
        for (;;) {
            const pending = pendingSkins(vm, renderer);
            for (const skin of pending) renderer.prefetchSkin(skin.id);
            renderer.dirty = true;
            renderer.draw();
            if (pending.length !== previous) {
                progress(pending.length);
                previous = pending.length;
            }
            // 显卡也要连上，不然截到的是空画面
            const connected = !renderer.engine || Boolean(renderer.engine.backend);
            if (!pending.length && connected) return true;
            if (performance.now() >= deadline) return false;
            await tasks.next();
        }
    } finally {
        tasks.dispose();
    }
};
