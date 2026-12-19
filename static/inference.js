"use strict";

// History is local to this tab. The simulator sends the exact observations used
// at each sequential decision, before a subsequent vehicle can claim the slot.
const catalog = {
  city: {name:"City dispatch", short:"City", type:"MaskablePPO", icon:"city", color:"var(--accent)"},
  national: {name:"National response", short:"National", type:"MaskablePPO", icon:"globe", color:"var(--mint)"},
  damage: {name:"Damage assessment", short:"Damage", type:"DINOv2 tile classifier", icon:"building", color:"var(--gold)"},
  compact: {name:"Person search", short:"Search", type:"Compact dual encoder", icon:"scan-face", color:"var(--purple)"},
  clip: {name:"CLIP search", short:"CLIP", type:"Fine-tuned ViT-B/32", icon:"scan-eye", color:"var(--red)"}
};
const modelLog=[], lastBatch={}, trial={seed:44,scenarioSeed:44,city:"normal",national:"flood",
  description:"Green jacket, white trousers and green shoes"};
let replayTimer, replayId=0, replaying=false;
let activeModel="city", chosenTrace=null, trialBusy=false, tourIndex=-1;
const demoSteps=[
  ["city","How does a dispatcher choose?","Compare the legal actions for E-1. The highest masked probability wins. Select another unit to see how earlier assignments change its choices."],
  ["national","What if the model waits?","Inspect the hold action for the flood response. PPO can leave calls waiting. On the national map, PPO + Priority lets a heuristic assign idle teams after the model."],
  ["damage","How does the network detect damage?","Load the Santa Rosa wildfire example in Vision lab or choose your own aligned image pair. The model flags a tile when its damage score meets the validation threshold."],
  ["compact","How does a description find a person?","The encoders map clothing words and three views of each candidate into one space. The closest direction wins. Similarity measures a match, not the probability of identity."],
  ["clip","How does CLIP compare?","Optional large model. Press Run inference to compare the same query with the fine-tuned CLIP projections. First use may need a download and extra memory."]
];
function isPolicy(id){return id==="city"||id==="national";}
function isSearch(id){return id==="compact"||id==="clip";}
function ms(value){return value<1?value.toFixed(3)+" ms":value<1000?value.toFixed(2)+" ms":(value/1000).toFixed(2)+" s";}
function pct(value){
  if(value>0&&value<.0001)return "<0.01%";
  if(value<1&&value>.9999)return ">99.99%";
  return (value*100).toFixed(2)+"%";
}
function actionButton(label,handler,cls=""){
  const button=el("button",cls,label);button.onclick=handler;return button;
}
function recordPredictions(rows,source){
  if(!rows.length)return;
  const batch=rows.map(row=>({...row,source,time:new Date().toISOString()}));
  lastBatch[rows[0].model]=batch;
  modelLog.unshift(...batch);
  modelLog.splice(80);
  if(page==="inference" && source!=="Demo" && !trialBusy && tourIndex<0)selectTrace(batch[0]);
  return batch[0];
}
function stopReplay(){
  replayId++;
  clearTimeout(replayTimer);
  replaying=false;
}
async function playDecisions(){
  if(replaying){stopReplay();paintLab();return;}
  if(!Number.isInteger(trial.scenarioSeed)||trial.scenarioSeed<0||trial.scenarioSeed>999999){
    labMessage("Use a scenario seed between 0 and 999999.");return;
  }
  tourIndex=-1;
  const id=++replayId, mode=activeModel;
  const config={mode,seed:trial.seed,condition:trial[mode],scenarioSeed:trial.scenarioSeed};
  replaying=true;
  paintLab();
  async function next(restart){
    try{
      const rows=await api("/api/replay",{...config,restart});
      if(id!==replayId)return;
      if(!rows.length){
        stopReplay();paintLab();labMessage("Simulation complete. Select a decision below to inspect it.");return;
      }
      chosenTrace=recordPredictions(rows,"Replay");
      paintLab();
      replayTimer=setTimeout(()=>next(false),1750);
    }catch(error){
      if(id===replayId){stopReplay();paintLab();labMessage(error.message);}
    }
  }
  await next(true);
}
$("#replay").onclick=playDecisions;
function openInference(){
  if(trialBusy){paintLab(true);return;}
  if(modelLog[0] && tourIndex<0)selectTrace(modelLog[0]);
  else selectModel(activeModel);
}
function selectTrace(row){
  activeModel=row.model;chosenTrace=row;
  if(isPolicy(row.model)) {
    trial.seed=row.seed;trial.scenarioSeed=row.scenarioSeed;trial[row.model]=row.scenario;
  }else if(isSearch(row.model))trial.description=row.query;
  paintLab();
}
function selectModel(id,force=false){
  if(trialBusy)return;
  activeModel=id;
  const row=lastBatch[id]?.[0];
  if(row&&!force){selectTrace(row);return;}
  chosenTrace=null;
  paintLab();
  if(id!=="clip")void predict();
}
function renderModels(){
  $("#models").replaceChildren(...Object.entries(catalog).map(([id,meta])=>{
    const b=actionButton("",()=>{tourIndex=-1;selectModel(id);});
    b.dataset.short=meta.short;b.setAttribute("aria-label",meta.name+" · "+meta.type);
    b.setAttribute("aria-pressed",String(id===activeModel));b.disabled=trialBusy;
    b.style.setProperty("--model",meta.color);
    const box=el("span"),mark=el("i");
    mark.append(icon(meta.icon));
    box.append(el("b","",meta.name),el("small","",meta.type));
    b.append(mark,box);
    return b;
  }));
}
function field(name,control){
  const label=el("label","",name);label.append(control);return label;
}
function selection(items,value,change){
  const sel=el("select");options(sel,items,value);
  sel.onchange=()=>{change(sel.value);void predict();};
  return sel;
}
function experiment(){
  const box=$("#experiment");box.replaceChildren();
  const title=el("span","experiment-title",isPolicy(activeModel)?"Test scenario":"Test input");
  title.prepend(icon("sliders-horizontal"));box.append(title);
  if(isPolicy(activeModel)){
    const mode=activeModel;
    const seed=el("input");seed.type="number";seed.min=0;seed.max=999999;seed.value=trial.scenarioSeed;
    seed.oninput=()=>trial.scenarioSeed=seed.valueAsNumber;
    seed.onkeydown=e=>{if(e.key==="Enter")void predict();};
    box.append(field("Scenario",selection(scenarios[mode],trial[mode],v=>trial[mode]=v)),
      field("Scenario seed",seed),field("Actor seed",selection({44:"44",45:"45",46:"46"},trial.seed,v=>trial.seed=Number(v))));
    const rows=lastBatch[mode];
    if(chosenTrace && rows?.includes(chosenTrace)){
      const unit=el("select");
      options(unit,Object.fromEntries(rows.map((r,i)=>[i,r.unit+" · "+r.kind])),rows.indexOf(chosenTrace));
      unit.onchange=()=>selectTrace(rows[Number(unit.value)]);
      box.append(field("Unit",unit));
    }
  }else if(activeModel==="damage"){
    box.append(el("p","muted","Use the Santa Rosa example or choose your own before-and-after images in Vision lab."));
  }else{
    const input=el("input");input.type="text";input.value=trial.description;input.maxLength=250;
    input.oninput=()=>trial.description=input.value;
    input.onkeydown=e=>{if(e.key==="Enter")void predict();};
    const label=field("Description",input);label.className="lab-query";box.append(label);
  }
  for(const input of box.querySelectorAll("select,input"))input.disabled=trialBusy;
}
function labMessage(text){
  const node=$("#lab-notice");node.hidden=!text;node.textContent=text;
}
async function predict(){
  if(trialBusy)return;
  const mode=activeModel;
  if(mode==="damage"){
    await openDamageUploads();
    return;
  }
  if(isPolicy(mode)&&(!Number.isInteger(trial.scenarioSeed)||trial.scenarioSeed<0||trial.scenarioSeed>999999)){
    labMessage("Use a scenario seed between 0 and 999999.");return;
  }
  trialBusy=true;chosenTrace=null;paintLab();
  labMessage(mode==="clip"?"Loading CLIP and encoding the gallery. A first run can take more than a minute.":"Running "+catalog[mode].type+" on CPU…");
  try{
    let rows;
    if(isPolicy(mode)){
      rows=await api("/api/inference",{mode,seed:trial.seed,condition:trial[mode],scenarioSeed:trial.scenarioSeed});
    }else{
      const {trace}=await api("/api/vision/find",{engine:mode,description:trial.description});
      rows=[trace];
    }
    if(!rows.length)throw new Error("No eligible unit at the opening tick. Choose another scenario.");
    chosenTrace=recordPredictions(rows,"Demo");
    labMessage("");
  }catch(error){labMessage(mode==="clip"?"CLIP could not load or run. Check the model download and host memory, or select Person search.":error.message);}
  finally{trialBusy=false;paintLab(true);}
}
function tourStep(i){
  if(trialBusy)return;
  if(i>=demoSteps.length||i<0){tourIndex=-1;paintLab();return;}
  tourIndex=i;
  Object.assign(trial,{seed:44,scenarioSeed:44,city:"normal",national:"flood",description:"Green jacket, white trousers and green shoes"});
  selectModel(demoSteps[i][0],true);
}
function guideLab(){
  const box=$("#lesson");box.hidden=tourIndex<0;
  $("#tour").replaceChildren(icon("circle-play"),tourIndex<0?"Guided demo":"End demo");
  if(tourIndex<0)return;
  const [,title,text]=demoSteps[tourIndex];
  const detail=el("div");detail.append(el("strong","",title),el("p","",text));
  const next=actionButton(tourIndex===demoSteps.length-1?"Finish":"Next model",()=>tourStep(tourIndex+1));
  next.append(icon("arrow-right"));next.disabled=trialBusy;
  box.replaceChildren(el("b","",String(tourIndex+1).padStart(2,"0")+" / 05"),detail,next);
}

