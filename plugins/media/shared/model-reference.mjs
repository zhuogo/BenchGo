const kinds = new Set(['image', 'video', 'audio']);
export const mediaReferenceSource = 'benchgo-media-model';

export function encodeMediaModel({ kind, providerId, modelId, label }) {
  return encodeURIComponent(JSON.stringify([kind, providerId, modelId, label]));
}

export function decodeMediaModel(ref) {
  if (typeof ref !== 'string' || ref.length > 12000) return undefined;
  try {
    const tuple = JSON.parse(decodeURIComponent(ref));
    if (!Array.isArray(tuple) || tuple.length !== 4) return undefined;
    const [kind, providerId, modelId, label] = tuple;
    if (kinds.has(kind) && [providerId, modelId, label].every(value => typeof value === 'string' && value.length > 0)) {
      return { kind, providerId, modelId, label };
    }
  } catch {
    return undefined;
  }
}

export const mediaReferenceText = ref => '@[benchgo-media:' + ref + ']';

export const mediaReferencePattern = () => /@\[benchgo-media:([^\]\s]+)\]/gu;

export function mediaPromptSelection(text) {
  const references = [];
  const prompt = text.split('\n').map(line => /^\s*>/u.test(line) ? line
    : line.replace(mediaReferencePattern(), (token, ref) => {
      const model = decodeMediaModel(ref);
      if (!model) return token;
      references.push(model);
      return '';
    })).join('\n').trim();
  return { references, prompt };
}
