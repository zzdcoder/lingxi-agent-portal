/**
 * 知识库文档 API Service Layer（§37）
 *
 * 对接后端 `/api/knowledge/documents`：
 * 列表（搜索 / 排序 / 状态筛选 / 分页）、详情（分块）、
 * 启用·禁用·归档、批量操作、下载、生成摘要、删除。
 *
 * 与 `metadata.ts` 的错误处理保持同一口径：非 2xx 时尽量把后端的 `detail`
 * 原文抛出去 —— 后端已经写了可读的失败原因（如「文档不存在或无权访问」），
 * 前端再包一层「请求失败」只会让用户拿不到信息。
 */

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');

/** 业务状态 */
export type DocumentStatus = 'active' | 'disabled' | 'archived';

/** 排序字段（与后端 sort_by 取值一致） */
export type DocumentSortField = 'upload_time' | 'name' | 'recall_count';

/** 排序方向 */
export type SortOrder = 'asc' | 'desc';

/** 文档列表项（与后端 DocumentOut 对齐） */
export interface KnowledgeDocument {
  id: string;
  doc_id: string;
  file_id: string | null;
  name: string;
  file_type: string | null;
  segment_mode: 'general' | 'parent_child' | string;
  char_count: number;
  chunk_count: number;
  parent_count: number;
  recall_count: number;
  status: DocumentStatus | string;
  vector_status: 'success' | 'failed' | 'pending' | string;
  vector_error: string | null;
  summary: string | null;
  auth_option: string;
  create_username: string | null;
  belong_domain: string[];
  metadata: Record<string, unknown>;
  size: number;
  vectorized_at: string | null;
  created_at: string;
  updated_at: string;
}

/** 分页列表响应 */
export interface DocumentListResponse {
  items: KnowledgeDocument[];
  total: number;
  page: number;
  page_size: number;
}

/** 各状态计数 */
export interface DocumentCounts {
  all: number;
  active: number;
  disabled: number;
  archived: number;
}

/** 分块 */
export interface DocumentChunk {
  id: string;
  chunk_id: string;
  is_parent: boolean;
  segment_index: number;
  content: string;
  char_count: number;
}

/** 文档详情 */
export interface DocumentDetail extends KnowledgeDocument {
  chunks: DocumentChunk[];
  chunk_total: number;
}

/** 批量操作结果 */
export interface BatchResult {
  succeeded: string[];
  failed: Array<{ doc_id: string; error: string }>;
}

/** 列表查询参数 */
export interface ListDocumentsParams {
  page?: number;
  pageSize?: number;
  keyword?: string;
  status?: DocumentStatus;
  sortBy?: DocumentSortField;
  order?: SortOrder;
}

function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem('access_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * 统一请求封装
 *
 * 注意 204：删除接口返回 No Content，`res.text()` 是空串，
 * 直接 `JSON.parse('')` 会抛错，所以空响应必须跳过解析。
 */
async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
    ...getAuthHeaders(),
  };

  const res = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });

  if (!res.ok) {
    const raw = await res.text().catch(() => '');
    let detail = raw;
    try {
      const parsed = JSON.parse(raw);
      detail = typeof parsed?.detail === 'string' ? parsed.detail : raw;
    } catch {
      // raw 不是 JSON，直接用原文
    }
    throw new Error(detail || `请求失败（${res.status}）`);
  }

  const text = await res.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

/** 列出文档（服务端分页 / 搜索 / 排序 / 状态筛选） */
export async function listDocuments(
  params: ListDocumentsParams = {}
): Promise<DocumentListResponse> {
  const query = new URLSearchParams();
  query.set('page', String(params.page ?? 1));
  query.set('page_size', String(params.pageSize ?? 10));
  if (params.keyword?.trim()) query.set('keyword', params.keyword.trim());
  if (params.status) query.set('status', params.status);
  if (params.sortBy) query.set('sort_by', params.sortBy);
  if (params.order) query.set('order', params.order);

  return requestJson<DocumentListResponse>(`/knowledge/documents?${query.toString()}`);
}

