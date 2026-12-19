"use strict";
function icon(name) {
  const svg=document.createElementNS("http://www.w3.org/2000/svg","svg");
  for(const [key,value] of Object.entries({viewBox:"0 0 24 24",fill:"none",stroke:"currentColor","stroke-width":1.8,"stroke-linecap":"round","stroke-linejoin":"round","aria-hidden":true})) svg.setAttribute(key,value);
  for(const [tag,attrs] of ICONS[name]) {
    const node=document.createElementNS(svg.namespaceURI,tag);
    for(const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    svg.append(node);
  }
  return svg;
}
for (const node of nodes("[data-icon]")) node.replaceChildren(icon(node.dataset.icon));

function applyTheme(dark) {
  document.documentElement.dataset.theme=dark?"dark":"light";
  const button=$("#theme");
  button.setAttribute("aria-pressed",String(dark));
  button.title=dark?"Switch to light mode":"Switch to dark mode";
  button.replaceChildren(icon(dark?"sun":"moon"));
}
applyTheme(document.documentElement.dataset.theme==="dark");
$("#theme").onclick=()=>{
  applyTheme(document.documentElement.dataset.theme!=="dark");
  try { localStorage.setItem("crc-theme",document.documentElement.dataset.theme); } catch {}
};

function incidentButton(incident) {
  const units=current().state.units.filter(u=>u.target===incident.id);
  const button=el("button","incident"+(selected?.incident===incident.id?" selected":""));
  button.style.setProperty("--kind",palette[incident.kind]);
  const badge=el("span","kind-icon");
  badge.append(icon(glyph[incident.kind]));
  const detail=el("span","detail");
  const title=el("b","",incident.title);
  const info=el("small");
  info.append(icon("map-pin"),el("span","",incident.location));
  detail.append(title,info);
  const progress=el("span","severity");
  const value=incident.severity;
  const level=value>=7.5?"High":value>=5?"Medium":"Low";
  progress.style.setProperty("--level",level==="High"?"var(--red)":level==="Medium"?"var(--gold)":"var(--mint)");
  const scale=el("span","scale");
  scale.setAttribute("aria-hidden","true");
  for(let i=0;i<3;i++){
    const bar=el("i");
    if(i<=(level==="Low"?0:level==="Medium"?1:2))bar.className="lit";
    scale.append(bar);
  }
  progress.append(scale,el("b","",value.toFixed(1)));
  progress.setAttribute("aria-label",level+" severity, "+value.toFixed(1)+" out of 10");
  progress.title=level+" severity · "+value.toFixed(1)+" out of 10";
  if(units.length) {
    const status=el("span","assigned");
    status.append(icon("route"),String(units.length));title.append(status);
  }
  button.append(badge,detail,progress,icon("chevron-right"));
  button.title="Inspect #"+incident.id+" · "+incident.risk+" exposed · "+units.length+" assigned";
  button.onclick=()=>{
    if(pending)cancelPlacement();
    playState(false);
    selected={incident:incident.id};
    centerMap(current().map.points[incident.node]);
    render();
    revealMap();
  };
  return button;
}
function revealMap(){
  if(matchMedia("(max-width:880px)").matches) $(".map-panel").scrollIntoView({block:"center"});
}
function renderFleet(state) {
  const names={fire:"Fire",medical:"Medical",police:"Police",rescue:"Rescue",relief:"Relief"};
  const rows=[];
  for(const kind of current().map.sectors) {
    const row=el("div","team");
    row.style.setProperty("--kind",palette[kind]);
    const label=el("span");
    label.append(icon(vehicles[kind]),names[kind]);
    const units=el("div");
    for(const u of state.units.filter(unit=>unit.kind===kind)) {
      const btn=el("button",selected?.unit===u.id?"selected":"");
      btn.append(el("i"),u.id);
      btn.dataset.status=u.status;
      btn.title=u.id+" · "+u.mode+" · "+u.status+(u.target?" → #"+u.target:"")+(u.eta?" · ETA "+u.eta+(page==="city"?" min":" h"):"");
      btn.setAttribute("aria-label",btn.title);
      btn.onclick=()=>{
        if(pending)cancelPlacement();
        selected={unit:u.id};
        centerMap(u.xy,u.route);
        render();
        revealMap();
      };
      units.append(btn);
    }
    const controls=el("aside","team-controls");
    for(const add of [false,true]){
      const button=el("button");
      button.title=(add?"Add ":"Remove ")+kind+" unit";
      button.setAttribute("aria-label",button.title);
      button.append(icon(add?"plus":"minus"));
      button.disabled=state.tick>=state.horizon || (!add && !units.children.length);
      button.onclick=()=>editFleet(kind,add);
      controls.append(button);
    }
    row.append(label,units,controls);
    rows.push(row);
  }
  $("#fleet").replaceChildren(...rows);
}
function editFleet(kind,add,id){
  playState(false);
  if(pending)cancelPlacement();
  render();
  const run=current(),dialog=$("#edit-fleet"),sel=$("#fleet-choice");
  const title=kind[0].toUpperCase()+kind.slice(1);
  $("#fleet-edit-title").textContent=(add?"Add ":"Remove ")+title+" unit";
  $("#fleet-question").textContent=add?"Transport":"Unit";
  const modes={road:"Road"};
  if(page==="national")Object.assign(modes,kind==="relief"?{water:"Water"}:{air:"Air"});
  const members=run.state.units.filter(u=>u.kind===kind);
  options(sel,add?modes:Object.fromEntries(members.map(u=>[u.id,u.id+" · "+u.mode+" · "+u.status+(u.target?" → #"+u.target:"")])),id);
  const describe=()=>{
    const target=members.find(u=>u.id===sel.value)?.target;
    $("#fleet-hint").textContent=add?"Choose a position on the map for the new unit and its home station."+
      (kind==="relief"?" Includes "+(sel.value==="water"?5:10)+" relief supplies.":""):
      (target?"Incident #"+target+" will need another responder. ":"")+"This removes the unit for this run."+
      (kind==="relief"?" Depot stock stays in place.":"");
  };
  sel.onchange=describe;describe();
  $("#fleet-apply").textContent=add?"Choose on map":"Remove unit";
  $("#fleet-form").onsubmit=e=>{
    e.preventDefault();dialog.close();
    if(run!==current())return;
    if(add){place("add_unit",{kind,mode:sel.value});revealMap();canvas.focus({preventScroll:true});}
    else void sendEvent("remove_unit",{unit:sel.value});
  };
  dialog.showModal();
}

let previewRoute=null;
function showAssignment(call) {
  const panel=$("#map-selection");
  const run=current(), state=run.state;
  const label=el("div");
  const team=state.units.filter(u=>u.target===call.id);
  const need=Object.entries(call.required).map(([k,v])=>v+" "+k).join(" + ");
  label.append(el("strong","","#"+call.id+"  "+call.title),el("small","",call.location+" · "+call.risk+" exposed · Needs "+need));
  if(team.length) label.append(el("small","",team.map(u=>u.id+" "+(u.eta?"ETA "+u.eta+(page==="city"?"m":"h"):"on scene")).join(" · ")));
  const close=el("button","square");
  close.append(icon("x"));close.setAttribute("aria-label","Clear map selection");
  close.onclick=()=>{selected=null;render();};
  const choices=el("div","dispatch-choices");
  const move=el("button","move-call","Move");
  move.prepend(icon("map-pin"));
  move.onclick=()=>{place("relocate",{id:call.id});canvas.focus({preventScroll:true});};
  const remove=el("button","delete-call","Delete");
  remove.prepend(icon("trash"));
  remove.onclick=()=>confirmDeletion(call);
  label.append(choices,move,remove);
  panel.replaceChildren(label,close);
  panel.hidden=false;
  if(playing || pending || team.length===Object.values(call.required).reduce((a,b)=>a+b,0)) return;
  choices.textContent="Checking routes…";
  api(runUrl(run,"options/"+call.id)).then(list=>{
    if(run.state!==state || !choices.isConnected) return;
    choices.replaceChildren();
    if(!list.length) choices.textContent="No compatible unit available";
    for(const item of list) {
      const btn=el("button","","Send "+item.unit+" · "+item.eta+(page==="city"?"m":"h"));
      btn.title="Dispatch "+item.kind+" unit";
      btn.onmouseenter=btn.onfocus=()=>{previewRoute=item.route;draw();};
      btn.onmouseleave=btn.onblur=()=>{previewRoute=null;draw();};
      btn.onclick=()=>{
        previewRoute=null;
        void sendEvent("dispatch",{unit:item.unit,id:call.id});
      };
      choices.append(btn);
    }
  }).catch(error=>choices.textContent=error.message);
}

function confirmDeletion(call){
  const run=current();
  playState(false);
  render();
  const unitNames=run.state.units.filter(u=>u.target===call.id).map(u=>u.id);
  $("#delete-target").textContent="#"+call.id+" · "+call.title+" · "+call.location;
  $("#delete-effects").textContent=unitNames.length
    ? "This removes the incident and returns "+unitNames.join(", ")+" to the available fleet."
    : "This removes the incident from the map and queue.";
  const dialog=$("#delete-call");
  $("#confirm-delete").onclick=()=>{
    dialog.close();
    if(current()===run)void sendEvent("delete",{id:call.id});
  };
  dialog.showModal();
}

function showReport() {
  const s=current().state,m=s.metrics;
  playState(false);
  const unit=page==="city"?" min":" h";
  $("#run-info").textContent=scenarios[page][s.condition]+" · Seed "+s.seed+" · "+dispatchers[s.policy];
  $("#report-title").textContent=s.tick===s.horizon?"Simulation complete":"Response timeline";
  $("#summary").textContent=m.resolved+" resolved · "+m.active+" active · "+(m.response===null?"Awaiting first response":m.response+unit+" average first response");
  $("#chart-title").textContent=s.mode==="national"?"People reached by hour":"Cumulative civilian harm";
  if(s.mode==="national") {
    const [day,threeDays]=coverageCells(m);
    $("#summary").textContent+=". "+$("#reached").textContent+" of "+$("#affected").textContent+" people reached. Coverage within 24 hours "+day+" · within 72 hours "+threeDays+".";
  } else $("#summary").textContent+=" · "+whole.format(m.harm)+" civilian harm";
  if(!$("#history").open) $("#history").showModal();
  render();
}
$("#timeline").onclick=showReport;
$("#compare-report").onclick=()=>{$("#history").close();$("#compare").click();};
$("#event-intensity").oninput=e=>$("#intensity-value").value=e.target.value;
$("#config").onclick=()=>{
  playState(false);
  render();
  $("#settings").showModal();
};
$("#settings-form").onsubmit=e=>{
  e.preventDefault();$("#settings").close();void newRun();
};
$("#settings").onclose=()=>{
  if(!current())return;
  $("#scenario").value=current().state.condition;
  $("#seed").value=current().state.seed;
};
$("#policy").onchange=async()=>{
  const run=current(),policy=$("#policy").value;
  playState(false);
  if(!run || busy) {
    if(run)$("#policy").value=run.state.policy;
    message("Wait for the current tick to finish.");
    return;
  }
  busy=true;
  try {
    run.buffer=null;
    run.state=await api(runUrl(run,"policy"),{policy});
    if(current()===run) message(policy==="manual"?"Select a call to send units manually.":"Dispatcher changed to "+dispatchers[policy]);
  }catch(error){message(error.message,true);}
  finally {
    busy=false;
    if(current()===run){$("#policy").value=run.state.policy;render();}
  }
};
for(const [i,button] of nodes(".speeds button").entries()) button.onclick=()=>{
  for(const tab of nodes(".speeds button")) tab.setAttribute("aria-pressed",String(tab===button));
  speed=2**i;
};
$(".identity").onclick=()=>{if(page==="city") $("#fit").click();else void switchPage("city");};
$("#help").onclick=()=>{playState(false);render();$("#guide").showModal();};
function closeLayers() {
  $(".map-layers").hidden=true;
  $("#layers").setAttribute("aria-expanded","false");
}
$("#layers").onclick=()=>{
  const box=$(".map-layers");
  box.hidden=!box.hidden;
  $("#layers").setAttribute("aria-expanded",String(!box.hidden));
};
document.addEventListener("click",e=>{if(!e.target.closest("#layers,.map-layers")) closeLayers();});
for(const id of ["heat","depth","district-labels","corridors"]) $("#"+id).onclick=e=>{
  const b=e.currentTarget;
  b.setAttribute("aria-pressed",String(b.getAttribute("aria-pressed")!=="true"));
  paintBase();draw();
};
document.addEventListener("keydown",e=>{
  if(e.target.closest("input,select,textarea,dialog") || $("dialog[open]") || e.ctrlKey || e.altKey || e.metaKey || e.repeat)return;
  if(e.key==="?") $("#help").click();
  if(!usingMap())return;
  if(e.code==="Space" && !e.target.closest("button")) {e.preventDefault();$("#play").click();}
  if(e.code==="Period")$("#step").click();
});

let audioEngine;
function tone(hz) {
  if(!audioEngine || $("#audio").getAttribute("aria-pressed")!=="true")return;
  const t=audioEngine.currentTime;
  const osc=audioEngine.createOscillator(),gain=audioEngine.createGain();
  osc.frequency.value=hz;
  gain.gain.setValueAtTime(0,t);
  gain.gain.linearRampToValueAtTime(.08,t+.016);
  gain.gain.exponentialRampToValueAtTime(.001,t+.25);
  osc.connect(gain).connect(audioEngine.destination);
  osc.start();osc.stop(t+.26);
}
$("#audio").onclick=async()=>{
  const b=$("#audio"),active=b.getAttribute("aria-pressed")!=="true";
  audioEngine??=new AudioContext();
  await audioEngine.resume();
  b.setAttribute("aria-pressed",String(active));
  b.title=active?"Mute sound":"Enable sound";
  b.setAttribute("aria-label",b.title);
  b.replaceChildren(icon(active?"volume-2":"volume-x"));
  tone(660);
};
function announceChanges(before,after) {
  if(before.incidents.length!==after.incidents.length)tone(370);
  else if(before.metrics.resolved<after.metrics.resolved)tone(880);
}

void initialize();

document.fonts.ready.then(()=>{if(usingMap())resize();});

function scoreBars(scores,coverage=false) {
  const group=el("div","score-bars");
  const max=coverage?1:Math.max(1,...Object.values(scores));
  const entries=Object.entries(scores).sort((a,b)=>coverage?b[1]-a[1]:a[1]-b[1]);
  const best=entries[0]?.[1];
  for(const [id,value] of entries) {
    const row=el("div",value===best?"best":"");
    const bar=el("div");
    const fill=el("span");
    fill.style.width=(100*value/max)+"%";
    bar.append(fill);
    row.append(el("span","",dispatchers[id]),bar,el("b","",coverage?coveragePercent(value):whole.format(Math.round(value))));
    group.append(row);
  }
  return group;
}

function coverageComparison(metrics,showDetails=false) {
  const rows=Object.entries(metrics||{}).sort(([,a],[,b])=>b.reached24-a.reached24 || b.reached72-a.reached72);
  if(!rows.length) return el("p","muted","Coverage data is unavailable for this scenario.");
  const content=document.createDocumentFragment();
  const scores=Object.fromEntries(rows.filter(([,m])=>m.affected!==0).map(([id,m])=>[id,m.reached24]));
  if(Object.keys(scores).length) content.append(scoreBars(scores,true));
  const headers=["Dispatcher"];
  if(showDetails) headers.push("Resolved","Avg. response");
  headers.push("24-hour coverage","72-hour coverage");
  const table=resultTable(headers,rows.map(([id,m])=>{
    const details=showDetails?[m.resolved,m.response===null?"—":m.response+" h"]:[];
    return [dispatchers[id],...details,...coverageCells(m)];
  }));
  table.classList.add("coverage-table");
  content.append(table,el("p","muted",coverageNote));
  return content;
}

function scenarioScores(stats,mode){
  const card=el("section","benchmark");
  const header=el("div");
  const title=el("h3","",mode==="city"?"Mean civilian harm":"Mean 24-hour coverage");
  const select=el("select");
  select.setAttribute("aria-label","Benchmark scenario");
  options(select,Object.fromEntries(Object.keys(stats).map(key=>[key,scenarios[mode][key]])),runs[mode]?.state.condition);
  header.append(title,select);
  const summary=el("p","muted");
  const graph=el("div");
  function update(){
    const data=stats[select.value];
    const national=mode==="national";
    graph.replaceChildren(national?coverageComparison(data.coverage):scoreBars(data.mean_harm));
    summary.textContent=data.paired_runs+" paired scenarios · "+(national?"Higher coverage is better.":"Lower scores indicate less harm.");
  }
  select.onchange=update;
  card.append(header,summary,graph);
  update();
  return card;
}

function showBriefing(state){
  const box=el("section");
  box.id="briefing";
  const national=state.mode==="national";
  const units=state.units.filter(u=>u.status==="en route").length;
  const onSite=state.units.filter(u=>u.status==="on scene").length;
  const total=Object.values(state.stock).reduce((sum,v)=>sum+v,0);
  const cells=[["En route",units],["On scene",onSite],["Road closures",state.blocked.length],
    national?["Relief stock",total]:["Property damage",whole.format(Math.round(state.metrics.property))]];
  for(const [name,value] of cells){
    const item=el("div");
    item.append(el("small","",name),el("b","",value));box.append(item);
  }
  $(".incident-panel").append(box);
}

