/**
 * LLM 对话 API 服务层
 *
 * 提供统一的对话管理接口，支持：
 * - 会话 CRUD 操作
 * - 消息历史查询
 * - SSE 流式响应
 * - 自动 JWT 认证
 *
 * @module services/llm
 */

import type {
  AnswerBranch,
  ApprovalDecision,
  Attachment,
  FileArtifact,
  KnowledgeSource,
  RateLimitCode,
  RateLimitNotice,
} from '../types';
import { RATE_LIMIT_CODES } from '../types';

// API 基础路径（从环境变量读取，默认 /api）
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');

// ==========================================
// 类型定义
// ==========================================

/** 后端会话模型 */
export interface BackendConversation {
  id: string;
  user_id?: string;
  title: string;
  model?: string;
  status: string;
  created_at: string;
  updated_at: string;
}

/** 后端消息模型 */
export interface BackendMessage {
  id: string;
  conversation_id: string;
  message_type: 'human' | 'ai' | 'system';
  content: string;
  additional_kwargs?: Record<string, any>;
  sequence_number: number;
  token_count?: number;
  created_at: string;
}

/** 聊天消息（发送给后端） */
export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** 仅末条用户消息携带；streamChat 会将其序列化为请求体顶层字段。 */
  attachment_ids?: string[];
}

/** 工具调用进度（§21.2 新增 tool 事件） */
export interface ToolProgressEvent {
  /** 工具名（如 query_data / delete_data） */
  tool: string;
  /** 进度状态：start（开始调用）/ end（执行完成） */
  status: 'start' | 'end';
  /** 执行是否成功（仅 end 事件可能携带） */
  ok?: boolean;
  /** 来源分支（task / knowledge / chat），缺省 task */
  branch?: AnswerBranch | '';
}

/** 流式回调接口 */
export interface StreamCallbacks {
  /**
   * 思考过程回调（§21.2）
   *
   * 后端把模型的推理过程（Qwen3/DeepSeek 的 `reasoning_content`）拆成独立事件推送，
   * 与正文（onContent）**分区域**渲染：思考过程进可折叠面板，正式回答进气泡。
   * 老后端不发该事件时此回调不会被触发。
   */
  onThinking?: (text: string) => void;
  /**
   * 内容片段回调（§20 F2.1）
   * @param text 片段文本
   * @param branch 来源分支：knowledge / chat / task / final；
   *               老后端不带该字段时为空字符串（调用方按默认段落处理）
   */
  onContent?: (text: string, branch: AnswerBranch | '') => void;
  /**
   * 工具调用进度回调（§21.2）
   *
   * 任务分支多轮工具调用耗时最长，后端在执行过程中推送 start/end 事件，
   * 前端据此展示「正在查询 → 执行完成」的实时进度，缓解长等待焦虑。
   */
  onTool?: (tool: string, status: 'start' | 'end', extra: ToolProgressEvent) => void;
  /**
   * 引用来源回调（§34 P3）
   *
   * 后端在检索完成、正文开始前推送一次（整体列表，不是增量），
   * 因此这里直接替换而不做拼接。空列表不会触发。
   */
  onSources?: (sources: KnowledgeSource[], branch: AnswerBranch | '') => void;
  /**
   * 文件产物回调（§45）
   *
   * 后端在 agent 生成文件成功后推送 `{"event":"file","files":[...]}`。
   * 帧里**只有 file_id 与元信息**，没有预签名 URL —— 下载地址在用户点击时
   * 再向后端换取，避免「链接过期后点开 404」。
   */
  onFile?: (files: FileArtifact[]) => void;
  onStatus?: (status: string, payload: Record<string, unknown>) => void;
  onDone?: () => void;
  onError?: (error: Error) => void;
  /**
   * 限流回调：后端在流开始前拒绝了本次请求（过于频繁 / 并发已满 / 当日额度用尽）
   *
   * 与 onError 分开，调用方据此展示「稍后重试」类提示，而不是「请求出错」。
   */
  onRateLimited?: (error: RateLimitError) => void;
}

/**
 * 限流错误
 *
 * 后端在流开始前返回 HTTP 429（或额度校验不可用的 503），
 * 响应体为 `{ "detail": { "code", "scope", "retry_after" } }`。
 */
export class RateLimitError extends Error {
  readonly code: RateLimitCode;
  readonly retryAfter: number;

  constructor(notice: RateLimitNotice) {
    super(rateLimitMessage(notice));
    this.name = 'RateLimitError';
    this.code = notice.code;
    this.retryAfter = notice.retryAfter;
  }
}

