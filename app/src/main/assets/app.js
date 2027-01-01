const $=s=>document.querySelector(s),au=new Audio(),esc=s=>String(s).replace(/[&<>"]/g,c=>'&#'+c.charCodeAt(0)+';');
const load=(k,d)=>{try{return JSON.parse(localStorage['ms_'+k])??d}catch{return d}},save=(k,v)=>{try{localStorage['ms_'+k]=JSON.stringify(v)}catch{}};
let S=[],fav=load('fav',[]),pl=load('pl',[]),recent=load('rec',[]),plays=load('plays',{}),tab='All',page='Home',q='',filter=null,cur=null,queue=[],shuffle=false,repeat=0,ctx,bands=[],gain,vol=1,db;
const appearance=load('appearance',{bg:'#090713',accent:'#9b6cff',cyan:'#65e9ff',text:'#f7f3ff',glassTint:'#bca5ff',button:'#d8c5ff',glass:0,nav:0,mini:0,cards:0,buttons:0,blur:0,saturation:100,shine:0});
function applyAppearance(){const r=document.documentElement.style;r.setProperty('--custom-bg',appearance.bg);r.setProperty('--custom-accent',appearance.accent);r.setProperty('--custom-cyan',appearance.cyan);r.setProperty('--custom-text',appearance.text);r.setProperty('--glass-tint',appearance.glassTint);r.setProperty('--button-color',appearance.button);r.setProperty('--glass-alpha',appearance.glass/100);r.setProperty('--nav-alpha',appearance.nav/100);r.setProperty('--mini-alpha',appearance.mini/100);r.setProperty('--card-alpha',appearance.cards/100);r.setProperty('--button-alpha',appearance.buttons/100);r.setProperty('--glass-blur',appearance.blur+'px');r.setProperty('--glass-saturation',appearance.saturation+'%');r.setProperty('--glass-shine',appearance.shine/100);}

const artCache={}, lyricCache={};
async function lookupArtwork(s){
  if(!s)return null;
  const key=(s.title+'|'+s.artist).toLowerCase();
  if(Object.prototype.hasOwnProperty.call(artCache,key))return artCache[key];
  try{
    const term=encodeURIComponent([s.title,s.artist].filter(Boolean).join(' '));
    const r=await fetch('https://itunes.apple.com/search?term='+term+'&entity=song&limit=5');
    if(!r.ok)throw Error('artwork lookup failed');
    const j=await r.json();
    const hit=(j.results||[]).find(x=>x.artworkUrl100);
    artCache[key]=hit?hit.artworkUrl100.replace('100x100bb','600x600bb'):null;
  }catch{artCache[key]=null}
  return artCache[key];
}
function refreshArtwork(){
  document.querySelectorAll('[data-art-id]').forEach(async el=>{
    const s=song(el.dataset.artId),url=await lookupArtwork(s);
    if(url&&el.isConnected){el.style.backgroundImage=`url("${url}")`;el.classList.add('real-art')}
  });
}
async function getLyrics(s){
  if(!s)return null;
  const key=(s.title+'|'+s.artist).toLowerCase();
  if(Object.prototype.hasOwnProperty.call(lyricCache,key))return lyricCache[key];
  try{
    const r=await fetch('https://api.lyrics.ovh/v1/'+encodeURIComponent(s.artist)+'/'+encodeURIComponent(s.title));
    if(!r.ok)throw Error('lyrics unavailable');
    const j=await r.json();lyricCache[key]=(j.lyrics||'').trim()||null;
  }catch{lyricCache[key]=null}
  return lyricCache[key];
}
async function loadLyrics(id){
  const target=$('#lyrics-text');if(!target)return;
  target.textContent='Finding lyrics…';
  const s=song(id),lyrics=await getLyrics(s);
  if(!target.isConnected||cur!==id)return;
  target.textContent=lyrics||'Lyrics are not available for this track.';
  target.classList.toggle('lyrics-empty',!lyrics);
}
const eqState=load('eqState',{mode:'default',gains:[0,0,0,0,0],bass:0});
function applyEqState(){
  if(!bands.length)return;
  bands.forEach((b,i)=>b.gain.value=eqState.mode==='custom'?(eqState.gains[i]||0):0);
  if(bands[0])bands[0].gain.value=eqState.mode==='custom'?(eqState.gains[0]||0)+(eqState.bass||0):0;
  updateOutputGain();
  save('eqState',eqState);
}
function updateOutputGain(){if(!gain)return;const boost=eqState.mode==='custom'?bands.reduce((sum,b)=>sum+Math.max(0,b.gain.value),0):0;gain.gain.value=vol*Math.pow(10,-boost/20)}
applyAppearance();
const toast=m=>{const t=$('#toast');t.textContent=m;t.className='on';setTimeout(()=>t.className='',2200)};
const song=id=>S.find(s=>s.id===id),fmt=t=>isFinite(t)?`${t/60|0}:${String(t%60|0).padStart(2,'0')}`:'0:00';
const covers={};
function cover(name){if(covers[name])return covers[name];let h=0;for(const x of name)h=(h*31+x.charCodeAt(0))%997;const c=document.createElement('canvas');c.width=c.height=360;const g=c.getContext('2d');
let f=g.createRadialGradient(180,150,10,180,180,260);f.addColorStop(0,'#1d2f52');f.addColorStop(1,'#05070d');g.fillStyle=f;g.fillRect(0,0,360,360);
f=g.createLinearGradient(60,60,300,300);[[0,'#fff'],[.3,'#f1d9a8'],[.55,'#6b4a22'],[.8,'#d4a864'],[1,h%2?'#9fc4e8':'#fff6e4']].forEach(x=>f.addColorStop(...x));g.strokeStyle=f;g.translate(180,180);g.rotate(h%6);g.lineWidth=1.6;g.globalAlpha=.55;
for(let i=0;i<70;i++){const t=i/70*Math.PI;g.beginPath();g.ellipse(Math.cos(t*2)*14,Math.sin(t*2)*14,122+Math.sin(t*2+h)*14,34+Math.abs(Math.sin(t+h%3))*46,t*(h%3===0?2:1),0,7);g.stroke()}
return covers[name]=c.toDataURL('image/jpeg',.85)}
const art=(s,c='')=>`<div class="art ${c}" ${s?.id?`data-art-id="${esc(s.id)}"`:''} style="background-image:url(${cover(s?.album||'MS')})"></div>`;
// Demo loops are synthesized here, so playback works before any import
function demo(i,title,album,root){const r=11025,d=16,n=r*d,v=new DataView(new ArrayBuffer(44+n*2)),w=(o,s)=>[...s].forEach((c,j)=>v.setUint8(o+j,c.charCodeAt(0)));
w(0,'RIFF');v.setUint32(4,36+n*2,true);w(8,'WAVEfmt ');[[16,16,4],[20,1,2],[22,1,2],[24,r,4],[28,r*2,4],[32,2,2],[34,16,2]].forEach(([o,x,b])=>b<4?v.setUint16(o,x,true):v.setUint32(o,x,true));w(36,'data');v.setUint32(40,n*2,true);
const notes=[0,7,12,16,19,16,12,7];for(let k=0;k<n;k++){const t=k/r,st=t*(3+i%3)|0,p=(t*(3+i%3))%1,f=root*2**(notes[(st+i)%8]/12);v.setInt16(44+k*2,(Math.sin(6.283*f*t)*Math.exp(-4*p)*Math.min(1,p*40)*.35+Math.sin(3.1416*root*t)*.15)*32767*Math.min(1,t,d-t),true)}
return{id:'demo'+i,title,album,artist:'MS Demo Loops',dur:d,blob:new Blob([v],{type:'audio/wav'}),added:i}}
S=[['Violet Hour','Glass Tides',220],['Cyan Drift','Glass Tides',246.9],['Lavender Rain','Night Bloom',196],['Deep Orbit','Night Bloom',174.6],['Soft Prism','Refraction',261.6],['Afterglow','Refraction',293.7]].map((a,i)=>demo(i,...a));
// Imported songs are kept in IndexedDB
const store=m=>db.transaction('s',m).objectStore('s');
try{const r=indexedDB.open('msplayer',1);r.onupgradeneeded=()=>r.result.createObjectStore('s',{keyPath:'id'});r.onsuccess=()=>{db=r.result;store('readonly').getAll().onsuccess=e=>{S.push(...e.target.result);render()}}}catch{}
$('#file').onchange=async e=>{let n=0;for(const f of e.target.files){const u=URL.createObjectURL(f),dur=await new Promise(res=>{const a=new Audio(u);a.onloadedmetadata=()=>res(a.duration);a.onerror=()=>res(null)});URL.revokeObjectURL(u);if(dur===null){toast('Can’t play '+f.name);continue}
const p=f.name.replace(/\.\w+$/,'').split(' - '),s={id:'u'+Date.now()+Math.random(),title:p.pop(),artist:p.join(' - ')||'Unknown artist',album:'Imported',dur,blob:f,added:Date.now()};S.push(s);n++;
try{store('readwrite').put(s).onerror=()=>toast('Not saved: storage is full')}catch{toast('Added for this visit only')}}e.target.value='';if(n)toast(`Added ${n} song${n>1?'s':''}`);render()};
function play(id,list){const s=song(id);if(!s)return;if(list)queue=list;if(!queue.includes(id))queue.push(id);cur=id;URL.revokeObjectURL(au.src);au.src=s.streamUrl||s.uri||(s.blob?URL.createObjectURL(s.blob):'');if(!au.src){toast('Audio source unavailable');return}au.play().catch(()=>toast('Tap play to start'));
recent=[id,...recent.filter(x=>x!==id)].slice(0,10);save('rec',recent);plays[id]=(plays[id]||0)+1;save('plays',plays);
if('mediaSession'in navigator)navigator.mediaSession.metadata=new MediaMetadata({title:s.title,artist:s.artist,album:s.album});render();drawNow();refreshArtwork();if(page==='Now Playing')loadLyrics(cur)}
function step(d,auto){if(!cur)return play(S[0].id,S.map(s=>s.id));if(d<0&&au.currentTime>3)return au.currentTime=0;let i=queue.indexOf(cur)+d;
if(shuffle&&queue.length>1){do i=Math.random()*queue.length|0;while(queue[i]===cur)}else if(auto&&i>=queue.length&&!repeat)return;play(queue[(i+queue.length)%queue.length])}
const toggle=()=>!cur?step(1):au.paused?au.play():au.pause();
au.onended=()=>repeat===2?(au.currentTime=0,au.play()):step(1,true);
au.onplay=au.onpause=()=>{$('#now').classList.toggle('playing',!au.paused);document.querySelectorAll('[data-a=toggle]').forEach(b=>b.textContent=au.paused?'▶':'❚❚');if(page==='Now Playing')drawNow()};
au.ontimeupdate=()=>{if($('#seek')){$('#seek').value=au.currentTime/au.duration*100||0;$('#t').textContent=fmt(au.currentTime);$('#d').textContent=fmt(au.duration)}};
if('mediaSession'in navigator)for(const[k,f]of Object.entries({play:toggle,pause:toggle,previoustrack:()=>step(-1),nexttrack:()=>step(1),seekto:e=>au.currentTime=e.seekTime}))try{navigator.mediaSession.setActionHandler(k,f)}catch{}
const btn=(a,label,v='',c='btn',name='')=>`<button class="${c}" data-a="${a}" data-v="${esc(v)}" ${name?`aria-label="${name}"`:''}>${label}</button>`;
const rows=l=>l.length?l.map(s=>`<div class="row"><button data-a="song" data-v="${s.id}">${art(s,'sq')}<span><b>${esc(s.title)}</b><small>${esc(s.artist)}</small></span><small>${fmt(s.dur)}</small></button>${btn('fav',fav.includes(s.id)?'♥':'♡',s.id,'ic'+(fav.includes(s.id)?' on':''),'Favorite')}${btn('add','＋',s.id,'ic','Add to playlist')}</div>`).join(''):'<small>Nothing here yet.</small>';
const cards=(l,a,name,sub,cover)=>`<div class="scroll">${l.map(x=>`<button class="card glass" data-a="${a}" data-v="${esc(x.id??x)}">${art(cover(x),'sq')}<b>${esc(name(x))}</b><small>${esc(sub(x))}</small></button>`).join('')||'<small>Nothing here yet.</small>'}</div>`;
const uniq=k=>[...new Set(S.map(s=>s[k]))],first=(k,v)=>S.find(s=>s[k]===v);
const albums=()=>cards(uniq('album'),'album',x=>x,x=>first('album',x).artist,x=>first('album',x));
const lists=()=>cards(pl,'list',p=>p.name,p=>p.ids.length+' songs',p=>({album:p.name}));
const found=()=>S.filter(s=>(s.title+s.artist+s.album).toLowerCase().includes(q.toLowerCase()));
function body(){let l=found();if(filter){const p=pl.find(p=>p.id===filter.v);l=l.filter(s=>p?p.ids.includes(s.id):s[filter.k]===filter.v);return`<h2>${esc(p?p.name:filter.v)}</h2><p class="line">${btn('all','▶ Play all','','btn pri')}${btn('clear','Back')}${p?btn('delpl','Delete playlist',p.id):''}</p>${rows(l)}`}
if(page==='Explore')return`<h2>Albums</h2>${albums()}<h2>${q?'Results':'All tracks'}</h2>${rows(l)}`;
if(tab==='Albums')return albums();if(tab==='Artists')return uniq('artist').map(a=>`<p class="row">${btn('artist',esc(a),a)}</p>`).join('');
if(tab==='Playlists')return`<p>${btn('newpl','＋ New playlist')}</p><br>${lists()}`;
if(tab==='Favorites')l=l.filter(s=>fav.includes(s.id));if(tab==='Recently added')l=[...l].sort((a,b)=>b.added-a.added);if(tab==='Downloaded')l=l.filter(s=>s.id[0]==='u');return rows(l)}
function nowMarkup(){const s=song(cur);if(!s)return `<div class="np empty-now"><div class="ctl"><span>NOW PLAYING</span>${btn('go','⌂ Dashboard','Home','btn')}</div><div class="empty-disc">♫</div><h1>Nothing playing</h1><p class="muted">Choose a song from your music library.</p>${btn('go','Open Library','Library','btn pri')}</div>`;
return `<div class="np"><div class="ctl"><button class="ic glass" data-a="go" data-v="Home" aria-label="Back to dashboard">⌄</button><span class="eyebrow">NOW PLAYING</span>${btn('queue','☷','','ic glass','Queue')}</div><div class="now-art-wrap">${art(s)}</div><div class="line track-meta"><span><h1>${esc(s.title)}</h1><small>${esc(s.artist)} · ${esc(s.album)}</small></span>${btn('fav',fav.includes(cur)?'♥':'♡',cur,'ic'+(fav.includes(cur)?' on':''),'Favorite')}</div>
<input id="seek" type="range" min="0" max="100" step=".1" value="${au.duration?au.currentTime/au.duration*100:0}" aria-label="Seek"><div class="ctl time-row"><small id="t">${fmt(au.currentTime||0)}</small><small id="d">${fmt(au.duration||s.dur)}</small></div><div class="ctl playback-controls">${btn('shuffle','⇄','','ic'+(shuffle?' on':''),'Shuffle')}${btn('prev','⏮','','ic','Previous')}${btn('toggle',au.paused?'▶':'❚❚','','big','Play or pause')}${btn('next','⏭','','ic','Next')}${btn('repeat',repeat===2?'↻1':'↻','','ic'+(repeat?' on':''),'Repeat')}</div>
<div class="volume-row"> <span>◖</span><input id="vol" type="range" min="0" max="1" step=".01" value="${vol}" aria-label="Volume"><span>◗</span></div><div class="ctl extra-controls">${btn('eq','Equalizer')}${btn('queue','Play queue')}</div><section class="lyrics-glass glass"><div class="lyrics-head"><span class="eyebrow">LYRICS</span><span class="lyrics-pulse">✦</span></div><div id="lyrics-text" class="lyrics-text">Finding lyrics…</div></section></div>`}
function drawNow(){if(page==='Now Playing'){$('#view').innerHTML=nowMarkup();$('#view').className='in';$('#view').classList.toggle('playing',!au.paused)}}
function render(anim){const h=new Date().getHours(),top=[...S].sort((a,b)=>(plays[b.id]||0)-(plays[a.id]||0)).slice(0,4);let o;
if(page==='Home')o=`<div class="top"><span class="brand"><span class="brand-mark">M</span> MS Player</span>${btn('search','⌕','','ic glass','Search music')}${btn('settings','⚙','','ic glass','Appearance settings')}</div><div class="welcome"><span class="eyebrow">YOUR PERSONAL SOUNDSPACE</span><h1>Good ${h<12?'morning':h<17?'afternoon':'evening'}.</h1><small>Find your next favourite sound.</small></div><div class="hero glass">${art(S[0])}<span class="eyebrow">FEATURED COLLECTION</span><h2>Glass Tides</h2><small>Dream in colour · MS Sessions</small>${btn('playalbum','▶ Listen now','Glass Tides','btn pri')}</div><div class="quick-actions">${btn('go','▥ Music library','Library','btn glass')}${btn('import','＋ Import music','','btn glass')}</div><h2>Recently played</h2>${cards(recent.map(song).filter(Boolean),'song',s=>s.title,s=>s.artist,s=>s)}<h2>Trending on this device</h2>${rows(top)}<h2>Albums for your mood</h2>${albums()}<div class="profile-card glass"><img class="me" src="me.jpg" alt="Profile photo"><div><small>MADE WITH MUSIC BY</small><b>Md Sahil</b><a href="https://www.instagram.com/_md__sahil_i/" target="_blank" rel="noopener">@_md__sahil_i ↗</a></div></div>`;
else if(page==='Now Playing')o=nowMarkup();
else o=`<div class="top"><div><span class="eyebrow">YOUR COLLECTION</span><h1>Music Library</h1></div>${btn('import','＋','','ic glass','Import music')}</div><input class="field glass" id="q" type="search" placeholder="Search songs, artists, albums" value="${esc(q)}"><div class="scroll tabs">${['All','Albums','Artists','Playlists','Favorites','Recently added','Downloaded'].map(t=>btn('tab',t,t,'btn'+(t===tab?' on':''))).join('')}</div><div id="body">${body()}</div>`;
$('#view').innerHTML=o;refreshArtwork();if(anim){const v=$('#view');v.className='';v.offsetWidth;v.className='in';scrollTo(0,0)}
const i=['Home','Library','Now Playing'];$('#nav').innerHTML=`<i style="transform:translateX(${i.indexOf(page)*100}%)"></i>`+i.map((p,n)=>btn('go',`<b>${'⌂▥♫'[n]}</b>${p}`,p,p===page?'on':'')).join('');
const s=song(cur),m=$('#mini');if(s){m.style.display='flex';m.innerHTML=`${art(s)}<span data-a="go" data-v="Now Playing"><b>${esc(s.title)}</b><small>${esc(s.artist)}</small></span>${btn('toggle',au.paused?'▶':'❚❚','','ic','Play or pause')}${btn('next','⏭','','ic','Next')}`}else m.style.display='none';
if(page==='Now Playing')$('#view').classList.toggle('playing',!au.paused);refreshArtwork();if(page==='Now Playing'&&cur)loadLyrics(cur)}
const sheet=h=>{$('#sheet').innerHTML=`<div class="glass">${h}<br>${btn('shut','Done')}</div>`;$('#sheet').className='open'};
function appearancePanel(){
const colour=(key,title,desc)=>`<label class="colour-control"><span><b>${title}</b><small>${desc}</small></span><input type="color" id="ap-${key}" value="${appearance[key]}" aria-label="${title}"><code id="hex-${key}">${appearance[key].toUpperCase()}</code></label>`;
const range=(key,title,min,max,unit)=>`<label class="setting-row"><span>${title} <b id="v-${key}">${appearance[key]}${unit}</b></span><input type="range" id="ap-${key}" min="${min}" max="${max}" value="${appearance[key]}"></label>`;
sheet(`<div class="appearance-head"><span class="eyebrow">PERSONALISE YOUR SPACE</span><h2>Liquid Glass Studio</h2><p class="muted">Pick any colour, then fine-tune every glass layer. Changes preview instantly.</p></div>
<div class="studio-section"><h3>Colour wheel · Custom palette</h3><p class="studio-hint">Tap a colour swatch to open your phone's full colour picker.</p>
${colour('bg','Background','Main app background')}
${colour('accent','Primary accent','Active states and purple glow')}
${colour('cyan','Highlight colour','Icons, sliders and cyan details')}
${colour('text','Text colour','Main labels and headings')}
${colour('glassTint','Glass tint','Colour reflected inside glass surfaces')}
${colour('button','Button colour','Primary play and action buttons')}
</div>
<div class="studio-section"><h3>Glass control panel</h3>
${range('glass','Main glass opacity',0,90,'%')}
${range('nav','Bottom navigation opacity',0,90,'%')}
${range('mini','Mini player opacity',0,90,'%')}
${range('cards','Cards opacity',0,90,'%')}
${range('buttons','Buttons opacity',0,90,'%')}
${range('blur','Glass blur',0,60,'px')}
${range('saturation','Glass colour saturation',100,260,'%')}
${range('shine','Reflection strength',0,70,'%')}
</div>
<div class="setting-actions">${btn('resetAppearance','Reset defaults','','btn')}${btn('saveAppearance','Save appearance','','btn pri')}</div>`);
}
function eq(){
 if(!ctx){
  try{ctx=new AudioContext();let n=ctx.createMediaElementSource(au);
   bands=[60,230,910,3600,14000].map((f,i)=>{const b=ctx.createBiquadFilter();b.type=i===0?'lowshelf':i===4?'highshelf':'peaking';b.frequency.value=Math.min(f,ctx.sampleRate/2-100);n.connect(b);return n=b});
   const lim=ctx.createDynamicsCompressor();lim.threshold.value=-1.5;lim.knee.value=12;lim.ratio.value=12;lim.attack.value=0.003;lim.release.value=0.12;gain=ctx.createGain();gain.gain.value=Math.min(0.95,vol);au.volume=1;n.connect(lim).connect(gain).connect(ctx.destination);
  }catch{return toast('Equalizer isn’t supported here')}
 }
 ctx.resume();applyEqState();
 const labels=['60 Hz','230 Hz','910 Hz','3.6 kHz','14 kHz'];
 const controls=()=>labels.map((name,i)=>`<label class="eq-band"><span>${name}</span><b id="eqv${i}">${eqState.gains[i]} dB</b><input type="range" data-b="${i}" min="-12" max="12" step="1" value="${eqState.gains[i]}" ${eqState.mode==='default'?'disabled':''}></label>`).join('');
 sheet(`<div class="eq-panel"><span class="eyebrow">SOUND CONTROL</span><h2>Equalizer</h2><div class="eq-modes">${btn('eqMode','Default','default','btn'+(eqState.mode==='default'?' on':''))}${btn('eqMode','Custom','custom','btn'+(eqState.mode==='custom'?' on':''))}</div><p class="muted">Default keeps natural, flat sound. Custom lets you tune each band and bass.</p><div id="eq-controls">${controls()}</div><label class="eq-band bass-band"><span>Bass Boost</span><b id="bass-value">${eqState.bass} dB</b><input id="bass-boost" type="range" min="0" max="12" step="1" value="${eqState.bass}" ${eqState.mode==='default'?'disabled':''}></label><div class="eq-note">Default mode: flat EQ · Bass Boost off</div></div>`);
}
window.onDeviceMusicScan=function(){
  if(!window.AndroidMusic)return;
  try{
    const tracks=JSON.parse(AndroidMusic.scanAudio()||'[]');
    const known=new Set(S.map(s=>s.id));
    let added=0;
    tracks.forEach(t=>{
      if(known.has(t.id))return;
      S.push({...t,dur:(t.duration||0)/1000,added:Date.now()});
      known.add(t.id);added++;
    });
    render();
    if(added)toast('Found '+added+' device songs');
  }catch(e){toast('Device music scan failed')}
};
const acts={go:v=>{page=v;filter=null;q='';render(1)},search:()=>{acts.go('Library');setTimeout(()=>$('#q')?.focus(),0)},tab:v=>{tab=v;render()},import:()=>$('#file').click(),
song:v=>{play(v,(page==='Library'||filter?[...document.querySelectorAll('#body [data-a=song]')].map(b=>b.dataset.v):S.map(s=>s.id)));acts.open()},open:()=>{page='Now Playing';

render(1);if(cur)loadLyrics(cur)},close:()=>{page='Home';render(1)},
toggle,next:()=>step(1),prev:()=>step(-1),shuffle:()=>{shuffle=!shuffle;drawNow()},repeat:()=>{repeat=(repeat+1)%3;toast(['Repeat off','Repeat all','Repeat one'][repeat]);drawNow()},
fav:v=>{fav=fav.includes(v)?fav.filter(x=>x!==v):[...fav,v];save('fav',fav);render();drawNow();refreshArtwork();if(page==='Now Playing')loadLyrics(cur)},
album:v=>{page='Library';filter={k:'album',v};render(1)},artist:v=>{filter={k:'artist',v};render(1)},list:v=>{page='Library';filter={k:'list',v};render(1)},clear:()=>{filter=null;render(1)},
all:()=>{const b=$('#body [data-a=song]');b?acts.song(b.dataset.v):toast('No songs to play')},playalbum:v=>{const l=S.filter(s=>s.album===v).map(s=>s.id);play(l[0],l);acts.open()},
newpl:v=>sheet(`<h2>New playlist</h2><input class="field" id="pn" placeholder="Playlist name" maxlength="40">${btn('mk','Create playlist',v,'btn pri')}`),
mk:v=>{const name=$('#pn').value.trim();if(!name)return toast('Enter a name');pl.push({id:'p'+Date.now(),name,ids:v?[v]:[]});save('pl',pl);acts.shut();render();toast('Playlist created')},
add:v=>sheet('<h2>Add or remove</h2>'+pl.map(p=>`<p class="row">${btn('put',(p.ids.includes(v)?'✓ ':'')+esc(p.name),p.id+'|'+v)}</p>`).join('')+btn('newpl','＋ New playlist',v)),
put:v=>{const[p,id]=v.split('|'),l=pl.find(x=>x.id===p);l.ids=l.ids.includes(id)?l.ids.filter(x=>x!==id):[...l.ids,id];save('pl',pl);acts.add(id);render()},
delpl:v=>{sheet('<h2>Delete this playlist?</h2>'+btn('delyes','Delete playlist',v,'btn pri'))},delyes:v=>{pl=pl.filter(p=>p.id!==v);save('pl',pl);filter=null;acts.shut();render()},
queue:()=>sheet('<h2>Queue</h2>'+queue.map(song).map(s=>`<p class="row">${btn('jump',(s.id===cur?'♪ ':'')+esc(s.title),s.id)}</p>`).join('')),jump:v=>{play(v);acts.shut()},eqMode:v=>{eqState.mode=v;applyEqState();eq();},settings:appearancePanel,saveAppearance:()=>{save('appearance',appearance);toast('Appearance saved');acts.shut()},resetAppearance:()=>{Object.assign(appearance,{bg:'#090713',accent:'#9b6cff',cyan:'#65e9ff',text:'#f7f3ff',glassTint:'#bca5ff',button:'#d8c5ff',glass:0,nav:0,mini:0,cards:0,buttons:0,blur:0,saturation:100,shine:0});applyAppearance();save('appearance',appearance);appearancePanel();toast('Default look restored')},eq,shut:()=>$('#sheet').className=''};
document.onclick=e=>{const b=e.target.closest('button,.btn');if(b){const r=b.getBoundingClientRect(),i=document.createElement('span');i.className='rip';i.style.cssText=`left:${e.clientX-r.left-6}px;top:${e.clientY-r.top-6}px`;b.append(i);setTimeout(()=>i.remove(),500)}
const a=e.target.closest('[data-a]');if(a)acts[a.dataset.a](a.dataset.v);else if(e.target.id==='sheet')acts.shut()};
document.oninput=e=>{const t=e.target;const ap={'ap-bg':'bg','ap-accent':'accent','ap-cyan':'cyan','ap-text':'text','ap-glassTint':'glassTint','ap-button':'button','ap-glass':'glass','ap-nav':'nav','ap-mini':'mini','ap-cards':'cards','ap-buttons':'buttons','ap-blur':'blur','ap-saturation':'saturation','ap-shine':'shine'};if(ap[t.id]){const k=ap[t.id];appearance[k]=t.type==='range'?+t.value:t.value;applyAppearance();const label=$('#v-'+k);if(label)label.textContent=appearance[k]+(k==='blur'?'px':'%');const hex=$('#hex-'+k);if(hex)hex.textContent=appearance[k].toUpperCase();}if(t.id==='q'){q=t.value;$('#body').innerHTML=body()}if(t.id==='seek'&&au.duration)au.currentTime=t.value/100*au.duration;if(t.id==='vol'){vol=+t.value;gain?updateOutputGain():au.volume=vol}if(t.dataset.b){const i=+t.dataset.b;eqState.gains[i]=+t.value;applyEqState();const v=$('#eqv'+i);if(v)v.textContent=t.value+' dB'}if(t.id==='bass-boost'){eqState.bass=+t.value;applyEqState();$('#bass-value').textContent=t.value+' dB'}};
render(1);
