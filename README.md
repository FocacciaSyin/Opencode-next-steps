# OpenCode Next Steps

OpenCode V2 的 TUI 與 Desktop 外掛：在一輪對話完成後，預測使用者最可能接著輸入的內容，提供最多三則建議。選取時只填入草稿，不自動送出或執行。

本 repo 自既有的 `~/.config/opencode/plugins/next-steps` 獨立整理而來，保留原始實作與測試。TUI 與 Desktop 共用建議提示與安全解析，分別使用各介面的草稿 API。

## 操作

### 終端機 TUI

- `Tab`：填入第一則建議，繼續按可輪流切換。
- 輸入框空白時按 `1`、`2`、`3`：填入對應建議；也可點擊建議。
- 輸入框空白時按 `0`：關閉建議。
- 自行修改草稿後，停止替換；清空草稿後可重新選取。
- 沒自動出現時，可開命令面板執行「Generate next-step suggestions」手動觸發（只略過最小字數門檻，其餘規則不變）。
- 手動觸發會重新產生建議，直接顯示在輸入框上方（與自動生成相同位置）；沒有建議時以提示說明原因。
- 回答在你看別的 session 時完成，切回來且輸入框空白時會自動補產生，每則回答最多補一次；已產生但尚未選用的建議會直接還原。
- 背景服務剛重新載入、模型尚未就緒時，每 2 秒自動重試，滿 1 分鐘後不再重試；開始打字就停止。
- 自動建議沒出現又找不到原因時，在外掛選項加上 `"debug": true`，每輪結束會提示略過或失敗的原因。

### 桌面版 GUI（OpenCode Desktop 2.2.0）

- 輸入框上方顯示建議數量，點開可查看建議與完整提問。
- 點選建議只填入草稿並聚焦輸入框；可以接著編輯，或重新選擇其他建議。
- 手動修改後不覆寫；清空輸入框後可重新選取。選單中的「關閉建議」會移除本回合建議。
- 切換 session、開始新回合、開始輸入或外掛卸載時，取消尚未完成的生成並忽略晚到結果。
- 使用官方 `ComposerPill` 與 composer API，不讀寫頁面 DOM，也不註冊會干擾一般輸入的數字鍵。

只在目前 session 閒置、主輸入框空白且回答正常完成時請求建議。開始打字或新回合時會取消尚未完成的生成；簡短回答預設不生成建議。

