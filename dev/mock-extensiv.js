// Local stand-in for Extensiv, for testing without a live account.
// Run `npm run mock`, then `npm run start:mock`.
//
// /            outer shell with the WMS in #spaWrapperIframe (like app.extensiv.com)
// /smartui/    "WMS" with a grid and buttons that open documents in new tabs,
//              the two ways Extensiv might do it: a blank tab that is pointed at
//              the CDN once the document is ready, or window.open(cdnUrl) directly.
// /cdn/*.pdf   generated PDFs: Letter for tickets/slips, 4x6 for labels/pallet IDs.
// /WebUI/Shared/GlobalServices/GetCustomerFacilityList  the WMS's customer list
// /api/report  stand-in for the reports worker (Quick Reports). Set Settings ›
//              Quick Reports › Reports worker to http://localhost:4810 and the
//              key to "mock-report-key-0123456789abcdef0123". It also tries to load a remote image and
//              run a script, which the app must block.
const http = require('http');

const PORT = 4810;

function makePdf(title, widthPt, heightPt) {
  const text = `BT /F1 18 Tf 24 ${heightPt - 48} Td (${title}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${widthPt} ${heightPt}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Title (${title.replace(/ #\d+$/, '')}) /Producer (Mock Extensiv) >>`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const OUTER = `<!DOCTYPE html><html><head><title>Mock Extensiv</title>
<style>body{margin:0;font-family:sans-serif}header{height:48px;background:#0b3d4f;color:#fff;display:flex;align-items:center;padding:0 16px}
#spaWrapperIframe{border:0;width:100%;height:calc(100vh - 48px);display:block}</style></head>
<body><header class="MuiAppBar-root">Mock Extensiv</header>
<iframe id="spaWrapperIframe" src="/smartui/"></iframe></body></html>`;

const WMS = `<!DOCTYPE html><html class="k-webkit"><head><title>WMS</title>
<style>body{margin:0;font-family:sans-serif;background:#fff;color:#222}
.toolbar{padding:12px;display:flex;gap:8px;flex-wrap:wrap;border-bottom:1px solid #ddd}
button{padding:6px 10px}.primary_color{background:#0f8a8a;color:#fff;border:0;border-radius:20px}
.wms-virtual-grid-holder{padding:12px}.wms-grid-area-wrapper{height:300px;overflow:auto;border:2px solid #0f8a8a}
table{border-collapse:collapse;width:100%}td{border-bottom:1px solid #eee;padding:4px 8px}</style></head>
<body>
<div class="toolbar">
  <button class="primary_color" id="blobpick">Pick ticket (blob, like real Extensiv)</button>
  <button class="primary_color" id="bloblabel">Shipping label 4x6 (blob)</button>
  <button class="primary_color" id="pick">Pick ticket (blank tab, then CDN)</button>
  <button class="primary_color" id="receipt">Receipt ticket (direct)</button>
  <button class="primary_color" id="pack">Packing slip (direct)</button>
  <button class="primary_color" id="label">Shipping label 4x6</button>
  <button class="primary_color" id="pallet">Pallet ID 4x6</button>
  <a href="/attach/Customer_PO_778.pdf">Download attachment (PDF)</a>
  <a href="/attach/notes.txt" id="txt">Download attachment (txt)</a>
  <button id="help">Open a normal page</button>
</div>
<div class="new-layout-grid-filter-wrapper expandFilter" style="display:flex">
<div class="new-layout-filter-wrapper" style="position:relative;padding:30px;width:425px;background:#f2f3f4">
  <div class="find-receipt-search-filter" style="display:inline-flex"><div class="wms-collapsible-div" style="border:1px solid #ccc;padding:15px;width:100%">Filters <select style="width:100%"><option>Unspecified</option></select></div></div>
</div>
<div style="flex:1">
<div class="wms-virtual-grid-holder"><div class="wms-grid-area-wrapper" id="grid"><table>
${Array.from({ length: 80 }, (_, i) => `<tr><td>Order ${1000 + i}</td><td>Customer ${i % 7}</td><td>Allocated</td></tr>`).join('')}
</table></div></div>
</div></div>
<script>
let n = 100;
const later = (fn) => setTimeout(fn, 1200);
document.getElementById('pick').onclick = () => {
  const w = window.open('', '_blank');
  w.document.write('Generating…');
  later(() => { w.location.href = location.origin + '/cdn/PickTicket_' + (n++) + '.pdf'; });
};
document.getElementById('receipt').onclick = () => later(() => window.open('/cdn/ReceiptTicket_' + (n++) + '.pdf'));
document.getElementById('pack').onclick = () => later(() => window.open('/cdn/PackingSlip_' + (n++) + '.pdf'));
document.getElementById('label').onclick = () => later(() => window.open('/cdn/ShippingLabel_' + (n++) + '.pdf'));
document.getElementById('pallet').onclick = () => later(() => window.open('/cdn/PalletId_' + (n++) + '.pdf'));
// Real Extensiv: the PDF is built in the WMS frame and opened as a blob: URL.
async function openBlob(kind) {
  const res = await fetch('/cdn/' + kind + '_' + (n++) + '.pdf');
  const url = URL.createObjectURL(await res.blob());
  window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
document.getElementById('blobpick').onclick = () => openBlob('PickTicket');
document.getElementById('bloblabel').onclick = () => openBlob('ShippingLabel');
document.getElementById('help').onclick = () => window.open('/help');
</script></body></html>`;

http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  const m = url.pathname.match(/^\/cdn\/(\w+?)_(\d+)\.pdf$/);
  if (m) {
    const isLabel = /Label|Pallet/.test(m[1]);
    const pdf = makePdf(`${m[1]} #${m[2]}`, isLabel ? 288 : 612, isLabel ? 432 : 792);
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': pdf.length });
    res.end(pdf);
    return;
  }
  const att = url.pathname.match(/^\/attach\/(.+)$/);
  if (att) {
    const isPdf = att[1].endsWith('.pdf');
    const body = isPdf ? makePdf('Customer PO', 612, 792) : Buffer.from('just notes');
    res.writeHead(200, {
      'Content-Type': isPdf ? 'application/pdf' : 'text/plain',
      'Content-Disposition': `attachment; filename="${att[1]}"`,
    });
    res.end(body);
    return;
  }
  if (url.pathname === '/WebUI/Shared/GlobalServices/GetCustomerFacilityList') {
    // Warehouse Manager's customer list (the real one has more per customer).
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ customers: [
      { id: 19, name: 'At Home Design', defaultFacility: 1, facilities: [1], options: {} },
      { id: 8, name: 'Socius', defaultFacility: 1, facilities: [1], options: {} },
      { id: 1129, name: '3D Security', defaultFacility: 1, facilities: [1], options: {} },
      { id: 'bad', name: 'dropped: not a number' },
    ], facilities: { 1: { id: 1, name: 'Mock Warehouse' } } }));
    return;
  }
  if (url.pathname === '/api/report') {
    if (req.headers.authorization !== 'Bearer mock-report-key-0123456789abcdef0123') {
      res.writeHead(401, { 'Content-Type': 'application/json' }).end('{"error":"Unauthorized"}');
      return;
    }
    const q = url.searchParams;
    const report = q.get('report');
    const fail = (status, error) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }));
    const isLabel = report === 'mu-label';
    if (['view-transaction', 'receipt-putaway'].includes(report) && q.get('number') === '404') return fail(404, `Extensiv has no ${report === 'view-transaction' ? 'transaction' : 'receipt'} 404.`);
    if (report === 'stock-status' && q.get('customer') === '404') return fail(404, 'Nothing on hand for this customer.');
    if (report === 'item-activity' && q.get('value') === '404') return fail(404, `No receipt has ${q.get('by')} 404.`);
    if (!['view-transaction', 'mu-label', 'stock-status', 'item-activity', 'receipt-putaway'].includes(report)) return fail(400, 'Unknown report.');
    const count = isLabel ? Math.max(1, Number(q.get('to') || q.get('from')) - Number(q.get('from')) + 1) : 0;
    const size = isLabel ? (q.get('portrait') === '1' ? '4in 6in' : '6in 4in')
      : ['stock-status', 'item-activity'].includes(report) ? 'letter landscape' : 'letter portrait';
    const located = report === 'receipt-putaway' ? (Number(q.get('number')) % 2 ? '0' : '1') : null; // odd receipts have a pallet not located
    const title = report === 'stock-status' ? `Stock Status Mock &amp; Co ${q.get('customer')}` : 'Mock report';
    const sheets = isLabel
      ? Array.from({ length: Math.min(count, 20) }, (_, i) => `<section style="page-break-after:always"><h1>MU ${Number(q.get('from')) + i}</h1><p>serials: ${q.get('serials') === '1'}</p></section>`).join('')
      : `<h1>${report}</h1><pre>${[...q].map(([k, v]) => `${k}=${v.replace(/[<&]/g, '')}`).join('\n')}</pre>`;
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8',
      ...(isLabel ? { 'X-Labels': String(count) } : {}), ...(located ? { 'X-All-Located': located } : {}) });
    res.end(`<!doctype html><html><head><title>${title}</title><style>@page { size: ${size}; margin: 0.25in; } body { font: 14pt sans-serif; }</style></head><body>
${sheets}
<img src="http://localhost:${PORT}/tracker.png" alt="">
<p id="js">scripts are off</p><script>document.getElementById('js').textContent = 'SCRIPT RAN (should not)';</script>
</body></html>`);
    return;
  }
  if (url.pathname === '/tracker.png') console.log('[mock] report page loaded a remote image (should be blocked)');
  const pages = { '/': OUTER, '/smartui/': WMS, '/help': '<!DOCTYPE html><title>Help</title><h1>A normal page</h1>' };
  if (pages[url.pathname]) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(pages[url.pathname]);
    return;
  }
  res.writeHead(404).end('Not found');
}).listen(PORT, () => console.log(`Mock Extensiv on http://localhost:${PORT}/`));
