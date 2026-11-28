import { useEffect, useRef } from 'react';
import { scrapMessage, unscrapMessage } from '../../services/chat';
import { useTranslation } from '../../i18n';
import InteractiveMessageText from '../../components/chat/InteractiveMessageText';
import { useToast } from '../../components/feedback';

export default function ChatLog({ messages, onScrapToggle, streamingText = '', interactive, onWordPress, onSentenceLongPress, onPressStart, onPressEndNoMenu }) {
  const { ko } = useTranslation();
  const toast = useToast();
  const bottomRef = useRef(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText]);

  async function handleScrapToggle(message) {
    try {
      if (message.is_scrapped) {
        await unscrapMessage(message.id);
      } else {
        await scrapMessage(message.id);
      }
      onScrapToggle?.();
    } catch {
      // Don't fail silently - the user thinks the message was saved otherwise.
      toast.show({
        tone: 'error',
        message: message.is_scrapped ? '저장 해제하지 못했어요.' : '메시지를 저장하지 못했어요.',
        action: { label: '다시 시도', onClick: () => handleScrapToggle(message) },
      });
    }
  }

  if ((!messages || messages.length === 0) && !streamingText) {
    return (
      <div className="chat-log-empty">
        <p>{ko('chat.startConversation')}</p>
        <p>{ko('chat.askQuestions')}</p>
      </div>
    );
  }

  return (
    <div className="chat-log">
      {messages.map((message) => (
        <div
          key={message.id || message.tempId}
          className={`chat-message ${message.role}${message.local ? ' error' : ''}`}
        >
          <div className="message-avatar">
            {message.role === 'user' ? 'U' : 'AI'}
          </div>
          <div className="message-content">
            <div className="message-text">
              {interactive && !message.local ? (
                <InteractiveMessageText
                  text={message.message}
                  onWordPress={onWordPress}
                  onLongPress={onSentenceLongPress}
                  onPressStart={onPressStart}
                  onPressEndNoMenu={onPressEndNoMenu}
                />
              ) : message.message}
            </div>
            {message.role === 'assistant' && message.id && (
              <button
                className={`scrap-button ${message.is_scrapped ? 'scrapped' : ''}`}
                onClick={() => handleScrapToggle(message)}
                title={message.is_scrapped ? ko('chat.removeBookmark') : ko('chat.bookmark')}
              >
                {message.is_scrapped ? '저장됨' : '저장'}
              </button>
            )}
          </div>
        </div>
      ))}

      {/* 실시간 스트리밍 응답 표시 */}
      {streamingText && (
        <div className="chat-message assistant streaming">
          <div className="message-avatar">AI</div>
          <div className="message-content">
            <div className="message-text">
              {streamingText}
              <span className="typing-cursor">|</span>
            </div>
          </div>
        </div>
      )}

      <div ref={bottomRef} />
    </div>
  );
}
