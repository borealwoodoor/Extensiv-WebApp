// Runs in every frame of the Extensiv view (nodeIntegrationInSubFrames),
// including the WMS iframe that Stylus styles also had to reach.
// Sandboxed: only `electron`'s renderer modules are available here.
const { ipcRenderer, webFrame } = require('electron');

const init = ipcRenderer.sendSync('extdesk:frame-init', location.href);

if (init && init.isExtensiv) {
  const dense = makeStyle('extdesk-dense', init.denseCss);
  const dark = makeStyle('extdesk-dark', init.darkCss);
  // Toggle with `media` rather than `disabled`: `disabled` is ignored on a
  // <style> that isn't in the document yet.
  const setDark = (on) => { dark.media = on ? 'all' : 'not all'; };
  setDark(init.darkMode);
  const styles = [dense, dark];
  // The outer app.extensiv.com page is ~1px taller than the window on every
  // screen, so macOS draws a scrollbar that steals 18px. Hide the bar on the
  // top frame only; wheel/trackpad scrolling still works if ever needed.
  if (window === window.top) styles.push(makeStyle('extdesk-shell', 'html { scrollbar-width: none !important; }'));
  whenRoot(() => {
    // Appended to <html> (not <head>) so it lands after the page's own CSS
    // and survives frameworks that rebuild <head>.
    document.documentElement.append(...styles);
    // Re-attach if something removes them.
    new MutationObserver(() => {
      for (const el of styles) if (!el.isConnected) document.documentElement.append(el);
    }).observe(document.documentElement, { childList: true });
  });

  ipcRenderer.on('extdesk:dark-mode', (_e, on) => setDark(on));

  let anchor = init.anchorGrids;
  ipcRenderer.on('extdesk:anchor-grids', (_e, on) => {
    anchor = on;
    if (!on) {
      for (const el of document.querySelectorAll(GRID_SELECTOR)) {
        el.style.removeProperty('height');
        el.style.removeProperty('box-sizing');
      }
    } else scheduleFit();
  });

  // ------------------------------------------- anchor grids to window bottom
  // The dense CSS gives the main grid a fixed 2000px height. Instead, stretch
  // each visible grid from where it starts down to the bottom of the window.
  const GRID_SELECTOR = '.wms-virtual-grid-holder .wms-grid-area-wrapper';
  const BOTTOM_GAP_PX = 8;
  const MIN_HEIGHT_PX = 240;
  let queued = false;

  function scheduleFit() {
    if (!anchor || queued || resizing) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; fitGrids(); });
  }

  function fitGrids() {
    let changed = false;
    for (const el of document.querySelectorAll(GRID_SELECTOR)) {
      if (!el.offsetParent) continue; // hidden tab
      const top = el.getBoundingClientRect().top;
      const target = Math.max(MIN_HEIGHT_PX, Math.floor(window.innerHeight - top - BOTTOM_GAP_PX));
      const current = parseFloat(el.style.getPropertyValue('height')) || 0;
      if (Math.abs(current - target) > 1) {
        el.style.setProperty('box-sizing', 'border-box', 'important');
        el.style.setProperty('height', `${target}px`, 'important');
        changed = true;
      }
    }
    // Let Kendo's grid re-measure its rows after the wrapper changed size.
    if (changed) { fitting = true; window.dispatchEvent(new Event('resize')); fitting = false; }
  }

  // While the window is being resized, Extensiv already re-lays out its grids
  // on every frame. Fitting (and the extra resize it fires) on top of that
  // doubled the work and made resizing choppy, so wait until it settles.
  const RESIZE_SETTLE_MS = 150;
  let fitting = false;
  let resizing = false;
  let resizeTimer;
  window.addEventListener('resize', () => {
    if (fitting) return;
    resizing = true;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { resizing = false; scheduleFit(); }, RESIZE_SETTLE_MS);
  });
  window.addEventListener('DOMContentLoaded', () => {
    new MutationObserver(scheduleFit).observe(document.body, { childList: true, subtree: true });
    scheduleFit();
  });

  // ------------------------------------------- resizable search-filter column
  // Drag the right edge of the filter column to resize it; double-click the
  // edge to reset. The width is remembered (per Extensiv origin).
  const FILTER_KEY = 'extdesk.filterWidth';
  const FILTER_DEFAULT = 425;
  const FILTER_MIN = 300;
  const setFilterWidth = (px) => document.documentElement.style.setProperty('--extdesk-filter-width', `${px}px`);
  const savedFilter = Number(localStorage.getItem(FILTER_KEY));
  whenRoot(() => { if (savedFilter) setFilterWidth(savedFilter); });

  function addFilterResizers() {
    for (const col of document.querySelectorAll('.new-layout-grid-filter-wrapper > .new-layout-filter-wrapper')) {
      if (col.querySelector(':scope > .extdesk-filter-resizer')) continue;
      const handle = document.createElement('div');
      handle.className = 'extdesk-filter-resizer';
      handle.title = 'Drag to resize filters (double-click to reset)';
      handle.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        handle.setPointerCapture(e.pointerId);
        handle.classList.add('dragging');
        const left = col.getBoundingClientRect().left;
        const max = Math.max(FILTER_MIN, window.innerWidth - 400); // leave room for the grid
        const move = (ev) => setFilterWidth(Math.round(Math.min(max, Math.max(FILTER_MIN, ev.clientX - left))));
        const up = () => {
          handle.classList.remove('dragging');
          handle.removeEventListener('pointermove', move);
          localStorage.setItem(FILTER_KEY, String(Math.round(col.getBoundingClientRect().width)));
          window.dispatchEvent(new Event('resize')); // grid re-measures
        };
        handle.addEventListener('pointermove', move);
        handle.addEventListener('pointerup', up, { once: true });
        handle.addEventListener('pointercancel', up, { once: true });
      });
      handle.addEventListener('dblclick', () => {
        setFilterWidth(FILTER_DEFAULT);
        localStorage.removeItem(FILTER_KEY);
        window.dispatchEvent(new Event('resize'));
      });
      col.append(handle);
    }
  }
  let resizerQueued = false;
  const scheduleResizers = () => {
    if (resizerQueued) return;
    resizerQueued = true;
    requestAnimationFrame(() => { resizerQueued = false; addFilterResizers(); });
  };
  window.addEventListener('DOMContentLoaded', () => {
    new MutationObserver(scheduleResizers).observe(document.body, { childList: true, subtree: true });
    scheduleResizers();
  });

  // ------------------------------------------------ customers for Quick Reports
  // Warehouse Manager loads its customer list from this endpoint with the
  // person's own sign-in. Read it once per WMS load and hand only each
  // customer's id and name to the app, for the Quick Reports customer picker.
  if (window !== window.top && location.pathname.toLowerCase().startsWith('/smartui')) {
    window.addEventListener('DOMContentLoaded', async () => {
      try {
        const res = await fetch('/WebUI/Shared/GlobalServices/GetCustomerFacilityList?active=true', { credentials: 'include' });
        if (!res.ok) return;
        const body = await res.json();
        const list = (Array.isArray(body?.customers) ? body.customers : [])
          .map((c) => ({ id: c?.id, name: c?.name }));
        if (list.length) ipcRenderer.send('extdesk:customers', list);
      } catch { /* not signed in yet, or Extensiv changed: the panel keeps its last list */ }
    });
  }

  // --------------------------------------------------------- userscripts
  // Files from the app's userscripts folder whose @match fits this frame.
  window.addEventListener('DOMContentLoaded', () => {
    for (const script of init.userscripts || []) {
      webFrame.executeJavaScript(`try {\n${script.code}\n} catch (e) { console.error('[userscript ${script.name}]', e); }`)
        .catch((err) => console.error(`[userscript ${script.name}]`, err));
    }
  });
}

function makeStyle(id, css) {
  const el = document.createElement('style');
  el.id = id;
  el.textContent = css;
  return el;
}

function whenRoot(fn) {
  if (document.documentElement) return fn();
  const obs = new MutationObserver(() => {
    if (document.documentElement) { obs.disconnect(); fn(); }
  });
  obs.observe(document, { childList: true });
}
