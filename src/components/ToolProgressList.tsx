import { motion } from 'framer-motion';
import { Check, Loader2, Wrench, X } from 'lucide-react';
import type { ToolProgress } from '../types';

interface ToolProgressListProps {
  /** 工具调用进度列表（按到达顺序） */
  items: ToolProgress[];
  /** 任务是否仍在执行（决定最后一个未完成项是否显示转圈） */
  active?: boolean;
}

/** 工具名的中文语义映射（未知工具原样展示，不做臆测） */
const TOOL_LABELS: Record<string, string> = {
  query_data: '查询数据',
  insert_data: '插入数据',
  update_data: '更新数据',
  delete_data: '删除数据',
  search_knowledge: '检索知识库',
  ask_user: '向你确认信息',
};

/**
 * 工具调用进度列表（§21.2）
 *
 * **它解决什么问题**：任务分支要多轮「模型 → 工具 → 模型」，实测经常跑几十秒。
 * 改造前后端是「跑完才说话」，用户全程只看到转圈，不知道系统在干什么、是不是卡死了。
 * 后端现在推送 `tool` 事件（start / end），前端按顺序累积成这个列表，
 * 实时显示「正在查询数据… → 查询数据 完成」。
 *
 * 同一工具被调用多次时**逐条展示**（不去重合并）——「查了 3 次」本身就是
 * 有价值的进度信息，合并掉反而看不出任务复杂度。
 */
export function ToolProgressList({ items, active = false }: ToolProgressListProps) {
  if (!items.length) return null;

  // 最后一项是否「进行中」：start 了但还没有对应的 end
  const lastIndex = items.length - 1;

  return (
    <div className="flex flex-col gap-1.5">
      {items.map((item, index) => {
        const isLast = index === lastIndex;
        const running = item.status === 'start' && isLast && active;
        const failed = item.status === 'end' && item.ok === false;
        const label = TOOL_LABELS[item.tool] ?? item.tool;

        return (
          <motion.div
            key={`${item.tool}-${index}`}
            initial={{ opacity: 0, x: -6 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.25 }}
            className="flex items-center gap-2 text-xs"
          >
            {/* 状态图标：执行中 / 失败 / 完成 */}
            <span className="flex-shrink-0">
              {running ? (
                <Loader2 size={12} className="text-primary-400 animate-spin" />
              ) : failed ? (
                <X size={12} className="text-rose-400" />
              ) : (
                <Check size={12} className="text-emerald-400/80" />
              )}
            </span>

            <Wrench size={11} className="text-surface-500 flex-shrink-0" />

            <span className={running ? 'text-surface-300' : 'text-surface-400'}>
              {label}
            </span>

            {/* 状态文案（仅对最新一条显示，避免历史条目太吵） */}
            {isLast && (
              <span className="text-[10px] text-surface-500">
                {running ? '执行中…' : failed ? '失败' : '完成'}
              </span>
            )}
          </motion.div>
        );
      })}
    </div>
  );
}
