"use strict";

// The server resolves the wave. The timeline only controls when to reveal each result.
const waveTiming = {response:0.18, coverage:0.40, impact:0.74};
const roundDuration = 15000;
const coverageDuration = roundDuration*(waveTiming.impact-waveTiming.coverage);
const compass = ["N","NE","E","SE","S","SW","W","NW"];

// Always retain demand. The server supplies both the forecast and the final outcome.
function sovereignPlayback(state, plan, progress, wave) {
  const stage = !plan ? 0 : progress >= waveTiming.impact ? 3 :
    progress >= waveTiming.coverage ? 2 : progress >= waveTiming.response ? 1 : 0;
  const responding = stage >= 1, covered = stage >= 2, resolved = stage === 3;
  const spent = responding ? plan.orders[0].reduce((sum,n)=>sum+n,0) : 0;
  const sectors = state.sectors.map((sector,index) => {
    const [interceptors,fighters,support] = plan ? plan.orders.map(row=>row[index]) : [0,0,0];
    const air = wave?.air[index] ?? sector.air;
    const ground = wave?.ground[index] ?? sector.ground;
    const direction = wave?.directions[index] ?? state.directions[index];
    const airWeight = state.exposures[index][compass.indexOf(direction)];
    const airLeft = covered ? plan.airOverflow[index] : air;
    const groundLeft = covered ? plan.groundOverflow[index] : ground;
    const added = resolved ? plan.disruption[index] : 0;
    return {...sector,air,ground,direction,airWeight,interceptors,fighters,support,added,
      airCost:plan?.airCost?.[index] ?? 2*state.impact*airWeight,
      unopposed:plan?.unopposed?.[index] ?? 2*(state.impact*airWeight*air+ground),
      airLeft,groundLeft,handled:air+ground-airLeft-groundLeft,
      disruption:sector.disruption+added};
  });
  return {sectors,stage,progress,covered,resolved,responding,spent,impact:state.impact,
    inventory:state.inventory-spent,hasPlan:Boolean(plan)};
}

