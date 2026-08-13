/**
 * Podepíše APK (debug klíčem) a zarovná pro Android 11+.
 *
 * Spuštění: npm run android:sign
 * Výstup:   ../amphetamine-remote.apk
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";

// Nutné pro apksigner.bat, který jinak nenačte Javu z command liny
process.env.JAVA_HOME = "C:/Android/jdk/jdk-21.0.12+8";

const SDK = process.env.ANDROID_HOME ?? "C:/Android/sdk";
const APK_IN = "android/app/build/outputs/apk/release/app-release-unsigned.apk";
const APK_ALIGNED = "android/app/build/outputs/apk/release/app-release-aligned.apk";
const APK_OUT = process.argv[2] ?? "../amphetamine-remote.apk";

if (!existsSync(APK_IN)) {
  console.error(`Chybí ${APK_IN} - spusť nejdřív npm run android:apk.`);
  process.exit(1);
}

const keystore = path.join(os.homedir(), ".android", "debug.keystore");
if (!existsSync(keystore)) {
  console.error(`Chybí debug keystore na cestě: ${keystore}`);
  process.exit(1);
}

// Najít nejnovější build-tools
const buildToolsDir = path.join(SDK, "build-tools");
const version = readdirSync(buildToolsDir).sort().pop();
const zipalign = path.join(buildToolsDir, version, "zipalign.exe");
const apksigner = path.join(buildToolsDir, version, "apksigner.bat");

// 1. Zipalign (MUSÍ být před apksignerem)
console.log("Zarovnávám (zipalign)...");
if (existsSync(APK_ALIGNED)) rmSync(APK_ALIGNED);
const zipRes = spawnSync(zipalign, ["-v", "-f", "4", APK_IN, APK_ALIGNED], { stdio: "ignore" });
if (zipRes.status !== 0) {
    console.error("Zipalign selhal.");
    process.exit(zipRes.status ?? 1);
}

// 2. Apksigner (v1, v2, v3 schémata)
console.log("Podepisuji (apksigner)...");
const signRes = spawnSync(
  apksigner,
  [
    "sign",
    "--ks", keystore,
    "--ks-pass", "pass:android",
    "--key-pass", "pass:android",
    "--ks-key-alias", "androiddebugkey",
    "--min-sdk-version", "24",
    "--v1-signing-enabled", "true",
    "--v2-signing-enabled", "true",
    "--v3-signing-enabled", "true",
    "--v4-signing-enabled", "false",
    "--out", APK_OUT,
    APK_ALIGNED,
  ],
  { stdio: "inherit", shell: true },
);

if (signRes.status !== 0) {
    console.error("Apksigner selhal.");
    process.exit(signRes.status ?? 1);
}

// 3. Ověření
const check = spawnSync(
  apksigner,
  ["verify", "--min-sdk-version", "24", "--verbose", APK_OUT],
  { encoding: "utf8", shell: true },
);
const schemes = (check.stdout ?? "")
  .split("\n")
  .filter((l) => l.includes("scheme") && l.includes("true"))
  .map((l) => l.match(/v\d(?:\.\d)?/)?.[0])
  .filter(Boolean);

console.log(`\nHotovo! APK: ${path.resolve(APK_OUT)}`);
console.log(`Schémata podpisu: ${schemes.join(" + ")}`);
