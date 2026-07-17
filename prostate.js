/* prostate.js — Próstata estilizada realista + zonas + uretra + helpers de forma.
 *
 * La FORMA es una función compartida (shapeScaleXZ) usada tanto para deformar la malla
 * como para recortar los puntos de biopsia hacia adentro (clampInsideProstate): así
 * TODO punto cae dentro de la imagen de la próstata.
 *
 * Depende de THREE global y de PROSTATE_SEMI (sectors.js).
 */

/* Escala de x,z según la altura ny=y/b (∈[-1,1]): base ancha, ápex angosto.
 * Da la silueta "castaña" de la próstata. */
function shapeScaleXZ(ny) {
  const t = Math.max(0, Math.min(1, (ny + 1) / 2)); // 0 ápex .. 1 base
  return 0.60 + (1.05 - 0.60) * Math.pow(t, 0.85);
}
// Aplanamiento postero (z<0 un poco comprimido) para no ser perfectamente esférica.
function shapeScaleZ(nz) { return nz < 0 ? 0.92 : 1.0; }

/* Deforma una geometría (icosfera escalada por semi) a la silueta de la próstata. */
function deformProstate(geo, semi) {
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const ny = y / semi.b;
    const s = shapeScaleXZ(ny);
    x *= s;
    z *= s * shapeScaleZ(z / semi.c);
    pos.setXYZ(i, x, y, z);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/* Recorta un punto para que quede DENTRO de la próstata (margen < 1 = con colchón).
 * Itera un par de veces porque la forma depende de y. */
function clampInsideProstate(p, semi, margin) {
  const m = margin || 0.82;
  let x = p.x, y = p.y, z = p.z;
  for (let it = 0; it < 3; it++) {
    const ny = y / semi.b;
    const s = shapeScaleXZ(ny);
    const ax = semi.a * s;
    const cz = semi.c * s * shapeScaleZ(z / semi.c);
    const rr = (x / ax) * (x / ax) + (y / semi.b) * (y / semi.b) + (z / cz) * (z / cz);
    const R = Math.sqrt(rr);
    if (R <= m) break;
    const k = m / R;
    x *= k; y *= k; z *= k;
  }
  return { x, y, z };
}

/* Geometría de lesión IRREGULAR (no esférica): icosfera desplazada por ruido suave. */
function makeBlobGeometry(radius, seed) {
  const geo = new THREE.IcosahedronGeometry(radius, 3);
  const pos = geo.attributes.position;
  const s = seed || 1;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const L = Math.hypot(x, y, z) || 1;
    const nx = x / L, ny = y / L, nz = z / L;
    // suma de senoides en la dirección del vértice -> bulto orgánico, determinístico
    const n =
      0.13 * Math.sin(s + 3.1 * nx) * Math.cos(2.3 * ny + s * 0.7) +
      0.09 * Math.sin(4.2 * nz + s * 1.7) +
      0.06 * Math.cos(5.0 * nx * ny + s * 1.3) +
      0.045 * Math.sin(6.0 * nz * nx - s);
    const f = 1 + n;
    pos.setXYZ(i, x * f, y * f, z * f);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/* Modela la HPB a partir del volumen: la TZ (adenoma) crece más que la glándula y
 * se vuelve globular; la PZ (periférica) se comprime a una lámina posterior fina.
 * bph = 0 a 40 cc (referencia); >0 próstata aumentada; <0 glándula chica.
 * Devuelve multiplicadores de forma para las zonas (no toca la glándula externa,
 * que sigue escalando isotrópicamente en render.js para no invalidar la topografía
 * de las punciones). */
function bphZoneShape(bph) {
  const g = Math.max(0, bph);        // crecimiento adenomatoso (solo aumento)
  const shrink = Math.max(0, -bph);  // reducción sub-referencia
  const grow = 1 + 0.55 * g - 0.30 * shrink;
  return {
    // TZ: crece radialmente y en profundidad (se hace más esférica = globular),
    // y se desplaza hacia el centro a medida que ocupa la glándula.
    tzSX: Math.min(0.62 * grow, 0.90),
    tzSY: Math.min(0.78 * (1 + 0.30 * g), 0.92),
    tzSZ: Math.min(0.55 * grow * (1 + 0.35 * g), 0.86),
    tzPosZ: 0.34 - 0.22 * g,
    // PZ: lámina posterior; se adelgaza (menor extensión angular) al comprimirse.
    pzThetaLen: Math.max(0.55 - 0.24 * g, 0.24),
    pzThetaStart: 0.35 + 0.10 * g,
  };
}

function buildProstate(scene, semi, opts) {
  opts = opts || {};
  const zs = bphZoneShape(typeof opts.bph === 'number' ? opts.bph : 0);
  const group = new THREE.Group();
  const { a, b, c } = semi;

  // --- Glándula (icosfera deformada) ---
  const glandGeo = deformProstate(new THREE.IcosahedronGeometry(1, 5).scale(a, b, c), semi);
  const gland = new THREE.Mesh(glandGeo, new THREE.MeshPhongMaterial({
    color: 0xe2ccbe, transparent: true, opacity: 0.15, shininess: 18,
    side: THREE.DoubleSide, depthWrite: false,
  }));
  gland.renderOrder = 0;
  group.add(gland);

  const wire = new THREE.Mesh(glandGeo.clone(), new THREE.MeshBasicMaterial({
    color: 0xb08d78, wireframe: true, transparent: true, opacity: 0.08, depthWrite: false,
  }));
  wire.renderOrder = 0;
  group.add(wire);

  // --- Zonas PZ / TZ ---
  const zones = new THREE.Group();
  // TZ: blob anterior-central (transicional / HPB) — crece con el volumen (adenoma)
  const tzGeo = deformProstate(new THREE.IcosahedronGeometry(1, 3).scale(a * zs.tzSX, b * zs.tzSY, c * zs.tzSZ), semi);
  const tz = new THREE.Mesh(tzGeo, new THREE.MeshPhongMaterial({
    color: 0xa89e8c, transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide,
  }));
  tz.position.z = c * zs.tzPosZ;
  tz.renderOrder = 0;
  zones.add(tz);
  // PZ: casquete posterior (periférica) — se adelgaza al comprimirse el adenoma
  const pzGeo = new THREE.SphereGeometry(1, 40, 28, 0, Math.PI * 2, Math.PI * zs.pzThetaStart, Math.PI * zs.pzThetaLen);
  deformProstate(pzGeo.scale(a * 0.99, b * 0.99, c * 0.99), semi);
  const pz = new THREE.Mesh(pzGeo, new THREE.MeshPhongMaterial({
    color: 0x7f9fbf, transparent: true, opacity: 0.13, side: THREE.BackSide, depthWrite: false,
  }));
  pz.rotation.x = Math.PI; // orientar el casquete hacia posterior
  pz.renderOrder = 0;
  zones.add(pz);
  group.add(zones);

  // --- Uretra (tubo curvo base->ápex, ligeramente anterior) ---
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, b * 0.92, 0.10 * c),
    new THREE.Vector3(0, b * 0.35, 0.30 * c),
    new THREE.Vector3(0, -b * 0.10, 0.34 * c),
    new THREE.Vector3(0, -b * 0.70, 0.12 * c),
    new THREE.Vector3(0, -b * 0.98, -0.02 * c),
  ]);
  const urethraGeo = new THREE.TubeGeometry(curve, 40, 0.07, 12, false);
  const urethra = new THREE.Mesh(urethraGeo, new THREE.MeshPhongMaterial({
    color: 0xf0e6d0, transparent: true, opacity: 0.5, shininess: 40, depthWrite: false,
  }));
  urethra.renderOrder = 0;
  group.add(urethra);

  // --- Referencias de sector (bandas base/medio/ápex + medio + ecuador) ---
  const refs = new THREE.Group();
  const bandMat = () => new THREE.MeshBasicMaterial({ color: 0x8a6d5c, transparent: true, opacity: 0.30 });
  const addBand = (yFrac) => {
    const y = yFrac * b;
    const s = shapeScaleXZ(y / b);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1, 0.006, 8, 96), bandMat());
    ring.scale.set(a * s, c * s, 1);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    refs.add(ring);
  };
  addBand(0.45);   // límite Base/Medio
  addBand(0.0);    // ecuador (Medio)
  addBand(-0.5);   // límite Medio/Ápex
  // plano sagital medio
  const midPlane = new THREE.Mesh(
    new THREE.PlaneGeometry(c * 2.1, b * 2.1),
    new THREE.MeshBasicMaterial({ color: 0x7a90a0, transparent: true, opacity: 0.05, side: THREE.DoubleSide, depthWrite: false })
  );
  midPlane.rotation.y = Math.PI / 2;
  refs.add(midPlane);
  group.add(refs);

  scene.add(group);
  return { group, gland, zones, urethra, refs };
}

