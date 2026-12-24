"use strict";
const openSovereign = (() => {
  const status = $("#sd-status");
  const setup = $("#sd-setup"), studyForm = $("#sd-study-form");
  const labels = ["Interceptors", "Fighter readiness", "Ground readiness"];
  let scenario, busy = false, studyRunning = false;
  const request = (action, data) => api("/api/sovereign", {action, ...data});
  const button = (text, onclick, css) => {
    const node = el("button", css, text);
    node.type = "button";
    node.onclick = onclick;
    return node;
  };
  function download(name, value) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value,null,2)], {type:"application/json"}));
    const anchor = el("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const play = $("#sd-play"), step = $("#sd-step"), speed = $("#sd-speed");
  const total = values => values.reduce((sum,n)=>sum+n,0);
  const complete = () => scenario && scenario.turn === scenario.rounds;
  let map, selected = -1, proposal, draft, editedWave;
  let running = false, single = false, frame, previousTime, progress = 0;
  let manual = null;

  function focus(index) {
    if (draft && busy) return;
    if (draft && index>=0) {
      selectDraft(index);
      const action = $("#sd-tool").value;
      if (action !== "select") {
        const add = $("#sd-fields [data-add='"+action+"']");
        if (add.disabled) $("#sd-edit-note").textContent = "Limit reached. Remove an allocation with − or choose another resource.";
        else add.click();
      }
      return;
    }
    selected = index;
    map.focus(index);
    [...$("#sd-sectors").children].forEach((card,i)=>card.setAttribute("aria-pressed",String(index===i)));
  }
  $("#sd-fit").onclick = () => { if (map) focus(-1); };
  $("#sd-in").onclick = () => map?.zoomBy(1.3);
  $("#sd-out").onclick = () => map?.zoomBy(1/1.3);
  $("#sd-export").onclick = () => download("sovereign-run.json",scenario);

  function controls() {
    const finished = Boolean(complete());
    play.disabled = !scenario || (busy && !running);
    step.disabled = !scenario || busy || running || finished;
    $("#sd-restart").disabled = busy || !scenario;
    for (const field of setup.elements) field.disabled = busy || Boolean(draft);
    $("#sd-edit").disabled = busy || !scenario || finished;
    for (const field of nodes("#sd-editor > select,#sd-editor .sd-title button,.sd-tool select,.sd-edit-actions button")) field.disabled = busy;
    play.replaceChildren(icon(running?"pause":"play"),running?"Pause":finished?"Run PPO again":progress?"Resume":"Play PPO");
    $("#sd-state").textContent = draft?"Editing":finished?"Complete":running?"Running":busy?"Loading":progress?"Paused":"Ready";
    $("#sd-state").classList.toggle("live",running);
    $("#sd-export").hidden = !finished;
  }
  function showStatus(snapshot) {
    const {sectors,complete:finished,covered,resolved,responding,hasPlan,inventory,spent} = snapshot;
    const metrics = [["Interceptors",inventory],["Air impact",finished?"—":scenario.impact+"×"],
      ["Disruption",total(sectors.map(s=>s.disruption))]];
    $("#sd-metrics").replaceChildren(...metrics.map(([name,value])=>{
      const cell = el("div");
      cell.append(el("span","",name),el("strong","",value));
      return cell;
    }));
    $("#sd-policy").textContent = finished?"Final totals":manual?"Operator":hasPlan?"Joint PPO":"";
    const cards = sectors.map((sector,index) => {
      const card = button("",()=>focus(selected===index?-1:index),"sd-zone");
      card.setAttribute("aria-pressed",String(selected===index));
      const name = el("span","sd-name");
      name.append(el("strong","",sector.name),el("span","",sector.disruption+" disruption"));
      card.append(name);
      if (!finished) {
        const load = el("span","sd-load");
        load.append(el("span","","Air "+sector.air),el("span","","Ground "+sector.ground));
        const weight = sector.airWeight ? " · "+sector.airWeight+"× exposure" : "";
        load.append(el("small","",covered ? (resolved?"Overflow":"Remaining") : "From "+sector.direction+weight));
        card.append(load);
        if (hasPlan) {
          const {fighters,interceptors,support} = sector;
          const fighterLabel = fighters===1?" fighter":" fighters";
          const stockLabel = interceptors===1?" interceptor":" interceptors";
          card.append(el("span","sd-units",fighters+fighterLabel+" · "+interceptors+stockLabel+" · "+support+" support"));
        }
      }
      return card;
    });
    $("#sd-sectors").replaceChildren(...cards);
    const event = $("#sd-event");
    const last = scenario.history.at(-1);
    const usage = n => n+(n===1?" interceptor":" interceptors");
    if (finished) {
      event.textContent = "All "+scenario.rounds+" rounds complete. "+inventory+" interceptors left.";
    } else if (resolved) {
      event.textContent = "Overflow · "+total(sectors.map(s=>s.air))+" air, "+total(sectors.map(s=>s.ground))+
        " ground · +"+total(sectors.map(s=>s.added))+" disruption";
    } else if (covered) {
      event.textContent = total(sectors.map(s=>s.handled))+" load covered. "+
        (sectors.some(s=>s.fighters)?"Fighters returning.":"");
    } else if (responding) {
      const extra = total(sectors.map(s=>Math.max(0,s.fighters+s.interceptors-s.air)+Math.max(0,s.support-s.ground)));
      event.textContent = usage(spent)+" spent · "+(extra?extra+" allocations above demand":"All allocations within demand");
    } else if (last) {
      event.textContent = "Round "+last.turn+" · "+usage(total(last.orders[0]))+" spent · +"+total(last.disruption)+" disruption";
    } else {
      event.textContent = "Fighter and ground readiness renew each round. Only interceptors reduce stock.";
    }
  }
  function paint(refresh=false) {
    if (!scenario) return;
    const snapshot = sovereignPlayback(scenario,draft || manual || proposal,draft?0:progress,draft?.wave || editedWave);
    if (draft) snapshot.phase = "Editing "+scenario.sectors[Number(region.value)].name;
    $("#sd-elapsed").style.width = (complete()?100:snapshot.progress*100)+"%";
    const phase = $("#sd-phase");
    if (refresh || phase.textContent !== snapshot.phase) {
      phase.textContent = snapshot.phase;
      showStatus(snapshot);
    }
    snapshot.editing = draft ? Number(region.value) : -1;
    map.render(snapshot);
  }
  const region = $("#sd-region");
  function setEditing(active) {
    $("#sd-editor").hidden = !active;
    $(".sd-operations").classList.toggle("editing",active);
    for (const field of [play,step,$("#sd-restart"),$("#sd-edit"),speed]) field.hidden = active;
    controls();
    paint(true);
  }
  function selectDraft(index) {
    region.value = String(index);
    selected = index;
    showEditor();
  }
  function showEditor() {
    const i = Number(region.value);
    const fields = $("#sd-fields");
    fields.replaceChildren();
    function adjust(label,values,limit,key) {
      const shared = typeof key === "number";
      const row = el("div","sd-adjust");
      const available = shared ? limit-total(values) : limit-values[i];
      const name = el("span","",label);
      if (shared) name.append(el("small","",available+" left"));
      const change = delta => {
        values[i] += delta;
        draft.usePPO = false;
        showEditor();
      };
      const minus = button("−",()=>change(-1));
      const plus = button("+",()=>change(1));
      minus.setAttribute("aria-label","Remove "+label);
      plus.setAttribute("aria-label","Add "+label);
      plus.dataset.add = key;
      minus.disabled = busy || values[i]===0;
      plus.disabled = busy || available===0;
      row.append(name,minus,el("strong","",values[i]),plus);
      fields.append(row);
    }
    adjust("Air load",draft.wave.air,5,"air");
    adjust("Ground load",draft.wave.ground,3,"ground");
    const bearing = el("label","sd-bearing","Air approach from");
    const direction = el("select");
    for(const point of compass) direction.add(new Option(point,point));
    direction.value = draft.wave.directions[i];
    direction.disabled = busy;
    direction.onchange = () => {
      draft.wave.directions[i] = direction.value;
      showEditor();
    };
    bearing.append(direction);
    fields.append(bearing);
    const limits = [Math.min(4,scenario.inventory),scenario.fighters,scenario.ground];
    labels.forEach((label,row)=>adjust(label,draft.orders[row],limits[row],row));
    $("#sd-edit-note").textContent = draft.usePPO ? "PPO proposal for all three sectors. Edit any count to take control." :
      "Air exposure for "+draft.wave.directions[i]+" is "+scenario.exposures[i][compass.indexOf(draft.wave.directions[i])]+"×. Run round starts this wave from the beginning.";
    paint(true);
  }
  $("#sd-edit").onclick = () => {
    pause();
    const wave = editedWave || {
      air:scenario.sectors.map(s=>s.air),ground:scenario.sectors.map(s=>s.ground),
      directions:scenario.directions
    };
    const orders = (manual || proposal)?.orders || labels.map(()=>[0,0,0]);
    draft = structuredClone({wave,orders,usePPO:false});
    region.replaceChildren(...scenario.sectors.map((s,i)=>new Option(s.name,i)));
    $("#sd-tool").value = "select";
    map.focus(-1);
    setEditing(true);
    selectDraft(selected<0?0:selected);
    $(".sd-workspace").scrollIntoView({block:"start"});
  };
  region.onchange = () => selectDraft(Number(region.value));
  $("#sd-cancel").onclick = () => {
    draft = null;
    setEditing(false);
    focus(-1);
    $(".sd-workspace").scrollIntoView({block:"start"});
  };
  $("#sd-clear").onclick = () => {
    draft.orders.forEach(row=>row.fill(0));
    draft.usePPO = false;
    showEditor();
  };
  async function confirmDraft(apply) {
    if (busy || !draft) return;
    status.textContent = "";
    busy = true;
    controls();
    showEditor();
    const usePPO = !apply || draft.usePPO;
    try {
      const result = await request(usePPO?"recommend":"preview",{
        turn:scenario.turn,wave:draft.wave,orders:draft.orders
      });
      if (!result.airOverflow) throw new Error("Reload the simulator to update the playback data.");
      if (!apply) {
        draft.orders = result.orders;
        draft.usePPO = true;
        return;
      }
      editedWave = draft.wave;
      manual = usePPO ? null : result;
      proposal = usePPO ? result : null;
      draft = null;
      progress = 0;
      setEditing(false);
      focus(-1);
      $("#sd-map").scrollIntoView({block:"center"});
    } catch(error) {
      status.textContent = error.message;
      return;
    } finally {
      busy = false;
      controls();
      if (draft) {
        showEditor();
        if (status.textContent) $("#sd-edit-note").textContent = status.textContent;
      }
    }
    await begin(true);
  }
  $("#sd-suggest").onclick = () => confirmDraft(false);
  $("#sd-apply").onclick = () => confirmDraft(true);
  function render() {
    const {turn,rounds,history} = scenario;
    $("#sd-round").textContent = "Round "+Math.min(turn+1,rounds)+" / "+rounds;
    const last = history.at(-1);
    const report = $("#sd-history");
    report.replaceChildren();
    if (last) {
      const log = el("section","panel sd-history");
      log.append(el("h2","","Round log"),resultTable(["Round","Allocation","Interceptors","Air overflow","Ground overflow","Disruption"],
        [...history].reverse().map(row=>[row.turn,(row.source==="auto"?"Joint PPO":"Operator")+(row.wave?" · edited wave":""),
          total(row.orders[0]),total(row.airOverflow),total(row.groundOverflow),total(row.disruption)])));
      report.append(log);
    }
    paint(true);
    controls();
  }
  function pause() {
    running = false;
    cancelAnimationFrame(frame);
    previousTime = null;
    controls();
  }
  function fail(error) {
    pause();
    status.textContent = error.message;
  }
  async function loadProposal() {
    if (busy || complete()) return;
    status.textContent = "";
    busy = true;
    controls();
    try {
      proposal ||= await request("recommend",{turn:scenario.turn,wave:editedWave});
      if (!proposal.airOverflow) {
        proposal = null;
        throw new Error("Reload the simulator to update the playback data.");
      }
      paint(true);
    } catch(error) { fail(error); }
    finally { busy=false; controls(); }
  }
  async function resolveRound() {
    busy = true;
    controls();
    try {
      scenario = await request(manual?"advance":"auto",{turn:scenario.turn,orders:(manual || proposal).orders,wave:editedWave});
      progress = 0;
      proposal = manual = editedWave = null;
      if (single || complete()) pause();
      render();
    } catch(error) {
      progress = 0;
      manual = proposal = editedWave = null;
      fail(error);
      render();
      return;
    } finally { busy=false; controls(); }
    if (running) await begin(false);
    else if (!complete()) await loadProposal();
  }
  function tick(time) {
    if (!running) return;
    if (previousTime!=null) progress = Math.min(1,progress+(time-previousTime)*Number(speed.value)/6000);
    previousTime = time;
    paint();
    if (progress>=1) void resolveRound();
    else frame = requestAnimationFrame(tick);
  }
  async function begin(oneRound) {
    if (busy || complete() || draft) return;
    if (page!=="sovereign" || document.hidden) { pause(); return; }
    status.textContent = "";
    running = true;
    single = oneRound;
    previousTime = null;
    if (!manual && !proposal) await loadProposal();
    if (!running) return;
    controls();
    paint(true);
    frame = requestAnimationFrame(tick);
  }
  async function start(config, replay=false) {
    if (busy) return;
    pause();
    busy = true;
    status.textContent = "";
    controls();
    try {
      if (!map) {
        const geography = await request("map",{});
        map = createSovereignMap($("#sd-map"),geography,focus);
      }
      scenario = await request("start",config);
      progress = 0;
      manual = proposal = editedWave = null;
      focus(-1);
      render();
    } catch(error) { fail(error); return; }
    finally { busy=false; controls(); }
    if (replay) await begin(false);
    else await loadProposal();
  }
  function restart(replay=false) {
    const {seed,tier,profile} = scenario;
    return start({seed,tier,profile},replay);
  }
  const newScenario = () => start({seed:+$("#sd-seed").value,tier:$("#sd-tier").value,profile:$("#sd-profile").value});
  setup.onsubmit = event => { event.preventDefault(); void newScenario(); };
  play.onclick = () => {
    if (running) pause();
    else if (complete()) void restart(true);
    else void begin(progress>0 || editedWave ? single : false);
  };
  step.onclick = () => begin(true);
  $("#sd-restart").onclick = () => restart();
  document.addEventListener("visibilitychange",()=>{ if(document.hidden && running) pause(); });
  studyForm.onsubmit = async event => {
    event.preventDefault();
    if (studyRunning) return;
    studyRunning = true;
    const submit = studyForm.querySelector("button");
    submit.disabled = true;
    const out = $("#sd-study-output");
    const tier = $("#sd-tier").value;
    const profile = $("#sd-profile").value;
    const profileLabel = $("#sd-profile").selectedOptions[0].text;
    const count = +$("#sd-eval-count").value;
    out.textContent = "Running "+count+" paired scenarios…";
    try {
      const rows = await request("study",{seed:+$("#sd-eval-seed").value,count,tier,profile});
      const policies = [...new Set(rows.map(row=>row.policy))];
      out.replaceChildren(el("p","sd-muted",tier+" resources · "+profileLabel+" · "+(rows.length/policies.length)+" paired seeds"),
        resultTable(["Policy","Mean disruption","Mean interceptors used","Mean air overflow","Mean ground overflow"],policies.map(policy=>{
          const trials=rows.filter(row=>row.policy===policy);
          return [policy,...["disruption","spent","airOverflow","groundOverflow"].map(key=>(total(trials.map(row=>row[key]))/trials.length).toFixed(1))];
        })),button("Export benchmark",()=>download("sovereign-benchmark.json",{tier,profile,rows})));
    } catch(error) { out.textContent = error.message; }
    finally {studyRunning=false;submit.disabled=false;}
  };
  async function open() {
    if (!scenario) await newScenario();
    else paint();
  }
  open.pause = pause;
  return open;
})();
