import { useRef, useEffect } from 'react';
import { AnimatePresence } from 'framer-motion';
import type { ApprovalDecision, Message } from '../types';
import { MessageBubble } from './MessageBubble';
import type { ApprovalDecisionResult } from './ApprovalCard';

interface MessageListProps {
  messages: Message[];
  /**
   * 审批决策提交成功回调（§20 F3.2）
   * 逐层透传到 ApprovalCard，由 useChat 启动任务结果轮询兜底。
   */
  onApprovalDecided?: (
    messageId: string,
    approvalId: string,
    decision: ApprovalDecision,
    result?: ApprovalDecisionResult,
  ) => void;
  /**
   * 思考面板折叠态切换回调（§21.3）
   * 逐层透传到 ThinkingIndicator，折叠态由 useChat 持久化在消息上。
   */
  onToggleThinking?: (messageId: string, collapsed: boolean) => void;
}

export function MessageList({ messages, onApprovalDecided, onToggleThinking }: MessageListProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  return (
    <div
      ref={scrollRef}
      className="flex-1 overflow-y-auto px-4 py-5 space-y-4 scroll-smooth"
    >
      <AnimatePresence mode="popLayout">
        {messages.map((message, index) => (
          <MessageBubble
            key={message.id}
            message={message}
            index={index}
            onApprovalDecided={onApprovalDecided}
            onToggleThinking={onToggleThinking}
          />
        ))}
      </AnimatePresence>
      <div ref={bottomRef} />
    </div>
  );
}
