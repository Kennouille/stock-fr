import { supabase } from './supabaseClient.js';
import { initDetalle } from './vuestock_detalle.js';

// ===== Constantes et état =====
const CELL = 40; // 1 case = 40 px, comme dans l’ancienne version de VueStock.
const FLOORS = [{ id: 0, name: 'Rez-de-chaussée' }, { id: 1, name: 'Mezzanine' }];
const NS = 'http://www.w3.org/2000/svg';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (v, d) => (v === null || v === undefined || isNaN(Number(v)) ? d : Number(v));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const snap = (v) => Math.max(0, Math.round(v / CELL) * CELL);
const row = (k, v) => `<div class="row"><span>${k}</span><b>${v}</b></div>`;

const S = { racks: [], floor: 0, edit: false, sel: null };
const byId = (id) => S.racks.find((r) => String(r.id) === String(id));
const floorName = (id) => FLOORS.find((f) => f.id === id)?.name ?? `Étage ${id}`;

// ===== API du projet Supabase actuel =====
const api = {
  async call(action, method = 'GET', body = null, extra = '') {
    if (action === 'save-rack') {
      const payload = {
        rack_code: body.code || body.rack_code,
        display_name: body.name || body.display_name || `Étagère ${body.code || body.rack_code || ''}`,
        object_type: body.object_type || 'rack',
        floor_level: num(body.floor_level, 0),
        position_x: Math.round(num(body.position_x ?? body.x, CELL)),
        position_y: Math.round(num(body.position_y ?? body.y, CELL)),
        rotation: num(body.rotation, 0),
        width: num(body.width, 3),
        depth: num(body.depth, 2),
        color: body.color || '#2f6f8f',
      };
      if (body.qr_code !== undefined) payload.qr_code = body.qr_code || null;
      if (body.id) {
        const { data, error } = await supabase.from('w_vuestock_racks').update(payload).eq('id', body.id).select().single();
        if (error) throw error;
        return { success: true, data, operation: 'updated' };
      }
      const { data, error } = await supabase.from('w_vuestock_racks').insert(payload).select().single();
      if (error) throw error;
      return { success: true, data, operation: 'created' };
    }
    if (action === 'delete-rack') {
      const rackId = decodeURIComponent((extra.match(/rackId=([^&]+)/) || [])[1] || '');
      if (!rackId) throw new Error('L’identifiant de l’étagère est manquant.');
      const { data, error } = await supabase.from('w_vuestock_racks').delete().eq('id', rackId).select('id');
      if (error) throw error;
      if (!data?.length) throw new Error('Aucune étagère supprimée : vérifiez les autorisations Supabase (RLS).');
      return { success: true, data: data[0] };
    }
    throw new Error(`Action Supabase non prise en charge : ${action}`);
  },
  saveRack: (data) => api.call('save-rack', 'POST', data),
  deleteRack: (id) => api.call('delete-rack', 'DELETE', null, `&rackId=${encodeURIComponent(id)}`),
};

// Taux de remplissage d’une palette : stock ÷ capacité, additionné si plusieurs articles, plafonné à 100 %.
const fillOf = (list) => Math.min(1, list.reduce((n, a) => {
  const q = num(a.stock_actuel, 0), c = num(a.unidades_por_palet, 0);
  return n + (c > 0 ? q / c : q > 0 ? 1 : 0);
}, 0));

