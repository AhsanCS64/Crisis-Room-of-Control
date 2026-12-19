"use strict";
// Paint the 2,000+ footprints once, including a margin for panning. Reuse that
// raster during a gesture, then refresh at the final zoom for sharp labels.
const cityRaster=document.createElement("canvas");
let cityCache, refineTimer;
function paintCity(c,map,moving) {
  const {width,height,pixel}=dimensions;
  const {ox,oy,scale}=mapTransform();
  const depth=$("#depth").getAttribute("aria-pressed")==="true";
  const pad=Math.min(360,Math.max(width,height)*.38);
  const resolution=Math.min(pixel,Math.sqrt(5500000/((width+2*pad)*(height+2*pad))));
  clearTimeout(refineTimer);
  const valid=cityCache && cityCache.map===map && cityCache.depth===depth;
  const ratio=valid?scale/cityCache.scale:1;
  const x=valid?ox-cityCache.ox*ratio:0,y=valid?oy-cityCache.oy*ratio:0;
  const w=valid?cityRaster.width*ratio/cityCache.resolution:0;
  const h=valid?cityRaster.height*ratio/cityCache.resolution:0;
  const covered=x<=0 && y<=0 && x+w>=width && y+h>=height;
  if (valid && (moving || (covered && ratio===1 && resolution===cityCache.resolution))) {
    if (!covered) {
      c.fillStyle="#101e34";
      c.fillRect(0,0,width,height);
    }
    c.drawImage(cityRaster,x,y,w,h);
    if (!covered || ratio!==1 || resolution!==cityCache.resolution) {
      refineTimer=setTimeout(()=>{if(page==="city" && current()?.map===map)paintBase();},135);
    }
    return;
  }
  cityRaster.width=Math.ceil((width+2*pad)*resolution);
  cityRaster.height=Math.ceil((height+2*pad)*resolution);
  cityCache={map,depth,scale,ox:ox+pad,oy:oy+pad,resolution};
  const layer=cityRaster.getContext("2d",{alpha:false});
  layer.setTransform(scale*resolution,0,0,scale*resolution,(ox+pad)*resolution,(oy+pad)*resolution);
  cityBase(layer,map,cityCache,cityRaster.width/resolution,cityRaster.height/resolution);
  c.drawImage(cityRaster,-pad,-pad,cityRaster.width/resolution,cityRaster.height/resolution);
}

