"use strict";

// Geography provides context only. The policy observes three aggregate sectors.
function createSovereignMap(surface, geography, selectSector) {
  const context = surface.getContext("2d");
  const {base,districts} = reliefAtlas(geography);
  const colors = {air:"#ff836c", ground:"#ffcc61", fighter:"#55e8ff", interceptor:"#f0ffff", support:"#55f5b1"};
  const bands = ["#42cad5","#79ce8b","#edc973"];
  const regions = bands.map(() => []);
  for (const [name, point] of Object.entries(geography.points)) {
    const sector = point[1]<310 ? 0 : point[1]<465 ? 1 : 2;
    regions[sector].push(name);
  }
  const hubs = regions.map(names => [0,1].map(axis =>
    names.reduce((sum,name)=>sum+geography.points[name][axis],0)/names.length));
  // Tint the existing relief by region only once. Each district retains its outline.
  const labelBoxes = [];
  const brush = base.getContext("2d");
  regions.forEach((names,index) => {
    brush.fillStyle = bands[index]+"5e";
    for (const name of names) brush.fill(districts.get(name),"evenodd");
  });
  let scenario, orders, progress = 0, selected = -1;
  let scale, offsetX, offsetY, zoom = 1, panX = 0, panY = 0, drag;
  function fitScale() {
    return Math.min((surface.clientWidth-24)/620,(surface.clientHeight-40)/760);
  }
  function circle(x, y, radius, fill, stroke) {
    context.beginPath();
    context.arc(x,y,radius,0,Math.PI*2);
    if (fill) { context.fillStyle = fill; context.fill(); }
    if (stroke) { context.strokeStyle = stroke; context.stroke(); }
  }
  const plane = new Path2D("M11 0 L2 -2 L-4 -9 L-6 -9 L-4 -2 L-9 -3 L-7 0 L-9 3 L-4 2 L-6 9 L-4 9 L2 2 Z");
  const vehicle = new Path2D("M8 0 L0 -7 L-8 0 L0 7 Z");
  const dart = new Path2D("M10 0 L-6 -3 L-4 0 L-6 3 Z");
  function marker(x,y,angle,kind) {
    context.save();
    context.translate(x,y);
    context.rotate(angle);
    context.scale(1/scale,1/scale);
    context.lineWidth = 2;
    context.strokeStyle = "#071827";
    context.fillStyle = colors[kind];
    const shape = kind === "interceptor" ? dart : kind === "ground" || kind === "support" ? vehicle : plane;
    context.stroke(shape);
    context.fill(shape);
    if (shape === vehicle) circle(0,0,2.5,"#142d37");
    context.restore();
  }
  function drawTrack(index, ground, unit, count, response) {
    const [x,y] = hubs[index];
    const heading = ground ? Math.PI : 0;
    const angle = heading + (unit-(count-1)/2)*0.31 + Math.sin(scenario.seed+scenario.turn*7+index)*0.14;
    const dx = Math.cos(angle), dy = Math.sin(angle);
    const distance = 175;
    const type = ground ? "ground" : "air";
    const meet = distance*0.41;
    const end = response ? meet : 0;
    const finish = response ? 0.63 : 0.88;
    const remaining = Math.max(0,1-progress/finish);
    const radius = end + (distance-end)*remaining;
    const px = x+dx*radius, py = y+dy*radius;
    if (progress < finish) {
      context.lineWidth = 1.3/scale;
      context.setLineDash([4/scale,5/scale]);
      context.strokeStyle = colors[type]+"99";
      context.beginPath(); context.moveTo(px,py); context.lineTo(x,y); context.stroke();
      context.setLineDash([]);
      context.strokeStyle = colors[type]+"bd";
      context.beginPath(); context.moveTo(px,py); context.lineTo(px+dx*23,py+dy*23); context.stroke();
      marker(px,py,angle+Math.PI,type);
      if (response && progress > 0.16) {
        const travelled = meet*(progress-0.16)/(finish-0.16);
        const rx = x+dx*travelled, ry = y+dy*travelled;
        context.strokeStyle = colors[response];
        context.beginPath(); context.moveTo(x,y); context.lineTo(rx,ry); context.stroke();
        marker(rx,ry,angle,response);
      }
    } else {
      const pulse = (progress-finish)/0.12;
      if (pulse < 1) {
        const color = response ? colors.support : colors.air;
        context.save();
        context.globalAlpha = 1-pulse;
        context.lineWidth = 2/scale;
        circle(px,py,(6+pulse*28)/scale,color+"55",color);
        context.restore();
      }
    }
  }
  function draw() {
    const width = surface.clientWidth, height = surface.clientHeight;
    if (!scenario || !width || !height) return;
    const pixel = Math.min(window.devicePixelRatio || 1,2);
    if (surface.width !== Math.round(width*pixel) || surface.height !== Math.round(height*pixel)) {
      surface.width = Math.round(width*pixel);
      surface.height = Math.round(height*pixel);
    }
    scale = fitScale()*zoom;
    const maxX = 240*scale, maxY = 335*scale;
    panX = Math.max(-maxX, Math.min(maxX,panX));
    panY = Math.max(-maxY, Math.min(maxY,panY));
    offsetX = width/2 - 600*scale + panX;
    offsetY = height/2 - 410*scale + panY;
    context.setTransform(pixel,0,0,pixel,0,0);
    const sea = context.createRadialGradient(width/2,height/2,0,width/2,height/2,width*0.7);
    sea.addColorStop(0,"#184357");
    sea.addColorStop(1,"#081828");
    context.fillStyle = sea;
    context.fillRect(0,0,width,height);
    context.strokeStyle = "#7dcbf01a";
    context.lineWidth = 1;
    const spacing = 75*scale;
    context.beginPath();
    for(let x=offsetX%spacing; x<width; x+=spacing) {
      context.moveTo(x,0); context.lineTo(x,height);
    }
    for(let y=offsetY%spacing; y<height; y+=spacing) {
      context.moveTo(0,y); context.lineTo(width,y);
    }
    context.stroke();
    context.translate(offsetX,offsetY);
    context.scale(scale,scale);
    context.drawImage(base,250,0,700,810);
    context.textAlign = "center";
    context.font = "italic "+14/scale+"px Georgia";
    context.fillStyle = "#bfd8debb";
    context.fillText("Bay of Bengal",568,698);
    if (zoom>1.45) {
      context.font = "500 "+11/scale+"px Inter";
      context.lineWidth = 3/scale;
      context.strokeStyle = "#092439";
      context.fillStyle = "#e4f5fa";
      const occupied = [];
      for(const [name,[x,y]] of Object.entries(geography.points)) {
        const half = context.measureText(name).width/2;
        if (occupied.some(([a,b,r])=>Math.abs(x-a)<half+r+5/scale && Math.abs(y-b)<16/scale)) continue;
        context.strokeText(name,x,y);
        context.fillText(name,x,y);
        occupied.push([x,y,half]);
      }
    }
    const complete = scenario.turn === scenario.rounds;
    scenario.sectors.forEach((sector,index) => {
      const [x,y] = hubs[index];
      context.lineWidth = 1.5/scale;
      const tint = bands[index];
      circle(x,y,76,tint+"28",index===selected?"#fff":tint+"aa");
      if (!complete) {
        circle(x,y,76*((progress*3)%1),null,tint+"80");
        for (let j=0;j<sector.air;j++) {
          let response;
          if (orders && j<orders[1][index]) response="fighter";
          else if (orders && j<orders[1][index]+orders[0][index]) response="interceptor";
          drawTrack(index,false,j,sector.air,response);
        }
        for (let j=0;j<sector.ground;j++) {
          drawTrack(index,true,j,sector.ground,orders && j<orders[2][index] ? "support" : null);
        }
      }
    });
    scenario.sectors.forEach((sector,index) => {
      const [x,y] = hubs[index];
      context.save();
      context.translate(x,y);
      context.scale(1/scale,1/scale);
      context.lineWidth = 1.5;
      circle(0,0,8,"#0a2639","#fff");
      circle(0,0,4,bands[index]);
      const side = index===1 ? 1 : -1;
      const outside = width>520 && zoom<1.45;
      const labelX = outside ? side*Math.min(width/2-98, 345*scale+66)+(600-x)*scale : 0;
      const labelY = outside ? -Math.min(42,48*scale) : 28;
      if(outside) {
        context.beginPath();
        context.moveTo(0,-9);
        context.lineTo(34*side,labelY);
        context.lineTo(labelX,labelY);
        context.strokeStyle = bands[index]+"ba";
        context.lineWidth = 1;
        context.stroke();
      }
      context.translate(labelX,labelY);
      context.font = "600 "+(width<530 ? 11 : 13)+"px Inter, sans-serif";
      const w = context.measureText(sector.name).width+24;
      labelBoxes[index] = {x:offsetX+x*scale+labelX,y:offsetY+y*scale+labelY,width:w};
      context.fillStyle = "#071b30f5";
      context.beginPath(); context.roundRect(-w/2,-14,w,28,6); context.fill();
      context.strokeStyle = bands[index];
      context.lineWidth = 1;
      context.stroke();
      context.fillStyle = "#fff";
      context.fillText(sector.name,0,5);
      context.restore();
    });
  }
  function focus(index) {
    selected = index;
    zoom = index < 0 ? 1 : 1.8;
    const ratio = fitScale()*zoom;
    panX = index < 0 ? 0 : (600-hubs[index][0])*ratio;
    panY = index < 0 ? 0 : (410-hubs[index][1])*ratio;
    draw();
  }
  surface.onpointerdown = event => {
    if (!scenario || event.button !== 0 || !event.isPrimary) return;
    surface.setPointerCapture(event.pointerId);
    drag = {x:event.clientX, y:event.clientY, panX, panY};
  };
  surface.onpointermove = event => {
    if (!drag || !event.isPrimary) return;
    panX = drag.panX + event.clientX-drag.x;
    panY = drag.panY + event.clientY-drag.y;
    draw();
  };
  surface.onpointerup = event => {
    if (!drag || !event.isPrimary) return;
    if (Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<5) {
      const x = (event.offsetX-offsetX)/scale, y = (event.offsetY-offsetY)/scale;
      let hit = labelBoxes.findIndex(box => Math.abs(event.offsetX-box.x)<box.width/2 && Math.abs(event.offsetY-box.y)<15);
      if (hit < 0) hit = hubs.findIndex(([a,b])=>Math.hypot(x-a,y-b)<40);
      if (hit < 0) {
        context.save();
        context.resetTransform();
        hit = regions.findIndex(names => names.some(name => context.isPointInPath(districts.get(name),x,y,"evenodd")));
        context.restore();
      }
      selectSector(hit === selected ? -1 : hit);
    }
    drag = null;
  };
  surface.onlostpointercapture = () => { drag = null; };
  new ResizeObserver(draw).observe(surface);
  return {
    focus,
    zoomBy(factor) {
      const next = Math.max(1,Math.min(3,zoom*factor));
      if (next === 1) { selectSector(-1); return; }
      panX *= next/zoom;
      panY *= next/zoom;
      zoom = next;
      draw();
    },
    render(state, plan, fraction) {
      scenario = state;
      orders = plan;
      progress = fraction;
      draw();
    },
  };
}