// Ligne de la base de données -> objet du plan (niveaux, emplacements et articles de l’étagère).
function toRack(row, lv = [], sl = [], ar = []) {
  const used = new Set(ar.map((a) => a.slot_id));
  const nUsed = sl.filter((s) => used.has(s.id)).length;
  const type = row.object_type || 'rack';
  const occ = type === 'pallet' ? fillOf(ar) : (sl.length ? nUsed / sl.length : 0);
  return {
    id: row.id, code: row.rack_code ?? row.code, name: row.display_name ?? row.name, type, qr: row.qr_code || '',
    floor: num(row.floor_level, 0), x: num(row.position_x, CELL), y: num(row.position_y, CELL),
    rot: num(row.rotation, 0), w: num(row.width, 3), d: num(row.depth, 2), color: row.color || '#2f6f8f',
    nLevels: lv.length, nSlots: sl.length, nUsed, nArts: ar.length, occ,
    nUnits: ar.reduce((n, a) => n + num(a.stock_actuel, 0), 0), cap: ar.length === 1 ? num(ar[0].unidades_por_palet, 0) : 0,
  };
}

async function loadRacks() {
  const [r, l, s, a] = await Promise.all([
    supabase.from('w_vuestock_racks').select('*').order('rack_code', { ascending: true }),
    supabase.from('w_vuestock_levels').select('*').order('display_order', { ascending: true }),
    supabase.from('w_vuestock_slots').select('*').order('display_order', { ascending: true }),
    supabase.from('w_articles').select('id, rack_id, level_id, slot_id, stock_actuel, unidades_por_palet').eq('actif', true),
  ]);
  for (const x of [r, l, s, a]) if (x.error) throw x.error;
  S.racks = r.data.map((row) => {
    const lv = l.data.filter((v) => v.rack_id === row.id);
    const ids = new Set(lv.map((v) => v.id));
    return toRack(row, lv, s.data.filter((v) => ids.has(v.level_id)), a.data.filter((v) => v.rack_id === row.id));
  });
}

// Toujours envoyer object_type et floor_level pour conserver le type et l’étage lors d’une mise à jour.
async function persist(r) {
  setStatus('Guardando…');
  try {
    await api.saveRack({
      id: r.id, code: r.code, name: r.name, object_type: r.type, floor_level: r.floor,
      position_x: r.x, position_y: r.y, rotation: r.rot, width: r.w, depth: r.d, color: r.color,
    });
    setStatus('Enregistré');
  } catch (e) {
    setStatus('Erreur lors de l’enregistrement', true);
    toast('Erreur lors de l’enregistrement : ' + e.message, true);
  }
}

// Code QR d’une étagère ou d’une palette (colonne qr_code). Avec update + select, si les politiques RLS
// l’interdisent, Supabase peut ne renvoyer aucune erreur tout en n’effectuant aucune modification : on vérifie donc data.length.
async function saveQr(r, qr) {
  if (qr === r.qr) return true;
  const { data, error } = await supabase.from('w_vuestock_racks').update({ qr_code: qr || null }).eq('id', r.id).select();
  if (error) { toast('Impossible d’enregistrer le code QR : ' + error.message, true); return false; }
  if (!data.length) { toast('Impossible d’enregistrer le code QR (vérifiez les règles RLS de w_vuestock_racks).', true); return false; }
  r.qr = qr;
  return true;
}

// ===== Notifications =====
let toastTimer;
function toast(msg, err = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast show' + (err ? ' err' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3000);
}
function setStatus(txt, err = false) {
  const s = $('status');
  s.textContent = txt;
  s.classList.toggle('err', err);
}

// ===== Dessin du plan =====
const svg = $('plan');
const svgEl = (tag, attrs, parent) => {
  const e = document.createElementNS(NS, tag);
  for (const k in attrs) e.setAttribute(k, attrs[k]);
  parent?.append(e);
  return e;
};
const gOf = (id) => svg.querySelector(`.rk[data-id="${id}"]`);
const tf = (r) => `translate(${r.x} ${r.y}) rotate(${r.rot} ${(r.w * CELL) / 2} ${(r.d * CELL) / 2})`;

