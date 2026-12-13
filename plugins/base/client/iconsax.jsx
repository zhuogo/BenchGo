import React from 'react';
import catalog from './assets/iconsax/catalog.json';
const railGlyphs = {
  extensions: <><rect x="3.5" y="3.5" width="11" height="11" rx="2.5" /><path d="M17.5 9.5h.5a2.5 2.5 0 0 1 2.5 2.5v6a2.5 2.5 0 0 1-2.5 2.5h-6A2.5 2.5 0 0 1 9.5 18v-.5" /></>,
  scheduleClock: <><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></>,
};
/** Vendored Iconsax assets, Linear for resting controls and Bold for selection. */
export function UIIcon({ name, size = 20, selected = false, className = '' }) {
  const railGlyph = railGlyphs[name];
  if (railGlyph) return <svg className={'cmd-rail-glyph cmd-rail-glyph-' + name} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{railGlyph}</svg>;
  const asset = catalog[name] ?? catalog.plugins;
  return <span className={`cmd-ui-icon ${selected ? 'is-selected' : ''} ${className}`} style={{ width: size, height: size }} aria-hidden="true"><span className="cmd-ui-linear" dangerouslySetInnerHTML={{ __html: asset.linear }} /><span className="cmd-ui-bold" dangerouslySetInnerHTML={{ __html: asset.bold }} /></span>;
}
