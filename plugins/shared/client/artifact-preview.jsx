import { Tooltip, IconCodeOutlineRegular, IconInspectOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BINARY_LIMIT, TEXT_LIMIT, decodeText, fileUrl, frameDocument, previewKind, readPreview } from './preview-model.mjs';
import { CustomSelect } from './custom-select.jsx';
import { Button } from './ui/button.jsx';
import { Loading } from './ui/loading.jsx';
import { FileSaveButton } from './file-save-button.jsx';
import { UIIcon } from '../../base/client/iconsax.jsx';
import css from './artifact-preview.css';

const asset = name => new URL(`api/benchgo/preview-assets/${name}.js`, document.baseURI).href;
const load = name => import(/* @vite-ignore */ asset(name));
const textKinds = ['text', 'markdown', 'json', 'html'];
function usePreviewScheme(frame) {
  const [scheme, setScheme] = useState('light');
  useLayoutEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const read = () => {
      if (!frame.current) return;
      const style = getComputedStyle(frame.current), rgb = style.backgroundColor.match(/^rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)/);
      const dark = rgb ? Number(rgb[1]) * .2126 + Number(rgb[2]) * .7152 + Number(rgb[3]) * .0722 < 128 : style.colorScheme === 'dark' || (style.colorScheme.includes('dark') && media.matches);
      setScheme(dark ? 'dark' : 'light');
    };
    const observer = new MutationObserver(read);
    for (let node = frame.current?.parentElement; node; node = node.parentElement) observer.observe(node, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-ds-dark-theme'] });
    read(); media.addEventListener('change', read);
    return () => { observer.disconnect(); media.removeEventListener('change', read); };
  }, []);
  return scheme;
}
function Frame({ html, title }) {
  const frame = useRef(null), scheme = usePreviewScheme(frame);
  return <iframe ref={frame} className="bg-preview-frame" title={title} sandbox="" referrerPolicy="no-referrer" srcDoc={frameDocument(html, scheme)} />;
}

function PreviewState({ title, description, loading = false, error = false, onRetry }) {
  if (loading) return <Loading className="bg-preview-state" label={title} />;
  return <div className="bg-preview-state" role={error ? 'alert' : 'status'} aria-busy={loading}>
    <span className="bg-preview-state-icon" aria-hidden="true"><UIIcon name={error ? 'close' : 'box'} size={24} /></span>
    <strong>{title}</strong>{description && <p>{description}</p>}{onRetry && <Button variant="outline" onClick={onRetry}>重试</Button>}
  </div>;
}