function drawPlan() {
  svg.replaceChildren();
  const list = S.racks.filter((r) => r.floor === S.floor);
  const W = Math.max(1600, ...list.map((r) => r.x + r.w * CELL + 200));
  const H = Math.max(1000, ...list.map((r) => r.y + r.d * CELL + 200));
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);

  const pat = svgEl('pattern', { id: 'grid', width: CELL, height: CELL, patternUnits: 'userSpaceOnUse' }, svgEl('defs', {}, svg));
  svgEl('path', { d: `M${CELL} 0H0V${CELL}`, class: 'grid-line' }, pat);
  svgEl('rect', { width: W, height: H, fill: 'url(#grid)' }, svg);

  for (const r of list) {
    const pw = r.w * CELL, ph = r.d * CELL;
    const g = svgEl('g', {
      class: 'rk' + (r.type === 'pallet' ? ' pallet' : '') + (r.id === S.sel ? ' sel' : ''),
      'data-id': r.id, transform: tf(r),
    }, svg);
    svgEl('rect', { class: 'body', width: pw, height: ph, rx: r.type === 'pallet' ? 5 : 2, fill: r.color, stroke: r.color }, g);
    svgEl('rect', { class: 'occ', y: ph - 8, width: pw * r.occ, height: 8, fill: r.color }, g);
    const un = `rotate(${-r.rot} ${pw / 2} ${ph / 2})`; // le texte reste toujours à l’horizontale
    svgEl('text', { class: 'code', x: pw / 2, y: ph / 2 - 2, transform: un }, g).textContent = r.code;
    svgEl('text', { class: 'pct', x: pw / 2, y: ph / 2 + 16, transform: un }, g).textContent = Math.round(r.occ * 100) + ' %';
  }
}

function renderTabs() {
  $('floors').innerHTML = FLOORS.map((f) =>
    `<button class="tab${f.id === S.floor ? ' on' : ''}" data-floor="${f.id}">${f.name}<span class="badge">${S.racks.filter((r) => r.floor === f.id).length}</span></button>`
  ).join('');
}

function renderCrumbs() {
  if (S.view === 'detail') return;
  const r = byId(S.sel);
  $('crumbs').innerHTML = `Plano › <b>${floorName(S.floor)}</b>` + (r ? ` › <b>${esc(r.code)}</b>` : '');
}

function renderPanel() {
  if (S.view === 'detail') return;
  const p = $('panel');
  const r = byId(S.sel);
  if (!r) {
    const list = S.racks.filter((x) => x.floor === S.floor);
    const racks = list.filter((x) => x.type !== 'pallet');
    const sum = (k) => list.reduce((a, x) => a + x[k], 0);
    const slots = sum('nSlots');
    p.innerHTML = `<h3>${floorName(S.floor)}</h3>
      ${row('Étagères', racks.length)}${row('Palettes', list.length - racks.length)}
      ${row('Niveaux', sum('nLevels'))}${row('Emplacements', slots)}
      ${row('Occupation', slots ? Math.round((sum('nUsed') / slots) * 100) + ' %' : '—')}
      <p class="hint">${S.edit ? 'Faites glisser un élément pour le déplacer.' : 'Sélectionnez une étagère ou une palette.'}</p>`;
    return;
  }
  const isP = r.type === 'pallet';
  let html = `<h3>${esc(r.code)}<small>${isP ? 'Palette' : 'Étagère'}</small></h3>
    <div class="muted">${esc(r.name)}</div>
    ${isP ? row('Articles', r.nArts) + row('Unités', r.cap ? `${r.nUnits} / ${r.cap}` : r.nUnits) : row('Niveaux', r.nLevels) + row('Emplacements', `${r.nUsed} / ${r.nSlots}`)}
    ${row('Occupation', Math.round(r.occ * 100) + ' %')}
    ${r.qr ? row('Code QR', esc(r.qr)) : ''}
    <button class="btn primary block" data-act="open">Ouvrir</button>`;
  if (S.edit) {
    html += `<hr>
      <label>Nom<input id="fName" value="${esc(r.name)}"></label>
      <label>Code QR<span class="qrrow"><input id="fQr" value="${esc(r.qr)}" placeholder="Scannez ou saisissez le code"><button class="btn" type="button" data-act="scanqr" title="Scanner avec la caméra"><i class="fas fa-camera"></i></button><button class="btn" type="button" data-act="genqr">Générer</button></span></label>
      <div class="two">
        <label>Largeur<input id="fW" type="number" min="1" max="20" value="${r.w}"></label>
        <label>Profondeur<input id="fD" type="number" min="1" max="20" value="${r.d}"></label>
      </div>
      <div class="two">
        <label>Étage<select id="fFloor">${FLOORS.map((f) => `<option value="${f.id}"${f.id === r.floor ? ' selected' : ''}>${f.name}</option>`).join('')}</select></label>
        <label>Color<input id="fColor" type="color" value="${esc(r.color)}"></label>
      </div>
      <div class="two"><button class="btn" data-act="rotate">Tourner de 90°</button><button class="btn" data-act="apply">Aplicar</button></div>
      <button class="btn danger block" data-act="delete">Supprimer</button>`;
  }
  p.innerHTML = html;
}

