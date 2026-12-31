/* 電子衣櫃 3D 試衣間（Three.js r128，MIT，本機 vendored three.min.js，離線可用）
   原創精靈風女性角色：約 7.8 頭身修長比例、尖長精靈耳（可切人類耳）、
   精緻杏眼五官＋18 種表情、白金長髮髮束、白金刺繡幻想打底裝（原創設計，
   未使用任何第三方遊戲角色/美術/素材）。服裝為包覆身體的 3D 剪裁殼層，
   貼紙服裝以透明 alpha 紋理貼合曲面，可拖曳 360° 旋轉展示。
   WebGL 不可用時自動退回原本的 2D 人偶。 */
"use strict";
(function(){
const D3={ok:false,renderer:null,scene:null,camera:null,root:null,model:null,canvas:null,
  rotY:-0.10,vel:0,auto:false,camZ:6.35,sig:"",raf:0,texCache:{},dragging:false};
window.__doll3d=D3;

function webglOK(){
  try{
    if(!window.THREE)return false;
    const c=document.createElement("canvas");
    return !!(window.WebGLRenderingContext&&(c.getContext("webgl")||c.getContext("experimental-webgl")));
  }catch(e){return false}
}
/* 舊版設定對應到新選項（匯入舊備份也安全） */
const HAIR_MAP={"長直髮":"長髮","馬尾":"高馬尾","雙馬尾":"雙辮","捲髮":"長髮","鮑伯頭":"鮑伯"};
const GEAR_MAP={"蝴蝶結":"花環","貓耳":"角飾","兔耳":"角飾","花朵髮夾":"花環","皇冠":"角飾","帽子":"皮帽"};
const EXPRESSIONS=["微笑","大笑","眨眼","害羞","生氣","驚訝","難過","哭泣","得意","困倦",
  "愛心眼","星星眼","吐舌","嘟嘴","冷酷","溫柔","戰鬥","開心"];
const EXPR_MAP={"平靜":"溫柔","俏皮":"眨眼"};
function normalizeDoll(){
  if(HAIR_MAP[doll.hairStyle])doll.hairStyle=HAIR_MAP[doll.hairStyle];
  if(GEAR_MAP[doll.headgear])doll.headgear=GEAR_MAP[doll.headgear];
  if(!doll.hairStyle)doll.hairStyle="長髮";
  if(doll.ears!=="人類耳")doll.ears="精靈耳";
  if(EXPR_MAP[doll.expression])doll.expression=EXPR_MAP[doll.expression];
  if(!EXPRESSIONS.includes(doll.expression))doll.expression="微笑";
  ["shoulder","waist","hip","leg"].forEach(k=>{
    const v=Number(doll[k]);
    doll[k]=Math.max(80,Math.min(120,Number.isFinite(v)&&v>0?v:100));
  });
  if(!doll.facePaint)doll.facePaint="無";
  if(!/^#[0-9a-fA-F]{6}$/.test(doll.facePaintColor||""))doll.facePaintColor="#b03a2e";
  if(!doll.scar)doll.scar="無";
  if(!doll.makeup)doll.makeup="自然";
  doll.eyeSize=Math.max(80,Math.min(125,doll.eyeSize||100));
  doll.blush=Math.max(0,Math.min(80,doll.blush??28));
  return doll;
}
const bf=()=>0.76+((doll.body??48)/100)*0.46;           // 身形寬度係數（修長精靈體型）
const hScale=()=>0.92+(((doll.height||165)-140)/60)*0.16; // 身高縮放
const sliderF=k=>Math.max(80,Math.min(120,Number(doll[k])||100))/100;
const sf=()=>sliderF("shoulder"),wf=()=>sliderF("waist"),
      hf=()=>sliderF("hip"),lf=()=>sliderF("leg");
/* 依高度取身材係數：殼層（身體/打底/服裝）共用，滑桿即時 refit */
function bodyFactorAt(y){
  const S=sf(),W=wf(),H=hf(),chest=(1+S)/2;
  const pts=[[.90,1],[1.42,1+(H-1)*.35],[1.66,H],[1.86,(H+W)/2],[2.02,W],
    [2.18,(W+chest)/2],[2.40,chest],[2.56,S],[2.85,S]];
  if(y<=pts[0][0])return pts[0][1];
  for(let i=1;i<pts.length;i++){
    if(y<=pts[i][0]){
      const [y0,f0]=pts[i-1],[y1,f1]=pts[i];
      return f0+(f1-f0)*(y-y0)/(y1-y0);
    }
  }
  return S;
}
/* 髮色：淺色髮自動轉白金光澤（保留原色相傾向），深色完全尊重使用者選擇 */
function effectiveHairColor(){
  const c=hexOK(doll.hairColor,"#e9dcc3");
  const n=parseInt(c.slice(1),16);
  const r=(n>>16)&255,g=(n>>8)&255,b=n&255;
  const lum=(.299*r+.587*g+.114*b)/255;
  if(lum<.62)return c;
  const plat=[242,231,211],t=Math.min(.78,(lum-.62)*1.9+.42);
  return "#"+[r,g,b].map((v,i)=>Math.round(v+(plat[i]-v)*t)
    .toString(16).padStart(2,"0")).join("");
}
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
  const key=item.id+"|"+(item.hue||0)+"|"+(item.image?item.image.length:0)+"|"+item.color+"|elf1|"+(item.sticker?"sticker|":"")+(variant||"");
  if(D3.texCache[key])return D3.texCache[key];
  const base=itemColor(item),S=1024,sticker=!!item.sticker;
  const c=document.createElement("canvas");c.width=S;c.height=S;
  const x=c.getContext("2d");
  if(!sticker){x.fillStyle=base;x.fillRect(0,0,S,S)} /* 貼紙：保留透明底 */
  const tex=new THREE.CanvasTexture(c);
  tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  D3.texCache[key]=tex;
  const finish=()=>{
    if(sticker){ /* 只在貼紙不透明處加曲面陰影/高光，讓它貼合身體 */
      x.globalCompositeOperation="source-atop";
      const sg=x.createLinearGradient(160,0,S-160,0);
      sg.addColorStop(0,"rgba(40,25,35,.30)");sg.addColorStop(.28,"rgba(255,255,255,.10)");
      sg.addColorStop(.5,"rgba(255,255,255,.03)");sg.addColorStop(.74,"rgba(40,25,35,.14)");
      sg.addColorStop(1,"rgba(40,25,35,.32)");
      x.fillStyle=sg;x.fillRect(0,0,S,S);
      const vg=x.createLinearGradient(0,0,0,S);
      vg.addColorStop(0,"rgba(255,255,255,.08)");vg.addColorStop(1,"rgba(40,25,35,.12)");
      x.fillStyle=vg;x.fillRect(0,0,S,S);
      x.globalCompositeOperation="source-over";
      tex.needsUpdate=true;return;
    }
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
        if(sticker){ /* 貼紙原圖（含白邊）等比置中，不裁切、不羽化 alpha */
          const sc=Math.min(660/img.width,950/img.height);
          const w=img.width*sc,h=img.height*sc;
          if(item.hue)x.filter=`hue-rotate(${item.hue}deg)`;
          x.drawImage(img,(S-w)/2,(S-h)/2,w,h);
          x.filter="none";
          finish();requestRender();return;
        }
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
  if(item.sticker)return new THREE.MeshStandardMaterial(Object.assign({
    map:garmentTexture(item,variant),transparent:true,alphaTest:.16,
    roughness:.62,metalness:0,envMapIntensity:.38,
    emissive:lin(itemColor(item)),emissiveIntensity:.07,
    bumpMap:weaveBump(),bumpScale:.0035,side:THREE.DoubleSide},opts||{}));
  return new THREE.MeshStandardMaterial(Object.assign({
    map:garmentTexture(item,variant),roughness:.88,metalness:0,envMapIntensity:.26,
    bumpMap:weaveBump(),bumpScale:.010,side:THREE.DoubleSide},opts||{}));
}
function solidGarmentMat(item){
  return new THREE.MeshStandardMaterial({color:lin(itemColor(item)),roughness:.92,
    metalness:0,envMapIntensity:.22,bumpMap:weaveBump(),bumpScale:.012,side:THREE.DoubleSide});
}
function solidMat(color,rough){
  return new THREE.MeshStandardMaterial({color:lin(color),roughness:rough==null?.62:rough,
    metalness:0,envMapIntensity:.3});
}
function leatherMat(base,rough){
  return new THREE.MeshStandardMaterial({map:leatherTexture(base),roughness:rough==null?.78:rough,
    metalness:0,envMapIntensity:.28,bumpMap:weaveBump(),bumpScale:.005,side:THREE.DoubleSide});
}
/* 白金幻想布料：象牙白底＋金色浮雕捲草紋（原創圖案）＋蕾絲點紋 */
function ornateTexture(){
  const key="ornateIvoryGold";
  if(D3.texCache[key])return D3.texCache[key];
  const S=512,c=document.createElement("canvas");c.width=S;c.height=S;
  const x=c.getContext("2d");
  const bg=x.createLinearGradient(0,0,0,S);
  bg.addColorStop(0,"#fbf3e2");bg.addColorStop(.55,"#f3e5c9");bg.addColorStop(1,"#e9d5ae");
  x.fillStyle=bg;x.fillRect(0,0,S,S);
  x.strokeStyle="rgba(176,132,52,.85)";x.lineWidth=3.2;x.lineCap="round";
  for(let row=0;row<4;row++)for(let col=0;col<4;col++){
    const cx=64+col*128,cy=64+row*128;
    x.beginPath(); /* 捲草渦紋 */
    for(let a=0;a<Math.PI*3.4;a+=.22){
      const r=4+a*4.6,px=cx+Math.cos(a+(row+col)%2*Math.PI)*r,
            py=cy+Math.sin(a+(row+col)%2*Math.PI)*r*.82;
      a===0?x.moveTo(px,py):x.lineTo(px,py);
    }
    x.stroke();
    x.beginPath();x.arc(cx,cy,5,0,7);
    x.fillStyle="rgba(212,175,55,.75)";x.fill();
    [[-46,0],[46,0],[0,-40],[0,40]].forEach(d=>{
      x.beginPath();x.ellipse(cx+d[0],cy+d[1],9,4.5,d[0]?0:Math.PI/2,0,7);
      x.strokeStyle="rgba(190,150,70,.4)";x.lineWidth=1.8;x.stroke();
    });
  }
  x.fillStyle="rgba(190,160,105,.20)"; /* 蕾絲小點 */
  for(let j=8;j<S;j+=16)for(let i=8;i<S;i+=16){
    x.beginPath();x.arc(i+(j%32?8:0),j,1.7,0,7);x.fill();
  }
  const tex=new THREE.CanvasTexture(c);
  tex.anisotropy=16;tex.encoding=THREE.sRGBEncoding;
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;tex.repeat.set(3,1);
  D3.texCache[key]=tex;return tex;
}
function ivoryMat(){
  return new THREE.MeshStandardMaterial({map:ornateTexture(),roughness:.58,
    metalness:.06,envMapIntensity:.5,bumpMap:ornateTexture(),bumpScale:.006,
    side:THREE.DoubleSide});
}
function goldMat(){
  return new THREE.MeshStandardMaterial({color:lin("#d8b45a"),roughness:.27,
    metalness:.95,envMapIntensity:1.25});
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
    const r=(r1+(r2-r1)*.34)*(1+bulge*.28);
    const m=ellipsoid(r*.99,len*.26,r*.92,mat,p.x,p.y,p.z,26);
    m.quaternion.setFromUnitVectors(V(0,1,0),dir.clone().normalize());
    g.add(m);
  }
  g.add(ellipsoid(r1*.97,r1*.98,r1*.90,mat,a.x,a.y,a.z,26));
  g.add(ellipsoid(r2*.97,r2*.98,r2*.90,mat,b.x,b.y,b.z,26));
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
  g.add(ellipsoid(r1,r1*.62,r1*.92,mat,a.x,a.y,a.z,26));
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
    const bfAt=opts.noBody?1:bodyFactorAt(py); /* 肩/腰/髖滑桿 refit */
    pos.setX(i,px*w*bfAt);pos.setZ(i,pz*w*(1+(bfAt-1)*.72));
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
   頭部球體：中心 y=3.08、rx=.160、ry=.220、rz=.168，正面 u=0.25。
   地標（總高 3.30）：頭頂 3.30、下巴 2.86、頸 2.70–2.90、肩 y2.62 x±.27、
   胸 2.32、腰 2.02、髖/胯 1.58、膝 .84、踝 .17。
   繪圖座標用「世界單位」：x 為離中線距離、y 為離頭中心高度，逐特徵換算球面像素。 */
const HEAD={cy:3.08,rx:.150,ry:.212,rz:.160}; /* 頭高.424、總高≈3.30 → 約7.8頭身 */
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
  const drawAt=(wx,wy,fn,rot)=>{
    const [px,py,sx,sy]=P(wx,wy);
    x.save();x.translate(px,py);x.scale(sx,-sy);if(rot)x.rotate(rot);
    x.lineCap="round";x.lineJoin="round";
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
  /* 18 種表情參數：眼瞼開度/眉形/嘴型/腮紅/淚/愛心/星星 */
  const EP={
    "微笑":{open:1,mouth:"smile",blush:1},
    "大笑":{happy:1,mouth:"laugh",blush:1.1},
    "眨眼":{open:1,wink:1,mouth:"smile",blush:1.05},
    "害羞":{open:.52,gazeY:-.0045,sad:.35,lift:.004,mouth:"small",blush:1.85,heart:.6},
    "生氣":{open:.70,angry:1,mouth:"flat",blush:.35},
    "驚訝":{open:1.20,iris:.76,lift:.011,mouth:"o",blush:.7},
    "難過":{open:.76,sad:1,lift:.002,mouth:"sad",blush:.55,tear:.45},
    "哭泣":{open:.60,sad:1,mouth:"cry",blush:1.2,tear:1},
    "得意":{open:.56,lift:.003,mouth:"smirk",blush:.9,sparkle:.7},
    "困倦":{open:.32,lift:-.005,mouth:"yawn",blush:.8,zzz:1},
    "愛心眼":{open:1.06,heart:1,mouth:"smile",blush:1.45},
    "星星眼":{open:1.06,star:1,mouth:"smile",blush:1.1,sparkle:1},
    "吐舌":{open:.92,mouth:"tongue",blush:1.2},
    "嘟嘴":{open:.84,mouth:"pout",blush:1.3},
    "冷酷":{open:.60,angry:.45,mouth:"flat",blush:.22},
    "溫柔":{open:.88,mouth:"gentle",blush:1.05},
    "戰鬥":{open:.80,angry:1.18,mouth:"flat",blush:.28},
    "開心":{happy:1,mouth:"laugh",blush:1.25,sparkle:.6}
  }[doll.expression]||{open:1,mouth:"smile",blush:1};
  /* 膚色修容：額頭/鼻樑高光、顴骨下與下顎淡影 */
  soft(0,.105,.078,.048,"#ffffff",.16);
  soft(0,-.185,.040,.024,"#ffffff",.12);
  [-1,1].forEach(s=>{
    soft(s*.062,-.038,.048,.040,"#ffffff",.13);       // 蘋果肌高光（臉頰飽滿）
    soft(s*.108,-.052,.034,.064,skinDD,.16);          // 臉頰側影
    soft(s*.072,-.138,.042,.040,skinDD,.15);          // 下顎影（收窄下臉）
    soft(s*.056,.012,.040,.028,skinDD,.11);           // 眼窩
  });
  /* 腮紅 */
  const blushOp=Math.min(.58,((doll.blush??28)/100)*.85*mk*(EP.blush||1));
  if(blushOp>.01)[-1,1].forEach(s=>soft(s*.080,-.050,.044,.027,"#e97f72",blushOp));
  /* 眼影 */
  if(mk>.3)[-1,1].forEach(s=>soft(s*.056,.030,.040,.018,"#b98a72",.17*mk));

  /* ---- 眼睛 ---- */
  const es=Math.max(.8,Math.min(1.25,(doll.eyeSize||100)/100))*1.07;
  const eyeC=hexOK(doll.eyeColor,EP.heart?"#c94f78":EP.star?"#8a5a28":"#4a5a78");
  [-1,1].forEach((s,idx)=>{
    const ex=s*.056,ey=-.002;
    const closed=EP.happy||doll.eyes==="笑眼"||((EP.wink||doll.eyes==="眨眼")&&idx===1);
    if(closed){
      drawAt(ex,ey,()=>{
        x.strokeStyle="#33241c";x.lineWidth=.0046*es;
        x.beginPath();x.moveTo(-s*.035*es,-.002);
        x.quadraticCurveTo(0,.020*es,s*.035*es,-.001);x.stroke();
        x.lineWidth=.0022;
        [-.014,0,.014].forEach(dx=>{
          x.beginPath();x.moveTo(dx*es,-.008*es);
          x.lineTo(dx*es+s*.003,-.016*es);x.stroke();
        });
      });
    }else{
    const W=.041*es,H=.0215*es*(EP.open==null?1:EP.open); /* 大杏眼＋眼瞼開度 */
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
      const ir=.0185*es*(EP.iris||1),iy=.0018+(EP.gazeY||0);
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
      if(EP.heart){ /* 愛心瞳孔 */
        x.fillStyle="#e75480";x.beginPath();
        const hr=ir*.62;
        x.moveTo(0,iy-hr*.85);
        x.bezierCurveTo(-hr*1.25,iy-hr*.05,-hr*.72,iy+hr*.95,0,iy+hr*.42);
        x.bezierCurveTo(hr*.72,iy+hr*.95,hr*1.25,iy-hr*.05,0,iy-hr*.85);
        x.fill();
      }
      if(EP.star){ /* 星星瞳孔 */
        x.fillStyle="#f2c94c";x.beginPath();
        for(let k=0;k<10;k++){
          const a=Math.PI/2+k*Math.PI/5,r2=k%2?ir*.34:ir*.78;
          const px2=Math.cos(a)*r2,py2=iy+Math.sin(a)*r2;
          k===0?x.moveTo(px2,py2):x.lineTo(px2,py2);
        }
        x.closePath();x.fill();
      }
      /* 上眼瞼投在眼球上的陰影 */
      const sh=x.createLinearGradient(0,H*1.2,0,0);
      sh.addColorStop(0,"rgba(90,55,40,.24)");sh.addColorStop(1,"rgba(90,55,40,0)");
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
      x.strokeStyle="#2b1d16";x.lineWidth=.0064*mk+.0016;
      x.beginPath();
      x.moveTo(-s*W*.96,-.001);
      x.quadraticCurveTo(-s*W*.3,H*1.32,s*W*.58,H*1.02);
      x.quadraticCurveTo(s*W*1.04,H*.6,s*(W+.006),.008);
      x.stroke();
      x.lineWidth=.0028;                              /* 外眼角睫毛小束 */
      [[.92,.62,1.14,1.02],[.78,.92,1.0,1.38],[.55,1.08,.68,1.5]].forEach(f=>{
        x.beginPath();x.moveTo(s*W*f[0],H*f[1]);
        x.lineTo(s*W*f[2],H*f[3]);x.stroke();
      });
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
    }
    /* ---- 眉毛 ---- */
    const hc=effectiveHairColor();
    const hcLum=parseInt(hc.slice(1,3),16);
    const browC=hcLum>190?"#96765a":shade(hc,-6); /* 白金髮配柔棕眉 */
    const lift=(doll.brows==="彎眉"?.011:.008)+(EP.lift||0);
    const thick=doll.brows==="粗眉"?.0086:.0066;
    const browRot=s*((EP.angry||0)*.30-(EP.sad||0)*.26);
    drawAt(ex,.036+(EP.lift||0)*.6,()=>{
      x.fillStyle=browC;x.globalAlpha=.84;
      x.beginPath();
      x.moveTo(-s*.033,-.002);
      x.quadraticCurveTo(-s*.010,lift+thick*.7,s*.014,lift+thick*.45);
      x.quadraticCurveTo(s*.030,lift*.30,s*.035,-.002);
      x.quadraticCurveTo(s*.012,lift-thick*.55,-s*.012,-thick*.5);
      x.quadraticCurveTo(-s*.028,-thick*.4,-s*.033,-.002);
      x.closePath();x.fill();x.globalAlpha=1;
      x.strokeStyle=browC;x.lineWidth=.0011;x.globalAlpha=.5;
      for(let i=0;i<7;i++){
        const t=i/6,bx=-s*.026+s*t*.052;
        x.beginPath();x.moveTo(bx,-.002);
        x.lineTo(bx+s*.004,lift*(1-Math.abs(t-.45))+thick*.35);x.stroke();
      }
      x.globalAlpha=1;
    },browRot);
  });

  /* ---- 鼻子：只畫小鼻尖與鼻孔，不畫長鼻樑線 ---- */
  const nw=doll.nose==="小巧"?.74:doll.nose==="圓潤"?1.26:1;
  const tall=doll.nose==="高挺";
  if(tall)drawAt(0,-.040,()=>{                        /* 高挺：僅一道短而淡的鼻樑光 */
    x.strokeStyle="rgba(255,255,255,.34)";x.lineWidth=.0036;
    x.beginPath();x.moveTo(0,.020);x.quadraticCurveTo(.001,.002,0,-.014);x.stroke();
    x.strokeStyle="rgba(150,95,72,.20)";x.lineWidth=.0020;
    [-1,1].forEach(s=>{x.beginPath();x.moveTo(s*.0068*nw,.016);
      x.quadraticCurveTo(s*.0090*nw,-.002,s*.0108*nw,-.018);x.stroke();});
  });
  drawAt(0,-.066,()=>{
    soft(0,.004,.011,.008,"#ffffff",.34);             /* 鼻尖高光 */
    x.strokeStyle="rgba(140,88,66,.42)";x.lineWidth=.0021;
    x.beginPath();                                    /* 鼻翼下緣小弧 */
    x.moveTo(-.0128*nw,-.004);
    x.quadraticCurveTo(-.0075*nw,-.0115,0,-.0105);
    x.quadraticCurveTo(.0075*nw,-.0115,.0128*nw,-.004);
    x.stroke();
    x.fillStyle="rgba(96,56,42,.40)";                 /* 鼻孔小點 */
    [-1,1].forEach(s=>{
      x.beginPath();x.ellipse(s*.0064*nw,-.0072,.0027*nw,.0019,0,0,7);x.fill();
    });
    soft(0,-.016,.013,.006,skinDD,.16);              /* 鼻下淡影 */
  });

  /* ---- 嘴唇 ---- */
  const lip=hexOK(doll.lipColor,"#b5654d");
  const lipD=shade(lip,-30),lipL=shade(lip,30);
  const my=-.118;
  if(EP.mouth==="laugh"||(!doll.expression&&doll.mouth==="大笑")){
    drawAt(0,my,()=>{
      x.fillStyle="#74302e";
      x.beginPath();
      x.moveTo(-.034,.006);x.quadraticCurveTo(0,.014,.034,.006);
      x.quadraticCurveTo(.029,-.026,0,-.029);
      x.quadraticCurveTo(-.029,-.026,-.034,.006);x.closePath();x.fill();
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
  }else if(EP.mouth==="pout"||(!doll.expression&&doll.mouth==="嘟嘴")){
    drawAt(0,my,()=>{
      const g=x.createRadialGradient(-.004,.005,.002,0,0,.018);
      g.addColorStop(0,lipL);g.addColorStop(.6,lip);g.addColorStop(1,lipD);
      x.fillStyle=g;
      x.beginPath();x.ellipse(0,0,.0175,.0130,0,0,7);x.fill();
      x.fillStyle=lipD;
      x.beginPath();x.ellipse(0,0,.0055,.0038,0,0,7);x.fill();
      x.fillStyle="rgba(255,255,255,.5)";
      x.beginPath();x.ellipse(-.005,.006,.004,.0022,-.5,0,7);x.fill();
    });
  }else if(EP.mouth==="o"||EP.mouth==="yawn"){
    drawAt(0,my,()=>{
      const ry=EP.mouth==="yawn"?.017:.013;
      x.fillStyle="#74302e";x.beginPath();x.ellipse(0,-.004,.0115,ry,0,0,7);x.fill();
      x.fillStyle="#cf7373";x.beginPath();x.ellipse(0,-.004-ry*.45,.007,ry*.38,0,0,7);x.fill();
      x.strokeStyle=lipD;x.lineWidth=.0032;
      x.beginPath();x.ellipse(0,-.004,.0125,ry+.0015,0,0,7);x.stroke();
    });
  }else if(EP.mouth==="sad"||EP.mouth==="cry"){
    drawAt(0,my,()=>{
      if(EP.mouth==="cry"){
        x.fillStyle="#74302e";x.beginPath();
        x.moveTo(-.024,-.002);x.quadraticCurveTo(0,.010,.024,-.002);
        x.quadraticCurveTo(.018,-.024,0,-.026);
        x.quadraticCurveTo(-.018,-.024,-.024,-.002);x.closePath();x.fill();
        x.fillStyle="#cf7373";x.beginPath();x.ellipse(0,-.018,.011,.005,0,0,7);x.fill();
      }
      x.strokeStyle=lipD;x.lineWidth=.0042;
      x.beginPath();x.moveTo(-.026,-.008);
      x.quadraticCurveTo(0,.006,.026,-.008);x.stroke(); /* 下彎嘴 */
      x.fillStyle=lip;x.globalAlpha=.75;
      x.beginPath();x.ellipse(0,-.013,.018,.0055,0,0,7);x.fill();x.globalAlpha=1;
    });
  }else if(EP.mouth==="tongue"){
    drawAt(0,my,()=>{
      x.strokeStyle=lipD;x.lineWidth=.004;
      x.beginPath();x.moveTo(-.030,.004);x.quadraticCurveTo(0,-.006,.030,.004);x.stroke();
      const g=x.createLinearGradient(0,0,0,-.034);
      g.addColorStop(0,"#e88a9a");g.addColorStop(1,"#d96a7e");
      x.fillStyle=g;x.beginPath(); /* 吐舌 */
      x.moveTo(-.013,-.002);x.quadraticCurveTo(-.015,-.028,0,-.033);
      x.quadraticCurveTo(.015,-.028,.013,-.002);x.closePath();x.fill();
      x.strokeStyle="rgba(160,60,80,.55)";x.lineWidth=.0022;
      x.beginPath();x.moveTo(0,-.006);x.lineTo(0,-.027);x.stroke();
      x.fillStyle="rgba(255,255,255,.45)";
      x.beginPath();x.ellipse(-.005,-.012,.0035,.007,.2,0,7);x.fill();
    });
  }else if(EP.mouth==="smirk"||EP.mouth==="flat"||EP.mouth==="small"){
    drawAt(0,my,()=>{
      x.strokeStyle=lipD;x.lineWidth=.0042;
      x.beginPath();
      if(EP.mouth==="smirk"){x.moveTo(-.026,-.002);x.quadraticCurveTo(.006,-.007,.030,.007)}
      else if(EP.mouth==="small"){x.moveTo(-.015,.001);x.quadraticCurveTo(0,-.005,.015,.001)}
      else{x.moveTo(-.027,0);x.quadraticCurveTo(0,-.0025,.027,0)}
      x.stroke();
      x.fillStyle=lip;x.globalAlpha=.8;
      x.beginPath();x.ellipse(0,-.0085,EP.mouth==="small"?.013:.020,.005,0,0,7);
      x.fill();x.globalAlpha=1;
    });
  }else{
    const W=.038;
    const smile=EP.mouth==="gentle"?.003:.0055;
    drawAt(0,my,()=>{
      /* 下唇 */
      let g=x.createLinearGradient(0,0,0,-.016);
      g.addColorStop(0,lip);g.addColorStop(.55,shade(lip,10));g.addColorStop(1,lipD);
      x.fillStyle=g;
      x.beginPath();
      x.moveTo(-W,smile);
      x.quadraticCurveTo(-W*.45,-.002,0,-.0015);
      x.quadraticCurveTo(W*.45,-.002,W,smile);
      x.quadraticCurveTo(W*.55,-.0205,0,-.0215);
      x.quadraticCurveTo(-W*.55,-.0205,-W,smile);
      x.closePath();x.fill();
      /* 上唇（唇峰） */
      g=x.createLinearGradient(0,.011,0,0);
      g.addColorStop(0,shade(lip,6));g.addColorStop(1,lipD);
      x.fillStyle=g;
      x.beginPath();
      x.moveTo(-W,smile);
      x.quadraticCurveTo(-W*.62,.0128,-W*.28,.0120);
      x.quadraticCurveTo(-W*.12,.0054,0,.0080);
      x.quadraticCurveTo(W*.12,.0054,W*.28,.0098);
      x.quadraticCurveTo(W*.62,.0128,W,smile);
      x.quadraticCurveTo(W*.45,-.0022,0,-.0018);
      x.quadraticCurveTo(-W*.45,-.0022,-W,smile);
      x.closePath();x.fill();
      /* 口線與高光 */
      x.strokeStyle=shade(lip,-42);x.lineWidth=.002;
      x.beginPath();x.moveTo(-W,smile);
      x.quadraticCurveTo(0,-.0032,W,smile);x.stroke();
      x.fillStyle="rgba(255,255,255,.42)";
      x.beginPath();x.ellipse(0,-.0125,W*.38,.0038,0,0,7);x.fill();
      x.strokeStyle="rgba(150,95,72,.30)";x.lineWidth=.0024;
      x.beginPath();x.moveTo(-.013,-.025);
      x.quadraticCurveTo(0,-.0285,.013,-.025);x.stroke();
    });
  }

  /* ---- 表情特效：淚珠/愛心/星光/睏意 ---- */
  if(EP.tear)[-1,1].forEach(s=>{
    drawAt(s*.056,-.040,()=>{
      x.fillStyle=`rgba(120,180,230,${.55*EP.tear+.2})`;
      x.beginPath(); /* 淚珠 */
      x.moveTo(0,.016);x.quadraticCurveTo(.009,-.002,.007,-.012);
      x.quadraticCurveTo(.004,-.020,0,-.020);
      x.quadraticCurveTo(-.004,-.020,-.007,-.012);
      x.quadraticCurveTo(-.009,-.002,0,.016);x.fill();
      x.fillStyle="rgba(255,255,255,.8)";
      x.beginPath();x.arc(-.0025,-.010,.002,0,7);x.fill();
      x.strokeStyle=`rgba(120,180,230,${.35*EP.tear})`;x.lineWidth=.004;
      x.beginPath();x.moveTo(s*.004,.014);x.quadraticCurveTo(s*.008,-.010,s*.006,-.034);x.stroke();
    });
  });
  if(EP.heart)[-1,1].forEach(s=>{
    drawAt(s*.108,-.018,()=>{
      x.fillStyle=`rgba(231,84,128,${.5*EP.heart+.25})`;
      const hr=.011;x.beginPath();
      x.moveTo(0,-hr*.9);
      x.bezierCurveTo(-hr*1.3,0,-hr*.7,hr,0,hr*.45);
      x.bezierCurveTo(hr*.7,hr,hr*1.3,0,0,-hr*.9);x.fill();
    });
  });
  if(EP.sparkle)[[-1,.104,.030],[1,.112,-.026]].forEach(([s,ax,ay])=>{
    drawAt(s*ax,ay,()=>{
      x.fillStyle=`rgba(242,201,76,${.55*EP.sparkle+.3})`;
      x.beginPath();
      for(let k=0;k<8;k++){
        const a=k*Math.PI/4,r2=k%2?.004:.013;
        const px2=Math.cos(a)*r2,py2=Math.sin(a)*r2;
        k===0?x.moveTo(px2,py2):x.lineTo(px2,py2);
      }
      x.closePath();x.fill();
    });
  });
  if(EP.zzz)drawAt(.105,.075,()=>{
    x.fillStyle="rgba(110,130,180,.85)";
    x.font="bold .034px sans-serif";x.textAlign="center";
    x.save();x.scale(1,-1);x.fillText("Z",0,.012);x.restore();
  });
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
    paintStroke([[-.010,.078],[.028,.070],[.066,.056]],.0048,.72);
    paintStroke([[.052,-.040],[.088,-.056],[.112,-.076]],.0058,.78);
    paintStroke([[.046,-.060],[.080,-.076],[.102,-.094]],.0042,.68);
  }else if(fp==="圖騰"){
    [-1,1].forEach(s=>{
      paintStroke([[s*.018,.096],[s*.052,.088],[s*.082,.068]],.0055,.8);
      paintStroke([[s*.030,.076],[s*.060,.068],[s*.086,.052]],.0042,.75);
      paintStroke([[s*.070,-.030],[s*.100,-.052],[s*.112,-.086]],.0055,.8);
      paintDot(s*.058,.104,.0065);
      paintDot(s*.104,-.018,.0055);
    });
    paintStroke([[0,.112],[0,.086]],.005,.8);
    paintDot(0,.072,.006);
    paintStroke([[-.016,-.172],[0,-.179],[.016,-.172]],.0038,.75);
  }else if(fp==="眼罩紋"){
    /* 眼周帶紋：上下兩道弧線＋鼻樑連接，不遮住眼睛 */
    [-1,1].forEach(s=>{
      paintStroke([[s*.012,.072],[s*.052,.084],[s*.094,.070],[s*.118,.040]],.0075,.82);
      paintStroke([[s*.016,-.014],[s*.056,-.026],[s*.096,-.016],[s*.116,.008]],.0065,.82);
      paintStroke([[s*.118,.040],[s*.124,.022],[s*.116,.008]],.006,.82);
    });
    paintStroke([[0,.080],[0,.044]],.0055,.82);
    paintStroke([[0,-.006],[0,-.028]],.005,.82);
  }else if(fp==="戰紋"){
    for(let i=0;i<3;i++){
      const o=i*.020;
      paintStroke([[.038+o,-.020],[.072+o,-.058],[.096+o,-.104]],.0052,.8);
    }
    paintStroke([[-.070,.078],[-.030,.088],[.010,.084]],.0055,.8);
    paintDot(-.104,-.070,.006);
    paintStroke([[-.020,-.170],[0,-.177],[.020,-.170]],.0042,.8);
  }

  /* ---- 疤痕 ---- */
  const scarC="#c98a7a",scarD="#a96a5c";
  const scarLine=(pts)=>{
    x.save();x.lineCap="round";
    const px=pts.map(p=>P(p[0],p[1]));
    const [,,sx,sy]=P(pts[0][0],pts[0][1]);
    x.strokeStyle=scarC;x.lineWidth=.0032*Math.min(sx,sy)*1.3;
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
  else if(doll.scar==="額頭")scarLine([[-.055,.080],[-.018,.090],[.022,.086]]);
  else if(doll.scar==="下巴")scarLine([[.018,-.178],[.034,-.198],[.040,-.212]]);

  const tex=new THREE.CanvasTexture(c);
  tex.anisotropy=8;tex.encoding=THREE.sRGBEncoding;
  return tex;
}
/* 立體鼻樑＋耳（不凸眼：眼睛全靠紋理） */
function buildFaceGeom(faceW){
  const g=new THREE.Group(),skin=skinMat();
  const nw=doll.nose==="小巧"?.74:doll.nose==="圓潤"?1.26:1;
  /* 小鼻尖（設計座標：頭中心 3.16，鼻尖約 3.10） */
  g.add(ellipsoid(.0115*nw,.0095,.0115,skin,0,3.098,.150,22));
  [-1,1].forEach(s=>{
    if(doll.ears==="精靈耳"){
      /* 長尖精靈耳：向外上方斜伸、漸細收尖（原創造型） */
      g.add(lock([V(s*.128*faceW,3.128,-.012),V(s*.185*faceW,3.178,-.020),
        V(s*.245*faceW,3.238,-.032),V(s*.302*faceW,3.292,-.044)],
        .030,.0035,skin,.42));
      g.add(lock([V(s*.142*faceW,3.140,.004),V(s*.198*faceW,3.190,-.004),
        V(s*.252*faceW,3.244,-.016)],.016,.003,
        solidMat(shade(hexOK(doll.skin,"#f3cfae"),-14),.6),.35)); /* 內耳 */
      g.add(ellipsoid(.020,.026,.016,skin,s*.140*faceW,3.138,-.008,20));
    }else{
      const ear=ellipsoid(.013,.030,.020,skin,s*.150*faceW,3.150,-.006,26);
      ear.rotation.z=s*.05;g.add(ear);
      g.add(ellipsoid(.007,.016,.010,solidMat(shade(hexOK(doll.skin,"#f3cfae"),-18),.65),
        s*.159*faceW,3.150,.001,18));
    }
  });
  return g;
}
function hairTexture(){
  const key="hairSolid|"+effectiveHairColor();
  if(D3.texCache[key])return D3.texCache[key];
  const c=document.createElement("canvas");c.width=256;c.height=512;
  const x=c.getContext("2d");
  x.fillStyle=shade(effectiveHairColor(),-3);x.fillRect(0,0,256,512);
  for(let i=0;i<300;i++){
    const sx=Math.random()*256,drift=(Math.random()-.5)*30;
    x.strokeStyle=shade(effectiveHairColor(),[-16,-8,0,7,13][i%5]);
    x.globalAlpha=.07+Math.random()*.15;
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
  return new THREE.MeshPhysicalMaterial({map:t,roughness:.46,metalness:0,
    clearcoat:.28,clearcoatRoughness:.5,envMapIntensity:.55,side:THREE.DoubleSide});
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
    new THREE.SphereGeometry(1,52,34,0,Math.PI*2,0,thetaLen||1.54),mat);
  const k=scaleMul||1;
  cap.scale.set(.168*faceW*k,.238*k,.178*k);
  cap.position.set(0,3.182,-.016);
  cap.rotation.x=tilt==null?-.42:tilt;
  cap.castShadow=true;return cap;
}
function sideFringe(mat,dir){
  /* 側掃瀏海：多束漸細髮束由頭頂掃向一側，髮尾參差 wispy 停在眉上，
     覆蓋額頭上段，不形成斜帶/橫帶（設計座標頭中心 3.16、眉約 3.19） */
  const g=new THREE.Group(),d=dir||1;
  const N=11,stag=[.004,.014,-.004,.010,-.008,.006,-.010,.012,-.002,.008,-.006];
  for(let i=0;i<N;i++){
    const a=-1+2*i/(N-1);                            /* -1 左 .. 1 右 */
    const tipY=3.260-a*d*.027+stag[i]-Math.abs(a)*.012;
    g.add(lock([
      V(a*.076-d*.014,3.414-Math.abs(a)*.020,.080),
      V(a*.120+d*.012,3.350,.152),
      V(a*.136+d*.028,(3.350+tipY)/2,.168),
      V(a*.140+d*.046,tipY,.166)],.021,.004,mat,.40));
  }
  for(let i=0;i<7;i++){                              /* 第二層短碎髮，增加蓬鬆 */
    const a=-.88+1.76*i/6;
    g.add(lock([
      V(a*.068,3.424-Math.abs(a)*.016,.064),
      V(a*.110+d*.016,3.370,.140),
      V(a*.128+d*.030,3.308-a*d*.014+(i%2)*.008,.160)],.021,.005,mat,.42));
  }
  [-1,1].forEach(s=>{                                /* 鬢角小束，銜接側髮 */
    g.add(lock([V(s*.140,3.338,.084),V(s*.160,3.260,.072),V(s*.164,3.196,.054)],
      .018,.0045,mat,.55));
  });
  return g;
}
function straightFringe(mat){
  /* 齊瀏海：分束垂落、髮尾參差停在眉上，覆蓋額頭上段 */
  const g=new THREE.Group();
  const panel=hairPanel(.168,.174,.085,3.352,-.95,1.90,mat,.002,1.02,.94);
  panel.rotation.x=.10;g.add(panel);
  for(let i=0;i<8;i++){
    const t=i/7,a=-.95+t*1.90;
    const sx=Math.sin(a)*.162,sz=Math.cos(a)*.160;
    const tipY=3.262+Math.sin(i*2.3)*.005-Math.abs(t-.5)*.014;
    g.add(lock([V(sx*.80,3.398,sz*.82),V(sx,3.332,sz*1.03),V(sx*1.02,tipY,sz*1.04)],
      .028,.010,mat,.50));
  }
  return g;
}
function sideLocks(g,mat,len,front){
  /* 側髮：細束在顴骨後方垂落、向外微波浪，主體在肩後；
     前束較短且左右參差，停在胸前上方，不做兩片髮簾 */
  [-1,1].forEach(s=>{
    g.add(lock([V(s*.150,3.330,-.010),V(s*.186,3.060,-.062),
      V(s*.198,3.060-len*.50,-.078),V(s*.188,3.060-len,-.066)],.023,.005,mat,.66));
    g.add(lock([V(s*.142,3.300,-.052),V(s*.172,3.040,-.096),
      V(s*.184,3.040-len*.55,-.108),V(s*.176,3.040-len*.94,-.098)],.019,.0045,mat,.66));
    if(front){
      const fl=len*(s>0?.54:.46);                    /* 左右長短參差，停在胸前上方 */
      g.add(lock([V(s*.134,3.262,.058),V(s*.172,3.020,.026),
        V(s*.192,3.020-fl*.55,.030),V(s*.186,3.020-fl,.020)],.0135,.0035,mat,.62));
    }
  });
}
function backLocks(g,mat,len,n){
  for(let i=0;i<(n||7);i++){
    const t=((n||7)===1?.5:i/((n||7)-1)),a=Math.PI+(t-.5)*1.72;
    const sx=Math.sin(a)*.158,sz=Math.cos(a)*.168;
    const sway=Math.sin(i*2.7)*.024;
    const llen=len*(0.92+0.14*Math.abs(Math.sin(i*1.7)));
    g.add(lock([V(sx,3.325,sz-.01),V(sx*1.14+sway,3.020,sz*1.10-.035),
      V(sx*1.18-sway,3.020-llen*.55,sz*1.08-.048),
      V(sx*1.10+sway,3.020-llen,sz*1.06-.058)],.041,.010,mat,.70));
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
    {const bp=hairPanel(.172,.188,1.34,2.60,Math.PI-.98,1.96,mat,.055,1.04,.94);bp.position.z=-.052;g.add(bp)}
    backLocks(g,matFine,1.14,9);
    sideLocks(g,matFine,.88,true);
    [-1,1].forEach(sd=>{ /* 飄逸細髮絲 */
      g.add(lock([V(sd*.150,3.30,-.06),V(sd*.215,2.95,-.10),
        V(sd*.230,2.55,-.09),V(sd*.205,2.18,-.06)],.012,.003,matFine,.6));
      g.add(lock([V(sd*.120,3.34,-.10),V(sd*.185,2.98,-.15),
        V(sd*.195,2.60,-.14),V(sd*.175,2.30,-.11)],.010,.0025,matFine,.6));
    });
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
    g.add(hairPanel(.178,.194,.52,3.04,Math.PI-1.08,2.16,mat,.02,1.02,.92));
    sideLocks(g,matFine,.42,false);
    braidChain(g,matFine,[V(.10,3.28,-.13),V(.185,3.02,-.06),V(.205,2.74,.035),
      V(.198,2.48,.070)],.042);
  }else if(style==="丸子頭"){
    g.add(sideFringe(matFine,1));
    sideLocks(g,matFine,.34,false);
    const bun=ellipsoid(.082,.072,.082,mat,0,3.452,-.045,32);
    g.add(bun);
    for(let i=0;i<5;i++){
      const a=i/5*Math.PI*2;
      g.add(lock([V(Math.cos(a)*.066,3.437+Math.sin(a)*.046,-.045+Math.sin(a)*.046),
        V(Math.cos(a+.9)*.070,3.477,-.045+Math.cos(a)*.046)],.024,.011,matFine,.7));
    }
    const pin=curveTube([V(-.125,3.467,-.05),V(0,3.487,-.055),V(.125,3.467,-.05)],
      .007,leatherMat("#8a5a34",.55),16);
    g.add(pin);
    g.add(ellipsoid(.016,.020,.012,solidMat("#c96a4a",.45),.130,3.467,-.05,14));
  }else if(style==="短髮"){
    g.add(sideFringe(matFine,1));
    g.add(hairPanel(.176,.188,.40,3.10,Math.PI-1.24,2.48,mat,.018,1.02,.93));
    sideLocks(g,matFine,.34,false);
    backLocks(g,matFine,.36,5);
  }else if(style==="刺蝟頭"){
    for(let i=0;i<30;i++){
      const a=(i/30)*Math.PI*2,row=i%3;
      const rr=.055+row*.052;
      const base=V(Math.sin(a)*rr,3.345-row*.045,Math.cos(a)*rr-.02);
      const tip=V(Math.sin(a)*(rr+.080),3.465-row*.070,Math.cos(a)*(rr+.080)-.03);
      g.add(lock([base,base.clone().lerp(tip,.55),tip],.034,.006,matFine,.8));
    }
    g.add(hairPanel(.174,.184,.26,3.16,Math.PI-1.2,2.4,mat,.012,1.02,.93));
  }else if(style==="狼尾"){
    g.add(sideFringe(matFine,1));
    g.add(hairPanel(.177,.190,.34,3.12,Math.PI-1.20,2.4,mat,.016,1.02,.93));
    /* 後頸狼尾：中間一束垂到肩胛 */
    g.add(hairPanel(.146,.116,.62,2.86,Math.PI-.68,1.36,mat,.04,1.0,.9));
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
    {const bp=hairPanel(.176,.180,1.22,2.66,Math.PI-.96,1.92,mat,.038,1.02,.92);bp.position.z=-.050;g.add(bp)}
    backLocks(g,matFine,1.04,7);
    [-1,1].forEach(s=>{ /* 臉頰旁公主切：齊長髮束 */
      const panel=hairPanel(.172,.178,.38,3.07,s>0?.82:-.82-.98,.98,matFine,.002,1.01,.93);
      g.add(panel);
      g.add(lock([V(s*.144,3.30,.062),V(s*.170,3.08,.076),V(s*.172,2.90,.072)],
        .034,.026,matFine,.60));
    });
  }else if(style==="鮑伯"){
    g.add(sideFringe(matFine,1));
    g.add(hairPanel(.177,.194,.46,3.05,Math.PI-1.30,2.60,mat,.008,1.02,.93));
    sideLocks(g,matFine,.40,false);
  }else if(style==="雙辮"){
    g.add(straightFringe(matFine));
    g.add(hairPanel(.178,.192,.44,3.08,Math.PI-1.10,2.20,mat,.016,1.02,.92));
    [-1,1].forEach(s=>{
      braidChain(g,matFine,[V(s*.148,3.22,.01),V(s*.198,2.97,.04),
        V(s*.210,2.68,.062),V(s*.202,2.44,.058)],.040);
    });
  }else if(style==="側分"){
    g.add(sideFringe(matFine,1));
    g.add(hairPanel(.178,.190,.86,2.87,Math.PI-1.08,2.16,mat,.028,1.02,.92));
    backLocks(g,matFine,.72,7);
    sideLocks(g,matFine,.56,true);
  }else{ /* 未知髮型：以長髮呈現，不讓舊資料壞掉 */
    g.add(sideFringe(matFine,1));
    {const bp=hairPanel(.172,.188,1.34,2.60,Math.PI-.98,1.96,mat,.055,1.04,.94);bp.position.z=-.052;g.add(bp)}
    backLocks(g,matFine,1.14,9);
    sideLocks(g,matFine,.88,true);
    [-1,1].forEach(sd=>{ /* 飄逸細髮絲 */
      g.add(lock([V(sd*.150,3.30,-.06),V(sd*.215,2.95,-.10),
        V(sd*.230,2.55,-.09),V(sd*.205,2.18,-.06)],.012,.003,matFine,.6));
      g.add(lock([V(sd*.120,3.34,-.10),V(sd*.185,2.98,-.15),
        V(sd*.195,2.60,-.14),V(sd*.175,2.30,-.11)],.010,.0025,matFine,.6));
    });
  }
  return g;
}

/* ---------- 頭飾（原創） ---------- */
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
const ARM={sh:s=>V(s*.235*bf()*sf(),2.64,0),
  el:s=>V(s*.345*bf()*(.55+.45*sf()),2.19,.012),
  wr:s=>V(s*.382*bf()*(.65+.35*sf()),1.79,.040)};
const LEG={hip:s=>V(s*.098*bf()*hf(),1.58,0),
  knee:s=>V(s*.096*bf()*(.6+.4*hf()),.84,.008),
  ankle:s=>V(s*.090*bf()*(.7+.3*hf()),.17,0)};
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
  /* 原創白金幻想打底裝：浮雕馬甲＋肩甲＋蕾絲裙＋長靴＋頸環寶石。
     穿上對應類別服裝時自動隱藏該部位，避免穿模。 */
  const g=new THREE.Group(),b=bf();
  const wornItems=wornIds.map(itemById).filter(Boolean);
  const wornCats=new Set(wornItems.map(i=>i.category));
  const topWorn=wornCats.has("上衣")||wornCats.has("洋裝/連身")||wornCats.has("外套")||wornCats.has("運動裝備");
  const bottomWorn=wornCats.has("下著")||wornCats.has("洋裝/連身");
  const pantsWorn=wornItems.some(i=>i.category==="下著"&&!/裙/.test(i.name||""));
  const shoesWorn=wornCats.has("鞋子");
  const ivory=ivoryMat(),gold=goldMat();
  const gem=new THREE.MeshPhysicalMaterial({color:lin("#3fa7a0"),roughness:.12,
    metalness:0,clearcoat:1,envMapIntensity:1.4,emissive:lin("#1d5a56"),
    emissiveIntensity:.35});
  const pearl=new THREE.MeshPhysicalMaterial({color:lin("#fdf6ec"),roughness:.25,
    clearcoat:.8,envMapIntensity:.9});
  if(!topWorn){
    /* 浮雕馬甲（胸寬≈.48、腰≈.38） */
    g.add(shell([[.192*b,2.02],[.182*b,2.12],[.202*b,2.24],[.228*b,2.36],
      [.222*b,2.48],[.198*b,2.58],[.152*b,2.66]],ivory,{sx:1.12,sz:.76,fold:.005}));
    g.add(hemRing(2.655,.154*b,gold,1.12,.76,.002));      /* 金領口 */
    g.add(hemRing(2.045,.194*b,gold,1.12,.76,.002));      /* 金腰線 */
    [-1,1].forEach(s=>{                                    /* 前襟金色捲草飾線 */
      g.add(curveTube([V(s*.018*b,2.62,.128*b),V(s*.075*b,2.50,.152*b),
        V(s*.098*b,2.34,.158*b),V(s*.070*b,2.18,.140*b),V(s*.020*b,2.07,.128*b)],
        .006,gold,28));
      g.add(curveTube([V(s*.130*b,2.56,.108*b),V(s*.150*b,2.38,.122*b),
        V(s*.128*b,2.20,.108*b)],.0045,gold,20));
      g.add(ellipsoid(.009,.009,.007,pearl,s*.075*b,2.50,.160*b,12));
    });
    const frame=new THREE.Mesh(new THREE.TorusGeometry(.027,.007,10,28),gold);
    frame.position.set(0,2.50,.158*b);frame.castShadow=true;g.add(frame);
    g.add(ellipsoid(.019,.026,.012,gem,0,2.50,.160*b,20)); /* 胸前寶石 */
    /* 肩甲：金白雙層 */
    [-1,1].forEach(s=>{
      const sx2=s*.242*b*sf();
      const lower=ellipsoid(.098,.044,.090,gold,sx2,2.678,0,30);
      lower.rotation.z=s*-.32;g.add(lower);
      const upper=ellipsoid(.084,.038,.080,ivory,sx2-s*.008,2.712,0,30);
      upper.rotation.z=s*-.30;g.add(upper);
      g.add(lock([V(sx2+s*.055,2.665,.01),V(sx2+s*.115,2.615,.005),
        V(sx2+s*.140,2.565,0)],.020,.004,gold,.6));        /* 肩甲尖角 */
      g.add(ellipsoid(.013,.013,.010,gem,sx2,2.730,.052,14));
      const sh=ARM.sh(s),el=ARM.el(s);
      g.add(cuffRing(sh.clone().lerp(el,.38),.056,gold,el.clone().sub(sh),.010)); /* 臂環 */
    });
    /* 頸環＋墜飾 */
    const choker=new THREE.Mesh(new THREE.TorusGeometry(.061,.0105,12,40),gold);
    choker.position.y=2.758;choker.rotation.x=Math.PI/2;
    choker.scale.set(1,.90,1);choker.castShadow=true;g.add(choker);
    g.add(ellipsoid(.013,.018,.009,gem,0,2.728,.056,16));
  }
  if(!bottomWorn){
    /* 蕾絲層次裙＋前圍裙片 */
    g.add(shell([[.192*b,2.04],[.238*b,1.84],[.318*b,1.62],[.378*b,1.44]],
      ivory,{sx:1.08,sz:.85,fold:.055}));
    g.add(shell([[.200*b,2.02],[.262*b,1.80],[.332*b,1.58]],
      ivory,{sx:1.08,sz:.86,fold:.04,phiStart:-.82,phiLength:1.64}));
    g.add(hemRing(1.452,.374*b,gold,1.08,.85,.012));      /* 金裙襬 */
    for(let i=0;i<28;i++){                                 /* 蕾絲扇貝邊 */
      const a=i/28*Math.PI*2;
      g.add(ellipsoid(.020,.013,.016,i%2?pearl:ivory,
        Math.cos(a)*.380*b*1.08*hf(),1.438+Math.sin(a*7)*.008,
        Math.sin(a)*.380*b*.85,12));
    }
    g.add(shell([[.196*b,1.985],[.194*b,2.065]],gold,{sx:1.12,sz:.77,fold:.003}));
    g.add(ellipsoid(.020,.020,.012,gem,0,2.025,.152*b,16)); /* 腰帶寶石 */
    [-1,1].forEach(s=>{                                    /* 裙側金鏈墜 */
      g.add(curveTube([V(s*.190*b*hf(),2.00,.055),V(s*.235*b*hf(),1.86,.085),
        V(s*.250*b*hf(),1.74,.070)],.0045,gold,16));
      g.add(ellipsoid(.011,.015,.008,gem,s*.250*b*hf(),1.715,.070,12));
    });
  }
  if(!shoesWorn){
    /* 白金長靴（穿長褲時只露靴面、穿鞋時全隱藏） */
    [-1,1].forEach(s=>{
      const ankle=LEG.ankle(s),x=ankle.x;
      if(!pantsWorn){
        g.add(clothTube(V(x,.10,0),V(x,.60,.002),.053*lf(),.067*lf(),ivory,.012));
        g.add(cuffRing(V(x,.605,.002),.069*lf(),gold,V(0,1,0),.013));
        g.add(curveTube([V(x,.58,.058*lf()),V(x,.38,.050*lf()),V(x,.16,.046*lf())],
          .005,gold,16));                                  /* 靴筒金線 */
        g.add(ellipsoid(.012,.016,.009,gem,x,.545,.062*lf(),12));
      }
      g.add(ellipsoid(.053,.040,.126,ivory,x,.052,.040,28));
      g.add(ellipsoid(.045,.030,.054,gold,x,.044,.124,24)); /* 金靴尖 */
      const heel=new THREE.Mesh(new THREE.CylinderGeometry(.011,.016,.075,14),gold);
      heel.position.set(x,.037,-.048);heel.castShadow=true;g.add(heel);
      g.add(ellipsoid(.056,.013,.136,gold,x,.012,.042,28)); /* 金鞋底 */
    });
  }
  return g;
}
function buildBody(){
  normalizeDoll();
  const g=new THREE.Group(),b=bf();
  const skin=skinMat();
  /* 軀幹：胸寬≈.49、腰≈.39、臀≈.47（半徑×sx×2） */
  g.add(shell([[.015,1.42],[.146*b,1.50],[.194*b,1.62],[.202*b,1.74],
    [.184*b,1.90],[.164*b,2.02],[.172*b,2.16],[.206*b,2.30],[.214*b,2.40],
    [.202*b,2.52],[.168*b,2.63],[.082,2.74]],skin,{sx:1.12,sz:.72,fold:.003}));
  [-1,1].forEach(s=>{
    g.add(ellipsoid(.068*b,.064,.044*Math.min(1,b),skin,s*.078*b,2.34,.098*Math.min(1,b),32)); // 胸
    g.add(ellipsoid(.095*b*hf(),.120,.070*Math.min(1,b),skin,s*.090*b*hf(),1.68,-.058*Math.min(1,b),32)); // 臀
    g.add(ellipsoid(.054,.070,.058,skin,s*.238*b*sf(),2.645,0,30));  // 三角肌（肩寬滑桿）
    g.add(ellipsoid(.068*b,.105,.040,skin,s*.092*b,2.40,-.098,26));  // 肩胛
  });
  g.add(ellipsoid(.158*b*sf(),.042,.084,skin,0,2.712,-.012,30));      // 斜方肌斜坡
  g.add(buildBaseOutfit());
  /* 脖子 r≈.055、可見段≈.09（下巴 2.86 至斜方肌/領口約 2.76） */
  g.add(limb(V(0,2.64,0),V(0,2.93,.004),.058,.052,skin,0));
  /* 頭：顴骨微隆、下顎收窄（依臉型調整） */
  const faceW=doll.faceShape==="圓臉"?1.08:doll.faceShape==="瓜子臉"?.94:
    doll.faceShape==="方臉"?1.02:1.0;
  const jawK=doll.faceShape==="瓜子臉"?.42:doll.faceShape==="方臉"?.14:
    doll.faceShape==="圓臉"?.22:.38;
  const headGeo=new THREE.SphereGeometry(1,64,48);
  const hp=headGeo.attributes.position;
  for(let i=0;i<hp.count;i++){
    let px=hp.getX(i),py=hp.getY(i),pz=hp.getZ(i);
    const jaw=py<-0.12?1-(-py-0.12)*jawK:1;
    const cheek=1+Math.exp(-Math.pow((py+0.06)*3.6,2))*.052;
    const brow=py>0.38?1-(py-0.38)*.10:1;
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
  /* 手臂：上臂 r≈.058、前臂 r≈.045，漸細不分節＋手掌手指 */
  const armR=.062*Math.min(1.25,b);
  [-1,1].forEach(s=>{
    const sh=ARM.sh(s),el=ARM.el(s),wr=ARM.wr(s);
    g.add(limb(sh,el,armR,armR*.81,skin,.12));
    g.add(limb(el,wr,armR*.74,armR*.56,skin,.12));
    const palm=ellipsoid(.040,.075,.021,skin,wr.x+s*.008,1.705,.048,26);
    palm.rotation.z=s*.08;g.add(palm);
    const fingerLen=[.070,.084,.078,.058];
    for(let f=0;f<4;f++){
      const fx=wr.x+s*.008+(f-1.5)*.017;
      g.add(limb(V(fx,1.642,.050),V(fx+(f-1.5)*.003,1.642-fingerLen[f]*.55,.054),
        .010,.0088,skin,0));
      g.add(limb(V(fx+(f-1.5)*.003,1.642-fingerLen[f]*.55,.054),
        V(fx+(f-1.5)*.005,1.642-fingerLen[f],.045),.0088,.007,skin,0));
    }
    g.add(limb(V(wr.x-s*.024,1.728,.056),V(wr.x-s*.042,1.660,.066),.010,.008,skin,0));
  });
  /* 腿：大腿 r≈.095→膝 .062、小腿 r≈.060→踝 .034＋腳掌（長≈.26）腳趾 */
  const thighR=.084*b*lf(),calfR=.054*Math.min(1.22,b)*lf(); /* 腿圍滑桿 */
  [-1,1].forEach(s=>{
    const hip=LEG.hip(s),knee=LEG.knee(s),ankle=LEG.ankle(s);
    g.add(limb(hip,knee,thighR,.054*b*lf(),skin,.06));
    g.add(limb(knee,ankle,calfR,.032,skin,.14));
    g.add(ellipsoid(calfR*.80,.115,calfR*.64,skin,knee.x,.62,-.013,26));
    g.add(ellipsoid(.042,.046,.056,skin,ankle.x,.056,-.034,26));
    const arch=ellipsoid(.042,.033,.096,skin,ankle.x,.042,.046,26);
    arch.rotation.x=.08;g.add(arch);
    const toeR=[.018,.015,.013,.011,.009];
    for(let t=0;t<5;t++){
      g.add(ellipsoid(toeR[t],toeR[t]*.82,toeR[t]*1.5,skin,
        ankle.x+(t-2)*.019,.025,.142-Math.abs(t-1)*.007,16));
    }
  });
  return g;
}
function sleeves(mat,long,pad,item){
  if(item)mat=solidGarmentMat(item);
  const g=new THREE.Group(),b=bf(),r=(.076*Math.min(1.25,b))+(pad||0);
  [-1,1].forEach(s=>{
    const sh=V(s*.238*b*sf(),2.672,0),el=ARM.el(s),wr=ARM.wr(s);
    if(long){
      g.add(clothTube(sh,el,r,r*.84,mat,.018));
      const cuffP=el.clone().lerp(wr,.86);
      g.add(clothTube(el,cuffP,r*.84,r*.68,mat,.02));
      g.add(cuffRing(cuffP,r*.70,mat,wr.clone().sub(el)));
    }else{
      const mid=sh.clone().lerp(el,.55);
      g.add(clothTube(sh,mid,r*1.06,r*.94,mat,.03));
      g.add(cuffRing(mid,r*.97,mat,el.clone().sub(sh)));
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
    /* 曲線收腰：胸寬≈.50、腰≈.38、下襬≈.42 */
    g.add(shell([[.192*b,1.90],[.184*b,1.98],[.172*b,2.08],[.188*b,2.22],
      [.216*b,2.34],[.224*b,2.42],[.218*b,2.52],[.205*b,2.62],
      [.150*b,2.70],[.082*b,2.765]],mat,{sx:1.12,sz:.78,fold:.010}));
    g.add(hemRing(1.91,.193*b,mat,1.12,.78,.003));
    g.add(hemRing(2.760,.084*b,mat,1.12,.78,.0015));   /* 領口羅紋 */
    g.add(sleeves(mat,isLongSleeve(item),0,item));
  }else if(cat==="外套"){
    g.add(shell([[.215*b,1.68],[.220*b,1.94],[.240*b,2.24],[.248*b,2.42],
      [.225*b,2.56],[.160*b,2.64]],mat,
      {sx:1.14,sz:.80,phiStart:.40,phiLength:Math.PI*2-.80,fold:.02}));
    g.add(sleeves(mat,true,.020,item));
    [-1,1].forEach(s=>{
      g.add(curveTube([V(s*.085*b,2.60,.168),V(s*.105*b,2.18,.192),
        V(s*.120*b,1.72,.182)],.017,mat,24));
      const lapel=ellipsoid(.045,.130,.015,mat,s*.105*b,2.46,.172,24);
      lapel.rotation.set(.12,0,s*.28);g.add(lapel);
    });
  }else if(cat==="下著"){
    if(isSkirt(item)){
      g.add(shell([[.190*b,2.02],[.240*b,1.78],[.340*b,1.42],[.420*b,1.08],
        [.440*b,1.00]],mat,{sx:1.08,sz:.85,fold:.045}));
      g.add(hemRing(1.01,.435*b,mat,1.08,.85,.013));
      g.add(shell([[.192*b,1.96],[.188*b,2.05]],
        solidMat(shade(itemColor(item),-16),.85),{sx:1.13,sz:.78,fold:.006}));
    }else{
      /* 臀寬≈.46（.206×1.11×2），大腿→膝→小腿漸細 */
      g.add(shell([[.166*b,1.50],[.194*b,1.56],[.206*b,1.66],[.200*b,1.86],[.182*b,2.02]],
        mat,{sx:1.11,sz:.78,fold:.010}));
      g.add(ellipsoid(.102*b,.126,.104,mat,0,1.50,-.006,34));
      g.add(shell([[.190*b,1.99],[.186*b,2.05]],
        solidMat(shade(itemColor(item),-12),.85),{sx:1.13,sz:.78,fold:.005}));
      [-1,1].forEach(s=>{
        g.add(clothTube(LEG.hip(s),LEG.knee(s),.094*b*lf(),.066*b*lf(),solidGarmentMat(item),.02));
        const cuffP=V(LEG.ankle(s).x,.16,.003);
        g.add(clothTube(LEG.knee(s),cuffP,.064*b*lf(),.050*b*lf(),solidGarmentMat(item),.022));
        g.add(cuffRing(cuffP,.052*b*lf(),mat,V(0,-1,0)));
      });
    }
  }else if(cat==="洋裝/連身"){
    g.add(shell([[.180*b,2.00],[.188*b,2.14],[.214*b,2.30],[.224*b,2.40],
      [.214*b,2.51],[.162*b,2.60]],solidGarmentMat(item),{sx:1.13,sz:.78,fold:.014}));
    g.add(shell([[.198*b,2.04],[.255*b,1.76],[.365*b,1.34],[.445*b,.96],
      [.460*b,.88]],garmentMat(item,null,"skirt"),{sx:1.08,sz:.86,fold:.05}));
    g.add(shell([[.202*b,1.99],[.200*b,2.07]],solidMat("#e75480",.82),
      {sx:1.13,sz:.80,fold:.005}));
    [-1,1].forEach(s=>{
      const bow=ellipsoid(.045,.025,.016,solidMat("#fff0f4",.72),
        s*.042,2.03,.168*b,20);
      bow.rotation.z=s*.35;g.add(bow);
    });
    g.add(hemRing(.89,.455*b,mat,1.08,.86,.015));
    if(isLongSleeve(item))g.add(sleeves(mat,true,0,item));
    else [-1,1].forEach(s=>{
      g.add(curveTube([V(s*.115*b,2.56,.122),V(s*.132*b,2.66,.015),
        V(s*.115*b,2.56,-.112)],.016,solidGarmentMat(item),20));
    });
  }else if(cat==="內衣褲"){
    g.add(shell([[.205*b,1.50],[.220*b,1.66],[.205*b,1.84],[.185*b,1.98]],
      mat,{sx:1.13,sz:.78,fold:.01}));
    g.add(shell([[.200*b,2.16],[.220*b,2.34],[.212*b,2.48]],
      mat,{sx:1.13,sz:.78,fold:.01}));
  }else if(cat==="鞋子"){
    const heel=/高跟|跟鞋/.test(name),boot=/靴/.test(name);
    const soleMat=solidMat(heel?shade(itemColor(item),-20):"#f7f2ee",.55);
    [-1,1].forEach(s=>{
      const x=LEG.ankle(s).x;
      g.add(ellipsoid(.056,.018,.135,soleMat,x,.020,.040,30));
      g.add(ellipsoid(.052,heel?.034:.042,.118,mat,x,heel?.058:.062,.030,30));
      g.add(ellipsoid(.049,.030,.056,mat,x,.042,.122,26));
      if(!heel&&!boot&&!/樂福|皮鞋|涼鞋/.test(name)){
        for(let i=0;i<4;i++){
          g.add(curveTube([V(x-.030,.098-i*.007,.068-i*.026),
            V(x,.107-i*.007,.077-i*.026),V(x+.030,.098-i*.007,.068-i*.026)],
            .005,solidMat("#ffffff",.6),12));
        }
        g.add(ellipsoid(.042,.038,.034,mat,x,.098,-.038,24));
      }
      if(heel){
        const h=new THREE.Mesh(new THREE.CylinderGeometry(.013,.018,.110,16),mat);
        h.position.set(x,.054,-.052);h.rotation.x=.10;h.castShadow=true;g.add(h);
        g.add(curveTube([V(x-.044,.118,-.008),V(x,.136,.008),V(x+.044,.118,-.008)],
          .008,mat,16));
      }
      if(boot){
        g.add(clothTube(V(x,.12,0),V(x,.56,0),.060*b*lf(),.068*b*lf(),solidGarmentMat(item),.012));
        g.add(cuffRing(V(x,.56,0),.070*b*lf(),mat,V(0,1,0)));
      }
    });
  }else if(cat==="配件"){
    if(/帽/.test(name)){
      const brim=new THREE.Mesh(new THREE.CylinderGeometry(.240,.255,.016,48),mat);
      brim.position.y=3.245;brim.rotation.x=.06;brim.castShadow=true;g.add(brim);
      g.add(ellipsoid(.158,.100,.163,mat,0,3.305,-.008,34));
      const band=new THREE.Mesh(new THREE.TorusGeometry(.152,.016,12,44),
        solidMat(shade(itemColor(item),-24),.72));
      band.position.y=3.260;band.rotation.x=Math.PI/2;band.scale.set(1,.98,1);g.add(band);
    }else if(/圍巾|領巾/.test(name)){
      const scarf=new THREE.Mesh(new THREE.TorusGeometry(.115,.050,20,44),mat);
      scarf.position.y=2.68;scarf.rotation.x=Math.PI/2.12;scarf.castShadow=true;g.add(scarf);
      g.add(clothTube(V(.075,2.64,.145),V(.105,2.22,.170),.050,.043,mat,.05));
    }else if(/眼鏡|墨鏡/.test(name)){
      const gm=solidMat("#333333",.3);
      [-1,1].forEach(s=>{
        const lens=new THREE.Mesh(new THREE.TorusGeometry(.038,.005,10,32),gm);
        lens.position.set(s*.056,3.082,.162);lens.scale.set(1.34,.98,1);g.add(lens);
        const glass=new THREE.Mesh(new THREE.CircleGeometry(.036,28),
          new THREE.MeshPhysicalMaterial({color:lin("#2a2f38"),roughness:.08,
            transparent:true,opacity:/墨鏡/.test(name)?.82:.22,envMapIntensity:1}));
        glass.position.set(s*.056,3.082,.161);glass.scale.set(1.34,.98,1);g.add(glass);
        g.add(curveTube([V(s*.106,3.092,.152),V(s*.152,3.084,.035),
          V(s*.158,3.060,-.018)],.004,gm,16));
      });
      g.add(curveTube([V(-.016,3.098,.164),V(0,3.102,.166),V(.016,3.098,.164)],
        .004,gm,12));
    }else{ /* 包包掛右手 */
      g.add(ellipsoid(.115,.125,.060,mat,.410*b,1.28,.070,34));
      g.add(ellipsoid(.109,.058,.066,solidMat(shade(itemColor(item),-10),.82),
        .410*b,1.375,.070,30));
      g.add(ellipsoid(.021,.014,.010,solidMat("#d9b26a",.3),.410*b,1.340,.138,18));
      g.add(curveTube([V(.360*b,1.42,.070),V(.375*b,1.66,.060),V(.410*b,1.74,.055),
        V(.445*b,1.66,.060),V(.460*b,1.42,.070)],.012,
        solidMat(shade(itemColor(item),-25),.55),28));
    }
  }else{
    g.add(shell([[.190*b,1.94],[.210*b,2.18],[.230*b,2.36],[.222*b,2.50],
      [.168*b,2.60]],mat,{sx:1.13,sz:.78,fold:.016}));
  }
  const sc=item.scale||1;
  g.scale.set(sc,sc*(item.preset?1:(item.scaleY||1)),sc);
  g.position.x=(item.offsetX||0)*.008;
  g.position.y=-(item.offsetY||0)*.008;
  if(item.rotation){const pivot=new THREE.Group();pivot.position.y=2.2;
    g.position.y-=2.2;pivot.rotation.z=-(item.rotation)*Math.PI/180;
    pivot.add(g);return pivot}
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
  D3.renderer.setPixelRatio(Math.min(2.5,window.devicePixelRatio||1));
  D3.renderer.shadowMap.enabled=true;
  D3.renderer.shadowMap.type=THREE.PCFSoftShadowMap;
  D3.renderer.outputEncoding=THREE.sRGBEncoding;
  D3.renderer.toneMapping=THREE.ACESFilmicToneMapping;
  D3.renderer.toneMappingExposure=1.08;
  D3.canvas=D3.renderer.domElement;
  D3.canvas.id="doll3dCanvas";
  D3.canvas.setAttribute("aria-label","3D 精靈人偶，可拖曳旋轉");
  D3.scene=new THREE.Scene();
  try{
    const pmrem=new THREE.PMREMGenerator(D3.renderer);
    const env=new THREE.Scene();
    const room=new THREE.Mesh(new THREE.BoxGeometry(20,14,20),
      new THREE.MeshBasicMaterial({side:THREE.BackSide,color:0xf3ead8}));
    env.add(room);
    const win=new THREE.Mesh(new THREE.PlaneGeometry(7,9),
      new THREE.MeshBasicMaterial({color:0xfff6e8}));
    win.position.set(-6,3,7);win.lookAt(0,1,0);env.add(win);
    const warm=new THREE.Mesh(new THREE.PlaneGeometry(9,5),
      new THREE.MeshBasicMaterial({color:0xffe2b0}));
    warm.position.set(7,4,3);warm.lookAt(0,1,0);env.add(warm);
    const ground=new THREE.Mesh(new THREE.PlaneGeometry(14,7),
      new THREE.MeshBasicMaterial({color:0xcbb694}));
    ground.position.set(0,-4,4);ground.lookAt(0,1,0);env.add(ground);
    D3.scene.environment=pmrem.fromScene(env,.04).texture;
    pmrem.dispose();
  }catch(e){/* 無環境貼圖也能運作 */}
  D3.camera=new THREE.PerspectiveCamera(30,200/480,.1,60);
  D3.camera.position.set(0,1.72,D3.camZ);
  D3.camera.lookAt(0,1.66,0);
  D3.scene.add(new THREE.HemisphereLight(0xfff6e8,0x9a8a72,.46));
  const key=new THREE.DirectionalLight(0xffe3c0,.92);
  key.position.set(2.0,5.6,4.6);key.castShadow=true;
  key.shadow.mapSize.set(2048,2048);
  key.shadow.camera.left=-2.4;key.shadow.camera.right=2.4;key.shadow.radius=7;
  key.shadow.camera.top=4.2;key.shadow.camera.bottom=-.4;
  key.shadow.bias=-0.0004;
  D3.scene.add(key);
  const rim=new THREE.DirectionalLight(0xffe0b3,.62);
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
  el.addEventListener("dblclick",()=>{D3.rotY=-0.10;D3.vel=0;D3.camZ=6.35;requestRender()});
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
  const t=Math.max(0,Math.min(1,(5.2-D3.camZ)/2.0));
  const lookY=1.66+t*1.34;
  D3.camera.position.y=1.72+t*1.30;
  D3.camera.lookAt(0,lookY,0);
  D3.renderer.render(D3.scene,D3.camera);
  if(D3.auto||Math.abs(D3.vel)>.0004||D3.dragging)requestRender();
}
function signature(){
  return JSON.stringify([doll,wornIds,
    wornIds.map(id=>{const i=itemById(id);return i?[i.category,i.color,i.hue,i.scale,i.scaleY,i.offsetX,i.offsetY,i.rotation,i.name,i.sticker?1:0,i.image?i.image.length:0]:null})]);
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
window.__doll3dGeom={bf,sf,wf,hf,lf,bodyFactorAt,effectiveHairColor,EXPRESSIONS,buildGarment,buildBody,buildModel,buildFaceGeom,buildBaseOutfit,normalizeDoll,HEAD};
})();
