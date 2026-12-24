// Liquid Glass GL 1.1.0: a WebGL liquid glass engine (LiquidGlassGL), glass controls (LiquidGlassControls) and a tab bar lens (LiquidGlassTabs).
// Single file, no dependencies. MIT License.
/* liquid-glass-gl:begin */
// ---- WebGL liquid glass engine (LiquidGlassGL).
// The approach and lighting follow liquidglass.onemorethink.dev (github.com/bilalgursen/liquid-glass, MIT License).
// One shared WebGL2 context draws all glass. Its canvas, .lg-stage, lies right above the wallpaper (z-index:-1) and is moved to the visible part of
// the page every frame. It is absolute, so the compositor scrolls it together with the elements and nothing trails behind. Glass that scrolls with
// the page ("flow") is drawn straight onto this canvas, which avoids a copy per frame (copying a WebGL canvas is slow on phones). The element's own
// background color is painted on top by CSS.
// The rim light of flow glass (edge line, highlight, inner shadow) depends only on its shape, so it goes into the element's own <canvas>: .lg-lens,
// the last child, or a sticky first child when the element itself scrolls. It moves with the element.
// Fixed, sticky or dialog glass ("overlay") covers other content, so the whole pane is copied into its own <canvas>.
// Scroll containers clip the flow glass inside them.
// The wallpaper (images, CSS gradients, a dimming inset shadow) is rendered to a texture, then frosted per element from its backdrop-filter.
// Each frame computes refraction at the edges by Snell's law with dispersion, the background tint including outer glass, inner shadow, rim and highlight.
// Tune with --lg-gl-rim, --lg-gl-shine, --lg-gl-disp and --lg-gl-shade; --lg-gl-frost scales the blur (1 = as in backdrop-filter, lower is clearer);
// --lg-gl-bezel is the widest refraction band in px (default 18) and --lg-gl-depth scales the refraction (default 1).
// The engine sees only the wallpaper, not the page. Without WebGL, or if the wallpaper cannot be drawn or the GPU context is lost, all canvases are
// removed and the elements keep their CSS backdrop-filter.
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
  // Color stops: fill in missing positions. Fully transparent stops borrow the neighbouring color, since Canvas does not interpolate premultiplied and would leave a gray halo.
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
  // Paint the wallpaper (CSS background layers) onto a Canvas2D; scale is texture pixels per CSS pixel. Returns null if it cannot be drawn.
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
    // A very large inset box-shadow used to dim the wallpaper equals one flat color layer.
    for(const shade of splitTop(look.boxShadow&&look.boxShadow!=='none'?look.boxShadow:'')){
      if(!/\binset\b/.test(shade))continue;
      const color=/^(?:[a-z-]+\([^)]*\)|#[0-9a-f]+|[a-z]+)/i.exec(shade.replace(/\binset\b/,'').trim())?.[0],len=shade.match(/-?[\d.]+px/g)?.map(parseFloat)||[];
      if(color&&len.length>=4&&!len[0]&&!len[1]&&len[3]>=Math.min(w,hgt)/2){g.fillStyle=color;g.fillRect(0,0,w,hgt);}
    }
    return canvas;
  }
  // With scrollbar-gutter:stable and no scrollbar, Chrome still reports the full window as documentElement.clientWidth, although the layout loses the
  // reserved gutter. A canvas that wide gets squeezed by max-width:100%, shifting glass further left the closer it is to the right edge.
  // Use the actual layout width of html when it is smaller.
  function pageWidth(){
    const de=document.documentElement,c=de.clientWidth||innerWidth,w=de.getBoundingClientRect().width;
    return w>0&&w<c?w:c;
  }
  // While an iPhone page rubber-bands, fixed elements look still but getBoundingClientRect moves with the bounce, so the background inside the glass
  // would slide the wrong way. A zero-size element fixed at the top left measures that offset; fixed glass and wallpaper subtract it. It is 0 otherwise.
  function drift(){
    let n=S.probe;
    if(!n){n=S.probe=document.createElement('i');n.setAttribute('aria-hidden','true');n.style.cssText='position:fixed;left:0;top:0;width:0;height:0;margin:0;pointer-events:none;visibility:hidden';}
    if(n.parentNode!==document.body)document.body.append(n);
    const r=n.getBoundingClientRect();return [r.left,r.top];
  }
  const still=r=>{const [x,y]=drift();return new DOMRect(r.left-x,r.top-y,r.width,r.height);};
  // Wallpaper, in order: a .wallpaper element, a .console-wallpaper element with a background image, the background of body::before. The base color comes from the page.
  function wall(){
    const base=own=>[own,getComputedStyle(document.body).backgroundColor,getComputedStyle(document.documentElement).backgroundColor]
      .find(v=>v&&rgba(v)[3]>0)||'#000';
    const copy=(s,rect,color,shadow)=>({rect,look:{backgroundImage:s.backgroundImage,backgroundSize:s.backgroundSize,
      backgroundPosition:s.backgroundPosition,backgroundColor:color,boxShadow:shadow}});
    const app=document.querySelector('.wallpaper');
    if(app){const c=getComputedStyle(app);return copy(c,still(app.getBoundingClientRect()),base(c.backgroundColor),'none');}
    const w=document.querySelector('.console-wallpaper'),c=w&&getComputedStyle(w);
    // Base color: the wallpaper element's own if it has one (e.g. in an iframe with a transparent body), otherwise the page's.
    if(c&&c.display!=='none'&&c.backgroundImage!=='none')return copy(c,still(w.getBoundingClientRect()),base(c.backgroundColor),c.boxShadow);
    const p=getComputedStyle(document.body,'::before'),vw=pageWidth(),vh=innerHeight;
    if(p.display==='none'||p.content==='none'||p.backgroundImage==='none')
      return {rect:new DOMRect(0,0,vw,vh),look:{backgroundImage:'none',backgroundColor:base(null),boxShadow:'none'}};
    const left=parseFloat(p.left)||0,top=parseFloat(p.top)||0;
    return copy(p,new DOMRect(left,top,vw-left-(parseFloat(p.right)||0),vh-top-(parseFloat(p.bottom)||0)),base(null),'none');
  }
  // Turn CSS blur(), saturate() and brightness() into a blur radius and a color matrix, as browsers define those filters.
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
    // Fast path: beyond the refraction band (bezel >= 6px) displacement, inner shadow, rim, fresnel and highlight are all 0 and alpha is 1.
    // Output wallpaper plus tint with a single texture read. The result matches the full computation pixel for pixel.
    'if(inside>=bezel){o=vec4(clamp(mix(back(p),tint.rgb,tint.a),0.,1.),1);return;}\n'+
    'vec2 n=normalize(vec2(box(c+vec2(.5,0),h,radius)-box(c-vec2(.5,0),h,radius),box(c+vec2(0,.5),h,radius)-box(c-vec2(0,.5),h,radius))+1e-6);\n'+
    // Edge refraction: the edge is a squircle surface that bends light inwards by Snell's law (index 1.5); red and blue bend slightly more and less (dispersion).
    'vec2 off=vec2(0);if(inside<bezel&&peak>0.){float x=max(inside,0.)/bezel,slope=(surf(x+.001)-surf(x-.001))/.002*thick/bezel;\n'+
    'float a=atan(slope),b=asin(sin(a)/1.5);off=-n*(surf(x)*thick+1.)*tan(a-b)/peak*shift;}\n'+
    'vec3 g=vec3(back(p+off*(1.+disp)).r,back(p+off).g,back(p+off*(1.-disp)).b);\n'+
    'g=mix(g,tint.rgb,tint.a);\n'+
    // Inner shadow near the edge, rim (brighter towards the light at the top left), fresnel, and a highlight on the outermost 1.2px of the bevel.
    'float band=1.-smoothstep(0.,bezel*.6,inside);g*=1.-shade*band*band;\n'+
    'vec2 L=vec2(-.7071,-.7071);float face=dot(n,L),rimW=.75;\n'+
    'float line=1.-smoothstep(0.,rimW*1.6,abs(d+rimW*1.8));\n'+
    'g+=vec3(line*(pow(max(face,0.),2.)*.9+pow(max(-face,0.),2.)*.55)*rim);\n'+
    'g+=vec3(pow(1.-smoothstep(0.,bezel,inside),3.)*max(face,0.)*.15*rim);\n'+
    'float along=max(inside,0.)/1.22;if(along<1.)g=mix(g,vec3(1),shine*pow(min(1.,abs(n.x+n.y)/1.4142),1.5)*(1.-pow(along,1.5)));\n'+
    'float alpha=clamp(.5-d*k,0.,1.);o=vec4(clamp(g,0.,1.)*alpha,alpha);}';
  // Rim light of flow glass (inner shadow, edge line, highlight) lives in the element's own canvas so the border never trails; redrawn only when the size changes.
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
  // Fall back to the page's own styles: remove all canvases and marks, then tell the page to repaint.
  function fail(){
    S.state='failed';S.gl=null;cancelAnimationFrame(S.frame);S.frame=0;S.canvas?.remove();S.probe?.remove();S.sizes?.disconnect();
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
  // The wallpaper changed: redraw the texture with mipmaps and drop the frosted versions, which are rebuilt on use. The old texture stays until then.
  // It is sampled at screen density (up to 2x, longest side 3072) so clear glass is not blurrier than the background itself.
  async function build(source){
    const ticket=++S.ticket,scale=Math.min(Math.min(2,Math.max(1,window.devicePixelRatio||1)),3072/Math.max(source.rect.width,source.rect.height,1));
    const raster=await paperRaster(source,scale);
    if(ticket!==S.ticket||!S.gl)return;
    if(!raster)return fail();
    try{
      const gl=S.gl;
      if(S.src)gl.deleteTexture(S.src);for(const f of S.frosts.values())gl.deleteTexture(f);S.frosts.clear();
      S.src=texture(gl,raster.width,raster.height,raster,true);S.raster={w:source.rect.width,h:source.rect.height};
      // A new texture always invalidates cached overlay glass. Otherwise fixed glass drawn before an image wallpaper arrived would keep the old picture.
      S.gen=(S.gen||0)+1;
    }catch{return fail();}
    S.state='ready';kick();
  }
  // One texture per frost (blur radius, saturation, brightness): lower resolution for larger blurs, one horizontal and one vertical pass, the second applies the color matrix.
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
  // Largest deflection of the rounded surface for each bezel width, used to normalize the offset.
  function peakOf(bezel,thick){
    const key=bezel.toFixed(2);if(S.peaks.has(key))return S.peaks.get(key);
    const surface=x=>Math.pow(1-Math.pow(1-Math.min(1,Math.max(0,x)),4),.25);let peak=0;
    for(let i=0;i<=128;i++){const x=i/128,slope=(surface(x+.001)-surface(x-.001))/.002*thick/bezel,enter=Math.atan(slope),leave=Math.asin(Math.sin(enter)/1.5);
      peak=Math.max(peak,(surface(x)*thick+1)*Math.tan(enter-leave));}
    S.peaks.set(key,peak);return peak;
  }
  // Outer glass (a button inside a panel): add its tint and blur so the inner glass looks stacked on it.
  function outer(rec){
    for(let node=rec.host.parentNode;node;node=node.parentNode||(node instanceof ShadowRoot?node.host:null)){
      const found=S.hosts.get(node);if(found&&found!==rec)return found;
    }
    return null;
  }
  // Layout and style data, read once per paint; each frame reads only position and background color.
  function refresh(rec){
    const host=rec.host,s=getComputedStyle(host),p=rec.pseudo?getComputedStyle(host,rec.pseudo):null;
    const num=(name,fallback)=>{const v=parseFloat(s.getPropertyValue(name));return Number.isFinite(v)?v:fallback;};
    const bl=parseFloat(s.borderLeftWidth)||0,bt=parseFloat(s.borderTopWidth)||0;
    // The canvas frame follows the element's padding box through inset (pseudo-element glass uses its own inset), so it resizes with it and never widens the page.
    const at=v=>parseFloat(v)||0;
    const box=p?{t:at(p.top),r:at(p.right),b:at(p.bottom),l:at(p.left),radius:at(p.borderTopLeftRadius)}
      :{t:0,r:0,b:0,l:0,radius:Math.max(0,at(s.borderTopLeftRadius)-bl)};
    rec.meta={box,bl,bt,rim:num('--lg-gl-rim',.6),shine:num('--lg-gl-shine',.5),disp:num('--lg-gl-disp',.18),shade:num('--lg-gl-shade',.12),bezel:num('--lg-gl-bezel',18),depth:num('--lg-gl-depth',1)};
    // Does it scroll with the page (flow) or cover it (overlay)? Overlay if it or an ancestor is fixed or sticky, or sits in a dialog.
    // Flow glass also records the scroll containers that clip it (overflow other than visible).
    // fixed is kept separately: its coordinates are corrected during a bounce (see drift); sticky really moves with the bounce and is not.
    let flow=true,fixed=false;const clips=[];
    for(let n=host;n&&n!==document.body&&n!==document.documentElement;n=n.parentElement||(n.parentNode instanceof ShadowRoot?n.parentNode.host:null)){
      const c=n===host?s:getComputedStyle(n);
      if(c.position==='fixed'||c.position==='sticky'||(n.localName==='dialog'&&n.open)){flow=false;fixed=c.position==='fixed';break;}
      if(n!==host&&(c.overflowX!=='visible'||c.overflowY!=='visible'))clips.push(n);
    }
    rec.flow=flow;rec.fixed=fixed;rec.clips=flow?clips:[];
    // static: the element had no positioning, so CSS turns it relative by this mark and the canvas is placed against it. Once marked, a relative value is
    // our own change and must be kept, or every repaint would flip between the two and stretch the canvas over an outer element for some frames.
    const statik=s.position==='static'||(s.position==='relative'&&rec.marks.split(' ').includes('static'));
    rec.marks=[rec.pseudo?'pseudo':'',flow?'flow':'',statik?'static':''].filter(Boolean).join(' ');
    if(host.hasAttribute('data-lg')&&host.getAttribute('data-lg')!==rec.marks)host.setAttribute('data-lg',rec.marks);
    // The element is itself a scroll container (e.g. a scrollable panel): a canvas inside the content would scroll away. Put it first instead, sticky and
    // 0x0, stuck to the top left of the scrollport's padding box (top/left = padding), and offset the canvas back by the padding.
    // Other elements keep it as the last child with inset matching the padding box.
    const scroller=!p&&(/auto|scroll/.test(s.overflowY)||/auto|scroll/.test(s.overflowX));
    const st=rec.wrap.style,cs=rec.canvas.style;
    if(scroller){
      if(host.firstElementChild!==rec.wrap)host.prepend(rec.wrap);
      const pt=at(s.paddingTop),pl=at(s.paddingLeft);
      rec.wrap.classList.add('lg-sticky');st.inset='';st.top=pt+'px';st.left=pl+'px';st.borderRadius='';
      Object.assign(cs,{width:host.clientWidth+'px',height:host.clientHeight+'px',borderRadius:box.radius+'px'});
      // Browsers differ in where sticky top/left count from, but the position is constant either way: measure once and move the canvas back to the corner.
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
  // Background color, read every frame to follow hover and press transitions: layers combined from the outside in. For pseudo-element glass it lies above the canvas and is not added.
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
  // Fit the shared canvas to the screen: buffer = CSS size x dpr, appended last in body (above the wallpaper at the same z-index:-1).
  function stage(){
    const c=S.canvas,dpr=Math.min(2,devicePixelRatio||1),vw=pageWidth(),full=Math.max(innerHeight,document.documentElement.clientHeight);
    const vh=S.band?Math.min(full,S.band.h):full;
    const W=Math.max(1,Math.round(vw*dpr)),H=Math.max(1,Math.round(vh*dpr));
    if(c.width!==W||c.height!==H){c.width=W;c.height=H;c.style.width=W/dpr+'px';c.style.height=H/dpr+'px';}
    if(c.parentNode!==document.body)document.body.append(c);
    return {W,H,dpr,vw,vh};
  }
  // The shared canvas is absolute in the page and moved to the scroll position every frame, so the compositor scrolls it with the elements.
  // Its bottom never passes the end of the content, so the page does not grow. The containing block's origin is measured, not assumed. Returns its top left on screen.
  function place(H,dpr){
    // During an iPhone bounce scrollX/scrollY go negative or past the maximum, and getBoundingClientRect moves too. The canvas stays within the content,
    // but the offset (S.off) and origin correction must use the real scroll position, or glass and wallpaper drift apart by the bounce.
    const c=S.canvas,rx=scrollX,ry=scrollY,sx=Math.max(0,rx),sy=Math.max(0,ry),de=document.documentElement;
    let bottom=de.clientHeight;
    for(const n of document.body.children){
      if(n===c||n.localName==='script'||n.localName==='style')continue;
      const r=n.getBoundingClientRect();if(!r.height||getComputedStyle(n).position==='fixed')continue;
      bottom=Math.max(bottom,r.bottom+ry);
    }
    const tx=sx,ty=Math.max(0,Math.min(S.band?S.band.top:sy,bottom-H/dpr)),o=S.origin||(S.origin=[0,0]);
    // Absolute elements count towards the scroll range: max-width keeps a just narrowed window from scrolling sideways before the next draw.
    // Height must not be clamped: with the iPhone address bar hidden, innerHeight exceeds the layout viewport and clamping would squash the canvas.
    if(c.style.position!=='absolute')Object.assign(c.style,{position:'absolute',maxWidth:'100%',maxHeight:'none'});
    const set=()=>{const v='translate('+(tx-o[0])+'px,'+(ty-o[1])+'px)';if(c.style.transform!==v)c.style.transform=v;};
    set();
    const r=c.getBoundingClientRect(),ex=r.left+rx-tx,ey=r.top+ry-ty;
    if(Math.abs(ex)>.5||Math.abs(ey)>.5){o[0]+=ex;o[1]+=ey;set();}
    return S.off=[tx-rx,ty-ry];
  }
  // Shader parameters for one pane, in CSS pixels; k is device pixels per CSS pixel.
  function lensUniforms(rec,w,hgt,r,k,left,top,sx,sy,tint,plain){
    const gl=S.gl,{lens}=S.progs,m=rec.meta,paper=S.paper;
    const radius=Math.min(r,w/2,hgt/2),bezel=Math.max(6,Math.min(m.bezel,Math.min(w,hgt)*.3)),thick=bezel*.9;
    gl.useProgram(lens.p);gl.uniform1i(lens.u.t,0);gl.uniform1f(lens.u.flip,1);gl.uniform2f(lens.u.size,w,hgt);gl.uniform1f(lens.u.k,k);
    gl.uniform1f(lens.u.radius,radius);gl.uniform1f(lens.u.bezel,bezel);gl.uniform1f(lens.u.thick,thick);gl.uniform1f(lens.u.peak,peakOf(bezel,thick));
    gl.uniform1f(lens.u.shift,bezel*1.5*127/255*m.depth);gl.uniform4f(lens.u.tint,tint[0],tint[1],tint[2],tint[3]);
    gl.uniform1f(lens.u.rim,plain?0:m.rim);gl.uniform1f(lens.u.shine,plain?0:m.shine);gl.uniform1f(lens.u.disp,m.disp);gl.uniform1f(lens.u.shade,plain?0:m.shade);
    gl.uniform4f(lens.u.map,(left-paper.left)/paper.width,(top-paper.top)/paper.height,w*sx/paper.width,hgt*sy/paper.height);
  }
  // Draw one frame: only glass on screen plus 120px above and below. Sampling uses the visible position, press scaling included, so it always matches the wallpaper.
  // Overlay first (drawn at the bottom left of the shared canvas and copied out), then clear and draw flow glass, outer before inner.
  // data-lg is set only after the first draw, and only then does CSS turn off backdrop-filter, so the element looks unchanged until ready.
  const LAG=2;
  function draw(){
    const gl=S.gl,paper=S.paper;if(!gl||S.state!=='ready'||!paper||!S.src)return;
    const {W,H,dpr,vw,vh}=stage(),margin=120,flows=[],vt=S.band?S.band.top:0,[ux,uy]=drift();
    S.drawn=where();
    gl.bindFramebuffer(gl.FRAMEBUFFER,null);gl.clearColor(0,0,0,0);
    for(const [host,rec] of S.hosts){
      if(!host.isConnected){S.hosts.delete(host);continue;}
      const m=rec.meta;if(!m||rec.wrap.parentNode!==host)continue;
      let r=host.getBoundingClientRect();if(rec.fixed&&(ux||uy))r=new DOMRect(r.left-ux,r.top-uy,r.width,r.height);
      const i=m.box,b={x:i.l,y:i.t,w:host.clientWidth-i.l-i.r,h:host.clientHeight-i.t-i.b,r:i.radius};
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
      // Skip frames that would come out identical (idea from bilalgursen/liquid-glass). Overlay glass shows a wallpaper fixed to the screen, so while the page
      // scrolls its position, size, tint, frost and wallpaper stay the same. Copying from WebGL is the most expensive step of the engine; skip it when all
      // inputs match, and draw as usual on hover, press or a new wallpaper.
      const c=rec.canvas,tint=tintOf(rec);
      const key=[cw,ch,k,left,top,sx,sy,b.w,b.h,b.r,tint.join(','),frost.blur,frost.sat,frost.bright,S.key,S.gen,paper.left,paper.top,paper.width,paper.height,
        m.rim,m.shine,m.disp,m.shade,m.bezel,m.depth].join('|');
      if(rec.overlayKey===key&&c.width===cw&&c.height===ch&&host.hasAttribute('data-lg'))continue;
      if(c.width!==cw||c.height!==ch){c.width=cw;c.height=ch;}
      gl.disable(gl.BLEND);gl.enable(gl.SCISSOR_TEST);gl.scissor(0,0,cw,ch);gl.viewport(0,0,cw,ch);gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindTexture(gl.TEXTURE_2D,tex);lensUniforms(rec,b.w,b.h,b.r,k,left,top,sx,sy,tint);gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      const g=rec.ctx||(rec.ctx=c.getContext('2d'));
      g.clearRect(0,0,cw,ch);g.drawImage(S.canvas,0,H-ch,cw,ch,0,0,cw,ch);
      c.lensAt=[left-paper.left,top-paper.top];  // for tests: where this frame samples the wallpaper
      rec.decoKey=null;rec.overlayKey=key;c.lgDraws=(c.lgDraws||0)+1;  // for tests: lgDraws counts redraws
      if(!host.hasAttribute('data-lg'))host.setAttribute('data-lg',rec.marks);
    }
    const [ox,oy]=place(H,dpr),SW=W/dpr,SH=H/dpr;
    gl.disable(gl.SCISSOR_TEST);gl.viewport(0,0,W,H);gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);gl.blendFunc(gl.ONE,gl.ONE_MINUS_SRC_ALPHA);gl.enable(gl.SCISSOR_TEST);
    flows.sort((a,b)=>a.rec.depth-b.rec.depth);
    for(const f of flows){
      const {rec,host,b}=f,now=performance.now(),p=rec.prev,live=p&&now-p[2]<90;
      // The canvas follows the page, but an element moving inside a scroll container is still a frame or two ahead of it. Draw only the overlap of this
      // position and the predicted next one (twice the movement) so glass never spills out; the full shape returns once it stops. Compared in page coordinates.
      const gx=f.left+scrollX,gy=f.top+scrollY,dx=live?gx-p[0]:0,dy=live?gy-p[1]:0;rec.prev=[gx,gy,now];
      const ax=Math.min(Math.abs(dx)*LAG,b.w*f.sx/3),ay=Math.min(Math.abs(dy)*LAG,b.h*f.sy/3);
      f.left+=dx>0?ax:0;f.top+=dy>0?ay:0;
      const w=b.w*f.sx-ax,hgt=b.h*f.sy-ay;
      if(ax||ay)S.until=Math.max(S.until,now+120);
      const L=f.left-ox,T=f.top-oy;   // canvas coordinates
      let x0=Math.max(0,L),y0=Math.max(0,T),x1=Math.min(SW,L+w),y1=Math.min(SH,T+hgt);
      for(const clip of rec.clips){const c=clip.getBoundingClientRect();x0=Math.max(x0,c.left-ox);y0=Math.max(y0,c.top-oy);x1=Math.min(x1,c.right-ox);y1=Math.min(y1,c.bottom-oy);}
      if(x1-x0<.5||y1-y0<.5)continue;
      const X=Math.round(L*dpr),Y=Math.round(T*dpr),VW=Math.max(1,Math.round((L+w)*dpr)-X),VH=Math.max(1,Math.round((T+hgt)*dpr)-Y);
      const sx0=Math.floor(x0*dpr),sy0=Math.floor(y0*dpr);
      gl.scissor(sx0,H-Math.ceil(y1*dpr),Math.ceil(x1*dpr)-sx0,Math.ceil(y1*dpr)-sy0);gl.viewport(X,H-Y-VH,VW,VH);
      gl.bindTexture(gl.TEXTURE_2D,f.tex);lensUniforms(rec,VW/dpr,VH/dpr,b.r*Math.min(f.sx,f.sy),dpr,X/dpr+ox,Y/dpr+oy,1,1,[0,0,0,0],true);
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4);
      host.lgLensAt=[X/dpr+ox-paper.left,Y/dpr+oy-paper.top];  // for tests
      if(!host.hasAttribute('data-lg'))host.setAttribute('data-lg',rec.marks);
    }
    gl.disable(gl.SCISSOR_TEST);gl.disable(gl.BLEND);
  }
  // For tests: draw a frame, then read the shared canvas color at a point in CSS coordinates.
  function probe(x,y){
    if(!S.gl||S.state!=='ready')return null;draw();
    const dpr=Math.min(2,devicePixelRatio||1),px=new Uint8Array(4);
    const [ox,oy]=S.off||[0,0];x-=ox;y-=oy;
    S.gl.readPixels(Math.round(x*dpr),S.canvas.height-1-Math.round(y*dpr),1,1,S.gl.RGBA,S.gl.UNSIGNED_BYTE,px);return [...px];
  }
  // Repaint if the page settles late. After the last scroll event it may still move (iPhone momentum, address bar, bounce), leaving the glass misaligned
  // until the next interaction. Each draw records the scroll and viewport state; it is compared 80, 150, 400 and 1000ms after the last scroll and on
  // scrollend, and redrawn if different.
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
  // Register an element (repeat calls are fine; paint decides where it is drawn). pseudo: draw the glass in its ::before.
  // Elements whose background is an image or gradient are left alone. Frost comes from the current backdrop-filter.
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
      // Browsers may drop 2D canvases under memory pressure and restore them blank: redraw even if the inputs are unchanged.
      canvas.addEventListener('contextrestored',()=>{rec.overlayKey=null;rec.decoKey=null;kick(150);});
      // Repaint when an element changes size (e.g. a panel that grows after loading), or CSS would stretch the old canvas.
      if(!S.sizes&&window.ResizeObserver)S.sizes=new ResizeObserver(()=>{if(!S.sizing)S.sizing=requestAnimationFrame(()=>{S.sizing=0;paint();});});
      S.sizes?.observe(host);
    }
    return true;
  }
  function detach(host){
    const rec=S.hosts.get(host);if(!rec)return;
    rec.wrap.remove();host.removeAttribute('data-lg');delete host.lgLensAt;S.hosts.delete(host);S.sizes?.unobserve(host);
  }
  // Each owner manages only its own list: attach what is listed, detach what it no longer lists (e.g. after switching tabs), then paint once.
  // items: elements, or [element, {pseudo}].
  // Reduced motion (html[data-reduce-motion] or the system setting): no refraction, only the CSS backdrop-filter. Glass is detached and the shared canvas
  // hidden, but this is not a failure (onFail is not called); turning it off attaches each owner's latest list again.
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
  // The layout changed (new element, wallpaper or size): read styles and wallpaper again and draw at once. Call it in a rAF so new elements get glass in the same frame.
  function paint(){
    if(!ok()||flat())return;
    const source=wall();S.paper=source.rect;
    const key=JSON.stringify([source.look,Math.round(source.rect.width),Math.round(source.rect.height)]);
    // Also repaint when the wallpaper element itself resizes (a full-screen iPhone app fills its height late, without a resize event), or the bottom stays empty.
    const paperNode=document.querySelector('.wallpaper,.console-wallpaper');
    if(S.sizes&&paperNode!==S.paperNode){if(S.paperNode)S.sizes.unobserve(S.paperNode);if(paperNode)S.sizes.observe(paperNode);S.paperNode=paperNode;}
    // The wallpaper has no size yet: build the texture later. Treating this as a failure would disable glass for good.
    if(key!==S.key&&source.rect.width>=1&&source.rect.height>=1){S.key=key;build(source);}
    for(const [host,rec] of S.hosts){if(!host.isConnected){S.hosts.delete(host);S.sizes?.unobserve(host);continue;}refresh(rec);}
    for(const rec of S.hosts.values())rec.parent=outer(rec);
    for(const rec of S.hosts.values()){let d=0;for(let r=rec.parent;r;r=r.parent)d++;rec.depth=d;}
    draw();
  }
  // Band drawing, for an iframe stretched to its full content height that does not scroll itself: its viewport is the whole page, so paint() on every
  // scroll would read all styles and redraw everything. The outer page passes the visible part instead (top and height in iframe coordinates); the shared
  // canvas covers only that part. This remeasures the wallpaper and redraws without reading styles. Pass anything but valid numbers to cancel.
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
    // Presses and transitions on switches, sliders and segments (drawn by the controls engine) never change a pane's shape: skip the full redraw, which
    // would drop frames on phones. This includes focusout when focus moves to a control.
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
// Glass controls (switches, sliders, segments), ported from liquidglass.onemorethink.dev (bilalgursen/liquid-glass, MIT).
// Each control gets a <canvas>: the lower layer (bg) holds track, fill and text in Canvas2D, the upper one (fg) the text on the glass. One shared WebGL2
// context renders the refraction with a single lens shader and copies it to each control.
// The native element still handles clicks, keyboard and state; the canvas ignores pointers. It redraws only while animating.
// Without WebGL2, or if the shader fails, everything returns to native styles (data-lgc is removed).
(()=>{
  if(window.LiquidGlassControls)return;
  const SWITCH='.control-switch,.toggle-switch,.nas-child-switch,.runtime-switch,input.ios-switch';
  const RANGE='input[type=range].ios-range';
  const SEGMENTS='.segments';
  const ALL=SWITCH+','+RANGE+','+SEGMENTS;
  const saturate=v=>Math.max(0,Math.min(1,v)),lerp=(a,b,t)=>a+(b-a)*t;
  // Spring of the reference implementation (physics.ts, stepSpring).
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
  // Resting frosted pill to enlarged clear lens while pressed (physics.ts, pressedLens).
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
  // Lens shader: FRAGMENT from the reference runtime.ts, with the same height field, refraction, dispersion, frost, inner shadow, rim, caustics and shadow.
  // Differences: undrawn areas stay transparent, because the page itself is glass, and the output is premultiplied alpha.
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
  // Textures are premultiplied (UNPACK_PREMULTIPLY_ALPHA), so everything is computed premultiplied and the output is not multiplied again.
  // Do not divide by alpha first: at the blurred track edge alpha is tiny, the color saturates and the lens glows. Multiplying the output again would
  // darken a translucent track twice.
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
  // A page may replace elements when it repaints: the same control (matched by aria-label and so on) reappearing within 2 seconds keeps its animation state.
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
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL,true);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);   // flip canvas layers to GL's bottom-left origin on upload
      canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();fail();});
      Object.assign(S,{gl,canvas,prog});return true;
    }catch(_){fail();return false;}
  }
  // Look up the system's reduced motion setting once and update it on change; matchMedia per control and frame is costly on phones.
  const motionQuery=matchMedia('(prefers-reduced-motion: reduce)');let motionOff=motionQuery.matches;
  motionQuery.addEventListener?.('change',()=>{motionOff=motionQuery.matches;});
  const reduced=()=>motionOff||document.documentElement.hasAttribute('data-reduce-motion');
  const kindOf=el=>el.matches(RANGE)?'range':el.matches(SEGMENTS)?'segments':'switch';
  const checkedOf=el=>el instanceof HTMLInputElement?el.checked:el.getAttribute('aria-checked')==='true';
  const activeOf=el=>[...el.children].find(b=>b.matches('.active,[aria-checked=true],[aria-pressed=true],[aria-current=page]'));
  // Wrap native inputs, which cannot have children, in a positioned container; buttons and segments hold the canvas themselves.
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
    if(kind==='range'&&host.classList.contains('hue'))return;   // hue sliders are a gradient of swatches: keep them native
    const v={host,kind,pos:{x:0,v:0},press:{x:0,v:0},ix:{x:0,v:0},iw:{x:0,v:0},pressed:false,dirty:true,until:0,init:false,stretch:0};
    const before=memory.get(keyOf(host));
    // Keep only position and motion, not the pressed state. If the page repaints at release (iPhone fires change before pointerup), the new element never sees
    // the release and would stay enlarged. The press spring keeps its value and shrinks back from there.
    if(before&&performance.now()-before.at<2000){Object.assign(v,before);v.pressed=false;v.init=true;memory.delete(keyOf(host));}
    S.byHost.set(host,v);S.views.add(v);mount(v);host.setAttribute('data-lgc','on');
    S.sizes?.observe(host);
    // Redraw only the control in motion.
    const down=event=>{if(event.button>0||host.matches(':disabled,[aria-disabled=true]'))return;v.pressed=true;kick(450,v);};
    const up=()=>{if(!v.pressed)return;v.pressed=false;kick(450,v);};
    host.addEventListener('pointerdown',down);
    for(const type of ['pointerup','pointercancel','pointerleave','lostpointercapture'])host.addEventListener(type,up);
    host.addEventListener('input',()=>kick(450,v));host.addEventListener('change',()=>kick(450,v));
    // Setting checked from code fires no input or change event, so the switch would keep its old look: intercept writes to checked on this element and
    // redraw if the value changed. Switches using aria-checked are watched by attribute.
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
  // Turn a dropdown into segments: select[data-tabs] is hidden and followed by role=radio buttons. Clicking one sets the select and fires change; setting
  // select.value from code updates the segments, so existing code keeps working. With data-short the button shows the short text and the full one as a title.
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
    // When the select is disabled (e.g. while saving), disable the segments too.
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
  // Watch a root (document or shadow root): new controls attach by themselves and state changes redraw.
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
  // Motion: position and press are springs; with reduced motion they jump to the target.
  function step(v,dt){
    const snap=reduced()||!v.init;
    // Reduced motion: no refraction, and a pressed control stays a frosted pill.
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
  // Per control: the canvas's design unit, margins and content; returns the lens parameters.
  function layout(v){
    const r=v.host.getBoundingClientRect();
    if(v.kind==='switch'){
      // Reference Switch: a 137x60 unit track and an 81x51 knob, sized by height (CSS sets the width by aspect-ratio 137/60). When squeezed the knob shrinks along.
      const unit=r.height/60,tw=r.width/unit,knobH=51,knobW=Math.min(81,tw*81/137),pad=(60-knobH)/2,lensScale=1.55;
      return {r,unit,margin:{x:60,top:50,bottom:130},draw(bg,fg,m){
        bg.save();bg.scale(unit,unit);
        // Track colors come from --lgc-off and --lgc-on (the native track is hidden) and fade by position.
        rounded(bg,m.x,m.top,tw,60,30);bg.fillStyle=css(v.host,'--lgc-off').trim()||'rgba(120,120,128,.32)';bg.fill();
        bg.globalAlpha=saturate(v.pos.x);bg.fillStyle=css(v.host,'--lgc-on').trim()||'#34c759';bg.fill();bg.globalAlpha=1;bg.restore();
        const k=knobH*lensScale/120,o={...scaled(OPTICS,k),refraction:26,cornerRadius:999};
        const lens=pressedLens(v.press.x,{w:knobW,h:knobH},{w:knobW*lensScale,h:knobH*lensScale},1,o);
        return {...lens,x:m.x+pad+knobW/2+v.pos.x*(tw-knobW-pad*2),y:m.top+30,sx:1,sy:1,shift:0};
      }};
    }
    if(v.kind==='range'){
      // Reference RangeSlider: track 32 units, thumb 132x68 at rest and 245x120 pressed; 1 unit = track height (--lgc-track-h, default 12px) / 32.
      // CSS sets the element's height to 68 units + 8px. Track and thumb share its vertical center.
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
    // Segments: 1 design unit = 1 CSS px. Fill and text go into bg, which the lens refracts; text also goes into fg, sharp on the frosted pill.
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
    v.lens={x:lens.x*u-m.x*u,y:lens.y*u-m.top*u,hx:lens.hx*u,hy:lens.hy*u,frost:lens.frost};   // for tests: the lens position in element coordinates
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
// Tab bar lens (LiquidGlassTabs): buttons in .glass-tabs are transparent and each bar has one tinted glass lens (.tab-lens) that slides to the selected tab.
// The lens is an ordinary element: LiquidGlassGL draws its refraction, and without WebGL it is CSS frost.
// It slides with Web Animations rather than CSS transitions, which do not start if the page hides the bar for an instant while switching.
// If the page replaces the bar on every repaint, the lens starts from where the same bar (aria-label) was within the last 1.5 seconds.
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
  // While sliding, continue from the position currently seen, so a second click does not jump back.
  function seen(bar,lens){
    if(lens.lgAnim?.playState!=='running')return lens.lgBox;
    const r=lens.getBoundingClientRect(),b=bar.getBoundingClientRect();
    return {x:r.left-b.left-bar.clientLeft+bar.scrollLeft,y:r.top-b.top-bar.clientTop+bar.scrollTop,w:r.width,h:r.height};
  }
  // The easing overshoots, so at the outermost tab the lens would widen a scrollable bar and flash a scrollbar. Bars that need no scrolling get
  // overflow:hidden while the lens slides; it is restored afterwards.
  function clip(bar,lens,anim){
    const s=getComputedStyle(bar);
    if(bar.lgClip==null){
      if(!/auto|scroll/.test(s.overflowX+' '+s.overflowY))return;
      if(bar.scrollWidth>bar.clientWidth+1||bar.scrollHeight>bar.clientHeight+1)return;   // it scrolls anyway: leave it
      bar.lgClip=bar.style.overflow;
    }
    bar.style.overflow='hidden';
    const done=()=>{if(lens.lgAnim!==anim||bar.lgClip==null)return;bar.style.overflow=bar.lgClip;bar.lgClip=null;};
    anim.finished.then(done,done);
  }
  // When the bar is wider than the screen, center the selected tab if it is not fully visible. Only when the selection changes or the bar is rebuilt, so it never fights the user's own scrolling.
  function reveal(bar,box){
    if(bar.scrollWidth<=bar.clientWidth+1)return;
    if(box.x<bar.scrollLeft||box.x+box.w>bar.scrollLeft+bar.clientWidth)bar.scrollLeft=box.x-(bar.clientWidth-box.w)/2;
  }
  function place(bar,snap){
    const lens=bar.lgTabLens;if(!lens||!bar.isConnected)return;
    const on=[...bar.children].find(b=>b!==lens&&b.matches(ON)&&b.offsetWidth);
    if(!on){if(!lens.hidden)lens.hidden=true;return;}
    const box={x:on.offsetLeft,y:on.offsetTop,w:on.offsetWidth,h:on.offsetHeight};
    const from=snap||lens.hidden||reduced()?null:seen(bar,lens);
    if(lens.hidden)lens.hidden=false;
    lens.style.borderRadius=getComputedStyle(on).borderRadius;
    // Same target: do nothing. ResizeObserver calls this again while sliding and must not cancel the animation.
    if(same(box,lens.lgBox))return;
    lens.lgAnim?.cancel();put(lens,box);reveal(bar,box);
    if(from&&!same(from,box)&&lens.animate){
      lens.lgAnim=lens.animate([frame(from),frame(box)],{duration:450,easing:'cubic-bezier(.3,1.3,.5,1)'});
      clip(bar,lens,lens.lgAnim);
      window.LiquidGlassGL?.kick?.(550);
    }
    last.set(keyOf(bar),{...box,left:bar.scrollLeft,at:performance.now()});
  }
  const sizes=window.ResizeObserver?new ResizeObserver(list=>{for(const e of list)place(e.target,true);}):null;
  function attach(bar){
    if(bar.lgTabLens)return;
    const lens=document.createElement('span');lens.className='tab-lens';lens.setAttribute('aria-hidden','true');lens.hidden=true;
    bar.prepend(lens);bar.lgTabLens=lens;bar.setAttribute('data-lens','');bars.add(bar);
    const before=last.get(keyOf(bar)),fresh=before&&performance.now()-before.at<1500;
    if(fresh&&before.left)bar.scrollLeft=before.left;   // a rebuilt bar starts at the far left: restore it, then place() decides
    bar.addEventListener('scroll',()=>{bar.lgLeft=bar.scrollLeft;},{passive:true});
    if(fresh&&!reduced()){lens.hidden=false;put(lens,before);place(bar,false);}
    else place(bar,true);
    new MutationObserver(list=>{if(list.some(r=>r.target!==lens))place(bar,false);})
      .observe(bar,{subtree:true,attributes:true,attributeFilter:['class','aria-current','aria-selected','aria-pressed','hidden']});
    sizes?.observe(bar);
  }
  function scan(root=document){
    // Remember where the lens of a replaced bar was and when it was replaced, then attach the new one, which slides from there.
    // The time counts from the replacement, not the last move, so it slides however long the tab was open.
    for(const bar of bars)if(!bar.isConnected){bars.delete(bar);sizes?.unobserve(bar);
      const box=bar.lgTabLens?.lgBox;if(box&&!bar.lgTabLens.hidden)last.set(keyOf(bar),{...box,left:bar.lgLeft||0,at:performance.now()});}
    for(const bar of root.querySelectorAll(BAR))attach(bar);
  }
  let pending=0;
  function start(){
    scan();
    new MutationObserver(()=>{if(!pending)pending=requestAnimationFrame(()=>{pending=0;scan();});})
      .observe(document.documentElement,{childList:true,subtree:true});
    // Some pages fire resize while switching tabs, when the selection has already changed; aligning at once would beat the slide and look like a jump.
    // Wait a frame: a slide that has started keeps its target, and a real resize still aligns directly.
    let sizing=0;addEventListener('resize',()=>{cancelAnimationFrame(sizing);sizing=requestAnimationFrame(()=>{for(const bar of bars)place(bar,true);});});
    document.fonts?.ready.then(()=>{for(const bar of bars)place(bar,true);});
  }
  window.LiquidGlassTabs={scan,place:bar=>place(bar,true)};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();
/* liquid-glass-tabs:end */