/** 把等待秒数转成适合阅读的时长 */
function formatWait(seconds: number): string {
  if (seconds >= 3600) return `约 ${Math.ceil(seconds / 3600)} 小时`;
  if (seconds >= 60) return `约 ${Math.ceil(seconds / 60)} 分钟`;
  return `${Math.max(seconds, 1)} 秒`;
}

/** 限流提示文案（气泡与登录页共用） */
export function rateLimitMessage(notice: RateLimitNotice): string {
  const wait = formatWait(notice.retryAfter);
  switch (notice.code) {
    case 'RATE_LIMITED':
      return `发送得太快了，${wait}后再试`;
    case 'CONCURRENCY_LIMITED':
      return '你还有正在处理的对话，请等它结束后再发送';
    case 'GLOBAL_CONCURRENCY_LIMITED':
      return `当前使用人数较多，${wait}后再试`;
    case 'BUDGET_EXCEEDED':
      return '今日的使用额度已用完，明天零点自动重置';
    case 'BUDGET_UNAVAILABLE':
      return `额度校验服务暂时不可用，${wait}后重试`;
  }
}

/** 从响应体 `detail` 中识别限流契约；不是限流响应时返回 null */
export function toRateLimitNotice(detail: unknown): RateLimitNotice | null {
  if (!detail || typeof detail !== 'object') return null;
  const { code, retry_after } = detail as Record<string, unknown>;
  if (typeof code !== 'string' || !(RATE_LIMIT_CODES as readonly string[]).includes(code)) return null;
  return { code: code as RateLimitCode, retryAfter: Number(retry_after) || 0 };
}

/** 非成功响应 → 限流错误；其他情况返回 null，由调用方按通用错误处理 */
async function toRateLimitError(res: Response): Promise<RateLimitError | null> {
  // 429 = 限流；503 = 额度校验依赖不可用。其余状态码不参与识别
  if (res.status !== 429 && res.status !== 503) return null;
  const notice = toRateLimitNotice((await res.json().catch(() => null))?.detail);
  return notice ? new RateLimitError(notice) : null;
}

// ==========================================
// 会话管理 API
// ==========================================

/**
 * 获取会话列表
 * @returns 会话列表（按更新时间倒序）
 */
export async function listConversations(): Promise<BackendConversation[]> {
  return requestJson<BackendConversation[]>('/conversations');
}

/**
 * 创建新会话
 * @param title 会话标题
 * @param model 使用的模型
 * @returns 创建的会话
 */
export async function createConversation(title: string, model: string): Promise<BackendConversation> {
  const params = new URLSearchParams({ title, model });
  return requestJson<BackendConversation>(`/conversations?${params.toString()}`, {
    method: 'POST',
  });
}

/**
 * 删除会话
 * @param id 会话ID
 */
