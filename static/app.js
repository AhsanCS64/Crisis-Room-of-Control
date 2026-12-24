"use strict";

const $ = (selector) => document.querySelector(selector);
const nodes = (selector) => [...document.querySelectorAll(selector)];
const palette = {
  building_damage:"#ff9b48", fire:"#ff5148", medical:"#12cc9b", safety:"#a579ff", police:"#a579ff",
  flood:"#53bafa", rescue:"#ff9162", relief:"#52bbfc", landslide:"#ffbd52", quake:"#ff5148",
};
const glyph = {building_damage:"building", fire:"flame", medical:"cross", safety:"shield", police:"shield", flood:"waves", rescue:"life-buoy", relief:"package", landslide:"mountain", quake:"zap"};
const vehicles = {fire:"truck",medical:"ambulance",police:"car-front",rescue:"life-buoy",relief:"package"};
const dispatchers = {learned:"MaskablePPO",hybrid:"PPO + Priority",nearest:"Nearest unit", priority:"Priority", optimizer:"Optimizer", manual:"Manual"};
const scenarios = {
  city: {normal:"Standard", surge:"Incident surge", blockage:"Road blockage", outage:"Unit outage"},
  national: {flood:"River flood", landslide:"Hill landslides", quake:"Earthquake", monsoon:"Monsoon cascade",
    cascade:"Earthquake cascade", depot:"Depot failure", blockage:"Highway disruption", shortage:"Team shortage"},
};
const runs = {};
let learnedAvailable = {};
let evaluation = {};
let evaluationRequest;
const canvas = $("#map");
const workspaceContent = $("#workspace-content");
const ctx = canvas.getContext("2d");
const basemap = $("#basemap");
const mapCache = basemap.getContext("2d",{alpha:false});
const chart = $("#chart");
let page = "city";
let evaluationOrigin = "vision";
let playing = false;
let busy = false;
let pending = null;
let selected = null;
let timer = null;
let pointer = null;
let hovering = null;
let dimensions = {width: 0, height: 0, pixel: 1};
let view = {zoom: 1, x: 0, y: 0};
let damagePrediction, damageExample = false, damageReady = false, damageBusy = false;
const damagePreviews = {before:"",after:""};
let locatedCandidate = null;
let toastTimer = null;
let playback = 0, speed = 1;
let expanded = false;
let scheduledResize = 0;
let scheduledDraw = 0;
let redrawBase = false;
let visionColors = {};
let galleryItems = [];
let searchRevision = 0;
const runRequests = {};

function current() { return runs[page]; }
function usingMap() { return ["city","national"].includes(page) && Boolean(current()); }
function el(tag, className, text) {
  const item = document.createElement(tag);
  if (className) item.className = className;
  if (text !== undefined) item.textContent = text;
  return item;
}

function options(select, choices, value) {
  select.replaceChildren(...Object.entries(choices).map(([id, label]) => new Option(label, id)));
  if (value in choices) select.value = value;
}

async function api(path, data) {
  return transport(path, data);
}

function message(text, error = false) {
  const toast = $("#toast");
  clearTimeout(toastTimer);
  toast.textContent = text;
  toast.classList.toggle("error", error);
  toast.hidden = false;
  toastTimer = setTimeout(() => { toast.hidden = true; }, 4250);
}

function playState(active) {
  playing = active;
  if (!active) stopUnitAnimation();
  playback += 1;
  clearTimeout(timer);
  timer = null;
  const button = $("#play");
  button.replaceChildren(icon(active ? "pause" : "play"), document.createTextNode(active ? "Pause" :
    current()?.state.tick >= current()?.state.horizon ? "Done" : current()?.state.tick ? "Resume" : "Start"));
  $(".clock").classList.toggle("live", active);
  $("#clock-status").textContent = active ? "RUNNING" : current()?.state.tick >= current()?.state.horizon ? "COMPLETE" : "PAUSED";
}

async function newRun() {
  playState(false);
  cancelPlacement();
  const mode = page;
  const revision = (runRequests[mode] || 0) + 1;
  runRequests[mode] = revision;
  $("#run-error").hidden = true;
  const controls = [$("#scenario"), $("#policy"), $("#seed"), $("#reset"), $("#config")];
  controls.forEach(control => { control.disabled = true; });
  try {
    const config = {mode, policy: $("#policy").value, condition: $("#scenario").value, seed: Number($("#seed").value)};
    if (!Number.isInteger(config.seed) || config.seed < 0 || config.seed > 999999) throw new Error("Use a seed between 0 and 999999.");
    const result = await api("/api/run", config);
    if (runRequests[mode] !== revision) return;
    runs[mode] = result;
    if (mode === "city") locatedCandidate = null;
    if (page !== mode) return;
    selected = null;
    $("#scenario").value=result.state.condition;
    $("#seed").value=result.state.seed;
    $("#policy").value=result.state.policy;
    $("#queue").scrollTop=0;
    view = {zoom: 1, x: 0, y: 0};
    setMapOptions();
    resize(true);
    render();
    playState(false);
    // Warm the first batch while the user inspects the map. The server
    // only commits frames after we acknowledge the displayed tick.
    if (result.buffered !== false) {
      result.buffer={frames:[]};
      void fillBuffer(result,result.buffer,10);
    }
  } catch (error) {
    if (page === mode && runRequests[mode] === revision) {
      $("#loading").hidden=true;
      $("#run-error").textContent = error.message;
      $("#run-error").hidden = false;
      if (current()) {
        $("#policy").value = current().state.policy;
        $("#scenario").value = current().state.condition;
        $("#seed").value = current().state.seed;
      }
      message(error.message, true);
    }
  } finally {
    if (page === mode && runRequests[mode] === revision) controls.forEach(control => { control.disabled = false; });
  }
}

function setMapOptions() {
  const isCity = page === "city";
  $("#map-wrap").classList.toggle("atlas",!isCity);
  $("#dispatch").classList.toggle("national",!isCity);
  $("#region").textContent = isCity ? "Dhaka, Bangladesh" : "64 districts";
  $("#map-title").textContent = isCity ? "Dhanmondi" : "Bangladesh";
  $("#depth").hidden = !isCity;
  $("#district-labels").hidden = $("#corridors").hidden = isCity;
  const attribution = $("#map-credit");
  attribution.textContent = isCity ? "© OpenStreetMap contributors" : "Boundaries © BBS / OCHA via geoBoundaries";
  attribution.href = isCity ? "https://www.openstreetmap.org/copyright" : "https://www.geoboundaries.org/api/current/gbOpen/BGD/ADM2/";
  $("#map-note").textContent = isCity
    ? "Station placements, incident data, and simulated harms are illustrative."
    : "District boundaries are geographic. Transport corridors, depot stock, exposed population and hazards are illustrative.";
  const entries = isCity ? [["fire","Fire"],["medical","Medical"],["safety","Public safety"],["flood","Flooding"]]
    : [["flood","Flood"],["landslide","Landslide"],["quake","Earthquake"],["relief","Relief unit"]];
  $("#legend").replaceChildren(...entries.map(([key, title]) => {
    const item = el("span", "legend-item");
    const dot = el("i");
    dot.style.background = palette[key];
    item.append(dot, document.createTextNode(title));
    return item;
  }));
}

