const test = require('tap').test;
const Procedures = require('../../src/blocks/scratch3_procedures');

const blocks = new Procedures(null);

test('Boolean procedure arguments use Scratch truthiness like the compiler', t => {
    for (const [value, expected] of [[0, false], ['0', false], ['FaLsE', false], ['', false],
        [2, true], ['hello', true], [true, true]]) {
        const util = {getParam: () => value};
        t.equal(blocks.argumentReporterBoolean({VALUE: 'x'}, util), expected);
        t.equal(blocks.argumentReporterStringNumber({VALUE: 'x'}, util), value);
    }
    t.end();
});

test('getPrimitives', t => {
    t.type(blocks.getPrimitives(), 'object');
    t.end();
});

// Originally inspired by https://github.com/scratchfoundation/scratch-gui/issues/809
test('calling a custom block with no definition does not throw', t => {
    const args = {
        mutation: {
            proccode: 'undefined proc'
        }
    };
    const util = {
        getProcedureParamNamesIdsAndDefaults: () => [null, null],
        stackFrame: {
            executed: false
        }
    };
    t.doesNotThrow(() => {
        blocks.call(args, util);
    });
    t.end();
});
