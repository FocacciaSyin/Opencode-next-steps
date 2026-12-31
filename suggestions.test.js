import assert from "node:assert/strict"
import { test } from "node:test"
import { clean, conversation, draftEditor, parseSuggestions, startSuggestions, suggestionHint, suggestionModel } from "./suggestions.js"

// 驗證模型輸出會移除不安全文字、未知指令、重複項目，並限制三則。
test("safe suggestions keep only known commands and skills", () => {
  const reply = JSON.stringify([
    { label: "檢查", prompt: "/review repo" },
    { prompt: "/missing" },
    { prompt: "\u001b[31mrun tests\u001b[0m" },
    { prompt: "run tests" },
    { prompt: "hidden\u{E0001}text" },
    { prompt: "@missing task" },
    { prompt: "@check task" },
    { prompt: "extra" },
  ])
  assert.deepEqual(parseSuggestions(`prefix ${reply}`, new Set(["review"]), new Set(["check"])), [
    { label: "檢查", prompt: "/review repo" },
    { label: "run tests", prompt: "run tests" },
    { label: "@check task", prompt: "@check task" },
  ])
  for (const invalid of ["not json", "[broken]", "{}", '[null,{},1,{"prompt":false}]']) {
    assert.deepEqual(parseSuggestions(invalid, new Set()), [])
  }
  assert.equal(clean("😀".repeat(700), 600), "😀".repeat(599) + "…")
  assert.equal(clean("\u3164\u200b", 48), "")
})

// 驗證預設使用固定的便宜模型，且只帶近期精簡對話。
test("fixed cheap model receives trimmed transcript", async () => {
  const f = fixture()
  f.ctx.options = {}
  f.session.message.list = () => [
    { type: "user", content: [{ type: "text", text: "問題".repeat(800) }] },
    { type: "assistant", finish: "stop", content: [{ type: "text", text: "答案".repeat(800) }] },
  ]
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(f.textGenerated(), 1)
  assert.equal(f.generated(), 0)
  assert.deepEqual(f.textInput().model, { providerID: "opencode-go", id: "deepseek-v4.1-flash", variant: "low" })
  assert.match(f.textInput().prompt, /對話紀錄：/)
  assert.equal(f.textInput().prompt.includes("問題".repeat(800)), false)
  assert.equal(conversation([]), "")
  assert.equal(conversation([{ type: "user", content: [{ type: "text", text: "x".repeat(5000) }] }]).length <= 3000, true)
  assert.equal(conversation([{ type: "assistant" }, { type: "user", content: [{ type: "tool" }] }]), "助理：\n使用者：")
  f.runtime.stop()
})

// 驗證自訂模型原樣使用、不混入預設的 low；設為 false 時不指定模型。
test("custom suggestion model overrides default unchanged", () => {
  const custom = { providerID: "x", id: "y" }
  assert.deepEqual(suggestionModel({ suggestionModel: custom }), custom)
  assert.equal(suggestionModel({ suggestionModel: false }), undefined)
})

// 驗證模型夾帶說明、markdown 圍欄或尾逗號時仍能解析出建議。
test("parse tolerates prose, fences and trailing commas", () => {
  const reply = [
    "以下是建議（見 [1]）：",
    "```json",
    '[{"label":"推進","prompt":"執行測試"},{"label":"理解","prompt":"為何會逾時？",},]',
    "```",
  ].join("\n")
  assert.deepEqual(parseSuggestions(reply, new Set()).map((item) => item.prompt), ["執行測試", "為何會逾時？"])
})

// 驗證一至三則建議的提示只列出有效數字鍵，並區分 Tab 填入與輪流切換。
test("suggestion hints match available choices", () => {
  const items = [{ prompt: "第一則" }, { prompt: "第二則" }, { prompt: "第三則" }]
  const cases = [
    [1, "Tab fill · click to fill · 1 to select, 0 to dismiss (draft only)"],
    [2, "Tab cycle · click to fill · 1/2 to select, 0 to dismiss (draft only)"],
    [3, "Tab cycle · click to fill · 1/2/3 to select, 0 to dismiss (draft only)"],
  ]
  for (const [count, expected] of cases) {
    assert.equal(suggestionHint(items.slice(0, count)), expected)
  }
})