async function switchPage(mode) {
  if (mode === page) return;
  if (page === "sovereign") openSovereign.pause();
  if(pointer)cancelDrag();
  if(page==="inference") stopReplay();
  playState(false);
  cancelPlacement();
  setExpanded(false);
  selected = null;
  $("#map-tooltip").hidden=true;
  $("#toast").hidden=true;
  hovering=null;
  if (mode === "damage-evaluation") {
    evaluationOrigin = page;
    $("#damage-evaluation-back").textContent = page === "vision" ? "Back to Vision lab" : "Back to Results";
  }
  page = mode;
  workspaceContent.scrollTop=0;
  closeLayers();
  for(const id of ["scenario","seed","policy","reset","config"]) $("#"+id).disabled=false;
  const tabPage = mode === "figures" ? "results" : mode === "damage-evaluation" ? evaluationOrigin : mode;
  for (const button of nodes(".tab")) {
    const active = button.dataset.page === tabPage;
    button.classList.toggle("selected", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  $("#dispatch").hidden = !["city","national"].includes(mode);
  $("#vision").hidden = mode !== "vision";
  $("#sovereign").hidden = mode !== "sovereign";
  $("#results").hidden = mode !== "results";
  $("#figures").hidden = mode !== "figures";
  $("#damage-evaluation").hidden = mode !== "damage-evaluation";
  $("#inference").hidden=mode!=="inference";
  if (mode === "sovereign") { await openSovereign(); return; }
  if (mode === "inference") { openInference(); return; }
  if (mode === "results") { await openResults(); return; }
  if (mode === "figures") { showFigures($("#result-group").value); return; }
  if (mode === "damage-evaluation") { await openDamageEvaluation(); return; }
  if (mode === "vision") {
    await openVision();
    return;
  }
  setMapOptions();
  $("#run-error").hidden = true;
  $("#seed").value = current()?.state.seed ?? 44;
  updatePolicyMenu();
  options($("#scenario"), scenarios[mode], current()?.state.condition);
  if (current()) {
    $("#seed").value = current().state.seed;
    $("#policy").value = current().state.policy;
    view = {zoom: 1, x: 0, y: 0};
    resize(true);
    render();
  } else {
    $("#loading").hidden = false;
    $("#scenario-name").textContent = scenarios[mode][$("#scenario").value];
    for (const id of ["ready","active","resolved","harm","queue-count","fleet-count","clock","affected","reached","awaiting","coverage","operations-summary"]) $("#"+id).textContent = "–";
    for (const id of ["play","step","compare","inject","timeline"]) $("#"+id).disabled = true;
    for (const id of ["queue","fleet","total","critical"]) $("#"+id).replaceChildren();
    $("#briefing")?.remove();
    $("#decision-summary").hidden = true;
    $("#elapsed").value = 0;
    await newRun();
  }
  if (page === mode) playState(false);
}

// Every simulation command, including exports, refers to the frame on screen.
// The server may already have computed later frames for smooth playback.
function runUrl(run,command) {
  return "/api/run/"+run.id+"/"+command+"?tick="+run.state.tick;
}

function fillBuffer(run,buffer,count=Math.min(12,Math.max(3,2*speed))) {
  if (buffer.loading || buffer.error) return buffer.loading;
  const after=run.state.tick+buffer.frames.length;
  if (after>=run.state.horizon) return;
  buffer.loading=api(runUrl(run,"preview"),{after,count})
    .then(frames=>{
      run.buffered=true;
      buffer.frames.push(...frames);
    })
    .catch(error=>{
      // A server started before the frontend update may still be using
      // the original single-step protocol until it is restarted.
      if (run.buffered===undefined && error.message==="Unknown simulation action.") run.buffered=false;
      else buffer.error=error;
    })
    .finally(()=>{buffer.loading=null;});
  return buffer.loading;
}

async function step(revision) {
  if (busy || !usingMap()) return;
  const run = current();
  if (run.state.tick >= run.state.horizon || pending) return;
  const autoplay=revision!==undefined;
  const buffer=run.buffer??={frames:[]};
  if (autoplay && run.buffered!==false && !buffer.frames.length) {
    await fillBuffer(run,buffer);
    if (!playing || revision!==playback || current()!==run || busy || run.buffer!==buffer) return;
  }
  busy = true;
  try {
    const before=run.state;
    if (buffer.frames.length) {
      const frame=buffer.frames.shift();
      if (frame.tick!==before.tick+1) throw new Error("Playback lost its place. Press Resume to retry.");
      frame.history=[...before.history,frame.metrics];
      run.state=frame;
    } else {
      if (buffer.error) throw buffer.error;
      run.buffer=null;
      run.state=await api(runUrl(run,"step"),{});
    }
    if(run.state.decision?.traces?.length) recordPredictions(run.state.decision.traces,"Live dispatch");
    if (current() !== run) return;
    announceChanges(before,run.state);
    if (!playing || run.state.tick >= run.state.horizon) playState(false);
    else {
      animateUnits(before,run);
      if (run.buffered && buffer.frames.length<=speed) void fillBuffer(run,buffer);
    }
    render();
    if(run.state.tick>=run.state.horizon) showReport();
    void updateLocatedPerson(run);
  } catch (error) {
    run.buffer=null;
    if (current() === run) playState(false);
    message(error.message, true);
  } finally {
    busy = false;
  }
}

async function loop(revision = playback) {
  if (!playing || revision !== playback) return;
  const start=performance.now();
  const waiting=current()?.buffered!==false && !current()?.buffer?.frames.length;
  await step(revision);
  if (playing && revision === playback) {
    const elapsed=waiting?0:performance.now()-start;
    timer=setTimeout(()=>loop(revision),Math.max(0,900/speed-elapsed));
  }
}

async function sendEvent(action, payload) {
  const run = current();
  if (!run || busy) {
    message("Wait for the current tick to finish.",true);
    return;
  }
  busy = true;
  try {
    run.buffer=null;
    run.state = await api(runUrl(run,"event"), {action, payload});
    if (run === current()) {
      if(action==="delete"||action==="remove_unit")selected=null;
      if(action==="add_unit")selected={unit:run.state.units.at(-1).id};
      render();
      if(action==="move_unit")message(payload.unit+" repositioned.");
      else if(action==="remove_unit")message(payload.unit+" removed from the fleet.");
      else if(action==="add_unit")message(selected.unit+" added to the fleet.");
      else if(action==="delete")message("Deleted incident #"+payload.id+".");
      else if(action==="relocate"){
        const call=run.state.incidents.find(i=>i.id===payload.id);
        message("Moved #"+call.id+" · "+call.location);
      }else message(action==="dispatch" ? payload.unit+" dispatched to #"+payload.id : "Event applied.");
      tone(520);
      void updateLocatedPerson(run);
    }
  } catch (error) {
    message(error.message, true);
  } finally {
    busy = false;
  }
}

function clock(tick) {
  return page === "city" ? `T+${String(tick).padStart(2,"0")}m` : `T+${String(tick).padStart(2,"0")}h`;
}

const whole = new Intl.NumberFormat("en");
const share = new Intl.NumberFormat("en",{style:"percent",maximumFractionDigits:1});
function coveragePercent(ratio) {
  if (!Number.isFinite(ratio)) return "—";
  if (ratio>0 && ratio<.0005) return "<0.1%";
  if (ratio<1 && ratio>=.9995) return ">99.9%";
  return share.format(ratio);
}

function renderPopulation(state) {
  const m=state.metrics;
  // Support existing sessions whose server sends only incident-level exposure.
  const affected=m.affected ?? state.incidents.reduce((n,i)=>n+i.risk,0);
  const reached=m.reached ?? state.incidents.reduce((n,i)=>n+(i.first_response!=null?i.risk:0),0);
  $("#affected").textContent=whole.format(affected);
  $("#reached").textContent=whole.format(reached);
  $("#awaiting").textContent=whole.format(affected-reached);
  $("#coverage").textContent=coveragePercent(affected?reached/affected:null);
  $("#operations-summary").textContent=[
    m.active+" active",m.critical+" critical",m.resolved+" resolved",
    m.ready+"/"+state.units.length+" units ready"
  ].join("  ·  ");
}

$("#explain-coverage").onclick=()=>{
  playState(false);
  render();
  $("#coverage-guide").showModal();
};

function render() {
  if (!usingMap()) return;
  const {state} = current();
  const m = state.metrics;
  $("#briefing")?.remove();
  if (state.mode==="national") renderPopulation(state);
  $("#active").textContent = m.active;
  $("#critical").textContent = m.critical ? `${m.critical} critical` : "";
  $("#loading").hidden = true;
  $("#ready").textContent = m.ready;
  $("#total").textContent = "/ "+state.units.length;
  $("#scenario-name").textContent=scenarios[page][state.condition];
  $("#elapsed").max=state.horizon;
  $("#elapsed").value=state.tick;
  $("#policy").disabled=state.tick>=state.horizon;
  $("#play").title="Play or pause (Space)";
  $("#resolved").textContent = m.resolved;
  $("#harm").textContent = whole.format(Math.round(m.harm));
  $("#clock").textContent = clock(state.tick);
  $("#step").disabled = state.tick >= state.horizon || playing || !!pending;
  $("#compare").disabled = false;
  $("#timeline").disabled = false;
  $("#inject").disabled = state.tick >= state.horizon;
  $("#play").disabled = state.tick >= state.horizon || !!pending;
  $("#export").href = runUrl(current(),"export");

  const active = state.incidents.filter(i => i.resolved === null).sort((a,b) => b.severity - a.severity || a.id - b.id);
  $("#queue-count").textContent = active.length;
  $("#queue").replaceChildren(...(active.length ? active.map(incidentButton) :
    [el("p", "empty", state.tick>=state.horizon?"All incidents resolved.":"No active incidents. Advance time or inject an event.")]));

  if(active.length>0 && active.length<=2) showBriefing(state);
  const decision = $("#decision-summary");
  decision.hidden = !state.decision;
  if (state.decision) {
    const {dispatched, held} = state.decision;
    decision.textContent = state.policy==="hybrid"
      ? `Last tick · PPO sent ${dispatched} · Priority sent ${state.decision.fallback}`
      : `PPO last tick · ${dispatched} dispatched · ${held} held`;
  }
  $("#fleet-count").textContent = state.units.length;
  renderFleet(state);
  if ($("#history").open) $("#log").replaceChildren(...[...state.log].reverse().map(event => {
    const li = el("li");
    li.append(el("time", "", clock(event.tick)), el("span", "", event.text));
    return li;
  }));
  showMapSelection();
  draw();
  if ($("#history").open) drawChart();
}

function resize(force=false) {
  if (!usingMap()) return;
  const {width, height} = canvas.getBoundingClientRect();
  const pixel = Math.min(2, window.devicePixelRatio || 1);
  if (!width || !height) return;
  const changed = width!==dimensions.width||height!==dimensions.height||pixel!==dimensions.pixel;
  if (!changed&&!force) return;
  if (changed) {
    dimensions = {width, height, pixel};
    canvas.width = basemap.width = Math.round(width * pixel);
    canvas.height = basemap.height = Math.round(height * pixel);
  }
  paintBase();
  draw();
  if ($("#history").open) drawChart();
}

function scheduleResize() {
  if (scheduledResize) return;
  scheduledResize=requestAnimationFrame(()=>{
    scheduledResize=0;
    resize();
  });
}

function scheduleDraw(base=false) {
  redrawBase ||= base;
  if (scheduledDraw) return;
  scheduledDraw=requestAnimationFrame(()=>{
    const repaint=redrawBase;
    scheduledDraw=0;
    redrawBase=false;
    if (!usingMap()) return;
    if (repaint) paintBase(true);
    draw();
  });
}

function mapTransform() {
  const {width, height} = dimensions;
  // Leave room for the toolbar, legend and responder labels at the default zoom.
  const cityFit = Math.min(Math.max(130,width - 126) / 650, Math.max(150,height - 153) / 530, height / 695);
  const scale = (page === "city" ? cityFit : Math.min(width / 765, height / 790)) * view.zoom;
  return {scale, ox:width / 2 + view.x - 600 * scale, oy:height / 2 + view.y - (page==="city"?390:410) * scale};
}

function setTransform(context) {
  const {scale, ox, oy} = mapTransform();
  const p = dimensions.pixel;
  context.setTransform(scale * p, 0, 0, scale * p, ox * p, oy * p);
}

function setExpanded(active) {
  if (active===expanded) return;
  expanded = active;
  document.body.classList.toggle("map-expanded", active);
  $("#expand-map").setAttribute("aria-pressed", String(active));
  const button=$("#expand-map");
  button.replaceChildren(icon(active?"shrink":"expand"));
  button.title=active?"Exit expanded map":"Expand map";
  button.setAttribute("aria-label",button.title);
  scheduleResize();
}

function updateMapScale(scale) {
  const bar = $("#map-scale");
  const metersPerUnit = current().map.meters_per_unit;
  bar.hidden = !metersPerUnit;
  if (!metersPerUnit) return;
  const meters = [25, 50, 100, 200, 500].reduce((best, size) =>
    Math.abs(size * scale / metersPerUnit - 75) < Math.abs(best * scale / metersPerUnit - 75) ? size : best);
  bar.style.width = `${meters * scale / metersPerUnit}px`;
  bar.textContent = `${meters} m`;
}

function centerMap(point, route = []) {
  if (!point || !dimensions.width) return;
  const points = [point, ...route.map(id => current().map.points[id])];
  const xs = points.map(p => p[0]);
  const ys = points.map(p => p[1]);
  const center = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  view = {zoom: 1, x: 0, y: 0};
  const {scale} = mapTransform();
  view.zoom = Math.min(1.9,
    dimensions.width / ((Math.max(...xs) - Math.min(...xs) + 155) * scale),
    dimensions.height / ((Math.max(...ys) - Math.min(...ys) + 220) * scale));
  const [x, y] = screenPoint(center);
  view.x = dimensions.width / 2 - x;
  view.y = dimensions.height / 2 - y;
  paintBase();
}

function showMapSelection() {
  previewRoute=null;
  const panel = $("#map-selection");
  const state = current()?.state;
  const person = page === "city" && selected?.person && locatedCandidate?.id === selected.person ? locatedCandidate : null;
  let heading, detail;
  if (pending) {
    heading = pending.action === "block" ? "Select a road to close" : "Select a location";
    detail = "Click the map or pan with the arrow keys and press Enter at the center.";
  } else if (person) {
    heading = person.label;
    detail = person.eta === null ? `${person.location} · No available police route` :
      `${person.location} · ${person.unit} · ${person.eta.toFixed(1)} min estimated travel`;
  } else if (selected?.incident && state) {
    const incident = state.incidents.find(item => item.id === selected.incident);
    if (incident) {
      if (incident.resolved === null && state.tick<state.horizon) return showAssignment(incident);
      heading = incident.title;
      detail = `#${incident.id} · ${incident.location} · ${incident.resolved === null ?
        `Severity ${incident.severity.toFixed(1)}/10` : "Resolved"}`;
    }
  } else if (selected?.unit && state) {
    const unit = state.units.find(item => item.id === selected.unit);
    if (unit) {
      heading = `${unit.id} · ${unit.kind}`;
      detail = unit.target ? `${unit.status} · assigned to #${unit.target}` + (unit.eta ? " · ETA "+unit.eta+(page==="city"?"m":"h"):"") : unit.status;
      if(unit.kind==="relief") detail+=" · "+state.stock[unit.home]+" supplies";
    }
  }
  panel.hidden = !heading;
  if (!heading) return;
  const details = el("div");
  details.append(el("strong", "", heading), el("small", "", detail));
  const dismiss = el("button", "", "×");
  dismiss.setAttribute("aria-label", pending ? "Cancel map placement" : "Clear map selection");
  dismiss.onclick = () => {
    if (pending) cancelPlacement();
    else {
      if (selected?.person) locatedCandidate = null;
      selected = null;
      render();
    }
  };
  if(selected?.unit && !pending && state.tick<state.horizon){
    const u=state.units.find(u=>u.id===selected.unit);
    if(u){
      const move=el("button","move-call","Move");
      move.prepend(icon("map-pin"));
      move.onclick=()=>{place("move_unit",{unit:u.id});canvas.focus({preventScroll:true});};
      const remove=el("button","delete-call","Remove");
      remove.prepend(icon("trash"));remove.onclick=()=>editFleet(u.kind,false,u.id);
      details.append(move,remove);
    }
  }
  panel.replaceChildren(details, dismiss);
}

function screenPoint(point) {
  const {scale, ox, oy} = mapTransform();
  return [point[0] * scale + ox, point[1] * scale + oy];
}

function polyline(context, path, close = false) {
  if (!path.length) return;
  context.moveTo(...path[0]);
  for (const point of path.slice(1)) context.lineTo(...point);
  if (close) context.closePath();
}

function line(context, path, color, width) {
  context.beginPath();
  polyline(context, path);
  context.strokeStyle = color;
  context.lineWidth = width;
  context.stroke();
}

function visualEdges(context, map, levels) {
  context.lineCap = "round";
  for (const [minimum, color, width] of levels) {
    context.beginPath();
    for (const [a,b,kind] of map.edges) {
      if (kind >= minimum) polyline(context, [map.points[a], map.points[b]]);
    }
    context.strokeStyle = color;
    context.lineWidth = width;
    context.stroke();
  }
}

function paintBase(moving=false) {
  if (!usingMap() || !dimensions.width) return;
  const {map} = current();
  const {width,height,pixel} = dimensions;
  const {scale}=mapTransform();
  mapCache.setTransform(pixel,0,0,pixel,0,0);
  if (page === "city") {
    paintCity(mapCache,map,moving);
  } else {
    setTransform(mapCache);
    nationalBase(mapCache,map);
  }
  mapCache.setTransform(pixel,0,0,pixel,0,0);
  if(page==="city") {
    const shade = mapCache.createRadialGradient(width/2,height/2,Math.min(width,height)*0.25,width/2,height/2,Math.max(width,height)*0.75);
    shade.addColorStop(0,"#050c1800"); shade.addColorStop(1,"#050c1870");
    mapCache.fillStyle=shade;
    mapCache.fillRect(0,0,width,height);
  }
  updateMapScale(scale);
}

function draw() {
  if (!usingMap() || !dimensions.width) return;
  const {map,state} = current();
  const {pixel} = dimensions;
  ctx.setTransform(1,0,0,1,0,0);
  ctx.clearRect(0,0,canvas.width,canvas.height);
  setTransform(ctx);
  const {scale} = mapTransform();
  if (page === "national") {
    nationalImpact(map,state);
  }
  for (const [a,b] of state.blocked) {
    line(ctx, [map.points[a],map.points[b]], "#ff9c78", 4 / scale);
  }
  if ($("#routes").getAttribute("aria-pressed") === "true") {
    for (const unit of state.units) {
      if (!unit.route.length) continue;
      const path = [unitPosition(unit),...unit.route.map(p => map.points[p])];
      const focused = selected?.unit === unit.id || (selected?.incident && selected.incident === unit.target);
      ctx.setLineDash([8 / scale,4 / scale]);
      ctx.lineDashOffset=playing ? -performance.now()/45/scale : 0;
      line(ctx,path,palette[unit.kind] + (focused ? "ff" : "b0"),(focused ? 3.8 : 2.6) / scale);
    }
    ctx.setLineDash([]);
  }
  if (page==="city" && locatedCandidate?.route?.length && $("#routes").getAttribute("aria-pressed") === "true") {
    ctx.setLineDash([5 / scale,4 / scale]);
    const route = locatedCandidate.route.map(point=>map.points[point]);
    ctx.setLineDash([]);
    line(ctx, route, "#ffffffdd", 6 / scale);
    line(ctx, route, "#775019", 3 / scale);
    ctx.setLineDash([]);
  }
  ctx.setTransform(pixel,0,0,pixel,0,0);
  drawOverlays(map,state);
}

function drawChart() {
  if (!usingMap()) return;
  const box = chart.getBoundingClientRect();
  if (!box.width) return;
  const dpr = window.devicePixelRatio || 1;
  chart.width = box.width * dpr;
  chart.height = box.height * dpr;
  const c = chart.getContext("2d");
  c.setTransform(dpr,0,0,dpr,0,0);
  const state=current().state;
  const history = state.history.map((row,tick) => {
    if (state.mode==="city") return row.harm;
    return row.reached ?? state.incidents.reduce((n,i)=>
      i.first_response!=null && i.first_response<=tick ? n+i.risk : n,0);
  });
  const max = Math.max(1, ...history);
  const x1 = box.width-13, y0=box.height-21, y1=16;
  const theme=getComputedStyle(chart);
  const ink=theme.getPropertyValue("--accent").trim();
  c.font="11px Mono"; c.fillStyle=theme.getPropertyValue("--muted"); c.textAlign="right";
  const x0=Math.max(45,Math.ceil(c.measureText(whole.format(Math.round(max))).width)+9);
  const divisions=Math.min(3,Math.ceil(max));
  for (let j=0;j<=divisions;j++) {
    const y = y0 - (y0-y1)*j/divisions;
    line(c,[[x0,y],[x1,y]],theme.getPropertyValue("--line"),1);
    c.fillText(whole.format(Math.round(max*j/divisions)),x0-5,y+3);
  }
  const horizon=current().state.horizon;
  const path=history.map((v,i)=>[x0+(x1-x0)*i/horizon,y0-(y0-y1)*v/max]);
  c.beginPath();polyline(c,[...path,[path.at(-1)[0],y0],[x0,y0]],true);
  const fill=c.createLinearGradient(0,y1,0,y0);fill.addColorStop(0,ink+"44");fill.addColorStop(1,ink+"06");
  c.fillStyle=fill;c.fill();line(c,path,ink,2);
  c.textAlign="left";c.fillStyle=theme.getPropertyValue("--muted");c.fillText("0",x0,y0+14);
  c.textAlign="right";c.fillText(`${horizon}${page==="city"?"m":"h"}`,x1,y0+14);
}

function zoom(amount, x=dimensions.width/2, y=dimensions.height/2) {
  const old = view.zoom;
  view.zoom = Math.min(4.6,Math.max(.7,old * amount));
  if (view.zoom===old) return;
  const ratio = view.zoom / old;
  view.x = x - dimensions.width / 2 - (x - dimensions.width / 2 - view.x) * ratio;
  view.y = y - dimensions.height / 2 - (y - dimensions.height / 2 - view.y) * ratio;
  scheduleDraw(true);
}

function coordinates(event) {
  const rect=canvas.getBoundingClientRect();
  return [event.clientX-rect.left,event.clientY-rect.top];
}

function distance(a,b) { return Math.hypot(a[0]-b[0],a[1]-b[1]); }
function closest(point, list, position) {
  let item=null,best=Infinity;
  for(const candidate of list) {
    const d=distance(point,position(candidate));
    if(d<best) { item=candidate;best=d; }
  }
  return {item,distance:best};
}

function edgeAt(p,map) {
  let best = Infinity, edge = null;
  for (const [a,b] of map.edges) {
    const e = screenPoint(map.points[a]), f = screenPoint(map.points[b]);
    const dx = f[0]-e[0], dy = f[1]-e[1], square = dx*dx + dy*dy || 1;
    const t = Math.min(1,Math.max(0,((p[0]-e[0])*dx+(p[1]-e[1])*dy)/square));
    const d = distance(p,[e[0]+dx*t,e[1]+dy*t]);
    if (d<best) { best = d; edge = [a,b]; }
  }
  return best < 28 ? edge : null;
}

function hitTest(point) {
  const {map,state} = current();
  if(page==="city" && locatedCandidate && distance(point,screenPoint(map.points[locatedCandidate.node]))<15) {
    return {person:locatedCandidate.id,text:locatedCandidate.label+" · "+locatedCandidate.location};
  }
  const marker=unitHits.find(m=>Math.abs(point[0]-m.x)<=m.w/2+2 && Math.abs(point[1]-m.y)<=12);
  if(marker)return {unit:marker.id,text:marker.id+" · "+marker.status+" · Drag to move"};
  const incident=closest(point,state.incidents.filter(i=>i.resolved===null),i=>screenPoint(map.points[i.node]));
  if(incident.distance<19) {
    const call=state.incidents.find(i=>i.id===selected?.incident && i.node===incident.item.node && i.resolved===null)||incident.item;
    return {incident:call.id,text:call.title+" · "+call.location+(state.tick<state.horizon?" · Drag to move":"")};
  }
  if(page==="national"){
    const name=dropNode(point);
    if(name)return {text:name,district:name};
  }
  return null;
}

function pick(point) {
  if (!usingMap()) return;
  const {map,state}=current();
  if (pending) {
    if (busy) return;
    const action=pending.action, payload={...pending.payload};
    if(action==="add_unit"||action==="move_unit"){
      const node=dropNode(point);
      if(!node){message("Choose a mapped street or district.");return;}
      cancelPlacement();void sendEvent(action,{...payload,node});return;
    }
    if(action==="relocate"){
      const node=dropNode(point);
      if(!node){message("Choose a mapped street or district.");return;}
      cancelPlacement();relocate(payload.id,node);return;
    }
    if(page==="national" && !["block","depot"].includes(action)){
      payload.node=dropNode(point);
      if(!payload.node){message("Choose a district.");return;}
    } else if(action==="block") {
      payload.edge=edgeAt(point,map);
      if(!payload.edge) { message("Click closer to a road or corridor.");return; }
    } else {
      const locations=action==="depot"?Object.keys(state.stock):map.locations;
      const result=closest(point,locations,n=>screenPoint(map.points[n]));
      if(!result.item || result.distance>(action==="depot"?32:65)) {
        message(action==="depot"?"Click near a relief depot.":"Click near a street or district.");return;
      }
      payload.node=result.item;
    }
    cancelPlacement();
    void sendEvent(action,payload);
    return;
  }
  selected=hitTest(point);
  if(selected?.incident||selected?.unit) playState(false);
  $("#map-tooltip").hidden=true;
  render();
}

function dropNode(point){
  const {map}=current();
  if(point[0]<0||point[1]<0||point[0]>dimensions.width||point[1]>dimensions.height)return null;
  if(page==="national"){
    const {ox,oy,scale}=mapTransform();
    const x=(point[0]-ox)/scale,y=(point[1]-oy)/scale;
    for(const [name,rings] of map.shapes){
      let inside=false;
      for(const ring of rings){
        for(let i=0,j=ring.length-1;i<ring.length;j=i++){
          const a=ring[i],b=ring[j];
          if((a[1]>y)!==(b[1]>y) && x<(b[0]-a[0])*(y-a[1])/(b[1]-a[1])+a[0])inside=!inside;
        }
      }
      if(inside)return name;
    }
  }
  const match=closest(point,map.locations,n=>screenPoint(map.points[n]));
  return match.distance<=(page==="city"?65:20)?match.item:null;
}

function cancelDrag(){
  pointer=null;
  $("#map-tooltip").hidden=true;
  $("#map-wrap").classList.remove("dragging");
  draw();
}

function relocate(id,node){
  const call=current().state.incidents.find(i=>i.id===id);
  if(!node){message("Move closer to a mapped street or district.");return;}
  if(!call || call.node===node)return;
  selected={incident:id};
  void sendEvent("relocate",{id,node});
}

canvas.addEventListener("pointerdown",event=>{
  if (!usingMap()||pointer||event.button!==0) return;
  const start=coordinates(event),state=current().state;
  const hit=!pending && state.tick<state.horizon && hitTest(start);
  const incident=hit?.incident,unit=hit?.unit;
  if(incident||unit){playState(false);previewRoute=null;render();}
  pointer={start,last:start,moved:false,incident,unit,pointerId:event.pointerId};
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove",event=>{
  if (!usingMap()) return;
  const p=coordinates(event);
  if(pointer && event.pointerId!==pointer.pointerId)return;
  if(pointer && (pointer.moved || distance(p,pointer.start)>4)) {
    pointer.moved=true;
    $("#map-wrap").classList.add("dragging");
    if(pointer.incident||pointer.unit){
      pointer.last=p;pointer.node=dropNode(p);
      const tip=$("#map-tooltip");
      tip.hidden=false;
      tip.textContent=pointer.node?(pointer.unit||"#"+pointer.incident)+" → "+current().map.placeNames[pointer.node]:"Outside mapped area";
      tip.style.left=Math.max(94,Math.min(dimensions.width-94,p[0]))+"px";
      tip.style.top=Math.max(57,p[1])+"px";
      scheduleDraw();return;
    }
    view.x+=p[0]-pointer.last[0];view.y+=p[1]-pointer.last[1];
    pointer.last=p;scheduleDraw(true);
  } else if(!pointer && !pending) {
    hovering=hitTest(p);
    const tip=$("#map-tooltip");
    tip.hidden=!hovering;
    if(hovering) {
      tip.textContent=hovering.text;
      const inset=tip.offsetWidth/2+5;
      tip.style.left=Math.max(inset,Math.min(dimensions.width-inset,p[0]))+"px";
      tip.style.top=Math.max(60,p[1])+"px";
    }
  }
});
canvas.addEventListener("pointerup",event=>{
  if(!pointer||event.pointerId!==pointer.pointerId)return;
  const {moved,incident,unit}=pointer,point=coordinates(event);
  cancelDrag();
  if(!moved)pick(point);
  else if(incident)relocate(incident,dropNode(point));
  else if(unit){
    const node=dropNode(point);
    if(!node){message("Move closer to a street or district.");return;}
    selected={unit};
    void sendEvent("move_unit",{unit,node});
  }
});
canvas.addEventListener("pointercancel",cancelDrag);
canvas.addEventListener("lostpointercapture",()=>{if(pointer)cancelDrag();});
canvas.addEventListener("pointerleave",()=>{hovering=null;$("#map-tooltip").hidden=true;});
canvas.addEventListener("wheel",event=>{
  if(!usingMap()||(!expanded&&!event.ctrlKey&&!event.metaKey))return;
  event.preventDefault();zoom(Math.exp(-event.deltaY/400),...coordinates(event));
},{passive:false});
canvas.addEventListener("keydown",event=>{
  if(event.key==="+" || event.key==="=") zoom(1.23);
  if(event.key==="-") zoom(1/1.23);
  if (event.key === "Enter" && pending) pick([dimensions.width / 2, dimensions.height / 2]);
  const pan = {ArrowLeft:[40,0],ArrowRight:[-40,0],ArrowUp:[0,40],ArrowDown:[0,-40]}[event.key];
  if (pan) {
    event.preventDefault();
    view.x += pan[0];
    view.y += pan[1];
    scheduleDraw(true);
  }
});

function cancelPlacement() {
  pending=null;
  $("#map-wrap").classList.remove("placing");
  $("#inject").replaceChildren(icon("plus"),"Inject event");
  if(usingMap()) { $("#play").disabled=current().state.tick>=current().state.horizon; $("#step").disabled=$("#play").disabled||playing; }
  showMapSelection();
}

function place(action,payload) {
  playState(false);
  pending={action,payload};
  $("#map-wrap").classList.add("placing");
  $("#inject").textContent="Cancel ×";
  $("#play").disabled=$("#step").disabled=true;
  showMapSelection();
  message(action==="block"?"Select the road or corridor on the map.":"Select a location on the map.");
}

function eventChoices() {
  const {map,state}=current();
  const type=$("#event-type").value;
  const detail=$("#event-detail");
  const choices={
    incident:map.types,
    outage:Object.fromEntries(state.units.filter(u=>u.status!=="offline").map(u=>[u.id,`${u.id} · ${u.kind}`])),
    restore:Object.fromEntries(state.units.filter(u=>u.status==="offline").map(u=>[u.id,u.id])),
    reinforce:Object.fromEntries(state.units.map(u=>[u.id,`${u.id} · ${u.kind}`])),
    escalate:Object.fromEntries(state.incidents.filter(i=>i.resolved===null).map(i=>[i.id,`#${i.id} · ${i.title}`])),
  };
  const config=choices[type];
  $("#detail-label").hidden=!config;
  if(config) options(detail,config);
  $("#intensity-label").hidden=!["incident","rain","earthquake"].includes(type);
  $("#event-intensity").min=type==="earthquake"?4:1;
  $("#event-intensity").max=type==="earthquake"?9:10;
  $("#event-intensity").value=type==="earthquake"?7:6;
  $("#intensity-value").value=$("#event-intensity").value;
  $("#event-hint").textContent=["incident","block","rain","earthquake","depot"].includes(type)
    ?"Choose a location on the map after continuing." : "The event is applied at the current simulated tick.";
  $("#submit-event").textContent=["incident","block","rain","earthquake","depot"].includes(type)?"Choose on map":"Apply";
  $("#submit-event").disabled=Boolean(config && !Object.keys(config).length);
}

$("#inject").onclick=()=>{
  if(pending) { cancelPlacement();return; }
  if(!usingMap()) return;
  playState(false);render();
  options($("#event-type"),{incident:"New incident",block:"Close a road",escalate:"Escalate an incident",
    outage:"Take a unit offline",restore:"Restore an offline unit",reinforce:"Reinforce a station",...(page==="national"?{
      rain:"Trigger rainfall",earthquake:"Trigger an earthquake",depot:"Remove a relief depot",
    }:{})});
  eventChoices();$("#events").showModal();
};
$("#event-type").onchange=eventChoices;
$("#event-form").onsubmit=event=>{
  event.preventDefault();
  const type=$("#event-type").value, detail=$("#event-detail").value, intensity=Number($("#event-intensity").value);
  $("#events").close();
  if(["outage","restore","reinforce"].includes(type)) void sendEvent(type,{unit:detail});
  else if(type==="escalate") void sendEvent(type,{id:Number(detail)});
  else place(type,type==="incident"?{kind:detail,severity:intensity}:{intensity});
};

$("#compare").onclick=async()=>{
  if(!usingMap()) return;
  playState(false);render();
  const state=current().state;
  $("#comparison").classList.toggle("national-comparison",state.mode==="national");
  $("#comparison-data").replaceChildren();
  $("#comparison-status").textContent=`Running the ${scenarios[page][state.condition].toLowerCase()} scenario with seed ${state.seed} for each dispatcher…`;
  $("#comparison").showModal();
  try {
    const results=await api("/api/compare",{mode:state.mode,condition:state.condition,seed:state.seed});
    $("#comparison-status").textContent=`All dispatchers received the same scenario events. Live injections are excluded. Seed ${state.seed}, ${state.horizon} ticks.`;
    const national=state.mode==="national";
    const content=$("#comparison-data");
    if(national) {
      const metrics=Object.fromEntries(Object.entries(results).map(([id,row])=>[id,row.metrics]));
      content.replaceChildren(el("h3","","24-hour coverage · higher is better"),coverageComparison(metrics,true));
    } else {
      const rows=Object.entries(results).sort((a,b)=>a[1].metrics.harm-b[1].metrics.harm);
      const table=resultTable(["Dispatcher","Civilian harm","Resolved","Avg. response"],
        rows.map(([key,{metrics:m}])=>[dispatchers[key],whole.format(Math.round(m.harm)),
          m.resolved,m.response===null?"—":m.response+" min"]));
      const scores=Object.fromEntries(rows.map(([name,row])=>[name,row.metrics.harm]));
      content.replaceChildren(el("h3","","Civilian harm · lower is better"),scoreBars(scores),table);
    }
  } catch(error) { $("#comparison-status").textContent=error.message; }
};

async function openVision() {
  try {
    const [status, gallery] = await Promise.all([api("/api/vision/status"), api("/api/vision/gallery")]);
    visionColors = status.colors;
    const engine = $("#engine");
    const choices = {};
    if (status.compact) choices.compact="Compact search";
    if (status.find) choices.clip=status.find_model;
    const last=engine.value;
    options(engine,choices,last in choices ? last : "compact");
    engine.disabled=!engine.value;
    $("#find-form button").disabled=!engine.value;
    damageReady=status.damage;
    $("#damage-model").textContent=status.damage_segmentation?"xBD · Classification + segmentation":"xBD · DINOv2";
    $("#damage-example").hidden=!status.damage_example;
    updateDamageControls();
    if (!damagePrediction && !damageBusy) showDamageUploadStatus();
    $("#find-feedback").textContent=engine.value ? "Enter clothing colors to rank the synthetic gallery." : "No search checkpoint found.";
    showGallery(gallery);
  } catch (error) {
    message(error.message, true);
  }
}

function showGallery(items, ranked = false) {
  galleryItems = items;
  $("#gallery-title").textContent = ranked ? "Ranked matches" : "Gallery";
  $("#gallery-count").textContent = `${items.length} people`;
  $("#gallery").replaceChildren(...items.map((item, index) => {
    const card = el("figure", "candidate");
    const image = el("img");
    if (item.custom) loadImage(image,item.image);
    else loadPreview(image,"media/candidate-"+item.id+".png",item.image,true);
    image.alt = item.description;
    const picture = el("div", "candidate-picture");
    picture.append(image);
    if (ranked) {
      picture.append(el("span", "rank", `#${index + 1}`));
      picture.append(el("span", "similarity", item.similarity.toFixed(3)));
    }
    const label = el("figcaption");
    label.append(el("strong", "", item.label), el("small", "", item.description));
    if (item.custom) label.append(el("span", "custom-label", "Custom"));
    const button = el("button", "candidate-map", "View on map ↗");
    button.setAttribute("aria-label", `View ${item.label} on map`);
    button.onclick = () => void openCandidate(item);
    card.append(picture, label, button);
    return card;
  }));
}

async function openCandidate(person) {
  await switchPage("city");
  const run = runs.city;
  if (page !== "city" || !run) return;
  selected = {person: person.id};
  locatedCandidate = null;
  await updateLocatedPerson(run, person.id, true);
}

async function updateLocatedPerson(run, id = locatedCandidate?.id, focus = false) {
  if (!id || run.state.mode !== "city") return;
  const state = run.state;
  try {
    const result = await api(runUrl(run,"person/"+id));
    if (current() !== run || run.state !== state || (selected?.person !== id && locatedCandidate?.id !== id)) return;
    locatedCandidate = result;
    if (focus) centerMap(run.map.points[result.node], result.route);
    showMapSelection();
    draw();
  } catch (error) {
    if (focus) message(error.message, true);
  }
}

async function findPeople(description) {
  const revision = ++searchRevision;
  const button = $("#find-form button");
  button.disabled = true;
  const engine=$("#engine");
  engine.disabled=true;
  $("#find-feedback").textContent=engine.value==="clip" ?
    "Ranking with fine-tuned CLIP. First use may take a minute or more to load the base model." :
    "Ranking with the local three-view encoder…";
  try {
    const {result:ranked,trace} = await api("/api/vision/find", {description, engine:engine.value});
    recordPredictions([trace],"Vision lab");
    if (revision !== searchRevision) return;
    showGallery(ranked, true);
    $("#find-feedback").textContent = engine.selectedOptions[0].text+" · Ranked by cosine similarity.";
  } catch (error) {
    if (revision === searchRevision) $("#find-feedback").textContent = error.message;
  } finally {
    if (revision === searchRevision) button.disabled = engine.disabled = false;
  }
}

$("#engine").onchange=()=>{
  showGallery(galleryItems);
  $("#find-feedback").textContent="Search again to rank candidates with the selected model.";
};
const personForm = $("#person-form");
function updatePreview() {
  const params = new URLSearchParams();
  for (const name of ["jacket", "trousers", "shoes"]) params.set(name, personForm.elements[name].value);
  loadImage($("#person-preview"),`/api/vision/person/preview?${params}`);
}
personForm.addEventListener("change", updatePreview);
$("#add-person").onclick = () => {
  if (!Object.keys(visionColors).length) return;
  personForm.reset();
  const choices = Object.fromEntries(Object.keys(visionColors).map(name => [name, name[0].toUpperCase() + name.slice(1)]));
  for (const [key, color] of Object.entries({jacket:"blue", trousers:"black", shoes:"white"})) {
    options(personForm.elements[key], choices, color);
  }
  updatePreview();
  $("#person-feedback").textContent = "";
  $("#person-dialog").showModal();
};
personForm.onsubmit = async event => {
  event.preventDefault();
  event.submitter.disabled = true;
  try {
    const person = await api("/api/vision/people", Object.fromEntries(new FormData(personForm)));
    $("#person-dialog").close();
    showGallery([...galleryItems, person]);
    $("#query").value = person.description;
    await findPeople(person.description);
  } catch (error) {
    $("#person-feedback").textContent = error.message;
  } finally {
    event.submitter.disabled = false;
  }
};

function damageFile(date) {
  return $("#damage-"+date).files[0];
}
function showDamageUploadStatus() {
  const before=damageFile("before"), after=damageFile("after");
  $("#damage-feedback").textContent=!damageReady?"The xBD tile classifier is unavailable.":
    damageExample?"Example loaded. Select Assess damage to run the model.":
    before&&after?"Image pair ready.":
    before?"Choose the after-event image.":after?"Choose the before-event image.":"Choose both images to start.";
}
async function openDamageUploads() {
  await switchPage("vision");
  $("#damage-before").focus();
}
function updateDamageControls() {
  $("#assess").disabled=damageBusy||!damageReady||!(damageExample||(damageFile("before")&&damageFile("after")));
  for (const id of ["damage-before","damage-after","damage-example"]) $("#"+id).disabled=damageBusy;
}
function damageImage(date) {
  const img=$("#"+date+"-image");
  const name=damageFile(date)?.name;
  $("#"+date+"-filename").textContent=name || (damageExample?"xBD example":"Choose image");
  delete img.dataset.path;
  if (damageExample) loadExamplePreview(img,date);
  else if (damagePreviews[date]) img.src=damagePreviews[date];
  else img.removeAttribute("src");
  $("#damage-"+date+"-frame").hidden=!damageExample&&!damagePreviews[date];
}
function showDamageMask(visible) {
  $("#damage-mask").hidden=!visible;
  $("#damage-mask-toggle").setAttribute("aria-pressed",String(visible));
}
function refreshDamagePair() {
  damagePrediction=undefined;
  $("#damage-pair").hidden=!damageExample&&!damageFile("before")&&!damageFile("after");
  $("#damage-example-source").hidden=!damageExample;
  for (const date of ["before","after"]) {
    if (damagePreviews[date]) URL.revokeObjectURL(damagePreviews[date]);
    const file=damageFile(date);
    damagePreviews[date]=file?URL.createObjectURL(file):"";
    damageImage(date);
  }
  $("#damage-scores").replaceChildren();
  $("#damage-export").hidden=true;
  $("#damage-mask").removeAttribute("src");
  $("#damage-mask-toggle").hidden=$("#damage-mask-legend").hidden=true;
  showDamageMask(false);
  showDamageUploadStatus();
  updateDamageControls();
}
for (const date of ["before","after"]) $("#damage-"+date).onchange=()=>{
  damageExample=false;
  refreshDamagePair();
};
$("#damage-example").onclick=()=>{
  damageExample=true;
  $("#damage-before").value=$("#damage-after").value="";
  refreshDamagePair();
};
$("#damage-mask-toggle").onclick=()=>showDamageMask($("#damage-mask").hidden);
function imageData(file) {
  if (!file||file.size>5*1024*1024) throw new Error("Choose two images of up to 5 MB each.");
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(",")[1]);
    reader.onerror=()=>reject(new Error("Could not read the selected image."));
    reader.readAsDataURL(file);
  });
}
$("#find-form").onsubmit = event => {
  event.preventDefault();
  void findPeople($("#query").value);
};
$("#assess").onclick=async()=>{
  damageBusy=true;
  updateDamageControls();
  $("#damage-feedback").textContent="Assessing the image pair…";
  try {
    let input={example:true};
    if (!damageExample) {
      const [before,after]=await Promise.all([imageData(damageFile("before")),imageData(damageFile("after"))]);
      input={before,after};
    }
    const {result,trace}=await api("/api/vision/assess",input);
    recordPredictions([trace],"Vision lab");
    damagePrediction=result;
    $("#damage-feedback").textContent=result.decision+" for this tile."+(trace.cached_example?" Cached example.":"");
    const mask=result.segmentation;
    if (mask) {
      $("#damage-mask").src="data:image/png;base64,"+mask.overlay;
      $("#damage-mask-summary").textContent=mask.pixels?
        "Predicted damaged-building area · "+pct(mask.fraction)+" of image pixels":
        "No pixels met the damaged-building segmentation threshold.";
      $(".damage-mask-key").hidden=!mask.pixels;
      $("#damage-mask-legend").hidden=false;
      $("#damage-mask-toggle").hidden=!mask.pixels;
      showDamageMask(Boolean(mask.pixels));
    }
    const card=el("div","tile-damage");
    card.dataset.damaged=String(result.damaged);
    const labels=el("div","tile-score-labels");
    labels.append(el("span","","Damage score "+pct(result.score)),
      el("span","muted","Decision threshold "+pct(result.threshold)));
    const meter=el("div","tile-score-track"),fill=el("i"),threshold=el("b");
    meter.setAttribute("aria-hidden","true");
    fill.style.width=(100*result.score)+"%";
    threshold.style.left=(100*result.threshold)+"%";
    meter.append(fill,threshold);
    card.append(labels,meter);
    $("#damage-scores").replaceChildren(card);
    $("#damage-export").hidden=false;
  } catch(error) { $("#damage-feedback").textContent=error.message; }
  finally { damageBusy=false;updateDamageControls(); }
};
$("#damage-export").onclick=()=>{
  if (!damagePrediction) return;
  const {damaged,score,threshold,dimensions}=damagePrediction;
  const csv=["damage_detected,damage_score,threshold,width,height",[damaged,score,threshold,...dimensions].join(",")].join("\r\n");
  const url=URL.createObjectURL(new Blob([csv],{type:"text/csv"}));
  const link=el("a");link.href=url;link.download="xbd-tile-assessment.csv";link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
};

