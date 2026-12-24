// App shell: top bar, subsystem panel, 3D stage controls, details/checks panel, and a
// render scheduler that re-renders panels without losing input focus.
import * as THREE from 'three';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { h, icon, iconBtn, toast, modal, popover, confirmDialog, textExport, download, dataUrlToBlob, pickFile, setChildren } from './dom.js';
import { selectField, checkField, row, section, segmented } from './fields.js';
import { renderChassis, TOOLS, TOOL_HINTS } from './panels/chassis.js';
import { renderDynamics } from './panels/dynamics.js';
import { renderErgonomics } from './panels/ergonomics.js';
import { renderPowertrain } from './panels/powertrain.js';
import { renderLibrary, hideSpecTip } from './library.js';
import { renderInspector } from './inspector.js';
import { newProject, migrate } from '../core/defaults.js';
import { cutListCSV, bomCSV, nodesTXT, membersCSV, hardpointsCSV } from '../core/commands.js';
import { setUnitPrefs, fmtLen, fmtNum } from '../core/units.js';
import { gateLocked, stressStatus, fosColor } from '../systems/stresstest.js';
import { startImport } from './panels/cadImport.js';
import { appearancePicker, crossfade } from './theme.js';
import { ACCEPT } from '../systems/cadImport.js';

const GATED = new Set(['dynamics', 'ergonomics', 'powertrain']);

/** Shown in place of Dynamics / Ergonomics / Powertrain until a new frame passes its stress tests. */
function renderGate(ctx, tab) {
  const { store } = ctx;
  const status = stressStatus(store.state);
  const last = store.state.stress.last;
  const fails = last ? last.cases.filter((c) => !c.pass) : [];
  const label = { dynamics: 'Suspension', ergonomics: 'The driver and controls', powertrain: 'The powertrain' }[tab];
  return h('div', { class: 'panel-inner' },
    h('div', { class: 'empty' },
      icon('lock', 22),
      h('h3', {}, 'Finish the frame first'),
      h('p', {}, `${label} can be added once the frame passes its stress test.`),
      h('p', { class: 'muted' },
        status === 'none' ? 'It has not been tested yet.'
          : status === 'stale' ? 'It changed since the last test.'
            : status === 'fail' ? `${fails.length} load case${fails.length === 1 ? '' : 's'} failed last time.`
              : 'It passes. Reload the page if this stays locked.'),
      h('div', { class: 'btn-row wrap' },
        h('button', { class: 'btn primary', type: 'button', onclick: () => store.setUI({ tab: 'chassis', chassisMode: 'stress' }) }, 'Open stress test'),
        h('button', { class: 'btn', type: 'button', onclick: () => store.setUI({ tab: 'chassis', chassisMode: 'build' }) }, 'Edit frame'))));
}

export const TABS = [
  { key: 'chassis', label: 'Chassis', cats: ['chassis'] },
  { key: 'dynamics', label: 'Dynamics', cats: ['dynamics'] },
  { key: 'ergonomics', label: 'Ergonomics', cats: ['ergonomics'] },
  { key: 'powertrain', label: 'Powertrain', cats: ['powertrain'] },
  { key: 'library', label: 'Library', cats: ['hardware', 'general'] },
];

/** Re-render `el` from `fn()` on the next frame, keeping focus, caret and scroll. A new `viewKey()` starts at the top. */
export function mount(el, fn, viewKey = () => '') {
  let queued = false, lastKey = viewKey();
  const render = () => {
    queued = false;
    const active = document.activeElement;
    const focusId = active && el.contains(active) ? active.id : null;
    const sel = focusId && 'selectionStart' in active ? [active.selectionStart, active.selectionEnd] : null;
    const scroll = el.scrollTop;
    el.replaceChildren(fn());
    const key = viewKey();
    el.scrollTop = key === lastKey ? scroll : 0;
    lastKey = key;
    if (focusId) {
      const next = document.getElementById(focusId);
      if (next) {
        next.focus({ preventScroll: true });
        if (sel && 'setSelectionRange' in next) { try { next.setSelectionRange(...sel); } catch { /* not a text input */ } }
      }
    }
  };
  const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(render); } };
  render();
  return schedule;
}

