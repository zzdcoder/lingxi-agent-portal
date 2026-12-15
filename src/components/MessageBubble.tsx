import { motion } from 'framer-motion';
import { User, Sparkles, Paperclip, Clock, Loader2 } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { HTMLAttributes, ReactNode } from 'react';
import type { AnswerBranch, Attachment, Message } from '../types';
import { rateLimitMessage } from '../services/llm';
import { CodeBlock } from './CodeBlock';
import { TypingIndicator } from './TypingIndicator';
import { ThinkingIndicator } from './ThinkingIndicator';
import { ApprovalCard } from './ApprovalCard';
import type { ApprovalDecisionResult } from './ApprovalCard';
import { ClarificationCard } from './ClarificationCard';
import { ToolProgressList } from './ToolProgressList';
import { SourceList } from './SourceList';
import { FileCardList } from './FileCard';
import type { ApprovalDecision } from '../types';

interface MessageBubbleProps {
  message: Message;
  index: number;
  /**
   * 审批决策提交成功回调（§20 F3.2）
   * 透传到 ApprovalCard，由上层（useChat）启动任务结果轮询兜底。
   */
  onApprovalDecided?: (
    messageId: string,
    approvalId: string,
    decision: ApprovalDecision,
    result?: ApprovalDecisionResult,
  ) => void;
  /**
   * 思考面板折叠态切换回调（§21.3）
   * 透传到 ThinkingIndicator，折叠态由 useChat 持久化在消息上。
   */
  onToggleThinking?: (messageId: string, collapsed: boolean) => void;
}

interface MarkdownCodeProps extends HTMLAttributes<HTMLElement> {
  inline?: boolean;
  className?: string;
  children?: ReactNode;
}

/**
 * 各分支的段落标题（§20 F2.2）。
 *
 * 双意图并行时，用户需要一眼看出「这段是知识库结论、那段是任务结果」。
 * 单分支场景不显示标题（避免给唯一的段落硬加一个小标题显得啰嗦）。
 * task 分支不单独加标题 —— 它紧接着审批卡片，已由卡片承担了说明作用，
 * 且结论文案本身（「审批已通过并执行完成。」）已自带语境。
 */
const BRANCH_LABELS: Record<Exclude<AnswerBranch, 'task'>, string> = {
  knowledge: '知识库结论',
  chat: '回答',
  final: '综合结论',
};

/**
 * 把一个 assistant 消息拆成「待渲染的段落」。
 *
 * - 有 segments：按分支分段（每段自带 branch，用于标题与去重）
 * - 无 segments（老消息 / 非流式路径）：整体作为一段，branch 为空（不显示标题）
 *
 * 空内容段落会被过滤，避免渲染出空的 Markdown 容器。
 */
function toRenderableSegments(message: Message): Array<{ branch: AnswerBranch | ''; content: string }> {
  const segments = message.segments?.length
    ? message.segments
    : [{ branch: '' as const, content: message.content }];
  return segments.filter(segment => segment.content.trim().length > 0);
}

