import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeRendererSource, validatedRadarInput, validatedMarkReadInput, RuntimeUi } from '../../../compat/runtime-ui.mjs';

const require = createRequire(import.meta.url);

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..', '..', '..');

test('makeRendererSource compiles widget and theme cleanly with isolated globals', () => {
  const widget = readFileSync(join(ROOT, 'compat', 'radar-widget.cjs'), 'utf8');
  const theme = readFileSync(join(ROOT, 'compat', 'theme.cjs'), 'utf8');
  const source = makeRendererSource(widget, theme, 'owner-token-1', 12345);
  assert.ok(source.includes('__agRadarRuntimeCallV1_ownertoken1'));
  assert.ok(source.includes('window.__agRadarThemeFactory'));
  assert.ok(!source.includes('__agPulse'));
  assert.doesNotThrow(() => new Function(source));
});

test('input validators sanitize conversation IDs and flags', () => {
  const id = '2AB056C4-0D73-416F-8F34-1D22473C7D5D';
  assert.deepEqual(validatedRadarInput({ activeConversationId: id, focused: false }), {
    activeConversationId: id.toLowerCase(),
    focused: false,
  });
  assert.deepEqual(validatedRadarInput({ activeConversationId: 'bad-id' }), {
    activeConversationId: null,
    focused: true,
  });
  assert.deepEqual(validatedMarkReadInput({ conversationIds: [id, 'bad'], all: false }), {
    conversationId: null,
    conversationIds: [id.toLowerCase()],
    all: false,
  });
});

test('sidecar manifest stays headless without auxiliary web UI', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, 'sidecars', 'panel', 'sidecar.json'), 'utf8'));
  assert.equal(manifest.has_web_ui, false);
  assert.equal(manifest.ui_config, undefined);
});

test('RuntimeUi distinguishes missing DevToolsActivePort while staying in reconnecting state', async () => {
  const ui = new RuntimeUi({
    snapshot: async () => ({ connection: 'live', items: [], totals: {} }),
    source: 'safe-widget',
    discover: async () => {
      const err = new Error('ENOENT: no such file or directory');
      err.code = 'ENOENT';
      throw err;
    },
  });
  await ui.tick();
  assert.equal(ui.health.state, 'reconnecting');
  assert.equal(ui.health.code, 'cdp-port-missing');
  await ui.stop();
});

