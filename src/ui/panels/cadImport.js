// Chassis ▸ Import CAD: bring a SolidWorks (or other CAD) frame in as an
// editable tube frame, with the original geometry kept as a reference overlay.
import { h, icon, toast, modal, pickFile } from '../dom.js';
import { numField, selectField, row, section, kv } from '../fields.js';
import { readCadFile, suggestOptions, analyzeImport, applyImport, forwardChoices, CadImportError, ACCEPT } from '../../systems/cadImport.js';
import { fmtLen } from '../../core/units.js';

/** One import at a time; raw meshes stay in memory, never in the saved project. */
export const session = { raw: null, opts: null, result: null, status: '', busy: false, error: null, errorKind: null };

const AXIS_LABEL = { '+x': '+X', '-x': '−X', '+y': '+Y', '-y': '−Y', '+z': '+Z', '-z': '−Z' };

export function showNativeHelp(ext) {
  modal({
    title: `Export the ${ext.toUpperCase()} from SolidWorks first`,
    body: h('div', { class: 'stack' },
      h('p', {}, 'Only SolidWorks can open its own part and assembly files. Export a STEP copy instead:'),
      h('ol', { class: 'steps' },
        h('li', {}, 'In SolidWorks, open the frame and choose File, then Save As.'),
        h('li', {}, 'Set the type to STEP AP214 and save.'),
        h('li', {}, 'Choose that .step file here, or drop it on the 3D view.')),
      h('p', { class: 'muted' }, 'Weldment frames convert best, because each tube is its own body.')),
    actions: [{ label: 'Got it', primary: true }],
  });
}

function recompute(ctx) {
  try {
    session.result = analyzeImport(session.raw, session.opts);
    session.error = null;
  } catch (e) {
    console.error(e);
    session.result = null;
    session.error = e.message;
  }
  ctx.cadView.showSession(session.result);
  ctx.rerender();
}

export async function startImport(ctx, file) {
  if (!file) return;
  const { store } = ctx;
  if (store.ui.tab !== 'chassis' || store.ui.chassisMode !== 'import') store.setUI({ tab: 'chassis', chassisMode: 'import' });
  session.busy = true; session.error = null; session.errorKind = null; session.raw = null; session.result = null;
  ctx.cadView.showSession(null);
  ctx.rerender();
  try {
    const raw = await readCadFile(file, (s) => { session.status = s; ctx.rerender(); });
    session.raw = raw;
    session.opts = suggestOptions(raw);
    session.busy = false;
    recompute(ctx);
    const r = session.result?.report;
    if (r) toast(`Found ${r.tubes} tubes. Check the preview, then import`, 'ok', 4200);
    fitPreview(ctx);
  } catch (e) {
    session.busy = false;
    if (e instanceof CadImportError && e.kind === 'native') { showNativeHelp(file.name.split('.').pop()); session.error = null; }
    else { console.error(e); session.error = e.message || String(e); session.errorKind = e.kind || null; }
    ctx.rerender();
  }
}

function fitPreview(ctx) {
  const box = ctx.cadView.bounds();
  if (box) ctx.vp.view('iso', box);
}

function commit(ctx) {
  const { store } = ctx;
  const res = session.result;
  if (!res?.frame.members.length) return;
  const name = session.raw.name;
  store.commit(`Import chassis from ${name}`, (st) => applyImport(st, res, session.opts, name));
  ctx.cadView.keepReference();
  const n = res.frame.members.length;
  session.raw = null; session.result = null;
  store.setUI({ chassisMode: 'stress', selection: null });
  toast(`Imported ${n} tubes. Set the roll hoop and side impact roles, then run the stress test`, 'ok', 6000);
}

function cancel(ctx) {
  session.raw = null; session.result = null; session.error = null;
  ctx.cadView.showSession(null);
  ctx.rerender();
}

function intro(ctx) {
  const drop = h('div', { class: 'dropzone', tabindex: '0', role: 'button', 'aria-label': 'Choose a CAD file' },
    icon('upload', 22),
    h('span', { class: 'dz-title' }, 'Choose a CAD file'),
    h('span', { class: 'muted' }, 'or drop it here'));
  const choose = async () => startImport(ctx, await pickFile(ACCEPT));
  drop.addEventListener('click', choose);
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); startImport(ctx, e.dataTransfer.files?.[0]); });
  return h('div', { class: 'stack-lg' },
    h('div', { class: 'stack' },
      drop,
      session.busy ? h('p', { class: 'note', role: 'status' }, session.status || 'Reading…') : null,
      session.error ? h('div', { class: 'note bad', role: 'alert' }, h('p', {}, session.error),
        session.errorKind === 'reader' ? h('button', { class: 'btn tiny', type: 'button', onclick: () => location.reload() }, 'Reload page') : null) : null,
      h('p', { class: 'muted' }, 'STEP works best. IGES, STL, OBJ and CSV also open.')),
    section('From SolidWorks', h('ol', { class: 'steps' },
      h('li', {}, 'Choose File, then Save As.'),
      h('li', {}, 'Set the type to STEP AP214.'),
      h('li', {}, 'Open that file here.')), { fixed: true }));
}