// Heights and lights are illustrative. Streets use the OSM extract.
function cityBase(c,map,{scale,ox,oy,depth},width,height) {
  let seed=91;
  function random(){seed=(seed*16807)%2147483647;return seed/2147483647;}
  const left=-ox/scale,right=(width-ox)/scale,top=-oy/scale,bottom=(height-oy)/scale;
  const roofs=["#24394d","#294156","#1f374b","#2e465c","#1a3045","#304a5c","#1d3447"];
  const buildings=[];
  for(const [type,path] of map.shapes) {
    if(type!=="building")continue;
    const [x,y]=path[0];
    const h=depth?2+random()**2*12:0;
    buildings.push({x,y,h,path,roof:roofs[Math.floor(random()*roofs.length)]});
  }

  // Context beyond the extract is a subdued, non-interactive city texture.
  c.save();
  c.translate(535,410);c.rotate(-.42);
  c.fillStyle="#101c32";
  c.fillRect(-2200,-1800,4400,3600);
  for(let i=-23;i<=23;i++)for(let j=-20;j<=20;j++){
    const x=i*92,y=j*74;
    const px=535+.913*x+.408*y,py=410-.408*x+.913*y;
    if(px<left-140||px>right+140||py<top-140||py>bottom+140)continue;
    seed=(i+39)*15883+(j+29)*757;
    c.strokeStyle="#283e50";c.lineWidth=2;c.strokeRect(x,y,90,72);
    for(let col=0;col<6;col++)for(let row=0;row<5;row++){
      c.fillStyle=roofs[Math.floor(random()*roofs.length)];
      c.fillRect(x+4+col*14,y+4+row*13,7+random()*6,8+random()*4);
      if(random()>.55){
        c.fillStyle="#658899";c.fillRect(x+4+col*14,y+4+row*13,3,1);
      }
    }
  }
  c.restore();
  const fade=c.createLinearGradient(176,0,1024,0);
  for(const [p,color] of [[0,"#07132166"],[.075,"#101e34ff"],[.92,"#101e34ff"],[1,"#07132166"]])fade.addColorStop(p,color);
  c.fillStyle=fade;c.fillRect(left,top,right-left,bottom-top);
  seed=448;
  for(const [type,path] of map.shapes) {
    if(type==="building") continue;
    c.beginPath();
    for(const ring of type==="water_rings"?path:[path])polyline(c,ring,true);
    if(type==="park") {
      c.fillStyle="#214b40";c.fill();
      c.strokeStyle="#1e554b";c.lineWidth=1;c.stroke();
    }else{
      c.save();
      c.lineWidth=3;c.strokeStyle="#397a91";c.stroke();
      c.fillStyle="#204a61";c.fill("evenodd");
      c.clip("evenodd");
      c.strokeStyle="#29a6bd28";c.lineWidth=7;c.stroke();
      c.fillStyle="#57bace30";
      for(let j=0;j<6500;j++)c.fillRect(random()*1200,random()*900,1+random()*6,.7);
      c.restore();
    }
  }
  visualEdges(c,map,[[0,"#050c16",8],[1,"#162e43",7],[2,"#29475b",10],[3,"#4a6274",12]]);
  buildings.sort((a,b)=>a.y-b.y);
  seed=93;
  for(const {path,x,y,h,roof} of buildings) {
    const shine=random();
    if(x<left-75||x>right+75||y<top-75||y>bottom+75)continue;
    c.save();
    c.beginPath();polyline(c,path,true);
    c.fillStyle="#030811";c.fill();
    if(depth) {
      for(let k=1;k<path.length;k++) {
        const [a,b]=path[k-1],[d,e]=path[k];
        c.beginPath();c.moveTo(a,b);c.lineTo(d,e);c.lineTo(d-h*.26,e-h);c.lineTo(a-h*.26,b-h);c.closePath();
        c.fillStyle=Math.abs(d-a)>Math.abs(e-b)?"#142738":"#0a1524";c.fill();
        if(h>4 && shine>.28) {
          c.fillStyle=shine>.87?"#e2bd8666":"#91adbb55";
          const n=Math.hypot(d-a,e-b)/3;
          for(let w=1;w<n;w++)for(let v=2;v<h-1;v+=3) {
            if((v+2*w+Math.round(shine*50))%5<2)c.fillRect(a+(d-a)*w/n-.26*v,b+(e-b)*w/n-v,1.4,.95);
          }
        }
      }
      c.translate(-h*.26,-h);
    }
    c.beginPath();polyline(c,path,true);c.fillStyle=roof;c.fill();
    c.strokeStyle=depth?"#4b687f":"#375166";c.lineWidth=.62;c.stroke();
    c.clip();c.fillStyle="#0c18274d";c.fillRect(x-6,y-6,13,11);
    c.restore();
  }
  visualEdges(c,map,[[0,"#1b3043",3.8],[0,"#456184",1],[1,"#294259",4.4],[1,"#7392ad",1.15],[2,"#597184",6.4],[2,"#1a3041",4.7],[2,"#cebf9c",1.1],[3,"#708da2",7.7],[3,"#21364a",6.2],[3,"#f9dfac",1.45]]);
  seed=77;
  for(const [a,b,kind] of map.edges){
    const p=map.points[a],q=map.points[b];
    const count=distance(p,q)/(kind>1?5:11);
    for(let i=0;i<count;i++){
      const t=random(),x=p[0]+(q[0]-p[0])*t,y=p[1]+(q[1]-p[1])*t;
      c.fillStyle=kind>1?"#decdaf99":"#cadaeb73";
      c.fillRect(x,y,kind>1?2:1.3,1.25);
    }
  }
  const landmarks=[
    ["DHANMONDI",535,238],["KALABAGAN",941,340],["JIGATOLA",478,704],
    ["Dhanmondi Lake",605,415]
  ];
  c.textAlign="center";
  for(const [text,x,y] of landmarks) {
    c.save();c.translate(x,y);
    const lake=text.includes("Lake");
    if(lake)c.rotate(-.65);
    c.font=lake?'italic 14px Inter':'600 13px Inter';
    c.letterSpacing=lake?"0.5px":"3px";
    c.lineWidth=4;c.strokeStyle="#071120ad";c.strokeText(text,0,0);
    c.fillStyle=lake?"#81d9f6":"#bdd1e1";c.fillText(text,0,0);c.restore();
  }
  if(view.zoom>1.45)for(const [text,[x,y],kind] of map.labels){
    if(kind!=="street")continue;
    c.font="500 8px Inter";c.lineWidth=2;c.strokeStyle="#0b1827";c.strokeText(text,x,y);
    c.fillStyle="#abc1d5";c.fillText(text,x,y);
  }
}