function architecture(row){
  const ppo=isPolicy(activeModel),damage=activeModel==="damage",clip=activeModel==="clip";
  const count=activeModel==="city"?12:16;
  if(ppo)return [["Observation",count*7+10+" inputs",row?.inputs],["Dense 1","64 · tanh",row?.hidden[0]],["Dense 2","64 · tanh",row?.hidden[1]],["Action head",count+1+" logits",row?.options.map(x=>x.logit)],["Masked softmax",row?row.options.length+" legal":"Legal actions",row?.options.map(x=>x.probability)]];
  if(damage)return [["Image pair","4 crops each"],["Shared encoder","DINOv2-S"],["Change features","20 × 20 cells"],["Spatial head","Local + global"],["Tile decision","Damage score"]];
  return clip?[["Image + text","224 px · 77 IDs"],["Transformers","ViT-B/32 · text"],["Projections","512 each"],["Normalize","L2 norm"],["Cosine","Ranked gallery"]]:
    [["Image + text","64 px · 9 IDs"],["Two encoders","CNN · MLP"],["Projection","96 each"],["Normalize","L2 norm"],["Cosine","Ranked gallery"]];
}
function diagram(row){
  const stages=architecture(row);
  const box=$("#network");
  const svgNS="http://www.w3.org/2000/svg";
  function make(tag,attrs,parent){
    const item=document.createElementNS(svgNS,tag);
    for(const [key,value] of Object.entries(attrs))item.setAttribute(key,value);
    if(parent)parent.append(item);
    return item;
  }
  const svg=make("svg",{viewBox:"0 0 740 218",role:"img","aria-label":stages.map(s=>s.slice(0,2).join(" ")).join(", then ")});
  const wires=make("g",{},svg),neurons=make("g",{},svg);
  const xyz=stages.map(([label,detail,values],i)=>{
    const x=72+i*149;
    const count=Math.min(8,values?.length||[6,8,8,6,4][i]);
    const nodes=[];
    for(let j=0;j<count;j++){
      const y=85+(j-(count-1)/2)*(count===8?18:22);
      const group=values?.filter((v,k)=>k%count===j);
      const value=group?group.reduce((a,b)=>a+Math.abs(b),0)/group.length:.38;
      const peak=!!row && i===4 && !isSearch(row.model) && j===row.selected%count;
      const strength=Math.min(1,value);
      const color=peak?"#fcfcea":i===0?"#8bc9ff":i===4?"#ffd183":"var(--model)";
      const dot=make("g",{},neurons);
      make("title",{},dot).textContent=label+(group?" · mean absolute value "+value.toFixed(5):" · schematic");
      make("circle",{cx:x,cy:y,r:peak?15:10,fill:color,opacity:peak?.24:.045+.08*strength},dot);
      make("circle",{cx:x,cy:y,r:peak?7:4.3,fill:"#101e3b",stroke:color,"stroke-width":1.2,opacity:.6+.4*strength},dot);
      make("circle",{cx:x,cy:y,r:peak?4.8:2.8,fill:color,opacity:peak?1:.18+.82*strength},dot);
      nodes.push({x,y,strength});
    }
    for(const [y,text,color] of [[182,label,"#ecf4ff"],[202,detail,"#b4c6de"]]){
      make("text",{x,y,fill:color,"text-anchor":"middle","font-size":y===182?14:12,"font-family":y===182?"Inter":"Mono","font-weight":y===182?600:400},svg).textContent=text;
    }
    return nodes;
  });
  for(let i=1;i<xyz.length;i++){
    xyz[i-1].forEach((a,j)=>xyz[i].forEach((b,k)=>{
      // In the vision networks, the two branches remain separate until fusion.
      if(!isPolicy(activeModel) && i<(activeModel==="damage"?2:4) && (a.y<85)!==(b.y<85))return;
      const path="M"+a.x+" "+a.y+" C"+(a.x+64)+" "+a.y+" "+(b.x-64)+" "+b.y+" "+b.x+" "+b.y;
      const attrs={d:path,fill:"none",stroke:"var(--model)","stroke-width":.95,opacity:.07+.22*(a.strength+b.strength)/2};
      make("path",attrs,wires);
      if(row && (j*3+k+2*i)%7===0){
        const pulse=make("path",{...attrs,opacity:.68,class:"impulse","stroke-dasharray":"11 210"},wires);
        pulse.style.animationDelay=(-(j+k)*.27+i*.3)+"s";
      }
    }));
  }
  const note=isPolicy(activeModel)?"Each dot groups values by layer. Brighter dots indicate larger absolute values.":
    activeModel==="damage"?"The shared encoder compares corresponding regions across the two images. The spatial head combines local evidence into a tile score.":
    "Schematic · Image and text representations meet in a shared embedding space.";
  box.replaceChildren(svg,el("p","muted",row?note:"Architecture preview · Run inference to see measured values."));
  // At phone widths the scaled SVG labels are too small to read.
  const labels=el("ol","network-stages");
  labels.setAttribute("aria-hidden","true");
  for (const [stage,description] of stages) {
    const item=el("li");
    item.append(el("b","",stage),el("span","",description));
    labels.append(item);
  }
  svg.after(labels);
  const meta=$("#net-meta");meta.replaceChildren();
  const file=row?.file||({city:"ppo-city-"+trial.seed+".npz",national:"ppo-national-"+trial.seed+".npz",compact:"crisisfind.pt",damage:"storm-classifier.pt",clip:"clip-projections.pt"})[activeModel];
  for(const [key,value] of [["Checkpoint",file],["Parameters",row?whole.format(row.parameters):"—"],["Runtime",isPolicy(activeModel)?"NumPy · CPU":"PyTorch · CPU"]]){
    const stat=el("div");stat.append(el("small","",key),el("b","",value));meta.append(stat);
  }
}

