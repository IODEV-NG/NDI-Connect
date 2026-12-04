import React, { useState, useRef, useCallback, useEffect } from "react";
import "./PairingInput.css";

interface PairingInputProps {
  value: string;
  onChange: (value: string) => void;
  onComplete: (code: string) => void;
  disabled?: boolean;
  length?: number;
}

export function PairingInput({
  value,
  onChange,
  onComplete,
  disabled = false,
  length = 6,
}: PairingInputProps) {
  const [focusedIndex, setFocusedIndex] = useState<number | null>(null);
  const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

  useEffect(() => {
    if (focusedIndex !== null && inputRefs.current[focusedIndex]) {
      inputRefs.current[focusedIndex].focus();
    }
  }, [focusedIndex]);

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>, index: number) => {
      const input = e.target.value.replace(/\D/g, "").slice(0, 1);
      const newValue = value.slice(0, index) + input + value.slice(index + 1);
      onChange(newValue);

      if (input && index < length - 1) {
        setFocusedIndex(index + 1);
      } else if (input && index === length - 1) {
        onComplete(newValue);
      }
    },
    [value, onChange, onComplete, length]
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>, index: number) => {
      if (e.key === "Backspace" && !e.currentTarget.value && index > 0) {
        const newFocus = index - 1;
        setFocusedIndex(newFocus);
        const newValue = value.slice(0, newFocus) + value.slice(newFocus + 1);
        onChange(newValue);
      }

      if (e.key === "ArrowLeft" && index > 0) {
        setFocusedIndex(index - 1);
      }

      if (e.key === "ArrowRight" && index < length - 1) {
        setFocusedIndex(index + 1);
      }

      if (e.key === "Enter" && value.length === length) {
        onComplete(value);
      }
    },
    [value, onChange, onComplete, length]
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLInputElement>) => {
      e.preventDefault();
      const text = e.clipboardData.getData("text").replace(/\D/g, "").slice(0, length);
      onChange(text);

      if (text.length === length) {
        onComplete(text);
      } else {
        const nextFocus = text.length;
        if (nextFocus < length) {
          setFocusedIndex(nextFocus);
        }
      }
    },
    [onChange, onComplete, length]
  );

  const handleFocus = useCallback((index: number) => {
    setFocusedIndex(index);
  }, []);

  const handleBlur = useCallback(() => {
    if (!value) {
      setFocusedIndex(null);
    }
  }, [value]);

  if (value.length === length) {
    return (
      <div className="pairing-input--completed">
        <span className="pairing-code">{value}</span>
      </div>
    );
  }

  return (
    <div className="pairing-input" role="group" aria-label="Pairing code">
      {Array.from({ length }).map((_, index) => (
        <input
          key={index}
          ref={(el) => {
            inputRefs.current[index] = el;
          }}
          type="tel"
          inputMode="numeric"
          maxLength={1}
          value={value[index] || ""}
          onChange={(e) => handleChange(e, index)}
          onKeyDown={(e) => handleKeyDown(e, index)}
          onPaste={handlePaste}
          onFocus={() => handleFocus(index)}
          onBlur={handleBlur}
          disabled={disabled}
          className={`pairing-digit ${index === focusedIndex ? "pairing-digit--focused" : ""}`}
          aria-label={`Digit ${index + 1}`}
        />
      ))}
    </div>
  );
}