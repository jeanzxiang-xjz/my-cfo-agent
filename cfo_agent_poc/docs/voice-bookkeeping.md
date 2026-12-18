# 语音与对话记账功能说明

## 一、功能定位与设计目标

原有的「iPhone 快捷指令截图 → 本地 OCR 解析」链路解决了电子账单详情页的无感采集，但日常仍存在**无截图场景**：线下现金或刷卡消费、事后回忆补记、开车或走路时随口记一笔，以及正在看财务大脑、与 CFO 对话时顺手补账。

本次新增的**语音（及对话文字）记账功能**，把「与 CFO Agent 对话」面板从单纯的只读问答升级为**可问可记**：

- **零弹窗、零模式切换**：不弹半屏录音抽屉，不区分「查账模式」与「记账模式」。输入框左侧常驻麦克风按钮，点击原地变形为 `50px` 定高声波胶囊；直接打字输入「刚喝喜茶 19.5」也会走同一条出卡链路。
- **一步出卡、绝不静默写库**：语音识别完成后自动上屏原话并立即生成结构化「待确认账单卡」，砍掉传统语音记账「先确认一遍文字、再确认一遍账单」的双重确认；同时严守数据边界——**模型与解析器只产出草稿，必须经用户点击「确认入账」才真正落库**。
- **原位微调与空间回收**：在卡片内即可展开双列面板微调金额、收支方向、分类、商户、消费内容、时间与渠道；确认入账后卡片原位折叠为单行「已入账」凭证条（点击直达右侧交易详情抽屉 `EvidenceDrawer`），首屏净支出与预算进度同步刷新，并由 CFO 异步追评一句基于最新账本统计的简短反馈。

---

## 二、新增一笔账单的主流程（端到端链路）

下面按一笔口述交易（例如用户说出：**「我吃德天顺花了四十六块五」**）走完从开口到入账点评的 5 个阶段：

```mermaid
sequenceDiagram
    participant U as "用户 / 浏览器前端"
    participant ASR as "语音转写层 (asr_providers.py)"
    participant Chat as "对话与草稿层 (server.py + DeepSeek)"
    participant DB as "账本存储层 (SQLite transactions)"

    U->>U: "1. 点击麦克风，Web Audio 实时驱动 16 柱声波并重采样为 16kHz PCM WAV"
    U->>ASR: "2. POST /api/voice/transcribe (上传单声道 16-bit WAV)"
    ASR-->>U: "返回 ITN 规整文本：「我吃德天顺花了46.5元。」"
    U->>U: "3. 原话气泡立即上屏（带「语音」标签）"
    U->>Chat: "4. POST /api/chat (message + voice_entry=true)"
    Chat->>Chat: "DeepSeek 调用工具 propose_transaction_draft（单轮快返）"
    Chat->>Chat: "normalize_transaction_draft 串联历史分类记忆与本地规则（彻底隔离隐式别名表）"
    Chat-->>U: "返回 drafts 数组（含 draft_id / 金额 / 分类 / 时间 / 原话）"
    U->>U: "5. 渲染「待确认入账」卡片（支持原位微调字段、实时双向预览）"
    U->>DB: "6. 点击确认入账 → POST /api/transaction-create"
    DB->>DB: "EDITABLE_FIELDS 校验 + draft_id 哈希幂等写库 + 更新商户分类记忆"
    DB-->>U: "返回交易详情，卡片折叠为「已入账」凭证条，首屏净支出与预算条刷新"
    U->>Chat: "7. 异步请求 POST /api/transaction-comment"
    Chat->>DB: "查询入账后的权威统计（当月该类第几笔、今日累计支出、日预算余量）"
    Chat-->>U: "追加一句 25~50 字的真实数据账后点评，并写入对话上下文"
```

### 各阶段关键细节

1. **阶段 1：前端原位录音与统一 WAV 编码**
   - 点击 `#voiceRecordBtn` 后，输入栏 `#chatInputRow` 原位切换为 `#chatVoiceStage`（严格保持 `50px` 高度，不挤压上方消息区）。
   - 通过 `navigator.mediaDevices.getUserMedia` + `AudioContext` + `AnalyserNode` 提取实时频谱驱动 16 根玉绿声波柱；同时在浏览器内存内将浮点音频流重采样并封装为 **16kHz、16-bit、单声道标准 PCM WAV**（5 秒语音约 `160KB`）。
   - **收益**：彻底抹平 iOS Safari（`mp4/aac`）与桌面 Chrome（`webm/opus`）的录音编码差异，服务端直接用 Python 标准库 `wave` 解码，**无需安装 `ffmpeg` 或 `libsndfile`**。