生成邏輯參考 [Claude Code next-steps mod](https://github.com/anthropics/claude-plugins-community/tree/main/next-steps)：優先給出最自然且貼合對話的下一句，例如執行剛寫的測試、提交目前的修改，或修正剛指出的問題。若可用的 `/指令` 或 `@skill` 正好適合，就優先建議該指令。

建議透過 OpenCode 額外呼叫模型，可能增加 token 用量與費用。只列值得提出的選項，沒有實用下一步時不顯示建議。

## 從此 repo 載入

### 快速安裝（免 npm 發布）

```sh
opencode plugin add github:FocacciaSyin/Opencode-next-steps
```

此 repo 已將 `dist/gui-experimental.cjs` 預建並提交，且避開 `build` 腳本名稱觸發的 Git 安裝問題（`git dep preparation failed`）。指令會寫入全域設定，TUI 即可使用；Desktop 的 `.cjs` 入口在較新版本（2.6.6 起已見警告）不再受支援，需待改寫。之後 `opencode plugin check` / `opencode plugin update` 可檢查更新。

TUI 不需要編譯；Desktop 使用官方實驗性 GUI API，必須先建置單檔 CommonJS 入口。OpenCode 執行時提供外掛及 UI 相依套件。

### 同時啟用 Desktop 與 TUI

> 本段的 Desktop 入口以 OpenCode Desktop 2.2.0 開發；2.6.6 起已見不支援 `.cjs` 的警告，較新版本需待改寫。只用 TUI 請看下一段。

在此 repo 執行：

```sh
npm ci --legacy-peer-deps
npm run build:gui
```

若 npm 阻擋 esbuild 的安裝腳本，建置時因而找不到原生執行檔，可執行 `node node_modules/esbuild/install.js` 補齊，再重新建置；不需允許所有套件的安裝腳本。

將以下路徑加入全域 `~/.config/opencode/opencode.json(c)` 的既有 `plugins` 陣列，保留其他設定。使用預設選項時，`cli.json` 不需要另外列出同一套件。

```json
{
  "plugins": ["file:///D:/Github/opencode-next-steps"]
}
```

GUI 的 `./gui-experimental` 指向 `dist/gui-experimental.cjs`，修改 GUI 原始碼後需重新執行 `npm run build:gui` 並提交該 bundle；Desktop 會監看本機 bundle 並重新載入。只改 `cli.json` 不會啟用 Desktop 外掛。

### 只啟用 TUI

先將舊的 `~/.config/opencode/plugins/next-steps` 備份到 **plugins 目錄之外**，避免相同外掛重複載入，再將以下項目加入 `~/.config/opencode/cli.json` 的既有 `plugins` 陣列，保留其他設定與外掛：

```json
{
  "plugins": ["file:///D:/Github/opencode-next-steps"]
}
```

OpenCode 會監看設定變更；必要時在 TUI 執行 `/reload`。

可用物件形式傳入外掛選項。Desktop 從 `opencode.json(c)` 讀取，TUI 從 `cli.json` 讀取；兩者都需要自訂選項時，請在兩份設定以同一路徑指定：

```json
{
  "plugins": [
    {
      "package": "file:///D:/Github/opencode-next-steps",
      "options": {
        "minAnswerChars": 80,
        "suggestSkills": true
      }
    }
  ]
}
```

`minAnswerChars` 是觸發建議的最小回答字元數，TUI 預設 20，Desktop 預設 80；`suggestSkills: false` 不將可用指令與 skills 清單提供給建議模型。

TUI 預設使用 `opencode-go/deepseek-v4.1-flash` 的 `low` 推理強度以縮短等待，需先連接 OpenCode Go；沒有此供應商時，可設 `"suggestionModel": false` 改用目前 session 的模型，或把下方範例換成自己的 `providerID` 與 `id`。Desktop 預設使用目前 session 的模型。這兩種設定在兩個介面都適用。使用指定模型時，只附最後 4 則訊息、每則最多 1000 字、總計最多 3000 字：

```json
{
  "package": "file:///D:/Github/opencode-next-steps",
  "options": {
    "suggestionModel": { "providerID": "opencode-go", "id": "deepseek-v4.1-flash", "variant": "low" }
  }
}
```

## 開發與驗證

使用 Node.js 22.12 以上。邏輯測試不需先安裝套件；打包預檢會先建置 GUI，需先安裝開發相依套件：

```sh
npm test
npm ci --legacy-peer-deps
npm run build:gui
npm pack --dry-run
```

- `tui.tsx`：UI、快捷鍵、輸入框提示與清理。
- `suggestions.js`：共用建議提示與解析，以及 TUI 的生成、取消與草稿保護。
- `gui.ts`：Desktop 的建議選單與生命週期。
- `gui-suggestions.js`：Desktop 的生成、取消、session／server 隔離與草稿保護。
- `*.test.js`：兩種介面的解析、安全保護與回合行為測試。

測試使用模擬的 OpenCode context，不呼叫真實模型，也不涵蓋實際介面渲染。TUI 輸入框辨識依賴 OpenCode 編輯器的 traits；Desktop GUI API 仍屬實驗性。升級 OpenCode 後需再確認相容性。每個開啟中的介面獨立生成建議，同時開啟同一 session 可能增加模型呼叫。

## 授權與來源

沿用原有 Apache-2.0 授權，詳見 [LICENSE](LICENSE)。文字清理與建議解析改寫自 [Anthropic next-steps](https://github.com/anthropics/claude-plugins-community/tree/main/next-steps)，來源及修改說明保留於 `suggestions.js` 檔頭。

外掛載入方式依 [OpenCode V2 CLI plugins](https://opencode.ai/v2/docs/cli/plugins)、[CLI plugin development](https://opencode.ai/v2/docs/build/plugins/cli) 與 [GUI plugin development](https://opencode.ai/v2/docs/build/plugins/gui)。
