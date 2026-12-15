import {
  useState,
  useRef,
  useEffect,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
} from 'react';
import { motion } from 'framer-motion';
import { ArrowUp, Loader2, Paperclip, Mic, Square, X } from 'lucide-react';
import {
  IMAGE_ATTACHMENT_ACCEPT,
  IMAGE_MAX_BYTES,
  IMAGE_MAX_PER_MESSAGE,
  isImageFile,
} from '../utils/image';

const MAX_ATTACHMENTS = 10;
const DEFAULT_FILE_HINT = `支持 PDF、Word(.docx)、Excel(.xlsx)、CSV、Markdown、SQL、TXT 等文档及 JPG/PNG/WebP 图片，单张图片不超过 ${formatFileSize(IMAGE_MAX_BYTES)}，单条消息最多 ${IMAGE_MAX_PER_MESSAGE} 张图片、${MAX_ATTACHMENTS} 个附件`;
const DOCUMENT_ATTACHMENT_ACCEPT = [
  '.pdf',
  '.docx',
  '.xlsx',
  '.csv',
  '.txt',
  '.md',
  '.markdown',
  '.sql',
  '.json',
  '.ipynb',
  '.java',
  '.js',
  '.ts',
  '.tsx',
  '.jsx',
  '.py',
  '.xml',
  '.html',
  '.htm',
  '.yml',
  '.yaml',
  '.log',
  '.properties',
].join(',');
const DOCUMENT_ATTACHMENT_EXTENSIONS = new Set([
  'pdf',
  'docx',
  'xlsx',
  'csv',
  'tsv',
  'txt',
  'text',
  'md',
  'markdown',
  'sql',
  'json',
  'ipynb',
  'java',
  'js',
  'ts',
  'tsx',
  'jsx',
  'py',
  'xml',
  'html',
  'htm',
  'yml',
  'yaml',
  'log',
  'properties',
]);
// 旧版二进制 Office 格式后端解析层明确拒绝，提前在客户端拦截并给出转换提示
const LEGACY_ATTACHMENT_EXTENSIONS = new Set(['doc', 'xls', 'ppt', 'dot', 'xlt']);

interface ChatInputProps {
  onSend: (message: string, files: File[]) => Promise<void>;
  onStop?: () => void;
  isLoading: boolean;
}

