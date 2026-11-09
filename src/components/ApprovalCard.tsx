import { useCallback, useMemo, useState } from 'react';
import { Check, X, Clock, ShieldAlert, Layers } from 'lucide-react';
import type { ApprovalAction, ApprovalData, ApprovalDecision } from '../types';
import { submitApprovalDecision } from '../services/llm';

interface ApprovalCardProps {
  approval: ApprovalData;
  /** 是否已被外部标记为提交中（如 SSE 已回显决策待确认），默认使用内部提交态 */
  submitting?: boolean;
  /**
   * 决策提交成功的回调（供上层翻转状态、启动轮询兜底）
   *
   * §20 F3.2：`result` 携带后端回传的 `task_execution_id` —— 上层凭它轮询
   * `GET /api/agent/tasks/{id}` 获取执行结果（用户离开会话/SSE 断连时的唯一通道）。
   */
  onDecided?: (decision: ApprovalDecision, result?: ApprovalDecisionResult) => void;
}

/** 审批决策受理回执（后端 POST /approval/{id}/decision 响应） */
export interface ApprovalDecisionResult {
  approval_id: string;
  task_execution_id?: string | null;
  conversation_id?: string | null;
}

/** 状态角标文案与配色 */
const STATUS_META: Record<string, { label: string; className: string; dot: string }> = {
  pending: {
    label: '待审批',
    className: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    dot: 'bg-amber-400',
  },
  approved: {
    label: '已同意',
    className: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    dot: 'bg-emerald-400',
  },
  rejected: {
    label: '已拒绝',
    className: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    dot: 'bg-rose-400',
  },
  canceled: {
    label: '已取消',
    className: 'bg-surface-600/20 text-surface-400 border-surface-600/40',
    dot: 'bg-surface-500',
  },
};

/** 操作类型徽章配色与文案 */
const TYPE_META: Record<string, { label: string; className: string; icon: string }> = {
  insert: { label: '新增数据', className: 'bg-sky-500/15 text-sky-300 border-sky-500/30', icon: '＋' },
  update: { label: '修改数据', className: 'bg-orange-500/15 text-orange-300 border-orange-500/30', icon: '✎' },
  delete: { label: '删除数据', className: 'bg-rose-500/15 text-rose-300 border-rose-500/30', icon: '✕' },
};

function getTypeMeta(type: string) {
  return TYPE_META[type] ?? {
    label: type || '数据操作',
    className: 'bg-surface-600/20 text-surface-300 border-surface-600/40',
    icon: '!',
  };
}

function getStatusMeta(status: string) {
  return STATUS_META[status] ?? STATUS_META.pending;
}

/** 将工具参数拆为明细分区：values=内容，filters=影响范围，其余键=附加参数 */
function splitParams(params: Record<string, unknown>) {
  const { values, filters, ...extra } = params as {
    values?: Record<string, unknown>;
    filters?: Record<string, unknown>;
  };
  return { values, filters, extra };
}

