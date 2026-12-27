// Regression for green flags fired before the editor's first idle frame.
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PhysicsExtension} from '../physics/src/extension.js';

// 造型转图是异步的：ready() 之前是 pending，之后能取到一整块实心的像素
const makeSkin = () => {
    let finish;
    const wait = new Promise(resolve => { finish = resolve; });
    return {pending:true, size:[16,16], rotationCenter:[8,8], whenReady:() => wait, ready() { this.pending = false; finish(); }};
};
const makeRenderer = () => ({
    _allSkins:{}, _allDrawables:{}, beforeDraw:() => () => {},
    pictureOf:() => ({data:new Uint8ClampedArray(16*16*4).fill(255), width:16, height:16})
});

function fixture() {
    const stage = {id:'stage', isStage:true, extensionStorage:{
        'gandi3.engine':{scene:{physicsWorld:{gravityX:0, gravityY:0, clock:'frame', boundary:'none'}}}
    }};
    const runtime = Object.assign(new EventEmitter(), {
        targets:[stage], threads:[], stageWidth:480, stageHeight:360, currentStepTime:1000/30,
        getTargetForStage:()=>stage, renderer:makeRenderer()
    });
    const make = (id, physics, source = 'box') => {
        const costumes = [{name:id,skinId:id,assetId:id}];
        const target = {
            id, isOriginal:true, sceneId:'main', sprite:{name:id,costumes}, visible:true,
            getName:()=>id, getCostumes:()=>costumes, currentCostume:0, x:0, y:0, direction:90, size:100,
            setXY(x,y) { this.x=x; this.y=y; },
            setDirection(direction) { this.direction=direction; },
            extensionStorage:{'gandi3.engine':{objects:{'':{
                data:{physics}, items:{hull:[{id:'box',source,width:12,height:12}]}
            }}}}
        };
        runtime.targets.push(target);
        return {target};
    };
    const ext = new PhysicsExtension(runtime);
    const c = ext.controller;
    const start = () => {
        runtime.emit('PROJECT_STOP_ALL');
        runtime.emit('PROJECT_START');
    };
    return {ext,c,runtime,make,start,world:c.world('default')};
}

{
    const {ext,c,runtime,make,start,world} = fixture();
    try {
        const moving = make('player',{on:true});
        make('zone',{on:true,type:'static',sensor:true});
        const plain = make('plain',{on:false});
        // No await, no PROJECT_RUN_START and no idle AFTER_EXECUTE before any of these reads.
        start();
        assert.equal(c.targets.size,2);
        assert.equal(world.time,0);
        assert.equal(world.config.gravityY,0);
        assert.equal(ext.myValue({PROP:'speed'},moving),0);
        assert.equal(ext.isTouching({OTHER:'zone'},moving),false);
        assert.equal(ext.isOnGround({},moving),false);
        ext.setVel({X:30,Y:0},moving);
        assert.equal(ext.myValue({PROP:'vx'},moving),30);
        assert.equal(c.currentErrors().length,0);
        runtime.emit('AFTER_EXECUTE');
        assert.ok(world.time>0);
        assert.equal(ext.isTouching({OTHER:'zone'},moving),true);
        assert.equal(ext.myValue({PROP:'vx'},moving),30);
        assert.equal(c.currentErrors().length,0);
        start();
        assert.equal(ext.myValue({PROP:'vx'},moving),0);
        assert.equal(ext.isTouching({OTHER:'zone'},moving),false);
        assert.equal(c.targets.size,2);
        // No threads exist when the flag is raised. A pending inspector edit
        // must not wait for the idle debounce timer or PROJECT_RUN_START.
        runtime.emit('PROJECT_STOP_ALL');
        ext.physicsRig.override(moving.target,{friction:0.81});
        ext.physicsRig.refresh();
        runtime.emit('PROJECT_START');
        assert.equal(c.targets.get('player').record.config.friction,0.81);
        assert.equal(c.currentErrors().length,0);
        assert.equal(ext.myValue({PROP:'speed'},plain),0);
        assert.match(c.latestError().message,/找不到物理对象/);
    } finally {
        c.dispose();
    }
    assert.equal(runtime.listenerCount('PROJECT_START'),0);
}

{
    const {ext,c,runtime,make,start,world} = fixture();
    try {
        const skin = runtime.renderer._allSkins.late = makeSkin();
        const late = make('late',{on:true},'costume');
        make('zone',{on:true,type:'static',sensor:true});
        start();
        const pending = c.pending.get('late').promise;
        runtime.targets = runtime.targets.filter(t=>t!==late.target);
        runtime.emit('targetWasRemoved',late.target);
        skin.ready();
        await assert.rejects(pending,error=>error.cancelled===true);
        runtime.emit('AFTER_EXECUTE');
        assert.equal(ext.physicsRig.count(),1);
        assert.equal(c.targets.has('late'),false);
        assert.equal(world.contacts.size,0);
        assert.equal(c.currentErrors().length,0);
    } finally {
        c.dispose();
    }
}

