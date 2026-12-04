/**
 * Video quality profiles for the phone. Mirrors VIDEO_PROFILES in
 * @iodev/shared (a test keeps them identical). "standard" is the default so
 * five cameras share a typical Wi-Fi network; none of these is benchmarked on
 * the production machine yet.
 */
export type ProfileName = "eco" | "standard" | "high";

export interface Profile {
  name: ProfileName;
  label: string;
  width: number;
  height: number;
  frameRate: number;
  maxBitrateKbps: number;
}

export const PROFILES: Readonly<Record<ProfileName, Profile>> = {
  eco: { name: "eco", label: "Eco", width: 640, height: 360, frameRate: 24, maxBitrateKbps: 600 },
  standard: { name: "standard", label: "Standard", width: 960, height: 540, frameRate: 30, maxBitrateKbps: 1200 },
  high: { name: "high", label: "High", width: 1280, height: 720, frameRate: 30, maxBitrateKbps: 2500 },
};

export const DEFAULT_PROFILE: ProfileName = "standard";

export function isProfileName(value: unknown): value is ProfileName {
  return value === "eco" || value === "standard" || value === "high";
}

const KEY = "iodev.camera-profile";

export function loadProfile(): ProfileName {
  try {
    const stored = window.localStorage.getItem(KEY);
    return isProfileName(stored) ? stored : DEFAULT_PROFILE;
  } catch {
    return DEFAULT_PROFILE;
  }
}

export function saveProfile(profile: ProfileName): void {
  try {
    window.localStorage.setItem(KEY, profile);
  } catch {
    // Preference simply is not remembered.
  }
}

export function trackConstraints(profile: Profile, facingMode: "user" | "environment"): MediaTrackConstraints {
  return {
    facingMode,
    width: { ideal: profile.width },
    height: { ideal: profile.height },
    frameRate: { ideal: profile.frameRate },
  };
}