function predictions(row){
  const box=$("#outputs");
  box.replaceChildren();
  $("#elapsed-ms").textContent=row?(row.cached_example?"Cached example":"Latency · "+ms(row.latency)):"";
  if(!row){
    const prompt=activeModel==="damage"?"Run the xBD example or upload your own image pair in Vision lab.":"Run inference to load this model.";
    box.append(el("p","empty",trialBusy?"Computing prediction…":prompt));
    return;
  }
  if(row.model==="damage"){
    box.append(el("h3","",row.decision),resultTable(["Damage score","Decision threshold"],[[pct(row.score),pct(row.threshold)]]));
    if(row.segmentation)box.append(el("p","muted","The segmentation model marked "+pct(row.segmentation.fraction)+
      " of image pixels as damaged-building area. View the overlay in Vision lab."));
    return;
  }
  const search=isSearch(row.model), winner=row.options[row.selected];
  const score=option=>search?option.similarity.toFixed(4):pct(option.probability);
  const header=el("div","winning");
  const badge=el("i");badge.append(icon(search?"scan-face":isPolicy(row.model)?"route":"building"));
  if(search){
    const img=el("img");img.alt=winner.description;loadImage(img,winner.image);badge.replaceChildren(img);
  }
  const title=el("div");
  title.append(el("small","",search?"Top match":isPolicy(row.model)?"Actor decision":"Predicted class"),el("strong","",row.decision));
  header.append(badge,title,el("b","",score(winner)));
  box.append(header);
  const sub=el("div","outputs-label",search?"Cosine similarity":isPolicy(row.model)?"Action probabilities":"Class probabilities");
  if(row.masked!==undefined)sub.append(el("span","",row.masked+" masked"));
  box.append(sub);
  const bars=el("div","output-bars");
  for(const item of [...row.options].sort((a,b)=>b.probability-a.probability)){
    const line=el("div",item===winner?"winner":"");
    const caption=el("div");caption.append(el("span","",item.label),el("b","",score(item)));
    const bar=el("div","output-bar"),fill=el("i");
    const val=search?item.similarity:item.probability;
    fill.style.width=(Math.abs(val)*(search?50:100))+"%";
    if(search){bar.classList.add("signed");fill.style.left=(val>=0?50:50+val*50)+"%";}
    line.title=item.detail||item.description||item.label;
    bar.append(fill);line.append(caption,bar);bars.append(line);
  }
  box.append(bars);
  const note=search?"−1 to +1 · Zero is centered. Larger values indicate closer matches. These scores are not probabilities.":
    isPolicy(row.model)?row.fallback?"The model held. Priority then sent this unit to #"+row.fallback+".":
    "The policy selects the highest probability among legal actions. Masked actions receive zero.":"";
  box.append(el("p","muted",note));
}
const featureNames=["Valid","Severity","Exposure","Growth","Travel time","Assigned","Age"];
function inspectInput(row){
  const box=$("#inputs");box.replaceChildren();
  $("#inspect").disabled=!row;
  if(!row){box.append(el("p","muted",trialBusy?"Preparing inputs…":"Run inference to inspect the model inputs."));return;}
  if(isPolicy(row.model)){
    const count=(row.inputs.length-10)/7;
    const top=el("div","observation");
    const focus=el("strong","",row.unit+" · "+row.kind+" / "+row.travel);
    top.append(focus,el("span","",row.inputs.length+" values · "+count+" slots × 7 + 10 context"));
    const pick=el("select");
    pick.setAttribute("aria-label","Inspect incident inputs");
    const items={};
    row.options.slice(1).forEach((opt,i)=>items[i]=opt.label);
    options(pick,items,Math.max(0,row.selected-1));top.append(pick);
    const tiles=el("div","feature-tiles");
    function drawFeatures(){
      const start=Number(pick.value)*7;
      tiles.replaceChildren(...featureNames.map((name,i)=>{
        const cell=el("div");
        const v=row.inputs[start+i];
        cell.append(el("small","",name),el("b","",Number(v.toFixed(4))));
        const meter=el("span");meter.style.width=(v*100)+"%";cell.append(meter);
        return cell;
      }));
    }
    pick.onchange=drawFeatures;drawFeatures();
    box.append(top,tiles,el("p","muted","Normalized incident inputs · "+row.masked+" empty slots are padded with zeros. Inspect values for unit flags and scaling."));
  }else if(row.model==="damage"){
    const pair=el("div","input-images");
    if(row.example)for(const date of ["before","after"]){
      const wrap=el("figure"),img=el("img");
      img.alt=date==="before"?"Before":"After";
      loadExamplePreview(img,date);
      wrap.append(img,el("figcaption","",img.alt));pair.append(wrap);
    }
    box.append(el("strong","",(row.example?"Held-out xBD pair":"Uploaded image pair")+" · "+row.dimensions.join(" × ")),
      el("p","muted",`Each image is split into four quadrants, resized to ${row.size} × ${row.size}, and normalized with ImageNet statistics.`));
    if(row.example)box.append(pair);
  }else{
    const clip=row.model==="clip";
    box.append(el("strong","caption-input","“"+row.query+"”"),
      el("p","muted",row.options.length+" candidates · 3 views each · "+(clip?"224 × 224 RGB · 77 token positions":"64 × 64 RGB · 9 token positions")),
      el("p","muted",clip?(row.cached?"Built-in gallery embeddings came from cache. ":"Built-in images encoded in this run. ")+"Only the paired projections are fine-tuned.":"The text encoder binds a preceding color to each garment. The image encoder averages three views."));
  }
}
function renderLog(){
  $("#save-log").disabled=!modelLog.length;
  const box=$("#traces");box.replaceChildren();
  if(!modelLog.length){box.append(el("p","empty","Run a model to record a decision."));return;}
  for(const row of modelLog){
    const item=actionButton("",()=>{tourIndex=-1;selectTrace(row);$("#inference").scrollIntoView({block:"start"});},row===chosenTrace?"current":"");
    item.disabled=trialBusy;
    item.style.setProperty("--tint",catalog[row.model].color);
    const info=el("span");
    info.append(el("b","",row.decision),el("small","",catalog[row.model].short+" · "+row.source+(row.unit?" · T+"+row.tick:"")));
    const stamp=el("span");
    stamp.append(el("b","",ms(row.latency)),el("small","",new Date(row.time).toLocaleTimeString("en-GB")));
    item.append(icon(catalog[row.model].icon),info,stamp,icon("chevron-right"));box.append(item);
  }
}

