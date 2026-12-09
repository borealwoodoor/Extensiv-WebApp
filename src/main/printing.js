// Sends PDF files straight to a printer through the OS, with no dialog.
// macOS/Linux: CUPS `lp`. Windows: SumatraPDF (via pdf-to-printer).
// Electron's own silent printing is unreliable for PDFs, so it isn't used here.
const { app } = require('electron');
const { execFile } = require('child_process');
const path = require('path');

const isWindows = process.platform === 'win32';

// Page settings per media class.
const MEDIA = {
  letter: {
    cups: ['-o', 'media=Letter', '-o', 'fit-to-page'],
    windows: { paperSize: 'Letter', scale: 'fit' },
  },
  label4x6: {
    // Most thermal label drivers (Zebra, Rollo, etc.) name 4x6 like this.
    cups: ['-o', 'media=Custom.4x6in', '-o', 'fit-to-page'],
    windows: { scale: 'fit' }, // Windows label drivers use the driver's default stock.
  },
};

function sumatraPath() {
  // When packaged, the .exe lives outside the asar archive.
  const dir = path.dirname(require.resolve('pdf-to-printer'));
  const exe = path.join(dir, 'SumatraPDF-3.4.6-32.exe');
  return app.isPackaged ? exe.replace('app.asar', 'app.asar.unpacked') : exe;
}

/**
 * Print a PDF file silently.
 * @param {string} file absolute path to a PDF
 * @param {string} printer printer name ('' = system default)
 * @param {'letter'|'label4x6'} media
 */
async function printPdf(file, printer, media = 'letter') {
  const m = MEDIA[media] || MEDIA.letter;
  if (process.env.EXTDESK_DRY_PRINT) {
    // Testing: log what would be printed instead of printing.
    console.log(`[dry-print] ${file} -> ${printer || '(default)'} as ${media}`);
    return;
  }
  if (isWindows) {
    const { print } = require('pdf-to-printer');
    await print(file, {
      printer: printer || undefined,
      sumatraPdfPath: sumatraPath(),
      ...m.windows,
    });
  } else {
    const args = [...(printer ? ['-d', printer] : []), ...m.cups, '--', file];
    await new Promise((resolve, reject) => {
      // execFile (no shell), so printer names and paths with spaces are safe.
      execFile('lp', args, (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message).trim()));
        else resolve(stdout);
      });
    });
  }
}

module.exports = { printPdf };
