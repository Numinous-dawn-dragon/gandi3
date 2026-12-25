import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {analyzeProject,refsGuide} from '../lib/dependencies.mjs';

function project(t, files) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(),'gandi-refs-'));
    t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
    for (const [file, data] of Object.entries(files)) {
        const dest = path.join(dir,file);
        fs.mkdirSync(path.dirname(dest),{recursive:true});
        fs.writeFileSync(dest,typeof data === 'string' ? data : JSON.stringify(data));
    }
    return options=>analyzeProject(dir,options);
}

test('name scopes, aliases, nested pages, template expressions, procedures and broadcast flow',t=>{
    const refs = project(t,{
        '主场景/stage/variables.json':{global:{name:'分数',type:''}},
        '主场景/Hero/main.js':[
            'const n = stage.variable("分数",0);',
            'const list = sprite.list("pack",[]);',
            'const ping = broadcast("刷新");',
            'when.flagclicked(()=>{ n++; list.push(n); event.broadcast(ping);',
            '  call["测 %n"](list[1]); looks.say(`score=$'+'{n}`);',
            '}); // looks.switchcostumeto("ignored")'
        ].join('\n'),
        '主场景/Hero/page/help.js':'define("测 %n",(分数)=>{looks.say(分数);});',
        '主场景/Board/score.js':'const m=broadcast("刷新"); when.broadcastreceived(m,()=>{ looks.say(分数); });',
        '主场景/Unused/main.js':'const n=sprite.variable("分数",0); when.flagclicked(()=>{n++;});',
        '.gandi/sync.json':'{',
        '代码/tools.js':'throw Error("must not run");'
    });
    const result = refs({check:true});
    assert.equal(result.ok,true);
    assert.deepEqual(result.cycles,[]);
    assert.ok(result.edges.some(e=>e.action==='dispatch' && e.to==='主场景/Board/score.js'));
    assert.ok(result.edges.some(e=>e.kind==='procedure' && e.to.endsWith('help.js')));
    assert.ok(result.edges.some(e=>e.kind==='list' && e.action==='write'));
    const score = refs({query:'stage/variables.json'});
    assert.deepEqual(score.incoming.map(e=>e.line),[1,4,4,5]);
    assert.ok(score.incoming.every(e=>e.column>0));
    assert.equal(refs({query:'variable:分数'}).incoming.length,5);
    assert.ok(!result.files.includes('.gandi/sync.json'));
    assert.match(refsGuide,/--check/);
});

test('mounted SVG and nested UI source, icons, skin references and transitive reverse impact',t=>{
    const refs=project(t,{
        'Play/Hero/main.js':[
            'gandiUI.mountCostume("HUD","bar");',
            'gandiUI.set("bar/OK","text","Start");',
            'gandiUI.mountCostume("Old","menu");',
            'gandiUI.get("menu/Read","value");'
        ].join('\n'),
        'Play/Hero/造型/HUD.ui.json':{children:[{type:'group',name:'Group',children:[
            {type:'button',name:'OK',props:{image:'Star',sprite:'Bank',text:'{icon:Bank/Star}'}},
            {type:'group',name:'Port',slotContent:'Old'}]}]},
        'Play/Hero/造型/Old.svg':'<svg><metadata id="gandi-ui">{"names":{"e1":"Read"},"layers":{"e1":{}}}</metadata></svg>',
        'Play/Bank/sprite.json':{name:'Bank'},
        'Play/Bank/造型/Star.pixels.txt':'...'
    });
    assert.deepEqual(refs({check:true}).unresolved,[]);
    assert.equal(refs({query:'ui:bar/OK'}).incoming[0].to,'Play/Hero/造型/HUD.ui.json');
    assert.equal(refs({query:'menu/Read'}).incoming[0].line,4);
    assert.deepEqual(refs({query:'star.pixels.txt'}).impact,['Play/Hero/main.js','Play/Hero/造型/HUD.ui.json']);
});

