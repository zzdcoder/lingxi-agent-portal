import { useState, useCallback, useEffect, useRef } from 'react';
import type {
  AnswerBranch,
  ApprovalData,
  ApprovalDecision,
  ClarificationData,
  FileArtifact,
  KnowledgeSource,
  Message,
  Conversation,
} from '../types';
import type { ApprovalDecisionResult } from '../components/ApprovalCard';
import { generateId } from '../utils/id';
import { compressImage, isImageFile } from '../utils/image';
import { welcomeMessage } from '../utils/mockData';
import {
  createConversation as createBackendConversation,
  deleteConversation as deleteBackendConversation,
  getTaskStatus,
  listConversations,
  listMessages,
  listApprovals,
  listClarifies,
  mapBackendAttachment,
  streamChat,
  uploadAttachment,
  TASK_TERMINAL_STATUSES,
} from '../services/llm';
import type {
  BackendApproval,
  BackendClarification,
  BackendConversation,
  BackendMessage,
} from '../services/llm';
import { listConversationArtifacts } from '../services/documents';

const DEFAULT_MODEL = 'qwen-turbo';

/**
 * 审批决策后的轮询参数（§20 F3.2）
 *
 * 审批恢复是**后台任务**，结果经原 SSE 连接推送；若用户审批后离开了会话
 * （或 SSE 早已断连），推送无处可去，前端只能主动拉取任务记录。
 * 因此决策受理后启动轮询兜底，直到任务进入终态或达到上限。
 */
const TASK_POLL_INTERVAL_MS = 2000;
const TASK_POLL_MAX_ATTEMPTS = 90;   // 2s × 90 ≈ 3 分钟

interface RunningStream {
  abort: () => void;
  assistantId: string;
}

/** 一个回答分段的最小状态：按 branch 归并同一分支的多次推送 */
interface SegmentDraft {
  branch: AnswerBranch | '';
  content: string;
}

/**
 * 待轮询的任务（§20 F3.2）
 *
 * 审批决策受理后登记，后台定时拉取任务记录直到终态。
 * 用 ref 保存而非 state：轮询是副作用，不需要触发重渲染，
 * 且要能在组件卸载/切换会话时被清理。
 */
interface PendingTaskPoll {
  taskExecutionId: string;
  conversationId: string;
  /** 审批卡片所在的 assistant 消息 ID（结果回填到这条消息） */
  assistantId: string;
  approvalId: string;
  attempts: number;
  timer: ReturnType<typeof setTimeout> | null;
}

