import { h, icon, iconBtn, toast } from '../dom.js';
import { numField, selectField, checkField, textField, row, section, segmented, subViews, kv, pill } from '../fields.js';
import { SEXES, MEASURES, HEIGHT_RANGE, WEIGHT_RANGE, makeDriver, activeDriver, driverBody, driverSummary, fmtHeight, measuredOf } from '../../systems/drivers.js';
import { nextId } from '../../core/store.js';
import { getDef, defsIn, weightOf } from '../../catalog/index.js';
import { addPart, partName } from '../../core/commands.js';
import { libraryLink, defaultDropPoint } from '../library.js';
import { fmtLen, fmtAngle, fmtPct, fmtWeight, inputLen } from '../../core/units.js';

const byRole = (st, role) => Object.values(st.parts).find((p) => getDef(p.def, st)?.role === role);

/** One line per component: pick its model here; click its name to edit it in the inspector. */
export function componentRow(ctx, role, label) {
  const { store, analysis, interaction } = ctx;
  const st = store.state;
  const part = byRole(st, role);
  const options = defsIn(getDefCategory(role)).filter((d) => d.role === role);
  const add = (d) => { const r = addPart(store, d.key, defaultDropPoint(st, analysis, d), { rot: d.defaultRot || [0, 0, 0] }); if (r?.id) { store.select({ kind: 'part', id: r.id }); toast(`Added ${d.name}`, 'ok'); } };
  if (!part) {
    return h('li', { class: 'comp' },
      h('div', { class: 'row-btn as-text' }, h('span', { class: 'row-main muted' }, label), options.length === 1 ? h('button', { class: 'btn tiny', type: 'button', 'aria-label': `Add ${label.toLowerCase()}`, onclick: () => add(options[0]) }, 'Add') : null),
      options.length > 1 ? selectField({ id: `add-${role}`, value: '', options: [{ value: '', label: `Add ${label.toLowerCase()}…` }, ...options.map((d) => ({ value: d.key, label: d.name }))], onChange: (v) => v && add(options.find((d) => d.key === v)) }) : null);
  }
  const on = store.ui.selection?.kind === 'part' && store.ui.selection.id === part.id;
  const model = options.length > 1 ? selectField({ id: `swap-${role}`, value: part.def, options: options.map((d) => ({ value: d.key, label: d.name })), onChange: (v) => { addPart(store, v, part.pos, { rot: part.rot }); } }) : null;
  model?.setAttribute('aria-label', `${label} model`);
  return h('li', { class: `comp ${on ? 'sel' : ''}` },
    h('button', { class: 'row-btn', type: 'button', 'aria-pressed': String(on), onclick: () => { store.select({ kind: 'part', id: part.id }); interaction.syncGizmo(); } },
      h('span', { class: 'row-main' }, part.name ? partName(part, st) : label), h('span', { class: 'row-end' }, fmtWeight(weightOf(part, getDef(part.def, st)))), icon('chevron', 14)),
    model);
}

function getDefCategory(role) {
  return ['seat', 'brakePedal', 'throttlePedal', 'steeringWheel', 'harness'].includes(role) ? 'ergonomics'
    : ['engine', 'cvt', 'gearbox', 'fuelTank', 'frontDiff', 'airFilter'].includes(role) ? 'powertrain' : 'hardware';
}

/** How well one posed driver fits: the worst level plus the numbers behind it. */
export function fitOf(e) {
  if (!e?.pose) return null;
  const helmet = e.clearances.find((c) => c.name === 'helmet');
  const body = e.clearances.filter((c) => c.name !== 'helmet').sort((a, b) => a.dist - b.dist)[0];
  const legs = ['L', 'R'].map((s) => e.pose.legs[s]).filter((l) => l.pedal);
  const reach = legs.length ? Math.max(...legs.map((l) => l.reach)) : null;
  const knee = legs.length ? Math.min(...legs.map((l) => l.angle)) : null;
  const lv = {
    helmet: helmet && helmet.dist < 6 ? 'bad' : 'ok',
    body: body?.dist < 0 || e.outside?.length ? 'bad' : body?.dist < 3 ? 'warn' : 'ok',
    reach: reach > 0.98 ? 'bad' : reach > 0.95 || (knee != null && knee < 95) ? 'warn' : 'ok',
    seat: e.seatFit?.tight ? 'warn' : 'ok',
  };
  const all = Object.values(lv);
  return { level: all.includes('bad') ? 'bad' : all.includes('warn') ? 'warn' : 'ok', lv, helmet, body, reach, knee, seat: e.seatFit };
}
const FIT_TEXT = { ok: 'fits', warn: 'tight', bad: "doesn't fit" };

