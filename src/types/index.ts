export interface Attachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  kind?: 'image' | 'file';
  width?: number;
  height?: number;
  thumbUrl?: string;
}

/** 审批操作类型 */
export type ApprovalType = 'insert' | 'update' | 'delete';

/** 审批单状态 */
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'canceled';

/** 审批决策（前端提交） */
export type ApprovalDecision = 'approved' | 'rejected';

/** 追问单状态 */
export type ClarificationStatus = 'pending' | 'answered' | 'canceled';

/**
 * 追问卡片数据（对应后端 SSE clarification_required 载荷 / GET /api/agent/clarify 返回项）
 * - 后端复用审批单表（approval_request, biz_type=clarification），字段语义见 clarify_service.build_card_payload
 * - questions: 批量问题列表（多问题追问），question 为单问题兼容字段（= questions[0]）
 * - answers: 批量回答列表（与 questions 一一对应），answer 为单问题兼容字段
 */
export interface ClarificationData {
  id: string;
  /** LLM 向用户追问的问题（单问题兼容字段，= questions[0]） */
  question: string;
  /** 批量问题列表（多问题追问；缺省时回退 [question]） */
  questions?: string[];
  status: ClarificationStatus;
  requester_id?: string;
  created_at?: string;
  /** 用户回答（单问题兼容字段） */
  answer?: string | null;
  /** 批量回答列表（与 questions 一一对应） */
  answers?: string[] | null;
  /** 是否已取消追问（任务将终止） */
  canceled?: boolean;
  answered_by?: string | null;
  answered_at?: string | null;
}

/**
 * 回答分支标识（§20 F2.1/F2.2）
 *
 * 后端在多意图并行时会把不同分支的产出分别推送，各带一个 branch 标记：
 * - knowledge：知识库检索分支的答案
 * - chat：普通对话分支的答案
 * - task：任务执行分支的结果（含审批结论）
 * - final：merge 合并后的最终回答（finalize 节点补推）
 *
 * 前端据此**分段渲染**：双意图并行时「知识库结论」和「审批卡片/任务结果」
 * 各占一段，而不是把两段文字混进同一个气泡。
 */
export type AnswerBranch = 'knowledge' | 'chat' | 'task' | 'final';

/**
 * 回答分段（一个 assistant 消息按分支拆成多段顺序展示）
 * - branch 为空表示来源未知（老后端未推 branch 字段的兼容路径），按默认段落处理
 */
export interface AnswerSegment {
  branch: AnswerBranch | '';
  content: string;
}

/**
 * 知识库引用来源（§34 P3，对应 SSE `sources` 事件 / 历史消息 additional_kwargs.sources）
 *
 * 父子检索模式下 `parent_id` 是回填后的父块标识，`chunk_id` 是真正命中的子块：
 * - 同一条来源在渲染时只出现一次（后端已按 parent_id 去重）
 * - 没有可点击的原文链接（文件在 COS，前端暂无预览路由），因此只展示摘要
 */
export interface KnowledgeSource {
  /** 展示序号（1 开始，按检索相关性排序） */
  index: number;
  doc_id?: string;
  file_id?: string;
  /** 原始文件名 */
  name?: string;
  /** 命中的子块 ID */
  chunk_id?: string;
  /** 所属父块 ID（单层切分时为空） */
  parent_id?: string;
  /** 内容摘要（后端已截断） */
  snippet?: string;
}

/** 单个待审批操作（一次中断可含多个写操作，批次级决策） */export interface ApprovalAction {
  approval_type: ApprovalType | string;
  target_table: string;
  /** 待执行工具参数（values: 修改/插入内容；filters: 影响范围条件） */
  tool_params: Record<string, unknown>;
}

/**
 * 审批卡片数据（对应后端 SSE approval_required 载荷 / ApprovalOut）
 * - value 来自 approval_required 事件: approval 字段 + 顶层 approval_id
 * - 来自会话审批列表接口: ApprovalOut 映射
 * - actions: 全部待审批操作（多 action 时渲染操作列表；缺省则回退用头部字段）
 */
export interface ApprovalData {
  id: string;
  approval_type: ApprovalType | string;
  target_table: string;
  /** 待执行工具参数（values: 修改/插入内容；filters: 影响范围条件） */
  tool_params: Record<string, unknown>;
  actions?: ApprovalAction[];
  requester_id?: string;
  created_at?: string;
  status: ApprovalStatus;
  approved_by?: string;
  decision_reason?: string;
  updated_at?: string;
}

/**
 * 工具调用进度条目（§21.2）
 *
 * 任务分支执行多轮工具调用时后端会推送 `tool` 事件（start / end），
 * 前端按工具名累积成列表实时展示，缓解长时间「界面不动」的等待焦虑。
 * 同一工具名重复调用时按**列表追加**（不是覆盖）—— 用户能看出「查了 3 次」。
 */
export interface ToolProgress {
  /** 工具名（如 query_data / delete_data） */
  tool: string;
  /** 进度状态：start（开始调用）/ end（执行完成） */
  status: 'start' | 'end';
  /** 执行是否成功（仅 end 事件可能携带，缺省视为未知） */
  ok?: boolean;
  /** 事件到达时间（用于展示耗时/排序） */
  timestamp: Date;
}

