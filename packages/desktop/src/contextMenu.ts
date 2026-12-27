// 保留输入框的剪贴板菜单，以及编辑器自己的右键事件。
export const suppressBrowserMenu = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (target?.isContentEditable || target?.closest?.('input, textarea, [contenteditable="true"]')) return;
    event.preventDefault();
};
