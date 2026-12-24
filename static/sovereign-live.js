"use strict";

// The server recommends allocations only. This event clock is the source of live results.
const liveKinds = {
  plane: {name:"Plane", lane:"air", delay:9, path:"M12 1L15 9L23 14V17L15 15L14 20L17 22H7L10 20L9 15L1 17V14L9 9Z"},
  missile: {name:"Missile", lane:"air", delay:6, path:"M12 1Q17 5 15 14L19 20L14 18L12 23L10 18L5 20L9 14Q7 5 12 1Z"},
  ground: {name:"Ground", lane:"ground", delay:12, path:"M3 5H17L21 11V17H3ZM1 18H23V21H1ZM6 2H13V5H6Z"},
  interceptor: {name:"Interceptor", row:0, path:"M12 1L22 22L12 17L2 22Z"},
  fighter: {name:"Fighter", row:1, path:"M12 1L15 10L23 17L15 15L18 22L12 19L6 22L9 15L1 17L9 10Z"},
  support: {name:"Support", row:2, path:"M12 1L22 5V12Q21 19 12 23Q3 19 2 12V5Z"}
};
const liveResources = ["interceptor","fighter","support"];
const emptyOrders = ()=>[[0,0,0],[0,0,0],[0,0,0]];
const airSetupSeconds = 2;
const arrivalTolerance = 1e-5; // Matches the live observation's arrival groups.

function approachOrigin(kind, point, direction, distance=128) {
  const bearing=compass.indexOf(direction)*Math.PI/4;
  if(liveKinds[kind].lane==="air") return [point[0]+Math.sin(bearing)*distance,point[1]-Math.cos(bearing)*distance];
  return [point[0]-94,point[1]+44];
}

function travellingPosition(piece,time) {
  if(piece.at===null || time>=piece.at) return piece.point;
  const progress=(time-piece.departed)/(piece.at-piece.departed);
  if(piece.via) {
    const left=1-progress;
    return piece.from.map((value,i)=>left*left*value+2*left*progress*piece.via[i]+progress*progress*piece.point[i]);
  }
  return piece.from.map((value,i)=>value+(piece.point[i]-value)*progress);
}