test('radar-widget attributes scheduled tasks to their projectId/sidecarId rather than cloud repoNames and supports virtualized sidebar rows', async () => {
  const installWidget = require('../../../compat/radar-widget.cjs');

  class FakeEl {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.attributes = new Map();
      this.children = [];
      this.parentElement = null;
      this.style = { setProperty: () => {}, removeProperty: () => {} };
      this.dataset = {};
      this.shadowRoot = null;
      this.isConnected = true;
      this.className = '';
      this.id = '';
      this._innerHTML = '';
      this.listeners = new Map();
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); }
    appendChild(child) {
      if (child.parentElement) child.parentElement.children = child.parentElement.children.filter(c => c !== child);
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this);
      this.parentElement = null;
      this.isConnected = false;
    }
    attachShadow() {
      this.shadowRoot = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
      return this.shadowRoot;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    getBoundingClientRect() { return { width: 28, height: 18, top: 10, right: 200 }; }
    matchesSimple(part) {
      if (part === '[data-testid="project-header"]') return this.getAttribute('data-testid') === 'project-header';
      if (part === '[data-sidebar-section-drop-id]') return this.hasAttribute('data-sidebar-section-drop-id');
      if (part === '.group\\/header') return this.className.includes('group/header');
      if (part === '[data-index]') return this.hasAttribute('data-index');
      if (part === 'a[href*="/c/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').includes('/c/');
      if (part === '[data-testid="section-header"]') return this.getAttribute('data-testid') === 'section-header';
      if (part === '[role="navigation"][aria-label="Sidebar"]') return this.getAttribute('role') === 'navigation' && this.getAttribute('aria-label') === 'Sidebar';
      return false;
    }
    closest(selector) {
      for (const part of selector.split(',').map(s => s.trim())) {
        let cur = this;
        while (cur) {
          if (cur.matchesSimple(part)) return cur;
          cur = cur.parentElement;
        }
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const parts = selector.split(',').map(s => s.trim());
      const walk = node => {
        for (const ch of node.children) {
          if (parts.some(p => ch.matchesSimple(p))) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    set innerHTML(v) { this._innerHTML = v; }
    get innerHTML() { return this._innerHTML; }
  }

  const makeHeaderRow = (index, dropId, label, expanded = 'false') => {
    const row = new FakeEl('div');
    row.setAttribute('data-index', index);
    row.setAttribute('data-sidebar-section-drop-id', dropId);
    const group = new FakeEl('div');
    group.className = 'group/header';
    const btn = new FakeEl('button');
    btn.setAttribute('data-testid', 'project-header');
    btn.setAttribute('data-project-label', label);
    btn.setAttribute('aria-expanded', expanded);
    group.appendChild(btn);
    row.appendChild(group);
    return { row, group, btn };
  };

  const makeLinkRow = (index, convId) => {
    const row = new FakeEl('div');
    row.setAttribute('data-index', index);
    const a = new FakeEl('a');
    a.setAttribute('href', `/c/${convId}`);
    row.appendChild(a);
    return row;
  };

  const rootDoc = new FakeEl('html');
  const head = new FakeEl('head');
  const nav = new FakeEl('nav');
  nav.setAttribute('role', 'navigation');
  nav.setAttribute('aria-label', 'Sidebar');
  rootDoc.appendChild(head);
  rootDoc.appendChild(nav);

  const cloudProj = makeHeaderRow(1, '99999999-9999-4999-8999-999999999999', '1swei/agent-workspace', 'false');
  const cronProj = makeHeaderRow(2, '545526e6-7880-4001-862c-d74992124ae3', 'daily-projects-github-sync', 'false');
  const renamedProj = makeHeaderRow(3, 'be62cf0b-28dd-4c9c-9ad4-dc83075d094a', '滚滚大冲锋', 'true');
  const renamedConvId = 'f20ac674-a2e7-4c36-b68f-0ea36a89676e';
  const renamedLinkRow = makeLinkRow(4, renamedConvId);

  nav.appendChild(cloudProj.row);
  nav.appendChild(cronProj.row);
  nav.appendChild(renamedProj.row);
  nav.appendChild(renamedLinkRow);

  const cronConvId = '296d84a7-14fb-4bce-8c04-4caca7a416eb';
  let snapshot = {
    connection: 'live',
    totals: { running: 0, waiting: 0, done: 2, error: 0 },
    items: [
      {
        id: cronConvId,
        title: 'Daily Projects GitHub Sync',
        state: 'done',
        completedAt: 1_700_000_000_000,
        modifiedAt: 1_700_000_000_000,
        folderNames: ['projects'],
        repoNames: ['1swei/agent-workspace'],
        projectId: '545526e6-7880-4001-862c-d74992124ae3',
        sidecarId: 'daily-projects-github-sync',
      },
      {
        id: renamedConvId,
        title: 'Initialize Project Monster Dash',
        state: 'done',
        completedAt: 1_700_000_000_000,
        modifiedAt: 1_700_000_000_000,
        folderNames: ['怪物大冲锋'],
        repoNames: ['1swei/agent-workspace'],
        projectId: null,
        sidecarId: null,
      },
    ],
  };

  const savedGlobals = {
    window: globalThis.window,
    document: globalThis.document,
    location: globalThis.location,
    MutationObserver: globalThis.MutationObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };

  globalThis.location = { pathname: '/' };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.document = {
    documentElement: rootDoc,
    head,
    hidden: false,
    visibilityState: 'visible',
    hasFocus: () => false,
    getElementById: id => (id === 'ag-radar-host-css' ? head.children.find(c => c.id === id) || null : null),
    createElement: tag => new FakeEl(tag),
    querySelectorAll: sel => rootDoc.querySelectorAll(sel),
    querySelector: sel => rootDoc.querySelector(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.window = {
    agRadarHost: {
      getRadar: async () => snapshot,
      markRead: async () => snapshot,
      report: () => {},
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  try {
    installWidget();
    await new Promise(r => setTimeout(r, 15));

    // Scheduled task badge must mount on daily-projects-github-sync, NOT on 1swei/agent-workspace.
    assert.equal(cloudProj.group.hasAttribute('data-ag-radar-has-badge'), false);
    assert.equal(cronProj.group.hasAttribute('data-ag-radar-has-badge'), true);
    // Virtualized sibling link row under renamed project must attribute conversation to 滚滚大冲锋.
    assert.equal(renamedProj.group.hasAttribute('data-ag-radar-has-badge'), true);

    // Even when daily-projects-github-sync is scrolled out of the virtualized list,
    // its task must NOT fall back to 1swei/agent-workspace when projectId differs.
    cronProj.row.remove();
    const unseenCronId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    snapshot = {
      connection: 'live',
      totals: { running: 1, waiting: 0, done: 0, error: 0 },
      items: [
        {
          id: unseenCronId,
          title: 'Daily Projects GitHub Sync',
          state: 'running',
          startedAt: 1_700_000_000_000,
          modifiedAt: 1_700_000_000_000,
          folderNames: ['projects'],
          repoNames: ['1swei/agent-workspace'],
          projectId: '77777777-7777-4777-8777-777777777777',
          sidecarId: 'unseen-cron-job',
        },
      ],
    };
    globalThis.window.addEventListener = () => {};
    // Trigger refresh via focus listener or direct dispose + reinstall with new snapshot.
    globalThis.window.__agRadarDispose?.();
    installWidget();
    await new Promise(r => setTimeout(r, 15));
    assert.equal(cloudProj.group.hasAttribute('data-ag-radar-has-badge'), false);
  } finally {
    globalThis.window?.__agRadarDispose?.();
    for (const [k, v] of Object.entries(savedGlobals)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});

test('radar-widget follows documentElement.lang live and finds localized sidebar', async () => {
  const installWidget = require('../../../compat/radar-widget.cjs');

  class FakeEl {
    constructor(tag = 'div') {
      this.tagName = tag.toUpperCase();
      this.attributes = new Map();
      this.children = [];
      this.parentElement = null;
      this.style = { setProperty: () => {}, removeProperty: () => {} };
      this.dataset = {};
      this.shadowRoot = null;
      this.isConnected = true;
      this.className = '';
      this.id = '';
      this.textContent = '';
      this._innerHTML = '';
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); }
    appendChild(child) {
      if (child.parentElement) child.parentElement.children = child.parentElement.children.filter(c => c !== child);
      child.parentElement = this;
      this.children.push(child);
      return child;
    }
    remove() {
      if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(c => c !== this);
      this.parentElement = null;
      this.isConnected = false;
    }
    attachShadow() {
      this.shadowRoot = { innerHTML: '', querySelector: () => null, querySelectorAll: () => [] };
      return this.shadowRoot;
    }
    addEventListener() {}
    getBoundingClientRect() { return { width: 28, height: 18, top: 10, right: 200 }; }
    matchesSimple(part) {
      if (part === '[data-testid="project-header"]') return this.getAttribute('data-testid') === 'project-header';
      if (part === '[data-sidebar-section-drop-id]') return this.hasAttribute('data-sidebar-section-drop-id');
      if (part === '.group\\/header') return this.className.includes('group/header');
      if (part === '.group\\/section-header') return this.className.includes('group/section-header');
      if (part === '[data-index]') return this.hasAttribute('data-index');
      if (part === 'a[href*="/c/"]') return this.tagName === 'A' && (this.getAttribute('href') || '').includes('/c/');
      if (part === '[data-testid="section-header"]') return this.getAttribute('data-testid') === 'section-header';
      if (part === '[role="navigation"][aria-label="Sidebar"]') return this.getAttribute('role') === 'navigation' && this.getAttribute('aria-label') === 'Sidebar';
      if (part === '[role="navigation"]') return this.getAttribute('role') === 'navigation';
      if (part === '[role="navigation"].bg-sidebar') return this.getAttribute('role') === 'navigation' && this.className.includes('bg-sidebar');
      if (part === 'span.truncate') return this.tagName === 'SPAN' && this.className.includes('truncate');
      if (part === '[data-testid="new-conversation-button"]') return this.getAttribute('data-testid') === 'new-conversation-button';
      if (part === '[data-testid="sidebar-add-project-button"]') return this.getAttribute('data-testid') === 'sidebar-add-project-button';
      return false;
    }
    closest(selector) {
      for (const part of selector.split(',').map(s => s.trim())) {
        let cur = this;
        while (cur) {
          if (cur.matchesSimple(part)) return cur;
          cur = cur.parentElement;
        }
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const parts = selector.split(',').map(s => s.trim());
      const walk = node => {
        for (const ch of node.children) {
          if (parts.some(p => ch.matchesSimple(p))) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    set innerHTML(v) { this._innerHTML = v; }
    get innerHTML() { return this._innerHTML; }
  }

  const rootDoc = new FakeEl('html');
  rootDoc.lang = 'en';
  rootDoc.setAttribute('lang', 'en');
  const head = new FakeEl('head');
  const nav = new FakeEl('div');
  nav.setAttribute('role', 'navigation');
  nav.setAttribute('aria-label', '边栏');
  nav.className = 'bg-sidebar';
  const sectionHeader = new FakeEl('div');
  sectionHeader.className = 'group/section-header';
  const projectsSpan = new FakeEl('span');
  projectsSpan.className = 'truncate';
  projectsSpan.textContent = '项目';
  sectionHeader.appendChild(projectsSpan);
  nav.appendChild(sectionHeader);
  const row = new FakeEl('div');
  row.setAttribute('data-index', '1');
  row.setAttribute('data-sidebar-section-drop-id', '11111111-1111-4111-8111-111111111111');
  const group = new FakeEl('div');
  group.className = 'group/header';
  const btn = new FakeEl('button');
  btn.setAttribute('data-testid', 'project-header');
  btn.setAttribute('data-project-label', 'demo');
  btn.setAttribute('aria-expanded', 'false');
  group.appendChild(btn);
  row.appendChild(group);
  nav.appendChild(row);
  rootDoc.appendChild(head);
  rootDoc.appendChild(nav);

  const observers = [];
  const reports = [];
  const saved = {
    window: globalThis.window,
    document: globalThis.document,
    location: globalThis.location,
    localStorage: globalThis.localStorage,
    MutationObserver: globalThis.MutationObserver,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };

  globalThis.localStorage = { getItem: () => 'zh-CN' }; // stale preference must be ignored
  globalThis.location = { pathname: '/' };
  globalThis.MutationObserver = class {
    constructor(cb) { this.cb = cb; this.opts = null; observers.push(this); }
    observe(_target, opts) { this.opts = opts; }
    disconnect() { this.disconnected = true; }
  };
  globalThis.requestAnimationFrame = () => 1;
  globalThis.cancelAnimationFrame = () => {};
  globalThis.document = {
    documentElement: rootDoc,
    head,
    hidden: false,
    visibilityState: 'visible',
    hasFocus: () => false,
    getElementById: id => (id === 'ag-radar-host-css' ? head.children.find(c => c.id === id) || null : null),
    createElement: tag => new FakeEl(tag),
    querySelectorAll: sel => rootDoc.querySelectorAll(sel),
    querySelector: sel => rootDoc.querySelector(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  globalThis.window = {
    agRadarHost: {
      getRadar: async () => ({
        connection: 'live',
        totals: { running: 1, waiting: 0, done: 0, error: 0 },
        items: [{
          id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          title: 'Build',
          state: 'running',
          startedAt: Date.now() - 5000,
          modifiedAt: Date.now(),
          projectId: '11111111-1111-4111-8111-111111111111',
          folderNames: ['demo'],
        }],
      }),
      markRead: async () => ({}),
      report: info => reports.push(info),
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  try {
    installWidget();
    await new Promise(r => setTimeout(r, 15));

    const mounted = reports.find(r => r.stage === 'mounted');
    assert.equal(mounted?.sidebarFound, true, 'must locate sidebar even with localized aria-label="边栏"');
    assert.equal(group.hasAttribute('data-ag-radar-has-badge'), true);
    const globalSlot = sectionHeader.children.find(c => c.hasAttribute('data-ag-radar-global'));
    assert.ok(globalSlot, 'must locate Projects section header with Chinese text "项目"');
    assert.ok(globalSlot.shadowRoot.innerHTML.includes('Parallel Tasks') || globalSlot.shadowRoot.innerHTML.includes('1 running'), 'must follow html[lang="en"], ignoring stale localStorage zh-CN');

    const langObs = observers.find(o => o.opts?.attributeFilter?.includes('lang'));
    assert.ok(langObs, 'must observe lang attribute on documentElement');
    rootDoc.lang = 'zh-CN';
    rootDoc.setAttribute('lang', 'zh-CN');
    langObs.cb();
    assert.ok(globalSlot.shadowRoot.innerHTML.includes('1 运行中'), 'must switch immediately to zh-CN when AGY switches html lang');

    rootDoc.lang = 'zh-TW';
    rootDoc.setAttribute('lang', 'zh-TW');
    langObs.cb();
    assert.ok(globalSlot.shadowRoot.innerHTML.includes('1 執行中'), 'must switch immediately to zh-TW when AGY switches html lang');
  } finally {
    globalThis.window?.__agRadarDispose?.();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete globalThis[k];
      else globalThis[k] = v;
    }
  }
});
