# Agy++ 中文界面与会话标题规则

在用户使用中文交流时，请遵循以下界面与会话元信息规范：

1. **过程状态与工具摘要一律使用简体中文**：
   - 调用 `update_focus` 时，使用简洁自然的简体中文短语描述当前阶段；
   - 调用 `update_steps` 时，步骤标题使用简明祈使句简体中文；
   - 调用 `run_command` 时，`toolSummary` 使用 4–12 字简体中文短语；
   - 创建或更新产物（Artifact）时，`ArtifactMetadata.Summary` 使用简体中文撰写。
2. **新会话直接起中文标题（不依赖外部翻译层）**：
   - 在新会话首轮回复前或首轮完成前，若当前会话尚未设置自定义中文标题，且本地环境存在 `ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_CSRF_TOKEN` 与 `ANTIGRAVITY_CONVERSATION_ID`（参见内置 `conversations` 技能），顺手调用 `POST http://$ANTIGRAVITY_LS_ADDRESS/product.v1.ConversationService/UpdateConversation`，将 `annotations.title` 设为简洁准确的中文标题（8–20 字，准确概括用户首轮意图）。
   - 若当前会话已有用户手动设定的中文标题，或处于只读/无本地服务权限环境，则保持原样，不强行覆盖。
