/* ============================================================================
   doll3d.js — 電子衣帽間 3D 人偶（Three.js r160；V3.5 上傳衣物卡通化布料＋完整覆蓋）
   ----------------------------------------------------------------------------
   V3.4 架構：移除 GLB 烘焙模型（model.glb 不再需要）。舊版靠頂點變形＋膚色殼
   覆蓋單一靜態網格，造成頭身歪斜、手臂黏連、雙層身體與碎片毛邊；新版改為
   單一座標系的平滑程序化 3D 人偶：頭/頸/肩/軀幹/骨盆/雙腿中心全在 x=0，
   身體與所有衣物共用同一組地標與有機殼（衣物只加半徑偏移），因此必然對齊
   貼合。雙臂自然垂放但與軀幹留間隙，側面有自然身體厚度與曲線。
   公開 API（window.Doll3D，模組載入時自動 init 並呼叫 window.onDoll3DReady）：
     available            WebGL 是否可用（boolean，不丟例外）
     init()               建立 renderer/scene 並掛到 #glHost，回傳 true/false
     update()             依 window.WardrobeApp 狀態重建人偶+衣物（RAF 合併）
     setMode('dress'|'custom')  在 #glHost / #customGlHost 間搬移 canvas
     setClose(bool)       客製化特寫（頭肩）/ 全身取景
     setAutoRotate(bool)  自動旋轉
     resetView()          旋轉歸零、縮放回復預設
     resize()             依目前 host 尺寸重設 renderer 與取景
     snapshot({width,height,close,transparent})  離屏渲染回傳 PNG dataURL
     debugInfo()          {meshes, triangles, rotY, mode, close}
   Node 具名匯出（無 document 也可跑，材質改用純色）：
     buildDollGroup(doll, wornItems, helpers) -> THREE.Group
     bodyMetrics(doll) -> 身體地標/半徑（衣物與身體共用同一組數字）
   座標：Y 向上、腳底 y=0、正面 +Z、頭頂約 7.14。
   ========================================================================== */
import * as THREE from './three.module.js';

const hasWindow = typeof window !== 'undefined';
const hasDocument = typeof document !== 'undefined';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

/* ---------------- 顏色小工具 ---------------- */
function hexRgb(hex) {
  const n = parseInt(String(hex || '#cccccc').replace('#', ''), 16);
  return [((n >> 16) & 255), ((n >> 8) & 255), (n & 255)];
}
function shade(hex, amt) {
  const [r, g, b] = hexRgb(hex);
  const c = v => clamp(Math.round(v + amt), 0, 255).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}
function rgba(hex, a) { const [r, g, b] = hexRgb(hex); return `rgba(${r},${g},${b},${a})`; }

/* ---------------- 種子衣物 fallback（parent 有給 helpers 時優先用 parent 的） -- */
const SEED_PALETTE = { dress: '#e88cae', dress2: '#b79ae0', blouse: '#fdf6ee', knit: '#f2a7c3',
  jeans: '#4f73a8', skirt: '#fdfafc', coat: '#c49a72', heels: '#e86a92', bag: '#fdf6ee', headband: '#e8cf9a',
  sweater: '#a9c8dd', longskirt: '#c7c7c4', socks: '#e9edf2' };
const SEED_KIND_BY_NAME = { '粉色碎花洋裝': 'dress', '米白襯衫上衣': 'blouse', '經典藍牛仔褲': 'jeans',
  '櫻花粉針織上衣': 'knit', '白色百褶裙': 'skirt', '薰衣草連衣裙': 'dress2', '駝色長版外套': 'coat',
  '粉色蝴蝶結高跟鞋': 'heels', '奶油蝴蝶結包包': 'bag', '珍珠蝴蝶結髮箍': 'headband',
  '淺藍寬鬆毛衣': 'sweater', '淺灰長裙': 'longskirt', '白色短襪': 'socks' };
const COLOR_HEX = { '黑色': '#333333', '白色': '#f5f5f5', '灰色': '#9a9a9a', '紅色': '#d94f5c',
  '粉色': '#f2a7c3', '橘色': '#f2994a', '黃色': '#f2d24b', '綠色': '#6fbf73', '藍色': '#5b8dd9',
  '紫色': '#9b7ed9', '棕色': '#a9744f', '米色': '#e3d3b8', '其他': '#c9b8c4' };
function fallbackKind(it) { return (it && (it.kind || SEED_KIND_BY_NAME[it.name])) || null; }
function fallbackBase(it) {
  const k = fallbackKind(it);
  return (k && SEED_PALETTE[k]) || COLOR_HEX[it && it.color] || '#c9b8c4';
}
function resolveHelpers(helpers) {
  const h = helpers || {};
  return {
    itemKind: typeof h.itemKind === 'function' ? h.itemKind : fallbackKind,
    garmentBase: typeof h.garmentBase === 'function' ? h.garmentBase : fallbackBase,
  };
}
/* V3.5：上傳衣物（有照片、無種子 kind）與布料分析出的主色。
   領口/下襬/袖口等 trim 用分析主色，不再用使用者選的近似色票（米色領口配駝色毛衣）。 */
function isUploaded(item, kind) { return !!(item && item.img && !kind); }
function effectiveBase(item, helpers) {
  return (item && item._fabricBase) || helpers.garmentBase(item);
}

/* 預設 = 原型照片：紅棕及肩直髮+齊瀏海、圓框眼鏡、柔和鵝蛋臉、溫柔微笑、自然膚色 */
const DEFAULT_DOLL = { name: '小雪', hair: 5, faceShape: 'egg', hairColor: '#6e4230', expr: 0, eye: 2, iris: '#4a3220',
  brow: 0, nose: 0, lip: '#c97f8a', blush: 1, skin: '#f3d3b8', skinGloss: 35, elf: false, glasses: true,
  earSize: 50, earPos: 50, earRot: 50, height: 100, slim: 100, shoulder: 100, waist: 100, hip: 100, leg: 100, bust: 115 };
function normDoll(doll) { return Object.assign({}, DEFAULT_DOLL, doll || {}); }

/* ============================================================================
   bodyMetrics — 身體地標。身體與所有衣物都吃這組數字，滑桿即時塑形。
   基準（leg=100）：踝 .34 / 膝 1.98 / 臀 3.62 / 腰 4.42 / 胸 5.12 /
   肩 5.66 / 頸根 5.84 / 下巴約 6.02 / 眼 6.48 / 頭頂 7.14。
   單一座標系：頭/頸/肩/軀幹/骨盆/雙腿中心全在 x=0、z=0，無偏移疊殼。
   leg 滑桿把臀以上整體上下移（腿變長、軀幹位置跟著移）；
   height 只縮放整個 group 的 Y（腳底留在地面）。
   ========================================================================== */
export function bodyMetrics(rawDoll) {
  const d = normDoll(rawDoll);
  if (d.hair < 0) d.hair = 5;   // 舊版「模型原髮」→ 原型及肩直髮
  const legShift = (clamp(d.leg, 60, 150) - 100) * 0.012;      // leg 75→-0.30, 135→+0.42
  const slimF = Math.pow(clamp(d.slim, 60, 160) / 100, 0.8);   // 整體豐盈度
  /* V4.0 依使用者身體比例參考圖重塑（頭部尺寸/外觀不變，只拉長頸部以下）：
     頭頂約 7.54、頭高 1.15 → 約 6.6 頭身；髖 4.00 → 腿長約占身高 53%；
     膝在腿長 46% 處（中段略下）；肩寬略窄於髖寬；腰明顯收細。 */
  const hipY = 4.00 + legShift;
  const waistY = 4.78 + legShift, bustY = 5.46 + legShift;
  const shoulderY = 5.98 + legShift, neckBaseY = 6.20 + legShift;
  const headCY = 6.96 + legShift;
  const ankleY = 0.34;
  const kneeY = ankleY + (hipY - ankleY) * 0.46;
  const waistR = 0.352 * slimF * Math.pow(clamp(d.waist, 60, 160) / 100, 0.9);
  const hipR = 0.568 * slimF * Math.pow(clamp(d.hip, 60, 160) / 100, 0.9);
  const bustF = clamp(d.bust == null ? 115 : d.bust, 70, 145) / 100;   // 預設 115 = C 罩杯量體
  const bustR = 0.515 * slimF * (0.82 + 0.18 * bustF);
  const shoulderX = 0.605 * Math.pow(clamp(d.shoulder, 60, 160) / 100, 0.9) * Math.sqrt(slimF);
  const legX = hipR * 0.44;                                    // 髖關節半距
  const h = clamp(d.height, 60, 150);
  const heightScale = h <= 100 ? 0.92 + 0.08 * (h - 75) / 25 : 1 + 0.08 * (h - 100) / 35;
  const faceK = { oval: 0.94, egg: 1.0, round: 1.07, natural: 1.02 }[d.faceShape] ?? 1;
  const m = {
    doll: d, slimF, bustF, legShift, heightScale, faceK,
    ankleY, kneeY, hipY, waistY, bustY, shoulderY, neckBaseY, headCY,
    chinY: headCY - 0.54, eyeY: headCY - 0.08, browY: headCY + 0.11,
    headR: { x: 0.455 * faceK, y: 0.575, z: 0.478 },
    waistR, hipR, bustR, shoulderX, legX, torsoZ: 0.79,
    // 雙臂自然垂放：肩尖在軀幹外、上臂與軀幹留清楚間隙、肘微彎、手垂在大腿旁
    // 雙臂垂放：肘約在腰高、腕約在髖高、指尖垂到大腿上段（參考圖黑線位置）
    arm: { shoulder: V3(shoulderX - 0.03, shoulderY - 0.07, 0.01),
           elbow: V3(shoulderX + 0.075, waistY + 0.12, 0.085),
           wrist: V3(shoulderX + 0.015, hipY - 0.02, 0.175) },
    leg: { hip: V3(legX, hipY - 0.05, 0), knee: V3(legX * 0.90, kneeY, 0.045),
           ankle: V3(legX * 0.84, ankleY, 0.005) },
    armR: { upper: 0.116 * Math.sqrt(slimF), fore: 0.090 * Math.sqrt(slimF) },
    legR: { thigh: 0.244 * Math.sqrt(slimF), calf: 0.160 * Math.sqrt(slimF) },
  };
  // 軀幹剖面關鍵點 [y, 半徑]（由下而上），身體與衣物殼共用同一剖面
  m.torsoKeys = [
    // V4.0 剖面：骨盆下緣收進大腿、髖最寬在髖線、腰收細、胸下收、胸圍、上胸漸窄到肩
    [hipY - 0.62, hipR * 0.15], [hipY - 0.48, hipR * 0.42], [hipY - 0.34, hipR * 0.70],
    [hipY - 0.16, hipR * 0.92], [hipY + 0.02, hipR * 1.00], [hipY + 0.26, hipR * 0.92],
    [waistY - 0.14, waistR * 1.08], [waistY, waistR], [waistY + 0.30, waistR * 1.14],
    [bustY - 0.34, bustR * 0.88], [bustY, bustR],
    [bustY + 0.28, bustR * 0.90], [shoulderY - 0.14, shoulderX * 0.80],
    [shoulderY + 0.02, shoulderX * 0.62], [neckBaseY, 0.190], [neckBaseY + 0.16, 0.136],
  ];
  m.radiusAt = makeRadiusAt(m.torsoKeys);
  return m;
}
function makeRadiusAt(keys) {
  return y => {
    const k = keys;
    if (y <= k[0][0]) return k[0][1];
    for (let i = 0; i < k.length - 1; i++) {
      if (y <= k[i + 1][0]) {
        const t = (y - k[i][0]) / Math.max(1e-6, k[i + 1][0] - k[i][0]);
        return lerp(k[i][1], k[i + 1][1], t * t * (3 - 2 * t));   // smoothstep 過渡
      }
    }
    return k[k.length - 1][1];
  };
}

const zOf = () => 0.79;   // 軀幹橢圓截面 z/x 比（身體與衣物共用，側面有自然厚度）

/* ---------------- 幾何小工具 ---------------- */
/* 膚色材質：細微漸層+斑點貼圖、低光澤，避免平板塑膠假人感 */
let skinTexCache = { key: '', tex: null };
function skinTexture(color) {
  if (!hasDocument) return null;
  if (skinTexCache.key === color && skinTexCache.tex) return skinTexCache.tex;
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  /* V3.6 膚色統一：貼圖改均勻底色（舊版垂直漸層在手臂/腿的 UV 上
     變成整段深色、軀幹卻取到淺色段，造成燒燙傷色塊） */
  ctx.fillStyle = color; ctx.fillRect(0, 0, S, S);
  let seed = 47; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 2600; i++) {                       // 細微膚色變化
    ctx.fillStyle = rnd() < 0.5 ? rgba(shade(color, -10), 0.03 + rnd() * 0.03)
      : rgba(shade(color, 10), 0.03 + rnd() * 0.03);
    ctx.beginPath(); ctx.arc(rnd() * S, rnd() * S, 0.6 + rnd() * 2.2, 0, 7); ctx.fill();
  }
  for (let i = 0; i < 0; i++) {                          // V3.6 移除暖色暈染（色塊來源）
    const x = rnd() * S, y = rnd() * S, r = 18 + rnd() * 42;
    const rg = ctx.createRadialGradient(x, y, 0, x, y, r);
    rg.addColorStop(0, rgba(shade(color, rnd() < 0.5 ? -18 : 14), 0.10));
    rg.addColorStop(1, rgba(color, 0));
    ctx.fillStyle = rg; ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  if (skinTexCache.tex) skinTexCache.tex.dispose();
  skinTexCache = { key: color, tex };
  return tex;
}
function skinMat(doll) {
  /* V3.9 全身皮膚同一材質實例、同一顏色來源：無貼圖、無 vertex color、
     無各部位 emissive 差異，明暗只來自法線與燈光。臉部貼圖底色同為 d.skin。 */
  const d = doll || DEFAULT_DOLL;
  const gloss = clamp(d.skinGloss == null ? 50 : d.skinGloss, 0, 100) / 100;
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(d.skin), roughness: 0.82 - gloss * 0.22, metalness: 0,
    side: THREE.DoubleSide, vertexColors: false,
    emissive: new THREE.Color(d.skin), emissiveIntensity: 0.10 });
  mat.userData.isSkin = true;
  return mat;
}
function stdMat(color, rough, opts) {
  return new THREE.MeshStandardMaterial(Object.assign(
    { color: new THREE.Color(color), roughness: rough == null ? 0.75 : rough, metalness: 0, vertexColors: true }, opts || {}));
}
/* 頂點柔影：依表面法線烘入柔和明暗（左上前方亮、兩側/背面漸暗），
   圓柱/橢圓截面因此讀作圓潤量體而非平板積木；mult 為每頂點額外倍率（褶皺谷底）。 */
function shadeVertices(geo, strength, mult) {
  if (!geo.attributes.position || geo.attributes.color) return geo;
  if (!geo.attributes.normal) geo.computeVertexNormals();
  const pos = geo.attributes.position, nor = geo.attributes.normal;
  const st = strength == null ? 0.30 : strength;
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const dot = nor.getX(i) * -0.36 + nor.getY(i) * 0.50 + nor.getZ(i) * 0.79;
    let c = 1 - st + st * (0.5 + 0.5 * clamp(dot, -1, 1));
    if (mult) c *= mult[i];
    colors[i * 3] = c; colors[i * 3 + 1] = c * 0.988; colors[i * 3 + 2] = c * 0.976;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return geo;
}
function mesh(geo, mat, x, y, z) {
  if (!(mat && mat.userData && mat.userData.isSkin)) shadeVertices(geo, 0.29);
  const ms = new THREE.Mesh(geo, mat);
  if (x !== undefined) ms.position.set(x, y, z);
  ms.castShadow = true; ms.receiveShadow = true;
  return ms;
}
function ellipsoid(mat, rx, ry, rz, x, y, z, seg) {
  const ms = mesh(new THREE.SphereGeometry(1, seg || 28, seg ? Math.round(seg * 0.75) : 21), mat, x, y, z);
  ms.scale.set(rx, ry, rz);
  return ms;
}
/* 兩點之間的錐形管（手臂/腿/袖子/褲管共用）；rA 在 a 端、rB 在 b 端 */
function tubeBetween(mat, a, b, rA, rB, seg) {
  const dir = V3(b.x - a.x, b.y - a.y, b.z - a.z);
  const len = dir.length();
  const ms = mesh(new THREE.CylinderGeometry(rB, rA, len, seg || 20, 1, false), mat);
  ms.position.copy(a).add(b).multiplyScalar(0.5);
  ms.quaternion.setFromUnitVectors(V3(0, 1, 0), dir.normalize());
  return ms;
}
function capsuleBetween(mat, a, b, r) {
  const dir = V3(b.x - a.x, b.y - a.y, b.z - a.z);
  const len = Math.max(0.01, dir.length() - r * 0.5);
  const ms = mesh(new THREE.CapsuleGeometry(r, len, 6, 16), mat);
  ms.position.copy(a).add(b).multiplyScalar(0.5);
  ms.quaternion.setFromUnitVectors(V3(0, 1, 0), dir.normalize());
  return ms;
}
/* 剖面半徑插值：stops=[[t,r],...]，smoothstep 過渡（肌肉曲線） */
function profileAt(stops, t) {
  if (t <= stops[0][0]) return stops[0][1];
  for (let i = 0; i < stops.length - 1; i++) {
    if (t <= stops[i + 1][0]) {
      const k = (t - stops[i][0]) / Math.max(1e-6, stops[i + 1][0] - stops[i][0]);
      return lerp(stops[i][1], stops[i + 1][1], k * k * (3 - 2 * k));
    }
  }
  return stops[stops.length - 1][1];
}
/* 沿曲線的變徑管：一體成形（手臂/腿/袖子/褲管），關節處無接縫環。
   pts 為中心線控制點，radiusAt(t) 給半徑；兩端自動收圓。zFlat 可壓扁前後。 */
function taperedTube(mat, pts, radiusAt, opts) {
  const o = opts || {};
  const curve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', o.tension == null ? 0.12 : o.tension);
  const segs = o.segs || 48, radial = o.radial || 28;
  const frames = curve.computeFrenetFrames(segs, false);
  const positions = [], uvs = [], indices = [], foldMult = [];
  const ring = (t, center, rScale) => {
    const i = Math.round(t * segs);
    const N = frames.normals[Math.min(segs, i)], B = frames.binormals[Math.min(segs, i)];
    const r0 = Math.max(0.004, radiusAt(t) * rScale);
    for (let j = 0; j <= radial; j++) {
      const a = j / radial * Math.PI * 2, sin = Math.sin(a), cos = Math.cos(a);
      const r = o.foldAmp ? r0 * (1 + o.foldAmp * Math.sin(a * (o.foldN || 7) + t * 4.0)) : r0;
      positions.push(
        center.x + r * (cos * N.x + sin * B.x) * (o.xScale || 1),
        center.y + r * (cos * N.y + sin * B.y),
        center.z + r * (cos * N.z + sin * B.z) * (o.zScale || o.zFlat || 1));
      uvs.push(j / radial, t);
      foldMult.push(o.foldAmp
        ? 1 - Math.min(0.20, o.foldAmp * 2.4) * (0.5 - 0.5 * Math.sin(a * (o.foldN || 7) + t * 4.0)) : 1);
    }
  };
  const rings = [];
  if (o.capStart !== false) {   // 起端收圓
    const c0 = curve.getPoint(0), tan0 = curve.getTangent(0);
    rings.push([0, c0.clone().addScaledVector(tan0, -radiusAt(0) * 0.92), 0.10]);
    rings.push([0, c0.clone().addScaledVector(tan0, -radiusAt(0) * 0.55), 0.72]);
  }
  for (let i = 0; i <= segs; i++) rings.push([i / segs, curve.getPoint(i / segs), 1]);
  if (o.capEnd !== false) {     // 末端收圓
    const c1 = curve.getPoint(1), tan1 = curve.getTangent(1);
    rings.push([1, c1.clone().addScaledVector(tan1, radiusAt(1) * 0.55), 0.72]);
    rings.push([1, c1.clone().addScaledVector(tan1, radiusAt(1) * 0.92), 0.10]);
  }
  for (const [t, c, rs] of rings) ring(t, c, rs);
  const cols = radial + 1;
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * cols + j, b = a + cols;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  shadeVertices(geo, o.shadeStrength == null ? 0.29 : o.shadeStrength, foldMult);
  return mesh(geo, mat);
}
/* 沿折線取點（袖長/褲長用）：t 為全長比例 */
function pointAlong(pts, t) {
  let total = 0; const lens = [];
  for (let i = 0; i < pts.length - 1; i++) { const l = pts[i].distanceTo(pts[i + 1]); lens.push(l); total += l; }
  let want = clamp(t, 0, 1) * total;
  for (let i = 0; i < lens.length; i++) {
    if (want <= lens[i]) return pts[i].clone().lerp(pts[i + 1], lens[i] ? want / lens[i] : 0);
    want -= lens[i];
  }
  return pts[pts.length - 1].clone();
}
/* 軀幹殼：同一剖面 + 半徑偏移，y0..y1；phiStart/Length 可做開襟（phi=0 為正面 +Z）。
   預設在胸高把正面往外推（bustBoost），保證衣物殼在胸前也比身體多出 >=.03，
   身體胸型因此可以做得很含蓄、不會穿出衣物。o.dip 讓上緣正面下挖成領口弧線。 */
function torsoShell(m, mat, y0, y1, off, opts) {
  return organicShell(m, mat, y0, y1, off, opts || {});
}
/* 有機軀幹殼：橢圓截面、
   肩線斜坡（上緣兩側下斜至肩尖、斜方肌過渡）、雙胸丘、腰凹、腹/臀丘、脊柱 z 曲線。
   身體與所有衣物共用同一殼（衣物只加半徑偏移），因此必然貼合、不懸空。phi=0 為正面 +Z。 */