export async function deleteConversation(id: string): Promise<void> {
  await requestJson<void>(`/conversations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// ==========================================
// 消息管理 API
// ==========================================

/**
 * 获取会话的消息历史
 * @param conversationId 会话ID
 * @returns 消息列表（按序号排序）
 */
export async function listMessages(conversationId: string): Promise<BackendMessage[]> {
  return requestJson<BackendMessage[]>(`/conversations/${encodeURIComponent(conversationId)}/messages`);
}

// ==========================================
// 对话 API（流式）
// ==========================================

/**
 * 发起流式对话（意图自动路由版）
 *
 * 对接后端 `POST /api/agent/chat`：
 * - 内部按意图自动路由（知识库 / 聊天 / 任务执行），无需手动开关；
 * - 写操作命中人工审批时，先收到 `status: approval_required`，审批等待期
 *   持续收到 `ping` 心跳保活，审批完成后后端继续推送最终结果；
 * - SSE 帧格式：`data: {"event": "content" | "status" | "ping" | "done", ...}`
 *
 * @param messages 消息列表（包含历史消息和当前消息）
 * @param model 使用的模型
 * @param conversationId 会话ID
 * @param callbacks 流式回调
 * @returns 包含 abort 方法的对象，用于中断请求
 */
export function streamChat(
    messages: ChatMessage[],
    model: string,
    conversationId: string,
    callbacks: StreamCallbacks
): { abort: () => void } {
  const controller = new AbortController();

  // 发起 POST 请求
  fetch(`${API_BASE_URL}/agent/chat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(),
    },
    body: JSON.stringify({
      // AgentChatRequest.messages 只传 LangChain 消息；图片 ID 按后端契约放在请求体顶层。
      messages: messages.map(({ role, content }) => ({ role, content })),
      model,
      conversation_id: conversationId,
      stream: true,
      attachment_ids: messages.at(-1)?.attachment_ids ?? [],
    }),
    signal: controller.signal,
  })
  .then(async (res) => {
    // 检查响应状态（限流在流开始前返回，单独识别以便前端展示重试提示）
    if (!res.ok || !res.body) {
      throw (await toRateLimitError(res)) ?? new Error(`请求失败，请稍后重试（${res.status}）`);
    }

    // 读取 SSE 流
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      // 解码数据块
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      // 处理每一行
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;

        const data = trimmed.slice(5).trim();
        try {
          const parsed = JSON.parse(data);
          switch (parsed.event) {
            case 'content':
              if (parsed.content) {
                // §20 F2.1：透传 branch（老后端无该字段 → 空串，走兼容路径）
                const branch = typeof parsed.branch === 'string' ? parsed.branch : '';
                callbacks.onContent?.(parsed.content, branch as AnswerBranch | '');
              }
              break;
            case 'thinking':
              // §21.2：思考过程，独立事件、独立渲染区域
              if (parsed.content) {
                callbacks.onThinking?.(parsed.content);
              }
              break;
            case 'tool': {
              // §21.2：工具调用进度
              const tool = typeof parsed.tool === 'string' ? parsed.tool : '';
              const status = parsed.status === 'end' ? 'end' : 'start';
              if (tool) {
                const branch = typeof parsed.branch === 'string' ? parsed.branch : '';
                callbacks.onTool?.(tool, status, {
                  tool,
                  status,
                  ok: typeof parsed.ok === 'boolean' ? parsed.ok : undefined,
                  branch: branch as AnswerBranch | '',
                });
              }
              break;
            }
            case 'file': {
              // §45：agent 生成的可下载产物（整体列表，每次生成推一次）。
              // 帧内没有下载 URL，只有 file_id —— 链接在点击时向后端换取。
              const rawFiles = Array.isArray(parsed.files) ? parsed.files : [];
              const files: FileArtifact[] = rawFiles
                .filter((item: unknown): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
                .filter((item: Record<string, unknown>) => typeof item.id === 'string' && item.id)
                .map((item: Record<string, unknown>) => ({
                  id: String(item.id),
                  kind: typeof item.kind === 'string' ? item.kind : 'file',
                  name: typeof item.name === 'string' ? item.name : '导出文件',
                  mime: typeof item.mime === 'string' ? item.mime : 'application/octet-stream',
                  size: Number(item.size) || 0,
                  title: typeof item.title === 'string' ? item.title : null,
                  created_at: typeof item.created_at === 'string' ? item.created_at : null,
                  expires_at: typeof item.expires_at === 'string' ? item.expires_at : null,
                  download_url:
                    typeof item.download_url === 'string'
                      ? item.download_url
                      : `/api/documents/artifacts/${String(item.id)}/download`,
                }));
              if (files.length > 0) {
                callbacks.onFile?.(files);
              }
              break;
            }
            case 'sources': {
              // §34 P3：引用来源（整体列表，检索完成后推送一次）
              const raw = Array.isArray(parsed.sources) ? parsed.sources : [];
              const sources: KnowledgeSource[] = raw
                .filter((item: unknown): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
                .map((item: Record<string, unknown>, idx: number) => ({
                  index: Number(item.index) || idx + 1,
                  doc_id: typeof item.doc_id === 'string' ? item.doc_id : undefined,
                  file_id: typeof item.file_id === 'string' ? item.file_id : undefined,
                  name: typeof item.name === 'string' ? item.name : undefined,
                  chunk_id: typeof item.chunk_id === 'string' ? item.chunk_id : undefined,
                  parent_id: typeof item.parent_id === 'string' ? item.parent_id : undefined,
                  snippet: typeof item.snippet === 'string' ? item.snippet : undefined,
                }));
              if (sources.length > 0) {
                const branch = typeof parsed.branch === 'string' ? parsed.branch : '';
                callbacks.onSources?.(sources, branch as AnswerBranch | '');
              }
              break;
            }
            case 'status':
              callbacks.onStatus?.(parsed.status, parsed);
              break;
            case 'done':
              callbacks.onDone?.();
              return;
            default:
              // ping 心跳与其他未知事件无需处理
              break;
          }
        } catch (error) {
          // 解析失败，直接作为内容输出
          console.warn('SSE 数据解析失败:', data, error);
          callbacks.onContent?.(data, '');
        }
      }
    }

    // 流结束
    callbacks.onDone?.();
  })
  .catch((err) => {
    // 忽略中止错误
    if (err.name !== 'AbortError') {
      if (err instanceof RateLimitError) {
        callbacks.onRateLimited?.(err);
      } else {
        callbacks.onError?.(err);
      }
    }
  });

  return { abort: () => controller.abort() };
}