for (const button of nodes(".tab")) button.onclick=()=>void switchPage(button.dataset.page);
for (const button of nodes("dialog .close")) button.onclick=()=>button.closest("dialog").close();

$("#play").onclick=()=>{
  if(!usingMap()) return;
  playState(!playing);
  render();
  if(playing) void loop();
};
$("#step").onclick=()=>void step();
$("#reset").onclick=()=>void newRun();
$("#zoom-in").onclick=()=>zoom(1.23);
$("#zoom-out").onclick=()=>zoom(1/1.23);
$("#fit").onclick=()=>{view={zoom:1,x:0,y:0};paintBase();draw();};
for(const label of ["routes","centers"]) $(`#${label}`).onclick=event=>{
  const button=event.currentTarget;button.setAttribute("aria-pressed",String(button.getAttribute("aria-pressed")!=="true"));
  draw();
};
$("#expand-map").onclick = () => setExpanded(!expanded);
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || $("dialog[open]")) return;
  if(pointer)cancelDrag();
  else if (pending) cancelPlacement();
  else if (!$(".map-layers").hidden) closeLayers();
  else if (selected) {selected=null;locatedCandidate=null;render();}
  else if (expanded) setExpanded(false);
});
new ResizeObserver(scheduleResize).observe($("#map-wrap"));
$("#result-group").onchange=showResults;
$("#result-map").onchange=showResults;
for (const id of ["open-damage-evaluation","results-damage-evaluation"]) {
  $("#"+id).onclick=()=>void switchPage("damage-evaluation");
}
$("#damage-evaluation-back").onclick=()=>void switchPage(evaluationOrigin);
function updatePolicyMenu() {
  const previous = current()?.state.policy || (page === "city" && learnedAvailable.city ? "learned" : "priority");
  const entries = Object.fromEntries(Object.entries(dispatchers).filter(([key]) => !["learned","hybrid"].includes(key) || learnedAvailable[page]));
  options($("#policy"), entries, previous);
}
options($("#scenario"),scenarios.city);
async function initialize() {
  try {
    learnedAvailable = await api("/api/policies");
    if (learnedAvailable.warning) message(learnedAvailable.warning,true);
    if (!learnedAvailable.clip) {
      delete catalog.clip;
      const index=demoSteps.findIndex(([id])=>id==="clip");
      if(index>=0) demoSteps.splice(index,1);
      if(activeModel==="clip") activeModel="compact";
      if(page==="inference") paintLab();
    }
    if (["city","national"].includes(page)) updatePolicyMenu();
  } catch (error) {
    message(error.message, true);
  }
  if (["city","national"].includes(page) && !current()) await newRun();
}