function fixture(generate = async () => ({ text: '[{"label":"測試","prompt":"執行剛才的測試"}]' })) {
  const handlers = new Map()
  let offer
  let generated = 0
  let textGenerated = 0
  let textInput
  let eventID = 0
  const editor = {
    isDestroyed: false,
    focused: true,
    plainText: "",
    traits: { owner: "opencode", role: "prompt" },
    selected: false,
    selectAll() { this.selected = true },
    insertText(text) {
      this.plainText = this.selected ? text : this.plainText + text
      this.selected = false
      this.onChange?.()
    },
  }
  const session = {
    status: () => "idle",
    pending: { list: () => [] },
    get: () => ({ location: { directory: "test" } }),
    message: {
      sync: async () => {},
      list: () => [{ type: "assistant", finish: "stop", content: [{ type: "text", text: "a".repeat(100) }] }],
    },
  }
  const ctx = {
    options: { suggestionModel: false },
    ui: { router: { current: () => ({ type: "session", sessionID: "selected" }) }, toast: { show: () => {} } },
    renderer: { currentFocusedEditor: editor },
    keymap: { mode: { current: () => "base" }, commands: () => [] },
    data: {
      on: (type, handler) => { handlers.set(type, handler); return () => handlers.delete(type) },
      session,
      location: {
        command: { sync: async () => {}, list: () => [{ name: "review" }] },
        skill: { sync: async () => {}, list: () => [{ id: "check" }] },
      },
    },
    client: {
      generate: {
        text: (input) => {
          textGenerated++
          textInput = input
          return generate(input)
        },
      },
      session: { generate: (...args) => { generated++; return generate(...args) } },
    },
  }
  const runtime = startSuggestions(ctx, (value) => { offer = value })
  editor.onChange = () => runtime.changed()
  return {
    ctx, editor, session, runtime, handlers,
    offer: () => offer,
    generated: () => generated,
    textGenerated: () => textGenerated,
    textInput: () => textInput,
    emit: (type, sessionID = "selected", id = String(++eventID)) => handlers.get(type)?.({ id, data: { sessionID } }),
    flush: () => new Promise(setImmediate),
  }
}

// 驗證生成提示優先預測使用者的具體下一句；選取只填入草稿，不送出或執行。
test("completion generates editable draft without submitting", async () => {
  const f = fixture(async (input) => {
    assert.equal(input.sessionID, "selected")
    assert.match(input.prompt, /\/review/)
    assert.match(input.prompt, /@check/)
    assert.doesNotMatch(input.prompt, /\/check/)
    assert.match(input.prompt, /預測使用者最可能接著輸入/)
    assert.match(input.prompt, /最多三則/)
    assert.match(input.prompt, /優先建議最自然、最具體的下一個動作/)
    assert.match(input.prompt, /優先使用該名稱並附上必要參數/)
    assert.doesNotMatch(input.prompt, /不同面向|至少一則/)
    return { text: '[{"label":"測試","prompt":"執行剛才的測試"}]' }
  })
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(f.generated(), 1)
  assert.equal(f.offer().items.length, 1)
  assert.equal(f.editor.plainText, "")
  assert.equal(f.runtime.fill(0), true)
  assert.equal(f.editor.plainText, "執行剛才的測試")
  assert.equal(f.offer().items.length, 1)
  assert.equal(f.runtime.cycle(), true)
  assert.equal(f.editor.plainText, "執行剛才的測試")
  f.runtime.stop()
  assert.equal(f.handlers.size, 0)
})