function JsonNode({ name, value, depth = 0 }) {
  const [open, setOpen] = useState(depth === 0), [count, setCount] = useState(50);
  if (value === null || typeof value !== 'object') return <div className="bg-json-value"><strong>{name}</strong>: {JSON.stringify(value)}</div>;
  const keys = Object.keys(value);
  return <div className="bg-json-node"><button type="button" aria-expanded={open} onClick={() => setOpen(v => !v)}><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true" style={{ transform: open ? 'rotate(90deg)' : undefined, verticalAlign: 'middle' }}><path d="m9 5 7 7-7 7" /></svg> {name} <span>{Array.isArray(value) ? `[${keys.length}]` : `{${keys.length}}`}</span></button>
    {open && (depth >= 30 ? <p>层级较深，请切换原文查看。</p> : <div>{keys.slice(0, count).map(key => <JsonNode key={key} name={key} value={value[key]} depth={depth + 1} />)}{count < keys.length && <button type="button" onClick={() => setCount(n => n + 50)}>再显示 50 项</button>}</div>)}
  </div>;
}
function Pdf({ bytes, onRetry }) {
  const [doc, setDoc] = useState(null), [page, setPage] = useState(1), [zoom, setZoom] = useState(1), [error, setError] = useState(''), [busy, setBusy] = useState(true);
  const canvas = useRef(null), holder = useRef(null);
  useEffect(() => {
    let disposed = false, task;
    load('pdf').then(module => { if (disposed) return; task = module.load(bytes.slice(), asset('pdf-worker')); return task.promise; }).then(value => { if (!disposed && value) { setDoc(value); setBusy(false); } }).catch(cause => { if (!disposed) { setError(cause.message); setBusy(false); } });
    return () => { disposed = true; void task?.destroy(); };
  }, [bytes]);
  useEffect(() => {
    if (!doc) return;
    let disposed = false, task;
    setBusy(true); setError('');
    doc.getPage(page).then(value => {
      if (disposed) return;
      const width = Math.max(240, (holder.current?.clientWidth || 800) - 32), base = value.getViewport({ scale: 1 });
      const scale = Math.min(2, width / base.width) * zoom, ratio = Math.min(2, window.devicePixelRatio || 1), viewport = value.getViewport({ scale: scale * ratio });
      const node = canvas.current; node.width = viewport.width; node.height = viewport.height; node.style.width = `${viewport.width / ratio}px`; node.style.height = `${viewport.height / ratio}px`;
      task = value.render({ canvasContext: node.getContext('2d'), viewport }); return task.promise;
    }).then(() => { if (!disposed) setBusy(false); }).catch(cause => { if (!disposed) { setError(cause.message); setBusy(false); } });
    return () => { disposed = true; task?.cancel(); };
  }, [doc, page, zoom]);
  return <div className="bg-pdf" ref={holder}><div className="bg-preview-tools"><button type="button" disabled={!doc || page <= 1} onClick={() => setPage(p => p - 1)}>上一页</button><span>{page} / {doc?.numPages || '—'}</span><button type="button" disabled={!doc || page >= doc.numPages} onClick={() => setPage(p => p + 1)}>下一页</button><label>缩放 <CustomSelect aria-label={'\u7f29\u653e'} value={String(zoom)} onChange={value => setZoom(Number(value))} options={[{ value: '1', label: '\u9002\u5408\u5bbd\u5ea6' }, { value: '1.5', label: '150%' }, { value: '2', label: '200%' }]} /></label></div>{busy && <Loading label="正在渲染页面…" compact />}{error && <div role="alert"><p>{error}</p><button type="button" onClick={onRetry}>重试</button></div>}<div className="bg-pdf-page"><canvas ref={canvas} aria-label={`第 ${page} 页`} role="img" /></div><p className="bg-preview-note">逐页快览；需要全文检索或辅助阅读时，请下载原文件。</p></div>;
}
function Content({ file, kind, source }) {
  const [data, setData] = useState(null), [error, setError] = useState(''), [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController(); let alive = true;
    setData(null); setError('');
    (async () => {
      const url = fileUrl(file.url).href;
      const actual = kind;
      const bytes = await readPreview(await fetch(url, { signal: controller.signal, credentials: 'same-origin' }), textKinds.includes(actual) ? TEXT_LIMIT : BINARY_LIMIT, controller.signal);
      if (!bytes.length) { if (alive) setData({ bytes, kind: actual }); return; }
      let value = { bytes, kind: actual };
      if (textKinds.includes(actual)) {
        value.text = decodeText(bytes);
        if (actual === 'json') { try { value.json = JSON.parse(value.text); } catch (cause) { value.note = `JSON 格式错误：${cause.message}`; } }
        if (actual === 'markdown') value.html = (await load('markdown')).render(value.text);
        if (actual === 'html') value.html = (await load('markdown')).sanitizeHtml(value.text);
      }
      if (alive) setData(value);
    })().catch(cause => { if (alive && !controller.signal.aborted) setError(cause.message || '预览失败'); });
    return () => { alive = false; controller.abort(); };
  }, [file.url, kind, revision]);
  if (error) return <PreviewState title="暂时无法预览" description={error} error onRetry={() => setRevision(v => v + 1)} />;
  if (!data) return <PreviewState title="正在打开文件…" description="正在读取内容，请稍候。" loading />;
  if (!data.bytes.length || textKinds.includes(data.kind) && !data.text?.trim()) return <PreviewState title="这个文件还是空的" description="文件尚未写入内容，可以返回继续浏览。" />;
  if (data.kind === 'pdf') return <Pdf bytes={data.bytes} onRetry={() => setRevision(v => v + 1)} />;
  return <>
    {data.kind === 'html' && <p className="bg-preview-note">安全预览：脚本、外部资源和页面跳转已禁用。自包含 HTML 可直接展示，完整交互请下载后打开。</p>}
    {data.note && <p role="alert">{data.note}</p>}
    {source || data.kind === 'text' || data.note ? <pre className="bg-preview-text" tabIndex={0}>{data.text || '（空文件）'}</pre> : data.kind === 'json' ? <div className="bg-json"><JsonNode name="根节点" value={data.json} /></div> : <Frame html={data.html} title={`${file.name} 内容`} />}
  </>;
}
export function ArtifactPreview({ file, onClose, embedded = false }) {
  const kind = ['image', 'audio', 'video'].includes(file.kind) ? file.kind : previewKind(file.name), [source, setSource] = useState(false), back = useRef(null);
  useEffect(() => { back.current?.focus({ preventScroll: true }); setSource(false); }, [file.url]);
  let url;
  try { url = fileUrl(file.url).href; } catch { /* Invalid descriptors are not navigable. */ }
  const media = ['image', 'audio', 'video'].includes(kind);
  return <section className={`bg-preview${embedded ? ' bg-preview-embedded' : ''}`} aria-label="文件预览" onKeyDown={event => { if (event.key === 'Escape' && onClose) { event.stopPropagation(); onClose(); } }}><style>{css}</style>
    <header className="bg-preview-header">{!embedded && <Button ref={back} variant="ghost" className="bg-preview-back" onClick={onClose}>← 返回</Button>}<Tooltip label={file.name} side="top" delayMs={450} onlyWhenClipped portal><h2 tabIndex={0}>{file.name}</h2></Tooltip><div className="bg-preview-actions">{url && <Tooltip label="下载原文件" side="top" delayMs={350} portal><span className="bg-preview-save-anchor"><FileSaveButton file={file} className="bg-preview-download" label={`下载 ${file.name}`} /></span></Tooltip>}{url && ['markdown', 'json', 'html'].includes(kind) && <Tooltip label={source ? '查看预览' : '查看原文'} side="top" delayMs={350} portal><Button variant="ghost" className="bg-preview-mode" aria-label={source ? '查看预览' : '查看原文'} aria-pressed={source} onClick={() => setSource(value => !value)}>{source ? <IconInspectOutlineRegular size={18} /> : <IconCodeOutlineRegular size={18} />}</Button></Tooltip>}</div></header>
    {!url ? <PreviewState title="文件地址不可用" description="请返回列表刷新后重新打开。" error /> : media ? <Media key={url} kind={kind} url={url} name={file.name} /> : kind === 'office' ? <PreviewState title="此文件仅提供下载" description="下载原文件后，用本机的 Office 应用打开。" /> : <Content key={file.url} file={file} kind={kind} source={source} />}
  </section>;
}
function Media({ kind, url, name }) {
  const [state, setState] = useState('loading'), [revision, setRevision] = useState(0);
  if (state === 'error') return <PreviewState title="暂时无法预览" description="媒体加载失败或格式不受支持，也可以下载原文件查看。" error onRetry={() => { setState('loading'); setRevision(value => value + 1); }} />;
  const ready = () => setState('ready'), failed = () => setState('error');
  return <><div className="bg-preview-media" aria-busy={state === 'loading'} key={revision}>{kind === 'image' ? <img src={url} alt={name} onLoad={ready} onError={failed} /> : kind === 'audio' ? <audio src={url} controls preload="metadata" onLoadedMetadata={ready} onError={failed} /> : <video src={url} controls preload="metadata" onLoadedMetadata={ready} onError={failed} />}</div>{state === 'loading' && <PreviewState title="正在打开文件…" description="正在读取媒体内容。" loading />}</>;
}