// ==========================================
// 审批 API（前台审批卡片对接，设计文档 §7.3/§7.5）
// ==========================================

/** 后端审批单模型（对应 ApprovalOut） */
export interface BackendApproval {
  id: string;
  task_execution_id?: string | null;
  conversation_id?: string | null;
  requester_id?: string | null;
  approval_type?: string | null;
  target_table?: string | null;
  tool_params?: Record<string, unknown> | null;
  actions?: Array<{
    approval_type?: string | null;
    target_table?: string | null;
    tool_params?: Record<string, unknown> | null;
  }> | null;
  status: string;
  approved_by?: string | null;
  decision_reason?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

/**
 * 查询会话审批单列表（刷新页面/切换会话后重建审批卡片）
 * @param conversationId 会话ID
 * @returns 审批单列表（按创建时间倒序）
 */
export async function listApprovals(conversationId: string): Promise<BackendApproval[]> {
  const params = new URLSearchParams({ conversation_id: conversationId });
  return requestJson<BackendApproval[]>(`/approval?${params.toString()}`);
}

/**
 * 提交审批决策（POST /api/approval/{id}/decision）
 *
 * §20 F3.2：后端现在会回传 `task_execution_id` / `conversation_id`，
 * 前端凭 task_execution_id 轮询任务结果 —— 用户审批后离开会话再回来、
 * 或 SSE 已断连时，这是唯一能拿到执行结果的通道。
 *
 * @param approvalId 审批单ID
 * @param decision 审批决策
 * @param reason 审批意见（拒绝时可选填写）
 * @returns 受理结果（含轮询句柄）
 */
export async function submitApprovalDecision(
  approvalId: string,
  decision: ApprovalDecision,
  reason?: string,
): Promise<{
  code: number;
  approval_id: string;
  task_execution_id?: string | null;
  conversation_id?: string | null;
  status: string;
}> {
  return requestJson<{
    code: number;
    approval_id: string;
    task_execution_id?: string | null;
    conversation_id?: string | null;
    status: string;
  }>(
    `/approval/${encodeURIComponent(approvalId)}/decision`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, reason: reason || undefined }),
    },
  );
}

/** 后端任务执行记录模型（对应 TaskExecution，GET /api/agent/tasks/{id}） */
export interface BackendTask {
  id: string;
  conversation_id?: string | null;
  user_id?: string | null;
  intent?: string | null;
  /** running / completed / failed / rejected / canceled */
  status: string;
  task_answer?: string | null;
  /** finalize 节点回写的最终回答（含 merge 合并结果） */
  result?: string | null;
  rag_answer?: string | null;
  error?: string | null;
  tool_calls?: Array<Record<string, unknown>> | null;
  created_at?: string | null;
  updated_at?: string | null;
}

/** 任务终态集合（轮询据此停止） */
export const TASK_TERMINAL_STATUSES = ['completed', 'failed', 'rejected', 'canceled'] as const;

/**
 * 查询任务执行状态与结果（§20 F3.2 轮询兜底）
 *
 * 审批决策提交后，若 SSE 已断连（用户离开过会话），前端按固定间隔轮询本接口，
 * 直到 status 进入终态并从 `result` / `task_answer` 取回执行摘要展示。
 *
 * @param taskExecutionId 任务执行记录 ID
 * @returns 任务执行记录
 */
export async function getTaskStatus(taskExecutionId: string): Promise<BackendTask> {
  return requestJson<BackendTask>(`/agent/tasks/${encodeURIComponent(taskExecutionId)}`);
}

/**
 * 查询审批单状态（SSE 断连时轮询兜底）
 * @param approvalId 审批单ID
 * @returns 审批单信息
 */
export async function getApprovalStatus(approvalId: string): Promise<BackendApproval> {
  return requestJson<BackendApproval>(`/approval/${encodeURIComponent(approvalId)}`);
}

// ==========================================
// 追问 API（任务追问 HITL：提交答案 / 列表）
// ==========================================

