import React from 'react';
import { UIIcon } from '../../base/client/iconsax.jsx';
import { Button } from './ui/button.jsx';
import css from './model-setup-notice.css';

export function ComposerNotice({ message, icon, actionLabel, actionAriaLabel, onAction, onDismiss, className, error = false }) {
  return <div className={['bg-model-setup', className].filter(Boolean).join(' ')}
    data-composer-notice-dock="" data-model-setup-dock={error ? undefined : ''}
    data-tone={error ? 'error' : undefined}>
    <style>{css}</style>
    {icon && <span className="bg-model-setup-icon" aria-hidden="true">{icon}</span>}
    <span className="bg-model-setup-copy" role={error ? 'alert' : 'status'}>{message}</span>
    {onAction && <Button variant="ghost" className="bg-model-setup-action" aria-label={actionAriaLabel} onClick={onAction}>
      {actionLabel}
    </Button>}
    {onDismiss && <Button variant="ghost" className="bg-model-setup-action" aria-label="关闭错误提示" onClick={onDismiss}>关闭</Button>}
  </div>;
}

export function ModelSetupNotice(props) {
  return <ComposerNotice icon={<UIIcon name="bulb" size={20} />} {...props} />;
}
