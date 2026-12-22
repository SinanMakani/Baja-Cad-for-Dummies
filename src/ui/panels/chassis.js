import { h, icon, toast, confirmDialog, modal } from '../dom.js';
import { numField, selectField, checkField, row, section, segmented, kv, textField } from '../fields.js';
import { MEMBER_ROLES, MATERIALS, profileProps, primaryEquivalency, secondaryOk, roleInfo } from '../../catalog/materials.js';
import { memberInfo, chassisStats } from '../../systems/chassis.js';
import { buildStarterFrame } from '../../core/defaults.js';
import { libraryLink } from '../library.js';
import { fmtLen, fmtWeight, fmtFt, fmtNum } from '../../core/units.js';
import { V, fromAzEl, arr } from '../../core/geom.js';
import { nextId } from '../../core/store.js';
import { renderStress } from './stress.js';
import { renderCadImport, session as cadSession } from './cadImport.js';
import { gateLocked } from '../../systems/stresstest.js';

/** `anywhere` tools also work outside the frame-drawing view. */
export const TOOLS = [
  { key: 'select', icon: 'select', label: 'Select', kbd: 'V', anywhere: true },
  { key: 'node', icon: 'node', label: 'Joint', kbd: 'N' },
  { key: 'tube', icon: 'tube', label: 'Tube', kbd: 'T' },
  { key: 'split', icon: 'split', label: 'Split', kbd: 'S' },
  { key: 'measure', icon: 'measure', label: 'Measure', kbd: 'M', anywhere: true },
];

/** Shown above the toolbar while the tool is in use. */
export const TOOL_HINTS = {
  node: 'Click to place a joint',
  tube: 'Click from joint to joint. Esc ends the run',
  split: 'Click a tube to add a joint on it',
  measure: 'Click two points',
};

function exactInput(ctx) {
  const { store, interaction } = ctx;
  const st = store.state, ui = store.ui;
  const from = ui.drawing?.from && st.chassis.nodes[ui.drawing.from];
  const mode = ui.exactMode || 'polar';
  const draft = (ui.exactDraft ??= { len: 12, el: 0, az: 0, dx: 12, dy: 0, dz: 0, x: 0, y: 0, z: 10 });
  const set = (k) => (v) => { draft[k] = v; };
  const place = () => {
    let p;
    if (!from || mode === 'abs') p = [draft.x, draft.y, draft.z];
    else if (mode === 'polar') p = arr(V(from.p).addScaledVector(fromAzEl(draft.az, draft.el), draft.len));
    else p = [from.p[0] + draft.dx, from.p[1] + draft.dy, from.p[2] + draft.dz];
    const id = interaction.drawTo(p.map((v) => +v.toFixed(4)));
    toast(from ? `Tube to ${id}` : `Starts at ${id}`, 'ok', 1400);
  };
  const modes = segmented({ label: 'How to enter the next point', value: from ? mode : 'abs', options: [{ value: 'polar', label: 'Angle', disabled: !from }, { value: 'delta', label: 'Offset', disabled: !from }, { value: 'abs', label: 'X Y Z' }], onChange: (v) => store.setUI({ exactMode: v }) });
  const eff = from ? mode : 'abs';
  const fields = eff === 'polar'
    ? [row('Length', numField({ id: 'ex-len', value: draft.len, onCommit: set('len'), step: 0.25 })),
      row('Elevation', numField({ id: 'ex-el', value: draft.el, kind: 'ang', onCommit: set('el'), step: 5 }), { tip: 'Up from horizontal is positive, down is negative' }),
      row('Plan angle', numField({ id: 'ex-az', value: draft.az, kind: 'ang', onCommit: set('az'), step: 5 }), { tip: '0° points forward, 90° left, 180° rearward' })]
    : eff === 'delta'
      ? [row('Forward', numField({ id: 'ex-dx', value: draft.dx, onCommit: set('dx'), step: 0.25 })), row('Left', numField({ id: 'ex-dy', value: draft.dy, onCommit: set('dy'), step: 0.25 })), row('Up', numField({ id: 'ex-dz', value: draft.dz, onCommit: set('dz'), step: 0.25 }))]
      : [row('X', numField({ id: 'ex-x', value: draft.x, onCommit: set('x'), step: 0.25 })), row('Y', numField({ id: 'ex-y', value: draft.y, onCommit: set('y'), step: 0.25 })), row('Z', numField({ id: 'ex-z', value: draft.z, onCommit: set('z'), step: 0.25 }))];
  const form = h('form', { class: 'stack', onsubmit: (e) => { e.preventDefault(); document.activeElement?.blur?.(); setTimeout(place, 0); } },
    from ? h('p', { class: 'muted' }, `From joint ${ui.drawing.from}`) : null,
    modes, fields,
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn primary', type: 'submit' }, from ? 'Place point' : 'Start here'),
      from ? h('button', { class: 'btn', type: 'button', onclick: () => interaction.finishChain() }, 'End run') : null));
  return section(from ? 'Next point' : 'Start point', form, { fixed: true });
}

