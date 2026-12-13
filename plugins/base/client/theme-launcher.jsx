import React, { useSyncExternalStore } from 'react';
import { Tooltip, IconDarkOutlineMedium, IconLightOutlineMedium } from '@deepseek-ai/dsh-client-ui-primitives';

export function createThemeSource(ctx, host = globalThis) {
  const root = host.document?.documentElement;
  return {
    getSnapshot: () => {
      const { active, preference } = ctx.theme.getTheme();
      return preference === 'system' ? root?.getAttribute('data-dsh-workbench-theme') || active.colorScheme : active.colorScheme;
    },
    subscribe: listener => {
      const stopTheme = ctx.on('theme/change', listener);
      if (!root || !host.parent || host.parent === host) return stopTheme;
      const observer = new host.MutationObserver(listener);
      observer.observe(root, { attributes: true, attributeFilter: ['data-dsh-workbench-theme'] });
      return () => { stopTheme(); observer.disconnect(); };
    },
    setTheme: preference => ctx.theme.setTheme(preference),
  };
}

export function ThemeLauncher({ theme }) {
  const dark = useSyncExternalStore(theme.subscribe, theme.getSnapshot) === 'dark';
  const label = dark ? '切换到浅色模式' : '切换到深色模式';
  const Icon = dark ? IconLightOutlineMedium : IconDarkOutlineMedium;
  return <Tooltip label={label} side="top" gap={10} delayMs={450} portal>
    <button type="button" className="cmd-archive-launcher cmd-theme-launcher" aria-label={label}
      onClick={() => theme.setTheme(theme.getSnapshot() === 'dark' ? 'light' : 'dark')}>
      <Icon size={16} />
    </button>
  </Tooltip>;
}
