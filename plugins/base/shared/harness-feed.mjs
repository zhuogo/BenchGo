import { createHash } from 'node:crypto';
import { verifySignedJson, MAX_PLUGIN_BYTES, compareVersions } from './update-feed.mjs';

export const channel = 'benchgo-harness';
export const catalog = 'harness-plugin.json';
export const sources = [
  'https://benchgo.cn/downloads/harness/',
  'https://github.com/zhuogo/BenchGo/releases/download/harness-plugins/',
];
export const target = process.platform + '-' + process.arch;
export const allowedTargets = ['win32-x64', 'darwin-arm64', 'darwin-x64', 'linux-x64'];
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function readRelease(bytes, signature, publicKey, host, platform = target) {
  const release = verifySignedJson(bytes, signature, publicKey);
  if (release.schema !== 1 || release.channel !== channel || release.dsh !== host ||
      !allowedTargets.includes(platform) || !/^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(release.version))
    throw Error('插件与当前 Harness 版本或平台不兼容');
  const artifact = release.files?.[platform];
  if (!artifact || artifact.name !== channel + '-' + release.version + '-' + platform + '.tgz' ||
      !Number.isSafeInteger(artifact.size) || artifact.size < 1 || artifact.size > MAX_PLUGIN_BYTES ||
      !/^[a-f0-9]{64}$/.test(artifact.sha256)) throw Error('未发布当前平台的有效插件');
  return { version: release.version, artifact };
}

async function download(url, limit, fetcher) {
  const signal = AbortSignal.timeout(limit > 65536 ? 600000 : 12000);
  for (let n = 0; n < 5; n++) {
    const res = await fetcher(url, { signal, redirect: 'manual', credentials: 'omit' });
    if ([301,302,303,307,308].includes(res.status)) {
      await res.body?.cancel();
      const next = new URL(res.headers.get('location'), url);
      if (next.protocol !== 'https:' || next.username || next.password ||
          !['benchgo.cn','github.com','release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(next.host))
        throw Error('下载跳转地址无效');
      url = next.href;
      continue;
    }
    if (!res.ok || Number(res.headers.get('content-length')) > limit) {
      await res.body?.cancel();
      throw Error('下载失败 HTTP ' + res.status);
    }
    const chunks = [];
    let total = 0;
    for await (const chunk of res.body) {
      if ((total += chunk.length) > limit) throw Error('下载超出大小限制');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  }
  throw Error('下载跳转次数过多');
}

export async function latestRelease(publicKey, host, fetcher = fetch) {
  let failure;
  for (const source of sources) {
    let bytes, signature;
    try {
      [bytes, signature] = await Promise.all([download(source + catalog, 65536, fetcher), download(source + catalog + '.sig', 512, fetcher)]);
    } catch (error) { failure = error; continue; }
    return { ...readRelease(bytes, signature, publicKey, host), bytes, signature };
  }
  throw failure;
}

export function verifyArchive(bytes, artifact) {
  if (bytes.length !== artifact.size || sha256(bytes) !== artifact.sha256) throw Error('插件完整性校验失败');
  return bytes;
}

export async function getArchive(artifact, fetcher = fetch) {
  let failure;
  for (const source of sources) {
    let bytes;
    try { bytes = await download(source + artifact.name, artifact.size, fetcher); }
    catch (error) { failure = error; continue; }
    return verifyArchive(bytes, artifact);
  }
  throw failure;
}

// The official shell owns application updates. Only report the signed plugin version.
export function pluginChecks(version, host, publicKey, fetcher) {
  let release;
  return { close() {}, async dispatch({ action }) {
    if (!['check', 'status'].includes(action)) throw Error('请退出 Harness 后使用 BenchGo 插件管理器');
    if (action === 'check') release = await latestRelease(publicKey, host, fetcher);
    const available = !!release && compareVersions(release.version, version) > 0;
    return { installation: 'standalone', phase: 'idle', current: { plugin: version, engine: host },
      decision: { action: 'check', enabled: true, available },
      release: release && { plugin: { version: release.version, available } } };
  } };
}
