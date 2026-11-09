/**
 * Metadata API Service Layer
 *
 * 提供元数据字段定义的增删改查接口
 */

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');

export interface MetadataDefinition {
  id: string;
  name: string;
  display_name: string;
  field_type: 'string' | 'number' | 'time';
  is_builtin: boolean;
  is_enabled: boolean;
  created_at: string;
  updated_at: string;
}

export interface MetadataCreateRequest {
  name: string;
  display_name: string;
  field_type: string;
}

function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem('access_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function requestJson<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(options.headers as Record<string, string> || {}),
    ...getAuthHeaders(),
  };

  const res = await fetch(`${API_BASE_URL}${path}`, { ...options, headers });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `请求失败（${res.status}）`);
  }

  const text = await res.text();
  return text ? JSON.parse(text) as T : undefined as T;
}

export async function listMetadata(): Promise<MetadataDefinition[]> {
  return requestJson<MetadataDefinition[]>('/metadata');
}

export async function createMetadata(data: MetadataCreateRequest): Promise<MetadataDefinition> {
  return requestJson<MetadataDefinition>('/metadata', {
    method: 'POST',
    body: JSON.stringify(data),
  });
}

export async function deleteMetadata(id: string): Promise<void> {
  await requestJson<void>(`/metadata/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