function organicShell(m, mat, y0, y1, off, o) {
  const seg = o.seg || 96, steps = o.steps || 40;
  const phiStart = o.phiStart || 0, phiLen = o.phiLength || Math.PI * 2;
  const closed = phiLen >= Math.PI * 2 - 1e-4;
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const stops = (arr, y) => {
    if (y <= arr[0][0]) return arr[0][1];
    for (let i = 0; i < arr.length - 1; i++)
      if (y <= arr[i + 1][0]) return lerp(arr[i][1], arr[i + 1][1],
        smooth(arr[i][0], arr[i + 1][0], y));
    return arr[arr.length - 1][1];
  };
  const rzRatio = y => stops([[m.hipY - 0.5, 0.81], [m.hipY, 0.80], [m.waistY, 0.75],
    [m.bustY - 0.4, 0.77], [m.bustY, 0.79], [m.shoulderY, 0.75], [m.neckBaseY + 0.2, 0.84]], y);
  const centerZ = y => stops([[m.hipY - 0.5, -0.055], [m.hipY, -0.048], [m.waistY, -0.018],
    [m.bustY, 0.038], [m.shoulderY, -0.008], [m.neckBaseY + 0.2, 0.0]], y);
  const slopeK = smooth(m.shoulderY - 0.14, m.neckBaseY + 0.08, y1) * (o.slopeScale == null ? 1 : o.slopeScale);  // 上緣接近頸部才做肩斜
  const moundK = o.bustMound == null ? 1 : o.bustMound;
  const positions = [], uvs = [], indices = [], foldShade = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps, baseY = lerp(y0, y1, t);
    const topness = smooth(y1 - 1.05, y1, baseY);
    const botness = o.hemRaise ? clamp((y0 + 0.42 - baseY) / 0.42, 0, 1) : 0;
    const botK = clamp((y0 + 0.38 - baseY) / 0.38, 0, 1);
    for (let j = 0; j <= seg; j++) {
      const phi = phiStart + phiLen * j / seg;
      const sin = Math.sin(phi), cos = Math.cos(phi);
      const front = Math.max(0, cos), back = Math.max(0, -cos), side = Math.abs(sin);
      let y = baseY - topness * ((o.dip || 0) * Math.pow(front, 3)
        + slopeK * ((o.slopeDrop == null ? 0.27 : o.slopeDrop) * Math.pow(side, 2.1) + 0.045 * back * back))  // V3.9.1 背面領口不下挖，肩頭皮膚不從領口兩側冒出;
      if (o.hemRaise) y += o.hemRaise * botness * botness
        * (Math.pow(side, 2.2) + (o.hemBack == null ? 0.38 : o.hemBack) * back * back
          + (o.hemFront || 0) * front * front);   // 褲口弧線：兩側/正面 上提、背面下伸包臀
      if (o.hemWave) y += o.hemWave * botK * botK * Math.sin(phi * 7 + 0.8);  // 布料下襬波浪
      let rx = m.radiusAt(y) + off;
      if (o.rScale) rx *= o.rScale(t, y);
      if (o.flare) rx += o.flare * Math.pow(1 - t, 2);
      let fShade = 1;
      if (o.folds) {   // 垂直布褶：半徑正弦調變 + 谷底陰影（下襬較明顯）
        const fw = Math.sin(phi * o.folds[0] + 1.3);
        rx *= 1 + o.folds[1] * fw * (1.12 - 0.52 * t);
        fShade = 1 - Math.min(0.16, o.folds[1] * 3.2) * (0.5 - 0.5 * fw) * (1.05 - 0.45 * t);
      }
      foldShade.push(fShade);
      rx = Math.max(o.minR || 0.05, rx);   // V3.9 長版外套下襬半徑下限，不收成尾巴尖
      const sf = 1;   // 純橢圓截面，無方盒角
      let x = rx * sin * sf * (o.flareX ? 1 + o.flareX * Math.pow(1 - t, 2) : 1);
      if (o.pantyShape) {  // V3.7 內褲下段正面收窄成褲襠、背面保留臀面，不再是等寬殼
        const pk = clamp((m.hipY + 0.02 - y) / 0.52, 0, 1);
        x *= 1 - pk * pk * (0.04 * Math.pow(front, 1.6) + 0.05 * Math.pow(back, 1.6));
      }
      let z = rx * rzRatio(y) * cos * sf * (o.flareZ ? 1 + o.flareZ * Math.pow(1 - t, 2) : 1) + centerZ(y);
      if (front > 0.02 && moundK > 0) {                  // 雙胸丘（中央自然凹陷）
        /* V3.9 C 罩杯雙胸丘：隆起量隨 bust 滑桿，中央乳溝凹陷、胸下緣收束 */
        z += moundK * (0.165 * m.bustF + off * 0.30) * Math.pow(front, 1.5)
          * Math.exp(-Math.pow((Math.abs(x) - 0.225) / 0.195, 2))
          * Math.exp(-Math.pow((y - (m.bustY - 0.10)) / 0.29, 2));
        z -= moundK * 0.030 * m.bustF * front * front
          * Math.exp(-Math.pow((y - (m.bustY - 0.42)) / 0.13, 2))
          * clamp(1 - Math.pow(x / 0.46, 2), 0, 1);   // 胸下緣與腰的對比
        z += 0.020 * front * front                        // 腹部平坦微曲（V4.0 參考圖）
          * Math.exp(-Math.pow((y - (m.waistY + 0.02)) / 0.30, 2))
          * clamp(1 - Math.pow(x / 0.42, 2), 0, 1);
      }
      if (back > 0.02) {                                 // 臀丘 + 肩胛
        /* V3.9 人類臀形：左右兩瓣臀丘 + 中央臀溝 + 臀下皺褶收進大腿，
           側面腰凹→臀凸→臀下收的 S 曲線，不在兩腿之間鼓包 */
        const buttK = o.buttMound == null ? 1 : o.buttMound;
        z -= 0.134 * buttK * Math.pow(back, 1.5)
          * Math.exp(-Math.pow((Math.abs(x) - 0.255) / 0.205, 2))
          * Math.exp(-Math.pow((y - (m.hipY - 0.06)) / 0.28, 2));
        z += 0.042 * buttK * clamp(1 - off * 5, 0.15, 1) * back * back
          * Math.exp(-Math.pow(x / 0.075, 2))
          * Math.exp(-Math.pow((y - (m.hipY - 0.06)) / 0.36, 2));   // 臀溝（衣物殼淡化，裙身中央不穿出谷底）
        z += 0.052 * buttK * back * back
          * Math.exp(-Math.pow((y - (m.hipY - 0.50)) / 0.14, 2))
          * clamp(1 - Math.pow(x / 0.52, 2), 0, 1);   // 臀下皺褶內收
        z -= 0.036 * back
          * Math.exp(-Math.pow((Math.abs(x) - 0.30) / 0.20, 2))
          * Math.exp(-Math.pow((y - (m.shoulderY - 0.22)) / 0.25, 2));
        if (o.backBoost) z -= o.backBoost * back * back   // 毛衣後腰垂墜量體（蓋住裙腰）
          * Math.exp(-Math.pow((y - (m.hipY + 0.10)) / 0.45, 2));   // V3.9.1 後襬垂墜量體集中在臀部高度，蓋住裙身中央
        z += 0.038 * clamp(1 - off * 4, 0.2, 1) * back * back   // 腰後凹陷（衣物殼淡化）
          * Math.exp(-Math.pow((y - (m.waistY + 0.08)) / 0.24, 2))
          * clamp(1 - Math.pow(x / 0.40, 2), 0, 1);
      }
      if (o.crotchRecess && front > 0.02) {              // 褲襠內收：骨盆正面漸退到兩大腿之間，形成自然褲襠陰影而非平面色塊
        const ct = clamp((m.hipY + 0.06 - y) / 0.62, 0, 1);
        z -= o.crotchRecess * ct * ct * (0.55 + 0.45 * Math.exp(-Math.pow(x / 0.30, 2))) * Math.pow(front, 1.5);
      }
      positions.push(x, y, z);
      uvs.push(j / seg * 3, t * 2);
    }
  }
  const cols = seg + 1;
  for (let i = 0; i < steps; i++) for (let j = 0; j < seg; j++) {
    const a = i * cols + j, b = a + cols;
    indices.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  shadeVertices(geo, o.shadeStrength == null ? 0.29 : o.shadeStrength, foldShade);
  return mesh(geo, mat);
}
/* 沿領口弧線的滾邊管（跟隨 dip 下挖，不是水平圓環） */
function necklineTrim(m, mat, yTop, off, dip, tubeR, slopeScale) {
  const pts = [];
  for (let i = 0; i < 40; i++) {
    const phi = i / 40 * Math.PI * 2, c = Math.cos(phi);
    const slopeK = clamp((yTop - (m.shoulderY - 0.14)) / 0.38, 0, 1) * (slopeScale == null ? 1 : slopeScale);
    const y = yTop - dip * Math.pow(Math.max(0, c), 3)
      - slopeK * (0.27 * Math.pow(Math.abs(Math.sin(phi)), 2.1)
        + 0.045 * Math.pow(Math.max(0, -c), 2));
    const r = m.radiusAt(y) + off - 0.006;   // 半徑依該點高度，貼著下挖後的殼邊
    pts.push(V3(r * Math.sin(phi), y + 0.004, r * c * 0.80));
  }
  return mesh(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(pts, true), 72, tubeR || 0.028, 10, true), mat);
}
/* 裙襬 lathe：剖面點 + 正弦褶皺位移（褶深往下襬漸增） */
function skirtShell(mat, yTop, yHem, rTop, rHem, folds, amp, zScale, powExp, zOff, buttClearK, buttY) {
  const steps = 40, pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;                                            // 0=腰 1=下襬
    // 較早外擴：腰下立刻越過臀寬，內搭/臀部不會從裙身側面穿出
    pts.push(new THREE.Vector2(lerp(rTop, rHem, Math.pow(t, powExp || 0.72)), lerp(yTop, yHem, t)));   // 自腰漸擴（早外擴越過臀、裙襬收窄不浮空）
  }
  pts.reverse();                                                    // lathe 由下而上
  const geo = new THREE.LatheGeometry(pts, 96);
  const pos = geo.attributes.position;
  const foldMult = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const phi = Math.atan2(x, z);
    const t = clamp((yTop - y) / Math.max(0.01, yTop - yHem), 0, 1);
    foldMult[i] = 1 - Math.min(0.18, amp * 3.4) * Math.pow(t, 0.8)
      * (0.5 - 0.5 * Math.sin(folds * phi + 0.6));
    const s = (1 + amp * Math.pow(t, 0.8) * Math.sin(folds * phi + 0.6));
    /* V3.9 裙身背面臀部淨空：腰下臀丘區向後加量，臀部不穿出裙身 */
    const buttClear = z < 0 ? 1 + 0.22 * (buttClearK == null ? 1 : buttClearK) * Math.exp(-Math.pow((y - ((buttY == null ? yTop - 0.85 : buttY) - 0.05)) / 0.24, 2)) * (0.10 + 0.90 * Math.exp(-Math.pow((Math.abs(x) - 0.25) / 0.22, 2))) : 1;   // V3.9.1 淨空只在臀丘高度，腰部不穿出上裝背面
    pos.setX(i, x * s); pos.setZ(i, z * s * buttClear);
    pos.setY(i, y + 0.008 * Math.pow(t, 6) * Math.sin(phi * 7 + 0.8));   // V3.9 裙襬近乎平整，不與上裝下襬交錯成波浪碎片
  }
  geo.computeVertexNormals();
  shadeVertices(geo, 0.29, foldMult);
  const ms = mesh(geo, mat);
  ms.scale.z = zScale || 0.86;
  ms.position.z = zOff || 0;
  return ms;
}
/* 裙襬滾邊：沿褶皺起伏的閉合管（水平 torus 會被褶峰切成一段段的標籤） */
function skirtHemBand(mat, yHem, rHem, folds, amp, zScale, zOff) {
  const pts = [];
  for (let i = 0; i < 72; i++) {
    const phi = i / 72 * Math.PI * 2;
    const r = rHem * (1 + amp * Math.sin(folds * phi + 0.6)) + 0.012;
    pts.push(V3(r * Math.sin(phi), yHem + 0.030 + 0.008 * Math.sin(phi * 7 + 0.8), r * Math.cos(phi) * (zScale || 0.86) + (zOff || 0)));
  }
  return mesh(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(pts, true), 144, 0.022, 10, true), mat);
}
/* 環繞軀幹的帶子（腰帶/腰頭/領口）：torus 壓扁 z 對齊軀幹 */
function bodyBand(mat, y, radius, tube, zScale, arc, zOff) {
  const geo = new THREE.TorusGeometry(radius, tube, 12, 64, arc || Math.PI * 2);
  const ms = mesh(geo, mat, 0, y, zOff || 0);
  ms.rotation.x = Math.PI / 2;
  ms.scale.set(1, zScale || 0.79, 1);   // rotation 後 local y 對應世界 z
  return ms;
}
function bow(mat, s) {   // 蝴蝶結：兩片壓扁橢球 + 中心結
  const g = new THREE.Group();
  for (const side of [-1, 1]) {
    const wing = ellipsoid(mat, 0.13 * s, 0.085 * s, 0.045 * s, side * 0.12 * s, 0.02 * s, 0);
    wing.rotation.z = side * 0.35;
    g.add(wing);
  }
  g.add(ellipsoid(mat, 0.055 * s, 0.06 * s, 0.05 * s, 0, 0, 0.01 * s));
  return g;
}

/* ============================================================================
   臉部貼圖（1024 canvas 貼在頭部球體）
   UV 對應：Three SphereGeometry 正面 +Z 在 u=0.25 → 臉心 x=256。
   垂直：canvas y = theta/PI*1024，cos(theta)=(worldY-headCY)/headR.y。
   headCY=6.58, headR.y=.60（leg=100 時）：
     眉 6.72 → y≈446；眼 6.50 → y≈556；鼻尖 6.32 → y≈658；嘴 6.16 → y≈765。
   下巴附近 sin(theta)≈.71，貼圖會被垂直壓縮，嘴形刻意畫高約 1.35 倍補償。
   五官刻意畫大（遊戲感）：眼寬約臉寬 1/5，遠看也讀得到表情。
   ========================================================================== */
const FACE = { cx: 256, browY: 452, eyeY: 558, eyeDX: 72, noseY: 660, mouthY: 764, blushY: 644, blushDX: 114 };
/* 眼型 0..7：杏眼/圓眼/垂眼/銳利眼/笑眼/貓眼/大眼/細長眼 */
const EYE_STYLES = [
  { w: 68, h: 46, tilt: -0.06, lash: 7, wing: 7, iris: 0.72 },
  { w: 64, h: 54, tilt: 0, lash: 7, wing: 3, iris: 0.76 },
  { w: 68, h: 42, tilt: 0.14, lash: 6.5, wing: 0, iris: 0.68 },
  { w: 71, h: 38, tilt: -0.16, lash: 8, wing: 12, iris: 0.64 },
  { w: 68, h: 35, tilt: -0.04, lash: 7, wing: 5, iris: 0.70 },
  { w: 70, h: 45, tilt: -0.20, lash: 8, wing: 15, iris: 0.70 },
  { w: 74, h: 59, tilt: -0.03, lash: 8, wing: 8, iris: 0.80 },
  { w: 74, h: 32, tilt: -0.08, lash: 6.5, wing: 9, iris: 0.61 },
];
/* 表情 0..15：溫柔微笑/開心大笑/甜笑/眨眼/害羞/驚訝/嘟嘴/冷酷/想睡/生氣/難過/飛吻/吐舌/心動/壞笑/平靜 */
function drawFace(ctx, d) {
  const S = 1024, { cx } = FACE;
  ctx.fillStyle = d.skin; ctx.fillRect(0, 0, S, S);
  // 臉側與下巴的柔和陰影（讓球面有立體感，背面略深）
  let g = ctx.createLinearGradient(0, 0, S, 0);
  g.addColorStop(0, 'rgba(120,70,50,.07)'); g.addColorStop(0.16, 'rgba(120,70,50,.05)');
  g.addColorStop(0.25, 'rgba(255,255,255,.06)'); g.addColorStop(0.36, 'rgba(120,70,50,.05)');
  g.addColorStop(0.55, 'rgba(120,70,50,.06)'); g.addColorStop(0.75, 'rgba(120,70,50,.08)');
  g.addColorStop(1, 'rgba(120,70,50,.07)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  g = ctx.createLinearGradient(0, 300, 0, 1024);
  g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.75, 'rgba(150,90,60,.02)');
  g.addColorStop(1, 'rgba(150,90,60,.16)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  // 額頭/鼻樑/下巴高光
  const glow = (x, y, rx, ry, a) => {
    const rg = ctx.createRadialGradient(x, y, 2, x, y, rx);
    rg.addColorStop(0, `rgba(255,252,246,${a})`); rg.addColorStop(1, 'rgba(255,252,246,0)');
    ctx.save(); ctx.translate(x, y); ctx.scale(1, ry / rx); ctx.translate(-x, -y);
    ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x, y, rx, 0, 7); ctx.fill(); ctx.restore();
  };
  const glossA = 0.10 + (clamp(d.skinGloss, 0, 100) / 100) * 0.22;
  glow(cx, 400, 90, 60, glossA); glow(cx, 614, 20, 66, glossA * 0.7); glow(cx, 838, 40, 26, glossA * 0.55);
  // 顴骨高光 + 臉頰下緣與下顎柔影（臉不再是平板貼圖）
  for (const sd of [-1, 1]) {
    glow(cx + sd * 104, 606, 52, 30, glossA * 0.85);
    const jg = ctx.createRadialGradient(cx + sd * 128, 724, 6, cx + sd * 128, 724, 96);
    jg.addColorStop(0, 'rgba(150,92,70,.13)'); jg.addColorStop(1, 'rgba(150,92,70,0)');
    ctx.save(); ctx.translate(cx + sd * 128, 724); ctx.scale(1, 0.78); ctx.translate(-(cx + sd * 128), -724);
    ctx.fillStyle = jg; ctx.beginPath(); ctx.arc(cx + sd * 128, 724, 96, 0, 7); ctx.fill(); ctx.restore();
  }
  // 眼窩柔影
  for (const sd of [-1, 1]) {
    const og = ctx.createRadialGradient(cx + sd * FACE.eyeDX, 540, 6, cx + sd * FACE.eyeDX, 540, 62);
    og.addColorStop(0, 'rgba(160,105,88,.10)'); og.addColorStop(1, 'rgba(160,105,88,0)');
    ctx.fillStyle = og; ctx.beginPath(); ctx.arc(cx + sd * FACE.eyeDX, 540, 62, 0, 7); ctx.fill();
  }

  const expr = clamp(d.expr | 0, 0, 15);
  /* ---- 腮紅 0..5：無/淡粉/蜜桃/玫瑰/曬傷妝/雀斑 ---- */
  const blushCols = [null, '#f4a9b8', '#f6a58e', '#e87f9a', '#ef9a8a', null];
  const blushA = [0, 0.34, 0.44, 0.52, 0.42, 0][clamp(d.blush, 0, 5)] * (expr === 4 ? 1.4 : 1);
  if (blushCols[d.blush] && blushA > 0) {
    for (const s of [-1, 1]) {
      const bx = cx + s * FACE.blushDX, by = FACE.blushY + (d.blush === 2 ? 14 : 0);
      const rg = ctx.createRadialGradient(bx, by, 4, bx, by, 76);
      rg.addColorStop(0, rgba(blushCols[d.blush], Math.min(0.82, blushA)));
      rg.addColorStop(1, rgba(blushCols[d.blush], 0));
      ctx.save(); ctx.translate(bx, by); ctx.scale(1, 0.62); ctx.translate(-bx, -by);
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(bx, by, 76, 0, 7); ctx.fill(); ctx.restore();
    }
    if (d.blush === 4) {  // 曬傷妝：橫過鼻樑
      const rg = ctx.createRadialGradient(cx, 640, 4, cx, 640, 90);
      rg.addColorStop(0, rgba('#ef9a8a', 0.30)); rg.addColorStop(1, rgba('#ef9a8a', 0));
      ctx.save(); ctx.translate(cx, 640); ctx.scale(1, 0.30); ctx.translate(-cx, -640);
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(cx, 640, 90, 0, 7); ctx.fill(); ctx.restore();
    }
  }
  if (d.blush === 5) {    // 雀斑
    ctx.fillStyle = 'rgba(166,106,72,.55)';
    let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 46; i++) {
      const x = cx + (rnd() - 0.5) * 230, y = 622 + rnd() * 52 - Math.abs(x - cx) * 0.10;
      ctx.beginPath(); ctx.arc(x, y, 1.6 + rnd() * 1.8, 0, 7); ctx.fill();
    }
  }
  if (expr === 4 && !blushCols[d.blush]) {  // 害羞但沒選腮紅時補一點
    for (const s of [-1, 1]) {
      const bx = cx + s * FACE.blushDX;
      const rg = ctx.createRadialGradient(bx, FACE.blushY, 4, bx, FACE.blushY, 54);
      rg.addColorStop(0, 'rgba(244,140,160,.45)'); rg.addColorStop(1, 'rgba(244,140,160,0)');
      ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(bx, FACE.blushY, 54, 0, 7); ctx.fill();
    }
  }

  /* ---- 眉毛 0..5：自然/平眉/彎月/英氣/細眉/無辜 ---- */
  const browStyles = [
    { lift: 13, thick: 10, len: 66, droop: 5 }, { lift: 5, thick: 11, len: 68, droop: 1 },
    { lift: 20, thick: 8.5, len: 66, droop: 10 }, { lift: 10, thick: 12.5, len: 70, droop: -3 },
    { lift: 15, thick: 6, len: 62, droop: 8 }, { lift: 16, thick: 8.5, len: 60, droop: 15 },
  ];
  const bs = browStyles[clamp(d.brow, 0, 5)];
  const browCol = shade(d.hairColor, -95);
  let browLift = 0, browAngle = 0;
  if (expr === 5) browLift = -14;                 // 驚訝抬眉
  if (expr === 9) { browLift = 8; browAngle = 0.38; }   // 生氣壓眉
  if (expr === 10) { browLift = -6; browAngle = -0.30; } // 難過八字眉
  if (expr === 7) browLift = 5;                   // 冷酷
  ctx.strokeStyle = rgba(browCol, 0.88); ctx.lineCap = 'round';
  for (const s of [-1, 1]) {
    const bx = cx + s * FACE.eyeDX, by = FACE.browY + browLift;
    ctx.lineWidth = bs.thick;
    ctx.beginPath();
    ctx.moveTo(bx - s * bs.len * 0.42, by + bs.droop * 0.4 + s * s * browAngle * 10);
    ctx.quadraticCurveTo(bx, by - bs.lift, bx + s * bs.len * 0.58, by + bs.droop - browAngle * 14);
    ctx.stroke();
    ctx.lineWidth = bs.thick * 0.45;              // 眉尾收細
    ctx.beginPath();
    ctx.moveTo(bx + s * bs.len * 0.30, by - bs.lift * 0.45 + bs.droop * 0.4);
    ctx.quadraticCurveTo(bx + s * bs.len * 0.55, by + bs.droop * 0.7 - browAngle * 12,
      bx + s * bs.len * 0.72, by + bs.droop + 3 - browAngle * 16);
    ctx.stroke();
  }

  /* ---- 眼睛 ---- */
  const es = EYE_STYLES[clamp(d.eye, 0, 7)];
  const drawEye = (s, mode) => {   // mode: open|closed|happy|half|heart
    const ex = cx + s * FACE.eyeDX, ey = FACE.eyeY;
    ctx.save(); ctx.translate(ex, ey); ctx.scale(s, 1); ctx.rotate(es.tilt);  // local +x = 眼尾方向
    // 眼影
    const sg = ctx.createRadialGradient(0, -es.h * 0.7, 4, 0, -es.h * 0.7, es.w * 0.85);
    sg.addColorStop(0, 'rgba(214,150,160,.20)'); sg.addColorStop(1, 'rgba(214,150,160,0)');
    ctx.fillStyle = sg; ctx.beginPath(); ctx.ellipse(0, -es.h * 0.55, es.w * 0.8, es.h * 0.75, 0, 0, 7); ctx.fill();
    if (mode === 'closed' || mode === 'happy') {
      ctx.strokeStyle = '#3a2a2e'; ctx.lineWidth = es.lash; ctx.lineCap = 'round';
      ctx.beginPath();
      if (mode === 'happy') { ctx.moveTo(-es.w * 0.48, 4); ctx.quadraticCurveTo(0, -es.h * 0.85, es.w * 0.48, 4); }
      else { ctx.moveTo(-es.w * 0.48, -3); ctx.quadraticCurveTo(0, es.h * 0.42, es.w * 0.48, -3); }
      ctx.stroke();
      // 下睫毛小點
      ctx.lineWidth = 2.4;
      for (const fx of [-0.3, 0, 0.3]) {
        ctx.beginPath(); ctx.moveTo(es.w * fx, es.h * 0.30);
        ctx.lineTo(es.w * fx + 2, es.h * 0.30 + 6); ctx.stroke();
      }
      ctx.restore(); return;
    }
    const openH = mode === 'half' ? es.h * 0.52 : es.h;
    // 眼白（杏仁形）
    ctx.beginPath();
    ctx.moveTo(-es.w * 0.52, 0);
    ctx.quadraticCurveTo(-es.w * 0.18, -openH * 0.72, es.w * 0.16, -openH * 0.62);
    ctx.quadraticCurveTo(es.w * 0.44, -openH * 0.42, es.w * 0.52, -openH * 0.05);
    ctx.quadraticCurveTo(es.w * 0.30, openH * 0.52, -es.w * 0.05, openH * 0.55);
    ctx.quadraticCurveTo(-es.w * 0.38, openH * 0.48, -es.w * 0.52, 0);
    ctx.closePath();
    ctx.fillStyle = '#fffdf8'; ctx.fill();
    ctx.save(); ctx.clip();
    // 虹膜
    const ir = openH * es.iris, ix = 1.5, iy = -openH * 0.06;
    const ig = ctx.createRadialGradient(ix, iy - ir * 0.3, ir * 0.15, ix, iy, ir);
    ig.addColorStop(0, shade(d.iris, 52)); ig.addColorStop(0.55, d.iris); ig.addColorStop(1, shade(d.iris, -58));
    ctx.fillStyle = ig; ctx.beginPath(); ctx.arc(ix, iy, ir, 0, 7); ctx.fill();
    ctx.strokeStyle = 'rgba(40,24,20,.55)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(ix, iy, ir - 1, 0, 7); ctx.stroke();
    // 虹膜放射紋
    ctx.strokeStyle = rgba(shade(d.iris, -34), 0.35); ctx.lineWidth = 1.6;
    for (let k = 0; k < 14; k++) {
      const a = k / 14 * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(ix + Math.cos(a) * ir * 0.48, iy + Math.sin(a) * ir * 0.48);
      ctx.lineTo(ix + Math.cos(a) * ir * 0.92, iy + Math.sin(a) * ir * 0.92);
      ctx.stroke();
    }
    if (mode === 'heart') {   // 心動：粉色愛心瞳孔
      ctx.fillStyle = '#ef6f9c';
      const hx = ix, hy = iy + ir * 0.08, hs = ir * 0.52;
      ctx.beginPath();
      ctx.moveTo(hx, hy + hs * 0.85);
      ctx.bezierCurveTo(hx - hs * 1.25, hy - hs * 0.15, hx - hs * 0.55, hy - hs * 1.05, hx, hy - hs * 0.35);
      ctx.bezierCurveTo(hx + hs * 0.55, hy - hs * 1.05, hx + hs * 1.25, hy - hs * 0.15, hx, hy + hs * 0.85);
      ctx.fill();
    } else {
      ctx.fillStyle = '#241a1c'; ctx.beginPath(); ctx.arc(ix, iy, ir * 0.46, 0, 7); ctx.fill();
    }
    // 高光
    ctx.fillStyle = 'rgba(255,255,255,.95)';
    ctx.beginPath(); ctx.arc(ix - ir * 0.34, iy - ir * 0.38, ir * 0.24, 0, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,.65)';
    ctx.beginPath(); ctx.arc(ix + ir * 0.38, iy + ir * 0.34, ir * 0.13, 0, 7); ctx.fill();
    // 上眼瞼陰影
    const lg = ctx.createLinearGradient(0, -openH * 0.75, 0, openH * 0.1);
    lg.addColorStop(0, 'rgba(90,50,45,.28)'); lg.addColorStop(1, 'rgba(90,50,45,0)');
    ctx.fillStyle = lg; ctx.fillRect(-es.w * 0.6, -openH * 0.8, es.w * 1.2, openH * 0.95);
    ctx.restore();
    // 上睫毛線 + 眼尾
    ctx.strokeStyle = '#33242a'; ctx.lineCap = 'round'; ctx.lineWidth = es.lash;
    ctx.beginPath();
    ctx.moveTo(-es.w * 0.52, 0);
    ctx.quadraticCurveTo(-es.w * 0.15, -openH * 0.78, es.w * 0.18, -openH * 0.66);
    ctx.quadraticCurveTo(es.w * 0.46, -openH * 0.46, es.w * 0.52 + es.wing, -openH * 0.16 - es.wing * 0.35);
    ctx.stroke();
    // 上睫毛尖刺（外側三根）
    ctx.strokeStyle = '#2e2026'; ctx.lineWidth = 4;
    for (const fx of [0.05, 0.20, 0.35, 0.48]) {
      ctx.beginPath();
      ctx.moveTo(es.w * fx, -openH * (0.70 - fx * 0.38));
      ctx.lineTo(es.w * fx + 6, -openH * (0.70 - fx * 0.38) - 12);
      ctx.stroke();
    }
    // 雙眼皮摺線
    ctx.strokeStyle = 'rgba(120,72,64,.50)'; ctx.lineWidth = 3.4;
    ctx.beginPath();
    ctx.moveTo(-es.w * 0.40, -openH * 0.82);
    ctx.quadraticCurveTo(0, -openH * 1.18, es.w * 0.42, -openH * 0.84);
    ctx.stroke();
    // 下眼線 + 下睫毛
    ctx.strokeStyle = 'rgba(120,72,64,.45)'; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-es.w * 0.34, openH * 0.52);
    ctx.quadraticCurveTo(es.w * 0.05, openH * 0.74, es.w * 0.40, openH * 0.34);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(51,36,42,.75)'; ctx.lineWidth = 2.8;
    for (const fx of [-0.22, 0.02, 0.26]) {
      ctx.beginPath();
      ctx.moveTo(es.w * fx, openH * 0.60);
      ctx.lineTo(es.w * fx + 2, openH * 0.60 + 8);
      ctx.stroke();
    }
    ctx.restore();
  };
  let eyeL = 'open', eyeR = 'open';
  if (expr === 1) { eyeL = eyeR = 'happy'; }
  if (expr === 3) eyeR = 'closed';                       // 眨眼（右眼）
  if (expr === 8) { eyeL = eyeR = 'half'; }
  if (expr === 13) { eyeL = eyeR = 'heart'; }
  if (expr === 11) eyeL = 'closed';                      // 飛吻閉一隻眼
  drawEye(-1, eyeL); drawEye(1, eyeR);

  /* ---- 鼻子 0..4：小巧/挺鼻/圓鼻/精緻/淡淡 ---- */
  const nose = clamp(d.nose, 0, 4);
  // 鼻子只用柔和陰影塑形（不用硬線、不用凸起幾何）
  const noseShade = (x, y, rx, ry, a) => {
    const rg = ctx.createRadialGradient(x, y, 2, x, y, rx);
    rg.addColorStop(0, `rgba(158,102,84,${a})`); rg.addColorStop(1, 'rgba(158,102,84,0)');
    ctx.save(); ctx.translate(x, y); ctx.scale(1, ry / rx); ctx.translate(-x, -y);
    ctx.fillStyle = rg; ctx.beginPath(); ctx.arc(x, y, rx, 0, 7); ctx.fill(); ctx.restore();
  };
  /* V3.8 五種鼻型肉眼可辨：鼻樑寬/長/陰影、鼻頭大小、鼻翼寬、鼻孔大小全不同
     0小巧(窄短) 1挺鼻(長直高光+深側影) 2圓鼻(寬鼻翼大鼻頭) 3精緻(細長尖) 4淡淡(幾乎無影) */
  const NP = [
    { bridgeDX: 9,  bridgeLen: 30, shade: 0.16, tipR: 10, wingDX: 15, nostrilDX: 7,  nostrilR: 3.0 },
    { bridgeDX: 11, bridgeLen: 58, shade: 0.34, tipR: 12, wingDX: 18, nostrilDX: 9,  nostrilR: 3.6 },
    { bridgeDX: 16, bridgeLen: 34, shade: 0.22, tipR: 19, wingDX: 26, nostrilDX: 14, nostrilR: 5.2 },
    { bridgeDX: 7,  bridgeLen: 48, shade: 0.26, tipR: 8,  wingDX: 13, nostrilDX: 6,  nostrilR: 2.6 },
    { bridgeDX: 9,  bridgeLen: 20, shade: 0.05, tipR: 9,  wingDX: 14, nostrilDX: 7,  nostrilR: 2.2 },
  ][nose];
  noseShade(cx + NP.bridgeDX, FACE.noseY - NP.bridgeLen * 0.55, NP.bridgeDX * 0.95, NP.bridgeLen, NP.shade);
  noseShade(cx - NP.bridgeDX, FACE.noseY - NP.bridgeLen * 0.55, NP.bridgeDX * 0.95, NP.bridgeLen, NP.shade * 0.68);
  // 鼻樑中央高光（挺鼻/精緻最明顯，淡淡幾乎沒有）
  glow(cx, FACE.noseY - NP.bridgeLen * 0.52, Math.max(4, NP.bridgeDX * 0.62), NP.bridgeLen * 0.52,
    [0.30, 0.62, 0.34, 0.52, 0.08][nose]);
  noseShade(cx, FACE.noseY + 10, NP.wingDX + 4, 8, nose === 4 ? 0.06 : 0.20);   // 鼻下影
  ctx.fillStyle = nose === 4 ? 'rgba(146,92,76,.22)' : 'rgba(138,84,68,.55)';
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(cx + s * NP.nostrilDX, FACE.noseY + 5, NP.nostrilR, NP.nostrilR * 0.72, s * 0.4, 0, 7);
    ctx.fill();
    noseShade(cx + s * NP.wingDX, FACE.noseY + 1, nose === 2 ? 13 : 8, 7, nose === 4 ? 0.04 : 0.18);   // 鼻翼
    // 鼻翼弧線（圓鼻最寬最明顯）
    ctx.strokeStyle = `rgba(150,96,78,${[0.30, 0.36, 0.48, 0.28, 0.08][nose]})`;
    ctx.lineWidth = nose === 2 ? 4.2 : 3.0;
    ctx.beginPath();
    ctx.arc(cx + s * NP.nostrilDX, FACE.noseY - 2, NP.wingDX - NP.nostrilDX + 5,
      s > 0 ? -0.5 : Math.PI - 1.1, s > 0 ? 1.1 : Math.PI + 0.5, s < 0);
    ctx.stroke();
  }
  glow(cx, FACE.noseY - 8, NP.tipR, NP.tipR * 0.8, glossA * (nose === 4 ? 0.3 : 1.0));   // 鼻頭高光

  /* ---- 嘴巴（依表情；畫高補償球面壓縮） ---- */
  const lip = d.lip, lipDark = shade(lip, -46), my = FACE.mouthY;
  const lips = (w, open, smile) => {
    // 上唇（豐盈、唇峰明顯）
    const lg1 = ctx.createLinearGradient(0, my - 22, 0, my + 8);
    lg1.addColorStop(0, shade(lip, 14)); lg1.addColorStop(1, lip);
    ctx.fillStyle = lg1;
    ctx.beginPath();
    ctx.moveTo(cx - w, my + 1);
    ctx.quadraticCurveTo(cx - w * 0.52, my - 21 - smile * 2, cx - w * 0.17, my - 12);
    ctx.quadraticCurveTo(cx, my - 20, cx + w * 0.17, my - 12);
    ctx.quadraticCurveTo(cx + w * 0.52, my - 21 - smile * 2, cx + w, my + 1);
    ctx.quadraticCurveTo(cx + w * 0.5, my + 6 + open, cx, my + 7 + open);
    ctx.quadraticCurveTo(cx - w * 0.5, my + 6 + open, cx - w, my + 1);
    ctx.fill();
    // 下唇（更飽滿）
    const lg2 = ctx.createLinearGradient(0, my, 0, my + 48);
    lg2.addColorStop(0, shade(lip, 22)); lg2.addColorStop(0.55, lip); lg2.addColorStop(1, shade(lip, -12));
    ctx.fillStyle = lg2;
    ctx.beginPath();
    ctx.moveTo(cx - w * 0.94, my + 4 + open * 0.6);
    ctx.quadraticCurveTo(cx - w * 0.4, my + 44 + open, cx, my + 46 + open);
    ctx.quadraticCurveTo(cx + w * 0.4, my + 44 + open, cx + w * 0.94, my + 4 + open * 0.6);
    ctx.quadraticCurveTo(cx, my + 16 + open * 0.7, cx - w * 0.94, my + 4 + open * 0.6);
    ctx.fill();
    // 唇線與高光
    ctx.strokeStyle = rgba(lipDark, 0.65); ctx.lineWidth = 2.6;
    ctx.beginPath(); ctx.moveTo(cx - w, my);
    ctx.quadraticCurveTo(cx, my + 6 + open * 0.8, cx + w, my); ctx.stroke();
    glow(cx, my + 17 + open * 0.5, w * 0.42, 7, 0.35);
  };
  const openMouth = (w, h, tongue) => {
    ctx.fillStyle = '#8a4450';
    ctx.beginPath(); ctx.ellipse(cx, my + 6, w, h, 0, 0, 7); ctx.fill();
    ctx.fillStyle = '#fff8f2';   // 上排牙齒
    ctx.beginPath(); ctx.ellipse(cx, my + 6 - h * 0.62, w * 0.82, h * 0.34, 0, 0, Math.PI); ctx.fill();
    ctx.fillStyle = '#e88aa0';   // 舌頭
    ctx.beginPath(); ctx.ellipse(cx, my + 6 + h * 0.55, w * 0.62, h * 0.42, 0, Math.PI, 0); ctx.fill();
    ctx.strokeStyle = lip; ctx.lineWidth = 6;
    ctx.beginPath(); ctx.ellipse(cx, my + 6, w + 3, h + 3, 0, 0, 7); ctx.stroke();
    if (tongue) {
      ctx.fillStyle = '#f096ac';
      ctx.beginPath();
      ctx.moveTo(cx - 13, my + 12); ctx.quadraticCurveTo(cx - 15, my + 46, cx, my + 50);
      ctx.quadraticCurveTo(cx + 15, my + 46, cx + 13, my + 12); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(190,90,115,.6)'; ctx.lineWidth = 2.4;
      ctx.beginPath(); ctx.moveTo(cx, my + 18); ctx.lineTo(cx, my + 42); ctx.stroke();
    }
  };
  switch (expr) {
    case 0: lips(50, 2, 1); break;                                   // 溫柔微笑
    case 1: openMouth(35, 30, false); break;                         // 開心大笑
    case 2: lips(35, 7, 2); break;                                   // 甜笑
    case 3: lips(37, 3, 1); break;                                   // 眨眼
    case 4: lips(25, 1, 0.5); break;                                 // 害羞小嘴
    case 5: openMouth(18, 24, false); break;                         // 驚訝 O
    case 6: {                                                        // 嘟嘴
      ctx.fillStyle = lip;
      ctx.beginPath(); ctx.ellipse(cx, my + 4, 22, 19, 0, 0, 7); ctx.fill();
      ctx.strokeStyle = rgba(lipDark, 0.7); ctx.lineWidth = 3;
      ctx.beginPath(); ctx.ellipse(cx, my + 4, 8, 6.5, 0, 0, 7); ctx.stroke();
      glow(cx - 5, my - 3, 8, 5, 0.4); break;
    }
    case 7: {                                                        // 冷酷：平直微抿
      ctx.strokeStyle = rgba(lipDark, 0.85); ctx.lineWidth = 5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx - 24, my + 4); ctx.quadraticCurveTo(cx, my + 1, cx + 24, my + 3); ctx.stroke();
      ctx.fillStyle = rgba(lip, 0.75);
      ctx.beginPath(); ctx.ellipse(cx, my + 11, 19, 6, 0, 0, 7); ctx.fill(); break;
    }
    case 8: openMouth(12, 13, false); break;                         // 想睡小哈欠
    case 9: case 10: {                                               // 生氣/難過：下彎
      ctx.strokeStyle = rgba(lipDark, 0.9); ctx.lineWidth = 5.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx - 22, my + 14);
      ctx.quadraticCurveTo(cx, my - 2, cx + 22, my + 14); ctx.stroke();
      ctx.fillStyle = rgba(lip, 0.8);
      ctx.beginPath(); ctx.ellipse(cx, my + 17, 17, 6, 0, 0, 7); ctx.fill(); break;
    }
    case 11: {                                                       // 飛吻：噘嘴愛心
      ctx.fillStyle = lip;
      ctx.beginPath(); ctx.ellipse(cx + 6, my + 3, 14, 12, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#ef6f9c';
      const hx = cx + 52, hy = my - 26, hs = 13;
      ctx.beginPath();
      ctx.moveTo(hx, hy + hs * 0.9);
      ctx.bezierCurveTo(hx - hs * 1.3, hy - hs * 0.1, hx - hs * 0.55, hy - hs * 1.1, hx, hy - hs * 0.35);
      ctx.bezierCurveTo(hx + hs * 0.55, hy - hs * 1.1, hx + hs * 1.3, hy - hs * 0.1, hx, hy + hs * 0.9);
      ctx.fill(); break;
    }
    case 12: openMouth(28, 21, true); break;                         // 吐舌
    case 13: openMouth(31, 25, false); break;                        // 心動
    case 14: {                                                       // 壞笑：不對稱上揚
      ctx.strokeStyle = rgba(lipDark, 0.9); ctx.lineWidth = 5.5; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(cx - 26, my + 8);
      ctx.quadraticCurveTo(cx + 4, my + 14, cx + 28, my - 6); ctx.stroke();
      ctx.fillStyle = rgba(lip, 0.85);
      ctx.beginPath(); ctx.ellipse(cx + 2, my + 13, 20, 6.5, -0.12, 0, 7); ctx.fill(); break;
    }
    default: lips(35, 0, 0.3); break;                                // 平靜
  }
}

