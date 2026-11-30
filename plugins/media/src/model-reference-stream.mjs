import { createHash } from 'node:crypto';
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm';
import { mediaPromptSelection } from '../shared/model-reference.mjs';

function* message(text) {
  yield { type: 'block-start', index: 0, blockType: 'text' };
  yield { type: 'text-delta', index: 0, text };
  yield { type: 'block-end', index: 0, block: { type: 'text', text } };
  yield { type: 'finish', reason: { kind: 'stop' } };
}

/** Translate an explicit composer selection into the normal, permission-checked tool path. */
export function mountMediaReferenceStream(ctx) {
  ctx.on('llm/stream', async function* (request, next) {
    if (!isAgentLoopRequest(request) || request.purpose) { yield* next(); return; }
    const index = request.messages.findLastIndex(item => item.role === 'user' && item.source?.kind === 'user');
    if (index < 0) { yield* next(); return; }
    const user = request.messages[index];
    const projection = user.content.filter(block => block.type === 'text').map(block => block.text).join('\n');
    if (!projection.includes('@[benchgo-media:')) { yield* next(); return; }
    // File handles are projected into text before the request reaches this layer.
    const session = ctx.get('agents')?.requireInitiator()?.session;
    const original = session?.snapshotEvents().findLast(event => event.type === 'user/message' && event.data.id === user.id)?.data;
    const content = original?.content ?? user.content;
    const text = content.filter(block => block.type === 'text').map(block => block.text).join('\n');
    const { references, prompt } = mediaPromptSelection(text);
    if (!references.length) { yield* next(); return; }
    const after = request.messages.slice(index + 1);
    const lastAssistant = after.findLast(item => item.role === 'assistant');
    const callId = 'bg_media_' + createHash('sha256').update(String(user.id)).digest('hex').slice(0, 24);
    if (lastAssistant?.content.some(block => block.type === 'tool-call' && block.id === callId)) {
      const result = after.find(item => item.role === 'tool' && item.toolCallId === callId);
      if (!result) {
        yield* message('原媒体请求还没有可核对的结果，请查看该请求的工具记录。');
      } else if (result.isError) {
        const detail = result.content.find(block => block.type === 'text')?.text;
        yield* message(detail || '媒体生成失败，请查看工具结果。');
      } else {
        // A queued video already has a receipt. Do not submit another job.
        const suffix = references[0].kind === 'video' ? '，进度和产物见工具结果' : '，产物见下方';
        yield* message('已处理媒体生成请求' + suffix + '。');
      }
      return;
    }
    if (lastAssistant) { yield* next(); return; }
    if (references.length !== 1 || !prompt.split('\n').some(line => line.trim() && !/^\s*>/u.test(line))) {
      yield* message(references.length !== 1 ? '每条生成消息请选择一个媒体模型。' : '请补充要生成的内容。');
      return;
    }
    const { kind, providerId, modelId } = references[0];
    const name = 'generate_' + kind;
    if (!request.tools?.some(tool => tool.name === name)) {
      yield* message('当前会话未开放此媒体生成工具。');
      return;
    }
    const attachments = content.filter(block => block.type === 'image' || block.type === 'file');
    const images = attachments.filter(block => block.type === 'image' || /\.(png|jpe?g|webp)$/iu.test(block.attachment.name));
    if (attachments.length && (images.length !== attachments.length || kind === 'audio')) {
      yield* message('所选媒体生成方式不支持本次附带的文件。');
      return;
    }
    const args = { prompt, providerId, model: modelId };
    if (images.length) {
      args.references = images.map(block => block.attachment.attachmentId);
      if (kind === 'image') args.operation = 'edit';
    }
    yield { type: 'block-start', index: 0, blockType: 'tool-call' };
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name, arguments: JSON.stringify(args) } };
    yield { type: 'finish', reason: { kind: 'tool-calls' } };
  }, { prepend: true });
}