async function openResults() {
  $("#results-data").replaceChildren(el("p","muted","Loading benchmark data…"));
  try {
    evaluationRequest ||= api("/api/results/overview").catch(error=>{evaluationRequest=null;throw error;});
    evaluation=await evaluationRequest;
    showResults();
    if(page==="figures")showFigures($("#result-group").value);
  } catch(error) {
    $(page==="figures"?"#figure-content":"#results-data").textContent=error.message;
  }
}

const coverageNote="Coverage is the share of affected people reached within 24 or 72 hours of each incident starting. Higher is better. Estimates can count the same person across incidents.";
function coverageCells(metrics) {
  if (!metrics || metrics.affected===0) return ["—","—"];
  return [coveragePercent(metrics.reached24),coveragePercent(metrics.reached72)];
}

function resultTable(headers, rows) {
  const table=el("table","results-table"), header=el("thead"), headerRow=el("tr"), body=el("tbody");
  for(const title of headers) headerRow.append(el("th","",title));
  header.append(headerRow);
  for(const row of rows) {
    const tr=el("tr");
    row.forEach((item,index)=>{
      const cell=el("td","",item);
      cell.dataset.label=headers[index];
      tr.append(cell);
    });
    body.append(tr);
  }
  table.append(header,body);
  const wrap=el("div","table-scroll");wrap.append(table);return wrap;
}

