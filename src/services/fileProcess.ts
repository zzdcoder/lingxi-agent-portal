/**
 * 文件清洗处理服务
 * 调用后端 /api/file/process 接口进行文件清洗和分块预览
 */

import type { UploadedFile } from './file';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '/api').replace(/\/$/, '');

/** 分块预览结果 */
export interface ChunkPreview {
  id: number;
  length: number;
  content: string;
  metadata?: Record<string, unknown>;
}

/** 父子分段预览结果 */
export interface ParentChildChunk {
  /** 父块ID（来自后端 metadata.parent_id，形如 `<doc>::p3`） */
  parentId: string;
  /** 父块内容 */
  parentContent: string;
  /** 父块长度 */
  parentLength: number;
  /** 属于该父块的子块列表 */
  children: ChunkPreview[];
}

/** 通用分段参数 */
export interface GeneralSplitConfig {
  separators: string;
  chunk_size: number;
  chunk_overlap: number;
}

/** 父子分段参数（与后端 ParentChunkConfig / ChildChunkConfig 对齐） */
export interface ParentChildSplitConfig {
  parent_config: {
    mode: 'paragraph' | 'full';
    delimiter?: string;
    max_length?: number;
  };
  child_config: {
    delimiter: string;
    max_length: number;
    /** 子块重叠；缺省沿用通用分段的 overlap */
    overlap?: number;
  };
}

/** 文件清洗请求参数 */
export interface FileProcessInput {
  /** 文件的COS ID */
  file_id: string;
  /** 文件类型 */
  file_type: string;
  /**
   * 分段模式（§34）
   * - general：单层定长切分（默认，行为与历史一致）
   * - parent_child：父子两层切分，子块检索 / 父块生成
   *
   * ⚠️ 必须显式传：后端 `FileDDLAndSplitInput.segment_mode` 默认 general，
   * 早期版本缺少该字段被 Pydantic 静默丢弃，导致父子分段"看起来做了、其实没生效"。
   */
  segment_mode?: 'general' | 'parent_child';
  /** 父块配置（仅 parent_child 生效） */
  parent_config?: ParentChildSplitConfig['parent_config'];
  /** 子块配置（仅 parent_child 生效） */
  child_config?: ParentChildSplitConfig['child_config'];
  /** 分段标识符 */
  separators: string;
  /** 分块大小 */
  chunk_size: number;
  /** 分块重叠大小 */
  chunk_overlap: number;
  /** 替换掉连续的空格、换行符和制表符 */
  ddl_option1: boolean;
  /** 删除所有 URL 和电子邮件地址 */
  ddl_option2: boolean;
  /** 元数据列表 */
  metadata_list: Array<Record<string, string>>;
  /** 权限设置 */
  auth_option: string;
  /** 所属领域 */
  belong_demain: string[];
}

/** 文件清洗响应结果 */
export interface FileProcessOutput {
  /** 切片结果 */
  deal_result: Array<{
    page_content: string;
    metadata: Record<string, unknown>;
  }>;
}

/**
 * 获取认证请求头
 */
function getAuthHeaders(): Record<string, string> {
  const token = localStorage.getItem('access_token');
  return token ? { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' } : { 'Content-Type': 'application/json' };
}

/**
 * 预览文件分块
 * @param input 文件处理参数
 * @returns 分块预览结果
 */
export async function previewChunks(input: FileProcessInput): Promise<ChunkPreview[]> {
  const url = `${API_BASE_URL}/file/process`;
  console.log('[PreviewChunks] Request URL:', url);
  console.log('[PreviewChunks] Request body:', input);

  const res = await fetch(url, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(input),
  });

  console.log('[PreviewChunks] Response status:', res.status);

  if (!res.ok) {
    const text = await res.text();
    console.error('[PreviewChunks] Error response:', text);
    let data;
    try { data = JSON.parse(text); } catch { data = { detail: text || '预览分块失败' }; }
    throw new Error(data.detail || `预览分块失败（${res.status}）`);
  }

  const result: FileProcessOutput = await res.json();

  // 转换为 ChunkPreview 格式
  return result.deal_result.map((doc, index) => ({
    id: index + 1,
    length: doc.page_content.length,
    content: doc.page_content,
    metadata: doc.metadata,
  }));
}

