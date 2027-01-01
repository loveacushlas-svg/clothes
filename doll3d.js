/* ============================================================================
   doll3d.js — 電子衣帽間 3D 人偶（Three.js r160；V3.2 新 GLB 模板 model.glb＋App 端客製化（面罩/髮型覆蓋/頂點變形/貼圖換色），
   載入前/失敗時使用程序化人偶；衣物殼依模型地標包覆烘焙服裝）
   ----------------------------------------------------------------------------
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
   座標：Y 向上、腳底 y=0、正面 +Z、頭頂約 7.18（遊戲感比例，頭略大、頸短）。
   ========================================================================== */
import * as THREE from './three.module.js';
import { GLTFLoader } from './addons/loaders/GLTFLoader.js';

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
  jeans: '#5b7fb8', skirt: '#fdfafc', coat: '#c49a72', heels: '#e86a92', bag: '#fdf6ee', headband: '#e8cf9a' };
const SEED_KIND_BY_NAME = { '粉色碎花洋裝': 'dress', '米白襯衫上衣': 'blouse', '經典藍牛仔褲': 'jeans',
  '櫻花粉針織上衣': 'knit', '白色百褶裙': 'skirt', '薰衣草連衣裙': 'dress2', '駝色長版外套': 'coat',
  '粉色蝴蝶結高跟鞋': 'heels', '奶油蝴蝶結包包': 'bag', '珍珠蝴蝶結髮箍': 'headband' };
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

const DEFAULT_DOLL = { name: '小雪', hair: -1, hairColor: '#63362a', expr: 0, eye: 0, iris: '#7a5c3e',
  brow: 0, nose: 0, lip: '#d98a9e', blush: 1, skin: '#e9bd97', skinGloss: 50, elf: false,
  earSize: 50, earPos: 50, earRot: 50, height: 100, slim: 100, shoulder: 100, waist: 100, hip: 100, leg: 100 };
function normDoll(doll) { return Object.assign({}, DEFAULT_DOLL, doll || {}); }

/* ============================================================================
   bodyMetrics — 身體地標。身體與所有衣物都吃這組數字，滑桿即時塑形。
   基準（leg=100）：踝 .30 / 膝 1.90 / 臀 3.58 / 腰 4.48 / 胸 5.08 /
   肩 5.62 / 頸根 5.76 / 下巴約 6.02 / 眼 6.50 / 頭頂 7.18。
   leg 滑桿把臀以上整體上下移（腿變長、軀幹位置跟著移）；
   height 只縮放整個 group 的 Y（腳底留在地面）。
   ========================================================================== */
