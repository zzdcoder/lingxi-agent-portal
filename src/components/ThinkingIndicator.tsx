import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { BrainCircuit, ChevronDown, ChevronRight } from 'lucide-react';

interface ThinkingIndicatorProps {
  /** 思考过程全文（逐帧累积） */
  thinkingContent?: string;
  /** 是否仍在思考中（决定标题文案与动效） */
  active?: boolean;
  /** 受控折叠态（缺省时组件内部自管，用于刷新历史等只读场景） */
  collapsed?: boolean;
  /** 折叠态变更回调（上层持久化到消息上时传入） */
  onToggle?: (collapsed: boolean) => void;
}

/**
 * 思考过程展示面板（§21.3）
 *
 * **为什么做成可折叠的**：思考过程动辄上千字（实测 Qwen3 单轮 2k~8k 字），
 * 若默认铺开展示会把正式回答挤到屏幕之外，用户滑半天才看到答案。
 * 折叠态只留一行标题，展开后看推理细节 —— 想看的人看得到，不想看的人不被打扰。

 * **自动滚动**：思考过程中内容持续增长，滚动条固定在底部才能跟上最新推理。
 * 只在该面板内部滚动（`overflow-y-auto` + 限高），不影响主页面滚动位置。
 */
export function ThinkingIndicator({
  thinkingContent,
  active = false,
  collapsed,
  onToggle,
}: ThinkingIndicatorProps) {
  // 受控 / 非受控双模式：上层传 collapsed 就受控，否则组件自管
  const [innerCollapsed, setInnerCollapsed] = useState(false);
  const isCollapsed = collapsed ?? innerCollapsed;
  const setCollapsed = (next: boolean) => {
    setInnerCollapsed(next);
    onToggle?.(next);
  };

  const scrollRef = useRef<HTMLDivElement>(null);

  // 新内容到达时把滚动条贴到底部（仅在展开态做，折叠时无意义）
  useEffect(() => {
    if (isCollapsed || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [thinkingContent, isCollapsed]);

  const hasContent = Boolean(thinkingContent);

  return (
    <div className="flex flex-col gap-2">
      {/* 标题行：点击切换折叠。思考中显示脉动圆点，结束后显示静态图标 */}
      <button
        type="button"
        onClick={() => setCollapsed(!isCollapsed)}
        className="flex items-center gap-2 text-amber-400/80 transition-colors hover:text-amber-300 w-fit"
        aria-expanded={!isCollapsed}
      >
        {/* 折叠箭头 */}
        <motion.span
          animate={{ rotate: isCollapsed ? 0 : 0 }}
          className="flex items-center"
        >
          {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        </motion.span>

        <motion.div
          animate={active ? { rotate: [0, 10, -10, 0] } : { rotate: 0 }}
          transition={active ? { duration: 2, repeat: Infinity, ease: 'easeInOut' } : { duration: 0.2 }}
        >
          <BrainCircuit size={15} />
        </motion.div>

        <span className="text-xs font-medium tracking-wide uppercase">
          {active ? '深度思考中' : '思考过程'}
        </span>

        {/* 思考中的三个跳动圆点 */}
        {active && (
          <div className="flex items-center gap-1 ml-1">
            {[0, 1, 2].map((i) => (
              <motion.div
                key={i}
                className="w-1 h-1 rounded-full bg-amber-400/60"
                animate={{ opacity: [0.3, 1, 0.3], scale: [0.8, 1.2, 0.8] }}
                transition={{ duration: 1.4, repeat: Infinity, delay: i * 0.2 }}
              />
            ))}
          </div>
        )}

        {/* 折叠态给一个字数提示，让用户知道「里面有多少东西」 */}
        {isCollapsed && hasContent && (
          <span className="text-[10px] text-surface-500 ml-1">
            {thinkingContent!.length} 字
          </span>
        )}
      </button>

      {/* 思考内容区：展开时渲染，限高 + 内部滚动 */}
      <AnimatePresence initial={false}>
        {!isCollapsed && hasContent && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden"
          >
            <div className="pl-4 border-l-2 border-amber-500/20">
              <div
                ref={scrollRef}
                className="max-h-56 overflow-y-auto overscroll-contain pr-1"
              >
                <pre className="text-[12px] leading-relaxed text-surface-500 font-mono whitespace-pre-wrap">
                  {thinkingContent}
                </pre>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
