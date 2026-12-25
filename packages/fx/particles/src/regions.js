import {collisionMatrix} from './collision.js';
import {usesScreenCoordinates, screenWorldMatrix} from '@gandi-engine/fx-core/src/script/coordinates.js';

const identity=[1,0,0,1,0,0],affine=m=>[m[0],m[1],m[4],m[5],m[12],m[13]];
const multiply=(a,b)=>[a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
const inverse=m=>{const d=m[0]*m[3]-m[1]*m[2];return Number.isFinite(d)&&Math.abs(d)>1e-12?[m[3]/d,-m[1]/d,-m[2]/d,m[0]/d,(m[2]*m[5]-m[3]*m[4])/d,(m[1]*m[4]-m[0]*m[5])/d]:null;};
export const sampleRegion=(region,x,y)=>{
    if(!region)return true;if(!region.ready)return false;
    const m=region.matrix,u=m[0]*x+m[2]*y+m[4],v=m[1]*x+m[3]*y+m[5];
    if(u<0||v<0||u>=1||v>=1)return false;
    const image=region.source,px=Math.min(image.width-1,Math.floor(u*image.width)),py=Math.min(image.height-1,Math.floor(v*image.height));
    return image.pixels[(py*image.width+px)*4+3]>=Math.max(1,region.threshold*255);
};

// 区域就是一个角色此刻的样子：像素和位置都直接问渲染器，这里只负责找到是哪个角色、算签名。
export class ParticleRegions{
    constructor(controller){this.controller=controller;this.runtime=controller.runtime;}
    /*
     * 一帧里会被问好几次（更新位姿、画、光照采样……），角色的位置在这一帧里不会再变，
     * 所以同一帧只算一次。配置换了（upsert 会换一整个 config 对象）另算。
     */
    refresh(e){
        const frame=this.controller.tickSerial||0;
        if(e.regionFrame===frame&&e.regionConfig===e.config.region){
            // 出生区域的矩阵跟发射器自己的位姿走，这个便宜，照算
            if(e.config.region?.spawn)e.regionBirthMatrix=collisionMatrix(e);
            return e.region;
        }
        e.regionFrame=frame;e.regionConfig=e.config.region;
        return this.compute(e);
    }
    compute(e){
        const config=e.config.region,old=e.region;let region=null;
        if(config&&(config.targetId||config.targetName||config.spawn||config.render)){
            region={ready:false,status:'missing',threshold:config.threshold,source:null,matrix:identity};
            const targets=this.runtime.targets||[];
            let target=targets.find(t=>t.id===config.targetId);
            if(!target&&!config.isClone&&config.targetName)target=targets.find(t=>!t.isStage&&t.isOriginal!==false&&t.getName?.()===config.targetName);
            if(target){
                const name=target.getName?.()||config.targetName,isClone=target.isOriginal===false,referenceChanged=config.targetId!==target.id||config.targetName!==name||config.isClone!==isClone;
                config.targetId=target.id;config.targetName=name;config.isClone=isClone;if(referenceChanged)this.controller.save(e);
                region.target=target;
                const live=this.runtime.renderer?.regionOf?.(target.drawableID);
                if(live){region.source=live;region.matrix=live.matrix;region.ready=true;region.status='ready';}
                else region.status='loading';
            }
            region.signature=[region.status,region.source?.id,...region.matrix,region.threshold,config.spawn,config.render].join(':');
        }
        if(old?.signature!==region?.signature)e.regionRevision=(e.regionRevision||0)+1;
        e.region=region;if(config?.spawn)e.regionBirthMatrix=collisionMatrix(e);return region;
    }
    contains(e,x,y){return sampleRegion(e.region,x,y);}
    accepts(e,x,y){if(!e.config.region?.spawn)return true;const m=e.regionBirthMatrix||collisionMatrix(e);return this.contains(e,m[0]*x+m[2]*y+m[4],m[1]*x+m[3]*y+m[5]);}
    forSource(e){
        if(!e.config.region?.render)return null;const region=this.refresh(e);if(!region?.ready)return {ready:false};
        const m=usesScreenCoordinates(e)?screenWorldMatrix(this.runtime.renderer):identity;
        return m?{...region,matrix:multiply(region.matrix,m)}:{ready:false};
    }
}