export function useChat(enabled: boolean = true) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string>('');
  // 正在生成回答的对话 ID 集合：生成中状态按对话记录，多个对话可以同时生成，互不锁输入框
  const [streamingIds, setStreamingIds] = useState<Set<string>>(() => new Set());
  const [activeModel, setActiveModel] = useState(DEFAULT_MODEL);
  // 进行中的流句柄，按对话 ID 存放（每个对话同一时间最多一路）
  const abortRef = useRef<Map<string, RunningStream>>(new Map());
  const hasLoadedRef = useRef(false);

  const loadConversationMessages = useCallback(async (conversationId: string) => {
    try {
      const [backendMessages, backendApprovals, backendClarifies, backendArtifacts] = await Promise.all([
        listMessages(conversationId),
        listApprovals(conversationId),
        listClarifies(conversationId),
        // §45：产物独立于消息表存储，需单独拉取后回挂到消息上
        listConversationArtifacts(conversationId),
      ]);
      const messages = attachArtifacts(
        withWelcomeMessage(
          reconcileClarificationMessages(
            reconcileApprovalMessages(backendMessages.map(mapBackendMessage), backendApprovals),
            backendClarifies,
          )
        ),
        backendArtifacts,
      );

      setConversations(prev =>
        prev.map(conversation =>
          conversation.id === conversationId && !conversation.messages.some(message => message.isStreaming)
            ? { ...conversation, messages }
            : conversation
        )
      );
    } catch (err) {
      setConversations(prev =>
        prev.map(conversation =>
          conversation.id === conversationId
            ? {
                ...conversation,
                messages: [
                  ...conversation.messages,
                  createErrorMessage(`加载消息失败：${getErrorMessage(err)}`),
                ],
              }
            : conversation
        )
      );
    }
  }, []);

  useEffect(() => {
    if (!enabled || hasLoadedRef.current) return;
    hasLoadedRef.current = true;

    let cancelled = false;

    async function loadInitialConversations() {
      try {
        const backendConversations = await listConversations();
        if (cancelled) return;

        const mapped = backendConversations.map(mapBackendConversation);
        setConversations(mapped);

        const firstConversation = mapped[0];
        if (firstConversation) {
          setActiveConversationId(firstConversation.id);
          setActiveModel(firstConversation.model || DEFAULT_MODEL);
          await loadConversationMessages(firstConversation.id);
        }
      } catch (err) {
        if (cancelled) return;

        const localId = generateId();
        setActiveConversationId(localId);
        setConversations([
          {
            id: localId,
            title: '后端连接失败',
            model: DEFAULT_MODEL,
            messages: [
              welcomeMessage,
              createErrorMessage(`无法连接后端：${getErrorMessage(err)}`),
            ],
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ]);
      }
    }

    void loadInitialConversations();

    return () => {
      cancelled = true;
    };
  }, [loadConversationMessages, enabled]);

  const activeConversation = conversations.find(c => c.id === activeConversationId) || {
    id: activeConversationId,
    title: '新对话',
    model: activeModel,
    messages: [welcomeMessage],
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  // ===========================================================================
  // 审批结果轮询兜底（§20 F3.2）
  // ===========================================================================
  //
  // 为什么必须有：审批恢复是**后台任务**，结果只能经原 SSE 连接推送。
  // 而用户答复里明确「审批等待期间允许用户离开会话」—— 一旦离开，SSE 就断了，
  // 后台执行完成后**无处可推**，用户回来看到的就是一个永远「已同意」的卡片，
  // 既不知道有没有删成功，也拿不到结果。这正是生产现象 3 的前端一侧。
  //
  // 因此决策受理后主动轮询任务记录（后端 GET /api/agent/tasks/{id}），
  // 直到进入终态；拿到 result/task_answer 就作为 task 分支内容回填到消息里。

  const pollsRef = useRef<Map<string, PendingTaskPoll>>(new Map());

  /** 清理某个审批单的轮询（结束时调用） */
  const clearPoll = useCallback((approvalId: string) => {
    const poll = pollsRef.current.get(approvalId);
    if (poll?.timer) clearTimeout(poll.timer);
    pollsRef.current.delete(approvalId);
  }, []);

  /** 清理全部轮询（重置/卸载时调用） */
  const clearAllPolls = useCallback(() => {
    pollsRef.current.forEach(poll => {
      if (poll.timer) clearTimeout(poll.timer);
    });
    pollsRef.current.clear();
  }, []);

  /**
   * 启动审批结果轮询。
   *
   * @param taskExecutionId 后端回传的任务执行记录 ID（缺失则不轮询）
   * @param conversationId 会话 ID
   * @param assistantId 结果回填目标消息 ID
   * @param approvalId 审批单 ID（作为轮询键，便于按审批单清理）
   */
  const startPollingTask = useCallback((
    taskExecutionId: string,
    conversationId: string,
    assistantId: string,
    approvalId: string,
  ) => {
    if (!taskExecutionId) return;
    clearPoll(approvalId);

    const poll: PendingTaskPoll = {
      taskExecutionId,
      conversationId,
      assistantId,
      approvalId,
      attempts: 0,
      timer: null,
    };
    pollsRef.current.set(approvalId, poll);

    /** 结果回填：把任务产出作为 task 分支续写到该消息 */
    const applyResult = (text: string) => {
      setConversations(prev =>
        prev.map(item =>
          item.id !== conversationId
            ? item
            : {
                ...item,
                messages: item.messages.map(message => {
                  if (message.id !== assistantId) return message;
                  // 已由 SSE 推送过同样内容 → 不重复追加（SSE 与轮询可能先后到达）
                  if (message.content.includes(text.trim())) return message;
                  const segments = appendSegment(message.segments, 'task', text);
                  return { ...message, segments, content: joinSegments(segments) };
                }),
              }
        )
      );
    };

    const tick = async () => {
      const current = pollsRef.current.get(approvalId);
      if (!current) return;   // 已被清理

      current.attempts += 1;

      try {
        const task = await getTaskStatus(current.taskExecutionId);
        const status = String(task.status ?? '');

        if (TASK_TERMINAL_STATUSES.includes(status as typeof TASK_TERMINAL_STATUSES[number])) {
          const text = (task.result || task.task_answer || '').trim();
          if (text) {
            applyResult(text);
          } else if (status === 'failed' && task.error) {
            applyResult(`任务执行失败：${task.error}`);
          }
          // 收尾：结束执行中态，释放轮询
          setConversations(prev =>
            prev.map(item =>
              item.id !== conversationId
                ? item
                : {
                    ...item,
                    messages: item.messages.map(message =>
                      message.id === assistantId
                        ? { ...message, approvalExecuting: false }
                        : message
                    ),
                  }
            )
          );
          clearPoll(approvalId);
          return;
        }
      } catch {
        // 轮询失败（网络抖动 / 后端重启）不终止：继续重试到上限。
        // 静默处理是刻意的 —— 用户不需要看到轮询重试的噪音。
      }

      if (current.attempts >= TASK_POLL_MAX_ATTEMPTS) {
        setConversations(prev =>
          prev.map(item =>
            item.id !== conversationId
              ? item
              : {
                  ...item,
                  messages: item.messages.map(message =>
                    message.id === assistantId
                      ? { ...message, approvalExecuting: false }
                      : message
                  ),
                }
          )
        );
        clearPoll(approvalId);
        return;
      }

      current.timer = setTimeout(() => { void tick(); }, TASK_POLL_INTERVAL_MS);
    };

    poll.timer = setTimeout(() => { void tick(); }, TASK_POLL_INTERVAL_MS);
  }, [clearPoll]);

  // 组件卸载 / 会话重置时清理所有轮询定时器，避免内存泄漏与卸载后 setState
  useEffect(() => clearAllPolls, [clearAllPolls]);

  /** 标记某对话进入「生成中」 */
  const markStreaming = useCallback((conversationId: string) => {
    setStreamingIds(prev => new Set(prev).add(conversationId));
  }, []);

  /** 结束某对话的「生成中」状态，并移除它的流句柄 */
  const unmarkStreaming = useCallback((conversationId: string) => {
    abortRef.current.delete(conversationId);
    setStreamingIds(prev => {
      if (!prev.has(conversationId)) return prev;
      const next = new Set(prev);
      next.delete(conversationId);
      return next;
    });
  }, []);

  const sendMessage = useCallback(async (content: string, files: File[] = []) => {
    const trimmedContent = content.trim();
    if ((!trimmedContent && files.length === 0) || streamingIds.has(activeConversationId)) return;
    const conversationTitle = buildTitle(
      trimmedContent || (files.length > 0 ? `文件：${files[0].name}` : '图片消息'),
    );

    let conversationId = activeConversationId;

    try {
      let conversation = conversations.find(item => item.id === conversationId);

      if (!conversation) {
        const backendConversation = await createBackendConversation(conversationTitle, activeModel);
        conversation = mapBackendConversation(backendConversation);
        conversationId = conversation.id;
        setActiveConversationId(conversationId);
        setConversations(prev => [conversation!, ...prev]);
      }

      markStreaming(conversationId);

      let historyMessages = conversation.messages;
      if (historyMessages.length <= 1) {
        try {
          const backendMessages = await listMessages(conversationId);
          historyMessages = withWelcomeMessage(backendMessages.map(mapBackendMessage));
          setConversations(prev =>
            prev.map(item =>
              item.id === conversationId && !item.messages.some(message => message.isStreaming)
                ? { ...item, messages: historyMessages }
                : item
            )
          );
        } catch {
          historyMessages = conversation.messages;
        }
      }

      const uploadedAttachments = await Promise.all(files.map(async file => {
        const fileToUpload = isImageFile(file) ? await compressImage(file) : file;
        return uploadAttachment(conversationId || undefined, fileToUpload);
      }));
      const userMessage: Message = {
        id: generateId(),
        role: 'user',
        content: trimmedContent,
        attachments: uploadedAttachments,
        timestamp: new Date(),
      };
      const assistantId = generateId();
      const assistantMessage: Message = {
        id: assistantId,
        role: 'assistant',
        content: '',
        timestamp: new Date(),
        isStreaming: true,
        isThinking: true,
        thinkingContent: '',
        // §21.2：工具进度列表，初始为空（仅任务分支会有内容）
        toolProgress: [],
        // §21.3：默认展开思考面板，用户可手动折叠（折叠态在 onToggleThinking 里持久化）
        thinkingCollapsed: false,
      };

      setConversations(prev =>
        prev.map(item =>
          item.id === conversationId
            ? {
                ...item,
                title: item.messages.length <= 1
                  ? conversationTitle
                  : item.title,
                messages: [...item.messages, userMessage, assistantMessage],
                updatedAt: new Date(),
              }
            : item
        )
      );

      // §45：图片与文档的 ID 一起上报，由**服务端**按 content_type 分流
      // （图片走 §42 多模态链路，文档走 DocIR 链路）。
      // 改造前这里只传图片 ID，导致 Word/Excel/PDF 附件「上传成功但模型看不见」——
      // 现在服务端已能分流，前端不再自行过滤，避免两处口径不一致。
      const attachmentIds = uploadedAttachments.map(attachment => attachment.id);

      const historyApiMessages = historyMessages
        .filter(isRealMessage)
        .map(message => ({
          role: message.role,
          content: message.content,
        }));

      const apiMessages = [
        ...historyApiMessages,
        {
          role: userMessage.role,
          content: userMessage.content,
          attachment_ids: attachmentIds,
        },
      ];

      // 首字延迟（前端实测）：从发起请求到第一帧正文到达的耗时，只在首帧记录一次
      const requestStartedAt = performance.now();
      let ttftMs: number | undefined;

      const stream = streamChat(apiMessages, activeModel, conversationId, {
        onThinking: (text) => {
          // §21.3：思考过程逐帧累积到 thinkingContent。
          // **不清空**（原实现有 `thinkingContent: undefined` 的写法，那会丢掉前文）；
          // `thinkingCollapsed` 保持用户当前选择 —— 用户手动折叠后不该被新帧顶开。
          setConversations(prev =>
            prev.map(item =>
              item.id === conversationId
                ? {
                    ...item,
                    messages: item.messages.map(message =>
                      message.id === assistantId
                        ? { ...message, thinkingContent: (message.thinkingContent || '') + text, isThinking: true }
                        : message
                    ),
                  }
                : item
            )
          );
        },
        onTool: (tool, status, extra) => {
          // §21.2：工具调用进度（任务分支专用）。
          // 按**列表追加**而非覆盖：同一工具被调用多次时用户需要看到「查了 3 次」，
          // 覆盖只剩最后一条，反而丢失进度信息。
          setConversations(prev =>
            prev.map(item =>
              item.id === conversationId
                ? {
                    ...item,
                    messages: item.messages.map(message =>
                      message.id === assistantId
                        ? {
                            ...message,
                            toolProgress: [
                              ...(message.toolProgress || []),
                              { tool, status, ok: extra.ok, timestamp: new Date() },
                            ],
                          }
                        : message
                    ),
                  }
                : item
            )
          );
        },
        onSources: (incoming) => {
          // §34 P3：引用来源挂在**同一条** assistant 消息上。
          // 后端在正文之前推一次整体列表，这里做并集去重而不是直接覆盖：
          // 多意图串行（§27）时知识分支可能被执行两次（重试 / finalize 补跑），
          // 覆盖会丢掉第一次已经展示出来的来源。
          setConversations(prev =>
            prev.map(item =>
              item.id === conversationId
                ? {
                    ...item,
                    messages: item.messages.map(message => {
                      if (message.id !== assistantId) return message;
                      const merged: KnowledgeSource[] = [...(message.sources || [])];
                      // 按**文档**去重（与后端 build_sources 口径一致）：
                      // 同一篇文档命中多段时只保留一条，否则引用列表会出现同名重复项。
                      const keyOf = (source: KnowledgeSource) =>
                        source.doc_id || source.file_id || source.name || String(source.index);
                      const seen = new Set(merged.map(keyOf));
                      for (const source of incoming) {
                        const key = keyOf(source);
                        if (seen.has(key)) continue;
                        seen.add(key);
                        merged.push({ ...source, index: merged.length + 1 });
                      }
                      return { ...message, sources: merged };
                    }),
                  }
                : item
            )
          );
        },
        onFile: (incoming) => {
          // §45：agent 生成的文件产物，挂在同一条 assistant 消息上。
          // 按 id 并集去重：一次任务里模型可能连续生成多个文件（先 docx 再 xlsx），
          // 也可能因重试重复推送同一文件，直接覆盖会丢掉前面的产物。
          setConversations(prev =>
            prev.map(item =>
              item.id === conversationId
                ? {
                    ...item,
                    messages: item.messages.map(message => {
                      if (message.id !== assistantId) return message;
                      const merged: FileArtifact[] = [...(message.files || [])];
                      const seen = new Set(merged.map(file => file.id));
                      for (const file of incoming) {
                        if (seen.has(file.id)) continue;
                        seen.add(file.id);
                        merged.push(file);
                      }
                      return { ...message, files: merged };
                    }),
                  }
                : item
            )
          );
        },
        onStatus: (status, payload) => {
          const statusMessage = typeof payload.message === 'string'
            ? payload.message
            : status.startsWith('正在') ? status : '';
          if (statusMessage) {
            setConversations(prev =>
              prev.map(item =>
                item.id === conversationId
                  ? {
                      ...item,
                      messages: item.messages.map(message =>
                        message.id === assistantId ? { ...message, statusText: statusMessage } : message
                      ),
                    }
                  : item
              )
            );
            return;
          }
          if (status === 'approval_required') {
            // 写操作进入人工审批：将审批卡片数据挂载到当前 assistant 消息
            const approvalId = String(payload.approval_id ?? '');
            const approvalPayload = (payload.approval ?? {}) as Record<string, unknown>;
            const card: ApprovalData = {
              id: approvalId,
              approval_type: String(approvalPayload.approval_type ?? 'update'),
              target_table: String(approvalPayload.target_table ?? ''),
              tool_params: (approvalPayload.tool_params ?? {}) as Record<string, unknown>,
              actions: (approvalPayload.actions as Array<Record<string, unknown>> | undefined)?.map(action => ({
                approval_type: String(action.approval_type ?? 'update'),
                target_table: String(action.target_table ?? ''),
                tool_params: (action.tool_params ?? {}) as Record<string, unknown>,
              })),
              requester_id: approvalPayload.requester_id as string | undefined,
              created_at: approvalPayload.created_at as string | undefined,
              status: (approvalPayload.status as ApprovalData['status']) ?? 'pending',
            };
            setConversations(prev =>
              prev.map(item =>
                item.id === conversationId
                  ? {
                      ...item,
                      messages: item.messages.map(message =>
                        message.id === assistantId
                          ? {
                              ...message,
                              approval: card,
                              // §20 F2.3（缺陷 2 修复）：**不要把内容清空**。
                              //
                              // 原实现写了 `thinkingContent: undefined`；更关键的是
                              // MessageBubble 里 `{!hasApproval && (...)}` 让整个气泡
                              // 在挂上审批卡片后**整段不渲染**。于是用户看到：
                              // 先有一条正常回答 → 审批卡片出现 → 回答突然消失。
                              // 刷新页面重新拉历史（卡片走 reconcile 独立消息）才恢复。
                              //
                              // 语义上「模型先给了回答」与「随后触发审批」是**两件独立的
                              // 事**，必须能同时展示。这里只标记「已进入审批等待」，
                              // 内容保留给 UI 分段渲染。
                              approvalPending: false,
                              approvalExecuting: false,
                              // 审批中断后本轮推送结束：不再显示流式光标与思考态
                              isThinking: false,
                              isStreaming: false,
                            }
                          : message
                      ),
                    }
                  : item
              )
            );
            return;
          }
          if (status === 'approval_decided') {
            // 审批决策回显：翻转卡片状态（含审批人），并标记「后台执行中」。
            // 执行结果可能走 SSE 推送，也可能需要轮询兜底（§20 F3.2）。
            // 注意：这里收到的是**本连接自己**提交的决策回显；若用户离开会话
            // 后由别处提交，则由 ApprovalCard 的 onDecided 路径启动轮询。
            const decision = payload.decision === 'approved' ? 'approved' : 'rejected';
            setConversations(prev =>
              prev.map(item =>
                item.id === conversationId
                  ? {
                      ...item,
                      messages: item.messages.map(message =>
                        message.id === assistantId
                          ? {
                              ...message,
                              approval: message.approval
                                ? { ...message.approval, status: decision, approved_by: payload.approved_by as string | undefined }
                                : message.approval,
                              approvalPending: false,
                              approvalExecuting: decision === 'approved',
                            }
                          : message
                      ),
                    }
                  : item
              )
            );
            return;
          }
          if (status === 'approval_completed') {
            // 审批执行结束（§20 F3.2）：结束「执行中」态。
            // 结论文案随后由 content 事件（branch=task）送达，这里不塞内容，
            // 避免与推送正文重复。
            const decision = payload.decision;
            setConversations(prev =>
              prev.map(item =>
                item.id === conversationId
                  ? {
                      ...item,
                      messages: item.messages.map(message =>
                        message.id === assistantId
                          ? {
                              ...message,
                              approvalExecuting: false,
                              approval: message.approval
                                ? {
                                    ...message.approval,
                                    status:
                                      decision === 'approved'
                                        ? 'approved'
                                        : decision === 'canceled'
                                          ? 'canceled'
                                          : 'rejected',
                                  }
                                : message.approval,
                            }
                          : message
                      ),
                    }
                  : item
              )
            );
            return;
          }
          if (status === 'clarification_required') {
            // LLM 信息不足追问：挂载追问卡片到当前 assistant 消息（支持多问题）
            const clarifyPayload = (payload.clarification ?? {}) as Record<string, unknown>;
            const rawQuestions = (clarifyPayload.questions as unknown[] | undefined)?.map(String);
            const questions =
              rawQuestions && rawQuestions.length
                ? rawQuestions
                : [String(clarifyPayload.question ?? payload.question ?? '')];
            const card: ClarificationData = {
              id: String(payload.clarify_id ?? clarifyPayload.id ?? ''),
              question: questions[0],
              questions,
              status: (clarifyPayload.status as ClarificationData['status']) ?? 'pending',
              requester_id: clarifyPayload.requester_id as string | undefined,
              created_at: clarifyPayload.created_at as string | undefined,
              answer: clarifyPayload.answer as string | null | undefined,
              answers: (clarifyPayload.answers as unknown[] | undefined)?.map(String) ?? null,
              canceled: Boolean(clarifyPayload.canceled),
              answered_by: clarifyPayload.answered_by as string | null | undefined,
              answered_at: clarifyPayload.answered_at as string | null | undefined,
            };
            setConversations(prev =>
              prev.map(item =>
                item.id === conversationId
                  ? {
                      ...item,
                      messages: item.messages.map(message =>
                        message.id === assistantId
                          ? {
                              ...message,
                              clarification: card,
                              // 同审批分支：保留已有内容，不要清空 thinkingContent。
                              // 追问卡与正文可以并存（模型可能先说明再追问）。
                              clarificationPending: false,
                              isThinking: false,
                              isStreaming: false,
                            }
                          : message
                      ),
                    }
                  : item
              )
            );
            return;
          }
          if (status === 'clarification_answered') {
              // 追问回答受理回显：翻转卡片为 answered（回填答案列表与回答人）
              const clarifyId = String(payload.clarify_id ?? '');
              const rawAnswers = (payload.answers as unknown[] | undefined)?.map(String);
              const answers =
                rawAnswers && rawAnswers.length
                  ? rawAnswers
                  : payload.answer
                    ? [String(payload.answer)]
                    : undefined;
              setConversations(prev =>
                prev.map(item =>
                  item.id === conversationId
                    ? {
                        ...item,
                        messages: item.messages.map(message =>
                          message.id === assistantId && message.clarification?.id === clarifyId
                            ? {
                                ...message,
                                clarification: {
                                  ...message.clarification,
                                  status: 'answered',
                                  answers: answers ?? message.clarification.answers,
                                  answer: payload.answer
                                    ? String(payload.answer)
                                    : message.clarification.answer,
                                  answered_by: payload.answered_by as string | undefined,
                                },
                                clarificationPending: false,
                              }
                            : message
                        ),
                      }
                    : item
                )
              );
              return;
            }
          if (status === 'clarification_canceled') {
            // 追问取消回显：翻转卡片为 canceled（任务随后终止，LLM 给出处理建议）
            const clarifyId = String(payload.clarify_id ?? '');
            setConversations(prev =>
              prev.map(item =>
                item.id === conversationId
                  ? {
                      ...item,
                      messages: item.messages.map(message =>
                        message.id === assistantId && message.clarification?.id === clarifyId
                          ? {
                              ...message,
                              clarification: {
                                ...message.clarification,
                                status: 'canceled',
                                canceled: true,
                                answered_by: payload.canceled_by as string | undefined,
                              },
                              clarificationPending: false,
                            }
                          : message
                      ),
                    }
                  : item
              )
            );
            return;
          }
        },
        onContent: (text, branch) => {
          // §20 F2.2：按 branch 分段累积。
          //
          // 双意图并行场景下后端会依次推 knowledge / task / final 三段内容。
          // 原实现把所有片段拼进同一个 content 字符串，两段文字粘连在一起，
          // 用户无法分辨哪句是知识库结论、哪句是任务结果。
          // 改为维护 segments 数组：同一 branch 的多次推送归并到同一段
          // （LLM 流式输出会多次 push 同一分支），不同 branch 各占一段。
          //
          // content 仍保持「全部分段按顺序拼接」—— 它是发送给后端的
          // 历史消息载体，必须和界面看到的文字一致，否则多轮对话会丢上下文。
          if (ttftMs === undefined) {
            ttftMs = Math.round(performance.now() - requestStartedAt);
          }
          setConversations(prev =>
            prev.map(item =>
              item.id === conversationId
                ? {
                    ...item,
                    messages: item.messages.map(message => {
                      if (message.id !== assistantId) return message;
                      const segments = appendSegment(message.segments, branch, text);
                      return {
                        ...message,
                        segments,
                        content: joinSegments(segments),
                        statusText: undefined,
                        isThinking: false,
                        isStreaming: true,
                        ttftMs,
                      };
                    }),
                  }
                : item
            )
          );
        },
        onDone: () => {
          setConversations(prev =>
            prev.map(item =>
              item.id === conversationId
                ? {
                    ...item,
                    messages: item.messages.map(message =>
                      message.id === assistantId
                        ? { ...message, isStreaming: false, isThinking: false }
                        : message
                    ),
                    updatedAt: new Date(),
                  }
                : item
            )
          );
          unmarkStreaming(conversationId);
        },
        onError: (err) => {
          setConversations(prev =>
            prev.map(item =>
              item.id === conversationId
                ? {
                    ...item,
                    messages: item.messages.map(message =>
                      message.id === assistantId
                        ? {
                            ...message,
                            content: `请求出错：${err.message}`,
                            isStreaming: false,
                            isThinking: false,
                          }
                        : message
                    ),
                  }
                : item
            )
          );
          unmarkStreaming(conversationId);
        },
        onRateLimited: (err) => {
          // 限流不是故障：把等待中的空回答换成一条提示气泡
          setConversations(prev =>
            prev.map(item =>
              item.id === conversationId
                ? {
                    ...item,
                    messages: item.messages.map(message =>
                      message.id === assistantId
                        ? {
                            ...message,
                            rateLimit: { code: err.code, retryAfter: err.retryAfter },
                            isStreaming: false,
                            isThinking: false,
                          }
                        : message
                    ),
                  }
                : item
            )
          );
          unmarkStreaming(conversationId);
        },
      });
      abortRef.current.set(conversationId, { ...stream, assistantId });
    } catch (err) {
      const errorMessage = createErrorMessage(`发送失败：${getErrorMessage(err)}`);
      setConversations(prev =>
        prev.map(item =>
          item.id === conversationId
            ? { ...item, messages: [...item.messages, errorMessage], updatedAt: new Date() }
            : item
        )
      );
      unmarkStreaming(conversationId);
      throw err;
    }
  }, [activeConversationId, activeModel, conversations, streamingIds, markStreaming, unmarkStreaming]);

  /** 停止当前对话正在生成的回答（只作用于当前打开的对话，不影响其他对话的流） */
  const stopGenerating = useCallback(() => {
    const runningStream = abortRef.current.get(activeConversationId);
    runningStream?.abort();
    unmarkStreaming(activeConversationId);

    const targetAssistantId = runningStream?.assistantId;

    setConversations(prev =>
      prev.map(conversation =>
        conversation.id === activeConversationId
          ? {
              ...conversation,
              messages: conversation.messages.map(message =>
                targetAssistantId && message.id !== targetAssistantId
                  ? message
                  : message.isStreaming
                    ? { ...message, isStreaming: false, isThinking: false }
                    : message
              ),
            }
          : conversation
      )
    );
  }, [activeConversationId, unmarkStreaming]);

  /**
   * 切换某条消息的思考面板折叠态（§21.3）
   *
   * 由 MessageBubble 透传给 ThinkingIndicator。折叠态存在消息对象上而不是
   * 组件内部 state，是为了让「用户翻看历史时折叠某条」在消息列表重渲染后
   * 依然保持（MessageBubble 是纯展示组件，内部 state 会随列表刷新丢失）。
   */
  const toggleThinking = useCallback((conversationId: string, messageId: string, collapsed: boolean) => {
    setConversations(prev =>
      prev.map(conversation =>
        conversation.id === conversationId
          ? {
              ...conversation,
              messages: conversation.messages.map(message =>
                message.id === messageId
                  ? { ...message, thinkingCollapsed: collapsed }
                  : message
              ),
            }
          : conversation
      )
    );
  }, []);

  const createNewChat = useCallback(async () => {
    try {
      const backendConversation = await createBackendConversation('新对话', activeModel);
      const conversation = mapBackendConversation(backendConversation);
      setActiveConversationId(conversation.id);
      setConversations(prev => [conversation, ...prev.filter(item => item.id !== conversation.id)]);
    } catch (err) {
      const errorMessage = createErrorMessage(`创建对话失败：${getErrorMessage(err)}`);
      setConversations(prev =>
        prev.map(conversation =>
          conversation.id === activeConversationId
            ? { ...conversation, messages: [...conversation.messages, errorMessage] }
            : conversation
        )
      );
    }
  }, [activeConversationId, activeModel]);

  const switchConversation = useCallback((id: string) => {
    const conversation = conversations.find(item => item.id === id);
    setActiveConversationId(id);
    if (conversation?.model) {
      setActiveModel(conversation.model);
    }
    void loadConversationMessages(id);
  }, [conversations, loadConversationMessages]);

  const deleteConversation = useCallback(async (id: string) => {
    try {
      await deleteBackendConversation(id);
      const remaining = conversations.filter(conversation => conversation.id !== id);
      setConversations(remaining);

      if (activeConversationId === id) {
        const nextConversation = remaining[0];
        setActiveConversationId(nextConversation?.id || '');
        if (nextConversation) {
          setActiveModel(nextConversation.model || DEFAULT_MODEL);
          void loadConversationMessages(nextConversation.id);
        }
      }
    } catch (err) {
      const errorMessage = createErrorMessage(`删除对话失败：${getErrorMessage(err)}`);
      setConversations(prev =>
        prev.map(conversation =>
          conversation.id === activeConversationId
            ? { ...conversation, messages: [...conversation.messages, errorMessage] }
            : conversation
        )
      );
    }
  }, [activeConversationId, conversations, loadConversationMessages]);

  const reset = useCallback(() => {
    clearAllPolls();
    setConversations([]);
    setActiveConversationId('');
    abortRef.current.forEach(stream => stream.abort());
    abortRef.current.clear();
    setStreamingIds(new Set());
    setActiveModel(DEFAULT_MODEL);
    hasLoadedRef.current = false;
  }, [clearAllPolls]);

  /**
   * 审批决策提交成功后的处理（§20 F3.2）
   *
   * 1. 立即把卡片翻到「执行中」，让用户有反馈（决策已受理）；
   * 2. 用后端回传的 task_execution_id 启动轮询 —— 无论 SSE 是否还活着，
   *    结果最终都会回到界面上。用户离开会话再回来也能拿到。
   *
   * 为什么不能只依赖 SSE：审批等待期允许用户离开会话，SSE 断开后后台
   * 执行完成无处可推。轮询是**唯一保证用户能看到结果**的通道。
   */
  const handleApprovalDecided = useCallback((
    messageId: string,
    approvalId: string,
    decision: ApprovalDecision,
    result?: ApprovalDecisionResult,
  ) => {
    const taskExecutionId = result?.task_execution_id ?? '';
    const targetConversationId = result?.conversation_id || activeConversationId;

    setConversations(prev =>
      prev.map(item =>
        item.id !== targetConversationId
          ? item
          : {
              ...item,
              messages: item.messages.map(message =>
                message.id !== messageId
                  ? message
                  : {
                      ...message,
                      approval: message.approval
                        ? { ...message.approval, status: decision }
                        : message.approval,
                      approvalPending: false,
                      approvalExecuting: decision === 'approved',
                    }
              ),
            }
      )
    );

    if (decision === 'approved' && taskExecutionId) {
      startPollingTask(taskExecutionId, targetConversationId, messageId, approvalId);
    }
  }, [activeConversationId, startPollingTask]);

  // 输入框只关心**当前打开的对话**是否在生成
  const isConversationStreaming = streamingIds.has(activeConversationId);

  return {
    conversations,
    activeConversation,
    activeConversationId,
    isConversationStreaming,
    streamingIds,
    activeModel,
    setActiveModel,
    sendMessage,
    stopGenerating,
    createNewChat,
    switchConversation,
    deleteConversation,
    reset,
    handleApprovalDecided,
    // §21.3：思考面板折叠态切换（MessageBubble → ThinkingIndicator）
    toggleThinking,
  };
}

// =============================================================================
// 回答分段工具（§20 F2.1 / F2.2）
// =============================================================================

/**
 * 向分段列表追加一段流式文本。
 *
 * 归并规则：
 * - 与**最后一段**同 branch → 追加到该段（LLM 流式输出同一分支会多次推送）
 * - 否则新起一段（换了分支，或首段）
 * - branch 为空串（老后端）时同样按「续最后一段」处理，退化为改动前行为
 *
 * 为什么只比较「最后一段」而不是查找全表：分支内容是一次性连续推送的
 * （节点跑完才推），不会出现 A → B → A 交错。
 *
 * @param segments 已有分段（可能为 undefined）
 * @param branch 本次推送的分支标记
 * @param text 本次推送的文本片段
 * @returns 新的分段数组（不修改入参）
 */
function appendSegment(
  segments: Message['segments'],
  branch: AnswerBranch | '',
  text: string,
): SegmentDraft[] {
  const next: SegmentDraft[] = [...(segments ?? [])];
  const last = next[next.length - 1];
  if (last && last.branch === branch) {
    next[next.length - 1] = { ...last, content: last.content + text };
  } else {
    next.push({ branch, content: text });
  }
  return next;
}

/**
 * 将分段拼接为完整文本（作为发送给后端的历史消息载体）。
 *
 * 只加一个空行分隔不同分段；同分支内的内容保持原样（那是模型自己排的版）。
 */
function joinSegments(
  segments: Message['segments'],
): string {
  if (!segments || segments.length === 0) return '';
  return segments
    .map(segment => segment.content)
    .filter(content => content.length > 0)
    .join('\n\n');
}

function mapBackendConversation(conversation: BackendConversation): Conversation {
  return {
    id: String(conversation.id),
    title: conversation.title,
    model: conversation.model,
    messages: [welcomeMessage],
    createdAt: parseBackendDate(conversation.created_at),
    updatedAt: parseBackendDate(conversation.updated_at),
  };
}

function mapBackendMessage(message: BackendMessage): Message {
  return {
    id: String(message.id),
    role: message.message_type === 'human' ? 'user' :
        message.message_type === 'ai' ? 'assistant' : 'system',
    content: message.content,
    attachments: message.additional_kwargs?.attachments?.map(mapBackendAttachment),
    thinkingContent: message.additional_kwargs?.thinking_content,
    // §34 P3：引用来自消息的 additional_kwargs（后端落库时写入），刷新后仍可还原
    sources: Array.isArray(message.additional_kwargs?.sources)
        ? (message.additional_kwargs.sources as KnowledgeSource[])
        : undefined,
    artifactIds: Array.isArray(message.additional_kwargs?.artifact_ids)
        ? (message.additional_kwargs.artifact_ids as unknown[]).map(String)
        : undefined,
    timestamp: parseBackendDate(message.created_at),
  };
}

/**
 * 将审批单映射为审批卡片消息（刷新/断线后重建可交互或只读卡片）
 */
function mapBackendApproval(approval: BackendApproval): ApprovalData {
  return {
    id: approval.id,
    approval_type: approval.approval_type || 'update',
    target_table: approval.target_table || '',
    tool_params: approval.tool_params || {},
    actions: approval.actions?.map(action => ({
      approval_type: action.approval_type || 'update',
      target_table: action.target_table || '',
      tool_params: action.tool_params || {},
    })),
    requester_id: approval.requester_id || undefined,
    created_at: approval.created_at || undefined,
    status: (approval.status as ApprovalData['status']) || 'pending',
    approved_by: approval.approved_by || undefined,
    decision_reason: approval.decision_reason || undefined,
    updated_at: approval.updated_at || undefined,
  };
}

/**
 * 将审批卡片合并进历史消息（按创建时间插入到对应位置，避免与 welcome 消息重复叠加）。
 * 后端消息与审批单是两个独立数据源：审批单在用户消息与 AI 回答之间触发，
 * 这里按 created_at 近似对齐插入到原消息流中（无明确锚点时追加到末尾）。
 */
function reconcileApprovalMessages(messages: Message[], approvals: BackendApproval[]): Message[] {
  if (approvals.length === 0) return messages;

  const realMessages = messages.filter(m => m.id !== welcomeMessage.id);

  const cardMessages: Message[] = approvals.map(approval => {
    const card = mapBackendApproval(approval);
    return {
      id: `${card.id}_approval`,
      role: 'assistant',
      content: '',
      approval: card,
      timestamp: parseBackendDate(card.created_at),
    };
  });

  // 与历史消息按时间排序合并（审批卡通常紧跟触发它的用户消息之后）
  const merged = [...realMessages, ...cardMessages].sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
  );
  return merged;
}

