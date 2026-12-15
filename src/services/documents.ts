/**
 * 文档产物服务（§45）
 *
 * 对接后端 `api/routes/documents.py`：
 * - `GET /api/documents/artifacts?conversation_id=` 列出会话产物
 * - `GET /api/documents/artifacts/{id}/download` 下载（需 Bearer 鉴权）
 *
 * ## 为什么下载不能直接用 `<a href>`
 *
 * 该接口用 `get_current_user`（OAuth2 Bearer）鉴权，普通链接跳转不会携带
 * `Authorization` 头，结果一定是 401。因此这里用 fetch 取 blob，再用
 * 临时对象 URL 触发浏览器保存 —— 这样既能带鉴权头，也能拿到后端
 * `Content-Disposition` 里给出的中文文件名。
 */

import type { FileArtifact } from '../types';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');

function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem('access_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** 列出某会话下 agent 生成的全部产物（最新在前） */
export async function listConversationArtifacts(conversationId: string): Promise<FileArtifact[]> {
  const res = await fetch(
    `${API_BASE_URL}/documents/artifacts?conversation_id=${encodeURIComponent(conversationId)}`,
    { headers: getAuthHeaders() }
  );
  if (!res.ok) {
    // 产物列表是增强信息：失败不打断会话加载，返回空数组由 UI 自然降级
    return [];
  }
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data?.artifacts) ? (data.artifacts as FileArtifact[]) : [];
}

/**
 * 下载产物。
 *
 * @param artifact 产物元信息
 * @param conversationId 会话 ID（后端用于历史数据归属兜底校验）
 * @throws Error 文件名取自响应头，失败时抛后端给出的中文原因
 */
export async function downloadArtifact(
  artifact: FileArtifact,
  conversationId?: string
): Promise<void> {
  const query = conversationId ? `?conversation_id=${encodeURIComponent(conversationId)}` : '';
  const res = await fetch(`${API_BASE_URL}/documents/artifacts/${artifact.id}/download${query}`, {
    headers: getAuthHeaders(),
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.detail || data.message || `下载失败（${res.status}）`);
  }

  // 文件名优先取 Content-Disposition 的 filename*（RFC 5987，支持中文）
  const filename = parseFilename(res.headers.get('Content-Disposition')) || artifact.name;
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = objectUrl;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
  } finally {
    // 必须显式释放：blob URL 不释放会一直占内存，大文件多次下载会明显堆积
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
}

function parseFilename(disposition: string | null): string | null {
  if (!disposition) return null;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
  if (utf8?.[1]) {
    try {
      return decodeURIComponent(utf8[1]);
    } catch {
      return utf8[1];
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(disposition);
  return plain?.[1] ?? null;
}

/** 人类可读的体积 */
export function formatFileSize(bytes: number): string {
  if (!bytes || bytes < 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  return `${index === 0 ? value : value.toFixed(1)} ${units[index]}`;
}

/** 产物格式 → 展示用标签与配色（保持与后端 ARTIFACT_TYPES 一致） */
export const ARTIFACT_META: Record<string, { label: string; tone: string }> = {
  md: { label: 'Markdown', tone: 'text-sky-600 bg-sky-50 border-sky-200' },
  txt: { label: '文本', tone: 'text-slate-600 bg-slate-50 border-slate-200' },
  csv: { label: 'CSV', tone: 'text-emerald-600 bg-emerald-50 border-emerald-200' },
  sql: { label: 'SQL', tone: 'text-indigo-600 bg-indigo-50 border-indigo-200' },
  json: { label: 'JSON', tone: 'text-amber-600 bg-amber-50 border-amber-200' },
  xlsx: { label: 'Excel', tone: 'text-green-700 bg-green-50 border-green-200' },
  docx: { label: 'Word', tone: 'text-blue-700 bg-blue-50 border-blue-200' },
  pdf: { label: 'PDF', tone: 'text-red-600 bg-red-50 border-red-200' },
};
