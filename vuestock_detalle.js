// VueStock etapa 2: vista estantería, vista nivel, contenido de paleta,
// altas y bajas de niveles y ubicaciones.
export function initDetalle(ctx) {
  const { S, $, esc, row, num, toast, setStatus, byId, floorName, supabase, api, loadRacks, refresh, select } = ctx;
  const stage = document.querySelector('.stage');
  const svg = $('plan');

  let rack = null, mode = 'rack', level = null, slot = null, busy = false;
  let levels = [], slots = [], arts = [];

  // ----- Helpers de datos -----
  const eq = (a, b) => String(a) === String(b);
  const qty = (a) => num(a.stock_actuel, 0);
  const low = (a) => num(a.stock_minimum, 0) > 0 && qty(a) <= num(a.stock_minimum, 0);
  const artsOf = (slotId) => arts.filter((a) => eq(a.slot_id, slotId));
  const slotsOf = (levelId) => slots.filter((s) => eq(s.level_id, levelId));
  const stateOf = (s) => { const a = artsOf(s.id); return !a.length ? 'free' : a.some(low) ? 'low' : 'used'; };
  const curLevel = () => levels.find((l) => eq(l.id, level));
  const nextCode = (list, key) => {
    const n = list.map((x) => parseInt(x[key])).filter((v) => !isNaN(v));
    return Math.floor((n.length ? Math.max(...n) : 0) / 10) * 10 + 10;
  };
  const palletFill = (list) => Math.min(1, list.reduce((n, a) => {
    const c = num(a.unidades_por_palet, 0);
    return n + (c > 0 ? qty(a) / c : qty(a) > 0 ? 1 : 0);
  }, 0));
  const steps = (from, n) => Array.from({ length: n }, (_, i) => from + i * 10);

  async function loadDetail() {
    const lv = await supabase.from('w_vuestock_levels').select('*').eq('rack_id', rack.id).order('display_order', { ascending: true });
    if (lv.error) throw lv.error;
    levels = lv.data;
    const ids = levels.map((l) => l.id);
    const [sl, ar] = await Promise.all([
      ids.length
        ? supabase.from('w_vuestock_slots').select('*').in('level_id', ids).order('display_order', { ascending: true })
        : { data: [], error: null },
      supabase.from('w_articles')
        .select('id, nom, numero, code_barre, photo_url, stock_actuel, stock_reserve, stock_minimum, level_id, slot_id, unidades_por_palet')
        .eq('rack_id', rack.id).eq('actif', true),
    ]);
    if (sl.error) throw sl.error;
    if (ar.error) throw ar.error;
    slots = sl.data;
    arts = ar.data;
  }

  // ----- Navegación -----
  // ===== Botón «atrás» del móvil/navegador: sube un nivel en vez de salir de la página =====
  // Mientras se está en el detalle hay UNA entrada extra en el historial («armada»).
  let armed = false, skipPop = false;
  const arm = () => { if (!armed) { history.pushState({ vs: 1 }, ''); armed = true; } };
  const disarm = () => { if (armed) { armed = false; skipPop = true; history.back(); } };
  window.addEventListener('popstate', () => {
    if (skipPop) { skipPop = false; return; }  // el retroceso lo provocó la propia página
    if (S.view !== 'detail') return;
    armed = false;                             // el navegador consumió la entrada
    if (mode === 'level') { mode = 'rack'; level = null; slot = null; arm(); render(); }
    else toPlan();
  });

  function enter() {
    S.view = 'detail';
    arm();
    stage.classList.add('in-detail');
    $('btnAdd').hidden = true;
    render();
  }

  async function open(r) {
    if (!r) return;
    rack = r; level = null; slot = null;
    setStatus('Cargando…');
    try {
      await loadDetail();
    } catch (e) {
      setStatus('Error de carga', true);
      return toast('Error de carga: ' + e.message, true);
    }
    setStatus('');
    mode = r.type === 'pallet' ? 'pallet' : 'rack';
    enter();
  }

  async function toPlan() {
    disarm();
    S.view = 'plan';
    stage.classList.remove('in-detail');
    $('btnAdd').hidden = !S.edit;
    try { await loadRacks(); } catch (e) { toast('Error de carga: ' + e.message, true); }
    refresh();
    const r = rack && byId(rack.id);
    if (r && r.floor === S.floor) select(r.id);
  }

  // ----- Dibujo -----
  function crumbs() {
    const lv = curLevel();
    const btn = (nav, t) => `<button data-nav="${nav}">${t}</button>`;
    $('crumbs').innerHTML = [
      btn('plan', 'Plano'), btn('plan', floorName(rack.floor)),
      mode === 'level' ? btn('rack', esc(rack.code)) : `<b>${esc(rack.code)}</b>`,
      ...(mode === 'level' && lv ? [`<b>Nivel ${esc(lv.level_code)}</b>`] : []),
    ].join(' › ');
  }

  const artCard = (a) => `<div class="art">
    ${a.photo_url ? `<img src="${esc(a.photo_url)}" alt="">` : ''}
    <b>${esc(a.nom)}</b>${a.numero ? `<small>${esc(a.numero)}</small>` : ''}
    ${row('Código de barras', esc(a.code_barre || '—'))}
    ${row('Stock', qty(a) + (num(a.stock_reserve, 0) ? ` (reservado ${num(a.stock_reserve, 0)})` : ''))}
    ${row('Mínimo', num(a.stock_minimum, 0))}
    ${!a.slot_id && num(a.unidades_por_palet, 0) ? row('Por palet llena', num(a.unidades_por_palet, 0)) : ''}
    ${low(a) ? '<div class="alert">Mínimo alcanzado</div>' : ''}
    <button class="btn block" data-stk="${esc(a.id)}">Ajustar stock</button></div>`;

  function renderRack() {
    const list = [...levels].reverse(); // el nivel más alto arriba
    const tools = S.edit
      ? `<div class="dtools"><button class="btn" data-d="addLevel">+ Nivel</button><button class="btn" data-d="autoLevels">Niveles 10–50</button></div>` : '';
    const body = list.length ? list.map((l) => {
      const sl = slotsOf(l.id);
      const used = sl.filter((s) => artsOf(s.id).length).length;
      return `<div class="lvl">
        <button class="lvl-open" data-d="openLevel" data-id="${esc(l.id)}">
          <span class="lvl-code">${esc(l.level_code)}</span>
          <span class="cells">${sl.map((s) => `<i class="cell ${stateOf(s)}"></i>`).join('') || '<em>Sin ubicaciones</em>'}</span>
          <span class="lvl-occ">${used}/${sl.length}</span>
        </button>
        ${S.edit ? `<button class="x" data-d="delLevel" data-id="${esc(l.id)}" title="Eliminar nivel">×</button>` : ''}
      </div>`;
    }).join('') : `<p class="empty">Ningún nivel. ${S.edit ? 'Añada el primero con «+ Nivel».' : 'Active «Editar» para añadirlos.'}</p>`;
    $('detail').innerHTML = `<div class="dhead"><h2>Estantería ${esc(rack.code)}</h2>${tools}</div><div class="rackfront">${body}</div>`;
  }

  function renderLevel() {
    const lv = curLevel();
    if (!lv) { mode = 'rack'; return renderRack(); }
    const sl = slotsOf(lv.id);
    const tools = S.edit
      ? `<div class="dtools"><button class="btn" data-d="addSlot">+ Ubicación</button>
         <label class="inl">Cantidad<input id="slotN" type="number" min="1" max="50" value="5"></label>
         <button class="btn" data-d="genSlots">Generar</button>
         <button class="btn" data-d="autoSlots">Ubicaciones 10–100</button></div>` : '';
    const tiles = sl.length ? sl.map((s) => {
      const a = artsOf(s.id);
      const total = a.reduce((n, x) => n + qty(x), 0);
      return `<div class="tile ${stateOf(s)}${eq(s.id, slot) ? ' sel' : ''}" data-d="selSlot" data-id="${esc(s.id)}">
        <b>${esc(s.slot_code)}</b>
        <span class="an">${a.length ? esc(a[0].nom) + (a.length > 1 ? ` +${a.length - 1}` : '') : 'Libre'}</span>
        ${a.length ? `<span class="qt">${total} u.</span>` : ''}
        ${S.edit ? `<button class="x" data-d="delSlot" data-id="${esc(s.id)}" title="Eliminar ubicación">×</button>` : ''}
      </div>`;
    }).join('') : `<p class="empty">Ninguna ubicación. ${S.edit ? 'Añada con «+ Ubicación» o «Generar».' : 'Active «Editar» para añadirlas.'}</p>`;
    $('detail').innerHTML = `<div class="dhead"><h2>Nivel ${esc(lv.level_code)} · Estantería ${esc(rack.code)}</h2>${tools}</div><div class="tiles">${tiles}</div>`;
  }

  function renderPallet() {
    $('detail').innerHTML = `<div class="dhead"><h2>Tarima ${esc(rack.code)}</h2></div>
      <div class="arts">${arts.length ? arts.map(artCard).join('') : '<p class="empty">Esta tarima está vacía.</p>'}</div>`;
  }

  function renderPanel() {
    const p = $('panel');
    const sl = mode === 'level' && slots.find((s) => eq(s.id, slot));
    if (sl) {
      const lv = curLevel();
      const a = artsOf(sl.id);
      p.innerHTML = `<h3>${esc(sl.full_code || `${rack.code}-${lv.level_code}-${sl.slot_code}`)}<small>Ubicación</small></h3>
        ${a.length ? a.map(artCard).join('') : '<p class="hint">Ubicación libre.</p>'}`;
      return;
    }
    if (mode === 'pallet') {
      p.innerHTML = `<h3>${esc(rack.code)}<small>Tarima</small></h3><div class="muted">${esc(rack.name)}</div>
        ${row('Artículos', arts.length)}${row('Unidades', arts.reduce((n, a) => n + qty(a), 0))}
        ${row('Llenado', Math.round(palletFill(arts) * 100) + ' %')}`;
      return;
    }
    const scope = mode === 'level' ? slotsOf(level) : slots;
    const used = scope.filter((s) => artsOf(s.id).length).length;
    p.innerHTML = `<h3>${mode === 'level' ? `Nivel ${esc(curLevel()?.level_code ?? '')}` : esc(rack.code)}<small>${mode === 'level' ? 'Nivel' : 'Estantería'}</small></h3>
      ${mode === 'rack' ? row('Niveles', levels.length) : ''}${row('Ubicaciones', scope.length)}${row('Ocupadas', used)}
      ${row('Ocupación', scope.length ? Math.round((used / scope.length) * 100) + ' %' : '—')}
      <p class="hint">${mode === 'level' ? 'Seleccione una ubicación para ver su contenido.' : 'Haga clic en un nivel para ver sus ubicaciones.'}</p>`;
  }

  // Botón «← volver» al inicio de cada vista: del nivel al rack, del rack/palet al plano
  function goBack() {
    if (mode === 'level') { mode = 'rack'; level = null; slot = null; render(); }
    else toPlan();
  }
  function addBack() {
    const head = $('detail').querySelector('.dhead');
    if (!head) return;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn'; b.dataset.d = 'back';
    b.textContent = mode === 'level' ? `← Estantería ${rack.code}` : `← ${floorName(rack.floor)}`;
    head.prepend(b);
  }

  function render() {
    crumbs();
    (mode === 'level' ? renderLevel : mode === 'pallet' ? renderPallet : renderRack)();
    addBack();
    renderPanel();
  }

  // ----- Altas y bajas (solo en modo edición) -----
  async function mutate(fn, okMsg) {
    if (busy) return;
    busy = true;
    setStatus('Guardando…');
    try {
      await fn();
      await loadDetail();
      render();
      setStatus('Guardado');
      if (okMsg) toast(okMsg);
    } catch (e) {
      setStatus('Error', true);
      toast('Error: ' + e.message, true);
    } finally {
      busy = false;
    }
  }

  async function addLevels(codes) {
    const have = new Set(levels.map((l) => String(l.level_code)));
    let order = Math.max(0, ...levels.map((l) => num(l.display_order, 0)));
    for (const c of codes) {
      if (have.has(String(c))) continue;
      await api.call('save-level', 'POST', { rack_id: rack.id, level_code: String(c), display_order: ++order });
    }
  }

  async function addSlots(codes) {
    const lv = curLevel();
    const mine = slotsOf(lv.id);
    const have = new Set(mine.map((s) => String(s.slot_code)));
    let order = Math.max(0, ...mine.map((s) => num(s.display_order, 0)));
    for (const c of codes) {
      if (have.has(String(c))) continue;
      await api.call('save-slot', 'POST', { level_id: lv.id, slot_code: String(c), display_order: ++order, status: 'free' });
    }
  }

  // delete + select: si las políticas RLS lo impiden, Supabase no da error pero borra 0 filas
  async function remove(table, col, val) {
    const { data, error } = await supabase.from(table).delete().eq(col, val).select();
    if (error) throw error;
    return data.length;
  }
  const NOPERM = 'No se pudo eliminar (revise las políticas RLS de Supabase)';

  function delLevel(id) {
    const l = levels.find((x) => eq(x.id, id));
    if (!l) return;
    if (arts.some((a) => eq(a.level_id, l.id))) return toast('Este nivel contiene artículos. Vacíelo antes de eliminarlo.', true);
    const sl = slotsOf(l.id);
    if (!confirm(`¿Eliminar el nivel ${l.level_code}${sl.length ? ` y sus ${sl.length} ubicación(es)` : ''}?`)) return;
    mutate(async () => {
      if (sl.length && (await remove('w_vuestock_slots', 'level_id', l.id)) < sl.length) throw new Error(NOPERM);
      if (!(await remove('w_vuestock_levels', 'id', l.id))) throw new Error(NOPERM);
    }, `Nivel ${l.level_code} eliminado`);
  }

  function delSlot(id) {
    const s = slots.find((x) => eq(x.id, id));
    if (!s) return;
    if (arts.some((a) => eq(a.slot_id, s.id))) return toast('Esta ubicación contiene artículos. Vacíela antes de eliminarla.', true);
    if (!confirm(`¿Eliminar la ubicación ${s.slot_code}?`)) return;
    if (eq(slot, s.id)) slot = null;
    mutate(async () => {
      if (!(await remove('w_vuestock_slots', 'id', s.id))) throw new Error(NOPERM);
    }, `Ubicación ${s.slot_code} eliminada`);
  }

  function editAction(a, id) {
    if (a === 'addLevel') return mutate(() => addLevels([nextCode(levels, 'level_code')]), 'Nivel añadido');
    if (a === 'autoLevels') return mutate(() => addLevels(steps(10, 5)), 'Niveles generados');
    if (a === 'addSlot') return mutate(() => addSlots(steps(nextCode(slotsOf(level), 'slot_code'), 1)), 'Ubicación añadida');
    if (a === 'genSlots') {
      const n = Math.min(50, Math.max(1, Math.round(num($('slotN').value, 5))));
      return mutate(() => addSlots(steps(nextCode(slotsOf(level), 'slot_code'), n)), `${n} ubicación(es) añadida(s)`);
    }
    if (a === 'autoSlots') return mutate(() => addSlots(steps(10, 10)), 'Ubicaciones generadas');
    if (a === 'delLevel') return delLevel(id);
    if (a === 'delSlot') return delSlot(id);
  }

  // ----- Eventos -----
  $('detail').addEventListener('click', (e) => {
    const t = e.target.closest('[data-d]');
    if (!t) return;
    const a = t.dataset.d, id = t.dataset.id;
    if (a === 'openLevel') { level = id; slot = null; mode = 'level'; render(); }
    else if (a === 'selSlot') { slot = id; render(); }
    else if (a === 'back') goBack();
    else if (S.edit) editAction(a, id);
  });

  $('panel').addEventListener('click', (e) => {
    if (!e.target.closest('[data-act="open"]') || S.view === 'detail') return;
    open(byId(S.sel));
  });

  svg.addEventListener('dblclick', (e) => {
    const g = e.target.closest('.rk');
    if (g && S.view !== 'detail') open(byId(g.dataset.id));
  });

  $('crumbs').addEventListener('click', (e) => {
    const nav = e.target.closest('[data-nav]')?.dataset.nav;
    if (!nav || S.view !== 'detail') return;
    if (nav === 'plan') toPlan();
    else { mode = 'rack'; level = null; slot = null; render(); }
  });

  // Cambiar de piso desde el detalle vuelve al plano de ese piso
  $('floors').addEventListener('click', (e) => {
    if (S.view === 'detail' && e.target.closest('[data-floor]')) toPlan();
  });

  $('btnMode').addEventListener('click', () => {
    if (S.view !== 'detail') return;
    $('btnAdd').hidden = true;
    render();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || S.view !== 'detail' || busy || $('stockDlg').open) return;
    if (mode === 'level') { mode = 'rack'; level = null; slot = null; render(); }
    else toPlan();
  });

  // ===== Etapa 3: localizar, buscar, ajustar stock =====
  // t = { rack_id, level_id, slot_id }  o  { rackCode, levelCode, slotCode }
  async function locate(t) {
    const r = t.rack_id ? byId(t.rack_id) : S.racks.find((x) => x.code === t.rackCode);
    if (!r) return toast('Ubicación no encontrada en el plano', true);
    rack = r; level = null; slot = null;
    S.floor = r.floor;
    S.sel = r.id;
    refresh(); // actualiza la pestaña del piso
    setStatus('Cargando…');
    try {
      await loadDetail();
    } catch (e) {
      setStatus('Error de carga', true);
      return toast('Error de carga: ' + e.message, true);
    }
    setStatus('');
    mode = r.type === 'pallet' ? 'pallet' : 'rack';
    if (mode === 'rack') {
      const lv = t.level_id ? levels.find((l) => eq(l.id, t.level_id))
        : t.levelCode ? levels.find((l) => String(l.level_code) === String(t.levelCode)) : null;
      if (lv) {
        level = lv.id;
        mode = 'level';
        const sl = t.slot_id ? slots.find((s) => eq(s.id, t.slot_id))
          : t.slotCode ? slotsOf(lv.id).find((s) => String(s.slot_code) === String(t.slotCode)) : null;
        if (sl) slot = sl.id;
      }
    }
    enter();
    document.querySelector('.tile.sel')?.scrollIntoView({ block: 'center' });
  }

  const ART_COLS = 'id, nom, numero, code_barre, stock_actuel, rack_id, level_id, slot_id, w_vuestock_slots(full_code)';

  async function findArticles(term) {
    const clean = term.replace(/[,()%*]/g, ' ').trim();
    if (!clean) return [];
    const { data, error } = await supabase.from('w_articles').select(ART_COLS).eq('actif', true)
      .or(`nom.ilike.%${clean}%,numero.ilike.%${clean}%,code_barre.ilike.%${clean}%`).limit(20);
    if (error) throw error;
    return data;
  }

  // Enlaces directos: ?rack=A&level=10&slot=20  o  ?articleId=…  o  ?articleName=…
  async function fromUrl(p) {
    try {
      if (p.get('rack')) return await locate({ rackCode: p.get('rack'), levelCode: p.get('level'), slotCode: p.get('slot') });
      const id = p.get('articleId'), name = p.get('articleName');
      if (!id && !name) return;
      let q = supabase.from('w_articles').select(ART_COLS).eq('actif', true);
      q = id ? q.eq('id', id) : q.eq('nom', name);
      const { data, error } = await q.limit(1);
      if (error) throw error;
      if (!data.length) return toast('Artículo no encontrado', true);
      pick(data[0]);
    } catch (e) {
      toast('Error: ' + e.message, true);
    }
  }

  function pick(h) {
    $('qres').hidden = true;
    if (!h) return;
    if (!h.rack_id) return toast('Este artículo no tiene ubicación en el almacén', true);
    locate(h);
  }

  // Buscador del encabezado
  const qIn = $('q'), qRes = $('qres');
  let hits = [], qTimer;
  const where = (h) => h.w_vuestock_slots?.full_code
    || (h.rack_id ? `${byId(h.rack_id)?.type === 'pallet' ? 'Tarima' : 'Estantería'} ${byId(h.rack_id)?.code ?? ''}` : 'Sin ubicación');

  async function runSearch() {
    const t = qIn.value.trim();
    if (t.length < 2) { hits = []; qRes.hidden = true; return; }
    try {
      hits = await findArticles(t);
    } catch (e) {
      return toast('Error de búsqueda: ' + e.message, true);
    }
    qRes.innerHTML = hits.length
      ? hits.map((h, i) => `<button data-hit="${i}"><b>${esc(h.nom)}</b><span>${esc(h.numero || h.code_barre || '')}</span><em>${esc(where(h))}</em></button>`).join('')
      : '<p>Ningún artículo encontrado</p>';
    qRes.hidden = false;
  }

  qIn.addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(runSearch, 250); });
  qIn.addEventListener('keydown', async (e) => {
    if (e.key === 'Enter') { e.preventDefault(); clearTimeout(qTimer); await runSearch(); pick(hits[0]); }
    else if (e.key === 'Escape') { e.stopPropagation(); qRes.hidden = true; }
  });
  qRes.addEventListener('click', (e) => {
    const b = e.target.closest('[data-hit]');
    if (b) pick(hits[Number(b.dataset.hit)]);
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) qRes.hidden = true; });

  // Ajuste de stock (inventario real) vía la función ajustar_stock
  let stkArt = null;
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-stk]');
    const a = b && arts.find((x) => eq(x.id, b.dataset.stk));
    if (a) openStock(a);
  });

  function openStock(a) {
    stkArt = a;
    const sl = slots.find((s) => eq(s.id, a.slot_id));
    $('stkName').textContent = a.nom;
    const ph = $('stkPhoto');
    ph.hidden = !a.photo_url;
    if (a.photo_url) ph.src = a.photo_url;
    $('stkInfo').innerHTML = row('Ubicación', esc(sl?.full_code || rack.code)) + row('Código de barras', esc(a.code_barre || '—'))
      + row('Stock actual', qty(a)) + row('Reservado', num(a.stock_reserve, 0)) + row('Mínimo', num(a.stock_minimum, 0));
    $('stkQty').value = qty(a);
    $('stockDlg').showModal();
  }

  const bump = (n) => { $('stkQty').value = Math.max(0, num($('stkQty').value, 0) + n); };
  $('stkMinus').onclick = () => bump(-1);
  $('stkPlus').onclick = () => bump(1);
  $('stkCancel').onclick = () => $('stockDlg').close();

  $('stockForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const raw = $('stkQty').value.trim();
    const n = Math.round(Number(raw));
    if (raw === '' || !Number.isFinite(n) || n < 0) return toast('Introduzca una cantidad válida (0 o más)', true);
    if (busy || !stkArt) return;
    busy = true;
    setStatus('Guardando…');
    try {
      const { error } = await supabase.rpc('ajustar_stock', {
        p_article_id: stkArt.id, p_nueva_cantidad: n, p_comentario: 'Ajuste de inventario desde VueStock',
      });
      if (error) throw error;
      $('stockDlg').close();
      await loadDetail();
      render();
      setStatus('Guardado');
      toast(`Stock de ${stkArt.nom}: ${n}`);
    } catch (err) {
      setStatus('Error', true);
      toast('Error: ' + err.message, true);
    } finally {
      busy = false;
    }
  });

  return { open, locate, fromUrl };
}