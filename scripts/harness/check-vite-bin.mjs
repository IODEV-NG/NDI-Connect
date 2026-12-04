#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
import { statSync, readlinkSync } from 'node:fs';

const base = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const vitePkg = resolve(base, 'node_modules/.pnpm', 'vite@8.3.8_@types+node@22.20.5_esbuild@0.28.2_jiti@2.7.0_terser@5.51.4_tsx@4.23.15', 'node_modules', 'vite', 'bin', 'vite.js');
console.log('VITE_BIN_PATH', vitePkg);
try {
  const s = statSync(vitePkg);
  console.log('VITE_BIN_EXISTS', s.isFile() ? 'file' : s.isDirectory() ? 'dir' : s);
  try {
    const link = readlinkSync(vitePkg);
    console.log('VITE_BIN_LINK_TARGET', link);
  } catch (e) {
    console.log('VITE_BIN_NOT_A_SYMLINK', e.code);
  }
} catch (e) {
  console.log('VITE_BIN_STAT_ERROR', e.code, e.message);
}
