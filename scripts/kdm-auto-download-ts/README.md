# KDM key query and export tool, TypeScript version

This is the TypeScript/Node.js version of the KDM auto-download tool:

- Log in automatically and save `cookies.json`
- Use cookies to query the account, film filters and key list
- Supports filtering by PID, download status, film type, session type and keyword
- Supports downloading a single key package or in bulk
- Supports exporting download links, cookies and Header
- Supports `--json` Output
- Use `onnxruntime-node` Load `best.onnx` detect the NetEase Yidun slider gap

## Install

```powershell
cd C:\Users\11058\codexProjects\TMS\scripts\kdm-auto-download-ts
npm install
npx playwright install chromium
```

By default uses the current directory’s `best.onnx`.

You can also specify the model:

```powershell
$env:KDM_YOLO_MODEL="C:\path\to\best.onnx"
```

## Use

Passed `npm run` When passing CLI args, it is recommended to add another `--`:

```powershell
npm run --silent kdm -- -- list --compact
```

This keeps npm from swallowing `--dir`,`--no-auth` and other long options.

Login:

```powershell
npm run --silent kdm -- -- login "Account" "Password"
```

View the current account:

```powershell
npm run --silent kdm -- -- user
```

Query films:

```powershell
npm run --silent kdm -- -- films
npm run --silent kdm -- -- films --keyword "film name or PID"
```

Query the key list:

```powershell
npm run --silent kdm -- -- list --compact
npm run --silent kdm -- -- list --page 1 --pagesize 50 --downloaded 0 --compact
npm run --silent kdm -- -- list --pid HX202606043 --compact
```

Search:

```powershell
npm run --silent kdm -- -- search "keyword" --limit 10
```

Download:

```powershell
npm run --silent kdm -- -- download 276320075
npm run --silent kdm -- -- download --all --downloaded 0 --limit 5
```

Export download links:

```powershell
npm run --silent kdm -- -- link 276320075
npm run --silent kdm -- -- link 276320075 --no-auth
```

JSON Output:

```powershell
npm run --silent kdm:json -- list --compact
npm run --silent kdm:json -- download 276320075
```

If you call the CLI directly, the format matches the Python version:

```powershell
npx tsx src/cli.ts --json list --compact
```

## Debugging

Show the browser window:

```powershell
$env:KDM_HEADLESS="0"
npm run --silent kdm -- -- login "Account" "Password"
```

Test YOLO offline:

```powershell
npm run test:model -- C:\path\to\captcha_bg.png
```

## Environment variable

| Environment variable | Default | Description |
| --- | --- | --- |
| `KDM_STATE_DIR` | current TS project directory | Cookie, passcode, downloaded files and captcha sample directory |
| `KDM_HEADLESS` | `1` | set to `0`,`false`,`no` or `off` shows the browser |
| `KDM_YOLO_MODEL` | `best.onnx` | YOLO ONNX model path |
| `KDM_YOLO_CONF` | `0.5` | YOLO detection confidence threshold |
| `KDM_YOLO_X_OFFSET` | `10` | X offset applied to the gap detection result |
| `KDM_CHROME_VERSION` | read automatically | used to build API requests User-Agent |
| `KDM_USER_AGENT` | auto-generated | API request User-Agent |
| `KDM_CHROME_PATH` | Playwright Chromium | Specify the browser executable |

## Note

`cookies.json`,`passcode.json` and downloaded key packages are sensitive data; do not commit them or send them to others.
