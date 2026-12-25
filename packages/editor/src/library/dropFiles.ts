import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import {joinFolder} from './folders';

export interface DroppedFile {
    file: File;
    folder: string;
}

export const importDrop = async (
    transfer: DataTransfer, accept: (files: DroppedFile[], folder?: string) => void, target?: string
): Promise<void> => {
    // The browser protects the drag data store as soon as the drop handler returns.
    const files = Array.from(transfer.files);
    const roots = Array.from(transfer.items ?? []).filter(item => item.kind === 'file')
        .map(item => ({entry: item.webkitGetAsEntry?.(), file: item.getAsFile()}));
    if (!roots.some(root => root.entry?.isDirectory)) {
        if (files.length) accept(files.map(file => ({file, folder: ''})), target);
        return;
    }
    const result: DroppedFile[] = [];
    const id = toast.loading(t('正在读取文件夹…'));
    let errors = 0;
    const visit = async (entry: FileSystemEntry, folder: string): Promise<void> => {
        try {
            if (entry.isFile) {
                const file = await new Promise<File>((resolve, reject) =>
                    (entry as FileSystemFileEntry).file(resolve, reject));
                result.push({file, folder});
                return;
            }
            const path = joinFolder(folder, entry.name);
            const reader = (entry as FileSystemDirectoryEntry).createReader();
            // Chromium returns at most 100 children per call. Only an empty batch ends the directory.
            for (;;) {
                const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
                    reader.readEntries(resolve, reject));
                if (!batch.length) break;
                for (const child of batch) await visit(child, path);
            }
        } catch {
            errors++;
        }
    };
    for (const {entry, file} of roots) {
        if (entry?.isDirectory) await visit(entry, '');
        else if (file) result.push({file, folder: ''});
        else if (entry) await visit(entry, '');
        else errors++;
    }
    toast.dismiss(id);
    if (errors) toast.warn(t('有 {n} 项无法读取', {n: errors}));
    if (result.length) accept(result, target);
    else if (!errors) toast.info(t('文件夹中没有文件'));
};
