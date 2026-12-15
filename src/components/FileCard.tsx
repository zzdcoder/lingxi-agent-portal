import { useState } from 'react';
import { Download, FileSpreadsheet, FileText, FileType, Loader2, AlertCircle } from 'lucide-react';
import type { FileArtifact } from '../types';
import { ARTIFACT_META, downloadArtifact, formatFileSize } from '../services/documents';

interface FileCardListProps {
  artifacts: FileArtifact[];
  /** 会话 ID：下载时用于后端历史数据归属兜底校验 */
  conversationId?: string;
}

/**
 * Agent 生成文件卡片（§45）
 *
 * ## 为什么下载必须走 JS 而不是 `<a href>`
 *
 * 下载接口用 Bearer 鉴权，普通链接不会携带 `Authorization` 头，点了必然 401。
 * 所以这里调用 `downloadArtifact()`：fetch 取 blob → 临时对象 URL → 触发保存。
 * 顺带能拿到后端 `Content-Disposition` 里的中文文件名（浏览器默认会把它
 * 变成一串 uuid 前缀的 COS 对象名）。
 *
 * ## 为什么卡片要显示格式与体积
 *
 * 用户生成文件后第一件事是确认「这是我想要的那个格式吗」。只给一个文件名时，
 * 用户得先下载再发现是 .md 而不是 .docx，来回两轮。格式徽标 + 体积把这一步省掉。
 */
export function FileCardList({ artifacts, conversationId }: FileCardListProps) {
  if (!artifacts.length) return null;
  return (
    <div className="mt-2 flex w-full flex-col gap-1.5">
      {artifacts.map(artifact => (
        <FileCard key={artifact.id} artifact={artifact} conversationId={conversationId} />
      ))}
    </div>
  );
}

function FileCard({ artifact, conversationId }: { artifact: FileArtifact; conversationId?: string }) {
  const [state, setState] = useState<'idle' | 'downloading' | 'error'>('idle');
  const [error, setError] = useState<string>('');
  const meta = ARTIFACT_META[artifact.kind] ?? {
    label: artifact.kind.toUpperCase() || '文件',
    tone: 'text-surface-600 bg-surface-50 border-surface-200',
  };

  const expired = Boolean(artifact.expires_at && new Date(artifact.expires_at) < new Date());

  async function handleDownload() {
    if (state === 'downloading' || expired) return;
    setState('downloading');
    setError('');
    try {
      await downloadArtifact(artifact, conversationId);
      setState('idle');
    } catch (err) {
      setState('error');
      setError(err instanceof Error ? err.message : '下载失败');
    }
  }

  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-surface-200 bg-white px-3 py-2">
      <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-md border ${meta.tone}`}>
        <ArtifactIcon kind={artifact.kind} />
      </span>

      <div className="min-w-0 flex-1">
        <div className="truncate text-[13px] font-medium text-surface-800" title={artifact.name}>
          {artifact.name}
        </div>
        <div className="flex items-center gap-1.5 text-[11px] text-surface-500">
          <span>{meta.label}</span>
          {artifact.size > 0 && <span>· {formatFileSize(artifact.size)}</span>}
          {expired && <span className="text-amber-600">· 已过期</span>}
        </div>
        {state === 'error' && (
          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-red-600">
            <AlertCircle className="h-3 w-3" />
            <span className="truncate" title={error}>{error}</span>
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={handleDownload}
        disabled={state === 'downloading' || expired}
        title={expired ? '文件已过期，请重新生成' : '下载'}
        className="flex shrink-0 items-center gap-1 rounded-md border border-surface-200 px-2 py-1 text-[12px] text-surface-600 transition-colors hover:border-primary-300 hover:text-primary-400 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {state === 'downloading' ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : (
          <Download className="h-3.5 w-3.5" />
        )}
        <span>{state === 'downloading' ? '下载中' : '下载'}</span>
      </button>
    </div>
  );
}

function ArtifactIcon({ kind }: { kind: string }) {
  const className = 'h-4 w-4';
  switch (kind) {
    case 'xlsx':
    case 'csv':
      return <FileSpreadsheet className={className} />;
    case 'docx':
    case 'pdf':
      return <FileType className={className} />;
    default:
      return <FileText className={className} />;
  }
}

export default FileCardList;
