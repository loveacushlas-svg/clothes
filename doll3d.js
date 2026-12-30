/* 電子衣櫃 3D 試衣間（Three.js r128，MIT，本機 vendored three.min.js，離線可用）
   原創獵人風角色：約 7.5 頭身成人比例、運動型身材、臉部紋理繪製五官
   （眼/眉/唇/彩繪/疤痕）＋立體鼻樑、實心髮束、皮革毛邊打底裝。
   服裝為包覆身體的 3D 剪裁殼層＋粗獷布紋，可拖曳 360° 旋轉展示。
   WebGL 不可用時自動退回原本的 2D 人偶。所有造型皆為原創，無第三方 IP 素材。 */
"use strict";
(function(){
const D3={ok:false,renderer:null,scene:null,camera:null,root:null,model:null,canvas:null,
  rotY:-0.10,vel:0,auto:false,camZ:7.4,sig:"",raf:0,texCache:{},dragging:false};
window.__doll3d=D3;

function webglOK(){
  try{
    if(!window.THREE)return false;
    const c=document.createElement("canvas");
    return !!(window.WebGLRenderingContext&&(c.getContext("webgl")||c.getContext("experimental-webgl")));
  }catch(e){return false}
}
/* 舊版 RO 設定對應到獵人風新選項（匯入舊備份也安全） */
const HAIR_MAP={"長直髮":"長髮","馬尾":"高馬尾","雙馬尾":"雙辮","捲髮":"長髮","鮑伯頭":"鮑伯"};
const GEAR_MAP={"蝴蝶結":"花環","貓耳":"角飾","兔耳":"角飾","花朵髮夾":"花環","皇冠":"角飾","帽子":"皮帽"};
function normalizeDoll(){
  if(HAIR_MAP[doll.hairStyle])doll.hairStyle=HAIR_MAP[doll.hairStyle];
  if(GEAR_MAP[doll.headgear])doll.headgear=GEAR_MAP[doll.headgear];
  if(!doll.facePaint)doll.facePaint="無";
  if(!/^#[0-9a-fA-F]{6}$/.test(doll.facePaintColor||""))doll.facePaintColor="#b03a2e";
  if(!doll.scar)doll.scar="無";
  if(!doll.makeup)doll.makeup="自然";
  doll.eyeSize=Math.max(80,Math.min(125,doll.eyeSize||100));
  doll.blush=Math.max(0,Math.min(80,doll.blush??28));
  return doll;
}
const bf=()=>0.78+((doll.body??48)/100)*0.48;           // 身形寬度係數（45≈1.0）
const hScale=()=>0.92+((doll.height-140)/60)*0.16;      // 身高縮放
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
const hexOK=(h,d)=>/^#[0-9a-fA-F]{6}$/.test(h||"")?h:d;

/* ---------- 紋理 ---------- */
let bumpTex=null,skinBumpTex=null,leatherTex=null;
function weaveBump(){
  if(bumpTex)return bumpTex;
  const c=document.createElement("canvas");c.width=c.height=256;
  const x=c.getContext("2d");x.fillStyle="#808080";x.fillRect(0,0,256,256);
  for(let j=0;j<256;j+=3)for(let i=0;i<256;i+=3){
    const v=116+((i+j)%6===0?22:0)+Math.random()*18;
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
    const v=114+Math.random()*28|0;
    x.fillStyle=`rgba(${v},${v},${v},.5)`;
    x.fillRect(Math.random()*256,Math.random()*256,1.4,1.4);
  }
  skinBumpTex=new THREE.CanvasTexture(c);
  skinBumpTex.wrapS=skinBumpTex.wrapT=THREE.RepeatWrapping;skinBumpTex.repeat.set(5,5);
  return skinBumpTex;
}
function leatherTexture(base){
  const key="leather|"+base;
  if(D3.texCache[key])return D3.texCache[key];
  const S=512,c=document.createElement("canvas");c.width=S;c.height=S;
  const x=c.getContext("2d");
  x.fillStyle=base;x.fillRect(0,0,S,S);
  for(let i=0;i<9000;i++){ /* 皮革毛孔與磨損 */
    x.fillStyle=Math.random()>.5?"rgba(0,0,0,.10)":"rgba(255,235,210,.07)";
    x.fillRect(Math.random()*S,Math.random()*S,2.2,1.4);
  }
  for(let i=0;i<26;i++){ /* 刮痕 */
    x.strokeStyle="rgba(60,35,18,.16)";x.lineWidth=1.2;
    const sx=Math.random()*S,sy=Math.random()*S;
    x.beginPath();x.moveTo(sx,sy);x.lineTo(sx+(Math.random()-.5)*90,sy+(Math.random()-.5)*30);x.stroke();
  }
  const tex=new THREE.CanvasTexture(c);
  tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
  D3.texCache[key]=tex;return tex;
}
function garmentTexture(item,variant){
  const key=item.id+"|"+(item.hue||0)+"|"+(item.image?item.image.length:0)+"|"+item.color+"|hunter1|"+(variant||"");
  if(D3.texCache[key])return D3.texCache[key];
  const base=itemColor(item),S=1024;
  const c=document.createElement("canvas");c.width=S;c.height=S;
  const x=c.getContext("2d");
  x.fillStyle=base;x.fillRect(0,0,S,S);
  const tex=new THREE.CanvasTexture(c);
  tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  D3.texCache[key]=tex;
  const finish=()=>{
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
    /* 粗獷布紋：織紋＋磨損斑點（顏色不變，只加質感） */
    x.globalAlpha=.03;
    for(let j=0;j<S;j+=4){x.fillStyle=j%8?"#000":"#fff";x.fillRect(0,j,S,1)}
    for(let i=0;i<S;i+=4){x.fillStyle=i%8?"#fff":"#000";x.fillRect(i,0,1,S)}
    x.globalAlpha=1;
    for(let i=0;i<2600;i++){
      x.fillStyle=Math.random()>.5?"rgba(70,45,25,.05)":"rgba(255,250,240,.05)";
      x.fillRect(Math.random()*S,Math.random()*S,3,2);
    }
    /* 車縫線：側縫 + 下襬（皮革縫線色） */
    x.strokeStyle="rgba(232,205,165,.55)";x.lineWidth=3.5;x.setLineDash([13,9]);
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
    map:garmentTexture(item,variant),roughness:.92,metalness:0,envMapIntensity:.22,
    bumpMap:weaveBump(),bumpScale:.006,side:THREE.DoubleSide},opts||{}));
}
function solidGarmentMat(item){
  return new THREE.MeshStandardMaterial({color:lin(itemColor(item)),roughness:.92,
    metalness:0,envMapIntensity:.22,bumpMap:weaveBump(),bumpScale:.009,side:THREE.DoubleSide});
}
function solidMat(color,rough){
  return new THREE.MeshStandardMaterial({color:lin(color),roughness:rough==null?.62:rough,
    metalness:0,envMapIntensity:.3});
}
function leatherMat(base,rough){
  return new THREE.MeshStandardMaterial({map:leatherTexture(base),roughness:rough==null?.78:rough,
    metalness:0,envMapIntensity:.28,bumpMap:weaveBump(),bumpScale:.005,side:THREE.DoubleSide});
}
function skinMat(){
  return new THREE.MeshPhysicalMaterial({color:lin(shade(hexOK(doll.skin,"#f3cfae"),-7)),roughness:.5,metalness:0,
    clearcoat:.12,clearcoatRoughness:.65,bumpMap:skinBump(),bumpScale:.0022,envMapIntensity:.36});
}

/* ---------- 幾何工具 ---------- */
function ellipsoid(rx,ry,rz,mat,x,y,z,seg){
  const m=new THREE.Mesh(new THREE.SphereGeometry(1,seg||36,seg?Math.round(seg*.72):26),mat);
  m.scale.set(rx,ry,rz);m.position.set(x||0,y||0,z||0);
  m.castShadow=true;return m;
}
function limb(a,b,r1,r2,mat,bulge){
  const g=new THREE.Group();
  const dir=new THREE.Vector3().subVectors(b,a),len=dir.length();
  const tube=new THREE.Mesh(new THREE.CylinderGeometry(r2,r1,len,26,8),mat);
  tube.position.copy(a).addScaledVector(dir,.5);
  tube.quaternion.setFromUnitVectors(V(0,1,0),dir.clone().normalize());
  tube.castShadow=true;g.add(tube);
  if(bulge){
    const p=a.clone().lerp(b,.34);
    const r=(r1+(r2-r1)*.34)*(1+bulge*.5);
    const m=ellipsoid(r*.99,len*.30,r*.92,mat,p.x,p.y,p.z,26);
    m.quaternion.setFromUnitVectors(V(0,1,0),dir.clone().normalize());
    g.add(m);
  }
  g.add(ellipsoid(r1*.99,r1*1.05,r1*.92,mat,a.x,a.y,a.z,26));
  g.add(ellipsoid(r2*.99,r2*1.05,r2*.92,mat,b.x,b.y,b.z,26));
  return g;
}
function clothTube(a,b,r1,r2,mat,fold){
  const dir=new THREE.Vector3().subVectors(b,a),len=dir.length();
  const geo=new THREE.CylinderGeometry(r2,r1,len,34,14,true);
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
  g.add(ellipsoid(r1,r1*.8,r1*.92,mat,a.x,a.y,a.z,26));
  return g;
}
function cuffRing(p,r,mat,dirV,tube){
  const m=new THREE.Mesh(new THREE.TorusGeometry(r,tube||.015,12,36),mat);
  m.position.copy(p);
  m.quaternion.setFromUnitVectors(V(0,0,1),dirV.clone().normalize());
  m.castShadow=true;return m;
}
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
/* 車縫殼層：profile=[[半徑,y],...]，接縫在背面、正面 u=0.5 */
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
    const hemT=yMax>yMin?1-(py-yMin)/(yMax-yMin):0;
    const w=1+Math.sin(ang*13+py*6)*fold*(.16+hemT)
             +Math.sin(ang*6-py*9)*fold*.8*(.3+hemT*.7);
    pos.setX(i,px*w);pos.setZ(i,pz*w);
  }
  geo.computeVertexNormals();
  const m=new THREE.Mesh(geo,mat);
  m.scale.set(opts.sx||1.14,1,opts.sz||.78);
  m.castShadow=true;
  return m;
}
function curveTube(points,r,mat,seg){
  const curve=new THREE.CatmullRomCurve3(points);
  const m=new THREE.Mesh(new THREE.TubeGeometry(curve,seg||24,r,10,false),mat);
  m.castShadow=true;return m;
}

/* ---------- 臉部紋理：五官以繪製為主（不凸眼），鼻樑另加立體幾何 ----------
   頭部球體：中心 y=3.16、rx≈.163、ry=.222、rz≈.172，正面 u=0.25。
   繪圖座標用「世界單位」：x 為離中線距離、y 為離頭中心高度，逐特徵換算球面像素。 */
