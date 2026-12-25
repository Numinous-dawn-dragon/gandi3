import {builtinFire, fireAppearance} from './fire-appearance.js';
import {frameClock, frameCountOf, sequenceOf} from './frames.js';
import {SHADER_EXTRA_STRIDE, writeShaderExtra} from './shaders.js';
import {writeRibbonGeometry} from './ribbon-geometry.js';

/*
 * 粒子 → 实例数据，舞台（cloud-renderer.js）和编辑器预览（preview.js）共用，两边看到的才一样。
 * 着色器只有预览用：舞台上的由渲染引擎画。
 */

/** 实例数据缓冲比需要的大这么多倍、又超过这么多个 float，就收缩回去。 */
const SHRINK_RATIO=4,SHRINK_FLOATS=65536;

export const VERTEX=`#version 300 es
precision highp float;
layout(location=0) in vec2 a_quad;
layout(location=1) in vec4 a_rect;
layout(location=2) in vec4 a_params;
layout(location=3) in vec4 a_color;
layout(location=4) in vec4 a_join;
uniform mat4 u_projection;
uniform vec2 u_atlas;
uniform float u_expand;
uniform mat3 u_regionMatrix;
out vec2 v_regionUV;
out vec2 v_uv; out vec2 v_local; out vec4 v_color; out vec2 v_rotation;flat out vec2 v_cell;flat out float v_ribbon;
flat out vec2 v_cellNext;out float v_frameBlend;
uniform float u_frameBlend;
vec2 cellOf(float f){return vec2(mod(f,u_atlas.x),floor(f/u_atlas.x));}
void main(){
    float cs=cos(a_params.x),sn=sin(a_params.x);
    vec2 p=a_quad*a_rect.zw*u_expand;
    if(a_params.z>.5){
        float t=a_quad.y+.5;
        float x=a_quad.x*2.*mix(a_join.x,a_join.y,t)*u_expand;
        p=vec2(x,a_quad.y*a_rect.w+x*mix(a_join.z,a_join.w,t));
    }
    p=vec2(p.x*cs+p.y*sn,-p.x*sn+p.y*cs)+a_rect.xy;
    gl_Position=u_projection*vec4(p,0.,1.);
    v_regionUV=(u_regionMatrix*vec3(p,1.)).xy;
    float frames=u_atlas.x*u_atlas.y,f0=floor(a_params.y+1e-4);
    vec2 cell=cellOf(f0);
    v_cell=cell;v_cellNext=cellOf(mod(f0+1.,frames));v_frameBlend=u_frameBlend*clamp(a_params.y-f0,0.,1.);
    v_uv=(vec2(a_quad.x+.5,.5-a_quad.y)+cell)/u_atlas;
    v_local=a_quad*2.;v_color=a_color;if(a_params.z>.5)v_color.a=mix(a_params.w,a_color.a,a_quad.y+.5);v_rotation=vec2(cs,sn);v_ribbon=a_params.z;
}`;
export const FRAGMENT=`#version 300 es
precision highp float;
in vec2 v_uv;in vec2 v_local;in vec4 v_color;in vec2 v_rotation;flat in vec2 v_cell;flat in float v_ribbon;
flat in vec2 v_cellNext;in float v_frameBlend;
uniform sampler2D u_texture;uniform sampler2D u_normal;
uniform sampler2D u_regionTexture;uniform int u_regionMode;uniform float u_regionThreshold;
in vec2 v_regionUV;
uniform int u_hasTexture;uniform int u_hasNormal;uniform int u_primitive;uniform int u_pass;
uniform float u_glow;uniform float u_normalStrength;uniform float u_flipY;uniform float u_gain;
uniform float u_emissive;uniform float u_litReceive;
uniform vec4 u_material;
uniform mat2 u_normalBasis;
uniform vec2 u_atlas;uniform vec2 u_texel;uniform vec2 u_normalTexel;
out vec4 outColor;
vec2 cellUV(vec2 cell,vec2 texel){
    vec2 local=vec2(v_local.x*.5+.5,.5-v_local.y*.5);local.y=mix(local.y,1.-local.y,u_flipY);
    return clamp((cell+local)/u_atlas,cell/u_atlas+texel*.5,(cell+1.)/u_atlas-texel*.5);
}
vec2 atlasUV(vec2 texel){return cellUV(v_cell,texel);}
/* 五角星的距离场（中心 0、半径 1 的星）：图元「星星」 */
float starShape(vec2 p){
    const float an=3.14159265/5.,en=3.14159265/2.4;
    vec2 acs=vec2(cos(an),sin(an)),ecs=vec2(cos(en),sin(en));
    float bn=mod(atan(p.x,p.y),2.*an)-an;
    p=length(p)*vec2(cos(bn),abs(sin(bn)));
    p-=acs;p+=ecs*clamp(-dot(p,ecs),0.,acs.y/ecs.y);
    return length(p)*sign(p.x);
}
void main(){
    vec2 uv=atlasUV(u_texel);
    vec4 tex=u_hasTexture==1?texture(u_texture,uv):vec4(1.);
    if(u_hasTexture==1&&v_frameBlend>.001)tex=mix(tex,texture(u_texture,cellUV(v_cellNext,u_texel)),v_frameBlend);
    vec2 profile=v_ribbon>.5?vec2(v_local.x,0.):v_local;
    float radius=length(profile),coverage=1.;
    if(u_hasTexture==0){
        if(u_primitive==0)coverage=exp(-4.*dot(profile,profile))*(1.-smoothstep(.85,1.,radius));
        else if(u_primitive==1)coverage=1.-smoothstep(.94,1.,radius);
        else if(u_primitive==3)coverage=(1.-smoothstep(.3,1.,abs(profile.x)))*(1.-abs(profile.y));
        else if(u_primitive==4)coverage=1.-smoothstep(.1,.22,abs(radius-.78));
        else if(u_primitive==5)coverage=1.-smoothstep(-.04,.04,starShape(profile*1.05));
        else if(u_primitive==6){vec2 a=abs(profile);coverage=clamp(exp(-18.*a.x*a.x)*(1.-a.y)+exp(-18.*a.y*a.y)*(1.-a.x),0.,1.)*(1.-smoothstep(.9,1.,radius))+exp(-10.*dot(profile,profile))*.6;}
    }
    float alpha=clamp(tex.a*v_color.a*coverage*u_gain,0.,1.);
    if(u_regionMode!=0){
        if(u_regionMode<0||any(lessThan(v_regionUV,vec2(0.)))||any(greaterThanEqual(v_regionUV,vec2(1.))))discard;
        alpha*=step(max(u_regionThreshold,1./255.),texture(u_regionTexture,v_regionUV).a);
    }
    vec3 color=(u_hasTexture==1?tex.rgb/max(tex.a,.00001):tex.rgb)*v_color.rgb;
    if(u_pass==1)outColor=u_material*alpha;
    else if(u_pass==2)outColor=vec4(color*u_glow*alpha,alpha);
    else if(u_pass==3){
        vec4 normalTex=texture(u_normal,atlasUV(u_normalTexel));
        vec3 normal=u_hasNormal==1&&normalTex.a>.00001?normalTex.xyz/normalTex.a*2.-1.:vec3(0.,0.,1.);
        normal.xy*=u_normalStrength;normal.y*=1.-2.*u_flipY;
        normal.xy=vec2(normal.x*v_rotation.x+normal.y*v_rotation.y,-normal.x*v_rotation.y+normal.y*v_rotation.x);
        normal.xy=u_normalBasis*normal.xy;
        normal=normalize(normal);outColor=vec4((normal*.5+.5)*alpha,alpha);
    }else{
        vec3 lit=color*alpha;
#ifdef PARTICLE_LIT
        lit=litReceive(lit,u_litReceive);
#endif
        outColor=vec4(lit*u_emissive,alpha);
    }
}`;
export const UNIFORM_NAMES=['projection','atlas','expand','texture','normal','hasTexture','hasNormal','primitive','pass','glow','normalStrength','flipY','gain','material','normalBasis','texel','normalTexel','regionMatrix','regionMode','regionThreshold','regionTexture','emissive','litReceive','frameBlend'];
/** 光照开着时，辉光不再自己画一圈光晕：把颜色写亮（超过 1），交给光照的泛光。 */
export const emissiveGain=glow=>1+glow*.75;
export const PRIMITIVES={soft:0,circle:1,square:2,streak:3,flame:0,ring:4,star:5,spark:6};

