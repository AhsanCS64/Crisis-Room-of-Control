"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const vm=require("node:vm");
const source=readFileSync(__dirname+"/static/sovereign-live.js","utf8");
const {LiveBoard,emptyOrders,travellingPosition}=vm.runInNewContext(source+"\n;({LiveBoard,emptyOrders,travellingPosition})",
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

test("ground and air approach their destination and rerouting preserves visual position",()=>{
  const b=fresh();
  drop(b,"ground");drop(b,"plane",1);
  const [ground,plane]=b.pieces;
  const initial=b.pieces.map(p=>Array.from(travellingPosition(p,0)));
  b.advance(3,emptyOrders());
  assert.notDeepEqual(Array.from(travellingPosition(ground,b.time)),initial[0]);
  assert.notDeepEqual(Array.from(travellingPosition(plane,b.time)),initial[1]);
  const before=Array.from(travellingPosition(ground,b.time));
  assert.equal(b.place("ground",{sector:2,point:[73,99]},"N",ground),"");
  assert.deepEqual(Array.from(travellingPosition(ground,b.time)),before);
  assert.deepEqual(Array.from(travellingPosition(ground,12)),[73,99]);
  assert.equal(ground.at,12);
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
  b.advance(3,emptyOrders());
  const plane=b.pieces[0];
  const before=Array.from(travellingPosition(plane,b.time));
  b.setDirection(0,"NE");
  assert.deepEqual(Array.from(travellingPosition(plane,b.time)),before);
  assert.ok(travellingPosition(plane,8)[0]>plane.point[0]);
  assert.equal(plane.at,9);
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

test("the next arrival preview and the ledger use the same timer tolerance",()=>{
  const b=fresh();
  drop(b,"missile",0);
  b.advance(0.000001,emptyOrders());
  drop(b,"missile",1);
  drop(b,"plane",2);
  const orders=emptyOrders();
  orders[1][0]=orders[1][1]=1;
  assert.equal(b.coverage(orders,true).ids.size,2);
  assert.equal(b.advance(6,orders).length,2);
  assert.deepEqual(Array.from(b.history,event=>event.time),[6,6]);
  assert.equal(b.pieces.length,1);
});

test("a recovering defender can be moved once without freeing another slot",()=>{
  const b=fresh();
  drop(b,"missile");drop(b,"fighter");drop(b,"fighter",1);drop(b,"fighter",2);
  b.advance(6,b.manualOrders());
  const defender=b.pieces.find(p=>p.kind==="fighter" && p.sector===0);
  drop(b,"fighter",2,defender);
  assert.equal(b.available()[1],2);
  assert.equal(b.manualOrders()[1][2],1);
  assert.match(b.place("fighter",{sector:0,point:[0,0]},"N"),/available/);
});

test("placing a defender after switching from PPO respects anonymous cooldowns",()=>{
  const b=fresh();
  drop(b,"missile");
  const orders=emptyOrders();
  orders[1][0]=1;
  b.advance(6,orders);
  drop(b,"fighter",1);drop(b,"fighter",2);
  assert.match(b.place("fighter",{sector:0,point:[0,0]},"N"),/available/);
  assert.equal(b.available()[1],2);
});
