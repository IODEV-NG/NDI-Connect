#!/usr/bin/env node
'use strict';
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');

const [,, pkg, ver ] = process.argv;
if (!pkg || !ver) {
  console.error('Usage: node fetch-tarball-if-missing.js <pkg> <ver>');
  process.exit(2);
}

const registry = 'https://registry.npmjs.org';
const tarballUrl = `${registry}/${pkg}/-/${pkg.replace(/\//g, '-').replace(/^@/, '')}-${ver}.tgz`;
const targetDir = path.resolve(__dirname, '../../node_modules/.pnpm');
const tgzName = `${pkg.replace(/\//g, '-')}-${ver}.tgz`;
const targetPath = path.join(targetDir, tgzName);

if (fs.existsSync(targetPath)) {
  console.log(`SKIP ${targetPath} already exists`);
  process.exit(0);
}

console.log(`FETCH ${tarballUrl}`);
const transport = tarballUrl.startsWith('https') ? https : http;
const req = transport.get(tarballUrl, { timeout: 90_000 }, (res) => {
  if (res.statusCode !== 200) {
    console.error(`FAIL ${tarballUrl} -> ${res.statusCode}`);
    process.exit(3);
  }
  const tmpPath = targetPath + '.tmp';
  const stream = fs.createWriteStream(tmpPath);
  res.pipe(stream);
  stream.on('finish', () => {
    stream.close();
    fs.renameSync(tmpPath, targetPath);
    console.log(`OK ${targetPath}`);
  });
  stream.on('error', (err) => {
    console.error('STREAM_ERR', err);
    try { fs.unlinkSync(tmpPath); } catch {}
    process.exit(4);
  });
});

req.on('error', (err) => {
  console.error('REQ_ERR', err);
  process.exit(5);
});

req.setTimeout(95_000, () => {
  req.destroy();
  console.error('TIMEOUT');
  process.exit(6);
});
