import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import os from 'node:os';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readWorkflow = (name) =>
  fs.readFileSync(path.join(ROOT, '.github/workflows', name), 'utf8');

function jobBlock(text, name) {
  const start = text.search(new RegExp(`^  ${name}:\\s*$`, 'm'));
  assert.ok(start >= 0, `missing job ${name}`);
  const rest = text.slice(start + 1);
  const next = rest.search(/^  [A-Za-z0-9_-]+:\s*$/m);
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
}

function stepBlock(job, name) {
  const start = job.indexOf(`- name: ${name}`);
  assert.ok(start >= 0, `missing step ${name}`);
  const rest = job.slice(start + 1);
  const next = rest.search(/^      - /m);
  return next < 0 ? job.slice(start) : job.slice(start, start + 1 + next);
}

function runBlocks(yaml) {
  return [...yaml.matchAll(/^        run: \|\n((?:          .*\n)+)/gm)].map((m) => m[1]);
}

test('auto-review.yml 只保留 workflow_dispatch 人工回退，移除 issues/labeled 自动发布触发', () => {
  const text = readWorkflow('auto-review.yml');
  assert.match(text, /^on:\n  workflow_dispatch:/m);
  const onBlock = text.slice(text.indexOf('on:'), text.indexOf('permissions:'));
  assert.doesNotMatch(onBlock, /^  issues:/m);
  assert.doesNotMatch(text, /types:\s*\[[^\]]*labeled/);
  assert.doesNotMatch(text, /auto-review --event/);
  assert.match(text, /rollback-auto --issue "\$ISSUE_NUMBER" --commit "\$COMMIT_HASH" --apply/);
});

test('auto-review.yml 回退不受 ARKMAP_AUTO_REVIEW 开关限制，保留共享并发组与最小权限', () => {
  const text = readWorkflow('auto-review.yml');
  const rollback = jobBlock(text, 'rollback');
  assert.match(rollback, /if: github\.event_name == 'workflow_dispatch'/);
  assert.doesNotMatch(rollback, /ARKMAP_AUTO_REVIEW/);
  assert.match(rollback, /group: publish-approved/);
  assert.match(rollback, /cancel-in-progress: false/);
  assert.match(text, /^permissions: \{\}/m);
  assert.match(rollback, /permissions:\n      contents: write\n      issues: write\n      actions: write/);
  assert.doesNotMatch(text, /pull_request_target/);
});

test('issue-intake.yml 自动发布是 intake 成功后的独立 needs job，仅原始 opened/edited 非 PR 且开关开启', () => {
  const text = readWorkflow('issue-intake.yml');
  const intake = jobBlock(text, 'intake');
  const auto = jobBlock(text, 'auto-publish');
  assert.match(intake, /run: go run \.\/cmd\/arkmap issue-intake --event "\$GITHUB_EVENT_PATH"/);
  assert.match(auto, /needs: intake/);
  assert.match(auto, /github\.event_name == 'issues'/);
  assert.match(auto, /github\.event\.action == 'opened' \|\| github\.event\.action == 'edited'/);
  assert.doesNotMatch(auto, /labeled/);
  assert.match(auto, /github\.event\.issue\.pull_request == null/);
  assert.match(auto, /vars\.ARKMAP_AUTO_REVIEW == '1'/);
  assert.match(auto, /group: publish-approved/);
  assert.match(auto, /cancel-in-progress: false/);
  assert.match(auto, /permissions:\n      contents: write\n      issues: write\n      actions: write/);
});