function refresh() {
  drawPlan();
  renderTabs();
  renderCrumbs();
  renderPanel();
}

function select(id) {
  S.sel = id;
  svg.querySelectorAll('.rk').forEach((g) => g.classList.toggle('sel', g.dataset.id === String(id)));
  renderCrumbs();
  renderPanel();
}

// ===== Déplacement par glisser-déposer (mode modification uniquement) =====
let drag = null;
const toSvg = (e) => new DOMPoint(e.clientX, e.clientY).matrixTransform(svg.getScreenCTM().inverse());

svg.addEventListener('pointerdown', (e) => {
  const g = e.target.closest('.rk');
  if (!g) return select(null);
  const r = byId(g.dataset.id);
  select(r.id);
  if (!S.edit) return;
  const p = toSvg(e);
  drag = { r, dx: p.x - r.x, dy: p.y - r.y, moved: false };
  svg.setPointerCapture(e.pointerId);
});
svg.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = toSvg(e);
  drag.r.x = snap(p.x - drag.dx);
  drag.r.y = snap(p.y - drag.dy);
  drag.moved = true;
  gOf(drag.r.id)?.setAttribute('transform', tf(drag.r));
});
const endDrag = async () => {
  if (!drag) return;
  const { r, moved } = drag;
  drag = null;
  if (moved) await persist(r);
};
svg.addEventListener('pointerup', endDrag);
svg.addEventListener('pointercancel', endDrag);

