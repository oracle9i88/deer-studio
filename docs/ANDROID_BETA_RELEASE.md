# Deer Studio Android 内测版（M2）构建与签名说明

## 固定内测标识（后续版本切勿更改）

| 项目 | 固定值 | 说明 |
| --- | --- | --- |
| `applicationId` | `studio.deer.app.beta` | 内测专用固定包名，保证后续覆盖安装不丢本地数据 |
| `androidScheme` / `hostname` | `https` / `localhost` | Capacitor WebView IndexedDB 源地址，严禁修改 |
| 当前版本 | `0.2.0-beta.2`（`versionCode = 20003`，跳过演练用 `20002`） | 后续版本继续递增 `versionCode` 即可无缝覆盖更新 |
| `minSdkVersion` / `targetSdkVersion` | `26` (Android 8.0) / `37` | 覆盖主流客户 Android 机型 |
| 签名证书 | RSA-4096 PKCS12（V2 + V3） | 证书保存在仓库外受保护目录，**严禁提交进 Git** |

## 外部签名配置

Gradle 自动读取环境变量或被 `.gitignore` 忽略的 `apps/web/android/signing.properties`：

- `DEER_KEYSTORE_PATH`（或 `storeFile`）
- `DEER_KEYSTORE_PASSWORD`（或 `storePassword`）
- `DEER_KEY_ALIAS`（或 `keyAlias`）
- `DEER_KEY_PASSWORD`（或 `keyPassword`）

## 一键构建与覆写升级包

```bash
# 1. 构建客户试用版 Web 静态资源并同步到 Android 工程
cd apps/web
bun run android:sync

# 2. 使用 JDK 21 编译并签名当前版本（默认 0.2.0-beta.2 / 20003）
cd android
./gradlew assembleRelease --no-daemon

# 3. 编译下一内测覆盖升级包示例（保持同一签名密钥，递增版本号）
./gradlew assembleRelease -PdeerVersionCode=20004 -PdeerVersionName=0.2.0-beta.3 --no-daemon

# 4. 验签与校验 SHA-256
apksigner verify --verbose --print-certs app/build/outputs/apk/release/app-release.apk
shasum -a 256 app/build/outputs/apk/release/app-release.apk
```