const HEAD={cy:3.00,rx:.156,ry:.215,rz:.166};
function faceTexture(faceW){
  const S=1024,c=document.createElement("canvas");c.width=S;c.height=S;
  const x=c.getContext("2d");
  const cx=S*0.25;
  const skin=hexOK(doll.skin,"#f3cfae");
  const skinD=shade(skin,-16),skinL=shade(skin,9),skinDD=shade(skin,-30);
  x.fillStyle=skin;x.fillRect(0,0,S,S);
  const grad=x.createRadialGradient(cx,470,60,cx,540,430);
  grad.addColorStop(0,skinL);grad.addColorStop(.55,skin);grad.addColorStop(1,skinD);
  x.fillStyle=grad;x.fillRect(0,0,S,S);
  for(let i=0;i<5200;i++){
    x.fillStyle=Math.random()>.5?"rgba(255,255,255,.045)":"rgba(120,70,50,.045)";
    x.fillRect(Math.random()*S,Math.random()*S,1.6,1.6);
  }
  /* 世界座標 -> 畫布：回傳 [px,py,每世界單位像素x,像素y] */
  const P=(wx,wy)=>{
    const th=Math.acos(Math.max(-1,Math.min(1,wy/HEAD.ry)));
    const sinT=Math.max(.25,Math.sin(th));
    const px=cx+ (wx/(HEAD.rx*faceW*sinT))/(Math.PI*2)*S;
    const py=th/Math.PI*S;
    return [px,py,S/(Math.PI*2*HEAD.rx*faceW*sinT),S/(Math.PI*HEAD.ry*sinT)];
  };
  /* 在世界座標系畫：fn 內以世界單位作圖（y 向上），線寬亦為世界單位 */
  const drawAt=(wx,wy,fn)=>{
    const [px,py,sx,sy]=P(wx,wy);
    x.save();x.translate(px,py);x.scale(sx,-sy);x.lineCap="round";x.lineJoin="round";
    fn();x.restore();
  };
  const soft=(wx,wy,rx,ry,color,alpha)=>{
    drawAt(wx,wy,()=>{
      const g=x.createRadialGradient(0,0,0,0,0,1);
      g.addColorStop(0,color);g.addColorStop(1,"rgba(0,0,0,0)");
      x.globalAlpha=alpha;x.fillStyle=g;
      x.save();x.scale(rx,ry);x.beginPath();x.arc(0,0,1,0,7);x.fill();x.restore();
      x.globalAlpha=1;
    });
  };
  const makeup=doll.makeup||"自然";
  const mk=makeup==="濃妝"?1.5:makeup==="無妝"?0.25:1;
  /* 膚色修容：額頭/鼻樑高光、顴骨下與下顎淡影 */
  soft(0,.115,.085,.055,"#ffffff",.20);
  soft(0,-.205,.045,.028,"#ffffff",.13);
  [-1,1].forEach(s=>{
    soft(s*.108,-.045,.045,.075,skinDD,.20);          // 臉頰側影
    soft(s*.085,-.150,.050,.045,skinDD,.16);          // 下顎影
    soft(s*.058,.018,.040,.030,skinDD,.14);           // 眼窩
  });
  /* 腮紅 */
  const blushOp=Math.min(.55,((doll.blush??28)/100)*.72*mk*(doll.expression==="害羞"?1.45:1));
  if(blushOp>.01)[-1,1].forEach(s=>soft(s*.082,-.072,.042,.026,"#e97f72",blushOp));
  /* 眼影 */
  if(mk>.3)[-1,1].forEach(s=>soft(s*.058,.040,.034,.018,"#b98a72",.30*mk));

  /* ---- 眼睛 ---- */
  const es=Math.max(.8,Math.min(1.25,(doll.eyeSize||100)/100));
  const eyeC=hexOK(doll.eyeColor,doll.eyes==="星星眼"?"#8a5a28":"#4c3421");
  [-1,1].forEach((s,idx)=>{
    const ex=s*.058,ey=.016;
    const closed=doll.eyes==="笑眼"||(doll.eyes==="眨眼"&&idx===1);
    if(closed){
      drawAt(ex,ey,()=>{
        x.strokeStyle="#33241c";x.lineWidth=.0042*es;
        x.beginPath();x.moveTo(-s*.026*es,.004);
        x.quadraticCurveTo(0,-.013*es,s*.026*es,.005);x.stroke();
        x.lineWidth=.0022;
        [-.014,0,.014].forEach(dx=>{
          x.beginPath();x.moveTo(dx*es,-.008*es);
          x.lineTo(dx*es+s*.003,-.016*es);x.stroke();
        });
      });
      return;
    }
    const almond=doll.eyes==="杏眼"||doll.eyes==="星星眼";
    const W=(almond?.0285:.026)*es,H=(almond?.012:.014)*es;
    drawAt(ex,ey,()=>{
      /* 眼白（杏仁形，內眼角略低、外眼角上揚） */
      const eyePath=()=>{
        x.beginPath();
        x.moveTo(-s*W,-.0015);
        x.quadraticCurveTo(-s*W*.35,H*1.25,s*W*.55,H*.95);
        x.quadraticCurveTo(s*W*1.02,H*.55,s*W,.0025);
        x.quadraticCurveTo(s*W*.4,-H*.95,-s*W*.45,-H*.8);
        x.quadraticCurveTo(-s*W*.9,-H*.45,-s*W,-.0015);
        x.closePath();
      };
      eyePath();
      const wg=x.createLinearGradient(0,H,0,-H);
      wg.addColorStop(0,"#e9ded4");wg.addColorStop(.45,"#fdfaf5");wg.addColorStop(1,"#f3e7dc");
      x.fillStyle=wg;x.fill();
      x.save();eyePath();x.clip();
      /* 虹膜：上緣被眼瞼遮一點才不凸眼 */
      const ir=.0108*es,iy=.0012;
      const ig=x.createRadialGradient(0,iy,ir*.15,0,iy,ir);
      ig.addColorStop(0,shade(eyeC,42));ig.addColorStop(.55,eyeC);
      ig.addColorStop(.88,shade(eyeC,-24));ig.addColorStop(1,shade(eyeC,-48));
      x.fillStyle=ig;x.beginPath();x.arc(0,iy,ir,0,7);x.fill();
      x.strokeStyle=shade(eyeC,-52);x.lineWidth=.0016;
      x.beginPath();x.arc(0,iy,ir*.94,0,7);x.stroke();
      for(let i=0;i<14;i++){ /* 虹膜放射紋 */
        const a=i/14*Math.PI*2;
        x.strokeStyle=i%2?"rgba(255,240,210,.28)":"rgba(30,18,10,.30)";
        x.lineWidth=.0009;
        x.beginPath();
        x.moveTo(Math.cos(a)*ir*.38,iy+Math.sin(a)*ir*.38);
        x.lineTo(Math.cos(a)*ir*.92,iy+Math.sin(a)*ir*.92);x.stroke();
      }
      x.fillStyle="#140d0a";x.beginPath();x.arc(0,iy,ir*.46,0,7);x.fill();
      /* 上眼瞼投在眼球上的陰影 */
      const sh=x.createLinearGradient(0,H*1.2,0,0);
      sh.addColorStop(0,"rgba(90,55,40,.42)");sh.addColorStop(1,"rgba(90,55,40,0)");
      x.fillStyle=sh;x.fillRect(-W*1.1,-H,W*2.2,H*2.2);
      /* 高光 */
      x.fillStyle="rgba(255,255,255,.95)";
      x.beginPath();x.arc(.0038,iy+.0042,.0026,0,7);x.fill();
      x.fillStyle="rgba(255,255,255,.55)";
      x.beginPath();x.arc(-.0042,iy-.0045,.0015,0,7);x.fill();
      if(doll.eyes==="星星眼"){
        x.fillStyle="rgba(255,255,255,.9)";
        x.beginPath();x.arc(.0065,iy-.001,.0016,0,7);x.fill();
      }
      x.restore();
      /* 上睫毛線（外側加粗上揚）＋下眼線 */
      x.strokeStyle="#2b1d16";x.lineWidth=.0036*mk+.0012;
      x.beginPath();
      x.moveTo(-s*W*.96,-.001);
      x.quadraticCurveTo(-s*W*.3,H*1.32,s*W*.58,H*1.02);
      x.quadraticCurveTo(s*W*1.04,H*.6,s*(W+.004),.006);
      x.stroke();
      x.strokeStyle="rgba(90,58,44,.55)";x.lineWidth=.0016;
      x.beginPath();
      x.moveTo(-s*W*.72,-H*.72);
      x.quadraticCurveTo(0,-H*1.12,s*W*.78,-H*.55);
      x.stroke();
      /* 雙眼皮摺 */
      x.strokeStyle="rgba(140,92,72,.50)";x.lineWidth=.0018;
      x.beginPath();
      x.moveTo(-s*W*.8,H*1.55);
      x.quadraticCurveTo(0,H*2.15,s*W*.82,H*1.5);
      x.stroke();
      /* 臥蠶 */
      x.strokeStyle="rgba(190,130,110,.38)";x.lineWidth=.0022;
      x.beginPath();
      x.moveTo(-s*W*.62,-H*1.45);
      x.quadraticCurveTo(0,-H*1.85,s*W*.62,-H*1.4);
      x.stroke();
    });
    /* ---- 眉毛 ---- */
    const browC=shade(hexOK(doll.hairColor,"#3a2a20"),-6);
    const lift=doll.brows==="彎眉"?.010:.005;
    const thick=doll.brows==="粗眉"?.0085:.0062;
    drawAt(ex,.053,()=>{
      x.fillStyle=browC;x.globalAlpha=.92;
      x.beginPath();
      x.moveTo(-s*.030,-.002);
      x.quadraticCurveTo(-s*.010,lift+thick*.7,s*.014,lift+thick*.45);
      x.quadraticCurveTo(s*.028,lift*.35,s*.032,-.001);
      x.quadraticCurveTo(s*.012,lift-thick*.55,-s*.012,-thick*.5);
      x.quadraticCurveTo(-s*.026,-thick*.4,-s*.030,-.002);
      x.closePath();x.fill();x.globalAlpha=1;
      x.strokeStyle=browC;x.lineWidth=.0011;x.globalAlpha=.5;
      for(let i=0;i<7;i++){
        const t=i/6,bx=-s*.026+s*t*.052;
        x.beginPath();x.moveTo(bx,-.002);
        x.lineTo(bx+s*.004,lift*(1-Math.abs(t-.45))+thick*.35);x.stroke();
      }
      x.globalAlpha=1;
    });
  });

  /* ---- 鼻子（繪製陰影，立體鼻樑在 buildFace） ---- */
  const nw=doll.nose==="小巧"?.74:doll.nose==="圓潤"?1.26:1;
  const tall=doll.nose==="高挺";
  drawAt(0,-.055,()=>{
    x.strokeStyle="rgba(150,95,72,.30)";x.lineWidth=.0028;
    [-1,1].forEach(s=>{
      x.beginPath();
      x.moveTo(s*.0085*nw,tall?.046:.018);
      x.quadraticCurveTo(s*.0115*nw,.005,s*.0145*nw,-.026);
      x.stroke();
    });
    x.strokeStyle="rgba(255,255,255,.42)";x.lineWidth=.005;
    x.beginPath();x.moveTo(0,tall?.055:.034);
    x.quadraticCurveTo(.001,-.002,0,-.024);x.stroke();
    /* 鼻翼與鼻孔 */
    x.strokeStyle="rgba(140,88,66,.55)";x.lineWidth=.0026;
    x.beginPath();
    x.moveTo(-.017*nw,-.030);
    x.quadraticCurveTo(-.010*nw,-.041,0,-.040);
    x.quadraticCurveTo(.010*nw,-.041,.017*nw,-.030);
    x.stroke();
    x.fillStyle="rgba(96,56,42,.72)";
    [-1,1].forEach(s=>{
      x.beginPath();x.ellipse(s*.0085*nw,-.0365,.0036*nw,.0024,0,0,7);x.fill();
    });
    soft(0,-.028,.010,.007,"#ffffff",.30);
  });

  /* ---- 嘴唇 ---- */
  const lip=hexOK(doll.lipColor,"#b5654d");
  const lipD=shade(lip,-30),lipL=shade(lip,30);
  const my=-.163;
  if(doll.mouth==="大笑"){
    drawAt(0,my,()=>{
      x.fillStyle="#74302e";
      x.beginPath();
      x.moveTo(-.030,.006);x.quadraticCurveTo(0,.013,.030,.006);
      x.quadraticCurveTo(.026,-.024,0,-.027);
      x.quadraticCurveTo(-.026,-.024,-.030,.006);x.closePath();x.fill();
      x.fillStyle="#fffdf6";
      x.beginPath();
      x.moveTo(-.026,.006);x.quadraticCurveTo(0,.011,.026,.006);
      x.quadraticCurveTo(.022,-.004,0,-.005);
      x.quadraticCurveTo(-.022,-.004,-.026,.006);x.closePath();x.fill();
      x.fillStyle="#cf7373";
      x.beginPath();x.ellipse(0,-.019,.016,.007,0,0,7);x.fill();
      x.strokeStyle=lipD;x.lineWidth=.0034;
      x.beginPath();x.moveTo(-.031,.006);
      x.quadraticCurveTo(0,.015,.031,.006);x.stroke();
    });
  }else if(doll.mouth==="嘟嘴"){
    drawAt(0,my,()=>{
      const g=x.createRadialGradient(-.004,.005,.002,0,0,.018);
      g.addColorStop(0,lipL);g.addColorStop(.6,lip);g.addColorStop(1,lipD);
      x.fillStyle=g;
      x.beginPath();x.ellipse(0,0,.0155,.0115,0,0,7);x.fill();
      x.fillStyle=lipD;
      x.beginPath();x.ellipse(0,0,.0055,.0038,0,0,7);x.fill();
      x.fillStyle="rgba(255,255,255,.5)";
      x.beginPath();x.ellipse(-.005,.006,.004,.0022,-.5,0,7);x.fill();
    });
  }else{
    const W=doll.mouth==="平嘴"?.028:.033;
    const smile=doll.mouth==="平嘴"?0:.004;
    drawAt(0,my,()=>{
      /* 下唇 */
      let g=x.createLinearGradient(0,0,0,-.016);
      g.addColorStop(0,lip);g.addColorStop(.55,shade(lip,10));g.addColorStop(1,lipD);
      x.fillStyle=g;
      x.beginPath();
      x.moveTo(-W,smile);
      x.quadraticCurveTo(-W*.45,-.002,0,-.0015);
      x.quadraticCurveTo(W*.45,-.002,W,smile);
      x.quadraticCurveTo(W*.55,-.0155,0,-.0165);
      x.quadraticCurveTo(-W*.55,-.0155,-W,smile);
      x.closePath();x.fill();
      /* 上唇（唇峰） */
      g=x.createLinearGradient(0,.011,0,0);
      g.addColorStop(0,shade(lip,6));g.addColorStop(1,lipD);
      x.fillStyle=g;
      x.beginPath();
      x.moveTo(-W,smile);
      x.quadraticCurveTo(-W*.62,.0095,-W*.28,.0088);
      x.quadraticCurveTo(-W*.12,.0048,0,.0072);
      x.quadraticCurveTo(W*.12,.0048,W*.28,.0088);
      x.quadraticCurveTo(W*.62,.0095,W,smile);
      x.quadraticCurveTo(W*.45,-.0022,0,-.0018);
      x.quadraticCurveTo(-W*.45,-.0022,-W,smile);
      x.closePath();x.fill();
      /* 口線與高光 */
      x.strokeStyle=shade(lip,-42);x.lineWidth=.002;
      x.beginPath();x.moveTo(-W,smile);
      x.quadraticCurveTo(0,-.0032,W,smile);x.stroke();
      x.fillStyle="rgba(255,255,255,.42)";
      x.beginPath();x.ellipse(0,-.0095,W*.38,.0032,0,0,7);x.fill();
      x.strokeStyle="rgba(150,95,72,.30)";x.lineWidth=.0024;
      x.beginPath();x.moveTo(-.012,-.021);
      x.quadraticCurveTo(0,-.0245,.012,-.021);x.stroke();
    });
  }

  /* ---- 臉部彩繪 ---- */
  const paint=hexOK(doll.facePaintColor,"#b03a2e");
  const paintStroke=(pts,w,alpha)=>{
    x.save();x.globalAlpha=alpha==null?.88:alpha;
    x.strokeStyle=paint;x.lineCap="round";x.lineJoin="round";
    /* 以世界座標逐點換算（跨大範圍時保持貼合球面） */
    const px=pts.map(p=>P(p[0],p[1]));
    const [, ,sx,sy]=P(pts[0][0],pts[0][1]);
    x.lineWidth=w*Math.min(sx,sy)*1.35;
    x.beginPath();x.moveTo(px[0][0],px[0][1]);
    for(let i=1;i<px.length-1;i++){
      const mx=(px[i][0]+px[i+1][0])/2,my2=(px[i][1]+px[i+1][1])/2;
      x.quadraticCurveTo(px[i][0],px[i][1],mx,my2);
    }
    x.lineTo(px[px.length-1][0],px[px.length-1][1]);
    x.stroke();x.restore();
  };
  const paintDot=(wx,wy,r,alpha)=>{
    drawAt(wx,wy,()=>{
      x.globalAlpha=alpha==null?.9:alpha;x.fillStyle=paint;
      x.beginPath();x.arc(0,0,r,0,7);x.fill();x.globalAlpha=1;
    });
  };
  const fp=doll.facePaint||"無";
  if(fp==="條紋"){
    paintStroke([[-.012,.098],[.030,.086],[.072,.066]],.010);
    paintStroke([[.048,-.038],[.088,-.058],[.118,-.082]],.012);
    paintStroke([[.040,-.062],[.080,-.082],[.108,-.104]],.009);
  }else if(fp==="圖騰"){
    [-1,1].forEach(s=>{
      paintStroke([[s*.018,.126],[s*.052,.116],[s*.082,.092]],.009);
      paintStroke([[s*.030,.100],[s*.060,.090],[s*.086,.070]],.007);
      paintStroke([[s*.070,-.030],[s*.100,-.052],[s*.112,-.086]],.009);
      paintDot(s*.058,.132,.0065);
      paintDot(s*.104,-.018,.0055);
    });
    paintStroke([[0,.142],[0,.112]],.008);
    paintDot(0,.096,.006);
    paintStroke([[-.016,-.196],[0,-.204],[.016,-.196]],.006);
  }else if(fp==="眼罩紋"){
    /* 眼周帶紋：上下兩道弧線＋鼻樑連接，不遮住眼睛 */
    [-1,1].forEach(s=>{
      paintStroke([[s*.012,.070],[s*.052,.082],[s*.096,.068],[s*.122,.038]],.013);
      paintStroke([[s*.016,-.014],[s*.056,-.026],[s*.098,-.016],[s*.120,.008]],.011);
      paintStroke([[s*.122,.038],[s*.128,.020],[s*.120,.008]],.010);
    });
    paintStroke([[0,.078],[0,.040]],.009);
    paintStroke([[0,-.006],[0,-.030]],.008);
  }else if(fp==="戰紋"){
    for(let i=0;i<3;i++){
      const o=i*.020;
      paintStroke([[.038+o,-.020],[.072+o,-.058],[.096+o,-.104]],.0085);
    }
    paintStroke([[-.070,.104],[-.030,.116],[.010,.110]],.009);
    paintDot(-.104,-.070,.006);
    paintStroke([[-.020,-.190],[0,-.198],[.020,-.190]],.007);
  }

  /* ---- 疤痕 ---- */
  const scarC="#c98a7a",scarD="#a96a5c";
  const scarLine=(pts)=>{
    x.save();x.lineCap="round";
    const px=pts.map(p=>P(p[0],p[1]));
    const [,,sx,sy]=P(pts[0][0],pts[0][1]);
    x.strokeStyle=scarC;x.lineWidth=.0042*Math.min(sx,sy)*1.3;
    x.beginPath();x.moveTo(px[0][0],px[0][1]);
    px.slice(1).forEach(p=>x.lineTo(p[0],p[1]));x.stroke();
    x.strokeStyle=scarD;x.lineWidth=.0018*Math.min(sx,sy)*1.3;
    x.beginPath();x.moveTo(px[0][0],px[0][1]);
    px.slice(1).forEach(p=>x.lineTo(p[0],p[1]));x.stroke();
    /* 縫線刻痕 */
    x.strokeStyle="rgba(140,85,70,.75)";x.lineWidth=.0016*Math.min(sx,sy)*1.3;
    for(let i=1;i<px.length;i++){
      const a=px[i-1],b=px[i];
      for(let t=.25;t<1;t+=.25){
        const mx=a[0]+(b[0]-a[0])*t,my2=a[1]+(b[1]-a[1])*t;
        const dx=b[0]-a[0],dy=b[1]-a[1],L=Math.hypot(dx,dy)||1;
        const nx=-dy/L*7,ny=dx/L*7;
        x.beginPath();x.moveTo(mx-nx,my2-ny);x.lineTo(mx+nx,my2+ny);x.stroke();
      }
    }
    x.restore();
  };
  if(doll.scar==="臉頰")scarLine([[.062,-.030],[.088,-.068],[.104,-.108]]);
  else if(doll.scar==="額頭")scarLine([[-.055,.104],[-.018,.116],[.022,.110]]);
  else if(doll.scar==="下巴")scarLine([[.018,-.178],[.034,-.198],[.040,-.212]]);

  const tex=new THREE.CanvasTexture(c);
  tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  return tex;
}
/* 立體鼻樑＋耳（不凸眼：眼睛全靠紋理） */
function buildFaceGeom(faceW){
  const g=new THREE.Group(),skin=skinMat();
  const nw=doll.nose==="小巧"?.74:doll.nose==="圓潤"?1.26:1;
  const bridge=curveTube([V(0,3.200,.144),V(0,3.145,.151),V(0,3.092,.147)],.0045*nw,skin,16);
  bridge.scale.x=.72;g.add(bridge);
  [-1,1].forEach(s=>{
    const ear=ellipsoid(.016,.034,.024,skin,s*.160*faceW,3.145,-.006,26);
    ear.rotation.z=s*.06;g.add(ear);
    g.add(ellipsoid(.008,.019,.011,solidMat(shade(doll.skin,-18),.65),
      s*.171*faceW,3.145,.002,18));
  });
  return g;
}

