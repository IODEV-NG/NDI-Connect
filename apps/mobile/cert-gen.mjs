import { execSync } from "node:child_process";
import { writeFileSync, existsSync, mkdirSync, copyFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const __dirname = dirname(fileURLToPath(import.meta.url));
const selfsigned = createRequire(import.meta.url)("selfsigned");

async function ensureCert(dir: string) {
  const certPath = join(dir, "cert.pem");
  const keyPath = join(dir, "key.pem");
  if (existsSync(certPath) && existsSync(keyPath)) {
    return { certPath, keyPath };
  }
  return new Promise<{ certPath: string; keyPath: string }>((resolve, reject) => {
    selfsigned.generate(
      {
        key: { modulus: 2048, publicExponent: 0x10001, algorithm: "RSA", encryption: "sha256" },
        cert: { days: 365, start: new Date(), serial: Math.floor(Math.random() * 100000) },
        extensions: [{ name: "subjectAltName", altNames: [{ type: 7, ip: "127.0.0.1" }, { type: 2, ip: "0.0.0.0" }, { type: 7, ip: "::1" }, { type: 2, ip: "::" }] }]
      },
      (err, localCert) => {
        if (err) return reject(err);
        mkdirSync(dir, { recursive: true });
        writeFileSync(certPath, localCert.cert);
        writeFileSync(keyPath, localCert.private);
        resolve({ certPath, keyPath });
      }
    );
  });
}

function loadResourcePath(): string {
  // When packaged via electron-builder, resources live in Squirrel/WebContents env;
  // otherwise resolve relative to the compiled main dir.
  if (process.resourcesPath && existsSync(process.resourcesPath)) {
    return process.resourcesPath;
  }
  return __dirname;
}

async function main() {
  const targetDir = join(__dirname, "..", "dist", "certs");
  if (!existsSync(targetDir)) {
    mkdirSync(targetDir, { recursive: true });
  }

  const { certPath, keyPath } = await ensureCert(targetDir);

  console.log(`cert: ${certPath}`);
  console.log(`key : ${keyPath}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error("cert generation failed:", err);
    process.exit(1);
  });
}