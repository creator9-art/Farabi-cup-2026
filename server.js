// Сервер без зависимостей. Node 18+. Запуск: ADMIN_PASSWORD=секрет node server.js
const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const PORT=process.env.PORT||3000,PW=process.env.ADMIN_PASSWORD;
if(!PW){console.error('Задайте переменную ADMIN_PASSWORD');process.exit(1)}
const FILE=path.join(process.env.DATA_DIR||__dirname,'data.json');
let D={T:{title:'Турнир по дебатам',scoreMin:60,scoreMax:80,teams:[],judges:[],rounds:[]},codes:{},ballots:{}};
try{D=JSON.parse(fs.readFileSync(FILE,'utf8'))}catch(e){}
const persist=()=>fs.writeFileSync(FILE,JSON.stringify(D));
const sessions=new Map(),fails=new Map();
const send=(res,c,o)=>{res.writeHead(c,{'Content-Type':'application/json'});res.end(JSON.stringify(o))};
const eq=(a,b)=>{a=Buffer.from(String(a));b=Buffer.from(String(b));return a.length===b.length&&crypto.timingSafeEqual(a,b)};
const rid=()=>crypto.randomBytes(5).toString('hex');
function stateFor(s){
  const T=D.T;
  if(!s)return{role:null,T:{title:T.title,judges:T.judges.map(j=>({id:j.id,name:j.name}))}};
  if(s.role==='admin')return{role:'admin',T,codes:D.codes,ballots:Object.values(D.ballots)};
  const id=s.judgeId,rounds=T.rounds.map(r=>({...r,rooms:r.rooms.filter(m=>(m.judges||[]).includes(id))}));
  const ids=new Set();rounds.forEach(r=>r.rooms.forEach(m=>{ids.add(m.gov);ids.add(m.opp)}));
  return{role:'judge',judgeId:id,T:{...T,rounds,teams:T.teams.filter(t=>ids.has(t.id)),judges:T.judges.filter(j=>j.id===id)},ballots:Object.values(D.ballots).filter(b=>b.judgeId===id)};
}
http.createServer(async(req,res)=>{
  const u=req.url.split('?')[0];
  if(!u.startsWith('/api/')){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    return res.end(fs.readFileSync(path.join(__dirname,'public','index.html')));
  }
  let body={};
  if(req.method==='POST'||req.method==='PUT'){let s='';for await(const c of req){s+=c;if(s.length>2e6)return send(res,413,{error:'Слишком большой запрос'})}try{body=JSON.parse(s||'{}')}catch(e){}}
  const s=sessions.get((req.headers.authorization||'').slice(7));
  const admin=s&&s.role==='admin',judge=s&&s.role==='judge';
  const ip=req.socket.remoteAddress;
  if(u==='/api/login'&&req.method==='POST'){
    const f=fails.get(ip)||{n:0,t:Date.now()};if(Date.now()-f.t>6e5){f.n=0;f.t=Date.now()}
    if(f.n>=10)return send(res,429,{error:'Слишком много попыток, подождите 10 минут'});
    let sess=null;
    if(body.password!==undefined){if(eq(body.password,PW))sess={role:'admin'}}
    else if(D.codes[body.judgeId]&&eq(String(body.code||'').toLowerCase(),D.codes[body.judgeId]))sess={role:'judge',judgeId:body.judgeId};
    if(!sess){f.n++;fails.set(ip,f);return send(res,401,{error:'Неверный пароль или код'})}
    const t=crypto.randomBytes(24).toString('hex');sessions.set(t,sess);return send(res,200,{token:t});
  }
  if(u==='/api/state')return send(res,200,stateFor(s));
  if(u==='/api/tournament'&&req.method==='PUT'){
    if(!admin)return send(res,401,{error:'Нет доступа'});
    if(!Array.isArray(body.teams)||!Array.isArray(body.rounds))return send(res,400,{error:'Неверные данные'});
    D.T={...D.T,title:String(body.title||D.T.title),scoreMin:+body.scoreMin,scoreMax:+body.scoreMax,teams:body.teams,rounds:body.rounds,active:body.active};
    persist();return send(res,200,{});
  }
  if(u==='/api/judges'&&req.method==='POST'){
    if(!admin)return send(res,401,{error:'Нет доступа'});
    const id=rid();D.T.judges.push({id,name:String(body.name||'').slice(0,100)});
    D.codes[id]=Array.from(crypto.randomBytes(6),x=>'abcdefghjkmnpqrstuvwxyz23456789'[x%31]).join('');
    persist();return send(res,200,{});
  }
  if(u.startsWith('/api/judges/')&&req.method==='DELETE'){
    if(!admin)return send(res,401,{error:'Нет доступа'});
    const id=u.split('/')[3];D.T.judges=D.T.judges.filter(j=>j.id!==id);delete D.codes[id];
    D.T.rounds.forEach(r=>r.rooms.forEach(m=>m.judges=(m.judges||[]).filter(x=>x!==id)));
    for(const j of sessions.keys())if(sessions.get(j).judgeId===id)sessions.delete(j);
    persist();return send(res,200,{});
  }
  if(u==='/api/ballot'&&req.method==='POST'){
    if(!judge)return send(res,401,{error:'Войдите как судья'});
    let room=null,round=null;
    D.T.rounds.forEach(r=>r.rooms.forEach(m=>{if(m.id===body.roomId){room=m;round=r}}));
    if(!room||!(room.judges||[]).includes(s.judgeId))return send(res,403,{error:'Это не ваш рум'});
    const {scoreMin:a,scoreMax:z}=D.T,sc={};
    for(const side of['gov','opp']){
      const n=(D.T.teams.find(t=>t.id===room[side])||{members:[]}).members.length,arr=(body.scores||{})[side];
      if(!Array.isArray(arr)||arr.length!==n||arr.some(v=>typeof v!=='number'||v<a||v>z))return send(res,400,{error:`Баллы должны быть от ${a} до ${z}`});
      sc[side]=arr;
    }
    if(!['gov','opp'].includes(body.winner))return send(res,400,{error:'Выберите победителя'});
    D.ballots[room.id+'_'+s.judgeId]={roomId:room.id,roundId:round.id,judgeId:s.judgeId,scores:sc,winner:body.winner,at:Date.now()};
    persist();return send(res,200,{});
  }
  send(res,404,{error:'Не найдено'});
}).listen(PORT,()=>console.log('Сайт: http://localhost:'+PORT));
