# FishDialogue Next（v2.0.0）

基于 [KuchigoAma/Fishdialogue](https://github.com/KuchigoAma/Fishdialogue) 底层重构的 SillyTavern（酒馆）Fish Audio 语音插件。

## 为什么重构？

原版采用**世界书要求主 LLM 随正文输出 `<Talk-Emo>` 标签**的方案，容易挤占主模型注意力、导致格式错乱或泄露到正文。

**FishDialogue Next** 改为**独立旁路 LLM 异步解析架构**：
- **零世界书、零正则**：主模型专心写剧情与文风，完全不承担语音格式和翻译负担。
- **独立 OpenAI 兼容旁路接口**：自由接入便宜快速的小模型（如 `gemini-2.5-flash`、`deepseek-chat`、`gpt-4o-mini` 等）对正文进行二次分析，自动提取台词、归一名角色、翻译为目标语种（日语 / 中文 / 英语）并插入 Fish Audio S2 情感/喘息控制标签（`[panting]`、`[whispering]`、`[crying]` 等）。
- **无损行内锚点注入**：按原句锚点将播放按钮精准插入正文台词后，避开 `iframe/code/pre` 等受保护节点，不破坏前端美化卡；未命中锚点自动落入消息底部兜底栏。
- **每楼轻量控制栏**：支持每条消息独立点击「解析语音 / 重新解析 / 连播本楼」，解析结果持久化在聊天记录的 `message.extra.fish_dialogue` 中，刷新页面无需重复调用 LLM。
- **解除模型白名单限制**：支持 `s2.1-pro-free` 及任意未来新开放的 Fish Audio 模型名（如 `s3-drama` 等），并保留原版稳定的 IndexedDB 本地缓存与 32MB 背压合成队列。

## 安装步骤

1. **在 SillyTavern 中安装扩展**
   打开酒馆扩展管理界面，输入仓库地址：
   ```
   https://github.com/x007006wjm/FishDialogue-Next
   ```
2. **开启 CorsProxy**
   在酒馆根目录 `config.yaml` 中开启并重启酒馆：
   ```yaml
   enableCorsProxy: true
   ```
3. **配置旁路解析 LLM**
   在扩展面板「旁路解析 LLM」中填写独立 OpenAI 兼容接口的 Base URL、API Key、模型名，点击「测试旁路接口」确认连通。
4. **配置 Fish Audio**
   填写 Fish Audio API Key、默认音色 ID（例如试听推荐 `6b7731e5c9814f40862f88ac889db3c7`），点击「试听默认音色」验证声音正常即可使用。

## 致谢

原项目与 Fish Audio S2 音频队列/缓存基础逻辑源自 [KuchigoAma/Fishdialogue](https://github.com/KuchigoAma/Fishdialogue)。
