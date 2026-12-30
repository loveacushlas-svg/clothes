/* 電子衣櫃 3D 試衣間（Three.js r128，MIT，本機 vendored three.min.js，離線可用）
   近真人級參數化人偶：立體五官（眼球/鼻/唇/耳）、髮片頭髮、皮膚質感材質、
   服裝為包覆身體的 3D 剪裁殼層＋布紋褶皺，可拖曳 360° 旋轉展示。
   WebGL 不可用時自動退回原本的 2D 人偶。 */
"use strict";
(function(){
const D3={ok:false,renderer:null,scene:null,camera:null,root:null,model:null,canvas:null,
  rotY:-0.12,vel:0,auto:false,camZ:7.3,sig:"",raf:0,texCache:{},dragging:false};
window.__doll3d=D3;

function webglOK(){
  try{
    if(!window.THREE)return false;
    const c=document.createElement("canvas");
    return !!(window.WebGLRenderingContext&&(c.getContext("webgl")||c.getContext("experimental-webgl")));
  }catch(e){return false}
}
const bf=()=>0.80+((doll.body??45)/100)*0.58;           // 身形寬度係數
const hScale=()=>0.90+((doll.height-140)/60)*0.22;      // 身高縮放
const V=(x,y,z)=>new THREE.Vector3(x,y,z);
function rotateHue(hex,deg){
  if(!deg)return hex;
  const n=parseInt(hex.slice(1),16);
  let r=(n>>16)/255,g=((n>>8)&255)/255,b=(n&255)/255;
  const mx=Math.max(r,g,b),mn=Math.min(r,g,b),l=(mx+mn)/2;
  let h=0,s=0;const d=mx-mn;
  if(d){s=l>0.5?d/(2-mx-mn):d/(mx+mn);
    if(mx===r)h=((g-b)/d+(g<b?6:0));else if(mx===g)h=(b-r)/d+2;else h=(r-g)/d+4;h*=60}
  h=((h+deg)%360+360)%360;
  const c=(1-Math.abs(2*l-1))*s,x=c*(1-Math.abs((h/60)%2-1)),m=l-c/2;
  let rgb=[0,0,0];
  if(h<60)rgb=[c,x,0];else if(h<120)rgb=[x,c,0];else if(h<180)rgb=[0,c,x];
  else if(h<240)rgb=[0,x,c];else if(h<300)rgb=[x,0,c];else rgb=[c,0,x];
  return "#"+rgb.map(v=>Math.round((v+m)*255).toString(16).padStart(2,"0")).join("");
}
const itemColor=i=>rotateHue(colorHex(i.color||"其他"),i.hue||0);
const lin=hex=>new THREE.Color(hex).convertSRGBToLinear();

/* ---------- 紋理 ---------- */
let bumpTex=null,skinBumpTex=null;
function weaveBump(){
  if(bumpTex)return bumpTex;
  const c=document.createElement("canvas");c.width=c.height=256;
  const x=c.getContext("2d");x.fillStyle="#808080";x.fillRect(0,0,256,256);
  for(let j=0;j<256;j+=3)for(let i=0;i<256;i+=3){
    const v=104+((i+j)%6===0?44:0)+Math.random()*22;
    x.fillStyle=`rgb(${v},${v},${v})`;x.fillRect(i,j,3,2);
  }
  bumpTex=new THREE.CanvasTexture(c);
  bumpTex.wrapS=bumpTex.wrapT=THREE.RepeatWrapping;bumpTex.repeat.set(9,9);
  return bumpTex;
}
function skinBump(){
  if(skinBumpTex)return skinBumpTex;
  const c=document.createElement("canvas");c.width=c.height=256;
  const x=c.getContext("2d");x.fillStyle="#808080";x.fillRect(0,0,256,256);
  for(let i=0;i<9000;i++){
    const v=112+Math.random()*32|0;
    x.fillStyle=`rgba(${v},${v},${v},.5)`;
    x.fillRect(Math.random()*256,Math.random()*256,1.4,1.4);
  }
  skinBumpTex=new THREE.CanvasTexture(c);
  skinBumpTex.wrapS=skinBumpTex.wrapT=THREE.RepeatWrapping;skinBumpTex.repeat.set(5,5);
  return skinBumpTex;
}
function garmentTexture(item,variant){
  const key=item.id+"|"+(item.hue||0)+"|"+(item.image?item.image.length:0)+"|"+item.color+"|v9|"+(variant||"");
  if(D3.texCache[key])return D3.texCache[key];
  const base=itemColor(item),S=1024;
  const c=document.createElement("canvas");c.width=S;c.height=S;
  const x=c.getContext("2d");
  x.fillStyle=base;x.fillRect(0,0,S,S);
  const tex=new THREE.CanvasTexture(c);
  tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  D3.texCache[key]=tex;
  const finish=()=>{
    /* 包覆弧面明暗 + 垂墜褶皺陰影 */
    const grad=x.createLinearGradient(0,0,S,0);
    grad.addColorStop(0,"rgba(0,0,0,.26)");grad.addColorStop(.24,"rgba(255,255,255,.10)");
    grad.addColorStop(.5,"rgba(255,255,255,.02)");grad.addColorStop(.76,"rgba(0,0,0,.12)");
    grad.addColorStop(1,"rgba(0,0,0,.28)");
    x.fillStyle=grad;x.fillRect(0,0,S,S);
    for(let i=0;i<26;i++){
      const fx=(i/26)*S+Math.sin(i*7.3)*14;
      const fg=x.createLinearGradient(fx-16,0,fx+16,0);
      fg.addColorStop(0,"rgba(0,0,0,0)");
      fg.addColorStop(.5,i%2?"rgba(0,0,0,.075)":"rgba(255,255,255,.07)");
      fg.addColorStop(1,"rgba(0,0,0,0)");
      x.fillStyle=fg;x.fillRect(fx-16,0,32,S);
    }
    /* 布紋織紋 */
    x.globalAlpha=.022;
    for(let j=0;j<S;j+=4){x.fillStyle=j%8?"#000":"#fff";x.fillRect(0,j,S,1)}
    for(let i=0;i<S;i+=4){x.fillStyle=i%8?"#fff":"#000";x.fillRect(i,0,1,S)}
    x.globalAlpha=1;
    /* 車縫線：側縫 + 下襬 */
    x.strokeStyle="rgba(255,255,255,.38)";x.lineWidth=3;x.setLineDash([12,9]);
    [26,S-26].forEach(px=>{x.beginPath();x.moveTo(px,20);x.lineTo(px,S-20);x.stroke()});
    x.beginPath();x.moveTo(14,S-42);x.lineTo(S-14,S-42);x.stroke();
    x.setLineDash([]);
    tex.needsUpdate=true;
  };
  if(item.preset){
    const nm=item.name||"";
    x.save();x.translate(512,0);x.scale(.58,1);
    if(/愛心/.test(nm)){
      x.fillStyle="#f6a3bd";x.beginPath();
      x.moveTo(0,330);x.bezierCurveTo(-88,222,-182,288,-182,384);
      x.bezierCurveTo(-182,472,-88,526,0,596);x.bezierCurveTo(88,526,182,472,182,384);
      x.bezierCurveTo(182,288,88,222,0,330);x.fill();
      x.fillStyle="rgba(255,255,255,.35)";x.beginPath();
      x.ellipse(-72,352,44,26,-.6,0,7);x.fill();
    }else if(/連衣裙|洋裝/.test(nm)){
      x.fillStyle="rgba(255,255,255,.8)";
      [[-180,180],[0,260],[190,160],[-120,520],[140,540],[0,700],[-260,380],[270,400],[-60,620],[210,660],[-200,800],[90,860]]
        .forEach(p=>{x.beginPath();x.arc(p[0],p[1],23,0,7);x.fill()});
      if(variant!=="skirt"){x.fillStyle="#e75480";x.fillRect(-512,408,1024,64);}
      x.fillStyle="#fff0f4";x.beginPath();
      if(variant!=="skirt"){x.moveTo(0,440);x.lineTo(-96,396);x.quadraticCurveTo(-108,440,-86,482);x.lineTo(0,456);
      x.lineTo(86,482);x.quadraticCurveTo(108,440,96,396);x.closePath();x.fill();}
    }else if(/百褶裙/.test(nm)){
      for(let px=-440;px<=440;px+=56){
        const g2=x.createLinearGradient(px-28,0,px+28,0);
        g2.addColorStop(0,"rgba(0,0,0,.20)");g2.addColorStop(.5,"rgba(255,255,255,.20)");
        g2.addColorStop(1,"rgba(0,0,0,.20)");
        x.fillStyle=g2;x.fillRect(px-28,0,56,S);
      }
    }else if(/牛仔褲/.test(nm)){
      x.strokeStyle="rgba(242,201,76,.9)";x.lineWidth=7;x.setLineDash([16,12]);
      x.beginPath();x.moveTo(-300,120);x.quadraticCurveTo(-180,260,-60,224);x.stroke();
      x.beginPath();x.moveTo(300,120);x.quadraticCurveTo(180,260,60,224);x.stroke();
      x.beginPath();x.moveTo(0,80);x.lineTo(0,340);x.stroke();x.setLineDash([]);
      x.fillStyle="rgba(255,255,255,.14)";x.fillRect(-512,0,1024,92);

    }else if(/襯衫/.test(nm)){
      x.strokeStyle="rgba(160,130,90,.5)";x.lineWidth=8;
      x.beginPath();x.moveTo(0,40);x.lineTo(0,1000);x.stroke();
      x.fillStyle="#c9a86a";
      [150,280,410,540,670,800,930].forEach(py=>{x.beginPath();x.arc(0,py,15,0,7);x.fill();
        x.fillStyle="#a8874f";x.beginPath();x.arc(0,py,6,0,7);x.fill();x.fillStyle="#c9a86a"});
      x.strokeStyle="rgba(160,130,90,.45)";x.lineWidth=7;
      x.strokeRect(96,300,140,164);
      x.beginPath();x.moveTo(-96,40);x.lineTo(0,150);x.lineTo(96,40);x.stroke();
    }
    x.restore();
    finish();
  }else if(item.image&&typeof Image!=="undefined"){
    const img=new Image();
    img.onload=()=>{
      try{
        /* 照片以 cover 方式印滿服裝正面版面，邊緣漸層融入布色，像印花布料 */
        const pc=document.createElement("canvas");pc.width=560;pc.height=920;
        const px2=pc.getContext("2d");
        const sc=Math.max(560/img.width,920/img.height);
        const w=img.width*sc,h=img.height*sc;
        if(item.hue)px2.filter=`hue-rotate(${item.hue}deg)`;
        px2.drawImage(img,(560-w)/2,(920-h)/2,w,h);
        px2.filter="none";
        px2.globalCompositeOperation="destination-in";
        const mg=px2.createLinearGradient(0,0,560,0);
        mg.addColorStop(0,"rgba(0,0,0,0)");mg.addColorStop(.14,"rgba(0,0,0,1)");
        mg.addColorStop(.86,"rgba(0,0,0,1)");mg.addColorStop(1,"rgba(0,0,0,0)");
        px2.fillStyle=mg;px2.fillRect(0,0,560,920);
        const mg2=px2.createLinearGradient(0,0,0,920);
        mg2.addColorStop(0,"rgba(0,0,0,0)");mg2.addColorStop(.08,"rgba(0,0,0,1)");
        mg2.addColorStop(.94,"rgba(0,0,0,1)");mg2.addColorStop(1,"rgba(0,0,0,0)");
        px2.fillStyle=mg2;px2.fillRect(0,0,560,920);
        x.drawImage(pc,512-280,52);
        finish();requestRender();
      }catch(e){finish()}
    };
    img.onerror=()=>finish();
    img.src=item.image;
  }else finish();
  return tex;
}
function garmentMat(item,opts,variant){
  return new THREE.MeshStandardMaterial(Object.assign({
    map:garmentTexture(item,variant),roughness:.84,metalness:0,envMapIntensity:.28,
    bumpMap:weaveBump(),bumpScale:.016,side:THREE.DoubleSide},opts||{}));
}
function solidGarmentMat(item){
  return new THREE.MeshStandardMaterial({color:lin(itemColor(item)),roughness:.85,
    metalness:0,envMapIntensity:.28,bumpMap:weaveBump(),bumpScale:.014,side:THREE.DoubleSide});
}
function solidMat(color,rough){
  return new THREE.MeshStandardMaterial({color:lin(color),roughness:rough==null?.62:rough,
    metalness:0,envMapIntensity:.3});
}
function skinMat(){
  return new THREE.MeshPhysicalMaterial({color:lin(doll.skin),roughness:.46,metalness:0,
    clearcoat:.14,clearcoatRoughness:.65,bumpMap:skinBump(),bumpScale:.0025,envMapIntensity:.38});
}

/* ---------- 幾何工具 ---------- */
function ellipsoid(rx,ry,rz,mat,x,y,z,seg){
  const m=new THREE.Mesh(new THREE.SphereGeometry(1,seg||40,seg?Math.round(seg*.72):28),mat);
  m.scale.set(rx,ry,rz);m.position.set(x||0,y||0,z||0);
  m.castShadow=true;return m;
}
/* 沿線段的漸細肢體（多段橢球鏈，肌肉曲線） */
function limb(a,b,r1,r2,mat,bulge){
  const g=new THREE.Group();
  const dir=new THREE.Vector3().subVectors(b,a),len=dir.length();
  const tube=new THREE.Mesh(new THREE.CylinderGeometry(r2,r1,len,28,10),mat);
  tube.position.copy(a).addScaledVector(dir,.5);
  tube.quaternion.setFromUnitVectors(V(0,1,0),dir.clone().normalize());
  tube.castShadow=true;g.add(tube);
  if(bulge){
    const p=a.clone().lerp(b,.34);
    const r=(r1+(r2-r1)*.34)*(1+bulge*.5);
    const m=ellipsoid(r*.99,len*.30,r*.92,mat,p.x,p.y,p.z,28);
    m.quaternion.setFromUnitVectors(V(0,1,0),dir.clone().normalize());
    g.add(m);
  }
  g.add(ellipsoid(r1*.99,r1*1.05,r1*.92,mat,a.x,a.y,a.z,28));
  g.add(ellipsoid(r2*.99,r2*1.05,r2*.92,mat,b.x,b.y,b.z,28));
  return g;
}
/* 服裝管（袖/褲管）：漸細 + 布褶起伏 */
function clothTube(a,b,r1,r2,mat,fold){
  const dir=new THREE.Vector3().subVectors(b,a),len=dir.length();
  const geo=new THREE.CylinderGeometry(r2,r1,len,36,16,true);
  const pos=geo.attributes.position;
  for(let i=0;i<pos.count;i++){
    const px=pos.getX(i),py=pos.getY(i),pz=pos.getZ(i);
    const ang=Math.atan2(px,pz),t=(py/len)+.5;
    const w=1+Math.sin(ang*9+t*5)*(fold||.02)+Math.sin(ang*4-t*8)*(fold||.02)*.7;
    pos.setX(i,px*w);pos.setZ(i,pz*w*.94);
  }
  geo.computeVertexNormals();
  const m=new THREE.Mesh(geo,mat);
  m.position.copy(a).addScaledVector(dir,.5);
  m.quaternion.setFromUnitVectors(V(0,1,0),dir.clone().normalize());
  m.castShadow=true;
  const g=new THREE.Group();g.add(m);
  const cap=ellipsoid(r1,r1*.8,r1*.92,mat,a.x,a.y,a.z,28);g.add(cap);
  return g;
}
function cuffRing(p,r,mat,dirV){
  const m=new THREE.Mesh(new THREE.TorusGeometry(r,.016,12,36),mat);
  m.position.copy(p);
  m.quaternion.setFromUnitVectors(V(0,0,1),dirV.clone().normalize());
  m.castShadow=true;return m;
}
/* 平滑 profile（Catmull-Rom 取樣） */
function smoothProfile(pts,n){
  const out=[];
  for(let i=0;i<pts.length-1;i++){
    const p0=pts[Math.max(0,i-1)],p1=pts[i],p2=pts[i+1],p3=pts[Math.min(pts.length-1,i+2)];
    const steps=Math.max(2,Math.round(n/(pts.length-1)));
    for(let j=0;j<steps;j++){
      const t=j/steps,t2=t*t,t3=t2*t;
      const cr=(a,b,c,d)=>.5*((2*b)+(-a+c)*t+(2*a-5*b+4*c-d)*t2+(-a+3*b-3*c+d)*t3);
      out.push([Math.max(.012,cr(p0[0],p1[0],p2[0],p3[0])),cr(p0[1],p1[1],p2[1],p3[1])]);
    }
  }
  out.push(pts[pts.length-1]);
  return out;
}
/* 車縫殼層：profile=[[半徑,y],...]，接縫在背面、正面 u=0.5，褶皺向裙襬增強 */
function shell(profile,mat,opts){
  opts=opts||{};
  const prof=smoothProfile(profile,44);
  const pts=prof.map(p=>new THREE.Vector2(Math.max(.012,p[0]),p[1]));
  const geo=new THREE.LatheGeometry(pts,72,opts.phiStart==null?Math.PI:opts.phiStart,
    opts.phiLength==null?Math.PI*2:opts.phiLength);
  const ys=profile.map(p=>p[1]),yMin=Math.min(...ys),yMax=Math.max(...ys);
  const pos=geo.attributes.position,fold=opts.fold==null?.012:opts.fold;
  for(let i=0;i<pos.count;i++){
    const px=pos.getX(i),py=pos.getY(i),pz=pos.getZ(i);
    const ang=Math.atan2(px,pz);
    const hemT=yMax>yMin?1-(py-yMin)/(yMax-yMin):0;      // 越靠下襬褶皺越明顯
    const w=1+Math.sin(ang*13+py*6)*fold*(.16+hemT)
             +Math.sin(ang*6-py*9)*fold*.8*(.3+hemT*.7);
    pos.setX(i,px*w);pos.setZ(i,pz*w);
  }
  geo.computeVertexNormals();
  const m=new THREE.Mesh(geo,mat);
  m.scale.set(opts.sx||1.16,1,opts.sz||.79);
  m.castShadow=true;
  return m;
}
function curveTube(points,r,mat,seg){
  const curve=new THREE.CatmullRomCurve3(points);
  const m=new THREE.Mesh(new THREE.TubeGeometry(curve,seg||24,r,10,false),mat);
  m.castShadow=true;return m;
}

/* ---------- 臉部皮膚紋理（五官本體為 3D 幾何） ---------- */
function faceTexture(){
  const c=document.createElement("canvas");c.width=1024;c.height=512;
  const x=c.getContext("2d");
  const cx=256,cy=256;
  const skinD=shade(doll.skin,-13),skinL=shade(doll.skin,17);
  x.fillStyle=doll.skin;x.fillRect(0,0,1024,512);
  const grad=x.createRadialGradient(cx,cy-70,40,cx,cy,300);
  grad.addColorStop(0,skinL);grad.addColorStop(.6,doll.skin);grad.addColorStop(1,skinD);
  x.fillStyle=grad;x.fillRect(0,0,1024,512);
  /* 膚質微粒 */
  for(let i=0;i<5200;i++){
    x.fillStyle=Math.random()>.5?"rgba(255,255,255,.05)":"rgba(120,70,50,.05)";
    x.fillRect(Math.random()*1024,Math.random()*512,1.6,1.6);
  }
  /* 眼影與臥蠶陰影 */
  [-44,44].forEach(dx=>{
    const g2=x.createRadialGradient(cx+dx,cy-26,4,cx+dx,cy-26,44);
    g2.addColorStop(0,"rgba(196,130,120,.30)");g2.addColorStop(1,"rgba(196,130,120,0)");
    x.fillStyle=g2;x.beginPath();x.ellipse(cx+dx,cy-26,44,30,0,0,7);x.fill();
    x.strokeStyle="rgba(150,95,80,.28)";x.lineWidth=3;
    x.beginPath();x.moveTo(cx+dx-24,cy+2);x.quadraticCurveTo(cx+dx,cy+12,cx+dx+24,cy+2);x.stroke();
  });
  /* 腮紅 */
  const blushOp=Math.min(.55,((doll.blush??40)/100)*.62*(doll.expression==="害羞"?1.5:1));
  [-66,66].forEach(dx=>{
    const g2=x.createRadialGradient(cx+dx,cy+42,4,cx+dx,cy+42,52);
    g2.addColorStop(0,`rgba(240,128,128,${blushOp})`);g2.addColorStop(1,"rgba(240,128,128,0)");
    x.fillStyle=g2;x.beginPath();x.ellipse(cx+dx,cy+42,52,34,0,0,7);x.fill();
  });
  /* 鼻側與人中淡影、額頭與下巴高光 */
  x.strokeStyle="rgba(150,95,80,.20)";x.lineWidth=7;x.lineCap="round";
  [-17,17].forEach(dx=>{x.beginPath();x.moveTo(cx+dx,cy-6);
    x.quadraticCurveTo(cx+dx*1.15,cy+34,cx+dx*.8,cy+52);x.stroke()});
  const hg=x.createRadialGradient(cx,cy-118,6,cx,cy-118,86);
  hg.addColorStop(0,"rgba(255,255,255,.20)");hg.addColorStop(1,"rgba(255,255,255,0)");
  x.fillStyle=hg;x.beginPath();x.ellipse(cx,cy-118,86,54,0,0,7);x.fill();
  const tex=new THREE.CanvasTexture(c);tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  return tex;
}

/* ---------- 頭髮：髮片 + 髮絲紋理 ---------- */
function hairStrandTexture(){
  const key="hair|"+doll.hairColor;
  if(D3.texCache[key])return D3.texCache[key];
  const c=document.createElement("canvas");c.width=256;c.height=512;
  const x=c.getContext("2d");
  x.clearRect(0,0,256,512);
  const baseG=x.createLinearGradient(0,0,0,512);
  const hc=doll.hairColor,hn=parseInt(hc.slice(1),16);
  const hr=(hn>>16)&255,hg=(hn>>8)&255,hb=hn&255;
  baseG.addColorStop(0,`rgba(${hr},${hg},${hb},.96)`);
  baseG.addColorStop(.7,`rgba(${hr},${hg},${hb},.80)`);
  baseG.addColorStop(1,`rgba(${hr},${hg},${hb},.55)`);
  x.fillStyle=baseG;x.fillRect(0,0,256,512);
  for(let i=0;i<230;i++){
    const sx=Math.random()*256,drift=(Math.random()-.5)*36;
    const tone=[-26,-12,0,14,30][i%5];
    x.strokeStyle=shade(doll.hairColor,tone);
    x.globalAlpha=.28+Math.random()*.4;
    x.lineWidth=1+Math.random()*2.4;
    x.beginPath();x.moveTo(sx,-6);
    x.bezierCurveTo(sx+drift*.3,150,sx+drift*.8,330,sx+drift,518);
    x.stroke();
  }
  x.globalAlpha=1;x.globalCompositeOperation="destination-in";
  const g2=x.createLinearGradient(0,0,0,512);
  g2.addColorStop(0,"rgba(0,0,0,1)");g2.addColorStop(.78,"rgba(0,0,0,1)");
  g2.addColorStop(1,"rgba(0,0,0,.12)");
  x.fillStyle=g2;x.fillRect(0,0,256,512);
  const side=x.createLinearGradient(0,0,256,0);
  side.addColorStop(0,"rgba(0,0,0,.25)");side.addColorStop(.18,"rgba(0,0,0,1)");
  side.addColorStop(.82,"rgba(0,0,0,1)");side.addColorStop(1,"rgba(0,0,0,.25)");
  x.fillStyle=side;x.fillRect(0,0,256,512);
  const tex=new THREE.CanvasTexture(c);tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  D3.texCache[key]=tex;return tex;
}
function hairCapTexture(){
  const key="haircap|"+doll.hairColor;
  if(D3.texCache[key])return D3.texCache[key];
  const c=document.createElement("canvas");c.width=512;c.height=512;
  const x=c.getContext("2d");
  x.fillStyle=shade(doll.hairColor,-4);x.fillRect(0,0,512,512);
  for(let i=0;i<340;i++){
    const sx=Math.random()*512;
    x.strokeStyle=shade(doll.hairColor,[-30,-14,6,24][i%4]);
    x.globalAlpha=.35+Math.random()*.45;x.lineWidth=1+Math.random()*2;
    x.beginPath();x.moveTo(sx,-8);
    x.quadraticCurveTo(sx+(Math.random()-.5)*60,256,sx+(Math.random()-.5)*90,520);
    x.stroke();
  }
  const tex=new THREE.CanvasTexture(c);tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  tex.wrapS=THREE.RepeatWrapping;tex.repeat.set(2,1);
  D3.texCache[key]=tex;return tex;
}
function hairMat(){
  return new THREE.MeshStandardMaterial({map:hairStrandTexture(),transparent:true,
    alphaTest:.24,side:THREE.DoubleSide,roughness:.42,metalness:0,envMapIntensity:.55});
}
function hairCard(w,h,curve){
  const geo=new THREE.PlaneGeometry(w,h,10,14);
  const pos=geo.attributes.position;
  for(let i=0;i<pos.count;i++){
    const px=pos.getX(i),py=pos.getY(i);
    const v=(py/h)+.5;                                   // 1=頂 0=尾
    pos.setX(i,px*(0.52+0.48*v));
    pos.setZ(i,-(curve||.10)*Math.pow(Math.abs(px)/(w/2),2)+Math.sin(v*Math.PI)*.02);
    pos.setX(i,pos.getX(i)+Math.sin((1-v)*5.2)*.020*(1-v));
  }
  geo.computeVertexNormals();
  const m=new THREE.Mesh(geo,hairMat());
  m.castShadow=true;return m;
}
/* 在頭周圍佈髮片：angle 0=正面，±π=背面 */
function hairRing(g,opts){
  const n=opts.n||14;
  for(let i=0;i<n;i++){
    const t=n===1?.5:i/(n-1);
    const a=opts.from+(opts.to-opts.from)*t;
    const h=opts.h*(0.92+((i*37)%10)/10*.16);
    const card=hairCard(opts.w,h,opts.curve);
    const rx=.212,rz=.218;
    card.position.set(Math.sin(a)*rx,opts.topY-h/2,Math.cos(a)*rz);
    card.rotation.y=a;
    card.rotation.x=opts.tilt||.06;
    g.add(card);
  }
}
function buildHair(faceW){
  const g=new THREE.Group();
  const style=doll.hairStyle;
  if(style==="光頭")return g;
  const capMat=new THREE.MeshStandardMaterial({map:hairCapTexture(),roughness:.46,
    metalness:0,envMapIntensity:.5});
  const cap=new THREE.Mesh(new THREE.SphereGeometry(.214,56,40,0,Math.PI*2,0,1.55),capMat);
  cap.scale.set(faceW*1.02,1.25,1.04);
  cap.position.set(0,2.99,-.012);cap.rotation.x=-.48;
  cap.castShadow=true;g.add(cap);
  /* 側分瀏海髮片 */
  const fringe=hairCard(.22,.13,.15);
  fringe.position.set(.055,3.19,.148);fringe.rotation.set(-.92,.10,-.36);
  g.add(fringe);
  if(style==="短髮"){
    hairRing(g,{from:1.02,to:Math.PI*2-1.02,n:16,w:.155,h:.56,topY:3.14,curve:.09});
    hairRing(g,{from:1.25,to:Math.PI*2-1.25,n:13,w:.15,h:.48,topY:3.17,curve:.11});
  }else if(style==="長髮"){
    hairRing(g,{from:1.22,to:Math.PI*2-1.22,n:20,w:.145,h:1.16,topY:3.16,curve:.10});
    hairRing(g,{from:1.35,to:Math.PI*2-1.35,n:14,w:.16,h:1.02,topY:3.18,curve:.12});
    [-1,1].forEach(s=>{ /* 胸前側髮 */
      const card=hairCard(.115,.86,.07);
      card.position.set(s*.215,2.68,.095);card.rotation.set(.05,s*.55,s*.05);
      g.add(card);
    });
  }else if(style==="丸子頭"){
    const bun=ellipsoid(.105,.095,.105,capMat,0,3.30,-.045,36);
    g.add(bun);
    hairRing(g,{from:2.4,to:Math.PI*2-2.4,n:5,w:.13,h:.30,topY:3.12,curve:.08});
  }else if(style==="捲髮"){
    const curlMat=new THREE.MeshStandardMaterial({map:hairCapTexture(),roughness:.5,
      metalness:0,envMapIntensity:.45});
    for(let i=0;i<30;i++){
      const a=.55+(i/29)*(Math.PI*2-1.1);
      const row=i%3;
      const r=.062+((i*29)%10)/10*.028;
      const curl=new THREE.Mesh(new THREE.TorusGeometry(r,r*.52,12,22),curlMat);
      curl.position.set(Math.sin(a)*(.20+row*.018),3.10-row*.17-((i*17)%7)*.012,
        Math.cos(a)*(.205+row*.015));
      curl.rotation.set(i*1.7,i*2.3,i*.9);
      curl.castShadow=true;g.add(curl);
    }
    hairRing(g,{from:1.05,to:Math.PI*2-1.05,n:13,w:.15,h:.52,topY:3.13,curve:.10});
  }else if(style==="馬尾"){
    const tailMat=new THREE.MeshStandardMaterial({map:hairCapTexture(),roughness:.46,
      metalness:0,envMapIntensity:.5});
    const pts=[V(.02,3.24,-.16),V(.09,3.02,-.30),V(.15,2.66,-.36),V(.17,2.30,-.33),V(.15,2.02,-.27)];
    for(let i=0;i<pts.length-1;i++)
      g.add(limb(pts[i],pts[i+1],.085-i*.014,.070-i*.014,tailMat,.12));
    const tie=new THREE.Mesh(new THREE.TorusGeometry(.072,.022,12,28),solidMat("#e75480",.5));
    tie.position.set(.03,3.22,-.17);tie.rotation.x=1.1;g.add(tie);
    hairRing(g,{from:2.5,to:Math.PI*2-2.5,n:5,w:.13,h:.32,topY:3.12,curve:.08});
  }else if(style==="雙馬尾"){
    const tailMat=new THREE.MeshStandardMaterial({map:hairCapTexture(),roughness:.46,metalness:0,envMapIntensity:.5});
    [-1,1].forEach(sd=>{
      const pts=[V(sd*.17,3.14,-.02),V(sd*.34,2.92,.01),V(sd*.40,2.52,.03),V(sd*.38,2.14,.02),V(sd*.33,1.86,0)];
      for(let i=0;i<pts.length-1;i++)g.add(limb(pts[i],pts[i+1],.088-i*.013,.074-i*.013,tailMat,.14));
      const tie=new THREE.Mesh(new THREE.TorusGeometry(.068,.024,12,28),solidMat("#e75480",.5));
      tie.position.set(sd*.185,3.13,-.01);tie.rotation.y=Math.PI/2.4;g.add(tie);
    });
    hairRing(g,{from:2.55,to:Math.PI*2-2.55,n:5,w:.13,h:.34,topY:3.12,curve:.08});
  }else if(style==="辮子"){
    const braidMat=new THREE.MeshStandardMaterial({map:hairCapTexture(),roughness:.48,metalness:0,envMapIntensity:.5});
    [-1,1].forEach(sd=>{
      for(let i=0;i<7;i++){
        const t=i/6,seg=ellipsoid(.062-t*.018,.052,.058-t*.014,braidMat,
          sd*(.225+Math.sin(t*9)*.018),2.98-t*.82,.085-t*.02,24);
        seg.rotation.z=sd*(i%2?.5:-.5);g.add(seg);
      }
      const tie=new THREE.Mesh(new THREE.TorusGeometry(.04,.016,10,24),solidMat("#e75480",.5));
      tie.position.set(sd*.225,2.13,.065);tie.rotation.x=Math.PI/2;g.add(tie);
    });
    hairRing(g,{from:2.45,to:Math.PI*2-2.45,n:6,w:.14,h:.40,topY:3.12,curve:.08});
  }else if(style==="鮑伯頭"){
    hairRing(g,{from:.88,to:Math.PI*2-.88,n:18,w:.17,h:.66,topY:3.15,curve:.07});
    hairRing(g,{from:1.1,to:Math.PI*2-1.1,n:14,w:.165,h:.60,topY:3.17,curve:.09});
  }else if(style==="刺蝟頭"){
    const spikeMat=new THREE.MeshStandardMaterial({map:hairCapTexture(),roughness:.5,metalness:0,envMapIntensity:.5});
    for(let i=0;i<26;i++){
      const a=(i/26)*Math.PI*2,row=i%3;
      const spike=new THREE.Mesh(new THREE.ConeGeometry(.052,.24,10),spikeMat);
      const rr=.13+row*.045;
      spike.position.set(Math.sin(a)*rr,3.16-row*.07,Math.cos(a)*rr-.01);
      spike.rotation.set(Math.cos(a)*.75,0,-Math.sin(a)*.75);
      spike.castShadow=true;g.add(spike);
    }
  }else if(style==="長直髮"||style==="長髮"){
    hairRing(g,{from:1.22,to:Math.PI*2-1.22,n:20,w:.145,h:1.16,topY:3.16,curve:.10});
    hairRing(g,{from:1.35,to:Math.PI*2-1.35,n:14,w:.16,h:1.02,topY:3.18,curve:.12});
    [-1,1].forEach(sd=>{
      const card=hairCard(.115,.86,.07);
      card.position.set(sd*.215,2.68,.095);card.rotation.set(.05,sd*.55,sd*.05);
      g.add(card);
    });
  }
  return g;
}
/* ---------- RO 風頭飾 ---------- */
function buildHeadgear(){
  const g=new THREE.Group(),kind=doll.headgear||"無";
  if(kind==="無")return g;
  const pink=solidMat("#e75480",.45),cream=solidMat("#fff4e8",.55),gold=new THREE.MeshStandardMaterial({color:lin("#e8b64c"),roughness:.28,metalness:.75,envMapIntensity:.9});
  if(kind==="蝴蝶結"){
    [-1,1].forEach(sd=>{
      const loop=ellipsoid(.085,.052,.028,pink,sd*.085,3.30,.10,28);
      loop.rotation.z=sd*.42;loop.rotation.y=sd*.25;g.add(loop);
    });
    g.add(ellipsoid(.032,.032,.032,solidMat("#c93a6b",.45),0,3.30,.115,24));
  }else if(kind==="貓耳"||kind==="兔耳"){
    const tall=kind==="兔耳";
    [-1,1].forEach(sd=>{
      const ear=new THREE.Mesh(new THREE.ConeGeometry(tall?.045:.062,tall?.30:.15,20),solidMat(tall?"#f7e8ee":"#4a3a34",.6));
      ear.position.set(sd*.125,3.30+(tall?.10:0),0);ear.rotation.z=-sd*(tall?.14:.28);
      ear.scale.z=.55;ear.castShadow=true;g.add(ear);
      const inner=new THREE.Mesh(new THREE.ConeGeometry(tall?.026:.036,tall?.22:.09,16),solidMat("#f2a7c3",.6));
      inner.position.set(sd*.125,3.29+(tall?.10:0),.028);inner.rotation.z=-sd*(tall?.14:.28);
      inner.scale.z=.4;g.add(inner);
    });
    const band=new THREE.Mesh(new THREE.TorusGeometry(.20,.016,10,40,Math.PI),solidMat("#4a3a34",.55));
    band.position.set(0,3.12,0);band.rotation.z=0;g.add(band);
  }else if(kind==="花朵髮夾"){
    const c=V(.155,3.22,.13);
    for(let i=0;i<6;i++){
      const a=i/6*Math.PI*2;
      g.add(ellipsoid(.030,.020,.012,solidMat("#f6b8d0",.55),c.x+Math.cos(a)*.034,c.y+Math.sin(a)*.034,c.z,20));
    }
    g.add(ellipsoid(.020,.020,.016,gold,c.x,c.y,c.z+.008,20));
  }else if(kind==="皇冠"){
    const band=new THREE.Mesh(new THREE.CylinderGeometry(.125,.135,.07,28,1,true),gold);
    band.position.set(0,3.30,0);band.rotation.x=.10;g.add(band);
    for(let i=0;i<6;i++){
      const a=i/6*Math.PI*2;
      const spike=new THREE.Mesh(new THREE.ConeGeometry(.026,.085,8),gold);
      spike.position.set(Math.sin(a)*.125,3.375,Math.cos(a)*.125);g.add(spike);
      g.add(ellipsoid(.014,.014,.014,solidMat(i%2?"#d64545":"#5b7fd6",.3),Math.sin(a)*.132,3.30,Math.cos(a)*.132,14));
    }
  }else if(kind==="帽子"){
    const brim=new THREE.Mesh(new THREE.CylinderGeometry(.30,.32,.022,44),cream);
    brim.position.set(0,3.22,0);brim.rotation.x=.07;brim.castShadow=true;g.add(brim);
    const top=ellipsoid(.185,.125,.185,cream,0,3.27,0,36);g.add(top);
    const ribbon=new THREE.Mesh(new THREE.CylinderGeometry(.192,.198,.045,44,1,true),pink);
    ribbon.position.set(0,3.235,0);g.add(ribbon);
  }
  return g;
}

/* ---------- 立體五官 ---------- */
function buildFace(faceW){
  const g=new THREE.Group();
  const skin=skinMat();
  const eyeY=2.985,eyeX=.073*faceW;
  const es=((doll.eyeSize||100)/100)*1.42; /* RO 大眼 */
  [-1,1].forEach((s,idx)=>{
    const ex=s*eyeX;
    const closed=doll.eyes==="笑眼"||(doll.eyes==="眨眼"&&idx===1);
    /* 眼窩淡影 */
    const socket=ellipsoid(.042*es,.030*es,.012,
      new THREE.MeshStandardMaterial({color:lin(shade(doll.skin,-16)),roughness:.7,transparent:true,opacity:.30}),
      ex,eyeY,.168,28);
    g.add(socket);
    if(closed){
      const lash=curveTube([V(ex-.034*es,eyeY+.004,.186),V(ex,eyeY-.016*es,.196),
        V(ex+.034*es,eyeY+.004,.186)],.0042,solidMat("#2e211b",.5),20);
      g.add(lash);
    }else{
      /* 眼球：眼白 + 虹膜 + 瞳孔 + 高光 */
      const almond=doll.eyes==="杏眼"?.78:1;
      const ball=ellipsoid(.0285*es,.022*es*almond,.023,
        new THREE.MeshPhysicalMaterial({color:lin("#fdfaf6"),roughness:.16,clearcoat:.7,
          clearcoatRoughness:.18,envMapIntensity:.7}),ex,eyeY,.166,36);
      g.add(ball);
      const irisC=/^#[0-9a-fA-F]{6}$/.test(doll.eyeColor||"")?doll.eyeColor:(doll.eyes==="星星眼"?"#8a5a28":"#4c3421");
      const iris=new THREE.Mesh(new THREE.CircleGeometry(.0165*es,28),
        new THREE.MeshStandardMaterial({color:lin(irisC),roughness:.25,envMapIntensity:.5}));
      iris.position.set(ex,eyeY,.1885);g.add(iris);
      const irisRing=new THREE.Mesh(new THREE.TorusGeometry(.0165*es,.0022,8,28),
        solidMat(shade(irisC,-32),.4));
      irisRing.position.set(ex,eyeY,.1885);g.add(irisRing);
      const pupil=new THREE.Mesh(new THREE.CircleGeometry(.0076*es,20),
        new THREE.MeshBasicMaterial({color:0x120c09}));
      pupil.position.set(ex,eyeY,.1895);g.add(pupil);
      const hl=new THREE.Mesh(new THREE.SphereGeometry(.0036,12,10),
        new THREE.MeshBasicMaterial({color:0xffffff}));
      hl.position.set(ex+.006,eyeY+.007,.192);g.add(hl);
      {const hl2=hl.clone();hl2.scale.setScalar(.65);
        hl2.position.set(ex-.007,eyeY-.006,.192);g.add(hl2);
       const hl3=hl.clone();hl3.scale.setScalar(.4);
        hl3.position.set(ex+.010,eyeY-.009,.192);g.add(hl3);}
      /* 上眼瞼 + 睫毛線 + 眼尾 */
      const lid=ellipsoid(.032*es,.019*es,.021,skin,ex,eyeY+.011*es,.168,28);
      g.add(lid);
      const lash=curveTube([
        V(ex-s*.033*es,eyeY+.002,.182),V(ex-s*.016*es,eyeY+.021*es,.190),
        V(ex,eyeY+.026*es,.192),V(ex+s*.020*es,eyeY+.020*es,.188),
        V(ex+s*.037*es,eyeY+.010*es,.176)],.0036,solidMat("#2a1e18",.45),28);
      g.add(lash);
      const lower=curveTube([
        V(ex-s*.026*es,eyeY-.018*es,.180),V(ex,eyeY-.026*es,.186),
        V(ex+s*.026*es,eyeY-.016*es,.178)],.0018,
        solidMat(shade(doll.skin,-34),.6),20);
      g.add(lower);
    }
    /* 眉毛：弧形管 + 眉峰 */
    const browMat=solidMat(shade(doll.hairColor,-4),.55);
    const lift=doll.brows==="彎眉"?.020:.011;
    const brow=curveTube([
      V(ex-s*.042,eyeY+.038,.178),V(ex-s*.014,eyeY+.047+lift,.188),
      V(ex+s*.016,eyeY+.049+lift,.186),V(ex+s*.044,eyeY+.036,.172)],
      doll.brows==="粗眉"?.008:.006,browMat,28);
    brow.scale.z=.62;g.add(brow);
  });
  /* 鼻子：鼻樑 + 鼻尖 + 鼻翼 + 鼻孔 */
  const nw=doll.nose==="小巧"?.72:doll.nose==="圓潤"?1.28:1;
  const bridge=curveTube([V(0,3.008,.170),V(0,2.955,.184),V(0,2.905,.192)],.009*nw,skin,16);
  bridge.scale.x=.8;g.add(bridge);
  g.add(ellipsoid(.0155*nw,.014,.015,skin,0,2.890,.191,28));
  [-1,1].forEach(s=>{
    g.add(ellipsoid(.0115*nw,.009,.010,skin,s*.019*nw,2.880,.181,24));
    const nostril=ellipsoid(.0055*nw,.0035,.003,
      solidMat(shade(doll.skin,-38),.8),s*.011*nw,2.868,.193,16);
    g.add(nostril);
  });
  /* 嘴唇：上唇雙峰 + 下唇 + 口線 */
  const lipHex=/^#[0-9a-fA-F]{6}$/.test(doll.lipColor||"")?doll.lipColor:"#c96a68";
  const lipMat=new THREE.MeshPhysicalMaterial({color:lin(lipHex),roughness:.34,
    clearcoat:.45,clearcoatRoughness:.35,envMapIntensity:.5});
  const my=2.798;
  if(doll.mouth==="大笑"){
    const mouth=ellipsoid(.040,.030,.016,solidMat("#7c3532",.5),0,my-.004,.168,28);
    g.add(mouth);
    const teeth=ellipsoid(.034,.013,.010,solidMat("#fffdf8",.3),0,my+.012,.180,24);
    g.add(teeth);
    const tongue=ellipsoid(.024,.010,.008,solidMat("#d97b7b",.45),0,my-.020,.178,24);
    g.add(tongue);
    const lipLine=curveTube([V(-.042,my+.008,.178),V(0,my+.020,.188),V(.042,my+.008,.178)],
      .005,lipMat,24);
    g.add(lipLine);
  }else if(doll.mouth==="嘟嘴"){
    g.add(ellipsoid(.023,.019,.020,lipMat,0,my,.180,28));
    g.add(ellipsoid(.008,.006,.006,solidMat(shade(lipHex,-30),.5),0,my,.198,16));
  }else{
    const w=doll.mouth==="平嘴"?.036:.044;
    [-1,1].forEach(s=>{
      const upper=ellipsoid(w*.55,.0095,.013,lipMat,s*w*.48,my+.008,.176,24);
      upper.rotation.z=-s*.16;g.add(upper);
    });
    g.add(ellipsoid(w*.82,.0135,.016,lipMat,0,my-.011,.176,28));
    const line=curveTube([V(-w,my+.001,.182),V(-w*.4,my-.004,.190),V(0,my-.002,.192),
      V(w*.4,my-.004,.190),V(w,my+.001,.182)],.0024,solidMat(shade(lipHex,-36),.5),28);
    g.add(line);
  }
  /* 耳朵 */
  [-1,1].forEach(s=>{
    const ear=ellipsoid(.020,.042,.030,skin,s*.188*faceW,2.945,-.005,28);
    ear.rotation.z=s*.08;g.add(ear);
    g.add(ellipsoid(.010,.024,.014,
      solidMat(shade(doll.skin,-18),.65),s*.200*faceW,2.945,.004,20));
  });
  return g;
}

/* ---------- 人偶本體 ---------- */
function buildBody(){
  const g=new THREE.Group(),b=bf();
  const skin=skinMat();
  /* 軀幹：肩→胸→腰→臀平滑曲線 */
  g.add(shell([[.015,1.34],[.19*b,1.40],[.28*b,1.52],[.308*b,1.64],[.27*b,1.82],
    [.212*b,1.98],[.222*b,2.12],[.272*b,2.26],[.278*b,2.38],[.225*b,2.48],[.115,2.55],[.072,2.58]],
    skin,{sx:1.17,sz:.77,fold:.004}));
  /* 胸部、臀部、肩胛、斜方肌 */
  [-1,1].forEach(s=>{
    g.add(ellipsoid(.098*b,.092,.062,skin,s*.112*b,2.235,.112,36));
    g.add(ellipsoid(.155*b,.175,.145,skin,s*.135*b,1.585,-.05,36));
    const delt=ellipsoid(.088,.100,.082,skin,s*.318*b,2.415,0,32);
    g.add(delt);
    g.add(ellipsoid(.09*b,.13,.05,skin,s*.13*b,2.34,-.135,28));
  });
  const trap=ellipsoid(.21*b,.062,.10,skin,0,2.52,-.02,32);g.add(trap);
  /* 打底背心+短褲 */
  const baseMat=solidMat("#ece3d6",.88),baseMat2=solidMat("#ded2c0",.88);
  g.add(shell([[.222*b,1.90],[.248*b,2.09],[.288*b,2.24],[.280*b,2.38],[.19*b,2.47]],
    baseMat,{sx:1.14,sz:.76,fold:.008}));
  g.add(shell([[.278*b,1.40],[.318*b,1.58],[.288*b,1.78],[.23*b,1.95]],
    baseMat2,{sx:1.07,sz:.75,fold:.008}));
  /* 脖子（帶喉部與鎖骨過渡） */
  g.add(limb(V(0,2.50,0),V(0,2.76,.005),.082,.068,skin,.05));
  [-1,1].forEach(s=>{
    const clav=curveTube([V(s*.02,2.52,.105),V(s*.13*b,2.50,.115),V(s*.24*b,2.47,.07)],
      .011,skin,16);
    g.add(clav);
  });
  /* 頭：下巴收窄、顴骨微隆的變形球體 */
  const faceW=doll.faceShape==="圓臉"?1.07:doll.faceShape==="瓜子臉"?.91:
    doll.faceShape==="方臉"?1.0:.98;
  const headGeo=new THREE.SphereGeometry(1,64,48);
  const hp=headGeo.attributes.position;
  for(let i=0;i<hp.count;i++){
    let px=hp.getX(i),py=hp.getY(i),pz=hp.getZ(i);
    const jaw=py<-0.15?1-(-py-0.15)*0.34:1;              // 下顎收窄
    const cheek=1+Math.exp(-Math.pow((py+0.08)*4.2,2))*.035;
    const brow=py>0.35?1-(py-0.35)*.10:1;
    px*=jaw*cheek*brow;
    pz*=py<-0.3?1-(-py-0.3)*.22:1;
    if(pz>0&&py<-0.55)pz*=1.06;                            // 下巴微前
    hp.setXYZ(i,px,py,pz);
  }
  headGeo.computeVertexNormals();
  const head=new THREE.Mesh(headGeo,new THREE.MeshPhysicalMaterial({
    map:faceTexture(),roughness:.44,clearcoat:.16,clearcoatRoughness:.6,
    bumpMap:skinBump(),bumpScale:.0018,envMapIntensity:.4}));
  head.scale.set(.272*faceW,.335,.272); /* RO Q版大頭 */
  head.position.y=2.94;head.castShadow=true;g.add(head);
  const chibi=(grp)=>{grp.scale.setScalar(1.36);grp.position.y=2.94*(1-1.36)-.02;return grp};
  g.add(chibi(buildFace(faceW)));
  g.add(chibi(buildHair(faceW)));
  g.add(chibi(buildHeadgear()));
  /* 手臂 A-pose 微彎 + 手掌手指 */
  const armR=.074*Math.min(1.32,b);
  [-1,1].forEach(s=>{
    const sh=V(s*.345*b,2.42,0),el=V(s*.465*b,2.03,.02),wr=V(s*.525*b,1.66,.055);
    g.add(limb(sh,el,armR,armR*.78,skin,.16));
    g.add(ellipsoid(armR*.8,armR*.85,armR*.78,skin,el.x,el.y,el.z,28));
    g.add(limb(el,wr,armR*.80,armR*.52,skin,.20));
    /* 手掌 */
    const palm=ellipsoid(.040,.082,.022,skin,wr.x+s*.008,1.565,.062,28);
    palm.rotation.z=s*.10;g.add(palm);
    const fingerLen=[.082,.096,.090,.068];
    for(let f=0;f<4;f++){
      const fx=wr.x+s*.008+(f-1.5)*.020;
      const base=V(fx,1.50,.064);
      const mid=V(fx+(f-1.5)*.004,1.50-fingerLen[f]*.55,.068);
      const tip=V(fx+(f-1.5)*.006,1.50-fingerLen[f],.058);
      g.add(limb(base,mid,.0105,.009,skin,0));
      g.add(limb(mid,tip,.009,.007,skin,0));
    }
    g.add(limb(V(wr.x-s*.030,1.60,.070),V(wr.x-s*.052,1.52,.082),.012,.009,skin,0));
  });
  /* 腿：大腿→膝→小腿肚→腳踝，腳掌與腳趾 */
  const thighR=.132*b,calfR=.084*Math.min(1.28,b);
  [-1,1].forEach(s=>{
    const hip=V(s*.152*b,1.54,0),knee=V(s*.146*b,.94,.012),ankle=V(s*.138*b,.19,0);
    g.add(limb(hip,knee,thighR,calfR*1.02,skin,.14));
    g.add(ellipsoid(calfR*.92,calfR*1.05,calfR*.9,skin,knee.x,knee.y,knee.z+.012,28));
    g.add(limb(knee,ankle,calfR*1.06,.044,skin,.22));
    g.add(ellipsoid(calfR*.85,.15,calfR*.72,skin,s*.146*b,.74,-.018,28));
    /* 腳：腳跟、足背、腳趾 */
    g.add(ellipsoid(.052,.052,.070,skin,ankle.x,.062,-.028,28));
    const arch=ellipsoid(.050,.038,.115,skin,ankle.x,.048,.055,28);
    arch.rotation.x=.10;g.add(arch);
    const toeR=[.021,.017,.015,.013,.011];
    for(let t=0;t<5;t++){
      const tx=ankle.x+(t-1.6)*.024*(s>0?1:-1)*1;
      g.add(ellipsoid(toeR[t],toeR[t]*.82,toeR[t]*1.5,skin,
        ankle.x+(t-2)*.023,.030,.158-Math.abs(t-1)*.008,18));
    }
  });
  return g;
}

/* ---------- 服裝（3D 剪裁殼層） ---------- */
function sleeves(mat,long,pad,item){
  if(item)mat=solidGarmentMat(item);
  const g=new THREE.Group(),b=bf(),r=(.092*Math.min(1.32,b))+(pad||0);
  [-1,1].forEach(s=>{
    const sh=V(s*.332*b,2.45,0),el=V(s*.465*b,2.03,.02),wr=V(s*.525*b,1.66,.055);
    if(long){
      g.add(clothTube(sh,el,r,r*.86,mat,.018));
      const cuffP=el.clone().lerp(wr,.86);
      g.add(clothTube(el,cuffP,r*.86,r*.70,mat,.02));
      g.add(cuffRing(cuffP,r*.72,mat,wr.clone().sub(el)));
    }else{
      const mid=sh.clone().lerp(el,.58);
      g.add(clothTube(sh,mid,r*1.10,r*1.0,mat,.03));
      g.add(cuffRing(mid,r*1.0,mat,el.clone().sub(sh)));
    }
  });
  return g;
}
const isSkirt=i=>/裙/.test(i.name||"");
const isLongSleeve=i=>/長袖|襯衫|毛衣|針織|帽T|衛衣/.test(i.name||"");
function hemRing(y,r,mat,sx,sz,wave){
  const geo=new THREE.TorusGeometry(r,.014,10,72);
  const pos=geo.attributes.position;
  for(let i=0;i<pos.count;i++){
    const px=pos.getX(i),py=pos.getY(i);
    const ang=Math.atan2(py,px);
    pos.setZ(i,pos.getZ(i)+Math.sin(ang*13)*(wave||.008));
  }
  geo.computeVertexNormals();
  const m=new THREE.Mesh(geo,mat);
  m.rotation.x=Math.PI/2;m.position.y=y;m.scale.set(sx||1.16,sz||.79,1);
  m.castShadow=true;return m;
}
function buildGarment(item){
  const g=new THREE.Group(),b=bf(),mat=garmentMat(item),cat=item.category;
  const name=item.name||"";
  if(cat==="上衣"||cat==="運動裝備"){
    g.add(shell([[.24*b,1.85],[.25*b,2.02],[.278*b,2.16],[.302*b,2.27],[.298*b,2.40],[.245*b,2.50],[.135*b,2.56]],
      mat,{sx:1.15,sz:.80,fold:.016}));
    g.add(hemRing(1.86,.244*b,mat,1.15,.80,.006));
    g.add(sleeves(mat,isLongSleeve(item),0,item));
  }else if(cat==="外套"){
    g.add(shell([[.288*b,1.60],[.298*b,1.90],[.322*b,2.14],[.336*b,2.33],[.30*b,2.46],[.205*b,2.52]],
      mat,{sx:1.18,sz:.82,phiStart:.40,phiLength:Math.PI*2-.80,fold:.02}));
    g.add(sleeves(mat,true,.016,item));
    [-1,1].forEach(s=>{
      g.add(curveTube([V(s*.105*b,2.48,.222),V(s*.135*b,2.05,.248),V(s*.155*b,1.64,.238)],
        .020,mat,24));
      const lapel=ellipsoid(.055,.16,.018,mat,s*.135*b,2.36,.225,24);
      lapel.rotation.set(.12,0,s*.28);g.add(lapel);
    });
  }else if(cat==="下著"){
    if(isSkirt(item)){
      g.add(shell([[.242*b,1.97],[.30*b,1.76],[.40*b,1.40],[.485*b,1.04],[.52*b,.94]],
        mat,{sx:1.11,sz:.87,fold:.045}));
      g.add(hemRing(.95,.515*b,mat,1.11,.87,.014));
      g.add(shell([[.248*b,1.90],[.244*b,2.00]],solidMat(shade(itemColor(item),-16),.82),
        {sx:1.17,sz:.80,fold:.006}));
    }else{
      g.add(shell([[.285*b,1.40],[.328*b,1.58],[.30*b,1.80],[.245*b,1.98]],
        mat,{sx:1.14,sz:.82,fold:.014}));
      g.add(ellipsoid(.18*b,.15,.155,mat,0,1.47,-.01,36));
      g.add(shell([[.255*b,1.955],[.250*b,2.01]],solidMat(shade(itemColor(item),-12),.82),
        {sx:1.17,sz:.80,fold:.005}));
      [-1,1].forEach(s=>{
        g.add(clothTube(V(s*.152*b,1.54,0),V(s*.146*b,.94,.012),.146*b,.108*b,solidGarmentMat(item),.02));
        const cuffP=V(s*.140*b,.24,.004);
        g.add(clothTube(V(s*.146*b,.94,.012),cuffP,.106*b,.086*b,solidGarmentMat(item),.022));
        g.add(cuffRing(cuffP,.088*b,mat,V(0,-1,0)));
      });
    }
  }else if(cat==="洋裝/連身"){
    g.add(shell([[.248*b,1.94],[.268*b,2.10],[.312*b,2.26],[.304*b,2.39],[.205*b,2.47]],
      solidGarmentMat(item),{sx:1.17,sz:.80,fold:.014}));
    g.add(shell([[.256*b,1.99],[.325*b,1.70],[.445*b,1.28],[.535*b,.90],[.555*b,.82]],
      garmentMat(item,null,"skirt"),{sx:1.11,sz:.88,fold:.05}));
    g.add(shell([[.264*b,1.93],[.262*b,2.02]],solidMat("#e75480",.8),{sx:1.17,sz:.82,fold:.005}));
    [-1,1].forEach(s=>{const bow=ellipsoid(.055,.030,.018,solidMat("#fff0f4",.7),
      s*.052,1.975,.238*b,20);bow.rotation.z=s*.35;g.add(bow)});
    g.add(hemRing(.83,.55*b,mat,1.11,.88,.016));
    if(isLongSleeve(item))g.add(sleeves(mat,true,0,item));
    else [-1,1].forEach(s=>{ /* 肩帶 */
      g.add(curveTube([V(s*.155*b,2.44,.165),V(s*.175*b,2.545,.02),V(s*.155*b,2.44,-.155)],
        .020,solidGarmentMat(item),20));
    });
  }else if(cat==="內衣褲"){
    g.add(shell([[.312*b,1.44],[.338*b,1.58],[.304*b,1.79],[.244*b,1.95]],
      mat,{sx:1.17,sz:.80,fold:.01}));
    g.add(shell([[.268*b,2.07],[.314*b,2.24],[.30*b,2.37]],
      mat,{sx:1.17,sz:.80,fold:.01}));
  }else if(cat==="鞋子"){
    const heel=/高跟|跟鞋/.test(name),boot=/靴/.test(name);
    const soleMat=solidMat(heel?shade(itemColor(item),-20):"#f7f2ee",.55);
    [-1,1].forEach(s=>{
      const x=s*.138*b;
      const sole=ellipsoid(.068,.026,.175,soleMat,x,.028,.062,32);
      g.add(sole);
      const upper=ellipsoid(.064,heel?.048:.068,.152,mat,x,heel?.078:.088,.045,32);
      g.add(upper);
      const toe=ellipsoid(.060,.042,.070,mat,x,.058,.155,28);
      g.add(toe);
      if(!heel&&!boot){ /* 鞋帶 */
        for(let i=0;i<4;i++){
          const lace=curveTube([V(x-.038,.118-i*.008,.085-i*.030),
            V(x,.128-i*.008,.095-i*.030),V(x+.038,.118-i*.008,.085-i*.030)],
            .006,solidMat("#ffffff",.6),12);
          g.add(lace);
        }
        g.add(ellipsoid(.052,.045,.040,mat,x,.115,-.045,24));
      }
      if(heel){
        const h=new THREE.Mesh(new THREE.CylinderGeometry(.016,.022,.125,16),mat);
        h.position.set(x,.062,-.062);h.rotation.x=.10;h.castShadow=true;g.add(h);
        const strap=curveTube([V(x-.055,.135,-.01),V(x,.155,.01),V(x+.055,.135,-.01)],
          .009,mat,16);
        g.add(strap);
      }
      if(boot){
        g.add(clothTube(V(x,.14,0),V(x,.64,0),.098*b,.108*b,solidGarmentMat(item),.012));
        g.add(cuffRing(V(x,.64,0),.108*b,mat,V(0,1,0)));
      }
    });
  }else if(cat==="配件"){
    if(/帽/.test(name)){
      const brim=new THREE.Mesh(new THREE.CylinderGeometry(.335,.355,.018,48),mat);
      brim.position.y=3.115;brim.rotation.x=.06;brim.castShadow=true;g.add(brim);
      g.add(ellipsoid(.205,.135,.21,mat,0,3.175,-.01,36));
      const band=new THREE.Mesh(new THREE.TorusGeometry(.20,.020,12,44),
        solidMat(shade(itemColor(item),-24),.7));
      band.position.y=3.125;band.rotation.x=Math.PI/2;band.scale.set(1,.98,1);g.add(band);
    }else if(/圍巾|領巾/.test(name)){
      const scarf=new THREE.Mesh(new THREE.TorusGeometry(.155,.068,20,44),mat);
      scarf.position.y=2.56;scarf.rotation.x=Math.PI/2.12;scarf.castShadow=true;g.add(scarf);
      g.add(clothTube(V(.095,2.52,.19),V(.135,2.04,.225),.066,.056,mat,.05));
    }else if(/眼鏡|墨鏡/.test(name)){
      const gm=solidMat("#333333",.3);
      [-1,1].forEach(s=>{
        const lens=new THREE.Mesh(new THREE.TorusGeometry(.052,.007,10,32),gm);
        lens.position.set(s*.069,2.985,.196);lens.scale.set(1.25,.92,1);g.add(lens);
        const glass=new THREE.Mesh(new THREE.CircleGeometry(.05,28),
          new THREE.MeshPhysicalMaterial({color:lin("#2a2f38"),roughness:.08,
            transparent:true,opacity:/墨鏡/.test(name)?.82:.22,envMapIntensity:1}));
        glass.position.set(s*.069,2.985,.195);glass.scale.set(1.25,.92,1);g.add(glass);
        g.add(curveTube([V(s*.132,3.00,.185),V(s*.185,2.99,.05),V(s*.19,2.95,-.02)],
          .005,gm,16));
      });
      g.add(curveTube([V(-.02,3.005,.198),V(0,3.012,.20),V(.02,3.005,.198)],.005,gm,12));
    }else{ /* 包包掛右手 */
      const bag=ellipsoid(.150,.160,.075,mat,.605*b,1.24,.10,36);
      g.add(bag);
      const flap=ellipsoid(.142,.072,.082,solidMat(shade(itemColor(item),-10),.8),
        .605*b,1.345,.10,32);
      g.add(flap);
      const clasp=ellipsoid(.026,.017,.012,solidMat("#d9b26a",.3),.605*b,1.305,.178,20);
      g.add(clasp);
      g.add(curveTube([V(.545*b,1.38,.10),V(.575*b,1.56,.085),V(.615*b,1.60,.075),
        V(.66*b,1.56,.085),V(.685*b,1.38,.10)],.015,
        solidMat(shade(itemColor(item),-25),.55),28));
    }
  }else{
    g.add(shell([[.258*b,1.84],[.28*b,2.08],[.318*b,2.26],[.308*b,2.40],[.21*b,2.48]],
      mat,{sx:1.17,sz:.80,fold:.016}));
  }
  const sc=item.scale||1;
  g.scale.set(sc,sc*(item.preset?1:(item.scaleY||1)),sc);
  g.position.x=(item.offsetX||0)*.008;
  g.position.y=-(item.offsetY||0)*.008;
  return g;
}
const LAYER3D={"內衣褲":1,"下著":2,"上衣":3,"洋裝/連身":3,"運動裝備":3,"外套":4,"鞋子":5,"配件":6,"其他":3};
function buildModel(){
  const root=new THREE.Group();
  root.add(buildBody());
  wornIds.map(itemById).filter(Boolean)
    .sort((a,b2)=>(LAYER3D[a.category]||3)-(LAYER3D[b2.category]||3))
    .forEach(i=>root.add(buildGarment(i)));
  root.scale.set(1.06,hScale()*.88,1.06); /* Q版身高 */
  return root;
}
function disposeGroup(g){
  if(!g)return;
  g.traverse(o=>{
    if(o.geometry)o.geometry.dispose();
    if(o.material){(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>{
      if(m.map&&!Object.values(D3.texCache).includes(m.map))m.map.dispose();
      m.dispose();
    })}
  });
}

/* ---------- 場景與互動 ---------- */
function initScene(){
  D3.renderer=new THREE.WebGLRenderer({antialias:true,alpha:true});
  D3.renderer.setPixelRatio(Math.min(2,window.devicePixelRatio||1));
  D3.renderer.shadowMap.enabled=true;
  D3.renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  D3.renderer.outputEncoding=THREE.sRGBEncoding;
  D3.renderer.toneMapping=THREE.ACESFilmicToneMapping;
  D3.renderer.toneMappingExposure=1.0;
  D3.canvas=D3.renderer.domElement;
  D3.canvas.id="doll3dCanvas";
  D3.canvas.setAttribute("aria-label","3D 人偶，可拖曳旋轉");
  D3.scene=new THREE.Scene();
  /* 環境反射：簡易攝影棚漸層房間 */
  try{
    const pmrem=new THREE.PMREMGenerator(D3.renderer);
    const env=new THREE.Scene();
    const room=new THREE.Mesh(new THREE.BoxGeometry(20,14,20),
      new THREE.MeshBasicMaterial({side:THREE.BackSide,color:0xf3e2d8}));
    env.add(room);
    const win=new THREE.Mesh(new THREE.PlaneGeometry(7,9),
      new THREE.MeshBasicMaterial({color:0xffffff}));
    win.position.set(-6,3,7);win.lookAt(0,1,0);env.add(win);
    const warm=new THREE.Mesh(new THREE.PlaneGeometry(9,5),
      new THREE.MeshBasicMaterial({color:0xffd9c4}));
    warm.position.set(7,4,3);warm.lookAt(0,1,0);env.add(warm);
    const pink=new THREE.Mesh(new THREE.PlaneGeometry(12,4),
      new THREE.MeshBasicMaterial({color:0xf6c3d4}));
    pink.position.set(0,-4,6);pink.lookAt(0,1,0);env.add(pink);
    D3.scene.environment=pmrem.fromScene(env,.04).texture;
    pmrem.dispose();
  }catch(e){/* 無環境貼圖也能運作 */}
  D3.camera=new THREE.PerspectiveCamera(30,200/480,.1,60);
  D3.camera.position.set(0,1.74,D3.camZ);
  D3.camera.lookAt(0,1.60,0);
  D3.scene.add(new THREE.HemisphereLight(0xfff3ea,0xcfa0ae,.36));
  const key=new THREE.DirectionalLight(0xfff0e2,.88);
  key.position.set(2.8,5.0,3.8);key.castShadow=true;
  key.shadow.mapSize.set(2048,2048);
  key.shadow.camera.left=-3.2;key.shadow.camera.right=3.2;key.shadow.radius=7;
  key.shadow.camera.top=4.0;key.shadow.camera.bottom=-.4;
  key.shadow.bias=-0.0004;
  D3.scene.add(key);
  const rim=new THREE.DirectionalLight(0xffd2e0,.5);
  rim.position.set(-3.2,3.0,-3.2);D3.scene.add(rim);
  const fill=new THREE.DirectionalLight(0xeaf2ff,.30);
  fill.position.set(-2.6,1.9,3.6);D3.scene.add(fill);
  /* 地面接觸陰影 */
  const shadowPlane=new THREE.Mesh(new THREE.PlaneGeometry(7,7),
    new THREE.ShadowMaterial({opacity:.20}));
  shadowPlane.rotation.x=-Math.PI/2;shadowPlane.position.y=.001;
  shadowPlane.receiveShadow=true;D3.scene.add(shadowPlane);
  const cc=document.createElement("canvas");cc.width=cc.height=256;
  const cx2=cc.getContext("2d");
  const cg=cx2.createRadialGradient(128,128,8,128,128,126);
  cg.addColorStop(0,"rgba(90,45,60,.42)");cg.addColorStop(.55,"rgba(90,45,60,.18)");
  cg.addColorStop(1,"rgba(90,45,60,0)");
  cx2.fillStyle=cg;cx2.fillRect(0,0,256,256);
  const contact=new THREE.Mesh(new THREE.PlaneGeometry(1.55,.62),
    new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(cc),transparent:true,depthWrite:false}));
  contact.rotation.x=-Math.PI/2;contact.position.y=.004;
  D3.scene.add(contact);
  D3.root=new THREE.Group();D3.root.rotation.y=D3.rotY;
  D3.scene.add(D3.root);
  bindControls();
  document.addEventListener("visibilitychange",requestRender);
}
function bindControls(){
  const el=D3.canvas;
  el.style.touchAction="none";
  let lastX=0,lastT=0,pinchD=0,pointers=new Map();
  el.addEventListener("pointerdown",e=>{
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.size===1){D3.dragging=true;lastX=e.clientX;lastT=performance.now();D3.vel=0}
    if(pointers.size===2){
      const p=[...pointers.values()];
      pinchD=Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y);
    }
    try{el.setPointerCapture(e.pointerId)}catch(err){}
  });
  el.addEventListener("pointermove",e=>{
    if(!pointers.has(e.pointerId))return;
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY});
    if(pointers.size===2){
      const p=[...pointers.values()];
      const d=Math.hypot(p[0].x-p[1].x,p[0].y-p[1].y);
      if(pinchD>0)D3.camZ=Math.max(3.4,Math.min(9.2,D3.camZ*pinchD/d));
      pinchD=d;requestRender();return;
    }
    if(!D3.dragging)return;
    const now=performance.now(),dx=e.clientX-lastX;
    D3.rotY+=dx*.012;
    D3.vel=dx*.012/Math.max(1,now-lastT)*16;
    lastX=e.clientX;lastT=now;
    requestRender();
  });
  const up=e=>{pointers.delete(e.pointerId);if(pointers.size<2)pinchD=0;
    if(pointers.size===0){D3.dragging=false;requestRender()}};
  el.addEventListener("pointerup",up);
  el.addEventListener("pointercancel",up);
  el.addEventListener("wheel",e=>{
    e.preventDefault();
    D3.camZ=Math.max(3.4,Math.min(9.2,D3.camZ+e.deltaY*.004));
    requestRender();
  },{passive:false});
  el.addEventListener("dblclick",()=>{D3.rotY=-0.12;D3.vel=0;D3.camZ=7.3;requestRender()});
}
function requestRender(){
  if(!D3.ok||D3.raf)return;
  D3.raf=requestAnimationFrame(tick);
}
function tick(){
  D3.raf=0;
  if(!D3.ok||!D3.canvas.isConnected)return;
  if(document.body.dataset.view!=="doll"||document.hidden)return;
  if(!D3.dragging){
    if(D3.auto)D3.rotY+=.014;
    else if(Math.abs(D3.vel)>.0004){D3.rotY+=D3.vel;D3.vel*=.94}
  }
  D3.root.rotation.y=D3.rotY;
  D3.camera.position.z=D3.camZ;
  /* 縮放看臉時視線自動上移 */
  const lookY=D3.camZ<5?2.35:1.60;
  D3.camera.position.y=1.74+(D3.camZ<5?.75:0);
  D3.camera.lookAt(0,lookY,0);
  D3.renderer.render(D3.scene,D3.camera);
  if(D3.auto||Math.abs(D3.vel)>.0004||D3.dragging)requestRender();
}
function signature(){
  return JSON.stringify([doll,wornIds,
    wornIds.map(id=>{const i=itemById(id);return i?[i.category,i.color,i.hue,i.scale,i.scaleY,i.offsetX,i.offsetY,i.name,i.image?i.image.length:0]:null})]);
}
function updateModel(force){
  const sig=signature();
  if(!force&&sig===D3.sig)return;
  D3.sig=sig;
  const old=D3.model;
  D3.model=buildModel();
  D3.root.add(D3.model);
  if(old){D3.root.remove(old);disposeGroup(old)}
  requestRender();
}
function resize(){
  const wrap=document.getElementById("doll3dWrap");
  if(!wrap||!D3.renderer)return;
  const w=wrap.clientWidth,h=wrap.clientHeight;
  if(!w||!h)return;
  D3.renderer.setSize(w,h,false);
  D3.camera.aspect=w/h;D3.camera.updateProjectionMatrix();
  requestRender();
}
window.mountDoll3D=function(){
  const wrap=document.getElementById("doll3dWrap");
  if(!wrap)return;
  if(!webglOK()){
    D3.ok=false;
    wrap.innerHTML=`<div class="dollStage">${stageInner()}</div>`;
    return;
  }
  try{
    if(!D3.renderer)initScene();
    D3.ok=true;
    if(D3.canvas.parentElement!==wrap)wrap.appendChild(D3.canvas);
    updateModel(false);
    resize();
    requestAnimationFrame(resize);
  }catch(e){
    D3.ok=false;
    wrap.innerHTML=`<div class="dollStage">${stageInner()}</div>`;
  }
};
window.updateDoll3D=function(){if(D3.ok){updateModel(false);resize()}};
window.toggleDoll3DAuto=function(){
  D3.auto=!D3.auto;requestRender();
  return D3.auto;
};
D3.requestRender=requestRender;
window.__doll3dGeom={bf,buildGarment,buildBody,buildModel};
})();