function resultFigure(item) {
  const card=el("figure","result-figure");
  const link=el("a");link.href="/api/figures/"+item.file;link.target="_blank";link.rel="noopener";
  const img=el("img");loadFigurePreview(img,item.file);img.alt=item.title;link.append(img);
  const caption=el("figcaption");caption.append(el("b","",item.title),el("span","muted",item.description));
  card.append(link,caption);
  return card;
}
async function openDamageEvaluation() {
  const output=$("#damage-evaluation-data"), downloads=$("#damage-downloads");
  output.replaceChildren(el("p","muted","Loading xBD evaluation…"));
  downloads.replaceChildren();
  try {
    const {damage:metrics,damage_segmentation:segmentation}=await api("/api/results/damage");
    if (!metrics?.test) {
      output.replaceChildren(el("p","muted","The tile evaluation report is unavailable."));
      return;
    }
    const link=el("a","","Metrics JSON ↓");
    link.href="/api/results/download/damage";
    downloads.append(link);

    const test=metrics.test, truePositive=test.damaged-test.missed;
    const trueNegative=test.tiles-test.damaged-test.false_alarms;
    const summary=el("div","damage-evaluation-summary");
    for (const [label,value] of [["Held-out tile accuracy",(100*test.accuracy).toFixed(1)+"%"],
      ["Correct tiles",whole.format(test.correct)+" / "+whole.format(test.tiles)],
      ["Damage recall",pct(test.recall)],["False alarms",whole.format(test.false_alarms)]]) {
      const stat=el("div");
      stat.append(el("span","muted",label),el("strong","",value));
      summary.append(stat);
    }
    const confusion=resultTable(["Reference label","Damage detected","No damage detected"],[
      ["Damage present",truePositive,test.missed],["No damage",test.false_alarms,trueNegative]
    ]);
    const events=Object.entries(metrics.events).map(([name,{current:row}])=>[
      name.replaceAll("-"," ").replace(/\b\w/g,c=>c.toUpperCase()),
      row.tiles,pct(row.accuracy),row.false_alarms,row.missed
    ]);
    const baseline=(100*metrics.baseline.accuracy).toFixed(1)+"%";
    output.replaceChildren(summary,
      el("p","muted","The validation-selected damage score threshold was "+pct(metrics.selected.validation.threshold)+
        ". The previous classifier scored "+baseline+" on the same "+whole.format(test.tiles)+" image pairs."),
      el("h3","","Held-out confusion matrix"),confusion,
      el("h3","","Results by disaster"),
      resultTable(["Disaster","Tiles","Accuracy","False alarms","Missed damaged tiles"],events));
    if (segmentation?.test) {
      const link=el("a","","Segmentation metrics JSON ↓");
      link.href="/api/results/download/damage-segmentation";
      downloads.append(link);
      const score=segmentation.test;
      const rows=[["All held-out tiles",score],...Object.entries(score.events).map(([name,row])=>[
        name.replaceAll("-"," ").replace(/\b\w/g,c=>c.toUpperCase()),row])];
      output.append(el("h3","","Damaged-building segmentation"),
        el("p","muted","Mask overlap and pixel accuracy for damaged-building areas across "+whole.format(score.tiles)+" tile pairs."),
        resultTable(["Disaster","Mask IoU","Dice","Pixel precision","Pixel recall"],
          rows.map(([name,row])=>[name,pct(row.iou),pct(row.dice),pct(row.precision),pct(row.recall)])));
    }
  } catch (error) {
    output.textContent=error.message;
  }
}
function showResults() {
  const key=$("#result-group").value,mode=$("#result-map").value;
  const output=$("#results-data");
  output.replaceChildren();
  $("#result-map-label").hidden=key!=="dispatch";
  $("#results-title").textContent={dispatch:"Dispatch agents",find:"Person retrieval"}[key];
  $("#result-downloads").replaceChildren();
  const figures=evaluation.figures?.[key] || [];
  const visible=key==="dispatch"?figures.filter(figure=>figure.file.startsWith("dispatch-"+mode)||figure.file==="dispatch-rankings.png"):figures;
  if(!visible.length && key!=="dispatch") {
    output.append(el("p","muted","Completed figures will appear after the evaluation report is generated."));
    return;
  }
  const links=key==="dispatch"?[["dispatch","Run data CSV"],["dispatch-summary","Summary JSON"]]:
    [["find","Retrieval JSON"],...(Object.keys(evaluation.clip||{}).length?[["clip","CLIP JSON"]]:[])];
  for(const [target,title] of links) {
    const a=el("a","",title+" ↓");a.href="/api/results/download/"+target;$("#result-downloads").append(a);
  }
  if(key==="dispatch") {
    const stats=evaluation.dispatch?.[mode] || {};
    const pairs=[];
    if(Object.keys(stats).length) output.append(scenarioScores(stats,mode));
    if(mode==="national") return;
    for(const [condition,row] of Object.entries(stats)) {
      for(const [policy,p] of Object.entries(row.versus_optimizer)) {
        pairs.push([scenarios[mode][condition],dispatchers[policy],row.paired_runs,
          whole.format(Math.round(p.mean_difference)),p.bootstrap_ci95.map(x=>whole.format(Math.round(x))).join(" to "),
          p.wilcoxon_p.toPrecision(3)]);
      }
    }
    output.append(el("p","muted","Compare agents on identical held-out scenarios. A negative paired difference indicates less simulated harm than the optimizer."));
    if(pairs.length) output.append(resultTable(["Scenario","Dispatcher","Pairs","Mean Δ","95% interval","Wilcoxon p"],pairs));
  } else {
    const entries={...evaluation.find};
    for(const [name,row] of Object.entries(evaluation.clip||{})) entries[name]=row.held_both;
    const fmt=v=>Number.isFinite(v)?(100*v).toFixed(1)+"%":"—";
    output.append(el("p","muted","The held-out gallery uses procedural sprites. Binding measures which of two swapped descriptions scores higher."));
    output.append(resultTable(["Variant","Binding","Recall@1","Recall@3","Recall@5","MRR","Ranking latency"],Object.entries(entries).map(([name,row])=>
      [name.replaceAll("_"," "),fmt(row.binding),fmt(row["recall@1"]),fmt(row["recall@3"]),fmt(row["recall@5"]),
        row.mrr?.toFixed(3)||"—",row.latency_ms?.toFixed(3)||"—"])));
  }
  output.append(...visible.map(resultFigure));
}

