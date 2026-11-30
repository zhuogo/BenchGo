export function voiceErrorMessage(error, timeoutMessage, fallback = '语音操作失败，请重试') {
  const detail = typeof error === 'string' ? error : error?.message;
  const message = typeof detail === 'string' ? detail.trim() : '';
  if (error?.name === 'TimeoutError' || /^(?:the operation was aborted due to timeout|signal (?:timed out|time ?out))\.?$/i.test(message || '')) {
    return timeoutMessage;
  }
  return message || fallback;
}
