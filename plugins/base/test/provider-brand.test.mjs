import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { providerBrand, providerInitial } from '../client/provider-brand.mjs';
import { providersForTool } from '../client/model-picker-state.mjs';
import { providerTemplates, templateProviderId } from '../shared/provider-templates.mjs';
const catalog = JSON.parse(readFileSync(new URL('../client/assets/provider-brands/catalog.json', import.meta.url)));
test('registered providers resolve local brand marks while custom routes retain initials', () => {
  assert.equal(providerBrand('deepseek'), 'deepseek');
  assert.equal(providerBrand('deepseek-account'), 'deepseek');
  assert.equal(providerBrand('deepseek-official', true), 'deepseek');
  assert.equal(providerBrand('claude'), 'anthropic');
  assert.equal(providerBrand('google-generative-ai'), 'google');
  assert.equal(providerBrand('my-gateway-proxy'), null);
  assert.equal(providerBrand('my-deepseek-proxy'), null);
  assert.equal(providerBrand('xiaomi'), 'xiaomimimo');
  assert.equal(providerBrand('xiaomi-token-plan-cn'), 'xiaomimimo');
  assert.equal(providerBrand('moonshotai'), 'kimi');
  assert.equal(providerBrand('minimax-cn'), 'minimax');
  assert.equal(providerBrand('qwen-token-plan'), 'qwen');
  assert.equal(providerBrand('zai'), 'zhipu');
  assert.equal(providerBrand('azure'), 'azure');
  assert.equal(providerBrand('amazon-bedrock'), 'amazon-bedrock');
  assert.equal(providerBrand('github-copilot'), 'github-copilot');
  assert.equal(providerBrand('huggingface'), 'huggingface');
  assert.equal(providerBrand('nvidia'), 'nvidia');
  assert.equal(providerBrand('cloudflare-workers-ai'), 'cloudflare');
  assert.equal(providerBrand('vercel-ai-gateway'), 'vercel');
  assert.equal(providerBrand('opencode-go'), 'opencode');
  assert.equal(providerBrand('meta'), 'meta');
  assert.equal(providerBrand('groq'), 'groq');
  assert.equal(providerBrand('together'), 'together');
  assert.equal(providerBrand('fireworks'), 'fireworks');
  assert.equal(providerBrand('baseten'), 'baseten');
  assert.equal(providerBrand('cerebras'), null);
  assert.equal(providerBrand('routergo'), 'routergo');
  assert.equal(providerBrand('routergo', true), 'routergo');
  assert.equal(providerBrand('RouterGo', true), null);
  assert.equal(providerBrand('deepseek', true), 'deepseek');
  assert.equal(providerBrand('my-gateway', true), null);
  assert.equal(providerInitial('RouterGo'), 'R');
  assert.equal(providerInitial('我的供应商'), '我');
  assert.equal(providerInitial('🚀 API'), '🚀');
  assert.match(catalog.xiaomi, /^data:image\/png;base64,iVBORw0KGgo/);
  const vendorOnly = new Set(['bailing', 'cohere', 'inception', 'liquid', 'perplexity', 'poolside', 'tencent']);
  for (const brand of Object.keys(catalog)) {
    if (brand === 'xiaomi') continue; // The company mark is used by the model vendor filter.
    assert.equal(providerBrand(brand), vendorOnly.has(brand) ? null : brand);
    if (brand === 'bailing') {
      assert.match(catalog[brand], /^data:image\/png;base64,iVBORw0KGgo/);
      continue;
    }
    assert.match(catalog[brand], /^data:image\/svg\+xml;base64,/);
    const svg = Buffer.from(catalog[brand].split(',')[1], 'base64').toString();
    assert.match(svg, /<svg/); assert.doesNotMatch(svg, /<script|<foreignObject|https?:\/\/(?!www\.w3\.org)/i);
  }
  assert.match(Buffer.from(catalog.deepseek.split(',')[1], 'base64').toString(), /#4D6BFE/);
});
test('custom route identity stays custom in both builtin and delegated supplier views', () => {
  const groups = [{ id: 'deepseek', name: 'My API', models: [{ id: 'model' }] }, { id: 'commander-codex', name: 'Codex', models: [{ id: 'opaque' }] }];
  const data = { providers: [{ id: 'deepseek', name: 'My API', declared: true, tools: ['deepseek', 'codex'] }], routes: [{ tool: 'codex', providerId: 'deepseek', providerName: 'My API', modelId: 'opaque', nativeModelId: 'model' }] };
  for (const tool of ['deepseek', 'codex']) assert.equal(providersForTool(groups, data, tool)[0].declared, true);
});

test('saved template routes resolve existing artwork by exact route identity', () => {
  for (const template of providerTemplates) {
    const route = templateProviderId(template.kind);
    assert.equal(providerBrand(route, true), template.brand);
    assert.equal(providerBrand(route.toUpperCase(), true), null);
    assert.equal(providerBrand(` ${route}`, true), null);
    if (template.brand) assert.ok(catalog[template.brand], template.brand);
  }
});