class LiveBoard {
  constructor(config) {
    this.config = config;
    this.time = 0;
    this.serial = 0;
    this.stock = config.stock.slice();
    this.directions = ["N","N","N"];
    this.pieces = [];
    this.cooldowns = [];
    this.history = [];
    this.stops = this.leaks = this.loss = this.saved = 0;
    this.auto = true;
    this.airSetup = [[], []].map(()=>[[], [], []]);
  }
  // Retain setup progress only for slots continuously assigned to the same
  // sector. Extra slots added by a new plan start their own game timers.
  setPlan(orders) {
    for(const [row,sectors] of this.airSetup.entries()) {
      for(const [sector,timers] of sectors.entries()) {
        const count=orders[row][sector];
        if(timers.length>count) timers.length=count;
        while(timers.length<count) timers.push(this.time+airSetupSeconds);
      }
    }
  }
  setAuto(auto) {
    if(auto===this.auto) return;
    this.setPlan(emptyOrders());
    if(auto) this.pieces=this.pieces.filter(p=>liveKinds[p.kind].lane);
    this.auto=auto;
  }
  available() {
    const ready = this.stock.slice();
    for (const entry of this.cooldowns) ready[entry.row]--;
    return ready;
  }
  observation() {
    const wave = {air:[0,0,0],ground:[0,0,0],directions:this.directions.slice()};
    const arrivals = [[[], [], []], [[], [], []]];
    const cooldowns = [[], []];
    for (const entry of this.cooldowns) cooldowns[entry.row-1].push(Math.min(6, Math.max(0, entry.until-this.time)));
    for (const piece of this.pieces) {
      const {lane} = liveKinds[piece.kind];
      if (lane) {
        wave[lane][piece.sector]++;
        arrivals[lane==="air"?0:1][piece.sector].push(Math.min(liveKinds[piece.kind].delay, Math.max(0, piece.at-this.time)));
      }
    }
    return {wave,ready:this.available(),arrivals,cooldowns};
  }
  manualOrders() {
    const orders = emptyOrders();
    for (const p of this.pieces) {
      const {row} = liveKinds[p.kind];
      if (row!==undefined && !this.cooldowns.some(c=>c.id===p.id)) orders[row][p.sector]++;
    }
    return orders;
  }
  redirect(piece,point,direction) {
    const from=travellingPosition(piece,this.time);
    const distance=Math.hypot(from[0]-point[0],from[1]-point[1]);
    const via=liveKinds[piece.kind].lane==="air"?approachOrigin(piece.kind,point,direction,distance/2):null;
    Object.assign(piece,{from,point,via,departed:this.time});
  }
  setDirection(sector,direction) {
    if(this.directions[sector]===direction) return;
    this.directions[sector]=direction;
    for(const piece of this.pieces) {
      if(piece.sector===sector && liveKinds[piece.kind].lane==="air") this.redirect(piece,piece.point,direction);
    }
  }
  place(kind,location,direction,existing) {
    const {sector,point} = location;
    const {lane,row,delay} = liveKinds[kind];
    if (existing && !this.pieces.includes(existing)) return "That unit already arrived.";
    const others = this.pieces.filter(p=>p!==existing);
    if (lane) {
      const n = others.filter(p=>p.sector===sector && liveKinds[p.kind].lane===lane).length;
      const limit = lane==="air"?5:3;
      if (n>=limit) return "Sector full · up to "+limit+" "+lane+" units.";
      if (lane==="air" && n===0 && existing?.sector!==sector) this.directions[sector]=direction;
    } else {
      const count = others.filter(p=>p.kind===kind).length;
      const occupied = this.cooldowns.filter(c=>c.row===row && (!existing || c.id!==existing.id) &&
        !others.some(p=>p.id===c.id)).length;
      if (count+occupied>=Math.min(4,this.stock[row])) return "No more "+liveKinds[kind].name.toLowerCase()+" units available.";
      this.setAuto(false);
    }
    if (existing) {
      if(lane) this.redirect(existing,point,this.directions[sector]);
      if(row<2 && existing.sector!==sector) existing.readyAt=this.time+airSetupSeconds;
      Object.assign(existing,{point,sector});
    } else {
      const at=delay?this.time+delay:null;
      const from=lane?approachOrigin(kind,point,this.directions[sector]):point;
      const readyAt=row<2?this.time+airSetupSeconds:this.time;
      this.pieces.push({kind,sector,point,id:++this.serial,at,from,departed:this.time,readyAt});
    }
    return "";
  }
  airCost(i) {
    return 2*this.config.exposure[i][compass.indexOf(this.directions[i])];
  }
  // A coverage snapshot for the UI, never an instruction to resolve a future event.
  incoming() {
    return this.pieces.filter(p=>p.at!==null).sort((a,b)=>a.at-b.at || a.id-b.id);
  }
  coverage(orders, nextOnly=false, manual=!this.auto) {
    const slots=orders.map(row=>row.slice());
    const assignments=new Map(), defenders=new Map(), used=emptyOrders();
    const readyDefenders=manual ? this.pieces.filter(p=>liveKinds[p.kind].row!==undefined &&
      !this.cooldowns.some(c=>c.id===p.id)) : [];
    const reserved=new Set(),late=new Set();
    let exposed=0;
    const incoming=this.incoming();
    const considered = nextOnly ? incoming.filter(p=>p.at-incoming[0].at<arrivalTolerance) : incoming;
    // A group resolves at its first contact time, including arrivals within the
    // tolerance. Use that same deadline for preview and scoring.
    let deadline=-Infinity;
    for(const p of considered) {
      if(p.at-deadline>=arrivalTolerance) deadline=p.at;
      const air=liveKinds[p.kind].lane==="air";
      let defender;
      const row=(air?[1,0]:[2]).find(r=>{
        if(!slots[r][p.sector]) return false;
        if(!manual) {
          if(!air) return true;
          const timer=this.airSetup[r][p.sector][used[r][p.sector]];
          const readyAt=this.auto && timer!==undefined ? timer : this.time+airSetupSeconds;
          if(readyAt<=deadline+1e-9) return true;
          late.add(p.id);
          return false;
        }
        defender=readyDefenders.find(d=>d.sector===p.sector && d.kind===liveResources[r] &&
          !reserved.has(d.id) && d.readyAt<=deadline+1e-9);
        if(!defender) late.add(p.id);
        return Boolean(defender);
      });
      if(row===undefined) exposed+=air?this.airCost(p.sector):2;
      else {
        late.delete(p.id);
        slots[row][p.sector]--;
        assignments.set(p.id,liveResources[row]);
        if(defender) {
          reserved.add(defender.id);
          defenders.set(p.id,defender);
        }
        used[row][p.sector]++;
      }
    }
    return {assignments,defenders,late,exposed,used,ids:new Set(considered.map(p=>p.id))};
  }
  // A single allocation covers all arrivals at the same instant. Only then replan.
  advance(seconds,orders) {
    if(this.auto && orders) this.setPlan(orders);
    const first = this.incoming()[0];
    const readyAt = Math.min(...this.cooldowns.map(c=>c.until));
    this.time = Math.min(this.time+seconds,readyAt,first?.at??Infinity);
    if (readyAt<=this.time) {
      this.cooldowns = this.cooldowns.filter(c=>c.until>this.time);
      return [];
    }
    if (!first || first.at>this.time || !orders) return null;
    const {assignments,defenders,late,ids}=this.coverage(orders,true);
    return this.pieces.filter(p=>ids.has(p.id)).map(p=>
      this.resolve(p,assignments.get(p.id),orders,defenders.get(p.id),late.has(p.id)));
  }
  resolve(first,defense,orders,defender,late) {
    const {sector:i,kind} = first;
    const air = liveKinds[kind].lane==="air";
    const cost = air?this.airCost(i):2;
    const row = liveResources.indexOf(defense);
    const stopped = row>=0;
    if (stopped) {
      if(this.auto && air) this.airSetup[row][i].shift();
      if (row===0) this.stock[0]--;
      else this.cooldowns.push({id:defender?.id,row,until:this.time+6});
      this.stops++;
      this.saved+=cost;
    } else {
      this.leaks++;
      this.loss+=cost;
    }
    this.pieces=this.pieces.filter(p=>p!==first && !(row===0 && p===defender));
    const event={time:this.time,id:first.id,kind,sector:i,direction:air?this.directions[i]:null,
      mode:this.auto?"PPO":"Manual",defense:liveResources[row]??null,stopped,
      setupLate:late,cost,disruption:stopped?0:cost,orders:orders.map(r=>r.slice()),ready:this.available()};
    this.history.push(event);
    return {event,point:first.point,from:defender?.point,offset:first.offset,sourceOffset:defender?.offset};
  }
}