// Geography provides context only. The policy observes three aggregate sectors.
function createSovereignMap(surface, geography, selectSector) {
  const context = surface.getContext("2d");
  const {base,districts} = reliefAtlas(geography);
  const colors = {assigned:"#74d6ff", covered:"#5bf1bc", through:"#ffab74", incoming:"#ffd47e"};
  const bands = ["#42cad5","#79ce8b","#ff687b"];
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
    brush.fillStyle = index===2 ? "#DC143CE0" : bands[index]+"5e";
    for (const name of names) {
      const path=districts.get(name);
      brush.fill(path,"evenodd");
      if(index===2) {
        brush.strokeStyle="#ffd1d9a0";
        brush.lineWidth=1;
        brush.stroke(path);
      }
    }
  });
  let playback, selected = -1, hubSpacing, actionTime = null, replayFrame;
  function stopEffects() {
    cancelAnimationFrame(replayFrame);
    replayFrame = null;
    actionTime = null;
  }
  function replayEffects() {
    if (!playback?.covered || reduced.matches || !playback.sectors.some(s=>s.air+s.ground)) return;
    stopEffects();
    const start = performance.now();
    function animate(now) {
      const t = (now-start)/coverageDuration;
      if (t>=1 || document.hidden || reduced.matches) stopEffects();
      else {
        actionTime = Math.max(0,t);
        replayFrame = requestAnimationFrame(animate);
      }
      draw();
    }
    replayFrame = requestAnimationFrame(animate);
  }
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
  const jet = new Path2D("M-16 0 Q-13 -3 -4 -3 L4 -13 L7 -13 L4 -3 L11 -2 L14 -6 L16 -6 L14 0 L16 6 L14 6 L11 2 L4 3 L7 13 L4 13 L-4 3 Q-13 3 -16 0Z");
  const groundUnit = new Path2D("M-10 3H10V8H-10ZM-8 2L-6-4H2V-7H6V-4H8L10 2Z");
  const shield = new Path2D("M0 -13 L12 -8 L11 1 Q10 9 0 14 Q-10 9 -11 1 L-12 -8Z");
  const clamp = v=>Math.max(0,Math.min(1,v));
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  function streak(x,y,endX,endY,color,width) {
    context.beginPath();
    context.moveTo(x,y);
    context.lineTo(endX,endY);
    context.strokeStyle = color;
    context.lineWidth = width;
    context.stroke();
  }

  // All motion is illustrative. Each unit has exactly one interval and one
  // server-determined outcome, independent of frame rate, zoom or playback speed.
  const airShare = .58;
  function unitTime(t,index,count,air) {
    // Resolve the air pass first, then ground. Both play across all three sectors.
    if (playback.sectors.some(s=>s.air) && playback.sectors.some(s=>s.ground)) {
      t = air ? t/airShare : (t-airShare)/(1-airShare);
    }
    const span = Math.min(0.86,1/(1+0.61*(count-1)));
    const offset = count===1 ? 0.08 : index*(1-span)/(count-1);
    return (t-offset)/span;
  }
  function burst(x,y,t) {
    context.save();
    context.translate(x,y);
    const u = Math.sqrt(t);
    context.globalAlpha = (1-t)**1.4;
    context.lineWidth = 2;
    circle(0,0,5+u*26,null,"#ffb967");
    for(let k=0;k<9;k++) {
      const a = k*2.4;
      const r = u*(22+(k%4)*5);
      const dx = Math.cos(a)*r, dy = Math.sin(a)*r;
      streak(dx*.58,dy*.58+8*t*t,dx,dy+12*t*t,k%2?"#ff8b32":"#fff5ba",2.4);
    }
    for(let k=0;k<5;k++) {
      circle(Math.cos(k*2.4)*13*u,Math.sin(k*2.4)*11*u-t*12,7+u*6,t<.35?"#ff772abb":"#304259aa");
    }
    const glow = context.createRadialGradient(0,0,1,0,0,25);
    glow.addColorStop(0,"#ffffe5");
    glow.addColorStop(.36,"#ffda56");
    glow.addColorStop(1,"#ff542000");
    circle(0,0,25,glow);
    context.restore();
  }
  function airAction(s,t,radius,room) {
    context.save();
    const angle = (compass.indexOf(s.direction)-2)*Math.PI/4;
    context.rotate(angle);
    const scale = Math.min(1.18,Math.max(.53,room/108));
    context.scale(scale,scale);
    const rim = radius/scale;
    for(let i=0;i<s.air;i++) {
      const u = unitTime(t,i,s.air,true);
      if(u<0 || u>=1) continue;
      const stopped = i<s.air-s.airLeft;
      // Offset vertical passes away from the adjacent sector's marker.
      const vertical = s.direction==="N" || s.direction==="S";
      const lane = (i%2?1:-1)*(s.air>1?10:0) + (vertical?18:0);
      const x = rim + (stopped?24:0) + (1-clamp(u/.57))*(stopped?31:55);
      if (u<.57) {
        context.save();
        context.translate(x,lane);
        context.globalAlpha = clamp(u*9);
        streak(13,0,31,0,"#ffbe68b0",3);
        context.lineWidth = 2.5;
        context.strokeStyle = "#391918";
        context.stroke(jet);
        context.fillStyle = "#ff9b66";
        context.fill(jet);
        streak(-10,0,-3,0,"#fffadc",2);
        context.restore();
        if(stopped && u>.12) {
          const a = clamp((u-.12)/.45);
          const fromY = lane>0?-25:25;
          const endX = rim+24;
          const px = (rim-10)*(1-a)+endX*a, py = fromY*(1-a)+lane*a;
          streak(rim-10,fromY,px,py,"#44d8ff85",5);
          streak(px-10,py-(lane-fromY)*.27,px,py,"#dcffff",3);
          circle(px,py,3,"#ffffff","#45dfff");
        }
      } else if (stopped) {
        const v = (u-.57)/.43;
        context.save();
        // Gravity stays screen-down regardless of the aircraft's bearing.
        context.translate(x+4-12*v+35*v*v*Math.sin(angle),lane+35*v*v*Math.cos(angle));
        context.rotate(4*v);
        context.scale(1-v,1-v);
        context.fillStyle = "#563832";
        context.fill(jet);
        context.restore();
        context.save();
        context.translate(x,lane);
        context.rotate(-angle);
        burst(0,0,v);
        context.restore();
      } else {
        // A leak reaches the sector. It never receives a shot or a shoot-down.
        const v = (u-.57)/.43;
        context.save();
        context.globalAlpha = 1-v;
        context.lineWidth = 4;
        circle(0,0,rim+v*16,null,"#ff8457");
        context.restore();
      }
    }
    context.restore();
  }
  function groundAction(s,t,radius,side) {
    for(let i=0;i<s.ground;i++) {
      const u = unitTime(t,i,s.ground,false);
      if(u<0 || u>=1) continue;
      const stopped = i<s.ground-s.groundLeft;
      context.save();
      context.translate(side*(radius+17),16+(i%2?8:-8)*(s.ground>1));
      const dx = (1-clamp(u/.53))*side*42;
      context.globalAlpha = clamp(u*9)*clamp((1-u)*4);
      if (u<.53) {
        context.save();
        context.translate(dx,0);
        context.fillStyle = "#ffd47e";
        context.fill(groundUnit);
        context.restore();
      }
      if (stopped) {
        context.fillStyle = "#083e48";
        context.strokeStyle = colors.covered;
        context.lineWidth = 2.5;
        context.fill(shield);
        context.stroke(shield);
        if(u>.53) {
          circle(0,0,13+30*(u-.53),null,colors.covered);
          streak(-6,0,-1,5,colors.covered,2);
          streak(-1,5,6,-5,colors.covered,2);
        }
      } else if(u>.53) {
        context.lineWidth = 3;
        circle(-side*16,0,4+36*(u-.53),null,"#ff925d");
      }
      context.restore();
    }
  }
  // A slot always stands for one incoming unit, including after it is covered.
  // Bearings set the approach angle. The ledger retains all resolved counts.
  function drawHub(sector, radius, tint, highlighted) {
    const {progress,responding,covered,resolved} = playback;
    const left = sector.airLeft+sector.groundLeft;
    const color = !covered ? tint : left ? colors.through : colors.covered;
    context.lineWidth = highlighted ? 3 : 1.6;
    circle(0,0,radius,color+"33",highlighted?"#fff":color);
    if (sector.air && actionTime===null) {
      context.save();
      context.rotate((compass.indexOf(sector.direction)-2)*Math.PI/4);
      const extent = radius*1.65;
      const travel = Math.min(1,progress/waveTiming.coverage);
      const tip = radius+2+(extent-radius-10)*(1-travel);
      context.lineWidth = 3;
      context.strokeStyle = covered ? (sector.airLeft ? colors.through : colors.covered) : colors.incoming;
      context.beginPath();
      context.moveTo(extent+6,0);
      context.lineTo(tip,0);
      context.stroke();
      context.beginPath();
      context.moveTo(tip+8,-7);
      context.lineTo(tip,0);
      context.lineTo(tip+8,7);
      context.stroke();
      context.restore();
    }
    if (actionTime!==null) {
      const airSide = Math.sin(compass.indexOf(sector.direction)*Math.PI/4);
      const groundSide = airSide>0 ? -1 : 1;
      // Keep ground and air effects in distinct lanes, even for vertical bearings.
      if (sector.ground) groundAction(sector,actionTime,radius,groundSide);
      if (sector.air) airAction(sector,actionTime,radius,hubSpacing);
    }
    const demand = sector.air+sector.ground;
    const assigned = sector.fighters+sector.interceptors+sector.support;
    const value = resolved ? "+"+sector.added : covered ? left : responding ? assigned : demand;
    circle(0,0,Math.min(21,radius-2),"#061a2e",color);
    context.font = "750 "+(value.toString().length>3?12:15)+"px Inter, sans-serif";
    context.fillStyle = resolved ? color : "#fff";
    context.fillText(value,0,5);
  }

  function drawLabel(sector,index,w,highlighted) {
    const compact = w<175;
    const h = compact ? 72 : 92;
    const tint = bands[index];
    const {responding,covered,resolved} = playback;
    const preview = responding || playback.editing>=0;
    const left = -w/2+(compact?8:13);
    context.textAlign = "left";
    context.fillStyle = highlighted ? "#123b57" : "#06192bf7";
    context.beginPath();
    context.roundRect(-w/2,-h/2,w,h,10);
    context.fill();
    context.strokeStyle = highlighted ? "#fff" : tint+"b0";
    context.lineWidth = highlighted?2:1;
    context.stroke();
    context.font = "700 "+(compact?12:15)+"px Inter, sans-serif";
    context.fillStyle = tint;
    context.fillText(sector.name,left,compact?-17:-22);
    if (!compact) {
      context.textAlign = "right";
      context.font = "650 13px Inter, sans-serif";
      context.fillStyle = resolved ? (sector.added?colors.through:colors.covered) : "#c4d4e4";
      context.fillText(resolved ? "+"+sector.added+" pts" : sector.air ? "From "+sector.direction : "",-left,-22);
    }
    function row(name, count, assigned, remaining, y) {
      context.textAlign = "left";
      context.font = "600 "+(compact?11:13)+"px Inter, sans-serif";
      context.fillStyle = "#edf6ff";
      context.fillText(name+" "+count,left,y+4);
      const size = compact ? 9 : 15;
      const start = left+(compact?57:73);
      for (let i=0;i<count;i++) {
        const x = start+i*(size+(compact?2:4));
        const ok = i<count-remaining;
        const u = actionTime===null ? 1 : unitTime(actionTime,i,count,name==="Air");
        const revealed = covered && u>=(name==="Air" ? .57 : .53);
        const ink = revealed ? (ok?colors.covered:colors.through) :
          preview && i<assigned ? colors.assigned : colors.incoming;
        context.beginPath();
        context.roundRect(x,y-size/2,size,size,3);
        if(u>0 && u<1) {
          context.save();
          context.lineWidth = 2;
          context.strokeStyle = "#fff";
          context.strokeRect(x-2,y-size/2-2,size+4,size+4);
          context.restore();
        }
        context.fillStyle = ink;
        context.fill();
        if (revealed || (preview && i<assigned)) {
          context.fillStyle = "#06192b";
          context.textAlign = "center";
          context.font = "bold "+(size-1)+"px sans-serif";
          context.fillText(revealed ? (ok?"✓":"!") : "+",x+size/2,y+size*0.32);
        }
      }
      if (!compact) {
        context.font = "600 12px Inter, sans-serif";
        context.textAlign = "right";
        context.fillStyle = covered ? (remaining ? colors.through : colors.covered) : preview ? colors.assigned : "#afc3d6";
        context.fillText(covered ? (remaining ? remaining+" through" : count ? "Clear":"—") :
          preview ? assigned+(playback.editing>=0?" set":" sent") : count ? "" : "—",-left,y+4);
      }
    }
    row("Air",sector.air,sector.interceptors+sector.fighters,sector.airLeft,compact?2:3);
    row("Ground",sector.ground,sector.support,sector.groundLeft,compact?22:27);
  }

  function drawCaption(width) {
    if (width<790) return;
    let caption = "Bangladesh  ·  Simulated sectors";
    if (actionTime!==null) {
      const sum = key=>playback.sectors.reduce((n,s)=>n+s[key],0);
      const air = sum("air"), ground = sum("ground");
      if (air && (!ground || actionTime<airShare)) {
        caption = "Air defense  ·  "+(air-sum("airLeft"))+" shot down  ·  "+sum("airLeft")+" through";
      } else if (ground) {
        caption = "Ground defense  ·  "+(ground-sum("groundLeft"))+" blocked  ·  "+sum("groundLeft")+" through";
      }
    }
    context.save();
    context.font = "650 14px Inter, sans-serif";
    const w = context.measureText(caption).width+28;
    context.fillStyle = "#071a2df2";
    context.beginPath();
    context.roundRect((width-w)/2,12,w,32,8);
    context.fill();
    context.fillStyle = actionTime===null ? "#cde3f5" : "#fff";
    context.fillText(caption,width/2,33);
    context.restore();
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
    if (playback.live && playback.editing>=0) {
      context.fillStyle = playback.editing===2 ? "#ff163536" : bands[playback.editing]+"75";
      for(const name of regions[playback.editing]) context.fill(districts.get(name),"evenodd");
    }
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
    context.setTransform(pixel,0,0,pixel,0,0);
    const wide = width>=800, cardWidth = wide ? Math.min(268,width*0.32) : 132;
    const margin = wide ? 22 : 8;
    const room = Math.min(hubs[1][1]-hubs[0][1],hubs[2][1]-hubs[1][1])*scale;
    hubSpacing = room;
    const radius = Math.min(39,Math.max(19,(room-7)/3.4));
    playback.sectors.forEach((sector,index) => {
      const [x,y] = hubs[index];
      const cx = offsetX+x*scale, cy = offsetY+y*scale;
      const highlighted = playback.editing>=0 ? index===playback.editing : index===selected;
      const side = index===1 || (width<490 && index===0) ? 1 : -1;
      const labelX = width/2+side*(width/2-cardWidth/2-margin);
      const labelY = height*(index===0?0.265:index===1?0.51:0.745);
      labelBoxes[index] = {x:labelX,y:labelY,width:cardWidth,height:wide?92:72};
      context.save();
      context.strokeStyle = bands[index]+"c5";
      context.lineWidth = 1.5;
      context.beginPath();
      context.moveTo(labelX,labelY);
      const edge = labelX-side*(cardWidth/2+14);
      context.lineTo(edge,labelY);
      context.lineTo(cx,cy);
      context.stroke();
      // Trace allocations along each sector's connector without suggesting flight paths.
      if (playback.showAllocationMotion && playback.responding && !playback.covered) {
        const units = sector.interceptors+sector.fighters+sector.support;
        const elapsed = (playback.progress-waveTiming.response)/(waveTiming.coverage-waveTiming.response);
        const length = Math.hypot(cx-edge,cy-labelY);
        if (length>radius+12) {
          for (let i=0;i<units;i++) {
            const t = Math.min(1,Math.max(0,elapsed*1.5-i*0.5/units))*(1-radius/length);
            circle(edge+(cx-edge)*t,labelY+(cy-labelY)*t,5,colors.assigned,"#07243f");
          }
        }
      }
      context.translate(cx,cy);
      if (playback.live) {
        circle(0,0,highlighted?14:9,"#071a2d",bands[index]);
        circle(0,0,4,bands[index]);
      } else drawHub(sector,radius,bands[index],highlighted);
      context.restore();
    });
    playback.sectors.forEach((sector,index)=>{
      const box = labelBoxes[index];
      context.save();
      context.translate(box.x,box.y);
      const highlighted = playback.editing>=0 ? index===playback.editing : index===selected;
      if (playback.live) playback.live.label(context,index,box,bands[index],highlighted);
      else drawLabel(sector,index,cardWidth,highlighted);
      context.restore();
    });
    if (playback.live) {
      context.save();
      playback.live.draw(context,([x,y])=>[offsetX+x*scale,offsetY+y*scale],hubs,burst);
      context.restore();
    } else drawCaption(width);
  }
  function focus(index) {
    selected = index;
    zoom = index < 0 ? 1 : 1.8;
    const ratio = fitScale()*zoom;
    panX = index < 0 ? 0 : (600-hubs[index][0])*ratio;
    panY = index < 0 ? 0 : (410-hubs[index][1])*ratio;
    draw();
  }
  function locate(clientX,clientY) {
    const rect = surface.getBoundingClientRect();
    const sx=clientX-rect.left, sy=clientY-rect.top;
    if (!scale || sx<0 || sy<0 || sx>rect.width || sy>rect.height) return null;
    const spot = [(sx-offsetX)/scale,(sy-offsetY)/scale];
    const card = labelBoxes.findIndex(b=>Math.abs(sx-b.x)<b.width/2 && Math.abs(sy-b.y)<b.height/2);
    if (card>=0) return {sector:card,point:hubs[card].slice(),card:true};
    context.save();
    context.resetTransform();
    let sector = regions.findIndex(names=>names.some(name=>context.isPointInPath(districts.get(name),...spot,"evenodd")));
    context.restore();
    if (sector<0) sector=hubs.findIndex(([x,y])=>Math.hypot(spot[0]-x,spot[1]-y)*scale<18);
    return sector<0 ? null : {sector,point:spot};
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
      const hit = locate(event.clientX,event.clientY)?.sector ?? -1;
      selectSector(playback.editing>=0 ? hit : hit === selected ? -1 : hit);
    }
    drag = null;
  };
  surface.onlostpointercapture = () => { drag = null; };
  new ResizeObserver(draw).observe(surface);
  return {
    focus, locate,
    zoomBy(factor) {
      const next = Math.max(1,Math.min(3,zoom*factor));
      if (next === 1) { selectSector(-1); return; }
      panX *= next/zoom;
      panY *= next/zoom;
      zoom = next;
      draw();
    },
    replayEffects,
    stopEffects,
    render(snapshot) {
      stopEffects();
      if (snapshot.stage===2 && snapshot.progress>waveTiming.coverage && !reduced.matches) {
        actionTime = clamp((snapshot.progress-waveTiming.coverage)/(waveTiming.impact-waveTiming.coverage));
      }
      playback = snapshot;
      draw();
    },
  };
}