/* --- Etiquetas de texto (sprites) --- */
function makeTextSprite(text, color) {
  const canvas = document.createElement('canvas');
  canvas.width = 256; canvas.height = 128;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.font = 'bold 44px system-ui, sans-serif';
  ctx.fillStyle = color || '#334';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, canvas.width / 2, canvas.height / 2);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
  spr.scale.set(1.1, 0.55, 1);
  return spr;
}

function addOrientationLabels(scene, semi) {
  const { a, b, c } = semi;
  const grp = new THREE.Group();
  const mk = (t, x, y, z, col) => { const s = makeTextSprite(t, col); s.position.set(x, y, z); grp.add(s); };
  mk('Base', 0, b + 0.55, 0, '#6a5442');
  mk('Ápex', 0, -b - 0.55, 0, '#6a5442');
  mk('Der',  a + 0.7, 0, 0, '#3a6076');
  mk('Izq', -a - 0.7, 0, 0, '#3a6076');
  mk('Post', 0, 0, -c - 0.7, '#4a6a55');
  mk('Ant',  0, 0,  c + 0.7, '#4a6a55');
  scene.add(grp);
  return grp;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { buildProstate, addOrientationLabels, makeTextSprite, makeBlobGeometry, clampInsideProstate, shapeScaleXZ };
}
