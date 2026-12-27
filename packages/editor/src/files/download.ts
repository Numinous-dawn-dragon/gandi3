import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {allowTakeOut} from '@/client/sourcePolicy';
import {clientBridge} from '@/client/mode';

export const download = async (blob: Blob, name: string): Promise<boolean> => {
    if (!allowTakeOut()) {
        return false;
    }
    const host = clientBridge();
    if (host?.saveFile) {
        try {
            return await host.saveFile({name, bytes: await blob.arrayBuffer(), mime: blob.type});
        } catch {
            toast.error(t('保存失败'));
            return false;
        }
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    window.setTimeout(() => {
        link.remove();
        URL.revokeObjectURL(url);
    }, 10000);
    return true;
};
