import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  AlertCircle,
  ArrowLeft,
  Ban,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Loader2,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Square,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import {
  batchChunkEnabled,
  batchChunkGold,
  batchDeleteChunks,
  deleteChunk,
  deleteDocument,
  getChunkStats,
  getDocument,
  getDownloadUrl,
  listChunks,
  setChunkEnabled,
  setChunkGold,
  updateChunkContent,
  generateSummary,
  updateDocumentStatus,
  type ChunkItem,
  type ChunkStats,
  type ChunkStatusFilter,
  type DocumentStatus,
  type KnowledgeDocument,
} from '../services/knowledge';

const SEGMENT_MODE_LABEL: Record<string, string> = {
  general: '通用',
  parent_child: '父子',
};

const FILTER_OPTIONS: Array<{ key: ChunkStatusFilter | 'gold'; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'enabled', label: '已启用' },
  { key: 'disabled', label: '已禁用' },
  { key: 'gold', label: 'gold 片段' },
];

/**
 * 列表里的正文预览长度。
 *
 * 固定按**字符数**截断（而不是 CSS 的 line-clamp 按行数）：
 * 分块的字符数本身就是页面上展示的核心指标（"87 字符"），
 * 两处口径一致，用户才能对上「预览到哪、全文有多长」。
 */
const PREVIEW_CHARS = 200;

