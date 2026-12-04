import { type ReactNode } from 'react';
import './Watermark.css';

interface WatermarkProps {
  visible: boolean;
  text?: string;
  position?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
}

const DEFAULT_TEXT = 'IODEV NDI Connect';

export function Watermark({
  visible,
  text = DEFAULT_TEXT,
  position = 'bottom-left',
}: WatermarkProps): ReactNode {
  if (!visible) return null;

  return (
    <div className={`watermark watermark--${position}`} aria-hidden="true">
      <span className="watermark__label">{text}</span>
      {position === 'top-right' && <span className="watermark__badge" />}
    </div>
  );
}
