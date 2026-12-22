import { h, toast } from '../dom.js';
import { numField, selectField, row, section, subViews, kv } from '../fields.js';
import { lineChart } from '../charts.js';
import { SUSP_TYPES, typeOf, setWheelbase, setTrack, setTire, shockData, rackData, idealTieRodZ, vehicleDims } from '../../systems/suspension.js';
import { slotDefs } from '../../catalog/index.js';
import { libraryLink } from '../library.js';
import { fmtLen, fmtAngle, fmtNum, fmtPct, fmtWeight } from '../../core/units.js';
import { defaultSuspension } from '../../core/defaults.js';

const AX = { front: 'Front', rear: 'Rear' };

function slotSelect(ctx, axleKey, slot, label) {
  const { store } = ctx;
  const axle = store.state.suspension[axleKey];
  const cur = slot === 'rack' ? store.state.suspension.steering.rack : axle[slot];
  return row(label, selectField({
    id: `${axleKey}-${slot}`, value: cur, options: slotDefs(slot).map((d) => ({ value: d.key, label: d.name })),
    onChange: (v) => store.commit(`${AX[axleKey]} ${label.toLowerCase()}`, (st) => {
      if (slot === 'tire') setTire(st, axleKey, v);
      else if (slot === 'rack') st.suspension.steering.rack = v;
      else { st.suspension[axleKey][slot] = v; if (slot === 'shock') st.suspension[axleKey].shockSpec = null; }
    }),
  }));
}

/** A hardpoint's name without the group it is already listed under: "Front pivot", "Ball joint", "Upper inner". */
function shortName(d) {
  const [part, end] = d.label.replace(/ \(.*\)$/, '').split(' · ');
  const name = !end ? part.replace(/^(Upper|Lower|Wheel) /, '') : part === d.group ? end : d.group === 'Camber links' ? `${part.split(' ')[0]} ${end}` : `${part} ${end}`;
  return name[0].toUpperCase() + name.slice(1);
}

function hardpointTable(ctx, axleKey) {
  const { store, interaction } = ctx;
  const axle = store.state.suspension[axleKey];
  const T = typeOf(axle);
  const sel = store.ui.selection;
  const groups = {};
  for (const [k, d] of Object.entries(T.points)) (groups[d.group] ??= []).push([k, d]);
  const body = [];
  for (const [g, list] of Object.entries(groups)) {
    body.push(h('tr', { class: 'grp' }, h('td', { colspan: 4 }, g)));
    for (const [k, d] of list) {
      const p = axle.points[k];
      if (!p) continue;
      const id = `${axleKey}.${k}`;
      const isSel = sel?.kind === 'hardpoint' && sel.id === id;
      const f = (i) => numField({ id: `hp-${axleKey}-${k}-${i}`, value: p[i], unit: '', step: 0.125, title: `${d.label}, ${'XYZ'[i]}`, onCommit: (v) => store.commit(`${AX[axleKey]} ${d.label}`, (st) => { st.suspension[axleKey].points[k][i] = +v.toFixed(4); }) });
      body.push(h('tr', { class: isSel ? 'sel' : '' },
        h('td', {}, h('button', { class: `hp-dot ${d.body}`, type: 'button', 'aria-label': `Select ${d.label}`, onclick: () => { store.setUI({ selection: { kind: 'hardpoint', id, side: 'L' } }); interaction.syncGizmo(); } }), h('span', { class: 'hp-name', 'data-tip': d.label }, shortName(d))),
        h('td', {}, f(0)), h('td', {}, f(1)), h('td', {}, f(2))));
    }
  }
  return h('div', { class: 'table-wrap' }, h('table', { class: 'tbl hp' },
    h('thead', {}, h('tr', {}, h('th', {}, 'Left side'), h('th', { class: 'num' }, 'X'), h('th', { class: 'num' }, 'Y'), h('th', { class: 'num' }, 'Z'))), h('tbody', {}, body)));
}