/** 截断到 PREVIEW_CHARS，超长时补省略号 */
function previewText(text: string, limit = PREVIEW_CHARS): string {
  if (!text) return '';
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function isTruncated(text: string, limit = PREVIEW_CHARS): boolean {
  return !!text && text.length > limit;
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

function formatBytes(size: number): string {
  if (!size) return '-';
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${size} B`;
}

interface Props {
  docId: string;
  onBack: () => void;
}

export default function KnowledgeChunksPage({ docId, onBack }: Props) {
  const [doc, setDoc] = useState<KnowledgeDocument | null>(null);
  const [stats, setStats] = useState<ChunkStats | null>(null);
  const [chunks, setChunks] = useState<ChunkItem[]>([]);
  const [total, setTotal] = useState(0);
  const [mode, setMode] = useState('general');

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState('');

  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [filter, setFilter] = useState<ChunkStatusFilter | 'gold'>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  /** 点击正文后弹出的全文预览（父块 / 子块 / 普通分块共用） */
  const [contentPreview, setContentPreview] = useState<{
    title: string;
    content: string;
    charCount: number;
    enabled: boolean;
    isGold: boolean;
    chunkId: string;
  } | null>(null);
  const [annotateMode, setAnnotateMode] = useState(false);
  const [docMenuOpen, setDocMenuOpen] = useState(false);

  const filterRef = useRef<HTMLDivElement>(null);
  const docMenuRef = useRef<HTMLDivElement>(null);

  const showToast = useCallback((message: string) => setToast(message), []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // 搜索防抖
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setKeyword(searchInput);
      setPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    function handler(event: MouseEvent) {
      const target = event.target as Node;
      if (filterRef.current && !filterRef.current.contains(target)) setFilterOpen(false);
      if (docMenuRef.current && !docMenuRef.current.contains(target)) setDocMenuOpen(false);
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [detail, statsData, list] = await Promise.all([
        getDocument(docId, 1),
        getChunkStats(docId),
        listChunks(docId, {
          page,
          pageSize,
          keyword,
          status: filter === 'gold' ? 'all' : filter,
          goldOnly: filter === 'gold',
        }),
      ]);
      setDoc(detail);
      setStats(statsData);
      setChunks(list.items);
      setTotal(list.total);
      setMode(list.segment_mode);

      // 页码越界（删光当前页）时回退
      const totalPages = Math.max(1, Math.ceil(list.total / pageSize));
      if (page > totalPages) setPage(totalPages);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载分块失败');
      setChunks([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [docId, page, pageSize, keyword, filter]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // 列表里所有可选的 chunk_id（含子块）
  const allIds = useMemo(() => {
    const ids: string[] = [];
    for (const item of chunks) {
      ids.push(item.chunk_id);
      for (const child of item.children || []) ids.push(child.chunk_id);
    }
    return ids;
  }, [chunks]);

  const allSelected = allIds.length > 0 && allIds.every((id) => selected.has(id));

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelected(allSelected ? new Set() : new Set(allIds));
  }

  /**
   * 打开全文预览。
   *
   * 列表统一只显示 200 字符，完整内容走弹窗 —— 分块动辄几千字符，
   * 直接在列表里展开会把一屏挤成一两条，反而更难浏览。
   */
  function openContentPreview(
    title: string,
    item: { content: string; char_count: number; enabled: boolean; is_gold: boolean; chunk_id: string }
  ) {
    setContentPreview({
      title,
      content: item.content,
      charCount: item.char_count,
      enabled: item.enabled,
      isGold: item.is_gold,
      chunkId: item.chunk_id,
    });
  }

  // ===== 单个操作 =====
  async function handleToggleEnabled(item: ChunkItem) {
    setBusy(true);
    try {
      await setChunkEnabled(docId, item.chunk_id, !item.enabled);
      showToast(item.enabled ? '已禁用该分段' : '已启用该分段');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleGold(item: ChunkItem) {
    setBusy(true);
    try {
      await setChunkGold(docId, item.chunk_id, !item.is_gold);
      showToast(item.is_gold ? '已取消 gold 标记' : '已标记为 gold 片段');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '标注失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(item: ChunkItem) {
    const extra = item.is_parent && item.children?.length
      ? `（含 ${item.children.length} 个子块）`
      : '';
    if (!window.confirm(`确认删除该分段${extra}？删除后不可恢复。`)) return;
    setBusy(true);
    try {
      await deleteChunk(docId, item.chunk_id);
      showToast('已删除该分段');
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy(false);
    }
  }

  function startEdit(item: ChunkItem) {
    setEditingId(item.chunk_id);
    setDraft(item.content);
  }

  async function saveEdit(item: ChunkItem) {
    const content = draft.trim();
    if (!content) {
      showToast('内容不能为空');
      return;
    }
    setBusy(true);
    try {
      await updateChunkContent(docId, item.chunk_id, content);
      setEditingId(null);
      showToast(
        item.is_parent
          ? '父块正文已更新（子块未重切，检索命中的仍是原子块）'
          : '已更新并重新向量化'
      );
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存失败');
    } finally {
      setBusy(false);
    }
  }

  // ===== 批量操作 =====
  async function handleBatchEnabled(enabled: boolean) {
    if (selected.size === 0) return;
    setBusy(true);
    try {
      await batchChunkEnabled(docId, Array.from(selected), enabled);
      showToast(`已${enabled ? '启用' : '禁用'} ${selected.size} 个分段`);
      setSelected(new Set());
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量操作失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleBatchGold(isGold: boolean) {
    if (selected.size === 0) return;
    setBusy(true);
    try {
      await batchChunkGold(docId, Array.from(selected), isGold);
      showToast(`已${isGold ? '标记' : '取消'} ${selected.size} 个 gold 片段`);
      setSelected(new Set());
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量标注失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleBatchDelete() {
    if (selected.size === 0) return;
    if (!window.confirm(`确认删除选中的 ${selected.size} 个分段？删除后不可恢复。`)) return;
    setBusy(true);
    try {
      await batchDeleteChunks(docId, Array.from(selected));
      showToast(`已删除 ${selected.size} 个分段`);
      setSelected(new Set());
      await loadAll();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量删除失败');
    } finally {
      setBusy(false);
    }
  }

  // ===== 文档级操作 =====
  async function handleDocStatus(status: DocumentStatus) {
    setDocMenuOpen(false);
    setBusy(true);
    try {
      const updated = await updateDocumentStatus(docId, status);
      setDoc((prev) => (prev ? { ...prev, status: updated.status } : prev));
      showToast('文档状态已更新');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '状态更新失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleDocDownload() {
    setDocMenuOpen(false);
    try {
      const { url } = await getDownloadUrl(docId);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '获取下载链接失败');
    }
  }

  async function handleDocSummary() {
    setDocMenuOpen(false);
    setBusy(true);
    showToast('正在生成摘要…');
    try {
      const res = await generateSummary(docId);
      setDoc((prev) => (prev ? { ...prev, summary: res.summary } : prev));
      showToast('摘要已生成');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '生成摘要失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleDocDelete() {
    setDocMenuOpen(false);
    if (!window.confirm('确认删除整篇文档？其全部向量与分块将一并清除。')) return;
    setBusy(true);
    try {
      await deleteDocument(docId);
      showToast('文档已删除');
      onBack();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy(false);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const docStatusLabel =
    doc?.status === 'active' ? '可用' : doc?.status === 'disabled' ? '已禁用' : '已归档';
  const docStatusColor =
    doc?.status === 'active'
      ? 'text-emerald-400'
      : doc?.status === 'disabled'
        ? 'text-red-400'
        : 'text-surface-500';

  /** 计数摘要（列表头） */
  const chunkTotal = stats?.chunk_total ?? 0;
  const unitTotal = stats?.unit_count ?? 0;

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col flex-1 min-h-0 relative"
    >
      {/* ===== 顶部文档条 ===== */}
      <div className="flex items-center gap-3 px-6 pt-5 pb-4">
        <button
          onClick={onBack}
          title="返回文档列表"
          className="flex items-center justify-center w-8 h-8 rounded-lg bg-surface-800/60 border border-surface-700/30 text-surface-400 hover:text-surface-200 hover:bg-surface-800/80 transition-colors"
        >
          <ArrowLeft size={15} />
        </button>

        <div className="flex items-center gap-2 min-w-0">
          <div className="flex items-center justify-center w-7 h-7 rounded-md bg-primary-500/10 border border-primary-500/20">
            <FileText size={14} className="text-primary-400" />
          </div>
          <span className="text-sm font-semibold text-surface-100 truncate max-w-[320px]">
            {doc?.name || '加载中…'}
          </span>
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-800/60 border border-surface-700/30 text-[11px] text-surface-400">
            {SEGMENT_MODE_LABEL[doc?.segment_mode ?? mode] ?? mode}
          </span>
        </div>

        <div className="flex-1" />

        <button
          disabled
          title="暂不支持手动添加分段（分段由文档切分产生）"
          className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface-800/40 border border-surface-700/30 text-sm text-surface-500 cursor-not-allowed"
        >
          <Plus size={14} />
          添加分段
          <ChevronDown size={13} />
        </button>

        <div className="relative" ref={docMenuRef}>
          <button
            onClick={() => setDocMenuOpen((v) => !v)}
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-surface-800/60 border border-surface-700/30 text-sm text-surface-300 hover:bg-surface-800/80 transition-colors"
          >
            <span className={`w-1.5 h-1.5 rounded-full ${doc?.status === 'active' ? 'bg-emerald-400' : 'bg-surface-500'}`} />
            <span className={docStatusColor}>{docStatusLabel}</span>
            <ChevronDown size={13} />
          </button>
          <AnimatePresence>
            {docMenuOpen && (
              <motion.div
                initial={{ opacity: 0, y: -4, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.96 }}
                transition={{ duration: 0.15 }}
                className="absolute right-0 top-full mt-2 w-36 rounded-xl border border-surface-700/30 bg-surface-900/95 backdrop-blur-xl shadow-2xl shadow-black/40 py-1.5 z-50"
              >
                {([
                  { key: 'active', label: '启用' },
                  { key: 'disabled', label: '禁用' },
                  { key: 'archived', label: '归档' },
                ] as Array<{ key: DocumentStatus; label: string }>).map((opt) => (
                  <button
                    key={opt.key}
                    onClick={() => handleDocStatus(opt.key)}
                    className={`flex items-center gap-2 w-full px-3 py-2 text-xs transition-colors ${
                      doc?.status === opt.key
                        ? 'text-primary-300 bg-primary-500/10'
                        : 'text-surface-300 hover:text-surface-100 hover:bg-surface-800/60'
                    }`}
                  >
                    {doc?.status === opt.key && <Check size={12} />}
                    <span className={doc?.status === opt.key ? '' : 'ml-4'}>{opt.label}</span>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        <button
          onClick={loadAll}
          title="刷新"
          className="flex items-center justify-center w-9 h-9 rounded-lg bg-surface-800/60 border border-surface-700/30 text-surface-500 hover:text-surface-300 hover:bg-surface-800/80 transition-colors"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </button>

        <div className="flex items-center gap-1">
          <button
            onClick={handleDocDownload}
            title="下载原文件"
            className="p-2 rounded-lg text-surface-500 hover:text-surface-200 hover:bg-surface-800/60 transition-colors"
          >
            <Download size={15} />
          </button>
          <button
            onClick={handleDocSummary}
            title="生成摘要"
            className="p-2 rounded-lg text-surface-500 hover:text-surface-200 hover:bg-surface-800/60 transition-colors"
          >
            <Sparkles size={15} />
          </button>
          <button
            onClick={handleDocDelete}
            title="删除整篇文档"
            className="p-2 rounded-lg text-surface-500 hover:text-red-400 hover:bg-red-500/10 transition-colors"
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {/* ===== 主体：左列表 + 右面板 ===== */}
      <div className="flex-1 min-h-0 flex gap-4 px-6 pb-4">
        {/* 左：分块列表 */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* 工具条 */}
          <div className="flex items-center gap-3 pb-3">
            <div className="flex items-center gap-2 text-sm text-surface-300">
              <button
                onClick={toggleSelectAll}
                className="text-surface-500 hover:text-surface-300 transition-colors"
                title="全选"
              >
                {allSelected ? (
                  <CheckSquare size={16} className="text-primary-400" />
                ) : (
                  <Square size={16} />
                )}
              </button>
              <span className="font-medium">{chunkTotal} 分段</span>
              {mode === 'parent_child' && (
                <span className="text-xs text-surface-600">
                  （{stats?.parent_count ?? 0} 父 / {unitTotal} 检索单元）
                </span>
              )}
            </div>

            <div className="flex-1" />

            {/* 筛选 */}
            <div className="relative" ref={filterRef}>
              <button
                onClick={() => setFilterOpen((v) => !v)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-surface-800/60 border border-surface-700/30 text-xs text-surface-300 hover:bg-surface-800/80 transition-colors"
              >
                {FILTER_OPTIONS.find((o) => o.key === filter)?.label}
                <ChevronDown size={12} />
              </button>
              <AnimatePresence>
                {filterOpen && (
                  <motion.div
                    initial={{ opacity: 0, y: -4, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -4, scale: 0.96 }}
                    transition={{ duration: 0.15 }}
                    className="absolute right-0 top-full mt-2 w-36 rounded-xl border border-surface-700/30 bg-surface-900/95 backdrop-blur-xl shadow-2xl shadow-black/40 py-1.5 z-50"
                  >
                    {FILTER_OPTIONS.map((opt) => (
                      <button
                        key={opt.key}
                        onClick={() => {
                          setFilter(opt.key);
                          setPage(1);
                          setFilterOpen(false);
                        }}
                        className={`flex items-center gap-2 w-full px-3 py-2 text-xs transition-colors ${
                          filter === opt.key
                            ? 'text-primary-300 bg-primary-500/10'
                            : 'text-surface-300 hover:text-surface-100 hover:bg-surface-800/60'
                        }`}
                      >
                        {filter === opt.key && <Check size={12} />}
                        <span className={filter === opt.key ? '' : 'ml-4'}>{opt.label}</span>
                      </button>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* 搜索 */}
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface-800/60 border border-surface-700/30 w-56">
              <Search size={13} className="text-surface-600" />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜索分段内容"
                className="bg-transparent text-xs text-surface-200 placeholder:text-surface-600 outline-none flex-1"
              />
              {searchInput && (
                <button
                  onClick={() => setSearchInput('')}
                  className="text-surface-600 hover:text-surface-400"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>

          {/* 标注模式提示 */}
          <AnimatePresence>
            {annotateMode && (
              <motion.div
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: 'auto' }}
                exit={{ opacity: 0, height: 0 }}
                className="mb-2 px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-amber-300"
              >
                标注模式：点击每条右侧的 ★ 把高质量片段标记为 gold。gold 片段会在检索时
                小幅上移（最多 2 位），不影响召回范围。
              </motion.div>
            )}
          </AnimatePresence>

          {/* 列表 */}
          <div className="flex-1 overflow-auto flex flex-col gap-2 pr-1">
            {loading && (
              <div className="flex items-center justify-center gap-2 py-16 text-surface-500 text-sm">
                <Loader2 size={16} className="animate-spin" />
                加载中…
              </div>
            )}

            {!loading && loadError && (
              <div className="flex flex-col items-center justify-center py-16 text-surface-500">
                <AlertCircle size={30} className="mb-3 text-red-400/70" />
                <p className="text-sm mb-3">{loadError}</p>
                <button
                  onClick={loadAll}
                  className="px-3 py-1.5 rounded-lg bg-surface-800 border border-surface-700/30 text-xs text-surface-300 hover:bg-surface-700/60"
                >
                  重试
                </button>
              </div>
            )}

            {!loading && !loadError && chunks.length === 0 && (
              <div className="flex flex-col items-center justify-center py-16 text-surface-600">
                <FileText size={36} className="mb-3 opacity-30" />
                <p className="text-sm">
                  {keyword || filter !== 'all' ? '没有匹配的分段' : '暂无分段'}
                </p>
              </div>
            )}

            {!loading &&
              !loadError &&
              chunks.map((item, index) => (
                <ChunkCard
                  key={item.chunk_id}
                  item={item}
                  ordinal={(page - 1) * pageSize + index + 1}
                  mode={mode}
                  annotateMode={annotateMode}
                  busy={busy}
                  selected={selected}
                  editingId={editingId}
                  draft={draft}
                  onDraftChange={setDraft}
                  onToggleSelect={toggleSelect}
                  onOpenPreview={openContentPreview}
                  onStartEdit={startEdit}
                  onCancelEdit={() => setEditingId(null)}
                  onSaveEdit={saveEdit}
                  onToggleEnabled={handleToggleEnabled}
                  onToggleGold={handleToggleGold}
                  onDelete={handleDelete}
                />
              ))}
          </div>

          {/* 分页 */}
          <div className="flex items-center justify-between pt-3">
            <div className="flex items-center gap-2">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1}
                className="w-8 h-8 flex items-center justify-center rounded-lg bg-surface-800/60 border border-surface-700/30 text-surface-400 hover:text-surface-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="text-sm text-surface-400">
                {page} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={page >= totalPages}
                className="w-8 h-8 flex items-center justify-center rounded-lg bg-surface-800/60 border border-surface-700/30 text-surface-400 hover:text-surface-200 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
              >
                <ChevronRight size={14} />
              </button>
            </div>

            <div className="flex items-center gap-1">
              {[10, 25, 50].map((size) => (
                <button
                  key={size}
                  onClick={() => {
                    setPageSize(size);
                    setPage(1);
                  }}
                  className={`w-8 h-8 flex items-center justify-center rounded-lg text-xs transition-colors ${
                    pageSize === size
                      ? 'bg-surface-700/60 text-surface-200'
                      : 'text-surface-500 hover:text-surface-300 hover:bg-surface-800/40'
                  }`}
                >
                  {size}
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* 右：元数据 / 文档信息 / 技术参数 */}
        <div className="w-[340px] flex-shrink-0 overflow-auto rounded-xl border border-surface-700/20 bg-surface-900/40 p-4">
          <h3 className="text-sm font-bold text-surface-100">元数据</h3>
          <p className="text-xs text-surface-500 mt-2 leading-relaxed">
            元数据是关于文档的数据，用于描述文档的属性。元数据可以帮助您更好地组织和管理文档。
          </p>

          <button
            onClick={() => setAnnotateMode((v) => !v)}
            className={`mt-3 w-full px-3 py-2 rounded-lg text-sm transition-colors ${
              annotateMode
                ? 'bg-amber-500/15 border border-amber-500/30 text-amber-300'
                : 'bg-primary-600 border border-primary-500/30 text-white hover:bg-primary-500'
            }`}
          >
            {annotateMode ? '退出标注模式' : '开始标注 →'}
          </button>

          <SectionTitle>文档信息</SectionTitle>
          <InfoRow label="原始文件名称" value={doc?.name || '-'} />
          <InfoRow label="原始文件大小" value={formatBytes(doc?.size ?? 0)} />
          <InfoRow label="上传日期" value={formatDate(doc?.created_at)} />
          <InfoRow label="最后更新日期" value={formatDate(doc?.updated_at)} />
          <InfoRow label="来源" value="文件上传" />

          <SectionTitle>技术参数</SectionTitle>
          <InfoRow
            label="分段规则"
            value={SEGMENT_MODE_LABEL[stats?.segment_mode ?? mode] ?? mode}
          />
          <InfoRow label="段落长度（最大）" value={`${stats?.max_chunk_chars ?? 0}`} />
          <InfoRow
            label="平均段落长度"
            value={`${stats?.avg_chunk_chars ?? 0} characters`}
          />
          <InfoRow label="段落数量" value={`${chunkTotal}`} />
          {mode === 'parent_child' && (
            <InfoRow
              label="父 / 子分段"
              value={`${stats?.parent_count ?? 0} / ${stats?.child_count ?? 0}`}
            />
          )}
          <InfoRow label="召回次数（合计）" value={`${stats?.chunk_recall_total ?? 0}`} />
          <InfoRow label="gold 片段" value={`${stats?.gold_count ?? 0}`} />
          <InfoRow label="已禁用分段" value={`${stats?.disabled_count ?? 0}`} />
          {/* 这两项当前没有采集，如实显示 - 而不是编一个数字 */}
          <InfoRow label="嵌入时间" value="-" />
          <InfoRow label="嵌入花费" value="-" />

          {doc?.summary && (
            <>
              <SectionTitle>摘要</SectionTitle>
              <p className="text-xs text-surface-400 leading-relaxed whitespace-pre-wrap">
                {doc.summary}
              </p>
            </>
          )}
        </div>
      </div>

      {/* ===== 批量操作栏 ===== */}
      <AnimatePresence>
        {selected.size > 0 && (
          <motion.div
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.2 }}
            className="flex items-center justify-center pb-4"
          >
            <div className="inline-flex items-center gap-1 px-4 py-2.5 rounded-xl bg-surface-900/80 border border-surface-700/30 shadow-2xl shadow-black/40 backdrop-blur-xl">
              <span className="flex items-center justify-center w-5 h-5 rounded-full bg-primary-600 text-white text-[10px] font-bold">
                {selected.size}
              </span>
              <span className="text-sm text-primary-300 font-medium mr-2">已选择</span>

              <button
                onClick={() => handleBatchEnabled(true)}
                disabled={busy}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 disabled:opacity-40 transition-colors"
              >
                <Play size={13} />
                启用
              </button>
              <button
                onClick={() => handleBatchEnabled(false)}
                disabled={busy}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 disabled:opacity-40 transition-colors"
              >
                <Ban size={13} />
                禁用
              </button>
              <button
                onClick={() => handleBatchGold(true)}
                disabled={busy}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 disabled:opacity-40 transition-colors"
              >
                <Star size={13} />
                gold
              </button>
              <button
                onClick={() => handleBatchGold(false)}
                disabled={busy}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 disabled:opacity-40 transition-colors"
              >
                <X size={13} />
                取消 gold
              </button>
              <button
                onClick={handleBatchDelete}
                disabled={busy}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-red-400 hover:text-red-300 hover:bg-red-500/10 disabled:opacity-40 transition-colors"
              >
                <Trash2 size={13} />
                删除
              </button>
              <div className="w-px h-5 bg-surface-700/30 mx-1" />
              <button
                onClick={() => setSelected(new Set())}
                className="px-3 py-1.5 rounded-lg text-sm text-surface-400 hover:text-surface-200 transition-colors"
              >
                取消
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* ===== 全文预览弹窗 ===== */}
      {/*
        列表里父块 / 子块 / 普通分块统一只显示 200 字符，点击后在这里看全文。
        分块动辄几千字符，直接在列表里展开会把一屏挤成一两条。
      */}
      <AnimatePresence>
        {contentPreview && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="absolute inset-0 bg-black/60 z-[80] flex items-center justify-center p-8"
            onClick={() => setContentPreview(null)}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.97, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, y: 8 }}
              transition={{ duration: 0.18 }}
              className="w-full max-w-3xl max-h-full bg-surface-900 border border-surface-700/30 rounded-xl shadow-2xl shadow-black/50 flex flex-col overflow-hidden"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center gap-3 px-5 py-3.5 border-b border-surface-700/20">
                <span className="text-sm font-semibold text-surface-100">
                  {contentPreview.title}
                </span>
                <span className="text-[11px] text-surface-500">
                  {contentPreview.charCount} 字符
                </span>
                <span
                  className={`inline-flex items-center gap-1 text-[11px] ${
                    contentPreview.enabled ? 'text-emerald-400' : 'text-surface-500'
                  }`}
                >
                  {contentPreview.enabled ? '已启用' : '已禁用'}
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      contentPreview.enabled ? 'bg-emerald-400' : 'bg-surface-500'
                    }`}
                  />
                </span>
                {contentPreview.isGold && (
                  <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-400">
                    <Star size={10} fill="currentColor" />
                    gold
                  </span>
                )}
                <div className="flex-1" />
                <button
                  onClick={() => setContentPreview(null)}
                  className="p-1.5 rounded-md text-surface-500 hover:text-surface-300 hover:bg-surface-800/50 transition-colors"
                >
                  <X size={16} />
                </button>
              </div>

              {/* select-text：正文可能要复制，别被弹窗的交互样式挡住 */}
              <div className="flex-1 overflow-auto px-5 py-4 select-text">
                <p className="text-sm text-surface-200 leading-relaxed whitespace-pre-wrap break-words">
                  {contentPreview.content}
                </p>
              </div>

              <div className="px-5 py-2.5 border-t border-surface-700/20 flex items-center justify-between">
                <span className="text-[10px] text-surface-600 font-mono truncate">
                  {contentPreview.chunkId}
                </span>
                <button
                  onClick={() => setContentPreview(null)}
                  className="px-3 py-1 rounded-md bg-surface-800 border border-surface-700/30 text-xs text-surface-300 hover:bg-surface-700/60 transition-colors"
                >
                  关闭
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Toast */}
      <AnimatePresence>
        {toast && (
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            className="absolute bottom-24 left-1/2 -translate-x-1/2 z-[70] px-4 py-2 rounded-lg bg-surface-800 border border-surface-700/40 text-sm text-surface-200 shadow-xl shadow-black/40 max-w-[80%] truncate"
          >
            {toast}
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}

// ----------------------------------------------------------------------
// 子组件
// ----------------------------------------------------------------------

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h4 className="text-xs font-semibold text-surface-300 mt-5 mb-2 pb-1.5 border-b border-surface-700/20">
      {children}
    </h4>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5">
      <span className="text-xs text-surface-500 flex-shrink-0">{label}</span>
      <span className="text-xs text-surface-300 text-right break-all">{value}</span>
    </div>
  );
}