/**
 * 保存文件处理结果并生成嵌入向量
 * @param input 文件处理参数
 * @returns 处理结果
 */
export async function saveProcess(input: FileProcessInput): Promise<FileProcessOutput> {
  const url = `${API_BASE_URL}/file/process`;
  const body = { ...input, save_embedding: true };

  const res = await fetch(url, {
    method: 'POST',
    headers: getAuthHeaders(),
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = { detail: text || '保存处理失败' }; }
    throw new Error(data.detail || `保存处理失败（${res.status}）`);
  }

  return res.json();
}

/**
 * 预览父子分段结果
 *
 * §34 改造：**一次请求**拿到父块 + 子块，层级关系由后端写在 metadata 里
 * （父块 `is_parent=true` + `parent_id`，子块 `is_parent=false` + `parent_id`），
 * 前端只做一次 group。
 *
 * 旧实现（已废弃）：打两次 `/file/process`（父参一次、子参一次），再用
 * `parentContent.includes(child.content.trim())` 做归属，匹配失败就按
 * `(child.id - 1) % parents.length` 取模硬分配 —— 预览里的父子关系与真实
 * 切分完全无关，且两次调用等于重复下载 + 重复解析同一份文件。
 */
export async function previewParentChildChunks(
  input: FileProcessInput,
  parentConfig: ParentChildSplitConfig['parent_config'],
  childConfig: ParentChildSplitConfig['child_config']
): Promise<ParentChildChunk[]> {
  const chunks = await previewChunks({
    ...input,
    segment_mode: 'parent_child',
    parent_config: parentConfig,
    child_config: childConfig,
  });

  const parents = new Map<string, ParentChildChunk>();
  const children: ChunkPreview[] = [];

  for (const chunk of chunks) {
    const metadata = (chunk.metadata || {}) as Record<string, unknown>;
    const parentId = typeof metadata.parent_id === 'string' ? metadata.parent_id : '';
    if (!parentId) continue;

    if (metadata.is_parent === true) {
      parents.set(parentId, {
        parentId,
        parentContent: chunk.content,
        parentLength: chunk.length,
        children: [],
      });
    } else {
      children.push(chunk);
    }
  }

  // 兜底：后端未返回父子元数据（旧版本 / 开关未生效）→ 平铺展示，避免预览白屏。
  if (parents.size === 0) {
    console.warn('[PreviewParentChild] 后端未返回 is_parent/parent_id，降级为平铺展示');
    return chunks.map((chunk) => ({
      parentId: `chunk-${chunk.id}`,
      parentContent: chunk.content,
      parentLength: chunk.length,
      children: [],
    }));
  }

  for (const child of children) {
    const parentId = String((child.metadata as Record<string, unknown>).parent_id);
    const parent = parents.get(parentId);
    if (parent) {
      parent.children.push(child);
    } else {
      // 子块找不到父块（父块缺失属于异常）→ 单独挂出来，
      // 宁可多显示一个节点，也不能让子块在预览里凭空消失。
      parents.set(parentId, {
        parentId,
        parentContent: child.content,
        parentLength: child.length,
        children: [],
      });
    }
  }

  return [...parents.values()];
}

/**
 * 批量预览多个文件的分块
 * @param files 已上传的文件列表
 * @param config 分块配置
 * @returns 每个文件的分块预览结果
 */
export async function previewMultipleFiles(
  files: UploadedFile[],
  config: Omit<FileProcessInput, 'file_id' | 'file_type'>
): Promise<Map<string, ChunkPreview[]>> {
  const results = new Map<string, ChunkPreview[]>();

  for (const file of files) {
    try {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      const chunks = await previewChunks({
        file_id: file.id,
        file_type: ext,
        ...config,
      });
      results.set(file.id, chunks);
    } catch (error) {
      console.error(`预览文件 ${file.name} 失败:`, error);
      results.set(file.id, []);
    }
  }

  return results;
}