const symbols=new Map();
function symbol(name,color,size) {
  // Vector glyphs stay sharp on a Retina canvas.
  const key=name+color;
  if(!symbols.has(key)){
    const img=new Image(),s=icon(name);
    s.setAttribute("width","72");s.setAttribute("height","72");
    s.setAttribute("stroke",color);s.setAttribute("stroke-width","2.35");
    if(["cross","flame","shield"].includes(name))s.setAttribute("fill",color);
    img.onload=()=>scheduleDraw();
    img.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(new XMLSerializer().serializeToString(s));
    symbols.set(key,img);
  }
  const img=symbols.get(key);
  if(img.complete && img.naturalWidth)ctx.drawImage(img,-size/2,-size/2,size,size);
}

const hazardFill={flood:"#17638a",landslide:"#945815",quake:"#b4373f"};
function beacon(point,kind,chosen,id) {
  const [x,y]=screenPoint(point),color=palette[kind]||"#ffcb70";
  const r=(page==="city"?(dimensions.width<550?14:17):(view.zoom>1.38?12:10))+(chosen?3:0);
  ctx.save();ctx.translate(x,y);
  if(chosen) {
    ctx.fillStyle=color+"33";
    ctx.beginPath();ctx.arc(0,0,r+9,0,Math.PI*2);ctx.fill();
  }
  if(page==="city"||chosen){
    ctx.strokeStyle=color+"88";ctx.lineWidth=1;
    ctx.beginPath();ctx.arc(0,0,r+6,0,Math.PI*2);ctx.stroke();
    const t=playing&&!reduceMotion.matches?(performance.now()/2400+id*.27)%1:.55;
    ctx.globalAlpha=.3*(1-t);ctx.strokeStyle=color;
    ctx.beginPath();ctx.arc(0,0,r+7+t*22,0,Math.PI*2);ctx.stroke();ctx.globalAlpha=1;
  }
  ctx.beginPath();ctx.arc(0,0,r,0,Math.PI*2);
  ctx.fillStyle=page==="national" ? hazardFill[kind]||color : color;ctx.fill();
  ctx.strokeStyle=chosen?"#fff":page==="national"?color:"#ffffffc9";ctx.lineWidth=chosen?3:1.5;ctx.stroke();
  symbol(glyph[kind]||"target","#ffffff",r*1.13);
  ctx.restore();
}
// Animate only while responders travel. Hit testing follows the drawn marker,
// while edits and exports use the actual tick.
const reduceMotion=matchMedia("(prefers-reduced-motion: reduce)");
const motion=new Map();
let animationFrame=0;
function stopUnitAnimation(){
  cancelAnimationFrame(animationFrame);
  animationFrame=0;
  motion.clear();
}
function unitPosition(unit){
  return motion.get(unit.id)?.position ?? unit.xy;
}
function animateUnits(before,run){
  stopUnitAnimation();
  if (reduceMotion.matches || document.hidden) return;
  const old=new Map(before.units.map(u=>[u.id,u]));
  for (const unit of run.state.units) {
    const from=old.get(unit.id);
    if (!from || !distance(from.xy,unit.xy)) continue;
    const last=from.route.indexOf(unit.node);
    const path=[from.xy,...from.route.slice(0,last+1).map(id=>run.map.points[id]),unit.xy];
    const lengths=path.slice(1).map((point,i)=>distance(point,path[i]));
    motion.set(unit.id,{path,lengths,total:lengths.reduce((a,b)=>a+b,0),position:from.xy});
  }
  if (!motion.size) return;
  const start=performance.now(), duration=900/speed;
  let lastPaint=start;
  function frame(now){
    const t=Math.min(1,Math.max(0,(now-start)/duration));
    if (t===1 || !playing || document.hidden || reduceMotion.matches) {
      stopUnitAnimation();
    } else {
      animationFrame=requestAnimationFrame(frame);
      // Cap map painting on high-refresh displays and leave time for input.
      if (now-lastPaint<30) return;
      lastPaint=now;
      for(const move of motion.values()) {
        let d=t*move.total, k=0;
        while(k<move.lengths.length-1 && d>=move.lengths[k])d-=move.lengths[k++];
        const f=d/(move.lengths[k]||1);
        move.position=move.path[k].map((v,i)=>v+(move.path[k+1][i]-v)*f);
      }
    }
    if(!pointer && usingMap() && !scheduledDraw)draw();
  }
  animationFrame=requestAnimationFrame(frame);
}
const unitHits=[];
function unitMarker(unit,chosen,occupied) {
  const origin=screenPoint(unitPosition(unit));
  const moving=pointer?.moved && pointer.unit===unit.id;
  let [x,y]=moving?(pointer.node?screenPoint(current().map.points[pointer.node]):pointer.last):origin;
  const color=palette[unit.kind],small=page==="national"&&!chosen;
  const w=small?24:unit.id.length>3?66:55;
  if(!moving){
    // Keep each responder reachable even when several share a district or call.
    for(let n=0;n<90 && occupied.some(m=>Math.abs(m.x-x)<(m.w+w)/2+3 && Math.abs(m.y-y)<m.h+13);n++){
      const angle=n*2.4, r=29+Math.floor(n/6)*14;
      x=origin[0]+r*Math.cos(angle);y=origin[1]+r*Math.sin(angle);
    }
  }
  if(distance(origin,[x,y])>4)line(ctx,[origin,[x,y]],color+"aa",1.3);
  const box={x,y,w,h:12,id:unit.id,status:unit.status};
  occupied.push(box);unitHits.unshift(box);
  ctx.save();ctx.translate(x,y);
  ctx.beginPath();ctx.roundRect(-w/2,-12,w,24,6);
  ctx.strokeStyle=chosen?"#fff":color;ctx.lineWidth=chosen?2:1;ctx.fillStyle="#09152cfa";
  ctx.fill();ctx.stroke();
  if(!small) {
    ctx.font="600 12px Inter,sans-serif";ctx.textBaseline="middle";ctx.fillStyle="#e4eefb";
    ctx.fillText(unit.id,-w/2+25,.5);ctx.translate(-w/2+12,0);
  }
  symbol(unit.mode==="air"?"helicopter":unit.mode==="water"?"ship":vehicles[unit.kind],color,16);
  ctx.restore();
}

