"use strict";
// Cache the geographic relief independently of the camera and moving fleet.
const atlases=new WeakMap();
function reliefAtlas(map){
  const corridors=Boolean(map.edges) && $("#corridors").getAttribute("aria-pressed")==="true";
  if(atlases.get(map)?.corridors===corridors)return atlases.get(map);
  const surface=document.createElement("canvas");
  surface.width=1400;surface.height=1620;
  const c=surface.getContext("2d");
  c.setTransform(2,0,0,2,-500,0);
  const districts=new Map();
  for(const [name,rings] of map.shapes){
    const path=districts.get(name)||new Path2D();
    for(const ring of rings){
      path.moveTo(...ring[0]);
      for(const point of ring)path.lineTo(...point);
      path.closePath();
    }
    districts.set(name,path);
  }
  // Seeded, multi-scale patches suggest vegetation. They carry no hazard data.
  const greens=["#427957","#4c8059","#5b8862","#44785e","#38735b","#518360","#528060"];
  for(const [name,path] of districts){
    const [x,y]=map.points[name];
    const wash=c.createLinearGradient(x-35,y-45,x+40,y+48);
    wash.addColorStop(0,greens[Math.round(x+y)%greens.length]);
    wash.addColorStop(1,"#24604d");
    c.fillStyle=wash;
    c.fill(path,"evenodd");
  }
  let seed=362;
  function rng(){seed=seed*16807%2147483647;return seed/2147483647;}
  c.save();
  c.globalCompositeOperation="source-atop";
  const texture=document.createElement("canvas");
  for(const size of [30,100,320,810]){
    texture.width=texture.height=size;
    const brush=texture.getContext("2d");
    const pixels=brush.createImageData(size,size);
    for(let i=0;i<pixels.data.length;i+=4){
      const light=rng()>.54;
      pixels.data[i]=light?204:7;
      pixels.data[i+1]=light?203:61;
      pixels.data[i+2]=light?120:48;
      pixels.data[i+3]=Math.round(rng()*(size===30?43:30));
    }
    brush.putImageData(pixels,0,0);
    c.drawImage(texture,250,0,700,810);
  }
  c.restore();
  c.strokeStyle="#dbe6bc85";c.lineWidth=1.1;
  for(const path of districts.values())c.stroke(path);
  if(corridors) {
    visualEdges(c,map,[[1,"#244a3caa",2.7],[1,"#e3d2a8ca",1.3]]);
    for(const [x,y] of Object.values(map.points)){
      c.fillStyle="#e8dabd";
      c.beginPath();c.arc(x,y,1.8,0,Math.PI*2);c.fill();
    }
  }
  const atlas={base:surface,districts,corridors};
  atlases.set(map,atlas);
  return atlas;
}

function nationalBase(c,map){
  const {width:w,height:h,pixel}=dimensions;
  const {scale}=mapTransform();
  c.save();c.setTransform(pixel,0,0,pixel,0,0);
  const sea=c.createLinearGradient(0,0,w*.25,h);
  sea.addColorStop(0,"#263f42");
  sea.addColorStop(.64,"#213e46");
  sea.addColorStop(1,"#193643");
  c.fillStyle=sea;c.fillRect(0,0,w,h);
  c.restore();
  const {base}=reliefAtlas(map);
  c.drawImage(base,250,0,700,810);
  c.save();c.setTransform(pixel,0,0,pixel,0,0);
  c.textBaseline="middle";c.textAlign="center";
  c.fillStyle="#b1ced2b0";c.font="italic 15px Georgia";c.letterSpacing="3px";
  const bay=screenPoint([607,692]);
  if(bay[1]<h-56)c.fillText("Bay of Bengal",...bay);
  c.letterSpacing="0px";
  const capital=screenPoint(map.points.Dhaka);
  c.fillStyle="#f42a41";c.strokeStyle="#fff7e9";c.lineWidth=1.7;
  c.beginPath();c.arc(...capital,5.5,0,Math.PI*2);c.fill();c.stroke();
  if($("#district-labels").getAttribute("aria-pressed")!=="true"){c.restore();return;}
  const labels=[["Rangpur",-1,-36],["Rajshahi",-1,-29],["Dhaka",-1,8],["Khulna",-1,15],
    ["Mymensingh",1,-90],["Sylhet",1,14],["Chittagong",1,-27],["Cox's Bazar",1,4]];
  c.font="600 12px Inter";
  for(const [name,side,dy] of labels){
    const [x,y]=screenPoint(map.points[name]),ty=y+dy*scale;
    const text=name==="Chittagong"?"Chattogram":name;
    const tw=c.measureText(text).width;
    const tx=screenPoint([600+side*292,410])[0];
    if(w<540||view.zoom>1.38||tx+side*(tw+14)<0||tx+side*(tw+56)>w||ty<66||ty>h-56)continue;
    const cap=side===-1&&name==="Dhaka";
    const ink=cap?"#ff9eaa":"#e0ece4";
    line(c,[[x+(cap?-6:0),y],[x+side*Math.abs(dy)*scale,ty],[tx,ty]],cap?"#ff8999cf":"#dce5c599",1);
    c.fillStyle=ink;c.beginPath();c.arc(tx,ty,2.2,0,Math.PI*2);c.fill();
    c.textAlign=side<0?"right":"left";c.fillText(text,tx+side*8,ty);
  }
  if(view.zoom>1.38){
    const boxes=[];
    c.textAlign="center";c.font="550 11px Inter";
    for(const [name,p] of Object.entries(map.points)){
      const [x,y]=screenPoint(p),tw=c.measureText(name).width/2;
      if(boxes.some(([a,b,r])=>Math.abs(x-a)<tw+r+5&&Math.abs(y-b)<15))continue;
      c.lineWidth=3;c.strokeStyle="#051728";c.strokeText(name,x,y+19);
      c.fillStyle="#defdfc";c.fillText(name,x,y+19);boxes.push([x,y,tw]);
    }
  }
  c.restore();
}

function nationalImpact(map,state){
  const {districts}=reliefAtlas(map), active=new Map();
  for(const call of state.incidents)if(call.resolved===null && (active.get(call.node)?.severity||0)<call.severity)active.set(call.node,call);
  ctx.save();
  const scale=mapTransform().scale;
  for(const [name,call] of active){
    const path=districts.get(name),ink=palette[call.kind];
    ctx.globalAlpha=.12+.023*call.severity;ctx.fillStyle=ink;ctx.fill(path,"evenodd");
    ctx.globalAlpha=.7;ctx.strokeStyle=ink;ctx.lineWidth=1.2/scale;ctx.stroke(path);
  }
  ctx.globalAlpha=1;
  if(!pointer && hovering?.district && districts.has(hovering.district)){
    const path=districts.get(hovering.district);
    ctx.fillStyle="#cde4b437";ctx.fill(path,"evenodd");
    ctx.strokeStyle="#eaf3da";ctx.lineWidth=1.4/scale;ctx.stroke(path);
  }
  if(pointer?.node){
    ctx.strokeStyle="#fff";ctx.lineWidth=2/scale;ctx.stroke(districts.get(pointer.node));
  }
  ctx.restore();
}
