# APK build

`.github/workflows/apk.yml` builds the Android app with Capacitor on every push
to `index.html`, `icon-512.png`, `apk/**` or the workflow file.

## Signing

Every build is signed with one fixed release key so new versions install over
old ones. The key is stored only as the repository secret `APK_KEYSTORE_B64`
(base64 of a PKCS12 keystore). It is never committed to this public repo.
If the secret is missing, the build falls back to the debug key and logs a warning.