// 驗證標籤與完整提問會保留，且每個選項都能獨立填入草稿。
test("three distinct suggestions retain labels and independently fill drafts", async () => {
  const items = [
    { label: "跑回歸測試", prompt: "執行剛加的回歸測試" },
    { label: "補上錯誤處理", prompt: "補上剛才指出的錯誤處理" },
    { label: "提交變更", prompt: "幫我 commit 這次修改" },
  ]
  const f = fixture(async () => ({ text: JSON.stringify(items) }))
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.deepEqual(f.offer().items, items)
  for (const [index, item] of items.entries()) {
    assert.equal(f.runtime.fill(index), true)
    assert.equal(f.editor.plainText, item.prompt)
  }
  assert.equal(f.generated(), 1)
  f.runtime.stop()
})

// 驗證任務結束可回傳空清單，不為湊三則而顯示建議或修改草稿。
test("completed tasks may return no suggestions", async () => {
  const f = fixture(async (input) => {
    assert.match(input.prompt, /任務已結束或沒有實用的下一步就回傳 \[\]/)
    return { text: "[]" }
  })
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(f.generated(), 1)
  assert.equal(f.offer(), undefined)
  assert.equal(f.editor.plainText, "")
  assert.equal(f.runtime.fill(0), false)
  f.runtime.stop()
})

// 驗證連按 Tab 依序替換三則建議並循環，不累加文字或刪掉建議。
test("Tab cycles retained suggestions without appending", async () => {
  const f = fixture(async () => ({ text: JSON.stringify([
    { prompt: "第一則" }, { prompt: "第二則" }, { prompt: "第三則" },
  ]) }))
  f.emit("session.execution.succeeded")
  await f.flush()
  for (const expected of ["第一則", "第二則", "第三則", "第一則"]) {
    assert.equal(f.runtime.cycle(), true)
    assert.equal(f.editor.plainText, expected)
    assert.equal(f.offer().items.length, 3)
  }
  assert.equal(f.runtime.fill(1), true)
  assert.equal(f.runtime.cycle(), true)
  assert.equal(f.editor.plainText, "第三則")
  f.runtime.stop()
})

// 驗證暫時失焦不會填入其他草稿，切回原輸入框後能接續切換；手動修改仍會停用切換。
test("Tab resumes after temporary focus changes but preserves manual edits", async () => {
  const f = fixture(async () => ({ text: JSON.stringify([
    { prompt: "第一則" }, { prompt: "第二則" },
  ]) }))
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(f.runtime.cycle(), true)
  const dialog = { ...f.editor, traits: { owner: "opencode", role: "dialog" }, plainText: "對話框的草稿" }
  f.editor.focused = false
  for (const current of [undefined, dialog]) {
    f.ctx.renderer.currentFocusedEditor = current
    f.runtime.changed()
    assert.equal(f.runtime.editor(), undefined)
    assert.equal(f.runtime.cycle(), false)
    assert.equal(f.editor.plainText, "第一則")
    assert.equal(dialog.plainText, "對話框的草稿")
  }
  f.ctx.renderer.currentFocusedEditor = f.editor
  f.editor.focused = true
  f.runtime.changed()
  assert.equal(f.runtime.cycle(), true)
  assert.equal(f.editor.plainText, "第二則")
  f.editor.plainText += "，自己的需求"
  f.runtime.changed()
  assert.equal(f.runtime.cycle(), false)
  assert.equal(f.editor.plainText, "第二則，自己的需求")
  assert.equal(f.generated(), 1)
  assert.equal(f.offer().items.length, 2)
  f.runtime.stop()
})

