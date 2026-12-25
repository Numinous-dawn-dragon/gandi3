/** 着色器里 View 的大小：前面 64 字节，再加 32 个跟随层各 32 字节。偏移量要对齐到 256。 */
export const VIEW_BYTES = 64 + 32 * 32;
export const VIEW_STRIDE = 1280;
