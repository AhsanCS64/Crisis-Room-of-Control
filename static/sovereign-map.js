"use strict";

// The server resolves the wave. The timeline only controls when to reveal each result.
const waveTiming = {response:0.16, coverage:0.55, impact:0.8, ready:0.95};

const compass = ["N","NE","E","SE","S","SW","W","NW"];
function defaultBearing(state,index) {
  // Only the display uses the direction. The policy observes per-sector counts.
  return compass[(state.seed+state.turn*3+index*2)%compass.length];
}

function sovereignPlayback(state, plan, progress, wave) {
  const complete = state.turn === state.rounds;
  const responding = Boolean(plan) && progress >= waveTiming.response;
  const covered = Boolean(plan) && progress >= waveTiming.coverage;
  const resolved = Boolean(plan) && progress >= waveTiming.impact;
  const ready = progress >= waveTiming.ready;
  const spent = responding ? plan.orders[0].reduce((sum,n)=>sum+n,0) : 0;
  const sectors = state.sectors.map((sector,index) => {
    const [interceptors,fighters,support] = plan ? plan.orders.map(row=>row[index]) : [0,0,0];
    const incomingAir = wave?.air[index] ?? sector.air;
    const incomingGround = wave?.ground[index] ?? sector.ground;
    const direction = wave?.directions[index] ?? defaultBearing(state,index);
    const air = covered ? plan.airOverflow[index] : incomingAir;
    const ground = covered ? plan.groundOverflow[index] : incomingGround;
    const added = resolved ? plan.disruption[index] : 0;
    return {...sector,air,ground,direction,interceptors,fighters,support,added,
      disruption:sector.disruption+added,handled:incomingAir+incomingGround-air-ground};
  });
  let phase = "Wave preview";
  if (complete) phase = "Scenario complete";
  else if (ready) phase = "Readiness restored";
  else if (resolved) phase = "Round outcome";
  else if (covered) phase = "Remaining load";
  else if (responding) phase = "Responding";
  else if (progress>0) phase = "Incoming wave";
  return {sectors,phase,progress,complete,covered,resolved,responding,ready,spent,
    inventory:state.inventory-spent,hasPlan:Boolean(plan)};
}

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
  let playback, selected = -1;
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
  const incoming = new Path2D("M-8 0 L6 -7 L3 0 L6 7 Z");
  const interceptor = new Path2D("M9 0 L-5 -4 L-3 0 L-5 4 Z");

  function symbol(shape,x,y,angle,color) {
    context.save();
    context.translate(x,y);
    context.rotate(angle);
    context.lineWidth = 2;
    context.strokeStyle = "#071827";
    context.fillStyle = color;
    context.stroke(shape);
    context.fill(shape);
    context.restore();
  }
  function countBadge(x,y,count,color,rotation=0) {
    circle(x,y,8,"#071b30",color);
    context.fillStyle = color;
    context.font = "700 10px Inter, sans-serif";
    context.save();
    context.translate(x,y);
    context.rotate(-rotation);
    context.fillText(count,0,3.5);
    context.restore();
  }

  // Each symbol represents a group. Keep aircraft, incoming load and ground
  // readiness in separate display lanes even at the smallest map scale.
  function drawWave(sector,span) {
    const {progress,responding,covered,resolved,ready} = playback;
    const {response,coverage,impact,ready:restored} = waveTiming;
    const outbound = Math.max(0,Math.min(1,(progress-response)/(coverage-response)));
    const returning = Math.max(0,Math.min(1,(progress-coverage)/(restored-coverage)));
    const shown = progress>0 && !ready;
    const angleFromEast = (compass.indexOf(sector.direction)-2)*Math.PI/4;
    context.save();
    context.rotate(angleFromEast);
    if (sector.fighters) {
      // Fighters are renewable readiness. They stay on patrol until the return phase.
      const turn = Math.PI*2*(outbound+returning)/2;
      const radius = span*0.25;
      const x = -span+radius*(1-Math.cos(turn));
      const y = -10*Math.sin(turn);
      const angle = Math.atan2(-10*Math.cos(turn),radius*Math.sin(turn));
      if (shown && responding) {
        context.strokeStyle = "#68edff80";
        context.lineWidth = 1;
        context.beginPath();
        context.ellipse(-span+radius,0,radius,10,0,0,Math.PI*2);
        context.stroke();
      }
      symbol(plane,x,y,angle,colors.fighter);
      countBadge(x-15,y,sector.fighters,colors.fighter,angleFromEast);
    }
    if (sector.air && !resolved) {
      const t = covered ? (progress-coverage)/(impact-coverage) : progress/coverage;
      const x = covered ? 17+(1-t)*(span*0.7-17) : span*(1.08-0.38*t);
      context.strokeStyle = colors.air+"99";
      context.beginPath();context.moveTo(x+8,0);context.lineTo(x+22,0);context.stroke();
      symbol(incoming,x,0,0,colors.air);
      countBadge(x+15,0,sector.air,colors.air,angleFromEast);
    }
    if (sector.interceptors && !covered) {
      const x = 11+outbound*span*0.32;
      symbol(interceptor,x,-19,0,colors.interceptor);
      countBadge(x-14,-19,sector.interceptors,colors.interceptor,angleFromEast);
    }
    context.restore();
    // Ground totals stay attached to the sector label while the air group moves.

  }

  function draw() {
    const width = surface.clientWidth, height = surface.clientHeight;
    if (!playback || !width || !height) return;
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
    const span = Math.min(80,Math.max(38,scale*86),width*0.16);
    playback.sectors.forEach((sector,index) => {
      const [x,y] = hubs[index];
      context.save();
      context.translate(x,y);
      context.scale(1/scale,1/scale);
      context.lineWidth = 1.5;
      const tint = bands[index];
      const ring = Math.min(50,66*scale);
      const highlighted = playback.editing>=0 ? index===playback.editing : index===selected;
      circle(0,0,ring,tint+"22",highlighted?"#fff":tint+"95");
      circle(0,0,7,"#0a2639","#fff");
      circle(0,0,3.5,tint);

      const side = index===1 ? 1 : -1;
      const outside = width>520;
      const labelX = side*(width/2-(outside ? 86 : 58))+width/2-offsetX-x*scale;
      const labelY = outside ? -Math.min(25,35*scale) : 24;
      if(outside && y*scale+offsetY>0 && y*scale+offsetY<height) {
        context.beginPath();
        context.moveTo(0,-8);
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
      context.fillStyle = highlighted ? "#174884" : "#071b30f5";
      context.beginPath(); context.roundRect(-w/2,-14,w,28,6); context.fill();
      context.strokeStyle = highlighted ? "#fff" : bands[index];
      context.lineWidth = 1;
      context.stroke();
      context.fillStyle = "#fff";
      context.fillText(sector.name,0,5);
      if (playback.resolved) {
        const value = sector.added ? "+"+sector.added+" disruption" : "Clear";
        context.font = "650 11px Inter, sans-serif";
        context.fillStyle = "#061a2ef5";
        context.beginPath();
        context.roundRect(-w/2,16,w,19,5);
        context.fill();
        context.fillStyle = sector.added ? colors.air : colors.support;
        context.fillText(value,0,29);
      } else if (!playback.complete) {
        if (sector.ground) countBadge(-12,24,sector.ground,colors.ground);
        if (sector.support) countBadge(12,24,sector.support,colors.support);
      }
      context.restore();
      if (!playback.complete) {
        context.save();
        context.translate(x,y);
        context.scale(1/scale,1/scale);
        // Keep overview symbols within their own sector row, including vertical approaches.
        const room = Math.min(...hubs.filter(hub=>hub!==hubs[index]).map(hub=>Math.abs(hub[1]-y)*scale));
        const symbolScale = Math.max(0.66,Math.min(1,room/(2.2*span+44)));
        context.scale(symbolScale,symbolScale);
        drawWave(sector,span);
        context.restore();
      }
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
    if (!playback || event.button !== 0 || !event.isPrimary) return;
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
      selectSector(playback.editing>=0 ? hit : hit === selected ? -1 : hit);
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
    render(snapshot) {
      playback = snapshot;
      draw();
    },
  };
}
