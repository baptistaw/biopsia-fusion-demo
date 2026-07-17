/* sectors.js — Mapa de sectores de Ginsburg → regiones 3D dentro de la próstata.
 *
 * Modelo anatómico esquemático (SIN rigor milimétrico): cada sector es una REGIÓN
 * (centro + spread) donde se ubican los puntos de las punciones tomadas ahí.
 * N muestras en un sector => N puntos, ordenados de forma compacta (no aleatoria)
 * para que no se pisen.
 *
 * Coordenadas (Three.js, mano derecha, próstata centrada en el origen):
 *   x: lateralidad   (- izquierda del paciente, + derecha del paciente)
 *   y: cráneo-caudal (+ base / arriba, - ápex / abajo)
 *   z: antero-posterior (+ anterior, - posterior)
 */

const PROSTATE_SEMI = { a: 2.0, b: 1.55, c: 1.65 };

const LEVEL_Y = { Base: 0.85, Medio: 0.0, Apex: -0.95 };
const LAT_X = { D: 1.0, R: 1.0, I: -1.0, L: -1.0, M: 0.0 };
const RADIAL_X = { medial: 0.55, lateral: 1.15, pm: 0.55, pl: 1.15 };

function buildSectorCatalog() {
  const cat = {};
  const add = (code, zona, x, y, z, spread, label, short) => {
    cat[code] = { code, label, short, zona, center: { x, y, z }, spread: spread || 0.3 };
  };

  const levels = ['Base', 'Medio', 'Apex'];
  const sides = [['R', 1.0], ['L', -1.0]];
  const radials = [['pm', 'medial'], ['pl', 'lateral']];

  // Zona Periférica (posterior, z<0): 12 sectores sistemáticos de Ginsburg.
  for (const lv of levels) {
    for (const [sCode, sSign] of sides) {
      for (const [rCode, rName] of radials) {
        const code = `PZ-${lv}-${rCode}-${sCode}`;
        const x = sSign * RADIAL_X[rName];
        const y = LEVEL_Y[lv];
        const z = -0.78 - (rName === 'lateral' ? 0.34 : 0.0);
        const sideEs = sCode === 'R' ? 'Der' : 'Izq';
        add(code, 'PZ', x, y, z, 0.27, `PZ ${lv} ${sideEs} ${rName}`, `${lv[0]}${sideEs[0]}${rName[0]}`.toUpperCase());
      }
    }
  }

  // Cuernos ANTERIORES de la zona periférica (muestreo anterior, z>0).
  // Importantes en la vía transperineal; radial "pa" (peripheral anterior).
  for (const lv of levels) {
    for (const [sCode, sSign] of sides) {
      const code = `PZ-${lv}-pa-${sCode}`;
      const sideEs = sCode === 'R' ? 'Der' : 'Izq';
      add(code, 'PZ', sSign * 0.62, LEVEL_Y[lv], 0.82, 0.27, `PZ ${lv} ${sideEs} anterior`, `${lv[0]}${sideEs[0]}A`);
    }
  }

  // Zona Transicional (anterior, z>0)
  for (const [sCode, sSign] of sides) {
    const sideEs = sCode === 'R' ? 'Der' : 'Izq';
    add(`TZ-a-${sCode}`, 'TZ', sSign * 0.7, 0.0, 0.72, 0.34, `TZ anterior ${sideEs}`, `TZa${sideEs[0]}`);
    add(`TZ-b-${sCode}`, 'TZ', sSign * 0.6, 0.72, 0.55, 0.32, `TZ base ${sideEs}`, `TZb${sideEs[0]}`);
  }

  add('PZ-apex-mid', 'PZ', 0.0, -1.02, -0.62, 0.3, 'PZ ápex medio', 'AM');
  return cat;
}

const SECTOR_CATALOG = buildSectorCatalog();

function resolveSector(item) {
  const code = item.sector_code;
  if (code && SECTOR_CATALOG[code]) {
    const s = SECTOR_CATALOG[code];
    return { ...s.center, spread: s.spread, label: s.label, short: s.short, code };
  }
  const zona = (item.zona || 'PZ').toUpperCase();
  const y = LEVEL_Y[item.nivel] !== undefined ? LEVEL_Y[item.nivel] : 0.0;
  const latSign = LAT_X[item.lat] !== undefined ? LAT_X[item.lat] : 0.0;
  let x, z;
  if (zona === 'TZ' || zona === 'AS') { x = latSign * 0.7; z = 0.72; }
  else { x = latSign * 0.9; z = -0.82; }
  const label = `${zona} ${item.nivel || ''} ${item.lat || ''}`.trim();
  return { x, y, z, spread: 0.34, label, short: null, code: code || null };
}

/* Layout COMPACTO y determinístico de n puntos dentro de un sector.
 * Los puntos se disponen en el plano tangente al sector (perpendicular a la normal
 * saliente) con patrón de filotaxis (girasol), así no se pisan y quedan "sobre la
 * cáscara" del sector. Un pequeño jitter en profundidad da volumen. */
