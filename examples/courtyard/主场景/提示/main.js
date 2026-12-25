/** 固定在画面上，不跟着镜头动 */
when.flagclicked(() => {
    gandiCamera.stick("screen");
    motion.gotoxy(0, -154);
    looks.gotofrontback("front");
});