{
    const {ext,c,runtime,make,start,world} = fixture();
    try {
        const skin = runtime.renderer._allSkins.fox = makeSkin();
        const fox = make('fox',{on:true},'costume');
        make('zone',{on:true,type:'static',sensor:true});
        start();
        const request = c.pending.get('fox');
        assert.ok(request?.promise);
        assert.equal(ext.myValue({PROP:'vx'},fox),0);
        assert.equal(ext.isTouching({OTHER:'zone'},fox),false);
        // The movement block runs before the async skin is ready. The velocity block waits.
        fox.target.setXY(80,0);
        const changed = ext.setVel({X:12,Y:0},fox);
        assert.ok(changed?.then);
        runtime.emit('AFTER_EXECUTE');
        assert.equal(c.pending.get('fox'),request);
        assert.equal(world.contacts.size,0);
        skin.ready();
        await changed;
        assert.equal(c.pending.size,0);
        assert.equal(ext.myValue({PROP:'vx'},fox),12);
        assert.equal(world.motion(c.targets.get('fox').id).x,80);
        runtime.emit('AFTER_EXECUTE');
        assert.equal(ext.isTouching({OTHER:'zone'},fox),false);
        assert.equal(c.currentErrors().length,0);
    } finally {
        c.dispose();
    }
}
// The input block must work on the very first tick, even without the input extension's palette loaded.
for (const type of ['dynamic', 'character']) {
    const {ext,c,runtime,make,start,world} = fixture();
    try {
        const player = make('player',{on:true,type,friction:0,restitution:0,fixedRotation:true,linearDamping:0,coyoteTime:0,jumpBuffer:0});
        const floor = make('floor',{on:true,type:'static',restitution:0,friction:0});
        floor.target.y = -13;
        runtime.getTargetForStage().extensionStorage['gandi3.engine'].scene.physicsWorld.gravityY = -600;
        runtime.currentStepTime = 1000/60;
        let x = 0, y = 0, held = false, pressed = false;
        const input = runtime.input = {
            frame:1, axis:neg=>neg === 'left' ? x : y,
            moveInput:axis=>(axis === 'x' ? x : y)/Math.max(1,Math.hypot(x,y)),
            is:(id,kind)=>id === 'jump' && (kind === 'pressed' ? pressed : held)
        };
        const step = (mode='platformer') => {
            if (mode) ext.moveWithInput({MODE:mode,SPEED:180},player);
            runtime.emit('AFTER_EXECUTE');
            input.frame++;
        };
        const read = PROP=>ext.myValue({PROP},player);
        start();
        for (let i=0;i<25;i++) step();
        assert.equal(ext.isOnGround({},player),true,type);
        held = pressed = true;
        step();
        assert.equal(read('jumped'),1,type);
        assert.ok(read('vy') > 0);
        for (let i=0;i<100;i++) {
            step();
            assert.equal(read('jumped'),0);
        }
        assert.equal(ext.isOnGround({},player),true);
        held = pressed = false;
        x = -1;
        for (let i=0;i<6;i++) step('walk');
        x = 0;
        ext.dash({AIM:'_input_',SPEED:240,SECONDS:0.1},player);
        assert.equal(read('driveX'),-240);
        x = y = 1;
        ext.dash({AIM:'_input_',SPEED:240,SECONDS:0.1},player);
        assert.ok(Math.abs(Math.hypot(read('driveX'), read('driveY'))-240)<1e-6);
        ext.dashXY({MODE:'through',X:read('x')+60,Y:read('y')+80,SPEED:200,SECONDS:0.1},player);
        assert.equal(read('driveRemaining'),0.5);
        assert.equal(read('driveX'),120);
        assert.equal(read('driveY'),160);
        ext.dash({AIM:'_input_',SPEED:240,SECONDS:0},player);
        assert.equal(read('driveRemaining'),0);
        if (type === 'character') {
            for (let i=0;i<12;i++) step('topdown');
            assert.ok(Math.abs(read('vx')-read('vy'))<1e-5);
            assert.ok(Math.abs(Math.hypot(read('vx'),read('vy'))-180)<1e-5);
        } else {
            ext.setFeel({PROP:'runResponse',VALUE:100},player);
            step();
            assert.equal(read('vx'),180);
            ext.setVel({X:40,Y:50},player);
            step(null);
            assert.equal(read('vx'),40);
        }
        assert.deepEqual(c.currentErrors(),[]);
        start();
        assert.equal(read('driveRemaining'),0);
        assert.equal(read('jumped'),0);
    } finally {
        c.dispose();
    }
}
// 「角色」类型：脚本转多少就是多少，不会被物理改回去；贴着墙转不会嵌进墙里（反馈 #907）
{
    const {c,runtime,make,start,world} = fixture();
    try {
        const hero = make('hero',{on:true,type:'character'}).target;
        const wall = make('wall',{on:true,type:'static'}).target;
        hero.extensionStorage['gandi3.engine'].objects[''].items.hull = [{id:'box',source:'box',width:40,height:8}];
        wall.extensionStorage['gandi3.engine'].objects[''].items.hull = [{id:'box',source:'box',width:200,height:20}];
        wall.y = 16;
        start();
        runtime.emit('AFTER_EXECUTE');
        for (const direction of [65,120,-45,180]) {
            hero.setDirection(direction);
            for (let i=0; i<3; i++) runtime.emit('AFTER_EXECUTE');
            const off = (hero.direction-direction+540)%360-180;
            assert.ok(Math.abs(off)<1e-6,`转到 ${direction}，读到 ${hero.direction}`);
        }
        const {record} = c.targets.get('hero');
        assert.equal(c.characters.overlaps(world,record,hero.x/100,hero.y/100,record.native.getAngle()),false);
        assert.ok(hero.y<-10 && hero.y>-20,`竖过来以后让到墙外面：${hero.y}`);
        assert.deepEqual(c.currentErrors(),[]);
    } finally {
        c.dispose();
    }
}
console.log('Physics startup and input: controller handoff, jump edges, dash directions and restart passed.');
