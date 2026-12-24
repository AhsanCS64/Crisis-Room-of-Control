"use strict";
const openSovereign = (() => {
  const body = $("#sd-body"), status = $("#sd-status");
  const setup = $("#sd-setup"), studyForm = $("#sd-study-form");
  const labels = ["Interceptors", "Fighter readiness", "Ground readiness"];
  let scenario, busy = false, studyRunning = false;
  const request = (action, data) => api("/api/sovereign", {action, ...data});
  const matrix = () => Array.from({length:3}, () => [0,0,0]);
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
  function render() {
    const {turn, rounds, inventory, fighters, ground, sectors, history} = scenario;
    const complete = turn === rounds;
    const cards = el("div", "sd-cards");
    for (const [label,value] of [
      ["Rounds completed", turn + " / " + rounds], ["Air impact this round", complete ? "—" : scenario.impact+"×"], ["Interceptor stock", inventory],
      ["Air fighter readiness", fighters], ["Ground readiness", ground],
      ["Total disruption", sectors.reduce((sum,item) => sum + item.disruption, 0)]
    ]) {
      const card = el("div", "panel sd-stat");
      card.append(el("span","",label), el("strong","",value));
      cards.append(card);
    }
    const sectorsPanel = el("div","sd-sectors");
    const inputs = matrix();
    const limits = [Math.min(4,inventory),fighters,ground];
    const setOrders = (orders) => {
      orders.forEach((row,i)=>row.forEach((value,j)=>{inputs[i][j].value = value;}));
    };
    sectors.forEach((sector,j) => {
      const card = el("section","panel sd-sector");
      card.append(el("h2","",sector.name),el("p","",complete ? "Accumulated disruption "+sector.disruption :
        "Incoming air load "+sector.air+" · Ground pressure "+sector.ground),
        el("p","sd-muted",complete?"":"Disruption to date "+sector.disruption));
      if (!complete) {
        labels.forEach((name,i) => {
          const label = el("label","",name);
          const input = el("input");
          Object.assign(input,{type:"number", min:0, max:limits[i], step:1, value:0, required:true});
          inputs[i][j] = input;
          label.append(input);
          card.append(label);
        });
      }
      sectorsPanel.append(card);
    });
    const controls = el("div","sd-controls");
    const modelNote = el("p","sd-muted");
    if (!complete) {
      controls.append(
        button("Apply allocations", () => act("advance", inputs), "primary"),
        button("Preview PPO allocation", async () => {
          await lock(async () => {
            const result = await request("recommend",{turn});
            setOrders(result.orders);
            modelNote.textContent = "PPO proposed all three allocations. The selected checkpoint is from step "+
              result.checkpointStep.toLocaleString()+" of "+result.steps.toLocaleString()+
              " simulated steps using "+result.gpu+". Apply or edit the proposal.";
          });
        }),
        button("Run one round with PPO", () => act("auto"))
      );
    } else {
      controls.append(el("strong","","Scenario complete"),button("Export run",()=>download("sovereign-run.json",scenario)));
    }
    body.replaceChildren(cards, sectorsPanel);
    if (!complete) body.append(el("p","sd-muted","Allocate across sectors. This round you can use up to "+limits[0]+
      " interceptors, "+fighters+" air fighter readiness, and "+ground+" ground readiness. Readiness refreshes each round. The air impact multiplier is visible for the current round. Unresolved air load adds twice that multiplier to disruption per point."));
    body.append(controls,modelNote);
    if (history.length) {
      const report = el("section","panel sd-history");
      report.append(el("h2","","Round log"),resultTable(["Round","Allocation","Interceptors","Air overflow","Ground overflow","Disruption"],
        [...history].reverse().map(row=>[row.turn, row.source==="auto"?"Joint PPO":"Operator",
          total(row.orders[0]),total(row.airOverflow),total(row.groundOverflow),total(row.disruption)])));
      body.append(report);
    }
  }
  const total = values => values.reduce((sum,n)=>sum+n,0);
  async function lock(callback) {
    if (busy) return;
    busy = true;
    status.textContent = "";
    const controls = [...setup.querySelectorAll("button,select,input"),...body.querySelectorAll("button,input")];
    controls.forEach(control => {control.disabled=true;});
    try { await callback(); }
    catch(error) { status.textContent = error.message; }
    finally {
      controls.forEach(control => {control.disabled=false;});
      busy = false;
    }
  }
  async function act(action,inputs) {
    if (inputs && !inputs.flat().every(input=>input.reportValidity())) return;
    const orders = inputs?.map(row=>row.map(input=>input.valueAsNumber));
    await lock(async () => {
      scenario = await request(action,{turn:scenario.turn,orders});
      render();
    });
  }
  const start = () => lock(async () => {
    scenario = await request("start",{seed:+$("#sd-seed").value,tier:$("#sd-tier").value,profile:$("#sd-profile").value});
    render();
  });
  setup.onsubmit = event => { event.preventDefault(); void start(); };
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
  return async () => { if (!scenario) await start(); };
})();
