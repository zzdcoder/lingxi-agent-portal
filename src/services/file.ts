/**
 * 文件上传服务
 * 调用后端 /api/attachments 接口上传文件到 COS
 */

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');

/** 上传文件响应数据结构 */
export interface UploadedFile {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  created_at: string;
}

/**
 * 获取认证请求头
 */
function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem('access_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * 上传文件到 COS
 * @param file 要上传的文件
 * @param conversationId 可选的关联对话 ID
 * @returns 上传后的文件信息
 */
export async function uploadFile(file: File, conversationId?: string): Promise<UploadedFile> {
  const formData = new FormData();
  formData.append('file', file);
  
  if (conversationId) {
    formData.append('conversation_id', conversationId);
  }

  const headers = getAuthHeaders();

  const res = await fetch(`${API_BASE_URL}/attachments/upload_attachment`, {
    method: 'POST',
    headers,
    body: formData,
  });

  if (!res.ok) {
    const data = await res.json().catch(() => ({ detail: '上传失败' }));
    throw new Error(data.detail || `上传失败（${res.status}）`);
  }

  return res.json();
}

/**
 * 批量上传文件
 * @param files 要上传的文件数组
 * @param conversationId 可选的关联对话 ID
 * @param onProgress 可选的进度回调
 * @returns 上传后的文件信息数组
 */
export async function uploadFiles(
  files: File[],
  conversationId?: string,
  onProgress?: (current: number, total: number) => void
): Promise<UploadedFile[]> {
  const results: UploadedFile[] = [];
  
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const uploaded = await uploadFile(file, conversationId);
    results.push(uploaded);
    onProgress?.(i + 1, files.length);
  }
  
  return results;
}