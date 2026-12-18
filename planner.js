'use strict';
// All distances, hours and charges are scenario data. Time is in minutes from midnight.
const Macau = (() => {
 const places=[
 //   x     y    tags       stay   open  close  rail   shuttle terminal   short label
 [215,131,[0],              55,   540,1080, false, -1,'历史遗迹'],
 [370,192,[1,2],            50,   540,1290, false, -1,'老城商街'],
 [157,280,[0,2],            60,   480,1200, false, -1,'葡式街区'],
 [318,361,[3,1],            70,   600,1290, true,  10,'观光塔'],
 [440,300,[0,3],            55,   600,1170, true,  -1,'海滨展馆'],
 [626,172,[0,2],            55,   540,1230, false, -1,'花园村落'],
 [790,119,[1,2,0],          70,   600,1260, false, -1,'市集街区'],
 [865,251,[1,3],            60,   600,1320, true,  11,'综合商城'],
 [676,292,[3],              65,   600,1320, true,  -1,'主题乐园'],
 [788,387,[2,3],            50,   600,1260, false, -1,'滨水餐区'],
 [91,157, [],0,0,1440,false,-1,'半岛口岸'],
 [605,425,[],0,0,1440,true,-1,'横琴口岸']
 ].map(([x,y,tags,dur,open,close,rail,shuttle,title],id)=>({x,y,tags,dur,open,close,rail,shuttle,title,id,code:id<10?String.fromCharCode(65+id):title,zone:id===10||id<5?0:1}));
 const ports=places.slice(10), all=places.slice(0,10);
 const modes=['步行','公交','轻轨','打车','发财车'];
 function options(i,j,p){
   if(i===j)return [{mode:0,min:0,walk:0,cost:0}];
   const s=places[i],d=places[j],cross=s.zone!==d.zone;
   const km=Math.hypot(s.x-d.x,s.y-d.y)*0.0083+(cross?1.5:0);
   const ceil5=v=>5*Math.ceil(v/5), walk=ceil5(km*60/4.5),roads=[];
   if(!cross&&walk<=30)roads.push({mode:0,min:walk,cost:0,walk});
   if(km>1.1){
     let transfer=(cross&&km>5.6)||(!cross&&km>2.75);
     roads.push({mode:1,min:ceil5(10+km*3+(transfer?15:0)),walk:transfer?10:5,cost:6*p,transfer});
     if(s.rail&&d.rail)roads.push({mode:2,min:ceil5(7+km*1.9),walk:5,cost:p*(km<2?6:km<4?8:12)});
     roads.push({mode:3,min:ceil5(4+km*2.4),walk:0,cost:Math.ceil(p/4)*(21+2*Math.ceil(Math.max(0,km*1000-1600)/220))});
   }
   if(s.shuttle===j||d.shuttle===i)roads.push({mode:4,min:ceil5(22+km*3),walk:5,cost:0});
   return roads;
 }
 function solve(cfg){
  const adv=cfg.mode==='advanced',from=cfg.from,to=cfg.to,start=cfg.start,end=cfg.end;
  const maxWalk=cfg.walk??Infinity,limit=cfg.budget,need=cfg.must.reduce((x,i)=>x|1<<i,0);
  const sum=cfg.weights.reduce((a,b)=>a+b,0);
  const weight=sum?cfg.weights:[1,1,1,1],total=sum||4;
  const interest=all.map(a=>a.tags.reduce((x,i)=>x+weight[i],0)*(6/a.tags.length));
  const road=places.map(a=>places.map(b=>options(a.id,b.id,cfg.people)));
  const ct=new Uint8Array(1024),pref=new Int32Array(1024),pending=new Int16Array(1024);
  for(let m=0;m<1024;m++){
    for(let i=0;i<10;i++){
      if(m&(1<<i)){ct[m]++;pref[m]+=interest[i]}
      else if(need&(1<<i))pending[m]+=places[i].dur;
    }
  }
  const answer={paid:null,free:null,most:null};
  // Only compare paid with paid or free with free. Mixing these classes loses valid positive optima.
  function rank(u,v,what){
    if(!v)return true;
    if(what==='paid'){
      const cmp=u.value*v.cost-v.value*u.cost;
      if(cmp!==0)return cmp>0;
    }
    if(u.count!==v.count)return u.count>v.count;
    if(what==='most'&&u.cost!==v.cost)return u.cost<v.cost;
    return u.score!==v.score?u.score>v.score:u.walk!==v.walk?u.walk<v.walk:
           u.time!==v.time?u.time<v.time:u.transfers<v.transfers;
  }
  function finish(state,m,loc){
    for(const r of road[loc][end]){
      const cost=state.cost+r.cost,time=state.time+r.min,walk=state.walk+r.walk;
      if(time>to||cost>limit||walk>maxWalk)continue;
      const out={count:ct[m],score:pref[m],value:ct[m]*6*total+(adv?2*pref[m]:0),cost,time,walk,transfers:state.transfers+(r.transfer?1:0),r,state,mask:m};
      const kind=cost===0?'free':'paid';
      if(rank(out,answer[kind],kind))answer[kind]=out;
      if(rank(out,answer.most,'most'))answer.most=out;
    }
  }
  // A layer adds exactly one visit or meal. Earlier labels can always wait for later time windows.
  let layer=new Map([[start,[{cost:0,walk:0,time:from,at:start,transfers:0}]]]);
  const meals=adv?2:0;
  for(let depth=0;layer.size&&depth<=10+meals;depth++){
    let next=new Map();
    for(const [key,front] of layer){
      const i=key%12,phase=Math.floor(key/12)%3,m=Math.floor(key/36);
      if(m&&(m&need)===need&&phase===meals)for(const q of front)finish(q,m,i);
      for(let j=0;j<10;j++){
        const place=places[j],bit=1<<j;
        for(let meal=0;meal<=1;meal++){
          if(meal?phase>=meals||!place.tags.includes(2):m&bit)continue;
          const mm=meal?m:m|bit,pp=phase+meal;
          const dur=meal?(phase===0?75:45):place.dur;
          const open=meal?Math.max(place.open,phase===0?690:1050):place.open;
          let close=Math.min(to-pending[mm]-(pp<meals?(pp?45:120):0),place.close);
          if(meal)close=Math.min(close,phase===0?840:1200);
          if(pp<meals)close=Math.min(close,pp===0?765:1155);
          if(open+dur>close)continue;
          const k=mm*36+pp*12+j;
          let bucket=next.get(k);
          for(const q of front){
           if(q.time+dur>close)continue;
           routeLoop:for(const r of road[i][j]){
             const cost=q.cost+r.cost,walk=q.walk+r.walk;
             if(cost>limit||walk>maxWalk)continue;
             const begin=Math.max(q.time+r.min,open),time=begin+dur;
             if(time>close)continue;
             const transfers=q.transfers+(r.transfer?1:0);
             if(!bucket){bucket=[];next.set(k,bucket)}
             for(let h=bucket.length-1;h>=0;h--){
               const a=bucket[h];
               if((a.cost===0)!==(cost===0))continue;
               if(a.cost<=cost&&a.time<=time&&a.walk<=walk&&(a.cost<cost||a.walk<walk||a.transfers<=transfers))continue routeLoop;
               if(cost<=a.cost&&time<=a.time&&walk<=a.walk&&(cost<a.cost||walk<a.walk||transfers<=a.transfers)){
                 bucket[h]=bucket[bucket.length-1];bucket.pop();
               }
             }
             bucket.push({time,cost,walk,transfers,at:j,r,prev:q,begin,kind:meal?(phase===0?'lunch':'dinner'):'visit'});
           }
          }
        }
      }
    }
    layer=next;
  }
  function itinerary(a){
    if(!a)return null;
    const events=[],items=[];
    function append(q,r,at){
     if(r.min)events.push({kind:'ride',at,start:q.time,end:q.time+r.min,cost:r.cost,walk:r.walk,mode:r.mode,origin:q.at,transfer:!!r.transfer});
    }
    for(let s=a.state;s.prev;s=s.prev)items.push(s);
    for(const el of items.reverse()){
      append(el.prev,el.r,el.at);
      let arrive=el.prev.time+el.r.min;
      if(arrive<el.begin)events.push({kind:'wait',start:arrive,end:el.begin,at:el.at,cost:0,walk:0});
      events.push({kind:el.kind,at:el.at,start:el.begin,end:el.time,cost:0,walk:0});
    }
    append(a.state,a.r,end);
    return {events,count:a.count,mask:a.mask,cost:a.cost,walk:a.walk,arrive:a.time,transfers:a.transfers,affinity:a.score/(6*total),value:a.value/(6*total)};
  }
  return {paid:itinerary(answer.paid),free:itinerary(answer.free),most:itinerary(answer.most)};
 }
 return {places:all,ports,points:places,solve,options,modes};
})();
if(typeof module!=='undefined')module.exports=Macau;
if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope)self.onmessage=e=>self.postMessage(Macau.solve(e.data));