/* 臉部貼圖快取（欄位不變就不重畫；Node 無 document 回傳 null） */
let faceTexCache = { key: '', tex: null };
function faceTexture(d) {
  if (!hasDocument) return null;
  const key = [d.skin, d.skinGloss, d.expr, d.eye, d.iris, d.brow, d.nose, d.lip, d.blush, d.hairColor].join('|');
  if (faceTexCache.key === key && faceTexCache.tex) return faceTexCache.tex;
  const cv = document.createElement('canvas'); cv.width = cv.height = 1024;
  drawFace(cv.getContext('2d'), d);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  if (faceTexCache.tex) faceTexCache.tex.dispose();
  faceTexCache = { key, tex };
  return tex;
}

/* ============================================================================
   布料貼圖：種子衣物程序化花紋；上傳照片 cover 裁進 512 canvas 當布料。
   hue 用 ctx.filter hue-rotate（不支援的瀏覽器自動略過），tint 疊色。
   以 item id+hue+tint+img 長度快取；材質用 clone 設定 repeat，clone 隨重建釋放。
   ========================================================================== */
const fabricCache = new Map();   // key -> THREE.CanvasTexture（本體，不直接掛材質）
const fabricClones = new Map();  // key -> Set<clone>（照片非同步載入完成時通知 clone 更新）
function drawSeedFabric(ctx, kind, base, S) {
  ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);
  const dark = shade(base, -34), light = shade(base, 30);
  let seed = 13; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  if (kind === 'dress' || kind === 'dress2') {          // 碎花小圓點
    for (let i = 0; i < 130; i++) {
      const x = rnd() * S, y = rnd() * S, r = 4 + rnd() * 7;
      ctx.fillStyle = i % 3 ? 'rgba(255,255,255,.75)' : rgba(light, 0.9);
      for (let p = 0; p < 5; p++) {
        const a = p / 5 * Math.PI * 2;
        ctx.beginPath(); ctx.arc(x + Math.cos(a) * r * 0.75, y + Math.sin(a) * r * 0.75, r * 0.55, 0, 7); ctx.fill();
      }
      ctx.fillStyle = '#f7d774'; ctx.beginPath(); ctx.arc(x, y, r * 0.34, 0, 7); ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,255,255,.16)';
    for (let i = 0; i < 60; i++) { ctx.beginPath(); ctx.arc(rnd() * S, rnd() * S, 2.2, 0, 7); ctx.fill(); }
  } else if (kind === 'knit') {                          // 粉色針織直紋
    for (let x = 0; x < S; x += 18) {
      ctx.fillStyle = 'rgba(255,255,255,.30)'; ctx.fillRect(x, 0, 6, S);
      ctx.fillStyle = rgba(dark, 0.35); ctx.fillRect(x + 11, 0, 4, S);
    }
    ctx.fillStyle = 'rgba(255,240,245,.85)';
    for (let i = 0; i < 8; i++) {                        // 小星星
      const x = 40 + rnd() * (S - 80), y = 40 + rnd() * (S - 80);
      ctx.beginPath();
      for (let p = 0; p < 10; p++) {
        const a = p / 10 * Math.PI * 2 - Math.PI / 2, r = p % 2 ? 5 : 12;
        ctx[p ? 'lineTo' : 'moveTo'](x + Math.cos(a) * r, y + Math.sin(a) * r);
      }
      ctx.closePath(); ctx.fill();
    }
  } else if (kind === 'sweater') {                       // V3.3 淺藍寬鬆毛衣：細針織+柔和垂墜陰影
    for (let x = 0; x < S; x += 7) {
      ctx.fillStyle = 'rgba(255,255,255,.11)'; ctx.fillRect(x, 0, 2.4, S);
      ctx.fillStyle = rgba(dark, 0.11); ctx.fillRect(x + 4, 0, 2, S);
    }
    for (let y = 0; y < S; y += 9) {
      ctx.fillStyle = 'rgba(90,120,150,.10)'; ctx.fillRect(0, y, S, 2);
    }
    for (let i = 0; i < 2200; i++) {                     // 毛絨感噪點
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.13)' : 'rgba(80,110,140,.11)';
      ctx.fillRect(rnd() * S, rnd() * S, 3, 1.6);
    }
    for (let x = 0; x < S; x += 86) {                    // 垂墜摺影
      const g = ctx.createLinearGradient(x, 0, x + 86, 0);
      g.addColorStop(0, 'rgba(70,100,130,.045)'); g.addColorStop(0.5, 'rgba(255,255,255,.02)');
      g.addColorStop(1, 'rgba(70,100,130,.045)');
      ctx.fillStyle = g; ctx.fillRect(x, 0, 86, S);
    }
  } else if (kind === 'longskirt') {                    // V3.3 淺灰長裙：細織紋+垂直柔褶
    for (let i = 0; i < 2600; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.14)' : 'rgba(90,90,95,.12)';
      ctx.fillRect(rnd() * S, rnd() * S, 3, 1.6);
    }
    for (let x = 0; x < S; x += 64) {
      const g = ctx.createLinearGradient(x, 0, x + 64, 0);
      g.addColorStop(0, 'rgba(80,80,88,.20)'); g.addColorStop(0.45, 'rgba(255,255,255,.06)');
      g.addColorStop(1, 'rgba(80,80,88,.20)');
      ctx.fillStyle = g; ctx.fillRect(x, 0, 64, S);
    }
  } else if (kind === 'socks') {                        // V3.3 白襪：羅紋
    for (let x = 0; x < S; x += 12) {
      ctx.fillStyle = 'rgba(150,165,185,.50)'; ctx.fillRect(x, 0, 3.4, S);
      ctx.fillStyle = 'rgba(255,255,255,.7)'; ctx.fillRect(x + 5, 0, 3, S);
    }
  } else if (kind === 'jeans') {                         // 丹寧細織紋（低對比，殼/褲管密度差不形成邊界）
    for (let i = -S; i < S; i += 5) {
      ctx.strokeStyle = i % 10 ? 'rgba(255,255,255,.055)' : 'rgba(20,40,80,.10)';
      ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + S * 0.5, S); ctx.stroke();
    }
    for (let i = 0; i < 1800; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.05)' : 'rgba(15,30,60,.06)';
      ctx.fillRect(rnd() * S, rnd() * S, 3, 1.4);
    }
    // V3.5 不在布料貼圖裡畫車線（重複後會變成奇怪的直線）；口袋/腰頭另有幾何線
  } else if (kind === 'skirt') {                         // 白色百褶陰影
    for (let x = 0; x < S; x += 42) {
      const g = ctx.createLinearGradient(x, 0, x + 42, 0);
      g.addColorStop(0, 'rgba(198,160,180,.45)'); g.addColorStop(0.45, 'rgba(255,255,255,0)');
      g.addColorStop(1, 'rgba(198,160,180,.45)');
      ctx.fillStyle = g; ctx.fillRect(x, 0, 42, S);
    }
  } else if (kind === 'blouse') {                        // 米白細格紋
    ctx.strokeStyle = 'rgba(210,185,160,.35)'; ctx.lineWidth = 2;
    for (let i = 0; i <= S; i += 36) {
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, S); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(0, i); ctx.lineTo(S, i); ctx.stroke();
    }
  } else if (kind === 'coat') {                          // 駝色毛呢噪點
    for (let i = 0; i < 2600; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(255,240,220,.13)' : 'rgba(90,60,35,.13)';
      ctx.fillRect(rnd() * S, rnd() * S, 3, 2);
    }
  } else if (kind === 'heels' || kind === 'bag') {      // 粉白柔光漸層
    const g = ctx.createLinearGradient(0, 0, S, S);
    g.addColorStop(0, rgba(light, 0.55)); g.addColorStop(0.5, 'rgba(255,255,255,0)');
    g.addColorStop(1, rgba(dark, 0.35));
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  } else if (kind === 'headband') {                      // 珍珠金
    const g = ctx.createLinearGradient(0, 0, S, 0);
    g.addColorStop(0, rgba(dark, 0.5)); g.addColorStop(0.5, 'rgba(255,250,235,.65)');
    g.addColorStop(1, rgba(dark, 0.5));
    ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  } else {                                               // 一般衣物：柔和織紋
    for (let i = 0; i < 1500; i++) {
      ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.06)';
      ctx.fillRect(rnd() * S, rnd() * S, 4, 2);
    }
  }
}
function fabricKey(item) {
  return [item.id || item.name, item.hue || 0, item.tint || 0, item.tintColor || '',
    item.img ? item.img.length : 0, 'v35'].join('|');
}
function rgbHex(r, g, b) {
  const c = v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
  return '#' + c(r) + c(g) + c(b);
}
/* V3.5 上傳照片 → 卡通化布料（接近真實但乾淨）：
   不再整張照片 cover 拉伸重複（衣架/白襯衫/陰影全混進來、花紋變形）。
   步驟：找衣物主體 bbox → 中央布料區統計主色 → 中央方形裁取花紋 →
   色階扁平化（以主色為基、只保留明暗階梯，彩色花紋保留量化原色）→
   鏡像平鋪成無縫 tile。既有已上傳衣物只有舊 img，載入時自動套用。 */