/** 后端追问单模型（对应 GET /api/agent/clarify 返回项，build_card_payload 载荷） */
export interface BackendClarification {
  id: string;
  question: string;
  /** 批量问题列表（多问题追问；缺省时仅 question） */
  questions?: string[];
  count?: number;
  status: string;
  requester_id?: string | null;
  created_at?: string | null;
  answer?: string | null;
  /** 批量回答列表（与 questions 一一对应） */
  answers?: string[] | null;
  /** 是否已取消追问 */
  canceled?: boolean;
  answered_by?: string | null;
  answered_at?: string | null;
}

/**
 * 提交追问答案（POST /api/agent/clarify/{id}/answer）
 * 支持批量回答多问题（answers 与 questions 一一对应）。
 * 受理后后端后台恢复图执行，结果经原 SSE 连接推送（断连可轮询兜底）。
 * @param clarifyId 追问单ID
 * @param answers 用户批量回答（多问题）；单问题传单元素数组
 * @returns 受理结果
 */
export async function submitClarifyAnswer(
  clarifyId: string,
  answers: string[],
): Promise<{ code: number; clarify_id: string; status: string }> {
  return requestJson<{ code: number; clarify_id: string; status: string }>(
    `/agent/clarify/${encodeURIComponent(clarifyId)}/answer`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ answers }),
    },
  );
}

/**
 * 取消追问（POST /api/agent/clarify/{id}/cancel）
 * 受理后任务终止：LLM 会如实告知已取消提供相关信息并给出修复建议。
 * @param clarifyId 追问单ID
 * @returns 受理结果
 */
export async function cancelClarify(
  clarifyId: string,
): Promise<{ code: number; clarify_id: string; status: string }> {
  return requestJson<{ code: number; clarify_id: string; status: string }>(
    `/agent/clarify/${encodeURIComponent(clarifyId)}/cancel`,
    { method: 'POST' },
  );
}

/**
 * 查询会话追问单列表（刷新页面/切换会话后重建追问卡片）
 * @param conversationId 会话ID
 * @returns 追问单列表（按创建时间倒序）
 */
export async function listClarifies(conversationId: string): Promise<BackendClarification[]> {
  const params = new URLSearchParams({ conversation_id: conversationId });
  return requestJson<BackendClarification[]>(`/agent/clarify?${params.toString()}`);
}

// ==========================================
// 附件 API
// ==========================================

/**
 * 上传附件
 * @param conversationId 会话ID（可选）
 * @param file 文件对象
 * @returns 附件信息
 */
export async function uploadAttachment(conversationId: string | undefined, file: File): Promise<Attachment> {
  const formData = new FormData();
  formData.append('file', file);
  if (conversationId) {
    formData.append('conversation_id', conversationId);
  }

  const attachment = await requestJson<BackendAttachment>('/attachments/upload_attachment', {
    method: 'POST',
    body: formData,
  });

  return mapBackendAttachment(attachment);
}

// ==========================================
// 辅助函数
// ==========================================

/** 后端附件模型 */
interface BackendAttachment {
  id: string | number;
  name?: string;
  original_name?: string;
  mimeType?: string;
  content_type?: string;
  size: number;
  url: string;
  kind?: 'image' | 'file';
  width?: number;
  height?: number;
  thumb_url?: string;
}

/**
 * 映射后端附件模型到前端模型
 */
export function mapBackendAttachment(attachment: BackendAttachment): Attachment {
  const mimeType = attachment.mimeType || attachment.content_type || 'application/octet-stream';
  return {
    id: String(attachment.id),
    name: attachment.name || attachment.original_name || '未命名附件',
    mimeType,
    size: attachment.size,
    url: attachment.url,
    kind: attachment.kind || (mimeType.startsWith('image/') ? 'image' : 'file'),
    width: attachment.width,
    height: attachment.height,
    thumbUrl: attachment.thumb_url || attachment.url,
  };
}

/**
 * 从 localStorage 读取 JWT Token 并构建 Authorization 请求头
 * 所有受保护的 API 请求都会自动携带此头部
 */
function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem('access_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * 通用 JSON 请求函数
 *
 * @param path API 路径
 * @param options Fetch 选项
 * @returns 解析后的 JSON 数据
 */
async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  // 自动合并认证请求头
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> || {}),
    ...getAuthHeaders(),
  };

  const res = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });

  // 检查响应状态
  if (!res.ok) {
    throw (await toRateLimitError(res)) ?? new Error(`请求失败，请稍后重试（${res.status}）`);
  }

  // 解析 JSON
  const text = await res.text();
  return text ? (JSON.parse(text) as T) : (undefined as T);
}