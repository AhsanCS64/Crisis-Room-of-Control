"use strict";
const openSovereign = (() => {
  const body = $("#sd-body"), status = $("#sd-status");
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
  let map, selected = -1, proposal, inputs;
  let running = false, single = false, frame, previousTime, progress = 0;
  let manual = null;

  function focus(index) {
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
    for (const field of setup.elements) field.disabled = busy;
    for (const field of body.querySelectorAll("input,button")) field.disabled = busy || running || progress>0;
    play.replaceChildren(icon(running?"pause":"play"),running?"Pause":finished?"Replay":progress?"Resume":"Play PPO");
    $("#sd-state").textContent = finished?"Complete":running?"Running":busy?"Loading":progress?"Paused":"Ready";
    $("#sd-state").classList.toggle("live",running);
    $("#sd-export").hidden = !finished;
    if (scenario && !scenario.turn) {
      $("#sd-event").textContent = running || progress ? "The map shows simulated loads and responses for each sector." :
        "Select a sector to zoom in. Play PPO to run all ten rounds.";
    }
    $("#sd-orders").hidden = !scenario || finished;
  }
  function paint() {
    if (!scenario) return;
    $("#sd-elapsed").style.width = (complete()?100:progress*100)+"%";
    const phase = complete()?"Scenario complete":progress===0?"Awaiting wave":
      progress<0.16?"Incoming wave":progress<0.63?"Responding":progress<0.88?"Checking overflow":"Resolving round";
    if ($("#sd-phase").textContent !== phase) $("#sd-phase").textContent = phase;
    map.render(scenario,manual || proposal?.orders,progress);
  }
  function showSectors() {
    const orders = manual || proposal?.orders;
    $("#sd-policy").textContent = complete()?"Final totals":manual?"Operator":orders?"Joint PPO":"";
    const cards = scenario.sectors.map((sector,index) => {
      const card = button("",()=>focus(selected===index?-1:index),"sd-zone");
      card.setAttribute("aria-pressed",String(selected===index));
      const name = el("span","sd-name");
      name.append(el("strong","",sector.name),el("span","",sector.disruption+" disruption"));
      card.append(name);
      if (!complete()) {
        const load = el("span","sd-load");
        load.append(el("span","","Air "+sector.air),el("span","","Ground "+sector.ground));
        card.append(load);
        const units = orders ? orders.map(row=>row[index]) : ["–","–","–"];
        card.append(el("span","sd-units",units[1]+" fighters · "+units[0]+" interceptors · "+units[2]+" support"));
      }
      return card;
    });
    $("#sd-sectors").replaceChildren(...cards);
  }
  function showOrders() {
    const limits = [Math.min(4,scenario.inventory),scenario.fighters,scenario.ground];
    const choices = el("div","sd-grid");
    inputs = labels.map(()=>[]);
    scenario.sectors.forEach((sector,j) => {
      const group = el("section");
      group.append(el("h3","",sector.name));
      labels.forEach((name,i) => {
        const label = el("label","",name);
        const input = el("input");
        Object.assign(input,{type:"number", min:0, max:limits[i], step:1, value:0, required:true});
        input.setAttribute("aria-label",sector.name+" "+name);
        inputs[i][j] = input;
        label.append(input);
        group.append(label);
      });
      choices.append(group);
    });
    const actions = el("div","sd-controls");
    actions.append(button("Preview PPO allocation",()=>loadProposal(true)),
      button("Apply allocations",()=>{
        if (!inputs.flat().every(input=>input.reportValidity())) return;
        const orders = inputs.map(row=>row.map(input=>input.valueAsNumber));
        const exceeded = orders.findIndex((row,i)=>total(row)>limits[i]);
        if (exceeded>=0) {
          status.textContent = labels[exceeded]+" exceeds the limit of "+limits[exceeded]+".";
          return;
        }
        manual = orders;
        begin(true);
      },"primary"));
    body.replaceChildren(el("p","sd-muted","Total limits this round · "+limits[0]+" interceptors, "+
      limits[1]+" fighters and "+limits[2]+" ground support. Readiness refreshes each round."),
      choices,actions,el("p","sd-muted"));
  }
  function render() {
    const {turn,rounds,inventory,sectors,history} = scenario;
    $("#sd-round").textContent = "Round "+Math.min(turn+1,rounds)+" / "+rounds;
    const metrics = [["Stock",inventory],["Air impact",complete()?"—":scenario.impact+"×"],
      ["Disruption",total(sectors.map(s=>s.disruption))]];
    $("#sd-metrics").replaceChildren(...metrics.map(([name,value])=>{
      const cell = el("div");
      cell.append(el("span","",name),el("strong","",value));
      return cell;
    }));
    showSectors();
    if (!complete()) showOrders();
    const last = history.at(-1);
    if (last) $("#sd-event").textContent = "Round "+last.turn+" · "+total(last.orders[0])+
      " interceptors used · +"+total(last.disruption)+" disruption";
    const report = $("#sd-history");
    report.replaceChildren();
    if (last) {
      const log = el("section","panel sd-history");
      log.append(el("h2","","Round log"),resultTable(["Round","Allocation","Interceptors","Air overflow","Ground overflow","Disruption"],
        [...history].reverse().map(row=>[row.turn,row.source==="auto"?"Joint PPO":"Operator",
          total(row.orders[0]),total(row.airOverflow),total(row.groundOverflow),total(row.disruption)])));
      report.append(log);
    }
    paint();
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
  async function loadProposal(fill=false) {
    if (busy || complete()) return;
    status.textContent = "";
    busy = true;
    controls();
    try {
      proposal ||= await request("recommend",{turn:scenario.turn});
      if (fill) {
        proposal.orders.forEach((row,i)=>row.forEach((value,j)=>{ inputs[i][j].value=value; }));
        body.lastChild.textContent = "PPO checkpoint "+proposal.checkpointStep.toLocaleString()+" of "+
          proposal.steps.toLocaleString()+" simulated steps on "+proposal.gpu+".";
      }
      showSectors();
      paint();
    } catch(error) { fail(error); }
    finally { busy=false; controls(); }
  }
  async function resolveRound() {
    busy = true;
    controls();
    try {
      scenario = await request(manual?"advance":"auto",{turn:scenario.turn,orders:manual});
      progress = 0;
      proposal = manual = null;
      if (single || complete()) pause();
      render();
    } catch(error) {
      progress = 0;
      manual = null;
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
    if (busy || complete() || page!=="sovereign" || document.hidden) return;
    status.textContent = "";
    running = true;
    single = oneRound;
    previousTime = null;
    if (!manual && !proposal) await loadProposal();
    if (!running) return;
    controls();
    showSectors();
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
      manual = proposal = null;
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
    else void begin(Boolean(manual));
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