function paintUploadedFabric(ctx, S, img, item) {
  const maxD = 360, sc = Math.min(1, maxD / Math.max(img.width, img.height));
  const aw = Math.max(8, Math.round(img.width * sc)), ah = Math.max(8, Math.round(img.height * sc));
  const ac = document.createElement('canvas'); ac.width = aw; ac.height = ah;
  const actx = ac.getContext('2d', { willReadFrequently: true });
  actx.drawImage(img, 0, 0, aw, ah);
  const data = actx.getImageData(0, 0, aw, ah).data;
  // 衣物主體 bbox（去背圖用 alpha；未去背用全圖）
  let minX = aw, minY = ah, maxX = -1, maxY = -1, opaque = 0;
  for (let y = 0; y < ah; y++) for (let x = 0; x < aw; x++) {
    if (data[(y * aw + x) * 4 + 3] > 40) {
      opaque++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0 || opaque < aw * ah * 0.04) { minX = 0; minY = 0; maxX = aw - 1; maxY = ah - 1; }
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  // 中央布料區（避開袖子、衣架、領口白襯衫、下襬背景）統計主色
  const cx0 = minX + bw * 0.30, cx1 = minX + bw * 0.70;
  const cy0 = minY + bh * 0.18, cy1 = minY + bh * 0.84;
  const samples = [];
  for (let y = Math.floor(cy0); y < cy1; y += 2) for (let x = Math.floor(cx0); x < cx1; x += 2) {
    const i = (y * aw + x) * 4;
    if (data[i + 3] > 160) samples.push([data[i], data[i + 1], data[i + 2]]);
  }
  const lum = p => (p[0] + p[1] + p[2]) / 3, sat = p => Math.max(...p) - Math.min(...p);
  const whiteRatio = samples.length
    ? samples.filter(p => lum(p) > 232 && sat(p) < 30).length / samples.length : 0;
  let pool = samples;
  if (whiteRatio < 0.55) pool = pool.filter(p => !(lum(p) > 232 && sat(p) < 30));
  const darkRatio = pool.length ? pool.filter(p => lum(p) < 38).length / pool.length : 0;
  if (darkRatio < 0.35) pool = pool.filter(p => lum(p) >= 38);
  if (!pool.length) pool = samples.length ? samples : [[200, 180, 170]];
  const bins = new Map();
  for (const p of pool) {
    const k = (p[0] >> 5) + ',' + (p[1] >> 5) + ',' + (p[2] >> 5);
    if (!bins.has(k)) bins.set(k, [0, 0, 0, 0]);
    const b = bins.get(k); b[0] += p[0]; b[1] += p[1]; b[2] += p[2]; b[3]++;
  }
  let best = null;
  for (const b of bins.values()) if (!best || b[3] > best[3]) best = b;
  const base = [0, 1, 2].map(i => clamp(best[i] / best[3] * 1.16 + 6, 0, 255));
  const baseHex = rgbHex(base[0], base[1], base[2]);
  const baseLum = Math.max(24, lum(base)), baseSat = sat(base);
  // 中央方形裁取花紋（正方形裁取 → 花紋長寬比不變形）
  const crop = Math.max(24, Math.min(bw * 0.44, bh * 0.54));
  const ccx = minX + bw / 2, ccy = minY + bh * 0.47;
  const sx = clamp(ccx - crop / 2, 0, Math.max(0, aw - crop));
  const sy = clamp(ccy - crop / 2, 0, Math.max(0, ah - crop));
  const T = 256, tc = document.createElement('canvas'); tc.width = tc.height = T;
  const tctx = tc.getContext('2d', { willReadFrequently: true });
  tctx.drawImage(ac, sx, sy, crop, crop, 0, 0, T, T);
  const td = tctx.getImageData(0, 0, T, T), px = td.data;
  for (let i = 0; i < px.length; i += 4) {
    const r = px[i], g = px[i + 1], b = px[i + 2], a = px[i + 3];
    const p = [r, g, b], L = lum(p), st = sat(p);
    if (a < 60 || (L > 238 && st < 28 && whiteRatio < 0.55)) {
      // 背景/白襯衫/透明 → 主色淺階，不帶雜訊進布料
      px[i] = clamp(base[0] * 1.10, 0, 255); px[i + 1] = clamp(base[1] * 1.10, 0, 255);
      px[i + 2] = clamp(base[2] * 1.10, 0, 255); px[i + 3] = 255;
      continue;
    }
    // 明暗階梯扁平化：保留花紋凹凸，去除照片光影漸層
    let f = clamp(L / baseLum + 0.05, 0.76, 1.30);
    f = Math.round(f / 0.055) * 0.055;
    if (st > 78 && Math.abs(st - baseSat) > 46) {
      // 彩色花紋（碎花/印花）：保留量化原色，只壓明暗
      const q = v => clamp(Math.round(v / 36) * 36, 0, 255);
      px[i] = clamp(q(r) * (0.72 + f * 0.28), 0, 255);
      px[i + 1] = clamp(q(g) * (0.72 + f * 0.28), 0, 255);
      px[i + 2] = clamp(q(b) * (0.72 + f * 0.28), 0, 255);
    } else {
      // 單色織紋（毛衣菱格/丹寧/素面）：主色 × 明暗階 + 少量原色殘留保暖度
      px[i] = clamp(base[0] * f * 0.84 + r * 0.16, 0, 255);
      px[i + 1] = clamp(base[1] * f * 0.84 + g * 0.16, 0, 255);
      px[i + 2] = clamp(base[2] * f * 0.84 + b * 0.16, 0, 255);
    }
    px[i + 3] = 255;
  }
  tctx.putImageData(td, 0, 0);
  // 鏡像平鋪 → 無縫 tile（邊緣花紋連續，不出現貼圖接縫）
  const half = S / 2;
  ctx.save();
  ctx.drawImage(tc, 0, 0, half, half);
  ctx.translate(S, 0); ctx.scale(-1, 1); ctx.drawImage(tc, 0, 0, half, half);
  ctx.restore(); ctx.save();
  ctx.translate(0, S); ctx.scale(1, -1); ctx.drawImage(tc, 0, 0, half, half);
  ctx.translate(S, 0); ctx.scale(-1, 1); ctx.drawImage(tc, 0, 0, half, half);
  ctx.restore();
  // 細織紋噪點（卡通化後仍有布料感，不是塑膠平面）
  let seed = 41; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let i = 0; i < 2600; i++) {
    ctx.fillStyle = i % 2 ? 'rgba(255,255,255,.055)' : 'rgba(60,35,20,.05)';
    ctx.fillRect(rnd() * S, rnd() * S, 3, 1.5);
  }
  return baseHex;
}
function fabricTexture(item, helpers) {
  if (!hasDocument || !item) return null;
  const hue = item.hue || 0, tint = item.tint || 0;
  const key = fabricKey(item);
  if (fabricCache.has(key)) return fabricCache.get(key);
  const S = 512, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const kind = helpers.itemKind(item), base = effectiveBase(item, helpers);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  const paint = img => {
    // 先畫到暫存 canvas，hue-rotate 才不會把已畫內容重複套用
    const tmp = document.createElement('canvas'); tmp.width = tmp.height = S;
    const tctx = tmp.getContext('2d');
    let analyzed = null;
    if (img && !kind) {
      try { analyzed = paintUploadedFabric(tctx, S, img, item); }
      catch (e) { drawSeedFabric(tctx, null, base, S); }
    } else if (kind) {
      drawSeedFabric(tctx, kind, base, S);
    } else {
      tctx.fillStyle = base; tctx.fillRect(0, 0, S, S);
      drawSeedFabric(tctx, null, base, S);
    }
    ctx.save();
    ctx.clearRect(0, 0, S, S);
    try { if (hue && 'filter' in ctx) ctx.filter = `hue-rotate(${hue}deg)`; } catch (e) { /* 舊瀏覽器略過 */ }
    ctx.drawImage(tmp, 0, 0);
    ctx.restore();
    if (tint > 0 && item.tintColor) {
      ctx.fillStyle = rgba(item.tintColor, clamp(tint, 0, 100) / 100 * 0.55);
      ctx.fillRect(0, 0, S, S);
    }
    tex.needsUpdate = true;
    const clones = fabricClones.get(key);
    if (clones) clones.forEach(c => { c.needsUpdate = true; });
    if (analyzed && item._fabricBase !== analyzed) {
      item._fabricBase = analyzed;   // trim（領/襬/袖口）改用分析主色，重建一次
      if (state.inited) update();
    }
  };
  if (item.img && !kind) {
    ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);    // 分析完成前先用底色
    const img = new Image();
    img.onload = () => { paint(img); requestRender(); };
    img.onerror = () => paint(null);
    img.src = item.img;
  } else {
    paint(null);
  }
  fabricCache.set(key, tex);
  if (fabricCache.size > 40) {                          // 簡單上限，避免無限成長
    const first = fabricCache.keys().next().value;
    if (first !== key) { fabricCache.get(first).dispose(); fabricCache.delete(first); }
  }
  return tex;
}
/* 衣物材質：有貼圖用 clone（repeat 各自設定、隨重建釋放），Node/無圖用純色。
   V3.5 repeat 預設 1（軀幹殼 UV 已是 u≈3 圈、v≈2 高，花紋比例正確）；
   袖管/褲管/裙身由各 builder 傳 repeatY/repeatX 補長寬比。 */
function fabricMat(item, helpers, opts) {
  const o = opts || {};
  const base = effectiveBase(item, helpers);
  const tex = fabricTexture(item, helpers);
  const params = { roughness: o.roughness == null ? 0.86 : o.roughness, metalness: 0, vertexColors: true,
    side: o.doubleSide ? THREE.DoubleSide : THREE.FrontSide };
  if (tex) {
    const clone = tex.clone();
    const key = fabricKey(item);
    if (!fabricClones.has(key)) fabricClones.set(key, new Set());
    fabricClones.get(key).add(clone);
    clone.repeat.set(o.repeatX || 1, o.repeatY || 1);
    if (o.offsetX) clone.offset.x = o.offsetX;
    if (o.offsetY) clone.offset.y = o.offsetY;
    clone.needsUpdate = true;
    params.map = clone;
    params.color = new THREE.Color(o.colorMul || '#ffffff');
  } else {
    params.color = new THREE.Color(base);
  }
  if (o.emissiveScale) params.emissive = new THREE.Color(base).multiplyScalar(o.emissiveScale);
  const mat = new THREE.MeshStandardMaterial(params);
  mat.userData.ownMap = !!tex;      // dispose 時連 clone 一起釋放（本體在快取）
  return mat;
}
function solidMat(color, rough, doubleSide) {
  return stdMat(color, rough == null ? 0.8 : rough,
    doubleSide ? { side: THREE.DoubleSide } : null);
}
/* 羅紋材質（毛衣下襬/袖口/領口）：直向條紋貼圖，快取依顏色 */
let ribTexCache = { key: '', tex: null };
function ribMat(color) {
  if (!hasDocument) return solidMat(color, 0.9, true);
  if (ribTexCache.key !== color || !ribTexCache.tex) {
    const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = color; ctx.fillRect(0, 0, S, S);
    for (let x = 0; x < S; x += 16) {
      ctx.fillStyle = rgba(shade(color, -46), 0.55); ctx.fillRect(x, 0, 5, S);
      ctx.fillStyle = rgba(shade(color, 34), 0.5); ctx.fillRect(x + 8, 0, 4, S);
    }
    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(10, 1);
    tex.anisotropy = 4;
    if (ribTexCache.tex) ribTexCache.tex.dispose();
    ribTexCache = { key: color, tex };
  }
  const mat = new THREE.MeshStandardMaterial({ map: ribTexCache.tex, roughness: 0.92,
    metalness: 0, side: THREE.DoubleSide, vertexColors: true });
  mat.userData.cachedMap = true;
  return mat;
}

/* ============================================================================
   身體：平滑著色網格。頭（下巴收窄）、頸、軀幹 lathe、肩/臂/手、腿/腳、耳朵。
   永遠穿一層素色內搭（小可愛+內褲殼），脫衣也不是裸體，衣物自然蓋在上面。
   ========================================================================== */
function buildBody(m, cover) {
  const d = m.doll, g = new THREE.Group();
  const gloss = clamp(d.skinGloss, 0, 100) / 100;
  const skin = skinMat(d);
  skin.userData.shared = true;
  const skinShadow = skin;   // V3.9 耳內也用同一皮膚材質，不再有深一階色塊

  /* ---- 頭：球體 + 依臉型收下顎（中心 x=0，與頸/軀幹同軸） ---- */
  const headGeo = new THREE.SphereGeometry(1, 56, 40);
  {
    const pos = headGeo.attributes.position;
    const jawK = { oval: 0.30, egg: 0.19, round: 0.02, natural: 0.13 }[d.faceShape] ?? 0.19;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const t = clamp((-y - 0.08) / 0.82, 0, 1);           // 臉頰以下漸收
      x *= 1 - jawK * Math.pow(t, 1.7);
      x *= 1 + 0.022 * Math.exp(-Math.pow((y + 0.26) / 0.26, 2));   // 顴骨微隆
      z *= 1 - 0.05 * t * t;
      if (z > 0) z -= 0.020 * t * t;                       // 下巴微後收
      if (z > 0) {                                         // 側面臉型：眉/唇/下巴微凸
        const cxw = Math.exp(-Math.pow(x / 0.34, 2));
        z += cxw * (0.020 * Math.exp(-Math.pow((y - 0.10) / 0.16, 2))
          + 0.016 * Math.exp(-Math.pow((y + 0.52) / 0.13, 2))
          + 0.022 * Math.exp(-Math.pow((y + 0.80) / 0.14, 2)));
      }
      if (z > 0 && y > 0.25) z -= (y - 0.25) * 0.10;       // 額頭柔和後收（側面曲線）
      if (y < -0.88) y = -0.88 + (y + 0.88) * 0.70;        // 下巴底收圓
      pos.setXYZ(i, x, y, z);
    }
    headGeo.computeVertexNormals();
  }
  const faceTex = faceTexture(d);
  const headMat = faceTex
    ? new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.82 - gloss * 0.22, metalness: 0, emissive: new THREE.Color(d.skin), emissiveIntensity: 0.10 })
    : skin;
  if (faceTex) headMat.userData.cachedMap = true;
  const head = mesh(headGeo, headMat, 0, m.headCY, 0);
  head.scale.set(m.headR.x, m.headR.y, m.headR.z);
  g.add(head);
  // 鼻樑/鼻尖：小而圓的凸起，側面有鼻型、正面不搶五官
  /* V3.8 鼻型幾何隨選項變（側面高度/鼻頭/鼻翼都不同，不再只是貼圖陰影） */
  const noseGeoP = [
    { rx: 0.033, ry: 0.072, rz: 0.046, dy: -0.200, dz: 0.945, tip: 0.028, wing: 0.017 },
    { rx: 0.038, ry: 0.118, rz: 0.082, dy: -0.195, dz: 0.962, tip: 0.033, wing: 0.020 },
    { rx: 0.056, ry: 0.082, rz: 0.062, dy: -0.210, dz: 0.950, tip: 0.046, wing: 0.031 },
    { rx: 0.028, ry: 0.100, rz: 0.068, dy: -0.198, dz: 0.955, tip: 0.025, wing: 0.015 },
    { rx: 0.027, ry: 0.060, rz: 0.036, dy: -0.205, dz: 0.932, tip: 0.023, wing: 0.013 },
  ][clamp(d.nose, 0, 4)];
  const noseMat = skin;   // V3.9 鼻子與臉同一皮膚材質
  const nose = ellipsoid(noseMat, noseGeoP.rx, noseGeoP.ry, noseGeoP.rz,
    0, m.headCY + noseGeoP.dy, m.headR.z * noseGeoP.dz);
  nose.rotation.x = 0.38;
  g.add(nose);
  g.add(ellipsoid(noseMat, noseGeoP.tip, noseGeoP.tip * 0.82, noseGeoP.tip * 0.9,
    0, m.headCY - 0.262, m.headR.z * noseGeoP.dz + noseGeoP.rz * 0.30));   // 鼻頭
  for (const s of [-1, 1])
    g.add(ellipsoid(noseMat, noseGeoP.wing * 0.9, noseGeoP.wing * 0.72, noseGeoP.wing * 0.8,
      s * (noseGeoP.rx + noseGeoP.wing * 0.30), m.headCY - 0.272,
      m.headR.z * noseGeoP.dz + noseGeoP.rz * 0.02));   // 鼻翼貼臉不凸成球

  /* ---- 耳朵 ---- */
  const earScale = 0.62 + clamp(d.earSize, 0, 100) / 100 * 0.85;
  const earY = m.headCY - 0.01 + (clamp(d.earPos, 0, 100) - 50) * 0.0045;
  const earTilt = (clamp(d.earRot, 0, 100) - 50) * 0.007;
  for (const s of [-1, 1]) {
    if (d.elf) {
      const len = 0.62 * earScale;
      const tiltA = 0.60 + earTilt;
      const base = V3(s * m.headR.x * 0.82, earY - 0.05, -0.03);
      const dir = V3(s * Math.cos(tiltA), Math.sin(tiltA), -0.10).normalize();
      const mid = base.clone().addScaledVector(dir, len * 0.52); mid.z -= 0.03;
      const tip = base.clone().addScaledVector(dir, len); tip.z -= 0.08;
      g.add(taperedTube(skin, [base, mid, tip],
        t => profileAt([[0, 0.100 * earScale], [0.35, 0.084 * earScale],
          [0.72, 0.050 * earScale], [1, 0.010]], t),
        { segs: 26, radial: 16, zFlat: 0.48, capStart: false }));
      const iBase = base.clone(); iBase.z += 0.042; iBase.y += 0.014;
      const iMid = mid.clone(); iMid.z += 0.034;
      const iTip = base.clone().addScaledVector(dir, len * 0.78); iTip.z -= 0.01;
      g.add(taperedTube(skinShadow, [iBase, iMid, iTip],
        t => profileAt([[0, 0.050 * earScale], [0.6, 0.032 * earScale], [1, 0.006]], t),
        { segs: 20, radial: 12, zFlat: 0.4, capStart: false }));
    } else {
      const ear = ellipsoid(skin, 0.046 * earScale, 0.098 * earScale, 0.074 * earScale,
        s * m.headR.x * 0.90, earY, -0.04);
      ear.rotation.z = -s * (0.10 + earTilt);
      g.add(ear);
      g.add(ellipsoid(skinShadow, 0.028 * earScale, 0.060 * earScale, 0.044 * earScale,
        s * (m.headR.x * 0.90 + 0.026 * earScale), earY, -0.018));
    }
  }

  /* ---- 頸 + 斜方肌：頭-頸-肩一條中心線，肩線平滑下斜 ---- */
  /* V3.8 拉出頸長、斜方肌收窄下移：肩不再一路黏到脖子，鎖骨區留白 */
  /* V3.9 頸部有明確長度：頸柱由頸根到下巴下方，斜方肌只在後頸緩斜到肩頭，
     正面留鎖骨區，不再是一塊平板黏住脖子 */
  g.add(mesh(new THREE.CylinderGeometry(0.106, 0.142, 0.72, 28), skin,
    0, m.neckBaseY + 0.22, 0.008));
  for (const s of [-1, 1]) {
    /* V3.9.1 斜方肌收回身體輪廓內：舊版中心 z=-0.17、半徑 0.125 向後伸到
       z=-0.31，比衣身殼與袖管都更靠後，背面領口兩側冒出皮膚三角形 */
    const trapPts = [V3(s * 0.09, m.neckBaseY + 0.14, -0.095),
      V3(s * 0.26, m.shoulderY + 0.05, -0.095),
      V3(s * 0.44, m.shoulderY - 0.03, -0.075),
      V3(s * (m.shoulderX - 0.04), m.shoulderY - 0.11, -0.040)];
    g.add(taperedTube(skin, trapPts,
      t => profileAt([[0, 0.048], [0.4, 0.062], [0.75, 0.076], [1, 0.086]], t),
      { segs: 30, radial: 20, capStart: false, capEnd: false, zScale: 0.95 }));
  }
  // 肩頸過渡由斜方肌 + 軀幹殼肩斜 + 肩根一體管形成（不加橢球墊片）
  // 肩頸過渡由軀幹殼肩斜 + 斜方肌 + 三角肌形成（不再加斜坡橢球，會形成墊片）

  /* ---- 軀幹：與衣物共用的有機殼（offset 0）+ 胸/骨盆量體 ---- */
  /* V3.9 身體就是單一有機殼：胸丘/腰凹/雙瓣臀丘/臀溝/臀下皺褶都在殼上，
     不再疊骨盆橢球與腰腹橢球（舊版正是臀下鼓包與內褲破碎穿透的來源） */
  g.add(torsoShell(m, skin, m.hipY - 0.52, m.neckBaseY + 0.09, 0,
    { steps: 64, seg: 80, slopeScale: 1, slopeDrop: 0.12, dip: 0.10, crotchRecess: 0.12 }));

  /* ---- 手臂：一體變徑管垂放，與軀幹留間隙；手掌+手指自然大小 ---- */
  for (const s of [-1, 1]) {
    const sh = V3(s * m.arm.shoulder.x, m.arm.shoulder.y, m.arm.shoulder.z);
    const el = V3(s * m.arm.elbow.x, m.arm.elbow.y, m.arm.elbow.z);
    const wr = V3(s * m.arm.wrist.x, m.arm.wrist.y, m.arm.wrist.z);
    const upperMid = sh.clone().lerp(el, 0.42); upperMid.x += s * 0.010; upperMid.z += 0.022;
    const foreMid = el.clone().lerp(wr, 0.30); foreMid.z += 0.032;
    const u = m.armR.upper, f = m.armR.fore;
    /* V3.7 肩根一體管：中心線由胸骨內側出發，經鎖骨下、肩頭再接上臂，
       半徑在肩頭最大、向兩端漸收。舊版三角肌是獨立橢球掛在軀幹旁，
       與胸側之間留縫，看起來像斷肢；現在頸→斜方肌→肩頭→上臂連續，
       腋下在肩頭下方自然收合，手臂下段仍與軀幹留間隙。 */
    const yokePts = [
      V3(s * 0.30, m.shoulderY + 0.01, 0.0),
      V3(s * 0.46, m.shoulderY - 0.03, sh.z),
      V3(sh.x - s * 0.01, sh.y - 0.09, sh.z),
      upperMid, el, foreMid, wr,
    ];
    g.add(taperedTube(skin, yokePts,
      t => profileAt([[0, 0.100], [0.12, 0.128], [0.24, 0.138], [0.38, u * 1.00],
        [0.55, u * 0.86], [0.62, u * 0.78],
        [0.70, f * 1.08], [0.86, f * 0.86], [1, f * 0.64]], t),
      { segs: 64, radial: 30, capStart: false, zScale: 1.02 }));   // V3.9.1 肩頭球體感柔化、後伸收回袖管內
    // 手掌（掌心朝大腿、微前傾）+ 四指 + 拇指
    const handDir = wr.clone().sub(el).normalize();
    const side = V3(-handDir.y, handDir.x, 0).normalize();
    if (side.x * s < 0) side.negate();
    /* V3.8 手掌精細化：掌形+魚際+指節隆起，五指分開三段微彎+指甲，拇指兩段 */
    const palmC = wr.clone().addScaledVector(handDir, 0.140);
    const palm = ellipsoid(skin, 0.098, 0.158, 0.052, palmC.x, palmC.y, palmC.z + 0.006);   // V3.9 掌長約臉長 2/3、掌寬收窄
    palm.quaternion.setFromUnitVectors(V3(0, 1, 0), handDir.clone().negate());
    g.add(palm);
    const thenar = wr.clone().addScaledVector(handDir, 0.105)
      .addScaledVector(side, -s * 0.045); thenar.z += 0.020;
    const thenarM = ellipsoid(skin, 0.046, 0.088, 0.043, thenar.x, thenar.y, thenar.z);
    thenarM.quaternion.setFromUnitVectors(V3(0, 1, 0), handDir.clone().negate());
    g.add(thenarM);   // 拇指魚際肌
    const nailMat = solidMat('#f6d9d4', 0.42);
    const fingerBase = wr.clone().addScaledVector(handDir, 0.248);
    const fingerLens = [0.158, 0.178, 0.165, 0.125];   // V3.9.1 手指收短   // V3.9 食/中/無名/小指比例，中指最長、小指最短
    for (let i = 0; i < 4; i++) {
      const off = (i - 1.5) * 0.043;   // V3.9 手指併攏不張開如爪
      const a = fingerBase.clone().addScaledVector(side, off);
      const knuckle = ellipsoid(skin, 0.023, 0.026, 0.024, a.x, a.y, a.z + 0.004);
      g.add(knuckle);   // 指節隆起
      const mid = a.clone().addScaledVector(handDir, fingerLens[i] * 0.52)
        .addScaledVector(side, off * 0.04); mid.z += 0.010;   // 微彎（向掌心）
      const b = a.clone().addScaledVector(handDir, fingerLens[i])
        .addScaledVector(side, off * 0.06); b.z += 0.024;
      g.add(taperedTube(skin, [a, mid, b],
        t => profileAt([[0, 0.0245], [0.45, 0.0220], [0.75, 0.0190], [1, 0.0125]], t),   // V3.9.1 手指加粗不細長
        { segs: 16, radial: 12, capStart: false }));
      const nail = ellipsoid(nailMat, 0.013, 0.018, 0.006,
        b.x - handDir.x * 0.018, b.y - handDir.y * 0.018, b.z + 0.013);
      nail.quaternion.setFromUnitVectors(V3(0, 1, 0), handDir.clone().negate());
      g.add(nail);
    }
    const thumbA = wr.clone().addScaledVector(handDir, 0.092)
      .addScaledVector(side, -s * 0.058); thumbA.z += 0.030;
    const thumbMid = thumbA.clone().addScaledVector(handDir, 0.064)
      .addScaledVector(side, -s * 0.020); thumbMid.z += 0.022;
    const thumbB = thumbMid.clone().addScaledVector(handDir, 0.060)
      .addScaledVector(side, -s * 0.002); thumbB.z += 0.018;
    g.add(taperedTube(skin, [thumbA, thumbMid, thumbB],
      t => profileAt([[0, 0.029], [0.55, 0.025], [1, 0.015]], t),
      { segs: 14, radial: 12, capStart: false }));
    const thumbNail = ellipsoid(nailMat, 0.017, 0.023, 0.008,
      thumbB.x - handDir.x * 0.016, thumbB.y - handDir.y * 0.016, thumbB.z + 0.014);
    thumbNail.quaternion.setFromUnitVectors(V3(0, 1, 0), handDir.clone().negate());
    g.add(thumbNail);
  }

  /* ---- 腿：一體變徑管（大腿→膝→小腿肚→踝）+ 腳 ---- */
  for (const s of [-1, 1]) {
    const hip = V3(s * m.leg.hip.x, m.leg.hip.y + 0.08, 0);
    const knee = V3(s * m.leg.knee.x, m.leg.knee.y, m.leg.knee.z);
    const ank = V3(s * m.leg.ankle.x, m.leg.ankle.y - 0.14, 0.01);
    const thighMid = hip.clone().lerp(knee, 0.42); thighMid.z += 0.034;
    const aboveKnee = hip.clone().lerp(knee, 0.82); aboveKnee.z += 0.028;
    const calf = knee.clone().lerp(ank, 0.26); calf.z -= 0.082;   // 小腿肚後隆（上段）
    const shin = knee.clone().lerp(ank, 0.62); shin.z -= 0.018;
    const th = m.legR.thigh, ca = m.legR.calf;
    /* V4.0 腿剖面對照參考圖：大腿上段豐潤漸細、膝蓋收窄微凸、
       小腿肚上段隆起、向下收細到明顯變細的腳踝 */
    g.add(taperedTube(skin, [hip, thighMid, aboveKnee, knee, calf, shin, ank],
      t => profileAt([[0, th * 1.05], [0.16, th * 1.00], [0.34, th * 0.86], [0.46, th * 0.68],
        [0.525, th * 0.585], [0.60, ca * 1.02], [0.72, ca * 0.84], [0.88, ca * 0.58], [1, 0.072]], t),
      { segs: 64, radial: 26, capStart: false, zScale: 1.07, xScale: 0.96 }));
    // 膝蓋骨微凸 + 腳踝骨微凸（輕微層次，曲線讀得出來）
    g.add(ellipsoid(skin, 0.095, 0.105, 0.062, knee.x, knee.y + 0.01, knee.z + 0.078));
    for (const as of [-1, 1])
      g.add(ellipsoid(skin, 0.026, 0.034, 0.034, ank.x + as * 0.054, 0.29, 0.005));
    const footGeo = new THREE.SphereGeometry(1, 32, 24);
    {
      const pos = footGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const front = clamp((z - 0.12) / 0.88, 0, 1);
        const heelK = clamp((-z - 0.15) / 0.85, 0, 1);
        x *= (1 - 0.26 * front * front) * (1 - 0.30 * heelK * heelK);   // 趾端與腳跟收窄、足弓內收
        if (y < -0.52) y = -0.52 + (y + 0.52) * 0.30;         // 腳底壓平
        if (y > 0) y *= 1 - 0.36 * front;                     // 腳背向趾端漸低
        pos.setXYZ(i, x, y, z);
      }
      footGeo.computeVertexNormals();
    }
    const foot = mesh(footGeo, skin, ank.x, 0.104, 0.155);
    foot.scale.set(0.106, 0.142, 0.385);   // V3.9.1 腳長收短至自然比例，不再過長過扁
    g.add(foot);
    g.add(ellipsoid(skin, 0.078, 0.096, 0.080, ank.x, 0.098, -0.145));   // 腳跟（收進鞋跟杯內）
    g.add(ellipsoid(skin, 0.084, 0.072, 0.165, ank.x, 0.138, 0.055));    // 腳背隆起，踝到腳背平滑過渡
    /* V3.8 五趾分開：大拇趾最大靠內側，依序漸小後退，附趾甲 */
    const toeNailMat = solidMat('#f6d9d4', 0.42);
    for (let i = 0; i < 5; i++) {
      const inner = s > 0 ? i : 4 - i;   // 0=大拇趾（內側）
      const tr = [0.037, 0.029, 0.026, 0.023, 0.020][inner];
      const tx = ank.x + (i - 2) * 0.041;   // V3.9.1 腳趾併攏收短，不像小爪
      const tz = 0.508 - inner * 0.022;
      g.add(ellipsoid(skin, tr, tr * 0.80, tr * 1.45, tx, 0.050, tz));
      g.add(ellipsoid(toeNailMat, tr * 0.62, 0.009, tr * 0.85,
        tx, 0.052 + tr * 0.68, tz + tr * 0.80));
    }
  }

  /* ---- 預設粉色內衣褲底層（脫下所有衣物時就是這一套，貼合不破裂） ----
     V3.5 遮蔽規則：穿上裝/洋裝不畫胸衣、穿下裝/洋裝不畫內褲，
     肩帶/罩杯/褲邊不會從衣服外透出或穿出（任何角度）。 */
  const cv = cover || { showBra: true, showPanty: true };
  if (cv.showBra || cv.showPanty) {
    g.add(buildUnderwear(m, solidMat('#f2a7c3', 0.82, { side: THREE.DoubleSide }),
      solidMat('#e58cae', 0.82), LAYER.under, cv));
  }
  /* V3.9 全身同一皮膚材質（見 skinMat），明暗只來自法線 */
  return g;   // V3.9 皮膚無 vertex color，不再逐部件烘陰影
}