/** Tube stock: every size in the project and how much of it the frame uses. Click a size to edit it. */
function sizesSection(ctx, stats) {
  const { store } = ctx;
  const all = Object.entries(store.state.chassis.profiles);
  return section('Tube sizes', h('div', { class: 'stack' },
    h('ul', { class: 'rows' }, all.map(([id, p]) => {
      const u = stats.byProfile[id];
      const grade = primaryEquivalency(p).ok ? 'Primary' : secondaryOk(p) ? 'Secondary only' : 'Below minimum';
      return h('li', {}, h('button', { class: 'row-btn', type: 'button', onclick: () => editProfile(ctx, id) },
        h('span', { class: 'row-main' }, p.name, h('span', { class: `sub ${grade === 'Below minimum' ? 'warn' : ''}` }, grade)),
        h('span', { class: 'row-end' }, u ? `${u.count} · ${fmtFt(u.length, 1)}` : 'Unused')));
    })),
    h('button', { class: 'btn', type: 'button', onclick: () => editProfile(ctx, null) }, icon('plus', 14), 'Add size')), { id: 'ch-profiles', open: false, count: all.length });
}

function editProfile(ctx, id) {
  const { store } = ctx;
  const cur = id ? { ...store.state.chassis.profiles[id] } : { name: '1.125 × 0.065 4130', material: '4130', od: 1.125, wall: 0.065 };
  const preview = h('div', {});
  const update = () => {
    const pr = profileProps(cur), eq = primaryEquivalency(cur);
    preview.replaceChildren(kv([
      ['ID', fmtLen(pr.id)], ['Area', `${fmtNum(pr.A, 4)} in²`], ['I', `${fmtNum(pr.I, 5)} in⁴`], ['Weight', `${fmtNum(pr.linearWeight * 12, 3)} lb/ft`],
      ['Stiffness vs 1.0 × 0.120 1018', `${(eq.stiffRatio * 100).toFixed(0)}%`, eq.stiffOk ? 'ok' : 'bad'],
      ['Strength vs 1.0 × 0.120 1018', `${(eq.strengthRatio * 100).toFixed(0)}%`, eq.strengthOk ? 'ok' : 'bad'],
      ['Primary member', eq.ok ? 'Meets equivalency' : 'Does not meet', eq.ok ? 'ok' : 'bad'],
    ]));
  };
  update();
  const body = h('div', { class: 'stack' },
    row('Name', textField({ id: 'pf-name', value: cur.name, onCommit: (v) => { cur.name = v; } })),
    row('Material', selectField({ id: 'pf-mat', value: cur.material, options: Object.entries(MATERIALS).map(([value, m]) => ({ value, label: m.name })), onChange: (v) => { cur.material = v; update(); } })),
    row('Outside diameter', numField({ id: 'pf-od', value: cur.od, step: 0.0625, onCommit: (v) => { cur.od = v; update(); } })),
    row('Wall', numField({ id: 'pf-wall', value: cur.wall, step: 0.001, onCommit: (v) => { cur.wall = v; update(); } })),
    preview);
  modal({
    title: id ? 'Edit tube size' : 'Add tube size', body,
    actions: [
      ...(id ? [{ label: 'Delete', danger: true, onClick: () => {
        const used = Object.values(store.state.chassis.members).some((m) => m.profile === id);
        if (used) { toast('Tubes still use this size. Change them first', 'warn'); return true; }
        store.commit('Delete profile', (st) => { delete st.chassis.profiles[id]; });
      } }] : []),
      { label: 'Cancel' },
      { label: 'Save', primary: true, onClick: () => {
        document.activeElement?.blur?.();
        if (!(cur.od > 0 && cur.wall > 0 && cur.wall < cur.od / 2)) { toast('Wall must be positive and less than half the OD', 'warn'); return true; }
        store.commit(id ? 'Edit profile' : 'Add profile', (st) => { st.chassis.profiles[id || nextId(st, 'PF')] = { ...cur }; });
      } },
    ],
  });
}