interface ChunkCardProps {
  item: ChunkItem;
  ordinal: number;
  mode: string;
  annotateMode: boolean;
  busy: boolean;
  selected: Set<string>;
  editingId: string | null;
  draft: string;
  onDraftChange: (value: string) => void;
  onToggleSelect: (id: string) => void;
  /** 打开全文弹窗（父块 / 子块共用） */
  onOpenPreview: (
    title: string,
    item: { content: string; char_count: number; enabled: boolean; is_gold: boolean; chunk_id: string }
  ) => void;
  onStartEdit: (item: ChunkItem) => void;
  onCancelEdit: () => void;
  onSaveEdit: (item: ChunkItem) => void;
  onToggleEnabled: (item: ChunkItem) => void;
  onToggleGold: (item: ChunkItem) => void;
  onDelete: (item: ChunkItem) => void;
}

function ChunkCard({
  item,
  ordinal,
  mode,
  annotateMode,
  busy,
  selected,
  editingId,
  draft,
  onDraftChange,
  onToggleSelect,
  onOpenPreview,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onToggleEnabled,
  onToggleGold,
  onDelete,
}: ChunkCardProps) {
  const isSelected = selected.has(item.chunk_id);
  const isEditing = editingId === item.chunk_id;
  /** 标题用「分段-01 / 父块-01 / 子块-01」，与列表上的叫法保持一致 */
  const chunkLabel =
    mode === 'parent_child'
      ? item.is_parent
        ? `父块-${String(item.segment_index + 1).padStart(2, '0')}`
        : `子块-${String(item.segment_index + 1).padStart(2, '0')}`
      : `分段-${String(item.segment_index + 1).padStart(2, '0')}`;

  return (
    <motion.div
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.18 }}
      className={`rounded-xl border transition-colors ${
        isSelected
          ? 'border-primary-500/30 bg-primary-500/5'
          : 'border-surface-700/20 bg-surface-900/30 hover:bg-surface-800/20'
      }`}
    >
      {/* 头部行 */}
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <button
          onClick={() => onToggleSelect(item.chunk_id)}
          className="text-surface-500 hover:text-surface-300 transition-colors flex-shrink-0"
        >
          {isSelected ? (
            <CheckSquare size={15} className="text-primary-400" />
          ) : (
            <Square size={15} />
          )}
        </button>

        <span className="text-[11px] text-surface-500">
          {chunkLabel}
          {mode === 'parent_child' && item.is_parent && (
            <span className="ml-1 text-primary-400/80">· 父块</span>
          )}
        </span>
        <span className="text-[11px] text-surface-600">· {item.char_count} 字符</span>
        <span className="text-[11px] text-surface-600">· {item.recall_count} 召回次数</span>
        {item.is_edited && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-800/80 border border-surface-700/30 text-surface-400">
            已编辑
          </span>
        )}
        {item.is_gold && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-400">
            gold
          </span>
        )}

        <div className="flex-1" />

        <span
          className={`inline-flex items-center gap-1 text-[11px] ${
            item.enabled ? 'text-emerald-400' : 'text-surface-500'
          }`}
        >
          {item.enabled ? '已启用' : '已禁用'}
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              item.enabled ? 'bg-emerald-400' : 'bg-surface-500'
            }`}
          />
        </span>

        <button
          onClick={() => onToggleGold(item)}
          disabled={busy}
          title={item.is_gold ? '取消 gold' : '标记为 gold'}
          className={`p-1 rounded-md transition-colors disabled:opacity-40 ${
            item.is_gold
              ? 'text-amber-400 hover:text-amber-300'
              : annotateMode
                ? 'text-surface-400 hover:text-amber-400 hover:bg-amber-500/10 ring-1 ring-amber-500/30'
                : 'text-surface-600 hover:text-amber-400'
          }`}
        >
          <Star size={13} fill={item.is_gold ? 'currentColor' : 'none'} />
        </button>
        <button
          onClick={() => (isEditing ? onCancelEdit() : onStartEdit(item))}
          title={isEditing ? '取消编辑' : '编辑正文'}
          className="p-1 rounded-md text-surface-600 hover:text-surface-300 hover:bg-surface-800/50 transition-colors"
        >
          {isEditing ? <X size={13} /> : <Pencil size={13} />}
        </button>
        <button
          onClick={() => onDelete(item)}
          disabled={busy}
          title="删除分段"
          className="p-1 rounded-md text-surface-600 hover:text-red-400 hover:bg-red-500/10 disabled:opacity-40 transition-colors"
        >
          <Trash2 size={13} />
        </button>
        <button
          onClick={() => onToggleEnabled(item)}
          disabled={busy}
          title={item.enabled ? '禁用' : '启用'}
          className={`relative w-8 h-4.5 rounded-full transition-colors disabled:opacity-40 ${
            item.enabled ? 'bg-primary-600' : 'bg-surface-700'
          }`}
          style={{ height: 18 }}
        >
          <span
            className={`absolute top-0.5 w-3.5 h-3.5 rounded-full bg-white transition-all ${
              item.enabled ? 'left-4' : 'left-0.5'
            }`}
          />
        </button>
      </div>

      {/* 正文 */}
      <div className="px-3 pb-2.5 pt-1.5">
        {isEditing ? (
          <div className="flex flex-col gap-2">
            <textarea
              value={draft}
              onChange={(e) => onDraftChange(e.target.value)}
              rows={Math.min(12, Math.max(4, draft.split('\n').length + 1))}
              className="w-full px-2.5 py-2 rounded-lg bg-surface-950/60 border border-surface-700/40 text-xs text-surface-200 leading-relaxed outline-none focus:border-primary-500/50 transition-colors resize-y"
            />
            <div className="flex items-center justify-end gap-2">
              <button
                onClick={onCancelEdit}
                className="px-3 py-1 rounded-md bg-surface-800 border border-surface-700/30 text-xs text-surface-300 hover:bg-surface-700/60"
              >
                取消
              </button>
              <button
                onClick={() => onSaveEdit(item)}
                disabled={busy}
                className="flex items-center gap-1 px-3 py-1 rounded-md bg-primary-600 text-xs text-white hover:bg-primary-500 disabled:opacity-50"
              >
                <Save size={12} />
                保存
              </button>
            </div>
            {item.is_parent && (
              <p className="text-[11px] text-amber-400/80">
                父块不参与召回：改它只影响回填给模型的上下文，检索命中的仍是子块。
                要让改动进入检索，需要重新上传并按新参数切分。
              </p>
            )}
          </div>
        ) : (
          <button
            onClick={() => onOpenPreview(chunkLabel, item)}
            title={isTruncated(item.content) ? '点击查看完整内容' : undefined}
            className="block w-full text-left text-xs text-surface-300 leading-relaxed whitespace-pre-wrap transition-colors hover:text-surface-100"
          >
            {previewText(item.content)}
            {isTruncated(item.content) && (
              <span className="ml-1 text-[11px] text-primary-400/80">查看全部</span>
            )}
          </button>
        )}
      </div>

      {/* 子块（父子模式） */}
      {mode === 'parent_child' && item.children.length > 0 && (
        <div className="ml-6 mr-3 mb-2 border-l border-surface-700/30 pl-3 flex flex-col gap-1.5">
          {item.children.map((child) => {
            const childSelected = selected.has(child.chunk_id);
            const childEditing = editingId === child.chunk_id;
            return (
              <div
                key={child.chunk_id}
                className={`rounded-lg px-2 py-1.5 transition-colors ${
                  childSelected ? 'bg-primary-500/5' : 'hover:bg-surface-800/30'
                }`}
              >
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => onToggleSelect(child.chunk_id)}
                    className="text-surface-500 hover:text-surface-300 flex-shrink-0"
                  >
                    {childSelected ? (
                      <CheckSquare size={13} className="text-primary-400" />
                    ) : (
                      <Square size={13} />
                    )}
                  </button>
                  <span className="text-[10px] text-surface-600">
                    子块-{String(child.segment_index + 1).padStart(2, '0')}
                  </span>
                  <span className="text-[10px] text-surface-600">· {child.char_count} 字符</span>
                  <span className="text-[10px] text-surface-600">· {child.recall_count} 召回</span>
                  {child.is_gold && (
                    <span className="text-[9px] px-1 py-0.5 rounded bg-amber-500/10 text-amber-400">
                      gold
                    </span>
                  )}
                  <div className="flex-1" />
                  <span
                    className={`text-[10px] ${
                      child.enabled ? 'text-emerald-400/80' : 'text-surface-500'
                    }`}
                  >
                    {child.enabled ? '启用' : '禁用'}
                  </span>
                  <button
                    onClick={() => onToggleGold(child)}
                    disabled={busy}
                    title={child.is_gold ? '取消 gold' : '标记为 gold'}
                    className={`p-1 rounded transition-colors disabled:opacity-40 ${
                      child.is_gold
                        ? 'text-amber-400'
                        : annotateMode
                          ? 'text-surface-400 hover:text-amber-400 ring-1 ring-amber-500/30'
                          : 'text-surface-600 hover:text-amber-400'
                    }`}
                  >
                    <Star size={11} fill={child.is_gold ? 'currentColor' : 'none'} />
                  </button>
                  <button
                    onClick={() => (childEditing ? onCancelEdit() : onStartEdit(child))}
                    title="编辑"
                    className="p-1 rounded text-surface-600 hover:text-surface-300"
                  >
                    {childEditing ? <X size={11} /> : <Pencil size={11} />}
                  </button>
                  <button
                    onClick={() => onDelete(child)}
                    disabled={busy}
                    title="删除"
                    className="p-1 rounded text-surface-600 hover:text-red-400 disabled:opacity-40"
                  >
                    <Trash2 size={11} />
                  </button>
                  <button
                    onClick={() => onToggleEnabled(child)}
                    disabled={busy}
                    title={child.enabled ? '禁用' : '启用'}
                    className={`relative w-7 rounded-full transition-colors disabled:opacity-40 ${
                      child.enabled ? 'bg-primary-600' : 'bg-surface-700'
                    }`}
                    style={{ height: 16 }}
                  >
                    <span
                      className={`absolute top-0.5 w-3 h-3 rounded-full bg-white transition-all ${
                        child.enabled ? 'left-3.5' : 'left-0.5'
                      }`}
                    />
                  </button>
                </div>

                {childEditing ? (
                  <div className="mt-1.5 flex flex-col gap-1.5">
                    <textarea
                      value={draft}
                      onChange={(e) => onDraftChange(e.target.value)}
                      rows={4}
                      className="w-full px-2 py-1.5 rounded-md bg-surface-950/60 border border-surface-700/40 text-[11px] text-surface-200 outline-none focus:border-primary-500/50 resize-y"
                    />
                    <div className="flex justify-end gap-1.5">
                      <button
                        onClick={onCancelEdit}
                        className="px-2 py-0.5 rounded bg-surface-800 text-[11px] text-surface-300"
                      >
                        取消
                      </button>
                      <button
                        onClick={() => onSaveEdit(child)}
                        disabled={busy}
                        className="px-2 py-0.5 rounded bg-primary-600 text-[11px] text-white disabled:opacity-50"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    onClick={() =>
                      onOpenPreview(
                        `子块-${String(child.segment_index + 1).padStart(2, '0')}`,
                        child
                      )
                    }
                    title={isTruncated(child.content) ? '点击查看完整内容' : undefined}
                    className="mt-1 block w-full text-left text-[11px] text-surface-400 leading-relaxed whitespace-pre-wrap hover:text-surface-200 transition-colors"
                  >
                    {previewText(child.content)}
                    {isTruncated(child.content) && (
                      <span className="ml-1 text-primary-400/80">查看全部</span>
                    )}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 序号（供横向对齐，视觉上弱化） */}
      <span className="sr-only">{ordinal}</span>
    </motion.div>
  );
}