/*
 * 混合方式（贴图是预乘过的）：普通、叠加（越叠越亮）、正片叠底（越叠越暗，影子、墨迹）、滤色
 * （提亮但不过曝，雾气、光斑）。舞台和预览都按这一张表设。
 */
export const applyBlend=(gl,mode)=>{
    if(mode==='add')gl.blendFuncSeparate(gl.ONE,gl.ONE,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    else if(mode==='multiply')gl.blendFuncSeparate(gl.DST_COLOR,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    else if(mode==='screen')gl.blendFuncSeparate(gl.ONE,gl.ONE_MINUS_SRC_COLOR,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFuncSeparate(gl.ONE,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
};

/**
 * 这一层实际用的图集：内置火苗、多张贴图随机或多张造型的序列帧（控制器拼好的一张图 e.sheet）、或者作品给的序列帧图。
 * 返回 {source, columns, rows, fps, aspect}。
 */
export const atlasOf=(e,appearance)=>{
    const a=fireAppearance(appearance);
    if(e.sheet&&!builtinFire(appearance))return {...a,source:e.sheet.url,columns:e.sheet.columns,rows:e.sheet.rows||1,fps:e.sheet.kind==='frames'?a.fps:0};
    // 多张造型还没拼好：先按单张画第一帧（columns / rows 是图集切分的设置，这时不算）
    if(sequenceOf(appearance))return {...a,columns:1,rows:1};
    return a;
};

/** 每颗粒子一条拖尾：历史点 + 现在的位置，复用这组点对象，不每帧分配。 */
const trailPoints=[];
const trailPoint=k=>trailPoints[k]||(trailPoints[k]={x:0,y:0,break:false});

/**
 * 一个发射器的粒子 → 实例数据（每颗 16 个 float，见 VERTEX 的 a_rect / a_params / a_color / a_join）。
 * e 是 {simulation, data, sort, revision, count}，写完 e.count / e.revision / e.needsUpload。
 * 舞台和粒子编辑器的预览（preview.js）共用这一份，两边看到的才一样。
 */
export function prepareInstances(e){
    const s=e.simulation,c=s.config,p=s.pool,pose=s.pose,signature=`${s.revision}:${pose.x}:${pose.y}:${pose.angle}`;
    if(e.revision===signature)return;
    const fire=builtinFire(c.appearance),appearance=atlasOf(s,c.appearance),look=c.appearance;
    const eachTrail=c.trail.mode==='each'&&s.history?c.trail.segments:0;
    // 外观着色器：每个实例记下是哪颗粒子，画完再按同样的顺序写一份额外数据（进度、随机数、速度、属性……）
    const shaderActive=Boolean(c.appearance.shader?.enabled&&c.appearance.shader.code)&&!fire;e.shaderActive=shaderActive;
    const segments=c.trail.mode==='ribbon'?s.trailPoints.length:0,needed=(p.count*(1+eachTrail)+segments)*(/* inlined export .INSTANCE_STRIDE */16);
    if(e.data.length<needed)e.data=new Float32Array(Math.max(needed,Math.ceil(e.data.length*1.5),1200));
    // 一次爆发撑大之后别一直占着：比需要的大 4 倍以上、又超过 64K 个 float 就缩回去
    else if(e.data.length>SHRINK_FLOATS&&e.data.length>needed*SHRINK_RATIO)e.data=new Float32Array(Math.max(needed*2,1200));
    const data=e.data,point=[0,0],indexes=p.alive.subarray(0,p.count);
    if(shaderActive&&(!e.instParticle||e.instParticle.length<needed/16))e.instParticle=new Int32Array(Math.max(needed/16,64));
    const inst=shaderActive?e.instParticle:null;
    // Membership maintains birth order even when removal swaps alive slots.
    // Alpha blends can traverse it linearly instead of sorting every frame.
    let order=indexes;if(c.appearance.blend==='alpha'){if(!e.sort||e.sort.length<p.count)e.sort=new Uint32Array(p.x.length);order=p.copyBirthOrder(e.sort);}
    let count=0;
    const put=(x,y,width,height,angle,frame,o,i)=>{
        if(inst)inst[count]=i;
        const k=count++*(/* inlined export .INSTANCE_STRIDE */16);data[k]=x;data[k+1]=y;data[k+2]=width;data[k+3]=height;data[k+4]=angle;data[k+5]=frame;data[k+6]=data[k+7]=0;data.fill(0,k+12,k+16);
        data[k+8]=s.lut[o+4]*p.red[i]*p.tintR[i];data[k+9]=s.lut[o+5]*p.green[i]*p.tintG[i];data[k+10]=s.lut[o+6]*p.blue[i]*p.tintB[i];data[k+11]=s.lut[o+1]*p.opacity[i]*p.alphaMul[i];
        return k;
    };
    const frames=appearance.rows*appearance.columns,poseAngle=c.space==='local'?pose.angle*Math.PI/180:0;
    const multi=Boolean(s.sheet)&&s.sheet.kind!=='frames'&&!fire;
    /** 这一颗画第几帧：多张贴图随机时固定一张；序列帧按播放方式和逐帧时长走（frames.js）。帧间混合时带小数。 */
    // 多张造型的图集还没拼好（或拼的是上一版帧表）时只画第一帧，那时贴图是 appearance.source 那一张
    const sequence=sequenceOf(look),ready=!sequence||s.sheet?.kind==='frames'&&s.sheet.count===sequence.length;
    const clock=multi||fire?null:frameClock(look,ready?frameCountOf(look):1);
    const frameOf=i=>multi?p.frame[i]%frames:clock(p.age[i],p.life[i],p.frame[i]);
    for(let n=0;n<p.count;n++){
        const i=order[n],o=Math.min(255,Math.floor(p.age[i]/p.life[i]*255))*8;s.worldPosition(i,point);
        const size=p.size[i]*s.lut[o]*p.sizeMul[i];let angle=p.angle[i]+s.curveRotation(i,o)+poseAngle,height=size;
        if(!fire&&look.orient!=='fixed'){
            // 朝速度方向（加上随寿命的旋转）；拉伸：越快越长
            angle=Math.atan2(p.vx[i],p.vy[i])+s.curveRotation(i,o)+poseAngle;
            if(look.orient==='stretch')height=size*(1+Math.hypot(p.vx[i],p.vy[i])*look.stretch);
        }
        if(fire){
            const velocityAngle=Math.atan2(p.vx[i],Math.max(12,p.vy[i]))+(c.space==='local'?pose.angle*Math.PI/180:0);
            const bend=velocityAngle*.65+Math.sin(p.random[i]+s.time*2.3)*.1+p.angle[i]+s.curveRotation(i,o);
            const frame=(Math.floor(p.age[i]*appearance.fps+p.random[i]*5))%(/* inlined export .FIRE_FRAMES */32);
            put(point[0],point[1]+size*.22,size*appearance.aspect*1.3,size*1.9,bend,frame,o,i);
        }else{
            put(point[0],point[1],size*appearance.aspect,height,angle,frameOf(i),o,i);
            if(eachTrail){const before=count;count=writeParticleTrail(s,i,o,point,size,data,count);if(inst)inst.fill(i,before,count);}
        }
    }
    if(segments)for(let i=1;i<s.trailPoints.length;i++){
        const a=s.trailPoints[i-1],b=s.trailPoints[i];if(a.break||b.break)continue;
        const offset=point=>Math.min(255,Math.max(0,Math.floor((s.time-point.time)/c.trail.lifetime*255)))*8;
        const oa=offset(a),ob=offset(b),k=count*(/* inlined export .INSTANCE_STRIDE */16);
        if(!writeRibbonGeometry(s.trailPoints,i,c.trail.width*s.lut[oa]/2,c.trail.width*s.lut[ob]/2,data,k))continue;
        data[k+7]=s.lut[oa+1];data[k+8]=s.lut[ob+4];data[k+9]=s.lut[ob+5];data[k+10]=s.lut[ob+6];data[k+11]=s.lut[ob+1];if(inst)inst[count]=-1;count++;
    }
    if(shaderActive){
        const need=count*SHADER_EXTRA_STRIDE;if(!e.extra||e.extra.length<need)e.extra=new Float32Array(Math.max(need,768));
        const attrs=(c.attributes||[]).map((a,k)=>(a.shader?k:-1)).filter(k=>k>=0).slice(0,4);
        for(let k=0;k<count;k++){const i=inst[k];if(i>=0)writeShaderExtra(s,i,e.extra,k*SHADER_EXTRA_STRIDE,attrs,p.size[i]*p.sizeMul[i],p.frame[i]);else e.extra.fill(0,k*SHADER_EXTRA_STRIDE,(k+1)*SHADER_EXTRA_STRIDE);}
    }
    e.count=count;e.revision=signature;e.needsUpload=true;
}

/**
 * 每颗粒子自己的拖尾（trail.mode = 'each'）：模拟每隔 trail.spacing 像素记一个历史点（sim.history），
 * 这里把「历史点 → 现在的位置」连成一条带，越老越细越淡。返回写完之后的实例数。
 */
function writeParticleTrail(s,i,o,now,size,data,count){
    const h=s.history,c=s.config,S=c.trail.segments,n=h.count[i];if(n<1)return count;
    const local=c.space==='local',a=s.pose.angle*Math.PI/180,cs=Math.cos(a),sn=Math.sin(a);
    // 从最老的点排到最新的点，最后是粒子现在的位置
    for(let k=0;k<n;k++){
        const slot=(h.head[i]-n+k+S)%S,px=h.x[i*S+slot],py=h.y[i*S+slot],q=trailPoint(k);
        if(local){q.x=s.pose.x+px*cs+py*sn;q.y=s.pose.y-px*sn+py*cs;}else{q.x=px;q.y=py;}
        q.break=false;
    }
    const last=trailPoint(n);last.x=now[0];last.y=now[1];last.break=false;
    trailPoints.length=Math.max(trailPoints.length,n+1);
    const pts=trailPoints,width=c.trail.width*(size/Math.max(1,c.size[1]));
    const r=s.lut[o+4]*s.pool.red[i]*s.pool.tintR[i],g=s.lut[o+5]*s.pool.green[i]*s.pool.tintG[i],b=s.lut[o+6]*s.pool.blue[i]*s.pool.tintB[i],alpha=s.lut[o+1]*s.pool.opacity[i]*s.pool.alphaMul[i];
    for(let k=1;k<=n;k++){
        const k0=(k-1)/n,k1=k/n,at=count*(/* inlined export .INSTANCE_STRIDE */16);
        const saved=pts[k+1];if(k===n)pts[k+1]=undefined;
        const ok=writeRibbonGeometry(pts,k,width*k0/2,width*k1/2,data,at);
        if(k===n)pts[k+1]=saved;
        if(!ok)continue;
        data[at+7]=alpha*k0;data[at+8]=r;data[at+9]=g;data[at+10]=b;data[at+11]=alpha*k1;count++;
    }
    return count;
}
