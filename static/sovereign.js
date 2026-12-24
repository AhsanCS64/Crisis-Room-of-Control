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
  let manual = null, review = null;
  const next = $("#sd-next");
  const replay = $("#sd-replay");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  replay.onclick = () => map?.replayEffects();
  const stages = nodes("#sd-stages span");
  const present = $("#sd-present");
  function presentation(active) {
    $("#sovereign").classList.toggle("presenting",active);
    present.textContent = active ? "Exit view" : "Present";
    present.setAttribute("aria-pressed",String(active));
    if (active && map) focus(-1);
    workspaceContent.scrollTop = 0;
  }
  present.onclick = () => presentation(!$("#sovereign").classList.contains("presenting"));
  document.addEventListener("keydown",event=>{
    if (page==="sovereign" && event.key==="Escape" && $("#sovereign").classList.contains("presenting")) presentation(false);
  });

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
    $("#sd-edit").disabled = busy || !scenario || finished || Boolean(review);
    $("#sd-edit").title = review && !finished ? "Select Next round to edit the next wave." : "";
    replay.hidden = running || busy || Boolean(draft) || (!review && progress<waveTiming.coverage) ||
      !(editedWave ? total(editedWave.air)+total(editedWave.ground) : (review || scenario)?.sectors.some(s=>s.air+s.ground)) ||
      reducedMotion.matches;
    next.disabled = !scenario || busy || running || finished;
    next.textContent = review && !finished ? "Next round" : "Next phase";
    next.hidden = finished || Boolean(draft);
    for (const field of nodes("#sd-editor > select,#sd-editor .sd-title button,.sd-tool select,.sd-edit-actions button")) field.disabled = busy;
    play.replaceChildren(icon(running?"pause":"play"),running?"Pause":finished?"Play again":progress?"Resume":"Autoplay");
    const guided = single && previousTime===null && (progress===waveTiming.response || progress===waveTiming.coverage);
    $("#sd-state").textContent = draft?"Editing":finished?"Complete":review?"Result":running?"Running":busy?"Loading":guided?"Guided":progress?"Paused":"Ready";
    $("#sd-state").classList.toggle("live",running);
    $("#sd-export").hidden = !finished;
  }
  function showStatus(snapshot) {
    const {sectors,stage,covered,resolved,responding,inventory,spent,impact} = snapshot;
    const sum = key => total(sectors.map(s=>s[key]));
    const count = (n,label) => n+" "+label+(n===1?"":"s");
    const source = snapshot.operator ? "Operator" : "Joint PPO";
    const incoming = sum("air")+sum("ground");
    const through = sum("airLeft")+sum("groundLeft");
    const costliest = sectors.filter(s=>s.air).sort((a,b)=>b.airCost-a.airCost || b.air-a.air)[0];
    const avoided = sum("unopposed")-sum("added");
    const surplus = total(sectors.map(s=>Math.max(0,s.fighters+s.interceptors-s.air)+Math.max(0,s.support-s.ground)));
    const metrics = [["Interceptors",inventory],["Air impact",impact+"×"],["Run disruption",sum("disruption")]];
    $("#sd-metrics").replaceChildren(...metrics.map(([name,value])=>{
      const cell = el("div");
      cell.append(el("span","",name),el("strong","",value));
      return cell;
    }));
    stages.forEach((node,i)=>{
      node.classList.toggle("done",i<stage);
      if (i===stage) node.setAttribute("aria-current","step");
      else node.removeAttribute("aria-current");
    });
    $("#sd-title").textContent = ["Exposure by sector","Resources assigned","Coverage by sector","Disruption by sector"][stage];
    $("#sd-policy").textContent = snapshot.hasPlan ? source : "Loading";
    const cards = sectors.map((s,index) => {
      const card = button("",()=>focus(selected===index?-1:index),"sd-zone");
      card.setAttribute("aria-pressed",String(selected===index));
      const name = el("span","sd-name");
      const value = resolved ? "+"+s.added+" pts" : covered ? s.handled+" covered" :
        responding ? (s.air ? s.airCost+" pts / air" : "2 pts / ground") : s.air ? "From "+s.direction : "No air load";
      name.append(el("strong","",s.name),el("b",resolved && s.added?"sd-loss":"",value));
      card.append(name);
      const line = (label,detail) => {
        const row = el("span","sd-calc");
        row.append(el("span","",label),el("strong","",detail));
        card.append(row);
      };
      if (resolved) {
        line("Air",s.air ? s.airLeft+" through × "+s.airCost+" = "+(s.airLeft*s.airCost) : "No incoming units");
        line("Ground",s.ground ? s.groundLeft+" through × 2 = "+(s.groundLeft*2) : "No incoming units");
      } else if (covered) {
        line("Air",s.air+" − "+(s.air-s.airLeft)+" covered = "+s.airLeft+" through");
        line("Ground",s.ground+" − "+(s.ground-s.groundLeft)+" covered = "+s.groundLeft+" through");
      } else if (responding) {
        line("Air · "+s.air,count(s.fighters,"fighter")+" + "+count(s.interceptors,"interceptor"));
        line("Ground · "+s.ground,s.support+" support");
      } else {
        line("Air · "+s.air,s.air ? "2 × "+impact+" × "+s.airWeight+" = "+s.airCost+" pts each" : "—");
        line("Ground · "+s.ground,s.ground ? "2 pts each" : "—");
      }
      return card;
    });
    $("#sd-sectors").replaceChildren(...cards);
    const key = $("#sd-key");
    const editing = snapshot.editing>=0;
    const labels = covered ? ["✓ Covered","! Through"] :
      responding || editing ? ["+ Assigned","Unassigned"] : ["1 square = 1 incoming unit"];
    key.replaceChildren(...labels.map((label,i)=>el("span",covered ? (i?"through":"covered") :
      i===0 && (responding || editing)?"sd-assigned":"incoming",label)));
    key.append(el("strong","",["Circle = incoming","Circle = sent","Circle = through","Circle = points"][stage]));
    const event = $("#sd-event");
    const story = $("#sd-story");
    let title,detail;
    if (editing) {
      title = "Editing "+sectors[snapshot.editing].name;
      detail = "Select a sector to edit its incoming units and response. Blue squares show assigned coverage.";
    } else if (resolved) {
      title = "+"+sum("added")+" disruption this round · "+avoided+" points avoided";
      detail = "With no response, this wave would cost "+sum("unopposed")+" points. "+sum("handled")+" of "+incoming+" incoming units covered.";
      event.textContent = complete() ? "Final score · "+sum("disruption")+" disruption in "+scenario.rounds+" rounds. Lower is better." :
        count(spent,"interceptor")+" spent. Fighters and ground support return next round.";
    } else if (covered) {
      title = sum("handled")+" of "+incoming+" covered · "+through+" through";
      detail = incoming ? count(sum("air")-sum("airLeft"),"air unit")+" shot down · "+
        count(sum("ground")-sum("groundLeft"),"ground unit")+" blocked"+(through?" · Orange rings show breakthroughs.":".") :
        "No incoming units this round.";
      event.textContent = surplus ? count(surplus,"assignment")+" exceeded demand. Extra resources cannot cover another sector." :
        "Each fighter or interceptor covers one air unit. Each support unit covers one ground unit.";
    } else if (responding) {
      title = source+" assigned "+count(sum("fighters"),"fighter")+", "+count(spent,"interceptor")+" and "+sum("support")+" support";
      detail = surplus ? count(surplus,"assignment")+" above demand. Extra coverage stays in its assigned sector." :
        costliest ? costliest.name+" gets "+count(costliest.fighters+costliest.interceptors,"air defense unit")+
          " for "+costliest.air+" incoming. Each miss costs "+costliest.airCost+" points." :
          "No incoming air units. Each ground support unit covers one ground unit.";
      event.textContent = "Interceptor stock · "+(inventory+spent)+" − "+spent+" = "+inventory+". Fighters and support renew each round.";
    } else {
      title = count(incoming,"incoming unit")+" · "+sum("air")+" air and "+sum("ground")+" ground";
      detail = "Available this round · "+count(scenario.fighters,"fighter")+", "+scenario.ground+" support and up to "+count(Math.min(4,inventory),"interceptor")+".";
      event.textContent = "Air cost = 2 × round impact × exposure from the arrow direction. Exposure is simulated.";
    }
    story.replaceChildren(el("strong","",title),el("span","",detail));
  }
  let lastStage;
  function paint(refresh=false) {
    if (!scenario) return;
    const snapshot = review || sovereignPlayback(scenario,draft || manual || proposal,draft?0:progress,draft?.wave || editedWave);
    if (!review) snapshot.operator = Boolean(manual);
    snapshot.editing = draft ? Number(region.value) : -1;
    snapshot.showAllocationMotion = !reducedMotion.matches && !draft && snapshot.progress>waveTiming.response;
    $("#sd-elapsed").style.width = snapshot.progress*100+"%";
    if (refresh || lastStage !== snapshot.stage) {
      lastStage = snapshot.stage;
      showStatus(snapshot);
    }
    map.render(snapshot);
  }
  const region = $("#sd-region");
  function setEditing(active) {
    $("#sd-editor").hidden = !active;
    $(".sd-operations").classList.toggle("editing",active);
    for (const field of [play,step,next,$("#sd-restart"),$("#sd-edit"),speed]) field.hidden = active;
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
      draft.usePPO = false;
      showEditor();
    };
    bearing.append(direction);
    fields.append(bearing);
    const limits = [Math.min(4,scenario.inventory),scenario.fighters,scenario.ground];
    labels.forEach((label,row)=>adjust(label,draft.orders[row],limits[row],row));
    const from = draft.wave.directions[i];
    const exposure = scenario.exposures[i][compass.indexOf(from)];
    $("#sd-edit-note").textContent = "From "+from+" · "+exposure+"× exposure · "+(2*scenario.impact*exposure)+" points per uncovered air unit. "+
      (draft.usePPO ? "PPO orders active." : "Manual orders active. Use PPO to recalculate all sectors.");
    paint(true);
  }
  $("#sd-edit").onclick = () => {
    pause();
    const wave = editedWave || {
      air:scenario.sectors.map(s=>s.air),ground:scenario.sectors.map(s=>s.ground),
      directions:scenario.directions
    };
    const orders = (manual || proposal)?.orders || labels.map(()=>[0,0,0]);
    draft = structuredClone({wave,orders,usePPO:Boolean(proposal && !manual)});
    region.replaceChildren(...scenario.sectors.map((s,i)=>new Option(s.name,i)));
    $("#sd-tool").value = "select";
    map.focus(-1);
    setEditing(true);
    selectDraft(selected<0?0:selected);
    if (!$("#sovereign").classList.contains("presenting")) $("#sd-demo .sd-workspace").scrollIntoView({block:"start"});
  };
  region.onchange = () => selectDraft(Number(region.value));
  $("#sd-cancel").onclick = () => {
    draft = null;
    setEditing(false);
    focus(-1);
    if (!$("#sovereign").classList.contains("presenting")) $("#sd-demo .sd-workspace").scrollIntoView({block:"start"});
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
      if (!result.incomingAir) throw new Error("Reload the simulator to update the playback data.");
      if (!apply) {
        draft.orders = result.orders;
        draft.usePPO = true;
        return;
      }
      const changed = scenario.sectors.some((s,i)=>s.air!==draft.wave.air[i] ||
        s.ground!==draft.wave.ground[i] || scenario.directions[i]!==draft.wave.directions[i]);
      editedWave = changed ? draft.wave : null;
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
    $("#sd-round").textContent = "Round "+(review ? turn : Math.min(turn+1,rounds))+" / "+rounds;
    const report = $("#sd-history");
    report.replaceChildren();
    if (history.length) {
      const log = el("section","panel sd-history");
      const unopposed = total(history.map(row=>total(row.unopposed)));
      const actual = total(history.map(row=>total(row.disruption)));
      log.append(el("h2","","Round log"),el("p","sd-muted","Run so far · "+actual+" disruption vs "+unopposed+
        " without a response. "+(unopposed-actual)+" points avoided."));
      log.append(resultTable(["Round","Allocation","Incoming","Covered","Air through","Ground through","No response","Disruption"],
        [...history].reverse().map(row=>[row.turn,(row.source==="auto"?"Joint PPO":"Operator")+(row.wave?" · edited wave":""),
          total(row.incomingAir)+total(row.incomingGround),
          total(row.incomingAir)+total(row.incomingGround)-total(row.airOverflow)-total(row.groundOverflow),
          total(row.airOverflow),total(row.groundOverflow),total(row.unopposed),total(row.disruption)])));
      for (const row of [...history].reverse()) {
        const details = el("details");
        details.append(el("summary","","Round "+row.turn+" · "+total(row.orders[0])+" interceptors spent · Show sector calculations"),
          resultTable(["Sector","Air in","Fighters","Interceptors","Air score","Ground in","Support","Ground score","Total"],
            scenario.sectors.map((s,i)=>[s.name,row.incomingAir[i]+" from "+row.directions[i],row.orders[1][i],row.orders[0][i],
              row.airOverflow[i]+" × "+row.airCost[i],row.incomingGround[i],row.orders[2][i],row.groundOverflow[i]+" × 2",row.disruption[i]])));
        log.append(details);
      }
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
      if (!proposal.incomingAir) {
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
      const before = scenario;
      scenario = await request(manual?"advance":"auto",{turn:scenario.turn,orders:(manual || proposal).orders,wave:editedWave});
      progress = 0;
      proposal = manual = editedWave = null;
      if (single || complete() || !running) {
        const result = scenario.history.at(-1);
        review = sovereignPlayback(before,result,1,{
          air:result.incomingAir,ground:result.incomingGround,directions:result.directions
        });
        review.operator = result.source!=="auto";
        pause();
      }
      render();
    } catch(error) {
      progress = 0;
      manual = proposal = editedWave = null;
      fail(error);
      render();
      return;
    } finally { busy=false; controls(); }
    if (running) await begin(false);
    else if (!review && !complete()) await loadProposal();
  }
  function tick(time) {
    if (!running) return;
    if (previousTime!=null) {
      const elapsed = Math.min(120,time-previousTime);
      progress = Math.min(1,progress+elapsed*Number(speed.value)/roundDuration);
    }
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
    if (review) {
      review = null;
      render();
    }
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
      review = null;
      progress = 0;
      manual = proposal = editedWave = null;
      focus(-1);
      render();
      workspaceContent.scrollTop = 0;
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
  next.onclick = async () => {
    if (running || busy || draft || complete()) return;
    if (review) {
      review = null;
      render();
      await loadProposal();
      return;
    }
    if (!manual && !proposal) await loadProposal();
    if (!manual && !proposal) return;
    single = true;
    if (progress>=waveTiming.coverage) {
      progress = 1;
      paint(true);
      await resolveRound();
      return;
    }
    progress = progress<waveTiming.response ? waveTiming.response : waveTiming.coverage;
    paint(true);
    if (progress===waveTiming.coverage) map.replayEffects();
    controls();
  };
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
  const live = createLiveSandbox(request);
  async function open() {
    if (!$("#sd-live").hidden) return live.open();
    if (!scenario) await newScenario();
    else paint(true);
  }
  open.pause = () => { pause(); map?.stopEffects(); live.hide(); };
  function switchMode(isLive) {
    open.pause();
    $("#sd-live").hidden = !isLive;
    $("#sd-demo").hidden = isLive;
    $("#sl-tab").setAttribute("aria-pressed",String(isLive));
    $("#sd-tab").setAttribute("aria-pressed",String(!isLive));
    workspaceContent.scrollTop = 0;
    void open();
  }
  $("#sl-tab").onclick = () => switchMode(true);
  $("#sd-tab").onclick = () => switchMode(false);
  return open;
})();