function createLiveSandbox(request) {
  const canvas=$("#sl-map"), board=$("#sd-live");
  const paths=Object.fromEntries(Object.entries(liveKinds).map(([k,v])=>[k,new Path2D(v.path)]));
  const bearing=$("#sl-bearing"), tip=$("#sl-tip"), reduced=matchMedia("(prefers-reduced-motion: reduce)");
  for (const d of compass) bearing.add(new Option(d,d));
  const total=a=>a.reduce((n,v)=>n+v,0);
  const timeText=t=>[Math.floor(t/60),Math.floor(t%60)].map(n=>String(n).padStart(2,"0")).join(":");
  let sim,map,active=false,paused=false,frame,previous,config,loading;
  let revision=0,plan=null,computing=false,error="",selected=-1,hover=-1,tool,drag;
  let timed=false, requestedContact=null;
  let effects=[],markers=[],coverage,notice="",noticeUntil=0,uiTime=-1;
  const orderOfPlay=()=>sim.auto?plan:sim.manualOrders();
  function notify(text) {
    notice=text;
    noticeUntil=performance.now()+2600;
    update();
  }
  function replan() {
    revision++;
    requestedContact = sim.pieces.some(p=>p.at===sim.time) ? sim.time : null;
    plan=null;
    error="";
    const {wave}=sim.observation();
    if(!total(wave.air) && !total(wave.ground)) {
      plan=emptyOrders();
      sim.setPlan(plan);
    }
    else void infer();
    update();
  }
  async function infer() {
    if(computing) return;
    computing=true;
    const current=revision;
    try {
      const result=await request("live",sim.observation());
      if(current===revision) {
        plan=result.orders;
        if(sim.auto) sim.setPlan(plan);
        timed=Boolean(result.timed);
      }
    } catch(e) {
      if(current===revision) error=e.message;
    } finally {
      computing=false;
      if(current!==revision && !plan) void infer();
      update();
    }
  }
  function policy(auto) {
    sim.setAuto(auto);
    tool=null;
    replan();
  }
  function chooseSector(i) {
    selected=i;
    if(i>=0) bearing.value=sim.directions[i];
    update();
  }
  function arm(kind) {
    tool=tool===kind?null:kind;
    update();
  }
  function place(kind,hit,existing) {
    if(!hit) return notify("Drop on a colored district or a sector card.");
    const wasAuto=sim.auto;
    const needsSetup=liveKinds[kind].row<2 && existing?.sector!==hit.sector;
    const message=sim.place(kind,hit,bearing.value,existing);
    if(message) return notify(message);
    selected=hit.sector;
    bearing.value=sim.directions[selected];
    tool=null;
    replan();
    notify(needsSetup ? liveKinds[kind].name+" ready in "+airSetupSeconds+"s" :
      wasAuto && !sim.auto ? "Manual defense active · Drag more defenders or select PPO" :
      liveKinds[kind].name+" · "+config.names[selected]+" · "+(sim.auto?"PPO":"Manual defense"));
  }
  function erase(piece) {
    if(!piece) return notify("Tap a placed unit to remove it.");
    sim.pieces=sim.pieces.filter(p=>p!==piece);
    replan();
    notify(liveKinds[piece.kind].name+" removed");
  }
  const ghost=el("div","sl-ghost");
  ghost.hidden=true;
  document.body.append(ghost);
  function pick(event,kind,piece) {
    if(!sim || drag || event.button!==0 || !event.isPrimary) return;
    event.preventDefault();
    event.stopPropagation();
    const origin=event.currentTarget;
    origin.setPointerCapture(event.pointerId);
    drag={kind,piece,id:event.pointerId,x:event.clientX,y:event.clientY,moved:false};
    ghost.replaceChildren($("#sl-"+kind+" svg").cloneNode(true),document.createTextNode(liveKinds[kind].name));
    ghost.classList.toggle("defense",!liveKinds[kind].lane);
    update();
  }
  function cancelDrag() {
    drag=null; hover=-1; ghost.hidden=true;
    if(active && sim) update();
  }
  document.addEventListener("pointermove",e=>{
    if(!drag || e.pointerId!==drag.id) return;
    if(!drag.moved && Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5) return;
    drag.moved=true;
    ghost.hidden=false;
    ghost.style.transform="translate("+(e.clientX+12)+"px,"+(e.clientY-45)+"px)";
    const target=map.locate(e.clientX,e.clientY);
    hover=target?.sector??-1;
    if(hover>=0) ghost.lastChild.textContent=config.names[hover];
    else ghost.lastChild.textContent=liveKinds[drag.kind].name;
    update();
  });
  document.addEventListener("pointerup",e=>{
    if(!drag || e.pointerId!==drag.id) return;
    const {kind,piece,moved}=drag;
    cancelDrag();
    if(!moved) {
      if(piece) chooseSector(piece.sector);
      else arm(kind);
      return;
    }
    const over=document.elementFromPoint(e.clientX,e.clientY);
    if(piece && over?.closest("#sl-remove")) return erase(piece);
    place(kind,map.locate(e.clientX,e.clientY),piece);
  });
  for(const type of ["pointercancel","lostpointercapture"]) document.addEventListener(type,e=>{
    if(drag?.id===e.pointerId) cancelDrag();
  });
  canvas.addEventListener("pointerdown",e=>{
    if(!sim || !e.isPrimary || e.button!==0) return;
    const box=canvas.getBoundingClientRect();
    let piece, nearest=19;
    for(const marker of markers) {
      const distance=Math.hypot(marker.x-e.clientX+box.left,marker.y-e.clientY+box.top);
      if(distance>nearest) continue;
      nearest=distance;
      piece=marker.piece;
    }
    if(tool) {
      e.stopImmediatePropagation();
      e.preventDefault();
      if(tool==="erase") erase(piece);
      else place(tool,map.locate(e.clientX,e.clientY));
    } else if(piece) {
      e.stopImmediatePropagation();
      pick(e,piece.kind,piece);
    }
  },true);
  for (const [kind,spec] of Object.entries(liveKinds)) {
    const button=el("button","sl-piece");
    button.id="sl-"+kind;
    button.disabled=true;
    button.title="Drag "+spec.name.toLowerCase()+" onto the map, or select and tap a sector";
    const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
    svg.setAttribute("viewBox","0 0 24 24");
    const shape=document.createElementNS(svg.namespaceURI,"path");
    shape.setAttribute("d",spec.path);
    shape.setAttribute("fill","currentColor");
    svg.append(shape);
    button.append(svg,el("strong","",spec.name),el("small","",spec.delay?spec.delay+"s":""));
    button.onpointerdown=e=>pick(e,kind);
    button.onclick=e=>{if(e.detail===0) arm(kind);};
    $(spec.lane?"#sl-attacks":"#sl-resources").append(button);
  }
  bearing.onchange=()=>{
    if(selected>=0) {
      sim.setDirection(selected,bearing.value);
      replan();
      notify(config.names[selected]+" · from "+bearing.value+" · "+sim.airCost(selected)+" pts per miss");
    }
  };
  $("#sl-ppo").onclick=()=>policy(true);
  $("#sl-manual").onclick=()=>policy(false);
  $("#sl-pause").onclick=()=>{
    if(error && sim.auto) { replan(); return; }
    paused=!paused; previous=null; update();
  };
  $("#sl-remove").onclick=()=>arm("erase");
  $("#sl-reset").onclick=reset;
  $("#sl-export").onclick=()=>{
    const url=URL.createObjectURL(new Blob([JSON.stringify({stopped:sim.stops,through:sim.leaks,
      disruption:sim.loss,avoided:sim.saved,events:sim.history},null,2)],{type:"application/json"}));
    const a=el("a"); a.href=url; a.download="sovereign-live.json"; a.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  function present(active) {
    board.classList.toggle("sl-presenting",active);
    $("#sl-present").textContent=active?"Exit view":"Present";
    $("#sl-present").setAttribute("aria-pressed",String(active));
  }
  $("#sl-present").onclick=()=>present(!board.classList.contains("sl-presenting"));
  document.addEventListener("keydown",e=>{
    if(!active || e.key!=="Escape") return;
    if(drag) cancelDrag();
    else if(tool) arm(tool);
    else present(false);
  });
  $("#sl-in").onclick=()=>map?.zoomBy(1.3);
  $("#sl-out").onclick=()=>map?.zoomBy(1/1.3);
  $("#sl-fit").onclick=()=>{map?.focus(-1); chooseSector(-1);};
  function reset() {
    if(!config) return;
    sim=new LiveBoard(config);
    selected=hover=-1;
    effects=[]; markers=[]; tool=null; notice=""; noticeUntil=0; uiTime=-1;
    paused=false; previous=null;
    bearing.value="N";
    $("#sl-events").replaceChildren(el("p","","No attacks yet. Drop a unit to start."));
    map.focus(-1);
    replan();
  }
  function update() {
    if(!sim || !active) return;
    const {wave,ready}=sim.observation();
    const incoming=total(wave.air)+total(wave.ground);
    const waiting=sim.auto && !plan;
    const state=error && sim.auto?"Retry":paused?"Paused":drag?.piece?"Moving unit":waiting?"PPO thinking":incoming?"Live":sim.cooldowns.length?"Recovering":"Ready";
    $("#sl-state").textContent=state;
    $("#sl-clock").textContent=timeText(sim.time);
    $("#sl-count").textContent=incoming;
    $("#sl-stops").textContent=sim.stops;
    $("#sl-leaks").textContent=sim.leaks;
    $("#sl-score").textContent=sim.loss;
    $("#sl-saved").textContent=sim.saved;
    $("#sl-pause").textContent=error && sim.auto?"Retry PPO":paused?"Resume":"Pause";
    $("#sl-export").disabled=!sim.history.length;
    $("#sl-ppo").setAttribute("aria-pressed",String(sim.auto));
    $("#sl-manual").setAttribute("aria-pressed",String(!sim.auto));
    $("#sl-remove").setAttribute("aria-pressed",String(tool==="erase"));
    $("#sl-selection").textContent=liveKinds[tool]?.name??(tool==="erase"?"Erase":"");
    $("#sl-direction-note").textContent=selected>=0?config.names[selected]+" · "+sim.airCost(selected)+" pts / air":"Applies to new air units";
    for (const [kind,spec] of Object.entries(liveKinds)) {
      const button=$("#sl-"+kind);
      button.disabled=false;
      button.setAttribute("aria-pressed",String(tool===kind));
      if(spec.row!==undefined) {
        const row=spec.row;
        const assigned=sim.manualOrders()[row];
        const n=sim.auto?ready[row]:ready[row]-total(assigned);
        button.querySelector("small").textContent=row===0 ? (sim.auto?ready[0]+" in stock":(Math.min(4,ready[0])-total(assigned))+" free") : n+(sim.auto?" ready":" free");
      }
    }
    const orders=orderOfPlay();
    const summary=$("#sl-plan");
    const refresh=sim.cooldowns.length ? " · Return in "+Math.ceil(Math.min(...sim.cooldowns.map(c=>c.until))-sim.time)+"s":"";
    coverage=orders?sim.coverage(orders, sim.auto && timed):null;
    let text=sim.auto?"PPO air units need 2s to set up.":"Fighters and interceptors need "+airSetupSeconds+"s to set up.";
    if(incoming && coverage) {
      text=(sim.auto?(timed?"Live PPO":"PPO"):"Manual")+" covers "+coverage.assignments.size+"/"+coverage.ids.size+
        (sim.auto && timed?" in the next arrival group":" before impact")+" · "+coverage.exposed+" points exposed";
      if(!sim.auto && plan) {
        const ppoExposure=sim.coverage(plan,timed,false).exposed;
        if(timed) {
          const manualExposure=sim.coverage(orders,true).exposed;
          text+=" · Next group exposes "+manualExposure+" pts with Manual, "+ppoExposure+" pts with Live PPO";
        } else {
          text+=" · PPO "+ppoExposure+" pts";
        }
      }
    }
    if(coverage?.late.size) text+=" · "+coverage.late.size+" too late for setup";
    summary.textContent=(sim.auto && error) || (!orders?"Updating PPO…":text+refresh);
    if(!sim.history.length) $("#sl-events p").textContent=incoming?
      "Awaiting arrivals. Move a unit to change the response.":"No attacks yet. Drop a unit to start.";
    tip.textContent=hover>=0?"Drop in "+config.names[hover]:
      tool==="erase"?"Tap a unit to remove it · Esc to finish":
      tool?"Tap a sector to place "+liveKinds[tool].name.toLowerCase():
      performance.now()<noticeUntil?notice:
      incoming?"Drag a unit or its arrival marker to move it":
      "Drop a plane, missile or ground unit on a sector";
    render();
  }
  function log(event) {
    const list=$("#sl-events");
    list.querySelector("p")?.remove();
    const name=event.kind==="ground"?"Ground unit":liveKinds[event.kind].name;
    const line=el("div",event.stopped?"blocked":"missed");
    line.append(el("strong","",timeText(event.time)+" · "+config.names[event.sector]+" · "+event.mode),
      el("span","",event.stopped?liveKinds[event.defense].name+" stopped "+name.toLowerCase()+" · saved "+event.cost:
      name+" through"+(event.setupLate?" · defense still setting up":"")+" · +"+event.disruption+" disruption"));
    list.prepend(line);
    if(list.children.length>40) list.lastChild.remove();
  }
  function label(c,i,box,color,highlighted) {
    const {width:w,height:h}=box;
    const compact=w<180;
    const {wave}=sim.observation(),orders=sim.auto?coverage?.used:sim.manualOrders();
    c.beginPath();
    c.roundRect(-w/2,-h/2,w,h,10);
    c.fillStyle=highlighted?"#163f5b":"#06192bf7";
    c.fill();
    c.lineWidth=highlighted?2:1;
    c.strokeStyle=highlighted?"#fff":color;
    c.stroke();
    c.textAlign="left";
    const left=-w/2+(compact?7:12);
    function line(text,y,ink,size,weight=600) {
      c.font=weight+" "+size+"px Inter, sans-serif";
      c.fillStyle=ink;
      c.fillText(text,left,y,w-14);
    }
    line(config.names[i],compact?-16:-21,color,compact?12:15,700);
    if(!compact) {
      c.textAlign="right";
      c.fillStyle="#e5effa"; c.font="600 12px Inter";
      c.fillText(sim.directions[i]+" · "+sim.airCost(i)+" pts/air",-left,-21);
      c.textAlign="left";
    }
    const air=wave.air[i],g=wave.ground[i];
    line(air+" air  ·  "+g+" ground",4,air+g?"#ffc082":"#d4e2ed",compact?11:14);
    const defense=orders && (compact?(orders[0][i]+orders[1][i])+" air · "+orders[2][i]+" ground":
      orders[1][i]+(orders[1][i]===1?" fighter":" fighters")+" · "+orders[0][i]+" int. · "+orders[2][i]+" support");
    line(!orders?"Planning…":compact?"Def. "+defense:defense,compact?23:28,"#82e6ff",compact?10:13);
  }
  function draw(c,project,hubs,burst) {
    markers=[];
    const seen=[];
    const pos=p=>{
      const [px,py]=project(p.point);
      let x=px+(p.offset?.[0]??0),y=py+(p.offset?.[1]??0);
      for(let k=1;k<55 && seen.some(p=>Math.hypot(x-p.x,y-p.y)<36);k++) {
        const radius=27*Math.sqrt(k);
        x=px+Math.cos(k*2.4)*radius;
        y=py+Math.sin(k*2.4)*radius;
      }
      p.offset=[x-px,y-py];
      seen.push({x,y});
      return [x,y];
    };
    function ring(x,y,r,ink,width,frac=1,fill) {
      c.beginPath(); c.arc(x,y,r,-Math.PI/2,2*Math.PI*frac-Math.PI/2);
      if(fill){c.fillStyle=fill;c.fill();}
      c.lineWidth=width; c.strokeStyle=ink; c.stroke();
    }
    function line(x,y,a,b,color,width) {
      c.beginPath();c.moveTo(x,y);c.lineTo(a,b);
      c.lineWidth=width;c.strokeStyle=color;c.stroke();
    }
    function glyph(kind,x,y,angle,color,scale=1) {
      c.save();c.translate(x,y);c.rotate(angle);c.scale(scale,scale);c.translate(-12,-12);
      c.fillStyle=color;c.strokeStyle="#061725";c.lineWidth=2;
      c.stroke(paths[kind]);c.fill(paths[kind]);c.restore();
    }
    for(const p of sim.pieces) {
      const spec=liveKinds[p.kind], [x,y]=pos(p);
      const [px,py]=project(p.point);
      const busy=sim.cooldowns.find(k=>k.id===p.id);
      const setup=p.at===null?Math.max(0,p.readyAt-sim.time):0;
      const ink=busy?"#9fb4c5":setup?"#ffd366":spec.lane?(spec.lane==="air"?"#ff9368":"#ffd366"):"#68e7ff";
      const u=p.at===null?(busy?(busy.until-sim.time)/6:1):Math.max(0,(p.at-sim.time)/spec.delay);
      const moving=spec.lane && !reduced.matches;
      const bearingAngle=spec.lane==="air"?compass.indexOf(sim.directions[p.sector])*Math.PI/4+Math.PI:0;
      c.save();
      if(drag?.piece===p) c.globalAlpha=.46;
      if(x!==px || y!==py) line(x,y,px,py,ink+"77",1);
      ring(x,y,16,"#7991a5",1,1,"#06182cf5");
      ring(x,y,16,ink,3,setup && !busy?1-setup/airSetupSeconds:u);
      if(!moving) glyph(p.kind,x,y,bearingAngle,ink,.91);
      if(spec.lane) {
        const seconds=Math.max(0,Math.ceil(p.at-sim.time));
        const labelY=moving?y+5:y+31;
        c.font="750 13px Inter";
        c.strokeStyle="#06182c";c.lineWidth=3;c.strokeText(seconds,x,labelY);
        c.fillStyle=ink;c.fillText(seconds,x,labelY);
      }
      if(moving) {
        const position=travellingPosition(p,sim.time);
        const [tx,ty]=project(position);
        const travelX=tx+x-px,travelY=ty+y-py;
        let angle=bearingAngle;
        if(spec.lane==="air" && sim.time<p.at) {
          const next=travellingPosition(p,sim.time+.05);
          angle=Math.atan2(next[0]-position[0],position[1]-next[1]);
        }
        line(x,y,travelX,travelY,ink+"99",2);
        glyph(p.kind,travelX,travelY,angle,ink,1.05);
        markers.push({x:travelX,y:travelY,piece:p});
      }
      if(busy || setup) {
        const remaining=Math.max(setup,busy?busy.until-sim.time:0);
        c.font="700 12px Inter";c.fillStyle="#dce9f5";
        c.fillText(Math.ceil(remaining)+"s",x,y+31);
      }
      if(spec.lane && coverage?.ids.has(p.id)) {
        const defense=coverage.assignments.get(p.id);
        const dx=x+15,dy=y-14;
        ring(dx,dy,10,defense?"#66e4ff":"#ff875d",1.5,1,"#061929");
        if(defense) glyph(defense,dx,dy,0,"#78ecff",.65);
        else {
          c.fillStyle="#ffab81"; c.font="800 13px Inter"; c.fillText("!",dx,dy+5);
        }
      }
      markers.push({x,y,piece:p});
      c.restore();
    }
    for(const fx of effects) {
      const {event:e,point,from}=fx;
      const [px,py]=project(point);
      const x=px+(fx.offset?.[0]??0),y=py+(fx.offset?.[1]??0);
      const u=(sim.time-e.time)/1.55;
      const color=e.stopped?"#6ff9bb":"#ff986f";
      const air=liveKinds[e.kind].lane==="air";
      c.save();
      c.globalAlpha=Math.min(1,3*(1-u));
      if(!reduced.matches) {
        if(e.stopped && air) {
          if(u<.29) {
            const origin=project(from||hubs[e.sector]);
            const x0=origin[0]+(fx.sourceOffset?.[0]??0),y0=origin[1]+(fx.sourceOffset?.[1]??0);
            const a=Math.hypot(x0-x,y0-y)<35?x-46:x0;
            const b=a!==x0?y+45:y0;
            const t=u/.29;
            glyph(e.defense,a,b,Math.atan2(y-b,x-a)+Math.PI/2,"#83efff",1.1);
            line(a,b,a+(x-a)*t,b+(y-b)*t,"#83efff",3);
            ring(a+(x-a)*t,b+(y-b)*t,3,"#fff",1,1,"#7df2ff");
            glyph(e.kind,x,y,compass.indexOf(e.direction)*Math.PI/4+Math.PI,"#ff9c63");
          } else if(u<.85) {
            const v=(u-.29)/.56;
            glyph(e.kind,x+v*12,y+v*v*40,4*v,"#eb8453",1-v);
            burst(x,y,v);
          }
        } else {
          ring(x,y,12+u*40,color,3);
          if(e.stopped) glyph("support",x,y,0,color,1.4);
        }
      }
      const msg=e.stopped?(air?"Shot down":"Blocked"):"+"+e.cost+" disruption";
      c.font="700 13px Inter";
      const w=c.measureText(msg).width+16;
      c.fillStyle="#07192af5"; c.fillRect(x-w/2,y-39-u*16,w,23);
      c.fillStyle=color;c.fillText(msg,x,y-23-u*16);
      c.restore();
    }
  }
  const layer={draw,label};
  function render() {
    if(!map || !active || !sim) return;
    map.render({sectors:config.names,live:layer,editing:hover>=0?hover:selected});
  }
  function tick(now) {
    if(!active) return;
    const dt=previous===null?0:Math.min(.12,(now-previous)/1000)*Number($("#sl-speed").value);
    previous=now;
    if(!paused && !drag?.piece && !document.hidden && !(sim.auto && (error || !plan)) &&
        (sim.pieces.some(p=>p.at!==null || p.readyAt>sim.time) || sim.cooldowns.length || effects.length)) {
      // A preview can precede a contact by several seconds. Refresh with the
      // exact remaining timers before consuming resources at that contact.
      const nextArrival=Math.min(...sim.pieces.filter(p=>p.at!==null).map(p=>p.at));
      const needsContactPlan=sim.auto && timed && nextArrival<=sim.time+dt && requestedContact!==nextArrival;
      const result=sim.advance(dt,needsContactPlan?null:orderOfPlay());
      if(needsContactPlan && !result && sim.time===nextArrival) replan();
      effects=effects.filter(f=>sim.time-f.event.time<1.55);
      if(result) {
        for(const fx of result) { effects.push(fx); log(fx.event); }
        replan();
      }
      if(uiTime!==Math.floor(sim.time)) {uiTime=Math.floor(sim.time);update();}
      else render();
    }
    if(notice && performance.now()>noticeUntil) {notice="";update();}
    frame=requestAnimationFrame(tick);
  }
  function hide() {
    active=false;
    cancelAnimationFrame(frame);
    cancelDrag();
    present(false);
    previous=null;
  }
  document.addEventListener("visibilitychange",()=>{previous=null;});
  async function open() {
    if(active && sim) return;
    active=true;
    if(!map) {
      if(loading) return;
      loading=true;
      try {
        const [geo,settings]=await Promise.all([request("map",{}),request("live",{})]);
        config=settings;
        map=createSovereignMap(canvas,geo,i=>{chooseSector(i); if(i<0) map.focus(-1);});
        reset();
        for(const b of nodes("#sd-live button,#sd-live select")) if(b.id!=="sl-export") b.disabled=false;
      } catch(e) {
        tip.textContent=e.message;
        $("#sl-state").textContent="Unavailable";
        return;
      } finally {loading=false;}
    }
    if(!active) return;
    update();
    frame=requestAnimationFrame(tick);
  }
  for(const b of nodes("#sd-live button,#sd-live select")) b.disabled=true;
  return {open,hide};
}