/**
 * 将追问单映射为追问卡片消息（刷新/断线后重建可交互或只读卡片）
 */
function mapBackendClarification(clarify: BackendClarification): ClarificationData {
  const questions = clarify.questions && clarify.questions.length
    ? clarify.questions.map(String)
    : clarify.question ? [clarify.question] : [];
  const answers = clarify.answers && clarify.answers.length
    ? clarify.answers.map(String)
    : clarify.answer ? [clarify.answer] : null;
  return {
    id: clarify.id,
    question: questions[0] || clarify.question || '',
    questions,
    status: (clarify.status as ClarificationData['status']) || 'pending',
    requester_id: clarify.requester_id || undefined,
    created_at: clarify.created_at || undefined,
    answer: answers?.[0] ?? clarify.answer,
    answers,
    canceled: Boolean(clarify.canceled),
    answered_by: clarify.answered_by,
    answered_at: clarify.answered_at,
  };
}

/**
 * 将追问卡片合并进历史消息（与审批卡片同理，按创建时间近似对齐插入原消息流）。
 */
function reconcileClarificationMessages(messages: Message[], clarifies: BackendClarification[]): Message[] {
  if (clarifies.length === 0) return messages;

  const realMessages = messages.filter(m => m.id !== welcomeMessage.id);

  const cardMessages: Message[] = clarifies.map(clarify => {
    const card = mapBackendClarification(clarify);
    return {
      id: `${card.id}_clarify`,
      role: 'assistant',
      content: '',
      clarification: card,
      timestamp: parseBackendDate(card.created_at),
    };
  });

  const merged = [...realMessages, ...cardMessages].sort(
    (a, b) => a.timestamp.getTime() - b.timestamp.getTime()
  );
  return merged;
}