// 驗證手動修改不被替換；清空恢復第一則，保留原建議且不再次呼叫模型。
test("manual edits pause selection and clearing restores retained suggestions", async () => {
  const f = fixture()
  f.emit("session.execution.succeeded")
  await f.flush()
  f.runtime.cycle()
  f.editor.plainText += "，加上我的需求"
  f.runtime.changed()
  assert.equal(f.runtime.editor(), undefined)
  assert.equal(f.runtime.cycle(), false)
  assert.equal(f.runtime.fill(0), false)
  assert.equal(f.editor.plainText, "執行剛才的測試，加上我的需求")
  assert.equal(f.offer().items.length, 1)
  f.editor.plainText = ""
  f.runtime.changed()
  assert.equal(f.runtime.editor(), f.editor)
  assert.equal(f.runtime.cycle(), true)
  assert.equal(f.editor.plainText, "執行剛才的測試")
  assert.equal(f.generated(), 1)
  f.runtime.hide()
  f.editor.plainText = ""
  f.runtime.changed()
  assert.equal(f.offer(), undefined)
  assert.equal(f.runtime.cycle(), false)
  f.runtime.stop()
})

// 驗證填入後開始新回合會清除建議，清空輸入框也不會復活舊建議。
test("new turn clears retained suggestions", async () => {
  const f = fixture()
  f.emit("session.execution.succeeded")
  await f.flush()
  f.runtime.cycle()
  f.emit("session.execution.started")
  f.editor.plainText = ""
  f.runtime.changed()
  assert.equal(f.offer(), undefined)
  assert.equal(f.runtime.cycle(), false)
  f.runtime.stop()
})

// 驗證開始打字會取消生成，忽略延遲結果，不修改使用者草稿。
test("typing aborts pending generation and ignores late suggestions", async () => {
  let resolve
  let signal
  const f = fixture((_input, options) => {
    signal = options.signal
    return new Promise((done) => { resolve = done })
  })
  f.emit("session.execution.succeeded")
  await f.flush()
  f.editor.plainText = "自己的草稿"
  f.runtime.changed()
  assert.equal(signal.aborted, true)
  resolve({ text: '[{"prompt":"過期建議"}]' })
  await f.flush()
  assert.equal(f.offer(), undefined)
  assert.equal(f.editor.plainText, "自己的草稿")
  f.runtime.stop()
})

// 驗證已有草稿時不啟動生成，避免干擾輸入與浪費模型呼叫。
test("existing draft prevents suggestion generation", async () => {
  const f = fixture()
  f.editor.plainText = "正在打字"
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(f.generated(), 0)
  assert.equal(f.offer(), undefined)
  f.runtime.stop()
})

// 驗證填入會拒絕非空草稿、Shell、對話框、其他 session、執行中或未知編輯器。
test("draft guards preserve user input and reject other surfaces", () => {
  const baseline = fixture()
  assert.equal(draftEditor(baseline.ctx, "selected"), baseline.editor)
  baseline.runtime.stop()
  const cases = [
    (f) => { f.editor.plainText = "自己的草稿" },
    (f) => { f.editor.traits.status = "SHELL" },
    (f) => { f.editor.focused = false },
    (f) => { f.editor.isDestroyed = true },
    (f) => { f.editor.traits.role = "dialog" },
    (f) => { f.ctx.keymap.mode.current = () => "dialog" },
    (f) => { f.ctx.ui.router.current = () => ({ type: "session", sessionID: "other" }) },
    (f) => { f.session.status = () => "running" },
    (f) => { f.session.pending.list = () => [{}] },
  ]
  for (const mutate of cases) {
    const f = fixture()
    mutate(f)
    assert.equal(draftEditor(f.ctx, "selected"), undefined)
    f.runtime.stop()
  }
})

// 驗證新回合取消舊生成；即使供應商稍後回傳，舊建議也不會重新出現。
test("new turn aborts generation and discards stale result", async () => {
  let resolve
  let signal
  const f = fixture((_input, options) => {
    signal = options.signal
    return new Promise((done) => { resolve = done })
  })
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(f.offer().loading, true)
  f.emit("session.execution.started")
  assert.equal(signal.aborted, true)
  resolve({ text: '[{"prompt":"過期建議"}]' })
  await f.flush()
  assert.equal(f.offer(), undefined)
  f.runtime.stop()
})

