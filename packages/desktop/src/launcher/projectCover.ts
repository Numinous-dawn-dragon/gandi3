export const encodeCover = async (file: File): Promise<string> => {
    const image = await createImageBitmap(file);
    try {
        // Match the launcher's 16:10 crop without stretching or upscaling.
        const scale = Math.min(image.width / 16, image.height / 10);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(Math.min(scale, 40) * 16));
        canvas.height = Math.max(1, Math.round(Math.min(scale, 40) * 10));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('无法绘制封面');
        context.drawImage(image, (image.width - scale * 16) / 2, (image.height - scale * 10) / 2,
            scale * 16, scale * 10, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/png');
    } finally {
        image.close();
    }
};
