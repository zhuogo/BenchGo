import React from 'react';
import { ResourceState } from './resource-state.jsx';

export function ChatNotice({ message, children, noticeKey, alert = true, tone }) {
  return <article className="ba-chat-message" data-role="assistant" data-chat-key={noticeKey}>
    <div className="ba-chat-body"><div className="ba-chat-content ba-chat-notice" data-tone={tone}>
      {message && <p role={alert ? 'alert' : undefined}>{message}</p>}
      {children}
    </div></div>
  </article>;
}

export function ChatConnectionState({ message, description, onRetry, retryLabel = '重新连接' }) {
  return <div className="ba-resource-initial ba-chat-unavailable">
    <ResourceState kind="error" title={message} description={description} actionLabel={retryLabel} onAction={onRetry} />
  </div>;
}
