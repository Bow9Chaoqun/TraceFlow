import test from 'node:test';
import assert from 'node:assert/strict';
import {homeReachRequest,inputUrl,safeUrl,downloadable,reachItems} from '../apps/desktop/src/lib/reach.ts';
const channel={name:'youtube',description:'YouTube',actions:[
 {name:'search',params:[{name:'query',type:'str',required:true},{name:'limit',type:'int'}]},
 {name:'comments',params:[{name:'target',type:'str',required:true},{name:'limit',type:'int'}]},
 {name:'subtitle',params:[{name:'target',type:'str',required:true},{name:'lang',type:'str'}]},
]};
test('Chinese keywords search the selected platform without URL validation',()=>{
 assert.deepEqual(homeReachRequest('魔幻手机',channel,'auto'),{channel:'youtube',action:'search',params:{query:'魔幻手机',limit:5}});
 assert.equal(homeReachRequest('magic phone',{...channel,name:'bilibili'},'auto').channel,'bilibili');
});
test('URLs automatically use read regardless of the selected search platform',()=>{
 assert.deepEqual(homeReachRequest('https://github.com/Panniantong/Agent-Reach',channel,'auto'),{channel:'auto',action:'read',params:{target:'https://github.com/Panniantong/Agent-Reach'}});
 assert.equal(inputUrl('www.youtube.com/watch?v=123'),'https://www.youtube.com/watch?v=123');
 assert.equal(inputUrl('youtu.be/123'),'https://youtu.be/123');
});
test('unsafe or credential-bearing links never become external search queries',()=>{
 for(const value of ['https://user:secret@example.com','javascript:alert(1)','file:///etc/passwd','data:text/plain,secret'])assert.throws(()=>homeReachRequest(value,channel,'auto'),/URL_REQUIRED/);
 assert.equal(safeUrl('javascript:alert(1)'),null);
});
test('comments and subtitle use declared parameters and require links',()=>{
 assert.deepEqual(homeReachRequest('https://youtu.be/123',channel,'subtitle'),{channel:'youtube',action:'subtitle',params:{target:'https://youtu.be/123',lang:'zh,en'}});
 assert.throws(()=>homeReachRequest('魔幻手机',channel,'comments'),/URL_REQUIRED/);
 assert.throws(()=>homeReachRequest('魔幻手机',channel,'read'),/URL_REQUIRED/);
 assert.throws(()=>homeReachRequest('x',{...channel,actions:[]},'auto'),/ACTION_UNAVAILABLE/);
});
test('partial result text stays plain data, invalid fields are removed and output is bounded',()=>{
 assert.deepEqual(reachItems({ok:false,items:[{title:{bad:true},text:'<script>text</script>',url:'https://example.com'}]}),[{url:'https://example.com',text:'<script>text</script>'}]);
 assert.equal(reachItems({ok:true,items:Array.from({length:100},()=>({title:'x'}))}).length,50);
 assert.equal(downloadable('https://youtube.com/watch?v=123'),true);
 assert.equal(downloadable('https://youtube.com.example.org/watch?v=123'),false);
});