// 驗證新回合若在同步歷史期間開始，尚未送出的舊生成也會取消。
test("new turn during context sync prevents generation", async () => {
  let resolve
  const f = fixture()
  f.session.message.sync = () => new Promise((done) => { resolve = done })
  f.emit("session.execution.succeeded")
  f.emit("session.execution.started")
  resolve()
  await f.flush()
  assert.equal(f.generated(), 0)
  assert.equal(f.offer(), undefined)
  f.runtime.stop()
})

// 驗證背景 session、簡短回答、工具續跑與失敗回答不會額外生成。
test("only selected completed answers request suggestions", async () => {
  const f = fixture()
  f.emit("session.execution.succeeded", "background")
  await f.flush()
  assert.equal(f.generated(), 0)
  for (const assistant of [
    { finish: "stop", content: [{ type: "text", text: "短回答" }] },
    { finish: "tool-calls", content: [{ type: "text", text: "a".repeat(100) }] },
    { finish: "stop", error: {}, content: [{ type: "text", text: "a".repeat(100) }] },
  ]) {
    f.session.message.list = () => [{ type: "assistant", ...assistant }]
    f.emit("session.execution.succeeded")
    await f.flush()
    assert.equal(f.generated(), 0)
    assert.equal(f.offer(), undefined)
  }
  f.runtime.stop()
})

// 驗證手動觸發略過最小字數門檻，短回答也能產生建議並回傳給 popup。
test("manual refresh generates without minimum answer length", async () => {
  const f = fixture()
  f.session.message.list = () => [{ type: "assistant", finish: "stop", content: [{ type: "text", text: "太短" }] }]
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(f.generated(), 0)
  const items = await f.runtime.refresh()
  assert.equal(items.length, 1)
  assert.equal(f.generated(), 1)
  assert.equal(f.offer().items.length, 1)
  f.runtime.stop()
})

// 驗證 session 忙碌時手動觸發也不生成，但會說明原因。
test("manual refresh skips busy session without generating", async () => {
  const f = fixture()
  f.session.status = () => "busy"
  const messages = []
  f.ctx.ui.toast = { show: (input) => messages.push(input.message) }
  assert.equal(await f.runtime.refresh(), undefined)
  assert.equal(f.generated(), 0)
  assert.equal(f.offer(), undefined)
  assert.equal(messages.length, 1)
  f.runtime.stop()
})

// 驗證同步卡住時手動觸發會逾時失敗，不會無聲卡死。
test("manual refresh times out when sync hangs", async () => {
  const f = fixture()
  f.ctx.options.timeoutMs = 50
  f.ctx.data.location.command.sync = () => new Promise(() => {})
  const pending = f.runtime.refresh()
  await new Promise((resolve) => setTimeout(resolve, 300))
  assert.equal(await pending, undefined)
  assert.equal(f.generated(), 0)
  assert.equal(f.offer(), undefined)
  f.runtime.stop()
})

// 驗證 idle 事件也能自動觸發，且已有建議時不重複生成。
test("idle event triggers one generation and does not repeat", async () => {
  const f = fixture()
  f.emit("session.idle")
  await f.flush()
  assert.equal(f.generated(), 1)
  assert.equal(f.offer().items.length, 1)
  f.emit("session.idle")
  await f.flush()
  assert.equal(f.generated(), 1)
  f.runtime.stop()
})

// 驗證 20 字以上會觸發建議、低於門檻則略過。
test("minimum answer length boundary at 20 characters", async () => {
  const f = fixture()
  f.session.message.list = () => [{ type: "assistant", finish: "stop", content: [{ type: "text", text: "a".repeat(19) }] }]
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(f.generated(), 0)
  f.session.message.list = () => [{ type: "assistant", finish: "stop", content: [{ type: "text", text: "a".repeat(20) }] }]
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(f.generated(), 1)
  assert.equal(f.offer().items.length, 1)
  f.runtime.stop()
})