function menu(label, items) {
  const pop = h('div', { class: 'pop menu-pop', role: 'menu' });
  const btn = h('button', { class: 'btn quiet', type: 'button', 'aria-haspopup': 'true' }, label);
  const close = popover(btn, pop);
  pop.append(...items.map((it) => it === '-' ? h('div', { class: 'menu-sep' })
    : h('button', { class: 'menu-item', type: 'button', role: 'menuitem', onclick: () => { close(); it.run(); } }, h('span', {}, it.label), it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null)));
  return h('div', { class: 'pop-wrap' }, btn, pop);
}

export function createApp(ctx) {
  const { store, vp, builder, overlays, interaction, analysis, issues } = ctx;
  const root = document.getElementById('app');

  // ------------------------------------------------------------ top bar
  const nameInput = h('input', { class: 'project-name', id: 'project-name', 'aria-label': 'Project name', value: store.state.meta.name });
  nameInput.addEventListener('change', () => store.commit('Rename project', (s) => { s.meta.name = nameInput.value || 'Untitled'; }));
  const undoBtn = iconBtn('undo', 'Undo (Ctrl+Z)', () => store.undo());
  const redoBtn = iconBtn('redo', 'Redo (Ctrl+Y)', () => store.redo());

  const saveJSON = () => download(`${(store.state.meta.name || 'baja').replace(/[^\w-]+/g, '_')}.baja.json`, JSON.stringify(store.state, null, 1), 'application/json');
  const openJSON = async () => {
    const f = await pickFile('.json,application/json');
    if (!f) return;
    try {
      const s = migrate(JSON.parse(await f.text()));
      store.load(s, 'Open project');
      toast(`Opened ${s.meta.name}`, 'ok');
    } catch (e) { toast(`Could not open that file: ${e.message}`, 'bad', 5000); }
  };
  const exportMesh = (kind) => {
    const g = new THREE.Group();
    for (const k of ['chassis', 'dynamics', 'powertrain', 'ergonomics', 'hardware', 'routing']) if (vp.groups[k].visible) g.add(vp.groups[k].clone());
    g.updateMatrixWorld(true);
    if (kind === 'stl') download(`${store.state.meta.name || 'baja'}.stl`, new STLExporter().parse(g, { binary: true }), 'model/stl');
    else new GLTFExporter().parse(g, (res) => download(`${store.state.meta.name || 'baja'}.glb`, res, 'model/gltf-binary'), (e) => toast(`Export failed: ${e.message}`, 'bad'), { binary: true });
    toast(`Exporting ${kind.toUpperCase()} in inches (1 unit = 1 in)`, 'info');
  };
  const fileMenu = menu('File', [
    { label: 'New from starter car', run: async () => { if (await confirmDialog('This replaces the open project with the starter car. Save the project first if you want to keep it.', { title: 'Start from the starter car?', ok: 'Start new project' })) { store.load(newProject({ template: 'starter' }), 'New project'); vp.view('iso', analysis().dims?.box); } } },
    { label: 'New empty frame', run: async () => { if (await confirmDialog('This replaces the open project with an empty one. The other systems unlock once your new frame passes its stress test.', { title: 'Start an empty frame?', ok: 'Start new project' })) { ctx.cadView.clear(); store.load(newProject({ template: 'blank', name: 'New Baja concept' }), 'New project'); store.setUI({ tab: 'chassis', chassisMode: 'build' }); } } },
    '-',
    { label: 'Open project…', run: openJSON },
    { label: 'Save project', hint: '.json', run: saveJSON },
    { label: 'Copy project as text', run: () => textExport('Project file', JSON.stringify(store.state, null, 1), 'project.baja.json', 'application/json') },
    '-',
    { label: 'Import frame from CAD…', hint: 'STEP, STL', run: async () => { const f = await pickFile(ACCEPT); if (f) startImport(panelCtx, f); } },
  ]);
  const exportMenu = menu('Export', [
    { label: 'Cut list', hint: 'CSV', run: () => textExport('Cut list', cutListCSV(store.state), 'cut-list.csv', 'text/csv') },
    { label: 'Bill of materials', hint: 'CSV', run: () => textExport('Bill of materials', bomCSV(store.state, analysis()), 'bom.csv', 'text/csv') },
    { label: 'Suspension hardpoints', hint: 'CSV', run: () => textExport('Suspension hardpoints', hardpointsCSV(store.state), 'hardpoints.csv', 'text/csv') },
    { label: 'Tube endpoints', hint: 'CSV', run: () => textExport('Tube endpoints', membersCSV(store.state), 'tubes.csv', 'text/csv') },
    { label: 'Joints for SolidWorks', hint: 'XYZ', run: () => textExport('Chassis joints (X Y Z, inches)', nodesTXT(store.state), 'chassis-nodes.txt') },
    '-',
    { label: '3D model', hint: 'STL', run: () => exportMesh('stl') },
    { label: '3D model', hint: 'GLB', run: () => exportMesh('glb') },
    { label: 'Screenshot', hint: 'PNG', run: () => download(`${store.state.meta.name || 'baja'}.png`, dataUrlToBlob(vp.screenshot()), 'image/png') },
  ]);

  const settingsBtn = iconBtn('sliders', 'Settings', () => openSettings(ctx));
  const helpBtn = iconBtn('help', 'Help and shortcuts', () => openHelp());
  const tabBar = h('nav', { class: 'main-tabs', 'aria-label': 'Subsystems' });
  const topbar = h('header', { class: 'topbar' },
    h('div', { class: 'top-left' },
      h('span', { class: 'mark', title: 'Baja Designer', 'aria-hidden': 'true' }, icon('cube', 18)),
      nameInput, fileMenu, exportMenu),
    tabBar,
    h('div', { class: 'top-right' }, undoBtn, redoBtn, helpBtn, settingsBtn));

  // ------------------------------------------------------------ left: subsystem panel
  const panel = h('div', { class: 'panel', id: 'panel' });
  const left = h('aside', { class: 'left', 'aria-label': 'Subsystem' }, panel);

  // ------------------------------------------------------------ stage
  const stageEl = document.getElementById('viewport');
  const tip = h('div', { class: 'hover-tip', hidden: true, role: 'tooltip' });
  const readout = h('div', { class: 'readout', hidden: true });
  const hint = h('div', { class: 'tool-hint' });
  const viewbar = h('div', { class: 'viewbar' });
  const legend = h('div', { class: 'legend' });
  const tools = h('div', { class: 'bar tools', role: 'toolbar', 'aria-label': 'Tools' });
  const dock = h('div', { class: 'dock' }, h('div', { class: 'dock-notes' }, hint, readout), tools);
  stageEl.append(tip, viewbar, legend, dock);
  vp.setDock(dock);
  interaction.tooltip = tip;
  interaction.readout = readout;

  // ------------------------------------------------------------ right: details or design checks
  const sideTabs = h('div', { class: 'side-tabs' });
  const inspector = h('div', { class: 'inspector', id: 'inspector' });
  const right = h('aside', { class: 'right', 'aria-label': 'Details and design checks' }, sideTabs, inspector);

  root.append(topbar, left, h('main', { class: 'stage', 'aria-label': '3D view' }, stageEl), right);

  const panelCtx = {
    ...ctx,
    rerender: () => schedulePanel(),
    setSim: (patch) => { store.ui.sim = { ...store.ui.sim, ...patch }; builder.rebuildSuspension(); builder.applyVisual(); },
    toggleAnimate: () => toggleAnimate(),
    driverView: () => {
      const e = analysis().ergo;
      if (e?.pose) vp.view('driver', null, { pos: e.pose.eye, dir: e.pose.fwd.clone().addScaledVector(e.pose.up, -0.05).normalize() });
    },
    refreshStress: () => ctx.refreshStress(),
  };

  const renderPanel = () => {
    hideSpecTip();
    const t = store.ui.tab;
    if (GATED.has(t) && gateLocked(store.state)) return renderGate(panelCtx, t);
    if (t === 'chassis') return renderChassis(panelCtx);
    if (t === 'dynamics') return renderDynamics(panelCtx);
    if (t === 'ergonomics') return renderErgonomics(panelCtx);
    if (t === 'powertrain') return renderPowertrain(panelCtx);
    return renderLibrary(panelCtx);
  };
  const schedulePanel = mount(panel, renderPanel, () => { const u = store.ui; return [u.tab, u.chassisMode, u.sub[u.tab]].join(); });
  const scheduleInspector = mount(inspector, () => {
    renderSideTabs();
    return store.ui.side === 'checks' ? renderChecks() : renderInspector(panelCtx);
  }, () => { const u = store.ui; return [u.side, u.selection?.kind, u.selection?.id].join(); });

  function renderTabs() {
    const list = issues();
    setChildren(tabBar, TABS.map((t) => {
      const mine = list.filter((i) => t.cats.includes(i.category));
      const n = (sev) => mine.filter((i) => i.severity === sev).length;
      const err = n('error'), warn = n('warning');
      const active = store.ui.tab === t.key;
      const locked = GATED.has(t.key) && gateLocked(store.state);
      const note = locked ? 'Unlocks when the frame passes its stress test' : err ? `${err} error${err === 1 ? '' : 's'}` : warn ? `${warn} warning${warn === 1 ? '' : 's'}` : null;
      return h('button', { class: `tab ${active ? 'active' : ''} ${locked ? 'locked' : ''}`, type: 'button', 'aria-current': active ? 'page' : null, 'data-tip': note, onclick: () => store.setUI({ tab: t.key }) },
        locked ? icon('lock', 13) : null, t.label,
        !locked && note ? h('span', { class: `sev-dot ${err ? 'error' : 'warning'}`, role: 'img', 'aria-label': note }) : null);
    }));
  }

  function renderTopbar() {
    undoBtn.disabled = !store.canUndo;
    redoBtn.disabled = !store.canRedo;
    undoBtn.dataset.tip = store.canUndo ? `Undo ${store.undoLabel} (Ctrl+Z)` : 'Nothing to undo';
    redoBtn.dataset.tip = store.canRedo ? `Redo ${store.redoLabel} (Ctrl+Y)` : 'Nothing to redo';
    if (document.activeElement !== nameInput) nameInput.value = store.state.meta.name;
  }

  function renderSideTabs() {
    const list = issues();
    const err = list.filter((i) => i.severity === 'error').length, warn = list.filter((i) => i.severity === 'warning').length;
    const badge = err || warn ? h('span', { class: `count-badge ${err ? 'error' : 'warning'}` }, err + warn) : h('span', { class: 'all-ok', role: 'img', 'aria-label': 'all passing' }, icon('check', 15));
    setChildren(sideTabs, segmented({
      label: 'Right panel', tabs: true, value: store.ui.side,
      options: [{ value: 'details', label: 'Details' }, { value: 'checks', label: 'Checks', badge }],
      onChange: (v) => store.setUI({ side: v }),
    }));
  }

  // ------------------------------------------------------------ view toolbar
  const displayPop = h('div', { class: 'pop display-pop' });
  const displayBtn = h('button', { class: 'bar-btn', type: 'button' }, icon('layers', 16), 'Display');
  popover(displayBtn, displayPop, () => renderDisplay());
  const driverBtn = h('button', { class: 'bar-btn', type: 'button', onclick: () => panelCtx.driverView() }, 'Driver');
  viewbar.append(
    h('div', { class: 'bar', role: 'group', 'aria-label': 'Camera views' },
      [['iso', '3D'], ['front', 'Front'], ['side', 'Side'], ['top', 'Top'], ['rear', 'Rear']].map(([k, l]) => h('button', { class: 'bar-btn', type: 'button', onclick: () => vp.view(k, analysis().dims?.box) }, l)),
      driverBtn),
    h('div', { class: 'bar pop-wrap' }, displayBtn, displayPop));

  function renderDisplay() {
    const ui = store.ui, L = ui.layers, sec = ui.section;
    const lay = (k, label) => checkField({ id: `layer-${k}`, checked: L[k] !== false, label, onChange: (v) => store.setUI({ layers: { ...store.ui.layers, [k]: v } }) });
    const setSection = (patch) => { store.ui.section = { ...store.ui.section, ...patch }; vp.setSection(store.ui.section); };
    const out = h('output', {}, fmtLen(sec.offset, { precision: 1 }));
    const slider = h('input', { type: 'range', class: 'range', id: 'sec-off', 'aria-label': 'Cut position', min: sec.axis === 'x' ? -30 : sec.axis === 'y' ? -35 : 0, max: sec.axis === 'x' ? 90 : sec.axis === 'y' ? 35 : 65, step: 0.25, value: sec.offset });
    slider.addEventListener('input', () => { setSection({ offset: Number(slider.value) }); out.textContent = fmtLen(Number(slider.value), { precision: 1 }); });
    setChildren(displayPop,
      h('div', { class: 'stack' },
        checkField({ id: 'vw-xray', checked: ui.xray, label: h('span', {}, 'See through parts ', h('kbd', {}, 'X')), onChange: (v) => store.setUI({ xray: v }) }),
        checkField({ id: 'vw-focus', checked: ui.focusMode, label: 'Fade the other subsystems', onChange: (v) => store.setUI({ focusMode: v }) }),
        checkField({ id: 'vw-labels', checked: ui.labels, label: 'Label what I point at', onChange: (v) => store.setUI({ labels: v }) }),
        checkField({ id: 'sec-on', checked: sec.enabled, label: 'Cut the model open', onChange: (v) => { setSection({ enabled: v }); renderViewbar(); } }),
        sec.enabled ? [
          selectField({ id: 'sec-axis', value: sec.axis, options: [{ value: 'y', label: 'Lengthwise cut' }, { value: 'x', label: 'Crosswise cut' }, { value: 'z', label: 'Horizontal cut' }], onChange: (v) => { setSection({ axis: v, offset: v === 'y' ? 0 : 30 }); renderViewbar(); } }),
          h('div', { class: 'range-row' }, slider, out)] : null),
      h('div', { class: 'pop-title' }, 'Show'),
      h('div', { class: 'layer-grid' },
        lay('chassis', 'Frame'), lay('nodes', 'Joints'), lay('dynamics', 'Suspension'), lay('hardpoints', 'Hardpoints'), lay('powertrain', 'Powertrain'), lay('ergonomics', 'Cockpit'),
        lay('driver', 'Driver'), lay('hardware', 'Hardware'), lay('routing', 'Brake lines'), lay('dims', 'Dimensions'), lay('cg', 'CG'), lay('grid', 'Ground grid'),
        ctx.cadView.hasReference ? lay('cad', 'CAD reference') : null),
      ctx.cadView.hasReference ? h('button', { class: 'btn tiny', type: 'button', onclick: () => { ctx.cadView.clear(); renderViewbar(); } }, 'Remove CAD reference') : null,
      row('Color tubes', selectField({ id: 'color-by', value: ui.colorBy, options: [{ value: 'subsystem', label: 'By role' }, { value: 'profile', label: 'By size' }, { value: 'uniform', label: 'One color' }], onChange: (v) => { store.setUI({ colorBy: v }); builder.rebuild(); builder.applyVisual(); } })));
  }

  function renderViewbar() {
    driverBtn.disabled = !analysis().ergo?.pose;
    displayBtn.classList.toggle('active', store.ui.xray || store.ui.section.enabled);
    if (!displayPop.hidden) {
      const id = displayPop.contains(document.activeElement) ? document.activeElement.id : null;
      renderDisplay();
      if (id) document.getElementById(id)?.focus({ preventScroll: true });
    }
  }

  // ------------------------------------------------------------ tools
  function renderTools() {
    const ui = store.ui;
    const drawing = ui.tab === 'chassis' && ui.chassisMode === 'build';
    setChildren(tools, TOOLS.filter((t) => drawing || t.anywhere).map((t) => h('button', {
      class: `bar-btn ${ui.tool === t.key ? 'active' : ''}`, type: 'button', 'data-tip': `${t.label} (${t.kbd})`, 'aria-label': t.label, 'aria-pressed': String(ui.tool === t.key),
      onclick: () => interaction.setTool(t.key),
    }, icon(t.icon, 18), h('span', {}, t.label))));
    hint.textContent = ui.tool === 'select' ? '' : TOOL_HINTS[ui.tool];
    hint.hidden = ui.tool === 'select';
  }

  const renderLegend = () => {
    const ui = store.ui;
    if (ctx.stressView.refreshActive()) {
      const target = store.state.stress.settings.fosYield;
      const stops = [0.75, 1, target, Math.max(target + 0.75, 2.5), Math.max(target + 1.5, 3.5)];
      const swatch = (v) => { const [r, g, b] = fosColor(v, target); return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`; };
      legend.replaceChildren(h('span', { class: 'lg-title' }, 'Safety factor'),
        ...stops.map((v, i) => h('span', { class: 'lg' }, h('i', { style: { background: swatch(v) } }), i === 0 ? `< 1` : i === stops.length - 1 ? `${fmtNum(v, 1)}+` : fmtNum(v, 1))),
        h('span', { class: 'lg' }, h('i', { class: 'c-load' }), 'Load'), h('span', { class: 'lg' }, h('i', { class: 'c-hold' }), 'Held'));
      return;
    }
    const items = GATED.has(ui.tab) && gateLocked(store.state) ? [] : ui.tab === 'dynamics'
      ? [['hp chassis', 'Frame mount'], ['hp upright', 'Upright point'], ['hp lca', 'Arm point']]
      : ui.tab === 'chassis' && ui.colorBy === 'subsystem' ? [['c-primary', 'Primary tube'], ['c-secondary', 'Secondary tube'], ['c-susp', 'Suspension mount']]
        : ui.tab === 'ergonomics' && ui.layers.routing ? [['c-brake', 'Brake line'], ['c-flex', 'Flex hose'], ['c-throttle', 'Throttle cable']] : [];
    legend.replaceChildren(...items.map(([c, l]) => h('span', { class: 'lg' }, h('i', { class: c }), l)));
  };

  // ------------------------------------------------------------ design checks
  const CHECK_FILTERS = [['all', 'All subsystems'], ['chassis', 'Chassis'], ['dynamics', 'Dynamics'], ['ergonomics', 'Ergonomics'], ['powertrain', 'Powertrain'], ['hardware', 'Hardware and vehicle']];
  function renderChecks() {
    const list = issues(), filter = store.ui.issueFilter;
    const shown = list.filter((i) => filter === 'all' || (filter === 'hardware' ? ['hardware', 'general'].includes(i.category) : i.category === filter));
    const groups = [['error', 'Fix these'], ['warning', 'Look at these'], ['info', 'Notes']].map(([sev, title]) => [title, shown.filter((i) => i.severity === sev)]).filter(([, l]) => l.length);
    const blocking = list.some((i) => i.severity !== 'info');
    return h('div', { class: 'insp' },
      blocking ? null : h('p', { class: 'all-clear' }, icon('check', 18), 'No errors or warnings'),
      list.length > 5 || filter !== 'all' ? selectField({ id: 'issue-filter', value: filter, options: CHECK_FILTERS.map(([value, label]) => ({ value, label })), onChange: (v) => store.setUI({ issueFilter: v }) }) : null,
      groups.map(([title, l]) => section(title, h('ul', { class: 'issues' }, l.map((i) => issueItem(i))), { fixed: true, extra: h('span', { class: 'count' }, l.length) })),
      !shown.length && filter !== 'all' ? h('p', { class: 'muted' }, 'Nothing flagged for this subsystem.') : null);
  }
  const issueItem = (i) => {
    const t = i.targets?.[0];
    const selectTarget = () => {
      if (!t) return;
      if (t.kind === 'axle') { store.setUI({ tab: 'dynamics', sub: { ...store.ui.sub, dynamics: t.id }, side: 'checks', selection: { kind: 'axle', id: t.id, side: 'L' } }); return; }
      const sel = { kind: t.kind, id: t.id, side: t.kind === 'hardpoint' ? 'L' : undefined };
      if (t.kind === 'member' && i.targets.length > 1 && i.targets.every((x) => x.kind === 'member')) sel.ids = i.targets.map((x) => x.id);
      store.setUI({ selection: sel, side: 'checks' }); // stay on the list while stepping through it
      interaction.syncGizmo();
      interaction.focusSelection();
    };
    return h('li', {
      class: `issue ${i.severity}`,
      onmouseenter: () => builder.applyVisual(i.targets || []),
      onmouseleave: () => builder.applyVisual(),
    },
    h('span', { class: `sev-dot ${i.severity}`, 'aria-hidden': 'true' }),
    h('div', { class: 'issue-body' },
      h('div', { class: 'issue-title' }, i.title),
      i.detail ? h('div', { class: 'issue-detail' }, i.detail) : null,
      i.fix || t ? h('div', { class: 'btn-row wrap' },
        i.fix ? h('button', { class: 'btn tiny', type: 'button', onclick: () => { store.commit(i.fix.label, (s) => i.fix.apply(s)); toast(i.fix.label, 'ok'); } }, i.fix.label) : null,
        t ? h('button', { class: 'btn tiny quiet', type: 'button', onclick: selectTarget }, 'Show in 3D') : null) : null));
  };

  // ------------------------------------------------------------ animation of travel preview
  let animT = null;
  const toggleAnimate = () => {
    const ui = store.ui;
    if (ui.sim.animate) { ui.sim.animate = false; cancelAnimationFrame(animT); panelCtx.setSim({ heave: 0 }); schedulePanel(); return; }
    ui.sim.animate = true;
    const f = store.state.suspension.front, r = store.state.suspension.rear;
    const lo = -Math.max(f.droop, r.droop), hi = Math.max(f.bump, r.bump);
    const t0 = performance.now();
    const step = (now) => {
      if (!store.ui.sim.animate) return;
      const s = (Math.sin(((now - t0) / 2400) * Math.PI * 2) + 1) / 2;
      panelCtx.setSim({ heave: lo + (hi - lo) * s });
      animT = requestAnimationFrame(step);
    };
    animT = requestAnimationFrame(step);
    schedulePanel();
  };

  return {
    startImport: (file) => startImport(panelCtx, file),
    schedulePanel, scheduleInspector, renderTabs, renderTopbar, renderViewbar, renderTools, renderLegend,
    renderAll() { schedulePanel(); scheduleInspector(); renderTabs(); renderTopbar(); renderViewbar(); renderTools(); renderLegend(); },
  };

  // ------------------------------------------------------------ dialogs
  function openSettings(c) {
    const ui = c.store.ui;
    const set = (patch) => { c.store.setUI({ prefs: { ...c.store.ui.prefs, ...patch } }); setUnitPrefs(c.store.ui.prefs); c.applyTheme(); c.refreshAll(); };
    modal({
      title: 'Settings',
      body: h('div', { class: 'stack' },
        section('Appearance', appearancePicker(ui.prefs.theme, (v) => crossfade(() => set({ theme: v }))), { fixed: true }),
        section('Units', h('div', { class: 'stack' },
          row('Lengths', selectField({ id: 'set-fmt', value: ui.prefs.lengthFormat, options: [{ value: 'decimal', label: 'Decimal (24.500 in)' }, { value: 'fraction', label: 'Fractions (24 1/2 in)' }, { value: 'ftin', label: 'Feet and inches (2′ 1/2″)' }], onChange: (v) => set({ lengthFormat: v }) })),
          row('Decimal places', selectField({ id: 'set-prec', value: ui.prefs.precision, options: [1, 2, 3, 4].map((v) => ({ value: v, label: String(v) })), onChange: (v) => set({ precision: v }) })),
          h('p', { class: 'muted' }, 'You can also type 24 1/2, 2\' 6" or 600mm into any length.')), { fixed: true }),
        section('This project', checkField({ id: 'set-gate', checked: c.store.state.workflow?.requireStressTest !== false, label: 'New frames must pass the stress test before other systems are added', onChange: (v) => { c.store.commit(v ? 'Require stress test' : 'Stop requiring stress test', (s) => { s.workflow = { ...(s.workflow || {}), requireStressTest: v }; }); c.refreshAll(); } }), { fixed: true }),
        section('Design checks', h('div', { class: 'stack' }, c.listChecks().map((r) => checkField({ id: `chk-${r.id}`, checked: !c.store.state.checks?.disabled?.[r.id], label: r.label, onChange: (v) => c.store.commit('Toggle check', (s) => { s.checks ??= { disabled: {} }; s.checks.disabled[r.id] = !v; }) }))), { id: 'set-checks', open: false })),
    });
  }

  function openHelp() {
    const keys = [
      ['Draw', [['V', 'Select'], ['N', 'Joint'], ['T', 'Tube'], ['S', 'Split a tube'], ['M', 'Measure'], ['Shift', 'Snap the angle while drawing'], ['G', 'Grid snap'], ['Esc', 'Finish or cancel']]],
      ['Edit', [['W', 'Move'], ['E', 'Rotate'], ['R', 'Rotate part 90°'], ['Del', 'Delete'], ['Ctrl+D', 'Duplicate part'], ['Ctrl+Z', 'Undo'], ['Ctrl+Y', 'Redo']]],
      ['View', [['F', 'Zoom to selection'], ['X', 'See through parts'], ['1–5', 'Switch subsystem']]]];
    const steps = [
      ['Chassis', 'Draw tubes joint to joint, or import a STEP file from SolidWorks. Run the stress test to unlock the other subsystems on a new frame.'],
      ['Dynamics', 'Set wheelbase, track and hardpoints. The suspension is solved through its full travel.'],
      ['Ergonomics', 'Add your drivers, then place the seat, pedals and wheel around them.'],
      ['Powertrain', 'Place the gearbox. The CVT, engine and half-shafts follow it.'],
      ['Library', 'Drag any part onto the car, or press Add.']];
    modal({
      title: 'Help', wide: true,
      body: h('div', { class: 'help' },
        section('How it works', h('dl', { class: 'help-steps' }, steps.map(([k, d]) => [h('dt', {}, k), h('dd', {}, d)])), { fixed: true }),
        h('p', {}, 'Click anything in the 3D view to see and edit it on the right. Drag to orbit, right-drag to pan, scroll to zoom, double-click to zoom to a point.'),
        section('Shortcuts', h('div', { class: 'help-keys' }, keys.map(([t, l]) => h('div', {}, h('h4', {}, t), h('dl', {}, l.map(([k, d]) => [h('dt', {}, h('kbd', {}, k)), h('dd', {}, d)]))))), { fixed: true }),
        section('Coordinates', h('p', {}, 'X points forward, Y to the driver\'s left and Z up, in inches. Zero is on the ground, on the centerline, at the rear axle.'), { fixed: true }),
        h('p', { class: 'muted' }, 'Design checks are based on common Baja SAE rules and are approximate. Confirm against the current rulebook, and check catalog values with your supplier.')),
    });
  }
}
