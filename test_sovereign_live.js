"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const vm=require("node:vm");
const source=readFileSync(__dirname+"/static/sovereign-live.js","utf8");
const {LiveBoard,emptyOrders}=vm.runInNewContext(source+"\n;({LiveBoard,emptyOrders})",
  {compass:["N","NE","E","SE","S","SW","W","NW"]});
const fresh=()=>new LiveBoard({stock:[13,3,3],exposure:[[4,1],[1,2],[2,4]]});
function drop(board,kind,i=0,piece=null) {
  assert.equal(board.place(kind,{sector:i,point:[5,4]},"N",piece),"");
}

test("moving a live piece preserves its clock and changes the arriving sector",()=>{
  const b=fresh();
  drop(b,"plane");
  assert.equal(b.advance(8,emptyOrders()),null);
  drop(b,"plane",2,b.pieces[0]);
  drop(b,"fighter",0);
  const [{event}]=b.advance(2,b.manualOrders());
  assert.equal(event.time,9);
  assert.equal(event.disruption,4);
  assert.equal(event.sector,2);
  assert.equal(b.history.length,1);
});

test("a last-second allocation works and a fighter cannot stop two simultaneous units",()=>{
  const b=fresh();
  drop(b,"missile");drop(b,"missile");
  b.advance(5.9,emptyOrders());
  drop(b,"fighter");
  assert.equal(b.coverage(b.manualOrders()).exposed,8);
  const batch=b.advance(.2,b.manualOrders());
  assert.equal(batch.length,2);
  assert.equal(batch[0].event.defense,"fighter");
  assert.equal(batch[1].event.stopped,false);
  assert.equal(b.available()[1],2);
  assert.equal(b.advance(6,b.manualOrders()).length,0);
  assert.equal(b.available()[1],3);
  assert.equal(b.stops+b.leaks,2);
});

test("a pending PPO decision waits at contact and spends a single interceptor",()=>{
  const b=fresh();
  drop(b,"plane");
  assert.equal(b.advance(13,null),null);
  assert.equal(b.time,9);
  assert.equal(b.history.length,0);
  const orders=emptyOrders();
  orders[0][0]=1;
  assert.equal(b.advance(.01,orders)[0].event.defense,"interceptor");
  b.advance(30,orders);
  assert.equal(b.stock[0],12);
  assert.equal(b.history.length,1);
});

test("changing bearing rescales exposure without booking a future score",()=>{
  const b=fresh();
  drop(b,"plane");
  assert.equal(b.coverage(emptyOrders()).exposed,8);
  b.directions[0]="NE";
  assert.equal(b.loss,0);
  assert.equal(b.advance(9,emptyOrders())[0].event.disruption,2);
});

test("per-sector and shared caps are enforced",()=>{
  const b=fresh();
  for(let i=0;i<3;i++){drop(b,"ground");drop(b,"support",i);}
  assert.match(b.place("ground",{sector:0},"N"),/full/);
  assert.match(b.place("support",{sector:2},"N"),/available/);
  assert.equal(b.pieces.length,6);
});

test("simultaneous contacts keep both assignments across sectors",()=>{
  const b=fresh();
  drop(b,"missile",0);
  drop(b,"missile",2);
  const orders=emptyOrders();
  orders[1][0]=1;
  orders[0][2]=1;
  const batch=b.advance(6,orders);
  assert.equal(batch.length,2);
  assert.equal(b.saved,12);
  assert.equal(b.stock[0],12);
  assert.equal(b.available()[1],2);
  assert.equal(b.loss,0);
});
