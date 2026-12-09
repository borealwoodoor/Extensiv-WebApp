// Captures documents that Extensiv opens in a new tab (pick tickets, receipt
// tickets, packing slips, shipping labels, pallet IDs), classifies them,
// keeps them for the side panel, and auto-prints when configured.
const { app, BrowserWindow } = require('electron');
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { printPdf } = require('./printing');

const MAX_DOCS = 50;
const KEEP_FILES_DAYS = 7;
// A blank tab waiting for Extensiv to point it at the document. If it never
// navigates (Extensiv wrote into it directly), it is shown as a normal window.
const BLANK_TAB_TIMEOUT_MS = 60_000;

class DocumentManager extends EventEmitter {
  constructor(settings, session) {
    super();
    this.settings = settings;
    this.session = session;
    this.docs = [];
    this.dir = path.join(app.getPath('userData'), 'documents');
    this.logFile = path.join(app.getPath('userData'), 'logs', 'documents.log');
    fs.mkdirSync(this.dir, { recursive: true });
    fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
    this.#purgeOldFiles();
    this.#watchDownloads();
  }

  // ---------------------------------------------------------------- capture

  /**
   * Hook a webContents (the Extensiv view) so new tabs never leave the app.
   * `openInApp(url)` is called for new tabs that are not documents.
   */
  attach(contents, openInApp) {
    contents.setWindowOpenHandler(({ url }) => {
      this.#log({ event: 'window-open', url });

      if (/^https?:/i.test(url)) {
        this.captureUrl(url, { openInApp });
        return { action: 'deny' };
      }

      // Extensiv builds the PDF in the WMS frame and opens it as a blob: URL.
      if (/^blob:/i.test(url)) {
        this.captureBlob(contents, url, { openInApp });
        return { action: 'deny' };
      }

      // window.open('') / about:blank: Extensiv opens the tab first and sets
      // its location once the document is generated. Let it open hidden and
      // capture the URL it navigates to.
      if (!url || url === 'about:blank') {
        return {
          action: 'allow',
          overrideBrowserWindowOptions: {
            show: false,
            webPreferences: { sandbox: true, contextIsolation: true },
          },
        };
      }

      return { action: 'deny' };
    });

    contents.on('did-create-window', (win) => {
      let done = false;
      const finish = (url) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (/^blob:/i.test(url)) this.captureBlob(contents, url, { openInApp });
        else if (url) this.captureUrl(url, { openInApp });
        if (!win.isDestroyed()) win.destroy();
      };
      const isTarget = (url) => /^(https?|blob):/i.test(url);
      win.webContents.on('will-navigate', (e, url) => {
        if (isTarget(url)) { e.preventDefault(); finish(url); }
      });
      win.webContents.on('did-start-navigation', (details) => {
        if (details.isMainFrame && isTarget(details.url)) finish(details.url);
      });
      win.webContents.on('will-redirect', (e, url) => {
        if (isTarget(url)) { e.preventDefault(); finish(url); }
      });
      const timer = setTimeout(() => {
        if (done || win.isDestroyed()) return;
        done = true;
        this.#log({ event: 'blank-tab-timeout' });
        win.show(); // Content was written straight into the tab; show it as-is.
      }, BLANK_TAB_TIMEOUT_MS);
      win.on('closed', () => clearTimeout(timer));
    });
  }

  /**
   * A blob: URL only resolves inside the origin that created it, so read it
   * from that frame (e.g. the 3w.extensiv.com WMS iframe) and hand the bytes
   * back here. The page's `pageUrl` is kept as a classification hint.
   */
  async captureBlob(contents, url, { openInApp } = {}) {
    let origin;
    try { origin = new URL(url.slice(5)).origin; } catch { origin = null; }
    const frames = contents.mainFrame.framesInSubtree.filter((f) => !origin || f.origin === origin);
    const READ_BLOB = `(async () => {
      const r = await fetch(${JSON.stringify(url)});
      const b = await r.blob();
      const buf = new Uint8Array(await b.arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
      return { type: b.type, data: btoa(s), pageUrl: location.href, pageTitle: document.title };
    })()`;

    for (const frame of frames) {
      try {
        const r = await frame.executeJavaScript(READ_BLOB);
        const bytes = Buffer.from(r.data, 'base64');
        this.#log({ event: 'blob-read', url, type: r.type, bytes: bytes.length, pageUrl: r.pageUrl, pageTitle: r.pageTitle });
        if (bytes.subarray(0, 5).toString() === '%PDF-') {
          await this.addPdf(bytes, { url, fileName: '', pageUrl: r.pageUrl });
        } else {
          openInApp?.(url); // Not a PDF (an HTML blob?): show it as-is.
        }
        return;
      } catch (err) {
        this.#log({ event: 'blob-read-failed', url, frame: frame.url, error: String(err) });
      }
    }
    this.#log({ event: 'blob-unreadable', url, frames: frames.length });
  }

  /** Fetch a URL and decide whether it is a document or just a page. */
  async captureUrl(url, opts = {}) {
    try {
      await this.#capture(url, opts);
    } catch (err) {
      // Never lose a tab: if anything goes wrong, show it in an app window.
      this.#log({ event: 'capture-failed', url, error: String(err) });
      console.error('[docs] capture failed', url, err);
      opts.openInApp?.(url);
    }
  }

  async #capture(url, { openInApp } = {}) {
    let res;
    try {
      // session.fetch carries the Extensiv login cookies.
      res = await this.session.fetch(url, { redirect: 'follow' });
    } catch (err) {
      this.#log({ event: 'fetch-failed', url, error: String(err) });
      openInApp?.(url);
      return;
    }
    // session.fetch can leave res.url empty; fall back to the requested URL.
    const finalUrl = res.url || url;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const disposition = res.headers.get('content-disposition') || '';
    this.#log({ event: 'fetched', url, finalUrl, status: res.status, contentType, disposition });

    if (!res.ok) { openInApp?.(url); return; }

    if (contentType.includes('application/pdf') || /\.pdf\b/i.test(disposition) || /\.pdf$/i.test(new URL(finalUrl).pathname)) {
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.subarray(0, 5).toString() === '%PDF-') {
        await this.addPdf(bytes, { url: finalUrl, fileName: fileNameFrom(disposition, finalUrl) });
        return;
      }
    }

    // A printable HTML page served from a document host: render it to PDF.
    if (contentType.includes('text/html') && this.#isDocumentHost(finalUrl)) {
      try {
        const bytes = await this.#renderHtmlToPdf(finalUrl);
        await this.addPdf(bytes, { url: finalUrl, fileName: fileNameFrom('', finalUrl, '.pdf') });
        return;
      } catch (err) {
        this.#log({ event: 'render-failed', url, error: String(err) });
      }
    }

    // Anything else (a normal Extensiv screen, help page...) opens in-app.
    openInApp?.(url);
  }

  #isDocumentHost(url) {
    const hosts = this.settings.get('documentHosts') || [];
    if (!hosts.length) return false;
    const host = new URL(url).hostname;
    return hosts.some((h) => host === h || host.endsWith(`.${h}`));
  }

  #watchDownloads() {
    // Covers a CDN that serves the document as an attachment download.
    this.session.on('will-download', (event, item) => {
      const name = item.getFilename();
      if (item.getMimeType() !== 'application/pdf' && !/\.pdf$/i.test(name)) return;
      const savePath = path.join(this.dir, `dl-${Date.now()}-${safeName(name)}`);
      item.setSavePath(savePath);
      item.once('done', async (_e, state) => {
        this.#log({ event: 'download', url: item.getURL(), state, name });
        if (state !== 'completed') return;
        const bytes = fs.readFileSync(savePath);
        fs.rmSync(savePath, { force: true });
        await this.addPdf(bytes, { url: item.getURL(), fileName: name });
      });
    });
  }

  async #renderHtmlToPdf(url) {
    const win = new BrowserWindow({
      show: false,
      webPreferences: { session: this.session, sandbox: true, contextIsolation: true },
    });
    try {
      await win.loadURL(url);
      return await win.webContents.printToPDF({ pageSize: 'Letter', printBackground: true });
    } finally {
      win.destroy();
    }
  }

  // --------------------------------------------------------------- documents

  async addPdf(bytes, { url, fileName, pageUrl = '' }) {
    const id = crypto.randomUUID();
    const filePath = path.join(this.dir, `${id}.pdf`);
    fs.writeFileSync(filePath, bytes);

    const pageSize = readPageSize(bytes);
    const info = readPdfInfo(bytes);
    // Blob URLs say nothing, so the PDF's own title/subject and the Extensiv
    // screen it came from are matched too.
    const hints = [info.title, info.subject, info.keywords, pageUrl].filter(Boolean).join(' ');
    if (!fileName) fileName = info.title ? `${safeName(info.title)}.pdf` : 'document.pdf';
    const type = this.classify(`${url} ${hints}`, fileName, pageSize);
    const typeCfg = this.settings.get('docTypes')[type];
    const doc = {
      id,
      url,
      fileName,
      filePath,
      type,
      typeLabel: typeCfg.label,
      media: typeCfg.media,
      pageSize,
      createdAt: Date.now(),
      status: 'new', // new | printing | printed | error
      error: null,
      printedTo: null,
    };
    this.docs.unshift(doc);
    for (const old of this.docs.splice(MAX_DOCS)) fs.rmSync(old.filePath, { force: true });
    this.#log({ event: 'document', id, url, fileName, pageSize, info, pageUrl, type, file: filePath });

    this.emit('updated');
    if (typeCfg.showInPanel || !typeCfg.autoPrint) this.emit('focus', id);
    if (typeCfg.autoPrint) await this.print(id);
    return doc;
  }

  /**
   * Pick a doc type. URL/file-name patterns first, but a type is only
   * accepted if its media agrees with the PDF's actual page size, so a
   * loose pattern can't send a 4x6 label to the letter printer.
   */
  classify(url, fileName, pageSize) {
    const types = this.settings.get('docTypes');
    const media = pageSize?.media; // undefined if the size couldn't be read
    let haystack = `${url} ${fileName || ''}`;
    try { haystack = decodeURIComponent(haystack); } catch { /* keep raw */ }

    for (const [key, cfg] of Object.entries(types)) {
      if (key.startsWith('other')) continue;
      if (media && cfg.media !== media) continue;
      const hit = (cfg.urlPatterns || []).some((p) => {
        try { return new RegExp(p, 'i').test(haystack); } catch { return false; }
      });
      if (hit) return key;
    }
    return media === 'label4x6' ? 'otherLabel' : 'otherLetter';
  }

  printerFor(doc) {
    const cfg = this.settings.get('docTypes')[doc.type] || {};
    if (cfg.printer) return cfg.printer;
    return doc.media === 'label4x6' ? this.settings.get('labelPrinter') : this.settings.get('letterPrinter');
  }

  async print(id, printerOverride) {
    const doc = this.get(id);
    if (!doc) throw new Error('Unknown document');
    const printer = printerOverride ?? this.printerFor(doc);
    doc.status = 'printing';
    doc.error = null;
    this.emit('updated');
    try {
      await printPdf(doc.filePath, printer, doc.media);
      doc.status = 'printed';
      doc.printedTo = printer || 'System default';
      this.#log({ event: 'printed', id, printer: doc.printedTo, media: doc.media });
    } catch (err) {
      doc.status = 'error';
      doc.error = err.message || String(err);
      this.#log({ event: 'print-failed', id, printer, error: doc.error });
    }
    this.emit('updated');
  }

  /** Change a document's type by hand (from the panel). */
  setType(id, type) {
    const doc = this.get(id);
    const cfg = this.settings.get('docTypes')[type];
    if (!doc || !cfg) return;
    doc.type = type;
    doc.typeLabel = cfg.label;
    doc.media = cfg.media;
    this.emit('updated');
  }

  remove(id) {
    const i = this.docs.findIndex((d) => d.id === id);
    if (i === -1) return;
    const [doc] = this.docs.splice(i, 1);
    fs.rmSync(doc.filePath, { force: true });
    this.emit('updated');
  }

  get(id) {
    return this.docs.find((d) => d.id === id);
  }

  list() {
    return this.docs.map(({ filePath, ...d }) => ({ ...d, fileUrl: `file://${filePath.replace(/\\/g, '/').replace(/^([A-Za-z]:)/, '/$1')}`, printer: this.printerFor(d) }));
  }

  // ---------------------------------------------------------------- helpers

  #log(entry) {
    if (!this.settings.get('debugDocs')) return;
    const line = JSON.stringify({ t: new Date().toISOString(), ...entry });
    fs.appendFile(this.logFile, `${line}\n`, () => {});
    console.log('[docs]', line);
  }

  #purgeOldFiles() {
    const cutoff = Date.now() - KEEP_FILES_DAYS * 86_400_000;
    for (const f of fs.readdirSync(this.dir)) {
      const p = path.join(this.dir, f);
      try { if (fs.statSync(p).mtimeMs < cutoff) fs.rmSync(p, { force: true }); } catch { /* ignore */ }
    }
  }
}