/* 內衣褲（底層與「內衣褲」衣物共用同一形狀）：罩杯跟隨胸丘、肩帶越肩、褲口弧線 */
function buildUnderwear(m, mat, trim, off, cover) {
  const cv = cover || { showBra: true, showPanty: true };
  const g = new THREE.Group();
  if (cv.showBra) {
  g.add(torsoShell(m, mat, m.bustY - 0.36, m.bustY + 0.24, off,
    { dip: 0.20, bustMound: 1.05, steps: 30, seg: 80 }));   // V4.0 罩杯上緣弧線如參考圖，不再像背心
  for (const s of [-1, 1]) {
    // V3.9 罩杯由殼的雙胸丘形成，不加鋼圈弧線（會讀作笑臉弧）
    const shTop = V3(s * 0.30, m.shoulderY + 0.09, 0.02);
    const strapPts = [V3(s * 0.255, m.bustY + 0.13, 0.465),
      V3(s * 0.275, m.bustY + 0.32, 0.455),
      V3(s * 0.29, m.shoulderY - 0.16, 0.30),
      V3(s * 0.298, m.shoulderY - 0.02, 0.14), shTop,
      V3(s * 0.298, m.shoulderY - 0.02, -0.15),
      V3(s * 0.29, m.shoulderY - 0.16, -0.29),
      V3(s * 0.275, m.bustY + 0.28, -0.385),
      V3(s * 0.255, m.bustY + 0.12, -0.41)];
    for (let i = 0; i < strapPts.length - 1; i++)
      g.add(capsuleBetween(trim, strapPts[i], strapPts[i + 1], 0.024));
  }
  g.add(bodyBand(trim, m.bustY - 0.35, m.radiusAt(m.bustY - 0.35) + off - 0.004, 0.015, 0.80));
  // V3.9 胸衣不加蝴蝶結（小尺寸讀作色塊）
  }
  if (!cv.showPanty) return g;
  /* V3.9 內褲與身體同一個臀形函數（buttMound=1）+ 明確布面偏移：
     舊版 buttMound 0.80 又只偏移 0.007，雙瓣臀丘直接穿出內褲成粉色碎片 */
  const briefY0 = m.hipY - 0.50;
  const poff = 0.020;
  g.add(torsoShell(m, mat, briefY0, m.hipY + 0.11, poff,
    { bustMound: 0, buttMound: 1.0, hemRaise: 0.32, hemBack: 0.34, hemFront: 0.56,
      crotchRecess: 0.12, pantyShape: true, steps: 38, seg: 88 }));
  g.add(bodyBand(trim, m.hipY + 0.102, m.radiusAt(m.hipY + 0.10) + poff - 0.006, 0.0085, 0.81, null, -0.045));
  const hemPts = [];
  for (let i = 0; i < 56; i++) {
    const phi = i / 56 * Math.PI * 2, sin = Math.sin(phi), cos = Math.cos(phi);
    const y = briefY0 + 0.32 * (Math.pow(Math.abs(sin), 2.2) + 0.34 * Math.pow(Math.max(0, -cos), 2) + 0.56 * Math.pow(Math.max(0, cos), 2));
    const r = m.radiusAt(y) + poff;
    const pk = clamp((m.hipY + 0.02 - y) / 0.52, 0, 1);
    const xw = 1 - pk * pk * (0.08 * Math.pow(Math.max(0, cos), 1.6) + 0.04 * Math.pow(Math.max(0, -cos), 1.6));
    hemPts.push(V3(r * 0.995 * sin * xw, y + 0.004, r * 0.795 * cos - 0.045
      - (cos < 0 ? 0.104 * Math.pow(-cos, 1.5) * Math.exp(-Math.pow((Math.abs(r * sin) - 0.255) / 0.205, 2))
          * Math.exp(-Math.pow((y - (m.hipY - 0.10)) / 0.30, 2)) : 0)));
  }
  g.add(mesh(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(hemPts, true), 96, 0.008, 8, true), trim));
  return g;
}

let hairTexCache = { key: '', tex: null };
function hairTexture(color) {
  if (!hasDocument) return null;
  if (hairTexCache.key === color && hairTexCache.tex) return hairTexCache.tex;
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const vg = ctx.createLinearGradient(0, 0, 0, S);    // 髮根略深、髮尾略亮
  vg.addColorStop(0, shade(color, -7)); vg.addColorStop(0.45, color);
  vg.addColorStop(1, shade(color, 7));
  ctx.fillStyle = vg; ctx.fillRect(0, 0, S, S);
  let seed = 29; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let x = 0; x < S; x += 2) {                     // 細髮絲
    const v = rnd();
    ctx.fillStyle = v < 0.42 ? rgba(shade(color, -22), 0.10 + rnd() * 0.10)
      : v < 0.78 ? rgba(shade(color, 18), 0.09 + rnd() * 0.11) : rgba(shade(color, -8), 0.08);
    ctx.fillRect(x, 0, 0.8 + rnd() * 1.6, S);
  }
  for (let i = 0; i < 30; i++) {                       // 成束柔和高光（帶波浪）
    ctx.strokeStyle = rgba(shade(color, 26), 0.05 + rnd() * 0.07);
    ctx.lineWidth = 2.5 + rnd() * 4;
    const x0 = rnd() * S;
    ctx.beginPath(); ctx.moveTo(x0, 0);
    ctx.bezierCurveTo(x0 + 6, S * 0.33, x0 - 6, S * 0.66, x0 + 3, S);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(3, 1);
  tex.anisotropy = 4;
  if (hairTexCache.tex) hairTexCache.tex.dispose();
  hairTexCache = { key: color, tex };
  return tex;
}
let hairMats = null;   // buildHair 設定，helpers 取深/淺色做髮束分離
function hairMat(color, rough) {
  const tex = hairTexture(color);
  const mat = tex
    ? new THREE.MeshStandardMaterial({ map: tex, roughness: rough == null ? 0.58 : rough, metalness: 0 })
    : stdMat(color, rough == null ? 0.58 : rough);
  if (tex) mat.userData.cachedMap = true;
  return mat;
}
/* 球面片段邊緣曲線化：依方位角調整 theta（髮際線/瀏海下緣不再是平直切口）。
   SphereGeometry: x=-cos(phi)sin(theta), y=cos(theta), z=sin(phi)sin(theta)，正面 phi=PI/2。 */
function sculptSphereEdge(geo, thetaStart, thetaLen, deltaFn) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const theta = Math.acos(clamp(y, -1, 1));
    const phi = Math.atan2(z, -x);
    const t = clamp((theta - thetaStart) / Math.max(1e-6, thetaLen), 0, 1);
    const edge = Math.pow(clamp((t - 0.45) / 0.55, 0, 1), 1.6);
    if (!edge) continue;
    const nt = theta + deltaFn(phi, t) * edge;
    const st = Math.sin(nt);
    pos.setXYZ(i, -Math.cos(phi) * st, Math.cos(nt), Math.sin(phi) * st);
  }
  geo.computeVertexNormals();
  return geo;
}
function hairCap(mat, m, thetaLen, tilt, rScale) {
  const tl = thetaLen || 1.58;
  const geo = new THREE.SphereGeometry(1, 48, 32, 0, Math.PI * 2, 0, tl);
  // 前緣略抬（瀏海覆蓋）、兩側耳前略垂、後緣垂下接後髮，邊緣帶小波浪
  sculptSphereEdge(geo, 0, tl, phi => {
    const front = Math.sin(phi);                       // 1=正面 -1=背面
    return -0.10 * Math.max(0, front) + 0.16 * Math.max(0, -front)
      + 0.05 * Math.abs(Math.cos(phi)) + 0.022 * Math.sin(phi * 7);
  });
  const ms = mesh(geo, mat, 0, m.headCY + 0.055, -0.035);
  const rs = rScale || 1.06;
  ms.scale.set(m.headR.x * rs + 0.008, m.headR.y * rs + 0.058, m.headR.z * rs + 0.012);
  ms.rotation.x = -(tilt == null ? 0.34 : tilt);
  return ms;
}
function bangs(mat, m, phiCenter, phiWidth, thetaStart, thetaLen, sweep) {
  const geo = new THREE.SphereGeometry(1, 44, 20,
    phiCenter - phiWidth / 2, phiWidth, thetaStart, thetaLen);
  // 下緣：中央較長、兩側收起，帶髮尖鋸齒；sweep 讓一側更長（側分）
  sculptSphereEdge(geo, thetaStart, thetaLen, phi => {
    let d = phi - phiCenter;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    const u = clamp(d / (phiWidth / 2), -1, 1);        // -1..1
    const teeth = 0.016 * (1 - Math.abs(((u * 5.5) % 1 + 1) % 1 * 2 - 1));
    return -0.17 * Math.pow(Math.abs(u), 1.7) + teeth + (sweep || 0) * u;
  });
  const ms = mesh(geo, mat, 0, m.headCY + 0.055, -0.020);   // V3.7 與髮蓋同中心同尺度，無接縫線
  ms.scale.set(m.headR.x * 1.045 + 0.010, m.headR.y * 1.045 + 0.040, m.headR.z * 1.045 + 0.014);
  return ms;
}
/* 後髮：寬而薄的量體（正面看得到垂在手臂內側、側面不是厚平板），
   底端收成尖尾，深色底層 + 表面髮束管做分離。topY 頂端、len 長度。 */
function backHair(mat, m, topY, len, widthScale, zOff) {
  const g = new THREE.Group();
  const ws = (widthScale || 1) * 1.02;
  const z0 = zOff == null ? -0.35 : zOff;
  const prof = [[0.36, 0], [0.47, 0.06], [0.53, 0.18], [0.565, 0.38],
    [0.57, 0.58], [0.54, 0.78], [0.455, 0.92], [0.28, 1.0]];   // 兩端內收、髮尾圓潤
  const profR = t => {
    for (let i = 0; i < prof.length - 1; i++) {
      if (t <= prof[i + 1][1]) {
        const k = (t - prof[i][1]) / Math.max(1e-6, prof[i + 1][1] - prof[i][1]);
        return lerp(prof[i][0], prof[i + 1][0], k) * ws;
      }
    }
    return prof[prof.length - 1][0] * ws;
  };
  const panel = (pmat, wScale, zz, lScale) => {
    const pts = prof.map(([r, t]) =>
      new THREE.Vector2(Math.max(0.01, r * ws * wScale), topY - len * lScale + t * len * lScale));
    const geo = new THREE.LatheGeometry(pts, 44);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const t = clamp((y - (topY - len * lScale)) / (len * lScale), 0, 1);
      const phi = Math.atan2(x, z);
      const ripple = 1 + (0.030 * Math.sin(phi * 13 + 0.7)
        + 0.010 * Math.sin(phi * 27 + 2.1)) * (1 - t * 0.40);   // V3.7 輕微髮束起伏，不切塊
      let ny = y;
      if (t < 0.32) {   // 髮尾參差波浪邊緣（中央略長、兩側收起）
        const cxr = clamp(1 - Math.pow(x / Math.max(0.2, 0.62 * ws), 2), 0, 1);
        ny = y - (0.072 * cxr + 0.020 * Math.sin(phi * 9 + 1.0)
          + 0.010 * Math.sin(phi * 17)) * (1 - t / 0.32);
      }
      pos.setXYZ(i, x * ripple, ny, z * ripple);
    }
    geo.computeVertexNormals();
    const ms = mesh(geo, pmat, 0, 0, zz);
    ms.scale.z = 0.47;                                  // 後髮有前後厚度，側面不是平板
    return ms;
  };
  g.add(panel(mat, 1, z0, 1));   // V3.7 單一後髮量體（舊版深色底層+髮束管造成分塊）
  if (false) {
    for (const fx of [-0.78, -0.56, -0.34, -0.12, 0.11, 0.33, 0.55, 0.77]) {
      const pts = [];
      for (let i = 0; i <= 6; i++) {
        const t = 0.97 - i / 6 * 0.88;                  // 由上而下
        const r = profR(t), x = fx * r * 0.92;
        const zz = z0 - Math.sqrt(Math.max(0.004, r * r - x * x)) * 0.47 - 0.020;
        pts.push(V3(x, topY - len + t * len, zz));
      }
      const strand = mesh(new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3(pts), 20, 0.027, 7),
        fx % 0.3 > 0 ? hairMats.light : hairMats.dark);
      g.add(strand);
    }
  }
  return g;
}
/* 側髮束：細、壓扁、微外傾、尾端收尖；深色後束 + 淺色髮絲線分離（不是白柱子） */
function sideLock(mat, m, s, topY, len, r, z, flat) {
  const g = new THREE.Group();
  const rr = Math.min(0.132, (r || 0.09) * 1.16);
  const z0 = z == null ? 0.03 : z;
  const strand = (smat, xOff, zz, rad, lScale) => {
    const a = V3(s * (m.headR.x - 0.17 + xOff), topY + 0.10, zz - 0.04);   // V3.7 起點埋入髮蓋
    const b = V3(s * (m.headR.x - 0.020 + xOff), topY - len * lScale * 0.55, zz + 0.030);
    const c = V3(s * (m.headR.x + 0.004 + xOff), topY - len * lScale, zz + 0.055);
    return taperedTube(smat, [a, b, c],
      t => profileAt([[0, rad * 0.92], [0.30, rad], [0.72, rad * 0.82], [0.93, rad * 0.48], [1, rad * 0.16]], t),
      { segs: 34, radial: 20, zFlat: flat ? 0.72 : 0.88, capStart: false });
  };
  g.add(strand(mat, 0, z0, rr * 1.14, 1));   // V3.7 單一側髮量體，無深色後束/淺色線分離
  return g;
}
function buildHair(m) {
  const d = m.doll, g = new THREE.Group();
  const hair = hairMat(d.hairColor, 0.52);
  hair.userData.shared = true;
  const hairDark = hairMat(shade(d.hairColor, -17), 0.56);   // V3.7 深淺只留輕微層次，不再分塊
  const hairLight = hairMat(shade(d.hairColor, 17), 0.50);
  hairMats = { main: hair, dark: hairDark, light: hairLight };
  const bowMat = solidMat('#f2a7c3', 0.7);
  const style = clamp(d.hair | 0, 0, 15);
  const topY = m.headCY + m.headR.y;                 // 頭頂
  const longLen = topY - (m.waistY - 0.25);          // 長髮到腰
  const addBangs = (kind) => {
    // 雙層瀏海：深色底層略長露邊 + 主層 + 垂下的分束髮尖（不再是平板切口）
    const conf = {
      straight: [Math.PI / 2, 1.95, 0.50, 0.90, 0],
      thick: [Math.PI / 2, 2.15, 0.46, 1.03, 0],
      side: [Math.PI / 2 + 0.40, 1.85, 0.50, 0.84, 0.16],
      wispy: [Math.PI / 2 - 0.28, 1.65, 0.54, 0.76, -0.08],
    }[kind];
    if (!conf) return;
    const [pc, pw, ts, tl, sw] = conf;
    g.add(bangs(hair, m, pc, pw, ts, tl, sw));   // V3.7 單層瀏海與髮蓋一體
  };
  const addBow = (x, y, z, s, rz) => {
    const b = bow(bowMat, s || 1); b.position.set(x, y, z); if (rz) b.rotation.z = rz; g.add(b);
  };

  switch (style) {
    case 0: // 鉑金長直髮
      g.add(hairCap(hair, m)); addBangs('straight');
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.02));
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.28, 1.85, 0.10));
      break;
    case 1: { // 浪漫大波浪
      g.add(hairCap(hair, m, 1.62, 0.36, 1.075)); addBangs('wispy');
      g.add(backHair(hair, m, topY + 0.08, longLen * 0.96, 1.28));
      for (const s of [-1, 1]) {
        for (let i = 0; i < 4; i++) {   // 側邊波浪捲
          const y = m.headCY + 0.18 - i * 0.42;
          g.add(ellipsoid(hair, 0.115, 0.19, 0.105, s * (m.headR.x + 0.055 + (i % 2) * 0.04), y, 0.08));
        }
        for (let i = 0; i < 3; i++) {   // 髮尾捲筒
          const curl = mesh(new THREE.TorusGeometry(0.13, 0.065, 10, 22), hair,
            s * (0.34 + i * 0.16), m.waistY - 0.18 - (i % 2) * 0.14, -0.34);
          curl.rotation.set(0.4, s * 0.5, 0.3);
          g.add(curl);
        }
      }
      break;
    }
    case 2: // 姬髮式：厚瀏海 + 齊平側髮
      g.add(hairCap(hair, m)); addBangs('thick');
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.0));
      for (const s of [-1, 1]) {
        const lock = mesh(new THREE.CylinderGeometry(0.098, 0.108, 1.55, 18), hair,
          s * (m.headR.x + 0.03), m.headCY - 0.42, 0.17);
        lock.scale.z = 0.55;
        g.add(lock);
        g.add(ellipsoid(hair, 0.108, 0.06, 0.06, s * (m.headR.x + 0.03), m.headCY - 1.19, 0.17));
      }
      break;
    case 3: // 中分長髮：無瀏海，兩側前掃
      g.add(hairCap(hair, m, 1.50, 0.42)); 
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.02));
      for (const s of [-1, 1]) {
        g.add(capsuleBetween(hair,
          V3(s * 0.06, topY - 0.06, 0.36), V3(s * (m.headR.x + 0.02), m.headCY + 0.16, 0.22), 0.085));
        g.add(sideLock(hair, m, s, m.headCY + 0.22, 2.0, 0.105));
      }
      break;
    case 4: // 側分長髮
      g.add(hairCap(hair, m)); addBangs('side');
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.02));
      g.add(sideLock(hair, m, -1, m.headCY + 0.28, 1.95, 0.10));
      g.add(sideLock(hair, m, 1, m.headCY + 0.28, 1.55, 0.09));
      break;
    case 5: // 及肩直髮（原型：紅棕及肩、齊瀏海、髮尾垂到肩下）
      g.add(hairCap(hair, m, 1.64, 0.33, 1.035));   // V3.7 單層髮蓋
      addBangs('thick');
      g.add(backHair(hair, m, topY + 0.05, topY - (m.shoulderY - 0.34), 0.88, -0.30));
      for (const s of [-1, 1]) {
        g.add(sideLock(hair, m, s, m.headCY + 0.26, 1.38, 0.098, 0.02));
      }
      break;
    case 6: // 短鮑伯
      g.add(hairCap(hair, m, 1.70, 0.32)); addBangs('straight');
      g.add(backHair(hair, m, topY + 0.05, topY - (m.neckBaseY + 0.18), 0.76));
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.24, 0.78, 0.11));
      break;
    case 7: { // 高馬尾
      g.add(hairCap(hair, m, 1.52, 0.38)); addBangs('straight');
      const base = V3(0, topY + 0.02, -0.30);
      const pts = [base, V3(0, topY - 0.35, -0.62), V3(0, m.shoulderY + 0.15, -0.66),
        V3(0, m.waistY + 0.25, -0.58), V3(0, m.waistY - 0.35, -0.48)];
      g.add(taperedTube(hair, pts, t => profileAt([[0, 0.145], [0.4, 0.125], [0.75, 0.098], [1, 0.045]], t),
        { segs: 40, radial: 20, capStart: false }));   // V3.7 馬尾一體管，無分段環
      addBow(0, topY + 0.06, -0.24, 1.15);
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.26, 0.62, 0.07));
      break;
    }
    case 8: { // 低馬尾
      g.add(hairCap(hair, m, 1.60, 0.35)); addBangs('wispy');
      const pts = [V3(0, m.headCY - 0.34, -0.46), V3(0, m.shoulderY - 0.1, -0.60),
        V3(0, m.waistY + 0.3, -0.56), V3(0, m.waistY - 0.4, -0.46)];
      g.add(taperedTube(hair, pts, t => profileAt([[0, 0.138], [0.4, 0.118], [0.75, 0.094], [1, 0.042]], t),
        { segs: 40, radial: 20, capStart: false }));
      addBow(0, m.headCY - 0.28, -0.40, 1.05);
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.26, 0.80, 0.075));
      break;
    }
    case 9: case 10: { // 雙馬尾 / 低雙馬尾
      const high = style === 9;
      g.add(hairCap(hair, m, high ? 1.52 : 1.60, 0.37)); addBangs('straight');
      if (!high) g.add(backHair(hair, m, topY + 0.04, topY - (m.neckBaseY + 0.1), 1.0));
      for (const s of [-1, 1]) {
        const baseY = high ? m.headCY + 0.34 : m.headCY - 0.22;
        const pts = [V3(s * 0.44, baseY, -0.06),
          V3(s * 0.72, baseY - 0.75, -0.10),
          V3(s * 0.78, m.waistY + 0.55, -0.06),
          V3(s * 0.72, m.waistY - 0.30, 0.0)];
        g.add(taperedTube(hair, pts, t => profileAt([[0, 0.135], [0.35, 0.122], [0.72, 0.098], [1, 0.044]], t),
          { segs: 44, radial: 20, capStart: false }));   // V3.7 雙馬尾一體管
        addBow(s * 0.47, baseY + 0.08, 0.02, 1.0, s * 0.3);
      }
      break;
    }
    case 11: case 12: { // 丸子頭 / 蓬鬆丸子
      const fluffy = style === 12;
      g.add(hairCap(hair, m, 1.56, 0.36)); addBangs(fluffy ? 'wispy' : 'straight');
      g.add(backHair(hair, m, topY + 0.03, topY - (m.neckBaseY + 0.22), 0.78));
      const bunR = fluffy ? 0.40 : 0.295;
      const bun = ellipsoid(hair, bunR, bunR * 0.88, bunR, 0, topY + bunR * 0.52, -0.10);
      g.add(bun);
      const wrap = mesh(new THREE.TorusGeometry(bunR * 0.72, 0.055, 10, 28), hair,
        0, topY + bunR * 0.30, -0.10);
      wrap.rotation.x = Math.PI / 2 - 0.35;
      g.add(wrap);
      if (fluffy) addBow(0.30, topY + 0.34, 0.10, 0.95, 0.4);
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.26, 0.58, 0.065));
      break;
    }
    case 13: { // 麻花辮：球鏈垂到胸前
      g.add(hairCap(hair, m, 1.58, 0.36)); addBangs('side');
      g.add(backHair(hair, m, topY + 0.04, topY - (m.shoulderY + 0.05), 1.0));
      g.add(sideLock(hair, m, -1, m.headCY + 0.26, 0.85, 0.08));
      const start = V3(m.headR.x + 0.02, m.headCY + 0.10, 0.16);
      const end = V3(0.34, m.waistY + 0.05, 0.46);
      const n = 10;
      for (let i = 0; i < n; i++) {
        const t = i / (n - 1);
        const p = start.clone().lerp(end, t);
        p.x += Math.sin(t * Math.PI) * 0.10 + (i % 2 ? 0.045 : -0.045);
        p.z += Math.sin(t * Math.PI * 0.9) * 0.10;
        const r = lerp(0.145, 0.085, t);
        const seg = ellipsoid(hair, r, r * 1.18, r * 0.9, p.x, p.y, p.z);
        seg.rotation.z = i % 2 ? 0.5 : -0.5;
        g.add(seg);
      }
      addBow(end.x, end.y - 0.10, end.z + 0.04, 0.9);
      break;
    }
    case 14: // 半扎髮：小丸子 + 長髮
      g.add(hairCap(hair, m)); addBangs('straight');
      g.add(backHair(hair, m, topY + 0.06, longLen, 1.02));
      g.add(ellipsoid(hair, 0.215, 0.19, 0.215, 0, topY + 0.13, -0.12));
      addBow(0, topY + 0.02, 0.06, 0.9);
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.28, 1.80, 0.095));
      break;
    default: { // 15 俏麗短髮（層次髮束+柔和瀏海邊+後頸覆蓋）
      g.add(hairCap(hair, m, 1.66, 0.30, 1.02));
      g.add(bangs(hair, m, Math.PI / 2 + 0.55, 1.75, 0.48, 0.80, 0.14));
      g.add(backHair(hair, m, topY + 0.04, topY - (m.neckBaseY + 0.06), 0.76));
      // 兩側鬢角細束 + 後頸髮束
      for (const sgn of [-1, 1]) {
        g.add(taperedTube(hair,
          [V3(sgn * (m.headR.x + 0.01), m.headCY + 0.30, 0.16),
           V3(sgn * (m.headR.x + 0.045), m.headCY - 0.12, 0.14),
           V3(sgn * (m.headR.x + 0.02), m.headCY - 0.44, 0.10)],
          t => profileAt([[0, 0.048], [0.6, 0.040], [1, 0.012]], t),
          { segs: 18, radial: 12, zFlat: 0.55, capStart: false }));
      }
      for (let i = 0; i < 5; i++) {
        const fx = -0.24 + i * 0.12;
        g.add(taperedTube(hair,
          [V3(fx, m.headCY + 0.34, -0.40),
           V3(fx * 1.08, m.headCY - 0.18, -0.47),
           V3(fx * 0.92, m.neckBaseY + 0.14 - Math.abs(fx) * 0.25, -0.42)],
          t => profileAt([[0, 0.070], [0.6, 0.058], [1, 0.016]], t),
          { segs: 18, radial: 12, zFlat: 0.55, capStart: false }));
      }
      const nape = ellipsoid(hair, 0.34, 0.36, 0.17, 0.02, m.headCY - 0.28, -0.36);
      g.add(nape);
      break;
    }
  }
  return g;
}

