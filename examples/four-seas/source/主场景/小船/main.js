const 速度 = sprite.variable("速度", 0);

/** 方向键开船，松手慢慢停下；船跟着浪起伏。 */
when.flagclicked(() => {
    motion.gotoxy(-60, -62);
    looks.setsizeto(62);
    motion.setrotationstyle("left-right");
    motion.pointindirection(90);
    速度 = 0;
    looks.show();
    while (true) {
        looks.switchcostumeto(looks.backdropnumbername("name"));
        if (sensing.keypressed("right arrow")) {
            motion.pointindirection(90);
            速度 += 0.4;
        }
        if (sensing.keypressed("left arrow")) {
            motion.pointindirection(-90);
            速度 -= 0.4;
        }
        速度 *= 0.94;
        motion.changexby(速度);
        if (motion.xposition() > 190) {
            motion.setx(190);
            速度 = 0;
        }
        if (motion.xposition() < -200) {
            motion.setx(-200);
            速度 = 0;
        }
        motion.sety(-62 + sin(sensing.timer() * 120) * 4);
    }
});
