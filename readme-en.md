# Cursor Usage

[中文](README.md) | English

A local dashboard for Cursor plan allowances, personal on-demand spending, daily trends, and per-model costs. Sign in to Cursor on your computer, then choose the Windows desktop app or the Cursor extension.

**[Download for Windows](https://github.com/qinvnb/cursor-usage/releases/latest)** · **[Install from Open VSX](https://open-vsx.org/extension/qinvnb/cursor-usage)**

![Cursor Usage dashboard showing plan allowances, on-demand spending, and daily trends](assets/dashboard-demo.jpg)

The screenshot uses the project's sample data. Usage data stays on your computer.

> [!IMPORTANT]
> Cursor Usage is an unofficial community project. It relies on Cursor's non-public APIs, so an update to Cursor may require an update to this project.

## What you can see

- Six views covering the overview, personal on-demand spending, included usage, daily activity, models, and past billing cycles.
- Separate included-usage pools for Cursor models (Auto and Composer) and other models (API), with end-of-cycle projections.
- Daily cost and token trends, a time-of-day heatmap, per-model costs, cache hit rates, and CSV or JSON exports.
- Alerts for configurable thresholds and a personal on-demand budget. Use the language button or press `L` to switch between English and Chinese.

## Install

### Cursor extension

Install **Cursor Usage** by searching for `qinvnb.cursor-usage` in the extension panel. Click the usage indicator in the status bar or run **Cursor Usage: Open Usage Dashboard**. On Cursor 3.x, use **Classic** mode to load third-party extensions. [Extension settings and FAQ](packages/extension/README.md)

### Windows desktop app

1. Download `CursorUsage-v<version>-win-x64.zip` from [GitHub Releases](https://github.com/qinvnb/cursor-usage/releases/latest).
2. Extract the entire folder and run `CursorUsage.exe`. The app starts in the system tray.
3. Open the dashboard from the tray. You can also enable the floating widget or the Windows 11 primary taskbar widget.

The desktop app requires Windows 11 and Microsoft Edge WebView2 Runtime. Windows SmartScreen may show a prompt on the first run because the community build is unsigned.

## Run from source

Use Python 3.11–3.13 and Node.js 22.5 or later.

```powershell
git clone https://github.com/qinvnb/cursor-usage.git
cd cursor-usage
npm ci
npm run build
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe run.py --show-window
```

Use `npm run dev` to preview the dashboard with sample data in a browser. The desktop app and extension share the TypeScript data core and Preact dashboard. See [the Chinese README](README.md) for Windows packaging and resource measurement commands.

## Troubleshooting and privacy

- If usage is missing, confirm Cursor is signed in and refresh manually from the tray or extension.
- If the Windows taskbar widget is missing, check its status in Settings or reattach it from the tray.
- The desktop app stores its data in `data/` beside the executable or at the repository root when running from source. The extension stores data in its extension storage. For credential handling and diagnostics, see [SECURITY.md](SECURITY.md).

## Tests

```powershell
npm test
npm run typecheck
.\.venv\Scripts\python.exe -m unittest discover -s tests -p "test_*.py"
```

[MIT License](LICENSE)
