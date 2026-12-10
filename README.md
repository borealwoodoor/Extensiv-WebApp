# DW Extensiv Integration

A dedicated desktop app (Electron) for Extensiv. It loads the live site, keeps
everything in one window, and adds:

- **Document panel**: pick tickets, receipt tickets, packing slips, shipping
  labels and pallet IDs that Extensiv opens in a new tab appear in a side panel
  instead, with a preview and a Print button.
- **Auto-print per document type**: send a document straight to its printer as
  soon as it arrives, with no dialog. Letter (8.5×11) and 4×6 label documents
  each have their own default printer, and every type can override it.
- **Dense view (always on)** and **dark mode (toggle)**, from the former
  Stylus styles, applied in every frame including the WMS iframe.
- **Anchored grids**: order/receipt grids stretch to the bottom of the window
  instead of a fixed height.
- **Resizable search filters**: drag the right edge of the Find Orders /
  Find Receipts filter column to widen it (double-click to reset); the
  filter boxes stretch to fill it. The width is remembered.
- **Dakota Warehouse branding**: our logo replaces Extensiv's on the top-bar
  home button, and the single-facility picker beside it is hidden
  (`src/inject/dense.css`; images in `src/inject/img/`).
- **Smooth window resizing**: Extensiv's screens hold their size while you
  drag the window edge and snap to the new size when you let go.
- **SmartScan in the side panel**: a SmartScan tab next to Documents runs
  Extensiv's scanner app (`3w.extensiv.com/scannerapp/`) beside the main
  screen, with the same login. It stays loaded when you switch tabs, and what
  it prints lands in Documents. It signs in through 3PL Warehouse Manager, so
  it waits until that has loaded once. Ctrl/Cmd+1 / 2 switch tabs. Its
  scan-gun-only header controls are trimmed (`src/inject/smartscan.css`) and
  it follows Dark Mode (`src/inject/smartscan-dark.css`).
- **Userscripts**: your own JavaScript, run in Extensiv pages.

Runs on macOS and Windows.

## Run it

```bash
npm install
npm start
```

Sign in once; the login is kept between launches.

| Shortcut | Action |
|---|---|
| Ctrl/Cmd + , | Settings |
| Ctrl/Cmd + \\ | Show/hide document panel |
| Ctrl/Cmd + Shift + D | Dark mode |
| Ctrl/Cmd + [ / ] (Alt+←/→ on Windows) | Back / forward |

## How documents are captured

When Extensiv opens a new tab, the app stops it from opening and fetches the
URL with your login. Two patterns are handled: a blank tab that is pointed at
the CDN once the document is ready, and a tab opened straight at the CDN URL.
A CDN response that is a download is handled too.

- **PDF** → saved, classified, shown in the panel and/or auto-printed.
- **Anything else** (another Extensiv screen, a help page) → opens in an app
  window with the same login, never in your browser.

**Classification.** The PDF's page size decides Letter vs 4×6. Then each
type's **URL patterns** (regexes in Settings › Document types) are matched
against the URL and file name to tell, say, a pick ticket from a packing slip.
A pattern only counts if the page size fits the type, so a loose pattern can't
send a label to the letter printer. Unmatched documents fall back to
"Other document" / "Other label", and you can change a document's type from
the panel.

The default patterns (`pick`, `receipt`, `pack`, `label`, `pallet`) are
guesses. To tune them:

1. Tools › **Log Captured Documents** (on)
2. Generate one of each document
3. Tools › **Open Document Log**: each line has the CDN URL and file name
4. Put a distinctive piece of each into Settings › Document types › URL patterns

## Quick Reports

The third side-panel tab (Ctrl/Cmd+3) makes the Dakota app's Reports:

- **Transaction Summary**: any Transaction #, optionally without billing.
- **MU Label**: 4×6 pallet labels, one or a From–To range.
- **Stock Status**: what one customer has on hand (by Extensiv customer ID),
  optionally line by line. Landscape letter.