/* ---------- 頭髮：實心髮束（不用透明髮片） ---------- */
function hairTexture(){
  const key="hairSolid|"+doll.hairColor;
  if(D3.texCache[key])return D3.texCache[key];
  const c=document.createElement("canvas");c.width=256;c.height=512;
  const x=c.getContext("2d");
  x.fillStyle=shade(hexOK(doll.hairColor,"#3a2a20"),-3);x.fillRect(0,0,256,512);
  for(let i=0;i<300;i++){
    const sx=Math.random()*256,drift=(Math.random()-.5)*30;
    x.strokeStyle=shade(hexOK(doll.hairColor,"#3a2a20"),[-20,-9,2,13,22][i%5]);
    x.globalAlpha=.20+Math.random()*.34;
    x.lineWidth=1+Math.random()*2.2;
    x.beginPath();x.moveTo(sx,-6);
    x.bezierCurveTo(sx+drift*.3,160,sx+drift*.8,340,sx+drift,518);
    x.stroke();
  }
  x.globalAlpha=1;
  const tex=new THREE.CanvasTexture(c);
  tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
  D3.texCache[key]=tex;return tex;
}
function hairMat(repX){
  const t=hairTexture().clone();
  t.needsUpdate=true;t.repeat.set(repX||2,1);
  return new THREE.MeshStandardMaterial({map:t,roughness:.52,metalness:0,
    envMapIntensity:.42,side:THREE.DoubleSide});
}
/* 一束頭髮：沿曲線的漸細橢球鏈，尾端收尖 */
const lockMatCache={};
function lockMat(mat){
  if(lockMatCache[mat.uuid])return lockMatCache[mat.uuid];
  const m=mat.clone();
  if(mat.map){m.map=mat.map.clone();m.map.center.set(.5,.5);
    m.map.rotation=Math.PI/2;m.map.repeat.set(1,2);m.map.needsUpdate=true;}
  lockMatCache[mat.uuid]=m;return m;
}
function lock(pts,r0,r1,mat,flat){
  mat=lockMat(mat);
  const g=new THREE.Group();
  const curve=new THREE.CatmullRomCurve3(pts);
  const tub=Math.max(10,Math.round(curve.getLength()/0.045)),rad=12;
  const geo=new THREE.TubeGeometry(curve,tub,1,rad,false);
  const pos=geo.attributes.position;
  for(let i=0;i<=tub;i++){
    const t=i/tub,center=curve.getPoint(t);
    const r=r0+(r1-r0)*Math.pow(t,.85);
    for(let j=0;j<=rad;j++){
      const idx=i*(rad+1)+j;
      const dx=pos.getX(idx)-center.x,dy=pos.getY(idx)-center.y,dz=pos.getZ(idx)-center.z;
      pos.setXYZ(idx,center.x+dx*r,center.y+dy*r,center.z+dz*r*(flat||.78));
    }
  }
  geo.computeVertexNormals();
  const m=new THREE.Mesh(geo,mat);m.castShadow=true;g.add(m);
  const tip=pts[pts.length-1];
  g.add(ellipsoid(r1*1.05,r1*1.9,r1*.8,mat,tip.x,tip.y-r1*.8,tip.z,14));
  return g;
}
/* 環繞頭部的髮面（後腦/側邊長髮、鮑伯）：theta 0=正面、π=背面 */
function hairPanel(rTop,rBot,h,cy,thetaStart,thetaLen,mat,wave,sx,sz){
  const geo=new THREE.CylinderGeometry(rTop,rBot,h,56,10,true,thetaStart,thetaLen);
  const pos=geo.attributes.position;
  for(let i=0;i<pos.count;i++){
    const px=pos.getX(i),py=pos.getY(i),pz=pos.getZ(i);
    const th=Math.atan2(px,pz),v=(py/h)+.5;      /* v:1 頂 0 底 */
    const bulge=1+Math.sin(v*Math.PI)*.045;
    pos.setX(i,px*bulge);pos.setZ(i,pz*bulge);
    if(v<.22)pos.setY(i,py+Math.sin(th*7+1.3)*(wave||.02)*(.22-v)/.22);
  }
  geo.computeVertexNormals();
  const m=new THREE.Mesh(geo,mat);
  m.position.y=cy;m.scale.set(sx||1.04,1,sz||.96);
  m.castShadow=true;return m;
}
function hairCap(faceW,mat,thetaLen,tilt,scaleMul){
  const cap=new THREE.Mesh(
    new THREE.SphereGeometry(1,52,34,0,Math.PI*2,0,thetaLen||1.70),mat);
  const k=scaleMul||1;
  cap.scale.set(.170*faceW*k,.232*k,.182*k);
  cap.position.set(0,3.172,-.014);
  cap.rotation.x=tilt==null?-.40:tilt;
  cap.castShadow=true;return cap;
}
/* 側分瀏海：一片斜掃髮面＋幾束髮尾 */
function sideFringe(mat,dir){
  const g=new THREE.Group(),d=dir||1;
  g.add(lock([V(-d*.135,3.305,.085),V(-d*.055,3.292,.150),V(d*.045,3.275,.160),
    V(d*.130,3.240,.135),V(d*.165,3.185,.095)],.040,.013,mat,.50));
  g.add(lock([V(-d*.100,3.340,.060),V(-d*.015,3.325,.132),V(d*.080,3.300,.145),
    V(d*.150,3.255,.110)],.034,.011,mat,.50));
  return g;
}
function straightFringe(mat){
  const g=new THREE.Group();
  const panel=hairPanel(.170,.180,.12,3.318,-.98,1.96,mat,.002,1.02,.94);
  panel.rotation.x=.08;g.add(panel);
  return g;
}
function sideLocks(g,mat,len,front){
  [-1,1].forEach(s=>{
    g.add(lock([V(s*.150,3.30,.040),V(s*.182,3.06,.070),
      V(s*.176,3.06-len*.52,.082),V(s*.190,3.06-len,.062)],.040,.008,mat,.7));
    if(front)g.add(lock([V(s*.132,3.26,.102),V(s*.166,3.00,.140),
      V(s*.186,3.00-len*.55,.205),V(s*.192,3.00-len,.190)],.040,.010,mat,.72));
  });
}
function backLocks(g,mat,len,n){
  for(let i=0;i<(n||7);i++){
    const t=(n===1?.5:i/((n||7)-1)),a=Math.PI+(t-.5)*1.9;
    const sx=Math.sin(a)*.165,sz=Math.cos(a)*.175;
    const sway=Math.sin(i*2.7)*.03;
    g.add(lock([V(sx,3.32,sz-.01),V(sx*1.18+sway,3.02,sz*1.12-.02),
      V(sx*1.22-sway,3.02-len*.55,sz*1.10-.03),
      V(sx*1.12+sway,3.02-len,sz*1.08-.045)],.060,.020,mat,.72));
  }
}
function braidChain(g,mat,pts,r){
  const curve=new THREE.CatmullRomCurve3(pts);
  const n=Math.max(6,Math.round(curve.getLength()/.075));
  const P=curve.getPoints(n);
  for(let i=0;i<P.length;i++){
    const t=i/(P.length-1),rr=r*(1-t*.42);
    const seg=ellipsoid(rr,rr*.78,rr*.86,mat,
      P[i].x+Math.sin(t*22)*rr*.34,P[i].y,P[i].z+Math.cos(t*22)*rr*.20,20);
    seg.rotation.z=(i%2?.55:-.55);seg.rotation.y=i*.8;
    g.add(seg);
  }
  const tip=P[P.length-1];
  g.add(lock([tip,tip.clone().add(V(0,-.11,.01))],r*.5,.008,mat,.7));
  const tie=new THREE.Mesh(new THREE.TorusGeometry(r*.62,.013,10,24),
    leatherMat("#8a5a34",.7));
  tie.position.copy(tip).add(V(0,.015,0));tie.rotation.x=Math.PI/2.2;
  g.add(tie);
}
function buildHair(faceW){
  normalizeDoll();
  const g=new THREE.Group(),style=doll.hairStyle;
  if(style==="光頭")return g;
  const mat=hairMat(2),matFine=hairMat(3);
  g.add(hairCap(faceW,mat));
  if(style==="長髮"){
    g.add(sideFringe(matFine,1));
    {const bp=hairPanel(.185,.218,1.20,2.71,Math.PI-1.22,2.44,mat,.035,1.05,.94);bp.position.z=-.045;g.add(bp)}
    backLocks(g,matFine,1.02,7);
    sideLocks(g,matFine,.92,true);
  }else if(style==="高馬尾"){
    g.add(sideFringe(matFine,1));
    sideLocks(g,matFine,.30,false);
    const base=V(0,3.40,-.10);
    g.add(lock([base,V(.03,3.30,-.24),V(.06,3.02,-.32),V(.07,2.68,-.30),
      V(.05,2.38,-.24)],.062,.014,mat,.8));
    g.add(lock([V(-.035,3.385,-.09),V(-.05,3.22,-.23),V(-.045,2.90,-.29),
      V(-.03,2.56,-.23)],.045,.011,matFine,.78));
    const tie=new THREE.Mesh(new THREE.TorusGeometry(.052,.020,12,28),
      leatherMat("#7a4a28",.7));
    tie.position.set(0,3.395,-.105);tie.rotation.x=1.05;g.add(tie);
    g.add(ellipsoid(.020,.026,.014,solidMat("#d9b26a",.35),0,3.36,-.155,16));
  }else if(style==="辮子"){
    g.add(sideFringe(matFine,-1));
    g.add(hairPanel(.185,.205,.52,3.04,Math.PI-1.15,2.3,mat,.02,1.05,.94));
    sideLocks(g,matFine,.42,false);
    braidChain(g,matFine,[V(.10,3.28,-.13),V(.20,3.02,-.06),V(.225,2.72,.045),
      V(.215,2.44,.085)],.046);
  }else if(style==="丸子頭"){
    g.add(sideFringe(matFine,1));
    sideLocks(g,matFine,.34,false);
    const bun=ellipsoid(.088,.080,.088,mat,0,3.435,-.045,32);
    g.add(bun);
    for(let i=0;i<5;i++){
      const a=i/5*Math.PI*2;
      g.add(lock([V(Math.cos(a)*.07,3.42+Math.sin(a)*.05,-.045+Math.sin(a)*.05),
        V(Math.cos(a+.9)*.075,3.46,-.045+Math.cos(a)*.05)],.026,.012,matFine,.7));
    }
    const pin=curveTube([V(-.13,3.45,-.05),V(0,3.47,-.055),V(.13,3.45,-.05)],
      .007,leatherMat("#8a5a34",.55),16);
    g.add(pin);
    g.add(ellipsoid(.016,.020,.012,solidMat("#c96a4a",.45),.135,3.45,-.05,14));
  }else if(style==="短髮"){
    g.add(sideFringe(matFine,1));
    g.add(hairPanel(.182,.196,.40,3.10,Math.PI-1.35,2.7,mat,.018,1.05,.95));
    sideLocks(g,matFine,.34,false);
    backLocks(g,matFine,.36,5);
  }else if(style==="刺蝟頭"){
    for(let i=0;i<30;i++){
      const a=(i/30)*Math.PI*2,row=i%3;
      const rr=.055+row*.052;
      const base=V(Math.sin(a)*rr,3.345-row*.045,Math.cos(a)*rr-.02);
      const tip=V(Math.sin(a)*(rr+.085),3.50-row*.075,Math.cos(a)*(rr+.085)-.03);
      g.add(lock([base,base.clone().lerp(tip,.55),tip],.034,.006,matFine,.8));
    }
    g.add(hairPanel(.180,.192,.26,3.16,Math.PI-1.3,2.6,mat,.012,1.05,.95));
  }else if(style==="狼尾"){
    g.add(sideFringe(matFine,1));
    g.add(hairPanel(.184,.198,.34,3.12,Math.PI-1.30,2.6,mat,.016,1.05,.95));
    /* 後頸狼尾：中間一束垂到肩胛 */
    g.add(hairPanel(.150,.120,.62,2.86,Math.PI-.72,1.44,mat,.04,1.0,.9));
    backLocks(g,matFine,.66,5);
    sideLocks(g,matFine,.30,false);
    for(let i=0;i<6;i++){ /* 頭頂蓬鬆碎髮 */
      const a=-.9+i*.36;
      g.add(lock([V(Math.sin(a)*.09,3.38,Math.cos(a)*.07),
        V(Math.sin(a)*.15,3.36,Math.cos(a)*.12-.02),
        V(Math.sin(a)*.175,3.27,Math.cos(a)*.135-.02)],.030,.009,matFine,.7));
    }
  }else if(style==="公主切"){
    g.add(straightFringe(matFine));
    {const bp=hairPanel(.185,.218,1.20,2.71,Math.PI-1.22,2.44,mat,.02,1.05,.94);bp.position.z=-.045;g.add(bp)}
    backLocks(g,matFine,1.04,7);
    [-1,1].forEach(s=>{ /* 臉頰旁公主切：齊長髮束 */
      const panel=hairPanel(.180,.188,.40,3.06,s>0?.78:-.78-1.05,1.05,matFine,.002,1.03,.95);
      g.add(panel);
      g.add(lock([V(s*.150,3.30,.070),V(s*.182,3.08,.085),V(s*.184,2.88,.080)],
        .040,.030,matFine,.62));
    });
  }else if(style==="鮑伯"){
    g.add(sideFringe(matFine,1));
    g.add(hairPanel(.184,.205,.46,3.05,Math.PI-1.42,2.84,mat,.008,1.05,.95));
    sideLocks(g,matFine,.40,false);
  }else if(style==="雙辮"){
    g.add(straightFringe(matFine));
    g.add(hairPanel(.185,.200,.44,3.08,Math.PI-1.18,2.36,mat,.016,1.05,.94));
    [-1,1].forEach(s=>{
      braidChain(g,matFine,[V(s*.155,3.22,.01),V(s*.215,2.96,.05),
        V(s*.230,2.66,.075),V(s*.220,2.40,.07)],.044);
    });
  }else if(style==="側分"){
    g.add(sideFringe(matFine,1));
    g.add(hairPanel(.185,.212,.86,2.87,Math.PI-1.28,2.56,mat,.03,1.05,.94));
    backLocks(g,matFine,.72,7);
    sideLocks(g,matFine,.62,true);
  }else{ /* 未知髮型：以長髮呈現，不讓舊資料壞掉 */
    g.add(sideFringe(matFine,1));
    {const bp=hairPanel(.185,.218,1.20,2.71,Math.PI-1.22,2.44,mat,.035,1.05,.94);bp.position.z=-.045;g.add(bp)}
    backLocks(g,matFine,1.02,7);
    sideLocks(g,matFine,.92,true);
  }
  return g;
}

