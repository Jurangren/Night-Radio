// Receiver state is local. Never stop or pause the shared station when a listener leaves.
function createReceiver({ $, api, ls, toast, volume, voiceVolume = volume }) {
  const stream = new Audio();
  stream.preload = 'none';
  let state = 'off', generation = 0, retry, ramp, until = 0;
  let level = 0, duck = 1, voice = null, pendingVoice = null, automatic = ls.get('chatVoice', true);

  let duckTimer, ducking = false, introAudio = null, intro = null, lastIntro = '', speech = null;
  let enabled = ls.get('duckEnabled',true);
  let amount = Math.min(100,Math.max(0,Number(ls.get('duckAmount',80))));
  function duckTo(talking) {
    ducking = talking;
    const target = enabled && talking && voiceVolume() > 0 ? 1-amount/100 : 1;
    const from = duck, start = performance.now(), duration = target<from ? 460 : 940;
    clearInterval(duckTimer);
    if (from === target) return;
    duckTimer = setInterval(()=>{
      const t = Math.min(1,(performance.now()-start)/duration);
      duck = from+(target-from)*(1-Math.cos(t*Math.PI))/2;
      if (t === 1) { duck = target; clearInterval(duckTimer); }
      mix();
    },20);
  }
  function showDucking() {
    $('#duckEnabled').checked = enabled;
    $('#duckAmount').disabled = !enabled;
    $('#duckAmount').value = amount;
    $('#duckAmount').style?.setProperty('--music-progress',`${amount}%`);
    $('#duckAmountLabel').textContent = enabled ? `降低 ${amount}% · 保留 ${100-amount}%` : '保持音乐原音量';
    duckTo(ducking);
  }
  $('#duckAmount').addEventListener('input',e=>{
    amount = Number(e.target.value); ls.set('duckAmount',amount); showDucking();
  });
  $('#duckEnabled').addEventListener('change',e=>{
    enabled = e.target.checked; ls.set('duckEnabled',enabled); showDucking();
  });
  showDucking();

  // Only route TTS through Web Audio. The live music stream keeps its own fade and ducking.
  let context, gain, source, muted = voiceVolume() === 0;
  function prepareVoice() {
    if (voiceVolume() <= 1 && !context) return;
    const AudioCtx = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!AudioCtx) return;
    try {
      if (!context) {
        context = new AudioCtx();
        gain = context.createGain();
        gain.connect(context.destination);
        context.onstatechange = () => { if (context.state === 'running') mix(); };
      }
      if (context.state === 'suspended') context.resume().catch(()=>{});
    } catch { /* Keep native playback on devices without Web Audio. */ }
  }
  function releaseVoiceSource() {
    source?.disconnect();
    source = null;
  }
  function mix() {
    stream.volume = volume() * level * duck;
    const output = voiceVolume();
    if (muted !== (output === 0)) {
      muted = output === 0;
      if (ducking) duckTo(true);
    }
    if (speech) {
      if (muted) stopIntro();
      else speech.volume = Math.min(1,output);
    }
    const audio = voice?.audio || introAudio;
    if (!audio) return;
    const value = output * (audio === introAudio ? level : 1);
    if (!source && output > 1) {
      prepareVoice();
      if (context?.state === 'running' && gain) {
        try {
          source = context.createMediaElementSource(audio);
          source.connect(gain);
          gain.gain.value = value;
          audio.volume = 1;
        } catch { releaseVoiceSource(); }
      }
    }
    if (!source) {
      audio.volume = Math.min(1,value);
    } else if (value === 0) {
      gain.gain.cancelScheduledValues(context.currentTime);
      gain.gain.value = 0;
    } else {
      gain.gain.setTargetAtTime(value,context.currentTime,0.008);
    }
  }
  function fade(to, duration, done) {
    clearInterval(ramp);
    const from = level, start = performance.now();
    ramp = setInterval(() => {
      const t = Math.min(1,(performance.now()-start)/duration);
      level = from + (to-from) * (1-Math.cos(t*Math.PI))/2;
      mix();
      if (t >= 1) { clearInterval(ramp); done?.(); }
    },20);
  }
  function change(next) {
    state = next;
    if (typeof navigator !== 'undefined' && navigator.mediaSession) {
      navigator.mediaSession.playbackState = next === 'on' ? 'playing' : 'paused';
    }
    const btn = $('#play');
    const [label,status,icon] = {
      off:['连接电台','FM 108.0 · 未连接','radio'],
      tuning:['连接中…','正在接收信号 · 点击取消','radio'],
      on:['断开连接','FM 108.0 · 已连接','power'],
      leaving:['断开中…','正在淡出','power'],
    }[next];
    btn.dataset.link = next;
    $('#linkLabel').textContent = label;
    $('#playIcon use').setAttribute('href','#i-'+icon);
    btn.setAttribute('aria-label',next === 'tuning' ? '取消连接' : label);
    btn.title = btn.getAttribute('aria-label');
    $('#order').textContent = status;
    $('#stage').dataset.playing = String(next === 'on');
    $('#infoBars').hidden = next !== 'on';
  }
  function connect(force = false) {
    // Keep the Audio element source-free while the receiver is off. Creating
    // the element is harmless; assigning /api/radio/stream is what consumes
    // the live audio connection and must happen only after an explicit connect.
    if (state === 'on' && !force) return;
    prepareVoice();
    const ticket = ++generation;
    clearTimeout(retry);
    clearInterval(ramp);
    level = 0;
    mix();
    change('tuning');
    // A fresh request starts at the server's current segment and elapsed
    // position; this is also the resync path after a slow client falls behind.
    stream.src = '/api/radio/stream?t=' + Date.now();
    stream.play().catch(err => {
      if (ticket !== generation || err.name === 'AbortError') return;
      if (err.name === 'NotAllowedError') {
        disconnect();
        toast('请点击连接电台，允许浏览器发声');
      } else reconnect();
    });
  }
  function disconnect() {
    ++generation;
    clearTimeout(retry);
    until = 0;
    updateTimer();
    change('leaving');
    fade(0,650,() => {
      stopIntro();
      stream.pause();
      stream.removeAttribute('src');
      stream.load();
      change('off');
    });
  }
  function reconnect() {
    if (state === 'off' || state === 'leaving') return;
    clearTimeout(retry);
    change('tuning');
    retry = setTimeout(connect,1500);
  }
  function toggle() {
    if (state === 'off') connect();
    else if (state !== 'leaving') disconnect();
  }
  stream.addEventListener('playing', () => {
    if (state !== 'tuning' || stream.paused) return;
    clearTimeout(retry);
    change('on');
    fade(1,850);
    playIntro();
  });
  stream.addEventListener('waiting', () => { if (state === 'on') change('tuning'); });
  stream.addEventListener('error',reconnect);
  stream.addEventListener('ended',reconnect);
  $('#play').addEventListener('click',toggle);
  change('off');

  // Both relative and wall-clock timers use an absolute deadline, including after sleep.
  function toggleTimer(open) {
    $('#sleepOptions').hidden = !open;
    $('#sleep').setAttribute('aria-expanded',String(open));
  }
  const clock = () => new Date(until).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
  function updateTimer() {
    if (until && Date.now() >= until) {
      until = 0;
      stopVoice();
      disconnect();
      toast('已按时断开本机连接');
      return;
    }
    const remaining = until ? Math.ceil((until-Date.now())/60000)+'m' : '';
    if ($('#remaining').textContent !== remaining) $('#remaining').textContent = remaining;
    const status = until ? `将在 ${clock()} 断开本机连接` : '仅断开本机，电台继续播出';
    if ($('#timerStatus').textContent !== status) $('#timerStatus').textContent = status;
  }
  function schedule(time) {
    until = time;
    updateTimer(); toggleTimer(false);
    toast(until ? `已设定 ${clock()} 断开连接` : '已取消定时');
  }
  $('#sleep').addEventListener('click', () => toggleTimer($('#sleepOptions').hidden));
  $('#sleepOptions').addEventListener('click', e => {
    const b = e.target.closest('[data-min]');
    if (b) schedule(+b.dataset.min ? Date.now()+60000*Number(b.dataset.min) : 0);
  });
  $('#timerMode').addEventListener('change', e => {
    const at = e.target.value === 'at';
    $('#timerTime').hidden = $('#timerTime').disabled = !at;
    $('#timerTime').required = at;
    $('#timerValue').hidden = $('#timerValue').disabled = at;
  });
  $('#customTimer').addEventListener('submit',e => {
    e.preventDefault();
    if ($('#timerMode').value === 'delay') return schedule(Date.now()+60000*$('#timerValue').valueAsNumber);
    const [h,m] = $('#timerTime').value.split(':').map(Number);
    const target = new Date(); target.setHours(h,m,0,0);
    if (target.getTime() <= Date.now()) target.setDate(target.getDate()+1);
    schedule(target.getTime());
  });
  document.addEventListener('visibilitychange',updateTimer);
  setInterval(updateTimer,1000);

  // The station shares one synthesized introduction; mix it here for per-listener ducking.
  function stopIntro() {
    if (!introAudio && !speech) return;
    if (introAudio) {
      const a = introAudio; introAudio = null;
      a.onended = a.onerror = a.onplaying = null;
      releaseVoiceSource();
      a.pause(); a.removeAttribute('src'); a.load();
    }
    if (speech) { speech = null; speechSynthesis.cancel(); }
    if (!voice) duckTo(false);
  }
  function browserVoice(text) {
    if (!('speechSynthesis' in window)) { toast('本次 DJ 语音暂不可用'); return; }
    const utterance = speech = new SpeechSynthesisUtterance(text);
    utterance.lang = 'zh-CN'; utterance.volume = Math.min(1,voiceVolume());
    utterance.onstart = () => { if (speech === utterance) duckTo(true); };
    utterance.onend = utterance.onerror = () => {
      if (speech === utterance) { speech = null; duckTo(false); }
    };
    speechSynthesis.speak(utterance);
  }
  function playIntro() {
    if (!intro || intro.key === lastIntro || voice || pendingVoice || state !== 'on' || Date.now()>intro.expires) return;
    lastIntro = intro.key;
    const {url,text} = intro;
    const urls = intro.urls?.length ? [...intro.urls] : url ? [url] : [];
    if (!urls.length) return browserVoice(text);
    const a = introAudio = new Audio();
    a.onplaying = () => { if (a===introAudio) duckTo(true); };
    const fail = () => {
      if (a!==introAudio) return;
      stopIntro(); browserVoice(text);
    };
    const next = () => {
      if (a !== introAudio) return;
      if (!urls.length) return stopIntro();
      a.src = urls.shift(); mix();
      a.play().catch(fail);
    };
    a.onended = next;
    a.onerror = fail;
    next();
  }
  function syncIntro(st) {
    const key = `${st.station}:${st.startedAt}:${st.track?.id}`;
    if (intro?.key !== key || !st.intro) stopIntro();
    const age = st.serverTime - Math.max(st.startedAt, st.intro?.readyAt || 0);
    intro = st.intro ? {...st.intro,key,expires:Date.now()+30000-age} : null;
    playIntro();
  }

  // Read replies privately, not over the broadcast. Invalidate late synthesis on stop/replay.
  function auto(value) {
    automatic = value;
    const voiceBtn = $('#autoVoice');
    voiceBtn.setAttribute('aria-pressed',String(value));
    const voiceTip = value ? '自动朗读已开启，点击关闭' : '自动朗读已关闭，点击开启';
    voiceBtn.title = voiceTip;
    voiceBtn.setAttribute('aria-label',voiceTip);
    $('use',voiceBtn).setAttribute('href',value ? '#i-volume-2' : '#i-volume-x');
    $('#setVoice').checked = value;
    ls.set('chatVoice',value);
    if (!value) stopVoice();
  }
  function mark(btn, status) {
    btn.dataset.voice = status;
    btn.title = status === 'idle' ? '朗读这条回复' : status === 'loading' ? '取消加载' : '停止朗读';
    btn.setAttribute('aria-label',btn.title);
    $('use',btn).setAttribute('href',status === 'idle' ? '#i-volume-2' : '#i-stop');
  }
  // A pending reply owns no mixer resources until the browser actually starts it.
  function disposeReply(entry) {
    const {audio,controller,btn} = entry;
    audio.onplaying = audio.onended = audio.onerror = null;
    controller.abort();
    audio.pause(); audio.removeAttribute('src'); audio.load();
    mark(btn,'idle');
  }
  function finishReply(entry) {
    if (entry === pendingVoice) pendingVoice = null;
    else if (entry === voice) {
      voice = null;
      releaseVoiceSource();
      duckTo(false);
    } else return;
    disposeReply(entry);
    if (!voice && !pendingVoice && intro) queueMicrotask(playIntro);
  }
  function stopVoice() {
    if (pendingVoice) finishReply(pendingVoice);
    if (voice) finishReply(voice);
  }
  async function speak(btn, isAuto = false) {
    if (!btn || (isAuto && !automatic)) return;
    const same = [voice,pendingVoice].find(entry=>entry?.btn === btn);
    if (same) {
      if (!isAuto) finishReply(same);
      return;
    }
    if (pendingVoice) finishReply(pendingVoice);
    prepareVoice();
    const text = $('.message',btn.closest('.bubble')).textContent;
    const messageId = btn.dataset.messageId;
    const chunks = messageId ? [text] : text.match(/[\s\S]{1,550}/gu) || [];
    const urls = [];
    const entry = pendingVoice = { btn, audio: new Audio(), controller: new AbortController() };
    const { audio,controller } = entry;
    const current = () => pendingVoice === entry || voice === entry;
    const fail = () => {
      if (!current()) return;
      finishReply(entry); toast('未能朗读，请点消息旁的喇叭重试');
    };
    async function next() {
      if (!current()) return;
      if (!chunks.length && !urls.length) return finishReply(entry);
      mark(btn,'loading');
      try {
        if (!urls.length) {
          const data = await api('/api/tts',{method:'POST',body:{text:chunks.shift(),messageId},signal:controller.signal});
          if (!current()) return;
          urls.push(...(data.urls?.length ? data.urls : [data.audio]));
        }
        if (!urls[0]) return fail();
        if (pendingVoice === entry) audio.volume = 0;
        audio.src = urls.shift();
        await audio.play();
      } catch { fail(); }
    }
    audio.onplaying = () => {
      if (!current()) return;
      if (pendingVoice === entry) {
        const previous = voice;
        pendingVoice = null;
        voice = entry;
        if (previous) {
          releaseVoiceSource();
          disposeReply(previous);
        }
        stopIntro();
        mix();
      }
      if (!ducking) duckTo(true);
      mark(btn,'speaking');
    };
    audio.onended = next;
    audio.onerror = fail;
    await next();
  }
  $('#autoVoice').addEventListener('click',()=>auto(!automatic));
  $('#setVoice').addEventListener('change',e=>auto(e.target.checked));
  document.addEventListener('click', e=>{
    const btn = e.target.closest('[data-voice]');
    if (btn) speak(btn);
  });
  auto(automatic);
  return { mix, prepareVoice, toggle, toggleTimer, speak, stopVoice, syncIntro,
    connect() { if (state==='off' || state==='leaving') connect(); },
    disconnect() { if (state!=='off' && state!=='leaving') disconnect(); },
    retune() { if (state === 'on' || state === 'tuning') connect(true); } };
}
