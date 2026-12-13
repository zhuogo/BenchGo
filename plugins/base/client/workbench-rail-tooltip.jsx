import React from 'react';
import { Tooltip } from '../../../deepseek-harness/packages/client/ui-primitives/src/client/Tooltip.tsx';

export function WorkbenchRailTooltip({ delayMs = 450, ...props }) {
  return <Tooltip {...props} side="right" delayMs={delayMs} portal />;
}
