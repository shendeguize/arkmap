#!/usr/bin/env node
/**
 * 静态数据发布适配器。
 *
 * 没有配置凭证时安全跳过（不会把本地构建误当成已部署）。
 * 当前实现为通用 HTTP PUT 上传：把 dist/ 下每个文件 PUT 到
 * ${ARKMAP_CLOUD_STORAGE_BASE_URL}/<relative-path>，并带 Bearer Token。
 * 后续拿到微信云开发/云存储凭证后，可替换为官方上传方式。
 */
import fs from 'node:fs';
import path from 'node:path';
import { PATHS } from './lib/constants.mjs';

function listFiles(dir, base = dir) {
  const out = [];
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = fs.statSync(full);
    if (stat.isDirectory()) out.push(...listFiles(full, base));
    else out.push({ full, rel: path.relative(base, full).replaceAll(path.sep, '/') });
  }
  return out;
}

async function main() {
  const baseUrl = process.env.ARKMAP_CLOUD_STORAGE_BASE_URL;
  const token = process.env.ARKMAP_CLOUD_STORAGE_TOKEN;
  if (!baseUrl || !token) {
    console.log(
      'skip cloud deploy: ARKMAP_CLOUD_STORAGE_BASE_URL / ARKMAP_CLOUD_STORAGE_TOKEN not configured'
    );
    return;
  }
  const distDir = PATHS.dist;
  if (!fs.existsSync(path.join(distDir, 'manifest.json'))) {
    throw new Error('dist/manifest.json 不存在，请先运行 npm run build');
  }
  const files = listFiles(distDir);
  for (const file of files) {
    const url = `${baseUrl.replace(/\/+$/, '')}/${file.rel}`;
    const body = fs.readFileSync(file.full);
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': file.rel.endsWith('.json') ? 'application/json' : 'application/octet-stream',
      },
      body,
    });
    if (!res.ok) {
      throw new Error(`upload ${file.rel} failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
    }
    console.log(`uploaded ${file.rel} (${body.length} bytes)`);
  }
  console.log(`cloud deploy done: ${files.length} files`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