export function ChatInput({ onSend, onStop, isLoading }: ChatInputProps) {
  const [input, setInput] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
  const [fileHint, setFileHint] = useState(DEFAULT_FILE_HINT);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const canSend = Boolean(input.trim() || selectedFiles.length > 0);
  const isBusy = isLoading || isSubmitting;

  const handleSubmit = async () => {
    if (!canSend || isBusy) return;

    const supportedFiles = selectedFiles.filter(isSupportedAttachment);
    if (supportedFiles.length !== selectedFiles.length) {
      setSelectedFiles(supportedFiles);
      setFileHint('不支持的文件已忽略，请确认后重新发送');
      return;
    }

    if (supportedFiles.length > MAX_ATTACHMENTS) {
      setSelectedFiles(supportedFiles.slice(0, MAX_ATTACHMENTS));
      setFileHint(`最多添加 ${MAX_ATTACHMENTS} 个附件`);
      return;
    }

    const imageFiles = supportedFiles.filter(isImageFile);
    if (imageFiles.length > IMAGE_MAX_PER_MESSAGE) {
      setFileHint(`单条消息最多 ${IMAGE_MAX_PER_MESSAGE} 张图片`);
      return;
    }
    if (imageFiles.some(file => file.size > IMAGE_MAX_BYTES)) {
      setFileHint(`单张图片不能超过 ${formatFileSize(IMAGE_MAX_BYTES)}`);
      return;
    }

    setIsSubmitting(true);
    setFileHint(imageFiles.length > 0 ? '正在压缩并上传图片…' : '正在上传附件…');
    try {
      await onSend(input.trim(), supportedFiles);
      setInput('');
      setSelectedFiles([]);
      setFileHint(DEFAULT_FILE_HINT);
      if (fileInputRef.current) fileInputRef.current.value = '';
      if (textareaRef.current) textareaRef.current.style.height = 'auto';
    } catch {
      // useChat 已在消息区展示具体错误；这里保留草稿，便于用户直接重试。
      setFileHint('发送失败，文字和附件已保留，请重试');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const appendFiles = (files: File[]) => {
    if (files.length === 0 || isBusy) return;

    const nextFiles: File[] = [];
    let attachmentCount = selectedFiles.length;
    let imageCount = selectedFiles.filter(isImageFile).length;
    const flags = {
      hasUnsupportedFiles: false,
      hasLegacyFiles: false,
      hasOversizedImages: false,
      hitImageLimit: false,
      hitAttachmentLimit: false,
    };

    for (const file of files) {
      const isImage = isImageFile(file);
      if (!isImage && isLegacyAttachment(file)) {
        flags.hasLegacyFiles = true;
        continue;
      }
      if (!isImage && !isSupportedDocumentAttachment(file)) {
        flags.hasUnsupportedFiles = true;
        continue;
      }
      if (isImage && file.size > IMAGE_MAX_BYTES) {
        flags.hasOversizedImages = true;
        continue;
      }
      if (attachmentCount >= MAX_ATTACHMENTS) {
        flags.hitAttachmentLimit = true;
        continue;
      }
      if (isImage && imageCount >= IMAGE_MAX_PER_MESSAGE) {
        flags.hitImageLimit = true;
        continue;
      }

      nextFiles.push(file);
      attachmentCount += 1;
      if (isImage) imageCount += 1;
    }

    if (nextFiles.length > 0) {
      setSelectedFiles(prev => [...prev, ...nextFiles]);
    }
    setFileHint(buildFileHint(flags));
  };

  const handleOpenFilePicker = () => {
    if (isBusy) return;
    if (selectedFiles.length >= MAX_ATTACHMENTS) {
      setFileHint(`最多添加 ${MAX_ATTACHMENTS} 个附件`);
      return;
    }

    fileInputRef.current?.click();
  };

  const handleFileSelect = (event: ChangeEvent<HTMLInputElement>) => {
    appendFiles(Array.from(event.target.files || []));
    event.target.value = '';
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (isBusy) return;
    event.dataTransfer.dropEffect = 'copy';
    setIsDragging(true);
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragging(false);
    }
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setIsDragging(false);
    if (!isBusy) appendFiles(Array.from(event.dataTransfer.files));
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData.items)
      .filter(item => item.kind === 'file')
      .map(item => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (files.length === 0) return;

    event.preventDefault();
    appendFiles(files);
  };

  const handleRemoveFile = (index: number) => {
    if (isBusy) return;
    setSelectedFiles(prev => prev.filter((_, currentIndex) => currentIndex !== index));
    setFileHint(DEFAULT_FILE_HINT);
  };

  useEffect(() => {
    const el = textareaRef.current;
    if (el) {
      el.style.height = 'auto';
      el.style.height = Math.min(el.scrollHeight, 200) + 'px';
    }
  }, [input]);

  return (
    <div className="px-4 pb-6 pt-2">
      <div className="max-w-3xl mx-auto">
        <input
          ref={fileInputRef}
          type="file"
          accept={`${DOCUMENT_ATTACHMENT_ACCEPT},${IMAGE_ATTACHMENT_ACCEPT}`}
          multiple
          className="hidden"
          onChange={handleFileSelect}
          disabled={isBusy}
        />

        <motion.div
          className={`relative glass-panel rounded-2xl input-glow transition-shadow duration-300 ${
            isDragging ? 'ring-2 ring-primary-500/60' : ''
          }`}
          initial={{ y: 20, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <div className="flex items-center gap-1 px-4 pt-3">
            <motion.button
              type="button"
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              className="p-1.5 rounded-lg text-surface-500 hover:text-surface-300 hover:bg-surface-700/30 transition-colors"
              title="添加文档或图片附件"
              onClick={handleOpenFilePicker}
              disabled={isBusy}
            >
              <Paperclip size={16} />
            </motion.button>
            <motion.button
              type="button"
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              className="p-1.5 rounded-lg text-surface-500 hover:text-surface-300 hover:bg-surface-700/30 transition-colors"
              title="语音输入"
              disabled
            >
              <Mic size={16} />
            </motion.button>
          </div>

          <p className="px-4 pt-2 text-xs text-surface-500">
            {fileHint}
          </p>

          {selectedFiles.length > 0 && (
            <div className="px-4 pt-3 flex flex-wrap gap-2">
              {selectedFiles.map((file, index) => {
                const key = `${file.name}-${file.size}-${file.lastModified}-${index}`;
                if (isImageFile(file)) {
                  return (
                    <ImageAttachmentPreview
                      key={key}
                      file={file}
                      uploading={isSubmitting}
                      disabled={isBusy}
                      onRemove={() => handleRemoveFile(index)}
                    />
                  );
                }

                return (
                  <div
                    key={key}
                    className="flex items-center gap-2 rounded-xl border border-surface-700/60 bg-surface-800/60 px-3 py-2 text-xs text-surface-200"
                  >
                    <Paperclip size={12} className="text-primary-300" />
                    <div className="min-w-0">
                      <p className="truncate max-w-44">{file.name}</p>
                      <p className="text-surface-500">{formatFileSize(file.size)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleRemoveFile(index)}
                      disabled={isBusy}
                      className="rounded-md p-0.5 text-surface-500 hover:text-surface-200 disabled:opacity-40"
                      aria-label={`移除附件 ${file.name}`}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex items-end gap-2 px-3 pb-3 pt-1">
            <textarea
              ref={textareaRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder="输入消息或添加文档/图片，按 Enter 发送，Shift + Enter 换行..."
              rows={1}
              disabled={isBusy}
              className="flex-1 bg-transparent border-0 outline-none resize-none text-surface-100 placeholder:text-surface-600 text-[15px] leading-relaxed py-2.5 px-2 max-h-[200px] disabled:opacity-60"
            />
            <motion.button
              type="button"
              onClick={isLoading ? onStop : () => void handleSubmit()}
              disabled={!isLoading && (isSubmitting || !canSend)}
              whileHover={{ scale: 1.05 }}
              whileTap={{ scale: 0.95 }}
              className={`flex-shrink-0 w-9 h-9 rounded-xl flex items-center justify-center transition-all duration-300 ${
                isLoading
                  ? 'bg-red-500/20 hover:bg-red-500/30 text-red-400 border border-red-500/30'
                  : canSend && !isSubmitting
                    ? 'bg-primary-600 hover:bg-primary-500 shadow-lg shadow-primary-600/25 text-white'
                    : 'bg-surface-700/50 text-surface-500 cursor-not-allowed'
              }`}
            >
              {isLoading ? (
                <Square size={14} fill="currentColor" />
              ) : isSubmitting ? (
                <Loader2 size={16} className="animate-spin" />
              ) : (
                <ArrowUp size={18} strokeWidth={2.5} />
              )}
            </motion.button>
          </div>
        </motion.div>

        <p className="text-center text-[11px] text-surface-600 mt-2.5">
          AI 生成的内容可能存在不准确之处，请仔细核实重要信息
        </p>
      </div>
    </div>
  );
}

function formatFileSize(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function isSupportedDocumentAttachment(file: File): boolean {
  const extension = file.name.split('.').pop()?.toLowerCase();
  return Boolean(extension && DOCUMENT_ATTACHMENT_EXTENSIONS.has(extension));
}

function isLegacyAttachment(file: File): boolean {
  const extension = file.name.split('.').pop()?.toLowerCase();
  return Boolean(extension && LEGACY_ATTACHMENT_EXTENSIONS.has(extension));
}

function isSupportedAttachment(file: File): boolean {
  return isImageFile(file) || isSupportedDocumentAttachment(file);
}

interface FileHintFlags {
  hasUnsupportedFiles: boolean;
  hasLegacyFiles: boolean;
  hasOversizedImages: boolean;
  hitImageLimit: boolean;
  hitAttachmentLimit: boolean;
}

function buildFileHint(flags: FileHintFlags): string {
  const hints: string[] = [];
  if (flags.hasLegacyFiles) hints.push('暂不支持旧版 .doc/.xls/.ppt，请另存为 .docx/.xlsx 后上传');
  if (flags.hasUnsupportedFiles) hints.push('不支持的文件已忽略');
  if (flags.hasOversizedImages) hints.push(`单张图片不能超过 ${formatFileSize(IMAGE_MAX_BYTES)}`);
  if (flags.hitImageLimit) hints.push(`单条消息最多 ${IMAGE_MAX_PER_MESSAGE} 张图片`);
  if (flags.hitAttachmentLimit) hints.push(`最多添加 ${MAX_ATTACHMENTS} 个附件`);
  return hints.length > 0 ? hints.join('；') : DEFAULT_FILE_HINT;
}

interface ImageAttachmentPreviewProps {
  file: File;
  uploading: boolean;
  disabled: boolean;
  onRemove: () => void;
}

function ImageAttachmentPreview({ file, uploading, disabled, onRemove }: ImageAttachmentPreviewProps) {
  const [previewUrl, setPreviewUrl] = useState('');

  useEffect(() => {
    const objectUrl = URL.createObjectURL(file);
    setPreviewUrl(objectUrl);
    return () => URL.revokeObjectURL(objectUrl);
  }, [file]);

  return (
    <div className="flex items-center gap-2 rounded-xl border border-surface-700/60 bg-surface-800/60 p-2 text-xs text-surface-200">
      <div className="relative h-20 w-20 flex-shrink-0 overflow-hidden rounded-lg bg-surface-900/60">
        {previewUrl && (
          <img src={previewUrl} alt={file.name} className="h-full w-full object-cover" />
        )}
        {uploading && (
          <div className="absolute inset-0 flex items-center justify-center bg-surface-950/70">
            <Loader2 size={18} className="animate-spin text-primary-300" />
          </div>
        )}
      </div>
      <div className="min-w-0 max-w-36">
        <p className="truncate">{file.name}</p>
        <p className="mt-1 text-surface-500">{uploading ? '压缩上传中…' : formatFileSize(file.size)}</p>
        <button
          type="button"
          onClick={onRemove}
          disabled={disabled}
          className="mt-2 inline-flex items-center gap-1 rounded-md p-0.5 text-surface-500 hover:text-surface-200 disabled:opacity-40"
          aria-label={`移除图片 ${file.name}`}
        >
          <X size={12} />
          移除
        </button>
      </div>
    </div>
  );
}