/** Team drivers: the roster, the selected driver's details and their body measurements. */
function driverSection(ctx, A) {
  const { store } = ctx;
  const st = store.state, ergo = st.ergonomics;
  const act = activeDriver(st);
  const body = A.ergo?.driver?.id === act.id ? A.ergo.driver : driverBody(act);
  const fits = new Map((A.ergoAll || []).map((e) => [e.driver.id, fitOf(e)]));
  const name = act.name || 'Driver';
  const edit = (label, fn) => store.commit(label, (s) => { const d = s.ergonomics.drivers.find((x) => x.id === act.id); if (d) fn(d); });
  const pose = (d) => { if (d.id !== act.id) store.commit(`Pose ${d.name || 'driver'}`, (s) => { s.ergonomics.driverId = d.id; }); };
  const add = () => store.commit('Add driver', (s) => {
    let id;
    do { id = nextId(s, 'D'); } while (s.ergonomics.drivers.some((d) => d.id === id));
    const src = activeDriver(s);
    s.ergonomics.drivers.push(makeDriver(id, { sex: src.sex, height: src.height, weight: src.weight }));
    s.ergonomics.driverId = id;
  });
  const remove = () => store.commit(`Remove ${name}`, (s) => {
    s.ergonomics.drivers = s.ergonomics.drivers.filter((d) => d.id !== act.id);
    s.ergonomics.driverId = s.ergonomics.drivers[0].id;
  });
  const inRange = (v, [lo, hi], what, fmt) => {
    if (v >= lo && v <= hi) return true;
    toast(`${what} must be between ${fmt(lo)} and ${fmt(hi)}`, 'warn');
    ctx.rerender?.();
    return false;
  };

  const roster = h('div', { class: 'drivers', role: 'group', 'aria-label': 'Drivers' }, ergo.drivers.map((d) => {
    const on = d.id === act.id, f = fits.get(d.id);
    return h('button', { class: `driver ${on ? 'on' : ''}`, type: 'button', 'aria-pressed': String(on), onclick: () => pose(d) },
      h('span', { class: 'driver-text' }, h('span', { class: 'driver-name' }, d.name || 'Driver'), h('span', { class: 'driver-meta' }, driverSummary(d))),
      f ? pill(FIT_TEXT[f.level], f.level) : null);
  }));

  const sexSeg = segmented({ label: 'Gender', value: act.sex, options: SEXES, onChange: (v) => edit('Driver gender', (d) => { d.sex = v; }) });

  const measured = measuredOf(act);
  const nMeasured = Object.keys(measured).length;
  const measures = section('Body measurements', h('div', { class: 'stack' },
    h('p', { class: 'muted' }, `Estimated from ${name}'s height, weight and gender. Type over any you have measured.`),
    MEASURES.map((m) => {
      const est = body.estimates[m.key];
      const isM = m.key in measured;
      const useEst = h('button', { class: 'link', type: 'button', onclick: () => edit(`${m.label}: use estimate`, (d) => { d.measure = { ...(d.measure || {}) }; delete d.measure[m.key]; }) }, `Use estimate (${fmtLen(est)})`);
      return row(h('span', { class: 'm-label' }, m.label, isM ? pill('measured') : null),
        numField({
          id: `drv-m-${m.key}`, value: isM ? measured[m.key] : est, step: 0.25, placeholder: inputLen(est),
          onCommit: (v) => edit(m.label, (d) => {
            d.measure = { ...(d.measure || {}) };
            if (!(v > 0) || Math.abs(v - est) < 0.0005) delete d.measure[m.key];
            else d.measure[m.key] = +v.toFixed(3);
          }),
        }),
        { hint: isM ? useEst : null, tip: m.hint });
    }),
    nMeasured > 1 ? h('div', { class: 'btn-row' }, h('button', { class: 'btn tiny', type: 'button', onclick: () => edit('Use estimated measurements', (d) => { d.measure = {}; }) }, 'Use all estimates')) : null,
  ), { id: 'erg-measure', open: false, count: nMeasured ? `${nMeasured} measured` : undefined });

  const several = ergo.drivers.length > 1;
  return [
    section('Team', h('div', { class: 'stack' },
      roster,
      several ? null : h('p', { class: 'muted' }, 'Add everyone who will drive, so the checks cover your tallest and shortest.'),
      h('button', { class: 'btn', type: 'button', onclick: add }, icon('plus', 14), 'Add driver')), { fixed: true }),
    section(name, h('div', { class: 'stack' },
      row('Name', textField({ id: 'drv-name', value: act.name, placeholder: 'Driver name', onCommit: (v) => { const n = v.trim(); if (n && n !== act.name) edit('Rename driver', (d) => { d.name = n; }); } })),
      row('Height', numField({
        id: 'drv-height', value: act.height, kind: 'len', unit: '', format: fmtHeight, step: 0.5,
        title: 'Height, e.g. 5\' 10", 70 (inches) or 178 cm',
        onCommit: (v) => { if (inRange(v, HEIGHT_RANGE, 'Height', fmtHeight)) edit('Driver height', (d) => { d.height = +v.toFixed(2); }); },
      }), { tip: 'Type 5\' 10", 70 or 178 cm' }),
      row('Weight', numField({
        id: 'drv-weight', value: act.weight, kind: 'mass', step: 1,
        onCommit: (v) => { if (inRange(v, WEIGHT_RANGE, 'Weight', (x) => `${x} lb`)) edit('Driver weight', (d) => { d.weight = +v.toFixed(1); }); },
      }), { tip: 'Pounds, or type 80 kg' }),
      h('div', { class: 'field-block' }, h('span', { class: 'row-label' }, 'Gender'), sexSeg)),
    { fixed: true, extra: several ? iconBtn('trash', `Remove ${name}`, remove, { cls: 'small' }) : null }),
    measures,
    section('Options', h('div', { class: 'stack' },
      checkField({ id: 'erg-show', checked: ergo.showDriver, label: 'Show the driver', onChange: (v) => store.commit('Show driver', (s) => { s.ergonomics.showDriver = v; }) }),
      checkField({ id: 'erg-cg', checked: ergo.includeDriverInCG !== false, label: 'Count the driver in weight and CG', onChange: (v) => store.commit('Driver in CG', (s) => { s.ergonomics.includeDriverInCG = v; }) }),
      checkField({ id: 'erg-all', checked: ergo.checkAll !== false, label: 'Check the fit of every driver', onChange: (v) => store.commit('Check every driver', (s) => { s.ergonomics.checkAll = v; }) })), { id: 'erg-opts', open: false }),
  ];
}

