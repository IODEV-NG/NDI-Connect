import { type ReactNode } from 'react';
import './CameraSwitch.css';

interface CameraSwitchProps {
  onSwitchCamera: () => void;
  isFrontFacing: boolean;
  disabled?: boolean;
}

export function CameraSwitch({ onSwitchCamera, isFrontFacing, disabled = false }: CameraSwitchProps): ReactNode {
  return (
    <button
      className={`camera-switch ${disabled ? 'camera-switch--disabled' : ''}`}
      onClick={onSwitchCamera}
      disabled={disabled}
      aria-label={isFrontFacing ? 'Switch to rear camera' : 'Switch to front camera'}
      type="button"
    >
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M15 10l4.553-2.276A1 1 0 0121 8.618v6.764a1 1 0 01-1.447.894L15 14M3 8l9 6 9-6M3 8v10a2 2 0 002 2h14a2 2 0 002-2V8" />
      </svg>
      <span>{isFrontFacing ? 'Front' : 'Rear'}</span>
    </button>
  );
}