2. **阶段 2：可插拔语音识别（ASR）**
   - 前端将 WAV 二进制发送至 `POST /api/voice/transcribe`，由 `asr_providers.transcribe_wav()` 处理：
     - 先经 `parse_wav_pcm16()` 校验时长（`0.25s ~ 65s`）、将双声道自动混音为单声道，并拦截过短或纯静音片段。
     - 默认走 **`sherpa` 本机离线后端**（`sherpa-onnx` + 阿里通义 `SenseVoiceSmall INT8` 量化模型），开启 `use_itn=True` 自动把口语数字规整为阿拉伯数字，2 核 CPU 识别 5 秒语音耗时约 `0.3s`，永久免费且语音不出服务器。
     - 可选走 **`api` 云端后端**（标准库 `urllib.request` 对接 OpenAI 兼容 `/audio/transcriptions` 接口，默认预置硅基流动免费 `FunAudioLLM/SenseVoiceSmall`）。
     - 若处于零配置 `--demo` 环境且未安装离线引擎，前端经 `GET /api/voice/status` 探测后自动平滑降级为浏览器原生 `Web Speech API`。

3. **阶段 3：意图判断、Tool Calling 抽取与本地记忆提准（一步出卡）**
   - 拿到转写文本后，前端不弹二次文字确认框，直接调用 `submitQuestion(text, { voiceEntry: true })` 上屏用户气泡并请求 `POST /api/chat`。
   - **区分查账与记账**：若用户用语音问的是「我今天花了多少钱」，DeepSeek 照常调用 `query_spending_summary` 回答问题；若判断为记账陈述，则调用新增工具 **`propose_transaction_draft`**（同一句话含多笔消费如「早饭包子 8 块，咖啡 15 块」可连续调用多次生成多张卡片）。
   - **单轮快返优化**：`call_deepseek()` 检测到当轮工具调用全部为 `propose_transaction_draft` 时，执行本地归一化后**直接单轮返回 `drafts`**，省去第二轮冗余大模型往返，出卡耗时与 Token 减半。
   - **本地资产提准**：草稿返回前必经 `normalize_transaction_draft()`，彻底废弃隐式全局 `merchant_alias` 篡改，按优先级依次串联：
     1. `merchant_memory_result()`：复用该稳定商户在账本中的历史分类与消费内容记忆；
     2. `classify_locally()` 与口语动词规则：兜底推断分类并校验该分类在 `category_catalog` 中处于启用状态；
     3. 基于账本时区（`CFO_LEDGER_TZ`）换算相对时间。
   - **无 Key 本地兜底**：未配置 `DEEPSEEK_API_KEY` 时自动走 `parse_spoken_bill_locally()`，支持阿拉伯数字、「38 块 5」口语小数、中文大写金额（「三十八块五」）及多笔逗号分句拆卡。

4. **阶段 4：卡片内微调与幂等确认入账**
   - 前端将草稿挂载为 `.bill-draft-card` 待确认卡。点击 `微调`（或直接点卡片上的分类徽标、商户名、金额数字）在卡内展开双列编辑区，输入时通过 `syncDraftHeroPreview()` 实时更新顶部摘要且不打断中文拼音输入法（IME），并对数字框做滚轮失焦保护防止误滚改价。
   - 点击 **确认入账** 时请求 `POST /api/transaction-create`（即 `create_manual_transaction()`）：
     - 100% 复用既有 `EDITABLE_FIELDS` 白名单校验器；
     - 基于 `source + draft_id` 计算 SHA-256 生成确定性主键 `oral_<18位哈希>`，防止连点重复入账；
     - 写入 `transactions` 表：`source` 记为 `voice_chat`（语音）或 `chat_manual`（打字），`raw_text` 完整保存**用户原始口述句子**，`confidence = 1.0`；按 `merchant_quality()` 对商户分级（仅 `merchant_quality == "ok"` 的真实稳定商户调用 `remember_merchant_classification()` 反哺分类记忆，泛化占位词与平台名绝不污染记忆表）；
     - 前端立即将卡片折叠为单行「✓ 已入账」凭证条，并触发 `refreshTransactionViews()` 刷新首屏净支出、预算进度条、消费分析与下方交易明细表。点击凭证条上的 `详情 ›` 可直接滑出右侧 `EvidenceDrawer` 查看原话、二次校正或删除（抽屉内修改或删除后也会通过 `syncSettledBillCards()` 反向同步回聊天卡片）。

5. **阶段 5：异步账后简短点评**
   - 入账动作毫秒级完成后（绝不卡住 UI 等待大模型），前端异步调用 `POST /api/transaction-comment`。
   - 服务端通过 `_post_entry_facts()` 从 SQLite 实时算出刚入账后的**权威统计锚点**：当日累计支出与笔数、日预算剩余/超支额、当月该分类第几笔与累计金额、是否命中深夜饮食时段（`22:00 ~ 05:00` 餐饮茶饮）。
   - DeepSeek 基于这份精确 JSON 生成一句 `24 ~ 52` 字、带真实数字锚点的简短点评（无 Key 或超时则由 `_fallback_post_entry_comment()` 基于同一份统计模板生成），并追加入前端 `state.chatHistory`，方便用户顺着点评继续追问。

