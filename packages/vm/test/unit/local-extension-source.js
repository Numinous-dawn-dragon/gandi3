const {test} = require('tap');
const makeVM = require('../fixtures/make-test-vm');

test('local JavaScript extension source loads without appending a cache query', async t => {
    const vm = makeVM();
    t.teardown(() => vm.quit());
    const manager = vm.extensionManager;
    const source = `Scratch.extensions.register({
        getInfo () { return {id: 'localtest', name: '中文 #?% &', blocks: []}; }
    });`;
    const url = 'data:text/javascript;charset=utf-8,' + encodeURIComponent(source);
    t.notOk(manager.isValidExtensionURL('data:text/html,hello'));
    t.notOk(manager.isValidExtensionURL('file:///test.js'));
    t.same(await manager.loadExtensionURL(url), ['localtest']);
    t.ok(manager.isExtensionLoaded('localtest'));
    t.equal(vm.runtime.gandi.wildExtensions.localtest.url, url);
});
