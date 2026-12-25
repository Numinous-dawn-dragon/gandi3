/** 火一直烧。火焰是 fire.pixel.mjs 用噪声算出来的 12 帧，首尾接得上。 */
when.flagclicked(() => {
    motion.gotoxy(10, -120);
    looks.gotofrontback("back");
    gandiAnimation.play("烧", "carry");
});
