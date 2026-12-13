import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { refreshHistory } from '../lib/recommendation-history.mjs';

const window = {};
runInNewContext(await readFile(new URL('../public/atlas-math.js', import.meta.url), 'utf8'), { window });
const { compare, change, pack } = window.TigerAtlasMath;
const points = prices => prices.map((close,i)=>({date:"2026-01-0"+(i+1),close}));

test('trailing periods and forward tracking are separated and cannot fill missing prices', () => {
  const s = {before:points([5,9,12,10,null,20]),marketDate:'2026-01-06',
    after:[{date:"2026-01-06",close:20},{date:"2026-01-07",close:15}]};
  assert.equal(change(s,1),null);
  assert.equal(change(s,5),300);
  assert.equal(change(s,1,true),-25);
  assert.equal(change(s,5,true),null);
  assert.equal(change({...s,marketDate:'2026-01-05'},5),null);
  assert.equal(change(s,0),null);
});

test('equal initial weight on common dates, with a fixed constituent set', () => {
  const group={label:'A',members:[points([10,20,20]),points([100,120,50])]};
  const other={label:'B',members:[points([100,null,200])]};
  const result=compare([group,other]);
  assert.equal(result.dates.join(','),'2026-01-01,2026-01-03');
  assert.equal(result.lines[0].points[1].close,125);
  assert.equal(result.lines[1].points[1].close,200);
  assert.equal(compare([]),null);
  assert.equal(compare([group,{label:'C',members:[points([null,null,6])]}]),null);
  assert.equal(compare([group,{label:'D',members:[]}]),null);
});

test('large, narrow and empty layouts stay inside and never intersect', () => {
  for (const width of [142,256,300,360,390,544,832,1050]) {
    for (const n of [0,1,2,3,5,10,20,25,500]) {
      const {height,circles}=pack(Array.from({length:n},(_,i)=>i%5),width,340);
      assert.equal(circles.length,n);
      for (const [i,c] of circles.entries()) {
        assert.equal(c.i,i);
        assert.ok(c.x >= c.r && c.x+c.r<=width && c.y>=c.r && c.y+c.r<=height);
        for (const b of circles.slice(i+1)) assert.ok(Math.hypot(c.x-b.x,c.y-b.y)>=b.r+c.r);
      }
    }
  }
});

test('SPY uses only completed sessions from the existing calendar fetch', async () => {
  const state={cohorts:{'2026-01-02':{stocks:{}}}};
  let calls=0;
  await refreshHistory(state,[],async symbol=>{
    assert.equal(symbol,'SPY');
    calls++;
    return {'2026-01-02':{close:10},'2026-01-05':12,'2026-01-06':0,'2026-01-07':14};
  },new Date('2026-01-07T14:30:00Z'));
  assert.deepEqual(state.benchmark,{'2026-01-02':10,'2026-01-05':12});
  assert.equal(calls,1);
});