function axleSection(ctx, axleKey) {
  const { store, analysis } = ctx;
  const st = store.state;
  const axle = st.suspension[axleKey];
  const A = analysis();
  const S = A.susp?.[axleKey];
  const sh = shockData(axle, st);
  const setAx = (label, fn) => store.commit(`${AX[axleKey]} ${label}`, (s) => fn(s.suspension[axleKey]));
  const typeSel = row('Layout', selectField({
    id: `${axleKey}-type`, value: axle.type, options: Object.entries(SUSP_TYPES).map(([value, t]) => ({ value, label: t.label })),
    onChange: (v) => {
      const def = defaultSuspension()[v === 'double-wishbone' ? 'front' : 'rear'];
      store.commit(`${AX[axleKey]} layout: ${SUSP_TYPES[v].label}`, (s) => {
        const ax = s.suspension[axleKey];
        const dx = ax.points.WC[0] - def.points.WC[0];
        const dz = ax.points.WC[2] - def.points.WC[2];
        ax.type = v;
        ax.points = Object.fromEntries(Object.entries(def.points).map(([k, p]) => [k, [p[0] + dx, p[1], p[2] + dz]]));
      });
      toast('Loaded starting hardpoints. Adjust them to fit your frame', 'info');
    },
  }));
  const shockUse = S?.shockStatic != null ? (sh.extended - S.shockStatic) / sh.stroke : null;
  const num = (id, label, value, patch, opts = {}) => row(label, numField({ id: `${axleKey}-${id}`, value, step: 0.25, ...opts, onCommit: (v) => setAx(label.toLowerCase(), (ax) => patch(ax, v)) }), { tip: opts.tip });
  return [
    section('Parts', h('div', { class: 'stack' },
      typeSel,
      slotSelect(ctx, axleKey, 'tire', 'Tire'),
      slotSelect(ctx, axleKey, 'shock', 'Shock'),
      slotSelect(ctx, axleKey, 'upright', 'Upright'),
      slotSelect(ctx, axleKey, 'caliper', 'Caliper'),
      slotSelect(ctx, axleKey, 'rotor', 'Rotor'),
      axleKey === 'rear' ? row('Rear brake', selectField({ id: 'rear-brake-mode', value: axle.brakeMode || 'inboard', options: [{ value: 'inboard', label: 'On the gearbox' }, { value: 'outboard', label: 'At each wheel' }], onChange: (v) => setAx('brake layout', (ax) => { ax.brakeMode = v; }) })) : null), { fixed: true }),
    section('Alignment and travel', h('div', { class: 'stack' },
      num('camber', 'Camber', axle.camber, (ax, v) => { ax.camber = v; }, { kind: 'ang', tip: 'At ride height' }),
      num('toe', 'Toe-in', axle.toe, (ax, v) => { ax.toe = v; }, { kind: 'ang', step: 0.1, tip: 'At ride height' }),
      num('bump', 'Bump travel', axle.bump, (ax, v) => { ax.bump = Math.max(0, v); }),
      num('droop', 'Droop travel', axle.droop, (ax, v) => { ax.droop = Math.max(0, v); }),
      num('sh-ext', 'Shock length', sh.extended, (ax, v) => { ax.shockSpec = { ...(ax.shockSpec || {}), extended: v }; }, { tip: 'Eye to eye, fully extended' }),
      num('sh-str', 'Shock stroke', sh.stroke, (ax, v) => { ax.shockSpec = { ...(ax.shockSpec || {}), stroke: v }; }),
      S ? kv([
        ['Stroke used at rest', fmtPct((shockUse ?? 0) * 100)],
        ['Shock through travel', `${fmtLen(S.shockMin, { precision: 1, unit: false })} to ${fmtLen(S.shockMax, { precision: 1 })}`],
        ['Motion ratio', fmtNum(S.motionRatio, 2)],
      ]) : null), { fixed: true }),
    section('Hardpoints', h('div', { class: 'stack' },
      h('p', { class: 'muted' }, 'Type a position or drag the point in 3D. The right side follows.'),
      hardpointTable(ctx, axleKey)), { fixed: true }),
  ];
}

