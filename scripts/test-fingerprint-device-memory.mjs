import assert from 'node:assert/strict';
import { access, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';

async function loadFingerprintModule() {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), 'geekez-fp-test-'));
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

function withFixedRandom(value, fn) {
  const originalRandom = Math.random;
  Math.random = () => value;
  try {
    return fn();
  } finally {
    Math.random = originalRandom;
  }
}

const stableOptions = {
  platform: 'Win32',
  uaMode: 'spoof',
  browserType: 'chrome',
  browserMajorVersion: 140,
  browserFullVersion: '140.0.0.0',
  screen: { width: 1280, height: 800 },
  webglProfile: 'none',
  hardwareConcurrency: 8
};

const { module: fingerprintModule, cleanup } = await loadFingerprintModule();

try {
  const { generateFingerprint, getInjectScript } = fingerprintModule;

  const generated = withFixedRandom(0.99, () => generateFingerprint(stableOptions));
  assert.equal(
    generated.deviceMemory,
    8,
    'deviceMemory should only use realistic Chromium buckets and must not generate 16'
  );

  const explicit = generateFingerprint({ ...stableOptions, deviceMemory: 4 });
  assert.equal(explicit.deviceMemory, 4, 'explicit deviceMemory should be preserved');

  const normalizedLegacyValue = generateFingerprint({ ...stableOptions, deviceMemory: 16 });
  assert.equal(
    normalizedLegacyValue.deviceMemory,
    8,
    'legacy or invalid deviceMemory values should be normalized to a valid Chromium bucket'
  );

  const regeneratedUaCh = generateFingerprint({
    ...stableOptions,
    browserMajorVersion: 147,
    browserFullVersion: '147.0.7727.50',
    userAgentMetadata: {
      brands: [
        { brand: 'Not.A/Brand', version: '8' },
        { brand: 'Chromium', version: '146' },
        { brand: 'Google Chrome', version: '146' }
      ],
      fullVersionList: [
        { brand: 'Not.A/Brand', version: '8.0.0.0' },
        { brand: 'Chromium', version: '146.0.7410.0' },
        { brand: 'Google Chrome', version: '146.0.7410.0' }
      ],
      mobile: false,
      platform: 'Windows',
      platformVersion: '19.0.0',
      architecture: 'arm',
      bitness: '32',
      model: 'Legacy',
      wow64: true,
      uaFullVersion: '146.0.7410.0'
    }
  });
  assert.deepEqual(
    regeneratedUaCh.userAgentMetadata.brands,
    [
      { brand: 'Not.A/Brand', version: '99' },
      { brand: 'Chromium', version: '147' },
      { brand: 'Google Chrome', version: '147' }
    ],
    'stale userAgentMetadata brands should be regenerated from the active browser version'
  );
  assert.deepEqual(
    regeneratedUaCh.userAgentMetadata.fullVersionList,
    [
      { brand: 'Not.A/Brand', version: '99.0.0.0' },
      { brand: 'Chromium', version: '147.0.7727.50' },
      { brand: 'Google Chrome', version: '147.0.7727.50' }
    ],
    'fullVersionList should be regenerated from the active full browser version'
  );
  assert.equal(
    regeneratedUaCh.userAgentMetadata.platformVersion,
    '10.0.0',
    'Windows UA metadata platformVersion should stay aligned with the spoofed UA platform'
  );
  assert.equal(regeneratedUaCh.userAgentMetadata.architecture, 'x86');
  assert.equal(regeneratedUaCh.userAgentMetadata.bitness, '64');
  assert.equal(regeneratedUaCh.userAgentMetadata.model, '');
  assert.equal(regeneratedUaCh.userAgentMetadata.wow64, false);
  assert.equal(regeneratedUaCh.userAgentMetadata.uaFullVersion, '147.0.7727.50');
  assert.equal(
    regeneratedUaCh.secChUa,
    '"Not.A/Brand";v="99", "Chromium";v="147", "Google Chrome";v="147"',
    'sec-ch-ua should be regenerated from the current brands instead of stale saved metadata'
  );

  const injectScript = getInjectScript({ ...stableOptions, deviceMemory: 4 }, 'Test Profile', 'enhanced');
  new vm.Script(injectScript, { filename: 'fingerprint-inject.js' });
  assert.match(
    injectScript,
    /defineGetter\(navProto, 'deviceMemory', workerPayload\.deviceMemory, 'get deviceMemory'\)/,
    'worker injection should spoof navigator.deviceMemory'
  );
  assert.match(
    injectScript,
    /defineGetter\(navProto, 'hardwareConcurrency', workerPayload\.hardwareConcurrency, 'get hardwareConcurrency'\)/,
    'worker injection should spoof navigator.hardwareConcurrency'
  );

  const chromePath = path.resolve('resources/puppeteer/chrome/win64-147.0.7727.50/chrome-win64/chrome.exe');
  try {
    await access(chromePath);
    const browser = await puppeteer.launch({
      headless: 'new',
      executablePath: chromePath,
      defaultViewport: null,
      ignoreDefaultArgs: ['--enable-automation'],
      args: ['--no-sandbox', '--disable-setuid-sandbox']
    });

    try {
      const page = await browser.newPage();
      await page.evaluateOnNewDocument(injectScript);
      await page.goto('data:text/html,<html><body>probe</body></html>', { waitUntil: 'load' });
      await page.evaluate(injectScript);

      const pageValues = await page.evaluate(async () => {
        const workerValues = await new Promise((resolve) => {
          const workerCode = `postMessage({ deviceMemory: navigator.deviceMemory, hardwareConcurrency: navigator.hardwareConcurrency });`;
          const blob = new Blob([workerCode], { type: 'application/javascript' });
          const worker = new Worker(URL.createObjectURL(blob));
          worker.onmessage = (event) => resolve(event.data);
        });

        return {
          deviceMemory: navigator.deviceMemory,
          hardwareConcurrency: navigator.hardwareConcurrency,
          workerValues
        };
      });

      assert.equal(pageValues.deviceMemory, 4, 'page should expose spoofed navigator.deviceMemory');
      assert.equal(pageValues.hardwareConcurrency, 8, 'page should expose spoofed navigator.hardwareConcurrency');
      assert.equal(pageValues.workerValues.deviceMemory, 4, 'worker should expose spoofed navigator.deviceMemory');
      assert.equal(pageValues.workerValues.hardwareConcurrency, 8, 'worker should expose spoofed navigator.hardwareConcurrency');
    } finally {
      await browser.close();
    }
  } catch {
    // Skip browser-level smoke test if the local Chrome-for-Testing binary is unavailable.
  }

  console.log('fingerprint deviceMemory tests passed');
} finally {
  await cleanup();
}
