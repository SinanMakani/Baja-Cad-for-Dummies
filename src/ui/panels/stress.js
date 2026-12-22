// Chassis ▸ Stress tests: run Baja impact cases on the frame, view results,
// add custom impact points, and unlock integration when the frame passes.
import { h, icon, iconBtn, toast } from '../dom.js';
import { numField, selectField, checkField, row, section, kv } from '../fields.js';
import { CASES, DIRECTIONS, allCases, runStressTests, summarize, lastResults, stressStatus, chassisHash, gateLocked } from '../../systems/stresstest.js';
import { roleInfo } from '../../catalog/materials.js';
import { fmtLen, fmtNum, fmtWeight } from '../../core/units.js';
import { nextId } from '../../core/store.js';

const ksi = (psi) => `${fmtNum(psi / 1000, 1)} ksi`;
const fosText = (v) => (Number.isFinite(v) ? fmtNum(v, 2) : '∞');

export function runAndRecord(ctx, { quiet = false } = {}) {
  const { store } = ctx;
  const wasLocked = gateLocked(store.state);
  const run = runStressTests(store.state);
  const summary = summarize(run);
  store.apply('Stress test', (st) => {
    st.stress.last = summary;
    if (run.pass) st.workflow = { ...(st.workflow || {}), unlocked: true };
  });
  const worst = run.cases.filter((c) => c.ok).sort((a, b) => a.minFos - b.minFos)[0];
  const firstFail = run.cases.find((c) => !c.pass);
  store.setUI({ stressView: { ...store.ui.stressView, on: true, caseKey: (firstFail || worst || run.cases[0])?.key ?? null } });
  if (!quiet) {
    const fails = run.cases.filter((c) => !c.pass).length;
    if (!run.cases.length) toast('Turn on at least one load case', 'warn');
    else if (run.pass) toast(wasLocked ? `All ${run.cases.length} cases pass. The other subsystems are unlocked` : `All ${run.cases.length} cases pass`, 'ok', 4200);
    else toast(`${fails} of ${run.cases.length} cases fail. The red tubes need attention`, 'bad', 4200);
  }
  return run;
}

function statusCard(ctx) {
  const { store } = ctx;
  const st = store.state;
  const status = stressStatus(st);
  const last = st.stress.last;
  const locked = gateLocked(st);
  const fails = last ? last.cases.filter((c) => !c.pass) : [];
  const worst = last ? last.cases.filter((c) => c.ok).sort((a, b) => a.minFos - b.minFos)[0] : null;
  const n = last?.cases.length, left = status !== 'stale' ? last?.left || [] : [];
  const [title, detail] = {
    none: ['Not tested yet', 'Checks this frame against Baja impacts and rollovers.'],
    stale: ['Frame changed since the last test', 'Run it again to check the current frame.'],
    pass: [`Passes all ${n} cases`, worst ? `Lowest safety factor: ${fmtNum(worst.minFos, 2)} in ${worst.name}` : ''],
    fail: [`Fails ${fails.length} of ${n} cases`, 'Pick a failed case below to see its weak tubes in red.'],
  }[status];
  return h('div', { class: `status ${status}` },
    h('h3', {}, icon(status === 'pass' ? 'check' : status === 'none' ? 'target' : 'warn', 18), title),
    detail ? h('p', {}, detail) : null,
    locked ? h('p', {}, 'The other subsystems unlock when every case passes.') : null,
    left.length ? h('p', {}, `Left out, because ${left.length === 1 ? 'it isn\'t' : 'they aren\'t'} joined to the frame: ${left.slice(0, 6).join(', ')}${left.length > 6 ? '…' : ''}.`) : null,
    h('button', { class: 'btn primary', type: 'button', disabled: !Object.keys(st.chassis.members).length, onclick: () => runAndRecord(ctx) }, status === 'none' ? 'Run stress test' : 'Run again'));
}

