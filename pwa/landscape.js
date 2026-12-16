// A fixed, seeded nightscape. Draw only on resize, not during playback.
(() => {
  const canvas = document.querySelector('#night');
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  function paint() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    const dpr = Math.min(2, devicePixelRatio, 2800 / w);
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    ctx.scale(dpr, dpr);
    let seed = 347;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    function wash(x, y, r, color) {
      const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
      glow.addColorStop(0, color);
      glow.addColorStop(1, color.slice(0,7) + '00');
      ctx.fillStyle = glow;
      ctx.fillRect(x-r, y-r, 2*r, 2*r);
    }
    const sky = ctx.createLinearGradient(0, 0, 0, h);
    for (const [i,c] of [[0,'#080e21'], [.24,'#182448'], [.46,'#414e88'], [.59,'#9879a1'], [.69,'#f6b0a1'], [1,'#090f22']]) sky.addColorStop(i,c);
    ctx.fillStyle = sky;
    ctx.fillRect(0,0,w,h);
    wash(w*.14, h*.57, h*.53, '#956abb6b');
    wash(w*.74, h*.33, w*.65, '#081128b8');
    for (let i=0; i<w*h/1280; i++) {
      const x = rand()*w, y = rand()*h*.59, a = rand()**3;
      ctx.fillStyle = `rgba(225,229,255,${.18+a*.7})`;
      const size = .45+rand()**3*1.25;
      ctx.fillRect(x,y,size,size);
      if (a>.83 && size>1) wash(x,y,4,'#b8cfff44');
    }
    for (const [x,y,l] of [[.076,.31,.115],[.47,.235,.09],[.9,.245,.068]]) {
      const tail = ctx.createLinearGradient(x*w,y*h,(x+l)*w,(y-l*.71)*h);
      tail.addColorStop(0,'#d6e3ff99'); tail.addColorStop(1,'#d6e3ff00');
      ctx.fillStyle = tail;
      ctx.beginPath(); ctx.moveTo(x*w,y*h); ctx.lineTo((x+l)*w,(y-l*.71)*h); ctx.lineTo(x*w,y*h+1.0); ctx.fill();
      wash(x*w,y*h,5,'#ffffff66');
    }
    // Subdivide each ridge to retain the fine silhouette at large widths.
    function ridge(profile, roughness, color, trees=0) {
      const points = [];
      function span(x,y,u,v,amp) {
        if (u-x < 1.3) { points.push([x,y]); return; }
        const mx = (x+u)/2, my = (y+v)/2 + (rand()-.5)*amp;
        span(x,y,mx,my,amp*.56); span(mx,my,u,v,amp*.56);
      }
      for (let n=1; n<profile.length; n++) {
        const step=w/(profile.length-1);
        span((n-1)*step,profile[n-1]*h,n*step,profile[n]*h,roughness*h);
      }
      ctx.fillStyle = color;
      ctx.beginPath(); ctx.moveTo(0,h);
      for (const [x,y] of points) ctx.lineTo(x,y);
      ctx.lineTo(w,points.at(-1)[1]); ctx.lineTo(w,h); ctx.fill();
      if (!trees) return;
      for (const [x,y] of points) {
        if (rand()>.36) continue;
        const height = trees*(.15+rand()**3)*(1+Math.abs(.5-x/w)), width = height*.13;
        ctx.beginPath(); ctx.moveTo(x,y-height);
        for (const side of [1,-1]) {
          for (let i=1; i<=22; i++) {
            const t = side===1 ? i/22 : 1-i/22;
            ctx.lineTo(x+side*t*width*(.35+rand()), y-height+(height+4)*t);
          }
        }
        ctx.fill();
      }
    }
    ridge([.52,.60,.55,.61,.57,.49,.55,.61,.58,.5,.56,.53,.49,.54,.45],.065,'#535389');
    ridge([.49,.54,.62,.66,.6,.63,.58,.56,.62,.53,.5,.48,.53,.46],.08,'#353d71');
    ridge([.525,.61,.635,.665,.64,.61,.6,.64,.58,.52,.54,.57,.53],.052,'#222d57',6);
    ridge([.57,.63,.67,.69,.67,.65,.62,.61,.63,.64,.59,.56],.032,'#121d3b',10);
    const line = .693*h;
    const lake = ctx.createLinearGradient(0,line,0,h);
    lake.addColorStop(0,'#464875'); lake.addColorStop(.36,'#202e50'); lake.addColorStop(1,'#090e20');
    ctx.fillStyle = lake; ctx.fillRect(0,line,w,h-line);
    for (let i=0; i<w*2; i++) {
      ctx.fillStyle = rand()<.5 ? '#a59ac81c' : '#141d3a44';
      ctx.fillRect(rand()*w,line+rand()**2*h*.32,rand()*30,.25+rand());
    }
    for (const origin of [.11,.16,.44,.51,.82,.94]) {
      for (let i=0;i<24;i++) {
        const x=w*(origin+(rand()-.5)*.054), y=line-rand()*6;
        ctx.fillStyle='#ffcf9eb3'; ctx.fillRect(x,y,rand()*2,1);
        wash(x,y,4,'#ff996b50');
        ctx.fillStyle='#ffba8926'; ctx.fillRect(x,line+rand()**2*24,rand()*3,1);
      }
    }
    ridge([.65,.745,.81,.91,.95,1,1,1,.98,.88,.8,.715,.635],.03,'#0a1229',22);
    ridge([.74,.85,.95,1,1,1,1,1,1,1,.89,.83,.71],.042,'#060c1a',48);
    wash(w*.32,h*.84,h*.5,'#060c1edf');
  }
  let timer;
  window.addEventListener('resize', () => { clearTimeout(timer); timer=setTimeout(paint,150); });
  paint();
})();
