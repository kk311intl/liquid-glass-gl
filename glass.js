// Liquid Glass GL：WebGL 液態玻璃引擎（LiquidGlassGL）、元件玻璃（LiquidGlassControls）與分頁列透鏡（LiquidGlassTabs）。
// 單檔、零相依。MIT License。
/* liquid-glass-gl:begin */
// ---- 液態玻璃 WebGL 引擎（LiquidGlassGL）。
// 做法與光影參考 liquidglass.onemorethink.dev（github.com/bilalgursen/liquid-glass，MIT License）：
// 一個共用的 WebGL2 環境畫所有玻璃。畫布 .lg-stage 鋪在桌布正上方（z-index:-1），每幀擺到目前捲動位置的畫面範圍（absolute，跟著頁面捲動，
// 所以捲動時由合成器和元件一起搬動，不會晚一幀拖影）。跟著頁面捲動的玻璃（flow）直接畫在這張畫布上，玻璃的外形與取樣位置每幀跟著元件重畫，
// 而且每幀不必再複製（手機上複製 WebGL 畫布很慢，捲動時玻璃會跟不上）。元件原本的底色由 CSS 疊在畫布上面。
// flow 玻璃的邊緣光影（亮線、高光、內陰影）只和外形有關，畫進元件自己的 <canvas>（.lg-lens，元件的最後一個子元素；元件本身可捲動時是黏住的第一個子元素），跟著元件捲動、邊框不拖影。
// 固定、黏住或對話框裡的玻璃（overlay）會蓋在其他內容上，整塊玻璃都複製進自己的 <canvas>。
// 捲動容器（例如橫向捲動的列）會裁掉 flow 玻璃超出的部分。
// 桌布（圖片、CSS 漸層、壓暗的內陰影）先畫成紋理，再依各元件原本的 backdrop-filter（模糊、飽和度、亮度）算好磨砂版本。
// 每幀只算：邊緣依 Snell 定律折射（含色散）、元件底色（含外層玻璃的底色與模糊）、靠邊內陰影、邊緣亮線與朝光源的斜面高光。
// 光影強度用 CSS 變數 --lg-gl-rim／--lg-gl-shine／--lg-gl-disp／--lg-gl-shade 調；--lg-gl-frost 是模糊倍率（1＝照 backdrop-filter，越小越通透）；
// --lg-gl-bezel 是邊緣折射帶的最大寬度（px，預設 18），--lg-gl-depth 是折射強度倍率（預設 1）。
// 引擎只看得到桌布、看不到頁面內容；WebGL 不可用、桌布畫不出來或 GPU 環境遺失時，拿掉所有畫布，元件留 CSS 的 backdrop-filter 磨砂。
(()=>{
  'use strict';
  if(window.LiquidGlassGL)return;
  const S={state:'',gl:null,canvas:null,progs:null,src:null,raster:null,key:'',ticket:0,paper:null,frosts:new Map(),
    hosts:new Map(),frame:0,until:0,fails:[],peaks:new Map(),images:new Map(),resizing:0,sizes:null,sizing:0};
  const splitTop=text=>{
    const out=[];let depth=0,start=0;
    for(let i=0;i<text.length;i++){const c=text[i];if(c==='(')depth++;else if(c===')')depth--;else if(c===','&&!depth){out.push(text.slice(start,i).trim());start=i+1;}}
    out.push(text.slice(start).trim());return out.filter(Boolean);
  };
  const cssLength=(value,ref)=>{
    const m=/^(-?[\d.]+)(px|%|vw|vh|vmin|vmax)?$/.exec(String(value).trim());if(!m)return NaN;
    const n=+m[1],vw=innerWidth/100,vh=innerHeight/100;
    return {px:n,'%':n*ref/100,vw:n*vw,vh:n*vh,vmin:n*Math.min(vw,vh),vmax:n*Math.max(vw,vh)}[m[2]||'px'];
  };
  const colorPad=document.createElement('canvas').getContext('2d');
  const rgba=color=>{
    colorPad.fillStyle='#000';colorPad.fillStyle=String(color||'transparent');const v=colorPad.fillStyle;
    if(v[0]==='#')return [parseInt(v.slice(1,3),16),parseInt(v.slice(3,5),16),parseInt(v.slice(5,7),16),1];
    const n=v.match(/[\d.]+/g)?.map(Number)||[0,0,0,0];return [n[0],n[1],n[2],n[3]??1];
  };
  // 色標：補齊沒寫的位置；全透明的色標借鄰近色標的顏色（Canvas 不在預乘空間內插，否則會帶出一圈灰黑）。
  function addStops(grad,parts,length){
    const stops=[];
    for(const part of parts){
      const m=/^((?:[a-z-]+\([^)]*\))|#[0-9a-f]+|[a-z]+)\s*(.*)$/i.exec(part.trim());if(!m)return false;
      const at=m[2].split(/\s+/).filter(Boolean).map(v=>cssLength(v,length)/length);
      if(at.some(Number.isNaN))return false;
      if(!at.length)stops.push({c:rgba(m[1]),at:null});else for(const a of at)stops.push({c:rgba(m[1]),at:a});
    }
    if(stops.length<2)return false;
    if(stops[0].at==null)stops[0].at=0;if(stops.at(-1).at==null)stops.at(-1).at=1;
    for(let i=1;i<stops.length;i++){
      if(stops[i].at==null){let j=i;while(stops[j].at==null)j++;const a=stops[i-1].at,b=stops[j].at;for(let k=i;k<j;k++)stops[k].at=a+(b-a)*(k-i+1)/(j-i+1);}
      stops[i].at=Math.max(stops[i].at,stops[i-1].at);
    }
    stops.forEach((s,i)=>{if(s.c[3]===0){const near=stops[i-1]?.c[3]?stops[i-1]:stops[i+1]?.c[3]?stops[i+1]:null;if(near)s.c=[...near.c.slice(0,3),0];}});
    for(const s of stops)grad.addColorStop(Math.min(1,Math.max(0,s.at)),'rgba('+s.c[0]+','+s.c[1]+','+s.c[2]+','+s.c[3]+')');
    return true;
  }
  function drawGradient(g,layer,w,hgt){
    const m=/^(linear|radial)-gradient\((.*)\)$/s.exec(layer.trim());if(!m)return false;
    let args=splitTop(m[2]);
    if(m[1]==='linear'){
      let angle=Math.PI;const first=args[0],deg=/^(-?[\d.]+)(deg|rad|turn|grad)$/.exec(first);
      if(deg){angle=+deg[1]*{deg:Math.PI/180,rad:1,turn:2*Math.PI,grad:Math.PI/200}[deg[2]];args=args.slice(1);}
      else if(/^to\s/.test(first)){
        const sx=/right/.test(first)?1:/left/.test(first)?-1:0,sy=/bottom/.test(first)?1:/top/.test(first)?-1:0;
        angle=Math.atan2(sx*(sy?hgt:1),-sy*(sx?w:1));args=args.slice(1);
      }
      const dx=Math.sin(angle),dy=-Math.cos(angle),len=Math.abs(w*dx)+Math.abs(hgt*dy),cx=w/2,cy=hgt/2;
      const grad=g.createLinearGradient(cx-dx*len/2,cy-dy*len/2,cx+dx*len/2,cy+dy*len/2);
      if(!addStops(grad,args,len))return false;
      g.fillStyle=grad;g.fillRect(0,0,w,hgt);return true;
    }
    let cx=w/2,cy=hgt/2,rx=0,ry=0,shape='ellipse',size='farthest-corner';
    if(/^(circle|ellipse|closest|farthest|at\s|-?[\d.])/.test(args[0])){
      const [spec,where]=args[0].split(/\s*\bat\b\s*/);args=args.slice(1);
      if(where!=null){
        const pos=where.trim().split(/\s+/),word={left:'0%',center:'50%',right:'100%',top:'0%',bottom:'100%'};
        if(pos.length===1)pos.push('center');
        if(/^(top|bottom)$/.test(pos[0])||/^(left|right)$/.test(pos[1]))pos.reverse();
        cx=cssLength(word[pos[0]]||pos[0],w);cy=cssLength(word[pos[1]]||pos[1],hgt);
      }
      const lengths=[];
      for(const t of (spec||'').trim().split(/\s+/).filter(Boolean)){if(t==='circle'||t==='ellipse')shape=t;else if(/^(closest|farthest)-/.test(t))size=t;else lengths.push(t);}
      if(lengths.length===2){rx=cssLength(lengths[0],w);ry=cssLength(lengths[1],hgt);}
      else if(lengths.length===1){rx=ry=cssLength(lengths[0],w);}
    }
    if(Number.isNaN(cx+cy+rx+ry))return false;
    if(!rx||!ry){
      const near=[Math.min(cx,w-cx),Math.min(cy,hgt-cy)],far=[Math.max(cx,w-cx),Math.max(cy,hgt-cy)];
      const side=/closest/.test(size)?near:far,corner=/corner/.test(size);
      if(shape==='circle')rx=ry=corner?Math.hypot(side[0],side[1]):(/closest/.test(size)?Math.min:Math.max)(side[0],side[1]);
      else{rx=side[0]*(corner?Math.SQRT2:1);ry=side[1]*(corner?Math.SQRT2:1);}
    }
    if(!(rx>0&&ry>0))return true;
    const grad=g.createRadialGradient(0,0,0,0,0,1);if(!addStops(grad,args,rx))return false;
    g.save();g.translate(cx,cy);g.scale(rx,ry);g.fillStyle=grad;g.fillRect(-cx/rx,-cy/ry,w/rx,hgt/ry);g.restore();return true;
  }
  const loadImage=url=>{
    if(!S.images.has(url))S.images.set(url,new Promise(done=>{const img=new Image();img.decoding='async';
      img.onload=()=>done(img);img.onerror=()=>done(null);img.src=url;}));
    return S.images.get(url);
  };
  // 桌布（CSS 背景各層）畫進一張 Canvas2D；scale 是每個 CSS 像素對應幾個紋理像素。畫不出來就回傳 null。
  async function paperRaster(source,scale){
    const {rect,look}=source,w=rect.width,hgt=rect.height,canvas=document.createElement('canvas');
    canvas.width=Math.max(2,Math.round(w*scale));canvas.height=Math.max(2,Math.round(hgt*scale));
    const g=canvas.getContext('2d');g.scale(canvas.width/w,canvas.height/hgt);
    g.fillStyle=look.backgroundColor;g.fillRect(0,0,w,hgt);
    const layers=look.backgroundImage&&look.backgroundImage!=='none'?splitTop(look.backgroundImage):[];
    const sizes=splitTop(look.backgroundSize||'auto'),places=splitTop(look.backgroundPosition||'0% 0%');
    for(let i=layers.length-1;i>=0;i--){
      const layer=layers[i],url=/^url\(\s*(['"]?)(.*?)\1\s*\)$/.exec(layer);
      if(!url){if(!drawGradient(g,layer,w,hgt))return null;continue;}
      const img=await loadImage(url[2]);if(!img||!img.naturalWidth)return null;
      const iw=img.naturalWidth,ih=img.naturalHeight,size=sizes[i%sizes.length].split(/\s+/);let dw=iw,dh=ih;
      if(size[0]==='cover'||size[0]==='contain'){const k=(size[0]==='cover'?Math.max:Math.min)(w/iw,hgt/ih);dw=iw*k;dh=ih*k;}
      else if(size[0]!=='auto'){dw=cssLength(size[0],w);dh=size[1]&&size[1]!=='auto'?cssLength(size[1],hgt):ih*dw/iw;if(Number.isNaN(dw+dh))return null;}
      const place=places[i%places.length].split(/\s+/),at=(v,room)=>/%$/.test(v)?room*parseFloat(v)/100:cssLength(v,room);
      const x=at(place[0]||'50%',w-dw),y=at(place[1]||'50%',hgt-dh);if(Number.isNaN(x+y))return null;
      g.drawImage(img,x,y,dw,dh);
    }
    // 桌布若用一圈大範圍的 inset box-shadow 壓暗：等於整片蓋一層顏色。
    for(const shade of splitTop(look.boxShadow&&look.boxShadow!=='none'?look.boxShadow:'')){
      if(!/\binset\b/.test(shade))continue;
      const color=/^(?:[a-z-]+\([^)]*\)|#[0-9a-f]+|[a-z]+)/i.exec(shade.replace(/\binset\b/,'').trim())?.[0],len=shade.match(/-?[\d.]+px/g)?.map(parseFloat)||[];
      if(color&&len.length>=4&&!len[0]&&!len[1]&&len[3]>=Math.min(w,hgt)/2){g.fillStyle=color;g.fillRect(0,0,w,hgt);}
    }
    return canvas;
  }
  // 頁面設了 scrollbar-gutter:stable 而目前沒有捲軸時，Chrome 的 documentElement.clientWidth 仍回報整個視窗寬，
  // 實際版面（html、fixed 元素）卻少了預留的捲軸寬度。共用畫布若照 clientWidth 開，會被 max-width:100% 壓窄，
  // 整片玻璃水平縮小、越右邊越往左偏。改以 html 的實際排版寬度為準（比 clientWidth 窄時）。
  function pageWidth(){
    const de=document.documentElement,c=de.clientWidth||innerWidth,w=de.getBoundingClientRect().width;
    return w>0&&w<c?w:c;
  }
  // 桌布來源依序：.wallpaper 元素；.console-wallpaper 元素（有背景圖時）；body::before 的背景。底色取頁面的底色。
  function wall(){
    const base=own=>[own,getComputedStyle(document.body).backgroundColor,getComputedStyle(document.documentElement).backgroundColor]
      .find(v=>v&&rgba(v)[3]>0)||'#000';
    const copy=(s,rect,color,shadow)=>({rect,look:{backgroundImage:s.backgroundImage,backgroundSize:s.backgroundSize,
      backgroundPosition:s.backgroundPosition,backgroundColor:color,boxShadow:shadow}});
    const app=document.querySelector('.wallpaper');
    if(app){const c=getComputedStyle(app);return copy(c,app.getBoundingClientRect(),base(c.backgroundColor),'none');}
    const w=document.querySelector('.console-wallpaper'),c=w&&getComputedStyle(w);
    // 底色：桌布元素自己有底色就用（例如 iframe 裡 body 是透明的，底色直接設在桌布元素上），否則取頁面的底色。
    if(c&&c.display!=='none'&&c.backgroundImage!=='none')return copy(c,w.getBoundingClientRect(),base(c.backgroundColor),c.boxShadow);
    const p=getComputedStyle(document.body,'::before'),vw=pageWidth(),vh=innerHeight;
    if(p.display==='none'||p.content==='none'||p.backgroundImage==='none')
      return {rect:new DOMRect(0,0,vw,vh),look:{backgroundImage:'none',backgroundColor:base(null),boxShadow:'none'}};
    const left=parseFloat(p.left)||0,top=parseFloat(p.top)||0;
    return copy(p,new DOMRect(left,top,vw-left-(parseFloat(p.right)||0),vh-top-(parseFloat(p.bottom)||0)),base(null),'none');
  }
  // CSS 的 blur()／saturate()／brightness() 換成模糊半徑與顏色矩陣（與瀏覽器 filter 的定義相同）。
  function frostOf(text){
    const read=(name,fallback)=>{const m=new RegExp(name+'\\(\\s*([\\d.]+)(px|%)?\\s*\\)').exec(text||'');return m?(m[2]==='%'?+m[1]/100:+m[1]):fallback;};
    return {blur:read('blur',0),sat:read('saturate',1),bright:read('brightness',1)};
  }
  const toneOf=f=>{const s=f.sat,b=f.bright;
    return [.213+.787*s,.715-.715*s,.072-.072*s,.213-.213*s,.715+.285*s,.072-.072*s,.213-.213*s,.715-.715*s,.072+.928*s].map(v=>v*b);};
  const VS='#version 300 es\nin vec2 p;out vec2 uv;uniform float flip;void main(){uv=p*.5+.5;if(flip>0.)uv.y=1.-uv.y;gl_Position=vec4(p,0,1);}';
  const BLUR='#version 300 es\nprecision highp float;in vec2 uv;out vec4 o;uniform sampler2D t;uniform vec2 dir;uniform float sigma;uniform mat3 tone;\n'+
    'void main(){vec4 s=vec4(0);float n=0.;for(int i=-12;i<=12;i++){float f=float(i),w=exp(-f*f/(2.*sigma*sigma));s+=texture(t,uv+dir*f)*w;n+=w;}\n'+
    'o=vec4(clamp(tone*(s.rgb/n),0.,1.),1);}';
  const LENS='#version 300 es\nprecision highp float;in vec2 uv;out vec4 o;uniform sampler2D t;uniform vec2 size;uniform vec4 map,tint;\n'+
    'uniform float k,radius,bezel,thick,peak,shift,rim,shine,disp,shade;\n'+
    'float surf(float x){x=clamp(x,0.,1.);return pow(1.-pow(1.-x,4.),.25);}\n'+
    'float box(vec2 c,vec2 h,float r){vec2 q=abs(c)-h+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}\n'+
    'vec3 back(vec2 p){return texture(t,map.xy+clamp(p/size,0.,1.)*map.zw).rgb;}\n'+
    'void main(){vec2 p=uv*size,h=size*.5,c=p-h;float d=box(c,h,radius),inside=-d;\n'+
    // 效能：離邊超過折射帶（bezel ≥ 6px）的像素，折射位移、內陰影、亮線、fresnel、高光都是 0，透明度是 1：
    // 直接輸出桌布＋底色，不算邊緣方向（4 次距離）、只讀 1 次紋理。結果與完整計算逐像素相同。
    'if(inside>=bezel){o=vec4(clamp(mix(back(p),tint.rgb,tint.a),0.,1.),1);return;}\n'+
    'vec2 n=normalize(vec2(box(c+vec2(.5,0),h,radius)-box(c-vec2(.5,0),h,radius),box(c+vec2(0,.5),h,radius)-box(c-vec2(0,.5),h,radius))+1e-6);\n'+
    // 邊緣折射：玻璃邊是 squircle 曲面，光線依 Snell 定律（折射率 1.5）往內偏；紅、藍各偏多一點、少一點（色散）。
    'vec2 off=vec2(0);if(inside<bezel&&peak>0.){float x=max(inside,0.)/bezel,slope=(surf(x+.001)-surf(x-.001))/.002*thick/bezel;\n'+
    'float a=atan(slope),b=asin(sin(a)/1.5);off=-n*(surf(x)*thick+1.)*tan(a-b)/peak*shift;}\n'+
    'vec3 g=vec3(back(p+off*(1.+disp)).r,back(p+off).g,back(p+off*(1.-disp)).b);\n'+
    'g=mix(g,tint.rgb,tint.a);\n'+
    // 靠邊內陰影、邊緣亮線（朝左上光源較亮，對側較弱）、fresnel、斜面最外 1.2px 的高光。
    'float band=1.-smoothstep(0.,bezel*.6,inside);g*=1.-shade*band*band;\n'+
    'vec2 L=vec2(-.7071,-.7071);float face=dot(n,L),rimW=.75;\n'+
    'float line=1.-smoothstep(0.,rimW*1.6,abs(d+rimW*1.8));\n'+
    'g+=vec3(line*(pow(max(face,0.),2.)*.9+pow(max(-face,0.),2.)*.55)*rim);\n'+
    'g+=vec3(pow(1.-smoothstep(0.,bezel,inside),3.)*max(face,0.)*.15*rim);\n'+
    'float along=max(inside,0.)/1.22;if(along<1.)g=mix(g,vec3(1),shine*pow(min(1.,abs(n.x+n.y)/1.4142),1.5)*(1.-pow(along,1.5)));\n'+
    'float alpha=clamp(.5-d*k,0.,1.);o=vec4(clamp(g,0.,1.)*alpha,alpha);}';
  // flow 玻璃的邊緣光影（內陰影、亮線、高光）另外畫進元件自己的畫布：跟著元件一起捲動，邊框不會拖影；尺寸變了才重畫。
  const DECO='#version 300 es\nprecision highp float;in vec2 uv;out vec4 o;uniform vec2 size;uniform float k,radius,bezel,rim,shine,shade;\n'+
    'float box(vec2 c,vec2 h,float r){vec2 q=abs(c)-h+r;return length(max(q,0.))+min(max(q.x,q.y),0.)-r;}\n'+
    'void main(){vec2 p=uv*size,h=size*.5,c=p-h;float d=box(c,h,radius),inside=-d;\n'+
    'vec2 n=normalize(vec2(box(c+vec2(.5,0),h,radius)-box(c-vec2(.5,0),h,radius),box(c+vec2(0,.5),h,radius)-box(c-vec2(0,.5),h,radius))+1e-6);\n'+
    'float band=1.-smoothstep(0.,bezel*.6,inside),s=shade*band*band;\n'+
    'vec2 L=vec2(-.7071,-.7071);float face=dot(n,L),rimW=.75,line=1.-smoothstep(0.,rimW*1.6,abs(d+rimW*1.8));\n'+
    'float w=line*(pow(max(face,0.),2.)*.9+pow(max(-face,0.),2.)*.55)*rim+pow(1.-smoothstep(0.,bezel,inside),3.)*max(face,0.)*.15*rim;\n'+
    'float along=max(inside,0.)/1.22;if(along<1.)w+=(1.-w)*shine*pow(min(1.,abs(n.x+n.y)/1.4142),1.5)*(1.-pow(along,1.5));\n'+
    'w=clamp(w,0.,1.);float alpha=clamp(.5-d*k,0.,1.);o=vec4(vec3(w),w+(1.-w)*s)*alpha;}';
  function ok(){
    if(S.state==='failed')return false;if(S.gl)return true;
    try{
      if(window.matchMedia?.('(prefers-reduced-transparency: reduce)').matches)throw new Error('reduced transparency');
      const canvas=document.createElement('canvas'),gl=canvas.getContext('webgl2',{alpha:true,antialias:false,depth:false,stencil:false,premultipliedAlpha:true,preserveDrawingBuffer:false});
      if(!gl)throw new Error('no webgl2');
      const shader=(type,text)=>{const s=gl.createShader(type);gl.shaderSource(s,text);gl.compileShader(s);if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s));return s;};
      const program=frag=>{const p=gl.createProgram();gl.attachShader(p,shader(gl.VERTEX_SHADER,VS));gl.attachShader(p,shader(gl.FRAGMENT_SHADER,frag));
        gl.bindAttribLocation(p,0,'p');gl.linkProgram(p);if(!gl.getProgramParameter(p,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(p));
        const u={};for(let i=0,n=gl.getProgramParameter(p,gl.ACTIVE_UNIFORMS);i<n;i++){const name=gl.getActiveUniform(p,i).name;u[name]=gl.getUniformLocation(p,name);}
        return {p,u};};
      S.progs={blur:program(BLUR),lens:program(LENS),deco:program(DECO)};
      gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
      canvas.className='lg-stage';canvas.setAttribute('aria-hidden','true');
      canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();fail();});
      S.canvas=canvas;S.gl=gl;listen();return true;
    }catch{S.state='failed';return false;}
  }
  // 改走各頁面原本的做法：拿掉所有畫布與標記，通知頁面重畫。
  function fail(){
    S.state='failed';S.gl=null;cancelAnimationFrame(S.frame);S.frame=0;S.canvas?.remove();S.sizes?.disconnect();
    for(const [host,rec] of S.hosts){rec.wrap.remove();host.removeAttribute('data-lg');delete host.lgLensAt;}
    S.hosts.clear();for(const fn of S.fails)try{fn();}catch{}
  }
  function texture(gl,w,hgt,data,mips){
    const t=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,t);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,mips?gl.LINEAR_MIPMAP_LINEAR:gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
    if(data)gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,data);else gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,w,hgt,0,gl.RGBA,gl.UNSIGNED_BYTE,null);
    if(mips)gl.generateMipmap(gl.TEXTURE_2D);
    return t;
  }
  // 桌布變了：重畫紋理（含 mipmap），各種磨砂版本作廢、用到時再做。做好前沿用舊的。
  // 紋理依螢幕密度取樣（最多 2 倍、長邊 3072），清透的玻璃折射出來的桌布才不會比背景本身模糊。
  async function build(source){
    const ticket=++S.ticket,scale=Math.min(Math.min(2,Math.max(1,window.devicePixelRatio||1)),3072/Math.max(source.rect.width,source.rect.height,1));
    const raster=await paperRaster(source,scale);
    if(ticket!==S.ticket||!S.gl)return;
    if(!raster)return fail();
    try{
      const gl=S.gl;
      if(S.src)gl.deleteTexture(S.src);for(const f of S.frosts.values())gl.deleteTexture(f);S.frosts.clear();
      S.src=texture(gl,raster.width,raster.height,raster,true);S.raster={w:source.rect.width,h:source.rect.height};
      // 換貼圖一律讓 overlay 玻璃的快取失效：否則圖片桌布晚到時，先用舊貼圖畫好的固定玻璃會一直停在舊畫面。
      S.gen=(S.gen||0)+1;
    }catch{return fail();}
    S.state='ready';kick();
  }
  // 一種磨砂（模糊半徑＋飽和度＋亮度）一張紋理：解析度依模糊半徑降低，橫、直各模糊一次，第二次套顏色矩陣。
  function frostTexture(f){
    const key=f.blur.toFixed(1)+'|'+f.sat.toFixed(2)+'|'+f.bright.toFixed(2);
    if(S.frosts.has(key))return S.frosts.get(key);
    const gl=S.gl,{blur}=S.progs,sb=Math.min(1,1280/Math.max(S.raster.w,S.raster.h),f.blur>0?2.5/f.blur:1);
    const w=Math.max(2,Math.round(S.raster.w*sb)),hgt=Math.max(2,Math.round(S.raster.h*sb));
    gl.disable(gl.SCISSOR_TEST);gl.disable(gl.BLEND);
    const mid=texture(gl,w,hgt),out=texture(gl,w,hgt),fb=gl.createFramebuffer();
    gl.useProgram(blur.p);gl.uniform1i(blur.u.t,0);gl.uniform1f(blur.u.flip,0);gl.uniform1f(blur.u.sigma,Math.max(.01,f.blur*sb));gl.viewport(0,0,w,hgt);
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb);
    const pass=(from,to,dir,tone)=>{gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,to,0);gl.bindTexture(gl.TEXTURE_2D,from);
      gl.uniform2f(blur.u.dir,dir[0],dir[1]);gl.uniformMatrix3fv(blur.u.tone,true,tone);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);};
    pass(S.src,mid,[1/w,0],[1,0,0,0,1,0,0,0,1]);pass(mid,out,[0,1/hgt],toneOf(f));
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.deleteFramebuffer(fb);gl.deleteTexture(mid);
    S.frosts.set(key,out);return out;
  }
  // 圓角半徑每種邊寬的曲面最大偏折，用來把偏移量正規化。
  function peakOf(bezel,thick){
    const key=bezel.toFixed(2);if(S.peaks.has(key))return S.peaks.get(key);
    const surface=x=>Math.pow(1-Math.pow(1-Math.min(1,Math.max(0,x)),4),.25);let peak=0;
    for(let i=0;i<=128;i++){const x=i/128,slope=(surface(x+.001)-surface(x-.001))/.002*thick/bezel,enter=Math.atan(slope),leave=Math.asin(Math.sin(enter)/1.5);
      peak=Math.max(peak,(surface(x)*thick+1)*Math.tan(enter-leave));}
    S.peaks.set(key,peak);return peak;
  }
  // 外層玻璃（區塊裡的按鈕、面板裡的控制項）：底色與模糊一起疊進來，看起來才像疊在外層玻璃上。
  function outer(rec){
    for(let node=rec.host.parentNode;node;node=node.parentNode||(node instanceof ShadowRoot?node.host:null)){
      const found=S.hosts.get(node);if(found&&found!==rec)return found;
    }
    return null;
  }
  // 版面、樣式資訊：每次 paint 讀一次（每幀只讀位置與底色）。
  function refresh(rec){
    const host=rec.host,s=getComputedStyle(host),p=rec.pseudo?getComputedStyle(host,rec.pseudo):null;
    const num=(name,fallback)=>{const v=parseFloat(s.getPropertyValue(name));return Number.isFinite(v)?v:fallback;};
    const bl=parseFloat(s.borderLeftWidth)||0,bt=parseFloat(s.borderTopWidth)||0;
    // 畫布外框用 inset 貼齊元件的內框（偽元素玻璃用它自己的 inset），尺寸跟著元件變，不會在縮放視窗時撐寬頁面。
    const at=v=>parseFloat(v)||0;
    const box=p?{t:at(p.top),r:at(p.right),b:at(p.bottom),l:at(p.left),radius:at(p.borderTopLeftRadius)}
      :{t:0,r:0,b:0,l:0,radius:Math.max(0,at(s.borderTopLeftRadius)-bl)};
    rec.meta={box,bl,bt,rim:num('--lg-gl-rim',.6),shine:num('--lg-gl-shine',.5),disp:num('--lg-gl-disp',.18),shade:num('--lg-gl-shade',.12),bezel:num('--lg-gl-bezel',18),depth:num('--lg-gl-depth',1)};
    // 跟著頁面捲動（flow）還是蓋在上面（overlay）：自己或外層是 fixed／sticky、或在對話框裡，就是 overlay。
    // flow 順便記下會裁切它的捲動容器（overflow 不是 visible）。
    let flow=true;const clips=[];
    for(let n=host;n&&n!==document.body&&n!==document.documentElement;n=n.parentElement||(n.parentNode instanceof ShadowRoot?n.parentNode.host:null)){
      const c=n===host?s:getComputedStyle(n);
      if(c.position==='fixed'||c.position==='sticky'||(n.localName==='dialog'&&n.open)){flow=false;break;}
      if(n!==host&&(c.overflowX!=='visible'||c.overflowY!=='visible'))clips.push(n);
    }
    rec.flow=flow;rec.clips=flow?clips:[];
    // static：元件原本沒有定位，CSS 會依這個標記把它改成 relative（畫布才以元件為基準）。已標上又讀到 relative 時是我們自己改的，要保留，
    // 否則每次重畫會在 static／relative 之間來回切換，沒標記的那幾幀畫布會以外層（例如全螢幕的面板外框）為基準、被拉成整個畫面。
    const statik=s.position==='static'||(s.position==='relative'&&rec.marks.split(' ').includes('static'));
    rec.marks=[rec.pseudo?'pseudo':'',flow?'flow':'',statik?'static':''].filter(Boolean).join(' ');
    if(host.hasAttribute('data-lg')&&host.getAttribute('data-lg')!==rec.marks)host.setAttribute('data-lg',rec.marks);
    // 元件自己就是捲動容器（例如可捲動的面板）：畫布容器若在內容裡會跟著內容捲走（下半部沒有玻璃、透出後面的頁面）。
    // 改放成第一個子元素、position:sticky、0×0，黏在捲動視窗的內框左上角（top／left＝內距，捲動前後同一位置，由合成器維持），
    // 畫布再往回移內距、大小等於內框。其他元件照舊：最後一個子元素、inset 貼齊內框。
    const scroller=!p&&(/auto|scroll/.test(s.overflowY)||/auto|scroll/.test(s.overflowX));
    const st=rec.wrap.style,cs=rec.canvas.style;
    if(scroller){
      if(host.firstElementChild!==rec.wrap)host.prepend(rec.wrap);
      const pt=at(s.paddingTop),pl=at(s.paddingLeft);
      rec.wrap.classList.add('lg-sticky');st.inset='';st.top=pt+'px';st.left=pl+'px';st.borderRadius='';
      Object.assign(cs,{width:host.clientWidth+'px',height:host.clientHeight+'px',borderRadius:box.radius+'px'});
      // sticky 的 top／left 從哪裡算（捲動視窗外框或扣掉內距）各瀏覽器不同，但兩種算法下位置都固定：量一次實際落點，把畫布移回內框左上角。
      const off=rec.stickyOff||(rec.stickyOff=[-pl,-pt]);cs.left=off[0]+'px';cs.top=off[1]+'px';
      const hr=host.getBoundingClientRect(),kr=rec.canvas.getBoundingClientRect(),sx=hr.width/(host.offsetWidth||hr.width||1),sy=hr.height/(host.offsetHeight||hr.height||1);
      const ex=(kr.left-hr.left)/sx-host.clientLeft,ey=(kr.top-hr.top)/sy-host.clientTop;
      if(Math.abs(ex)>.5||Math.abs(ey)>.5){off[0]-=ex;off[1]-=ey;cs.left=off[0]+'px';cs.top=off[1]+'px';}
    }else{
      if(host.lastElementChild!==rec.wrap)host.append(rec.wrap);
      if(rec.wrap.classList.contains('lg-sticky')){rec.wrap.classList.remove('lg-sticky');rec.stickyOff=null;st.top=st.left='';Object.assign(cs,{top:'',left:'',width:'',height:'',borderRadius:''});}
      st.inset=box.t+'px '+box.r+'px '+box.b+'px '+box.l+'px';st.borderRadius=box.radius+'px';
    }
  }
  // 底色（每幀讀，跟得上 hover 與按下時的過渡）：由外層往內疊成一層。偽元素玻璃的底色在畫布上面，不另外算。
  function tintOf(rec){
    const chain=[];for(let r=rec;r;r=r.parent)chain.unshift(r);
    let color=[0,0,0],alpha=0;
    for(const r of chain){
      if(r.pseudo)continue;
      const c=rgba(getComputedStyle(r.host).backgroundColor),a=c[3];if(!a)continue;
      const keep=alpha*(1-a);alpha=alpha+a-alpha*a;color=color.map((v,i)=>alpha?(v*keep+c[i]/255*a)/alpha:0);
    }
    return [...color,alpha];
  }
  function frostFor(rec){
    let blur2=0;for(let r=rec;r;r=r.parent)blur2+=r.frost.blur*r.frost.blur;
    return {blur:Math.round(Math.sqrt(blur2)*2)/2,sat:rec.frost.sat,bright:rec.frost.bright};
  }
  // 共用畫布對齊畫面：緩衝區＝畫面 CSS 尺寸×dpr，掛在 body 最後（同為 z-index:-1 時畫在桌布上面）。
  function stage(){
    const c=S.canvas,dpr=Math.min(2,devicePixelRatio||1),vw=pageWidth(),full=Math.max(innerHeight,document.documentElement.clientHeight);
    const vh=S.band?Math.min(full,S.band.h):full;
    const W=Math.max(1,Math.round(vw*dpr)),H=Math.max(1,Math.round(vh*dpr));
    if(c.width!==W||c.height!==H){c.width=W;c.height=H;c.style.width=W/dpr+'px';c.style.height=H/dpr+'px';}
    if(c.parentNode!==document.body)document.body.append(c);
    return {W,H,dpr,vw,vh};
  }
  // 共用畫布放在頁面裡（absolute）、每幀擺到目前的捲動位置：頁面捲動由合成器同步搬動畫布和元件，玻璃不會落後拖影。
  // 畫布底不超過內容底（不算 fixed 的元素），頁面不會因此變長；包含塊的原點不假設，量到偏差就修正。回傳畫布左上角的畫面座標。
  function place(H,dpr){
    // iPhone 回彈時 scrollX/scrollY 會是負數（頂端下拉）或超過最大值（底部上推），元件的 getBoundingClientRect 也跟著位移。
    // 畫布本身只擺在 0 以下、內容底以上；但位移（S.off）與原點校正一定要用真實捲動量，否則玻璃與桌布錯開回彈的距離、原點也被誤校正。
    const c=S.canvas,rx=scrollX,ry=scrollY,sx=Math.max(0,rx),sy=Math.max(0,ry),de=document.documentElement;
    let bottom=de.clientHeight;
    for(const n of document.body.children){
      if(n===c||n.localName==='script'||n.localName==='style')continue;
      const r=n.getBoundingClientRect();if(!r.height||getComputedStyle(n).position==='fixed')continue;
      bottom=Math.max(bottom,r.bottom+ry);
    }
    const tx=sx,ty=Math.max(0,Math.min(S.band?S.band.top:sy,bottom-H/dpr)),o=S.origin||(S.origin=[0,0]);
    // absolute 元素會算進頁面的捲動範圍：視窗剛變窄、還沒重畫前先由 max-width 夾在視窗內，不會出現橫向捲動。
    // 高度不能夾：iPhone 收起網址列後 innerHeight 比版面視窗高，夾住會把畫布垂直壓扁、玻璃越往下越偏（垂直方向由上面的「不超過內容底」保護）。
    if(c.style.position!=='absolute')Object.assign(c.style,{position:'absolute',maxWidth:'100%',maxHeight:'none'});
    const set=()=>{const v='translate('+(tx-o[0])+'px,'+(ty-o[1])+'px)';if(c.style.transform!==v)c.style.transform=v;};
    set();
    const r=c.getBoundingClientRect(),ex=r.left+rx-tx,ey=r.top+ry-ty;
    if(Math.abs(ex)>.5||Math.abs(ey)>.5){o[0]+=ex;o[1]+=ey;set();}
    return S.off=[tx-rx,ty-ry];
  }
  // 一塊玻璃的 shader 參數（尺寸用 CSS 像素，k＝每 CSS 像素幾個裝置像素）。
  function lensUniforms(rec,w,hgt,r,k,left,top,sx,sy,tint,plain){
    const gl=S.gl,{lens}=S.progs,m=rec.meta,paper=S.paper;
    const radius=Math.min(r,w/2,hgt/2),bezel=Math.max(6,Math.min(m.bezel,Math.min(w,hgt)*.3)),thick=bezel*.9;
    gl.useProgram(lens.p);gl.uniform1i(lens.u.t,0);gl.uniform1f(lens.u.flip,1);gl.uniform2f(lens.u.size,w,hgt);gl.uniform1f(lens.u.k,k);
    gl.uniform1f(lens.u.radius,radius);gl.uniform1f(lens.u.bezel,bezel);gl.uniform1f(lens.u.thick,thick);gl.uniform1f(lens.u.peak,peakOf(bezel,thick));
    gl.uniform1f(lens.u.shift,bezel*1.5*127/255*m.depth);gl.uniform4f(lens.u.tint,tint[0],tint[1],tint[2],tint[3]);
    gl.uniform1f(lens.u.rim,plain?0:m.rim);gl.uniform1f(lens.u.shine,plain?0:m.shine);gl.uniform1f(lens.u.disp,m.disp);gl.uniform1f(lens.u.shade,plain?0:m.shade);
    gl.uniform4f(lens.u.map,(left-paper.left)/paper.width,(top-paper.top)/paper.height,w*sx/paper.width,hgt*sy/paper.height);
  }
  // 畫一幀：只畫畫面上（上下多留 120px）的玻璃；取樣範圍用元件「看得到的」位置（含按下時的縮放），所以背景永遠對齊桌布。
  // 先畫 overlay（在共用畫布左下角畫好、複製進元件自己的畫布），最後清掉整張畫布、畫 flow（外層先畫，內層疊在上面）。
  // 第一次畫好才標上 data-lg（CSS 才關掉元件原本的 backdrop-filter），所以畫好前一直是原本的樣子。
  const LAG=2;
  function draw(){
    const gl=S.gl,paper=S.paper;if(!gl||S.state!=='ready'||!paper||!S.src)return;
    const {W,H,dpr,vw,vh}=stage(),margin=120,flows=[],vt=S.band?S.band.top:0;
    S.drawn=where();
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.clearColor(0,0,0,0);
    for(const [host,rec] of S.hosts){
      if(!host.isConnected){S.hosts.delete(host);continue;}
      const m=rec.meta;if(!m||rec.wrap.parentNode!==host)continue;
      const r=host.getBoundingClientRect(),i=m.box,b={x:i.l,y:i.t,w:host.clientWidth-i.l-i.r,h:host.clientHeight-i.t-i.b,r:i.radius};
      if(!r.width||b.w<2||b.h<2||r.bottom<vt-margin||r.top>vt+vh+margin||r.right<-margin||r.left>vw+margin)continue;
      const sx=r.width/(host.offsetWidth||r.width),sy=r.height/(host.offsetHeight||r.height);
      const left=r.left+(m.bl+b.x)*sx,top=r.top+(m.bt+b.y)*sy;
      const frost=frostFor(rec);let tex;try{tex=frostTexture(frost);}catch{return fail();}
      const k=Math.min(dpr,Math.sqrt(1.5e6/(b.w*b.h)),W/b.w,H/b.h),cw=Math.max(1,Math.round(b.w*k)),ch=Math.max(1,Math.round(b.h*k));
      if(rec.flow){
        const key=[cw,ch,b.r,m.rim,m.shine,m.shade,m.bezel].join('|');
        if(rec.decoKey!==key){
          const c=rec.canvas,{deco}=S.progs,radius=Math.min(b.r,b.w/2,b.h/2),bezel=Math.max(6,Math.min(m.bezel,Math.min(b.w,b.h)*.3));
          if(c.width!==cw||c.height!==ch){c.width=cw;c.height=ch;}
          gl.disable(gl.BLEND);gl.enable(gl.SCISSOR_TEST);gl.scissor(0,0,cw,ch);gl.viewport(0,0,cw,ch);gl.clear(gl.COLOR_BUFFER_BIT);
          gl.useProgram(deco.p);gl.uniform1f(deco.u.flip,1);gl.uniform2f(deco.u.size,b.w,b.h);gl.uniform1f(deco.u.k,k);gl.uniform1f(deco.u.radius,radius);
          gl.uniform1f(deco.u.bezel,bezel);gl.uniform1f(deco.u.rim,m.rim);gl.uniform1f(deco.u.shine,m.shine);gl.uniform1f(deco.u.shade,m.shade);
          gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
          const g=rec.ctx||(rec.ctx=c.getContext('2d'));g.clearRect(0,0,cw,ch);g.drawImage(S.canvas,0,H-ch,cw,ch,0,0,cw,ch);rec.decoKey=key;
        }
        rec.overlayKey=null;flows.push({rec,host,b,sx,sy,left,top,tex});continue;
      }
      // 效能（參考 bilalgursen/liquid-glass：結果會和畫布上一模一樣的那一幀不畫）：overlay 玻璃（固定的側欄、黏住的標題列與其中的按鈕）
      // 畫的是固定在畫面上的桌布，頁面捲動時位置、尺寸、底色、磨砂、桌布都沒變，畫出來和上一幀相同。
      // 每幀重畫並從 WebGL 複製進自己的畫布是整個引擎最貴的一步：這些輸入全部相同就跳過；滑過、按下（底色、縮放）或換桌布時照常重畫。
      const c=rec.canvas,tint=tintOf(rec);
      const key=[cw,ch,k,left,top,sx,sy,b.w,b.h,b.r,tint.join(','),frost.blur,frost.sat,frost.bright,S.key,S.gen,paper.left,paper.top,paper.width,paper.height,
        m.rim,m.shine,m.disp,m.shade,m.bezel,m.depth].join('|');
      if(rec.overlayKey===key&&c.width===cw&&c.height===ch&&host.hasAttribute('data-lg'))continue;
      if(c.width!==cw||c.height!==ch){c.width=cw;c.height=ch;}
      gl.disable(gl.BLEND);gl.enable(gl.SCISSOR_TEST);gl.scissor(0,0,cw,ch);gl.viewport(0,0,cw,ch);gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindTexture(gl.TEXTURE_2D,tex);lensUniforms(rec,b.w,b.h,b.r,k,left,top,sx,sy,tint);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      const g=rec.ctx||(rec.ctx=c.getContext('2d'));
      g.clearRect(0,0,cw,ch);g.drawImage(S.canvas,0,H-ch,cw,ch,0,0,cw,ch);
      c.lensAt=[left-paper.left,top-paper.top];  // 給測試讀：這一幀對到桌布的哪裡
      rec.decoKey=null;rec.overlayKey=key;c.lgDraws=(c.lgDraws||0)+1;  // lgDraws 給測試讀：重畫了幾次
      if(!host.hasAttribute('data-lg'))host.setAttribute('data-lg',rec.marks);
    }
    const [ox,oy]=place(H,dpr),SW=W/dpr,SH=H/dpr;
    gl.disable(gl.SCISSOR_TEST);gl.viewport(0,0,W,H);gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.enable(gl.SCISSOR_TEST);
    flows.sort((a,b)=>a.rec.depth-b.rec.depth);
    for(const f of flows){
      const {rec,host,b}=f,now=performance.now(),p=rec.prev,live=p&&now-p[2]<90;
      // 頁面捲動時畫布跟著頁面走；元件在捲動容器裡（例如橫向捲動的列）移動時，畫布仍會晚一兩幀：
      // 只畫這一幀和預估下一幀位置的交集（移動量的兩倍），玻璃就不會超出元件；停下後恢復完整外形。位置以頁面座標比較。
      const gx=f.left+scrollX,gy=f.top+scrollY,dx=live?gx-p[0]:0,dy=live?gy-p[1]:0;rec.prev=[gx,gy,now];
      const ax=Math.min(Math.abs(dx)*LAG,b.w*f.sx/3),ay=Math.min(Math.abs(dy)*LAG,b.h*f.sy/3);
      f.left+=dx>0?ax:0;f.top+=dy>0?ay:0;
      const w=b.w*f.sx-ax,hgt=b.h*f.sy-ay;
      if(ax||ay)S.until=Math.max(S.until,now+120);
      const L=f.left-ox,T=f.top-oy;   // 畫布座標
      let x0=Math.max(0,L),y0=Math.max(0,T),x1=Math.min(SW,L+w),y1=Math.min(SH,T+hgt);
      for(const clip of rec.clips){const c=clip.getBoundingClientRect();x0=Math.max(x0,c.left-ox);y0=Math.max(y0,c.top-oy);x1=Math.min(x1,c.right-ox);y1=Math.min(y1,c.bottom-oy);}
      if(x1-x0<.5||y1-y0<.5)continue;
      const X=Math.round(L*dpr),Y=Math.round(T*dpr),VW=Math.max(1,Math.round((L+w)*dpr)-X),VH=Math.max(1,Math.round((T+hgt)*dpr)-Y);
      const sx0=Math.floor(x0*dpr),sy0=Math.floor(y0*dpr);
      gl.scissor(sx0,H-Math.ceil(y1*dpr),Math.ceil(x1*dpr)-sx0,Math.ceil(y1*dpr)-sy0);gl.viewport(X,H-Y-VH,VW,VH);
      gl.bindTexture(gl.TEXTURE_2D,f.tex);lensUniforms(rec,VW/dpr,VH/dpr,b.r*Math.min(f.sx,f.sy),dpr,X/dpr+ox,Y/dpr+oy,1,1,[0,0,0,0],true);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      host.lgLensAt=[X/dpr+ox-paper.left,Y/dpr+oy-paper.top];  // 給測試讀
      if(!host.hasAttribute('data-lg'))host.setAttribute('data-lg',rec.marks);
    }
    gl.disable(gl.SCISSOR_TEST);gl.disable(gl.BLEND);
  }
  // 給測試讀：畫一幀後讀共用畫布上某一點（CSS 座標）的顏色。
  function probe(x,y){
    if(!S.gl||S.state!=='ready')return null;draw();
    const dpr=Math.min(2,devicePixelRatio||1),px=new Uint8Array(4);
    const [ox,oy]=S.off||[0,0];x-=ox;y-=oy;
    S.gl.readPixels(Math.round(x*dpr),S.canvas.height-1-Math.round(y*dpr),1,1,S.gl.RGBA,S.gl.UNSIGNED_BYTE,px);return [...px];
  }
  // 停下後沒回正就重畫：甩動時最後一個捲動事件之後，頁面可能還在動（iPhone 慣性、網址列伸縮、回彈），
  // 最後畫的那一格停在途中的位置，玻璃裡的桌布就一直錯開，要等下一次操作才對齊。
  // 每次畫的時候記下捲動與視窗狀態；最後一次捲動後 80／150／400／1000ms 與 scrollend 各比一次，不同就補畫。
  function where(){
    const v=window.visualViewport;
    return [scrollX,scrollY,innerWidth,innerHeight,document.documentElement.clientHeight,v?v.offsetLeft:0,v?v.offsetTop:0,v?v.scale:1,v?v.height:0].map(n=>Math.round(n*4)/4).join(',');
  }
  let settling=[];
  function settle(){
    for(const id of settling)clearTimeout(id);
    settling=[80,150,400,1000].map(ms=>setTimeout(check,ms));
  }
  function check(){
    if(S.state!=='ready'||flat()||S.frame)return;
    if(S.drawn!==where())kick(150);
  }
  function kick(ms=0){
    if(ms)S.until=Math.max(S.until,performance.now()+ms);
    if(S.frame||S.state!=='ready'||flat())return;
    S.frame=requestAnimationFrame(function tick(){S.frame=0;if(S.state!=='ready')return;draw();if(performance.now()<S.until)S.frame=requestAnimationFrame(tick);});
  }
  // 登記一個玻璃元件（重複呼叫沒關係；畫在哪裡由 paint 判斷）。pseudo：玻璃畫在元件的 ::before。
  // 底色是圖片或漸層的元件不掛（保留原樣）。磨砂取自元件此刻的 backdrop-filter。
  function attach(host,opt={},owner=null){
    if(!ok())return false;
    let rec=S.hosts.get(host);
    if(!rec){
      const pseudo=opt.pseudo||'',s=getComputedStyle(host,pseudo||null);
      if(!pseudo&&s.backgroundImage&&s.backgroundImage!=='none')return false;
      const filter=s.backdropFilter&&s.backdropFilter!=='none'?s.backdropFilter:s.webkitBackdropFilter||'';
      const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
      const wrap=document.createElement('span');wrap.className='lg-lens';wrap.setAttribute('aria-hidden','true');wrap.append(canvas);
      const marks=[pseudo?'pseudo':'',getComputedStyle(host).position==='static'?'static':''].filter(Boolean).join(' ');
      const frost=frostOf(filter),scale=parseFloat(getComputedStyle(host).getPropertyValue('--lg-gl-frost'));
      if(Number.isFinite(scale)&&scale>=0)frost.blur*=scale;
      rec={host,pseudo,wrap,canvas,ctx:null,frost,meta:null,parent:null,depth:0,flow:false,clips:[],marks,owner,overlayKey:null,decoKey:null};
      S.hosts.set(host,rec);
      // 2D 畫布在記憶體吃緊時可能被瀏覽器清掉（還原後是空白）：輸入沒變也要重畫，不能沿用快取。
      canvas.addEventListener('contextrestored',()=>{rec.overlayKey=null;rec.decoKey=null;kick(150);});
      // 元件尺寸變了（例如面板先打開、資料載入後才長高）就重畫，否則畫布會停在舊尺寸、被 CSS 拉長。
      if(!S.sizes&&window.ResizeObserver)S.sizes=new ResizeObserver(()=>{if(!S.sizing)S.sizing=requestAnimationFrame(()=>{S.sizing=0;paint();});});
      S.sizes?.observe(host);
    }
    return true;
  }
  function detach(host){
    const rec=S.hosts.get(host);if(!rec)return;
    rec.wrap.remove();host.removeAttribute('data-lg');delete host.lgLensAt;S.hosts.delete(host);S.sizes?.unobserve(host);
  }
  // 每個呼叫端（owner）只管自己那份清單：清單裡的掛上，之前掛過、這次不在清單裡的拿掉（例如切到別的分頁），然後畫一次。
  // items：元件，或 [元件, {pseudo}]。
  // 減少動態效果（html[data-reduce-motion] 屬性或系統設定）：不算折射，只留 CSS 原本的磨砂（backdrop-filter）。
  // 卸下所有玻璃、藏起共用畫布，但不是失效（不呼叫 onFail）；關掉時依各呼叫端最後交來的清單重新掛上。
  const flatQuery=window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const flat=()=>document.documentElement.hasAttribute('data-reduce-motion')||!!flatQuery?.matches;
  const lists=new Map();let flatNow=null;
  function flatten(){
    const on=flat();if(on===flatNow)return;flatNow=on;
    if(S.canvas)S.canvas.style.display=on?'none':'';
    if(on){for(const host of [...S.hosts.keys()])detach(host);cancelAnimationFrame(S.frame);S.frame=0;return;}
    if(!ok())return;
    for(const [owner,items] of lists)sync(owner,items.filter(item=>(Array.isArray(item)?item[0]:item).isConnected));
  }
  const flatChanged=()=>{flatten();window.dispatchEvent(new CustomEvent('liquid-glass-flat'));};
  new MutationObserver(flatChanged).observe(document.documentElement,{attributes:true,attributeFilter:['data-reduce-motion']});
  flatQuery?.addEventListener?.('change',flatChanged);
  function sync(owner,items){
    if(!ok())return false;
    lists.set(owner,items);
    if(flat()){flatNow=true;if(S.canvas)S.canvas.style.display='none';for(const [host,rec] of [...S.hosts])if(rec.owner===owner)detach(host);return true;}
    flatNow=false;if(S.canvas)S.canvas.style.display='';
    const keep=new Set();
    for(const item of items){const [host,opt]=Array.isArray(item)?item:[item,{}];if(attach(host,opt,owner))keep.add(host);}
    for(const [host,rec] of S.hosts)if(rec.owner===owner&&!keep.has(host))detach(host);
    paint();return true;
  }
  // 版面變了（掛上新元件、換桌布、改尺寸）：重讀樣式與桌布，立刻畫一次（在呼叫端的 rAF 裡呼叫，新元件同一幀就有玻璃）。
  function paint(){
    if(!ok()||flat())return;
    const source=wall();S.paper=source.rect;
    const key=JSON.stringify([source.look,Math.round(source.rect.width),Math.round(source.rect.height)]);
    // 桌布還沒有尺寸（例如桌布元素還沒排版）：先不做紋理，等有尺寸再做；當成失效會讓整頁永久關掉玻璃。
    if(key!==S.key&&source.rect.width>=1&&source.rect.height>=1){S.key=key;build(source);}
    for(const [host,rec] of S.hosts){if(!host.isConnected){S.hosts.delete(host);S.sizes?.unobserve(host);continue;}refresh(rec);}
    for(const rec of S.hosts.values())rec.parent=outer(rec);
    for(const rec of S.hosts.values()){let d=0;for(let r=rec.parent;r;r=r.parent)d++;rec.depth=d;}
    draw();
  }
  // 帶狀繪製（給被撐成內容全高、自己不捲動的 iframe 用）：iframe 的視窗就是整頁，每次捲動都 paint() 會重讀全部樣式、整頁重畫。
  // 改由外層頁面傳入 iframe 目前在畫面上的那一段（iframe 座標的頂端與高度）：共用畫布只涵蓋這一段、段外的玻璃不畫；
  // 位置更新只重新量桌布並重畫，不重讀樣式。top／height 不是有效數字時取消帶狀繪製。
  function view(top,height,redraw=true){
    S.band=Number.isFinite(top)&&Number.isFinite(height)&&height>0?{top:Math.max(0,top),h:height}:null;
    if(!S.gl||flat())return;
    S.paper=wall().rect;
    if(redraw&&S.state==='ready')draw();
  }
  let listening=false;
  function listen(){
    if(listening)return;listening=true;
    const opts={capture:true,passive:true};
    addEventListener('scroll',()=>{kick(150);settle();},opts);
    addEventListener('scrollend',check,opts);
    const vv=window.visualViewport;
    if(vv)for(const type of ['resize','scroll'])vv.addEventListener(type,()=>{kick(150);settle();},{passive:true});
    addEventListener('resize',()=>{cancelAnimationFrame(S.resizing);S.resizing=requestAnimationFrame(paint);});
    // 開關、滑桿、分段（控制項引擎自己畫）上的按壓與過渡不改變任何面板玻璃的形狀：不必整片重畫，否則手機上動畫會掉幀。
    // 焦點移向控制項的 focusout 也算。
    const mine=n=>n instanceof Element&&!!n.closest('[data-lgc],.lgc-wrap');
    const own=event=>mine(event.target)||event.type==='focusout'&&mine(event.relatedTarget);
    for(const type of ['pointerdown','pointerup','pointercancel'])addEventListener(type,event=>{if(!own(event))kick(450);},opts);
    for(const type of ['pointerover','pointerout','focusin','focusout'])addEventListener(type,event=>{if(!own(event))kick(300);},opts);
    addEventListener('transitionrun',event=>{if(!own(event))kick(700);},opts);addEventListener('animationstart',event=>{if(!own(event))kick(1200);},opts);
  }
  window.LiquidGlassGL={ok,flat,off:()=>S.off,sync,attach,detach,paint,view,kick,probe,onFail:fn=>{S.fails.push(fn);},ready:()=>S.state==='ready'};
})();
/* liquid-glass-gl:end */
/* liquid-glass-controls:begin */
// 元件級液態玻璃（開關、滑桿、分段控制）：移植 liquidglass.onemorethink.dev（bilalgursen/liquid-glass，MIT）的控制項做法。
// 每個控制項旁放一張 <canvas>：下層（bg）用 Canvas2D 畫出軌道、填色與文字，上層（fg）畫壓在玻璃上的文字；
// 一個共用的 WebGL2 繪圖環境用同一支透鏡著色器畫出折射後的結果，再複製到各控制項的 canvas。
// 原生元件照常負責點擊、鍵盤與狀態，canvas 不吃指標事件；只在動畫中重畫，靜止時不耗電。
// 沒有 WebGL2 或著色器失敗就整個退回原生樣式（移除 data-lgc）。
(()=>{
  if(window.LiquidGlassControls)return;
  const SWITCH='.control-switch,.toggle-switch,.nas-child-switch,.runtime-switch,input.ios-switch';
  const RANGE='input[type=range].ios-range';
  const SEGMENTS='.segments';
  const ALL=SWITCH+','+RANGE+','+SEGMENTS;
  const saturate=v=>Math.max(0,Math.min(1,v)),lerp=(a,b,t)=>a+(b-a)*t;
  // 參考實作的彈簧（physics.ts stepSpring）。
  function spring(s,target,omega,zeta,dt){
    const d=s.x-target;
    if(zeta>.9995){const b=s.v+omega*d,e=Math.exp(-omega*dt);s.x=target+(d+b*dt)*e;s.v=(s.v-omega*b*dt)*e;}
    else{const wd=omega*Math.sqrt(1-zeta*zeta),b=(s.v+zeta*omega*d)/wd,e=Math.exp(-zeta*omega*dt),c=Math.cos(wd*dt),n=Math.sin(wd*dt),x=(d*c+b*n)*e;
      s.x=target+x;s.v=e*wd*(b*c-d*n)-zeta*omega*x;}
    const settled=Math.abs(s.x-target)<5e-4*Math.max(1,Math.abs(target))&&Math.abs(s.v)<.005;
    if(settled){s.x=target;s.v=0;}
    return !settled;
  }
  const PRESS={omega:16,zeta:.6};
  const OPTICS={refraction:37,restRefraction:6,bevelWidth:62,cornerRadius:126,magnification:0,dispersion:.12,blurCenter:.35,blurEdge:2.2,
    frostBlur:4,rimIntensity:.55,topReflection:.3,innerShading:.1,causticStrength:.08,shadowOpacity:.12,shadowSoftness:34,shadowOffset:22};
  const scaled=(o,k)=>({...o,refraction:o.refraction*k,restRefraction:o.restRefraction*k,bevelWidth:o.bevelWidth*k,shadowSoftness:o.shadowSoftness*k,shadowOffset:o.shadowOffset*k});
  // 靜止的小膠囊（霧白）↔ 按住時放大的清透透鏡（physics.ts pressedLens）。
  function pressedLens(press,rest,lens,frostAtRest,o){
    const p=Math.max(-.12,Math.min(1.15,press)),pc=saturate(press),hx=lerp(rest.w/2,lens.w/2,p),hy=lerp(rest.h/2,lens.h/2,p);
    const frost=frostAtRest*(1-pc),clear=1-frost;
    return {hx,hy,radius:Math.min(lerp(rest.h/2,o.cornerRadius,pc),Math.min(hx,hy)-1),bevel:Math.max(lerp(rest.h*.42,o.bevelWidth,pc),2),
      refract:lerp(o.restRefraction,o.refraction,pc)*lerp(.06,1,clear),mag:o.magnification*pc,disp:o.dispersion*clear,
      blurC:lerp(o.blurCenter,o.frostBlur,frost),blurE:lerp(o.blurEdge,o.frostBlur,frost),frost,rim:o.rimIntensity*lerp(.04,1,clear),
      caustic:o.causticStrength*clear,inner:o.innerShading*clear,topRefl:o.topReflection*clear,
      shOp:o.shadowOpacity*lerp(.55,1,pc)*clear,shSoft:o.shadowSoftness*lerp(.6,1,pc),shOff:o.shadowOffset*lerp(.5,1,pc)};
  }
  const VERT=`#version 300 es
in vec2 aPos;out vec2 vUv;void main(){vUv=aPos*.5+.5;gl_Position=vec4(aPos,0.,1.);}`;
  // 透鏡著色器：參考實作 runtime.ts 的 FRAGMENT（同樣的高度場、折射、色散、霧面、內陰影、邊光、焦散與陰影）。
  // 差別：沒畫到的地方保持透明（頁面本身是玻璃，不能填成一塊不透明的底色），輸出為預乘 alpha。
  const FRAG=`#version 300 es
precision highp float;
uniform vec2 uSize;uniform float uUnit;uniform vec2 uCenter;uniform vec2 uStretch;uniform vec2 uHalf;uniform float uRadius;uniform float uBevel;
uniform float uRefract;uniform vec2 uShift;uniform float uMag;uniform float uDisp;uniform float uBlurC;uniform float uBlurE;uniform float uBlurShift;
uniform float uTopRefl;uniform vec3 uFrostCenter;uniform vec3 uFrostEdge;uniform float uFrost;uniform float uInner;uniform float uDevicePx;
uniform float uRim;uniform float uCaustic;uniform float uFgHide;uniform float uShSoft;uniform float uShOff;uniform float uShOp;
uniform sampler2D uBack;uniform sampler2D uFront;
in vec2 vUv;out vec4 outColor;
float box(vec2 l){vec2 q=abs(l)-uHalf+vec2(uRadius);return length(max(q,0.))+min(max(q.x,q.y),0.)-uRadius;}
float height(vec2 l){return sqrt(1.-pow(1.-pow(clamp(-box(l)/uBevel,0.,1.),.7142857142857143),2.));}
vec4 back(vec2 at,float lod){vec2 uv=clamp(vec2(at.x/uSize.x,1.-at.y/uSize.y),vec2(.0005),vec2(.9995));return textureLod(uBack,uv,lod);}
void main(){
  vec2 px=vec2(vUv.x,1.-vUv.y)*uSize;vec2 p=px/uUnit;
  vec4 base=texture(uBack,vUv);
  vec2 local=(p-uCenter)/uStretch;
  float dist=box(local);
  float h=height(local);
  vec3 normal=normalize(vec3(-(vec2(height(local+vec2(1.25,0.))-h,height(local+vec2(0.,1.25))-h)/1.25)*42.,1.));
  float depth=clamp(1.-h,0.,1.);
  float edge=smoothstep(uBevel*.35,0.,-dist);
  vec2 sdfDir=normalize(vec2(box(local+vec2(1.25,0.))-dist,box(local+vec2(0.,1.25))-dist));
  vec2 refr=-(sdfDir*uRefract)*pow(edge,1.6);
  vec2 origin=uCenter+uShift;
  vec2 mag=local*(1./(uMag*h+1.));
  float disp=uDisp*.35;
  float lod=max(mix(uBlurC,uBlurE,pow(edge,1.3))+uBlurShift,0.);
  vec4 tR=back((origin+mag+refr*(1.+disp))*uUnit,lod);
  vec4 tG=back((origin+mag+refr)*uUnit,lod);
  vec4 tB=back((origin+mag+refr*(1.-disp))*uUnit,lod);
  vec3 glass=vec3(tR.r,tG.g,tB.b);
  float alpha=tG.a;
  // 紋理是預乘 alpha（UNPACK_PREMULTIPLY_ALPHA）：整段都在預乘空間算（磨砂是不透明色、邊緣高光是加光，混合都正確），輸出不再乘 alpha。
  // 不可「先除 alpha 還原原色」：模糊取樣的軌道邊緣 alpha 很小，除完變成全飽和的顏色，再被磨砂與高光把 alpha 拉高，透鏡外圍會發出一圈色光；
  // 輸出也不能再乘一次 alpha，否則半透明的分段軌道會被壓暗兩次。
  float nx=local.x/uHalf.x;
  glass*=pow(clamp(vec3(1.)-vec3(1.,1.,.72)*vec3(smoothstep(.75,-.05,local.y/uHalf.y)*(nx*-.12+1.)*uTopRefl*.6+.02),vec3(0.),vec3(1.)),vec3(.45454545454545453));
  glass=mix(glass,mix(uFrostCenter,uFrostEdge,pow(depth,1.6)),uFrost);
  alpha=mix(alpha,1.,uFrost);
  float up=clamp(-sdfDir.y,0.,1.),left=clamp(-sdfDir.x,0.,1.),right=clamp(sdfDir.x,0.,1.),down=clamp(sdfDir.y,0.,1.);
  glass*=pow(clamp(1.-smoothstep(uBevel*-.19,uBevel*-.024,dist)*(up+left*.6+right*.3+down*.15)*uInner*2.2,0.,1.),.45454545454545453);
  glass*=pow(clamp(1.-smoothstep(uBevel*-.73,uBevel*-.13,dist)*left*uInner*2.,0.,1.),.45454545454545453);
  glass*=pow(clamp(1.-exp(-pow((dist+uBevel*.45)/(uBevel*.26),2.))*(right*.9+up*.5+left*.4+down*.3)*uInner*1.5,0.,1.),.45454545454545453);
  vec3 rimCol=mix(vec3(1.),mix(vec3(.82,.9,1.08),vec3(1.2,.95,.78),smoothstep(.1,-.5,nx)),down*.6);
  rimCol=mix(rimCol,vec3(.12,.6,1.2),left*.85);
  float rimW=max(uDevicePx*1.1,1.);
  vec3 rim=rimCol*(smoothstep(rimW*1.6,0.,abs(dist+rimW*1.8))*(pow(right,2.)*exp(-pow(local.y/30.,2.))*.9+pow(down,2.)*.2+pow(left,2.)*.55)*uRim
    +pow(clamp(1.-normal.z,0.,1.),6.)*right*.02);
  rim+=vec3(1.,.92,.86)*smoothstep(.72,.98,depth)*down*uCaustic;
  glass+=rim;
  alpha=clamp(max(alpha,max(rim.r,max(rim.g,rim.b))),0.,1.);
  float aa=max(fwidth(dist),.0001);
  float mask=smoothstep(aa,-aa,dist);
  vec4 fg=texture(uFront,vUv)*(1.-mask*(1.-uFrost)*uFgHide);
  vec2 qn=local-vec2(0.,uShOff),qf=local-vec2(0.,uShOff*1.6);
  float shade=clamp(((1.-smoothstep(-6.,uShSoft,box(qn)))*uShOp+(1.-smoothstep(-10.,uShSoft*1.5,box(qf)))*uShOp)
    *(smoothstep(-.1,.9,local.y/uHalf.y)*.92+.08)*smoothstep(-4.,14.,dist),0.,.85)
    *smoothstep(0.,14.,min(min(px.x,px.y),min(uSize.x-px.x,uSize.y-px.y)));
  vec4 under=vec4(base.rgb*(1.-shade),base.a+(1.-base.a)*shade);
  vec4 lens=vec4(clamp(glass,vec3(0.),vec3(alpha)),alpha);
  vec4 col=mix(under,lens,mask);
  outColor=fg+col*(1.-fg.a);
}`;
  const UNIFORMS=['uSize','uUnit','uCenter','uStretch','uHalf','uRadius','uBevel','uRefract','uShift','uMag','uDisp','uBlurC','uBlurE','uBlurShift',
    'uTopRefl','uFrostCenter','uFrostEdge','uFrost','uInner','uDevicePx','uRim','uCaustic','uFgHide','uShSoft','uShOff','uShOp','uBack','uFront'];
  // 頁面重畫時可能換成新元素：同一個控制項（以 aria-label 等辨識）2 秒內重新出現就接續原本的動畫狀態。
  const memory=new Map();
  const keyOf=el=>el.getAttribute('aria-label')||el.dataset.sizePick!=null&&'size'||el.className;
  function remember(v){memory.set(keyOf(v.host),{pos:{...v.pos},press:{...v.press},ix:{...v.ix},iw:{...v.iw},pressed:false,at:performance.now()});}
  const S={gl:null,canvas:null,prog:null,u:{},tex:[null,null],dead:false,views:new Set(),byHost:new WeakMap(),roots:new Set(),frame:0,last:0,
    failHooks:new Set(),sizes:null};
  function fail(){
    if(S.dead)return;S.dead=true;
    for(const v of S.views)detach(v);
    for(const fn of S.failHooks)try{fn();}catch(_){}
  }
  function setup(){
    if(S.gl||S.dead)return !!S.gl;
    try{
      const canvas=document.createElement('canvas');canvas.width=canvas.height=2;
      const gl=canvas.getContext('webgl2',{alpha:true,premultipliedAlpha:true,antialias:false,depth:false,stencil:false,preserveDrawingBuffer:true});
      if(!gl)throw new Error('webgl2');
      const shader=(type,src)=>{const s=gl.createShader(type);gl.shaderSource(s,src);gl.compileShader(s);
        if(!gl.getShaderParameter(s,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(s)||'shader');return s;};
      const prog=gl.createProgram();gl.attachShader(prog,shader(gl.VERTEX_SHADER,VERT));gl.attachShader(prog,shader(gl.FRAGMENT_SHADER,FRAG));
      gl.bindAttribLocation(prog,0,'aPos');gl.linkProgram(prog);
      if(!gl.getProgramParameter(prog,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(prog)||'link');
      const buf=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buf);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,1,1]),gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0);
      gl.useProgram(prog);
      for(const name of UNIFORMS)S.u[name]=gl.getUniformLocation(prog,name);
      gl.uniform1i(S.u.uBack,0);gl.uniform1i(S.u.uFront,1);
      for(let i=0;i<2;i++){
        const t=gl.createTexture();gl.activeTexture(gl.TEXTURE0+i);gl.bindTexture(gl.TEXTURE_2D,t);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,i?gl.LINEAR:gl.LINEAR_MIPMAP_LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        S.tex[i]=t;
      }
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);   // 畫布圖層上傳時翻成 GL 的下左原點
      canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();fail();});
      Object.assign(S,{gl,canvas,prog});return true;
    }catch(_){fail();return false;}
  }
  // 系統「減少動態」設定只查一次、變了才更新（以前每個控制項每格都 matchMedia 一次，手機上佔掉不少時間）。
  const motionQuery=matchMedia('(prefers-reduced-motion: reduce)');let motionOff=motionQuery.matches;
  motionQuery.addEventListener?.('change',()=>{motionOff=motionQuery.matches;});
  const reduced=()=>motionOff||document.documentElement.hasAttribute('data-reduce-motion');
  const kindOf=el=>el.matches(RANGE)?'range':el.matches(SEGMENTS)?'segments':'switch';
  const checkedOf=el=>el instanceof HTMLInputElement?el.checked:el.getAttribute('aria-checked')==='true';
  const activeOf=el=>[...el.children].find(b=>b.matches('.active,[aria-checked=true],[aria-pressed=true],[aria-current=page]'));
  // 原生元件外包一層定位用的容器（input 不能放子元素）；按鈕、分段直接放進自己裡面。
  function mount(v){
    const host=v.host,canvas=document.createElement('canvas');
    canvas.className='lgc-canvas';canvas.setAttribute('aria-hidden','true');
    if(host instanceof HTMLInputElement){
      const wrap=document.createElement('span');wrap.className='lgc-wrap lgc-'+v.kind;
      host.before(wrap);wrap.append(host,canvas);v.wrap=wrap;
    }else host.append(canvas);
    v.canvas=canvas;v.ctx=canvas.getContext('2d');
    v.bg=document.createElement('canvas');v.fg=document.createElement('canvas');
  }
  function attach(host){
    if(S.dead||S.byHost.has(host)||!host.isConnected)return;
    if(!setup())return;
    const kind=kindOf(host);
    if(kind==='range'&&host.classList.contains('hue'))return;   // 色相條是漸層色票，保留原生
    const v={host,kind,pos:{x:0,v:0},press:{x:0,v:0},ix:{x:0,v:0},iw:{x:0,v:0},pressed:false,dirty:true,until:0,init:false,stretch:0};
    const before=memory.get(keyOf(host));
    // 沿用的只有位置與動態；「按住」不沿用。頁面若在放開的那一刻重繪（iPhone 的 change 早於 pointerup），新元件收不到放開，
    // 會一直停在按住的大透鏡。按壓的彈簧值照舊，從原本的大小縮回去。
    if(before&&performance.now()-before.at<2000){Object.assign(v,before);v.pressed=false;v.init=true;memory.delete(keyOf(host));}
    S.byHost.set(host,v);S.views.add(v);mount(v);host.setAttribute('data-lgc','on');
    S.sizes?.observe(host);
    // 只重畫有動作的那個控制項，其他控制項不跟著每格重畫。
    const down=event=>{if(event.button>0||host.matches(':disabled,[aria-disabled=true]'))return;v.pressed=true;kick(450,v);};
    const up=()=>{if(!v.pressed)return;v.pressed=false;kick(450,v);};
    host.addEventListener('pointerdown',down);
    for(const type of ['pointerup','pointercancel','pointerleave','lostpointercapture'])host.addEventListener(type,up);
    host.addEventListener('input',()=>kick(450,v));host.addEventListener('change',()=>kick(450,v));
    // 程式直接改 checked（例如讀完狀態才勾上）不會發 input／change，開關會一直畫成舊狀態：
    // 在這顆元件自己身上攔下 checked 的寫入，值有變就重畫；用 aria-checked 的開關看屬性。
    let watch=null;
    if(kind==='switch'){
      if(host instanceof HTMLInputElement){const own=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'checked');
        Object.defineProperty(host,'checked',{configurable:true,get(){return own.get.call(this);},
          set(value){const was=own.get.call(this);own.set.call(this,value);if(was!==own.get.call(this))kick(450,v);}});}
      else{watch=new MutationObserver(()=>kick(450,v));watch.observe(host,{attributes:true,attributeFilter:['aria-checked']});}
    }
    v.cleanup=()=>{host.removeEventListener('pointerdown',down);if(kind==='switch'&&host instanceof HTMLInputElement)delete host.checked;watch?.disconnect();};
    kick(450,v);
  }
  function detach(v){
    S.views.delete(v);S.byHost.delete(v.host);v.cleanup?.();
    v.host.removeAttribute('data-lgc');v.canvas?.remove();
    if(v.wrap&&v.wrap.isConnected){v.wrap.before(v.host);v.wrap.remove();}
  }
  // 下拉選單換成分段（參考網站的 Tabs）：select[data-tabs] 藏起來，後面放一排 role=radio 的按鈕；點選時改 select 的值並送出 change，
  // 程式設定 select.value 時分段跟著更新，原本讀寫 select 的程式不必改。option 有 data-short 時按鈕顯示短字、完整文字放在說明。
  function tabsFor(select){
    if(select.lgcTabs)return select.lgcTabs;
    const group=document.createElement('div'),label=select.closest('label');group.className='segments lgc-tabs';group.setAttribute('role','radiogroup');
    const name=select.getAttribute('aria-label')||[...(label?.childNodes||[])].filter(n=>n!==select).map(n=>n.textContent).join('').trim();if(name)group.setAttribute('aria-label',name);
    const sync=()=>{for(const b of group.querySelectorAll(':scope>button')){const on=b.dataset.value===select.value;b.classList.toggle('active',on);b.setAttribute('aria-checked',String(on));b.tabIndex=on?0:-1;}};
    const pick=o=>{if(select.value===o.value)return;select.value=o.value;select.dispatchEvent(new Event('input',{bubbles:true}));select.dispatchEvent(new Event('change',{bubbles:true}));};
    for(const o of select.options){
      const b=document.createElement('button');b.type='button';b.setAttribute('role','radio');b.dataset.value=o.value;b.textContent=o.dataset.short||o.textContent;
      if(o.dataset.short){b.title=o.textContent;b.setAttribute('aria-label',o.textContent);}
      b.addEventListener('click',()=>pick(o));group.append(b);
    }
    group.addEventListener('keydown',event=>{
      const step={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[event.key];if(!step)return;event.preventDefault();
      const list=[...select.options],i=Math.max(0,list.findIndex(o=>o.value===select.value)),next=(i+step+list.length)%list.length;
      pick(list[next]);group.querySelectorAll(':scope>button')[next]?.focus();});
    const own=Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value');
    Object.defineProperty(select,'value',{configurable:true,get(){return own.get.call(this);},set(value){own.set.call(this,value);sync();}});
    select.addEventListener('change',sync);
    // 選單被停用（例如儲存中）時分段一起停用；分段按鈕不歸頁面自己的鎖定規則管。
    const mirror=()=>{for(const b of group.querySelectorAll(':scope>button'))b.disabled=select.disabled;};
    new MutationObserver(mirror).observe(select,{attributes:true,attributeFilter:['disabled']});mirror();
    select.hidden=true;select.tabIndex=-1;(label||select).after(group);select.lgcTabs=group;sync();return group;
  }
  function scan(root){
    for(const select of root.querySelectorAll('select[data-tabs]'))tabsFor(select);
    if(S.dead)return;
    for(const el of root.querySelectorAll(ALL))attach(el);
    for(const v of S.views)if(!v.host.isConnected){remember(v);S.views.delete(v);S.byHost.delete(v.host);}
  }
  // 觀察一個根（文件或 shadow root）：新出現的控制項自動接上，狀態屬性變了就重畫。
  function observe(root){
    if(!root||S.roots.has(root)||S.dead)return;
    S.roots.add(root);
    if(!S.sizes&&window.ResizeObserver)S.sizes=new ResizeObserver(list=>{for(const e of list){const v=S.byHost.get(e.target);if(v)kick(450,v);}});
    let pending=0;
    const later=()=>{if(pending)return;pending=requestAnimationFrame(()=>{pending=0;scan(root);for(const v of S.views)if(!v.init)kick(450,v);});};
    new MutationObserver(records=>{
      for(const r of records){
        if(r.type==='attributes'){const v=S.byHost.get(r.target)||S.byHost.get(r.target.parentElement);if(v){v.dirty=true;kick(450,v);}}
        else if([...r.addedNodes].some(n=>n.nodeType===1&&!n.classList?.contains('lgc-canvas')&&!n.classList?.contains('lgc-wrap')))later();
      }
    }).observe(root,{subtree:true,childList:true,attributes:true,attributeFilter:['aria-checked','aria-pressed','aria-current','class','disabled']});
    root.addEventListener('change',event=>{const v=S.byHost.get(event.target);if(v)kick(450,v);},true);
    scan(root);
  }
  function kick(ms=450,only){
    const until=performance.now()+ms;
    for(const v of only?[only]:S.views)v.until=Math.max(v.until,until);
    if(!S.frame&&!S.dead)S.frame=requestAnimationFrame(tick);
  }
  function tick(now){
    S.frame=0;
    const dt=S.last&&now-S.last<100?(now-S.last)/1000:1/60;S.last=now;
    let busy=false;
    for(const v of [...S.views]){
      if(!v.host.isConnected){remember(v);S.views.delete(v);S.byHost.delete(v.host);continue;}
      const moving=step(v,dt);
      if(moving||v.dirty||now<v.until){v.dirty=false;try{render(v);}catch(_){fail();return;}}
      if(moving||now<v.until)busy=true;
    }
    if(busy)S.frame=requestAnimationFrame(tick);else S.last=0;
  }
  // 各元件的動態：位置與按壓都是彈簧；減少動態時直接到位。
  function step(v,dt){
    const snap=reduced()||!v.init;
    // 減少動態效果：不算折射，按住也維持磨砂膠囊（不變成清透透鏡）。
    const held=reduced()?0:v.pressed?1:0;
    let moving=false;
    if(v.kind==='switch'){
      const target=checkedOf(v.host)?1:0;
      v.travelling=Math.abs(v.pos.x-target)>.08;
      if(snap){v.pos={x:target,v:0};v.press={x:held,v:0};}
      else{moving=spring(v.pos,target,15,.7,dt)|spring(v.press,v.pressed||v.travelling?1:0,PRESS.omega,PRESS.zeta,dt);}
    }else if(v.kind==='range'){
      const h=v.host,min=+h.min||0,max=h.max===''?100:+h.max,target=max>min?saturate((+h.value-min)/(max-min)):0;
      if(snap){v.pos={x:target,v:0};v.press={x:held,v:0};v.stretch=0;}
      else{
        moving=spring(v.pos,target,30,1,dt)|spring(v.press,v.pressed?1:0,PRESS.omega,PRESS.zeta,dt);
        const stretch=Math.max(-.04,Math.min(.04,v.pos.v*(v.lengthU||300)*3e-5*3));
        v.stretch+=(stretch-v.stretch)*Math.min(1,dt*18);if(Math.abs(v.stretch)>1e-4)moving=true;
      }
    }else{
      const active=activeOf(v.host),box=v.host.getBoundingClientRect(),r=active?.getBoundingClientRect();
      const tx=r?r.left-box.left+r.width/2:-1,tw=r?r.width:0;
      v.travelling=r&&Math.abs(v.ix.x-tx)>2;
      if(snap||!v.iw.x){v.ix={x:tx,v:0};v.iw={x:tw,v:0};v.press={x:reduced()?0:held,v:0};}
      else moving=spring(v.ix,tx,18,.78,dt)|spring(v.iw,tw,18,.9,dt)|spring(v.press,v.pressed||v.travelling?1:0,PRESS.omega,PRESS.zeta,dt);
      v.activeRect=r;
    }
    v.init=true;
    return !!moving||v.press.x!==held;
  }
  const css=(el,name)=>getComputedStyle(el).getPropertyValue(name);
  function rounded(ctx,x,y,w,h,r){r=Math.max(0,Math.min(r,w/2,h/2));ctx.beginPath();ctx.moveTo(x+r,y);ctx.arcTo(x+w,y,x+w,y+h,r);ctx.arcTo(x+w,y+h,x,y+h,r);
    ctx.arcTo(x,y+h,x,y,r);ctx.arcTo(x,y,x+w,y,r);ctx.closePath();}
  function fontOf(el){const s=getComputedStyle(el);return s.fontStyle+' '+s.fontWeight+' '+s.fontSize+' '+s.fontFamily;}
  // 每個元件：畫布的設計單位、邊界與畫出的內容，回傳透鏡參數。
  function layout(v){
    const r=v.host.getBoundingClientRect();
    if(v.kind==='switch'){
      // 參考實作 Switch：軌道 137×60 單位、圓鈕 81×51，大小只看高度（CSS 以 aspect-ratio 137/60 定寬）；元件被擠窄時圓鈕跟著縮，不會變成圓形。
      const unit=r.height/60,tw=r.width/unit,knobH=51,knobW=Math.min(81,tw*81/137),pad=(60-knobH)/2,lensScale=1.55;
      return {r,unit,margin:{x:60,top:50,bottom:130},draw(bg,fg,m){
        bg.save();bg.scale(unit,unit);
        // 軌道顏色取自 CSS 變數 --lgc-off／--lgc-on（原生軌道已隱藏），依位置淡入。
        rounded(bg,m.x,m.top,tw,60,30);bg.fillStyle=css(v.host,'--lgc-off').trim()||'rgba(120,120,128,.32)';bg.fill();
        bg.globalAlpha=saturate(v.pos.x);bg.fillStyle=css(v.host,'--lgc-on').trim()||'#34c759';bg.fill();bg.globalAlpha=1;bg.restore();
        const k=knobH*lensScale/120,o={...scaled(OPTICS,k),refraction:26,cornerRadius:999};
        const lens=pressedLens(v.press.x,{w:knobW,h:knobH},{w:knobW*lensScale,h:knobH*lensScale},1,o);
        return {...lens,x:m.x+pad+knobW/2+v.pos.x*(tw-knobW-pad*2),y:m.top+30,sx:1,sy:1,shift:0};
      }};
    }
    if(v.kind==='range'){
      // 參考實作 RangeSlider：軌道 32 單位、靜止拇指 132×68、按住 245×120；1 單位＝軌道高度（--lgc-track-h，預設 12px）÷32。
      // 元件高度由 CSS 設為 68 單位＋8px，拇指比軌道高；軌道與拇指都在元件的垂直中線。
      const TRACK=32,unit=(parseFloat(css(v.host,'--lgc-track-h'))||12)/TRACK,len=r.width/unit,mid=r.height/2/unit;
      v.lengthU=len;
      const REST={w:132,h:68},LENS={w:245,h:120};
      return {r,unit,margin:{x:80,top:Math.max(0,80-mid),bottom:220-mid},draw(bg,fg,m){
        const y=m.top+mid,top=y-TRACK/2,end=Math.max(TRACK,v.pos.x*len);
        bg.save();bg.scale(unit,unit);
        rounded(bg,m.x,top,len,TRACK,TRACK/2);bg.fillStyle=css(v.host,'--lgc-rest').trim()||'rgba(120,120,128,.24)';bg.fill();
        if(v.pos.x>0){rounded(bg,m.x,top,end,TRACK,TRACK/2);bg.fillStyle=css(v.host,'--lgc-fill').trim()||'#3291ff';bg.fill();}
        bg.restore();
        const lens=pressedLens(v.press.x,REST,LENS,1,OPTICS),pc=saturate(v.press.x),inset=lens.hx*(1-.44*pc);
        const x=Math.min(len-inset,Math.max(inset,v.pos.x*len-22*pc));
        return {...lens,x:m.x+x,y,sx:1+Math.abs(v.stretch),sy:1-Math.abs(v.stretch)*.45,shift:v.stretch*-60};
      }};
    }
    // 分段：1 設計單位 = 1 CSS px。底色與文字畫進 bg（被透鏡折射），文字也畫進 fg（霧白膠囊上的清楚文字）。
    const unit=1,s=getComputedStyle(v.host),radius=parseFloat(s.borderTopLeftRadius)||8;
    return {r,unit,margin:{x:16,top:16,bottom:34},draw(bg,fg,m){
      rounded(bg,m.x,m.top,r.width,r.height,radius);bg.fillStyle=s.getPropertyValue('--lgc-track').trim()||'rgba(120,120,128,.2)';bg.fill();
      for(const b of v.host.children){
        if(b.classList.contains('lgc-canvas'))continue;
        const br=b.getBoundingClientRect(),text=(b.textContent||'').trim();if(!text)continue;
        for(const ctx of [bg,fg]){
          ctx.font=fontOf(b);ctx.fillStyle=getComputedStyle(b).color;ctx.textAlign='center';ctx.textBaseline='middle';
          ctx.fillText(text,m.x+br.left-r.left+br.width/2,m.top+br.top-r.top+br.height/2+.5);
        }
      }
      const h=v.activeRect?.height||r.height-4,w=Math.max(h,v.iw.x),k=h*1.5/120;
      const o={...scaled(OPTICS,k),cornerRadius:999,refraction:22};
      const lens=pressedLens(v.press.x,{w,h},{w:w*1.18,h:h*1.5},1,o);
      return {...lens,x:m.x+v.ix.x,y:m.top+r.height/2,sx:1,sy:1,shift:0,visible:v.ix.x>=0};
    }};
  }
  function render(v){
    const L=layout(v),r=L.r;
    if(!r.width||!r.height){v.canvas.width=v.canvas.height=0;return;}
    const dpr=Math.min(2,window.devicePixelRatio||1),u=L.unit,m=L.margin;
    const cssW=r.width+(m.x*2)*u,cssH=r.height+(m.top+m.bottom)*u,W=Math.round(cssW*dpr),H=Math.round(cssH*dpr);
    const c=v.canvas;
    if(c.width!==W||c.height!==H){c.width=W;c.height=H;}
    Object.assign(c.style,{width:cssW+'px',height:cssH+'px',left:-(m.x*u)+'px',top:-(m.top*u)+'px'});
    for(const layer of [v.bg,v.fg]){if(layer.width!==W||layer.height!==H){layer.width=W;layer.height=H;}}
    const bg=v.bg.getContext('2d'),fg=v.fg.getContext('2d');
    for(const ctx of [bg,fg]){ctx.setTransform(1,0,0,1,0,0);ctx.clearRect(0,0,W,H);ctx.setTransform(dpr,0,0,dpr,0,0);}
    const lens=L.draw(bg,fg,m);
    const gl=S.gl,U=S.u;
    if(S.canvas.width<W)S.canvas.width=W;if(S.canvas.height<H)S.canvas.height=H;
    gl.viewport(0,S.canvas.height-H,W,H);
    gl.disable(gl.BLEND);
    gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_2D,S.tex[0]);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,v.bg);gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,S.tex[1]);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,v.fg);
    const du=u*dpr;
    gl.uniform2f(U.uSize,W,H);gl.uniform1f(U.uUnit,du);gl.uniform1f(U.uDevicePx,1/du);gl.uniform1f(U.uBlurShift,Math.log2(Math.max(du/2.27,1e-3)));
    gl.uniform2f(U.uCenter,lens.x,lens.y);gl.uniform2f(U.uStretch,lens.sx,lens.sy);gl.uniform2f(U.uHalf,Math.max(lens.hx,.5),Math.max(lens.hy,.5));
    gl.uniform1f(U.uRadius,Math.max(0,Math.min(lens.radius,Math.min(lens.hx,lens.hy)-.5)));gl.uniform1f(U.uBevel,Math.max(lens.bevel,1));
    gl.uniform1f(U.uRefract,lens.refract);gl.uniform2f(U.uShift,lens.shift,0);gl.uniform1f(U.uMag,lens.mag);gl.uniform1f(U.uDisp,lens.disp);
    gl.uniform1f(U.uBlurC,lens.blurC);gl.uniform1f(U.uBlurE,lens.blurE);gl.uniform1f(U.uTopRefl,lens.topRefl);
    gl.uniform3f(U.uFrostCenter,1,1,1);gl.uniform3f(U.uFrostEdge,233/255,235/255,239/255);
    gl.uniform1f(U.uFrost,lens.frost);gl.uniform1f(U.uInner,lens.inner);gl.uniform1f(U.uRim,lens.rim);gl.uniform1f(U.uCaustic,lens.caustic);
    gl.uniform1f(U.uFgHide,v.kind==='segments'?1:0);
    gl.uniform1f(U.uShSoft,lens.shSoft);gl.uniform1f(U.uShOff,lens.shOff);gl.uniform1f(U.uShOp,lens.visible===false?0:lens.shOp);
    if(lens.visible===false){gl.uniform2f(U.uHalf,.5,.5);gl.uniform2f(U.uCenter,-1e4,-1e4);}
    gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
    v.ctx.setTransform(1,0,0,1,0,0);v.ctx.clearRect(0,0,W,H);
    v.ctx.drawImage(S.canvas,0,0,W,H,0,0,W,H);
    v.lens={x:lens.x*u-m.x*u,y:lens.y*u-m.top*u,hx:lens.hx*u,hy:lens.hy*u,frost:lens.frost};   // 測試用：透鏡在元件座標中的位置
  }
  window.LiquidGlassControls={
    get ok(){return !S.dead&&!!setup();},
    observe,kick,tabs:tabsFor,
    views:()=>[...S.views].map(v=>({host:v.host,kind:v.kind,lens:v.lens,press:v.press.x})),
    onFail(fn){S.failHooks.add(fn);if(S.dead)fn();}
  };
})();
/* liquid-glass-controls:end */
/* liquid-glass-tabs:begin */
// 分頁列透鏡（LiquidGlassTabs）：.glass-tabs 裡的分頁按鈕本身透明，每排分頁只有一顆選中色的玻璃透鏡（.tab-lens），切換時滑到新的那格。
// 透鏡是普通元素：折射由面板玻璃引擎（LiquidGlassGL）畫，沒有 WebGL 時是 CSS 磨砂。
// 滑動用 Web Animations，不用 CSS 過渡：切頁時若頁面在同一刻把分頁列短暫算成不顯示，CSS 過渡不會啟動、透鏡會直接跳過去。
// 分頁列每次重畫都換新元素時，沿用 1.5 秒內同一排（aria-label）上次的位置，再滑到新位置。
(()=>{
  'use strict';
  if(window.LiquidGlassTabs)return;
  const BAR='.glass-tabs',ON='.active,[aria-current=page],[aria-selected=true],[aria-pressed=true]';
  const last=new Map(),bars=new Set();
  const keyOf=bar=>bar.getAttribute('aria-label')||bar.id||'';
  const reduced=()=>document.documentElement.hasAttribute('data-reduce-motion')||!!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const frame=box=>({transform:'translate('+box.x+'px,'+box.y+'px)',width:box.w+'px',height:box.h+'px'});
  const put=(lens,box)=>{Object.assign(lens.style,frame(box));lens.lgBox=box;};
  const same=(a,b)=>a&&b&&a.x===b.x&&a.y===b.y&&a.w===b.w&&a.h===b.h;
  // 正在滑動時從目前看到的位置接著滑（連點兩個分頁不會先跳回去）。
  function seen(bar,lens){
    if(lens.lgAnim?.playState!=='running')return lens.lgBox;
    const r=lens.getBoundingClientRect(),b=bar.getBoundingClientRect();
    return {x:r.left-b.left-bar.clientLeft+bar.scrollLeft,y:r.top-b.top-bar.clientTop+bar.scrollTop,w:r.width,h:r.height};
  }
  // 緩動帶回彈，滑向最邊上的分頁時透鏡會衝過頭；分頁列若是可橫向捲動的容器，
  // 衝出去的那段會撐出捲動寬度，捲軸閃一下。原本不需要捲動的分頁列在滑動期間改為 overflow:hidden（可捲動區本來就裁在邊緣，畫面不變），結束後還原。
  function clip(bar,lens,anim){
    const s=getComputedStyle(bar);
    if(bar.lgClip==null){
      if(!/auto|scroll/.test(s.overflowX+' '+s.overflowY))return;
      if(bar.scrollWidth>bar.clientWidth+1||bar.scrollHeight>bar.clientHeight+1)return;   // 本來就要捲動：不動
      bar.lgClip=bar.style.overflow;
    }
    bar.style.overflow='hidden';
    const done=()=>{if(lens.lgAnim!==anim||bar.lgClip==null)return;bar.style.overflow=bar.lgClip;bar.lgClip=null;};
    anim.finished.then(done,done);
  }
  function place(bar,snap){
    const lens=bar.lgTabLens;if(!lens||!bar.isConnected)return;
    const on=[...bar.children].find(b=>b!==lens&&b.matches(ON)&&b.offsetWidth);
    if(!on){if(!lens.hidden)lens.hidden=true;return;}
    const box={x:on.offsetLeft,y:on.offsetTop,w:on.offsetWidth,h:on.offsetHeight};
    const from=snap||lens.hidden||reduced()?null:seen(bar,lens);
    if(lens.hidden)lens.hidden=false;
    lens.style.borderRadius=getComputedStyle(on).borderRadius;
    // 目的地沒變就不動：分頁列尺寸變動（ResizeObserver）會在滑動途中再呼叫一次，不能把正在播的滑動取消掉。
    if(same(box,lens.lgBox))return;
    lens.lgAnim?.cancel();put(lens,box);
    if(from&&!same(from,box)&&lens.animate){
      lens.lgAnim=lens.animate([frame(from),frame(box)],{duration:450,easing:'cubic-bezier(.3,1.3,.5,1)'});
      clip(bar,lens,lens.lgAnim);
      window.LiquidGlassGL?.kick?.(550);
    }
    last.set(keyOf(bar),{...box,at:performance.now()});
  }
  const sizes=window.ResizeObserver?new ResizeObserver(list=>{for(const e of list)place(e.target,true);}):null;
  function attach(bar){
    if(bar.lgTabLens)return;
    const lens=document.createElement('span');lens.className='tab-lens';lens.setAttribute('aria-hidden','true');lens.hidden=true;
    bar.prepend(lens);bar.lgTabLens=lens;bar.setAttribute('data-lens','');bars.add(bar);
    const before=last.get(keyOf(bar));
    if(before&&performance.now()-before.at<1500&&!reduced()){lens.hidden=false;put(lens,before);place(bar,false);}
    else place(bar,true);
    new MutationObserver(list=>{if(list.some(r=>r.target!==lens))place(bar,false);})
      .observe(bar,{subtree:true,attributes:true,attributeFilter:['class','aria-current','aria-selected','aria-pressed','hidden']});
    sizes?.observe(bar);
  }
  function scan(root=document){
    // 先記下剛被換掉的分頁列（透鏡最後的位置、換掉的時間），再掛新的：新的一排從這裡滑過去。
    // 時間以「被換掉」為準，不是「上次移動」：在同一個分頁停多久都一樣會滑。
    for(const bar of bars)if(!bar.isConnected){bars.delete(bar);sizes?.unobserve(bar);
      const box=bar.lgTabLens?.lgBox;if(box&&!bar.lgTabLens.hidden)last.set(keyOf(bar),{...box,at:performance.now()});}
    for(const bar of root.querySelectorAll(BAR))attach(bar);
  }
  let pending=0;
  function start(){
    scan();
    new MutationObserver(()=>{if(!pending)pending=requestAnimationFrame(()=>{pending=0;scan();});})
      .observe(document.documentElement,{childList:true,subtree:true});
    // 有些頁面切換分頁時會同步發一個 resize：那時選中的分頁已經換了，直接對齊會搶在滑動之前、透鏡看起來是跳過去的。
    // 等下一幀再對齊：滑動已經開始、目的地相同就不動；真的改變視窗大小時才會直接對齊到新位置。
    let sizing=0;addEventListener('resize',()=>{cancelAnimationFrame(sizing);sizing=requestAnimationFrame(()=>{for(const bar of bars)place(bar,true);});});
    document.fonts?.ready.then(()=>{for(const bar of bars)place(bar,true);});
  }
  window.LiquidGlassTabs={scan,place:bar=>place(bar,true)};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
/* liquid-glass-tabs:end */
