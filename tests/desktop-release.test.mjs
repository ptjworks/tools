import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repository, selectDesktopRelease, loadDesktopRelease } from '../src/lib/desktop-release.js';

const legacyRepository = 'https://github.com/TshyGO/resume-form-assistant-plugin';

function release(version, pluginVersion = version, base = repository) {
  const tag = `desktop-v${version}`;
  return {
    tag_name: tag, draft: false, prerelease: false,
    html_url: `${base}/releases/tag/${tag}`,
    assets: [
      `wangshen-kuaitian_${version}_x64-setup.exe`,
      `wangshen-kuaitian_${version}_aarch64.dmg`,
      `wangshen-kuaitian-plugin-${pluginVersion}.zip`,
    ].map(name => ({ name, state: 'uploaded', size: 100, browser_download_url: `${base}/releases/download/${tag}/${name}` })),
  };
}

test('accepts migrated release and asset URLs while keeping strict repository boundaries', () => {
  const canonical = release('0.4.5');
  const legacy = release('0.4.4', '0.4.4', legacyRepository);
  const selected = selectDesktopRelease([legacy, canonical]);
  assert.equal(selected.version, '0.4.5');
  assert.equal(selected.url, canonical.html_url);
  assert.match(selected.url, /^https:\/\/github\.com\/ptjworks\/resume-form-assistant-plugin\//);
  assert.equal(selected.windows.url, canonical.assets[0].browser_download_url);
  assert.equal(selected.mac.url, canonical.assets[1].browser_download_url);
  assert.equal(selected.plugin.url, canonical.assets[2].browser_download_url);

  const selectedLegacy = selectDesktopRelease([legacy]);
  assert.equal(selectedLegacy.version, '0.4.4');
  assert.equal(selectedLegacy.url, legacy.html_url);
  assert.match(selectedLegacy.url, /^https:\/\/github\.com\/TshyGO\/resume-form-assistant-plugin\//);
  assert.equal(selectedLegacy.windows.url, legacy.assets[0].browser_download_url);
  assert.equal(selectedLegacy.mac.url, legacy.assets[1].browser_download_url);
  assert.equal(selectedLegacy.plugin.url, legacy.assets[2].browser_download_url);

  // Near-misses of an accepted base: another owner, another repository, embedded credentials and a
  // traversal out of the releases path. The page match is exact, so every accepted base rejects all four.
  for (const base of [repository, legacyRepository]) {
    const [, owner, repo] = new URL(base).pathname.split('/');
    for (const wrong of [
      `https://github.com/${owner}-other/${repo}/releases/tag/desktop-v0.4.5`,
      `https://github.com/${owner}/${repo}-fork/releases/tag/desktop-v0.4.5`,
      `https://user:pass@github.com/${owner}/${repo}/releases/tag/desktop-v0.4.5`,
      `${base}/releases/tag/../../other`,
    ]) assert.throws(() => selectDesktopRelease([{ ...canonical, html_url: wrong }]), /发布页地址不符合预期/, wrong);
  }
  // An asset must come from the same base as its own release page, in either direction.
  for (const [pageBase, assetBase] of [[repository, legacyRepository], [legacyRepository, repository]]) {
    const mixed = release('0.4.5', '0.4.5', pageBase);
    mixed.assets[0].browser_download_url = `${assetBase}/releases/download/desktop-v0.4.5/${mixed.assets[0].name}`;
    assert.equal(selectDesktopRelease([mixed]).windows, null);
  }
});

test('numeric version selection excludes plugin releases, draft, beta and malformed tags', () => {
  const selected = selectDesktopRelease([
    release('0.9.0'), release('0.10.0', '0.8.2'),
    { ...release('9.0.0'), tag_name: 'v9.0.0' },
    { ...release('8.0.0'), draft: true },
    { ...release('7.0.0'), prerelease: true },
    release('6.0.0-beta.1'), release('01.0.0'),
  ]);
  assert.equal(selected.version, '0.10.0');
  assert.equal(selected.plugin.name, 'wangshen-kuaitian-plugin-0.8.2.zip');
  assert.match(selected.plugin.url, /desktop-v0\.10\.0\/wangshen-kuaitian-plugin-0\.8\.2\.zip$/);
});

test('a subsequent desktop release is picked without changing any site version', () => {
  assert.equal(selectDesktopRelease([release('0.4.1')]).version, '0.4.1');
  assert.equal(selectDesktopRelease([release('0.4.1'), release('0.4.2')]).version, '0.4.2');
});

test('incomplete newest release is not replaced with an older release', () => {
  const newest = release('0.5.0');
  newest.assets = newest.assets.filter(a => a.name.endsWith('.zip'));
  const selected = selectDesktopRelease([release('0.4.1'), newest]);
  assert.equal(selected.version, '0.5.0');
  assert.equal(selected.windows, null);
  assert.equal(selected.mac, null);
  assert.ok(selected.plugin);
});

test('rejects unexpected page or asset origin, duplicate, empty and uploading assets', () => {
  assert.throws(() => selectDesktopRelease([{ ...release('0.4.1'), html_url: 'https://example.com' }]));
  const changed = release('0.4.1');
  changed.assets[0].browser_download_url = 'https://example.com/installer.exe';
  changed.assets[1].state = 'starter';
  changed.assets[2].size = 0;
  const selected = selectDesktopRelease([changed]);
  assert.equal(selected.windows, null);
  assert.equal(selected.mac, null);
  assert.equal(selected.plugin, null);
  const duplicate = release('0.4.1');
  duplicate.assets.push(duplicate.assets[2]);
  assert.equal(selectDesktopRelease([duplicate]).plugin, null);
});

test('follows pagination and selects the highest version across all pages', async () => {
  const requested = [];
  const selected = await loadDesktopRelease(async (url) => {
    requested.push(url);
    const first = requested.length === 1;
    return new Response(JSON.stringify([release(first ? '0.4.1' : '0.5.0')]), {
      headers: first ? { link: '<https://api.github.com/example>; rel="next"' } : {},
    });
  });
  assert.equal(selected.version, '0.5.0');
  assert.match(requested[1], /per_page=100&page=2$/);
  assert.ok(requested.every(url => url.startsWith('https://api.github.com/repositories/1217054301/releases?')));
});

test('fails clearly for rate limits, network failures, malformed data and no stable releases', async () => {
  await assert.rejects(loadDesktopRelease(async () => new Response('', { status: 403 })), /403/);
  await assert.rejects(loadDesktopRelease(async () => { throw new Error('offline'); }), /offline/);
  await assert.rejects(loadDesktopRelease(async () => new Response('{}')), /格式/);
  await assert.rejects(loadDesktopRelease(async () => new Response('[]')), /正式版/);
  await assert.rejects(loadDesktopRelease(async () => new Response('not json')));
});

test('does not announce latest when pagination is incomplete or a later page fails', async () => {
  let calls = 0;
  await assert.rejects(loadDesktopRelease(async () => {
    calls++;
    return new Response(JSON.stringify([release('0.4.1')]), { headers: { link: '<next>; rel="next"' } });
  }), /列表过长/);
  assert.equal(calls, 10);
  calls = 0;
  await assert.rejects(loadDesktopRelease(async () => {
    calls++;
    return calls === 1
      ? new Response(JSON.stringify([release('0.4.1')]), { headers: { link: '<next>; rel="next"' } })
      : new Response('', { status: 503 });
  }), /503/);
});

test('passes cancellation through to the request', async () => {
  const signal = AbortSignal.abort();
  await assert.rejects(loadDesktopRelease(async (_url, options) => {
    assert.equal(options.signal, signal);
    options.signal.throwIfAborted();
  }, signal), { name: 'AbortError' });
});
