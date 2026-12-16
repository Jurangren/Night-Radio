// One horizontal time scale for the station day. Each bar has a real start and end;
// older records without an end are estimates, never stretched over off-air gaps.
function createTimeline({ $, api, esc }) {
  const rail = $('#rail'), cards = $('#dayList'), art = $('#dayArt');
  let seq = 0, data, songs = [], span = 86400, left = 0, selected = 0, pointed = -1;
  let artworkTimer, previewTimer, hovering = false;
  const covers = new Map();
  const clamp = (n,min,max)=>Math.max(min,Math.min(max,n));
  const stamp = (time,short=false)=>{
    const t = Math.max(0,Math.floor(time));
    return [Math.floor(t/3600),Math.floor(t/60)%60,t%60].slice(0,short?2:3).map(n=>String(n).padStart(2,'0')).join(':');
  };
  function localDay(date = new Date()) {
    return [date.getFullYear(),date.getMonth()+1,date.getDate()].map(n=>String(n).padStart(2,'0')).join('-');
  }
  function photo(id) {
    if (!id) return;
    if (!covers.has(id)) {
      covers.set(id, api('/api/covers?ids='+encodeURIComponent(id)).then(r=>r[id]?.cover || '').catch(()=>''));
    }
    return covers.get(id);
  }
  function paint() {
    const step = span===86400 ? 3600 : span===21600 ? 1800 : 300;
    const stride = rail.clientWidth < 600 ? 4 : rail.clientWidth < 1000 ? 2 : 1;
    let ticks='';
    for(let t=Math.ceil(left/step)*step;t<=left+span;t+=step) {
      const x=100*(t-left)/span;
      ticks+=`<span style="left:${x}%">${(t/step)%stride===0 && x<99 ? stamp(t,true) : ''}</span>`;
    }
    $('#ticks').innerHTML = ticks;
    $('#segments').innerHTML = songs.map((s,i)=>{
      if (s.end<left || s.start>=left+span) return '';
      const x=100*(s.start-left)/span;
      const width=100*(s.end-s.start)/span;
      return `<i data-index="${i}" style="left:${x}%;width:${width}%;--tone:${i%6};height:${44+Math.min(52,Math.max(0,s.end-s.start)/6)}%"></i>`;
    }).join('');
    pointed=-1;
  }
  function preview(t) {
    if(!data) return;
    const i=songs.findLastIndex(s=>s.start<=t && t<s.end);
    const song=songs[i];
    const x=clamp(100*(t-left)/span,0,100);
    $('#cursor').style.left = x+'%';
    $('#cursor time').textContent=stamp(t);
    $('#cursor time').style.setProperty('--shift',`${clamp(44-x*rail.clientWidth/100,0,44)-clamp(44-(100-x)*rail.clientWidth/100,0,44)}px`);
    rail.setAttribute('aria-valuenow',String(Math.floor(t)));
    rail.setAttribute('aria-valuetext',stamp(t)+' '+(song?.song_name || '无记录'));
    if (pointed===i && i>=0) return;
    $('#segments .active')?.classList.remove('active');
    $(`#segments [data-index="${i}"]`)?.classList.add('active');
    pointed=i;
    $('#hoverName').textContent=song?.song_name || (songs.length ? '此时没有播出记录' : '这一天还没有播出记录');
    $('#hoverBy').textContent=song ? [song.artist,song.album].filter(Boolean).join(' · ') : '移动到有色区段查看歌曲';
    $('#hoverTime').textContent=song ? `${stamp(song.start)} — ${stamp(song.end)}${song.estimated?'  ·  结束时间估算':''}` : stamp(t);
    $('#hoverName').title=$('#hoverName').textContent;
    clearTimeout(artworkTimer);
    art.hidden=true;
    if (song) artworkTimer=setTimeout(async()=>{
      const url=await photo(song.song_id);
      if (song===songs[pointed] && url) {art.src=url;art.hidden=false;}
    },60);
  }
  function neighbors(t) {
    if (!songs.length) {cards.replaceChildren();return;}
    const i=Math.max(0,songs.findLastIndex(s=>s.start<=t));
    const first=clamp(i-3,0,Math.max(0,songs.length-7));
    cards.innerHTML=songs.slice(first,first+7).map((s,j)=>`<button data-index="${first+j}" aria-pressed="${i===first+j && t<s.end}"><span class="axis-thumb"></span><time>${stamp(s.start)}</time><strong>${esc(s.song_name)}</strong><small>${esc(s.artist)}</small></button>`).join('');
    for (const btn of cards.children) {
      const song=songs[btn.dataset.index];
      photo(song.song_id)?.then(url=>{ if(url && btn.isConnected) {
        const img=new Image();img.alt='';img.src=url;$('.axis-thumb',btn).replaceChildren(img);
      }});
    }
    const target=cards.querySelector('[aria-pressed=true]');
    if(target) cards.scrollLeft=target.offsetLeft-(cards.clientWidth-target.offsetWidth)/2;
  }
  function select(t,recenter=false) {
    if(!data) return;
    clearTimeout(previewTimer);
    selected=clamp(t,0,86399);
    if(recenter || selected<left || selected>=left+span) {
      left=clamp(selected-span/2,0,86400-span);
      paint();
    }
    preview(selected); neighbors(selected);
    $('#prevSong').disabled=!songs.some(s=>s.start<selected);
    $('#nextSong').disabled=!songs.some(s=>s.start>selected);
  }
  function step(direction) {
    const item=direction>0 ? songs.find(s=>s.start>selected) : songs.findLast(s=>s.start<selected);
    if(item) select(item.start);
  }
  function at(e) {
    const r=rail.getBoundingClientRect();
    return clamp(left+(e.clientX-r.left)/r.width*span,0,86399);
  }
  function bindTimeline() {
    rail.onpointermove=e=>{
      hovering=true;
      const t=at(e);
      preview(t); clearTimeout(previewTimer);
      previewTimer=setTimeout(()=>neighbors(t),150);
    };
    rail.onpointerleave=()=>{hovering=false;select(selected);};
    rail.onclick=e=>select(at(e));
    rail.addEventListener('wheel',e=>{
      if(!songs.length || e.ctrlKey) return;
      const delta=e.deltaY||e.deltaX;
      if(span===86400 && Math.abs(e.deltaX)>Math.abs(e.deltaY)) return;
      e.preventDefault();
      if(span===86400) step(Math.sign(delta));
      else { const shift=Math.sign(delta)*span/10; left=clamp(left+shift,0,86400-span);paint();select(clamp(selected+shift,left,left+span-1)); }
    },{passive:false});
    rail.onkeydown=e=>{
      if (e.key==='ArrowLeft' || e.key==='ArrowRight') {e.preventDefault();step(e.key==='ArrowLeft'?-1:1);}
      if (e.key==='Home') select(0);
      if (e.key==='End') select(86399);
    };
    cards.onclick=e=>{const b=e.target.closest('button');if(b)select(songs[b.dataset.index].start);};
    $('#prevSong').onclick=()=>step(-1);
    $('#nextSong').onclick=()=>step(1);
    $('.zoom').onclick=e=>{
      const b=e.target.closest('button');if(!b)return;
      for(const el of b.parentElement.children)el.setAttribute('aria-pressed',String(el===b));
      span=Number(b.dataset.hours)*3600;select(selected,true);
    };
    new ResizeObserver(()=>{if(rail.clientWidth && data) {paint();select(selected);}}).observe(rail);
    art.onerror=()=>{art.hidden=true;};
    setInterval(()=>{
      if(!data || !rail.clientWidth || document.hidden || hovering || data.day!==localDay()) return;
      const last=songs.at(-1);
      if(!last?.live) return;
      last.end=Math.min(86400,Math.max(last.end,Date.now()/1000-data.start));
      const bar=$(`#segments [data-index="${songs.length-1}"]`);
      if(bar) bar.style.width=`${100*(last.end-last.start)/span}%`;
      if(pointed===songs.length-1){pointed=-1;preview(selected);}
    },10000);
  }
  async function loadTimeline() {
    const input=$('#day');input.max=localDay();
    if(!input.value || input.value>input.max) input.value=input.max;
    const day=input.value, ticket=++seq;
    $('#tomorrow').disabled=day===input.max;
    const reset=day!==data?.day;
    $('#dayTitle').textContent=day===input.max?'今天的播出':day;
    if(reset) $('#dayCount').textContent='正在读取…';
    try {
      const response=await api('/api/timeline?day='+day);
      if(ticket!==seq)return;
      data=response;
      const {plays,start,now}=data;
      songs=plays.map((s,i)=>{
        const length=Number(s.duration) || 0;
        const live=s.id===data.liveId && day===input.max;
        const end=s.ended_at || (live?now:s.played_at+(length||1));
        const from=clamp(s.played_at-start,0,86399);
        const to=clamp(Math.min(end,plays[i+1]?.played_at || Infinity,now)-start,from+1,86400);
        return {...s,start:from,end:to,estimated:!s.ended_at&&!live,live};
      });
      $('#dayCount').textContent=`${songs.length} 次播出 · ${new Set(plays.map(r=>r.artist)).size} 位艺人`;
      pointed=-2;
      if(reset) select(songs.at(-1)?.start || 0,true);
      else {paint();select(selected);}
    } catch {if(ticket===seq) $('#dayCount').textContent='暂时无法获取播出记录';}
  }
  return {bindTimeline,loadTimeline,localDay};
}