$("#open-figures").onclick=()=>void switchPage("figures");
$("#figures-back").onclick=()=>void switchPage("results");
for(const button of nodes("[data-collection]")) {
  button.onclick=()=>showFigures(button.dataset.collection);
}

function figureSummary(group) {
  const panel=el("div","figure-summary");
  function comparison(title,rows,format,max) {
    const chart=el("section","panel");
    chart.append(el("h3","",title));
    for(const [name,value] of rows) {
      const line=el("div","figure-bar");
      const track=el("div"),fill=el("i");
      fill.style.width=(value/max*100)+"%";
      track.append(fill);
      line.append(el("span","",name),track,el("b","",format(value)));
      chart.append(line);
    }
    panel.append(chart);
  }
  if(group==="dispatch") {
    for(const mode of ["city","national"]) {
      const records=Object.values(evaluation.dispatch[mode]);
      const wins=Object.keys(records[0].mean_harm).map(id=>[
        dispatchers[id],records.filter(row=>row.mean_harm[id]===Math.min(...Object.values(row.mean_harm))).length
      ]);
      comparison((mode==="city"?"City":"National")+" · Lowest harm by condition",wins,
        value=>value+" / "+records.length,records.length);
    }
  } else if(group==="find") {
    const names={zero_shot:"Zero-shot",clip_inbatch:"In-batch",clip_hard:"Hard negatives",clip_multiview:"Multi-view"};
    for(const [key,label] of [["binding","Attribute binding"],["recall@1","Recall at rank 1"]]) {
      const rows=Object.entries(evaluation.clip).map(([id,data])=>[names[id]||id,data.held_both[key]]);
      comparison("CLIP · "+label,rows,pct,1);
    }
  } else {
    const names={post:"Post only",siamese:"Siamese CE",binary:"Binary margin",ordinal:"Ordinal margin"};
    for(const [key,label] of [["clean","Clean pairs"],["nuisance","Lighting and shift"]]) {
      const rows=Object.entries(evaluation.archived_damage).map(([id,data])=>[names[id]||id,data[key].macro_f1]);
      comparison(label+" · Macro F1",rows,pct,1);
    }
  }
  return panel;
}