/* ============================================================================
   衣物：全部用身體地標生成貼合網格（不是貼照片）。半徑偏移分層避免 z-fighting：
   內搭 .014 < 內衣褲 .034 < 下裝 .044 < 上裝/洋裝 .058 < 外搭 .095。
   ========================================================================== */
/* V3.6 圖層半徑階梯：內衣褲 .012 < 下裝 .040 < 上裝/洋裝 .046
   （寬鬆毛衣/上傳上裝最高約 .14）< 外搭 .160。舊外搭 .072 比寬鬆
   毛衣與洋裝裙身還小，背面/側面內層必然穿出；新階梯保證外套
   在肩/袖/腰/臀/下襬所有角度都包住內層。 */
const LAYER = { under: 0.012, inner: 0.024, bottom: 0.040, top: 0.046, outer: 0.160 };
function sleeveLength(item, kind) {
  const name = (item && item.name) || '';
  if (/無袖|背心|吊帶/.test(name)) return 0;
  if (/短袖|T恤|短版/.test(name)) return 0.42;
  if (kind === 'knit' || kind === 'sweater' || /長袖|毛衣|針織|衛衣|襯衫/.test(name)) return 0.985;
  if (kind === 'blouse') return 0.72;   // 種子襯衫維持七分袖設計
  /* V3.5：上傳上裝名稱常是 IMG_xxxx、無袖長資訊 → 預設長袖到手腕，只露手掌，
     不再落入七分袖露出大段前臂。名字明寫短袖/無袖才縮短。 */
  return 0.985;
}
/* 袖子：沿手臂折線的錐形管 + 肩蓋 + 袖口環；frac 為袖長比例 */
function buildSleeve(m, mat, s, frac, off, cuffMat, opts) {
  const o = opts || {};
  const g = new THREE.Group();
  const sh = V3(s * m.arm.shoulder.x, m.arm.shoulder.y, m.arm.shoulder.z);
  const el = V3(s * m.arm.elbow.x, m.arm.elbow.y, m.arm.elbow.z);
  const wr = V3(s * m.arm.wrist.x, m.arm.wrist.y, m.arm.wrist.z);
  const so = off * 0.38;   // V3.9.1 袖管淨空收斂，肩頭不再球體拼接感
  if (frac <= 0) {
    // 無袖也要包住肩頭一點，避免三角肌平切；小蓋袖一體管
    const inner = V3(sh.x - s * 0.22, sh.y + 0.16, sh.z);
    const mid = V3(sh.x - s * 0.03, sh.y + 0.06, sh.z);
    const endP = sh.clone().lerp(el, 0.16);
    g.add(taperedTube(mat, [inner, mid, endP],
      t => profileAt([[0, 0.24], [0.5, 0.225], [1, 0.20]], t),
      { segs: 24, radial: 24, capStart: false, capEnd: false, zScale: 1.05 }));
    return g;
  }
  const upperMid = sh.clone().lerp(el, 0.42); upperMid.x += s * 0.010; upperMid.z += 0.022;
  const foreMid = el.clone().lerp(wr, 0.30); foreMid.z += 0.032;
  const pts = [sh, upperMid, el, foreMid, wr];
  const end = pointAlong(pts, frac);
  const rBase = o.wide
    ? t => profileAt([[0, 0.258], [0.14, 0.246], [0.34, 0.222], [0.54, 0.200],
        [0.74, 0.172], [0.92, 0.142], [1, 0.130]], t)
    : t => profileAt([[0, m.armR.upper * 1.30], [0.16, m.armR.upper * 1.16],
        [0.40, m.armR.upper * 0.92], [0.52, m.armR.upper * 0.84],
        [0.63, m.armR.fore * 1.16], [0.82, m.armR.fore * 0.96], [1, m.armR.fore * 0.76]], t) + so;
  const rAt = t => rBase(t) * (o.radiusScale || 1)
    * lerp(o.startScale == null ? 0.98 : o.startScale, 1, clamp(t / 0.30, 0, 1));   // V3.9.1 袖山起端不縮小，完整包住肩頭
  // 袖管由軀幹內側長出（落肩一體成形），不再用獨立袖山橢球（白斑/接縫來源）。
  // V3.5 肩部：內段中心線貼肩線包住三角肌（不露膚），半徑漸長使袖頂不凸成肩章翻片。
  const ctrl = [V3(sh.x - s * 0.36, sh.y + (o.wide ? 0.10 : 0.075), sh.z),
    V3(sh.x - s * 0.18, sh.y + (o.wide ? 0.07 : 0.052), sh.z + 0.008)];   // 袖山沿肩線連續到肩膀點
  {
    let total = 0; const lens = [];
    for (let i = 0; i < pts.length - 1; i++) { const l = pts[i].distanceTo(pts[i + 1]); lens.push(l); total += l; }
    let acc = 0;
    for (let i = 0; i < pts.length; i++) {
      if (acc / total <= frac + 1e-6) {
        const p = pts[i].clone();
        if (o.wide) p.x += s * 0.030 * Math.sin(Math.PI * (acc / total));
        if (i === 0 && !o.wide) { p.y -= 0.008; p.x -= s * 0.008; }   // 肩點微下沉，落肩平滑不露膚
        ctrl.push(p);
      }
      if (i < lens.length) acc += lens[i];
    }
    if (ctrl[ctrl.length - 1].distanceTo(end) > 0.02) ctrl.push(end);
  }
  g.add(taperedTube(mat, ctrl, t => rAt(t * frac),
    { segs: 52, radial: 28, capStart: false, capEnd: false, zScale: 1.06,
      foldAmp: o.wide ? 0.040 : 0.008, foldN: 7,
      shadeStrength: 0.06 }));   // 袖管側面頂點陰影減弱，袖色與衣身一致不整體變深
  /* V3.9 移除肩橋橢球（泡泡袖球體＋接縫台階來源）：衣身肩線與袖管
     由同一條變徑管連續過渡，肩縫只剩布料本身的轉折，不再拼接感 */
  /* 袖口：沿前臂的羅紋管（不用 torus 環，側面會凸成水平翻片）。
     由袖末段收窄包住手腕，手掌從袖口下方自然垂出。 */
  const cuffLen = Math.min(0.085, frac * 0.22);
  const cuffPts = [pointAlong(pts, Math.max(0, frac - cuffLen)),
    pointAlong(pts, Math.max(0, frac - cuffLen * 0.45)),
    pointAlong(pts, Math.min(1, frac + 0.010))];
  const cuffR0 = rAt(Math.max(0, frac - cuffLen)) * 0.965;
  const cuffR1 = Math.max(rAt(frac) * 0.80, m.armR.fore * 0.80 + 0.038);
  g.add(taperedTube(cuffMat || mat, cuffPts,
    t => lerp(cuffR0, cuffR1, Math.pow(t, 0.8)),
    { segs: 20, radial: 26, capStart: false, capEnd: false, zScale: 1.05,
      shadeStrength: 0.06 }));
  return g;
}
function frontButtons(m, mat, yTop, yBot, n, off) {
  const g = new THREE.Group();
  for (let i = 0; i < n; i++) {
    const y = lerp(yTop, yBot, n === 1 ? 0 : i / (n - 1));
    const z = (m.radiusAt(y) + off) * zOf(m)
      + 0.10 * m.bustF * Math.exp(-Math.pow((y - (m.bustY - 0.08)) / 0.32, 2));   // 跟上 C 胸丘外推
    g.add(ellipsoid(mat, 0.038, 0.038, 0.024, 0, y, z));
  }
  return g;
}

/* 公主線縫線：沿衣物剖面的縱向細管，給收腰剪裁的視覺線索 */
function garmentSeams(m, mat, y0, y1, off) {
  const g = new THREE.Group();
  for (const phi of [-0.62, 0.62, -2.25, 2.25]) {
    const pts = [];
    for (let i = 0; i <= 10; i++) {
      const y = lerp(y0, y1, i / 10);
      const r = m.radiusAt(y) + off + 0.006;
      pts.push(V3(r * Math.sin(phi), y, r * Math.cos(phi) * 0.80));
    }
    g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.012, 6), mat));
  }
  return g;
}
function buildTop(m, item, helpers, kind, cover) {
  const g = new THREE.Group();
  const uploaded = isUploaded(item, kind);
  const base = effectiveBase(item, helpers);
  const mat = fabricMat(item, helpers,
    { doubleSide: true, offsetX: uploaded ? 0.25 : 0,
      repeatX: uploaded ? 0.58 : 1, repeatY: uploaded ? 0.82 : 1 });
  const sleeveMat = fabricMat(item, helpers,
    { doubleSide: true, offsetX: uploaded ? 0.25 : 0,
      repeatX: uploaded ? 0.58 : 1, repeatY: uploaded ? 1.35 : 2.1,
      emissiveScale: uploaded ? 0.10 : 0.05 });   // 補償圓管側面光影，袖色不整體變深
  const trim = solidMat(shade(base, -30), 0.8);
  const rib = ribMat(shade(base, -2));   // 羅紋與衣身同色，只靠條紋陰影分層
  if (kind === 'sweater' || /寬鬆毛衣|oversized/i.test(item.name || '')) {
    /* 原型寬鬆毛衣：落肩、寬身垂墜、寬長袖、羅紋領/下襬/袖口、下襬到臀 */
    const hemY = m.hipY - 0.14, topY = m.neckBaseY + (cover && cover.hasOuter ? 0.0 : 0.24), dip = 0.17;   // V3.6 穿外套時領口不越過外套領
    const off = LAYER.top + 0.096 - (cover && cover.hasOuter ? 0.045 : 0);
    g.add(torsoShell(m, mat, hemY, topY, off,
      { flare: 0.075, dip, bustMound: 0.55, buttMound: 1.10, backBoost: 0.040, folds: [13, 0.018],   // V3.9 下襬外擴完整蓋住裙腰，交界平整
        slopeScale: 0.36, slopeDrop: 0.115, steps: 44,
        rScale: t => 1 + 0.09 * Math.pow(clamp((t - 0.70) / 0.30, 0, 1), 1.6) }));  // 肩部加寬包住三角肌
    g.add(torsoShell(m, rib, hemY - 0.03, hemY + 0.27, off + 0.005,
      { flare: 0.075, bustMound: 0.30, buttMound: (cover && cover.hasOuter) ? 0.7 : 1.10, backBoost: (cover && cover.hasOuter) ? 0 : 0.040, folds: [26, 0.005], steps: 14 }));   // 羅紋下襬
    g.add(necklineTrim(m, rib, topY, off, dip, 0.044, 0.43));  // 羅紋圓領
    for (const s of [-1, 1]) {
      g.add(buildSleeve(m, sleeveMat, s, 0.985, off, rib, { wide: true, bridgeScale: cover && cover.hasOuter ? 0.80 : 1 }));
    }
    return g;
  }
  const name = item.name || '';
  const isKnit = kind === 'knit' || /針織|毛衣/.test(name) || uploaded;
  const crop = /短版|露腰|crop/i.test(name);
  /* V3.5 完整覆蓋：上傳/針織上裝下襬到臀部上緣並蓋住褲腰與內褲邊，
     不露腰、不露腹部；只有名字明寫短版才露腰。種子襯衫下襬也加長蓋腰頭。 */
  const hemY = crop ? m.waistY + 0.08
    : uploaded ? m.hipY - 0.22
    : isKnit ? m.hipY - 0.16
    : m.waistY - 0.24;   // V3.9.1 下襬加長蓋過臀丘上緣，背面交界不冒皮膚
  /* V3.8 衣身包到肩膀點：領口貼頸根、肩斜下掉減半、肩部加寬，
     不再像一字領掛在胸前空一格（露肩設計名稱明寫才例外，見袖長判斷） */
  const offShoulder = /露肩|一字領|off.?shoulder/i.test(name);
  const topY = offShoulder ? m.neckBaseY - 0.10
    : (cover && cover.hasOuter) ? m.neckBaseY + 0.02 : m.neckBaseY + 0.11;
  const dip = offShoulder ? 0.30 : uploaded ? 0.10 : isKnit ? 0.11 : 0.15;
  const off = LAYER.top + (uploaded ? 0.070 : 0.065) - (cover && cover.hasOuter ? 0.038 : 0);   // V3.9 外套內上裝收窄，不穿出外套背面   // V3.7 圖層規則：上裝下襬在正/側/背都蓋住下裝腰頭（臀丘同步加大，背面不被褲殼反壓）
  g.add(torsoShell(m, mat, hemY, topY, off,
    { flare: uploaded ? 0.085 : 0.095, dip, steps: 44, seg: 88,
      bustMound: uploaded ? 0.72 : 1, buttMound: (cover && cover.hasOuter) ? 0.55 : 1.28, backBoost: (cover && cover.hasOuter) ? 0 : (uploaded ? 0.075 : 0.055),
      slopeScale: 1, slopeDrop: offShoulder ? 0.27 : 0.10,
      rScale: t => 1 + (uploaded ? 0.12 : 0.15) * Math.pow(clamp((t - 0.70) / 0.30, 0, 1), 1.5) }));
  if (uploaded || isKnit) {
    // 羅紋下襬 + 羅紋圓領（原圖毛衣的領口/袖口/下襬特徵）
    g.add(torsoShell(m, rib, hemY - 0.02, hemY + 0.26, off + 0.005,
      { flare: 0.095, bustMound: 0.35, buttMound: (cover && cover.hasOuter) ? 0.7 : 1.28, backBoost: (cover && cover.hasOuter) ? 0 : 0.07, folds: [26, 0.005], steps: 14, seg: 88 }));
    g.add(necklineTrim(m, rib, topY, off, dip, 0.046, offShoulder ? 1 : 0.46));
  } else {
    g.add(garmentSeams(m, trim, hemY + 0.04, m.bustY + 0.18, off));
    g.add(bodyBand(trim, hemY + 0.02, m.radiusAt(hemY) + off + 0.002, 0.016, zOf(m)));
    g.add(necklineTrim(m, trim, topY, off, dip, 0.021, offShoulder ? 1 : 0.46));
  }
  const frac = sleeveLength(item, kind);
  for (const s of [-1, 1])
    g.add(buildSleeve(m, sleeveMat, s, frac, off, (uploaded || isKnit) ? rib : trim,
      { radiusScale: (uploaded ? 1.12 : 1) * (cover && cover.hasOuter ? 0.86 : 1) }));   // V4.0 外套內袖收窄，袖口不穿出外套背面
  if (kind === 'blouse' || /襯衫/.test(name)) {
    g.add(frontButtons(m, solidMat('#d9b48f', 0.45), m.bustY + 0.14, hemY + 0.16, 4, off + 0.012));
  }
  return g;
}

function buildOuter(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true, offsetX: isUploaded(item, kind) ? 0.25 : 0 });
  const sleeveMat = fabricMat(item, helpers, { doubleSide: true, repeatY: 2.1 });
  const base = effectiveBase(item, helpers);
  const trim = solidMat(shade(base, -38), 0.85);
  const hemY = /短/.test(item.name || '') ? m.hipY - 0.15 : m.hipY - 0.95;   // V4.0 長版外套到大腿中段
  const gap = 1.56;   // 正面開襟角度（phi=0 為 +Z）
  g.add(torsoShell(m, mat, hemY, m.neckBaseY + 0.07, LAYER.outer - 0.005,
    { phiStart: gap / 2, phiLength: Math.PI * 2 - gap, flare: 0.13, flareX: 0.10, flareZ: 0.12,
      bustMound: 0.85, buttMound: 0.55, slopeDrop: 0.10, seg: 80, steps: 44, minR: 0.66,   // V3.9.1 外套背面直筒垂墜不貼臀、淨空蓋住內層腰帶
      rScale: t => 1 + 0.10 * Math.pow(clamp((t - 0.72) / 0.28, 0, 1), 1.5) }));   // V3.8 外套肩線包到肩膀點
  for (const s of [-1, 1]) g.add(buildSleeve(m, sleeveMat, s, 0.985, LAYER.outer, trim, { radiusScale: 1.34, bridgeScale: 1.30 }));   // 外套袖管/肩橋包住內層袖
  // 開襟邊（翻領感）：沿剖面的兩條管
  for (const s of [-1, 1]) {
    const pts = [];
    for (let i = 0; i <= 8; i++) {
      const y = lerp(m.shoulderY + 0.02, hemY + 0.05, i / 8);
      const r = m.radiusAt(y) + LAYER.outer + 0.045 + (y < m.waistY ? (m.waistY - y) * 0.05 : 0);
      const phi = s * gap / 2;
      pts.push(V3(r * Math.sin(phi), y, r * Math.cos(phi) * 0.80));
    }
    const edge = mesh(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(pts), 24, 0.028, 10), trim);
    g.add(edge);
    // V3.9 移除翻領橢球片（正面讀作棕色淚滴色塊），開襟邊本身即翻領線
  }
  // 領口環（後半）+ 腰帶 + 鈕扣
  const collar = bodyBand(trim, m.neckBaseY + 0.02, 0.285, 0.034, 0.88);
  g.add(collar);
  // V3.9 移除外套腰帶環（背面讀作橫線、內層易在此穿出）
  g.add(frontButtons(m, solidMat(shade(base, -70), 0.5), m.bustY - 0.1, hemY + 0.45, 2, LAYER.outer - 0.06));
  return g;
}

function buildDress(m, item, helpers, kind, cover) {
  const g = new THREE.Group();
  const uploaded = isUploaded(item, kind);
  const base = effectiveBase(item, helpers);
  const mat = fabricMat(item, helpers, { doubleSide: true, offsetX: uploaded ? 0.25 : 0, repeatX: uploaded ? 0.58 : 1, repeatY: uploaded ? 0.82 : 1 });
  const skirtMat = fabricMat(item, helpers,
    { doubleSide: true, repeatX: uploaded ? 1.7 : 3, repeatY: uploaded ? 1.9 : 2.2, offsetX: uploaded ? 0.25 : 0 });
  const sleeveMat = fabricMat(item, helpers, { doubleSide: true, repeatY: 2.1 });
  const trim = solidMat(shade(base, -36), 0.8);
  const name = item.name || '';
  const long = /長裙|長版|禮服/.test(name);
  const hemY = long ? 1.05 : (kind === 'dress2' ? m.kneeY + 0.22 : m.kneeY + 0.52);   // V4.0 洋裝下襬依膝蓋定位
  /* 種子洋裝維持吊帶設計；上傳洋裝無袖型資訊時預設有袖、領口包覆，
     不露胸衣肩帶（遮蔽規則也會藏起胸衣）。名字明寫吊帶/無袖才露肩。 */
  const strappy = /吊帶|無袖|背心|露肩/.test(name);   // V3.8 只有明寫吊帶/露肩才露肩，種子洋裝也包肩
  const bodiceTop = strappy ? m.bustY + 0.34 : m.neckBaseY + 0.09;
  const dip = strappy ? 0.22 : 0.14;
  g.add(torsoShell(m, mat, m.waistY - 0.14, bodiceTop, LAYER.top + 0.012,
    { dip, steps: 34, seg: 80, slopeScale: 1, slopeDrop: strappy ? 0.27 : 0.10,
      rScale: strappy ? undefined
        : t => 1 + 0.14 * Math.pow(clamp((t - 0.66) / 0.34, 0, 1), 1.5) }));
  if (!uploaded) g.add(garmentSeams(m, trim, m.waistY, m.bustY + 0.10, LAYER.top + 0.012));
  g.add(necklineTrim(m, trim, bodiceTop, LAYER.top + 0.012, dip, 0.028, strappy ? 1 : 0.46));
  if (strappy) {
    for (const s of [-1, 1]) {   // 吊帶：前胸領口 → 肩頂 → 後背
      const sx = 0.275, sz = 0.415;
      const shTop = V3(s * 0.345, m.shoulderY + 0.16, 0.02);
      g.add(capsuleBetween(trim, V3(s * sx, bodiceTop - 0.11, sz), shTop, 0.038));
      g.add(capsuleBetween(trim, shTop, V3(s * sx, bodiceTop - 0.02, -sz + 0.02), 0.038));
    }
  } else {
    const frac = /長袖/.test(name) || uploaded ? 0.985 : 0.46;   // 種子洋裝短袖包肩頭
    for (const s of [-1, 1]) g.add(buildSleeve(m, sleeveMat, s, frac, LAYER.top + 0.012, trim));
  }
  // 裙身：褶皺外擴 lathe + 跟隨褶皺的裙襬滾邊；腰部與上身重疊不露腰/內褲
  /* V3.6 穿外套時裙身收窄貼身（真實穿搭裙子在外套內被壓住），
     裙襬只從外套下緣下方露出，不從外套布面穿出色塊。 */
  const underOuter = !!(cover && cover.hasOuter);
  const hemR = (long ? 0.92 : 0.86) * (underOuter ? 0.68 : 1);   // V3.9.1 外套內收窄但正面完整蓋住骨盆
  const skirtZ = underOuter ? 0.84 : 0.87;
  const foldAmp = underOuter ? 0.018 : 0.036;
  g.add(skirtShell(skirtMat, m.waistY + 0.06, hemY, m.waistR + LAYER.top + 0.035, hemR, 12, foldAmp, skirtZ, 0.72, underOuter ? 0 : -0.04, underOuter ? 0.3 : 1, m.hipY));
  g.add(skirtHemBand(trim, hemY, hemR, 12, foldAmp, skirtZ));
  g.add(bodyBand(trim, m.waistY + 0.02, m.waistR + LAYER.top + 0.018, 0.022, zOf(m), null, -0.018));
  if (!uploaded) {
    const b = bow(solidMat(shade(base, 26), 0.75), 0.68);
    b.position.set(0, m.waistY + 0.03, (m.waistR + LAYER.top + 0.07) * zOf(m));
    g.add(b);
  }
  return g;
}

