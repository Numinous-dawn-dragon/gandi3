const 夜 = stage.variable("夜", 0);
const 点灯 = sprite.variable("点灯", 0);

/** 摆一件：站到位置上，换好造型，留下一个克隆体。水井、石屋、小船、蘑菇屋、箱子、桶和路灯是立体造型，花草树木是普通的图 */
@warp
define("摆 %s x %n y %n", (造型, x, y) => {
    motion.gotoxy(x, y);
    looks.switchcostumeto(造型);
    control.create_clone_of("_myself_");
});

when.flagclicked(() => {
    looks.hide();
    call["摆 %s x %n y %n"]("松树", 150, 345);
    call["摆 %s x %n y %n"]("松树", -150, 340);
    call["摆 %s x %n y %n"]("松树", -300, 330);
    call["摆 %s x %n y %n"]("松树", 10, 330);
    call["摆 %s x %n y %n"]("松树", 300, 320);
    call["摆 %s x %n y %n"]("松树", -420, 300);
    call["摆 %s x %n y %n"]("松树", 430, 300);
    call["摆 %s x %n y %n"]("黄树", 20, 210);
    call["摆 %s x %n y %n"]("松树", -470, 180);
    call["摆 %s x %n y %n"]("松树", 480, 170);
    call["摆 %s x %n y %n"]("红树", -330, 170);
    call["摆 %s x %n y %n"]("石屋", -130, 170);
    call["摆 %s x %n y %n"]("灌木", 120, 170);
    call["摆 %s x %n y %n"]("蘑菇屋", 190, 150);
    call["摆 %s x %n y %n"]("红树", 380, 110);
    call["摆 %s x %n y %n"]("灌木", -240, 108);
    call["摆 %s x %n y %n"]("木桶", -14, 104);
    call["摆 %s x %n y %n"]("木桶", -36, 100);
    call["摆 %s x %n y %n"]("木箱", -205, 92);
    call["摆 %s x %n y %n"]("花", 98, 92);
    call["摆 %s x %n y %n"]("路灯", -70, 90);
    call["摆 %s x %n y %n"]("木箱", -176, 88);
    call["摆 %s x %n y %n"]("松树", -500, 40);
    call["摆 %s x %n y %n"]("路灯", 112, 40);
    call["摆 %s x %n y %n"]("松树", 520, 20);
    call["摆 %s x %n y %n"]("水井", 45, 10);
    call["摆 %s x %n y %n"]("花", -150, -20);
    call["摆 %s x %n y %n"]("灌木", -220, -40);
    call["摆 %s x %n y %n"]("路灯", -110, -70);
    call["摆 %s x %n y %n"]("花", 60, -90);
    call["摆 %s x %n y %n"]("小船", 262, -96);
    call["摆 %s x %n y %n"]("黄树", -340, -100);
    call["摆 %s x %n y %n"]("松树", -480, -110);
    call["摆 %s x %n y %n"]("松树", 500, -190);
    call["摆 %s x %n y %n"]("松树", -400, -230);
    call["摆 %s x %n y %n"]("红树", 100, -250);
    call["摆 %s x %n y %n"]("黄树", -190, -260);
});

control.start_as_clone(() => {
    looks.show();
    点灯 = -1;
    while (true) {
        if (点灯 != Math.round(夜)) {
            点灯 = Math.round(夜);
            if (点灯 == 1) { gandiLighting.switchLight("_mine_", "on"); } else { gandiLighting.switchLight("_mine_", "off"); }
        }
        wait(0.2);
    }
});
