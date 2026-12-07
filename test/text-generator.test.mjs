import test from 'node:test';
import assert from 'node:assert/strict';
import { textGenerator, departureConstraint, schedulePlan } from '../deploy/mobilecloud/agents/generate.mjs';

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

const plan = () => ({title:'杭州两日慢游',days:[
  {day:1,activities:[{minutes:120,activity:'确认出发地及车程后，乘高铁前往杭州，选靠窗座位'},{minutes:90,activity:'抵达后用餐，车程按实际情况调整'}]},
  {day:2,activities:[{minutes:90,activity:'乘车参观博物馆，安排休息'}]},
],notes:['出发地、车次和博物馆开放情况需另行确认']});

test('departure times parse Chinese and numeric clocks; current instruction takes priority', () => {
  for (const [text, minutes] of [
    ['上午十一点以后出发',660],['11:30后出发',690],['下午两点半出发',870],
    ['出发时间不早于十二点十五分',735],['晚上二十一点出发',1260],['凌晨十二点出发',0],
  ]) assert.equal(departureConstraint('',text).minutes,minutes,text);
  assert.deepEqual(departureConstraint('这次九点出发','我通常十一点以后出发'),{minutes:540,source:'task'});
  assert.deepEqual(departureConstraint('不要九点出发','我通常十一点以后出发'),{minutes:660,source:'memory'});
});

test('server owns the clock and never schedules the first day before remembered departure', async () => {
  const generate=textGenerator('fixture','fixture',async (_url,init)=>{
    const sent=JSON.parse(init.body);
    assert.equal(JSON.parse(sent.messages[1].content).first_day_start,'11:00');
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(plan())}}]});
  });
  const result=await generate('plan',{task:'带父母去杭州两天',preference:'我通常上午十一点以后出发'});
  assert.match(result.body,/首日最早 11:00 出发/);
  assert.deepEqual(result.schedule.days[0].items.map(x=>[x.start,x.end]),[['11:00','13:00'],['13:00','14:30']]);
  assert.equal(result.schedule.days[1].items[0].start,'09:00');
});

test('conflicting model clocks, invalid durations, overflowing days and legacy prose are rejected', () => {
  const departure={minutes:660,source:'memory'};
  for(const mutate of [
    p=>{p.days[0].activities[0].activity='10:00 乘高铁出发';},
    p=>{p.days[0].activities[0].activity='上午十点出发';},
    p=>{p.days[0].activities[0].minutes=-60;},
    p=>{p.days[0].activities[0].minutes=30.5;},
    p=>{p.days[0].day=2;},
    p=>{p.days[0].activities=Array.from({length:8},()=>({minutes:240,activity:'参观'}));},
    p=>{p.notes=['请在上午十点出发'];},
    p=>{delete p.days;p.body='10:00 出发';},
  ]) {
    const p=plan();mutate(p);
    assert.throws(()=>schedulePlan(p,departure),e=>e.code==='MODEL_INVALID_SCHEDULE');
  }
  const override=schedulePlan(plan(),departureConstraint('九点出发','十一点以后出发'));
  assert.equal(override.schedule.days[0].items[0].start,'09:00');
});
