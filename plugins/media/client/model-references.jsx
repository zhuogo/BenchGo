import React from 'react';
import { UIIcon } from '../../base/client/iconsax.jsx';
import { createModelCatalogLoader, pickerCatalog } from '../../base/client/model-catalog.mjs';
import { decodeMediaModel, encodeMediaModel, mediaReferencePattern, mediaReferenceSource, mediaReferenceText } from '../shared/model-reference.mjs';

const kinds = {
  image: { label: '图片', icon: 'picture' },
  video: { label: '视频', icon: 'imagegen' },
  audio: { label: '音频', icon: 'volume' },
};

let activeCatalog;

export function refreshMediaModelReferences() {
  if (!activeCatalog) return;
  activeCatalog.invalidate();
  void activeCatalog.load().catch(() => {});
}

function MediaModelChip({ node }) {
  const { kind, label } = node.data;
  return <span className="bg-media-model-reference"><UIIcon name={kinds[kind].icon} size={13} />{label}</span>;
}

export function mountMediaModelReferences(ctx) {
  ctx.inject(['inputTriggers'], scope => {
    scope.effect(() => {
      const lifetime = new AbortController();
      const catalog = createModelCatalogLoader(async url => {
        const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(25_000)]);
        const response = await fetch(url, { signal, credentials: 'same-origin' });
        if (!response.ok) throw new Error('暂时无法读取媒体模型');
        const { models } = await response.json();
        if (!Array.isArray(models)) throw new Error('媒体模型目录响应格式有误');
        return models;
      }, { ttl: 10_000, scope: () => new URL('api/benchgo/media/models', document.baseURI).href });
      const unsubscribe = pickerCatalog.subscribe(catalog.invalidate);
      const unregister = scope.inputTriggers.registerSource({
        name: mediaReferenceSource, trigger: '@', order: 10, showGroupTitle: false,
        async candidates(_session, { query, quoted, signal }) {
          if (quoted) return [];
          signal.throwIfAborted();
          const models = await catalog.load();
          signal.throwIfAborted();
          const search = query.toLowerCase();
          return models.flatMap(model => {
            const kind = kinds[model.kind];
            if (!kind || ![model.modelId, model.label, model.providerId, model.providerName, kind.label].some(text => text?.toLowerCase().includes(search))) return [];
            const value = encodeMediaModel(model);
            return [{
              name: model.label,
              value,
              description: model.providerName || undefined,
              section: '媒体生成模型',
              icon: ({ size }) => <UIIcon name={kind.icon} size={size} />,
            }];
          });
        },
        onPick({ candidate }) {
          const model = decodeMediaModel(candidate.value);
          if (!model) return undefined;
          return { insert: { source: mediaReferenceSource, ref: candidate.value, label: model.label, clipboardText: mediaReferenceText(candidate.value) } };
        },
        codec: {
          clipboardText: mediaReferenceText,
          async serialize(ref) {
            if (!decodeMediaModel(ref)) throw new Error('媒体模型引用无效，请重新选择');
            return mediaReferenceText(ref);
          },
        },
      });
      activeCatalog = catalog;
      void catalog.load().catch(() => {});
      return () => {
        unregister();
        unsubscribe();
        lifetime.abort();
        if (activeCatalog === catalog) activeCatalog = undefined;
      };
    });
  });
  ctx.effect(() => ctx.uiConversation.userText.register({
    id: mediaReferenceSource,
    order: 0,
    match(text, from) {
      const pattern = mediaReferencePattern();
      pattern.lastIndex = from;
      for (const match of text.matchAll(pattern)) {
        const model = decodeMediaModel(match[1]);
        if (model) return { id: mediaReferenceSource, start: match.index, end: match.index + match[0].length, data: model };
      }
    },
  }));
  ctx.effect(() => ctx.slots.inject('conversation.user.text.node', () => ctx.slots.register({
    name: 'conversation.user.text.node', key: mediaReferenceSource,
  }, MediaModelChip)));
}
