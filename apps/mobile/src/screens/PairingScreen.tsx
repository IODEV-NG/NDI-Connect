import { useState } from 'react';
import { PairingInput } from '../components/PairingInput';
import { ConnectionStatus } from '../components/ConnectionStatus';
import { Watermark } from '../components/Watermark';
import './PairingScreen.css';

interface PairingScreenProps {
  isPaired: boolean;
  isTransmitting: boolean;
  status: string;
  error: string | null;
  onRetry: () => void;
  onStartPairing: (code: string) => void;
  onStartTransmission: () => void;
  onStopTransmission: () => void;
}

const STATUS_TYPE: Record<string, 'idle' | 'pairing' | 'paired' | 'connecting' | 'connected' | 'sending' | 'error'> = {
  idle: 'idle',
  pairing: 'pairing',
  paired: 'paired',
  connecting: 'connecting',
  connected: 'connected',
  sending: 'sending',
  error: 'error',
};

export function PairingScreen({
  isPaired,
  isTransmitting,
  status,
  error,
  onRetry,
  onStartPairing,
}: PairingScreenProps) {
  const [code, setCode] = useState('');

  const statusType = STATUS_TYPE[status] ?? 'idle';

  return (
    <div className="pairing-screen">
      <ConnectionStatus status={statusType} />
      <div className="pairing-content">
        <h2>Pair with Desktop</h2>
        <p>Enter the 6-digit code from your desktop app.</p>
        <PairingInput
          value={code}
          onChange={setCode}
          onComplete={onStartPairing}
          disabled={isPaired || isTransmitting}
          length={6}
        />
        {error && <p className="pairing-error">{error}</p>}
        <div className="pairing-actions">
          <button className="btn btn-secondary" onClick={onRetry}>
            Retry
          </button>
          <button
            className="btn btn-primary"
            onClick={() => onStartPairing(code)}
            disabled={code.length !== 6 || isPaired || isTransmitting}
          >
            Pair
          </button>
        </div>
      </div>
      <Watermark visible={isTransmitting} />
    </div>
  );
}
