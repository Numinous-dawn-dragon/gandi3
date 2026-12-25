// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 用同一组原生删除/创建事件替换整条脚本。保留 ID、框、注释及撤销顺序。 */
export const replaceStack = (Blockly: Any, block: Any, before: Element, after: Element): void => {
    const root = block.getRootBlock();
    const workspace = block.workspace;
    const selectedId = block.id;
    const rootId = root.id;
    const frame = root.frame_;
    const position = root.getRelativeToSurfaceXY();
    const restore = (xml: Element): Any => {
        const replacement = Blockly.Xml.domToBlock(xml, workspace);
        replacement.moveBy(position.x, position.y);
        if (frame && !replacement.frame_) frame.addBlock(replacement);
        return replacement;
    };
    const group = Blockly.Events.getGroup();
    Blockly.Events.setGroup(group || true);
    /*
     * 已渲染积木上的注释要等下一帧（xml.js 里 requestAnimationFrame 调 setVisible）才发
     * comment_create，那时这个事件组早关了，撤销就拆成两步。在那一帧的回调前后各夹一次：
     * 先把组放回去，等注释的事件发完再关。顺序靠注册先后：这个排在 domToBlock 注册的
     * 那个前面，函数末尾关组的排在它后面。
     */
    const groupId = group ? '' : Blockly.Events.getGroup();
    if (groupId && workspace.rendered) requestAnimationFrame(() => Blockly.Events.setGroup(groupId));
    try {
        // BlockSvg.dispose removes comment icons before its superclass snapshots
        // BlockDelete. Capture our own complete delete event first so undo retains comments.
        if (frame) frame.removeBlock(root);
        const deletion = new Blockly.Events.BlockDelete(root);
        Blockly.Events.disable();
        try { root.dispose(false, false); }
        finally { Blockly.Events.enable(); }
        Blockly.Events.fire(deletion);
        try {
            restore(after);
            workspace.getBlockById(selectedId)?.select?.();
        } catch (error) {
            workspace.getBlockById(rootId)?.dispose(false, false);
            restore(before);
            throw error;
        }
    } finally {
        Blockly.Events.setGroup(group || false);
        if (groupId && workspace.rendered) {
            requestAnimationFrame(() => {
                if (Blockly.Events.getGroup() === groupId) Blockly.Events.setGroup(false);
            });
        }
    }
};
