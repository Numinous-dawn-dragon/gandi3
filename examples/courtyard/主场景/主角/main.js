const 夜 = stage.variable("夜", 0);
const 横 = sprite.variable("横", 0);
const 竖 = sprite.variable("竖", 0);
const 角 = sprite.variable("角", 0);
const 朝向 = sprite.variable("朝向", "d");
const 步 = sprite.variable("步", 0);

/** 方向键或 WASD 走动。镜头转过以后，「上」仍然是画面里的上方 */
when.flagclicked(() => {
    朝向 = "d";
    gandiPhysics.teleportTo(-40, -40);
    while (true) {
        横 = 0;
        竖 = 0;
        if (sensing.keypressed("right arrow") || sensing.keypressed("d")) { 横 += 1; 朝向 = "r"; }
        if (sensing.keypressed("left arrow") || sensing.keypressed("a")) { 横 -= 1; 朝向 = "l"; }
        if (sensing.keypressed("up arrow") || sensing.keypressed("w")) { 竖 += 1; 朝向 = "u"; }
        if (sensing.keypressed("down arrow") || sensing.keypressed("s")) { 竖 -= 1; 朝向 = "d"; }
        角 = gandiCamera.reading("rotation");
        gandiPhysics.topdown(横 * cos(角) - 竖 * sin(角), 竖 * cos(角) + 横 * sin(角));
        步 = 0;
        if (横 != 0 || 竖 != 0) { 步 = Math.floor(sensing.timer() * 8) % 4; }
        looks.switchcostumeto(`${朝向}${步}`);
    }
});

/** 镜头跟着主角，斜着看 */
when.flagclicked(() => {
    gandiCamera.follow("_myself_", {damp: 0.4, offsetY: 26, zoom: 128});
    gandiCamera.lean(0, 54);
});

/** 1 在平面和倾斜之间切换，看同一批造型的两种样子。Q、E 转镜头，看侧面和背面 */
when.keypressed("1", () => {
    if (gandiCamera.reading("tilt") > 1) { gandiCamera.lean(1, 0); } else { gandiCamera.lean(1, 54); }
});
when.keypressed("q", () => {
    gandiCamera.change(0.6, "rotation", Math.round(gandiCamera.reading("rotation") / 45) * 45 - 45);
});
when.keypressed("e", () => {
    gandiCamera.change(0.6, "rotation", Math.round(gandiCamera.reading("rotation") / 45) * 45 + 45);
});

/** 天黑才点提灯 */
when.flagclicked(() => {
    while (true) {
        if (夜 > 0.5) { gandiLighting.switchLight("_mine_", "on"); } else { gandiLighting.switchLight("_mine_", "off"); }
        wait(0.2);
    }
});
