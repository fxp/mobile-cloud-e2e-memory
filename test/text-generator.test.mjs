import test from 'node:test';
import assert from 'node:assert/strict';
import { textGenerator } from '../deploy/mobilecloud/agents/generate.mjs';

test('text generation uses only supplied input and returns a bounded editable draft', async () => {
  let sent;
  const generate=textGenerator('fixture-key','fixture-model',async(url,init)=>{
    assert.equal(url,'https://open.bigmodel.cn/api/paas/v4/chat/completions');
    assert.equal(init.headers.Authorization,'Bearer fixture-key');
    sent=JSON.parse(init.body);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({title:'湖边的一天',body:'### 今天\n**沿湖散步。**'})}}]});
  });
  const result=await generate('compose',{journal:'今天沿湖散步。'});
  assert.deepEqual(result,{title:'湖边的一天',body:'今天\n沿湖散步。'});
  assert.deepEqual(JSON.parse(sent.messages[1].content),{journal:'今天沿湖散步。'});
  assert.equal(sent.messages.some(x=>x.content.includes('fixture-key')),false);
  assert.match(sent.messages[0].content,/绝不添加未提供/);
});

test('model errors and incomplete drafts are rejected without copying provider detail', async () => {
  for(const response of [
    Response.json({error:{message:'private diagnostic'}},{status:401}),
    Response.json({choices:[{finish_reason:'length',message:{content:'{"title":"标题","body":"不完整"}}'}}]}),
    Response.json({choices:[{finish_reason:'stop',message:{content:'not json'}}]}),
  ]){
    const generate=textGenerator('fixture','fixture',async()=>response);
    await assert.rejects(()=>generate('compose',{journal:'片段'}),e=>e.status===503&&!e.message.includes('private'));
  }
});