// 驗證 debug 關閉時不跳診斷提示，開啟時才跳。
test("debug option gates diagnostic toasts", async () => {
  const toast = (options) => {
    const f = fixture()
    f.ctx.options = options
    const messages = []
    f.ctx.ui.toast = { show: (input) => messages.push(input.message) }
    f.session.message.list = () => [{ type: "assistant", finish: "stop", content: [{ type: "text", text: "短" }] }]
    f.emit("session.execution.succeeded")
    return { f, messages }
  }
  const quiet = toast({})
  await quiet.f.flush()
  assert.deepEqual(quiet.messages, [])
  quiet.f.runtime.stop()
  const loud = toast({ debug: true })
  await loud.f.flush()
  assert.equal(loud.messages.length > 0, true)
  loud.f.runtime.stop()
})

// 驗證供應商尚未就緒（找不到模型）時會自動重試，就緒後正常顯示建議；其他錯誤不重試。
test("model not ready is retried until available", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  let calls = 0
  const f = fixture(async () => {
    if (++calls < 3) throw { _tag: "ModelNotFoundError", message: "Model not found" }
    return { text: '[{"prompt":"執行測試"}]' }
  })
  f.emit("session.execution.succeeded")
  await f.flush()
  assert.equal(calls, 1)
  assert.equal(f.offer().loading, true)
  for (let step = 0; step < 2; step++) { t.mock.timers.tick(2_000); await f.flush() }
  assert.equal(calls, 3)
  assert.equal(f.offer().items[0].prompt, "執行測試")
  f.runtime.stop()

  const failed = fixture(async () => { throw new Error("額度不足") })
  failed.emit("session.execution.succeeded")
  await failed.flush()
  t.mock.timers.tick(2_000)
  await failed.flush()
  assert.equal(failed.generated(), 1)
  assert.equal(failed.offer(), undefined)
  failed.runtime.stop()
})

// 驗證等待重試期間開始打字，就不再送出請求。
test("typing stops model retries", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] })
  const f = fixture(async () => { throw { _tag: "ModelNotFoundError", message: "Model not found" } })
  f.emit("session.execution.succeeded")
  await f.flush()
  f.editor.plainText = "自己的草稿"
  f.runtime.changed()
  t.mock.timers.tick(2_000)
  await f.flush()
  assert.equal(f.generated(), 1)
  assert.equal(f.offer(), undefined)
  assert.equal(f.editor.plainText, "自己的草稿")
  f.runtime.stop()
})

// 驗證模型一直未就緒時，滿 1 分鐘就停止重試並收起載入提示。
test("model retries stop after one minute", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  // 每次呼叫耗時 8 秒才回報找不到模型，加上間隔 2 秒，第 6 次在第 58 秒失敗；下一次會落在第 60 秒，因此不再送出。
  const f = fixture(() => new Promise((_, reject) => {
    setTimeout(() => reject({ _tag: "ModelNotFoundError", message: "Model not found" }), 8_000)
  }))
  f.emit("session.execution.succeeded")
  await f.flush()
  for (let second = 0; second < 120; second++) { t.mock.timers.tick(1_000); await f.flush() }
  assert.equal(f.generated(), 6)
  assert.equal(f.offer(), undefined)
  f.runtime.stop()
})

// 驗證等待重試時程式卡住、醒來已超過 1 分鐘，就不再送出請求。
test("delayed retry timer does not call the model after the deadline", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const f = fixture(async () => { throw { _tag: "ModelNotFoundError", message: "Model not found" } })
  f.emit("session.execution.succeeded")
  await f.flush()
  t.mock.timers.tick(61_000)
  await f.flush()
  assert.equal(f.generated(), 1)
  assert.equal(f.offer(), undefined)
  f.runtime.stop()
})
// 驗證等待重試時切走就停止呼叫，切回後補產生一次。
test("leaving stops model retries and returning resumes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] })
  const f = fixture(async () => { throw { _tag: "ModelNotFoundError", message: "Model not found" } })
  let current = "selected"
  f.ctx.ui.router.current = () => ({ type: "session", sessionID: current })
  f.emit("session.execution.succeeded")
  await f.flush()
  current = "other"
  f.runtime.visit()
  for (let step = 0; step < 3; step++) { t.mock.timers.tick(2_000); await f.flush() }
  assert.equal(f.generated(), 1)
  current = "selected"
  f.runtime.visit()
  await f.flush()
  assert.equal(f.generated(), 2)
  f.runtime.stop()
})

