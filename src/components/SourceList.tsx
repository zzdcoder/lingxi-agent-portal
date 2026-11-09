import { useMemo, useState } from 'react';
import { BookOpen, ChevronDown, ChevronRight } from 'lucide-react';
import type { KnowledgeSource } from '../types';

interface SourceListProps {
  sources: KnowledgeSource[];
}

/**
 * 按文档去重（渲染前兜底）。
 *
 * 为什么前端还要再做一次：库里已经写进去的历史消息可能带着改造前的数据
 * —— 同一篇文档的多个 chunk 各占一条。只在后端修的话，老对话重新打开
 * 仍然显示 4 条，用户会以为没修好。
 */
function dedupeByDocument(sources: KnowledgeSource[]): KnowledgeSource[] {
  const seen = new Set<string>();
  const result: KnowledgeSource[] = [];
  for (const source of sources) {
    const key = source.doc_id || source.file_id || source.name || String(source.index);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(source);
  }
  return result;
}

/**
 * 知识库引用来源面板（§34 P3）
 *
 * 交互：**整体折叠 / 整体展开**两态，默认全折叠。
 * 早期实现是「折叠时显示前 3 条」，在长对话里每条回答都固定占 3 行，
 * 页面被引用块切得很碎；引用属于「验证性信息」，用户不主动点开就不该占版面。
 *
 * 为什么不做成链接：文件存在 COS，前端暂时没有原文预览路由，
 * 伪造一个点不开的链接比不给链接更糟。等预览页上线再把这里换成 <a>。
 */
export function SourceList({ sources }: SourceListProps) {
  const [expanded, setExpanded] = useState(false);
  const unique = useMemo(() => dedupeByDocument(sources), [sources]);

  if (!unique.length) return null;

  return (
    <div className="mt-1.5 w-full">
      <button
        type="button"
        onClick={() => setExpanded(value => !value)}
        aria-expanded={expanded}
        className="flex items-center gap-1.5 text-[11px] text-surface-500 hover:text-primary-300 transition-colors"
      >
        <BookOpen size={11} />
        <span>引用来源 · {unique.length}</span>
        {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
      </button>

      {expanded && (
        <div className="mt-1.5 space-y-1.5">
          {unique.map(source => (
            <div
              key={`${source.doc_id || ''}-${source.file_id || ''}-${source.name || ''}-${source.index}`}
              className="rounded-lg border border-surface-700/25 bg-surface-900/40 px-2.5 py-2"
            >
              <div className="mb-1 flex items-center gap-1.5 text-[10px]">
                <span className="flex h-4 w-4 flex-shrink-0 items-center justify-center rounded bg-primary-500/10 text-[9px] font-medium text-primary-300">
                  {source.index}
                </span>
                <span className="truncate text-surface-400">{source.name || '未命名文档'}</span>
              </div>
              {source.snippet && (
                <p className="line-clamp-2 text-[11px] leading-relaxed text-surface-500">
                  {source.snippet}
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
