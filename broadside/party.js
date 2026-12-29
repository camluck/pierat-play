// Private WebRTC star. The room owner is the only simulator. Every other
// connection gets one immutable pilot slot for the duration of a round.
(() => {
  'use strict';
  const maps=['Sunstroke Cay','Tub Trouble','Neon Narrows','Cinder Cove'];
  const rules=['Broadside','Crown Chase','Port Royale'];
  const alphabet='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const token=()=>Array.from(crypto.getRandomValues(new Uint8Array(8)),x=>alphabet[x%32]).join('');
  const safeName=x=>String(x||'').replace(/[<>\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,14)||'Skipper';
  const valid=x=>typeof x==='string'&&/^[A-Z0-9]{8}$/.test(x);
  const number=(x,max)=>Number.isInteger(x)&&x>=0&&x<=max;
  const invite=new URL(location.href).searchParams.get('room')?.toUpperCase();
  const namespace='pierat-broadside-1-';
  let name='', code=valid(invite)?invite:'', self, host=false;
  let peer, generation=0, timer, phase='closed', map=0, rule=0, bots=2, rounds=0;
  let players=[], pending=[], world='', error='', status='', library;
  const wires=new Map();
  try {name=localStorage.getItem('broadside-name')||''}catch{}
  function link(){
    const url=new URL(location.href);
    url.searchParams.delete('mute');
    url.searchParams.set('room',code);
    url.hash='';
    return url.href;
  }
  function ready(){
    return phase==='room'&&players.length+bots>=2&&players.every(p=>p.ready);
  }
  function paint(){
    const view=phase==='playing'||phase==='results'?'closed':phase;
    window.partyRender({view,name,code,link:code?link():'',host,self,error,status,
      maps,rules,map,rule,bots,players:players.map(p=>({...p})),rounds,canStart:ready()});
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
    bots=Math.min(bots,8-players.length);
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
    pending=['S'+JSON.stringify({map,rule,bots,viewer:index,names:players.map(p=>p.name)})];
    paint();
  }
  function receiveHost(c,msg){
    const kind=msg[0], data=msg.slice(1);
    if(kind==='!'){shutdown(data.slice(0,120));return}
    if(kind==='R'&&phase!=='playing'){
      const r=JSON.parse(data);
      if(!Array.isArray(r.players)||!r.players.length||r.players.length>8||
         !number(r.map,3)||!number(r.rule,2)||!number(r.bots,8-r.players.length)||!number(r.rounds,100000))throw Error();
      const roster=r.players.map((p,i)=>{
        if(!valid(p.id)||!number(p.score,1000000)||!number(p.wins,r.rounds))throw Error();
        return {id:p.id,name:safeName(p.name),host:i===0,score:p.score,wins:p.wins,ready:!!p.ready};
      });
      if(roster.findIndex(p=>p.id===self)<1)throw Error();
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
      let pilot=safeName(data);
      if(players.some(p=>p.name===pilot))pilot=pilot.slice(0,10)+' #'+(players.length+1);
      players.push({id:c.slot,name:pilot,host:false,ready:false,wins:0,score:0});
      sync();return;
    }
    if(kind==='Y'&&phase==='room'&&players[i].ready!==(data==='1')){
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
      if(!host)write(c,'J'+name);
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
          clearTimeout(timer);phase='room';bots=2;
          players=[{id:self,name,host:true,ready:true,wins:0,score:0}];sync();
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
    if(!host){
      if(action==='ready')write(wires.get(code),value?'Y1':'Y0');
      return;
    }
    if(action==='kick'&&wires.has(value)){reject(wires.get(value),'The host removed you from the room.');return}
    if(action==='start'&&ready()){broadcast('S');begin(0);return}
    if(action==='map'&&number(value,3))map=value;
    else if(action==='rule'&&number(value,2))rule=value;
    else if(action==='bots'&&number(value,8-players.length))bots=value;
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
        players.forEach((p,i)=>{p.score=result.scores[i];if(i===result.winner)p.wins++;p.ready=p.host});
        timer=setTimeout(()=>{
          players=players.filter(p=>p.host||wires.has(p.id));
          phase='room';pending=['H'];sync();
        },5000);
      }
    }
  };
})();