export function bodyMetrics(rawDoll) {
  const d = normDoll(rawDoll);
  const legShift = (clamp(d.leg, 60, 150) - 100) * 0.012;      // leg 75→-0.30, 135→+0.42
  const slimF = Math.pow(clamp(d.slim, 60, 160) / 100, 0.8);   // 整體豐盈度
  const hipY = 3.58 + legShift;
  const waistY = 4.48 + legShift, bustY = 5.08 + legShift;
  const shoulderY = 5.62 + legShift, neckBaseY = 5.76 + legShift;
  const headCY = 6.49 + legShift;                              // 頭心（頸可見長度約縮短 30%）
  const ankleY = 0.30;
  const kneeY = ankleY + (hipY - ankleY) * 0.52;
  const waistR = 0.40 * slimF * Math.pow(clamp(d.waist, 60, 160) / 100, 0.9);
  const hipR = 0.58 * slimF * Math.pow(clamp(d.hip, 60, 160) / 100, 0.9);
  const bustR = 0.55 * slimF;
  const shoulderX = 0.775 * Math.pow(clamp(d.shoulder, 60, 160) / 100, 0.9) * Math.sqrt(slimF);
  const legX = hipR * 0.52;                                    // 髖關節半距
  const h = clamp(d.height, 60, 150);
  const heightScale = h <= 100 ? 0.92 + 0.08 * (h - 75) / 25 : 1 + 0.08 * (h - 100) / 35;
  const m = {
    doll: d, slimF, legShift, heightScale,
    ankleY, kneeY, hipY, waistY, bustY, shoulderY, neckBaseY, headCY,
    chinY: headCY - 0.56, eyeY: headCY - 0.08, browY: headCY + 0.14,
    headR: { x: 0.50, y: 0.60, z: 0.49 },                      // 頭寬 1.00（加寬）、肩寬約 1.55
    waistR, hipR, bustR, shoulderX, legX, torsoZ: 0.72,        // 軀幹 lathe 的 z 壓扁比
    // 右側（+X）手臂/腿的關節點，左側鏡射 x
    arm: { shoulder: V3(shoulderX - 0.03, shoulderY - 0.03, 0),
           elbow: V3(shoulderX + 0.11, waistY + 0.20, 0.05),
           wrist: V3(shoulderX + 0.03, hipY + 0.20, 0.17) },
    leg: { hip: V3(legX, hipY - 0.05, 0), knee: V3(legX * 0.92, kneeY, 0.03),
           ankle: V3(legX * 0.85, ankleY, 0) },
    armR: { upper: 0.150 * Math.sqrt(slimF), fore: 0.112 * Math.sqrt(slimF) },
    legR: { thigh: 0.286 * Math.sqrt(slimF), calf: 0.192 * Math.sqrt(slimF) },
  };
  // 軀幹剖面關鍵點 [y, 半徑]（由下而上），衣物殼用同一剖面加偏移
  m.torsoKeys = [
    [hipY - 0.34, hipR * 0.84], [hipY - 0.02, hipR], [hipY + 0.38, hipR * 0.95],
    [waistY, waistR], [waistY + 0.34, waistR * 1.14], [bustY, bustR],
    [bustY + 0.28, bustR * 0.94], [shoulderY - 0.14, shoulderX * 0.76],
    [shoulderY + 0.02, shoulderX * 0.60], [neckBaseY, 0.315], [neckBaseY + 0.12, 0.20],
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

/* ============================================================================
   modelMetrics — 使用者 GLB 模型（單一靜態網格、無骨架/表情、姿勢與服裝已烘焙：
   紅棕長直髮＋眼鏡、白高領短袖內搭深藍吊帶上衣與短褲、裸腿白襪黑鞋；右手食指上舉、左手下垂）。
   模型縮放到身高 7.18、腳底 y=0 後的地標/半徑；衣物殼半徑必須大於烘焙衛衣/寬褲
   才不會穿模。身高/身形改由整個 group 縮放（見 buildModelGroup），故此處 slim=100，
   肩寬/腰圍/臀圍/腿長對靜態模型不支援，一律以 100 計算。
   ========================================================================== */
export function modelMetrics(rawDoll) {
  const d = normDoll(rawDoll);
  const m = bodyMetrics(Object.assign({}, d, { slim: 100, shoulder: 100, waist: 100, hip: 100, leg: 100 }));
  m.isModel = true;
  const slimF = Math.pow(clamp(d.slim, 78, 130) / 100, 0.8);
  const legF = clamp(d.leg, 88, 112) / 100;
  const legShift = (legF - 1) * 3.73;
  m.slimF = slimF; m.legShift = legShift;
  m.ankleY = 0.55 * legF; m.kneeY = 1.92 * legF;
  m.hipY = 3.80 + legShift; m.waistY = 4.16 + legShift; m.bustY = 5.10 + legShift;
  m.shoulderY = 5.62 + legShift; m.neckBaseY = 5.88 + legShift; m.headCY = 6.70 + legShift;
  m.chinY = 6.12 + legShift; m.eyeY = 6.66 + legShift; m.browY = 6.84 + legShift;
  m.headR = { x: 0.44, y: 0.52, z: 0.46 };
  m.waistR = 0.78 * slimF * Math.pow(clamp(d.waist, 75, 135) / 100, 0.9);
  m.hipR = 0.90 * slimF * Math.pow(clamp(d.hip, 80, 135) / 100, 0.9);
  m.bustR = 0.84 * slimF;
  m.shoulderX = 0.78 * Math.pow(clamp(d.shoulder, 80, 125) / 100, 0.9) * Math.sqrt(slimF);
  m.legX = 0.34;
  m.torsoZ = 0.80;
  const shF = clamp(d.shoulder, 80, 125) / 100, hipF = clamp(d.hip, 80, 135) / 100;
  m.armPaths = {
    '1':  { shoulder: V3(0.72 * shF, 5.56 + legShift, 0.02), elbow: V3(0.94 * Math.sqrt(shF), 4.52 + legShift * 0.9, 0.06), wrist: V3(0.90, 3.40 + legShift * 0.85, 0.40) },
    '-1': { shoulder: V3(-0.72 * shF, 5.56 + legShift, 0.08), elbow: V3(-0.98 * Math.sqrt(shF), 4.78 + legShift * 0.9, 0.24), wrist: V3(-0.75, 5.88 + legShift, 0.46) },
  };
  m.arm = m.armPaths['1'];
  m.leg = { hip: V3(0.34 * Math.sqrt(hipF), m.hipY, -0.14), knee: V3(0.33, m.kneeY, -0.13), ankle: V3(0.29, m.ankleY, -0.15) };
  m.armR = { upper: 0.21, fore: 0.17 };
  m.legR = { thigh: 0.31 * Math.sqrt(slimF), calf: 0.25 * Math.sqrt(slimF) };
  const L = legShift, wR = m.waistR, hR = m.hipR, bR = m.bustR;
  m.torsoKeys = [
    [2.78 + L, hR * 0.86], [3.25 + L, hR * 0.97], [3.60 + L, hR], [3.92 + L, hR * 0.94], [4.16 + L, wR],
    [4.52 + L, wR * 1.03], [5.10 + L, bR], [5.42 + L, bR * 0.97],
    [5.62 + L, m.shoulderX * 0.94], [5.80 + L, 0.50], [5.95 + L, 0.31], [6.07 + L, 0.25],
  ];
  m.radiusAt = makeRadiusAt(m.torsoKeys);
  return m;
}
const zOf = m => (m && m.isModel ? 0.80 : 0.74);   // 模型衣物橢圓截面，避免方盒感   // 軀幹殼 z 壓扁比（模型/程序化）

/* ---------------- 幾何小工具 ---------------- */
function stdMat(color, rough, opts) {
  return new THREE.MeshStandardMaterial(Object.assign(
    { color: new THREE.Color(color), roughness: rough == null ? 0.75 : rough, metalness: 0 }, opts || {}));
}
function mesh(geo, mat, x, y, z) {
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
  const segs = o.segs || 44, radial = o.radial || 22;
  const frames = curve.computeFrenetFrames(segs, false);
  const positions = [], uvs = [], indices = [];
  const ring = (t, center, rScale) => {
    const i = Math.round(t * segs);
    const N = frames.normals[Math.min(segs, i)], B = frames.binormals[Math.min(segs, i)];
    const r = Math.max(0.004, radiusAt(t) * rScale);
    for (let j = 0; j <= radial; j++) {
      const a = j / radial * Math.PI * 2, sin = Math.sin(a), cos = Math.cos(a);
      positions.push(
        center.x + r * (cos * N.x + sin * B.x),
        center.y + r * (cos * N.y + sin * B.y),
        center.z + r * (cos * N.z + sin * B.z) * (o.zFlat || 1));
      uvs.push(j / radial, t);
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
  const o = opts || {};
  const steps = o.steps || 20, pts = [];
  for (let i = 0; i <= steps; i++) {
    const y = lerp(y0, y1, i / steps);
    let r = m.radiusAt(y) + off;
    if (o.flare) r += o.flare * Math.pow(1 - i / steps, 2);        // 下襬外擴
    pts.push(new THREE.Vector2(Math.max(0.05, r), y));
  }
  const geo = new THREE.LatheGeometry(pts, o.seg || 48, o.phiStart || 0, o.phiLength || Math.PI * 2);
  const boost = o.bustBoost == null ? 0.055 : o.bustBoost;
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 1e-4) continue;
    const front = Math.max(0, z / r);                              // 1=正前方
    if (boost && front > 0) {
      const g = Math.exp(-Math.pow((y - (m.bustY - 0.03)) / 0.30, 2));
      pos.setZ(i, z + boost * g * front * front);
    }
    if (o.dip) {                                                   // 領口：上緣正面下挖
      const t = clamp((y - (y1 - 0.38)) / 0.38, 0, 1);
      const k = t * t * Math.pow(front, 3);
      const ny = y - o.dip * k;
      pos.setY(i, ny);
      if (k > 0) {   // 半徑跟上新高度的軀幹，邊緣不埋進胸口
        const targetR = m.radiusAt(ny) + off;
        const f = lerp(1, targetR / r, k);
        pos.setX(i, x * f);
        pos.setZ(i, pos.getZ(i) * f);
      }
    }
  }
  geo.computeVertexNormals();
  const ms = mesh(geo, mat);
  ms.scale.z = o.zScale || zOf(m);
  return ms;
}
/* 沿領口弧線的滾邊管（跟隨 dip 下挖，不是水平圓環） */
function necklineTrim(m, mat, yTop, off, dip, tubeR) {
  const pts = [];
  for (let i = 0; i < 40; i++) {
    const phi = i / 40 * Math.PI * 2, c = Math.cos(phi);
    const y = yTop - dip * Math.pow(Math.max(0, c), 3);
    const r = m.radiusAt(y) + off - 0.006;   // 半徑依該點高度，貼著下挖後的殼邊
    pts.push(V3(r * Math.sin(phi), y + 0.004, r * c * zOf(m)));
  }
  return mesh(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(pts, true), 72, tubeR || 0.028, 10, true), mat);
}
/* 裙襬 lathe：剖面點 + 正弦褶皺位移（褶深往下襬漸增） */
function skirtShell(mat, yTop, yHem, rTop, rHem, folds, amp, zScale) {
  const steps = 12, pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;                                            // 0=腰 1=下襬
    // 較早外擴：腰下立刻越過臀寬，內搭/臀部不會從裙身側面穿出
    pts.push(new THREE.Vector2(lerp(rTop, rHem, Math.pow(t, 1.12)), lerp(yTop, yHem, t)));   // 自腰漸擴
  }
  pts.reverse();                                                    // lathe 由下而上
  const geo = new THREE.LatheGeometry(pts, 72);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const phi = Math.atan2(x, z);
    const t = clamp((yTop - y) / Math.max(0.01, yTop - yHem), 0, 1);
    const s = 1 + amp * t * Math.sin(folds * phi);
    pos.setX(i, x * s); pos.setZ(i, z * s);
  }
  geo.computeVertexNormals();
  const ms = mesh(geo, mat);
  ms.scale.z = zScale || 0.80;
  return ms;
}
/* 裙襬滾邊：沿褶皺起伏的閉合管（水平 torus 會被褶峰切成一段段的標籤） */
function skirtHemBand(mat, yHem, rHem, folds, amp, zScale) {
  const pts = [];
  for (let i = 0; i < 72; i++) {
    const phi = i / 72 * Math.PI * 2;
    const r = rHem * (1 + amp * Math.sin(folds * phi)) + 0.012;
    pts.push(V3(r * Math.sin(phi), yHem + 0.035, r * Math.cos(phi) * (zScale || 0.80)));
  }
  return mesh(new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(pts, true), 144, 0.030, 10, true), mat);
}
/* 環繞軀幹的帶子（腰帶/腰頭/領口）：torus 壓扁 z 對齊軀幹 */
function bodyBand(mat, y, radius, tube, zScale, arc) {
  const ms = mesh(new THREE.TorusGeometry(radius, tube, 12, 48, arc || Math.PI * 2), mat, 0, y, 0);
  ms.rotation.x = Math.PI / 2;
  ms.scale.set(1, zScale || 0.74, 1);   // rotation 後 local y 對應世界 z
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
  { w: 68, h: 46, tilt: -0.06, lash: 9, wing: 9, iris: 0.72 },
  { w: 64, h: 54, tilt: 0, lash: 9, wing: 4, iris: 0.76 },
  { w: 68, h: 42, tilt: 0.14, lash: 8, wing: 0, iris: 0.68 },
  { w: 71, h: 38, tilt: -0.16, lash: 10, wing: 15, iris: 0.64 },
  { w: 68, h: 35, tilt: -0.04, lash: 9, wing: 6, iris: 0.70 },
  { w: 70, h: 45, tilt: -0.20, lash: 10, wing: 19, iris: 0.70 },
  { w: 74, h: 59, tilt: -0.03, lash: 10, wing: 10, iris: 0.80 },
  { w: 74, h: 32, tilt: -0.08, lash: 8, wing: 12, iris: 0.61 },
];
/* 表情 0..15：溫柔微笑/開心大笑/甜笑/眨眼/害羞/驚訝/嘟嘴/冷酷/想睡/生氣/難過/飛吻/吐舌/心動/壞笑/平靜 */
function drawFace(ctx, d) {
  const S = 1024, { cx } = FACE;
  ctx.fillStyle = d.skin; ctx.fillRect(0, 0, S, S);
  // 臉側與下巴的柔和陰影（讓球面有立體感，背面略深）
  let g = ctx.createLinearGradient(0, 0, S, 0);
  g.addColorStop(0, 'rgba(120,70,50,.20)'); g.addColorStop(0.16, 'rgba(120,70,50,.05)');
  g.addColorStop(0.25, 'rgba(255,255,255,.06)'); g.addColorStop(0.36, 'rgba(120,70,50,.05)');
  g.addColorStop(0.55, 'rgba(120,70,50,.16)'); g.addColorStop(0.75, 'rgba(120,70,50,.22)');
  g.addColorStop(1, 'rgba(120,70,50,.20)');
  ctx.fillStyle = g; ctx.fillRect(0, 0, S, S);
  g = ctx.createLinearGradient(0, 300, 0, 1024);
  g.addColorStop(0, 'rgba(255,255,255,0)'); g.addColorStop(0.75, 'rgba(150,90,60,.05)');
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
  const blushA = [0, 0.46, 0.56, 0.64, 0.52, 0][clamp(d.blush, 0, 5)] * (expr === 4 ? 1.4 : 1);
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
  if (nose !== 4) {
    noseShade(cx + 13, FACE.noseY - 26, 13, nose === 1 ? 46 : 34, nose === 1 ? 0.20 : 0.14);
    noseShade(cx - 13, FACE.noseY - 26, 13, nose === 1 ? 46 : 34, nose === 1 ? 0.13 : 0.09);
  }
  noseShade(cx, FACE.noseY + 9, 19, 8, 0.16);            // 鼻下影
  ctx.fillStyle = 'rgba(146,92,76,.42)';
  const nostrilDX = [8, 9, 11, 7, 8][nose];
  for (const s of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(cx + s * nostrilDX, FACE.noseY + 5, nose === 2 ? 4.0 : 3.0, 2.3, s * 0.4, 0, 7);
    ctx.fill();
    noseShade(cx + s * (nostrilDX + 7), FACE.noseY + 1, 8, 6, 0.12);   // 鼻翼
  }
  glow(cx, FACE.noseY - 10, 11, 9, glossA * 0.85);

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
    case 0: lips(43, 2, 1); break;                                   // 溫柔微笑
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
  } else if (kind === 'jeans') {                         // 丹寧織紋 + 車線
    for (let i = -S; i < S; i += 7) {
      ctx.strokeStyle = i % 14 ? 'rgba(255,255,255,.10)' : 'rgba(20,40,80,.20)';
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i + S * 0.5, S); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(240,208,160,.85)'; ctx.lineWidth = 4; ctx.setLineDash([14, 9]);
    for (const x of [70, S - 70]) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, S); ctx.stroke(); }
    ctx.setLineDash([]);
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
function fabricTexture(item, helpers) {
  if (!hasDocument || !item) return null;
  const hue = item.hue || 0, tint = item.tint || 0;
  const key = [item.id || item.name, hue, tint, item.tintColor || '',
    item.img ? item.img.length : 0].join('|');
  if (fabricCache.has(key)) return fabricCache.get(key);
  const S = 512, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  const kind = helpers.itemKind(item), base = helpers.garmentBase(item);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  const paint = img => {
    ctx.save();
    try { if (hue && 'filter' in ctx) ctx.filter = `hue-rotate(${hue}deg)`; } catch (e) { /* 舊瀏覽器略過 */ }
    if (img) {   // 照片 cover 裁切當布料
      const sc = Math.max(S / img.width, S / img.height);
      const w = img.width * sc, h = img.height * sc;
      ctx.drawImage(img, (S - w) / 2, (S - h) / 2, w, h);
    } else if (kind) {
      drawSeedFabric(ctx, kind, base, S);
    } else {
      ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);
      drawSeedFabric(ctx, null, base, S);
    }
    ctx.restore();
    if (tint > 0 && item.tintColor) {
      ctx.fillStyle = rgba(item.tintColor, clamp(tint, 0, 100) / 100 * 0.55);
      ctx.fillRect(0, 0, S, S);
    }
    tex.needsUpdate = true;
    const clones = fabricClones.get(key);
    if (clones) clones.forEach(c => { c.needsUpdate = true; });
  };
  if (item.img && !kind) {
    ctx.fillStyle = base; ctx.fillRect(0, 0, S, S);    // 照片載入前先用底色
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
/* 衣物材質：有貼圖用 clone（repeat 各自設定、隨重建釋放），Node/無圖用純色 */
function fabricMat(item, helpers, opts) {
  const o = opts || {};
  const base = helpers.garmentBase(item);
  const tex = fabricTexture(item, helpers);
  const params = { roughness: o.roughness == null ? 0.8 : o.roughness, metalness: 0,
    side: o.doubleSide ? THREE.DoubleSide : THREE.FrontSide };
  if (tex) {
    const clone = tex.clone();
    const key = [item.id || item.name, item.hue || 0, item.tint || 0, item.tintColor || '',
      item.img ? item.img.length : 0].join('|');
    if (!fabricClones.has(key)) fabricClones.set(key, new Set());
    fabricClones.get(key).add(clone);
    clone.repeat.set(o.repeatX || 2, o.repeatY || 2);
    clone.needsUpdate = true;
    params.map = clone;
    params.color = new THREE.Color('#ffffff');
  } else {
    params.color = new THREE.Color(base);
  }
  const mat = new THREE.MeshStandardMaterial(params);
  mat.userData.ownMap = !!tex;      // dispose 時連 clone 一起釋放（本體在快取）
  return mat;
}
function solidMat(color, rough, doubleSide) {
  return stdMat(color, rough == null ? 0.8 : rough,
    doubleSide ? { side: THREE.DoubleSide } : null);
}

/* ============================================================================
   身體：平滑著色網格。頭（下巴收窄）、頸、軀幹 lathe、肩/臂/手、腿/腳、耳朵。
   永遠穿一層素色內搭（小可愛+內褲殼），脫衣也不是裸體，衣物自然蓋在上面。
   ========================================================================== */
function buildBody(m) {
  const d = m.doll, g = new THREE.Group();
  const gloss = clamp(d.skinGloss, 0, 100) / 100;
  const skin = stdMat(d.skin, 0.72 - gloss * 0.42);        // 光澤越高越亮
  skin.userData.shared = true;
  const skinShadow = stdMat(shade(d.skin, -14), 0.8);

  /* ---- 頭：球體 + 下巴/下顎收窄 ---- */
  const headGeo = new THREE.SphereGeometry(1, 48, 36);
  {
    const pos = headGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const t = clamp((-y - 0.10) / 0.80, 0, 1);           // 臉頰以下漸收，平滑下顎曲線
      x *= 1 - 0.17 * Math.pow(t, 1.7);
      x *= 1 + 0.028 * Math.exp(-Math.pow((y + 0.28) / 0.26, 2));   // 顴骨微隆
      z *= 1 - 0.10 * t * t;
      if (z > 0) z -= 0.045 * t * t;                       // 下巴微後收
      if (y < -0.86) y = -0.86 + (y + 0.86) * 0.72;        // 下巴底收圓，不尖角
      pos.setXYZ(i, x, y, z);
    }
    headGeo.computeVertexNormals();
  }
  const faceTex = faceTexture(d);
  const headMat = faceTex
    ? new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.62 - gloss * 0.34, metalness: 0 })
    : skin;
  if (faceTex) headMat.userData.cachedMap = true;          // 臉貼圖在快取，勿隨重建釋放
  const head = mesh(headGeo, headMat, 0, m.headCY, 0);
  head.scale.set(m.headR.x, m.headR.y, m.headR.z);
  g.add(head);
  // 鼻子只用貼圖柔影塑形，不加凸起幾何（避免插銷感）

  /* ---- 耳朵：精靈耳（壓扁長錐）/ 人耳（壓扁橢球），大小/位置/旋轉可調 ---- */
  const earScale = 0.62 + clamp(d.earSize, 0, 100) / 100 * 0.85;
  const earY = m.headCY + 0.02 + (clamp(d.earPos, 0, 100) - 50) * 0.0045;
  const earTilt = (clamp(d.earRot, 0, 100) - 50) * 0.007;
  for (const s of [-1, 1]) {
    if (d.elf) {
      // 修長精靈耳：由髮側斜上伸出，根部寬、耳尖細，微後彎
      const len = 0.66 * earScale;
      const tiltA = 0.62 + earTilt;                        // 與水平夾角（斜上）
      const base = V3(s * m.headR.x * 0.80, earY - 0.06, -0.04);
      const dir = V3(s * Math.cos(tiltA), Math.sin(tiltA), -0.10).normalize();
      const mid = base.clone().addScaledVector(dir, len * 0.52); mid.z -= 0.03;
      const tip = base.clone().addScaledVector(dir, len); tip.z -= 0.09;
      const ear = taperedTube(skin, [base, mid, tip],
        t => profileAt([[0, 0.105 * earScale], [0.35, 0.088 * earScale],
          [0.72, 0.052 * earScale], [1, 0.010]], t),
        { segs: 26, radial: 16, zFlat: 0.48, capStart: false });
      g.add(ear);
      const iBase = base.clone(); iBase.z += 0.045; iBase.y += 0.015;
      const iMid = mid.clone(); iMid.z += 0.038;
      const iTip = base.clone().addScaledVector(dir, len * 0.78); iTip.z -= 0.01;
      g.add(taperedTube(skinShadow, [iBase, iMid, iTip],
        t => profileAt([[0, 0.052 * earScale], [0.6, 0.034 * earScale], [1, 0.006]], t),
        { segs: 20, radial: 12, zFlat: 0.4, capStart: false }));
    } else {
      const ear = ellipsoid(skin, 0.055 * earScale, 0.115 * earScale, 0.085 * earScale,
        s * m.headR.x * 0.96, earY, -0.01);
      ear.rotation.z = -s * (0.10 + earTilt);
      g.add(ear);
    }
  }

  /* ---- 頸（短而粗）+ 斜方肌肩線（頭-頸-肩自然連接） ---- */
  const neck = mesh(new THREE.CylinderGeometry(0.152, 0.196, 0.46, 24), skin,
    0, m.neckBaseY + 0.10, 0.01);
  g.add(neck);
  g.add(ellipsoid(skin, 0.20, 0.13, 0.19, 0, m.neckBaseY + 0.20, 0.0));   // 頸根圓潤
  const trap = ellipsoid(skin, m.shoulderX * 0.66, 0.13, 0.27, 0, m.shoulderY + 0.005, -0.05);
  g.add(trap);
  for (const s of [-1, 1]) {   // 斜方肌斜坡：頸側 → 肩頂（埋入軀幹，只露平滑斜面）
    const slope = ellipsoid(skin, m.shoulderX * 0.44, 0.09, 0.21,
      s * m.shoulderX * 0.50, m.shoulderY + 0.03, -0.07);
    slope.rotation.z = -s * 0.32;
    g.add(slope);
  }

  /* ---- 軀幹 lathe（胸-腰-臀）+ 胸型 ---- */
  const torsoPts = [];
  for (let i = 0; i <= 28; i++) {
    const y = lerp(m.hipY - 0.36, m.neckBaseY + 0.10, i / 28);
    torsoPts.push(new THREE.Vector2(Math.max(0.06, m.radiusAt(y)), y));
  }
  const torso = mesh(new THREE.LatheGeometry(torsoPts, 48), skin);
  torso.scale.z = m.torsoZ;
  g.add(torso);
  // 胸型：含蓄且完全在衣物殼內（殼有 bustBoost 正面外推，間隙 >=.03，不穿出）
  for (const s of [-1, 1]) {
    const bf = Math.pow(m.slimF, 0.9);
    const bust = ellipsoid(skin, 0.190 * Math.sqrt(m.slimF), 0.195, 0.142 * bf,
      s * 0.220 * Math.sqrt(m.slimF), m.bustY - 0.07, 0.192 * bf);
    g.add(bust);
  }
  // 臀部圓潤
  const hips = ellipsoid(skin, m.hipR * 0.98, 0.34, m.hipR * 0.72, 0, m.hipY - 0.08, -0.03);
  g.add(hips);

  /* ---- 手臂：一體變徑管（三角肌→上臂→肘→前臂肌腹→腕）+ 有手指的手 ---- */
  for (const s of [-1, 1]) {
    const sh = V3(s * m.arm.shoulder.x, m.arm.shoulder.y, 0);
    const el = V3(s * m.arm.elbow.x, m.arm.elbow.y, m.arm.elbow.z);
    const wr = V3(s * m.arm.wrist.x, m.arm.wrist.y, m.arm.wrist.z);
    const delt = ellipsoid(skin, 0.146 * Math.sqrt(m.slimF), 0.190, 0.146, sh.x - s * 0.015, sh.y + 0.01, 0);
    delt.rotation.z = s * 0.18;
    g.add(delt);
    const upperMid = sh.clone().lerp(el, 0.42); upperMid.x += s * 0.012;
    const foreMid = el.clone().lerp(wr, 0.30); foreMid.z += 0.012;
    const u = m.armR.upper, f = m.armR.fore;
    g.add(taperedTube(skin, [sh, upperMid, el, foreMid, wr],
      t => profileAt([[0, u * 1.02], [0.20, u], [0.44, u * 0.82], [0.52, u * 0.74],
        [0.63, f * 1.04], [0.82, f * 0.84], [1, f * 0.62]], t),
      { segs: 48, radial: 20, capStart: false }));
    // 手掌（壓扁、指根寬）+ 四指 + 拇指
    const handDir = wr.clone().sub(el).normalize();
    const side = V3(-handDir.y, handDir.x, 0).normalize();   // 手掌橫向（近似）
    if (side.x * s < 0) side.negate();
    const palmC = wr.clone().addScaledVector(handDir, 0.13);
    const palm = ellipsoid(skin, 0.080, 0.145, 0.038, palmC.x, palmC.y, palmC.z + 0.008);
    palm.quaternion.setFromUnitVectors(V3(0, 1, 0), handDir.clone().negate());
    g.add(palm);
    const fingerBase = wr.clone().addScaledVector(handDir, 0.245);
    const fingerLens = [0.150, 0.175, 0.165, 0.125];
    for (let i = 0; i < 4; i++) {
      const off = (i - 1.5) * 0.037;
      const a = fingerBase.clone().addScaledVector(side, off);
      const b = a.clone().addScaledVector(handDir, fingerLens[i])
        .addScaledVector(side, off * 0.16);
      b.z += 0.012;
      g.add(taperedTube(skin, [a, b],
        t => profileAt([[0, 0.0185], [0.7, 0.0165], [1, 0.009]], t),
        { segs: 10, radial: 10, capStart: false }));
    }
    const thumbA = wr.clone().addScaledVector(handDir, 0.10)
      .addScaledVector(side, -s * 0.055); thumbA.z += 0.035;
    const thumbB = thumbA.clone().addScaledVector(handDir, 0.13)
      .addScaledVector(side, -s * 0.035); thumbB.z += 0.030;
    g.add(taperedTube(skin, [thumbA, thumbB],
      t => profileAt([[0, 0.024], [1, 0.012]], t), { segs: 10, radial: 10, capStart: false }));
  }

  /* ---- 腿：一體變徑管（大腿→膝→小腿肚→踝）+ 有腳趾的腳 ---- */
  for (const s of [-1, 1]) {
    const hip = V3(s * m.leg.hip.x, m.leg.hip.y + 0.06, 0);
    const knee = V3(s * m.leg.knee.x, m.leg.knee.y, m.leg.knee.z);
    const ank = V3(s * m.leg.ankle.x, m.leg.ankle.y - 0.13, 0.01);
    const thighMid = hip.clone().lerp(knee, 0.45); thighMid.z += 0.012;
    const calf = knee.clone().lerp(ank, 0.30); calf.z -= 0.045;   // 小腿肚後隆
    const shin = knee.clone().lerp(ank, 0.68); shin.z -= 0.012;
    const th = m.legR.thigh, ca = m.legR.calf;
    g.add(taperedTube(skin, [hip, thighMid, knee, calf, shin, ank],
      t => profileAt([[0, th * 1.0], [0.22, th * 0.94], [0.46, th * 0.70], [0.52, th * 0.64],
        [0.62, ca * 1.02], [0.80, ca * 0.72], [1, 0.096]], t),
      { segs: 56, radial: 22, capStart: false }));
    // 腳：球體塑形（前掌寬、腳趾端收窄、足弓微凹、底面壓平）
    const footGeo = new THREE.SphereGeometry(1, 30, 22);
    {
      const pos = footGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        const front = clamp((z - 0.15) / 0.85, 0, 1);
        x *= 1 - 0.34 * front * front;                        // 腳趾端收窄
        if (y < -0.55) y = -0.55 + (y + 0.55) * 0.30;         // 腳底壓平
        if (y > 0) y *= 1 - 0.30 * front;                     // 腳背向趾端漸低
        pos.setXYZ(i, x, y, z);
      }
      footGeo.computeVertexNormals();
    }
    const foot = mesh(footGeo, skin, ank.x, 0.084, 0.165);
    foot.scale.set(0.104, 0.078, 0.345);
    g.add(foot);
    g.add(ellipsoid(skin, 0.096, 0.098, 0.105, ank.x, 0.100, -0.088));   // 腳跟
    for (let i = 0; i < 4; i++) {   // 腳趾（大拇指在內側較大）
      const inner = s > 0 ? i : 3 - i;
      const tr = 0.026 - inner * 0.004;
      g.add(ellipsoid(skin, tr, tr * 0.75, tr * 1.6,
        ank.x + (i - 1.5) * 0.046, 0.046, 0.475 - inner * 0.018));
    }
  }

  /* ---- 素色內搭（永遠在，衣物蓋在上面；偏移小，裙/褲下不會穿出） ---- */
  const under = solidMat('#f7dfe4', 0.85, true);
  const camiTop = m.bustY + 0.32;
  g.add(torsoShell(m, under, m.waistY - 0.40, camiTop, 0.014, { dip: 0.13 }));
  g.add(necklineTrim(m, under, camiTop, 0.014, 0.13, 0.024));
  for (const s of [-1, 1]) {   // 肩帶：前胸 → 肩頂 → 後背（不是穿過身體的橫桿）
    const shTop = V3(s * 0.32, m.shoulderY + 0.16, 0.0);
    g.add(capsuleBetween(under, V3(s * 0.30, camiTop - 0.10, 0.33), shTop, 0.024));
    g.add(capsuleBetween(under, shTop, V3(s * 0.30, camiTop - 0.02, -0.33), 0.024));
  }
  const brief = torsoShell(m, under, m.hipY - 0.38, m.hipY + 0.30, 0.014, { bustBoost: 0 });
  g.add(brief);
  g.add(bodyBand(under, m.hipY + 0.30, m.radiusAt(m.hipY + 0.30) + 0.016, 0.026));
  return g;
}