function buildBottom(m, item, helpers, kind, cover) {
  const g = new THREE.Group();
  const uploaded = isUploaded(item, kind);
  const base = effectiveBase(item, helpers);
  /* 褲子全件共用同一布料材質（臀殼/臀片/襠片/褲管同色同紋理同光影），
     不再用 colorMul 把臀殼壓深，否則褲襠會讀作深色三角內褲塊。 */
  const mat = fabricMat(item, helpers,
    { doubleSide: true, offsetX: uploaded ? 0.25 : 0,
      repeatX: uploaded ? 0.58 : 1, repeatY: uploaded ? 1.35 : 1.9 });
  const skirtMat = fabricMat(item, helpers,
    { doubleSide: true, repeatX: uploaded ? 1.7 : 3, repeatY: uploaded ? 2.0 : 2.4, offsetX: uploaded ? 0.25 : 0 });
  const legMat = fabricMat(item, helpers,
    { doubleSide: true, offsetX: uploaded ? 0.25 : 0,
      repeatX: uploaded ? 0.58 : 1, repeatY: uploaded ? 1.35 : 1.9,
      emissiveScale: 0.07 });   // 褲管圓面補光，與臀殼正面光影一致
  const trim = solidMat(shade(base, -32), 0.85);
  const name = item.name || '';
  const isSkirt = kind === 'skirt' || kind === 'longskirt' || /裙/.test(name);
  if (isSkirt) {
    if (kind === 'longskirt' || /長裙/.test(name)) {
      /* 原型淺灰直筒長裙：到腳踝、柔和垂直褶、無蝴蝶結；腰頭加高與上衣下襬重疊 */
      const hemY = 0.58, topY = m.waistY + 0.02;
      const hemR = 0.72 * Math.max(1, m.hipR / 0.585);  // 體型滑桿 refit
      const longMat = fabricMat(item, helpers, { doubleSide: true, repeatX: 2.5, repeatY: 3 });
      g.add(skirtShell(longMat, topY, hemY, m.waistR + 0.025, hemR, 18, 0.024, 0.86, 0.55, -0.04, (cover && cover.hasOuter) ? 0.25 : 1.7, m.hipY));   // V3.9.1 腰下早外擴+臀部淨空，雙瓣臀丘不穿出裙身
      g.add(bodyBand(trim, topY - 0.02, m.waistR + 0.018, 0.015, 0.82, null, -0.03));
      g.add(skirtHemBand(trim, hemY, hemR, 18, 0.028, 0.86, -0.05));
      return g;
    }
    const hemY = /短裙|迷你/.test(name) ? m.hipY - 0.85 : m.kneeY + 0.28;
    const topY = m.waistY + 0.02;
    const underOuter = !!(cover && cover.hasOuter);
    const hemR = underOuter ? 0.70 : 0.84;
    const skirtZ = underOuter ? 0.80 : 0.87;
    g.add(skirtShell(skirtMat, topY, hemY, m.waistR + 0.02, hemR, 14, underOuter ? 0.018 : 0.036, 0.80, 0.80, -0.035, underOuter ? 0.25 : 1.6, m.hipY));   // V3.9.1 臀丘淨空加大，粉上衣＋白裙背面下襬交界乾淨
    g.add(bodyBand(trim, topY - 0.02, m.waistR + LAYER.bottom + 0.012, 0.018, zOf(m), null, -0.018));
    g.add(skirtHemBand(trim, hemY, hemR, 14, underOuter ? 0.018 : 0.036, skirtZ));
    /* V3.9 移除裙腰蝴蝶結：穿上裝時會穿出下襬成白色色塊 */
    return g;
  }
  /* 褲子：臀殼加深加長 + 臀片/襠片 + 雙褲管（跟隨大腿-膝-踝）。
     V3.5 修背面露屁股破洞與正面褲襠色塊：舊版臀殼下緣 hemRaise 上提，
     兩褲管之間露出骨盆皮膚；新版臀殼下伸、臀丘加大，並加一體臀襠量體
     封住兩腿之間的空隙，任何角度不露皮膚/內褲。 */
  const short = /短褲|熱褲/.test(name);
  const cropped = /七分|九分/.test(name);
  const off = LAYER.bottom + 0.028;
  g.add(torsoShell(m, mat, m.hipY - 0.66, m.waistY + 0.04, off,
    { bustMound: 0, buttMound: 1.14, hemRaise: 0.34, hemBack: 0.30,
      crotchRecess: 0.17, shadeStrength: 0.18, steps: 40, seg: 80,
      rScale: t => 0.995 + 0.01 * t }));
  // 骨盆量體：包住身體骨盆（襠部內收後不露膚），與臀殼/褲管同一材質連續曲面
  g.add(ellipsoid(mat, m.hipR * 0.88, 0.240, m.hipR * 0.58, 0, m.hipY - 0.04, -0.045));   // V3.9 骨盆量體收進臀形，臀下不下垂
  // 襠片：封住兩褲管之間的空隙，內收在褲管前後緣之內，只補空隙不形成色塊
  const gusset = ellipsoid(legMat, 0.27, 0.165, 0.24, 0, m.hipY - 0.34, -0.045);   // V3.9 只補褲襠空隙
  g.add(gusset);
  if (kind === 'jeans' || uploaded) {
    // 正面褲襠縫線（拉鍊區）：沿臀殼正面中央由腰頭垂到襠底
    const seamMat = solidMat(shade(base, -52), 0.85);
    // 臀殼表面 z（複刻 organicShell 的 rzRatio/centerZ/腹臀丘，縫線貼面不浮空）
    const stopsAt = (arr, y) => {
      if (y <= arr[0][0]) return arr[0][1];
      for (let i = 0; i < arr.length - 1; i++)
        if (y <= arr[i + 1][0]) {
          const t = clamp((y - arr[i][0]) / (arr[i + 1][0] - arr[i][0]), 0, 1);
          return lerp(arr[i][1], arr[i + 1][1], t * t * (3 - 2 * t));
        }
      return arr[arr.length - 1][1];
    };
    const rzAt = y => stopsAt([[m.hipY - 0.5, 0.81], [m.hipY, 0.80], [m.waistY, 0.75],
      [m.bustY - 0.4, 0.77]], y);
    const czAt = y => stopsAt([[m.hipY - 0.5, -0.055], [m.hipY, -0.048],
      [m.waistY, -0.018], [m.bustY, 0.038]], y);
    const pelvisZ = (x, y) => -0.06 + m.hipR * 0.72 * Math.sqrt(Math.max(0,
      1 - Math.pow(x / (m.hipR * 0.94), 2) - Math.pow((y - (m.hipY - 0.20)) / 0.38, 2)));
    const frontZ = y => Math.max((m.radiusAt(y) + off) * rzAt(y) + czAt(y)
      + 0.034 * Math.exp(-Math.pow((y - (m.waistY + 0.02)) / 0.30, 2))
      - 0.14 * Math.pow(clamp((m.hipY + 0.06 - y) / 0.62, 0, 1), 2),   // 跟隨襠部內收
      pelvisZ(0, y)) + 0.003;
    const backZ = (x, y) => {
      const r = m.radiusAt(y) + off;
      const cos = -Math.sqrt(Math.max(0, 1 - Math.pow(clamp(x / r, -1, 1), 2)));
      const butt = 0.108 * 1.14 * Math.pow(-cos, 1.5)
        * Math.exp(-Math.pow((Math.abs(x) - 0.255) / 0.205, 2))
        * Math.exp(-Math.pow((y - (m.hipY - 0.03)) / 0.27, 2));
      const waistDip = 0.038 * Math.exp(-Math.pow((y - (m.waistY + 0.08)) / 0.24, 2))
        * clamp(1 - Math.pow(x / 0.40, 2), 0, 1);
      return r * rzAt(y) * cos + czAt(y) - butt + waistDip - 0.003;
    };
    const flyPts = [];
    for (let i = 0; i <= 10; i++) {
      const y = lerp(m.waistY - 0.08, m.hipY - 0.50, i / 10);
      flyPts.push(V3(0, y, frontZ(y)));
    }
    g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(flyPts), 24, 0.0085, 8), seamMat));
    // 內側褲縫：由襠底斜上至兩側大腿，界定褲管與褲襠（讀作牛仔褲結構）
    for (const s of [-1, 1]) {
      const inseamPts = [];
      for (let i = 0; i <= 8; i++) {
        const t = i / 8;
        const x = s * lerp(0.01, 0.36, Math.pow(t, 0.8));
        const y = lerp(m.hipY - 0.54, m.hipY - 0.16, t);
        const r = m.radiusAt(y) + off;
        const cos = Math.sqrt(Math.max(0.02, 1 - Math.pow(clamp(x / r, -1, 1), 2)));
        const recess = 0.17 * Math.pow(clamp((m.hipY + 0.06 - y) / 0.62, 0, 1), 2)
          * (0.55 + 0.45 * Math.exp(-Math.pow(x / 0.30, 2)));
        inseamPts.push(V3(x, y, Math.max(r * rzAt(y) * cos + czAt(y) - recess,
          pelvisZ(x, y)) + 0.004));
      }
      g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(inseamPts), 20, 0.0075, 8), seamMat));
    }
    // 背面中央縫 + 臀部 yoke 弧線：背面讀作牛仔褲臀部，不是素色色塊
    const backPts = [];
    for (let i = 0; i <= 10; i++) {
      const y = lerp(m.waistY - 0.08, m.hipY - 0.42, i / 10);
      backPts.push(V3(0, y, backZ(0, y)));
    }
    g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(backPts), 24, 0.0085, 8), seamMat));
    const yokePts = [];
    for (let i = 0; i <= 16; i++) {
      const a = lerp(-1.05, 1.05, i / 16);
      const y = m.hipY + 0.26 - 0.09 * Math.cos(a);
      const r = m.radiusAt(y) + off;
      const x = r * Math.sin(a) * 0.92;
      yokePts.push(V3(x, y, backZ(x, y)));
    }
    g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(yokePts), 32, 0.008, 8), seamMat));
    // V3.9 移除後口袋片與臀下摺線（讀作愛心/橫線怪形），臀形+yoke+中央縫已足夠
  }
  g.add(bodyBand(trim, m.waistY - 0.03, m.waistR + off - 0.030, 0.017, zOf(m), null, -0.018));
  g.add(ellipsoid(solidMat('#d9c48a', 0.4), 0.045, 0.045, 0.028,
    0, m.waistY - 0.03, (m.waistR + off + 0.018) * zOf(m) - 0.018));
  const hemT = short ? 0.34 : cropped ? 0.78 : 0.99;
  for (const s of [-1, 1]) {
    // 褲管中心線跟隨腿曲線（大腿前凸/小腿肚後隆），半徑=腿剖面+偏移，腿不穿出
    const hip = V3(s * m.leg.hip.x * 0.97, m.leg.hip.y + 0.14, 0);
    const knee = V3(s * m.leg.knee.x, m.leg.knee.y, m.leg.knee.z);
    const ank = V3(s * m.leg.ankle.x, m.ankleY + 0.02, 0.01);
    const thighMid = hip.clone().lerp(knee, 0.42); thighMid.z += 0.034;
    const aboveKnee = hip.clone().lerp(knee, 0.82); aboveKnee.z += 0.028;
    const calf = knee.clone().lerp(ank, 0.26); calf.z -= 0.082;
    const shin = knee.clone().lerp(ank, 0.62); shin.z -= 0.018;
    const pts = [hip, thighMid, aboveKnee, knee, calf, shin, ank];
    const end = pointAlong(pts, hemT);
    const rAt = t => profileAt([[0, m.legR.thigh * 1.05], [0.16, m.legR.thigh * 1.00],
          [0.34, m.legR.thigh * 0.86], [0.46, m.legR.thigh * 0.68], [0.525, m.legR.thigh * 0.585],
          [0.60, m.legR.calf * 1.02], [0.72, m.legR.calf * 0.84], [0.88, m.legR.calf * 0.58],
          [1, 0.072]], t) + 0.048;
    const ctrl = [];
    {
      let total = 0; const lens = [];
      for (let i = 0; i < pts.length - 1; i++) { const l = pts[i].distanceTo(pts[i + 1]); lens.push(l); total += l; }
      let acc = 0;
      for (let i = 0; i < pts.length; i++) {
        if (acc / total <= hemT + 1e-6) ctrl.push(pts[i].clone());
        if (i < lens.length) acc += lens[i];
      }
      if (ctrl.length < 2 || ctrl[ctrl.length - 1].distanceTo(end) > 0.02) ctrl.push(end);
    }
    const nCtrl = Math.max(3, Math.round(hemT * 9));
    g.add(taperedTube(legMat, ctrl,
      t => rAt(t * hemT) * (1 + 0.07 * (1 - clamp(t / 0.25, 0, 1))),   // 褲管上段加寬覆蓋臀殼
      { segs: 44, radial: 24, capStart: false, capEnd: false, zScale: 1.06, xScale: 0.97,
        shadeStrength: 0.18 }));
    const dir = end.clone().sub(pointAlong(pts, Math.max(0, hemT - 0.05))).normalize();
    const cuff = mesh(new THREE.TorusGeometry(rAt(hemT) - 0.006, 0.028, 10, 26), trim, end.x, end.y, end.z);
    cuff.quaternion.setFromUnitVectors(V3(0, 0, 1), dir);
    g.add(cuff);
    if (kind === 'jeans' || uploaded) {   // 口袋弧線
      const surfZ = (x, y) => {
        const r = m.radiusAt(y) + LAYER.bottom + 0.004;
        return Math.sqrt(Math.max(0.01, r * r - x * x)) * zOf(m) - 0.02;
      };
      const pocketPts = [[0.19, m.waistY - 0.14], [0.36, m.waistY - 0.24], [0.47, m.hipY + 0.30]]
        .map(([x, y]) => V3(s * x, y, surfZ(x, y)));
      g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pocketPts), 12, 0.009, 8),
        solidMat(shade(base, -48), 0.8)));
    }
  }
  return g;
}

function buildInner(m, item, helpers, kind, cover) {
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = effectiveBase(item, helpers);
  const trim = solidMat(shade(base, -26), 0.8);
  const cv = cover
    ? { showBra: cover.innerShowBra, showPanty: cover.innerShowPanty }
    : { showBra: true, showPanty: true };
  if (!cv.showBra && !cv.showPanty) return new THREE.Group();
  return buildUnderwear(m, mat, trim, LAYER.inner, cv);
}

function buildShoes(m, item, helpers, kind) {
  const g = new THREE.Group();
  if (kind === 'socks' || /襪/.test(item.name || '')) {
    /* 原型白襪+白拖鞋：羅紋襪筒包腳踝、襪面包腳、拖鞋底+鞋面帶 */
    const sockMat = fabricMat(item, helpers, { roughness: 0.92, repeatX: 3, repeatY: 1, doubleSide: true });
    const soleMat2 = solidMat('#dfe5ea', 0.75);
    for (const s of [-1, 1]) {
      const fx = s * m.leg.ankle.x, fz = 0;
      g.add(taperedTube(sockMat,
        [V3(fx, 0.74, fz - 0.01), V3(fx, 0.44, fz), V3(fx, 0.16, fz)],
        t => profileAt([[0, 0.112], [0.5, 0.104], [1, 0.098]], t),
        { segs: 22, radial: 24, capStart: false, capEnd: false, foldAmp: 0.02, foldN: 12 }));
      const rim = mesh(new THREE.TorusGeometry(0.110, 0.016, 10, 28), sockMat, fx, 0.74, fz - 0.01);
      rim.rotation.x = Math.PI / 2;
      g.add(rim);
      const footZ = 0.145;
      const sockFoot = ellipsoid(sockMat, 0.120, 0.108, 0.395, fx, 0.100, footZ + 0.01);
      g.add(sockFoot);
      const sole = ellipsoid(soleMat2, 0.124, 0.034, 0.405, fx, 0.030, footZ);
      g.add(sole);
      const strap = ellipsoid(sockMat, 0.120, 0.074, 0.170, fx, 0.108, footZ + 0.18);
      g.add(strap);   // 拖鞋鞋面
    }
    return g;
  }
  /* V3.8 上傳鞋靴卡通化：依名稱判斷鞋型（無法判斷預設運動鞋包覆款），
     顏色取自照片分析主色（黑鞋面→淺色厚鞋底），尺寸完整包住腳掌。
     觸發布料分析取得 _fabricBase；既有已上傳鞋自動套用不需重傳。 */
  const uploaded = isUploaded(item, kind);
  if (uploaded) fabricTexture(item, helpers);
  const base = effectiveBase(item, helpers);
  const name = item.name || '';
  const shoeType = kind === 'heels' || /高跟/.test(name) ? 'heels'
    : /靴/.test(name) ? 'boots'
    : /涼鞋|拖鞋|slipper|sandal/i.test(name) ? 'sandals'
    : /皮鞋|樂福|loafer|oxford/i.test(name) ? 'loafers'
    : 'sneakers';   // 運動/跑/球鞋/上傳未知 → 運動鞋
  const mat = uploaded
    ? solidMat(base, 0.62, true)
    : fabricMat(item, helpers, { roughness: 0.55, repeatX: 1, repeatY: 1, doubleSide: true });
  const baseLum = (() => { const [r, g2, b] = hexRgb(base); return (r + g2 + b) / 3; })();
  const soleMat = solidMat(shoeType === 'sneakers'
    ? (baseLum < 110 ? '#eef1f4' : shade(base, -70))   // 黑運動鞋→白鞋底邊
    : shade(base, -52), 0.6);
  const accentMat = solidMat(shoeType === 'sneakers'
    ? (baseLum < 110 ? '#f4f6f8' : shade(base, 46)) : shade(base, 34), 0.6);
  const heels = shoeType === 'heels';
  const boots = shoeType === 'boots';
  for (const s of [-1, 1]) {
    const fx = s * m.leg.ankle.x;
    const shoe = new THREE.Group();
    shoe.position.x = fx;
    if (boots) {
      const top = V3(0, m.kneeY - 0.18, 0.03), bot = V3(0, m.ankleY + 0.02, 0.01);
      const calfP = V3(0, m.kneeY - 0.55, -0.055), shinP = V3(0, m.ankleY + 0.42, -0.01);
      shoe.add(taperedTube(mat, [top, calfP, shinP, bot],
        t => profileAt([[0, m.legR.calf + 0.062], [0.35, m.legR.calf + 0.055], [1, 0.152]], t),
        { segs: 24, radial: 20, capStart: false, capEnd: false, zScale: 1.05, xScale: 0.98 }));
      const rim = mesh(new THREE.TorusGeometry(m.legR.calf + 0.05, 0.035, 10, 26), soleMat, 0, top.y, 0.01);
      rim.rotation.x = Math.PI / 2;
      shoe.add(rim);
    }
    // 鞋身：側面輪廓擠出（鞋頭-鞋面-腳踝-鞋跟一體，側看是乾淨鞋型）
    const shoeProfile = (pts2, width, smat) => {
      const sh2 = new THREE.Shape();
      sh2.moveTo(pts2[0][0], pts2[0][1]);
      for (let i = 1; i < pts2.length - 1; i++) {
        const [x, y] = pts2[i], [nx, ny] = pts2[i + 1];
        sh2.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
      }
      sh2.lineTo(pts2[pts2.length - 1][0], pts2[pts2.length - 1][1]);
      const geo = new THREE.ExtrudeGeometry(sh2, {
        depth: width - 0.05, bevelEnabled: true, bevelThickness: 0.025,
        bevelSize: 0.022, bevelSegments: 3, curveSegments: 12,
      });
      geo.translate(0, 0, -(width - 0.05) / 2);
      const ms = mesh(geo, smat);
      ms.rotation.y = -Math.PI / 2;   // shape x 軸 → 世界 +Z（腳尖方向）
      return ms;
    };
    if (heels) {
      /* V3.9 高跟鞋重塑：包頭鞋面漸低、足弓曲線、細高跟，不再是拖鞋塊 */
      /* V3.9.1 跟杯包住腳跟下伸、鞋跟加粗置於跟杯下，背面不再是踝套＋白球腳跟 */
      shoe.add(shoeProfile([[0.565, 0.035], [0.535, 0.11], [0.40, 0.20], [0.16, 0.305],
        [0.0, 0.385], [-0.15, 0.405], [-0.215, 0.32], [-0.22, 0.18], [-0.205, 0.08],
        [-0.10, 0.14], [0.10, 0.10], [0.28, 0.045], [0.44, 0.028]], 0.225, mat));
      const heel = mesh(new THREE.CylinderGeometry(0.022, 0.031, 0.36, 14), soleMat, 0, 0.17, -0.165);
      heel.rotation.x = 0.08;
      shoe.add(heel);
      shoe.add(shoeProfile([[0.58, 0.012], [0.34, 0.02], [0.02, 0.13], [-0.16, 0.13],
        [-0.205, 0.10], [-0.19, 0.05], [-0.02, 0.09], [0.22, 0.0], [0.46, 0.0]], 0.22, soleMat));
      const strap = mesh(new THREE.TorusGeometry(0.096, 0.015, 8, 24), mat, 0, m.ankleY + 0.02, 0.0);
      strap.rotation.x = Math.PI / 2 - 0.22;
      shoe.add(strap);
      const b = bow(solidMat(shade(base, 34), 0.65), 0.40);
      b.position.set(0, 0.140, 0.475); b.rotation.x = -0.35;
      shoe.add(b);
    } else if (shoeType === 'sandals') {
      shoe.add(shoeProfile([[0.67, 0.0], [0.67, 0.055], [0.2, 0.06], [-0.26, 0.055],
        [-0.26, 0.0]], 0.26, soleMat));
      for (const [zy, zz] of [[0.16, 0.42], [0.20, 0.16]]) {
        const strap = mesh(new THREE.TorusGeometry(0.125, 0.030, 8, 24), mat, 0, zy, zz);
        strap.rotation.x = Math.PI / 2 - 0.45;
        strap.scale.set(1, 1, 0.72);
        shoe.add(strap);
      }
    } else {
      /* 運動鞋/樂福：包覆鞋面+鞋舌+厚鞋底+後跟，完整包住腳掌（鞋長≈腳長+餘裕） */
      const collarH = shoeType === 'sneakers' ? 0.335 : 0.27;
      shoe.add(shoeProfile([[0.68, 0.075], [0.655, 0.155], [0.46, 0.205], [0.24, 0.265],
        [0.06, collarH], [-0.10, collarH + 0.015], [-0.215, 0.30], [-0.265, 0.16],
        [-0.255, 0.075], [0.0, 0.06], [0.44, 0.06]], 0.275, mat));
      // 厚鞋底（淺色邊條，運動鞋特徵）
      shoe.add(shoeProfile([[0.695, 0.0], [0.69, 0.108], [0.3, 0.118], [-0.26, 0.112],
        [-0.275, 0.0]], 0.295, soleMat));
      // 鞋頭包覆片 + 後跟片（同色系深淺，讀作拼接鞋面）
      const toeCap = ellipsoid(solidMat(shade(base, baseLum < 110 ? 26 : -22), 0.6, true),
        0.132, 0.085, 0.170, 0, 0.115, 0.52);
      shoe.add(toeCap);
      const heelCounter = ellipsoid(solidMat(shade(base, baseLum < 110 ? 20 : -18), 0.6, true),
        0.128, 0.150, 0.085, 0, 0.20, -0.205);
      shoe.add(heelCounter);
      if (shoeType === 'sneakers') {
        // 鞋舌
        const tongue = ellipsoid(mat, 0.085, 0.150, 0.045, 0, 0.335, 0.055);
        tongue.rotation.x = -0.42;
        shoe.add(tongue);
        // 鞋帶：四道交叉橫帶（淺色，與黑鞋面對比）
        for (let i = 0; i < 4; i++) {
          const t = i / 3, lz = lerp(0.30, 0.085, t), ly = lerp(0.235, 0.345, t);
          shoe.add(capsuleBetween(accentMat, V3(-0.082, ly, lz), V3(0.082, ly + 0.012, lz - 0.045), 0.0165));
          shoe.add(capsuleBetween(accentMat, V3(0.082, ly, lz), V3(-0.082, ly + 0.012, lz - 0.045), 0.0165));
        }
        // 側邊條紋
        for (const sd of [-1, 1]) {
          const stripe = capsuleBetween(accentMat,
            V3(sd * 0.138, 0.115, -0.16), V3(sd * 0.140, 0.165, 0.34), 0.020);
          shoe.add(stripe);
        }
        // 鞋領口環
        const collar = mesh(new THREE.TorusGeometry(0.112, 0.026, 10, 26), mat, 0, 0.345, -0.015);
        collar.rotation.x = Math.PI / 2 - 0.18;
        shoe.add(collar);
      } else {
        // 樂福鞋橫帶
        const strapBar = ellipsoid(accentMat, 0.140, 0.038, 0.075, 0, 0.255, 0.20);
        shoe.add(strapBar);
      }
    }
    shoe.scale.z = heels ? 0.95 : 0.94;   // V3.9.1 鞋長跟隨收短後腳掌貼合
    g.add(shoe);
  }
  return g;
}
function buildAccessory(m, item, helpers, kind, cover) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { roughness: 0.6, repeatX: 1, repeatY: 1 });
  const base = effectiveBase(item, helpers);
  const name = item.name || '';
  if (kind === 'headband' || /髮箍|髮飾|頭飾/.test(name)) {
    const arc = Math.PI * 0.98;
    const band = mesh(new THREE.TorusGeometry(0.50, 0.034, 12, 44, arc), mat,
      0, m.headCY + 0.03, -0.01);
    band.rotation.z = (Math.PI - arc) / 2;
    band.rotation.x = -0.10;
    const hbPad = 0.045;
    band.scale.set((m.headR.x + hbPad) / 0.50, (m.headR.y + 0.045) / 0.50, 1);
    g.add(band);
    const pearl = solidMat('#fffaf2', 0.32);
    for (let i = 0; i < 11; i++) {
      const a = (Math.PI - arc) / 2 + arc * i / 10;
      g.add(ellipsoid(pearl, 0.046, 0.046, 0.046,
        Math.cos(a) * (m.headR.x + hbPad),
        m.headCY + 0.03 + Math.sin(a) * (m.headR.y + 0.045), 0.03));
    }
    const b = bow(solidMat('#f7c8d8', 0.65), 1.0);
    b.position.set(0.31, m.headCY + 0.50, 0.16);
    b.rotation.z = 0.35;
    g.add(b);
    return g;
  }
  if (/項鍊|頸鏈|吊墜/.test(name)) {
    const gold = solidMat(base === '#c9b8c4' ? '#e8cf9a' : base, 0.3);
    const chain = mesh(new THREE.TorusGeometry(0.235, 0.018, 10, 40), gold,
      0, m.neckBaseY + 0.04, 0.05);
    chain.rotation.x = Math.PI / 2 - 0.42;
    g.add(chain);
    g.add(ellipsoid(solidMat('#f2a7c3', 0.25), 0.055, 0.07, 0.04, 0,
      m.neckBaseY - 0.17, 0.350));
    return g;
  }
  if (/耳環/.test(name)) {
    const gold = solidMat('#e8cf9a', 0.3);
    const earY = m.headCY + 0.02 + (clamp(m.doll.earPos, 0, 100) - 50) * 0.0045;
    for (const s of [-1, 1]) {
      const ex = s * (m.headR.x + (m.doll.elf ? 0.10 : 0.02));
      g.add(capsuleBetween(gold, V3(ex, earY - 0.04, 0), V3(ex, earY - 0.20, 0.01), 0.012));
      g.add(ellipsoid(solidMat('#f7c8d8', 0.3), 0.045, 0.06, 0.045, ex, earY - 0.27, 0.01));
    }
    return g;
  }
  // 預設：托特斜背包（圓角方盒 + 正面上翻蓋，垂在右臀外側、手不重疊）
  const trim = solidMat(shade(base, -30), 0.65);
  const bagX = m.hipR + 0.36 + (cover && cover.hasOuter ? 0.10 : 0), bagY = m.hipY - 0.40, bagZ = 0.04;   // V3.6 配飾在外套外層
  const roundedBox = (w, h, depth, rad) => {
    const sh = new THREE.Shape(), x = -w / 2, y = -h / 2;
    sh.moveTo(x + rad, y);
    sh.lineTo(x + w - rad, y); sh.quadraticCurveTo(x + w, y, x + w, y + rad);
    sh.lineTo(x + w, y + h - rad); sh.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    sh.lineTo(x + rad, y + h); sh.quadraticCurveTo(x, y + h, x, y + h - rad);
    sh.lineTo(x, y + rad); sh.quadraticCurveTo(x, y, x + rad, y);
    const geo = new THREE.ExtrudeGeometry(sh, {
      depth: depth - 0.06, bevelEnabled: true, bevelThickness: 0.03,
      bevelSize: 0.03, bevelSegments: 3, curveSegments: 10,
    });
    geo.translate(0, 0, -depth / 2 + 0.03);
    return geo;
  };
  const body = mesh(roundedBox(0.56, 0.52, 0.24, 0.10), mat, bagX, bagY, bagZ);
  body.rotation.z = -0.05;
  g.add(body);
  const flap = mesh(roundedBox(0.52, 0.22, 0.07, 0.07),
    solidMat('#f2a7c3', 0.65), bagX, bagY + 0.16, bagZ + 0.125);
  flap.rotation.z = -0.05;
  g.add(flap);
  g.add(ellipsoid(solidMat('#e8cf9a', 0.3), 0.045, 0.045, 0.028, bagX, bagY + 0.06, bagZ + 0.17));
  const b = bow(solidMat('#f2a7c3', 0.65), 0.55);
  b.position.set(bagX - 0.17, bagY + 0.17, bagZ + 0.17);
  g.add(b);
  const strapZ = cover && cover.hasOuter ? 0.14 : 0;   // 背帶壓在外套外面
  const strapPts = [V3(-m.shoulderX + 0.08, m.shoulderY + 0.10, 0.16 + strapZ),
       V3(-0.18, m.bustY + 0.02, 0.62 + strapZ), V3(0.30, m.waistY + 0.02, 0.48 + strapZ),
       V3(bagX - 0.16, bagY + 0.28, bagZ + 0.06)];
  g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(strapPts), 28, 0.034, 10), trim));
  return g;
}