function showFigures(group) {
  const content=$("#figure-content");
  if(!evaluation?.figures) {
    content.textContent="Results are loading…";
    return;
  }
  for(const button of nodes("[data-collection]")) {
    button.setAttribute("aria-pressed",String(button.dataset.collection===group));
  }
  const notes={
    dispatch:"Each bar counts conditions where a dispatcher achieved the lowest mean harm. Tied dispatchers each receive credit.",
    find:"These CLIP scores use held-out clothing combinations and descriptions. The figures also include the compact encoders.",
    archived:"Earlier experiments on procedural image pairs. See Damage evaluation for the xBD model."
  };
  const grid=el("div","figure-grid");
  for(const item of evaluation.figures[group]) {
    const card=el("figure","panel"),caption=el("figcaption");
    caption.append(el("h3","",item.title),el("p","muted",item.description));
    const preview=el("button","figure-preview"),img=el("img");
    preview.setAttribute("aria-label","Enlarge "+item.title);
    img.alt=item.title;
    loadFigurePreview(img,item.file);
    preview.append(img);
    preview.onclick=()=>{
      if(!img.naturalWidth)return;
      $("#figure-name").textContent=item.title;
      const full=$("#figure-full");
      full.removeAttribute("src");
      loadImage(full,"/api/figures/"+item.file);
      full.alt=item.title;
      full.classList.remove("original-size");
      $("#figure-scale").textContent="Actual size";
      $("#figure-save").href="/api/figures/"+item.file;
      $("#figure-viewer").showModal();
      $(".figure-scroll").scrollTo(0,0);
    };
    card.append(caption,preview);
    grid.append(card);
  }
  content.replaceChildren(figureSummary(group),el("p","muted",notes[group]),grid);
}
$("#figure-scale").onclick=()=>{
  const full=$("#figure-full");
  const original=full.classList.toggle("original-size");
  $("#figure-scale").textContent=original?"Fit to window":"Actual size";
};
