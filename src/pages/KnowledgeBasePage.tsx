import { useState, useEffect, useCallback, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  Search,
  ArrowUpDown,
  ChevronDown,
  FileText,
  Check,
  X,
  Play,
  Ban,
  ScrollText,
  Sparkles,
  Archive,
  Download,
  Trash2,
  CheckSquare,
  Square,
  SlidersHorizontal,
  Plus,
  ArrowLeft,
  Type,
  Hash,
  Clock,
  Loader2,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { listMetadata, createMetadata, type MetadataDefinition } from '../services/metadata';
import {
  listDocuments,
  getDocumentCounts,
  updateDocumentStatus,
  batchUpdateStatus,
  batchDeleteDocuments,
  getDownloadUrl,
  generateSummary,
  type KnowledgeDocument,
  type DocumentCounts,
  type DocumentStatus,
  type DocumentSortField,
  type SortOrder,
} from '../services/knowledge';

const STATUS_MAP: Record<string, { label: string; color: string; dot: string }> = {
  archived: { label: '已归档', color: 'text-surface-500', dot: 'bg-surface-500' },
  active: { label: '已启用', color: 'text-emerald-400', dot: 'bg-emerald-400' },
  disabled: { label: '已禁用', color: 'text-red-400', dot: 'bg-red-400' },
};

const SEGMENT_MODE_LABEL: Record<string, string> = {
  general: '通用',
  parent_child: '父子',
};

const SORT_OPTIONS: Array<{ key: DocumentSortField; label: string }> = [
  { key: 'upload_time', label: '上传时间' },
  { key: 'name', label: '名称' },
  { key: 'recall_count', label: '召回次数' },
];

const SORT_LABEL: Record<DocumentSortField, string> = {
  upload_time: '上传时间',
  name: '名称',
  recall_count: '召回次数',
};

const FILTER_OPTIONS: Array<{ key: DocumentStatus | 'all'; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'active', label: '已启用' },
  { key: 'disabled', label: '已禁用' },
  { key: 'archived', label: '已归档' },
];

const FIELD_TYPE_ICON: Record<string, React.ReactNode> = {
  string: <Type size={14} className="text-surface-400" />,
  number: <Hash size={14} className="text-surface-400" />,
  time: <Clock size={14} className="text-surface-400" />,
};

const FIELD_TYPE_OPTIONS = [
  { key: 'string', label: 'String' },
  { key: 'number', label: 'Number' },
  { key: 'time', label: 'Time' },
];