function simSection(ctx) {
  const { store } = ctx;
  const st = store.state, ui = store.ui;
  const f = st.suspension.front, r = st.suspension.rear;
  const minH = -Math.max(f.droop, r.droop), maxH = Math.max(f.bump, r.bump);
  const travel = st.suspension.steering.travel;
  const slider = (id, min, max, step, key) => {
    const out = h('output', {}, fmtLen(ui.sim[key], { precision: 1 }));
    const s = h('input', { type: 'range', id, min, max, step, value: ui.sim[key], class: 'range' });
    s.addEventListener('input', () => { ctx.setSim({ [key]: Number(s.value) }); out.textContent = fmtLen(store.ui.sim[key], { precision: 1 }); });
    return h('div', { class: 'range-row' }, s, out);
  };
  return section('Try the travel', h('div', { class: 'stack' },
    row('Wheels up', slider('sim-heave', minH, maxH, 0.05, 'heave')),
    row('Steer', slider('sim-rack', -travel, travel, 0.02, 'rack')),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn', type: 'button', onclick: () => ctx.toggleAnimate() }, ui.sim.animate ? 'Stop' : 'Play travel'),
      h('button', { class: 'btn quiet', type: 'button', onclick: () => { ctx.setSim({ heave: 0, rack: 0, animate: false }); ctx.rerender(); } }, 'Reset')),
  ), { fixed: true });
}

function resultsSection(ctx) {
  const A = ctx.analysis();
  const S = A.susp;
  if (!S) return null;
  const F = S.front, R = S.rear, g = F.stat, gr = R.stat;
  const pair = (a, b, p = 1) => `${fmtLen(a, { precision: p, unit: false })} / ${fmtLen(b, { precision: p })}`;
  const steer = [
    g.kpi != null ? ['Kingpin inclination', fmtAngle(g.kpi)] : null,
    g.caster != null ? ['Caster', fmtAngle(g.caster)] : null,
    g.scrub != null ? ['Scrub radius', fmtLen(g.scrub, { precision: 2 })] : null,
    g.trail != null ? ['Mechanical trail', fmtLen(g.trail, { precision: 2 })] : null,
    g.spindle != null ? ['Spindle length', fmtLen(g.spindle, { precision: 2 })] : null,
    F.steer ? ['Max steer, in / out', `${fmtAngle(F.steer.innerMax, 0)} / ${fmtAngle(F.steer.outerMax, 0)}`] : null,
    F.steer ? ['Ackermann', fmtPct(F.steer.ackermann)] : null,
    F.steer ? ['Turning circle', `${fmtNum(F.steer.turningDia / 12, 1)} ft`] : null,
    F.rack ? ['Lock to lock', `${fmtNum((2 * ctx.store.state.suspension.steering.travel) / F.rack.cFactor, 2)} turns`] : null,
  ];
  const axles = [
    ['Roll center', pair(g.rcHeight, gr.rcHeight)],
    ['Camber gain, °/in', `${fmtNum(F.camberGain, 2)} / ${fmtNum(R.camberGain, 2)}`],
    ['Bump steer', `${fmtAngle(F.toeRange, 2)} / ${fmtAngle(R.toeRange, 2)}`, F.toeRange > 1 || R.toeRange > 1 ? 'warn' : ''],
    ['Track change', pair(F.trackChange, R.trackChange, 2)],
    A.mass?.unsprung?.front ? ['Unsprung, per corner', `${fmtNum(A.mass.unsprung.front, 1)} / ${fmtWeight(A.mass.unsprung.rear)}`] : null,
  ];
  const curve = (key) => [
    { label: 'Front', color: '--c-dynamics', points: F.sweep.filter((r) => r.ok).map((r) => [r.z, r[key]]) },
    { label: 'Rear', color: '--c-powertrain', points: R.sweep.filter((r) => r.ok).map((r) => [r.z, r[key]]) },
  ];
  const heave = ctx.store.ui.sim.heave;
  const charts = h('div', { class: 'charts' },
    lineChart({ title: 'Camber through travel', series: curve('camber'), xLabel: 'travel, in', yLabel: 'camber °', marker: heave }),
    lineChart({ title: 'Toe through travel', series: curve('toe'), xLabel: 'travel, in', yLabel: 'toe-in °', marker: heave, yPad: 0.5 }),
    F.steer ? lineChart({ title: 'Wheel angle through rack travel', series: [
      { label: 'Left wheel', color: '--c-dynamics', points: F.steer.rows.map((r) => [r.s, r.left]) },
      { label: 'Right wheel', color: '--c-ergonomics', points: F.steer.rows.map((r) => [r.s, r.right]) }], xLabel: 'rack, in', yLabel: 'steer °', marker: ctx.store.ui.sim.rack }) : null);
  return [section('Curves', charts, { fixed: true }), section('Front / rear', kv(axles), { fixed: true }), section('Steering geometry', kv(steer), { fixed: true })];
}