export function renderErgonomics(ctx) {
  const { store, analysis } = ctx;
  const A = analysis();
  const view = store.ui.sub.ergonomics;
  return h('div', { class: 'panel-inner' },
    subViews(store, 'ergonomics', [['drivers', 'Drivers'], ['cockpit', 'Cockpit'], ['fit', 'Fit'], ['lines', 'Lines']]),
    h('div', { class: 'stack-lg' }, view === 'cockpit' ? cockpit(ctx) : view === 'fit' ? fitView(ctx, A) : view === 'lines' ? linesView(ctx, A) : driverSection(ctx, A)));
}

const cockpit = (ctx) => [
  section('Seat and controls', h('ul', { class: 'comps' },
    componentRow(ctx, 'seat', 'Seat'), componentRow(ctx, 'steeringWheel', 'Steering wheel'), componentRow(ctx, 'brakePedal', 'Brake pedal'),
    componentRow(ctx, 'throttlePedal', 'Throttle pedal'), componentRow(ctx, 'harness', '5-point harness')), { fixed: true }),
  libraryLink(ctx.store, 'ergonomics')];

/** How the posed driver fits, and everyone else beside them. */
function fitView(ctx, A) {
  const { store } = ctx;
  const st = store.state, e = A.ergo;
  let results = null;
  if (e?.pose) {
    const helmet = e.clearances.find((c) => c.name === 'helmet');
    const worst = e.clearances.filter((c) => c.name !== 'helmet').sort((a, b) => a.dist - b.dist)[0];
    const legs = e.pose.legs, arms = e.pose.arms;
    const one = { precision: 1 };
    const cls = (bad, warn) => (bad ? 'bad' : warn ? 'warn' : 'ok');
    results = section(e.driver.label, kv([
      ['Helmet to cage', fmtLen(helmet?.dist, one), cls(helmet?.dist < 6)],
      [`${worst ? worst.name[0].toUpperCase() + worst.name.slice(1) : 'Body'} to ${worst?.member || 'frame'}`, fmtLen(worst?.dist, one), cls(worst?.dist < 0, worst?.dist < 3)],
      ['Knees, L / R', `${fmtAngle(legs.L.angle, 0)} / ${fmtAngle(legs.R.angle, 0)}`, cls(false, Math.min(legs.L.angle, legs.R.angle) < 95)],
      ['Leg reach, L / R', `${fmtPct(legs.L.reach * 100)} / ${fmtPct(legs.R.reach * 100)}`, cls(Math.max(legs.L.reach, legs.R.reach) > 0.98, Math.max(legs.L.reach, legs.R.reach) > 0.95)],
      ['Elbows, L / R', `${fmtAngle(arms.L.angle, 0)} / ${fmtAngle(arms.R.angle, 0)}`, cls(false, Math.min(arms.L.angle, arms.R.angle) < 70)],
      e.kneeWheel != null ? ['Knee to steering wheel', fmtLen(e.kneeWheel, one), cls(false, e.kneeWheel < 1)] : null,
      e.seatFit ? ['Seat / hip width', `${fmtLen(e.seatFit.seatWidth, { precision: 1, unit: false })} / ${fmtLen(e.seatFit.hipWidth, one)}`, cls(false, e.seatFit.tight)] : null,
      ['Eye height', fmtLen(e.pose.eye.z, one)],
      ['Outside frame', e.outside.length ? e.outside.join(', ') : 'None', cls(e.outside.length > 0)],
    ]), { fixed: true });
  }

  // How every driver on the roster fits, side by side.
  const posed = (A.ergoAll || []).filter((x) => x.pose);
  const everyone = posed.length > 1 ? section('Everyone', h('div', { class: 'stack' },
    h('div', { class: 'table-wrap' }, h('table', { class: 'tbl fit' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Driver'), h('th', { class: 'num' }, 'Helmet'), h('th', { class: 'num' }, 'Body'), h('th', { class: 'num' }, 'Legs'), h('th', { class: 'num' }, 'Seat'))),
      h('tbody', {}, posed.map((x) => {
        const f = fitOf(x);
        const on = x.driver.id === st.ergonomics.driverId;
        return h('tr', { class: on ? 'sel' : '' },
          h('td', {}, h('button', { class: 'link', type: 'button', 'aria-pressed': String(on), onclick: () => { if (!on) store.commit(`Pose ${x.driver.label}`, (s) => { s.ergonomics.driverId = x.driver.id; }); } }, x.driver.label)),
          h('td', { class: `num ${f.lv.helmet}` }, fmtLen(f.helmet?.dist, { precision: 1, unit: false })),
          h('td', { class: `num ${f.lv.body}` }, fmtLen(f.body?.dist, { precision: 1, unit: false })),
          h('td', { class: `num ${f.lv.reach}` }, f.reach != null ? fmtPct(f.reach * 100) : '—'),
          h('td', { class: `num ${f.lv.seat}` }, fmtLen(f.seat?.margin, { precision: 1, unit: false })));
      })))),
    h('p', { class: 'muted' }, 'Inches of clearance. The helmet needs 6 and the body 3. Legs is how much of the leg the pedals need.'),
  ), { fixed: true }) : null;
  return results || everyone ? [results, everyone] : h('div', { class: 'empty' }, h('h3', {}, 'No driver posed'), h('p', {}, 'Add a seat, pedals and steering wheel in Cockpit to check the fit.'));
}

/** Brake lines and throttle cable, routed along the frame. */
function linesView(ctx, A) {
  const { store } = ctx;
  const st = store.state, ui = store.ui;

  const routes = A.routes?.routes || [];
  if (!routes.length) return h('div', { class: 'empty' }, h('h3', {}, 'No lines yet'), h('p', {}, 'Add both pedals and the engine, and the lines route themselves.'));
  const on = (r) => ui.selection?.kind === 'route' && ui.selection.id === r.id;
  return section('Lines and cable', h('div', { class: 'stack' },
    h('ul', { class: 'rows' }, routes.map((r) => h('li', {}, h('button', { class: `row-btn ${on(r) ? 'sel' : ''}`, type: 'button', 'aria-pressed': String(on(r)), onclick: () => store.select({ kind: 'route', id: r.id }) },
      h('i', { class: `swatch ${r.kind}` }),
      h('span', { class: 'row-main' }, r.label, h('span', { class: `sub ${r.ok ? '' : 'bad'}` }, !r.ok ? 'No path along the frame' : r.kind === 'throttle' ? `${r.bends.count} bends` : r.flex > 0.05 ? `plus ${fmtLen(r.flex, { precision: 1 })} flex hose` : 'No flex hose needed')),
      h('span', { class: 'row-end' }, r.ok ? fmtLen(r.kind === 'throttle' ? r.cable : r.hard, { precision: 1 }) : ''))))),
    checkField({ id: 'route-show', checked: ui.layers.routing, label: 'Show lines', onChange: (v) => store.setUI({ layers: { ...ui.layers, routing: v } }) }),
    checkField({ id: 'route-heat', checked: st.routing.avoidHeat !== false, label: 'Keep away from the exhaust', onChange: (v) => store.commit('Routing heat avoidance', (s) => { s.routing.avoidHeat = v; }) }),
  ), { fixed: true });
}