// 驗證切回時已有草稿、idle 事件又晚到，清空草稿後仍會補產生。
test("late idle event with a draft keeps the pending suggestion", async () => {
  const f = fixture()
  let current = "selected"
  f.ctx.ui.router.current = () => ({ type: "session", sessionID: current })
  f.emit("session.execution.succeeded", "background")
  current = "background"
  f.editor.plainText = "草稿"
  f.runtime.visit()
  f.emit("session.idle", "background")
  await f.flush()
  assert.equal(f.generated(), 0)
  f.editor.plainText = ""
  f.runtime.visit()
  await f.flush()
  assert.equal(f.generated(), 1)
  f.runtime.stop()
})
// 驗證背景 session 完成後切回會補產生一次；來回切換則還原同一份建議，不再呼叫模型。
test("background completion generates once when visited and survives switching", async () => {
  const f = fixture()
  let current = "selected"
  f.ctx.ui.router.current = () => ({ type: "session", sessionID: current })
  const visit = async (sessionID) => { current = sessionID; f.runtime.visit(); await f.flush() }
  f.emit("session.execution.succeeded", "background")
  f.emit("session.idle", "background")
  await visit("selected")
  assert.equal(f.generated(), 0)
  f.editor.plainText = "草稿"
  await visit("background")
  assert.equal(f.generated(), 0)
  f.editor.plainText = ""
  await visit("background")
  assert.equal(f.generated(), 1)
  assert.equal(f.offer().sessionID, "background")
  await visit("selected")
  assert.equal(f.offer(), undefined)
  await visit("background")
  assert.equal(f.offer().items.length, 1)
  assert.equal(f.generated(), 1)
  f.runtime.hide()
  await visit("selected")
  await visit("background")
  assert.equal(f.offer(), undefined)
  f.runtime.stop()
})

// 驗證完成事件重送或比 idle 晚到時，不會蓋掉離開時保存的建議，也不再呼叫模型。
test("late or repeated completion keeps the saved suggestion", async () => {
  for (const first of ["session.execution.succeeded", "session.idle"]) {
    const f = fixture()
    let current = "selected"
    f.ctx.ui.router.current = () => ({ type: "session", sessionID: current })
    const visit = async (sessionID) => { current = sessionID; f.runtime.visit(); await f.flush() }
    f.emit(first, "background", "E")
    await visit("background")
    const items = f.offer().items
    await visit("selected")
    f.emit("session.execution.succeeded", "background", "E")
    await visit("background")
    assert.equal(f.offer()?.items, items)
    assert.equal(f.generated(), 1)
    f.runtime.stop()
  }
})
// 驗證生成途中離開，切回後最多補產生一次；新回合開始則不補舊回答。
test("interrupted generation resumes at most once", async () => {
  const f = fixture(() => new Promise(() => {}))
  let current = "selected"
  f.ctx.ui.router.current = () => ({ type: "session", sessionID: current })
  const visit = async (sessionID) => { current = sessionID; f.runtime.visit(); await f.flush() }
  f.emit("session.execution.succeeded")
  await f.flush()
  for (const expected of [2, 2]) {
    await visit("other")
    await visit("selected")
    assert.equal(f.generated(), expected)
  }
  await visit("other")
  f.emit("session.execution.succeeded", "selected")
  f.emit("session.execution.started", "selected")
  await visit("selected")
  assert.equal(f.generated(), 2)
  f.runtime.stop()
})