const MODES = [['build', 'Build'], ['stress', 'Stress test'], ['import', 'Import']];

export function renderChassis(ctx) {
  const { store, interaction } = ctx;
  const mode = store.ui.chassisMode || 'build';
  const tabs = segmented({
    label: 'Panel view', tabs: true, value: mode,
    options: MODES.map(([value, label]) => ({ value, label, badge: value === 'import' && cadSession.raw && mode !== 'import' ? h('i', { class: 'dot' }) : null })),
    onChange: (v) => { if (v !== 'build' && store.ui.tool !== 'select') interaction.setTool('select'); store.setUI({ chassisMode: v }); },
  });
  const body = mode === 'stress' ? renderStress(ctx) : mode === 'import' ? renderCadImport(ctx) : renderBuild(ctx);
  return h('div', { class: 'panel-inner' }, tabs, body);
}

const loadStarter = (store, ask = true) => async () => {
  if (ask && !(await confirmDialog('This replaces the frame. Parts and suspension stay where they are. You can undo it.', { title: 'Load the starter frame?', ok: 'Load starter frame' }))) return;
  store.commit('Load starter frame', (s) => buildStarterFrame(s));
};
const clearFrame = (store) => async () => {
  if (!(await confirmDialog('This deletes every tube and joint. The other subsystems lock until the new frame passes its stress test. You can undo it.', { title: 'Clear the frame?', ok: 'Clear frame', danger: true }))) return;
  store.commit('Clear frame', (s) => {
    s.chassis.nodes = {}; s.chassis.members = {}; s.chassis.nodeLabels = {};
    s.workflow = { ...(s.workflow || {}), requireStressTest: s.workflow?.requireStressTest !== false, unlocked: false };
    s.stress.last = null;
  });
};

function renderBuild(ctx) {
  const { store, interaction } = ctx;
  const drawing = ['tube', 'node'].includes(store.ui.tool);
  if (drawing) return h('div', { class: 'stack-lg' }, drawPanel(ctx), snapSection(ctx));
  if (!Object.keys(store.state.chassis.members).length) {
    return h('div', { class: 'empty' },
      icon('tube', 22),
      h('h3', {}, 'No tubes yet'),
      h('p', {}, 'Draw the frame, bring one in from SolidWorks, or start from ours.'),
      h('div', { class: 'btn-col' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => interaction.setTool('tube') }, 'Draw tubes'),
        h('button', { class: 'btn', type: 'button', onclick: () => store.setUI({ chassisMode: 'import' }) }, 'Import from CAD'),
        h('button', { class: 'btn', type: 'button', onclick: loadStarter(store, false) }, 'Load starter frame')));
  }
  return framePanel(ctx);
}

