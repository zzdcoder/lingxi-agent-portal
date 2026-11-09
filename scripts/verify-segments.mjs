/**
 * 分段归并逻辑校验（§20 F2.2）
 *
 * 目的：为 `useChat.ts` 的 appendSegment / joinSegments 提供可执行的语义固化，
 * 避免后续改动把「双意图分段」悄悄退回成「两段文字粘连」。
 *
 * 为什么复制实现而不是 import：
 * 项目当前没有测试框架（无 vitest/jest），为一条纯函数逻辑引入整套测试栈
 * 成本过高；两个函数是纯函数、无依赖，复制后靠本脚本比对语义即可。
 * **改动 useChat.ts 中的实现时，必须同步本文件的副本**（已在两处标注）。
 *
 * 运行：node scripts/verify-segments.mjs
 */
import assert from 'node:assert/strict';

// ==== 以下两个函数是 useChat.ts 的副本，改动时请同步（标注：COPY-A） ====
function appendSegment(segments, branch, text) {
  const next = [...(segments ?? [])];
  const last = next[next.length - 1];
  if (last && last.branch === branch) {
    next[next.length - 1] = { ...last, content: last.content + text };
  } else {
    next.push({ branch, content: text });
  }
  return next;
}

function joinSegments(segments) {
  if (!segments || segments.length === 0) return '';
  return segments
    .map((segment) => segment.content)
    .filter((content) => content.length > 0)
    .join('\n\n');
}
// ==== COPY-A 结束 ====

let pass = 0;
let fail = 0;

function check(name, fn) {
  try {
    fn();
    console.log(`PASS ${name}`);
    pass += 1;
  } catch (err) {
    console.log(`FAIL ${name}\n     ${err.message}`);
    fail += 1;
  }
}

// ---- 场景 1：双意图并行（knowledge 多次推送 → task 多次推送 → final 一次）----
check('双意图并行归并为 3 段', () => {
  let s = [];
  s = appendSegment(s, 'knowledge', '全国包邮门槛为');
  s = appendSegment(s, 'knowledge', '99元。');
  s = appendSegment(s, 'task', '审批已通过并执行完成。');
  s = appendSegment(s, 'task', '用户 testuser99 已删除。');
  s = appendSegment(s, 'final', '综合建议：无需额外操作。');

  assert.equal(s.length, 3, `段数应为 3，实际 ${s.length}`);
  assert.deepEqual(s[0], { branch: 'knowledge', content: '全国包邮门槛为99元。' });
  assert.deepEqual(s[1], {
    branch: 'task',
    content: '审批已通过并执行完成。用户 testuser99 已删除。',
  });
  assert.deepEqual(s[2], { branch: 'final', content: '综合建议：无需额外操作。' });
});

check('content 为各段按序拼接（供后端历史消息使用）', () => {
  let s = [];
  s = appendSegment(s, 'knowledge', 'A');
  s = appendSegment(s, 'task', 'B');
  s = appendSegment(s, 'final', 'C');
  assert.equal(joinSegments(s), 'A\n\nB\n\nC');
});

// ---- 场景 2：老后端不推 branch（空串）→ 退化为单段，与原行为一致 ----
check('无 branch 时全部并入同一段', () => {
  let t = [];
  t = appendSegment(t, '', '第一句。');
  t = appendSegment(t, '', '第二句。');
  assert.deepEqual(t, [{ branch: '', content: '第一句。第二句。' }]);
  assert.equal(joinSegments(t), '第一句。第二句。', '同段内不应插入额外分隔');
});

// ---- 场景 3：非连续同分支不回溯合并（符合后端「节点跑完才推」的特性）----
check('非连续同分支不回溯合并', () => {
  let u = [];
  u = appendSegment(u, 'knowledge', 'K1');
  u = appendSegment(u, 'task', 'T1');
  u = appendSegment(u, 'knowledge', 'K2');
  assert.equal(u.length, 3, '应保留 3 段（不做跨段合并）');
});

// ---- 场景 4：边界 ----
check('空 segments 拼接为空串', () => {
  assert.equal(joinSegments([]), '');
  assert.equal(joinSegments(undefined), '');
});

check('空内容段不产生多余分隔', () => {
  const s = [
    { branch: 'knowledge', content: 'A' },
    { branch: 'task', content: '' },
    { branch: 'final', content: 'C' },
  ];
  assert.equal(joinSegments(s), 'A\n\nC');
});

console.log(
  `\n${fail === 0 ? 'ALL PASS' : 'HAS FAILURES'} — pass=${pass} fail=${fail}`,
);
process.exit(fail === 0 ? 0 : 1);
