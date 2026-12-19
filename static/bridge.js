"use strict";
// A single ordered queue lets Streamlit carry concurrent image loads in one
// widget update.
const transport = (() => {
  let waiting = [], flight, ready = false;
  function emit(type, props) {
    parent.postMessage({isStreamlitMessage:true, type:"streamlit:"+type, ...props}, "*");
  }
  function flush() {
    if (!ready || flight || !waiting.length) return;
    const jobs = waiting.splice(0,32);
    flight = {id:crypto.randomUUID(), jobs};
    emit("setComponentValue", {dataType:"json",value:{id:flight.id,items:jobs.map(job=>job.item)}});
  }
  window.addEventListener("message", e => {
    if (e.source !== parent || e.data?.type !== "streamlit:render") return;
    if (!ready) {
      ready = true;
      emit("setFrameHeight", {height:window.innerHeight});
    }
    const reply = e.data.args?.reply;
    if (flight && reply?.id === flight.id) {
      flight.jobs.forEach(({resolve,reject},i) => {
        const result = reply.answers[i];
        if (result.error) reject(new Error(result.error));
        else if (result.file) {
          const bytes = Uint8Array.from(atob(result.file), c=>c.charCodeAt(0));
          resolve(URL.createObjectURL(new Blob([bytes],{type:result.mime})));
        } else resolve(result.value);
      });
      flight = null;
    }
    flush();
  });
  emit("componentReady",{apiVersion:1});
  return (path,data) => new Promise((resolve,reject)=>{
    waiting.push({item:data===undefined ? {path} : {path,data},resolve,reject});
    queueMicrotask(flush);
  });
})();

const images = new Map();
function loadImage(image,path) {
  image.dataset.path=path;
  if (!images.has(path)) images.set(path,transport(path));
  images.get(path).then(url=>{
    if(image.dataset.path===path) image.src=url;
  }).catch(error=>{images.delete(path);message(error.message,true);});
}

function loadPreview(image, path, fallback, lazy=false) {
  image.dataset.path=path;
  image.loading=lazy?"lazy":"eager";
  image.decoding="async";
  if (fallback) image.addEventListener("error",()=>{
    if (image.dataset.path===path) loadImage(image,fallback);
  },{once:true});
  image.src=path;
}

function loadExamplePreview(image,date) {
  loadPreview(image,"media/xbd-"+date+".webp","/api/vision/xbd-example/"+date);
}

function loadFigurePreview(image,file) {
  loadPreview(image,"media/figures/"+file.replace(/\.png$/,".webp"),"/api/figures/"+file,true);
}
document.addEventListener("click",async event=>{
  const a=event.target.closest('a[href^="/api/"]');
  if(!a) return;
  event.preventDefault();
  const path=a.getAttribute("href");
  try {
    const url=await transport(path);
    const file=path.split("?")[0].split("/").pop();
    const link=document.createElement("a");
    link.href=url;
    link.download=/\.(png|csv)$/.test(file) ? file : "crc-"+file+(file==="dispatch"?".csv":".json");
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),60000);
  } catch(error){message(error.message,true);}
});