function options(ctx) {
  const o = session.opts, raw = session.raw, res = session.result;
  const set = (patch) => { Object.assign(session.opts, patch); recompute(ctx); };
  const r = res?.report;
  const sizes = res ? Object.entries(res.sizes).sort((a, b) => b[1] - a[1]) : [];
  const clr = res ? res.bends.map((b) => b.clr).filter((c) => c > 0) : [];
  const clrText = clr.length ? `${Math.max(...clr) - Math.min(...clr) > 0.06 ? `${fmtLen(Math.min(...clr), { precision: 1, unit: false })} to ` : ''}${fmtLen(Math.max(...clr), { precision: 1 })}` : '';
  return h('div', { class: 'stack-lg' },
    section(raw.name, h('div', { class: 'stack' },
      session.error ? h('p', { class: 'note bad' }, session.error) : null,
      r ? kv([
        ['Tubes found', `${r.tubes} of ${r.bodies}`, r.tubes ? '' : 'bad'],
        r.bent ? ['Bent tubes', `${r.bent}, ${r.bends} bend${r.bends === 1 ? '' : 's'}`] : null,
        clrText ? ['Bend radius', clrText] : null,
        ['Joints', String(r.joints)],
        ['Tubes after splitting', String(r.members)],
        r.healed ? ['Offset welds joined', String(r.healed)] : null,
        r.freeEnds ? ['Loose tube ends', String(r.freeEnds), r.freeEnds > 4 ? 'warn' : ''] : null,
        r.other ? ['Not tubes', String(r.other), 'warn'] : null,
        r.wallAssumed ? ['Wall assumed', `${r.wallAssumed} at ${fmtLen(o.defaultWall)}`, 'warn'] : null,
        ...sizes.map(([k, n]) => [k, `${n} tube${n === 1 ? '' : 's'}`]),
      ]) : null,
      h('p', { class: 'muted' }, 'Blue tubes convert. Orange bodies stay as a reference only.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', type: 'button', disabled: !r?.members, onclick: () => commit(ctx) }, `Import ${r?.members || 0} tubes`),
        h('button', { class: 'btn', type: 'button', onclick: () => cancel(ctx) }, 'Cancel'))), { fixed: true }),
    section('Direction', h('div', { class: 'stack' },
      h('p', { class: 'muted' }, 'The nose should point at the X label.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn', type: 'button', onclick: () => set({ forward: o.forward[0] === '+' ? `-${o.forward[1]}` : `+${o.forward[1]}` }) }, 'Flip front to back'),
        h('button', { class: 'btn', type: 'button', onclick: () => { const ch = forwardChoices(o.up); set({ forward: ch[(ch.indexOf(o.forward) + 2) % ch.length] }); } }, 'Turn 90°')),
      raw.unitsFixed ? null : row('File units', selectField({ id: 'cad-units', value: o.units, options: [{ value: 'in', label: 'Inches' }, { value: 'mm', label: 'Millimeters' }, { value: 'cm', label: 'Centimeters' }, { value: 'm', label: 'Meters' }], onChange: (v) => set({ units: v }) }))), { fixed: true }),
    section('More options', h('div', { class: 'stack' },
      row('Import as', selectField({ id: 'cad-mode', value: o.mode, options: [{ value: 'replace', label: 'Replace frame' }, { value: 'add', label: 'Add to frame' }], onChange: (v) => set({ mode: v }) })),
      row('Up in the file', selectField({ id: 'cad-up', value: o.up, options: ['+y', '+z', '-y', '-z', '+x'].map((v) => ({ value: v, label: `${AXIS_LABEL[v]}${v === '+y' ? ' (SolidWorks)' : ''}` })), onChange: (v) => set({ up: v, forward: forwardChoices(v)[0] }) })),
      row('Front in the file', selectField({ id: 'cad-fwd', value: o.forward, options: forwardChoices(o.up).map((v) => ({ value: v, label: AXIS_LABEL[v] })), onChange: (v) => set({ forward: v }) })),
      row('Position', selectField({ id: 'cad-place', value: o.placement, options: [{ value: 'auto', label: 'Center on the car' }, { value: 'keep', label: 'Keep CAD origin' }], onChange: (v) => set({ placement: v }) })),
      o.placement === 'auto' ? [
        row('Rear of frame at', numField({ id: 'cad-rear', value: o.rearX, step: 1, onCommit: (v) => set({ rearX: v }) })),
        row('Ground clearance', numField({ id: 'cad-ground', value: o.ground, step: 0.25, onCommit: (v) => set({ ground: v }) }))] : null,
      row('Joint tolerance', numField({ id: 'cad-tol', value: o.jointTol, step: 0.125, onCommit: (v) => set({ jointTol: Math.max(0.05, v) }) }), { tip: 'How far apart tube ends can be and still count as one joint' }),
      row('Wall if missing', numField({ id: 'cad-wall', value: o.defaultWall, step: 0.005, onCommit: (v) => set({ defaultWall: v }) }), { tip: 'Used when the file has no inner wall' }),
    ), { id: 'cad-more', open: false }));
}

export function renderCadImport(ctx) {
  return session.raw ? options(ctx) : intro(ctx);
}