/* ---------- 獵人風頭飾（原創） ---------- */
function buildHeadgear(faceW){
  normalizeDoll();
  const g=new THREE.Group(),kind=doll.headgear||"無";
  if(kind==="無")return g;
  const leather=leatherMat("#7a5230",.76),leatherD=leatherMat("#5d3d22",.8);
  const fur=solidMat("#b08d5f",.95),metal=new THREE.MeshStandardMaterial({
    color:lin("#c9a86a"),roughness:.32,metalness:.72,envMapIntensity:.85});
  if(kind==="皮帽"){
    const cap=new THREE.Mesh(new THREE.SphereGeometry(1,48,30,0,Math.PI*2,0,1.72),leather);
    cap.scale.set(.182*faceW,.218,.192);cap.position.set(0,3.185,-.012);
    cap.rotation.x=-.34;cap.castShadow=true;g.add(cap);
    const band=new THREE.Mesh(new THREE.TorusGeometry(.180,.030,14,48),fur);
    band.position.set(0,3.285,-.005);band.rotation.x=Math.PI/2-.30;
    band.scale.set(faceW,.96,1);band.castShadow=true;g.add(band);
    const brim=new THREE.Mesh(new THREE.CylinderGeometry(.205,.215,.016,40,1,false,-.95,1.9),leatherD);
    brim.position.set(0,3.265,.035);brim.rotation.x=.16;brim.castShadow=true;g.add(brim);
    [-1,1].forEach(s=>{
      const flap=ellipsoid(.030,.085,.075,leather,s*.178*faceW,3.13,-.01,24);
      g.add(flap);
      g.add(ellipsoid(.016,.016,.016,metal,s*.120,3.315,.145,14));
    });
    g.add(ellipsoid(.022,.026,.014,metal,0,3.30,.178,16));
  }else if(kind==="羽毛髮飾"){
    const base=V(.148,3.315,.075);
    g.add(ellipsoid(.030,.030,.018,leatherD,base.x,base.y,base.z,20));
    const cols=["#3f7d74","#e8dcc4","#c96a4a"];
    for(let i=0;i<3;i++){
      const ang=-.55+i*.42;
      const tip=V(base.x+Math.sin(ang+.5)*.17,base.y+.20-i*.035,base.z-.03-i*.02);
      const feather=ellipsoid(.026,.115,.008,solidMat(cols[i],.72),
        (base.x+tip.x)/2,(base.y+tip.y)/2,(base.z+tip.z)/2,22);
      feather.rotation.z=-(ang+.5)*.85;feather.rotation.y=.35;
      g.add(feather);
      g.add(curveTube([base.clone(),tip],.0035,solidMat("#8a6a4a",.6),10));
    }
    g.add(curveTube([V(.145,3.30,.07),V(.175,3.16,.06),V(.170,3.05,.05)],
      .006,leatherD,14));
    g.add(ellipsoid(.013,.018,.010,solidMat("#c96a4a",.5),.170,3.03,.05,14));
  }else if(kind==="花環"){
    const ring=new THREE.Mesh(new THREE.TorusGeometry(.180,.018,12,52),
      solidMat("#5d7a45",.85));
    ring.position.set(0,3.315,-.005);ring.rotation.x=Math.PI/2-.34;
    ring.scale.set(faceW,.97,1);ring.castShadow=true;g.add(ring);
    const petalCols=["#f2a7c3","#fff4e8","#f2c94c","#e58aa5"];
    for(let i=0;i<11;i++){
      const a=i/11*Math.PI*2;
      const px=Math.cos(a)*.180*faceW,pz=Math.sin(a)*.175;
      const py=3.315+Math.sin(a)*.058;
      const c=V(px,py,pz-.005);
      for(let p=0;p<5;p++){
        const pa=p/5*Math.PI*2;
        g.add(ellipsoid(.017,.012,.007,solidMat(petalCols[i%4],.65),
          c.x+Math.cos(pa)*.014,c.y+Math.sin(pa)*.012,c.z+.008,12));
      }
      g.add(ellipsoid(.007,.007,.007,solidMat("#e8b64c",.55),c.x,c.y,c.z+.012,12));
      if(i%2===0)g.add(ellipsoid(.020,.009,.005,solidMat("#6d8a52",.8),
        c.x*1.04,c.y-.012,c.z,12));
    }
  }else if(kind==="兜帽"){
    const hood=new THREE.Mesh(new THREE.SphereGeometry(1,52,36,0,Math.PI*2,0,2.25),
      leatherMat("#6d4a2c",.84));
    hood.scale.set(.208*faceW,.258,.222);
    hood.position.set(0,3.185,-.075);
    hood.rotation.x=-.62;hood.castShadow=true;g.add(hood);
    const rim=new THREE.Mesh(new THREE.TorusGeometry(.188,.027,14,52),fur);
    rim.position.set(0,3.225,.010);rim.rotation.x=.42;
    rim.scale.set(faceW,1.12,1);rim.castShadow=true;g.add(rim);
    [-1,1].forEach(s=>{
      g.add(lock([V(s*.150,3.02,.10),V(s*.175,2.82,.12),V(s*.170,2.66,.10)],
        .040,.026,leather,.8));
    });
    g.add(ellipsoid(.018,.022,.012,metal,0,2.86,.205,14));
  }else if(kind==="頭巾"){
    const cloth=solidMat("#b0503c",.9);
    const band=new THREE.Mesh(new THREE.CylinderGeometry(.180,.186,.095,48,1,true),
      cloth);
    band.position.set(0,3.305,-.008);band.rotation.z=.05;band.rotation.x=-.06;
    band.scale.set(faceW,1,.97);band.castShadow=true;g.add(band);
    const band2=new THREE.Mesh(new THREE.TorusGeometry(.181,.014,10,48),
      solidMat("#8a3a2c",.9));
    band2.position.set(0,3.262,-.008);band2.rotation.x=Math.PI/2-.06;
    band2.scale.set(faceW,.97,1);g.add(band2);
    g.add(ellipsoid(.032,.028,.028,cloth,.172,3.29,-.03,20));
    g.add(lock([V(.175,3.27,-.03),V(.205,3.08,-.05),V(.195,2.94,-.04)],
      .030,.014,cloth,.55));
    g.add(lock([V(.165,3.27,-.055),V(.185,3.10,-.085),V(.175,2.98,-.08)],
      .026,.012,solidMat("#9c4634",.9),.55));
    g.add(ellipsoid(.014,.014,.010,metal,0,3.30,.178,14));
  }else if(kind==="角飾"){
    const band=new THREE.Mesh(new THREE.TorusGeometry(.174,.019,12,52),leatherD);
    band.position.set(0,3.30,-.005);band.rotation.x=Math.PI/2-.32;
    band.scale.set(faceW,.97,1);band.castShadow=true;g.add(band);
    const hornMat=solidMat("#e6d7bd",.58);
    [-1,1].forEach(s=>{
      const pts=[V(s*.135,3.345,-.01),V(s*.205,3.42,-.03),
        V(s*.235,3.53,-.06),V(s*.225,3.63,-.10)];
      g.add(lock(pts,.030,.006,hornMat,.9));
      g.add(ellipsoid(.034,.026,.030,leather,s*.132,3.34,-.01,18));
      for(let i=0;i<3;i++)
        g.add(cuffRing(pts[0].clone().lerp(pts[1],.35+i*.3),.028-i*.004,
          solidMat("#cbb28e",.6),V(s*.7,.7,0),.005));
    });
    g.add(ellipsoid(.020,.026,.012,metal,0,3.315,.168,16));
  }
  return g;
}

