import React from 'react';
import { Button } from './ui/button.jsx';
import css from './model-setup-notice.css';

export function ModelSetupNotice({ message, icon, actionLabel, actionAriaLabel, onAction, className }) {
  return <div className={['bg-model-setup', className].filter(Boolean).join(' ')} data-model-setup-dock="">
    <style>{css}</style>
    {icon && <span className="bg-model-setup-icon" aria-hidden="true">{icon}</span>}
    <span className="bg-model-setup-copy" role="status">{message}</span>
    {onAction && <Button variant="ghost" className="bg-model-setup-action" aria-label={actionAriaLabel} onClick={onAction}>
      {actionLabel}
    </Button>}
  </div>;
}