function casesSection(ctx) {
  const { store } = ctx;
  const st = store.state;
  const run = lastResults(chassisHash(st));
  const view = store.ui.stressView;
  const setCase = (key, patch) => store.commit('Load case', (s) => { s.stress.cases[key] = { ...s.stress.cases[key], ...patch }; });
  const setCustom = (id, patch) => store.commit('Custom impact', (s) => { const c = s.stress.custom.find((x) => x.id === id); Object.assign(c, patch); });
  const rows = allCases(st).map(({ def, cfg, enabled }) => {
    const res = run?.cases.find((c) => c.key === def.key);
    const sel = view.caseKey === def.key;
    const load = def.kind === 'torsion'
      ? numField({ id: `case-${def.key}-t`, value: cfg.torque ?? def.torque, kind: 'num', unit: 'lb·ft', step: 100, onCommit: (v) => setCase(def.key, { torque: v }) })
      : numField({ id: `case-${def.key}-g`, value: cfg.g ?? def.g, kind: 'num', unit: 'g', step: 0.5, onCommit: (v) => (def.custom ? setCustom(def.key, { g: v }) : setCase(def.key, { g: v })) });
    load.querySelector('input')?.setAttribute('aria-label', `${def.name} load`);
    const ok = res?.ok && res.pass;
    return h('li', { class: `case ${sel && res ? 'sel' : ''}` },
      h('input', { type: 'checkbox', id: `case-${def.key}-on`, checked: enabled, 'aria-label': `Run ${def.name}`, onchange: (e) => (def.custom ? setCustom(def.key, { enabled: e.target.checked }) : setCase(def.key, { enabled: e.target.checked })) }),
      h('button', { class: 'case-name', type: 'button', 'data-tip': def.blurb, disabled: !res, 'aria-pressed': String(!!(sel && res)), onclick: () => store.setUI({ stressView: { ...view, on: true, caseKey: def.key } }) },
        def.name,
        res ? h('span', { class: `sub ${ok ? 'ok' : 'bad'}` }, !res.ok ? 'Could not run' : `${fosText(res.minFos)} ${ok ? 'pass' : 'fail'}`) : null),
      load,
      def.custom ? iconBtn('trash', `Remove ${def.name}`, () => store.commit('Remove custom impact', (s) => { s.stress.custom = s.stress.custom.filter((c) => c.id !== def.key); }), { cls: 'small' }) : null);
  });

  // custom impact at the current selection
  const sel = store.ui.selection;
  const target = sel?.kind === 'node' && st.chassis.nodes[sel.id] ? { kind: 'node', id: sel.id }
    : sel?.kind === 'member' && st.chassis.members[sel.id] && !sel.ids ? { kind: 'member', id: sel.id } : null;
  const draft = (store.ui.impactDraft ??= { dir: 'front', g: 4 });
  const addCustom = section('Add an impact', h('div', { class: 'stack' },
    h('p', { class: 'muted' }, target ? `Hits ${target.kind === 'node' ? 'joint' : 'the middle of tube'} ${target.id}.` : 'Click a joint or tube in the 3D view first.'),
    row('From', selectField({ id: 'imp-dir', value: draft.dir, options: DIRECTIONS.map((d) => ({ value: d.key, label: d.label })), onChange: (v) => { draft.dir = v; } })),
    row('Load', numField({ id: 'imp-g', value: draft.g, kind: 'num', unit: 'g', step: 0.5, onCommit: (v) => { draft.g = v; } })),
    h('button', { class: 'btn', type: 'button', disabled: !target, onclick: () => {
      const d = DIRECTIONS.find((x) => x.key === draft.dir);
      store.commit('Add custom impact', (s) => {
        s.stress.custom.push({ id: nextId(s, 'IMP'), name: `Impact at ${target.id} · ${d.label.replace(/ \(.*\)/, '').toLowerCase()}`, target, dir: d.dir, g: draft.g, enabled: true });
      });
      toast('Impact added. Run the test to see it', 'ok');
    } }, 'Add impact')), { id: 'st-add', open: false });

  return [section('Load cases', h('ul', { class: 'cases' }, rows), { fixed: true }), addCustom];
}