- **Pallet History**: the receipt that brought a pallet in and the orders that
  took it out, found by Pallet ID, lot or serial (with the customer ID and an
  optional "received since" date, a year back by default) or by receipt.
  Landscape letter.
- **Receipt Putaway**: whether every pallet on a receipt has been located, and
  where. The tab says straight away if any isn't.

The customer picker lists the customers Warehouse Manager itself loads
(`GetCustomerFacilityList`, with your own sign-in), read each time the WMS
opens and kept in `customers.json` in the app's data folder. Until the WMS has
been opened once, it's a box for the Customer ID instead. The last customer is
remembered on each computer. The Extensiv worker
(`dkta-extensiv-worker`, `/api/report`) builds each one; the app turns it into
a PDF that shows in the tab and in Documents, and prints like any other
document. Settings › Document types has a row for each, for auto-print and the
printer.

The worker needs this app's own key, `EXTENSIV_DESK_REPORT_SECRET` in the
worker's Vercel env (separate from the Dakota app's `EXTENSIV_REPORT_SECRET`,
so desktops can be cut off on their own). Paste it in Settings › Quick
Reports, or pipe it in so nobody sees it:

```bash
printf '%s' "$EXTENSIV_DESK_REPORT_SECRET" | npx electron . --set-report-key
```

It's stored encrypted with the OS keychain (`report-key.bin` in the app's data
folder) and no page can read it back. The worker's HTML is rendered with
JavaScript off and no network access. To test without the real key, run
`npm run mock`, set the reports worker to `http://localhost:4810` and the key to
`mock-report-key-0123456789abcdef0123` (the worker wants 32+ characters).

Note: the Dakota app checks each person before asking the worker; this app
can't, so anyone using a machine that has the key can make these two
(read-only) reports.

## Printing

Printing goes through the OS, not Chromium, because Chromium's silent PDF
printing is unreliable:

- **macOS**: CUPS `lp`. Letter uses `media=Letter`, labels use
  `media=Custom.4x6in`, both `fit-to-page`.
- **Windows**: SumatraPDF (bundled by `pdf-to-printer`), scaled to fit. For
  labels, set the thermal printer's own default stock to 4×6 in its driver.

## Styles

- `src/inject/dense.css`: always on. The two Stylus styles disagreed on where
  to put the mass-add dialog (`left: 130.5px` vs centered); this uses centered.
- `src/inject/dark.css`: the dark mode toggle. It inverts `#spaWrapperIframe`
  from the outer page and corrects pieces inside the frame.

Edit them and reload (Ctrl/Cmd+R).

## Userscripts

Tools › **Open Userscripts Folder**. Each `.js` file runs in the page after it
loads. Add `// @match` lines to limit where it runs (`*` = wildcard); with
none, it runs in every Extensiv frame. See `example.js.disabled` there.

## Development

```bash
npm run mock        # local fake Extensiv on http://localhost:4810
npm run start:mock  # app pointed at the mock, with document logging on
```

To test without printing anything, set `EXTDESK_DRY_PRINT=1`: prints are
logged instead of sent. To use a separate profile (login, settings,
documents), set `EXTDESK_USER_DATA=/some/folder`.

```text
src/main/main.js        window, side panel, menu, IPC, userscripts
src/main/documents.js   new-tab capture, classification, document list
src/main/printing.js    OS printing (lp / SumatraPDF)
src/main/settings.js    settings file and defaults
src/preload/extensiv.js runs in every Extensiv frame: CSS, dark mode, grid anchoring, userscripts
src/preload/panel.js    API for the panel and settings pages
src/renderer/           panel and settings UI
src/inject/             dense.css, dark.css
dev/mock-extensiv.js    local mock for testing
```

## Packaging

```bash
npm run dist:mac
```

```bash
npm run dist:win
```

Installers are unsigned. macOS will need right-click › Open the first time;
Windows SmartScreen will warn until the app is code-signed.
