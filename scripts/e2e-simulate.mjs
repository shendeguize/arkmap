#!/usr/bin/env node
/**
 * 全流程端到端模拟：
 * 小程序投稿 payload → 云函数（mock 微信云/DB/GitHub API）→ 公开 Issue →
 * issue-intake → apply-issue（--no-push，临时仓库）→ 构建/校验 →
 * 目击记录 → 维护降级 → 检查数据/协作台/小程序兜底产物。
 *
 * 不访问网络、不需要 GitHub Token，不会改动当前仓库。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const { createHandler } = require(path.join(ROOT, 'cloudfunctions/submitStoreIssue/handler.js'));

const NOW = new Date('2026-12-26T12:00:00Z');

function runNode(args, cwd, env = {}) {
  return execFileSync(process.execPath, args, {
    cwd,
    env: { ...process.env, GITHUB_TOKEN: '', ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runGit(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function copyRepo(temp) {
  fs.cpSync(ROOT, temp, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(ROOT, src);
      if (!rel) return true;
      if (rel === '.git' || rel.startsWith('.git' + path.sep)) return false;
      if (rel === 'node_modules' || rel.startsWith('node_modules' + path.sep)) return false;
      if (rel === 'dist' || rel.startsWith('dist' + path.sep)) return false;
      if (rel === 'issue-result.json' || rel === '.DS_Store') return false;
      return true;
    },
  });
  fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(temp, 'node_modules'), 'dir');
  runGit(['init', '-b', 'main'], temp);
  runGit(['config', 'user.name', 'E2E Simulator'], temp);
  runGit(['config', 'user.email', 'e2e@example.invalid'], temp);
  runGit(['add', '-A'], temp);
  runGit(['commit', '-m', 'chore: e2e baseline'], temp);
}

function notFoundError(id) {
  const err = new Error(`document.get:fail document with _id ${id} does not exist`);
  err.errCode = -1;
  err.errMsg = err.message;
  return err;
}

function cloneValue(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function makeCloudHarness() {
  const collections = new Map();
  const calls = [];
  function bucket(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }
  function docApi(map, id) {
    return {
      async get() {
        if (!map.has(id)) throw notFoundError(id);
        return { data: cloneValue(map.get(id)) };
      },
      async set({ data }) {
        map.set(id, cloneValue(data));
      },
      async remove() {
        if (!map.has(id)) throw notFoundError(id);
        map.delete(id);
      },
    };
  }
  function txApi(tx) {
    return {
      collection(name) {
        if (!tx.writes.has(name)) tx.writes.set(name, new Map());
        const staged = tx.writes.get(name);
        const view = {
          has(id) {
            return staged.has(id) ? staged.get(id) !== undefined : bucket(name).has(id);
          },
          get(id) {
            if (staged.has(id)) return staged.get(id);
            const entry = bucket(name).get(id);
            return entry === undefined ? undefined : cloneValue(entry);
          },
          set(id, value) {
            staged.set(id, cloneValue(value));
          },
          delete(id) {
            staged.set(id, undefined);
          },
        };
        return {
          doc(id) {
            return {
              async get() {
                const value = view.get(id);
                if (value === undefined) throw notFoundError(id);
                return { data: cloneValue(value) };
              },
              async set({ data }) {
                view.set(id, data);
              },
              async remove() {
                view.delete(id);
              },
            };
          },
          async add({ _id }) {
            view.set(_id, {});
          },
        };
      },
    };
  }
  const db = {
    collection(name) {
      return {
        doc(id) {
          return docApi(bucket(name), id);
        },
      };
    },
    async runTransaction(fn) {
      const tx = { writes: new Map() };
      const result = await fn(txApi(tx));
      for (const [name, staged] of tx.writes) {
        const map = bucket(name);
        for (const [id, value] of staged) {
          if (value === undefined) map.delete(id);
          else map.set(id, cloneValue(value));
        }
      }
      return result;
    },
  };
  let issueNumber = 1000;
  const cloud = {
    getWXContext: () => ({ OPENID: 'e2e-openid' }),
    openapi: {
      security: {
        msgSecCheck: async () => ({ errCode: 0, result: { suggest: 'pass' } }),
      },
    },
  };
  const httpsRequest = async (method, url, headers, body) => {
    calls.push({ method, url, headers, body });
    issueNumber += 1;
    return {
      status: 201,
      body: JSON.stringify({
        number: issueNumber,
        html_url: `https://github.com/shendeguize/arkmap/issues/${issueNumber}`,
      }),
    };
  };
  const handler = createHandler({
    cloud,
    db,
    httpsRequest,
    env: {
      GITHUB_ISSUE_TOKEN: 'e2e-token',
      GITHUB_REPO: 'shendeguize/arkmap',
      OPENID_HASH_SALT: 'e2e-salt',
    },
    now: () => NOW,
    sleep: async () => {},
  });
  return { handler, calls };
}

function eventFromCloudCall(call, issueNumber, action = 'opened', extraLabels = []) {
  const payload = JSON.parse(call.body);
  const issue = {
    number: issueNumber,
    title: payload.title,
    body: payload.body,
    labels: [
      ...payload.labels.map((name) => ({ name })),
      ...extraLabels.map((name) => ({ name })),
    ],
    html_url: `https://github.com/shendeguize/arkmap/issues/${issueNumber}`,
    user: { login: 'shendeguize' },
    created_at: '2026-12-26T10:00:00Z',
    state: 'open',
  };
  return {
    action,
    issue,
    ...(action === 'labeled' ? { label: { name: 'status/reviewed' } } : {}),
    repository: { full_name: 'shendeguize/arkmap' },
    sender: { login: 'e2e-tester' },
  };
}

function visibleShanghaiCounts(root) {
  const visible = new Set(['corroborated', 'reviewed', 'published', 'dormant']);
  const readDir = (rel) =>
    fs
      .readdirSync(path.join(root, rel))
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(root, rel, f), 'utf8')));
  const stores = readDir('data/stores');
  const shanghai = stores.filter((s) => s.city === 'shanghai');
  const visibleStores = shanghai.filter((s) => visible.has(s.verification) && s.status !== 'closed');
  const ids = new Set(visibleStores.map((s) => s.id));
  const observations = readDir('data/observations').filter((o) => ids.has(o.store_id));
  return { stores: visibleStores.length, observations: observations.length };
}

function baseEvent(overrides = {}) {
  return {
    type: 'new-store',
    city: 'shanghai',
    name: 'E2E 端到端模拟谷店',
    mall: 'E2E 模拟商场',
    floor: '3F',
    address: '上海市黄浦区端到端模拟路 1 号',
    latitude: 31.2385,
    longitude: 121.484,
    coordinate_precision: 'mall',
    arknights_level: 'some',
    product_types: ['pass', 'official_goods'],
    box_nos: ['52.0'],
    visited_at: '2026-12-20',
    source_url: 'https://example.com/arkmap-e2e',
    source_type: 'web_note',
    notes: 'E2E 端到端模拟测试（不会提交到真实仓库）',
    privacy_ack: true,
    requestId: 'req-e2e-12345678',
    ...overrides,
  };
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'arkmap-e2e-'));
  const steps = [];
  try {
    copyRepo(temp);
    steps.push('临时仓库初始化完成');

    const baseCounts = visibleShanghaiCounts(temp);
    const { handler, calls } = makeCloudHarness();

    // 1. 小程序投稿 → 云函数 → GitHub Issue 载荷
    const submitResult = await handler.main(baseEvent());
    if (!submitResult.ok) throw new Error(`云函数模拟投稿失败: ${submitResult.message}`);
    const issueNumber = submitResult.issue_number;
    const cloudCall = calls[0];
    steps.push(`云函数模拟创建 Issue #${issueNumber}`);

    // 2. issue-intake 自动检查
    const openedEventPath = path.join(temp, '.e2e-opened.json');
    fs.writeFileSync(openedEventPath, JSON.stringify(eventFromCloudCall(cloudCall, issueNumber), null, 2));
    runNode(['scripts/issue-intake.mjs', '--event', openedEventPath, '--dry-run'], temp);
    const intakeResult = JSON.parse(fs.readFileSync(path.join(temp, 'issue-result.json'), 'utf8'));
    if (!intakeResult.valid) {
      throw new Error(`issue-intake 校验失败: ${JSON.stringify(intakeResult.errors)}`);
    }
    if (!intakeResult.add_labels.includes('status/ready')) {
      throw new Error('issue-intake 未添加 status/ready');
    }
    if (intakeResult.add_labels.includes('source/github')) {
      throw new Error('小程序来源不应误加 source/github');
    }
    steps.push('issue-intake 自动检查通过并生成标签计划');

    // 3. 协作者添加 status/reviewed → apply-issue 入库 + 构建（临时仓库内提交，不 push）
    const labeledEventPath = path.join(temp, '.e2e-labeled.json');
    fs.writeFileSync(
      labeledEventPath,
      JSON.stringify(eventFromCloudCall(cloudCall, issueNumber, 'labeled', ['status/ready', 'status/reviewed']), null, 2)
    );
    runNode(
      ['scripts/apply-issue.mjs', '--event', labeledEventPath, '--apply', '--no-push'],
      temp
    );
    const storesAfterPublish = fs
      .readdirSync(path.join(temp, 'data/stores'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(temp, 'data/stores', f), 'utf8')));
    const newStore = storesAfterPublish.find((s) => s.name === 'E2E 端到端模拟谷店');
    if (!newStore) throw new Error('apply-issue 未写入新门店');
    if (newStore.verification !== 'reviewed') throw new Error('新门店 verification 应为 reviewed');
    if (newStore.review?.source_issue !== issueNumber) throw new Error('review.source_issue 未记录');
    if (newStore.review?.reviewed_by !== 'e2e-tester') throw new Error('review.reviewed_by 未记录');
    const manifestAfterPublish = JSON.parse(
      fs.readFileSync(path.join(temp, 'data/manifest/manifest.json'), 'utf8')
    );
    if (manifestAfterPublish.counts.stores !== baseCounts.stores + 1) {
      throw new Error(`发布后 stores 应为 ${baseCounts.stores + 1}，实际 ${manifestAfterPublish.counts.stores}`);
    }
    const bundledText = fs.readFileSync(path.join(temp, 'miniprogram/data/bundled.js'), 'utf8');
    if (!bundledText.includes('E2E 端到端模拟谷店')) {
      throw new Error('小程序内置兜底数据未包含新门店');
    }
    const overviewAfterPublish = JSON.parse(
      fs.readFileSync(path.join(temp, 'review/data/overview.json'), 'utf8')
    );
    if (overviewAfterPublish.counts.stores !== baseCounts.stores + 1) {
      throw new Error('协作台 overview 未同步新门店');
    }
    const lastCommit = runGit(['log', '-1', '--pretty=%s'], temp);
    if (!lastCommit.includes(`publish issue #${issueNumber}`)) {
      throw new Error(`发布提交信息异常: ${lastCommit}`);
    }
    steps.push(`apply-issue 写入 ${newStore.id}，提交并同步小程序/协作台产物`);

    // 4. 目击记录投稿 → intake → apply
    const obsEvent = baseEvent({
      type: 'observation',
      store_id: 'store-sh-001',
      name: '',
      product_types: ['pass'],
      box_nos: ['52.0'],
      source_url: 'https://example.com/arkmap-e2e-observation',
      notes: 'E2E 目击记录',
      requestId: 'req-e2e-obs-12345678',
    });
    const obsResult = await handler.main(obsEvent);
    if (!obsResult.ok) throw new Error('云函数模拟目击投稿失败');
    const obsCall = calls[calls.length - 1];
    const obsOpenedPath = path.join(temp, '.e2e-obs-opened.json');
    fs.writeFileSync(
      obsOpenedPath,
      JSON.stringify(eventFromCloudCall(obsCall, obsResult.issue_number), null, 2)
    );
    runNode(['scripts/issue-intake.mjs', '--event', obsOpenedPath, '--dry-run'], temp);
    const obsIntake = JSON.parse(fs.readFileSync(path.join(temp, 'issue-result.json'), 'utf8'));
    if (!obsIntake.valid) throw new Error(`目击 intake 校验失败: ${JSON.stringify(obsIntake.errors)}`);
    const obsLabeledPath = path.join(temp, '.e2e-obs-labeled.json');
    fs.writeFileSync(
      obsLabeledPath,
      JSON.stringify(
        eventFromCloudCall(obsCall, obsResult.issue_number, 'labeled', ['status/ready', 'status/reviewed']),
        null,
        2
      )
    );
    runNode(
      ['scripts/apply-issue.mjs', '--event', obsLabeledPath, '--apply', '--no-push'],
      temp
    );
    const obsFiles = fs
      .readdirSync(path.join(temp, 'data/observations'))
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(fs.readFileSync(path.join(temp, 'data/observations', f), 'utf8')));
    const newObs = obsFiles.find((o) => o.source_url === 'https://example.com/arkmap-e2e-observation');
    if (!newObs) throw new Error('apply-issue 未写入目击记录');
    if (!newObs.box_ids.includes('box-pass-52')) throw new Error('目击记录未映射盒号 52.0');
    const manifestAfterObs = JSON.parse(
      fs.readFileSync(path.join(temp, 'data/manifest/manifest.json'), 'utf8')
    );
    if (manifestAfterObs.counts.observations !== baseCounts.observations + 1) {
      throw new Error(
        `目击发布后 observations 应为 ${baseCounts.observations + 1}，实际 ${manifestAfterObs.counts.observations}`
      );
    }
    steps.push(`目击记录 ${newObs.id} 入库并映射 box-pass-52`);

    // 5. 全量校验
    const validation = runNode(['scripts/validate-data.mjs'], temp);
    if (!validation.includes('data validation passed')) {
      throw new Error('发布后全量校验未通过');
    }
    steps.push('发布后全量数据校验通过');

    // 6. 维护降级模拟：把一家门店 last_verified_at 改到 90 天前
    const targetStorePath = path.join(temp, 'data/stores/store-sh-001.json');
    const targetStore = JSON.parse(fs.readFileSync(targetStorePath, 'utf8'));
    targetStore.last_verified_at = '2026-01-01';
    fs.writeFileSync(targetStorePath, JSON.stringify(targetStore, null, 2) + '\n');
    runNode(['scripts/maintain.mjs', '--apply', '--now', '2026-12-26T12:00:00Z'], temp);
    const downgraded = JSON.parse(fs.readFileSync(targetStorePath, 'utf8'));
    if (downgraded.verification !== 'dormant') {
      throw new Error('维护脚本未把长期未核对门店降级为 dormant');
    }
    const freshness = JSON.parse(fs.readFileSync(path.join(temp, 'data/manifest/freshness.json'), 'utf8'));
    if (freshness.counts.dormant_stores !== 1) {
      throw new Error(`freshness 报告 dormant_stores 应为 1，实际 ${freshness.counts.dormant_stores}`);
    }
    runNode(['scripts/build-datasets.mjs'], temp);
    steps.push('维护脚本自动降级 dormant 并重建数据成功');

    console.log('✅ E2E 模拟测试通过');
    for (const step of steps) console.log('  - ' + step);
    console.log(`  - 临时仓库: ${temp}（已清理）`);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ E2E 模拟测试失败');
  console.error(err);
  process.exit(1);
});