/** 限流原因码（后端限流响应体 `detail.code`） */
export const RATE_LIMIT_CODES = [
  /** 发送过于频繁 */
  'RATE_LIMITED',
  /** 同一用户同时进行的对话过多 */
  'CONCURRENCY_LIMITED',
  /** 全站并发已满 */
  'GLOBAL_CONCURRENCY_LIMITED',
  /** 当日 token 额度已用完 */
  'BUDGET_EXCEEDED',
  /** 额度校验服务暂时不可用 */
  'BUDGET_UNAVAILABLE',
] as const;

export type RateLimitCode = (typeof RATE_LIMIT_CODES)[number];

/** 限流提示信息 */
export interface RateLimitNotice {
  code: RateLimitCode;
  /** 建议等待秒数（0 表示后端未给出） */
  retryAfter: number;
}

/** Agent 生成的可下载产物（§45） */
export interface FileArtifact {
  id: string;
  /** 产物格式：md / txt / csv / sql / json / xlsx / docx / pdf */
  kind: string;
  /** 文件名（含扩展名，后端已做安全过滤） */
  name: string;
  mime: string;
  /** 字节数 */
  size: number;
  title?: string | null;
  created_at?: string | null;
  /** 过期时间；为空表示不自动清理 */
  expires_at?: string | null;
  /**
   * 下载路径（后端相对地址，如 /api/documents/artifacts/xxx/download）
   *
   * 注意：**不能直接当 `<a href>` 用** —— 该接口要求 Bearer 鉴权，
   * 直接跳转不会带请求头，必然 401。必须走 `downloadArtifact()` 拉 blob。
   */
  download_url: string;
}

export interface Message {
  id: string;
  role: 'user' | 'assistant' | 'system';
  /** 完整回答文本（各分段按顺序拼接，用于落库/复制/追问历史时保持一致） */
  content: string;
  /**
   * 回答分段（§20 F2.1/F2.2）：按 branch 拆分，供 UI 分栏渲染。
   * 缺省时（老消息 / 单分支）UI 退化为整体渲染 content。
   */
  segments?: AnswerSegment[];
  attachments?: Attachment[];
  timestamp: Date;
  isStreaming?: boolean;
  /** 图片理解等长耗时阶段的状态提示 */
  statusText?: string;
  /** 是否处于思考阶段（如 DeepSeek-R1 的 reasoning_content） */
  isThinking?: boolean;
  /** 思考过程的文本内容 */
  thinkingContent?: string;
  /**
   * 思考过程是否已折叠（§21.3）
   *
   * 用户手动折叠后保持折叠（不因后续 onThinking 帧自动展开），
   * 避免「正在读推理过程时被新内容顶开」。缺省 = 展开。
   */
  thinkingCollapsed?: boolean;
  /**
   * 限流提示（后端在流开始前返回 429 / 503）
   *
   * 请求被限流或当日额度用尽时，这条 assistant 消息不渲染正文，
   * 改为展示一条提示气泡；文案由 rateLimitMessage 根据 code 生成。
   */
  rateLimit?: RateLimitNotice;
  /** 工具调用进度列表（§21.2，任务分支实时展示） */
  toolProgress?: ToolProgress[];
  /**
   * 知识库引用来源（§34 P3）
   *
   * 实时路径由 SSE `sources` 事件在**正文之前**推送；
   * 刷新页面后从历史消息的 `additional_kwargs.sources` 重建。
   * 两条路径都必须挂同一条 assistant 消息，否则会出现「一半有引用一半没有」。
   */
  sources?: KnowledgeSource[];
  /**
   * Agent 生成的文件产物（§45）
   *
   * 实时路径由 SSE `file` 事件推送；刷新页面后由
   * `GET /api/documents/artifacts?conversation_id=` 重建，挂在本会话最后一条
   * assistant 消息上（否则用户翻历史时找不到下载入口）。
   */
  files?: FileArtifact[];
  /**
   * 本条消息对应生成的文件产物 ID（后端落库在 AIMessage.additional_kwargs）。
   * 历史回放时按此把产物精确回挂到对应 assistant 消息；老数据没有该字段时
   * 由 attachArtifacts 按产物创建时间与消息时间就近匹配。
   */
  artifactIds?: string[];
  /** 审批卡片数据（存在时渲染为审批卡片） */
  approval?: ApprovalData;
  /** 是否已提交审批决策（等待后端确认，按钮禁用） */
  approvalPending?: boolean;
  /**
   * 审批是否正在后台执行（§20 F3.2）：
   * 决策已提交、等待后端恢复完成期间为 true，UI 展示「执行中」并启用轮询兜底。
   */
  approvalExecuting?: boolean;
  /**
   * 首字延迟（毫秒，前端实测）
   *
   * 从发起对话请求到收到**第一帧正文**（SSE `content` 事件）的耗时，
   * 思考过程、工具进度、状态事件均不计入首字。
   * 仅本轮回答实时可得，刷新页面后从历史消息重建时没有该字段。
   */
  ttftMs?: number;
  /** 追问卡片数据（LLM 信息不足向用户追问，存在时渲染为追问卡片） */
  clarification?: ClarificationData;
  /** 是否已提交追问答案（等待后端恢复执行，按钮禁用） */
  clarificationPending?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  model?: string;
  messages: Message[];
  createdAt: Date;
  updatedAt: Date;
}

export interface ModelInfo {
  id: string;
  name: string;
  description: string;
  icon: string;
}