function drawOverlays(map,state) {
  if($("#heat").getAttribute("aria-pressed")==="true"){
    for(const call of state.incidents.filter(i=>i.resolved===null)){
      const [x,y]=screenPoint(map.points[call.node]),r=25+call.severity*7;
      const brush=ctx.createRadialGradient(x,y,0,x,y,r);
      brush.addColorStop(0,"#ff3422bb");brush.addColorStop(.65,"#ff8d2144");brush.addColorStop(1,"#ffac2100");
      ctx.fillStyle=brush;ctx.fillRect(x-r,y-r,2*r,2*r);
    }
  }
  if($("#centers").getAttribute("aria-pressed")==="true"){
    for(const node of new Set(state.units.map(u=>u.home))) {
      const [x,y]=screenPoint(map.points[node]);
      ctx.save();ctx.translate(x,y);ctx.fillStyle="#102c3d";ctx.strokeStyle="#91cce2";
      ctx.fillRect(-6,-6,12,12);ctx.strokeRect(-6,-6,12,12);
      symbol("building","#bdeaff",10);ctx.restore();
    }
  }
  if(previewRoute && selected?.incident) {
    line(ctx,previewRoute.map(id=>screenPoint(map.points[id])),"#60f7ff",3);
  }
  unitHits.length=0;
  for(const i of state.incidents)if(i.resolved===null){
    const moving=pointer?.moved && pointer.incident===i.id;
    if(!moving){beacon(map.points[i.node],i.kind,selected?.incident===i.id,i.id);continue;}
    const start=screenPoint(map.points[i.node]);
    const dest=pointer.node?screenPoint(map.points[pointer.node]):pointer.last;
    ctx.save();
    ctx.setLineDash([5,5]);line(ctx,[start,dest],pointer.node?"#9deffe":"#ff9494",2);
    ctx.setLineDash([]);ctx.strokeStyle="#fff";ctx.lineWidth=1.5;
    ctx.beginPath();ctx.arc(...start,6,0,Math.PI*2);ctx.stroke();
    ctx.restore();
    const {ox,oy,scale}=mapTransform();
    beacon([(dest[0]-ox)/scale,(dest[1]-oy)/scale],i.kind,true,i.id);
  }
  if(page==="city" && locatedCandidate)beacon(map.points[locatedCandidate.node],"person",true,0);
  const occupied=state.incidents.filter(i=>i.resolved===null).map(i=>{
    const [x,y]=screenPoint(map.points[i.node]);return {x,y,w:34,h:17};
  });
  for(const unit of state.units)if(unit.status!=="offline" && pointer?.unit!==unit.id)
    unitMarker(unit,selected?.unit===unit.id,occupied);
  const moving=state.units.find(u=>u.id===pointer?.unit);
  if(moving)unitMarker(moving,true,occupied);
}
