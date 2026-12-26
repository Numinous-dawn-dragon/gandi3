// 说话气泡的换行。跑法：node test/wrap.test.mjs
import assert from 'node:assert/strict';
import {wrapText} from '../src/stage/wrap.js';

/** 半角宽 1，其余宽 2。 */
const widthOf = text => Array.from(text).reduce((sum, letter) => sum + (letter.codePointAt(0) < 256 ? 1 : 2), 0);
const wrap = (text, limit = 10) => wrapText(text, limit, widthOf);

assert.deepEqual(wrap(''), ['']);
assert.deepEqual(wrap('hello'), ['hello']);
assert.deepEqual(wrap('hello big world'), ['hello big ', 'world'], '在词之间换行');
assert.deepEqual(wrap('a\nb'), ['a', 'b']);
assert.deepEqual(wrap('a\r\nb'), ['a', 'b']);
assert.deepEqual(wrap('a\n\nb'), ['a', '', 'b'], '空行留着');
assert.deepEqual(wrap('a\n'), ['a'], '末尾的换行不多出一行');
assert.deepEqual(wrap('a\n\n'), ['a']);
assert.deepEqual(wrap('abcdefghijklmno'), ['abcdefghij', 'klmno'], '放不下的长词断开');
assert.deepEqual(wrap('你好世界再见了'), ['你好世界再', '见了']);
assert.deepEqual(wrap('你好世界呀，走'), ['你好世界', '呀，走'], '标点不放在行首');
assert.deepEqual(wrap('e\u0301'), ['\u00e9'], '合成一个字');
assert.deepEqual(wrapText('x\u0301x\u0301', 1, () => 2), ['x\u0301', 'x\u0301'], '带声调的字母不拆开，再窄也放得下一个');
console.log('换行测试通过');
