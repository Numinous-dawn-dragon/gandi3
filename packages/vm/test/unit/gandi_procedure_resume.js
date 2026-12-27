const test = require('tap').test;
const Thread = require('../../src/engine/thread');
const execute = require('../../src/engine/execute');

test('a global reporter resumes on its definition target after a timed command', async t => {
    const thread = new Thread('call');
    const runtime = {probe: {level: 0}, profiler: null};
    thread.target = {blocks: {getNextBlock: () => null}};
    thread.pushStack('call');
    thread.peekStackFrame().waitingReporter = true;
    // Simulate the cached asynchronous primitive, with the caller waiting one frame below.
    const op = {id: 'wait', _blockFunction: () => new Promise(resolve => setTimeout(resolve, 0))};
    const owner = {blocks: {
        _cache: {_executeCached: {wait: {_ops: [op]}}},
        getNextBlock: id => id === 'wait' ? 'return' : null
    }};
    thread.pushStack('wait', owner);
    execute({runtime}, thread);
    t.equal(thread.status, Thread.STATUS_PROMISE_WAIT);
    await new Promise(resolve => setTimeout(resolve, 0));
    t.equal(thread.peekStack(), 'return');
    t.equal(thread.getCurrentGlobalTarget(), owner);
    t.ok(thread.stackFrames[0].waitingReporter);
});