// ===== Panneau : rotation, application, suppression =====
$('panel').addEventListener('click', async (e) => {
  const act = e.target.closest('[data-act]')?.dataset.act;
  const r = byId(S.sel);
  if (!act || !r) return;

  if (act === 'genqr') $('fQr').value = 'VS-' + r.code;

  if (act === 'scanqr') {
    openQrScanner((code) => {
      if (code == null) return; // l’utilisateur a annulé
      const input = $('fQr');
      if (input) {
        input.value = code;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      toast(`Code QR scanné : ${code}`);
    });
    return; // ne pas continuer vers rotate/apply/delete
  }

  if (act === 'rotate') {
    r.rot = (r.rot + 90) % 360;
    gOf(r.id)?.setAttribute('transform', tf(r));
    drawPlan();
    select(r.id);
    await persist(r);
  }

  if (act === 'apply') {
    const qr = $('fQr').value.trim();
    const clash = qr && S.racks.find((x) => x !== r && x.qr === qr);
    if (clash) return toast(`Ce code QR est déjà associé à ${clash.code}`, true);
    r.name = $('fName').value.trim() || r.name;
    r.w = clamp(Math.round(num($('fW').value, r.w)), 1, 20);
    r.d = clamp(Math.round(num($('fD').value, r.d)), 1, 20);
    r.color = $('fColor').value;
    r.floor = Number($('fFloor').value);
    await persist(r);
    await saveQr(r, qr);
    if (r.floor !== S.floor) S.sel = null;
    refresh();
    if (S.sel) select(S.sel);
  }

  if (act === 'delete') {
    const extra = r.nLevels ? ` Elle contient ${r.nLevels} niveau(x).` : '';
    if (!confirm(`Supprimer ${r.code} ?${extra}`)) return;
    try {
      await api.deleteRack(r.id);
      S.racks = S.racks.filter((x) => x !== r);
      S.sel = null;
      refresh();
      toast(`${r.code} supprimé`);
    } catch (err) {
      toast('Erreur lors de la suppression : ' + err.message, true);
    }
  }
});

// ===== Onglets d’étage et mode modification =====
$('floors').addEventListener('click', (e) => {
  const b = e.target.closest('[data-floor]');
  if (!b) return;
  S.floor = Number(b.dataset.floor);
  S.sel = null;
  refresh();
});

$('btnMode').onclick = () => {
  S.edit = !S.edit;
  document.body.classList.toggle('editing', S.edit);
  $('btnMode').textContent = S.edit ? 'Terminer la modification' : 'Editar';
  $('btnAdd').hidden = !S.edit;
  renderPanel();
};

document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('dlg').open) select(null); });

// ===== Ajouter une étagère ou une palette =====
function freeSpot(floor, w, d) {
  const hit = (x, y) => S.racks.some((r) => r.floor === floor
    && x < r.x + r.w * CELL && x + w * CELL > r.x && y < r.y + r.d * CELL && y + d * CELL > r.y);
  for (let y = CELL; y < 1000; y += CELL) for (let x = CELL; x < 1600; x += CELL) if (!hit(x, y)) return { x, y };
  return { x: CELL, y: CELL };
}

$('btnAdd').onclick = () => { $('aFloor').value = S.floor; $('dlg').showModal(); };
$('btnCancel').onclick = () => $('dlg').close();

$('addForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.target;
  const v = Object.fromEntries(new FormData(f));
  const code = v.code.trim();
  const qr = (v.qr || '').trim();
  const floor = Number(v.floor);
  const w = clamp(Math.round(num(v.width, 3)), 1, 20);
  const d = clamp(Math.round(num(v.depth, 2)), 1, 20);
  if (S.racks.some((r) => r.code === code)) return toast(`Un élément portant le code ${code} existe déjà.`, true);
  if (qr && S.racks.some((r) => r.qr === qr)) return toast('Ce code QR est déjà utilisé.', true);

  const { x, y } = freeSpot(floor, w, d);
  setStatus('Création…');
  try {
    const res = await api.saveRack({
      object_type: v.type, floor_level: floor, code,
      name: v.name.trim() || `${v.type === 'pallet' ? 'Palette' : 'Étagère'} ${code}`,
      position_x: x, position_y: y, rotation: 0, width: w, depth: d, color: v.color,
    });
    const r = toRack(res.data);
    S.racks.push(r);
    const qrOk = await saveQr(r, qr);
    S.floor = r.floor;
    $('dlg').close();
    f.reset();
    refresh();
    select(r.id);
    setStatus('Enregistré');
    toast(qrOk ? `${code} créé` : `${code} créé, mais sans code QR`, !qrOk);
  } catch (err) {
    setStatus('Erreur', true);
    toast('Erreur lors de la création : ' + err.message, true);
  }
});

