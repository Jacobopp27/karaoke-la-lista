/* La Lista — helpers compartidos: fetch, escape, pesos, polling con versión */
(function(){
'use strict';
const URL_API='/api/k';
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pesos=n=>'$'+Number(n||0).toLocaleString('es-CO');

async function req(url,opts){
  let r;
  try{r=await fetch(url,opts)}
  catch(e){const er=new Error('Sin conexión, reintentando…');er.network=true;throw er}
  let d=null;
  try{d=await r.json()}catch(e){}
  if(!r.ok||!d||d.ok===false){
    const er=new Error((d&&d.error)||'Algo salió mal. Intenta de nuevo en un momento.');
    er.status=r.status;er.data=d;er.network=!d;
    throw er;
  }
  return d;
}
// POST: acciones
function api(a,body){
  return req(URL_API,{method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',body:JSON.stringify(Object.assign({a},body||{}))});
}
// GET: estado
function estado(params){
  const q=new URLSearchParams({a:'estado'});
  for(const k in (params||{})){const v=params[k];if(v!==null&&v!==undefined&&v!=='')q.set(k,v)}
  return req(URL_API+'?'+q.toString(),{cache:'no-store'});
}

// aviso discreto de red
let offEl=null;
function offline(on,msg){
  if(!offEl){
    offEl=document.createElement('div');offEl.className='offline';offEl.setAttribute('role','status');
    offEl.hidden=true;document.body.appendChild(offEl);
  }
  if(on)offEl.textContent=msg||'Sin conexión, reintentando…';
  offEl.hidden=!on;
}

/* poll({get(v), render(data), ms, onAuth})
   get recibe la última versión; si responde same:true no se redibuja.
   Pausa con document.hidden. Reintenta en silencio si falla la red. */
function poll(o){
  let v=null,timer=null,busy=false,stopped=false,again=false;
  async function tick(){
    if(stopped)return;
    if(busy){again=true;return}
    busy=true;clearTimeout(timer);
    try{
      const d=await o.get(v);
      offline(false);
      if(!stopped&&!d.same){v=d.v;o.render(d)}
    }catch(e){
      if(e.status===401&&o.onAuth){stopped=true;busy=false;offline(false);o.onAuth(e);return}
      // sin respuesta = red del celular; 5xx = problema del servidor (p. ej. base de datos sin conectar)
      offline(true,e.status>=500?'El servidor tuvo un problema, reintentando…':'Sin conexión, reintentando…');
    }
    busy=false;
    if(stopped)return;
    if(again){again=false;return tick()}
    if(!document.hidden)timer=setTimeout(tick,o.ms||3000);
  }
  function vis(){if(!document.hidden&&!stopped)tick()}
  document.addEventListener('visibilitychange',vis);
  tick();
  return{
    refresh(){tick()},            // pedir ya (p. ej. tras una acción)
    redraw(){v=null;tick()},      // forzar redibujo completo
    stop(){stopped=true;clearTimeout(timer);document.removeEventListener('visibilitychange',vis)}
  };
}

// utilidades de cola (mismas reglas que el servidor)
const espera=(i,hayCantando,minPorCancion)=>(hayCantando?2:0)+i*(minPorCancion||5);
function minDestino(cola,i,bloqueadas,maxSaltos){let t=i;while(t-1>=bloqueadas&&cola[t-1].saltada<maxSaltos)t--;return t}
function setNombre(n){
  const nom=(n&&String(n).trim())||'La Lista';
  const h=document.getElementById('nom');if(h)h.textContent=nom;
  if(document.title!==undefined){
    const suf=document.documentElement.dataset.titulo||'Karaoke';
    document.title=nom+' · '+suf;
  }
}
function ytUrl(c){return 'https://www.youtube.com/results?search_query='+encodeURIComponent(c.titulo+' '+(c.artista||'')+' karaoke')}

window.LL={api,estado,esc,pesos,poll,espera,minDestino,setNombre,ytUrl,offline};
window.api=api;window.estado=estado;window.esc=esc;window.pesos=pesos;
})();
