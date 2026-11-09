import { useCallback, useMemo, useState } from 'react';
import { HelpCircle, Send, Clock, CheckCircle2, XCircle, ChevronLeft, ChevronRight, AlertTriangle } from 'lucide-react';
import type { ClarificationData } from '../types';
import { submitClarifyAnswer, cancelClarify } from '../services/llm';

interface ClarificationCardProps {
  clarification: ClarificationData;
  /** 是否已由外部标记为提交中（如 SSE 已回显受理），默认使用内部提交态 */
  submitting?: boolean;
  /** 批量答案提交成功的回调（供上层翻转状态等） */
  onAnswered?: (answers: string[]) => void;
  /** 取消追问成功的回调 */
  onCanceled?: () => void;
}

/**
 * 追问卡片（任务追问 HITL，设计文档 §5.6 / HITL §7）
 *
 * 场景：任务 Agent 执行时 LLM 信息不足，经 ask_user 工具中断追问（一次可追问多个问题）。
 * 结构（pending）：
 * - 头部：追问图标 + 状态角标（待回答 琥珀 / 已回答 翠绿 / 已取消 玫红）
 * - 进度：多问题时展示 "第 x / N 题" + 进度条
 * - 向导：逐题作答（下一步 / 上一步），最后一题「提交全部回答」；
 *   任意时刻可「取消追问」（终止任务）
 * - 回显：answered 展示全部 问题-回答 对；canceled 展示取消说明
 * - 提示：等待恢复说明（提交后 SSE 推送最终结果）
 */