/* ============================================================================
   頭髮：髮帽（球面片段，前緣在眉上）+ 瀏海 + 後髮量體 + 側髮束，16 種造型。
   SphereGeometry phi：0=-X、PI/2=+Z 正面、PI=+X、3PI/2=背面。
   髮帽 thetaLength 1.55 後仰 tilt .37 → 前緣 theta≈1.18（y≈7.02，眉 6.94 之上）、
   側緣 y≈6.83（精靈耳露出）、後緣 y≈6.48（後髮量體接續）。
   ========================================================================== */
/* 髮絲貼圖：直向雙色條紋（u 沿圓周），貼在髮帽/後髮/側髮上打破平板感 */
let hairTexCache = { key: '', tex: null };
function hairTexture(color) {
  if (!hasDocument) return null;
  if (hairTexCache.key === color && hairTexCache.tex) return hairTexCache.tex;
  const S = 256, cv = document.createElement('canvas'); cv.width = cv.height = S;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = color; ctx.fillRect(0, 0, S, S);
  let seed = 29; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let x = 0; x < S; x += 3) {                     // 深淺髮絲
    const v = rnd();
    ctx.fillStyle = v < 0.42 ? rgba(shade(color, -42), 0.34 + rnd() * 0.30)
      : v < 0.78 ? rgba(shade(color, 26), 0.30 + rnd() * 0.34) : rgba(shade(color, -14), 0.25);
    ctx.fillRect(x, 0, 1 + rnd() * 2.4, S);
  }
  for (let i = 0; i < 46; i++) {                       // 較亮的成束高光
    ctx.fillStyle = rgba(shade(color, 44), 0.16 + rnd() * 0.20);
    ctx.fillRect(rnd() * S, 0, 3 + rnd() * 5, S);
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
    ? new THREE.MeshStandardMaterial({ map: tex, roughness: rough == null ? 0.52 : rough, metalness: 0 })
    : stdMat(color, rough == null ? 0.52 : rough);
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
  ms.scale.set(m.headR.x * rs + 0.008, m.headR.y * rs + 0.030, m.headR.z * rs + 0.012);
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
    const teeth = 0.028 * (1 - Math.abs(((u * 4.5) % 1 + 1) % 1 * 2 - 1));
    return -0.17 * Math.pow(Math.abs(u), 1.7) + teeth + (sweep || 0) * u;
  });
  const ms = mesh(geo, mat, 0, m.headCY + 0.05, -0.005);
  ms.scale.set(m.headR.x * 1.075 + 0.016, m.headR.y * 1.075 + 0.026, m.headR.z * 1.075 + 0.016);
  return ms;
}
/* 後髮：寬而薄的量體（正面看得到垂在手臂內側、側面不是厚平板），
   底端收成尖尾，深色底層 + 表面髮束管做分離。topY 頂端、len 長度。 */
