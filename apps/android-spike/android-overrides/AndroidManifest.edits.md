# Manual edits to the generated `android/app/src/main/AndroidManifest.xml`

Applied after `npx cap add android` (the generated template only declares `INTERNET`).
Evidence from the Capacitor 8.6.2 CLI: `server.cleartext` is only honoured when Cordova
plugins are present, so cleartext must be enabled in the manifest ourselves; camera
permission is not declared by the template.

1. On `<application>`: add `android:usesCleartextTraffic="true"` (spike only, test network
   only) and change `android:allowBackup="true"` to `"false"`.
2. Add inside `<manifest>`:
   ```xml
   <uses-permission android:name="android.permission.CAMERA" />
   <uses-feature android:name="android.hardware.camera" android:required="false" />
   <uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />
   ```
   (Capacitor's `BridgeWebChromeClient.onPermissionRequest` maps the WebView's
   `VIDEO_CAPTURE` request to the runtime `CAMERA` permission.)
3. **Not** added (needs separate approval): foreground-service permissions or any service.

Record every manual edit in the spike report so the build is reproducible.
