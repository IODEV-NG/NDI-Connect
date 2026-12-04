import { type ReactNode } from 'react';
import './ConnectionStatus.css';

type Status = 'idle' | 'pairing' | 'paired' | 'connecting' | 'connected' | 'sending' | 'error';

interface ConnectionStatusProps {
  status: Status;
  showLabel?: boolean;
  size?: 'sm' | 'md';
}

const STATUS_LABELS: Record<Status, string> = {
  idle: 'Idle',
  pairing: 'Connecting',
  paired: 'Paired',
  connecting: 'Connecting',
  connected: 'Connected',
  sending: 'Transmitting',
  error: 'Error',
};

export function ConnectionStatus({ status, showLabel = true, size = 'md' }: ConnectionStatusProps): ReactNode {
  return (
    <div className={`connection-status connection-status--${size} connection-status--${status}`}>
      <span className="connection-status__dot" />
      {showLabel && <span className="connection-status__label">{STATUS_LABELS[status]}</span>}
    </div>
  );
}