function resultsSection(ctx) {
  const { store, interaction } = ctx;
  const st = store.state;
  const run = lastResults(chassisHash(st));
  if (!run) return null;
  const view = store.ui.stressView;
  const c = run.cases.find((x) => x.key === view.caseKey) || run.cases[0];
  if (!c) return null;
  const select = (id) => { store.select({ kind: 'member', id }); interaction.focusSelection(); };
  const link = (id) => (id ? h('button', { class: 'link', type: 'button', onclick: () => select(id) }, id) : '—');
  if (!c.ok) return section(c.name, h('p', { class: 'note bad' }, c.error), { fixed: true });
  const worst = Object.entries(c.res.members).sort((a, b) => a[1].fos - b[1].fos).slice(0, 6);
  const settings = run.settings;
  const scale = view.scale ?? 1;
  const slider = h('input', { type: 'range', class: 'range', id: 'st-scale', min: 0, max: 3, step: 0.1, value: scale, 'aria-label': 'Deformation exaggeration' });
  slider.addEventListener('input', () => { store.ui.stressView = { ...store.ui.stressView, scale: Number(slider.value) }; ctx.refreshStress(); });
  const good = c.minFos >= settings.fosYield, stiff = c.minBuck >= settings.fosBuckling;
  return section(c.name, h('div', { class: 'stack' },
    kv([
      ['Safety factor, yield', h('span', {}, `${fosText(c.minFos)} at `, link(c.minFosMember)), good ? 'ok' : 'bad'],
      ['Safety factor, buckling', h('span', {}, `${fosText(c.minBuck)} at `, link(c.minBuckMember)), stiff ? 'ok' : 'bad'],
      ['Peak stress', ksi(c.maxVm)],
      ['Largest movement', `${fmtLen(c.maxDisp, { precision: 2 })} at ${c.maxDispNode}`],
      c.torsionK ? ['Torsional stiffness', `${fmtNum(c.torsionK, 0)} lb·ft/deg`] : null,
      c.key !== 'torsion' ? ['Load', `${fmtNum(c.totalForce, 0)} lbf`] : ['Torque', `${fmtNum(c.setup.torqueInLb / 12, 0)} lb·ft`],
    ]),
    h('p', { class: 'muted' }, c.setup.note),
    h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Weakest'), h('th', { class: 'num' }, 'Safety'), h('th', { class: 'num' }, 'Stress'), h('th', { class: 'num' }, 'Axial'))),
      h('tbody', {}, worst.map(([id, r]) => h('tr', {},
        h('td', {}, link(id)),
        h('td', { class: `num ${r.fos < settings.fosYield ? 'bad' : ''}` }, fosText(r.fos)),
        h('td', { class: 'num' }, ksi(r.vm)),
        h('td', { class: 'num' }, `${fmtNum(Math.abs(r.N), 0)} ${r.N < 0 ? 'push' : 'pull'}`)))))),
    row('Show bending', slider, { tip: 'Exaggerates how far the frame bends so you can see it' }),
    checkField({ id: 'st-colors', checked: view.on, label: 'Color tubes by safety factor', onChange: (v) => store.setUI({ stressView: { ...view, on: v } }) }),
  ), { fixed: true });
}

function settingsSection(ctx) {
  const { store, analysis } = ctx;
  const s = store.state.stress.settings;
  const set = (k, label) => (v) => store.commit(label, (st) => { st.stress.settings[k] = v; });
  const A = analysis();
  const est = A.mass?.total && !gateLocked(store.state) ? A.mass.total : null;
  return section('Test settings', h('div', { class: 'stack' },
    row('Design mass', numField({ id: 'st-mass', value: s.mass, kind: 'num', unit: 'lb', step: 10, onCommit: set('mass', 'Design mass') }), { tip: 'Car and driver. Each impact load is g times this mass' }),
    est ? h('button', { class: 'btn tiny', type: 'button', onclick: () => set('mass', 'Design mass')(Math.round(est)) }, `Use this car's estimate, ${fmtWeight(est, 0)}`) : null,
    row('Yield target', numField({ id: 'st-fy', value: s.fosYield, kind: 'num', unit: '', step: 0.1, onCommit: set('fosYield', 'Target FoS') }), { tip: 'Lowest safety factor that passes' }),
    row('Buckling target', numField({ id: 'st-fb', value: s.fosBuckling, kind: 'num', unit: '', step: 0.1, onCommit: set('fosBuckling', 'Buckling target') })),
    row('Tube ends', selectField({ id: 'st-k', value: s.K, options: [{ value: 1.0, label: 'Pinned, K 1.0 (safest)' }, { value: 0.8, label: 'Partly fixed, K 0.8' }, { value: 0.65, label: 'Welded, K 0.65' }], onChange: set('K', 'Buckling end condition') })),
  ), { id: 'st-settings', open: false });
}

function methodSection() {
  return section('How the test works', h('div', { class: 'stack' },
    h('p', {}, 'Each tube is modeled as a beam with its real tube section and material, joints are rigid welds, and the frame is solved as a linear static 3D structure.'),
    h('p', {}, 'Impacts apply g × design mass to the impact face (side impacts: a 15 in bumper patch at mid-cockpit). The far 20 % of the frame is held, standing in for the car\'s own inertia. Landing and torsion load the front suspension mounts and hold the rear ones.'),
    h('p', {}, 'Factor of safety = yield strength ÷ von Mises stress (axial + bending + torsion + shear). Buckling uses Euler\'s formula on the full tube length.'),
    h('p', { class: 'muted' }, 'Real impacts are dynamic and joints concentrate stress. Use this to compare designs and find weak tubes early, then confirm the final frame with full FEA (ANSYS, SolidWorks Simulation).')), { id: 'st-method', open: false });
}

export function renderStress(ctx) {
  return h('div', { class: 'stack-lg' }, statusCard(ctx), casesSection(ctx), resultsSection(ctx), settingsSection(ctx), methodSection());
}

export { CASES };
