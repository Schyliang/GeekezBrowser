import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';

async function loadFingerprintModule() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'geekez-stealth-test-'));
  const outfile = path.join(tempDir, 'fingerprint.cjs');

  await build({
    entryPoints: [path.resolve('src/main/fingerprint.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    sourcemap: false,
    logLevel: 'silent'
  });

  try {
    return {
      module: await import(pathToFileURL(outfile).href),
      cleanup: () => rm(tempDir, { recursive: true, force: true })
    };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

const chromePath = path.resolve('resources/puppeteer/chrome/win64-147.0.7727.50/chrome-win64/chrome.exe');
await access(chromePath);

const { module: fingerprintModule, cleanup } = await loadFingerprintModule();

try {
  const { generateFingerprint, getInjectScript } = fingerprintModule;
  const fingerprint = generateFingerprint({
    platform: 'Win32',
    uaMode: 'spoof',
    browserType: 'chrome',
    browserMajorVersion: 147,
    browserFullVersion: '147.0.7727.50',
    screen: { width: 1280, height: 800 },
    webglProfile: 'none',
    timezone: 'Asia/Hong_Kong'
  });
  const injectScript = getInjectScript(fingerprint, 'Test Profile', 'enhanced');

  const browser = await puppeteer.launch({
    headless: false,
    executablePath: chromePath,
    defaultViewport: null,
    ignoreDefaultArgs: ['--enable-automation'],
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-blink-features=AutomationControlled']
  });

  try {
    const page = await browser.newPage();
    await page.evaluateOnNewDocument(injectScript);
    await page.goto('data:text/html,<html><body>probe</body></html>', { waitUntil: 'load' });
    await page.evaluate(injectScript);

    const result = await page.evaluate(() => {
      const navProto = Object.getPrototypeOf(navigator);
      const webdriverDescriptor = Object.getOwnPropertyDescriptor(navProto, 'webdriver');
      const uaGetter = Object.getOwnPropertyDescriptor(navProto, 'userAgent')?.get || null;

      return {
        webdriver: navigator.webdriver,
        webdriverInNavigator: 'webdriver' in navigator,
        webdriverDescriptorExists: !!webdriverDescriptor,
        userAgentGetterName: uaGetter?.name || null,
        userAgentGetterSource: uaGetter ? Function.prototype.toString.call(uaGetter) : null,
        userAgentGetterHasOwnToString: uaGetter ? Object.prototype.hasOwnProperty.call(uaGetter, 'toString') : null
      };
    });

    assert.equal(result.webdriver, false, 'webdriver should stay natively false');
    assert.equal(
      result.webdriverInNavigator,
      true,
      'webdriver should remain on Navigator.prototype with a native-looking false getter'
    );
    assert.equal(
      result.webdriverDescriptorExists,
      true,
      'webdriver descriptor should remain visible on Navigator.prototype'
    );
    assert.equal(
      result.userAgentGetterHasOwnToString,
      false,
      'spoofed getters should not expose an own toString override'
    );
  } finally {
    await browser.close();
  }

  console.log('fingerprint stealth tests passed');
} finally {
  await cleanup();
}
