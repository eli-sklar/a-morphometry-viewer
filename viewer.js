/* A-morphometry — iPad version. Slices 4-6: the FULL marking engine, ported from
   viewer3d_template3.html (the desktop/legacy-file editor) and wired to the GLB
   work package. One engine, one measurement — the numbers must match the desktop
   on every device. PWA shell + op-log + sheet export are this file's own layer. */
'use strict';

/* ================= GLB container (mirror of app/build_workpkg.py) ============= */
function parseGLB(buf){
  const dv=new DataView(buf);
  if(dv.getUint32(0,true)!==0x46546C67||dv.getUint32(4,true)!==2)
    throw new Error('הקובץ אינו קובץ עבודה של התוכנה (GLB).');
  const jlen=dv.getUint32(12,true);
  if(dv.getUint32(16,true)!==0x4E4F534A) throw new Error('מבנה הקובץ פגום (JSON).');
  const json=JSON.parse(new TextDecoder().decode(new Uint8Array(buf,20,jlen)));
  const boff=20+jlen;
  if(dv.getUint32(boff+4,true)!==0x004E4942) throw new Error('מבנה הקובץ פגום (BIN).');
  const bin=new Uint8Array(buf,boff+8,dv.getUint32(boff,true));
  return {json,bin};
}
function bview(g,bin,i,Arr){
  const v=g.json.bufferViews[i];
  const raw=bin.subarray(v.byteOffset,v.byteOffset+v.byteLength);
  if(!Arr) return raw;
  const c=raw.slice();
  return new Arr(c.buffer,0,c.byteLength/Arr.BYTES_PER_ELEMENT);
}
function b64u8(u8){
  let s='';
  for(let i=0;i<u8.length;i+=0x8000)
    s+=String.fromCharCode.apply(null,u8.subarray(i,i+0x8000));
  return btoa(s);
}

/* ================= the recovery copy (327; decision 19's promise, kept) =================
   The op-log this replaced wrote nothing: it expected one shape of entry and was handed
   another, and the error was swallowed. Even mended it held area strokes and tape lines only —
   no counters, rulers, polygons, deletions, layers, design or opacity — and it was never
   emptied by an export. Instead the WHOLE SHEET is kept, the one the export writes and the
   import reads: a second and a half after the last change, in IndexedDB, per work. A crash
   loses at most that second and a half; an export deletes the copy; opening a work whose
   copy differs from what loaded asks whether to restore it (Eli, 26/09: approved). */
let db=null;
const dbReady=new Promise(res=>{
  const r=indexedDB.open('am-ipad',3);
  r.onupgradeneeded=()=>{const d=r.result;
    if(!d.objectStoreNames.contains('snap')) d.createObjectStore('snap');
    if(!d.objectStoreNames.contains('img')) d.createObjectStore('img');   // 332: the tags' photos
    if(d.objectStoreNames.contains('ops')) d.deleteObjectStore('ops');};   // the old log goes
  r.onsuccess=()=>{db=r.result;res();};
  r.onerror=()=>res();
});
let AM=null;
// the recovery copy's name: a work's own, given to it when it opens (engine: AM_KEY) and passed to every path below (the
// coordinator, 25/12: "כל עבודה שומרת תמיד תחת השם שלה"). Read from AM at the moment of a save, a save of a work that was
// still due after another work opened in the same page (1.5 s, and after the cut) went under that other's name. jobKey() is
// left for the QA harness only, which calls these by hand in the work that is open
const jobKeyOf=a=>a?(a.jobId+':'+a.Fo+':'+a.Nsub):'';
const jobKey=()=>jobKeyOf(AM);
function snapPut(sheet,k){ k=k||jobKey();
  if(!db||!k)return;
  try{db.transaction('snap','readwrite').objectStore('snap').put({t:Date.now(),sheet:sheet},k);}catch(_){}
}
function snapDrop(k){ k=k||jobKey();
  if(!db||!k)return;
  try{db.transaction('snap','readwrite').objectStore('snap').delete(k);}catch(_){}
}
// 332: a tag's photo, by its name — kept apart from the recovery copy, which is the whole
// sheet rewritten a second and a half after every change
function imgPut(name,data){
  if(!db)return;
  try{db.transaction('img','readwrite').objectStore('img').put(data,name);}catch(_){}
}
function imgGet(name){
  return new Promise(res=>{
    if(!db)return res(null);
    try{const q=db.transaction('img').objectStore('img').get(name);
      q.onsuccess=()=>res(q.result||null); q.onerror=()=>res(null);}catch(_){res(null);}
  });
}
function snapRead(k){ k=k||jobKey();
  return new Promise(res=>{
    if(!db||!k)return res(null);
    try{const q=db.transaction('snap').objectStore('snap').get(k);
      q.onsuccess=()=>res(q.result||null); q.onerror=()=>res(null);}catch(_){res(null);}
  });
}
/* 751 (6) (Eli: "(א)"): a recovery copy whose restore failed was written over by the next change (snapPut) — the
   changes it held, not yet in a sheet, were gone. It is kept aside now, under its own key, as a list (a second failure
   does not push out the first), and offered again at the next opening of this work (amAsideOffer). */
const asideKey=k=>(k||jobKey())+':loadfail';
function asideRead(k){ k=k||jobKey();
  return new Promise(res=>{
    if(!db||!k)return res([]);
    try{const q=db.transaction('snap').objectStore('snap').get(asideKey(k));
      q.onsuccess=()=>res((q.result&&Array.isArray(q.result.list))?q.result.list:[]); q.onerror=()=>res([]);}catch(_){res([]);}
  });
}
function asideWrite(list,k){ k=k||jobKey();
  return new Promise(res=>{
    if(!db||!k)return res(false);
    try{const tx=db.transaction('snap','readwrite'), st=tx.objectStore('snap');
      if(list.length) st.put({list:list},asideKey(k)); else st.delete(asideKey(k));
      tx.oncomplete=()=>res(true); tx.onerror=tx.onabort=()=>res(false);}catch(_){res(false);}
  });
}
async function asideKeep(sn,why,k){ k=k||jobKey();
  const L=await asideRead(k), s=JSON.stringify(sn.sheet);
  if(!L.some(x=>JSON.stringify(x.sheet)===s)) L.push({t:sn.t,sheet:sn.sheet,why:String(why||'').slice(0,300)});
  return asideWrite(L,k);
}
async function asideDrop(it,k){ k=k||jobKey();
  const s=JSON.stringify(it.sheet);
  return asideWrite((await asideRead(k)).filter(x=>JSON.stringify(x.sheet)!==s),k);
}
// second work (the coordinator 25/12): the copy written AND read back — true only when the write is done (oncomplete) and a
// read finds the stamp it wrote. Before the page is loaded again for another work, nothing less counts as saved
function snapPutW(sheet,k){ k=k||jobKey(); const t=Date.now()+Math.random();
  return new Promise(res=>{
    if(!db||!k) return res(false);
    try{ const tx=db.transaction('snap','readwrite'); tx.objectStore('snap').put({t:t,sheet:sheet},k);
      tx.oncomplete=()=>{ try{ const q=db.transaction('snap').objectStore('snap').get(k);
          q.onsuccess=()=>res(!!(q.result&&q.result.t===t)); q.onerror=()=>res(false); }catch(_){ res(false); } };
      tx.onerror=tx.onabort=()=>res(false); }catch(_){ res(false); }
  });
}
const SNAP_AT={put:snapPut, drop:snapDrop, read:snapRead, aread:asideRead, keep:asideKeep, adrop:asideDrop, putw:snapPutW};   // engine binds each to its work's name
/* second work (the coordinator 25/12, Eli approved): a work file chosen while a work is open was built in the same page — the
   work before kept the pen and the keys, and saved itself under the new one's name. Now the page is loaded again: the file
   waits in a store of its own (not am-ipad: a version before this one never opens it, and am-ipad's version is not raised),
   and the page that comes up takes it, DELETES it, and only then opens it — a file that breaks the opening is not opened again */
const AM_NEXT_DB='am-ipad-next';
function amNextDb(){
  return new Promise(res=>{ let r;
    try{ r=indexedDB.open(AM_NEXT_DB,1); }catch(_){ return res(null); }
    r.onupgradeneeded=()=>{ const d=r.result; if(!d.objectStoreNames.contains('f')) d.createObjectStore('f'); };
    r.onsuccess=()=>res(r.result); r.onerror=()=>res(null); r.onblocked=()=>res(null);
  });
}
// '' when the file is in the store; else the error's name (QuotaExceededError: no room)
function amNextPut(f){
  return f.arrayBuffer().then(buf=>amNextDb().then(d=>new Promise(res=>{
    if(!d) return res('nodb');
    try{ const tx=d.transaction('f','readwrite');
      tx.objectStore('f').put({name:f.name||'',size:f.size,t:Date.now(),buf:buf},'next');
      tx.oncomplete=()=>{ d.close(); res(''); };
      tx.onerror=tx.onabort=()=>{ const e=tx.error; d.close(); res((e&&e.name)||'error'); };
    }catch(ex){ try{ d.close(); }catch(_){} res((ex&&ex.name)||'error'); }
  }))).catch(ex=>(ex&&ex.name)||'error');
}
// the waiting file, taken and deleted in one transaction: resolved only once the delete is done (else null — not opened)
function amNextTake(){
  return amNextDb().then(d=>new Promise(res=>{
    if(!d) return res(null);
    try{ const tx=d.transaction('f','readwrite'), st=tx.objectStore('f'); let got=null;
      const q=st.get('next'); q.onsuccess=()=>{ got=q.result||null; if(got) st.delete('next'); };
      tx.oncomplete=()=>{ d.close(); res(got); };
      tx.onerror=tx.onabort=()=>{ d.close(); res(null); };
    }catch(_){ try{ d.close(); }catch(__){} res(null); }
  }));
}
window.__amNextQA={put:amNextPut, take:amNextTake, db:AM_NEXT_DB};   // QA

/* ================= boot: renderer first, engine wires up per loaded file ====== */
const $=id=>document.getElementById(id);
/* 746 stage 2 (the plan approved 23/11; 766 (1)): every number that leaves the screen goes through the work's s — here
   only. The model and every stored value never change: a length shown is the model's × s, an area × s², a volume × s³
   (d: 1, 2, 3; 0 — a count or an angle, as is). A length a person types is ÷ s on the way in (amSin). AM_S is 1 until the
   screen learns the work's s (the editor: /api/work and after "החל"/"בטל"; the iPad and the viewer: their data); with 1
   every number is what it was, to the bit. The Python twin: units.out / units.inn. Never `scale` — that is the ingest's. */
var AM_S=1;
function amS(v,d){ if(v==null||typeof v!=='number'||!isFinite(v)) return v; const k=(d===undefined)?1:d, s=(typeof AM_S==='number'&&AM_S>0)?AM_S:1;   // a call before the var's line: 1
  if(!k||s===1) return v; return v*Math.pow(s,k); }
function amSin(v,d){ if(v==null||typeof v!=='number'||!isFinite(v)) return v; const k=(d===undefined)?1:d, s=(typeof AM_S==='number'&&AM_S>0)?AM_S:1;
  if(!k||s===1) return v; return v/Math.pow(s,k); }
function amSSet(s){ s=+s; const was=AM_S; AM_S=(s>0&&isFinite(s))?s:1; return AM_S!==was; }   // 746: every number out through s
function amAccShow(t){ const e=document.getElementById('accLine'); if(!e) return;   // 885 (766 (4)/(7)): the package's own line, as written
  if(typeof t==='string'&&t){ e.textContent=t; e.style.display=''; } else { e.textContent=''; e.style.display='none'; } }
/* 726 (Eli, 18/11: "לחיצה אחת = פעולה אחת"): one press of Esc closes ONE thing. A held key repeats, and the repeats of
   the Esc that closed a window went on to whatever was under it (a dialog swallows only the event it sees): to a
   rejection in Ada's review, to an open polygon, to the map's cutting frame; in a tag's card — out of the full photo
   and then out of the card, with what was typed. The repeats of Esc are taken HERE, first of the page's listeners
   (capture, on the window, before any other is registered), and reach no one. A new press closes the next thing. */
window.addEventListener('keydown',function amEscOnce(e){ if((e.key||'')==='Escape'&&e.repeat){ e.preventDefault(); e.stopImmediatePropagation(); } },true);
/*AM_TAGCORE_START*/
/* 332 — tags: a title, a text and a photo on a point of the model (Eli, 28/09). The SAME
   text in the measurement screen, the iPad and the viewer (a gate compares the three), so
   the tag looks and asks the same wherever it is placed, edited or read.
   The label is the ruler's tag — dark, ringed in the layer's colour — with the TITLE and,
   when there is a photo, a camera drawn beside it. No number (Eli: "לא מופיע מספר").
   The card is the program's own dialog window (amAsk): the same frame, colours and buttons. */
const AM_TAG_SIDE=2048, AM_TAG_Q=0.85, AM_TAG_TITLE_MAX=20;
function amTagId(){ return 'g'+Date.now().toString(36)+Math.random().toString(36).slice(2,8); }
// 640: the photos a tag of a sheet names, in their order — `imgs`, or the one `img` of a sheet written before it (a list
// of one). Only names of the tags' folder, each once
function amTagImgsOf(src){
  const raw=(src&&Array.isArray(src.imgs))?src.imgs:((src&&typeof src.img==='string')?[src.img]:[]), out=[];
  for(const n of raw) if(typeof n==='string'&&/^[A-Za-z0-9_-]{1,64}[.]jpg$/.test(n)&&out.indexOf(n)<0) out.push(n);
  return out; }
function amTagShort(t){ t=String(t||'').trim();
  return t.length>AM_TAG_TITLE_MAX ? t.slice(0,AM_TAG_TITLE_MAX-1)+'…' : t; }
function amTagCanvas(title,hex,cam,gold){
  const c=document.createElement('canvas'), H=108, pad=24, camW=cam?72:0;
  const txt='‏'+(amTagShort(title)||'…');
  const t0=c.getContext('2d'); t0.direction='rtl'; t0.font='bold 54px system-ui, Arial, sans-serif';
  const tw=Math.ceil(t0.measureText(txt).width), w=tw+pad*2+camW;
  c.width=w; c.height=H;
  const x=c.getContext('2d'); x.direction='rtl';
  x.fillStyle=gold?'#3a2f16':'rgba(20,18,16,0.92)'; x.strokeStyle=gold?'#ffca3a':(hex||'#b8934a'); x.lineWidth=6;
  const rr=18; x.beginPath(); x.moveTo(rr,3);
  x.arcTo(w-3,3,w-3,H-3,rr); x.arcTo(w-3,H-3,3,H-3,rr); x.arcTo(3,H-3,3,3,rr); x.arcTo(3,3,w-3,3,rr);
  x.closePath(); x.fill(); x.stroke();
  const ink=gold?'#ffca3a':'#f0e6d2';
  x.font='bold 54px system-ui, Arial, sans-serif'; x.fillStyle=ink;
  x.textAlign='center'; x.textBaseline='middle'; x.fillText(txt,camW+pad+tw/2,58);
  if(cam){                      // the camera sits at the END of a Hebrew line: the left
    const cx=pad+24, cy=56; x.strokeStyle=ink; x.lineWidth=5; x.lineJoin='round';
    x.beginPath(); x.moveTo(cx-24,cy-14); x.lineTo(cx-10,cy-14); x.lineTo(cx-5,cy-22); x.lineTo(cx+5,cy-22);
    x.lineTo(cx+10,cy-14); x.lineTo(cx+24,cy-14); x.lineTo(cx+24,cy+20); x.lineTo(cx-24,cy+20); x.closePath(); x.stroke();
    x.beginPath(); x.arc(cx,cy+3,10,0,Math.PI*2); x.stroke();
  }
  return {c:c,w:w,h:H};
}
function amTagTexture(title,hex,cam,gold){
  const k=amTagCanvas(title,hex,cam,gold); const t=new THREE.CanvasTexture(k.c); t.anisotropy=4;
  return {tex:t,aspect:k.w/k.h};
}
function amTagSprite(title,hex,cam){
  const a=amTagTexture(title,hex,cam,false);
  const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:a.tex,transparent:true,depthTest:false,depthWrite:false}));
  sp.userData.aspect=a.aspect; sp.userData.plain=a.tex;
  sp.center.set(0.5,-0.25);               // the label stands ABOVE its point, never on it
  sp.renderOrder=1001; return sp;
}
// A photo is shrunk where it is taken, before it goes anywhere: a phone's 5 MB becomes a
// JPEG of 2048 pixels on its long side, a few hundred KB. The browser turns it upright.
// 378: HEIC by its name, its type, or — when a copy on the way lost both — by its own first
// bytes: an ISO box "ftyp" with one of the HEIF brands
function amTagIsHeic(f){
  if(/[.](heic|heif)$/i.test(f.name||'')||/hei[cf]/i.test(f.type||'')) return Promise.resolve(true);
  if(!f.slice) return Promise.resolve(false);
  return f.slice(0,12).arrayBuffer().then(b=>{ const s=String.fromCharCode.apply(null,new Uint8Array(b));
    return s.slice(4,8)==='ftyp'&&/^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/.test(s.slice(8,12)); })
    .catch(()=>false);
}
function amTagShrink(file){
  return new Promise((res,rej)=>{
    const u=URL.createObjectURL(file), im=new Image();
    im.onload=()=>{ try{
      const s=Math.min(1,AM_TAG_SIDE/Math.max(im.naturalWidth,im.naturalHeight));
      const c=document.createElement('canvas'); c.width=Math.max(1,Math.round(im.naturalWidth*s));
      c.height=Math.max(1,Math.round(im.naturalHeight*s));
      const x=c.getContext('2d'); x.fillStyle='#fff'; x.fillRect(0,0,c.width,c.height);
      x.drawImage(im,0,0,c.width,c.height); URL.revokeObjectURL(u);
      res(c.toDataURL('image/jpeg',AM_TAG_Q)); }catch(e){ URL.revokeObjectURL(u); rej(e); } };
    im.onerror=()=>{ URL.revokeObjectURL(u);
      // 376: an iPhone's HEIC, which the browser on the computer cannot read — the screen's
      // server turns it JPEG (by Windows' own decoder) and it is shrunk as any other photo.
      // The iPad's browser reads HEIC itself and never comes here.
      amTagIsHeic(file).then(h=>{
        if(!h){ rej(new Error('הקובץ אינו תמונה שאפשר לקרוא.')); return; }
        if(typeof amHeicJpeg==='function'){ amHeicJpeg(file).then(j=>amTagShrink(j)).then(res,rej); return; }
        rej(new Error('זו תמונת HEIC, והמסך הזה אינו קורא אותה. אפשר לשמור אותה כ-JPEG או PNG.')); }); };
    im.src=u;
  });
}
/* The card. o = {title, text, imgs (640: the tag's photos in order, each {n: its name, src}), view (read only)}.
   Resolves null on cancel, else {title, text, imgs}: the photos in their order — a name for one the tag
   had, a data URL for one added here. A title is required — it is what the model shows. */
function amTagCard(o){
  o=o||{};
  return new Promise(res=>{
    const S='background:#232019;color:#d8cdb8;border:1px solid #6b5a33;border-radius:2px;';
    const wrap=document.createElement('div');
    wrap.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:2147483000;'
      +'display:flex;align-items:center;justify-content:center;direction:rtl';
    const box=document.createElement('div');
    box.style.cssText='background:#141210;border:2px solid #6b5a33;border-radius:2px;'
      +'padding:20px 24px;color:#d8cdb8;font:15px system-ui,Arial,sans-serif;width:min(460px,92vw);'
      +'max-height:90vh;display:flex;flex-direction:column;gap:10px;box-sizing:border-box;overflow-y:auto;'
      +'box-shadow:inset 0 0 0 3px #141210, inset 0 0 0 4px rgba(184,147,74,.45)';
    const lab=t=>{const l=document.createElement('div'); l.textContent=t; l.style.cssText='font-size:13px;color:#b8934a'; return l;};
    // 640 (Eli, 02/11: "היום אני מוגבל לתמונה אחת בתגית, אני רוצה אפשרות להעלות מספר תמונות לתגית"): the tag's photos, in
    // their order — each {n: its name in the work (null for one added here), src}. The first is the main one; `sel` is
    // the one the card shows large
    const pics=(Array.isArray(o.imgs)?o.imgs:[]).filter(q=>q&&q.src).map(q=>({n:q.n||null,src:q.src}));
    let sel=0, busy=false, btnState=null;   // btnState: the edit card's buttons follow the photo chosen
    const pic=document.createElement('img'); pic.dataset.amPic='1';
    pic.style.cssText='max-width:100%;max-height:38vh;object-fit:contain;display:block;border:1px solid #6b5a33;border-radius:2px';
    // 356 (Eli: "כפתור קטן בפינה של התמונה שפותח אותה על מסך מלא"): the photo on the whole
    // screen, fitted to it; a click on it or Escape returns to the card, which stays open
    const picBox=document.createElement('div'); picBox.style.cssText='position:relative;align-self:center;max-width:100%';
    const full=document.createElement('button'); full.textContent='⛶'; full.title='התמונה במסך מלא';
    full.style.cssText='position:absolute;top:6px;left:6px;width:30px;height:30px;padding:0;font-size:17px;line-height:28px;'
      +'background:rgba(20,18,16,0.85);color:#f0e6d2;border:1px solid #6b5a33;border-radius:2px;cursor:pointer';
    picBox.appendChild(pic); picBox.appendChild(full);
    // 640: under the large photo, the small ones in their order (the first on the right, as the line reads) — the one
    // shown is framed, and beside them "2 מתוך 5". Only when there is more than one: a tag with one photo is as it was
    const strip=document.createElement('div'); strip.dataset.amStrip='1';
    strip.style.cssText='display:flex;gap:6px;flex-wrap:wrap;align-items:center;justify-content:center';
    const count=document.createElement('span'); count.dataset.amCount='1'; count.style.cssText='font-size:13px;color:#b8934a;margin-inline-start:6px';
    let big=null, bigImg=null, bigN=null;
    const bigClose=()=>{ if(big){ big.remove(); big=null; bigImg=null; bigN=null; } };
    const of=()=>(sel+1)+' מתוך '+pics.length;
    const showPic=()=>{ if(sel>=pics.length) sel=Math.max(0,pics.length-1);
      picBox.style.display=pics.length?'':'none'; if(pics.length) pic.src=pics[sel].src;
      strip.textContent=''; strip.style.display=pics.length>1?'':'none';
      if(pics.length>1){ pics.forEach((q,i)=>{ const t=document.createElement('img'); t.src=q.src; t.title='תמונה '+(i+1);
          t.style.cssText='width:54px;height:54px;object-fit:cover;cursor:pointer;border-radius:2px;border:2px solid '+(i===sel?'#ffca3a':'#6b5a33');
          t.onclick=()=>{ sel=i; showPic(); if(btnState) btnState(); }; strip.appendChild(t); });
        count.textContent=of(); strip.appendChild(count); }
      if(big&&bigImg&&pics.length){ bigImg.src=pics[sel].src; if(bigN) bigN.textContent=pics.length>1?of():''; } };
    // the next photo / the one before, around the ring. The line reads from the right: "the next" is to the left
    const step=d=>{ if(pics.length<2) return; sel=(sel+d+pics.length)%pics.length; showPic(); if(btnState) btnState(); };
    full.onclick=e=>{ e.stopPropagation(); if(!pics.length) return;
      big=document.createElement('div');
      big.style.cssText='position:fixed;inset:0;z-index:2147483001;background:rgba(0,0,0,.92);display:flex;'
        +'align-items:center;justify-content:center;cursor:zoom-out';
      bigImg=document.createElement('img'); bigImg.src=pics[sel].src;
      bigImg.style.cssText='max-width:100vw;max-height:100vh;object-fit:contain';
      big.appendChild(bigImg); big.onclick=ev=>{ ev.stopPropagation(); bigClose(); };
      if(pics.length>1){                       // 640: the arrows on the screen, and how far along
        const arrow=(t,side,d,tip)=>{ const b=document.createElement('button'); b.textContent=t; b.title=tip; b.dataset.amStep=String(d);
          b.style.cssText='position:absolute;top:50%;'+side+':14px;transform:translateY(-50%);width:46px;height:64px;padding:0;font-size:26px;'
            +'background:rgba(20,18,16,0.85);color:#f0e6d2;border:1px solid #6b5a33;border-radius:2px;cursor:pointer';
          b.onclick=ev=>{ ev.stopPropagation(); step(d); }; big.appendChild(b); };
        arrow('▸','right',-1,'התמונה הקודמת'); arrow('◂','left',1,'התמונה הבאה');
        bigN=document.createElement('div'); bigN.textContent=of();
        bigN.style.cssText='position:absolute;bottom:14px;left:50%;transform:translateX(-50%);padding:4px 12px;font:14px system-ui,Arial,sans-serif;'
          +'background:rgba(20,18,16,0.85);color:#f0e6d2;border:1px solid #6b5a33;border-radius:2px;direction:rtl';
        big.appendChild(bigN); }
      document.body.appendChild(big); };
    // Keys, the dialog window's rule: Escape closes wherever the focus is, and no key
    // reaches the screen underneath — also when the focus stayed on the model after the
    // click that opened the card (found in the run: Escape did nothing, and a Tab there
    // would have switched the tool under the open card). Typing into the card's own fields
    // still reaches them; it stops at the card on its way up.
    const key=e=>{
      if((e.key||'')==='Escape'&&big){e.preventDefault();e.stopImmediatePropagation();bigClose();return;}   // 356
      // 640: on the whole screen the arrow keys walk the photos — left is the next, right is the one before
      if(big&&((e.key||'')==='ArrowLeft'||(e.key||'')==='ArrowRight')){e.preventDefault();e.stopImmediatePropagation();step((e.key==='ArrowLeft')?1:-1);return;}
      if((e.key||'')==='Escape'){e.preventDefault();e.stopImmediatePropagation();done(null);return;}
      if(!wrap.contains(e.target)){e.preventDefault();e.stopImmediatePropagation();}
    };
    const done=v=>{window.removeEventListener('keydown',key,true);bigClose();wrap.remove();res(v);};
    window.addEventListener('keydown',key,true);
    wrap.addEventListener('keydown',e=>e.stopPropagation());
    wrap.onclick=e=>{if(e.target===wrap)done(null);};
    const row=document.createElement('div'); row.style.cssText='display:flex;gap:8px;flex-wrap:wrap';
    const btn=(t,primary,fn)=>{const b=document.createElement('button'); b.textContent=t;
      b.style.cssText='background:'+(primary?'#b8934a':'#232019')+';color:'+(primary?'#161310':'#d8cdb8')
        +';border:1px solid #6b5a33;border-radius:2px;padding:8px 14px;font-size:14px;cursor:pointer';
      b.onclick=fn; return b;};
    if(o.view){
      const h=document.createElement('div'); h.textContent=o.title||''; h.style.cssText='font-size:18px;font-weight:700;color:#f0e6d2';
      box.appendChild(h);
      if(o.text){const t=document.createElement('div'); t.textContent=o.text; t.style.cssText='line-height:1.6;white-space:pre-wrap'; box.appendChild(t);}
      box.appendChild(picBox); box.appendChild(strip); showPic();
      const close=btn('סגירה',true,()=>done(null)); row.appendChild(close); box.appendChild(row);
      wrap.appendChild(box); document.body.appendChild(wrap); setTimeout(()=>close.focus(),0); return;
    }
    const ti=document.createElement('input'); ti.value=o.title||''; ti.maxLength=80; ti.placeholder='מה יופיע על המודל';
    ti.style.cssText=S+'padding:7px 9px;font:15px system-ui,Arial,sans-serif';
    const tx=document.createElement('textarea'); tx.value=o.text||''; tx.rows=4;
    tx.style.cssText=S+'padding:7px 9px;font:14px system-ui,Arial,sans-serif;resize:vertical';
    // 640: several photos at once; "הסרת התמונה" takes off the one shown; ▸ / ◂ move it toward the first / the last
    const file=document.createElement('input'); file.type='file'; file.accept='image/*,.heic,.heif'; file.multiple=true; file.style.display='none';
    const imgRow=document.createElement('div'); imgRow.style.cssText='display:flex;gap:8px;flex-wrap:wrap;align-items:center';
    const move=d=>{ const j=sel+d; if(j<0||j>=pics.length) return; const q=pics[sel]; pics[sel]=pics[j]; pics[j]=q; sel=j; sync(); };
    const add=btn('הוספת תמונות',false,()=>{ if(!busy) file.click(); }),
          del=btn('הסרת התמונה',false,()=>{ if(busy||!pics.length) return; pics.splice(sel,1); sync(); }),
          fwd=btn('▸',false,()=>move(-1)), back=btn('◂',false,()=>move(1));
    fwd.title='הזזת התמונה קדימה, לכיוון הראשונה'; back.title='הזזת התמונה אחורה';
    const stat=document.createElement('span'); stat.dataset.amStat='1'; stat.style.cssText='font-size:13px;color:#b8934a';
    const warn=document.createElement('div'); warn.style.cssText='font-size:13px;color:#ff595e;display:none;white-space:pre-wrap';
    // what the card gives back: the photos in their order — a name for one the tag had, a data URL for one added here
    const save=btn('שמירה',true,()=>{ const t=ti.value.trim(); if(!t){ti.focus();return;} if(busy) return;
      done({title:t,text:tx.value.trim(),imgs:pics.map(q=>q.n||q.src)}); });
    btnState=()=>{ del.style.display=pics.length?'':'none';
      fwd.style.display=back.style.display=pics.length>1?'':'none';
      fwd.disabled=sel<=0; back.disabled=sel>=pics.length-1; fwd.style.opacity=fwd.disabled?'.4':'1'; back.style.opacity=back.disabled?'.4':'1';
      save.disabled=!ti.value.trim()||busy; save.style.opacity=save.disabled?'.5':'1'; };
    const sync=()=>{ showPic(); btnState(); };
    // 376 · 640: every file in its turn. An HEIC goes to the screen's server and back (amTagShrink), one after the other,
    // and the card says how far it is ("ממיר 2 מתוך 5"). A file that fails does not take the others with it: those that
    // were read are in, and the message names the file and says why
    file.onchange=async()=>{ const fs=Array.from(file.files||[]); file.value=''; if(!fs.length) return;
      warn.style.display='none'; warn.textContent=''; busy=true; sync();
      const heic=[]; for(const f of fs) heic.push(typeof amHeicJpeg==='function'&&await amTagIsHeic(f));
      const nh=heic.filter(Boolean).length, bad=[]; let kh=0;
      for(let i=0;i<fs.length;i++){
        if(heic[i]){ kh++; stat.textContent='ממיר '+kh+' מתוך '+nh; }
        try{ const src=await amTagShrink(fs[i]); pics.push({n:null,src:src}); sel=pics.length-1; showPic(); }
        catch(e){ bad.push((fs[i].name||'קובץ')+': '+((e&&e.message)||e)); } }
      stat.textContent=''; busy=false;
      if(bad.length){ warn.textContent=bad.join('\n'); warn.style.display=''; }
      sync(); };
    ti.oninput=sync;
    ti.onkeydown=e=>{ if(e.key==='Enter'){e.preventDefault(); save.click();} };
    box.appendChild(lab('כותרת')); box.appendChild(ti);
    box.appendChild(lab('טקסט')); box.appendChild(tx);
    imgRow.appendChild(add); imgRow.appendChild(del); imgRow.appendChild(fwd); imgRow.appendChild(back); imgRow.appendChild(stat);
    box.appendChild(imgRow); box.appendChild(file);
    box.appendChild(picBox); box.appendChild(strip); box.appendChild(warn);
    row.appendChild(save); row.appendChild(btn('ביטול',false,()=>done(null))); box.appendChild(row);
    wrap.appendChild(box); document.body.appendChild(wrap); sync();
    setTimeout(()=>ti.focus(),0);
  });
}
/*AM_TAGCORE_END*/

/* ---- THE PROGRAM'S OWN QUESTION (24/09) --------------------------------------------
   Two reasons, both Eli's. "Why not write 'close them all' and 'close only the largest' ON
   the buttons, instead of OK/Cancel and a key in the text?" — the browser's own dialog cannot
   name its buttons. And the night it cost a volume: a native dialog STOPS the page while it
   is open, the heartbeat with it, and after a minute the server concluded the window was
   closed, saved and quit (22:18-22:20). This one lives in the page: every button says what
   it does, the page keeps running, Escape or a click outside is always the answer that
   changes nothing, and no key reaches the screen underneath while it is open. */
var amDialogs=[];   // 570: the windows open now, as they read — Ada's bridge returns them; nothing outside a click closes one,
// but (4א, the coordinator 22/12) the server's own: a question asked again on the same act closes the old window (tag: its pending)
function amAsk(text,buttons,safe,tag){
  return new Promise(res=>{
    const L=(typeof amDialogs!=='undefined')?amDialogs:[];   // a test that lifts amAsk alone has no list beside it
    const rec={text:String(text), buttons:buttons.map(b=>String(b.t))}; L.push(rec);
    if(tag) rec.tag=String(tag);
    const wrap=document.createElement('div');
    wrap.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:2147483000;'
      +'display:flex;align-items:center;justify-content:center;direction:rtl';
    const box=document.createElement('div');
    box.style.cssText='background:#141210;border:2px solid #6b5a33;border-radius:2px;'
      +'padding:22px 26px;color:#d8cdb8;font:15px system-ui,Arial,sans-serif;max-width:480px;'
      +'max-height:88vh;display:flex;flex-direction:column;box-sizing:border-box;'
      +'box-shadow:inset 0 0 0 3px #141210, inset 0 0 0 4px rgba(184,147,74,.45)';
    const q=document.createElement('div');
    // 26/09, Eli: a long list (the islands cleanup) pushed the buttons off the screen, and the
    // window had no scroll — the removal could not be confirmed. The text scrolls inside
    // the window now, and the buttons never leave it.
    q.style.cssText='margin-bottom:16px;line-height:1.7;white-space:pre-line;overflow-y:auto;min-height:0;flex:1 1 auto';
    q.textContent=text;
    const row=document.createElement('div');
    row.style.cssText='display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-start;flex:0 0 auto';
    let focusEl=null;
    const done=v=>{window.removeEventListener('keydown',key,true);wrap.remove();const k=L.indexOf(rec);if(k>=0)L.splice(k,1);res(v);};
    rec.close=()=>done(null);   // 4א: closed by the server — no answer (null)
    function key(e){
      if((e.key||'')==='Escape'){e.preventDefault();done(safe);}
      e.stopImmediatePropagation(); e.stopPropagation();   // nothing reaches the screen underneath
    }
    for(const b of buttons){
      const el=document.createElement('button');
      el.textContent=b.t;
      el.style.cssText='background:'+(b.primary?'#b8934a':'#232019')+';color:'
        +(b.primary?'#161310':'#d8cdb8')+';border:1px solid #6b5a33;border-radius:2px;'
        +'padding:8px 14px;font-size:14px;cursor:pointer';
      el.onclick=()=>done(b.v);
      row.appendChild(el);
      if(b.v===safe) focusEl=el;                 // Enter never does the irreversible thing
    }
    window.addEventListener('keydown',key,true);
    wrap.onclick=e=>{if(e.target===wrap)done(safe);};
    box.appendChild(q); box.appendChild(row); wrap.appendChild(box);
    document.body.appendChild(wrap);
    if(focusEl) setTimeout(()=>focusEl.focus(),0);
  });
}
// a message: one button, and the page runs on underneath it
function amTell(text,label){ return amAsk(text,[{t:label||'הבנתי',v:true,primary:true}],true); }
// the text of a chosen sheet file -> the sheet; a text that cannot be read is said in Hebrew (the browser's own words are English)
function amSheetJson(t){ try{ return JSON.parse(t); }catch(_){ throw new Error('הקובץ אינו גיליון של התוכנה, או שלא הועתק במלואו.'); } }
// the text selected, ready to copy — what the last-resort prompt() did, without stopping
function amCopyBox(text,str){
  return new Promise(res=>{
    const p=amAsk(text,[{t:'סגירה',v:true,primary:true}],true);
    setTimeout(()=>{
      const boxes=document.querySelectorAll('div[style*="2147483000"] > div');
      const box=boxes[boxes.length-1]; if(!box){return;}
      const ta=document.createElement('textarea');
      ta.readOnly=true; ta.value=str;
      ta.style.cssText='width:100%;height:120px;margin-bottom:12px;direction:ltr;font:12px monospace;'
        +'background:#0d0c0a;color:#d8cdb8;border:1px solid #6b5a33';
      box.insertBefore(ta,box.lastChild); ta.focus(); ta.select();
    },0);
    p.then(res);
  });
}
// 496: the start screen's title is the About button — the polar planimeter explained, the viewing core's one text;
// the version line is the one on the start screen. Wired before the renderer, so it opens whatever the device does
function amAboutHtml(){
  // the version line is FETCHED or read from the file's stamp, never typed: it used to be a hand-typed "1.0" while
  // APP_VERSION said 1.1 — two claims, both unverifiable (01/09). Until it is filled it reads "A-morphometry".
  return '\n  <div class="box">'
    +'\n    <button class="x" id="infoClose" title="סגירה">✕</button>'
    +'\n    <p>הפלנימטר הקוטבי הומצא ב־1854 בידי המתמטיקאי השוויצרי יאקוב אמסלר (אך הרעיון קדם לו: הפלנימטר הראשון תוכנן כבר ב־1814 בידי המודד הבווארי יוהאן מרטין הרמן, במנגנון של גלגל המתגלגל על חרוט, ואמסלר הוא שפישט אותו לצורה הקוטבית המעשית בת שתי הזרועות).</p>'
    +'\n    <p>זהו מכשיר מכני קטן שמודד את שטחה של כל צורה — סדירה או אמורפית — פשוט על ידי הובלת חוד המעקב לאורך קו המתאר שלה. הקסם הוא גלגל מדידה יחיד: הוא מתגלגל רק כשהוא נע בניצב לצירו, ומחליק כשהוא נע במקביל אליו — וכך הוא מבצע אינטגרציה מכנית: סיבובו המצטבר פרופורציוני לאינטגרל <span class="math">∮<sub>C</sub> (x&thinsp;dy − y&thinsp;dx)</span> על היקף הצורה.</p>'
    +'\n    <p>בתום הקפה מלאה (נגד כיוון השעון), על פי משפט גרין, <span class="math">∮<sub>C</sub> (x&thinsp;dy − y&thinsp;dx) = ∬<sub>S</sub> 2&thinsp;dx&thinsp;dy = 2S</span> — האינטגרל לאורך גבולה של הצורה נותן פעמיים את שטחה. כיול המכשיר מגלם את קבוע הפרופורציה, כך שהקריאה מוסרת את השטח עצמו.</p>'
    +'\n    <p>תוכנה זו פועלת באופן שונה מהפלנימטר אך מטרתה זהה.</p>'
    +'\n    <p id="verLine" style="color:var(--dim,#8a8272);font-size:12px;margin-top:10px">A-morphometry</p>'
    +'\n  </div>\n';
}
function amAboutCss(){
  // the main screen's rules, as they were there (the page keeps its own .modalWrap rules that shared them)
  return '#infoModal{position:fixed;inset:0;background:rgba(0,0,0,.74);z-index:60;display:none;align-items:center;justify-content:center;padding:24px}'
    +'#infoModal .box{background:var(--panel,#141210);border:2px solid #6b5a33;border-radius:2px;max-width:660px;max-height:82vh;overflow-y:auto;padding:28px 32px;line-height:1.8;color:var(--txt,#d8cdb8);font-size:15px;direction:rtl;text-align:right;'
    +'box-shadow:inset 0 0 0 3px var(--panel,#141210), inset 0 0 0 4px rgba(184,147,74,.45), 0 24px 70px #000c}'
    +'#infoModal .box p{margin:0 0 14px}'
    +'#infoModal .box p:last-child{margin:0}'
    +'#infoModal .x{position:sticky;top:-4px;float:left;background:none;border:0;color:var(--dim,#8a8272);font-size:20px;cursor:pointer;line-height:1;margin:-6px -6px 0 0}'
    +'#infoModal .x:hover{color:var(--txt,#d8cdb8)}'
    +'#infoModal .math{color:var(--amber,#b8934a);font-style:italic;white-space:nowrap;font-size:14.5px;'
    +'direction:ltr;unicode-bidi:isolate;display:inline-block;vertical-align:middle}'
    +'#infoModal .box p b{font-family:var(--serif,"Frank Ruehl CLM","FrankRuehl","David","Narkisim","Times New Roman",serif)}';
}
function amAboutVer(v){
  // the main screen's line, word for word; `what` names a screen that is not the desktop app (the iPad), and a stamp
  // without a commit (the iPad's, a delivered file's — amAboutStamp) says none
  return 'A-morphometry'+(v.what?' · '+v.what:'')+' · גרסה '+(v.version||'?')
    +('sha' in v?' · commit '+(v.sha||'?'):'')+(v.dirty?' (עץ מלוכלך)':'')
    +(v.build_time?(' · נבנה '+v.build_time):'')
    +(v.source==='source'?' · מהמקור':'');
}
function amAboutStamp(){
  // a delivered file carries the stamp of the build that wrote it; a page whose slot was never filled has none. Its line
  // is the version and the build date ONLY — no commit, no tree state, no "from source" (Eli, 07/10: "מאושר"; the app
  // itself, through /api/version, keeps the full line): only those two are taken, whatever the stamp holds
  try{
    const s=JSON.parse(document.getElementById('amStamp').textContent);
    return s&&typeof s==='object'?{version:s.version,build_time:s.build_time}:null;
  }
  catch(e){ return null; }
}
function amAboutMount(btn,ver){
  // ver: a function returning a promise of the stamp (a served page asks /api/version on the first opening, and asks
  // again next time if that failed), the stamp itself, or null (the line stays "A-morphometry")
  if(!btn) return null;
  if(!document.getElementById('amAboutCss')){
    const st=document.createElement('style'); st.id='amAboutCss'; st.textContent=amAboutCss(); document.head.appendChild(st);
  }
  let M=document.getElementById('infoModal');
  if(!M){ M=document.createElement('div'); M.id='infoModal'; document.body.appendChild(M); }
  if(!M.firstElementChild) M.innerHTML=amAboutHtml();
  const close=()=>{M.style.display='none';};
  btn.onclick=()=>{
    M.style.display='flex';
    const el=document.getElementById('verLine'); if(!el||el.dataset.done||!ver) return;
    const put=v=>{ el.dataset.done='1'; el.textContent=amAboutVer(v); };
    if(typeof ver!=='function'){ put(ver); return; }
    try{ ver().then(put).catch(()=>{}); }catch(e){}
  };
  // a title that is not a button (the iPad's) opens it from the keyboard too
  if(btn.tagName!=='BUTTON') btn.addEventListener('keydown',e=>{ if(e.key==='Enter'||e.key===' '){ e.preventDefault(); btn.onclick(); } });
  document.getElementById('infoClose').onclick=close;
  M.onclick=e=>{if(e.target===M)close();};
  // while the box is open Esc is SWALLOWED: it closes the box and reaches none of the page's other Esc handlers (the cut
  // screen's polygon and frame, …) — caught first, on the window in the capture phase (Eli, 07/10: "מאושר"). Closed, the
  // key passes untouched
  window.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||M.style.display!=='flex') return;
    e.preventDefault(); e.stopImmediatePropagation(); close();
  },true);
  return M;
}
// 536 (14/10): viewer.js carries its own version — the page's number (#ver) is index.html's, and the two could part in a
// cache; the About line shows both ("גרסה 47 · קוד 47"), so a gap shows at once
const VIEWER_JS_VER=91;
amAboutMount($('logoBtn'),{what:'צפיין האייפד',version:((($('ver')||{}).textContent||'').replace(/[^0-9.]+/g,'')||'?')+' · קוד '+VIEWER_JS_VER});
/* 520 (Eli, 13/10: "המקלדת חזרה להיות הקטנה (ומעצבנת)" — the notes app's is the large one, a reverse pinch does not help, no
   keyboard is paired, a fresh start keeps it small): a TEMPORARY keyboard check, opened from the About box only (453's
   rule: never on its own at start). Six fields — ours (locked until a finger, 453), the same outside our lock, a textarea,
   a clean document, outside the lock with the page's own lock released, contenteditable — and for each the pointer, the
   lock, the focus and whether the keyboard docked (a docked keyboard shortens visualViewport, a floating one does not).
   "העתק" copies the log for the chat. The version after it takes this out, with the fix. */
(function amKbDiag(){
  const M=document.getElementById('infoModal'); if(!M) return;
  const box=M.querySelector('.box')||M.firstElementChild; if(!box) return;
  const btnCss='background:#232019;color:#d8cdb8;border:1px solid #6b5a33;border-radius:2px;padding:8px 14px;font-size:14px';
  const b=document.createElement('button'); b.id='amKbBtn'; b.textContent='בדיקת מקלדת'; b.style.cssText='margin-top:12px;'+btnCss;
  box.appendChild(b); b.onclick=()=>{ M.style.display='none'; openCheck(); };
  function openCheck(){
    const L=[], vv=window.visualViewport;
    const mm=q=>{ try{ return matchMedia(q).matches?1:0; }catch(_){ return '?'; } };
    L.push('v='+((($('ver')||{}).textContent)||'?')+' code='+VIEWER_JS_VER+' | ua='+navigator.userAgent+' | standalone='+(navigator.standalone?1:0)
      +' display='+(mm('(display-mode: standalone)')?'standalone':'browser')+' | touch='+(navigator.maxTouchPoints||0)
      +' anyFine='+mm('(any-pointer: fine)')+' anyHover='+mm('(any-hover: hover)')
      +' | vv='+(vv?Math.round(vv.height)+'/'+Math.round(vv.offsetTop):'-')+' inner='+innerHeight);
    const W=document.createElement('div'); W.id='amKbCheck';   // 536: the page's touch guard lets it scroll
    W.style.cssText='position:fixed;inset:0;z-index:2147483500;background:#141210;color:#d8cdb8;direction:rtl;overflow:auto;'
      +'padding:14px;font:14px system-ui,Arial,sans-serif;-webkit-user-select:text;user-select:text';
    const head=document.createElement('div'); head.style.cssText='font-weight:600;margin-bottom:6px';
    head.textContent='בדיקת מקלדת — נגיעה באצבע בכל שדה בתורו, לחכות שנייה, לסגור את המקלדת, ובסוף "העתקה"';
    W.appendChild(head);
    const log=document.createElement('pre');
    log.style.cssText='white-space:pre-wrap;direction:ltr;text-align:left;font:11px ui-monospace,Menlo,monospace;background:#1c1915;padding:8px;max-height:30vh;overflow:auto';
    const say=t=>{ L.push(t); log.textContent=L.join('\n'); };
    const row=(label,el)=>{ const d=document.createElement('div'); d.style.cssText='margin:8px 0;display:flex;gap:10px;align-items:center';
      const s=document.createElement('span'); s.textContent=label; s.style.minWidth='10em'; d.appendChild(s); d.appendChild(el); W.appendChild(d); };
    const field=(tag,ph)=>{ const i=document.createElement(tag); if(tag==='input') i.type='text'; else i.rows=2;
      i.placeholder=ph; i.style.cssText='font-size:16px;padding:6px;width:12em'; return i; };
    const shadowed=ph=>{ const h=document.createElement('span'), i=field('input',ph); h.attachShadow({mode:'open'}).appendChild(i); return [h,i]; };
    const watch=(tag,t,before,after)=>{
      let h0=0;
      t.addEventListener('pointerdown',e=>say(tag+': pointerdown type='+e.pointerType+' pressure='+(+e.pressure||0).toFixed(2)+' ro='+(t.readOnly?1:0)),true);
      t.addEventListener('focus',()=>{ if(before) before(); h0=vv?vv.height:innerHeight;
        say(tag+': focus ro='+(t.readOnly?1:0)+' active='+((t.ownerDocument.activeElement===t)?1:0)+' type='+(t.type||t.tagName)
          +' im='+(t.inputMode||'-')+' vv0='+Math.round(h0));
        for(const ms of [300,800]) setTimeout(()=>{ const h=vv?vv.height:innerHeight;
          say(tag+': +'+ms+'ms vv='+Math.round(h)+' off='+(vv?Math.round(vv.offsetTop):'-')+' inner='+innerHeight
            +' -> '+((h0-h>150)?'DOCKED':'floating or none')); },ms); });
      t.addEventListener('blur',()=>{ if(after) after(); say(tag+': blur'); });
      t.addEventListener('keydown',e=>say(tag+': keydown '+e.key),true);
    };
    const a=field('input','א'); row('א · כמו שלנו (נעול עד אצבע)',a); watch('A-ours',a);
    const [hb,bI]=shadowed('ב'); row('ב · בלי הנעילה',hb); watch('B-unlocked',bI);
    const c=field('textarea','ג'); row('ג · תיבת טקסט',c); watch('C-textarea',c);
    const fr=document.createElement('iframe'); fr.style.cssText='width:15em;height:46px;border:1px solid #6b5a33;background:#fff';
    fr.srcdoc='<!doctype html><meta name="viewport" content="width=device-width"><input id="x" type="text" placeholder="ד" style="font-size:16px;padding:6px;width:90%">';
    row('ד · מסמך נקי',fr);
    fr.onload=()=>{ try{ watch('D-clean',fr.contentDocument.getElementById('x')); }catch(e){ say('D-clean: '+e.message); } };
    const [he,eI]=shadowed('ה'); row('ה · בלי נעילת הדף',he);
    const H=document.documentElement, B=document.body, kept=new Map();
    watch('E-pageFree',eI,
      ()=>{ for(const el of [H,B]){ kept.set(el,[el.style.position,el.style.userSelect,el.style.webkitUserSelect]);
              el.style.position='static'; el.style.userSelect='text'; el.style.webkitUserSelect='text'; } },
      ()=>{ for(const [el,k] of kept){ el.style.position=k[0]; el.style.userSelect=k[1]; el.style.webkitUserSelect=k[2]; } kept.clear(); });
    const f=document.createElement('div'); f.contentEditable='true';
    f.style.cssText='min-width:12em;min-height:30px;border:1px solid #6b5a33;padding:6px;font-size:16px;background:#1c1915';
    row('ו · contenteditable',f); watch('F-editable',f);
    W.appendChild(log);
    const bar=document.createElement('div'); bar.style.cssText='display:flex;gap:8px;margin-top:10px';
    const cp=document.createElement('button'), cl=document.createElement('button');
    cp.textContent='העתקה'; cl.textContent='סגירה'; cp.style.cssText=btnCss; cl.style.cssText=btnCss;
    cp.onclick=()=>{ const t=L.join('\n');
      const p=(navigator.clipboard&&navigator.clipboard.writeText)?navigator.clipboard.writeText(t):Promise.reject(new Error('no clipboard'));
      p.then(()=>{ cp.textContent='הועתק ✓'; },()=>{ amCopyBox('להעתקה — לסמן ולהעתיק:',t); }); };
    cl.onclick=()=>W.remove();
    bar.appendChild(cp); bar.appendChild(cl); W.appendChild(bar);
    document.body.appendChild(W); log.textContent=L.join('\n');
  }
})();
const cv=$('cv');
function amGl1(){
  if(typeof THREE==='undefined'||!THREE.Material) return false;
  const P=THREE.Material.prototype;
  if(!P.extensions) P.extensions={derivatives:true};
  return P.extensions.derivatives===true;
}
amGl1();
const renderer=new THREE.WebGLRenderer({canvas:cv,antialias:true});
  // a lost GL context is HEARD, not a silent white canvas (field report 25/08);
  // boot restores the embedded sheet and the op-log, so a reload loses nothing
  renderer.domElement.addEventListener('webglcontextlost',ev=>{
    ev.preventDefault();
    amTell('התצוגה הגרפית אופסה על ידי מערכת ההפעלה (עומס על כרטיס המסך).\n'
         +'העבודה שמורה. העמוד ייטען מחדש וישחזר אותה.','לטעון מחדש').then(()=>location.reload());
  });
renderer.setPixelRatio(Math.min(devicePixelRatio,2));
const scene=new THREE.Scene();
scene.background=new THREE.Color(0x15171a);   // dark working background, as on the
// desktop: the light background belongs to the report stills, not to the marking view
const camera=new THREE.PerspectiveCamera(50,innerWidth/Math.max(1,innerHeight),0.01,1000);
function resize(){renderer.setSize(innerWidth,innerHeight);camera.aspect=innerWidth/Math.max(1,innerHeight);camera.updateProjectionMatrix();}
addEventListener('resize',resize); resize();
// 523 (Eli, 13/10: the iPad warms up with many marks, whatever the model's size): the frame is drawn only when something
// changed, as the measurement screen does (renderUntil) — a finger down, the camera moved since the last frame, or a change
// that asked for it (invalidate) in the last 320 ms. It was drawn every frame, and every frame every fixed-size label was
// scaled again, however still the screen
let amRenderUntil=performance.now()+3500, amDown=0; const amCamLast=new Float64Array(32);
window.amInvalidate=ms=>{ amRenderUntil=Math.max(amRenderUntil,performance.now()+(ms||320)); };
for(const t of ['pointerdown','pointerup','pointercancel'])
  addEventListener(t,()=>{ if(t==='pointerdown') amDown++; else amDown=Math.max(0,amDown-1); window.amInvalidate(); },true);
for(const t of ['wheel','keydown','keyup','input','change','click','resize','orientationchange'])
  addEventListener(t,()=>window.amInvalidate(),{capture:true,passive:true});
document.addEventListener('visibilitychange',()=>{ amDown=0; window.amInvalidate(); });
function amCamMoved(){ camera.updateMatrixWorld(); const a=camera.matrixWorld.elements, b=camera.projectionMatrix.elements; let ch=false;
  for(let i=0;i<16;i++){ if(amCamLast[i]!==a[i]){ amCamLast[i]=a[i]; ch=true; } if(amCamLast[16+i]!==b[i]){ amCamLast[16+i]=b[i]; ch=true; } }
  return ch; }
const AXV=[new THREE.Vector3(1,0,0),new THREE.Vector3(0,1,0),new THREE.Vector3(0,0,1)];
function concaveSpike(len,rad){          // lathe spike, concave sides, tip at +Y
  const prof=[];for(let i=0;i<=10;i++){const t=i/10;prof.push(new THREE.Vector2(rad*Math.pow(1-t,1.55),len*t));}
  return new THREE.LatheGeometry(prof,20);
}
function boxEdges(h,size,col){   // 721: col — the edges' colour (the display crop's); none — the frame's gold
  const mn={x:-h.x,y:-h.y,z:-h.z},mx={x:h.x,y:h.y,z:h.z};
  const c=[[mn.x,mn.y,mn.z],[mx.x,mn.y,mn.z],[mx.x,mx.y,mn.z],[mn.x,mx.y,mn.z],
           [mn.x,mn.y,mx.z],[mx.x,mn.y,mx.z],[mx.x,mx.y,mx.z],[mn.x,mx.y,mx.z]];
  const E=[[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
  const pts=[];for(const [a,b] of E){pts.push(...c[a],...c[b]);}
  const g=new THREE.BufferGeometry();g.setAttribute('position',new THREE.Float32BufferAttribute(pts,3));
  const dash=size*0.05;
  const m=new THREE.LineDashedMaterial({color:(col===undefined)?0xb8934a:col,dashSize:dash,gapSize:dash*0.6,linewidth:2,transparent:true,opacity:0.95});
  const ls=new THREE.LineSegments(g,m);ls.computeLineDistances();return ls;
}
// the frame of `box` as a group (placed and turned like the box) and its handles, for the
// caller to add to its scene; `rotAxes` — the box axes it may turn about (since 473/6 both
// screens give all three: the map's box tilts too)
// 721: `look` — another screen's colours for the same frame: {edge, spike, arc, rose}; none — the frame's own
// 997 (5): `hsize` — the handles' own size (amFrameHsize: relative to the box); none — `size`, as before. The handles carry
// userData.amH, and amFrameFit scales them to a new hsize in place when the view moves
// 997 (4), Eli 02/12: "כתום עם מסגרת כהה" — the outline dark slate on every frame (each keeps its own fills); its width a
// part of hs, and a part of that on the centre's thin arrows (AM_FRAME_LINE_THIN) so it does not swallow their colour
const AM_FRAME_LINE=0x263238, AM_FRAME_LINE_W=0.07, AM_FRAME_LINE_THIN=0.4;
// The iPad crop fix (3ב, 14/12): `fat` (a finger) — each face's spike gets an invisible grab ball along it, as the arcs
// have: the spike narrows to its tip and, seen along its axis, is a small disc. None — the frame as before (the mouse)
function amFrameGroup(box,size,rotAxes,look,hsize,fat){
  const group=new THREE.Group(),handles=[];
  group.position.copy(box.c);group.quaternion.copy(box.q);
  group.add(boxEdges(box.h,size,look?look.edge:undefined));
  const HS=(hsize>0&&isFinite(hsize))?hsize:size; group.userData.amHs0=HS;
  const hs=HS*0.05, up=new THREE.Vector3(0,1,0);
  const LK=look||{}, gold=(LK.spike!==undefined)?LK.spike:0xb8934a, green=(LK.arc!==undefined)?LK.arc:0x38b000,
        rose=(LK.rose!==undefined)?LK.rose:0x38b000, blue=0x0d47a1;   // --amber --rep --acc (292)
  // 997 (4): every visible handle gets an outline — a shell a little larger, drawn on its back side just before the handle,
  // so only its rim shows around it; the same width on every part (ow). The handles are coloured on both sides, so an open
  // end (the spike's base, an arc's end) shows the handle's colour and not the shell's inside. look.line — another colour
  const OUT=(LK.line!==undefined)?LK.line:AM_FRAME_LINE, ow=hs*AM_FRAME_LINE_W, SIDE=(OUT===null)?THREE.FrontSide:THREE.DoubleSide;
  const shell=(o,geo,dy,rz)=>{ if(OUT===null) return;
    const m=new THREE.Mesh(geo,new THREE.MeshBasicMaterial({color:OUT,side:THREE.BackSide,depthTest:false,transparent:true,opacity:0.95}));
    if(dy) m.position.y=dy; if(rz) m.rotation.z=rz; m.renderOrder=998; m.userData.amLine=true; o.add(m); };
  const faces=[[0,1],[0,-1],[1,1],[1,-1],[2,1],[2,-1]];
  for(const [axis,sign] of faces){
    const p=new THREE.Vector3();p.setComponent(axis,sign*box.h.getComponent(axis));
    const spike=new THREE.Mesh(concaveSpike(hs*1.7,hs*0.5),
      new THREE.MeshBasicMaterial({color:gold,depthTest:false,transparent:true,opacity:0.95,side:SIDE}));
    shell(spike,concaveSpike(hs*1.7+2*ow,hs*0.5+ow),-ow);
    const dir=AXV[axis].clone().multiplyScalar(sign);
    spike.quaternion.setFromUnitVectors(up,dir);spike.position.copy(p);
    spike.renderOrder=999;spike.userData={axis,sign,amH:true};group.add(spike);handles.push(spike);
    if(fat){ // its centre on the spike's middle, laid in the spike's own frame — scaled with it about the face (amFrameFit)
      const g=new THREE.SphereGeometry(hs*0.85,8,6); g.translate(0,hs*0.85,0);
      const grab3=new THREE.Mesh(g,new THREE.MeshBasicMaterial({visible:false}));
      grab3.quaternion.copy(spike.quaternion);grab3.position.copy(p);grab3.userData={axis,sign,amH:true};
      group.add(grab3);handles.push(grab3); }
  }
  // rotation grabbers (round 5, reference UX): a green ARC at every edge midpoint,
  // curling around the edge; dragging spins the box about the axis PARALLEL to that
  // edge, and a full rotation ring appears for the duration of the drag
  // right-handed basis per edge axis, so the torus plane and the outward angle are
  // exact: the arc is CENTRED on the outward diagonal and curls around its edge
  const PAIRS=[[1,2],[2,0],[0,1]];
  const ARCLEN=1.2;
  for(const ax of rotAxes){
    const [u,v]=PAIRS[ax];
    for(const su of [1,-1]) for(const sv of [1,-1]){
      const p=new THREE.Vector3();
      p.setComponent(u,su*box.h.getComponent(u));
      p.setComponent(v,sv*box.h.getComponent(v));
      const arc=new THREE.Mesh(new THREE.TorusGeometry(hs*0.85,hs*0.10,8,20,ARCLEN),
        new THREE.MeshBasicMaterial({color:green,depthTest:false,transparent:true,opacity:0.95,side:SIDE}));
      { const da=ow/(hs*0.85); shell(arc,new THREE.TorusGeometry(hs*0.85,hs*0.10+ow,8,20,ARCLEN+2*da),0,-da); }
      arc.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(AXV[u],AXV[v],AXV[ax]));
      // the arc is centred on the TRUE 45° outward diagonal — signs only. Weighting the
      // angle by the box half-extents skewed every arc toward the long axis on an
      // elongated box (user report 12/08: "not random, but not arranged right") —
      // on the 5:1 wall the arcs collapsed to ~11° instead of 45°.
      arc.rotateZ(Math.atan2(sv,su)-ARCLEN/2);
      arc.position.copy(p);arc.renderOrder=999;arc.userData={rot:true,axis:ax,amH:true};
      group.add(arc);handles.push(arc);
      // an invisible fatter grab collider, so a finger can actually catch the arc
      const grab2=new THREE.Mesh(new THREE.SphereGeometry(hs*0.7,8,6),
        new THREE.MeshBasicMaterial({visible:false}));
      grab2.position.copy(p);grab2.userData={rot:true,axis:ax,amH:true};
      group.add(grab2);handles.push(grab2);
    }
  }
  // center: 6 arrows radiating in all axes (green) + invisible grab sphere
  const cg=new THREE.Group(); cg.userData.amH=true;
  const al=hs*1.0;
  for(const s of [1,-1]) for(let ax=0;ax<3;ax++){
    const dir=AXV[ax].clone().multiplyScalar(s);
    const stem=new THREE.Mesh(new THREE.CylinderGeometry(hs*0.09,hs*0.09,al*0.7,10),
      new THREE.MeshBasicMaterial({color:rose,depthTest:false,transparent:true,opacity:0.85}));
    { const t=ow*AM_FRAME_LINE_THIN; shell(stem,new THREE.CylinderGeometry(hs*0.09+t,hs*0.09+t,al*0.7,10)); }
    /* 997: drawn after its outline (998), as the spikes and arcs are - else the dark shell covers it */ stem.renderOrder=999;
    stem.quaternion.setFromUnitVectors(up,dir);stem.position.copy(dir.clone().multiplyScalar(al*0.35));cg.add(stem);
    const head=new THREE.Mesh(concaveSpike(al*0.5,hs*0.30),
      new THREE.MeshBasicMaterial({color:rose,depthTest:false,transparent:true,opacity:0.95,side:SIDE}));
    { const t=ow*AM_FRAME_LINE_THIN; shell(head,concaveSpike(al*0.5+2*t,hs*0.30+t),-t); }
    head.renderOrder=999; head.quaternion.setFromUnitVectors(up,dir);head.position.copy(dir.clone().multiplyScalar(al*0.72));cg.add(head);
  }
  const grab=new THREE.Mesh(new THREE.SphereGeometry(hs*0.95,12,10),
    new THREE.MeshBasicMaterial({visible:false}));grab.userData={center:true};cg.add(grab);handles.push(grab);
  group.add(cg);
  return {group,handles};
}
/* 997 (5), Eli 02/12: "הידיות לפעמים מאוד קטנות ... הגודל שלהן צריך להיות ביחס לתיבה ולא גודל מוחלט". The spike is half the
   box's mean half-size, held at the depth of the box's centre between 20 and 90 pixels (a finger or a pen: 44–120) — so a
   box far behind the turning point, or a big box near the eye, has handles one can take. -> amFrameGroup's hsize (the
   spike is 0.085 of it). The camera given; the canvas's height from the renderer. */
const AM_FRAME_SPIKE_K=0.5, AM_FRAME_PX_MOUSE=[20,90], AM_FRAME_PX_FINGER=[44,120];
function amFrameWppAt(c,camera){
  const cv=(typeof renderer!=='undefined'&&renderer&&renderer.domElement)?renderer.domElement:null;
  const H=Math.max(1,(cv&&cv.clientHeight)||window.innerHeight||1);
  if(camera.isOrthographicCamera) return (camera.top-camera.bottom)/Math.max(1e-9,camera.zoom)/H;
  camera.updateMatrixWorld(); const e=camera.matrixWorld.elements;
  const d=-((c.x-e[12])*e[8]+(c.y-e[13])*e[9]+(c.z-e[14])*e[10]);      // the depth along the line of sight
  return 2*Math.max(d,1e-6)*Math.tan(camera.fov*Math.PI/360)/H; }
function amFrameHsize(box,camera,finger){
  const hm=(Math.abs(box.h.x)+Math.abs(box.h.y)+Math.abs(box.h.z))/3; let L=AM_FRAME_SPIKE_K*hm;
  const w=amFrameWppAt(box.c,camera), P=finger?AM_FRAME_PX_FINGER:AM_FRAME_PX_MOUSE;
  if(w>0&&isFinite(w)) L=Math.min(P[1]*w,Math.max(P[0]*w,L));
  return Math.max(1e-6,L/0.085); }
// a drawn frame's handles to `hsize` in place (the view moved): each handle scaled about its own place, nothing rebuilt
function amFrameFit(group,hsize){ const s0=group&&group.userData.amHs0; if(!s0||!(hsize>0)) return;
  const k=hsize/s0; if(Math.abs(k-(group.userData.amK||1))<1e-3) return; group.userData.amK=k;
  group.traverse(o=>{ if(o.userData&&o.userData.amH) o.scale.setScalar(k); }); }
// the handle under the ray (already set from the press), or null — one raycast, at the press only.
// 732 א (the coordinator, 20/11): when the ray meets several handles — the centre first, then a face's spike, then a turning
// arc; among the same kind the nearest. Seen face on (a window's own view) the depth edges' arcs fall on the side spikes
// and the front spike on the centre, and the nearest would have been the wrong one
// The iPad crop fix (3א, 14/12; the coordinator: "הידית הקרובה ביותר לנגיעה. עדיפות קבועה רק כשיש תיקו"): `near` (a finger)
// — among the handles the ray meets, the one whose middle is nearest the press on the screen (the angle off the ray); the
// order above only between handles within AM_FRAME_TIE of each other (about 3 pixels: a spike seen end on, over the
// centre). The centre's ball grows with the handles, not with the box: on a box small on the screen it covered the spikes
// and a press meant to stretch moved the whole box. None — as before (the mouse)
const AM_FRAME_TIE=0.003;
function amFrameHit(ray,handles,near){const h=ray.intersectObjects(handles,false);if(!h.length)return null;
  const rank=o=>{const u=o.userData||{};return u.center?0:(u.rot?2:1);};let b=h[0];
  if(!near){for(const x of h)if(rank(x.object)<rank(b.object))b=x;return b.object;}
  const o0=ray.ray.origin, d=ray.ray.direction, v=new THREE.Vector3(), memo=new Map();
  const off=o=>{ if(memo.has(o)) return memo.get(o); const g=o.geometry; if(!g.boundingSphere) g.computeBoundingSphere();
    o.updateWorldMatrix(true,false); o.localToWorld(v.copy(g.boundingSphere.center)).sub(o0);
    const t=Math.max(1e-9,v.dot(d)), a=Math.sqrt(Math.max(0,v.lengthSq()-t*t))/t; memo.set(o,a); return a; };
  let ba=off(b.object);
  for(const x of h){ const a=off(x.object);
    if(a<ba-AM_FRAME_TIE||(Math.abs(a-ba)<=AM_FRAME_TIE&&rank(x.object)<rank(b.object))){ b=x; ba=a; } }
  return b.object;}
// a press on handle h (the ray already set from it): the drag's state. A turn shows its full
// ring in `scene` for the duration of the drag — the caller removes boxDrag.ring at the release
function amFrameStart(h,ray,camera,box,scene,size,look){
  const n=camera.getWorldDirection(new THREE.Vector3()).clone();
  const wp=h.getWorldPosition(new THREE.Vector3());
  const plane=new THREE.Plane().setFromNormalAndCoplanarPoint(n,wp);
  const p0=new THREE.Vector3();ray.ray.intersectPlane(plane,p0);
  if(h.userData.center){return {center:true,plane,start:p0,cStart:box.c.clone()};}
  if(h.userData.rot){
    // rotate about the box axis PARALLEL to the grabbed edge (round 5 reference)
    const ax=h.userData.axis;
    const axisW=AXV[ax].clone().applyQuaternion(box.q).normalize();
    const rotPlane=new THREE.Plane().setFromNormalAndCoplanarPoint(axisW,box.c.clone());
    const r0=new THREE.Vector3();ray.ray.intersectPlane(rotPlane,r0);
    // the full rotation ring, shown for the duration of the drag
    const [u,v]=[[1,2],[0,2],[0,1]][ax];
    const R=Math.hypot(box.h.getComponent(u),box.h.getComponent(v))*1.25;
    const ring=new THREE.Mesh(new THREE.TorusGeometry(R,size*0.006,8,96),
      new THREE.MeshBasicMaterial({color:(look&&look.arc!==undefined)?look.arc:0x38b000,depthTest:false,transparent:true,opacity:0.9}));
    ring.quaternion.setFromUnitVectors(new THREE.Vector3(0,0,1),axisW);
    ring.position.copy(box.c);ring.renderOrder=998;scene.add(ring);
    return {rot:true,axisW,rotPlane,v0:r0.clone().sub(box.c),qStart:box.q.clone(),ring};
  }
  const axis=h.userData.axis,sign=h.userData.sign;
  return {axis,sign,plane,start:p0,hStart:box.h.getComponent(axis),cStart:box.c.clone()};}
// the drag moves (the ray set from the pointer): `box` changes in place and done() follows;
// a ray that misses the drag's plane changes nothing
function amFrameMove(boxDrag,ray,box,size,done){
  if(boxDrag.rot){
    const p=new THREE.Vector3();if(!ray.ray.intersectPlane(boxDrag.rotPlane,p))return;
    const v1=p.clone().sub(box.c);
    if(v1.lengthSq()<1e-10||boxDrag.v0.lengthSq()<1e-10)return;
    const ang=Math.atan2(boxDrag.v0.clone().cross(v1).dot(boxDrag.axisW),boxDrag.v0.dot(v1));
    box.q.copy(new THREE.Quaternion().setFromAxisAngle(boxDrag.axisW,ang).multiply(boxDrag.qStart));
    done();return;}
  const p=new THREE.Vector3();if(!ray.ray.intersectPlane(boxDrag.plane,p))return;
  if(boxDrag.center){const d=p.clone().sub(boxDrag.start);
    box.c.copy(boxDrag.cStart).add(d);done();return;}
  // resize one face along the box's OWN axis: half-size grows by delta/2 and the
  // centre shifts with it, so the opposite face stays put
  const dirW=AXV[boxDrag.axis].clone().applyQuaternion(box.q).multiplyScalar(boxDrag.sign);
  const delta=p.clone().sub(boxDrag.start).dot(dirW);
  const eps=size*0.01;
  const nh=Math.max(eps,boxDrag.hStart+delta/2);
  const grow=nh-boxDrag.hStart;
  box.h.setComponent(boxDrag.axis,nh);
  box.c.copy(boxDrag.cStart).addScaledVector(dirW,grow);
  done();}
// 997 (4א): the point where `ray` meets the drag's own plane (the turning plane for an arc) -> out, or null
function amFrameAt(boxDrag,ray,out){ return ray.ray.intersectPlane(boxDrag.rot?boxDrag.rotPlane:boxDrag.plane,out); }
// 997 (4א): the view moved under a drag (a zoom) — the pointer, still, now meets the plane at b instead of a. The drag's start
// moves with it (an arc: its first arm turns by the same angle), so the next move at the same pixel leaves the box as it is
function amFrameRebase(boxDrag,box,a,b){
  if(boxDrag.rot){ const u=a.clone().sub(box.c), v=b.clone().sub(box.c);
    if(u.lengthSq()<1e-12||v.lengthSq()<1e-12) return;
    boxDrag.v0.applyAxisAngle(boxDrag.axisW,Math.atan2(u.clone().cross(v).dot(boxDrag.axisW),u.dot(v))); return; }
  boxDrag.start.add(b.clone().sub(a)); }
/* 739 (5ה), Eli 19/11: "מאשר את ההמלצה ומבקש להכיל אותה על כל התיבות בכל המסכים" — a press on a handle CHOOSES it (it
   is lit, and stays chosen after the release); Shift+arrow moves it 1 cm, Shift+Ctrl+arrow 1 mm — on every box of this
   frame, in every screen. With no handle chosen the arrows stay as they were (483).
   What a step does, by the handle (732 א, approved by the coordinator 20/11):
   - a face's spike: the face moves along its own axis; the arrow that points the way the face's outward direction runs
     on the screen grows the box, the opposite one shrinks it; when that axis points almost at the eye (its picture on the
     screen shorter than 0.3 of its length), up and right grow. The opposite face stays put (as a drag).
   - the centre: along the box's axis whose picture on the screen runs most nearly with the arrow; Shift+PageUp /
     Shift+PageDown along the box's axis nearest the line of sight — away from the eye / toward it (the six directions).
   - a turning arc: 1° (Shift) or 0.1° (Shift+Ctrl) about its axis; right and up turn the positive way.
   A screen registers each of its boxes once: amFrameReg(name, {box, handles, apply, minH}) — box() the box now (or null:
   nothing to move), handles() the handles drawn now, apply(fn) runs fn(box) — the change — and then everything the
   screen does after a drag of that box (redraw, its readers, its save, its history). A press on a handle tells it
   (amFrameChoose); any other press, Esc (which then goes on to do what it did), or the box gone, unchoose it. A screen that redraws its frame calls
   amFrameLight(name) so the chosen handle is lit in the new drawing. */
var amFrameRegs={}, amFrameSel=null, amFrameKeysWired=false;
const AM_FRAME_STEP=0.01, AM_FRAME_FINE=0.001, AM_FRAME_DEG=1, AM_FRAME_DEG_FINE=0.1, AM_FRAME_LIT=0xffffff;
function amFrameReg(name,R){ amFrameRegs[name]=R; amFrameKeysOn(); }
// 997 (5): before a picture — every registered box's handles to their size in the view now (R.fit; one without — as it was)
function amFrameFitAll(){ for(const k in amFrameRegs){ const R=amFrameRegs[k]; if(R&&typeof R.fit==='function') R.fit(); } }
// what a handle is, kept as words (the frame is drawn anew at every change, so the object itself does not last)
function amFrameKind(h){ const u=(h&&h.userData)||{};
  if(u.center) return {center:true}; if(u.rot) return {rot:true, axis:u.axis}; if(u.axis!==undefined) return {axis:u.axis, sign:u.sign}; return null; }
function amFrameSame(a,b){ return !!a&&!!b&&!!a.center===!!b.center&&!!a.rot===!!b.rot&&a.axis===b.axis&&a.sign===b.sign; }
function amFrameChoose(name,h){ const k=amFrameKind(h); const was=amFrameSel; amFrameSel=k?{reg:name, k:k}:null;
  if(was&&was.reg!==name) amFrameLight(was.reg); amFrameLight(name); }
function amFrameUnchoose(){ const was=amFrameSel; amFrameSel=null; if(was) amFrameLight(was.reg); }
// the chosen handle lit (white) in the frame drawn now; the others in their own colours
function amFrameLight(name){ const R=amFrameRegs[name]; if(!R) return; const hs=R.handles()||[];
  const on=amFrameSel&&amFrameSel.reg===name?amFrameSel.k:null;
  const paint=(o,lit)=>{ if(!o.material||!o.material.color) return; if(o.material.userData.amCol0===undefined) o.material.userData.amCol0=o.material.color.getHex();
    o.material.color.setHex(lit?AM_FRAME_LIT:o.material.userData.amCol0); };
  for(const h of hs){ const lit=!!on&&amFrameSame(amFrameKind(h),on);
    if(h.userData.center&&h.parent) h.parent.children.forEach(o=>paint(o,lit)); else paint(h,lit); }
  if(typeof invalidate==='function') invalidate(); }
// the key's step, or null: Shift (+Ctrl for the fine step) with an arrow or PageUp/PageDown, not in a text field
function amFrameKey(e){
  const v={ArrowLeft:[-1,0,0],ArrowRight:[1,0,0],ArrowUp:[0,1,0],ArrowDown:[0,-1,0],PageUp:[0,0,1],PageDown:[0,0,-1]}[e.key];
  if(!v||!e.shiftKey||e.altKey||e.metaKey) return null;
  const t=e.target, tag=(t&&t.tagName)||'';
  if(tag==='INPUT'||tag==='TEXTAREA'||tag==='SELECT'||(t&&t.isContentEditable)) return null;
  const fine=!!e.ctrlKey;
  return {dx:v[0], dy:v[1], dz:v[2], step:fine?AM_FRAME_FINE:AM_FRAME_STEP, deg:fine?AM_FRAME_DEG_FINE:AM_FRAME_DEG}; }
// one step of handle k on box {c,h,q} (THREE vectors / quaternion), seen by `camera`: the box changes in place; true if it did
function amFrameNudge(k,box,camera,s,minH){
  camera.updateMatrixWorld(); const m=camera.matrixWorld.elements;
  const R=new THREE.Vector3(m[0],m[1],m[2]).normalize(), U=new THREE.Vector3(m[4],m[5],m[6]).normalize(),
        F=new THREE.Vector3(-m[8],-m[9],-m[10]).normalize();           // right, up, into the screen
  const S=R.clone().multiplyScalar(s.dx).addScaledVector(U,s.dy);       // the arrow, in the world
  const ax=i=>AXV[i].clone().applyQuaternion(box.q).normalize();
  const flat=d=>d.clone().addScaledVector(F,-d.dot(F));                 // its picture on the screen
  if(k.rot){ if(s.dz) return false;
    const a=(s.dx+s.dy>0?1:-1)*s.deg*Math.PI/180;
    box.q.copy(new THREE.Quaternion().setFromAxisAngle(ax(k.axis),a).multiply(box.q)); return true; }
  if(k.center){ let best=-1, bi=0;
    for(let i=0;i<3;i++){ const a=ax(i), sc=s.dz?Math.abs(a.dot(F)):Math.abs(flat(a).dot(S)); if(sc>best){ best=sc; bi=i; } }
    const a=ax(bi), sg=s.dz?Math.sign(a.dot(F))*s.dz:Math.sign(a.dot(S)); if(!sg) return false;
    box.c.addScaledVector(a,sg*s.step); return true; }
  const dirW=ax(k.axis).multiplyScalar(k.sign);
  let g;
  if(s.dz) g=Math.sign(dirW.dot(F))*s.dz;
  else { const p=flat(dirW), L=p.length(), c=L>1e-12?p.dot(S)/L:0;
    g=(L>=0.3&&Math.abs(c)>=0.3)?Math.sign(c):((s.dx+s.dy>0)?1:-1); }
  if(!g) return false;
  const h0=box.h.getComponent(k.axis), nh=Math.max(minH||0,h0+g*s.step/2), grow=nh-h0;
  if(grow===0) return false;
  box.h.setComponent(k.axis,nh); box.c.addScaledVector(dirW,grow); return true; }
function amFrameKeysOn(){ if(amFrameKeysWired||typeof window==='undefined') return; amFrameKeysWired=true;
  // any press unchooses — the press on a handle chooses again right after (the screens' handlers run after this one)
  window.addEventListener('pointerdown',()=>{ amFrameUnchoose(); },true);
  window.addEventListener('keydown',e=>{
    if(!amFrameSel) return;
    // Esc lets the chosen handle go, and goes on to do what it did before (457/468: it closes the map's frame; it takes a crop's
    // handles away) — the window's own Esc waits for a second press (win.js reads amFrameSel before this runs)
    if((e.key||'')==='Escape'){ amFrameUnchoose(); return; }
    const s=amFrameKey(e); if(!s) return;
    const R=amFrameRegs[amFrameSel.reg], B=R&&R.box();
    if(!B){ amFrameUnchoose(); return; }
    e.preventDefault(); e.stopImmediatePropagation();
    const k=amFrameSel.k; let moved=false;
    R.apply(box=>{ moved=amFrameNudge(k,box,R.camera?R.camera():camera,s,R.minH||0); return moved; });
    amFrameLight(amFrameSel?amFrameSel.reg:''); },true); }
var amCrops=[], amCropAlt=null, amCropRev=0, amCropPrepd=null, amCropMaskC=null, amCropBad=[], amCropBadK=0;
// 811 (D1): a screen that keeps a history (the measurement screen, the iPad) sets this beside its undo stack — a step in,
// the redo emptied; null (training, the read-only viewer): what the hand deletes is not a step, as before
var amHistHook=null;
// the screen's own origin in the model's coordinates: a screen that draws the model centred keeps its crops (and its
// strokes) in its own coordinates, and the list goes out and comes in in the model's
var amCropOrg=[0,0,0];
// the box's own axes (unit), in the model's coordinates: the columns of q's rotation — the box of clip.js
function amCropAxes(q){ const L=Math.hypot(q[0],q[1],q[2],q[3])||1, x=q[0]/L,y=q[1]/L,z=q[2]/L,w=q[3]/L;   // of any length, as the server reads it
  return [[1-2*(y*y+z*z),2*(x*y+z*w),2*(x*z-y*w)],[2*(x*y-z*w),1-2*(x*x+z*z),2*(y*z+x*w)],[2*(x*z+y*w),2*(y*z-x*w),1-2*(x*x+y*y)]]; }
// a crop, or its row on a stroke, made ready for the field: s = +1 hides the outside, -1 the inside
function amCropPrep(K){
  const P=Array.isArray(K)?{c:[+K[0],+K[1],+K[2]],q:[+K[3],+K[4],+K[5],+K[6]],h:[+K[7],+K[8],+K[9]],out:!!K[10]}:K;
  return {c:P.c, a:amCropAxes(P.q), h:P.h, s:P.out?1:-1}; }
// one crop's field at a point: > 0 — hidden, by that many metres from the wall (the measure of clip.js's box)
function amCropF1(p,x,y,z){ const dx=x-p.c[0], dy=y-p.c[1], dz=z-p.c[2]; let m=-Infinity;
  for(let j=0;j<3;j++){ const a=p.a[j], e=Math.abs(dx*a[0]+dy*a[1]+dz*a[2])-p.h[j]; if(e>m) m=e; }
  return p.s*m; }
// the crops that are on, ready: the screen's own, or the set given for one pass (amCropUse)
function amCropOn(L){
  if(L) return L.filter(K=>K&&!K.off).map(amCropPrep);
  if(amCropAlt) return amCropAlt;
  if(!amCropPrepd) amCropPrepd=amCrops.filter(K=>K&&!K.off).map(amCropPrep);
  return amCropPrepd; }
// the field of a list of crops at a point (the screen's when none is given): > 0 — a crop hides the point
function amCropField(x,y,z,L){ const A=amCropOn(L); let f=-Infinity;
  for(let i=0;i<A.length;i++){ const g=amCropF1(A[i],x,y,z); if(g>f) f=g; } return f; }
function amCropHides(x,y,z,L){ const A=amCropOn(L);
  for(let i=0;i<A.length;i++) if(amCropF1(A[i],x,y,z)>0) return true; return false; }
// which sub-faces are hidden now (by their centres) — null when no crop is on; made once for each state of the crops.
// The acts on whole sub-faces (the grow, the threshold, the region, the learning, the overlap) pass over these
// (n — how many centres `cen` holds: the measurement screen's sub-faces by default, the training screen's faces given)
function amCropMask(n){ const A=amCropOn(); if(!A.length) return null;
  const N_=(n===undefined)?N:n;
  if(amCropMaskC&&amCropMaskC.rev===amCropRev&&amCropMaskC.m.length===N_) return amCropMaskC.m;
  const m=new Uint8Array(N_);
  for(let f=0;f<N_;f++){ const x=cen[f*3], y=cen[f*3+1], z=cen[f*3+2]; for(let i=0;i<A.length;i++) if(amCropF1(A[i],x,y,z)>0){ m[f]=1; break; } }
  amCropMaskC={rev:amCropRev, m:m}; return m; }
// the screen's crops that are on, as the rows a stroke keeps (null — none: the act carries nothing)
function amCropSnap(){ const A=amCrops.filter(K=>K&&!K.off); if(!A.length) return null;
  const r=v=>Math.round(v*1e5)/1e5;
  return A.map(K=>[r(K.c[0]),r(K.c[1]),r(K.c[2]), r(K.q[0]),r(K.q[1]),r(K.q[2]),r(K.q[3]), r(K.h[0]),r(K.h[1]),r(K.h[2]), K.out?1:0]); }
// a stroke's rows, read from a sheet: only whole rows of numbers are believed (null — none). A row that cannot be read
// is counted (amCropBadK — the strokes that had one) and said to the person when the sheet is in (amCropTellBad)
function amCropKIn(k){ if(k===undefined||k===null) return null; if(!Array.isArray(k)){ amCropBadK++; return null; }
  const out=k.filter(r=>Array.isArray(r)&&r.length>=11&&r.slice(0,11).every(v=>typeof v==='number'&&isFinite(v))&&r[7]>0&&r[8]>0&&r[9]>0).map(r=>r.slice(0,11));
  if(out.length!==k.length) amCropBadK++;
  return out.length?out:null; }
// the rows carried from one form of a stroke to the next (dst gets src's)
function amCropKOf(dst,src){ if(src&&src.k&&src.t==='balls'){ dst.k=src.k; } return dst; }
function amCropKSet(dst,k){ const kk=amCropKIn(k); if(kk) dst.k=kk; return dst; }
// a stroke's own crops at a point: > 0 — the point was hidden when the stroke was made (so it is not of the stroke)
function amCropKField(op,x,y,z){ let P=op._kp; if(!P||op._kq!==op.k){ P=op._kp=op.k.map(amCropPrep); op._kq=op.k; }
  let f=-Infinity; for(let i=0;i<P.length;i++){ const g=amCropF1(P[i],x,y,z); if(g>f) f=g; } return f; }
// why a crop of a sheet cannot be read ('' — it can). Eli, 17/11: what is dropped is said, with its reason — not in silence
function amCropWhy(K){ const n=(a,k)=>Array.isArray(a)&&a.length===k&&a.every(v=>typeof v==='number'&&isFinite(v));
  if(!K||typeof K!=='object'||Array.isArray(K)) return 'אינו רשומה של הסתרה';
  if(!n(K.c,3)) return 'חסר המרכז (שלושה מספרים)';
  if(!n(K.h,3)) return 'חסר הגודל (שלושה מספרים)';
  if(!(K.h[0]>0&&K.h[1]>0&&K.h[2]>0)) return 'הגודל אינו חיובי';
  if(!n(K.q,4)) return 'חסר הסיבוב (ארבעה מספרים)';
  if(!(Math.hypot(K.q[0],K.q[1],K.q[2],K.q[3])>1e-9)) return 'הסיבוב ריק';
  return ''; }
// a crop of the sheet, read: only a whole box is believed
function amCropIn(K,i){ if(amCropWhy(K)) return null;
  const L=Math.hypot(K.q[0],K.q[1],K.q[2],K.q[3]);
  return {id:(typeof K.id==='string'&&/^k[0-9]{1,6}$/.test(K.id))?K.id:('k'+(i+1)), name:String(K.name||('הסתרה '+(i+1))),
          c:K.c.map((v,j)=>v-amCropOrg[j]), h:K.h.map(Number), q:K.q.map(v=>v/L), out:K.out===true, off:K.off===true}; }
// the list as the sheet and the server keep it
function amCropsOut(){ const r=v=>Math.round(v*1000)/1000, rq=v=>Math.round(v*1e6)/1e6;
  return amCrops.map(K=>Object.assign({id:K.id, name:K.name, c:K.c.map((v,j)=>r(v+amCropOrg[j])), h:K.h.map(r), q:K.q.map(rq), out:!!K.out}, K.off?{off:true}:{})); }
// the list set from outside (a sheet, the server): the handles go, the picture and the chips follow
function amCropsSet(list){
  amCrops.length=0; const seen=new Set();
  (Array.isArray(list)?list:[]).forEach((K,i)=>{ const c=amCropIn(K,i);
    if(!c){ amCropBad.push('הסתרה '+(i+1)+((K&&typeof K.name==='string'&&K.name)?' ("'+K.name+'")':'')+': '+amCropWhy(K)); return; }
    while(seen.has(c.id)) c.id='k'+(+c.id.slice(1)+1); seen.add(c.id); amCrops.push(c); });
  if(typeof amCropSel!=='undefined'){ amCropSel=-1; if(typeof amCropFrameShow==='function') amCropFrameShow(); }
  amCropTouch();
  if(typeof amCropHistBase==='function') amCropHistBase();   // 812: the list read is where the history of the hand begins
  if(amCropBad.length||amCropBadK) setTimeout(amCropTellBad,0); }   // once the whole sheet is in — the strokes' rows are read beside this list
// what could not be read is said: which crops and why, and how many strokes lost their cut and what that means
function amCropTellBad(){ if(!amCropBad.length&&!amCropBadK) return;
  const t=[], n=amCropBadK;
  if(amCropBad.length) t.push('בגיליון נמצאו הסתרות שאינן תקינות, והן לא נטענו:\n'+amCropBad.map(s=>'• '+s).join('\n'));
  if(n) t.push((n===1?'במשיכה אחת':'ב-'+n+' משיכות')+' נמצאו שורות של הסתרה שאינן תקינות (חסר מספר, או גודל שאינו חיובי). השורות האלה לא נטענו, ולכן '
    +(n===1?'המשיכה נטענה':'המשיכות נטענו')+' בלי החיתוך שלהן: השטח עשוי לכלול גם את מה שהיה מוסתר בזמן הסימון.');
  amCropBad=[]; amCropBadK=0;
  if(typeof amTell==='function') amTell(t.join('\n\n')); }
// a change of the list or of a box: every reader starts again from the list
function amCropTouch(){ amCropRev++; amCropPrepd=null; amCropMaskC=null;
  if(typeof amCropPack==='function') amCropPack();
  if(typeof amCropChips==='function') amCropChips();
  if(typeof amCropAfter==='function') amCropAfter();   // the screen's own readers of the crops (an id pass, a live selection)
  if(!amCropInHand&&!amCropHistT&&typeof amHistHook==='function'&&amHistHook) amCropHist0=JSON.stringify(amCrops);   // 812ג: not of the hand — the new baseline
  if(typeof invalidate==='function') invalidate(); }
/* The hiding in the picture: every material that is drawn is wrapped once (amCropMat) — its own shader change runs
   first, as amThru's — and throws away a fragment a crop hides, in the model's coordinates. The injection is at the
   clipping-planes chunks, which every built-in material carries and no hook of ours replaces; a material written by
   hand (the id passes, the ruler's line) gets it at the opening of its main(). A sprite goes whole, by its anchor.
   The crops reach the shader in a DATA TEXTURE (four texels a crop, 32-bit floats, read by texelFetch — without WebGL2
   by texture2D at the texel centres, in a loop to 256 that stops at their number; Eli, 18/11) and their
   number in a uniform the loop runs to: there is no limit on the number of crops and nothing is compiled again when
   one is opened, closed or switched by its eye (Eli, 17/11: no cap). All the materials read the one texture: a drag
   of a box is an update of four texels. */
var AM_CROP_U={amCropT:{value:null}, amCropN:{value:0}, amCropH:{value:4}}, amCropRows=0, amCropLive=false, amCropDone=new WeakSet();
function amCropPack(){
  const A=amCropOn();
  if(amCrops.length||A.length) amCropLive=true;
  if(!amCropLive) return;
  if(!AM_CROP_U.amCropT.value||A.length>amCropRows){          // the texture's rows only grow: room, not a limit
    let rows=Math.max(4,amCropRows); while(rows<A.length) rows*=2;
    if(AM_CROP_U.amCropT.value) AM_CROP_U.amCropT.value.dispose();
    const t=new THREE.DataTexture(new Float32Array(16*rows),4,rows,THREE.RGBAFormat,THREE.FloatType);
    t.minFilter=THREE.NearestFilter; t.magFilter=THREE.NearestFilter; t.generateMipmaps=false; t.flipY=false;
    AM_CROP_U.amCropT.value=t; amCropRows=rows; AM_CROP_U.amCropH.value=rows; }
  const T=AM_CROP_U.amCropT.value, B=T.image.data; B.fill(0);
  for(let i=0;i<A.length;i++){ const p=A[i], o=i*16;
    for(let j=0;j<3;j++){ const a=p.a[j], ih=1/Math.max(p.h[j],1e-9);
      B[o+j*4]=a[0]*ih; B[o+j*4+1]=a[1]*ih; B[o+j*4+2]=a[2]*ih; B[o+j*4+3]=-(a[0]*p.c[0]+a[1]*p.c[1]+a[2]*p.c[2])*ih; }
    B[o+12]=p.s; B[o+13]=p.h[0]; B[o+14]=p.h[1]; B[o+15]=p.h[2]; }
  T.needsUpdate=true;
  AM_CROP_U.amCropN.value=A.length; }
function amCropShader(sh,line,posx,gl1){
  if(!amCropLive||sh.fragmentShader.indexOf('amCropT')>=0) return;
  sh.uniforms.amCropT=AM_CROP_U.amCropT; sh.uniforms.amCropN=AM_CROP_U.amCropN; if(gl1) sh.uniforms.amCropH=AM_CROP_U.amCropH;
  const vs=sh.vertexShader, mainRe=/void\s+main\s*\(\s*\)\s*\x7b/;
  if(vs.indexOf('#include <clipping_planes_vertex>')>=0){
    const w=(vs.indexOf('#include <begin_vertex>')>=0)
      ? '#ifdef USE_INSTANCING\n vAmW=(modelMatrix*instanceMatrix*vec4(transformed,1.0)).xyz;\n#else\n vAmW=(modelMatrix*vec4(transformed,1.0)).xyz;\n#endif\n'
      : ' vAmW=modelMatrix[3].xyz;\n';                                   // a sprite: whole, by its anchor
    sh.vertexShader='varying vec3 vAmW;\n'+vs.replace('#include <clipping_planes_vertex>',w+'#include <clipping_planes_vertex>'); }
  // a material written by hand: its point in the model is `position`, or what the material says it is (userData.amCropPos —
  // the ruler's line is drawn between two ends kept in attributes of their own)
  else sh.vertexShader='varying vec3 vAmW;\n'+vs.replace(mainRe,m=>m+' vAmW=(modelMatrix*vec4('+(posx||'position')+',1.0)).xyz;\n');
  // the distance to the nearest wall is kept only where the cut's line is drawn (the model's own material)
  // without WebGL2 (723; Eli, 18/11): no texelFetch and no loop to a uniform — the same texels by texture2D at their
  // centres, and a loop to 256 that stops at the number of crops
  const body=(gl1
    ? 'for(int i=0;i<256;i++)\x7b if(i>=amCropN) break;\n   float amV=(float(i)+0.5)/amCropH;\n'
      +'   vec4 a=texture2D(amCropT,vec2(0.125,amV)), b=texture2D(amCropT,vec2(0.375,amV)), c=texture2D(amCropT,vec2(0.625,amV)), d=texture2D(amCropT,vec2(0.875,amV));\n'
    : 'for(int i=0;i<amCropN;i++){\n'
      +'   vec4 a=texelFetch(amCropT,ivec2(0,i),0), b=texelFetch(amCropT,ivec2(1,i),0), c=texelFetch(amCropT,ivec2(2,i),0), d=texelFetch(amCropT,ivec2(3,i),0);\n')
    +'   vec3 q=abs(vec3(dot(a.xyz,vAmW)+a.w, dot(b.xyz,vAmW)+b.w, dot(c.xyz,vAmW)+c.w));\n'
    +'   if((max(q.x,max(q.y,q.z))-1.0)*d.x>0.0) discard;\n'
    +(line?'   vec3 w=(q-1.0)*d.yzw; amCropL=min(amCropL, d.x>0.0 ? -max(w.x,max(w.y,w.z)) : length(max(w,0.0)));\n':'')
    +' }\n';
  let fs=sh.fragmentShader;
  if(fs.indexOf('#include <clipping_planes_fragment>')>=0) fs=fs.replace('#include <clipping_planes_fragment>',body+'#include <clipping_planes_fragment>');
  else fs=fs.replace(mainRe,m=>m+'\n'+body);
  // the cut's line on the model: a thin half-clear line where the model meets a crop's wall (#8a8272; no red)
  if(line&&fs.indexOf('#include <opaque_fragment>')>=0) fs=fs.replace('#include <opaque_fragment>',
    '#include <opaque_fragment>\n if(amCropN>0){ float aw=fwidth(amCropL); if(amCropL<1.5*aw) gl_FragColor.rgb=mix(gl_FragColor.rgb,vec3(0.541,0.510,0.447),0.5); }');
  sh.fragmentShader=(gl1
    ? '#ifdef GL_FRAGMENT_PRECISION_HIGH\nuniform highp sampler2D amCropT;\n#else\nuniform mediump sampler2D amCropT;\n#endif\nuniform float amCropH; '
    : 'uniform highp sampler2D amCropT; ')+'uniform int amCropN; varying vec3 vAmW; float amCropL=1e9;\n'+fs; }
// a material, wrapped once: the hook it already has runs first and is kept (another feature's change of the same
// material — the design, the see-through pass, a pull toward the eye — stays as it was)
function amCropMat(m){
  if(!m||!amCropLive||(m.userData&&m.userData.amCropFree)||amCropDone.has(m)) return m;
  const base=m.onBeforeCompile, key=m.customProgramCacheKey;
  m.onBeforeCompile=function(sh,r){ if(base) base.call(this,sh,r);
    amCropShader(sh,!!(this.userData&&this.userData.amCropLine),this.userData&&this.userData.amCropPos,!!(r&&r.capabilities&&r.capabilities.isWebGL2===false)); };
  m.customProgramCacheKey=function(){ return 'amCrop'+((this.userData&&this.userData.amCropLine)?'L':'')+'|'+(key?key.call(this):'')+'|'+(base?base.toString():''); };
  amCropDone.add(m); m.needsUpdate=true;
  return m; }
// every material under `root` — run before each picture while the work has (or had) crops, so what was made after a
// crop was opened (a ring closed, a tape, a patch, a copy of a material) is hidden from its first frame
function amCropSweep(root){
  if(typeof amFrameFitAll==='function') amFrameFitAll();   // 997 (5): the handles of every box fitted to the view, before every picture
  if(!amCropLive||!root) return;
  root.traverse(o=>{ const mm=o.material; if(!mm) return;
    if(o.userData&&o.userData.amCropFree){ for(const m of (Array.isArray(mm)?mm:[mm])) if(m.userData) m.userData.amCropFree=true; return; }
    if(Array.isArray(mm)){ for(let i=0;i<mm.length;i++) amCropMat(mm[i]); } else amCropMat(mm); }); }
// one pass with another set of crops (Ada's own, or the screen's with some of them off for her eyes only): fn draws —
// the picture, the rays and the acts on whole sub-faces all read the set given — and the screen's set comes back
function amCropUse(list,fn){
  const was=amCropAlt; amCropAlt=(list||[]).filter(K=>K&&!K.off).map(amCropPrep); amCropRev++; amCropMaskC=null; amCropPack();
  try{ return fn(); } finally{ amCropAlt=was; amCropRev++; amCropMaskC=null; amCropPack(); } }
/* The hand: a ray passes through what is hidden. Every pick on the model, on a body, on a line or on a sprite goes
   through the Raycaster's two entries — the hits a crop hides are dropped there, once, whatever asked (the brush,
   the ruler, the polygon, the tags, the navigation). A sprite by its anchor, as it is drawn. The crop's own handles
   (userData.amCropFree) are never hidden. Picks made on the screen, without a ray, ask amCropHides themselves. */
function amCropRayKeep(hits,from){
  const A=amCropOn(); if(!A.length||!hits||!hits.length) return hits;
  let w=from||0; const v=amCropRayKeep.v||(amCropRayKeep.v=new THREE.Vector3());
  for(let i=from||0;i<hits.length;i++){ const h=hits[i], o=h.object; let hid=false;
    if(!(o&&o.userData&&o.userData.amCropFree)){
      const p=(o&&o.isSprite)?o.getWorldPosition(v):h.point;
      if(p){ for(let k=0;k<A.length;k++) if(amCropF1(A[k],p.x,p.y,p.z)>0){ hid=true; break; } } }
    if(!hid) hits[w++]=h; }
  hits.length=w; return hits; }
function amCropRayOn(){
  const P=THREE.Raycaster.prototype; if(P.amCrop) return; P.amCrop=true;
  const one=P.intersectObject, many=P.intersectObjects;
  P.intersectObject=function(o,rec,out){ const n=out?out.length:0; return amCropRayKeep(one.call(this,o,rec,out),n); };
  P.intersectObjects=function(os,rec,out){ const n=out?out.length:0; return amCropRayKeep(many.call(this,os,rec,out),n); }; }
/* The crop's chips and handles. A chip a crop: its name, inside/outside, the eye (open — the crop is off), ✕ (the
   crop is closed; the model is whole again). No "do it" button — the drag hides as it goes. The handles (the frame of
   frame.js, in the crop's own colours) are shown for ONE crop, the chosen chip's: a press on the chip again, Esc or
   a move to another tool takes them away; choosing a chip does not change the tool in the hand. Every screen edits
   (Eli, 17/11: the iPad and the delivered viewer too); `amCropEdit` false would leave a name and an eye only.
   A finger (a touch or a pen pressed last) gets handles of a finger's size: the spike at least 44 pixels long.
   811 (D1): a crop the hand closes (✕, Delete) is a step of the history where the screen keeps one (amHistHook) —
   Ctrl+Z brings it back in its place. */
var amCropSel=-1, amCropFr=null, amCropDrag=null, amCropEdit=true, amCropSaveT=0, amCropFinger=false;
// 997 (4), Eli 02/12: "הגוון האפור של הידיות לא מספיק בולט" — his choice: orange, with the frame's dark outline (AM_FRAME_LINE)
const AM_CROP_LOOK={edge:0x2196F3, arc:0x90CAF9, spike:0xFF6D00, rose:0xFF6D00};
function amCropChips(){
  const box=document.getElementById('chipsK'); if(!box) return; const at=box.scrollLeft; box.innerHTML='';
  const grp=document.getElementById('palCrop'); if(grp&&!amCropEdit) grp.style.display=amCrops.length?'':'none';
  amCrops.forEach((K,i)=>{
    const c=document.createElement('span'); c.className='chip crop'+(i===amCropSel?' on':''); c.style.setProperty('--c','#2196F3'); c.dataset.crop=K.id;
    // 1132 (Eli): no colour square — it chose no colour. A slim chip's name: whole on hover, and in edit it takes the chip
    if(amCropEdit){ const inp=document.createElement('input'); inp.value=inp.title=K.name; inp.placeholder='שם ההסתרה';
      inp.onfocus=()=>{ if(!box.classList.contains('slim')) return; c.style.width=c.getBoundingClientRect().width+'px'; c.classList.add('naming'); };
      inp.onblur=()=>{ if(!c.classList.contains('naming')) return; c.classList.remove('naming'); c.style.width=''; if(c.isConnected) amCropFit(true); };
      inp.onchange=()=>{ K.name=inp.title=inp.value; amCropChanged(); }; inp.onclick=e=>e.stopPropagation(); c.appendChild(inp);
      const io=document.createElement('button'); io.className='cropio'+(K.out?' out':''); const iw=document.createElement('span'); iw.textContent=K.out?'בחוץ':'פנים'; io.append(iw,document.createElement('i'));   // the word, or (slim) its sign — drawn by the page
      io.title=K.out?'מוסתר מה שמחוץ לתיבה. לחיצה: להסתיר את מה שבתוכה':'מוסתר מה שבתוך התיבה. לחיצה: להסתיר את מה שמחוצה לה';
      io.onclick=e=>{ e.stopPropagation(); K.out=!K.out; amCropChanged(); }; c.appendChild(io); }
    else { const nm=document.createElement('span'); nm.textContent=K.name; nm.style.fontSize='12px'; c.appendChild(nm); }
    if(K.off) c.style.opacity='0.45';
    const eye=document.createElement('i'); eye.className='eye'+(K.off?'':' off');   // open — the model is whole (1117: drawn by the page's .eye)
    eye.title=K.off?'ההסתרה כבויה: המודל מוצג שלם. לחיצה: להסתיר שוב':'ההסתרה פעילה. לחיצה: להציג את המודל שלם';
    eye.onclick=e=>{ e.stopPropagation(); K.off=!K.off; amCropChanged(); }; c.appendChild(eye);
    if(amCropEdit){ const x=document.createElement('i'); x.className='del'; x.textContent='✕'; x.title='סגירת ההסתרה: המודל חוזר להיות שלם';
      x.onclick=e=>{ e.stopPropagation(); amCropCloseH(i); }; c.appendChild(x);
      c.onclick=()=>amCropPick(i===amCropSel?-1:i); }
    box.appendChild(c); });
  amCropFit(); box.scrollLeft=at; amCropMore(); }   // the chip just pressed stays in view
// 1118 (Eli, 14/12): the row of crop chips holds two whole chips, and "עוד N" says how many are not whole in view; a press
// brings the next one in. 1131/1132 (Eli, 15/12): the strip takes only the room left in the bar — the bar never gains a
// line for it (745/935: two lines at 1536). Two whole chips if they fit; else one and "עוד N"; where not even one fits, the
// chips go slim (.slim: inside/outside a small sign, the name about eight letters) and the same again; else what is left.
// The room is measured, not assumed: the strip's row no higher than with the strip empty and "עוד" shown (a zone that moves
// to the next line, or a control that wraps inside its zone on the iPad, adds a whole line; a scrollbar does not count).
// The same code on the iPad. A page without "עוד" (training, the report) is left as it is. The chips are drawn again on
// every change of a crop (a drag too): with the same chips and the same window the last answer is put back without
// measuring again; a resize and the fonts' arrival (force) measure again — after the name in hand, if one is edited.
const AM_CROP_LINE=14;   // px: less than any line of controls, more than a thin scrollbar
var amCropFitKey='', amCropFitW='', amCropFitSlim=false;
function amCropFit(force){ const box=document.getElementById('chipsK'), more=document.getElementById('chipsKMore'); if(!box||!more) return;
  if(!more.amOn){ more.amOn=1; more.onclick=e=>{ e.stopPropagation(); amCropNext(); }; box.addEventListener('scroll',amCropMore);
    addEventListener('resize',amCropFit); if(document.fonts&&document.fonts.ready) document.fonts.ready.then(amCropFit); }
  if(box.querySelector('.naming')) return;   // its end measures
  const cs=[...box.children], n=cs.length, row=box.closest('.zrow')||box.parentElement, at=box.scrollLeft;
  const key=n+'|'+innerWidth+'|'+innerHeight+'|'+amCropEdit+'|'+amCrops.map(K=>K.name+(K.out?'+':'-')).join('|');
  if(!force&&key===amCropFitKey&&amCropFitW){ box.classList.toggle('slim',amCropFitSlim); box.style.maxWidth=amCropFitW; amCropMore(); return; }
  amCropFitKey=key; amCropFitW='';
  const set=(w,m)=>{ box.style.maxWidth=Math.max(0,Math.ceil(w))+'px'; more.style.display=m?'':'none'; if(m) more.textContent='עוד '+n; return row.offsetHeight; };
  box.classList.remove('slim');
  const h0=n?set(0,true):0;
  if(!n||!h0||!(cs[0].getBoundingClientRect().width>0)){ box.style.maxWidth=''; amCropMore(); return; }   // not drawn yet: the page's own width until it is
  const span=k=>{ let l=Infinity, r=-Infinity; for(const c of cs.slice(0,k)){ const b=c.getBoundingClientRect(); l=Math.min(l,b.left); r=Math.max(r,b.right); } return r-l+2; };
  const fits=(w,m)=>set(w,m)<=h0+AM_CROP_LINE;
  const whole=()=>(n<=2&&fits(box.scrollWidth+1,false))||(n>2&&fits(span(2),true))||(n>1&&fits(span(1),true));
  if(!whole()){ box.classList.add('slim');
    if(!whole()){ let lo=0, hi=span(1);                    // what is left, and "עוד N"
      while(hi-lo>2){ const m=(lo+hi)/2; if(fits(m,true)) lo=m; else hi=m; }
      set(Math.floor(lo),true); } }
  amCropFitSlim=box.classList.contains('slim'); amCropFitW=box.style.maxWidth; box.scrollLeft=at; amCropMore(); }
function amCropHid(){ const box=document.getElementById('chipsK'); if(!box) return []; const b=box.getBoundingClientRect();
  return [...box.children].filter(c=>{ const r=c.getBoundingClientRect(); return r.left<b.left-0.5||r.right>b.right+0.5; }); }
function amCropMore(){ const more=document.getElementById('chipsKMore'); if(!more) return; const n=amCropHid().length;
  more.textContent='עוד '+n; more.style.display=n?'':'none'; }
// the next chip not whole in view: the first one past those that are; after the last, back to the first
function amCropNext(){ const box=document.getElementById('chipsK'); if(!box) return; const cs=[...box.children], hid=new Set(amCropHid()); if(!hid.size) return;
  let k=cs.findIndex((c,i)=>hid.has(c)&&i>0&&!hid.has(cs[i-1])); if(k<0) k=cs.findIndex(c=>hid.has(c));
  const b=box.getBoundingClientRect(), r=cs[k].getBoundingClientRect(); box.scrollLeft+=(r.left<b.left?r.left-b.left:r.right-b.right); amCropMore(); }
// a change by the hand: the list is new for every reader, and is kept with the work
var amCropInHand=false;   // 812ג: amCropTouch called by a change of the hand (its "before" is the baseline as it was)
function amCropChanged(){ amCropInHand=true; try{ amCropTouch(); }finally{ amCropInHand=false; } if(typeof amCropKeep==='function'){ clearTimeout(amCropSaveT); amCropSaveT=setTimeout(amCropKeep,400); }
  if(typeof amHistHook==='function'&&amHistHook){ if(!amCropHistT) amCropHistAt=(typeof undoStack!=='undefined')?undoStack.length:-1;   // 812ב: where it happened
    clearTimeout(amCropHistT); amCropHistT=setTimeout(amCropHistCommit,600); } }   // 812
// 812 (799 (1), מ3): a change of the crops by the hand is a step — the list before and after, once it rests (a drag is one step)
var amCropHist0=null, amCropHistT=0, amCropHistAt=-1;
function amCropHistBase(){ clearTimeout(amCropHistT); amCropHistT=0; amCropHistAt=-1; amCropHist0=JSON.stringify(amCrops); }
// 812ב: only a change of the hand that waits becomes a step (one not made by the hand — a sheet read — is the new baseline),
// and it goes where it happened in the history, under a stroke made within the 600 ms
function amCropHistCommit(){ const was=!!amCropHistT; clearTimeout(amCropHistT); amCropHistT=0; const cur=JSON.stringify(amCrops);
  if(was&&amCropHist0!==null&&cur!==amCropHist0&&typeof amHistHook==='function'&&amHistHook) amHistHook(['KL',{from:amCropHist0,to:cur}],amCropHistAt);
  amCropHist0=cur; amCropHistAt=-1; }
function amCropListSet(json){ amCropDragEnd(false); amCrops.length=0; for(const K of JSON.parse(json)) amCrops.push(K);
  amCropSel=-1; amCropFrameShow(); amCropChanged(); amCropHistBase(); }
// a new crop: a box around the middle of the view, hiding its inside, chosen (its handles shown)
function amCropAdd(c,half){
  let n=1; while(amCrops.some(K=>K.id==='k'+n)) n++;
  let m=1; while(amCrops.some(K=>K.name==='הסתרה '+m)) m++;
  amCrops.push({id:'k'+n, name:'הסתרה '+m, c:[c.x,c.y,c.z], h:[half,half,half], q:[0,0,0,1], out:false});
  amCropPick(amCrops.length-1); amCropChanged(); return amCrops[amCrops.length-1]; }
function amCropClose(i){ if(!amCrops[i]) return; if(i===amCropSel) amCropDragEnd(false); amCrops.splice(i,1);
  amCropSel=(amCropSel===i)?-1:(amCropSel>i?amCropSel-1:amCropSel); amCropFrameShow(); amCropChanged(); }
// 811 (D1): the hand's close — a step of the history (amHistHook), and the hint line says Ctrl+Z brings it back
function amCropCloseH(i){ const K=amCrops[i]; if(!K) return;
  const rec={i:i, K:JSON.parse(JSON.stringify(K))};
  amCropClose(i); amCropHistBase();                 // 812: the close is its own step, not a change of the list
  if(typeof amHistHook==='function'){ amHistHook(['K-',rec]); amHintSay('ההסתרה "'+(K.name||'')+'" נסגרה — Ctrl+Z מחזיר'); } }
function amCropRestore(rec){ if(amCrops.some(K=>K.id===rec.K.id)) return;
  amCrops.splice(Math.min(rec.i,amCrops.length),0,JSON.parse(JSON.stringify(rec.K)));
  amCropFrameShow(); amCropChips(); amCropChanged(); amCropHistBase(); }
function amCropCloseId(id){ const j=amCrops.findIndex(K=>K.id===id); if(j>=0){ amCropClose(j); amCropHistBase(); } }
// the hint line at the bottom (the measurement screen's) for a moment; a screen without one — nothing
var amHintT=0, amHintKeep=null;
function amHintSay(t,ms){ const h=document.getElementById('hint'); if(!h) return;
  if(amHintKeep===null) amHintKeep=h.textContent;
  h.textContent=t; clearTimeout(amHintT);
  amHintT=setTimeout(()=>{ if(amHintKeep!==null) h.textContent=amHintKeep; amHintKeep=null; },ms||6000); }
// Delete on what is chosen: a window (win.js) or a crop — the one chosen last. -> false: nothing chosen, the key is free
var amSelLast='';
function amDeleteChosen(){
  const w=(typeof amWinSel!=='undefined'&&amWinSel>=0), k=amCropSel>=0;
  if(w&&(!k||amSelLast!=='crop')&&typeof amWinDeleteH==='function'){ amWinDeleteH(amWinSel); return true; }
  if(k){ amCropCloseH(amCropSel); return true; }
  return false; }
// the chip chosen (-1: none): its handles shown, the others' gone
// the tool in the hand is not changed (Eli, 17/11): a press on a handle takes the handle, a press that misses marks as always
function amCropPick(i){ const on=(i>=0&&!!amCrops[i]);
  const held=amCropDragEnd(false);   // a drag still held (a finger on a handle as the chip is pressed): its change is kept, as at a lift
  amCropSel=on?i:-1; if(on) amSelLast='crop'; amCropFrameShow(); amCropChips(); if(held) amCropChanged(); if(typeof invalidate==='function') invalidate(); }
function amCropFrameShow(){
  if(amCropFr){ if(amCropFr.group.parent) amCropFr.group.parent.remove(amCropFr.group);
    amCropFr.group.traverse(o=>{ if(o.geometry) o.geometry.dispose(); if(o.material) o.material.dispose(); }); amCropFr=null; }
  const K=amCrops[amCropSel]; if(!K||!amCropEdit||typeof scene==='undefined') return;
  const box={c:new THREE.Vector3(K.c[0],K.c[1],K.c[2]), h:new THREE.Vector3(K.h[0],K.h[1],K.h[2]), q:new THREE.Quaternion(K.q[0],K.q[1],K.q[2],K.q[3])};
  const size=amCropSize();
  const F=amFrameGroup(box,size,[0,1,2],AM_CROP_LOOK,amFrameHsize(box,camera,amCropFinger),amCropFinger);   // 997 (5): relative to the box; the iPad crop fix (3ב, 14/12): a finger's spikes get a grab ball
  F.group.traverse(o=>{ o.userData=Object.assign(o.userData||{},{amCropFree:true}); if(o.material&&o.material.userData) o.material.userData.amCropFree=true; });
  scene.add(F.group); amCropFr={group:F.group, handles:F.handles, box:box, size:size, K:K};
  if(typeof amFrameReg==='function'){ amCropRegOnce(); amFrameLight('crop'); } }
// 739 (5ה): Shift+arrow on the chosen handle — one step is a drag that begins and ends at once
function amCropRegOnce(){ if(amFrameRegs.crop) return;
  amFrameReg('crop',{box:()=>amCropFr?amCropFr.box:null, handles:()=>amCropFr?amCropFr.handles:[], minH:0,
    fit:()=>{ if(amCropFr) amFrameFit(amCropFr.group,amFrameHsize(amCropFr.box,camera,amCropFinger)); },
    apply:fn=>{ const F=amCropFr; if(!F||!fn(F.box)) return; const K=F.K;
      K.c=[F.box.c.x,F.box.c.y,F.box.c.z]; K.h=[F.box.h.x,F.box.h.y,F.box.h.z]; K.q=[F.box.q.x,F.box.q.y,F.box.q.z,F.box.q.w];
      amCropMaskC=null; amCropRev++; amCropPrepd=null; amCropPack(); amCropFrameShow(); if(typeof amCropAfter==='function') amCropAfter();
      amCropChanged(); if(typeof invalidate==='function') invalidate(); }}); }
// the drag's size (its smallest half-size, the turning ring): a part of what the view holds (the screen says how far its eye
// is — amCropDist). 997 (5): what the handles look like is amFrameHsize — relative to the box
function amCropSize(){ let s=Math.max(1e-3,((typeof amCropDist==='function')?amCropDist():1)*0.4);
  // a finger: the spike (0.085 of the size) at least 44 pixels where the box is — the screen says how long a pixel is there
  if(amCropFinger&&typeof amCropWpp==='function'){ const w=amCropWpp(); if(w>0&&isFinite(w)) s=Math.max(s,44*w/0.085); }
  return s; }
// the last press was a finger (touch / pen) or a mouse: the handles follow
function amCropFingerSet(on){ on=!!on; if(on===amCropFinger) return; amCropFinger=on; if(amCropFr&&!amCropDrag) amCropFrameShow(); }   // during a drag: at its lift
// a press: on a handle of the chosen crop — the drag begins (true); else nothing here
function amCropPress(ray){
  if(!amCropFr) return false;
  const h=amFrameHit(ray,amCropFr.handles,amCropFinger); if(!h) return false;   // the iPad crop fix (3א, 14/12): a finger — the handle nearest the press
  amCropDrag=amFrameStart(h,ray,camera,amCropFr.box,scene,amCropFr.size,AM_CROP_LOOK);
  { const K=amCropFr.K; amCropDrag.amK=K; amCropDrag.amK0={c:K.c.slice(), h:K.h.slice(), q:K.q.slice()}; }   // the iPad crop fix (2): the box as the press found it
  { const p=new THREE.Vector3(); if(amFrameAt(amCropDrag,ray,p)) amCropDrag.last=p; }   // 997 (4א): where the drag is held now
  if(typeof amFrameChoose==='function') amFrameChoose('crop',h);   // 739 (5ה): the handle pressed is the chosen one
  if(amCropDrag.ring){ amCropDrag.ring.userData.amCropFree=true; amCropDrag.ring.material.userData.amCropFree=true; }
  return true; }
function amCropMove(ray){
  if(!amCropDrag||!amCropFr) return;
  const F=amCropFr, K=F.K;
  { const p=new THREE.Vector3(); if(amFrameAt(amCropDrag,ray,p)) amCropDrag.last=p; }   // 997 (4א)
  amFrameMove(amCropDrag,ray,F.box,F.size,()=>{
    K.c=[F.box.c.x,F.box.c.y,F.box.c.z]; K.h=[F.box.h.x,F.box.h.y,F.box.h.z]; K.q=[F.box.q.x,F.box.q.y,F.box.q.z,F.box.q.w];
    amCropMaskC=null;
    // the picture hides as the hand goes (no "do it" button); the frame is laid again around the box, as the training
    // screen's is — the drag's own state holds nothing of the frame
    amCropRev++; amCropPrepd=null; amCropPack(); amCropFrameShow(); if(typeof amCropAfter==='function') amCropAfter();
    if(typeof invalidate==='function') invalidate(); }); }
function amCropLift(){
  if(!amCropDragEnd(false)) return false;
  amCropFrameShow(); amCropChanged(); return true; }
/* The iPad crop fix (Eli on the iPad, 14/12: a ring stayed on the screen after the crop was closed; a pinch changed the crop's size).
   The ONE end of a drag: the turning ring goes from the scene (it hangs on the scene, not on the frame — nothing else
   removes it), and the drag is forgotten. Called by the lift, by a second finger (the pinch), by the close and by a chip
   chosen. cancel: the box goes back to where the press found it — a second finger means the first one was the start of a
   pinch, not a drag of the handle; nothing was changed, so nothing is kept and no step is written. -> true if a drag was
   held. The caller redraws the frame. */
function amCropDragEnd(cancel){
  const D=amCropDrag; if(!D) return false;
  amCropDrag=null;
  if(D.ring){ if(D.ring.parent) D.ring.parent.remove(D.ring); if(D.ring.geometry) D.ring.geometry.dispose(); if(D.ring.material) D.ring.material.dispose(); }
  const K=D.amK, K0=D.amK0;
  if(cancel&&K&&K0&&amCrops.indexOf(K)>=0){ K.c=K0.c.slice(); K.h=K0.h.slice(); K.q=K0.q.slice();
    amCropMaskC=null; amCropRev++; amCropPrepd=null; amCropPack(); if(typeof amCropAfter==='function') amCropAfter();
    if(typeof invalidate==='function') invalidate(); }
  return true; }
/* 997 (4), Eli 02/12: "גלגלת לכיווץ וניפוח תעבוד ביחד עם עוד מקש". (א) A plain wheel during a handle drag zooms only: the
   drag is laid again on the zoomed view (amFrameRebase), so the box does not move — before, the still pointer met the
   drag's plane elsewhere after the zoom and the face jumped. (ב) Shift+wheel on the chosen crop (its handles shown, no
   drag): a chosen face's spike — that face moves along its axis, 1 cm a notch (1 mm with Ctrl), as Shift+arrow; else the
   whole box grows or shrinks about its centre, 5% a notch (1% with Ctrl). Away from the hand grows. Chromium hands a Shift
   wheel over as deltaX. Ctrl+wheel alone stays out: it is a touchpad's pinch. */
const AM_CROP_WHEEL_K=0.05, AM_CROP_WHEEL_FINE=0.01, AM_CROP_HMIN=1e-4;
// one wheel event in notches (a mouse notch 100 px = 1; a touchpad's small deltas, a part of one), signed, at most 3
function amCropNotches(e){ const d=e.deltaY||e.deltaX; if(!d) return 0;
  const per=e.deltaMode===1?3:(e.deltaMode===2?1:100);
  return Math.sign(d)*Math.min(3,Math.max(0.1,Math.abs(d)/per)); }
function amCropShiftWheel(e){
  if(!e.shiftKey||e.altKey||e.metaKey||!amCropFr||amCropDrag||!amCropEdit) return false;
  const R=(typeof amFrameRegs!=='undefined')?amFrameRegs.crop:null; if(!R) return false;
  const n=-amCropNotches(e); if(!n) return false;
  const fine=!!e.ctrlKey, k=(amFrameSel&&amFrameSel.reg==='crop')?amFrameSel.k:null;
  R.apply(box=>{
    if(k&&!k.rot&&!k.center&&k.axis!==undefined){
      const dirW=AXV[k.axis].clone().applyQuaternion(box.q).normalize().multiplyScalar(k.sign);
      const h0=box.h.getComponent(k.axis), nh=Math.max(AM_CROP_HMIN,h0+n*(fine?AM_FRAME_FINE:AM_FRAME_STEP)/2), grow=nh-h0;
      if(!grow) return false;
      box.h.setComponent(k.axis,nh); box.c.addScaledVector(dirW,grow); return true; }
    const f=Math.pow(1+(fine?AM_CROP_WHEEL_FINE:AM_CROP_WHEEL_K),n);
    box.h.set(Math.max(AM_CROP_HMIN,box.h.x*f),Math.max(AM_CROP_HMIN,box.h.y*f),Math.max(AM_CROP_HMIN,box.h.z*f)); return true; });
  return true; }
// (א): zoom() moves the view. During a crop's drag the drag is re-anchored after it: the point it is held by (D.last, from
// the press and every move) keeps its place on the screen — read from the point itself, not from the wheel event, whose
// clientX/Y are whole pixels while a pointer's are not
function amCropWheelZoom(zoom){
  const D=amCropDrag, F=amCropFr; if(!D||!F||!D.last){ zoom(); return; }
  const n=D.last.clone().project(camera);
  zoom(); camera.updateMatrixWorld();
  const rc=amCropWheelZoom.rc||(amCropWheelZoom.rc=new THREE.Raycaster()), b=new THREE.Vector3();
  rc.setFromCamera(new THREE.Vector2(n.x,n.y),camera);
  if(amFrameAt(D,rc,b)){ amFrameRebase(D,F.box,D.last,b); D.last=b; } }
// 557 (Eli, Arena_Ashdod at 98%: "במקום בניה הדרגתית של השקיפות אני מקבל הרבה פעמים אזורים שקופים ואזורים אטומים"; "לפי ההמלצה"):
// the model below 100% drawn as TWO layers. See-through with no depth (265) blends the surfaces along a ray in the order of the
// file, not of distance — at 98% the last drawn of the roof, its underside or the stand below wins, in patches with straight
// edges. Now: (1) the nearest surface's depth, alone, to a texture; (2) the model opaque, every fragment at or before the
// nearest discarded — the second layer; (2b) the nearest's depth back into the screen's buffer, by the model's own
// shader; (3) the scene as it is drawn today over it, the model at its opacity, at LessEqual and not writing — only the
// nearest passes. 557b (the isolated test of 1.5.10, Arena from the side at 99%: dark patches along the roof's ribs): (3)
// tested against the SECOND layer's depth let every surface between the two through — a rib's side, a skin thinner than
// the margin — each at 99% over the nearest, in the order of the file: the old patches, smaller. The picture is op of the near wall and (1−op) of the one behind it, in any order: the near
// one fades by degrees, and the one it faces is seen through it (02/09). The marks and the surfaces are drawn in (3) as
// today. At 100%, or with no WebGL2 (depth textures), false: the screen draws as it always did. A colour background clears
// colour AND depth at every render() (three r160) — it is the clear colour here, and comes back after
// 715 (Eli, 14/11, a volume in Nahal Kziv: "כאשר המודל שקוף לא רואים דרכו את הנפח, אני רוצה לראות את הנפח דרך המודל כשאני
// הופך את המודל לשקוף"): since 557b the screen's depth is the model's NEAREST surface when (3) draws the scene, so a body
// behind that surface — a volume under the ground, inside a wall, seen from the other side — failed the depth test and was
// not drawn at all, at any opacity of the model. A body that is to be seen through the model (amThru: a volume's shell,
// its tint on the scan, its rim) is drawn TWICE, each of its fragments once: (2a) what lies BEHIND the nearest surface,
// over the second layer and against its depth — the nearest is then laid over it at the model's opacity in (3), so the
// body shows through by degrees, as the wall behind does; and in (3), as always, what lies in front of the nearest.
// The switch is a uniform of the body's own material (uThru): the same program, the same design and shading, in both
var AM_THRU={tD1:{value:null}, uRes:{value:null}, uEps:{value:2e-6}, uThru:{value:0}};
function amThru(o){
  if(!AM_THRU.uRes.value) AM_THRU.uRes.value=new THREE.Vector2(1,1);
  o.traverse(c=>{ const mm=c.material; if(!mm) return;
    for(const m of (Array.isArray(mm)?mm:[mm])){ if(m.userData.amThru) continue; m.userData.amThru=1;
      const base=m.onBeforeCompile, key=m.customProgramCacheKey;
      m.onBeforeCompile=function(sh,r){ if(base) base.call(this,sh,r); Object.assign(sh.uniforms,AM_THRU);
        sh.fragmentShader='uniform sampler2D tD1;uniform vec2 uRes;uniform float uEps;uniform float uThru;\n'+sh.fragmentShader.replace('#include <clipping_planes_fragment>',
          'if(uThru>0.5&&gl_FragCoord.z<=texture2D(tD1,gl_FragCoord.xy/uRes).x+uEps) discard;   // 715: (2a) draws only what is behind the nearest\n#include <clipping_planes_fragment>'); };
      m.customProgramCacheKey=function(){ return 'amThru|'+(key?key.call(this):'')+'|'+(base?base.toString():''); };
      m.needsUpdate=true; } });
  o.userData.amThru=true; return o;
}
var AM_SEE=null;
function amSeeRender(renderer,scene,camera,mesh){
  if(!mesh||!mesh.visible||!mesh.parent) return false;
  const ms=Array.isArray(mesh.material)?mesh.material:[mesh.material], m0=ms[0];
  if(!m0||!m0.transparent||!(m0.opacity<0.999)||!renderer.capabilities.isWebGL2) return false;
  let S=AM_SEE;
  if(!S||S.r!==renderer){ S=AM_SEE={r:renderer, rt:null, size:new THREE.Vector2(), col:new THREE.Color(), sec:new WeakMap(), pre:new WeakMap(), dep:{},
    uni:{tD1:{value:null}, uRes:{value:new THREE.Vector2()}, uEps:{value:2e-6}}}; }
  renderer.getDrawingBufferSize(S.size);
  if(!S.rt||S.rt.width!==S.size.x||S.rt.height!==S.size.y){
    if(S.rt){ S.rt.depthTexture.dispose(); S.rt.dispose(); }
    S.rt=new THREE.WebGLRenderTarget(S.size.x,S.size.y); S.rt.depthTexture=new THREE.DepthTexture(S.size.x,S.size.y);
    S.rt.depthTexture.type=THREE.UnsignedIntType; S.uni.tD1.value=S.rt.depthTexture; }
  S.uni.uRes.value.copy(S.size);                     // gl_FragCoord is in the drawing buffer's pixels — the device's ratio included
  // the second layer's material: the model's own (its texture, its shader changes), opaque, and what is at or before the
  // nearest thrown away
  const sec=m=>{ let q=S.sec.get(m);
    if(!q){ q=m.clone(); const base=m.onBeforeCompile;
      q.onBeforeCompile=function(sh,r){ if(base) base.call(this,sh,r); Object.assign(sh.uniforms,S.uni);
        sh.fragmentShader='uniform sampler2D tD1;uniform vec2 uRes;uniform float uEps;\n'+sh.fragmentShader.replace('#include <clipping_planes_fragment>',
          'if(gl_FragCoord.z<=texture2D(tD1,gl_FragCoord.xy/uRes).x+uEps) discard;   // 557: the nearest is not the second\n#include <clipping_planes_fragment>'); };
      q.customProgramCacheKey=()=>'amSee2|'+(base?base.toString():'');
      S.sec.set(m,q); }
    if(q.map!==m.map||q.side!==m.side||q.vertexColors!==m.vertexColors){ q.map=m.map; q.side=m.side; q.vertexColors=m.vertexColors; q.needsUpdate=true; }
    q.color.copy(m.color); q.transparent=false; q.opacity=1; q.depthWrite=true; q.depthTest=true;
    return (typeof amCropMat==='function')?amCropMat(q):q; };   // 721: the second layer is hidden as the nearest is
  // 557b: the nearest's depth, by the model's OWN program (its vertex stage is the one (3) runs: the depths agree to the bit),
  // colour off
  const pre=m=>{ let q=S.pre.get(m);
    if(!q){ q=m.clone(); q.onBeforeCompile=m.onBeforeCompile; q.customProgramCacheKey=m.customProgramCacheKey; S.pre.set(m,q); }
    if(q.map!==m.map||q.side!==m.side||q.vertexColors!==m.vertexColors){ q.map=m.map; q.side=m.side; q.vertexColors=m.vertexColors; q.needsUpdate=true; }
    q.colorWrite=false; q.transparent=false; q.opacity=1; q.depthWrite=true; q.depthTest=true; q.depthFunc=THREE.LessEqualDepth;
    return (typeof amCropMat==='function')?amCropMat(q):q; };
  // 721: the nearest's depth is the nearest SEEN — what a display crop hides is not there for it
  const dep=m=>{ const q=(S.dep[m.side]||(S.dep[m.side]=new THREE.MeshBasicMaterial({side:m.side, colorWrite:false})));
    return (typeof amCropMat==='function')?amCropMat(q):q; };
  const bg=scene.background, ac=renderer.autoClear, prevRT=renderer.getRenderTarget(), mat0=mesh.material;
  const cc=renderer.getClearColor(S.col).clone(), ca=renderer.getClearAlpha(), dw=ms.map(m=>m.depthWrite);
  try{
    // (1) the nearest's depth
    mesh.material=Array.isArray(mat0)?ms.map(dep):dep(m0);
    renderer.setRenderTarget(S.rt); renderer.setClearColor(0x000000,1); renderer.autoClear=true; renderer.render(mesh,camera);
    // (2) the second layer, opaque, on the screen
    renderer.setRenderTarget(prevRT);
    if(bg&&bg.isColor) renderer.setClearColor(bg,1); else renderer.setClearColor(cc,ca);
    renderer.clear();
    mesh.material=Array.isArray(mat0)?ms.map(sec):sec(m0); renderer.autoClear=false; renderer.render(mesh,camera);
    // (2a) 715: the bodies seen through the model — what of them lies behind the nearest, over the second layer
    //      (713: wherever they hang in the scene — a polygon's body lives in its group — and seen only if all above it is)
    //      722: a flagged node is drawn with all that is under it, in one drawing — the polygons' and the ruler's groups
    //      hold thousands of lines and points, and a drawing each was a frame's time; nothing under it is taken again
    { const thru=[]; (function walk(c){ if(!c.visible) return;
        if(c.userData&&c.userData.amThru){ thru.push(c); return; }
        for(let i=0;i<c.children.length;i++) walk(c.children[i]); })(scene);
      if(thru.length){ AM_THRU.tD1.value=S.rt.depthTexture; if(!AM_THRU.uRes.value) AM_THRU.uRes.value=new THREE.Vector2(1,1);   // fix-resize-draw (24/12): the screens mark their lines userData.amThru themselves, not by amThru(), which makes the value — null here, the copy threw and the see-through model was drawn short (1.8.22)
        AM_THRU.uRes.value.copy(S.size); AM_THRU.uThru.value=1;
        for(const c of thru) renderer.render(c,camera);
        AM_THRU.uThru.value=0; } }
    // (2b) the nearest's depth over the second's
    mesh.material=Array.isArray(mat0)?ms.map(pre):pre(m0); renderer.render(mesh,camera);
    // (3) the scene as today, the model's nearest — and only it — at its opacity over the second
    mesh.material=mat0; for(const m of ms){ m.depthFunc=THREE.LessEqualDepth; m.depthWrite=false; }
    scene.background=(bg&&bg.isColor)?null:bg; renderer.render(scene,camera);
  } finally {
    AM_THRU.uThru.value=0;
    mesh.material=mat0; ms.forEach((m,i)=>{ m.depthFunc=THREE.LessEqualDepth; m.depthWrite=dw[i]; });
    scene.background=bg; renderer.autoClear=ac; renderer.setClearColor(cc,ca); renderer.setRenderTarget(prevRT);
  }
  return true;
}
(function tick(){requestAnimationFrame(tick);if(window.amMarkTick)window.amMarkTick();
  const now=performance.now(); if(amCamMoved()) amRenderUntil=Math.max(amRenderUntil,now+120);
  if(amDown>0||now<amRenderUntil){ if(window.amRescaleFixed)window.amRescaleFixed();
    if(typeof amCropSweep==='function') amCropSweep(scene);   // 721: what a display crop hides is not drawn
    if(window.amColFlush)window.amColFlush();
    if(!(window.amSeeMesh&&amSeeRender(renderer,scene,camera,window.amSeeMesh))) renderer.render(scene,camera); } })();   // 494: the recoloured sub-faces by their ranges · 557: below 100% in two layers

$('openBtn').onclick=()=>$('file').click();
/* ---- 453 (Eli, 05/10: "the keyboard that opens on the iPad should be the big comfortable one, not the small
   annoying one"). The diagnosis of 42 found it: every field of the test docked its keyboard; in the app all was
   well "until making a tag and touching a text box in it — after that every keyboard comes out small, even where it
   came out right before". A tag is placed with the pencil and its title was focused at once — to iPadOS the typing
   began with the pencil, so it opened the pencil's writing mode and its small floating keyboard, and kept it for
   every field of the app until it was closed; nothing a page does takes it out again. So the iPad never lets it
   begin: no field is focused by the program, every text field is locked for writing until a FINGER touches it, and
   the pencil on a text field leaves it closed and says how to write (Eli: "I do want a message") */
const AM_TXT='input:not([type]),input[type=text],input[type=search],textarea';
function amTxt(t){ return !!(t&&t.matches&&t.matches(AM_TXT)); }
function amTxtLock(root){
  const all=(root.matches&&root.matches(AM_TXT))?[root]:[];
  if(root.querySelectorAll) all.push(...root.querySelectorAll(AM_TXT));
  for(const t of all) if(!t.dataset.amRo&&!t.readOnly){ t.dataset.amRo='1'; t.readOnly=true; }   // a field read-only by design stays so
}
new MutationObserver(ms=>{ for(const m of ms) for(const n of m.addedNodes) if(n.nodeType===1) amTxtLock(n); })
  .observe(document.documentElement,{childList:true,subtree:true});
amTxtLock(document.documentElement);
let amPenTipT=0;
function amPenTip(t){
  let d=document.getElementById('amPenTip');
  if(!d){ d=document.createElement('div'); d.id='amPenTip'; d.textContent='לכתיבה — נגיעה באצבע';
    d.style.cssText='position:fixed;z-index:2147483600;pointer-events:none;background:#232019;color:#f0e6d2;'
      +'border:1px solid #b8934a;border-radius:2px;padding:6px 10px;font:14px system-ui,Arial,sans-serif;direction:rtl;'
      +'box-shadow:0 2px 8px #0009;transition:opacity .25s'; document.body.appendChild(d); }
  const r=t.getBoundingClientRect();
  d.style.left=Math.max(6,Math.min(innerWidth-190,r.left))+'px';
  d.style.top=((r.bottom+44<innerHeight)?r.bottom+6:Math.max(6,r.top-40))+'px';
  d.style.opacity='1'; clearTimeout(amPenTipT); amPenTipT=setTimeout(()=>{d.style.opacity='0';},1600);
}
document.addEventListener('pointerdown',e=>{
  const t=e.target; if(!amTxt(t)||!t.dataset.amRo) return;
  if(e.pointerType==='pen'){                       // the pencil: the field stays closed
    e.preventDefault(); t.readOnly=true; if(document.activeElement===t) t.blur(); amPenTip(t); return; }
  t.readOnly=false;                                // a finger (or a mouse) opens it
},true);
document.addEventListener('focusout',e=>{ const t=e.target; if(amTxt(t)&&t.dataset.amRo) t.readOnly=true; },true);
// where the program used to put the caret, it now shows where to write — the finger's touch opens it
function amInvite(t){ if(!t) return; t.style.outline='2px solid #b8934a'; t.style.outlineOffset='1px';
  setTimeout(()=>{ t.style.outline=''; t.style.outlineOffset=''; },2600); }
// the tag card is the three screens' shared core, word for word (332) — its own focus() stays in the text, and on the
// iPad a locked field asked for the caret by the program is shown instead (the measurement screen keeps its caret)
for(const P of [HTMLInputElement.prototype,HTMLTextAreaElement.prototype]){ const f=P.focus;
  P.focus=function(o){ if(this.dataset&&this.dataset.amRo&&this.readOnly){ amInvite(this); return; } return f.call(this,o); }; }
$('mImport').onclick=()=>$('file').click();     // slice 2 (decision 42): the reverse button
$('file').addEventListener('change',e=>{
  const f=e.target.files[0]; e.target.value='';
  if(!f) return;
  // one picker, recognized by content (decision 37): a .json is a SHEET — it loads
  // into the open work; a .glb is a work package — it boots the engine
  if(/\.json$/i.test(f.name||'')){
    if(!window.__am){
      $('err').textContent='זהו גיליון, לא קובץ עבודה. יש לפתוח קודם את קובץ העבודה (.glb), ואז לטעון את הגיליון.';
      return;
    }
    f.text().then(t=>{window.__am.applySheet(amSheetJson(t));})
      .catch(ex=>amTell('טעינת הגיליון נכשלה:\n'+((ex&&ex.message)||ex)));
    return;
  }
  // second work (the coordinator 25/12): a work is open — it is saved, and the page is loaded again for the new one
  if(window.__am&&window.__am.handover){ amNextGo(f); return; }
  amOpenWork(f.arrayBuffer(),f.size);
});
// 484: the planimeter while the file is read and the work built — the build itself holds the page, so the
// drawing may stand still for its length; it is on the screen from the moment the file is chosen
function amOpenWork(bufP,size){
  const veil=$('amLoad'), hide=()=>{ veil.style.display='none'; };
  $('amLoadMsg').textContent='פותח את העבודה…'; veil.style.display='flex';
  if(window.__pmStart) window.__pmStart('פותח את העבודה',{size:size/1048576});
  bufP.then(buf=>new Promise(res=>requestAnimationFrame(()=>requestAnimationFrame(()=>res(buf)))))
    .then(buf=>{ load(buf); if(window.amInvalidate) window.amInvalidate(6000);   // 523: the textures decode after it
      if(window.__pmFinish) window.__pmFinish(hide); else hide(); })
    .catch(ex=>{ if(window.__pmStop) window.__pmStop(); hide();
      const P=$('amCutPanel'); if(P) P.dataset.pm='';   // its cut goes on: the drawing in the corner, stopped above, starts again
      if(window.__am) amTell('פתיחת הקובץ נכשלה:\n'+ex.message);   // 25/12: a work is open — the opening screen, where the line below stands, is hidden
      else $('err').textContent='שגיאה: '+ex.message;});
}
// second work: the open work's copy, under its own name, written and read back (window.__am.handover); then the new file
// in its store, and the page again. A copy that could not be written: nothing is loaded — the person is told, and chooses
async function amNextGo(f){
  const veil=$('amLoad'), hide=()=>{ veil.style.display='none'; };
  $('amLoadMsg').textContent='פותח את העבודה…'; veil.style.display='flex';   // over the model: no stroke begins on it
  let buf;   // the file read first: one that does not fit is said, nothing saved, nothing loaded again (as 1.8.26)
  try{ buf=await f.arrayBuffer(); amReadWork(buf); }
  catch(ex){ hide(); amTell('פתיחת הקובץ נכשלה:\n'+((ex&&ex.message)||ex)); return; }
  $('amLoadMsg').textContent='שומר את העבודה הפתוחה…';
  let h; try{ h=await window.__am.handover(); }catch(ex){ h={ok:false,why:String((ex&&ex.message)||ex)}; }
  window.__amNextLast=h;   // QA
  if(!h||!h.ok){
    hide();
    const v=await amAsk('העבודה הפתוחה לא נשמרה באייפד, ולכן העבודה החדשה עוד לא נפתחה.\n'
      +'כדאי לחזור אליה ולייצא את הגיליון. אפשר גם להמשיך בלי לשמור, ואז השינויים מאז הייצוא האחרון יאבדו.',
      [{t:'לחזור לעבודה',v:'back',primary:true},{t:'להמשיך בלי לשמור',v:'go'}],'back');
    if(v!=='go') return;
    veil.style.display='flex';
  }
  $('amLoadMsg').textContent='פותח את העבודה…';
  const why=await amNextPut({name:f.name,size:f.size,arrayBuffer:()=>Promise.resolve(buf)});
  if(why){ try{ sessionStorage.setItem('amNextWhy',/quota/i.test(why)?'space':'store'); }catch(_){} }
  location.reload();
}
// the page that comes up: a line when the file could not wait for it, and the waiting file opened (deleted first)
function amNextBoot(){
  let why=''; try{ why=sessionStorage.getItem('amNextWhy')||''; sessionStorage.removeItem('amNextWhy'); }catch(_){}
  if(why) $('err').textContent=(why==='space'
    ?'אין באייפד מקום להעביר את קובץ העבודה החדש. אפשר לבחור אותו שוב כאן.'
    :'קובץ העבודה החדש לא הועבר. אפשר לבחור אותו שוב כאן.');
  return amNextTake().then(n=>{ window.__amNextBooted=!!(n&&n.buf);   // QA
    if(n&&n.buf) amOpenWork(Promise.resolve(n.buf),n.size||n.buf.byteLength); });
}
setTimeout(amNextBoot,0);   // after the whole script: load() and what it reads are defined
if('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
function amPlanimeterMarkup(){
  // the logo's A, written counter-clockwise (decision 350): a polar planimeter reads a
  // positive area only when the outline is traced in the positive sense. The outline is
  // written here once and drawn twice — the faint shape and the tracer's line (S2 reads it here)
  const OUTLINE='M118,60 C112,60 110,64 106,74 C90,108 72,162 58,206 C50,230 38,254 44,266 C50,276 76,272 82,258 C90,238 92,212 100,190 C108,174 134,176 140,190 C148,212 150,238 156,260 C162,274 186,278 194,270 C200,262 186,250 178,232 C164,200 154,166 146,134 C138,104 132,74 118,60 Z';
  return '<style>'
    +'#planim{margin-bottom:-6px;max-height:42vh}'   // 358: in a short window the centred column pushed the drawing off the top
    +'#pmCount{font:500 22px/1 ui-monospace,Consolas,monospace;font-variant-numeric:tabular-nums;color:var(--amber);letter-spacing:.06em;text-align:center;direction:rtl}'
    +'#pmCount .u{font:400 14px var(--sans);color:var(--dim);letter-spacing:0}'
    +'#pmNum{display:inline-block;min-width:5ch}'
    +'</style>'
    +'<svg id="planim" viewBox="0 0 330 300" width="286" height="260">'
    +'<path id="pmBlob" fill="#d8cdb8" fill-opacity=".13" stroke="#6b5f4c" stroke-width="2.4" stroke-linejoin="round" d="'+OUTLINE+'"/>'
    +'<path id="pmTrace" fill="none" stroke="var(--amber)" stroke-width="5" stroke-linecap="round" stroke-linejoin="round" d="'+OUTLINE+'"/>'
    +'<line id="pmA1" stroke="var(--amber)" stroke-width="3" stroke-linecap="round"/>'
    +'<line id="pmA2" stroke="var(--amber)" stroke-width="3" stroke-linecap="round"/>'
    +'<g id="pmCar">'
    +'<rect x="-20" y="-6" width="40" height="12" rx="1.5" fill="var(--bg)" stroke="var(--amber)" stroke-width="2.4"/>'
    +'<g id="pmG1"></g><g id="pmG2"></g>'
    +'</g>'
    +'<circle cx="300" cy="220" r="13" fill="var(--amber)"/>'
    +'<circle cx="300" cy="220" r="7" fill="none" stroke="var(--bg)" stroke-width="2"/>'
    +'<circle id="pmEl" r="9" fill="var(--bg)" stroke="var(--amber)" stroke-width="3"/>'
    +'<circle id="pmTp" r="5.5" fill="#e9e0cd"/>'
    +'</svg>'
    +'<div id="pmCount"><span id="pmNum" dir="ltr">0.0</span> <span class="u">מילימטר רבוע</span></div>';
}
// The polar planimeter (decisions 350–351). The logo's A is traced once, counter-clockwise,
// so the instrument reads a positive area. The elbow is solved by real inverse kinematics on
// one fixed branch; the measuring wheel sits on the tracer arm with its axle along the arm,
// so it turns only by the component of its own motion perpendicular to the arm, and the
// counting gear is meshed to it by the tooth ratio. Around the closed outline the wheel's net
// roll s gives the area as L2·s (Amsler: pole outside, neither arm makes a full turn), and the
// counter shows exactly that — midway it is an instrument reading, not a partial area.
// Pole, arm lengths and branch were searched so every point of the A is reachable with a wide
// margin from the straight-arm singularities and the elbow never leaves the canvas; S2 re-runs
// the linkage from these constants and checks the reading against the shoelace area.
function amPlanimeterMount(host){
  if(!host){console.warn('planimeter: no host element');return;}
  if(!document.getElementById('planim')) host.innerHTML=amPlanimeterMarkup();
  host.style.display='contents';                        // the drawing and the counter stay items of the veil's own column
  const path=document.getElementById('pmBlob');
  if(!path){console.warn('planimeter: #pmBlob missing');return;}
  const $$=id=>document.getElementById(id), NS='http://www.w3.org/2000/svg';
  const trace=$$('pmTrace'), a1=$$('pmA1'), a2=$$('pmA2'), el=$$('pmEl'), tp=$$('pmTp'),
        car=$$('pmCar'), g1=$$('pmG1'), g2=$$('pmG2'), cnt=$$('pmNum'), svg=$$('planim');
  const P={x:300,y:220}, L1=184, L2=186, BR=1;          // pole, pole arm, tracer arm, elbow branch
  const CAR=44;                                         // carriage centre: distance from the elbow along the tracer arm
  const MOD=1.4, TOOTH=3, NW=7, NC=14;                  // module, tooth length, teeth: measuring wheel, counting gear
  const RW=MOD*NW/2, RC=MOD*NC/2, XW=(RW+RC)/2, GY=-15; // pitch radii; gear centres in the carriage frame
  const CW=CAR-XW;                                      // the wheel's contact point on the arm, from the elbow
  function gear(g,N,R,x){                               // the logo's gear: a ring, radial teeth, a hub
    g.innerHTML='';
    const w=document.createElementNS(NS,'g'); w.setAttribute('transform','translate('+x+' '+GY+')'); g.appendChild(w);
    const r=document.createElementNS(NS,'g'); w.appendChild(r);
    const add=(t,at)=>{const e=document.createElementNS(NS,t);for(const k in at)e.setAttribute(k,at[k]);r.appendChild(e);};
    const r0=R-TOOTH/2;
    add('circle',{r:r0,fill:'var(--bg)',stroke:'var(--amber)','stroke-width':2.2});
    add('circle',{r:Math.max(0.9,r0*0.22),fill:'var(--amber)'});
    for(let k=0;k<N;k++){const a=2*Math.PI*k/N, c=Math.cos(a), s=Math.sin(a);
      add('line',{x1:r0*c,y1:r0*s,x2:(r0+TOOTH)*c,y2:(r0+TOOTH)*s,stroke:'var(--amber)','stroke-width':2.2,'stroke-linecap':'round'});}
    return r;
  }
  const rotW=gear(g1,NW,RW,XW), rotC=gear(g2,NC,RC,-XW);   // wheel on the elbow side, counter on the tracer side (as in the logo)
  const L=path.getTotalLength();
  function pose(T){                                     // tracer point -> elbow, unit tracer arm (elbow->tracer)
    const dx=T.x-P.x, dy=T.y-P.y, d=Math.hypot(dx,dy)||1e-6;
    const a=(L1*L1-L2*L2+d*d)/(2*d), h=Math.sqrt(Math.max(L1*L1-a*a,0));
    const E={x:P.x+a*dx/d-BR*h*dy/d, y:P.y+a*dy/d+BR*h*dx/d};
    return {E, u:{x:(T.x-E.x)/L2, y:(T.y-E.y)/L2}};
  }
  // the wheel's roll along the whole loop, once: ds = dW·n, with n the arm's normal in the
  // mathematical frame (y up). Per frame the roll is read from this table by arc length.
  const K=2400, S=new Float64Array(K+1);
  { let prev=null;
    for(let i=0;i<=K;i++){
      const T=path.getPointAtLength(Math.min(L*i/K,L)), q=pose(T), W={x:q.E.x+CW*q.u.x, y:q.E.y+CW*q.u.y};
      S[i]= i? S[i-1] + ((W.x-prev.W.x)*prev.n.x - (W.y-prev.W.y)*prev.n.y + (W.x-prev.W.x)*q.u.y - (W.y-prev.W.y)*q.u.x)/2 : 0;
      prev={W, n:{x:q.u.y, y:q.u.x}};
    }
  }
  const roll=f=>{const x=Math.max(0,Math.min(1,f))*K, i=Math.min(K-1,Math.floor(x)); return S[i]+(S[i+1]-S[i])*(x-i);};
  trace.style.strokeDasharray=L; trace.style.strokeDashoffset=L;
  // the reading in square millimetres of the A as drawn: drawing units -> CSS px -> CSS mm
  // (a CSS mm is 96/25.4 px by definition; on a screen scaled other than 100% the ruler differs)
  const MM=svg.width.baseVal.value/svg.viewBox.baseVal.width*25.4/96;
  const set=(e,at)=>{for(const k in at)e.setAttribute(k,at[k]);};
  let said=null, at=-1; const STILL=0.4/(L*svg.width.baseVal.value/svg.viewBox.baseVal.width||1);   // a step under 0.4 of a pixel is not seen, and is not drawn
  function draw(f){
    at=f; const T=path.getPointAtLength(f*L), q=pose(T), E=q.E, u=q.u, s=roll(f);
    set(a1,{x1:P.x,y1:P.y,x2:E.x,y2:E.y});
    set(a2,{x1:E.x-16*u.x,y1:E.y-16*u.y,x2:T.x,y2:T.y});            // the arm runs a little past the elbow, as in the logo
    set(el,{cx:E.x,cy:E.y}); set(tp,{cx:T.x,cy:T.y});
    const C={x:E.x+CAR*u.x, y:E.y+CAR*u.y}, psi=Math.atan2(-u.y,-u.x)*180/Math.PI;
    car.setAttribute('transform','translate('+C.x+' '+C.y+') rotate('+psi+')');
    const tw=s/RW, tc=Math.PI/NC-(NW/NC)*(tw-Math.PI);           // rolling contact at the pitch circles, teeth in mesh
    rotW.setAttribute('transform','rotate('+(tw*180/Math.PI)+')');
    rotC.setAttribute('transform','rotate('+(tc*180/Math.PI)+')');
    trace.style.strokeDashoffset=L*(1-f);
    const now=(L2*s*MM*MM).toFixed(1); if(now!==said){ said=now; if(cnt.firstChild) cnt.firstChild.data=now; else cnt.textContent=now; }   // the same text node: a new one a frame stayed until the next sweep
  }
  // progress (351): the server reports none. The pace (352): one loop per operation at an even
  // speed, reaching 95% at the expected time. That time is the server's own estimate where
  // there is one; otherwise this machine's last runs of the same kind — the median time per
  // face (per MB while a scan is taken in) times the size now. With neither, the old curve:
  // quick at first and never past 92%. A run longer than expected keeps creeping, never
  // stopping and never closing the loop; when the work ends the rest is traced at the same
  // pace, within 2 s, and the final reading holds for a moment. Only successes are recorded.
  const TAU=8000, CAP=0.92, LEAD=0.95, HOLD=300, STORE='amPmTimes', KEEP=8;
  const kindOf=m=>String(m||'').replace(/[:(].*$/,'').replace(/[\d.,]+/g,'').replace(/…/g,'').trim();
  const sizeNow=o=>{ if(o&&o.size>0) return o.size; try{ return NSCAN>0?NSCAN:0; }catch(_){ return 0; } };
  const past=()=>{ try{ return JSON.parse(localStorage.getItem(STORE)||'{}')||{}; }catch(_){ return {}; } };
  function expect(kind,size){
    const h=past()[kind]; if(!Array.isArray(h)||!h.length) return 0;
    const r=h.map(x=>size>0&&x.z>0? x.ms*size/x.z : x.ms).filter(v=>v>0).sort((a,b)=>a-b);
    return r.length? r[r.length>>1] : 0;
  }
  function record(run,ms){
    if(!run.kind) return;
    try{ const all=past(); all[run.kind]=(Array.isArray(all[run.kind])?all[run.kind]:[]).concat([{ms:Math.round(ms),z:run.size}]).slice(-KEEP);
         localStorage.setItem(STORE,JSON.stringify(all)); }catch(_){}
  }
  let raf=null, run={t0:0,T:0,kind:'',size:0}, fin=null, fall=null, prog=null;
  const runF=t=>!run.T? CAP*t/(t+TAU)
                : t<=run.T? LEAD*t/run.T : LEAD+(1-LEAD)*0.8*(1-Math.exp(-(t-run.T)/run.T));
  // 468: a REAL fraction (the map's cut reports its stages and tiles). The tracer catches up
  // with the reported fraction quickly, then creeps toward the next expected value — at most
  // most of the way to it, never past it, and never back. The time pace above is not used then.
  const CATCH=350, CREEP=9000, REACH=0.9;
  function progF(ms){
    const dt=prog.t? Math.max(0,Math.min(250,ms-prog.t)) : 0; prog.t=ms;
    const behind=prog.shown<prog.f-1e-4, goal=behind? prog.f : prog.f+REACH*(prog.next-prog.f);
    if(goal>prog.shown) prog.shown+=(goal-prog.shown)*(1-Math.exp(-dt/(behind?CATCH:CREEP)));
    return prog.shown;
  }
  function frame(ms){
    // 555: a run that asks for fewer drawings (the measurement screen's cut behind the view) skips the frames between them
    if(run&&run.fps&&!fin&&ms-(run.drawn||0)<1000/run.fps){ raf=requestAnimationFrame(frame); return; }
    if(run) run.drawn=ms;
    let f;
    if(!fin) f=prog? progF(ms) : runF(ms-run.t0);
    else{ const x=Math.min(1,(ms-fin.t)/fin.dur); f=fin.f0+(1-fin.f0)*(run.T? x : 1-Math.pow(1-x,3));
      if(ms-fin.t>=fin.dur+HOLD){ draw(1); const cb=fin.cb; stop(); cb(); return; } }
    if(Math.abs(f-at)>=STILL||f>=1) draw(f); raf=requestAnimationFrame(frame);
  }
  function stop(){ if(raf){cancelAnimationFrame(raf); raf=null;} clearTimeout(fall); fin=null; prog=null; }
  draw(0);
  window.__pmStart=(msg,opt)=>{
    if(raf&&!fin) return;
    stop();
    const kind=kindOf(msg), size=sizeNow(opt), est=opt&&opt.est>0? opt.est*1000 : 0;
    run={t0:performance.now(), T:est||expect(kind,size), kind, size};
    if(opt&&opt.progress){ run.T=0; prog={f:0,next:0,shown:0,t:0}; }   // 468: driven by __pmProgress, not by the clock
    if(opt&&opt.fps>0) run.fps=+opt.fps;   // 555
    draw(0); raf=requestAnimationFrame(frame);
  };
  // 468: the work's own fraction (0..1), and where its next report is expected to land
  window.__pmProgress=(frac,next)=>{
    if(!raf||fin) return;
    const f=Math.max(0,Math.min(1,+frac||0)), nx=Math.max(f,Math.min(1,+next||0));
    if(!prog) prog={f:0,next:0,shown:runF(performance.now()-run.t0),t:0};
    prog.f=Math.max(prog.f,f); prog.next=Math.max(prog.next,nx,prog.f);
  };
  window.__pmStop=stop;                                           // don't burn CPU when hidden
  window.__pmFinish=cb=>{
    if(!raf||fin){ stop(); cb(); return; }
    const now=performance.now(), f0=prog? prog.shown : runF(now-run.t0);
    if(!prog) record(run, now-run.t0);                             // a run driven by real progress teaches the pace nothing
    const dur=run.T? Math.max(250,Math.min(1700,(1-f0)*run.T/LEAD)) : 400+1300*(1-f0);
    fin={t:now, f0, dur, cb};
    fall=setTimeout(()=>{ if(fin&&fin.cb===cb){ stop(); cb(); } }, dur+HOLD+400);   // a throttled frame loop must not keep the screen shut
  };
  window.__pmModel={P,L1,L2,BR,CW,MM,len:L,roll:()=>roll(1),run:()=>run,pace:t=>runF(t),expect,kindOf,prog:()=>prog};         // for the QA layer and for inspection
}
amPlanimeterMount($('pmHost'));   // 484
const STANDALONE=matchMedia('(display-mode: standalone)').matches||!!navigator.standalone;
// installed (home-screen) mode is always fullscreen — the button only serves browser tabs
if(STANDALONE) $('mFull').style.display='none';

/* ---- field anchors (decision 19): refuse to work from a Safari TAB on iPad —
   there the 7-day storage eviction applies and work silently dies; and show a
   visible ready-for-field badge once every shell asset is provably cached ---- */
const IOS=/iPad|iPhone/.test(navigator.userAgent)||
          (navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
if(IOS&&!STANDALONE){
  $('openBtn').style.display='none';
  $('install').style.display='block';
}
const SHELL=['index.html','viewer.js','three.min.js','manifest.webmanifest',
             'icon-180.png','icon-512.png'];   // must mirror sw.js ASSETS (S13 guards)
function checkReady(tries){
  if(!('caches' in window)){$('ready').textContent='';return;}
  Promise.all(SHELL.map(a=>caches.match(a,{ignoreSearch:true})))
    .then(rs=>{
      if(rs.every(Boolean)){
        $('ready').textContent='✓ מוכן לשטח — עובד גם בלי רשת · '+$('ver').textContent;
        $('ready').style.color='#38b000';
      } else if(tries>0){
        setTimeout(()=>checkReady(tries-1),3000);
      } else {
        $('ready').textContent='טרם נשמר לעבודה ללא רשת — כדאי להישאר מחוברים לרשת עוד רגע ולפתוח שוב';
        $('ready').style.color='#b8934a';
      }
    }).catch(()=>{$('ready').textContent='';});
}
checkReady(5);
$('mFull').onclick=()=>{
  const el=document.documentElement;
  const f=el.requestFullscreen||el.webkitRequestFullscreen;
  if(f) f.call(el);
};

/* ================= load a work package and start the engine ================== */
// 449: the model on the mean of its points, in place — the measurement screen's centre
function amCentre(pos){
  const n=pos.length/3; if(!n) return [0,0,0];
  let cx=0,cy=0,cz=0; for(let i=0;i<pos.length;i+=3){ cx+=pos[i]; cy+=pos[i+1]; cz+=pos[i+2]; }
  cx/=n; cy/=n; cz/=n;
  for(let i=0;i<pos.length;i+=3){ pos[i]-=cx; pos[i+1]-=cy; pos[i+2]-=cz; }
  return [cx,cy,cz];
}
// 25/12 (second work): the reading of a work file, alone. A file chosen while a work is open is read here first — one that
// does not fit is said in a window, and that work stays as it was (its cut goes on), before anything is saved or loaded again
function amReadWork(buf){
  const g=parseGLB(buf);
  const am=g.json.asset&&g.json.asset.extras&&g.json.asset.extras.amWork;
  if(!am) throw new Error('הקובץ אינו נושא נתוני עבודה (amWork).');
  if(am.schemaVersion>3) throw new Error('הקובץ נוצר בגרסה חדשה מדי — יש לעדכן את גרסת האייפד.');
  const acc=g.json.accessors, app=am.appData;
  const pos=bview(g,g.bin,acc[0].bufferView,Float32Array);
  const uv=bview(g,g.bin,acc[1].bufferView,Float32Array);
  const area=bview(g,g.bin,app.area,Float32Array);
  const qprob=bview(g,g.bin,app.prob,Uint8Array);
  const sfb=(app.sfeat!==undefined)?bview(g,g.bin,app.sfeat,Uint8Array):null;   // 675ב: the learning's channels a sub-face
  const lum=bview(g,g.bin,app.lum,Uint8Array);
  const CNT=(app.cnt!==undefined)?bview(g,g.bin,app.cnt,Uint8Array):null;
  const roi0=(app.roi0!==undefined)?bview(g,g.bin,app.roi0,Uint8Array):null;
  // schema 2 (decision 42): the file may carry its sheet — the work rides with the file
  let sheet=null;
  if(app.sheet!==undefined){
    try{sheet=JSON.parse(new TextDecoder().decode(bview(g,g.bin,app.sheet)));}
    catch(_){sheet=null;}                        // a bad sheet must not block the model
  }
  const img=bview(g,g.bin,g.json.images[0].bufferView);
  return {am,pos,uv,area,qprob,sfb,lum,CNT,roi0,sheet,img};
}
function load(buf){
  const {am,pos,uv,area,qprob,sfb,lum,CNT,roi0,sheet,img}=amReadWork(buf);
  // 25/12 (the coordinator): only here, with the whole file read, does the open work give way. A file that does not fit is said in
  // a window and that work stays open — stopped above, its cut was lost, and the strokes that waited for it
  if(window.__amCutCancel) window.__amCutCancel();   // 555: the work open before stops its cut
  if(window.__amLaterDrop) window.__amLaterDrop();   // fix-cutbrush: and what waited for that cut was drawn on it
  AM=am;
  // 449 (Eli, 05/10: "the polygons, the ruler and the tape are off the model"): the measurement screen centres
  // the model on the mean of its points (core.quantize_positions) and the sheet's points — rings, rulers, tapes,
  // counters, tags — are written in that frame; the package carries the model where it was scanned. Centred
  // here the same way, the iPad and the computer share one frame (on Eli's work the shift was 3 m)
  amCropOrg=amCentre(pos);     // 721: the display crops — and only they — are written in the model's coordinates (the computer's)

  const image=new Image();
  image.onload=()=>{
    const tex=new THREE.Texture(image);
    tex.flipY=false;                            // uv are glTF-style (v down) by export
    if('SRGBColorSpace' in THREE) tex.colorSpace=THREE.SRGBColorSpace;
    tex.anisotropy=renderer.capabilities.getMaxAnisotropy();
    tex.minFilter=THREE.LinearFilter; tex.magFilter=THREE.LinearFilter;
    tex.generateMipmaps=false;                  // max sharpness, same as the desktop editor
    tex.needsUpdate=true;
    engine(am,pos,uv,area,qprob,lum,CNT,roi0,tex,sheet,sfb);
    $('hello').style.display='none';
    $('bar').style.display='block';           // 322: rows of zones, not one flex row
    $('side').style.display='flex';
    URL.revokeObjectURL(image.src);
  };
  image.onerror=()=>{$('err').textContent='טעינת הטקסטורה נכשלה.';};
  image.src=URL.createObjectURL(new Blob([img],{type:'image/jpeg'}));
}

/* ================= the marking engine (port of the desktop editor IIFE) ======= */
function engine(am,pos,uv,area,qprob,lum,CNT,roi0,tex,sheet,sfb){
  // fix-cutbrush (the coordinator, 25/12): this work's recovery copy, under the name it opened with. Every path of the copy in
  // this work goes through these, bound to AM_KEY here: a save still due when another work opens in the page keeps to its own
  const AM_KEY=jobKeyOf(am);
  const snapPut=s=>SNAP_AT.put(s,AM_KEY), snapDrop=()=>SNAP_AT.drop(AM_KEY), snapRead=()=>SNAP_AT.read(AM_KEY),
        asideRead=()=>SNAP_AT.aread(AM_KEY), asideKeep=(sn,why)=>SNAP_AT.keep(sn,why,AM_KEY), asideDrop=it=>SNAP_AT.adrop(it,AM_KEY);
  window.__amSnapQA={key:()=>AM_KEY, on:()=>amSnapOn, soon:()=>amSnapSoon()};   // QA: the name this work saves under, and its next save asked for
  const N=am.Nsub, SPF=am.spf, SUBK=am.sub, FO=am.Fo;    // 679: the package no longer carries the twelve features
  const OFF=new Uint32Array(FO+1);
  for(let fo=0;fo<FO;fo++) OFF[fo+1]=OFF[fo]+(CNT?CNT[fo]:SPF);
  const FACEOF=new Uint32Array(N);
  for(let fo=0;fo<FO;fo++) for(let t=OFF[fo];t<OFF[fo+1];t++) FACEOF[t]=fo;
  const prob=new Float32Array(N);
  for(let i=0;i<N;i++) prob[i]=qprob[i]/255;

  // per-sub-face centroid + spatial hash grid for fast brush/grow queries
  const cen=new Float32Array(N*3);
  for(let f=0;f<N;f++)for(let k=0;k<3;k++)
    cen[f*3+k]=(pos[(3*f)*3+k]+pos[(3*f+1)*3+k]+pos[(3*f+2)*3+k])/3;
  const CELL=0.15, grid=new Map();
  const ckey=(ix,iy,iz)=>ix*73856093 ^ iy*19349663 ^ iz*83492791;
  for(let f=0;f<N;f++){
    const k=ckey(Math.floor(cen[f*3]/CELL),Math.floor(cen[f*3+1]/CELL),Math.floor(cen[f*3+2]/CELL));
    let a=grid.get(k); if(!a){a=[];grid.set(k,a);} a.push(f);
  }

  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.BufferAttribute(pos,3));
  geo.setAttribute('uv',new THREE.BufferAttribute(uv,2));
  const colors=new Float32Array(N*9); colors.fill(1);
  const colAttr=new THREE.BufferAttribute(colors,3); geo.setAttribute('aCol',colAttr);
  const flats=new Float32Array(N*3);
  const flatAttr=new THREE.BufferAttribute(flats,1); geo.setAttribute('aFlat',flatAttr);
  // the stipple level per sub-face, so every layer carries its own (slice 4)
  const dess=new Float32Array(N*3).fill(0.6);
  let amCF=null;   // 494: the sub-faces recoloured since the last frame (amColMark/amColFlush)
  const desAttr=new THREE.BufferAttribute(dess,1);
  geo.setAttribute('aDes',desAttr);
  // ---- which sub-faces are reconstructed surface (decision 166) ------------------
  // Membrane faces are appended LAST by membrane_union and sub-faces are counted in
  // face order, so the patch is a contiguous tail: one index describes all of it,
  // and no sub-face-to-face map is needed (the read-only viewer has none). Absent
  // the field there is no patch, the flag stays 0 everywhere, and every pixel is
  // what it was.
  const PATCH0=(typeof am.patch0==='number')?am.patch0:N;
  // 1206 (1): no built surface — no aPatch, aPN, aBand (60 B a sub-face, in memory and on the card); the shader takes 0
  const AM_NOPATCH=!(N>PATCH0);
  if(!AM_NOPATCH){ const patchf=new Float32Array(N*3);
    for(let i=PATCH0*3;i<N*3;i++) patchf[i]=1;
    geo.setAttribute('aPatch',new THREE.BufferAttribute(patchf,1)); }
  /* ---- 374: THE SHAPE OF A BUILT SURFACE ------------------------------------------------
     Eli, 30/09: "add to the built surfaces (holes + continuation + volumes) a texture that helps
     to understand their shape, and a thin dark line at sharp corners — from some angles they
     look completely flat". His choice: smooth shading with a corner line, and the contour
     lines (246/247: 2 cm, from each surface's own mean plane). One routine, the same in every
     screen: from a triangle soup (9 numbers a face) it gives, per corner, a SMOOTH normal
     (averaged only over the faces round a point that turn less than AM_SMOOTH_DEG from this
     one, so a corner stays a corner), the signed distance from its surface's mean plane (the
     contour's height), and the segments of every edge that is sharp or on the border. */
  const AM_SMOOTH_DEG=40, AM_EDGE_DEG=28;
  function amSynthDecor(P, nf){
    const q=v=>Math.round(v*1e5);
    const vid=new Int32Array(nf*3), map=new Map(); let nv=0;
    for(let k=0;k<nf*3;k++){
      const key=q(P[k*3])+','+q(P[k*3+1])+','+q(P[k*3+2]);
      let id=map.get(key); if(id===undefined){ id=nv++; map.set(key,id); }
      vid[k]=id;
    }
    const fn=new Float32Array(nf*3), fa=new Float32Array(nf);
    for(let f=0;f<nf;f++){
      const o=f*9;
      const ux=P[o+3]-P[o],uy=P[o+4]-P[o+1],uz=P[o+5]-P[o+2], vx=P[o+6]-P[o],vy=P[o+7]-P[o+1],vz=P[o+8]-P[o+2];
      let nx=uy*vz-uz*vy, ny=uz*vx-ux*vz, nz=ux*vy-uy*vx; const l=Math.hypot(nx,ny,nz);
      fa[f]=0.5*l; if(l>1e-15){ nx/=l; ny/=l; nz/=l; }
      fn[f*3]=nx; fn[f*3+1]=ny; fn[f*3+2]=nz;
    }
    // the faces round each point
    const cnt=new Int32Array(nv+1);
    for(let k=0;k<nf*3;k++) cnt[vid[k]+1]++;
    for(let i=0;i<nv;i++) cnt[i+1]+=cnt[i];
    const fill=cnt.slice(0,nv), inc=new Int32Array(nf*3);
    for(let k=0;k<nf*3;k++) inc[fill[vid[k]]++]=(k/3)|0;
    const cs=Math.cos(AM_SMOOTH_DEG*Math.PI/180);
    const pn=new Float32Array(nf*9);
    for(let k=0;k<nf*3;k++){
      const f=(k/3)|0, v=vid[k], ax=fn[f*3],ay=fn[f*3+1],az=fn[f*3+2];
      let sx=0,sy=0,sz=0;
      for(let t=cnt[v];t<cnt[v+1];t++){
        const g=inc[t], bx=fn[g*3],by=fn[g*3+1],bz=fn[g*3+2];
        // a patch's winding may run either way on a double-sided surface: the turn is measured unsigned
        const d=ax*bx+ay*by+az*bz, s=d<0?-1:1;
        if(Math.abs(d)>=cs){ sx+=s*bx*fa[g]; sy+=s*by*fa[g]; sz+=s*bz*fa[g]; }
      }
      const l=Math.hypot(sx,sy,sz)||1;
      pn[k*3]=sx/l; pn[k*3+1]=sy/l; pn[k*3+2]=sz/l;
    }
    // the pieces, and each one's mean plane: the contours' height is the distance from it
    const par=new Int32Array(nv); for(let i=0;i<nv;i++) par[i]=i;
    const root=a=>{ while(par[a]!==a){ par[a]=par[par[a]]; a=par[a]; } return a; };
    for(let f=0;f<nf;f++){ const a=root(vid[f*3]), b=root(vid[f*3+1]), c=root(vid[f*3+2]); par[b]=a; par[root(c)]=a; }
    const acc=new Map();
    for(let k=0;k<nf*3;k++){
      const r=root(vid[k]); let A=acc.get(r); if(!A){ A=[0,0,0,0, 0,0,0,0,0,0]; acc.set(r,A); }
      A[0]+=P[k*3]; A[1]+=P[k*3+1]; A[2]+=P[k*3+2]; A[3]++;
    }
    for(const A of acc.values()){ A[0]/=A[3]; A[1]/=A[3]; A[2]/=A[3]; }
    for(let k=0;k<nf*3;k++){
      const A=acc.get(root(vid[k])), dx=P[k*3]-A[0], dy=P[k*3+1]-A[1], dz=P[k*3+2]-A[2];
      A[4]+=dx*dx; A[5]+=dx*dy; A[6]+=dx*dz; A[7]+=dy*dy; A[8]+=dy*dz; A[9]+=dz*dz;
    }
    const plane=new Map();
    for(const [r,A] of acc){
      // the direction of least spread (power iteration on trace*I - C, as patchBandPlane)
      const tr=A[4]+A[7]+A[9], m=[tr-A[4],-A[5],-A[6], -A[5],tr-A[7],-A[8], -A[6],-A[8],tr-A[9]];
      let x=0.5773,y=0.5774,z=0.5775;
      for(let it=0;it<48;it++){
        const X=m[0]*x+m[1]*y+m[2]*z, Y=m[3]*x+m[4]*y+m[5]*z, Z=m[6]*x+m[7]*y+m[8]*z;
        const l=Math.hypot(X,Y,Z); if(l<1e-20) break; x=X/l; y=Y/l; z=Z/l;
      }
      plane.set(r,[A[0],A[1],A[2],x,y,z]);
    }
    const band=new Float32Array(nf*3);
    for(let k=0;k<nf*3;k++){
      const L=plane.get(root(vid[k]));
      band[k]=(P[k*3]-L[0])*L[3]+(P[k*3+1]-L[1])*L[4]+(P[k*3+2]-L[2])*L[5];
    }
    // the edges: on the border (one face) or sharp (two faces turned more than AM_EDGE_DEG)
    const ce=Math.cos(AM_EDGE_DEG*Math.PI/180), E=new Map(), seg=[];
    for(let f=0;f<nf;f++) for(let c=0;c<3;c++){
      const a=vid[f*3+c], b=vid[f*3+(c+1)%3]; if(a===b) continue;
      const key=a<b?a*nv+b:b*nv+a, e=E.get(key);
      if(e===undefined) E.set(key,[f,c,-1]); else if(e[2]<0) e[2]=f; else e[2]=-2;   // -2: more than two faces
    }
    for(const [key,e] of E){
      let on=false;
      if(e[2]===-1) on=true;
      else if(e[2]>=0){ const f=e[0], g=e[2];
        on=Math.abs(fn[f*3]*fn[g*3]+fn[f*3+1]*fn[g*3+1]+fn[f*3+2]*fn[g*3+2])<ce; }
      if(!on) continue;
      const f=e[0], c=e[1], i=f*3+c, j=f*3+(c+1)%3;
      seg.push(P[i*3],P[i*3+1],P[i*3+2],P[j*3],P[j*3+1],P[j*3+2]);
    }
    return {pn, band, edges:new Float32Array(seg)};
  }
  // the line: dark and thin, with the surface's own fading (its opacity follows the model's)
  const AM_EDGE_RGB=0x140806, AM_EDGE_ALPHA=0.75;
  function amSynthEdges(seg){
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(seg,3));
    const m=new THREE.LineBasicMaterial({color:AM_EDGE_RGB,transparent:true,opacity:AM_EDGE_ALPHA,depthWrite:false});
    // drawn a hair toward the eye: a line exactly in the surface is hidden by it half the time. A share of
  // its own distance (0.15%), not a fixed depth: a fixed one carried it in front of a wall (411)
    m.onBeforeCompile=sh=>{ sh.vertexShader=sh.vertexShader.replace('#include <project_vertex>',
      '#include <project_vertex>\n  mvPosition.xyz*=0.9985;gl_Position=projectionMatrix*mvPosition;'); };
    const L=new THREE.LineSegments(g,m);
    L.renderOrder=2; L.userData.amEdge=true;
    return L;
  }

  // the built surfaces' own normals and contour heights, and their corner lines (374)
  const AM_SYN=(N>PATCH0)?amSynthDecor(geo.attributes.position.array.subarray(PATCH0*9,N*9),N-PATCH0):null;
  if(!AM_NOPATCH){ const pnA=new Float32Array(N*9), bdA=new Float32Array(N*3);
    if(AM_SYN){ pnA.set(AM_SYN.pn,PATCH0*9); bdA.set(AM_SYN.band,PATCH0*3); }
    geo.setAttribute('aPN',new THREE.BufferAttribute(pnA,3)); geo.setAttribute('aBand',new THREE.BufferAttribute(bdA,1)); }
  if(!self.AM_SPK_CELL) self.AM_SPK_CELL={value:0};   // 413: the blot cell, set with the model (1/400 of its diagonal)
  const AM_SYNTH_GLSL=`
  // 374: the built surface's own shade — a SMOOTH normal (from amSynthDecor) at the training's
  // measured contrast, and the contours of 246/247 (2 cm from each surface's mean plane)
  // 413 (Eli, 03/10, sample 9 of nine): fine blots of random shape, half a tone above the colour and
// half below, scattered at random over every built surface. In the model's own space, so they stay on
// it; the cell is a share of the model's diagonal (a cave and a sherd alike); a blot may lie across its
// cell's edge, so the cells round a point are asked too; gone where a blot would be under a pixel.
uniform float amSpkCell;
float amH3(vec3 c){ return fract(sin(dot(c,vec3(127.1,311.7,74.7)))*43758.5453); }
vec3 amSpeckle(vec3 c, vec3 p){
  if(amSpkCell<=0.0) return c;
  vec3 n=abs(cross(dFdx(p),dFdy(p)));
  float ax=(n.x>=n.y&&n.x>=n.z)?1.0:((n.y>=n.z)?2.0:3.0);
  vec2 q=((ax<1.5)?p.yz:((ax<2.5)?p.xz:p.xy))/amSpkCell;
  float w=length(fwidth(q));
  float fade=smoothstep(0.6,1.4,0.30/max(w,1e-6));
  if(fade<=0.0) return c;
  float t=0.0;
  for(int g=0;g<3;g++){
    vec2 qq=q+float(g)*vec2(0.5,0.37)+float(g/2)*vec2(-0.21,0.29);
    vec2 c0=floor(qq);
    for(int i=0;i<9;i++){
      vec2 ce=c0+vec2(float(i-3*(i/3))-1.0,float(i/3)-1.0);
      vec3 k=vec3(ce,ax+4.0*float(g));
      if(amH3(k)>0.9) continue;
      float r=0.30*(0.85+0.15*amH3(k+7.1));
      vec2 d=qq-ce-vec2(amH3(k+1.3),amH3(k+2.9));
      float th=6.2832*amH3(k+9.7); float cs=cos(th); float sn=sin(th);
      d=vec2(cs*d.x+sn*d.y,-sn*d.x+cs*d.y); d.y/=0.75+0.25*amH3(k+8.8);
      float dl=length(d);
      if(dl>1.7*r+w) continue;
      float a=atan(d.y,d.x);
      dl*=1.0+(0.15+0.1*amH3(k+5.1))*sin(2.0*a+6.2832*amH3(k+3.3))+0.08*amH3(k+6.2)*sin(3.0*a+6.2832*amH3(k+4.7))
            +0.05*amH3(k+8.4)*sin(5.0*a+6.2832*amH3(k+5.9));
      t+=((amH3(k+11.3)<0.5)?1.0:-1.0)*(1.0-smoothstep(r-w,r+w,dl));
    }
  }
  return c*(1.0+0.11*clamp(t,-1.0,1.0)*fade);
}
vec3 amSynthShade(vec3 wall, float isPatch, vec3 p, vec3 pn, float band){
    if(isPatch<0.5) return wall;
    vec3 n=(dot(pn,pn)>0.25)?pn:cross(dFdx(p),dFdy(p));
    float l=length(n);
    if(l<1e-12) return wall;
    n/=l;
    float d=abs(dot(n,vec3(0.426790,0.853580,0.298753)));
    vec3 c=wall*(0.5234+0.4766*d);
    float u=band/0.02; float w=fwidth(u); float fade=1.0-smoothstep(0.30,0.75,w);
    if(fade>0.0){ float tri=abs(fract(u)-0.5)*2.0; float lw=clamp(w*2.2,0.06,0.45);
      float ln=1.0-smoothstep(0.0,lw,tri); c*=1.0-0.28*ln*fade; }
    return amSpeckle(c,p);
  }
  `;

  // 374: a volume body's shell drawn as a built surface — its own shade, contours and corner lines.
  // The colour stays the material's (the layer's, or 391's gold when the volume is selected)
  function amSynthShell(o, P, nf, D0){
    const D=D0||amSynthDecor(P, nf);
    o.geometry.setAttribute('aPN',new THREE.BufferAttribute(D.pn,3));
    o.geometry.setAttribute('aBand',new THREE.BufferAttribute(D.band,1));
    const shM=o.material;
    shM.onBeforeCompile=sh=>{if(typeof AM_SPK_CELL!=='undefined') sh.uniforms.amSpkCell=AM_SPK_CELL;   // 413
      sh.vertexShader=sh.vertexShader
        .replace('#include <common>','#include <common>\nattribute vec3 aPN;attribute float aBand;varying vec3 vAPN;varying float vABand;varying vec3 vAPos;')
        .replace('#include <begin_vertex>','#include <begin_vertex>\nvAPN=aPN;vABand=aBand;vAPos=transformed;');
      sh.fragmentShader=sh.fragmentShader
        .replace('#include <common>','#include <common>\nvarying vec3 vAPN;varying float vABand;varying vec3 vAPos;'+AM_SYNTH_GLSL)
        .replace('#include <opaque_fragment>','outgoingLight=amSynthShade(outgoingLight,1.0,vAPos,vAPN,vABand);\n#include <opaque_fragment>');
    };
    if(D.edges.length) o.add(amSynthEdges(D.edges));
    return o;
  }

  geo.computeBoundingSphere();
  // flat-mix marking (user round 11/08): aFlat=1 paints pure colour OVER the texture
  const mat=new THREE.MeshBasicMaterial({map:tex,side:THREE.DoubleSide});    // ---- the marking's look (decision 75: the stipple, option 6) --------------------------
  mat.userData.amCropLine=true;   // 721: the cut's line where the model meets a display crop's wall
    // Ordered Bayer dithering in SCREEN space: the marking is drawn as a lattice of solid
    // colour dots over the untouched wall, the register of the 1968 plates. The layer's own
    // opacity drives dot coverage; the design wheel morphs from the old flat wash (0) to full
    // dots (1), so a clean flat submission stays one wheel-turn away. Screen-space is a
    // property, not a bug: the dots sit like a print screen while the model moves under them.
    const AM_SHADER_FN = `
float amB2(vec2 a){a=floor(a);return fract(a.x*0.5+a.y*a.y*0.75);}
float amBayer(vec2 px){return amB2(px*0.5)*0.25+amB2(px);}
// 335ב (Eli, 29/09 — option ג of the comparison): the mark colour is a CHOSEN hex, and the
// texture is decoded to linear before this runs; the colour went in undecoded, and came out
// paler than chosen. Decoded as the texture is, the law is unchanged and the tone is exact.
vec3 amLin(vec3 c){ return mix(c/12.92, pow((c+0.055)/1.055, vec3(2.4)), step(vec3(0.04045), c)); }
vec3 amStipple(vec3 wall, vec3 col, float a, float lvl){
  col=amLin(col);
  vec3 flatC=wall*mix(vec3(1.0),col,min(a*1.25,1.0));
  float f=clamp((a-0.7)/0.3,0.0,1.0);
  flatC=mix(flatC,col,f*f*0.5);
  if(lvl<=0.001||a<=0.001) return flatC;
  float t=amBayer(floor(gl_FragCoord.xy/3.0));
  vec3 dots=(a>t)?col:wall;
  return mix(flatC,dots,lvl);
}
// 257: a painted area has the wall under it in the SAME pixel, so its stipple can mix
// two colours. A polygon has nothing under it in its own draw call -- it is an overlay
// -- so its stipple works on COVERAGE: at the wheel's end the dot is the layer's own
// colour at full strength and the gap is the model itself, showing through. Same
// lattice, same law, and the mean alpha is unchanged, so the wheel does not add weight.
float amStippleA(float a, float lvl){
  if(lvl<=0.001) return a;
  float t=amBayer(floor(gl_FragCoord.xy/3.0));
  return mix(a,(a>t)?1.0:0.0,lvl);
}
// ---- the closure patch is shaded; the photograph is not (decision 166) ----
// No lights: the scan carries a PHOTOGRAPH that already holds the real lighting
// of the place, and lighting it would multiply that. Only the reconstructed
// patch is shaded, and its flat normal comes from screen derivatives of the
// position — the mechanism this viewer already uses in its no-texture mode.
// The coefficients are MEASURED against the training screen's real
// MeshLambertMaterial (Amb 0.60 + Dir 0.55), fitted in linear space, and
// normalised so the brightest face is exactly 1.0: a patch is never brighter
// than its own colour, only shaded away from the light. Ratio 1.91, training's.
vec3 amPatchShade(vec3 wall, float isPatch, vec3 p){
  if(isPatch<0.5) return wall;
  vec3 c=cross(dFdx(p),dFdy(p));
  float l=length(c);
  if(l<1e-12) return wall;          // a degenerate face keeps its colour, not a NaN
  float d=abs(dot(c/l,vec3(0.426790,0.853580,0.298753)));
  return wall*(0.5234+0.4766*d);
}

// 374: the built surface's own shade — a SMOOTH normal (from amSynthDecor) at the training's
// measured contrast, and the contours of 246/247 (2 cm from each surface's mean plane)
// 413 (Eli, 03/10, sample 9 of nine): fine blots of random shape, half a tone above the colour and
// half below, scattered at random over every built surface. In the model's own space, so they stay on
// it; the cell is a share of the model's diagonal (a cave and a sherd alike); a blot may lie across its
// cell's edge, so the cells round a point are asked too; gone where a blot would be under a pixel.
uniform float amSpkCell;
float amH3(vec3 c){ return fract(sin(dot(c,vec3(127.1,311.7,74.7)))*43758.5453); }
vec3 amSpeckle(vec3 c, vec3 p){
  if(amSpkCell<=0.0) return c;
  vec3 n=abs(cross(dFdx(p),dFdy(p)));
  float ax=(n.x>=n.y&&n.x>=n.z)?1.0:((n.y>=n.z)?2.0:3.0);
  vec2 q=((ax<1.5)?p.yz:((ax<2.5)?p.xz:p.xy))/amSpkCell;
  float w=length(fwidth(q));
  float fade=smoothstep(0.6,1.4,0.30/max(w,1e-6));
  if(fade<=0.0) return c;
  float t=0.0;
  for(int g=0;g<3;g++){
    vec2 qq=q+float(g)*vec2(0.5,0.37)+float(g/2)*vec2(-0.21,0.29);
    vec2 c0=floor(qq);
    for(int i=0;i<9;i++){
      vec2 ce=c0+vec2(float(i-3*(i/3))-1.0,float(i/3)-1.0);
      vec3 k=vec3(ce,ax+4.0*float(g));
      if(amH3(k)>0.9) continue;
      float r=0.30*(0.85+0.15*amH3(k+7.1));
      vec2 d=qq-ce-vec2(amH3(k+1.3),amH3(k+2.9));
      float th=6.2832*amH3(k+9.7); float cs=cos(th); float sn=sin(th);
      d=vec2(cs*d.x+sn*d.y,-sn*d.x+cs*d.y); d.y/=0.75+0.25*amH3(k+8.8);
      float dl=length(d);
      if(dl>1.7*r+w) continue;
      float a=atan(d.y,d.x);
      dl*=1.0+(0.15+0.1*amH3(k+5.1))*sin(2.0*a+6.2832*amH3(k+3.3))+0.08*amH3(k+6.2)*sin(3.0*a+6.2832*amH3(k+4.7))
            +0.05*amH3(k+8.4)*sin(5.0*a+6.2832*amH3(k+5.9));
      t+=((amH3(k+11.3)<0.5)?1.0:-1.0)*(1.0-smoothstep(r-w,r+w,dl));
    }
  }
  return c*(1.0+0.11*clamp(t,-1.0,1.0)*fade);
}
vec3 amSynthShade(vec3 wall, float isPatch, vec3 p, vec3 pn, float band){
  if(isPatch<0.5) return wall;
  vec3 n=(dot(pn,pn)>0.25)?pn:cross(dFdx(p),dFdy(p));
  float l=length(n);
  if(l<1e-12) return wall;
  n/=l;
  float d=abs(dot(n,vec3(0.426790,0.853580,0.298753)));
  vec3 c=wall*(0.5234+0.4766*d);
  float u=band/0.02; float w=fwidth(u); float fade=1.0-smoothstep(0.30,0.75,w);
  if(fade>0.0){ float tri=abs(fract(u)-0.5)*2.0; float lw=clamp(w*2.2,0.06,0.45);
    float ln=1.0-smoothstep(0.0,lw,tri); c*=1.0-0.28*ln*fade; }
  return amSpeckle(c,p);
}
`;

  // Regular dodecahedron, from the marker the user designed (13/08). 20 vertices all at
  // radius exactly 1, 12 pentagons as 36 triangles, un-indexed so each facet corner
  // carries its own UV; every facet maps onto the SAME pentagon in texture space, so one
  // small canvas puts the number on all twelve faces and it reads from any angle.
  const AM_DODE_POS=new Float32Array([0.57735,0.57735,-0.57735,0.35682,0.93417,0,0.57735,0.57735,0.57735,0.57735,0.57735,-0.57735,0.57735,0.57735,0.57735,0.93417,0,0.35682,0.57735,0.57735,-0.57735,0.93417,0,0.35682,0.93417,0,-0.35682,0.57735,-0.57735,0.57735,0.93417,0,0.35682,0.57735,0.57735,0.57735,0.57735,-0.57735,0.57735,0.57735,0.57735,0.57735,0,0.35682,0.93417,0.57735,-0.57735,0.57735,0,0.35682,0.93417,0,-0.35682,0.93417,-0.57735,0.57735,0.57735,0,0.35682,0.93417,0.57735,0.57735,0.57735,-0.57735,0.57735,0.57735,0.57735,0.57735,0.57735,0.35682,0.93417,0,-0.57735,0.57735,0.57735,0.35682,0.93417,0,-0.35682,0.93417,0,0,-0.35682,-0.93417,0,0.35682,-0.93417,0.57735,0.57735,-0.57735,0,-0.35682,-0.93417,0.57735,0.57735,-0.57735,0.93417,0,-0.35682,0,-0.35682,-0.93417,0.93417,0,-0.35682,0.57735,-0.57735,-0.57735,-0.35682,0.93417,0,0.35682,0.93417,0,0.57735,0.57735,-0.57735,-0.35682,0.93417,0,0.57735,0.57735,-0.57735,0,0.35682,-0.93417,-0.35682,0.93417,0,0,0.35682,-0.93417,-0.57735,0.57735,-0.57735,0.93417,0,-0.35682,0.93417,0,0.35682,0.57735,-0.57735,0.57735,0.93417,0,-0.35682,0.57735,-0.57735,0.57735,0.35682,-0.93417,0,0.93417,0,-0.35682,0.35682,-0.93417,0,0.57735,-0.57735,-0.57735,-0.35682,-0.93417,0,0.35682,-0.93417,0,0.57735,-0.57735,0.57735,-0.35682,-0.93417,0,0.57735,-0.57735,0.57735,0,-0.35682,0.93417,-0.35682,-0.93417,0,0,-0.35682,0.93417,-0.57735,-0.57735,0.57735,-0.57735,-0.57735,-0.57735,0,-0.35682,-0.93417,0.57735,-0.57735,-0.57735,-0.57735,-0.57735,-0.57735,0.57735,-0.57735,-0.57735,0.35682,-0.93417,0,-0.57735,-0.57735,-0.57735,0.35682,-0.93417,0,-0.35682,-0.93417,0,-0.93417,0,-0.35682,-0.93417,0,0.35682,-0.57735,0.57735,0.57735,-0.93417,0,-0.35682,-0.57735,0.57735,0.57735,-0.35682,0.93417,0,-0.93417,0,-0.35682,-0.35682,0.93417,0,-0.57735,0.57735,-0.57735,0,-0.35682,0.93417,0,0.35682,0.93417,-0.57735,0.57735,0.57735,0,-0.35682,0.93417,-0.57735,0.57735,0.57735,-0.93417,0,0.35682,0,-0.35682,0.93417,-0.93417,0,0.35682,-0.57735,-0.57735,0.57735,-0.57735,-0.57735,-0.57735,-0.93417,0,-0.35682,-0.57735,0.57735,-0.57735,-0.57735,-0.57735,-0.57735,-0.57735,0.57735,-0.57735,0,0.35682,-0.93417,-0.57735,-0.57735,-0.57735,0,0.35682,-0.93417,0,-0.35682,-0.93417,-0.57735,-0.57735,-0.57735,-0.35682,-0.93417,0,-0.57735,-0.57735,0.57735,-0.57735,-0.57735,-0.57735,-0.57735,-0.57735,0.57735,-0.93417,0,0.35682,-0.57735,-0.57735,-0.57735,-0.93417,0,0.35682,-0.93417,0,-0.35682]);
  const AM_DODE_UV=new Float32Array([0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094,0.5,0.05,0.92798,0.36094,0.7645,0.86406,0.5,0.05,0.7645,0.86406,0.2355,0.86406,0.5,0.05,0.2355,0.86406,0.07202,0.36094]);
  // 26/09, Eli: "the numbers on the counters come out upside down relative to the model".
  // Every facet mapped the pentagon the same way, so the digit's top pointed wherever that
  // facet's first corner happened to point. Each facet now takes the one of the pentagon's
  // five turns whose top corner points most nearly UP (+Y, the model's up in every screen) —
  // within 36 degrees. A facet facing straight up or down keeps its turn: no side is up there.
  function amDodeUpright(){
    if(amDodeUpright.cache) return amDodeUpright.cache;
    const P=AM_DODE_POS, U=AM_DODE_UV, out=U.slice();
    const key=(u,v)=>Math.round(u*1000)+','+Math.round(v*1000);
    // the pentagon's five corners, in UV order, taken from the first facet's three triangles
    const corners=[]; const seen=new Set();
    for(let k=0;k<9;k++){ const kk=key(U[k*2],U[k*2+1]); if(!seen.has(kk)){seen.add(kk); corners.push([U[k*2],U[k*2+1]]);} }
    // order them around the centre, starting at the top one (smallest v)
    const cu=corners.reduce((a,c)=>a+c[0],0)/corners.length, cv=corners.reduce((a,c)=>a+c[1],0)/corners.length;
    corners.sort((a,b)=>Math.atan2(a[1]-cv,a[0]-cu)-Math.atan2(b[1]-cv,b[0]-cu));
    let top=0; for(let j=1;j<corners.length;j++) if(corners[j][1]<corners[top][1]) top=j;
    const C=[]; for(let j=0;j<corners.length;j++) C.push(corners[(top+j)%corners.length]);
    const idxOf=(u,v)=>{ for(let j=0;j<C.length;j++) if(Math.abs(C[j][0]-u)<1e-4&&Math.abs(C[j][1]-v)<1e-4) return j; return -1; };
    const nF=P.length/27;                     // 12 facets, 3 triangles, 3 corners
    for(let f=0;f<nF;f++){
      const o=f*9;
      // the facet's centre and normal, and each pentagon corner's 3-D position
      let cx=0,cy=0,cz=0; for(let k=0;k<9;k++){cx+=P[(o+k)*3];cy+=P[(o+k)*3+1];cz+=P[(o+k)*3+2];} cx/=9;cy/=9;cz/=9;
      const pos=new Array(C.length);
      for(let k=0;k<9;k++){ const j=idxOf(U[(o+k)*2],U[(o+k)*2+1]); if(j>=0) pos[j]=[P[(o+k)*3],P[(o+k)*3+1],P[(o+k)*3+2]]; }
      const a=[P[o*3],P[o*3+1],P[o*3+2]], b=[P[(o+1)*3],P[(o+1)*3+1],P[(o+1)*3+2]], c=[P[(o+2)*3],P[(o+2)*3+1],P[(o+2)*3+2]];
      let nx=(b[1]-a[1])*(c[2]-a[2])-(b[2]-a[2])*(c[1]-a[1]), ny=(b[2]-a[2])*(c[0]-a[0])-(b[0]-a[0])*(c[2]-a[2]), nz=(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
      const nl=Math.hypot(nx,ny,nz)||1; nx/=nl;ny/=nl;nz/=nl;
      // up, laid into the facet's plane
      let ux=-ny*nx, uy=1-ny*ny, uz=-ny*nz; const ul=Math.hypot(ux,uy,uz);
      if(ul<0.2||pos.some(p=>!p)) continue;
      ux/=ul;uy/=ul;uz/=ul;
      let best=0,bd=-2;
      for(let j=0;j<C.length;j++){ const d=[pos[j][0]-cx,pos[j][1]-cy,pos[j][2]-cz], dl=Math.hypot(d[0],d[1],d[2])||1;
        const s=(d[0]*ux+d[1]*uy+d[2]*uz)/dl; if(s>bd){bd=s;best=j;} }
      // corner `best` takes the top of the pentagon; the others follow round in the same sense
      for(let k=0;k<9;k++){ const j=idxOf(U[(o+k)*2],U[(o+k)*2+1]); if(j<0) continue;
        const t=C[(j-best+C.length)%C.length]; out[(o+k)*2]=t[0]; out[(o+k)*2+1]=t[1]; }
    }
    amDodeUpright.cache=out; return out;
  }
  // ---- the counter marker (decision 71) ------------------------------------------------
  // The number lives ON the object, on every one of the twelve facets, so it reads from any
  // angle without the marker ever being rotated. The floating tag is gone: a screen-space
  // tag keeps its size at every zoom, and the user chose the object knowing that cost.
  // One shared canvas carries a facet's shading; the number is stamped onto a copy, so a
  // mark costs one small texture — the same cost the floating sprite already paid.
  const AM_MK = (function(){
    const R = 128;                                   // texture side; a facet is ~40 px on screen
    let shadeCv = null;
    function shade(){
      if(shadeCv) return shadeCv;
      const cv=document.createElement('canvas'); cv.width=cv.height=R;
      const x=cv.getContext('2d');
      x.fillStyle='#000'; x.fillRect(0,0,R,R);
      const cx=R/2, cy=R/2, rad=0.45*R, pts=[];
      for(let k=0;k<5;k++){const a=2*Math.PI*k/5-Math.PI/2; pts.push([cx+rad*Math.cos(a), cy+rad*Math.sin(a)]);}
      // the shade pools at the CORNERS and thins along the middle of an edge (user 13/08):
      // a short reach in from every edge, a long reach out of every vertex
      x.globalCompositeOperation='lighter';
      for(let k=0;k<5;k++){
        const a=pts[k], b=pts[(k+1)%5];
        const mx=(a[0]+b[0])/2, my=(a[1]+b[1])/2;
        const g=x.createLinearGradient(mx,my,cx,cy);
        g.addColorStop(0,'rgba(255,255,255,1)'); g.addColorStop(0.12,'rgba(255,255,255,0.28)');
        g.addColorStop(0.30,'rgba(255,255,255,0)');
        x.fillStyle=g; x.beginPath(); x.moveTo(a[0],a[1]); x.lineTo(b[0],b[1]); x.lineTo(cx,cy); x.closePath(); x.fill();
      }
      for(let k=0;k<5;k++){
        const px=pts[k][0], py=pts[k][1];
        const g=x.createRadialGradient(px,py,0,px,py,rad*0.60);
        g.addColorStop(0,'rgba(255,255,255,1)'); g.addColorStop(0.45,'rgba(255,255,255,0.45)');
        g.addColorStop(1,'rgba(255,255,255,0)');
        x.fillStyle=g; x.beginPath(); x.arc(px,py,rad*0.60,0,6.284); x.fill();
      }
      x.globalCompositeOperation='destination-in';    // nothing outside the facet
      x.fillStyle='#fff'; x.beginPath();
      x.moveTo(pts[0][0],pts[0][1]); for(let k=1;k<5;k++)x.lineTo(pts[k][0],pts[k][1]);
      x.closePath(); x.fill();
      shadeCv=cv; return cv;
    }
    const cache=new Map();
    function texture(num){
      const key=String(num);
      if(cache.has(key)) return cache.get(key);
      const cv=document.createElement('canvas'); cv.width=cv.height=R;
      const x=cv.getContext('2d');
      x.drawImage(shade(),0,0);                       // grey = the shade; read from .r
      x.globalCompositeOperation='source-over';
      x.fillStyle='#00ff00';                          // the digit rides in GREEN alone
      x.textAlign='center'; x.textBaseline='middle';
      let fs=Math.round(R*0.42);
      x.font='700 '+fs+'px system-ui, Arial, sans-serif';
      while(x.measureText(key).width>R*0.62&&fs>8){fs-=2;x.font='700 '+fs+'px system-ui, Arial, sans-serif';}
      x.fillText(key,R/2,R/2+R*0.02);
      const t=new THREE.CanvasTexture(cv);
      // flipY OFF: a pentagon is rotationally odd, so the default Y-flip lands the
      // corner shading on the edge midpoints (36deg off) and mirrors the digits.
      // With flipY=false the canvas coordinates equal the UV coordinates exactly.
      t.flipY=false;
      t.anisotropy=4; t.needsUpdate=true;
      cache.set(key,t); return t;
    }
    function geometry(rad){
      const g=new THREE.BufferGeometry();
      const p=new Float32Array(AM_DODE_POS.length);
      for(let i=0;i<p.length;i++) p[i]=AM_DODE_POS[i]*rad;
      g.setAttribute('position',new THREE.BufferAttribute(p,3));
      g.setAttribute('uv',new THREE.BufferAttribute(amDodeUpright().slice(),2));
      g.computeVertexNormals();
      return g;
    }
    function material(hex, op, designU, num){
      // The canvas is NOT a colour map: red carries the facet's shade, green the digit. It
      // rides in a uniform of its own, because three.js multiplies `map` into the colour
      // automatically, and undoing that multiply is both ugly and numerically unstable.
      const m=new THREE.MeshBasicMaterial({color:new THREE.Color(hex),
        transparent:(op<1)||false, opacity:(typeof op==='number')?op:1.0});
      m.userData.amTexU={value:texture(num)};
      m.onBeforeCompile=sh=>{
        sh.uniforms.amDesign=designU;
        sh.uniforms.amTex=m.userData.amTexU;
        sh.vertexShader=sh.vertexShader
          .replace('#include <common>','#include <common>\nvarying vec3 vAPosM;varying vec2 vAUvM;')
          .replace('#include <begin_vertex>','#include <begin_vertex>\nvAPosM=transformed;vAUvM=uv;');
        sh.fragmentShader=sh.fragmentShader
          .replace('#include <common>','#include <common>\nvarying vec3 vAPosM;varying vec2 vAUvM;uniform float amDesign;uniform sampler2D amTex;'+AM_SHADER_FN)
          .replace('#include <opaque_fragment>',
            'vec4 amT=texture2D(amTex,vAUvM);'
           +'float amT0=amBayer(floor(gl_FragCoord.xy/3.0));vec3 amC=mix(diffuseColor.rgb,diffuseColor.rgb*0.72,((amT0<0.55)?1.0:0.0)*amDesign);'
           +'amC*= 1.0-0.40*amDesign*amT.r;'
           +'amC=mix(amC,amC*0.20,clamp(amT.g-amT.r,0.0,1.0));'
           +'outgoingLight=amC;\n#include <opaque_fragment>');
      };
      m.userData.amDesign=designU;
      return m;
    }
    return {geometry:geometry, material:material, texture:texture};
  })();
  const amDesignU={value:0.6};
  // 265: the model's transparency. The SAME behaviour as the measurement screen's veteran
  // wheel (mdlop, 02/09): the slider IS the opacity, 100% is opaque, and everything the
  // mesh draws fades together — the photograph, the marks and the closure patches alike.
  // Eli, 18/09: "leave the veteran as it is, delete the duplicate, and check that all the
  // transparency wheels behave the same way — I do not want different behaviour in each
  // screen." Below 100 the material turns transparent; at 100 it goes back to opaque,
  // because a transparent material sorts per object and would cost for nothing.
  function amApplyClear(pct){
    const v=Math.max(0,Math.min(1,pct/100));                 // 495: 0–100
    const ms=Array.isArray(mesh.material)?mesh.material:[mesh.material];
    for(const m of ms){ m.transparent=(v<0.999); m.opacity=v;
                        m.depthWrite=(v>=0.999); m.needsUpdate=true; }
    if(amMarkMat){ amMarkMat.transparent=(v<0.999); amMarkMat.opacity=v; amMarkMat.depthWrite=(v>=0.999); amMarkMat.needsUpdate=true; }
    if(amEdges) amEdges.material.opacity=AM_EDGE_ALPHA*v;       // 374
  }
mat.onBeforeCompile=sh=>{
    sh.uniforms.amDesign=amDesignU;
    if(typeof AM_SPK_CELL!=='undefined') sh.uniforms.amSpkCell=AM_SPK_CELL;   // 413
    sh.vertexShader=sh.vertexShader
      .replace('#include <common>','#include <common>\nattribute vec3 aCol;attribute float aFlat;attribute float aDes;'+(AM_NOPATCH?'':'attribute float aPatch;attribute vec3 aPN;attribute float aBand;')+'varying vec3 vACol;varying float vAFlat;varying float vADes;varying float vAPatch;varying vec3 vAPos;varying vec3 vAPN;varying float vABand;')
      .replace('#include <begin_vertex>','#include <begin_vertex>\nvACol=aCol;vAFlat=aFlat;vADes=aDes;vAPos=transformed;'+(AM_NOPATCH?'vAPatch=0.0;vAPN=vec3(0.0);vABand=0.0;':'vAPatch=aPatch;vAPN=aPN;vABand=aBand;'));
    sh.fragmentShader=sh.fragmentShader
      .replace('#include <common>','#include <common>\nvarying vec3 vACol;varying float vAFlat;varying float vADes;varying float vAPatch;varying vec3 vAPos;varying vec3 vAPN;varying float vABand;uniform float amDesign;'+AM_SHADER_FN)
      // 561 (Eli: "היום כאשר הסימונים במברשת בלי החלקה השקיפות שלהם מקושרת לשקיפות המודל, אני רוצה להפריד בינהם"): the
      // marking keeps its own opacity — the alpha rises from the model's to 1 by the marking's coverage (amStippleA, 257)
      .replace('#include <opaque_fragment>','outgoingLight=amStipple(amSynthShade(outgoingLight,vAPatch,vAPos,vAPN,vABand),vACol,vAFlat,vADes);diffuseColor.a=mix(diffuseColor.a,1.0,amStippleA(vAFlat,vADes));\n#include <opaque_fragment>');
  };
  const mesh=new THREE.Mesh(geo,mat); scene.add(mesh); window.amSeeMesh=mesh;   // 557: the frame tick draws it in two layers below 100%
  if(!geo.boundingSphere) geo.computeBoundingSphere(); AM_SPK_CELL.value=2*geo.boundingSphere.radius/400;   // 413
  const amEdges=(AM_SYN&&AM_SYN.edges.length)?amSynthEdges(AM_SYN.edges):null;   // 374
  if(amEdges) scene.add(amEdges);

  /* ---- state ---- */
  let brushR=0.10, mode='nav', amKeepMode='nav';   // 421: the mode "ניווט" was pressed over
  const roi=new Uint8Array(N); let roiCount=0;
  const AM_PROB_ARMED_ONLY=true;    // 349: the baked field stays dormant until a training or a loaded sheet arms it (hasProb) — read by the shared isType/amStartOf
  const AM_UNDO_WORD='בכפתור הביטול', AM_TAP_WORD='נגיעה';   // 349: the words the shared layer-bar texts say (amLayerDelete, amDelX, amEye) — a finger and no keyboard here
  if(roi0) for(let f=0;f<N;f++){ if(roi0[FACEOF[f]]){roi[f]=1;roiCount++;} }
  /* marking TYPES (decision 58) — field-for-field the desktop model: every colour is
     a category with its own marks, threshold and probability field; overlap allowed,
     areas per type over the FULL marking, stripes are display only. On the iPad the
     baked probability field stays dormant until a training or a loaded sheet arms it
     (hasProb) — same as the single-type version always behaved. */
  const types=[]; let activeT=0, tSeq=0;
  let activeKind='area';               // area layers XOR length layers (user round 11/08); 'none' (357): no layer open
  const hex2rgb=h=>[parseInt(h.slice(1,3),16)/255,parseInt(h.slice(3,5),16)/255,parseInt(h.slice(5,7),16)/255];
  // 10 (24/09): an area layer holds brush marks AND polygons; the side bar picks the tool,
  // as in the measurement screen. `T.am` stays as the tool last used on the layer.
  const AM_BRUSH='brush', AM_POLY='poly';
  let areaTool=AM_BRUSH;
  // a new layer's id is never one that anything still names (the coordinator, 26/12, S165): a layer of its kind (the list), one of
  // Ada's proposals in any state (amAdaProps, and those held while she is off) or the undo history (a deleted layer comes back with
  // its id). Opening a work leaves the counter at the number of its layers, not past their ids (595): in a work whose ids have a gap,
  // a layer deleted a moment before gave its id to the next new layer — its proposals found the new layer as theirs ("קבלה" marked
  // there), and Ctrl+Z brought it back beside the new one, two layers of one id. Every kind's mk* asks here; the ids' prefixes keep
  // the kinds apart. The page's first layer is made before its history exists (the catch).
  function amLayerIdsUsed(list){
    const U=new Set(list.map(x=>x.id)), P=(typeof amAdaProps!=='undefined'?amAdaProps:[]).concat(typeof amAdaPropsHid!=='undefined'?amAdaPropsHid:[]);
    for(const Q of P) if(Q){ if(Q.layer) U.add(Q.layer); for(const R of (Q.regions||[])) if(R&&R.cut&&R.cut.keep) U.add(R.cut.keep); }
    let H; try{ H=[undoStack,redoStack]; }catch(e){ return U; }
    for(const st of H) for(const e of st) for(const d of (Array.isArray(e)?e:[])) if(Array.isArray(d)) for(const v of d)
      if(v&&typeof v==='object'&&!Array.isArray(v)){ if(v.T&&v.T.id) U.add(v.T.id); if(v.fill&&v.fill.id) U.add(v.fill.id);
        for(const k of ['at','layer','t']) if(typeof v[k]==='string') U.add(v[k]); }
    return U; }
  function mkType(name,hex){const U=amLayerIdsUsed(types); let id; do{ id='t'+(tSeq++); }while(U.has(id));   // 595
    const T={id:id,name:name,hex:hex,color:hex2rgb(hex),
    manual:new Int8Array(N),faceThr:null,thr:0.50,prob:null,hasProb:false,op:0.75,design:0,
    designU:{value:0},area:0,
    am:AM_BRUSH};
    types.push(T);return T;}
  const T0=mkType('שטח 1','#38b000'); T0.prob=prob;
  // 357: opens with no layer open, as the measurement screen does; the first area layer
  // is PARKED while it holds nothing — off the bar and off the sheet's report part, and the
  // first "＋ מדידת שטח" takes it. Layers are named "שטח N" (360).
  function amAreaFilled(ti){const T=types[ti];
    if(polys.some(P=>P.at===T.id)||(typeof SMR!=='undefined'&&SMR.some(r=>r.at===T.id))) return true;
    for(let f=0;f<N;f++) if(T.manual[f]!==0||isType(ti,f)) return true;
    return false;}
  function amParkIdle(){                   // on opening and on every sheet: nothing open
    for(const T of types) T.park=false;
    if(types.length&&!amAreaFilled(0)) types[0].park=true;
    activeKind='none';
  }
  function amKindLeft(){ return types.some(T=>!T.park)?'area':'none'; }
  function amAreaName(){                   // the next free "שטח N"
    let n=0; for(const T of types){const m=/^שטח (\d+)$/.exec(T.name||''); if(m&&!T.park) n=Math.max(n,+m[1]);}
    return 'שטח '+(n+1);}
  const effThr=(ti,f)=>{const T=types[ti];const t=T.faceThr?T.faceThr[f]:NaN;return isNaN(t)?T.thr:t;};
  function isType(ti,f){const T=types[ti],m=T.manual[f]; if(m===1)return true; if(m===-1)return false;
    if(!T.prob) return false;                 // an unlearned extra type is manual-only
    if(AM_PROB_ARMED_ONLY&&!T.hasProb) return false;   // 349: the iPad keeps the baked field dormant until a training or a sheet arms it
    // No orange zone at all used to mean "the whole model is a candidate", and the model
    // came up looking marked everywhere. It now means the opposite — nothing is a candidate
    // and the automatic detection does not run at all (user decision 13/08, finding 2).
    // Manual marks are unaffected: they return above, before this line.
    if(!roi[f]) return false;                 // outside orange zone: assume no repair
    return T.prob[f]>effThr(ti,f);}
  function isRepair(f){for(let ti=0;ti<types.length;ti++)if(isType(ti,f))return true;return false;}
  const ROIC=[1.000,0.667,0.000];
  const _vis=[];
  /* ---- 324: THE SMOOTH MARK ----------------------------------------------------------------
     Eli, 27/09: "now the brush is approved — all the brushes in the program will become like
     this." The area brush now marks as the crop brush cuts since 314-319. The marking by
     sub-faces stays exactly what it was — the automatic detection, the grow, the sub-faces a
     stroke reaches — and each stroke also keeps its BALLS, in its layer. A sub-face the line
     crosses is cut along it, drawn by the part of it that is marked, and COUNTS by that part.
     Every sub-face starts as the automatic detection has it, and the strokes and the grows act
     on it in their order — so the eraser cuts a smooth line into a detected area too, and a
     grow after an erasure fills again what it grows over. The engine below is generated from
     the training screen's (ccPlan and its helpers, with a sub-face's own start and the
     'faces' ops added); the same text runs in the iPad. */
  const CC_SNAP=1e-4, CC_FOLD=0.08, CC_ITERS=24;
  const CC_BIG=1e3;                 // a sub-face wholly inside, or wholly outside, before any stroke
  const CC_GRID=new WeakMap();
  const ccCellKey=(i,j,k)=>(i*73856093)^(j*19349663)^(k*83492791);
  function ccGrid(op){
    let g=CC_GRID.get(op); if(g&&g.n===op.c.length) return g;
    const cs=Math.max(2*op.r,1e-6), m=new Map(), c=op.c;
    const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
    for(let i=0;i+2<c.length;i+=3){
      for(let k=0;k<3;k++){ if(c[i+k]<lo[k])lo[k]=c[i+k]; if(c[i+k]>hi[k])hi[k]=c[i+k]; }
      const k=ccCellKey(Math.floor(c[i]/cs),Math.floor(c[i+1]/cs),Math.floor(c[i+2]/cs));
      let a=m.get(k); if(!a){a=[];m.set(k,a);} a.push(i); }
    const pad=2*op.r;
    g={cs:cs,m:m,n:c.length,lo:[lo[0]-pad,lo[1]-pad,lo[2]-pad],hi:[hi[0]+pad,hi[1]+pad,hi[2]+pad]};
    CC_GRID.set(op,g); return g;
  }
  function ccOpField(op,x,y,z,nok){
    // 721: a stroke made while display crops were on is cut at their walls — its field is max(its balls, its crops)
    if(op.k&&!nok){ const g=ccOpField(op,x,y,z,true), gk=amCropKField(op,x,y,z); return gk>g?gk:g; }
    if(op.t==='balls'){ const c=op.c; let m=Infinity;
      if(c.length>60){ const g=ccGrid(op);
        // the key collides now and then: every dab it returns is measured, so a collision
        // only adds a candidate, never loses one
        if(x<g.lo[0]||x>g.hi[0]||y<g.lo[1]||y>g.hi[1]||z<g.lo[2]||z>g.hi[2]) return op.r;
        const ix=Math.floor(x/g.cs), iy=Math.floor(y/g.cs), iz=Math.floor(z/g.cs);
        for(let a=-1;a<=1;a++) for(let b=-1;b<=1;b++) for(let d=-1;d<=1;d++){
          const L=g.m.get(ccCellKey(ix+a,iy+b,iz+d)); if(!L) continue;
          for(const i of L){const dx=x-c[i],dy=y-c[i+1],dz=z-c[i+2];const q=dx*dx+dy*dy+dz*dz;if(q<m)m=q;} }
        if(m===Infinity) return op.r;          // farther than 2r: outside, by more than r
        return Math.sqrt(m)-op.r; }
      for(let i=0;i+2<c.length;i+=3){const dx=x-c[i],dy=y-c[i+1],dz=z-c[i+2];const d=dx*dx+dy*dy+dz*dz;if(d<m)m=d;}
      return Math.sqrt(m)-op.r; }
    if(op.t==='box'){ const [qx,qy,qz,qw]=op.q, c=op.c, h=op.h;
      const R=[[1-2*(qy*qy+qz*qz),2*(qx*qy-qz*qw),2*(qx*qz+qy*qw)],
               [2*(qx*qy+qz*qw),1-2*(qx*qx+qz*qz),2*(qy*qz-qx*qw)],
               [2*(qx*qz-qy*qw),2*(qy*qz+qx*qw),1-2*(qx*qx+qy*qy)]];
      const d=[x-c[0],y-c[1],z-c[2]]; let m=-Infinity;
      for(let j=0;j<3;j++){ const v=d[0]*R[0][j]+d[1]*R[1][j]+d[2]*R[2][j]; const e=Math.abs(v)-h[j]; if(e>m)m=e; }
      return m; }
    if(op.t==='poly') return amPolyField(op,x,y,z);       // 470: the crop polygon, flat or deep
    return Infinity;
  }
  function amPolyField(op,x,y,z){
    // the op's field, negative inside: the signed distance to the outline in the frame (u,v) —
    // DEEP, as it is (a prism along n); FLAT, the larger of that and the distance from the plane
    // beyond the band. Every step in crop_clip.op_field's order, so the two agree to the bit.
    // 479: a polygon drawn on the screen of a locked view ('proj') has its own (amPolyProjField)
    if(op.m==='proj') return amPolyProjField(op,x,y,z);
    let Q=op._q;
    if(!Q){ const p=op.p, c=op.c, u=op.u, v=op.v, m=(p.length/3)|0; Q=new Float64Array(2*m);
      for(let i=0;i<m;i++){ const dx=p[i*3]-c[0], dy=p[i*3+1]-c[1], dz=p[i*3+2]-c[2];
        Q[2*i]=dx*u[0]+dy*u[1]+dz*u[2]; Q[2*i+1]=dx*v[0]+dy*v[1]+dz*v[2]; }
      Object.defineProperty(op,'_q',{value:Q}); }              // not enumerable: never sent to the server
    const c=op.c, u=op.u, v=op.v, dx=x-c[0], dy=y-c[1], dz=z-c[2];
    const qx=dx*u[0]+dy*u[1]+dz*u[2], qy=dx*v[0]+dy*v[1]+dz*v[2], m=Q.length>>1;
    let d2=Infinity, ins=false;
    for(let i=0,j=m-1;i<m;j=i++){ const ax=Q[2*j], ay=Q[2*j+1], bx=Q[2*i], by=Q[2*i+1];
      const ex=bx-ax, ey=by-ay, wx=qx-ax, wy=qy-ay, L=ex*ex+ey*ey;
      let t=L>0?(wx*ex+wy*ey)/L:0; t=t<0?0:(t>1?1:t);
      const px=wx-t*ex, py=wy-t*ey, e=px*px+py*py; if(e<d2) d2=e;
      if(((ay>qy)!==(by>qy))&&(qx<ax+(qy-ay)*ex/ey)) ins=!ins; }
    const d=Math.sqrt(d2); let f=ins?-d:d;
    if(op.m!=='deep'){ const n=op.n, w=dx*n[0]+dy*n[1]+dz*n[2]; f=Math.max(f,Math.abs(w)-op.b); }
    return f;
  }
  // 479: the field of a 'proj' op — negative inside the funnel. Its sign is the projection's own (in front of the eye and
  // inside the outline by M, as amPolyInProj); its size the true distance to the funnel's surface — to the nearest of
  // its sides (the plane through the eye and two neighbouring rays, within the wedge between them) or of its edges (a
  // ray from the eye) — so it is a distance in metres like every other shape's field, which the cut's tests of the line's
  // reach read. The twin of crop_clip.proj_field step by step, so the two agree to the bit
  function amPolyProjField(op,x,y,z){
    const M=op.M, Q=op.q, m=Q.length>>1, e=op.e, R=op.r;
    const cw=M[3]*x+M[7]*y+M[11]*z+M[15];
    let ins=false;
    if(cw>0){ const qx=(M[0]*x+M[4]*y+M[8]*z+M[12])/cw, qy=(M[1]*x+M[5]*y+M[9]*z+M[13])/cw;
      for(let i=0,j=m-1;i<m;j=i++){ const ax=Q[2*j], ay=Q[2*j+1], bx=Q[2*i], by=Q[2*i+1], ex=bx-ax, ey=by-ay;
        if(((ay>qy)!==(by>qy))&&(qx<ax+(qy-ay)*ex/ey)) ins=!ins; } }
    const Yx=x-e[0], Yy=y-e[1], Yz=z-e[2]; let d2=Infinity;
    for(let i=0,j=m-1;i<m;j=i++){
      const ax=R[3*j], ay=R[3*j+1], az=R[3*j+2], bx=R[3*i], by=R[3*i+1], bz=R[3*i+2];
      let nx=ay*bz-az*by, ny=az*bx-ax*bz, nz=ax*by-ay*bx; const nl=Math.sqrt(nx*nx+ny*ny+nz*nz);
      if(nl>1e-12){ nx=nx/nl; ny=ny/nl; nz=nz/nl;
        const s=Yx*nx+Yy*ny+Yz*nz, Px=Yx-s*nx, Py=Yy-s*ny, Pz=Yz-s*nz;
        const c1=(ay*Pz-az*Py)*nx+(az*Px-ax*Pz)*ny+(ax*Py-ay*Px)*nz, c2=(Py*bz-Pz*by)*nx+(Pz*bx-Px*bz)*ny+(Px*by-Py*bx)*nz;
        if(c1>=0&&c2>=0){ const s2=s*s; if(s2<d2) d2=s2; } }
      let t=Yx*bx+Yy*by+Yz*bz; if(t<0) t=0;
      const px=Yx-t*bx, py=Yy-t*by, pz=Yz-t*bz, g=px*px+py*py+pz*pz; if(g<d2) d2=g;
    }
    const d=Math.sqrt(d2);
    return ins?-d:d;
  }
  // 553: two levels — the layer's cells (2·rmax) hold each stroke once (which strokes a point finds); each radius's cells
  // (2r, never finer than a 64th of the layer's) hold the dabs (how near). See ccFieldIx
  function ccIndex(ops){
    let rmax=0, farPos=Infinity, farNeg=Infinity, n=0;   // 709: farNeg, the least erasing radius (see ccFieldIx)
    for(const op of ops){ if(op.t==='faces'||op.t==='minus') continue; if(op.t!=='balls') return null;
      if(op.c.length){ rmax=Math.max(rmax,op.r); if(op.s>=0) farPos=Math.min(farPos,op.r); else farNeg=Math.min(farNeg,op.r); } n+=(op.c.length/3)|0; }
    const cs=Math.max(2*rmax,1e-6);
    // the radii: one class each, with its cells
    const cls=new Int32Array(ops.length), rOf=new Map(), fcsL=[];
    ops.forEach((op,k)=>{ if(op.t!=='balls') return; let c=rOf.get(op.r);
      if(c===undefined){ c=fcsL.length; rOf.set(op.r,c); fcsL.push(Math.max(2*op.r,cs/64,1e-6)); } cls[k]=c; });
    const fcs=Float64Array.from(fcsL);
    // the layer's cells: each stroke once in each
    let size=16; while(size<4*n) size*=2; const mask=size-1;
    const KI=new Int32Array(size), KJ=new Int32Array(size), KK=new Int32Array(size), used=new Uint8Array(size), cnt=new Int32Array(size), last=new Int32Array(size).fill(-1);
    const slotOf=[], opOf=[];
    ops.forEach((op,k)=>{ if(op.t!=='balls') return; const c=op.c;
      for(let i=0;i+2<c.length;i+=3){ const a=Math.floor(c[i]/cs), b=Math.floor(c[i+1]/cs), d=Math.floor(c[i+2]/cs);
        let h=(Math.imul(a,73856093)^Math.imul(b,19349663)^Math.imul(d,83492791))&mask;
        while(used[h]&&!(KI[h]===a&&KJ[h]===b&&KK[h]===d)) h=(h+1)&mask;
        if(!used[h]){used[h]=1;KI[h]=a;KJ[h]=b;KK[h]=d;}
        if(last[h]!==k){ last[h]=k; cnt[h]++; slotOf.push(h); opOf.push(k); } } });
    const start=new Int32Array(size+1); for(let h=0;h<size;h++) start[h+1]=start[h]+cnt[h];
    const fill=start.slice(0,size), EO=new Int32Array(slotOf.length);
    for(let t=0;t<slotOf.length;t++){ EO[fill[slotOf[t]]++]=opOf[t]; }
    // each radius's cells: the dabs
    const fmask=mask, FI=new Int32Array(size), FJ=new Int32Array(size), FK=new Int32Array(size), FC=new Int32Array(size), fused=new Uint8Array(size), fcnt=new Int32Array(size);
    const fslot=new Int32Array(n), dOp=new Int32Array(n), dI=new Int32Array(n); let q=0;
    ops.forEach((op,k)=>{ if(op.t!=='balls') return; const c=op.c, cc=cls[k], fs=fcs[cc], hc=Math.imul(cc,2654435761);
      for(let i=0;i+2<c.length;i+=3){ const a=Math.floor(c[i]/fs), b=Math.floor(c[i+1]/fs), d=Math.floor(c[i+2]/fs);
        let h=(Math.imul(a,73856093)^hc^Math.imul(b,19349663)^Math.imul(d,83492791))&fmask;
        while(fused[h]&&!(FC[h]===cc&&FI[h]===a&&FJ[h]===b&&FK[h]===d)) h=(h+1)&fmask;
        if(!fused[h]){fused[h]=1;FC[h]=cc;FI[h]=a;FJ[h]=b;FK[h]=d;}
        fcnt[h]++; fslot[q]=h; dOp[q]=k; dI[q]=i; q++; } });
    const fstart=new Int32Array(size+1); for(let h=0;h<size;h++) fstart[h+1]=fstart[h]+fcnt[h];
    const ffill=fstart.slice(0,size), FEO=new Int32Array(n), FEI=new Int32Array(n);
    for(let t=0;t<q;t++){ const h=fslot[t], w=ffill[h]++; FEO[w]=dOp[t]; FEI[w]=dI[t]; }
    const fops=[]; ops.forEach((op,k)=>{ if(op.t==='faces'||op.t==='minus') fops.push(k); });   // 651ב: a minus stands among the strokes as a face-level act does
    return {fops:fops, cs:cs, mask:mask, KI:KI, KJ:KJ, KK:KK, used:used, start:start, EO:EO, farPos:farPos, farNeg:farNeg, stamp:0,
            near:null, nk:-1, nl:null,   // 710ב-1: the strokes each cell asked finds (ccFieldIx), and the last cell asked
            cls:cls, cseen:new Int32Array(fcs.length), clist:new Int32Array(fcs.length), fcs:fcs,
            fmask:fmask, FI:FI, FJ:FJ, FK:FK, FC:FC, fused:fused, fstart:fstart, FEO:FEO, FEI:FEI,
            seen:new Int32Array(ops.length), best:new Float64Array(ops.length), touch:new Int32Array(ops.length)};
  }
  // 553 (Eli, a Kennedy hand of 2,000 m²: the screen frozen minutes after the open; measured by line: 15.7 of 28 s in the
  // loop over the dabs of the 27 cells): the layer's cells are 2·rmax — 2 m beside a 1 m brush — and every point read every
  // dab of every stroke within them. Now the layer's cells say only WHICH strokes the point finds (as before: a stroke with
  // a dab in them), and each found stroke's nearest dab is read in its own cells (2r, by radius). The same to the last bit:
  // a stroke's term is r when its nearest found dab is past 2r, and √d²−r when within — and a dab within 2r ≤ 2·rmax lies in
  // the layer's 27 cells and in its own 27, so the nearest within 2r is found by both; past it, both give r
  function ccFieldIx(ix,ops,x,y,z,en){
    const cs=ix.cs, ix0=Math.floor(x/cs), iy0=Math.floor(y/cs), iz0=Math.floor(z/cs);
    const st=++ix.stamp, S=ix.seen, B=ix.best, T=ix.touch, mask=ix.mask, KI=ix.KI, KJ=ix.KJ, KK=ix.KK,
          U=ix.used, ST=ix.start, EO=ix.EO, CLS=ix.cls, CS=ix.cseen, CL=ix.clist; let nt=0, nc=0;
    // 710ב-1 (Eli, 14/11, Har Sinay: "המכחול עדיין איטי"; "לבנות את 710ב-1? - מאשר"): WHICH strokes a point finds, and which
    // radii they are of, depends only on the layer's cell the point lies in — and they were gathered from the cell's 27
    // neighbours and sorted again at every call: the cost of a call followed the number of strokes near it (22 on Har Sinay;
    // 386 after 380 strokes accepted in one patch — 2.6 -> 27 µs a call, the slow step back and forward after "קבלת הכול").
    // Gathered and sorted once for each cell asked, and kept on the index (which is the acts' as they stood when it was
    // built); a call takes the cell's list. The same strokes in the same order — the same field to the last bit.
    // The cell's key: a small integer where the cell's numbers allow (the usual), a larger number up to 65,536 cells a side,
    // none beyond (the call gathers, as before). The last call's cell is remembered: most calls follow one in the same cell
    const key=(ix0>-512&&ix0<512&&iy0>-512&&iy0<512&&iz0>-512&&iz0<512)?(((ix0+512)<<20)|((iy0+512)<<10)|(iz0+512))
             :((ix0>-65536&&ix0<65536&&iy0>-65536&&iy0<65536&&iz0>-65536&&iz0<65536)?((ix0+65536)*131072+(iy0+65536))*131072+(iz0+65536):-1);
    let L=null;
    if(key>=0){ if(key===ix.nk) L=ix.nl; else if(ix.near){ L=ix.near.get(key)||null; if(L){ ix.nk=key; ix.nl=L; } } }
    if(L){ const K=L.k, Cc=L.c; nt=K.length; nc=Cc.length;
      for(let i=0;i<nt;i++){ const k=K[i]; S[k]=st; B[k]=Infinity; T[i]=k; }
      for(let q=0;q<nc;q++) CL[q]=Cc[q]; }
    else{
    for(let a=ix0-1;a<=ix0+1;a++){ const ha=Math.imul(a,73856093);
      for(let b=iy0-1;b<=iy0+1;b++){ const hb=ha^Math.imul(b,19349663);
        for(let d=iz0-1;d<=iz0+1;d++){
          let h=(hb^Math.imul(d,83492791))&mask;
          while(U[h]&&!(KI[h]===a&&KJ[h]===b&&KK[h]===d)) h=(h+1)&mask;
          if(!U[h]) continue;
          for(let w=ST[h],we=ST[h+1];w<we;w++){ const k=EO[w];
            if(S[k]!==st){ S[k]=st; B[k]=Infinity; T[nt++]=k; const c=CLS[k]; if(CS[c]!==st){ CS[c]=st; CL[nc++]=c; } } } } } }
    for(let i=1;i<nt;i++){ const v=T[i]; let j=i-1; while(j>=0&&T[j]>v){T[j+1]=T[j];j--;} T[j+1]=v; }
    if(key>=0){ if(!ix.near||ix.near.size>50000) ix.near=new Map();
      const Ln={k:T.slice(0,nt), c:CL.slice(0,nc)}; ix.near.set(key,Ln); ix.nk=key; ix.nl=Ln; } }
    // each radius's own cells: the nearest dab of every found stroke.
    // opt-ccfield (24/12, the lab: 9.7 of 18 s of a 0.5 m stroke on a small work in this loop — 27 cells looked up again for each
    // of 7 radii at every call, 2.9 million lookups): which of a radius's 27 cells hold dabs, and where their dabs lie in FEO,
    // depends only on the radius's cell the point lies in. Kept for each radius, for the cell last asked (consecutive calls —
    // a face's corners, a stroke's walk — mostly ask the same one), as in 710ב-1 for the layer's cells. Kept on the index, which
    // is the acts' as they stood when it was built: a stroke, an undo, a deletion build a new index, with nothing kept. The same
    // cells in the same order, the same dabs — the same field to the last bit
    const fm=ix.fmask, FI=ix.FI, FJ=ix.FJ, FK=ix.FK, FC=ix.FC, FU=ix.fused, FS=ix.fstart, FO2=ix.FEO, FE=ix.FEI, FCS=ix.fcs;
    let FQ=ix.fq; if(!FQ){ const nr=FCS.length; FQ=ix.fq={J:new Float64Array(nr*3), N:new Int32Array(nr).fill(-1), R:new Int32Array(nr*54)}; }
    const QJ=FQ.J, QN=FQ.N, QR=FQ.R;
    for(let q=0;q<nc;q++){ const c=CL[q], fs=FCS[c], jx=Math.floor(x/fs), jy=Math.floor(y/fs), jz=Math.floor(z/fs), o=c*54;
      let n=QN[c];
      if(n<0||QJ[c*3]!==jx||QJ[c*3+1]!==jy||QJ[c*3+2]!==jz){ n=0; const hc=Math.imul(c,2654435761);
        for(let a=jx-1;a<=jx+1;a++){ const ha=Math.imul(a,73856093)^hc;
          for(let b=jy-1;b<=jy+1;b++){ const hb=ha^Math.imul(b,19349663);
            for(let d=jz-1;d<=jz+1;d++){
              let h=(hb^Math.imul(d,83492791))&fm;
              while(FU[h]&&!(FC[h]===c&&FI[h]===a&&FJ[h]===b&&FK[h]===d)) h=(h+1)&fm;
              if(!FU[h]||FS[h]>=FS[h+1]) continue;
              QR[o+2*n]=FS[h]; QR[o+2*n+1]=FS[h+1]; n++; } } }
        QN[c]=n; QJ[c*3]=jx; QJ[c*3+1]=jy; QJ[c*3+2]=jz; }
      for(let p=0;p<n;p++){
        for(let w=QR[o+2*p],we=QR[o+2*p+1];w<we;w++){ const k=FO2[w]; if(S[k]!==st) continue;
          const i=FE[w], cc=ops[k].c, dx=x-cc[i],dy=y-cc[i+1],dz=z-cc[i+2], d2=dx*dx+dy*dy+dz*dz;
          if(d2<B[k]) B[k]=d2; } } }
    // the sub-face's own start, and the face-level acts in their place among the strokes
    let f=(en&&en.st)?(en.st(en.cur)?-CC_BIG:CC_BIG):Infinity;
    const FOP=ix.fops; let fi=0, sure=true;   // 1168: see ix.raw below
    for(let q=0;q<=nt;q++){ const kb=(q<nt)?T[q]:Infinity;
      while(fi<FOP.length&&FOP[fi]<kb){ const fo=ops[FOP[fi]];
        if(fo.t==='minus'){ f=ccMinus(fo,en?en.cur:-1,f,x,y,z); if(!en||fo.F.has(en.cur)) sure=false; }
        else{ const v=fo.m.get(en?en.cur:-1); if(v!==undefined) f=(v>0)?-CC_BIG:CC_BIG; } fi++; }
      if(q===nt) break;
      const op=ops[T[q]], r=op.r, d2=B[T[q]];
      let g=(d2>4*r*r)?r:Math.sqrt(d2)-r; if(op.k){ const gk=amCropKField(op,x,y,z); if(gk>g) g=gk; }   // 721: the stroke's own crops
      f=(op.s>=0)?Math.min(f,g):Math.max(f,-g); }
    // 1168: how far the line surely is from this point, before the value is held within the least radius (709, below): every
    // stroke's term moves by no more than the way moved, and so do their min and max, so the value itself is such a distance;
    // a stroke the point does not find is farther than the largest radius (its dabs are past the 27 cells, 2·rmax), so the
    // distance is held to that. A stroke cut by crops of its own is such a distance too (edge-brush, 24/12: a small work with two
    // display crops open stopped for 2.6 s at the end of a 0.5 m stroke, a hand of Kennedy with none for 0.2 — every edge round
    // the stroke was probed): a crop's field is the distance to the planes of its walls along unit axes (amCropF1, amCropAxes),
    // which moves by no more than the way moved, and the max of the two as well; a stroke not found is only pushed farther out
    // by its crops. -1 where it is not known: a sub-face a minus act covers
    ix.raw=sure?Math.min(Math.abs(f),ix.cs/2):-1;
    // 709 (14/12, "קבלת הכול" of 8 thin regions: every other one measured 0 or a whole sub-face): a point whose layer cells
    // find none of the strokes kept the start, CC_BIG, where the direct field gives the nearest additive stroke's r (farPos) —
    // a far corner read 1000 for 0.02, the corner gate (ccPlanG, |v|<el) skipped the sub-face, and a thin stroke crossing it
    // with no corner near was never bitten. The same inside, where the start is -CC_BIG and a thin eraser crosses. A stroke
    // the point does not find never changes the sign (an additive one lowers a positive value to its r at most, an erasing
    // one raises a negative value to -r at most), so the value is held within the least radius of each kind (farPos,
    // farNeg): the sign the direct field's, the size no more than it where the gate reads it (no bite skipped; a few more
    // edges asked), and where every stroke is found — the same to the last bit. Infinity stays Infinity
    return f>ix.farPos?ix.farPos:(f<-ix.farNeg?-ix.farNeg:f);
  }
  // 1168 (Eli: the brush stopped for seconds under the hand since 1.8.16): a and b — how far the line surely is from an
  // edge's two ends (ix.raw of ccFieldIx). Together more than the edge's length, no point of it can be on the line: the
  // edge is not probed. Since 709 the corner gate (ccPlanG) passed at nearly every sub-face inside a marked area and round
  // it, and each was probed along its edges — most of the time of a stroke's cut, up to five times 1.8.13's
  function ccEdgeFar(A,B,a,b){ return a>=0&&b>=0&&a+b>1.000001*Math.hypot(B[0]-A[0],B[1]-A[1],B[2]-A[2]); }
  // 709 (14/12, the coordinator's go: "החישוב המלא לא איטי יותר מ-master"): the corner gate that knows the index. Since a
  // corner whose cells find no stroke reads the least radius (ccFieldIx), not 1000, the gate (|v| below the face's long edge)
  // passes at nearly every face in the layer's box, and its edges were probed — Yad Kennedy's whole cut 86 -> 131 s. An
  // edge's sign can turn only where a dab lies within its radius of it: past every dab's reach each stroke's term keeps its
  // sign along the edge (an added one positive, an erased one negative — its own crops only push it out), face-level acts are
  // one value on the sub-face, and min and max of terms of fixed sign keep the sign. So a face whose box, widened by each
  // radius, holds no dab of that radius is not crossed: false, skip it. Asked, as before (true): an entry with no index (one
  // act), an entry with crops of its own (en.k: their walls cut it), a sub-face a minus act covers (another layer's field),
  // and a face too large for a radius's cells (more than 512 of them)
  function ccIxReach(en,P){
    const ix=en._ix; if(!ix||en.k) return true;
    const ops=en.ops;
    if(ix.mi===undefined){ ix.mi=ix.fops.filter(k=>ops[k].t==='minus');
      const cr=new Float64Array(ix.fcs.length); ops.forEach((op,k)=>{ if(op.t==='balls') cr[ix.cls[k]]=op.r; }); ix.crad=cr; }
    if(ix.mi.length){ if(typeof en.cur!=='number') return true; for(const k of ix.mi) if(ops[k].F.has(en.cur)) return true; }
    const lx=Math.min(P[0][0],P[1][0],P[2][0]), hx=Math.max(P[0][0],P[1][0],P[2][0]),
          ly=Math.min(P[0][1],P[1][1],P[2][1]), hy=Math.max(P[0][1],P[1][1],P[2][1]),
          lz=Math.min(P[0][2],P[1][2],P[2][2]), hz=Math.max(P[0][2],P[1][2],P[2][2]);
    const fm=ix.fmask, FI=ix.FI, FJ=ix.FJ, FK=ix.FK, FC=ix.FC, FU=ix.fused, FS=ix.fstart, FO2=ix.FEO, FE=ix.FEI, FCS=ix.fcs, CR=ix.crad;
    for(let c=0;c<FCS.length;c++){ const r=CR[c], fs=FCS[c], hc=Math.imul(c,2654435761), rr=r*r*(1+1e-9);
      const a0=Math.floor((lx-r)/fs), a1=Math.floor((hx+r)/fs), b0=Math.floor((ly-r)/fs), b1=Math.floor((hy+r)/fs),
            d0=Math.floor((lz-r)/fs), d1=Math.floor((hz+r)/fs);
      if((a1-a0+1)*(b1-b0+1)*(d1-d0+1)>512) return true;
      for(let a=a0;a<=a1;a++){ const ha=Math.imul(a,73856093)^hc;
        for(let b=b0;b<=b1;b++){ const hb=ha^Math.imul(b,19349663);
          for(let d=d0;d<=d1;d++){
            let h=(hb^Math.imul(d,83492791))&fm;
            while(FU[h]&&!(FC[h]===c&&FI[h]===a&&FJ[h]===b&&FK[h]===d)) h=(h+1)&fm;
            if(!FU[h]) continue;
            for(let w=FS[h],we=FS[h+1];w<we;w++){ const cc=ops[FO2[w]].c, i=FE[w], x=cc[i], y=cc[i+1], z=cc[i+2];
              const dx=x<lx?lx-x:(x>hx?x-hx:0), dy=y<ly?ly-y:(y>hy?y-hy:0), dz=z<lz?lz-z:(z>hz?z-hz:0);
              if(dx*dx+dy*dy+dz*dz<=rr) return true; } } } } }
    return false;
  }
  function ccField(en,x,y,z,nok){
    // 721: what a display crop hid when a selection was made is not of it — after the inversion too (the training
    // screen's "crop outside" does not take what was hidden): max(the entry's field, its crops)
    // `kin` — the entry is the INSIDE of a selection (the red of the training screen): there the crops take away, min(f, -crops)
    if(en.k&&!nok){ const f=ccField(en,x,y,z,true), g=amCropKField(en,x,y,z); return en.kin?(-g<f?-g:f):(g>f?g:f); }
    if(en._ix){ const f=ccFieldIx(en._ix,en.ops,x,y,z,en); return en.inv?-f:f; }
    let f=en.st?(en.st(en.cur)?-CC_BIG:CC_BIG):Infinity;
    for(const op of en.ops){ if(op.t==='faces'){ const v=op.m.get(en.cur); if(v!==undefined) f=(v>0)?-CC_BIG:CC_BIG; continue; }
      if(op.t==='minus'){ f=ccMinus(op,en.cur,f,x,y,z); continue; }
      const g=ccOpField(op,x,y,z); f=(op.s>=0)?Math.min(f,g):Math.max(f,-g); }
    return en.inv?-f:f; }
  // 651ב (Eli, 11/11: "רק את החלק החופף, בלי חורים"): the overlap of two layers is taken off one of them by an act of its own,
  // in its place among the layer's acts — a minus. It holds a frozen copy of the OTHER layer's mark (the one that keeps) on
  // the sub-faces of the overlap (op.F): its dabs near them, its face-level acts on them, where each of them starts. In a
  // sub-face of op.F the layer's field becomes "this layer AND NOT the keeping one": max(f, -keep's field) — the same
  // field the line is cut by everywhere, so the cut is the engine's own; outside op.F the act is not there at all. A
  // stroke after it paints again (the acts' order), and taking the act back is one act. Frozen, not live: an act is
  // history — a later edit of the keeping layer does not move this one's area (as a deletion behaves).
  // op.W — the sub-faces of op.F this layer marked WHOLE when the act was made, by a mark its field may not know (a hand's
  // mark from before the acts were kept): "this layer" there is the whole sub-face, whatever the field says
  function ccMinus(op,cur,f,x,y,z){ if(!op.F.has(cur)) return f;
    const ke=ccMinusEn(op); ke.cur=cur; if(op.W&&op.W.has(cur)) f=-CC_BIG;
    // 1312: op.add — the act ADDS its mark there instead (a polygon laid on the model, on its outline's sub-faces): "this layer OR it"
    const g=ccField(ke,x,y,z); return op.add?Math.min(f,g):Math.max(f,-g); }
  // the keeping layer's frozen mark as an entry of the field, made once
  function ccMinusEn(op){ let ke=op.en; if(!ke){ const st=op.k.st, ops=op.k.ops;
      ke=op.en={faces:null, S:null, ops:ops, inv:false, cur:-1, st:t=>st.has(t), _ix:ops.length>1?ccIndex(ops):null}; }
    return ke; }
  function ccBBox(en){ const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
    for(const op of en.ops){
      if(op.t==='balls'){ for(let i=0;i+2<op.c.length;i+=3) for(let k=0;k<3;k++){
          lo[k]=Math.min(lo[k],op.c[i+k]-op.r); hi[k]=Math.max(hi[k],op.c[i+k]+op.r);} }
      else if(op.t==='box'){ const rad=Math.hypot(op.h[0],op.h[1],op.h[2]);
        for(let k=0;k<3;k++){ lo[k]=Math.min(lo[k],op.c[k]-rad); hi[k]=Math.max(hi[k],op.c[k]+rad);} }
      // 470: a flat polygon reaches its points and twice its band around them (a point of the plane
      // inside the outline is within the band of a point of it); a deep one runs through the model
      // 479: a polygon on the screen of a locked view ('proj') — the funnel from the eye — is as unbounded
      else if(op.t==='poly'){ if(op.m==='deep'||op.m==='proj') return [[-Infinity,-Infinity,-Infinity],[Infinity,Infinity,Infinity]];
        for(let i=0;i+2<op.p.length;i+=3) for(let k=0;k<3;k++){
          lo[k]=Math.min(lo[k],op.p[i+k]-2*op.b); hi[k]=Math.max(hi[k],op.p[i+k]+2*op.b);} }
      // 651ב: a minus reaches its own sub-faces (their box, kept on the op — amMinusBox)
      else if(op.t==='minus'&&op.bb){ for(let k=0;k<3;k++){ lo[k]=Math.min(lo[k],op.bb[0][k]); hi[k]=Math.max(hi[k],op.bb[1][k]); } } }
    return [lo,hi]; }
  // 683: the distance from a point to the triangle at P[o..o+8] (Ericson, Real-Time Collision Detection, 5.1.5) — a dab's
  // own sub-face is the one its centre lies on: the distance to the sub-face itself, not to its centre
  function ccPtTri(px,py,pz,P,o){
    const ax=P[o],ay=P[o+1],az=P[o+2],bx=P[o+3],by=P[o+4],bz=P[o+5],cx=P[o+6],cy=P[o+7],cz=P[o+8];
    const abx=bx-ax,aby=by-ay,abz=bz-az,acx=cx-ax,acy=cy-ay,acz=cz-az,apx=px-ax,apy=py-ay,apz=pz-az;
    const D=(x,y,z)=>Math.hypot(px-x,py-y,pz-z);
    const d1=abx*apx+aby*apy+abz*apz, d2=acx*apx+acy*apy+acz*apz; if(d1<=0&&d2<=0) return D(ax,ay,az);
    const bpx=px-bx,bpy=py-by,bpz=pz-bz, d3=abx*bpx+aby*bpy+abz*bpz, d4=acx*bpx+acy*bpy+acz*bpz; if(d3>=0&&d4<=d3) return D(bx,by,bz);
    const vc=d1*d4-d3*d2; if(vc<=0&&d1>=0&&d3<=0){ const v=d1/(d1-d3); return D(ax+v*abx,ay+v*aby,az+v*abz); }
    const cpx=px-cx,cpy=py-cy,cpz=pz-cz, d5=abx*cpx+aby*cpy+abz*cpz, d6=acx*cpx+acy*cpy+acz*cpz; if(d6>=0&&d5<=d6) return D(cx,cy,cz);
    const vb=d5*d2-d1*d6; if(vb<=0&&d2>=0&&d6<=0){ const w=d2/(d2-d6); return D(ax+w*acx,ay+w*acy,az+w*acz); }
    const va=d3*d6-d5*d4; if(va<=0&&(d4-d3)>=0&&(d5-d6)>=0){ const w=(d4-d3)/((d4-d3)+(d5-d6)); return D(bx+w*(cx-bx),by+w*(cy-by),bz+w*(cz-bz)); }
    const dn=va+vb+vc; if(!(dn>0)) return Math.min(D(ax,ay,az),D(bx,by,bz),D(cx,cy,cz));   // a sub-face with no area
    const v=vb/dn, w=vc/dn; return D(ax+abx*v+acx*w,ay+aby*v+acy*w,az+abz*v+acz*w);
  }
  const CC_OWN=0.05, CC_OWN_CELL=0.05;   // 683: how far from its own sub-face a dab's centre may lie — a point hit on the surface, but the surface may have moved since (a smoothed model; zzz: centres up to 4.8 cm off it); its centres' cells
  function ccEdgeZero(Pi,Pj,fi,fj,en){
    const less=(a,b)=>a[0]!==b[0]?a[0]<b[0]:(a[1]!==b[1]?a[1]<b[1]:a[2]<b[2]);
    const swap=less(Pj,Pi);
    if(swap){ const t=Pi;Pi=Pj;Pj=t; const u=fi;fi=fj;fj=u; }
    let lo=0,hi=1,flo=fi;
    for(let k=0;k<CC_ITERS;k++){ const mid=0.5*(lo+hi);
      const fm=ccField(en,Pi[0]+mid*(Pj[0]-Pi[0]),Pi[1]+mid*(Pj[1]-Pi[1]),Pi[2]+mid*(Pj[2]-Pi[2]));
      if((fm>0)===(flo>0)){lo=mid;flo=fm;} else hi=mid; }
    const t=0.5*(lo+hi); return swap?1-t:t; }
  const CC_EDGE_MIN=8, CC_EDGE_STEP=0.01, CC_EDGE_MAX=64, CC_ARC_TOL=0.0015, CC_ARC_DEPTH=8;
  function ccLess(a,b){return a[0]!==b[0]?a[0]<b[0]:(a[1]!==b[1]?a[1]<b[1]:a[2]<b[2]);}
  function ccLerp(a,b,t){return [a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1]),a[2]+t*(b[2]-a[2])];}
  function ccZeroRaw(A,B,fa,en){ let lo=0,hi=1,flo=fa;
    for(let k=0;k<CC_ITERS;k++){ const m=0.5*(lo+hi); const q=ccLerp(A,B,m); const fm=ccField(en,q[0],q[1],q[2]);
      if((fm>0)===(flo>0)){lo=m;flo=fm;} else hi=m; }
    return 0.5*(lo+hi); }
  function ccEdgeCrossings(Pi,Pj,fi,fj,en){
    const swap=ccLess(Pj,Pi); const A=swap?Pj:Pi, B=swap?Pi:Pj, fa=swap?fj:fi, fb=swap?fi:fj;
    const L=Math.hypot(B[0]-A[0],B[1]-A[1],B[2]-A[2]);
    const n=Math.min(CC_EDGE_MAX,Math.max(CC_EDGE_MIN,Math.ceil(L/CC_EDGE_STEP)));
    const ts=[], fs=[]; for(let k=0;k<=n;k++) ts.push(k/n);
    // numpy's linspace: the same probe points to the last bit where it matters
    for(let k=0;k<=n;k++){ if(k===0) fs.push(fa); else if(k===n) fs.push(fb);
      else { const q=[A[0]+ts[k]*(B[0]-A[0]),A[1]+ts[k]*(B[1]-A[1]),A[2]+ts[k]*(B[2]-A[2])]; fs.push(ccField(en,q[0],q[1],q[2])); } }
    const out=[];
    for(let k=0;k<n;k++) if((fs[k]>0)!==(fs[k+1]>0)){
      const a0=[A[0]+ts[k]*(B[0]-A[0]),A[1]+ts[k]*(B[1]-A[1]),A[2]+ts[k]*(B[2]-A[2])];
      const b0=[A[0]+ts[k+1]*(B[0]-A[0]),A[1]+ts[k+1]*(B[1]-A[1]),A[2]+ts[k+1]*(B[2]-A[2])];
      const u=ccZeroRaw(a0,b0,fs[k],en); out.push(ts[k]+u*(ts[k+1]-ts[k])); }
    return (swap?out.map(t=>1-t):out).sort((a,b)=>a-b); }
  function ccBary(P,Q){ const e1=[P[1][0]-P[0][0],P[1][1]-P[0][1],P[1][2]-P[0][2]], e2=[P[2][0]-P[0][0],P[2][1]-P[0][1],P[2][2]-P[0][2]], w=[Q[0]-P[0][0],Q[1]-P[0][1],Q[2]-P[0][2]];
    const a11=e1[0]*e1[0]+e1[1]*e1[1]+e1[2]*e1[2], a12=e1[0]*e2[0]+e1[1]*e2[1]+e1[2]*e2[2], a22=e2[0]*e2[0]+e2[1]*e2[1]+e2[2]*e2[2];
    const b1=w[0]*e1[0]+w[1]*e1[1]+w[2]*e1[2], b2=w[0]*e2[0]+w[1]*e2[1]+w[2]*e2[2], det=a11*a22-a12*a12;
    if(Math.abs(det)<1e-30) return null; const u=(b1*a22-b2*a12)/det, v=(a11*b2-a12*b1)/det; return [1-u-v,u,v]; }
  // 9א (Eli, 25/12: "קצה הסימון בצד הקדמי לא נצבע טוב"): the line was looked for on both sides of the chord and the nearer one taken. In a
  // large sub-face the chord of a sloped strip crosses the strip's middle, and the nearer one is then the strip's OTHER edge: the
  // outline folded and a sliver was left of it (0.0216 of the sub-face for 0.2946). `way` 1: the points come in the order of the
  // kept polygon, its inside on their left, so the side is known — from a kept point the line is on the right, from a point cut
  // away on the left. 0 or none (the outline a tangled sub-face falls back to): both sides, as it was
  function ccArc(Qa,Ba,Qb,Bb,P,B,fv,en,depth,way){
    if(depth<=0) return [];
    const S3=[0.25,0.5,0.75]; let w=0, fm=0, best=-1;
    const Qs=S3.map(t=>ccLerp(Qa,Qb,t));
    for(let k=0;k<3;k++){ const f=ccField(en,Qs[k][0],Qs[k][1],Qs[k][2]); if(Math.abs(f)>best){best=Math.abs(f);w=k;fm=f;} }
    if(Math.abs(fm)<=CC_ARC_TOL) return [];
    const Qm=Qs[w], Bm=ccLerp(Ba,Bb,S3[w]);
    const d=[Qb[0]-Qa[0],Qb[1]-Qa[1],Qb[2]-Qa[2]];
    const e1=[P[1][0]-P[0][0],P[1][1]-P[0][1],P[1][2]-P[0][2]], e2=[P[2][0]-P[0][0],P[2][1]-P[0][1],P[2][2]-P[0][2]];
    const nr=[e1[1]*e2[2]-e1[2]*e2[1],e1[2]*e2[0]-e1[0]*e2[2],e1[0]*e2[1]-e1[1]*e2[0]];
    let u=[nr[1]*d[2]-nr[2]*d[1],nr[2]*d[0]-nr[0]*d[2],nr[0]*d[1]-nr[1]*d[0]];
    const ul=Math.hypot(u[0],u[1],u[2]); if(ul<1e-18) return []; u=[u[0]/ul,u[1]/ul,u[2]/ul];
    const lm=ccBary(P,Qm), l1=ccBary(P,[Qm[0]+u[0],Qm[1]+u[1],Qm[2]+u[2]]); if(!lm||!l1) return [];
    const dl=[l1[0]-lm[0],l1[1]-lm[1],l1[2]-lm[2]];
    let bestZ=null, bestS=Infinity;
    for(const sg of [1,-1]){ if(way&&sg!==(fm>0?-way:way)) continue;
      let smax=Infinity; for(let i=0;i<3;i++){ const r=sg*dl[i]; if(r<-1e-15) smax=Math.min(smax,-lm[i]/r); }
      if(!(smax>1e-12)||smax===Infinity) continue;
      const E=[Qm[0]+sg*smax*u[0],Qm[1]+sg*smax*u[1],Qm[2]+sg*smax*u[2]];
      const fE=ccField(en,E[0],E[1],E[2]); if((fE>0)===(fm>0)) continue;
      const t=ccEdgeZero(Qm,E,fm,fE,en);
      if(t*smax<bestS){ bestS=t*smax; bestZ=[E,t]; } }
    if(!bestZ) return [];
    const [E,t]=bestZ, lE=ccBary(P,E);
    const BE=[0,1,2].map(c=>lE[0]*B[0][c]+lE[1]*B[1][c]+lE[2]*B[2][c]);
    const Z=ccLerp(Qm,E,t), BZ=ccLerp(Bm,BE,t);
    return ccArc(Qa,Ba,Z,BZ,P,B,fv,en,depth-1,way).concat([[Z,BZ]],ccArc(Z,BZ,Qb,Bb,P,B,fv,en,depth-1,way)); }
  function ccArea2(a,b,c){return (b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);}
  // each time the ear whose smallest angle is the largest, of equals the first. 1.8.28 on the big synagogue: a sliver of 3277 corners took
  // 37 s here, every question asked again for every ear taken away. Each is asked once now, with the same triangles in the same order:
  // an ear's area and angle are its three corners' and stand until a neighbour goes; a corner found inside it keeps it closed for as long
  // as that corner is there; found open it stays open, since corners only go. Whether one is inside is asked only of an ear that would win
  function ccEarclip(pp,bb){
    let idx=pp.map((_,i)=>i); const uv=bb.map(b=>[b[1],b[2]]); const out=[];
    const N=idx.length, Q=new Float64Array(N).fill(-2), S=new Int32Array(N).fill(-1), live=new Uint8Array(N).fill(1);   // Q: -2 not asked, -1 no area, or the angle. S: -1 not asked, -2 open, or the corner inside
    const ang=(p,q,r)=>{const v1=[q[0]-p[0],q[1]-p[1]],v2=[r[0]-p[0],r[1]-p[1]];const n1=Math.hypot(v1[0],v1[1]),n2=Math.hypot(v2[0],v2[1]);
      if(n1<1e-18||n2<1e-18) return 0; return Math.acos(Math.max(-1,Math.min(1,(v1[0]*v2[0]+v1[1]*v2[1])/(n1*n2))));};
    while(idx.length>3){ let best=null,bq=-1; const n=idx.length;
      for(let k=0;k<n;k++){ const ib=idx[k]; let q=Q[ib]; if(q===-1||(q!==-2&&!(q>bq+1e-12))||(S[ib]>=0&&live[S[ib]])) continue;
        const ia=idx[(k-1+n)%n], ic=idx[(k+1)%n], A=uv[ia],Bq=uv[ib],C=uv[ic];
        if(q===-2){ if(ccArea2(A,Bq,C)<=1e-18){ Q[ib]=-1; continue; }
          q=Q[ib]=Math.min(ang(A,Bq,C),ang(Bq,C,A),ang(C,A,Bq)); if(!(q>bq+1e-12)) continue; }
        if(S[ib]!==-2){ let f=-2;
          for(const m of idx){ if(m===ia||m===ib||m===ic) continue; const Pm=uv[m];
            if(ccArea2(A,Bq,Pm)>1e-18&&ccArea2(Bq,C,Pm)>1e-18&&ccArea2(C,A,Pm)>1e-18){f=m;break;} }
          S[ib]=f; if(f!==-2) continue; }
        best=k; bq=q; }
      if(best===null){ for(let k=1;k<idx.length-1;k++) out.push([[pp[idx[0]],pp[idx[k]],pp[idx[k+1]]],[bb[idx[0]],bb[idx[k]],bb[idx[k+1]]]]); idx=[]; break; }
      const n2=idx.length, ia=idx[(best-1+n2)%n2], ib=idx[best], ic=idx[(best+1)%n2];
      out.push([[pp[ia],pp[ib],pp[ic]],[bb[ia],bb[ib],bb[ic]]]); idx.splice(best,1);
      live[ib]=0; Q[ia]=Q[ic]=-2; S[ia]=S[ic]=-1; }
    if(idx.length===3&&ccArea2(uv[idx[0]],uv[idx[1]],uv[idx[2]])>1e-18) out.push([[pp[idx[0]],pp[idx[1]],pp[idx[2]]],[bb[idx[0]],bb[idx[1]],bb[idx[2]]]]);
    return out; }
  function ccClipPoly(P,B,en,fv,cross){
    let pp=[], bb=[], nw=[]; const way=cross[0].length+cross[1].length+cross[2].length===2?1:0;   // one stretch: its side is known (ccArc)
    for(let i=0;i<3;i++){ const j=(i+1)%3;
      if(fv[i]>0){pp.push(P[i]);bb.push(B[i]);nw.push(false);}
      for(let t of cross[i]){ if(t<CC_SNAP)t=0; else if(t>1-CC_SNAP)t=1;
        pp.push(ccLerp(P[i],P[j],t)); bb.push(ccLerp(B[i],B[j],t)); nw.push(true); } }
    if(pp.length>=2){ const n=pp.length, p2=[], b2=[], n2=[];
      for(let k=0;k<n;k++){ p2.push(pp[k]); b2.push(bb[k]); n2.push(nw[k]);
        if(nw[k]&&nw[(k+1)%n]&&(n>2||k===n-1)) for(const [q,b] of ccArc(pp[k],bb[k],pp[(k+1)%n],bb[(k+1)%n],P,B,fv,en,CC_ARC_DEPTH,way)){p2.push(q);b2.push(b);n2.push(true);} }
      pp=p2; bb=b2; nw=n2; }
    return {pp:pp, bb:bb, nw:nw};
  }
  const CC_SPLIT=8;
  function ccMid(a,b){ return ccLess(b,a)?ccLerp(b,a,0.5):ccLerp(a,b,0.5); }
  function ccPk(p){ return p[0]+','+p[1]+','+p[2]; }
  // `on`: which corners are kept, by the crossings FOUND on the edges. An edge is asked every centimetre or so, and a gap narrower
  // than that is missed on it; a midpoint that falls in such a gap says "cut away" where its edge says "kept", and the crossings
  // round a part came out odd, with no pairs to make. The edge is believed: an inner edge that leaves such a midpoint is crossed
  // at the midpoint itself
  function ccLinks(P,fv,X,en,depth,L,on){
    if(!on) on=fv.map(v=>v>0);
    const cr=[0,1,2].map(i=>{ if(X[i]) return X[i]; const j=(i+1)%3;
      const sw=ccLess(P[j],P[i]), A=sw?P[j]:P[i], Z=sw?P[i]:P[j], fa=sw?fv[j]:fv[i], fz=sw?fv[i]:fv[j];
      const xs=ccEdgeCrossings(A,Z,fa,fz,en).map(t=>{ const q=ccLerp(A,Z,t); return {t:sw?1-t:t, id:ccPk(q), p:q}; });
      for(const [c,o,t] of [[i,j,0],[j,i,1]]) if(on[c]!==(fv[c]>0)) xs.push({t:t, id:'m'+ccPk(P[c])+'/'+ccPk(P[o]), p:P[c]});
      return xs.sort((a,b)=>a.t-b.t); });
    const n=cr[0].length+cr[1].length+cr[2].length;
    if(n>2&&depth<CC_SPLIT){
      const M=[ccMid(P[0],P[1]),ccMid(P[1],P[2]),ccMid(P[2],P[0])];
      const fm=M.map(q=>ccField(en,q[0],q[1],q[2]));
      const lo=c=>c.filter(x=>x.t<0.5).map(x=>({t:2*x.t,id:x.id,p:x.p})),
            hi=c=>c.filter(x=>x.t>=0.5).map(x=>({t:2*x.t-1,id:x.id,p:x.p})),
            om=cr.map((c,i)=>on[i]!==((c.filter(x=>x.t<0.5).length&1)===1));
      return ccLinks([P[0],M[0],M[2]],[fv[0],fm[0],fm[2]],[lo(cr[0]),null,hi(cr[2])],en,depth+1,L,[on[0],om[0],om[2]])
          && ccLinks([M[0],P[1],M[1]],[fm[0],fv[1],fm[1]],[hi(cr[0]),lo(cr[1]),null],en,depth+1,L,[om[0],on[1],om[1]])
          && ccLinks([M[2],M[1],P[2]],[fm[2],fm[1],fv[2]],[null,hi(cr[1]),lo(cr[2])],en,depth+1,L,[om[2],om[1],on[2]])
          && ccLinks([M[0],M[1],M[2]],[fm[0],fm[1],fm[2]],[null,null,null],en,depth+1,L,om); }
    if(n===0) return true;
    const xs=cr[0].concat(cr[1],cr[2]);
    if(n!==2){                               // still tangled at the deepest split — a cell a 256th of the sub-face (4 mm in one of a
      // metre). The outline there is led from every place it leaves the kept part to the next where it comes back, straight:
      // no stretch crosses another, so the piece is out by less than the cell. (It was given up,
      // and the whole sub-face was joined in the order of its crossings, folded: Eli's station 10, a triangle of 0.75 taken whole.)
      if(n&1) return false;
      const s=on[0]?0:1; for(let k=s;k<n+s;k+=2) L.push({a:xs[k%n], b:xs[(k+1)%n], P:null});
      return true; }
    L.push({a:xs[0], b:xs[1], P:P, fv:fv}); return true;
  }
  function ccMultiPolys(P,B,en,fv,cross){
    const E=[[],[],[]];
    for(let i=0;i<3;i++){ const j=(i+1)%3;
      cross[i].forEach((t0,k)=>{ let t=t0; if(t<CC_SNAP)t=0; else if(t>1-CC_SNAP)t=1;
        E[i].push({t:t0, id:'e'+i+'_'+k, p:ccLerp(P[i],P[j],t), b:ccLerp(B[i],B[j],t)}); }); }
    const Lk=[]; if(!ccLinks(P,fv,E,en,0,Lk)) return null;
    const adj=new Map(), add=(a,b,seg)=>{ let l=adj.get(a.id); if(!l){l=[];adj.set(a.id,l);} l.push({o:b,seg:seg}); };
    for(const seg of Lk){ add(seg.a,seg.b,seg); add(seg.b,seg.a,seg); }
    const I3=[[1,0,0],[0,1,0],[0,0,1]], Z3=[0,0,0];
    // the line from a crossing on the triangle's edge to where it leaves it, and its points
    const trace=s0=>{ const pts=[]; let cur=s0, prev=null;
      for(let g=0;g<4096;g++){ const nb=(adj.get(cur.id)||[]).filter(q=>q.seg!==prev); if(nb.length!==1) return null;
        const q=nb[0];
        if(q.seg.P) for(const [z] of ccArc(cur.p,Z3,q.o.p,Z3,q.seg.P,I3,q.seg.fv,en,CC_ARC_DEPTH,1)) pts.push(z);
        if(q.o.id[0]==='e') return {end:q.o, pts:pts};
        pts.push(q.o.p); prev=q.seg; cur=q.o; }
      return null; };
    const Bd=[]; for(let i=0;i<3;i++){ Bd.push({c:i,k:fv[i]>0}); E[i].forEach((x,n)=>Bd.push({x:x,k:(fv[i]>0)!==(n%2===0)})); }   // kept or not after it: by the crossings found
    const nB=Bd.length, at=new Map(); Bd.forEach((q,i)=>{ if(q.x) at.set(q.x.id,i); });
    const enters=i=>Bd[i].k;
    const seen=new Set(), polys=[];
    for(let s0=0;s0<nB;s0++){ if(!Bd[s0].x||seen.has(Bd[s0].x.id)||!enters(s0)) continue;
      const pp=[], bb=[]; let i=s0, g=0;
      for(;;){ if(++g>64) return null;
        const x=Bd[i].x; seen.add(x.id); pp.push(x.p); bb.push(x.b);
        let k=(i+1)%nB;
        while(Bd[k].c!==undefined){ if(!Bd[k].k) return null; pp.push(P[Bd[k].c]); bb.push(B[Bd[k].c]); k=(k+1)%nB; }
        if(enters(k)) return null;
        const e=Bd[k].x; seen.add(e.id); pp.push(e.p); bb.push(e.b);
        const tr=trace(e); if(!tr) return null;
        for(const z of tr.pts){ const l=ccBary(P,z); if(!l) return null; pp.push(z);
          bb.push([0,1,2].map(c=>l[0]*B[0][c]+l[1]*B[1][c]+l[2]*B[2][c])); }
        i=at.get(tr.end.id); if(!enters(i)) return null;
        if(i===s0) break; }
      polys.push({pp:pp,bb:bb}); }
    return polys.length?polys:null;
  }
  function ccTriangulate(pp,bb,out){
    const d=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);
    if(pp.length===3) out.push([pp,bb]);
    else if(pp.length===4){
      // the shorter diagonal — when it lies inside: a quad the line bends into is not convex,
      // and its other diagonal runs outside it (318: kept and cut overlapped by 1-2%)
      const A=(i,j,k)=>ccArea2([bb[i][1],bb[i][2]],[bb[j][1],bb[j][2]],[bb[k][1],bb[k][2]]);
      const ok02=A(0,1,2)*A(0,2,3)>0, ok13=A(0,1,3)*A(1,2,3)>0;
      if(ok02&&(!ok13||d(pp[0],pp[2])<=d(pp[1],pp[3]))){ out.push([[pp[0],pp[1],pp[2]],[bb[0],bb[1],bb[2]]]); out.push([[pp[0],pp[2],pp[3]],[bb[0],bb[2],bb[3]]]); }
      else if(ok13){ out.push([[pp[0],pp[1],pp[3]],[bb[0],bb[1],bb[3]]]); out.push([[pp[1],pp[2],pp[3]],[bb[1],bb[2],bb[3]]]); }
      else for(const t of ccEarclip(pp,bb)) out.push(t); }
    else if(pp.length>4) for(const t of ccEarclip(pp,bb)) out.push(t);
  }
  function ccClipTri(P,B,en){
    const fv=[ccField(en,...P[0]),ccField(en,...P[1]),ccField(en,...P[2])];
    const cross=[0,1,2].map(i=>ccEdgeCrossings(P[i],P[(i+1)%3],fv[i],fv[(i+1)%3],en));
    const nx=cross[0].length+cross[1].length+cross[2].length;
    if(!nx) return (fv[0]<=0&&fv[1]<=0&&fv[2]<=0)?[]:[[P,B]];
    let polys=nx>2?ccMultiPolys(P,B,en,fv,cross):null;
    if(!polys){ const r=ccClipPoly(P,B,en,fv,cross); polys=[{pp:r.pp,bb:r.bb}]; }
    const out=[]; for(const q of polys) ccTriangulate(q.pp,q.bb,out);
    return out.filter(([p])=>{const ax=p[1][0]-p[0][0],ay=p[1][1]-p[0][1],az=p[1][2]-p[0][2],
      bx=p[2][0]-p[0][0],by=p[2][1]-p[0][1],bz=p[2][2]-p[0][2];
      return Math.hypot(ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx)>1e-14;});
  }
  function ccCorner(f,c){const o=f*9+c*3;return [pos[o],pos[o+1],pos[o+2]];}
  function ccCutFace(f,idx,entries){
    let tris=[[[ccCorner(f,0),ccCorner(f,1),ccCorner(f,2)],[[1,0,0],[0,1,0],[0,0,1]]]];
    for(const ei of idx){ entries[ei].cur=f; const nx=[]; for(const [p,b] of tris) for(const t of ccClipTri(p,b,entries[ei])) nx.push(t);
      tris=nx; if(!tris.length) break; }
    return tris; }
  // 555 (Eli, a Kennedy hand of 2,000 m²: the screen frozen after the open and a sheet's load; "מאשר לבנות לפי ההמלצה"):
  // the plan as steps — the same code, in the same order, pausing now and then (`yield`, with how far the faces have come)
  // so a long cut can be spread over frames (amCutStep). ccPlan runs it to the end at once, exactly as it always ran
  function* ccPlanG(entries,cand,seeds){
    const removed=cand?null:new Uint8Array(N), cuts=new Map();
    const vkey=(f,c)=>{const o=f*9+c*3;return Math.round(pos[o]*1e5)+','+Math.round(pos[o+1]*1e5)+','+Math.round(pos[o+2]*1e5);};
    let yk=0;
    for(let ei=0;ei<entries.length;ei++){ const en=entries[ei];
      if(!en.ops||!en.ops.length){ for(const f of en.faces) if(f<N) removed[f]=1; continue; }
      if(en._ix===undefined) en._ix=en.ops.length>1?ccIndex(en.ops):null;
      const S=en.S||(()=>{const a=new Uint8Array(N); for(const f of en.faces) if(f<N) a[f]=1; return a;})();
      const [lo,hi]=ccBBox(en);
      const fv=new Map(), mixed=new Set(), bitten=new Set(), whole=[];   // 670: whole ones the layer marks
      const erased=new Set(); for(const op of en.ops) if(op.t==='faces') for(const [f,v] of op.m) if(v<0) erased.add(f); else erased.delete(f);   // 670e
      // `cand`: only these faces are looked at (26/09: the red while the hand paints)
      const nC=cand?cand.length:N;
      for(let q=0;q<nC;q++){ if((q&63)===63) yield 0.8*q/nC;
        const f=cand?cand[q]:q; if(f>=N) continue; const o=f*9; let inb=true; en.cur=f;
        // 682א (S37's erase on a stroke, 11/11): the face is asked when its BOX meets the shape's box — not when one of its corners
        // lies in it: a dab's bulge past an edge whose ends are both outside the box (r=0.3 on a vertex, the next corners at 0.333)
        // was skipped, and its piece fell off the line (live: the box is the stroke's; at an open, the layer's — the two differed)
        for(let k=0;k<3&&inb;k++){ const a0=pos[o+k],a1=pos[o+3+k],a2=pos[o+6+k];
          if(Math.max(a0,a1,a2)<lo[k]||Math.min(a0,a1,a2)>hi[k]) inb=false; }
        if(!inb) continue;
        // 710א: a seed of the ring (amMarkLocalG) is on the line as its piece was cut — its corners and its bite are the piece's
        if(en.fix&&en.fix.has(f)){ const pc=en.pcs.get(f); if(pc&&pc.fv){ mixed.add(f); fv.set(f,pc.fv); if(pc.bt) bitten.add(f); continue; } }
        const IX=en._ix, w=[-1,-1,-1];   // 1168: how far the line surely is from each corner (ccEdgeFar); -1 — not known
        const v=[0,1,2].map(c=>{ if(IX) IX.raw=-1; const q=ccField(en,pos[o+c*3],pos[o+c*3+1],pos[o+c*3+2]); if(IX&&!en.k) w[c]=IX.raw; return q; });
        const n=(v[0]<=0)+(v[1]<=0)+(v[2]<=0);
        if(n>0&&n<3){ mixed.add(f); fv.set(f,v); continue; }
        // corners that agree may hide an edge the shape enters and leaves (crop_clip.py)
        const P=[ccCorner(f,0),ccCorner(f,1),ccCorner(f,2)];
        const el=Math.max(Math.hypot(P[1][0]-P[0][0],P[1][1]-P[0][1],P[1][2]-P[0][2]),
                          Math.hypot(P[2][0]-P[1][0],P[2][1]-P[1][1],P[2][2]-P[1][2]),
                          Math.hypot(P[0][0]-P[2][0],P[0][1]-P[2][1],P[0][2]-P[2][2]));
        const far=[0,1,2].map(i=>ccEdgeFar(P[i],P[(i+1)%3],w[i],w[(i+1)%3]));   // 1168: an edge the line cannot reach is not probed
        if(!(far[0]&&far[1]&&far[2])&&Math.min(Math.abs(v[0]),Math.abs(v[1]),Math.abs(v[2]))<el&&ccIxReach(en,P))   // 709: and a dab within reach of it
          for(let i=0;i<3;i++) if(!far[i]&&ccEdgeCrossings(P[i],P[(i+1)%3],v[i],v[(i+1)%3],en).length){
            mixed.add(f); fv.set(f,v); bitten.add(f); break; }
        if(!mixed.has(f)&&((n===3&&S[f])||(n===0&&erased.has(f)))) whole.push(f); }   // 670e: or erased whole by the layer
      if(!cand){ for(const f of en.faces) if(f<N&&!mixed.has(f)) removed[f]=1; }   // whole, as before
      // the crossed edges of the mixed faces, keyed by their welded ends
      const edges=new Map(), nrm=new Map();
      for(const f of mixed){ if((++yk&1023)===0) yield 0.85;
        const v=fv.get(f), k=[vkey(f,0),vkey(f,1),vkey(f,2)];
        const a=ccCorner(f,0),b=ccCorner(f,1),c=ccCorner(f,2);
        const ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],wx=c[0]-a[0],wy=c[1]-a[1],wz=c[2]-a[2];
        const nx=uy*wz-uz*wy,ny=uz*wx-ux*wz,nz=ux*wy-uy*wx,nl=Math.hypot(nx,ny,nz)||1;
        nrm.set(f,[nx/nl,ny/nl,nz/nl]);
        for(let i=0;i<3;i++){ const j=(i+1)%3;
          const ek=k[i]<k[j]?k[i]+'|'+k[j]:k[j]+'|'+k[i];
          (edges.get(ek)||edges.set(ek,[]).get(ek)).push(f); } }
      // an edge is crossed when its ends disagree, or — beside a bitten face — when it has a crossing
      const ekCross=new Map();
      const crossedEdge=(f,i)=>{ const v=fv.get(f), j=(i+1)%3;
        if((v[i]<=0)!==(v[j]<=0)) return true;
        const k=[vkey(f,0),vkey(f,1),vkey(f,2)], ek=k[i]<k[j]?k[i]+'|'+k[j]:k[j]+'|'+k[i];
        const gs=edges.get(ek)||[]; if(!gs.some(g=>bitten.has(g))) return false;
        // 710א: an edge of a seed, checked once, is read from its piece; a check made now is kept — on the seed's piece, or (a
        // sub-face of the region) for the piece this cut makes of it
        en.cur=f; if(!ekCross.has(ek)){ const sd=!!(en.fix&&en.fix.has(f)), pc=sd?en.pcs.get(f):null; let r;
          if(pc&&pc.ec&&pc.ec[i]!==undefined) r=pc.ec[i];
          else { r=ccEdgeCrossings(ccCorner(f,i),ccCorner(f,j),v[i],v[j],en).length>0; if(pc) (pc.ec||(pc.ec=[]))[i]=r; else if(!sd&&en.eco) en.eco.set(f*3+i,r); }
          ekCross.set(ek,r); }
        return ekCross.get(ek); };
      const band=new Set(), q=[];
      // `seeds`: faces already known to be on the line just outside the region asked about —
      // the neighbours a face in it may be reached from (26/09)
      // 670 (found in 651's gate, 08/11): the line grew only from a mixed sub-face the layer marks (S) — and a sub-face the
      // layer marks WHOLE (a block: an accepted proposal, a grow, a threshold) is wholly inside, not mixed: a stroke's end
      // past the block's edge, with no marked mixed sub-face of its own, fell off the line with its pieces — at every open
      // of the work too (the whole cut), and the area went DOWN as marks were added. Such a whole sub-face carries the line
      // one step: a mixed sub-face beside it (a shared edge, the normals agreeing — CC_FOLD, as everywhere on the line) is
      // on it. Only a whole one the layer marks: a stroke still marks only the surface it was painted on (324)
      // 670e (670's open case, 09/11): the same at a block ERASED whole (a face-level erase — an accepted delete, a hand's): the
      // sub-faces it erased are wholly outside, not mixed, and at the whole cut (an open of the work) a stroke's sliver just past
      // its edge, with no marked mixed sub-face of its own, fell off the line (live, the line before the erase kept it). Such an
      // erased sub-face carries the line one step too, under the same rule
      const byWhole=new Set();
      for(const f of whole){ const k=[vkey(f,0),vkey(f,1),vkey(f,2)];
        const a=ccCorner(f,0),b=ccCorner(f,1),c=ccCorner(f,2), ux=b[0]-a[0],uy=b[1]-a[1],uz=b[2]-a[2],wx=c[0]-a[0],wy=c[1]-a[1],wz=c[2]-a[2];
        const nx=uy*wz-uz*wy,ny=uz*wx-ux*wz,nz=ux*wy-uy*wx,nl=Math.hypot(nx,ny,nz)||1;
        for(let i=0;i<3;i++){ const j=(i+1)%3, ek=k[i]<k[j]?k[i]+'|'+k[j]:k[j]+'|'+k[i];
          for(const g of (edges.get(ek)||[])){ if(S[g]||byWhole.has(g)) continue; const n2=nrm.get(g);
            if(Math.abs(nx*n2[0]+ny*n2[1]+nz*n2[2])/nl>CC_FOLD) byWhole.add(g); } } }
      // 683 (found in 682's diagnosis; Eli, 11/11: "מאשר 683 כתוכנית"): the line grew only from a sub-face the layer marks (its
      // centre inside a dab), from a block marked whole (670) or erased whole (670e) — and a small dab lying across the edge
      // between two sub-faces, no corner and no centre of either inside it, was on no line at all: not while painted, not at
      // an open of the work. Such a dab's OWN sub-face is on the line too — the one its centre lies on (within CC_OWN: a dab is a
      // point of the surface), when the field crosses it and the dab does not hold its centre (a dab that does marked it as
      // it was painted: unmarked now, something cleared it — not this case, and a large brush is never asked). "Its own": of
      // ALL the sub-faces none is nearer (the distance to the triangle, ccPtTri — not to its centre) — asked or not, crossed
      // or not: so painting (only the sub-faces near the new dabs are asked) and an open of the work answer the same, and the
      // far side of a thin wall is never the dab's. A centre as near to several (on an edge, on a vertex): all of them when
      // they are one surface (the normals agree — CC_FOLD, as at every step of the line), none across a fold: the wall it
      // was painted on is not known (324).
      // The guard: no seed where the field is stale — a sub-face whose centre lies within r + the seed's longest edge of the
      // dab's centre, that the layer does not mark (S=0) while its field holds that centre inside: cleared with no act in the
      // history (an old work's eraser — the dabs stayed). A seed there draws the rim of the cleared patch (קטע טוב: 0.03 ->
      // 1.90 m² without the guard). Around 683's own dab the field is outside, or the layer marks what it holds
      const own=new Set();
      { const U=[]; for(const f of mixed) if(!(S[f]||byWhole.has(f)||(seeds&&seeds.has(f)))) U.push(f);   // crossed, and not on the line yet
        const H=new Map(); let nd=0;   // the paint dabs' centres, in cells of CC_OWN_CELL -> [stroke, dab, ...]
        if(U.length) for(let k=0;k<en.ops.length;k++){ const op=en.ops[k]; if(op.t!=='balls'||!(op.s>=0)||!(op.r>0)) continue;
          const c=op.c; for(let i=0;i+2<c.length;i+=3){ if((++nd&16383)===0) yield 0.9;
            const key=ccCellKey(Math.floor(c[i]/CC_OWN_CELL),Math.floor(c[i+1]/CC_OWN_CELL),Math.floor(c[i+2]/CC_OWN_CELL));
            let L=H.get(key); if(!L){ L=[]; H.set(key,L); } L.push(k,i); } }
        const best=new Map();   // a dab -> [its distance to the nearest of those it lies on, those as near]
        const near=(L,f,o,bl,bh)=>{ for(let w=0;w<L.length;w+=2){ const k=L[w], i=L[w+1], op=en.ops[k], c=op.c, x=c[i], y=c[i+1], z=c[i+2];
            if(x<bl[0]||x>bh[0]||y<bl[1]||y>bh[1]||z<bl[2]||z>bh[2]) continue;
            const dx=cen[f*3]-x, dy=cen[f*3+1]-y, dz=cen[f*3+2]-z; if(dx*dx+dy*dy+dz*dz<=op.r*op.r) continue;   // the dab holds its centre
            const d=ccPtTri(x,y,z,pos,o); if(d>CC_OWN||d>=op.r) continue;
            const id=k*16777216+i/3, b=best.get(id);
            if(!b||d<b[0]-1e-7) best.set(id,[d,[f]]); else if(d<=b[0]+1e-7&&!b[1].includes(f)) b[1].push(f); } };
        if(H.size) for(const f of U){ if((++yk&255)===0) yield 0.9; const o=f*9, bl=[0,0,0], bh=[0,0,0];
          for(let a=0;a<3;a++){ bl[a]=Math.min(pos[o+a],pos[o+3+a],pos[o+6+a])-CC_OWN; bh[a]=Math.max(pos[o+a],pos[o+3+a],pos[o+6+a])+CC_OWN; }
          const x0=Math.floor(bl[0]/CC_OWN_CELL), x1=Math.floor(bh[0]/CC_OWN_CELL), y0=Math.floor(bl[1]/CC_OWN_CELL), y1=Math.floor(bh[1]/CC_OWN_CELL),
                z0=Math.floor(bl[2]/CC_OWN_CELL), z1=Math.floor(bh[2]/CC_OWN_CELL);
          // a long sub-face: its box holds more cells than the dabs fill — every filled cell then
          if((x1-x0+1)*(y1-y0+1)*(z1-z0+1)>H.size){ for(const L of H.values()) near(L,f,o,bl,bh); continue; }
          for(let x=x0;x<=x1;x++) for(let y=y0;y<=y1;y++) for(let z=z0;z<=z1;z++){ const L=H.get(ccCellKey(x,y,z)); if(L) near(L,f,o,bl,bh); } }
        let reach=-1, longF=null;
        for(const [id,b] of best){ const d=b[0], F=b[1];
          if((++yk&63)===0) yield 0.92;
          if(reach<0){ const rg=ccReachG(); let rr=rg.next(); while(!rr.done){ yield 0.92; rr=rg.next(); } reach=rr.value;
            const lg=ccLongFacesG(); let lr=lg.next(); while(!lr.done){ yield 0.92; lr=lg.next(); } longF=lr.value; }
          const k=Math.floor(id/16777216), op=en.ops[k], i=(id-k*16777216)*3, x=op.c[i], y=op.c[i+1], z=op.c[i+2];
          let ok=true, el=0;
          for(let a=0;a<F.length&&ok;a++){ const na=nrm.get(F[a]), o=F[a]*9;
            for(let c=0;c<3;c++){ const j=(c+1)%3; el=Math.max(el,Math.hypot(pos[o+c*3]-pos[o+j*3],pos[o+c*3+1]-pos[o+j*3+1],pos[o+c*3+2]-pos[o+j*3+2])); }
            for(let c=a+1;c<F.length&&ok;c++){ const nc=nrm.get(F[c]); if(Math.abs(na[0]*nc[0]+na[1]*nc[1]+na[2]*nc[2])<=CC_FOLD) ok=false; } }
          if(!ok) continue;
          // of all the sub-faces: one nearer — the dab is its, not theirs; one as near across a fold — no wall is known
          const other=g=>{ if(F.includes(g)) return true; const o=g*9, dg=ccPtTri(x,y,z,pos,o); if(dg>d+1e-7) return true; if(dg<d-1e-7) return false;
            const ux=pos[o+3]-pos[o],uy=pos[o+4]-pos[o+1],uz=pos[o+5]-pos[o+2],wx=pos[o+6]-pos[o],wy=pos[o+7]-pos[o+1],wz=pos[o+8]-pos[o+2];
            const nx=uy*wz-uz*wy,ny=uz*wx-ux*wz,nz=ux*wy-uy*wx,nl=Math.hypot(nx,ny,nz)||1;
            for(const f of F){ const n1=nrm.get(f); if(Math.abs(n1[0]*nx+n1[1]*ny+n1[2]*nz)/nl<=CC_FOLD) return false; }
            return true; };
          const Rn=d+reach, Rg=op.r+el, RR=Math.max(Rn,Rg);
          // 1184 (ד2): of the cube's cells only those the ball of RR can meet, in the same order — a sub-face is in the cell of
          // its centre, and a centre past RR passes neither test (RM: a margin over the rounding of the cells' bounds)
          const RM=RR*(1+1e-9)+1e-4, RM2=RM*RM, ax1=Math.floor((x+RR)/CELL), ay0=Math.floor((y-RR)/CELL), ay1=Math.floor((y+RR)/CELL), az0=Math.floor((z-RR)/CELL), az1=Math.floor((z+RR)/CELL);
          for(let ix=Math.floor((x-RR)/CELL);ix<=ax1&&ok;ix++){ const ex=Math.max(ix*CELL-x,x-(ix+1)*CELL,0), ry2=RM2-ex*ex; if(ry2<0) continue; const ry=Math.sqrt(ry2);
            for(let iy=Math.max(ay0,Math.floor((y-ry)/CELL)),iy1=Math.min(ay1,Math.floor((y+ry)/CELL));iy<=iy1&&ok;iy++){ const ey=Math.max(iy*CELL-y,y-(iy+1)*CELL,0), rz2=ry2-ey*ey; if(rz2<0) continue; const rz=Math.sqrt(rz2);
            for(let iz=Math.max(az0,Math.floor((z-rz)/CELL)),iz1=Math.min(az1,Math.floor((z+rz)/CELL));iz<=iz1&&ok;iz++){ const A=grid.get(ckey(ix,iy,iz)); if(!A) continue;
              for(const g of A){ if(g>=N) continue; const dx=cen[g*3]-x, dy=cen[g*3+1]-y, dz=cen[g*3+2]-z, q2=dx*dx+dy*dy+dz*dz;
                if(q2<=Rn*Rn&&!other(g)){ ok=false; break; }
                if(q2<=Rg*Rg&&!S[g]){ en.cur=g; if(ccField(en,cen[g*3],cen[g*3+1],cen[g*3+2])<0){ ok=false; break; } } } } } }   // the guard
          if(ok){ const LI=amLongIn(longF,x-d,y-d,z-d,x+d,y+d,z+d);   // 742 (2): only those whose box can meet the dab's (amLongIn)
            for(let n=0,ne=LI?LI.length:longF.length;n<ne;n++){ const lf=longF[LI?LI[n]:n]; if(lf.lo[0]>x+d||lf.hi[0]<x-d||lf.lo[1]>y+d||lf.hi[1]<y-d||lf.lo[2]>z+d||lf.hi[2]<z-d) continue;
            if(!other(lf.f)){ ok=false; break; } } }   // the long ones, by their box: their centres may lie past the reach
          if(ok) for(const f of F) own.add(f); } }
      en.fvo=fv; en.bto=bitten;   // 710א: what the plan read of every crossed sub-face — kept on the pieces (amMarkLocalG)
      for(const f of mixed) if(S[f]||own.has(f)||(seeds&&seeds.has(f))||byWhole.has(f)){band.add(f);q.push(f);}
      while(q.length){ if((++yk&1023)===0) yield 0.95;
        const f=q.pop(), v=fv.get(f), k=[vkey(f,0),vkey(f,1),vkey(f,2)], n1=nrm.get(f);
        for(let i=0;i<3;i++){ const j=(i+1)%3; if(!crossedEdge(f,i)) continue;
          const ek=k[i]<k[j]?k[i]+'|'+k[j]:k[j]+'|'+k[i];
          for(const g of (edges.get(ek)||[])){ if(band.has(g)) continue;
            const n2=nrm.get(g); if(Math.abs(n1[0]*n2[0]+n1[1]*n2[1]+n1[2]*n2[2])<=CC_FOLD) continue;
            band.add(g); q.push(g); } } }
      for(const f of band) if(!removed||!removed[f]) (cuts.get(f)||cuts.set(f,[]).get(f)).push(ei);
    }
    if(removed) for(const f of [...cuts.keys()]) if(removed[f]) cuts.delete(f);
    return {removed:removed, cuts:cuts};
  }
  function ccPlan(entries,cand,seeds){ const g=ccPlanG(entries,cand,seeds); let r=g.next(); while(!r.done) r=g.next(); return r.value; }
  let ccReachFor=null, ccReachV=0.3;
  function* ccReachG(){   // 555: as steps; ccReach runs it to the end at once
    if(ccReachFor===pos) return ccReachV;
    // the 99th percentile of the edges, sampled: the few longer ones are the stroke end's
    const E=[]; for(let f=0;f<N;f+=7){ if((f&65535)<7) yield; const o=f*9;
      for(let c=0;c<3;c++){ const j=(c+1)%3; E.push(Math.hypot(pos[o+c*3]-pos[o+j*3],pos[o+c*3+1]-pos[o+j*3+1],pos[o+c*3+2]-pos[o+j*3+2])); } }
    // 555: the k-th smallest by selection, not a sort of all (300 ms on 670K) — the same value, it is one
    let v=0.3;
    if(E.length){ const A=Float64Array.from(E), k=Math.floor(0.99*(A.length-1)); let lo=0, hi=A.length-1;
      while(lo<hi){ yield; const x=A[(lo+hi)>>1]; let i=lo, j=hi;
        while(i<=j){ while(A[i]<x) i++; while(A[j]>x) j--; if(i<=j){ const t=A[i]; A[i]=A[j]; A[j]=t; i++; j--; } }
        if(k<=j) hi=j; else if(k>=i) lo=i; else break; }
      v=A[k]; }
    ccReachFor=pos; ccReachV=Math.min(1.0,v); return ccReachV;
  }
  function ccReach(){ const g=ccReachG(); let r=g.next(); while(!r.done) r=g.next(); return r.value; }
  let ccLongFor=null, ccLong=null;
  function* ccLongFacesG(){   // 555: as steps; ccLongFaces runs it to the end at once
    if(ccLongFor===pos) return ccLong;
    const R=ccReach(), L=[], R2=R*R*(1-1e-9);
    for(let f=0;f<N;f++){ if((f&16383)===16383) yield; const o=f*9; let e=0;
      // 742 (3): an edge's square first — a face all of whose squares are below R² by a margin a billion times the arithmetic's
      // error has no edge longer than R, and is not long; any other is measured exactly as before (Math.hypot)
      let sh=true;
      for(let c=0;c<3&&sh;c++){ const j=(c+1)%3, dx=pos[o+c*3]-pos[o+j*3], dy=pos[o+c*3+1]-pos[o+j*3+1], dz=pos[o+c*3+2]-pos[o+j*3+2]; if(!(dx*dx+dy*dy+dz*dz<=R2)) sh=false; }
      if(sh) continue;
      for(let c=0;c<3;c++){ const j=(c+1)%3; e=Math.max(e,Math.hypot(pos[o+c*3]-pos[o+j*3],pos[o+c*3+1]-pos[o+j*3+1],pos[o+c*3+2]-pos[o+j*3+2])); }
      if(e>R){ const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
        for(let c=0;c<3;c++) for(let k=0;k<3;k++){ lo[k]=Math.min(lo[k],pos[o+c*3+k]); hi[k]=Math.max(hi[k],pos[o+c*3+k]); }
        L.push({f:f,lo:lo,hi:hi}); } }
    ccLongFor=pos; ccLong=L; return L;
  }
  function ccLongFaces(){ const g=ccLongFacesG(); let r=g.next(); while(!r.done) r=g.next(); return r.value; }
  let amMarkDue=false, amMarkHold=0, amMarkTimer=0, amLive=null, amLiveT=-1, amWatch=null, amLiveTail=null;
  const amSeen=new WeakMap();                // a stroke -> how many of its dabs the line has asked
  // where a sub-face starts: inside when the automatic detection marks it (no manual mark)
  function amStartOf(T,ti){ return f=>{ if(!T.prob||(AM_PROB_ARMED_ONLY&&!T.hasProb)||!roi[f]) return false; return T.prob[f]>effThr(ti,f); }; }                  // the iPad's isType, without the manual mark
  function amEnOf(T){ return {faces:null, S:T.S, ops:T.ops, inv:false, cur:-1, st:amStartOf(T,types.indexOf(T))}; }
  // 550 (Eli, iPad 52/53, a Kennedy hand with many marks: "המשיכה מעט איטית"): the layer's entry for a cut near one place —
  // only the dabs that can reach it. ccPlan indexes every dab of the entry it is given, and amEnOf is new at each call, so
  // every tick indexed the whole layer (239 strokes, ~265K dabs) and the whole live stroke. The field at a point reads only
  // the dabs in the index cells around it (within two cells), so a dab farther than three cells from the place's box changes
  // nothing there. Kept besides — so the cut is the same to the last bit: the stroke of the largest radius (the cells' size),
  // the dab at each of the six sides of the layer's box (ccPlan's box), every face-level act, all in their order; a stroke
  // cut down is a copy with the same radius and side. A layer with a box or a polygon (no index): the whole entry. Each
  // stroke's box and its side dabs are kept, and grow with the stroke.
  // 552 (Eli, iPad 54, a Kennedy hand of 2,000 m²: the screen frozen two minutes after the open; measured: 39 of 42 s the
  // whole layer's cut, 33 of them in ccFieldIx): the field reads every face-level act at every point — 47 of them in a
  // row (a fill kept in parts of 80,000 faces). Acts with no stroke between them — none kept here, so none the field can
  // find — stand in the same place among the strokes, and at a point the last that holds it wins: one act, the later
  // overriding, is the same to the last bit. Kept, as the run's acts and their sizes stay
  var AM_OPBB=new WeakMap(), AM_FRUN=new WeakMap();
  function* amFacesRunG(run){   // 555: as steps; amFacesRun runs it to the end at once
    const c=AM_FRUN.get(run[0]);
    if(c&&c.run.length===run.length&&c.run.every((o,i)=>o===run[i]&&c.sz[i]===o.m.size)) return c.op;
    const m=new Map(); let n=0; for(const o of run) for(const [f,v] of o.m){ m.set(f,v); if((++n&65535)===0) yield; }
    const op={t:'faces', m:m}; AM_FRUN.set(run[0],{run:run.slice(), sz:run.map(o=>o.m.size), op:op}); return op;
  }
  function amFacesRun(run){ const g=amFacesRunG(run); let r=g.next(); while(!r.done) r=g.next(); return r.value; }
  function amEnNear(T,lo,hi){
    const en=amEnOf(T), ops=T.ops; if(ops.length<3) return en;
    let rmax=0, rk=-1; const ev=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity], ek=[-1,-1,-1,-1,-1,-1], ei=[0,0,0,0,0,0];
    for(let k=0;k<ops.length;k++){ const op=ops[k]; if(op.t==='faces'||op.t==='minus') continue; if(op.t!=='balls') return en;
      const c=op.c; if(c.length<3) continue;
      let b=AM_OPBB.get(op);
      if(!b||b.c!==c||b.n>c.length){ b={c:c,n:0,lo:[Infinity,Infinity,Infinity],hi:[-Infinity,-Infinity,-Infinity],li:[0,0,0],hk:[0,0,0]}; AM_OPBB.set(op,b); }
      for(let i=b.n;i+2<c.length;i+=3) for(let a=0;a<3;a++){ const v=c[i+a]; if(v<b.lo[a]){ b.lo[a]=v; b.li[a]=i; } if(v>b.hi[a]){ b.hi[a]=v; b.hk[a]=i; } }
      b.n=c.length-c.length%3;
      if(op.r>rmax){ rmax=op.r; rk=k; }
      for(let a=0;a<3;a++){ const l=b.lo[a]-op.r, h=b.hi[a]+op.r;
        if(l<ev[a]){ ev[a]=l; ek[a]=k; ei[a]=b.li[a]; } if(h>ev[3+a]){ ev[3+a]=h; ek[3+a]=k; ei[3+a]=b.hk[a]; } } }
    const m=3*Math.max(2*rmax,1e-6), zl=[lo[0]-m,lo[1]-m,lo[2]-m], zh=[hi[0]+m,hi[1]+m,hi[2]+m], keep=[]; let cut=false;
    for(let k=0;k<ops.length;k++){ const op=ops[k]; if(op.t==='faces'||op.t==='minus'){ keep.push(op); continue; }   // 651ב: a minus is kept whole, as a face-level act (it acts on its own sub-faces only)
      const c=op.c; if(c.length<3){ cut=true; continue; }
      const b=AM_OPBB.get(op), ex=[]; for(let a=0;a<6;a++) if(ek[a]===k) ex.push(ei[a]);
      if(b.lo[0]>=zl[0]&&b.hi[0]<=zh[0]&&b.lo[1]>=zl[1]&&b.hi[1]<=zh[1]&&b.lo[2]>=zl[2]&&b.hi[2]<=zh[2]){ keep.push(op); continue; }
      const q=[];
      if(b.lo[0]<=zh[0]&&b.hi[0]>=zl[0]&&b.lo[1]<=zh[1]&&b.hi[1]>=zl[1]&&b.lo[2]<=zh[2]&&b.hi[2]>=zl[2])
        for(let i=0;i+2<c.length;i+=3){ const x=c[i],y=c[i+1],z=c[i+2];
          if(x>=zl[0]&&x<=zh[0]&&y>=zl[1]&&y<=zh[1]&&z>=zl[2]&&z<=zh[2]) q.push(x,y,z); }
      for(const i of ex) q.push(c[i],c[i+1],c[i+2]);
      if(!q.length&&k===rk) q.push(c[0],c[1],c[2]);
      cut=true; if(q.length) keep.push(Object.assign({t:'balls', c:q, r:op.r, s:op.s}, op.k?{k:op.k}:{})); }   // 721
    // 552: a run of face-level acts — one
    const out=[];
    for(let i=0;i<keep.length;){ if(keep[i].t!=='faces'){ out.push(keep[i++]); continue; }
      let j=i; while(j<keep.length&&keep[j].t==='faces') j++;
      if(j-i>1){ out.push(amFacesRun(keep.slice(i,j))); cut=true; } else out.push(keep[i]);
      i=j; }
    if(!cut||out.length<2) return en;
    en.ops=out; return en;
  }
  function* amSOfG(T){ const ti=types.indexOf(T); if(!T.S||T.S.length!==N) T.S=new Uint8Array(N);   // 555: as steps
    for(let f=0;f<N;f++){ if((f&4095)===4095) yield; T.S[f]=isType(ti,f)?1:0; } }
  function amSOf(T){ const g=amSOfG(T); while(!g.next().done){} }
  function amHasBalls(T){ return !!(T.ops&&T.ops.some(o=>(o.t==='balls'&&o.c.length)||o.t==='minus')); }   // 651ב: a minus draws a line too
  // 651ב: the minus of layer K (the one that keeps) for the sub-faces fs of another layer — a frozen copy of K's mark there
  // (ccMinus): K's strokes cut down to the dabs within 2r of fs (farther, a dab is only "outside, by r" at every point of
  // them), its face-level acts on fs, and which of fs it starts in — all in K's own order, the dabs as they are (no
  // rounding: the copy is the truth from now on, and a save and an open must give it back to the last bit).
  // Not Ada's: any tool that resolves an overlap makes it (690)
  function amMinus(K,fs,W){
    const F=new Set(fs), enK=amEnOf(K), ops=[];
    // the cells (the screen's grid) that hold a sub-face of fs, and their box
    const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity], cells=new Map();
    for(const f of F){ const o=f*9; for(let c=0;c<9;c+=3) for(let k=0;k<3;k++){ const v=pos[o+c+k]; if(v<lo[k]) lo[k]=v; if(v>hi[k]) hi[k]=v; }
      const key=ckey(Math.floor(cen[f*3]/CELL),Math.floor(cen[f*3+1]/CELL),Math.floor(cen[f*3+2]/CELL)); let a=cells.get(key);
      if(!a){ a={fs:[], lo:[Infinity,Infinity,Infinity], hi:[-Infinity,-Infinity,-Infinity]}; cells.set(key,a); } a.fs.push(f);
      for(let c=0;c<9;c+=3) for(let k=0;k<3;k++){ const v=pos[o+c+k]; if(v<a.lo[k]) a.lo[k]=v; if(v>a.hi[k]) a.hi[k]=v; } }
    const CL=[...cells.values()];
    for(const op of K.ops||[]){
      if(op.t==='faces'){ const m=new Map(); for(const [f,v] of op.m) if(F.has(f)) m.set(f,v); if(m.size) ops.push({t:'faces', m:m}); continue; }
      if(op.t==='minus'&&op.add){ const G=[...op.F].filter(f=>F.has(f)); if(G.length) ops.push(amMinusBox({t:'minus', at:null, add:1, F:new Set(G), W:new Set(G.filter(f=>op.W.has(f))), k:op.k})); continue; }   // 1312: what a polygon laid on the model marked is K's mark
      if(op.t!=='balls') continue;   // a minus of K's own is K's history, not its mark's shape here: K's field in fs is read below
      const c=op.c, R=2*op.r, q=[];
      for(let i=0;i+2<c.length;i+=3){ const x=c[i], y=c[i+1], z=c[i+2];
        if(x<lo[0]-R||x>hi[0]+R||y<lo[1]-R||y>hi[1]+R||z<lo[2]-R||z>hi[2]+R) continue;
        let near=false;
        for(const a of CL){ if(x<a.lo[0]-R||x>a.hi[0]+R||y<a.lo[1]-R||y>a.hi[1]+R||z<a.lo[2]-R||z>a.hi[2]+R) continue;
          for(const f of a.fs) if(ccPtTri(x,y,z,pos,f*9)<=R){ near=true; break; }
          if(near) break; }
        if(near) q.push(x,y,z); }
      if(q.length) ops.push(Object.assign({t:'balls', c:q, r:op.r, s:op.s}, op.k?{k:op.k}:{})); }   // 721
    const st=new Set(); if(enK.st) for(const f of F) if(enK.st(f)) st.add(f);
    return amMinusBox({t:'minus', at:K.id, F:F, W:new Set(W||[]), k:{ops:ops, st:st}});
  }
  // 651ב: a sub-face whose last acts are minuses (none after them reaches it) is cut in two steps, each a line of its own —
  // the layer's mark as it stood before them (inside), then each keeping layer (outside): where the two lines meet the
  // piece has a true corner, and neither line is asked about more than its own two crossings of an edge. Measured on Eli's
  // zzz (keep "שטח צלעות", 12/11) against one field of both (max(f, -keep), a kink where the lines meet): the two steps lose
  // less of what lies outside the overlap (0.0018 against 0.0031 m² on "שטח גג") and leave a little more of it (0.0011
  // against 0.0003 m²) — the side to err on is the mark that stays. With an act after the minus that reaches the sub-face
  // (a stroke that paints again, a face-level act) — the one field, in the acts' order
  function amMinusTail(en,f){ const ops=en.ops; let k0=-1;
    for(let k=0;k<ops.length;k++){ const op=ops[k];
      if(op.er||op.add){ if(k0>=0&&op.F.has(f)) return null; continue; }   // 1296: a flat erasing is cut as any erasing, by the one field — two of them over each other were cut twice along one line
      if(op.t==='minus'){ if(k0<0&&op.F.has(f)) k0=k; continue; }
      if(k0<0) continue;
      if(op.t==='faces'){ if(op.m.has(f)) return null; continue; }
      if(op.t!=='balls') return null;
      const c=op.c, r=op.r, o=f*9; let lo0=Infinity,lo1=Infinity,lo2=Infinity,hi0=-Infinity,hi1=-Infinity,hi2=-Infinity;
      for(let q=0;q<9;q+=3){ const x=pos[o+q], y=pos[o+q+1], z=pos[o+q+2]; if(x<lo0)lo0=x; if(x>hi0)hi0=x; if(y<lo1)lo1=y; if(y>hi1)hi1=y; if(z<lo2)lo2=z; if(z>hi2)hi2=z; }
      for(let i=0;i+2<c.length;i+=3){ const x=c[i], y=c[i+1], z=c[i+2];
        if(x<lo0-r||x>hi0+r||y<lo1-r||y>hi1+r||z<lo2-r||z>hi2+r) continue;
        if(ccPtTri(x,y,z,pos,o)<r) return null; } }
    if(k0<0) return null;
    const out=[];
    if(!(ops[k0].W&&ops[k0].W.has(f))){   // a sub-face the layer marked whole (op.W) is whole before the minus: no first cut
      let C=en._pre; if(!C) C=en._pre=new Map(); let pre=C.get(k0);
      if(!pre){ const po=ops.slice(0,k0); pre={ops:po, _ix:po.length>1?ccIndex(po):null}; C.set(k0,pre); }
      out.push({faces:null, S:en.S, ops:pre.ops, inv:true, cur:f, st:en.st, _ix:pre._ix}); }
    for(let k=k0;k<ops.length;k++){ const op=ops[k]; if(op.t!=='minus'||!op.F.has(f)) continue; const ke=ccMinusEn(op);
      out.push({faces:null, S:null, ops:ke.ops, inv:false, cur:f, st:ke.st, _ix:ke._ix}); }
    return out; }
  // The act that takes layer K's mark off the sub-faces F of layer ti — for whoever resolves an overlap (Ada's proposal at
  // its accept; a person's own tool, 690); the caller puts it among the layer's acts and in the history. With it goes W: a
  // sub-face of F the layer marks whole and its line does not hold may be marked by a hand's mark the field does not know
  // (a work from before the acts were kept: zzz, "שטח רחבה" — 130 of 178) — the field reads it unmarked, and a minus by the
  // field alone would leave it whole (and two cuts by the field would empty it: the first try's 0.037 m² beyond the
  // overlap). In the act, not in an act before it: one act has no order to keep (a step forward in the history puts a
  // step's acts back in reverse)
  function amMinusOf(ti,K,F){ const T=types[ti];
    { const hm=(typeof amCropMask==='function')?amCropMask():null; if(hm) F=F.filter(f=>!hm[f]); }   // 721: the overlap's act passes over what a display crop hides
    return amMinus(K,F,F.filter(f=>!(T.band&&T.band.has(f))&&isType(ti,f))); }
  // the box of a minus's sub-faces, kept on it (ccBBox)
  function amMinusBox(op){ const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
    for(const f of op.F){ const o=f*9; for(let c=0;c<9;c+=3) for(let k=0;k<3;k++){ const v=pos[o+c+k]; if(v<lo[k]) lo[k]=v; if(v>hi[k]) hi[k]=v; } }
    op.bb=[lo,hi]; return op; }
  // the sheet's form of a minus, and back (the sub-faces through the layout's map, as a face-level act's)
  function amMinusOut(op){ return Object.assign({t:'minus', at:op.at, F:[...op.F], W:[...(op.W||[])], k:{st:[...op.k.st],
    ops:op.k.ops.map(o=>o.t==='balls'?Object.assign({t:'balls', r:o.r, s:o.s, c:o.c.slice()}, o.k?{k:o.k}:{})
      :o.t==='poly'?Object.assign({t:'poly', s:o.s, c:o.c.slice()}, o.k?{k:o.k}:{}, {v:o.v.slice(), b:o.b, m:o.m, n:o.n.slice(), p:o.p.slice(), u:o.u.slice()})   // 1312
      :o.t==='minus'?amMinusOut(o):{t:'faces', f:[...o.m.keys()], v:[...o.m.values()]})}}, op.add?{add:1}:{}); }
  // 1312: does a list of acts hold one that adds (a polygon laid on the model) — a reader before 15 would take it for an erasing
  function amAddIn(ops){ return (ops||[]).some(o=>o&&o.t==='minus'&&(!!o.add||amAddIn(o.k&&o.k.ops))); }
  function amMinusIn(MAP,o){
    if(!o||o.t!=='minus'||!Array.isArray(o.F)||!o.k||!Array.isArray(o.k.ops)) return null;
    const F=new Set(), W=new Set(), st=new Set(), ops=[];
    for(const f of o.F) amEach(MAP,f,t=>F.add(t));
    for(const f of (o.W||[])) amEach(MAP,f,t=>W.add(t));
    for(const f of (o.k.st||[])) amEach(MAP,f,t=>st.add(t));
    for(const q of o.k.ops){
      if(q&&q.t==='balls'&&Array.isArray(q.c)&&q.c.length&&q.c.length%3===0&&+q.r>0) ops.push((b=>(typeof amCropKSet==='function')?amCropKSet(b,q.k):b)({t:'balls', r:+q.r, s:(q.s<0)?-1:1, c:q.c.map(Number)}));
      else if(q&&q.t==='faces'&&Array.isArray(q.f)){ const m=new Map(); q.f.forEach((f,i)=>amEach(MAP,f,t=>m.set(t,(q.v&&q.v[i]<0)?-1:1))); if(m.size) ops.push({t:'faces', m:m}); }
      else if(q&&q.t==='minus'){ const w=amMinusIn(MAP,q); if(w) ops.push(w); }
      else if(q&&q.t==='poly'&&q.m==='deep'&&[q.c,q.u,q.v,q.n].every(a=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite))&&Array.isArray(q.p)&&q.p.length>=9&&q.p.length%3===0&&q.p.every(Number.isFinite))   // 1312
        ops.push((b=>(typeof amCropKSet==='function')?amCropKSet(b,q.k):b)({t:'poly', m:'deep', p:q.p.slice(), c:q.c.slice(), u:q.u.slice(), v:q.v.slice(), n:q.n.slice(), b:0, s:1})); }
    if(o.add&&!ops.length) return null;
    if(!F.size) return null;
    return amMinusBox({t:'minus', at:(typeof o.at==='string')?o.at:null, ...(o.add?{add:1}:typeof o.at==='string'?{}:{er:1}), F:F, W:W, k:{ops:ops, st:st}});
  }
  function amTriA(p){ const ax=p[1][0]-p[0][0],ay=p[1][1]-p[0][1],az=p[1][2]-p[0][2],bx=p[2][0]-p[0][0],by=p[2][1]-p[0][1],bz=p[2][2]-p[0][2];
    return 0.5*Math.sqrt((ay*bz-az*by)**2+(az*bx-ax*bz)**2+(ax*by-ay*bx)**2); }
  // the marked part of one sub-face on the line: its triangles, their texture, their barycentrics
  // in the sub-face (what the sheet carries to the report), and the fraction of the sub-face
  function amPiecesOf(f,en){
    const inside={faces:null, S:en.S, ops:en.ops, inv:true, cur:f, st:en.st, _ix:en._ix};
    const two=amMinusTail(en,f), ents=two||[inside];
    const P=[], U=[], BB=[], uw=uv.BYTES_PER_ELEMENT===2; let a=0;   // uw: the picture's places in whole numbers, as they came (uvAt)
    for(const [p,b] of ccCutFace(f,ents.map((_,i)=>i),ents)){ a+=amTriA(p);
      for(let i=0;i<3;i++){ P.push(p[i][0],p[i][1],p[i][2]);
        let u=0,v=0; for(let c=0;c<3;c++){u+=b[i][c]*(uw?Math.fround(uv[(f*3+c)*2]/65535):uv[(f*3+c)*2]); v+=b[i][c]*(uw?Math.fround(uv[(f*3+c)*2+1]/65535):uv[(f*3+c)*2+1]);}
        U.push(u,v); BB.push(b[i][1],b[i][2]); } }
    const full=amTriA([ccCorner(f,0),ccCorner(f,1),ccCorner(f,2)]);
    return {pos:P, uvs:U, bb:BB, fr:full>0?Math.min(1,a/full):0};
  }
  function amStash(T,f){ if(amWatch&&amWatch.T===T&&!amWatch.m.has(f)) amWatch.m.set(f,T.band.has(f)?T.pieces.get(f):null); }
  // the line where these points (dabs) are, in one layer: every sub-face near them asked again,
  // the faces already on the line just beyond as the ones they may be reached from (317)
  // 555: as steps — the same code in the same order, pausing (`yield`, with how far it has come, 0..1) so the whole layer's
  // cut can be spread over frames (amCutStep); amMarkLocal runs it to the end at once, exactly as before
  function* amMarkLocalG(T,pts,rmax,keep,whole){
    let yk=0;
    if(!whole&&typeof amCutLocal!=='undefined') amCutLocal=true;   // 706ב: a cut near a place — a report's sheet asks for the whole cut again (amCutFresh)
    if(!whole&&T._ln!==0) T._ln=2;   // 1171
    if(!T.band){ T.band=new Set(); T.pieces=new Map(); }
    if(!amHasBalls(T)){ const was=T.band; T.band=new Set(); T.pieces=new Map(); for(const f of was) recolorFace(f); return; }
    let rg=ccReachG(), rr=rg.next(); while(!rr.done){ yield 0; rr=rg.next(); }
    const reach=rmax+rr.value, span=Math.ceil(reach/CELL)+1, ring=span+2;
    const region=new Set(), outer=new Set(), cells=new Set(), seen=typeof amCellSeen==='function'?amCellSeen(pts,ring,T.band.size>0):null;
    for(let i=0;i<pts.length;i+=3){
      const ix=Math.floor(pts[i]/CELL), iy=Math.floor(pts[i+1]/CELL), iz=Math.floor(pts[i+2]/CELL);
      const ck=ccCellKey(ix,iy,iz); if(cells.has(ck)) continue; cells.add(ck);
      for(let a=-ring;a<=ring;a++) for(let b0=-ring;b0<=ring;b0+=4){ amRegionSlab(T,ix,iy,iz,a,b0,Math.min(ring,b0+3),span,ring,region,outer,seen); yield 0.15*i/pts.length; } }   // 386: of the ring, only what is on the line (the seeds)
    // 386 (Eli, 30/09: "improve it, safely"): the cells take in a cube around each dab — for a 5 cm
    // brush a 75 cm one. A sub-face whose centre is farther than the reach from every new dab has
    // all of itself farther than the radius (no edge is longer than the reach's edge; the longer
    // ones are taken below by their box), so no new dab can change it: it is not asked, and stays
    // one the line may be reached from, as the ring beyond is.
    // the edge round (24/12): the whole layer asks this of a million sub-faces against every dab of the layer — there the dabs
    // are held in small boxes (amDabTree), and a box all of it within the reach, or all of it beyond, answers for its dabs
    const W=whole&&typeof amDabTree==='function'?amDabTree(pts,reach):null;
    if(W){ const far=[]; for(const f of region){ if((++yk&255)===0) yield 0.15; if(!W.near(cen[f*3],cen[f*3+1],cen[f*3+2])) far.push(f); }
      for(const f of far){ if((++yk&16383)===0) yield 0.16; region.delete(f); if(T.band.has(f)) outer.add(f); } }
    else { const DG=new Map(), rc=reach, R2=reach*reach;
      for(let i=0;i<pts.length;i+=3){ if((++yk&4095)===0) yield 0.15; const k=ckey(Math.floor(pts[i]/rc),Math.floor(pts[i+1]/rc),Math.floor(pts[i+2]/rc));
        let L=DG.get(k); if(!L){ L=[]; DG.set(k,L); } L.push(i); }
      const far=[], FC={k:-2, l:null, m:new Map()};
      for(const f of region){ if((++yk&255)===0) yield 0.15;
        const x=cen[f*3], y=cen[f*3+1], z=cen[f*3+2];
        const ix=Math.floor(x/rc), iy=Math.floor(y/rc), iz=Math.floor(z/rc); let near=false;
        // 742 (1): the dabs of the 27 cells around this sub-face's cell, gathered once for the cell (amFarList) — the same
        // dabs as the 27 lookups found, and the same answer: is one of them within the reach
        const L=amFarList(FC,DG,ix,iy,iz);
        for(let j=0;j<L.length;j++){ const i=L[j], dx=pts[i]-x, dy=pts[i+1]-y, dz=pts[i+2]-z; if(dx*dx+dy*dy+dz*dz<=R2){ near=true; break; } }
        if(!near) far.push(f); }
      for(const f of far){ if((++yk&16383)===0) yield 0.16; region.delete(f); if(T.band.has(f)) outer.add(f); } }
    const pl=[Infinity,Infinity,Infinity], ph=[-Infinity,-Infinity,-Infinity];
    for(let i=0;i<pts.length;i+=3) for(let k=0;k<3;k++){ pl[k]=Math.min(pl[k],pts[i+k]); ph[k]=Math.max(ph[k],pts[i+k]); }
    let lg=ccLongFacesG(), lr=lg.next(); while(!lr.done){ yield 0.17; lr=lg.next(); }
    // 742 (2): the long faces whose box can meet the dabs' box — from their index (amLongIn), in their own order; the same
    // two tests decide. No index answer (a box too large to be worth it): all of them, as before
    const LF=lr.value, LI=amLongIn(LF,pl[0]-rmax,pl[1]-rmax,pl[2]-rmax,ph[0]+rmax,ph[1]+rmax,ph[2]+rmax);
    for(let n=0,ne=LI?LI.length:LF.length;n<ne;n++){ const q=LF[LI?LI[n]:n]; if((++yk&63)===0) yield 0.18;
      if(q.hi[0]<pl[0]-rmax||q.lo[0]>ph[0]+rmax||q.hi[1]<pl[1]-rmax||q.lo[1]>ph[1]+rmax||q.hi[2]<pl[2]-rmax||q.lo[2]>ph[2]+rmax) continue;
      if(W){ if(W.box(q.lo,q.hi,rmax)) region.add(q.f); continue; }
      for(let i=0;i<pts.length;i+=3)
        if(pts[i]>=q.lo[0]-rmax&&pts[i]<=q.hi[0]+rmax&&pts[i+1]>=q.lo[1]-rmax&&pts[i+1]<=q.hi[1]+rmax&&pts[i+2]>=q.lo[2]-rmax&&pts[i+2]<=q.hi[2]+rmax){ region.add(q.f); break; } }
    for(const f of region){ if((++yk&16383)===0) yield 0.2; outer.delete(f); }
    const seeds=new Set(); for(const f of outer) if(T.band.has(f)) seeds.add(f);
    // 710א (Eli, 14/11, Har Sinay in 1.6.7: "המכחול עדיין איטי"; "מאשר הכל לפי ההמלצות"): the seeds of the ring — the sub-faces
    // on the line just outside the region asked about. No new dab can reach one (that is what puts it outside), so its field
    // is what it was when its piece was cut — and it was computed again at every cut: of a stroke's cut on a work with many
    // strokes, 42% of the field calls (measured: 11,000 of 26,500; 580 seeds of 903 sub-faces asked). A stroke's cut takes
    // from the seed's own piece what the plan read of it when the piece was made — its three corner values, whether an edge
    // bit it (fv, bt: kept below) — and each of its edges the line's walk checked (ec: kept below and by the walk itself,
    // ccPlanG). A value that is not there is computed, as before. Not at the whole cut (it has no ring), and not at a
    // face-level act (`keep`: its seeds are the region's own line too, and it was not measured)
    const fix=(keep||whole)?null:new Set(seeds);
    // 550: the strokes that can reach the faces asked — the place is their corners' box
    const cand=[], zl=[Infinity,Infinity,Infinity], zh=[-Infinity,-Infinity,-Infinity];
    for(const f of region){ cand.push(f); if((++yk&16383)===0) yield 0.21; } for(const f of seeds) cand.push(f);
    // 638: the line is reached from the sub-faces marked at the start (S) or from the line outside the region. A face-level
    // act that makes the line's marked pieces whole cuts that chain inside its small region: the thinner pieces beside them
    // fell off the line and were counted empty until the whole layer was cut again (the editor's test, 06/11: an accepted
    // fill of 36 pieces took 40 of their neighbours, -0.0135 m² instead of +0.0245). Those on the line before the act are seeds
    if(keep) for(const f of region) if(T.band.has(f)) seeds.add(f);
    for(const f of cand){ if((++yk&4095)===0) yield 0.22; const o=f*9; for(let c=0;c<9;c+=3) for(let k=0;k<3;k++){ const v=pos[o+c+k]; if(v<zl[k]) zl[k]=v; if(v>zh[k]) zh[k]=v; } }
    { const ops=T.ops; for(let k=0;k<ops.length;){ if(ops[k].t!=='faces'){ k++; continue; } let j=k; while(j<ops.length&&ops[j].t==='faces') j++;
        if(j-k>1){ const fg=amFacesRunG(ops.slice(k,j)); while(!fg.next().done) yield 0.23; } k=j; } }
    const en=amEnNear(T,zl,zh);
    en.pcs=T.pieces; en.eco=new Map(); if(fix) en.fix=fix;   // 710א: the pieces the seeds are read from; what the walk checks of the others
    const pg=ccPlanG([en],cand,seeds); let pr=pg.next(); while(!pr.done){ yield 0.25+0.6*(+pr.value||0); pr=pg.next(); } const plan=pr.value;
    for(const f of region){ if((++yk&4095)===0) yield 0.85; if(T.band.has(f)&&!plan.cuts.has(f)){ amStash(T,f); if(typeof amMkSwap==='function') amMkSwap(T,f); T.band.delete(f); T.pieces.delete(f); recolorFace(f); } }
    const crew=en.crew?yield* amCrewCutG(en,[...plan.cuts.keys()].filter(f=>region.has(f))):null;   // the pieces, by the helpers beside the page
    let nc=0; const NC=plan.cuts.size||1;
    for(const f of plan.cuts.keys()){ if((++nc&7)===0) yield 0.86+0.14*nc/NC; if(!region.has(f)) continue; amStash(T,f); const was=T.band.has(f); T.band.add(f);
      // 710א: the piece keeps what the plan read of its sub-face — for the cut that will find it a seed of its ring
      const pq=crew?crew(f):amPiecesOf(f,en); if(en.fvo){ pq.fv=en.fvo.get(f); pq.bt=en.bto.has(f); }
      { const e0=en.eco.get(f*3), e1=en.eco.get(f*3+1), e2=en.eco.get(f*3+2); if(e0!==undefined||e1!==undefined||e2!==undefined) pq.ec=[e0,e1,e2]; }
      if(typeof amMkSwap==='function') amMkSwap(T,f); T.pieces.set(f,pq); if(!was) recolorFace(f); }
  }
  function amMarkLocal(T,pts,rmax,keep){ amDrain(amMarkLocalG(T,pts,rmax,keep)); }
  // four rows (a, b0..b1) of a new cell's cube: the region's faces, and of the ring only those on the line — the same as the
  // loop it was, in the same order
  // seen (the edge round, 24/12): the cells already taken in — the cubes of neighbouring dabs share most of their cells, and
  // taking one in again adds nothing. A bit a cell, for the cells inside the span and for those beyond it (which give nothing
  // while no sub-face is on the line); null: a box of cells too large for it — every cell is looked up, as before
  function amCellSeen(pts,ring,far){
    const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
    for(let i=0;i<pts.length;i++){ const v=Math.floor(pts[i]/CELL), k=i%3; if(v<lo[k]) lo[k]=v; if(v>hi[k]) hi[k]=v; }
    const n=[0,1,2].map(k=>hi[k]-lo[k]+1+2*ring), V=n[0]*n[1]*n[2]; if(!(V>0&&V<1.6e8)) return null;
    const A=new Uint8Array((V>>3)+1), B=far?new Uint8Array((V>>3)+1):null, x0=lo[0]-ring, y0=lo[1]-ring, z0=lo[2]-ring, ny=n[1], nz=n[2];
    return (x,y,z,inner)=>{ const M=inner?A:B; if(!M) return true; const k=((x-x0)*ny+(y-y0))*nz+(z-z0), m=1<<(k&7); if(M[k>>3]&m) return true; M[k>>3]|=m; return false; };
  }
  function amRegionSlab(T,ix,iy,iz,a,b0,b1,span,ring,region,outer,seen){
    for(let b=b0;b<=b1;b++) for(let c=-ring;c<=ring;c++){
      const inner=Math.abs(a)<=span&&Math.abs(b)<=span&&Math.abs(c)<=span;
      if(seen&&seen(ix+a,iy+b,iz+c,inner)) continue;
      const L=grid.get(ckey(ix+a,iy+b,iz+c)); if(!L) continue;
      for(const f of L){ if(inner) region.add(f); else if(T.band.has(f)) outer.add(f); } }
  }
  // the dabs of a layer in boxes of a quarter of the reach, those in cells of the reach. near(x,y,z): is a dab within the reach
  // of the point; box(lo,hi,r): is a dab in the box widened by r — the same tests as dab by dab, which are asked only where a
  // box of dabs is neither all in nor all out (a hair is left between, for the rounding)
  function amDabTree(pts,R){
    const h=R*1.001/4, R2=R*R, lo2=R2*(1-1e-9), hi2=R2*(1+1e-9), key=(a,b,c)=>((a+65536)*131072+(b+65536))*131072+(c+65536);
    const mk=(M,k)=>{ let g=M.get(k); if(!g){ g={b:[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity], L:[], at:null}; M.set(k,g); } return g; };
    const put=(b,x,y,z)=>{ if(x<b[0]) b[0]=x; if(y<b[1]) b[1]=y; if(z<b[2]) b[2]=z; if(x>b[3]) b[3]=x; if(y>b[4]) b[4]=y; if(z>b[5]) b[5]=z; };
    const leaf=new Map(), big=new Map();
    for(let i=0;i<pts.length;i+=3){ const x=pts[i], y=pts[i+1], z=pts[i+2]; if(!(isFinite(x)&&isFinite(y)&&isFinite(z))) continue;
      const a=Math.floor(x/h), b=Math.floor(y/h), c=Math.floor(z/h), k=key(a,b,c); let g=leaf.get(k);
      if(Math.abs(a)>65000||Math.abs(b)>65000||Math.abs(c)>65000) return null;   // wider than the boxes' numbers: the caller asks every dab, as before
      if(!g){ g=mk(leaf,k); g.at=[a,b,c]; mk(big,key(a>>2,b>>2,c>>2)).L.push(g); }
      g.L.push(i); put(g.b,x,y,z); }
    for(const g of big.values()) for(const q of g.L){ put(g.b,q.b[0],q.b[1],q.b[2]); put(g.b,q.b[3],q.b[4],q.b[5]); }
    const near=new Map(), all=[...big.values()]; let lk=NaN, ll=null;
    const list=(a,b,c)=>{ const k=key(a,b,c); if(k===lk) return ll; let L=near.get(k);
      if(!L){ L=[]; for(let i=-1;i<=1;i++) for(let j=-1;j<=1;j++) for(let m=-1;m<=1;m++){ const g=big.get(key(a+i,b+j,c+m)); if(g) for(const q of g.L) L.push(q); }
        const d=q=>{ let s=0; for(let t=0;t<3;t++){ const v=q.at[t]-(([a,b,c][t])*4+1.5); s+=v*v; } return s; };   // the nearest first
        L=L.map(q=>[d(q),q]).sort((p,q)=>p[0]-q[0]).map(p=>p[1]); near.set(k,L); }
      lk=k; ll=L; return L; };
    // a box of dabs against a box: 1 all in, -1 all out, 0 some
    const inb=(b,l,u,r)=>b[3]<l[0]-r||b[0]>u[0]+r||b[4]<l[1]-r||b[1]>u[1]+r||b[5]<l[2]-r||b[2]>u[2]+r?-1:b[0]>=l[0]-r&&b[3]<=u[0]+r&&b[1]>=l[1]-r&&b[4]<=u[1]+r&&b[2]>=l[2]-r&&b[5]<=u[2]+r?1:0;
    // for a small cell of points at once: true — a box of dabs lies all within the reach of all of it; else the boxes that may
    // reach some of it (none: false). A hair of width more, for the rounding
    const cell=new Map(); let ck=NaN, cv=null; const e=1e-6;
    const of=(a,b,c)=>{ const k=key(a,b,c); if(k===ck) return cv; let v=cell.get(k);
      if(v===undefined){ v=[]; const lx=a*h-e, ly=b*h-e, lz=c*h-e, ux=(a+1)*h+e, uy=(b+1)*h+e, uz=(c+1)*h+e;
        for(const g of list(a>>2,b>>2,c>>2)){ const q=g.b, nx=Math.max(0,q[0]-ux,lx-q[3]), ny=Math.max(0,q[1]-uy,ly-q[4]), nz=Math.max(0,q[2]-uz,lz-q[5]); if(nx*nx+ny*ny+nz*nz>hi2) continue;
          const fx=Math.max(q[3]-lx,ux-q[0]), fy=Math.max(q[4]-ly,uy-q[1]), fz=Math.max(q[5]-lz,uz-q[2]); if(fx*fx+fy*fy+fz*fz<=lo2){ v=true; break; } v.push(g); }
        cell.set(k,v); }
      ck=k; cv=v; return v; };
    return {near:(x,y,z)=>{ const L=of(Math.floor(x/h),Math.floor(y/h),Math.floor(z/h)); if(L===true) return true;
        for(let n=0;n<L.length;n++){ const b=L[n].b, ax=b[0]-x, bx=x-b[3], ay=b[1]-y, by=y-b[4], az=b[2]-z, bz=z-b[5];
          const nx=ax>0?ax:bx>0?bx:0, ny=ay>0?ay:by>0?by:0, nz=az>0?az:bz>0?bz:0; if(nx*nx+ny*ny+nz*nz>hi2) continue;
          const fx=Math.max(-ax,-bx,ax,bx), fy=Math.max(-ay,-by,ay,by), fz=Math.max(-az,-bz,az,bz); if(fx*fx+fy*fy+fz*fz<=lo2) return true;
          for(const i of L[n].L){ const dx=pts[i]-x, dy=pts[i+1]-y, dz=pts[i+2]-z; if(dx*dx+dy*dy+dz*dz<=R2) return true; } }
        return false; },
      box:(l,u,r)=>{ for(const g of all){ const s=inb(g.b,l,u,r); if(s<0) continue; if(s>0) return true;
          for(const q of g.L){ const t=inb(q.b,l,u,r); if(t<0) continue; if(t>0) return true;
            for(const i of q.L) if(pts[i]>=l[0]-r&&pts[i]<=u[0]+r&&pts[i+1]>=l[1]-r&&pts[i+1]<=u[1]+r&&pts[i+2]>=l[2]-r&&pts[i+2]<=u[2]+r) return true; } }
        return false; }};
  }
  // 742 (1) (730 (3), the brush on large works: the 27 lookups of every sub-face were the call's largest cost): the dabs of
  // the 27 cells around the cell (ix, iy, iz), in the order the lookups found them, kept for the call (FC) — the sub-faces of
  // a cell share them. The key is the cell's own numbers, exact (ckey is a hash: two cells may share it, and a list kept
  // under it would serve the wrong cell); a cell beyond the exact keys gets its list gathered and not kept. FC null: none kept
  function amFarList(FC,DG,ix,iy,iz){
    const key=(ix>-512&&ix<512&&iy>-512&&iy<512&&iz>-512&&iz<512)?(((ix+512)<<20)|((iy+512)<<10)|(iz+512))
             :((ix>-65536&&ix<65536&&iy>-65536&&iy<65536&&iz>-65536&&iz<65536)?((ix+65536)*131072+(iy+65536))*131072+(iz+65536):-1);
    if(FC&&key>=0){ if(key===FC.k) return FC.l; const K=FC.m.get(key); if(K){ FC.k=key; FC.l=K; return K; } }
    const out=[];
    for(let a=-1;a<=1;a++) for(let b=-1;b<=1;b++) for(let c=-1;c<=1;c++){
      const L=DG.get(ckey(ix+a,iy+b,iz+c)); if(!L) continue;
      for(let j=0;j<L.length;j++) out.push(L[j]); }
    if(FC&&key>=0){ FC.m.set(key,out); FC.k=key; FC.l=out; }
    return out;
  }
  // 742 (2): the long faces (ccLongFacesG) by place — every one in the cells of 15 cm its box covers; a box over more than
  // 64 cells, or not finite, in a list of its own that every question gets. Built once for the list (kept on it).
  // amLongIn: the numbers in L of the faces whose box may meet [lo, hi] — every one that does, perhaps a few that do not
  // (the caller's own test decides), ascending (the order they are in L). null: a box with more cells than the index —
  // the caller looks at all of them, as before; and a box that is not a box (NaN, lo above hi) the same
  // 1184 (Eli, 21/12: "כן, לבנות"): a model of large triangles (edges of 1.8 m) put nearly all its long faces in that list,
  // and every question got all of them, copied and sorted (683's own sub-face: 2.7 s of 9.6 in a stroke). Two coarser
  // levels now hold them — cells of 60 cm, then of 2.4 m, each a face over at most 64 of its cells — and the list keeps
  // only what fits neither. A level is asked by its cells when the box has fewer than it holds, or else it gives all it
  // holds; null only when no level is asked by its cells (with no long face over 64 cells: as before). The same answer:
  // every face whose box meets the box is still given, and the caller's own test decides
  var AM_LONG_UP=[0.6, 2.4];
  function amLongIx(L){
    if(L.__amIx) return L.__amIx;
    const CS=0.15, m=new Map(), big=[], up=AM_LONG_UP.map(c=>({CS:c, m:new Map()}));
    for(let n=0;n<L.length;n++){ const q=L[n];
      const x0=Math.floor(q.lo[0]/CS), x1=Math.floor(q.hi[0]/CS), y0=Math.floor(q.lo[1]/CS), y1=Math.floor(q.hi[1]/CS),
            z0=Math.floor(q.lo[2]/CS), z1=Math.floor(q.hi[2]/CS), nc=(x1-x0+1)*(y1-y0+1)*(z1-z0+1);
      if(!(nc>=1&&nc<=64)){ if(!amLongUp(up,q,n)) big.push(n); continue; }
      for(let x=x0;x<=x1;x++) for(let y=y0;y<=y1;y++) for(let z=z0;z<=z1;z++){ const k=ckey(x,y,z); let A=m.get(k); if(!A){ A=[]; m.set(k,A); } A.push(n); } }
    const ix={CS:CS, m:m, up:up, big:big, seen:new Int32Array(L.length), st:0};
    Object.defineProperty(L,'__amIx',{value:ix, enumerable:false, configurable:true});
    return ix;
  }
  // 1184: a face too large for the cells of 15 cm, into the first coarser level where its box covers at most 64 cells
  function amLongUp(up,q,n){
    for(const U of up){ const C=U.CS;
      const x0=Math.floor(q.lo[0]/C), x1=Math.floor(q.hi[0]/C), y0=Math.floor(q.lo[1]/C), y1=Math.floor(q.hi[1]/C),
            z0=Math.floor(q.lo[2]/C), z1=Math.floor(q.hi[2]/C), nc=(x1-x0+1)*(y1-y0+1)*(z1-z0+1);
      if(!(nc>=1&&nc<=64)) continue;
      for(let x=x0;x<=x1;x++) for(let y=y0;y<=y1;y++) for(let z=z0;z<=z1;z++){ const k=ckey(x,y,z); let A=U.m.get(k); if(!A){ A=[]; U.m.set(k,A); } A.push(n); }
      return true; }
    return false;
  }
  function amLongIn(L,lx,ly,lz,hx,hy,hz){
    if(!L.length) return null;
    if(!(lx<=hx&&ly<=hy&&lz<=hz)) return null;
    const ix=amLongIx(L), CS=ix.CS;
    const x0=Math.floor(lx/CS), x1=Math.floor(hx/CS), y0=Math.floor(ly/CS), y1=Math.floor(hy/CS), z0=Math.floor(lz/CS), z1=Math.floor(hz/CS);
    const nc=(x1-x0+1)*(y1-y0+1)*(z1-z0+1);
    if(!(nc>=1)) return null;
    // 1184: each coarser level that holds faces — by its cells, or all of it
    const UQ=[]; let byCells=nc<=ix.m.size;
    for(const U of ix.up){ if(!U.m.size) continue; const C=U.CS;
      const u=[Math.floor(lx/C), Math.floor(hx/C), Math.floor(ly/C), Math.floor(hy/C), Math.floor(lz/C), Math.floor(hz/C)];
      const un=(u[1]-u[0]+1)*(u[3]-u[2]+1)*(u[5]-u[4]+1), uc=un>=1&&un<=U.m.size; if(uc) byCells=true; UQ.push([U, uc, u]); }
    if(!byCells) return null;
    const st=++ix.st, S=ix.seen, out=ix.big.slice();
    for(const n of ix.big) S[n]=st;
    if(nc<=ix.m.size){
    for(let x=x0;x<=x1;x++) for(let y=y0;y<=y1;y++) for(let z=z0;z<=z1;z++){ const A=ix.m.get(ckey(x,y,z)); if(!A) continue;
      for(let j=0;j<A.length;j++){ const n=A[j]; if(S[n]!==st){ S[n]=st; out.push(n); } } } }
    else for(const A of ix.m.values()) for(let j=0;j<A.length;j++){ const n=A[j]; if(S[n]!==st){ S[n]=st; out.push(n); } }
    for(const [U, uc, u] of UQ){
      if(uc){ for(let x=u[0];x<=u[1];x++) for(let y=u[2];y<=u[3];y++) for(let z=u[4];z<=u[5];z++){ const A=U.m.get(ckey(x,y,z)); if(!A) continue;
        for(let j=0;j<A.length;j++){ const n=A[j]; if(S[n]!==st){ S[n]=st; out.push(n); } } } }
      else for(const A of U.m.values()) for(let j=0;j<A.length;j++){ const n=A[j]; if(S[n]!==st){ S[n]=st; out.push(n); } } }
    out.sort((a,b)=>a-b);
    return out;
  }
  function amOpPts(op){ if(op.t==='balls') return op.c;
    const p=[]; for(const f of (op.t==='minus'?op.F:op.m.keys())) p.push(cen[f*3],cen[f*3+1],cen[f*3+2]); return p; }
  // 1181 (Eli, 17/12: "כן, לבנות"): Ctrl+Z or Ctrl+Y pressed while the line is being cut (an opening, a threshold, a training). It
  // did nothing and said nothing. A step back stands on a whole line, so it waits for the cut's end (amCutWhenDone; a cut asked
  // again takes it along) and the panel says so. One press waits: a second press of the same, or a held key, is the same one;
  // the other direction takes it back. It runs only if the step on the top is still the one that was there at the press
  var amHistW=null, amHistByWait=false;   // fix-cutbrush: the waited step runs as the history's own (amLaterHist passes it by)
  function amHistWaits(){ return !!(amHistW&&amCutJob&&amCutJob.wait.indexOf(amHistW.fn)>=0); }
  function amHistWait(fwd){
    if(typeof amAdaOwnUndo!=='undefined'&&amAdaOwnUndo) return;   // Ada's own step back is answered at once: busy
    if(amHistWaits()){ if(amHistW.fwd===fwd) return;
      amCutJob.wait.splice(amCutJob.wait.indexOf(amHistW.fn),1); amHistW=null; amCutUI(true,amCutJob.f); return; }
    const S=fwd?redoStack:undoStack, W={fwd:fwd, e:S[S.length-1]};
    W.fn=()=>{ if(amHistW===W) amHistW=null; const Q=fwd?redoStack:undoStack; if(Q[Q.length-1]===W.e){ amHistByWait=true; try{ if(fwd) redo(); else undo(); } finally{ amHistByWait=false; } } };
    amHistW=W; amCutJob.wait.push(W.fn); amCutUI(true,amCutJob.f); }
  // 638: a face-level act (an accepted proposal, a grow, an erase) moves no line — it turns whole sub-faces on or off; a
  // sub-face its cut finds on the line before it, still crossed, stays on it (amMarkLocalG `keep`)
  function amMarkAt(T,op){ const p=amOpPts(op); if(p.length) amMarkLocal(T,p,op.t==='balls'?op.r:0,op.t!=='balls'); }   // 651ב: a minus as a face-level act — the line near it stays
  // the whole layer: after a threshold, a learning, a load — every stroke's dabs at once
  function* amMarkFullG(T){   // 555: as steps (amMarkLocalG); amMarkFull runs it to the end at once
    const was=T.band; T.band=new Set(); T.pieces=new Map(); if(was) for(const f of was) recolorFace(f);   // painted once the line is gone: a sub-face on it is never painted as marked, and one that stays off the new line kept no colour
    T._ln=0; T._lnSt=null;   // 1171: what the line is — 0: not a whole one yet, 1: cut whole, 2: near its strokes since. _lnSt: what a whole one was cut from (amMarkAllG)
    if(!amHasBalls(T)){ T._ln=1; return; }
    const pts=[]; let rmax=0;
    for(const op of T.ops){
      if(op.t==='minus'){ for(const f of op.F) pts.push(cen[f*3],cen[f*3+1],cen[f*3+2]); continue; }   // 651ב: its sub-faces are asked
      if(op.t!=='balls') continue; for(let i=0;i+2<op.c.length;i+=3) pts.push(op.c[i],op.c[i+1],op.c[i+2]);
      if(op.c.length) rmax=Math.max(rmax,op.r); amSeen.set(op,op.c.length); }
    yield* amMarkLocalG(T,pts,rmax,undefined,true); T._ln=1;
  }
  function amMarkFull(T){ amDrain(amMarkFullG(T)); }
  function* amMarkAllG(order,due){   // 555: every layer as steps, in this order; yields how far the whole has come (0..1)
    // due: only the layers whose line is not what a whole cut of them would make now. One that was cut whole (T._ln 1) of the
    // very same marks and acts (T._lnSt, amLineStamp) is left: a layer's cut reads itself and the model, never another layer
    const stamp=T=>typeof amLineStamp==='function'&&amHasBalls(T)?amLineStamp(T):null;
    let near=false;              // 1171: a layer's kept line was cut near its strokes only, not whole
    for(let i=0;i<order.length;i++){ const T=order[i]; if(!T.ops) T.ops=[];
      let st=due&&T._ln===1?stamp(T):null; const left=!!st&&T._lnSt===st;
      if(amCutJob&&amCutJob.gen) amCutJob.T=left?null:T;   // a stop puts the layer it was in back whole — not one that is left as it is
      const sg=amSOfG(T); while(!sg.next().done) yield i/order.length;
      if(typeof amLineFrom==='function'&&amLineFrom(T)){ if(T._ln===2) near=true; continue; }   // 1069 (5): the measure screen at its open — the line kept, when it is of the same marks and acts
      if(left) continue;
      if(!st) st=stamp(T);       // taken before the cut: what it is cut from
      const g=amMarkFullG(T); let r=g.next(); while(!r.done){ yield (i+(+r.value||0))/order.length; r=g.next(); }
      T._lnSt=st; }
    colAttr.needsUpdate=true; flatAttr.needsUpdate=true; desAttr.needsUpdate=true;
    yield 1; amMarkDraw(); yield 1;
    if(amCutJob&&amCutJob.gen) amCutJob=null;   // the area is counted below, and no longer "…"
    amCutLocal=near;   // 706ב: every layer is as a reopen would cut it — but the kept ones that were cut near their strokes (1171): a report cuts whole
    if(typeof amLineSend==='function') amLineSend();   // 1069 (5): and that line to the computer, for the next open
    updateArea(); invalidate();
  }
  function amMarkAll(){
    amMarkTimer=0; const w=amCutCancel(true).concat(amCutOrph.splice(0)); amCutUI(false);
    if(typeof amLineWhole==='function') amLineWhole();   // 1171
    for(const T of types) T._ln=0;   // asked of all: none passes for whole until it is cut
    amDrain(amMarkAllG(types.slice()));
    for(const fn of w){ try{ fn(); }catch(e){ console.error(e); } }   // what waited for a job, now the cut is whole
  }
  // 555 (Eli, a Kennedy hand of 2,000 m²: the screen frozen 20–40 s after the open, a sheet's load, a threshold; "מאשר
  // לבנות לפי ההמלצה"): the whole layer's cut as a job over frames — a time budget a frame, the open layer first, the
  // model and the sub-faces whole on the screen at once and the line coming in as each layer is cut. While it runs the
  // view is free; the brush, the edits, undo, the report and saving wait for its end (amCutWhenDone), and the areas read
  // "…". A new request (a second threshold, another sheet) stops it and starts again; a stop puts the layer it was in
  // back whole — no layer is ever left half cut
  // The steps follow one another as tasks (a MessageChannel), each within its budget — the browser draws and takes input
  // between them. One a frame (requestAnimationFrame) took the line 45 s against 20 at once on Kennedy (8 ms of 16.7)
  var amCutJob=null, AM_CUT_BUDGET=24, amCutPmHome=null, amCutMC=null, amCutSeq=0, amCutSched=null;
  // amCutTurn: the steps running now are the job's own (amCutStep), and may wait for the helpers beside the page (amCrew). A cut run
  // to its end at once (amDrain) never may: no message reaches a page that is inside a loop, and the wait would not end
  var amCutTurn=false;
  function amDrain(g){ const was=amCutTurn; amCutTurn=false; try{ let r=g.next(); while(!r.done) r=g.next(); return r.value; } finally{ amCutTurn=was; } }
  // 741 (ניסויים 730 (2): "הפק דוח" said "waiting" and then nothing for a quarter of an hour): a stop that is not the end of the
  // work — another sheet comes in, a learning recolours — keeps what waited for the cut (amCutPark); the next cut takes it
  // (amCutStart, amMarkAll), and amCutResume starts one when nothing else does. A cut whose step fails ends: the layer it was
  // in back whole, and each one waiting is called with the error (a sheet request answers 'sheet-error'), not left waiting
  var amCutOrph=[];
  function amCutPark(w){ for(const fn of w||[]) amCutOrph.push(fn); }
  function amCutResume(){ if(amCutOrph.length&&!amCutJob&&!amMarkTimer) amCutStart(); }
  function amCutPost(J){
    if(amCutSched){ amCutSched(()=>{ if(amCutJob===J) amCutStep(); }); return; }   // the QA layer's own clock
    if(!amCutMC){ amCutMC=new MessageChannel(); amCutMC.port1.onmessage=e=>{ if(amCutJob&&e.data===amCutJob.id) amCutStep(); }; }
    amCutMC.port2.postMessage(J.id);
  }
  function amCutStart(due){   // due: only the layers that need it (amCutFresh); without it, all of them
    amMarkTimer=0; const w=amCutCancel(true).concat(amCutOrph.splice(0));   // a new request: the one running stops, and what waited, waits for this one
    if(!due) for(const T of types) T._ln=0;   // a stop in the middle leaves those it did not reach still asked for
    const order=types.slice(), a=types[activeT]; if(a){ order.splice(order.indexOf(a),1); order.unshift(a); }   // the open layer first
    amCutJob={gen:null, T:null, f:0, wait:w, id:++amCutSeq, t:performance.now()};
    window.__amCutCancel=amCutCancel;   // the iPad: a new work, opened in the same page, stops the old one's job
    amCutJob.gen=amMarkAllG(order,due===true);
    amCutUI(true,0); updateArea();
    amCutPost(amCutJob);
  }
  function amCutStep(){
    const J=amCutJob; if(!J) return;
    const t0=performance.now(); let r;
    // 555: the budget follows what the page does between two steps (its frame: x4 makes it four times as long) — six times
    // that, within 24..80 ms: the cut keeps most of the time, and a frame waits no more than about 100 ms
    if(J.end){ const g=t0-J.end; J.ov=J.ov===undefined?g:0.7*J.ov+0.3*g; }
    const B=Math.max(AM_CUT_BUDGET,Math.min(80,6*(J.ov||0)));
    let n=0;   // the clock read every 4 steps — a read each time was a tenth of the job at x4; every 16 let heavy ones run on
    const held=()=>typeof amCutHold!=='undefined'&&amCutHold;   // the helpers beside the page are at it (amCrew): the job goes on when they call
    try{ amCutTurn=true; try{ do{ r=J.gen.next(); if(!r.done) J.f=+r.value||J.f; } while(!r.done&&!held()&&((++n&3)!==0||performance.now()-t0<B)); } finally{ amCutTurn=false; } }
    catch(err){ console.error(err);   // 741: the cut failed — it ends, and those waiting hear why
      const w=(amCutJob===J)?amCutCancel(true):J.wait; amCutUI(false); amMarkDraw(); updateArea(); invalidate();
      for(const fn of w){ try{ fn(err); }catch(e){ console.error(e); } } return; }
    if(r.done){ amCutJob=null; if(typeof amCrewEnd==='function') amCrewEnd(); amCutUI(false,1); for(const fn of J.wait){ try{ fn(); }catch(e){ console.error(e); } } return; }
    amCutUI(true,J.f); J.end=performance.now();
    if(t0-J.t>2000){ J.t=t0; amMarkDraw(); invalidate(); }   // the line as it comes in, every two seconds
    if(held()){ J.end=0; const h=amCutHold; h.then(()=>{ if(amCutJob===J) amCutPost(J); }); return; }
    amCutPost(J);
  }
  // a stop: the layer it was in back whole; returns what waited (kept for the next job), or drops it (`keep` false: the
  // work closes, or a sheet replaces it)
  function amCutCancel(keep){
    const J=amCutJob; if(!J) return [];
    amCutJob=null; try{ J.gen.return(); }catch(_){}   // a step still posted finds another job id, and does nothing
    if(typeof amCrewEnd==='function') amCrewEnd();
    const T=J.T; if(T&&T.band){ const B=T.band; T.band=new Set(); T.pieces=new Map(); T._ln=0; for(const f of B) recolorFace(f); }   // back whole
    amCutLocal=true;   // 706ב: a layer is back whole — not the whole cut
    if(!keep){ amCutUI(false); amMarkDraw(); updateArea(); invalidate(); return []; }
    return J.wait;
  }
  function amCutWhenDone(fn){ if(amCutJob) amCutJob.wait.push(fn); else fn(); }
  // 706ב (Eli, 14/11: "מאשר 706 לפי ההמלצות"; Har Sinay: the report of one session said 13.771, the work reopened said 13.76):
  // the cut a reopen builds. A stroke, an accepted proposal, a step back cut near their own place only (amMarkLocalG), and what
  // they leave on the line is not always what the whole layer's cut finds there (638, 682 — measured: 15 remains at the model's
  // rim the session held and the whole cut does not reach, two the other way). A sheet that goes out to a report is taken
  // after the whole cut: if any cut near a place ran since the last whole one (amCutLocal), the whole cut again, as a job
  // (555), and fn after it; nothing ran — fn at once, as amCutWhenDone. Of the layers that need it alone: a stroke in one
  // layer of a large work had all of them cut again before its report (26-38 s)
  var amCutLocal=true;   // no whole cut yet
  function amCutFresh(fn){
    // 1171: a kept line that was cut near its strokes is for the screen, not for a report: it is not taken here, and a cut already
    // running (the opening's) that took one is followed by a whole one
    if(typeof amLineWhole==='function') amLineWhole();
    if(amMarkTimer){ clearTimeout(amMarkTimer); amCutStart(); }   // a whole cut was asked (amMarkSoon: a threshold, a sheet) and has not begun: now, and of all the layers
    else if(amCutJob){ amCutWhenDone(er=>{ if(!er&&amCutLocal) amCutFresh(fn); else fn(er); }); return; }
    else if(amCutLocal) amCutStart(true);
    amCutWhenDone(fn);
  }
  function amCutBusy(){ return !!amCutJob; }
  // the corner panel: the planimeter (468's drawing, small) and "מכין את הסימונים… N%"; it takes no clicks
  function amCutUI(on,frac){
    let P=document.getElementById('amCutPanel');
    if(!on){ if(!P||P.style.display==='none') return;
      // let the drawing go at once (a loading veil may want it next: a finish still running would never hand it back)
      if(P.dataset.pm==='1'&&typeof window.__pmStop==='function') window.__pmStop();
      P.dataset.pm=''; P.style.display='none';
      if(amCutPmHome){ const h=document.getElementById('pmHost'); if(h) amCutPmHome.p.insertBefore(h,amCutPmHome.n); amCutPmHome=null; }
      return; }
    if(!P){ P=document.createElement('div'); P.id='amCutPanel'; P.setAttribute('dir','rtl');
      P.style.cssText='position:fixed;left:12px;bottom:12px;z-index:50;pointer-events:none;display:none;flex-direction:column;align-items:center;gap:2px;'
        +'padding:6px 12px 9px;border-radius:12px;background:rgba(20,18,16,.86);border:1px solid rgba(216,205,184,.22);color:#d8cdb8;'
        +'font:500 13px system-ui,sans-serif;--amber:#b8934a;--bg:#141210;--dim:#9a917f;--sans:system-ui,sans-serif';
      P.innerHTML='<style>#amCutPanel #pmCount{display:none}</style>'
        +'<div style="width:108px;height:98px;overflow:hidden;position:relative"><div id="amCutPmIn" style="position:absolute;left:0;top:0;'
        +'width:286px;transform:scale(.378);transform-origin:0 0;display:flex;flex-direction:column;align-items:center"><div id="amCutPmOwn"></div></div></div>'
        +'<div id="amCutTxt"></div><div id="amCutHist" style="display:none"></div>';
      document.body.appendChild(P); }
    P.style.display='flex';
    if(P.dataset.pm!=='1'){   // the drawing: this screen's own (the measurement screen has none), or the iPad's, once its veil is down
      const into=document.getElementById('amCutPmIn'), h=document.getElementById('pmHost');
      const veil=h&&h.parentNode&&h.parentNode.closest?h.parentNode.closest('#amLoad,#loading,#load'):null;
      const free=!veil||getComputedStyle(veil).display==='none';
      // 558: a host of its own inside the scaled box — the mount makes its host display:contents, and the box must keep its scale
      if(typeof window.__pmStart!=='function'){ if(typeof amPlanimeterMount==='function'&&!h) amPlanimeterMount(document.getElementById('amCutPmOwn')); }
      else if(h&&free&&!into.contains(h)){ amCutPmHome={p:h.parentNode,n:h.nextSibling}; into.appendChild(h); }
      if(typeof window.__pmStart==='function'&&into.querySelector('#planim')){ window.__pmStart('מכין את הסימונים',{progress:true,fps:12}); P.dataset.pm='1'; } }
    if(typeof window.__pmProgress==='function') window.__pmProgress(frac,Math.min(1,frac+0.05));
    const t=document.getElementById('amCutTxt'); if(t) t.textContent='מכין את הסימונים… '+Math.round(100*Math.max(0,Math.min(1,frac)))+'%';
    const h=document.getElementById('amCutHist'), w=typeof amHistWaits==='function'&&amHistWaits();   // 1181
    if(h){ h.style.display=w?'block':'none'; if(w) h.textContent=amHistW.fwd?'החזרה ממתינה':'הביטול ממתין'; }
  }
  function amMarkSoon(){ if(amMarkTimer) clearTimeout(amMarkTimer); amMarkTimer=setTimeout(amCutStart,120);   // 555: as a job over frames
    updateArea(); }   // 706: the areas read "…" from now — not the sub-faces whole (Har Sinay: 13.78 for a moment, then 13.76)
  // while the hand paints: the dabs added since the last frame (317)
  // 549: with a budget (ms) — the tick's — the new dabs are cut a few at a time (each chunk against the whole line, so the
  // pieces come out as one call would cut them), and the cut stops once the budget is spent; what is left waits for the next
  // frame (amSeen moves only as far as was cut). Returns whether all was cut. Without a budget: everything, as before.
  // 550: a call's cost is mostly fixed (the region, the plan), not its dabs — measured, one call on a frame's 12 dabs costs
  // about one on 4 — so a tick's new dabs are cut in one call, as 548 did; the budget is only the net for a tick far behind
  var AM_TICK_BUDGET=8, AM_TICK_CHUNK=64;
  function amMarkNear(T,budget){
    if(!budget){
      const pts=[]; let rmax=0;
      for(const op of T.ops){ if(op.t!=='balls') continue; const k0=amSeen.get(op)||0;
        for(let i=k0;i+2<op.c.length;i+=3) pts.push(op.c[i],op.c[i+1],op.c[i+2]);
        if(op.c.length>k0) rmax=Math.max(rmax,op.r); amSeen.set(op,op.c.length); }
      if(pts.length) amMarkLocal(T,pts,rmax);
      return true;
    }
    const t0=performance.now();
    for(const op of T.ops){ if(op.t!=='balls') continue; let k0=amSeen.get(op)||0;
      while(k0+2<op.c.length){
        const k1=Math.min(op.c.length,k0+3*AM_TICK_CHUNK);
        amMarkLocal(T,op.c.slice(k0,k1),op.r); k0=k1; amSeen.set(op,k0);
        if(k0+2<op.c.length&&performance.now()-t0>budget) return false; } }
    return true;
  }
  // 548: the sub-faces a stroke of the line marked since the last tick — coloured only after the line has taken them.
  // 549: each with the length of the line when it was marked (pairs: f, n); with a limit — how far the line has been cut —
  // only those whose dab is cut are coloured, the rest wait (a budgeted tick that stopped short must not colour them whole)
  var amPendQ=[];
  function amPendFlush(lim){ if(typeof amPendQ==='undefined'||!amPendQ.length) return;
    const q=amPendQ; amPendQ=[];
    for(let i=0;i+1<q.length;i+=2){ if(lim===undefined||q[i+1]<=lim) recolorFace(q[i]); else amPendQ.push(q[i],q[i+1]); } }
  function amMarkTick(){
    const more=typeof amFillRun==='function'&&!!amFillQ&&amFillQ.length>0&&!amFillRun(AM_FILL_MS);   // 1167: the walk between the samples goes on
    const t0=performance.now(); if(t0<amMarkHold) return;
    amMarkDue=more;
    if(amLive&&types[amLiveT]){
      // 549: within the budget — what was not cut is cut at the next frame, and the frame is not lost
      if(!amMarkNear(types[amLiveT],(typeof AM_TICK_BUDGET!=='undefined')?AM_TICK_BUDGET:0)) amMarkDue=true;
      if(typeof amPendFlush==='function') amPendFlush((typeof amSeen!=='undefined'&&amSeen.get(amLive))||0);
      amMarkDraw(); }   // 494: by their ranges (amColFlush); 548: the queue after the line
    else if(typeof amPendFlush==='function') amPendFlush();
    const dt=performance.now()-t0; amMarkHold=dt>25?performance.now()+16:0;
  }
  // the marked parts, drawn over the sub-faces they cut with the layer's colour, opacity and
  // design, in the model's own texture; one layer kept and rewritten in place (322)
  let amMarkMat=null;
  // the line's pieces on the card (the edge round, 24/12): each layer its own buffers, and only what a cut changed goes up. All
  // the pieces of all the layers were written and sent again at every tick of a stroke, 44 bytes a corner. Now a piece keeps
  // its place (q.o, in corners) as long as it lives; one that went is flattened to nothing and its place given to the next
  // piece of its size. A layer's colour, opacity and design are one value for the whole of its drawing — an attribute read
  // once an instance — so a change of any of them sends a few bytes. The cut says which sub-faces it changed (amMkSwap);
  // a layer whose pieces are another map than the drawn one is written whole
  var AM_LN=new Map();   // a layer -> what is drawn of it: g, m, cap, used, holes, free (by size), pcs (the map drawn), was/now (since)
  function amMkSwap(T,f){ const K=AM_LN.get(T); if(!K||!K.pcs||K.pcs!==T.pieces) return;
    const q=T.pieces.get(f); if(q) K.was.push(q); K.now.push(f); }
  function amMkFree(K){ if(K.m){ scene.remove(K.m); K.g.dispose(); K.m=K.g=null; } K.cap=0; K.pcs=null; }
  function amMkPut(K,f,q,o){ const A=K.g.attributes, n=q.pos.length/3, U=q.uvs, u=A.uv.array;
    A.position.array.set(q.pos,o*3); q.o=o;
    if(K.wide) u.set(U,o*2); else for(let i=0;i<U.length;i++) u[o*2+i]=U[i]*65535+0.5;
    if(K.pf) A.aPatch.array.fill(f>=PATCH0?1:0,o,o+n); }
  function amMkSend(K,a,n){ const A=K.g.attributes; for(const k of K.pf?['position','uv','aPatch']:['position','uv']){ const at=A[k]; at.addUpdateRange(a*at.itemSize,n*at.itemSize); at.needsUpdate=true; } }
  function amMkWhole(K,T){
    let nv=0, wide=false; for(const q of T.pieces.values()){ nv+=q.pos.length/3; if(!wide) for(const v of q.uvs) if(!(v>=-1e-6&&v<=1.000001)){ wide=true; break; } }
    const pf=typeof PATCH0==='number'&&typeof N==='number'&&PATCH0<N;
    if(!K.g||K.cap<nv||K.wide!==wide||K.pf!==pf||K.cap>8*Math.max(nv,4096)){ amMkFree(K); let cap=1024; while(cap<nv*1.1) cap*=2;
      const g=K.g=new THREE.InstancedBufferGeometry(), one=n=>new THREE.InstancedBufferAttribute(new Float32Array(n),n); g.instanceCount=1;
      g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(cap*3),3));
      g.setAttribute('uv',wide?new THREE.BufferAttribute(new Float32Array(cap*2),2):new THREE.BufferAttribute(new Uint16Array(cap*2),2,true));
      g.setAttribute('aCol',one(3)); g.setAttribute('aFlat',one(1)); g.setAttribute('aDes',one(1));
      g.setAttribute('aPatch',pf?new THREE.BufferAttribute(new Float32Array(cap),1):one(1));
      K.m=new THREE.Mesh(g,amMarkMat); K.m.frustumCulled=false; scene.add(K.m); K.cap=cap; K.wide=wide; K.pf=pf; }
    let o=0; for(const [f,q] of T.pieces){ amMkPut(K,f,q,o); o+=q.pos.length/3; }
    for(const k of ['position','uv','aPatch']) K.g.attributes[k].clearUpdateRanges();
    K.used=o; K.holes=0; K.free=new Map(); K.was=[]; K.now=[]; K.pcs=T.pieces; if(o) amMkSend(K,0,o); }
  function amMkSome(K,T){
    const R=[], X=K.g.attributes.position.array;                                      // R: the places written, [from, corners]
    for(const q of K.was){ const o=q.o, n=q.pos.length/3; if(!(o>=0)||!n) continue; q.o=-1; X.fill(0,o*3,(o+n)*3); K.holes+=n; R.push([o,n]);
      let L=K.free.get(n); if(!L) K.free.set(n,L=[]); L.push(o); }
    for(const f of K.now){ const q=T.pieces.get(f), n=q?q.pos.length/3:0; if(!n||q.o>=0) continue;
      if(!K.wide) for(const v of q.uvs) if(!(v>=-1e-6&&v<=1.000001)) return false;
      const L=K.free.get(n); let o; if(L&&L.length){ o=L.pop(); K.holes-=n; } else { o=K.used; if(o+n>K.cap) return false; K.used+=n; }
      amMkPut(K,f,q,o); R.push([o,n]); }
    K.was=[]; K.now=[]; if(K.holes>4096&&K.holes>K.used/2) return false;              // more holes than pieces: written anew
    R.sort((a,b)=>a[0]-b[0]); let a=-1, e=-1;                                         // near places go up as one
    for(const [o,n] of R){ if(a>=0&&o<=e+512){ if(o+n>e) e=o+n; continue; } if(a>=0) amMkSend(K,a,e-a); a=o; e=o+n; }
    if(a>=0) amMkSend(K,a,e-a); return true; }
  function amMarkDraw(){
    const L=amMarkLayers(), on=new Set(); let k=0;
    if(!amMarkMat&&L.some(T=>T.pieces&&T.pieces.size)){ amMarkMat=new THREE.MeshBasicMaterial({map:tex,side:THREE.DoubleSide,polygonOffset:true,
        polygonOffsetFactor:-1,polygonOffsetUnits:-4}); amMarkMat.onBeforeCompile=mat.onBeforeCompile; }
    if(amMarkMat){ amMarkMat.transparent=mat.transparent; amMarkMat.opacity=mat.opacity; amMarkMat.depthWrite=mat.depthWrite; }
    for(const T of L){ on.add(T); k++; let K=AM_LN.get(T);
      if(!T.pieces||!T.pieces.size||!(T.op>0)||T.hid){ if(K&&K.m) K.m.visible=false; continue; }
      if(!K) AM_LN.set(T,K={g:null, m:null, cap:0, used:0, holes:0, free:null, pcs:null, was:[], now:[], wide:false, pf:false});
      if(K.pcs!==T.pieces||!amMkSome(K,T)) amMkWhole(K,T);
      const A=K.g.attributes, c=T.color, d=(typeof T.design==='number')?T.design:0.6, put=(at,v)=>{ if(at.array.every((x,i)=>x===Math.fround(v[i]))) return; at.array.set(v); at.needsUpdate=true; };
      put(A.aCol,[c[0],c[1],c[2]]); put(A.aFlat,[T.op]); put(A.aDes,[d]);
      K.g.setDrawRange(0,K.used); K.m.renderOrder=1+k*1e-4; K.m.visible=true; }       // the layers over one another in their order
    for(const [T,K] of AM_LN) if(!on.has(T)){ amMkFree(K); AM_LN.delete(T); }
    invalidate();
  }
  // 545: the pieces of the line take their layers' opacity, alone (a layer's opacity that stays above 0 changes neither which
  // pieces are drawn nor where)
  function amMarkOps(){
    for(const [T,K] of AM_LN){ if(!K.m||!K.m.visible) continue; const A=K.g.attributes.aFlat; if(A.array[0]!==Math.fround(T.op)){ A.array[0]=T.op; A.needsUpdate=true; } }
    invalidate();
  }
  // a stroke of the area brush: its balls go into the layer the moment it starts
  function amStrokeBegin(){
    if(typeof amLaterClose==='function') amLaterClose();   // fix-cutbrush: a kept part left open is kept, not added to by this stroke
    if(!(activeKind==='area'&&areaTool===AM_BRUSH&&(mode==='add'||mode==='rem'))) return;
    if(typeof amLaterBusy==='function'&&amLaterBusy()){ amLaterBegin(); return; }   // fix-cutbrush: the whole cut runs — the stroke is kept, and laid when it ends (amLater)
    if(amCutJob) return;   // 555: the brush waits for the whole layer's cut
    const T=types[activeT]; if(!T) return;
    if(!T.ops) T.ops=[]; if(!T.S) amSOf(T);
    amLive={t:'balls',c:[],r:brushR,s:(mode==='add')?1:-1,by:'h'}; amLiveT=activeT; T.ops.push(amLive); amLiveTail=null;   // 571: a person's act
    { const kk=(typeof amCropSnap==='function')?amCropSnap():null; if(kk) amLive.k=kk; }   // 721: the display crops that are on ride on the stroke — it is cut at their walls, for good
    if(curDiff) curDiff.push(['OP',activeT,amLive]);
    amWatch={T:T, m:new Map()};
  }
  function amStrokeDab(p){
    if(!amLive) return;
    const c=amLive.c, n=c.length;
    if(!n||Math.hypot(p.x-c[n-3],p.y-c[n-2],p.z-c[n-1])>0.2*amLive.r){ c.push(p.x,p.y,p.z); amMarkDue=true; amLiveTail=null; }
    else amLiveTail=[p.x,p.y,p.z];   // 1295: a touch too near the last to go in — kept aside; the stroke's end puts the last one in
  }
  // 319's rule: a stroke that chose no new sub-face stays when it moved the line
  function amKeeps(T,op,only){   // only — asked of these sub-faces alone (1296)
    if(!amWatch||!op.c.length) return false;
    const c=op.c, r=op.r-1e-5;
    for(const [f,old] of amWatch.m){ if(only&&!only.has(f)) continue;
      if(!!old!==T.band.has(f)) return true;
      if(!old) continue;
      const o=f*9, P=old.pos;
      for(let k=0;k<P.length;k+=3){ const x=P[k], y=P[k+1], z=P[k+2];
        let corner=false; for(let q=0;q<3;q++) if(x===pos[o+q*3]&&y===pos[o+q*3+1]&&z===pos[o+q*3+2]) corner=true;
        if(corner) continue;
        for(let i=0;i+2<c.length;i+=3){ const dx=x-c[i],dy=y-c[i+1],dz=z-c[i+2]; if(dx*dx+dy*dy+dz*dz<r*r) return true; } } }
    const rest=T.ops.filter(o=>o!==op);
    const eo={ops:rest, inv:false, cur:-1, st:amStartOf(T,types.indexOf(T))}; eo._ix=rest.length>1?ccIndex(rest):null;
    for(const f of amWatch.m.keys()){ const now=(only&&!only.has(f))?null:T.pieces.get(f); if(!now) continue;
      const o=f*9, P=now.pos; eo.cur=f;
      for(let k=0;k<P.length;k+=3){ const x=P[k], y=P[k+1], z=P[k+2];
        let corner=false; for(let q=0;q<3;q++) if(x===pos[o+q*3]&&y===pos[o+q*3+1]&&z===pos[o+q*3+2]) corner=true;
        if(!corner&&Math.abs(ccField(eo,x,y,z))>1e-5) return true; } }
    return false;
  }
  // 1296 (Eli, 26/12: the flat brush's erasing takes only what is seen): the brush asks what is seen of the sub-faces it takes
  // whole, but its line was kept as balls alone, and the cut took every marking inside them — a strip of the back of a slab went
  // with an erasing of its front. A flat erasing that reaches a marking that is not seen is kept, at its end, as a minus (651ב,
  // the form an overlap is taken off by): the same balls, on the sub-faces that were seen alone. The marking that was not seen
  // gets back its own pieces, as they were before the stroke. The file has no field of its own for it: an overlap's act names the layer that
  // keeps (at), an erasing's names none (null) — `er`, the sign of it while the work is open, is read off that (amMinusIn). One that reaches nothing hidden is kept as balls, as before; so is
  // the round brush's, and a view with no picture to ask (amIdRender).
  // While the hand draws: each point of the line with its place on the screen and its view (amFlatDab, from paintAt); a point
  // that is not in the line yet (1295) waits in `tail`
  var amLiveFlat=null;
  function amFlatDab(e,p,seen){
    if(!amLive||amLive.s>=0) return;
    let L=amLiveFlat; if(!L||L.op!==amLive) L=amLiveFlat={op:amLive, q:[], cams:{}, tail:null, no:false};
    if(!seen){ L.no=true; return; }
    const v=amFillView(); if(!L.cams[v]) L.cams[v]=amLaterCam();
    const q={clientX:e.clientX, clientY:e.clientY, v:v, p:p.clone()};
    if(L.q.length<amLive.c.length/3){ L.q.push(q); L.tail=null; } else L.tail=q; }
  // -> null: kept as balls; else {op: the act in its place, or null when nothing seen was marked}
  function amFlatErase(T,op){
    const L=amLiveFlat; amLiveFlat=null;
    if(!L||L.op!==op||L.no||!amWatch) return null;
    if(L.tail&&L.q.length<op.c.length/3) L.q.push(L.tail);
    if(!L.q.length||L.q.length!==op.c.length/3) return null;
    const ti=types.indexOf(T), Q=L.q, r=op.r, was=amWatch.m, auto=amStartOf(T,ti), hm=(typeof amCropMask==='function')?amCropMask():null, E=new Map();
    for(const d of curDiff||[]) if(d[0]===ti) E.set(d[1],d[2]);          // seen, and taken whole: their value before
    // the marked sub-faces on the stroke's line that the brush did not take whole: is each one seen from a point that reaches it
    const D=(q,f)=>ccPtTri(q.p.x,q.p.y,q.p.z,pos,f*9), size=f=>{ let m=0; for(let c=0;c<9;c+=3) m=Math.max(m,Math.hypot(pos[f*9+c]-cen[f*3],pos[f*9+c+1]-cen[f*3+1],pos[f*9+c+2]-cen[f*3+2])); return m; };
    const reach=(f,s,fn)=>{ const x=cen[f*3], y=cen[f*3+1], z=cen[f*3+2], m=(r+s)*(r+s);
      for(let i=0;i<Q.length;i++){ const p=Q[i].p, dx=p.x-x, dy=p.y-y, dz=p.z-z; if(dx*dx+dy*dy+dz*dz<=m){ const d=D(Q[i],f); if(d<r&&fn(i,d)) return; } } };
    let ask=[]; const big=[];
    for(const [f,old] of was){ if(E.has(f)||!(old||T.S[f])) continue;
      const s=size(f); let at=-1, bd=Infinity; reach(f,s,(i,d)=>{ if(d<bd){ bd=d; at=i; } return d===0; });
      if(at>=0) ask.push([at,f,s]); }
    const got=new Set(), v0=amFillView(); let cam=null, cv=v0, ok=true;
    const run=()=>{ ask.sort((a,b)=>a[0]-b[0]);
      for(let i=0;i<ask.length&&ok;){ let j=i, g=0; while(j<ask.length&&ask[j][0]===ask[i][0]) g=Math.max(g,Math.min(r,ask[j++][2]));
        const q=Q[ask[i][0]]; if(q.v!==cv){ if(!cam) cam=amLaterCam(); amLaterSet(L.cams[q.v]); cv=q.v; }   // the view it was drawn in
        const S=amSeenUnder(q,q.p,g); if(!S){ ok=false; break; }
        for(;i<j;i++) if(!got.has(ask[i][1])&&S.has(ask[i][1])) got.add(ask[i][1]); } };
    const all=ask.map(a=>a[1]);
    try{ run();
      // a large one may be seen at another of the points that reach it, and not at the nearest
      for(const a of ask) if(!got.has(a[1])&&a[2]>r/2) big.push(a);
      if(ok&&big.length){ ask=[]; for(const [at,f,s] of big){ const I=[]; reach(f,s,i=>{ if(i!==at) I.push(i); return false; });
          const st=Math.max(1,Math.ceil(I.length/6)); for(let k=0;k<I.length;k+=st) ask.push([I[k],f,s]); }
        run(); } }
    finally{ if(cam) amLaterSet(cam); }
    if(!ok) return null;
    if(!all.some(f=>!got.has(f)&&!(hm&&hm[f]))) return null;
    // what the act is on: the seen ones that were marked. With a learned field — all it took: a threshold moved later may mark there
    const F=new Set(), W=new Set();
    if(E.size||amKeeps(T,op,got)) for(const f of got){ F.add(f); if(!was.get(f)) W.add(f); }   // one that changed nothing seen (the same erasing again) is not kept, as any stroke
    for(const [f,v] of E){ const on=v===1||(v===0&&auto(f)), old=was.get(f); if(T.prob||on||old) F.add(f); if(on&&old===null) W.add(f); }
    for(const [f,old] of was){ if(F.has(f)) continue; const now=T.pieces.get(f); if(!old&&!now) continue;
      amMkSwap(T,f); if(old){ const q=Object.assign({},old); delete q.o; T.band.add(f); T.pieces.set(f,q); } else { T.band.delete(f); T.pieces.delete(f); } recolorFace(f); }
    const k=T.ops.lastIndexOf(op), h=curDiff?curDiff.findIndex(d=>d[0]==='OP'&&d[2]===op):-1; amWatch=null;
    if(!F.size){ if(k>=0) T.ops.splice(k,1); if(h>=0) curDiff.splice(h,1); return {op:null}; }
    const e5=v=>Math.round(v*1e5)/1e5;   // as the sheet keeps a stroke: the act on the screen and the one read back are the same
    const m=amMinusBox({t:'minus', at:null, er:1, by:op.by, F:F, W:W, k:{st:new Set(), ops:[Object.assign({t:'balls', c:op.c.map(e5), r:e5(op.r), s:1}, op.k?{k:op.k}:{})]}});
    if(k>=0) T.ops[k]=m; else T.ops.push(m); if(h>=0) curDiff[h]=['OP',ti,m];
    amMarkAt(T,m); return {op:m}; }
  // the balls of an erasing kept so (its k holds that stroke alone), for whoever asks an act where it reaches; null: it is not one
  function amEraseOf(op){ return (op&&op.er&&op.k&&op.k.ops&&op.k.ops[0])||null; }
  function amStrokeEnd(){
    // fix-cutbrush: a kept stroke ends — laid when the cut ends (amLater). One that a cut began within (amLaterCut): its first
    // part, drawn before the cut, ends here as any stroke, and the kept rest is laid after it. The walk first (the screen team's
    // reading, 25/12): a cut that began after the hand's last move, with points still waiting, takes them into a kept rest there
    // (amFillRun → amLaterCut) — read after it, or that rest stays open and is never laid
    if(typeof amFillRun==='function'){ amFillRun(0); amFillAt=null; }   // 1167: the walk ends with the hand, before the line is closed
    const later=(typeof amLaterRec!=='undefined')?amLaterRec:null;
    if(later&&!amLive){ amLaterEnd(); return; }
    if(later){ amLaterRec=null; if(later.s.length){ amLater.push(later); amLaterGone.length=0; setTimeout(amLaterRun,0); if(typeof updateHB==='function') updateHB(); } }
    if(!amLive) return;
    { const c=amLive.c, n=c.length, q=amLiveTail; amLiveTail=null;   // 1295 (Eli): the hand's last touch is in the line, once
      if(q&&n&&Math.hypot(q[0]-c[n-3],q[1]-c[n-2],q[2]-c[n-1])>1e-9){ c.push(q[0],q[1],q[2]); amMarkDue=true; } }
    const T=types[amLiveT]; let op=amLive, fl=null;
    if(T){ amMarkNear(T); if(typeof amPendFlush==='function') amPendFlush();   // 548: what the stroke marked since the last tick
      if(op.s<0&&typeof amFlatErase==='function') fl=amFlatErase(T,op); if(fl) op=fl.op;   // 1296: the flat brush's erasing, on what was seen
      const chose=!!(curDiff&&curDiff.some(d=>d[0]!=='OP'));
      if(!fl&&!chose&&!amKeeps(T,op)){ const k=T.ops.lastIndexOf(op); if(k>=0) T.ops.splice(k,1);
        if(curDiff) curDiff=curDiff.filter(d=>d[2]!==op);
        amWatch=null; amMarkAt(T,op); } }
    amLive=null; amWatch=null; if(typeof amPendFlush==='function') amPendFlush();
    updateArea(amLiveT); amMarkDraw();   // 494: the area counted once, at the end — of this layer: the stroke changed no other; the colours by their ranges
    return op;   // the act it became, if it was kept
  }
  // undo and redo: an op leaves or comes back, and the line is asked again where it was
  function amOpOut(ti,op){ const T=types[ti]; if(!T||!T.ops) return;
    const k=T.ops.lastIndexOf(op); if(k>=0) T.ops.splice(k,1); amMarkAt(T,op); amMarkDraw(); }
  function amOpIn(ti,op){ const T=types[ti]; if(!T) return; if(!T.ops) T.ops=[];
    T.ops.push(op); if(op.t==='balls') amSeen.set(op,op.c.length); amMarkAt(T,op); amMarkDraw(); }
  function amSUpd(ti,f){ const T=types[ti]; if(T&&T.S) T.S[f]=isType(ti,f)?1:0; }
  // the sheet: the strokes' balls and the grows' sub-faces, in their order
  function amOpsOut(T){ return (T.ops||[]).map(op=>amOpSrc(op.t==='balls'
      ? Object.assign({t:'balls', r:Math.round(op.r*1e5)/1e5, s:op.s, c:op.c.map(v=>Math.round(v*1e5)/1e5)}, op.k?{k:op.k}:{})   // 721: with its crops
      : op.t==='minus' ? amMinusOut(op)
      : {t:'faces', f:[...op.m.keys()], v:[...op.m.values()]}, op)).filter(o=>o.t!=='balls'||o.c.length); }
  function amOpSrc(dst,src){
    // 571: who made an act, carried from one form of it to the next (the sheet, the screen, the sheet
    // again) — by:'h' a person; by:'a' Ada, with pr, the id of her record in the sheet's prov table. Only
    // these two are believed: anything else, or Ada without a record id, leaves the act without a source,
    // which reads as "unknown — from before the record" and is never turned into a person's act
    if(src&&src.by==='h') dst.by='h';
    else if(src&&src.by==='a'&&typeof src.pr==='string'&&/^R[\w-]{1,40}$/.test(src.pr)){ dst.by='a'; dst.pr=src.pr; }
    return dst; }
  var amProv=Object.create(null);   // 571: Ada's records by id — the rule and its parameters, how it was approved and what was shown
  function amProvIn(j){
    amProv=Object.create(null); const P=j&&j.prov;
    if(P&&typeof P==='object'&&!Array.isArray(P))
      for(const k of Object.keys(P)) if(/^R[\w-]{1,40}$/.test(k)&&P[k]&&typeof P[k]==='object'&&!Array.isArray(P[k])) amProv[k]=P[k]; }
  function amProvOut(o){
    // the records an act still points at, and only when Ada made an act: then the sheet needs reader 9 —
    // an older reader would rebuild the acts without their source and drop the table without a word.
    // A person's sheet keeps the reader it had and still opens on the iPad that is out there now
    const keep={}; let ada=false;
    for(const T of types) for(const op of (T.ops||[])) if(op.by==='a'){ ada=true; if(amProv[op.pr]) keep[op.pr]=amProv[op.pr]; }
    if(ada){ o.prov=keep; o.minReader=Math.max(o.minReader||1,9); } }
  // the marked parts each layer carries to the report (324): the part of every sub-face on the
  // line, and its triangles in the sub-face's own barycentrics
  function amMarkDerived(T,ti){
    let a=0; const fs=[], frac=[], pcs=[];
    const B=T.band;
    for(let f=0;f<N;f++) if(isType(ti,f)&&!(B&&B.has(f))){ a+=area[f]; fs.push(f); }
    if(T.pieces) for(const [f,q] of T.pieces){ if(!(q.fr>1e-6)) continue;
      a+=q.fr*area[f]; fs.push(f); frac.push([f,Math.round(q.fr*1e4)/1e4]);
      pcs.push([f].concat(q.bb.map(v=>Math.round(v*1e4)/1e4))); }
    return {a:a, faces:fs, frac:frac, pieces:pcs};
  }
  // the iPad draws every frame; the frame asks the line first (317)
  window.amMarkTick=()=>{ if(amMarkDue) amMarkTick(); };
  function recolorFace(f){
    amColMark(f);   // 494: what goes to the graphics card at the frame — this sub-face's colour, cover and design
    if(typeof amAdaSideOn!=='undefined'&&amAdaSideOn) return;   // 626: Ada counts an "after" on a side state — nothing is painted from it
    let r=null, a=0, d=0; _vis.length=0;
    // 329: the smoothed-surface brush, while it is down — the sub-faces it has taken
    if(typeof smLive!=='undefined'&&smLive&&smLive[f]&&mode!=='rem'&&!(typeof smLiveT!=='undefined'&&smLiveT&&smLiveT.band.has(f))){   // 389: an erasure is drawn by its own red (smRed), not face by face
      const T=types[activeT], c=(mode==='rem')?[0.780,0.122,0.216]:((T&&T.color)||[0.220,0.690,0.000]), o0=f*9;
      if(typeof amPut==='function') amPut(f,c,0.8,0);
      else for(let k=0;k<3;k++){colors[o0+k*3]=c[0];colors[o0+k*3+1]=c[1];colors[o0+k*3+2]=c[2];flats[f*3+k]=0.8;dess[f*3+k]=0;}
      if(typeof amShowT==='object'&&amShowT) amShowT[f]=254;   // 545: the brush's, not a layer's
      return;
    }
    // Volume paint wins the pixel, SOLID. It was drawn as a dither on every other
    // sub-face, and the holes in it swallowed the edge of the marking — the one
    // thing the user has to see, because that edge becomes the skirt (Eli, 30/08).
    if(typeof volPaint!=='undefined' && volPaint[f] && !(volMarkT&&volMarkT.band&&volMarkT.band.has(f)) && !(volMarkT&&volMarkT.hid)){   // 1171: hidden with its layer
      const o0=f*9;
      if(typeof amPut==='function') amPut(f,VOLC,volOp,volDes);
      else for(let c=0;c<3;c++){colors[o0+c*3]=VOLC[0];colors[o0+c*3+1]=VOLC[1];colors[o0+c*3+2]=VOLC[2];
        flats[f*3+c]=volOp; dess[f*3+c]=volDes;}
      if(typeof amShowT==='object'&&amShowT) amShowT[f]=254;   // 545: the volume paint's, not a layer's
      return;
    }
    for(let ti=0;ti<types.length;ti++) if(types[ti].op>0 && !types[ti].hid && isType(ti,f) && !(types[ti].band&&types[ti].band.has(f))) _vis.push(ti);
    if(!_vis.length){ if(roi[f]){r=ROIC;a=0.45*roiOp;} else {r=[1,1,1];a=0;} }
    else { const T=types[_vis[f%_vis.length]]; r=T.color; a=T.op; d=(typeof T.design==='number')?T.design:0.6; }
    if(selMask[f]){ r=[(r[0]+SELC[0])*0.5,(r[1]+SELC[1])*0.5,(r[2]+SELC[2])*0.5]; a=Math.max(a,0.35); }
    const o=f*9;
    if(typeof amPut==='function') amPut(f,r,a,d);
    else for(let c=0;c<3;c++){colors[o+c*3]=r[0];colors[o+c*3+1]=r[1];colors[o+c*3+2]=r[2];flats[f*3+c]=a;dess[f*3+c]=d;}
    if(typeof amShowT==='object'&&amShowT) amShowT[f]=_vis.length?_vis[f%_vis.length]:255;   // 545: the layer it shows
  }
  function amColMark(f){
    if(!amCF||amCF.df.length!==N){ const c={df:new Uint8Array(N), dl:[], all:false, gpu:[-1,-1,-1], mine:[-1,-1,-1], cb:null};
      c.cb=[0,1,2].map(i=>function(){ c.gpu[i]=this.version; }); amCF=c; }   // the version the card holds — three's own call after each upload
    if(f<0||amCF.all||amCF.df[f]) return;
    amCF.df[f]=1; amCF.dl.push(f); if(amCF.dl.length>(N>>3)) amCF.all=true;
  }
  function amColFlush(){
    if(!amCF||amCF.df.length!==N) amColMark(-1);
    const AW=typeof amColW==='function'?amColW():[[colAttr,9],[flatAttr,3],[desAttr,3]], A=AW.map(x=>x[0]), W=AW.map(x=>x[1]), L=amCF.dl;
    let R=null;
    if(L.length&&!amCF.all){ L.sort((a,b)=>a-b); R=[]; let a=L[0], b=a;
      for(let k=1;k<L.length;k++){ const f=L[k]; if(f-b<=32) b=f; else { R.push(a,b); a=b=f; } }
      R.push(a,b); if(R.length>512) R=null; }
    for(let i=0;i<A.length;i++){ const at=A[i];
      if(at.onUploadCallback!==amCF.cb[i]){ at.onUploadCallback=amCF.cb[i]; amCF.gpu[i]=-1; }
      // what waits for the card: nothing, or this function's own ranges — the new ones join them. Anything
      // else (a needsUpdate from elsewhere, a new model, the first frame) is a whole upload, which holds them.
      const own=at.version===amCF.gpu[i]||(at.version===amCF.mine[i]&&at.updateRanges.length>0);
      if(!own){ at.clearUpdateRanges(); continue; }
      if(!L.length&&!amCF.all) continue;
      if(R) for(let k=0;k<R.length;k+=2) at.addUpdateRange(R[k]*W[i],(R[k+1]-R[k]+1)*W[i]);
      else at.clearUpdateRanges();
      at.needsUpdate=true; amCF.mine[i]=R?at.version:-1; }
    for(const f of L) amCF.df[f]=0; L.length=0; amCF.all=false;
  }
  function amLenCntShow(){
    for(const lt of lenTypes){let s=0;for(const ln of lines)if(ln.t===lt.id)s+=ln.len;
      const e3=document.getElementById('lA_'+lt.id); if(e3)e3.textContent=amS(s).toFixed(2);}
    for(const ct of cntTypes){let n=0;for(const m of xmarks)if(m.t===ct.id)n++;
      const e4=document.getElementById('cA_'+ct.id); if(e4)e4.textContent=String(n);}
  }
  window.amColFlush=()=>amColFlush();   // 494: the frame sends this model's recoloured sub-faces
  // 716 (Eli, 14/11: "באייפד אין גלגלת שקיפות לסימון הכתום"): the orange zone's opacity is the wheel's (roiop), as in the
  // measurement screen — it stood fixed at 1 since the screens' code became one (349). The rectangle selection stays empty here
  let roiOp=1.0; const selMask=new Uint8Array(0);   // the shared recolorFace reads them
  function amMarkLayers(){ const L=(typeof volMarkT!=='undefined'&&volMarkT)?types.concat([volMarkT]):types;
    return (typeof smLiveT!=='undefined'&&smLiveT)?L.concat([smLiveT]):L; }   // 325: no volume brush · 335: the smooth brush's line while it is down
  function recolorAll(still){if(typeof smRecolor==='function') smRecolor();   // 335ב: the copies take the layer's colour too
    if(!amShowT||amShowT.length!==N) amShowT=new Uint8Array(N);   // 545: which layer each sub-face shows (recolorFace)
    for(let f=0;f<N;f++)recolorFace(f);colAttr.needsUpdate=true;flatAttr.needsUpdate=true;desAttr.needsUpdate=true;updateArea();
    if(!amOpShownM) amOpShownM=new WeakMap(); for(const T of types) amOpShownM.set(T,T.op);   // 545: the opacity drawn
    if(typeof amMarkDraw==='function'){ amMarkDraw(); if(!still||amCutOwed()) amMarkSoon(); }}
  // 1181: `still` — what changed is which layers there are, or a colour: no layer's marks, acts, smoothing or hides. The cut
  // of a layer reads those and the model (amLineStamp), never another layer, so every line on the screen is already what a
  // cut would make, and only the paint follows. A cut that is running or waiting, or a layer whose line is not whole yet
  // (one a stop put back): as before
  function amCutOwed(){ return !!(amCutJob||amMarkTimer)||types.some(T=>!T._ln&&amHasBalls(T)); }   // 324: the line follows whatever changed
  // 545 (Eli, 19/10: "שינוי השקיפות של הסימונים לוקח זמן חריג ותוקע את המחשב"; "בטח שיכנס הלילה"): the area layer's
  // opacity, alone. The wheel ran recolorAll on every step — every sub-face (1.57M on his work), the colour, cover and
  // design arrays whole to the card, the area counted again, every ring rebuilt, and (amMarkSoon) every stroke of the
  // smoothed brush cut again from nothing, 239 of them. The opacity is one number per vertex of the sub-faces that SHOW
  // the layer (recolorFace keeps which: amShowT), the pieces of the line (amMarkOps), the copies and the rings' fills
  // (smRecolor) and the rings' outlines — nothing is cut, counted or rebuilt. A layer that passes through 0 changes
  // WHICH sub-faces show it (a layer at 0 shows nothing; a sub-face of two layers then shows the other): that is
  // recolorAll's, as before. One update a frame (amAreaOpSoon): the last value wins.
  var amShowT=null, amOpShownM=null, amAoPend=null;
  function amAreaOp(ti){
    const T=types[ti]; if(!T) return; if(typeof amTraceSync==='function') amTraceSync();   // the cut-trace takes the opacity too
    const v=T.op, was=amOpShownM?amOpShownM.get(T):undefined;
    if(!amShowT||amShowT.length!==N||types.length>=254){
      recolorAll(); if(polys.length||curPoly||(typeof SMR!=='undefined'&&SMR.length)) polyRebuild(); return; }
    if(!(was>0)||!(v>0)){ amAreaVis(ti); return; }   // 547: through 0 — the layer disappears or comes back, alone
    const own=typeof amPutA==='function';
    for(let f=0;f<N;f++) if(amShowT[f]===ti){ const a=selMask[f]?Math.max(v,0.35):v, o=f*3; if(own) amPutA(f,a); else { flats[o]=a; flats[o+1]=a; flats[o+2]=a; } }
    flatAttr.needsUpdate=true;
    if(typeof amMarkOps==='function') amMarkOps();
    if(typeof smRecolor==='function') smRecolor();
    for(const o of polyGroup.children){ const u=o.userData; if(u&&u.pgAt===T.id&&!u.pgOpen&&o.material) o.material.opacity=v; }
    amOpShownM.set(T,v); invalidate();
  }
  // 547 (Eli, 20/10: "עדיין ניכרת תקיעה ... במיוחד במעבר ל-0% וגם בהסתרה מלאה של שכבת הסימונים דרך העין"): a layer that
  // disappears or comes back — its eye, or its opacity through 0 — changes which layer the sub-faces it is a CANDIDATE on
  // show (it alone, or the other one on a sub-face of two), and nothing else. Those sub-faces are coloured again (494:
  // recolorFace marks each for the frame's ranges — no array goes up whole); the line's pieces are drawn again from what
  // they are (amMarkDraw skips a layer hidden or at 0) — not cut; the copies and the rings' fills take the colour and
  // opacity (smRecolor); the rings' outlines the opacity; the rings and copies of a hidden layer are hidden in place and
  // shown in place — rebuilt only when they were never built (the layer was hidden when they were). Not counted (the
  // area does not depend on it), not cut (amMarkSoon) and not rebuilt. It was recolorAll + polyRebuild: every sub-face,
  // every stroke cut again, every ring and copy rebuilt.
  function amAreaVis(ti){
    const T=types[ti]; if(!T) return; if(typeof amTraceSync==='function') amTraceSync();   // and the hide
    if(!amShowT||amShowT.length!==N||types.length>=254){ recolorAll(); polyRebuild(); return; }
    for(let f=0;f<N;f++) if(amShowT[f]===ti||isType(ti,f)) recolorFace(f);
    if(typeof amMarkDraw==='function') amMarkDraw();
    if(typeof smRecolor==='function') smRecolor();
    const own=o=>{ const u=o.userData; return !!u&&(u.pgAt===T.id||u.smAt===T.id||u.smLine===T.id); };
    let built=false;
    for(const o of polyGroup.children) if(own(o)){ o.visible=!T.hid; built=true;
      if(o.userData.pgAt===T.id&&!o.userData.pgOpen&&o.material) o.material.opacity=T.op; }
    if(typeof smGroup!=='undefined'&&smGroup) for(const o of smGroup.children) if(own(o)){ o.visible=!T.hid; built=true; }
    const has=polys.some(P=>P.at===T.id)||(typeof SMR!=='undefined'&&SMR.some(r=>r&&r.at===T.id));
    if(!T.hid&&has&&!built) polyRebuild();
    if(!amOpShownM) amOpShownM=new WeakMap(); amOpShownM.set(T,T.op); invalidate();
  }
  function amAreaOpSoon(ti){
    if(amAoPend!==null&&amAoPend!==ti) amAreaOp(amAoPend);   // another layer's step, still waiting: drawn first
    if(amAoPend===ti) return;
    amAoPend=ti; requestAnimationFrame(()=>{ const t=amAoPend; amAoPend=null; if(t!==null) amAreaOp(t); });
  }
  // Design-only repaint (decision 93) — same words as the editor: the wheel touches
  // only aDes, and a full recolour per drag tick killed the GL context on a 168k-face
  // building. One attribute pass, coalesced to a frame.
  let _desReq=false;
  function amDessOnly(){
    _desReq=false;
    for(let f=0;f<N;f++){
      _vis.length=0;
      for(let ti=0;ti<types.length;ti++) if(types[ti].op>0 && !types[ti].hid && isType(ti,f) && !(types[ti].band&&types[ti].band.has(f))) _vis.push(ti);
      if(!_vis.length) continue;
      const T=types[_vis[f%_vis.length]];
      const d=(typeof T.design==='number')?T.design:0.6;
      if(typeof amPutD==='function') amPutD(f,d); else { dess[f*3]=d;dess[f*3+1]=d;dess[f*3+2]=d; }
    }
    desAttr.needsUpdate=true; amMarkDraw(); if(typeof smRecolor==='function') smRecolor(); invalidate();
  }
  function amDessSoon(){ if(_desReq) return; _desReq=true; requestAnimationFrame(amDessOnly); }
  // 703: polygon P of layer ti — the part of it the layer's own brush marking covers (pgCover), by the marking as the
  // screen holds it now: a sub-face on the line by the pieces of its cut, any other whole or not at all. The polygon's
  // fill is the one its drawing keeps (polyRebuild's, by its points)
  function amPolyCover(ti,P){
    const T=types[ti]; if(!T||!P||!P.pts||P.pts.length<3) return 0;
    const key=JSON.stringify(P.pts);
    if(P._fk!==key){ P._fill=pgFill(P.pts,pos,uv,N,pgTexAt); P._fk=key; }
    const B=T.band;
    return pgCover(P.pts,P._fill,pos,f=>{ if(B&&B.has(f)){ const q=T.pieces.get(f); return (q&&q.bb&&q.bb.length)?q.bb:0; } return isType(ti,f)?1:0; });
  }
  function updateArea(){
    if(typeof amAreaT!=='undefined'&&amAreaT){ clearTimeout(amAreaT); amAreaT=0; }   // 714: a count asked for by the polygons' rebuild is this one
    if(typeof amCutJob!=='undefined'&&(amCutJob||amMarkTimer)){ for(const T of types){ const e=document.getElementById('tA_'+T.id); if(e) e.textContent='…'; } amLenCntShow(); return; }   // 555: counted when the cut is whole
    for(let ti=0;ti<types.length;ti++){const T=types[ti];let a=0;
      // 324: a sub-face the line crosses counts by its marked part
      {const B=T.band; if(B&&B.size){ for(let f=0;f<N;f++)if(isType(ti,f)&&!B.has(f))a+=area[f]; for(const [f,q] of T.pieces)a+=q.fr*area[f]; }
       else for(let f=0;f<N;f++)if(isType(ti,f))a+=area[f];}
      // 258: a polygon layer's area lives in its rings, not in painted faces
      // 703: a place the brush has marked under a ring too is counted once (as the measurement screen)
      { const br=a; for(const P of polys) if(P.at===T.id) a+=(br>0)?P.area*(1-amPolyCover(ti,P)):P.area; }
      if(typeof SMR!=='undefined'&&SMR){ let aS=0, aP=0, has=false; for(const r of SMR) if(r.at===T.id){ aS+=r.area; aP+=(r.painted||0); has=true; }
      if(has&&smLevelOf(T)>0) a-=aP; a+=aS; }   // 329 · 433: a smoothed layer is its regions' copies
      T.area=a;
      const e2=document.getElementById('tA_'+T.id); if(e2)e2.textContent=a.toFixed(2);}
    $('area').textContent='';
    if(typeof smSyncSoon==='function') smSyncSoon();   // 433: the regions follow the brush
    amLenCntShow();
  }
  /* length pens (decision 58): continuous stroke -> sampled polyline; no learning */
  const lenTypes=[]; let activeL=-1, lSeq=0;
  const lines=[]; let curLine=null; const MIN_SEG=0.002;
  let lineW=0.008;                     // tube radius; brush slider drives it in len kind
  function mkLenType(name,hex){const U=amLayerIdsUsed(lenTypes); let id; do{ id='l'+(lSeq++); }while(U.has(id));   // 595
    const T={design:0.0,designU:{value:0.0},id:id,name:name,hex:hex,op:1.0};lenTypes.push(T);return T;}
  /* ---- the ruler (decision 251), and it is the EDITOR'S code, character for character.
     The two environments already learned this lesson with the shader: three copies of one
     shader must stay one shader, and S21 holds them to it. The ruler is the same kind of
     thing — a measurement whose definition may not differ between the desk and the iPad —
     so the core below is copied verbatim and a gate compares the two texts.
     The environment differences are kept OUT of the shared text, in these two shims. */
  function invalidate(){ if(window.amInvalidate) window.amInvalidate(); }   // 523: the frame is drawn when asked
  // 454: nothing ever defined window.amMarkDirty on the iPad (since 17/09) — a ring closed, a point dragged, a
  // run or a ring erased by its tag, a smoothing change: no ⚠ on the export and no recovery copy. Here it is
  // what every other change of the iPad does
  function markDirty(){ markUnexported(true); }
  // 722 (Eli, 17/11: "הקצוות של הפוליגונים נראים דרך המודל יותר מדי למרחק … אני רואה אותם גם דרך קירות ומכל מקום במודל וזה
  // מאוד מעמיס ומפריע"): a polygon's lines and corner points, the ruler, a smoothed copy's rim and a volume region's rim were
  // drawn with no depth test — a straight line on a rough wall is cut by every bump — and so were seen through the whole
  // model. They are tested for depth again, PULLED toward the eye by AM_LINE_D (20 cm; measured on Kziv_clean, where at
  // 20 cm 0.34% of the polygons' length is cut — Eli, 17/11): what stands closer than that in front of a line (a bump, a
  // stone, the wall's own roughness) does not hide it; a wall between it and the eye does. The pull is of the VERTEX, along
  // its own ray to the eye — the picture does not move — and never more than half the way to the eye (490, mapM3PullOn).
  // A long line pulled at its two ends only is pulled far less in its middle when it is seen from near (a 41 m ruler
  // from 2 m: 2 cm), so a line is drawn in pieces of AM_LINE_STEP (amLinePts; the ruler's strip in amRulSeg).
  // In a see-through model (557) the screen's depth is the nearest surface's alone: the lines are drawn as the bodies of
  // 715 are (uThru) — what lies behind the nearest in (2a), what lies in front of it in (3) — and are seen through it as
  // the wall they lie on is. `whole` = a line drawn over everything, as all were (a ring still being drawn, 449; a ring
  // or a run being dragged): no depth test, no pull, and nothing of it in (2a).
  // A LABEL goes with its line (Eli, 17/11), whole: a sprite cut by the pixel is half a label. It is seen when one of
  // its line's points is (amLabSee) — a ray from the eye to the point, pulled as the line is; the surfaces it may cross
  // are none in an opaque model and one in a see-through one, as the picture has it.
  var AM_LINE_D=0.20, AM_LINE_STEP=0.10, AM_LINE_U={uAmPull:{value:AM_LINE_D}};
  function amLineMat(m,whole){
    if(whole){ m.depthTest=false; return amThruNot(m); }
    const T=(typeof AM_THRU!=='undefined')?AM_THRU:null;
    if(T&&!T.uRes.value) T.uRes.value=new THREE.Vector2(1,1);
    m.depthTest=true; m.depthWrite=false;
    const W={value:0}; m.userData.amWholeU=W;   // the line whole for a while (amLineWhole): through everything, in (3) alone
    const base=m.onBeforeCompile, key=m.customProgramCacheKey;
    m.onBeforeCompile=function(sh,r){ if(base) base.call(this,sh,r);
      if(sh.vertexShader.indexOf('#include <project_vertex>')>=0){ sh.uniforms.uAmPull=AM_LINE_U.uAmPull;
        sh.vertexShader='uniform float uAmPull;\n'+sh.vertexShader.replace('#include <project_vertex>',
          '#include <project_vertex>\n{ float amL=length(mvPosition.xyz); mvPosition.xyz*=max(amL-uAmPull,0.5*amL)/max(amL,1e-6); gl_Position=projectionMatrix*mvPosition; }'); }
      if(T){ Object.assign(sh.uniforms,T); sh.uniforms.uAmWhole=W;
        sh.fragmentShader='uniform sampler2D tD1;uniform vec2 uRes;uniform float uEps;uniform float uThru;uniform float uAmWhole;\n'+sh.fragmentShader.replace('#include <clipping_planes_fragment>',
          'if(uThru>0.5&&(uAmWhole>0.5||gl_FragCoord.z<=texture2D(tD1,gl_FragCoord.xy/uRes).x+uEps)) discard;   // 715: (2a) draws only what is behind the nearest — and nothing of a line that is whole\n#include <clipping_planes_fragment>'); } };
    m.customProgramCacheKey=function(){ return 'amLineD'+(T?'T':'')+'|'+(key?key.call(this):''); };
    m.userData.amThru=1;                    // amThru(o) leaves it as it is: its part in (2a) is written here
    m.needsUpdate=true; return m;
  }
  // what is drawn in (3) alone — a whole line, a label, a number disc — and sits in a group that (2a) draws: not in (2a).
  // Its depth test stays as it is
  function amThruNot(m){
    const T=(typeof AM_THRU!=='undefined')?AM_THRU:null;
    if(!T||(m.userData&&m.userData.amThru)) return m;
    const base=m.onBeforeCompile, key=m.customProgramCacheKey;
    m.onBeforeCompile=function(sh,r){ if(base) base.call(this,sh,r); sh.uniforms.uThru=T.uThru;
      sh.fragmentShader='uniform float uThru;\n'+sh.fragmentShader.replace('#include <clipping_planes_fragment>',
        'if(uThru>0.5) discard;   // 722: drawn in (3) alone, not in (2a)\n#include <clipping_planes_fragment>'); };
    m.customProgramCacheKey=function(){ return 'amThruNot|'+(key?key.call(this):''); };
    m.userData.amThru=1; m.needsUpdate=true; return m;
  }
  // 722 (Eli, 18/11: "פריט מודגש מוצג שלם דרך הכול כל עוד הוא מודגש"): a line's object shown WHOLE for a while, and back.
  // Its material's own switch — no depth test, drawn in (3) alone — for a material of amLineMat and for the ruler's line
  // (amRulSeg's uWhole); a line made whole from its start (a ring being drawn, a run being dragged) is not touched.
  // A label goes with its line: amLabWhole on it, and the labels are asked again
  function amLineWhole(o,on){
    if(!o) return false; let did=false; on=!!on;
    const mm=o.material?(Array.isArray(o.material)?o.material:[o.material]):[];
    for(const m of mm){ const U=m.userData||{};
      if(U.amWholeU){ if((U.amWholeU.value>0.5)!==on){ U.amWholeU.value=on?1:0; m.depthTest=!on; } did=true; }
      else if(U.amRulLine&&!U.amWhole0&&m.uniforms&&m.uniforms.uWhole){ if((m.uniforms.uWhole.value>0.5)!==on){ m.uniforms.uWhole.value=on?1:0; m.depthTest=!on; } did=true; } }
    if(o.userData&&('amLabPts' in o.userData)&&(o.userData.amLabWhole===true)!==on){ o.userData.amLabWhole=on; amLabKey=''; did=true; }
    return did; }
  // the picture's own law for what stands in front of a line: how many surfaces may — nothing written to depth (a hidden
  // model, a see-through one where there is no two-layer drawing) hides nothing; a see-through model drawn in two layers
  // lets one surface stand in front; an opaque one, none
  function amSeeAllow(M,Rn){
    const m0=Array.isArray(M.material)?M.material[0]:M.material;
    const see=!!(m0&&m0.transparent&&m0.opacity<0.999), gl2=!!(Rn&&Rn.capabilities&&Rn.capabilities.isWebGL2);
    return (!M.visible||!M.parent||!m0)?1e9:(!see?0:(gl2?1:1e9)); }
  // 722 (Eli, 18/11: "נתפסת רק נקודה שנראית"): is a point of a line SEEN — by the law its line is drawn by: a ray from the
  // eye to the point, pulled toward the eye as the line is, and no more surfaces in front than the picture lets. A pick
  // on the screen (by nearness in pixels) asks this of the point it would take
  function amPtSeen(x,y,z){
    let M=null, C=null, Rn=null; try{ M=mesh; C=camera; Rn=renderer; }catch(_){ return true; }
    if(!M||!M.geometry||!C) return true;
    const allow=amSeeAllow(M,Rn); if(allow>=1e9) return true;
    C.updateMatrixWorld();
    const e=C.matrixWorld.elements, rc=amPtSeen.rc||(amPtSeen.rc=new THREE.Raycaster()), O=rc.ray.origin.set(e[12],e[13],e[14]), D=rc.ray.direction;
    D.set(x-O.x,y-O.y,z-O.z); const d=D.length(); if(!(d>1e-9)) return true;
    D.multiplyScalar(1/d); rc.near=0; rc.far=Math.max(d-AM_LINE_U.uAmPull.value,0.5*d);
    rc.firstHitOnly=(allow===0&&!((typeof amCropOn==='function')&&amCropOn().length));
    return rc.intersectObject(M,false).length<=allow; }
  // a straight line from a to b ([x,y,z]) as points no farther apart than AM_LINE_STEP — as many as its length asks for
  function amLinePts(a,b){
    const L=Math.hypot(b[0]-a[0],b[1]-a[1],b[2]-a[2]), n=(L>0&&isFinite(L))?Math.max(1,Math.ceil(L/AM_LINE_STEP)):1, P=[];
    for(let i=0;i<=n;i++){ const t=i/n; P.push(new THREE.Vector3(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t,a[2]+(b[2]-a[2])*t)); }
    return P;
  }
  // a label and the points of its line ([x,y,z], in the model's coordinates); no points = always seen
  var AM_LABS=[], amLabKey='', amLabRc=null;
  function amLabLine(sp,pts){
    sp.userData.amLabPts=(pts&&pts.length)?pts:null; sp.material.visible=true;
    amThruNot(sp.material);                 // a label is not drawn in (2a)
    // 722 (Eli, 18/11): a label that is not seen is not picked either — whatever asks (a press on a tag, a hover)
    if(!sp.userData.amLabRay){ const r0=sp.raycast; sp.raycast=function(rc,hits){ if(this.material&&this.material.visible) r0.call(this,rc,hits); }; sp.userData.amLabRay=1; }
    AM_LABS.push(sp); amLabKey=''; return sp;
  }
  // before every picture (rescaleFixed): asked again only when the eye moved, the labels were built again, the model
  // turned see-through or opaque, or a display crop changed
  function amLabSee(){
    if(!AM_LABS.length) return;
    let M=null, C=null, Rn=null; try{ M=mesh; C=camera; Rn=renderer; }catch(_){ return; }   // not before the screen has its model
    if(!M||!M.geometry||!C) return;
    let w=0; for(let i=0;i<AM_LABS.length;i++){ const s=AM_LABS[i]; if(s.parent) AM_LABS[w++]=s; } AM_LABS.length=w;
    if(!w) return;
    const allow=amSeeAllow(M,Rn);            // the picture's own law
    C.updateMatrixWorld();
    const e=C.matrixWorld.elements, D0=AM_LINE_U.uAmPull.value;
    let key=allow+'|'+w+'|'+D0+'|'+((typeof amCropRev!=='undefined')?amCropRev:0); for(let i=0;i<16;i++) key+='|'+e[i];
    if(key===amLabKey) return; amLabKey=key;
    const rc=amLabRc||(amLabRc=new THREE.Raycaster()), O=rc.ray.origin.set(e[12],e[13],e[14]), D=rc.ray.direction;
    rc.near=0;
    // in an opaque model one hit is the answer: the ray stops at its first (three-mesh-bvh). Not while a display crop is
    // on (721): what a crop hides is dropped from the list of ALL the hits, and the first may be one of those
    rc.firstHitOnly=(allow===0&&!((typeof amCropOn==='function')&&amCropOn().length));
    const V=amLabSee.v||(amLabSee.v=new THREE.Vector3());
    for(let i=0;i<w;i++){ const s=AM_LABS[i], P=s.userData.amLabPts; let seen=!P||allow>=1e9||s.userData.amLabWhole===true;   // whole: its line is highlighted
      // a label that is not on the screen is not asked — it is asked when the eye moves, and the eye moves to bring it in
      // (its place from the object itself: a label just built has no world matrix yet)
      if(!seen){ s.getWorldPosition(V).project(C); if(!(V.z<=1&&Math.abs(V.x)<=1.3&&Math.abs(V.y)<=1.3)) continue; }
      if(!seen){ const n=P.length, k0=(s.userData.amLabAt||0)%n;              // the point that was seen last is asked first
        for(let j=0;j<n&&!seen;j++){ const k=(k0+j)%n, p=P[k];
          D.set(p[0]-O.x,p[1]-O.y,p[2]-O.z); const d=D.length(); if(!(d>1e-9)){ seen=true; break; }
          D.multiplyScalar(1/d); rc.far=Math.max(d-D0,0.5*d);
          if(rc.intersectObject(M,false).length<=allow){ seen=true; s.userData.amLabAt=k; } } }
      if(s.material.visible!==seen) s.material.visible=seen; }
  }
  /* 25/09 · THE RULER'S LINE, WITH A WIDTH AND A DASH (Eli: "גם עיצוב (שיהפוך למקווקוו) וגם
     גלגלת רוחב קו, כמו לסרט המדידה"). WebGL draws a THREE.Line one pixel wide and ignores any
     other width, so each segment is drawn as a STRIP: four corners, which the vertex shader
     pushes apart across the segment ON THE SCREEN by the layer's width in screen pixels —
     the "fixed on the screen at every zoom" the ruler's stations and tags have kept since 250
     (Eli's choice ב). The width is measured against the canvas as laid out, so a snapshot
     rendered into a larger buffer keeps the line in the same proportion as on the screen.
     The dash is cut by the distance ALONG the segment in model units — the 302 definition,
     unchanged: a dash of 1.2% of the model's radius, a gap of 3·design times that. */
  const AM_RUL_VS=[
    'attribute vec3 aA; attribute vec3 aB; attribute float aU;',
    'uniform vec2 uRes; uniform float uWidth; uniform float uAmPull;',
    'varying float vDist;',
    'void amTrim(const in vec4 s, inout vec4 e){',
    '  float a=projectionMatrix[2][2], b=projectionMatrix[3][2];',
    '  float nz=-0.5*b/a; float al=(nz-s.z)/(e.z-s.z); e.xyz=mix(s.xyz,e.xyz,al); }',
    'void main(){',
    '  vec4 s=modelViewMatrix*vec4(aA,1.0), e=modelViewMatrix*vec4(aB,1.0);',
    '  if(projectionMatrix[2][3]==-1.0){',          // perspective: an end behind the eye is cut back to it
    '    if(s.z<0.0&&e.z>=0.0) amTrim(s,e); else if(e.z<0.0&&s.z>=0.0) amTrim(e,s);',
    '    float ls=length(s.xyz), le=length(e.xyz);',          // 722: each end pulled toward the eye, never more than half the way
    '    s.xyz*=max(ls-uAmPull,0.5*ls)/max(ls,1e-6); e.xyz*=max(le-uAmPull,0.5*le)/max(le,1e-6); }',
    '  vec4 cs=projectionMatrix*s, ce=projectionMatrix*e;',
    '  float asp=uRes.x/max(uRes.y,1.0);',
    '  vec2 d=ce.xy/ce.w-cs.xy/cs.w; d.x*=asp;',
    '  float L=length(d); d=(L>1e-9)?d/L:vec2(1.0,0.0);',
    '  vec2 off=vec2(-d.y,d.x); off.x/=asp; off*=uWidth/max(uRes.y,1.0);',
    '  vec4 c=(position.x<0.5)?cs:ce;',
    '  c.xy+=off*position.y*c.w;',
    '  gl_Position=c;',
    '  vDist=aU+((position.x<0.5)?0.0:distance(aA,aB));',          // 722: aU — where this piece begins along the line
    '}'].join('\n');
  const AM_RUL_FS=[
    'uniform vec3 diffuse; uniform float opacity; uniform float uDash; uniform float uGap;',
    'uniform sampler2D tD1; uniform vec2 uBuf; uniform float uEps; uniform float uThru; uniform float uWhole;',
    'varying float vDist;',
    'void main(){',
    '  if(uThru>0.5&&(uWhole>0.5||gl_FragCoord.z<=texture2D(tD1,gl_FragCoord.xy/uBuf).x+uEps)) discard;',   // 715 · 722: (2a) draws only what is behind the nearest
    '  if(uGap>0.0&&mod(vDist,uDash+uGap)>uDash) discard;',
    '  gl_FragColor=vec4(diffuse,opacity);',
    '  #include <colorspace_fragment>',
    '}'].join('\n');
  const AM_RUL_W0=2;                        // pixels: a new ruler layer, and a sheet without one
  const AM_RUL_WMAX=10;
  function amRulWOf(T){const w=+((T&&T.w)||AM_RUL_W0); return Math.min(AM_RUL_WMAX,Math.max(1,w));}
  // the side bar's one slider, read as a width in pixels on a ruler layer (1..10)
  function amRulWFromSlider(v,mn,mx){return Math.max(1,Math.min(AM_RUL_WMAX,
    Math.round(1+(v-mn)/Math.max(1,mx-mn)*(AM_RUL_WMAX-1))));}
  function amRulWToSlider(w,mn,mx){return Math.round(mn+(w-1)/(AM_RUL_WMAX-1)*(mx-mn));}
  const _amRulRes=new THREE.Vector2();
  function amRulSeg(A,B,col,op,wPx,whole){
    const g=new THREE.BufferGeometry();
    // x: which end (0 = A, 1 = B), y: which side of the line; the ends themselves ride in aA/aB.
    // 722: the line is a row of pieces no longer than AM_LINE_STEP, each with its own two ends — the pull toward the eye
    // is of the ends, and a long piece is pulled far less in its middle; aU is where a piece begins along the line (the dash)
    const L=Math.hypot(B.x-A.x,B.y-A.y,B.z-A.z), n=(L>0&&isFinite(L))?Math.max(1,Math.ceil(L/AM_LINE_STEP)):1;
    const P=new Float32Array(n*12), aA=new Float32Array(n*12), aB=new Float32Array(n*12), aU=new Float32Array(n*4), I=[];
    for(let i=0;i<n;i++){ const t0=i/n, t1=(i+1)/n, o=i*12;
      const ax=A.x+(B.x-A.x)*t0, ay=A.y+(B.y-A.y)*t0, az=A.z+(B.z-A.z)*t0, bx=A.x+(B.x-A.x)*t1, by=A.y+(B.y-A.y)*t1, bz=A.z+(B.z-A.z)*t1;
      P.set([0,1,0, 0,-1,0, 1,1,0, 1,-1,0],o);
      for(let k=0;k<4;k++){ aA[o+k*3]=ax; aA[o+k*3+1]=ay; aA[o+k*3+2]=az; aB[o+k*3]=bx; aB[o+k*3+1]=by; aB[o+k*3+2]=bz; aU[i*4+k]=L*t0; }
      const v=i*4; I.push(v,v+2,v+1, v+2,v+3,v+1); }
    g.setAttribute('position',new THREE.BufferAttribute(P,3));
    g.setAttribute('aA',new THREE.BufferAttribute(aA,3));
    g.setAttribute('aB',new THREE.BufferAttribute(aB,3));
    g.setAttribute('aU',new THREE.BufferAttribute(aU,1));
    g.setIndex(I);
    if(!AM_THRU.uRes.value) AM_THRU.uRes.value=new THREE.Vector2(1,1);
    // 722: tested for depth and pulled toward the eye, as a polygon's lines are (amLineDepth); `whole` — a run being
    // dragged — over everything, as it was. In a see-through model: behind the nearest in (2a), in front of it in (3)
    const u={diffuse:{value:new THREE.Color(col)},opacity:{value:(typeof op==='number')?op:1},
             uRes:{value:new THREE.Vector2(1,1)},uWidth:{value:wPx||AM_RUL_W0},
             uDash:{value:1},uGap:{value:0},
             uAmPull:whole?{value:0}:AM_LINE_U.uAmPull, uWhole:{value:whole?1:0},
             tD1:AM_THRU.tD1, uBuf:AM_THRU.uRes, uEps:AM_THRU.uEps, uThru:AM_THRU.uThru};
    const mat=new THREE.ShaderMaterial({uniforms:u,vertexShader:AM_RUL_VS,fragmentShader:AM_RUL_FS,
                                        transparent:true,depthTest:!whole,depthWrite:false,
                                        side:THREE.DoubleSide});
    mat.userData.amRulLine=1; if(whole) mat.userData.amWhole0=1;   // amLineWhole: its switch is uWhole; made whole — not switched
    // the names every other overlay answers to, so the gold highlight and the opacity
    // wheels reach this line exactly as they reached the old one
    mat.color=u.diffuse.value;
    mat.userData.amCropPos='(position.x<0.5)?aA:aB';   // 721: the line's point in the model, for a display crop — the end the corner belongs to
    Object.defineProperty(mat,'opacity',{get(){return u.opacity.value;},
                                         set(v){u.opacity.value=v;},configurable:true});
    const m=new THREE.Mesh(g,mat);
    m.frustumCulled=false;                  // its positions are corner codes, not places
    m.raycast=function(){};                 // nor a surface to be hit
    m.userData.amRulLine=true; m.userData.col=new THREE.Color(col);
    mat.userData.amThru=1;                  // 722: its part in (2a) is in its own shader — amThru(o) leaves it
    m.onBeforeRender=function(r){
      r.getSize(_amRulRes);
      const cw=(r.domElement&&r.domElement.clientWidth)||_amRulRes.x;
      const ch=(r.domElement&&r.domElement.clientHeight)||_amRulRes.y;
      u.uRes.value.set(cw,ch);
    };
    m.renderOrder=999;
    return m;
  }
  // the dash, in model units (302): unit = 1.2% of the model's radius; design 0 = solid
  function amRulSegStyle(m,wPx,design,radius){
    if(!m||!m.material||!m.material.uniforms) return;
    const u=m.material.uniforms, d=(typeof design==='number')?design:0;
    const unit=Math.max(1e-6,(radius||1)*0.012);
    u.uWidth.value=wPx||AM_RUL_W0;
    u.uDash.value=unit; u.uGap.value=(d>0.005)?unit*3*d:0;
  }
  const rulTypes=[]; let activeR=-1, rSeq=0, rpSeq=0;
  const rulPts=[];                 // {id, t, x, y, z}
  const rulSegs=[];                // {t, a, b}  — ids, undirected
  let rulLast=null;
  // `w`: the line's width in pixels (25/09); the design (the dash) is absent = solid
  function mkRulType(name,hex){const U=amLayerIdsUsed(rulTypes); let id; do{ id='r'+(rSeq++); }while(U.has(id));   // 595
    const T={id:id,name:name,hex:hex,op:1.0,w:AM_RUL_W0};
    rulTypes.push(T);return T;}
  const SCREEN_FIXED=[];
  const RUL_PT_K=0.006, RUL_LAB_K=0.040;
  const rulGroup=new THREE.Group(); scene.add(rulGroup);
  function rulPtById(id){for(const q of rulPts) if(q.id===id) return q; return null;}
  function rulRuns(tid){
    const idx=new Map(), pts=[];
    for(const q of rulPts) if(q.t===tid){ idx.set(q.id,pts.length); pts.push(q); }
    const par=pts.map((_,i)=>i);
    const find=i=>{while(par[i]!==i){par[i]=par[par[i]];i=par[i];}return i;};
    const segs=[];
    for(const g of rulSegs){
      if(g.t!==tid) continue;
      const a=idx.get(g.a), b=idx.get(g.b);
      if(a===undefined||b===undefined) continue;
      segs.push([a,b]); const ra=find(a), rb=find(b); if(ra!==rb) par[ra]=rb;
    }
    const byRoot=new Map();
    for(let i=0;i<pts.length;i++){
      const r=find(i);
      if(!byRoot.has(r)) byRoot.set(r,{pts:[],len:0});
      byRoot.get(r).pts.push(pts[i]);
    }
    for(const [a,b] of segs){
      const g=byRoot.get(find(a)); const A=pts[a], B=pts[b];
      g.len+=Math.hypot(A.x-B.x,A.y-B.y,A.z-B.z);
    }
    // numbered in a stable order — by the lowest point id in each run, so a run keeps its
    // number as others are added or removed. A number that moves is a number in a report.
    const runs=[...byRoot.values()];
    for(const g of runs) g.first=Math.min(...g.pts.map(q=>q.id));
    runs.sort((x,y)=>x.first-y.first);
    runs.forEach((g,i)=>{ g.n=i+1;
      let cx=0,cy=0,cz=0; for(const q of g.pts){cx+=q.x;cy+=q.y;cz+=q.z;}
      g.c={x:cx/g.pts.length,y:cy/g.pts.length,z:cz/g.pts.length}; });
    return runs;
  }
  function rulTag(txt,hex){
    const c=document.createElement('canvas'); const pad=24;
    // 265: the tag is Hebrew and reads from the RIGHT — the number, then the value, then
    // the unit. A canvas lays text out left-to-right unless told otherwise, which put the
    // number on the wrong end. The mark sets the base direction for what follows it, and
    // `direction` does the same where the property is honoured.
    txt='‏'+txt;
    const tmp=c.getContext('2d'); tmp.direction='rtl';
    tmp.font='bold 54px system-ui, Arial, sans-serif';
    const w=Math.ceil(tmp.measureText(txt).width)+pad*2;
    c.width=w; c.height=108;
    const x=c.getContext('2d'); x.direction='rtl';
    x.fillStyle='rgba(20,18,16,0.92)'; x.strokeStyle=hex||'#b8934a'; x.lineWidth=6;
    const rr=18; x.beginPath();
    x.moveTo(rr,3); x.arcTo(w-3,3,w-3,105,rr); x.arcTo(w-3,105,3,105,rr);
    x.arcTo(3,105,3,3,rr); x.arcTo(3,3,w-3,3,rr); x.closePath(); x.fill(); x.stroke();
    x.font='bold 54px system-ui, Arial, sans-serif'; x.fillStyle='#f0e6d2';
    x.textAlign='center'; x.textBaseline='middle'; x.fillText(txt,w/2,58);
    const t=new THREE.CanvasTexture(c); t.anisotropy=4;
    const sp=new THREE.Sprite(new THREE.SpriteMaterial({map:t,transparent:true,
                                                        depthTest:false,depthWrite:false}));
    sp.userData.aspect=w/108;                 // so the tag never comes out squashed
    sp.renderOrder=1000; return sp;
  }
  function rulRebuild(){
    for(const o of amGroupOut(rulGroup)){
      if(o.geometry&&o.geometry!==amPtBall.g)o.geometry.dispose();
      if(o.material){if(o.material.map)o.material.map.dispose();o.material.dispose();}
    }
    rulGroup.userData.amThru=true;      // 722: in a see-through model the whole group is drawn in (2a) once (amSeeRender)
    let _grab=null; try{ _grab=amGrab; }catch(_){}   // 722: what is being dragged
    for(const T of rulTypes){
      // 711 (Eli, 14/11: "אורך מדידות סרגל לא מתעדכן מעצמו בשורה השכבות, אלא רק אחרי לחיצה על השכבה"): the layer's
      // total on its chip follows every rebuild — a point placed, dropped, dragged, taken back or brought forward, a
      // sheet loaded — and not only the next building of the chips. A hidden layer too: measured, not drawn.
      const _runs=rulRuns(T.id), _rA=document.getElementById('rA_'+T.id);
      if(_rA){ let tot=0; for(const g of _runs) tot+=g.len; _rA.textContent=amS(tot).toFixed(2); }
      if(T.hid) continue;                         // 9: hidden — measured, not drawn
      const col=new THREE.Color(T.hex||'#b8934a');
      // the ruler layer's opacity, as in the viewer and the report screen (302); the tag
      // with the length stays opaque
      const _op=(typeof T.op==='number')?T.op:1;
      // ALWAYS in the transparent pass, even at 100% (24/09): an opaque overlay is drawn in the
      // opaque pass, BEFORE the transparent model and layers, which then paint over it — the
      // ruler vanished at 100% and came back at 99% (Eli).
      // 722: the ruler as a polygon's lines — tested for depth, pulled 20 cm toward the eye (amLineMat, amRulSeg); the
      // run whose point is being dragged is drawn whole, over everything, until the point is let go
      const _gid=(_grab&&_grab.kind==='rul')?_grab.id:null, _wh=new Set();
      if(_gid!==null) for(const run of _runs) if(run.pts.some(x=>x.id===_gid)) for(const x of run.pts) _wh.add(x.id);
      const _lm=()=>({color:col,depthTest:false,transparent:true,opacity:_op});
      for(const q of rulPts){
        if(q.t!==T.id) continue;
        const m=new THREE.Mesh(amPtBall(),
          amLineMat(new THREE.MeshBasicMaterial(_lm()),_wh.has(q.id)));
        m.position.set(q.x,q.y,q.z); m.renderOrder=999;
        rulGroup.add(m); keepOnScreen(m,RUL_PT_K);
      }
      // 25/09: a strip of the layer's width in pixels, dashed by its design (302)
      const _w=amRulWOf(T);
      for(const g of rulSegs){
        if(g.t!==T.id) continue;
        const A=rulPtById(g.a), B=rulPtById(g.b); if(!A||!B) continue;
        const ln=amRulSeg(A,B,col,_op,_w,_wh.has(g.a));
        amRulSegStyle(ln,_w,T.design,bs.radius);
        rulGroup.add(ln);
      }
      // one tag per run, at its centroid: "3 : 4.67 מ'" — the number and the sum, which is
      // what the report prints too, so the model and the table cannot disagree
      for(const run of _runs){
        const sp=rulTag(amS(run.len).toFixed(2)+' מ\u05f3', T.hex);   // 373: the reading, without the report's number
        sp.userData.amTag={kind:'rul', t:T.id, ids:run.pts.map(x=>x.id)};   // 321: the run, by its tag
        sp.position.set(run.c.x,run.c.y,run.c.z);
        // 722 (Eli, 17/11): the label goes with its line — seen when one of the run's points, or the middle of one of its
        // segments, is (amLabSee); the label of a run being dragged stays
        { let tp=null;
          if(!run.pts.some(x=>_wh.has(x.id))){ const ids=new Set(run.pts.map(x=>x.id)); tp=run.pts.map(x=>[x.x,x.y,x.z]);
            for(const g of rulSegs){ if(g.t!==T.id||!ids.has(g.a)) continue; const A=rulPtById(g.a), B=rulPtById(g.b);
              if(A&&B) tp.push([(A.x+B.x)/2,(A.y+B.y)/2,(A.z+B.z)/2]); } }
          amLabLine(sp,tp); }
        rulGroup.add(sp); keepOnScreen(sp,RUL_LAB_K);
      }
    }
    rescaleFixed(); invalidate();
  }
  /* 256 — Ctrl+Z takes back the LAST POINT, in both tools. Until now the only way back
     from a misplaced point was to finish the shape and delete the whole thing. The stack
     is the drawing itself: the ruler drops the point it last placed together with the
     segment that reached it, and steps the chain back to where that segment came from.
     526 (13/10): in the core — the iPad's keyboard called these two, and only the measurement screen had them */
  function rulUndoPoint(){
    if(!rulPts.length) return false;
    // 812: the last point of the OPEN chain — out of the drawing and of the chain, no step (the chain is one when it ends),
    // kept for Ctrl+Y; a point from before the chain goes as it did (a step, RD)
    if(rulLast!==null&&amRulChain.pts.length){
      const q=amRulChain.pts[amRulChain.pts.length-1][1];
      if(q.id===rulLast){
        const gone={pts:[],segs:[]}; let back=null;
        for(let k=0;k<rulPts.length;k++) if(rulPts[k]===q) gone.pts.push([k,q]);
        for(let k=0;k<rulSegs.length;k++){ const g=rulSegs[k]; if(g.a===q.id||g.b===q.id){ gone.segs.push([k,g]); back=(g.a===q.id)?g.b:g.a; } }
        amRulOut(gone);
        amRulChain.pts.pop(); amRulChain.segs=amRulChain.segs.filter(x=>rulSegs.indexOf(x[1])>=0);
        amPtRedo.push({k:'rul', q:q, segs:gone.segs.map(x=>x[1]), back:back});
        rulLast=(back!==null&&rulPtById(back))?back:null;
        if(typeof updateHB==='function') updateHB();
        return true; } }
    const tid=(activeR>=0&&rulTypes[activeR])?rulTypes[activeR].id:null;
    let last=null;
    for(const q of rulPts) if((!tid||q.t===tid)&&(last===null||q.id>last.id)) last=q;
    if(!last) return false;
    let back=null;
    for(const g of rulSegs){
      if(g.a===last.id) back=g.b; else if(g.b===last.id) back=g.a; else continue;
    }
    rulDropPoints([last.id]);
    rulLast=(back!==null&&rulPtById(back))?back:null;   // the chain continues from there
    return true;
  }    // 526
  function rulPointAt(e){
    const r=el.getBoundingClientRect(), px=e.clientX-r.left, py=e.clientY-r.top;
    const hw=r.width/2, hh=r.height/2, v=new THREE.Vector3();
    let best=null, bd=14;                       // pixels; the same feel as the hole picking
    for(const q of rulPts){
      if(activeR>=0 && q.t!==rulTypes[activeR].id) continue;
      if(typeof amCropHides==='function'&&amCropHides(q.x,q.y,q.z)) continue;   // 721
      v.set(q.x,q.y,q.z).project(camera);
      if(v.z<-1||v.z>1) continue;
      const d=Math.hypot((v.x+1)*hw-px,(1-v.y)*hh-py);
      if(d<bd&&amPtSeen(q.x,q.y,q.z)){bd=d;best=q;}   // 722 (Eli, 18/11): only a point that is seen is taken
    }
    return best;
  }
  function rulAt(e){
    if(activeR<0) return;
    const tid=rulTypes[activeR].id;
    if(rulLast===null) amRulCommit();            // 812: a chain begins — the one before (ended some other way) is a step
    amPtRedo.length=0;
    const hitPt=rulPointAt(e);
    if(hitPt){                                   // continue from a point already placed
      if(rulLast!==null && rulLast!==hitPt.id){ const g={t:tid,a:rulLast,b:hitPt.id}; rulSegs.push(g); amRulChain.segs.push([rulSegs.length-1,g]); }
      rulLast=hitPt.id; rulRebuild(); markUnexported(true); return;   // 1069r: a segment to a point placed — a change too
    }
    const r=el.getBoundingClientRect();
    const ndc=new THREE.Vector2(((e.clientX-r.left)/r.width)*2-1,
                                -((e.clientY-r.top)/r.height)*2+1);
    ray.setFromCamera(ndc,camera);
    const hit=ray.intersectObject(mesh,false);
    if(!hit.length){ rulEnd(); return; }         // a click in the air closes the chain
    const q={id:++rpSeq,t:tid,x:hit[0].point.x,y:hit[0].point.y,z:hit[0].point.z};
    rulPts.push(q); amRulChain.pts.push([rulPts.length-1,q]);
    if(rulLast!==null){ const g={t:tid,a:rulLast,b:q.id}; rulSegs.push(g); amRulChain.segs.push([rulSegs.length-1,g]); }
    rulLast=q.id; rulRebuild();
    markUnexported(true);                        // 1069r: a point is a change of the work now, before its chain is a step
  }
  function rulEnd(){ if(rulLast!==null){ rulLast=null; invalidate(); } amRulCommit(); amPtRedo.length=0; }
  function rulAsk(run,onRun,onPoint){
    const wrap=document.createElement('div');
    wrap.style.cssText='position:fixed;inset:0;background:rgba(0,0,0,.6);z-index:80;'
      +'display:flex;align-items:center;justify-content:center;direction:rtl';
    const box=document.createElement('div');
    box.style.cssText='background:#141210;border:2px solid #6b5a33;border-radius:2px;'
      +'padding:22px 26px;color:#d8cdb8;font:15px system-ui,Arial,sans-serif;max-width:420px;'
      +'box-shadow:inset 0 0 0 3px #141210, inset 0 0 0 4px rgba(184,147,74,.45)';
    const q=document.createElement('div');
    q.style.cssText='margin-bottom:16px;line-height:1.7';
    q.textContent='הנקודה שייכת לרצף '+run.n+' — '+run.pts.length+' נקודות, '
      +amS(run.len).toFixed(2)+' מ\u05f3. מה למחוק?';
    const row=document.createElement('div');
    row.style.cssText='display:flex;gap:8px;justify-content:flex-start';
    const mk=(txt,fn,primary)=>{
      const b=document.createElement('button');
      b.textContent=txt;
      b.style.cssText='background:'+(primary?'#b8934a':'#232019')+';color:'
        +(primary?'#161310':'#d8cdb8')+';border:1px solid #6b5a33;border-radius:2px;'
        +'padding:8px 14px;font-size:14px;cursor:pointer';
      b.onclick=()=>{askClose();fn&&fn();};
      return b;};
    function askClose(){window.removeEventListener('keydown',askEsc,true);wrap.remove();}
    function askEsc(e){if((e.key||'')==='Escape'){e.preventDefault();e.stopPropagation();askClose();}}
    window.addEventListener('keydown',askEsc,true);
    wrap.onclick=e=>{if(e.target===wrap)askClose();};      // clicking away backs out too
    row.appendChild(mk('הנקודה בלבד',onPoint,true));
    row.appendChild(mk('הרצף כולו',onRun,false));
    row.appendChild(mk('ביטול',null,false));
    box.appendChild(q);box.appendChild(row);wrap.appendChild(box);
    document.body.appendChild(wrap);
  }
  // 321 (27/09): an erasure is in the history — Ctrl+Z puts the points and their segments
  // back in their places (a run keeps its number: it is numbered by its lowest point id)
  function rulDropPoints(ids){
    const kill=new Set(ids), gone={pts:[],segs:[]};
    for(let k=0;k<rulPts.length;k++) if(kill.has(rulPts[k].id)) gone.pts.push([k,rulPts[k]]);
    for(let k=0;k<rulSegs.length;k++)
      if(kill.has(rulSegs[k].a)||kill.has(rulSegs[k].b)) gone.segs.push([k,rulSegs[k]]);
    if(!gone.pts.length&&!gone.segs.length) return;
    amRulOut(gone);
    undoStack.push([['RD',gone]]); redoStack.length=0; updateHB();
  }
  function amRulOut(g){
    const P=new Set(g.pts.map(x=>x[1])), S=new Set(g.segs.map(x=>x[1]));
    for(let k=rulPts.length-1;k>=0;k--) if(P.has(rulPts[k])) rulPts.splice(k,1);
    for(let k=rulSegs.length-1;k>=0;k--) if(S.has(rulSegs[k])) rulSegs.splice(k,1);
    if(rulLast!==null&&g.pts.some(x=>x[1].id===rulLast)) rulLast=null;
    rulRebuild(); markDirty();
  }
  function amRulIn(g){
    for(const [k,q] of g.pts) rulPts.splice(Math.min(k,rulPts.length),0,q);
    for(const [k,q] of g.segs) rulSegs.splice(Math.min(k,rulSegs.length),0,q);
    rulRebuild(); markDirty();
  }
  // a click on a run's tag, or a ring's, with the eraser: the whole of it, no question —
  // the tag IS the run (Eli: "delete a ruler run or a polygon by clicking its label too")
  const _amTagRay=new THREE.Raycaster();
  function amTagAt(e,kind){
    const r=el.getBoundingClientRect();
    _amTagRay.setFromCamera(new THREE.Vector2(((e.clientX-r.left)/r.width)*2-1,-((e.clientY-r.top)/r.height)*2+1),camera);
    const tags=[];
    for(const g of [rulGroup,polyGroup,smGroup,tagGroup]) for(const o of g.children)
      if(o.isSprite&&o.visible&&o.userData.amTag&&o.userData.amTag.kind===kind) tags.push(o);
    const hit=_amTagRay.intersectObjects(tags,false);
    return hit.length?hit[0].object.userData.amTag:null;
  }
  // 373: the ring under the cursor, by its own fill (a ring has no label here any more)
  function amRingAt(e){
    const r=el.getBoundingClientRect();
    _amTagRay.setFromCamera(new THREE.Vector2(((e.clientX-r.left)/r.width)*2-1,-((e.clientY-r.top)/r.height)*2+1),camera);
    const fills=polyGroup.children.filter(o=>o.isMesh&&o.visible&&o.userData.ring&&(activeT<0||!types[activeT]||o.userData.smAt===types[activeT].id));
    const h=_amTagRay.intersectObjects(fills,false); if(!h.length) return null;
    // a press on one of its points is the point's (the eraser asks: the point or the ring, 252)
    const R=h[0].object.userData.ring, v=new THREE.Vector3();
    for(const q of R.pts){ if(typeof amCropHides==='function'&&amCropHides(q[0],q[1],q[2])) continue;   // 721
      v.set(q[0],q[1],q[2]).project(camera);
      if(Math.hypot((v.x+1)*r.width/2-(e.clientX-r.left),(1-v.y)*r.height/2-(e.clientY-r.top))<14&&amPtSeen(q[0],q[1],q[2])) return null; }   // 722: a point that is seen
    return R;
  }
  function amTagErase(e){
    if(activeKind==='rul'){ const t=amTagAt(e,'rul');
      if(!t||(activeR>=0&&t.t!==rulTypes[activeR].id)) return false;
      rulDropPoints(t.ids); return true; }
    if(activeKind==='area'&&areaTool===AM_POLY){ const R=amRingAt(e);      // 373: inside the ring, not on a label
      if(!R) return false; const i=polys.indexOf(R); if(i<0) return false;
      amPolyOut(i); return true; }
    // 373: a smoothed region is erased by parts, as a painted one (Eli) — no whole-region click
    if(activeKind==='tag'){ const t=amTagAt(e,'tag');                             // 332: the tag, whole
      if(!t||(activeG>=0&&t.g.t!==tagTypes[activeG].id)) return false; tagDel(t.g); return true; }
    return false;
  }
  function amPolyOut(i){
    const ring=polys[i]; polys.splice(i,1); polyRebuild(); markDirty();
    undoStack.push([['PD',{i:i,ring:ring}]]); redoStack.length=0; updateHB(); updateArea();
  }
  function rulEraseAt(e){
    const q=rulPointAt(e); if(!q) return;
    const run=rulRuns(q.t).find(g=>g.pts.some(x=>x.id===q.id));
    if(!run){ rulDropPoints([q.id]); return; }
    // a run of one point has nothing to ask about — both answers are the same deletion
    if(run.pts.length<=1){ rulDropPoints([q.id]); return; }
    rulAsk(run,
           ()=>rulDropPoints(run.pts.map(x=>x.id)),
           ()=>rulDropPoints([q.id]));
  }
  function keepOnScreen(obj,k,tag){SCREEN_FIXED.push({obj:obj,k:k,tag:!!tag});return obj;}
  function forgetOnScreen(obj){for(let i=SCREEN_FIXED.length-1;i>=0;i--)
    if(SCREEN_FIXED[i].obj===obj) SCREEN_FIXED.splice(i,1);}
  // 1163 (16/12: hundreds of polygons took 5.8 GB of the graphics process — a ball and a line of its own for every point,
  // ~150 KB each, of a content of 7): every point of the polygons and of the ruler is drawn from ONE ball, which is never
  // disposed of; a group that is built again is emptied in one pass, not a search of both lists for every object
  function amPtBall(){ return amPtBall.g||(amPtBall.g=new THREE.SphereGeometry(1,14,10)); }
  function amGroupOut(G){ const out=G.children.slice(), S=new Set(out); let n=0;
    for(const f of SCREEN_FIXED) if(!S.has(f.obj)) SCREEN_FIXED[n++]=f;
    SCREEN_FIXED.length=n; G.children.length=0; for(const o of out) o.parent=null; return out; }
  function rescaleFixed(){
    if(typeof tagRescale==='function') tagRescale();   // 332: the tags keep their own list
    for(const f of SCREEN_FIXED){
      if(!f.obj.parent) continue;            // cleared by clearMeasure
      const d=camera.position.distanceTo(f.obj.position);
      const s=Math.max(1e-6,d*f.k*(f.tag?TAGW.scale:1));
      if(f.obj.isSprite) f.obj.scale.set(f.tag?s*2.37:(s*f.obj.userData.aspect||s*2.37),s,1);   // a tag-wheel label keeps the report's fixed shape; any other label its own
      else f.obj.scale.setScalar(s);
    }
    if(typeof amLabSee==='function') amLabSee();   // 722: a label goes with its line
  }
  /* ---- polygon area (decision 253), the EDITOR'S code, character for character.
     Same discipline as the ruler above and for the same reason: an area whose definition
     differs between the desk and the iPad is two areas. S21 compares the two texts. */
  const polys=[]; let curPoly=null, pSeq=0;
  const polyGroup=new THREE.Group(); scene.add(polyGroup);
  function polyPlane(P){                      // P: [[x,y,z],...]
    let cx=0,cy=0,cz=0; for(const q of P){cx+=q[0];cy+=q[1];cz+=q[2];}
    const n=P.length; cx/=n;cy/=n;cz/=n;
    // Newell's normal: stable on a ring that is not flat, unlike a cross product of two edges
    let nx=0,ny=0,nz=0;
    for(let i=0;i<n;i++){
      const a=P[i], b=P[(i+1)%n];
      nx+=(a[1]-b[1])*(a[2]+b[2]); ny+=(a[2]-b[2])*(a[0]+b[0]); nz+=(a[0]-b[0])*(a[1]+b[1]);
    }
    let l=Math.hypot(nx,ny,nz);
    if(l<1e-12){nx=0;ny=0;nz=1;l=1;}
    nx/=l;ny/=l;nz/=l;
    // any two axes orthogonal to the normal will do; picked off the smallest component so
    // the cross product never collapses
    let ax=Math.abs(nx)<Math.abs(ny)?(Math.abs(nx)<Math.abs(nz)?[1,0,0]:[0,0,1])
                                    :(Math.abs(ny)<Math.abs(nz)?[0,1,0]:[0,0,1]);
    let ux=ay(ax[1]*nz-ax[2]*ny), uy=ay(ax[2]*nx-ax[0]*nz), uz=ay(ax[0]*ny-ax[1]*nx);
    let ul=Math.hypot(ux,uy,uz); ux/=ul;uy/=ul;uz/=ul;
    const vx=ny*uz-nz*uy, vy=nz*ux-nx*uz, vz=nx*uy-ny*ux;
    return {c:[cx,cy,cz], n:[nx,ny,nz], u:[ux,uy,uz], v:[vx,vy,vz]};
  }
  function ay(x){return x;}
  function polyTriangles(P){
    const n=P.length;
    if(n<3) return [];
    const B=polyPlane(P);
    const uv=P.map(q=>{
      const dx=q[0]-B.c[0], dy=q[1]-B.c[1], dz=q[2]-B.c[2];
      return [dx*B.u[0]+dy*B.u[1]+dz*B.u[2], dx*B.v[0]+dy*B.v[1]+dz*B.v[2]];
    });
    let area2=0;
    for(let i=0;i<n;i++){const a=uv[i], b=uv[(i+1)%n]; area2+=a[0]*b[1]-b[0]*a[1];}
    const ord=[...Array(n).keys()]; if(area2<=0) ord.reverse();
    const Q=ord.map(i=>uv[i]), R=ord.map(i=>P[i]);
    const cr=(o,a,b)=>(a[0]-o[0])*(b[1]-o[1])-(a[1]-o[1])*(b[0]-o[0]);
    // two segments cross only if each strictly separates the other's ends; touching at a
    // shared vertex is not a crossing, which is why the endpoint cases are excluded above
    const crosses=(p,q,r,s)=>{
      const d1=cr(r,s,p), d2=cr(r,s,q), d3=cr(p,q,r), d4=cr(p,q,s);
      return ((d1>0)!==(d2>0))&&((d3>0)!==(d4>0))&&d1!==0&&d2!==0&&d3!==0&&d4!==0;
    };
    const inside=p=>{
      let c=false;
      for(let i=0,j=n-1;i<n;j=i++){
        const a=Q[i], b=Q[j];
        if(((a[1]>p[1])!==(b[1]>p[1]))&&(p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0])) c=!c;
      }
      return c;
    };
    // a diagonal may be used only if it stays within the outline: crossing no edge, and with
    // its middle inside. This is what makes the sheet follow the wall into a notch instead of
    // taking the short way across its mouth.
    const okChord=(i,j)=>{
      if(j===i+1||(i===0&&j===n-1)) return true;
      for(let k=0;k<n;k++){
        const k2=(k+1)%n;
        if(k===i||k===j||k2===i||k2===j) continue;
        if(crosses(Q[i],Q[j],Q[k],Q[k2])) return false;
      }
      return inside([(Q[i][0]+Q[j][0])/2,(Q[i][1]+Q[j][1])/2]);
    };
    const ok=[];
    for(let i=0;i<n;i++) ok.push(new Array(n).fill(true));
    for(let i=0;i<n;i++) for(let j=i+2;j<n;j++){const w=okChord(i,j); ok[i][j]=w; ok[j][i]=w;}
    const ar3=(i,j,k)=>{
      const A=R[i], D=R[j], C=R[k];
      const ux=D[0]-A[0], uy=D[1]-A[1], uz=D[2]-A[2];
      const vx=C[0]-A[0], vy=C[1]-A[1], vz=C[2]-A[2];
      return 0.5*Math.hypot(uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx);
    };
    // the classic interval DP: the cheapest triangulation of the piece between i and j,
    // built from the two pieces its last triangle splits it into. O(n^3) on a ring a hand
    // clicked, so a few tens of points at most.
    const solve=strict=>{
      const W=[], M=[];
      for(let i=0;i<n;i++){W.push(new Array(n).fill(0)); M.push(new Array(n).fill(-1));}
      for(let g=2;g<n;g++) for(let i=0;i+g<n;i++){
        const j=i+g;
        if(strict&&!ok[i][j]){W[i][j]=Infinity; continue;}
        let best=Infinity, bm=-1;
        for(let m=i+1;m<j;m++){
          const w=W[i][m]+W[m][j];
          if(!isFinite(w)) continue;
          const t=w+ar3(i,m,j);
          if(t<best){best=t; bm=m;}
        }
        W[i][j]=best; M[i][j]=bm;
      }
      return {W:W,M:M};
    };
    // where the projection folds over itself no diagonal can be validated at all; rather
    // than refuse to measure, the constraint is dropped and the plain minimum is taken
    let S=solve(true);
    if(!isFinite(S.W[0][n-1])) S=solve(false);
    const tris=[], st=[[0,n-1]];
    while(st.length){
      const ij=st.pop(), i=ij[0], j=ij[1];
      if(j<=i+1) continue;
      const m=S.M[i][j];
      if(m<0) continue;
      tris.push([ord[i],ord[m],ord[j]]);
      st.push([i,m]); st.push([m,j]);
    }
    return tris;
  }
  function polyArea(P){
    let s=0;
    for(const [a,b,c] of polyTriangles(P)){
      const A=P[a], B=P[b], C=P[c];
      const ux=B[0]-A[0], uy=B[1]-A[1], uz=B[2]-A[2];
      const vx=C[0]-A[0], vy=C[1]-A[1], vz=C[2]-A[2];
      s+=0.5*Math.hypot(uy*vz-uz*vy, uz*vx-ux*vz, ux*vy-uy*vx);
    }
    return s;
  }
  function polyRecompute(P){ P.area=polyArea(P.pts); }
  /* ---- 329: THE SMOOTHED SURFACE -----------------------------------------------------------
     Eli, 26/09 (approved): a third tool of an area layer, "מוחלק". The brush marks faces; each
     connected region of them is a free COPY — the layer's colour, no texture, not stitched to
     the model — smoothed by its own level (0-10, ten Taubin passes a level; the rim smoothed
     along itself only, so the copy does not shrink in from its edge). Its area is the painted
     area of its faces, measured as every area here is, times what the smoothing did to the
     copy: at level 0 it IS the painted area. The same text runs in the iPad, and the report
     builder computes it again in Python on the same quantized positions (smooth_surface.py),
     which a gate holds to the digit. 335: a sub-face on the brush's line comes in by its cut
     part (Eli, 29/09: "the same brush as the others"). 381 (Eli, 30/09: one stroke came out as
     many numbered regions): the corners weld at 1e-4 and the pieces join by the brush's rule —
     a shared corner, or 8 cm between their edges. 382 (Eli, 30/09): levels 11-20 go on from
     level 10 to the soap film on its rim, reached at 20. */
  const SM_LAMBDA=0.5, SM_MU=-0.5, SM_PASSES=10, SM_WELD=1e-4, SM_CELL=1e-4, SM_MAXLEVEL=20, SM_SOFT=10, SM_MERGE=0.08;
  const SM_INC_EDGE=0.12;   // 494 (2): the longest edge smPiecesInc's reach is counted in; a longer sub-face is asked apart
  const SM_FILM_ROUNDS=8, SM_CG_MAX=20000, SM_CG_TOL=1e-20, SM_EPS=1e-8, SM_WMIN=1e-3, SM_FILM_STOP=1e-7;   // 434: converged — the server solves it
  // 335: a sub-face on the line comes in by its cut part — triangles given in the sub-face's own
  // barycentrics (b1,b2 per corner, rounded as the sheet carries them); the rest come in whole
  function smCorners(P,f,pc){
    const o=f*9, bb=pc&&pc.get(f);
    if(!bb) return [P[o],P[o+1],P[o+2], P[o+3],P[o+4],P[o+5], P[o+6],P[o+7],P[o+8]];
    const out=[];
    for(let i=0;i+1<bb.length;i+=2){ const b1=bb[i], b2=bb[i+1];
      for(let k=0;k<3;k++) out.push(P[o+k]+b1*(P[o+3+k]-P[o+k])+b2*(P[o+6+k]-P[o+k])); }
    return out;
  }
  // the part of a sub-face its cut triangles cover: their area in barycentric space (whole = 1)
  function smFrac(bb){
    let s=0; for(let i=0;i+5<bb.length;i+=6)
      s+=Math.abs((bb[i+2]-bb[i])*(bb[i+5]-bb[i+1])-(bb[i+3]-bb[i+1])*(bb[i+4]-bb[i]));
    return s;
  }
  // the copy as a mesh: its corners welded where they coincide (the first one met is kept; a
  // triangle the weld collapses is dropped, 381); tf: which of the faces each triangle came from
  function smMesh(P,faces,pc){
    const X=[], T=[], tf=[], tq=[], grid=new Map(), w2=SM_WELD*SM_WELD;   // 385: (i,j) a number, then k — the cells a string named
    for(let a=0;a<faces.length;a++){ const C=smCorners(P,faces[a],pc);
      for(let q=0;q+8<C.length;q+=9){ const tri=[];
        for(let c=0;c<3;c++){ const x=C[q+c*3], y=C[q+c*3+1], z=C[q+c*3+2];
          const i=Math.floor(x/SM_CELL), j=Math.floor(y/SM_CELL), k=Math.floor(z/SM_CELL); let id=-1;
          for(let di=-1;di<=1&&id<0;di++) for(let dj=-1;dj<=1&&id<0;dj++) for(let dk=-1;dk<=1&&id<0;dk++){
            const G2=grid.get((i+di+33554432)*67108864+(j+dj+33554432)); const L=G2&&G2.get(k+dk); if(!L) continue;
            for(const v of L){ const dx=X[v*3]-x, dy=X[v*3+1]-y, dz=X[v*3+2]-z;
              if(dx*dx+dy*dy+dz*dz<=w2){ id=v; break; } } }
          if(id<0){ id=X.length/3; X.push(x,y,z); const kk=(i+33554432)*67108864+(j+33554432);
            let G2=grid.get(kk); if(!G2){ G2=new Map(); grid.set(kk,G2); } let L=G2.get(k); if(!L){ L=[]; G2.set(k,L); } L.push(id); }
          tri.push(id); }
        if(tri[0]!==tri[1]&&tri[1]!==tri[2]&&tri[0]!==tri[2]){ T.push(tri[0],tri[1],tri[2]); tf.push(a); tq.push(q/9); } } }   // 435: and which of its triangles
    return {X:Float64Array.from(X), T:Int32Array.from(T), tf:tf, tq:tq};
  }
  // Taubin, uniform weights: a vertex inside moves toward all its neighbours, a vertex on the
  // rim toward its two neighbours ALONG the rim (a pinch — any other count — stays put)
  function smTaubin(X,T,passes){
    const nV=X.length/3, nF=T.length/3, E=new Map();
    for(let f=0;f<nF;f++) for(let c=0;c<3;c++){ const a=T[f*3+c], b=T[f*3+(c+1)%3];
      const k=a<b?a*nV+b:b*nV+a; E.set(k,(E.get(k)||0)+1); }
    const nb=[], bn=[]; for(let v=0;v<nV;v++){ nb.push([]); bn.push([]); }
    for(const [k,c] of E){ const a=Math.floor(k/nV), b=k-a*nV;
      nb[a].push(b); nb[b].push(a); if(c===1){ bn[a].push(b); bn[b].push(a); } }
    // 385: each vertex's list, in the order it was met, in one flat array (the same sums, faster)
    const O=new Int32Array(nV+1), U=[], FX=new Uint8Array(nV);
    for(let v=0;v<nV;v++){ const L=bn[v].length?bn[v]:nb[v]; if(!L.length||(bn[v].length&&bn[v].length!==2)) FX[v]=1; else for(const u of L) U.push(u); O[v+1]=U.length; }
    const UA=Int32Array.from(U);
    let A=Float64Array.from(X), B=new Float64Array(A.length);
    const step=w=>{
      for(let v=0;v<nV;v++){ const o=v*3;
        if(FX[v]){ B[o]=A[o]; B[o+1]=A[o+1]; B[o+2]=A[o+2]; continue; }
        let sx=0, sy=0, sz=0; for(let q=O[v];q<O[v+1];q++){ const u=UA[q]; sx+=A[u*3]; sy+=A[u*3+1]; sz+=A[u*3+2]; }
        const m=1/(O[v+1]-O[v]);
        B[o]=A[o]+w*(sx*m-A[o]); B[o+1]=A[o+1]+w*(sy*m-A[o+1]); B[o+2]=A[o+2]+w*(sz*m-A[o+2]); }
      const t=A; A=B; B=t; };
    for(let i=0;i<passes;i++){ step(SM_LAMBDA); step(SM_MU); }
    return A;
  }
  // 382: the soap film on the copy's rim — the rim (a pinch, a corner of no edge) held, the rest
  // moved to the surface of least area that spans it: Pinkall-Polthier, a few rounds of the
  // cotangent Laplacian of the surface as it is, each solved by conjugate gradients — until a round
  // no longer lowers the area by a part in ten million (385). Every sum runs in one order, the
  // order smooth_surface.sm_film takes it.
  function smFilm(X,T){
    const nV=X.length/3, nF=T.length/3; if(!nV||!nF) return Float64Array.from(X);
    const E=new Map(), ends=[];
    for(let f=0;f<nF;f++) for(let c=0;c<3;c++){ const a=T[f*3+c], b=T[f*3+(c+1)%3], k=a<b?a*nV+b:b*nV+a;
      const q=E.get(k); if(q) q[1]++; else { E.set(k,[ends.length/2,1]); ends.push(a<b?a:b,a<b?b:a); } }
    const nb=[], fixed=new Uint8Array(nV); for(let v=0;v<nV;v++) nb.push([]);
    for(const [k,q] of E){ const e=q[0], a=ends[e*2], b=ends[e*2+1]; nb[a].push(b,e); nb[b].push(a,e);
      if(q[1]===1){ fixed[a]=1; fixed[b]=1; } }
    let K=1; for(const L of nb) if(L.length/2>K) K=L.length/2;
    const NB=new Int32Array(nV*K), EI=new Int32Array(nV*K).fill(-1);
    for(let v=0;v<nV;v++){ const L=nb[v]; for(let q=0;q<K;q++) NB[v*K+q]=v; if(!L.length) fixed[v]=1;
      for(let q=0;q*2<L.length;q++){ NB[v*K+q]=L[q*2]; EI[v*K+q]=L[q*2+1]; } }
    const Fr=new Float64Array(nV); for(let v=0;v<nV;v++) Fr[v]=fixed[v]?0:1;
    const tri=[], eid=[];
    for(let f=0;f<nF;f++) for(let c=0;c<3;c++){ const a=T[f*3+c], b=T[f*3+(c+1)%3], o=T[f*3+(c+2)%3];
      tri.push(a,b,o); eid.push(E.get(a<b?a*nV+b:b*nV+a)[0]); }
    const nE=ends.length/2, WW=new Float64Array(nV*K), d=new Float64Array(nV);
    const dot=(a,b)=>{ let s=0; for(let i=0;i<a.length;i++) s+=a[i]*b[i]; return s; };
    const Am=(p,y)=>{ for(let v=0;v<nV;v++){ let s=d[v]*p[v]; for(let q=0;q<K;q++) s=s-WW[v*K+q]*p[NB[v*K+q]]; y[v]=s*Fr[v]; } };
    const yc=new Float64Array(nV), xf=new Float64Array(nV), bv=new Float64Array(nV), x=new Float64Array(nV),
          r=new Float64Array(nV), p=new Float64Array(nV), Ap=new Float64Array(nV), z=new Float64Array(nV);
    let Y=Float64Array.from(X), aY=smArea(Y,T);
    for(let rd=0;rd<SM_FILM_ROUNDS;rd++){
      const w=new Float64Array(nE);
      for(let i=0;i<eid.length;i++){ const a=tri[i*3]*3, b=tri[i*3+1]*3, o=tri[i*3+2]*3;
        const ux=Y[a]-Y[o], uy=Y[a+1]-Y[o+1], uz=Y[a+2]-Y[o+2], vx=Y[b]-Y[o], vy=Y[b+1]-Y[o+1], vz=Y[b+2]-Y[o+2];
        const cx=uy*vz-uz*vy, cy=uz*vx-ux*vz, cz=ux*vy-uy*vx, cl=Math.sqrt(cx*cx+cy*cy+cz*cz);
        if(cl>0) w[eid[i]]+=0.5*((ux*vx+uy*vy+uz*vz)/cl); }
      for(let v=0;v<nV;v++){ let s=0;
        for(let q=0;q<K;q++){ const e=EI[v*K+q]; WW[v*K+q]=e>=0?(w[e]>SM_WMIN?w[e]:SM_WMIN):0; s=s+WW[v*K+q]; }
        d[v]=s+SM_EPS; }
      const Yn=new Float64Array(nV*3);
      for(let c=0;c<3;c++){
        for(let v=0;v<nV;v++){ yc[v]=Y[v*3+c]; xf[v]=yc[v]*(1-Fr[v]); }
        for(let v=0;v<nV;v++){ let s=SM_EPS*yc[v]; for(let q=0;q<K;q++) s=s+WW[v*K+q]*xf[NB[v*K+q]]; bv[v]=s*Fr[v]; x[v]=yc[v]*Fr[v]; }
        Am(x,Ap); for(let v=0;v<nV;v++){ r[v]=bv[v]-Ap[v]; z[v]=r[v]*Fr[v]/d[v]; p[v]=z[v]; }   // 434: Jacobi
        let rr=dot(r,r), rz=dot(r,z); const bb=dot(bv,bv);
        for(let it=0;it<SM_CG_MAX;it++){
          if(rr<=SM_CG_TOL*bb) break;
          Am(p,Ap); const pAp=dot(p,Ap); if(!(pAp>0)) break;
          const al=rz/pAp;
          for(let v=0;v<nV;v++){ x[v]=x[v]+al*p[v]; r[v]=r[v]-al*Ap[v]; z[v]=r[v]*Fr[v]/d[v]; }
          const rzn=dot(r,z), be=rzn/rz;
          for(let v=0;v<nV;v++) p[v]=z[v]+be*p[v];
          rr=dot(r,r); rz=rzn; }
        for(let v=0;v<nV;v++) Yn[v*3+c]=xf[v]+x[v]; }
      Y=Yn; const aN=smArea(Y,T), gain=aY-aN; aY=aN; if(gain<=SM_FILM_STOP*aN) break; }
    return Y;
  }
  function smArea(X,T){
    let s=0; for(let f=0;f<T.length;f+=3){ const a=T[f]*3, b=T[f+1]*3, c=T[f+2]*3;
      const ux=X[b]-X[a], uy=X[b+1]-X[a+1], uz=X[b+2]-X[a+2], vx=X[c]-X[a], vy=X[c+1]-X[a+1], vz=X[c+2]-X[a+2];
      s+=0.5*Math.sqrt((uy*vz-uz*vy)**2+(uz*vx-ux*vz)**2+(ux*vy-uy*vx)**2); }
    return s;
  }
  // one region: its copy smoothed to its level, and its area — the painted area of its sub-faces
  // (a cut one by its part, 335) times what the smoothing did to the copy. memo (the screen's):
  // the mesh, level 10 and the film of the same marking, kept while the wheel turns
  // 433: a layer's level turns every region at once — each level's copy is kept, and the next one
  // goes on from the nearest kept below it (the same passes, in the same order, as from the start)
  function smTaubinTo(M,lv,memo){ if(!memo) return smTaubin(M.X,M.T,SM_PASSES*lv);
    if(!memo.Xl) memo.Xl=[]; if(memo.Xl[lv]) return memo.Xl[lv];
    let k=lv-1; while(k>0&&!memo.Xl[k]) k--;
    const X=smTaubin(k>0?memo.Xl[k]:M.X,M.T,SM_PASSES*(lv-k)); memo.Xl[lv]=X; if(lv===SM_SOFT) memo.X10=X; return X; }
  function smRegion(P,AREA,faces,level,pc,memo){
    const fs=Array.from(faces).sort((a,b)=>a-b), lv=Math.max(0,Math.min(SM_MAXLEVEL,Math.round(level||0)));
    let painted=0; for(const f of fs){ const bb=pc&&pc.get(f); painted+=bb?AREA[f]*Math.min(1,smFrac(bb)):AREA[f]; }
    const M=(memo&&memo.M)||smMesh(P,fs,pc); if(memo) memo.M=M;
    if(!lv||!fs.length) return {X:M.X, T:M.T, area:painted, painted:painted, level:lv};
    const a0=smArea(M.X,M.T); let Xs;
    if(lv<=SM_SOFT){ Xs=smTaubinTo(M,lv,memo); }
    else { const X10=smTaubinTo(M,SM_SOFT,memo), F=(memo&&memo.F)||smFilm(X10,M.T);
      if(memo){ memo.X10=X10; memo.F=F; }
      const t=(lv-SM_SOFT)/SM_SOFT; Xs=new Float64Array(X10.length);
      for(let i=0;i<X10.length;i++) Xs[i]=X10[i]+t*(F[i]-X10[i]); }
    const a1=smArea(Xs,M.T);
    return {X:Xs, T:M.T, area:painted*(a0>0?a1/a0:1), painted:painted, level:lv};
  }
  // the connected pieces of a set of sub-faces, by shared corner position (a stroke that
  // touches a region joins it; an erasure that cuts one through splits it) — and, by the brush's
  // rule (381), two pieces whose edge sub-faces come within 8 cm of each other are one
  function smPieces(P,faces,pc,memo){
    const fs=Array.from(faces).sort((a,b)=>a-b); if(!fs.length) return [];
    const M=(memo&&memo.M)||smMesh(P,fs,pc), n=fs.length, par=new Int32Array(n); for(let i=0;i<n;i++) par[i]=i;
    if(memo) memo.M=M;
    const find=x=>{ while(par[x]!==x){ par[x]=par[par[x]]; x=par[x]; } return x; };
    const uni=(a,b)=>{ const r1=find(a), r2=find(b); if(r1!==r2) par[Math.max(r1,r2)]=Math.min(r1,r2); };
    // 436 (Eli, 04/10: "very slow, stuck all the time"): the same pieces, kept in flat arrays — the
    // Maps took a second on a layer of 130,000 sub-faces, after every stroke
    const nV=M.X.length/3, nt=M.tf.length, owner=new Int32Array(nV).fill(-1), K=new Float64Array(nt*3);
    for(let t=0;t<nt;t++){ const a=M.tf[t];
      for(let c=0;c<3;c++){ const v=M.T[t*3+c], u=M.T[t*3+(c+1)%3]; K[t*3+c]=v<u?v*nV+u:u*nV+v;
        const o=owner[v]; if(o>=0) uni(a,o); else owner[v]=a; } }
    const S=Float64Array.from(K).sort(), once=k=>{ let lo=0, hi=S.length; while(lo<hi){ const m=(lo+hi)>>1; if(S[m]<k) lo=m+1; else hi=m; }
      return !(lo+1<S.length&&S[lo+1]===k); };            // an edge only one triangle has
    const bnd=new Uint8Array(n), has=new Uint8Array(n);
    for(let t=0;t<nt;t++){ const a=M.tf[t]; has[a]=1;
      for(let c=0;c<3;c++) if(!bnd[a]&&once(K[t*3+c])) bnd[a]=1; }
    const G=new Map(), C=new Float64Array(n*3), D2=SM_MERGE*SM_MERGE;
    for(let a=0;a<n;a++){ if(has[a]&&!bnd[a]) continue; const o=fs[a]*9;
      const x=(P[o]+P[o+3]+P[o+6])/3, y=(P[o+1]+P[o+4]+P[o+7])/3, z=(P[o+2]+P[o+5]+P[o+8])/3; C[a*3]=x; C[a*3+1]=y; C[a*3+2]=z;
      const i=Math.floor(x/SM_MERGE), j=Math.floor(y/SM_MERGE), k=Math.floor(z/SM_MERGE);
      for(let di=-1;di<=1;di++) for(let dj=-1;dj<=1;dj++) for(let dk=-1;dk<=1;dk++){
        const L=G.get(((i+di+33554432)*67108864+(j+dj+33554432))*4096+((k+dk)&4095)); if(!L) continue;
        for(const b of L){ const dx=C[b*3]-x, dy=C[b*3+1]-y, dz=C[b*3+2]-z; if(dx*dx+dy*dy+dz*dz<=D2) uni(a,b); } }
      const kk=((i+33554432)*67108864+(j+33554432))*4096+(k&4095); let L=G.get(kk); if(!L){ L=[]; G.set(kk,L); } L.push(a); }
    const by=new Map(); for(let a=0;a<n;a++){ const r=find(a); if(!by.has(r)) by.set(r,[]); by.get(r).push(fs[a]); }
    return [...by.values()];
  }
  // 494 (2) — Eli: "the brushes that work on the whole layer at every stroke". The layer's pieces (smPieces: a shared
  // corner, or 8 cm between edges) were found again from ALL its marking after every stroke: on «קטע טוב» half a second
  // for 86,000 sub-faces a stroke did not reach. K keeps the last answer (K.smPrev). What changed — a sub-face in one
  // marking and not the other, or its cut part not the same — can join or split only the pieces near it: a sub-face
  // whose corners or rim change shares a corner with a changed one, and what it may then meet shares a corner with it
  // or is within 8 cm. With every edge on that chain no longer than SM_INC_EDGE, all of it lies within four such edges
  // and 8 cm of a changed sub-face — a piece with nothing there is the same piece, and is kept; the rest, with the new
  // sub-faces, go through smPieces itself, and the pieces come back in its order (by their first sub-face). A longer
  // sub-face (a patch's, a large scan face) is asked apart, by its box, as the red's long faces are (ccLongFaces): one
  // near a change, or a change that is one, and it is smPieces on all of it, as before. So too a reach of more than
  // 12 cells, a third of the marking changed, more than 2,000 long sub-faces, or no last answer.
  function smPiecesInc(K,P,faces,pc,memoFor){
    const fs=Array.from(faces).sort((a,b)=>a-b), q=K.smPrev, NFp=(P.length/9)|0, LC=SM_INC_EDGE;
    const edge=f=>{ const o=f*9; return Math.max(Math.hypot(P[o+3]-P[o],P[o+4]-P[o+1],P[o+5]-P[o+2]),
      Math.hypot(P[o+6]-P[o+3],P[o+7]-P[o+4],P[o+8]-P[o+5]),Math.hypot(P[o]-P[o+6],P[o+1]-P[o+7],P[o+2]-P[o+8])); };
    const box=f=>{ const o=f*9, lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
      for(let c=0;c<3;c++) for(let k=0;k<3;k++){ lo[k]=Math.min(lo[k],P[o+c*3+k]); hi[k]=Math.max(hi[k],P[o+c*3+k]); } return {f:f,lo:lo,hi:hi}; };
    const store=(out,long,pof,byId,seq)=>{ K.smPrev={P:P, F:Int32Array.from(fs), pc:new Map(pc), out:out, long:long, pof:pof, byId:byId, seq:seq}; return out.map(p=>p.slice()); };
    const full=why=>{ K.smPrevFull=(K.smPrevFull||0)+1; K.smWhy=why||'';
      const out=fs.length?smPieces(P,fs,pc,memoFor?memoFor(fs,pc):null):[];   // as before 494: its mesh kept in the screen's memo (an undo finds it)
      const long=[]; for(const f of fs) if(edge(f)>LC) long.push(box(f));
      const pof=new Int32Array(NFp).fill(-1), byId=new Map(); let seq=0;
      for(const p of out){ const id=seq++; byId.set(id,p); for(const f of p) pof[f]=id; }
      return store(out,long,pof,byId,seq); };
    if(!q||q.P!==P||q.pof.length!==NFp||!fs.length||typeof grid==='undefined'||typeof cen==='undefined') return full('first');
    const same=(a,b)=>{ if(!a||!b) return !a&&!b; if(a.length!==b.length) return false; for(let k=0;k<a.length;k++) if(a[k]!==b[k]) return false; return true; };
    const F0=q.F, D=[]; let i=0, j=0;
    while(i<F0.length||j<fs.length){ const a=i<F0.length?F0[i]:Infinity, b=j<fs.length?fs[j]:Infinity;
      if(a<b){ D.push(a); i++; } else if(b<a){ D.push(b); j++; }
      else { if((q.pc.has(a)||pc.has(a))&&!same(q.pc.get(a),pc.get(a))) D.push(a); i++; j++; } }
    if(!D.length){ K.smPrevKept=(K.smPrevKept||0)+1; return store(q.out,q.long,q.pof,q.byId,q.seq); }
    if(D.length*3>fs.length||q.long.length>2000) return full(D.length*3>fs.length?'third':'long faces');
    for(const f of D) if(edge(f)>LC) return full('long change');     // a long sub-face came, went or changed
    // every changed sub-face must be in the screen's grid, in its own cell — the grid is what finds what is near
    for(const f of D){ const G=grid.get(ckey(Math.floor(cen[f*3]/CELL),Math.floor(cen[f*3+1]/CELL),Math.floor(cen[f*3+2]/CELL))); if(!G||G.indexOf(f)<0) return full('grid'); }
    const R=4*LC+SM_MERGE+1e-3, ns=Math.ceil(R/CELL)+1;
    if(ns>12) return full('reach');
    const inNew=new Uint8Array(NFp); for(const f of fs) inNew[f]=1;
    // a long sub-face whose box is within the reach of a change: smPieces on all of it
    if(q.long.length){ const dl=[Infinity,Infinity,Infinity], dh=[-Infinity,-Infinity,-Infinity];
      for(const f of D) for(let k=0;k<3;k++){ dl[k]=Math.min(dl[k],cen[f*3+k]); dh[k]=Math.max(dh[k],cen[f*3+k]); }
      for(const g of q.long){ if(!inNew[g.f]) continue;
        if(g.hi[0]+R<dl[0]||g.lo[0]-R>dh[0]||g.hi[1]+R<dl[1]||g.lo[1]-R>dh[1]||g.hi[2]+R<dl[2]||g.lo[2]-R>dh[2]) continue;
        for(const f of D){ const x=cen[f*3], y=cen[f*3+1], z=cen[f*3+2];
          if(x>=g.lo[0]-R&&x<=g.hi[0]+R&&y>=g.lo[1]-R&&y<=g.hi[1]+R&&z>=g.lo[2]-R&&z<=g.hi[2]+R) return full('long near'); } } }
    const hit=new Set(), seen=new Set();
    for(const f of D){ const ix=Math.floor(cen[f*3]/CELL), iy=Math.floor(cen[f*3+1]/CELL), iz=Math.floor(cen[f*3+2]/CELL);
      for(let a=-ns;a<=ns;a++) for(let b=-ns;b<=ns;b++) for(let c=-ns;c<=ns;c++){
        const key=ckey(ix+a,iy+b,iz+c); if(seen.has(key)) continue; seen.add(key);
        const G=grid.get(key); if(!G) continue;
        for(const g of G){ const id=q.pof[g]; if(id>=0) hit.add(id); } } }
    // what is asked again: the pieces near a change, as they are now, and the sub-faces that came
    const A=[]; for(const id of hit) for(const f of q.byId.get(id)) if(inNew[f]) A.push(f);
    for(const f of D) if(inNew[f]&&q.pof[f]<0) A.push(f);
    if(A.length*5>fs.length*3) return full('most');
    A.sort((a,b)=>a-b);
    const pcA=new Map(); for(const f of A) if(pc.has(f)) pcA.set(f,pc.get(f));
    const fresh=A.length?smPieces(P,A,pcA,null):[];
    const pof=q.pof, byId=q.byId; let seq=q.seq;
    for(const id of hit){ for(const f of byId.get(id)) pof[f]=-1; byId.delete(id); }
    for(const f of D) pof[f]=-1;
    for(const p of fresh){ const id=seq++; byId.set(id,p); for(const f of p) pof[f]=id; }
    const out=[...byId.values()].sort((a,b)=>a[0]-b[0]);
    K.smPrevLocal=(K.smPrevLocal||0)+1; K.smPrevAsked=A.length;
    return store(out,q.long.filter(g=>inNew[g.f]),pof,byId,seq);
  }   // 494 (2)
  /* ---- end 329 core ---------------------------------------------------------------------- */
  // 329: the regions, their copies on the screen, and the brush that marks them
  const AM_SMOOTH='smooth';
  const smGroup=new THREE.Group(); scene.add(smGroup);
  var SMR=[], smSeq=0, smSel=null, smStroke=null, smLive=new Uint8Array(N), smWheelFrom=null, smWheelT=0;
  /* 335 (Eli, 29/09: the smoothed-surface brush "was not built with the brushes' fixes — it
     paints whole faces and not by the brush's shape"): it draws the SMOOTH LINE, as every brush
     does since 317-325. Each layer keeps, for this tool, the whole sub-faces its strokes took
     (S), the strokes' balls (ops) and what the line crosses, cut (band, pieces) — the 324 engine
     on a state of its own, as the volume brush has one (325). A region is a connected piece of
     what that marks; a sub-face on the line joins it by its cut part, in barycentrics rounded
     as the sheet carries them, so the screen and the report build the copy from the same
     numbers. What a region's deletion took away while the line still cuts there (X) is held
     out until a stroke paints there again. */
  const smTs=new Map();
  var smLiveT=null, smOp=null, smBefore=null, smMarkAt=0;
  const smQ=v=>Math.round(v*1e4)/1e4;
  function smT(at){ let t=smTs.get(at); if(t) return t;
    const L=()=>types.find(q=>q.id===at)||{};
    t={at:at, S:new Uint8Array(N), X:new Uint8Array(N), ops:[], band:new Set(), pieces:new Map(), hid:false,
       get color(){ return L().color||[0.220,0.690,0.000]; }, get op(){ const o=L().op; return (typeof o==='number')?o:0.75; },
       get design(){ return L().design; }};
    smTs.set(at,t); return t; }
  // what the layer's smooth marking holds: whole sub-faces, and the cut ones by their part
  function smMarked(t){ const fs=[], pc=new Map();
    for(let f=0;f<N;f++){ if(t.X[f]) continue;
      if(t.band.has(f)){ const q=t.pieces.get(f); if(q&&q.fr>1e-6){ fs.push(f); pc.set(f,q.bb.map(smQ)); } }
      else if(t.S[f]) fs.push(f); }
    return {faces:fs, pc:pc}; }
  // 382: the copy's mesh, its level 10 and its film, kept per marking — the wheel turns over them
  const smMemoC=new Map();
  function smMemoFor(faces,pc){ const k=smMemoKey(faces,pc);
    let m=smMemoC.get(k.k); if(m&&!smMemoSame(m.key,k)) m=null;
    if(!m){ if(smMemoC.size>=48) smMemoC.clear(); m={key:k}; smMemoC.set(k.k,m); } return m; }
  // 494 (2): the memo's key — the faces in their order and the cut parts in theirs, as the text of them all joined
  // was (a string of every face number, built at every call), hashed; the entry keeps the sequence, so a hit is checked
  function smMemoKey(faces,pc){
    let h=2166136261>>>0; const mix=v=>{ h=Math.imul(h^(v|0),16777619)>>>0; };
    const F=Int32Array.from(faces); for(let i=0;i<F.length;i++) mix(F[i]);
    const C=[]; if(pc&&pc.size) for(const [f,bb] of pc){ mix(f); C.push(f,bb.length); for(const b of bb){ mix(Math.round(b*1e4)); C.push(b); } }
    return {k:h+':'+F.length+':'+C.length, F:F, C:C};
  }
  function smMemoSame(a,b){
    if(!a||a.F.length!==b.F.length||a.C.length!==b.C.length) return false;
    for(let i=0;i<a.F.length;i++) if(a.F[i]!==b.F[i]) return false;
    for(let i=0;i<a.C.length;i++) if(a.C[i]!==b.C[i]) return false;
    return true;
  }
  function smMemoOf(r){ return smMemoFor(r.faces,r.pc); }
  /* 385 (Eli, 30/09, option א): the film of a large region is built in the background — the screen
     does not stop; until it is ready the region shows level 10 and the bar says "בונה משטח מוחלק…".
     The worker runs the same smFilm text, so what it returns is what the screen would have made. */
  const SM_BG_FACES=6000;
  var smW=null, smWSeq=0; const smWJobs=new Map();
  function smWorker(){
    if(smW!==null) return smW;
    if(typeof amFilmServer==='function'){ smW={postMessage:d=>amFilmServer(d)}; return smW; }   // 434: the report's own film
    try{ const src='const SM_FILM_ROUNDS='+SM_FILM_ROUNDS+', SM_CG_MAX='+SM_CG_MAX+', SM_CG_TOL='+SM_CG_TOL+', SM_EPS='+SM_EPS+
          ', SM_WMIN='+SM_WMIN+', SM_FILM_STOP='+SM_FILM_STOP+';\n'+smArea.toString()+'\n'+smFilm.toString()+
          '\nonmessage=e=>{ const F=smFilm(e.data.X,e.data.T); postMessage({id:e.data.id,F:F},[F.buffer]); };';
      smW=new Worker(URL.createObjectURL(new Blob([src],{type:'text/javascript'})));
      smW.onmessage=e=>{ const m=smWJobs.get(e.data.id); smWJobs.delete(e.data.id); if(m){ m.F=e.data.F; m.job=0; } smFilmDone(); };
      smW.onerror=ev=>{ if(ev&&ev.preventDefault) ev.preventDefault(); smW=false; for(const m of smWJobs.values()) m.job=0; smWJobs.clear(); smFilmDone(); };
    }catch(_){ smW=false; }
    return smW;
  }
  function smBusyShow(on){ const e=document.getElementById('smBusy'); if(e) e.style.display=on?'':'none'; }
  // 524 (Eli, 13/10: "כשאני מחזיר את ההחלקה ל-0, עדיין יש הודעה מתחת לגלגלת: 'בונה משטח מוחלק'"): the word under the
  // wheel is the OPEN layer's — its regions still waiting for their film (and, on the measurement screen, the volume
  // layer's copy). It was any region of any layer, so a layer turned to 0 kept the word while another's films queued
  function smBusyNow(){
    if(typeof volSmWait!=='undefined'&&volSmWait&&activeKind==='vol') return true;
    const T=(activeKind==='area')?types[activeT]:null;
    return !!T&&SMR.some(r=>r.pending&&r.at===T.id);
  }
  // 523 (Eli, 13/10: the iPad warms up in the smoothing brush with many marks, whatever the model's size): a film sent
  // to the worker ran to its end even when no region wanted it any more — every stroke changes a region's faces, so
  // every stroke queued another film behind the ones the strokes before it had already made useless. After every change
  // to the regions, a worker running films no region waits for is stopped and started again with only the wanted ones;
  // the films the server makes (the measurement screen) are left to come back and are dropped, as before. Then the word
  function smJobsTidy(){
    if(typeof smWJobs!=='undefined'&&smW&&typeof smW.terminate==='function'&&smWJobs.size){
      const need=new Set(); for(const r of SMR) if(r.pending){ const m=smMemoOf(r); if(m&&m.job) need.add(m.job); }
      let stale=false; for(const id of smWJobs.keys()) if(!need.has(id)){ stale=true; break; }
      if(stale){
        const keep=[]; for(const [id,m] of smWJobs) if(need.has(id)) keep.push(m);
        for(const m of smWJobs.values()) m.job=0;
        smWJobs.clear(); smW.terminate(); smW=null;
        if(keep.length&&smWorker()) for(const m of keep){ m.job=++smWSeq; smWJobs.set(m.job,m); smW.postMessage({id:m.job,X:m.X10,T:m.M.T}); }
      }
    }
    smBusyShow(smBusyNow());
  }
  // a film came back (or the worker is gone): the regions that waited for it take their level
  // 436: films that come back together (a layer's regions, each its own) make ONE redraw — each made its own,
  // half a second of every layer's copies a film, and a level turned on a layer of eleven regions froze for six
  var smFilmT=0;
  function smFilmDone(){ clearTimeout(smFilmT); smFilmT=setTimeout(smFilmApply,40); }
  function smFilmApply(){ let busy=false, ch=false;
    for(const r of SMR) if(r.pending){ const m=smMemoOf(r); if(m.F||!smWorker()){ smCompute(r); ch=true; } else busy=true; }
    smBusyShow(smBusyNow()); if(ch){ smRebuild(); updateArea(); } }   // 524: the open layer's
  function smCompute(r){ const m=smMemoOf(r);
    if(r.level>SM_SOFT&&!m.F&&(r.faces.length>SM_BG_FACES||typeof amFilmServer==='function')&&smWorker()){
      const g=smRegion(pos,area,r.faces,SM_SOFT,r.pc,m); r.X=g.X; r.T=g.T; r.area=g.area; r.pending=true;
      if(!m.job){ m.job=++smWSeq; smWJobs.set(m.job,m); smW.postMessage({id:m.job,X:m.X10,T:m.M.T}); }
      return; }                                       // 524: the word is set by whoever asked, for the open layer
    const g=smRegion(pos,area,r.faces,r.level,r.pc,m); r.X=g.X; r.T=g.T; r.area=g.area; r.level=g.level; r.pending=false; }
  function smSnap(at){ const t=smT(at), S=[], X=[];
    for(let f=0;f<N;f++){ if(t.S[f]) S.push(f); if(t.X[f]) X.push(f); }
    return {S:S, X:X, ops:t.ops.slice(),
            regs:SMR.filter(r=>r.at===at).map(r=>({id:r.id,level:r.level,faces:r.faces.slice(),pc:r.pc||null}))}; }
  // the layer back to a snapshot — its marking (the line asked again unless it already is) and
  // its regions
  // 373 (ב): what makes a region's copy — its faces, its cut parts and its level — as one number
  function smSig(r){
    let h=2166136261>>>0; const mix=v=>{ h=Math.imul(h^(v|0),16777619)>>>0; };
    mix(Math.round(r.level||0)); const fs=Array.from(r.faces).sort((a,b)=>a-b); mix(fs.length);
    for(const f of fs){ mix(f); const bb=r.pc&&r.pc.get?r.pc.get(f):null; if(bb) for(const b of bb) mix(Math.round(b*1e4)); }
    return h+':'+fs.length;
  }
  function smSetLayer(at,snap,fresh){ const t=smT(at);
    if(!fresh){ t.S.fill(0); for(const f of snap.S) t.S[f]=1; t.X.fill(0); for(const f of snap.X) t.X[f]=1;
      t.ops=snap.ops.slice(); amMarkFull(t); }
    // 373 (ב): a region whose faces, cuts and level did not change keeps the copy it has — the
    // smoothing is redone only where the stroke changed something (it was every region of the layer)
    const keep=new Map(); for(const r of SMR) if(r.at===at&&r.X) keep.set(smSig(r),r);
    for(let i=SMR.length-1;i>=0;i--) if(SMR[i].at===at) SMR.splice(i,1);
    for(const q of snap.regs){ const r={id:q.id,at:at,level:q.level,faces:q.faces.slice(),pc:q.pc||null};
      const o=keep.get(smSig(r)); if(o){ r.X=o.X; r.T=o.T; r.area=o.area; r.level=o.level; r.pending=o.pending; } else smCompute(r); SMR.push(r); }
    if(smSel) smSel=SMR.find(r=>r.id===smSel.id)||null;
    smSyncWheel(); smRebuild(); updateArea(); markDirty(); smJobsTidy();   // 523, 524
  }
  function smWheelLevel(){ const e=document.getElementById('smLevel'); return e?Math.max(0,Math.min(SM_MAXLEVEL,Math.round(+e.value||0))):3; }
  function smSyncWheel(){ const e=document.getElementById('smLevel'), v=document.getElementById('smLevelV');
    if(!e) return; if(smSel) e.value=smSel.level; if(v) v.textContent=e.value; }
  const smKey=L=>JSON.stringify(L.map(q=>[q.id,q.level,q.faces,q.pc?[...q.pc]:0]));
  function smCommitLayer(at,before,after,fresh){
    if(smKey(before.regs)===smKey(after.regs)) return false;
    undoStack.push([['SMR',{at:at,before:before,after:after}]]); redoStack.length=0; updateHB();
    smSetLayer(at,after,fresh); return true;
  }
  // the regions of what the layer marks now: its connected pieces, in the order the regions had —
  // a piece keeps the id and level of the region most of it came from (the largest piece of a
  // region that was cut through keeps it), a piece that is all new takes the wheel's level
  function smDerive(at,before){
    const M=smMarked(smT(at)), owner=new Map();
    for(const q of before.regs) for(const f of q.faces) owner.set(f,q);
    const used=new Map(), fresh=[];
    for(const piece of smPieces(pos,M.faces,M.pc,smMemoFor(M.faces,M.pc)).sort((a,b)=>b.length-a.length)){   // 385: its mesh kept for the region
      const cnt=new Map(); for(const f of piece){ const q=owner.get(f); if(q) cnt.set(q,(cnt.get(q)||0)+1); }
      let best=null, bn=0; for(const [q,n] of cnt) if(n>bn&&!used.has(q)){ best=q; bn=n; }
      const pc=new Map(); for(const f of piece) if(M.pc.has(f)) pc.set(f,M.pc.get(f));
      const r={id:best?best.id:null, level:best?best.level:smWheelLevel(), faces:piece, pc:pc.size?pc:null};
      if(best) used.set(best,r); else fresh.push(r); }
    const regs=[]; for(const q of before.regs) if(used.has(q)) regs.push(used.get(q));
    for(const r of fresh){ r.id='s'+(++smSeq); regs.push(r); }
    return regs;
  }
  /* 433 (Eli, 02/10; the plan approved 03/10, and: "the smoothing works at once on all the brush's
     marks in the layer, there is no level per region"): ONE brush. The smoothed tool's own marking
     is gone; a layer has a level (T.sm, 0-20) that smooths every region its brush marks. At 0 it is
     the brush as it always was — no copy, no rim. Above 0 each connected region (the brush's 8 cm
     rule, smPieces) has its copy at the layer's level and is counted by it, as the smoothed tool
     counted (329/335/382). The regions are found again from the brush's marking whenever it changes
     (smSyncSoon, from updateArea), never while a stroke is down. */
  const SM_TINY=0.01;   // m2: the report's MIN — a smaller region is a small patch of the brush
  function smLevelOf(T){ return Math.max(0,Math.min(SM_MAXLEVEL,Math.round((T&&T.sm)||0))); }
  // what the layer's brush measures: whole sub-faces off its line, and those on it by their part
  function smBrushMarked(T,ti){ const fs=[], pc=new Map(), B=T.band;
    for(let f=0;f<N;f++) if(isType(ti,f)&&!(B&&B.has(f))) fs.push(f);
    if(T.pieces) for(const [f,q] of T.pieces){ if(q.fr>1e-6){ fs.push(f); pc.set(f,q.bb.map(smQ)); } }
    fs.sort((a,b)=>a-b); return {faces:fs, pc:pc}; }
  function smLayerSync(ti){ const T=types[ti]; if(!T) return false;
    const lv=smLevelOf(T), M=lv?smBrushMarked(T,ti):{faces:[],pc:new Map()};
    const sig=lv?smSig({level:lv,faces:M.faces,pc:M.pc}):'0';
    if(T._smSig===sig) return false; T._smSig=sig;
    // a region whose faces, cuts and level did not change keeps the copy it has (373 ב)
    const keep=new Map(); for(const r of SMR) if(r.at===T.id&&r.X) keep.set(smSig(r),r);
    for(let i=SMR.length-1;i>=0;i--) if(SMR[i].at===T.id) SMR.splice(i,1);
    if(lv&&M.faces.length) for(const piece of smPiecesInc(T,pos,M.faces,M.pc,smMemoFor)){   // 494 (2): only near what the stroke changed
      const pc=new Map(); for(const f of piece) if(M.pc.has(f)) pc.set(f,M.pc.get(f));
      // a speck under SM_TINY stays the brush's — the report's own threshold puts it with the small patches
      let pa=0; for(const f of piece){ const bb=pc.get(f); pa+=bb?area[f]*Math.min(1,smFrac(bb)):area[f]; } if(pa<SM_TINY) continue;
      const r={id:'s'+piece[0]+'-'+T.id, at:T.id, level:lv, faces:piece, pc:pc.size?pc:null, painted:pa};   // 435: the layer in the id — two layers may start at one sub-face
      const o=keep.get(smSig(r)); if(o){ r.X=o.X; r.T=o.T; r.area=o.area; r.pending=o.pending; } else smCompute(r);
      SMR.push(r); }
    return true; }
  var smSyncT=0;
  function smSyncSoon(){ clearTimeout(smSyncT); smSyncT=setTimeout(smSyncNow,600); }   // 436: once the brush rests, not between strokes
  function smSyncNow(){ clearTimeout(smSyncT);
    if(typeof amLive!=='undefined'&&amLive){ smSyncSoon(); return; }      // not while a stroke is down
    if(typeof amCutJob!=='undefined'&&amCutJob){ smSyncSoon(); return; }   // 555: nor while the whole layer is being cut
    let ch=false; for(let ti=0;ti<types.length;ti++) if(smLayerSync(ti)) ch=true;
    if(ch){ smRebuild(); updateArea(); } smWheelShow();
  // the bar's word follows the open layer's films still being built — none left, no word (524); unwanted films stop (523)
  smJobsTidy(); }
  // 433: what of a layer's marking reaches the report as the brush's: all of it at level 0; at a level,
  // only what no smoothed region took (its specks)
  function smBrushLeft(T,d){ if(!(smLevelOf(T)>0)) return d;
    const In=new Set(); for(const r of SMR) if(r.at===T.id) for(const f of r.faces) In.add(f); if(!In.size) return d;
    const fr=new Map(d.frac), fs=d.faces.filter(f=>!In.has(f)); let a=0; for(const f of fs) a+=(fr.has(f)?fr.get(f):1)*area[f];
    return {a:a, faces:fs, frac:d.frac.filter(q=>!In.has(q[0])), pieces:d.pieces.filter(q=>!In.has(q[0]))}; }
  // the wheel shows the open layer's level
  function smWheelShow(){ smBusyShow(smBusyNow());   // 524: another layer opened — its own word
    const e=document.getElementById('smLevel'), v=document.getElementById('smLevelV'); if(!e) return;
    if(activeKind==='area'&&types[activeT]){ e.value=smLevelOf(types[activeT]); if(v) v.textContent=e.value; } }
  function smRemoveRegion(r){ const at=r.at, before=smSnap(at), t=smT(at);
    for(const f of r.faces){ if(r.pc&&r.pc.has(f)) t.X[f]=1; else t.S[f]=0; }
    const after=smSnap(at); after.regs=before.regs.filter(q=>q.id!==r.id);
    if(!smCommitLayer(at,before,after,true)){ smSetLayer(at,before); return; }
    if(smSel===r) smSel=null; smRebuild(); }
  // the brush: the sub-faces under it, the same ball (or flat cut) every face brush uses, and
  // the stroke's balls, whose line cuts the sub-faces it crosses
  function smBegin(){ const T=types[activeT]; if(!T) return null;
    const t=smT(T.id); smBefore=smSnap(T.id);
    smOp={t:'balls', c:[], r:brushR, s:(mode==='rem')?-1:1}; t.ops.push(smOp); amSeen.set(smOp,0);
    if(mode==='rem'){ smEraseReg=new Map(); for(const q of smBefore.regs) for(const f of q.faces) smEraseReg.set(f,(q.pc&&q.pc.get(f))||null); }
    smLiveT=t; return t; }
  /* 389 (Eli, 30/09: "the red has to show only where it overlaps a smoothed surface and not
     outside its edge, and on the smooth line and not in whole faces"): while the eraser is down,
     the red is where the stroke's balls meet the regions as they were when it began — a sub-face
     of a region by the part of it inside the balls, a cut one (335) by the part of its own part;
     nothing outside a region. Asked again only near the hand, drawn over the model, and gone when
     the hand lifts. */
  var smEraseReg=null, smRed=new Map(), smRedMesh=null;
  function smRedAt(f,op){
    const bb=smEraseReg.get(f), E={faces:null, ops:[{t:'balls',c:op.c,r:op.r,s:1}], inv:true, cur:f};
    E._ix=ccIndex(E.ops);
    let tris;
    if(!bb) tris=ccCutFace(f,[0],[E]);
    else { tris=[]; const P0=ccCorner(f,0), P1=ccCorner(f,1), P2=ccCorner(f,2);
      for(let i=0;i+5<bb.length;i+=6){ const P=[], B=[];
        for(let c=0;c<3;c++){ const b1=bb[i+c*2], b2=bb[i+c*2+1];
          P.push([0,1,2].map(k=>P0[k]+b1*(P1[k]-P0[k])+b2*(P2[k]-P0[k]))); B.push([1-b1-b2,b1,b2]); }
        E.cur=f; for(const t of ccClipTri(P,B,E)) tris.push(t); } }
    const X=[]; for(const [p] of tris) for(let c=0;c<3;c++) X.push(p[c][0],p[c][1],p[c][2]);
    return X;
  }
  function smRedDraw(){
    if(!THREE.Mesh) return;
    let n=0; for(const X of smRed.values()) n+=X.length;
    if(smRedMesh&&(!n||smRedMesh.userData.cap<n)){ scene.remove(smRedMesh); smRedMesh.geometry.dispose(); smRedMesh.material.dispose(); smRedMesh=null; }
    if(!n){ invalidate(); return; }
    if(!smRedMesh){ let cap=9*1024; while(cap<n) cap*=2;
      const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(new Float32Array(cap),3));
      smRedMesh=new THREE.Mesh(g,new THREE.MeshBasicMaterial({color:0xc71f37,transparent:true,opacity:0.8,depthTest:false,side:THREE.DoubleSide}));
      smRedMesh.userData.cap=cap; smRedMesh.frustumCulled=false; smRedMesh.renderOrder=998; scene.add(smRedMesh); }
    const A=smRedMesh.geometry.attributes.position; let o=0;
    for(const X of smRed.values()){ A.array.set(X,o); o+=X.length; }
    A.clearUpdateRanges(); A.addUpdateRange(0,o); A.needsUpdate=true; smRedMesh.geometry.setDrawRange(0,o/3); invalidate();
  }
  function smRedClear(){ smRed.clear(); smEraseReg=null; smRedDraw(); }
  function smPaintAt(e){
    if(!smStroke) return;
    const t=smLiveT||smBegin(); if(!t) return;
    const rc=el.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX-rc.left)/rc.width)*2-1,-((e.clientY-rc.top)/rc.height)*2+1),camera);
    const hit=e.hit||ray.intersectObject(mesh,false); if(!hit.length) return;   // 1167: e.hit — a point of the walk between two samples (amFillRun), cast already
    const p=hit[0].point, r2=brushR*brushR, seen=amSeenUnder(e,p), add=(mode!=='rem');
    { const c=smOp.c, n=c.length; if(!n||Math.hypot(p.x-c[n-3],p.y-c[n-2],p.z-c[n-1])>0.2*smOp.r) c.push(p.x,p.y,p.z); }
    const R=brushR+ccReach(), R2=R*R;
    const i0=Math.floor((p.x-R)/CELL), i1=Math.floor((p.x+R)/CELL);
    const j0=Math.floor((p.y-R)/CELL), j1=Math.floor((p.y+R)/CELL);
    const k0=Math.floor((p.z-R)/CELL), k1=Math.floor((p.z+R)/CELL);
    let ch=false, red=false;
    for(let ix=i0;ix<=i1;ix++)for(let iy=j0;iy<=j1;iy++)for(let iz=k0;iz<=k1;iz++){
      const a=grid.get(ckey(ix,iy,iz)); if(!a)continue;
      for(let n=0;n<a.length;n++){ const f=a[n], dx=cen[f*3]-p.x, dy=cen[f*3+1]-p.y, dz=cen[f*3+2]-p.z, d2=dx*dx+dy*dy+dz*dz;
        if(d2>R2) continue;
        if(!add&&smEraseReg&&smEraseReg.has(f)){ const X=smRedAt(f,smOp); if(X.length) smRed.set(f,X); else smRed.delete(f); red=true; }   // 389
        if(add) t.X[f]=0;                                  // painted again: no longer held out
        if(d2<=r2 && !smStroke.has(f) && (!seen||seen.has(f))){
          t.S[f]=add?1:0; smStroke.add(f); smLive[f]=1; recolorFace(f); ch=true; } } }
    const now=performance.now();
    if(now>=smMarkAt){ amMarkNear(t); amMarkDraw(); smMarkAt=performance.now()+16; ch=true; }
    if(!add&&smLiveHide(t.at,p,brushR)) ch=true;   // 373 (א)
    if(red) smRedDraw();
    if(ch){ colAttr.needsUpdate=true; flatAttr.needsUpdate=true; desAttr.needsUpdate=true; invalidate(); }
  }
  // 373 (א): an erasure shows while the hand moves. The copy was rebuilt only when the hand lifted
  // — up to two seconds on a large region, and nothing moved meanwhile. The copy's triangles under
  // the eraser are folded to a point as it passes (a grid of their centres, made once a stroke);
  // the smoothing itself is redone at the lift, as before.
  function smLiveHide(at,p,rad){
    let any=false;
    for(const mm of smGroup.children){ if(!mm.isMesh||mm.userData.smAt!==at) continue;
      const A=mm.geometry.attributes.position, X=A.array;
      if(!mm.userData.lg){ const G=new Map(), C=Math.max(rad,1e-3);
        for(let k=0;k<A.count/3;k++){ const o=k*9, cx=(X[o]+X[o+3]+X[o+6])/3, cy=(X[o+1]+X[o+4]+X[o+7])/3, cz=(X[o+2]+X[o+5]+X[o+8])/3;
          const key=Math.floor(cx/C)+','+Math.floor(cy/C)+','+Math.floor(cz/C); let L=G.get(key); if(!L){ L=[]; G.set(key,L); } L.push(k,cx,cy,cz); }
        mm.userData.lg={G:G,C:C}; }
      const {G,C}=mm.userData.lg, r2=rad*rad, i0=Math.floor(p.x/C), j0=Math.floor(p.y/C), k0=Math.floor(p.z/C);
      const R=Math.ceil(rad/C); let ch=false;
      for(let di=-R;di<=R;di++) for(let dj=-R;dj<=R;dj++) for(let dk=-R;dk<=R;dk++){
        const L=G.get((i0+di)+','+(j0+dj)+','+(k0+dk)); if(!L) continue;
        for(let q=0;q<L.length;q+=4){ const dx=L[q+1]-p.x, dy=L[q+2]-p.y, dz=L[q+3]-p.z;
          if(dx*dx+dy*dy+dz*dz>r2) continue; const o=L[q]*9;
          if(X[o]===X[o+3]&&X[o]===X[o+6]&&X[o+1]===X[o+4]&&X[o+2]===X[o+5]) continue;
          for(let c=1;c<3;c++){ X[o+c*3]=X[o]; X[o+c*3+1]=X[o+1]; X[o+c*3+2]=X[o+2]; } ch=true; } }
      if(ch){ A.needsUpdate=true; any=true; } }
    return any;
  }
  function smStrokeEnd(){
    if(typeof amFillStop==='function') amFillStop();   // 1167
    const s=smStroke, t=smLiveT, op=smOp, before=smBefore; smStroke=null; smOp=null; smBefore=null;
    if(!s) return;
    if(t) amMarkNear(t);
    smLiveT=null; smRedClear();
    for(const f of s){ smLive[f]=0; recolorFace(f); }
    colAttr.needsUpdate=true; flatAttr.needsUpdate=true; desAttr.needsUpdate=true; amMarkDraw();
    if(!t||!before){ invalidate(); return; }
    if(!op.c.length){ const k=t.ops.lastIndexOf(op); if(k>=0) t.ops.splice(k,1); }
    const after=smSnap(t.at); after.regs=smDerive(t.at,before);
    // 319's rule: a stroke that changed no region is not a step — and leaves no trace
    if(!smCommitLayer(t.at,before,after,true)){
    // 373: a press on a region that changes nothing CHOOSES it for the level wheel — the label
    // that used to be the handle is gone
    const q=SMR.find(r=>r.at===t.at&&r.faces.some(f=>s.has(f)));
    if(q) smSel=q;
    smSetLayer(t.at,before); invalidate(); return; }
    let f0=-1; for(const f of s) f0=f;
    smSel=SMR.find(r=>r.at===t.at&&r.faces.includes(f0))||SMR.filter(r=>r.at===t.at).slice(-1)[0]||null;
    smSyncWheel(); smRebuild(); invalidate();
  }
  /* 437 (Eli, 04/10: "a built surface like the other surfaces that close the volume — I want them
     compatible, to look like one body"; and "if they do not get the blots, add them too, so every
     synthetic surface in the model is alike"): a smoothed copy is drawn as a volume's shell is, by the
     same function — the layer's colour at its opacity, the shade, contours, blots and corner lines of a
     built surface (amSynthShell), and NO pull toward the eye: where the copy sinks under the model the
     model hides it, and the line where the two cross shows. It used to carry the model's own texture,
     pulled in front of it — the model looked bent, though its corners were never moved. At level 0
     there is no copy: the brush paints the model, in the layer's tone. */
  // 448 (Eli, 05/10: "the smoothed surfaces get no design"; "the volume bodies too — their design in the
  // style of the other measurements, not of the synthetic surfaces"): the layer's design on a copy and on a body
  // is the marking's own lattice and law (257, amStippleA): as the wheel rises the shell turns into dots of the
  // layer's flat colour, the model seen between them; at 0 it is the built surface of 437
  const AM_DES_GLSL=`
float amB2(vec2 a){a=floor(a);return fract(a.x*0.5+a.y*a.y*0.75);}
float amBayer(vec2 px){return amB2(px*0.5)*0.25+amB2(px);}
float amStippleA(float a, float lvl){
  if(lvl<=0.001) return a;
  float t=amBayer(floor(gl_FragCoord.xy/3.0));
  return mix(a,(a>t)?1.0:0.0,lvl);
}
`;
  function amShellMesh(P, hex, op, des, D){
    const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(P,3));
    const o=new THREE.Mesh(g,new THREE.MeshBasicMaterial({color:hex, side:THREE.DoubleSide,
      transparent:op<0.999||des>0.001, opacity:op, depthWrite:op>=0.999&&!(des>0.001)}));
    amSynthShell(o, P, P.length/9, D); amShellDes(o, des); amShellLines(o);   // 494 (2): D — its shading, when it is known
    return o;
  }
  function amShellDes(o, des){
    const m=o.material, U={value:(typeof des==='number')?des:0}, base=m.onBeforeCompile;
    m.userData.amDesU=U;
    m.onBeforeCompile=sh=>{ base(sh); sh.uniforms.amDes=U;
      sh.fragmentShader=sh.fragmentShader
        .replace('#include <common>','#include <common>\nuniform float amDes;'+AM_DES_GLSL)
        .replace('#include <opaque_fragment>','outgoingLight=mix(outgoingLight,diffuse,amDes);diffuseColor.a=amStippleA(diffuseColor.a,amDes);\n#include <opaque_fragment>'); };
  }
  // its corner lines fade with its opacity (Eli, 04/10: "when a layer is almost fully transparent, the corner
  // lines stay opaque"): as they are from a volume's own opacity (0.55) up, and below it in proportion, to none
  function amShellLines(o){ const op=o.material.opacity; for(const c of o.children){ c.visible=op>0; if(c.material) c.material.opacity=AM_EDGE_ALPHA*Math.min(1,op/0.55); } }
  function amShellFree(o){ for(const c of o.children){ if(c.geometry) c.geometry.dispose(); if(c.material) c.material.dispose(); } }
  // 383: the copy's rim — each edge that only one of its triangles has — as line segments
  function smRim(X,T){
    const nV=X.length/3, E=new Map(), L=[];
    for(let f=0;f<T.length;f+=3) for(let c=0;c<3;c++){ const a=T[f+c], b=T[f+(c+1)%3], k=a<b?a*nV+b:b*nV+a; E.set(k,(E.get(k)||0)+1); }
    for(const [k,n] of E){ if(n!==1) continue; const a=Math.floor(k/nV), b=k-a*nV;
      L.push(X[a*3],X[a*3+1],X[a*3+2],X[b*3],X[b*3+1],X[b*3+2]); }
    return L;
  }
  // the layer's colour, opacity and design on its copies, in place (the design wheel, 93)
  const smDrawC=new WeakMap();   // 494 (2): a copy's drawing, kept with its corners (smDrawOf)
  // 494 (2): a region's copy, as it is drawn — kept with its corners (r.X, the same array while the copy is kept)
  function smDrawOf(r){
    const c=smDrawC.get(r.X); if(c&&c.T===r.T) return {XP:c.XP, L:c.L, D:{pn:c.D.pn.slice(), band:c.D.band.slice(), edges:c.D.edges.slice()}};
    const nt=r.T.length, XP=new Float32Array(nt*3);
    for(let k=0;k<nt;k++){ const v=r.T[k]*3; XP[k*3]=r.X[v]; XP[k*3+1]=r.X[v+1]; XP[k*3+2]=r.X[v+2]; }
    const D=amSynthDecor(XP,nt/3);
    const L=smRim(r.X,r.T);              // 383: the copy's rim
    smDrawC.set(r.X,{T:r.T, XP:XP, L:L, D:{pn:D.pn.slice(), band:D.band.slice(), edges:D.edges.slice()}});
    return {XP:XP, L:L, D:D};
  }
  function smRecolor(){
    for(const o of smGroup.children.concat(polyGroup.children)){ const at=o.userData&&o.userData.smAt; if(!at) continue;   // and the polygons' fills
      const T=types.find(t=>t.id===at); if(!T) continue;
      if(o.userData.smShell){ o.material.color.set(T.hex||'#38b000'); o.material.opacity=(typeof T.op==='number')?T.op:0.75; amShellLines(o);
        if(o.material.userData.amDesU) o.material.userData.amDesU.value=(typeof T.design==='number')?T.design:0.6; continue; }   // 437 · 448: and its design
      const A=o.geometry.attributes, c=T.color||[0.220,0.690,0.000], op=(typeof T.op==='number')?T.op:0.75, d=(typeof T.design==='number')?T.design:0.6;
      for(let k=0;k<A.aFlat.count;k++){ A.aCol.array[k*3]=c[0]; A.aCol.array[k*3+1]=c[1]; A.aCol.array[k*3+2]=c[2]; A.aFlat.array[k]=op; A.aDes.array[k]=d; }
      A.aCol.needsUpdate=true; A.aFlat.needsUpdate=true; A.aDes.needsUpdate=true; }
    for(const o of smGroup.children){ const at=o.userData&&o.userData.smLine; if(!at) continue;   // 383: and the rims
      // 373/383: the region the level wheel works on has its rim in gold (the ◂ on its label went with the label)
      const T=types.find(t=>t.id===at); if(T) o.material.color.set((smSel&&o.userData.smReg===smSel)?0xffca3a:(T.hex||'#38b000')); }
    invalidate();
  }
  // each region's copy: the layer's colour, its opacity and design, over the model, and its tag
  function smRebuild(){
    for(let i=smGroup.children.length-1;i>=0;i--){ const o=smGroup.children[i]; forgetOnScreen(o); smGroup.remove(o);
      if(o.geometry) o.geometry.dispose(); if(o.material&&!(o.userData&&o.userData.amShared)){ if(o.material.map) o.material.map.dispose(); o.material.dispose(); } amShellFree(o); }
    const num={};
    for(const r of SMR){
      const T=types.find(t=>t.id===r.at); if(!T) continue;
      num[r.at]=(num[r.at]||0)+1;
      if(amHidOf(types,r.at)||!r.T||!r.T.length) continue;
      const col=new THREE.Color(T.hex||'#38b000');
      // 494 (2): a copy that did not change keeps what it is drawn from — its triangles, their shading (amSynthDecor) and
      // its rim — and every object is built again, in this order, as before; it was all computed again for every copy
      const W=smDrawOf(r);
      const mm=amShellMesh(W.XP.slice(),col,(typeof T.op==='number')?T.op:0.75,(typeof T.design==='number')?T.design:0.6,W.D); mm.userData.smAt=r.at; mm.userData.smShell=true;   // 437 · 448
      smGroup.add(mm);
      // 383 (Eli, 30/09): the copy's rim, a thin opaque line in the layer's tone — drawn over the
      // model, as a polygon's outline is, so the edge reads where the model shows through
      { const L=W.L;
        if(L.length){ const lg=new THREE.BufferGeometry(); lg.setAttribute('position',new THREE.BufferAttribute(Float32Array.from(L),3));
          // 722 (Eli, 17/11): as a polygon's lines — tested for depth, pulled 20 cm toward the eye; seen through a see-through model
          const ln=new THREE.LineSegments(lg,amLineMat(new THREE.LineBasicMaterial({color:col,depthTest:false,transparent:true,opacity:1})));
          ln.userData.amThru=true;
          ln.userData.smLine=r.at; ln.userData.smReg=r; ln.renderOrder=999; smGroup.add(ln); } }
      let cx=0,cy=0,cz=0; const nv=r.X.length/3;
      for(let v=0;v<nv;v++){ cx+=r.X[v*3]; cy+=r.X[v*3+1]; cz+=r.X[v*3+2]; }
      // 373 (Eli, 30/09): "אני לא רוצה בכלל תגיות על הסימונים במשך המדידה; המספור שייך לדוח ולא
      // למדידה עצמה!" — no number and no label on a region here; the report numbers them
      mm.userData.smReg=r;
    }
    smRecolor(); rescaleFixed(); invalidate();
  }
  // 433: the wheel is the open layer's level — every region its brush marks, at once; undone as one step
  { const e=document.getElementById('smLevel');
    if(e){
      e.oninput=()=>{ const v=document.getElementById('smLevelV'); if(v) v.textContent=e.value;
        if(activeKind!=='area') return;
        const T=types[activeT]; if(!T) return;
        if(!smWheelFrom) smWheelFrom={at:T.id, from:smLevelOf(T)};
        T.sm=smWheelLevel();
        clearTimeout(smWheelT); smWheelT=setTimeout(smSyncNow,60); };
      e.onchange=()=>{ clearTimeout(smWheelT); const w=smWheelFrom; smWheelFrom=null;
        const T=w&&types.find(q=>q.id===w.at);
        if(T&&w.from!==smLevelOf(T)){ undoStack.push([['SML',{at:T.id,from:w.from,to:smLevelOf(T)}]]); redoStack.length=0; updateHB(); markDirty(); }
        smSyncNow(); };
    } }
  /* ---- 335ב: THE POLYGON ON THE MODEL -------------------------------------------------------
     Eli, 29/09 (option ג, approved): the three tools of an area layer read in ONE tone — the wall
     law, the colour decoded. A polygon is a plane with no texture of its own, and imitating the
     law over what is already drawn missed by up to 21 of 255 (measured), so its fill is painted
     ON THE MODEL: every sub-face within the polygon's band, seen along the polygon's normal, is
     cut along the outline and painted as a marking is. Where no model lies under it (Eli: "I do
     want the areas with no model under them painted too"), the fill lies on the plane itself, in
     the same law, the wall being the mean of the texture under the rest of the polygon (a neutral
     grey when there is none). Where there is no model is read on a grid of half a model edge; the
     outline stays exact. The area is still measured from the points. The same text runs in the
     measurement screen, the iPad and the report's viewer. */
  const PG_BAND_MIN=0.05, PG_GRID_MAX=120000;
  function pgPlane(pts){
    const n=[0,0,0], c=[0,0,0], m=pts.length;
    for(let i=0;i<m;i++){ const a=pts[i], b=pts[(i+1)%m];
      n[0]+=(a[1]-b[1])*(a[2]+b[2]); n[1]+=(a[2]-b[2])*(a[0]+b[0]); n[2]+=(a[0]-b[0])*(a[1]+b[1]);
      c[0]+=a[0]/m; c[1]+=a[1]/m; c[2]+=a[2]/m; }
    const L=Math.hypot(n[0],n[1],n[2])||1; for(let k=0;k<3;k++) n[k]/=L;
    const t=Math.abs(n[0])<0.9?[1,0,0]:[0,1,0];
    const e1=[n[1]*t[2]-n[2]*t[1], n[2]*t[0]-n[0]*t[2], n[0]*t[1]-n[1]*t[0]], l1=Math.hypot(e1[0],e1[1],e1[2])||1;
    for(let k=0;k<3;k++) e1[k]/=l1;
    const e2=[n[1]*e1[2]-n[2]*e1[1], n[2]*e1[0]-n[0]*e1[2], n[0]*e1[1]-n[1]*e1[0]];
    return {n:n, c:c, e1:e1, e2:e2};
  }
  function pgTo(pl,x,y,z){ const dx=x-pl.c[0], dy=y-pl.c[1], dz=z-pl.c[2];
    return [dx*pl.e1[0]+dy*pl.e1[1]+dz*pl.e1[2], dx*pl.e2[0]+dy*pl.e2[1]+dz*pl.e2[2], dx*pl.n[0]+dy*pl.n[1]+dz*pl.n[2]]; }
  function pgCross(A,B,C){ return (B[0]-A[0])*(C[1]-A[1])-(B[1]-A[1])*(C[0]-A[0]); }
  function pgInTri(p,A,B,C){ return pgCross(A,B,p)>=0&&pgCross(B,C,p)>=0&&pgCross(C,A,p)>=0; }
  // the outline in the plane, as counter-clockwise triangles (ear clipping)
  function pgEars(Q){
    let s=0; for(let i=0;i<Q.length;i++){ const a=Q[i], b=Q[(i+1)%Q.length]; s+=a[0]*b[1]-b[0]*a[1]; }
    const idx=Q.map((_,i)=>i); if(s<0) idx.reverse();
    const out=[]; let guard=0;
    while(idx.length>3&&guard++<4*Q.length+16){ let cut=false;
      for(let k=0;k<idx.length;k++){ const i0=idx[(k+idx.length-1)%idx.length], i1=idx[k], i2=idx[(k+1)%idx.length];
        const A=Q[i0], B=Q[i1], C=Q[i2]; if(pgCross(A,B,C)<=1e-14) continue;
        let hit=false; for(const j of idx){ if(j===i0||j===i1||j===i2) continue; if(pgInTri(Q[j],A,B,C)){ hit=true; break; } }
        if(hit) continue;
        out.push([A,B,C]); idx.splice(k,1); cut=true; break; }
      if(!cut) break; }
    if(idx.length===3){ const A=Q[idx[0]], B=Q[idx[1]], C=Q[idx[2]]; if(pgCross(A,B,C)>0) out.push([A,B,C]); }
    return out;
  }
  // a polygon (points [x,y, ...carried values]) clipped by a counter-clockwise triangle
  function pgClip(poly,T){
    let P=poly;
    for(let e=0;e<3&&P.length;e++){ const A=T[e], B=T[(e+1)%3], out=[];
      for(let i=0;i<P.length;i++){ const p=P[i], q=P[(i+1)%P.length], dp=pgCross(A,B,p), dq=pgCross(A,B,q);
        if(dp>=0) out.push(p);
        if((dp>=0)!==(dq>=0)){ const t=dp/(dp-dq); out.push(p.map((v,k)=>v+t*(q[k]-v))); } }
      P=out; }
    return P;
  }
  // the wall the fill takes where no model is: the texture under the cut parts, averaged by area
  // (linear rgb), or null while the texture has not arrived
  // a corner's place in the picture: the measurement screen keeps it as it came, in whole numbers of 65535; the others as fractions
  function uvAt(U,k){ return U.BYTES_PER_ELEMENT===2?Math.fround(U[k]/65535):U[k]; }
  function pgWallOf(surf,POS,U0,texAt){
    const s=[0,0,0]; let n=0;
    for(const q of surf){ const f=q.f, o=0, p=f*9, BB=q.bb, UV=[0,1,2,3,4,5].map(k=>uvAt(U0,f*6+k)); let u=0, v=0;
      for(let k=0;k<BB.length;k+=2){ const b1=BB[k], b2=BB[k+1];
        u+=UV[o]+b1*(UV[o+2]-UV[o])+b2*(UV[o+4]-UV[o]); v+=UV[o+1]+b1*(UV[o+3]-UV[o+1])+b2*(UV[o+5]-UV[o+1]); }
      const w=texAt?texAt(u/(BB.length/2),v/(BB.length/2)):null; if(!w) return null;
      const ax=POS[p+3]-POS[p], ay=POS[p+4]-POS[p+1], az=POS[p+5]-POS[p+2], bx=POS[p+6]-POS[p], by=POS[p+7]-POS[p+1], bz=POS[p+8]-POS[p+2];
      const A=0.5*Math.hypot(ay*bz-az*by,az*bx-ax*bz,ax*by-ay*bx);
      for(let k=0;k<3;k++) s[k]+=w[k]*A; n+=A; }
    return n>0?s.map(x=>x/n):null;
  }
  // the fill of one polygon: the cut parts of the model's sub-faces under it ({f, bb} — b1,b2 per
  // corner), the triangles on its plane where no model is, and the wall those take (linear rgb)
  function pgFill(pts,POS,UV,NF,texAt){
    const out={surf:[], air:[], wall:null};
    if(!pts||pts.length<3) return out;
    const pl=pgPlane(pts), Q=pts.map(p=>pgTo(pl,p[0],p[1],p[2]));
    const ears=pgEars(Q); if(!ears.length) return out;
    let dmax=0, lo=[Infinity,Infinity], hi=[-Infinity,-Infinity];
    for(const q of Q){ dmax=Math.max(dmax,Math.abs(q[2])); lo[0]=Math.min(lo[0],q[0]); lo[1]=Math.min(lo[1],q[1]); hi[0]=Math.max(hi[0],q[0]); hi[1]=Math.max(hi[1],q[1]); }
    const band=Math.max(PG_BAND_MIN,3*dmax);
    const bb3=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
    for(const p of pts) for(let k=0;k<3;k++){ bb3[k]=Math.min(bb3[k],p[k]); bb3[3+k]=Math.max(bb3[3+k],p[k]); }
    const R=band+1e-9, faces=[], F2=[], edges=[];
    for(let f=0;f<NF;f++){ const o=f*9;
      const cx=(POS[o]+POS[o+3]+POS[o+6])/3, cy=(POS[o+1]+POS[o+4]+POS[o+7])/3, cz=(POS[o+2]+POS[o+5]+POS[o+8])/3;
      if(cx<bb3[0]-R||cx>bb3[3]+R||cy<bb3[1]-R||cy>bb3[4]+R||cz<bb3[2]-R||cz>bb3[5]+R) continue;
      const a=pgTo(pl,POS[o],POS[o+1],POS[o+2]), b=pgTo(pl,POS[o+3],POS[o+4],POS[o+5]), c=pgTo(pl,POS[o+6],POS[o+7],POS[o+8]);
      if(Math.abs(a[2])>band||Math.abs(b[2])>band||Math.abs(c[2])>band) continue;
      if(Math.max(a[0],b[0],c[0])<lo[0]||Math.min(a[0],b[0],c[0])>hi[0]||Math.max(a[1],b[1],c[1])<lo[1]||Math.min(a[1],b[1],c[1])>hi[1]) continue;
      faces.push(f); F2.push([a,b,c]);
      if(edges.length<4096) edges.push(Math.hypot(b[0]-a[0],b[1]-a[1]),Math.hypot(c[0]-b[0],c[1]-b[1])); }
    // the model's sub-faces, cut along the outline
    for(let i=0;i<faces.length;i++){ const [a,b,c]=F2[i], sub=[[a[0],a[1],0,0],[b[0],b[1],1,0],[c[0],c[1],0,1]];
      const bbx=[Math.min(a[0],b[0],c[0]),Math.min(a[1],b[1],c[1]),Math.max(a[0],b[0],c[0]),Math.max(a[1],b[1],c[1])], BB=[];
      for(const T of ears){
        if(Math.max(T[0][0],T[1][0],T[2][0])<bbx[0]||Math.min(T[0][0],T[1][0],T[2][0])>bbx[2]||
           Math.max(T[0][1],T[1][1],T[2][1])<bbx[1]||Math.min(T[0][1],T[1][1],T[2][1])>bbx[3]) continue;
        const P=pgClip(sub,T); if(P.length<3) continue;
        for(let k=1;k+1<P.length;k++){ const q=[P[0],P[k],P[k+1]];
          if(Math.abs(pgCross(q[0],q[1],q[2]))<1e-16) continue;
          for(const v of q) BB.push(v[2],v[3]); } }
      if(!BB.length) continue;
      out.surf.push({f:faces[i], bb:BB}); }
    out.wall=pgWallOf(out.surf,POS,UV,texAt);
    // where there is no model: a grid of half a model edge over the plane, what no sub-face covers
    edges.sort((x,y)=>x-y);
    const med=edges.length?edges[edges.length>>1]:0, W=hi[0]-lo[0], H=hi[1]-lo[1];
    let h=med>0?med/2:Math.sqrt(W*H/2000); h=Math.max(h,Math.sqrt(W*H/PG_GRID_MAX),1e-6);
    const nx=Math.max(1,Math.ceil(W/h)), ny=Math.max(1,Math.ceil(H/h)), cov=new Uint8Array(nx*ny);
    for(const [a,b,c] of F2){ const s=pgCross(a,b,c)<0?[a,c,b]:[a,b,c];
      const i0=Math.max(0,Math.floor((Math.min(a[0],b[0],c[0])-lo[0])/h)), i1=Math.min(nx-1,Math.floor((Math.max(a[0],b[0],c[0])-lo[0])/h));
      const j0=Math.max(0,Math.floor((Math.min(a[1],b[1],c[1])-lo[1])/h)), j1=Math.min(ny-1,Math.floor((Math.max(a[1],b[1],c[1])-lo[1])/h));
      for(let j=j0;j<=j1;j++) for(let i=i0;i<=i1;i++){ const p=[lo[0]+(i+0.5)*h, lo[1]+(j+0.5)*h];
        if(pgInTri(p,s[0],s[1],s[2])) cov[j*nx+i]=1; } }
    const P3=(x,y)=>[pl.c[0]+x*pl.e1[0]+y*pl.e2[0], pl.c[1]+x*pl.e1[1]+y*pl.e2[1], pl.c[2]+x*pl.e1[2]+y*pl.e2[2]];
    for(let j=0;j<ny;j++) for(let i=0;i<nx;i++){ if(cov[j*nx+i]) continue;
      const x0=lo[0]+i*h, y0=lo[1]+j*h, sq=[[x0,y0],[x0+h,y0],[x0+h,y0+h],[x0,y0+h]];
      for(const T of ears){
        if(Math.max(T[0][0],T[1][0],T[2][0])<x0||Math.min(T[0][0],T[1][0],T[2][0])>x0+h||
           Math.max(T[0][1],T[1][1],T[2][1])<y0||Math.min(T[0][1],T[1][1],T[2][1])>y0+h) continue;
        const P=pgClip(sq,T); if(P.length<3) continue;
        for(let k=1;k+1<P.length;k++) for(const v of [P[0],P[k],P[k+1]]) out.air.push(...P3(v[0],v[1])); } }
    return out;
  }
  /* ---- end 335ב polygon core ---------------------------------------------------------------- */
  // 703: the part of a polygon its own layer's brush marking covers — a place marked both ways counts once
  // 703 (Eli, 13/11: "כן לשלושתן"): how much of a polygon — of its own area on its plane — the SAME layer's brush marking
  // covers, 0..1. A place marked both ways is counted once: the brush's number stays, and the polygon adds only what it
  // covers beyond the marking. F is pgFill's answer for these points; markOf(f) says what the brush holds of sub-face f:
  // 0 (nothing), 1 (all of it), or the pieces of its cut (b1,b2 per corner, six numbers a triangle — as F's own bb).
  // Exact, with no sampling: within each sub-face the polygon's pieces are cut against the brush's, in the sub-face's own
  // barycentrics, and a sub-face's part weighs what it measures on the polygon's plane. What of the polygon lies over no
  // model is never covered. No marking under it: 0 exactly — and the layer's sum is the one it was
  function pgCover(pts,F,POS,markOf){
    if(!F||!F.surf||!F.surf.length||!pts||pts.length<3) return 0;
    const pl=pgPlane(pts); let plane=0;
    for(const E of pgEars(pts.map(p=>pgTo(pl,p[0],p[1],p[2])))) plane+=pgCross(E[0],E[1],E[2])/2;
    if(!(plane>0)) return 0;
    // a bb list as counter-clockwise triangles (pgClip's clip side must be one)
    const tri=bb=>{ const L=[]; for(let i=0;i+5<bb.length;i+=6){ const t=[[bb[i],bb[i+1]],[bb[i+2],bb[i+3]],[bb[i+4],bb[i+5]]], c=pgCross(t[0],t[1],t[2]);
        if(Math.abs(c)<1e-15) continue; L.push(c<0?[t[0],t[2],t[1]]:t); } return L; };
    let cov=0;
    for(const s of F.surf){ const m=markOf(s.f); if(!m) continue;
      const o=s.f*9, a=pgTo(pl,POS[o],POS[o+1],POS[o+2]), b=pgTo(pl,POS[o+3],POS[o+4],POS[o+5]), c=pgTo(pl,POS[o+6],POS[o+7],POS[o+8]);
      const pa=Math.abs(pgCross(a,b,c))/2; if(!(pa>0)) continue;      // the sub-face on the plane
      const A=tri(s.bb); let fr=0;                                    // fr: the share of the sub-face both hold (its barycentric cross is 1)
      if(m===1){ for(const t of A) fr+=pgCross(t[0],t[1],t[2]); }
      else{ const B=tri(m); for(const x of A) for(const y of B){ const P=pgClip(x,y); for(let k=1;k+1<P.length;k++) fr+=Math.abs(pgCross(P[0],P[k],P[k+1])); } }
      cov+=fr*pa; }
    return Math.max(0,Math.min(1,cov/plane));
  }
  // 335ב: the texture's colour under a point (linear rgb) — read once from a small copy of the image
  let pgPix=null;
  function pgTexAt(u,v){
    if(!pgPix){ const im=tex&&tex.image; if(!im||!im.width) return null;
      if(tex.userData&&tex.userData.small){ if(!tex.userData.small.d) return null; pgPix=tex.userData.small; }   // taken as it was read (amTexLoad)
      else try{ const S=256, cv=document.createElement('canvas'); cv.width=S; cv.height=S; const cx=cv.getContext('2d');
        cx.drawImage(im,0,0,S,S); pgPix={S:S, d:cx.getImageData(0,0,S,S).data}; }catch(e){ return null; } }
    const S=pgPix.S, x=Math.min(S-1,Math.max(0,Math.floor(u*S))), y=Math.min(S-1,Math.max(0,Math.floor((1-v)*S))), o=(y*S+x)*4, d=pgPix.d;
    const dc=c=>{ c/=255; return c<=0.04045?c/12.92:Math.pow((c+0.055)/1.055,2.4); };
    return [dc(d[o]),dc(d[o+1]),dc(d[o+2])];
  }
  function pgEnc(l){ l=Math.max(0,Math.min(1,l)); return l<=0.0031308?l*12.92:1.055*Math.pow(l,1/2.4)-0.055; }
  var pgMatC=null;
  function pgMat(){
    if(!pgMatC){ pgMatC=new THREE.MeshBasicMaterial({map:tex,side:THREE.DoubleSide,polygonOffset:true,
        polygonOffsetFactor:-1,polygonOffsetUnits:-4}); pgMatC.onBeforeCompile=mat.onBeforeCompile; }
    pgMatC.transparent=mat.transparent; pgMatC.opacity=mat.opacity; pgMatC.depthWrite=mat.depthWrite;
    return pgMatC;
  }
  // a polygon's fill as meshes in the wall's law: its cut parts on the model (the model's texture,
  // a shared material), and its triangles on the plane where no model is (a 1x1 texture of the wall)
  function pgMeshes(F,T){
    const col=T.color||[0.220,0.690,0.000], op=(typeof T.op==='number')?T.op:0.75, de=(typeof T.design==='number')?T.design:0.6, out=[];
    const attrs=(g,n,pf)=>{ const C=new Float32Array(n*3);
      for(let k=0;k<n;k++){ C[k*3]=col[0]; C[k*3+1]=col[1]; C[k*3+2]=col[2]; }
      g.setAttribute('aCol',new THREE.BufferAttribute(C,3)); g.setAttribute('aFlat',new THREE.BufferAttribute(new Float32Array(n).fill(op),1));
      g.setAttribute('aDes',new THREE.BufferAttribute(new Float32Array(n).fill(de),1)); g.setAttribute('aPatch',new THREE.BufferAttribute(pf,1)); };
    let nv=0; for(const s of F.surf) nv+=s.bb.length/2;
    if(nv){ const X=new Float32Array(nv*3), U=new Float32Array(nv*2), PF=new Float32Array(nv); let o=0;
      for(const s of F.surf){ const f=s.f, q=f*9, w=f*6, pp=(f>=PATCH0)?1:0;
        for(let k=0;k<s.bb.length;k+=2){ const b1=s.bb[k], b2=s.bb[k+1];
          for(let c=0;c<3;c++) X[o*3+c]=pos[q+c]+b1*(pos[q+3+c]-pos[q+c])+b2*(pos[q+6+c]-pos[q+c]);
          for(let c=0;c<2;c++){ const t=uvAt(uv,w+c); U[o*2+c]=t+b1*(uvAt(uv,w+2+c)-t)+b2*(uvAt(uv,w+4+c)-t); }
          PF[o]=pp; o++; } }
      const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(X,3));
      g.setAttribute('uv',new THREE.BufferAttribute(U,2)); attrs(g,nv,PF);
      const m=new THREE.Mesh(g,pgMat()); m.userData.amShared=true; m.userData.amWL=true; m.renderOrder=1; out.push(m); }
    const na=F.air.length/3;
    if(na){ const w=F.wall||[0.2140,0.2140,0.2140];       // no wall known: a neutral grey (sRGB 0.5)
      const t=new THREE.DataTexture(new Uint8Array([Math.round(pgEnc(w[0])*255),Math.round(pgEnc(w[1])*255),Math.round(pgEnc(w[2])*255),255]),1,1);
      if('SRGBColorSpace' in THREE) t.colorSpace=THREE.SRGBColorSpace; t.needsUpdate=true;
      const mt=new THREE.MeshBasicMaterial({map:t,side:THREE.DoubleSide}); mt.onBeforeCompile=mat.onBeforeCompile;
      mt.transparent=mat.transparent; mt.opacity=mat.opacity; mt.depthWrite=mat.depthWrite;
      const g=new THREE.BufferGeometry(); g.setAttribute('position',new THREE.BufferAttribute(Float32Array.from(F.air),3));
      g.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(na*2).fill(0.5),2)); attrs(g,na,new Float32Array(na));
      const m=new THREE.Mesh(g,mt); m.userData.amWL=true; m.renderOrder=1; out.push(m); }
    return out;
  }
  // 713 (Eli, 14/11: "אני רוצה שיבנה פוליגון בין הנקודות, ואני רוצה שזה מה שיראו גם משטח בין הנקודות, אם הוא חותך את המשטח
  // יראו את זה, וזה גם מה שימדד, ולא פני השטח של המודל"; the plan: "כן, לבנות"): a polygon is the surface between its
  // points, and what is drawn is what is measured — the very triangles its area is summed on (tris: index triples into
  // pts, the measuring triangulation of the screen), as ONE built body in the layer's colour (amShellMesh: the look, the
  // opacity and the design of every built surface, 04/10). It is tested for depth against the model: where it passes
  // under the model's surface it is hidden, and the line where the two meet is the edge seen; through a see-through model
  // it shows (amThru, 715). The fill painted on the model (pgFill, 335ב) is no longer drawn — it stays for 703's cover.
  // The tilt: where the body lies ON a near-flat wall its depth and the wall's are all but one, and which of them wins a
  // pixel is noise; a depth bias of the smallest step toward the eye settles only such ties (amPolyTiltOn — Eli chooses
  // by pictures; the recommended default is on)
  var amPolyTiltOn=true;
  function amPolyBody(pts,tris,col,op,des){
    if(!tris||!tris.length) return null;
    const XP=new Float32Array(tris.length*9); let o=0;
    for(const t of tris) for(let k=0;k<3;k++){ const q=pts[t[k]]; XP[o++]=q[0]; XP[o++]=q[1]; XP[o++]=q[2]; }
    const mm=amShellMesh(XP,col,op,des), m=mm.material;
    m.polygonOffset=!!amPolyTiltOn; m.polygonOffsetFactor=-1; m.polygonOffsetUnits=-4;
    mm.userData.pgBody=true;
    return (typeof amThru==='function')?amThru(mm):mm;
  }
  /* 336 (Eli, 29/09): ONE running number per layer, whatever the method — "the numbering of
     the measurements in one layer has to be continuous, also when they are by different
     methods". The polygons first, in marking order (a ring still being drawn takes the next
     number, so its identity does not change when it closes); then the smoothed regions, in
     marking order; then — in the report only — the brush's patches, whose count the report's
     tiny-area threshold decides and which this screen therefore cannot know. The number is
     computed, never stored. */
  function amMeasNo(at,kind,i){
    const np=polys.filter(q=>q.at===at).length+((typeof curPoly!=='undefined'&&curPoly&&curPoly.at===at&&curPoly.pts.length)?1:0);   // the ring being drawn counts where there is one
    if(kind==='p') return i+1;
    if(kind==='s') return np+i+1;
    return np+SMR.filter(q=>q.at===at).length+i+1;          // 'b': the i-th patch of the brush (336)
  }
  function amMeasText(at,kind,i){
    if(kind==='s'){ const r=SMR.filter(q=>q.at===at)[i];
      return amMeasNo(at,'s',i)+' : '+amS(r?r.area:0,2).toFixed(2)+' מ״ר · מוחלק '+(r?r.level:0); }
    const L=polys.filter(q=>q.at===at), P=(i<L.length)?L[i]:curPoly;
    return amMeasNo(at,'p',i)+' : '+amS(P?P.area:0,2).toFixed(2)+' מ״ר';
  }
  let pgWait=setInterval(()=>{ if(!pgTexAt(0.5,0.5)) return; clearInterval(pgWait);
    if(polys.some(P=>P._fill&&!P._fill.wall&&P._fill.surf.length)) polyRebuild(); },500);
  function polyRebuild(){
    for(const o of amGroupOut(polyGroup)){
      if(o.userData&&o.userData.pgBody) amShellFree(o);   // 713: a body's corner lines
      if(o.geometry&&o.geometry!==amPtBall.g)o.geometry.dispose();
      if(o.material&&!(o.userData&&o.userData.amShared)){if(o.material.map)o.material.map.dispose();o.material.dispose();}
    }
    polyGroup.userData.amThru=true;     // 722: in a see-through model the whole group is drawn in (2a) once (amSeeRender)
    let _grab=null; try{ _grab=amGrab; }catch(_){}   // 722: what is being dragged (a screen that has no dragging, or has not come to its line yet: none)
    const draw=(P,open)=>{
      const T=types.find(t=>t.id===P.at)||types[0];
      const col=new THREE.Color((T&&T.hex)||'#38b000');
      // The layer's opacity is the WHOLE layer's (Eli, 24/09: "השקיפות צריכה לעבוד על כל
      // השכבה, גם על קווי המתאר") — the outline and its corners fade with the fill. The
      // number tag stays opaque: it is read, not seen through.
      const _op=(T&&typeof T.op==='number')?T.op:0.75;
      // ALWAYS in the transparent pass, even at 100% (24/09): an opaque overlay is drawn in the
      // opaque pass, BEFORE the transparent model and layers, which then paint over it — the
      // ruler vanished at 100% and came back at 99% (Eli).
      // 449 (Eli, 05/10: "the polygon does not draw — no points appear on a tap"): a ring still being drawn
      // shows its points and lines whole — they are the drawing's aid; at the layer's opacity (14% on his
      // work) they were all but invisible. A closed ring fades with its layer, as before (24/09)
      // 722 (Eli, 17/11: the lines "נראים … גם דרך קירות ומכל מקום במודל"): a closed ring's lines and points are tested
      // for depth, pulled 20 cm toward the eye (amLineMat) — a bump does not cut them, a wall hides them. A ring still
      // being drawn (449) and a ring whose point is being dragged are drawn whole, over everything, as all were
      const _whole=open||(!!_grab&&_grab.ring===P);
      const _lm=()=>({color:col,depthTest:false,transparent:true,opacity:open?1:_op});
      for(const q of P.pts){
        const m=new THREE.Mesh(amPtBall(),
          amLineMat(new THREE.MeshBasicMaterial(_lm()),_whole));
        m.position.set(q[0],q[1],q[2]); m.renderOrder=999; m.userData.pgAt=P.at; m.userData.pgOpen=!!open;   // 545
        polyGroup.add(m); keepOnScreen(m,RUL_PT_K);
      }
      const n=P.pts.length, lp=[];
      for(let i=0;i+1<n||(!open&&i<n);i++){
        const s=amLinePts(P.pts[i],P.pts[(i+1)%n]);   // 722: in short pieces — the pull is of the vertices
        for(let k=lp.length?1:0;k<s.length;k++) lp.push(s[k]); }
      if(lp.length){                       // 1163: one line for the ring, not one for every side
        const ln=new THREE.Line(new THREE.BufferGeometry().setFromPoints(lp),amLineMat(new THREE.LineBasicMaterial(_lm()),_whole));
        ln.renderOrder=999; ln.userData.pgAt=P.at; ln.userData.pgOpen=!!open; polyGroup.add(ln);   // 545
      }
      if(open) return;
      // 713: the polygon's own surface — the triangles polyArea sums — as one built body (amPolyBody). Its tags are a
      // smoothed copy's (smAt, smShell): the layer's colour, opacity and design reach it by the same road (smRecolor),
      // and `ring` is what a press on it finds (amRingAt)
      { const mm=amPolyBody(P.pts,polyTriangles(P.pts),col,_op,(T&&typeof T.design==='number')?T.design:0.6);
        if(mm){ mm.userData.smAt=P.at; mm.userData.smShell=true; mm.userData.ring=P; polyGroup.add(mm); } }
      let cx=0,cy=0,cz=0; for(const q of P.pts){cx+=q[0];cy+=q[1];cz+=q[2];}
      // 265: the ring is numbered 1..n WITHIN ITS LAYER, in marking order — the ruler's
      // rule, and the order the report lists the layer's rings in. A ring still being
      // drawn takes the next number, so its identity does not change when it closes.
      const _pi=polys.filter(q=>q.at===P.at).indexOf(P);
      const _pk=(_pi>=0)?_pi:polys.filter(q=>q.at===P.at).length;
      // 373: no number and no label on a ring in the measurement — the report numbers it
    };
    for(const P of polys) if(!amHidOf(types,P.at)) draw(P,false);
    if(curPoly&&curPoly.pts.length) draw(curPoly,true);
    smRebuild();                      // 329: the smoothed copies follow the layers too
    rescaleFixed(); invalidate();
    // 714 (Eli, 14/11: "וגם פה (פוליגון) השטח לא מתעדכן עד שאני לוחץ על השכבה, צריך בדיקה רוחבית של זה"): a layer's area on its
    // chip holds its closed polygons, and it was counted (updateArea) only by the acts that remembered to ask — a polygon
    // closed by hand did not, and the chip stood behind the ring's own label until a chip was clicked (buildChips counts).
    // The polygons' rebuild — every act on them passes here — asks for the count itself when the closed rings are not the
    // ones it last saw: once, shortly after (a point being dragged asks at every move; the count is of every sub-face)
    { let s=''; for(const P of polys) s+=P.at+':'+P.area+';';
      if(s!==amPolySig){ amPolySig=s; if(typeof updateArea==='function') amAreaSoon(); } }
  }
  // 714: the areas counted once, 150 ms after the last asking; a count that runs meanwhile (updateArea) takes the asking with it
  var amPolySig='', amAreaT=0;
  function amAreaSoon(){ if(amAreaT) clearTimeout(amAreaT); amAreaT=setTimeout(()=>{ amAreaT=0; updateArea(); },150); }
  function amPolyPick(e,el,cam,ray,pts,cast){
    // one click of a polygon: back on the first point (14 px, three points or more) closes it;
    // otherwise the ray's hit is the next point; nothing under the cursor, nothing
    const r=el.getBoundingClientRect(), px=e.clientX-r.left, py=e.clientY-r.top;
    if(pts&&pts.length>=3){
      const v=new THREE.Vector3(...pts[0]).project(cam);
      const d=Math.hypot((v.x+1)*(r.width/2)-px,(1-v.y)*(r.height/2)-py);
      if(d<14) return {close:true};
    }
    const ndc=new THREE.Vector2((px/r.width)*2-1,-(py/r.height)*2+1);
    ray.setFromCamera(ndc,cam);
    const hit=cast(ray);
    if(!hit.length) return null;
    return {p:[hit[0].point.x,hit[0].point.y,hit[0].point.z]};
  }
  function polyAt(e){
    // 470: the click itself — the close on the first point, the ray's point — is amPolyPick, shared
    // with the training screen's crop polygon
    const k=amPolyPick(e,el,camera,ray,curPoly&&curPoly.pts,r=>r.intersectObject(mesh,false));
    if(!k) return;
    if(k.close){                                 // back on the first point: close it
      amPolyClose((types[activeT]||types[0]).id); return;
    }
    if(!curPoly) curPoly={at:(types[activeT]||types[0]).id,pts:[],area:0};
    curPoly.pts.push(k.p); amPtRedo.length=0;   // 812: a new point — what Ctrl+Z took back is not given again
    polyRebuild();
    if(typeof updateHB==='function') updateHB();   // 527: ↶ is live while a polygon is open — it takes back its last point
  }
  function amPolyOp(pts,dir){
    // the crop's shape: {t:'poly', m, p (the points), c u v n (the frame), b (the band), s}.
    // FLAT (no dir): the polygon's own plane — polyPlane's centre, Newell normal and axes — and a
    // band of the points' largest distance from it + 10 cm. DEEP: the plane across the view
    // direction dir at closing, through the points' centre; no band — the prism has no depth limit
    const m=pts.length, p=[];
    for(const q of pts) p.push(q[0],q[1],q[2]);
    if(!dir){
      const B=polyPlane(pts); let b=0;
      for(const q of pts) b=Math.max(b,Math.abs((q[0]-B.c[0])*B.n[0]+(q[1]-B.c[1])*B.n[1]+(q[2]-B.c[2])*B.n[2]));
      return {t:'poly',m:'flat',p:p,c:B.c,u:B.u,v:B.v,n:B.n,b:b+0.10,s:1};
    }
    const L=Math.hypot(dir[0],dir[1],dir[2])||1, nx=dir[0]/L, ny=dir[1]/L, nz=dir[2]/L;
    let cx=0,cy=0,cz=0; for(const q of pts){cx+=q[0];cy+=q[1];cz+=q[2];}
    // the axes as polyPlane picks them: off the normal's smallest component
    const ax=Math.abs(nx)<Math.abs(ny)?(Math.abs(nx)<Math.abs(nz)?[1,0,0]:[0,0,1])
                                      :(Math.abs(ny)<Math.abs(nz)?[0,1,0]:[0,0,1]);
    let ux=ax[1]*nz-ax[2]*ny, uy=ax[2]*nx-ax[0]*nz, uz=ax[0]*ny-ax[1]*nx;
    const ul=Math.hypot(ux,uy,uz); ux/=ul; uy/=ul; uz/=ul;
    return {t:'poly',m:'deep',p:p,c:[cx/m,cy/m,cz/m],u:[ux,uy,uz],v:[ny*uz-nz*uy,nz*ux-nx*uz,nx*uy-ny*ux],n:[nx,ny,nz],b:0,s:1};
  }
  var amPolyKind='plane';                     // 'plane' — the polygon's own area, as always; 'model' — marks the surface
  var AM_POLY_FRONT=0.17, AM_POLY_STEP=0.15, AM_POLY_SPECK=0.01;   // facing: within some 80° of the points' side; a step this deep at most is crossed (a joint, a ledge), m; a speck — of the polygon's area, of a square metre at most
  // the polygon as the act keeps it: the points rounded as a stroke's (the act on the screen and the one read back are the same)
  function amPolyMarkOp(pts){ const e5=v=>Math.round(v*1e5)/1e5, P=pts.map(p=>p.map(e5)), o=amPolyOp(P,polyPlane(P).n);
    const k=(typeof amCropSnap==='function')?amCropSnap():null; if(k) o.k=k;   // 721: the display crops that are on cut it at their walls, as a stroke
    return o; }
  // a triangle (its corners in the polygon's frame) against the outline: 0 — outside, 1 — all inside, 2 — on the line
  function amPolyTri(Q,T){ const m=Q.length>>1, sd=(ax,ay,bx,by,x,y)=>(bx-ax)*(y-ay)-(by-ay)*(x-ax);
    const inp=(x,y)=>{ let s=false; for(let i=0,j=m-1;i<m;j=i++){ const ay=Q[2*j+1], by=Q[2*i+1]; if((ay>y)!==(by>y)&&x<Q[2*j]+(y-ay)*(Q[2*i]-Q[2*j])/(by-ay)) s=!s; } return s; };
    const a=inp(T[0],T[1]), b=inp(T[2],T[3]), c=inp(T[4],T[5]); if(a!==b||b!==c) return 2;
    for(let i=0,j=m-1;i<m;j=i++){ const ax=Q[2*j], ay=Q[2*j+1], bx=Q[2*i], by=Q[2*i+1];
      for(let e=0;e<6;e+=2){ const g=(e+2)%6, px=T[e], py=T[e+1], qx=T[g], qy=T[g+1];
        if((sd(ax,ay,bx,by,px,py)>0)!==(sd(ax,ay,bx,by,qx,qy)>0)&&(sd(px,py,qx,qy,ax,ay)>0)!==(sd(px,py,qx,qy,bx,by)>0)) return 2; } }
    const x=Q[0], y=Q[1], d1=sd(T[0],T[1],T[2],T[3],x,y), d2=sd(T[2],T[3],T[4],T[5],x,y), d3=sd(T[4],T[5],T[0],T[1],x,y);
    if((d1>=0&&d2>=0&&d3>=0)||(d1<=0&&d2<=0&&d3<=0)) return 2;                 // the whole polygon inside the sub-face
    return a?1:0; }
  // which sub-faces it marks: {ins — whole, edge — on the outline}
  function amPolyRegion(g){
    const c=g.c, u=g.u, v=g.v, n=g.n, m=(g.p.length/3)|0; amPolyField(g,c[0],c[1],c[2]); const Q=g._q;   // the outline in the polygon's frame
    let lx=Infinity, ly=Infinity, hx=-Infinity, hy=-Infinity, A=0;
    for(let i=0,j=m-1;i<m;j=i++){ const x=Q[2*i], y=Q[2*i+1]; lx=Math.min(lx,x); hx=Math.max(hx,x); ly=Math.min(ly,y); hy=Math.max(hy,y); A+=Q[2*j]*y-x*Q[2*j+1]; }
    A=Math.abs(A)/2;
    const K=(g.k&&g.k.length)?g.k.map(amCropPrep):null, T=[0,0,0,0,0,0], F=[], on=[], faceN=OFF.length-1, ix=new Int32Array(faceN).fill(-1), fo=[];
    for(let f=0;f<N;f++){
      const o=f*9, dx=cen[f*3]-c[0], dy=cen[f*3+1]-c[1], dz=cen[f*3+2]-c[2], x=dx*u[0]+dy*u[1]+dz*u[2], y=dx*v[0]+dy*v[1]+dz*v[2];
      let R=0; for(let k=0;k<9;k+=3){ const a=pos[o+k]-cen[f*3], b=pos[o+k+1]-cen[f*3+1], d=pos[o+k+2]-cen[f*3+2], q=a*a+b*b+d*d; if(q>R) R=q; } R=Math.sqrt(R);
      if(x<lx-R||x>hx+R||y<ly-R||y>hy+R) continue;
      const d=amPolyField(g,cen[f*3],cen[f*3+1],cen[f*3+2]); if(d>=R&&d>0) continue;
      let w=1; if(d>-R){ for(let k=0;k<3;k++){ const a=pos[o+k*3]-c[0], b=pos[o+k*3+1]-c[1], e=pos[o+k*3+2]-c[2]; T[2*k]=a*u[0]+b*u[1]+e*u[2]; T[2*k+1]=a*v[0]+b*v[1]+e*v[2]; }
        w=amPolyTri(Q,T); if(!w) continue; }
      if(K){ let h=-Infinity; for(const q of K) h=Math.max(h,amCropF1(q,cen[f*3],cen[f*3+1],cen[f*3+2])); if(h>=R&&h>0) continue; if(h>-R) w=2; }
      F.push(f); on.push(w); const a=FACEOF[f]; if(ix[a]<0){ ix[a]=fo.length; fo.push(a); } }
    const nf=fo.length, none={ins:[], edge:[]}; if(!nf) return none;
    // the faces they are of: which way each looks, its corners (found among its sub-faces': the farthest from the middle, the
    // farthest from that one, the farthest from the line between them), and how deep it reaches along the normal
    const nd=new Float64Array(nf), ar=new Float64Array(nf), lo=new Float64Array(nf).fill(Infinity), hi=new Float64Array(nf).fill(-Infinity), vid=new Int32Array(nf*3);
    let hs=1024; while(hs<nf*6) hs*=2; const HX=new Float64Array(hs), HY=new Float64Array(hs), HZ=new Float64Array(hs), HI=new Int32Array(hs).fill(-1); let nv=0;
    const weld=(x,y,z)=>{ x=Math.round(x*1e5); y=Math.round(y*1e5); z=Math.round(z*1e5); let h=(Math.imul(x,73856093)^Math.imul(y,19349663)^Math.imul(z,83492791)); h^=h>>>15; h&=hs-1;
      while(HI[h]>=0&&!(HX[h]===x&&HY[h]===y&&HZ[h]===z)) h=(h+1)&(hs-1); if(HI[h]<0){ HI[h]=nv++; HX[h]=x; HY[h]=y; HZ[h]=z; } return HI[h]; };
    for(let i=0;i<nf;i++){ const a=OFF[fo[i]]*9, b=OFF[fo[i]+1]*9; let mx=0, my=0, mz=0; for(let k=a;k<b;k+=3){ mx+=pos[k]; my+=pos[k+1]; mz+=pos[k+2]; } const q=(b-a)/3; mx/=q; my/=q; mz/=q;
      const far=(x,y,z)=>{ let at=a, e=-1; for(let k=a;k<b;k+=3){ const s=(pos[k]-x)**2+(pos[k+1]-y)**2+(pos[k+2]-z)**2; if(s>e){ e=s; at=k; } } return at; };
      const p=far(mx,my,mz), r=far(pos[p],pos[p+1],pos[p+2]), ex=pos[r]-pos[p], ey=pos[r+1]-pos[p+1], ez=pos[r+2]-pos[p+2]; let s=p, e=-1;
      for(let k=a;k<b;k+=3){ const X=pos[k]-pos[p], Y=pos[k+1]-pos[p+1], Z=pos[k+2]-pos[p+2], w=(ey*Z-ez*Y)**2+(ez*X-ex*Z)**2+(ex*Y-ey*X)**2; if(w>e){ e=w; s=k; } }
      [p,r,s].forEach((k,j)=>{ vid[i*3+j]=weld(pos[k],pos[k+1],pos[k+2]); });
      const x1=pos[a+3]-pos[a], y1=pos[a+4]-pos[a+1], z1=pos[a+5]-pos[a+2], x2=pos[a+6]-pos[a], y2=pos[a+7]-pos[a+1], z2=pos[a+8]-pos[a+2];
      const X=y1*z2-z1*y2, Y=z1*x2-x1*z2, Z=x1*y2-y1*x2, L=Math.hypot(X,Y,Z)||1; nd[i]=(X*n[0]+Y*n[1]+Z*n[2])/L; }
    // the faces the points lie on (each point is on the outline: its sub-face is one the line crosses), and the side they look to
    const seeds=new Set(); let side=0;
    for(let k=0;k<m;k++){ const x=g.p[3*k], y=g.p[3*k+1], z=g.p[3*k+2]; let at=-1, e=Infinity;
      for(let i=0;i<F.length;i++){ if(on[i]!==2) continue; const f=F[i], w=ccPtTri(x,y,z,pos,f*9); if(w<e){ e=w; at=f; } }
      if(at>=0){ const i=ix[FACEOF[at]]; if(!seeds.has(i)){ seeds.add(i); side+=nd[i]; } } }
    if(!seeds.size) return none; if(side<0) for(let i=0;i<nf;i++) nd[i]=-nd[i];
    for(let i=0;i<F.length;i++){ const f=F[i], j=ix[FACEOF[f]], o=f*9; ar[j]+=area[f]; for(let k=0;k<9;k+=3){ const w=(pos[o+k]-c[0])*n[0]+(pos[o+k+1]-c[1])*n[1]+(pos[o+k+2]-c[2])*n[2]; if(w<lo[j]) lo[j]=w; if(w>hi[j]) hi[j]=w; } }
    // which of the surface is the points' own: from the points outward over a grid in the polygon's plane, as long as the next
    // place is no deeper or higher than a joint or a ledge (AM_POLY_STEP, beside what the slope itself makes). By place and not by
    // the model's own joining: a model made of bodies that only touch (a drawing's: a wall of courses, a ledge, a cladding) is one
    // surface to the eye, and the back of a wall, a room behind an opening, are a jump. A surface with another body lying right
    // on it is buried, and is not of it
    const front=i=>nd[i]>AM_POLY_FRONT, step=amSin(AM_POLY_STEP), touch=amSin(0.01), W=hx-lx, H=hy-ly, s=Math.max(amSin(0.005),Math.sqrt(W*H)/350,Math.max(W,H)/2000);
    const nx=Math.max(1,Math.ceil(W/s)), ny=Math.max(1,Math.ceil(H/s)), inside=new Uint8Array(nx*ny);
    for(let b=0;b<ny;b++){ const y=ly+(b+0.5)*s, X=[]; for(let i=0,j=m-1;i<m;j=i++){ const ay=Q[2*j+1], by=Q[2*i+1]; if((ay>y)!==(by>y)) X.push(Q[2*j]+(y-ay)*(Q[2*i]-Q[2*j])/(by-ay)); }
      X.sort((p,q)=>p-q); for(let k=0;k+1<X.length;k+=2) for(let a=Math.max(0,Math.ceil((X[k]-lx)/s-0.5)), e=Math.min(nx-1,Math.floor((X[k+1]-lx)/s-0.5));a<=e;a++) inside[b*nx+a]=1; }
    // every place's crossings with the surface: the cell, how high along the normal, the sub-face's place in F
    let cap=1<<16, HC=new Int32Array(cap), HW=new Float64Array(cap), HF=new Int32Array(cap), nh=0;
    const all=new Int32Array(F.length), took=new Int32Array(F.length), cx=new Float64Array(F.length), cy=new Float64Array(F.length), cw=new Float64Array(F.length);
    for(let i=0;i<F.length;i++){ const f=F[i], o=f*9, X=[], Y=[], Z=[]; for(let k=0;k<9;k+=3){ const a=pos[o+k]-c[0], b=pos[o+k+1]-c[1], d=pos[o+k+2]-c[2]; X.push(a*u[0]+b*u[1]+d*u[2]); Y.push(a*v[0]+b*v[1]+d*v[2]); Z.push(a*n[0]+b*n[1]+d*n[2]); }
      cx[i]=(X[0]+X[1]+X[2])/3; cy[i]=(Y[0]+Y[1]+Y[2])/3; cw[i]=(Z[0]+Z[1]+Z[2])/3;
      const D=(X[1]-X[0])*(Y[2]-Y[0])-(X[2]-X[0])*(Y[1]-Y[0]); if(Math.abs(nd[ix[FACEOF[f]]])<=AM_POLY_FRONT||Math.abs(D)<1e-14) continue;
      const a0=Math.max(0,Math.ceil((Math.min(...X)-lx)/s-0.5)), a1=Math.min(nx-1,Math.floor((Math.max(...X)-lx)/s-0.5)), b0=Math.max(0,Math.ceil((Math.min(...Y)-ly)/s-0.5)), b1=Math.min(ny-1,Math.floor((Math.max(...Y)-ly)/s-0.5));
      for(let b=b0;b<=b1;b++) for(let a=a0;a<=a1;a++){ const q=b*nx+a; if(!inside[q]) continue; const x=lx+(a+0.5)*s, y=ly+(b+0.5)*s;
        const l1=((x-X[0])*(Y[2]-Y[0])-(X[2]-X[0])*(y-Y[0]))/D, l2=((X[1]-X[0])*(y-Y[0])-(x-X[0])*(Y[1]-Y[0]))/D; if(l1<-1e-9||l2<-1e-9||l1+l2>1+1e-9) continue;
        const w=Z[0]+l1*(Z[1]-Z[0])+l2*(Z[2]-Z[0]);
        if(K){ let h=-Infinity; for(const e of K) h=Math.max(h,amCropF1(e,c[0]+x*u[0]+y*v[0]+w*n[0],c[1]+x*u[1]+y*v[1]+w*n[1],c[2]+x*u[2]+y*v[2]+w*n[2])); if(h>0) continue; }   // hidden there
        if(nh===cap){ cap*=2; const p=new Int32Array(cap), q2=new Float64Array(cap), z=new Int32Array(cap); p.set(HC); q2.set(HW); z.set(HF); HC=p; HW=q2; HF=z; }
        HC[nh]=q; HW[nh]=w; HF[nh++]=i; } }
    const at=new Int32Array(nx*ny+1); for(let h=0;h<nh;h++) at[HC[h]+1]++; for(let q=0;q<nx*ny;q++) at[q+1]+=at[q];
    const HO=new Int32Array(nh), fill=at.slice(); for(let h=0;h<nh;h++) HO[fill[HC[h]]++]=h;
    // up — which way is the points' side along the normal (the sign the faces' looks were turned by)
    const up=side<0?-1:1, look=h=>nd[ix[FACEOF[F[HF[h]]]]], seen=new Uint8Array(nh), dead=new Uint8Array(nh);
    for(let h=0;h<nh;h++){ if(look(h)<0){ dead[h]=1; continue; }
      for(let k=at[HC[h]];k<at[HC[h]+1]&&!dead[h];k++){ const g2=HO[k]; if(g2===h) continue; const d=(HW[g2]-HW[h])*up;
        if(look(g2)>0){ if((d>1e-6&&d<=touch*0.2)||(Math.abs(d)<=1e-6&&g2<h)) dead[h]=1; continue; }   // the same surface twice — the upper one
        // a back that lies right on it: buried when the next thing above that back is its own front (a body standing there). A sheet
        // of two sides, or a pipe before the wall, has none
        if(d<-touch*0.1||d>touch) continue; let nx2=-1, e=Infinity; for(let q=at[HC[h]];q<at[HC[h]+1];q++){ const g3=HO[q], z=(HW[g3]-HW[g2])*up; if(g3!==h&&z>1e-6&&z<e){ e=z; nx2=g3; } }
        if(nx2>=0&&look(nx2)>0) dead[h]=1; } }
    const slope=h=>{ const d=Math.min(1,Math.abs(look(h))); return s*Math.sqrt(1-d*d)/d; }, stack=[];
    const reach=(h,w,t)=>{ if(!dead[h]&&!seen[h]&&Math.abs(HW[h]-w)<=step+t+slope(h)){ seen[h]=1; took[HF[h]]++; stack.push(h); } };
    for(let h=0;h<nh;h++) all[HF[h]]++;
    // the start: around each point, what is nearest to it of what lies within a step
    for(let k=0;k<m;k++){ const a=Math.floor((Q[2*k]-lx)/s), b=Math.floor((Q[2*k+1]-ly)/s), w=(g.p[3*k]-c[0])*n[0]+(g.p[3*k+1]-c[1])*n[1]+(g.p[3*k+2]-c[2])*n[2];
      for(let rr=0;rr<=6;rr++){ let any=false; for(let y=Math.max(0,b-rr);y<=Math.min(ny-1,b+rr);y++) for(let x=Math.max(0,a-rr);x<=Math.min(nx-1,a+rr);x++){ if(Math.max(Math.abs(x-a),Math.abs(y-b))!==rr) continue;
          for(let q=at[y*nx+x];q<at[y*nx+x+1];q++){ const h=HO[q]; if(!dead[h]&&Math.abs(HW[h]-w)<=step+(rr+1)*slope(h)){ any=true; if(!seen[h]){ seen[h]=1; took[HF[h]]++; stack.push(h); } } } }
        if(any) break; } }
    while(stack.length){ const h=stack.pop(), q=HC[h], a=q%nx, b=(q-a)/nx, w=HW[h], t=slope(h);
      if(a>0) for(let k=at[q-1];k<at[q];k++) reach(HO[k],w,t); if(a<nx-1) for(let k=at[q+1];k<at[q+2];k++) reach(HO[k],w,t);
      if(b>0) for(let k=at[q-nx];k<at[q-nx+1];k++) reach(HO[k],w,t); if(b<ny-1) for(let k=at[q+nx];k<at[q+nx+1];k++) reach(HO[k],w,t); }
    // the faces of it: those the walk went over; one too small for the grid — by the place its middle is at; and the faces of the
    // points themselves (a polygon smaller than the grid's first places, a point on a side)
    const fa=new Int32Array(nf), ft=new Int32Array(nf), got=new Uint8Array(nf); for(let i=0;i<F.length;i++){ const j=ix[FACEOF[F[i]]]; fa[j]+=all[i]; ft[j]+=took[i]; }
    for(let i=0;i<nf;i++) if(front(i)&&fa[i]&&2*ft[i]>=fa[i]) got[i]=1;
    for(let i=0;i<F.length;i++){ const j=ix[FACEOF[F[i]]]; if(got[j]||fa[j]||!front(j)) continue; const a=Math.floor((cx[i]-lx)/s), b=Math.floor((cy[i]-ly)/s), sl=s*Math.sqrt(1-nd[j]*nd[j])/nd[j];
      for(let y=Math.max(0,b-1);y<=Math.min(ny-1,b+1)&&!got[j];y++) for(let x=Math.max(0,a-1);x<=Math.min(nx-1,a+1)&&!got[j];x++)
        for(let k=at[y*nx+x];k<at[y*nx+x+1];k++){ const h=HO[k]; if(seen[h]&&Math.abs(HW[h]-cw[i])<=3*touch+2*(sl+slope(h))){ got[j]=1; break; } } }
    let any=false; for(const i of seeds) if(front(i)){ if(!fa[i]) got[i]=1; any=any||!!got[i]; } if(!any) for(const i of seeds) got[i]=1;
    // and one the outline takes a tip of alone, smaller than the grid's place — with the face it shares a corner with
    const vf=new Uint8Array(nv), of=i=>{ for(let j=0;j<3;j++) vf[vid[i*3+j]]=1; }; for(let i=0;i<nf;i++) if(front(i)&&got[i]) of(i);
    const tips=[]; for(let i=0;i<nf;i++) if(front(i)&&!got[i]&&!fa[i]&&(vf[vid[i*3]]||vf[vid[i*3+1]]||vf[vid[i*3+2]])) tips.push(i); for(const i of tips){ got[i]=1; of(i); }
    // the sides of joints and ledges between them: a piece of sides is of it when it touches it and is shallow, or a speck; of
    // backs (an undercut) — a speck alone. The jambs of an opening, a floor — not
    const par=new Int32Array(nf); for(let i=0;i<nf;i++) par[i]=i; const root=a=>{ while(par[a]!==a){ par[a]=par[par[a]]; a=par[a]; } return a; };
    const vs=new Int32Array(nv).fill(-1), vb=new Int32Array(nv).fill(-1), back=i=>nd[i]<-AM_POLY_FRONT;
    for(let i=0;i<nf;i++) for(let j=0;j<3;j++){ const q=vid[i*3+j]; if(front(i)) break; const va=back(i)?vb:vs; if(va[q]<0) va[q]=i; else par[root(i)]=root(va[q]); }
    const sum=new Map(); for(let i=0;i<nf;i++){ if(front(i)) continue; const r=root(i); let q=sum.get(r); if(!q) sum.set(r,q={a:0,b:back(i),lo:Infinity,hi:-Infinity,t:false});
      q.a+=ar[i]; q.lo=Math.min(q.lo,lo[i]); q.hi=Math.max(q.hi,hi[i]); for(let j=0;j<3&&!q.t;j++) if(vf[vid[i*3+j]]) q.t=true; }
    const speck=AM_POLY_SPECK*Math.min(A,amSin(1,2)); for(let i=0;i<nf;i++) if(!front(i)&&!got[i]){ const q=sum.get(root(i)); if(q.t&&(q.a<=speck||(!q.b&&q.hi-q.lo<=step))) got[i]=1; }
    const out={ins:[], edge:[]}; for(let i=0;i<F.length;i++) if(got[ix[FACEOF[F[i]]]]) (on[i]===1?out.ins:out.edge).push(F[i]);
    return out; }
  // the closed polygon `pts` marked on layer ti: one step -> how many acts it became (0: nothing was marked)
  function amPolyMark(pts,ti){
    const T=types[ti]; if(!T||pts.length<3) return 0;
    const g=amPolyMarkOp(pts), R=amPolyRegion(g), M=T.manual, whole=f=>isType(ti,f)&&!(T.band&&T.band.has(f));
    const E=R.edge.filter(f=>!whole(f));                                        // one that is marked whole already has nothing to add
    if(!T.ops) T.ops=[]; if(!T.S) amSOf(T);
    const put=f=>{ if(M[f]!==1){ recH(ti,f); M[f]=1; amSUpd(ti,f); recolorFace(f); } }, ops=[];
    const at=[], add=f=>at.push(cen[f*3],cen[f*3+1],cen[f*3+2]);
    beginH();
    if(R.ins.length){ for(const f of R.ins) if(T.band&&T.band.has(f)) add(f);   // the old line inside goes
      const fresh=R.ins.some(f=>!whole(f)); if(fresh){ ops.push({t:'faces', m:new Map(R.ins.map(f=>[f,1])), by:'h'}); for(const f of R.ins) put(f); } }
    if(E.length){ ops.push(amMinusBox({t:'minus', at:null, add:1, by:'h', F:new Set(E), W:new Set(), k:{st:new Set(), ops:[g]}}));
      for(const f of E){ add(f); if(ccOpField(g,cen[f*3],cen[f*3+1],cen[f*3+2])<=0) put(f); } }
    for(const op of ops){ T.ops.push(op); curDiff.push(['OP',ti,op]); }
    if(at.length) amMarkLocal(T,at,0,true);
    // nothing came of it (the polygon lies inside one sub-face, or beside the marking that is already there): no step
    if(ops.length&&!R.ins.length&&!E.some(f=>M[f]===1||T.band.has(f))){ T.ops.length-=ops.length; curDiff=null; curT=null; amMarkLocal(T,at,0,true); amMarkDraw(); return 0; }
    colAttr.needsUpdate=true; flatAttr.needsUpdate=true; desAttr.needsUpdate=true; updateArea(); amMarkDraw(); commitH();
    return ops.length; }
  // the open polygon closed by a click on its first point or by Enter: a ring of its own, or a marking of the model
  function amPolyClose(at){
    const pts=curPoly.pts.slice(); curPoly=null; amPtRedo.length=0;
    if(amPolyKind==='model'){ polyRebuild(); if(typeof updateHB==='function') updateHB();
      // 555: while the whole line is cut (an opening, a threshold) it waits for it, as a stroke does
      const run=()=>{ const ti=types.findIndex(T=>T.id===at); if(ti<0) return; if(!amPolyMark(pts,ti)&&typeof amHintSay==='function') amHintSay('הפוליגון לא הוסיף סימון: המשטח שבתוכו כבר מסומן, או שהוא קטן מדי'); };
      if(typeof amCutWhenDone==='function') amCutWhenDone(run); else run(); return; }
    const P={id:++pSeq,at:at,pts:pts,area:0};
    polyRecompute(P); polys.push(P); polyRebuild(); markDirty();
    if(typeof amHistHook==='function'&&amHistHook) amHistHook(['PA',{i:polys.length-1,ring:P}]);   // 812: the closed polygon — a step
    if(typeof updateHB==='function') updateHB(); }
  // the list under "פוליגון": which of the two the next one is. The tool is taken at the press; the list goes at a choice, at a press
  // anywhere else, or at Esc
  function amPolyPickKind(k){ amPolyKind=(k==='model')?'model':'plane'; amPolyMenu(false); amSetAreaTool(AM_POLY); }
  function amPolyMenu(open){ const b=document.getElementById('aPoly'), w=document.getElementById('areaToolWrap'); let d=document.getElementById('aPolyMenu');
    if(!open){ if(d) d.remove(); return; } if(!b||!w||d) return;
    d=document.createElement('div'); d.id='aPolyMenu'; d.setAttribute('role','menu'); w.appendChild(d);
    for(const [k,t,h] of [['plane','מישור','שטח המצולע עצמו, במישור של הנקודות'],['model','צמוד מודל','הפוליגון מוטל על המודל ומסמן את פני השטח שבתוכו, כמו מברשת']]){
      const o=document.createElement('button'); o.type='button'; o.textContent=t; o.title=h; o.dataset.kind=k; o.setAttribute('role','menuitemradio'); o.setAttribute('aria-checked',String(k===amPolyKind));
      if(k===amPolyKind) o.className='on'; o.onclick=e=>{ e.stopPropagation(); amPolyPickKind(k); }; d.appendChild(o); }
    const off=e=>{ if(d.isConnected&&(e.type==='keydown'?(e.key||'')!=='Escape':(d.contains(e.target)||b.contains(e.target)))) return; amPolyMenu(false); removeEventListener('pointerdown',off,true); removeEventListener('keydown',off,true); };
    addEventListener('pointerdown',off,true); addEventListener('keydown',off,true); }
  function polyCancel(){ amPtRedo.length=0; if(curPoly){ curPoly=null; polyRebuild(); if(typeof updateHB==='function') updateHB(); } }
  /* 726 (Eli, 18/11): Ctrl+Z, and what a HELD Ctrl+Z does. A press takes back the last point of an open shape (256), or,
     with none open, a step of the history. The keyboard's repeats go on undoing — but a hold that BEGAN inside an open
     shape belongs to the shape: when its points are gone the hold does nothing more, and does not go on into the
     general history (one would undo whole earlier acts without meaning to). Released and pressed again, it goes on. */
  var amUndoHold=null;
  // 812 (799 (1)): a point taken back in an open shape, for Ctrl+Y; a new point, a close or a cancel empties it
  var amPtRedo=[];
  // the ruler chain open now — its points and segments ([index, object]); one step when it ends (amRulCommit)
  var amRulChain={pts:[],segs:[]};
  function amRulCommit(){
    const P=amRulChain.pts.filter(x=>rulPts.indexOf(x[1])>=0), S=amRulChain.segs.filter(x=>rulSegs.indexOf(x[1])>=0);
    amRulChain={pts:[],segs:[]};
    if((P.length||S.length)&&typeof amHistHook==='function'&&amHistHook) amHistHook(['RA',{pts:P,segs:S}]); }
  // what is pending becomes a step before the history moves: the ruler chain, a window's or a crop's change
  function amHistFlush(){ if(rulLast===null) amRulCommit();
    if(typeof amWinHistCommit==='function') amWinHistCommit();
    if(typeof amCropHistCommit==='function') amCropHistCommit(); }
  // Ctrl+Y / Ctrl+Shift+Z / ↷: in an open shape the point Ctrl+Z took, else a step of the history
  function amRedoKey(){
    const r=amPtRedo.length?amPtRedo[amPtRedo.length-1]:null;   // only what the last Ctrl+Z took (a new act empties it)
    if(r&&r.k==='poly'&&activeKind==='area'){ amPtRedo.pop();
      if(!curPoly) curPoly={at:r.at,pts:[],area:0};
      curPoly.pts.push(r.p); polyRebuild(); if(typeof updateHB==='function') updateHB(); return; }
    if(r&&r.k==='rul'&&activeKind==='rul'){ amPtRedo.pop();
      rulPts.push(r.q); amRulChain.pts.push([rulPts.length-1,r.q]);
      for(const g of r.segs){ rulSegs.push(g); amRulChain.segs.push([rulSegs.length-1,g]); }
      rulLast=r.q.id; rulRebuild(); if(typeof updateHB==='function') updateHB(); return; }
    redo(); }
  // Backspace: in an open shape its last point; outside one — nothing here (-> false: the key is free)
  function amBackspaceKey(){
    if((activeKind==='rul'&&rulLast!==null)||(activeKind==='area'&&curPoly)){ amUndoKey(false); return true; }
    return false; }
  function amUndoKey(rep){
    const pt=()=>!!((activeKind==='rul'&&rulLast!==null&&rulUndoPoint())||(activeKind==='area'&&curPoly&&polyUndoPoint()));
    if(!rep){ amUndoHold=pt()?'shape':'hist'; if(amUndoHold==='hist'){ amPtRedo.length=0; undo(); } return; }   // 812: out of the shape
    if(amUndoHold==='shape'){ pt(); return; }
    if(!pt()){ amPtRedo.length=0; undo(); }
  }
  function polyUndoPoint(){
    if(!curPoly||!curPoly.pts.length) return false;
    amPtRedo.push({k:'poly', at:curPoly.at, p:curPoly.pts.pop()});   // 812: Ctrl+Y gives it again
    if(!curPoly.pts.length) curPoly=null;
    polyRebuild(); markDirty(); if(typeof updateHB==='function') updateHB();
    return true;
  }   // 526: Ctrl+Z (an external keyboard) and ↶ on an open polygon
  function polyEraseAt(e){
    const r=el.getBoundingClientRect(), px=e.clientX-r.left, py=e.clientY-r.top;
    const hw=r.width/2, hh=r.height/2, v=new THREE.Vector3();
    let best=-1, bd=14;
    for(let i=0;i<polys.length;i++){
      for(const q of polys[i].pts){
        if(typeof amCropHides==='function'&&amCropHides(q[0],q[1],q[2])) continue;   // 721: a point a display crop hides is not there for the hand
        v.set(q[0],q[1],q[2]).project(camera);
        if(v.z<-1||v.z>1) continue;
        const d=Math.hypot((v.x+1)*hw-px,(1-v.y)*hh-py);
        if(d<bd){bd=d;best=i;}
      }
    }
    if(best<0) return;
    amPolyOut(best);
  }
  // ---- 258: moving a point that is already placed ---------------------------------------
  // Eli, 18/09: "I want to add the option of dragging a point of a polygon or a ruler."
  // The plain drag has to stay the camera: the reason to move a point is almost always that
  // turning the model showed it sitting wrong, so the hand needs the camera free first.
  // The grab therefore gets a gesture of its own — Ctrl with the left button on a desk,
  // press-and-hold then drag under a finger. The point is dragged ON the model, never into
  // the air: it is raycast onto the surface exactly as it was when it was first placed.
  const AM_GRAB_PX=14, AM_HOLD_MS=450, AM_HOLD_SLOP=10;
  let amGrab=null, amHold=null;
  function amPointHandle(e){
    const r=el.getBoundingClientRect(), px=e.clientX-r.left, py=e.clientY-r.top;
    const hw=r.width/2, hh=r.height/2, v=new THREE.Vector3();
    let best=null, bd=AM_GRAB_PX;
    for(const q of rulPts){
      if(amHidOf(rulTypes,q.t)) continue;       // 9: what is not on screen cannot be grabbed
      if(typeof amCropHides==='function'&&amCropHides(q.x,q.y,q.z)) continue;   // 721: nor what a display crop hides
      v.set(q.x,q.y,q.z).project(camera);
      if(v.z<-1||v.z>1) continue;
      const d=Math.hypot((v.x+1)*hw-px,(1-v.y)*hh-py);
      if(d<bd&&amPtSeen(q.x,q.y,q.z)){bd=d; best={kind:'rul',id:q.id};}   // 722 (Eli, 18/11): only a point that is seen is taken
    }
    // a ring still being drawn is grabbable too — that is when a point is most often wrong
    const rings=curPoly?polys.concat([curPoly]):polys;
    for(const P of rings) for(let i=0;i<P.pts.length;i++){
      if(P!==curPoly&&amHidOf(types,P.at)) break;
      const q=P.pts[i];
      if(typeof amCropHides==='function'&&amCropHides(q[0],q[1],q[2])) continue;   // 721
      v.set(q[0],q[1],q[2]).project(camera);
      if(v.z<-1||v.z>1) continue;
      const d=Math.hypot((v.x+1)*hw-px,(1-v.y)*hh-py);
      if(d<bd&&(P===curPoly||amPtSeen(q[0],q[1],q[2]))){bd=d; best={kind:'poly',ring:P,i:i};}   // 722: a ring being drawn is whole
    }
    return best;
  }
  function amGrabBegin(h){
    if(!h) return false;
    const q=(h.kind==='rul')?rulPtById(h.id):null;
    if(h.kind==='rul'&&!q) return false;
    h.from=(h.kind==='rul')?[q.x,q.y,q.z]:h.ring.pts[h.i].slice();
    amGrab=h;
    if(h.kind==='rul') rulRebuild(); else polyRebuild();   // 722: what is being dragged is drawn whole, from the press
    return true;
  }
  function amGrabMove(e){
    if(!amGrab) return;
    const r=el.getBoundingClientRect();
    const ndc=new THREE.Vector2(((e.clientX-r.left)/r.width)*2-1,-((e.clientY-r.top)/r.height)*2+1);
    ray.setFromCamera(ndc,camera);
    const hit=ray.intersectObject(mesh,false);
    if(!hit.length) return;          // dragged past the edge of the model: the point stays
    const p=hit[0].point;
    if(amGrab.kind==='rul'){
      const q=rulPtById(amGrab.id); if(!q) return;
      q.x=p.x; q.y=p.y; q.z=p.z; rulRebuild();
    } else {
      amGrab.ring.pts[amGrab.i]=[p.x,p.y,p.z];
      polyRecompute(amGrab.ring); polyRebuild();
    }
  }
  function amGrabEnd(){
    if(!amGrab) return;
    const h=amGrab; amGrab=null;
    if(h.kind==='rul') rulRebuild(); else polyRebuild();   // 722: let go — hidden again where the model hides it
    let now=null;
    if(h.kind==='rul'){const q=rulPtById(h.id); if(q) now=[q.x,q.y,q.z];}
    else if(h.ring.pts[h.i]) now=h.ring.pts[h.i].slice();
    if(!now) return;
    // a grab that went nowhere is not an edit, and must not fill the history with no-ops
    if(Math.hypot(now[0]-h.from[0],now[1]-h.from[1],now[2]-h.from[2])<1e-9) return;
    undoStack.push([(h.kind==='rul')?['M',{kind:'rul',id:h.id,from:h.from}]
                               :['M',{kind:'poly',ring:h.ring,i:h.i,from:h.from}]]);
    redoStack.length=0; markDirty(); updateHB(); updateArea();
  }
  function amHoldClear(){ if(amHold){clearTimeout(amHold.t); amHold=null;} }
  function amHoldArm(e){
    amHoldClear();
    const h=amPointHandle(e);
    if(!h) return;
    amHold={x:e.clientX,y:e.clientY,h:h,t:setTimeout(()=>{
      amHold=null;
      if(amGrabBegin(h)) dragging='grab';
    },AM_HOLD_MS)};
  }
  window.amRescaleFixed=rescaleFixed;   // the tick loop lives outside this closure
  function applyLenOp(T){for(const L of lines)if(L.t===T.id&&L.obj){L.obj.material.transparent=T.op<1;L.obj.material.opacity=T.op;L.obj.material.needsUpdate=true;}}
  function lineObj(L){
    const _src=(L.fit&&L.fit.stations)||L.pts;
    const v=[];for(let i=0;i<_src.length;i+=3)v.push(new THREE.Vector3(_src[i],_src[i+1],_src[i+2]));
    const lt=lenTypes.find(x=>x.id===L.t);
    let g=(L.fit&&L.fit.normals)?amRibbonGeom(L.fit.stations,L.fit.normals,L.w||0.008):null;
    if(!g) g=new THREE.TubeGeometry(new THREE.CatmullRomCurve3(v),Math.min(400,Math.max(2,v.length*2)),L.w||0.008,6,false);
    if(lt&&!lt.designU)lt.designU={value:lt.design||0};
    const m=new THREE.Mesh(g,amTapeSkinMat(lt?lt.hex:'#eab308',(lt&&typeof lt.op==='number')?lt.op:1.0,
      (lt&&lt.designU)||{value:0}, (L.fit&&L.fit.length_m)||lineLen(_src)));
    m.renderOrder=2; return m;}
  // ---- counter layers (round 3): an X per tap, the chip counts them ----
  const cntTypes=[]; let activeC=-1, cSeq=0;
  const xmarks=[];
  // per-layer diamond DIAMETER in true metres + per-layer opacity (12/08) — mirror of
  // the desktop editor, and both ride in the sheet so devices render identically
  const cntDefSize=()=>Math.max(0.024,bs.radius*0.018);
  // 595: a layer's id is never one already in use — a loaded sheet sets its own ids and does not move the counter
  // (a sheet whose one layer is t1 left tSeq at 1, and the next layer was t1 again: its chip 0.00, its strokes nowhere).
  // A sheet that already holds two layers of one id loads as it is — each keeps its own marks (they live on the layer,
  // not by id); what is looked up by id (chip, polygons, smoothing) finds the first.
  function mkCntType(name,hex){const U=amLayerIdsUsed(cntTypes); let id; do{ id='c'+(cSeq++); }while(U.has(id));
    const T={id:id,name:name,hex:hex,size:cntDefSize(),op:1.0,
    design:0,designU:{value:0}};cntTypes.push(T);return T;}   // 719: a layer is made with no design
  function xObj(m){const T=cntTypes.find(x=>x.id===m.t);
    // a standing diamond with VOLUME (round 4): a flat sprite sank into scan bumps.
    // OctahedronGeometry takes a RADIUS; T.size is the true diameter on the model.
    const dm=new THREE.Mesh(AM_MK.geometry(((T&&T.size)||cntDefSize())/2),
      AM_MK.material(T?T.hex:'#c71f37', T?(T.op!==undefined?T.op:1):1, (T&&T.designU)||amDesignU, m.n||1));
    dm.position.set(m.p[0],m.p[1],m.p[2]); dm.renderOrder=3; return dm;}
  function resizeCnt(T){for(const m of [...xmarks])if(m.t===T.id&&m.obj){
    scene.remove(m.obj);m.obj=xObj(m);m.obj.visible=!T.hid;scene.add(m.obj);}}
  // 449 (Eli, 05/10: "all the counters came out with the number 1"): numbered within their layer, in marking
  // order, as the measurement screen numbers them — the iPad never had it
  function amRenumberCnt(){
    const seen={};
    for(const m of xmarks){
      seen[m.t]=(seen[m.t]||0)+1;
      if(m.n===seen[m.t]) continue;
      m.n=seen[m.t];
      if(m.obj&&m.obj.material&&m.obj.material.userData.amTexU)
        m.obj.material.userData.amTexU.value=AM_MK.texture(m.n);
    }
  }
  function addX(m){if(!m.obj)m.obj=xObj(m); m.obj.visible=!amHidOf(cntTypes,m.t); scene.add(m.obj); if(!xmarks.includes(m))xmarks.push(m); amRenumberCnt();}
  function delX(m){if(m.obj)scene.remove(m.obj); const i=xmarks.indexOf(m); if(i>=0)xmarks.splice(i,1); amRenumberCnt();}
  function placeXAt(e){if(activeC<0)return;
    const hit=castAt(e); if(!hit.length)return;
    const h=hit[0];
    const T=cntTypes[activeC];
    const lift=((T&&T.size)||cntDefSize())/2;      // lift tracks the diamond's actual radius
    const toCam=camera.position.clone().sub(h.point).normalize();   // always toward the viewer
    const m={t:cntTypes[activeC].id,
      p:[h.point.x+toCam.x*lift,h.point.y+toCam.y*lift,h.point.z+toCam.z*lift],obj:null};
    addX(m); undoStack.push([['X+',m]]); redoStack.length=0; markUnexported(true); updateHB(); amLenCntShow(); invalidate();}
  // Erase what you AIM AT (12/08, mirror of the desktop fix): the ray hits the diamonds
  // themselves. A diamond is lifted half its diameter off the surface, so it blocks the
  // ray and a mesh-based test measured from a point BEHIND it; and the brush slider is
  // the diamond diameter here, not a radius. On a finger-driven device this matters more.
  function eraseXAt(e){
    const r=el.getBoundingClientRect();
    const ndc=new THREE.Vector2(((e.clientX-r.left)/Math.max(1,r.width))*2-1,-((e.clientY-r.top)/Math.max(1,r.height))*2+1);
    ray.setFromCamera(ndc,camera);
    const diff=[];
    const objs=xmarks.filter(m=>m.obj).map(m=>m.obj);
    const hits=objs.length?ray.intersectObjects(objs,false):[];
    if(hits.length){
      // a direct aim removes exactly the diamond under the cursor — nothing else
      const target=xmarks.find(m=>m.obj===hits[0].object);
      if(target){diff.push(['X-',target]);delX(target);}
    } else {
      // fallback: no direct hit, so accept a near miss — measured against the diamond's
      // own centre, with a tolerance scaled to ITS size (never the brush slider)
      const hitM=ray.intersectObject(mesh,false);
      if(hitM.length){
        const p=hitM[0].point;
        for(const m of [...xmarks]){
          const T=cntTypes.find(x=>x.id===m.t);
          const tol=Math.max(0.03,((T&&T.size)||cntDefSize())*0.9);
          const dx=m.p[0]-p.x,dy=m.p[1]-p.y,dz=m.p[2]-p.z;
          if(dx*dx+dy*dy+dz*dz<=tol*tol){diff.push(['X-',m]);delX(m);}}
      }
    }
    if(diff.length){undoStack.push(diff);redoStack.length=0;markUnexported(true);updateHB();amLenCntShow();invalidate();}}

  // ---- 332: tag layers — a title, a text and a photo on a point of the model ----
  // As in the measurement screen, with one difference: the iPad has no link to the
  // computer, so a photo lives HERE — in its own store on the device (never in the
  // recovery copy, which is rewritten on every change) — and rides out inside the sheet
  // on export (`tagImgs`). The sheet itself only names it.
  const tagTypes=[]; let activeG=-1, gSeq=0;
  const tags=[];
  const TAG_IMG=new Map();                        // name -> data URL, for the tags of this work
  const tagGroup=new THREE.Group(); scene.add(tagGroup);
  const _tagPinGeo=new THREE.SphereGeometry(1,12,8);
  function mkTagType(name,hex){const U=amLayerIdsUsed(tagTypes); let id; do{ id='tg'+(gSeq++); }while(U.has(id));
    const T={id:id,name:name,hex:hex};tagTypes.push(T);return T;}
  // 640: a tag's photos, for the card and for the export — each with its name and its data, from the device's own store
  async function tagSrc(g){ const out=[];
    for(const n of ((g&&g.imgs)||[])){ if(!TAG_IMG.has(n)){ const v=await imgGet(n); if(v) TAG_IMG.set(n,v); }
      if(TAG_IMG.get(n)) out.push({n:n, src:TAG_IMG.get(n)}); }
    return out; }
  function tagRebuild(){
    for(const o of [...tagGroup.children]){ forgetOnScreen(o); tagGroup.remove(o);
      if(o.material){ if(o.material.map) o.material.map.dispose(); o.material.dispose(); } }
    for(const g of tags){
      const T=tagTypes.find(x=>x.id===g.t); if(!T) continue;
      const shown=!T.hid;
      const pin=new THREE.Mesh(_tagPinGeo,new THREE.MeshBasicMaterial({color:T.hex,depthTest:false}));
      pin.position.set(g.p[0],g.p[1],g.p[2]); pin.renderOrder=1000; pin.visible=shown;
      tagGroup.add(keepOnScreen(pin,RUL_PT_K));
      const sp=amTagSprite(g.title,T.hex,!!(g.imgs&&g.imgs.length));
      sp.position.copy(pin.position); sp.visible=shown;
      sp.userData.amTag={kind:'tag',g:g};
      tagGroup.add(keepOnScreen(sp,RUL_LAB_K));
    }
    rescaleFixed(); invalidate();
  }
  function tagHist(d){ undoStack.push(d); redoStack.length=0; markUnexported(true); updateHB(); buildChips(); }
  // 640: the card's list, in its order — a name stays, a new photo gets a name and goes to the device's store. `seen`: the
  // names the card was shown; a photo it was not shown is not the card's to take off, and stays after the others
  function tagApply(g,v,seen){
    g.title=v.title; g.text=v.text;
    if(!Array.isArray(v.imgs)) return;
    const out=[];
    for(const x of v.imgs){ if(typeof x!=='string') continue;
      if(x.indexOf('data:')===0){ const nm=amTagId()+'.jpg'; TAG_IMG.set(nm,x); imgPut(nm,x); out.push(nm); }
      else if(out.indexOf(x)<0) out.push(x); }
    if(seen) for(const n of (g.imgs||[])) if(seen.indexOf(n)<0&&out.indexOf(n)<0) out.push(n);
    g.imgs=out;
  }
  async function tagAt(e){
    if(activeG<0) return;
    const hs=castAt(e); if(!hs.length) return; const h=hs[0];
    const T=tagTypes[activeG];
    const n=(h.face?h.face.normal.clone():new THREE.Vector3(0,0,1)).transformDirection(mesh.matrixWorld);
    if(n.dot(camera.position.clone().sub(h.point))<0) n.negate();       // toward the one who placed it
    const r3=v=>Math.round(v*1000)/1000;
    const g={id:amTagId(),t:T.id,p:[r3(h.point.x),r3(h.point.y),r3(h.point.z)],
             nrm:[r3(n.x),r3(n.y),r3(n.z)],title:'',text:'',imgs:[]};
    // the point shows while the card is open, so it is clear what is being tagged — drawn
    // apart from the tags, so a save that lands meanwhile never writes a tag with no title
    const ghost=new THREE.Mesh(_tagPinGeo,new THREE.MeshBasicMaterial({color:T.hex,depthTest:false}));
    ghost.position.set(g.p[0],g.p[1],g.p[2]); ghost.renderOrder=1000;
    tagGroup.add(keepOnScreen(ghost,RUL_PT_K)); rescaleFixed(); invalidate();
    const v=await amTagCard({});
    forgetOnScreen(ghost); tagGroup.remove(ghost); ghost.material.dispose(); invalidate();
    if(!v) return;
    tagApply(g,v); tags.push(g); tagRebuild(); tagHist([['G+',g]]);
  }
  async function tagEdit(g){
    // 640: the card gets the tag's photos (each with its name) and gives back the list as it should be; a photo the card
    // was not shown (its data is not here) is not the card's to take off — tagApply keeps it
    const S=await tagSrc(g);
    const v=await amTagCard({title:g.title,text:g.text,imgs:S});
    if(!v) return;
    const before={title:g.title,text:g.text,imgs:(g.imgs||[]).slice()};
    tagApply(g,v,S.map(q=>q.n));
    const after={title:g.title,text:g.text,imgs:(g.imgs||[]).slice()};
    if(JSON.stringify(before)===JSON.stringify(after)) return;
    tagRebuild(); tagHist([['GE',{g:g,from:before,to:after}]]);
  }
  function tagDel(g){ const i=tags.indexOf(g); if(i<0) return;
    tags.splice(i,1); tagRebuild(); tagHist([['G-',{g:g,i:i}]]); }
  function activateG(i){activeKind='tag';activeG=i;syncKindUI();buildChips();
    if(mode!=='add'&&mode!=='rem')setMode('add');}

  function eraseLineAt(p){
    const r2=Math.max(0.02,lineW*2)**2;   // eraser reach: at least 2cm around the pass
    for(const L of [...lines]){
      const keep=[]; let touched=false;
      for(let i=0;i<L.pts.length;i+=3){
        const dx=L.pts[i]-p.x,dy=L.pts[i+1]-p.y,dz=L.pts[i+2]-p.z;
        if(dx*dx+dy*dy+dz*dz<=r2){touched=true;keep.push(null);}
        else keep.push([L.pts[i],L.pts[i+1],L.pts[i+2]]);
      }
      if(!touched)continue;
      const runs=[]; let cur=[];
      for(const k of keep){ if(k)cur.push(k[0],k[1],k[2]); else {if(cur.length>=6)runs.push(cur);cur=[];} }
      if(cur.length>=6)runs.push(cur);
      const diff=[['L-',L]]; delLine(L);
      for(const run of runs){const NL={t:L.t,pts:run,len:lineLen(run),w:L.w,obj:null};addLine(NL);diff.push(['L+',NL]);}
      undoStack.push(diff);redoStack.length=0;markUnexported(true);updateHB();
    }
    amLenCntShow();   // 494: a tape changed — its length, not every area layer
  }
  function addLine(L){if(!L.obj)L.obj=lineObj(L); L.obj.visible=!amHidOf(lenTypes,L.t); scene.add(L.obj); if(!lines.includes(L))lines.push(L);}
  function delLine(L){if(L.obj)scene.remove(L.obj); const i=lines.indexOf(L); if(i>=0)lines.splice(i,1);}
  function lineLen(pts){let s=0;for(let i=3;i<pts.length;i+=3){
    s+=Math.hypot(pts[i]-pts[i-3],pts[i+1]-pts[i-2],pts[i+2]-pts[i-1]);}return s;}

  /* ---- undo/redo + op-log hookup (type-aware; lines ride the same stack) ---- */
  const undoStack=[],redoStack=[]; let curDiff=null,curT=null;
  const beginH=()=>{curDiff=[];curT=new Set();};
  // null-safe: a paint outside an open stroke still mutates, just without history
  const recH=(ti,f)=>{const k=ti*N+f;
    if(curT&&!curT.has(k)){curT.add(k);curDiff.push([ti,f,types[ti].manual[f]]);}};
  // 1069: in the measure screen, a person's brush stroke goes to the computer as a change (amSrvStep) and not as the whole sheet; elsewhere —
  // the iPad, or a step that is not such a stroke — the work is marked changed, as before
  function commitH(){if(curDiff&&curDiff.length){undoStack.push(curDiff);redoStack.length=0;if(!(typeof amSrvStep==='function'&&amSrvStep(curDiff)))markUnexported(true);}curDiff=null;curT=null;updateHB();}
  // export-reminder anchor (decision 19): unexported marks must be VISIBLE —
  // with non-technical users the export is the step that gets forgotten
  function markUnexported(on){
    $('mExport').textContent=on?'⚠ ייצוא גיליון':'ייצוא גיליון';
    $('mExport').style.outline=on?'2px solid #c71f37':'';
    if(on) amSnapSoon(); else { clearTimeout(amSnapT); snapDrop(); }   // 327
  }
  // 327: the recovery copy — the whole sheet, a second and a half after the last change.
  // Armed once the visit's own restore question is answered, so loading is not a change
  var amSnapOn=false, amSnapT=0, amChg=0;     // a var: the history may be drawn before this line runs
  function amSnapSoon(){
    amChg++;   // second work: a change since the copy was taken
    if(!amSnapOn) return;
    clearTimeout(amSnapT);
    // 494 (3): the copy is the sheet WITHOUT the report's derived fields (typeAreas, repairFaces, the totals) — the
    // restore (applySheet) reads none of them, and they were half of the copy's work after every change
    amSnapT=setTimeout(()=>amCutWhenDone(()=>{ try{ snapPut(getSheet(false)); }catch(_){} }),1500);   // 555: after the cut
  }
  function applyDiff(diff){const inv=[];
    // 695 (found in 651ב's gate, 12/11; Eli: "מאושרים כולם לפי ההמלצות"): a step is walked from its end, and a step that
    // recorded its sub-faces' marks first and its act last (an accepted proposal, a grow) had its act taken out — and its
    // line cut again (amOpOut) — while the marks were still the step's own; only then the marks came back, with no cut
    // after them. The line near them fell (a sub-face on it that the layer does not mark is no seed), and the screen held
    // a wrong area until the layer was cut whole (an open of the work): a stroke deleted by a proposal and taken back
    // showed 0.305 m² for 0.280. The same forward, where the acts come before the marks. So: the acts of the step that
    // were put in or taken out before a mark of it moved are cut once more at its end, with every mark in its place. A
    // brush stroke going back (its marks first, then its act) is cut once, as it was
    // 710ג (Eli, 14/11: "מאשר הכל לפי ההמלצות"; found by the Ada tools' gate of 709, and measured on Har Sinay): two more
    // of the same walk. (1) A step with several acts — an accepted brush proposal: a marking stroke, then an erasing one —
    // came back at a redo with its acts in REVERSE: the walk is from the step's end, and each act was pushed to the end of
    // the layer's acts. The marks came back by value and were right; the line is cut by the acts in their order, so it was
    // cut as if the erasure came before the marking (0.5113 m² for 0.4921), and the order was saved. An act that comes back
    // goes in where the step's acts begin, so they stand as they stood. (2) Each act was cut as it went out or in, and
    // again at the end (695): about 2N cuts for a step of N acts — a step back after "accept all" froze the page. The acts
    // only move here; the line is cut at the step's end, with every mark and every act in its place — once a layer for its
    // strokes' places, and once for its face-level acts' (those keep the line they find, 638)
    const G=new Map(), grp=T=>{ let g=G.get(T); if(!g){ g={at:-1, ops:[]}; G.set(T,g); } return g; };
    for(let i=diff.length-1;i>=0;i--){const d=diff[i];
      if(d[0]==='L+'){inv.push(['L-',d[1]]);delLine(d[1]);}
      else if(d[0]==='L-'){inv.push(['L+',d[1]]);addLine(d[1]);}
      else if(d[0]==='X+'){inv.push(['X-',d[1]]);delX(d[1]);}
      else if(d[0]==='X-'){inv.push(['X+',d[1]]);addX(d[1]);}
      // a closed hole undoes like every other edit: the click writes, Ctrl+Z takes it
      // back (decision 128 — the approve step went, the undo carries its weight)
      else if(d[0]==='V'){                       // a volume-brush stroke
        const back=[];
        for(const pr of d[1]){ back.push([pr[0],volPaint[pr[0]]]); volPaint[pr[0]]=pr[1]; recolorFace(pr[0]); }
        // 325: the stroke's balls leave with its undo and come back with its redo
        if(d[2]){ if(d[3]) volOpIn(d[2]); else volOpOut(d[2]); }
        inv.push(['V',back,d[2]||null,!d[3]]); volCount(); volSmSoon();
      }
      // 258: a point that was dragged undoes to where it came from — Ctrl+Z puts it back,
      // it does not delete it. The ring is held by reference, the way a line already is.
      else if(d[0]==='M'){const m=d[1];
        if(m.kind==='rul'){const q=rulPtById(m.id);
          if(q){inv.push(['M',{kind:'rul',id:m.id,from:[q.x,q.y,q.z]}]);
            q.x=m.from[0];q.y=m.from[1];q.z=m.from[2];rulRebuild();}}
        else if(m.ring&&m.ring.pts[m.i]){
          inv.push(['M',{kind:'poly',ring:m.ring,i:m.i,from:m.ring.pts[m.i].slice()}]);
          m.ring.pts[m.i]=m.from.slice(); polyRecompute(m.ring); polyRebuild();}}
      // 2: a deleted layer comes back whole, in its place; redo takes it again
      else if(d[0]==='D'){inv.push(['D-',d[1]]);amLayerIn(d[1]);}
      // 329: a smoothed region's stroke, erasure or level — the layer's regions before and after
      else if(d[0]==='SMR'){inv.push(['SMR',{at:d[1].at,before:d[1].after,after:d[1].before}]);smSetLayer(d[1].at,d[1].before);}
      else if(d[0]==='SML'){const T=types.find(q=>q.id===d[1].at); inv.push(['SML',{at:d[1].at,from:d[1].to,to:d[1].from}]);   // 433: the layer's level
        if(T){T.sm=d[1].from; T._smSig=null; smSyncNow();}}
      // 324: a stroke's balls, or a grow, leave with its undo and come back with its redo
      else if(d[0]==='OP'){inv.push(['OP-',d[1],d[2]]); const T=types[d[1]];
        if(T&&T.ops){ const g=grp(T), k=T.ops.lastIndexOf(d[2]); if(k>=0){ T.ops.splice(k,1); if(g.at>k) g.at--; } g.ops.push(d[2]); } }
      else if(d[0]==='OP-'){inv.push(['OP',d[1],d[2]]); const T=types[d[1]];
        if(T){ if(!T.ops) T.ops=[]; const g=grp(T); if(g.at<0) g.at=T.ops.length;
          T.ops.splice(g.at,0,d[2]); if(d[2].t==='balls') amSeen.set(d[2],d[2].c.length); g.ops.push(d[2]); } }
      // 321: an erased run or ring comes back in its place; redo takes it again
      else if(d[0]==='RD'){inv.push(['RA',d[1]]);amRulIn(d[1]);}
      else if(d[0]==='RA'){inv.push(['RD',d[1]]);amRulOut(d[1]);}
      else if(d[0]==='PD'){inv.push(['PA',d[1]]);polys.splice(Math.min(d[1].i,polys.length),0,d[1].ring);polyRebuild();}
      else if(d[0]==='PA'){inv.push(['PD',d[1]]);const k=polys.indexOf(d[1].ring);if(k>=0)polys.splice(k,1);polyRebuild();}
      else if(d[0]==='D-'){inv.push(['D',d[1]]);amLayerOut(d[1]);}
      // 332: a tag placed, deleted, edited — and the compose screen's whole set (GS)
      else if(d[0]==='G+'){const k=tags.indexOf(d[1]); inv.push(['G-',{g:d[1],i:k}]); if(k>=0) tags.splice(k,1); tagRebuild(); buildChips();}
      else if(d[0]==='G-'){inv.push(['G+',d[1].g]); tags.splice(Math.min(d[1].i,tags.length),0,d[1].g); tagRebuild(); buildChips();}
      else if(d[0]==='GE'){const g=d[1].g; inv.push(['GE',{g:g,from:d[1].to,to:d[1].from}]);
        g.title=d[1].from.title; g.text=d[1].from.text; g.imgs=(d[1].from.imgs||[]).slice(); tagRebuild(); buildChips();}   // 640: the whole list comes back
      else if(d[0]==='GS'){inv.push(['GS',{from:d[1].to,to:d[1].from}]); tagSetAll(d[1].from.ts,d[1].from.gs);}
      // 391: a deleted volume comes back in its place; redo takes it again
      else if(d[0]==='VD'){inv.push(['VA',d[1]]);MEMBRANES.splice(Math.min(d[1].i,MEMBRANES.length),0,d[1].rec);volRimBuild();volChips();volLayerChips();volCount();}
      else if(d[0]==='VA'){inv.push(['VD',d[1]]);volDelete(d[1].rec.id);}
      else if(d[0]==='H+'){inv.push(['H-',d[1]]);holeRemove(d[1].id);}
      else if(d[0]==='H-'){inv.push(['H+',d[1]]);holeAdd(d[1]);}
      // 811 (D1): a window or a crop the hand deleted comes back in its place, the same id (its section and its sheet view
      // stayed in the drawing and come back with it); the redo deletes it again
      else if(d[0]==='W-'){inv.push(['W+',d[1]]); if(typeof amWinRestore==='function') amWinRestore(d[1]);}
      else if(d[0]==='W+'){inv.push(['W-',d[1]]); if(typeof amWinDeleteId==='function') amWinDeleteId(d[1].W.id);}
      else if(d[0]==='K-'){inv.push(['K+',d[1]]); amCropRestore(d[1]);}
      else if(d[0]==='K+'){inv.push(['K-',d[1]]); amCropCloseId(d[1].K.id);}
      // 812 (מ3): a change of the windows' or the crops' list — back to the list before it (forward: the one after)
      else if(d[0]==='WL'){inv.push(['WL',{from:d[1].to,to:d[1].from}]); if(typeof amWinListSet==='function') amWinListSet(d[1].from);}
      else if(d[0]==='KL'){inv.push(['KL',{from:d[1].to,to:d[1].from}]); amCropListSet(d[1].from);}
      else {const ti=d[0],f=d[1],o=d[2];inv.push([ti,f,types[ti].manual[f]]);types[ti].manual[f]=o;amSUpd(ti,f);recolorFace(f);}}
    // 695 · 710ג: the line, once, with every mark and every act of the step in its place
    for(const [T,g] of G){ if(types.indexOf(T)<0) continue; const pb=[], pf=[]; let rmax=0;
      for(const op of g.ops){ const q=amOpPts(op);
        if(op.t==='balls'){ for(let i=0;i<q.length;i++) pb.push(q[i]); if(q.length) rmax=Math.max(rmax,op.r); }
        else for(let i=0;i<q.length;i++) pf.push(q[i]); }
      if(pb.length) amMarkLocal(T,pb,rmax);
      if(pf.length) amMarkLocal(T,pf,0,true); }
    if(G.size) amMarkDraw();
    inv.reverse(); colAttr.needsUpdate=true;flatAttr.needsUpdate=true;desAttr.needsUpdate=true;updateArea();return inv;}
  const undo=()=>{if(typeof amHistFlush==='function')amHistFlush();if(typeof amLaterHist==='function'&&amLaterHist(false))return;if(undoStack.length&&typeof amCutJob!=='undefined'&&amCutJob) amHistWait(false); else if(undoStack.length){redoStack.push(applyDiff(undoStack.pop()));updateHB();}};
  const redo=()=>{if(typeof amHistFlush==='function')amHistFlush();if(typeof amLaterHist==='function'&&amLaterHist(true))return;if(redoStack.length&&typeof amCutJob!=='undefined'&&amCutJob) amHistWait(true); else if(redoStack.length){undoStack.push(applyDiff(redoStack.pop()));updateHB();}};
  amHistHook=(e,at)=>{ if(at>=0&&at<undoStack.length) undoStack.splice(at,0,[e]); else undoStack.push([e]); redoStack.length=0; updateHB(); };   // 811 (D1): a crop the hand closed — a step
  function updateHB(){
    // 527: an open polygon is something to take back too — its last point (256), so ↶ is not dimmed while it is open
    const open=(typeof curPoly!=='undefined'&&!!curPoly&&curPoly.pts.length>0);
    // fix-cutbrush: a stroke that waits for the cut is a step to take back too (amLaterHist), and one taken back, to put back
    const kept=(typeof amLater!=='undefined')?amLater.length:0, gone=(typeof amLaterCanRedo==='function')&&amLaterCanRedo();
    document.getElementById('undo').disabled=!undoStack.length&&!open&&!kept;document.getElementById('redo').disabled=!redoStack.length&&!gone;
    if(typeof amLaterKeep==='function') amLaterKeep();   // the measurement screen: what waits is kept in the browser
    amSnapSoon();}                     // 327: every step of the history is a change of the work
  function findOrMkType(hex,name){
    let T=types.find(t=>t.hex===hex); if(!T){T=mkType(name||'',hex||'#38b000');buildChips();}
    return types.indexOf(T);}

  /* ---- orbit + gestures (verbatim port: this code is what killed the jumps) --- */
  const target=new THREE.Vector3(); let dist=1,az=0,pol=0.55; const bs=geo.boundingSphere;
  function fit(){target.copy(bs.center);dist=bs.radius*2.4;az=0;pol=0.55;apply();}
  function apply(){pol=Math.max(0.05,Math.min(Math.PI-0.05,pol));
    camera.position.set(target.x+dist*Math.sin(pol)*Math.sin(az),
      target.y+dist*Math.cos(pol),target.z+dist*Math.sin(pol)*Math.cos(az));
    camera.lookAt(target);camera.updateMatrixWorld(true);}
  let dragging=null,last=[0,0],paintManual=false;
  const el=cv;
  const ptrs=new Map(); let pinch=null; let dragId=null;
  const pdist=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
  /* 721 (ג): the display crop on the iPad (Eli, 17/11: made and edited here too). A crop is made around the middle of the
     view, its handles take a finger or the pencil — a finger's size —, its chip switches it and closes it. The crops go
     out with the sheet (getSheet: viewCrops) and the computer takes them when it loads the sheet. These are the core's
     hooks, and the core is outside this closure: they are set on the window */
  amCropRayOn();
  window.amCropDist=()=>dist;
  window.amCropWpp=()=>2*dist*Math.tan(camera.fov*Math.PI/360)/Math.max(1,el.clientHeight||1);
  window.amCropRayAt=e=>{ const r=el.getBoundingClientRect(), rc=new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((e.clientX-r.left)/Math.max(1,r.width))*2-1,-((e.clientY-r.top)/Math.max(1,r.height))*2+1),camera); return rc; };
  window.amCropAfter=()=>{ if(window.amInvalidate) window.amInvalidate(); };
  window.amCropKeep=()=>{ if(typeof markUnexported==='function') markUnexported(true); };   // a change the sheet has not taken out yet
  if($('addCrop')) $('addCrop').onclick=()=>{ amCropAdd(target,Math.max(1e-3,dist*0.18)); };
  window.addEventListener('keydown',e=>{ if((e.key||'')==='Escape'&&amCropSel>=0) amCropPick(-1);
    const tg=(e.target&&e.target.tagName)||'';            // 811: Delete closes the chosen crop (a step of the history)
    if((e.key||'')==='Delete'&&amCropSel>=0&&tg!=='INPUT'&&tg!=='TEXTAREA'&&!(e.target&&e.target.isContentEditable)){ e.preventDefault(); amCropCloseH(amCropSel); } });
  amCropFinger=true;
  amCropChips();
  const touchList=()=>[...ptrs.values()].filter(p=>p.type==='touch');
  const hasPen=()=>{for(const p of ptrs.values())if(p.type==='pen')return true;return false;};
  function startPinch(){const t=touchList();if(t.length<2)return;amPinchH=undefined;
    pinch={d:pdist(t[0],t[1]),mx:(t[0].x+t[1].x)/2,my:(t[0].y+t[1].y)/2,a:Math.atan2(t[1].y-t[0].y,t[1].x-t[0].x),tw:0,on:false};}
  /* ---- 1 (24/09): NAVIGATION AROUND WHAT IS UNDER THE HAND --------------------------
     Eli, on long models and after a crop: close to a wall, a drag moves the view by almost
     nothing, and turning swings around a centre far away. The camera turned around the
     bounding sphere's CENTRE and panned at a speed set by the distance to it — right for a
     model seen whole, wrong for a wall seen from a metre (CloudCompare: "נשמע כיוון טוב").
     Three things, each measured from the point under the cursor:
     - TURN about the point where the drag began. The turn is made as always — yaw and
       pitch, never a roll — and then the centre of view is carried by the SAME rigid
       rotation about that point, so the point stays exactly where it is on the screen.
     - GRAB: a pan moves the wall with the hand — one pixel is what one pixel is worth at
       the depth of the point that was grabbed, not at the depth of the model's centre.
     - ZOOM toward the point under the cursor, and stop short of the SURFACE, not of the
       centre. Empty space behaves as before: turn about the centre of view, pan and zoom
       at its distance. */
  const _amNavRay=new THREE.Raycaster();
  let amNavDown=null, amPivot=undefined, amPanK=undefined, amPinchH=undefined, amWheel=null;
  function amNavHit(e){
  camera.updateMatrixWorld();
    const r=el.getBoundingClientRect();
    _amNavRay.setFromCamera(new THREE.Vector2(((e.clientX-r.left)/r.width)*2-1,
                                              -((e.clientY-r.top)/r.height)*2+1),camera);
    const h=_amNavRay.intersectObject(mesh,false);
    return h.length?h[0].point.clone():null;
  }
  function amApply(){ if(amFillQ&&amFillQ.length) amFillRun(0); apply(); camera.updateMatrixWorld(); }   // 1167: what the hand passed over is marked in the view it was passed in
function amNavArm(e){ amNavDown={clientX:e.clientX,clientY:e.clientY}; amPivot=undefined; amPanK=undefined; }
  function amDepthOf(p){ camera.updateMatrixWorld(); return p.clone().sub(camera.position).dot(camera.getWorldDirection(new THREE.Vector3())); }
  function amWorldPerPx(depth){
    const r=el.getBoundingClientRect();
    return 2*Math.max(depth,1e-6)*Math.tan(camera.fov*Math.PI/360)/Math.max(1,r.height);
  }
  function amTurn(dAz,dPol){
    if(amPivot===undefined) amPivot=amNavDown?amNavHit(amNavDown):null;
    const q0=camera.quaternion.clone();
    az+=dAz; pol+=dPol; amApply();
    if(!amPivot) return;
    const Rq=camera.quaternion.clone().multiply(q0.invert());
    target.sub(amPivot).applyQuaternion(Rq).add(amPivot); amApply();
  }
  function amPanBy(dx,dy,k){
    const r=new THREE.Vector3(); camera.getWorldDirection(r);
    const right=new THREE.Vector3().crossVectors(r,camera.up).normalize();
    const up=new THREE.Vector3().crossVectors(right,r).normalize();
    target.addScaledVector(right,-dx*k); target.addScaledVector(up,dy*k); amApply();
  }
  function amPan(dx,dy){
    if(amPanK===undefined){ const h=amNavDown?amNavHit(amNavDown):null;
      amPanK=amWorldPerPx(h?amDepthOf(h):dist); }
    amPanBy(dx,dy,amPanK);
  }
  // scale the view about h by s (<1 in, >1 out): h keeps its place on the screen
  function amZoomAbout(h,s){
    const Rb=bs.radius;
    if(h&&s<1){ const d=camera.position.distanceTo(h), minD=Math.max(Rb*0.002,0.005);
      if(d*s<minD) s=Math.min(1,minD/Math.max(d,1e-9)); }
    if(dist*s>Rb*8) s=Rb*8/dist;
    if(dist*s<Rb*1e-5) s=Rb*1e-5/dist;
    if(h) target.sub(h).multiplyScalar(s).add(h);
    dist*=s; amApply();
  }
  // the wheel asks once per burst: while the cursor stays put the point under it does too
  function amWheelAt(e,s){
    const now=performance.now();
    if(!amWheel||now-amWheel.t>250||Math.hypot(e.clientX-amWheel.x,e.clientY-amWheel.y)>4)
      amWheel={x:e.clientX,y:e.clientY,h:amNavHit(e)};
    amWheel.t=now;
    amZoomAbout(amWheel.h,s);
  }
  function amPinch(s,mx,my,dmx,dmy){
    if(amPinchH===undefined) amPinchH=amNavHit({clientX:mx,clientY:my});
    amZoomAbout(amPinchH,s);
    amPanBy(dmx,dmy,amWorldPerPx(amPinchH?amDepthOf(amPinchH):dist));
  }  const AM_NAV_R=()=>bs.radius;   // 379: the model's radius, for the walk's floor
  const AM_YAW_SIGN=1;
  const AM_PITCH_SIGN=1, AM_NAV_LOCKED=()=>false;   // 483
  /*AM_NAV361_START*/
  // 361 (Eli, 29/09): two more ways to move, in the navigation mode. Shift+wheel turns the
  // view IN PLACE — the camera stands and the gaze swings about the upright axis through it
  // ("כמו סיבוב המבט כשאתה עומד במקום"); Ctrl+wheel WALKS forward or back along the ray under
  // the cursor, the zoom unchanged, and through walls — the zoom stops short of the surface,
  // the walk does not. Written against the camera, not the orbit's formula, so the same text
  // holds in every screen (a gate compares them); AM_YAW_SIGN is each screen's own, so the
  // wheel turns the gaze the same way everywhere.
  // 362 (Eli, on 361 in the field: "צריך להקטין את הצעדים"): the turn halved, the walk a tenth
  const AM_YAW_STEP=2.5*Math.PI/180, AM_WALK_STEP=0.016;   // 366: the walk doubled (Eli: "לחזק פי שניים")
  // 379 (Eli, 01/10, the training screen: "הצעד של ההליכה נהיה ממש קטן"): the step is a share of the
  // orbit's distance, and close to a wall — where the holes are worked — that distance is small, and
  // the walk does not grow it. A floor of 3% of the model's radius (AM_NAV_R, each screen's own): far
  // off the walk is as it was; close in it does not shrink below the floor (Eli: "מאשר 3%")
  const AM_WALK_MIN=0.03;
  function amYawInPlace(dAz){
    const c=camera.position.clone(); az+=dAz*AM_YAW_SIGN; amApply();
    target.add(c.sub(camera.position)); amApply(); amWheel=null;
  }
  function amWalk(e,f){
    camera.updateMatrixWorld();
    const r=el.getBoundingClientRect();
    _amNavRay.setFromCamera(new THREE.Vector2(((e.clientX-r.left)/r.width)*2-1,
                                              -((e.clientY-r.top)/r.height)*2+1),camera);
    target.addScaledVector(_amNavRay.ray.direction,f*dist); amApply(); amWheel=null;
  }
  // 420 (Eli, 01/10): "אני רוצה שהיא תהיה זמינה תמיד, בכל מצב, ואותו דבר גם הסיבוב במקום" — held
  // Space + wheel walks, held Alt + wheel turns in place, in EVERY mode of every screen; Ctrl and
  // Shift no longer move ("זה צריך להיות אחיד") and are left to the tools and to the zoom. Space is
  // held, not typed: in a field that takes text it stays a space; elsewhere it is kept from scrolling
  // the page and from pressing the button last clicked. Alt alone is kept from the window's menu.
  let amSpace=false;
  function amTyping(t){
    if(!t||!t.tagName) return false;
    if(t.isContentEditable||t.tagName==='TEXTAREA'||t.tagName==='SELECT') return true;
    return t.tagName==='INPUT'&&!/^(range|button|checkbox|radio|color|file|submit|reset|image)$/i.test(t.type||'');
  }
  window.addEventListener('keydown',e=>{
    if(e.code==='Space'&&!amTyping(e.target)){ amSpace=true; e.preventDefault(); }
    else if(e.key==='Alt') e.preventDefault();
  },true);
  window.addEventListener('keyup',e=>{
    if(e.code==='Space'){ const was=amSpace; amSpace=false; if(was) e.preventDefault(); }
    else if(e.key==='Alt') e.preventDefault();
  },true);
  window.addEventListener('blur',()=>{ amSpace=false; });
  // a sideways scroll is read too: a mouse may send its wheel on either axis
  function amWheelMove(e){
    const d=e.deltaY||e.deltaX; if(!d) return false;
    if(e.altKey){ amYawInPlace(Math.sign(d)*AM_YAW_STEP); return true; }
    if(amSpace){ amWalk(e,-Math.sign(d)*Math.max(AM_WALK_STEP,AM_WALK_MIN*AM_NAV_R()/Math.max(dist,1e-9))); return true; }
    return false;
  }
  // 483 (Eli, 12/10): "חץ לבד מסובב את המבט בכיוון (כמו ALT+גלגלת) — ימינה, שמאלה, למטה ולמעלה. חץ + רווח הולך
  // בכיוון החץ — ימינה, שמאלה, למטה ולמעלה (קדימה ואחורה זה גלגלת + רווח, כמו היום)". A tap is one wheel step; held,
  // the view moves on, slowly (Eli: "15 מעלות לשנייה עם הגברה ל-30 אחרי שנייה") — the walk in the same measure of
  // steps. Not while a field takes the keys (text, a slider, a choice), and not while the view is locked
  const AM_ARROW_TPS=6, AM_ARROW_BOOST=2, AM_ARROW_BOOST_AT=1000;   // 6 steps of 2.5° a second = 15°/s, twice that after a second
  let amArrow=null;
  function amPitchInPlace(dPol){
    const c=camera.position.clone(); pol+=dPol*AM_PITCH_SIGN; amApply();
    target.add(c.sub(camera.position)); amApply(); amWheel=null;
  }
  function amStrafe(sx,sy,f){
    camera.updateMatrixWorld(); const d=new THREE.Vector3(); camera.getWorldDirection(d);
    const right=new THREE.Vector3().crossVectors(d,camera.up).normalize();
    const up=new THREE.Vector3().crossVectors(right,d).normalize();
    target.addScaledVector(right,sx*f*dist).addScaledVector(up,sy*f*dist); amApply(); amWheel=null;
  }
  function amArrowMove(sx,sy){
    if(amSpace){ amStrafe(sx,sy,Math.max(AM_WALK_STEP,AM_WALK_MIN*AM_NAV_R()/Math.max(dist,1e-9))); return; }
    if(sx) amYawInPlace(-sx*AM_YAW_STEP);
    if(sy) amPitchInPlace(sy*AM_YAW_STEP);
  }
  function amArrowFrame(now){
    if(!amArrow) return;
    const dt=Math.min(0.1,Math.max(0,(now-amArrow.last)/1000)); amArrow.last=now;
    if(!AM_NAV_LOCKED()){
      let sx=0, sy=0;
      for(const s of amArrow.keys.values()){
        const n=AM_ARROW_TPS*(now-s.t0>=AM_ARROW_BOOST_AT?AM_ARROW_BOOST:1)*dt;
        s.moved+=n; sx+=s.v[0]*n; sy+=s.v[1]*n; }
      if(sx||sy){ amArrowMove(sx,sy); if(typeof amRoDirty==='function') amRoDirty(); }   // 1206 (3): the report draws on demand
    }
    amArrow.raf=requestAnimationFrame(amArrowFrame);
  }
  function amArrowKey(e,down){
    const v={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,1],ArrowDown:[0,-1]}[e.key];
    if(!v) return false;
    if(down){
      if(e.ctrlKey||e.metaKey||e.altKey||e.shiftKey) return false;
      const t=e.target;
      if(amTyping(t)||(t&&t.tagName==='INPUT'&&/^(range|radio)$/i.test(t.type||''))) return false;
      if(AM_NAV_LOCKED()) return false;
      const now=performance.now();
      if(!amArrow) amArrow={keys:new Map(), last:now, raf:0};
      if(!amArrow.keys.has(e.key)) amArrow.keys.set(e.key,{v:v,t0:now,moved:0});
      if(!amArrow.raf) amArrow.raf=requestAnimationFrame(amArrowFrame);
      return true;
    }
    if(!amArrow||!amArrow.keys.has(e.key)) return false;
    const s=amArrow.keys.get(e.key); amArrow.keys.delete(e.key);
    if(s.moved<1&&!AM_NAV_LOCKED()) amArrowMove(s.v[0]*(1-s.moved),s.v[1]*(1-s.moved));   // a tap is one wheel step
    if(!amArrow.keys.size) amArrowStop();
    return true;
  }
  function amArrowStop(){ if(amArrow){ cancelAnimationFrame(amArrow.raf); amArrow=null; } }
  window.addEventListener('keydown',e=>{ if(amArrowKey(e,true)) e.preventDefault(); },true);
  window.addEventListener('keyup',e=>{ if(amArrowKey(e,false)) e.preventDefault(); },true);
  window.addEventListener('blur',()=>{ amArrowStop(); });
  window.amArrowKey=amArrowKey;   // the outer page hands the keys to the frame on screen (as Ctrl+Z)
  window.amSpaceHeld=v=>{ amSpace=!!v; };   // and the held Space with them — its keydown never reaches the frame
  /*AM_NAV361_END*/

  // Is the press ON the model, or in empty space?
  function amOnSurface(e){
    const r=el.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX-r.left)/r.width)*2-1,
                                        -((e.clientY-r.top)/r.height)*2+1),camera);
    if(mode==='wallshape') return !!(wallEdit&&wallEdit.mesh&&ray.intersectObject(wallEdit.mesh,false).length);
    return ray.intersectObject(mesh,false).length>0;
  }
  /* ---- 1113 / 1115 (Eli, 14/12): WALKING. A button turns it on and off; it is a way of moving, not a tool — the pencil
     keeps its tool and marks as before, only the fingers change. In it each finger keeps the half of the screen it landed
     in: in the LEFT half it is a floating stick under the thumb (forward and back along the gaze, level, and sideways;
     faster the farther from where it landed, nothing inside the dead zone); in the RIGHT half it turns the gaze in place,
     one to one with the finger. Two at once walk and look together — there is no pinch here, and a finger takes no crop
     handle (the pencil still does). A double tap goes there: a floor — stand on it at eye height; a wall — stand
     AM_WK_WALL before it, on the side it is seen from, facing it; a ceiling — stand under it; nothing — a short mark of
     no place. Walls are passed through; the eye height follows the floor under the camera. ↶ goes back to where the last
     double tap or walk began. The camera is the orbit's (target, dist, az, pol): walking moves target and camera together */
  const AM_WK_EYE=1.60, AM_WK_V=1.4, AM_WK_R=60, AM_WK_DEAD=0.15, AM_WK_FLOOR=3.0, AM_WK_WALL=1.2, AM_WK_DIST=2,
        AM_WK_TAP_MS=300, AM_WK_TAP_PX=20, AM_WK_ANIM=400, AM_WK_BACK=10, AM_WK_FOLLOW_MS=100, AM_WK_EASE=0.15,
        AM_WK_RUN=0.8, AM_WK_RUNX=2.5,   // 1118 (Eli): the thumb past ~80% of the circle runs, 2.5 times the walk; the circle turns blue
        AM_WK_VV=1.0;                    // 1119 (Eli): ▲/▼ held — up or down, metres a second
  function amWkRunning(S){ return Math.hypot(S.x-S.x0,S.y-S.y0)/AM_WK_R>=AM_WK_RUN; }
  const amWk={on:false, f:new Map(), stick:null, raf:0, t:0, ft:0, follow:false, eyeY:null, back:[], anim:0, tap:null, ring:null, ui:null,
              vert:0, lifted:false, settle:false};   // 1119: ▲/▼ held (+1/-1); the height left the floor by them; the height still easing
  const _wkRay=new THREE.Raycaster(), _wkDown=new THREE.Vector3(0,-1,0);
  function amWkDir(){ camera.updateMatrixWorld(true); const d=new THREE.Vector3(); camera.getWorldDirection(d); return d; }
  // stand at C looking along D (the orbit's centre AM_WK_DIST ahead; the pole's clamp may move the camera — put it back)
  function amWkSet(C,D){ const d=D.clone().normalize(); dist=AM_WK_DIST; target.copy(C).addScaledVector(d,dist);
    pol=Math.acos(Math.max(-1,Math.min(1,-d.y))); az=Math.atan2(-d.x,-d.z); amApply();
    target.add(C.clone().sub(camera.position)); amApply(); amWheel=null; }
  // the floor under p, within `far` (null: none) — the ray passes what a crop hides, as every ray
  function amWkFloor(p,far){ _wkRay.set(p,_wkDown); const h=_wkRay.intersectObject(mesh,false).filter(x=>x.distance<=far);
    return h.length?h[0].point.y:null; }
  function amWkUi(){ if(amWk.ui) return amWk.ui;
    const mk=(id,css,txt)=>{ let d=document.getElementById(id); if(!d){ d=document.createElement('div'); d.id=id; document.body.appendChild(d); }
      d.style.cssText='position:fixed;display:none;pointer-events:none;z-index:6;border-radius:50%;box-sizing:border-box;'+css; if(txt) d.textContent=txt; return d; };
    const R=AM_WK_R;
    return amWk.ui={
      base:mk('amWkBase','width:'+2*R+'px;height:'+2*R+'px;margin:-'+R+'px 0 0 -'+R+'px;border:2px solid var(--amber);background:var(--panel);opacity:.55'),
      knob:mk('amWkKnob','width:44px;height:44px;margin:-22px 0 0 -22px;background:var(--txt);border:2px solid var(--amber);opacity:.85'),
      none:mk('amWkNone','width:40px;height:40px;margin:-20px 0 0 -20px;border:2px solid var(--non);color:var(--non);font:bold 22px/36px var(--sans,sans-serif);text-align:center;transition:opacity .6s','✕') }; }
  function amWkStickShow(S){ const u=amWkUi();
    if(!S){ u.base.style.display=u.knob.style.display='none'; return; }
    let vx=S.x-S.x0, vy=S.y-S.y0; const n=Math.hypot(vx,vy); if(n>AM_WK_R){ vx*=AM_WK_R/n; vy*=AM_WK_R/n; }
    u.base.style.left=S.x0+'px'; u.base.style.top=S.y0+'px'; u.knob.style.left=(S.x0+vx)+'px'; u.knob.style.top=(S.y0+vy)+'px';
    const run=amWkRunning(S); u.base.style.background=run?'var(--acc)':'var(--panel)'; u.base.style.borderColor=run?'var(--txt)':'var(--amber)'; u.base.dataset.run=run?'1':'';
    u.base.style.display=u.knob.style.display='block'; }
  function amWkNone(x,y){ const d=amWkUi().none; clearTimeout(d.amT); d.style.left=x+'px'; d.style.top=y+'px'; d.style.opacity='1'; d.style.display='block';
    d.amT=setTimeout(()=>{ d.style.opacity='0'; d.amT=setTimeout(()=>{ d.style.display='none'; },650); },500); }
  // the mark of the place a double tap goes to: a ring on the floor, white with a dark edge, never hidden by a crop
  function amWkRing(p){ amWkRingOff(); if(!p) return; const g=new THREE.Group();
    for(const [a,b,c] of [[0.22,0.25,0xffffff],[0.25,0.27,0x161310]]){
      const m=new THREE.Mesh(new THREE.RingGeometry(a,b,48),new THREE.MeshBasicMaterial({color:c,side:THREE.DoubleSide,depthTest:false,transparent:true,opacity:0.95}));
      m.rotation.x=-Math.PI/2; m.renderOrder=999; m.userData.amCropFree=true; g.add(m); }
    g.position.set(p.x,p.y+0.01,p.z); g.userData.amCropFree=true; g.userData.amWkRing=true; scene.add(g); amWk.ring=g; }
  function amWkRingOff(){ const g=amWk.ring; if(!g) return; amWk.ring=null; scene.remove(g);
    g.traverse(o=>{ if(o.geometry) o.geometry.dispose(); if(o.material) o.material.dispose(); }); }
  // a short flight from here to C1, the gaze turning to D1
  function amWkGo(C1,D1,done){ cancelAnimationFrame(amWk.anim); camera.updateMatrixWorld(true);
    const C0=camera.position.clone(), D0=amWkDir(), t0=performance.now();
    const step=now=>{ const u=Math.min(1,(now-t0)/AM_WK_ANIM), s=u*u*(3-2*u), d=D0.clone().lerp(D1,s);
      amWkSet(C0.clone().lerp(C1,s), d.lengthSq()>1e-6?d:D1); if(window.amInvalidate) window.amInvalidate(200);
      if(u<1) amWk.anim=requestAnimationFrame(step); else { amWk.anim=0; if(done) done(); } };
    amWk.anim=requestAnimationFrame(step); }
  function amWkStop(){ if(amWk.anim){ cancelAnimationFrame(amWk.anim); amWk.anim=0; } amWkRingOff(); }
  function amWkPush(){ camera.updateMatrixWorld(true); amWk.back.push({C:camera.position.clone(), D:amWkDir(), follow:amWk.follow, eyeY:amWk.eyeY});
    if(amWk.back.length>AM_WK_BACK) amWk.back.shift(); }
  function amWkBack(){ const B=amWk.back.pop(); if(!B||!amWk.on) return; amWkStop(); amWk.follow=false;
    amWkGo(B.C,B.D,()=>{ amWk.follow=B.follow; amWk.eyeY=B.eyeY; }); }
  // the eye height follows the floor under the camera (within AM_WK_FLOOR), eased
  function amWkFollow(now,dt){
    if(now-amWk.ft>=AM_WK_FOLLOW_MS){ amWk.ft=now; camera.updateMatrixWorld(true);
      const f=amWkFloor(camera.position.clone(),amWk.lifted?Infinity:AM_WK_FLOOR);   // 1119: back from a height of ▲ — any floor below
      amWk.eyeY=f!==null?f+AM_WK_EYE:null; }                             // no floor within reach: the height is kept
    if(amWk.eyeY===null) return; const dy=(amWk.eyeY-camera.position.y)*Math.min(1,dt/AM_WK_EASE);
    if(Math.abs(dy)>1e-5){ target.y+=dy; amApply(); } }
  // one frame of the stick: speed by the thumb's distance past the dead zone (squared — fine steps near the middle)
  function amWkFrame(now){ amWk.raf=0; const S=amWk.stick; if(!amWk.on||(!S&&!amWk.vert&&!amWk.settle)) return;
    const dt=amWk.t?Math.min(0.1,(now-amWk.t)/1000):0; amWk.t=now;
    const vx=S?(S.x-S.x0)/AM_WK_R:0, vy=S?(S.y-S.y0)/AM_WK_R:0, n=Math.hypot(vx,vy), m=Math.min(1,n);
    if(S&&m>AM_WK_DEAD&&dt>0){ const k=(m-AM_WK_DEAD)/(1-AM_WK_DEAD), sp=m>=AM_WK_RUN?AM_WK_V*AM_WK_RUNX:AM_WK_V*k*k;
      const d=amWkDir(); d.y=0;
      if(d.lengthSq()<1e-6){ d.set(0,1,0).applyQuaternion(camera.quaternion); d.y=0; }   // straight down: the screen's up is forward
      if(d.lengthSq()<1e-6) d.set(0,0,-1);
      d.normalize(); const r=new THREE.Vector3(-d.z,0,d.x);
      target.add(d.multiplyScalar(-vy/n).addScaledVector(r,vx/n).multiplyScalar(sp*dt)); amApply(); amWheel=null; }
    if(amWk.vert&&dt>0){ target.y+=amWk.vert*AM_WK_VV*dt; amApply(); amWheel=null; }   // 1119
    if(amWk.follow&&dt>0) amWkFollow(now,dt);
    // the thumb lifted while the height still eases to the floor: the frames go on until it is there
    amWk.settle=amWk.follow&&amWk.eyeY!==null&&Math.abs(amWk.eyeY-camera.position.y)>2e-3;
    if(amWk.follow&&!amWk.settle&&amWk.eyeY!==null) amWk.lifted=false;
    if(window.amInvalidate) window.amInvalidate(200);
    amWk.raf=requestAnimationFrame(amWkFrame); }
  // 1119 (Eli): ▲/▼ — held, up or down; the height stops following the floor until the stick is touched again or a
  // double tap stands somewhere. The pair stands on the right, in the upper third of the model, beside the tools
  function amWkVert(v,e){ if(e){ e.preventDefault(); e.stopPropagation(); try{ e.currentTarget.setPointerCapture(e.pointerId); }catch(_){} }
    if(!amWk.on) v=0; if(v===amWk.vert) return;
    if(v){ amWkStop(); if(!amWk.vert) amWkPush(); amWk.follow=false; amWk.lifted=true; amWk.settle=false; amWk.t=0; if(!amWk.raf) amWk.raf=requestAnimationFrame(amWkFrame); }
    amWk.vert=v; const u=$('walkUp'), d=$('walkDn'); if(u) u.classList.toggle('on',v>0); if(d) d.classList.toggle('on',v<0); }
  // the model is seen below the top bar (the canvas runs under it): the upper third is of what is seen
  function amWkUDPlace(){ const g=$('walkUD'); if(!g||g.style.display==='none') return; const r=el.getBoundingClientRect(), s=$('side'), bar=$('bar');
    const top0=Math.max(r.top,bar?bar.getBoundingClientRect().bottom:r.top), H=Math.max(1,r.bottom-top0);
    const sr=s&&getComputedStyle(s).display!=='none'?s.getBoundingClientRect():null;
    const right=(sr&&sr.width>0&&sr.top<top0+H/3)?innerWidth-sr.left+12:innerWidth-r.right+14;
    g.style.right=Math.round(right)+'px'; g.style.top=Math.round(top0+Math.max(12,H*0.05))+'px'; }
  for(const [id,v] of [['walkUp',1],['walkDn',-1]]){ const b=$(id); if(!b) continue;
    b.addEventListener('pointerdown',e=>amWkVert(v,e));
    for(const t of ['pointerup','pointercancel','lostpointercapture']) b.addEventListener(t,()=>{ if(amWk.vert===v) amWkVert(0); });
    b.addEventListener('contextmenu',e=>e.preventDefault()); }
  addEventListener('resize',()=>amWkUDPlace());
  // a double tap: where it lands decides how to stand
  function amWkTapAt(x,y){ camera.updateMatrixWorld(true); const r=el.getBoundingClientRect();
    _amNavRay.setFromCamera(new THREE.Vector2(((x-r.left)/r.width)*2-1,-((y-r.top)/r.height)*2+1),camera);
    const h=_amNavRay.intersectObject(mesh,false);
    if(!h.length||!h[0].face){ amWkNone(x,y); return; }
    const p=h[0].point.clone(), n=h[0].face.normal.clone().transformDirection(mesh.matrixWorld), D=amWkDir();
    if(n.dot(_amNavRay.ray.direction)>0) n.negate();                     // the side it is seen from
    let C1, D1=D.clone(), fl=null;
    if(n.y>0.7){ fl=p.y; C1=new THREE.Vector3(p.x,p.y+AM_WK_EYE,p.z); }                        // a floor
    else if(n.y<-0.7){ fl=amWkFloor(new THREE.Vector3(p.x,p.y-0.02,p.z),Infinity);              // a ceiling
      C1=new THREE.Vector3(p.x,fl!==null?fl+AM_WK_EYE:Math.min(camera.position.y,p.y-0.3),p.z); }
    else { const nh=new THREE.Vector3(n.x,0,n.z); if(nh.lengthSq()<1e-8) nh.set(-D.x,0,-D.z); nh.normalize();   // a wall
      C1=p.clone().addScaledVector(nh,AM_WK_WALL); fl=amWkFloor(new THREE.Vector3(C1.x,p.y,C1.z),Infinity);
      C1.y=fl!==null?fl+AM_WK_EYE:p.y; D1=p.clone().sub(C1).normalize(); }
    amWkPush(); amWkStop(); amWk.follow=false;
    amWkRing(fl!==null?new THREE.Vector3(C1.x,fl,C1.z):null);
    amWkVert(0); amWk.lifted=false;                                       // 1119: a double tap stands — the height follows again
    amWkGo(C1,D1,()=>{ amWkRingOff(); amWk.follow=fl!==null; amWk.eyeY=fl!==null?fl+AM_WK_EYE:null; if(window.amInvalidate) window.amInvalidate(200); }); }
  // 1.8.16: a tap's time is the touch's own (the event's timeStamp, performance.now's clock), not when a busy page got to it
  const amWkTs=e=>(e&&e.timeStamp>0)?e.timeStamp:performance.now();
  function amWkDown(e){ const r=el.getBoundingClientRect(), now=amWkTs(e);
    const F={id:e.pointerId, left:(e.clientX-r.left)<r.width/2, x0:e.clientX, y0:e.clientY, x:e.clientX, y:e.clientY, t0:now, far:0, stick:false, pushed:false};
    amWk.f.set(e.pointerId,F); amWkStop();
    if(F.left&&!amWk.stick){ F.stick=true; amWk.stick=F; amWk.t=0; amWkStickShow(F);
      if(amWk.lifted&&!amWk.follow){ amWk.follow=true; amWk.ft=0; }       // 1119: the stick touched — the height follows the floor again
      if(!amWk.raf) amWk.raf=requestAnimationFrame(amWkFrame); } }
  function amWkMove(e){ const F=amWk.f.get(e.pointerId); if(!F) return;
    const dx=e.clientX-F.x, dy=e.clientY-F.y; F.x=e.clientX; F.y=e.clientY; F.far=Math.max(F.far,Math.hypot(F.x-F.x0,F.y-F.y0));
    if(F.stick){ amWkStickShow(F); if(!F.pushed&&Math.hypot(F.x-F.x0,F.y-F.y0)>AM_WK_DEAD*AM_WK_R){ F.pushed=true; amWkPush(); } return; }
    if(F.left) return;                                                    // a second finger in the stick's half: nothing
    const k=2*Math.tan(camera.fov*Math.PI/360)/Math.max(1,el.clientHeight);   // one pixel's angle at the middle of the screen
    if(dx) amYawInPlace(dx*k); if(dy) amPitchInPlace(dy*k);
    if(window.amInvalidate) window.amInvalidate(200); }
  function amWkUp(e,cancel){ const F=amWk.f.get(e.pointerId); if(!F) return; amWk.f.delete(e.pointerId);
    if(F.stick){ amWk.stick=null; amWkStickShow(null); }
    const ts=amWkTs(e);
    if(cancel||F.far>AM_WK_TAP_PX||ts-F.t0>AM_WK_TAP_MS){ amWk.tap=null; return; }
    const P=amWk.tap;
    if(P&&F.t0-P.t<=AM_WK_TAP_MS&&Math.hypot(F.x0-P.x,F.y0-P.y)<=AM_WK_TAP_PX){ amWk.tap=null; amWkTapAt(F.x0,F.y0); }
    else amWk.tap={t:ts,x:F.x0,y:F.y0}; }
  function amWkDrop(){ for(const id of amWk.f.keys()){ try{el.releasePointerCapture(id);}catch(_){} }
    amWk.f.clear(); amWk.stick=null; amWk.tap=null; amWkStickShow(null); }
  function amWalkSet(on){ on=!!on; if(on===amWk.on) return;
    amWkDrop(); amWkStop(); camera.updateMatrixWorld(true); const C=camera.position.clone(), D=amWkDir();
    if(on){
      for(const [id,p] of [...ptrs]) if(p.type==='touch'){ try{el.releasePointerCapture(id);}catch(_){} ptrs.delete(id); }
      if(dragging==='pinch'||dragging==='rot'){ pinch=null; dragging=null; dragId=null; }
      amWk.on=true; amWk.back=[]; amWk.follow=false; amWk.eyeY=null; amWkSet(C,D);
      const f=amWkFloor(C,AM_WK_FLOOR);                                   // a floor close below: down (or up) to eye height
      if(f!==null) amWkGo(new THREE.Vector3(C.x,f+AM_WK_EYE,C.z),D,()=>{ amWk.follow=true; amWk.eyeY=f+AM_WK_EYE; });
    } else {
      amWk.on=false; const r=el.getBoundingClientRect();                  // back to turning about a point: the one ahead
      const T=amNavHit({clientX:r.left+r.width/2,clientY:r.top+r.height/2})||C.clone().addScaledVector(D,AM_WK_DIST);
      dist=Math.max(1e-3,C.distanceTo(T)); target.copy(T); amApply(); target.add(C.clone().sub(camera.position)); amApply(); amWheel=null; }
    const b=$('walkMode'); if(b) b.classList.toggle('on',on);
    const k=$('walkBack'); if(k) k.style.display=on?'':'none';
    amWkVert(0); amWk.lifted=false; amWk.settle=false;                    // 1119: ▲/▼ only while walking
    const g=$('walkUD'); if(g){ g.style.display=on?'flex':'none'; amWkUDPlace(); }
    if(window.amInvalidate) window.amInvalidate(400); }
  if($('walkMode')) $('walkMode').onclick=()=>amWalkSet(!amWk.on);
  if($('walkBack')) $('walkBack').onclick=()=>amWkBack();
  el.addEventListener('pointerdown',e=>{
    if(e.pointerType==='pen'){
      for(const [id,p] of [...ptrs]) if(p.type==='touch'){try{el.releasePointerCapture(id);}catch(_){}ptrs.delete(id);}
      if(dragging==='pinch'||dragging==='rot'){pinch=null;dragging=null;dragId=null;}
      if(amWk.f.size) amWkDrop();                                         // 1113: the palm under the pencil walks no more
    } else if(e.pointerType==='touch'&&hasPen()) return;
    el.setPointerCapture(e.pointerId);
    if(amWk.on&&e.pointerType==='touch'){ amWkDown(e); return; }        // 1113: walking — the finger is the stick's or the gaze's
    ptrs.set(e.pointerId,{x:e.clientX,y:e.clientY,type:e.pointerType});
    last=[e.clientX,e.clientY]; dragId=e.pointerId; amNavArm(e);
    if(touchList().length>=2&&!hasPen()){
      if(dragging==='smpaint')smStrokeEnd();
      if(dragging==='paint'&&paintManual){amStrokeEnd();commitH();}
      if(dragging==='line')endLine();
      // the iPad crop fix (1, 2; 14/12): a first finger that took a crop's handle was the start of a pinch — the crop goes
      // back to where it was, its ring goes, and the drag is over (before, it stayed held: the ring stayed on the screen)
      if(dragging==='crop'&&amCropDragEnd(true)) amCropFrameShow();
      startPinch();dragging='pinch';return;}
    // 721: a handle of the chosen display crop takes the press — a finger or the pencil — before every tool
    if(amCropFr&&amCropPress(amCropRayAt(e))){dragging='crop';amCropFingerSet(e.pointerType!=='mouse');return;}
    amCropFingerSet(e.pointerType!=='mouse');   // the handles as they were took the press; a finger's size follows
    // 814 (799 (2)): a mouse's right or middle button moves the view — never the tool (it marked, as the left one did);
    // a short right click moves nothing and does nothing. The other 3D screens did so already
    if(e.pointerType==='mouse'&&(e.button===1||e.button===2)){dragging='pan';return;}
    // a finger ALWAYS navigates — marking/erasing/growing is pencil-only
    // (user decision 08/08/2026; also the original editor's behaviour)
    // 258: a finger rotates, and a finger that STAYS on a point for a moment grabs it
    if(e.pointerType==='touch'){dragging='rot'; amHoldArm(e);}
    else if(mode==='nav'){dragging='rot';}
    // 12 (24/09): a pencil press that meets NOTHING turns the model, in every marking
    // mode — the measurement screen's rule and the training screen's since 297. The
    // ruler still reads a press in the air as the end of its chain.
    // 321: the eraser takes a run or a ring by its tag — tried before the model, since
    // a tag often floats over empty space
    else if(mode==='rem'&&amTagErase(e)){dragging=null;}
    else if(activeKind==='none'&&(mode==='add'||mode==='rem'||mode==='grow')){dragging='rot';}   // 357
    // 332: a touch of the pencil on a tag of this layer opens its card
    else if(activeKind==='tag'&&mode==='add'&&amTagAt(e,'tag')&&activeG>=0&&amTagAt(e,'tag').g.t===tagTypes[activeG].id){
      tagEdit(amTagAt(e,'tag').g);dragging=null;}
    else if(activeKind==='tag'&&mode==='rem'){dragging=amOnSurface(e)?null:'rot';}
    else if(!amOnSurface(e)){ if(activeKind==='rul') rulEnd(); dragging='rot'; }
    else if(mode==='grow'){growAt(e);dragging=null;}
    // 329: the smoothed surface — a tag chooses the region the wheel acts on; else the brush
    else if(activeKind==='area'&&areaTool===AM_SMOOTH){dragging='smpaint';smStroke=new Set();amFillSm(e);}
    else if(activeKind==='area'&&areaTool===AM_POLY&&mode==='add'){
      polyAt(e);dragging=null;}
    else if(activeKind==='area'&&areaTool===AM_POLY&&mode==='rem'){
      polyEraseAt(e);dragging=null;}
    else if(activeKind==='rul'&&mode==='add'){rulAt(e);dragging=null;}
    else if(activeKind==='rul'&&mode==='rem'){rulEraseAt(e);dragging=null;}
    else if(activeKind==='len'&&mode==='add'){dragging='line';curLine=null;lineAt(e);}
    else if(activeKind==='len'&&mode==='rem'){dragging='lerase';amFillLn(e);}
    else if(activeKind==='cnt'&&mode==='add'){placeXAt(e);dragging=null;}
    else if(activeKind==='tag'){if(mode==='add')tagAt(e);dragging=null;}
    else if(activeKind==='cnt'&&mode==='rem'){dragging='xerase';eraseXAt(e);}
    else {dragging='paint';paintManual=true;beginH();amStrokeBegin();paintAt(e);}
  });
  el.addEventListener('pointermove',e=>{
    if(amWk.f.has(e.pointerId)){ amWkMove(e); return; }   // 1113
    if(!ptrs.has(e.pointerId)) return;                    // hovering pencil guard
    ptrs.set(e.pointerId,{x:e.clientX,y:e.clientY,type:e.pointerType});
    if(dragging==='pinch'){const t=touchList();if(t.length<2||!pinch)return;
      const nd=pdist(t[0],t[1]),nmx=(t[0].x+t[1].x)/2,nmy=(t[0].y+t[1].y)/2;
      if(nd>0){amPinch(pinch.d/nd,nmx,nmy,nmx-pinch.mx,nmy-pinch.my);}
      // 361: two fingers turning on the glass turn the gaze in place — the iPad's Shift+wheel.
      // Only past 8° of twist, so a pinch that wobbles is still a pinch
      const na=Math.atan2(t[1].y-t[0].y,t[1].x-t[0].x);
      let da=na-pinch.a; if(da>Math.PI) da-=2*Math.PI; if(da<-Math.PI) da+=2*Math.PI;
      const tw=pinch.tw+da, on=pinch.on||Math.abs(tw)>0.14;
      if(on) amYawInPlace(pinch.on?da:tw);
      pinch={d:nd,mx:nmx,my:nmy,a:na,tw:on?0:tw,on:on};return;}
    if(dragId!==null&&e.pointerId!==dragId) return;       // palm guard
    if(dragging==='crop'){amCropMove(amCropRayAt(e));return;}   // 721
    // a finger that travels is navigating, not holding — the grab must not fire behind it
    if(amHold&&Math.hypot(e.clientX-amHold.x,e.clientY-amHold.y)>AM_HOLD_SLOP) amHoldClear();
    const dx=e.clientX-last[0],dy=e.clientY-last[1];last=[e.clientX,e.clientY];
    if(dragging==='rot'){amTurn(-dx*0.006,-dy*0.006);}
    else if(dragging==='pan'){amPan(dx,dy);}          // 814
    else if(dragging==='line'){ if(e.getCoalescedEvents){for(const ce of e.getCoalescedEvents())lineAt(ce);} else lineAt(e); }   // 548: as the measurement screen
    else if(dragging==='lerase'){amFillLn(e);}
    else if(dragging==='xerase'){eraseXAt(e);}
    else if(dragging==='grab'){amGrabMove(e);}
    else if(dragging==='smpaint'){amFillSm(e);}
    else if(dragging==='paint'){paintAtAll(e);}   // 548: every gathered sample
  });
  function endDrag(e){
    // 25/12 (Eli works with the pencil on the iPad): only the pointer that leads the drag ends it. A palm or a finger that lifts, or
    // whose touch the system takes back, in the middle of a pencil's stroke closed the stroke there, and the rest of it marked nothing
    if(e&&dragId!==null&&e.pointerId!==dragId&&dragging!=='pinch'){ ptrs.delete(e.pointerId); return; }
    amHoldClear(); if(typeof amFillStop==='function'&&dragging!=='paint') amFillStop();   // 1167: the area brush ends its own (amStrokeEnd)
    if(e){ ptrs.delete(e.pointerId); if(e.pointerId===dragId) dragId=null; }
    if(dragging==='pinch'){ if(touchList().length>=2)startPinch(); else {pinch=null;dragging=null;} return; }
    if(dragging==='grab')amGrabEnd();
    if(dragging==='crop'&&typeof amCropLift==='function')amCropLift();   // 721
    if(dragging==='win'&&typeof amWinLift==='function')amWinLift();      // 732 א
    if(dragging==='wallshape')wallEnd();
    if(dragging==='volpaint')volCommit();
    if(dragging==='smpaint')smStrokeEnd();
    if(dragging==='paint'&&paintManual){amStrokeEnd();commitH();}
    if(dragging==='line')endLine();
    if(dragging==='rect'){const wr=wrap.getBoundingClientRect();selectRect(rectStart[0],rectStart[1],last[0]-wr.left,last[1]-wr.top);rubber.style.display='none';rectStart=null;}
    dragging=null; dragId=null;}
  // 1113: a walking finger ends here, and never reaches the drag's end (it was never a drag)
  el.addEventListener('pointerup',e=>{ if(amWk.f.has(e.pointerId)){ amWkUp(e,false); e.stopImmediatePropagation(); } });
  el.addEventListener('pointercancel',e=>{ if(amWk.f.has(e.pointerId)){ amWkUp(e,true); e.stopImmediatePropagation(); } });
  el.addEventListener('pointerup',endDrag);el.addEventListener('pointercancel',endDrag);
  el.addEventListener('contextmenu',e=>e.preventDefault());
  el.style.touchAction='none';
  el.addEventListener('dblclick',e=>e.preventDefault());
  ['gesturestart','gesturechange','gestureend'].forEach(g=>{
    el.addEventListener(g,e=>e.preventDefault());
    document.addEventListener(g,e=>e.preventDefault(),{passive:false});
  });
  document.addEventListener('touchmove',e=>{
    if(e.touches.length>1){e.preventDefault();return;}
    const t=e.target;
    // 536 (14/10): the About box and the keyboard check scroll under a finger (once a work is loaded this guard is on, and
    // it cancelled every scroll inside them). Measured in WebKit at iPad sizes the box does not overflow — not the cause
    // of 536, a guard all the same
    if(t.closest&&t.closest('#infoModal,#amKbCheck')) return;
    if(!(t.closest&&t.closest('input,button,select,textarea,label'))) e.preventDefault();
  },{passive:false});
  document.addEventListener('dblclick',e=>e.preventDefault());
  /* ---- 452 (Eli, 05/10: "dragging the top bar stutters — sometimes it works, sometimes only from very specific
     points, sometimes it moves the whole bar aside and leaves a black gap on the left; and widen the area for the
     sideways drag, a little upward, where there are no buttons"): the layer row is dragged by our own hand, not
     by the browser's scroll. The guard above lets the browser scroll only from a button, a label or a field, so a
     drag begun on a layer went nowhere, one begun on its name both scrolled and edited it, and at the row's end
     the scroll ran on into the bar itself. A sideways drag from anywhere in the row — or from the bar's empty
     parts above it, off its buttons, sliders and labels — moves the row; a press that does not travel stays a tap */
  (function amLayerDrag(){
    const row=$('layerRow'), bar=$('bar');
    if(!row||!bar||bar.dataset.amDrag) return; bar.dataset.amDrag='1';
    const AM_DRAG_PX=8;
    let d=null, eat=false, glide=0;
    function inBand(t,y){
      if(row.contains(t)) return true;
      if(!bar.contains(t)||t.closest('button,input,select,textarea,label,.slot')) return false;
      return y<row.getBoundingClientRect().top;
    }
    bar.addEventListener('pointerdown',e=>{
      d=null;                                            // a new press starts afresh, whatever became of the last
      if(!inBand(e.target,e.clientY)) return;
      cancelAnimationFrame(glide);
      d={id:e.pointerId,x:e.clientX,y:e.clientY,s:row.scrollLeft,on:false,lx:e.clientX,lt:e.timeStamp,v:0};
    });
    bar.addEventListener('pointermove',e=>{
      if(!d||e.pointerId!==d.id) return;
      const dx=e.clientX-d.x;
      if(!d.on){
        if(Math.abs(dx)<AM_DRAG_PX) return;
        if(Math.abs(e.clientY-d.y)>Math.abs(dx)){ d=null; return; }     // up or down: not ours
        d.on=true; try{bar.setPointerCapture(e.pointerId);}catch(_){}
      }
      row.scrollLeft=d.s-dx;
      const dt=Math.max(1,e.timeStamp-d.lt); d.v=0.7*d.v+0.3*(e.clientX-d.lx)/dt; d.lx=e.clientX; d.lt=e.timeStamp;
      e.preventDefault();
    });
    function up(e){
      if(!d||e.pointerId!==d.id) return;
      const was=d; d=null;
      if(!was.on) return;
      eat=true; setTimeout(()=>{eat=false;},350);       // the click that ends a drag is not a tap
      const a=document.activeElement; if(a&&a.tagName==='INPUT'&&row.contains(a)) a.blur();
      let v=(e.timeStamp-was.lt>80)?0:was.v, t0=performance.now();
      const step=now=>{ const dt=now-t0; t0=now; row.scrollLeft-=v*dt; v*=Math.pow(0.92,dt/16);
        if(Math.abs(v)>0.02) glide=requestAnimationFrame(step); };
      if(Math.abs(v)>0.05) glide=requestAnimationFrame(step);
    }
    bar.addEventListener('pointerup',up); bar.addEventListener('pointercancel',up);
    bar.addEventListener('click',e=>{ if(eat){ eat=false; e.stopPropagation(); e.preventDefault(); } },true);
  })();

  /* ---- region growing (flood by brightness / probability) ---- */
  let growTol=14;
  const RG=0.05, RG2=RG*RG;
  const ray=new THREE.Raycaster();
  function castAt(e){
    const r=el.getBoundingClientRect();
    const ndc=new THREE.Vector2(((e.clientX-r.left)/Math.max(1,r.width))*2-1,
                                -((e.clientY-r.top)/Math.max(1,r.height))*2+1);
    ray.setFromCamera(ndc,camera);
    return ray.intersectObject(mesh,false);
  }
  function growAt(e){
    if(typeof amCutJob!=='undefined'&&amCutJob) return;   // 555: waits for the whole layer's cut
    const hit=castAt(e); if(!hit.length)return;
    const seed=hit[0].faceIndex; if(seed==null)return;
    const seedVal = lum[FACEOF[seed]];
    const visited=new Uint8Array(N); const q=[seed]; visited[seed]=1; let head=0, added=0; const CAP=80000;
    const M=types[activeT].manual;
    beginH();
    const gop={t:'faces', m:new Map(), by:'h'};   // 324: the grow, as an act in the layer's order; 571: a person's
    const hm=(typeof amCropMask==='function')?amCropMask():null;   // 721: the grow does not enter what a display crop hides
    while(head<q.length && added<CAP){const s=q[head++];
      gop.m.set(s,1);
      if(M[s]!==1){recH(activeT,s);M[s]=1;amSUpd(activeT,s);recolorFace(s);} added++;
      const cx=cen[s*3],cy=cen[s*3+1],cz=cen[s*3+2];
      const ix0=Math.floor((cx-RG)/CELL),ix1=Math.floor((cx+RG)/CELL);
      const iy0=Math.floor((cy-RG)/CELL),iy1=Math.floor((cy+RG)/CELL);
      const iz0=Math.floor((cz-RG)/CELL),iz1=Math.floor((cz+RG)/CELL);
      for(let ix=ix0;ix<=ix1;ix++)for(let iy=iy0;iy<=iy1;iy++)for(let iz=iz0;iz<=iz1;iz++){
        const a=grid.get(ckey(ix,iy,iz)); if(!a)continue;
        for(let n=0;n<a.length;n++){const g=a[n]; if(visited[g])continue;
          const dx=cen[g*3]-cx,dy=cen[g*3+1]-cy,dz=cen[g*3+2]-cz; if(dx*dx+dy*dy+dz*dz>RG2)continue;
          const ok = Math.abs(lum[FACEOF[g]]-seedVal) <= growTol && !(hm&&hm[g]);
          if(ok){visited[g]=1; q.push(g);} else visited[g]=1;
        }}
    }
    { const T=types[activeT]; if(!T.ops) T.ops=[];
      if(gop.m.size){ T.ops.push(gop); if(curDiff) curDiff.push(['OP',activeT,gop]); if(amHasBalls(T)) amMarkAt(T,gop); } }
    colAttr.needsUpdate=true; flatAttr.needsUpdate=true;desAttr.needsUpdate=true; updateArea(); amMarkDraw(); commitH();
  }

  /* ---- brush paint ---- */
  /* 6 (24/09): the two shapes, one meaning in every screen — the ball is the ball; the
     flat one is the ball CUT BY what is seen on screen (Eli). One pass draws every
     sub-face in the colour of its id, again only when the camera moved. */
  let brushShape='ball';
  const AMID={mat:null, rt:null, cam:null, ok:true, W:0, H:0, n:0};
  function amIdRender(){
    if(!AMID.ok) return false;
    try{
      const g=mesh.geometry, n=g.attributes.position.count, own=typeof amModelOn!=='undefined'&&AM_GL2;   // own: a sub-face's number is its own corner's (amShareVerts)
      if(typeof amModelOn!=='undefined'&&!amModelOn) return false;   // the model is still being joined: nothing is drawn yet
      // own: a corner is brought to metres to the number the page itself holds, and only then turned to the view — a hair's
      // difference in between gives a pixel on an edge to the sub-face beside (the scale in two parts: the first gives no rounding)
      if(own&&!AMID.mat) AMID.mat=new THREE.ShaderMaterial({ uniforms:{uMV:{value:new THREE.Matrix4()}, uSc:{value:new THREE.Vector2(1,0)}},
        vertexShader:'flat varying vec3 vFid; uniform mat4 uMV; uniform vec2 uSc;'
                    +'void main(){ int f=gl_VertexID+1; vFid=vec3(float(f&255),float((f>>8)&255),float((f>>16)&255))/255.0; vec3 p=position*uSc.x+position*uSc.y; gl_Position=projectionMatrix*uMV*vec4(p,1.0); }',
        fragmentShader:'flat varying vec3 vFid; void main(){ gl_FragColor=vec4(vFid,1.0); }',
        side:THREE.DoubleSide});
      if(own&&!AMID.set){ AMID.set=true; AMID.mat.onBeforeRender=(_r,_s,cam,_g,o)=>{ const U=AMID.mat.uniforms, s=o.scale.x, e=Math.pow(2,Math.floor(Math.log2(s))-7), a=Math.floor(s/e)*e; U.uSc.value.set(a,s-a);
        const m=U.uMV.value.copy(o.matrixWorld); for(let k=0;k<12;k++) m.elements[k]/=s; m.premultiply(cam.matrixWorldInverse); }; }   // whoever draws it (Ada's view has a camera of its own)
      if(!own&&(!AMID.mat||AMID.n!==n)){
        const a=new Uint8Array(n*3);
        for(let i=0;i<n;i++){ const f=((i/3)|0)+1;         // 0 is "nothing"
          a[i*3]=f&255; a[i*3+1]=(f>>8)&255; a[i*3+2]=(f>>16)&255; }
        g.setAttribute('aFid', new THREE.BufferAttribute(a,3,true));
        if(!AMID.mat) AMID.mat=new THREE.ShaderMaterial({
          vertexShader:'attribute vec3 aFid; varying vec3 vFid;'
                      +'void main(){ vFid=aFid; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
          fragmentShader:'varying vec3 vFid; void main(){ gl_FragColor=vec4(vFid,1.0); }',
          side:THREE.DoubleSide});
        AMID.n=n; AMID.cam=null;
      }
      // 721: the id of what is SEEN — the pass throws away what a display crop hides, and is drawn again when the crops change
      const crev=(typeof amCropRev!=='undefined')?amCropRev:0; if(typeof amCropMat==='function') amCropMat(AMID.mat);
      if(AMID.cam&&camera.matrixWorld.equals(AMID.cam)&&AMID.rt&&AMID.crev===crev) return true;
      AMID.crev=crev; AMID.no=new Set(); AMID.px=null; AMID.rd=0;   // 1168: what amSeenUnder keeps of a view goes with it
      const sz=renderer.getDrawingBufferSize(new THREE.Vector2());
      const W=Math.max(16,Math.min(2048,Math.round(sz.x))), H=Math.max(16,Math.min(2048,Math.round(sz.y)));
      if(!AMID.rt||AMID.rt.width!==W||AMID.rt.height!==H){
        if(AMID.rt) AMID.rt.dispose();
        AMID.rt=new THREE.WebGLRenderTarget(W,H,{minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter});
      }
      AMID.W=W; AMID.H=H;
      const prevT=renderer.getRenderTarget(), prevM=mesh.material, hid=[];
      scene.traverse(o=>{ if(o!==mesh&&o.visible&&(o.isMesh||o.isLine||o.isLineSegments||o.isPoints||o.isSprite)){o.visible=false;hid.push(o);} });
      const cc=new THREE.Color(); renderer.getClearColor(cc); const ca=renderer.getClearAlpha();
      mesh.material=AMID.mat;
      renderer.setRenderTarget(AMID.rt); renderer.setClearColor(0x000000,1); renderer.clear();
      renderer.render(scene,camera);
      renderer.setRenderTarget(prevT); renderer.setClearColor(cc,ca); mesh.material=prevM;
      for(const o of hid) o.visible=true;
      AMID.cam=camera.matrixWorld.clone();
      return true;
    }catch(_){ AMID.ok=false; return false; }
  }
  function amSeenUnder(e,p,g){   // g — asked too about sub-faces whose middle is up to g outside the ball (1296): a wider window, the same disc
    if(brushShape!=='flat'||!amIdRender()) return null;
    const r=el.getBoundingClientRect();
    const X=((e.clientX-r.left)/r.width)*AMID.W, Y=(1-(e.clientY-r.top)/r.height)*AMID.H;
    // the ball's outline on screen, at its NEAR side: a face in the ball that is nearer the
    // camera than p projects farther from the centre than p's own radius would say
    const right=new THREE.Vector3(); camera.getWorldDirection(right);
    right.cross(camera.up); if(right.lengthSq()<1e-12) right.set(1,0,0); right.normalize();
    const a=p.clone().project(camera), b=p.clone().addScaledVector(right,brushR).project(camera);
    const d=camera.position.distanceTo(p);
    const rp=Math.max(1,Math.abs(b.x-a.x)*0.5*AMID.W*(d/Math.max(d-brushR,0.25*d)));
    const rw=g>0?Math.max(rp+3,rp*(1+g/brushR)):rp, x0=Math.max(0,Math.floor(X-rw)), y0=Math.max(0,Math.floor(Y-rw));
    const x1=Math.min(AMID.W-1,Math.ceil(X+rw)), y1=Math.min(AMID.H-1,Math.ceil(Y+rw));
    const w=x1-x0+1, h=y1-y0+1; if(w<1||h<1) return new Set();
    // 1168 (Eli: "תבנה את התיקונים הנדרשים לכל בעיות המהירות"): the picture is the view's, not the dab's — a second dab in the
    // same view reads it whole, once, and the dabs after it read nothing from the card. AMID.no — set where the picture is
    // drawn (amIdRender); a screen that draws its own has none, and reads its window as before
    if(AMID.no&&!AMID.px&&AMID.rd++){ AMID.px=new Uint8Array(4*AMID.W*AMID.H); renderer.readRenderTargetPixels(AMID.rt,0,0,AMID.W,AMID.H,AMID.px); }
    const all=AMID.px||null, buf=all||new Uint8Array(4*w*h), bw=all?AMID.W:w, bx=all?x0:0, by=all?y0:0;
    if(!all) renderer.readRenderTargetPixels(AMID.rt,x0,y0,w,h,buf);
    // the edge round (24/12): the window is read where it lies, a point a number; a wide brush went over it all in every dab,
    // point by point into a copy and into the list — a sub-face goes into the list once for a run of its points in a row
    const out=new Set(), r2=rp*rp, px=new Uint32Array(buf.buffer,buf.byteOffset,buf.length>>2), idAt=(i,j)=>{ const f=(px[(by+j)*bw+bx+i]&0xffffff)-1; return f<N?f:-1; };
    for(let j=0;j<h;j++){ const dy=y0+j-Y, y2=dy*dy, o=(by+j)*bw+bx; let was=0;
      for(let i=0;i<w;i++){ const v=px[o+i]&0xffffff; if(v===was) continue;
        const dx=x0+i-X; if(dx*dx+y2>r2) continue;
        was=v; if(v>0&&v<=N) out.add(v-1); } }
    // 458 (Eli, 06/10: "a thin strip of marking — the eraser only moves it"; "and the flat brush marks with many
    // holes"): a pixel is owned by the one sub-face at its centre, so a sub-face smaller than a pixel — most of
    // them on a thin strip, at a grazing angle or zoomed out — owned none and was never "seen", never painted and
    // never erased, while the screen's antialiasing still showed it as a dot. It is seen when the pixel it falls
    // on, or one around it, is owned by a sub-face on the same surface: no farther from it than two and a half
    // pixels at its depth, or one and a half of the longer edge of the two.
    // 473/4 (Eli, 06/10: "אני רוצה שתהיה יותר שטוחה (כמו קודם) אבל בלי כל החורים; אולי להגדיר את הקרבה בין הפאות לפי
    // מסלול על המשטח ולא מרחק אווירי"): "no farther" is measured ALONG THE SURFACE — face to face through shared
    // corners, centroid to centroid (amSurfNet) — not through the air. Through the air the tolerance jumped the gap
    // of a folded wall (two sheets a centimetre apart, joined somewhere): on the map's overview, cells of ~43 cm, a
    // reach of ~65 cm took the inside sheet through the outside one. Along the surface the way round the fold is
    // long, so the sheet behind stays; the sub-faces of the sheet in front are a few faces from their pixels' owners
    const edge=f=>{ const o=f*9; let m=0;
      for(let c=0;c<3;c++){ const q=(c+1)%3; m=Math.max(m,Math.hypot(pos[o+c*3]-pos[o+q*3],pos[o+c*3+1]-pos[o+q*3+1],pos[o+c*3+2]-pos[o+q*3+2])); }
      return m; };
    const v=new THREE.Vector3(), kp=2.5*2*Math.tan(camera.fov*Math.PI/360)/AMID.H;   // 2.5 pixels, in metres per metre of depth
    const tol=(f,g)=>Math.max(1.5*Math.max(edge(f),edge(g)), kp*camera.position.distanceTo(v.set(cen[f*3],cen[f*3+1],cen[f*3+2])));
    // the surface net, built once in the dab and only when a face that owns no pixel is asked: every face within the
    // reach of the ball, the owners of the window's pixels as its sources, as far as the largest tolerance there
    let net=null;
    const mkNet=()=>{ const seeds=new Set(); let E=0;
      for(let j=0;j<h;j++) for(let i=0,was=-1;i<w;i++){ const g=idAt(i,j); if(g===was) continue; was=g; if(g>=0&&!seeds.has(g)){ seeds.add(g); E=Math.max(E,edge(g)); } }
      const T=Math.max(1.5*E, kp*(d+brushR));
      return amSurfNet(p,brushR+T+(g||0),seeds,T); };
    // 1271 (Eli, 25/12, a slab 29 cm thick in triangles of a metre: painted from the front, a frame of its back was painted
    // too): one and a half of an edge is a tolerance for what is too small for a pixel; for a large sub-face it is longer than
    // the way round the slab. A sub-face is hidden under the brush when it is shown to be: at each of ten places on it — a
    // place outside the ball is drawn to its middle (when that is outside too, to its point nearest to the brush) until it
    // is inside — one of the owners of the pixels there stands on the line from the eye to that place, more than a
    // millimetre before it (a copy of the same surface does not hide it). A
    // hidden one keeps the 2.5 pixels alone; where a place is not shown to be hidden — a corner that peeps out under the
    // brush, owners smaller than a pixel — everything is as it was
    const HP=[[1/3,1/3],[.6,.2],[.2,.6],[.2,.2],[.9,.05],[.05,.9],[.05,.05],[.48,.48],[.48,.04],[.04,.48]], EY=camera.position;
    const before=(g,P)=>{ const o=g*9, ax=pos[o], ay=pos[o+1], az=pos[o+2], ux=pos[o+3]-ax, uy=pos[o+4]-ay, uz=pos[o+5]-az, wx=pos[o+6]-ax, wy=pos[o+7]-ay, wz=pos[o+8]-az;
      const dx=P[0]-EY.x, dy=P[1]-EY.y, dz=P[2]-EY.z, hx=dy*wz-dz*wy, hy=dz*wx-dx*wz, hz=dx*wy-dy*wx, D=ux*hx+uy*hy+uz*hz; if(!D) return false;
      const sx=EY.x-ax, sy=EY.y-ay, sz=EY.z-az, a=(sx*hx+sy*hy+sz*hz)/D; if(a<-1e-6||a>1+1e-6) return false;
      const qx=sy*uz-sz*uy, qy=sz*ux-sx*uz, qz=sx*uy-sy*ux, b=(dx*qx+dy*qy+dz*qz)/D; if(b<-1e-6||a+b>1+1e-6) return false;
      const t=(wx*qx+wy*qy+wz*qz)/D; return t>0&&(1-t)*Math.hypot(dx,dy,dz)>0.001; };
    // the middle of a sub-face; its point nearest to the brush's middle, when the ball does not hold it
    const mid=f=>{ const o=f*9; if(ball(f)) return [cen[f*3],cen[f*3+1],cen[f*3+2]]; const Q=[p.x,p.y,p.z], A=[pos[o],pos[o+1],pos[o+2]], u=[pos[o+3]-A[0],pos[o+4]-A[1],pos[o+5]-A[2]], w=[pos[o+6]-A[0],pos[o+7]-A[1],pos[o+8]-A[2]];
      const dt=(a,b)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2], at=(a,b)=>[A[0]+a*u[0]+b*w[0],A[1]+a*u[1]+b*w[1],A[2]+a*u[2]+b*w[2]], q=[Q[0]-A[0],Q[1]-A[1],Q[2]-A[2]];
      const uu=dt(u,u), uw=dt(u,w), ww=dt(w,w), qu=dt(q,u), qw=dt(q,w), D=uu*ww-uw*uw, a=D>0?(ww*qu-uw*qw)/D:-1, b=D>0?(uu*qw-uw*qu)/D:-1; if(a>=0&&b>=0&&a+b<=1) return at(a,b);
      let best=null, bd=Infinity; const h=(n,d)=>d>0?Math.max(0,Math.min(1,n/d)):0, k1=h(qu,uu), k2=h(qw,ww), k3=h(uu-uw-qu+qw,uu-2*uw+ww);
      for(const m of [at(k1,0),at(0,k2),at(1-k3,k3)]){ const d=(m[0]-Q[0])**2+(m[1]-Q[1])**2+(m[2]-Q[2])**2; if(d<bd){ bd=d; best=m; } }
      return best; };
    // -> 0 no, 1 all of it, 2 the part of it inside this ball (an answer of this dab, not of the view)
    const hidden=f=>{ if(camera.isOrthographicCamera) return 0; const o=f*9, P=[0,0,0], M=mid(f), C=[M[0]-p.x,M[1]-p.y,M[2]-p.z], R=0.98*brushR, cc=C[0]*C[0]+C[1]*C[1]+C[2]*C[2]-R*R; let g0=-1, part=false;
      for(const [a,b] of HP){ for(let k=0;k<3;k++) P[k]=pos[o+k]*(1-a-b)+pos[o+3+k]*a+pos[o+6+k]*b;
        { const ux=P[0]-M[0], uy=P[1]-M[1], uz=P[2]-M[2], A=ux*ux+uy*uy+uz*uz, B=ux*C[0]+uy*C[1]+uz*C[2];
          if(A+2*B+cc>0){ const t=(cc<0&&A>0)?(Math.sqrt(B*B-A*cc)-B)/A:0; part=true; P[0]=M[0]+t*ux; P[1]=M[1]+t*uy; P[2]=M[2]+t*uz; } }
        if(g0>=0&&before(g0,P)) continue;   // the one that hid the place before it, asked first
        v.set(P[0],P[1],P[2]).project(camera); if(v.z<-1||v.z>1) return 0;
        const x=Math.floor((v.x+1)*0.5*AMID.W)-x0, y=Math.floor((v.y+1)*0.5*AMID.H)-y0, T=[]; g0=-1;
        for(let k=0;k<9&&g0<0;k++){ const i=x+[0,1,-1,0,0,1,1,-1,-1][k], j=y+[0,0,0,1,-1,1,-1,1,-1][k]; if(i<0||j<0||i>=w||j>=h) continue; const g=idAt(i,j); if(g<0||g===f||T.indexOf(g)>=0) continue; T.push(g); if(before(g,P)) g0=g; }
        // at an edge a pixel wide the one that hides the place may own no pixel there: those that share a corner with the owners
        for(let q=0;q<T.length&&g0<0;q++){ const i=net.loc.get(T[q]); if(i!==undefined) g0=net.around(i,g=>g!==f&&before(g,P)); }
        if(g0<0) return 0; }
      return part?2:1; };
    // 1168: a sub-face that owns no pixel and is not seen was asked again at every dab that passed over it. The answer is of
    // the view alone — its own pixel, the owners around it and the way to them along the surface — as long as the window held
    // all nine pixels and the search was not cut (by the net's edge, or by its 20,000 steps): such a "no" is kept for the view
    const no=AMID.no||null, ball=f=>{ const x=cen[f*3]-p.x, y=cen[f*3+1]-p.y, z=cen[f*3+2]-p.z; return x*x+y*y+z*z<=brushR*brushR; };
    return {has:f=>{
      if(out.has(f)) return true;
      if(no&&no.has(f)) return false;
      v.set(cen[f*3],cen[f*3+1],cen[f*3+2]).project(camera); if(v.z<-1||v.z>1) return false;
      const pi=Math.floor((v.x+1)*0.5*AMID.W)-x0, pj=Math.floor((v.y+1)*0.5*AMID.H)-y0, O=[];
      for(let dj=-1;dj<=1;dj++) for(let di=-1;di<=1;di++){ const i=pi+di, j=pj+dj;
        if(i<0||j<0||i>=w||j>=h) continue; const g=idAt(i,j); if(g>=0&&O.indexOf(g)<0) O.push(g); }
      const held=no&&(pi>=1||x0===0)&&(pj>=1||y0===0)&&(pi<=w-2||x1===AMID.W-1)&&(pj<=h-2||y1===AMID.H-1);
      if(!O.length){ if(held) no.add(f); return false; }
      if(O.indexOf(f)>=0){ out.add(f); return true; }
      if(!net) net=mkNet();
      const hid=hidden(f);   // 1271
      const tl=hid?()=>kp*camera.position.distanceTo(v.set(cen[f*3],cen[f*3+1],cen[f*3+2])):g=>tol(f,g);
      const i=net.loc.get(f); if(i===undefined) return false;
      // the nearest owner along the surface is, almost always, one of the pixels around it: then the answer is read off
      const g=net.lab[i];
      if(g>=0&&O.indexOf(g)>=0&&net.D[i]<=tl(g)){ out.add(f); return true; }
      // otherwise (the edge of a wall, a fold) a search of its own toward the owners around it, within their tolerance
      let tm=0; for(const q of O) tm=Math.max(tm,tl(q));
      const keep=held&&hid!==2&&tm<=net.T&&ball(f);
      if(net.D[i]>tm&&tm<=net.T){ if(keep) no.add(f); return false; }
      const way=net.reach(i,O,tl,tm);
      if(way){ out.add(f); return true; }
      if(keep&&way===false) no.add(f);
      return false; }};
  }
  // 473/4: the surface around a dab of the flat brush, as a net of faces — the faces whose centroid is within R of p
  // (the screen's amBallFaces), joined where they share a corner (by position, to 10 µm: the screens' faces are
  // unindexed, and their shared corners are the same numbers — measured on the payloads, the map's overview and the
  // package's subdivision), each step the distance between the two centroids. D: the distance along it from every
  // face to the nearest seed (the faces that own a pixel), up to T, and lab: which seed; reach(i,O,tolOf,tm): whether
  // face i reaches one of the faces O within that face's tolerance — a search of its own, at most 20,000 steps
  function amSurfNet(p,R,seed,T){
    const L=[], loc=new Map();
    amBallFaces(p,R,f=>{ if(!loc.has(f)){ loc.set(f,L.length); L.push(f); } });
    const M=L.length;
    let cap=16; while(cap<6*M) cap<<=1; const mask=cap-1;
    const slot=new Int32Array(cap).fill(-1), K=new Float64Array(9*M+3), vid=new Int32Array(3*M); let nv=0;
    for(let i=0;i<M;i++){ const o=L[i]*9;
      for(let c=0;c<3;c++){ const kx=Math.round(pos[o+c*3]*1e5), ky=Math.round(pos[o+c*3+1]*1e5), kz=Math.round(pos[o+c*3+2]*1e5);
        let hh=(Math.imul(kx|0,73856093)^Math.imul(ky|0,19349663)^Math.imul(kz|0,83492791))&mask;
        for(;;){ const s=slot[hh];
          if(s<0){ slot[hh]=nv; K[nv*3]=kx; K[nv*3+1]=ky; K[nv*3+2]=kz; vid[i*3+c]=nv++; break; }
          if(K[s*3]===kx&&K[s*3+1]===ky&&K[s*3+2]===kz){ vid[i*3+c]=s; break; }
          hh=(hh+1)&mask; } } }
    const st=new Int32Array(nv+1); for(let k=0;k<3*M;k++) st[vid[k]+1]++;
    for(let k=0;k<nv;k++) st[k+1]+=st[k];
    const at=st.slice(0,nv), fv=new Int32Array(3*M); for(let k=0;k<3*M;k++) fv[at[vid[k]]++]=(k/3)|0;
    const C=new Float64Array(3*M); for(let i=0;i<M;i++){ const a=L[i]*3; C[i*3]=cen[a]; C[i*3+1]=cen[a+1]; C[i*3+2]=cen[a+2]; }
    const step=(i,j)=>{ const x=C[i*3]-C[j*3], y=C[i*3+1]-C[j*3+1], z=C[i*3+2]-C[j*3+2]; return Math.sqrt(x*x+y*y+z*z); };
    // a binary heap of (distance, face)
    const heap=()=>{ const hv=[], hi=[];
      return {n:()=>hv.length,
        push(x,i){ let k=hv.length; hv.push(x); hi.push(i);
          while(k>0){ const u=(k-1)>>1; if(hv[u]<=x) break; hv[k]=hv[u]; hi[k]=hi[u]; k=u; } hv[k]=x; hi[k]=i; },
        pop(){ const ti=hi[0], lx=hv.pop(), li=hi.pop(), n=hv.length;
          if(n){ let k=0; for(;;){ let c=2*k+1; if(c>=n) break; if(c+1<n&&hv[c+1]<hv[c]) c++; if(hv[c]>=lx) break; hv[k]=hv[c]; hi[k]=hi[c]; k=c; }
            hv[k]=lx; hi[k]=li; }
          return ti; },
        top:()=>hv[0]}; };
    const D=new Float64Array(M).fill(Infinity), lab=new Int32Array(M).fill(-1), Q=heap();
    for(let i=0;i<M;i++) if(seed.has(L[i])){ D[i]=0; lab[i]=L[i]; Q.push(0,i); }
    while(Q.n()){ const x=Q.top(), i=Q.pop(); if(x>D[i]) continue;
      for(let c=0;c<3;c++){ const vv=vid[i*3+c];
        for(let k=st[vv];k<st[vv+1];k++){ const j=fv[k]; if(j===i) continue;
          const nd=x+step(i,j); if(nd<D[j]&&nd<=T){ D[j]=nd; lab[j]=lab[i]; Q.push(nd,j); } } } }
    function reach(i0,O,tolOf,tm){
      const dd=new Map([[i0,0]]), H=heap(); H.push(0,i0); let n=0;
      while(H.n()&&n<20000){ const x=H.top(), i=H.pop(); if(x>dd.get(i)) continue; n++;
        if(O.indexOf(L[i])>=0&&x<=tolOf(L[i])) return true;
        for(let c=0;c<3;c++){ const vv=vid[i*3+c];
          for(let k=st[vv];k<st[vv+1];k++){ const j=fv[k]; if(j===i) continue;
            const nd=x+step(i,j); if(nd<=tm&&!(dd.get(j)<=nd)){ dd.set(j,nd); H.push(nd,j); } } } }
      return n<20000?false:null;   // 1168: null — stopped by its steps, not an answer
    }
    // 1271: the first of the faces that share a corner with face i for which fn says yes, or -1
    const around=(i,fn)=>{ for(let c=0;c<3;c++){ const vv=vid[i*3+c]; for(let k=st[vv];k<st[vv+1];k++) if(fv[k]!==i&&fn(L[fv[k]])) return L[fv[k]]; } return -1; };
    return {loc:loc, D:D, lab:lab, T:T, reach:reach, around:around, M:M};
  }
  // 473/4: every face whose centroid is within R of p — for amSurfNet, on the measurement screen's and the iPad's
  // grid of cells (the map has its own, on the brush's cells)
  function amBallFaces(p,R,fn){
    const R2=R*R, i0=Math.floor((p.x-R)/CELL), i1=Math.floor((p.x+R)/CELL), j0=Math.floor((p.y-R)/CELL), j1=Math.floor((p.y+R)/CELL),
          k0=Math.floor((p.z-R)/CELL), k1=Math.floor((p.z+R)/CELL);
    for(let ix=i0;ix<=i1;ix++) for(let iy=j0;iy<=j1;iy++) for(let iz=k0;iz<=k1;iz++){
      const a=grid.get(ckey(ix,iy,iz)); if(!a) continue;
      for(let n=0;n<a.length;n++){ const f=a[n], dx=cen[f*3]-p.x, dy=cen[f*3+1]-p.y, dz=cen[f*3+2]-p.z;
        if(dx*dx+dy*dy+dz*dz<=R2) fn(f); } }
  }
  function amSetShape(k){
    brushShape=(k==='flat')?'flat':'ball';
    const b=document.getElementById('sBall'), f=document.getElementById('sFlat');
    if(b) b.classList.toggle('on',brushShape==='ball'); if(f) f.classList.toggle('on',brushShape==='flat');
  }
  if($('sBall')) $('sBall').onclick=()=>amSetShape('ball');
  if($('sFlat')) $('sFlat').onclick=()=>amSetShape('flat');
  function paintAt(e,hit0){
    if(typeof amLaterRec!=='undefined'&&amLaterRec&&!hit0){ amLaterAdd(e); return; }   // fix-cutbrush: the stroke is kept, laid when the cut ends (amLater)
    if(typeof amCutJob!=='undefined'&&amCutJob) return;   // 555: waits for the whole layer's cut
    const hit=hit0||castAt(e);   // 549: paintAtAll has cast it already
    if(!hit0&&typeof amFillRay==='function'){ amFillBy=null; amFillQ.length=0; amFillAt=amFillRay(e,amFillView()); amFillAt.hit=hit; }   // 1167: the press — the walk begins at it
    if(!hit.length)return;
    const p=hit[0].point,r2=brushR*brushR;let ch=false;
    const val=(mode==='add')?1:-1;
    amStrokeDab(p); if(val<0&&smLevelOf(types[activeT])>0) smLiveHide(types[activeT].id,p,brushR);   // 433                               // 324: the stroke's balls
    const seen=amSeenUnder(e,p);                  // 6: null = the ball; a set = the flat cut
    if(val<0&&typeof amFlatDab==='function') amFlatDab(e,p,seen);   // 1296
    const hm=(typeof amCropMask==='function')?amCropMask():null;   // 721: a sub-face a display crop hides is not marked whole (the line is cut at the wall)
    const ix0=Math.floor((p.x-brushR)/CELL),ix1=Math.floor((p.x+brushR)/CELL);
    const iy0=Math.floor((p.y-brushR)/CELL),iy1=Math.floor((p.y+brushR)/CELL);
    const iz0=Math.floor((p.z-brushR)/CELL),iz1=Math.floor((p.z+brushR)/CELL);
    for(let ix=ix0;ix<=ix1;ix++)for(let iy=iy0;iy<=iy1;iy++)for(let iz=iz0;iz<=iz1;iz++){
      const a=grid.get(ckey(ix,iy,iz)); if(!a)continue;
      for(let n=0;n<a.length;n++){const f=a[n];
        const dx=cen[f*3]-p.x,dy=cen[f*3+1]-p.y,dz=cen[f*3+2]-p.z;
        if(dx*dx+dy*dy+dz*dz<=r2&&!(hm&&hm[f])){
          { const M=types[activeT].manual;
            if(M[f]!==val&&(!seen||seen.has(f))){recH(activeT,f);M[f]=val;amSUpd(activeT,f);
              // 548: in a stroke of the line, the sub-face is coloured by the tick, after the line has taken it (amMarkTick) —
              // coloured here, it showed WHOLE across the line until the tick caught up; on the iPad, a frame or two.
              // 549: but one WHOLLY inside this ball (its three corners within 0.9r) is on no line — coloured at once; the
              // ball brush only (the flat one's cut is not the ball)
              let inB=!seen&&typeof pos!=='undefined';
              if(inB){ const o=f*9; for(let k=0;k<9&&inB;k+=3){ const ax=pos[o+k]-p.x, ay=pos[o+k+1]-p.y, az=pos[o+k+2]-p.z;
                if(ax*ax+ay*ay+az*az>0.81*r2) inB=false; } }
              if(amLive&&typeof amPendQ!=='undefined'&&!inB) amPendQ.push(f,amLive.c.length); else recolorFace(f);   // 549: and where the line was
              ch=true;} }
        }}}
    // 494: the sub-faces it recoloured go up at the frame (amColFlush); the area is counted once the stroke ends
    // (amStrokeEnd), by the same full count — a touch with no stroke (no ball line) still counts it here
    if(ch&&!amLive) updateArea();}
  // 548 (Eli: "משיכות רציפות יותר זה טוב"): every sample the browser gathered since the last event — a pencil gives 240 a
  // second, the event comes at the screen's 60 — so a fast stroke is one line and not beads
  // 549 (Eli, iPad 52: "המשיכה מעט איטית (לא מספיקה להתעדכן בזמן)"): a sample is a ball only when it has gone a quarter of
  // the radius from the last ball — balls that close cover nothing new (a dab of the line is 0.2r apart anyway), and a
  // pencil's 240 a second on a slow hand were four full balls a frame. The event's own sample always is one
  // 1167 (Eli, Yad Kennedy: "אני מקבל נקודות ולא משיכה רציפה"; "בכל מקרה אני רוצה שזה יהיה רציף"): the samples themselves
  // are far apart when the hand is fast — 20 px and more, over a brush of 10 — and nothing stood between them. The way from
  // one to the next is now walked on the screen (amFillRun), a ray for each step, so what is filled lies on the surface the
  // hand passed over and nowhere else. The samples wait in a queue, and are walked in their order
  var amPaintLast=null, amFillAt=null, amFillQ=[];
  const AM_FILL_PX=6, AM_FILL_MS=6;   // the longest step on the screen; the walk's share of an event, and of a frame
  function paintAtAll(e){
    if(typeof amLaterRec!=='undefined'&&!amLaterRec&&!amLaterNow&&amLive&&amCutJob) amLaterCut();   // fix-cutbrush: a cut began within the stroke
    if(typeof amLaterRec!=='undefined'&&amLaterRec){ amLaterAdd(e); return; }   // fix-cutbrush: kept for the cut's end (amLater)
    if(typeof amCutJob!=='undefined'&&amCutJob) return;   // 555: waits for the whole layer's cut
    const L=(e&&e.getCoalescedEvents)?e.getCoalescedEvents():null, S=(L&&L.length>1)?L:[e], v=amFillView();
    for(let i=0;i<S.length;i++){ const s=amFillRay(S[i],v); s.own=(i===S.length-1); amFillQ.push(s); }
    if(!amFillRun(AM_FILL_MS)) amMarkDue=true;   // the rest at the next frame (amMarkTick), and all of it by the stroke's end
  }
  // the view a sample was taken in: between two views there is no way on the screen, and nothing is filled
  function amFillView(){ return camera.matrixWorld.elements.join()+'|'+camera.projectionMatrix.elements.join(); }
  // a sample: its place on the screen, and its ray in the model — from o through q, the ray castAt sends. The point halfway
  // between two samples on the screen has the ray halfway between theirs (all the q's lie on one plane before the camera),
  // so a sample that waits is cast in the view it was taken in
  function amFillRay(e,v){
    const r=el.getBoundingClientRect(), x=((e.clientX-r.left)/Math.max(1,r.width))*2-1, y=-((e.clientY-r.top)/Math.max(1,r.height))*2+1;
    ray.setFromCamera(new THREE.Vector2(x,y),camera);
    const o=ray.ray.origin, q=camera.isOrthographicCamera?o.clone().add(ray.ray.direction):new THREE.Vector3(x,y,0.5).unproject(camera);
    return {clientX:e.clientX, clientY:e.clientY, o:[o.x,o.y,o.z], q:[q.x,q.y,q.z], v:v, own:false, hit:null};
  }
  function amFillCast(s){
    ray.ray.origin.set(s.o[0],s.o[1],s.o[2]); ray.ray.direction.set(s.q[0]-s.o[0],s.q[1]-s.o[1],s.q[2]-s.o[2]).normalize();
    return ray.intersectObject(mesh,false);
  }
  function amFillMid(a,b){ const m=(p,q)=>[(p[0]+q[0])/2,(p[1]+q[1])/2,(p[2]+q[2])/2];
    return {clientX:(a.clientX+b.clientX)/2, clientY:(a.clientY+b.clientY)/2, o:m(a.o,b.o), q:m(a.q,b.q), v:b.v, own:false, hit:null}; }
  // is there something to ask between two neighbours of the walk? Over AM_FILL_PX on the screen — always (a pillar narrower
  // than the gap between two samples is marked too). On the surface — while they are more than a quarter of the radius apart:
  // the ball is due at a quarter, so two balls in a row are never more than half a radius apart. Down to a thirtieth of a
  // pixel: what is still apart there is the edge of a near thing before a far one, and nothing is laid between them. At the
  // edge of the model — to half a pixel
  function amFillSplit(a,b,r){
    const px=Math.hypot(b.clientX-a.clientX,b.clientY-a.clientY); if(px>AM_FILL_PX) return true;
    const A=a.hit.length, B=b.hit.length; if(!A&&!B) return false; if(!A||!B) return px>0.5;
    const p=a.hit[0].point, q=b.hit[0].point;
    return px>1/30&&Math.hypot(q.x-p.x,q.y-p.y,q.z-p.z)>0.25*r;
  }
  // walks the queue, within `ms` (0 — to its end). -> is it done. The last ball is the line's own last dab, when there is a
  // line: a sample that painted and was no dab (under 0.2r) is not counted, or the line's dabs would drift apart
  function amFillRun(ms){
    const t0=performance.now();
    while(amFillQ.length){
      if(typeof amCutJob!=='undefined'&&amCutJob){ if(typeof amLaterCut==='function'&&!amLaterNow&&amLive&&!amFillBy){ amLaterCut(); return true; }   // fix-cutbrush: kept, not dropped
        amFillQ.length=0; amFillAt=null; return true; }   // 555
      const b=amFillQ[0], a=amFillAt, by=(typeof amFillBy!=='undefined')?amFillBy:null, live=by?null:(typeof amLive!=='undefined')?amLive:null,
            r=by?by.r():live?Math.min(brushR,live.r):brushR;
      if(!b.hit) b.hit=amFillCast(b);
      if(a&&a.v===b.v&&amFillSplit(a,b,r)) amFillQ.unshift(amFillMid(a,b));
      else{ amFillQ.shift(); amFillAt=b;
        if(b.hit.length){ const p=b.hit[0].point, l=by?by.c():live?live.c:null, c=l&&l.length?l:null, n=c?c.length:0, z=c?[c[n-3],c[n-2],c[n-1]]:amPaintLast;
          if(b.own||!a||!z||Math.hypot(p.x-z[0],p.y-z[1],p.z-z[2])>=0.25*r){ if(by) by.put(b); else paintAt(b,b.hit); amPaintLast=[p.x,p.y,p.z]; } } }
      if(ms&&amFillQ.length&&performance.now()-t0>ms) return false; }
    return true;
  }
  // the same walk for the other brushes that mark as they are dragged (1167): `by` — how the brush is put at a point, its
  // radius, and where its last ball was. Their press comes here too: the walk begins at it
  var amFillBy=null;
  function amFillAll(e,by){
    if(amFillBy!==by){ amFillBy=by; amFillQ.length=0; amFillAt=null; amPaintLast=null; }
    const L=(e&&e.getCoalescedEvents)?e.getCoalescedEvents():null, S=(L&&L.length>1)?L:[e], v=amFillView();
    for(let i=0;i<S.length;i++){ const s=amFillRay(S[i],v); s.own=(i===S.length-1); amFillQ.push(s); }
    if(!amFillRun(by.ms)) amMarkDue=true;
  }
  // the brush during the whole cut (fix-cutbrush, 25/12; from the open list: "משיכות מברשת שנעשו בזמן שהחיתוך ברקע עוד רץ
  // הולכות לאיבוד"): while the whole cut runs (the opening, a sheet loaded — 555) the brush waited for it, and what the hand
  // drew in the meantime went nowhere. Now the stroke is kept — each sample with its ray in the model and the view it was taken
  // in (amFillRay), as a sample that waits for the walk is kept anyway — and laid when the cut ends, strokes in their order,
  // through the same path as a stroke of the hand (amStrokeBegin, paintAt, the walk, amStrokeEnd, commitH): the same layer,
  // brush, radius, side and display crops. The flat brush sees what it saw when the stroke was drawn: the camera is put at that
  // view for the moment the stroke is laid (nothing is drawn on the screen in between), and back. Nothing is blocked
  var amLater=[], amLaterRec=null, amLaterOn=null, amLaterNow=false, amLaterGone=[];
  function amLaterCam(){ return {p:camera.position.clone(), q:camera.quaternion.clone(), u:camera.up.clone(),
    P:camera.projectionMatrix.clone(), Pi:camera.projectionMatrixInverse.clone()}; }
  function amLaterSet(c){ camera.position.copy(c.p); camera.quaternion.copy(c.q); camera.up.copy(c.u);
    camera.projectionMatrix.copy(c.P); camera.projectionMatrixInverse.copy(c.Pi); camera.updateMatrixWorld(true); }
  // a stroke begins while the cut runs, or is asked for (amMarkSoon's timer: it would begin within the stroke)
  // ... or while the work's own saved sheet is on its way (the opening: the model is on the screen a moment before it, and a
  // stroke then went to the empty layer of before it — 741 — and the sheet wrote over it): kept, and laid on its layer once it is on
  function amLaterLoading(){ return typeof amLoading==='function'&&amLoading(); }
  function amLaterBusy(){ return !amLaterNow&&!!(amCutJob||amMarkTimer||amLaterLoading()); }
  function amLaterBegin(){ amLaterRec={T:types[activeT], tid:types[activeT]&&types[activeT].id, pre:amLaterLoading(), r:brushR, mode:mode, shape:brushShape,
    k:(typeof amCropSnap==='function')?amCropSnap():null, s:[], cams:{}}; }
  function amLaterAdd(e){ const R=amLaterRec, v=amFillView(); if(!R.cams[v]) R.cams[v]=amLaterCam();
    const L=(e&&e.getCoalescedEvents)?e.getCoalescedEvents():null, S=(L&&L.length>1)?L:[e];
    for(let i=0;i<S.length;i++){ const s=amFillRay(S[i],v); s.own=(i===S.length-1); R.s.push(s); if(typeof amTraceAdd==='function') amTraceAdd(s,R); }
    if(typeof amLaterSoon==='function') amLaterSoon(); }   // the measurement screen: kept in the browser as it is drawn
  function amLaterEnd(){ const R=amLaterRec; amLaterRec=null; if(R&&R.s.length){ amLater.push(R);
      // the history where it stands after this stroke's own step (commitH comes right after, in the same turn): a step pushed
      // later (a layer deleted, a polygon) is taken back before this stroke — the last first (amLaterHist)
      Promise.resolve().then(()=>{ if(R.n===undefined) R.n=undoStack.length; }); amLaterGone.length=0; amLaterRun(); if(typeof updateHB==='function') updateHB(); } }
  // a kept part still open when a stroke begins (any way a stroke could end without amStrokeEnd taking it): kept, never added to
  // by the next stroke — that one has its own layer, radius and side
  function amLaterClose(){ const R=amLaterRec; if(!R||amLaterNow) return; amLaterRec=null;
    if(R.s.length){ amLater.push(R); amLaterGone.length=0; setTimeout(amLaterRun,0); if(typeof updateHB==='function') updateHB(); } }
  // Ctrl+Z, Ctrl+Y and ↶ ↷ while a stroke waits for the cut (the screen team's reading, 25/12): a step back waits for the cut's
  // end and finds another step on the top then (amHistWait), or the history is empty and the press did nothing — and the stroke
  // was laid after it. Now a step back takes the last kept stroke off the list (it is never laid), and a step forward puts it back,
  // as long as the history did not move since (another step on the top — the step forward is then the history's, as always).
  // A step waiting in the other direction is taken back first, as amHistWait does. Returns true when the press is answered here
  // A step back that waited for the cut (amHistWait) is the history's own when it runs: it never takes a stroke kept after the press
  // (amHistByWait — the screen team's reading, 25/12)
  function amLaterHist(fwd){
    if(amLaterNow||(typeof amHistByWait!=='undefined'&&amHistByWait)) return false;
    if(typeof amHistWaits==='function'&&amHistWaits()&&amHistW.fwd!==fwd){
      // no step in that direction, neither kept nor of the history: the press says nothing and the wait stands (1181, S85)
      if(!(fwd?redoStack:undoStack).length&&!(fwd?amLaterGone:amLater).length) return false;
      amHistWait(fwd); return true; }
    if(!fwd){ if(!amLater.length) return false;
      // a step of the history after the last stroke kept (the coordinator, 25/12: a stroke, then a layer deleted, Ctrl+Z took the
      // stroke back): that step first, as any Ctrl+Z during the cut — it waits (amHistWait); a step already waiting counts as gone
      const R=amLater[amLater.length-1], top=undoStack.length-((typeof amHistWaits==='function'&&amHistWaits()&&!amHistW.fwd)?1:0);
      if(typeof R.n==='number'&&top>R.n){
        if(!amCutJob) return false;   // no cut runs (its timer, the sheet still loading): undo() takes that step at once
        amHistWait(false);
        // and at the cut's end that step first, then this stroke laid — laid first, its own step would be on the top, and the
        // waited one would not run (amHistWait runs only the step that was on the top at the press)
        if(amHistWaits()&&!amHistW.fwd){ const w=amCutJob.wait, i=w.indexOf(amLaterRun.fn); if(i>=0&&i<w.indexOf(amHistW.fn)){ w.splice(i,1); w.push(amLaterRun.fn); } }
        if(typeof updateHB==='function') updateHB(); return true; }
      amLaterGone.push({R:amLater.pop(), n:undoStack.length, top:undoStack[undoStack.length-1]}); }
    else { if(!amLaterCanRedo()){ amLaterGone.length=0; return false; }
      amLater.push(amLaterGone.pop().R); amLaterRun(); }   // laid at once when no cut runs: amLaterRun moves the next ones' mark along
    if(typeof amTraceRedraw==='function') amTraceRedraw(); if(typeof updateHB==='function') updateHB(); invalidate(); return true; }
  // a stroke taken back comes back only while the history stands where it stood then (another step on the top: it is the history's)
  function amLaterCanRedo(){ const g=amLaterGone[amLaterGone.length-1];
    return !!g&&g.n===undoStack.length&&g.top===undoStack[undoStack.length-1]; }
  // another sheet replaces the work (or another work opens): what waited was drawn on the one before — dropped, as the strokes
  // already laid on it are replaced; never laid on the new one. `quiet` (the iPad's load, of the next work — the screen team,
  // 25/12): never updateHB — it asks for the recovery copy (amSnapSoon), and that would keep the work before's sheet under the
  // key of the one now opening. Elsewhere it is called only if something was dropped
  function amLaterDrop(quiet){ if(amLaterNow) return; const had=!!(amLater.length||amLaterRec||amLaterGone.length);
    amLater.length=0; amLaterRec=null; amLaterGone.length=0; amLaterOn=null; if(had&&typeof amTraceClear==='function') amTraceClear();
    if(had&&!quiet&&typeof updateHB==='function') updateHB(); }
  if(typeof window!=='undefined') window.__amLaterDrop=()=>amLaterDrop(true);   // the iPad: a work opened in the same page
  // a whole cut that begins in the middle of a stroke of the hand (a sheet that arrives, a recolouring, Ada's act): what the
  // hand drew until then stays as it is, and the rest is kept from here — the point the walk stands on (so the way to the next
  // one is walked, as in one stroke) and those that wait for it — and laid when the cut ends, as a second step of the history
  function amLaterCut(){ const L=amLive, T=types[amLiveT]; if(!L||!T||amLaterRec) return;
    amLaterRec={T:T, tid:T.id, pre:amLaterLoading(), r:L.r, mode:(L.s>0)?'add':'rem', shape:brushShape, k:L.k||null, s:[], cams:{}};
    const v=amFillView(); amLaterRec.cams[v]=amLaterCam();
    for(const s of [amFillAt].concat(amFillQ)) if(s){ s.hit=null; s.own=false; amLaterRec.s.push(s); if(typeof amTraceAdd==='function') amTraceAdd(s,amLaterRec); }
    amFillQ.length=0; amFillAt=null; }
  // lays the kept strokes once no cut runs or is asked for, and no stroke of the hand is under way (it is never cut into)
  function amLaterRun(){
    if(!amLater.length||amLaterNow) return;
    // laid when the cut ends — after a step back that waits for it (the screen team, 25/12): any one waiting now was pressed
    // when no stroke waited (amLaterHist takes those first), so every stroke kept now came after the press and goes after it
    if(amCutJob){ const w=amCutJob.wait;
      if(amLaterOn!==amCutJob){ amLaterOn=amCutJob; amLaterRun.fn=()=>{ amLaterOn=null; amLaterRun(); }; amCutWhenDone(amLaterRun.fn); }
      else if(typeof amHistWaits==='function'&&amHistWaits()){ const i=w.indexOf(amLaterRun.fn), j=w.indexOf(amHistW.fn);
        if(i>=0&&j>i){ w.splice(i,1); w.push(amLaterRun.fn); } }
      return; }
    if(amMarkTimer||amLive||amLaterLoading()){ setTimeout(amLaterRun,40); return; }
    const was={a:activeT, r:brushR, m:mode, sh:brushShape, k:activeKind, t:areaTool, d:curDiff, c:curT, cam:amLaterCam(),
               q:amFillQ.splice(0), at:amFillAt, by:amFillBy, pl:amPaintLast, rec:amLaterRec};
    amLaterNow=true; amLaterRec=null;
    // strokes taken back that may come back now (amLaterCanRedo) still may once these are laid (the screen team, 25/12: two
    // strokes, Ctrl+Z twice, Ctrl+Y, the cut ends — the first was laid, and the second could not come back)
    const g0=amLaterGone.filter(x=>x.n===undoStack.length&&x.top===undoStack[undoStack.length-1]);
    try{
      while(amLater.length&&!amCutJob){ const R=amLater.shift(); let ti=types.findIndex(x=>x.id===R.tid);
        if(ti<0&&R.pre&&types.length) ti=0;   // drawn before the work's own sheet came, on the empty layer it replaced (the first): that layer's place
        if(ti<0) continue;   // its layer is gone (deleted since). By its id: the sheet that comes in at the opening makes new layers, and gives the first its own id
        const lay=()=>{
        activeT=ti; brushR=R.r; mode=R.mode; brushShape=R.shape; activeKind='area'; areaTool=AM_BRUSH;
        amFillBy=null; amFillAt=null; amPaintLast=null; beginH(); amStrokeBegin();
        if(amLive){ if(R.k) amLive.k=R.k; else delete amLive.k; }
        let v=null;
        for(const s of R.s){ if(s.v!==v){ amFillRun(0); v=s.v; if(R.cams[v]) amLaterSet(R.cams[v]); }   // a view before the cut began (amLaterCut) has no camera kept: as it is
          if(!amFillAt){ s.hit=amFillCast(s); amFillAt=s; paintAt(s,s.hit); } else amFillQ.push(s); }   // the press, as paintAt(e) puts it
        amFillRun(0); const op=amStrokeEnd(); if(typeof amLaterLaid==='function') amLaterLaid(R,types[ti],op&&(types[ti].ops||[]).includes(op)?op:null); commitH(); };
        if(R.box&&typeof amLaterAs==='function') amLaterAs(R,lay); else lay(); }   // R.box: kept by an earlier page (the measurement screen)
    } finally {
      amLaterSet(was.cam); amLaterNow=false; amLaterRec=was.rec;
      activeT=was.a; brushR=was.r; mode=was.m; brushShape=was.sh; activeKind=was.k; areaTool=was.t; curDiff=was.d; curT=was.c;
      amFillQ.length=0; for(const s of was.q) amFillQ.push(s); amFillAt=was.at; amFillBy=was.by; amPaintLast=was.pl;
      for(const x of g0){ x.n=undoStack.length; x.top=undoStack[undoStack.length-1]; }
      if(!amLater.length&&!amLaterRec&&typeof amTraceClear==='function') amTraceClear();   // all laid: the trace goes, in the same frame
      if(typeof updateHB==='function') updateHB();
      invalidate(); if(amLater.length) setTimeout(amLaterRun,0); }   // a cut that began between two of them: the rest after it
  }
  // the kept stroke seen while the cut runs (Eli approved it after the pictures, journal 1245; the coordinator, 25/12: "אם האדם
  // צובע ולא רואה כלום יותר משנייה, זה נראה כמו תקלה"): round dabs laid flat on the surface where the brush passed — a sign,
  // not the marking: it touches no mark, area, history or sheet, and goes the moment the kept strokes are laid (amLaterRun).
  // The brush's radius, ball and flat alike (what the flat one would not take — a wall behind a gap — is not taken out here).
  // Between two points of the hand farther than 0.4 of the radius, dabs in between (up to six radii apart: farther is a jump
  // over an edge, and nothing is laid across it)
  // A stroke taken off the list by Ctrl+Z, or put back by Ctrl+Y (amLaterHist): the trace drawn again from what still waits.
  // Its layer by its id, as amLaterRun lays it (amTraceT): in that layer's colour and its opacity ("שקיפות הסוג"), as its marking
  // is seen; nothing for a layer hidden, at 0, parked or deleted (its stroke is not laid either) — and a hide, an opacity, a
  // colour, a delete or its step back while strokes wait draws the trace again (amTraceSync, from amAreaVis, amAreaOp,
  // amRecolor, amLayerAfter). A stroke that takes marking off (mode 'rem') is not in the layer's colour — that would say "added":
  // a neutral grey, lighter (AM_TRACE_REM)
  // Once per pixel, and on the model only (the coordinator, 25/12: the dabs overlap and their opacity built up — the band came
  // out nearly solid and hid the model; and a dab at the model's edge stood out past it): the model writes 1 in the stencil
  // while a trace is seen (amTraceStencil), a dab draws only where it is 1 and raises it — the next dab on that pixel does not
  // draw, and off the model nothing does. One mesh for each opacity (amTraceMs): two layers in one cut each keep their own
  var amTraceMs=new Map(), amTraceN=0, amTraceLast=null;
  const AM_TRACE_REM={hex:'#8a8a8a', op:0.45};
  function amTraceT(R){ let T=types.find(x=>x.id===R.tid)||null;
    if(!T&&R.pre&&types.length) T=types[0];   // drawn before the work's own sheet came: on the first layer, as amLaterRun lays it
    return T; }
  function amTraceAdd(s,R){
    if(typeof THREE==='undefined'||typeof scene==='undefined'||!R) return;
    const T=amTraceT(R); if(!T||T.hid===true||T.park===true||!(T.op>0)) return;
    const h=s.hit||(s.hit=amFillCast(s)); if(!h||!h.length) return;
    const p=h[0].point.clone(), n=h[0].face?h[0].face.normal.clone().transformDirection(mesh.matrixWorld):new THREE.Vector3(0,0,1);
    const L=amTraceLast, put=[];
    if(L&&L.R===R){ const d=p.distanceTo(L.p), st=0.4*R.r; if(d>st&&d<6*R.r){ const k=Math.ceil(d/st);
      for(let i=1;i<k;i++) put.push([L.p.clone().lerp(p,i/k), L.n.clone().lerp(n,i/k).normalize()]); } }
    put.push([p,n]); amTraceLast={R:R, p:p, n:n};
    const rem=R.mode==='rem', col=new THREE.Color(rem?AM_TRACE_REM.hex:(T.hex||'#ffffff')), op=rem?AM_TRACE_REM.op:T.op;
    for(const [q,m] of put) amTraceDab(q,m,R.r,col,op);
    invalidate();
  }
  function amTraceDab(q,n,r,col,op){
    const key=(Math.round(op*100)/100).toFixed(2); let E=amTraceMs.get(key);
    if(!E||E.n>=E.M.instanceMatrix.count){
      const cap=E?2*E.M.instanceMatrix.count:1024;
      const M=new THREE.InstancedMesh(new THREE.CircleGeometry(1,20), new THREE.MeshBasicMaterial({transparent:true, opacity:+key,
        depthWrite:false, side:THREE.DoubleSide, polygonOffset:true, polygonOffsetFactor:-4, polygonOffsetUnits:-4,
        stencilWrite:true, stencilRef:1, stencilFunc:THREE.EqualStencilFunc, stencilZPass:THREE.IncrementStencilOp}), cap);
      M.frustumCulled=false; M.renderOrder=5;
      if(!amTraceMs.size) amTraceStencil(true);
      if(E){ const m4=new THREE.Matrix4(), c=new THREE.Color();
        for(let i=0;i<E.n;i++){ E.M.getMatrixAt(i,m4); M.setMatrixAt(i,m4); E.M.getColorAt(i,c); M.setColorAt(i,c); }
        scene.remove(E.M); E.M.geometry.dispose(); E.M.material.dispose(); }
      E={M:M, n:E?E.n:0}; amTraceMs.set(key,E); scene.add(M); }
    const o=new THREE.Object3D(); o.position.copy(q).addScaledVector(n,0.02*r);
    o.quaternion.setFromUnitVectors(new THREE.Vector3(0,0,1),n); o.scale.setScalar(r); o.updateMatrix();
    E.M.setMatrixAt(E.n,o.matrix); E.M.setColorAt(E.n,col); E.n++; amTraceN++;
    E.M.count=E.n; E.M.instanceMatrix.needsUpdate=true; if(E.M.instanceColor) E.M.instanceColor.needsUpdate=true;
  }
  function amTraceStencil(on){ if(typeof mesh==='undefined'||!mesh) return;
    for(const m of [].concat(mesh.material||[])) if(m){ m.stencilWrite=on; m.stencilRef=1; m.stencilFunc=THREE.AlwaysStencilFunc; m.stencilZPass=THREE.ReplaceStencilOp; } }
  function amTraceClear(){ const had=amTraceMs.size>0;
    for(const E of amTraceMs.values()){ scene.remove(E.M); E.M.geometry.dispose(); E.M.material.dispose(); }
    amTraceMs.clear(); if(had) amTraceStencil(false);
    amTraceN=0; amTraceLast=null; if(typeof invalidate==='function') invalidate(); }
  function amTraceRedraw(){ amTraceClear(); for(const R of amLater.concat(amLaterRec?[amLaterRec]:[])) for(const s of R.s) amTraceAdd(s,R); }
  function amTraceSync(){ if(typeof amLater!=='undefined'&&(amLater.length||amLaterRec||amTraceMs.size)) amTraceRedraw(); }
  // the hand lifted: what waits is walked, and the next press begins a walk of its own
  function amFillStop(){ amFillRun(0); amFillAt=null; amFillBy=null; }
  // the smoothed surface's brush (433): its ball is smOp's, made at the first point
  function amFillSm(e){ amFillAll(e,amFillSm.by||(amFillSm.by={ms:AM_FILL_MS, r:()=>smOp?smOp.r:brushR, c:()=>smOp?smOp.c:null, put:b=>smPaintAt(b)})); }
  // the tapes' eraser: it has no ball line, so the last point it was put at is kept (amPaintLast). What one event erased is
  // one step of the history (a piece made and cut again within it is in neither the before nor the after)
  function amFillLn(e){ const n0=undoStack.length;
    amFillAll(e,amFillLn.by||(amFillLn.by={ms:0, r:()=>Math.max(0.02,lineW*2), c:()=>null, put:b=>{ eraseLineAt(b.hit[0].point); invalidate(); }}));
    if(undoStack.length>n0+1){ const all=[].concat(...undoStack.splice(n0)), made=new Set(all.filter(d=>d[0]==='L+').map(d=>d[1]));
      const gone=new Set(all.filter(d=>d[0]==='L-'&&made.has(d[1])).map(d=>d[1]));
      const step=all.filter(d=>!gone.has(d[1])); if(step.length) undoStack.push(step); updateHB(); } }

  /* ---- length stroke: sample the pencil path into a surface polyline ---- */
  function lineEraseAt(e){const hit=castAt(e); if(!hit.length)return;
    eraseLineAt(hit[0].point); invalidate();
  }
  function lineAt(e){if(activeL<0)return;
    const hit=castAt(e); if(!hit.length)return;
    // 522: a wide tape is not lifted off the wall by its width — the line is measured where it is drawn, so the lift
    // stops where the old widest tape's was (2.4 cm)
    const h=hit[0]; const nrm=h.face?h.face.normal:null; const lift=Math.min(0.024,Math.max(0.004,lineW*0.8));
    const px=h.point.x+(nrm?nrm.x*lift:0), py=h.point.y+(nrm?nrm.y*lift:0), pz=h.point.z+(nrm?nrm.z*lift:0);
    if(!curLine){curLine={t:lenTypes[activeL].id,pts:[px,py,pz],len:0,w:lineW,obj:null};return;}
    const p=curLine.pts, n=p.length;
    const d=Math.hypot(px-p[n-3],py-p[n-2],pz-p[n-1]);
    if(d<MIN_SEG)return;
    p.push(px,py,pz); curLine.len+=d;
    if(curLine.obj)scene.remove(curLine.obj);
    curLine.obj=lineObj(curLine); scene.add(curLine.obj); invalidate();
  }
  // ---- the tape's skin (decision 74, slice 3) --------------------------------------------
  // A flat world-space band from the STORED stations+normals: lifted 4 mm along the smoothed
  // normal, width across it. Display only — the measured geometry is the stations
  // themselves; this offset never enters a number.
  function amRibbonGeom(st, nm, w){
    const n=st.length/3;
    if(n<2||!nm||nm.length!==st.length) return null;
    const half=Math.max(w||0.008,0.004), lift=0.004;
    const pos=new Float32Array(n*6), idx=[];
    const P=new THREE.Vector3(),N=new THREE.Vector3(),T=new THREE.Vector3(),Sd=new THREE.Vector3();
    for(let i=0;i<n;i++){
      P.set(st[i*3],st[i*3+1],st[i*3+2]); N.set(nm[i*3],nm[i*3+1],nm[i*3+2]);
      const a=Math.max(i-1,0), b=Math.min(i+1,n-1);
      T.set(st[b*3]-st[a*3],st[b*3+1]-st[a*3+1],st[b*3+2]-st[a*3+2]);
      if(T.lengthSq()<1e-12)T.set(1,0,0); T.normalize();
      Sd.crossVectors(N,T); if(Sd.lengthSq()<1e-12)Sd.set(0,1,0);
      Sd.normalize().multiplyScalar(half);
      const ox=N.x*lift, oy=N.y*lift, oz=N.z*lift;
      pos[i*6  ]=P.x-Sd.x+ox; pos[i*6+1]=P.y-Sd.y+oy; pos[i*6+2]=P.z-Sd.z+oz;
      pos[i*6+3]=P.x+Sd.x+ox; pos[i*6+4]=P.y+Sd.y+oy; pos[i*6+5]=P.z+Sd.z+oz;
      if(i){const k=(i-1)*2; idx.push(k,k+1,k+2, k+1,k+3,k+2);}
    }
    // u = metres along the band, for the dash pattern (user 14/08)
    const uvs=new Float32Array(n*4); let run=0;
    for(let i=0;i<n;i++){
      if(i) run+=Math.hypot(st[i*3]-st[i*3-3],st[i*3+1]-st[i*3-2],st[i*3+2]-st[i*3-1]);
      uvs[i*4]=run; uvs[i*4+1]=0; uvs[i*4+2]=run; uvs[i*4+3]=1;
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.BufferAttribute(pos,3));
    g.setAttribute('uv',new THREE.BufferAttribute(uvs,2));
    g.setIndex(idx);
    return g;
  }


  // The wheel's meaning on a tape (user 14/08): 0 = a solid band, 100 = dots along it,
  // the whole scale in between. A dash is a DISCARD in metres along the band, so it is
  // true length, identical in the editor and the report.
  function amTapeSkinMat(hex, op, designU, lenM){
    const m=new THREE.MeshBasicMaterial({color:new THREE.Color(hex), side:THREE.DoubleSide,
      transparent:(op<1)||false, opacity:(typeof op==='number')?op:1.0});
    m.onBeforeCompile=sh=>{
      sh.uniforms.amDesign=designU;
      sh.uniforms.amLen={value:Math.max(lenM||1e-6,1e-6)};
      sh.vertexShader=sh.vertexShader
        .replace('#include <common>','#include <common>\nvarying float vAU;')
        .replace('#include <begin_vertex>','#include <begin_vertex>\nvAU=uv.x;');
      sh.fragmentShader=sh.fragmentShader
        .replace('#include <common>','#include <common>\nvarying float vAU;uniform float amDesign;uniform float amLen;')
        .replace('#include <opaque_fragment>','float amDuty=1.0-0.85*amDesign;float amEnd=min(vAU,amLen-vAU);if(amEnd<0.03) amDuty=1.0;if(amDuty<0.999&&fract(vAU/0.06)>amDuty)discard;\n#include <opaque_fragment>');
    };
    m.userData.amDesign=designU;
    return m;
  }

  // ---- the measurement chain (decision 74, slice 1) -------------------------------------
  // Pen-up: resample at equal arc length -> corridor smoothing (hard clamp delta to the raw
  // stroke; corner cutting structurally bounded) -> iterated closest-point snap on the BVH.
  // The stations are the stroke's ONE truth: measured here, drawn here, saved in the sheet,
  // summed by the server. Calibrated in spike 2: A 0.011%, C/D ~0.57%, E clean bridge.

  // ---- the tape's skin (decision 74, slice 3) --------------------------------------------
  // A flat world-space band from the STORED stations+normals: lifted 4 mm along the smoothed
  // normal, width across it. Display only — the measured geometry is the stations
  // themselves; this offset never enters a number.
  function amRibbonGeom(st, nm, w){
    const n=st.length/3;
    if(n<2||!nm||nm.length!==st.length) return null;
    const half=Math.max(w||0.008,0.004), lift=0.004;
    const pos=new Float32Array(n*6), idx=[];
    const P=new THREE.Vector3(),N=new THREE.Vector3(),T=new THREE.Vector3(),Sd=new THREE.Vector3();
    for(let i=0;i<n;i++){
      P.set(st[i*3],st[i*3+1],st[i*3+2]); N.set(nm[i*3],nm[i*3+1],nm[i*3+2]);
      const a=Math.max(i-1,0), b=Math.min(i+1,n-1);
      T.set(st[b*3]-st[a*3],st[b*3+1]-st[a*3+1],st[b*3+2]-st[a*3+2]);
      if(T.lengthSq()<1e-12)T.set(1,0,0); T.normalize();
      Sd.crossVectors(N,T); if(Sd.lengthSq()<1e-12)Sd.set(0,1,0);
      Sd.normalize().multiplyScalar(half);
      const ox=N.x*lift, oy=N.y*lift, oz=N.z*lift;
      pos[i*6  ]=P.x-Sd.x+ox; pos[i*6+1]=P.y-Sd.y+oy; pos[i*6+2]=P.z-Sd.z+oz;
      pos[i*6+3]=P.x+Sd.x+ox; pos[i*6+4]=P.y+Sd.y+oy; pos[i*6+5]=P.z+Sd.z+oz;
      if(i){const k=(i-1)*2; idx.push(k,k+1,k+2, k+1,k+3,k+2);}
    }
    // u = metres along the band, for the dash pattern (user 14/08)
    const uvs=new Float32Array(n*4); let run=0;
    for(let i=0;i<n;i++){
      if(i) run+=Math.hypot(st[i*3]-st[i*3-3],st[i*3+1]-st[i*3-2],st[i*3+2]-st[i*3-1]);
      uvs[i*4]=run; uvs[i*4+1]=0; uvs[i*4+2]=run; uvs[i*4+3]=1;
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.BufferAttribute(pos,3));
    g.setAttribute('uv',new THREE.BufferAttribute(uvs,2));
    g.setIndex(idx);
    return g;
  }

  // The wheel's meaning on a tape (user 14/08): 0 = a solid band, 100 = dots along it,
  // the whole scale in between. A dash is a DISCARD in metres along the band, so it is
  // true length, identical in the editor and the report.
  function amTapeSkinMat(hex, op, designU, lenM){
    const m=new THREE.MeshBasicMaterial({color:new THREE.Color(hex), side:THREE.DoubleSide,
      transparent:(op<1)||false, opacity:(typeof op==='number')?op:1.0});
    m.onBeforeCompile=sh=>{
      sh.uniforms.amDesign=designU;
      sh.uniforms.amLen={value:Math.max(lenM||1e-6,1e-6)};
      sh.vertexShader=sh.vertexShader
        .replace('#include <common>','#include <common>\nvarying float vAU;')
        .replace('#include <begin_vertex>','#include <begin_vertex>\nvAU=uv.x;');
      sh.fragmentShader=sh.fragmentShader
        .replace('#include <common>','#include <common>\nvarying float vAU;uniform float amDesign;uniform float amLen;')
        .replace('#include <opaque_fragment>','float amDuty=1.0-0.85*amDesign;float amEnd=min(vAU,amLen-vAU);if(amEnd<0.03) amDuty=1.0;if(amDuty<0.999&&fract(vAU/0.06)>amDuty)discard;\n#include <opaque_fragment>');
    };
    m.userData.amDesign=designU;
    return m;
  }

  const AM_FIT={tol:0.008, station:0.02, fine:0.01, iters:8, ver:1};
  let amBVH=null;
  setTimeout(()=>{                       // built once, off the critical path (spike 1: <1s)
    try{ if(typeof MeshBVHLib!=='undefined'){
      // 333: the tree keeps the triangles in the model's own order (indirect). Built by default it
      // REORDERS them, and hit.faceIndex then counts in the new order, while every caller reads it
      // as the model's face: measured 28/09, 198 of 200 rays named a face up to 1.97 m from the
      // hit. Kept apart, the order is the model's, the geometry stays unindexed (4.5 MB less on
      // Kziv), and the closest point and the normals the tape fit asks are the same to the bit.
      amBVH=new MeshBVHLib.MeshBVH(geo,{indirect:true});
      // the same tree accelerates EVERY raycast in the editor (paint, grow, tape)
      geo.boundsTree=amBVH;
      THREE.Mesh.prototype.raycast=MeshBVHLib.acceleratedRaycast;
    } }
    catch(e){ console.warn('am: BVH build failed', e); }
  },50);
  function amResample(P, step){
    const s=[0]; for(let i=1;i<P.length;i++) s.push(s[i-1]+P[i].distanceTo(P[i-1]));
    const total=s[s.length-1]; if(total<1e-6) return P.slice();
    const n=Math.max(4, Math.round(total/step)), out=[];
    let j=0;
    for(let k=0;k<=n;k++){
      const t=total*k/n;
      while(j<s.length-2 && s[j+1]<t) j++;
      const f=(t-s[j])/Math.max(s[j+1]-s[j],1e-9);
      out.push(new THREE.Vector3().lerpVectors(P[j],P[j+1],Math.min(Math.max(f,0),1)));
    }
    return out;
  }
  // A tape drawn over a corner whose other side the eye did not see: two samples, one on each side, and the straight line between them
  // is in the air (or in the wall). That stretch goes along the wall: the wall's cut by a plane through both ends (the planes of the two
  // sides' directions and of the hand's own, the shortest wins). A way longer than twice the straight line is no corner but an opening
  // or a niche the hand passed over — the tape stays straight there, as a hole is bridged
  function amAround(raw, lift){
    const R0=0.012, STEP=0.02, MAXR=2, out=[raw[0]], V=()=>new THREE.Vector3(), tgt={point:V(),distance:0,faceIndex:0}, q=V();
    const ball=new THREE.Sphere(), tn=V();
    // the wall's side at a point of it: the triangles that touch the point, summed
    const nrm=p=>{ const s=V(); ball.center.copy(p); ball.radius=0.002; amBVH.shapecast({intersectsBounds:b=>b.intersectsSphere(ball), intersectsTriangle:t=>{ if(t.intersectsSphere(ball)){ t.getNormal(tn); s.add(tn); } return false; }}); return s.lengthSq()>1e-9?s.normalize():s; };
    const on=p=>{ amBVH.closestPointToPoint(p,tgt); const c=tgt.point.clone(); return {p:c, n:nrm(c)}; };
    for(let k=0;k+1<raw.length;k++){ const a=raw[k], b=raw[k+1], d=a.distanceTo(b); let way=null, far=0;
      if(d>0.03){ const n=Math.ceil(d/STEP); for(let i=1;i<n;i++){ q.lerpVectors(a,b,i/n); amBVH.closestPointToPoint(q,tgt); far=Math.max(far,tgt.distance); }
        if(far>lift+R0){ way=route(k,a,b); if(way) for(const p of way.pts) out.push(p); } }
      out.push(b); }
    return out;
    function route(k,a,b){
      const A=on(a), B=on(b), ab=V().subVectors(B.p,A.p), L=ab.length(); if(L<1e-3) return null; ab.divideScalar(L);
      const back=(i,s)=>{ let j=i; while(raw[j+s]&&raw[i].distanceTo(raw[j])<0.05) j+=s; return V().subVectors(raw[i],raw[j]).multiplyScalar(-s); };
      const us=[V().addVectors(A.n,B.n), A.n, B.n, back(k,-1), back(k+1,1)]; let best=null;
      const mid=V().addVectors(A.p,B.p).multiplyScalar(0.5), RR=MAXR*L/2+0.02;
      for(const u of us){ if(u.lengthSq()<1e-8) continue; u.normalize(); const N=V().crossVectors(ab,u); if(N.length()<0.25) continue; N.normalize();
        const w=cut(A,B,N,mid,RR); if(w&&w.len<=MAXR*L+0.02&&(!best||w.len<best.len)) best=w; }
      return best; }
    function cut(A,B,N,mid,RR){
      const D=-N.dot(A.p), nodes=[], adj=[], at=new Map(), W=0.004, cell=new Map(), sph=new THREE.Sphere(mid,RR), nn=V();
      const node=p=>{ const key=Math.round(p.x*1e5)+','+Math.round(p.y*1e5)+','+Math.round(p.z*1e5); let i=at.get(key); if(i!==undefined) return i;
        i=nodes.length; nodes.push(p.clone()); adj.push([]); at.set(key,i);
        const x=Math.floor(p.x/W), y=Math.floor(p.y/W), z=Math.floor(p.z/W);
        for(let l=-1;l<=1;l++) for(let m=-1;m<=1;m++) for(let o=-1;o<=1;o++){ const c=cell.get((x+l)+','+(y+m)+','+(z+o)); if(c) for(const j of c){ const e=nodes[j].distanceTo(p); if(e<W) link(i,j,e,null); } }
        const ck=x+','+y+','+z; let c=cell.get(ck); if(!c) cell.set(ck,c=[]); c.push(i); return i; };
      const link=(i,j,e,n)=>{ adj[i].push([j,e,n]); adj[j].push([i,e,n]); };
      const dot=(p)=>N.x*p.x+N.y*p.y+N.z*p.z+D, x1=V(), x2=V();
      amBVH.shapecast({
        intersectsBounds:bx=>{ if(!bx.intersectsSphere(sph)) return false; const cx=(bx.min.x+bx.max.x)/2, cy=(bx.min.y+bx.max.y)/2, cz=(bx.min.z+bx.max.z)/2;
          const e=Math.abs(N.x)*(bx.max.x-bx.min.x)/2+Math.abs(N.y)*(bx.max.y-bx.min.y)/2+Math.abs(N.z)*(bx.max.z-bx.min.z)/2; return Math.abs(N.x*cx+N.y*cy+N.z*cz+D)<=e+1e-9; },
        intersectsTriangle:t=>{ const s=[dot(t.a),dot(t.b),dot(t.c)], p=[t.a,t.b,t.c], h=[];
          for(let i=0;i<3;i++){ const j=(i+1)%3; if((s[i]>=0)!==(s[j]>=0)) h.push(V().lerpVectors(p[i],p[j],s[i]/(s[i]-s[j]))); }
          if(h.length===2){ t.getNormal(nn); link(node(h[0]),node(h[1]),h[0].distanceTo(h[1]),nn.clone()); } return false; } });
      const near=Q=>{ let bi=-1, bd=0.03; for(let i=0;i<nodes.length;i++) for(const [j,e,n] of adj[i]) if(n&&i<j){ const s=V().subVectors(nodes[j],nodes[i]), t=Math.min(Math.max(V().subVectors(Q.p,nodes[i]).dot(s)/Math.max(s.lengthSq(),1e-12),0),1), p=nodes[i].clone().addScaledVector(s,t), z=p.distanceTo(Q.p);
          if(z<bd){ bd=z; bi=[i,j,p,n]; } } return bi; };
      if(!nodes.length) return null; const sa=near(A), sb=near(B); if(sa===-1||sb===-1)return null;
      const S=nodes.length, T=S+1; nodes.push(sa[2],sb[2]); adj.push([],[]);
      for(const [i,h] of [[S,sa],[T,sb]]) for(const j of [h[0],h[1]]) link(i,j,nodes[i].distanceTo(nodes[j]),h[3]);
      if(sa[0]===sb[0]&&sa[1]===sb[1]) return null;
      const NN=nodes.length; let dist,from,via;
      const push=(H,e)=>{ H.push(e); let i=H.length-1; while(i>0){ const p=(i-1)>>1; if(H[p][0]<=H[i][0]) break; [H[p],H[i]]=[H[i],H[p]]; i=p; } };
      const pop=H=>{ const r=H[0], l=H.pop(); if(H.length){ H[0]=l; let i=0; for(;;){ let c=2*i+1; if(c>=H.length) break; if(c+1<H.length&&H[c+1][0]<H[c][0]) c++; if(H[i][0]<=H[c][0]) break; [H[c],H[i]]=[H[i],H[c]]; i=c; } } return r; };
      const walk=()=>{ dist=new Float64Array(NN).fill(Infinity); from=new Int32Array(NN).fill(-1); via=new Array(NN); const done=new Uint8Array(NN), H=[[0,S]]; dist[S]=0;
        while(H.length){ const [z,i]=pop(H); if(done[i]) continue; done[i]=1; if(i===T) break; for(const [j,e,n] of adj[i]) if(z+e<dist[j]){ dist[j]=z+e; from[j]=i; via[j]=n; push(H,[z+e,j]); } }
        return isFinite(dist[T]); };
      // the wall itself is torn there (a scan sees less of a hidden side): over the tear only, from one torn end to another — a step over
      // it costs three of its length, so the wall is followed as far as it is
      if(!walk()){ const up=Array.from({length:S},(_,i)=>i), top=i=>{ while(up[i]!==i) i=up[i]=up[up[i]]; return i; }, legs=new Map(), loose=[];
        for(let i=0;i<S;i++) for(const [j,e] of adj[i]) if(j<S&&e<W) up[top(i)]=top(j);   // ends closer than the weld are one place
        for(let i=0;i<S;i++){ const c=top(i); if(!legs.has(c)) legs.set(c,0); for(const [j] of adj[i]) if(j<S&&top(j)!==c) legs.set(c,legs.get(c)+1); }
        for(const [c,n] of legs) if(n===1) loose.push(c);
        for(let x=0;x<loose.length;x++) for(let y=x+1;y<loose.length;y++) link(loose[x],loose[y],3*nodes[loose[x]].distanceTo(nodes[loose[y]]),null);
        if(!walk()) return null; }
      const ids=[]; for(let i=T;i>=0;i=from[i]) ids.push(i); ids.reverse(); let len=0; for(let m=1;m<ids.length;m++) len+=nodes[ids[m]].distanceTo(nodes[ids[m-1]]);
      const pts=[]; for(let m=1;m+1<ids.length;m++){ const n=V(); for(const v of [via[ids[m]],via[ids[m+1]]]) if(v) n.add(v); if(n.lengthSq()<1e-9) continue; pts.push(nodes[ids[m]].clone().addScaledVector(n.normalize(),lift)); }
      return {len:len, pts:pts}; }
  }
  function amMeasureStroke(flat, w){
    if(!amBVH&&typeof amTreeNow==='function') amTreeNow();   // the tree still on its way from its helper: made here, this moment
    if(!amBVH) return null;              // library missing or not ready: stay raw, honestly
    let raw=[]; for(let i=0;i+2<flat.length;i+=3) raw.push(new THREE.Vector3(flat[i],flat[i+1],flat[i+2]));
    if(raw.length<3) return null;
    raw=amAround(raw, Math.min(0.024,Math.max(0.004,(w||0.008)*0.8)));   // the lift of a hand's point off the wall (lineAt)
    const D=AM_FIT.tol;
    let S=amResample(raw, AM_FIT.station);
    // corridor clamped to the raw POLYLINE (segments, not vertices): measuring against
    // vertices alone made sparse fast strokes scallop toward them (user 14/08). Near a
    // sharp raw corner the corridor tightens x2.5, so corners hold (user 14/08).
    const corners=[];
    {
      const v1=new THREE.Vector3(), v2=new THREE.Vector3();
      for(let i=1;i<raw.length-1;i++){
        v1.subVectors(raw[i],raw[i-1]); v2.subVectors(raw[i+1],raw[i]);
        if(v1.lengthSq()>1e-12&&v2.lengthSq()>1e-12&&v1.angleTo(v2)>Math.PI/6) corners.push(raw[i]);
      }
    }
    const _ab=new THREE.Vector3(), _pr=new THREE.Vector3(), _bp=new THREE.Vector3();
    // the raw line's segments by cells of 5 cm (a long segment in every cell it passes): a station asks the cells around it, ring by ring,
    // until no farther cell can hold a nearer segment — the same segment, the lowest number at a tie, as walking them all
    const CG=0.05, segs=new Map(), ckk=(x,y,z)=>x+','+y+','+z;
    for(let k=0;k+1<raw.length;k++){ const a=raw[k], b=raw[k+1], n=Math.max(1,Math.ceil(a.distanceTo(b)/(CG/2))); let was='';
      for(let i=0;i<=n;i++){ const t=i/n, key=ckk(Math.floor((a.x+(b.x-a.x)*t)/CG),Math.floor((a.y+(b.y-a.y)*t)/CG),Math.floor((a.z+(b.z-a.z)*t)/CG));
        if(key===was) continue; was=key; let c=segs.get(key); if(!c) segs.set(key,c=[]); if(c[c.length-1]!==k) c.push(k); } }
    // a point of a segment is within CG/4 of a sampled one, so a segment missing from the rings up to m is farther than (m-0.25)*CG
    function amNearSegs(q){
      const x=Math.floor(q.x/CG), y=Math.floor(q.y/CG), z=Math.floor(q.z/CG), S=new Set(); let bd=1e9;
      for(let m=0;m<=6;m++){
        for(let i=-m;i<=m;i++) for(let j=-m;j<=m;j++) for(let l=-m;l<=m;l++){ if(Math.max(Math.abs(i),Math.abs(j),Math.abs(l))!==m) continue;
          const c=segs.get(ckk(x+i,y+j,z+l)); if(c) for(const k of c) if(!S.has(k)){ S.add(k);
            _ab.subVectors(raw[k+1],raw[k]); const L2=Math.max(_ab.lengthSq(),1e-12);
            const tt=Math.min(Math.max(((q.x-raw[k].x)*_ab.x+(q.y-raw[k].y)*_ab.y+(q.z-raw[k].z)*_ab.z)/L2,0),1);
            bd=Math.min(bd,q.distanceTo(_pr.copy(raw[k]).addScaledVector(_ab,tt))); } }
        if(bd<(m-0.25)*CG) return [...S].sort((a,b)=>a-b); }
      return null; }   // nothing within the rings: every segment is asked
    const cors=new Map(); for(const c of corners){ const key=ckk(Math.floor(c.x/CG),Math.floor(c.y/CG),Math.floor(c.z/CG)); let l=cors.get(key); if(!l) cors.set(key,l=[]); l.push(c); }
    const nearCorner=q=>{ const x=Math.floor(q.x/CG), y=Math.floor(q.y/CG), z=Math.floor(q.z/CG);   // within 4 cm: the cell and those beside it
      for(let i=-1;i<=1;i++) for(let j=-1;j<=1;j++) for(let l=-1;l<=1;l++){ const L=cors.get(ckk(x+i,y+j,z+l)); if(L) for(const c of L) if(q.distanceTo(c)<0.04) return true; } return false; };
    function amClampToRaw(q, lim){
      let bd=1e9; const near=amNearSegs(q), nk=near?near.length:raw.length-1;
      for(let w=0;w<nk;w++){ const k=near?near[w]:w;
        _ab.subVectors(raw[k+1],raw[k]);
        const L2=Math.max(_ab.lengthSq(),1e-12);
        let tt=(q.x-raw[k].x)*_ab.x+(q.y-raw[k].y)*_ab.y+(q.z-raw[k].z)*_ab.z;
        tt=Math.min(Math.max(tt/L2,0),1);
        _pr.copy(raw[k]).addScaledVector(_ab,tt);
        const d=q.distanceTo(_pr);
        if(d<bd){bd=d;_bp.copy(_pr);}
      }
      if(bd>lim) q.sub(_bp).multiplyScalar(lim/bd).add(_bp);
    }
    for(let pass=0;pass<20;pass++){
      for(let i=1;i<S.length-1;i++){
        S[i].set((S[i-1].x+2*S[i].x+S[i+1].x)/4,(S[i-1].y+2*S[i].y+S[i+1].y)/4,(S[i-1].z+2*S[i].z+S[i+1].z)/4);
      }
      for(let i=1;i<S.length-1;i++){
        let lim=D;
        if(nearCorner(S[i])) lim=D*0.4;
        amClampToRaw(S[i],lim);
      }
    }
    // iterated snap: closest point on the mesh, movement clamped to delta; a station with no
    // surface within 5 cm keeps its smoothed place (hole bridged, never torn)
    const tgt={point:new THREE.Vector3(),distance:0,faceIndex:0};
    const snap=A=>{
      for(const q of A){
        amBVH.closestPointToPoint(q,tgt);
        const d=tgt.distance;
        if(d>0.05) continue;
        if(d<=D) q.copy(tgt.point);
        else q.lerp(tgt.point, D/d);
      }
      return A;
    };
    S=snap(S);
    for(let it=1;it<AM_FIT.iters;it++) S=snap(amResample(S, AM_FIT.fine));
    // a stable normal per station (slice 3): every triangle within 4 cm, averaged via the
    // BVH, then smoothed along the curve — never a single face's flip
    const _nrm=[];
    {
      const sph=new THREE.Sphere(), tn=new THREE.Vector3(), acc=new THREE.Vector3();
      const prev=new THREE.Vector3(0,0,1);
      for(const q of S){
        sph.center.copy(q); sph.radius=0.04; acc.set(0,0,0);
        amBVH.shapecast({
          intersectsBounds:b=>b.intersectsSphere(sph),
          intersectsTriangle:tr=>{ if(tr.intersectsSphere(sph)){tr.getNormal(tn);acc.add(tn);} return false; }
        });
        if(acc.lengthSq()<1e-9) acc.copy(prev);
        acc.normalize(); prev.copy(acc); _nrm.push(acc.clone());
      }
      for(let pass=0;pass<3;pass++)
        for(let i=1;i<_nrm.length-1;i++)
          _nrm[i].add(_nrm[i-1]).add(_nrm[i+1]).normalize();
    }
    const nf=new Array(S.length*3);
    for(let i=0;i<S.length;i++){nf[i*3]=Math.round(_nrm[i].x*1000)/1000;nf[i*3+1]=Math.round(_nrm[i].y*1000)/1000;nf[i*3+2]=Math.round(_nrm[i].z*1000)/1000;}
    let len=0; for(let i=1;i<S.length;i++) len+=S[i].distanceTo(S[i-1]);
    const st=new Array(S.length*3);
    for(let i=0;i<S.length;i++){st[i*3]=Math.round(S[i].x*10000)/10000;st[i*3+1]=Math.round(S[i].y*10000)/10000;st[i*3+2]=Math.round(S[i].z*10000)/10000;}
    return {version:AM_FIT.ver,
            params:{tol_mm:Math.round(D*1000), station_mm:Math.round(AM_FIT.station*1000),
                    iters:AM_FIT.iters, lift_mm:4},
            stations:st, normals:nf, length_m:Math.round(len*1000)/1000};
  }

  function endLine(){
    if(!curLine)return;
    if(curLine.pts.length>=6){
      // Continue-a-line (user 14/08): a stroke that begins or ends within 3 cm of an
      // endpoint of an existing line OF THE SAME LAYER is welded to it — one line, one
      // repair number — so the user can stop, orbit, zoom, and keep drawing. The match is
      // made against the endpoints the user SEES (the fit stations when they exist).
      const WELD2=0.03*0.03, _p=curLine.pts;
      const _ends=L=>{const s=(L.fit&&L.fit.stations)||L.pts;
        return [[s[0],s[1],s[2]],[s[s.length-3],s[s.length-2],s[s.length-1]]];};
      const _d2=(a,b)=>{const dx=a[0]-b[0],dy=a[1]-b[1],dz=a[2]-b[2];return dx*dx+dy*dy+dz*dz;};
      const _S=[_p[0],_p[1],_p[2]], _E=[_p[_p.length-3],_p[_p.length-2],_p[_p.length-1]];
      let _host=null,_mode=0,_bd=WELD2;
      for(const L of lines){
        if(L.t!==curLine.t) continue;
        const he=_ends(L);
        const cand=[[_d2(_S,he[1]),1],[_d2(_S,he[0]),2],[_d2(_E,he[1]),3],[_d2(_E,he[0]),4]];
        for(const c of cand) if(c[0]<_bd){_bd=c[0];_host=L;_mode=c[1];}
      }
      if(_host){
        const _rev=a=>{const o=[];for(let i=a.length-3;i>=0;i-=3)o.push(a[i],a[i+1],a[i+2]);return o;};
        let merged;
        if(_mode===1) merged=_host.pts.concat(_p);            // new starts at host's end
        else if(_mode===2) merged=_rev(_host.pts).concat(_p); // new starts at host's start
        else if(_mode===3) merged=_host.pts.concat(_rev(_p)); // new ends at host's end
        else merged=_p.concat(_host.pts);                     // new ends at host's start
        if(curLine.obj) scene.remove(curLine.obj);
        delLine(_host);
        curLine={t:curLine.t, pts:merged, len:0, w:_host.w||curLine.w, obj:null};
        const mf=amMeasureStroke(curLine.pts, curLine.w);
        if(mf){curLine.fit=mf;curLine.len=mf.length_m;} else curLine.len=lineLen(curLine.pts);
        addLine(curLine);
        undoStack.push([['L-',_host],['L+',curLine]]);
        redoStack.length=0;markUnexported(true);updateHB();amLenCntShow();   // 494: the tape's length only
        curLine=null; invalidate(); return;
      }
      // the stations become the stroke's truth; without a BVH the stroke stays raw
      const fit=amMeasureStroke(curLine.pts, curLine.w);
      if(fit){ curLine.fit=fit; curLine.len=fit.length_m;
        if(curLine.obj){scene.remove(curLine.obj);curLine.obj=null;} }
      addLine(curLine);
      undoStack.push([['L+',curLine]]);redoStack.length=0;markUnexported(true);updateHB();amLenCntShow();}
    else if(curLine.obj)scene.remove(curLine.obj);
    curLine=null;
  }

  /* ---- auto-complete (logistic head on quadratic feature expansion) ---- */
  // 513: the learning's 90 means and spreads, once a session (the features themselves are expanded when asked)
  const LSTATS={v:null};
  let SFEAT=null;                                  // 675ב: {sq, su, uof, U}, read from the package at the first learning
  // 675ב: the channels a unit; the stats' sample; the examples a learning; the negatives' seed
  // 693: the density filter after the learning — the ball's radius (m), the share of its area that must be marked (0 turns
  // the filter off), and the threshold an addition is chosen by (the layer's own, as it starts)
  const AM_LEARN_K=10, AM_LEARN_SMAX=2000000, AM_LEARN_EMAX=40000, AM_LEARN_SEED=675, AM_LEARN_DENSE_R=0.08, AM_LEARN_DENSE_P=0.4, AM_LEARN_DENSE_T=0.5;
  // 675ב: the seeded generator — the 31-bit LCG (1103515245, 12345); Python: ((s*1103515245+12345) & 0xffffffff) & 0x7fffffff
  function amLearnRnd(s){ return ((Math.imul(s,1103515245)+12345)>>>0)&0x7fffffff; }
  // the columns of unit `u` (its K channels, their squares, their products a<b) — the channels through a Float32Array
  // (q/25), every square and product rounded to float32; with `st` (amLearnStats) normalised ((x - mean) / spread, rounded
  // to float32). `out`: a Float64Array(2K + K(K-1)/2) — 65 for the ten.
  function amLearnRow(q,u,out,st,K){
    K=K||AM_LEARN_K;
    const f=(amLearnRow.f&&amLearnRow.f.length===K)?amLearnRow.f:(amLearnRow.f=new Float32Array(K)); let c=0;
    for(let k=0;k<K;k++) f[k]=q[u*K+k]/25;
    for(let k=0;k<K;k++) out[c++]=f[k];
    for(let k=0;k<K;k++) out[c++]=Math.fround(f[k]*f[k]);
    for(let a=0;a<K;a++) for(let b=a+1;b<K;b++) out[c++]=Math.fround(f[a]*f[b]);
    if(st){ const M=st.mean, S=st.std; for(let k=0;k<c;k++) out[k]=Math.fround((out[k]-M[k])/S[k]); }
    return out;
  }
  // the means and spreads of the columns over a stride sample of the U units (every ceil(U/SMAX)-th, from 0) — float64 sums
  // over the float32 values, in two passes, giving the page back every ~40 ms (`ms`; `tick(done)` false: cancelled).
  async function amLearnStats(q,U,K,tick,ms){
    K=K||AM_LEARN_K; const NE=2*K+K*(K-1)/2, lim=(ms==null)?40:ms, step=Math.max(1,Math.ceil(U/AM_LEARN_SMAX));
    const mean=new Float64Array(NE), std=new Float64Array(NE), r=new Float64Array(NE); let n=0;
    let t=performance.now();
    for(let pass=0;pass<2;pass++){
      for(let u=0;u<U;u+=step){
        amLearnRow(q,u,r,null,K);
        if(pass===0){ for(let k=0;k<NE;k++) mean[k]+=r[k]; n++; }
        else{ for(let k=0;k<NE;k++){ const d=r[k]-mean[k]; std[k]+=d*d; } }
        if(((u/step)&4095)===0&&performance.now()-t>=lim){ if(!(await tick(pass*U+u))) return null; t=performance.now(); }
      }
      if(pass===0) for(let k=0;k<NE;k++) mean[k]/=n;
    }
    for(let k=0;k<NE;k++) std[k]=Math.sqrt(std[k]/n)+1e-6;
    return {mean,std};
  }
  // at most `max` of the list, by a stride (every ceil(n/max)-th, from 0) — the same in every copy
  function amLearnPick(a,max){ if(a.length<=max) return a; const step=Math.ceil(a.length/max), out=[]; for(let i=0;i<a.length;i+=step) out.push(a[i]); return out; }
  // one learning for the active layer. o: {types, activeT, N, roi, roiCount, sq (Int8Array U*K: the units' channels), su
  // (Int32Array U: each unit's sub-face, ascending), uof (Int32Array N: a sub-face's unit, -1 none), K (10), stats (a
  // holder: {v}), progress(f,next), cancelled(), sliceMs, pos/neg (663: sub-faces — the labels instead of the layer's marks)}.
  // The examples: the layer's marks a sub-face (+1 marked, -1 erased by hand), or pos/neg; other layers' marks neutral;
  // outside the orange zone, units nothing marks, drawn as clean negatives (at least 300, three per positive). Answers
  // {few:true,npos,nneg} (too few — nothing computed), null (cancelled — nothing written), or {prob: Float32Array(N) — 0
  // where there are no channels, npos, nneg}.
  // 693 (Eli, 12/11: "ההחלטה (693) - מאשר"; measured in 692): after the learning, an ADDITION — a sub-face the learning
  // chose (above AM_LEARN_DENSE_T) that is no example — stays only when at least P of the AREA of the sub-faces whose centres
  // lie within R of its own centre is marked (chosen, or a positive example); the others get 0. One pass, by the marking as
  // the learning left it: an example is never touched and nothing is added. An addition in a neighbourhood that is hardly
  // marked is nearly always a thin margin or a wrong fragment (concrete scans 2 / 5 / 6 / 1: +0.039 / +0.016 / +0.048 /
  // +0.002, none hurt; r = 8 cm, p = 0.4 — the careful setting). Once, at the end of the learning: a later move of the
  // layer's threshold works on what is left. The rule only takes away: a dense cluster of wrong ones stays, and a repair
  // the learning missed is not filled. ex: Uint8Array(N), 1 at a positive example. geo: {cen, area, grid, cell, key} — the
  // screen's centres, areas and its grid of the centres; without it (a learning with no model beside it) nothing is
  // filtered. tick(): gives the page back now and then; false — cancelled. Answers how many were taken, or null (cancelled)
  async function amLearnDense(prob,ex,N,geo,R,P,tick){
    if(!geo||!(P>0)) return 0;
    const cen=geo.cen, area=geo.area, grid=geo.grid, C=geo.cell, key=geo.key, T=AM_LEARN_DENSE_T, R2=R*R, s=Math.ceil(R/C), drop=[];
    let t=performance.now(), n=0;
    for(let f=0;f<N;f++){ if(!(prob[f]>T)||ex[f]) continue;
      const x=cen[f*3], y=cen[f*3+1], z=cen[f*3+2], ix=Math.floor(x/C), iy=Math.floor(y/C), iz=Math.floor(z/C); let tot=0, mk=0;
      for(let a=ix-s;a<=ix+s;a++) for(let b=iy-s;b<=iy+s;b++) for(let c=iz-s;c<=iz+s;c++){ const L=grid.get(key(a,b,c)); if(!L) continue;
        for(const g of L){ if(g>=N) continue; const gx=cen[g*3], gy=cen[g*3+1], gz=cen[g*3+2];
          if(Math.floor(gx/C)!==a||Math.floor(gy/C)!==b||Math.floor(gz/C)!==c) continue;   // the grid's key may hold two cells: each sub-face once
          const dx=gx-x, dy=gy-y, dz=gz-z; if(dx*dx+dy*dy+dz*dz>R2) continue;
          tot+=area[g]; if(prob[g]>T||ex[g]) mk+=area[g]; } }
      if(mk<P*tot) drop.push(f);
      if((++n&1023)===0&&tick&&performance.now()-t>=40){ if(!(await tick())) return null; t=performance.now(); } }
    for(const f of drop) prob[f]=0;
    return drop.length; }
  async function amLearnRun(o){
    const T=o.types[o.activeT], N=o.N, K=o.K||AM_LEARN_K, NE=2*K+K*(K-1)/2, q=o.sq, su=o.su, uof=o.uof, U=su.length;
    const lab=new Int8Array(U);
    if(o.pos||o.neg){
      for(const s of o.pos||[]){ const u=uof[s]; if(u>=0) lab[u]=1; }
      for(const s of o.neg||[]){ const u=uof[s]; if(u>=0) lab[u]=-1; } }
    // the layer as it is now: marked +1, erased now -1 (1231, Eli 24/12: "שתלמד מהמחיקות שקיימות באותו הרגע על המסך") — the
    // tool's and Ada's alike; an erase marked again is no erase any more
    else{ const M=T.manual; for(let u=0;u<U;u++){ const m=M[su[u]]; if(m!==0) lab[u]=m>0?1:-1; } }
    const otherPos=new Uint8Array(U);   // other layers' positives: neutral
    for(let tj=0;tj<o.types.length;tj++){ if(tj===o.activeT) continue; const M=o.types[tj].manual;
      for(let u=0;u<U;u++) if(M[su[u]]===1) otherPos[u]=1; }
    let P=[], Q=[];
    for(let u=0;u<U;u++){ if(lab[u]>0) P.push(u); else if(lab[u]<0) Q.push(u); }
    if(o.roiCount>0){
      const out=[]; for(let u=0;u<U;u++) if(!o.roi[su[u]]&&!lab[u]&&!otherPos[u]) out.push(u);
      const cap=Math.min(out.length, Math.max(300, P.length*3)), took=new Uint8Array(out.length); let s=AM_LEARN_SEED;
      for(let i=0;i<cap;i++){ s=amLearnRnd(s); const j=s%out.length; if(took[j]) continue; took[j]=1; Q.push(out[j]); }
      Q.sort((a,b)=>a-b);
    }
    const npos=P.length, nneg=Q.length;
    if(npos<15||nneg<15) return {few:true,npos,nneg};
    P=amLearnPick(P,AM_LEARN_EMAX/2); Q=amLearnPick(Q,AM_LEARN_EMAX/2);
    const Xi=P.concat(Q), yi=P.map(()=>1).concat(Q.map(()=>0)), np_=P.length, nn_=Q.length;
    // the work's units, for the fraction: the sample's two passes (once a session), the steps over the examples, the
    // prediction over the units — each row about one unit
    const S0=Math.ceil(U/Math.max(1,Math.ceil(U/AM_LEARN_SMAX)));
    const st0=o.stats.v, uStats=st0?0:2*S0, uTrain=500*Xi.length*2, uPred=2*U, UU=Math.max(1,uStats+uTrain+uPred);
    const say=(u,un)=>{ if(o.progress) o.progress(u/UU, un/UU); };
    const go=async(u,un)=>{ say(u,un); await new Promise(r=>setTimeout(r,0)); return !o.cancelled(); };
    let st=st0; const lim=(o.sliceMs==null)?40:o.sliceMs;
    if(!st){ st=await amLearnStats(q,U,K,d=>go(d*S0/Math.max(1,U),Math.min(uStats,d*S0/Math.max(1,U)+S0/8)),lim);
      if(!st) return null; o.stats.v=st; }
    const X=new Float32Array(Xi.length*NE), r=new Float64Array(NE);
    for(let n=0;n<Xi.length;n++){ amLearnRow(q,Xi[n],r,st,K); for(let k=0;k<NE;k++) X[n*NE+k]=r[k]; }
    const w=new Float64Array(NE); let bw=0;
    const wpos=yi.length/(2*np_), wneg=yi.length/(2*nn_), lr=0.3, lam=0.02;
    let t=performance.now();
    for(let it=0;it<500;it++){
      const gw=new Float64Array(NE); let gb=0;
      for(let n=0;n<Xi.length;n++){const o2=n*NE; let z=bw;
        for(let k=0;k<NE;k++) z+=w[k]*X[o2+k];
        const p=1/(1+Math.exp(-z)); const e=(p-yi[n])*(yi[n]?wpos:wneg);
        for(let k=0;k<NE;k++) gw[k]+=e*X[o2+k]; gb+=e;}
      const m=Xi.length; for(let k=0;k<NE;k++) w[k]-=lr*(gw[k]/m+lam*w[k]); bw-=lr*gb/m;
      if((it%10)===9&&performance.now()-t>=lim){ const u=uStats+(it+1)*Xi.length*2; if(!(await go(u,u+Xi.length*20))) return null; t=performance.now(); }
    }
    const prob=new Float32Array(N); t=performance.now();
    for(let u=0;u<U;u++){ amLearnRow(q,u,r,st,K); let z=bw; for(let k=0;k<NE;k++) z+=w[k]*r[k];
      prob[su[u]]=Math.round(65535/(1+Math.exp(-z)))/65535;   // 677: the sheet's u16 — the screen holds what it saves
      if((u&4095)===0&&performance.now()-t>=lim){ const v=uStats+uTrain+2*u; if(!(await go(v,v+U/4))) return null; t=performance.now(); }
    }
    // 693: the additions in a neighbourhood hardly marked go — once, here. o.geo: the model beside the channels; o.dense: P
    // (the gate's control; none — AM_LEARN_DENSE_P)
    const ex=new Uint8Array(N);
    if(o.pos||o.neg){ for(const s of o.pos||[]) if(s>=0&&s<N) ex[s]=1; } else { const M=T.manual; for(let f=0;f<N;f++) if(M[f]===1) ex[f]=1; }
    const dropped=await amLearnDense(prob,ex,N,o.geo,AM_LEARN_DENSE_R,(o.dense==null)?AM_LEARN_DENSE_P:o.dense,()=>go(UU,UU));
    if(dropped===null) return null;
    say(UU,UU);
    return {prob,npos,nneg,dropped};
  }
  // 1231 (Eli, 24/12: "שתלמד מהמחיקות שקיימות באותו הרגע על המסך, אבל שכן תוכל לסמן על מחיקה שלי"): after a learning, an erased
  // sub-face (-1) the learning marks — in the orange zone, above its threshold (eff), on the field after the density filter — is
  // erased no more: its -1 goes to 0 through rec (the history: Ctrl+Z gives the -1 back), and the field decides it from then on,
  // as any learned sub-face (a threshold raised after it: not marked, not erased). One the learning does not mark stays erased —
  // the next learning learns from it. A sub-face a display crop hides (hm, 721) is not touched. The editor's, the iPad's and the
  // acceptance of Ada's learning — one function. -> the sub-faces cleared
  function amLearnUnerase(T,ti,N,roi,eff,hm,rec){
    const M=T.manual, P=T.prob, out=[]; if(!P) return out;
    for(let f=0;f<N;f++) if(M[f]===-1&&roi[f]&&!(hm&&hm[f])&&P[f]>eff(ti,f)){ if(rec) rec(ti,f); M[f]=0; out.push(f); }
    return out; }
  // 675ב: the channels as a learning reads them, from the work's sfeat (the compute set's faces ascending, and their
  // sub-faces' rows in order): {sq, su, uof} — or null when they do not fit this layout (another number of sub-faces)
  function amSfeatOf(q,faces,OFF,N){
    let U=0; for(let i=0;i<faces.length;i++){ const f=faces[i]; U+=OFF[f+1]-OFF[f]; }
    if(U*AM_LEARN_K!==q.length) return null;
    const su=new Int32Array(U), uof=new Int32Array(N).fill(-1); let u=0;
    for(let i=0;i<faces.length;i++){ const f=faces[i]; for(let s=OFF[f];s<OFF[f+1];s++){ su[u]=s; uof[s]=u; u++; } }
    return {sq:q, su:su, uof:uof};
  }
  // 678: the work's channels as the server sends them and the work package carries them — 'AMSF', then version, K, faces,
  // units, nsub (little-endian uint32), the faces (uint32), the rows (int8) — read for this layout (amSfeatOf); null when
  // they do not fit it
  function amSfeatParse(buf,OFF,N){
    if(!buf||buf.byteLength<24) return null;
    const b=new Uint8Array(buf), dv=new DataView(buf);
    if(b[0]!==65||b[1]!==77||b[2]!==83||b[3]!==70) return null;
    const K=dv.getUint32(8,true), F=dv.getUint32(12,true), M=dv.getUint32(16,true), nsub=dv.getUint32(20,true);
    if(K!==AM_LEARN_K||nsub!==N||buf.byteLength!==24+4*F+M*K) return null;
    const faces=new Uint32Array(buf.slice(24,24+4*F)), q=new Int8Array(buf,24+4*F,M*K);
    const r=amSfeatOf(q,faces,OFF,N); if(r) r.U=M; return r;
  }
  // 513 (Eli, 14/10: "תתחילו בשניהם"; the iPad too): the planimeter on the waiting screen after 1.5 s, driven by the
  // work done, and "ביטול" on it — nothing is written until the end, so a cancelled learning leaves the screen as it was
  let LEARN_OP=null;
  async function autoComplete(){
    if(LEARN_OP)return;
    // 675ב: the channels the package carries (a package from before 675ב has none: the learning says so)
    if(!SFEAT){ SFEAT=sfb?amSfeatParse(sfb.slice().buffer,OFF,N):null; if(SFEAT) LSTATS.v=null; }
    if(!SFEAT||!SFEAT.U){ amTell(sfb?'מאפייני הלמידה שבחבילה אינם תואמים את המודל.':'לחבילה הזאת אין מאפייני למידה — אפשר לייצא אותה מחדש מהתוכנה במחשב.'); return; }
    const T=types[activeT], op={}; LEARN_OP=op;
    const veil=$('amLoad'), cb=$('amLoadCancel'); let shown=false;
    const tv=setTimeout(()=>{ if(veil.style.display!=='none')return; shown=true;
      $('amLoadMsg').textContent='לומד את הסימונים…';
      if(cb){ cb.hidden=false; cb.disabled=false; cb.textContent='ביטול';
        cb.onclick=async()=>{ if(!(await amAsk('לבטל את הלמידה?\nהסימונים יישארו כפי שהיו.',
            [{t:'לבטל את הלמידה',v:true,primary:true},{t:'להמשיך',v:false}],false)))return;
          if(LEARN_OP===op){ LEARN_OP=null; cb.disabled=true; cb.textContent='מבטל…'; } }; }
      veil.style.display='flex'; if(window.__pmStart)window.__pmStart('לומד את הסימונים',{progress:true}); },1500);
    amCutPark(amCutCancel(true));   // 555: the learning recolours all after it, and the cut starts again then · 741: what waited, waits for it
    let r=null,ok=false;
    try{
      r=await amLearnRun({types:types,activeT:activeT,N:N,roi:roi,roiCount:roiCount,sq:SFEAT.sq,su:SFEAT.su,uof:SFEAT.uof,K:AM_LEARN_K,stats:LSTATS,
        geo:{cen:cen,area:area,grid:grid,cell:CELL,key:ckey},   // 693: the model beside the channels — for the density filter
        progress:(f,nx)=>{ if(shown&&window.__pmProgress)window.__pmProgress(f,nx); },
        cancelled:()=>LEARN_OP!==op});
      ok=true;
    }finally{
      clearTimeout(tv); if(LEARN_OP===op)LEARN_OP=null; if(cb)cb.hidden=true; amCutResume();   // 741
      if(shown){ const hide=()=>{veil.style.display='none';};
        if(ok&&r&&!r.few&&window.__pmFinish)window.__pmFinish(hide); else{ if(window.__pmStop)window.__pmStop(); hide(); } }
    }
    if(!r)return;                                   // cancelled: the screen as it was
    if(r.few){ const npos=r.npos, nneg=r.nneg; amTell('צריך עוד דוגמאות לסוג "'+(T.name||'ללא שם')+'": לפחות ~15 פאות מסומנות (＋) ו-15 לא (−).\nכרגע: '+npos+' כן, '+nneg+' לא.'); return; }
    if(!T.prob||T.prob===prob&&activeT!==0)T.prob=new Float32Array(N);
    T.prob.set(r.prob);
    T.hasProb=true;
    { beginH(); const F=amLearnUnerase(T,activeT,N,roi,effThr,null,recH);   // 1231: an erase the learning marks — one step, Ctrl+Z gives it back
      for(const f of F) amSUpd(activeT,f); commitH(); }
    recolorAll();
    const ab=$('auto');const old=ab.textContent;ab.textContent='✓ הושלם ('+r.npos+'+/'+r.nneg+'−)';
    setTimeout(()=>{ab.textContent=old;},2500);
  }
  // קרומי נפח (החלטות 114+120): גאומטריה מפורשת החיה בגיליון בלבד.
  // הצפיין אינו יוצר אותם ואינו מציג אותם עדיין — הוא מחזיר אותם כמות שהם,
  // כדי שמסלול האייפד לא ירוקן גיליון שיש בו קרומים.
  let MEMBRANES=[];
  // Carried, not used: the iPad does not draw volumes, but the sheet passes
  // through here and a field this file does not carry comes back empty.
  // volLayers holds each volume layer's name, colour and closure method
  // (decision 142); dropping it would leave records pointing at nothing.
  let VOL_LAYERS=[], VOL_MARK=null;      // 644: VOL_MARK - a volume marking the sheet brought, carried on
  let AM_XP=null;                        // 1069 (7א): the export point the sheet came from (its _xp) — carried back to the computer
  /* ---- sheet export: field-for-field the desktop getSheet(withDerived=true) --- */
  // 677: a layer's probabilities as the sheet carries them — uint16 a sub-face (round(p * 65535)), base64; kept with the
  // array it was made from, so the autosave encodes a layer once a learning
  function amProbS(p){
    if(amProbS.m&&amProbS.m.get(p)) return amProbS.m.get(p);
    const u=new Uint16Array(p.length); for(let i=0;i<p.length;i++) u[i]=Math.round(p[i]*65535);
    const b=new Uint8Array(u.buffer); let s=''; for(let i=0;i<b.length;i+=32768) s+=String.fromCharCode.apply(null,b.subarray(i,i+32768));
    const out=btoa(s); if(!amProbS.m) amProbS.m=new WeakMap(); amProbS.m.set(p,out); return out; }
  // 677: a sheet layer's probS into the layer's array (Float32Array N), or false when it does not fit (another N)
  function amProbSIn(str,out){ const u=new Uint16Array(dec(str)); if(u.length!==out.length) return false;
    for(let i=0;i<u.length;i++) out[i]=u[i]/65535; if(amProbS.m) amProbS.m.delete(out); return true; }
  // 706א (Eli, 14/11; Har Sinay: 13.771 in the report of one session, 13.76 at the next open): a probability from a sheet
  // of before 677 — a number a face, three decimals — onto the sheet's 16-bit grid, ON THE SIDE ITS FLOAT32 STOOD. Until 677
  // the layer held the number itself as a Float32: 0.86 was 0.8600000143, above a threshold of 0.86, and the faces at the
  // threshold were marked in every session. 677 kept loading it so, and packed it at the first save by plain rounding
  // (56360 → 0.8599985, below): from the next open the faces at the threshold changed side — out there, in at a threshold
  // of 0.5. Up when the Float32 is above the number, down otherwise (a number the grid holds exactly stays): every
  // comparison with a threshold is what it always was, and the layer holds from the first moment what its sheet will carry
  function amProbOld(p){ p=+p; if(!(p>0)) return 0; if(p>=1) return 1;
    const x=p*65535, r=Math.round(x); if(Math.abs(x-r)<1e-6) return r/65535;
    return (Math.fround(p)>p?Math.ceil(x):Math.floor(x))/65535; }
  function typeState(T,lean){   // lean: getSheet's
    const m=[], ov=[];
    if(!lean||T.faceThr) for(let f=0;f<N;f++){
      if(!lean&&T.manual[f]!==0) m.push([f,T.manual[f]]);
      if(T.faceThr && !isNaN(T.faceThr[f])) ov.push([f,Math.round(T.faceThr[f]*1000)/1000]);
    }
    return {id:T.id, name:T.name, color:T.hex, thr:T.thr, op:T.op, hid:!!T.hid, repHid:!!T.repHid,
            am:(T.am||AM_BRUSH),   // 256: the layer's measurement mode travels with it
            design:Math.round(((typeof T.design==='number')?T.design:0.6)*100)/100, manual:m, faceThr:ov,
            ops:amOpsOut(T),     // 324: the strokes' balls and the grows, in their order
            ...(smLevelOf(T)?{sm:smLevelOf(T)}:{}),   // 433: the layer's smoothing level
            hasProb:T.hasProb,
            // 677 (675ב learns a sub-face): the probabilities a sub-face, uint16 in base64 — encoded once a learning
            probS:T.hasProb&&T.prob?amProbS(T.prob):null};
  }
  // lean (1168): for the comparison with what the computer holds (amSrvDiff) — without the lists it does not read: each layer's
  // marked sub-faces (it compares the marks themselves) and the widened zone (derived). Never a sheet to save, send or show
  function getSheet(withDerived,lean){
    smSyncNow();   // 433: the regions are the brush's marking as it is now
    const t0=typeState(types[0],lean);
    const H=amSheetHost();   // 349: what the product gives the sheet — its layout counts, its volume layers, its identity
    // The zone that travels back to the training stage is DERIVED: what the user painted,
    // widened by every face carrying an area mark. A repair marked outside the zone must not
    // depend on the user remembering to paint it — and because the widening is derived and
    // not stored as paint, erasing that mark takes the implied orange back with it instead of
    // leaving an orphan. Area marks only: tapes and counters live in world coordinates and
    // consume neither features nor sub-face resolution (decision 84).
    const rp=[];for(let fo=0;fo<FO;fo++)if(roi[OFF[fo]])rp.push(fo);   // painted, per original face
    const mkf=new Uint8Array(FO);
    if(!lean) for(const T of types){const M=T.manual; for(let s=0;s<N;s++) if(M[s]===1) mkf[FACEOF[s]]=1;}
    const rf=[];if(!lean) for(let fo=0;fo<FO;fo++)if(roi[OFF[fo]]||mkf[fo])rf.push(fo);
    // v4 only when the sheet actually carries a ruler. A work with no ruler still
    // writes v3 and still opens in every reader that came before it — the version is
    // a statement about the CONTENT, not about the build that wrote it.
    const o={_sheet:1, sheetVersion:((rulPts.length||polys.length)?4:3), Fo:FO, Nsub:N, subdiv:SUBK, cnt:H.cnt,
             // the child order the flat indices were written against; a reader that does not
             // know this scheme refuses the file instead of guessing (decision 85)
             subScheme:AM_SUB_SCHEME,
             // one wheel for the whole work; additive field, so every older sheet still
             // opens and simply falls back to the default (contract, decisions 18/19)
             designLevel:Math.round((((types[0]||{}).design??0.6))*100)/100,
             designDef:0,   // 719: written when a layer is made with no design (amDesignIn reads a sheet without it)
             globalThreshold:types[0].thr, faceThr:t0.faceThr, manual:t0.manual, roiFaces:rf,
             roiPainted:rp,
             hasProb:t0.hasProb, prob:t0.prob,
             types:types.map((T,i)=>(lean&&!i)?t0:typeState(T,lean)),
             lenTypes:lenTypes.map(T=>({id:T.id,name:T.name,color:T.hex,hid:!!T.hid,repHid:!!T.repHid,
               design:Math.round((T.design||0)*100)/100,
               op:(typeof T.op==='number')?T.op:1})),
             cntTypes:cntTypes.map(T=>({id:T.id,name:T.name,color:T.hex,hid:!!T.hid,repHid:!!T.repHid,
               size:Math.round((T.size||cntDefSize())*1000)/1000,
               design:Math.round(((typeof T.design==='number')?T.design:0.6)*100)/100,
               op:(typeof T.op==='number')?T.op:1})),
             counters:cntTypes.map(T=>({t:T.id,
               pts:[].concat(...xmarks.filter(m=>m.t===T.id).map(m=>m.p.map(v=>Math.round(v*1000)/1000)))})),
             // the ruler (251). Points and SEGMENTS travel, never the runs: the runs are
             // derived from them, and a stored run would be a second copy of the truth that
             // could disagree with it. `len` rides along per run for a reader that only
             // wants the number, but loadSheet recomputes it and never trusts it.
             // 253: polygons travel as their POINTS. `area` rides along as a reading,
             // and loadSheet recomputes it — the points are the truth, the same rule
             // the length pen has followed since 58.
             polygons:polys.map(P=>({id:P.id,at:P.at,
               area:Math.round(P.area*10000)/10000,
               pts:P.pts.map(q=>[Math.round(q[0]*1000)/1000,
                                 Math.round(q[1]*1000)/1000,
                                 Math.round(q[2]*1000)/1000])})),
             rulTypes:rulTypes.map(T=>({id:T.id,name:T.name,color:T.hex,hid:!!T.hid,repHid:!!T.repHid,
               op:(typeof T.op==='number')?T.op:1,
               // 25/09: the dash and the width travel, so the report opens as measured
               design:Math.round(((typeof T.design==='number')?T.design:0)*100)/100,
               w:amRulWOf(T)})),
             rulerPts:rulPts.map(q=>({id:q.id,t:q.t,
               p:[Math.round(q.x*1000)/1000,Math.round(q.y*1000)/1000,Math.round(q.z*1000)/1000]})),
             rulerSegs:rulSegs.map(g=>({t:g.t,a:g.a,b:g.b})),
             rulerRuns:[].concat(...rulTypes.map(T=>rulRuns(T.id).map(g=>({
               t:T.id,n:g.n,len:Math.round(g.len*1000)/1000,
               c:[Math.round(g.c.x*1000)/1000,Math.round(g.c.y*1000)/1000,
                  Math.round(g.c.z*1000)/1000]})))),
             lengths:lines.map(L=>({t:L.t, fit:L.fit||undefined, len:Math.round(L.len*1000)/1000,
               w:Math.round((L.w||0.008)*1000)/1000,
               pts:L.pts.map(v=>Math.round(v*1000)/1000)})),
             membranes:MEMBRANES, volLayers:H.volLayers,
             // 644 (Eli, 06/11: "לשמור"): the volume marking not measured yet — the editor's, or the one an iPad carries on
             ...(H.volMark?{volMark:H.volMark}:{}),
             // 251: a ruler demands reader 3. Not a formality — the iPad writes sheets
             // too, and at reader 2 it would open a work with a ruler, ignore the three
             // fields it does not know, and DROP THE RULER the moment it saved. Refusing
             // out loud is the same choice membranes made when they took reader 2.
             // 329: a sheet with smoothed regions needs a reader that knows them — an older
             // one would drop them without a word and write the sheet back without them
             // 332: a sheet with tags needs a reader that knows them — an older one would
             // drop them without a word
             // 644: a sheet with a volume marking needs reader 10 — an older one would drop the marking without a word
             // 640: a tag's photos are a list (`imgs`) — a reader of before it reads `img` and would drop them without a word
             minReader:Math.max(tags.some(g=>g.imgs&&g.imgs.length)?13:1, H.volMark?10:1, types.some(T=>T.hasProb&&T.prob)?11:1, types.some(T=>(T.ops||[]).some(o=>o.t==='minus'))?12:1, (SMR.length?8:SMR.some(r=>r.level>SM_SOFT)?7:((SMR.some(r=>r.pc)||[...smTs.values()].some(t=>t.ops.length))?6:(tags.length?5:(SMR.length?4:((rulPts.length||polys.length)?3:(MEMBRANES.length?2:1))))))),   // 335: a smooth line needs reader 6 · 382: a level above 10, reader 7
             viewCrops:(typeof amCropsOut==='function')?amCropsOut():[],   // 721: the display crops, in the model's coordinates — one list for the three screens
             tagTypes:tagTypes.map(T=>({id:T.id,name:T.name,color:T.hex,hid:!!T.hid,repHid:!!T.repHid})),
             tags:tags.map(g=>({id:g.id,t:g.t,p:g.p.slice(),nrm:g.nrm?g.nrm.slice():null,
                                title:g.title,text:g.text,imgs:(g.imgs||[]).slice()})),
             ...((typeof TAG_PENDING!=='undefined'&&TAG_PENDING.size)?{tagImgs:Object.fromEntries(TAG_PENDING)}:{}),   // the editor: photos waiting for the server; the iPad adds its own at export
             smooths:SMR.map(r=>Object.assign({id:r.id,at:r.at,level:r.level,faces:r.faces.slice(),
               area:Math.round(r.area*10000)/10000},
               // 335: a sub-face on the line, by its cut part — the report builds the copy from these
               r.pc?{pieces:[...r.pc].map(([f,b])=>[f].concat(b))}:{})),
             // 433: no smoothed marking apart from the brush's — the brush's marking and the layer's level (sm) are all
             saved:new Date().toISOString(),
             jobId:H.jobId, exportedBy:H.exportedBy,   // the iPad's identity fields, now on every sheet
             ...(H.xp?{_xp:H.xp}:{})};   // 1069 (7א): the export point an iPad's sheet came from — the computer compares against it
    // 721: a stroke cut by a display crop (op.k) needs reader 14 — an older one would give it back what was cut
    if(types.some(T=>(T.ops||[]).some(q=>q.t==='balls'&&q.k))) o.minReader=Math.max(o.minReader,14);
    if(types.some(T=>amAddIn(T.ops))) o.minReader=Math.max(o.minReader,15);   // 1312: a polygon laid on the model
    if(withDerived){
      // 324: every layer with the parts of the sub-faces on its line — the report counts them
      // as the screen does, and draws them as the screen does
      const per=types.map((T,ti)=>smBrushLeft(T,amMarkDerived(T,ti)));   // 433: a smoothed layer reaches the report as its regions (smooths) and its specks
      const un=new Map();
      per.forEach(d=>{ const fr=new Map(d.frac); for(const f of d.faces){ const v=fr.has(f)?fr.get(f):1; if(!(un.get(f)>=v)) un.set(f,v); } });
      const rep=[...un.keys()].sort((x,y)=>x-y); let unM=0; for(const [f,v] of un) unM+=v*area[f];
      let ar=0; for(const d of per) ar+=d.a;
      o.repairFaces=rep; o.areaM2=ar; o.unionM2=unM;
      o.typeAreas=types.map((T,ti)=>{if(T.park) return null; const a=per[ti].a, fs=per[ti].faces;
        // 7 (24/09): the layer's opacity rides to the report screen with its design
        return {id:T.id,name:T.name,color:T.hex,areaM2:Math.round(a*1000)/1000,
                op:(typeof T.op==='number')?Math.round(T.op*100)/100:0.75,
                design:Math.round(((typeof T.design==='number')?T.design:0.6)*100)/100,faces:fs,
                frac:per[ti].frac, pieces:per[ti].pieces};}).filter(Boolean);   // 357: not a parked layer
      o.lenTotals=lenTypes.map(T=>{let s=0;for(const L of lines)if(L.t===T.id)s+=L.len;
        return {id:T.id,name:T.name,color:T.hex,lenM:Math.round(s*1000)/1000};});
      o.cntTotals=cntTypes.map(T=>{let n=0;for(const m of xmarks)if(m.t===T.id)n++;
        return {id:T.id,name:T.name,color:T.hex,n:n};});
    }
    amLabOut(o);                         // 355
    amProvOut(o);                        // 571: Ada's records, and reader 9 only when she made an act
    if(withDerived&&typeof amAdaOpenCount==='function'){ const n=amAdaOpenCount(); if(n) o.adaOpen=n; }   // 571: the report is refused while a proposal waits
    if(typeof amAdaSheetPlain==='function') amAdaSheetPlain(o);   // 625: Ada off here — the sheet as before her
    return o;
  }
  // 644: the iPad has no volume brush — a volume marking the sheet brought is carried on as it came, never dropped
  function amSheetHost(){ return {cnt:CNT?b64u8(CNT):null, volLayers:VOL_LAYERS, volMark:VOL_MARK, jobId:AM.jobId, exportedBy:'A-morphometry iPad', xp:AM_XP}; }   // 349: the product's own fields for the shared getSheet
  $('mExport').onclick=async()=>{
    await new Promise(res=>amCutFresh(res));   // 555: the sheet with the line waits for the cut · 706ב: the whole cut — the sheet goes to a report
    const sheet=getSheet(true);
    // 332: the photos go out INSIDE the sheet — the computer has no other way to receive them
    const imgs={};
    for(const g of tags) for(const q of await tagSrc(g)) if(!imgs[q.n]) imgs[q.n]=q.src;   // 640: every photo of every tag
    if(Object.keys(imgs).length) sheet.tagImgs=imgs;
    const fname=(AM.name||'work')+'_gilayon.json';
    const data=JSON.stringify(sheet);
    const file=new File([data],fname,{type:'application/json'});
    if(navigator.canShare&&navigator.canShare({files:[file]})){
      try{await navigator.share({files:[file]});markUnexported(false);return;}
      catch(e){if(e&&e.name==='AbortError')return;}
    }
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([data],{type:'application/json'}));
    a.download=fname;a.click();
    markUnexported(false);
  };

  /* ---- toolbar ---- */
  // 421 (Eli, 03/10): "ניווט" changes the hand only — the side bar goes on showing what was open
  function setMode(m){
    // the wall's shaping ends when another tool is taken — also after a turn of the model (421)
    if((mode==='wallshape'||(mode==='nav'&&amKeepMode==='wallshape'))&&m!=='wallshape'&&m!=='nav'&&typeof wallTeardown==='function') wallTeardown();
    if(mode!=='nav'&&m==='nav') amKeepMode=mode; else if(m!=='nav') amKeepMode=m;
    // 721: a move to another tool — the display crop's handles go. Not a one-stroke flip of the same tool, where the
    // screen has one (amCropSameTool — the measurement screen's Shift, 701)
    if(m!==mode&&typeof amCropSel!=='undefined'&&amCropSel>=0&&!(typeof amCropSameTool==='function'&&amCropSameTool())) amCropPick(-1);
    mode=m;
    document.getElementById('mNav').classList.toggle('on',m==='nav');
    document.getElementById('mAdd').classList.toggle('on',m==='add');
    document.getElementById('mRem').classList.toggle('on',m==='rem');
    // 256: an UNCLOSED ring survives leaving the tool. I had it discarded here, reasoning
    // that a half-drawn ring should not outlive the mode — and that reasoning ignored how
    // the ring is drawn: Eli, 18/09, "if I did not finish closing a polygon and I pressed
    // navigate, all the points I marked reset; it matters that I can turn the model in
    // order to choose the points well." Turning the model is PART of placing them. Escape
    // is the way out, and it is the only one.
    {const b=document.getElementById('mRegion'); if(b) b.classList.toggle('on',m==='region');}   // the editor's rectangle tool
    document.getElementById('mGrow').classList.toggle('on',m==='grow');
    amSideWhat();
    // leaving the tool takes its drawing with it: outside this mode the model is never
    // read through a net of outlines (the reality meeting, 29/08)
    invalidate();
    el.style.cursor=m==='nav'?'grab':'crosshair';}
  $('mNav').onclick=()=>setMode('nav');
  $('mAdd').onclick=()=>setMode('add');
  $('mRem').onclick=()=>setMode('rem');

  $('mGrow').onclick=()=>setMode('grow');
  function amSetAreaTool(k){
    areaTool=(k===AM_POLY)?k:AM_BRUSH;   // 433: the smoothed tool is the brush, at the layer's level
    const T=types[activeT]; if(T&&T.am!==areaTool){T.am=areaTool; markUnexported(true);}
    if(mode!=='add'&&mode!=='rem') setMode('add'); else amSideWhat();
    applyBrush(); invalidate();
  }
  $('aBrush').onclick=()=>amSetAreaTool(AM_BRUSH);
  $('aPoly').onclick=()=>{ amSetAreaTool(AM_POLY); amPolyMenu(!$('aPolyMenu')); };   // 1312
  // The keys stay — a keyboard may be attached, and the same page opens on a computer —
  // but the NOTE about them is gone (user decision 13/08): an iPad normally has no
  // keyboard, so a strip telling the user about Ctrl+Z described something that is not
  // there. On this shell the buttons are the whole story. Gestures for undo/redo were
  // proposed and dropped in the same breath — two fingers are already the pinch.
  // 527 (13/10: no way out of an open polygon on the iPad): ↶ takes back an open shape's last point first, as Ctrl+Z does
  // (256) — the polygon's last point gone, the polygon is gone; then the history
  $('undo').onclick=()=>{ amUndoKey(false); };   // 812 (799 (1)): ↶ is Ctrl+Z — a point of an open shape first
  $('redo').onclick=()=>{ amRedoKey(); };        // ↷ — the point Ctrl+Z took, else a step
  addEventListener('keydown',ev=>{               // 812: Backspace takes back a point of an open shape
    if((ev.key||'')!=='Backspace'||ev.ctrlKey||ev.altKey||ev.metaKey) return;
    const t=ev.target, n=(t&&t.tagName||'').toUpperCase();
    if(n==='INPUT'||n==='TEXTAREA'||n==='SELECT'||(t&&t.isContentEditable)) return;
    if(amBackspaceKey()) ev.preventDefault(); });
  addEventListener('keydown',ev=>{
    if(!(ev.ctrlKey||ev.metaKey)) return;
    const t=ev.target, n=(t&&t.tagName||'').toUpperCase();
    if(n==='INPUT'||n==='TEXTAREA'||n==='SELECT'||(t&&t.isContentEditable)) return;
    // ev.code names the PHYSICAL key. ev.key carries the layout's character, so with a
    // Hebrew keyboard attached to the iPad Ctrl+Z arrives as 'ז' and matched nothing —
    // the same root as the desktop screens (finding 1, 13/08).
    const k=(ev.key||'').toLowerCase();
    const z=(ev.code==='KeyZ')||k==='z', y=(ev.code==='KeyY')||k==='y';
    // 256: while a shape is open, Ctrl+Z takes back the last POINT and nothing else
    // 726: and a HELD Ctrl+Z that began inside an open shape stops with the shape (amUndoKey)
    if(z&&!ev.shiftKey){ev.preventDefault();amUndoKey(!!ev.repeat);}
    else if(y||(z&&ev.shiftKey)){ev.preventDefault();amRedoKey();}
  });
  $('auto').onclick=autoComplete;
  /* WHAT THE SLIDER MEANS NOW, in words (301). It has changed meaning with the layer
     since 256 and never said which. */
  const AM_BRUSH_WHAT={area:'קוטר המברשת', len:'רוחב הקו', cnt:'קוטר הסמן',
                       rul:'רוחב הקו', vol:'קוטר המברשת'};
  const AM_TOOL_NAME={area:'סימון שטח', len:'סרט מדידה', cnt:'מונה', rul:'סרגל', vol:'נפח אזור', tag:'תגית'};
  // The tolerance belongs to growing alone (Eli, 24/09) — hidden, not dimmed, in every
  // other mode; while growing the side bar's title says so.
  function amSideWhat(){
    const sm=(mode==='nav')?amKeepMode:mode;        // 421: what the bar is about, under navigation too
    const growing=(sm==='grow'&&activeKind==='area');
    const walling=(sm==='wallshape'&&!!wallEdit);
    const poly=(activeKind==='area'&&areaTool===AM_POLY&&!growing&&!walling);
    const smooth=(activeKind==='area'&&areaTool===AM_BRUSH&&!growing&&!walling);   // 329 · 433: the brush carries the level wheel
    const w=document.getElementById('brushWhat'); if(w) w.textContent=AM_BRUSH_WHAT[activeKind]||'קוטר המברשת';
    const t=document.getElementById('sideTool');
    if(t) t.textContent=activeKind==='none'?'אין שכבה פתוחה':walling?'עיצוב הקיר':growing?'נביטה':poly?((typeof amPolyKind!=='undefined'&&amPolyKind==='model')?'פוליגון צמוד מודל':'שטח פוליגון'):(AM_TOOL_NAME[activeKind]||'סימון');
    const smw=document.getElementById('smWrap'); if(smw) smw.style.display=(smooth||(activeKind==='vol'&&!walling))?'':'none';   // 430
    const ws=document.getElementById('wallSide'); if(ws) ws.style.display=walling?'':'none';
    // 421: under navigation the wall's shaping is taken up again by "סימון"
    for(const id of ['mAdd','mRem']){const b=document.getElementById(id); if(b) b.style.display=(walling&&!(id==='mAdd'&&mode==='nav'))?'none':'';}
    const g=document.getElementById('growWrap'); if(g) g.style.display=growing?'':'none';
    // 10: the tool pair belongs to an area layer; a polygon has no brush size
    const aw=document.getElementById('areaToolWrap'); if(aw) aw.style.display=(activeKind==='area'&&!walling)?'':'none';
    const bw=document.getElementById('brushWrap'); if(bw) bw.style.display=(poly||activeKind==='tag')?'none':'';
    // 6: the shape belongs to the brushes that paint FACES — an area layer's brush and the
    // volume brush; a tape, a counter and a ruler do not paint faces
    const sw=document.getElementById('shapeWrap');
    if(sw) sw.style.display=(!walling&&((activeKind==='area'&&!poly&&!growing)||activeKind==='vol'))?'':'none';
    const ab=document.getElementById('aBrush'), apl=document.getElementById('aPoly'), asm=document.getElementById('aSmooth');
    if(ab) ab.classList.toggle('on',areaTool===AM_BRUSH); if(apl) apl.classList.toggle('on',areaTool===AM_POLY);
    if(asm) asm.classList.toggle('on',areaTool===AM_SMOOTH);
  }
  // 1311 (Eli, 29/12: "שתהיה הקוטר ולא הרדיוס, זה יותר אינטואיטיבי למשתמש כי זה מה שהוא רואה … מה שהי עד רדיוס 100 שיהיה עד
  // קוטר 200"): the area and volume brush's slider is its DIAMETER, 1–200 cm; the counter's and the ruler's stay as they were. A
  // tape's width has no steps, so an arrow's exact width is held. Set before the slider's value — a value over the max is cut
  function amBrushRange(){ const br=document.getElementById('brush'); if(!br) return;
    br.max=(activeKind==='len'||activeKind==='cnt'||activeKind==='rul')?'100':'200'; br.step=(activeKind==='len')?'any':'1'; }
  // 1311 ("כל קצה של הסקלה יהיה כפתור בצורת חץ שמוריד או מעלה בס"מ לכל לחיצה"): one press — one unit of what the slider says:
  // a centimetre of a diameter, a pixel of a ruler, a centimetre of a tape (a millimetre under 1 cm)
  function amBrushStep(d){ const br=document.getElementById('brush'); if(!br) return; amBrushRange(); const mn=+br.min, mx=+br.max;
    if(activeKind==='len'){ let w=amS(lineW); const s=(w<0.01-1e-6||(d<0&&w<0.01+1e-6))?0.001:0.01;
      w=Math.max(0.002,Math.min(0.5,(Math.round(w/s)+d)*s)); br.value=String(mn+Math.log(w/0.002)/Math.log(250)*(mx-mn)); }
    else if(activeKind==='rul'){ const T=rulTypes[activeR]; if(!T) return; br.value=amRulWToSlider(Math.max(1,Math.min(AM_RUL_WMAX,amRulWOf(T)+d)),mn,mx); }
    else br.value=String(Math.round(+br.value)+d);
    applyBrush(); }
  function applyBrush(){const v=+document.getElementById('brush').value;
    // 432 (Eli, 02/10), 1311: the slider runs over 1–200 cm of diameter for every brush; a tape's width keeps its own
    // 2–30 mm, read off the slider's ends (as the way back below has always done)
    // 522 (Eli, 13/10: "סרט המדידה צר מאוד (על המודל הזה שהוא גדול מאוד)"): 2 mm to 50 cm, on a logarithmic slider —
    // as fine at the narrow end as it was, wide enough at the far end for a facade; the tape's own width on the model
    if(activeKind==='len'){const br=document.getElementById('brush');
      const w=0.002*Math.pow(250,(v-(+br.min))/((+br.max)-(+br.min)));   // 746: the width a person sets — true; the model's ÷s
      lineW=amSin(w);
      document.getElementById('brushV').textContent=w<0.01?(w*1000).toFixed(w<0.003?1:0)+' מ"מ':(w*100).toFixed(w<0.1?1:0)+' ס"מ';}
    else if(activeKind==='cnt'){
      // on a counter layer the slider is the diamond DIAMETER, in true metres on the
      // model (user 12/08): slider 2..40 -> 2..40cm; existing diamonds resize live
      const T=cntTypes[activeC];
      document.getElementById('brushV').textContent=v.toFixed(0)+' ס"מ';
      if(T&&Math.abs(T.size-amSin(v/100))>1e-9){T.size=amSin(v/100);resizeCnt(T);markUnexported(true);invalidate();}}   // 746: true cm ÷s
  // 25/09: on a ruler layer the slider is the LINE'S WIDTH, in screen pixels (Eli's choice
  // ב) — the layer's own, like a counter's diameter, and it redraws live
    else if(activeKind==='rul'){const T=rulTypes[activeR], br=document.getElementById('brush');
      const w=amRulWFromSlider(v,+br.min,+br.max);
      document.getElementById('brushV').textContent=w+(w===1?' פיקסל':' פיקסלים');
      if(T&&amRulWOf(T)!==w){T.w=w;rulRebuild();markUnexported(true);}}
    else {brushR=amSin(v/200);document.getElementById('brushV').textContent=v.toFixed(0)+' ס"מ';}}   // 746 (2): the diameter set — true; the model's ÷s; 1311: half of it is the radius
  $('brush').oninput=applyBrush;
  $('brushDn').onclick=()=>amBrushStep(-1); $('brushUp').onclick=()=>amBrushStep(1);   // 1311
  $('grtol').oninput=e=>{growTol=+e.target.value;$('grtolV').textContent=e.target.value;};
  $('thr').oninput=e=>{const v=e.target.value/1000;$('thrV').textContent=v.toFixed(3);
    types[activeT].thr=v;recolorAll();};

  /* ---- palette chips (mirror of the desktop): a chip per type, tools follow it --- */
  // The design wheel, wired exactly as on the desktop — same control, same meaning, and
  // synced through the ONE path every activation crosses. Wiring it around the activate*
  // functions is what failed silently there (decision 87), and the same trap exists here.
  // 719 (Eli, 16/11: "אני רוצה שכשאני פותח עבודה מחדש שהגדרות השקיפות והעיצוב ישמרו, היום זה מתאפס לדיפולט וגם שהדיפולט
  // יהיה ללא עיצוב"; on works that exist: "1 - ב"): a sheet written before 719 holds 0.6 on every area layer, and not by
  // anyone's choice — the screen never read a layer's design back, so each open returned it to the 0.6 a layer was made
  // with and the next save wrote that. Such a sheet (it carries no designDef) is read here: a layer of a kind that was
  // made at 0.6 — area, counter, volume — and stands at exactly that, or holds no design at all, opens at 0, the design a
  // layer is made with from 719 on; any other value was chosen and stays. Tapes and rulers were made at 0, so a 0.6 on one
  // was chosen. The sheet given is not touched: a copy comes back, and amDesignMoved says how many layers moved — the
  // screen counts the work as changed, so the sheet on disk follows and every reader of it (the report, the map) sees
  // what the screen shows. getSheet writes designDef on every sheet from here on.
  var amDesignMoved=0;
  function amDesignIn(j){
    amDesignMoved=0;
    if(!j||typeof j!=='object'||j.designDef===0) return j;
    const num=v=>typeof v==='number'&&isFinite(v), was=v=>!num(v)||Math.abs(v-0.6)<0.005;
    const lv=num(j.designLevel)?j.designLevel:0.6;   // before 14/08: one wheel for the whole work
    const o=Object.assign({},j,{designDef:0, designLevel:was(lv)?0:lv});
    if(Array.isArray(j.types)) o.types=j.types.map(T=>{ if(!T||typeof T!=='object') return T;
      const d=num(T.design)?T.design:lv;
      if(was(d)){ amDesignMoved++; return Object.assign({},T,{design:0}); }
      return num(T.design)?T:Object.assign({},T,{design:d}); });
    else if(was(lv)) amDesignMoved++;                // a sheet of one layer, from before the layers
    for(const k of ['cntTypes','volLayers']) if(Array.isArray(j[k])) o[k]=j[k].map(T=>{
      if(!T||typeof T!=='object'||!was(T.design)) return T;
      amDesignMoved++; return Object.assign({},T,{design:0}); });
    return o;
  }
  function amSyncDesign(){
    const ds=document.getElementById('design'), dv=document.getElementById('designV');
    if(!ds) return;
    let v=null;
    if(activeKind==='cnt'){const T=cntTypes[activeC]; v=T?(T.design??0.6):null;}
    else if(activeKind==='len'){const T=lenTypes[activeL]; v=T?(T.design||0):null;}
    else if(activeKind==='area'){const T=types[activeT]; v=T?(T.design??0.6):null;}
    else if(activeKind==='rul'){const T=rulTypes[activeR]; v=T?(T.design||0):null;}
    else if(activeKind==='vol'){const L=volLayer(); v=L?volDesOf(L):null;}   // 448: a volume layer has a design again
    ds.disabled=(v===null);                     // a tape layer has no design yet
    if(v!==null){ds.value=Math.round(v*100);dv.textContent=Math.round(v*100)+'%';}
  }
  if($('clear')) $('clear').oninput=e=>{
    $('clearV').textContent=e.target.value+'%';
    amApplyClear(e.target.value);};
  // 716: the orange zone's opacity — the measurement screen's wheel: the same range, the same repaint, display only (not
  // kept in the sheet, there or here), and closed while the work has no orange zone (322)
  if($('roiop')){ $('roiop').oninput=e=>{ roiOp=e.target.value/100; $('roiopV').textContent=e.target.value+'%'; recolorAll(true); }; amOrangeUI(); }
  function amOrangeUI(){ const r=$('roiop'); if(r) r.disabled=!roiCount; }
  if($('design')) $('design').oninput=e=>{
    const v=e.target.value/100;
    $('designV').textContent=e.target.value+'%';
    // 719: every kind's step is a change not yet exported — it was the ruler's alone
    if(activeKind==='cnt'){const T=cntTypes[activeC];if(T){T.design=v;T.designU.value=v;markUnexported(true);}}
    else if(activeKind==='len'){const T=lenTypes[activeL];if(T){T.design=v;if(!T.designU)T.designU={value:v};T.designU.value=v;markUnexported(true);}}
    // 257: the polygon reads the same wheel through a uniform, so the layer's own
    // designU has to move with it — a brush layer repaints, a polygon layer does not
    else if(activeKind==='area'){const T=types[activeT];if(T){T.design=v;
      if(!T.designU)T.designU={value:v}; T.designU.value=v; amDessSoon(); if(SMR.length) smRecolor(); markUnexported(true);}}   // 448: its smoothed copies too
    // 25/09: a ruler's design is its dash — the 302 definition
    else if(activeKind==='rul'){const T=rulTypes[activeR];if(T){T.design=v;rulRebuild();markUnexported(true);}}
    // this viewer renders on a continuous tick, so nothing has to be poked to redraw
  };
  // 7 (24/09): the layer's opacity, through the same one path every activation crosses
  function amActiveLayer(){
    if(activeKind==='cnt') return cntTypes[activeC];
    if(activeKind==='len') return lenTypes[activeL];
    if(activeKind==='rul') return rulTypes[activeR];
    if(activeKind==='area') return types[activeT];
    return null;
  }
  function amSyncOp(){
    const r=document.getElementById('repop'), rv=document.getElementById('repopV'); if(!r) return;
    const T=amActiveLayer();
    r.disabled=!T;
    if(T){const o=(typeof T.op==='number')?T.op:(activeKind==='area'?0.75:1);
          r.value=Math.round(o*100); rv.textContent=Math.round(o*100)+'%';}
  }
  if($('repop')) $('repop').oninput=e=>{
    const v=e.target.value/100, T=amActiveLayer();
    $('repopV').textContent=e.target.value+'%';
    if(!T) return;
    T.op=v;
    if(activeKind==='area') amAreaOpSoon(types.indexOf(T));   // 545: the opacity alone, once a frame
    else if(activeKind==='len') applyLenOp(T);
    else if(activeKind==='cnt'){for(const m of xmarks) if(m.t===T.id&&m.obj){
      m.obj.material.transparent=v<1; m.obj.material.opacity=v; m.obj.material.needsUpdate=true;}}
    else if(activeKind==='rul') rulRebuild();
    markUnexported(true);
  };
  function syncKindUI(){
    // The design wheel follows the active layer. It used to be wired by wrapping
    // activateT/C/L through `window[...]` (14/08) — but this whole script runs inside an
    // IIFE, so those names were never on `window` and the wrapper silently did nothing.
    // The wheel then kept showing the PREVIOUS layer's value: opening a tape layer, whose
    // design is 0, displayed 60% — and the first nudge applied the lie (user 15/08).
    // Every activate* call passes through here, so this is the one place that cannot be
    // bypassed. A control that misreports state is worse than one that is missing.
    amSyncDesign();
    amSyncOp();   // 306: the opacity slider follows the active layer from here too — every activate* crosses this
    const other=activeKind!=='area';
    {const ro=document.getElementById('repop'); if(ro) ro.disabled=(activeKind==='tag');}
    document.getElementById('auto').disabled=other;
    document.getElementById('thr').disabled=other;
    // grow floods FACES by similarity — meaningless for lines and counters (user, 12/08)
    document.getElementById('mGrow').disabled=other;
    document.getElementById('grtol').disabled=other;
    if(typeof amVolGo==='function') amVolGo();   // volume layers: the editor only
    amSideWhat();
    // 25/09: ONE slider, and each kind's own value in it. A ruler's width and a counter's
    // diameter are the layer's; the area and volume brush's radius and the tape's width are
    // the hand's. Without this the slider kept the last kind's position, and the next kind
    // read it as its own — a ruler at 10 pixels came back to the area brush as 60 cm.
    {const br=document.getElementById('brush'); amBrushRange();
     if(activeKind==='len') br.value=+br.min+Math.log(Math.max(0.002,Math.min(0.5,amS(lineW)))/0.002)/Math.log(250)*(+br.max-(+br.min));   // 522
     else if(activeKind!=='cnt'&&activeKind!=='rul') br.value=Math.round(amS(brushR)*200);}   // 746: the slider is true; 1311: the diameter
    applyBrush();}
  function activateC(i){activeKind='cnt';activeC=i;
    const T=cntTypes[i];
    amBrushRange();
    if(T)document.getElementById('brush').value=Math.round(amS(T.size||cntDefSize())*100);   // 746: the slider is true cm
    syncKindUI();buildChips();
    if(mode!=='add'&&mode!=='rem')setMode('add');}
  function activateT(i){activeKind='area';activeT=i;const T=types[i];
    areaTool=(T&&(T.am===AM_POLY))?T.am:AM_BRUSH;   // 10: the tool last used on this layer
    document.getElementById('thr').value=Math.round(T.thr*1000);document.getElementById('thrV').textContent=T.thr.toFixed(3);
    syncKindUI();buildChips();}
  function activateR(i){activeKind='rul';activeR=i;rulEnd();
    const T=rulTypes[i];                                    // 25/09: the layer's width
    amBrushRange();
    if(T){const br=document.getElementById('brush'); br.value=amRulWToSlider(amRulWOf(T),+br.min,+br.max);}
    syncKindUI();buildChips();
    if(mode!=='add'&&mode!=='rem')setMode('add');}
  function activateL(i){activeKind='len';activeL=i;syncKindUI();buildChips();
    if(mode!=='add'&&mode!=='rem')setMode('add');}
  // 9 (24/09): one eye on every layer, as in the measurement screen — display only; a
  // hidden layer is still measured and saved, drops out of the alternating triangles,
  // and marking on it does not show it again (Eli's ruling).
  function amEye(shown,toggle){
    const e=document.createElement('i'); e.className='eye'+(shown?'':' off');   // 1117: a drawing in line (each page's .eye), not a character
    e.title=shown?'השכבה מוצגת · '+AM_TAP_WORD+' מסתירה אותה (תצוגה בלבד — המדידה נשארת)'
                 :'השכבה מוסתרת · '+AM_TAP_WORD+' מציגה אותה';
    e.onclick=ev=>{ev.stopPropagation();toggle();};
    return e;
  }
  /* 355 (Eli, 29/09): a label switch on each layer — "N : value" on every measurement of it,
     or the number alone, which is the default. Here it reaches what has a number in this
     screen: a ring, a smoothed region, a ruler run (a painted patch, a tape and a volume are
     numbered only in the report, which honours the same switch). A new field, `lab`; an
     older reader drops it and loses nothing but the look. */
  function amLabBtn(T,redraw){
    const e=document.createElement('i'); e.className='lab'+(T.lab?'':' off'); e.textContent='1:';
    e.title=T.lab?'תוויות מוצגות — מספר וערך · לחיצה משאירה את המספר בלבד'
                 :'מוצג המספר בלבד · לחיצה מציגה תוויות — מספר וערך (חל גם על הדוח)';
    e.onclick=ev=>{ev.stopPropagation(); T.lab=!T.lab; redraw(); buildChips(); markUnexported(true);};
    return e;
  }
  const amLab=(list,id)=>{const T=list.find(x=>x.id===id);return !!(T&&T.lab);};
  function amLabOut(o){
    const put=(arr,list)=>{ if(Array.isArray(arr)) arr.forEach((x,i)=>{
      const T=(x&&x.id!==undefined)?list.find(t=>t.id===x.id):list[i]; if(T&&T.lab) x.lab=true; }); };
    put(o.types,types); put(o.typeAreas,types); put(o.rulTypes,rulTypes); put(o.lenTypes,lenTypes);
  }
  function amLabIn(j){
    const get=(arr,list)=>{ if(Array.isArray(arr)) arr.forEach((x,i)=>{
      const T=(x&&x.id!==undefined)?list.find(t=>t.id===x.id):list[i]; if(T) T.lab=(x.lab===true); }); };
    get(j.types,types); get(j.rulTypes,rulTypes); get(j.lenTypes,lenTypes);
  }

  const amHidOf=(list,id)=>{const T=list.find(x=>x.id===id);return !!(T&&T.hid);};
  function amShowLines(){for(const L of lines) if(L.obj) L.obj.visible=!amHidOf(lenTypes,L.t); invalidate();}
  function amShowCnts(){for(const m of xmarks) if(m.obj) m.obj.visible=!amHidOf(cntTypes,m.t); invalidate();}
  // 2 (24/09): deleting a layer, as in the measurement screen — a ✕ on every chip, a
  // question when marks go with it, and Ctrl+Z brings it back whole IN ITS PLACE (an area
  // stroke in the history names its layer by position). The last area layer leaves an
  // empty one behind.
  const AM_KIND_LIST={area:()=>types,len:()=>lenTypes,cnt:()=>cntTypes,rul:()=>rulTypes,tag:()=>tagTypes};
  function amLayerHeld(kind,T){
    if(kind==='area'){const np=polys.filter(P=>P.at===T.id).length, ns=SMR.filter(r=>r.at===T.id).length;
      return {n:((T.area||0)>0?1:0)+np+ns,
              say:amS(T.area||0,2).toFixed(2)+' מ״ר'+(np?(' · '+np+' פוליגונים'):'')+(ns?(' · '+ns+' אזורים מוחלקים'):'')};}
    if(kind==='len'){const n=lines.filter(L=>L.t===T.id).length; return {n:n,say:n+' קווים'};}
    if(kind==='cnt'){const n=xmarks.filter(m=>m.t===T.id).length; return {n:n,say:n+' סמנים'};}
    if(kind==='rul'){const n=rulPts.filter(q=>q.t===T.id).length; return {n:n,say:n+' נקודות'};}
    if(kind==='tag'){const n=tags.filter(g=>g.t===T.id).length; return {n:n,say:n+' תגיות'};}
    // 1171: and the volume marking not measured yet, when it is this layer's
    const n=MEMBRANES.filter(M=>M.kind==='volume'&&M.layer===T.id).length, vm=(typeof volMarkSay==='function')?volMarkSay(T):'';
    return {n:n+(vm?1:0), say:(n||!vm?n+' נפחים':'')+(n&&vm?' · ':'')+vm};
  }
  function amLayerOut(snap){               // take the layer and everything on it off the screen
    const list=AM_KIND_LIST[snap.kind](), T=snap.T;
    if(snap.kind==='area'){
      if(typeof amLineStamp==='function') snap.st=amLineStamp(T);   // 1181
      if(curPoly&&curPoly.at===T.id) curPoly=null;
      snap.polys=polys.filter(P=>P.at===T.id);
      for(const P of snap.polys) polys.splice(polys.indexOf(P),1);
      snap.smr=SMR.filter(r=>r.at===T.id);                       // 329
      for(const r of snap.smr) SMR.splice(SMR.indexOf(r),1);
      if(smSel&&smSel.at===T.id) smSel=null;
    } else if(snap.kind==='len'){snap.lines=lines.filter(L=>L.t===T.id); for(const L of snap.lines) delLine(L);}
    else if(snap.kind==='cnt'){snap.xs=xmarks.filter(m=>m.t===T.id); for(const m of snap.xs) delX(m);}
    else if(snap.kind==='rul'){
      if(rulLast!==null&&(rulPtById(rulLast)||{}).t===T.id) rulLast=null;
      snap.pts=rulPts.filter(q=>q.t===T.id); snap.segs=rulSegs.filter(g=>g.t===T.id);
      for(const q of snap.pts) rulPts.splice(rulPts.indexOf(q),1);
      for(const g of snap.segs) rulSegs.splice(rulSegs.indexOf(g),1);
    } else if(snap.kind==='tag'){snap.gs=tags.filter(g=>g.t===T.id);
      for(const g of snap.gs) tags.splice(tags.indexOf(g),1);
    } else {snap.mems=MEMBRANES.filter(M=>M.kind==='volume'&&M.layer===T.id);
      for(const M of snap.mems) MEMBRANES.splice(MEMBRANES.indexOf(M),1);
      if(typeof volMarkOut==='function') volMarkOut(snap);}      // 1171: the volume marking not measured yet, when it is this layer's
    const own=(snap.kind==='vol'&&typeof volLayer==='function')?volLayer():null;
    list.splice(snap.i,1);
    if(own&&own!==T) activeV=list.indexOf(own);                  // 1171: as in amLayerIn
    if(snap.kind==='area'&&!types.length){          // never without an area layer — a parked one (357)
      if(!snap.fill) snap.fill=mkType('','#38b000'); else types.push(snap.fill);
      snap.fill.park=true;
    }
    amLayerAfter(snap.kind);
  }
  function amLayerIn(snap){                // and back, whole, in its own place
    const list=AM_KIND_LIST[snap.kind]();
    if(snap.fill){const k=types.indexOf(snap.fill); if(k>=0) types.splice(k,1);}
    const own=(snap.kind==='vol'&&typeof volLayer==='function')?volLayer():null;
    list.splice(snap.i,0,snap.T);
    if(own) activeV=list.indexOf(own);      // 1171: the open volume layer (the marking goes with it) stays the open one
    if(snap.kind==='area'){ for(const P of (snap.polys||[])) polys.push(P); for(const r of (snap.smr||[])) SMR.push(r); }
    else if(snap.kind==='len') for(const L of (snap.lines||[])) addLine(L);
    else if(snap.kind==='cnt') for(const m of (snap.xs||[])) addX(m);
    else if(snap.kind==='rul'){for(const q of (snap.pts||[])) rulPts.push(q);
                               for(const g of (snap.segs||[])) rulSegs.push(g);}
    else if(snap.kind==='tag') for(const g of (snap.gs||[])) tags.push(g);
    else { for(const M of (snap.mems||[])) MEMBRANES.push(M);
           if(snap.vm){ activeV=snap.i; volMarkBack(snap); } }   // 1171
    amLayerAfter(snap.kind);
    // 1181: an area layer comes back with the line it left with; what that line was cut from is not the same any more (a hide
    // of the model changed meanwhile) — it is cut, as before. The computer keeps the lines of the layers on the screen only:
    // this one's is sent again
    if(snap.kind==='area'&&typeof amLineStamp==='function'){ delete amLineHave[snap.T.id]; if(snap.st!==amLineStamp(snap.T)) amMarkSoon(); }
  }
  function amLayerAfter(kind){
    if(kind==='area'&&typeof amTraceSync==='function') amTraceSync();   // the cut-trace: a stroke of a layer deleted (or back) while it waits
    const clamp=(i,list)=>Math.max(-1,Math.min(i,list.length-1));
    activeT=Math.max(0,clamp(activeT,types)); activeL=clamp(activeL,lenTypes);
    activeC=clamp(activeC,cntTypes); activeR=clamp(activeR,rulTypes); if(typeof volLayers!=='undefined') activeV=clamp(activeV,volLayers);
    activeG=clamp(activeG,tagTypes);
    if((activeKind==='len'&&activeL<0)||(activeKind==='cnt'&&activeC<0)
       ||(activeKind==='rul'&&activeR<0)||(activeKind==='vol'&&activeV<0)
       ||(activeKind==='tag'&&activeG<0)) activeKind=amKindLeft();
    if(activeKind==='area'&&(!types[activeT]||types[activeT].park)){           // 357: never onto a parked layer
      const k=types.findIndex(T=>!T.park); if(k>=0) activeT=k; else activeKind='none';}
    recolorAll(true); polyRebuild(); rulRebuild(); tagRebuild();   // 1181: a layer out, or back with its own line — nothing is cut (amLayerIn asks when it must be)
    if(typeof volRimBuild==='function'){ volRimBuild(); volChips(); volLayerChips(); }   // volume layers: the editor only
     syncKindUI(); buildChips(); updateArea(); markUnexported(true); invalidate();
  }
  async function amLayerDelete(kind,i){
    const list=AM_KIND_LIST[kind](), T=list[i]; if(!T) return;
    const held=amLayerHeld(kind,T);
    if(held.n&&!(await amAsk('למחוק את השכבה "'+(T.name||'ללא שם')+'"?\n\nיימחקו איתה: '+held.say
                        +'.\nאפשר להחזיר אותה '+AM_UNDO_WORD+'.',
                        [{t:'למחוק את השכבה',v:true,primary:true},{t:'ביטול',v:false}],false))) return;
    const snap={kind:kind,i:i,T:T};
    amLayerOut(snap);
    undoStack.push([['D',snap]]); redoStack.length=0; updateHB();
  }
  function amDelX(kind,i){
    const e=document.createElement('i'); e.className='del'; e.textContent='✕';
    e.title='מחיקת השכבה · אפשר להחזיר '+AM_UNDO_WORD;
    e.onclick=ev=>{ev.stopPropagation();amLayerDelete(kind,i);};
    return e;
  }
  // 349: the layer bar — one chip per layer of every kind (area, counter, tape, ruler, tag), with the
  // name field, the running total, the eye and the ✕. Shared by the editor and the iPad: the dirty
  // flag is markUnexported(true) (the editor's one-line shim), the strips are looked up by id and
  // a missing strip is skipped.
  function buildChips(){
    const A=document.getElementById('chipsA');if(!A)return;A.innerHTML='';
    types.forEach((T,i)=>{
      if(T.park) return;                    // 357: held for the first new layer, not shown
      const c=document.createElement('span');c.className='chip'+(activeKind==='area'&&i===activeT?' on':'');c.style.setProperty('--c',T.hex);
      const sw=document.createElement('i');sw.className='sw';c.appendChild(sw);amPalSw(sw,'area',T);
      const inp=document.createElement('input');inp.value=T.name;inp.placeholder='שם הסוג';
      inp.onchange=()=>{T.name=inp.value;markUnexported(true);};inp.onclick=e=>e.stopPropagation();
      c.appendChild(inp);
      const b=document.createElement('b');b.id='tA_'+T.id;b.textContent=amS(T.area||0,2).toFixed(2);c.appendChild(b);
      const u=document.createElement('span');u.className='u';u.textContent='מ״ר';c.appendChild(u);
      // 10: no measurement-mode menu on the layer — a layer holds both, and the side bar
      // picks the tool (the menu and its lock were 256's "the two cannot be mixed")
      if(T.hid) c.style.opacity='0.45';
      c.appendChild(amFindBtn('area',T,i));   // 815
      c.appendChild(amEye(!T.hid,()=>{T.hid=!T.hid;amAreaVis(i);buildChips();markUnexported(true);}));   // 547: the layer alone
      c.appendChild(amDelX('area',i));
      c.onclick=()=>{activateT(i);if(mode==='nav')setMode('add');};
      A.appendChild(c);});
    const C=document.getElementById('chipsC');if(C){C.innerHTML='';
    cntTypes.forEach((T,i)=>{
      const c=document.createElement('span');c.className='chip'+(activeKind==='cnt'&&i===activeC?' on':'');c.style.setProperty('--c',T.hex);
      const sw=document.createElement('i');sw.className='sw';c.appendChild(sw);amPalSw(sw,'cnt',T);
      const inp=document.createElement('input');inp.value=T.name;inp.placeholder='שם המונה';
      inp.onchange=()=>{T.name=inp.value;markUnexported(true);};inp.onclick=e=>e.stopPropagation();
      c.appendChild(inp);
      const b=document.createElement('b');b.id='cA_'+T.id;b.textContent='0';c.appendChild(b);
      const u=document.createElement('span');u.className='u';u.textContent='יח׳';c.appendChild(u);
      if(T.hid) c.style.opacity='0.45';
      c.appendChild(amFindBtn('cnt',T,i));
      c.appendChild(amEye(!T.hid,()=>{T.hid=!T.hid;amShowCnts();buildChips();markUnexported(true);}));
      c.appendChild(amDelX('cnt',i));
      c.onclick=()=>activateC(i);
      C.appendChild(c);});}
    const L=document.getElementById('chipsL');if(!L)return;L.innerHTML='';
    lenTypes.forEach((T,i)=>{
      const c=document.createElement('span');c.className='chip'+(activeKind==='len'&&i===activeL?' on':'');c.style.setProperty('--c',T.hex);
      const sw=document.createElement('i');sw.className='sw';c.appendChild(sw);amPalSw(sw,'len',T);
      const inp=document.createElement('input');inp.value=T.name;inp.placeholder='שם הקו';
      inp.onchange=()=>{T.name=inp.value;markUnexported(true);};inp.onclick=e=>e.stopPropagation();
      c.appendChild(inp);
      const b=document.createElement('b');b.id='lA_'+T.id;b.textContent='0.00';c.appendChild(b);
      const u=document.createElement('span');u.className='u';u.textContent='מ״א';c.appendChild(u);
      if(T.hid) c.style.opacity='0.45';
      c.appendChild(amFindBtn('len',T,i));
      c.appendChild(amEye(!T.hid,()=>{T.hid=!T.hid;amShowLines();buildChips();markUnexported(true);}));
      c.appendChild(amDelX('len',i));
      c.onclick=()=>activateL(i);
      L.appendChild(c);});
    const R=document.getElementById('chipsR');
    if(R){
      R.innerHTML='';
      rulTypes.forEach((T,i)=>{
        const c=document.createElement('span');
        c.className='chip'+(activeKind==='rul'&&i===activeR?' on':'');
        c.style.setProperty('--c',T.hex);
        const sw=document.createElement('i');sw.className='sw';c.appendChild(sw);amPalSw(sw,'rul',T);
        const inp=document.createElement('input');inp.value=T.name;inp.placeholder='שם הסרגל';
        inp.onchange=()=>{T.name=inp.value;markUnexported(true);};inp.onclick=e=>e.stopPropagation();
        c.appendChild(inp);
        // the layer's total: every run of it, summed — the same number the report prints
        const b=document.createElement('b');b.id='rA_'+T.id;
        let tot=0; for(const g of rulRuns(T.id)) tot+=g.len;
        b.textContent=amS(tot).toFixed(2); c.appendChild(b);
        const u=document.createElement('span');u.className='u';u.textContent='מ׳';c.appendChild(u);
        if(T.hid) c.style.opacity='0.45';
        c.appendChild(amFindBtn('rul',T,i));
        c.appendChild(amEye(!T.hid,()=>{T.hid=!T.hid;rulRebuild();buildChips();markUnexported(true);}));
        c.appendChild(amDelX('rul',i));
        c.onclick=()=>activateR(i);
        R.appendChild(c);});
    }
    const G=document.getElementById('chipsG');
    if(G){
      G.innerHTML='';
      tagTypes.forEach((T,i)=>{
        const c=document.createElement('span');
        c.className='chip'+(activeKind==='tag'&&i===activeG?' on':'');
        c.style.setProperty('--c',T.hex);
        const sw=document.createElement('i');sw.className='sw';c.appendChild(sw);amPalSw(sw,'tag',T);
        const inp=document.createElement('input');inp.value=T.name;inp.placeholder='שם השכבה';
        inp.onchange=()=>{T.name=inp.value;markUnexported(true);};inp.onclick=e=>e.stopPropagation();
        c.appendChild(inp);
        const b=document.createElement('b');b.textContent=String(tags.filter(g=>g.t===T.id).length);c.appendChild(b);
        const u=document.createElement('span');u.className='u';u.textContent='תגיות';c.appendChild(u);
        if(T.hid) c.style.opacity='0.45';
        c.appendChild(amFindBtn('tag',T,i));
        c.appendChild(amEye(!T.hid,()=>{T.hid=!T.hid;tagRebuild();buildChips();markUnexported(true);}));
        c.appendChild(amDelX('tag',i));
        c.onclick=()=>activateG(i);
        G.appendChild(c);});
    }
    // 430 (Eli, 02/10): the volume layers' row too, so one chip is lit in the whole bar
    // (the measurement screen's; the iPad has no volume layers, and the catch swallows the missing names)
    try{ volLayerChips(); volSmWheel(); }catch(_){}
    updateArea();}
  // 815 (799 (12), Eli 24/11: "להוסיף גם אתר על כל שכבות המדידה שלי"): ⌖ on a layer's chip — the view to all of that layer's
  // marking (its middle; far enough to see it whole; the direction of the view kept) and a box round it for a moment
  function amLayerPts(kind,T,i){ const P=[];
    if(kind==='area'){ const A=mesh.userData.amPos||mesh.geometry.attributes.position.array, n=Math.floor(A.length/9);
      for(let f=0;f<n;f++) if(isType(i,f)){ const o=f*9; P.push([(A[o]+A[o+3]+A[o+6])/3,(A[o+1]+A[o+4]+A[o+7])/3,(A[o+2]+A[o+5]+A[o+8])/3]); }
      if(typeof polys!=='undefined') for(const Q of polys) if(Q.at===T.id) for(const q of Q.pts) P.push(q); }
    else if(kind==='cnt'){ for(const m of xmarks) if(m.t===T.id) P.push(m.p); }
    else if(kind==='len'){ for(const L of lines) if(L.t===T.id) for(let k=0;k+2<L.pts.length;k+=3) P.push([L.pts[k],L.pts[k+1],L.pts[k+2]]); }
    else if(kind==='rul'){ for(const q of rulPts) if(q.t===T.id) P.push([q.x,q.y,q.z]); }
    else if(kind==='tag'){ if(typeof tags!=='undefined') for(const g of tags) if(g.t===T.id) P.push(g.p); }
    return P; }
  var amFindBox=null, amFindT=0;
  function amLayerFind(kind,T,i){ const P=amLayerPts(kind,T,i);
    if(!P.length){ if(typeof amHintSay==='function') amHintSay('בשכבה "'+String(T.name||'')+'" אין עדיין סימון',3000); return false; }
    const lo=[Infinity,Infinity,Infinity], hi=[-Infinity,-Infinity,-Infinity];
    for(const p of P) for(let k=0;k<3;k++){ if(p[k]<lo[k]) lo[k]=p[k]; if(p[k]>hi[k]) hi[k]=p[k]; }
    const r=Math.max(0.05,0.5*Math.hypot(hi[0]-lo[0],hi[1]-lo[1],hi[2]-lo[2]));
    target.set((lo[0]+hi[0])/2,(lo[1]+hi[1])/2,(lo[2]+hi[2])/2); dist=r*2.4; apply();
    if(amFindBox){ scene.remove(amFindBox); amFindBox=null; } clearTimeout(amFindT);
    // 815ב (Eli: "כמו האתר של עדה (עם גל ההלם)"): where Ada's "אתר" is on the screen, it says where — her ripples from the
    // marking's rim, the same function (no copy); the box stays only where it is not (the iPad, until 1.8.2)
    if(typeof amAdaLocate==='function'){ const F=amLayerFaces(kind,T,i,P);
      if(F.length){ amAdaLocate({faces:F}); if(typeof invalidate==='function') invalidate(); return true; } }
    const box=new THREE.Box3(new THREE.Vector3(lo[0],lo[1],lo[2]),new THREE.Vector3(hi[0],hi[1],hi[2])).expandByScalar(r*0.04);
    amFindBox=new THREE.Box3Helper(box,new THREE.Color(T.hex||'#ffffff')); amFindBox.material.depthTest=false; amFindBox.renderOrder=999;
    scene.add(amFindBox);
    amFindT=setTimeout(()=>{ if(amFindBox){ scene.remove(amFindBox); amFindBox=null; } if(typeof invalidate==='function') invalidate(); },1600);
    if(typeof invalidate==='function') invalidate(); if(window.amInvalidate) window.amInvalidate(1700);
    return true; }
  // 815ב: the sub-faces Ada's ripples start from — an area layer's own (and round its rings' corners); a layer of points
  // (counter, tape, ruler, tag) — the sub-faces whose centre is within AM_FIND_SEED_M of a point. A visual seed, nothing kept
  const AM_FIND_SEED_M=0.05;
  function amLayerFaces(kind,T,i,P){ const F=[], n=(typeof N==='number')?N:0;
    if(kind==='area'){ for(let f=0;f<n;f++) if(isType(i,f)) F.push(f); if(F.length) return F; }
    if(typeof cen==='undefined'||!n) return F;
    const r=AM_FIND_SEED_M, r2=r*r, key=(x,y,z)=>Math.floor(x/r)+','+Math.floor(y/r)+','+Math.floor(z/r), G=new Map();
    for(const p of P){ const k=key(p[0],p[1],p[2]); if(!G.has(k)) G.set(k,[]); G.get(k).push(p); }
    for(let f=0;f<n;f++){ const x=cen[f*3], y=cen[f*3+1], z=cen[f*3+2], cx=Math.floor(x/r), cy=Math.floor(y/r), cz=Math.floor(z/r); let hit=false;
      for(let a=-1;a<=1&&!hit;a++) for(let b=-1;b<=1&&!hit;b++) for(let c=-1;c<=1&&!hit;c++){ const L=G.get((cx+a)+','+(cy+b)+','+(cz+c)); if(!L) continue;
        for(const p of L){ const dx=p[0]-x, dy=p[1]-y, dz=p[2]-z; if(dx*dx+dy*dy+dz*dz<=r2){ hit=true; break; } } }
      if(hit) F.push(f); }
    return F; }
  function amFindBtn(kind,T,i){ const b=document.createElement('i'); b.className='find'; b.textContent='⌖';
    b.title=(typeof amAdaLocate==='function')?'אתר: מקרב את המבט לכל הסימון של השכבה, ושולח ממנו גל של אדוות כמו "אתר" של עדה'
      :'אתר: מקרב את המבט לכל הסימון של השכבה, ומדגיש אותו לרגע';   // 815ב: the iPad — the box until 1.8.2
    b.onclick=e=>{ e.stopPropagation(); amLayerFind(kind,T,i); }; return b; }
  // 923 (Eli, 28/11: "אתר" in the sheet as in the measurement screen; the decision: build it once and share it): the pulse of
  // the ripples of "אתר" — ONE source for the measurement screen and the iPad (amRipple: the front rides the distance along
  // the model's surface) and the sheet (sheet.js: the front in the paper's plane, from the proposal's own lines). Where the
  // front stands is each screen's own; how it pulses is this: a few crests under a bell, gold on the crests and dark in the
  // troughs, fading as it goes and before the edge of its reach, one pulse of 1.9 s. The fragment shader of the model is
  // BUILT from these numbers (amRippleFS) — the text of 1.8.6 to the character (S65 holds it); the sheet draws the same
  // amplitude (amRippleA) on its rings. Plain values only: the sheet loads this file whole, the products take the fragment.
  const AM_RIPPLE={ms:1900, crests:6, sig:1.2, fade:0.85, edge:0.8, gold:[0.85,0.66,0.24], dark:[0.07,0.06,0.05], darkA:0.75, minA:0.01};
  const AM_ADA_RIPPLE_MS=AM_RIPPLE.ms;          // one pulse
  // a front reaching dmax: the crests' spacing (lam), the bell's width (sig), and the distance given to a corner the front
  // never reached (far — past the bell: nothing drawn there)
  function amRippleWave(dmax){ const lam=dmax/AM_RIPPLE.crests, sig=lam*AM_RIPPLE.sig; return {lam:lam, sig:sig, far:dmax+4*sig}; }
  // where the front is at u (0 — the pulse starts, 1 — it ends) and how strong it still is
  function amRippleFront(u,dmax,sig){ return -sig+(dmax+sig)*u; }
  function amRippleAmpAt(u){ return 1-AM_RIPPLE.fade*u; }
  // the amplitude at distance vd — the fragment shader's own line, in JS: > 0 a crest (gold), < 0 a trough (dark)
  function amRippleA(vd,front,lam,sig,amp,dmax){ const x=vd-front, e0=AM_RIPPLE.edge*dmax, t=Math.max(0,Math.min(1,(vd-e0)/(dmax-e0)));
    return Math.exp(-(x/sig)*(x/sig))*Math.cos(6.2831853*x/lam)*amp*(1.0-t*t*(3-2*t)); }
  // the colour and the opacity of an amplitude (op: the layer's own) -> {rgb:[r,g,b] 0..1, a} or null (under minA: nothing)
  function amRippleInk(a,op){ const al=a>0?a*op:-a*AM_RIPPLE.darkA*op; return al<AM_RIPPLE.minA?null:{rgb:a>0?AM_RIPPLE.gold:AM_RIPPLE.dark, a:al}; }
  function amRippleFS(K){ const f=x=>{ const s=String(x); return /[.e]/.test(s)?s:s+'.0'; }, v=c=>c.map(f).join(',');
    return 'uniform float front, lam, sig, amp, op, dmax; varying float vd;\n'
      +'void main(){ float x=vd-front; float a=exp(-(x/sig)*(x/sig))*cos(6.2831853*x/lam)*amp*(1.0-smoothstep('+f(K.edge)+'*dmax,dmax,vd));\n'
      +'  if(a>0.0) gl_FragColor=vec4('+v(K.gold)+',a*op); else gl_FragColor=vec4('+v(K.dark)+',-a*'+f(K.darkA)+'*op);\n'
      +'  if(gl_FragColor.a<'+f(K.minA)+') discard; }'; }
  const AM_ADA_RIPPLE_VS='attribute float dd; varying float vd; void main(){ vd=dd; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }';
  const AM_ADA_RIPPLE_FS=amRippleFS(AM_RIPPLE);   // 923: the pulse of the ripples — one source with the measurement screen and the sheet
  // 834: the ripples of "אתר" — from ada.js (Ada's proposals, and ⌖ on a layer: 815ב), shared with the iPad. Needs, in its
  // scope: pos (N×9), cen (N×3), N, CELL, dist, scene, invalidate — and the pulse before it (amRipplePulse, core/ripple.js:
  // its numbers, its shaders; 923 — one pulse for this front and the sheet's)
  // "אתר" (Eli, 24/10: "כפתור אתר שבלחיצה יוציא גל של אדוות זהובות סביב הסימון במודל, כך שאפשר יהיה לאתר אותו בקלות").
  // 573 (Eli, 24/10: "שהאדוות יצאו מהשפה של האזור המסומן בצורה של השפה ויתפשטו משם", "יש כמובן הכרח לשמור על דיוק
  // פיזיקלי"; between interference and a first front, on a live sample: "חזית ראשונה מתמזגת, זה עובד יפה"): the ripples
  // are the region's first front — the distance ALONG the surface from its rim, so a ring keeps the rim's shape, goes round
  // a corner onto the wall, and two fronts that meet become one. Drawn on the surface, and faintly through what hides it
  var amAdaRipples=[];
  const AM_ADA_RIPPLE_CAP=300000;   // the faces the front may cross at most (a big scan, from afar); one pulse — AM_ADA_RIPPLE_MS (923)
  // the distance along the surface from a set of faces. Each triangle is crossed by the front as a straight line, unfolded
  // into its plane (the fast-marching update); a corner's edge where the front does not cross between its two others.
  // Pure — the QA layer runs it on its own: P the corners (nf*9), S 1 on the seed faces (distance 0); returns each corner's
  // distance (nf*3), Infinity past dmax
  function amAdaGeoDist(P,nf,S,dmax){
    const id=new Map(), C=new Int32Array(nf*3), V=[]; let nv=0;
    for(let i=0;i<nf*3;i++){ const o=i*3, k=Math.round(P[o]*1e5)+','+Math.round(P[o+1]*1e5)+','+Math.round(P[o+2]*1e5);
      let v=id.get(k); if(v===undefined){ v=nv++; id.set(k,v); V.push(P[o],P[o+1],P[o+2]); } C[i]=v; }
    const at=new Int32Array(nv+1); for(let i=0;i<nf*3;i++) at[C[i]+1]++;
    for(let v=0;v<nv;v++) at[v+1]+=at[v];
    const fill=at.slice(0,nv), VF=new Int32Array(nf*3); for(let i=0;i<nf*3;i++) VF[fill[C[i]]++]=(i/3)|0;
    const T=new Float64Array(nv).fill(Infinity), done=new Uint8Array(nv);
    let hk=new Float64Array(1024), hv=new Int32Array(1024), hn=0;
    const push=(k,v)=>{ if(hn===hk.length){ const x=new Float64Array(hn*2); x.set(hk); hk=x; const y=new Int32Array(hn*2); y.set(hv); hv=y; }
      let i=hn++; while(i>0){ const q=(i-1)>>1; if(hk[q]<=k) break; hk[i]=hk[q]; hv[i]=hv[q]; i=q; } hk[i]=k; hv[i]=v; };
    const pop=()=>{ const v=hv[0], k=hk[--hn], w=hv[hn]; let i=0;
      for(;;){ let c=2*i+1; if(c>=hn) break; if(c+1<hn&&hk[c+1]<hk[c]) c++; if(hk[c]>=k) break; hk[i]=hk[c]; hv[i]=hv[c]; i=c; }
      if(hn){ hk[i]=k; hv[i]=w; } return v; };
    const d=(a,b)=>Math.hypot(V[a*3]-V[b*3],V[a*3+1]-V[b*3+1],V[a*3+2]-V[b*3+2]);
    // A, B known; C across the triangle, unfolded: A at 0, B on the x axis, C above. The front's source below AB, |SA|=TA,
    // |SB|=TB, and the ray from it to C must cross AB; else nothing (the edges answer). Two seed corners: the front is AB
    // itself, and C's distance is to the segment. (Measured against the exact distance, 24/10: this one is off by a constant
    // below one edge — the plane-wave update instead grows its error with the distance, 1-3%)
    const tri=(A,B,Cc)=>{ const c=d(A,B), b=d(A,Cc); if(c<1e-12) return Infinity;
      const cx=((V[Cc*3]-V[A*3])*(V[B*3]-V[A*3])+(V[Cc*3+1]-V[A*3+1])*(V[B*3+1]-V[A*3+1])+(V[Cc*3+2]-V[A*3+2])*(V[B*3+2]-V[A*3+2]))/c;
      const cy=Math.sqrt(Math.max(0,b*b-cx*cx)); if(cy<1e-12) return Infinity;
      const ta=T[A], tb=T[B];
      if(ta===0&&tb===0) return cx<0?b:cx>c?d(B,Cc):cy;
      const sx=(ta*ta-tb*tb+c*c)/(2*c), h=ta*ta-sx*sx; if(h<0) return Infinity;
      const sy=-Math.sqrt(h), x0=sx+(cx-sx)*(-sy)/(cy-sy);
      return (x0<0||x0>c)?Infinity:Math.hypot(cx-sx,cy-sy); };
    for(let f=0;f<nf;f++) if(S[f]) for(let q=0;q<3;q++){ const v=C[f*3+q]; if(T[v]!==0){ T[v]=0; push(0,v); } }
    while(hn){ const v=pop(); if(done[v]) continue; if(T[v]>dmax) break; done[v]=1;
      for(let j=at[v];j<at[v+1];j++){ const o=VF[j]*3;
        for(let q=0;q<3;q++){ const c=C[o+q]; if(c===v||done[c]) continue;
          const b=C[o+(q+1)%3]===v?C[o+(q+2)%3]:C[o+(q+1)%3];
          let t=T[v]+d(v,c);
          if(b!==v&&b!==c&&done[b]){ t=Math.min(t,T[b]+d(b,c),tri(v,b,c)); }
          if(t<T[c]){ T[c]=t; push(t,c); } } } }
    const out=new Float32Array(nf*3); for(let i=0;i<nf*3;i++){ const v=C[i]; out[i]=done[v]?T[v]:Infinity; }
    return out; }
  function amAdaRegionGeo(pid,rid){
    const P=(pid&&typeof pid==='object')?pid:(typeof amAdaProps!=='undefined'?amAdaProps.find(x=>x.id===pid):null); if(!P) return null;   // 834: the iPad has no proposals   // 608: or a place's own {faces}
    const R=(P.regions||[]).filter(r=>!rid||r.rid===rid), F=Array.isArray(P.faces)?P.faces:Array.isArray(P.near_faces)?P.near_faces:[].concat(...R.map(r=>(r.faces||(r.add||[]).concat(r.del||[],r.cut?r.cut.faces:[]))));
    if(!F.length) return null;
    let cx=0, cy=0, cz=0;
    for(const f of F){ cx+=cen[f*3]; cy+=cen[f*3+1]; cz+=cen[f*3+2]; }
    cx/=F.length; cy/=F.length; cz/=F.length;
    let rad=0; for(const f of F) rad=Math.max(rad,Math.hypot(cen[f*3]-cx,cen[f*3+1]-cy,cen[f*3+2]-cz));
    return {F:F, c:[cx,cy,cz], rad:rad}; }
  // the shaders (AM_ADA_RIPPLE_VS, AM_ADA_RIPPLE_FS) — the pulse's, amRipplePulse (923): built from its numbers, the text of
  // 1.8.6 to the character
  function amAdaLocate(pid,rid){
    const G=amAdaRegionGeo(pid,rid); if(!G) return;   // 587 (Eli, 26/10): "אתר" says where — it does not move the view
    // how far the front goes: past the region's size, and far enough to be seen from where the view stands
    // 587 (zzz, 26/10: the ripples never showed): the front starts at the region's EDGE, not from all of it. A big region
    // (a whole proposal on a dense scan: 500 thousand sub-faces) used to fill the cap by itself, and the front shrank to one
    // cell (15 cm) — measured on zzz. Now a coarse grid (cells of a quarter of the front) is walked out from the region's
    // cells over the cells the surface occupies: the ring around the region, and the region's cells that touch it (its
    // edge); only those go into the geodesic front.
    const dmax=Math.min(Math.max(G.rad*2.5, dist*0.12, 0.3), Math.max(dist*0.25, 0.6));
    const vox=Math.max(dmax/4, CELL), OFF=65536, K=131072;
    const ck=f=>((Math.floor(cen[f*3]/vox)+OFF)*K+(Math.floor(cen[f*3+1]/vox)+OFF))*K+(Math.floor(cen[f*3+2]/vox)+OFF);
    const inR=new Uint8Array(N); for(const f of G.F) inR[f]=1;
    const keyOf=new Float64Array(N), occ=new Set(); for(let f=0;f<N;f++){ const k=ck(f); keyOf[f]=k; occ.add(k); }
    const lev=new Map(); let fr=[];
    for(const f of G.F){ const k=keyOf[f]; if(!lev.has(k)){ lev.set(k,0); fr.push(k); } }
    const steps=Math.ceil(dmax/vox)+1, nb=[]; for(let i=-1;i<=1;i++) for(let j=-1;j<=1;j++) for(let l=-1;l<=1;l++) if(i||j||l) nb.push((i*K+j)*K+l);
    for(let s=1;s<=steps&&fr.length;s++){ const nx=[]; for(const k of fr) for(const d of nb){ const q=k+d; if(occ.has(q)&&!lev.has(q)){ lev.set(q,s); nx.push(q); } } fr=nx; }
    const ring=[], edge=[];
    for(let f=0;f<N;f++){ const L=lev.get(keyOf[f]); if(L===undefined) continue;
      if(!inR[f]) ring.push(f);
      else if(L===0&&nb.some(d=>lev.get(keyOf[f]+d)===1)) edge.push(f); }        // a region cell beside the ring: its edge
    let cand=edge.concat(ring);
    if(cand.length>AM_ADA_RIPPLE_CAP){                              // still too many: the ring nearest the region first
      const o=ring.map((f,i)=>i).sort((x,y)=>lev.get(keyOf[ring[x]])-lev.get(keyOf[ring[y]]));
      const e=edge.slice(0,AM_ADA_RIPPLE_CAP>>1); cand=e.concat(o.slice(0,AM_ADA_RIPPLE_CAP-e.length).map(i=>ring[i])); }
    const nf=cand.length, P3=new Float32Array(nf*9), S=new Uint8Array(nf);
    cand.forEach((f,i)=>{ for(let k=0;k<9;k++) P3[i*9+k]=pos[f*9+k]; if(inR[f]) S[i]=1; });
    const T=amAdaGeoDist(P3,nf,S,dmax);
    const W_=amRippleWave(dmax), lam=W_.lam, sig=W_.sig, far=W_.far, keep=[];     // 923: the pulse's spacing and bell
    for(let i=0;i<nf;i++) if(!S[i]&&Math.min(T[i*3],T[i*3+1],T[i*3+2])<=dmax) keep.push(i);
    const PP=new Float32Array(keep.length*9), DD=new Float32Array(keep.length*3);
    keep.forEach((i,j)=>{ for(let k=0;k<9;k++) PP[j*9+k]=P3[i*9+k]; for(let q=0;q<3;q++){ const v=T[i*3+q]; DD[j*3+q]=isFinite(v)?v:far; } });
    const geo=new THREE.BufferGeometry(); geo.setAttribute('position',new THREE.BufferAttribute(PP,3)); geo.setAttribute('dd',new THREE.BufferAttribute(DD,1));
    const mk=(op,depth)=>new THREE.ShaderMaterial({uniforms:{front:{value:-sig}, lam:{value:lam}, sig:{value:sig}, amp:{value:1}, op:{value:op}, dmax:{value:dmax}},
      vertexShader:AM_ADA_RIPPLE_VS, fragmentShader:AM_ADA_RIPPLE_FS, transparent:true, depthWrite:false, depthTest:depth, side:THREE.DoubleSide,
      polygonOffset:true, polygonOffsetFactor:-2, polygonOffsetUnits:-6});
    // on the surface where it shows, and faintly through what stands in front of it — a region behind a wall still says where
    const on=new THREE.Mesh(geo,mk(1.0,true)), thru=new THREE.Mesh(geo,mk(0.35,false));
    on.renderOrder=999; thru.renderOrder=998; scene.add(thru); scene.add(on);
    amAdaRipples.push({meshes:[on,thru], geo:geo, t0:performance.now(), dmax:dmax, sig:sig, faces:keep.length, done:false});
    requestAnimationFrame(amAdaRippleTick); }
  function amAdaRippleTick(){
    const now=performance.now();
    for(const R of amAdaRipples){ const u=(now-R.t0)/AM_ADA_RIPPLE_MS;
      if(u>=1){ for(const m of R.meshes){ scene.remove(m); m.material.dispose(); } R.geo.dispose(); R.done=true; continue; }
      for(const m of R.meshes){ const U=m.material.uniforms; U.front.value=amRippleFront(u,R.dmax,R.sig); U.amp.value=amRippleAmpAt(u); } }   // 923: the pulse's
    amAdaRipples=amAdaRipples.filter(r=>!r.done);
    invalidate();
    if(amAdaRipples.length) requestAnimationFrame(amAdaRippleTick); }   // 834: ⌖ on a layer — the ripples of "אתר", as in the measurement screen (815ב)
/*AM_PAL400_START*/
// 400 (Eli, 01/10): one colour board wherever a colour is chosen. The six palettes Eli sent,
// as a matrix: a row each (red, yellow, green, blue, violet, summer), dark on the right and
// light on the left, every row the same width; a shade that nearly repeats one in a row above
// (CIEDE2000 under 3) is kept only there, and two more came out by Eli's hand, and the summer row keeps its own yellow by his hand too. No names, no
// codes, square corners. Under it a sample from the model, and the round wheel that opens the
// browser's free picker — its well lies over the wheel itself, since a picker opens only from
// the hand's own press (375). No colour is reserved: "זה לא נראה אותו דבר ולא מבלבל".
// The same text in the three screens that choose colours; each gives it only `sample`.
const amPal=(function(){
  const ROWS=[['641220','6E1423','85182A','A11D33','A71E34','B21E35','BD1F36','C71F37','DA1E37','E01E37'],
    ['FF7B00','FF8800','FF9500','FFAA00','FFB700','FFC300','FFD000','FFDD00','FFEA00'],
    ['004B23','006400','007200','008000','38B000','70E000','9EF01A','CCFF33'],
    ['0D47A1','1565C0','1976D2','2196F3','42A5F5','64B5F6','90CAF9','BBDEFB','E3F2FD'],
    ['240046','3C096C','5A189A','7B2CBF','9D4EDD'],
    ['6A4C93','1982C4','FF6D00','FF595E','8AC926','FFCA3A']];
  const HEAD={add:'צבע לשכבה החדשה',recolor:'צבע השכבה',patch:'צבע הטלאי'};
  const SAY={add:'לחיצה פותחת את השכבה בצבע הזה',recolor:'לחיצה צובעת את השכבה בצבע הזה',patch:'לחיצה צובעת את הטלאי בצבע הזה'};
  const EYE='<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13.5 6l4.5 4.5-8.8 8.8H4.7v-4.5z"/><path d="M17.5 3.2a1.8 1.8 0 0 1 2.5 0l.8.8a1.8 1.8 0 0 1 0 2.5l-1.3 1.3-3.3-3.3z" fill="currentColor"/></svg>';
  let box=null, opts=null, samp=null, hint=null;
  const hx=(r,g,b)=>'#'+[r,g,b].map(v=>v.toString(16).padStart(2,'0')).join('');
  function css(){
    if(document.getElementById('amPalCss')) return;
    const s=document.createElement('style'); s.id='amPalCss';
    s.textContent='.amPal{position:fixed;z-index:9000;direction:rtl;background:#141210;border:1px solid #6b5a33;padding:10px 12px;color:#d8cdb8;font:13px system-ui,"Segoe UI",Arial,sans-serif;width:300px;box-sizing:border-box;box-shadow:0 6px 24px #000a}'
      +'.amPal .h{display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-weight:600}'
      +'.amPal .x{cursor:pointer;color:#8a8272;padding:0 4px}'
      +'.amPal .r{display:flex;gap:2px;height:22px;margin-bottom:2px}'
      +'.amPal .r i{flex:1 1 0;cursor:pointer}'
      +'.amPal .r i:hover{outline:2px solid #d8cdb8;outline-offset:-2px}'
      +'.amPal .f{border-top:1px solid #3a3228;margin-top:8px;padding-top:9px;display:flex;align-items:center;justify-content:space-between}'
      +'.amPal .w{position:relative;display:flex;align-items:center;gap:8px;cursor:pointer}'
      +'.amPal .w b{width:26px;height:26px;border-radius:50%;background:conic-gradient(#ef4444,#eab308,#22c55e,#06b6d4,#3b82f6,#a855f7,#ef4444);border:2px solid #d8cdb8;box-sizing:border-box}'
      +'.amPal .w input{position:absolute;inset:0;width:100%;height:100%;opacity:0;cursor:pointer;border:0;padding:0;margin:0}'
      +'.amPal .s{display:flex;align-items:center;gap:6px;border:1px solid #6b5a33;border-radius:0;padding:4px 9px;background:#232019;cursor:pointer;color:#d8cdb8;font:inherit}'
      +'.amPal .n{margin-top:8px;min-height:18px;font-weight:700}'
      +'.amPalHint{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:9001;direction:rtl;background:#141210;border:1px solid #b8934a;color:#d8cdb8;padding:7px 14px;font:13px system-ui,"Segoe UI",Arial,sans-serif}';
    document.head.appendChild(s);
  }
  function outside(e){ if(box&&!box.contains(e.target)) close(); }
  function esc(e){ if(e.key==='Escape'&&(box||samp)){ e.stopPropagation(); e.preventDefault(); close(); endSample(); } }
  function close(){
    if(box){ box.remove(); box=null; }
    document.removeEventListener('pointerdown',outside,true);
    if(!samp) document.removeEventListener('keydown',esc,true);
  }
  function pick(hex){ const o=opts; close(); if(o&&o.onPick) o.onPick(String(hex).toLowerCase()); }
  function place(a){
    const r=a?a.getBoundingClientRect():{left:innerWidth/2,right:innerWidth/2,top:80,bottom:80};
    const W=box.offsetWidth, H=box.offsetHeight;
    let x=r.right-W, y=r.bottom+4;
    if(y+H>innerHeight-6) y=Math.max(6,r.top-H-4);
    x=Math.max(6,Math.min(x,innerWidth-W-6));
    box.style.left=x+'px'; box.style.top=y+'px';
  }
  function open(anchor,o){
    close(); endSample(); css(); opts=o||{};
    const v=HEAD[opts.verb]?opts.verb:'add';
    box=document.createElement('div'); box.className='amPal';
    const h=document.createElement('div'); h.className='h'; h.textContent=HEAD[v];
    const x=document.createElement('span'); x.className='x'; x.textContent='✕'; x.title='סגירה'; x.onclick=close;
    h.appendChild(x); box.appendChild(h);
    const n=document.createElement('div'); n.className='n';
    for(const row of ROWS){
      const r=document.createElement('div'); r.className='r';
      for(const c of row){
        const i=document.createElement('i'); i.style.background='#'+c; i.dataset.c='#'+c.toLowerCase();
        i.onmouseenter=()=>{ n.textContent=SAY[v]; n.style.color='#'+c; };
        i.onclick=()=>pick('#'+c);
        r.appendChild(i);
      }
      box.appendChild(r);
    }
    const f=document.createElement('div'); f.className='f';
    const w=document.createElement('label'); w.className='w'; w.title='בוחר צבעים חופשי';
    w.appendChild(document.createElement('b')); w.appendChild(document.createTextNode('צבע חופשי'));
    const inp=document.createElement('input'); inp.type='color';
    inp.value=/^#[0-9a-f]{6}$/i.test(opts.current||'')?opts.current:'#0d47a1';
    inp.onchange=()=>pick(inp.value);
    w.appendChild(inp); f.appendChild(w);
    if(opts.sample){
      const s=document.createElement('button'); s.type='button'; s.className='s';
      s.innerHTML=EYE+'דגימה מהמודל'; s.title='לחיצה על נקודה במודל לוקחת את הגוון שלה';
      s.onclick=startSample; f.appendChild(s);
    }
    box.appendChild(f); box.appendChild(n);
    document.body.appendChild(box); place(anchor);
    setTimeout(()=>{ if(box) document.addEventListener('pointerdown',outside,true); },0);
    document.addEventListener('keydown',esc,true);
  }
  function startSample(){
    const o=opts; close(); samp=o;
    hint=document.createElement('div'); hint.className='amPalHint';
    hint.textContent='לחיצה על נקודה במודל לוקחת את הגוון שלה · Esc לביטול';
    document.body.appendChild(hint);
    o.sample.el.style.cursor='crosshair';
    o.sample.el.addEventListener('pointerdown',grab,true);
    document.addEventListener('keydown',esc,true);
  }
  function grab(e){
    if(!samp) return;
    if(e.pointerType==='touch'&&samp.sample.penOnly) return;      // a finger still turns the view
    e.stopImmediatePropagation(); e.preventDefault();
    const hex=samp.sample.at(e);
    if(!hex){ if(hint) hint.textContent='הלחיצה לא נחתה על המודל. אפשר ללחוץ שוב, או Esc לביטול.'; return; }
    const o=samp; endSample(); if(o.onPick) o.onPick(hex.toLowerCase());
  }
  function endSample(){
    if(!samp) return;
    samp.sample.el.style.cursor=''; samp.sample.el.removeEventListener('pointerdown',grab,true);
    if(hint){ hint.remove(); hint=null; }
    samp=null; if(!box) document.removeEventListener('keydown',esc,true);
  }
  // the colour of the SURFACE at a point: the texture itself, not the shaded pixel on screen
  const _cv=new WeakMap();
  function texHex(img,u,v,flipY){
    if(!img||!img.width) return null;
    let c=_cv.get(img);
    if(!c){ c=document.createElement('canvas'); c.width=img.width; c.height=img.height; c.getContext('2d').drawImage(img,0,0); _cv.set(img,c); }
    u=((u%1)+1)%1; v=((v%1)+1)%1;
    const x=Math.min(c.width-1,Math.floor(u*c.width)), y=Math.min(c.height-1,Math.floor((flipY?1-v:v)*c.height));
    const d=c.getContext('2d').getImageData(x,y,1,1).data;
    return hx(d[0],d[1],d[2]);
  }
  // without a texture: the pixel under the press, read in the frame that was just drawn
  function glHex(renderer,scene,camera,e){
    renderer.render(scene,camera);
    const r=renderer.domElement.getBoundingClientRect(), gl=renderer.getContext(), px=new Uint8Array(4);
    const x=Math.floor((e.clientX-r.left)/r.width*gl.drawingBufferWidth);
    const y=Math.floor((1-(e.clientY-r.top)/r.height)*gl.drawingBufferHeight);
    gl.readPixels(x,y,1,1,gl.RGBA,gl.UNSIGNED_BYTE,px);
    return hx(px[0],px[1],px[2]);
  }
  return {open,close,texHex,glHex,ROWS,isOpen:()=>!!box,isSampling:()=>!!samp};
})();
/*AM_PAL400_END*/
  // 400: the iPad's part of the board — where a sample is taken (a pencil or a finger tap), and what a new colour does
  function amPalSampleAt(e){ const r=el.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX-r.left)/r.width)*2-1,-((e.clientY-r.top)/r.height)*2+1),camera);
    const h=ray.intersectObject(mesh,false)[0]; if(!h) return null;
    if(h.uv&&tex&&tex.userData&&tex.userData.px){ const c=tex.userData.px(h.uv.x,h.uv.y); if(c) return c; }   // the picture lives on the card alone (amTexLoad)
    return (h.uv&&tex&&tex.image&&tex.image.width&&!(tex.userData&&tex.userData.px))?amPal.texHex(tex.image,h.uv.x,h.uv.y,tex.flipY):amPal.glHex(renderer,scene,camera,e); }
  function amPalOpen(anchor,verb,current,onPick){ amPal.open(anchor,{verb:verb,current:current,onPick:onPick,sample:{el:el,at:amPalSampleAt}}); }
  function amRecolor(kind,T,hex){ T.hex=hex; if(kind==='area'&&typeof amTraceSync==='function') amTraceSync();
    if(kind==='area'){ T.color=hex2rgb(hex); recolorAll(true); polyRebuild(); smRebuild(); }
    else if(kind==='cnt') resizeCnt(T);
    else if(kind==='len'){ for(const L of lines) if(L.t===T.id&&L.obj){ scene.remove(L.obj); L.obj=lineObj(L); L.obj.visible=!T.hid; scene.add(L.obj); } }
    else if(kind==='rul') rulRebuild();
    else if(kind==='tag') tagRebuild();
    else if(kind==='vol'){ volRimBuild(); volChips(); volLayerChips(); volColSync(); volSmSoon(); }
    buildChips(); markUnexported(true); invalidate(); }
  // every layer's dot is its colour control (400: "תעשה שאפשר לשנות לכולם")
  function amPalSw(sw,kind,T){ sw.title='שינוי צבע השכבה'; sw.style.cursor='pointer';
    sw.onclick=ev=>{ ev.stopPropagation(); amPalOpen(sw,'recolor',T.hex,hex=>amRecolor(kind,T,hex)); }; }
  $('typeColor').onchange=e=>{const hex=e.target.value;
    const name=amAreaName(), k=types.findIndex(T=>T.park);
    if(k>=0){const T=types[k]; T.park=false; T.name=name; T.hex=hex; T.color=hex2rgb(hex); recolorAll(); activateT(k);}
    else {mkType(name,hex);activateT(types.length-1);}
    setMode('add');markUnexported(true);
    amInvite(document.querySelector('#chipsA .chip.on input'));};   // 453
  $('cntColor').onchange=e=>{const hex=e.target.value;
    mkCntType('',hex);activateC(cntTypes.length-1);markUnexported(true);
    amInvite(document.querySelector('#chipsC .chip.on input'));};   // 453
  $('tagColor').onchange=e=>{const hex=e.target.value;
    mkTagType('',hex);activateG(tagTypes.length-1);markUnexported(true);
    amInvite(document.querySelector('#chipsG .chip.on input'));};   // 453
  $('rulColor').onchange=e=>{const hex=e.target.value;
    mkRulType('',hex);activateR(rulTypes.length-1);markUnexported(true);
    amInvite(document.querySelector('#chipsR .chip.on input'));};   // 453
  $('lenColor').onchange=e=>{const hex=e.target.value;
    mkLenType('',hex);activateL(lenTypes.length-1);markUnexported(true);
    amInvite(document.querySelector('#chipsL .chip.on input'));};   // 453

  // the add buttons open the board (400); its wheel holds the browser's picker
  function amPalAdd(B,id){ const I=document.getElementById(id);
    amPalOpen(B,'add',I.value,hex=>{ I.value=hex; I.onchange({target:I}); }); }
  $('addType').onclick=e=>amPalAdd(e.currentTarget,'typeColor');
  $('addCnt').onclick=e=>amPalAdd(e.currentTarget,'cntColor');
  $('addLen').onclick=e=>amPalAdd(e.currentTarget,'lenColor');
  $('addRul').onclick=e=>amPalAdd(e.currentTarget,'rulColor');
  $('addTag').onclick=e=>amPalAdd(e.currentTarget,'tagColor');
  fit(); amParkIdle(); buildChips(); syncKindUI(); recolorAll(); updateHB();
  if($('fit')) $('fit').onclick=()=>fit();      // 361: מרכוז, as in the report screen
  // 361 (Eli: "א"): the iPad has no wheel, and five fingers belong to the system — so the
  // walk is two buttons. Held, each walks toward (or away from) the middle of the screen, a
  // quarter of the wheel's step every 50 ms; the zoom stays, and walls are passed through.
  // 362: the held walk keeps its own pace (2% every 50 ms, as 361 had it) — the wheel's step
  // shrank to a tenth, and a button held that slowly would barely move
  const AM_HOLD_STEP=0.02;
  for(const [id,f] of [['walkF',1],['walkB',-1]]){ const b=$(id); if(!b) continue;
    let tm=0; const stop=()=>{ clearInterval(tm); tm=0; };
    b.addEventListener('pointerdown',e=>{ e.preventDefault(); stop();
      const r=el.getBoundingClientRect(), mid={clientX:r.left+r.width/2,clientY:r.top+r.height/2};
      amWalk(mid,f*AM_HOLD_STEP); tm=setInterval(()=>amWalk(mid,f*AM_HOLD_STEP),50); });
    for(const ev of ['pointerup','pointercancel','pointerleave']) b.addEventListener(ev,stop); }

  /* ---- sheet application (decision 42): one function, two callers — the sheet
     embedded in the file at boot, and a sheet the user loads from Files (slice 2).
     Field-for-field mirror of the desktop loadSheet — one engine, one meaning.
     Throws on mismatch, reporting the measured numbers (decision 35). ---- */
  // ---- the layout is a cache; the identity is (face, child) — decision 85 --------------
  // Same translator as the editor, in the same words: a flat sub-face index means something
  // only together with the counts it was written against, and the sheet carries those
  // counts. The file alone decides — no history, no server, no memory of another device.
  const AM_SHEET_READER = 15;  // 1312: a polygon laid on the model — a minus that adds (op.add) · 721: a stroke cut by a display crop (op.k) · 640: a tag names several photos (imgs) · 651ב: a minus among a layer's acts · 677: a learned layer's probabilities a sub-face (probS) ·  // 644: the volume marking, carried (volMark) · 433: one brush, a level per layer · 571: Ada's acts and their records   // 1 = marks only; 2 = membranes; 3 = the ruler (251); 5 = tags (332); 6 = the smooth line (335); 7 = levels 11-20 (382)
  amSSet(am.s||1);   // 746: the work's s rides in the package (none: 1) — set as it opens, before a number is drawn
  amAccShow(am.acc);   // 885: the accuracy line of the applied control-point fit (none: no line — a work opened after one clears it)
  const AM_SUB_SCHEME = (am.subScheme===2)?2:1;   // 539: 1 — one k; 2 — a target size, k_f = sqrt(cnt) (the work says which)
  function amB64u8(b){ const t=atob(b), a=new Uint8Array(t.length);
    for(let i=0;i<t.length;i++) a[i]=t.charCodeAt(i); return a; }
  function dec(b64){const bin=atob(b64),len=bin.length,u=new Uint8Array(len);for(let i=0;i<len;i++)u[i]=bin.charCodeAt(i);return u.buffer;}   // 349: the shared amRemap reads the sheet layout with it
  function amRemap(j){
    const sch=(typeof j.subScheme==='number')?j.subScheme:AM_SUB_SCHEME;
    if(sch!==AM_SUB_SCHEME) return {ok:false,why:(sch===1||sch===2)
      ? 'הגיליון נכתב לפריסת תת-פאות אחרת (סכימה '+sch+') מזו של המודל הפתוח (סכימה '+AM_SUB_SCHEME+').'   // 539
      : 'סדר תת-הפאות בקובץ (סכימה '+sch+') אינו מוכר לתוכנה הזאת.'};
    const oldK=(typeof j.subdiv==='number')?j.subdiv:SUBK;
    if(oldK!==SUBK) return {ok:false,why:'דקוּת הסימון בקובץ ('+oldK+') שונה מזו של המודל הפתוח ('+SUBK+').'};
    const oSPF=oldK*oldK;
    let oCnt=null;
    try{ oCnt=j.cnt?new Uint8Array(dec(j.cnt)):null; }catch(e){ return {ok:false,why:'פריסת הגיליון פגומה.'}; }
    let oFo=(typeof j.Fo==='number')?j.Fo:FO;
    if(oCnt&&oCnt.length!==oFo) return {ok:false,why:'פריסת הגיליון אינה תואמת למספר הפאות.'};
    // A DELETED membrane makes the mesh shorter than the sheet that was written
    // over it. The scanned faces are still a prefix, so the marks on them are still
    // valid; what was marked on the patch goes with the patch. Truncate, and count
    // what fell off so it can be said out loud rather than vanish.
    let cutSub=0;
    if(oFo>FO){
      for(let fo=FO;fo<oFo;fo++) cutSub+=(oCnt?oCnt[fo]:oSPF);
      oFo=FO;
    }
    // Faces the sheet never knew about are the membranes appended since (decision
    // 132). They carry no marks, and they take the CURRENT layout so the translator
    // maps them to themselves.
    const oOFF=new Uint32Array(FO+1);
    for(let fo=0;fo<FO;fo++)
      oOFF[fo+1]=oOFF[fo]+(fo>=oFo ? (OFF[fo+1]-OFF[fo]) : (oCnt?oCnt[fo]:oSPF));
    let same=true;
    for(let fo=0;fo<=FO;fo++) if(oOFF[fo]!==OFF[fo]){same=false;break;}
    if(same) return {ok:true,same:true,oOFF:oOFF,oFo:oFo,cutSub:cutSub};
    for(let fo=0;fo<FO;fo++){
      const oc=oOFF[fo+1]-oOFF[fo], nc=OFF[fo+1]-OFF[fo];
      // growth only, by the user's decision for this version: a face may gain children, never
      // lose them. Folding k^2 back into one would have to decide all-or-nothing, and that
      // changes the measured area — refused out loud instead.
      if(nc<oc) return {ok:false,why:'הפריסה החדשה גסה מזו של הגיליון — סימון היה נאלץ להתקפל.'};
      if(nc!==oc&&oc!==1) return {ok:false,why:'פאה שינתה רזולוציה שלא בהתפצלות של שלם.'};
    }
    return {ok:true,same:false,oOFF:oOFF,oFo:oFo,cutSub:cutSub};
  }
  function amFaceOf(m,s){       // which original face an OLD flat index belongs to
    const o=m.oOFF; let lo=0,hi=FO-1;
    if(s<0||s>=o[FO]) return -1;
    while(lo<hi){const mid=(lo+hi+1)>>1; if(o[mid]<=s)lo=mid; else hi=mid-1;}
    return lo;
  }
  function amEach(m,s,fn){      // every NEW sub-face that carries old index s
    const fo=amFaceOf(m,s); if(fo<0) return false;
    const oc=m.oOFF[fo+1]-m.oOFF[fo], nc=OFF[fo+1]-OFF[fo];
    if(nc===oc){ fn(OFF[fo]+(s-m.oOFF[fo])); return true; }
    for(let t=OFF[fo];t<OFF[fo+1];t++) fn(t);   // 1 -> k^2: the whole face was marked
    return true;
  }
  function amFracOld(pairs,m){
    const sig=new Float64Array(FO);
    for(const pr of pairs){ if(pr[1]!==1) continue;
      const fo=amFaceOf(m,pr[0]); if(fo>=0) sig[fo]+=1/(m.oOFF[fo+1]-m.oOFF[fo]); }
    return sig;
  }
  function amFracNew(M){
    const sig=new Float64Array(FO);
    for(let s=0;s<N;s++) if(M[s]===1){ const fo=FACEOF[s]; sig[fo]+=1/(OFF[fo+1]-OFF[fo]); }
    return sig;
  }
  function amFirstGap(a,b){
    for(let fo=0;fo<FO;fo++) if(Math.abs(a[fo]-b[fo])>1e-9) return fo;
    return -1;
  }
  function applySheet(sh){
    if(typeof amLaterDrop==='function') amLaterDrop();   // fix-cutbrush: strokes that waited for the cut were drawn on the work this sheet replaces
    if(amCutBusy()){ amCutPark(amCutCancel(true)); setTimeout(()=>{ if(!amCutBusy()) amMarkSoon(); },0); }   // 555: another sheet stops the cut; it starts again after · 741: what waited, waits for that one
    const _need=(sh&&typeof sh.minReader==='number')?sh.minReader:1;
    if(_need>AM_SHEET_READER)
      throw new Error('\u05d4\u05d2\u05d9\u05dc\u05d9\u05d5\u05df \u05e0\u05db\u05ea\u05d1 \u05d1\u05d2\u05e8\u05e1\u05d4 \u05d7\u05d3\u05e9\u05d4 \u05d9\u05d5\u05ea\u05e8 \u05e9\u05dc \u05d4\u05ea\u05d5\u05db\u05e0\u05d4. \u05e2\u05d3\u05db\u05df \u05d0\u05ea \u05d4\u05e6\u05e4\u05d9\u05d9\u05df.');
    if(!sh||!(sh._sheet||sh._work)) throw new Error('הקובץ אינו גיליון של התוכנה.');
    sh=amDesignIn(sh);   // 719: a sheet from before 719 — its 60% layers open with no design (the measurement screen's reading)
    if(sh.Fo!==FO)
      throw new Error('הגיליון אינו תואם לעבודה הפתוחה — בגיליון '+sh.Fo
                      +' פאות, כאן '+FO+'.');
    // OLD -> TRANSFORM -> VALIDATE -> COMMIT, exactly as in the editor: the transfer is
    // rehearsed on a copy and checked per face before a single mark is installed.
    const MAP=amRemap(sh);
    if(!MAP.ok) throw new Error('אי אפשר לטעון את הסימונים: '+MAP.why+'\nהעבודה לא שונתה.');
    if(MAP.same && sh.Nsub!==N)
      throw new Error('הגיליון מצהיר על פריסה זהה אך על '+sh.Nsub+' תת-פאות במקום '+N+'.');
    if(!MAP.same){
      for(const src of (sh.types&&sh.types.length?sh.types:[sh])){
        const tmp=new Int8Array(N);
        for(const pr of (src.manual||[])) amEach(MAP,pr[0],t=>{tmp[t]=pr[1];});
        const bad=amFirstGap(amFracOld(src.manual||[],MAP), amFracNew(tmp));
        if(bad>=0) throw new Error('בדיקת השלמות נכשלה בהעברת הסימונים (פאה '+bad+').\n'+
                                   'הפעולה בוטלה והעבודה לא שונתה.');
      }
    }
    MEMBRANES = Array.isArray(sh.membranes) ? sh.membranes : [];
    VOL_LAYERS = Array.isArray(sh.volLayers) ? sh.volLayers : [];
    amCropsSet(sh.viewCrops);   // 721: the work's display crops — kept, and written back with the sheet
    VOL_MARK = (sh.volMark && typeof sh.volMark === 'object') ? sh.volMark : null;      // 644: carried, as it came
    AM_XP = (typeof sh._xp === 'string') ? sh._xp : null;     // 1069 (7א): the export point, carried as it came
    for(const L of [...lines]) delLine(L);
    for(const m of [...xmarks]) delX(m);
    lenTypes.length=0; activeL=-1;
    cntTypes.length=0; activeC=-1;
    types.length=1; activeT=0;
    const T0=types[0]; T0.manual.fill(0); T0.faceThr=null; T0.prob=prob; T0.hasProb=false;
    T0.name='שטח 1'; T0.hex='#38b000'; T0.color=hex2rgb(T0.hex); T0.hid=false;
    roi.fill(0);roiCount=0;
    for(const fo of (sh.roiPainted||sh.roiFaces||[])) if(fo<FO)
      for(let t=OFF[fo];t<OFF[fo+1];t++){ if(!roi[t]){roi[t]=1;roiCount++;} }
    amOrangeUI();   // 716: the wheel follows the sheet's orange zone
    const desLv=(typeof sh.designLevel==='number')?sh.designLevel:0;
    const loadT=(T,src)=>{
      T.am=(src.am===AM_POLY)?AM_POLY:AM_BRUSH; T.sm=Math.max(0,Math.min(SM_MAXLEVEL,Math.round(+src.sm||0)));   // 433: the layer's smoothing level   // an older sheet is a brush layer
      if(src.name!==undefined)T.name=src.name;
      if(src.color){T.hex=src.color;T.color=hex2rgb(src.color);}
      if(typeof src.thr==='number')T.thr=src.thr;
      if(typeof src.op==='number')T.op=src.op;
      T.design=Math.max(0,Math.min(1,(typeof src.design==='number')?src.design:desLv));   // 719: the layer's design, read back
      if(!T.designU)T.designU={value:T.design}; T.designU.value=T.design;
      T.hid=(src.hid===true); T.repHid=(src.repHid===true);    // 328: the report's own eye, kept
      for(const pr of (src.manual||[])) amEach(MAP,pr[0],t=>{T.manual[t]=pr[1];});
      // 324: the strokes and the grows come back in their order; a sheet from before them has
      // its marks as one face-level act, so a new eraser stroke cuts into them smoothly too
      T.ops=[];
      if(Array.isArray(src.ops)){ for(const o of src.ops){   // 571: each act with its source (amOpSrc)
          if(o&&o.t==='balls'&&Array.isArray(o.c)&&o.c.length) T.ops.push(amCropKSet(amOpSrc({t:'balls',r:(+o.r>0)?+o.r:0.1,s:(o.s<0)?-1:1,c:o.c.slice()},o),o.k));   // 721: with its crops
          else if(o&&o.t==='faces'&&Array.isArray(o.f)){ const m=new Map();
            o.f.forEach((f,i)=>amEach(MAP,f,t=>m.set(t,(o.v&&o.v[i]<0)?-1:1))); if(m.size) T.ops.push(amOpSrc({t:'faces',m:m},o)); }
          else if(o&&o.t==='minus'){ const mo=amMinusIn(MAP,o); if(mo) T.ops.push(amOpSrc(mo,o)); } } }   // 651ב
      else { const m=new Map(); for(let t=0;t<N;t++) if(T.manual[t]!==0) m.set(t,T.manual[t]); if(m.size) T.ops.push({t:'faces',m:m}); }
      if((src.faceThr||[]).length){T.faceThr=new Float32Array(N).fill(NaN);
        for(const pr of src.faceThr) amEach(MAP,pr[0],t=>{T.faceThr[t]=pr[1];});}
      if(src.hasProb&&typeof src.probS==='string'){          // 677: a sub-face each (675ב)
        if(!T.prob||(T.prob===prob&&T!==types[0]))T.prob=new Float32Array(N);
        if(amProbSIn(src.probS,T.prob)) T.hasProb=true; }
      else if(src.hasProb&&src.prob&&src.prob.length===FO){
        if(!T.prob||(T.prob===prob&&T!==types[0]))T.prob=new Float32Array(N);
        for(let fo=0;fo<FO;fo++){ const v=amProbOld(src.prob[fo]); for(let t=OFF[fo];t<OFF[fo+1];t++) T.prob[t]=v; }   // 706א: on the sheet's grid, each on the side it stood
        T.hasProb=true;}
    };
    amProvIn(sh);                                         // 571: Ada's records, before the acts that point at them
    if(Array.isArray(sh.types)&&sh.types.length){          // v3 sheet: full multi-type state
      loadT(T0,sh.types[0]); if(sh.types[0].id)T0.id=sh.types[0].id;
      for(let i=1;i<sh.types.length;i++){const T=mkType('','#0d47a1');loadT(T,sh.types[i]);
        if(sh.types[i].id)T.id=sh.types[i].id;}
    } else {                                               // legacy sheet: single type
      loadT(T0,{name:'שטח 1',thr:(typeof sh.globalThreshold==='number')?sh.globalThreshold:T0.thr,
                manual:sh.manual,faceThr:sh.faceThr,hasProb:sh.hasProb,prob:sh.prob});
    }
    rulTypes.length=0; activeR=-1; rulPts.length=0; rulSegs.length=0; rulLast=null;
    polys.length=0; curPoly=null; pSeq=0; SMR.length=0; smSel=null; smTs.clear(); polyRebuild();
    rulRebuild();
    for(const src of (sh.rulTypes||[])){const T=mkRulType(src.name||'',src.color||'#b8934a');
      if(src.id)T.id=src.id; if(typeof src.op==='number')T.op=src.op; T.hid=(src.hid===true); T.repHid=(src.repHid===true);
      if(typeof src.design==='number')T.design=src.design;
      if(typeof src.w==='number')T.w=amRulWOf({w:src.w});}
    for(const src of (sh.rulerPts||[])){const q=src.p||[];
      rulPts.push({id:src.id,t:src.t,x:q[0],y:q[1],z:q[2]});
      if(src.id>rpSeq) rpSeq=src.id;}
    for(const src of (sh.rulerSegs||[])) rulSegs.push({t:src.t,a:src.a,b:src.b});
    // 335: each layer's smooth marking — its whole and held-out sub-faces through the same map,
    // its strokes' balls as they are, and the line asked again; then the regions the sheet names,
    // found again in that marking (a sheet from before 335 marks whole sub-faces only)
    // 433: one brush. A sheet from before it (reader 7 and below) kept the smoothed tool's marking apart
    // (smoothOps: its whole and held-out sub-faces and its strokes; before 335 only the regions'
    // faces). It joins the layer's brush marking once, here — a sub-face both tools marked is one
    // mark and counts once — and the layer takes the level of its largest smoothed region.
    smTs.clear(); SMR.length=0;
    if(!(_need>=8)){
      const lvAt=new Map(), opsAt=new Map();
      for(const src of (sh.smooths||[])){ if(!src||!src.at) continue; const n=(src.faces||[]).length, L=lvAt.get(src.at);
        if(!L||n>L[1]) lvAt.set(src.at,[Math.max(0,Math.min(SM_MAXLEVEL,Math.round(+src.level||0))),n]); }
      for(const src of (sh.smoothOps||[])) if(src&&src.at) opsAt.set(src.at,src);
      for(const T of types){ const O=opsAt.get(T.id), L=lvAt.get(T.id); if(!O&&!L) continue;
        const X=new Set(); if(O) for(const f of (O.X||[])) amEach(MAP,f,q=>X.add(q));
        const add=q=>{ if(!X.has(q)) T.manual[q]=1; };
        if(O){ for(const f of (O.S||[])) amEach(MAP,f,add);
          if(!T.ops) T.ops=[];
          for(const o of (O.ops||[])) if(o&&o.t==='balls'&&Array.isArray(o.c)&&o.c.length)
            T.ops.push({t:'balls', r:(+o.r>0)?+o.r:0.1, s:(o.s<0)?-1:1, c:o.c.map(Number)}); }
        else for(const src of (sh.smooths||[])) if(src&&src.at===T.id) for(const f of (src.faces||[])) amEach(MAP,f,add);
        if(L) T.sm=L[0];
        amSOf(T); amMarkFull(T); T._smSig=null; } }
    for(const T of types) T._smSig=null;
    smSyncNow();
    for(const src of (sh.polygons||[])){
      const P={id:src.id||(++pSeq),at:src.at,pts:(src.pts||[]).map(q=>q.slice()),area:0};
      if(src.id&&src.id>pSeq) pSeq=src.id;
      polyRecompute(P); polys.push(P);}
    if(polys.length) polyRebuild();
    if(rulTypes.length){activeR=0; rulRebuild();}
    for(const src of (sh.lenTypes||[])){const T=mkLenType(src.name||'',src.color||'#eab308');if(src.id)T.id=src.id;
      if(typeof src.op==='number')T.op=src.op; T.hid=(src.hid===true); T.repHid=(src.repHid===true);
      if(typeof src.design==='number'){T.design=src.design;T.designU.value=src.design;}}   // 719
    for(const src of (sh.lengths||[])){
      const L={t:src.t,pts:src.pts.slice(),fit:src.fit||null,
        len:(src.fit&&typeof src.fit.length_m==='number')?src.fit.length_m:lineLen(src.pts),
        w:src.w||0.008,obj:null};  // a measured stroke keeps its truth on the iPad too
      addLine(L);}
    for(const src of (sh.cntTypes||[])){const T=mkCntType(src.name||'',src.color||'#c71f37');if(src.id)T.id=src.id;
      if(typeof src.size==='number')T.size=src.size;
      if(typeof src.op==='number')T.op=src.op; T.hid=(src.hid===true); T.repHid=(src.repHid===true);
      if(typeof src.design==='number'){T.design=src.design;if(T.designU)T.designU.value=src.design;}}   // 719
    for(const src of (sh.counters||[])){const pts=src.pts||[];
      for(let i=0;i+2<pts.length;i+=3) addX({t:src.t,p:[pts[i],pts[i+1],pts[i+2]],obj:null});}
    if(cntTypes.length)activeC=0;
    // 332: the tags, and the photos a sheet brought along (from the computer's package, or
    // an exported sheet loaded back) — into the device's own store
    tagTypes.length=0; tags.length=0; activeG=-1; gSeq=0;
    if(sh.tagImgs&&typeof sh.tagImgs==='object')
      for(const [n,v] of Object.entries(sh.tagImgs)) if(typeof v==='string'&&/^[A-Za-z0-9_-]{1,64}[.]jpg$/.test(n)){ TAG_IMG.set(n,v); imgPut(n,v); }
    for(const src of (Array.isArray(sh.tagTypes)?sh.tagTypes:[])){const T=mkTagType(src.name||'',src.color||'#7dd3fc');
      if(src.id)T.id=src.id; T.hid=(src.hid===true); T.repHid=(src.repHid===true);}
    for(const src of (Array.isArray(sh.tags)?sh.tags:[])){
      if(!src||!Array.isArray(src.p)||src.p.length!==3||!tagTypes.some(T=>T.id===src.t)) continue;
      tags.push({id:src.id||amTagId(),t:src.t,p:src.p.map(Number),nrm:Array.isArray(src.nrm)?src.nrm.map(Number):null,
                 title:String(src.title||''),text:String(src.text||''),imgs:amTagImgsOf(src)});}   // 640: `img` of an older sheet — a list of one
    if(tagTypes.length)activeG=0;
    tagRebuild();
    areaTool=(types[activeT]&&types[activeT].am===AM_POLY)?AM_POLY:AM_BRUSH;   // 10
    if(lenTypes.length)activeL=0;
    $('thr').value=Math.round(types[0].thr*1000);
    $('thrV').textContent=types[0].thr.toFixed(3);
    amLabIn(sh); polyRebuild(); smRebuild(); rulRebuild();   // 355: each layer's label switch
    undoStack.length=0;redoStack.length=0;updateHB();  // loaded state is the new baseline
    amParkIdle(); syncKindUI();
    buildChips();
    recolorAll();
  }
  if(sheet){
    try{applySheet(sheet);}
    catch(ex){amTell('הגיליון שבקובץ העבודה לא נטען:\n'+ex.message+'\nהמודל נפתח בלי סימונים.');}
  }

  /* ---- 327: the recovery copy of THIS work, offered back when it differs ----
     compared without the moment it was written: a copy of exactly what loaded is not news */
  // 751 (6): what an earlier opening kept aside — read before this one, offered after its own copy
  async function amAsideOffer(list){
    for(const it of (list||[]).slice().reverse()){
      const when=new Date(it.t).toLocaleString('he-IL');
      const v=await amAsk('בפתיחה קודמת עותק של העבודה הזאת לא שוחזר, והוא נשמר בצד (נשמר '+when+').\nשחזור מחליף את מה שעל המסך.',
                          [{t:'לשחזר',v:'restore',primary:true},{t:'לא עכשיו',v:'later'},{t:'למחוק את העותק',v:'drop'}],'later');
      if(v==='restore'){
        try{ applySheet(it.sheet); markUnexported(true); await asideDrop(it); }
        catch(ex){ amTell('השחזור נכשל:\n'+((ex&&ex.message)||ex)+'\nהעותק נשאר בצד, ויוצע שוב בפתיחה הבאה.'); }
        return;
      }
      if(v==='drop') await asideDrop(it);
    }
  }
  dbReady.then(()=>Promise.all([snapRead(),asideRead()])).then(async ([sn,aside])=>{
    try{ await (async()=>{
      if(!sn||!sn.sheet) return;
      // 494 (3): compared without the derived fields too — a copy written before 494 carries them, and is the same work
      const bare=o=>{ const c=Object.assign({},o); for(const k of ['saved','repairFaces','areaM2','unionM2','typeAreas','lenTotals','cntTotals']) delete c[k]; return JSON.stringify(c); };
      let same=false; try{ same=bare(amDesignIn(sn.sheet))===bare(getSheet(false)); }catch(_){}   // 719: read as applySheet reads it
      if(same) return;
      const when=new Date(sn.t).toLocaleString('he-IL');
      if(await amAsk('נמצא עותק של העבודה הזאת מהביקור הקודם, עם שינויים שלא יוצאו לגיליון (נשמר '+when+').',
                     [{t:'לשחזר',v:true,primary:true},{t:'לא לשחזר',v:false}],false)){
        try{ applySheet(sn.sheet); markUnexported(true); }
        catch(ex){ const why=(ex&&ex.message)||String(ex), kept=await asideKeep(sn,why);   // 751 (6): aside, before the next change writes over it
          amTell('השחזור נכשל:\n'+why+'\n'+(kept?'העותק נשמר בצד, ויוצע שוב בפתיחה הבאה של העבודה.'
                                                    :'לא היה אפשר לשמור את העותק בצד; אם תמשיך לעבוד, הוא יוחלף.')); }
      } else snapDrop();
    })(); await amAsideOffer(aside); } finally { amSnapOn=true; }
  });

  /* second work (the coordinator 25/12): before the page is loaded again for another work, this one's recovery copy under its
     own name, written and read back. Taken once nothing is on its way into the sheet — no cut running or asked for, no stroke
     under the hand, none kept for the cut's end (amLater), no samples waiting — so a stroke drawn during the cut is in it.
     A change made while the copy was written (the counter amChg): written again. No copy is written when the work holds
     nothing the export does not (no ⚠), or when its own restore question was not answered yet (the copy there is kept) */
  function amIdleNow(){
    return !((typeof amCutJob!=='undefined'&&amCutJob)||(typeof amMarkTimer!=='undefined'&&amMarkTimer)
      ||(typeof amLive!=='undefined'&&amLive)||(typeof amLater!=='undefined'&&(amLater.length||amLaterRec||amLaterNow))
      ||(typeof amPendQ!=='undefined'&&amPendQ.length));
  }
  function amIdleWait(ms){
    return new Promise(res=>{ const t0=Date.now(); (function w(){ if(amIdleNow()) return res(true);
      if(Date.now()-t0>ms) return res(false); setTimeout(w,60); })(); });
  }
  async function amHandover(){
    if(!amSnapOn) return {ok:true,copy:'none',why:'the restore question'};
    if(!/⚠/.test($('mExport').textContent)) return {ok:true,copy:'none',why:'exported'};
    for(let i=0;i<4;i++){
      if(!await amIdleWait(180000)) return {ok:false,why:'busy'};
      clearTimeout(amSnapT);
      const c0=amChg; let s;
      try{ s=getSheet(false); }catch(ex){ return {ok:false,why:String((ex&&ex.message)||ex)}; }
      if(!await SNAP_AT.putw(s,AM_KEY)) return {ok:false,why:'write'};
      if(amChg===c0&&amIdleNow()) return {ok:true,copy:'written',key:AM_KEY,tries:i+1};
    }
    return {ok:false,why:'moving'};
  }
  /* exposed for the sheet-import path and the smoke harness — not a public API */
  window.__am={N,FO,types,lenTypes,lines,roi,prob,area,getSheet,applySheet,paintAt,growAt,handover:amHandover,
    autoComplete,beginH,commitH,undo,redo,setMode:setMode,isRepair,isType,fit,
    mkType,mkLenType,activateT,activateL,
    cam:()=>({p:[camera.position.x,camera.position.y,camera.position.z], t:[target.x,target.y,target.z]}),
    rip:()=>(typeof amAdaRipples!=='undefined'?amAdaRipples.length:-1)};   // 834: the QA counts the ripples   // 814: the QA reads the view
}