function layoutInSector(center, n, pointRadius) {
  const pts = [];
  const nrm = normalize3(center.x, center.y, center.z);
  const [ux, uy, uz] = anyPerp(nrm);
  const vx = nrm[1] * uz - nrm[2] * uy;
  const vy = nrm[2] * ux - nrm[0] * uz;
  const vz = nrm[0] * uy - nrm[1] * ux;

  const step = Math.max(pointRadius * 2.3, 0.16);
  const golden = Math.PI * (3 - Math.sqrt(5)); // ~137.5°
  for (let i = 0; i < n; i++) {
    const r = n === 1 ? 0 : step * Math.sqrt(i + 0.35) * 0.9;
    const ang = i * golden;
    const du = Math.cos(ang) * r;
    const dv = Math.sin(ang) * r;
    // jitter de profundidad determinístico y chico
    const dn = (((i * 53 + 17) % 7) / 7 - 0.5) * pointRadius * 0.8;
    pts.push({
      x: center.x + du * ux + dv * vx + dn * nrm[0],
      y: center.y + du * uy + dv * vy + dn * nrm[1],
      z: center.z + du * uz + dv * vz + dn * nrm[2],
    });
  }
  return pts;
}

/* Distribuye las punciones SISTEMÁTICAS de la zona periférica a lo largo del
 * CONTORNO posterior, por nivel (base/medio/ápex), en vez de agruparlas por sector.
 * Así el mapa refleja el barrido real de la biopsia transperineal: los cores siguen
 * la periferia (de casi la línea media posterior hacia posterolateral en cada lado)
 * y no aparecen amontonados en ~12 puntos discretos.
 *
 * items: [{ core, region, angle, y }] con angle = atan2(x, -z) del sector (0 = línea
 * media posterior, + derecha, - izquierda) e y = altura del nivel.
 * Devuelve Map(core.label -> {x,y,z}) sobre la cáscara periférica. */
function layoutPeripheralContour(items, semi, radiusFrac) {
  const rf = radiusFrac || 0.9;
  const INNER = 0.22;        // rad ~13°  (casi línea media posterior)
  const OUTER_POST = 1.78;   // rad ~102° (posterolateral, sin muestreo anterior)
  const OUTER_ANT = 2.42;    // rad ~139° (llega a los cuernos anteriores de la PZ)
  const byLevel = new Map();
  items.forEach((it) => {
    const key = it.y.toFixed(3);
    if (!byLevel.has(key)) byLevel.set(key, []);
    byLevel.get(key).push(it);
  });
  const out = new Map();
  byLevel.forEach((list) => {
    const sides = { R: [], L: [] };
    list.forEach((it) => (it.angle >= 0 ? sides.R : sides.L).push(it));
    ['R', 'L'].forEach((sd) => {
      const arr = sides[sd];
      // ordenar de medial (|ángulo| chico) a lateral/anterior para respetar la anatomía
      arr.sort((p, q) => Math.abs(p.angle) - Math.abs(q.angle));
      const sign = sd === 'R' ? 1 : -1;
      const n = arr.length;
      // si hay muestreo anterior (cuernos de la PZ, |ángulo| > 90°), el arco se
      // extiende hacia adelante; si no, cubre solo el hemisferio posterior.
      const OUTER = arr.some((it) => Math.abs(it.angle) > Math.PI / 2) ? OUTER_ANT : OUTER_POST;
      arr.forEach((it, i) => {
        const t = n === 1 ? 0.35 : i / (n - 1);
        const theta = sign * (INNER + (OUTER - INNER) * t);
        const y = it.y;
        const sxz = shapeScaleXZ(y / semi.b);
        const ax = semi.a * sxz * rf;
        const cz = semi.c * sxz * rf * 0.92; // aplanamiento posterior
        // jitter vertical determinístico: da espesor a la banda, evita solapes
        const jy = (((i * 29 + 13) % 5) / 5 - 0.5) * 0.13;
        out.set(it.core.label, { x: Math.sin(theta) * ax, y: y + jy, z: -Math.cos(theta) * cz });
      });
    });
  });
  return out;
}

function normalize3(x, y, z) {
  const L = Math.hypot(x, y, z) || 1;
  return [x / L, y / L, z / L];
}
function anyPerp(n) {
  // vector perpendicular estable a n
  if (Math.abs(n[0]) < 0.9) { // usar eje x
    const d = normalize3(0 * n[2] - 0, 0, 0); // placeholder
  }
  const ref = Math.abs(n[1]) < 0.99 ? [0, 1, 0] : [1, 0, 0];
  let ux = ref[1] * n[2] - ref[2] * n[1];
  let uy = ref[2] * n[0] - ref[0] * n[2];
  let uz = ref[0] * n[1] - ref[1] * n[0];
  const L = Math.hypot(ux, uy, uz) || 1;
  return [ux / L, uy / L, uz / L];
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { SECTOR_CATALOG, PROSTATE_SEMI, resolveSector, layoutInSector, layoutPeripheralContour };
}