function vehicleSection(ctx) {
  const { store } = ctx;
  const d = vehicleDims(store.state);
  return section('Size', h('div', { class: 'stack' },
    row('Wheelbase', numField({ id: 'veh-wb', value: d.wheelbase, step: 0.5, onCommit: (v) => store.commit('Wheelbase', (st) => setWheelbase(st, v)) }), { tip: 'Moves the whole front suspension' }),
    row('Front track', numField({ id: 'veh-tf', value: d.trackF, step: 0.5, onCommit: (v) => store.commit('Front track', (st) => setTrack(st, 'front', v)) }), { tip: 'Moves the wheels; the arms change length' }),
    row('Rear track', numField({ id: 'veh-tr', value: d.trackR, step: 0.5, onCommit: (v) => store.commit('Rear track', (st) => setTrack(st, 'rear', v)) })),
  ), { fixed: true });
}

function steeringSection(ctx) {
  const { store, analysis } = ctx;
  const st = store.state;
  const rk = rackData(st);
  const z = idealTieRodZ(st.suspension.front, st);
  const F = analysis().susp?.front;
  return section('Steering', h('div', { class: 'stack' },
    slotSelect(ctx, 'front', 'rack', 'Rack'),
    row('Rack travel', numField({ id: 'rack-travel', value: st.suspension.steering.travel, step: 0.125, onCommit: (v) => store.commit('Rack travel', (s) => { s.suspension.steering.travel = Math.max(0.1, v); }) }), { tip: `Each way. This rack allows ${fmtLen(rk.travel, { precision: 2 })}` }),
    kv([
      ['Per steering wheel turn', fmtLen(rk.cFactor, { precision: 2 })],
      ['Inner tie rod spacing', fmtLen(2 * st.suspension.front.points.TR_I[1], { precision: 2 })],
      F?.steer ? ['Ackermann at full lock', fmtPct(F.steer.ackermann)] : null,
      z != null ? ['Tie rod height, now', fmtLen(st.suspension.front.points.TR_I[2], { precision: 2 })] : null,
      z != null ? ['Tie rod height, least bump steer', fmtLen(z, { precision: 2 })] : null,
    ]),
    z != null && Math.abs(z - st.suspension.front.points.TR_I[2]) > 0.005 ? h('button', { class: 'btn', type: 'button', onclick: () => store.commit('Align tie rod for bump steer', (s) => { s.suspension.front.points.TR_I[2] = +z.toFixed(3); }) }, 'Set to least bump steer') : null,
  ), { fixed: true });
}

export function renderDynamics(ctx) {
  const { store } = ctx;
  const view = store.ui.sub.dynamics;
  return h('div', { class: 'panel-inner' },
    subViews(store, 'dynamics', [['layout', 'Layout'], ['front', 'Front'], ['rear', 'Rear'], ['travel', 'Travel']]),
    h('div', { class: 'stack-lg' },
      view === 'front' || view === 'rear' ? axleSection(ctx, view)
        : view === 'travel' ? [simSection(ctx), resultsSection(ctx)]
          : [vehicleSection(ctx), steeringSection(ctx), libraryLink(store, 'dynamics')]));
}
