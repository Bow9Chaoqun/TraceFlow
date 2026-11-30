import {test} from 'node:test';
import assert from 'node:assert/strict';
import {completedInventory,hasDownloadFile,hasLinkedLibraryAsset} from '../apps/desktop/src/lib/download-inventory.ts';
test('history counts tasks but the library summary deduplicates existing assets',()=>{
 assert.deepEqual(completedInventory([{assetId:1,libraryStatus:'ready'},{assetId:1,libraryStatus:'ready'},{assetId:2,libraryStatus:'missing'},{assetId:3,libraryStatus:'removed'},{libraryStatus:'untracked'}]),{tasks:5,assets:1,missing:1,removed:1});
 assert.deepEqual(completedInventory([]),{tasks:0,assets:0,missing:0,removed:0});
});

test('removed assets and missing files never offer broken navigation',()=>{
 assert.equal(hasLinkedLibraryAsset({assetId:7,libraryStatus:'removed'}),false);
 assert.equal(hasLinkedLibraryAsset({assetId:7,libraryStatus:'missing'}),true);
 assert.equal(hasLinkedLibraryAsset({assetId:7,libraryStatus:'ready'}),true);
 assert.equal(hasDownloadFile({path:'/removed.mp4',libraryStatus:'missing'}),false);
 assert.equal(hasDownloadFile({libraryStatus:'removed'}),false);
 assert.equal(hasDownloadFile({path:'/kept.mp4',libraryStatus:'removed'}),true);
});