/* ---------- 人偶本體（約 7.5 頭身） ---------- */
const ARM={sh:s=>V(s*.335*bf(),2.60,0),el:s=>V(s*.455*bf(),2.16,.015),wr:s=>V(s*.515*bf(),1.76,.045)};
const LEG={hip:s=>V(s*.145*bf(),1.72,0),knee:s=>V(s*.140*bf(),.95,.010),ankle:s=>V(s*.135*bf(),.20,0)};
function furTrim(y,r,sx,sz,tube){
  const g=new THREE.Group(),fur=solidMat("#a37f52",.96);
  const ring=new THREE.Mesh(new THREE.TorusGeometry(r,tube||.026,14,56),fur);
  ring.position.y=y;ring.rotation.x=Math.PI/2;ring.scale.set(sx,sz,1);
  ring.castShadow=true;g.add(ring);
  for(let i=0;i<26;i++){ /* 毛邊小球，做出蓬鬆感 */
    const a=i/26*Math.PI*2;
    const rr=r+(i%2?.004:-.003);
    g.add(ellipsoid(.016,.012,.015,fur,Math.cos(a)*rr*sx,
      y+Math.sin(i*3.1)*.006,Math.sin(a)*rr*sz,12));
  }
  return g;
}
function buildBaseOutfit(){
  const g=new THREE.Group(),b=bf();
  const wornItems=wornIds.map(itemById).filter(Boolean);
  const wornCats=new Set(wornItems.map(i=>i.category));
  const topWorn=wornCats.has("上衣")||wornCats.has("洋裝/連身")||wornCats.has("外套")||wornCats.has("運動裝備");
  const bottomWorn=wornCats.has("下著")||wornCats.has("洋裝/連身");
  const pantsWorn=wornItems.some(i=>i.category==="下著"&&!/裙/.test(i.name||""));
  const leather=leatherMat("#7a5230",.78),leatherD=leatherMat("#5d3d22",.82);
  const metal=new THREE.MeshStandardMaterial({color:lin("#c9a86a"),roughness:.34,
    metalness:.7,envMapIntensity:.8});
  /* 皮革背心上衣 */
  g.add(shell([[.250*b,2.10],[.254*b,2.22],[.288*b,2.37],[.295*b,2.49],
    [.242*b,2.57],[.162*b,2.615]],leather,{sx:1.13,sz:.77,fold:.006}));
  if(!bottomWorn)g.add(furTrim(2.115,.252*b,1.13,.77,.015));
  /* 領口不加毛圈，避免浮在胸前；毛邊在下襬與褲腳 */
  /* 前襟綁繩（穿上衣時藏在裡面） */
  const laceMat=solidMat("#a98a64",.8);
  for(let i=0;!topWorn&&i<4;i++){
    const y0=2.20+i*.085,y1=y0+.075;
    const z0=.185+Math.sin((y0-2.1)*3.4)*.018,z1=.185+Math.sin((y1-2.1)*3.4)*.018;
    g.add(curveTube([V(-.026*b,y0,z0+.012),V(0,(y0+y1)/2,z0+.022),V(.026*b,y1,z1+.012)],
      .004,laceMat,12));
    g.add(curveTube([V(.026*b,y0,z0+.012),V(0,(y0+y1)/2,z0+.024),V(-.026*b,y1,z1+.012)],
      .004,laceMat,12));
  }
  /* 斜背帶＋金屬環 */
  if(!topWorn){
    g.add(curveTube([V(-.20*b,2.58,.155),V(-.06*b,2.42,.228),V(.10*b,2.24,.212),
      V(.21*b,2.12,.13)],.026,leatherD,24));
    const ring=new THREE.Mesh(new THREE.TorusGeometry(.030,.008,10,28),metal);
    ring.position.set(.02*b,2.36,.238);ring.castShadow=true;g.add(ring);
  }
  /* 皮短褲＋腰帶＋小包 */
  g.add(shell([[.252*b,1.64],[.292*b,1.76],[.285*b,1.90],[.245*b,2.02]],
    leatherD,{sx:1.11,sz:.78,fold:.008}));
  [-1,1].forEach(s=>{
    g.add(clothTube(V(s*.145*b,1.74,0),V(s*.143*b,1.545,.004),.132*b,.122*b,leatherD,.012));
  });
  g.add(shell([[.256*b,1.97],[.250*b,2.075]],leatherMat("#4e3319",.8),
    {sx:1.13,sz:.79,fold:.004}));
  const buckle=new THREE.Mesh(new THREE.BoxGeometry(.075,.052,.020),metal);
  buckle.position.set(0,2.022,.202);buckle.castShadow=true;g.add(buckle);
  const buckleIn=new THREE.Mesh(new THREE.BoxGeometry(.048,.028,.022),leatherD);
  buckleIn.position.set(0,2.022,.203);g.add(buckleIn);
  [-1,1].forEach(s=>{
    const trim=furTrim(1.555,.124*b,1,.92,.018);
    trim.position.x=s*.145*b;g.add(trim);
    g.add(ellipsoid(.020,.020,.014,metal,s*.13*b,2.02,.175,14));
  });
  if(!bottomWorn){
    g.add(ellipsoid(.062,.075,.045,leather,.285*b,1.84,.06,24));
    g.add(ellipsoid(.058,.030,.048,leatherD,.285*b,1.895,.06,24));
    g.add(ellipsoid(.014,.014,.010,metal,.285*b,1.865,.108,12));
  }
  /* 腿綁＋毛邊靴口（穿鞋時仍像獵人綁腿；穿長褲時藏在褲管內） */
  [-1,1].forEach(s=>{
    const ankle=LEG.ankle(s);
    if(pantsWorn&&wornCats.has("鞋子"))return;
    if(!pantsWorn)g.add(clothTube(V(ankle.x,.115,0),V(s*.140*b,.56,.004),.054,.066,leather,.02));
    if(!pantsWorn){
      [.26,.38,.50].forEach(y=>{
        g.add(cuffRing(V(s*(.136+(y-.2)*.01)*b,y,.002),.062,leatherD,V(0,1,0),.007));
      });
      const cuff=furTrim(.585,.072*b,1,.94,.020);
      cuff.position.x=s*.140*b;g.add(cuff);
    }
    if(!wornCats.has("鞋子")){
      g.add(ellipsoid(.062,.046,.145,leatherD,ankle.x,.052,.052,28));
      g.add(ellipsoid(.058,.036,.062,leather,ankle.x,.046,.150,24));
      g.add(ellipsoid(.066,.018,.160,solidMat("#3f2a16",.85),ankle.x,.016,.055,28));
    }
  });
  /* 左臂皮環＋牙墜項鍊 */
  const sh=ARM.sh(-1),el=ARM.el(-1);
  const bandP=sh.clone().lerp(el,.30);
  if(!topWorn)g.add(cuffRing(bandP,.072,leatherD,el.clone().sub(sh),.018));
  for(let i=0;!topWorn&&i<5;i++){
    const a=i/5*Math.PI*2;
    g.add(ellipsoid(.009,.009,.009,metal,
      bandP.x+Math.cos(a)*.070,bandP.y+Math.sin(a)*.020,bandP.z+Math.sin(a)*.062,10));
  }
  if(!topWorn){
    g.add(curveTube([V(-.052,2.665,.058),V(-.046,2.585,.172),V(0,2.515,.212),
      V(.046,2.585,.172),V(.052,2.665,.058)],.005,solidMat("#4e3319",.7),24));
    const tooth=new THREE.Mesh(new THREE.ConeGeometry(.015,.050,14),
      solidMat("#efe3cc",.5));
    tooth.position.set(0,2.465,.220);tooth.rotation.x=Math.PI;tooth.castShadow=true;
    g.add(tooth);
  }
  return g;
}
function buildBody(){
  normalizeDoll();
  const g=new THREE.Group(),b=bf();
  const skin=skinMat();
  /* 軀幹：肩→胸→腰→臀 */
  g.add(shell([[.020,1.56],[.195*b,1.63],[.268*b,1.76],[.273*b,1.88],
    [.232*b,2.02],[.224*b,2.14],[.258*b,2.30],[.273*b,2.42],[.248*b,2.54],
    [.168*b,2.64],[.088,2.70]],skin,{sx:1.14,sz:.76,fold:.003}));
  [-1,1].forEach(s=>{
    g.add(ellipsoid(.094*b,.086,.060,skin,s*.104*b,2.375,.108,32));   // 胸
    g.add(ellipsoid(.148*b,.165,.132,skin,s*.128*b,1.735,-.045,32));  // 臀
    g.add(ellipsoid(.076,.096,.074,skin,s*.308*b,2.575,0,30));        // 三角肌
    g.add(ellipsoid(.085*b,.125,.046,skin,s*.122*b,2.42,-.128,26));   // 肩胛
  });
  g.add(ellipsoid(.205*b,.058,.095,skin,0,2.665,-.015,30));            // 斜方肌
  g.add(buildBaseOutfit());
  /* 脖子與鎖骨 */
  g.add(limb(V(0,2.60,0),V(0,2.82,.004),.072,.060,skin,.04));
  [-1,1].forEach(s=>{
    g.add(curveTube([V(s*.018,2.675,.098),V(s*.125*b,2.655,.105),
      V(s*.235*b,2.625,.062)],.010,skin,16));
  });
  /* 頭：顴骨微隆、下顎收窄（依臉型調整） */
  const faceW=doll.faceShape==="圓臉"?1.08:doll.faceShape==="瓜子臉"?.94:
    doll.faceShape==="方臉"?1.02:1.0;
  const jawK=doll.faceShape==="瓜子臉"?.34:doll.faceShape==="方臉"?.10:
    doll.faceShape==="圓臉"?.14:.22;
  const headGeo=new THREE.SphereGeometry(1,64,48);
  const hp=headGeo.attributes.position;
  for(let i=0;i<hp.count;i++){
    let px=hp.getX(i),py=hp.getY(i),pz=hp.getZ(i);
    const jaw=py<-0.12?1-(-py-0.12)*jawK:1;
    const cheek=1+Math.exp(-Math.pow((py+0.10)*4.0,2))*.030;
    const brow=py>0.38?1-(py-0.38)*.08:1;
    px*=jaw*cheek*brow;
    pz*=py<-0.30?1-(-py-0.30)*.20:1;
    if(pz>0&&py<-0.62)pz*=1.05;                            // 下巴微前
    if(pz<0)pz*=1.04;                                      // 後腦
    hp.setXYZ(i,px,py,pz);
  }
  headGeo.computeVertexNormals();
  const head=new THREE.Mesh(headGeo,new THREE.MeshPhysicalMaterial({
    map:faceTexture(faceW),roughness:.46,clearcoat:.14,clearcoatRoughness:.62,
    bumpMap:skinBump(),bumpScale:.0016,envMapIntensity:.38}));
  head.scale.set(HEAD.rx*faceW,HEAD.ry,HEAD.rz);
  head.position.y=HEAD.cy;head.castShadow=true;g.add(head);
  const headGroup=new THREE.Group();
  headGroup.position.y=HEAD.cy-3.16;   /* 頭髮/頭飾以 cy=3.16 設計，整組對齊新頭位 */
  headGroup.add(buildFaceGeom(faceW));
  headGroup.add(buildHair(faceW));
  headGroup.add(buildHeadgear(faceW));
  g.add(headGroup);
  /* 手臂（運動型：上臂與前臂肌肉）＋手掌手指 */
  const armR=.069*Math.min(1.30,b);
  [-1,1].forEach(s=>{
    const sh=ARM.sh(s),el=ARM.el(s),wr=ARM.wr(s);
    g.add(limb(sh,el,armR,armR*.76,skin,.20));
    g.add(ellipsoid(armR*.78,armR*.82,armR*.76,skin,el.x,el.y,el.z,26));
    g.add(limb(el,wr,armR*.78,armR*.50,skin,.22));
    const palm=ellipsoid(.040,.076,.021,skin,wr.x+s*.006,1.662,.052,26);
    palm.rotation.z=s*.08;g.add(palm);
    const fingerLen=[.078,.092,.086,.064];
    for(let f=0;f<4;f++){
      const fx=wr.x+s*.006+(f-1.5)*.019;
      g.add(limb(V(fx,1.60,.054),V(fx+(f-1.5)*.004,1.60-fingerLen[f]*.55,.058),
        .011,.0095,skin,0));
      g.add(limb(V(fx+(f-1.5)*.004,1.60-fingerLen[f]*.55,.058),
        V(fx+(f-1.5)*.006,1.60-fingerLen[f],.048),.0095,.0075,skin,0));
    }
    g.add(limb(V(wr.x-s*.028,1.70,.060),V(wr.x-s*.048,1.625,.072),.011,.0085,skin,0));
  });
  /* 腿：大腿→膝→小腿肚→腳踝＋腳掌腳趾 */
  const thighR=.110*b,calfR=.072*Math.min(1.26,b);
  [-1,1].forEach(s=>{
    const hip=LEG.hip(s),knee=LEG.knee(s),ankle=LEG.ankle(s);
    g.add(limb(hip,knee,thighR,calfR*.98,skin,.16));
    g.add(ellipsoid(calfR*.90,calfR*1.02,calfR*.88,skin,knee.x,knee.y,knee.z+.010,26));
    g.add(limb(knee,ankle,calfR*1.04,.040,skin,.24));
    g.add(ellipsoid(calfR*.88,.145,calfR*.74,skin,s*.140*b,.72,-.020,26));
    g.add(ellipsoid(.050,.050,.066,skin,ankle.x,.060,-.026,26));
    const arch=ellipsoid(.048,.036,.110,skin,ankle.x,.046,.052,26);
    arch.rotation.x=.10;g.add(arch);
    const toeR=[.020,.016,.014,.012,.010];
    for(let t=0;t<5;t++){
      g.add(ellipsoid(toeR[t],toeR[t]*.82,toeR[t]*1.5,skin,
        ankle.x+(t-2)*.022,.028,.152-Math.abs(t-1)*.008,16));
    }
  });
  return g;
}