function backHair(mat, m, topY, len, widthScale, zOff) {
  const g = new THREE.Group();
  const ws = (widthScale || 1) * 1.14;
  const z0 = zOff == null ? -0.35 : zOff;
  const prof = [[0.012, 0], [0.17, 0.06], [0.39, 0.18], [0.56, 0.38],
    [0.61, 0.60], [0.58, 0.80], [0.47, 0.94], [0.29, 1.0]];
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
      const ripple = 1 + 0.020 * Math.sin(phi * 16) * (1 - t * 0.5);   // 髮束起伏
      let ny = y;
      if (t < 0.38) {   // 底端中央拉長成尖尾
        const cxr = clamp(1 - Math.pow(x / Math.max(0.2, 0.62 * ws), 2), 0, 1);
        ny = y - 0.20 * (1 - t / 0.38) * cxr;
      }
      pos.setXYZ(i, x * ripple, ny, z * ripple);
    }
    geo.computeVertexNormals();
    const ms = mesh(geo, pmat, 0, 0, zz);
    ms.scale.z = 0.34;                                  // 薄：側面深度約 .42，不再是平板
    return ms;
  };
  if (hairMats) g.add(panel(hairMats.dark, 1.05, z0 - 0.045, 0.985));  // 深色底層露邊
  g.add(panel(mat, 1, z0, 1));
  if (hairMats) {                                       // 表面髮束（淺/深交替）
    for (const fx of [-0.72, -0.44, -0.16, 0.14, 0.42, 0.70]) {
      const pts = [];
      for (let i = 0; i <= 6; i++) {
        const t = 0.97 - i / 6 * 0.88;                  // 由上而下
        const r = profR(t), x = fx * r * 0.92;
        const zz = z0 - Math.sqrt(Math.max(0.004, r * r - x * x)) * 0.34 - 0.012;
        pts.push(V3(x, topY - len + t * len, zz));
      }
      const strand = mesh(new THREE.TubeGeometry(
        new THREE.CatmullRomCurve3(pts), 20, 0.016, 7),
        fx % 0.3 > 0 ? hairMats.light : hairMats.dark);
      g.add(strand);
    }
  }
  return g;
}
/* 側髮束：細、壓扁、微外傾、尾端收尖；深色後束 + 淺色髮絲線分離（不是白柱子） */
function sideLock(mat, m, s, topY, len, r, z, flat) {
  const g = new THREE.Group();
  const rr = Math.min(0.105, (r || 0.09) * 0.94);
  const z0 = z == null ? 0.10 : z;
  const strand = (smat, xOff, zz, rad, lScale) => {
    const a = V3(s * (m.headR.x + 0.01 + xOff), topY, zz);
    const b = V3(s * (m.headR.x + 0.075 + xOff), topY - len * lScale, zz + 0.035);
    const dir = b.clone().sub(a), L = dir.length();
    const grp = new THREE.Group();
    const body = mesh(new THREE.CylinderGeometry(rad, rad * 0.34, L * 0.86, 16), smat);
    body.position.copy(a).lerp(b, 0.43);
    body.quaternion.setFromUnitVectors(V3(0, 1, 0), dir.clone().normalize().negate());
    body.scale.z = flat ? 0.5 : 0.58;
    grp.add(body);
    const tip = mesh(new THREE.ConeGeometry(rad * 0.42, L * 0.20, 14), smat);
    tip.position.copy(a).lerp(b, 0.94);
    tip.quaternion.setFromUnitVectors(V3(0, 1, 0), dir.clone().normalize());
    tip.scale.z = flat ? 0.5 : 0.58;
    grp.add(tip);
    const capTop = ellipsoid(smat, rad, rad * 1.15, rad * 0.6, a.x, a.y, a.z);
    grp.add(capTop);
    return grp;
  };
  if (hairMats) g.add(strand(hairMats.dark, 0.035, z0 - 0.055, rr * 0.85, 0.94));
  g.add(strand(mat, 0, z0, rr, 1));
  if (hairMats) {   // 前緣淺色髮絲線
    const a = V3(s * (m.headR.x + 0.045), topY - 0.05, z0 + rr * 0.55);
    const b = V3(s * (m.headR.x + 0.095), topY - len * 0.9, z0 + rr * 0.55 + 0.03);
    g.add(capsuleBetween(hairMats.light, a, b, 0.014));
  }
  return g;
}
function buildHair(m) {
  const d = m.doll, g = new THREE.Group();
  const hair = hairMat(d.hairColor, 0.52);
  hair.userData.shared = true;
  const hairDark = hairMat(shade(d.hairColor, -34), 0.58);
  const hairLight = hairMat(shade(d.hairColor, 30), 0.48);
  hairMats = { main: hair, dark: hairDark, light: hairLight };
  const bowMat = solidMat('#f2a7c3', 0.7);
  const style = clamp(d.hair | 0, 0, 15);
  const topY = m.headCY + m.headR.y;                 // 頭頂
  const longLen = topY - (m.waistY - 0.25);          // 長髮到腰
  const addBangs = (kind) => {
    // 雙層瀏海：深色底層略長露邊 + 主層 + 垂下的分束髮尖（不再是平板切口）
    const conf = {
      straight: [Math.PI / 2, 1.95, 0.50, 0.90, 0],
      thick: [Math.PI / 2, 2.15, 0.46, 0.97, 0],
      side: [Math.PI / 2 + 0.40, 1.85, 0.50, 0.84, 0.16],
      wispy: [Math.PI / 2 - 0.28, 1.65, 0.54, 0.76, -0.08],
    }[kind];
    if (!conf) return;
    const [pc, pw, ts, tl, sw] = conf;
    const under = bangs(hairDark, m, pc, pw * 0.99, ts + 0.015, tl + 0.006, sw);  // 底層只露細邊，避免瀏海下緣出現深色邊線
    under.scale.multiplyScalar(0.988);
    g.add(under);
    g.add(bangs(hair, m, pc, pw, ts, tl, sw));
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
          g.add(ellipsoid(i % 2 ? hairDark : hair, 0.115, 0.19, 0.105, s * (m.headR.x + 0.055 + (i % 2) * 0.04), y, 0.08));
        }
        for (let i = 0; i < 3; i++) {   // 髮尾捲筒
          const curl = mesh(new THREE.TorusGeometry(0.13, 0.065, 10, 22), hairDark,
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
        g.add(ellipsoid(hairDark, 0.108, 0.06, 0.06, s * (m.headR.x + 0.03), m.headCY - 1.19, 0.17));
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
    case 5: // 及肩鮑伯
      g.add(hairCap(hair, m, 1.66, 0.34)); addBangs('straight');
      g.add(backHair(hair, m, topY + 0.05, topY - (m.shoulderY - 0.12), 1.10));
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.24, 1.08, 0.115));
      break;
    case 6: // 短鮑伯
      g.add(hairCap(hair, m, 1.70, 0.32)); addBangs('straight');
      g.add(backHair(hair, m, topY + 0.05, topY - (m.neckBaseY + 0.18), 1.08));
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.24, 0.78, 0.11));
      break;
    case 7: { // 高馬尾
      g.add(hairCap(hair, m, 1.52, 0.38)); addBangs('straight');
      const base = V3(0, topY + 0.02, -0.30);
      const pts = [base, V3(0, topY - 0.35, -0.62), V3(0, m.shoulderY + 0.15, -0.66),
        V3(0, m.waistY + 0.25, -0.58), V3(0, m.waistY - 0.35, -0.48)];
      for (let i = 0; i < pts.length - 1; i++)
        g.add(capsuleBetween(i % 2 ? hairDark : hair, pts[i], pts[i + 1], 0.138 - i * 0.020));
      addBow(0, topY + 0.06, -0.24, 1.15);
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.26, 0.62, 0.07));
      break;
    }
    case 8: { // 低馬尾
      g.add(hairCap(hair, m, 1.60, 0.35)); addBangs('wispy');
      const pts = [V3(0, m.headCY - 0.34, -0.46), V3(0, m.shoulderY - 0.1, -0.60),
        V3(0, m.waistY + 0.3, -0.56), V3(0, m.waistY - 0.4, -0.46)];
      for (let i = 0; i < pts.length - 1; i++)
        g.add(capsuleBetween(i % 2 ? hairDark : hair, pts[i], pts[i + 1], 0.130 - i * 0.018));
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
        for (let i = 0; i < pts.length - 1; i++)
          g.add(capsuleBetween(i % 2 ? hairDark : hair, pts[i], pts[i + 1], 0.128 - i * 0.018));
        addBow(s * 0.47, baseY + 0.08, 0.02, 1.0, s * 0.3);
      }
      break;
    }
    case 11: case 12: { // 丸子頭 / 蓬鬆丸子
      const fluffy = style === 12;
      g.add(hairCap(hair, m, 1.56, 0.36)); addBangs(fluffy ? 'wispy' : 'straight');
      g.add(backHair(hair, m, topY + 0.03, topY - (m.neckBaseY + 0.22), 0.96));
      const bunR = fluffy ? 0.40 : 0.295;
      const bun = ellipsoid(hair, bunR, bunR * 0.88, bunR, 0, topY + bunR * 0.52, -0.10);
      g.add(bun);
      const wrap = mesh(new THREE.TorusGeometry(bunR * 0.72, 0.055, 10, 28), hairDark,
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
        const seg = ellipsoid(i % 2 ? hairDark : hair, r, r * 1.18, r * 0.9, p.x, p.y, p.z);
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
    default: { // 15 俏麗短髮
      g.add(hairCap(hair, m, 1.72, 0.30, 1.03));
      g.add(bangs(hair, m, Math.PI / 2 + 0.55, 1.75, 0.48, 0.80, 0.14));
      g.add(backHair(hair, m, topY + 0.04, topY - (m.neckBaseY + 0.30), 1.02));
      for (const s of [-1, 1]) g.add(sideLock(hair, m, s, m.headCY + 0.30, 0.48, 0.085));
      break;
    }
  }
  return g;
}

/* ============================================================================
   衣物：全部用身體地標生成貼合網格（不是貼照片）。半徑偏移分層避免 z-fighting：
   內搭 .014 < 內衣褲 .034 < 下裝 .044 < 上裝/洋裝 .058 < 外搭 .095。
   ========================================================================== */
