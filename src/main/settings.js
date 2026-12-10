// Small JSON settings store kept in the app's userData folder.
// Deliberately dependency-free (electron-store is ESM-only now).
const { app } = require('electron');
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

// Document types the app knows about. `media` decides how it prints:
// "letter" = 8.5x11 sheet, "label4x6" = 4x6 thermal label.
// `urlPatterns` are case-insensitive regexes tested against the CDN URL
// (and the filename). Leave them empty until the debug log shows the real
// URLs; until then, documents are classified by page size alone.
const DEFAULT_DOC_TYPES = {
  pickTicket:    { label: 'Pick ticket',    media: 'letter',   autoPrint: false, showInPanel: true, printer: '', urlPatterns: ['pick'] },
  receiptTicket: { label: 'Receipt ticket', media: 'letter',   autoPrint: false, showInPanel: true, printer: '', urlPatterns: ['receipt', 'receiv'] },
  packingSlip:   { label: 'Packing slip',   media: 'letter',   autoPrint: false, showInPanel: true, printer: '', urlPatterns: ['pack'] },
  shippingLabel: { label: 'Shipping label', media: 'label4x6', autoPrint: false, showInPanel: true, printer: '', urlPatterns: ['label', 'ship'] },
  palletId:      { label: 'Pallet ID',      media: 'label4x6', autoPrint: false, showInPanel: true, printer: '', urlPatterns: ['pallet'] },
  // Fallbacks when nothing above matches.
  otherLetter:   { label: 'Other document', media: 'letter',   autoPrint: false, showInPanel: true, printer: '', urlPatterns: [] },
  otherLabel:    { label: 'Other label',    media: 'label4x6', autoPrint: false, showInPanel: true, printer: '', urlPatterns: [] },
  // PDFs you download (order/receipt attachments). Paper size comes from the PDF.
  attachment:    { label: 'Attachment',     media: 'letter',   autoPrint: false, showInPanel: true, printer: '', urlPatterns: [] },
  // Made from the Quick Reports tab (never matched by URL).
  transactionSummary: { label: 'Transaction Summary', media: 'letter', autoPrint: false, showInPanel: true, printer: '', urlPatterns: [] },
  muLabel:       { label: 'MU Label',       media: 'label4x6', autoPrint: false, showInPanel: true, printer: '', urlPatterns: [] },
  stockStatus:   { label: 'Stock Status',   media: 'letter',   autoPrint: false, showInPanel: true, printer: '', urlPatterns: [] },
  palletHistory: { label: 'Pallet History', media: 'letter',   autoPrint: false, showInPanel: true, printer: '', urlPatterns: [] },
  receiptPutaway: { label: 'Receipt Putaway', media: 'letter', autoPrint: false, showInPanel: true, printer: '', urlPatterns: [] },
};

const DEFAULTS = {
  // Where the app opens. Change in Settings if your login URL differs.
  startUrl: 'https://app.extensiv.com/',
  // Default printer per media class; a doc type's own `printer` overrides it.
  letterPrinter: '',
  labelPrinter: '',
  // Pseudo dark mode (inverts the WMS frame). Dense view CSS is always on.
  darkMode: false,
  // Size the main order/receipt grids to reach the bottom of the window
  // instead of the fixed 2000px height from the dense CSS.
  anchorGrids: true,
  // Zoom for the main Extensiv view, in percent.
  zoom: 100,
  // GPU rendering. Only read at launch; changing it needs a restart.
  hardwareAcceleration: true,
  panelOpen: true,
  // Which side-panel tab is showing: 'docs', 'scan' (SmartScan) or 'reports'.
  panelTab: 'docs',
  scannerUrl: 'https://3w.extensiv.com/scannerapp/',
  // The Extensiv worker that makes Quick Reports (the Dakota app's Reports).
  reportsUrl: 'https://dkta-extensiv-worker.vercel.app',
  panelWidth: 440,
  // Record every captured new-tab URL to the debug log (helps tune urlPatterns).
  debugDocs: false,
  docTypes: DEFAULT_DOC_TYPES,
  windowBounds: { width: 1440, height: 900 },
};

class Settings extends EventEmitter {
  constructor() {
    super();
    this.file = path.join(app.getPath('userData'), 'settings.json');
    this.data = this.#load();
  }

  #load() {
    let saved = {};
    try {
      saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      // First run or unreadable file: start from defaults.
    }
    const merged = { ...structuredClone(DEFAULTS), ...saved };
    // Merge doc types key by key so new types added in updates show up.
    merged.docTypes = { ...structuredClone(DEFAULT_DOC_TYPES) };
    for (const [key, value] of Object.entries(saved.docTypes || {})) {
      merged.docTypes[key] = { ...(merged.docTypes[key] || {}), ...value };
    }
    return merged;
  }

  get(key) {
    return key ? this.data[key] : this.data;
  }

  set(key, value) {
    this.data[key] = value;
    this.#save();
    this.emit('change', key, value);
  }

  // Replace several keys at once (used by the settings window).
  patch(partial) {
    Object.assign(this.data, partial);
    this.#save();
    for (const [key, value] of Object.entries(partial)) this.emit('change', key, value);
  }

  #save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Settings, DEFAULTS, DEFAULT_DOC_TYPES };