test('自动发布步骤按顺序执行：原始事件直接传给 Go auto-review CLI -> 仅成功时派发 build/pages', () => {
  const text = readWorkflow('issue-intake.yml');
  const auto = jobBlock(text, 'auto-publish');
  const evaluate = stepBlock(auto, 'Evaluate low-risk automatic publish');
  const dispatch = stepBlock(auto, 'Trigger data build and Pages deploy');
  assert.ok(auto.indexOf('Evaluate low-risk automatic publish') < auto.indexOf('Trigger data build and Pages deploy'));

  assert.doesNotMatch(auto, /Refresh issue payload/, '不得再生成派生事件');
  assert.doesNotMatch(auto, /gh api /, '工作流不得重复 GET 最新 Issue');
  assert.doesNotMatch(auto, /auto-review-event\.json/);
  assert.doesNotMatch(auto, /GITHUB_OUTPUT/, '不再需要 shell 重读脚本输出 ready');
  assert.doesNotMatch(evaluate, /steps\.refresh/);
  assert.doesNotMatch(evaluate, /ARKMAP_NOW: \$\{\{/, '不得用派生事件时间覆盖 ARKMAP_NOW');

  assert.match(evaluate, /run: go run \.\/cmd\/arkmap auto-review --event "\$GITHUB_EVENT_PATH" --apply/);
  assert.match(evaluate, /ARKMAP_AUTO_REVIEW: \$\{\{ vars\.ARKMAP_AUTO_REVIEW \}\}/);
  assert.match(evaluate, /ARKMAP_AUTO_DAILY_LIMIT: \$\{\{ vars\.ARKMAP_AUTO_DAILY_LIMIT \}\}/);

  assert.match(dispatch, /if: steps\.auto\.outputs\.published == 'true'/);
  assert.match(dispatch, /gh workflow run build-deploy-data\.yml --repo "\$GITHUB_REPOSITORY" --ref main/);
  assert.match(dispatch, /gh workflow run pages\.yml --repo "\$GITHUB_REPOSITORY" --ref main/);
});

test('工作流安全使用 env，不把事件/输入直接拼进 shell，且不使用强推', () => {
  for (const name of ['issue-intake.yml', 'auto-review.yml']) {
    const text = readWorkflow(name);
    assert.doesNotMatch(text, /git push\s+(-f|--force)/);
    for (const body of runBlocks(text)) {
      assert.doesNotMatch(body, /\$\{\{\s*(github\.event\.issue\.(title|body)|inputs\.)/);
      assert.doesNotMatch(body, /eval\s/);
    }
  }
  const autoReview = readWorkflow('auto-review.yml');
  const validate = stepBlock(jobBlock(autoReview, 'rollback'), 'Validate rollback inputs');
  assert.match(validate, /ISSUE_NUMBER: \$\{\{ inputs\.issue \}\}/);
  assert.match(validate, /COMMIT_HASH: \$\{\{ inputs\.commit \}\}/);
  const validateRun = validate.slice(validate.indexOf('run: |'));
  assert.doesNotMatch(validateRun, /\$\{\{/);
  assert.match(validateRun, /case "\$ISSUE_NUMBER"/);
  assert.match(validateRun, /case "\$COMMIT_HASH"/);
});

test('原始事件防篡改回归：工作流直接传递原始 GITHUB_EVENT_PATH，Go 侧对最新 Issue 做双重核验', () => {
  const intake = readWorkflow('issue-intake.yml');
  const auto = jobBlock(intake, 'auto-publish');
  const evaluate = stepBlock(auto, 'Evaluate low-risk automatic publish');
  const runMatch = evaluate.match(/run: ([^\n]+)/);
  assert.ok(runMatch, 'missing auto-review run command');
  assert.equal(
    runMatch[1].trim(),
    'go run ./cmd/arkmap auto-review --event "$GITHUB_EVENT_PATH" --apply'
  );
  // 事件文件只能被读取，不能被任何步骤重写。
  for (const body of runBlocks(auto)) {
    assert.doesNotMatch(body, />\s*"?\$GITHUB_EVENT_PATH/);
    assert.doesNotMatch(body, /\bjq\b/);
    assert.doesNotMatch(body, /\bgh\s+api\b/);
  }
  // Go CLI 保留：自行 GET 最新 Issue 与原始事件核对，并在写入前再次严格 GET。
  const go = fs.readFileSync(path.join(ROOT, 'internal/arkmap/auto_channel.go'), 'utf8');
  assert.match(go, /client\.FetchIssueSnapshot\(issue\.Number, now\)/);
  assert.match(go, /autoSnapshotExpectedFromEvent\(issue, repo, latest, now\)/);
  assert.match(go, /VerifyIssueSnapshot\(expected, latest/);
  assert.match(go, /client\.VerifyIssueBeforePublish\(latest, now\)/);
  assert.match(go, /事件与最新 Issue 不一致，需人工复核/);
  assert.match(go, /写入前 Issue 发生变动或冲突，已停止且未写入/);
});

test('开关关闭仍可回退：自动发布 job 受 vars 开关控制，rollback 不受开关限制', () => {
  const intake = readWorkflow('issue-intake.yml');
  const auto = jobBlock(intake, 'auto-publish');
  assert.match(auto, /if: >-\n[\s\S]*vars\.ARKMAP_AUTO_REVIEW == '1'/);
  assert.match(auto, /needs: intake/);

  const autoReview = readWorkflow('auto-review.yml');
  const rollback = jobBlock(autoReview, 'rollback');
  assert.match(rollback, /if: github\.event_name == 'workflow_dispatch'/);
  assert.doesNotMatch(rollback, /ARKMAP_AUTO_REVIEW/);
  assert.match(rollback, /rollback-auto --issue "\$ISSUE_NUMBER" --commit "\$COMMIT_HASH" --apply/);
});