/* ---------- 服裝（3D 剪裁殼層，錨點對齊新比例） ---------- */
function sleeves(mat,long,pad,item){
  if(item)mat=solidGarmentMat(item);
  const g=new THREE.Group(),b=bf(),r=(.076*Math.min(1.30,b))+(pad||0);
  [-1,1].forEach(s=>{
    const sh=V(s*.328*b,2.625,0),el=ARM.el(s),wr=ARM.wr(s);
    if(long){
      g.add(clothTube(sh,el,r,r*.84,mat,.018));
      const cuffP=el.clone().lerp(wr,.86);
      g.add(clothTube(el,cuffP,r*.84,r*.68,mat,.02));
      g.add(cuffRing(cuffP,r*.70,mat,wr.clone().sub(el)));
    }else{
      const mid=sh.clone().lerp(el,.52);
      g.add(clothTube(sh,mid,r*1.04,r*.96,mat,.03));
      g.add(cuffRing(mid,r*.98,mat,el.clone().sub(sh)));
    }
  });
  return g;
}
const isSkirt=i=>/裙/.test(i.name||"");
const isLongSleeve=i=>/長袖|襯衫|毛衣|針織|帽T|衛衣/.test(i.name||"");
function hemRing(y,r,mat,sx,sz,wave){
  const geo=new THREE.TorusGeometry(r,.013,10,72);
  const pos=geo.attributes.position;
  for(let i=0;i<pos.count;i++){
    const px=pos.getX(i),py=pos.getY(i);
    const ang=Math.atan2(py,px);
    pos.setZ(i,pos.getZ(i)+Math.sin(ang*13)*(wave||.008));
  }
  geo.computeVertexNormals();
  const m=new THREE.Mesh(geo,mat);
  m.rotation.x=Math.PI/2;m.position.y=y;m.scale.set(sx||1.14,sz||.78,1);
  m.castShadow=true;return m;
}
function buildGarment(item){
  const g=new THREE.Group(),b=bf(),mat=garmentMat(item),cat=item.category;
  const name=item.name||"";
  if(cat==="上衣"||cat==="運動裝備"){
    g.add(shell([[.243*b,1.97],[.248*b,2.12],[.283*b,2.28],[.303*b,2.42],
      [.295*b,2.56],[.240*b,2.66],[.132*b,2.715]],mat,{sx:1.15,sz:.80,fold:.016}));
    g.add(hemRing(1.98,.247*b,mat,1.15,.80,.006));
    g.add(sleeves(mat,isLongSleeve(item),0,item));
  }else if(cat==="外套"){
    g.add(shell([[.290*b,1.76],[.298*b,2.02],[.322*b,2.28],[.334*b,2.47],
      [.298*b,2.60],[.205*b,2.67]],mat,
      {sx:1.18,sz:.82,phiStart:.40,phiLength:Math.PI*2-.80,fold:.02}));
    g.add(sleeves(mat,true,.016,item));
    [-1,1].forEach(s=>{
      g.add(curveTube([V(s*.105*b,2.63,.218),V(s*.135*b,2.18,.246),
        V(s*.155*b,1.80,.236)],.020,mat,24));
      const lapel=ellipsoid(.055,.155,.018,mat,s*.135*b,2.50,.222,24);
      lapel.rotation.set(.12,0,s*.28);g.add(lapel);
    });
  }else if(cat==="下著"){
    if(isSkirt(item)){
      g.add(shell([[.243*b,2.07],[.302*b,1.86],[.398*b,1.50],[.482*b,1.12],
        [.518*b,1.02]],mat,{sx:1.11,sz:.87,fold:.045}));
      g.add(hemRing(1.03,.513*b,mat,1.11,.87,.014));
      g.add(shell([[.250*b,2.00],[.246*b,2.10]],
        solidMat(shade(itemColor(item),-16),.85),{sx:1.17,sz:.80,fold:.006}));
    }else{
      g.add(shell([[.222*b,1.45],[.272*b,1.58],[.302*b,1.72],[.292*b,1.94],[.246*b,2.10]],
        mat,{sx:1.13,sz:.81,fold:.014}));
      g.add(ellipsoid(.158*b,.135,.140,mat,0,1.60,-.01,34));
      g.add(shell([[.256*b,2.055],[.251*b,2.115]],
        solidMat(shade(itemColor(item),-12),.85),{sx:1.17,sz:.80,fold:.005}));
      [-1,1].forEach(s=>{
        g.add(clothTube(LEG.hip(s),LEG.knee(s),.134*b,.102*b,solidGarmentMat(item),.02));
        const cuffP=V(s*.136*b,.165,.004);
        g.add(clothTube(LEG.knee(s),cuffP,.098*b,.080*b,solidGarmentMat(item),.022));
        g.add(cuffRing(cuffP,.082*b,mat,V(0,-1,0)));
      });
    }
  }else if(cat==="洋裝/連身"){
    g.add(shell([[.248*b,2.04],[.266*b,2.22],[.310*b,2.40],[.300*b,2.54],
      [.205*b,2.62]],solidGarmentMat(item),{sx:1.17,sz:.80,fold:.014}));
    g.add(shell([[.256*b,2.09],[.325*b,1.82],[.443*b,1.40],[.532*b,1.00],
      [.552*b,.92]],garmentMat(item,null,"skirt"),{sx:1.11,sz:.88,fold:.05}));
    g.add(shell([[.264*b,2.03],[.262*b,2.12]],solidMat("#e75480",.82),
      {sx:1.17,sz:.82,fold:.005}));
    [-1,1].forEach(s=>{
      const bow=ellipsoid(.052,.029,.018,solidMat("#fff0f4",.72),
        s*.050,2.075,.236*b,20);
      bow.rotation.z=s*.35;g.add(bow);
    });
    g.add(hemRing(.93,.547*b,mat,1.11,.88,.016));
    if(isLongSleeve(item))g.add(sleeves(mat,true,0,item));
    else [-1,1].forEach(s=>{
      g.add(curveTube([V(s*.152*b,2.58,.158),V(s*.172*b,2.69,.02),
        V(s*.152*b,2.58,-.148)],.019,solidGarmentMat(item),20));
    });
  }else if(cat==="內衣褲"){
    g.add(shell([[.310*b,1.60],[.336*b,1.74],[.302*b,1.93],[.244*b,2.07]],
      mat,{sx:1.17,sz:.80,fold:.01}));
    g.add(shell([[.266*b,2.20],[.312*b,2.38],[.298*b,2.51]],
      mat,{sx:1.17,sz:.80,fold:.01}));
  }else if(cat==="鞋子"){
    const heel=/高跟|跟鞋/.test(name),boot=/靴/.test(name);
    const soleMat=solidMat(heel?shade(itemColor(item),-20):"#f7f2ee",.55);
    [-1,1].forEach(s=>{
      const x=s*.135*b;
      g.add(ellipsoid(.064,.020,.170,soleMat,x,.022,.060,30));
      g.add(ellipsoid(.060,heel?.040:.050,.146,mat,x,heel?.068:.072,.042,30));
      g.add(ellipsoid(.056,.034,.066,mat,x,.048,.150,26));
      if(!heel&&!boot&&!/樂福|皮鞋|涼鞋/.test(name)){
        for(let i=0;i<4;i++){
          g.add(curveTube([V(x-.036,.116-i*.008,.083-i*.030),
            V(x,.126-i*.008,.093-i*.030),V(x+.036,.116-i*.008,.083-i*.030)],
            .006,solidMat("#ffffff",.6),12));
        }
        g.add(ellipsoid(.050,.044,.040,mat,x,.113,-.044,24));
      }
      if(heel){
        const h=new THREE.Mesh(new THREE.CylinderGeometry(.015,.021,.122,16),mat);
        h.position.set(x,.060,-.060);h.rotation.x=.10;h.castShadow=true;g.add(h);
        g.add(curveTube([V(x-.053,.133,-.01),V(x,.153,.01),V(x+.053,.133,-.01)],
          .009,mat,16));
      }
      if(boot){
        g.add(clothTube(V(x,.14,0),V(x,.62,0),.094*b,.104*b,solidGarmentMat(item),.012));
        g.add(cuffRing(V(x,.62,0),.104*b,mat,V(0,1,0)));
      }
    });
  }else if(cat==="配件"){
    if(/帽/.test(name)){
      const brim=new THREE.Mesh(new THREE.CylinderGeometry(.295,.312,.018,48),mat);
      brim.position.y=3.295;brim.rotation.x=.06;brim.castShadow=true;g.add(brim);
      g.add(ellipsoid(.182,.120,.186,mat,0,3.35,-.01,34));
      const band=new THREE.Mesh(new THREE.TorusGeometry(.178,.019,12,44),
        solidMat(shade(itemColor(item),-24),.72));
      band.position.y=3.305;band.rotation.x=Math.PI/2;band.scale.set(1,.98,1);g.add(band);
    }else if(/圍巾|領巾/.test(name)){
      const scarf=new THREE.Mesh(new THREE.TorusGeometry(.150,.064,20,44),mat);
      scarf.position.y=2.70;scarf.rotation.x=Math.PI/2.12;scarf.castShadow=true;g.add(scarf);
      g.add(clothTube(V(.092,2.66,.185),V(.130,2.18,.218),.062,.053,mat,.05));
    }else if(/眼鏡|墨鏡/.test(name)){
      const gm=solidMat("#333333",.3);
      [-1,1].forEach(s=>{
        const lens=new THREE.Mesh(new THREE.TorusGeometry(.043,.006,10,32),gm);
        lens.position.set(s*.058,3.178,.172);lens.scale.set(1.28,.92,1);g.add(lens);
        const glass=new THREE.Mesh(new THREE.CircleGeometry(.041,28),
          new THREE.MeshPhysicalMaterial({color:lin("#2a2f38"),roughness:.08,
            transparent:true,opacity:/墨鏡/.test(name)?.82:.22,envMapIntensity:1}));
        glass.position.set(s*.058,3.178,.171);glass.scale.set(1.28,.92,1);g.add(glass);
        g.add(curveTube([V(s*.112,3.19,.162),V(s*.160,3.18,.04),
          V(s*.164,3.15,-.02)],.0045,gm,16));
      });
      g.add(curveTube([V(-.018,3.195,.174),V(0,3.20,.176),V(.018,3.195,.174)],
        .0045,gm,12));
    }else{ /* 包包掛右手 */
      g.add(ellipsoid(.145,.155,.072,mat,.595*b,1.36,.10,34));
      g.add(ellipsoid(.138,.070,.079,solidMat(shade(itemColor(item),-10),.82),
        .595*b,1.465,.10,30));
      g.add(ellipsoid(.025,.016,.012,solidMat("#d9b26a",.3),.595*b,1.425,.176,18));
      g.add(curveTube([V(.535*b,1.50,.10),V(.565*b,1.68,.085),V(.605*b,1.72,.075),
        V(.65*b,1.68,.085),V(.675*b,1.50,.10)],.014,
        solidMat(shade(itemColor(item),-25),.55),28));
    }
  }else{
    g.add(shell([[.256*b,1.96],[.278*b,2.20],[.316*b,2.40],[.306*b,2.54],
      [.210*b,2.62]],mat,{sx:1.17,sz:.80,fold:.016}));
  }
  const sc=item.scale||1;
  g.scale.set(sc,sc*(item.preset?1:(item.scaleY||1)),sc);
  g.position.x=(item.offsetX||0)*.008;
  g.position.y=-(item.offsetY||0)*.008;
  return g;
}
const LAYER3D={"內衣褲":1,"下著":2,"上衣":3,"洋裝/連身":3,"運動裝備":3,"外套":4,"鞋子":5,"配件":6,"其他":3};
function buildModel(){
  normalizeDoll();
  const root=new THREE.Group();
  root.add(buildBody());
  wornIds.map(itemById).filter(Boolean)
    .sort((a,b2)=>(LAYER3D[a.category]||3)-(LAYER3D[b2.category]||3))
    .forEach(i=>root.add(buildGarment(i)));
  root.scale.set(1,hScale(),1);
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

/* ---------- 場景與互動（暖色大地光） ---------- */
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
  D3.canvas.setAttribute("aria-label","3D 獵人人偶，可拖曳旋轉");
  D3.scene=new THREE.Scene();
  try{
    const pmrem=new THREE.PMREMGenerator(D3.renderer);
    const env=new THREE.Scene();
    const room=new THREE.Mesh(new THREE.BoxGeometry(20,14,20),
      new THREE.MeshBasicMaterial({side:THREE.BackSide,color:0xe9d3b8}));
    env.add(room);
    const win=new THREE.Mesh(new THREE.PlaneGeometry(7,9),
      new THREE.MeshBasicMaterial({color:0xfff6e8}));
    win.position.set(-6,3,7);win.lookAt(0,1,0);env.add(win);
    const warm=new THREE.Mesh(new THREE.PlaneGeometry(9,5),
      new THREE.MeshBasicMaterial({color:0xffc9a0}));
    warm.position.set(7,4,3);warm.lookAt(0,1,0);env.add(warm);
    const ground=new THREE.Mesh(new THREE.PlaneGeometry(14,7),
      new THREE.MeshBasicMaterial({color:0xb98a62}));
    ground.position.set(0,-4,4);ground.lookAt(0,1,0);env.add(ground);
    D3.scene.environment=pmrem.fromScene(env,.04).texture;
    pmrem.dispose();
  }catch(e){/* 無環境貼圖也能運作 */}
  D3.camera=new THREE.PerspectiveCamera(30,200/480,.1,60);
  D3.camera.position.set(0,1.80,D3.camZ);
  D3.camera.lookAt(0,1.66,0);
  D3.scene.add(new THREE.HemisphereLight(0xfff1dd,0x8a6a52,.42));
  const key=new THREE.DirectionalLight(0xffe3c0,.92);
  key.position.set(2.0,5.6,4.6);key.castShadow=true;
  key.shadow.mapSize.set(2048,2048);
  key.shadow.camera.left=-2.4;key.shadow.camera.right=2.4;key.shadow.radius=7;
  key.shadow.camera.top=4.2;key.shadow.camera.bottom=-.4;
  key.shadow.bias=-0.0004;
  D3.scene.add(key);
  const rim=new THREE.DirectionalLight(0xffc9a3,.55);
  rim.position.set(-3.2,3.2,-3.2);D3.scene.add(rim);
  const fill=new THREE.DirectionalLight(0xdfe8ff,.24);
  fill.position.set(-2.6,2.0,3.6);D3.scene.add(fill);
  /* 地面只留接觸陰影橢圓，避免投影平面與背景照片透視不一致 */
  const cc=document.createElement("canvas");cc.width=cc.height=256;
  const cx2=cc.getContext("2d");
  const cg=cx2.createRadialGradient(128,128,8,128,128,126);
  cg.addColorStop(0,"rgba(80,48,32,.42)");cg.addColorStop(.55,"rgba(80,48,32,.18)");
  cg.addColorStop(1,"rgba(80,48,32,0)");
  cx2.fillStyle=cg;cx2.fillRect(0,0,256,256);
  const contact=new THREE.Mesh(new THREE.PlaneGeometry(1.5,.6),
    new THREE.MeshBasicMaterial({map:new THREE.CanvasTexture(cc),
      transparent:true,depthWrite:false}));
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
      if(pinchD>0)D3.camZ=Math.max(3.1,Math.min(9.5,D3.camZ*pinchD/d));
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
    D3.camZ=Math.max(3.1,Math.min(9.5,D3.camZ+e.deltaY*.004));
    requestRender();
  },{passive:false});
  el.addEventListener("dblclick",()=>{D3.rotY=-0.10;D3.vel=0;D3.camZ=7.4;requestRender()});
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
  /* 縮放看臉時視線平滑上移 */
  const t=Math.max(0,Math.min(1,(5.4-D3.camZ)/2.0));
  const lookY=1.64+t*1.30;
  D3.camera.position.y=1.78+t*1.20;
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
window.__doll3dGeom={bf,buildGarment,buildBody,buildModel,normalizeDoll,HEAD};
})();
