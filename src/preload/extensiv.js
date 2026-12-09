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
  whenRoot(() => {
    // Appended to <html> (not <head>) so it lands after the page's own CSS
    // and survives frameworks that rebuild <head>.
    document.documentElement.append(dense, dark);
    // Re-attach if something removes them.
    new MutationObserver(() => {
      if (!dense.isConnected) document.documentElement.append(dense);
      if (!dark.isConnected) document.documentElement.append(dark);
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
    if (!anchor || queued) return;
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

  let fitting = false;
  window.addEventListener('resize', () => { if (!fitting) scheduleFit(); });
  window.addEventListener('DOMContentLoaded', () => {
    new MutationObserver(scheduleFit).observe(document.body, { childList: true, subtree: true });
    scheduleFit();
  });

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
