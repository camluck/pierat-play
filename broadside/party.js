// Private WebRTC star. The room owner is the only simulator. Every other
// connection gets one immutable pilot slot for the duration of a round.
(() => {
  'use strict';
  const maps=['Sunstroke Cay','Tub Trouble','Neon Narrows','Cinder Cove'];
  const TEAM=4;
  const rules=['Broadside','Crown Chase','Port Royale','Pie Run','Team Pie Run'];
  const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(8)),x=>alphabet[x%32]).join('');
  const safeName=x=>String(x||'').replace(/[<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,14)||'Skipper';
  const valid=x=>typeof x==='string'&&/^[A-Z0-9]{8}$/.test(x);
  const number=(x,max)=>Number.isInteger(x)&&x>=0&&x<=max;
  const params=new URL(location.href).searchParams;
  const invite=params.get('room')?.toUpperCase();
  const namespace='pierat-broadside-2-';
  let name='', code=valid(invite)?invite:'', self, host=false;
  let peer, generation=0, timer, phase='closed', map=0, bots=2, rounds=0;
  let rule=params.get('mode')==='team-pie-run'?TEAM:params.get('mode')==='pie-run'?3:0;
  let sideSize=2,soloBots=2;
  let players=[], pending=[], world='', error='', status='', library;
  let preview='', lastPreview='', savedStyle=null, requested=null, sequence=0;
  const wires=new Map();
  // Only copy the three cosmetic fields. Never let a client select a seat,
  // change another boat, or write a score via a customization packet.
  function styleOf(p){
    return p&&number(p.rat,7)&&number(p.paint,7)&&number(p.kit,2)
      ? {rat:p.rat,paint:p.paint,kit:p.kit}:null;
  }
  function sameStyle(a,b){
    return a.rat===b.rat&&a.paint===b.paint&&a.kit===b.kit;
  }
  function pilot(id,name,slot,style){
    return {id,name,host:slot===0,ready:slot===0,wins:0,score:0,revision:0,
      side:0,swap:false,
      ...(style||{rat:slot,paint:slot,kit:0})};
  }
  const countSide=(side,list=players)=>list.filter(p=>p.side===side).length;
  const smaller=()=>countSide(0)<=countSide(1)?0:1;
  function pilotTeams(){
    const teams=players.map(p=>p.side);
    // Bot IDs follow human IDs. Keep the assignments stable for the round,
    // including a bot taking over a disconnected pilot's slot.
    let tide=countSide(0),ember=players.length-tide;
    while(teams.length<2*sideSize){
      if(tide<=ember){teams.push(0);tide++}
      else {teams.push(1);ember++}
    }
    return teams;
  }
  function chooseSide(p,side){
    if(rule!==TEAM||!number(side,1))return;
    if(p.side===side||p.swap)p.swap=false;
    else{
      p.ready=p.host;
      // No player can displace someone else without a reciprocal request.
      const other=players.find(q=>q.side===side&&q.swap);
      if(other){other.swap=false;other.side=p.side;p.side=side}
      else if(countSide(side)<sideSize)p.side=side;
      else p.swap=true;
    }
    sync();
  }
  function lineup(roster,viewer){
    return {viewer,rats:roster.map(p=>p.rat),paints:roster.map(p=>p.paint),kits:roster.map(p=>p.kit)};
  }
  try{savedStyle=styleOf(JSON.parse(localStorage.getItem('broadside-style')))}catch{}
  try {name=localStorage.getItem('broadside-name')||''}catch{}
  function link(){
    const url=new URL(location.href);
    url.searchParams.delete('mute');
    url.searchParams.set('room',code);
    url.hash='';
    return url.href;
  }
  function ready(){
    return phase==='room'&&players.length+bots>=2&&players.every(p=>p.ready&&!p.swap);
  }
  function paint(){
    const view=phase==='playing'||phase==='results'?'closed':phase;
    const roster=players.map(p=>({...p}));
    if(view==='room'){
      const index=roster.findIndex(p=>p.id===self);
      // Preview rapid clicks locally while awaiting a host acknowledgement.
      // Earlier snapshots must never make the chooser jump backwards.
      if(requested)Object.assign(roster[index],requested.style,{ready:false});
      const frame='P'+JSON.stringify(lineup(roster,index));
      if(frame!==lastPreview)preview=lastPreview=frame;
    }else{
      preview=lastPreview='';
      requested=null;
    }
    window.partyRender({view,name,code,link:code?link():'',host,self,error,status,
      maps,rules,map,rule,bots,sideSize,teamMode:rule===TEAM,players:roster,rounds,canStart:!requested&&ready()});
  }
  function write(c,msg,skipSlow=false){
    if(!c?.open || (skipSlow && (c.bufferSize>0||c.dataChannel?.bufferedAmount>32768)))return;
    try {c.send(msg)}catch{drop(c)}
  }
  function broadcast(msg,skipSlow=false){
    for(const p of players)if(!p.host)write(wires.get(p.id),msg,skipSlow);
  }
  function sync(){
    if(phase!=='room')return;
    if(rule===TEAM){
      sideSize=Math.max(sideSize,countSide(0),countSide(1));
      bots=2*sideSize-players.length;
      for(const p of players)if(countSide(1-p.side)<sideSize)p.swap=false;
    }else bots=Math.min(bots,8-players.length);
    broadcast('R'+JSON.stringify({map,rule,bots,rounds,players}));
    paint();
  }
  function shutdown(reason=''){
    ++generation;clearTimeout(timer);
    for(const c of wires.values())write(c,'L');
    wires.clear();
    const old=peer;peer=null;
    if(old)old.destroy();
    pending=[reason?'H':'X'];world='';players=[];rounds=0;
    if(host||!reason)code='';
    phase=reason?'home':'closed';error=reason;status='';host=false;paint();
  }
  function drop(c){
    if(wires.get(c.slot)!==c)return;
    wires.delete(c.slot);
    if(!host){shutdown('Connection to the host ended. Join again or create a room.');return}
    const i=players.findIndex(p=>p.id===c.slot);
    if(i<1)return;
    if(phase==='playing'){pending.push('D'+i);return}
    if(phase==='room'){players.splice(i,1);sync()}
  }
  function reject(c,why){
    write(c,'!'+why);
    drop(c);
    setTimeout(()=>c.close(),350);
  }
  function begin(index){
    phase='playing';world='';
    // A very quick rematch can arrive before Unity consumes the exit event.
    pending=pending.filter(m=>m==='H');
    const packet={map,rule,bots,...lineup(players,index),names:players.map(p=>p.name)};
    if(rule===TEAM)packet.teams=pilotTeams();
    pending.push('S'+JSON.stringify(packet));
    paint();
  }
  function receiveHost(c,msg){
    const kind=msg[0], data=msg.slice(1);
    if(kind==='!'){shutdown(data.slice(0,120));return}
    if(kind==='R'&&phase!=='playing'){
      const r=JSON.parse(data);
      if(!Array.isArray(r.players)||!r.players.length||r.players.length>8||
         !number(r.map,3)||!number(r.rule,rules.length-1)||!number(r.bots,8-r.players.length)||!number(r.rounds,100000))throw Error();
      const roster=r.players.map((p,i)=>{
        const style=styleOf(p);
        if(!style||!number(p.revision,2147483647)||!valid(p.id)||!number(p.score,1000000)||!number(p.wins,r.rounds))throw Error();
        if(r.rule===TEAM&&(!number(p.side,1)||typeof p.swap!=='boolean'))throw Error();
        return {id:p.id,name:safeName(p.name),host:i===0,score:p.score,wins:p.wins,
          side:p.side,swap:p.swap,ready:!!p.ready,revision:p.revision,...style};
      });
      if(r.rule===TEAM){
        const size=(r.bots+roster.length)/2;
        if(!number(size,4)||size<2||countSide(0,roster)>size||countSide(1,roster)>size)throw Error();
        sideSize=size;
      }
      const me=roster.findIndex(p=>p.id===self);
      if(me<1||roster[0].id!==code||new Set(roster.map(p=>p.id)).size!==roster.length)throw Error();
      if(requested&&roster[me].revision>=requested.revision)requested=null;
      clearTimeout(timer);
      if(phase==='results')pending.push('H');
      players=roster;map=r.map;rule=r.rule;bots=r.bots;rounds=r.rounds;
      status='';phase='room';paint();
    }else if(kind==='S'&&ready()){
      begin(players.findIndex(p=>p.id===self));
    }else if(kind==='W'&&phase==='playing'){
      // Only consume the newest snapshot per rendered frame.
      world=msg;
    }else if(kind==='E'&&phase==='playing'){
      if(world)pending.push(world);
      world='';phase='results';
    }
  }
  function receiveGuest(c,msg){
    const kind=msg[0], data=msg.slice(1);
    let i=players.findIndex(p=>p.id===c.slot);
    if(i<0){
      if(kind!=='J')return;
      if(phase!=='room')return reject(c,'Round underway. Try again when the host returns to the room.');
      if(players.length>=8)return reject(c,'Room full. All eight seats are taken.');
      const join=JSON.parse(data);
      if(typeof join.name!=='string'||(join.style!==null&&!styleOf(join.style)))return reject(c,'Invalid pilot.');
      let nick=safeName(join.name);
      if(players.some(p=>p.name===nick))nick=nick.slice(0,10)+' #'+(players.length+1);
      const seat=pilot(c.slot,nick,players.length,styleOf(join.style));
      if(rule===TEAM)seat.side=smaller();
      players.push(seat);
      sync();return;
    }
    if(kind==='T'&&phase==='room'&&(data==='0'||data==='1')){
      chooseSide(players[i],Number(data));return;
    }
    if(kind==='C'&&phase==='room'){
      const update=JSON.parse(data);
      const style=styleOf(update), p=players[i];
      if(!style||!number(update.revision,2147483647)||update.revision<=p.revision)return;
      if(!sameStyle(p,style))p.ready=false;
      Object.assign(p,style,{revision:update.revision});
      sync();return;
    }
    if(kind==='Y'&&phase==='room'&&!players[i].swap&&players[i].ready!==(data==='1')){
      players[i].ready=data==='1';sync();
    }
    if(kind==='I'&&phase==='playing'&&pending.length<192&&/^[A-Za-z0-9+/=]{1,96}$/.test(data))
      pending.push('I'+i+data);
  }
  function wire(c){
    const id=c.peer.slice(namespace.length), epoch=generation;
    if(!c.peer.startsWith(namespace)||!valid(id)||id===self||wires.has(id)||wires.size>=12||(!host&&id!==code)){
      c.close();return;
    }
    c.slot=id;wires.set(id,c);
    let since=Date.now(),count=0;
    c.on('open',()=>{
      if(generation!==epoch)return;
      if(!host)write(c,'J'+JSON.stringify({name,style:savedStyle}));
    });
    c.on('data',msg=>{
      if(generation!==epoch||wires.get(id)!==c)return;
      if(Date.now()-since>1000){since=Date.now();count=0}
      if(typeof msg!=='string'||msg.length>(host?128:16000)||++count>220)return reject(c,'Invalid game data.');
      if(msg==='L'){drop(c);c.close();return}
      try{if(host)receiveGuest(c,msg);else receiveHost(c,msg)}catch{reject(c,'Room versions differ. Reload the game.')}
    });
    c.on('close',()=>drop(c));c.on('error',()=>drop(c));
    if(host)setTimeout(()=>{
      if(epoch===generation&&wires.get(id)===c&&!players.some(p=>p.id===id))reject(c,'Join timed out.');
    },15000);
  }
  function load(){
    if(window.Peer)return Promise.resolve();
    if(!library)library=new Promise((resolve,reject)=>{
      const urls=['https://cdn.jsdelivr.net/npm/peerjs@1.5.5/dist/peerjs.min.js','https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js'];
      function next(){
        if(!urls.length){library=null;reject(Error());return}
        const el=document.createElement('script');
        let done=false;
        const finish=()=>{
          if(done)return;
          done=true;clearTimeout(limit);
          if(window.Peer)resolve();else {el.remove();next()}
        };
        const limit=setTimeout(finish,6500);
        el.src=urls.shift();el.onload=el.onerror=finish;
        document.head.appendChild(el);
      }
      next();
    });
    return library;
  }
  async function connect(create,who,room){
    name=safeName(who);host=create;self=token();code=host?self:room;
    try{localStorage.setItem('broadside-name',name)}catch{}
    phase='waiting';status=host?'Opening room…':'Finding room…';error='';paint();
    const epoch=++generation;
    timer=setTimeout(()=>shutdown('Connection timed out. Check the code or try another network.'),22000);
    try{
      await load();
      if(epoch!==generation)return;
      const p=peer=new window.Peer(namespace+self,{debug:0});
      p.on('error',e=>{
        if(epoch!==generation)return;
        if(phase==='waiting')shutdown(e.type==='peer-unavailable'?'Room not found. Check the code and that your host is online.':'Could not connect. Try again or switch networks.');
        else if(p.destroyed)shutdown('Room service disconnected. Please try again.');
      });
      p.on('close',()=>{if(epoch===generation)shutdown('Room service closed. Try opening another room.')});
      p.on('disconnected',()=>{
        if(epoch!==generation||p.destroyed)return;
        status='Restoring invitations…';if(phase==='room')paint();
        setTimeout(()=>{if(generation===epoch&&p.disconnected&&!p.destroyed)p.reconnect()},1800);
      });
      p.on('connection',c=>{if(epoch===generation&&host)wire(c);else c.close()});
      p.on('open',()=>{
        if(epoch!==generation)return;
        status='';
        if(phase!=='waiting'){if(phase==='room')paint();return}
        if(host){
          clearTimeout(timer);phase='room';bots=soloBots=sideSize=2;
          players=[pilot(self,name,0,savedStyle)];sync();
        }else wire(p.connect(namespace+code,{serialization:'json',reliable:true}));
      });
    }catch{if(epoch===generation)shutdown('Online play unavailable. Check your connection and try again.')}
  }
  window.partyAction=(action,value)=>{
    if(action==='leave'){shutdown();return}
    if(phase==='home'){
      if(action==='create')connect(true,value);
      if(action==='join'&&valid(value?.code))connect(false,value.name,value.code);
      return;
    }
    if(phase!=='room')return;
    if(action==='side'&&rule===TEAM&&number(value,1)){
      if(host)chooseSide(players[0],value);
      else write(wires.get(code),'T'+value);
      return;
    }
    if(action==='style'){
      const style=styleOf(value);
      const me=players.find(p=>p.id===self);
      if(!style||sameStyle(requested?.style||me,style))return;
      savedStyle=style;
      try{localStorage.setItem('broadside-style',JSON.stringify(style))}catch{}
      if(host){Object.assign(me,style);sync()}
      else{
        requested={style,revision:++sequence};
        write(wires.get(code),'C'+JSON.stringify({...style,revision:sequence}));
        paint();
      }
      return;
    }
    if(!host){
      if(action==='ready')write(wires.get(code),value?'Y1':'Y0');
      return;
    }
    if(action==='kick'&&wires.has(value)){reject(wires.get(value),'The host removed you from the room.');return}
    if(action==='start'&&ready()){broadcast('S');begin(0);return}
    if(action==='map'&&number(value,3))map=value;
    else if(action==='rule'&&number(value,rules.length-1)&&value!==rule){
      if(rule===TEAM)bots=soloBots;
      if(value===TEAM){
        soloBots=bots;
        sideSize=Math.max(2,Math.ceil((players.length+bots)/2));
        players.forEach((p,i)=>{p.side=i%2});
      }
      if(rule===TEAM||value===TEAM)players.forEach(p=>{p.swap=false;p.ready=p.host});
      rule=value;
    }
    else if(action==='sideSize'&&rule===TEAM&&number(value,4)&&value>=Math.max(2,countSide(0),countSide(1)))sideSize=value;
    else if(action==='bots'&&rule!==TEAM&&number(value,8-players.length))bots=value;
    else return;
    sync();
  };
  window.Party={
    show(manual){
      if(!manual&&!code)return 0;
      phase='home';error='';paint();return 1;
    },
    poll(){
      if(pending.length)return pending.shift();
      if(preview){const frame=preview;preview='';return frame}
      const last=world;world='';return last;
    },
    send(msg){
      if(msg==='L'){shutdown();return}
      if(msg==='!'){shutdown('Could not read match data. Update the game and rejoin.');return}
      if(phase!=='playing')return;
      if(!host){if(msg[0]==='I')write(wires.get(code),msg);return}
      if(msg[0]==='W')broadcast(msg,true);
      if(msg[0]==='E'){
        const result=JSON.parse(msg.slice(1));
        // The final snapshot bypasses back pressure and precedes the horn.
        if(result.final)broadcast(result.final);
        broadcast('E');phase='results';rounds++;
        players.forEach((p,i)=>{
          p.score=result.scores[i];
          if((rule===TEAM?p.side:i)===result.winner)p.wins++;
          p.ready=p.host;
        });
        timer=setTimeout(()=>{
          players=players.filter(p=>p.host||wires.has(p.id));
          phase='room';pending=['H'];sync();
        },5000);
      }
    }
  };
})();