test('shader declarations and nested reporter selectors, source edges and dynamic values', t=>{
    const refs=project(t,{
        'S/H/main.js':[
            'const a = sprite.variable("Power",0);',
            'gandiShader.attach("Glow","FX/tide.glsl","blue");',
            'gandiShader.bindParameter("blue","uv","auto",gandiShader.vector(a, 4));',
            'gandiShader.setParameter("blue","tex","asset:noise.png");',
            'looks.switchcostumeto(operator.join("跑",Math.floor(a/2)));',
            'gandiShader.actorValue("tag:walls","objectID");',
            'looks.say("looks.switchcostumeto(123)");',
            'gandiUI.set(gandiUI.event("ref"),"value",1);'
        ].join('\n'),
        'S/Glow/sprite.json':{},
        '代码/FX/tide.glsl':'uniform vec2 p_uv;\nuniform sampler2D p_tex;\n',
        '代码/noise.png':'binary'
    });
    const result=refs({check:true});
    assert.equal(result.ok,true);
    assert.deepEqual(result.dynamic.map(e=>e.line),[5,6,8]);
    assert.ok(result.dynamic[0].expression.endsWith('a/2))'));
    assert.equal(refs({query:'tide.glsl'}).incoming.length,3);
    assert.equal(refs({query:'parameter:tex'}).incoming[0].targetLine,2);
    assert.equal(refs({query:'noise.png'}).incoming[0].line,4);
});

test('check fails only for concrete missing files, named parameters, nodes and syntax errors', t=>{
    const refs=project(t,{
        'S/A/main.js':[
            'gandiShader.attach("_world_","t.glsl","test");',
            'gandiShader.getParameter("test","notKnown");',
            'gandiUI.mountCostume("HUD","root");',
            'gandiUI.get("root/gone","text");',
            'motion.goto("Ghost");',
            'sound.play("Silent");',
            'looks.switchcostumeto("missing");',
            'gandiShader.attach("_myself_","unknown.glsl","another");'
        ].join('\n'),
        'S/A/造型/HUD.ui.json':{children:[]},
        'S/A/造型/bad.ui.json':'{\n  "children": ]}',
        'S/A/invalid.js':'when.flagclicked(()=>{',
        '代码/t.glsl':'uniform float p_alpha;'
    });
    const result=refs({query:'unrelated',check:true});
    assert.equal(refs().ok,true);
    assert.equal(result.ok,false);
    assert.deepEqual(result.unresolved.map(e=>e.line),[2,4,5,6,7,8]);
    assert.ok(result.errors.some(e=>e.file.endsWith('bad.ui.json')));
    assert.ok(result.errors.some(e=>e.file.endsWith('invalid.js')));
});

test('UI slot cycles are reported without treating a graph cycle as a syntax error',t=>{
    const refs=project(t,{
        'S/A/造型/A.ui.json':{children:[{slotContent:'B'}]},
        'S/A/造型/B.ui.json':{children:[{slotContent:'A'}]},
        'S/A/main.js':'gandiUI.mountCostume("A","root");'
    });
    const r=refs({query:'A.ui.json',check:true});
    assert.equal(r.ok,true);
    assert.deepEqual(r.cycles,[['S/A/造型/A.ui.json','S/A/造型/B.ui.json']]);
    assert.deepEqual(r.impact,['S/A/main.js','S/A/造型/B.ui.json']);
});

test('inline shader arguments reference assets without interpreting arbitrary dialogue as paths',t=>{
    const refs=project(t,{
        'S/H/main.js':[
            'looks.say("asset:no-such-file.png");',
            'gandiShader.attach("_myself_","post.glsl","lamp",{',
            '  tex:"asset:noise.png", uv:gandiShader.vector(1,2)',
            '});'
        ].join('\n'),
        '代码/post.glsl':'uniform vec2 p_uv;\nuniform sampler2D p_tex;',
        '代码/noise.png':'binary'
    });
    const result=refs({check:true});
    assert.deepEqual(result.unresolved,[]);
    assert.equal(result.edges.find(e=>e.kind==='asset').line,3);
    assert.equal(result.edges.filter(e=>e.kind==='parameter').length,2);
});