/** 字符数展示：1000 以上显示为 5.2k（与设计稿一致） */
function formatCharCount(count: number): string {
  if (!count) return '0';
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

/** 时间展示：YYYY-MM-DD HH:mm */
function formatDateTime(value: string | null): string {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`;
}

export default function KnowledgeBasePage({
  onCreate,
  onOpenDoc,
}: {
  onCreate: () => void;
  onOpenDoc: (docId: string) => void;
}) {
  // ===== 列表数据 =====
  const [docs, setDocs] = useState<KnowledgeDocument[]>([]);
  const [counts, setCounts] = useState<DocumentCounts>({
    all: 0,
    active: 0,
    disabled: 0,
    archived: 0,
  });
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [toast, setToast] = useState('');

  // ===== 查询条件 =====
  const [searchInput, setSearchInput] = useState('');
  const [keyword, setKeyword] = useState('');
  const [statusFilter, setStatusFilter] = useState<DocumentStatus | 'all'>('all');
  const [sortBy, setSortBy] = useState<DocumentSortField>('upload_time');
  const [order, setOrder] = useState<SortOrder>('desc');
  const [sortOpen, setSortOpen] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(10);

  // ===== 选择与操作 =====
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);

  // ===== 元数据 =====
  const [showMetadataPanel, setShowMetadataPanel] = useState(false);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [metadataList, setMetadataList] = useState<MetadataDefinition[]>([]);
  const [metaLoading, setMetaLoading] = useState(false);
  const [createName, setCreateName] = useState('');
  const [createType, setCreateType] = useState('string');
  const [createSaving, setCreateSaving] = useState(false);
  const [createError, setCreateError] = useState('');

  const sortMenuRef = useRef<HTMLDivElement>(null);
  const filterMenuRef = useRef<HTMLDivElement>(null);

  /** 轻提示：3 秒后自动消失 */
  const showToast = useCallback((message: string) => {
    setToast(message);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // 搜索防抖：每敲一个字就打一次接口既浪费也会让结果闪烁
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setKeyword(searchInput);
      setCurrentPage(1);
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [list, countsData] = await Promise.all([
        listDocuments({
          page: currentPage,
          pageSize,
          keyword,
          status: statusFilter === 'all' ? undefined : statusFilter,
          sortBy,
          order,
        }),
        getDocumentCounts(keyword),
      ]);
      setDocs(list.items);
      setTotal(list.total);
      setCounts(countsData);
      // 页码越界（例如删光了当前页）时回退到最后一页，避免停在空白页
      const totalPages = Math.max(1, Math.ceil(list.total / pageSize));
      if (currentPage > totalPages) {
        setCurrentPage(totalPages);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : '加载文档列表失败');
      setDocs([]);
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, [currentPage, pageSize, keyword, statusFilter, sortBy, order]);

  useEffect(() => {
    loadDocuments();
  }, [loadDocuments]);

  // 点击空白处关闭下拉菜单
  useEffect(() => {
    function handler(event: MouseEvent) {
      const target = event.target as Node;
      if (sortMenuRef.current && !sortMenuRef.current.contains(target)) setSortOpen(false);
      if (filterMenuRef.current && !filterMenuRef.current.contains(target)) setFilterOpen(false);
    }
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // ===== 元数据面板 =====
  const loadMetadata = useCallback(async () => {
    setMetaLoading(true);
    try {
      const data = await listMetadata();
      setMetadataList(data);
    } catch {
      // 元数据面板是辅助功能，失败不打扰用户
    } finally {
      setMetaLoading(false);
    }
  }, []);

  useEffect(() => {
    if (showMetadataPanel) loadMetadata();
  }, [showMetadataPanel, loadMetadata]);

  function openMetadataPanel() {
    setShowMetadataPanel(true);
    setShowCreateForm(false);
  }

  function closeMetadataPanel() {
    setShowMetadataPanel(false);
    setShowCreateForm(false);
  }

  function openCreateForm() {
    setShowCreateForm(true);
    setCreateName('');
    setCreateType('string');
    setCreateError('');
  }

  async function handleSaveMetadata() {
    const name = createName.trim();
    if (!name) {
      setCreateError('请输入元数据名称');
      return;
    }
    setCreateSaving(true);
    setCreateError('');
    try {
      await createMetadata({ name, display_name: name, field_type: createType });
      setShowCreateForm(false);
      await loadMetadata();
    } catch (err: unknown) {
      setCreateError(err instanceof Error ? err.message : '保存失败');
    } finally {
      setCreateSaving(false);
    }
  }

  // ===== 选择 =====
  const allSelected = docs.length > 0 && docs.every((d) => selectedIds.has(d.doc_id));
  const selectedCount = selectedIds.size;

  function toggleSelect(docId: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });
  }

  function toggleSelectAll() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) docs.forEach((d) => next.delete(d.doc_id));
      else docs.forEach((d) => next.add(d.doc_id));
      return next;
    });
  }

  // ===== 单个操作 =====
  /**
   * 启用 / 禁用切换。
   *
   * 语义：`active` → 点一下禁用；`disabled` / `archived` → 点一下启用。
   * 归档文档按「启用」处理（用户误点归档要能一键恢复，
   * 让他先去别处找"取消归档"等于把状态卡死）。
   */
  function getToggleTarget(status: string): DocumentStatus {
    return status === 'active' ? 'disabled' : 'active';
  }

  async function handleStatusChange(docId: string, status: DocumentStatus) {
    setBusy(true);
    try {
      await updateDocumentStatus(docId, status);
      showToast(`已${STATUS_MAP[status]?.label ?? '更新'}该文档`);
      await loadDocuments();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '状态更新失败');
    } finally {
      setBusy(false);
    }
  }


  async function handleDelete(docIds: string[]) {
    if (docIds.length === 0) return;
    const confirmed = window.confirm(
      `确认删除选中的 ${docIds.length} 篇文档？删除后其向量与分块将一并清除，且不可恢复。`
    );
    if (!confirmed) return;

    setBusy(true);
    try {
      const result = await batchDeleteDocuments(docIds);
      if (result.failed.length === 0) {
        showToast(`已删除 ${result.succeeded.length} 篇文档`);
        setSelectedIds(new Set());
      } else {
        showToast(
          `删除完成：成功 ${result.succeeded.length}，失败 ${result.failed.length}（${result.failed[0].error}）`
        );
        // 只把失败项留在选中状态，方便直接重试
        setSelectedIds(new Set(result.failed.map((f) => f.doc_id)));
      }
      await loadDocuments();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删除失败');
    } finally {
      setBusy(false);
    }
  }

  // ===== 批量操作 =====  // ===== 批量操作 =====
  async function handleBatchStatus(status: DocumentStatus) {
    if (selectedCount === 0) return;
    setBusy(true);
    try {
      const result = await batchUpdateStatus(Array.from(selectedIds), status);
      const label = STATUS_MAP[status]?.label ?? '更新';
      showToast(
        result.failed.length === 0
          ? `已批量${label} ${result.succeeded.length} 篇文档`
          : `批量${label}：成功 ${result.succeeded.length}，失败 ${result.failed.length}`
      );
      if (result.failed.length === 0) setSelectedIds(new Set());
      await loadDocuments();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '批量操作失败');
    } finally {
      setBusy(false);
    }
  }

  async function handleBatchDownload() {
    if (selectedCount === 0) return;
    setBusy(true);
    let opened = 0;
    for (const docId of Array.from(selectedIds)) {
      try {
        const { url } = await getDownloadUrl(docId);
        window.open(url, '_blank', 'noopener,noreferrer');
        opened += 1;
      } catch {
        // 单个失败不阻断其余文档
      }
    }
    setBusy(false);
    showToast(`已打开 ${opened}/${selectedCount} 个下载链接`);
  }

  async function handleBatchSummary() {
    if (selectedCount === 0) return;
    setBusy(true);
    const ids = Array.from(selectedIds);
    let done = 0;
    for (const docId of ids) {
      try {
        await generateSummary(docId);
        done += 1;
      } catch {
        // 逐篇失败不影响其余
      }
    }
    setBusy(false);
    showToast(`摘要生成完成 ${done}/${ids.length}`);
    await loadDocuments();
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const sortLabel = SORT_LABEL[sortBy];
  const filterLabel =
    statusFilter === 'all'
      ? '全部'
      : FILTER_OPTIONS.find((o) => o.key === statusFilter)?.label ?? '全部';

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      className="flex flex-col flex-1 min-h-0 relative"
    >
      {/* Header Info */}
      <div className="px-6 pt-6 pb-4">
        <h1 className="text-lg font-bold text-surface-100 tracking-tight">文档</h1>
        <p className="text-sm text-surface-500 mt-1">知识库的所有文件都在这里展示</p>
      </div>

      {/* Toolbar */}
      <div className="px-6 pb-4 flex items-center gap-3 flex-wrap">
        {/* Filter Tag */}
        <div className="relative" ref={filterMenuRef}>
          <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-800/60 border border-surface-700/30 text-sm text-surface-300">
            <button
              onClick={() => setFilterOpen((v) => !v)}
              className="hover:text-surface-100 transition-colors"
            >
              {filterLabel}
            </button>
            {statusFilter !== 'all' && (
              <button
                onClick={() => {
                  setStatusFilter('all');
                  setCurrentPage(1);
                }}
                className="text-surface-600 hover:text-surface-400 transition-colors"
              >
                <X size={14} />
              </button>
            )}
          </div>
          <AnimatePresence>
            {filterOpen && (
              <motion.div
                initial={{ opacity: 0, y: -4, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.96 }}
                transition={{ duration: 0.15 }}
                className="absolute left-0 top-full mt-2 w-44 rounded-xl border border-surface-700/30 bg-surface-900/95 backdrop-blur-xl shadow-2xl shadow-black/40 py-1.5 z-50"
              >
                {FILTER_OPTIONS.map((opt) => {
                  const count =
                    opt.key === 'all' ? counts.all : counts[opt.key as DocumentStatus] ?? 0;
                  return (
                    <button
                      key={opt.key}
                      onClick={() => {
                        setStatusFilter(opt.key);
                        setCurrentPage(1);
                        setFilterOpen(false);
                      }}
                      className={`flex items-center justify-between w-full px-4 py-2 text-sm transition-colors ${
                        statusFilter === opt.key
                          ? 'text-primary-300 bg-primary-500/10'
                          : 'text-surface-300 hover:text-surface-100 hover:bg-surface-800/60'
                      }`}
                    >
                      <span>{opt.label}</span>
                      <span className="text-xs text-surface-500">{count}</span>
                    </button>
                  );
                })}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Search */}
        <div className="flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-800/60 border border-surface-700/30 flex-1 min-w-[200px] max-w-md">
          <Search size={14} className="text-surface-600" />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜索"
            className="bg-transparent text-sm text-surface-200 placeholder:text-surface-600 outline-none flex-1"
          />
          {searchInput && (
            <button
              onClick={() => setSearchInput('')}
              className="text-surface-600 hover:text-surface-400 transition-colors"
            >
              <X size={14} />
            </button>
          )}
        </div>

        {/* Sort */}
        <div className="relative" ref={sortMenuRef}>
          <button
            onClick={() => setSortOpen(!sortOpen)}
            className="flex items-center gap-2 px-3 py-2 rounded-lg bg-surface-800/60 border border-surface-700/30 text-sm text-surface-300 hover:bg-surface-800/80 transition-colors"
          >
            <span>排序：{sortLabel}</span>
            <ChevronDown
              size={14}
              className={`transition-transform ${sortOpen ? 'rotate-180' : ''}`}
            />
          </button>
          <AnimatePresence>
            {sortOpen && (
              <motion.div
                initial={{ opacity: 0, y: -4, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -4, scale: 0.96 }}
                transition={{ duration: 0.15 }}
                className="absolute right-0 top-full mt-2 w-40 rounded-xl border border-surface-700/30 bg-surface-900/95 backdrop-blur-xl shadow-2xl shadow-black/40 py-1.5 z-50"
              >
                {SORT_OPTIONS.map((item) => (
                  <button
                    key={item.key}
                    onClick={() => {
                      setSortBy(item.key);
                      setCurrentPage(1);
                      setSortOpen(false);
                    }}
                    className={`flex items-center gap-2 w-full px-4 py-2 text-sm transition-colors ${
                      sortBy === item.key
                        ? 'text-primary-300 bg-primary-500/10'
                        : 'text-surface-300 hover:text-surface-100 hover:bg-surface-800/60'
                    }`}
                  >
                    {sortBy === item.key && <Check size={14} />}
                    <span className={sortBy === item.key ? 'ml-0' : 'ml-5'}>
                      {item.label}
                    </span>
                  </button>
                ))}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Sort direction */}
        <button
          onClick={() => {
            setOrder((prev) => (prev === 'desc' ? 'asc' : 'desc'));
            setCurrentPage(1);
          }}
          title={order === 'desc' ? '当前：降序，点击切换升序' : '当前：升序，点击切换降序'}
          className="flex items-center justify-center w-9 h-9 rounded-lg bg-surface-800/60 border border-surface-700/30 text-surface-500 hover:text-surface-300 hover:bg-surface-800/80 transition-colors"
        >
          <ArrowUpDown
            size={14}
            className={`transition-transform ${order === 'asc' ? 'rotate-180' : ''}`}
          />
        </button>

        <div className="flex-1" />

        <button
          onClick={loadDocuments}
          title="刷新"
          className="flex items-center justify-center w-9 h-9 rounded-lg bg-surface-800/60 border border-surface-700/30 text-surface-500 hover:text-surface-300 hover:bg-surface-800/80 transition-colors"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
        </button>

        {/* Metadata */}
        <button
          onClick={openMetadataPanel}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-surface-800/60 border border-surface-700/30 text-sm text-surface-300 hover:bg-surface-800/80 transition-colors"
        >
          <SlidersHorizontal size={14} />
          元数据
        </button>

        {/* Add File */}
        <button
          onClick={onCreate}
          className="flex items-center gap-2 px-4 py-2 rounded-lg bg-primary-600 border border-primary-500/30 text-sm text-white hover:bg-primary-500 transition-colors shadow-lg shadow-primary-600/20"
        >
          <Plus size={14} />
          添加文件
        </button>
      </div>

      {/* Content area */}
      <div className="flex-1 overflow-hidden relative">
        <div className="h-full overflow-auto px-6 pb-4">
          <div className="min-w-[860px] border border-surface-700/20 rounded-xl overflow-hidden">
            {/* Table Header */}
            <div className="flex items-center px-4 py-3 bg-surface-900/40 border-b border-surface-700/20 text-xs text-surface-500 font-medium">
              <div className="w-10 flex items-center justify-center">
                <button
                  onClick={toggleSelectAll}
                  className="text-surface-500 hover:text-surface-300 transition-colors"
                >
                  {allSelected ? (
                    <CheckSquare size={16} className="text-primary-400" />
                  ) : (
                    <Square size={16} />
                  )}
                </button>
              </div>
              <div className="w-10 text-center">#</div>
              <div className="flex-1 min-w-[200px]">名称</div>
              <div className="w-28 text-center">分段模式</div>
              <div className="w-24 text-center">字符数</div>
              <div className="w-24 text-center">召回次数</div>
              <div className="w-36 text-center">上传时间</div>
              <div className="w-28 text-center">状态</div>
              <div className="w-24 text-right">操作</div>
            </div>

            {/* Loading */}
            {loading && (
              <div className="flex items-center justify-center gap-2 py-16 text-surface-500 text-sm">
                <Loader2 size={16} className="animate-spin" />
                加载中…
              </div>
            )}

            {/* Error */}
            {!loading && loadError && (
              <div className="flex flex-col items-center justify-center py-16 text-surface-500">
                <AlertCircle size={32} className="mb-3 text-red-400/70" />
                <p className="text-sm mb-3">{loadError}</p>
                <button
                  onClick={loadDocuments}
                  className="px-3 py-1.5 rounded-lg bg-surface-800 border border-surface-700/30 text-xs text-surface-300 hover:bg-surface-700/60 transition-colors"
                >
                  重试
                </button>
              </div>
            )}

            {/* Table Body */}
            {!loading &&
              !loadError &&
              docs.map((doc, index) => {
                const statusInfo =
                  STATUS_MAP[doc.status] ?? {
                    label: doc.status,
                    color: 'text-surface-400',
                    dot: 'bg-surface-400',
                  };
                const isSelected = selectedIds.has(doc.doc_id);
                const rowNumber = (currentPage - 1) * pageSize + index + 1;
                return (
                  <motion.div
                    key={doc.doc_id}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    transition={{ duration: 0.2, delay: index * 0.03 }}
                    className={`flex items-center px-4 py-3 border-b border-surface-700/10 text-sm transition-colors ${
                      isSelected ? 'bg-primary-500/5' : 'hover:bg-surface-800/30'
                    }`}
                  >
                    <div className="w-10 flex items-center justify-center">
                      <button
                        onClick={() => toggleSelect(doc.doc_id)}
                        className="text-surface-500 hover:text-surface-300 transition-colors"
                      >
                        {isSelected ? (
                          <CheckSquare size={16} className="text-primary-400" />
                        ) : (
                          <Square size={16} />
                        )}
                      </button>
                    </div>
                    <div className="w-10 text-center text-surface-500">{rowNumber}</div>
                    <div className="flex-1 min-w-[200px] flex items-center gap-2">
                      <FileText size={16} className="text-primary-400 flex-shrink-0" />
                      {/* 文件名可点：进入该文档的分块管理页。
                          操作列只剩「启用/禁用」一个按钮，预览入口放在标题上，
                          既符合「点标题看内容」的直觉，也不占表格宽度。 */}
                      <button
                        onClick={() => onOpenDoc(doc.doc_id)}
                        title="查看并管理分块"
                        className="block min-w-0 truncate text-left text-surface-200 hover:text-primary-300 transition-colors"
                      >
                        {doc.name || '(未命名文档)'}
                      </button>
                      {doc.vector_status === 'failed' && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/10 text-red-400 border border-red-500/20 flex-shrink-0"
                          title={doc.vector_error ?? '向量化失败'}
                        >
                          向量化失败
                        </span>
                      )}
                    </div>
                    <div className="w-28 flex justify-center">
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-surface-800/60 border border-surface-700/30 text-xs text-surface-400">
                        <SlidersHorizontal size={10} />
                        {SEGMENT_MODE_LABEL[doc.segment_mode] ?? doc.segment_mode}
                      </span>
                    </div>
                    <div className="w-24 text-center text-surface-300">
                      {formatCharCount(doc.char_count)}
                    </div>
                    <div className="w-24 text-center text-surface-300">{doc.recall_count}</div>
                    <div className="w-36 text-center text-surface-400 text-xs">
                      {formatDateTime(doc.created_at)}
                    </div>
                    <div className="w-28 flex justify-center">
                      <span className={`inline-flex items-center gap-1.5 text-xs ${statusInfo.color}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${statusInfo.dot}`} />
                        {statusInfo.label}
                      </span>
                    </div>
                    {/*
                      操作列只保留「启用/禁用」一个切换按钮。
                      - 已启用 → 图标为禁用（Ban），点击后禁用
                      - 已禁用 / 已归档 → 图标为启用（Play），点击后启用
                      预览入口移到文件名上（见上方名称列），
                      归档 / 摘要 / 下载 / 删除走底部批量操作栏。
                    */}
                    <div className="w-24 flex items-center justify-end">
                      <button
                        onClick={() =>
                          handleStatusChange(doc.doc_id, getToggleTarget(doc.status))
                        }
                        disabled={busy}
                        title={doc.status === 'active' ? '禁用' : '启用'}
                        aria-label={doc.status === 'active' ? '禁用' : '启用'}
                        className={`p-1.5 rounded-md transition-colors disabled:opacity-40 ${
                          doc.status === 'active'
                            ? 'text-surface-600 hover:text-red-400 hover:bg-red-500/10'
                            : 'text-surface-600 hover:text-emerald-400 hover:bg-emerald-500/10'
                        }`}
                      >
                        {doc.status === 'active' ? (
                          <Ban size={13} />
                        ) : (
                          <Play size={13} />
                        )}
                      </button>
                    </div>
                  </motion.div>
                );
              })}

            {!loading && !loadError && docs.length === 0 && (
              <div className="flex flex-col items-center justify-center py-16 text-surface-600">
                <FileText size={40} className="mb-3 opacity-30" />
                <p className="text-sm">{keyword || statusFilter !== 'all' ? '没有匹配的文档' : '暂无文档'}</p>
              </div>
            )}
          </div>
        </div>

        {/* Left Create Form Overlay */}
        <AnimatePresence>
          {showCreateForm && (
            <>
              <motion.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="absolute inset-0 bg-black/40 z-30"
                onClick={() => setShowCreateForm(false)}
              />
              <motion.div
                initial={{ opacity: 0, x: -20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="absolute right-[400px] top-2 w-[360px] bg-surface-900 border border-surface-700/30 rounded-xl shadow-2xl shadow-black/40 z-40 flex flex-col"
              >
                <div className="p-5 flex flex-col gap-5">
                  <button
                    onClick={() => setShowCreateForm(false)}
                    className="flex items-center gap-1 text-sm text-primary-400 hover:text-primary-300 transition-colors w-fit"
                  >
                    <ArrowLeft size={14} />
                    返回
                  </button>

                  <h2 className="text-lg font-bold text-surface-100">新建元数据</h2>

                  <div className="flex flex-col gap-2">
                    <label className="text-sm text-surface-300 font-medium">类型</label>
                    <div className="flex gap-2">
                      {FIELD_TYPE_OPTIONS.map((opt) => (
                        <button
                          key={opt.key}
                          onClick={() => setCreateType(opt.key)}
                          className={`flex-1 py-2 rounded-lg border text-sm font-medium transition-colors ${
                            createType === opt.key
                              ? 'bg-surface-800 border-primary-500 text-primary-300'
                              : 'bg-surface-800/40 border-surface-700/30 text-surface-300 hover:bg-surface-800/60'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <label className="text-sm text-surface-300 font-medium">名称</label>
                    <input
                      type="text"
                      value={createName}
                      onChange={(e) => setCreateName(e.target.value)}
                      placeholder="添加元数据名称"
                      className="w-full px-3 py-2.5 rounded-lg bg-surface-800/60 border border-surface-700/30 text-sm text-surface-200 placeholder:text-surface-600 outline-none focus:border-primary-500/50 transition-colors"
                    />
                    {createError && <p className="text-xs text-red-400">{createError}</p>}
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      onClick={() => setShowCreateForm(false)}
                      className="px-4 py-2 rounded-lg bg-surface-800 border border-surface-700/30 text-sm text-surface-300 hover:bg-surface-700/60 transition-colors"
                    >
                      取消
                    </button>
                    <button
                      onClick={handleSaveMetadata}
                      disabled={createSaving}
                      className="px-4 py-2 rounded-lg bg-primary-600 border border-primary-500/30 text-sm text-white hover:bg-primary-500 transition-colors shadow-lg shadow-primary-600/20 disabled:opacity-50"
                    >
                      {createSaving ? '保存中...' : '保存'}
                    </button>
                  </div>
                </div>
              </motion.div>
            </>
          )}
        </AnimatePresence>
      </div>

      {/* Bottom Bar */}
      <div className="px-6 pb-4">
        <AnimatePresence>
          {selectedCount > 0 && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 12 }}
              transition={{ duration: 0.2 }}
              className="flex items-center justify-center mb-4"
            >
              <div className="inline-flex items-center gap-1 px-4 py-2.5 rounded-xl bg-surface-900/80 border border-surface-700/30 shadow-2xl shadow-black/40 backdrop-blur-xl">
                <span className="flex items-center justify-center w-5 h-5 rounded-full bg-primary-600 text-white text-[10px] font-bold">
                  {selectedCount}
                </span>
                <span className="text-sm text-primary-300 font-medium mr-2">已选择</span>

                <button
                  onClick={() => handleBatchStatus('active')}
                  disabled={busy}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 disabled:opacity-40 transition-colors"
                >
                  <Play size={13} />
                  启用
                </button>
                <button
                  onClick={() => handleBatchStatus('disabled')}
                  disabled={busy}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 disabled:opacity-40 transition-colors"
                >
                  <Ban size={13} />
                  禁用
                </button>
                <button
                  onClick={openMetadataPanel}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 transition-colors"
                >
                  <ScrollText size={13} />
                  元数据
                </button>
                <button
                  onClick={handleBatchSummary}
                  disabled={busy}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 disabled:opacity-40 transition-colors"
                >
                  <Sparkles size={13} />
                  生成摘要
                </button>
                <button
                  onClick={() => handleBatchStatus('archived')}
                  disabled={busy}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 disabled:opacity-40 transition-colors"
                >
                  <Archive size={13} />
                  归档
                </button>
                <button
                  onClick={handleBatchDownload}
                  disabled={busy}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-surface-300 hover:text-surface-100 hover:bg-surface-800/60 disabled:opacity-40 transition-colors"
                >
                  <Download size={13} />
                  下载
                </button>
                <button
                  onClick={() => handleDelete(Array.from(selectedIds))}
                  disabled={busy}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm text-red-400 hover:text-red-300 hover:bg-red-500/10 disabled:opacity-40 transition-colors"
                >
                  <Trash2 size={13} />
                  删除
                </button>
                <div className="w-px h-5 bg-surface-700/30 mx-1" />
                <button
                  onClick={() => setSelectedIds(new Set())}
                  className="px-3 py-1.5 rounded-lg text-sm text-surface-400 hover:text-surface-200 transition-colors"
                >
                  取消
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        {/* Pagination */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <button
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              disabled={currentPage <= 1}
              className="w-8 h-8 flex items-center justify-center rounded-lg bg-surface-800/60 border border-surface-700/30 text-surface-400 hover:text-surface-200 hover:bg-surface-800/80 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronDown size={14} className="-rotate-90" />
            </button>
            <span className="text-sm text-surface-400">
              {currentPage} / {totalPages}
              <span className="text-surface-600 ml-2">共 {total} 条</span>
            </span>
            <button
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              disabled={currentPage >= totalPages}
              className="w-8 h-8 flex items-center justify-center rounded-lg bg-surface-800/60 border border-surface-700/30 text-surface-400 hover:text-surface-200 hover:bg-surface-800/80 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <ChevronDown size={14} className="rotate-90" />
            </button>
          </div>

          <div className="flex items-center gap-1">
            {[10, 25, 50].map((size) => (
              <button
                key={size}
                onClick={() => {
                  setPageSize(size);
                  setCurrentPage(1);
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

      {/* Right Metadata Panel */}
      <AnimatePresence>
        {showMetadataPanel && (
          <motion.div
            initial={{ opacity: 0, x: 40 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 40 }}
            transition={{ duration: 0.25, ease: 'easeOut' }}
            className="absolute right-4 top-4 bottom-4 w-[380px] bg-surface-900/95 backdrop-blur-xl border border-surface-700/30 rounded-xl shadow-2xl shadow-black/40 z-50 flex flex-col"
          >
            <div className="flex items-center justify-between px-5 pt-5 pb-3">
              <h2 className="text-lg font-bold text-surface-100">元数据</h2>
              <button
                onClick={closeMetadataPanel}
                className="p-1.5 rounded-md text-surface-500 hover:text-surface-300 hover:bg-surface-800/50 transition-colors"
              >
                <X size={16} />
              </button>
            </div>

            <p className="px-5 pb-4 text-sm text-surface-500 leading-relaxed">
              元数据是关于文档的数据，用于描述文档的属性。元数据可以帮助您更好地组织和管理文档。
            </p>

            <div className="px-5 pb-4">
              <button
                onClick={openCreateForm}
                className="flex items-center gap-2 px-4 py-2.5 rounded-lg bg-primary-600 border border-primary-500/30 text-sm text-white hover:bg-primary-500 transition-colors shadow-lg shadow-primary-600/20 w-full justify-center"
              >
                <Plus size={16} />
                添加元数据
              </button>
            </div>

            <div className="mx-5 h-px bg-surface-700/20 mb-2" />

            <div className="flex-1 overflow-auto px-5 pb-4">
              {metaLoading ? (
                <div className="flex items-center justify-center py-8 text-surface-500 text-sm">
                  加载中...
                </div>
              ) : metadataList.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-8 text-surface-600">
                  <SlidersHorizontal size={28} className="mb-2 opacity-30" />
                  <p className="text-sm">暂无元数据</p>
                </div>
              ) : (
                <div className="flex flex-col gap-1">
                  {metadataList.map((meta) => (
                    <div
                      key={meta.id}
                      className="flex items-center gap-3 px-3 py-3 rounded-lg hover:bg-surface-800/40 transition-colors"
                    >
                      <div className="flex items-center justify-center w-7 h-7 rounded-md bg-surface-800/60 border border-surface-700/20">
                        {FIELD_TYPE_ICON[meta.field_type] || (
                          <Type size={14} className="text-surface-400" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm text-surface-200 truncate">{meta.name}</span>
                          <span className="text-xs text-surface-500">{meta.field_type}</span>
                        </div>
                      </div>
                      <div className="text-xs text-surface-500 flex-shrink-0">
                        {meta.is_builtin ? '内置' : '自定义'}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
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
