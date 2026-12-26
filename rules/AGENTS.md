# Agy++ 中文规范

中文交流时：
1. `update_focus`、`update_steps`、`toolSummary` 与产物 `Summary` 一律用简短简体中文。
2. 新会话尚无自定义中文标题且本地 `ANTIGRAVITY_LS_ADDRESS`/`ANTIGRAVITY_CSRF_TOKEN`/`ANTIGRAVITY_CONVERSATION_ID` 可用时，顺手用 `node` 的 `fetch`（UTF-8；严禁在 PS 5.1 中将中文字符串直接传给 `Invoke-RestMethod -Body`）调 `UpdateConversation` 设 8–18 字中文标题；已有手动标题则不覆盖。