const LAYER = { under: 0.014, inner: 0.034, bottom: 0.044, top: 0.058, outer: 0.095 };
function sleeveLength(item, kind) {
  const name = (item && item.name) || '';
  if (/無袖|背心|吊帶/.test(name)) return 0;
  if (kind === 'knit' || /長袖|毛衣|針織|衛衣|襯衫/.test(name)) return 0.97;
  if (/短袖|T恤|短版/.test(name)) return 0.42;
  if (kind === 'blouse') return 0.72;
  return 0.68;   // 七分袖預設
}
/* 袖子：沿手臂折線的錐形管 + 肩蓋 + 袖口環；frac 為袖長比例 */
function buildSleeve(m, mat, s, frac, off, cuffMat) {
  const g = new THREE.Group();
  const path = m.armPaths && m.armPaths[String(s)];   // GLB 模型：左右彎曲手臂各自路徑
  const sh = path ? path.shoulder.clone() : V3(s * m.arm.shoulder.x, m.arm.shoulder.y, 0);
  const el = path ? path.elbow.clone() : V3(s * m.arm.elbow.x, m.arm.elbow.y, m.arm.elbow.z);
  const wr = path ? path.wrist.clone() : V3(s * m.arm.wrist.x, m.arm.wrist.y, m.arm.wrist.z);
  const so = off * 0.62;   // 袖子偏移比軀幹小，肩蓋不要變成大球
  const cap = m.isModel
    ? ellipsoid(mat, 0.275, 0.255, 0.265, sh.x + s * 0.02, sh.y - 0.01, sh.z)
    : ellipsoid(mat, 0.156 + so, 0.192 + so, 0.156 + so, sh.x - s * 0.012, sh.y + 0.015, 0);
  cap.rotation.z = s * 0.18;
  g.add(cap);
  if (m.isModel) frac = Math.min(frac, 0.47);   // 模型手臂彎曲：袖子只包上臂段，不做浮空前臂袖管
  if (frac <= 0) return g;
  const pts = [sh, el, wr];
  const end = pointAlong(pts, frac);
  // 模型模式袖管半徑全程大於烘焙寬鬆袖（上臂 .36/前臂 .32），肘部不收窄以免穿模
  const rAt = m.isModel
    ? t => profileAt([[0, 0.262], [0.30, 0.248], [0.55, 0.232], [0.80, 0.218], [1, 0.208]], t) + so * 0.5
    : t => profileAt([[0, m.armR.upper * 1.04], [0.20, m.armR.upper],
        [0.44, m.armR.upper * 0.84], [0.52, m.armR.upper * 0.77],
        [0.63, m.armR.fore * 1.08], [0.82, m.armR.fore * 0.88], [1, m.armR.fore * 0.66]], t) + so;
  // 沿手臂中心線取樣控制點，一體變徑管（袖子跟著手臂肌肉曲線，無肘部接縫）
  const ctrl = [];
  const nCtrl = Math.max(3, Math.round(frac * 8));
  for (let i = 0; i <= nCtrl; i++) ctrl.push(pointAlong(pts, frac * i / nCtrl));
  g.add(taperedTube(mat, ctrl, t => rAt(t * frac),
    { segs: 40, radial: 20, capStart: false, capEnd: false }));
  const dir = end.clone().sub(pointAlong(pts, Math.max(0, frac - 0.06))).normalize();
  const cuff = mesh(new THREE.TorusGeometry(rAt(frac) - 0.010, 0.024, 10, 26), cuffMat || mat,
    end.x, end.y, end.z);
  cuff.quaternion.setFromUnitVectors(V3(0, 0, 1), dir);
  g.add(cuff);
  return g;
}
function frontButtons(m, mat, yTop, yBot, n, off) {
  const g = new THREE.Group();
  for (let i = 0; i < n; i++) {
    const y = lerp(yTop, yBot, n === 1 ? 0 : i / (n - 1));
    const z = (m.radiusAt(y) + off) * zOf(m)
      + 0.040 * Math.exp(-Math.pow((y - (m.bustY - 0.03)) / 0.30, 2));   // 跟上殼的胸前外推
    g.add(ellipsoid(mat, 0.038, 0.038, 0.024, 0, y, z));
  }
  return g;
}

/* 公主線縫線：沿衣物剖面的縱向細管，給收腰剪裁的視覺線索（模型模式用） */
function garmentSeams(m, mat, y0, y1, off) {
  const g = new THREE.Group();
  for (const phi of [-0.62, 0.62, -2.25, 2.25]) {
    const pts = [];
    for (let i = 0; i <= 10; i++) {
      const y = lerp(y0, y1, i / 10);
      const r = m.radiusAt(y) + off + 0.006;
      pts.push(V3(r * Math.sin(phi), y, r * Math.cos(phi) * zOf(m)));
    }
    g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.012, 6), mat));
  }
  return g;
}
function buildTop(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -30), 0.8);
  const isKnit = kind === 'knit' || /針織|毛衣/.test(item.name || '');
  const hemY = /短版/.test(item.name || '') ? m.waistY + 0.08
    : isKnit ? m.waistY - 0.26 : m.waistY - 0.04;   // 襯衫紮進下裝，不露一圈白邊
  const topY = m.neckBaseY - 0.02;
  const dip = isKnit ? 0.10 : (m.isModel ? 0.38 : 0.30);   // 正面領口下挖成弧線，露出脖子/鎖骨
  g.add(torsoShell(m, mat, hemY, topY, LAYER.top, { flare: m.isModel ? 0.008 : 0.025, dip, bustBoost: m.isModel ? 0.055 : undefined }));
  if (m.isModel) g.add(garmentSeams(m, trim, hemY + 0.04, m.bustY + 0.18, LAYER.top));
  g.add(bodyBand(trim, hemY + 0.02, m.radiusAt(hemY) + LAYER.top + 0.012, 0.028, zOf(m)));
  g.add(necklineTrim(m, trim, topY, LAYER.top, dip, isKnit ? 0.040 : 0.021));
  const frac = sleeveLength(item, kind);
  for (const s of [-1, 1]) g.add(buildSleeve(m, mat, s, frac, LAYER.top, trim));
  if (kind === 'blouse' || /襯衫/.test(item.name || '')) {
    g.add(frontButtons(m, solidMat('#d9b48f', 0.45), m.bustY + 0.14, hemY + 0.16, 4, LAYER.top + 0.012));
  }
  return g;
}

function buildOuter(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -38), 0.85);
  const hemY = /短/.test(item.name || '') ? m.hipY - 0.15 : 2.45 + m.legShift * 0.4;
  const gap = 1.18;   // 正面開襟角度（phi=0 為 +Z）
  g.add(torsoShell(m, mat, hemY, m.neckBaseY - 0.01, LAYER.outer,
    { phiStart: gap / 2, phiLength: Math.PI * 2 - gap, flare: 0.10, seg: 56 }));
  for (const s of [-1, 1]) g.add(buildSleeve(m, mat, s, 0.97, LAYER.outer, trim));
  // 開襟邊（翻領感）：沿剖面的兩條管
  for (const s of [-1, 1]) {
    const pts = [];
    for (let i = 0; i <= 8; i++) {
      const y = lerp(m.shoulderY + 0.02, hemY + 0.05, i / 8);
      const r = m.radiusAt(y) + LAYER.outer + 0.015 + (y < m.waistY ? (m.waistY - y) * 0.03 : 0);
      const phi = s * gap / 2;
      pts.push(V3(r * Math.sin(phi), y, r * Math.cos(phi) * zOf(m)));
    }
    const edge = mesh(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3(pts), 24, 0.045, 10), trim);
    g.add(edge);
    // 翻領小片
    const lapel = ellipsoid(trim, 0.13, 0.30, 0.035,
      s * (m.isModel ? 0.46 : 0.30), m.bustY + 0.34, (m.radiusAt(m.bustY + 0.3) + LAYER.outer) * (zOf(m) - 0.04));
    lapel.rotation.set(-0.15, s * 0.55, s * 0.28);
    g.add(lapel);
  }
  // 領口環（後半）+ 腰帶 + 鈕扣
  const collar = bodyBand(trim, m.neckBaseY + 0.01, m.isModel ? 0.34 : 0.26, 0.045, 0.82);
  g.add(collar);
  g.add(bodyBand(trim, m.waistY - 0.05, m.waistR + LAYER.outer + 0.010, 0.048, zOf(m)));
  const buckle = mesh(new THREE.TorusGeometry(0.085, 0.022, 8, 4), solidMat('#e8cf9a', 0.35),
    0, m.waistY - 0.05, (m.waistR + LAYER.outer + 0.05) * zOf(m));
  buckle.rotation.z = Math.PI / 4;
  g.add(buckle);
  g.add(frontButtons(m, solidMat(shade(base, -70), 0.5), m.bustY - 0.1, hemY + 0.45, 2, LAYER.outer - 0.28));
  return g;
}

function buildDress(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -36), 0.8);
  const name = item.name || '';
  const long = /長裙|長版|禮服/.test(name);
  const hemY = long ? 1.12 : (kind === 'dress2' ? 2.26 : 2.52) + m.legShift * 0.5;
  // 種子洋裝預設無袖吊帶；名字明寫袖子才給小蓋袖
  const strappy = !/長袖|短袖|泡泡袖|袖/.test(name);
  const bodiceTop = strappy ? m.bustY + (m.isModel ? 0.30 : 0.38) : m.neckBaseY - 0.04;
  const dip = strappy ? (m.isModel ? 0.30 : 0.15) : 0.24;   // 模型：領口弧線下挖，不再直線橫切
  g.add(torsoShell(m, mat, m.waistY - 0.06, bodiceTop, LAYER.top, { dip, bustBoost: m.isModel ? 0.055 : undefined }));
  if (m.isModel) g.add(garmentSeams(m, trim, m.waistY, m.bustY + 0.10, LAYER.top));
  g.add(necklineTrim(m, trim, bodiceTop, LAYER.top, dip, 0.024));
  if (strappy) {
    for (const s of [-1, 1]) {   // 吊帶：前胸領口 → 肩頂 → 後背
      const sx = m.isModel ? 0.36 : 0.28, sz = m.isModel ? 0.54 : 0.345;
      const shTop = V3(s * (m.isModel ? 0.40 : 0.30), m.shoulderY + 0.12, 0.0);
      g.add(capsuleBetween(trim, V3(s * sx, bodiceTop - 0.11, sz), shTop, 0.040));
      g.add(capsuleBetween(trim, shTop, V3(s * sx, bodiceTop - 0.02, -sz), 0.040));
    }
  } else {
    for (const s of [-1, 1]) g.add(buildSleeve(m, mat, s, 0.24, LAYER.top, trim));
  }
  // 裙身：褶皺外擴 lathe + 跟隨褶皺的裙襬滾邊
  const hemR = m.isModel ? (long ? 1.10 : 1.06) : (long ? 1.0 : 0.96);   // 模型：自腰漸擴越過寬褲/臀
  const skirtZ = m.isModel ? 0.80 : 0.80;
  g.add(skirtShell(mat, m.waistY + 0.04, hemY, m.waistR + LAYER.top + 0.02, hemR, 12, m.isModel ? 0.07 : 0.05, skirtZ));
  g.add(skirtHemBand(trim, hemY, hemR, 12, m.isModel ? 0.07 : 0.05, skirtZ));
  // 腰帶 + 正面蝴蝶結
  g.add(bodyBand(trim, m.waistY + 0.02, m.waistR + LAYER.top + 0.014, 0.042, zOf(m)));
  const b = bow(solidMat(shade(base, 26), 0.75), 1.25);
  b.position.set(0, m.waistY + 0.03, (m.waistR + LAYER.top + 0.06) * zOf(m));
  g.add(b);
  return g;
}