/** While the Joint or Tube tool is on: what gets drawn, and where. */
function drawPanel(ctx) {
  const { store, interaction } = ctx;
  const st = store.state, ui = store.ui, wp = ui.workPlane;
  const setWP = (patch) => { store.setUI({ workPlane: { ...wp, ...patch } }); interaction.overlays.setWorkPlane(store.ui.workPlane, true); };
  const across = { XZ: 'Left of centerline', XY: 'Height', YZ: 'Forward of axle' }[wp.axis];
  return [
    ui.tool === 'tube' ? exactInput(ctx) : null,
    section('Drawing plane', h('div', { class: 'stack' },
      segmented({ label: 'Drawing plane', value: wp.axis, options: [{ value: 'XZ', label: 'Side' }, { value: 'XY', label: 'Top' }, { value: 'YZ', label: 'Front' }], onChange: (v) => setWP({ axis: v }) }),
      row(across, numField({ id: 'wp-off', value: wp.offset, step: 0.5, onCommit: (v) => setWP({ offset: v }) })),
      checkField({ id: 'wp-follow', checked: wp.follow, label: 'Move the plane to the joint I draw from', onChange: (v) => setWP({ follow: v }) })), { fixed: true }),
    ui.tool === 'tube' ? section('New tubes', h('div', { class: 'stack' },
      row('Size', selectField({ id: 'act-prof', value: ui.activeProfile, options: Object.entries(st.chassis.profiles).map(([value, p]) => ({ value, label: p.name })), onChange: (v) => store.setUI({ activeProfile: v }) })),
      row('Role', selectField({ id: 'act-role', value: ui.activeRole, options: MEMBER_ROLES.map((r) => ({ value: r.key, label: r.label })), onChange: (v) => store.setUI({ activeRole: v }) }))), { fixed: true }) : null,
  ];
}

function snapSection({ store }) {
  const { snap, mirror } = store.ui;
  const set = (patch) => store.setUI({ snap: { ...store.ui.snap, ...patch } });
  return section('Mirror and snapping', h('div', { class: 'stack' },
    checkField({ id: 'mirror', checked: mirror, label: 'Change both sides together', onChange: (v) => store.setUI({ mirror: v }) }),
    checkField({ id: 'snap-nodes', checked: snap.nodes, label: 'Snap to joints', onChange: (v) => set({ nodes: v }) }),
    checkField({ id: 'snap-grid', checked: snap.grid, label: 'Snap to grid', onChange: (v) => set({ grid: v }) }),
    row('Grid step', numField({ id: 'snap-step', value: snap.step, step: 0.125, onCommit: (v) => v > 0 && set({ step: v }) })),
    row('Angle step', numField({ id: 'snap-ang', value: snap.angle, kind: 'ang', step: 1, onCommit: (v) => v > 0 && set({ angle: v }) }), { tip: 'Used while holding Shift' })), { id: 'ch-snap', open: false });
}

function framePanel(ctx) {
  const { store, interaction, analysis } = ctx;
  const st = store.state, ui = store.ui;
  const stats = analysis().chassis || chassisStats(st);
  const locked = gateLocked(st);
  const rows = Object.keys(st.chassis.members).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))).map((id) => {
    const i = memberInfo(st, id);
    const on = ui.selection?.kind === 'member' && (ui.selection.id === id || ui.selection.ids?.includes(id));
    return h('li', {}, h('button', { class: `row-btn ${on ? 'sel' : ''}`, type: 'button', 'aria-pressed': String(on), onclick: (e) => { store.select({ kind: 'member', id }); if (e.detail > 1) interaction.focusSelection(); } },
      h('span', { class: 'row-id' }, id), h('span', { class: 'row-main' }, roleInfo(i.m.role).label), h('span', { class: 'row-end' }, fmtLen(i.length, { precision: 1 }))));
  });
  return h('div', { class: 'stack-lg' },
    section('Frame', h('div', { class: 'stack' },
      kv([['Tubes', String(stats.members)], ['Joints', String(stats.nodes)], ['Tube length', fmtFt(stats.totalLength, 1)], ['Weight', fmtWeight(stats.weight)]]),
      locked ? h('p', { class: 'note' }, icon('lock', 15), h('span', {}, 'The other subsystems unlock when this frame passes its stress test.')) : null,
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => interaction.setTool('tube') }, 'Draw tubes'),
        h('button', { class: 'btn', type: 'button', onclick: () => store.setUI({ chassisMode: 'stress' }) }, 'Stress test'))), { fixed: true }),
    snapSection(ctx),
    sizesSection(ctx, stats),
    section('All tubes', h('ul', { class: 'rows tall' }, rows), { id: 'ch-members', open: false, count: rows.length }),
    section('Start over', h('div', { class: 'btn-col' },
      h('button', { class: 'btn', type: 'button', onclick: loadStarter(store) }, 'Load starter frame'),
      h('button', { class: 'btn danger-ghost', type: 'button', onclick: clearFrame(store) }, 'Clear frame')), { id: 'ch-reset', open: false }),
    libraryLink(store, 'chassis'));
}

export { roleInfo };
