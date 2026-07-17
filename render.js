/* render.js — Escena v2: lesiones irregulares, cores dentro de la próstata,
 * resaltado de sector con cáncer, hover, vistas, corte, panel clínico, export.
 *
 * Paleta: rojo = core positivo, verde = negativo. Lesiones ámbar→naranja por PI-RADS.
 * Forma de core: esfera = sistemático, diamante (octaedro) = dirigido a lesión.
 */
(function () {
  'use strict';

  const COL = { positive: 0xe23b2e, negative: 0x2fae5f, bg: 0x0e1116 };
  const REDUCED = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function lesionColor(pirads) {
    switch (Number(pirads)) {
      case 5: return 0xff5a1f; case 4: return 0xff8c1a; case 3: return 0xffb43d;
      case 2: return 0xffd873; default: return 0xffe7a8;
    }
  }

  const CASE = window.CASE_DATA || { case_id: 'SIN-DATOS', lesions: [], cores: [], pathology: [] };
  const cb = (id) => document.getElementById(id);

  // ---------- Patología por core (con fallback per_zone) ----------
  function resolvePathology(caseData) {
    const res = new Map();
    const gran = caseData.pathology_granularity || 'per_core';
    const cores = caseData.cores || [];
    const path = caseData.pathology || [];
    if (gran === 'per_core') {
      const byCil = new Map(); path.forEach((p) => byCil.set(p.cil, p));
      cores.forEach((c) => {
        const p = byCil.get(c.label);
        res.set(c.label, p ? { cancer: !!p.cancer, gleason: p.gleason || null, isup: p.isup || null, inferred: false }
                            : { cancer: false, gleason: null, isup: null, inferred: false });
      });
      return res;
    }
    const keyOf = (o) => o.sector_code || `${o.zona || ''}|${o.lat || ''}|${o.nivel || ''}`;
    const zonePos = new Map(); path.forEach((p) => zonePos.set(keyOf(p), { cancer: !!p.cancer, gleason: p.gleason || null, isup: p.isup || null }));
    const byZone = new Map();
    cores.forEach((c) => { const k = keyOf(c); if (!byZone.has(k)) byZone.set(k, []); byZone.get(k).push(c); });
    byZone.forEach((list, k) => {
      const z = zonePos.get(k);
      // Si la zona positiva tiene un core dirigido, el positivo cae ahí (la lesión);
      // si no, en el primero de la lista.
      let posIdx = list.findIndex((c) => (c.tipo || '') === 'dirigido');
      if (posIdx < 0) posIdx = 0;
      list.forEach((c, i) => {
        if (z && z.cancer && i === posIdx) res.set(c.label, { cancer: true, gleason: z.gleason, isup: z.isup, inferred: true });
        else res.set(c.label, { cancer: false, gleason: null, isup: null, inferred: !!(z && z.cancer) });
      });
    });
    cores.forEach((c) => { if (!res.has(c.label)) res.set(c.label, { cancer: false, gleason: null, isup: null, inferred: false }); });
    return res;
  }

  // ---------- Escena ----------
  const container = document.getElementById('viewer');
  const W = () => container.clientWidth, H = () => container.clientHeight;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(COL.bg);
  const camera = new THREE.PerspectiveCamera(45, W() / H(), 0.1, 100);
  const DEFAULT_CAM = { theta: 0.9, phi: 1.12, radius: 8.2 };
  const camState = { theta: DEFAULT_CAM.theta, phi: DEFAULT_CAM.phi, radius: DEFAULT_CAM.radius, target: new THREE.Vector3(0, 0, 0) };
  const camGoal = { target: new THREE.Vector3(0, 0, 0), radius: DEFAULT_CAM.radius, active: false };

  const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(W(), H());
  renderer.localClippingEnabled = true;
  container.appendChild(renderer.domElement);

  scene.add(new THREE.AmbientLight(0xffffff, 0.78));
  const key = new THREE.DirectionalLight(0xffffff, 0.7); key.position.set(4, 6, 5); scene.add(key);
  const fill = new THREE.DirectionalLight(0x88aaff, 0.32); fill.position.set(-5, -2, -4); scene.add(fill);

  const semi = (typeof PROSTATE_SEMI !== 'undefined') ? PROSTATE_SEMI : { a: 2.0, b: 1.55, c: 1.65 };
  const volCC = CASE.prostate && CASE.prostate.volume_cc ? CASE.prostate.volume_cc : 40;
  const volScale = Math.cbrt(volCC / 40);
  // Factor HPB: cuánto se aparta del volumen de referencia (40 cc). >0 aumentada
  // (adenoma que crece en la TZ y comprime la PZ), <0 glándula pequeña.
  const bph = Math.max(-0.5, Math.min(1.8, (volCC - 40) / 40));

  const prostate = buildProstate(scene, semi, { bph });
  prostate.group.scale.setScalar(volScale);
  const orientGroup = addOrientationLabels(scene, { a: semi.a * volScale, b: semi.b * volScale, c: semi.c * volScale });

  // Plano de corte (revela interior posterior)
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  const glandMats = [prostate.gland.material, prostate.urethra.material];
  prostate.zones.children.forEach((m) => glandMats.push(m.material));

  // Colecciones
  const pickables = [], lesionMeshes = [], lesionLabels = [], coreDots = [], coreLabels = [];
  const sectorLabels = [], sectorHighlights = [];

  function addLabel(text, pos, color, dy) {
    const spr = makeTextSprite(text, color || '#dfe7f0');
    spr.scale.set(0.7, 0.35, 1);
    spr.position.set(pos.x, pos.y + (dy || 0.3), pos.z);
    spr.visible = false; scene.add(spr); return spr;
  }
  const S = (p) => ({ x: p.x * volScale, y: p.y * volScale, z: p.z * volScale });

  // ---------- Lesiones (irregulares, dentro de la próstata) ----------
  const lesionByLabel = new Map();
  (CASE.lesions || []).forEach((les) => {
    const r0 = resolveSector(les);
    const rad = Math.max(0.22, Math.min(0.5, les.diam_mm ? les.diam_mm / 30 : 0.42));
    // Recorte suave: mantiene la lesión en su zona (p.ej. PZ posterior) y dentro.
    const cIn = clampInsideProstate(r0, semi, 0.74);
    const seed = hashStr(les.label) * 0.13 + 1;
    const geo = makeBlobGeometry(rad, seed);
    const col = lesionColor(les.pirads);
    const m = new THREE.Mesh(geo, new THREE.MeshPhongMaterial({
      color: col, transparent: true, opacity: les.index ? 0.42 : 0.34,
      emissive: col, emissiveIntensity: les.index ? 0.22 : 0.14, depthWrite: false,
      side: THREE.DoubleSide,
    }));
    m.renderOrder = 1;
    m.position.set(S(cIn).x, S(cIn).y, S(cIn).z);
    m.scale.setScalar(volScale);
    m.userData = { kind: 'lesion', label: les.label, pirads: les.pirads, index: les.index, sector: r0.label, base: 1 };
    scene.add(m); pickables.push(m); lesionMeshes.push(m);
    lesionByLabel.set(les.label, { pos: m.position.clone(), modelPos: cIn, radius: rad, pirads: les.pirads, index: les.index, cores: 0, pos_n: 0, maxG: null });

    const lbl = addLabel(`${les.label}${les.index ? ' ★' : ''}`, m.position, '#ffd08a', rad * volScale + 0.26);
    lbl.visible = true; lesionLabels.push(lbl);
  });

  // ---------- Cores ----------
  const pathRes = resolvePathology(CASE);
  // Los DIRIGIDOS (con lesión válida) se ubican DENTRO de su lesión; los demás
  // (sistemáticos) en su sector, cerca de la periferia posterior (PZ).
  const sysBySector = new Map();      // sistemáticos NO periféricos (TZ) — compactos por sector
  const contourItems = [];            // sistemáticos de la PZ — al contorno periférico
  const dirByLesion = new Map();
  (CASE.cores || []).forEach((c) => {
    const isDir = (c.tipo || '') === 'dirigido';
    if (isDir && c.target && lesionByLabel.has(c.target)) {
      if (!dirByLesion.has(c.target)) dirByLesion.set(c.target, []);
      dirByLesion.get(c.target).push(c);
      return;
    }
    const r = resolveSector(c);
    const isPZ = /^PZ/i.test(r.code || '') || (c.zona || '').toUpperCase() === 'PZ';
    if (isPZ) {
      contourItems.push({ core: c, region: r, angle: Math.atan2(r.x, -r.z), y: r.y });
    } else {
      const k = r.code || r.label;
      if (!sysBySector.has(k)) sysBySector.set(k, { region: r, list: [] });
      sysBySector.get(k).list.push(c);
    }
  });

  const pointR = 0.12;
  let nPos = 0, nNeg = 0, nInferred = 0;
  const positiveSectors = new Set();

  function makeCoreDot(c, modelPos, sectorLabel) {
    const pr = pathRes.get(c.label) || { cancer: false };
    const isPos = !!pr.cancer, isDir = (c.tipo || '') === 'dirigido';
    if (isPos) nPos++; else nNeg++;
    if (pr.inferred) nInferred++;
    const color = isPos ? COL.positive : COL.negative;
    const size = isPos ? 0.135 : 0.115;
    const geo = isDir ? new THREE.OctahedronGeometry(size * 1.15) : new THREE.SphereGeometry(size, 16, 12);
    // depthTest normal: el punto respeta su posición 3D (no "flota" al rotar).
    const dot = new THREE.Mesh(geo, new THREE.MeshPhongMaterial({
      color, emissive: color, emissiveIntensity: isPos ? 0.55 : 0.3, shininess: 60,
    }));
    dot.renderOrder = isPos ? 5 : 3;
    const w = S(modelPos);
    dot.position.set(w.x, w.y, w.z);
    if (isDir) dot.rotation.set(0.4, 0.8, 0.2);
    dot.userData = {
      kind: 'core', label: c.label, tipo: c.tipo || 'sistematico', directed: isDir,
      sector: sectorLabel, cancer: isPos, gleason: pr.gleason, isup: pr.isup,
      inferred: !!pr.inferred, target: c.target || null, base: 1,
    };
    scene.add(dot); pickables.push(dot); coreDots.push(dot);
    const clbl = addLabel(c.label, dot.position, '#cfe0ff', size + 0.2);
    clbl.userData = { forDot: dot }; coreLabels.push(clbl);
    if (isDir && c.target && lesionByLabel.has(c.target)) {
      const L = lesionByLabel.get(c.target); L.cores++; if (isPos) { L.pos_n++; L.maxG = maxGleason(L.maxG, pr.gleason); }
    }
    return isPos;
  }

  // Sistemáticos de la PZ: distribuidos a lo largo del contorno periférico posterior
  // (por nivel), no agrupados por sector.
  const contourPos = layoutPeripheralContour(contourItems, semi, 0.9);
  contourItems.forEach((it) => {
    const raw = contourPos.get(it.core.label) || it.region;
    const p = clampInsideProstate(raw, semi, 0.94);
    const isPos = makeCoreDot(it.core, p, it.region.label);
    if (isPos) {
      positiveSectors.add(it.region.code || it.region.label);
      const mk = new THREE.Mesh(new THREE.SphereGeometry(0.30, 20, 14), new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.11, depthWrite: false }));
      mk.renderOrder = 2; const w = S(p); mk.position.set(w.x, w.y, w.z); mk.scale.setScalar(volScale); scene.add(mk); sectorHighlights.push(mk);
    }
    if (it.region.short) {
      const w = S(p);
      const sl = addLabel(it.region.short, w, '#9fb0c2', 0.0); sl.scale.set(0.5, 0.26, 1); sectorLabels.push(sl);
    }
  });

  // Sistemáticos NO periféricos (TZ): compactos en su sector, cerca de su centro
  sysBySector.forEach((entry) => {
    const pts = layoutInSector(entry.region, entry.list.length, pointR).map((p) => clampInsideProstate(p, semi, 0.9));
    let hasPos = false;
    entry.list.forEach((c, i) => { if (makeCoreDot(c, pts[i], entry.region.label)) hasPos = true; });
    if (hasPos) {
      positiveSectors.add(entry.region.code || entry.region.label);
      const cc = clampInsideProstate(entry.region, semi, 0.86);
      const mk = new THREE.Mesh(new THREE.SphereGeometry(0.32, 20, 14), new THREE.MeshBasicMaterial({ color: 0xff3b30, transparent: true, opacity: 0.11, depthWrite: false }));
      mk.renderOrder = 2; mk.position.set(S(cc).x, S(cc).y, S(cc).z); mk.scale.setScalar(volScale); scene.add(mk); sectorHighlights.push(mk);
    }
    if (entry.region.short) {
      const cc = clampInsideProstate(entry.region, semi, 0.72);
      const sl = addLabel(entry.region.short, S(cc), '#9fb0c2', 0.0); sl.scale.set(0.55, 0.28, 1); sectorLabels.push(sl);
    }
  });

  // Dirigidos: DENTRO de la lesión (cluster chico alrededor del centro de la lesión)
  dirByLesion.forEach((list, target) => {
    const L = lesionByLabel.get(target);
    const pts = clusterInSphere(L.modelPos, list.length, L.radius).map((p) => clampInsideProstate(p, semi, 0.94));
    list.forEach((c, i) => makeCoreDot(c, pts[i], resolveSector(c).label));
  });

  // ---------- Leyenda + panel clínico ----------
  document.getElementById('case-id').textContent = CASE.case_id || '—';
  setText('stat-pos', nPos); setText('stat-neg', nNeg); setText('stat-les', (CASE.lesions || []).length);
  const fbNote = document.getElementById('fallback-note');
  if (nInferred > 0 && fbNote) {
    fbNote.style.display = 'block';
    fbNote.textContent = `Nota: ${nInferred} resultado(s) inferido(s) por zona (patología no core-by-core) — 1 core positivo por zona positiva.`;
  }
  buildClinicalPanel();

  function buildClinicalPanel() {
    const body = document.getElementById('clin-body'); if (!body) return;
    const rows = [];
    (CASE.lesions || []).forEach((les) => {
      const L = lesionByLabel.get(les.label) || { cores: 0, pos_n: 0, maxG: null };
      rows.push(`<tr><td>${les.label}${les.index ? ' ★' : ''}</td><td>PI-RADS ${les.pirads}</td><td>${L.cores}</td><td class="${L.pos_n ? 'pos' : ''}">${L.pos_n}</td><td>${L.maxG || '—'}</td></tr>`);
    });
    const sysTotal = (CASE.cores || []).filter((c) => (c.tipo || '') !== 'dirigido').length;
    let sysPos = 0; coreDots.forEach((d) => { if (!d.userData.directed && d.userData.cancer) sysPos++; });
    rows.push(`<tr class="sys"><td>Sistemáticos</td><td>Ginsburg</td><td>${sysTotal}</td><td class="${sysPos ? 'pos' : ''}">${sysPos}</td><td>—</td></tr>`);
    body.innerHTML = rows.join('');
  }

  // ---------- Cámara ----------
  function updateCamera() {
    const { theta, radius, target } = camState;
    const phi = Math.max(0.05, Math.min(Math.PI - 0.05, camState.phi)); camState.phi = phi;
    camera.position.set(
      target.x + radius * Math.sin(phi) * Math.sin(theta),
      target.y + radius * Math.cos(phi),
      target.z + radius * Math.sin(phi) * Math.cos(theta));
    camera.lookAt(target);
  }
  updateCamera();

  function setView(name) {
    autoRotate = false; camGoal.active = false;
    camState.target.set(0, 0, 0);
    if (name === 'axial') { camState.theta = 0; camState.phi = 0.14; }
    else if (name === 'coronal') { camState.theta = 0; camState.phi = Math.PI / 2; }
    else if (name === 'sagital') { camState.theta = Math.PI / 2; camState.phi = Math.PI / 2; }
    else { camState.theta = DEFAULT_CAM.theta; camState.phi = DEFAULT_CAM.phi; camState.radius = DEFAULT_CAM.radius; }
    updateCamera();
  }

  // ---------- Interacción (rotar/zoom/hover/click) ----------
  let dragging = false, lastX = 0, lastY = 0, moved = 0, autoRotate = !REDUCED;
  const el = renderer.domElement;
  el.addEventListener('pointerdown', (e) => { dragging = true; moved = 0; lastX = e.clientX; lastY = e.clientY; autoRotate = false; el.setPointerCapture(e.pointerId); });
  el.addEventListener('pointerup', (e) => { dragging = false; if (moved < 5) onPick(e.clientX, e.clientY, true); });
  el.addEventListener('pointermove', (e) => {
    if (dragging) {
      const dx = e.clientX - lastX, dy = e.clientY - lastY; lastX = e.clientX; lastY = e.clientY;
      moved += Math.abs(dx) + Math.abs(dy);
      camState.theta -= dx * 0.008; camState.phi -= dy * 0.008; updateCamera();
    } else { onHover(e.clientX, e.clientY); }
  });
  el.addEventListener('wheel', (e) => { e.preventDefault(); autoRotate = false; camState.radius = clamp(camState.radius * (1 + Math.sign(e.deltaY) * 0.08), 3.2, 20); updateCamera(); }, { passive: false });
  let pinch = null;
  el.addEventListener('touchmove', (e) => {
    if (e.touches.length === 2) {
      const d = Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
      if (pinch != null) { camState.radius = clamp(camState.radius * (pinch / d), 3.2, 20); updateCamera(); }
      pinch = d; autoRotate = false;
    }
  }, { passive: true });
  el.addEventListener('touchend', () => { pinch = null; });

  const raycaster = new THREE.Raycaster(); const mouse = new THREE.Vector2();
  const tip = document.getElementById('tooltip');
  let hovered = null;
  function hitAt(cx, cy) {
    const rect = el.getBoundingClientRect();
    mouse.x = ((cx - rect.left) / rect.width) * 2 - 1; mouse.y = -((cy - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(mouse, camera);
    const hits = raycaster.intersectObjects(pickables.filter((o) => o.visible), false);
    return hits.length ? hits[0].object : null;
  }
  function tipHTML(d) {
    if (d.kind === 'lesion') return `<b>${d.label}${d.index ? ' ★ (índice)' : ''}</b><br>Lesión RM · PI-RADS ${d.pirads}<br><span class="muted">${d.sector}</span>`;
    const res = d.cancer ? '<span style="color:#ff6b5e">POSITIVO</span>' : '<span style="color:#4fd489">Negativo</span>';
    const g = d.gleason ? ` · Gleason ${d.gleason}` : ''; const isup = d.isup ? ` · ISUP ${d.isup}` : '';
    const inf = d.inferred ? '<br><span class="muted">resultado inferido por zona</span>' : '';
    const tgt = d.target ? ` → ${d.target}` : '';
    return `<b>${d.label}</b> · ${d.tipo}${tgt}<br>${res}${g}${isup}<br><span class="muted">${d.sector}</span>${inf}`;
  }
  function showTip(cx, cy, obj) { tip.innerHTML = tipHTML(obj.userData); tip.style.display = 'block'; tip.style.left = Math.min(cx + 12, window.innerWidth - 220) + 'px'; tip.style.top = (cy + 12) + 'px'; }
  function onHover(cx, cy) {
    const obj = hitAt(cx, cy);
    if (hovered && hovered !== obj) { hovered.scale.setScalar((hovered.userData.base || 1) * volScale * (hovered.userData.kind === 'lesion' ? 1 : 1)); }
    if (obj) { obj.scale.setScalar((obj.userData.base || 1) * volScale * 1.35); showTip(cx, cy, obj); el.style.cursor = 'pointer'; }
    else { tip.style.display = 'none'; el.style.cursor = 'grab'; }
    hovered = obj;
  }
  function onPick(cx, cy, isClick) {
    const obj = hitAt(cx, cy);
    if (!obj) { tip.style.display = 'none'; return; }
    showTip(cx, cy, obj);
    if (isClick && obj.userData.kind === 'lesion') { camGoal.target.copy(obj.position); camGoal.radius = 4.6; camGoal.active = true; autoRotate = false; }
  }

  // ---------- Menú de capas / etiquetas ----------
  const menuBtn = document.getElementById('menu-btn'), menu = document.getElementById('menu');
  if (menuBtn && menu) menuBtn.addEventListener('click', () => menu.classList.toggle('open'));
  const CONTROLS = ['tg-orient', 'tg-lbl-les', 'tg-lbl-core', 'tg-lbl-sector', 'tg-pos', 'tg-neg', 'tg-dir', 'tg-les', 'tg-zonas', 'tg-uretra', 'tg-refs', 'tg-highlight', 'tg-clip'];
  function on(id) { const e = cb(id); return e ? e.checked : true; }
  function applyVisibility() {
    if (orientGroup) orientGroup.visible = on('tg-orient');
    if (prostate.zones) prostate.zones.visible = on('tg-zonas');
    if (prostate.urethra) prostate.urethra.visible = on('tg-uretra');
    if (prostate.refs) prostate.refs.visible = on('tg-refs');
    sectorHighlights.forEach((m) => { m.visible = on('tg-highlight'); });
    sectorLabels.forEach((l) => { l.visible = on('tg-lbl-sector'); });

    const showLes = on('tg-les'), lblLes = on('tg-lbl-les'), lblCore = on('tg-lbl-core');
    const showPos = on('tg-pos'), showNeg = on('tg-neg'), showDir = on('tg-dir');
    lesionMeshes.forEach((m) => { m.visible = showLes; });
    lesionLabels.forEach((l) => { l.visible = showLes && lblLes; });
    coreDots.forEach((d) => {
      const u = d.userData; let vis = u.cancer ? showPos : showNeg; if (u.directed && !showDir) vis = false;
      d.visible = vis;
    });
    coreLabels.forEach((l) => { const dot = l.userData && l.userData.forDot; l.visible = !!dot && dot.visible && lblCore; });

    const clip = on('tg-clip'); glandMats.forEach((mm) => { mm.clippingPlanes = clip ? [clipPlane] : []; mm.needsUpdate = true; });
  }
  CONTROLS.forEach((id) => { const e = cb(id); if (e) e.addEventListener('change', applyVisibility); });
  applyVisibility();

  // Botón "volver al índice": solo tiene sentido en la versión hosteada (con index.html);
  // en el archivo único offline (file://) no hay índice, así que se oculta.
  const idxBtn = cb('btn-index');
  if (idxBtn) {
    if (location.protocol === 'file:') idxBtn.style.display = 'none';
    else idxBtn.addEventListener('click', () => { location.href = 'index.html'; });
  }

  // Botones de vista / reset / export / resumen / compartir
  bindBtn('view-axial', () => setView('axial')); bindBtn('view-coronal', () => setView('coronal'));
  bindBtn('view-sagital', () => setView('sagital')); bindBtn('view-reset', () => setView('reset'));
  bindBtn('btn-export', exportPNG);

  const summaryEl = cb('summary');
  bindBtn('btn-summary', () => { if (summaryEl) summaryEl.classList.toggle('open'); });
  bindBtn('sm-close', () => { if (summaryEl) summaryEl.classList.remove('open'); });
  buildSummary();

  const shareMenu = cb('share-menu');
  bindBtn('btn-share', () => { if (shareMenu) shareMenu.classList.toggle('open'); });
  bindBtn('sh-img', shareImage);
  bindBtn('sh-html', shareInteractive);

  function exportPNG() {
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    const a = document.createElement('a'); a.href = url; a.download = `biopsia_${(CASE.case_id || 'caso')}.png`; a.click();
  }

  // --- Tarjeta de resumen del caso (ateneo) ---
  function buildSummary() {
    const el = cb('summary-body'); if (!el) return;
    const cl = CASE.clinical || {};
    const cores = CASE.cores || [];
    const nDir = cores.filter((c) => (c.tipo || '') === 'dirigido').length;
    const nSys = cores.length - nDir;
    let pos = 0, maxIsup = 0, maxG = null;
    coreDots.forEach((d) => {
      const u = d.userData;
      if (u.cancer) { pos++; if (u.isup) maxIsup = Math.max(maxIsup, u.isup); maxG = maxGleason(maxG, u.gleason); }
    });
    const cspca = maxIsup >= 2;
    const params = [];
    const add = (k, v) => { if (v !== undefined && v !== null && v !== '') params.push(`<div class="k">${k}</div><div>${v}</div>`); };
    add('Edad', cl.age ? `${cl.age} años` : null);
    add('PSA', cl.psa != null ? `${cl.psa} ng/mL` : null);
    add('Densidad PSA', cl.psa_density != null ? `${cl.psa_density} ng/mL/cc` : null);
    add('Volumen', (CASE.prostate && CASE.prostate.volume_cc) ? `${CASE.prostate.volume_cc} cc` : null);
    add('Lesiones RM', (CASE.lesions || []).map((l) => `${l.label} PI-RADS ${l.pirads}${l.index ? ' (índice)' : ''}`).join(', ') || null);
    add('Cilindros', `${cores.length} (${nDir} dirigidos / ${nSys} sistemáticos)`);
    add('Positivos', `${pos}`);
    add('Gleason máx', maxG || '—');
    add('ISUP máx', maxIsup || '—');
    const cs = `<div class="sm-cs ${cspca ? 'yes' : 'no'}">Cáncer clínicamente significativo (ISUP ≥ 2): ${cspca ? 'SÍ' : 'NO'}</div>`;
    let notes = '';
    if (Array.isArray(CASE.notes) && CASE.notes.length) {
      notes = `<div class="sm-sec">Puntos del caso</div><ul>${CASE.notes.map((n) => `<li>${escapeHtml(n)}</li>`).join('')}</ul>`;
    }
    el.innerHTML = `<div class="sm-params">${params.join('')}</div>${cs}${notes}`;
  }

  // --- Compartir / enviar ---
  function shareImage() {
    if (shareMenu) shareMenu.classList.remove('open');
    renderer.render(scene, camera);
    renderer.domElement.toBlob((blob) => {
      if (!blob) return;
      const file = new File([blob], `biopsia_${(CASE.case_id || 'caso')}.png`, { type: 'image/png' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: `Biopsia ${CASE.case_id || ''}`, text: 'Mapa 3D de biopsia prostática por fusión' }).catch(() => {});
      } else {
        downloadBlob(blob, file.name);
        toast('Imagen descargada — adjuntala en tu mensaje.');
      }
    }, 'image/png');
  }

  function shareInteractive() {
    if (shareMenu) shareMenu.classList.remove('open');
    const blob = new Blob([cleanHTML()], { type: 'text/html' });
    const file = new File([blob], `biopsia_${(CASE.case_id || 'caso')}.html`, { type: 'text/html' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: `Biopsia ${CASE.case_id || ''}`, text: 'Mapa 3D interactivo de biopsia prostática por fusión' }).catch(() => {});
    } else {
      downloadBlob(blob, file.name);
      toast('Archivo interactivo descargado — envialo por mail/WhatsApp.');
    }
  }

  // Reconstruye un HTML limpio y autocontenido a partir del DOM actual
  // (quita el canvas y estados de UI; los scripts inline se re-ejecutan al abrir).
  function cleanHTML() {
    const root = document.documentElement.cloneNode(true);
    const q = (s) => root.querySelector(s);
    const v = q('#viewer'); if (v) v.innerHTML = '';
    const tt = q('#tooltip'); if (tt) { tt.style.display = 'none'; tt.innerHTML = ''; }
    ['#menu', '#share-menu', '#summary'].forEach((s) => { const e = q(s); if (e) e.classList.remove('open'); });
    const ts = q('#toast'); if (ts) { ts.classList.remove('show'); ts.textContent = ''; }
    return '<!doctype html>\n' + root.outerHTML;
  }

  // ---------- Resize + loop ----------
  window.addEventListener('resize', () => { camera.aspect = W() / H(); camera.updateProjectionMatrix(); renderer.setSize(W(), H()); });
  function animate() {
    requestAnimationFrame(animate);
    if (autoRotate) { camState.theta += 0.0035; updateCamera(); }
    if (camGoal.active) {
      camState.target.lerp(camGoal.target, 0.08);
      camState.radius += (camGoal.radius - camState.radius) * 0.08;
      updateCamera();
      if (camState.target.distanceTo(camGoal.target) < 0.02) camGoal.active = false;
    }
    renderer.render(scene, camera);
  }
  animate();
  window.__RENDER_READY__ = true;

  // ---------- util ----------
  function setText(id, v) { const e = cb(id); if (e) e.textContent = v; }
  function bindBtn(id, fn) { const e = cb(id); if (e) e.addEventListener('click', fn); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function hashStr(s) { s = String(s || ''); let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) % 100000 / 100; }
  // Puntaje que ordena Gleason: suma y, si empata, mayor patrón primario (4+3 > 3+4).
  function maxGleason(cur, g) { if (!g) return cur; const sc = (x) => { const m = /(\d)\s*\+\s*(\d)/.exec(x || ''); return m ? (+m[1] + +m[2]) * 10 + (+m[1]) : 0; }; return sc(g) > sc(cur) ? g : cur; }
  // Distribuye n puntos DENTRO de una esfera (radio*0.5) alrededor de un centro,
  // en espiral esférica determinística. Usado para cores dirigidos dentro de la lesión.
  function clusterInSphere(center, n, radius) {
    const pts = []; const rr = radius * 0.5;
    for (let i = 0; i < n; i++) {
      const y = n === 1 ? 0 : (1 - 2 * (i / (n - 1)));
      const r = Math.sqrt(Math.max(0, 1 - y * y));
      const ph = i * 2.399963;
      pts.push({ x: center.x + Math.cos(ph) * r * rr, y: center.y + y * rr, z: center.z + Math.sin(ph) * r * rr });
    }
    return pts;
  }
  function downloadBlob(blob, name) {
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = u; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(u), 2000);
  }
  function toast(msg) {
    const t = cb('toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show');
    clearTimeout(t.__h); t.__h = setTimeout(() => t.classList.remove('show'), 3800);
  }
  function escapeHtml(s) {
    return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }
})();