// ===== Lecteur de codes QR (caméra) =====
// Ouvre une fenêtre avec la caméra arrière, détecte un code QR via jsQR et
// transmet le texte détecté à la fonction de rappel. Renvoie null si l’utilisateur annule.
function openQrScanner(onDetected) {
  if (typeof jsQR === 'undefined') {
    toast("La bibliothèque de lecture QR n’a pas été chargée.", true);
    return;
  }

  const overlay = document.createElement('div');
  overlay.style.cssText = `
    position: fixed; inset: 0; background: rgba(0,0,0,0.85);
    display: flex; align-items: center; justify-content: center;
    z-index: 10000; padding: 20px;
  `;
  overlay.innerHTML = `
    <div style="background:#fff;border-radius:10px;max-width:520px;width:100%;overflow:hidden;box-shadow:0 10px 40px rgba(0,0,0,.5);">
      <div style="padding:14px 18px;border-bottom:1px solid #eee;display:flex;justify-content:space-between;align-items:center;">
        <h3 style="margin:0;font-size:16px;"><i class="fas fa-qrcode"></i> Scanner un code QR</h3>
        <button class="qr-close" style="background:none;border:none;font-size:22px;cursor:pointer;line-height:1;">&times;</button>
      </div>
      <div style="padding:14px 18px;">
        <div id="qrPlaceholder" style="text-align:center;color:#888;padding:24px 0;">
          <i class="fas fa-camera fa-2x"></i>
          <p style="margin:8px 0 0;">Activation de la caméra…</p>
        </div>
        <video id="qrVideo" autoplay playsinline muted style="display:none;width:100%;border-radius:8px;background:#000;"></video>
        <p id="qrStatus" style="font-size:12px;color:#666;margin:10px 0 0;min-height:16px;"></p>
      </div>
      <div style="padding:12px 18px;border-top:1px solid #eee;text-align:right;">
        <button class="qr-close btn" type="button">Annuler</button>
      </div>
    </div>
  `;
  document.body.appendChild(overlay);

  const video = overlay.querySelector('#qrVideo');
  const placeholder = overlay.querySelector('#qrPlaceholder');
  const status = overlay.querySelector('#qrStatus');

  let stream = null;
  let rafId = null;
  let detected = false;

  const cleanup = () => {
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    if (stream) {
      stream.getTracks().forEach(t => t.stop());
      stream = null;
    }
    if (video) video.srcObject = null;
    overlay.remove();
  };

  overlay.querySelectorAll('.qr-close').forEach(btn => {
    btn.addEventListener('click', () => { cleanup(); onDetected(null); });
  });

  (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      video.srcObject = stream;
      video.style.display = 'block';
      placeholder.style.display = 'none';
      status.textContent = 'Centrez le code QR dans le cadre…';

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });

      const tick = () => {
        if (detected) return;
        if (video.readyState === video.HAVE_ENOUGH_DATA) {
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const qr = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (qr && qr.data) {
            detected = true;
            status.textContent = `✅ Code détecté : ${qr.data}`;
            const code = qr.data;
            cleanup();
            onDetected(code);
            return;
          }
        }
        rafId = requestAnimationFrame(tick);
      };
      rafId = requestAnimationFrame(tick);

    } catch (err) {
      console.error('Erreur du lecteur QR :', err);
      placeholder.innerHTML = `
        <i class="fas fa-video-slash fa-2x"></i>
        <p style="margin:8px 0 0;">Caméra indisponible</p>
        <p style="margin:4px 0 0;font-size:12px;">${esc(err.message || 'Autorisation refusée')}</p>
      `;
      status.textContent = 'Saisissez le code manuellement dans le champ.';
    }
  })();
}

const D = initDetalle({ S, $, esc, row, num, toast, setStatus, byId, floorName, supabase, api, loadRacks, refresh, select });

// ===== Initialisation =====
(async () => {
  setStatus('Chargement…');
  try {
    await loadRacks();
  } catch (e) {
    setStatus('Erreur de chargement', true);
    toast('Erreur de chargement : ' + e.message, true);
    return;
  }
  refresh();
  setStatus('');
  // Liens directs : ?rack=A&level=10&slot=20, ?articleId=… ou ?articleName=…
  D.fromUrl(new URLSearchParams(location.search));
})();