function inspectValues(){
  const row=chosenTrace,box=$("#tensor-body");box.replaceChildren();
  const heading=t=>box.append(el("h3","",t));
  const note=t=>box.append(el("p","muted",t));
  function values(name,data){
    const details=el("details");
    details.append(el("summary","",name+" · "+data.length+" values"),el("pre","",data.map(x=>Number(x.toFixed(6))).join("  ")));
    box.append(details);
  }
  heading(catalog[row.model].name+" · "+row.file);
  if(isPolicy(row.model)){
    note("Each slot has a presence flag, severity ÷ 10, exposure ÷ "+(row.model==="city"?60:1600)+", growth, ETA ÷ 40, assigned units ÷ 4 and age ÷ 40. Ratios are capped at 1.");
    const inputs=row.options.slice(1).map((item,i)=>[item.label,...row.inputs.slice(i*7,i*7+7).map(v=>Number(v.toFixed(4)))]);
    box.append(resultTable(["Incident",...featureNames],inputs));
    heading("Unit and time context");
    const names=["Fire","Medical","Police","Rescue","Relief","Road","Water","Air","Idle peers ÷ 4","Tick ÷ horizon"];
    box.append(resultTable(names,[row.inputs.slice(-10).map(v=>Number(v.toFixed(4)))]));
    note("The actor uses two 64-unit dense layers with tanh activations. It selects the maximum legal logit. Probabilities use softmax after masking.");
    values("Full observation",row.inputs);
    row.hidden.forEach((data,i)=>values("Hidden layer "+(i+1),data));
  }else if(row.tokens){
    note(row.model==="clip"?"OpenAI CLIP uses a ViT-B/32 image transformer and a text transformer. Fine-tuned projections map both outputs to 512 dimensions.":"Three convolutions produce 24, 40 and 64 channels with group normalization and GELU. The image branch pools to 4 × 3 and projects 768 features to 96. The text branch uses 24-dimensional token embeddings and a 72 → 128 → 96 MLP.");
    values("Token IDs",row.tokens);
    box.append(resultTable(["Candidate","Description","Cosine"],row.options.map(item=>[item.label,item.description,item.similarity.toFixed(6)])));
  }else{
    note("The classifier flags the whole satellite tile when the damage score meets or exceeds the validation-selected threshold.");
    box.append(resultTable(["Damage score","Decision threshold","Decision"],[[row.score.toFixed(6),row.threshold.toFixed(6),row.decision]]));
  }
  if(isPolicy(row.model))box.append(resultTable(["Output","Logit","Probability"],row.options.map(item=>[item.label,item.logit.toFixed(5),item.probability.toPrecision(6)])));
  $("#tensor").showModal();
}