const GARMENT_BUILDERS = {
  '上裝': buildTop, '外搭': buildOuter, '連衣裙': buildDress, '下裝': buildBottom,
  '內衣褲': buildInner, '鞋靴': buildShoes, '配飾': buildAccessory,
};

/* ============================================================================
   buildDollGroup — Node 可用（無 document 時純色材質）。wornItems 為 item 物件陣列。
   ========================================================================== */
/* V3.5 遮蔽規則：穿上裝/洋裝 → 不畫胸衣（肩帶/罩杯不透出）；
   穿下裝/洋裝 → 不畫內褲（褲邊不露出）；穿內衣褲衣物時預設底層讓位。
   脫下全部才回到粉色內衣褲底層。 */
function coverRules(wornItems) {
  const cats = new Set((wornItems || []).filter(Boolean).map(i => i.cat));
  const topCover = cats.has('上裝') || cats.has('連衣裙');
  const bottomCover = cats.has('下裝') || cats.has('連衣裙');
  const hasInner = cats.has('內衣褲');
  const hasOuter = cats.has('外搭');
  /* V3.6 外搭也遮蔽內衣：外套背面領口不再露出粉色肩帶尖 */
  return {
    showBra: !topCover && !hasOuter && !hasInner,
    showPanty: !bottomCover && !hasOuter && !hasInner,
    innerShowBra: !topCover && !hasOuter,
    innerShowPanty: !bottomCover && !hasOuter,
    hasOuter,
  };
}
function buildGarments(m, wornItems, helpers, cover) {
  const g = new THREE.Group();
  const items = Array.isArray(wornItems) ? wornItems.filter(Boolean) : [];
  // 繪製順序：內衣褲 → 下裝 → 上裝/洋裝 → 外搭 → 鞋靴 → 配飾（半徑分層為主，順序為輔）
  const order = { '內衣褲': 0, '下裝': 1, '上裝': 2, '連衣裙': 2, '外搭': 3, '鞋靴': 4, '配飾': 5 };
  const sorted = items.slice().sort((a, b) => (order[a.cat] ?? 6) - (order[b.cat] ?? 6));
  for (const item of sorted) {
    const builder = GARMENT_BUILDERS[item.cat];
    if (!builder) continue;
    try { g.add(builder(m, item, helpers, helpers.itemKind(item), cover)); }
    catch (e) { if (hasWindow && window.console) console.warn('[Doll3D] garment failed', item, e); }
  }
  return g;
}
export function buildDollGroup(rawDoll, wornItems, helpers) {
  const m = bodyMetrics(rawDoll);
  const h = resolveHelpers(helpers);
  const g = new THREE.Group();
  const cover = coverRules(wornItems);
  g.add(buildBody(m, cover));
  g.add(buildHair(m));
  if (m.doll.glasses) g.add(buildGlasses(m));
  g.add(buildGarments(m, wornItems, h, cover));
  g.scale.y = m.heightScale;      // 身高縮放，腳底留在 y=0
  g.userData.metrics = m;
  return g;
}

/* 圓框眼鏡：鏡框 torus + 鼻橋 + 鏡腿到耳 + 淡鏡片；依臉部地標定位，
   跟隨臉型寬度與耳朵位置，客製化可開關（doll.glasses）。 */
function buildGlasses(m) {
  const d = m.doll, g = new THREE.Group();
  const frame = stdMat('#3d2c26', 0.38);
  const lensMat = new THREE.MeshStandardMaterial({ color: new THREE.Color('#dfeaf2'),
    roughness: 0.12, metalness: 0, transparent: true, opacity: 0.10,
    depthWrite: false, side: THREE.DoubleSide });
  const cx = 0;
  const eyeY = m.eyeY - 0.055;
  const faceK = { oval: 0.97, egg: 1.0, round: 1.06, natural: 1.02 }[d.faceShape] ?? 1;
  const eyeDX = 0.186 * faceK;
  const rimRX = 0.166 * faceK, rimRY = rimRX * 0.94;
  const frontZ = 0.480;
  const earY = m.headCY - 0.01 + (clamp(d.earPos, 0, 100) - 50) * 0.0045;
  for (const sgn of [-1, 1]) {
    const ex = cx + sgn * eyeDX;
    const rim = mesh(new THREE.TorusGeometry(1, 0.0115, 10, 44), frame, ex, eyeY, frontZ);
    rim.scale.set(rimRX, rimRY, 1);
    g.add(rim);
    const lens = mesh(new THREE.CircleGeometry(0.96, 36), lensMat, ex, eyeY, frontZ - 0.004);
    lens.scale.set(rimRX, rimRY, 1);
    lens.castShadow = false;
    g.add(lens);
    // 鏡腿：框外緣 → 耳上（微彎，貼頭側）
    const hinge = V3(ex + sgn * rimRX * 0.98, eyeY + rimRY * 0.30, frontZ - 0.015);
    const mid = V3(cx + sgn * (m.headR.x + 0.022) * faceK, eyeY + rimRY * 0.34, frontZ * 0.38);
    const ear = V3(cx + sgn * (m.headR.x + 0.015), earY + 0.055, -0.02);
    g.add(mesh(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([hinge, mid, ear]), 20, 0.0105, 8), frame));
    // 鼻托
    g.add(ellipsoid(frame, 0.010, 0.020, 0.010,
      cx + sgn * eyeDX * 0.30, eyeY - rimRY * 0.46, frontZ - 0.045));
  }
  // 鼻橋（微拱）
  const bridgePts = [V3(cx - eyeDX + rimRX * 0.82, eyeY + rimRY * 0.52, frontZ),
    V3(cx, eyeY + rimRY * 0.66, frontZ + 0.012),
    V3(cx + eyeDX - rimRX * 0.82, eyeY + rimRY * 0.52, frontZ)];
  g.add(mesh(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(bridgePts), 16, 0.0105, 8), frame));
  return g;
}
function disposeGroup(group) {
  if (!group) return;
  group.traverse(obj => {
    if (obj.geometry) obj.geometry.dispose();
    const mats = Array.isArray(obj.material) ? obj.material : (obj.material ? [obj.material] : []);
    for (const mat of mats) {
      if (mat.map && mat.userData.ownMap) mat.map.dispose();   // 布料 clone
      mat.dispose();                                            // 快取貼圖本體不釋放
    }
  });
}

/* ============================================================================
   執行期：renderer / 相機取景 / 觸控旋轉 / 快照。只在瀏覽器啟用。
   ========================================================================== */
const state = {
  inited: false, renderer: null, scene: null, camera: null, canvas: null,
  host: null, mode: 'dress', close: false, autoRotate: false,
  rotGroup: null, swayGroup: null, dollGroup: null, floor: null,
  rotY: 0, velY: 0, pitch: 0.045, zoom: 1,
  camTarget: V3(0, 3.78, 0), camDist: 14.6,
  goalTarget: V3(0, 3.78, 0), goalDist: 14.6,
  needsRebuild: false, pendingUpdate: false, lastW: 0, lastH: 0,
  dragging: false, lastTime: 0,
};
function probeWebGL() {
  if (!hasDocument) return false;
  try {
    const cv = document.createElement('canvas');
    const gl = cv.getContext('webgl2') || cv.getContext('webgl') ||
      cv.getContext('experimental-webgl');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_lose_context');
    if (ext) ext.loseContext();
    return true;
  } catch (e) { return false; }
}
const webglAvailable = probeWebGL();

function hostForMode(mode) {
  if (!hasDocument) return null;
  return document.getElementById(mode === 'custom' ? 'customGlHost' : 'glHost');
}
/* 取景：依 host 長寬比算剛好框住全身/頭肩的距離，再乘使用者縮放 */
function fitDistance(aspect, close, legShift) {
  const fov = 32 * Math.PI / 180;
  const fitH = close ? 2.35 : 8.35 + Math.max(0, legShift || 0) * 1.2;   // V4.0 身體拉長後全身取景
  const fitW = close ? 1.95 : 3.6;
  const dH = (fitH / 2) / Math.tan(fov / 2);
  const dW = (fitW / 2) / (Math.tan(fov / 2) * Math.max(0.2, aspect));
  return Math.max(dH, dW);
}
function framingGoal(aspect) {
  const close = state.mode === 'custom' && state.close;
  const doll = (hasWindow && window.WardrobeApp && window.WardrobeApp.doll) || DEFAULT_DOLL;
  const shift = (clamp(doll.leg || 100, 60, 150) - 100) * 0.012;
  return {
    target: close ? V3(0, 6.66 + shift, 0) : V3(0, 3.78 + shift * 0.5, 0),
    dist: fitDistance(aspect, close, shift) * state.zoom,
  };
}
function applyCamera() {
  const cam = state.camera;
  if (!cam) return;
  const p = state.pitch, d = clamp(state.camDist, 2.2, 26);
  cam.position.set(
    state.camTarget.x,
    state.camTarget.y + Math.sin(p) * d,
    state.camTarget.z + Math.cos(p) * d);
  cam.lookAt(state.camTarget);
}
function currentAspect() {
  const h = state.host;
  if (h && h.clientWidth > 0 && h.clientHeight > 0) return h.clientWidth / h.clientHeight;
  return state.camera ? state.camera.aspect : 0.55;
}
function refit(snap) {
  const goal = framingGoal(currentAspect());
  state.goalTarget.copy(goal.target);
  state.goalDist = goal.dist;
  if (snap) { state.camTarget.copy(goal.target); state.camDist = goal.dist; applyCamera(); }
}

function resize() {
  if (!state.inited || !state.host) return;
  const w = state.host.clientWidth, h = state.host.clientHeight;
  if (w > 0 && h > 0) {
    state.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    state.renderer.setSize(w, h, false);
    state.camera.aspect = w / h;
    state.camera.updateProjectionMatrix();
    state.lastW = w; state.lastH = h;
  }
  refit(false);
  requestRender();
}
let renderQueued = false;
function requestRender() { renderQueued = true; }   // RAF 迴圈本來就每幀檢查，此旗標供貼圖載入後喚醒

function rebuild() {
  state.needsRebuild = false;
  const app = hasWindow ? window.WardrobeApp : null;
  const doll = (app && app.doll) || DEFAULT_DOLL;
  const items = (app && app.items) || [];
  const wornIds = (app && app.worn) || [];
  const byId = new Map(items.map(it => [it.id, it]));
  const wornItems = wornIds.map(id => byId.get(id)).filter(Boolean);
  const helpers = app ? { garmentBase: app.garmentBase, itemKind: app.itemKind } : null;
  const group = buildDollGroup(doll, wornItems, helpers);
  if (state.dollGroup) {
    state.swayGroup.remove(state.dollGroup);
    disposeGroup(state.dollGroup);
  }
  state.dollGroup = group;
  state.swayGroup.add(group);
  refit(false);
}

function init() {
  if (state.inited) return true;
  if (!hasWindow || !hasDocument || !webglAvailable) return false;
  const host = hostForMode(state.mode) || hostForMode('dress') || hostForMode('custom');
  if (!host) return false;
  try {
    const renderer = new THREE.WebGLRenderer({
      alpha: true, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;   // 柔和色調，去平板塑膠感
    renderer.toneMappingExposure = 1.04;
    renderer.setClearColor(0x000000, 0);
    const canvas = renderer.domElement;
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;';
    host.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 0.55, 0.1, 80);
    // 燈光：半球環境 + 主光（陰影）+ 補光 + 輪廓光
    scene.add(new THREE.HemisphereLight(0xfff6ec, 0xe8d5e0, 1.22));   // V3.9 環境光提高，全身膚色差距只剩法線明暗
    const key = new THREE.DirectionalLight(0xfff2e6, 1.12);
    key.position.set(4.5, 9.5, 6.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -4.5; key.shadow.camera.right = 4.5;
    key.shadow.camera.top = 9; key.shadow.camera.bottom = -1;
    key.shadow.camera.near = 2; key.shadow.camera.far = 26;
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.025; key.shadow.radius = 5;
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffe9f2, 0.72);
    fill.position.set(-5, 4.5, 5);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xdfeaff, 0.70);
    rim.position.set(-2.5, 7.5, -6.5);
    scene.add(rim);
    // 地面陰影圓盤
    const floor = new THREE.Mesh(new THREE.CircleGeometry(2.7, 44),
      new THREE.ShadowMaterial({ opacity: 0.14 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.001;
    floor.receiveShadow = true;
    scene.add(floor);
    // rotGroup（使用者旋轉）> swayGroup（呼吸/搖晃）> dollGroup
    const rotGroup = new THREE.Group();
    const swayGroup = new THREE.Group();
    rotGroup.add(swayGroup);
    scene.add(rotGroup);

    Object.assign(state, { renderer, scene, camera, canvas, host, rotGroup, swayGroup, floor });
    state.inited = true;
    attachControls(canvas);
    resize();
    refit(true);
    rebuild();                       // 先把目前狀態建出來（含 init 前排隊的 update）
    state.pendingUpdate = false;
    state.lastTime = performance.now();
    requestAnimationFrame(frame);
    return true;
  } catch (e) {
    if (window.console) console.warn('[Doll3D] init failed', e);
    return false;
  }
}

function frame(now) {
  requestAnimationFrame(frame);
  if (!state.inited) return;
  const dt = Math.min(0.05, (now - state.lastTime) / 1000 || 0.016);
  state.lastTime = now;
  if (state.needsRebuild) rebuild();
  const host = state.host;
  const visible = host && host.clientWidth > 0 && host.clientHeight > 0 &&
    state.canvas.offsetParent !== null &&
    (!hasDocument || document.visibilityState === 'visible');
  if (!visible) return;              // 隱藏時暫停渲染（重建已在上面完成）
  if (host.clientWidth !== state.lastW || host.clientHeight !== state.lastH) resize();
  // 旋轉慣性 + 自動旋轉
  if (!state.dragging) {
    if (Math.abs(state.velY) > 0.0004) { state.rotY += state.velY; state.velY *= 0.94; }
    if (state.autoRotate) state.rotY += dt * 0.55;
  }
  state.rotGroup.rotation.y = state.rotY;
  // 呼吸微動（內層，不干擾使用者旋轉）：極輕微，不做假動作、不造成歪斜感
  {
    const t = now / 1000;
    state.swayGroup.rotation.z = Math.sin(t * 0.7) * 0.0022;
    state.swayGroup.position.y = Math.sin(t * 1.4) * 0.005;
    state.swayGroup.scale.y = 1 + Math.sin(t * 1.4) * 0.001;
  }
  // 相機平滑趨近目標取景
  const k = 1 - Math.pow(0.0018, dt);            // 約 0.35 秒到位
  state.camTarget.lerp(state.goalTarget, k);
  state.camDist = lerp(state.camDist, state.goalDist, k);
  applyCamera();
  state.renderer.render(state.scene, state.camera);
  renderQueued = false;
}

/* ---------------- 觸控/滑鼠控制（只綁 canvas，不擋 UI 按鈕） ---------------- */
function attachControls(canvas) {
  const pointers = new Map();
  let lastX = 0, lastY = 0, lastT = 0, pinchDist = 0, lastTapT = 0, lastTapX = 0, lastTapY = 0;
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    state.dragging = true; state.velY = 0;
    lastX = e.clientX; lastY = e.clientY; lastT = performance.now();
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
    }
    if (pointers.size === 1) {        // 雙擊/雙點重置
      const now = performance.now();
      if (now - lastTapT < 320 && Math.hypot(e.clientX - lastTapX, e.clientY - lastTapY) < 44) {
        resetView(); lastTapT = 0;
      } else { lastTapT = now; lastTapX = e.clientX; lastTapY = e.clientY; }
    }
  });
  canvas.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {        // 雙指縮放
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0 && d > 0) {
        state.zoom = clamp(state.zoom * (pinchDist / d), 0.45, 1.9);
        refit(false);
      }
      pinchDist = d;
      return;
    }
    const dx = e.clientX - lastX, dy = e.clientY - lastY;
    const now = performance.now(), dt = Math.max(1, now - lastT);
    state.rotY += dx * 0.011;
    state.velY = clamp(dx * 0.011 * (16.7 / dt), -0.22, 0.22);
    state.pitch = clamp(state.pitch + dy * 0.0028, -0.14, 0.50);
    lastX = e.clientX; lastY = e.clientY; lastT = now;
  });
  const release = e => {
    pointers.delete(e.pointerId);
    if (pointers.size === 0) state.dragging = false;
    pinchDist = 0;
  };
  canvas.addEventListener('pointerup', release);
  canvas.addEventListener('pointercancel', release);
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    state.zoom = clamp(state.zoom * Math.exp(e.deltaY * 0.0011), 0.45, 1.9);
    refit(false);
  }, { passive: false });
  canvas.addEventListener('dblclick', e => { e.preventDefault(); resetView(); });
}

function update() {
  if (!state.inited) { state.pendingUpdate = true; return; }
  state.needsRebuild = true;          // RAF 合併：滑桿拖曳連續呼叫只重建一次/幀
}
function setMode(mode) {
  state.mode = mode === 'custom' ? 'custom' : 'dress';
  if (!state.inited) return;
  const host = hostForMode(state.mode);
  if (host && host !== state.host) {
    host.appendChild(state.canvas);   // 搬移 canvas（renderer 狀態保留）
    state.host = host;
    state.lastW = state.lastH = 0;
  }
  resize();
  refit(false);
}
function setClose(close) {
  state.close = !!close;
  if (state.inited) refit(false);
}
function setAutoRotate(on) { state.autoRotate = !!on; }
function resetView() {
  state.rotY = 0; state.velY = 0; state.pitch = 0.045; state.zoom = 1;
  if (state.inited) refit(false);
}
/* 離屏快照：暫時改尺寸/取景渲染，之後完整還原，不干擾目前模式與角度 */
function snapshot(opts) {
  if (!state.inited) return null;
  const o = opts || {};
  const w = Math.max(16, o.width || 300), h = Math.max(16, o.height || 600);
  if (state.needsRebuild) rebuild();
  const r = state.renderer;
  const prevSize = new THREE.Vector2();
  r.getSize(prevSize);
  const prevPR = r.getPixelRatio();
  const prevAspect = state.camera.aspect;
  const prevTarget = state.camTarget.clone(), prevDist = state.camDist;
  const prevSway = { rz: state.swayGroup.rotation.z, y: state.swayGroup.position.y, sy: state.swayGroup.scale.y };
  try {
    const close = o.close !== undefined ? !!o.close
      : (state.mode === 'custom' && state.close);
    const doll = (window.WardrobeApp && window.WardrobeApp.doll) || DEFAULT_DOLL;
    const shift = (clamp(doll.leg || 100, 60, 150) - 100) * 0.012;
    state.camTarget.copy(close ? V3(0, 6.30 + shift, 0) : V3(0, 3.58 + shift * 0.5, 0));
    state.camDist = fitDistance(w / h, close, shift);       // 快照用標準取景（不含使用者縮放）
    state.rotGroup.rotation.y = state.rotY;           // 保留目前旋轉角度
    state.swayGroup.rotation.z = 0;                   // 靜止姿勢，縮圖乾淨
    state.swayGroup.position.y = 0; state.swayGroup.scale.y = 1;
    if (o.transparent) state.floor.visible = false;
    r.setPixelRatio(1);
    r.setSize(w, h, false);
    state.camera.aspect = w / h;
    state.camera.updateProjectionMatrix();
    applyCamera();
    r.render(state.scene, state.camera);
    return state.canvas.toDataURL('image/png');
  } catch (e) {
    if (window.console) console.warn('[Doll3D] snapshot failed', e);
    return null;
  } finally {
    state.floor.visible = true;
    state.swayGroup.rotation.z = prevSway.rz;
    state.swayGroup.position.y = prevSway.y;
    state.swayGroup.scale.y = prevSway.sy;
    state.camTarget.copy(prevTarget);
    state.camDist = prevDist;
    r.setPixelRatio(prevPR);
    if (state.host && state.host.clientWidth > 0) {
      r.setSize(state.host.clientWidth, state.host.clientHeight, false);
      state.lastW = state.host.clientWidth; state.lastH = state.host.clientHeight;
    } else {
      r.setSize(prevSize.x, prevSize.y, false);
    }
    state.camera.aspect = prevAspect;
    state.camera.updateProjectionMatrix();
    applyCamera();
    requestRender();
  }
}
function debugInfo() {
  let meshes = 0, triangles = 0;
  if (state.dollGroup) {
    state.dollGroup.traverse(obj => {
      if (obj.isMesh) {
        meshes++;
        const geo = obj.geometry;
        triangles += geo.index ? geo.index.count / 3
          : (geo.attributes.position ? geo.attributes.position.count / 3 : 0);
      }
    });
  }
  return { meshes, triangles: Math.round(triangles), rotY: state.rotY,
    mode: state.mode, close: state.close, inited: state.inited,
    modelStatus: 'none', modelLoaded: false };
}

function setView(v) {   // 程式化設定視角（預覽/測試用）
  if (!v) return;
  if (v.rotY !== undefined) state.rotY = v.rotY;
  if (v.pitch !== undefined) state.pitch = clamp(v.pitch, -0.14, 0.50);
  if (v.zoom !== undefined) state.zoom = clamp(v.zoom, 0.45, 1.9);
  state.velY = 0;
  if (state.inited) refit(false);
}
const Doll3D = {
  available: webglAvailable,
  init, update, setMode, setClose, setAutoRotate, resetView, resize, snapshot, debugInfo, setView,
  retryModel() {},   // V3.4 起不再載入 GLB，保留空函式相容舊呼叫
  get modelLoaded() { return false; },
  get modelStatus() { return 'none'; },
  get modelError() { return null; },
};
export { Doll3D };

/* 自動 init：模組載入後掛上 window.Doll3D，init 完成通知 parent 切換 body.gl3d */
if (hasWindow && hasDocument) {
  window.Doll3D = Doll3D;
  const boot = () => {
    const ok = init();
    if (ok && !window.WardrobeApp) {
      // 模組比 parent 主程式先載入時，等 WardrobeApp 出現再依真實狀態重建一次
      let tries = 0;
      const wait = setInterval(() => {
        if (window.WardrobeApp || ++tries > 30) { clearInterval(wait); if (window.WardrobeApp) update(); }
      }, 100);
    }
    if (typeof window.onDoll3DReady === 'function') {
      try { window.onDoll3DReady(ok); } catch (e) { /* parent 回呼錯誤不影響 3D */ }
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
}