/** 各状态计数（筛选标签用） */
export async function getDocumentCounts(keyword?: string): Promise<DocumentCounts> {
  const query = new URLSearchParams();
  if (keyword?.trim()) query.set('keyword', keyword.trim());
  const suffix = query.toString() ? `?${query.toString()}` : '';
  return requestJson<DocumentCounts>(`/knowledge/documents/counts${suffix}`);
}

/** 文档详情（含分块） */
export async function getDocument(
  docId: string,
  chunkLimit = 500
): Promise<DocumentDetail> {
  return requestJson<DocumentDetail>(
    `/knowledge/documents/${encodeURIComponent(docId)}?chunk_limit=${chunkLimit}`
  );
}

/** 变更单个文档状态 */
export async function updateDocumentStatus(
  docId: string,
  status: DocumentStatus
): Promise<KnowledgeDocument> {
  return requestJson<KnowledgeDocument>(
    `/knowledge/documents/${encodeURIComponent(docId)}/status`,
    { method: 'PATCH', body: JSON.stringify({ status }) }
  );
}

/** 批量变更状态 */
export async function batchUpdateStatus(
  docIds: string[],
  status: DocumentStatus
): Promise<BatchResult> {
  return requestJson<BatchResult>('/knowledge/documents/batch/status', {
    method: 'POST',
    body: JSON.stringify({ doc_ids: docIds, status }),
  });
}

/** 批量删除 */
export async function batchDeleteDocuments(docIds: string[]): Promise<BatchResult> {
  return requestJson<BatchResult>('/knowledge/documents/batch/delete', {
    method: 'POST',
    body: JSON.stringify({ doc_ids: docIds }),
  });
}

/** 删除单个文档 */
export async function deleteDocument(docId: string): Promise<void> {
  await requestJson<void>(`/knowledge/documents/${encodeURIComponent(docId)}`, {
    method: 'DELETE',
  });
}

/** 获取下载链接 */
export async function getDownloadUrl(
  docId: string
): Promise<{ doc_id: string; name: string; url: string }> {
  return requestJson(`/knowledge/documents/${encodeURIComponent(docId)}/download`);
}

/** 生成摘要（LLM 调用，耗时数秒） */
export async function generateSummary(
  docId: string
): Promise<{ doc_id: string; summary: string }> {
  return requestJson(`/knowledge/documents/${encodeURIComponent(docId)}/summary`, {
    method: 'POST',
  });
}

// ======================================================================
// §38 分块管理
// ======================================================================

/** 分块项 */
export interface ChunkItem {
  id: string;
  chunk_id: string;
  doc_id: string;
  /** 父块行 UUID；父子模式下子块已挂在父块的 children 里，页面无需自己拼 */
  parent_id: string | null;
  is_parent: boolean;
  segment_index: number;
  content: string;
  char_count: number;
  enabled: boolean;
  is_gold: boolean;
  is_edited: boolean;
  recall_count: number;
  updated_at: string;
  /** 仅父子模式、仅父块条目有值 */
  children: ChunkItem[];
}

/** 分块分页列表
 *
 * ⚠️ 父子模式下 `total` 是**父块数**（分页单位是父块），
 * 页面上的「N 分段」应取 `ChunkStats.chunk_total`。
 */
export interface ChunkListResponse {
  items: ChunkItem[];
  total: number;
  page: number;
  page_size: number;
  segment_mode: 'general' | 'parent_child' | string;
}

/** 右栏技术参数 */
export interface ChunkStats {
  chunk_total: number;
  parent_count: number;
  child_count: number;
  segment_mode: string;
  char_total: number;
  max_chunk_chars: number;
  avg_chunk_chars: number;
  gold_count: number;
  disabled_count: number;
  chunk_recall_total: number;
  unit_count: number;
}

export type ChunkStatusFilter = 'all' | 'enabled' | 'disabled';