export function MessageBubble({ message, index, onApprovalDecided, onToggleThinking }: MessageBubbleProps) {
  const isUser = message.role === 'user';
  const isAssistant = message.role === 'assistant';
  const isThinking = isAssistant && message.isThinking;
  const hasAttachments = Boolean(message.attachments?.length);
  const imageAttachments = message.attachments?.filter(isImageAttachment) ?? [];
  const textAttachments = message.attachments?.filter(attachment => !isImageAttachment(attachment)) ?? [];
  const hasApproval = Boolean(message.approval);
  const approvalData = message.approval;
  const hasClarification = Boolean(message.clarification);
  const clarificationData = message.clarification;
  /** 追问终态（已回答或已取消均需展示 LLM 后续输出的气泡内容） */
  const clarificationSettled = hasClarification && (clarificationData?.status === 'answered' || clarificationData?.status === 'canceled');

  /**
   * 思考过程展示条件（§21.3）
   *
   * 关键：**不依赖 isThinking**。改造前 `isThinking` 只在「模型还没吐正文」时为真，
   * 一旦正文开始推送就被置 false，于是思考内容**从界面消失** —— 用户看不到
   * 「想完之后才给的答案」这个上下文。现在只要 thinkingContent 非空就常驻展示
   * （可折叠），isThinking 只决定标题是「深度思考中」还是「思考过程」。
   */
  const hasThinking = Boolean(message.thinkingContent?.trim());
  const thinkingActive = Boolean(message.isThinking);

  /** 工具调用进度（§21.2）：任务分支专用 */
  const hasToolProgress = Boolean(message.toolProgress?.length);

  const renderSegments = toRenderableSegments(message);
  const hasContent = renderSegments.length > 0;
  /** 多分支时才给段落加标题（单分支没必要） */
  const showBranchLabels = renderSegments.filter(segment => segment.content.trim()).length > 1;

  /**
   * 气泡内容是否展示（§20 F2.3 缺陷 2 修复）。
   *
   * 原逻辑：`{!hasApproval && (!hasClarification || clarificationSettled) && (...)}`
   *   —— 只要挂上审批/追问卡片，整段正文就不渲染，用户看到回答「突然消失」。
   *
   * 新逻辑：正文与卡片是**并列关系**，不是互斥关系：
   *   - 有内容 → 正常渲染（无论是否同时有卡片）
   *   - 无内容 → 仅在「无卡片且非思考中」的空白态下不渲染（避免渲染空壳气泡）
   * 追问未终结时保留旧语义（卡片为主，正文暂不出），因其交互会占满视觉焦点。
   *
   * §21.3 补充：思考过程与工具进度也算「有内容」—— 否则纯思考阶段（还没有正文）
   * 会渲染出一个空壳，用户看不到「正在思考」的反馈。
   */
  const hasRenderablePayload = hasContent || hasThinking || hasToolProgress || Boolean(message.statusText);
  // 限流提示单独成气泡：此时没有正文，不再渲染空气泡
  const shouldRenderBubble = message.rateLimit
    ? false
    : hasApproval
      ? hasRenderablePayload
      : hasClarification && !clarificationSettled
        ? false
        : true;

  return (
    <motion.div
      initial={{ opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.4, delay: index * 0.05, ease: [0.22, 1, 0.36, 1] }}
      className={`flex gap-3 ${isUser ? 'flex-row-reverse' : 'flex-row'} group`}
    >
      {/* Avatar */}
      <div className="flex-shrink-0">
        <motion.div
          whileHover={{ scale: 1.08 }}
          className={`w-9 h-9 rounded-xl flex items-center justify-center shadow-lg ${
            isUser
              ? 'bg-gradient-to-br from-primary-500 to-primary-700 shadow-primary-500/20'
              : isThinking
                ? 'bg-gradient-to-br from-amber-600/40 to-amber-800/30 border border-amber-500/30'
                : 'bg-gradient-to-br from-surface-700 to-surface-800 border border-surface-600/30'
          }`}
        >
          {isUser ? (
            <User size={16} className="text-white" />
          ) : isThinking ? (
            <motion.div
              animate={{ rotate: [0, 15, -15, 0] }}
              transition={{ duration: 2, repeat: Infinity }}
            >
              <Sparkles size={16} className="text-amber-300" />
            </motion.div>
          ) : (
            <Sparkles size={16} className="text-primary-300" />
          )}
        </motion.div>
      </div>

      {/* Content */}
      <div className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} max-w-[80%] lg:max-w-[70%]`}>
        {/* 审批卡片（与正文并列展示，§20 F2.3） */}
        {hasApproval && approvalData && (
          <ApprovalCard
            approval={approvalData}
            submitting={message.approvalPending}
            onDecided={(decision, result) =>
              onApprovalDecided?.(message.id, approvalData.id, decision, result)
            }
          />
        )}

        {/* 追问卡片（LLM 信息不足时向用户追问） */}
        {!hasApproval && hasClarification && clarificationData && (
          <ClarificationCard clarification={clarificationData} submitting={message.clarificationPending} />
        )}

        {/* 限流提示气泡：请求过于频繁、并发已满或当日额度用尽 */}
        {isAssistant && message.rateLimit && (
          <div className="flex items-start gap-2.5 px-4 py-3 rounded-2xl rounded-tl-sm max-w-full text-sm text-amber-200 bg-amber-500/10 border border-amber-500/25">
            <Clock size={16} className="flex-shrink-0 mt-0.5 text-amber-300" />
            <span>{rateLimitMessage(message.rateLimit)}</span>
          </div>
        )}

        {/* 普通气泡：有内容就渲染（与卡片并存），分段展示 */}
        {shouldRenderBubble && (
        <div
          className={`relative px-4 py-2.5 rounded-2xl ${
            isUser
              ? 'message-user rounded-tr-sm'
              : isThinking
                ? 'bg-gradient-to-br from-amber-500/5 to-surface-800/40 border border-amber-500/10 rounded-tl-sm'
                : 'message-assistant rounded-tl-sm'
          } ${hasApproval || (hasClarification && clarificationSettled) ? 'mt-2' : ''}`}
        >
          {/* 思考过程（§21.3）：可折叠面板，与正文并列常驻 */}
          {isAssistant && hasThinking && (
            <div className={hasContent || hasToolProgress ? 'mb-3' : ''}>
              <ThinkingIndicator
                thinkingContent={message.thinkingContent}
                active={thinkingActive}
                collapsed={message.thinkingCollapsed}
                onToggle={collapsed => onToggleThinking?.(message.id, collapsed)}
              />
            </div>
          )}

          {/* 工具调用进度（§21.2）：任务分支实时展示「正在查什么」 */}
          {isAssistant && hasToolProgress && (
            <div className={hasContent ? 'mb-3' : ''}>
              <ToolProgressList
                items={message.toolProgress!}
                active={Boolean(message.isStreaming)}
              />
            </div>
          )}

          {isAssistant && message.isStreaming && message.statusText && !hasContent && (
            <div className="flex items-center gap-2 py-1 text-sm text-surface-400">
              <Loader2 size={14} className="animate-spin text-primary-300" />
              {message.statusText}
            </div>
          )}

          {/* Answering phase：还没有任何内容可渲染时的等待动画 */}
          {isAssistant && message.isStreaming && !hasRenderablePayload && !hasAttachments && (
            <TypingIndicator />
          )}

          {imageAttachments.length > 0 && (
            <div className={`mb-2 grid gap-2 ${imageAttachments.length === 1 ? 'grid-cols-1' : 'grid-cols-2'}`}>
              {imageAttachments.map(attachment => (
                <a
                  key={attachment.id}
                  href={attachment.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`查看原图：${attachment.name}`}
                  className="block overflow-hidden rounded-xl border border-surface-700/40 bg-surface-900/50 transition-colors hover:border-primary-500/50"
                >
                  <img
                    src={attachment.thumbUrl || attachment.url}
                    alt={attachment.name}
                    width={attachment.width}
                    height={attachment.height}
                    loading="lazy"
                    className="max-h-72 h-auto w-full object-contain"
                  />
                </a>
              ))}
            </div>
          )}

          {textAttachments.length > 0 && (
            <div className="mb-2 space-y-1.5">
              {textAttachments.map((attachment) => (
                <a
                  key={attachment.id}
                  href={attachment.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-3 rounded-xl border border-surface-700/40 bg-surface-900/50 px-3 py-2 text-surface-200 transition-colors hover:border-primary-500/40 hover:bg-surface-800/70"
                >
                  <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary-500/10 text-primary-300">
                    <Paperclip size={14} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm text-surface-100">{attachment.name}</p>
                    <p className="text-xs text-surface-500">{attachment.mimeType || 'application/octet-stream'} · {formatFileSize(attachment.size)}</p>
                  </div>
                </a>
              ))}
            </div>
          )}

          {renderSegments.map((segment, segmentIndex) => (
            <div
              key={`${segment.branch || 'plain'}-${segmentIndex}`}
              className={segmentIndex > 0 ? 'mt-3 pt-3 border-t border-surface-700/25' : ''}
            >
              {/* 分支小标题：多分支并存时帮助用户区分「知识库结论 / 综合结论」（§20 F2.2） */}
              {showBranchLabels && segment.branch && segment.branch !== 'task' && (
                <p className="mb-1.5 text-[11px] font-medium tracking-wide text-primary-300/80">
                  {BRANCH_LABELS[segment.branch as Exclude<AnswerBranch, 'task'>] ?? ''}
                </p>
              )}
              <div className="prose prose-invert prose-sm max-w-none">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    code({ inline, className, children, ...props }: MarkdownCodeProps) {
                      const match = /language-(\w+)/.exec(className || '');
                      return !inline && match ? (
                        <CodeBlock language={match[1]} value={String(children).replace(/\n$/, '')} />
                      ) : (
                        <code className="px-1.5 py-0.5 rounded-md bg-surface-800 text-primary-300 font-mono text-xs" {...props}>
                          {children}
                        </code>
                      );
                    },
                    p({ children }) {
                      return <p className="text-surface-200 leading-relaxed mb-2 last:mb-0">{children}</p>;
                    },
                    h1({ children }) {
                      return <h1 className="text-base font-semibold text-surface-100 mt-4 mb-2 pb-1.5 border-b border-surface-700/30">{children}</h1>;
                    },
                    h2({ children }) {
                      return <h2 className="text-sm font-semibold text-surface-100 mt-3 mb-1.5">{children}</h2>;
                    },
                    h3({ children }) {
                      return <h3 className="text-sm font-semibold text-surface-100 mt-2.5 mb-1">{children}</h3>;
                    },
                    ul({ children }) {
                      return <ul className="list-disc list-inside space-y-0.5 text-surface-300 mb-2">{children}</ul>;
                    },
                    ol({ children }) {
                      return <ol className="list-decimal list-inside space-y-0.5 text-surface-300 mb-2">{children}</ol>;
                    },
                    li({ children }) {
                      return <li className="text-surface-300">{children}</li>;
                    },
                    blockquote({ children }) {
                      return (
                        <blockquote className="border-l-2 border-primary-500/50 pl-3 italic text-surface-400 my-2 bg-primary-500/5 py-1.5 pr-2 rounded-r-lg text-sm">
                          {children}
                        </blockquote>
                      );
                    },
                    a({ href, children }) {
                      return (
                        <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary-400 hover:text-primary-300 underline underline-offset-2 transition-colors">
                          {children}
                        </a>
                      );
                    },
                    img() {
                      return null;
                    },
                    hr() {
                      return <hr className="border-surface-700/30 my-3" />;
                    },
                    table({ children }) {
                      return (
                        <div className="overflow-x-auto my-3 rounded-lg border border-surface-700/30">
                          <table className="w-full text-sm text-surface-300">{children}</table>
                        </div>
                      );
                    },
                    th({ children }) {
                      return <th className="px-4 py-2.5 text-left text-xs font-semibold text-surface-200 bg-surface-800/50 border-b border-surface-700/30">{children}</th>;
                    },
                    td({ children }) {
                      return <td className="px-4 py-2.5 border-b border-surface-800/50">{children}</td>;
                    },
                  }}
                >
                  {segment.content}
                </ReactMarkdown>
              </div>
            </div>
          ))}

          {/* Streaming cursor */}
          {isAssistant && message.isStreaming && hasContent && (
            <motion.span
              className="inline-block w-2 h-4 ml-0.5 bg-primary-400 align-middle rounded-sm"
              animate={{ opacity: [1, 0] }}
              transition={{ duration: 0.6, repeat: Infinity, repeatType: 'reverse' }}
            />
          )}
        </div>
        )}

        {/* 引用来源（§34 P3）：放在气泡**外**，与思考面板/工具进度的层级保持一致 */}
        {isAssistant && Boolean(message.sources?.length) && (
          <SourceList sources={message.sources!} />
        )}

        {/*
          文件产物（§45）：同样放在气泡外。
          不传 conversationId —— 产物在服务端写入时即带 user_id，下载按 owner 校验；
          会话 ID 只是历史附件的兜底口径，这里用不上，没必要把 conversationId
          从 App 逐层透传到气泡（多三层 prop 换一个用不到的参数）。
        */}
        {isAssistant && Boolean(message.files?.length) && (
          <FileCardList artifacts={message.files!} />
        )}

        {/* 审批执行中提示（§20 F3.2）：决策已提交、后台恢复尚未回来 */}
        {hasApproval && message.approvalExecuting && (
          <div className="mt-2 flex items-center gap-2 text-xs text-surface-400">
            <motion.span
              className="inline-block h-1.5 w-1.5 rounded-full bg-primary-400"
              animate={{ opacity: [1, 0.3, 1] }}
              transition={{ duration: 1.2, repeat: Infinity }}
            />
            审批已受理，正在执行…
          </div>
        )}

        {/* 消息元信息：首字延迟常显（仅本轮回答有），时间戳悬停显示 */}
        <div className="flex items-center gap-2 mt-1.5 px-1">
          {isAssistant && message.ttftMs !== undefined && (
            <span className="text-[10px] text-surface-500">
              首字延迟 {formatFirstTokenDelay(message.ttftMs)}
            </span>
          )}
          <span className="text-[10px] text-surface-600 opacity-0 group-hover:opacity-100 transition-opacity duration-300">
            {message.timestamp.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
          </span>
        </div>
      </div>
    </motion.div>
  );
}

/** 首字延迟展示格式：不足 1 秒显示毫秒，满 1 秒显示两位小数的秒 */
function formatFirstTokenDelay(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}s`;
}

function isImageAttachment(attachment: Attachment): boolean {
  return attachment.kind === 'image' || attachment.mimeType.toLowerCase().startsWith('image/');
}

function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}
