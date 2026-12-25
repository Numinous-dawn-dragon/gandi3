// node src/blocks/__tests__/variant-search.mjs
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {JSDOM} from 'jsdom';
import {build} from 'esbuild';

const {window} = new JSDOM();
Object.assign(globalThis,{window, DOMParser: window.DOMParser, XMLSerializer: window.XMLSerializer});
const variantGroup = [
    {opcode:'pause', label:'暂停', text:'[VARIANT] 动画'},
    {opcode:'resume', label:'继续', text:'[VARIANT] 动画'}
];
const categories = [{id:'demo',blocks:variantGroup.map(({opcode},i)=>({
    info:{opcode,variantGroup,text:i?'恢复当前片段':'挂起当前片段'}
}))}];
const xml = '<xml><category id="demo" name="Demo">'+
    '<block type="demo_pause" id="old1"/><block type="demo_resume" id="old2"/></category></xml>';
globalThis.testEngine = {vm:{runtime:{_blockInfo:categories}}};
globalThis.testXML = all => { assert.equal(all,true); return xml; };

// Intentionally emulate a dropdown that defaults to the first option in an
// unrendered workspace. Neither search nor quick-add may select the wrong action.
window.Blockly = {
    Events:{disable(){},enable(){}},
    Workspace:class {
        newBlock() {
            return {previousConnection:{}, nextConnection:{}, inputList:[{fieldRow:[
                {name:'VARIANT',getOptions:()=>variantGroup.map(v=>[v.label,v.opcode]),getText:()=>'暂停'},
                {getText:()=>'动画'}
            ]}], toString:()=>'暂停 动画', dispose(){}};
        }
        dispose(){}
    }
};
const root=fileURLToPath(new URL('../../',import.meta.url));
const built = await build({
    stdin:{contents:[
        'export {indexToolbox,searchToolbox} from "./blocks/paletteSearch";',
        'export {catalog} from "./quickadd/catalog";',
        'export {explain} from "./quickadd/parse";'
    ].join('\n'),resolveDir:root},
    bundle:true, write:false, format:'esm', platform:'node', alias:{'@':root},
    plugins:[{name:'isolate',setup(build){
        build.onResolve({filter:/^@\/(vm\/engine|blocks\/toolbox|blocks\/variables|themes\/model)$/},
            ({path})=>({path,namespace:'stub'}));
        build.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:
            'export const engine=globalThis.testEngine, buildStockToolboxXml=globalThis.testXML, '+
            'CATEGORY_LABELS={},syncVariables=()=>{};'}));
    }}]
});
const {indexToolbox,searchToolbox,catalog,explain} =
    await import('data:text/javascript;base64,'+Buffer.from(built.outputFiles[0].contents).toString('base64'));
indexToolbox(xml,'zh-cn',categories);
for (const [query,expected] of [['继续','resume'],['恢复当前片段','resume'],['继续动画','resume'],
    ['demo_resume','resume'],['暂停动画','pause']]) {
    const found=searchToolbox(xml,query,'black');
    assert.equal(found.count,1,query);
    assert.ok(found.xml.includes('type="demo_'+expected+'"'),found.xml);
    assert.ok(!found.xml.includes('id="old'));
}
const list = catalog();
assert.equal(list.length,2);
assert.equal(explain('继续动画',list)[0].template.opcode,'demo_resume');
assert.equal(explain('暂停动画',list)[0].template.opcode,'demo_pause');
assert.ok(list.every(item=>item.parts.every(p=>!p.slot)));
window.close();
console.log('Variant-specific labels, old wording, opcodes, search XML and quick-add passed.');
