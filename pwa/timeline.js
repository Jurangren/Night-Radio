// The horizontal scale is station time. Only the decorative amplitude is stylized;
// the boundaries and gaps always use the actual broadcast intervals.
function createTimeline({ $, api, esc }) {
  const rail = $('#rail'), cards = $('#dayList'), art = $('#dayArt'), day = $('#day');
  const DAY = 86400;
  let seq = 0, data, songs = [], span = DAY, left = 0, selected = 0, pointed = -2;
  let artworkTimer, previewTimer, hoverTime = null, follow = true, listStart = -1;
  const covers = new Map();
  const clamp = (n,min,max)=>Math.max(min,Math.min(max,n));
  const stamp = (time,short=false)=>{
    const t = Math.max(0,Math.floor(time));
    return [Math.floor(t/3600),Math.floor(t/60)%60,t%60].slice(0,short?2:3).map(n=>String(n).padStart(2,'0')).join(':');
  };
  function localDay(date = new Date()) {
    return [date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
  }
  function fetchArt(rows) {
    const ids = [...new Set(rows.map(s=>s.song_id).filter(id=>id && !covers.has(id)))];
    if (!ids.length) return;
    const batch = api('/api/covers?ids='+encodeURIComponent(ids.join(','))).catch(()=>({}));
    for (const id of ids) {
      if (covers.size>=400) covers.delete(covers.keys().next().value);
      covers.set(id,batch.then(r=>r[id]?.cover || ''));
    }
  }
  const percent = t=>100*(t-left)/span;
  const indexAt = t=>songs.findLastIndex(s=>s.start<=t && t<s.end);
  function waveform() {
    const width=rail.clientWidth;
    if (!width) return;
    const paths=[];
    // Subdivide wide tracks when zoomed, without filling silent time with fake songs.
    for (const [i,s] of songs.entries()) {
      if (s.end<=left || s.start>=left+span) continue;
      const start=percent(s.start)*width/100, size=(s.end-s.start)*width/span;
      const count=Math.max(1,Math.round(size/4.2));
      const spacing=size/count;
      let d='';
      for (let j=0;j<count;j++) {
        const x=start+spacing*(j+.5);
        const seed=i*21.61+j*13.75;
        const envelope=.55+.19*Math.sin(x*.048)+.12*Math.cos(x*.115)+.14*Math.sin(x*.014);
        const peak=4+Math.max(0,envelope)*(28+54*Math.abs(Math.sin(seed+1.7)));
        d+=`M${x.toFixed(2)},0V-${peak.toFixed(1)}`;
      }
      paths.push(`<path data-index="${i}" stroke-width="${clamp(spacing*.65,1,3.8).toFixed(2)}" d="${d}"/>`);
    }
    $('#segments').innerHTML=`<svg viewBox="0 -92 ${width} 154" preserveAspectRatio="none" width="100%" height="100%">
      <defs><linearGradient gradientUnits="userSpaceOnUse" id="spectrum" x1="0" x2="${width}">
        <stop stop-color="#5de0f7"/><stop offset=".24" stop-color="#6ebaff"/><stop offset=".42" stop-color="#9187ff"/><stop offset=".57" stop-color="#cb92ff"/><stop offset=".76" stop-color="#fc92cb"/><stop offset=".91" stop-color="#ffc18f"/><stop offset="1" stop-color="#ff91b2"/>
      </linearGradient></defs>
      <g id="airwave" stroke="url(#spectrum)" stroke-linecap="round">${paths.join('')}</g>
      <use href="#airwave" transform="scale(1,-.74)" opacity=".45"/>
    </svg>`;
    if(pointed>=0) $(`#segments [data-index="${pointed}"]`)?.classList.add('active');
  }
  function paint() {
    const step = span===DAY ? 3600 : span===21600 ? 1800 : 300;
    const stride = Math.ceil(62*span/step/Math.max(1,rail.clientWidth));
    const interval=[1,2,3,4,6,8,12].find(n=>n>=stride) || 12;
    let ticks='';
    for(let t=Math.ceil(left/step)*step;t<=left+span;t+=step) {
      const x=percent(t);
      const label=(t/step)%interval===0 && (1-x/100)*rail.clientWidth>=36;
      ticks+=`<span style="left:${x}%" class="${label?'major':''}">${label?`<b>${stamp(t,true)}</b>`:''}</span>`;
    }
    $('#ticks').innerHTML = ticks;
    waveform();
  }
  function showArt(song) {
    clearTimeout(artworkTimer);
    if (!song) {art.hidden=true;return;}
    artworkTimer=setTimeout(async()=>{
      fetchArt([song]);
      const url=await covers.get(song.song_id);
      if (song!==songs[pointed]) return;
      if (!url) { art.hidden=true;return; }
      if (!art.hidden && art.getAttribute('src')===url) return;
      const next=new Image();next.src=url;
      try { await next.decode(); }
      catch { if (song===songs[pointed]) art.hidden=true;return; }
      if (song!==songs[pointed]) return;
      art.src=url;art.hidden=false;
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
        art.animate([{opacity:.4,transform:'scale(.97)'},{opacity:1,transform:'none'}],{duration:290,easing:'ease-out'});
      }
    },hoverTime===null?0:55);
  }
  function preview(t) {
    if(!data) return;
    const i=indexAt(t), song=songs[i];
    const x=clamp(percent(t),0,100);
    const cursor=$('#cursor');
    cursor.style.left = x+'%';
    $('#cursor time').textContent=stamp(t);
    $('#cursor time').style.setProperty('--shift',`${clamp(44-x*rail.clientWidth/100,0,44)-clamp(44-(100-x)*rail.clientWidth/100,0,44)}px`);
    rail.setAttribute('aria-valuenow',String(Math.floor(t)));
    rail.setAttribute('aria-valuetext',stamp(t)+' '+(song?.song_name || '无记录'));
    $('#hoverTime').textContent=song ? `${stamp(song.start)} — ${song.live?'现在':stamp(song.end)}${song.estimated?' · 结束时间估算':''}` : stamp(t);
    if (pointed===i) return;
    $('#segments .active')?.classList.remove('active');
    $(`#segments [data-index="${i}"]`)?.classList.add('active');
    pointed=i;
    $('#axisState').textContent=song?.live?'正在播出':song?'播出回顾':'未播出';
    $('.axis-status').classList.toggle('is-live',!!song?.live);
    $('#axisIndex').textContent=song?`№ ${String(i+1).padStart(3,'0')}`:'';
    $('#hoverName').textContent=song?.song_name || (songs.length ? '此时没有播出记录' : '这一天还没有播出记录');
    $('#hoverBy').textContent=song ? [song.artist,song.album].filter(Boolean).join(' · ') : songs.length?'将光标移到彩色波段查看曲目':'换个日期，听听那天的故事';
    $('#hoverName').title=$('#hoverName').textContent;
    const len=Math.floor(Number(song?.duration)||0);
    $('#axisLength').textContent=len ? `时长 ${Math.floor(len/60)}:${String(len%60).padStart(2,'0')}`:'';
    showArt(song);
  }
  // Keep shared covers alive across moves. Read real positions before cancelling the
  // last flight, so a quick reversal starts exactly where each card was on screen.
  let lastIndex = -1;
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  function makeCard(s,index) {
    const btn=document.createElement('button');
    btn.dataset.index=index;
    btn.title=`${s.song_name} · ${s.artist}`;
    btn.innerHTML=`<span class="axis-thumb"></span><time>${stamp(s.start)}</time><span class="bars" aria-hidden="true"><i></i><i></i><i></i><i></i></span>
      <strong>${esc(s.song_name)}</strong><small>${esc(s.artist)}</small>`;
    covers.get(s.song_id)?.then(url=>{
      if (!url || !btn.isConnected) return;
      const img=new Image();img.alt='';img.onload=()=>img.classList.add('ready');img.src=url;
      $('.axis-thumb',btn).replaceChildren(img);
    });
    return btn;
  }
  function neighbors(t) {
    if (!songs.length) {cards.replaceChildren();return;}
    const i=Math.max(0,songs.findLastIndex(s=>s.start<=t));
    const first=clamp(i-3,0,Math.max(0,songs.length-7));
    const active=t>=songs[i].start && t<songs[i].end;
    const delta=lastIndex<0 ? 0 : i-lastIndex;
    const move=delta && !still.matches && !!cards.animate && !!cards.clientWidth;
    const prior=new Map();
    const visible=[...cards.children].filter(btn=>!btn.inert);
    if (!delta && first===listStart && visible.length===Math.min(7,songs.length)) {
      const target=visible[i-first];
      if(target) target.setAttribute('aria-pressed',String(active));
      return;
    }
    for(const btn of [...cards.children]) {
      if(btn.inert) {btn.remove();continue;}
      if(move) prior.set(+btn.dataset.index,{btn,x:btn.getBoundingClientRect().left});
      if(delta) btn.flight?.cancel();
    }
    if (first!==listStart || cards.children.length!==Math.min(7,songs.length)) {
      listStart=first;
      const rows=songs.slice(first,first+7);
      fetchArt(rows);
      const buttons=rows.map((s,j)=>prior.get(first+j)?.btn || makeCard(s,first+j));
      cards.replaceChildren(...buttons);
    }
    lastIndex=i;
    const buttons=[...cards.children];
    for (const btn of buttons) btn.setAttribute('aria-pressed',String(+btn.dataset.index===i && active));
    const target=buttons[i-first];
    if (target) cards.scrollLeft=target.offsetLeft-(cards.clientWidth-target.offsetWidth)/2;
    if(!move || !prior.size) return;
    const steps=Math.abs(delta), dir=Math.sign(delta);
    const pitch=buttons[0].offsetWidth+parseFloat(getComputedStyle(cards).columnGap);
    const distance=dir*Math.min(steps*pitch,cards.clientWidth+pitch);
    const intensity=Math.min(1,Math.log2(steps)/5);
    const duration=600-270*intensity;
    const ease='cubic-bezier(.2,.75,.24,1)';
    const destinations=buttons.map(btn=>btn.getBoundingClientRect().left);
    const origin=cards.getBoundingClientRect().left-cards.scrollLeft;
    for (const [j,btn] of buttons.entries()) {
      const key=+btn.dataset.index, from=prior.get(key);
      prior.delete(key);
      const dx=from ? from.x-destinations[j] : distance;
      // At the first/last three songs the window stays put; nudge it with the selection.
      if (Math.abs(dx)<1) {
        const nudge = -dir*Math.min(pitch*.22,18+steps*5);
        btn.flight=btn.animate([{transform:'translateX(0)'},
          {transform:`translateX(${nudge}px) scale(.977)`,offset:.32},
          {transform:'translateX(0)'}],{duration,easing:'ease-out'});
        continue;
      }
      const delay=(dir>0 ? j : buttons.length-1-j)*(1-intensity)*9;
      btn.flight=btn.animate([
        {transform:`translateX(${dx}px)`,opacity:from?1:.35},
        {transform:`translateX(${dx*.56}px) perspective(800px) rotateY(${-dir*(4+intensity*9)}deg) scale(.964)`,
          filter:`blur(${intensity*3.5}px) brightness(1.16)`,offset:.41},
        {transform:'translateX(0)',opacity:1,filter:'none'}
      ],{duration,delay,easing:ease,fill:'backwards'});
    }
    // Outgoing cards ride off the edge instead of disappearing on the first frame.
    for(const {btn,x} of prior.values()) {
      btn.inert=true;
      btn.removeAttribute('aria-pressed');
      btn.classList.add('axis-exit');
      btn.style.left=`${x-origin}px`;
      btn.style.width=`${buttons[0].offsetWidth}px`;
      cards.append(btn);
      const exit=btn.animate([{transform:'none',opacity:1},
        {transform:`translateX(${-distance}px) scale(.94)`,opacity:0,filter:`blur(${2+intensity*5}px)`}],
        {duration:duration*.84,easing:ease});
      exit.onfinish=()=>btn.remove();
    }
    if (active) {
      target.style.setProperty('--sweep',dir>0?'normal':'reverse');
      target.animate([{boxShadow:'0 0 0 transparent'},{boxShadow:'0 0 28px #ac8cff99',offset:.5},
        {boxShadow:'0 0 0 transparent'}],{duration:duration+250});
    }
  }
  function select(t,recenter=false) {
    if(!data) return;
    clearTimeout(previewTimer);previewTimer=null;
    selected=clamp(t,0,DAY-1);
    if(recenter || selected<left || selected>=left+span) {
      left=clamp(selected-span/2,0,DAY-span);
      paint();
    }
    preview(selected); neighbors(selected);
    const i=indexAt(selected);
    $('#prevSong').disabled=i>=0 ? i===0 : !songs.some(s=>s.start<selected);
    $('#nextSong').disabled=!songs.some(s=>s.start>selected);
  }
  function pin(t,recenter=false) {follow=false;hoverTime=null;select(t,recenter);}
  function latest() {
    follow=true;
    const last=songs.at(-1);
    select(last?.live?last.end-1:last?.start||0,true);
  }
  function step(direction) {
    const i=indexAt(selected);
    const item=i>=0?songs[i+direction]:direction>0?songs.find(s=>s.start>selected):songs.findLast(s=>s.start<selected);
    if(item) pin(item.start);
  }
  function at(e) {
    const r=rail.getBoundingClientRect();
    return clamp(left+(e.clientX-r.left)/r.width*span,0,DAY-1);
  }
  function bindTimeline() {
    function offsetDay(n) {
      const date=new Date(day.value+'T12:00:00');
      date.setDate(date.getDate()+n);
      day.value=localDay(date);loadTimeline();
    }
    day.onchange=()=>loadTimeline();
    $('#yesterday').onclick=()=>offsetDay(-1);
    $('#tomorrow').onclick=()=>offsetDay(1);
    $('#today').onclick=()=>{day.value=localDay();follow=true;loadTimeline();};
    $('#axisNow').onclick=()=>{hoverTime=null;latest();};
    rail.onpointermove=e=>{
      if (!data || !songs.length) return;
      const t=hoverTime=at(e);
      preview(t);
      if (!previewTimer) previewTimer=setTimeout(()=>{
        previewTimer=null;
        if (hoverTime!==null) neighbors(hoverTime);
      },95);
    };
    rail.onpointerup=e=>{
      if(e.pointerType==='touch' && songs.length) pin(at(e));
    };
    rail.onpointerleave=()=>{hoverTime=null;select(selected);};
    rail.onclick=e=>pin(at(e));
    rail.addEventListener('wheel',e=>{
      if(!songs.length || e.ctrlKey) return;
      const delta=e.deltaY||e.deltaX;
      if(!delta) return;
      e.preventDefault();
      if(span===DAY) step(Math.sign(delta));
      else { const shift=Math.sign(delta)*span/10; left=clamp(left+shift,0,DAY-span);paint();pin(clamp(selected+shift,left,left+span-1)); }
    },{passive:false});
    rail.onkeydown=e=>{
      if (e.key==='ArrowLeft' || e.key==='ArrowRight') {e.preventDefault();step(e.key==='ArrowLeft'?-1:1);}
      if (e.key==='Home' || e.key==='End') {e.preventDefault();pin(e.key==='Home'?0:DAY-1);}
    };
    cards.onclick=e=>{const b=e.target.closest('button');if(b)pin(songs[b.dataset.index].start);};
    $('#prevSong').onclick=()=>step(-1);
    $('#nextSong').onclick=()=>step(1);
    $('.zoom').onclick=e=>{
      const b=e.target.closest('button');if(!b)return;
      for(const el of b.parentElement.children)el.setAttribute('aria-pressed',String(el===b));
      span=Number(b.dataset.hours)*3600;
      $('#axisHint').textContent=`悬停预览 · 点击定位 · 滚轮${span===DAY?'切换':'平移'}`;
      select(selected,true);
    };
    new ResizeObserver(()=>{if(rail.clientWidth && data) {paint();if (hoverTime===null) select(selected);else preview(hoverTime);}}).observe(rail);
    setInterval(()=>{
      if(!data || !rail.clientWidth || document.hidden || hoverTime!==null || data.day!==localDay()) return;
      const last=songs.at(-1);
      if(!last?.live) return;
      last.end=Math.min(DAY,Math.max(last.end,Math.floor(Date.now()/1000)-data.start));
      if(follow && last.end-1<left+span) {
        selected=last.end-1;
        preview(selected);
      } else if(follow) latest();
      if (last.end%10===0) waveform();
    },1000);
  }
  async function loadTimeline() {
    day.max=localDay();
    if(!day.value || day.value>day.max) day.value=day.max;
    const date=day.value, ticket=++seq;
    $('#tomorrow').disabled=date===day.max;
    const reset=date!==data?.day;
    $('#dayTitle').textContent=date===day.max?'今日播出':date.replaceAll('-',' / ');
    if(reset) {
      clearTimeout(previewTimer);clearTimeout(artworkTimer);
      $('#cursor').hidden=true;
      for (const id of ['axisNow','prevSong','nextSong']) $('#'+id).disabled=true;
      data=null;songs=[];pointed=-2;hoverTime=null;follow=true;lastIndex=-1;listStart=-1;previewTimer=null;
      cards.replaceChildren();$('#segments').replaceChildren();$('#ticks').replaceChildren();art.hidden=true;
      $('#hoverName').textContent='正在读取播出记录…';$('#dayCount').textContent='正在读取…';
      for(const id of ['axisState','axisIndex','hoverBy','hoverTime','axisLength']) $('#'+id).textContent='';
    }
    try {
      const response=await api('/api/timeline?day='+date);
      if(ticket!==seq)return;
      data=response;
      const {plays,start,now}=data;
      songs=plays.map((s,i)=>{
        const length=Number(s.duration) || 0;
        const live=s.id===data.liveId && date===day.max;
        const end=s.ended_at || (live?now:s.played_at+(length||1));
        const from=clamp(s.played_at-start,0,DAY-1);
        const to=clamp(Math.min(end,plays[i+1]?.played_at || Infinity,now)-start,from+1,DAY);
        return {...s,start:from,end:to,estimated:!s.ended_at&&!live,live};
      });
      const total=songs.reduce((sum,s)=>sum+s.end-s.start,0);
      $('#dayCount').textContent=`${songs.length} 次播出  ·  ${new Set(plays.map(r=>r.artist).filter(Boolean)).size} 位艺人  ·  ${Math.floor(total/3600)} 小时 ${Math.floor(total/60)%60} 分`;
      $('#axisNow span').textContent=songs.at(-1)?.live?'此刻':'最近';
      $('#axisNow').disabled=!songs.length;
      $('#cursor').hidden=!songs.length;
      $('#pageTimeline').classList.toggle('no-plays',!songs.length);
      pointed=-2;
      if(reset || follow) latest();
      else {paint();select(selected);}
      if (hoverTime!==null && hoverTime>=left && hoverTime<left+span) {
        preview(hoverTime); neighbors(hoverTime);
      }
    } catch {if(ticket===seq) {$('#dayCount').textContent='暂时无法获取播出记录';if(reset)$('#hoverName').textContent='读取失败，请重新选择日期';}}
  }
  return {bindTimeline,loadTimeline,localDay};
}