// Read the first page's MediaBox to tell a 4x6 label from a letter sheet.
// Returns null when the box is inside a compressed object stream.
function readPageSize(bytes) {
  const text = bytes.toString('latin1');
  const m = text.match(/\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/);
  if (!m) return null;
  const [x0, y0, x1, y1] = m.slice(1).map(Number);
  const w = Math.abs(x1 - x0) / 72;
  const h = Math.abs(y1 - y0) / 72;
  const short = Math.min(w, h);
  const long = Math.max(w, h);
  // 4x6 in = 288x432 pt. Anything up to ~5x7 counts as a label.
  const media = short <= 5 && long <= 7.5 ? 'label4x6' : 'letter';
  return { widthIn: +w.toFixed(2), heightIn: +h.toFixed(2), media };
}

// Pull Title/Subject/Keywords/Creator/Producer from the PDF's Info dictionary
// when it isn't compressed. Handles (literal) and <FEFF hex> strings.
function readPdfInfo(bytes) {
  const text = bytes.toString('latin1');
  const out = {};
  for (const key of ['Title', 'Subject', 'Keywords', 'Creator', 'Producer']) {
    const lit = text.match(new RegExp(`/${key}\\s*\\(((?:\\\\.|[^\\\\)])*)\\)`));
    const hex = text.match(new RegExp(`/${key}\\s*<([0-9A-Fa-f\\s]+)>`));
    let value = null;
    if (lit) value = lit[1].replace(/\\([()\\])/g, '$1');
    else if (hex) value = decodeHexString(hex[1].replace(/\s+/g, ''));
    if (value) out[key.toLowerCase()] = value.replace(/^\uFEFF/, '').trim();
  }
  return out;
}

function decodeHexString(hex) {
  const buf = Buffer.from(hex, 'hex');
  if (buf[0] === 0xfe && buf[1] === 0xff) return buf.subarray(2).swap16().toString('utf16le');
  return buf.toString('latin1');
}

function fileNameFrom(disposition, url, ext = '') {
  const m = disposition.match(/filename\*?=(?:UTF-8'')?"?([^";]+)"?/i);
  if (m) { try { return decodeURIComponent(m[1]); } catch { return m[1]; } }
  const base = path.basename(new URL(url).pathname) || 'document';
  return ext && !base.toLowerCase().endsWith(ext) ? base + ext : base;
}

function safeName(name) {
  return name.replace(/[^\w.-]+/g, '_').slice(0, 80);
}

module.exports = { DocumentManager, readPageSize, readPdfInfo };