function parseBackendDate(value: string | undefined): Date {
  if (!value) return new Date();
  const parsed = new Date(value.replace(' ', 'T'));
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function withWelcomeMessage(messages: Message[]): Message[] {
  return messages.length > 0 ? messages : [welcomeMessage];
}

/**
 * 把会话产物回挂到对应的 assistant 消息上（§45）
 *
 * 产物存在 `document_artifact` 表，与消息表是两套记录，刷新页面后需要
 * 重新关联。优先使用 AI 消息里落库的 `artifact_ids`（精确关联）；老数据
 * 没有该字段时，按产物创建时间与 assistant 消息时间就近匹配 —— 产物在
 * 任务执行中途生成、随后的 assistant 消息才是它的归属，不能把所有产物
 * 都挂到最后一条 assistant 消息上（否则历史里的下载卡片全挤在最新一条下面）。
 *
 * 一条 assistant 消息都没有时（例如产物由后台任务生成）不强行造消息，
 * 直接返回原列表 —— 宁可少显示，也不要出现「凭空多出一条空回答」。
 */
function attachArtifacts(messages: Message[], artifacts: FileArtifact[]): Message[] {
  if (artifacts.length === 0) return messages;
  const assistantIndexes: number[] = [];
  const byMessage = new Map<number, FileArtifact[]>();
  const idToIndex = new Map<string, number>();

  messages.forEach((message, index) => {
    if (message.role === 'assistant' && message.id !== welcomeMessage.id) {
      assistantIndexes.push(index);
      for (const id of message.artifactIds ?? []) {
        if (!idToIndex.has(id)) idToIndex.set(id, index);
      }
    }
  });
  if (assistantIndexes.length === 0) return messages;

  const add = (index: number, artifact: FileArtifact) => {
    const list = byMessage.get(index) ?? [];
    if (!list.some(file => file.id === artifact.id)) list.push(artifact);
    byMessage.set(index, list);
  };

  for (const artifact of artifacts) {
    const explicitIndex = idToIndex.get(artifact.id);
    if (explicitIndex !== undefined) {
      add(explicitIndex, artifact);
      continue;
    }
    // 老数据兼容：产物创建时间（后端为 naive UTC ISO，需要按 UTC 解析）
    const createdAt = parseArtifactTime(artifact.created_at);
    if (createdAt === null) {
      add(assistantIndexes[assistantIndexes.length - 1], artifact);
      continue;
    }
    let target = assistantIndexes[assistantIndexes.length - 1];
    let nearestDiff = Number.POSITIVE_INFINITY;
    let afterDiff = Number.POSITIVE_INFINITY;
    let afterTarget: number | null = null;
    for (const index of assistantIndexes) {
      const messageTime = messages[index].timestamp.getTime();
      const diff = Math.abs(messageTime - createdAt);
      if (diff < nearestDiff) {
        nearestDiff = diff;
        target = index;
      }
      // 产物在任务执行中生成，随后落库的 assistant 消息（时间 >= 产物时间）优先
      if (messageTime + 1000 >= createdAt && messageTime - createdAt < afterDiff) {
        afterDiff = messageTime - createdAt;
        afterTarget = index;
      }
    }
    add(afterTarget ?? target, artifact);
  }

  if (byMessage.size === 0) return messages;
  return messages.map((message, index) => {
    const incoming = byMessage.get(index);
    if (!incoming || incoming.length === 0) return message;
    const merged = [...(message.files ?? [])];
    for (const file of incoming) {
      if (!merged.some(existing => existing.id === file.id)) merged.push(file);
    }
    // 同一轮多个产物按创建时间升序展示
    merged.sort((a, b) => (parseArtifactTime(a.created_at) ?? 0) - (parseArtifactTime(b.created_at) ?? 0));
    return { ...message, files: merged };
  });
}

/**
 * 解析产物时间（后端 `document_artifact.created_at` 为 naive UTC ISO 字符串）。
 * 带时区后缀/Z 的按原值解析；不带时区的补 `Z`，避免被当成本地时间偏移 8 小时。
 */
function parseArtifactTime(value: string | null | undefined): number | null {
  if (!value) return null;
  let text = value.trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(text)) {
    text = text.replace(' ', 'T') + 'Z';
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?$/.test(text)) {
    text = text + 'Z';
  }
  const parsed = new Date(text).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

function isRealMessage(message: Message): boolean {
  return message.id !== welcomeMessage.id
    && (Boolean(message.content.trim()) || Boolean(message.attachments?.length))
    && !message.isStreaming;
}

function createErrorMessage(content: string): Message {
  return {
    id: generateId(),
    role: 'assistant',
    content,
    timestamp: new Date(),
  };
}

function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : '未知错误';
}

function buildTitle(content: string): string {
  return content.length > 20 ? `${content.slice(0, 20)}...` : content;
}