function buildBottom(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -32), 0.85);
  const name = item.name || '';
  const isSkirt = kind === 'skirt' || /裙/.test(name);
  if (isSkirt) {
    const hemY = /長裙/.test(name) ? 1.05 : /短裙|迷你/.test(name) ? m.hipY - 0.85
      : m.kneeY + 0.28;
    const topY = m.waistY - 0.10;
    const hemR = m.isModel ? 1.00 : (/長裙/.test(name) ? 0.95 : 0.90);
    const skirtZ = m.isModel ? 0.80 : 0.80;
    g.add(skirtShell(mat, topY, hemY, m.waistR + LAYER.bottom + 0.03, hemR, 14, 0.06, skirtZ));
    g.add(bodyBand(trim, topY + 0.02, m.waistR + LAYER.bottom + 0.02, 0.045, zOf(m)));
    g.add(skirtHemBand(trim, hemY, hemR, 14, 0.06, skirtZ));
    const b = bow(solidMat(shade(base, -18), 0.75), 0.95);
    b.position.set(0, topY + 0.02, (m.waistR + LAYER.bottom + 0.08) * zOf(m));
    g.add(b);
    return g;
  }
  // 褲子：臀殼 + 雙褲管（跟隨大腿-膝-踝）
  const short = /短褲|熱褲/.test(name);
  const cropped = /七分|九分/.test(name);
  g.add(torsoShell(m, mat, m.hipY - (m.isModel ? 0.88 : 0.36), m.waistY - 0.04, LAYER.bottom));
  g.add(bodyBand(trim, m.waistY - 0.08, m.waistR + LAYER.bottom + 0.008, 0.046, zOf(m)));
  g.add(ellipsoid(solidMat('#d9c48a', 0.4), 0.045, 0.045, 0.028,
    0, m.waistY - 0.08, (m.waistR + LAYER.bottom + 0.05) * zOf(m)));
  const hemT = short ? 0.34 : cropped ? 0.78 : 0.985;
  for (const s of [-1, 1]) {
    const lz = m.isModel ? 0.02 : 0;   // 模型寬褲前片較凸，褲管中心前移避免白褲穿出
    const hip = V3(s * m.leg.hip.x, m.leg.hip.y + 0.10, lz);
    const knee = V3(s * m.leg.knee.x, m.leg.knee.y, m.leg.knee.z + lz);
    const ank = V3(s * m.leg.ankle.x, m.ankleY + 0.10, lz);
    const pts = [hip, knee, ank];
    const end = pointAlong(pts, hemT);
    const rAt = m.isModel
      ? t => profileAt([[0, 0.545], [0.25, 0.505], [0.50, 0.43], [0.80, 0.365], [1, 0.34]], t) * Math.sqrt(m.slimF || 1)
      : t => profileAt([[0, m.legR.thigh * 1.02], [0.22, m.legR.thigh * 0.97],
          [0.46, m.legR.thigh * 0.74], [0.52, m.legR.thigh * 0.68],
          [0.62, m.legR.calf * 1.10], [0.80, m.legR.calf * 0.82], [1, 0.132]], t) + LAYER.bottom;
    const ctrl = [];
    const nCtrl = Math.max(3, Math.round(hemT * 9));
    for (let i = 0; i <= nCtrl; i++) ctrl.push(pointAlong(pts, hemT * i / nCtrl));
    g.add(taperedTube(mat, ctrl, t => rAt(t * hemT),
      { segs: 44, radial: 22, capStart: false, capEnd: false, zFlat: m.isModel ? 0.90 : 1 }));
    const dir = end.clone().sub(pointAlong(pts, Math.max(0, hemT - 0.05))).normalize();
    const cuff = mesh(new THREE.TorusGeometry(rAt(hemT) - 0.006, 0.028, 10, 26), trim, end.x, end.y, end.z);
    if (m.isModel) cuff.scale.set(1, 1.0, 1);
    cuff.quaternion.setFromUnitVectors(V3(0, 0, 1), dir);
    g.add(cuff);
    if (m.isModel) {   // 褲管正面燙線，強調兩條分開的褲管
      const creasePts = ctrl.map((p, i) => V3(p.x, p.y, p.z + rAt(hemT * i / nCtrl) * 1.0 + 0.004));
      g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(creasePts), 24, 0.010, 6), trim));
    }
    if (kind === 'jeans') {   // 口袋弧線：貼著褲殼表面的深色細線（不要黃色垂環）
      const surfZ = (x, y) => {
        const r = m.radiusAt(y) + LAYER.bottom + 0.006;
        return Math.sqrt(Math.max(0.01, r * r - x * x)) * zOf(m);
      };
      const pocketPts = (m.isModel ? [[0.30, m.waistY - 0.17], [0.58, m.waistY - 0.26], [0.78, m.hipY + 0.30]]
        : [[0.17, m.waistY - 0.17], [0.34, m.waistY - 0.26], [0.45, m.hipY + 0.30]])
        .map(([x, y]) => V3(s * x, y, surfZ(x, y)));
      g.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pocketPts), 12, 0.011, 8),
        solidMat(shade(base, -48), 0.8)));
    }
  }
  return g;
}

function buildInner(m, item, helpers) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { doubleSide: true });
  const base = helpers.garmentBase(item);
  const trim = solidMat(shade(base, -26), 0.8);
  // 胸衣：局部殼 + 罩杯 + 肩帶
  g.add(torsoShell(m, mat, m.bustY - 0.34, m.bustY + 0.22, LAYER.inner, { dip: 0.12, bustBoost: m.isModel ? 0.055 : undefined }));
  for (const s of [-1, 1]) {
    const bf = Math.pow(m.slimF, 0.9);
    if (m.isModel) {   // 罩杯/肩帶移到烘焙衛衣外側，避免整件埋進衛衣
      g.add(ellipsoid(mat, 0.27, 0.29, 0.21, s * 0.34, m.bustY - 0.03, 0.52));
      const shTop = V3(s * 0.40, m.shoulderY + 0.14, 0.0);
      g.add(capsuleBetween(trim, V3(s * 0.36, m.bustY + 0.20, 0.58), shTop, 0.028));
      g.add(capsuleBetween(trim, shTop, V3(s * 0.36, m.bustY + 0.24, -0.58), 0.028));
    } else {
      g.add(ellipsoid(mat, 0.205 * Math.sqrt(m.slimF), 0.215, 0.160 * bf,
        s * 0.228 * Math.sqrt(m.slimF), m.bustY - 0.03, 0.240 * bf));
      const shTop = V3(s * 0.30, m.shoulderY + 0.16, 0.0);
      g.add(capsuleBetween(trim, V3(s * 0.28, m.bustY + 0.13, 0.32), shTop, 0.023));
      g.add(capsuleBetween(trim, shTop, V3(s * 0.28, m.bustY + 0.18, -0.32), 0.023));
    }
  }
  g.add(bodyBand(trim, m.bustY - 0.32, m.radiusAt(m.bustY - 0.32) + LAYER.inner + 0.012, 0.034, zOf(m)));
  const b = bow(trim, 0.7);
  b.position.set(0, m.bustY - 0.02, (m.bustR + LAYER.inner + 0.05) * zOf(m));
  g.add(b);
  // 內褲殼
  g.add(torsoShell(m, mat, m.hipY - 0.38, m.hipY + 0.34, LAYER.inner));
  g.add(bodyBand(trim, m.hipY + 0.34, m.radiusAt(m.hipY + 0.34) + LAYER.inner + 0.012, 0.036, zOf(m)));
  return g;
}

function buildShoes(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { roughness: 0.55, repeatX: 1, repeatY: 1 });
  const base = helpers.garmentBase(item);
  const soleMat = solidMat(shade(base, -52), 0.6);
  const name = item.name || '';
  const heels = kind === 'heels' || /高跟/.test(name);
  const boots = /靴/.test(name);
  for (const s of [-1, 1]) {
    const fx = s * m.leg.ankle.x;
    const shoe = new THREE.Group();
    shoe.position.x = fx;
    if (m.isModel) { shoe.scale.set(1.62, 1.32, 1.85); shoe.position.z = 0.02; }   // 包住烘焙鞋（鞋尖 z 約 1.02）
    if (boots) {
      const top = V3(0, m.kneeY - 0.18, 0.01), bot = V3(0, m.ankleY + 0.02, 0);
      shoe.add(taperedTube(mat, [bot, bot.clone().lerp(top, 0.5), top],
        t => profileAt([[0, 0.150], [0.55, m.legR.calf + 0.045], [1, m.legR.calf + 0.058]], t),
        { segs: 24, radial: 20, capStart: false, capEnd: false }));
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
      // 鞋面輪廓：尖頭低、鞋口在腳踝、後跟包覆
      shoe.add(shoeProfile([[0.50, 0.045], [0.47, 0.11], [0.30, 0.155], [0.10, 0.30],
        [-0.02, 0.40], [-0.13, 0.42], [-0.17, 0.30], [-0.16, 0.16], [-0.05, 0.10],
        [0.16, 0.045], [0.38, 0.035]], 0.20, mat));
      // 細高跟（後傾）+ 鞋底
      const heel = mesh(new THREE.CylinderGeometry(0.026, 0.038, 0.30, 12), soleMat, 0, 0.15, -0.135);
      heel.rotation.x = 0.10;
      shoe.add(heel);
      shoe.add(shoeProfile([[0.50, 0.012], [0.30, 0.02], [0.05, 0.075], [-0.14, 0.13],
        [-0.165, 0.09], [-0.05, 0.035], [0.20, 0.0], [0.44, 0.0]], 0.19, soleMat));
      const strap = mesh(new THREE.TorusGeometry(0.108, 0.022, 8, 24), mat, 0, m.ankleY + 0.05, 0.0);
      strap.rotation.x = Math.PI / 2 - 0.22;
      shoe.add(strap);
    } else {
      shoe.add(shoeProfile([[0.51, 0.05], [0.48, 0.12], [0.32, 0.165], [0.12, 0.20],
        [-0.04, 0.24], [-0.15, 0.235], [-0.19, 0.14], [-0.18, 0.05], [0.0, 0.035],
        [0.34, 0.035]], 0.215, mat));
      shoe.add(shoeProfile([[0.52, 0.0], [0.52, 0.045], [0.2, 0.05], [-0.19, 0.045],
        [-0.19, 0.0]], 0.225, soleMat));
      if (/涼鞋/.test(name)) {
        const strap = mesh(new THREE.TorusGeometry(0.11, 0.022, 8, 24), mat, 0, 0.17, 0.20);
        strap.rotation.x = Math.PI / 2 - 0.5;
        shoe.add(strap);
      }
    }
    const b = bow(solidMat(shade(base, 34), 0.65), 0.48);
    b.position.set(0, heels ? 0.17 : 0.185, 0.42);
    b.rotation.x = -0.35;
    shoe.add(b);
    g.add(shoe);
  }
  return g;
}