/** 分块列表查询参数 */
export interface ListChunksParams {
  page?: number;
  pageSize?: number;
  keyword?: string;
  status?: ChunkStatusFilter;
  goldOnly?: boolean;
}

/** 列出分块（父子模式按父块分页） */
export async function listChunks(
  docId: string,
  params: ListChunksParams = {}
): Promise<ChunkListResponse> {
  const query = new URLSearchParams();
  query.set('page', String(params.page ?? 1));
  query.set('page_size', String(params.pageSize ?? 10));
  if (params.keyword?.trim()) query.set('keyword', params.keyword.trim());
  if (params.status && params.status !== 'all') query.set('status', params.status);
  if (params.goldOnly) query.set('gold_only', 'true');

  return requestJson<ChunkListResponse>(
    `/knowledge/documents/${encodeURIComponent(docId)}/chunks?${query.toString()}`
  );
}

/** 分块技术参数 */
export async function getChunkStats(docId: string): Promise<ChunkStats> {
  return requestJson<ChunkStats>(
    `/knowledge/documents/${encodeURIComponent(docId)}/chunks/stats`
  );
}

/** 编辑分块正文（子块会重新向量化） */
export async function updateChunkContent(
  docId: string,
  chunkId: string,
  content: string
): Promise<ChunkItem> {
  return requestJson<ChunkItem>(
    `/knowledge/documents/${encodeURIComponent(docId)}/chunks/${encodeURIComponent(chunkId)}`,
    { method: 'PATCH', body: JSON.stringify({ content }) }
  );
}

/** 启用/禁用分块 */
export async function setChunkEnabled(
  docId: string,
  chunkId: string,
  enabled: boolean
): Promise<ChunkItem> {
  return requestJson<ChunkItem>(
    `/knowledge/documents/${encodeURIComponent(docId)}/chunks/${encodeURIComponent(chunkId)}/enabled`,
    { method: 'PATCH', body: JSON.stringify({ enabled }) }
  );
}

/** gold 标注 */
export async function setChunkGold(
  docId: string,
  chunkId: string,
  isGold: boolean
): Promise<ChunkItem> {
  return requestJson<ChunkItem>(
    `/knowledge/documents/${encodeURIComponent(docId)}/chunks/${encodeURIComponent(chunkId)}/gold`,
    { method: 'PATCH', body: JSON.stringify({ is_gold: isGold }) }
  );
}

/** 删除分块（父块会级联子块） */
export async function deleteChunk(docId: string, chunkId: string): Promise<void> {
  await requestJson<void>(
    `/knowledge/documents/${encodeURIComponent(docId)}/chunks/${encodeURIComponent(chunkId)}`,
    { method: 'DELETE' }
  );
}

/** 批量启用/禁用 */
export async function batchChunkEnabled(
  docId: string,
  chunkIds: string[],
  enabled: boolean
): Promise<BatchResult> {
  return requestJson<BatchResult>(
    `/knowledge/documents/${encodeURIComponent(docId)}/chunks/batch/enabled?enabled=${enabled}`,
    { method: 'POST', body: JSON.stringify({ chunk_ids: chunkIds }) }
  );
}

/** 批量 gold 标注 */
export async function batchChunkGold(
  docId: string,
  chunkIds: string[],
  isGold: boolean
): Promise<BatchResult> {
  return requestJson<BatchResult>(
    `/knowledge/documents/${encodeURIComponent(docId)}/chunks/batch/gold?is_gold=${isGold}`,
    { method: 'POST', body: JSON.stringify({ chunk_ids: chunkIds }) }
  );
}

/** 批量删除分块 */
export async function batchDeleteChunks(
  docId: string,
  chunkIds: string[]
): Promise<BatchResult> {
  return requestJson<BatchResult>(
    `/knowledge/documents/${encodeURIComponent(docId)}/chunks/batch/delete`,
    { method: 'POST', body: JSON.stringify({ chunk_ids: chunkIds }) }
  );
}
