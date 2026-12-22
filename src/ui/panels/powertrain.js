import { h, toast } from '../dom.js';
import { checkField, section, subViews, kv } from '../fields.js';
import { getDef } from '../../catalog/index.js';
import { componentRow } from './ergonomics.js';
import { libraryLink } from '../library.js';
import { fmtLen, fmtAngle, fmtNum } from '../../core/units.js';

export function renderPowertrain(ctx) {
  const { store } = ctx;
  return h('div', { class: 'panel-inner' },
    subViews(store, 'powertrain', [['parts', 'Parts'], ['performance', 'Performance']]),
    h('div', { class: 'stack-lg' }, store.ui.sub.powertrain === 'performance' ? performanceView(ctx) : partsView(ctx)));
}

function partsView(ctx) {
  const { store } = ctx;
  const st = store.state;
  const gearbox = Object.values(st.parts).find((p) => getDef(p.def, st)?.role === 'gearbox');
  const wc = st.suspension.rear.points.WC;
  const aligned = gearbox && Math.hypot(gearbox.pos[0] - wc[0], gearbox.pos[1], gearbox.pos[2] - wc[2]) < 0.001;
  const align = () => { store.commit('Align gearbox to rear axle', (s) => { s.parts[gearbox.id].pos = [wc[0], 0, wc[2]]; }); toast('Gearbox output is on the rear axle', 'ok'); };
  const setLink = (v) => store.commit('Powertrain auto-link', (s) => {
    s.powertrain.autoLink = v;
    for (const p of Object.values(s.parts)) if (!v && p.linked) p.linked = false; else if (v && p.linked === false && ['cvt', 'engine'].includes(getDef(p.def, s)?.role)) p.linked = true;
  });
  return [
    section('Drivetrain', h('ul', { class: 'comps' }, componentRow(ctx, 'engine', 'Engine'), componentRow(ctx, 'cvt', 'CVT'), componentRow(ctx, 'gearbox', 'Gearbox'), componentRow(ctx, 'frontDiff', 'Front differential')), { fixed: true }),
    section('Fuel and air', h('ul', { class: 'comps' }, componentRow(ctx, 'fuelTank', 'Fuel tank'), componentRow(ctx, 'airFilter', 'Remote air filter')), { fixed: true }),
    section('Placement', h('div', { class: 'stack' },
      checkField({ id: 'pt-link', checked: st.powertrain.autoLink, label: 'Move the CVT and engine with the gearbox', onChange: setLink }),
      gearbox && !aligned ? h('button', { class: 'btn', type: 'button', onclick: align }, 'Line up gearbox with rear axle') : null), { fixed: true }),
    libraryLink(store, 'powertrain')];
}

function performanceView(ctx) {
  const A = ctx.analysis();
  const pt = A.pt || {}, g = pt.gearing;
  // The two sides normally match, so they are listed once; they split up only when they differ.
  const same = (a, b) => ['length', 'plunge', 'staticIn', 'staticOut', 'maxIn', 'maxOut'].every((k) => Math.abs(a[k] - b[k]) < 0.005);
  const shafts = (list, end) => (list?.length === 2 && same(...list) ? [shaft(list[0], `${end} half-shafts`)] : (list || []).map((cv) => shaft(cv, `${end} ${cv.side === 'L' ? 'left' : 'right'} half-shaft`)));
  const shaft = (cv, title) => {
    const max = Math.max(cv.maxIn, cv.maxOut);
    return section(title, kv([
      ['Length', fmtLen(cv.length, { precision: 2 })], ['Plunge', fmtLen(cv.plunge, { precision: 2 })],
      ['Joint angle, at rest', fmtAngle(Math.max(cv.staticIn, cv.staticOut))], ['Joint angle, most', fmtAngle(max), max > 30 ? 'warn' : '']]), { fixed: true });
  };
  if (!g && !pt.cv?.length) return h('div', { class: 'empty' }, h('h3', {}, 'Nothing to calculate yet'), h('p', {}, 'Add an engine, CVT and gearbox in Parts.'));
  return [
    g ? section('Gearing', kv([
      ['Top speed', `${fmtNum(g.topSpeed, 1)} mph`],
      ['Pull at launch', `${fmtNum(g.tractive, 0)} lbf`],
      A.mass?.total ? ['Pull compared to weight', `${fmtNum(g.tractive / A.mass.total, 2)} g`] : null,
      ['Wheel torque at launch', `${fmtNum(g.launchTorque, 0)} ft·lb`],
      ['Overall ratio, low to high', `${fmtNum(g.low, 1)} to ${fmtNum(g.high, 1)}`],
      ['Assumed efficiency', `${Math.round(g.eff * 100)}%`],
    ]), { fixed: true }) : null,
    ...shafts(pt.cv, 'Rear'),
    ...shafts(pt.frontCv, 'Front'),
    pt.driveshaft ? section('Driveshaft', kv([['Length', fmtLen(pt.driveshaft.length, { precision: 2 })], ['Angle to car', fmtAngle(pt.driveshaft.angle)]]), { fixed: true }) : null];
}