function paintLab(preserveMessage=false){
  if(!preserveMessage)labMessage("");
  const meta=catalog[activeModel],row=chosenTrace;
  $("#inference").style.setProperty("--model",meta.color);
  $("#network").style.setProperty("--network-color",meta.color);
  $("#replay").hidden=!isPolicy(activeModel)||tourIndex>=0;
  $("#replay").disabled=trialBusy;
  $("#replay").replaceChildren(icon(replaying?"pause":"activity"),replaying?"Pause replay":"Play decisions");
  $("#predict").disabled=$("#tour").disabled=trialBusy||replaying;
  $("#predict").replaceChildren(icon(trialBusy?"activity":"play"),trialBusy?"Computing…":activeModel==="damage"?"Open damage assessment":"Run inference");
  $("#net-title").textContent=meta.type+(isPolicy(activeModel)?" · "+meta.short:"");
  $("#net-source").textContent=row?row.source+(row.unit?" · T+"+row.tick+(row.model==="city"?"m":"h"):""):"Preview";
  renderModels();guideLab();experiment();diagram(row);predictions(row);inspectInput(row);renderLog();
  if(replaying){
    for(const field of nodes("#experiment input,#experiment select,#models button,#traces button,#inspect"))field.disabled=true;
    labMessage("Independent replay · Skipping ticks without model decisions. Pause to inspect any unit.");
  }
}
$("#predict").onclick=()=>void predict();
$("#tour").onclick=()=>tourStep(tourIndex<0?0:-1);
$("#inspect").onclick=inspectValues;
$("#save-log").onclick=()=>{
  const file=new Blob([JSON.stringify(modelLog,null,2)],{type:"application/json"});
  const a=el("a");a.href=URL.createObjectURL(file);a.download="crc-inference.json";a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),30000);
};