---

## 三、涉及的工具、接口与关键方法清单

### 1. 新增 LLM 工具（Tool Definition）

定义在 [server.py](../web_app/server.py) 的 `TOOL_DEFINITIONS` 中，并在 [cfo_system_prompt.md](../prompts/cfo_system_prompt.md) 约束触发边界：

| 工具名 | 作用 | 核心参数 | 安全边界 |
|---|---|---|---|
| `propose_transaction_draft` | 从用户口述或文字记账语句中抽取结构化账单草稿，支持单句多次调用拆多笔 | `amount`（正数，未提传 `0`）、`direction`（`outflow` / `inflow`）、`merchant`、`thing`、`category`（取自 `enabled_category_catalog`）、`paid_at`（基于上下文 `now` 换算 ISO 时间）、`payment_app`（`wechat` / `alipay` / 空） | **只读不写库**；落库权完全交给前端卡片的人工确认接口 |

### 2. 新增 / 扩展 HTTP 接口

| 方法与路径 | 用途 | 请求体 / 参数 | 返回核心字段 |
|---|---|---|---|
| `GET /api/voice/status` | 轻量探测后端 ASR 就绪状态（不触发下载或加载） | 无 | `provider` (`sherpa`/`api`)、`ready`、`model_cached`、`reason` |
| `POST /api/voice/transcribe` | 上传 16kHz PCM WAV 并转写为中文文本 | `audio/wav` 原始字节流（上限 4MB） | `ok`、`text`（已去标签、已做 ITN 数字规整）、`provider` |
| `POST /api/chat` *(扩展)* | 对话与一步出卡统一入口 | 新增布尔字段 `voice_entry` | 原有 `answer` 之外，记账意图下返回 `drafts: [...]` |
| `POST /api/transaction-create` | 二次确认后将草稿正式幂等写入 `transactions` | `draft_id`、`source`、`raw_text`、`fields`（金额/方向/时间/商户/内容/分类/渠道） | `ok`、`created`、`transaction`、`ocr_text`（存原始口述） |
| `POST /api/transaction-comment` | 入账后生成一句基于最新统计的 CFO 简评 | `transaction`、`budgets` | `ok`、`model`、`comment` |

### 3. 各文件新增关键方法速查

#### （1）可插拔语音识别模块：[cfo_agent_poc/asr_providers.py](../asr_providers.py)

| 方法 | 职责说明 |
|---|---|
| `transcribe_wav(wav_bytes)` | 对外主入口：解码校验 WAV → 分发到 `sherpa` 或 `api` → 清洗标签并返回非空文本 |
| `parse_wav_pcm16(wav_bytes)` | 纯标准库 `wave` + `numpy` 解码 16-bit PCM WAV，双声道转单声道，校验时长与静音能量阈值 |
| `clean_transcript(text)` | 剥离 SenseVoice 输出的 `<\|zh\|>`、`<\|NEUTRAL\|>` 等元数据标签并规整空白 |
| `ensure_sensevoice_model()` | 检查本地 `model.int8.onnx` 与 `tokens.txt`；缺失时按 ModelScope → HF 国内镜像 → HuggingFace → GitHub Release 顺序原子化拉取并校验文件体积 |
| `_sherpa_recognizer()` / `_transcribe_sherpa()` | 懒加载 `sherpa_onnx.OfflineRecognizer.from_sense_voice` 单例，持线程锁串行推理（开启 `use_itn=True`，2C4G 机器自动适配线程数） |
| `_transcribe_api(wav_bytes)` | 标准库构造 `multipart/form-data` 调用 OpenAI 兼容 `/audio/transcriptions` 云端接口 |
| `asr_status()` / `warm_up()` | 前端能力探测接口与服务启动后台预热（模型已缓存时预先建好推理会话，消除首句冷启动） |

#### （2）草稿归一化、入库与点评：[cfo_agent_poc/web_app/server.py](../web_app/server.py)