export function ClarificationCard({ clarification, submitting: externalSubmitting, onAnswered, onCanceled }: ClarificationCardProps) {
  // 问题列表：多问题优先，单问题/旧数据回退 [question]
  const questions = useMemo(() => {
    const qs =
      clarification.questions && clarification.questions.length
        ? clarification.questions.map(String)
        : clarification.question
          ? [clarification.question]
          : [];
    return qs.length ? qs : ['请补充相关信息'];
  }, [clarification]);

  const total = questions.length;

  const [answers, setAnswers] = useState<string[]>(() => Array(total).fill(''));
  const [currentIndex, setCurrentIndex] = useState(0);
  const [submitted, setSubmitted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const [canceledLocal, setCanceledLocal] = useState(false);
  const [error, setError] = useState('');
  /** 提交成功后即时回显的批量答案（不等 SSE 回显，保证回答信息立即可见） */
  const [submittedAnswers, setSubmittedAnswers] = useState<string[] | null>(null);

  const isCanceled = Boolean(clarification.canceled || canceledLocal || clarification.status === 'canceled');
  const isAnswered = clarification.status === 'answered' || submittedAnswers !== null;
  const isPending = clarification.status === 'pending' && !submitted && !isCanceled;
  const isSubmitting = submitting || externalSubmitting;
  /** 回显内容：优先本地即时值，其次后端批量 answers，最后单 answer（刷新重建场景） */
  const displayAnswers =
    submittedAnswers ??
    (clarification.answers && clarification.answers.length
      ? clarification.answers.map(String)
      : clarification.answer
        ? [clarification.answer]
        : []);
  const showAnswered = isAnswered && displayAnswers.length > 0;

  const handlePrev = useCallback(() => {
    setCurrentIndex((i) => Math.max(0, i - 1));
    setError('');
  }, []);

  const handleNext = useCallback(() => {
    if (!answers[currentIndex].trim()) {
      setError('请先回答当前问题再继续');
      return;
    }
    setError('');
    setCurrentIndex((i) => Math.min(total - 1, i + 1));
  }, [answers, currentIndex, total]);

  const handleSubmit = useCallback(async () => {
    if (answers.some((a) => !a.trim())) {
      setError('还有问题未回答，请完成全部问题后再提交');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const cleaned = answers.map((a) => a.trim());
      await submitClarifyAnswer(clarification.id, cleaned);
      setSubmittedAnswers(cleaned);
      setSubmitted(true);
      onAnswered?.(cleaned);
    } catch (err) {
      setError(err instanceof Error ? err.message : '回答提交失败，请重试');
      setSubmitting(false);
    }
  }, [answers, clarification.id, onAnswered]);

  const handleCancel = useCallback(async () => {
    if (!window.confirm('取消后任务将终止，Agent 会告知你已取消补充信息并给出修复建议。确定取消本次追问吗？')) {
      return;
    }
    setCanceling(true);
    setError('');
    try {
      await cancelClarify(clarification.id);
      setCanceledLocal(true);
      onCanceled?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : '取消失败，请重试');
      setCanceling(false);
    }
  }, [clarification.id, onCanceled]);

  const statusMeta = isCanceled
    ? { label: '已取消', className: 'border-rose-500/30 bg-rose-500/15 text-rose-300', dot: 'bg-rose-400' }
    : showAnswered || isAnswered
      ? { label: '已回答', className: 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300', dot: 'bg-emerald-400' }
      : { label: '待回答', className: 'border-amber-500/30 bg-amber-500/15 text-amber-300', dot: 'bg-amber-400' };

  const currentQuestion = questions[currentIndex];

  return (
    <div className="w-full min-w-[320px] max-w-[460px] rounded-2xl border border-surface-700/40 bg-surface-950/80 shadow-xl shadow-black/30 overflow-hidden">
      {/* 头部：追问标识 + 状态角标 */}
      <div className="px-4 py-3 flex items-center gap-2.5 border-b border-surface-800/70 bg-surface-900/40">
        <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium border border-sky-500/30 bg-sky-500/15 text-sky-300">
          <HelpCircle size={12} />
          任务追问
        </span>
        <span className="flex items-center gap-1 text-sm font-medium text-surface-100 truncate">
          信息不足，需要你补充
        </span>
        <span className={`ml-auto inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium border ${statusMeta.className}`}>
          <span className={`w-1.5 h-1.5 rounded-full ${statusMeta.dot} ${isPending ? 'animate-pulse' : ''}`} />
          {statusMeta.label}
        </span>
      </div>

      {/* 进度（多问题时展示）：第 x / N 题 */}
      {isPending && total > 1 && (
        <div className="px-4 pt-3">
          <div className="flex items-center justify-between text-[11px] text-surface-500 mb-1.5">
            <span>第 {currentIndex + 1} / {total} 题</span>
            <span>{total} 个问题</span>
          </div>
          <div className="h-1 rounded-full bg-surface-800/70 overflow-hidden">
            <div
              className="h-full rounded-full bg-sky-500/70 transition-all duration-300"
              style={{ width: `${((currentIndex + 1) / total) * 100}%` }}
            />
          </div>
        </div>
      )}

      {/* 问题内容（pending：逐题展示；终态：展示全部问题） */}
      <div className="px-4 py-3">
        {isPending ? (
          <p className="text-sm text-surface-200 leading-relaxed whitespace-pre-wrap break-words">
            {currentQuestion || '-'}
          </p>
        ) : (
          <div className="space-y-2.5">
            {questions.map((q, i) => (
              <div key={i} className="space-y-0.5">
                <p className="text-[11px] text-surface-500">第 {i + 1} 问</p>
                <p className="text-sm text-surface-200 leading-relaxed whitespace-pre-wrap break-words">{q || '-'}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 回答回显（answered 终态展示，含回答人与时间） */}
      {showAnswered && (
        <div className="px-4 py-2.5 border-t border-surface-800/60 space-y-1.5 text-xs text-surface-400 bg-surface-900/20">
          {displayAnswers.map((ans, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <CheckCircle2 size={13} className="text-emerald-400 mt-0.5 flex-shrink-0" />
              <span className="text-surface-200 break-all">{ans || '-'}</span>
            </div>
          ))}
          <div className="flex items-center justify-between pl-5">
            <span>回答人：{clarification.answered_by || '-'}</span>
            {clarification.answered_at && <span>{clarification.answered_at}</span>}
          </div>
        </div>
      )}

      {/* 取消回显（canceled 终态） */}
      {isCanceled && !showAnswered && (
        <div className="px-4 py-3 border-t border-surface-800/60 flex items-start gap-2 text-xs text-surface-400 bg-surface-900/20">
          <XCircle size={14} className="text-rose-400 mt-0.5 flex-shrink-0" />
          <div className="space-y-1">
            <p className="text-surface-300">你已取消本次追问，未提交任何回答。</p>
            <p>Agent 将基于现有信息继续处理，并给出修复建议。</p>
          </div>
        </div>
      )}

      {/* 操作：多问题向导（仅 pending 可交互，提交/取消后切换为回显区） */}
      {isPending && (
        <div className="px-4 py-3 border-t border-surface-800/60 space-y-2.5">
          <textarea
            value={answers[currentIndex]}
            onChange={(e) => {
              setAnswers((prev) => prev.map((v, i) => (i === currentIndex ? e.target.value : v)));
              if (e.target.value.trim()) setError('');
            }}
            disabled={isSubmitting || canceling}
            placeholder={`回答第 ${currentIndex + 1} 个问题（必填，最长 500 字）`}
            maxLength={500}
            rows={3}
            className="w-full rounded-lg bg-surface-900/70 border border-surface-700/40 px-3 py-2 text-sm text-surface-200 placeholder:text-surface-600 focus:outline-none focus:border-primary-500/50 disabled:opacity-50 resize-none"
          />

          {/* 按钮区：左侧取消，右侧向导（下一步 / 提交） */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={isSubmitting || canceling}
              onClick={handleCancel}
              className="inline-flex items-center justify-center gap-1 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-sm font-medium py-2 px-3 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {canceling ? '取消中…' : '取消追问'}
            </button>

            <div className="flex-1" />

            {currentIndex > 0 && (
              <button
                type="button"
                disabled={isSubmitting || canceling}
                onClick={handlePrev}
                className="inline-flex items-center justify-center gap-1 rounded-xl border border-surface-700/50 bg-surface-900/60 hover:bg-surface-800/80 text-surface-300 text-sm font-medium py-2 px-3 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <ChevronLeft size={14} /> 上一步
              </button>
            )}

            {currentIndex < total - 1 ? (
              <button
                type="button"
                disabled={isSubmitting || canceling}
                onClick={handleNext}
                className="inline-flex items-center justify-center gap-1 rounded-xl bg-sky-500/90 hover:bg-sky-500 text-surface-950 text-sm font-medium py-2 px-4 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                下一步 <ChevronRight size={14} />
              </button>
            ) : (
              <button
                type="button"
                disabled={isSubmitting || canceling}
                onClick={handleSubmit}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-sky-500/90 hover:bg-sky-500 text-surface-950 text-sm font-medium py-2 px-4 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Send size={14} /> {isSubmitting ? '提交中…' : `提交全部回答${total > 1 ? `（${total})` : ''}`}
              </button>
            )}
          </div>

          {/* 提交失败/校验提示 */}
          {error && (
            <div className="flex items-center gap-1.5 text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-lg px-3 py-2">
              <AlertTriangle size={12} className="flex-shrink-0" />
              {error}
            </div>
          )}

          {/* 提示：提交后等待恢复 */}
          <div className="flex items-center gap-1.5 text-[11px] text-surface-500">
            <Clock size={11} />
            {isSubmitting || canceling
              ? '已受理，正在继续处理任务并推送结果…'
              : total > 1
                ? '逐题回答完成后点击"提交全部回答"，Agent 将基于你的回答继续处理任务。'
                : '提交后 Agent 将基于你的回答继续处理任务，结果经会话流式推送。'}
          </div>
        </div>
      )}
    </div>
  );
}