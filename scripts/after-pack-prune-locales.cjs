const fs = require('fs');
const path = require('path');

const KEEP_LOCALES = new Set(['en-US', 'zh-CN', 'zh-TW']);

function pruneLocaleDirectory(localeDir) {
  if (!fs.existsSync(localeDir)) return;

  for (const entry of fs.readdirSync(localeDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;

    const ext = path.extname(entry.name).toLowerCase();
    if (ext !== '.pak') continue;

    const baseName = path.basename(entry.name, ext);
    const localeCode = baseName.split('_')[0];
    if (KEEP_LOCALES.has(localeCode)) continue;

    fs.unlinkSync(path.join(localeDir, entry.name));
  }
}

function findLocaleDirectories(rootDir, found = []) {
  if (!fs.existsSync(rootDir)) return found;

  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;

    const fullPath = path.join(rootDir, entry.name);
    if (entry.name === 'locales') {
      found.push(fullPath);
      continue;
    }

    findLocaleDirectories(fullPath, found);
  }

  return found;
}

module.exports = async function afterPack(context) {
  const appOutDir = context.appOutDir;
  const puppeteerChromeRoot = path.join(appOutDir, 'resources', 'puppeteer', 'chrome');

  pruneLocaleDirectory(path.join(appOutDir, 'locales'));

  for (const localeDir of findLocaleDirectories(puppeteerChromeRoot)) {
    pruneLocaleDirectory(localeDir);
  }
};