/** 单个操作的明细区块（多 action 列表项复用） */
function ActionDetailBlock({ action }: { action: ApprovalAction }) {
  const typeMeta = getTypeMeta(action.approval_type);
  const { values, filters, extra } = splitParams(action.tool_params ?? {});
  const blocking = Object.keys(extra).length ? (
    <KeyValueSection title="附加参数" data={extra} accent="surface" />
  ) : null;
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-2 text-xs font-medium text-surface-300">
        <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border ${typeMeta.className}`}>
          <span className="text-[10px]">{typeMeta.icon}</span>
          {typeMeta.label}
        </span>
        <span className="font-mono truncate">{action.target_table || '-'}</span>
      </div>
      <KeyValueSection title="修改内容 (values)" data={values} accent="primary" />
      <KeyValueSection title="影响范围 (filters)" data={filters} accent="amber" />
      {blocking}
    </div>
  );
}

/** 将值格式化为可读文本（对象/数组折叠、长值截断） */
function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '-';
  if (typeof value === 'object') {
    try {
      const text = JSON.stringify(value);
      return text.length > 60 ? `${text.slice(0, 60)}...` : text;
    } catch {
      return String(value);
    }
  }
  const text = String(value);
  return text.length > 60 ? `${text.slice(0, 60)}...` : text;
}

/**
 * 键值对明细表格（values: 修改/插入内容；filters: 影响范围条件）
 */
const SECTION_HEAD_STYLE: Record<string, string> = {
  primary: 'bg-primary-500/10',
  amber: 'bg-amber-500/10',
  surface: 'bg-surface-600/10',
};

function KeyValueSection({
  title,
  data,
  accent,
}: {
  title: string;
  data: Record<string, unknown> | undefined;
  accent: keyof typeof SECTION_HEAD_STYLE;
}) {
  const entries = Object.entries(data ?? {});
  if (entries.length === 0) return null;

  return (
    <div className="rounded-xl border border-surface-700/40 overflow-hidden">
      <div className={`px-3 py-1.5 text-xs font-medium text-surface-300 ${SECTION_HEAD_STYLE[accent]} border-b border-surface-700/40`}>
        {title}
      </div>
      <div className="divide-y divide-surface-800/60">
        {entries.map(([key, value]) => (
          <div key={key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-2 px-3 py-1.5 text-sm">
            <span className="text-surface-400 font-mono truncate">{key}</span>
            <span className="text-surface-200 break-all">{formatValue(value)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * 审批卡片（设计文档 §7.5）
 *
 * 六个区块：
 * - 头部：操作类型（insert 蓝 / update 橙 / delete 红）+ 目标表 + 状态角标
 * - 明细：修改/插入内容（values）+ 影响范围（filters）
 * - 上下文：发起人 / 发起时间
 * - 操作：同意 / 拒绝按钮 + 拒绝原因（可选输入），仅 pending 可点
 * - 回显：审批人 / 审批意见 / 审批时间（终态展示）
 * - 提示：等待超时说明（SSE 心跳保活，超时经轮询兜底）
 */
export function ApprovalCard({ approval, submitting: externalSubmitting, onDecided }: ApprovalCardProps) {
  const [reason, setReason] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const typeMeta = useMemo(() => getTypeMeta(approval.approval_type), [approval.approval_type]);
  const statusMeta = useMemo(() => getStatusMeta(approval.status), [approval.status]);
  const isPending = approval.status === 'pending' && !submitted;
  const isSubmitting = submitting || externalSubmitting;
  const params = approval.tool_params ?? {};

  // 多 action：一次中断含多个写操作，渲染操作列表（批次级决策）
  const multiActions = approval.actions && approval.actions.length > 1 ? approval.actions : null;

  const handleDecision = useCallback(async (decision: ApprovalDecision) => {
    setSubmitting(true);
    setError('');
    try {
      const result = await submitApprovalDecision(approval.id, decision, decision === 'rejected' ? (reason.trim() || undefined) : undefined);
      setSubmitted(true);
      // §20 F3.2：把 task_execution_id 一并交给上层，由上层启动轮询兜底
      onDecided?.(decision, {
        approval_id: result.approval_id,
        task_execution_id: result.task_execution_id,
        conversation_id: result.conversation_id,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : '审批提交失败，请重试');
      setSubmitting(false);
    }
  }, [approval.id, onDecided, reason]);

  return (
    <div className="w-full min-w-[320px] max-w-[460px] rounded-2xl border border-surface-700/40 bg-surface-950/80 shadow-xl shadow-black/30 overflow-hidden">
      {/* 头部：操作类型 + 目标表 + 状态角标 */}
      <div className="px-4 py-3 flex items-center gap-2.5 border-b border-surface-800/70 bg-surface-900/40">
        <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${typeMeta.className}`}>
          <span className="text-[10px]">{typeMeta.icon}</span>
          {typeMeta.label}
        </span>
        <span className="flex items-center gap-1 text-sm font-medium text-surface-100 truncate font-mono">
          <ShieldAlert size={13} className="text-surface-500" />
          {approval.target_table || '-'}
        </span>
        <span className={`ml-auto inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium border ${statusMeta.className}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dot} ${approval.status === 'pending' ? 'animate-pulse' : ''}`} />
          {statusMeta.label}
        </span>
      </div>

      {/* 明细：待审批的操作内容（多 action 渲染操作列表，单 action 渲染明细区块） */}
      <div className="px-4 py-3 space-y-2.5">
        {multiActions ? (
          <>
            <div className="flex items-center gap-1.5 text-xs text-surface-400">
              <Layers size={13} className="text-surface-500" />
              本次操作共 {multiActions.length} 项（同一审批单，一次决策）
            </div>
            {multiActions.map((action, idx) => (
              <ActionDetailBlock key={`${action.target_table}-${idx}`} action={action} />
            ))}
          </>
        ) : (
          <ActionDetailBlock
            action={{ approval_type: approval.approval_type, target_table: approval.target_table, tool_params: params }}
          />
        )}
      </div>

      {/* 上下文：发起人 / 发起时间 */}
      <div className="px-4 py-2 border-t border-surface-800/60 flex items-center gap-3 text-xs text-surface-500">
        <span>发起人：{approval.requester_id || '-'}</span>
        {approval.created_at && <span>于 {approval.created_at}</span>}
      </div>

      {/* 回显：审批人 / 意见（终态展示） */}
      {!isPending && approval.status !== 'pending' && (
        <div className="px-4 py-2 border-t border-surface-800/60 space-y-1 text-xs text-surface-400 bg-surface-900/20">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1">
              {approval.status === 'approved' ? <Check size={13} className="text-emerald-400" /> : <X size={13} className="text-rose-400" />}
              审批人：{approval.approved_by || '-'}
            </span>
            {approval.updated_at && <span>{approval.updated_at}</span>}
          </div>
          {approval.decision_reason && (
            <div className="text-surface-400">审批意见：{approval.decision_reason}</div>
          )}
        </div>
      )}

      {/* 操作：同意 / 拒绝（仅 pending 可交互） */}
      {approval.status === 'pending' && (
        <div className="px-4 py-3 border-t border-surface-800/60 space-y-2.5">
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => handleDecision('approved')}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-500/90 hover:bg-emerald-500 text-surface-950 text-sm font-medium py-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Check size={15} /> 同意执行
            </button>
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => handleDecision('rejected')}
              className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/40 text-sm font-medium py-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <X size={15} /> 拒绝
            </button>
          </div>

          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={isSubmitting}
            placeholder="拒绝原因（可选，最长 255 字）"
            maxLength={255}
            className="w-full rounded-lg bg-surface-900/70 border border-surface-700/40 px-3 py-1.5 text-xs text-surface-200 placeholder:text-surface-600 focus:outline-none focus:border-primary-500/50 disabled:opacity-50"
          />

          {/* 提交失败提示 */}
          {error && (
            <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              {error}
            </div>
          )}

          {/* 提示：等待超时说明 */}
          <div className="flex items-center gap-1.5 text-[11px] text-surface-500">
            <Clock size={11} />
            {isSubmitting
              ? submitted
                ? '决策已受理，正在恢复执行并推送结果…'
                : '正在提交决策…'
              : '审批等待期连接保持（心跳保活），超时后可刷新页面或经轮询获取结果。'}
          </div>
        </div>
      )}
    </div>
  );
}