function buildAccessory(m, item, helpers, kind) {
  const g = new THREE.Group();
  const mat = fabricMat(item, helpers, { roughness: 0.6, repeatX: 1, repeatY: 1 });
  const base = helpers.garmentBase(item);
  const name = item.name || '';
  if (kind === 'headband' || /髮箍|髮飾|頭飾/.test(name)) {
    const arc = Math.PI * 0.98;
    const band = mesh(new THREE.TorusGeometry(0.50, 0.034, 12, 44, arc), mat,
      m.isModel ? 0.14 : 0, m.headCY + 0.03, -0.01);
    band.rotation.z = (Math.PI - arc) / 2;
    band.rotation.x = -0.10;
    const hbPad = m.isModel ? 0.02 : 0.045;
    band.scale.set((m.headR.x + hbPad) / 0.50, (m.headR.y + (m.isModel ? 0.07 : 0.03)) / 0.50, 1);
    g.add(band);
    const pearl = solidMat('#fffaf2', 0.32);
    for (let i = 0; i < 11; i++) {
      const a = (Math.PI - arc) / 2 + arc * i / 10;
      g.add(ellipsoid(pearl, 0.046, 0.046, 0.046,
        (m.isModel ? 0.14 : 0) + Math.cos(a) * (m.headR.x + hbPad),
        m.headCY + 0.03 + Math.sin(a) * (m.headR.y + (m.isModel ? 0.07 : 0.03)), m.isModel ? 0.06 : 0.03));
    }
    const b = bow(solidMat('#f7c8d8', 0.65), 1.0);
    b.position.set(m.isModel ? 0.44 : 0.32, m.headCY + 0.50, m.isModel ? 0.30 : 0.16);
    b.rotation.z = 0.35;
    g.add(b);
    return g;
  }
  if (/項鍊|頸鏈|吊墜/.test(name)) {
    const gold = solidMat(base === '#c9b8c4' ? '#e8cf9a' : base, 0.3);
    const chain = mesh(new THREE.TorusGeometry(m.isModel ? 0.34 : 0.235, 0.018, 10, 40), gold,
      0, m.neckBaseY + 0.04, m.isModel ? 0.20 : 0.05);
    chain.rotation.x = Math.PI / 2 - 0.42;
    g.add(chain);
    g.add(ellipsoid(solidMat('#f2a7c3', 0.25), 0.055, 0.07, 0.04, 0,
      m.neckBaseY - (m.isModel ? 0.28 : 0.17), m.isModel ? 0.62 : 0.30));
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
  const bagX = m.hipR + (m.isModel ? 0.42 : 0.54), bagY = m.hipY - 0.40, bagZ = 0.10;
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
  // 模型模式：肩帶走烘焙衛衣外側（z 約 .88），包垂在右臀外側、避開胸前手機與臉
  const strapPts = m.isModel
    ? [V3(-0.62, m.shoulderY + 0.16, 0.40), V3(-0.26, m.bustY + 0.02, 0.72),
       V3(0.34, m.waistY + 0.02, 0.70), V3(bagX - 0.16, bagY + 0.28, bagZ + 0.10)]
    : [V3(-m.shoulderX + 0.06, m.shoulderY + 0.10, 0.14),
       V3(-0.18, m.bustY + 0.02, 0.52), V3(0.30, m.waistY + 0.02, 0.46),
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
function buildGarments(m, wornItems, helpers) {
  const g = new THREE.Group();
  const items = Array.isArray(wornItems) ? wornItems.filter(Boolean) : [];
  // 繪製順序：內衣褲 → 下裝 → 上裝/洋裝 → 外搭 → 鞋靴 → 配飾（半徑分層為主，順序為輔）
  const order = { '內衣褲': 0, '下裝': 1, '上裝': 2, '連衣裙': 2, '外搭': 3, '鞋靴': 4, '配飾': 5 };
  const sorted = items.slice().sort((a, b) => (order[a.cat] ?? 6) - (order[b.cat] ?? 6));
  for (const item of sorted) {
    const builder = GARMENT_BUILDERS[item.cat];
    if (!builder) continue;
    try { g.add(builder(m, item, helpers, helpers.itemKind(item))); }
    catch (e) { if (hasWindow && window.console) console.warn('[Doll3D] garment failed', item, e); }
  }
  return g;
}
export function buildDollGroup(rawDoll, wornItems, helpers) {
  const m = bodyMetrics(rawDoll);
  const h = resolveHelpers(helpers);
  const g = new THREE.Group();
  g.add(buildBody(m));
  g.add(buildHair(m));
  g.add(buildGarments(m, wornItems, h));
  g.scale.y = m.heightScale;      // 身高縮放，腳底留在 y=0
  g.userData.metrics = m;
  return g;
}

/* ============================================================================
   V3.2 模板客製化（GLB 為單一靜態網格、無骨架/表情 morph，全部在 App 端完成）：
   - 表情/五官：膚色曲面面罩（橢球、貼合實測臉部地標）蓋住烘焙五官與眼鏡，
     面罩貼圖沿用 drawFace（16 表情/8 眼/6 眉/5 鼻/腮紅/瞳色/唇色）。
   - 髮型：程序化 3D 髮型覆蓋烘焙髮（hair=-1 為模型原髮，不覆蓋）；
     烘焙髮色以貼圖換色同步，避免髮絲穿出時顏色不一致。
   - 膚色/髮色：basecolor 貼圖像素分類（色相區分膚/髮）後換色重上傳。
   - 體型：頂點變形（平滑 Y 帶權重縮放 XZ、腿長 Y 扭曲），不撕裂網格。
   - 耳朵：程序化耳（一般/尖）貼在頭側，大小/位置/旋轉可調。
   ========================================================================== */
function buildFacePatch(m) {
  const d = m.doll;
  const gloss = clamp(d.skinGloss, 0, 100) / 100;
  const geo = new THREE.SphereGeometry(1, 48, 36);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ox = x, oy = y, oz = z;
    const t = clamp((-y - 0.05) / 0.85, 0, 1);          // 下顎收窄
    x *= 1 - 0.13 * Math.pow(t, 1.6);
    if (z > 0) z -= 0.10 * t * t;                        // 下巴後收
    if (y < -0.55) y = -0.55 + (y + 0.55) * 1.16;          // 下巴加長蓋住烘焙下顎
    if (z > 0 && y < -0.40) z += (-y - 0.40) * 0.20;       // 下顎前推
    if (z < 0) z *= 0.52;                                // 背面壓扁，藏進後髮不露膚色圓頂
    if (z > 0 && y > 0.15) z -= (y - 0.15) * 0.50;       // 額頭後收（減弱：面罩前推蓋住瀏海下烘焙眼鏡殘影、邊線藏進瀏海）
    if (y > 0.35) y = 0.35 + (y - 0.35) * 0.58;          // 頭頂壓低於烘焙髮
    if (oy > 0.10) x *= 1 - 0.12 * clamp((oy - 0.10) / 0.55, 0, 1);  // 額頭兩側收窄，不露膚色圓頂於瀏海旁
    /* 左頰/下顎覆蓋凸起（+x 側）：烘焙眼鏡灰色殘影會從面罩邊緣探出，
       以平滑高斯凸起把面罩該區前推＋外擴蓋住，讀作臉頰/下顎曲面 */
    if (oz > 0 && ox > 0) {
      const g = Math.exp(-(Math.pow((ox - 0.66) / 0.36, 2) + Math.pow((oy + 0.58) / 0.32, 2)));
      z += 0.20 * g; x += 0.09 * g;
    }
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
  const tex = faceTexture(d);
  const mat = tex
    ? new THREE.MeshStandardMaterial({ map: tex, roughness: 0.66 - gloss * 0.36, metalness: 0 })
    : stdMat(d.skin, 0.7);
  if (tex) mat.userData.cachedMap = true;
  const patch = mesh(geo, mat, 0.14, m.headCY - 0.04, -0.14);
  patch.scale.set(0.45, 0.56, 0.52);
  patch.castShadow = false;
  return patch;
}
function buildModelEars(m) {
  const d = m.doll, g = new THREE.Group();
  const skin = stdMat(d.skin, 0.68);
  const skinShadow = stdMat(shade(d.skin, -16), 0.8);
  const earScale = 0.62 + clamp(d.earSize, 0, 100) / 100 * 0.85;
  const earY = m.headCY - 0.02 + (clamp(d.earPos, 0, 100) - 50) * 0.0045;
  const earTilt = (clamp(d.earRot, 0, 100) - 50) * 0.007;
  for (const s of [-1, 1]) {
    if (d.elf) {
      const len = 0.62 * earScale;
      const tiltA = 0.60 + earTilt;
      const base = V3(0.14 + s * 0.33, earY - 0.05, -0.08);
      const dir = V3(s * Math.cos(tiltA), Math.sin(tiltA), -0.10).normalize();
      const mid = base.clone().addScaledVector(dir, len * 0.52); mid.z -= 0.03;
      const tip = base.clone().addScaledVector(dir, len); tip.z -= 0.09;
      g.add(taperedTube(skin, [base, mid, tip],
        t => profileAt([[0, 0.100 * earScale], [0.35, 0.084 * earScale],
          [0.72, 0.050 * earScale], [1, 0.010]], t),
        { segs: 26, radial: 16, zFlat: 0.48, capStart: false }));
      const iBase = base.clone(); iBase.z += 0.045; iBase.y += 0.015;
      const iMid = mid.clone(); iMid.z += 0.038;
      const iTip = base.clone().addScaledVector(dir, len * 0.78); iTip.z -= 0.01;
      g.add(taperedTube(skinShadow, [iBase, iMid, iTip],
        t => profileAt([[0, 0.050 * earScale], [0.6, 0.032 * earScale], [1, 0.006]], t),
        { segs: 20, radial: 12, zFlat: 0.4, capStart: false }));
    } else {
      const ear = ellipsoid(skin, 0.050 * earScale, 0.105 * earScale, 0.080 * earScale,
        0.14 + s * 0.36, earY, -0.10);
      ear.rotation.z = -s * (0.10 + earTilt);
      g.add(ear);
      g.add(ellipsoid(skinShadow, 0.030 * earScale, 0.062 * earScale, 0.045 * earScale,
        0.14 + s * 0.395, earY, -0.07));
    }
  }
  return g;
}
/* 體型頂點變形：以原始頂點為基準，每次依滑桿重算（快取 key 避免重複計算） */
function deformModel(root, rawDoll) {
  const meshObj = root && root.userData && root.userData.modelMesh;
  const orig = root && root.userData && root.userData.origPos;
  if (!meshObj || !orig) return;
  const d = normDoll(rawDoll);
  const key = [d.slim, d.shoulder, d.waist, d.hip, d.leg].join('|');
  if (root.userData.deformKey === key) return;
  root.userData.deformKey = key;
  const posAttr = meshObj.geometry.attributes.position;
  const arr = posAttr.array;
  const slimF = Math.pow(clamp(d.slim, 78, 130) / 100, 0.8);
  const shK = clamp(d.shoulder, 80, 125) / 100 - 1;
  const waK = clamp(d.waist, 75, 135) / 100 - 1;
  const hipK = clamp(d.hip, 80, 135) / 100 - 1;
  const legK = clamp(d.leg, 88, 112) / 100 - 1;
  const band = (y, c, w) => Math.exp(-Math.pow((y - c) / w, 2));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const AX = 0, AZ = -0.011, HIPY = 0.52;
  for (let i = 0; i < posAttr.count; i++) {
    const x = orig[i * 3], y = orig[i * 3 + 1], z = orig[i * 3 + 2];
    const headTaper = 1 - 0.68 * smooth(0.80, 0.89, y);      // 頭部少受身形影響
    let s = 1 + (slimF - 1) * headTaper;
    s *= 1 + 0.92 * shK * band(y, 0.775, 0.058)
           + waK * band(y, 0.575, 0.068)
           + hipK * band(y, 0.495, 0.072);
    const tLeg = smooth(HIPY - 0.07, HIPY + 0.07, y);
    const ny = y + legK * (y * (1 - tLeg) + HIPY * tLeg);    // 腿長：腳底不動、臀以上平移
    let tx = x, tz = z;
    /* 收納烘焙凸起（上衣前片/側包），讓換裝衣物殼包得住、不穿模 */
    const tuckF = smooth(0.56, 0.62, y) * (1 - smooth(0.68, 0.74, y));
    if (tuckF > 0 && tz > 0.055 && tx > -0.03) tz = lerp(tz, 0.055 + (tz - 0.055) * 0.12, tuckF);
    if (tuckF > 0 && tx < -0.102 && tz > 0.030) tx = lerp(tx, -0.102 + (tx + 0.102) * 0.4, tuckF);
    if (tuckF > 0 && tx > 0.102 && tz > 0.025) tx = lerp(tx, 0.102 + (tx - 0.102) * 0.4, tuckF);
    arr[i * 3] = AX + (tx - AX) * s;
    arr[i * 3 + 1] = ny;
    arr[i * 3 + 2] = AZ + (tz - AZ) * Math.pow(s, 0.9);
  }
  posAttr.needsUpdate = true;
  meshObj.geometry.computeVertexNormals();
  if (meshObj.geometry.attributes.normal) meshObj.geometry.attributes.normal.needsUpdate = true;
}
/* 膚色/髮色貼圖換色：色相分類像素（膚 hue≈18-42、髮 hue≈0-20 且較暗），保留明暗 */
function recolorModel(root, rawDoll) {
  const meshObj = root && root.userData && root.userData.modelMesh;
  if (!meshObj || !hasDocument) return;
  const d = normDoll(rawDoll);
  const mat = meshObj.material;
  mat.metalness = 0;
  mat.roughness = 0.94 - (clamp(d.skinGloss, 0, 100) / 100) * 0.58;   // 皮膚光澤
  if (mat.roughnessMap || mat.metalnessMap) {                          // 移除烘焙高光貼圖（塑膠感）
    mat.roughnessMap = null; mat.metalnessMap = null; mat.needsUpdate = true;
  }
  const img = root.userData.baseImage;
  if (!img) return;
  const key = d.skin + '|' + d.hairColor;
  if (root.userData.recolorKey === key) return;
  root.userData.recolorKey = key;
  try {
    const S = 2048;
    const cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, S, S);
    const id = ctx.getImageData(0, 0, S, S);
    const px = id.data;
    const skinT = hexRgb(d.skin), hairT = hexRgb(d.hairColor);
    for (let i = 0; i < px.length; i += 4) {
      const r = px[i], g = px[i + 1], b = px[i + 2];
      if (!(r > g + 10 && g >= b - 2 && r > b + 16)) continue;   // 只處理暖色像素
      const mx = r, mn = Math.min(g, b), delta = mx - mn;
      if (delta < 18) continue;
      const hue = 60 * ((g - b) / delta);                        // r 為最大值時的色相（度）
      const val = mx / 255, sat = delta / Math.max(1, mx);
      let skinW = 0, hairW = 0;
      if (val > 0.42 && sat > 0.14 && sat < 0.68 && hue > 13 && hue < 48)
        skinW = Math.min(1, (hue - 13) / 9) * Math.min(1, (48 - hue) / 9 + 0.4);
      if (val < 0.62 && sat > 0.15 && hue > -14 && hue < 18)
        hairW = Math.min(1, (18 - hue) / 8 + 0.2) * (val > 0.50 ? (0.62 - val) / 0.12 : 1);
      if (skinW > 0.03 && skinW >= hairW) {
        const ratio = clamp(val / 0.80, 0.52, 1.28), a = Math.min(0.94, skinW);
        px[i]     = lerp(r, Math.min(255, skinT[0] * ratio), a);
        px[i + 1] = lerp(g, Math.min(255, skinT[1] * ratio), a);
        px[i + 2] = lerp(b, Math.min(255, skinT[2] * ratio), a);
      } else if (hairW > 0.03) {
        const ratio = clamp(val / 0.34, 0.36, 1.45), a = Math.min(0.95, hairW);
        px[i]     = lerp(r, Math.min(255, hairT[0] * ratio), a);
        px[i + 1] = lerp(g, Math.min(255, hairT[1] * ratio), a);
        px[i + 2] = lerp(b, Math.min(255, hairT[2] * ratio), a);
      }
    }
    ctx.putImageData(id, 0, 0);
    const tex = new THREE.CanvasTexture(cv);
    tex.flipY = false;                                            // glTF UV 方向
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.anisotropy = 4;
    if (root.userData.recolorTex) root.userData.recolorTex.dispose();
    root.userData.recolorTex = tex;
    mat.map = tex;
    mat.needsUpdate = true;
  } catch (e) {
    if (hasWindow && window.console) console.warn('[Doll3D] recolor failed', e);
  }
}

/* GLB 模型版：modelRoot 為已縮放/置中的模型（重複使用、不可 dispose）；
   衣物以 modelMetrics（slim=100）生成，身高 scaleY、身形 scaleX/Z 套在整個 group，
   模型與衣物一起縮放、不重複計算。 */
export function buildModelGroup(rawDoll, wornItems, helpers, modelRoot) {
  const d = normDoll(rawDoll);
  const m = modelMetrics(d);
  const h = resolveHelpers(helpers);
  const g = new THREE.Group();
  if (modelRoot) {
    deformModel(modelRoot, d);          // 身形/肩寬/腰圍/臀圍/腿長：頂點變形
    recolorModel(modelRoot, d);         // 膚色/髮色/光澤：貼圖換色
    g.add(modelRoot);
  }
  g.add(buildFacePatch(m));             // 表情/五官面罩（蓋烘焙五官與眼鏡）
  g.add(buildModelEars(m));             // 耳朵（一般/尖、大小/位置/旋轉）
  if (d.hair < 0) {                     // 模型原髮：補一片瀏海蓋住面罩額頭上緣，與烘焙髮同色
    const fringe = new THREE.Group();
    fringe.add(bangs(hairMat(shade(d.hairColor, -16), 0.58), m, Math.PI / 2, 2.30, 0.44, 1.00, 0));
    fringe.position.set(0.14, -0.05, -0.02);
    fringe.scale.set(1.0, 1.0, 0.85);
    g.add(fringe);
  }
  { /* 前髮束覆蓋片：沿烘焙兩側前髮束路徑覆蓋同色髮束（烘焙髮貼圖低飽和、
       純顏色換色分不出來；覆蓋片保證換髮色/髮型時前髮束顏色一致） */
    const strandMat = hairMat(shade(d.hairColor, -8), 0.56);
    const shortStyle = [5, 6, 11, 12, 15].includes(d.hair);
    const endY = (m.headCY - (shortStyle ? 0.78 : 1.55));
    const L = m.legShift;
    const paths = [
      [V3(-0.24, 6.66 + L, 0.10), V3(-0.31, 6.10 + L, 0.17), V3(-0.33, 5.55 + L, 0.16), V3(-0.31, endY, 0.12)],
      [V3(0.44, 6.66 + L, 0.10), V3(0.48, 6.10 + L, 0.17), V3(0.50, 5.55 + L, 0.16), V3(0.48, endY, 0.12)],
    ];
    for (const pts of paths) {
      g.add(taperedTube(strandMat, pts,
        t => profileAt([[0, 0.095], [0.35, 0.125], [0.75, 0.105], [1, 0.042]], t),
        { segs: 30, radial: 16, zFlat: 0.55, capStart: false }));
    }
  }
  if (d.hair >= 0) {                    // 16 種程序化髮型覆蓋烘焙髮；hair=-1 模型原髮
    const hair = buildHair(m);
    hair.position.set(0.05, -0.07, -0.03);
    hair.scale.set(1.05, 1.0, 1.05);
    g.add(hair);
  }
  const garments = buildGarments(m, wornItems, h);
  garments.position.z = -0.08;          // 身體軸 z≈-0.08，衣物殼對齊
  g.add(garments);
  g.scale.set(1, m.heightScale, 1);     // 身高整體縮放，腳底留在地面
  g.userData.metrics = m;
  g.userData.isModelGroup = true;
  return g;
}
function disposeGroup(group) {
  if (!group) return;
  group.traverse(obj => {
    if (obj.userData && obj.userData.keepModel) return;   // GLB 模型重複使用，永不釋放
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
  camTarget: V3(0, 3.62, 0), camDist: 14,
  goalTarget: V3(0, 3.62, 0), goalDist: 14,
  needsRebuild: false, pendingUpdate: false, lastW: 0, lastH: 0,
  dragging: false, lastTime: 0,
  modelStatus: 'idle', modelRoot: null, modelOverlay: null,   // idle|loading|loaded|error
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
  const modelClose = close && state.modelStatus === 'loaded';
  const fitH = modelClose ? 1.95 : close ? 2.70 : 8.00 + Math.max(0, legShift || 0) * 1.2;
  const fitW = modelClose ? 1.85 : close ? 2.2 : 3.7;
  const dH = (fitH / 2) / Math.tan(fov / 2);
  const dW = (fitW / 2) / (Math.tan(fov / 2) * Math.max(0.2, aspect));
  return Math.max(dH, dW);
}
function framingGoal(aspect) {
  const close = state.mode === 'custom' && state.close;
  const doll = (hasWindow && window.WardrobeApp && window.WardrobeApp.doll) || DEFAULT_DOLL;
  const shift = (clamp(doll.leg || 100, 60, 150) - 100) * (state.modelStatus === 'loaded' ? 0.037 : 0.012);
  const closeY = state.modelStatus === 'loaded' ? 6.58 + shift : 6.12 + shift;   // 模型臉部特寫：頭肩大畫面
  return {
    target: close ? V3(0, closeY, 0) : V3(0, 3.62 + shift * 0.5, 0),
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
  const group = (state.modelStatus === 'loaded' && state.modelRoot)
    ? buildModelGroup(doll, wornItems, helpers, state.modelRoot)
    : buildDollGroup(doll, wornItems, helpers);
  if (state.dollGroup) {
    state.swayGroup.remove(state.dollGroup);
    disposeGroup(state.dollGroup);
  }
  state.dollGroup = group;
  state.swayGroup.add(group);
  refit(false);
}

/* ---- GLB 模型載入：進度提示覆蓋在舞台上；載入前先顯示程序化人偶，失敗保留並提示 ---- */
function setModelOverlay(text) {
  if (!hasDocument) return;
  if (!state.modelOverlay) {
    const el = document.createElement('div');
    el.id = 'modelLoadingOverlay';
    el.style.cssText = 'position:absolute;top:14px;left:50%;transform:translateX(-50%);z-index:6;' +
      'background:rgba(20,16,32,.78);color:#fff;font-size:14px;font-weight:700;letter-spacing:.04em;' +
      'padding:8px 16px;border-radius:999px;pointer-events:none;white-space:nowrap;' +
      'box-shadow:0 4px 18px rgba(0,0,0,.25);font-family:inherit;';
    state.modelOverlay = el;
  }
  if (text == null) { state.modelOverlay.remove(); return; }
  state.modelOverlay.textContent = text;
  const host = state.host || hostForMode(state.mode);
  if (host && state.modelOverlay.parentNode !== host) host.appendChild(state.modelOverlay);
}
function loadModel() {
  if (!hasWindow || state.modelStatus === 'loading' || state.modelStatus === 'loaded') return;
  state.modelStatus = 'loading';
  setModelOverlay('模型載入中… 0%');
  try {
    new GLTFLoader().load('model.glb', gltf => {
      try {
        const inner = gltf.scene;
        const box = new THREE.Box3().setFromObject(inner);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const sc = 7.18 / Math.max(1e-6, size.y);      // 與程序化人偶同高，腳底 y=0、x/z 置中
        inner.scale.setScalar(sc);
        inner.position.set(-center.x * sc, -box.min.y * sc, -center.z * sc);
        let modelMesh = null;
        inner.traverse(obj => {
          obj.userData.keepModel = true;
          if (obj.isMesh) { obj.castShadow = true; obj.receiveShadow = true; modelMesh = obj; }
        });
        const root = new THREE.Group();
        root.userData.keepModel = true;
        root.add(inner);
        if (modelMesh) {   // V3.2 客製化：保存原始頂點與原始貼圖供變形/換色
          root.userData.modelMesh = modelMesh;
          root.userData.origPos = Float32Array.from(modelMesh.geometry.attributes.position.array);
          const mat = modelMesh.material;
          if (mat && mat.map && mat.map.image) root.userData.baseImage = mat.map.image;
          if (mat) { mat.metalness = 0; mat.roughness = 0.65; }
        }
        state.modelRoot = root;
        state.modelStatus = 'loaded';
        setModelOverlay(null);
        if (state.inited) { rebuild(); refit(false); requestRender(); }
      } catch (e) {
        state.modelStatus = 'error';
        setModelOverlay('模型載入失敗，已使用內建人偶');
        if (window.console) console.warn('[Doll3D] model setup failed', e);
      }
    }, ev => {
      if (ev && ev.total > 0) {
        setModelOverlay('模型載入中… ' + Math.min(100, Math.round(ev.loaded / ev.total * 100)) + '%');
      } else if (ev && ev.loaded > 0) {
        setModelOverlay('模型載入中… ' + (ev.loaded / 1048576).toFixed(1) + ' MB');
      }
    }, err => {
      state.modelStatus = 'error';
      setModelOverlay('模型載入失敗，已使用內建人偶');
      if (window.console) console.warn('[Doll3D] model load failed', err);
    });
  } catch (e) {
    state.modelStatus = 'error';
    setModelOverlay('模型載入失敗，已使用內建人偶');
  }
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
    renderer.setClearColor(0x000000, 0);
    const canvas = renderer.domElement;
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:none;';
    host.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 0.55, 0.1, 80);
    // 燈光：半球環境 + 主光（陰影）+ 補光 + 輪廓光
    scene.add(new THREE.HemisphereLight(0xfff6ec, 0xe8d5e0, 0.95));
    const key = new THREE.DirectionalLight(0xffffff, 1.65);
    key.position.set(4.5, 9.5, 6.5);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -4.5; key.shadow.camera.right = 4.5;
    key.shadow.camera.top = 9; key.shadow.camera.bottom = -1;
    key.shadow.camera.near = 2; key.shadow.camera.far = 26;
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.025;
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xffe9f2, 0.5);
    fill.position.set(-5, 4.5, 5);
    scene.add(fill);
    const rim = new THREE.DirectionalLight(0xdfeaff, 0.85);
    rim.position.set(-2.5, 7.5, -6.5);
    scene.add(rim);
    // 地面陰影圓盤
    const floor = new THREE.Mesh(new THREE.CircleGeometry(2.7, 44),
      new THREE.ShadowMaterial({ opacity: 0.17 }));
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
    loadModel();                     // 非同步載入 GLB，完成後自動換上模型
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
  // 呼吸/微搖（內層，不干擾使用者旋轉）；GLB 靜態模型不做假動作，只保留旋轉
  if (state.modelStatus === 'loaded') {
    state.swayGroup.rotation.z = 0;
    state.swayGroup.position.y = 0;
    state.swayGroup.scale.y = 1;
  } else {
    const t = now / 1000;
    state.swayGroup.rotation.z = Math.sin(t * 0.8) * 0.006;
    state.swayGroup.position.y = Math.sin(t * 1.55) * 0.009;
    state.swayGroup.scale.y = 1 + Math.sin(t * 1.55) * 0.0022;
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
    if (state.modelOverlay && state.modelOverlay.parentNode) host.appendChild(state.modelOverlay);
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
    const shift = (clamp(doll.leg || 100, 60, 150) - 100) * (state.modelStatus === 'loaded' ? 0.037 : 0.012);
    state.camTarget.copy(close ? V3(0, state.modelStatus === 'loaded' ? 6.58 + shift : 6.12 + shift, 0) : V3(0, 3.62 + shift * 0.5, 0));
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
    modelStatus: state.modelStatus, modelLoaded: state.modelStatus === 'loaded' };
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
  get modelLoaded() { return state.modelStatus === 'loaded'; },
  get modelStatus() { return state.modelStatus; },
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
