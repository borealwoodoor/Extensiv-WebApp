// macOS shows the *bundle* name in the menu bar and Dock, which during
// development is the stock Electron.app ("Electron"). Rename that dev copy
// so `npm start` shows "Extensiv Desk". Packaged builds don't need this.
// Runs automatically after `npm install` (see "postinstall").
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

if (process.platform !== 'darwin') process.exit(0);

const NAME = require('../package.json').productName;
const plist = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'Info.plist');
if (!fs.existsSync(plist)) process.exit(0);

for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
  try {
    execFileSync('plutil', ['-replace', key, '-string', NAME, plist]);
  } catch {
    execFileSync('plutil', ['-insert', key, '-string', NAME, plist]);
  }
}
console.log(`Dev Electron.app renamed to "${NAME}"`);
