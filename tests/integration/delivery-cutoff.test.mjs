import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

test('date cutoff: production HTTP boundary, admin guard, reset, next date and replay', async()=>{
  const reservation=net.createServer();
  await new Promise(resolve=>reservation.listen(0,'127.0.0.1',resolve));
  const port=reservation.address().port;
  await new Promise(resolve=>reservation.close(resolve));
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'zerno-cutoff-'));
  const clockValue=path.join(dir,'now.txt'),clockModule=path.join(dir,'clock.mjs'),dbPath=path.join(dir,'db.sqlite');
  const setTime=value=>fs.writeFileSync(clockValue,value);
  setTime('2026-12-31T12:59:00Z');
  fs.writeFileSync(clockModule,`
import fs from 'node:fs';
const RealDate=Date; const current=()=>fs.readFileSync(${JSON.stringify(clockValue)},'utf8');
globalThis.Date=class extends RealDate {constructor(...args){super(...(args.length?args:[current()]));}static now(){return new RealDate(current()).valueOf();}};
`);
  const root=path.resolve(import.meta.dirname,'../..');
  const child=spawn(process.execPath,['--import',pathToFileURL(clockModule).href,'server.js'],{cwd:root,env:{...process.env,NODE_ENV:'production',DB_PATH:dbPath,PORT:String(port),TELEGRAM_BOT_TOKEN:'',TG_WEBHOOK_SECRET:'',SMS_AUTH_ENABLED:'false'},stdio:['ignore','pipe','pipe']});
  let output='',db;
  child.stdout.on('data',d=>output+=d);child.stderr.on('data',d=>output+=d);
  const base='http://127.0.0.1:'+port+'/api';
  const guest=randomUUID(),admin=randomUUID();
  async function req(route,{method='GET',token,body}={}){
    const res=await fetch(base+route,{method,headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)});
    return {status:res.status,json:await res.json()};
  }
  async function order(slot,id=randomUUID()){
    return req('/orders',{method:'POST',token:guest,body:{client_order_id:id,method:'pickup',slot,pay:'cash',items:[{id:'cutoff-pizza',oi:-1,qty:1}]}});
  }
  try{
    let ready=false;
    for(let i=0;i<100;i++){
      if(child.exitCode!==null)break;
      try{if((await fetch(base+'/ready')).ok){ready=true;break;}}catch{}
      await new Promise(resolve=>setTimeout(resolve,150));
    }
    assert.ok(ready,output);
    db=new Database(dbPath);
    for(const [role,id,token,phone] of [['guest','cutoff-guest',guest,'+79003001001'],['admin','cutoff-admin',admin,'+79003001002']]){
      db.prepare('INSERT INTO customers(id,name,phone,verified,role,created_at) VALUES(?,?,?,1,?,?)').run(id,id,phone,role,'2026-12-30T10:00:00Z');
      db.prepare("INSERT INTO tokens(token,kind,ref,ts,expires_at) VALUES(?,'user',?,?,?)").run(token,id,'2026-12-30T10:00:00Z',Date.parse('2027-01-03T00:00:00Z'));
    }
    db.prepare(`INSERT INTO menu(id,cat,e,name,descr,comp,vol,price,tag,coffee,is_on,img,section,opts,sort_order) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run('cutoff-pizza','pizza','🍕','Проверочная пицца','','[]','','800','',0,1,null,'delivery','[]',1);
    const getInfo=async()=> (await req('/delivery/info')).json;
    const before=await getInfo();
    assert.equal(before.today.cutoffMinutes,900);
    assert.equal(before.today.canAcceptAsap,true);
    assert.equal(before.days[1].date,'2027-01-03');
    assert.equal(before.days[1].close,22);
    const id=randomUUID();
    const accepted=await order('asap',id);
    assert.equal(accepted.status,200,JSON.stringify(accepted.json));
    setTime('2026-12-31T13:00:00Z');
    assert.equal((await getInfo()).today.cutoffReached,true);
    assert.equal((await getInfo()).today.canAcceptAsap,false);
    const replay=await order('asap',id);
    assert.equal(replay.status,200);
    assert.equal(replay.json.order.id,accepted.json.order.id);
    for(const slot of ['asap','31.12 | 16:00–16:30']) {
      const result=await order(slot);assert.equal(result.status,400);assert.equal(result.json.code,'DELIVERY_CUTOFF');
    }
    assert.equal(before.today.blockAll,false);
    for(const slot of ['01.01 | 12:00–12:30','02.01 | 12:00–12:30']) assert.equal((await order(slot)).status,400);
    const january=await order('03.01 | 12:00–12:30');
    assert.equal(january.status,200,JSON.stringify(january.json));
    const query='/admin/delivery-cutoff?date=2026-12-31';
    assert.equal((await req(query)).status,401);
    assert.equal((await req(query,{token:guest})).status,403);
    const override={date:'2026-12-31',cutoffMinutes:960,blockAll:false};
    assert.equal((await req('/admin/delivery-cutoff',{method:'PUT',token:guest,body:override})).status,403);
    const get=await req(query,{token:admin});assert.equal(get.status,200);assert.equal(get.json.cutoffMinutes,900);
    for(const invalid of [{...override,cutoffMinutes:-1},{...override,cutoffMinutes:'900'},{...override,date:'2027-02-31'},{...override,blockAll:'false'}]){
      assert.equal((await req('/admin/delivery-cutoff',{method:'PUT',token:admin,body:invalid})).status,400);
    }
    assert.equal((await req('/admin/delivery-cutoff',{method:'PUT',token:admin,body:override})).status,200);
    assert.equal((await getInfo()).today.canAcceptAsap,true);
    const stopAll={date:override.date,cutoffMinutes:900,blockAll:true};
    assert.equal((await req('/admin/delivery-cutoff',{method:'PUT',token:admin,body:stopAll})).status,200);
    assert.equal((await order('03.01 | 13:00–13:30')).json.code,'DELIVERY_CUTOFF');
    const reset={date:override.date,cutoffMinutes:null,blockAll:false};
    assert.deepEqual((await req('/admin/delivery-cutoff',{method:'PUT',token:admin,body:reset})).json,reset);
    assert.equal((await getInfo()).today.cutoffMinutes,null);
    assert.equal((await req('/admin/delivery-cutoff',{method:'PUT',token:admin,body:{...override,cutoffMinutes:900}})).status,200);
    for(const date of ['2027-01-01','2027-01-02']){
      setTime(date+'T10:00:00Z');
      const holiday=await getInfo();assert.equal(holiday.today.date,date);assert.equal(holiday.today.closed,true);assert.equal(holiday.today.canAcceptAsap,false);assert.equal(holiday.days[1].date,'2027-01-03');
      assert.equal((await order('asap')).status,400);
    }
    setTime('2027-01-03T10:00:00Z');
    const next=await getInfo();assert.equal(next.today.date,'2027-01-03');assert.equal(next.today.cutoffMinutes,null);assert.equal(next.today.canAcceptAsap,true);assert.equal(next.today.close,22);
  } finally{
    db?.close();
    if(child.exitCode===null){child.kill('SIGTERM');await Promise.race([once(child,'exit'),new Promise(resolve=>setTimeout(resolve,3000))]);}
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