| 方法 | 职责说明 |
|---|---|
| `normalize_transaction_draft()` | 将模型或本地解析出的原始草稿与账本资产对齐：查 `merchant_category_memory` → 跑 `classify_locally` 与口语场景词 → 校验启用分类与时间格式 → 分配 `draft_id` |
| `parse_spoken_bill_locally()` | 无 LLM Key 时的本地口语记账解析器（含 `_extract_spoken_amount`、`_chinese_number_to_float`、`_infer_spoken_paid_at`、`_clean_spoken_subject`），拦截问句并支持单句多笔拆卡 |
| `call_deepseek(..., voice_entry)` | 扩展工具循环以收集 `propose_transaction_draft` 产出的草稿，对纯记账请求启用单轮直返快路径 |
| `create_manual_transaction(payload)` | 校验字段、按 `draft_id` 幂等落库 `transactions`、留存 `raw_text` 原话证据、更新商户分类记忆，并在 `DEMO_MODE` 下保持只读保护 |
| `_post_entry_facts()` / `generate_post_entry_comment()` | 聚合入账当日及当月同分类权威汇总与预算余量，驱动 DeepSeek（或 `_fallback_post_entry_comment` 本地模板）输出单句账后点评 |
| `_warm_up_asr()` | 服务启动时与 `_warm_up_ocr()` 并行在后台守护线程预热离线语音模型 |

#### （3）前端录音采集与确认卡片状态机：[App.jsx](../web_app/src/App.jsx) · [legacy-controller.js](../web_app/src/legacy-controller.js) · [styles.css](../web_app/styles.css)

| 方法 | 职责说明 |
|---|---|
| `startVoiceRecording()` / `finishVoiceRecording()` / `cancelVoiceRecording()` | 管理麦克风采集生命周期、60fps 声波柱渲染、计时器（60 秒上限）、`Esc` 取消与 `Enter` 完成快捷键 |
| `encodeWav16kMono(floatChunks, inputSampleRate)` | 浏览器端将采集到的任意采样率（如 44.1kHz / 48kHz）音频流均值降采样至 16kHz 并写入 44 字节 RIFF/WAVE PCM16 文件头 |
| `startBrowserSpeechFallback()` | 当后端未安装离线模型或无配置时，回退至浏览器 `SpeechRecognition` 并在声波条旁实时展示流式听写文本 |
| `mountBillDraftNode()` / `renderBillDraftHtml()` | 渲染「待确认 / 原位微调 / 已入账凭证条 / 已取消（可一键恢复）」四态卡片 |
| `syncDraftHeroPreview(draftId)` | 微调输入时局部刷新卡片头部的商户、消费内容、时间、渠道与等宽金额，避免整卡重绘打断输入焦点与中文输入法 |
| `confirmBillDraft(draftId)` | 校验必填项 → 调用 `/api/transaction-create`（演示模式下做内存态预览入账）→ 折叠卡片 → 刷新全局视图 → 触发 `appendPostEntryComment()` |
| `syncSettledBillCards()` | 当用户在右侧 `EvidenceDrawer` 中二次修改或删除了某笔已入账交易时，反向同步更新对话流中的对应凭证条 |
| `channelSummary(tx)` / `receiptSource(payload)` | 在账本流水「渠道」列与交易详情抽屉「凭证与溯源」区识别 `voice_chat` / `chat_manual`，展示「口述记账 / 对话记账」与当时保存的原始口述句子 |

---

## 四、部署与环境变量配置速查

在 `cfo_agent_poc/.env` 中与本功能相关的配置项（默认开箱走本机离线 `sherpa`，无需按次计费）：

| 环境变量 | 默认值 | 说明 |
|---|---|---|
| `CFO_ASR_PROVIDER` | `sherpa` | `sherpa` 为本机 CPU 离线推理（推荐 2C4G 服务器使用）；`api` 为云端 OpenAI 兼容语音接口 |
| `CFO_ASR_THREADS` | 自动（封顶 4，2C4G 机器取 2） | `sherpa-onnx` 推理线程数 |
| `CFO_ASR_MODEL_DIR` | `<CFO_HOME>/models/sense-voice` | 离线 `SenseVoiceSmall INT8` 模型存放目录 |
| `CFO_ASR_AUTO_DOWNLOAD` | `1`（Demo 模式为 `0`） | 本地缺少模型文件时是否首次自动按国内镜像优先拉取 |
| `CFO_ASR_BASE_URL` | `https://api.siliconflow.cn/v1` | 仅 `CFO_ASR_PROVIDER=api` 时生效 |
| `CFO_ASR_MODEL` | `FunAudioLLM/SenseVoiceSmall` | 仅 `CFO_ASR_PROVIDER=api` 时生效 |
| `CFO_ASR_API_KEY` | 空 | 仅 `CFO_ASR_PROVIDER=api` 时生效 |

### 服务器初始化命令

```bash
# 1. 安装依赖（含 sherpa-onnx 预编译二进制包）
pip3 install -r cfo_agent_poc/requirements.txt

# 2. 预下载 SenseVoiceSmall INT8 模型（约 228MB，优先走国内魔搭源）并执行推理自检
python3 cfo_agent_poc/asr_providers.py --download --warm-up

# 3. 构建前端并启动服务
./cfo_agent_poc/start_cfo_web.sh
```
